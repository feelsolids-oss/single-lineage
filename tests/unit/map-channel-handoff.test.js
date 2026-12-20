import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  DEFAULT_MAP_ID,
  normalizeMapChannelId,
  getRoomChannelNames,
  getGlobalRoomChannelNames,
  getMapChannelNames
} from '../../src/net/netConfig.js';
import { createRealtimeClient } from '../../src/net/realtime.js';
import { createPresenceManager } from '../../src/net/presence.js';
import { RemotePlayers, createRemotePlayersTracker } from '../../src/game/remotePlayers.js';
import { WORLD_MAX_CAPACITY } from '../../src/core/rules.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

/**
 * 인메모리 Supabase Realtime 멀티클라이언트 브로커
 * - 토픽별 broadcast / presence 상태 공유
 * - autoSubscribe=false 설정 시 비동기 구독·해제 타이밍을 수동 제어하여 경합(race) 시뮬레이션 지원
 */
function createMockRealtimeBroker({ autoSubscribe = true, autoUnsubscribe = true } = {}) {
  const topics = new Map();
  const timeline = [];
  const pendingSubscribes = [];
  const pendingUnsubscribes = [];

  function ensureTopic(topicName) {
    if (!topics.has(topicName)) {
      topics.set(topicName, {
        subscribers: new Set(),
        presenceByKey: new Map()
      });
    }
    return topics.get(topicName);
  }

  function clonePresenceState(presenceByKey) {
    const out = {};
    for (const [key, metas] of presenceByKey.entries()) {
      if (Array.isArray(metas) && metas.length > 0) {
        out[key] = metas.map((m) => ({ ...m }));
      }
    }
    return out;
  }

  function createClientFn() {
    const clientChannels = new Set();

    function channel(topicName, opts = {}) {
      const presenceKey = String(opts?.config?.presence?.key ?? 'anon');
      const broadcastHandlers = new Map();
      const presenceHandlers = new Map();
      let subscribeCb = null;
      let isSubscribed = false;
      let isRemoved = false;

      const ch = {
        topic: topicName,
        subTopic: topicName,
        on(type, filter, handler) {
          const ev = String(filter?.event || '*');
          if (type === 'broadcast') {
            if (!broadcastHandlers.has(ev)) broadcastHandlers.set(ev, []);
            broadcastHandlers.get(ev).push(handler);
          } else if (type === 'presence') {
            if (!presenceHandlers.has(ev)) presenceHandlers.set(ev, []);
            presenceHandlers.get(ev).push(handler);
          }
          return ch;
        },
        _deliverBroadcast(event, payload) {
          if (!isSubscribed || isRemoved) return;
          const fns = broadcastHandlers.get(event) || [];
          for (const fn of fns) {
            fn({ type: 'broadcast', event, payload: { ...payload } });
          }
        },
        _deliverPresence(event, payload) {
          if (!isSubscribed || isRemoved) return;
          const fns = presenceHandlers.get(event) || [];
          for (const fn of fns) {
            fn(payload);
          }
        },
        subscribe(cb) {
          subscribeCb = cb;
          timeline.push(`subscribe_req:${topicName}`);
          const finishSubscribe = (status = 'SUBSCRIBED') => {
            if (isRemoved && status === 'SUBSCRIBED') return;
            if (status === 'SUBSCRIBED') {
              isSubscribed = true;
              ensureTopic(topicName).subscribers.add(ch);
              timeline.push(`subscribed:${topicName}`);
              if (typeof subscribeCb === 'function') subscribeCb('SUBSCRIBED');
              ch._deliverPresence('sync', {});
            } else if (typeof subscribeCb === 'function') {
              subscribeCb(status);
            }
          };

          if (autoSubscribe) {
            queueMicrotask(() => finishSubscribe('SUBSCRIBED'));
          } else {
            pendingSubscribes.push({ topic: topicName, channel: ch, resolve: finishSubscribe });
          }
          return ch;
        },
        async send({ type, event, payload } = {}) {
          if (!isSubscribed || isRemoved) return 'error';
          timeline.push(`send:${topicName}:${event}:${payload?.type || 'pkt'}`);
          if (type === 'broadcast') {
            const room = ensureTopic(topicName);
            for (const peerCh of Array.from(room.subscribers)) {
              if (peerCh !== ch) {
                peerCh._deliverBroadcast(event, payload);
              }
            }
          }
          return 'ok';
        },
        async track(meta = {}) {
          if (!isSubscribed || isRemoved) return 'error';
          const room = ensureTopic(topicName);
          room.presenceByKey.set(presenceKey, [{ ...meta }]);
          timeline.push(`track:${topicName}:${presenceKey}`);
          for (const peerCh of Array.from(room.subscribers)) {
            peerCh._deliverPresence('join', { key: presenceKey, newPresences: [{ ...meta }] });
            peerCh._deliverPresence('sync', {});
          }
          return 'ok';
        },
        async untrack() {
          const room = ensureTopic(topicName);
          const hadKey = room.presenceByKey.delete(presenceKey);
          timeline.push(`untrack:${topicName}:${presenceKey}`);
          if (hadKey) {
            for (const peerCh of Array.from(room.subscribers)) {
              if (peerCh !== ch) {
                peerCh._deliverPresence('leave', { key: presenceKey, leftPresences: [] });
                peerCh._deliverPresence('sync', {});
              }
            }
          }
          return 'ok';
        },
        presenceState() {
          const room = topics.get(topicName);
          if (!room) return {};
          return clonePresenceState(room.presenceByKey);
        },
        async unsubscribe() {
          const doUnsub = () => {
            isSubscribed = false;
            isRemoved = true;
            clientChannels.delete(ch);
            const room = topics.get(topicName);
            if (room) {
              room.subscribers.delete(ch);
              room.presenceByKey.delete(presenceKey);
              for (const peerCh of Array.from(room.subscribers)) {
                peerCh._deliverPresence('sync', {});
              }
            }
            timeline.push(`unsubscribed:${topicName}`);
            if (typeof subscribeCb === 'function') {
              subscribeCb('CLOSED');
            }
            return 'ok';
          };

          if (autoUnsubscribe) {
            return doUnsub();
          }
          return new Promise((resolve) => {
            pendingUnsubscribes.push({
              topic: topicName,
              channel: ch,
              resolve: () => resolve(doUnsub())
            });
          });
        },
        teardown() {
          isSubscribed = false;
          isRemoved = true;
        }
      };

      clientChannels.add(ch);
      return ch;
    }

    async function removeChannel(ch) {
      if (!ch) return 'ok';
      timeline.push(`remove_req:${ch.topic}`);
      return ch.unsubscribe();
    }

    async function removeAllChannels() {
      const all = Array.from(clientChannels);
      clientChannels.clear();
      await Promise.all(all.map((ch) => ch.unsubscribe()));
      return [];
    }

    return {
      channel,
      removeChannel,
      removeAllChannels,
      getLiveChannelCount: () => clientChannels.size
    };
  }

  function countTotalSubscribersForMap(roomCode, mapId) {
    const names = getMapChannelNames(roomCode, mapId);
    return [names.presence, names.move, names.fx, names.combat].reduce((acc, t) => {
      return acc + (topics.get(t)?.subscribers.size || 0);
    }, 0);
  }

  function getSubscribedTopics() {
    const active = [];
    for (const [topicName, room] of topics.entries()) {
      if (room.subscribers.size > 0) {
        active.push({ topic: topicName, count: room.subscribers.size });
      }
    }
    return active;
  }

  async function flushHandshakes({ maxTicks = 12, subscribes = true, unsubscribes = true } = {}) {
    for (let i = 0; i < maxTicks; i += 1) {
      if (unsubscribes) {
        while (pendingUnsubscribes.length > 0) {
          pendingUnsubscribes.shift().resolve();
        }
      }
      if (subscribes) {
        while (pendingSubscribes.length > 0) {
          pendingSubscribes.shift().resolve('SUBSCRIBED');
        }
      }
      await Promise.resolve();
    }
  }

  return {
    createClientFn,
    topics,
    timeline,
    pendingSubscribes,
    pendingUnsubscribes,
    flushHandshakes,
    countTotalSubscribersForMap,
    getSubscribedTopics
  };
}

describe('[P9-2] 맵 단위 실시간 채널 분할 및 맵 전환 핸드오프 상태 기계', () => {
  beforeEach(() => {
    RemotePlayers.clear();
  });

  afterEach(() => {
    RemotePlayers.clear();
    vi.restoreAllMocks();
  });

  it('1) 맵 ID별 채널 키 분리: 6개 지역별 위치·이동·FX·전투·Presence 토픽이 완전히 분리되고 룸 전역 채널과 공존해야 한다', () => {
    const mapIds = [
      'whisper_isle',
      'dawn_meadow',
      'ash_forest',
      'waveend_isle',
      'scale_valley',
      'hellfire_plain'
    ];
    const seenTopics = new Set();

    for (const mapId of mapIds) {
      const names = getMapChannelNames('val:20', mapId);
      expect(names.roomCode).toBe('val20');
      expect(names.mapId).toBe(mapId);
      expect(names.presence).toBe(`room:val20:map:${mapId}:presence`);
      expect(names.move).toBe(`room:val20:map:${mapId}:move`);
      expect(names.fx).toBe(`room:val20:map:${mapId}:fx`);
      expect(names.combat).toBe(`room:val20:map:${mapId}:combat`);

      for (const topic of [names.presence, names.move, names.fx, names.combat]) {
        expect(seenTopics.has(topic)).toBe(false);
        seenTopics.add(topic);
      }
    }
    expect(seenTopics.size).toBe(mapIds.length * 4);

    // 레거시 별칭 및 비정상 입력 정규화
    expect(normalizeMapChannelId('village')).toBe('whisper_isle');
    expect(normalizeMapChannelId('forest')).toBe('ash_forest');
    expect(normalizeMapChannelId('  ASH_FOREST!! ')).toBe('ash_forest');
    expect(normalizeMapChannelId('')).toBe(DEFAULT_MAP_ID);

    // 룸 전역 채널(chat / state) 및 기존 getRoomChannelNames 하위 호환 유지
    const globalNames = getGlobalRoomChannelNames('val:20');
    expect(globalNames).toEqual({
      roomCode: 'val20',
      chat: 'room:val20:chat',
      state: 'room:val20:state'
    });
    expect(getRoomChannelNames('val:20').chat).toBe('room:val20:chat');
    expect(WORLD_MAX_CAPACITY).toBe(20);
  });

  it('2) 핸드오프 순서 보장: 맵 변경 시 ① 이전 맵 구독 해제·원격 캐시 즉시 정리 → ② 신규 맵 구독·초기 Presence/스냅샷 동기화 순서를 지켜야 한다', async () => {
    const broker = createMockRealtimeBroker();
    const rtA = createRealtimeClient({ createClientFn: broker.createClientFn });
    const prA = createPresenceManager(rtA);
    const trackerA = createRemotePlayersTracker();

    const rtB = createRealtimeClient({ createClientFn: broker.createClientFn });
    const prB = createPresenceManager(rtB);

    const rtC = createRealtimeClient({ createClientFn: broker.createClientFn });
    const prC = createPresenceManager(rtC);

    prA.onChange((list) => trackerA.syncFromPresence(list, 'char_A'));
    rtA.on('move', (pkt) => trackerA.onMovePacket(pkt, 'char_A'));

    // A, B는 whisper_isle 접속 / C는 ash_forest에서 정지 대기 중
    await rtA.connectRoom({
      roomCode: '1234',
      mapId: 'whisper_isle',
      characterId: 'char_A',
      profile: { name: '기사A', classId: 'knight', level: 12, map: 'whisper_isle', x: 13, y: 15 }
    });
    trackerA.handoffToMap('whisper_isle');
    prA.attach({
      roomCode: '1234',
      mapId: 'whisper_isle',
      characterId: 'char_A',
      initialProfile: { name: '기사A', classId: 'knight', level: 12, map: 'whisper_isle', x: 13, y: 15 }
    });

    await rtB.connectRoom({
      roomCode: '1234',
      mapId: 'whisper_isle',
      characterId: 'char_B',
      profile: { name: '엘프B', classId: 'elf', level: 14, map: 'whisper_isle', x: 16, y: 18 }
    });
    prB.attach({
      roomCode: '1234',
      mapId: 'whisper_isle',
      characterId: 'char_B',
      initialProfile: { name: '엘프B', classId: 'elf', level: 14, map: 'whisper_isle', x: 16, y: 18 }
    });

    await rtC.connectRoom({
      roomCode: '1234',
      mapId: 'ash_forest',
      characterId: 'char_C',
      profile: { name: '법사C', classId: 'wizard', level: 22, map: 'ash_forest', x: 28, y: 31 }
    });
    prC.attach({
      roomCode: '1234',
      mapId: 'ash_forest',
      characterId: 'char_C',
      initialProfile: { name: '법사C', classId: 'wizard', level: 22, map: 'ash_forest', x: 28, y: 31 }
    });
    // C가 ash_forest에서(30, 33)으로 이동 후 정지한 상태 시뮬레이션
    rtC.sendMove({ name: '법사C', classId: 'wizard', level: 22, map: 'ash_forest', x: 30, y: 33, anim: 'walk' }, 1000);
    rtC.sendMove({ name: '법사C', classId: 'wizard', level: 22, map: 'ash_forest', x: 31, y: 34, anim: 'idle' }, 1300);

    // 전환 전 A는 B만 보이고 C는 보이지 않아야 함
    expect(prA.getOnlineList().map((p) => p.character_id).sort()).toEqual(['char_A', 'char_B']);
    expect(trackerA.getCount()).toBe(1);
    expect(trackerA.getVisibleCount('whisper_isle')).toBe(1);

    broker.timeline.length = 0;

    // A가 포털을 통해 whisper_isle -> ash_forest 전환 시작
    trackerA.handoffToMap('ash_forest');
    const switchPromise = rtA.switchMap('ash_forest', {
      name: '기사A',
      classId: 'knight',
      level: 12,
      map: 'ash_forest',
      x: 8,
      y: 10
    });

    // ① 동기 시점(await 이전)에 이전 맵 원격 엔티티 캐시와 Presence 피어가 즉시 0건으로 정리되어야 함
    expect(trackerA.getCount()).toBe(0);
    expect(prA.getOnlineList().filter((p) => !p.isSelf)).toHaveLength(0);
    expect(rtA.getHandoffState()).toBe('LEAVING_MAP');

    const switchRes = await switchPromise;
    expect(switchRes.ok).toBe(true);
    expect(switchRes.mapId).toBe('ash_forest');
    expect(switchRes.fromMapId).toBe('whisper_isle');
    expect(rtA.getHandoffState()).toBe('ACTIVE');

    // 타임라인 순서 검증: 모든 whisper_isle 구독 해제가 ash_forest 구독 요청보다 먼저 완료되어야 함
    const lastOldUnsubIdx = Math.max(
      broker.timeline.indexOf('unsubscribed:room:1234:map:whisper_isle:presence'),
      broker.timeline.indexOf('unsubscribed:room:1234:map:whisper_isle:move'),
      broker.timeline.indexOf('unsubscribed:room:1234:map:whisper_isle:fx'),
      broker.timeline.indexOf('unsubscribed:room:1234:map:whisper_isle:combat')
    );
    const firstNewSubIdx = broker.timeline.indexOf('subscribe_req:room:1234:map:ash_forest:presence');
    expect(lastOldUnsubIdx).toBeGreaterThanOrEqual(0);
    expect(firstNewSubIdx).toBeGreaterThan(lastOldUnsubIdx);

    // whisper_isle에 남은 B의 목록에서 A가 즉시 제거되어야 함
    expect(prB.getOnlineList().map((p) => p.character_id)).toEqual(['char_B']);

    // ② 신규 맵(ash_forest) 합류 후 A와 C가 서로의 최신 위치 스냅샷과 Presence를 동기화해야 함
    expect(prA.getOnlineList().map((p) => p.character_id).sort()).toEqual(['char_A', 'char_C']);
    expect(prC.getOnlineList().map((p) => p.character_id).sort()).toEqual(['char_A', 'char_C']);
    expect(trackerA.getVisibleCount('ash_forest')).toBe(1);

    await rtA.disconnectRoom();
    await rtB.disconnectRoom();
    await rtC.disconnectRoom();
    prA.detach();
    prB.detach();
    prC.detach();
  });

  it('3) 타 맵 이벤트 격리: 서로 다른 맵 간 위치·이동·전투·FX·Presence 이벤트는 차단되고 룸 전역 채팅·소셜 동기화는 유지되어야 한다', async () => {
    const broker = createMockRealtimeBroker();
    const rtIsle = createRealtimeClient({ createClientFn: broker.createClientFn });
    const prIsle = createPresenceManager(rtIsle);
    const trackerIsle = createRemotePlayersTracker();

    const rtForest = createRealtimeClient({ createClientFn: broker.createClientFn });
    const prForest = createPresenceManager(rtForest);

    const isleReceived = { move: 0, fx: 0, combat: 0, pvpState: 0, chat: 0, socialState: 0 };
    rtIsle.on('move', (pkt) => {
      isleReceived.move += 1;
      trackerIsle.onMovePacket(pkt, 'hero_isle');
    });
    rtIsle.on('fx', () => {
      isleReceived.fx += 1;
    });
    rtIsle.on('combat', () => {
      isleReceived.combat += 1;
    });
    rtIsle.on('chat', () => {
      isleReceived.chat += 1;
    });
    rtIsle.on('state', (pkt) => {
      if (pkt?.type === 'pvp_sync') isleReceived.pvpState += 1;
      if (pkt?.type === 'social_sync') isleReceived.socialState += 1;
    });

    await rtIsle.connectRoom({
      roomCode: '7788',
      mapId: 'whisper_isle',
      characterId: 'hero_isle',
      profile: { name: '섬지기', classId: 'knight', level: 10, map: 'whisper_isle', x: 12, y: 14 }
    });
    trackerIsle.handoffToMap('whisper_isle');
    prIsle.attach({
      roomCode: '7788',
      mapId: 'whisper_isle',
      characterId: 'hero_isle',
      initialProfile: { name: '섬지기', classId: 'knight', level: 10, map: 'whisper_isle', x: 12, y: 14 }
    });

    await rtForest.connectRoom({
      roomCode: '7788',
      mapId: 'ash_forest',
      characterId: 'hero_forest',
      profile: { name: '숲사냥꾼', classId: 'dark', level: 25, map: 'ash_forest', x: 20, y: 20 }
    });
    prForest.attach({
      roomCode: '7788',
      mapId: 'ash_forest',
      characterId: 'hero_forest',
      initialProfile: { name: '숲사냥꾼', classId: 'dark', level: 25, map: 'ash_forest', x: 20, y: 20 }
    });

    // ash_forest 유저가 이동·스킬FX·전투(PvP) 패킷 연속 송신
    rtForest.sendMove({ map: 'ash_forest', x: 20, y: 20, anim: 'walk' }, 1000);
    rtForest.sendMove({ map: 'ash_forest', x: 22, y: 21, anim: 'walk' }, 1250);
    rtForest.sendFx({ id: 'hero_forest', type: 'burst', map: 'ash_forest', x: 22, y: 21 });
    rtForest.sendState({
      type: 'pvp_sync',
      map: 'ash_forest',
      attackerId: 'hero_forest',
      targetId: 'hero_isle',
      damage: 45
    });

    // 타 맵으로 위변조된 송신 시도 또한 클라이언트 송신 가드에서 차단되어야 함
    expect(rtForest.sendMove({ map: 'whisper_isle', x: 13, y: 15, anim: 'walk' }, 1600)).toBe(false);
    expect(rtForest.sendFx({ id: 'hero_forest', map: 'whisper_isle', x: 13, y: 15 })).toBe(false);
    expect(rtForest.sendCombat({ type: 'pvp_sync', map: 'whisper_isle', damage: 99 })).toBe(false);

    // 비정상 타 맵 페이로드를 로컬 추적기에 직접 주입해도 필터링되어야 함
    expect(
      trackerIsle.onMovePacket({ id: 'ghost_other', map: 'hellfire_plain', x: 15, y: 15 }, 'hero_isle')
    ).toBe(false);
    expect(
      prIsle.touchPeer('ghost_other', { map: 'hellfire_plain', x: 15, y: 15 })
    ).toBe(false);

    expect(isleReceived.move).toBe(0);
    expect(isleReceived.fx).toBe(0);
    expect(isleReceived.combat).toBe(0);
    expect(isleReceived.pvpState).toBe(0);
    expect(trackerIsle.getCount()).toBe(0);
    expect(prIsle.getOnlineList().map((p) => p.character_id)).toEqual(['hero_isle']);

    // 반면 룸 전역 채팅과 소셜 상태(파티/결의단/거래) 동기화는 맵이 달라도 정상 도달해야 함
    expect(rtForest.sendChat({ id: 'm1', roomCode: '7788', channel: 'room', message: '보스 출현!' })).toBe(true);
    expect(rtForest.sendState({ type: 'social_sync', domain: 'party', fromId: 'hero_forest' })).toBe(true);

    expect(isleReceived.chat).toBe(1);
    expect(isleReceived.socialState).toBe(1);

    await rtIsle.disconnectRoom();
    await rtForest.disconnectRoom();
    prIsle.detach();
    prForest.detach();
  });

  it('4) 연속 맵 전환 경합(Race) 방어: 빠른 연속 이동(A -> B -> C -> D 및 왕복) 시 세대 가드로 고스트 리스너·중복 구독·잔류 엔티티가 0건이어야 한다', async () => {
    const broker = createMockRealtimeBroker({ autoSubscribe: false, autoUnsubscribe: false });
    const rt = createRealtimeClient({ createClientFn: broker.createClientFn });
    const pr = createPresenceManager(rt);
    const tracker = createRemotePlayersTracker();

    const receivedMoves = [];
    rt.on('move', (pkt) => {
      receivedMoves.push(pkt);
      tracker.onMovePacket(pkt, 'runner_1');
    });
    pr.onChange((list) => tracker.syncFromPresence(list, 'runner_1'));

    // 초기 whisper_isle 접속 완료
    const connectPromise = rt.connectRoom({
      roomCode: '9020',
      mapId: 'whisper_isle',
      characterId: 'runner_1',
      profile: { name: '질주자', classId: 'dark', level: 30, map: 'whisper_isle', x: 13, y: 15 }
    });
    await broker.flushHandshakes();
    const connRes = await connectPromise;
    expect(connRes.ok).toBe(true);
    tracker.handoffToMap('whisper_isle');
    pr.attach({
      roomCode: '9020',
      mapId: 'whisper_isle',
      characterId: 'runner_1',
      initialProfile: { name: '질주자', classId: 'dark', level: 30, map: 'whisper_isle', x: 13, y: 15 }
    });
    tracker.onMovePacket(
      { id: 'old_isle_peer', name: '섬주민', map: 'whisper_isle', x: 14, y: 16 },
      'runner_1'
    );
    expect(tracker.getCount()).toBe(1);

    // 1) whisper_isle 해제 완료 전에 dawn_meadow -> ash_forest 연속 호출
    const pDawn = rt.switchMap('dawn_meadow', { map: 'dawn_meadow', x: 10, y: 10 });
    const pAsh = rt.switchMap('ash_forest', { map: 'ash_forest', x: 12, y: 12 });

    // whisper_isle 의 지연된 unsubscribe 만 해소(신규 subscribe 는 보류)
    await broker.flushHandshakes({ maxTicks: 24, subscribes: false, unsubscribes: true });

    // dawn_meadow 는 채널 생성조차 하지 않고 SUPERSEDED 로 종료되어야 함
    const resDawn = await pDawn;
    expect(resDawn.ok).toBe(false);
    expect(resDawn.code).toBe('SUPERSEDED');
    expect(broker.countTotalSubscribersForMap('9020', 'dawn_meadow')).toBe(0);

    // 2) ash_forest 채널이 절반(2/4)만 SUBSCRIBED 된 도중에 scale_valley -> hellfire_plain -> scale_valley 왕복 전환!
    expect(broker.pendingSubscribes.length).toBe(4);
    const staleAshSubs = broker.pendingSubscribes.splice(0, 4);
    staleAshSubs[0].resolve('SUBSCRIBED');
    staleAshSubs[1].resolve('SUBSCRIBED');

    const pValley1 = rt.switchMap('scale_valley', { map: 'scale_valley', x: 18, y: 20 });
    const pHellfire = rt.switchMap('hellfire_plain', { map: 'hellfire_plain', x: 25, y: 25 });
    const pValleyFinal = rt.switchMap('scale_valley', { map: 'scale_valley', x: 19, y: 21 });

    // 이미 무효화된 ash_forest 의 나머지 2개 채널이 뒤늦게 SUBSCRIBED 콜백 및 유령 패킷을 쏘아도 100% 무시되어야 함
    staleAshSubs[2].resolve('SUBSCRIBED');
    staleAshSubs[3].resolve('SUBSCRIBED');
    staleAshSubs[1].channel._deliverBroadcast('move', {
      id: 'ghost_ash',
      name: '유령',
      map: 'ash_forest',
      x: 50,
      y: 50
    });

    // 누적된 unsubscribe 큐를 순차 해소하며 최종 scale_valley 구독까지 진행
    await broker.flushHandshakes({ maxTicks: 24, subscribes: true, unsubscribes: true });

    const [resAsh, resValley1, resHellfire, resFinal] = await Promise.all([
      pAsh,
      pValley1,
      pHellfire,
      pValleyFinal
    ]);

    expect(resAsh.code).toBe('SUPERSEDED');
    expect(resValley1.code).toBe('SUPERSEDED');
    expect(resHellfire.code).toBe('SUPERSEDED');
    expect(resFinal.ok).toBe(true);
    expect(resFinal.mapId).toBe('scale_valley');

    // 최종 활성 구독 검증: 룸 전역 2개(chat, state) + scale_valley 4개 = 정확히 6개, 각 구독자 수 = 1
    const liveTopics = broker.getSubscribedTopics();
    expect(liveTopics.map((t) => t.topic).sort()).toEqual([
      'room:9020:chat',
      'room:9020:map:scale_valley:combat',
      'room:9020:map:scale_valley:fx',
      'room:9020:map:scale_valley:move',
      'room:9020:map:scale_valley:presence',
      'room:9020:state'
    ]);
    expect(liveTopics.every((t) => t.count === 1)).toBe(true);

    // 이전·중간 경유 맵 잔류 구독 0건, 유령 이동 패킷 수신 0건, 이전 맵 원격 캐릭터 잔류 0명
    expect(broker.countTotalSubscribersForMap('9020', 'whisper_isle')).toBe(0);
    expect(broker.countTotalSubscribersForMap('9020', 'dawn_meadow')).toBe(0);
    expect(broker.countTotalSubscribersForMap('9020', 'ash_forest')).toBe(0);
    expect(broker.countTotalSubscribersForMap('9020', 'hellfire_plain')).toBe(0);
    expect(receivedMoves).toHaveLength(0);
    expect(tracker.getCount()).toBe(0);
    expect(pr.getMapId()).toBe('scale_valley');

    const discPromise = rt.disconnectRoom();
    await broker.flushHandshakes({ maxTicks: 12, subscribes: false, unsubscribes: true });
    await discPromise;
    pr.detach();
  });

  it('5) 인게임 맵 전환 트리거(포털 이동 · 귀환 두루마리 · 전투 사망 리스폰) 통합 핸드오프 검증', async () => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });

    const broker = createMockRealtimeBroker();
    const rt = createRealtimeClient({ createClientFn: broker.createClientFn });
    const pr = createPresenceManager(rt);

    const state = {
      net: {
        RealtimeClient: rt,
        PresenceManager: pr,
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
      log: () => {}
    };
    const ctx = { state, actions };
    Object.assign(actions, createRendererDomain(ctx));
    const entities = Object.assign(actions, createEntitiesDomain(ctx));
    const combat = Object.assign(actions, createCombatDomain(ctx));
    Object.assign(actions, createInputDomain(ctx));
    const loop = Object.assign(actions, createLoopDomain(ctx));

    loop.startSession('4321', '발트라기사', '1234', {
      id: 'char_hero_1',
      nickname: '발트라기사',
      classId: 'knight',
      className: '철갑기사',
      level: 8,
      exp: 50,
      cur: 5000,
      hp: 300,
      mp: 80,
      mapId: 'whisper_isle',
      x: 13,
      y: 15,
      equipment: { weapon: null, helm: null, armor: null, sub: null },
      bagEquips: [],
      consumables: { return_scroll: 2, red_potion: 5 }
    });
    loop.stopLoop();
    await new Promise((r) => setTimeout(r, 15));

    expect(rt.getCurrentMapId()).toBe('whisper_isle');
    expect(broker.countTotalSubscribersForMap('4321', 'whisper_isle')).toBe(4);

    // whisper_isle 에 동행 유저 1명 주입
    RemotePlayers.onMovePacket(
      { id: 'peer_isle', name: '마을동료', map: 'whisper_isle', x: 14, y: 15 },
      'char_hero_1'
    );
    expect(RemotePlayers.getVisibleCount('whisper_isle')).toBe(1);

    // ① 포털 이동: whisper_isle -> ash_forest
    entities.enterMap('ash_forest', 10, 12);
    expect(RemotePlayers.getCount()).toBe(0); // 프레임 0 즉시 제거
    await new Promise((r) => setTimeout(r, 15));
    expect(rt.getCurrentMapId()).toBe('ash_forest');
    expect(broker.countTotalSubscribersForMap('4321', 'whisper_isle')).toBe(0);
    expect(broker.countTotalSubscribersForMap('4321', 'ash_forest')).toBe(4);

    // ash_forest 에 동행 유저 1명 주입
    RemotePlayers.onMovePacket(
      { id: 'peer_forest', name: '숲동료', map: 'ash_forest', x: 11, y: 12 },
      'char_hero_1'
    );
    expect(RemotePlayers.getVisibleCount('ash_forest')).toBe(1);

    // ② 귀환 두루마리 사용: ash_forest -> whisper_isle
    expect(combat.useConsumableItem('return_scroll', false)).toBe(true);
    expect(state.player.mapId).toBe('whisper_isle');
    expect(RemotePlayers.getCount()).toBe(0);
    await new Promise((r) => setTimeout(r, 15));
    expect(rt.getCurrentMapId()).toBe('whisper_isle');
    expect(broker.countTotalSubscribersForMap('4321', 'ash_forest')).toBe(0);
    expect(broker.countTotalSubscribersForMap('4321', 'whisper_isle')).toBe(4);

    // ③ 사냥터 이동 후 전투 사망 리스폰: hellfire_plain -> whisper_isle
    entities.enterMap('hellfire_plain', 15, 15);
    await new Promise((r) => setTimeout(r, 15));
    expect(rt.getCurrentMapId()).toBe('hellfire_plain');
    RemotePlayers.onMovePacket(
      { id: 'peer_hell', name: '화염전사', map: 'hellfire_plain', x: 16, y: 16 },
      'char_hero_1'
    );
    expect(RemotePlayers.getVisibleCount('hellfire_plain')).toBe(1);

    state.player.hp = 1;
    combat.applyDamageToPlayer(9999, true); // 보스 강타로 사망 유도
    expect(state.player.mapId).toBe('whisper_isle');
    expect(RemotePlayers.getCount()).toBe(0);
    await new Promise((r) => setTimeout(r, 15));
    expect(rt.getCurrentMapId()).toBe('whisper_isle');
    expect(broker.countTotalSubscribersForMap('4321', 'hellfire_plain')).toBe(0);
    expect(broker.countTotalSubscribersForMap('4321', 'whisper_isle')).toBe(4);

    await loop.disconnectMultiplayer();
  });
});
