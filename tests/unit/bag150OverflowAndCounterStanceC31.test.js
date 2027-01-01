import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';

import {
  SHOP_EQUIP_BAG_SLOTS,
  EQUIP_BAG_OVERFLOW_MAX_SLOTS,
  PERSONAL_WAREHOUSE_SLOT_BASE,
  SHOP_TOTAL_ITEM_ROWS_MAX,
  computeShopPurchaseBounds
} from '../../src/core/shopPurchase.js';
import {
  MARKET_BAG_SLOT_CAP,
  normalizeMarketListingRow,
  evaluateMarketPurchase
} from '../../src/core/consignmentMarket.js';
import { CRAFT_MAX_EQUIP_BAG_SLOTS } from '../../src/core/crafting.js';
import { decideAutoActions } from '../../src/core/autoPolicy.js';
import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[Phase C31] 가방 150칸 확장 · 150칸 초과 줍기 활성화 & 구매 잠금 · 철갑기사 반격 태세 지속 사용', () => {
  it('1) 가방 기본 용량 상수가 상점·위탁거래소·제작 공방 모두 150칸으로 동기화되어야 한다', () => {
    expect(SHOP_EQUIP_BAG_SLOTS).toBe(150);
    expect(MARKET_BAG_SLOT_CAP).toBe(150);
    expect(CRAFT_MAX_EQUIP_BAG_SLOTS).toBe(150);
    expect(EQUIP_BAG_OVERFLOW_MAX_SLOTS).toBe(950);
    expect(PERSONAL_WAREHOUSE_SLOT_BASE).toBe(1000);
    expect(SHOP_TOTAL_ITEM_ROWS_MAX).toBe(1150);
  });

  it('2) 가방이 150칸이거나 150칸을 초과(예: 162칸)해도 필드 드롭 줍기(수동·자동루팅)와 서버 저장/복원이 무손실로 동작해야 한다', () => {
    const player = GameData.createNewCharacter('초과파밍테스터', 'knight', '1234', '1111');
    player.level = 55;
    player.autoHunt = true;
    player.autoSettings = {
      ...(player.autoSettings || {}),
      autoLoot: true,
      autoSellCommon: false,
      autoSellRare: false,
      autoSellHero: false
    };
    player.bagEquips = Array.from({ length: 150 }, (_, i) => ({
      ...GameData.instantiateEquip('ar_boots_1', 0),
      uid: `bag_init_${i}`
    }));
    player.warehouse = {
      cur: 5000,
      gold: 5000,
      equips: [
        {
          ...GameData.instantiateEquip('neck_archwyrm_fang', 9, 'fierce'),
          uid: 'wh_neck_1'
        }
      ]
    };

    const groundDrops = Array.from({ length: 12 }, (_, idx) => ({
      kind: 'equip',
      templateId: idx % 2 === 0 ? 'gloves_wyrm_grip' : 'boots_ash_strider',
      name: idx % 2 === 0 ? '흑룡 비늘 장갑' : '잿빛 보행자 장화',
      identified: idx % 3 !== 0,
      affixId: idx % 3 !== 0 ? 'keen' : null,
      x: player.x + 0.5,
      y: player.y + 0.5
    }));

    const state = {
      player,
      derivedStats: GameData.calcPlayerStats(player),
      actorState: { interactTarget: null, targetMonster: null },
      monsters: [],
      groundDrops,
      groundDropsByMap: new Map(),
      worldTime: 10,
      callbacks: { onInventoryChanged: vi.fn(), onHudUpdate: vi.fn() }
    };
    const actions = {
      log: vi.fn(),
      saveCurrentCharacter: vi.fn(),
      flushPriorityNetState: vi.fn()
    };

    const entities = createEntitiesDomain({ state, actions });

    // 150칸 도달 상태에서도 autoLoot가 땅에 떨어진 장비를 타겟으로 잡아야 함
    state.actorState.autoHunt = true;
    entities.runAutoHuntBrain(GameData.MAPS.ash_forest, 0.05);
    expect(state.actorState.interactTarget?.kind).toBe('drop');

    // 12개 연속 줍기 -> 150칸 -> 162칸 모두 획득 성공
    while (state.groundDrops.length > 0) {
      expect(entities.collectDrop(0)).toBe(true);
    }
    expect(player.bagEquips).toHaveLength(162);

    // 직렬화 및 역직렬화 시 가방 162개(bag_slot 50..211)와 개인 창고 1개(bag_slot 1000)가 충돌 없이 100% 복원
    const patch = StorageService.buildProgressPatch(player);
    const rpcItems = patch.items.filter((r) => r.equipped || Number(r.bag_slot ?? -1) < 1000);
    const rpcWarehouse = patch.items.filter((r) => !r.equipped && Number(r.bag_slot ?? -1) >= 1000);

    expect(rpcWarehouse).toHaveLength(1);
    expect(rpcWarehouse[0].bag_slot).toBe(1000);

    const hydrated = StorageService.hydrateCharacter({
      character: {
        id: '00000000-0000-0000-0000-000000000310',
        name: player.nickname,
        class_id: 'knight',
        level: 55,
        exp: 0,
        cur: 50000,
        warehouse_cur: 5000
      },
      items: rpcItems,
      warehouse: rpcWarehouse
    });
    expect(hydrated.bagEquips).toHaveLength(162);
    expect(hydrated.warehouse.equips).toHaveLength(1);
    expect(hydrated.warehouse.equips[0].templateId).toBe('neck_archwyrm_fang');
  });

  it('3) 가방이 150칸 이상(150칸 가득 참 또는 155칸 초과)이면 비우기(< 150칸) 전까지 상점과 위탁거래소에서 소모품·장비 모두 구매가 차단되고, 비우면 즉시 구매가 재개되어야 한다', () => {
    const redPotion = GameData.CONSUMABLES.red_potion;
    const identifyScroll = GameData.CONSUMABLES.identify_scroll;
    const knightSword = GameData.EQUIP_TEMPLATES.wp_knight_1;

    const makeBag = (cnt) =>
      Array.from({ length: cnt }, (_, i) => ({
        uid: `eq_${i}`,
        templateId: 'wp_knight_1',
        enchant: 0
      }));

    const player = {
      classId: 'knight',
      cur: 500_000,
      gold: 500_000,
      equipment: {},
      consumables: { red_potion: 50 },
      bagEquips: makeBag(155),
      warehouse: { cur: 0, gold: 0, equips: [] }
    };

    // 155/150 초과 상태 -> 상점 물약·감정 주문서·장비 모두 구매 차단
    for (const item of [redPotion, identifyScroll, knightSword]) {
      const bounds = computeShopPurchaseBounds({ item, player });
      expect(bounds.canBuy).toBe(false);
      expect(bounds.maxAffordableQty).toBe(0);
      expect(bounds.disabledCode).toBe('INVENTORY_FULL');
      expect(bounds.disabledReason).toContain('비우기 전까지');
    }

    // 위탁 거래소 역시 장비 매물·소모품 매물 모두 구매 차단
    const nowMs = Date.now();
    const equipListing = normalizeMarketListingRow(
      {
        listing_id: 'lst_eq_1',
        seller_character_id: 'seller_1',
        seller_name: '판매자',
        item_id: 'wp_knight_2',
        qty: 1,
        enhance: 3,
        equip_slot: 'weapon',
        ask_price: 10000,
        status: 'listed',
        expires_at: new Date(nowMs + 3600_000).toISOString()
      },
      { itemsById: GameData.ITEMS, equipTemplates: GameData.EQUIP_TEMPLATES, callerCharacterId: 'buyer_1' }
    );
    const stackListing = normalizeMarketListingRow(
      {
        listing_id: 'lst_st_1',
        seller_character_id: 'seller_1',
        seller_name: '판매자',
        item_id: 'star_iron',
        qty: 5,
        enhance: 0,
        equip_slot: null,
        ask_price: 10000,
        status: 'listed',
        expires_at: new Date(nowMs + 3600_000).toISOString()
      },
      { itemsById: GameData.ITEMS, equipTemplates: GameData.EQUIP_TEMPLATES, callerCharacterId: 'buyer_1' }
    );

    expect(
      evaluateMarketPurchase({ buyer: player, buyerCharacterId: 'buyer_1', listing: equipListing, nowMs }).code
    ).toBe('BUYER_BAG_FULL');
    expect(
      evaluateMarketPurchase({ buyer: player, buyerCharacterId: 'buyer_1', listing: stackListing, nowMs }).code
    ).toBe('BUYER_BAG_FULL');

    // 정확히 150/150 상태에서도 구매 잠금 유지
    player.bagEquips = makeBag(150);
    expect(computeShopPurchaseBounds({ item: redPotion, player }).canBuy).toBe(false);
    expect(computeShopPurchaseBounds({ item: knightSword, player }).canBuy).toBe(false);

    // 가방을 149칸으로 비우면 소모품·장비·위탁 구매 모두 즉시 정상 활성화
    player.bagEquips = makeBag(149);
    expect(computeShopPurchaseBounds({ item: redPotion, player }).canBuy).toBe(true);
    expect(computeShopPurchaseBounds({ item: identifyScroll, player }).canBuy).toBe(true);
    expect(computeShopPurchaseBounds({ item: knightSword, player }).canBuy).toBe(true);
    expect(
      evaluateMarketPurchase({ buyer: player, buyerCharacterId: 'buyer_1', listing: equipListing, nowMs }).canBuy
    ).toBe(true);
    expect(
      evaluateMarketPurchase({ buyer: player, buyerCharacterId: 'buyer_1', listing: stackListing, nowMs }).canBuy
    ).toBe(true);
  });

  it('4) 철갑기사 반격 태세(counter_stance)는 지속시간(8초)과 쿨타임(8초)이 일치해 공백 없이 연속 유지되고, 자동사냥 교전 중 상시 갱신되어야 한다', () => {
    const knightCls = GameData.CLASSES.knight;
    expect(knightCls.secondarySkill.id).toBe('counter_stance');
    expect(knightCls.secondarySkill.duration).toBe(8);
    expect(knightCls.secondarySkill.cooldown).toBe(8);

    const treeCounter = knightCls.skillTree.find((s) => s.id === 'counter_stance');
    expect(treeCounter?.duration).toBe(8);
    expect(treeCounter?.cooldown).toBe(8);

    // HP 100% 상태에서도 교전 중(engagedCount >= 1) + 버프 만료 + 보존 MP 이상이면 오토가 반격 태세를 즉시 유지
    const planActive = decideAutoActions({
      autoHunt: true,
      classId: 'knight',
      level: 30,
      hp: 500,
      maxHp: 500,
      mp: 120,
      maxMp: 150,
      settings: { autoUseSkill: true, mpReservePct: 20 },
      cooldowns: { primary: 0, secondary: 0 },
      stock: {},
      buffs: { counterStanceRemainSec: 0 },
      primary: knightCls.primarySkill,
      secondary: knightCls.secondarySkill,
      skills: knightCls.skillTree,
      hasTarget: true,
      engagedCount: 1
    });
    expect(planActive.skill?.id).toBe('counter_stance');

    // 반격 태세가 이미 유지 중이면 중복 시전하지 않고 공격 스킬(shock_stun)로 전환
    const planWhileBuffed = decideAutoActions({
      autoHunt: true,
      classId: 'knight',
      level: 30,
      hp: 500,
      maxHp: 500,
      mp: 120,
      maxMp: 150,
      settings: { autoUseSkill: true, mpReservePct: 20 },
      cooldowns: { primary: 0, secondary: 0 },
      stock: {},
      buffs: { counterStanceRemainSec: 4.5, secondaryActive: true },
      primary: knightCls.primarySkill,
      secondary: knightCls.secondarySkill,
      skills: knightCls.skillTree,
      hasTarget: true,
      engagedCount: 1
    });
    expect(planWhileBuffed.skill?.id).toBe('shock_stun');

    // 실제 전투 도메인에서 시전 -> 8.0초 경과 -> 즉시 재시전 성공 확인
    const player = GameData.createNewCharacter('반격기사', 'knight', '1234', '1111');
    player.level = 30;
    const derivedStats = GameData.calcPlayerStats(player);
    player.hp = derivedStats.maxHp;
    player.mp = derivedStats.maxMp;
    const state = {
      player,
      derivedStats,
      actorState: {
        pose: 'idle',
        facing: 'down',
        primarySkillCd: 0,
        secondarySkillCd: 0,
        skillCooldowns: {},
        skillGcdTimer: 0,
        castAnimTimer: 0,
        cancelLockTimer: 0,
        stunTimer: 0
      },
      groundEffects: [],
      monsters: [],
      callbacks: {}
    };
    const combat = createCombatDomain({ state, actions: {} });
    const firstCast = combat.useSecondarySkill();
    expect(firstCast.ok).toBe(true);
    expect(player.buffs.counterStanceRemainSec).toBe(8);
    expect(state.actorState.secondarySkillCd).toBe(8);

    // 8.0초 경과 시 버프 만료와 동시에 쿨타임도 0초가 되어 즉시 재시전 가능
    player.buffs.counterStanceRemainSec = Math.max(0, player.buffs.counterStanceRemainSec - 8.0);
    state.actorState.secondarySkillCd = Math.max(0, state.actorState.secondarySkillCd - 8.0);
    state.actorState.skillGcdTimer = 0;
    state.actorState.cancelLockTimer = 0;

    const secondCast = combat.useSecondarySkill();
    expect(secondCast.ok).toBe(true);
    expect(player.buffs.counterStanceRemainSec).toBe(8);
  });

  it('5) Phase C31 SQL 마이그레이션이 창고 슬롯 분리(1000..1099), 150칸 슬롯 할당(50..199), 가방>=150 구매 잠금, 권한 및 리로드를 모두 포함해야 한다', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20270102020000_phase_c31_bag_150_overflow_pickup_and_counter_stance.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain("'warehouse_slot_base', 1000");
    expect(sql).toContain("'equip_bag_slots', 150");
    expect(sql).toContain("'max_save_items', 1150");
    expect(sql).toContain('generate_series(50, 199)');
    expect(sql).toContain('if v_bag_equip_count >= 150 then');
    expect(sql).toContain("notify pgrst, 'reload schema';");
  });
});
