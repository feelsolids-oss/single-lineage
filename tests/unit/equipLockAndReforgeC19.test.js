import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { GameEngine } from '../../src/core/gameEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createSaveGate } from '../../src/core/saveGate.js';
import { EQUIP_AFFIX_IDS } from '../../src/core/equipAffixes.js';
import {
  REFORGE_COST_BY_RARITY,
  isEquipLocked,
  getReforgeRecipeForItem,
  rollReforgedEquipAffix,
  evaluateEquipReforge
} from '../../src/core/equipLockAndReforge.js';
import { partitionBagEquipsForBatchSell } from '../../src/core/equipAutoSell.js';
import { canSalvageDuplicateLegendary, salvageDuplicateLegendary } from '../../src/core/rules.js';
import { buildEnhanceAttemptViewModel } from '../../src/ui/enhanceView.js';
import {
  computeInventoryDomSignature,
  computeEquipmentDomSignature
} from '../../src/ui/inventoryScrollGuard.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[Phase C19] 장비 잠금(🔒) 보호 & 감정 재연마(🔮 리롤) 규칙·엔진·SQL·UI 계약 회귀 테스트', () => {
  afterEach(() => {
    SessionManager.clearSession();
    StorageService.clearSession();
    vi.restoreAllMocks();
  });

  it('1) 감정 재연마(rollReforgedEquipAffix)는 100% 유효 8종 접두를 부여하며, 기존 affixId와 절대 중복되지 않아야 하고 등급별 비용·재료 판정(evaluateEquipReforge)이 정확해야 한다', () => {
    expect(REFORGE_COST_BY_RARITY.common.croniaCost).toBe(1200);
    expect(REFORGE_COST_BY_RARITY.rare.croniaCost).toBe(3800);
    expect(REFORGE_COST_BY_RARITY.hero.croniaCost).toBe(100000);
    expect(REFORGE_COST_BY_RARITY.legend.croniaCost).toBe(500000);

    expect(getReforgeRecipeForItem({ rarity: 'unique' }).rarity).toBe('hero');
    expect(getReforgeRecipeForItem({ grade: 'legendary' }).rarity).toBe('legend');

    // 무접두(null) 장비 재연마 시 100% 유효 8종 중 하나 부여
    for (let i = 0; i < 80; i += 1) {
      const rolled = rollReforgedEquipAffix({
        slot: 'weapon',
        currentAffixId: null,
        rng: () => (i % 80) / 80
      });
      expect(EQUIP_AFFIX_IDS).toContain(rolled);
    }

    // 기존 affixId가 있을 때 모든 8종에 대해 100회씩 재연마해도 동일 옵션 중복이 0건이어야 함
    for (const prevId of EQUIP_AFFIX_IDS) {
      for (let step = 0; step < 50; step += 1) {
        const nextWeapon = rollReforgedEquipAffix({
          slot: 'weapon',
          currentAffixId: prevId,
          rng: () => step / 50
        });
        const nextRing = rollReforgedEquipAffix({
          slot: 'ring1',
          currentAffixId: prevId,
          rng: () => step / 50
        });
        const nextArmor = rollReforgedEquipAffix({
          slot: 'armor',
          currentAffixId: prevId,
          rng: () => step / 50
        });
        expect(EQUIP_AFFIX_IDS).toContain(nextWeapon);
        expect(EQUIP_AFFIX_IDS).toContain(nextRing);
        expect(EQUIP_AFFIX_IDS).toContain(nextArmor);
        expect(nextWeapon).not.toBe(prevId);
        expect(nextRing).not.toBe(prevId);
        expect(nextArmor).not.toBe(prevId);
      }
    }

    const heroSword = {
      uid: 'eq_hero_1',
      templateId: 'sword_oath',
      rarity: 'unique',
      affixId: 'sturdy',
      locked: false
    };
    const playerShortMat = {
      cur: 20000,
      consumables: { star_iron: 0, arcane_parchment_scrap: 3 }
    };
    const evShortMat = evaluateEquipReforge({
      item: heroSword,
      player: playerShortMat,
      itemsById: GameData.ITEMS
    });
    expect(evShortMat.canReforge).toBe(false);
    expect(evShortMat.code).toBe('INSUFFICIENT_MATERIALS');

    const playerShortCur = {
      cur: 99999,
      consumables: { star_iron: 2, arcane_parchment_scrap: 5 }
    };
    const evShortCur = evaluateEquipReforge({
      item: heroSword,
      player: playerShortCur,
      itemsById: GameData.ITEMS
    });
    expect(evShortCur.canReforge).toBe(false);
    expect(evShortCur.code).toBe('INSUFFICIENT_CRONIA');

    const playerReady = {
      cur: 100000,
      consumables: { star_iron: 1, arcane_parchment_scrap: 3 }
    };
    const evOk = evaluateEquipReforge({
      item: heroSword,
      player: playerReady,
      itemsById: GameData.ITEMS
    });
    expect(evOk.canReforge).toBe(true);
    expect(evOk.code).toBe('OK');

    const evLocked = evaluateEquipReforge({
      item: { ...heroSword, locked: true },
      player: playerReady,
      itemsById: GameData.ITEMS
    });
    expect(evLocked.canReforge).toBe(false);
    expect(evLocked.code).toBe('ITEM_LOCKED');
  });

  it('2) 잠금(locked: true) 장비는 일괄 판매·중복 전설 분해·모루/두루마리 강화·감정 재연마에서 100% 차단되고, 장착/해제 및 직렬화·복원(serialize <-> hydrate)에서는 잠금이 온전히 유지되어야 한다', async () => {
    const player = GameData.createNewCharacter('잠금수호자', 'knight', '1234', '1111');
    player.level = 50;
    player.cur = 100000;
    player.gold = 100000;
    player.consumables.weapon_scroll = 5;
    player.consumables.star_iron = 10;
    player.consumables.hellfire_ember = 10;
    player.bagEquips = [];

    const lockedRareSword = {
      uid: 'eq_locked_rare',
      templateId: 'wp_knight_2',
      itemId: 'wp_knight_2',
      name: '강철 기사검',
      slot: 'weapon',
      equipCategory: 'weapon',
      rarity: 'rare',
      enchant: 0,
      affixId: 'vampiric',
      locked: true
    };
    const unlockedRareSword = {
      uid: 'eq_unlocked_rare',
      templateId: 'wp_knight_2',
      itemId: 'wp_knight_2',
      name: '강철 기사검',
      slot: 'weapon',
      equipCategory: 'weapon',
      rarity: 'rare',
      enchant: 0,
      affixId: null,
      locked: false
    };
    const dupLegend1 = {
      uid: 'eq_leg_locked',
      templateId: 'sword_judgment',
      itemId: 'sword_judgment',
      name: '심판의 대검',
      slot: 'weapon',
      equipCategory: 'weapon',
      rarity: 'legend',
      grade: 'legendary',
      enchant: 7,
      affixId: 'fierce',
      locked: true
    };
    const dupLegend2 = {
      uid: 'eq_leg_unlocked',
      templateId: 'sword_judgment',
      itemId: 'sword_judgment',
      name: '심판의 대검',
      slot: 'weapon',
      equipCategory: 'weapon',
      rarity: 'legend',
      grade: 'legendary',
      enchant: 0,
      affixId: null,
      locked: false
    };

    player.bagEquips.push(lockedRareSword, unlockedRareSword, dupLegend1, dupLegend2);

    // 2-1) 일괄 판매 시 protectAffixed=false 여도 locked 장비는 100% 보존됨
    const batchPart = partitionBagEquipsForBatchSell(player.bagEquips, {
      rarities: ['common', 'rare', 'hero'],
      protectAffixed: false,
      maxEnhance: 0,
      equipTemplates: GameData.EQUIP_TEMPLATES,
      itemsById: GameData.ITEMS
    });
    expect(batchPart.soldItems.map((x) => x.item.uid)).toEqual(['eq_unlocked_rare']);
    expect(batchPart.keptItems.map((x) => x.uid)).toContain('eq_locked_rare');

    // 2-2) 중복 전설 분해 시 locked 전설은 ITEM_LOCKED 차단, unlocked 전설은 정상 분해 가능
    const itemsMap = { ...GameData.CONSUMABLES, ...GameData.EQUIP_TEMPLATES };
    expect(canSalvageDuplicateLegendary(player, 2, itemsMap)).toEqual({
      ok: false,
      code: 'ITEM_LOCKED'
    });
    expect(salvageDuplicateLegendary(player, 2, itemsMap).code).toBe('ITEM_LOCKED');
    expect(canSalvageDuplicateLegendary(player, 3, itemsMap).ok).toBe(true);

    // 2-3) 강화 뷰모델 차단
    const enhVm = buildEnhanceAttemptViewModel({
      item: dupLegend1,
      template: GameData.EQUIP_TEMPLATES.sword_judgment,
      scrollCount: 5,
      curBalance: 100000,
      catalystCount: 5
    });
    expect(enhVm.isLocked).toBe(true);
    expect(enhVm.canAttempt).toBe(false);
    expect(enhVm.buttonLabel).toContain('잠금 보호 중');

    // 2-4) 전투 도메인에서 강화·재연마 차단 및 잠금 상태 유지 장착/해제 검증
    const saveCalls = [];
    const state = {
      player,
      derivedStats: {},
      actorState: {},
      socialState: {
        partyMembers: [],
        partyInvites: [],
        guild: null,
        guildMembers: [],
        trade: null,
        mails: [],
        unreadMailCount: 0,
        unclaimedMailCount: 0,
        alignmentScore: 500
      },
      socialMutationLockCount: 0,
      saveGate: createSaveGate(),
      worldTime: 10,
      callbacks: {
        onLog: () => {},
        onHudUpdate: () => {},
        onInventoryChanged: () => {}
      }
    };
    const actions = {
      log: () => {},
      saveCurrentCharacter: vi.fn(async (silent) => {
        saveCalls.push(silent);
        return { ok: true };
      })
    };
    const combat = createCombatDomain({ state, actions });
    combat.recalcStats();

    // 잠금 상태에서 강화 시도 -> ITEM_LOCKED 거부
    const encBlocked = combat.performEnchant('weapon_scroll', 'eq_leg_locked');
    expect(encBlocked.ok).toBe(false);
    expect(encBlocked.code).toBe('ITEM_LOCKED');

    // 잠금 상태에서 재연마 시도 -> ITEM_LOCKED 거부
    const reforgeBlocked = await combat.reforgeEquipAffix('eq_leg_locked');
    expect(reforgeBlocked.ok).toBe(false);
    expect(reforgeBlocked.code).toBe('ITEM_LOCKED');

    // 잠금 상태에서 장착 및 장착 해제는 자유롭게 허용되고 locked: true 가 그대로 유지됨
    const eqRes = combat.equipItemFromBag('eq_leg_locked');
    expect(eqRes.ok).toBe(true);
    expect(isEquipLocked(player.equipment.weapon)).toBe(true);
    expect(player.equipment.weapon.uid).toBe('eq_leg_locked');

    // DOM 시그니처가 잠금 토글을 즉시 감지해야 함
    const sigLockedInv = computeInventoryDomSignature(player, { selectedInvUid: 'eq_leg_locked' });
    const sigLockedEq = computeEquipmentDomSignature(player, state.derivedStats, {
      selectedEquipSlot: 'weapon'
    });

    const toggleOff = combat.toggleEquipLock('eq_leg_locked');
    expect(toggleOff.ok).toBe(true);
    expect(toggleOff.locked).toBe(false);
    expect(computeInventoryDomSignature(player, { selectedInvUid: 'eq_leg_locked' })).not.toBe(
      sigLockedInv
    );
    expect(
      computeEquipmentDomSignature(player, state.derivedStats, { selectedEquipSlot: 'weapon' })
    ).not.toBe(sigLockedEq);

    const toggleOn = combat.toggleEquipLock('eq_leg_locked');
    expect(toggleOn.ok).toBe(true);
    expect(toggleOn.locked).toBe(true);

    // 직렬화 -> 복원(buildProgressPatch -> hydrateCharacter) 왕복 시 장착·가방·창고 locked 상태 100% 보존
    player.warehouse.equips.push({
      uid: 'eq_wh_locked',
      templateId: 'cloak_abyss_veil',
      itemId: 'cloak_abyss_veil',
      name: '심연 장막 망토',
      slot: 'cloak',
      equipCategory: 'armor',
      rarity: 'hero',
      enchant: 4,
      affixId: 'warding',
      locked: true
    });

    const patch = StorageService.buildProgressPatch(player);
    const equippedItems = patch.items.filter((r) => r.equipped === true);
    const bagItems = patch.items.filter((r) => !r.equipped && r.bag_slot >= 50 && r.bag_slot < 1000);
    const whItems = patch.items.filter((r) => !r.equipped && r.bag_slot >= 1000);

    const hydrated = StorageService.hydrateCharacter({
      character: {
        id: 'char_c19_1',
        name: player.name,
        class_id: player.classId,
        level: player.level,
        exp: player.exp,
        cur: player.cur,
        warehouse_cur: 0
      },
      items: [
        ...equippedItems,
        ...patch.items.filter((r) => !r.equipped && r.bag_slot < 50),
        ...bagItems
      ],
      warehouse: whItems
    });

    expect(hydrated.equipment.weapon?.locked).toBe(true);
    expect(hydrated.equipment.weapon?.affixId).toBe('fierce');
    expect(
      hydrated.bagEquips.find((e) => e.templateId === 'wp_knight_2' && e.affixId === 'vampiric')
        ?.locked
    ).toBe(true);
    expect(
      hydrated.bagEquips.find((e) => e.templateId === 'wp_knight_2' && !e.affixId)?.locked
    ).toBe(false);
    expect(hydrated.warehouse.equips[0]?.locked).toBe(true);
    expect(hydrated.warehouse.equips[0]?.affixId).toBe('warding');
  });

  it('3) 서버 권위 감정 재연마(reforgeEquipAffix)는 사전 더티 플러시 후 RPC 스냅샷을 반영하고, 선택 장비 uid 보존 및 파생 전투 능력치(흡혈 lifeOnHit 등)를 즉시 재계산하며 GameEngine 32개 공개 키 불변식을 유지해야 한다', async () => {
    expect(Object.keys(GameEngine)).toHaveLength(32);
    expect(typeof GameEngine.toggleEquipLock).toBe('function');
    expect(typeof GameEngine.reforgeEquipAffix).toBe('function');

    const player = GameData.createNewCharacter('비전연마사', 'knight', '1234', '1111');
    player.level = 48;
    player.cur = 130000;
    player.gold = 130000;
    player.bagEquips = [];
    player.consumables.star_iron = 3;
    player.consumables.arcane_parchment_scrap = 6;
    player.equipment.weapon = {
      uid: 'eq_selected_hero_wp',
      rowId: 701,
      templateId: 'sword_oath',
      itemId: 'sword_oath',
      name: '서약의 장검',
      slot: 'weapon',
      equipCategory: 'weapon',
      rarity: 'hero',
      enchant: 8,
      affixId: 'sturdy',
      locked: false
    };

    const state = {
      player,
      derivedStats: {},
      actorState: {},
      socialState: {
        partyMembers: [],
        partyInvites: [],
        guild: null,
        guildMembers: [],
        trade: null,
        mails: [],
        unreadMailCount: 0,
        unclaimedMailCount: 0,
        alignmentScore: 500
      },
      socialMutationLockCount: 0,
      saveGate: createSaveGate(),
      worldTime: 25,
      callbacks: {
        onLog: () => {},
        onHudUpdate: () => {},
        onInventoryChanged: () => {}
      }
    };
    const actions = {
      log: () => {},
      saveCurrentCharacter: vi.fn(async () => ({ ok: true }))
    };
    const combat = createCombatDomain({ state, actions });
    combat.recalcStats();
    expect(state.derivedStats.lifeOnHit || 0).toBe(0);

    const rpcSpy = vi.spyOn(StorageService, 'reforgeEquipAffix').mockResolvedValue({
      ok: true,
      source: 'remote',
      target_row_id: 701,
      item_id: 'sword_oath',
      enhance: 8,
      equipped: true,
      equip_slot: 'weapon',
      bag_slot: null,
      rarity: 'hero',
      previous_affix_id: 'sturdy',
      new_affix_id: 'vampiric',
      new_affix_tier: 2,
      random_stats: { affix_tier: 2 },
      cronia_cost: 100000,
      cur: 30000,
      items: [
        {
          id: 701,
          item_id: 'sword_oath',
          enhance: 8,
          qty: 1,
          bag_slot: null,
          equip_slot: 'weapon',
          equipped: true,
          durability: 100,
          bound: false,
          affix_id: 'vampiric',
          locked: false
        },
        {
          id: 702,
          item_id: 'star_iron',
          enhance: 0,
          qty: 2,
          bag_slot: 0,
          equip_slot: null,
          equipped: false,
          durability: 100,
          bound: false,
          affix_id: null,
          locked: false
        },
        {
          id: 703,
          item_id: 'arcane_parchment_scrap',
          enhance: 0,
          qty: 3,
          bag_slot: 1,
          equip_slot: null,
          equipped: false,
          durability: 100,
          bound: false,
          affix_id: null,
          locked: false
        }
      ],
      warehouse: []
    });

    const res = await combat.reforgeEquipAffix('eq_selected_hero_wp');
    expect(res.ok).toBe(true);
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(rpcSpy.mock.calls[0][0]).toMatchObject({
      character_item_id: 701,
      item_id: 'sword_oath',
      enhance: 8,
      equipped: true,
      equip_slot: 'weapon'
    });
    expect(res.previousAffixId).toBe('sturdy');
    expect(res.newAffixId).toBe('vampiric');
    expect(res.uid).toBe('eq_selected_hero_wp');
    expect(player.equipment.weapon.uid).toBe('eq_selected_hero_wp');
    expect(player.equipment.weapon.affixId).toBe('vampiric');
    expect(player.cur).toBe(30000);
    expect(player.consumables.star_iron).toBe(2);
    expect(player.consumables.arcane_parchment_scrap).toBe(3);
    expect(state.derivedStats.lifeOnHit).toBe(3);
  });

  it('4) Phase C19 SQL 마이그레이션(character_items.locked, 소셜 외부 이전 ITEM_LOCKED 차단, api_reforge_equip_affix 65종 장비 전수 매핑) 및 UI 컨트롤러 잠금·재연마 계약이 일치해야 한다', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20270101040000_phase_c19_equip_lock_and_affix_reforge.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('add column if not exists locked boolean not null default false');
    expect(sql).toContain("'schema_version', '20270101040000_phase_c19_equip_lock_and_affix_reforge'");
    expect(sql).toContain("'equip_lock_enabled', true");
    expect(sql).toContain("'equip_affix_reforge_enabled', true");
    expect(sql).toContain('create or replace function public.api_reforge_equip_affix');
    expect(sql).toContain("'ITEM_LOCKED'");

    // data/items.json 내 모든 장비 아이템(97종)이 최신 api_reforge_equip_affix CASE 분기에 빠짐없이 등록되어 있는지 검증
    const latestReforgeSqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20270102180000_phase_c47_c51_sets_gear_visual_sync.sql'
    );
    const combinedSql = fs.existsSync(latestReforgeSqlPath)
      ? `${sql}\n${fs.readFileSync(latestReforgeSqlPath, 'utf8')}`
      : sql;
    const itemsJson = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/items.json'), 'utf8')
    );
    const allEquipDefs = (itemsJson.items || []).filter(
      (it) => it.slot && it.slot !== 'consumable' && it.slot !== 'material'
    );
    expect(allEquipDefs.length).toBeGreaterThanOrEqual(97);
    for (const eqDef of allEquipDefs) {
      expect(combinedSql).toContain(`'${eqDef.id}'`);
    }

    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    expect(uiSrc).toContain('btnToggleEquipLock');
    expect(uiSrc).toContain('btnReforgeEquipAffix');
    expect(uiSrc).toContain('btnPdToggleLock');
    expect(uiSrc).toContain('btnPdReforgeAffix');
    expect(uiSrc).toContain('ITEM_LOCKED');
  });
});
