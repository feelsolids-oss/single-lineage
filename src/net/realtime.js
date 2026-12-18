/* ==========================================================================
   realtime.js - 발트라 연대기 Supabase Realtime 멀티플렉싱 클라이언트
   - 5채널 구성(presence / move / fx / chat / state), 6Hz·2px 이동 쓰로틀 송신
   - 지수 백오프 재연결(1s -> 2s -> 4s -> 8s -> 16s 상한), 오프라인 패킷 큐 없음
   - 최근 1초 tx/rx 패킷율 및 이동 지연(p50 / p95) 실시간 계측
   ========================================================================== */

import { createClient } from '@supabase/supabase-js';
import {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  NET_CONFIG,
  sanitizeRoomCode,
  getRoomChannelNames,
  createMoveThrottle
} from './netConfig.js';

const SUPPORTED_EVENTS = new Set([
  'move',
  'fx',
  'chat',
  'state',
  'presence_sync',
  'presence_join',
  'presence_leave',
  'status',
  'reconnect'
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

  const listeners = new Map();
  for (const ev of SUPPORTED_EVENTS) {
    listeners.set(ev, new Set());
  }

  const moveThrottle = createMoveThrottle(cfg);

  let supabase = null;
  let channels = {};
  let connected = false;
  let intentionalDisconnect = false;
  let hasConnectedOnce = false;
  let isReconnectCycle = false;
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  let connGeneration = 0;

  let currentRoomCode = '';
  let currentCharacterId = '';
  let currentProfile = null;
  let currentChannelNames = null;

  const txTimestamps = [];
  const rxTimestamps = [];
  const latencySamples = [];
  let lastLatencyMs = 0;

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

  async function teardownChannelsOnly() {
    const prevSupa = supabase;
    channels = {};
    supabase = null;
    if (prevSupa) {
      try {
        await prevSupa.removeAllChannels();
      } catch (_) {}
    }
  }

  function scheduleReconnect() {
    if (intentionalDisconnect || reconnectTimer || !currentRoomCode || !currentCharacterId) {
      return;
    }
    const attempt = reconnectAttempts;
    reconnectAttempts += 1;
    isReconnectCycle = true;
    const delayMs = calcReconnectDelayMs(attempt, cfg);

    emit('status', {
      connected: false,
      reconnecting: true,
      attempt: reconnectAttempts,
      delayMs,
      roomCode: currentRoomCode
    });

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (intentionalDisconnect) return;
      openChannelsInternal().catch(() => {
        scheduleReconnect();
      });
    }, delayMs);

    if (reconnectTimer && typeof reconnectTimer.unref === 'function') {
      reconnectTimer.unref();
    }
  }

  async function openChannelsInternal() {
    const gen = ++connGeneration;
    await teardownChannelsOnly();
    moveThrottle.reset();

    supabase = createClient(supabaseUrl, supabaseKey, {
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

    const names = getRoomChannelNames(currentRoomCode);
    currentChannelNames = names;

    const presenceCh = supabase.channel(names.presence, {
      config: {
        broadcast: { self: false, ack: false },
        presence: { key: String(currentCharacterId) }
      }
    });
    const moveCh = supabase.channel(names.move, {
      config: { broadcast: { self: false, ack: false } }
    });
    const fxCh = supabase.channel(names.fx, {
      config: { broadcast: { self: false, ack: false } }
    });
    const chatCh = supabase.channel(names.chat, {
      config: { broadcast: { self: false, ack: false } }
    });
    const stateCh = supabase.channel(names.state, {
      config: { broadcast: { self: false, ack: false } }
    });

    channels = {
      presence: presenceCh,
      move: moveCh,
      fx: fxCh,
      chat: chatCh,
      state: stateCh
    };

    presenceCh
      .on('presence', { event: 'sync' }, () => {
        if (gen !== connGeneration) return;
        emit('presence_sync', getPresenceState());
      })
      .on('presence', { event: 'join' }, (ev) => {
        if (gen !== connGeneration) return;
        emit('presence_join', ev);
      })
      .on('presence', { event: 'leave' }, (ev) => {
        if (gen !== connGeneration) return;
        emit('presence_leave', ev);
      });

    moveCh.on('broadcast', { event: 'move' }, (env) => {
      if (gen !== connGeneration) return;
      const now = Date.now();
      recordRx(now);
      const data = unwrapBroadcast(env);
      if (data && typeof data.ts === 'number') {
        const diff = now - data.ts;
        if (diff >= 0 && diff <= 5000) {
          recordLatency(diff);
        }
      }
      emit('move', data);
    });

    fxCh.on('broadcast', { event: 'fx' }, (env) => {
      if (gen !== connGeneration) return;
      recordRx(Date.now());
      emit('fx', unwrapBroadcast(env));
    });

    chatCh.on('broadcast', { event: 'chat' }, (env) => {
      if (gen !== connGeneration) return;
      recordRx(Date.now());
      emit('chat', unwrapBroadcast(env));
    });

    stateCh.on('broadcast', { event: 'state' }, (env) => {
      if (gen !== connGeneration) return;
      recordRx(Date.now());
      emit('state', unwrapBroadcast(env));
    });

    const entries = Object.entries(channels);

    return new Promise((resolve) => {
      const subscribedKeys = new Set();
      let settled = false;

      const timeoutId = setTimeout(() => {
        if (settled || gen !== connGeneration) return;
        settled = true;
        connected = false;
        scheduleReconnect();
        resolve({
          ok: false,
          code: 'SUBSCRIBE_TIMEOUT',
          roomCode: currentRoomCode
        });
      }, 8000);

      if (timeoutId && typeof timeoutId.unref === 'function') {
        timeoutId.unref();
      }

      for (const [key, ch] of entries) {
        ch.subscribe((status, err) => {
          if (gen !== connGeneration || intentionalDisconnect) return;

          if (status === 'SUBSCRIBED') {
            subscribedKeys.add(key);
            if (key === 'presence' && currentProfile) {
              ch.track({
                character_id: String(currentCharacterId),
                ...currentProfile,
                ts: Date.now()
              }).catch(() => {});
            }

            if (subscribedKeys.size === entries.length && !settled) {
              settled = true;
              clearTimeout(timeoutId);
              const recovered = hasConnectedOnce && isReconnectCycle;
              connected = true;
              hasConnectedOnce = true;
              isReconnectCycle = false;
              reconnectAttempts = 0;

              emit('status', {
                connected: true,
                roomCode: currentRoomCode,
                channels: names
              });
              if (recovered) {
                emit('reconnect', { roomCode: currentRoomCode, channels: names });
              }

              resolve({
                ok: true,
                roomCode: currentRoomCode,
                channels: names
              });
            }
            return;
          }

          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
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

  async function connectRoom({ roomCode, characterId, profile = {} } = {}) {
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

    currentRoomCode = sanitizeRoomCode(roomCode);
    currentCharacterId = String(characterId);
    currentProfile = profile && Object.keys(profile).length > 0 ? { ...profile } : null;

    return openChannelsInternal();
  }

  function sendMove(sample, nowMs = Date.now()) {
    if (!connected || !channels.move || !sample) return false;
    if (!moveThrottle.shouldSend(sample, nowMs)) return false;

    const payload = {
      id: currentCharacterId,
      name: sample.name || currentProfile?.name || '',
      classId: sample.classId || currentProfile?.classId || 'knight',
      polyId: sample.polyId ?? currentProfile?.polyId ?? null,
      level: Number(sample.level || currentProfile?.level || 1),
      map: String(sample.map ?? sample.mapId ?? 'whisper_isle'),
      x: Number(sample.x),
      y: Number(sample.y),
      dir: sample.dir ?? 1,
      anim: String(sample.anim ?? sample.pose ?? 'idle'),
      ts: Number(nowMs)
    };

    channels.move
      .send({
        type: 'broadcast',
        event: 'move',
        payload
      })
      .catch(() => {});

    moveThrottle.markSent(sample, nowMs);
    recordTx(nowMs);
    return true;
  }

  function sendFx(payload) {
    if (!connected || !channels.fx || !payload) return false;
    channels.fx
      .send({
        type: 'broadcast',
        event: 'fx',
        payload: { ...payload, ts: payload.ts ?? Date.now() }
      })
      .catch(() => {});
    recordTx(Date.now());
    return true;
  }

  function sendChat(payload) {
    if (!connected || !channels.chat || !payload) return false;
    channels.chat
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
    if (!connected || !channels.state || !payload) return false;
    channels.state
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
    currentProfile = { ...(currentProfile || {}), ...meta };
    if (!connected || !channels.presence || !currentCharacterId) return false;
    try {
      await channels.presence.track({
        character_id: currentCharacterId,
        ...currentProfile,
        ts: meta.ts ?? Date.now()
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  async function untrackPresence() {
    if (!channels.presence) return false;
    try {
      await channels.presence.untrack();
      return true;
    } catch (_) {
      return false;
    }
  }

  function getPresenceState() {
    if (!channels.presence) return {};
    try {
      return channels.presence.presenceState() || {};
    } catch (_) {
      return {};
    }
  }

  function getMetrics(nowMs = Date.now()) {
    pruneRateWindow(nowMs);
    const sorted = [...latencySamples].sort((a, b) => a - b);
    return {
      connected,
      roomCode: currentRoomCode,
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
    clearReconnectTimer();

    const wasConnected = connected;
    const leavingId = currentCharacterId;
    const stateCh = channels.state;
    const presenceCh = channels.presence;

    connected = false;
    isReconnectCycle = false;
    moveThrottle.reset();

    if (wasConnected && leavingId) {
      if (stateCh) {
        try {
          await stateCh.send({
            type: 'broadcast',
            event: 'state',
            payload: {
              type: 'player_leave',
              character_id: leavingId,
              ts: Date.now()
            }
          });
        } catch (_) {}
      }
      if (presenceCh) {
        try {
          await presenceCh.untrack();
        } catch (_) {}
      }
    }

    await teardownChannelsOnly();
    currentRoomCode = '';
    currentCharacterId = '';
    currentProfile = null;
    currentChannelNames = null;

    emit('status', { connected: false, roomCode: '' });
  }

  return {
    on,
    connectRoom,
    disconnectRoom,
    sendMove,
    sendFx,
    sendChat,
    sendState,
    trackPresence,
    untrackPresence,
    getPresenceState,
    getMetrics
  };
}

export const RealtimeClient = createRealtimeClient();
