import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import {
  WHISPER_RETURN_SCROLL_ID,
  RANDOM_LEAP_SCROLL_ID,
  FORM_IMPRINT_SCROLL_CANONICAL_ID,
  LEGACY_SCROLL_UNIFICATION_MAP,
  resolveCanonicalScrollId,
  consolidateLegacyScrollConsumables,
  getUnifiedScrollStock
} from '../../src/core/movementScrolls.js';
import { CANONICAL_SHOP_CATALOG_PRICES } from '../../src/core/shopPurchase.js';
import { StorageService } from '../../src/net/storage.js';
import { createMonsterState } from '../../src/ai/monsterAI.js';
import {
  stepMeleeBehavior,
  BOSS_AOE_OUT_RANGE_DELAY_SEC,
  BOSS_AOE_BLOCKED_DELAY_SEC
} from '../../src/ai/behaviors/melee.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function createHarness(classId = 'elf', level = 10) {
  if (!SoundEngine.isMuted?.()) {
    SoundEngine.toggleMute?.();
  }
  const state = {
    canvas: null,
    ctx: null,
    keysHeld: {},
    net: {
      RealtimeClient: {
        on: () => () => {},
        connectRoom: async () => ({ ok: false }),
        disconnectRoom: async () => {},
        sendMove: () => false,
        sendFx: () => false,
        sendState: () => false,
        getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
      },
      PresenceManager: {
        attach: () => {},
        detach: () => {},
        updateState: () => {},
        onChange: () => () => {},
        getOnlineList: () => [],
        getOnlineCount: () => 1
      },
      ready: Promise.resolve()
    },
    callbacks: {
      onLog: () => {},
      onHudUpdate: () => {},
      onOpenModal: () => {},
      onInventoryChanged: () => {}
    }
  };

  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: (msg, cat = 'info') => state.callbacks.onLog(msg, cat)
  };
  const ctx = { state, actions };
  const renderer = Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));

  const player = GameData.createNewCharacter('광역검증사수', classId);
  player.level = level;
  player.autoSettings.autoPotionPct = 0;
  player.autoSettings.autoReturnPct = 0;
  state.player = player;
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;
  player.mp = state.derivedStats.maxMp;

  entities.enterMap('ash_forest', 20.0, 20.0, true);
  state.monsters = [];
  state.respawnQueue = [];
  state.groundDrops.length = 0;
  state.activeTelegraphs = [];

  return { state, actions, renderer, entities, combat, input, loop, player };
}

describe('[Phase C26] 보스 광역 공격·자동회피 삭제·주문서 통합·축복 주문서 상점 제거 검증', () => {
  it('1) 모든 보스 몬스터가 반경 10.5타일 이상의 광역 원형 패턴을 보유하고, 원거리 카이팅·지형 끼임 상태에서 회피 불가 광역 충격파(boss_aoe)를 발동한다', () => {
    const bosses = Object.values(GameData.MONSTERS).filter((m) => m.isBoss);
    expect(bosses).toHaveLength(6);

    for (const bossDef of bosses) {
      const domainPatterns = (bossDef.patterns || []).filter(
        (p) => p.shape === 'circle' && p.radius >= 10.5 && p.triggerRange >= 15.0
      );
      expect(domainPatterns.length, `${bossDef.id} 광역 원형 패턴 필수`).toBeGreaterThanOrEqual(1);
    }

    // A. 카이팅(사거리 밖 추격 지연 >= BOSS_AOE_OUT_RANGE_DELAY_SEC) 시 boss_aoe 충격파 발동 검증
    const kiteBoss = createMonsterState(
      GameData.MONSTERS.ember_tomb_lord,
      { x: 20.0, y: 20.0, homeX: 20.0, homeY: 20.0 },
      'boss_kite_check',
      { attackCd: 0 }
    );
    let capturedKiteAttack1 = null;
    const kiteStep1 = stepMeleeBehavior(
      kiteBoss,
      {
        target: { x: 27.5, y: 20.0, hp: 500 },
        canMove: () => true,
        onAttack: (_mob, atkPayload) => {
          capturedKiteAttack1 = atkPayload;
        }
      },
      0.4
    );
    expect(kiteStep1.attacked).toBe(false);
    expect(capturedKiteAttack1).toBeNull();

    let capturedKiteAttack2 = null;
    const kiteStep2 = stepMeleeBehavior(
      kiteBoss,
      {
        target: { x: 28.5, y: 20.0, hp: 500 },
        canMove: () => true,
        onAttack: (_mob, atkPayload) => {
          capturedKiteAttack2 = atkPayload;
        }
      },
      BOSS_AOE_OUT_RANGE_DELAY_SEC
    );
    expect(kiteStep2.attacked).toBe(true);
    expect(kiteStep2.bossAoe).toBe(true);
    expect(capturedKiteAttack2).not.toBeNull();
    expect(capturedKiteAttack2.kind).toBe('boss_aoe');
    expect(capturedKiteAttack2.cannotEvade).toBe(true);
    expect(capturedKiteAttack2.aoeRadius).toBeGreaterThanOrEqual(12);

    // B. 장애물·지형 끼임(canMove === false, 지연 >= BOSS_AOE_BLOCKED_DELAY_SEC) 시 즉시 boss_aoe 발동 검증
    const stuckBoss = createMonsterState(
      GameData.MONSTERS.ember_tomb_lord,
      { x: 20.0, y: 20.0, homeX: 20.0, homeY: 20.0 },
      'boss_stuck_check',
      { attackCd: 0 }
    );
    let capturedStuckAttack = null;
    const stuckStep = stepMeleeBehavior(
      stuckBoss,
      {
        target: { x: 26.0, y: 20.0, hp: 500 },
        canMoveTo: () => false,
        onAttack: (_mob, atkPayload) => {
          capturedStuckAttack = atkPayload;
        }
      },
      BOSS_AOE_BLOCKED_DELAY_SEC + 0.05
    );
    expect(stuckStep.attacked).toBe(true);
    expect(stuckStep.bossAoe).toBe(true);
    expect(capturedStuckAttack).not.toBeNull();
    expect(capturedStuckAttack.kind).toBe('boss_aoe');
    expect(capturedStuckAttack.cannotEvade).toBe(true);

    // C. 실전 루프에서 저레벨(Lv.8) 원거리 엘프가 기둥 뒤 끼임/걸어치기를 시도해도 광역 충격파에 피격되어 무피해 처치가 불가능함
    const h = createHarness('elf', 8);
    const savedProps = GameData.MAPS.ash_forest.props;
    GameData.MAPS.ash_forest.props = [
      { type: 'ruin_pillar', x: 21.1, y: 20.0, radius: 0.85 },
      { type: 'ruin_pillar', x: 20.8, y: 21.0, radius: 0.85 },
      { type: 'ruin_pillar', x: 20.8, y: 19.0, radius: 0.85 }
    ];
    try {
      const liveBoss = createMonsterState(
        GameData.MONSTERS.ember_tomb_lord,
        { x: 20.0, y: 20.0, homeX: 20.0, homeY: 20.0 },
        'live_anti_cheese_boss',
        { attackCd: 0 }
      );
      liveBoss.aggroed = true;
      h.state.monsters.push(liveBoss);
      h.player.x = 25.6; // 엘프 사거리(5.8) 끝자락 + 기둥 벽 너머
      h.player.y = 20.0;
      const initialHp = h.player.hp;

      for (let tick = 1; tick <= 30; tick += 1) {
        h.loop.stepTick(0.05, 1000 + tick * 50, 1000 + tick * 50);
        if (h.player.hp <= 0) break;
      }
      expect(h.player.hp).toBeLessThan(initialHp);
      expect(liveBoss.hp).toBeGreaterThan(liveBoss.maxHp * 0.9);
    } finally {
      GameData.MAPS.ash_forest.props = savedProps;
    }
  });

  it('2) 중복 주문서 3쌍(귀환·무작위 도약·형상 각인)이 단일 정본 아이템으로 통합되고 드랍 테이블에 구형 중복 주문서가 0건이다', () => {
    expect(LEGACY_SCROLL_UNIFICATION_MAP).toEqual({
      return_scroll: WHISPER_RETURN_SCROLL_ID,
      teleport_scroll: RANDOM_LEAP_SCROLL_ID,
      poly_scroll: FORM_IMPRINT_SCROLL_CANONICAL_ID
    });
    expect(resolveCanonicalScrollId('return_scroll')).toBe('whisper_return_scroll');
    expect(resolveCanonicalScrollId('teleport_scroll')).toBe('random_leap_scroll');
    expect(resolveCanonicalScrollId('poly_scroll')).toBe('form_imprint_scroll');
    expect(resolveCanonicalScrollId('blessed_scroll')).toBe('blessed_scroll');

    // 신규 캐릭터 초기 지급품에 구형 중복 주문서 수량이 0이고 정본 주문서로 합산 지급되어야 함
    const starterHero = GameData.createNewCharacter('초기지급검증', 'knight');
    expect(starterHero.consumables.return_scroll || 0).toBe(0);
    expect(starterHero.consumables.teleport_scroll || 0).toBe(0);
    expect(starterHero.consumables.poly_scroll || 0).toBe(0);
    expect(starterHero.consumables.whisper_return_scroll).toBe(11);
    expect(starterHero.consumables.random_leap_scroll).toBe(18);
    expect(starterHero.consumables.form_imprint_scroll).toBe(5);

    // 인플레이스 병합 및 9999 상한 캡 검증
    const bag = {
      return_scroll: 4,
      whisper_return_scroll: 7,
      teleport_scroll: 9995,
      random_leap_scroll: 10,
      poly_scroll: 3,
      hp_potion_s: 12
    };
    const mergedBag = consolidateLegacyScrollConsumables(bag);
    expect(mergedBag).toEqual({
      return_scroll: 0,
      whisper_return_scroll: 11,
      teleport_scroll: 0,
      random_leap_scroll: 9999,
      poly_scroll: 0,
      form_imprint_scroll: 3,
      hp_potion_s: 12
    });
    expect(getUnifiedScrollStock(mergedBag, 'return_scroll')).toBe(11);
    expect(getUnifiedScrollStock(mergedBag, 'whisper_return_scroll')).toBe(11);

    // StorageService 역직렬화(hydrateCharacter) & 직렬화(buildProgressPatch) 시 가방·개인 창고 자동 통합 검증
    const hydrated = StorageService.hydrateCharacter({
      character: {
        id: '00000000-0000-0000-0000-000000000260',
        name: '주문서통합검증',
        class_id: 'knight',
        level: 20,
        exp: 0,
        cur: 5000,
        warehouse_cur: 0,
        last_map: 'whisper_isle',
        last_x: 13,
        last_y: 15
      },
      items: [
        { item_id: 'return_scroll', qty: 5, equipped: false, bag_slot: 0 },
        { item_id: 'whisper_return_scroll', qty: 6, equipped: false, bag_slot: 1 },
        { item_id: 'teleport_scroll', qty: 8, equipped: false, bag_slot: 2 },
        { item_id: 'poly_scroll', qty: 4, equipped: false, bag_slot: 3 }
      ],
      warehouse: [],
      alignment: 500
    });

    expect(hydrated.consumables.return_scroll || 0).toBe(0);
    expect(hydrated.consumables.teleport_scroll || 0).toBe(0);
    expect(hydrated.consumables.poly_scroll || 0).toBe(0);
    expect(hydrated.consumables.whisper_return_scroll).toBe(11);
    expect(hydrated.consumables.random_leap_scroll).toBe(8);
    expect(hydrated.consumables.form_imprint_scroll).toBe(4);

    hydrated.consumables.poly_scroll = 2;
    const patch = StorageService.buildProgressPatch(hydrated);
    const savedItemIds = patch.items.map((r) => r.item_id);
    expect(savedItemIds).not.toContain('return_scroll');
    expect(savedItemIds).not.toContain('teleport_scroll');
    expect(savedItemIds).not.toContain('poly_scroll');
    expect(patch.items.find((r) => r.item_id === 'form_imprint_scroll')?.qty).toBe(6);

    // 모든 드랍 테이블에서 구형 중복 주문서 드랍이 0건이어야 함
    for (const [tableId, entries] of Object.entries(GameData.DROP_TABLES)) {
      for (const entry of entries) {
        expect(
          ['return_scroll', 'teleport_scroll', 'poly_scroll'].includes(entry.itemId),
          `${tableId}에 구형 주문서 ${entry.itemId} 잔존 금지`
        ).toBe(false);
      }
    }
  });

  it('3) 축복의 강화 서(blessed_scroll)·정화의 성수(holy_water)와 구형 중복 주문서 3종이 상점 판매 목록(31종) 및 최신 SQL api_shop_buy에서 완전히 제외된다', () => {
    const removedShopIds = ['blessed_scroll', 'return_scroll', 'teleport_scroll', 'poly_scroll'];
    const shopIds = [
      ...GameData.SHOP_CATALOG.consumables,
      ...GameData.SHOP_CATALOG.equipment
    ];

    expect(shopIds).toHaveLength(32);
    expect(Object.keys(CANONICAL_SHOP_CATALOG_PRICES)).toHaveLength(32);
    expect(new Set(shopIds)).toEqual(new Set(Object.keys(CANONICAL_SHOP_CATALOG_PRICES)));
    expect(GameData.ITEMS.holy_water).toBeUndefined();
    expect(shopIds).not.toContain('holy_water');
    expect(CANONICAL_SHOP_CATALOG_PRICES.holy_water).toBeUndefined();

    for (const removedId of removedShopIds) {
      expect(GameData.ITEMS[removedId]).toBeDefined(); // 기존 배포 아이템 ID 자체는 보존(불변식 ③)
      expect(GameData.ITEMS[removedId].shopCategory).toBeUndefined();
      expect(shopIds).not.toContain(removedId);
      expect(CANONICAL_SHOP_CATALOG_PRICES[removedId]).toBeUndefined();
    }

    // 통합 정본 주문서 3종과 일반 강화 주문서는 정상 판매 유지
    for (const keptId of [
      'whisper_return_scroll',
      'random_leap_scroll',
      'form_imprint_scroll',
      'weapon_scroll',
      'armor_scroll'
    ]) {
      expect(shopIds).toContain(keptId);
      expect(CANONICAL_SHOP_CATALOG_PRICES[keptId]).toBeGreaterThan(0);
    }

    // C27 SQL 마이그레이션 api_shop_buy 카탈로그 31종 1:1 일치 검증
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase',
      'migrations',
      '20270101203000_phase_c27_affix_purify_recovery_holy_water_remove.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sqlSrc = fs.readFileSync(sqlPath, 'utf8');

    const tupleRe =
      /\('([a-z0-9_]+)',\s*(\d+)::bigint,\s*(true|false),\s*(null|'weapon'|'helm'|'armor'|'sub'|'cloak')::text\)/g;
    const sqlPrices = {};
    let match;
    while ((match = tupleRe.exec(sqlSrc)) !== null) {
      sqlPrices[match[1]] = Number(match[2]);
    }
    expect(Object.keys(sqlPrices)).toHaveLength(31);
    const { identify_scroll: _addedInC28, ...c27CatalogPrices } = CANONICAL_SHOP_CATALOG_PRICES;
    expect(sqlPrices).toEqual(c27CatalogPrices);
    expect(sqlSrc).toContain("'shop_catalog_count', 31");
    expect(sqlSrc).toContain("'holy_water_removed', true");
    expect(sqlSrc).toContain("notify pgrst, 'reload schema'");
  });
});
