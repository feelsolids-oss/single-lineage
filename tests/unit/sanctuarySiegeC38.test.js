import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  SANCTUARY_SIEGE_ARENA_MAP_ID,
  SANCTUARY_SIEGE_MIN_LEVEL,
  SIEGE_DEFENSE_WINDOW_SEC,
  SIEGE_DEFENSE_WINDOW_MS,
  SIEGE_DEFENSE_RAIDER_COUNT,
  SIEGE_DEFENSE_STRIKE_SEC,
  SIEGE_DEFENSE_STRIKES_PER_WINDOW,
  SIEGE_DEFENSE_STRIKE_HP,
  SIEGE_UNDERCROFT_FLOOR_COUNT,
  SIEGE_UNDERCROFT_MAX_KEYS,
  SIEGE_RAIDERS,
  SIEGE_UNDERCROFT_FLOORS,
  getSiegeRaiderSpec,
  getUndercroftFloorSpec,
  getSiegePoolHp,
  resolveSiegeWindow,
  resolveSiegeDay,
  sanitizeSanctuarySiegeProgress,
  toSanctuarySiegeWire,
  resolveDefenseSlot,
  resolveDefenseStrikesLeft,
  resolveUndercroftState,
  computeSiegeMaxStrikeDamage,
  clampSiegeStrikeDamage,
  isDefenseStrikeTimeValid,
  isUndercroftTimeValid,
  evaluateUndercroftClear,
  computeDefenseStrikeReward,
  computeDefenseSettlement,
  isDefenseSettlementClaimable,
  isSiegeSafeEntryMap,
  evaluateSiegeEntry,
  buildSiegeEntitySpec,
  measureSiegeDamage,
  applyDefenseStrikeToProgress,
  applyUndercroftClearToProgress,
  formatSiegeDamage,
  formatSiegeRemaining
} from '../../src/core/sanctuaryDefense.js';
import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createSanctuarySiegePanelController } from '../../src/ui/sanctuarySiegePanel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SQL_PATH = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20270102140000_phase_c38_sanctuary_defense_undercroft.sql'
);

const GUILD_A = '11111111-1111-1111-1111-111111111111';
const GUILD_B = '22222222-2222-2222-2222-222222222222';
const SAMPLE_MS = Date.UTC(2027, 0, 2, 4, 25, 10);

function createSiegeHarness(classId = 'knight', level = 60, { isHolder = true } = {}) {
  if (!SoundEngine.isMuted?.()) {
    SoundEngine.toggleMute?.();
  }
  const logs = [];
  const openedModals = [];
  const switchedMaps = [];
  const state = {
    canvas: null,
    ctx: null,
    keysHeld: {},
    socialState: {
      isSanctuaryHolder: isHolder,
      guild: isHolder
        ? { id: GUILD_A, name: '발트라수호단', is_sanctuary_holder: true }
        : null
    },
    net: {
      RealtimeClient: {
        on: () => () => {},
        connectRoom: async () => ({ ok: false }),
        switchMap: async (topic, profile) => {
          switchedMaps.push({ topic, profile });
          return { ok: true };
        },
        disconnectRoom: async () => {},
        sendMove: () => false,
        sendFx: () => false,
        sendCombat: () => false,
        sendState: () => false,
        getCurrentMapId: () => switchedMaps[switchedMaps.length - 1]?.topic || 'whisper_isle',
        getHandoffState: () => 'IDLE',
        getActiveChannelTopics: () => [],
        getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
      },
      PresenceManager: {
        attach: () => {},
        detach: () => {},
        beginMapHandoff: () => true,
        completeMapHandoff: () => true,
        updateState: () => {},
        onChange: () => () => {},
        getOnlineList: () => [],
        getOnlineCount: () => 1
      },
      ready: Promise.resolve()
    },
    callbacks: {
      onLog: (msg, cat) => logs.push({ msg, cat }),
      onHudUpdate: () => {},
      onOpenModal: (type) => openedModals.push(type),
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
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));

  StorageService.clearSession?.();

  const player = GameData.createNewCharacter('성소수호장', classId);
  player.level = level;
  player.exp = level >= 60 ? 0 : 18000;
  player.alignment = 640;
  player.isSanctuaryHolder = isHolder;
  state.player = player;
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;
  player.mp = state.derivedStats.maxMp;
  entities.enterMap('whisper_isle', 13.0, 14.8, true);

  return { state, actions, entities, combat, input, loop, player, logs, openedModals, switchedMaps };
}

describe('[Phase C38] 결의단 성소 방어전 & 성소 지하 비밀 던전 (점령 결의단 전용 엔드컨텐츠)', () => {
  it('1) 상수·3종 습격대장·4층 지하 던전 카탈로그(몬스터/아이템 유효성·단조 증가) 검증', () => {
    expect(SANCTUARY_SIEGE_ARENA_MAP_ID).toBe('abyss_rift');
    expect(SANCTUARY_SIEGE_MIN_LEVEL).toBe(48);
    expect(SIEGE_DEFENSE_WINDOW_SEC).toBe(3600);
    expect(SIEGE_DEFENSE_WINDOW_MS).toBe(3600000);
    expect(SIEGE_DEFENSE_RAIDER_COUNT).toBe(3);
    expect(SIEGE_DEFENSE_STRIKE_SEC).toBe(90);
    expect(SIEGE_DEFENSE_STRIKES_PER_WINDOW).toBe(2);
    expect(SIEGE_DEFENSE_STRIKE_HP).toBe(150000);
    expect(SIEGE_UNDERCROFT_FLOOR_COUNT).toBe(4);
    expect(SIEGE_UNDERCROFT_MAX_KEYS).toBe(3);
    expect(SIEGE_RAIDERS).toHaveLength(3);
    expect(SIEGE_UNDERCROFT_FLOORS).toHaveLength(4);

    let prevPool = 0;
    for (const [i, r] of SIEGE_RAIDERS.entries()) {
      expect(r.idx).toBe(i);
      expect(GameData.MONSTERS[r.baseMonsterId]).toBeTruthy();
      expect(r.strikeHp).toBe(SIEGE_DEFENSE_STRIKE_HP);
      expect(r.poolHp).toBeGreaterThan(prevPool);
      prevPool = r.poolHp;
      expect(r.patterns).toHaveLength(3);
      for (const it of r.defeatItems) {
        expect(GameData.ITEMS[it.itemId]).toBeTruthy();
      }
      expect(getSiegeRaiderSpec(i)).toBe(r);
      expect(getSiegePoolHp(i)).toBe(r.poolHp);
    }
    expect(getSiegeRaiderSpec(3)).toBeNull();

    let prevHp = 0;
    let prevCur = 0;
    for (const [i, f] of SIEGE_UNDERCROFT_FLOORS.entries()) {
      expect(f.floor).toBe(i + 1);
      expect(GameData.MONSTERS[f.baseMonsterId]).toBeTruthy();
      expect(f.hp).toBeGreaterThan(prevHp);
      expect(f.rewardCronia).toBeGreaterThan(prevCur);
      prevHp = f.hp;
      prevCur = f.rewardCronia;
      expect(f.needsKey).toBe(f.floor === 4);
      for (const it of f.rewardItems) {
        expect(GameData.ITEMS[it.itemId]).toBeTruthy();
      }
      expect(getUndercroftFloorSpec(i + 1)).toBe(f);
    }
    expect(getUndercroftFloorSpec(0)).toBeNull();
    expect(getUndercroftFloorSpec(5)).toBeNull();
  });

  it('2) 1시간 UTC 습격 창(windowIdx % 3 순환) 및 UTC 일 인덱스 결정론 검증', () => {
    const w = resolveSiegeWindow(SAMPLE_MS);
    expect(w.windowIdx).toBe(Math.floor(SAMPLE_MS / 3600000));
    expect(w.windowId).toBe(`sd_${w.windowIdx}`);
    expect(w.raiderIdx).toBe(w.windowIdx % 3);
    expect(w.remainingSec).toBeGreaterThan(0);
    expect(w.remainingSec).toBeLessThanOrEqual(3600);

    const seq = [0, 1, 2, 3].map((k) => resolveSiegeWindow(w.startsAtMs + k * 3600000).raiderIdx);
    expect(new Set(seq.slice(0, 3)).size).toBe(3);
    expect(seq[3]).toBe(seq[0]);

    const d = resolveSiegeDay(SAMPLE_MS);
    expect(d.dayIdx).toBe(Math.floor(SAMPLE_MS / 86400000));
    expect(d.remainingSec).toBeGreaterThan(0);
    expect(d.remainingSec).toBeLessThanOrEqual(86400);
  });

  it('3) sanitizeSanctuarySiegeProgress 정규화·직렬화·결의단 슬롯 분리 검증', () => {
    const empty = sanitizeSanctuarySiegeProgress(null);
    expect(empty.defWindowIdx).toBeNull();
    expect(empty.defGuild).toBeNull();
    expect(empty.defDamage).toBe(0);
    expect(empty.keys).toBe(0);

    const dirty = sanitizeSanctuarySiegeProgress({
      def_window_idx: 100,
      def_guild: GUILD_A.toUpperCase(),
      def_damage: 99999999999,
      def_strikes: 99,
      prev_window_idx: 99,
      prev_guild: 'not-a-uuid',
      prev_damage: 50000,
      uc_day: 20800,
      uc_mask: 99,
      keys: 99,
      best_strike: 999999
    });
    expect(dirty.defGuild).toBe(GUILD_A);
    expect(dirty.defDamage).toBe(999999999);
    expect(dirty.defStrikes).toBe(9);
    expect(dirty.prevGuild).toBeNull();
    expect(dirty.ucMask).toBe(7);
    expect(dirty.keys).toBe(3);
    expect(dirty.bestStrike).toBe(150000);

    // 다른 결의단 ID로 조회하면 슬롯 미일치 처리
    expect(resolveDefenseSlot(dirty, 100, GUILD_A).found).toBe(true);
    expect(resolveDefenseSlot(dirty, 100, GUILD_B).found).toBe(false);

    const wire = toSanctuarySiegeWire(dirty);
    expect(sanitizeSanctuarySiegeProgress(wire)).toEqual(dirty);
  });

  it('4) 피해 상한 보정·방어전 즉시 보상·창 종료 정산(성공+열쇠+MVP vs 실패 위로금)·지하 층 격파 검증', () => {
    expect(isDefenseStrikeTimeValid(2999)).toBe(false);
    expect(isDefenseStrikeTimeValid(90000)).toBe(true);
    expect(isDefenseStrikeTimeValid(99000)).toBe(false);
    expect(isUndercroftTimeValid(1, 110000)).toBe(true);
    expect(isUndercroftTimeValid(1, 130000)).toBe(false);

    const clamped = clampSiegeStrikeDamage({ damage: 150000, elapsedMs: 60000, powerScore: 5000 });
    expect(clamped.maxDamage).toBe(90000);
    expect(clamped.damage).toBe(90000);
    expect(clamped.clamped).toBe(true);

    // 방어전 즉시 참여 보상
    expect(computeDefenseStrikeReward({ damage: 500, isFirstStrikeOfWindow: true })).toEqual({
      cronia: 0,
      items: []
    });
    const firstRew = computeDefenseStrikeReward({ damage: 100000, isFirstStrikeOfWindow: true });
    expect(firstRew.cronia).toBe(10000);
    expect(firstRew.items).toEqual([{ itemId: 'bound_abyss_crystal', qty: 1, bound: true }]);
    const cappedRew = computeDefenseStrikeReward({ damage: 150000, isFirstStrikeOfWindow: false });
    expect(cappedRew.cronia).toBe(15000);
    expect(cappedRew.items).toEqual([]);

    // 방어전 창 종료 정산: 기여도 5% 미만 무보상 / 실패 위로금 / 성공+MVP+열쇠
    expect(computeDefenseSettlement({ raiderIdx: 0, success: true, rank: 1, damage: 19999 }).eligible).toBe(false);
    const failSettle = computeDefenseSettlement({ raiderIdx: 0, success: false, rank: 1, damage: 30000 });
    expect(failSettle.eligible).toBe(true);
    expect(failSettle.cronia).toBe(10000);
    expect(failSettle.keys).toBe(0);
    expect(failSettle.items).toHaveLength(0);

    const winMvp = computeDefenseSettlement({ raiderIdx: 1, success: true, rank: 1, damage: 120000 });
    expect(winMvp.cronia).toBe(90000);
    expect(winMvp.keys).toBe(1);
    expect(winMvp.rankTierId).toBe('mvp');
    expect(winMvp.items.map((x) => x.itemId)).toEqual([
      'blessed_scroll',
      'abyssal_bone_shard',
      'arcane_leap_scroll'
    ]);

    // 지하 던전 격파 검증: 빠른 클리어도 제한시간 전체 DPS 상한이 충분하면 통과, 전투력 미달 위조는 차단
    expect(
      evaluateUndercroftClear({ floor: 4, damage: 230000, elapsedMs: 35000, powerScore: 6000 }).cleared
    ).toBe(true);
    expect(
      evaluateUndercroftClear({ floor: 4, damage: 230000, elapsedMs: 130000, powerScore: 1000 }).cleared
    ).toBe(false);
  });

  it('5) 지하 던전 일일 1~3층 순차 해금 · 4층 열쇠 소모 · UTC 일 전환 초기화 검증', () => {
    let prog = sanitizeSanctuarySiegeProgress({ keys: 2 });
    const day1 = 20820;

    let st = resolveUndercroftState(prog, day1);
    expect(st.floors.map((f) => f.available)).toEqual([true, false, false, false]);

    // 2층 선행 미충족 시 적용 거부
    expect(applyUndercroftClearToProgress(prog, { floor: 2, dayIdx: day1 }).applied).toBe(false);

    for (const fl of [1, 2, 3]) {
      const r = applyUndercroftClearToProgress(prog, { floor: fl, dayIdx: day1 });
      expect(r.applied).toBe(true);
      prog = r.progress;
    }
    expect(prog.ucMask).toBe(7);
    st = resolveUndercroftState(prog, day1);
    expect(st.floors.map((f) => f.available)).toEqual([false, false, false, true]);

    // 4층 2회 격파 → 열쇠 2개 소진 후 잠금
    prog = applyUndercroftClearToProgress(prog, { floor: 4, dayIdx: day1 }).progress;
    expect(prog.keys).toBe(1);
    expect(prog.deepClears).toBe(1);
    prog = applyUndercroftClearToProgress(prog, { floor: 4, dayIdx: day1 }).progress;
    expect(prog.keys).toBe(0);
    expect(applyUndercroftClearToProgress(prog, { floor: 4, dayIdx: day1 }).applied).toBe(false);

    // 다음 UTC 일: 1~3층 다시 오픈
    const nextDaySt = resolveUndercroftState(prog, day1 + 1);
    expect(nextDaySt.mask).toBe(0);
    expect(nextDaySt.floors.map((f) => f.available)).toEqual([true, false, false, false]);
  });

  it('6) 출정 가드(비점령 결의단·레벨 미달·성소 속박·비안전지대·타 인스턴스 진행 중) 검증', () => {
    const basePlayer = { level: 55, hp: 1000, mapId: 'whisper_isle', sanctuarySiege: {} };
    expect(isSiegeSafeEntryMap('whisper_isle', GameData.MAPS)).toBe(true);
    expect(isSiegeSafeEntryMap('abyss_rift', GameData.MAPS)).toBe(false);

    expect(
      evaluateSiegeEntry({ player: basePlayer, mapsById: GameData.MAPS, isHolder: false }).code
    ).toBe('NOT_SANCTUARY_HOLDER');
    expect(
      evaluateSiegeEntry({
        player: { ...basePlayer, level: 47 },
        mapsById: GameData.MAPS,
        isHolder: true
      }).code
    ).toBe('LEVEL_TOO_LOW');
    expect(
      evaluateSiegeEntry({
        player: basePlayer,
        actorState: { sanctuaryShackleTimer: 12 },
        mapsById: GameData.MAPS,
        isHolder: true
      }).code
    ).toBe('SANCTUARY_SHACKLED');
    expect(
      evaluateSiegeEntry({
        player: { ...basePlayer, mapId: 'sanctuary_citadel' },
        mapsById: GameData.MAPS,
        isHolder: true
      }).code
    ).toBe('NOT_IN_SAFE_TOWN');
    expect(
      evaluateSiegeEntry({
        player: basePlayer,
        mapsById: GameData.MAPS,
        isHolder: true,
        activeWorldBossRun: { active: true }
      }).code
    ).toBe('IN_WORLD_BOSS');

    const defSpec = buildSiegeEntitySpec(SIEGE_RAIDERS[0], 'defense');
    expect(defSpec.hp).toBe(150000);
    const ucSpec = buildSiegeEntitySpec(SIEGE_UNDERCROFT_FLOORS[3], 'undercroft');
    expect(ucSpec.hp).toBe(230000);
    expect(measureSiegeDamage({ maxHp: 150000, hp: 60000 }, 150000)).toBe(90000);
    expect(formatSiegeDamage(150000)).toBe('15.0만');
    expect(formatSiegeRemaining(90)).toBe('1분 30초');
  });

  it('7) 런타임 성소 방어전: 비점령 차단 → 점령 결의단 출정 → 타임아웃/완파 정산 · 2회 소진 · 직전 창 정산으로 열쇠 획득', async () => {
    const nonHolder = createSiegeHarness('knight', 60, { isHolder: false });
    expect(nonHolder.combat.startSanctuarySiege({ mode: 'defense' }).code).toBe('NOT_SANCTUARY_HOLDER');

    const h = createSiegeHarness('knight', 60, { isHolder: true });
    h.player.powerScore = 20000;
    const startCur = h.player.cur;

    // 1차 방어전: 타임아웃 정산
    const s1 = h.combat.startSanctuarySiege({ mode: 'defense' });
    expect(s1.ok).toBe(true);
    expect(s1.strikesLeft).toBe(2);
    expect(h.player.mapId).toBe('abyss_rift');
    const mob1 = h.state.monsters.find((m) => m.isSiegeMob);
    expect(mob1).toBeTruthy();
    expect(mob1.maxHp).toBe(150000);
    h.combat.tickSanctuarySiege(40);
    mob1.hp = 50000; // 피해 100,000
    h.combat.tickSanctuarySiege(51); // 91초 경과 → TIMEOUT
    await new Promise((r) => setTimeout(r, 20));

    expect(h.state.sanctuarySiegeRun).toBeNull();
    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.state.sanctuarySiegeBoard.lastResult.outcome).toBe('settled');
    expect(h.state.sanctuarySiegeBoard.lastResult.damage).toBe(100000);
    expect(h.player.cur).toBe(startCur + 10000);
    expect(h.player.consumables.bound_abyss_crystal).toBeGreaterThanOrEqual(1);

    // 2차 방어전: 완파(BOSS_DOWN)
    expect(h.combat.startSanctuarySiege({ mode: 'defense' }).ok).toBe(true);
    const mob2 = h.state.monsters.find((m) => m.isSiegeMob);
    h.combat.tickSanctuarySiege(50);
    mob2.hp = 0;
    h.combat.handleMonsterDeath(mob2);
    await new Promise((r) => setTimeout(r, 20));

    expect(h.player.sanctuarySiege.defDamage).toBe(250000);
    expect(h.player.sanctuarySiege.defStrikes).toBe(2);
    expect(h.combat.startSanctuarySiege({ mode: 'defense' }).code).toBe('STRIKES_EXHAUSTED');

    // 직전 창 방어 성공 기록 주입 → 정산 수령 시 지하 묘실 열쇠 +1 지급 확인
    const nowWin = resolveSiegeWindow(Date.now());
    h.player.sanctuarySiege = sanitizeSanctuarySiegeProgress({
      def_window_idx: nowWin.windowIdx,
      def_guild: GUILD_A,
      def_damage: 0,
      def_strikes: 0,
      prev_window_idx: nowWin.windowIdx - 1,
      prev_guild: GUILD_A,
      prev_damage: 500000,
      prev_settled: false,
      keys: 0
    });
    expect(isDefenseSettlementClaimable(h.player.sanctuarySiege, nowWin.windowIdx).claimable).toBe(true);
    const claimRes = await h.combat.claimSanctuarySiegeSettlement();
    expect(claimRes.ok).toBe(true);
    expect(claimRes.success).toBe(true);
    expect(claimRes.reward_keys).toBe(1);
    expect(h.player.sanctuarySiege.keys).toBe(1);
    expect(h.player.sanctuarySiege.defensesWon).toBe(1);
    expect((await h.combat.claimSanctuarySiegeSettlement()).code).toBe('NOTHING_TO_CLAIM');
  });

  it('8) 런타임 지하 비밀 던전: 실패 시 무페널티/무차감 · 1~3층 격파 후 4층 열쇠 소모 격파 검증', async () => {
    const h = createSiegeHarness('elf', 60, { isHolder: true });
    h.player.powerScore = 20000;
    h.player.exp = 33000;
    h.player.alignment = 200;
    h.player.sanctuarySiege = sanitizeSanctuarySiegeProgress({ keys: 1 });

    // 1층 도전 중 사망 → 경험치·성향 페널티 0, 일일 격파 차감 없음
    expect(h.combat.startSanctuarySiege({ mode: 'undercroft', floor: 1 }).ok).toBe(true);
    h.combat.tickSanctuarySiege(15);
    h.player.hp = 0;
    h.combat.handlePlayerDeath();
    await new Promise((r) => setTimeout(r, 20));
    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.player.exp).toBe(33000);
    expect(h.player.alignment).toBe(200);
    expect(h.state.sanctuarySiegeBoard.lastResult.outcome).toBe('failed');
    expect(h.combat.getSanctuarySiegeState().undercroft.mask).toBe(0);

    // 1~4층 순차 완파
    for (const fl of [1, 2, 3, 4]) {
      const s = h.combat.startSanctuarySiege({ mode: 'undercroft', floor: fl });
      expect(s.ok).toBe(true);
      const boss = h.state.monsters.find((m) => m.isSiegeMob);
      h.combat.tickSanctuarySiege(30);
      boss.hp = 0;
      h.combat.handleMonsterDeath(boss);
      await new Promise((r) => setTimeout(r, 20));
      expect(h.state.sanctuarySiegeBoard.lastResult.outcome).toBe('settled');
      expect(h.state.sanctuarySiegeBoard.lastResult.cleared).toBe(true);
    }
    expect(h.player.sanctuarySiege.keys).toBe(0);
    expect(h.player.sanctuarySiege.clears).toBe(4);
    expect(h.player.sanctuarySiege.deepClears).toBe(1);
    expect(h.combat.startSanctuarySiege({ mode: 'undercroft', floor: 4 }).code).toBe('NO_KEY');
  });

  it('9) 로컬 상태 조회(GM 9중 격리) 및 패널 컨트롤러(방어전/지하 탭 렌더·라이브 시그니처) 검증', async () => {
    const h = createSiegeHarness('knight', 60, { isHolder: true });
    const nowWin = resolveSiegeWindow(Date.now());
    h.player.sanctuarySiege = sanitizeSanctuarySiegeProgress({
      def_window_idx: nowWin.windowIdx,
      def_guild: GUILD_A,
      def_damage: 120000,
      def_strikes: 1,
      keys: 2
    });
    const st = await h.combat.fetchSanctuarySiegeStatus();
    expect(st.ok).toBe(true);
    expect(st.guild.is_holder).toBe(true);
    expect(st.rankings).toHaveLength(1);

    const panel = createSanctuarySiegePanelController({
      getState: () => h.loop.getState(),
      getLayoutState: () => ({ mode: 'landscape', width: 1280 }),
      getSanctuarySiegeState: () => h.combat.getSanctuarySiegeState(),
      fetchStatus: () => h.combat.fetchSanctuarySiegeStatus(),
      startSiege: (opts) => h.combat.startSanctuarySiege(opts),
      claimSettlement: () => h.combat.claimSanctuarySiegeSettlement()
    });
    const container = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
    panel.openWithContext({ tab: 'defense' });
    panel.render(container);
    expect(container.innerHTML).toContain('sanctuary-siege-root');
    expect(container.innerHTML).toContain('btnStartSanctuaryDefense');
    expect(container.innerHTML).toContain('결의단 공유 방벽');

    panel.openWithContext({ tab: 'undercroft', floor: 4 });
    panel.render(container);
    expect(container.innerHTML).toContain('원초 아르콘');
    expect(panel.getLiveSignature()).toContain('undercroft|4|');
    panel.patchLiveValues({ querySelector: () => ({ textContent: '' }) });
    panel.close();

    // GM 캐릭터는 점령 자격·방벽 집계·출정 모두 차단
    h.player.isGm = true;
    const gmSt = await h.combat.fetchSanctuarySiegeStatus();
    expect(gmSt.guild.is_holder).toBe(false);
    expect(gmSt.rankings).toHaveLength(0);
    expect(h.combat.startSanctuarySiege({ mode: 'defense' }).code).toBe('NOT_SANCTUARY_HOLDER');
  });

  it('10) 단축키 X · HTML/CSS/UI/Engine/Storage 연결 및 SQL 마이그레이션 1:1 정합성 검증', async () => {
    const inputSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'game', 'input.js'), 'utf8');
    expect(inputSrc).toContain("k === 'x'");
    expect(inputSrc).toContain("onOpenModal?.('sanctuarysiege')");

    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    expect(html).toContain('id="sanctuarySiegeHudBar"');
    expect((html.match(/data-modal="sanctuarysiege"/g) || []).length).toBeGreaterThanOrEqual(3);

    const ui = fs.readFileSync(path.join(REPO_ROOT, 'src', 'ui', 'uiController.js'), 'utf8');
    expect(ui).toContain('createSanctuarySiegePanelController');
    expect(ui).toContain("case 'sanctuarysiege'");

    const engine = fs.readFileSync(path.join(REPO_ROOT, 'src', 'core', 'gameEngine.js'), 'utf8');
    for (const fn of [
      'getSanctuarySiegeState',
      'fetchSanctuarySiegeStatus',
      'startSanctuarySiege',
      'forfeitSanctuarySiege',
      'claimSanctuarySiegeSettlement'
    ]) {
      expect(engine).toContain(`${fn}: { value: combat.${fn} }`);
    }

    StorageService.clearSession?.();
    expect((await StorageService.fetchSanctuarySiegeStatus()).code).toBe('INVALID_SESSION');
    expect((await StorageService.strikeSanctuarySiege('defense', 0, 5000, 10000)).code).toBe('INVALID_SESSION');
    expect((await StorageService.claimSanctuarySiegeSettlement()).code).toBe('INVALID_SESSION');

    expect(fs.existsSync(SQL_PATH)).toBe(true);
    const sql = fs.readFileSync(SQL_PATH, 'utf8');
    expect(sql).toContain('add column if not exists sanctuary_siege jsonb');
    expect(sql).not.toMatch(/create\s+table/i);
    for (const fn of [
      'sanitize_sanctuary_siege',
      'siege_slot_damage',
      'siege_pool_hp',
      'siege_raider_name',
      'siege_floor_hp',
      'sanctuary_siege_board',
      'sanctuary_siege_settlement',
      'api_sanctuary_siege_status',
      'api_sanctuary_siege_strike',
      'api_sanctuary_siege_claim',
      'api_health'
    ]) {
      expect(sql).toContain(`create or replace function public.${fn}(`);
    }
    for (const r of SIEGE_RAIDERS) {
      expect(sql).toContain(`${r.poolHp}::bigint`);
      expect(sql).toContain(`'${r.name}'`);
    }
    for (const f of SIEGE_UNDERCROFT_FLOORS) {
      expect(sql).toContain(`${f.hp}::bigint`);
      expect(sql).toContain(`${f.rewardCronia}::bigint`);
      expect(sql).toContain(`'${f.name}'`);
    }
    expect(sql).toContain("'schema_version', '20270102140000_phase_c38_sanctuary_defense_undercroft'");
    expect(sql).toContain("'sanctuary_siege_enabled', true");
    expect(sql).toContain("'world_boss_enabled', true");
    const defs = sql.match(/security definer\r?\nset search_path = public, extensions/g) || [];
    expect(defs.length).toBe(4);
    for (const t of ['gowon_accounts', 'gowon_rankings', 'user_coupons', 'eosa_players']) {
      expect(sql).not.toMatch(new RegExp(`(from|into|update|join)\\s+public\\.${t}`, 'i'));
    }
  });
});
