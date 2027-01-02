import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  WORLD_BOSS_ARENA_MAP_ID,
  WORLD_BOSS_MIN_LEVEL,
  WORLD_BOSS_BOSS_COUNT,
  WORLD_BOSS_WINDOW_SEC,
  WORLD_BOSS_WINDOW_MS,
  WORLD_BOSS_STRIKE_SEC,
  WORLD_BOSS_STRIKES_PER_WINDOW,
  WORLD_BOSS_STRIKE_HP,
  WORLD_BOSSES,
  WORLD_BOSS_SETTLEMENT_REWARD,
  getWorldBossSpec,
  getWorldBossPoolHp,
  resolveWorldBossWindow,
  sanitizeWorldBossProgress,
  resolveWorldBossSlot,
  resolveWorldBossStrikesLeft,
  computeWorldBossMaxStrikeDamage,
  clampWorldBossStrikeDamage,
  isWorldBossStrikeTimeValid,
  computeWorldBossStrikeReward,
  computeWorldBossSettlement,
  isWorldBossSettlementClaimable,
  isWorldBossSafeEntryMap,
  evaluateWorldBossEntry,
  buildWorldBossStrikeEntitySpec,
  measureWorldBossStrikeDamage,
  applyWorldBossStrikeToProgress,
  toWorldBossWire,
  formatWorldBossDamage,
  formatWorldBossRemaining
} from '../../src/core/worldBoss.js';
import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createWorldBossPanelController } from '../../src/ui/worldBossPanel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SQL_PATH = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20270102130000_phase_c37_world_boss_void_invasion.sql'
);

function createWorldBossHarness(classId = 'knight', level = 60) {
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

  const player = GameData.createNewCharacter('월드원정장', classId);
  player.level = level;
  player.exp = level >= 60 ? 0 : 12500;
  player.alignment = 620;
  state.player = player;
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;
  player.mp = state.derivedStats.maxMp;
  entities.enterMap('whisper_isle', 13.0, 14.8, true);

  return { state, actions, entities, combat, input, loop, player, logs, openedModals, switchedMaps };
}

// 2027-01-02T12:30:41+09:00 = 2027-01-02T03:30:41Z
const SAMPLE_MS = Date.UTC(2027, 0, 2, 3, 30, 41);

describe('[Phase C37] 월드 보스 공허 침공 (2시간 강림 · 서버 공유 체력풀 · 120초 강습)', () => {
  it('1) 상수·4종 보스 카탈로그(패턴·풀 체력 단조 증가·금지어 0건) 검증', () => {
    expect(WORLD_BOSS_ARENA_MAP_ID).toBe('abyss_rift');
    expect(WORLD_BOSS_BOSS_COUNT).toBe(4);
    expect(WORLD_BOSSES).toHaveLength(4);
    expect(WORLD_BOSS_WINDOW_SEC).toBe(7200);
    expect(WORLD_BOSS_WINDOW_MS).toBe(7200000);
    expect(WORLD_BOSS_STRIKE_SEC).toBe(120);
    expect(WORLD_BOSS_STRIKES_PER_WINDOW).toBe(3);
    expect(WORLD_BOSS_STRIKE_HP).toBe(400000);
    expect(WORLD_BOSS_MIN_LEVEL).toBe(50);

    let prevPool = 0;
    const ids = new Set();
    for (const [i, b] of WORLD_BOSSES.entries()) {
      expect(b.idx).toBe(i);
      expect(ids.has(b.code)).toBe(false);
      ids.add(b.code);
      expect(GameData.MONSTERS[b.baseMonsterId]).toBeTruthy();
      expect(b.strikeHp).toBe(WORLD_BOSS_STRIKE_HP);
      expect(b.poolHp).toBeGreaterThan(prevPool);
      prevPool = b.poolHp;
      expect(b.patterns.length).toBe(3);
      for (const p of b.patterns) {
        expect(['line', 'circle', 'cone']).toContain(p.shape);
        expect(p.windupSec).toBeGreaterThanOrEqual(1);
      }
      for (const it of b.defeatItems) {
        expect(GameData.ITEMS[it.itemId] || GameData.CONSUMABLES?.[it.itemId]).toBeTruthy();
      }
      expect(getWorldBossSpec(i)).toBe(b);
      expect(getWorldBossPoolHp(i)).toBe(b.poolHp);
    }
    expect(getWorldBossSpec(4)).toBeNull();
    expect(getWorldBossSpec(-1)).toBeNull();
  });

  it('2) 2시간 UTC 결정론 강림 창(windowIdx % 4 순환)과 SQL floor(epoch/7200) 일치 검증', () => {
    const w = resolveWorldBossWindow(SAMPLE_MS);
    expect(w.windowIdx).toBe(Math.floor(SAMPLE_MS / 7200000));
    expect(w.windowId).toBe(`wb_${w.windowIdx}`);
    expect(w.bossIdx).toBe(w.windowIdx % 4);
    expect(w.startsAtMs).toBe(w.windowIdx * 7200000);
    expect(w.endsAtMs).toBe((w.windowIdx + 1) * 7200000);
    expect(w.remainingSec).toBe(Math.ceil((w.endsAtMs - SAMPLE_MS) / 1000));
    expect(w.remainingSec).toBeGreaterThan(0);
    expect(w.remainingSec).toBeLessThanOrEqual(7200);

    const seq = [0, 1, 2, 3, 4, 5].map((i) => resolveWorldBossWindow(w.startsAtMs + i * 7200000).bossIdx);
    expect(seq[0]).toBe(w.bossIdx);
    expect(new Set(seq.slice(0, 4)).size).toBe(4);
    expect(seq[4]).toBe(seq[0]);
    expect(seq[5]).toBe(seq[1]);

    // 창 경계 직전/직후
    const edge = resolveWorldBossWindow(w.endsAtMs - 1);
    expect(edge.windowIdx).toBe(w.windowIdx);
    expect(resolveWorldBossWindow(w.endsAtMs).windowIdx).toBe(w.windowIdx + 1);
  });

  it('3) sanitizeWorldBossProgress 정규화(쓰레기 입력·별칭·상한·창 없음 시 슬롯 0) 검증', () => {
    const empty = sanitizeWorldBossProgress(null);
    expect(empty.windowIdx).toBeNull();
    expect(empty.damage).toBe(0);
    expect(empty.strikes).toBe(0);
    expect(empty.prevWindowIdx).toBeNull();

    expect(sanitizeWorldBossProgress('x').totalStrikes).toBe(0);
    expect(sanitizeWorldBossProgress([1, 2]).kills).toBe(0);

    const noWindowButDamage = sanitizeWorldBossProgress({ damage: 999, strikes: 2, settled: true });
    expect(noWindowButDamage.damage).toBe(0);
    expect(noWindowButDamage.strikes).toBe(0);
    expect(noWindowButDamage.settled).toBe(false);

    const p = sanitizeWorldBossProgress({
      window_idx: 123456.9,
      damage: 5e12,
      strikes: 77,
      settled: true,
      best_strike: 9999999,
      prev_window_idx: 123455,
      prev_damage: -5,
      prev_settled: true,
      total_strikes: 12,
      lifetime_damage: 3456789,
      kills: 4,
      top_ranks: 2
    });
    expect(p.windowIdx).toBe(123456);
    expect(p.damage).toBe(999999999);
    expect(p.strikes).toBe(9);
    expect(p.settled).toBe(true);
    expect(p.bestStrike).toBe(400000);
    expect(p.prevWindowIdx).toBe(123455);
    expect(p.prevDamage).toBe(0);
    expect(p.prevSettled).toBe(true);
    expect(p.kills).toBe(4);
    expect(p.topRanks).toBe(2);

    const camel = sanitizeWorldBossProgress({ windowIdx: 5, damage: 10, prevWindowIdx: 4, prevDamage: 7 });
    expect(camel.windowIdx).toBe(5);
    expect(camel.prevDamage).toBe(7);

    // 왕복 변환(스네이크 ↔ 카멜) 불변
    expect(sanitizeWorldBossProgress(toWorldBossWire(p))).toEqual(p);
  });

  it('4) 서버 권위 피해 상한(전투력×0.3 DPS · 최저 1,500 DPS · 체력바 400,000) 정수 산술 검증', () => {
    expect(computeWorldBossMaxStrikeDamage(12000, 120000)).toBe(400000);
    expect(computeWorldBossMaxStrikeDamage(2000, 120000)).toBe(180000); // 최저 1,500 DPS 보장
    expect(computeWorldBossMaxStrikeDamage(5000, 60000)).toBe(90000);
    expect(computeWorldBossMaxStrikeDamage(0, 3000)).toBe(4500);

    const res = clampWorldBossStrikeDamage({ damage: 390000, elapsedMs: 120000, powerScore: 6000 });
    expect(res.maxDamage).toBe(216000); // 전투력 6,000 × 0.3 = 1,800 DPS × 120초
    expect(res.damage).toBe(216000);
    expect(res.clamped).toBe(true);
    const ok = clampWorldBossStrikeDamage({ damage: 100000, elapsedMs: 120000, powerScore: 6000 });
    expect(ok.damage).toBe(100000);
    expect(ok.clamped).toBe(false);
    expect(clampWorldBossStrikeDamage({ damage: -50, elapsedMs: 120000, powerScore: 6000 }).damage).toBe(0);

    expect(isWorldBossStrikeTimeValid(2999)).toBe(false);
    expect(isWorldBossStrikeTimeValid(3000)).toBe(true);
    expect(isWorldBossStrikeTimeValid(128000)).toBe(true);
    expect(isWorldBossStrikeTimeValid(128001)).toBe(false);
  });

  it('5) 강습 즉시 참여 보상(피해 12% 뎅 2,500~60,000 · 첫 강습 귀속 결정 · 50% 강타 뼈 파편) 검증', () => {
    expect(computeWorldBossStrikeReward({ damage: 999 })).toEqual({ cronia: 0, items: [] });
    expect(computeWorldBossStrikeReward({ damage: 1000 }).cronia).toBe(2500);
    expect(computeWorldBossStrikeReward({ damage: 120000 }).cronia).toBe(14400);
    expect(computeWorldBossStrikeReward({ damage: 400000 }).cronia).toBe(48000);

    const first = computeWorldBossStrikeReward({ damage: 50000, isFirstStrikeOfWindow: true });
    expect(first.items).toEqual([{ itemId: 'bound_abyss_crystal', qty: 2, bound: true }]);
    const heavy = computeWorldBossStrikeReward({ damage: 200000, isFirstStrikeOfWindow: false });
    expect(heavy.items).toEqual([{ itemId: 'abyssal_bone_shard', qty: 1, bound: false }]);
    const both = computeWorldBossStrikeReward({ damage: 200000, isFirstStrikeOfWindow: true });
    expect(both.items.map((i) => i.itemId)).toEqual(['bound_abyss_crystal', 'abyssal_bone_shard']);
    const light = computeWorldBossStrikeReward({ damage: 199999, isFirstStrikeOfWindow: false });
    expect(light.items).toEqual([]);
  });

  it('6) 종료 후 정산(격파 보너스 · 피해 순위 보너스 · 미격파 50% · 기여도 1% 하한) 검증', () => {
    const pool = getWorldBossPoolHp(0);
    expect(computeWorldBossSettlement({ bossIdx: 0, defeated: true, rank: 1, damage: 1000 }).eligible).toBe(false);
    expect(
      computeWorldBossSettlement({ bossIdx: 0, defeated: true, rank: 1, damage: pool / 100 - 1 }).cronia
    ).toBe(0);

    const top = computeWorldBossSettlement({ bossIdx: 0, defeated: true, rank: 1, damage: 400000 });
    expect(top.eligible).toBe(true);
    expect(top.cronia).toBe(120000 + 300000);
    expect(top.rankTierId).toBe('first');
    expect(top.items.map((i) => `${i.itemId}x${i.qty}`)).toEqual([
      'blessed_scrollx1',
      'archwyrm_flame_heartx1',
      'arcane_leap_scrollx2',
      'archwyrm_flame_heartx2'
    ]);

    const second = computeWorldBossSettlement({ bossIdx: 1, defeated: true, rank: 3, damage: 200000 });
    expect(second.cronia).toBe(120000 + 150000);
    expect(second.items.map((i) => `${i.itemId}x${i.qty}`)).toEqual([
      'blessed_scrollx1',
      'abyssal_bone_shardx4',
      'archwyrm_flame_heartx1'
    ]);

    const mid = computeWorldBossSettlement({ bossIdx: 2, defeated: true, rank: 10, damage: 100000 });
    expect(mid.cronia).toBe(120000 + 60000);
    expect(mid.items.map((i) => `${i.itemId}x${i.qty}`)).toEqual([
      'blessed_scrollx1',
      'black_wyrm_scalex3',
      'black_wyrm_scalex2'
    ]);

    const low = computeWorldBossSettlement({ bossIdx: 3, defeated: true, rank: 11, damage: 100000 });
    expect(low.cronia).toBe(120000);
    expect(low.rankTierId).toBeNull();
    expect(low.items.map((i) => `${i.itemId}x${i.qty}`)).toEqual([
      'blessed_scrollx1',
      'abyssal_bone_shardx3',
      'star_ironx3'
    ]);

    const notDefeated = computeWorldBossSettlement({ bossIdx: 0, defeated: false, rank: 1, damage: 400000 });
    expect(notDefeated.cronia).toBe(150000);
    expect(notDefeated.items).toEqual([]);
    const notDefeatedRank2 = computeWorldBossSettlement({ bossIdx: 0, defeated: false, rank: 2, damage: 400000 });
    expect(notDefeatedRank2.cronia).toBe(75000);
    const notDefeatedNoRank = computeWorldBossSettlement({ bossIdx: 0, defeated: false, rank: 30, damage: 400000 });
    expect(notDefeatedNoRank.cronia).toBe(0);

    expect(WORLD_BOSS_SETTLEMENT_REWARD.rankTiers.map((t) => t.id)).toEqual(['first', 'top3', 'top10']);
  });

  it('7) 창 전환 이월(applyWorldBossStrikeToProgress) · 슬롯 조회 · 정산 수령 가능 창 판정 검증', () => {
    let prog = sanitizeWorldBossProgress(null);
    const a1 = applyWorldBossStrikeToProgress(prog, { damage: 100000, windowIdx: 500 });
    expect(a1.isFirstStrikeOfWindow).toBe(true);
    prog = a1.progress;
    expect(prog.windowIdx).toBe(500);
    expect(prog.damage).toBe(100000);
    expect(prog.strikes).toBe(1);

    const a2 = applyWorldBossStrikeToProgress(prog, { damage: 50000, windowIdx: 500 });
    expect(a2.isFirstStrikeOfWindow).toBe(false);
    prog = a2.progress;
    expect(prog.damage).toBe(150000);
    expect(prog.strikes).toBe(2);
    expect(prog.bestStrike).toBe(100000);
    expect(resolveWorldBossStrikesLeft(prog, 500)).toBe(1);
    expect(resolveWorldBossStrikesLeft(prog, 501)).toBe(3);

    // 다음 창 강습: 직전 창 슬롯으로 이월 (정산 대기 유지)
    const a3 = applyWorldBossStrikeToProgress(prog, { damage: 80000, windowIdx: 501 });
    prog = a3.progress;
    expect(prog.windowIdx).toBe(501);
    expect(prog.damage).toBe(80000);
    expect(prog.strikes).toBe(1);
    expect(prog.prevWindowIdx).toBe(500);
    expect(prog.prevDamage).toBe(150000);
    expect(prog.prevSettled).toBe(false);
    expect(resolveWorldBossSlot(prog, 500)).toMatchObject({ found: true, slot: 'prev', damage: 150000 });
    expect(resolveWorldBossSlot(prog, 501)).toMatchObject({ found: true, slot: 'cur', damage: 80000 });
    expect(resolveWorldBossSlot(prog, 499).found).toBe(false);

    // 종료 직후 1개 창 동안만 수령 가능
    expect(isWorldBossSettlementClaimable(prog, 501)).toMatchObject({ claimable: true, windowIdx: 500, slot: 'prev', damage: 150000 });
    expect(isWorldBossSettlementClaimable(prog, 502)).toMatchObject({ claimable: true, windowIdx: 501, slot: 'cur', damage: 80000 });
    expect(isWorldBossSettlementClaimable(prog, 503).claimable).toBe(false);

    // 2창 이상 건너뛴 이월은 수령 기한 경과(settled) 처리
    const a4 = applyWorldBossStrikeToProgress(prog, { damage: 10000, windowIdx: 503 });
    expect(a4.progress.prevWindowIdx).toBe(501);
    expect(a4.progress.prevSettled).toBe(true);
  });

  it('8) 출정 사전 검증(레벨·안전지대·강습 횟수·동시 진행 차단) 검증', () => {
    const h = createWorldBossHarness('knight', 60);
    const ok = evaluateWorldBossEntry({
      player: h.player,
      actorState: h.state.actorState,
      mapsById: GameData.MAPS,
      nowMs: SAMPLE_MS
    });
    expect(ok.ok).toBe(true);
    expect(ok.strikesLeft).toBe(3);
    expect(ok.boss.idx).toBe(ok.window.bossIdx);

    const low = createWorldBossHarness('wizard', 49);
    expect(
      evaluateWorldBossEntry({ player: low.player, actorState: low.state.actorState, mapsById: GameData.MAPS }).code
    ).toBe('LEVEL_TOO_LOW');

    const player = { ...h.player, mapId: 'abyss_rift' };
    expect(
      evaluateWorldBossEntry({ player, actorState: h.state.actorState, mapsById: GameData.MAPS }).code
    ).toBe('NOT_IN_SAFE_TOWN');
    expect(isWorldBossSafeEntryMap('abyss_rift', GameData.MAPS)).toBe(false);
    expect(isWorldBossSafeEntryMap('proof_tower', GameData.MAPS)).toBe(false);
    expect(isWorldBossSafeEntryMap('whisper_isle', GameData.MAPS)).toBe(true);

    expect(
      evaluateWorldBossEntry({ player: h.player, activeRun: { active: true }, mapsById: GameData.MAPS }).code
    ).toBe('ALREADY_IN_STRIKE');
    expect(
      evaluateWorldBossEntry({ player: h.player, activeProofTowerRun: { active: true }, mapsById: GameData.MAPS }).code
    ).toBe('IN_PROOF_TOWER');
    expect(
      evaluateWorldBossEntry({ player: h.player, activeAbyssRiftRun: { active: true }, mapsById: GameData.MAPS }).code
    ).toBe('IN_ABYSS_RIFT');
    expect(
      evaluateWorldBossEntry({ player: { ...h.player, hp: 0 }, mapsById: GameData.MAPS }).code
    ).toBe('PLAYER_DEAD');

    const win = resolveWorldBossWindow(SAMPLE_MS);
    const exhausted = applyWorldBossStrikeToProgress(
      applyWorldBossStrikeToProgress(
        applyWorldBossStrikeToProgress(null, { damage: 1000, windowIdx: win.windowIdx }).progress,
        { damage: 1000, windowIdx: win.windowIdx }
      ).progress,
      { damage: 1000, windowIdx: win.windowIdx }
    ).progress;
    expect(
      evaluateWorldBossEntry({
        player: h.player,
        actorState: h.state.actorState,
        mapsById: GameData.MAPS,
        progress: exhausted,
        nowMs: SAMPLE_MS
      }).code
    ).toBe('STRIKES_EXHAUSTED');
  });

  it('9) 강습 보스 스폰 명세·피해 측정·표기 유틸 검증', () => {
    const spec = buildWorldBossStrikeEntitySpec(2);
    expect(spec.hp).toBe(400000);
    expect(spec.maxHp).toBe(400000);
    expect(spec.isBoss).toBe(true);
    expect(spec.uid).toBe('wb_boss_2');
    expect(spec.patterns).toHaveLength(3);
    expect(buildWorldBossStrikeEntitySpec(9)).toBeNull();

    expect(measureWorldBossStrikeDamage({ maxHp: 400000, hp: 300000 })).toBe(100000);
    expect(measureWorldBossStrikeDamage({ maxHp: 400000, hp: 0 })).toBe(400000);
    expect(measureWorldBossStrikeDamage({ maxHp: 400000, hp: 999999 })).toBe(0);
    expect(measureWorldBossStrikeDamage(null)).toBe(0);

    expect(formatWorldBossDamage(950)).toBe('950');
    expect(formatWorldBossDamage(123456)).toBe('12.3만');
    expect(formatWorldBossDamage(250000000)).toBe('2.50억');
    expect(formatWorldBossRemaining(3725)).toBe('1시간 02분');
    expect(formatWorldBossRemaining(75)).toBe('1분 15초');
  });

  it('10) 런타임 강습: 출정 → 전용 아레나·보스 스폰 → 시간 종료 오프라인 정산(서버 보정·횟수 차감) 검증', async () => {
    const h = createWorldBossHarness('knight', 60);
    const beforeCur = h.player.cur;

    const startRes = h.combat.startWorldBossStrike();
    expect(startRes.ok).toBe(true);
    expect(startRes.strikesLeft).toBe(3);
    expect(h.player.mapId).toBe('abyss_rift');
    expect(h.state.worldBossRun.active).toBe(true);
    // 파티에 속해 있어도 월드 보스 강습은 격리 채널로 핸드오프하지 않는다
    expect(h.switchedMaps.some((s) => s.topic.startsWith('abyss_rift_p_'))).toBe(false);

    const boss = h.state.monsters.find((m) => m.isWorldBossMob);
    expect(boss).toBeTruthy();
    expect(boss.maxHp).toBe(400000);
    expect(boss.tpl.isBoss).toBe(true);
    expect(h.state.actorState.autoHunt).toBe(true);

    // 중복 출정 차단
    expect(h.combat.startWorldBossStrike().code).toBe('ALREADY_IN_STRIKE');
    expect(h.combat.getWorldBossState().activeRun.active).toBe(true);

    h.combat.tickWorldBossStrike(30);
    boss.hp = 300000; // 누적 피해 100,000
    h.combat.tickWorldBossStrike(30);
    expect(h.state.worldBossRun.damage).toBe(100000);
    expect(h.state.worldBossRun.bossHpPct).toBe(75);

    h.combat.tickWorldBossStrike(61); // 총 121초 경과 → 종료
    await new Promise((r) => setTimeout(r, 20));

    expect(h.state.worldBossRun).toBeNull();
    expect(h.player.mapId).toBe('whisper_isle');
    const res = h.state.worldBossBoard.lastResult;
    expect(res.outcome).toBe('settled');
    expect(res.reasonCode).toBe('TIMEOUT');
    expect(res.rawDamage).toBe(100000);
    // 신규 캐릭터 전투력 기준 서버 보정 상한 적용 (elapsed 120,000ms 상한)
    const power = Math.max(120, Number(h.player.powerScore || 0));
    const cap = computeWorldBossMaxStrikeDamage(power, res.elapsedMs);
    expect(res.damage).toBe(Math.min(100000, cap));
    expect(h.player.worldBoss.strikes).toBe(1);
    expect(h.player.worldBoss.damage).toBe(res.damage);
    expect(h.player.worldBoss.windowIdx).toBe(resolveWorldBossWindow(Date.now()).windowIdx);
    expect(h.player.cur).toBe(beforeCur + res.rewardCur);
    expect(res.rewardCur).toBe(computeWorldBossStrikeReward({ damage: res.damage }).cronia);
    expect(h.openedModals).toContain('worldboss');
    expect(h.combat.getWorldBossState().strikesLeft).toBe(2);
  });

  it('11) 런타임 강습: 전투 불능(사망) 시 페널티 0% · 누적 피해 정산, 귀환 서 사용 시 중단 정산 검증', async () => {
    const h = createWorldBossHarness('dark', 55);
    h.player.exp = 44000;
    h.player.alignment = 120;
    h.combat.startWorldBossStrike();
    const boss = h.state.monsters.find((m) => m.isWorldBossMob);
    h.combat.tickWorldBossStrike(20);
    boss.hp = 390000;

    h.player.hp = 0;
    h.combat.handlePlayerDeath();
    await new Promise((r) => setTimeout(r, 20));

    expect(h.state.worldBossRun).toBeNull();
    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.player.exp).toBe(44000);
    expect(h.player.alignment).toBe(120);
    expect(Number(h.state.actorState.sanctuaryShackleTimer || 0)).toBe(0);
    expect(h.player.hp).toBe(h.state.derivedStats.maxHp);
    expect(h.state.worldBossBoard.lastResult.reasonCode).toBe('DEFEAT_DEATH');
    expect(h.state.worldBossBoard.lastResult.outcome).toBe('settled');
    expect(h.player.worldBoss.strikes).toBe(1);

    // 귀환 서 사용 → 자진 중단 정산
    h.player.consumables.whisper_return_scroll = 2;
    h.combat.startWorldBossStrike();
    const boss2 = h.state.monsters.find((m) => m.isWorldBossMob);
    h.combat.tickWorldBossStrike(10);
    boss2.hp = 350000;
    const used = h.combat.useConsumableItem('whisper_return_scroll', false);
    expect(used).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.state.worldBossRun).toBeNull();
    expect(h.state.worldBossBoard.lastResult.reasonCode).toBe('FORFEIT');
    expect(h.player.consumables.whisper_return_scroll).toBe(1);
    expect(h.player.worldBoss.strikes).toBe(2);
  });

  it('12) 강습 보스 처치(완파) 시 체력바 전량 피해로 정산 · 피해 0 강습은 횟수 미차감 검증', async () => {
    const h = createWorldBossHarness('elf', 60);
    h.player.powerScore = 20000; // 보정 상한이 체력바 이상이 되도록 고전투력 가정
    h.combat.startWorldBossStrike();
    const boss = h.state.monsters.find((m) => m.isWorldBossMob);
    h.combat.tickWorldBossStrike(100);
    boss.hp = 0;
    h.combat.handleMonsterDeath(boss);
    await new Promise((r) => setTimeout(r, 20));

    const res = h.state.worldBossBoard.lastResult;
    expect(res.reasonCode).toBe('BOSS_DOWN');
    expect(res.rawDamage).toBe(400000);
    expect(res.damage).toBe(400000);
    expect(res.clamped).toBe(false);
    expect(res.rewardCur).toBe(48000);
    expect(res.rewardItems.map((i) => i.item_id)).toEqual(['bound_abyss_crystal', 'abyssal_bone_shard']);
    expect(h.player.worldBoss.bestStrike).toBe(400000);
    expect(h.player.worldBoss.strikes).toBe(1);

    // 피해 0 강습: 횟수 차감 없음
    h.combat.startWorldBossStrike();
    h.combat.tickWorldBossStrike(2);
    const forfeitRes = await h.combat.forfeitWorldBossStrike({ silent: true });
    expect(forfeitRes.outcome).toBe('no_damage');
    expect(h.player.worldBoss.strikes).toBe(1);
    expect(h.combat.getWorldBossState().strikesLeft).toBe(2);
  });

  it('13) 창당 강습 3회 소진 후 출정 차단 및 직전 창 정산 수령(오프라인) 검증', async () => {
    const h = createWorldBossHarness('knight', 60);
    h.player.powerScore = 20000;
    for (let i = 0; i < 3; i += 1) {
      expect(h.combat.startWorldBossStrike().ok).toBe(true);
      const boss = h.state.monsters.find((m) => m.isWorldBossMob);
      h.combat.tickWorldBossStrike(60);
      boss.hp = 200000;
      await h.combat.forfeitWorldBossStrike({ silent: true });
    }
    expect(h.player.worldBoss.damage).toBe(600000);
    expect(h.player.worldBoss.strikes).toBe(3);
    const blocked = h.combat.startWorldBossStrike();
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('STRIKES_EXHAUSTED');

    // 직전 창 기록 주입 (격파 풀 체력 1,300,000 중 내 피해 600,000 → 미격파 로컬 집계)
    const nowWin = resolveWorldBossWindow(Date.now());
    h.player.worldBoss = sanitizeWorldBossProgress({
      window_idx: nowWin.windowIdx,
      damage: 0,
      strikes: 0,
      prev_window_idx: nowWin.windowIdx - 1,
      prev_damage: 600000,
      prev_settled: false
    });
    expect(h.combat.getWorldBossState().claim.claimable).toBe(true);
    const beforeCur = h.player.cur;
    const claimRes = await h.combat.claimWorldBossSettlement();
    expect(claimRes.ok).toBe(true);
    expect(claimRes.eligible).toBe(true);
    expect(claimRes.rank).toBe(1);
    // 로컬 집계에서는 내 피해 = 풀 피해 → 보스별 풀 체력에 따라 격파/미격파 분기
    const prevBoss = WORLD_BOSSES[(nowWin.windowIdx - 1) % 4];
    const defeated = 600000 >= prevBoss.poolHp;
    const expected = computeWorldBossSettlement({
      bossIdx: prevBoss.idx,
      defeated,
      rank: 1,
      damage: 600000,
      poolHp: prevBoss.poolHp
    });
    expect(claimRes.reward_cur).toBe(expected.cronia);
    expect(h.player.cur).toBe(beforeCur + expected.cronia);
    expect(h.player.worldBoss.prevSettled).toBe(true);

    const second = await h.combat.claimWorldBossSettlement();
    expect(second.ok).toBe(false);
    expect(second.code).toBe('NOTHING_TO_CLAIM');
  });

  it('14) 로컬 fetchWorldBossStatus(GM 격리 · 직전 창 미리보기) 검증', async () => {
    const h = createWorldBossHarness('knight', 60);
    const nowWin = resolveWorldBossWindow(Date.now());
    h.player.worldBoss = sanitizeWorldBossProgress({
      window_idx: nowWin.windowIdx,
      damage: 250000,
      strikes: 2,
      prev_window_idx: nowWin.windowIdx - 1,
      prev_damage: 120000
    });
    const status = await h.combat.fetchWorldBossStatus();
    expect(status.ok).toBe(true);
    expect(status.window.my_damage).toBe(250000);
    expect(status.window.strikes_left).toBe(1);
    expect(status.rankings).toHaveLength(1);
    expect(status.previous.claimable).toBe(true);
    expect(status.previous.preview.eligible).toBe(true);

    h.player.isGm = true;
    const gmStatus = await h.combat.fetchWorldBossStatus();
    expect(gmStatus.rankings).toHaveLength(0);
    expect(gmStatus.window.pool_damage).toBe(0);
    expect(gmStatus.previous.claimable).toBe(false);
  });

  it('15) 패널 컨트롤러 렌더(배너·강습 카드·랭킹·직전 정산)·라이브 시그니처 검증', () => {
    const h = createWorldBossHarness('knight', 60);
    const panel = createWorldBossPanelController({
      getState: () => h.loop.getState(),
      getLayoutState: () => ({ mode: 'landscape', width: 1280 }),
      getWorldBossState: () => h.combat.getWorldBossState(),
      fetchStatus: () => h.combat.fetchWorldBossStatus(),
      startStrike: () => h.combat.startWorldBossStrike(),
      claimSettlement: () => h.combat.claimWorldBossSettlement()
    });
    panel.openWithContext();
    const container = {
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll: () => []
    };
    panel.render(container);
    const win = resolveWorldBossWindow(Date.now());
    expect(container.innerHTML).toContain('world-boss-root');
    expect(container.innerHTML).toContain(win.boss.name);
    expect(container.innerHTML).toContain('btnStartWorldBossStrike');
    expect(container.innerHTML).toContain('서버 공유 체력풀');
    expect(container.innerHTML).toContain('강습 잔여 횟수');
    expect(container.innerHTML).toContain('다음 강림 예고');
    const sig = panel.getLiveSignature();
    expect(sig.startsWith(`${win.windowIdx}|60|whisper_isle|3|`)).toBe(true);
    expect(panel.isBusy()).toBe(false);
    panel.patchLiveValues({ querySelector: () => ({ textContent: '' }) });
    panel.close();
  });

  it('16) input.js 단축키 Z · index.html HUD/메뉴/도크 · uiController 모달 연결 정적 검증', () => {
    const inputSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'game', 'input.js'), 'utf8');
    expect(inputSrc).toContain("k === 'z'");
    expect(inputSrc).toContain("onOpenModal?.('worldboss')");

    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    expect(html).toContain('id="worldBossHudBar"');
    expect(html).toContain('id="worldBossHudText"');
    expect(html).toContain('id="worldBossTimerText"');
    expect(html).toContain('id="btnForfeitWorldBoss"');
    const modalMatches = html.match(/data-modal="worldboss"/g) || [];
    expect(modalMatches.length).toBeGreaterThanOrEqual(3);

    const ui = fs.readFileSync(path.join(REPO_ROOT, 'src', 'ui', 'uiController.js'), 'utf8');
    expect(ui).toContain("createWorldBossPanelController");
    expect(ui).toContain("case 'worldboss'");
    expect(ui).toContain("'worldboss',");
    expect(ui).toContain('worldBossPanel.close()');
    expect(ui).toContain("st.worldBossRun");

    const css = fs.readFileSync(path.join(REPO_ROOT, 'src', 'ui', 'style.css'), 'utf8');
    expect(css).toContain('.wb-pool-bar');
    expect(css).toContain('.world-boss-hud-bar');
  });

  it('17) SQL 마이그레이션 RPC 시그니처·JS 수치 1:1 일치·보안 설정 검증', () => {
    expect(fs.existsSync(SQL_PATH)).toBe(true);
    const sql = fs.readFileSync(SQL_PATH, 'utf8');

    expect(sql).toContain('add column if not exists world_boss jsonb');
    for (const fn of [
      'sanitize_world_boss_progress',
      'world_boss_slot_damage',
      'world_boss_pool_hp',
      'world_boss_boss_name',
      'world_boss_window_board',
      'world_boss_compute_settlement',
      'world_boss_grant_items',
      'world_boss_inventory_snapshot',
      'api_world_boss_status',
      'api_world_boss_strike',
      'api_world_boss_claim',
      'api_health'
    ]) {
      expect(sql).toContain(`create or replace function public.${fn}(`);
    }
    // 신규 테이블 0건
    expect(sql).not.toMatch(/create\s+table/i);
    // GM 9중 격리: 합계·순위·정산 전부 is_gm 제외
    expect((sql.match(/coalesce\(c\.is_gm, false\) = false/g) || []).length).toBeGreaterThanOrEqual(4);
    // 서버 권위 수치 1:1 일치
    expect(sql).toContain('floor(extract(epoch from v_now) / 7200)');
    expect(sql).toContain('greatest(15000::bigint, (greatest(0, coalesce(v_char.power_score, 0))::bigint * 3))');
    expect(sql).toContain('(v_dps_x10 * v_elapsed::bigint) / 10000');
    expect(sql).toContain('(v_dmg * 120) / 1000');
    expect(sql).toContain('greatest(2500::bigint, least(60000::bigint,');
    expect(sql).toContain('(v_dmg * 100) >= (400000::bigint * 50)');
    expect(sql).toContain('(v_dmg * 1000) >= (v_pool * 10)');
    expect(sql).toContain('v_cronia := v_cronia + 120000');
    expect(sql).toContain('v_tier_cronia := 300000');
    expect(sql).toContain('v_tier_cronia := 150000');
    expect(sql).toContain('v_tier_cronia := 60000');
    expect(sql).toContain('(v_tier_cronia * 50) / 100');
    expect(sql).toContain("code', 'STRIKES_EXHAUSTED'");
    expect(sql).toContain("code', 'INVALID_STRIKE_TIME'");
    expect(sql).toContain("code', 'NOTHING_TO_CLAIM'");
    expect(sql).toContain("code', 'BAG_FULL'");
    expect(sql).toContain('insert into public.notices');
    expect(sql).toContain("'world_boss_enabled', true");
    expect(sql).toContain("'schema_version', '20270102130000_phase_c37_world_boss_void_invasion'");
    // C36 api_health 본문 보존
    expect(sql).toContain("'proof_tower_weekly_affix_seasons', 6");
    expect(sql).toContain("'abyss_rift_weekly_cap', 3");

    // 풀 체력·보스명·격파 전리품이 JS 카탈로그와 동일
    for (const b of WORLD_BOSSES) {
      expect(sql).toContain(`${b.poolHp}::bigint`);
      expect(sql).toContain(`'${b.name}'`);
    }
    expect(sql).toContain("'item_id', 'archwyrm_flame_heart', 'qty', 1");
    expect(sql).toContain("'item_id', 'abyssal_bone_shard', 'qty', 4");
    expect(sql).toContain("'item_id', 'black_wyrm_scale', 'qty', 3");
    expect(sql).toContain("'item_id', 'star_iron', 'qty', 3");

    // SECURITY DEFINER search_path 고정 및 권한 회수·부여
    const defs = sql.match(/security definer\nset search_path = public, extensions/g) || [];
    expect(defs.length).toBe(4); // status / strike / claim / health
    for (const sig of [
      'sanitize_world_boss_progress(jsonb)',
      'world_boss_slot_damage(jsonb, bigint)',
      'world_boss_pool_hp(integer)',
      'world_boss_boss_name(integer)',
      'world_boss_window_board(text, bigint, integer)',
      'world_boss_compute_settlement(text, bigint, uuid, bigint)',
      'world_boss_grant_items(uuid, jsonb, boolean)',
      'world_boss_inventory_snapshot(uuid, boolean)'
    ]) {
      expect(sql).toContain(`revoke all on function public.${sig} from public, anon, authenticated;`);
    }
    expect(sql).toContain('grant execute on function public.api_world_boss_status(text) to anon, authenticated;');
    expect(sql).toContain('grant execute on function public.api_world_boss_strike(text, bigint, integer) to anon, authenticated;');
    expect(sql).toContain('grant execute on function public.api_world_boss_claim(text) to anon, authenticated;');
    // 타 앱 보호 테이블 불가침
    for (const t of ['gowon_accounts', 'gowon_rankings', 'user_coupons', 'eosa_players']) {
      expect(sql).not.toMatch(new RegExp(`(from|into|update|join)\\s+public\\.${t}`, 'i'));
    }
  });

  it('18) storage.js RPC 래퍼·아이템 변경 RPC 등록·gameEngine 공개 API 노출 정적 검증', () => {
    const storage = fs.readFileSync(path.join(REPO_ROOT, 'src', 'net', 'storage.js'), 'utf8');
    expect(storage).toContain("'api_world_boss_strike',");
    expect(storage).toContain("'api_world_boss_claim',");
    expect(storage).toContain("callRpc('api_world_boss_status'");
    expect(storage).toContain("callRpc('api_world_boss_strike'");
    expect(storage).toContain("callRpc('api_world_boss_claim'");
    expect(typeof StorageService.fetchWorldBossStatus).toBe('function');
    expect(typeof StorageService.strikeWorldBoss).toBe('function');
    expect(typeof StorageService.claimWorldBossSettlement).toBe('function');

    const engine = fs.readFileSync(path.join(REPO_ROOT, 'src', 'core', 'gameEngine.js'), 'utf8');
    for (const name of [
      'getWorldBossState',
      'fetchWorldBossStatus',
      'startWorldBossStrike',
      'forfeitWorldBossStrike',
      'claimWorldBossSettlement'
    ]) {
      expect(engine).toContain(`${name}: { value: combat.${name} }`);
    }
  });

  it('19) 서버 세션 없이 서버 RPC 호출 시 안전 실패(INVALID_SESSION) 검증', async () => {
    StorageService.clearSession?.();
    const a = await StorageService.fetchWorldBossStatus();
    expect(a.ok).toBe(false);
    expect(a.code).toBe('INVALID_SESSION');
    const b = await StorageService.strikeWorldBoss(1000, 5000);
    expect(b.ok).toBe(false);
    expect(b.code).toBe('INVALID_SESSION');
    const c = await StorageService.claimWorldBossSettlement();
    expect(c.ok).toBe(false);
    expect(c.code).toBe('INVALID_SESSION');
  });
});
