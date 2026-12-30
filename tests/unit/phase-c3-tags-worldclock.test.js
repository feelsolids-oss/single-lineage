import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  WORLD_CLOCK_CYCLE_MS,
  WORLD_PHASES,
  DEFAULT_DAY_WORLD_CLOCK,
  resolveWorldClock,
  createFixedWorldClock,
  computeWorldLightingCoefficients
} from '../../src/core/worldClock.js';
import {
  VALID_MONSTER_TAGS,
  MONSTER_TAG_LABELS,
  HOLY_WATER_ITEM_ID,
  HOLY_WATER_DURATION_SEC,
  HOLY_WATER_UNDEAD_BONUS,
  MAX_TAG_AFFINITY_BONUS,
  NIGHT_UNDEAD_AWAKENING,
  SINGLE_PARTY_BATCH_EXP_CAP,
  computeTagAffinityMultiplier,
  calcCombatDamageWithAffinity,
  calcMeleeDamage,
  getEnchantBonus,
  buildClassWeaponDpsMatrix,
  resolveNightUndeadAwakening,
  applyNightAwakeningMonsterMetrics,
  applyNightAwakeningKillRewards,
  normalizeAutoSettings
} from '../../src/core/rules.js';
import {
  decideAutoActions,
  evaluateAutoHolyWater
} from '../../src/core/autoPolicy.js';
import {
  AUTO_SETTINGS_STORAGE_KEY,
  AUTO_SETTINGS_SCHEMA_VERSION,
  sanitizeAutoSettings,
  deserializeAutoSettings,
  serializeAutoSettings
} from '../../src/core/autoSettingsStore.js';
import {
  validateMonstersDoc,
  validateItemsDoc,
  validateClassesDoc
} from '../../src/data/schema.js';
import { DEFAULT_CONTENT_DOCS, loadAllContent } from '../../src/data/loader.js';
import { GameData } from '../../src/data/gameData.js';
import { encodeMonsterSnapshot, decodeMonsterTuple } from '../../src/net/monsterSnapshot.js';
import { createMonsterState, updateMonsterAI, MONSTER_STATES } from '../../src/ai/monsterAI.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { VALTRA_PALETTE_32, isPaletteHex } from '../../src/ui/palette.js';
import { FLOATER_STYLE_SPECS, PARTICLE_PALETTE_PRESETS } from '../../src/gfx/combatFx.js';
import { createRendererDomain, paletteKeyToRgba } from '../../src/game/renderer.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { buildAutoPolicyPanelHtml } from '../../src/ui/autoPolicyPanel.js';
import { buildTargetTagBadgesModel } from '../../src/ui/uiController.js';

function createHeadlessHarness() {
  const logs = [];
  const noopClient = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => false,
    sendCombat: () => false,
    sendState: () => false,
    flushPriorityEvent: () => false,
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const noopPresence = {
    attach: () => {},
    detach: () => {},
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => [],
    getOnlineCount: () => 0
  };
  const state = {
    net: { RealtimeClient: noopClient, PresenceManager: noopPresence, ready: Promise.resolve() },
    callbacks: {
      onLog: (m) => logs.push(String(m)),
      onHudUpdate: () => {},
      onOpenModal: () => {},
      onInventoryChanged: () => {}
    }
  };
  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  const renderer = Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, renderer, entities, combat, loop, logs };
}

describe('[Phase C3] 종족·원소 약점 태그 · 정화의 성수 축성 버프 · 결정론적 주야간 사이클', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
  });

  afterEach(() => {
    PowerSaveManager.exitPowerSave();
    vi.restoreAllMocks();
  });

  it('1) worldClock.js: 24분 주기(dawn 3m / day 9m / dusk 3m / night 9m) 경계값 결정론, 한국어 공식 라벨 및 조명 계수를 순수 산출해야 한다', () => {
    expect(WORLD_CLOCK_CYCLE_MS).toBe(1_440_000);
    expect(WORLD_PHASES.dawn.durationMs).toBe(180_000);
    expect(WORLD_PHASES.day.durationMs).toBe(540_000);
    expect(WORLD_PHASES.dusk.durationMs).toBe(180_000);
    expect(WORLD_PHASES.night.durationMs).toBe(540_000);

    // 인자 생략·비정상 입력 시 테스트 결정론 보호 기본값 day 보장
    expect(resolveWorldClock()).toEqual(DEFAULT_DAY_WORLD_CLOCK);
    expect(resolveWorldClock(null).phaseId).toBe('day');
    expect(resolveWorldClock(NaN).phaseId).toBe('day');

    // 경계값 전환 정밀 검증
    const cDawnStart = resolveWorldClock(0);
    expect(cDawnStart).toMatchObject({
      phaseId: 'dawn',
      label: '새벽',
      isDawn: true,
      phaseProgress: 0,
      cycleProgress: 0
    });
    expect(cDawnStart.ambientDarkness).toBeGreaterThan(0);
    expect(cDawnStart.lanternIntensity).toBeGreaterThan(0);

    const cDawnEnd = resolveWorldClock(179_999);
    expect(cDawnEnd.phaseId).toBe('dawn');
    expect(cDawnEnd.ambientDarkness).toBeLessThan(cDawnStart.ambientDarkness);

    const cDayStart = resolveWorldClock(180_000);
    expect(cDayStart).toMatchObject({
      phaseId: 'day',
      label: '낮',
      isDay: true,
      ambientDarkness: 0,
      lanternIntensity: 0
    });
    expect(resolveWorldClock(719_999).phaseId).toBe('day');

    const cDuskStart = resolveWorldClock(720_000);
    const cDuskEnd = resolveWorldClock(899_999);
    expect(cDuskStart).toMatchObject({ phaseId: 'dusk', label: '황혼', isDusk: true });
    expect(cDuskEnd.phaseId).toBe('dusk');
    expect(cDuskEnd.ambientDarkness).toBeGreaterThan(cDuskStart.ambientDarkness);
    expect(cDuskEnd.lanternIntensity).toBeGreaterThan(cDuskStart.lanternIntensity);

    const cNightStart = resolveWorldClock(900_000);
    const cNightEnd = resolveWorldClock(1_439_999);
    expect(cNightStart).toMatchObject({
      phaseId: 'night',
      label: '밤',
      isNight: true,
      ambientDarkness: 0.52,
      lanternIntensity: 1
    });
    expect(cNightEnd.phaseId).toBe('night');

    // 정확히 1주기(1,440,000ms) 경과 시 새벽 시작점과 완전 일치 (패킷 0건 모듈러 결정론)
    expect(resolveWorldClock(1_440_000)).toEqual(cDawnStart);
    const arbitraryUtc = 1_765_432_109_876;
    expect(resolveWorldClock(arbitraryUtc + WORLD_CLOCK_CYCLE_MS * 17)).toEqual(
      resolveWorldClock(arbitraryUtc)
    );
    expect(resolveWorldClock(-540_000).phaseId).toBe('night');

    for (const pid of ['dawn', 'day', 'dusk', 'night']) {
      const coeff = computeWorldLightingCoefficients(pid, 0.5);
      expect(coeff.ambientDarkness).toBeGreaterThanOrEqual(0);
      expect(coeff.ambientDarkness).toBeLessThanOrEqual(1);
      expect(coeff.lanternIntensity).toBeGreaterThanOrEqual(0);
      expect(coeff.lanternIntensity).toBeLessThanOrEqual(1);
    }
  });

  it('2) 데이터 스키마·하위 호환·정화의 성수 카탈로그: 11종 몬스터 태그, tags 생략 호환, 비표준 태그 검출 및 도라 상점/언데드 드롭 연결을 보장해야 한다', () => {
    expect(VALID_MONSTER_TAGS).toEqual([
      'undead',
      'fire',
      'beast',
      'construct',
      'demon',
      'humanoid'
    ]);
    expect(MONSTER_TAG_LABELS.undead).toBe('언데드');
    expect(MONSTER_TAG_LABELS.fire).toBe('화염');

    // 실제 몬스터 11종 표준 태그 할당 확인
    expect(GameData.MONSTERS.skeleton_archer.tags).toEqual(['undead']);
    expect(GameData.MONSTERS.ash_necromancer.tags).toEqual(['undead']);
    expect(GameData.MONSTERS.ember_tomb_lord.tags).toEqual(['undead', 'fire']);
    expect(GameData.MONSTERS.flame_imp.tags).toEqual(['fire']);
    expect(GameData.MONSTERS.stone_golem.tags).toEqual(['construct']);
    expect(GameData.MONSTERS.meadow_hound.tags).toEqual(['beast']);
    expect(GameData.MONSTERS.reed_boar.tags).toEqual(['beast']);
    expect(GameData.MONSTERS.wolf_kin.tags).toEqual(['beast']);
    expect(GameData.MONSTERS.bear_kin.tags).toEqual(['beast']);
    expect(GameData.MONSTERS.orc_warrior.tags).toEqual(['humanoid']);
    expect(GameData.MONSTERS.hoof_archer.tags).toEqual(['demon']);

    // 하위 호환: tags 생략 몬스터는 빈 배열 [] 로 정규화
    const omittedDoc = {
      schemaVersion: 1,
      monsters: [
        {
          ...DEFAULT_CONTENT_DOCS.monsters.monsters[0],
          id: 'legacy_tagless_mob',
          tags: undefined
        }
      ]
    };
    const omittedRes = validateMonstersDoc(omittedDoc, { logger: null, strict: true });
    expect(omittedRes.ok).toBe(true);
    expect(omittedRes.valid[0].tags).toEqual([]);

    // 비표준 태그 및 잘못된 vsTags 검출 확인
    const badMobRes = validateMonstersDoc(
      {
        schemaVersion: 1,
        monsters: [
          {
            ...DEFAULT_CONTENT_DOCS.monsters.monsters[0],
            id: 'bad_tag_mob',
            tags: ['alien_mech']
          }
        ]
      },
      { logger: null, strict: true }
    );
    expect(badMobRes.ok).toBe(false);
    expect(badMobRes.errors[0].field).toBe('tags[0]');

    const badItemRes = validateItemsDoc(
      {
        schemaVersion: 1,
        items: [
          {
            ...DEFAULT_CONTENT_DOCS.items.items.find((i) => i.id === 'sword_oath'),
            id: 'bad_vstag_sword',
            vsTags: { undead: 1.5 }
          }
        ]
      },
      { logger: null, strict: true }
    );
    expect(badItemRes.ok).toBe(false);
    expect(badItemRes.errors[0].field).toBe('vsTags.undead');

    const badClassRes = validateClassesDoc(
      {
        schemaVersion: 1,
        classes: [
          {
            ...DEFAULT_CONTENT_DOCS.classes.classes[0],
            primarySkill: {
              ...DEFAULT_CONTENT_DOCS.classes.classes[0].primarySkill,
              vsTags: { invalid_race: 0.2 }
            }
          }
        ]
      },
      { logger: null, strict: true }
    );
    expect(badClassRes.ok).toBe(false);

    // 정화의 성수 스펙·상점 카탈로그·언데드 전용 드롭 연결 확인
    const holyTpl = GameData.CONSUMABLES[HOLY_WATER_ITEM_ID];
    expect(holyTpl).toBeDefined();
    expect(holyTpl.name).toBe('정화의 성수');
    expect(holyTpl.duration).toBe(HOLY_WATER_DURATION_SEC);
    expect(holyTpl.vsTags).toEqual({ undead: HOLY_WATER_UNDEAD_BONUS, demon: 0.15 });
    expect(GameData.SHOP_CATALOG.consumables).toContain(HOLY_WATER_ITEM_ID);

    const loaded = loadAllContent(DEFAULT_CONTENT_DOCS, { logger: null });
    expect(
      loaded.DROP_TABLES.drops_skeleton_archer.some((e) => e.itemId === HOLY_WATER_ITEM_ID)
    ).toBe(true);
    expect(
      loaded.DROP_TABLES.drops_ash_necromancer.some((e) => e.itemId === HOLY_WATER_ITEM_ID)
    ).toBe(true);
    expect(
      loaded.DROP_TABLES.drops_ember_tomb_lord.some((e) => e.itemId === HOLY_WATER_ITEM_ID)
    ).toBe(true);
    expect(
      loaded.DROP_TABLES.drops_flame_imp.some((e) => e.itemId === HOLY_WATER_ITEM_ID)
    ).toBe(false);
  });

  it('3) rules.js: 종족·원소 태그 약점 피해 배율, +35% 합산 상한 클램프 및 전 태그 시그니처 무기 DPS 위계(영웅 < 교차 전설 < 시그니처 전설) 불변을 보장해야 한다', () => {
    // 무관한 태그 -> 배율 1.0, isWeaknessHit = false
    const noMatch = computeTagAffinityMultiplier({
      targetTags: ['beast'],
      weaponVsTags: { undead: 0.15 },
      skillVsTags: { construct: 0.08 },
      holyWaterActive: true
    });
    expect(noMatch).toEqual({
      multiplier: 1,
      bonus: 0,
      rawBonus: 0,
      isWeaknessHit: false,
      clamped: false,
      matchedTags: []
    });

    // 단일 언데드 적중: 무기(+0.06) + 정화의 성수(+0.18) = +0.24 (1.24x)
    const undeadHit = computeTagAffinityMultiplier({
      targetTags: ['undead'],
      weaponVsTags: { undead: 0.06 },
      holyWaterActive: true
    });
    expect(undeadHit).toEqual({
      multiplier: 1.24,
      bonus: 0.24,
      rawBonus: 0.24,
      isWeaknessHit: true,
      clamped: false,
      matchedTags: ['undead']
    });

    // 과도한 중첩 상한(+35%) 클램프: 심판의 대검(+0.15) + 유성 낙하(+0.12) + 정화의 성수(+0.18) = +0.45 -> +0.35 클램프
    const clampedHit = computeTagAffinityMultiplier({
      targetTags: ['undead', 'fire'],
      weaponVsTags: { undead: 0.15 },
      skillVsTags: { undead: 0.12 },
      holyWaterActive: true
    });
    expect(clampedHit.rawBonus).toBeCloseTo(0.45, 4);
    expect(clampedHit.bonus).toBe(MAX_TAG_AFFINITY_BONUS);
    expect(clampedHit.multiplier).toBe(1.35);
    expect(clampedHit.clamped).toBe(true);
    expect(clampedHit.isWeaknessHit).toBe(true);

    // 실제 피해 공식 연동 확인
    const baseDmg = calcCombatDamageWithAffinity({
      atk: 160,
      targetDef: 65,
      damageMult: 1.0,
      variance: 1.0,
      targetTags: ['beast']
    });
    const weakDmg = calcCombatDamageWithAffinity({
      atk: 160,
      targetDef: 65,
      damageMult: 1.0,
      variance: 1.0,
      targetTags: ['undead'],
      weaponVsTags: { undead: 0.15 },
      holyWaterActive: true
    });
    expect(baseDmg.isWeaknessHit).toBe(false);
    expect(weakDmg.isWeaknessHit).toBe(true);
    expect(weakDmg.damage).toBe(Math.round(baseDmg.damage * 1.33));

    // 전 태그·복합 태그·성수 유무 전체 조합에서 영웅 < 공용 교차 전설 < 클래스 시그니처 전설 DPS 위계 불변 검증
    const tagScenarios = [
      null,
      [],
      ['undead'],
      ['fire'],
      ['beast'],
      ['construct'],
      ['demon'],
      ['humanoid'],
      ['undead', 'fire']
    ];
    const hierarchyChecks = [
      { classId: 'knight', hero: 'sword_oath', crossLeg: 'sword_hellfire', sigLeg: 'sword_judgment' },
      { classId: 'elf', hero: 'wp_elf_3', crossLeg: 'sword_hellfire', sigLeg: 'bow_abyss' },
      { classId: 'wizard', hero: 'wp_wiz_3', crossLeg: 'sword_hellfire', sigLeg: 'staff_ember' },
      { classId: 'dark', hero: 'dual_obsidian', crossLeg: 'sword_hellfire', sigLeg: 'dual_thunder' },
      { classId: 'dark', hero: 'dual_obsidian', crossLeg: 'sword_judgment', sigLeg: 'dual_thunder' }
    ];

    for (const tags of tagScenarios) {
      for (const holyWaterActive of [false, true]) {
        const rows = buildClassWeaponDpsMatrix({
          classesById: GameData.CLASSES,
          itemsList: GameData.EQUIP_TEMPLATES,
          level: 25,
          targetDef: 84,
          hasteActive: true,
          targetTags: tags,
          holyWaterActive,
          calcDamageFn: calcMeleeDamage,
          getEnchantBonusFn: getEnchantBonus
        });
        const find = (cid, wid) => rows.find((r) => r.classId === cid && r.weaponId === wid);

        for (const h of hierarchyChecks) {
          const heroRow = find(h.classId, h.hero);
          const crossRow = find(h.classId, h.crossLeg);
          const sigRow = find(h.classId, h.sigLeg);
          expect(sigRow.combatDps).toBeGreaterThan(crossRow.combatDps);
          expect(crossRow.combatDps).toBeGreaterThan(heroRow.combatDps);
        }
      }
    }
  });

  it('4) 야간 언데드 각성 & 11원소 스냅샷 호환: night 비안전지대에서만 언데드 공격력·어그로(+1.2타일)·처치 보상(+12%)이 강화되어야 한다', () => {
    // 낮 / 안전지대 / 비언데드 -> 비활성
    expect(
      resolveNightUndeadAwakening({ tags: ['undead'], phaseId: 'day', inSafeZone: false }).active
    ).toBe(false);
    expect(
      resolveNightUndeadAwakening({ tags: ['undead'], phaseId: 'night', inSafeZone: true }).active
    ).toBe(false);
    expect(
      resolveNightUndeadAwakening({ tags: ['beast'], phaseId: 'night', inSafeZone: false }).active
    ).toBe(false);

    // 밤 + 비안전지대 + 언데드(복합 태그 보스 포함) -> 각성 활성
    const bossAwk = resolveNightUndeadAwakening({
      tags: ['undead', 'fire'],
      phaseId: 'night',
      inSafeZone: false
    });
    expect(bossAwk).toEqual({
      active: true,
      atkMult: NIGHT_UNDEAD_AWAKENING.atkMult,
      aggroRangeBonusTiles: 1.2,
      expMult: 1.12,
      curMult: 1.12
    });

    const skelTpl = GameData.MONSTERS.skeleton_archer; // aggroRange = 5.4, atk = 18
    const dayMetrics = applyNightAwakeningMonsterMetrics({
      atk: skelTpl.atk,
      aggroRange: skelTpl.aggroRange,
      tags: skelTpl.tags,
      phaseId: 'day',
      inSafeZone: false
    });
    const nightMetrics = applyNightAwakeningMonsterMetrics({
      atk: skelTpl.atk,
      aggroRange: skelTpl.aggroRange,
      tags: skelTpl.tags,
      phaseId: 'night',
      inSafeZone: false
    });
    expect(dayMetrics).toMatchObject({ active: false, atk: 18, aggroRange: 5.4 });
    expect(nightMetrics).toMatchObject({
      active: true,
      atk: Math.round(18 * 1.11),
      aggroRange: 6.6
    });

    // AI 어그로 반응 사거리 검증: 6.2타일 거리(낮 5.4 초과, 밤 6.6 이하)에서 낮에는 비반응, 밤에는 즉시 추격 전이
    const targetAt62 = { x: 16.2, y: 10, hp: 200 };
    const mobDay = createMonsterState(skelTpl, { x: 10, y: 10 }, 'skel_day');
    updateMonsterAI(mobDay, { target: targetAt62 }, 0.1); // phase 생략 -> 기본값 day
    expect(mobDay.aiState).toBe(MONSTER_STATES.IDLE);

    const mobNight = createMonsterState(skelTpl, { x: 10, y: 10 }, 'skel_night');
    updateMonsterAI(mobNight, { target: targetAt62, worldPhase: 'night', inSafeZone: false }, 0.1);
    expect(mobNight.aiState).toBe(MONSTER_STATES.CHASE);

    // 비언데드(돌 골렘, aggroRange=4.8)는 밤에도 5.5타일 거리에서 비반응
    const golemNight = createMonsterState(GameData.MONSTERS.stone_golem, { x: 10, y: 10 }, 'golem_night');
    updateMonsterAI(
      golemNight,
      { target: { x: 15.5, y: 10, hp: 200 }, worldPhase: 'night', inSafeZone: false },
      0.1
    );
    expect(golemNight.aiState).toBe(MONSTER_STATES.IDLE);

    // 야간 처치 보상(+12%) 및 서버 RPC 상한(api_party_distribute_exp <= 100,000, api_save_progress <= 50,000,000) 호환
    const bossTpl = GameData.MONSTERS.ember_tomb_lord;
    const bossNightReward = applyNightAwakeningKillRewards({
      exp: bossTpl.exp,
      cur: bossTpl.goldMax,
      tags: bossTpl.tags,
      phaseId: 'night',
      inSafeZone: false
    });
    expect(bossNightReward.exp).toBe(Math.round(bossTpl.exp * 1.12));
    expect(bossNightReward.cur).toBe(Math.round(bossTpl.goldMax * 1.12));
    expect(bossNightReward.exp).toBeLessThan(SINGLE_PARTY_BATCH_EXP_CAP);

    // 오픈필드 11원소 몬스터 스냅샷 튜플 불변 검증
    const { packet } = encodeMonsterSnapshot({
      monsters: [mobNight],
      mapId: 'ash_forest',
      forceFull: true
    });
    expect(packet.m).toHaveLength(1);
    expect(packet.m[0]).toHaveLength(11);
    const decoded = decodeMonsterTuple(packet.m[0], packet.a, packet.cm);
    expect(decoded.monsterId).toBe('skeleton_archer');
  });

  it('5) autoPolicy & autoSettingsStore: 언데드 교전 시에만 정화의 성수 자동 복용(야수·골렘·속삭임 섬 낭비 0건) 및 v1 하위 호환을 보장해야 한다', async () => {
    // 1. valtra.autoSettings.v1 하위 호환: 구버전 저장본에 autoUseHolyWater 누락 시 기본값 true 복원
    expect(AUTO_SETTINGS_STORAGE_KEY).toBe('valtra.autoSettings.v1');
    expect(AUTO_SETTINGS_SCHEMA_VERSION).toBe(1);
    const legacyV1Payload = JSON.stringify({
      v: 1,
      settings: {
        autoPotionPct: 65,
        autoReturnPct: 25,
        mpReservePct: 20,
        autoGreenPotion: true
      }
    });
    const restored = deserializeAutoSettings(legacyV1Payload);
    expect(restored.autoPotionPct).toBe(65);
    expect(restored.autoGreenPotion).toBe(true);
    expect(restored.autoUseHolyWater).toBe(true);

    const toggledOff = deserializeAutoSettings(
      serializeAutoSettings({ ...restored, autoUseHolyWater: false })
    );
    expect(toggledOff.autoUseHolyWater).toBe(false);
    expect(sanitizeAutoSettings(null).autoUseHolyWater).toBe(true);
    expect(normalizeAutoSettings({ autoUseHolyWater: false }).autoUseHolyWater).toBe(false);

    const panelHtml = buildAutoPolicyPanelHtml({ autoUseHolyWater: true });
    expect(panelHtml).toContain('chkAutoUseHolyWater');
    expect(panelHtml).toContain('언데드 교전 시 정화의 성수 자동 사용');
    expect(panelHtml).not.toMatch(/style="[^"]*\d+px/);

    // 2. 순수 의사결정(evaluateAutoHolyWater & decideAutoActions) 검증
    const baseSnap = {
      autoHunt: true,
      hp: 180,
      maxHp: 200,
      mp: 60,
      maxMp: 80,
      inSafeZone: false,
      settings: { autoUseHolyWater: true },
      stock: { holy_water: 3 },
      buffs: { holyWaterRemainSec: 0 },
      hasTarget: true
    };

    // 야수(이리수인)·골렘(돌 골렘)·화염 단독(불꽃 임프) 타겟 -> 발동 0건
    for (const nonUndeadTags of [['beast'], ['construct'], ['fire'], ['demon'], ['humanoid'], []]) {
      const plan = decideAutoActions({ ...baseSnap, targetTags: nonUndeadTags });
      expect(plan.consumables.some((c) => c.id === HOLY_WATER_ITEM_ID)).toBe(false);
    }

    // whisper_isle 안전지대 -> 언데드 태그가 주어져도 발동 0건
    const safePlan = decideAutoActions({
      ...baseSnap,
      inSafeZone: true,
      targetTags: ['undead']
    });
    expect(safePlan.consumables).toHaveLength(0);

    // 언데드 및 복합 태그 보스(['undead', 'fire']) -> 즉시 1개 발동
    const undeadPlan = decideAutoActions({ ...baseSnap, targetTags: ['undead'] });
    expect(undeadPlan.consumables.some((c) => c.id === HOLY_WATER_ITEM_ID)).toBe(true);
    const bossPlan = decideAutoActions({ ...baseSnap, targetTags: ['undead', 'fire'] });
    expect(bossPlan.consumables.some((c) => c.id === HOLY_WATER_ITEM_ID)).toBe(true);

    // 버프 이미 활성 중(holyWaterRemainSec > 0) 또는 토글 OFF -> 중복 발동 0건
    expect(
      decideAutoActions({
        ...baseSnap,
        targetTags: ['undead'],
        buffs: { holyWaterRemainSec: 120 }
      }).consumables.some((c) => c.id === HOLY_WATER_ITEM_ID)
    ).toBe(false);
    expect(
      evaluateAutoHolyWater({
        autoUseHolyWater: false,
        hp: 100,
        inSafeZone: false,
        holyWaterRemainSec: 0,
        holyWaterStock: 5,
        targetTags: ['undead']
      }).shouldConsume
    ).toBe(false);

    // 3. 인게임 런타임 combat.updateAutoBuffs 통합 검증
    const h = createHeadlessHarness();
    const hero = GameData.createNewCharacter('성수검증기사', 'knight');
    hero.consumables.holy_water = 3;
    hero.autoSettings.autoUseHolyWater = true;
    h.loop.startSession('1234', hero.nickname, '1111', hero);
    h.loop.stopLoop();
    h.combat.recalcStats();

    // (a) 속삭임 섬 안전지대 -> 소모 0건
    h.entities.enterMap('whisper_isle', undefined, undefined, true);
    h.state.actorState.autoHunt = true;
    h.combat.updateAutoBuffs();
    expect(hero.consumables.holy_water).toBe(3);
    expect(hero.buffs.holyWaterRemainSec).toBe(0);

    // (b) 잿빛 숲에서 돌 골렘(construct) 타겟팅 -> 소모 0건
    h.entities.enterMap('ash_forest', 20, 20, true);
    h.state.monsters.forEach((m) => {
      m.x = 45;
      m.y = 45;
      m.aiState = 'idle';
    });
    const golemMob = createMonsterState(GameData.MONSTERS.stone_golem, { x: 21, y: 20 }, 'test_golem');
    const skelMob = createMonsterState(GameData.MONSTERS.skeleton_archer, { x: 21, y: 20 }, 'test_skel');
    h.state.monsters.push(golemMob, skelMob);
    h.state.actorState.autoHunt = true;
    h.state.actorState.targetMonster = golemMob;
    h.combat.updateAutoBuffs();
    expect(hero.consumables.holy_water).toBe(3);
    expect(hero.buffs.holyWaterRemainSec).toBe(0);

    // (c) 해골 병사 궁수(undead) 타겟 전환 -> 즉시 1개 소모 및 300초 축성 버프 활성, 연속 틱 중복 소모 0건
    h.state.actorState.targetMonster = skelMob;
    h.combat.updateAutoBuffs();
    expect(hero.consumables.holy_water).toBe(2);
    expect(hero.buffs.holyWaterRemainSec).toBe(300);
    h.combat.updateAutoBuffs();
    expect(hero.consumables.holy_water).toBe(2);

    await h.loop.disconnectMultiplayer();
  });

  it('6) 32색 팔레트 조명·약점 FX·OLED 절전 생략 및 타겟 태그 HUD 모델 무결성을 보장해야 한다', async () => {
    // 1. 약점 플로터 및 파티클 색상이 전부 VALTRA_PALETTE_32 소속인지 검증
    expect(isPaletteHex(FLOATER_STYLE_SPECS.weakness.fillColor)).toBe(true);
    expect(isPaletteHex(FLOATER_STYLE_SPECS.weakness.accentColor)).toBe(true);
    expect(isPaletteHex(FLOATER_STYLE_SPECS.weakness.outlineColor)).toBe(true);
    for (const col of PARTICLE_PALETTE_PRESETS.weakness) {
      expect(VALTRA_PALETTE_32).toContain(col);
    }

    const indigoRgba = paletteKeyToRgba('cloth_indigo', 0.5);
    expect(indigoRgba).toBe('rgba(45, 53, 84, 0.5)');

    // 2. OLED 절전 모드 활성 시 주야간 조명 및 월드 드로우 즉시 생략 검증
    const h = createHeadlessHarness();
    const hero = GameData.createNewCharacter('조명검증', 'elf');
    h.loop.startSession('1234', hero.nickname, '1111', hero);
    h.loop.stopLoop();
    h.loop.setWorldClockOverride(createFixedWorldClock('night', 0.5));
    expect(h.loop.getState().worldClock.phaseId).toBe('night');
    expect(h.loop.getState().worldClock.label).toBe('밤');

    const fillRectSpy = vi.fn();
    h.state.canvas = { width: 640, height: 360 };
    h.state.ctx = {
      imageSmoothingEnabled: true,
      fillStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: fillRectSpy,
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
    };

    PowerSaveManager.enterPowerSave(1_700_000_000_000);
    expect(h.renderer.renderTorchLightingAndVignette(GameData.MAPS.ash_forest)).toBe(false);
    expect(fillRectSpy).not.toHaveBeenCalled();

    PowerSaveManager.exitPowerSave();
    expect(h.renderer.renderTorchLightingAndVignette(GameData.MAPS.ash_forest)).toBe(true);
    expect(h.state.ctx.imageSmoothingEnabled).toBe(false);
    expect(fillRectSpy).toHaveBeenCalled();

    // 3. 타겟 태그 HUD 모델: [언데드], [화염] 및 야간 필드에서만 [야간 각성] 추가 검증
    const bossDayBadges = buildTargetTagBadgesModel({
      tags: ['undead', 'fire'],
      phaseId: 'day',
      inSafeZone: false
    });
    expect(bossDayBadges.map((b) => b.text)).toEqual(['[언데드]', '[화염]']);

    const bossNightBadges = buildTargetTagBadgesModel({
      tags: ['undead', 'fire'],
      phaseId: 'night',
      inSafeZone: false
    });
    expect(bossNightBadges.map((b) => b.text)).toEqual(['[언데드]', '[화염]', '[야간 각성]']);

    const beastNightBadges = buildTargetTagBadgesModel({
      tags: ['beast'],
      phaseId: 'night',
      inSafeZone: false
    });
    expect(beastNightBadges.map((b) => b.text)).toEqual(['[야수]']);

    await h.loop.disconnectMultiplayer();
  });
});
