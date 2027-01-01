import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRealtimeClient } from '../../src/net/realtime.js';
import { createPresenceManager } from '../../src/net/presence.js';
import { StorageService } from '../../src/net/storage.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { RemotePlayers } from '../../src/game/remotePlayers.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import {
  QUOTA_PROFILE_ULTRA_LOW,
  SUPABASE_FREE_REALTIME_MONTHLY_LIMIT,
  calcUltraLowMoveIntervalMs,
  estimateMonthlyRealtimeMessages
} from '../../src/core/quotaBudget.js';

function createMockRealtimeBroker() {
  const sentMessages = [];
  const trackCalls = [];

  const createClientFn = () => ({
    channel: (topic) => {
      const ch = {
        topic,
        subTopic: topic,
        on: () => ch,
        subscribe: (cb) => {
          queueMicrotask(() => cb?.('SUBSCRIBED'));
          return ch;
        },
        send: async (msg) => {
          sentMessages.push({ topic, ...msg });
          return 'ok';
        },
        track: async (meta) => {
          trackCalls.push({ topic, meta });
          return 'ok';
        },
        untrack: async () => 'ok',
        presenceState: () => ({}),
        unsubscribe: async () => 'ok'
      };
      return ch;
    },
    removeChannel: async () => 'ok',
    removeAllChannels: async () => 'ok'
  });

  return { sentMessages, trackCalls, createClientFn };
}

function buildTestEngine({ broker, onlineList, quotaSaverProfile } = {}) {
  if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
  vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
  vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
    ok: true,
    can_claim: true,
    claimed_today: false,
    remaining_seconds: 0
  });

  const rt = createRealtimeClient({ createClientFn: broker.createClientFn });
  const mockPr = {
    attach: () => {},
    detach: () => {},
    beginMapHandoff: () => true,
    completeMapHandoff: () => true,
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => onlineList,
    getOnlineCount: () => onlineList.length
  };

  const state = {
    ...(quotaSaverProfile ? { quotaSaverProfile } : {}),
    net: { RealtimeClient: rt, PresenceManager: mockPr, ready: Promise.resolve() },
    callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
  };
  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: () => {}
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));

  return { rt, state, actions, entities, combat, loop };
}

async function waitForRealtimeActive(rt, timeoutMs = 1000) {
  const start = Date.now();
  while (rt.getHandoffState() !== 'ACTIVE' && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await new Promise((r) => setTimeout(r, 5));
}

describe('[Realtime Quota Saver] 솔로 무전송·고빈도 쿨다운·절전 억제·Presence 쓰로틀 검증', () => {
  afterEach(() => {
    RemotePlayers.clear();
    PowerSaveManager.exit?.();
    vi.restoreAllMocks();
  });

  it('1) 솔로(같은 맵 타 유저 0명) 활성 세션에서는 move·monster_snapshot·combat 우선송신·fx를 0건으로 차단해야 한다', async () => {
    const broker = createMockRealtimeBroker();
    const soloOnline = [{ character_id: 'hero_solo', map: 'hellfire_plain', x: 10, y: 10 }];
    const { rt, loop, entities, combat, state } = buildTestEngine({ broker, onlineList: soloOnline });

    loop.startSession('1234', '솔로기사', '1234', {
      id: 'hero_solo',
      nickname: '솔로기사',
      classId: 'knight',
      className: '철갑기사',
      level: 40,
      exp: 0,
      cur: 5000,
      hp: 800,
      mp: 200,
      mapId: 'hellfire_plain',
      x: 10,
      y: 10,
      equipment: { weapon: null, helm: null, armor: null, sub: null },
      bagEquips: [],
      consumables: { red_potion: 5 }
    });
    loop.stopLoop();
    await waitForRealtimeActive(rt);

    // 초기 진입 패킷 비우기
    broker.sentMessages.length = 0;

    // 이동·스냅샷·드롭·공격 실행 -> 타 유저 0명이므로 모두 0건이어야 함
    state.player.x = 12;
    loop.stepTick(0.016, 2000, 2000);
    state.player.x = 14;
    loop.stepTick(0.016, 3000, 3000);
    expect(loop.broadcastOpenFieldSnapshotIfDue(4000)).toBe(false);

    entities.spawnGroundDrop({ kind: 'gold', amount: 100, x: 14, y: 10 }, 'hellfire_plain');
    entities.collectDrop(state.groundDrops.length - 1);

    const dummyMob = {
      slotId: 0,
      monsterId: 'orc_warrior',
      x: 14.5,
      y: 10,
      hp: 200,
      def: 5,
      tpl: { id: 'orc_warrior', name: '오크 전사', def: 5, exp: 10, drops: [] }
    };
    combat.performNormalAttack(dummyMob);

    // 솔로 맵에서 몬스터 결정타 처치(handleMonsterDeath)가 발생해도 스냅샷 강제 송신(force)이 0건이어야 함
    state.derivedStats.hitRate = 1;
    state.actorState.attackCooldown = 0;
    const killingMob = {
      slotId: 1,
      monsterId: 'orc_warrior',
      x: 14.5,
      y: 10,
      hp: 1,
      def: 0,
      tpl: { id: 'orc_warrior', name: '오크 전사', def: 0, exp: 10, drops: [] }
    };
    combat.performNormalAttack(killingMob);
    expect(killingMob.hp).toBe(0);

    state.player.consumables.random_leap_scroll = 2;
    expect(combat.useConsumableItem('random_leap_scroll', false)).toBe(true);

    expect(broker.sentMessages).toHaveLength(0);
    await loop.disconnectMultiplayer();
  });

  it('2) 다인 맵에서도 전투 우선송신 쿨다운·절전모드 억제 및 스냅샷 750ms 최소 주기가 적용되어야 한다', async () => {
    const broker = createMockRealtimeBroker();
    const multiOnline = [
      { character_id: 'hero_m1', map: 'hellfire_plain', x: 10, y: 10 },
      { character_id: 'hero_m2', map: 'hellfire_plain', x: 12, y: 10 }
    ];
    const { rt, loop, state } = buildTestEngine({ broker, onlineList: multiOnline });

    loop.startSession('1234', '동행기사', '1234', {
      id: 'hero_m1',
      nickname: '동행기사',
      classId: 'knight',
      className: '철갑기사',
      level: 40,
      exp: 0,
      cur: 5000,
      hp: 800,
      mp: 200,
      mapId: 'hellfire_plain',
      x: 10,
      y: 10,
      equipment: { weapon: null, helm: null, armor: null, sub: null },
      bagEquips: [],
      consumables: { red_potion: 5 }
    });
    loop.stopLoop();
    await waitForRealtimeActive(rt);
    broker.sentMessages.length = 0;

    // 1차 attack 통과, 500ms 뒤 중복 attack은 1800ms 쿨다운으로 억제, 2000ms 뒤 재허용
    expect(loop.flushPriorityNetState('attack', { anim: 'attack' }, 10000)).toBe(true);
    expect(loop.flushPriorityNetState('attack', { anim: 'attack' }, 10500)).toBe(false);
    expect(loop.flushPriorityNetState('attack', { anim: 'attack' }, 12000)).toBe(true);

    // OLED 절전 활성 시 전투 우선송신 전면 억제
    state.powerSaveActive = true;
    expect(loop.flushPriorityNetState('attack', { anim: 'attack' }, 20000)).toBe(false);
    expect(loop.flushPriorityNetState('hit', null, 20000)).toBe(false);
    expect(loop.flushPriorityNetState('pickup', null, 20000)).toBe(false);

    await loop.disconnectMultiplayer();
  });

  it('3) PresenceManager.updateState는 동일 맵 연속 호출 시 5초 쓰로틀로 trackPresence 폭주를 차단해야 한다', async () => {
    const broker = createMockRealtimeBroker();
    const rt = createRealtimeClient({ createClientFn: broker.createClientFn });
    await rt.connectRoom({
      roomCode: '1234',
      mapId: 'hellfire_plain',
      characterId: 'hero_p',
      profile: { name: '테스터', map: 'hellfire_plain', x: 10, y: 10 }
    });

    const pr = createPresenceManager(rt);
    pr.attach({
      roomCode: '1234',
      mapId: 'hellfire_plain',
      characterId: 'hero_p',
      initialProfile: { name: '테스터', map: 'hellfire_plain', x: 10, y: 10 }
    });

    const beforeCount = broker.trackCalls.length;
    await pr.updateState({ level: 41 });
    await pr.updateState({ level: 42 });
    await pr.updateState({ level: 43 });

    // 5초 이내 연속 updateState는 추가 trackPresence 호출 0건
    expect(broker.trackCalls.length).toBe(beforeCount);

    // force: true 또는 맵 변경 시에는 즉시 track 허용
    await pr.updateState({ level: 44 }, { force: true });
    expect(broker.trackCalls.length).toBe(beforeCount + 1);

    pr.detach();
    await rt.disconnectRoom();
  });

  it('4) [Phase C15 초저전송] 20인 상시 사냥 예산 추정치가 무료 플랜 월 200만 건 미만이며, 다인 맵 사냥 중 스냅샷/FX/전투우선송신/30초 Presence 하트비트가 0건이어야 한다', async () => {
    // 20인 24시간×30일 풀가동(만렙 사냥 + 5맵 분산, 포그라운드 50%) 및 1맵 20인 집중 모두 200만 건 미만
    const est24hMaxLv = estimateMonthlyRealtimeMessages({
      players: 20,
      mapsCount: 5,
      hoursPerDay: 24,
      daysPerMonth: 30,
      foregroundRatio: 0.5,
      allMaxLevel: true
    });
    expect(est24hMaxLv.withinFreeLimit).toBe(true);
    expect(est24hMaxLv.totalMonthly).toBeLessThan(SUPABASE_FREE_REALTIME_MONTHLY_LIMIT);

    const est8hLeveling = estimateMonthlyRealtimeMessages({
      players: 20,
      mapsCount: 5,
      hoursPerDay: 8,
      daysPerMonth: 30,
      foregroundRatio: 0.5,
      allMaxLevel: false
    });
    expect(est8hLeveling.withinFreeLimit).toBe(true);
    expect(est8hLeveling.totalMonthly).toBeLessThan(SUPABASE_FREE_REALTIME_MONTHLY_LIMIT * 0.5);

    // 밀집도 제곱 비례 자동사냥 이동 간격 및 절전/솔로 0건 검증
    expect(calcUltraLowMoveIntervalMs({ mapPlayerCount: 1, autoHunt: true })).toBe(Infinity);
    expect(calcUltraLowMoveIntervalMs({ mapPlayerCount: 10, autoHunt: true, dormant: true })).toBe(Infinity);
    expect(calcUltraLowMoveIntervalMs({ mapPlayerCount: 2, autoHunt: true })).toBe(60_000);
    expect(calcUltraLowMoveIntervalMs({ mapPlayerCount: 4, autoHunt: true })).toBe(240_000);
    expect(calcUltraLowMoveIntervalMs({ mapPlayerCount: 20, autoHunt: true })).toBe(6_000_000);

    // 실제 엔진 ultra_low 모드: 다인 맵(4명)에서도 로컬 사냥 전환 + 전투 우선송신/FX/스냅샷/하트비트/map_enter_snapshot 0건
    const broker = createMockRealtimeBroker();
    const party4Online = [
      { character_id: 'hero_u1', map: 'hellfire_plain', x: 10, y: 10 },
      { character_id: 'hero_u2', map: 'hellfire_plain', x: 12, y: 10 },
      { character_id: 'hero_u3', map: 'hellfire_plain', x: 13, y: 10 },
      { character_id: 'hero_u4', map: 'hellfire_plain', x: 14, y: 10 }
    ];
    const { rt, loop, combat, entities, state } = buildTestEngine({
      broker,
      onlineList: party4Online,
      quotaSaverProfile: QUOTA_PROFILE_ULTRA_LOW
    });

    loop.startSession('1234', '초저전송기사', '1234', {
      id: 'hero_u1',
      nickname: '초저전송기사',
      classId: 'knight',
      className: '철갑기사',
      level: 60,
      exp: 0,
      cur: 5000,
      hp: 800,
      mp: 200,
      mapId: 'hellfire_plain',
      x: 10,
      y: 10,
      equipment: { weapon: null, helm: null, armor: null, sub: null },
      bagEquips: [],
      consumables: { red_potion: 5 }
    });
    loop.stopLoop();
    await waitForRealtimeActive(rt);

    // map_enter_snapshot 미송신 및 30초 Presence 하트비트 타이머 비활성 확인
    expect(broker.sentMessages.filter((m) => m.payload?.type === 'map_enter_snapshot')).toHaveLength(0);
    expect(state.presenceHeartbeatTimer).toBeNull();

    broker.sentMessages.length = 0;

    // 자동사냥 ON + 전투/드롭/스냅샷 실행 -> 로컬 몬스터 시뮬레이션 유지, 전투 우선송신·FX·스냅샷 모두 0건
    state.actorState.autoHunt = true;
    expect(loop.broadcastOpenFieldSnapshotIfDue(5000)).toBe(false);
    expect(loop.flushPriorityNetState('attack', { anim: 'attack' }, 10000)).toBe(false);
    expect(loop.flushPriorityNetState('skill', { anim: 'cast' }, 10000)).toBe(false);
    expect(loop.flushPriorityNetState('hit', null, 10000)).toBe(false);
    expect(loop.flushPriorityNetState('pickup', null, 10000)).toBe(false);

    entities.spawnGroundDrop({ kind: 'gold', amount: 100, x: 10, y: 10 }, 'hellfire_plain');
    entities.collectDrop(state.groundDrops.length - 1);
    const dummyMob = {
      slotId: 0,
      monsterId: 'orc_warrior',
      x: 10.5,
      y: 10,
      hp: 200,
      def: 5,
      tpl: { id: 'orc_warrior', name: '오크 전사', def: 5, exp: 10, drops: [] }
    };
    combat.performNormalAttack(dummyMob);
    expect(broker.sentMessages).toHaveLength(0);

    // 전원 Lv.60 파티 사냥 시 api_party_distribute_exp RPC 생략 확인
    state.socialState.party = { id: 'party-max' };
    state.socialState.partyMembers = [
      { character_id: 'hero_u1', name: '초저전송기사', class_id: 'knight', level: 60 },
      { character_id: 'hero_u2', name: '만렙요정', class_id: 'elf', level: 60 }
    ];
    const distSkip = await combat.distributePartyKillExp({ id: 'orc_warrior', name: '오크 전사', exp: 100 });
    expect(distSkip).toMatchObject({ ok: true, skipped: 'ALL_MAX_LEVEL' });

    await loop.disconnectMultiplayer();
  });

  it('5) PresenceManager.pruneStale은 Realtime Presence에 생존 중인 피어를 30초 경과 후에도 유령 제거하지 않아야 한다', () => {
    const mockRt = {
      on: () => () => {},
      getCurrentMapId: () => 'ash_forest',
      trackPresence: async () => true,
      disconnectRoom: async () => {},
      getPresenceState: () => ({
        peer_alive: [{ character_id: 'peer_alive', name: '생존동료', map: 'ash_forest', x: 15, y: 15, ts: 1000 }]
      })
    };
    const pr = createPresenceManager(mockRt);
    pr.attach({
      roomCode: '1234',
      mapId: 'ash_forest',
      characterId: 'hero_self',
      initialProfile: { name: '본인', map: 'ash_forest', x: 10, y: 10 }
    });

    // 10분 뒤 pruneStale 호출 시에도 Realtime Presence에 생존 중인 피어는 유지됨
    const removed = pr.pruneStale(Date.now() + 600_000);
    expect(removed).toEqual([]);
    expect(pr.getOnlineList(Date.now() + 600_000).some((p) => p.character_id === 'peer_alive')).toBe(true);
    pr.detach();
  });

  it('6) StorageService.saveGame은 일시 DB 데드락(40P01) 시 1회 자동 재시도로 복구하고, HTTP 402 시 요금제 제한 안내를 반환해야 한다', async () => {
    StorageService.setSession?.({ roomCode: '1234', nickname: '재시도기사', token: 'tok_retry', characterId: 'cid-r' });
    const sessionSpy = vi.spyOn(StorageService, 'getSession');
    // fetch 모킹: 1회차 500(40P01 deadlock) -> 2회차 200 ok
    let attempts = 0;
    vi.stubGlobal('fetch', async (url) => {
      const fn = String(url).split('/rpc/')[1] || '';
      if (fn === 'api_auth_character') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, session_token: 'tok_retry', character: { id: 'cid-r', name: '재시도기사' } })
        };
      }
      if (fn === 'api_get_character') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, character: { id: 'cid-r', name: '재시도기사', class_id: 'knight', level: 10 }, items: [] })
        };
      }
      if (fn === 'api_save_progress') {
        attempts += 1;
        if (attempts === 1) {
          return {
            ok: false,
            status: 500,
            text: async () => JSON.stringify({ code: '40P01', message: 'deadlock detected' })
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, accepted: ['exp'], rejected: [] })
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
    });

    await StorageService.loadGame('1234', '재시도기사', '1234');
    const retryRes = await StorageService.saveGame('1234', '재시도기사', '1234', {
      nickname: '재시도기사',
      classId: 'knight',
      level: 10,
      exp: 50,
      cur: 1000,
      hp: 300,
      mp: 100,
      mapId: 'ash_forest',
      x: 10,
      y: 10,
      equipment: {},
      consumables: {},
      bagEquips: []
    });
    expect(retryRes.ok).toBe(true);
    expect(attempts).toBe(2);

    // HTTP 402 응답 시 QUOTA_RESTRICTED 코드 및 한도 초과 안내 문구 반환
    vi.stubGlobal('fetch', async () => ({
      ok: false,
      status: 402,
      text: async () => JSON.stringify({ message: 'Payment Required' })
    }));
    const quotaRes = await StorageService.saveGame('1234', '재시도기사', '1234', {
      nickname: '재시도기사',
      classId: 'knight',
      level: 10,
      exp: 60,
      cur: 1000,
      hp: 300,
      mp: 100,
      mapId: 'ash_forest',
      x: 10,
      y: 10,
      equipment: {},
      consumables: {},
      bagEquips: []
    });
    expect(quotaRes.ok).toBe(false);
    expect(quotaRes.code).toBe('QUOTA_RESTRICTED');
    expect(quotaRes.error).toContain('402');

    sessionSpy.mockRestore();
    StorageService.clearSession();
    vi.unstubAllGlobals();
  });
});
