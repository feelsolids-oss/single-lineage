/* ==========================================================================
   sanctuaryWar.js - [Phase C7] 결의단 성소 각인전 결정론적 스케줄러 · 기여도 · 수호 혜택 순수 규칙
   - DOM / Canvas / 네트워크 의존성 0건 (클라이언트 · Vitest · 공유 Supabase SQL 1:1 정합)
   - UTC 타임스탬프(nowMs)만으로 패킷 0건 동일 회차(cycleId) 및 위상(standby / active / cooldown) 산출
   - 전방 피격·어그로를 담당하는 철갑기사(knight) 기여도 가중치 및 하한 보장
   - 결의의 성소 활성 각인전 중 결의단 간 공식 교전 PvP 성향/현상금/성소 속박 면책 판정
   - 성소 수호의 축복: 비혼돈 상점 단가 5% 감면(0.95x), 최대 HP +3%, 보스/예고 장판 피해 -4%
   ========================================================================== */

export const SANCTUARY_CITADEL_MAP_ID = 'sanctuary_citadel';

export const SANCTUARY_ALTAR_DEFAULT = Object.freeze({
  id: 'altar_of_imprint',
  name: '각인의 제단',
  x: 19.0,
  y: 19.0,
  radius: 3.5
});

// 4시간(14,400초) 주기: 20분(1,200초) active -> 10분(600초) cooldown(정산 직후) -> 210분(12,600초) standby
export const SANCTUARY_WAR_CYCLE_SEC = 4 * 60 * 60; // 14,400s
export const SANCTUARY_WAR_CYCLE_MS = SANCTUARY_WAR_CYCLE_SEC * 1000; // 14,400,000ms
export const SANCTUARY_WAR_ACTIVE_SEC = 20 * 60; // 1,200s (0..20m)
export const SANCTUARY_WAR_ACTIVE_MS = SANCTUARY_WAR_ACTIVE_SEC * 1000; // 1,200,000ms
export const SANCTUARY_WAR_COOLDOWN_SEC = 10 * 60; // 600s (20..30m)
export const SANCTUARY_WAR_COOLDOWN_MS = SANCTUARY_WAR_COOLDOWN_SEC * 1000; // 600,000ms
export const SANCTUARY_WAR_STANDBY_SEC =
  SANCTUARY_WAR_CYCLE_SEC - SANCTUARY_WAR_ACTIVE_SEC - SANCTUARY_WAR_COOLDOWN_SEC; // 12,600s
export const SANCTUARY_WAR_STANDBY_MS = SANCTUARY_WAR_STANDBY_SEC * 1000;

export const SANCTUARY_WAR_PHASES = Object.freeze({
  STANDBY: 'standby',
  ACTIVE: 'active',
  COOLDOWN: 'cooldown'
});

export const SANCTUARY_WAR_PHASE_LABELS = Object.freeze({
  standby: '각인전 대기',
  active: '각인전 진행',
  cooldown: '각인 정산'
});

// 배치 주기(20초), 단일 배치 점수 상한 캡(600점), 성소 각인 최소 요구 점수(150점)
export const SANCTUARY_SCORE_BATCH_WINDOW_MS = 20_000;
export const SANCTUARY_SCORE_BATCH_CAP = 600;
export const SANCTUARY_MIN_IMPRINT_SCORE = 150;

// 철갑기사(knight) 전방 탱킹·어그로 기여 보정 상수 (partySynergy.js 철학 계승)
export const SANCTUARY_TANK_CLASS_IDS = Object.freeze(['knight']);
export const SANCTUARY_TANK_DEFENSE_MULT = 1.4;
export const SANCTUARY_TANK_FLOOR_RATIO = 0.25;

// 성소 수호의 축복 수치 상수
export const SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS = 9500; // 0.95x (-5%)
export const SANCTUARY_HOLDER_SHOP_DISCOUNT_PCT = 5;
export const SANCTUARY_HOLDER_MAX_HP_BONUS_RATE = 0.03; // +3%
export const SANCTUARY_HOLDER_BOSS_DAMAGE_REDUCTION = 0.04; // -4%

// C1-B 귀속 규칙과 충돌하지 않는 100% 비귀속(bound: false) 승리 보급품 패키지
export const SANCTUARY_VICTORY_SUPPLY_PACKAGE = Object.freeze([
  Object.freeze({ itemId: 'blessed_scroll', name: '축복의 강화 서', qty: 2, bound: false }),
  Object.freeze({ itemId: 'soul_bond_stone', name: '영혼 결속석', qty: 10, bound: false }),
  Object.freeze({ itemId: 'holy_water', name: '정화의 성수', qty: 8, bound: false }),
  Object.freeze({ itemId: 'whisper_return_scroll', name: '속삭임 귀환 서', qty: 10, bound: false })
]);

export const ZERO_SANCTUARY_HOLDER_AURA = Object.freeze({
  active: false,
  maxHpBonusRate: 0,
  maxHpBonusPct: 0,
  bossDamageReduction: 0,
  telegraphDamageReduction: 0,
  bossDamageReductionPct: 0,
  shopDiscountBps: 10000,
  shopDiscountPct: 0
});

function toNonNegNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function toNonNegInt(v) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function isValidSanctuaryCycleId(cycleId) {
  return typeof cycleId === 'string' && /^sw_-?\d+$/.test(cycleId.trim());
}

export function parseSanctuaryCycleIndex(cycleId) {
  if (!isValidSanctuaryCycleId(cycleId)) return null;
  const parsed = Number(cycleId.trim().slice(3));
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * UTC 타임스탬프(nowMs)만으로 패킷 0건 결정론적 각인전 회차·위상을 계산한다.
 * SQL get_sanctuary_war_state(p_now) 함수와 정수 초 단위 경계가 1:1 일치한다.
 */
export function resolveSanctuaryWarClock(nowMs = Date.now()) {
  const numNow = Number(nowMs);
  const safeNowMs = Number.isFinite(numNow) ? Math.floor(numNow) : 0;
  const epochSec = Math.floor(safeNowMs / 1000);
  const cycleIndex = Math.floor(epochSec / SANCTUARY_WAR_CYCLE_SEC);
  const cycleId = `sw_${cycleIndex}`;

  const cycleStartMs = cycleIndex * SANCTUARY_WAR_CYCLE_MS;
  const elapsedMs = safeNowMs - cycleStartMs;
  const activeEndMs = cycleStartMs + SANCTUARY_WAR_ACTIVE_MS;
  const cooldownEndMs = activeEndMs + SANCTUARY_WAR_COOLDOWN_MS;
  const cycleEndMs = cycleStartMs + SANCTUARY_WAR_CYCLE_MS;
  const holderUntilMs = cycleEndMs + SANCTUARY_WAR_ACTIVE_MS;

  let phaseId = SANCTUARY_WAR_PHASES.STANDBY;
  let phaseDurationMs = SANCTUARY_WAR_STANDBY_MS;
  let phaseElapsedMs = 0;
  let remainingPhaseMs = 0;

  if (elapsedMs < SANCTUARY_WAR_ACTIVE_MS) {
    phaseId = SANCTUARY_WAR_PHASES.ACTIVE;
    phaseDurationMs = SANCTUARY_WAR_ACTIVE_MS;
    phaseElapsedMs = elapsedMs;
    remainingPhaseMs = activeEndMs - safeNowMs;
  } else if (elapsedMs < SANCTUARY_WAR_ACTIVE_MS + SANCTUARY_WAR_COOLDOWN_MS) {
    phaseId = SANCTUARY_WAR_PHASES.COOLDOWN;
    phaseDurationMs = SANCTUARY_WAR_COOLDOWN_MS;
    phaseElapsedMs = elapsedMs - SANCTUARY_WAR_ACTIVE_MS;
    remainingPhaseMs = cooldownEndMs - safeNowMs;
  } else {
    phaseId = SANCTUARY_WAR_PHASES.STANDBY;
    phaseDurationMs = SANCTUARY_WAR_STANDBY_MS;
    phaseElapsedMs = elapsedMs - SANCTUARY_WAR_ACTIVE_MS - SANCTUARY_WAR_COOLDOWN_MS;
    remainingPhaseMs = cycleEndMs - safeNowMs;
  }

  const nextActiveAtMs = cycleEndMs;
  const nextActiveRemainingMs = Math.max(0, nextActiveAtMs - safeNowMs);
  const phaseProgress =
    phaseDurationMs > 0
      ? Number(Math.max(0, Math.min(1, phaseElapsedMs / phaseDurationMs)).toFixed(4))
      : 0;

  return Object.freeze({
    cycleId,
    cycleIndex,
    phaseId,
    label: SANCTUARY_WAR_PHASE_LABELS[phaseId] || SANCTUARY_WAR_PHASE_LABELS.standby,
    isWarActive: phaseId === SANCTUARY_WAR_PHASES.ACTIVE,
    isCooldown: phaseId === SANCTUARY_WAR_PHASES.COOLDOWN,
    isStandby: phaseId === SANCTUARY_WAR_PHASES.STANDBY,
    canSubmitScore: phaseId === SANCTUARY_WAR_PHASES.ACTIVE,
    canImprint:
      phaseId === SANCTUARY_WAR_PHASES.ACTIVE || phaseId === SANCTUARY_WAR_PHASES.COOLDOWN,
    nowMs: safeNowMs,
    cycleStartMs,
    activeEndMs,
    cooldownEndMs,
    cycleEndMs,
    holderUntilMs,
    elapsedMs,
    phaseElapsedMs,
    phaseDurationMs,
    phaseProgress,
    remainingPhaseMs: Math.max(0, remainingPhaseMs),
    remainingPhaseSec: Math.max(0, Math.ceil(remainingPhaseMs / 1000)),
    nextActiveAtMs,
    nextActiveRemainingMs,
    nextActiveRemainingSec: Math.max(0, Math.ceil(nextActiveRemainingMs / 1000))
  });
}

export function normalizeSanctuaryAltar(altar = null) {
  if (!altar || typeof altar !== 'object') return SANCTUARY_ALTAR_DEFAULT;
  const x = Number(altar.x);
  const y = Number(altar.y);
  const radius = Number(altar.radius);
  return {
    id: String(altar.id || SANCTUARY_ALTAR_DEFAULT.id),
    name: String(altar.name || SANCTUARY_ALTAR_DEFAULT.name),
    x: Number.isFinite(x) ? x : SANCTUARY_ALTAR_DEFAULT.x,
    y: Number.isFinite(y) ? y : SANCTUARY_ALTAR_DEFAULT.y,
    radius: Number.isFinite(radius) && radius > 0 ? radius : SANCTUARY_ALTAR_DEFAULT.radius
  };
}

export function calcDistanceToSanctuaryAltar(x, y, altar = SANCTUARY_ALTAR_DEFAULT) {
  const px = Number(x);
  const py = Number(y);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return Infinity;
  const norm = normalizeSanctuaryAltar(altar);
  return Math.hypot(px - norm.x, py - norm.y);
}

export function isWithinSanctuaryAltar(x, y, altar = SANCTUARY_ALTAR_DEFAULT) {
  const norm = normalizeSanctuaryAltar(altar);
  const dist = calcDistanceToSanctuaryAltar(x, y, norm);
  return Number.isFinite(dist) && dist <= norm.radius + 1e-6;
}

export function clampSanctuaryBatchScore(rawScore, batchCap = SANCTUARY_SCORE_BATCH_CAP) {
  const cap = Math.max(1, toNonNegInt(batchCap) || SANCTUARY_SCORE_BATCH_CAP);
  const rounded = Math.round(toNonNegNumber(rawScore));
  return Math.max(0, Math.min(cap, rounded));
}

/**
 * 성소 각인전 기여도 점수 산식 (SSOT)
 * - active 시간대에 결의단 소속 캐릭터가 결의의 성소(sanctuary_citadel)에서 수행한
 *   ① 수호 몬스터·성물 수호자 아르콘 타격/처치
 *   ② 전방 방어/피격/어그로/반격 (철갑기사 가중치 1.4x + 전방 교전 하한 보장)
 *   ③ 중앙 각인의 제단(반경 3.5타일) 점유 유지
 *   ④ 타 결의단원 제압
 *   기여를 합산하고 단일 배치 상한(SANCTUARY_SCORE_BATCH_CAP)으로 클램프한다.
 */
export function computeSanctuaryContribution({
  phaseId = SANCTUARY_WAR_PHASES.ACTIVE,
  clock = null,
  mapId = SANCTUARY_CITADEL_MAP_ID,
  guildId = null,
  classId = 'knight',
  monsterDamage = 0,
  monsterKills = 0,
  bossDamage = 0,
  bossKills = 0,
  damageTaken = 0,
  mitigatedDamage = 0,
  aggroPoints = 0,
  counterHits = 0,
  altarHoldSec = 0,
  pvpKills = 0,
  pvpDamage = 0,
  referenceDealerScore = 0,
  batchCap = SANCTUARY_SCORE_BATCH_CAP
} = {}) {
  const effectivePhase = String(clock?.phaseId || phaseId || '').trim().toLowerCase();
  const cleanMap = String(mapId || '').trim();
  const cleanGuild = String(guildId || '').trim();
  const cleanClass = String(classId || 'knight').trim().toLowerCase();
  const isTankClass = SANCTUARY_TANK_CLASS_IDS.includes(cleanClass);

  const zeroResult = (reason) => ({
    eligible: false,
    reason,
    isTankClass,
    tankFloorApplied: false,
    rawScore: 0,
    score: 0,
    capped: false,
    batchCap: Math.max(1, toNonNegInt(batchCap) || SANCTUARY_SCORE_BATCH_CAP),
    breakdown: {
      offenseScore: 0,
      defenseScore: 0,
      altarScore: 0,
      pvpScore: 0
    }
  });

  if (effectivePhase !== SANCTUARY_WAR_PHASES.ACTIVE) {
    return zeroResult('WAR_NOT_ACTIVE');
  }
  if (cleanMap !== SANCTUARY_CITADEL_MAP_ID) {
    return zeroResult('OUTSIDE_SANCTUARY');
  }
  if (!cleanGuild) {
    return zeroResult('NO_GUILD');
  }

  const mDmg = toNonNegNumber(monsterDamage);
  const mKills = toNonNegInt(monsterKills);
  const bDmg = toNonNegNumber(bossDamage);
  const bKills = toNonNegInt(bossKills);
  const taken = toNonNegNumber(damageTaken);
  const mitigated = toNonNegNumber(mitigatedDamage);
  const aggro = toNonNegNumber(aggroPoints);
  const counters = toNonNegInt(counterHits);
  const holdSec = toNonNegNumber(altarHoldSec);
  const pKills = toNonNegInt(pvpKills);
  const pDmg = toNonNegNumber(pvpDamage);

  // ① 수호 몬스터·성물 수호자 아르콘 타격/처치 점수
  const offenseScore =
    Math.floor(mDmg / 180) +
    mKills * 18 +
    Math.floor(bDmg / 120) +
    bKills * 220;

  // ② 전방 피격·방어·어그로 기여 점수 (철갑기사 1.4x 가중치)
  const baseDefenseRaw =
    (taken * 1.8 + mitigated * 1.5 + aggro * 0.9) / 125 + counters * 9;
  let defenseScore = Math.floor(
    baseDefenseRaw * (isTankClass ? SANCTUARY_TANK_DEFENSE_MULT : 1.0)
  );

  // ③ 중앙 각인의 제단(반경 3.5타일) 점유 유지 점수 (전방 피격 탱커 점유 시 +25% 수호 보너스)
  const tankAltarFrontline = isTankClass && holdSec > 0 && (taken > 0 || aggro > 0 || counters > 0);
  const altarRatePerSec = tankAltarFrontline ? 5 : 4;
  const altarScore = Math.floor(holdSec * altarRatePerSec);

  // ④ 타 결의단원 제압 점수
  const pvpScore = pKills * 65 + Math.floor(pDmg / 95);

  let rawScore = offenseScore + defenseScore + altarScore + pvpScore;
  let tankFloorApplied = false;

  // partySynergy.js 철학: 실제 전방 교전(피격·어그로·반격)을 수행한 철갑기사는 기준 딜러 대비 최소 기여 하한 보장
  const hasFrontlineTankEngagement =
    isTankClass && (taken > 0 || mitigated > 0 || aggro > 0 || counters > 0);
  if (hasFrontlineTankEngagement) {
    const refPool = Math.max(toNonNegNumber(referenceDealerScore), offenseScore + defenseScore);
    const minFrontlineFloor = Math.max(
      12,
      Math.ceil(refPool * SANCTUARY_TANK_FLOOR_RATIO)
    );
    if (offenseScore + defenseScore < minFrontlineFloor) {
      const boost = minFrontlineFloor - (offenseScore + defenseScore);
      defenseScore += boost;
      rawScore += boost;
      tankFloorApplied = true;
    }
  }

  const effectiveCap = Math.max(1, toNonNegInt(batchCap) || SANCTUARY_SCORE_BATCH_CAP);
  const score = clampSanctuaryBatchScore(rawScore, effectiveCap);

  return {
    eligible: true,
    reason: null,
    isTankClass,
    tankFloorApplied,
    rawScore,
    score,
    capped: rawScore > score,
    batchCap: effectiveCap,
    breakdown: {
      offenseScore,
      defenseScore,
      altarScore,
      pvpScore
    }
  };
}

/**
 * 결의의 성소 공식 각인전 교전 여부 판정 (C5 성향 하락·현상금·성소 속박 면책 SSOT)
 * - 오직 sanctuary_citadel 맵 + active 위상 + 서로 다른 결의단 소속 캐릭터 간 교전일 때만 true
 * - 비각인전 시간대(standby/cooldown), 무소속 유저 개입, 일반 사냥터는 false(기존 C5 규칙 유지)
 */
export function isSanctuaryOfficialWarPvp({
  mapId = '',
  phaseId = '',
  nowMs = null,
  attackerGuildId = null,
  targetGuildId = null
} = {}) {
  const cleanMap = String(mapId || '').trim();
  if (cleanMap !== SANCTUARY_CITADEL_MAP_ID) return false;

  const resolvedPhase = phaseId
    ? String(phaseId).trim().toLowerCase()
    : Number.isFinite(Number(nowMs))
      ? resolveSanctuaryWarClock(Number(nowMs)).phaseId
      : '';
  if (resolvedPhase !== SANCTUARY_WAR_PHASES.ACTIVE) return false;

  const attGuild = String(attackerGuildId || '').trim();
  const tgtGuild = String(targetGuildId || '').trim();
  if (!attGuild || !tgtGuild) return false;
  if (attGuild === tgtGuild) return false;

  return true;
}

/**
 * 성소 수호 결의단 보유 활성 여부 판정
 */
export function isSanctuaryHolderActive({
  guildId = null,
  holderGuildId = null,
  holderUntil = null,
  nowMs = Date.now(),
  isSanctuaryHolder = undefined
} = {}) {
  const safeNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();

  if (holderUntil !== null && holderUntil !== undefined && holderUntil !== '') {
    const untilMs =
      typeof holderUntil === 'number' ? holderUntil : Date.parse(String(holderUntil));
    if (Number.isFinite(untilMs) && untilMs <= safeNow) {
      return false;
    }
  }

  if (typeof isSanctuaryHolder === 'boolean') {
    return isSanctuaryHolder;
  }

  const myGuild = String(guildId || '').trim();
  const curHolder = String(holderGuildId || '').trim();
  if (!myGuild || !curHolder) return false;
  return myGuild === curHolder;
}

/**
 * 성소 수호의 축복 전투 오라 산출
 * - 최대 HP +3%
 * - 보스 타격 및 예고 장판 피해 -4%
 */
export function computeSanctuaryHolderAura(isSanctuaryHolder = false) {
  if (!isSanctuaryHolder) return ZERO_SANCTUARY_HOLDER_AURA;
  return Object.freeze({
    active: true,
    maxHpBonusRate: SANCTUARY_HOLDER_MAX_HP_BONUS_RATE,
    maxHpBonusPct: Math.round(SANCTUARY_HOLDER_MAX_HP_BONUS_RATE * 100),
    bossDamageReduction: SANCTUARY_HOLDER_BOSS_DAMAGE_REDUCTION,
    telegraphDamageReduction: SANCTUARY_HOLDER_BOSS_DAMAGE_REDUCTION,
    bossDamageReductionPct: Math.round(SANCTUARY_HOLDER_BOSS_DAMAGE_REDUCTION * 100),
    shopDiscountBps: SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS,
    shopDiscountPct: SANCTUARY_HOLDER_SHOP_DISCOUNT_PCT
  });
}

export function applySanctuaryHolderMaxHp(baseMaxHp, isSanctuaryHolder = false) {
  const base = Math.max(1, Math.floor(Number(baseMaxHp) || 1));
  if (!isSanctuaryHolder) return base;
  return Math.max(1, Math.floor(base * (1 + SANCTUARY_HOLDER_MAX_HP_BONUS_RATE)));
}

export function applySanctuaryHolderBossDamageReduction(
  incomingDamage,
  isSanctuaryHolder = false,
  { isBoss = false, isTelegraph = false } = {}
) {
  const dmg = Math.max(0, Math.floor(Number(incomingDamage) || 0));
  if (dmg <= 0 || !isSanctuaryHolder || (!isBoss && !isTelegraph)) {
    return dmg;
  }
  return Math.max(1, Math.round(dmg * (1 - SANCTUARY_HOLDER_BOSS_DAMAGE_REDUCTION)));
}

/**
 * [성소 각인 확정] 실행 가능 여부 순수 판정 (결의단 UI 버튼 활성 및 RPC 사전 검증 공용)
 */
export function evaluateSanctuaryImprintEligibility({
  phaseId = '',
  clock = null,
  mapId = '',
  x = NaN,
  y = NaN,
  altar = SANCTUARY_ALTAR_DEFAULT,
  guildId = null,
  myGuildRole = null,
  guildCycleId = null,
  currentCycleId = null,
  guildScore = 0,
  topGuildId = null,
  rewardCycleId = null,
  minScore = SANCTUARY_MIN_IMPRINT_SCORE
} = {}) {
  const resolvedClock = clock || null;
  const effectivePhase = String(resolvedClock?.phaseId || phaseId || '').trim().toLowerCase();
  const effectiveCycleId = String(resolvedClock?.cycleId || currentCycleId || '').trim();
  const cleanGuildId = String(guildId || '').trim();
  const role = String(myGuildRole || '').trim().toLowerCase();
  const hasRolePermission = role === 'leader' || role === 'master' || role === 'officer';
  const normAltar = normalizeSanctuaryAltar(altar);
  const inSanctuaryMap = String(mapId || '').trim() === SANCTUARY_CITADEL_MAP_ID;
  const distToAltar = inSanctuaryMap ? calcDistanceToSanctuaryAltar(x, y, normAltar) : Infinity;
  const onAltar = inSanctuaryMap && distToAltar <= normAltar.radius + 1e-6;

  const effectiveScore =
    guildCycleId && effectiveCycleId && String(guildCycleId).trim() !== effectiveCycleId
      ? 0
      : toNonNegInt(guildScore);
  const reqScore = Math.max(1, toNonNegInt(minScore) || SANCTUARY_MIN_IMPRINT_SCORE);
  const cleanTopGuildId = String(topGuildId || '').trim();
  const isTopGuild =
    Boolean(cleanGuildId) &&
    effectiveScore >= reqScore &&
    (!cleanTopGuildId || cleanTopGuildId === cleanGuildId);
  const alreadyImprintedThisCycle =
    Boolean(effectiveCycleId) && String(rewardCycleId || '').trim() === effectiveCycleId;

  const build = (canImprint, code, reason) => ({
    canImprint,
    code,
    reason,
    phaseId: effectivePhase,
    cycleId: effectiveCycleId,
    inSanctuaryMap,
    onAltar,
    distanceToAltar: Number.isFinite(distToAltar) ? Number(distToAltar.toFixed(2)) : null,
    altarRadius: normAltar.radius,
    currentScore: effectiveScore,
    requiredScore: reqScore,
    isTopGuild,
    hasRolePermission,
    alreadyImprintedThisCycle
  });

  if (!cleanGuildId) {
    return build(false, 'NO_GUILD', '소속된 결의단이 없습니다.');
  }
  if (!hasRolePermission) {
    return build(false, 'INSUFFICIENT_ROLE', '결의단장 또는 간부만 각인의 제단에 성물을 각인할 수 있습니다.');
  }
  if (
    effectivePhase !== SANCTUARY_WAR_PHASES.ACTIVE &&
    effectivePhase !== SANCTUARY_WAR_PHASES.COOLDOWN
  ) {
    return build(false, 'WAR_NOT_OPEN', '성소 각인전 진행 또는 정산 시간에만 각인할 수 있습니다.');
  }
  if (alreadyImprintedThisCycle) {
    return build(false, 'ALREADY_IMPRINTED_CYCLE', '이번 회차 성소 각인이 이미 확정되었습니다.');
  }
  if (!inSanctuaryMap || !onAltar) {
    return build(
      false,
      'NOT_ON_ALTAR',
      `결의의 성소 중앙 [${normAltar.name}] 반경 ${normAltar.radius}타일 위에 위치해야 합니다.`
    );
  }
  if (effectiveScore < reqScore) {
    return build(
      false,
      'INSUFFICIENT_SCORE',
      `최소 요구 각인 점수(${reqScore.toLocaleString()}점)가 부족합니다. (현재 ${effectiveScore.toLocaleString()}점)`
    );
  }
  if (!isTopGuild) {
    return build(false, 'NOT_TOP_GUILD', '현재 회차 각인 점수 1위 결의단만 성소를 각인할 수 있습니다.');
  }

  return build(true, 'OK', null);
}

/**
 * 20초 시간창 기반 성소 각인 점수 배치 집계기 (타격마다 RPC 호출 금지)
 * - 20초 경과 시 또는 보스 처치 / 성소 각인 직전 / 맵 이탈 시 1회 배치 전송
 */
export function createSanctuaryScoreBatcher({
  windowMs = SANCTUARY_SCORE_BATCH_WINDOW_MS,
  batchCap = SANCTUARY_SCORE_BATCH_CAP,
  keyPrefix = 'swb',
  flushFn = null
} = {}) {
  const safeWindowMs = Math.max(1000, toNonNegInt(windowMs) || SANCTUARY_SCORE_BATCH_WINDOW_MS);
  const safeCap = Math.max(1, toNonNegInt(batchCap) || SANCTUARY_SCORE_BATCH_CAP);
  let seq = 0;
  let bucket = null;

  function makeEmptyBucket(cycleId, guildId, classId, nowMs) {
    return {
      cycleId,
      guildId,
      classId: classId || 'knight',
      firstQueuedAt: nowMs,
      monsterDamage: 0,
      monsterKills: 0,
      bossDamage: 0,
      bossKills: 0,
      damageTaken: 0,
      mitigatedDamage: 0,
      aggroPoints: 0,
      counterHits: 0,
      altarHoldSec: 0,
      pvpKills: 0,
      pvpDamage: 0
    };
  }

  function peekScore() {
    if (!bucket) return 0;
    const res = computeSanctuaryContribution({
      phaseId: SANCTUARY_WAR_PHASES.ACTIVE,
      mapId: SANCTUARY_CITADEL_MAP_ID,
      guildId: bucket.guildId,
      classId: bucket.classId,
      monsterDamage: bucket.monsterDamage,
      monsterKills: bucket.monsterKills,
      bossDamage: bucket.bossDamage,
      bossKills: bucket.bossKills,
      damageTaken: bucket.damageTaken,
      mitigatedDamage: bucket.mitigatedDamage,
      aggroPoints: bucket.aggroPoints,
      counterHits: bucket.counterHits,
      altarHoldSec: bucket.altarHoldSec,
      pvpKills: bucket.pvpKills,
      pvpDamage: bucket.pvpDamage,
      batchCap: safeCap
    });
    return res.score;
  }

  async function flush(reason = 'WINDOW', nowMs = Date.now()) {
    if (!bucket) return null;
    const snap = bucket;
    bucket = null;

    const evalRes = computeSanctuaryContribution({
      phaseId: SANCTUARY_WAR_PHASES.ACTIVE,
      mapId: SANCTUARY_CITADEL_MAP_ID,
      guildId: snap.guildId,
      classId: snap.classId,
      monsterDamage: snap.monsterDamage,
      monsterKills: snap.monsterKills,
      bossDamage: snap.bossDamage,
      bossKills: snap.bossKills,
      damageTaken: snap.damageTaken,
      mitigatedDamage: snap.mitigatedDamage,
      aggroPoints: snap.aggroPoints,
      counterHits: snap.counterHits,
      altarHoldSec: snap.altarHoldSec,
      pvpKills: snap.pvpKills,
      pvpDamage: snap.pvpDamage,
      batchCap: safeCap
    });

    if (!evalRes.eligible || evalRes.score <= 0) {
      return null;
    }

    seq += 1;
    const prefix = typeof keyPrefix === 'function' ? String(keyPrefix() || 'swb') : String(keyPrefix || 'swb');
    const batchKey = `${prefix}_${snap.cycleId}_b${seq}`;
    const payload = {
      cycleId: snap.cycleId,
      guildId: snap.guildId,
      scoreDelta: evalRes.score,
      rawScore: evalRes.rawScore,
      capped: evalRes.capped,
      breakdown: evalRes.breakdown,
      tankFloorApplied: evalRes.tankFloorApplied,
      batchKey,
      seq,
      reason,
      flushedAt: nowMs
    };

    if (typeof flushFn === 'function') {
      return flushFn(payload);
    }
    return payload;
  }

  function record(event = {}, nowMs = Date.now()) {
    const cycleId = String(event.cycleId || '').trim();
    const guildId = String(event.guildId || '').trim();
    const phaseId = String(event.phaseId || SANCTUARY_WAR_PHASES.ACTIVE).trim().toLowerCase();
    const mapId = String(event.mapId || SANCTUARY_CITADEL_MAP_ID).trim();

    if (
      phaseId !== SANCTUARY_WAR_PHASES.ACTIVE ||
      mapId !== SANCTUARY_CITADEL_MAP_ID ||
      !cycleId ||
      !guildId
    ) {
      return { accepted: false, pendingScore: peekScore() };
    }

    // 회차나 소속 결의단이 바뀌었으면 이전 버킷은 폐기 후 새 회차 버킷 시작
    if (bucket && (bucket.cycleId !== cycleId || bucket.guildId !== guildId)) {
      bucket = null;
    }
    if (!bucket) {
      bucket = makeEmptyBucket(cycleId, guildId, event.classId, nowMs);
    } else if (event.classId) {
      bucket.classId = event.classId;
    }

    bucket.monsterDamage += toNonNegNumber(event.monsterDamage);
    bucket.monsterKills += toNonNegInt(event.monsterKills);
    bucket.bossDamage += toNonNegNumber(event.bossDamage);
    bucket.bossKills += toNonNegInt(event.bossKills);
    bucket.damageTaken += toNonNegNumber(event.damageTaken);
    bucket.mitigatedDamage += toNonNegNumber(event.mitigatedDamage);
    bucket.aggroPoints += toNonNegNumber(event.aggroPoints);
    bucket.counterHits += toNonNegInt(event.counterHits);
    bucket.altarHoldSec += toNonNegNumber(event.altarHoldSec);
    bucket.pvpKills += toNonNegInt(event.pvpKills);
    bucket.pvpDamage += toNonNegNumber(event.pvpDamage);

    return { accepted: true, pendingScore: peekScore() };
  }

  function tick(nowMs = Date.now()) {
    if (!bucket) return null;
    const pending = peekScore();
    if (pending >= safeCap) {
      return flush('CAP_REACHED', nowMs);
    }
    if (nowMs - bucket.firstQueuedAt >= safeWindowMs) {
      if (pending <= 0) {
        bucket = null;
        return null;
      }
      return flush('WINDOW_ELAPSED', nowMs);
    }
    return null;
  }

  function clear() {
    bucket = null;
  }

  return {
    record,
    tick,
    flush,
    peekScore,
    hasPending: () => peekScore() > 0,
    clear
  };
}
