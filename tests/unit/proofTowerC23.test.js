import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import {
  PROOF_TOWER_MAP_ID,
  PROOF_TOWER_BASE_MAX_STAGE,
  PROOF_TOWER_MAX_STAGE,
  PROOF_TOWER_MIN_LEVEL,
  PROOF_TOWER_STAGES,
  getProofTowerStageSpec,
  resolveProofTowerWeekCycle,
  computeProofTowerWeeklyReward,
  sanitizeProofTowerProgress,
  isProofTowerStageUnlocked,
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

function buildCurrentLiveDaggerCharacter() {
  const ch = Object.assign(GameData.createNewCharacter('단검', 'dark'), {
    level: 60,
    cur: 2645437,
    gold: 2645437,
    unlockedSkills: ['abyss_fang'],
    unlockedCompanions: [
      'hellfire_ember_spirit',
      'verdant_wind_spirit',
      'abyss_bone_sentinel',
      'ash_wolf_familiar'
    ],
    activeCompanionId: 'hellfire_ember_spirit',
    talents: {
      dark_twin_fang: 4,
      dark_night_reflex: 4,
      dark_phantom_flurry: 4,
      dark_eclipse_execution: 3
    }
  });
  const gearSpec = [
    ['weapon', 'dual_thunder', 30, 'keen'],
    ['sub', 'craft_sub_ember_talisman', 26, 'keen'],
    ['helm', 'craft_helm_ashguard', 25, 'keen'],
    ['armor', 'ar_armor_hero', 25, 'avarice'],
    ['cloak', 'cloak_abyss_veil', 5, 'avarice'],
    ['necklace', 'neck_archwyrm_fang', 4, 'avarice'],
    ['ring1', 'ring_abyss_seal', 0, 'avarice'],
    ['ring2', 'ring_abyss_seal', 0, 'avarice'],
    ['gloves', 'gloves_wyrm_grip', 0, 'avarice'],
    ['boots', 'boots_ash_strider', 0, 'keen']
  ];
  for (const [slot, tid, ench, affix] of gearSpec) {
    const inst = GameData.instantiateEquip(tid, ench, affix);
    inst.slot = slot;
    ch.equipment[slot] = inst;
  }
  ch.consumables.conc_potion = 9999;
  ch.consumables.red_potion = 73;
  ch.consumables.holy_water = 500;
  ch.consumables.swift_elixir = 500;
  ch.consumables.valor_draught = 500;
  ch.consumables.form_imprint_scroll = 500;
  ch.consumables.poly_scroll = 500;
  ch.consumables.soul_bond_stone = 500;
  ch.polymorph = { activeId: 'oblivion_knight', remainSec: 600 };
  ch.buffs = {
    ...ch.buffs,
    hasteRemainSec: 600,
    holyWaterRemainSec: 600,
    companionRemainSec: 600,
    hasteStage1RemainSec: 600,
    hasteStage2ItemId: 'valor_draught',
    hasteStage2RemainSec: 600,
    tacticalFormId: 'form_valtra_archon',
    tacticalFormRemainSec: 600
  };
  ch.autoSettings = {
    ...ch.autoSettings,
    autoPotionPct: 85,
    autoUseSkill: true,
    autoAttackSkill: true,
    autoSurvivalSkill: true,
    skillAuto: { shadow_strike: true, shadow_evasion: true, abyss_fang: true }
  };
  return ch;
}

describe('[Phase C23] 증명의 탑 (1~20단계 단계별 도전 던전 · 주간 정산 · 랭킹)', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    StorageService.clearSession();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
  });

  afterEach(() => {
    StorageService.clearSession();
    vi.restoreAllMocks();
  });

  it('1) 1~20단계 카탈로그의 모든 몬스터·보상 아이템·SQL 정산 수치가 1:1 일치하고 정규 오픈필드 12개 맵 열거가 불변이어야 한다', () => {
    expect(PROOF_TOWER_STAGES).toHaveLength(PROOF_TOWER_MAX_STAGE);
    expect(Object.keys(GameData.MAPS)).toHaveLength(12);
    expect(GameData.MAPS[PROOF_TOWER_MAP_ID]).toBeDefined();
    expect(GameData.MAPS[PROOF_TOWER_MAP_ID].isProofTower).toBe(true);
    expect(GameData.MAPS[PROOF_TOWER_MAP_ID].monsterSyncMode).toBe('local');

    const sqlText = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/migrations/20270101080000_phase_c23_proof_tower.sql'),
      'utf8'
    );
    expect(sqlText).toContain("'proof_tower_enabled', true");
    expect(sqlText).toContain("'proof_tower_max_stage', 20");

    let prevBossHpAtk = 0;
    for (let s = 1; s <= PROOF_TOWER_BASE_MAX_STAGE; s += 1) {
      const spec = getProofTowerStageSpec(s);
      expect(spec).not.toBeNull();
      expect(spec.stage).toBe(s);
      for (const w1 of spec.wave1) {
        expect(GameData.MONSTERS[w1.baseMonsterId]).toBeDefined();
      }
      expect(GameData.MONSTERS[spec.wave2.boss.baseMonsterId]).toBeDefined();
      for (const esc of spec.wave2.escorts || []) {
        expect(GameData.MONSTERS[esc.baseMonsterId]).toBeDefined();
      }
      const curPower = spec.wave2.boss.atk * (spec.wave2.boss.def + 65);
      expect(curPower).toBeGreaterThan(prevBossHpAtk);
      prevBossHpAtk = curPower;

      expect(sqlText).toContain(`v_reward_cur := ${spec.reward.cronia};`);
      for (const it of spec.reward.items) {
        expect(GameData.ITEMS[it.itemId]).toBeDefined();
        if (it.itemId === 'bound_abyss_crystal') {
          expect(it.bound).toBe(true);
        }
      }
    }
  });

  it('2) 입장 검증·순차 해금·주간 정산 계산 및 결투 성단 내 저장 시 속삭임 섬 안전 좌표 보존을 보장해야 한다', () => {
    const lowLv = GameData.createNewCharacter('초보', 'knight');
    lowLv.level = 15;
    expect(
      evaluateProofTowerEntry({ stageNumber: 1, player: lowLv, mapsById: GameData.MAPS })
    ).toMatchObject({ ok: false, code: 'LEVEL_TOO_LOW' });

    const hero = GameData.createNewCharacter('도전자', 'dark');
    hero.level = PROOF_TOWER_MIN_LEVEL;
    hero.mapId = 'ash_forest';
    expect(
      evaluateProofTowerEntry({ stageNumber: 1, player: hero, mapsById: GameData.MAPS })
    ).toMatchObject({ ok: false, code: 'NOT_IN_SAFE_TOWN' });

    hero.mapId = 'whisper_isle';
    expect(
      evaluateProofTowerEntry({
        stageNumber: 1,
        player: hero,
        actorState: { sanctuaryShackleTimer: 12 },
        mapsById: GameData.MAPS
      })
    ).toMatchObject({ ok: false, code: 'SANCTUARY_SHACKLED' });

    expect(
      evaluateProofTowerEntry({ stageNumber: 2, player: hero, mapsById: GameData.MAPS })
    ).toMatchObject({ ok: false, code: 'STAGE_LOCKED' });
    expect(isProofTowerStageUnlocked(1, 0)).toBe(true);
    expect(isProofTowerStageUnlocked(17, 16)).toBe(true);
    expect(isProofTowerStageUnlocked(18, 16)).toBe(false);

    // 결투 성단 내부에서 자동 저장 패치 생성 시 DB 12맵 화이트리스트 보호를 위해 속삭임 섬으로 직렬화
    hero.mapId = PROOF_TOWER_MAP_ID;
    hero.x = 14.0;
    hero.y = 12.5;
    const patch = StorageService.buildProgressPatch(hero);
    expect(patch.last_map).toBe('whisper_isle');
    expect(patch.last_x).toBe(13);

    const wk = resolveProofTowerWeekCycle(1800000000000);
    expect(wk.cycleId).toMatch(/^ptw_\d+$/);
    const weekly16 = computeProofTowerWeeklyReward(16);
    expect(weekly16.eligible).toBe(true);
    expect(weekly16.cronia).toBe(16 * 12000 + 30000 + 60000);
  });

  it('3) 현재 운영 단검 캐릭터 스펙(Lv.60 +30 쌍검 / 상부 +25~26 / 장신구 +0~5)으로 초·중·상위 단계는 돌파 가능하되 20단계는 돌파 불가해야 하며 패배 시 사망 페널티가 0건이어야 한다', async () => {
    const h = createTowerHarness();
    const dagger = buildCurrentLiveDaggerCharacter();
    dagger.exp = 12345;
    dagger.alignment = 120; // 심연의 혼돈 상태여도 증명의 탑 내부 사망 시 성소 속박·경험치 손실 0건 검증
    h.loop.startSession('1234', dagger.nickname, '1111', dagger);
    h.combat.recalcStats();
    h.entities.enterMap('whisper_isle', 13, 14.8, true);

    // 1. 스펙 진단 검증: 1단계는 safe, 20단계는 현재 단검 스펙 기준 impossible(타임어택 및 초당 피격 한계 동시 초과)
    const r1 = evaluateProofTowerReadiness(1, h.state.derivedStats, dagger);
    const r20 = evaluateProofTowerReadiness(20, h.state.derivedStats, dagger);
    expect(r1.grade).toBe('safe');
    expect(r20.grade).toBe('impossible');
    expect(r20.estimatedClearSec).toBeGreaterThan(r20.timeLimitSec);
    expect(r20.bossWaveIncomingDps).toBeGreaterThan(r20.maxPotionHps);

    // 2. 1단계 실전 2웨이브 격파 및 최초 클리어 확정 보상·주간 정산 검증
    const prevCur = dagger.cur;
    const prevCrystal = dagger.consumables.bound_abyss_crystal || 0;
    const start1 = h.combat.startProofTowerStage(1);
    expect(start1.ok).toBe(true);
    expect(dagger.mapId).toBe(PROOF_TOWER_MAP_ID);

    let clockMs = Date.now();
    for (let tick = 0; tick < 600; tick += 1) {
      clockMs += 50;
      h.loop.stepTick(0.05, clockMs, clockMs);
      if (!h.state.proofTowerRun?.active) break;
    }
    await new Promise((r) => setTimeout(r, 15));

    const ptAfter1 = h.combat.getProofTowerState(clockMs);
    expect(ptAfter1.lastResult?.outcome).toBe('victory');
    expect(ptAfter1.progress.highestStage).toBe(1);
    expect(dagger.mapId).toBe('whisper_isle');
    expect(dagger.cur).toBe(prevCur + 15000);
    expect(dagger.consumables.bound_abyss_crystal).toBe(prevCrystal + 2);

    const wkClaim = await h.combat.claimProofTowerWeeklyReward();
    expect(wkClaim.ok).toBe(true);
    const wkDup = await h.combat.claimProofTowerWeeklyReward();
    expect(wkDup.ok).toBe(false);
    expect(wkDup.code).toBe('ALREADY_CLAIMED_THIS_WEEK');

    // 3. 20단계(영겁의 증명자 아페이론) 실전 도전: 현재 단검 풀버프·물약 9999개 스펙으로도 절대 격파 불가 & 페널티 0건 귀환 검증
    dagger.proofTower = sanitizeProofTowerProgress({
      highest_stage: 19,
      claimed_stages: Array.from({ length: 19 }, (_, idx) => idx + 1)
    });
    const expBefore20 = dagger.exp;
    const start20 = h.combat.startProofTowerStage(20);
    expect(start20.ok).toBe(true);

    for (let tick = 0; tick < 2400; tick += 1) {
      clockMs += 50;
      h.loop.stepTick(0.05, clockMs, clockMs);
      if (!h.state.proofTowerRun?.active) break;
    }
    await new Promise((r) => setTimeout(r, 15));

    const ptAfter20 = h.combat.getProofTowerState(clockMs);
    expect(ptAfter20.lastResult?.outcome).toBe('defeat');
    expect(ptAfter20.progress.highestStage).toBe(19);
    expect(dagger.mapId).toBe('whisper_isle');
    expect(dagger.hp).toBe(h.state.derivedStats.maxHp);
    expect(dagger.exp).toBe(expBefore20);
    expect(h.state.actorState.sanctuaryShackleTimer).toBe(0);
    await h.loop.disconnectMultiplayer();
  });
});
