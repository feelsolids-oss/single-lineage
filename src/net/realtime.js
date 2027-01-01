/* ==========================================================================
   realtime.js - 발트라 연대기 Supabase Realtime 맵 단위 채널 분할 및 핸드오프 클라이언트
   - 룸 전역 채널(chat / state) + 현재 mapId 격리 채널(presence / move / fx / combat)
   - 맵 전환 핸드오프 상태 기계:
     ① 기존 맵 구독 해제(player_leave -> untrack -> removeChannel/unsubscribe)
     ② 세대(mapGeneration) 가드 대조 후 신규 맵 채널 구독 및 초기 Presence·스냅샷 동기화
   - 6Hz·2px 이동 쓰로틀, 지수 백오프 재연결, 최근 1초 tx/rx 패킷율 및 이동 지연 계측
   ========================================================================== */

import { createClient } from '@supabase/supabase-js';
import {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  NET_CONFIG,
  DEFAULT_MAP_ID,
  sanitizeRoomCode,
  normalizeMapChannelId,
  getGlobalRoomChannelNames,
  getMapChannelNames,
  createMoveThrottle
} from './netConfig.js';

const SUPPORTED_EVENTS = new Set([
  'move',
  'fx',
  'combat',
  'chat',
  'state',
  'presence_sync',
  'presence_join',
  'presence_leave',
  'map_leaving',
  'map_joined',
  'status',
  'reconnect'
]);

const MAP_LOCAL_STATE_TYPES = new Set([
  'pvp_sync',
  'combat',
  'combat_sync',
  'player_leave',
  'map_enter_snapshot',
  'mass_heal',
  'single_heal',
  'monster_snapshot',
  'monster_sync_req',
  'monster_host_state',
  'mob_hit',
  'mob_hit_batch',
  'mob_kill'
]);

export function calcReconnectDelayMs(attempt, config = NET_CONFIG, jitterRng = Math.random) {
  const base = Number(config?.RECONNECT_BASE_MS ?? NET_CONFIG.RECONNECT_BASE_MS);
  const max = Number(config?.RECONNECT_MAX_MS ?? NET_CONFIG.RECONNECT_MAX_MS);
  const step = Math.max(0, Math.floor(Number(attempt) || 0));
  const capped = Math.min(max, base * Math.pow(2, step));
  const jitter = Math.floor(jitterRng() * 251);
  return capped + jitter;
}

function percentile(sortedNums, p) {
  if (!sortedNums.length) return 0;
  const idx = Math.min(
    sortedNums.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedNums.length) - 1)
  );
  return Math.round(sortedNums[idx]);
}

function unwrapBroadcast(envelope) {
  if (envelope && typeof envelope === 'object' && 'payload' in envelope) {
    return envelope.payload;
  }
  return envelope;
}

export function createRealtimeClient(customConfig = {}) {
  const cfg = { ...NET_CONFIG, ...customConfig };
  const supabaseUrl = customConfig.supabaseUrl || SUPABASE_URL;
  const supabaseKey = customConfig.supabaseKey || SUPABASE_ANON_KEY;
  const clientFactory =
    typeof customConfig.createClientFn === 'function' ? customConfig.createClientFn : createClient;
  const subscribeTimeoutMs = Math.max(500, Number(customConfig.subscribeTimeoutMs ?? 8000));

  const listeners = new Map();
  for (const ev of SUPPORTED_EVENTS) {
    listeners.set(ev, new Set());
  }

  const moveThrottle = createMoveThrottle(cfg);

  let supabase = null;
  let roomChannels = {};
  let mapChannels = {};
  const liveMapChannelSet = new Set();

  let roomConnected = false;
  let mapConnected = false;
  let connected = false;
  let handoffState = 'IDLE';
  let intentionalDisconnect = false;
  let hasConnectedOnce = false;
  let isReconnectCycle = false;
  let reconnectAttempts = 0;
  let reconnectTimer = null;

  let connGeneration = 0;
  let mapGeneration = 0;
  let pendingMapSubscribeAbort = null;
  let mapTeardownChain = Promise.resolve();
  let activeMapHandoffPromise = Promise.resolve({ ok: false, code: 'IDLE' });

  let currentRoomCode = '';
  let currentMapId = '';
  let currentCharacterId = '';
  let currentProfile = null;
  let currentRoomChannelNames = null;
  let currentMapChannelNames = null;
  let skipMapEnterSnapshot = false;

  const lastSnapshotReplyByPeer = new Map();
  const txTimestamps = [];
  const rxTimestamps = [];
  const latencySamples = [];
  let lastLatencyMs = 0;
  let activeDensityCount = 1;
  let activeThrottleProfile = moveThrottle.getProfile();
  let priorityFlushCount = 0;
  let suppressedIdleCount = 0;

  function setDensity(playerCount = 1) {
    const count = Math.max(1, Math.floor(Number(playerCount) || 1));
    activeDensityCount = count;
    activeThrottleProfile = moveThrottle.setDensity(count);
    return { ...activeThrottleProfile };
  }

  function syncDensityFromPresenceState() {
    const raw = getPresenceState() || {};
    const ids = new Set();
    if (currentCharacterId) ids.add(String(currentCharacterId));
    for (const [key, metas] of Object.entries(raw)) {
      if (Array.isArray(metas) && metas.length > 0) {
        for (const m of metas) {
          const cid = String(m?.character_id ?? m?.id ?? key ?? '').trim();
          if (cid) ids.add(cid);
        }
      }
    }
    if (ids.size > 0) {
      setDensity(ids.size);
    }
    return activeDensityCount;
  }

  function getThrottleState() {
    return {
      densityCount: activeDensityCount,
      tier: activeThrottleProfile.id,
      moveIntervalMs: moveThrottle.getIntervalMs(),
      moveHz: activeThrottleProfile.moveHz,
      interpDelayMs: activeThrottleProfile.interpDelayMs,
      idleDecayMs: activeThrottleProfile.idleDecayMs,
      priorityFlushCount,
      suppressedIdleCount
    };
  }

  function emit(eventName, payload) {
    const bucket = listeners.get(eventName);
    if (!bucket) return;
    for (const fn of bucket) {
      try {
        fn(payload);
      } catch (_) {}
    }
  }

  function on(eventName, listener) {
    if (!SUPPORTED_EVENTS.has(eventName) || typeof listener !== 'function') {
      return () => {};
    }
    const bucket = listeners.get(eventName);
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
    };
  }

  function recordTx(nowMs = Date.now()) {
    txTimestamps.push(nowMs);
    pruneRateWindow(nowMs);
  }

  function recordRx(nowMs = Date.now()) {
    rxTimestamps.push(nowMs);
    pruneRateWindow(nowMs);
  }

  function pruneRateWindow(nowMs = Date.now()) {
    const cutoff = nowMs - 1000;
    while (txTimestamps.length > 0 && txTimestamps[0] < cutoff) {
      txTimestamps.shift();
    }
    while (rxTimestamps.length > 0 && rxTimestamps[0] < cutoff) {
      rxTimestamps.shift();
    }
  }

  function recordLatency(ms) {
    if (!Number.isFinite(ms) || ms < 0 || ms > 5000) return;
    lastLatencyMs = Math.round(ms);
    latencySamples.push(ms);
    if (latencySamples.length > 200) {
      latencySamples.shift();
    }
  }

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function getCombinedChannelNames() {
    if (!currentRoomCode) return null;
    const rNames = currentRoomChannelNames || getGlobalRoomChannelNames(currentRoomCode);
    const mNames =
      currentMapChannelNames || getMapChannelNames(currentRoomCode, currentMapId || DEFAULT_MAP_ID);
    return {
      roomCode: currentRoomCode,
      mapId: mNames.mapId,
      presence: mNames.presence,
      move: mNames.move,
      fx: mNames.fx,
      combat: mNames.combat,
      chat: rNames.chat,
      state: rNames.state
    };
  }

  function getActiveChannelTopics() {
    const topics = [];
    for (const ch of Object.values(roomChannels)) {
      if (ch) topics.push(String(ch.topic || ch.subTopic || ''));
    }
    for (const ch of Object.values(mapChannels)) {
      if (ch) topics.push(String(ch.topic || ch.subTopic || ''));
    }
    return topics.filter(Boolean);
  }

  function isPayloadForMap(data, expectedMapId) {
    if (!data || typeof data !== 'object') return false;
    const rawMap = data.map ?? data.mapId ?? data.zone ?? null;
    if (rawMap === null || rawMap === undefined || rawMap === '') return true;
    return normalizeMapChannelId(rawMap) === expectedMapId;
  }

  function abortPendingMapSubscribe(reasonCode = 'SUPERSEDED') {
    if (typeof pendingMapSubscribeAbort === 'function') {
      const abortFn = pendingMapSubscribeAbort;
      pendingMapSubscribeAbort = null;
      abortFn(reasonCode);
    }
  }

  async function removeSingleChannel(clientRef, ch) {
    if (!ch) return;
    liveMapChannelSet.delete(ch);
    try {
      if (clientRef && typeof clientRef.removeChannel === 'function') {
        await clientRef.removeChannel(ch);
        return;
      }
    } catch (_) {}
    try {
      if (typeof ch.unsubscribe === 'function') {
        await ch.unsubscribe();
      }
    } catch (_) {}
  }

  function detachCurrentMapChannelBatch() {
    const batch = { ...mapChannels };
    mapChannels = {};
    for (const ch of liveMapChannelSet) {
      if (!Object.values(batch).includes(ch)) {
        batch[`orphan_${Math.random().toString(36).slice(2, 7)}`] = ch;
      }
    }
    liveMapChannelSet.clear();
    return batch;
  }

  async function teardownMapChannelBatch(
    clientRef,
    batch,
    { sendLeave = false, leavingId = '', leavingMapId = '' } = {}
  ) {
    if (!batch || Object.keys(batch).length === 0) return;

    if (sendLeave && leavingId) {
      const leaveChannel = batch.combat || batch.fx;
      if (leaveChannel && typeof leaveChannel.send === 'function') {
        try {
          await leaveChannel.send({
            type: 'broadcast',
            event: 'combat',
            payload: {
              type: 'player_leave',
              character_id: leavingId,
              map: leavingMapId || undefined,
              reason: 'map_handoff',
              ts: Date.now()
            }
          });
        } catch (_) {}
      }
      if (batch.presence && typeof batch.presence.untrack === 'function') {
        try {
          await batch.presence.untrack();
        } catch (_) {}
      }
    }

    const removals = Object.values(batch)
      .filter(Boolean)
      .map((ch) => removeSingleChannel(clientRef, ch));
    await Promise.allSettled(removals);
  }

  async function teardownAllChannels() {
    abortPendingMapSubscribe('DISCONNECTED');
    const prevSupa = supabase;
    roomChannels = {};
    mapChannels = {};
    liveMapChannelSet.clear();
    roomConnected = false;
    mapConnected = false;
    connected = false;
    supabase = null;
    if (prevSupa) {
      try {
        await prevSupa.removeAllChannels();
      } catch (_) {}
    }
  }

  const MAX_AUTO_RECONNECT_ATTEMPTS = 12;

  function scheduleReconnect() {
    if (
      intentionalDisconnect ||
      reconnectTimer ||
      !currentRoomCode ||
      !currentCharacterId ||
      !currentMapId
    ) {
      return;
    }
    if (reconnectAttempts >= MAX_AUTO_RECONNECT_ATTEMPTS) {
      handoffState = 'DISCONNECTED';
      emit('status', {
        connected: false,
        reconnecting: false,
        attempt: reconnectAttempts,
        limitReached: true,
        roomCode: currentRoomCode,
        mapId: currentMapId,
        handoffState
      });
      return;
    }
    const attempt = reconnectAttempts;
    reconnectAttempts += 1;
    isReconnectCycle = true;
    handoffState = 'RECONNECTING';
    const baseDelayMs = calcReconnectDelayMs(attempt, cfg);
    const delayMs = attempt >= 5 ? Math.max(baseDelayMs, 45000) : baseDelayMs;

    emit('status', {
      connected: false,
      reconnecting: true,
      attempt: reconnectAttempts,
      delayMs,
      roomCode: currentRoomCode,
      mapId: currentMapId,
      handoffState
    });

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (intentionalDisconnect) return;
      openSessionInternal().catch(() => {
        scheduleReconnect();
      });
    }, delayMs);

    if (reconnectTimer && typeof reconnectTimer.unref === 'function') {
      reconnectTimer.unref();
    }
  }

  function openRoomChannelsInternal(clientRef, reqRoomGen) {
    const rNames = getGlobalRoomChannelNames(currentRoomCode);
    currentRoomChannelNames = rNames;

    const chatCh = clientRef.channel(rNames.chat, {
      config: { broadcast: { self: false, ack: false } }
    });
    const stateCh = clientRef.channel(rNames.state, {
      config: { broadcast: { self: false, ack: false } }
    });

    roomChannels = {
      chat: chatCh,
      state: stateCh
    };

    chatCh.on('broadcast', { event: 'chat' }, (env) => {
      if (intentionalDisconnect || reqRoomGen !== connGeneration) return;
      recordRx(Date.now());
      emit('chat', unwrapBroadcast(env));
    });

    stateCh.on('broadcast', { event: 'state' }, (env) => {
      if (intentionalDisconnect || reqRoomGen !== connGeneration) return;
      recordRx(Date.now());
      const data = unwrapBroadcast(env);
      if (data && MAP_LOCAL_STATE_TYPES.has(data.type) && !isPayloadForMap(data, currentMapId)) {
        return;
      }
      emit('state', data);
    });

    const entries = Object.entries(roomChannels);

    return new Promise((resolve) => {
      const subscribedKeys = new Set();
      let settled = false;

      const timeoutId = setTimeout(() => {
        if (settled || reqRoomGen !== connGeneration) return;
        settled = true;
        roomConnected = false;
        connected = false;
        scheduleReconnect();
        resolve({
          ok: false,
          code: 'SUBSCRIBE_TIMEOUT',
          roomCode: currentRoomCode,
          mapId: currentMapId
        });
      }, subscribeTimeoutMs);

      if (timeoutId && typeof timeoutId.unref === 'function') {
        timeoutId.unref();
      }

      for (const [key, ch] of entries) {
        ch.subscribe((status, err) => {
          if (intentionalDisconnect || reqRoomGen !== connGeneration) return;

          if (status === 'SUBSCRIBED') {
            subscribedKeys.add(key);
            if (subscribedKeys.size === entries.length && !settled) {
              settled = true;
              clearTimeout(timeoutId);
              roomConnected = true;
              connected = roomConnected && mapConnected;
              if (connected) {
                finalizeActiveConnection();
              }
              resolve({ ok: true, roomCode: currentRoomCode });
            }
            return;
          }

          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            roomConnected = false;
            connected = false;
            if (!settled) {
              settled = true;
              clearTimeout(timeoutId);
              scheduleReconnect();
              resolve({
                ok: false,
                code: status,
                error: err?.message || status,
                roomCode: currentRoomCode
              });
            } else {
              scheduleReconnect();
            }
          }
        });
      }
    });
  }

  function finalizeActiveConnection() {
    const recovered = hasConnectedOnce && isReconnectCycle;
    connected = true;
    handoffState = 'ACTIVE';
    hasConnectedOnce = true;
    isReconnectCycle = false;
    reconnectAttempts = 0;

    const combined = getCombinedChannelNames();
    emit('status', {
      connected: true,
      roomCode: currentRoomCode,
      mapId: currentMapId,
      handoffState,
      channels: combined
    });
    if (recovered) {
      emit('reconnect', {
        roomCode: currentRoomCode,
        mapId: currentMapId,
        channels: combined
      });
    }
  }

  function handleIncomingMapEnterSnapshot(data, targetMapId, reqRoomGen, reqMapGen) {
    if (!data || typeof data !== 'object') return;
    const peerId = String(data.id ?? data.character_id ?? '').trim();
    if (!peerId || peerId === currentCharacterId) return;
    if (!isPayloadForMap(data, targetMapId)) return;

    if (Number.isFinite(Number(data.x)) && Number.isFinite(Number(data.y))) {
      emit('move', {
        id: peerId,
        character_id: peerId,
        name: data.name || '영웅',
        classId: data.classId || data.class_id || 'knight',
        polyId: data.polyId ?? null,
        level: Number(data.level || 1),
        map: targetMapId,
        x: Number(data.x),
        y: Number(data.y),
        dir: data.dir ?? 1,
        anim: String(data.anim || 'idle'),
        ts: Number(data.ts || Date.now())
      });
    }

    if (
      data.requestReply === true &&
      mapConnected &&
      mapChannels.combat &&
      currentProfile &&
      reqRoomGen === connGeneration &&
      reqMapGen === mapGeneration &&
      currentMapId === targetMapId
    ) {
      const now = Date.now();
      const prevReplyAt = lastSnapshotReplyByPeer.get(peerId) || 0;
      if (now - prevReplyAt >= 500) {
        lastSnapshotReplyByPeer.set(peerId, now);
        while (lastSnapshotReplyByPeer.size > 64) {
          const firstKey = lastSnapshotReplyByPeer.keys().next().value;
          if (firstKey === undefined) break;
          lastSnapshotReplyByPeer.delete(firstKey);
        }
        mapChannels.combat
          .send({
            type: 'broadcast',
            event: 'combat',
            payload: {
              type: 'map_enter_snapshot',
              id: currentCharacterId,
              character_id: currentCharacterId,
              ...currentProfile,
              map: targetMapId,
              requestReply: false,
              ts: now
            }
          })
          .catch(() => {});
        recordTx(now);
      }
    }
  }

  function openMapChannelsInternal(clientRef, targetMapId, prevMapId, reqRoomGen, reqMapGen) {
    const mNames = getMapChannelNames(currentRoomCode, targetMapId);
    currentMapChannelNames = mNames;
    handoffState = 'JOINING_MAP';

    const isCurrentMapGen = () =>
      !intentionalDisconnect &&
      clientRef === supabase &&
      reqRoomGen === connGeneration &&
      reqMapGen === mapGeneration &&
      currentMapId === targetMapId;

    const presenceCh = clientRef.channel(mNames.presence, {
      config: {
        broadcast: { self: false, ack: false },
        presence: { key: String(currentCharacterId) }
      }
    });
    const moveCh = clientRef.channel(mNames.move, {
      config: { broadcast: { self: false, ack: false } }
    });
    const fxCh = clientRef.channel(mNames.fx, {
      config: { broadcast: { self: false, ack: false } }
    });
    const combatCh = clientRef.channel(mNames.combat, {
      config: { broadcast: { self: false, ack: false } }
    });

    mapChannels = {
      presence: presenceCh,
      move: moveCh,
      fx: fxCh,
      combat: combatCh
    };
    liveMapChannelSet.add(presenceCh);
    liveMapChannelSet.add(moveCh);
    liveMapChannelSet.add(fxCh);
    liveMapChannelSet.add(combatCh);

    presenceCh
      .on('presence', { event: 'sync' }, () => {
        if (!isCurrentMapGen()) return;
        syncDensityFromPresenceState();
        emit('presence_sync', getPresenceState());
      })
      .on('presence', { event: 'join' }, (ev) => {
        if (!isCurrentMapGen()) return;
        syncDensityFromPresenceState();
        emit('presence_join', ev);
      })
      .on('presence', { event: 'leave' }, (ev) => {
        if (!isCurrentMapGen()) return;
        syncDensityFromPresenceState();
        emit('presence_leave', ev);
      });

    moveCh.on('broadcast', { event: 'move' }, (env) => {
      if (!isCurrentMapGen()) return;
      const data = unwrapBroadcast(env);
      if (!isPayloadForMap(data, targetMapId)) return;
      const now = Date.now();
      recordRx(now);
      if (data && typeof data.ts === 'number') {
        const diff = now - data.ts;
        if (diff >= 0 && diff <= 5000) {
          recordLatency(diff);
        }
      }
      emit('move', { ...data, map: targetMapId });
    });

    fxCh.on('broadcast', { event: 'fx' }, (env) => {
      if (!isCurrentMapGen()) return;
      const data = unwrapBroadcast(env);
      if (!isPayloadForMap(data, targetMapId)) return;
      recordRx(Date.now());
      emit('fx', { ...data, map: targetMapId });
    });

    combatCh.on('broadcast', { event: 'combat' }, (env) => {
      if (!isCurrentMapGen()) return;
      const data = unwrapBroadcast(env);
      if (!isPayloadForMap(data, targetMapId)) return;
      recordRx(Date.now());

      if (data?.type === 'map_enter_snapshot') {
        handleIncomingMapEnterSnapshot(data, targetMapId, reqRoomGen, reqMapGen);
        return;
      }

      emit('combat', { ...data, map: targetMapId });
      if (
        data &&
        (MAP_LOCAL_STATE_TYPES.has(data.type) ||
          (data.type === 'social_sync' && data.domain === 'party_exp'))
      ) {
        emit('state', { ...data, map: targetMapId });
      }
    });

    const entries = Object.entries(mapChannels);

    return new Promise((resolve) => {
      const subscribedKeys = new Set();
      let settled = false;

      const timeoutId = setTimeout(() => {
        if (settled || !isCurrentMapGen()) return;
        settled = true;
        pendingMapSubscribeAbort = null;
        mapConnected = false;
        connected = false;
        scheduleReconnect();
        resolve({
          ok: false,
          code: 'SUBSCRIBE_TIMEOUT',
          roomCode: currentRoomCode,
          mapId: targetMapId,
          generation: reqMapGen
        });
      }, subscribeTimeoutMs);

      if (timeoutId && typeof timeoutId.unref === 'function') {
        timeoutId.unref();
      }

      pendingMapSubscribeAbort = (abortCode = 'SUPERSEDED') => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        resolve({
          ok: false,
          code: abortCode,
          roomCode: currentRoomCode,
          mapId: targetMapId,
          generation: reqMapGen
        });
      };

      for (const [key, ch] of entries) {
        ch.subscribe((status, err) => {
          if (!isCurrentMapGen()) return;

          if (status === 'SUBSCRIBED') {
            subscribedKeys.add(key);

            if (subscribedKeys.size === entries.length && !settled) {
              settled = true;
              pendingMapSubscribeAbort = null;
              clearTimeout(timeoutId);
              mapConnected = true;
              connected = roomConnected && mapConnected;
              moveThrottle.reset();

              const now = Date.now();
              const snapshotProfile = {
                character_id: String(currentCharacterId),
                ...(currentProfile || {}),
                map: targetMapId,
                ts: now
              };

              Promise.resolve(presenceCh.track(snapshotProfile)).catch(() => {});

              if (!skipMapEnterSnapshot && currentProfile && typeof combatCh.send === 'function') {
                combatCh
                  .send({
                    type: 'broadcast',
                    event: 'combat',
                    payload: {
                      type: 'map_enter_snapshot',
                      id: String(currentCharacterId),
                      ...snapshotProfile,
                      requestReply: true
                    }
                  })
                  .catch(() => {});
                recordTx(now);
              }

              if (roomConnected) {
                finalizeActiveConnection();
              } else {
                handoffState = 'JOINING_MAP';
              }

              const presenceSnapshot = getPresenceState();
              emit('presence_sync', presenceSnapshot);
              emit('map_joined', {
                roomCode: currentRoomCode,
                mapId: targetMapId,
                fromMapId: prevMapId || null,
                generation: reqMapGen,
                channels: getCombinedChannelNames(),
                presenceState: presenceSnapshot
              });

              resolve({
                ok: true,
                roomCode: currentRoomCode,
                mapId: targetMapId,
                fromMapId: prevMapId || null,
                generation: reqMapGen,
                channels: getCombinedChannelNames()
              });
            }
            return;
          }

          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            mapConnected = false;
            connected = false;
            if (!settled) {
              settled = true;
              pendingMapSubscribeAbort = null;
              clearTimeout(timeoutId);
              scheduleReconnect();
              resolve({
                ok: false,
                code: status,
                error: err?.message || status,
                roomCode: currentRoomCode,
                mapId: targetMapId,
                generation: reqMapGen
              });
            } else {
              scheduleReconnect();
            }
          }
        });
      }
    });
  }

  function performMapHandoff(
    nextMapId,
    nextProfile = null,
    { isInitial = false, reqRoomGen = connGeneration } = {}
  ) {
    const targetMapId = normalizeMapChannelId(
      nextMapId ?? nextProfile?.map ?? nextProfile?.mapId ?? currentMapId ?? DEFAULT_MAP_ID
    );

    if (nextProfile && typeof nextProfile === 'object' && Object.keys(nextProfile).length > 0) {
      currentProfile = {
        ...(currentProfile || {}),
        ...nextProfile,
        map: targetMapId
      };
    } else if (currentProfile) {
      currentProfile = {
        ...currentProfile,
        map: targetMapId
      };
    }

    if (!currentRoomCode || !currentCharacterId || !supabase || intentionalDisconnect) {
      return Promise.resolve({
        ok: false,
        code: 'NOT_CONNECTED',
        mapId: targetMapId
      });
    }

    if (
      !isInitial &&
      targetMapId === currentMapId &&
      mapConnected &&
      handoffState === 'ACTIVE' &&
      mapChannels.presence &&
      mapChannels.move
    ) {
      moveThrottle.reset();
      trackPresence({ ...(currentProfile || {}), map: targetMapId }).catch(() => {});
      return Promise.resolve({
        ok: true,
        sameMap: true,
        roomCode: currentRoomCode,
        mapId: currentMapId,
        generation: mapGeneration,
        channels: getCombinedChannelNames()
      });
    }

    const prevMapId = isInitial ? '' : currentMapId;
    const wasMapConnected = mapConnected;
    const clientRef = supabase;
    const leavingCharId = currentCharacterId;
    const reqMapGen = ++mapGeneration;

    abortPendingMapSubscribe('SUPERSEDED');

    currentMapId = targetMapId;
    mapConnected = false;
    connected = false;
    handoffState = isInitial ? 'CONNECTING' : 'LEAVING_MAP';
    moveThrottle.reset();

    if (!isInitial) {
      emit('map_leaving', {
        roomCode: currentRoomCode,
        fromMapId: prevMapId || null,
        toMapId: targetMapId,
        generation: reqMapGen
      });
    }

    const outgoingBatch = detachCurrentMapChannelBatch();
    mapTeardownChain = mapTeardownChain
      .catch(() => {})
      .then(() =>
        teardownMapChannelBatch(clientRef, outgoingBatch, {
          sendLeave: Boolean(!isInitial && wasMapConnected && prevMapId),
          leavingId: leavingCharId,
          leavingMapId: prevMapId
        })
      );

    const handoffPromise = mapTeardownChain.then(() => {
      if (
        intentionalDisconnect ||
        !supabase ||
        clientRef !== supabase ||
        reqRoomGen !== connGeneration ||
        reqMapGen !== mapGeneration ||
        currentMapId !== targetMapId
      ) {
        return {
          ok: false,
          code: 'SUPERSEDED',
          roomCode: currentRoomCode,
          mapId: targetMapId,
          generation: reqMapGen
        };
      }
      return openMapChannelsInternal(clientRef, targetMapId, prevMapId, reqRoomGen, reqMapGen);
    });

    activeMapHandoffPromise = handoffPromise;
    return handoffPromise;
  }

  async function openSessionInternal() {
    const reqRoomGen = ++connGeneration;
    await teardownAllChannels();
    moveThrottle.reset();
    handoffState = 'CONNECTING';

    if (intentionalDisconnect || reqRoomGen !== connGeneration) {
      return { ok: false, code: 'DISCONNECTED', roomCode: currentRoomCode };
    }

    supabase = clientFactory(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false
      },
      realtime: {
        params: {
          eventsPerSecond: 20
        }
      }
    });

    const clientRef = supabase;
    const initialMap = normalizeMapChannelId(
      currentMapId || currentProfile?.map || currentProfile?.mapId || DEFAULT_MAP_ID
    );
    currentMapId = initialMap;

    const roomPromise = openRoomChannelsInternal(clientRef, reqRoomGen);
    performMapHandoff(initialMap, currentProfile, {
      isInitial: true,
      reqRoomGen
    });

    const roomRes = await roomPromise;
    if (!roomRes.ok) {
      return roomRes;
    }

    let mapRes = await activeMapHandoffPromise;
    while (
      mapRes?.code === 'SUPERSEDED' &&
      !intentionalDisconnect &&
      reqRoomGen === connGeneration
    ) {
      const pending = activeMapHandoffPromise;
      mapRes = await pending;
      if (pending === activeMapHandoffPromise) break;
    }

    if (!mapRes?.ok) {
      return mapRes;
    }

    return {
      ok: true,
      roomCode: currentRoomCode,
      mapId: currentMapId,
      generation: mapGeneration,
      channels: getCombinedChannelNames()
    };
  }

  async function connectRoom({
    roomCode,
    mapId,
    characterId,
    profile = {},
    skipMapEnterSnapshot: skipSnap = false
  } = {}) {
    if (!characterId) {
      return { ok: false, code: 'INVALID_CHARACTER_ID' };
    }

    if (connected || supabase) {
      await disconnectRoom();
    }

    intentionalDisconnect = false;
    clearReconnectTimer();
    reconnectAttempts = 0;
    isReconnectCycle = false;
    skipMapEnterSnapshot = Boolean(skipSnap);

    currentRoomCode = sanitizeRoomCode(roomCode);
    currentCharacterId = String(characterId);
    const initialMapId = normalizeMapChannelId(
      mapId ?? profile?.map ?? profile?.mapId ?? DEFAULT_MAP_ID
    );
    currentMapId = initialMapId;
    currentProfile =
      profile && Object.keys(profile).length > 0
        ? { ...profile, map: initialMapId }
        : { map: initialMapId };

    return openSessionInternal();
  }

  function switchMap(nextMapId, nextProfile = {}) {
    return performMapHandoff(nextMapId, nextProfile, {
      isInitial: false,
      reqRoomGen: connGeneration
    });
  }

  function sendMove(sample, nowMs = Date.now(), opts = null) {
    if (!sample) return false;
    const sampleMap = normalizeMapChannelId(
      sample.map ?? sample.mapId ?? currentMapId ?? DEFAULT_MAP_ID
    );

    if (sampleMap === currentMapId && currentProfile) {
      if (Number.isFinite(Number(sample.x))) currentProfile.x = Number(sample.x);
      if (Number.isFinite(Number(sample.y))) currentProfile.y = Number(sample.y);
      if (sample.dir !== undefined) currentProfile.dir = sample.dir;
      if (sample.anim || sample.pose) currentProfile.anim = String(sample.anim ?? sample.pose);
      if (sample.level) currentProfile.level = Number(sample.level);
      if (sample.polyId !== undefined) currentProfile.polyId = sample.polyId;
      if (sample.align) currentProfile.align = String(sample.align);
      currentProfile.map = currentMapId;
    }

    if (
      !connected ||
      !mapConnected ||
      handoffState !== 'ACTIVE' ||
      !mapChannels.move ||
      sampleMap !== currentMapId
    ) {
      return false;
    }

    const decision = moveThrottle.evaluateSend({ ...sample, map: currentMapId }, nowMs, opts);
    if (!decision.send) {
      if (decision.reason === 'idle_suppressed') {
        suppressedIdleCount += 1;
      }
      return false;
    }

    if (decision.priority) {
      priorityFlushCount += 1;
    }

    const isSnapMove = Boolean(sample.snap === true || decision.reason === 'leap');
    const payload = {
      id: currentCharacterId,
      name: sample.name || currentProfile?.name || '',
      classId: sample.classId || currentProfile?.classId || 'knight',
      polyId: sample.polyId ?? currentProfile?.polyId ?? null,
      ...(sample.align || currentProfile?.align
        ? { align: String(sample.align || currentProfile?.align) }
        : {}),
      level: Number(sample.level || currentProfile?.level || 1),
      map: currentMapId,
      x: Number(sample.x),
      y: Number(sample.y),
      dir: sample.dir ?? 1,
      anim: String(sample.anim ?? sample.pose ?? 'idle'),
      priority: Boolean(decision.priority),
      reason: decision.reason || 'move',
      ...(isSnapMove ? { snap: true } : {}),
      sendIntervalMs: moveThrottle.getIntervalMs(),
      ts: Number(nowMs)
    };

    mapChannels.move
      .send({
        type: 'broadcast',
        event: 'move',
        payload
      })
      .catch(() => {});

    moveThrottle.markSent({ ...sample, map: currentMapId }, nowMs);
    recordTx(nowMs);
    return true;
  }

  function flushPriorityEvent(reason = 'priority', sample = null, nowMs = Date.now()) {
    const merged = {
      ...(currentProfile || {}),
      ...(sample && typeof sample === 'object' ? sample : {}),
      map: currentMapId || sample?.map || currentProfile?.map || DEFAULT_MAP_ID
    };
    if (!Number.isFinite(Number(merged.x)) || !Number.isFinite(Number(merged.y))) {
      return false;
    }
    return sendMove(merged, nowMs, { priority: true, reason: String(reason || 'priority') });
  }

  function sendFx(payload) {
    if (!connected || !mapConnected || handoffState !== 'ACTIVE' || !mapChannels.fx || !payload) {
      return false;
    }
    const fxMap = normalizeMapChannelId(payload.map ?? payload.mapId ?? currentMapId);
    if (fxMap !== currentMapId) return false;

    mapChannels.fx
      .send({
        type: 'broadcast',
        event: 'fx',
        payload: { ...payload, map: currentMapId, ts: payload.ts ?? Date.now() }
      })
      .catch(() => {});
    recordTx(Date.now());
    return true;
  }

  function sendCombat(payload) {
    if (
      !connected ||
      !mapConnected ||
      handoffState !== 'ACTIVE' ||
      !mapChannels.combat ||
      !payload
    ) {
      return false;
    }
    const combatMap = normalizeMapChannelId(
      payload.map ?? payload.mapId ?? payload.zone ?? currentMapId
    );
    if (combatMap !== currentMapId) return false;

    mapChannels.combat
      .send({
        type: 'broadcast',
        event: 'combat',
        payload: { ...payload, map: currentMapId, ts: payload.ts ?? Date.now() }
      })
      .catch(() => {});
    recordTx(Date.now());
    return true;
  }

  function sendChat(payload) {
    if (!roomConnected || !roomChannels.chat || !payload) return false;
    roomChannels.chat
      .send({
        type: 'broadcast',
        event: 'chat',
        payload: { ...payload, ts: payload.ts ?? Date.now() }
      })
      .catch(() => {});
    recordTx(Date.now());
    return true;
  }

  function sendState(payload) {
    if (!payload) return false;
    if (
      MAP_LOCAL_STATE_TYPES.has(payload.type) ||
      (payload.type === 'social_sync' && payload.domain === 'party_exp' && payload.map)
    ) {
      return sendCombat(payload);
    }
    if (!roomConnected || !roomChannels.state) return false;
    roomChannels.state
      .send({
        type: 'broadcast',
        event: 'state',
        payload: { ...payload, ts: payload.ts ?? Date.now() }
      })
      .catch(() => {});
    recordTx(Date.now());
    return true;
  }

  async function trackPresence(meta = {}) {
    const metaMap =
      meta?.map || meta?.mapId
        ? normalizeMapChannelId(meta.map ?? meta.mapId)
        : currentMapId || DEFAULT_MAP_ID;
    if (currentMapId && metaMap !== currentMapId) {
      return false;
    }
    currentProfile = {
      ...(currentProfile || {}),
      ...meta,
      map: currentMapId || metaMap
    };
    if (
      !connected ||
      !mapConnected ||
      handoffState !== 'ACTIVE' ||
      !mapChannels.presence ||
      !currentCharacterId
    ) {
      return false;
    }
    try {
      await mapChannels.presence.track({
        character_id: currentCharacterId,
        ...currentProfile,
        map: currentMapId,
        ts: meta.ts ?? Date.now()
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  async function untrackPresence() {
    if (!mapChannels.presence) return false;
    try {
      await mapChannels.presence.untrack();
      return true;
    } catch (_) {
      return false;
    }
  }

  function getPresenceState() {
    if (!mapConnected || !mapChannels.presence) return {};
    try {
      return mapChannels.presence.presenceState() || {};
    } catch (_) {
      return {};
    }
  }

  function getMetrics(nowMs = Date.now()) {
    pruneRateWindow(nowMs);
    const sorted = [...latencySamples].sort((a, b) => a - b);
    return {
      connected,
      roomConnected,
      mapConnected,
      handoffState,
      roomCode: currentRoomCode,
      mapId: currentMapId,
      mapGeneration,
      densityCount: activeDensityCount,
      throttleTier: activeThrottleProfile.id,
      moveIntervalMs: moveThrottle.getIntervalMs(),
      interpDelayMs: activeThrottleProfile.interpDelayMs,
      priorityFlushCount,
      suppressedIdleCount,
      reconnectAttempts,
      txPerSec: txTimestamps.length,
      rxPerSec: rxTimestamps.length,
      totalPerSec: txTimestamps.length + rxTimestamps.length,
      p50Ms: percentile(sorted, 50),
      p95Ms: percentile(sorted, 95),
      lastLatencyMs,
      sampleCount: sorted.length
    };
  }

  async function disconnectRoom() {
    intentionalDisconnect = true;
    connGeneration += 1;
    mapGeneration += 1;
    clearReconnectTimer();
    abortPendingMapSubscribe('DISCONNECTED');

    const wasMapLive = mapConnected;
    const leavingId = currentCharacterId;
    const leavingMap = currentMapId;
    const combatCh = mapChannels.combat;
    const presenceCh = mapChannels.presence;

    roomConnected = false;
    mapConnected = false;
    connected = false;
    handoffState = 'DISCONNECTED';
    isReconnectCycle = false;
    moveThrottle.reset();
    setDensity(1);
    lastSnapshotReplyByPeer.clear();

    if (wasMapLive && leavingId) {
      if (combatCh && typeof combatCh.send === 'function') {
        try {
          await combatCh.send({
            type: 'broadcast',
            event: 'combat',
            payload: {
              type: 'player_leave',
              character_id: leavingId,
              map: leavingMap || undefined,
              reason: 'disconnect',
              ts: Date.now()
            }
          });
        } catch (_) {}
      }
      if (presenceCh && typeof presenceCh.untrack === 'function') {
        try {
          await presenceCh.untrack();
        } catch (_) {}
      }
    }

    await teardownAllChannels();
    currentRoomCode = '';
    currentMapId = '';
    currentCharacterId = '';
    currentProfile = null;
    currentRoomChannelNames = null;
    currentMapChannelNames = null;

    emit('status', { connected: false, roomCode: '', mapId: '', handoffState });
  }

  return {
    on,
    connectRoom,
    switchMap,
    disconnectRoom,
    sendMove,
    flushPriorityEvent,
    setDensity,
    getThrottleState,
    sendFx,
    sendCombat,
    sendChat,
    sendState,
    trackPresence,
    untrackPresence,
    getPresenceState,
    getMetrics,
    getCurrentMapId: () => currentMapId,
    getMapGeneration: () => mapGeneration,
    getHandoffState: () => handoffState,
    getActiveChannelTopics
  };
}

export const RealtimeClient = createRealtimeClient();
