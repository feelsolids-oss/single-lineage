import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { buildAllCollectionSealsList } from '../../src/core/gmConsole.js';
import {
  PROOF_TOWER_MAP_ID,
  PROOF_TOWER_BASE_MAX_STAGE,
  PROOF_TOWER_DEEP_MIN_STAGE,
  PROOF_TOWER_MAX_STAGE,
  PROOF_TOWER_DEEP_MIN_LEVEL,
  PROOF_TOWER_WEEK_MS,
  PROOF_TOWER_STAGES,
  PROOF_TOWER_WEEKLY_AFFIX_SEASONS,
  PROOF_TOWER_SEASON_GATE_STAGES,
  PROOF_TOWER_SEASON_GATE_REWARDS,
  getProofTowerStageSpec,
  isProofTowerDeepStage,
  resolveProofTowerWeekCycle,
  resolveProofTowerWeeklyAffixSeason,
  getProofTowerSeasonRotationPreview,
  resolveProofTowerEffectiveStageSpec,
  computeProofTowerStageClearReward,
  computeProofTowerWeeklyReward,
  sanitizeProofTowerProgress,
  evaluateProofTowerEntry,
  evaluateProofTowerReadiness
} from '../../src/core/proofTower.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { resolveWorldClock } from '../../src/core/worldClock.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createTowerHarness() {
  const noopClient = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    switchMap: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    flushPriorityEvent: () => false,
    setDensity: () => null,
    getThrottleState: () => null,
    sendFx: () => false,
    sendCombat: () => false,
    sendState: () => false,
    getCurrentMapId: () => '',
    getHandoffState: () => 'IDLE',
    getActiveChannelTopics: () => [],
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const noopPresence = {
    attach: () => {},
    detach: () => {},
    beginMapHandoff: () => false,
    completeMapHandoff: () => false,
    switchMap: async () => ({ ok: false }),
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => [],
    getOnlineCount: () => 0,
    getMapId: () => ''
  };
  const state = {
    net: { RealtimeClient: noopClient, PresenceManager: noopPresence, ready: Promise.resolve() },
    worldClockProvider: resolveWorldClock,
    worldClock: resolveWorldClock(Date.now()),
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
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, entities, combat, input, loop };
}

function buildMaxedC34EndgameCharacter() {
  const ch = Object.assign(GameData.createNewCharacter('초월단검', 'dark'), {
    level: 60,
    statPoints: 0,
    bonusStats: { str: 177 },
    cur: 5000000,
    gold: 5000000,
    unlockedSkills: ['abyss_fang'],
    unlockedCompanions: [
      'hellfire_ember_spirit',
      'verdant_wind_spirit',
      'abyss_bone_sentinel',
      'ash_wolf_familiar'
    ],
    activeCompanionId: 'hellfire_ember_spirit',
    equipCollection: buildAllCollectionSealsList(GameData.ITEMS),
    ancientRelic: {
      earned_exp: 80000000,
      spent_exp: 65600000,
      relics: {
        relic_crimson_blade: 10,
        relic_iron_bastion: 10,
        relic_arcane_chalice: 10,
        relic_wyrm_sovereign: 10
      },
      slot_awakenings: {
        weapon: 5,
        sub: 5,
        helm: 5,
        armor: 5,
        cloak: 5,
        gloves: 5,
        boots: 5,
        ring1: 5,
        ring2: 5,
        necklace: 5
      }
    },
    talents: {
      dark_twin_fang: 4,
      dark_night_reflex: 4,
      dark_phantom_flurry: 4,
      dark_eclipse_execution: 3
    }
  });

  const gearSpec = [
    ['weapon', 'dual_thunder', 30, 'fierce'],
    ['sub', 'archwyrm_heart_aegis', 30, 'sturdy'],
    ['helm', 'wyrmscale_crest_helm', 30, 'sturdy'],
    ['armor', 'wyrmscale_plate_armor', 30, 'warding'],
    ['cloak', 'cloak_abyss_veil', 30, 'vampiric'],
    ['necklace', 'neck_archwyrm_fang', 30, 'fierce'],
    ['ring1', 'ring_abyss_seal', 30, 'vampiric'],
    ['ring2', 'ring_abyss_seal', 30, 'fierce'],
    ['gloves', 'gloves_wyrm_grip', 30, 'vampiric'],
    ['boots', 'boots_ash_strider', 30, 'sturdy']
  ];
  for (const [slot, tid, ench, affix] of gearSpec) {
    const inst = GameData.instantiateEquip(tid, ench, affix, {
      affixTier: 5,
      identified: true
    });
    inst.slot = slot;
    inst.identified = true;
    inst.affixTier = 5;
    inst.randomStats = { affix_tier: 5 };
    ch.equipment[slot] = inst;
  }

  ch.consumables.conc_potion = 9999;
  ch.consumables.swift_elixir = 500;
  ch.consumables.valor_draught = 500;
  ch.consumables.form_imprint_scroll = 500;
  ch.consumables.soul_bond_stone = 500;
  ch.buffs = {
    ...ch.buffs,
    hasteRemainSec: 600,
    companionRemainSec: 600,
    hasteStage1RemainSec: 600,
    hasteStage2ItemId: 'valor_draught',
    hasteStage2RemainSec: 600,
    tacticalFormId: 'form_valtra_archon',
    tacticalFormRemainSec: 600
  };
  ch.autoSettings = {
    ...ch.autoSettings,
    autoPotionPct: 88,
    autoUseSkill: true,
    autoAttackSkill: true,
    autoSurvivalSkill: true,
    skillAuto: { shadow_strike: true, shadow_evasion: true, abyss_fang: true }
  };
  return ch;
}

describe('[Phase C36] 증명의 탑 심층(21~40단계) & 주간 변칙 어픽스 시즌제', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    StorageService.clearSession();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
  });

  afterEach(() => {
    StorageService.clearSession();
    vi.restoreAllMocks();
  });

  it('1) 1~40단계 카탈로그의 난이도가 단조 증가하고 C36 SQL 마이그레이션 보상·메타와 1:1 일치해야 한다', () => {
    expect(PROOF_TOWER_MAX_STAGE).toBe(40);
    expect(PROOF_TOWER_BASE_MAX_STAGE).toBe(20);
    expect(PROOF_TOWER_DEEP_MIN_STAGE).toBe(21);
    expect(PROOF_TOWER_STAGES).toHaveLength(40);
    expect(PROOF_TOWER_WEEKLY_AFFIX_SEASONS).toHaveLength(6);
    expect(Object.keys(GameData.MAPS)).toHaveLength(12);

    const sqlText = fs.readFileSync(
      path.join(
        REPO_ROOT,
        'supabase/migrations/20270102120000_phase_c36_proof_tower_deep_40_and_weekly_affix_season.sql'
      ),
      'utf8'
    );
    expect(sqlText).toContain("'proof_tower_max_stage', 40");
    expect(sqlText).toContain("'proof_tower_deep_enabled', true");
    expect(sqlText).toContain("'proof_tower_weekly_affix_seasons', 6");

    let prevBossPower = 0;
    for (let s = 1; s <= PROOF_TOWER_MAX_STAGE; s += 1) {
      const spec = getProofTowerStageSpec(s);
      expect(spec).not.toBeNull();
      expect(spec.stage).toBe(s);
      expect(isProofTowerDeepStage(s)).toBe(s >= 21);

      for (const w1 of spec.wave1) {
        expect(GameData.MONSTERS[w1.baseMonsterId]).toBeDefined();
      }
      expect(GameData.MONSTERS[spec.wave2.boss.baseMonsterId]).toBeDefined();
      for (const esc of spec.wave2.escorts || []) {
        expect(GameData.MONSTERS[esc.baseMonsterId]).toBeDefined();
      }

      const curPower = spec.wave2.boss.atk * (spec.wave2.boss.def + 65);
      expect(curPower).toBeGreaterThan(prevBossPower);
      prevBossPower = curPower;

      expect(sqlText).toContain(`v_reward_cur := ${spec.reward.cronia};`);
      expect(sqlText).toContain(`when ${s} then ${spec.reward.repeatCronia}`);
      for (const it of spec.reward.items) {
        expect(GameData.ITEMS[it.itemId]).toBeDefined();
      }
    }

    for (const season of PROOF_TOWER_WEEKLY_AFFIX_SEASONS) {
      expect(sqlText).toContain(`'${season.id}'`);
    }
    for (const gateSt of PROOF_TOWER_SEASON_GATE_STAGES) {
      const g = PROOF_TOWER_SEASON_GATE_REWARDS[gateSt];
      expect(sqlText).toContain(`v_gate_cur := ${g.cronia};`);
    }
  });

  it('2) 6종 주간 변칙 어픽스 시즌이 7일 UTC 주기로 순환하며 1~20단계는 무변칙·21~40단계 심층만 변칙이 적용되어야 한다', () => {
    const baseEpochMs = 3000 * PROOF_TOWER_WEEK_MS + 10000;
    const preview = getProofTowerSeasonRotationPreview(baseEpochMs, 6);
    expect(preview).toHaveLength(6);
    const uniqueIds = new Set(preview.map((p) => p.id));
    expect(uniqueIds.size).toBe(6);

    // 1~20단계는 어떤 시즌에도 원본 수치 100% 유지
    for (let i = 0; i < 6; i += 1) {
      const sampleMs = baseEpochMs + i * PROOF_TOWER_WEEK_MS;
      const eff20 = resolveProofTowerEffectiveStageSpec(20, sampleMs);
      const raw20 = getProofTowerStageSpec(20);
      expect(eff20.isDeepStage).toBe(false);
      expect(eff20.activeSeason).toBeNull();
      expect(eff20.timeLimitSec).toBe(raw20.timeLimitSec);
      expect(eff20.wave2.boss.hp).toBe(raw20.wave2.boss.hp);
      expect(eff20.wave2.boss.atk).toBe(raw20.wave2.boss.atk);
    }

    // index 5 (집행관의 모래시계): 심층 제한시간 -10% 단축
    const hourglassWeekMs = (6 * 500 + 5) * PROOF_TOWER_WEEK_MS + 5000;
    const season5 = resolveProofTowerWeeklyAffixSeason(hourglassWeekMs);
    expect(season5.id).toBe('season_executioner_hourglass');
    const eff25Hourglass = resolveProofTowerEffectiveStageSpec(25, hourglassWeekMs);
    const raw25 = getProofTowerStageSpec(25);
    expect(eff25Hourglass.isDeepStage).toBe(true);
    expect(eff25Hourglass.timeLimitSec).toBe(Math.round(raw25.timeLimitSec * 0.9));

    // index 4 (잿빛 광란의 밤): 심층 몬스터 체력 +12%
    const frenzyWeekMs = (6 * 500 + 4) * PROOF_TOWER_WEEK_MS + 5000;
    const eff25Frenzy = resolveProofTowerEffectiveStageSpec(25, frenzyWeekMs);
    expect(eff25Frenzy.activeSeason.id).toBe('season_ashen_frenzy');
    expect(eff25Frenzy.wave2.boss.hp).toBe(Math.round(raw25.wave2.boss.hp * 1.12));
  });

  it('3) 심층 입장 Lv.60 게이트, 주간 심층 시즌 관문(25/30/35/40) 보너스, 주차 전환 시 시즌 기록 초기화 및 주간 정산 확장이 정확해야 한다', () => {
    const hero59 = GameData.createNewCharacter('준만렙', 'knight');
    hero59.level = 59;
    hero59.mapId = 'whisper_isle';
    hero59.proofTower = sanitizeProofTowerProgress({
      highest_stage: 20,
      claimed_stages: Array.from({ length: 20 }, (_, i) => i + 1)
    });

    expect(
      evaluateProofTowerEntry({ stageNumber: 21, player: hero59, mapsById: GameData.MAPS })
    ).toMatchObject({ ok: false, code: 'DEEP_FLOOR_LEVEL_REQUIRED' });

    hero59.level = PROOF_TOWER_DEEP_MIN_LEVEL;
    expect(
      evaluateProofTowerEntry({ stageNumber: 21, player: hero59, mapsById: GameData.MAPS })
    ).toMatchObject({ ok: true, code: 'READY' });

    // 25단계 관문: 영구 최초 클리어 + 이번 주 시즌 관문 보너스 동시 합산 검증
    const week1Ms = 3100 * PROOF_TOWER_WEEK_MS + 1000;
    const wk1 = resolveProofTowerWeekCycle(week1Ms);
    const prog24 = sanitizeProofTowerProgress(
      {
        highest_stage: 24,
        claimed_stages: Array.from({ length: 24 }, (_, i) => i + 1)
      },
      week1Ms
    );
    const first25 = computeProofTowerStageClearReward(25, prog24, week1Ms);
    expect(first25.firstClear).toBe(true);
    expect(first25.seasonGateClaimedNow).toBe(true);
    expect(first25.totalCronia).toBe(460000 + 80000);
    const crystal25 = first25.items.find((it) => it.itemId === 'bound_abyss_crystal');
    expect(crystal25.qty).toBe(26 + 6);

    // 같은 주에 25단계 재돌파 시: 관문 보너스 중복 미지급, 반복 뎅 +25%만 지급
    const prog25SameWeek = sanitizeProofTowerProgress(
      {
        highest_stage: 25,
        claimed_stages: Array.from({ length: 25 }, (_, i) => i + 1),
        season_cycle_id: wk1.cycleId,
        season_highest_stage: 25,
        season_best_ms: 68000,
        season_clears: 1,
        season_claimed_tiers: [25]
      },
      week1Ms
    );
    const repeat25SameWeek = computeProofTowerStageClearReward(25, prog25SameWeek, week1Ms);
    expect(repeat25SameWeek.firstClear).toBe(false);
    expect(repeat25SameWeek.seasonGateClaimedNow).toBe(false);
    expect(repeat25SameWeek.totalCronia).toBe(Math.floor(28000 * 1.25));

    // 다음 주(+7일) 새 변칙 시즌으로 전환 시: 영구 25단계 기록은 유지되면서 주간 관문 보너스 재획득 가능!
    const week2Ms = week1Ms + PROOF_TOWER_WEEK_MS;
    const sanitizedNextWeek = sanitizeProofTowerProgress(prog25SameWeek, week2Ms);
    expect(sanitizedNextWeek.highestStage).toBe(25);
    expect(sanitizedNextWeek.seasonHighestStage).toBe(0);
    expect(sanitizedNextWeek.seasonClaimedTiers).toEqual([]);

    const repeat25NextWeek = computeProofTowerStageClearReward(25, prog25SameWeek, week2Ms);
    expect(repeat25NextWeek.firstClear).toBe(false);
    expect(repeat25NextWeek.seasonGateClaimedNow).toBe(true);
    expect(repeat25NextWeek.totalCronia).toBe(Math.floor(28000 * 1.25) + 80000);

    // 주간 도달 정산: 16단계 기존 호환 + 40단계 심층 보상 검증
    const wk16 = computeProofTowerWeeklyReward(16);
    expect(wk16.cronia).toBe(16 * 12000 + 30000 + 60000);
    const wk40 = computeProofTowerWeeklyReward(40);
    expect(wk40.cronia).toBe(40 * 12000 + 30000 + 60000 + 120000 + 150000 + 200000 + 250000 + 350000);
    expect(wk40.items.some((it) => it.itemId === 'black_wyrm_scale' && it.qty === 6)).toBe(true);
    expect(wk40.items.some((it) => it.itemId === 'archwyrm_flame_heart' && it.qty === 3)).toBe(true);
  });

  it('4) C34 풀각성(유물 40단계 · 장비 각성 ★50성) 졸업 캐릭터로 심층 25층 관문과 40층 최종 심층 수문장을 실전 격파하고 변칙 어픽스와 GM 점프가 정상 작동해야 한다', async () => {
    const h = createTowerHarness();
    const hero = buildMaxedC34EndgameCharacter();
    const seasonMs = (6 * 500 + 0) * PROOF_TOWER_WEEK_MS + 10000; // 선혈의 개기식 (흡혈 +14 · 치명타 피해 +15%p)
    hero.proofTower = sanitizeProofTowerProgress(
      {
        highest_stage: 24,
        claimed_stages: Array.from({ length: 24 }, (_, i) => i + 1)
      },
      seasonMs
    );

    h.loop.startSession('1234', hero.nickname, '1111', hero);
    h.combat.recalcStats();
    h.entities.enterMap('whisper_isle', 13, 14.8, true);

    const baseLifeOnHit = h.state.derivedStats.lifeOnHit;
    const curBefore25 = hero.cur;

    // 25단계 심층 관문 실전 입장 및 클리어
    const start25 = h.combat.startProofTowerStage(25, { nowMs: seasonMs });
    expect(start25.ok).toBe(true);
    expect(start25.isDeepStage).toBe(true);
    expect(start25.activeSeasonId).toBe('season_blood_eclipse');
    // 심층 내부에서 선혈의 개기식 흡혈 +14 보너스 활성화 검증
    expect(h.state.derivedStats.lifeOnHit).toBe(baseLifeOnHit + 14);

    let clockMs = seasonMs;
    for (let tick = 0; tick < 2600; tick += 1) {
      clockMs += 50;
      h.loop.stepTick(0.05, clockMs, clockMs);
      if (!h.state.proofTowerRun?.active) break;
    }
    await new Promise((r) => setTimeout(r, 15));

    // 마을 복귀 직후 심층 변칙 보너스가 깔끔히 해제되어야 함
    expect(hero.mapId).toBe('whisper_isle');
    expect(h.state.derivedStats.lifeOnHit).toBe(baseLifeOnHit);

    const ptAfter25 = h.combat.getProofTowerState(seasonMs);
    expect(ptAfter25.lastResult?.outcome).toBe('victory');
    expect(ptAfter25.lastResult?.seasonGateClaimed).toBe(true);
    expect(ptAfter25.progress.highestStage).toBe(25);
    expect(ptAfter25.progress.seasonHighestStage).toBe(25);
    expect(ptAfter25.progress.seasonClaimedTiers).toContain(25);
    expect(hero.cur).toBe(curBefore25 + 460000 + 80000);

    // 40단계 최종 심층 수문장(심연의 종언자 카오스아페이론) 실전 도전 검증
    hero.proofTower = sanitizeProofTowerProgress(
      {
        ...hero.proofTower,
        highest_stage: 39,
        claimed_stages: Array.from({ length: 39 }, (_, i) => i + 1)
      },
      seasonMs
    );
    hero.buffs = {
      ...hero.buffs,
      hasteRemainSec: 600,
      companionRemainSec: 600,
      hasteStage1RemainSec: 600,
      hasteStage2ItemId: 'valor_draught',
      hasteStage2RemainSec: 600,
      tacticalFormId: 'form_valtra_archon',
      tacticalFormRemainSec: 600
    };
    h.combat.recalcStats();
    const r40 = evaluateProofTowerReadiness(40, h.state.derivedStats, hero, { nowMs: seasonMs });
    expect(['safe', 'challenge', 'extreme']).toContain(r40.grade);

    const start40 = h.combat.startProofTowerStage(40, { nowMs: seasonMs });
    expect(start40.ok).toBe(true);
    for (let tick = 0; tick < 3600; tick += 1) {
      clockMs += 50;
      h.loop.stepTick(0.05, clockMs, clockMs);
      if (!h.state.proofTowerRun?.active) break;
    }
    await new Promise((r) => setTimeout(r, 15));

    const ptAfter40 = h.combat.getProofTowerState(seasonMs);
    expect(ptAfter40.lastResult?.outcome).toBe('victory');
    expect(ptAfter40.progress.highestStage).toBe(40);
    expect(ptAfter40.progress.seasonHighestStage).toBe(40);
    expect(ptAfter40.progress.seasonClaimedTiers).toContain(40);

    // GM 운영자 35단계 심층 즉시 점프 검증
    hero.isGm = true;
    hero.is_gm = true;
    const gmJump = await h.combat.executeGmCommand('jump_proof_tower_stage', { stage: 35 });
    expect(gmJump.ok).toBe(true);
    expect(h.state.proofTowerRun?.stage).toBe(35);
    expect(h.state.proofTowerRun?.isDeepStage).toBe(true);

    h.combat.forfeitProofTowerRun();
    await h.loop.disconnectMultiplayer();
  });

  it('5) 공허의 갈증(스킬 쿨타임 -20% · 물약 -25%) 및 강철 성벽(MP 자연회복 +4) 등 시즌별 심층 전투 변칙이 심층 내부에서만 정확히 적용되어야 한다', async () => {
    const h = createTowerHarness();
    const hero = buildMaxedC34EndgameCharacter();
    const droughtWeekMs = (6 * 500 + 3) * PROOF_TOWER_WEEK_MS + 10000; // season_void_drought
    hero.proofTower = sanitizeProofTowerProgress({
      highest_stage: 20,
      claimed_stages: Array.from({ length: 20 }, (_, i) => i + 1)
    });

    h.loop.startSession('1234', hero.nickname, '1111', hero);
    h.combat.recalcStats();
    h.entities.enterMap('whisper_isle', 13, 14.8, true);

    // 1. 표층(1단계)에서는 공허의 갈증 주차여도 스킬 쿨타임·물약 회복량이 변칙 없이 100% 원본이어야 함
    h.combat.startProofTowerStage(1, { nowMs: droughtWeekMs });
    expect(h.state.proofTowerRun?.isDeepStage).toBe(false);
    hero.hp = 1000;
    h.state.actorState.potionCd = 0;
    h.combat.useConsumableItem('conc_potion');
    const surfacePotionHeal = hero.hp - 1000;

    h.state.actorState.secondarySkillCd = 0;
    h.combat.useSecondarySkill(); // shadow_evasion
    const surfaceSkillCd = h.state.actorState.secondarySkillCd;
    expect(surfaceSkillCd).toBeGreaterThan(0);
    h.combat.forfeitProofTowerRun();

    // 2. 심층(21단계) 입장 시 공허의 갈증 변칙(물약 회복량 -25%, 스킬 쿨타임 -20%)이 정확히 적용되어야 함
    const enter21 = h.combat.startProofTowerStage(21, { nowMs: droughtWeekMs });
    expect(enter21.ok).toBe(true);
    expect(enter21.activeSeasonId).toBe('season_void_drought');

    hero.hp = 1000;
    h.state.actorState.potionCd = 0;
    h.combat.useConsumableItem('conc_potion');
    const deepPotionHeal = hero.hp - 1000;
    expect(deepPotionHeal).toBe(Math.round(surfacePotionHeal * 0.75));

    h.state.actorState.secondarySkillCd = 0;
    h.state.actorState.skillGcdTimer = 0;
    h.combat.useSecondarySkill();
    const deepSkillCd = h.state.actorState.secondarySkillCd;
    expect(deepSkillCd).toBeCloseTo(surfaceSkillCd * 0.8, 2);
    h.combat.forfeitProofTowerRun();

    // 3. 강철 성벽(index 1) 주차에 심층 입장 시 초당 MP 회복 +4 보너스가 활성화되고 귀환 시 원복되어야 함
    const bulwarkWeekMs = (6 * 500 + 1) * PROOF_TOWER_WEEK_MS + 10000;
    const baseMpRegen = h.state.derivedStats.mpRegenBonus;
    h.combat.startProofTowerStage(21, { nowMs: bulwarkWeekMs });
    expect(h.state.derivedStats.mpRegenBonus).toBe(baseMpRegen + 4);
    h.combat.forfeitProofTowerRun();
    expect(h.state.derivedStats.mpRegenBonus).toBe(baseMpRegen);

    await h.loop.disconnectMultiplayer();
  });
});
