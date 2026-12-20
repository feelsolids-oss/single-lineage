import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ADAPTIVE_THROTTLE_TIERS,
  PRIORITY_BYPASS_EVENTS,
  resolveAdaptiveThrottleProfile,
  createMoveThrottle
} from '../../src/net/netConfig.js';
import { createInterpBuffer } from '../../src/net/interp.js';
import { createRealtimeClient } from '../../src/net/realtime.js';
import { RemotePlayers, createRemotePlayersTracker } from '../../src/game/remotePlayers.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';

function createSingleClientMockBroker() {
  const sentMessages = [];
  let presencePayload = {};

  function createClientFn() {
    const channels = new Set();
    return {
      channel(topic) {
        const ch = {
          topic,
          on() {
            return ch;
          },
          subscribe(cb) {
            queueMicrotask(() => cb?.('SUBSCRIBED'));
            return ch;
          },
          async send(msg) {
            sentMessages.push({ topic, ...msg });
            return 'ok';
          },
          async track() {
            return 'ok';
          },
          async untrack() {
            return 'ok';
          },
          presenceState() {
            return presencePayload;
          },
          async unsubscribe() {
            channels.delete(ch);
            return 'ok';
          }
        };
        channels.add(ch);
        return ch;
      },
      async removeChannel(ch) {
        await ch?.unsubscribe?.();
        return 'ok';
      },
      async removeAllChannels() {
        await Promise.all(Array.from(channels).map((c) => c.unsubscribe()));
        return [];
      }
    };
  }

  return {
    createClientFn,
    sentMessages,
    setPresencePayload(next) {
      presencePayload = next;
    }
  };
}

describe('[P9-4] 동시접속 밀집도 기반 적응형 브로드캐스트 스로틀 및 원격 보간 호환', () => {
  beforeEach(() => {
    RemotePlayers.clear();
  });

  afterEach(() => {
    RemotePlayers.clear();
    vi.restoreAllMocks();
  });

  it('1) 밀집도 3단계 구간 전환: 1~6인(저밀집 167ms) / 7~12인(중밀집 250ms) / 13~20인(고밀집 350ms)으로 최소 전송 간격이 자동 조절되어야 한다', () => {
    expect(ADAPTIVE_THROTTLE_TIERS).toHaveLength(3);

    // 구간 경계값 확인
    expect(resolveAdaptiveThrottleProfile(1)).toMatchObject({ id: 'low', moveIntervalMs: 167, interpDelayMs: 120, idleDecayMs: 450 });
    expect(resolveAdaptiveThrottleProfile(6)).toMatchObject({ id: 'low', moveIntervalMs: 167, interpDelayMs: 120, idleDecayMs: 450 });
    expect(resolveAdaptiveThrottleProfile(7)).toMatchObject({ id: 'medium', moveIntervalMs: 250, interpDelayMs: 200, idleDecayMs: 600 });
    expect(resolveAdaptiveThrottleProfile(12)).toMatchObject({ id: 'medium', moveIntervalMs: 250, interpDelayMs: 200, idleDecayMs: 600 });
    expect(resolveAdaptiveThrottleProfile(13)).toMatchObject({ id: 'high', moveIntervalMs: 350, interpDelayMs: 320, idleDecayMs: 850 });
    expect(resolveAdaptiveThrottleProfile(20)).toMatchObject({ id: 'high', moveIntervalMs: 350, interpDelayMs: 320, idleDecayMs: 850 });

    const runWalkWindow = (density) => {
      const throttle = createMoveThrottle();
      throttle.setDensity(density);
      // 앵커 초기화
      throttle.shouldSend({ map: 'ash_forest', x: 10, y: 10, dir: 1, anim: 'idle' }, 0);

      const sentAt = [];
      for (let t = 20; t <= 2000; t += 20) {
        const sample = { map: 'ash_forest', x: 10 + t * 0.01, y: 10, dir: 1, anim: 'walk' };
        if (throttle.shouldSend(sample, t)) {
          throttle.markSent(sample, t);
          sentAt.push(t);
        }
      }
      return { sentAt, intervalMs: throttle.getIntervalMs() };
    };

    const low = runWalkWindow(4);
    const medium = runWalkWindow(10);
    const high = runWalkWindow(18);

    expect(low.intervalMs).toBe(167);
    expect(medium.intervalMs).toBe(250);
    expect(high.intervalMs).toBe(350);

    // 밀집도가 올라갈수록 동일 2초 이동 시 패킷 수가 단계적으로 감소해야 함
    expect(low.sentAt.length).toBeGreaterThan(medium.sentAt.length);
    expect(medium.sentAt.length).toBeGreaterThan(high.sentAt.length);

    // 고밀집 구간 연속 패킷 간 최소 간격 >= 350ms 보장
    for (let i = 1; i < high.sentAt.length; i += 1) {
      expect(high.sentAt[i] - high.sentAt[i - 1]).toBeGreaterThanOrEqual(350);
    }
  });

  it('2) 정지 상태 유휴 패킷 억제: 좌표·방향 변화가 없는 정지 상태에서는 0패킷을 유지하고 방향 변경 시에만 1회 송신해야 한다', () => {
    const throttle = createMoveThrottle();
    throttle.setDensity(16);

    let sent = 0;
    for (let t = 0; t <= 5000; t += 50) {
      const idle = { map: 'whisper_isle', x: 13, y: 15, dir: 1, anim: 'idle' };
      if (throttle.shouldSend(idle, t)) {
        throttle.markSent(idle, t);
        sent += 1;
      }
    }
    expect(sent).toBe(0);

    // 정지 중 방향 전환(dir: 1 -> -1) 1회 송신 허용 후 다시 정지 0패킷
    const turned = { map: 'whisper_isle', x: 13, y: 15, dir: -1, anim: 'idle' };
    expect(throttle.shouldSend(turned, 5100)).toBe(true);
    throttle.markSent(turned, 5100);

    for (let t = 5200; t <= 8000; t += 100) {
      expect(throttle.shouldSend(turned, t)).toBe(false);
    }
  });

  it('3) 핵심 이벤트 즉시 송신(Priority Bypass): 고밀집 350ms 스로틀 중에도 공격·스킬·피격·사망·아이템획득·맵이동·정지확정은 즉시 송신되어야 한다', async () => {
    for (const ev of ['attack', 'skill', 'hit', 'death', 'pickup', 'map_change', 'stop_snap']) {
      expect(PRIORITY_BYPASS_EVENTS.has(ev)).toBe(true);
    }

    const broker = createSingleClientMockBroker();
    const rt = createRealtimeClient({ createClientFn: broker.createClientFn });
    await rt.connectRoom({
      roomCode: '1234',
      mapId: 'ash_forest',
      characterId: 'hero_p4',
      profile: { name: '검성', classId: 'knight', level: 25, map: 'ash_forest', x: 10, y: 10, dir: 1, anim: 'idle' }
    });
    rt.setDensity(18);
    expect(rt.getThrottleState()).toMatchObject({ tier: 'high', moveIntervalMs: 350 });

    // 앵커 초기화 및 1차 이동 송신 (t=1000)
    rt.sendMove({ map: 'ash_forest', x: 10, y: 10, dir: 1, anim: 'idle' }, 900);
    expect(rt.sendMove({ map: 'ash_forest', x: 11, y: 10, dir: 1, anim: 'walk' }, 1000)).toBe(true);

    // 일반 이동은 350ms 미만(t=1050)에서 차단되어야 함
    expect(rt.sendMove({ map: 'ash_forest', x: 12, y: 10, dir: 1, anim: 'walk' }, 1050)).toBe(false);

    // 이동 종료 최종 정지 좌표 스냅(walk -> idle)은 t=1060(60ms 경과 < 350ms)에도 스로틀 대기 없이 즉시 송신!
    expect(rt.sendMove({ map: 'ash_forest', x: 12.1, y: 10, dir: 1, anim: 'idle' }, 1060)).toBe(true);
    // 정지 스냅 직후 반복 정지는 다시 억제(0패킷)
    expect(rt.sendMove({ map: 'ash_forest', x: 12.1, y: 10, dir: 1, anim: 'idle' }, 1500)).toBe(false);

    // 공격·스킬·피격·사망·아이템획득·맵이동 핵심 이벤트는 10ms 간격 연속 발생 시에도 스로틀 우회 즉시 송신
    expect(rt.flushPriorityEvent('attack', { x: 12.1, y: 10, anim: 'attack' }, 1510)).toBe(true);
    expect(rt.flushPriorityEvent('skill', { x: 12.1, y: 10, anim: 'attack' }, 1520)).toBe(true);
    expect(rt.flushPriorityEvent('hit', { x: 12.1, y: 10, anim: 'idle' }, 1530)).toBe(true);
    expect(rt.flushPriorityEvent('pickup', { x: 12.1, y: 10, anim: 'idle' }, 1540)).toBe(true);
    expect(rt.flushPriorityEvent('death', { x: 12.1, y: 10, anim: 'idle' }, 1550)).toBe(true);
    expect(rt.flushPriorityEvent('map_change', { x: 12.1, y: 10, anim: 'idle' }, 1560)).toBe(true);

    const moveSends = broker.sentMessages.filter((m) => m.event === 'move');
    expect(moveSends.map((m) => m.payload.reason)).toEqual([
      'move',
      'stop_snap',
      'attack',
      'skill',
      'hit',
      'pickup',
      'death',
      'map_change'
    ]);
    expect(moveSends.slice(1).every((m) => m.payload.priority === true)).toBe(true);
    expect(moveSends[0].payload.sendIntervalMs).toBe(350);
    expect(rt.getMetrics().priorityFlushCount).toBe(7);

    await rt.disconnectRoom();
  });

  it('4) 원격 보간 호환성: 고밀집 350ms 송신 주기에서 보간 시간창(320ms)과 유휴 감쇠(850ms)가 확장되어 이동이 끊기지 않아야 한다', () => {
    const buf = createInterpBuffer();
    const highWin = buf.setDensity(18);
    expect(highWin).toEqual({ interpDelayMs: 320, idleDecayMs: 850, tier: 'high' });

    // 350ms 간격(t=1000 -> 1350 -> 1700)으로 도착하는 원격 이동 패킷
    buf.pushSnapshot('peer_high', { x: 10, y: 10, map: 'ash_forest', anim: 'walk' }, 1000);
    buf.pushSnapshot('peer_high', { x: 12, y: 10, map: 'ash_forest', anim: 'walk' }, 1350);
    buf.pushSnapshot('peer_high', { x: 14, y: 10, map: 'ash_forest', anim: 'walk' }, 1700);

    // t=1495 -> targetT = 1495 - 320 = 1175 (1000~1350 정확히 50% 지점 -> x=11.0, 부드러운 보간 유지)
    const mid1 = buf.sample('peer_high', 1495);
    expect(mid1.x).toBeCloseTo(11, 5);
    expect(mid1.snapped).toBe(false);
    expect(mid1.anim).toBe('walk');

    // t=1845 -> targetT = 1845 - 320 = 1525 (1350~1700 정확히 50% 지점 -> x=13.0)
    const mid2 = buf.sample('peer_high', 1845);
    expect(mid2.x).toBeCloseTo(13, 5);
    expect(mid2.snapped).toBe(false);
    expect(mid2.anim).toBe('walk');

    // 지터 포함 500ms 지연(now=2200, last.t=1700 -> 500ms <= 850ms)에도 walk가 idle로 깜빡이지 않아야 함
    const jitterHold = buf.sample('peer_high', 2200);
    expect(jitterHold.x).toBe(14);
    expect(jitterHold.anim).toBe('walk');

    // 850ms 초과 무응답 시에만 안전하게 idle 전환
    const decayed = buf.sample('peer_high', 2600);
    expect(decayed.anim).toBe('idle');

    // RemotePlayers 래퍼에서도 동일 보간 시간창 동기화 확인
    const tracker = createRemotePlayersTracker();
    expect(tracker.setDensity(15)).toEqual({ interpDelayMs: 320, idleDecayMs: 850, tier: 'high' });
    expect(tracker.getInterpWindow().interpDelayMs).toBe(320);
  });

  it('5) 인게임 통합: 16인 고밀집 상태에서 루프·전투·드롭 획득 시 적응형 스로틀과 우선순위 즉시 송신이 정상 연동되어야 한다', async () => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });

    const broker = createSingleClientMockBroker();
    const rt = createRealtimeClient({ createClientFn: broker.createClientFn });
    const mockOnline16 = Array.from({ length: 16 }, (_, i) => ({
      character_id: i === 0 ? 'hero_dense' : `ally_${i}`,
      name: `유저${i}`,
      classId: 'knight',
      level: 20,
      map: 'ash_forest',
      x: 15 + (i % 4),
      y: 15 + Math.floor(i / 4)
    }));
    const mockPr = {
      attach: () => {},
      detach: () => {},
      beginMapHandoff: () => true,
      completeMapHandoff: () => true,
      updateState: () => {},
      onChange: () => () => {},
      getOnlineList: () => mockOnline16,
      getOnlineCount: () => mockOnline16.length
    };

    const state = {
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

    loop.startSession('1234', '밀집검사', '1234', {
      id: 'hero_dense',
      nickname: '밀집검사',
      classId: 'knight',
      className: '철갑기사',
      level: 20,
      exp: 0,
      cur: 5000,
      hp: 400,
      mp: 120,
      mapId: 'ash_forest',
      x: 15,
      y: 15,
      equipment: { weapon: null, helm: null, armor: null, sub: null },
      bagEquips: [],
      consumables: { red_potion: 5 }
    });
    loop.stopLoop();
    await new Promise((r) => setTimeout(r, 15));

    // stepTick 실행 -> 16인 고밀집(high, 350ms / 320ms) 자동 전환 확인
    loop.stepTick(0.016, 1000, 1000);
    expect(rt.getThrottleState()).toMatchObject({
      densityCount: 16,
      tier: 'high',
      moveIntervalMs: 350,
      interpDelayMs: 320
    });
    expect(RemotePlayers.getInterpWindow()).toEqual({
      interpDelayMs: 320,
      idleDecayMs: 850,
      tier: 'high'
    });

    // 아이템 드롭 획득 시 priority='pickup' 즉시 송신 확인
    broker.sentMessages.length = 0;
    entities.spawnGroundDrop({ kind: 'gold', amount: 100, x: 15, y: 15 }, 'ash_forest');
    entities.collectDrop(state.groundDrops.length - 1);

    // 몬스터 일반 공격 시 priority='attack' 즉시 송신 확인
    const dummyMob = { x: 15.5, y: 15, hp: 200, def: 5, tpl: { name: '고블린', def: 5, exp: 10, goldMin: 1, goldMax: 1, drops: [] } };
    combat.performNormalAttack(dummyMob);

    const priorityReasons = broker.sentMessages
      .filter((m) => m.event === 'move' && m.payload?.priority)
      .map((m) => m.payload.reason);
    expect(priorityReasons).toContain('pickup');
    expect(priorityReasons).toContain('attack');

    await loop.disconnectMultiplayer();
  });
});
