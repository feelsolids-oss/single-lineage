/* ==========================================================================
   movementScrolls.js - Phase C2 소모성 이동 주문서(속삭임 귀환 서 · 무작위 도약 서) 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (Node Vitest · 시뮬레이터 · 브라우저 공용 순수 모듈)
   - 안전지대 낭비 방지 가드, 주입형 결정론적 RNG 기반 유효 보행 도약 타일 탐색, 1.5s 재사용 대기시간 검증
   ========================================================================== */

export const WHISPER_RETURN_SCROLL_ID = 'whisper_return_scroll';
export const RANDOM_LEAP_SCROLL_ID = 'random_leap_scroll';
export const FORM_IMPRINT_SCROLL_CANONICAL_ID = 'form_imprint_scroll';
export const LEGACY_RETURN_SCROLL_ID = 'return_scroll';
export const LEGACY_TELEPORT_SCROLL_ID = 'teleport_scroll';
export const LEGACY_POLY_SCROLL_ID = 'poly_scroll';

export const LEGACY_SCROLL_UNIFICATION_MAP = Object.freeze({
  [LEGACY_RETURN_SCROLL_ID]: WHISPER_RETURN_SCROLL_ID,
  [LEGACY_TELEPORT_SCROLL_ID]: RANDOM_LEAP_SCROLL_ID,
  [LEGACY_POLY_SCROLL_ID]: FORM_IMPRINT_SCROLL_CANONICAL_ID
});

export function resolveCanonicalScrollId(itemId) {
  const clean = String(itemId || '').trim();
  return LEGACY_SCROLL_UNIFICATION_MAP[clean] || clean;
}

export function consolidateLegacyScrollConsumables(consumables = {}, maxStack = 9999) {
  const src = consumables && typeof consumables === 'object' ? consumables : {};
  const next = { ...src };
  const cap = Math.max(1, Math.floor(Number(maxStack) || 9999));

  for (const [legacyId, canonicalId] of Object.entries(LEGACY_SCROLL_UNIFICATION_MAP)) {
    const legacyQty = Math.max(0, Math.floor(Number(next[legacyId]) || 0));
    if (legacyQty > 0) {
      const curCanonical = Math.max(0, Math.floor(Number(next[canonicalId]) || 0));
      next[canonicalId] = Math.min(cap, curCanonical + legacyQty);
    }
    if (Object.prototype.hasOwnProperty.call(next, legacyId)) {
      next[legacyId] = 0;
    }
  }
  return next;
}

export function getUnifiedScrollStock(consumables = {}, kindOrId = 'return') {
  const bag = consumables && typeof consumables === 'object' ? consumables : {};
  const key = String(kindOrId || '').trim();
  if (key === 'leap' || key === RANDOM_LEAP_SCROLL_ID || key === LEGACY_TELEPORT_SCROLL_ID) {
    return (
      Math.max(0, Math.floor(Number(bag[RANDOM_LEAP_SCROLL_ID]) || 0)) +
      Math.max(0, Math.floor(Number(bag[LEGACY_TELEPORT_SCROLL_ID]) || 0))
    );
  }
  if (
    key === 'form' ||
    key === FORM_IMPRINT_SCROLL_CANONICAL_ID ||
    key === LEGACY_POLY_SCROLL_ID
  ) {
    return (
      Math.max(0, Math.floor(Number(bag[FORM_IMPRINT_SCROLL_CANONICAL_ID]) || 0)) +
      Math.max(0, Math.floor(Number(bag[LEGACY_POLY_SCROLL_ID]) || 0))
    );
  }
  return (
    Math.max(0, Math.floor(Number(bag[WHISPER_RETURN_SCROLL_ID]) || 0)) +
    Math.max(0, Math.floor(Number(bag[LEGACY_RETURN_SCROLL_ID]) || 0))
  );
}

export const RETURN_SCROLL_IDS = Object.freeze([
  WHISPER_RETURN_SCROLL_ID,
  LEGACY_RETURN_SCROLL_ID
]);

export const LEAP_SCROLL_IDS = Object.freeze([
  RANDOM_LEAP_SCROLL_ID,
  LEGACY_TELEPORT_SCROLL_ID
]);

export const MOVEMENT_SCROLL_IDS = Object.freeze([
  WHISPER_RETURN_SCROLL_ID,
  RANDOM_LEAP_SCROLL_ID,
  LEGACY_RETURN_SCROLL_ID,
  LEGACY_TELEPORT_SCROLL_ID
]);

export const SAFE_RETURN_MAP_ID = 'whisper_isle';
export const RANDOM_LEAP_COOLDOWN_SEC = 1.5;
export const RANDOM_LEAP_MIN_SAFE_DIST_TILES = 5.0;
export const RANDOM_LEAP_BOUND_MARGIN_TILES = 1.8;
export const RANDOM_LEAP_PORTAL_CLEARANCE_TILES = 1.8;
export const RANDOM_LEAP_ACTOR_RADIUS_TILES = 0.34;

export const MOVEMENT_SCROLL_REJECT_CODES = Object.freeze({
  ALREADY_IN_SAFE_ZONE: 'ALREADY_IN_SAFE_ZONE',
  OUT_OF_STOCK: 'OUT_OF_STOCK',
  COOLDOWN_ACTIVE: 'COOLDOWN_ACTIVE',
  ACTOR_DEAD: 'ACTOR_DEAD',
  NO_VALID_DESTINATION: 'NO_VALID_DESTINATION',
  INVALID_MAP: 'INVALID_MAP'
});

function sampleUnitRng(rng) {
  const fn = typeof rng === 'function' ? rng : Math.random;
  const raw = Number(fn());
  if (!Number.isFinite(raw)) return 0.5;
  if (raw <= 0) return 0;
  if (raw >= 1) return 0.999999999;
  return raw;
}

function resolveMapDimensions(map) {
  const width = Number(map?.width ?? map?.size ?? 0);
  const height = Number(map?.height ?? map?.size ?? 0);
  return {
    width: Number.isFinite(width) && width > 0 ? width : 0,
    height: Number.isFinite(height) && height > 0 ? height : 0
  };
}

export function isSafeZoneMap(map) {
  if (!map || typeof map !== 'object') return false;
  return Boolean(map.safe === true || map.isSafeZone === true || map.type === 'town');
}

export function resolveSafeReturnDestination(targetMap = null) {
  const mapId =
    typeof targetMap?.id === 'string' && targetMap.id.trim().length > 0
      ? targetMap.id.trim()
      : SAFE_RETURN_MAP_ID;
  const rawX = targetMap?.spawn?.x ?? targetMap?.spawnX ?? 20;
  const rawY = targetMap?.spawn?.y ?? targetMap?.spawnY ?? 20;
  return {
    mapId,
    x: Number.isFinite(Number(rawX)) ? Number(rawX) : 20,
    y: Number.isFinite(Number(rawY)) ? Number(rawY) : 20
  };
}

function isBlockedByMapData(map, x, y, actorRadiusTiles) {
  const props = Array.isArray(map?.props) ? map.props : [];
  for (let i = 0; i < props.length; i += 1) {
    const p = props[i];
    if (!p) continue;
    const coll = Number(p.collRadius ?? p.radius ?? 0);
    if (!(coll > 0)) continue;
    const dist = Math.hypot(x - Number(p.x), y - Number(p.y));
    if (dist <= coll + actorRadiusTiles + 0.08) {
      return true;
    }
  }

  const obstacles = Array.isArray(map?.obstacles) ? map.obstacles : [];
  for (let i = 0; i < obstacles.length; i += 1) {
    const obs = obstacles[i];
    if (!obs) continue;
    if (
      Number.isFinite(Number(obs.w)) &&
      Number.isFinite(Number(obs.h)) &&
      Number(obs.w) > 0 &&
      Number(obs.h) > 0
    ) {
      const pad = actorRadiusTiles;
      if (
        x >= Number(obs.x) - pad &&
        x <= Number(obs.x) + Number(obs.w) + pad &&
        y >= Number(obs.y) - pad &&
        y <= Number(obs.y) + Number(obs.h) + pad
      ) {
        return true;
      }
    } else {
      const r = Math.max(0.45, Number(obs.radius ?? obs.collRadius ?? 0.5));
      if (Math.hypot(x - Number(obs.x), y - Number(obs.y)) <= r + actorRadiusTiles) {
        return true;
      }
    }
  }

  if (map?.blockedTiles instanceof Set) {
    const tx = Math.floor(x);
    const ty = Math.floor(y);
    const rx = Math.round(x);
    const ry = Math.round(y);
    if (map.blockedTiles.has(`${tx},${ty}`) || map.blockedTiles.has(`${rx},${ry}`)) {
      return true;
    }
  } else if (Array.isArray(map?.blockedTiles)) {
    const tx = Math.floor(x);
    const ty = Math.floor(y);
    for (let i = 0; i < map.blockedTiles.length; i += 1) {
      const entry = map.blockedTiles[i];
      if (typeof entry === 'string') {
        if (entry === `${tx},${ty}` || entry === `${Math.round(x)},${Math.round(y)}`) {
          return true;
        }
      } else if (entry && typeof entry === 'object') {
        if (Math.hypot(x - Number(entry.x), y - Number(entry.y)) <= 0.65 + actorRadiusTiles) {
          return true;
        }
      }
    }
  }

  if (Array.isArray(map?.collisionGrid) && map.collisionGrid.length > 0) {
    const gy = Math.floor(y);
    const gx = Math.floor(x);
    if (
      gy >= 0 &&
      gy < map.collisionGrid.length &&
      Array.isArray(map.collisionGrid[gy]) &&
      gx >= 0 &&
      gx < map.collisionGrid[gy].length &&
      Boolean(map.collisionGrid[gy][gx])
    ) {
      return true;
    }
  }

  return false;
}

export function isLeapTileWalkable({
  map,
  x,
  y,
  portalClearanceTiles = RANDOM_LEAP_PORTAL_CLEARANCE_TILES,
  boundMarginTiles = RANDOM_LEAP_BOUND_MARGIN_TILES,
  actorRadiusTiles = RANDOM_LEAP_ACTOR_RADIUS_TILES,
  isBlockedFn = null
} = {}) {
  const px = Number(x);
  const py = Number(y);
  if (!map || !Number.isFinite(px) || !Number.isFinite(py)) return false;

  const { width, height } = resolveMapDimensions(map);
  const margin = Math.max(0.5, Number(boundMarginTiles) || RANDOM_LEAP_BOUND_MARGIN_TILES);
  if (width <= margin * 2 || height <= margin * 2) return false;
  if (px < margin || px > width - margin || py < margin || py > height - margin) {
    return false;
  }

  // 포탈 즉시 재진입 방지 가드 (포탈 반경 + 안전 여유 거리 밖만 허용)
  const portals = Array.isArray(map.portals) ? map.portals : [];
  const baseClearance = Math.max(0.5, Number(portalClearanceTiles) || RANDOM_LEAP_PORTAL_CLEARANCE_TILES);
  for (let i = 0; i < portals.length; i += 1) {
    const portal = portals[i];
    if (!portal) continue;
    const portalRadius = Math.max(0, Number(portal.radius) || 1.35);
    const minPortalDist = Math.max(baseClearance, portalRadius + 0.45);
    if (Math.hypot(px - Number(portal.x), py - Number(portal.y)) <= minPortalDist) {
      return false;
    }
  }

  const radius = Math.max(0.1, Number(actorRadiusTiles) || RANDOM_LEAP_ACTOR_RADIUS_TILES);
  if (isBlockedByMapData(map, px, py, radius)) {
    return false;
  }
  if (typeof isBlockedFn === 'function' && isBlockedFn(px, py, radius)) {
    return false;
  }

  return true;
}

/**
 * 주입 가능한 RNG를 받아 현재 맵 내부의 유효 보행 타일 중
 * 최소 안전 거리(기본 5타일 이상)를 만족하는 무작위 도약 좌표를 계산한다.
 * 최소 안전 거리 후보가 없을 때만 유효 보행 가능 타일로 안전 폴백한다.
 */
export function findRandomLeapDestination({
  map,
  fromX = 0,
  fromY = 0,
  rng = Math.random,
  minSafeDistTiles = RANDOM_LEAP_MIN_SAFE_DIST_TILES,
  maxRandomSamples = 48,
  portalClearanceTiles = RANDOM_LEAP_PORTAL_CLEARANCE_TILES,
  boundMarginTiles = RANDOM_LEAP_BOUND_MARGIN_TILES,
  actorRadiusTiles = RANDOM_LEAP_ACTOR_RADIUS_TILES,
  isBlockedFn = null
} = {}) {
  const { width, height } = resolveMapDimensions(map);
  const margin = Math.max(0.5, Number(boundMarginTiles) || RANDOM_LEAP_BOUND_MARGIN_TILES);
  if (!map || width <= margin * 2 || height <= margin * 2) {
    return {
      ok: false,
      code: MOVEMENT_SCROLL_REJECT_CODES.INVALID_MAP
    };
  }

  const ox = Number.isFinite(Number(fromX)) ? Number(fromX) : width * 0.5;
  const oy = Number.isFinite(Number(fromY)) ? Number(fromY) : height * 0.5;
  const minDist = Math.max(0, Number(minSafeDistTiles) ?? RANDOM_LEAP_MIN_SAFE_DIST_TILES);
  const sampleCount = Math.max(4, Math.floor(Number(maxRandomSamples) || 48));
  const spanX = width - margin * 2;
  const spanY = height - margin * 2;

  const fallbackSamples = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const rx = Number((margin + sampleUnitRng(rng) * spanX).toFixed(2));
    const ry = Number((margin + sampleUnitRng(rng) * spanY).toFixed(2));
    if (
      !isLeapTileWalkable({
        map,
        x: rx,
        y: ry,
        portalClearanceTiles,
        boundMarginTiles: margin,
        actorRadiusTiles,
        isBlockedFn
      })
    ) {
      continue;
    }
    const dist = Math.hypot(rx - ox, ry - oy);
    if (dist >= minDist) {
      return {
        ok: true,
        x: rx,
        y: ry,
        distance: Number(dist.toFixed(3)),
        usedFallback: false
      };
    }
    if (dist >= 0.5) {
      fallbackSamples.push({ x: rx, y: ry, distance: dist });
    }
  }

  // 협소 지형·고밀도 장애물 맵을 위한 격자 전수 탐색 (결정론 보장)
  const safeGrid = [];
  const nearGrid = [];
  const step = Math.min(width, height) <= 14 ? 0.5 : 1.0;
  for (let gy = margin; gy <= height - margin + 1e-9; gy += step) {
    const cy = Number(Math.min(height - margin, gy).toFixed(2));
    for (let gx = margin; gx <= width - margin + 1e-9; gx += step) {
      const cx = Number(Math.min(width - margin, gx).toFixed(2));
      if (
        !isLeapTileWalkable({
          map,
          x: cx,
          y: cy,
          portalClearanceTiles,
          boundMarginTiles: margin,
          actorRadiusTiles,
          isBlockedFn
        })
      ) {
        continue;
      }
      const dist = Math.hypot(cx - ox, cy - oy);
      if (dist >= minDist) {
        safeGrid.push({ x: cx, y: cy, distance: dist });
      } else if (dist >= 0.35) {
        nearGrid.push({ x: cx, y: cy, distance: dist });
      }
    }
  }

  if (safeGrid.length > 0) {
    const pick = safeGrid[Math.floor(sampleUnitRng(rng) * safeGrid.length)];
    return {
      ok: true,
      x: pick.x,
      y: pick.y,
      distance: Number(pick.distance.toFixed(3)),
      usedFallback: false
    };
  }

  const mergedFallbacks = nearGrid.length > 0 ? nearGrid : fallbackSamples;
  if (mergedFallbacks.length > 0) {
    mergedFallbacks.sort((a, b) => b.distance - a.distance || a.x - b.x || a.y - b.y);
    const topSlice = mergedFallbacks.slice(0, Math.min(8, mergedFallbacks.length));
    const pick = topSlice[Math.floor(sampleUnitRng(rng) * topSlice.length)];
    return {
      ok: true,
      x: pick.x,
      y: pick.y,
      distance: Number(pick.distance.toFixed(3)),
      usedFallback: true
    };
  }

  return {
    ok: false,
    code: MOVEMENT_SCROLL_REJECT_CODES.NO_VALID_DESTINATION
  };
}

export function evaluateWhisperReturnScroll({
  currentMap,
  targetMap = null,
  stock = 0,
  isDead = false
} = {}) {
  const cleanStock = Math.max(0, Math.floor(Number(stock) || 0));
  if (isDead) {
    return {
      ok: false,
      code: MOVEMENT_SCROLL_REJECT_CODES.ACTOR_DEAD,
      consume: false,
      nextStock: cleanStock
    };
  }
  if (isSafeZoneMap(currentMap)) {
    return {
      ok: false,
      code: MOVEMENT_SCROLL_REJECT_CODES.ALREADY_IN_SAFE_ZONE,
      consume: false,
      nextStock: cleanStock,
      message: '이미 안전지대(속삭임 섬)에 머무르고 있어 속삭임 귀환 서가 소모되지 않습니다.'
    };
  }
  if (cleanStock <= 0) {
    return {
      ok: false,
      code: MOVEMENT_SCROLL_REJECT_CODES.OUT_OF_STOCK,
      consume: false,
      nextStock: 0
    };
  }
  return {
    ok: true,
    code: 'OK',
    consume: true,
    nextStock: cleanStock - 1,
    destination: resolveSafeReturnDestination(targetMap)
  };
}

export function evaluateRandomLeapScroll({
  map,
  fromX = 0,
  fromY = 0,
  stock = 0,
  cooldownRemainSec = 0,
  isDead = false,
  rng = Math.random,
  minSafeDistTiles = RANDOM_LEAP_MIN_SAFE_DIST_TILES,
  cooldownSec = RANDOM_LEAP_COOLDOWN_SEC,
  portalClearanceTiles = RANDOM_LEAP_PORTAL_CLEARANCE_TILES,
  boundMarginTiles = RANDOM_LEAP_BOUND_MARGIN_TILES,
  actorRadiusTiles = RANDOM_LEAP_ACTOR_RADIUS_TILES,
  isBlockedFn = null
} = {}) {
  const cleanStock = Math.max(0, Math.floor(Number(stock) || 0));
  const cdRem = Math.max(0, Number(cooldownRemainSec) || 0);

  if (isDead) {
    return {
      ok: false,
      code: MOVEMENT_SCROLL_REJECT_CODES.ACTOR_DEAD,
      consume: false,
      nextStock: cleanStock
    };
  }
  if (cleanStock <= 0) {
    return {
      ok: false,
      code: MOVEMENT_SCROLL_REJECT_CODES.OUT_OF_STOCK,
      consume: false,
      nextStock: 0
    };
  }
  if (cdRem > 0) {
    return {
      ok: false,
      code: MOVEMENT_SCROLL_REJECT_CODES.COOLDOWN_ACTIVE,
      consume: false,
      nextStock: cleanStock,
      cooldownRemainSec: Number(cdRem.toFixed(2))
    };
  }

  const dest = findRandomLeapDestination({
    map,
    fromX,
    fromY,
    rng,
    minSafeDistTiles,
    portalClearanceTiles,
    boundMarginTiles,
    actorRadiusTiles,
    isBlockedFn
  });

  if (!dest.ok) {
    return {
      ok: false,
      code: dest.code || MOVEMENT_SCROLL_REJECT_CODES.NO_VALID_DESTINATION,
      consume: false,
      nextStock: cleanStock
    };
  }

  return {
    ok: true,
    code: 'OK',
    consume: true,
    nextStock: cleanStock - 1,
    cooldownSec: Math.max(0, Number(cooldownSec) || RANDOM_LEAP_COOLDOWN_SEC),
    toX: dest.x,
    toY: dest.y,
    distance: dest.distance,
    usedFallback: dest.usedFallback
  };
}

export function resolvePreferredScrollId({ consumables = {}, kind = 'return' } = {}) {
  const bag = consumables && typeof consumables === 'object' ? consumables : {};
  if (kind === 'leap') {
    if ((Number(bag[RANDOM_LEAP_SCROLL_ID]) || 0) > 0) return RANDOM_LEAP_SCROLL_ID;
    if ((Number(bag[LEGACY_TELEPORT_SCROLL_ID]) || 0) > 0) return LEGACY_TELEPORT_SCROLL_ID;
    return RANDOM_LEAP_SCROLL_ID;
  }
  if ((Number(bag[WHISPER_RETURN_SCROLL_ID]) || 0) > 0) return WHISPER_RETURN_SCROLL_ID;
  if ((Number(bag[LEGACY_RETURN_SCROLL_ID]) || 0) > 0) return LEGACY_RETURN_SCROLL_ID;
  return WHISPER_RETURN_SCROLL_ID;
}
