/* ==========================================================================
   netConfig.js - 발트라 연대기 실시간 동기화 상수(6Hz / 2.0px) 및 채널·쓰로틀 유틸
   ========================================================================== */

export const SUPABASE_URL = 'https://jlxsngavjjsflsmuzryk.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_ngK_Vk-kiXooV5eCx5HPwQ_0Ftj6UcK';

export const AOI_RADIUS_TILES = 12;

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
    anim: String(sample?.anim ?? sample?.pose ?? 'idle')
  };
}

export function createMoveThrottle(config = NET_CONFIG) {
  const intervalMs = Number(config?.MOVE_INTERVAL_MS ?? NET_CONFIG.MOVE_INTERVAL_MS);
  const minMovePx = Number(config?.MIN_MOVE_PX ?? NET_CONFIG.MIN_MOVE_PX);

  let anchor = null;
  let lastSent = null;
  let lastSentAt = -Infinity;
  let lastObserved = null;
  let pendingStop = false;

  function reset() {
    anchor = null;
    lastSent = null;
    lastSentAt = -Infinity;
    lastObserved = null;
    pendingStop = false;
  }

  function shouldSend(rawSample, nowMs = Date.now()) {
    if (!rawSample) return false;
    const sample = normalizeSample(rawSample);

    if (!anchor) {
      anchor = sample;
      lastObserved = sample;
      return false;
    }

    const prevObs = lastObserved;
    lastObserved = sample;

    if (nowMs - lastSentAt < intervalMs) {
      return false;
    }

    const ref = lastSent || anchor;
    if (sample.map !== ref.map) {
      return true;
    }

    const movedPx = calcIsoMovePx(sample.x - ref.x, sample.y - ref.y);
    if (movedPx >= minMovePx) {
      return true;
    }

    // 이동 -> 정지 전환 시 마지막 정지 좌표 1패킷 허용 (그 이후 정지 상태에서는 0패킷)
    if (lastSent && pendingStop) {
      const isIdleAnim = sample.anim === 'idle' || sample.anim === 'stop';
      const settledCoords =
        prevObs &&
        Math.abs(sample.x - prevObs.x) < 1e-6 &&
        Math.abs(sample.y - prevObs.y) < 1e-6 &&
        movedPx > 0.01;
      if (isIdleAnim || settledCoords) {
        return true;
      }
    }

    return false;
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

    const isIdleAnim = sample.anim === 'idle' || sample.anim === 'stop';
    pendingStop = !isIdleAnim || (movedFromPrev >= minMovePx && !isIdleAnim);
  }

  return {
    shouldSend,
    markSent,
    reset
  };
}
