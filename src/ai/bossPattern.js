/* ==========================================================================
   bossPattern.js - 결정론적 보스 특수 패턴 상태머신 및 바닥 텔레그래프 기하 판정 모듈
   - 상태 전이: idle -> telegraph -> execute -> cooldown (-> idle)
   - 지원 기하(shape): circle (자신/타겟 중심 원형), line (직선 전방기), cone (부채꼴 전방기)
   - 비결정적 API(Math.random, Date.now, performance.now) 호출 0건
   ========================================================================== */

import { calcMeleeDamage } from '../core/rules.js';
import { faceIsoPoint } from './behaviors/melee.js';

export const BOSS_PATTERN_TICK_SEC = 0.05;

export const BOSS_PATTERN_STATES = Object.freeze({
  IDLE: 'idle',
  TELEGRAPH: 'telegraph',
  EXECUTE: 'execute',
  COOLDOWN: 'cooldown'
});

export const VALID_BOSS_PATTERN_SHAPES = Object.freeze(['circle', 'line', 'cone']);

export const TELEGRAPH_EVADE_ENTER_MARGIN = 0.4;
export const TELEGRAPH_EVADE_EXIT_MARGIN = 0.48;

function roundSec(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 1e-6) return 0;
  return Math.round(num * 1e6) / 1e6;
}

export function resolveDurationSec({ ticks, ms, sec, fallbackSec = 1.0, minSec = 0 } = {}) {
  if (ticks !== undefined && ticks !== null && Number.isFinite(Number(ticks))) {
    return roundSec(Math.max(minSec, Number(ticks) * BOSS_PATTERN_TICK_SEC));
  }
  if (ms !== undefined && ms !== null && Number.isFinite(Number(ms))) {
    return roundSec(Math.max(minSec, Number(ms) / 1000));
  }
  if (sec !== undefined && sec !== null && Number.isFinite(Number(sec))) {
    return roundSec(Math.max(minSec, Number(sec)));
  }
  return roundSec(Math.max(minSec, Number(fallbackSec) || 0));
}

export function hasBossPatterns(tpl) {
  return Boolean(tpl && Array.isArray(tpl.patterns) && tpl.patterns.length > 0);
}

export function normalizeBossPattern(raw, index = 0, bossTpl = null) {
  if (!raw || typeof raw !== 'object') return null;
  const shape = VALID_BOSS_PATTERN_SHAPES.includes(raw.shape) ? raw.shape : 'circle';
  const anchor = raw.anchor === 'target' ? 'target' : 'self';

  const radius = Math.max(0.4, Number(raw.radius ?? raw.length ?? 2.8));
  const width = Math.max(0.4, Number(raw.width ?? 1.8));
  const length = Math.max(0.6, Number(raw.length ?? raw.radius ?? 5.0));
  const angleDeg = Math.max(10, Math.min(360, Number(raw.angleDeg ?? raw.angle ?? 75)));

  const windupSec = resolveDurationSec({
    ticks: raw.windupTicks,
    ms: raw.windupMs,
    sec: raw.windupSec,
    fallbackSec: 1.0,
    minSec: BOSS_PATTERN_TICK_SEC
  });

  const cooldownSec = resolveDurationSec({
    ticks: raw.cooldownTicks,
    ms: raw.cooldownMs,
    sec: raw.cooldownSec,
    fallbackSec: 4.0,
    minSec: 0
  });

  let defaultTriggerRange = radius;
  if (shape === 'line') {
    defaultTriggerRange = length;
  } else if (shape === 'cone') {
    defaultTriggerRange = radius;
  } else if (anchor === 'target') {
    defaultTriggerRange = Math.max(radius * 2.2, Number(bossTpl?.aggroRange ?? 8.0));
  } else {
    defaultTriggerRange = Math.max(radius, Number(bossTpl?.attackRange ?? 1.95));
  }

  const explicitRange = Number(raw.triggerRange ?? raw.castRange ?? raw.range);
  const triggerRange =
    Number.isFinite(explicitRange) && explicitRange > 0 ? explicitRange : defaultTriggerRange;

  const hasFixed =
    raw.fixedDamage !== undefined &&
    raw.fixedDamage !== null &&
    Number.isFinite(Number(raw.fixedDamage)) &&
    Number(raw.fixedDamage) > 0;
  const fixedDamage = hasFixed ? Math.max(1, Math.round(Number(raw.fixedDamage))) : null;
  const damageMultiplier = Math.max(0.1, Number(raw.damageMultiplier ?? 1.6));
  const maxHpRatio =
    raw.maxHpRatio !== undefined && Number.isFinite(Number(raw.maxHpRatio))
      ? Math.max(0, Math.min(1, Number(raw.maxHpRatio)))
      : 1.0;
  const rawMultiCount = Number(raw.multiCount);
  const multiCount =
    Number.isFinite(rawMultiCount) && rawMultiCount > 1
      ? Math.max(1, Math.min(5, Math.floor(rawMultiCount)))
      : 1;
  const rawSpread = Number(raw.multiSpreadRadius);
  const multiSpreadRadius =
    Number.isFinite(rawSpread) && rawSpread > 0
      ? rawSpread
      : Math.max(2.6, Math.round(radius * 1.45 * 100) / 100);
  const fxStyle = typeof raw.fxStyle === 'string' && raw.fxStyle.trim() ? raw.fxStyle.trim() : null;

  return {
    id: String(raw.id || `pattern_${index}`),
    name: String(raw.name || raw.id || '특수 패턴'),
    shape,
    anchor,
    radius,
    width,
    length,
    angleDeg,
    windupSec,
    windupTicks: Math.max(1, Math.round(windupSec / BOSS_PATTERN_TICK_SEC)),
    cooldownSec,
    cooldownTicks: Math.max(0, Math.round(cooldownSec / BOSS_PATTERN_TICK_SEC)),
    triggerRange,
    damageMultiplier,
    fixedDamage,
    maxHpRatio,
    multiCount,
    multiSpreadRadius,
    fxStyle
  };
}

export function createBossPatternState(tpl) {
  if (!hasBossPatterns(tpl)) return null;
  const patterns = tpl.patterns
    .map((p, idx) => normalizeBossPattern(p, idx, tpl))
    .filter(Boolean);
  if (patterns.length === 0) return null;

  const patternCooldowns = {};
  for (const pat of patterns) {
    patternCooldowns[pat.id] = 0;
  }

  return {
    state: BOSS_PATTERN_STATES.IDLE,
    patterns,
    patternCooldowns,
    cursorIndex: 0,
    cooldownRemainSec: 0,
    activePattern: null,
    activeTelegraph: null,
    tickCount: 0,
    castSeq: 0,
    lastExecution: null
  };
}

export function buildLockedTelegraph(boss, pattern, target, castSeq = 1) {
  const bx = Number(boss?.x ?? 0);
  const by = Number(boss?.y ?? 0);
  const tx = Number(target?.x ?? bx);
  const ty = Number(target?.y ?? by);

  const rawDx = tx - bx;
  const rawDy = ty - by;
  const rawLen = Math.hypot(rawDx, rawDy);
  const fallbackSign = (boss?.facing ?? 1) >= 0 ? 1 : -1;
  const dirX = rawLen > 1e-5 ? rawDx / rawLen : fallbackSign * Math.SQRT1_2;
  const dirY = rawLen > 1e-5 ? rawDy / rawLen : -fallbackSign * Math.SQRT1_2;
  const angleRad = Math.atan2(dirY, dirX);

  const isTargetCircle = pattern.shape === 'circle' && pattern.anchor === 'target';
  const originX = isTargetCircle ? tx : bx;
  const originY = isTargetCircle ? ty : by;

  let zones = null;
  if (pattern.shape === 'circle' && Number(pattern.multiCount) > 1) {
    const count = Math.max(2, Math.min(5, Math.floor(Number(pattern.multiCount))));
    const spread = Math.max(1.2, Number(pattern.multiSpreadRadius) || pattern.radius * 1.45);
    const satRadius = Math.max(1.1, Math.round(pattern.radius * 0.92 * 100) / 100);
    const seqPhase = ((Math.max(0, Math.floor(Number(castSeq) || 0)) % 6) * Math.PI) / 3;
    zones = [{ x: originX, y: originY, radius: pattern.radius }];
    const satCount = count - 1;
    for (let i = 0; i < satCount; i += 1) {
      const ang = angleRad + seqPhase + Math.PI / 6 + (i * Math.PI * 2) / satCount;
      zones.push({
        x: Math.round((originX + Math.cos(ang) * spread) * 1000) / 1000,
        y: Math.round((originY + Math.sin(ang) * spread) * 1000) / 1000,
        radius: satRadius
      });
    }
  }

  return {
    id: `tg_${boss?.uid || 'boss'}_${castSeq}`,
    bossUid: boss?.uid || 'boss',
    patternId: pattern.id,
    name: pattern.name,
    shape: pattern.shape,
    anchor: pattern.anchor,
    x: originX,
    y: originY,
    zones,
    fxStyle: pattern.fxStyle || null,
    aimX: rawLen > 1e-5 ? tx : bx + dirX * 2.0,
    aimY: rawLen > 1e-5 ? ty : by + dirY * 2.0,
    dirX,
    dirY,
    angleRad,
    radius: pattern.radius,
    width: pattern.width,
    length: pattern.length,
    angleDeg: pattern.angleDeg,
    endX: originX + dirX * pattern.length,
    endY: originY + dirY * pattern.length,
    totalSec: pattern.windupSec,
    remainSec: pattern.windupSec,
    elapsedSec: 0,
    totalTicks: pattern.windupTicks,
    remainTicks: pattern.windupTicks,
    progress: 0
  };
}

export function isPointInTelegraph(telegraph, px, py) {
  if (!telegraph || !Number.isFinite(px) || !Number.isFinite(py)) return false;

  if (telegraph.shape === 'circle') {
    if (Array.isArray(telegraph.zones) && telegraph.zones.length > 0) {
      for (let i = 0; i < telegraph.zones.length; i += 1) {
        const z = telegraph.zones[i];
        const zr = Number(z?.radius ?? telegraph.radius ?? 0);
        if (Math.hypot(px - Number(z?.x ?? telegraph.x), py - Number(z?.y ?? telegraph.y)) <= zr + 1e-6) {
          return true;
        }
      }
      return false;
    }
    const dist = Math.hypot(px - telegraph.x, py - telegraph.y);
    return dist <= Number(telegraph.radius || 0) + 1e-6;
  }

  const rx = px - telegraph.x;
  const ry = py - telegraph.y;
  const ux = Number(telegraph.dirX ?? 1);
  const uy = Number(telegraph.dirY ?? 0);

  if (telegraph.shape === 'line') {
    const proj = rx * ux + ry * uy;
    const perp = Math.abs(-rx * uy + ry * ux);
    const len = Number(telegraph.length || 0);
    const halfW = Number(telegraph.width || 0) * 0.5;
    return proj >= -1e-6 && proj <= len + 1e-6 && perp <= halfW + 1e-6;
  }

  if (telegraph.shape === 'cone') {
    const radius = Number(telegraph.radius ?? telegraph.length ?? 0);
    const dist = Math.hypot(rx, ry);
    if (dist > radius + 1e-6) return false;
    if (dist <= 1e-6) return true;
    const angleDeg = Math.max(1, Math.min(360, Number(telegraph.angleDeg ?? 75)));
    if (angleDeg >= 360 - 1e-6) return true;
    const halfAngleRad = (angleDeg * Math.PI) / 360;
    const cosAngle = (rx * ux + ry * uy) / dist;
    return cosAngle >= Math.cos(halfAngleRad) - 1e-6;
  }

  return false;
}

export function getTelegraphSignedDistance(telegraph, px, py) {
  if (!telegraph || !Number.isFinite(px) || !Number.isFinite(py)) return Infinity;

  if (telegraph.shape === 'circle') {
    if (Array.isArray(telegraph.zones) && telegraph.zones.length > 0) {
      let minSd = Infinity;
      for (let i = 0; i < telegraph.zones.length; i += 1) {
        const z = telegraph.zones[i];
        const zr = Math.max(0, Number(z?.radius ?? telegraph.radius ?? 0));
        const sd = Math.hypot(px - Number(z?.x ?? telegraph.x), py - Number(z?.y ?? telegraph.y)) - zr;
        if (sd < minSd) minSd = sd;
      }
      return minSd;
    }
    const r = Math.max(0, Number(telegraph.radius || 0));
    return Math.hypot(px - telegraph.x, py - telegraph.y) - r;
  }

  const rx = px - telegraph.x;
  const ry = py - telegraph.y;
  const rawUx = Number(telegraph.dirX ?? 1);
  const rawUy = Number(telegraph.dirY ?? 0);
  const uLen = Math.hypot(rawUx, rawUy) || 1;
  const ux = rawUx / uLen;
  const uy = rawUy / uLen;

  if (telegraph.shape === 'line') {
    const proj = rx * ux + ry * uy;
    const lat = -rx * uy + ry * ux;
    const len = Math.max(0, Number(telegraph.length || 0));
    const halfW = Math.max(0, Number(telegraph.width || 0) * 0.5);
    const dxOut = proj < 0 ? -proj : proj > len ? proj - len : 0;
    const dyOut = Math.abs(lat) > halfW ? Math.abs(lat) - halfW : 0;
    if (dxOut <= 0 && dyOut <= 0) {
      return -Math.min(proj, len - proj, halfW - Math.abs(lat));
    }
    return Math.hypot(dxOut, dyOut);
  }

  if (telegraph.shape === 'cone') {
    const reach = Math.max(0, Number(telegraph.radius ?? telegraph.length ?? 0));
    const r = Math.hypot(rx, ry);
    const angleDeg = Math.max(1, Math.min(360, Number(telegraph.angleDeg ?? 75)));
    if (angleDeg >= 360 - 1e-6) {
      return r - reach;
    }
    if (r <= 1e-6) return 0;
    const fwd = rx * ux + ry * uy;
    const absLat = Math.abs(-rx * uy + ry * ux);
    const halfRad = (angleDeg * Math.PI) / 360;
    const cosHalf = Math.cos(halfRad);
    const sinHalf = Math.sin(halfRad);
    const theta = Math.atan2(absLat, fwd);
    const tProj = Math.max(0, Math.min(reach, fwd * cosHalf + absLat * sinHalf));
    const dRay = Math.hypot(fwd - tProj * cosHalf, absLat - tProj * sinHalf);

    if (r <= reach && theta <= halfRad) {
      return -Math.min(reach - r, dRay);
    }
    if (theta <= halfRad && r > reach) {
      return r - reach;
    }
    return dRay;
  }

  return Infinity;
}

export function isPointInTelegraphDanger(
  telegraph,
  px,
  py,
  safetyMargin = TELEGRAPH_EVADE_ENTER_MARGIN
) {
  const margin = Math.max(0, Number(safetyMargin) || 0);
  return getTelegraphSignedDistance(telegraph, px, py) < margin - 1e-6;
}

export function computeTelegraphEscapePlan(telegraph, px, py, options = {}) {
  const safetyMargin = Math.max(
    0.05,
    Number(options.safetyMargin ?? TELEGRAPH_EVADE_EXIT_MARGIN)
  );
  const preferredSide =
    options.preferredSide === 1 ? 1 : options.preferredSide === -1 ? -1 : 0;
  const isBlocked = typeof options.isBlocked === 'function' ? options.isBlocked : null;
  const otherTelegraphs = Array.isArray(options.otherTelegraphs)
    ? options.otherTelegraphs
    : [];
  const mapWidth = Math.max(10, Number(options.mapWidth) || 40);
  const mapHeight = Math.max(10, Number(options.mapHeight) || 40);
  const midX = Number.isFinite(Number(options.anchorX))
    ? Number(options.anchorX)
    : mapWidth * 0.5;
  const midY = Number.isFinite(Number(options.anchorY))
    ? Number(options.anchorY)
    : mapHeight * 0.5;
  const leashPressure = Boolean(options.avoidFurtherFromAnchor);

  const probeDirection = (rawDx, rawDy, side, anglePenalty = 0) => {
    const len = Math.hypot(rawDx, rawDy) || 1;
    const dirX = rawDx / len;
    const dirY = rawDy / len;
    const probeStep = 0.24;
    const maxDist = 7.68;
    let freeClearance = 0;
    let escapedAtDist = null;
    let maxSafeSignedDist = getTelegraphSignedDistance(telegraph, px, py);
    let blockedReached = false;

    for (let d = probeStep; d <= maxDist + 1e-6; d += probeStep) {
      const tx = px + dirX * d;
      const ty = py + dirY * d;
      const blocked = isBlocked ? Boolean(isBlocked(tx, ty)) : false;
      if (blocked) {
        blockedReached = true;
        break;
      }
      freeClearance = d;
      const sd = getTelegraphSignedDistance(telegraph, tx, ty);
      const safeFromOthers = !otherTelegraphs.some(
        (ot) =>
          ot &&
          ot !== telegraph &&
          getTelegraphSignedDistance(ot, tx, ty) < safetyMargin * 0.85
      );
      if (safeFromOthers && sd > maxSafeSignedDist) {
        maxSafeSignedDist = sd;
      }
      if (escapedAtDist === null && safeFromOthers && sd >= safetyMargin) {
        escapedAtDist = d;
      }
      if (escapedAtDist !== null && d >= escapedAtDist + 1.68) {
        break;
      }
    }

    const canEscape = escapedAtDist !== null;
    const extraSpace = canEscape ? Math.max(0, freeClearance - escapedAtDist) : 0;
    const centerDist = Math.hypot(px + dirX * 1.5 - midX, py + dirY * 1.5 - midY);

    return {
      dirX,
      dirY,
      side,
      anglePenalty,
      canEscape,
      escapedAtDist: canEscape ? escapedAtDist : Infinity,
      freeClearance,
      extraSpace,
      maxSafeSignedDist,
      blockedImmediately: blockedReached && freeClearance <= 1e-6,
      centerDist
    };
  };

  if (!telegraph) {
    const fallback = probeDirection(1, 0, 1, 0);
    return { primary: fallback, fallbacks: [probeDirection(-1, 0, -1, Math.PI)] };
  }

  if (telegraph.shape === 'circle') {
    let centerX = telegraph.x;
    let centerY = telegraph.y;
    if (Array.isArray(telegraph.zones) && telegraph.zones.length > 1) {
      let bestSd = Infinity;
      for (let i = 0; i < telegraph.zones.length; i += 1) {
        const z = telegraph.zones[i];
        const zr = Math.max(0, Number(z?.radius ?? telegraph.radius ?? 0));
        const sd = Math.hypot(px - Number(z?.x ?? telegraph.x), py - Number(z?.y ?? telegraph.y)) - zr;
        if (sd < bestSd) {
          bestSd = sd;
          centerX = Number(z?.x ?? telegraph.x);
          centerY = Number(z?.y ?? telegraph.y);
        }
      }
    }
    const dx = px - centerX;
    const dy = py - centerY;
    const dist = Math.hypot(dx, dy);
    // 장판 중심과 완전히 겹칠 경우 결정론적 고정 기준축 (+X) 사용
    const rx = dist > 1e-5 ? dx / dist : 1;
    const ry = dist > 1e-5 ? dy / dist : 0;
    const baseAng = Math.atan2(ry, rx);

    const plusCenter = Math.hypot(px - ry - midX, py + rx - midY);
    const minusCenter = Math.hypot(px + ry - midX, py - rx - midY);
    const defaultSide =
      Math.abs(plusCenter - minusCenter) > 1e-5
        ? plusCenter <= minusCenter
          ? 1
          : -1
        : 1;
    const s = preferredSide !== 0 ? preferredSide : defaultSide;

    const radial = probeDirection(rx, ry, s, 0);
    const angleStepsDeg = [35, 65, 90, 125];
    const angled = [];
    for (const deg of angleStepsDeg) {
      const rad = (deg * Math.PI) / 180;
      const a1 = baseAng + s * rad;
      const a2 = baseAng - s * rad;
      angled.push(probeDirection(Math.cos(a1), Math.sin(a1), s, rad));
      angled.push(probeDirection(Math.cos(a2), Math.sin(a2), -s, rad));
    }
    angled.push(probeDirection(-rx, -ry, -s, Math.PI));

    if (radial.canEscape && !leashPressure) {
      const orderedFallbacks = [...angled].sort((a, b) => {
        if (a.canEscape !== b.canEscape) return a.canEscape ? -1 : 1;
        if (a.canEscape) return a.escapedAtDist - b.escapedAtDist;
        return b.freeClearance - a.freeClearance;
      });
      return { primary: radial, fallbacks: orderedFallbacks };
    }

    const allCandidates = [radial, ...angled].sort((a, b) => {
      if (a.canEscape !== b.canEscape) return a.canEscape ? -1 : 1;
      if (a.canEscape) {
        const leashPenA = leashPressure ? a.centerDist * 0.45 : 0;
        const leashPenB = leashPressure ? b.centerDist * 0.45 : 0;
        const costA =
          a.escapedAtDist +
          a.anglePenalty * (leashPressure ? 0.12 : 0.28) +
          leashPenA -
          (preferredSide !== 0 && a.side === preferredSide ? 0.1 : 0);
        const costB =
          b.escapedAtDist +
          b.anglePenalty * (leashPressure ? 0.12 : 0.28) +
          leashPenB -
          (preferredSide !== 0 && b.side === preferredSide ? 0.1 : 0);
        if (Math.abs(costA - costB) > 1e-5) return costA - costB;
      } else {
        const gainA = a.freeClearance * 0.8 + a.maxSafeSignedDist;
        const gainB = b.freeClearance * 0.8 + b.maxSafeSignedDist;
        if (Math.abs(gainA - gainB) > 1e-5) return gainB - gainA;
      }
      if (Math.abs(a.centerDist - b.centerDist) > 1e-5) {
        return a.centerDist - b.centerDist;
      }
      return a.side === 1 ? -1 : 1;
    });

    const primary = allCandidates[0];
    const fallbacks = allCandidates.slice(1).sort((a, b) => {
      const aOpp = a.side === -primary.side ? 1 : 0;
      const bOpp = b.side === -primary.side ? 1 : 0;
      if (a.canEscape !== b.canEscape) return a.canEscape ? -1 : 1;
      if (aOpp !== bOpp) return bOpp - aOpp;
      return a.canEscape
        ? a.escapedAtDist - b.escapedAtDist
        : b.freeClearance - a.freeClearance;
    });

    return { primary, fallbacks };
  }

  // line 또는 cone: 직선 끝까지 뒤로 밀려나지 않도록 시전 축의 수직 측면으로 횡이동 회피
  const rawUx = Number(telegraph.dirX ?? 1);
  const rawUy = Number(telegraph.dirY ?? 0);
  const uLen = Math.hypot(rawUx, rawUy) || 1;
  const ax = rawUx / uLen;
  const ay = rawUy / uLen;

  const buildBestLateralForSide = (side) => {
    const perpProbe = probeDirection(-ay * side, ax * side, side, 0);
    if (telegraph.shape === 'cone') {
      const angleDeg = Math.max(1, Math.min(360, Number(telegraph.angleDeg ?? 75)));
      if (angleDeg < 172) {
        const halfRad = (angleDeg * Math.PI) / 360;
        const sinH = Math.sin(halfRad);
        const cosH = Math.cos(halfRad);
        const edgeNorm = probeDirection(
          -ax * sinH - ay * side * cosH,
          -ay * sinH + ax * side * cosH,
          side,
          0.04
        );
        if (edgeNorm.canEscape && !perpProbe.canEscape) return edgeNorm;
        if (
          edgeNorm.canEscape &&
          perpProbe.canEscape &&
          edgeNorm.escapedAtDist + 0.12 < perpProbe.escapedAtDist
        ) {
          return edgeNorm;
        }
      }
    }
    return perpProbe;
  };

  const leftPrimary = buildBestLateralForSide(1);
  const rightPrimary = buildBestLateralForSide(-1);

  const scoreLateral = (p) =>
    p.escapedAtDist -
    Math.min(1.5, p.extraSpace) * 0.18 -
    (preferredSide !== 0 && p.side === preferredSide ? 0.14 : 0);

  const extraCandidates = [];
  for (const side of [1, -1]) {
    const lx = -ay * side;
    const ly = ax * side;
    // 측면 장애물 우회용 사선 횡이동 후보 (전방/후방 38도)
    const c38 = Math.cos((38 * Math.PI) / 180);
    const s38 = Math.sin((38 * Math.PI) / 180);
    extraCandidates.push(
      probeDirection(lx * c38 - ax * s38, ly * c38 - ay * s38, side, 0.35),
      probeDirection(lx * c38 + ax * s38, ly * c38 + ay * s38, side, 0.42)
    );
  }
  extraCandidates.push(probeDirection(-ax, -ay, preferredSide === 1 ? -1 : 1, 1.2));

  if (leftPrimary.canEscape || rightPrimary.canEscape) {
    let winner;
    let runnerUp;
    if (leftPrimary.canEscape && rightPrimary.canEscape) {
      const cL = scoreLateral(leftPrimary);
      const cR = scoreLateral(rightPrimary);
      if (Math.abs(cL - cR) > 1e-5) {
        winner = cL < cR ? leftPrimary : rightPrimary;
      } else if (Math.abs(leftPrimary.centerDist - rightPrimary.centerDist) > 1e-5) {
        winner = leftPrimary.centerDist <= rightPrimary.centerDist ? leftPrimary : rightPrimary;
      } else {
        winner = leftPrimary;
      }
      runnerUp = winner === leftPrimary ? rightPrimary : leftPrimary;
    } else {
      winner = leftPrimary.canEscape ? leftPrimary : rightPrimary;
      runnerUp = winner === leftPrimary ? rightPrimary : leftPrimary;
    }

    const sortedExtras = extraCandidates.sort((a, b) => {
      if (a.canEscape !== b.canEscape) return a.canEscape ? -1 : 1;
      const aOpp = a.side === -winner.side ? 1 : 0;
      const bOpp = b.side === -winner.side ? 1 : 0;
      if (aOpp !== bOpp) return bOpp - aOpp;
      return a.canEscape
        ? a.escapedAtDist - b.escapedAtDist
        : b.freeClearance - a.freeClearance;
    });

    return {
      primary: winner,
      fallbacks: [runnerUp, ...sortedExtras]
    };
  }

  // 양쪽 수직 측면이 모두 장애물/외벽에 막힌 경우 사선 횡이동 및 후방 후보 중 최적 선택
  const all = [leftPrimary, rightPrimary, ...extraCandidates].sort((a, b) => {
    if (a.canEscape !== b.canEscape) return a.canEscape ? -1 : 1;
    if (a.canEscape) {
      const ca = scoreLateral(a) + a.anglePenalty * 0.25;
      const cb = scoreLateral(b) + b.anglePenalty * 0.25;
      if (Math.abs(ca - cb) > 1e-5) return ca - cb;
    } else {
      const ga = a.freeClearance * 0.8 + a.maxSafeSignedDist;
      const gb = b.freeClearance * 0.8 + b.maxSafeSignedDist;
      if (Math.abs(ga - gb) > 1e-5) return gb - ga;
    }
    if (Math.abs(a.centerDist - b.centerDist) > 1e-5) {
      return a.centerDist - b.centerDist;
    }
    return a.side === 1 ? -1 : 1;
  });

  const primary = all[0];
  const fallbacks = all.slice(1).sort((a, b) => {
    const aOpp = a.side === -primary.side ? 1 : 0;
    const bOpp = b.side === -primary.side ? 1 : 0;
    if (a.canEscape !== b.canEscape) return a.canEscape ? -1 : 1;
    if (aOpp !== bOpp) return bOpp - aOpp;
    return a.canEscape
      ? a.escapedAtDist - b.escapedAtDist
      : b.freeClearance - a.freeClearance;
  });

  return { primary, fallbacks };
}

export function calcBossPatternDamage({
  bossAtk = 10,
  targetDef = 0,
  damageMultiplier = 1.6,
  fixedDamage = null
} = {}) {
  if (fixedDamage !== null && fixedDamage !== undefined && Number(fixedDamage) > 0) {
    return Math.max(1, Math.round(Number(fixedDamage)));
  }
  return calcMeleeDamage({
    atk: Math.max(0, Number(bossAtk) || 0),
    targetDef: Number(targetDef) || 0,
    damageMult: Math.max(0.1, Number(damageMultiplier) || 1.0),
    variance: 1.0,
    isCrit: false,
    isDouble: false
  });
}

export function cancelBossTelegraph(ps) {
  if (!ps) return null;
  const prev = ps.activeTelegraph;
  ps.activeTelegraph = null;
  ps.activePattern = null;
  if (
    ps.state === BOSS_PATTERN_STATES.TELEGRAPH ||
    ps.state === BOSS_PATTERN_STATES.EXECUTE
  ) {
    ps.state =
      ps.cooldownRemainSec > 0
        ? BOSS_PATTERN_STATES.COOLDOWN
        : BOSS_PATTERN_STATES.IDLE;
  }
  return prev;
}

export function tickBossPatternCooldowns(ps, dt) {
  if (!ps || !(dt > 0)) return;
  for (const pat of ps.patterns) {
    const cur = ps.patternCooldowns[pat.id] || 0;
    if (cur > 0) {
      ps.patternCooldowns[pat.id] = roundSec(Math.max(0, cur - dt));
    }
  }
  if (ps.cooldownRemainSec > 0) {
    ps.cooldownRemainSec = roundSec(Math.max(0, ps.cooldownRemainSec - dt));
  }
}

function pickNextReadyPattern(mob, ps, distToTarget) {
  const count = ps.patterns.length;
  if (count === 0) return null;
  const hpRatio = mob.maxHp > 0 ? mob.hp / mob.maxHp : 1.0;

  for (let offset = 0; offset < count; offset += 1) {
    const idx = (ps.cursorIndex + offset) % count;
    const pat = ps.patterns[idx];
    const cd = ps.patternCooldowns[pat.id] || 0;
    if (cd > 0) continue;
    if (hpRatio > pat.maxHpRatio + 1e-6) continue;
    if (distToTarget > pat.triggerRange + 1e-6) continue;
    ps.cursorIndex = (idx + 1) % count;
    return pat;
  }
  return null;
}

export function stepBossPatternState(mob, ctx = {}) {
  if (!mob || mob.hp <= 0) return { active: false };
  if (!mob.patternState && hasBossPatterns(mob.tpl)) {
    mob.patternState = createBossPatternState(mob.tpl);
  }
  const ps = mob.patternState;
  if (!ps) return { active: false };

  const dt = Math.max(0, Number(ctx.dt ?? BOSS_PATTERN_TICK_SEC));
  const target = ctx.target;
  const targetValid = Boolean(ctx.targetValid && target);
  const distToTarget = Number.isFinite(ctx.distToTarget)
    ? ctx.distToTarget
    : targetValid
      ? Math.hypot(target.x - mob.x, target.y - mob.y)
      : Infinity;

  ps.tickCount += 1;

  // 1. 현재 진행 중인 예고(telegraph) 카운트다운 및 발동(execute) 전이
  if (ps.state === BOSS_PATTERN_STATES.TELEGRAPH) {
    tickBossPatternCooldowns(ps, dt);
    const tg = ps.activeTelegraph;
    const pat = ps.activePattern;
    if (!tg || !pat || !targetValid) {
      const cancelled = cancelBossTelegraph(ps);
      if (cancelled) ctx.onTelegraphCancel?.(mob, cancelled);
      return { active: false, phase: ps.state };
    }

    faceIsoPoint(mob, tg.aimX, tg.aimY);
    tg.remainSec = roundSec(Math.max(0, tg.remainSec - dt));
    tg.elapsedSec = roundSec(Math.min(tg.totalSec, tg.totalSec - tg.remainSec));
    tg.remainTicks = Math.max(0, Math.ceil(tg.remainSec / BOSS_PATTERN_TICK_SEC - 1e-6));
    tg.progress =
      tg.totalSec > 0 ? Math.min(1, Math.max(0, tg.elapsedSec / tg.totalSec)) : 1;

    if (tg.remainSec <= 0) {
      const lockedTelegraph = { ...tg, remainSec: 0, remainTicks: 0, progress: 1 };
      ps.activeTelegraph = null;
      ps.activePattern = null;
      ps.state = BOSS_PATTERN_STATES.EXECUTE;

      ps.patternCooldowns[pat.id] = pat.cooldownSec;
      const allOnCd = ps.patterns.every((p) => (ps.patternCooldowns[p.id] || 0) > 0);
      if (ps.patterns.length === 1) {
        ps.cooldownRemainSec = pat.cooldownSec;
      } else if (allOnCd) {
        ps.cooldownRemainSec = Math.min(
          ...ps.patterns.map((p) => ps.patternCooldowns[p.id] || 0)
        );
      } else {
        ps.cooldownRemainSec = Math.min(pat.cooldownSec, 0.5);
      }

      const execOutcome = ctx.onPatternExecute?.(mob, pat, lockedTelegraph) || {
        hit: false,
        dodged: false,
        damage: 0
      };
      ps.lastExecution = {
        tick: ps.tickCount,
        patternId: pat.id,
        telegraphId: lockedTelegraph.id,
        ...execOutcome
      };

      return {
        active: true,
        blocking: true,
        phase: BOSS_PATTERN_STATES.EXECUTE,
        pattern: pat,
        telegraph: lockedTelegraph,
        executionResult: ps.lastExecution
      };
    }

    ctx.onTelegraphUpdate?.(mob, tg);
    return {
      active: true,
      blocking: true,
      phase: BOSS_PATTERN_STATES.TELEGRAPH,
      pattern: pat,
      telegraph: tg
    };
  }

  // 2. 직전 틱에 execute가 완료된 경우 -> cooldown (또는 쿨다운 0초면 idle) 전이
  if (ps.state === BOSS_PATTERN_STATES.EXECUTE) {
    tickBossPatternCooldowns(ps, dt);
    ps.state =
      ps.cooldownRemainSec > 0
        ? BOSS_PATTERN_STATES.COOLDOWN
        : BOSS_PATTERN_STATES.IDLE;
    if (ps.state === BOSS_PATTERN_STATES.COOLDOWN) {
      return {
        active: true,
        blocking: false,
        phase: BOSS_PATTERN_STATES.COOLDOWN
      };
    }
  } else {
    // 3. idle 또는 cooldown 상태에서 쿨다운 차감
    tickBossPatternCooldowns(ps, dt);
    if (
      ps.state === BOSS_PATTERN_STATES.COOLDOWN &&
      ps.cooldownRemainSec <= 0
    ) {
      ps.state = BOSS_PATTERN_STATES.IDLE;
      return {
        active: true,
        blocking: false,
        phase: BOSS_PATTERN_STATES.IDLE
      };
    }
  }

  if (ps.state === BOSS_PATTERN_STATES.COOLDOWN) {
    return {
      active: true,
      blocking: false,
      phase: BOSS_PATTERN_STATES.COOLDOWN
    };
  }

  // 4. idle 상태에서 다음 사용 가능한 패턴 결정론적 선택 -> telegraph 진입
  if (targetValid) {
    const picked = pickNextReadyPattern(mob, ps, distToTarget);
    if (picked) {
      ps.castSeq += 1;
      const telegraph = buildLockedTelegraph(mob, picked, target, ps.castSeq);
      ps.state = BOSS_PATTERN_STATES.TELEGRAPH;
      ps.activePattern = picked;
      ps.activeTelegraph = telegraph;
      faceIsoPoint(mob, telegraph.aimX, telegraph.aimY);
      ctx.onTelegraphStart?.(mob, telegraph, picked);
      return {
        active: true,
        blocking: true,
        phase: BOSS_PATTERN_STATES.TELEGRAPH,
        pattern: picked,
        telegraph
      };
    }
  }

  return {
    active: true,
    blocking: false,
    phase: BOSS_PATTERN_STATES.IDLE
  };
}
