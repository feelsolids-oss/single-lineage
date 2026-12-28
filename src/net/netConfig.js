/* ==========================================================================
   netConfig.js - 발트라 연대기 실시간 동기화 상수(6Hz / 2.0px) 및 채널·쓰로틀 유틸
   ========================================================================== */

export const SUPABASE_URL = 'https://jlxsngavjjsflsmuzryk.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_ngK_Vk-kiXooV5eCx5HPwQ_0Ftj6UcK';

export const AOI_RADIUS_TILES = 12;

export const ADAPTIVE_THROTTLE_TIERS = Object.freeze([
  Object.freeze({
    id: 'low',
    label: '저밀집',
    minPlayers: 1,
    maxPlayers: 6,
    moveIntervalMs: 167,
    moveHz: 6,
    interpDelayMs: 120,
    idleDecayMs: 450
  }),
  Object.freeze({
    id: 'medium',
    label: '중밀집',
    minPlayers: 7,
    maxPlayers: 12,
    moveIntervalMs: 250,
    moveHz: 4,
    interpDelayMs: 200,
    idleDecayMs: 600
  }),
  Object.freeze({
    id: 'high',
    label: '고밀집',
    minPlayers: 13,
    maxPlayers: 20,
    moveIntervalMs: 350,
    moveHz: 2.86,
    interpDelayMs: 320,
    idleDecayMs: 850
  })
]);

export const PRIORITY_BYPASS_EVENTS = Object.freeze(
  new Set([
    'attack',
    'cast',
    'skill',
    'hit',
    'death',
    'pickup',
    'item_pickup',
    'map_change',
    'map_enter',
    'leap',
    'stop_snap'
  ])
);

export function resolveAdaptiveThrottleProfile(playerCount = 1) {
  const count = Math.max(1, Math.floor(Number(playerCount) || 1));
  if (count >= 13) {
    return { ...ADAPTIVE_THROTTLE_TIERS[2], playerCount: count };
  }
  if (count >= 7) {
    return { ...ADAPTIVE_THROTTLE_TIERS[1], playerCount: count };
  }
  return { ...ADAPTIVE_THROTTLE_TIERS[0], playerCount: count };
}

export const OPEN_FIELD_THROTTLE_TIERS = Object.freeze([
  Object.freeze({
    id: 'low',
    label: '저밀집',
    minPlayers: 1,
    maxPlayers: 6,
    hostDeltaIntervalMs: 250,
    hitBatchIntervalMs: 280,
    leadingEdgeHits: true,
    interpDurationSec: 0.26,
    keyframeEveryN: 15,
    idleHeartbeatIntervalMs: 750,
    hostTimeoutMs: 1800
  }),
  Object.freeze({
    id: 'medium',
    label: '중밀집',
    minPlayers: 7,
    maxPlayers: 14,
    hostDeltaIntervalMs: 450,
    hitBatchIntervalMs: 500,
    leadingEdgeHits: false,
    interpDurationSec: 0.46,
    keyframeEveryN: 12,
    idleHeartbeatIntervalMs: 850,
    hostTimeoutMs: 1800
  }),
  Object.freeze({
    id: 'high',
    label: '고밀집',
    minPlayers: 15,
    maxPlayers: 20,
    hostDeltaIntervalMs: 750,
    hitBatchIntervalMs: 800,
    leadingEdgeHits: false,
    interpDurationSec: 0.76,
    keyframeEveryN: 10,
    idleHeartbeatIntervalMs: 900,
    hostTimeoutMs: 2000
  })
]);

export function resolveOpenFieldThrottleProfile(playerCount = 1) {
  const count = Math.max(1, Math.floor(Number(playerCount) || 1));
  if (count >= 15) {
    return { ...OPEN_FIELD_THROTTLE_TIERS[2], playerCount: count };
  }
  if (count >= 7) {
    return { ...OPEN_FIELD_THROTTLE_TIERS[1], playerCount: count };
  }
  return { ...OPEN_FIELD_THROTTLE_TIERS[0], playerCount: count };
}

export function isPriorityBypassEvent(reason) {
  return typeof reason === 'string' && PRIORITY_BYPASS_EVENTS.has(reason.trim().toLowerCase());
}

export const NET_CONFIG = Object.freeze({
  MOVE_HZ: 6,
  MOVE_INTERVAL_MS: 167,
  MIN_MOVE_PX: 2.0,
  TILE_W: 84,
  TILE_H: 42,
  INTERP_DELAY_MS: 120,
  MAX_EXTRAPOLATE_MS: 200,
  SNAP_DISTANCE_TILES: 6.0,
  AOI_RADIUS_TILES,
  PRESENCE_STALE_MS: 30000,
  RECONNECT_BASE_MS: 1000,
  RECONNECT_MAX_MS: 16000,
  SESSION_RESTORE_TIMEOUT_MS: 2800,
  CHAT_HISTORY_LIMIT: 50,
  CHAT_MAX_LEN: 120
});

export const DEFAULT_MAP_ID = 'whisper_isle';

export function sanitizeRoomCode(rawCode) {
  const cleaned = String(rawCode ?? '')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 12);
  return cleaned.length >= 2 ? cleaned : '1234';
}

export function normalizeMapChannelId(rawMapId) {
  const raw = String(rawMapId ?? '').trim().toLowerCase();
  if (raw === 'village') return 'whisper_isle';
  if (raw === 'forest') return 'ash_forest';
  const cleaned = raw.replace(/[^a-z0-9_]/g, '').slice(0, 32);
  return cleaned.length > 0 ? cleaned : DEFAULT_MAP_ID;
}

export function getRoomChannelNames(roomCode) {
  const code = sanitizeRoomCode(roomCode);
  return {
    roomCode: code,
    presence: `room:${code}:presence`,
    move: `room:${code}:move`,
    fx: `room:${code}:fx`,
    chat: `room:${code}:chat`,
    state: `room:${code}:state`
  };
}

export function getGlobalRoomChannelNames(roomCode) {
  const code = sanitizeRoomCode(roomCode);
  return {
    roomCode: code,
    chat: `room:${code}:chat`,
    state: `room:${code}:state`
  };
}

export function getMapChannelNames(roomCode, mapId = DEFAULT_MAP_ID) {
  const code = sanitizeRoomCode(roomCode);
  const cleanMapId = normalizeMapChannelId(mapId);
  const topicPrefix = `room:${code}:map:${cleanMapId}`;
  return {
    roomCode: code,
    mapId: cleanMapId,
    topicPrefix,
    presence: `${topicPrefix}:presence`,
    move: `${topicPrefix}:move`,
    fx: `${topicPrefix}:fx`,
    combat: `${topicPrefix}:combat`
  };
}

export function calcTileDistance(ax, ay, bx, by) {
  const x1 = Number(ax);
  const y1 = Number(ay);
  const x2 = Number(bx);
  const y2 = Number(by);
  if (
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return Infinity;
  }
  return Math.hypot(x2 - x1, y2 - y1);
}

export function isWithinAoiRadius(origin, target, radiusTiles = AOI_RADIUS_TILES) {
  if (!origin || !target) return false;
  const ox = Number(origin.x ?? origin.wx);
  const oy = Number(origin.y ?? origin.wy);
  const tx = Number(target.x ?? target.wx);
  const ty = Number(target.y ?? target.wy);
  const limit = Number(radiusTiles);
  if (
    !Number.isFinite(ox) ||
    !Number.isFinite(oy) ||
    !Number.isFinite(tx) ||
    !Number.isFinite(ty) ||
    !Number.isFinite(limit) ||
    limit < 0
  ) {
    return false;
  }
  const dx = tx - ox;
  const dy = ty - oy;
  return dx * dx + dy * dy <= limit * limit + 1e-9;
}

export function calcIsoMovePx(dWx, dWy) {
  const dIx = (Number(dWx) - Number(dWy)) * (NET_CONFIG.TILE_W * 0.5);
  const dIy = (Number(dWx) + Number(dWy)) * (NET_CONFIG.TILE_H * 0.5);
  return Math.hypot(dIx, dIy);
}

function normalizeSample(sample) {
  return {
    map: String(sample?.map ?? sample?.mapId ?? ''),
    x: Number(sample?.x ?? 0),
    y: Number(sample?.y ?? 0),
    dir: sample?.dir ?? 1,
    anim: String(sample?.anim ?? sample?.pose ?? 'idle')
  };
}

export function createMoveThrottle(config = NET_CONFIG) {
  const hasExplicitInterval =
    config !== NET_CONFIG && Number.isFinite(Number(config?.MOVE_INTERVAL_MS));
  const minMovePx = Number(config?.MIN_MOVE_PX ?? NET_CONFIG.MIN_MOVE_PX);

  let currentProfile = resolveAdaptiveThrottleProfile(config?.initialPlayerCount ?? 1);
  let intervalMs = hasExplicitInterval
    ? Math.max(16, Number(config.MOVE_INTERVAL_MS))
    : currentProfile.moveIntervalMs;

  let anchor = null;
  let lastSent = null;
  let lastSentAt = -Infinity;
  let lastObserved = null;
  let pendingStop = false;

  function setDensity(playerCount = 1) {
    currentProfile = resolveAdaptiveThrottleProfile(playerCount);
    intervalMs = currentProfile.moveIntervalMs;
    return currentProfile;
  }

  function getProfile() {
    return { ...currentProfile, moveIntervalMs: intervalMs };
  }

  function getIntervalMs() {
    return intervalMs;
  }

  function reset() {
    anchor = null;
    lastSent = null;
    lastSentAt = -Infinity;
    lastObserved = null;
    pendingStop = false;
  }

  function evaluateSend(rawSample, nowMs = Date.now(), opts = null) {
    if (!rawSample) return { send: false, priority: false, reason: null };
    const sample = normalizeSample(rawSample);
    const reason = typeof opts?.reason === 'string' ? opts.reason.trim().toLowerCase() : null;
    const explicitPriority = Boolean(
      opts?.priority === true || rawSample?.priority === true || isPriorityBypassEvent(reason)
    );

    if (explicitPriority) {
      if (!anchor) anchor = sample;
      lastObserved = sample;
      return { send: true, priority: true, reason: reason || 'priority' };
    }

    if (!anchor) {
      anchor = sample;
      lastObserved = sample;
      return { send: false, priority: false, reason: 'anchor_init' };
    }

    const prevObs = lastObserved;
    lastObserved = sample;

    const ref = lastSent || anchor;

    // 맵 변경은 스로틀 대기 없이 즉시 송신
    if (sample.map !== ref.map) {
      return { send: true, priority: true, reason: 'map_change' };
    }

    const movedPx = calcIsoMovePx(sample.x - ref.x, sample.y - ref.y);
    const isIdleAnim = sample.anim === 'idle' || sample.anim === 'stop';

    // 이동 -> 정지 전환 시 최종 정지 좌표 스냅 이벤트는 스로틀 대기 없이 즉시 송신 (이후 정지 시 0패킷)
    if (lastSent && pendingStop && isIdleAnim) {
      return { send: true, priority: true, reason: 'stop_snap' };
    }

    // 일반 이동/방향 변경은 현재 밀집도 구간의 최소 전송 간격(intervalMs) 준수
    if (nowMs - lastSentAt < intervalMs) {
      return { send: false, priority: false, reason: 'throttled' };
    }

    if (movedPx >= minMovePx) {
      return { send: true, priority: false, reason: 'move' };
    }

    if (lastSent && pendingStop) {
      const settledCoords =
        prevObs &&
        Math.abs(sample.x - prevObs.x) < 1e-6 &&
        Math.abs(sample.y - prevObs.y) < 1e-6 &&
        movedPx > 0.01;
      if (settledCoords) {
        return { send: true, priority: true, reason: 'stop_snap' };
      }
    }

    if (sample.dir !== ref.dir) {
      return { send: true, priority: false, reason: 'dir_change' };
    }

    return { send: false, priority: false, reason: 'idle_suppressed' };
  }

  function shouldSend(rawSample, nowMs = Date.now(), opts = null) {
    return evaluateSend(rawSample, nowMs, opts).send;
  }

  function markSent(rawSample, nowMs = Date.now()) {
    if (!rawSample) return;
    const sample = normalizeSample(rawSample);
    const prevRef = lastSent || anchor;
    const movedFromPrev =
      prevRef && sample.map === prevRef.map
        ? calcIsoMovePx(sample.x - prevRef.x, sample.y - prevRef.y)
        : 0;

    anchor = sample;
    lastSent = sample;
    lastSentAt = Number(nowMs);
    lastObserved = sample;

    const isWalking = sample.anim === 'walk';
    const isIdleAnim = sample.anim === 'idle' || sample.anim === 'stop';
    pendingStop = isWalking || (!isIdleAnim && movedFromPrev >= minMovePx);
  }

  return {
    shouldSend,
    evaluateSend,
    markSent,
    setDensity,
    getProfile,
    getIntervalMs,
    reset
  };
}
