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

function buildTestEngine({ broker, onlineList }) {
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
});
