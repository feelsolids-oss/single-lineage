/* ==========================================================================
   alignment.js - 발트라 연대기 5단계 성향·실효 보너스·상점 할증·무인플레이션 현상금·속죄 순수 규칙 (SSOT)
   - DOM / Canvas / 네트워크 의존성 0건
   - 클라이언트(rules.js / shopPurchase.js / combat.js / UI) 및 공유 Supabase SQL 수식과 1:1 일치
   ========================================================================== */

import { MAX_LEVEL, isMaxLevel, calcExpNeeded } from './levelCurve.js';
import {
  SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS,
  SANCTUARY_HOLDER_SHOP_DISCOUNT_PCT,
  isSanctuaryOfficialWarPvp
} from './sanctuaryWar.js';

export const ALIGNMENT_MIN = 0;
export const ALIGNMENT_MAX = 1000;
export const ALIGNMENT_DEFAULT = 500;

// 하위 호환 3분류 경계 (0..299 혼돈 / 300..699 중립 / 700..1000 질서)
export const ALIGNMENT_CHAOTIC_MAX = 299;
export const ALIGNMENT_NEUTRAL_MIN = 300;
export const ALIGNMENT_NEUTRAL_MAX = 699;
export const ALIGNMENT_LAWFUL_MIN = 700;

// 5단계 세분화 경계
export const ALIGNMENT_DEEP_CHAOS_MAX = 149; // 0..149   심연의 혼돈
export const ALIGNMENT_CHAOS_MIN = 150;      // 150..299 혼돈
export const ALIGNMENT_CHAOS_MAX = 299;
export const ALIGNMENT_ORDER_MIN = 700;      // 700..849 질서
export const ALIGNMENT_ORDER_MAX = 849;
export const ALIGNMENT_DEEP_ORDER_MIN = 850; // 850..1000 고결한 질서

// 초보자 사망 경험치 보호 상한 (Lv.1~10 사망 경험치 페널티 0%, 레벨 다운 없음, 현상금 징수 0)
export const ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL = 10;

// PvP 반복 처치 어뷰징 차단 쿨다운 (동일 공격자-피격자 10분)
export const CHAOS_BOUNTY_REPEAT_WINDOW_SEC = 600;
export const CHAOS_BOUNTY_REPEAT_WINDOW_MS = CHAOS_BOUNTY_REPEAT_WINDOW_SEC * 1000;
export const CHAOS_BOUNTY_TAX_BURN_BPS = 2000; // 20% 세금 영구 소각
export const CHAOS_BOUNTY_PAYOUT_BPS = 8000;   // 80% 처치자 지급

// 속죄 기원(Sanctuary Atonement) 상수 — 속삭임 섬에서 혼돈/심연의 혼돈만 중립 경계(300)까지 회복 가능
export const ATONEMENT_SANCTUARY_MAP_ID = 'whisper_isle';
export const ATONEMENT_NEUTRAL_CAP_SCORE = ALIGNMENT_NEUTRAL_MIN; // 300 (중립 진입 경계, 질서 매수 불가)
export const ATONEMENT_POINTS_PER_STEP = 25;
export const ATONEMENT_CRONIA_PER_POINT = 50; // 1단계(+25점) = 1,250 크로니아 소각 (최대 300점 = 15,000 크로니아)
export const ATONEMENT_MAX_STEPS = 12;

export const ALIGNMENT_GRADES_5 = Object.freeze({
  DEEP_ORDER: 'deep_order',
  ORDER: 'order',
  NEUTRAL: 'neutral',
  CHAOS: 'chaos',
  DEEP_CHAOS: 'deep_chaos'
});

// 32색 고정 팔레트(VALTRA_PALETTE_32) 내 키만 참조하는 등급별 메타데이터
export const ALIGNMENT_GRADE_SPECS = Object.freeze({
  deep_order: Object.freeze({
    id: 'deep_order',
    code: 'DO',
    legacyTier: 'lawful',
    group: 'order',
    label: '고결한 질서',
    minScore: ALIGNMENT_DEEP_ORDER_MIN,
    maxScore: ALIGNMENT_MAX,
    deathExpLossBps: 200, // 2.0%
    deathExpLossRate: 0.02,
    potionHealBonusBps: 800, // +8%
    potionHealBonusRate: 0.08,
    pvpDamageBps: 10000, // 1.00x
    pvpDamageMult: 1.0,
    pveDamageMult: 1.0,
    shopSurchargeBps: 10000, // 1.00x
    shopSurchargeMult: 1.0,
    shopSurchargePct: 0,
    sanctuaryShackleSec: 0,
    bountyCollectBps: 0,
    bountyCollectRate: 0,
    bountyCap: 0,
    nameplatePaletteKey: 'arcane_azure',
    nameplateSubPaletteKey: 'steel_gleam',
    hasBountyMark: false
  }),
  order: Object.freeze({
    id: 'order',
    code: 'OR',
    legacyTier: 'lawful',
    group: 'order',
    label: '질서',
    minScore: ALIGNMENT_ORDER_MIN,
    maxScore: ALIGNMENT_ORDER_MAX,
    deathExpLossBps: 350, // 3.5%
    deathExpLossRate: 0.035,
    potionHealBonusBps: 400, // +4%
    potionHealBonusRate: 0.04,
    pvpDamageBps: 10000, // 1.00x
    pvpDamageMult: 1.0,
    pveDamageMult: 1.0,
    shopSurchargeBps: 10000, // 1.00x
    shopSurchargeMult: 1.0,
    shopSurchargePct: 0,
    sanctuaryShackleSec: 0,
    bountyCollectBps: 0,
    bountyCollectRate: 0,
    bountyCap: 0,
    nameplatePaletteKey: 'steel_gleam',
    nameplateSubPaletteKey: 'arcane_azure',
    hasBountyMark: false
  }),
  neutral: Object.freeze({
    id: 'neutral',
    code: 'NE',
    legacyTier: 'neutral',
    group: 'neutral',
    label: '중립',
    minScore: ALIGNMENT_NEUTRAL_MIN,
    maxScore: ALIGNMENT_NEUTRAL_MAX,
    deathExpLossBps: 500, // 5.0%
    deathExpLossRate: 0.05,
    potionHealBonusBps: 0,
    potionHealBonusRate: 0,
    pvpDamageBps: 10000, // 1.00x
    pvpDamageMult: 1.0,
    pveDamageMult: 1.0,
    shopSurchargeBps: 10000, // 1.00x
    shopSurchargeMult: 1.0,
    shopSurchargePct: 0,
    sanctuaryShackleSec: 0,
    bountyCollectBps: 0,
    bountyCollectRate: 0,
    bountyCap: 0,
    nameplatePaletteKey: 'holy_ivory',
    nameplateSubPaletteKey: 'bone_parchment',
    hasBountyMark: false
  }),
  chaos: Object.freeze({
    id: 'chaos',
    code: 'CH',
    legacyTier: 'chaotic',
    group: 'chaos',
    label: '혼돈',
    minScore: ALIGNMENT_CHAOS_MIN,
    maxScore: ALIGNMENT_CHAOS_MAX,
    deathExpLossBps: 650, // 6.5%
    deathExpLossRate: 0.065,
    potionHealBonusBps: 0,
    potionHealBonusRate: 0,
    pvpDamageBps: 10600, // +6% (대인 공격 한정)
    pvpDamageMult: 1.06,
    pveDamageMult: 1.0,
    shopSurchargeBps: 12000, // 1.20x (+20%)
    shopSurchargeMult: 1.2,
    shopSurchargePct: 20,
    sanctuaryShackleSec: 15,
    bountyCollectBps: 300, // 3%
    bountyCollectRate: 0.03,
    bountyCap: 3000,
    nameplatePaletteKey: 'blood_scarlet',
    nameplateSubPaletteKey: 'blood_crimson',
    hasBountyMark: true
  }),
  deep_chaos: Object.freeze({
    id: 'deep_chaos',
    code: 'DC',
    legacyTier: 'chaotic',
    group: 'chaos',
    label: '심연의 혼돈',
    minScore: ALIGNMENT_MIN,
    maxScore: ALIGNMENT_DEEP_CHAOS_MAX,
    deathExpLossBps: 800, // 8.0%
    deathExpLossRate: 0.08,
    potionHealBonusBps: 0,
    potionHealBonusRate: 0,
    pvpDamageBps: 11000, // +10% (대인 공격 한정)
    pvpDamageMult: 1.1,
    pveDamageMult: 1.0,
    shopSurchargeBps: 13500, // 1.35x (+35%)
    shopSurchargeMult: 1.35,
    shopSurchargePct: 35,
    sanctuaryShackleSec: 25,
    bountyCollectBps: 500, // 5%
    bountyCollectRate: 0.05,
    bountyCap: 6000,
    nameplatePaletteKey: 'blood_scarlet',
    nameplateSubPaletteKey: 'blood_crimson',
    hasBountyMark: true
  })
});

const CODE_TO_GRADE = Object.freeze({
  DO: 'deep_order',
  OR: 'order',
  NE: 'neutral',
  CH: 'chaos',
  DC: 'deep_chaos'
});

export function clampAlignment(score) {
  if (score === null || score === undefined || score === '') {
    return ALIGNMENT_DEFAULT;
  }
  const num = Number(score);
  if (Number.isNaN(num)) {
    return ALIGNMENT_DEFAULT;
  }
  if (num === -Infinity) return ALIGNMENT_MIN;
  if (num === Infinity) return ALIGNMENT_MAX;
  return Math.max(ALIGNMENT_MIN, Math.min(ALIGNMENT_MAX, Math.round(num)));
}

/**
 * 하위 호환 3분류('chaotic' | 'neutral' | 'lawful')
 */
export function getAlignmentTier(score) {
  const v = clampAlignment(score);
  if (v <= ALIGNMENT_CHAOTIC_MAX) return 'chaotic';
  if (v >= ALIGNMENT_LAWFUL_MIN) return 'lawful';
  return 'neutral';
}

/**
 * 5단계 성향 등급 ID('deep_order' | 'order' | 'neutral' | 'chaos' | 'deep_chaos')
 */
export function getAlignmentGrade5(score) {
  const v = clampAlignment(score);
  if (v <= ALIGNMENT_DEEP_CHAOS_MAX) return ALIGNMENT_GRADES_5.DEEP_CHAOS;
  if (v <= ALIGNMENT_CHAOS_MAX) return ALIGNMENT_GRADES_5.CHAOS;
  if (v < ALIGNMENT_ORDER_MIN) return ALIGNMENT_GRADES_5.NEUTRAL;
  if (v <= ALIGNMENT_ORDER_MAX) return ALIGNMENT_GRADES_5.ORDER;
  return ALIGNMENT_GRADES_5.DEEP_ORDER;
}

export function getAlignmentSpec(scoreOrGrade) {
  if (typeof scoreOrGrade === 'string') {
    const trimmed = scoreOrGrade.trim();
    if (ALIGNMENT_GRADE_SPECS[trimmed]) return ALIGNMENT_GRADE_SPECS[trimmed];
    const fromCode = CODE_TO_GRADE[trimmed.toUpperCase()];
    if (fromCode && ALIGNMENT_GRADE_SPECS[fromCode]) return ALIGNMENT_GRADE_SPECS[fromCode];
  }
  return ALIGNMENT_GRADE_SPECS[getAlignmentGrade5(scoreOrGrade)];
}

export function getAlignmentLabel(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).label;
}

export function encodeAlignmentPresenceCode(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).code;
}

export function decodeAlignmentPresenceGrade(codeOrScore) {
  if (typeof codeOrScore === 'string') {
    const trimmed = codeOrScore.trim();
    if (ALIGNMENT_GRADE_SPECS[trimmed]) return trimmed;
    const upper = trimmed.toUpperCase();
    if (CODE_TO_GRADE[upper]) return CODE_TO_GRADE[upper];
    if (trimmed.length > 0) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return getAlignmentGrade5(parsed);
    }
    return ALIGNMENT_GRADES_5.NEUTRAL;
  }
  if (typeof codeOrScore === 'number' && Number.isFinite(codeOrScore)) {
    return getAlignmentGrade5(codeOrScore);
  }
  return ALIGNMENT_GRADES_5.NEUTRAL;
}

export function isChaosAlignment(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).group === 'chaos';
}

export function isOrderAlignment(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).group === 'order';
}

export function getAlignmentDeathExpLossRate(scoreOrGrade, level = 11) {
  const safeLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  if (safeLv <= ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL || isMaxLevel(safeLv)) return 0;
  return getAlignmentSpec(scoreOrGrade).deathExpLossRate;
}

export function getAlignmentDeathExpLossBps(scoreOrGrade, level = 11) {
  const safeLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  if (safeLv <= ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL || isMaxLevel(safeLv)) return 0;
  return getAlignmentSpec(scoreOrGrade).deathExpLossBps;
}

export function getAlignmentPotionHealBonusRate(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).potionHealBonusRate;
}

export function getAlignmentPvpDamageMultiplier(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).pvpDamageMult;
}

export function getAlignmentPvpDamageBps(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).pvpDamageBps;
}

export function getAlignmentPveDamageMultiplier(_scoreOrGrade) {
  // PvE(몬스터/보스) 대상 배율은 전 등급 1.0 고정 (sim-balance.mjs 밸런스 밴드 보호)
  return 1.0;
}

export function getAlignmentShopSurchargeMultiplier(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).shopSurchargeMult;
}

export function getAlignmentShopSurchargeBps(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).shopSurchargeBps;
}

export function getAlignmentShopSurchargePct(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).shopSurchargePct;
}

/**
 * 상점 단가 배율 판정 (C5 혼돈 할증 우선 + C7 성소 수호 결의단 비혼돈 5% 감면)
 * - 혼돈/심연의 혼돈(score < 300): 수호 결의단 소속이어도 감면 없이 +20% / +35% 할증 우선 적용
 * - 중립/질서/고결한 질서(score >= 300) + isSanctuaryHolder === true: 5% 감면(0.95x, 9500 bps)
 */
export function resolveShopPriceModifier(
  scoreOrGrade = ALIGNMENT_DEFAULT,
  { isSanctuaryHolder = false } = {}
) {
  const spec = getAlignmentSpec(scoreOrGrade);
  if (spec.group === 'chaos' || spec.shopSurchargeBps > 10000) {
    return {
      priceBps: spec.shopSurchargeBps,
      priceMult: spec.shopSurchargeMult,
      isSurcharged: spec.shopSurchargeBps > 10000,
      surchargeBps: spec.shopSurchargeBps,
      surchargeMult: spec.shopSurchargeMult,
      surchargePct: spec.shopSurchargePct,
      isDiscounted: false,
      discountBps: 10000,
      discountMult: 1.0,
      discountPct: 0
    };
  }
  if (Boolean(isSanctuaryHolder)) {
    return {
      priceBps: SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS,
      priceMult: SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS / 10000,
      isSurcharged: false,
      surchargeBps: 10000,
      surchargeMult: 1.0,
      surchargePct: 0,
      isDiscounted: true,
      discountBps: SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS,
      discountMult: SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS / 10000,
      discountPct: SANCTUARY_HOLDER_SHOP_DISCOUNT_PCT
    };
  }
  return {
    priceBps: 10000,
    priceMult: 1.0,
    isSurcharged: false,
    surchargeBps: 10000,
    surchargeMult: 1.0,
    surchargePct: 0,
    isDiscounted: false,
    discountBps: 10000,
    discountMult: 1.0,
    discountPct: 0
  };
}

/**
 * 상점 실효 단가 계산 (정수 basis-points 반올림 수식 — SQL bigint 연산과 100% 일치)
 * formula: floor((basePrice * priceBps + 5000) / 10000)
 */
export function calcShopEffectiveUnitPrice(
  baseUnitPrice,
  scoreOrGrade = ALIGNMENT_DEFAULT,
  options = null
) {
  const base = Math.max(0, Math.floor(Number(baseUnitPrice) || 0));
  if (base <= 0) return 0;
  const isHolder =
    typeof options === 'boolean'
      ? options
      : Boolean(options && typeof options === 'object' && options.isSanctuaryHolder);
  const mod = resolveShopPriceModifier(scoreOrGrade, { isSanctuaryHolder: isHolder });
  if (mod.priceBps === 10000) return base;
  return Math.max(1, Math.floor((base * mod.priceBps + 5000) / 10000));
}

export function calcShopSurchargedUnitPrice(
  baseUnitPrice,
  scoreOrGrade = ALIGNMENT_DEFAULT,
  options = null
) {
  return calcShopEffectiveUnitPrice(baseUnitPrice, scoreOrGrade, options);
}

export function calcShopSurchargedTotalCost(
  baseUnitPrice,
  qty = 1,
  scoreOrGrade = ALIGNMENT_DEFAULT,
  options = null
) {
  const safeQty = Math.max(0, Math.floor(Number(qty) || 0));
  if (safeQty <= 0) return 0;
  return calcShopEffectiveUnitPrice(baseUnitPrice, scoreOrGrade, options) * safeQty;
}

export function getSanctuaryShackleSeconds(scoreOrGrade) {
  return getAlignmentSpec(scoreOrGrade).sanctuaryShackleSec;
}

/**
 * 5단계 성향 기반 사망 경험치 차감 및 성소 속박 판정 (PvE · PvP 공통 SSOT)
 * - Lv.1~10 초보자 보호 0% 및 레벨 다운 없음(levelFloorExp=0) 유지
 * - Lv.11+: 고결한 질서 2.0% / 질서 3.5% / 중립 5.0% / 혼돈 6.5% / 심연의 혼돈 8.0%
 * - 장비 증발/드롭 없음
 */
export function calcAlignmentDeathPenalty({
  level = 1,
  currentExp = 0,
  expNeededForLevel = null,
  levelFloorExp = 0,
  alignmentScore = ALIGNMENT_DEFAULT,
  officialSanctuaryWarPvp = false,
  mapId = '',
  warPhaseId = '',
  attackerGuildId = null,
  targetGuildId = null
} = {}) {
  const safeLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  const safeExp = isMaxLevel(safeLv) ? 0 : Math.max(0, Math.floor(Number(currentExp) || 0));
  const floorExp = Math.max(0, Math.floor(Number(levelFloorExp) || 0));
  const score = clampAlignment(alignmentScore);
  const spec = getAlignmentSpec(score);
  const newbieProtected = safeLv <= ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL;
  const isOfficialWarPvp =
    Boolean(officialSanctuaryWarPvp) ||
    isSanctuaryOfficialWarPvp({
      mapId,
      phaseId: warPhaseId,
      attackerGuildId,
      targetGuildId
    });
  const effectiveShackleSec = isOfficialWarPvp ? 0 : spec.sanctuaryShackleSec;
  const expNeeded =
    Number.isFinite(Number(expNeededForLevel)) && Number(expNeededForLevel) > 0
      ? Math.floor(Number(expNeededForLevel))
      : calcExpNeeded(safeLv);

  if (newbieProtected || isMaxLevel(safeLv)) {
    return {
      level: safeLv,
      alignmentScore: score,
      grade: spec.id,
      gradeLabel: spec.label,
      tier: spec.legacyTier,
      newbieProtected,
      penaltyRate: 0,
      expLossRate: 0,
      lostExp: 0,
      expLost: 0,
      remainExp: safeExp,
      nextExp: safeExp,
      levelFloorExp: floorExp,
      sanctuaryShackleSec: effectiveShackleSec,
      isSanctuaryWarOfficialPvp: isOfficialWarPvp,
      canDropItem: false,
      maxItemDropSlots: 0,
      fallbackCurDropRate: 0
    };
  }

  const rawLoss = Math.floor((expNeeded * spec.deathExpLossBps) / 10000);
  const available = Math.max(0, safeExp - floorExp);
  const lostExp = Math.min(available, rawLoss);
  const remainExp = safeExp - lostExp;

  return {
    level: safeLv,
    alignmentScore: score,
    grade: spec.id,
    gradeLabel: spec.label,
    tier: spec.legacyTier,
    newbieProtected: false,
    penaltyRate: spec.deathExpLossRate,
    expLossRate: spec.deathExpLossRate,
    lostExp,
    expLost: lostExp,
    remainExp,
    nextExp: remainExp,
    levelFloorExp: floorExp,
    sanctuaryShackleSec: effectiveShackleSec,
    isSanctuaryWarOfficialPvp: isOfficialWarPvp,
    canDropItem: false,
    maxItemDropSlots: 0,
    fallbackCurDropRate: 0
  };
}

/**
 * 상태창/UI 표시용 성향 실효 효과 요약 객체
 */
export function getAlignmentEffectSummary(score, level = 11) {
  const clamped = clampAlignment(score);
  const spec = getAlignmentSpec(clamped);
  const safeLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  const newbieProtected = safeLv <= ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL;
  const effectiveDeathRate = newbieProtected || isMaxLevel(safeLv) ? 0 : spec.deathExpLossRate;

  return {
    score: clamped,
    grade: spec.id,
    code: spec.code,
    legacyTier: spec.legacyTier,
    group: spec.group,
    label: spec.label,
    newbieProtected,
    deathExpLossRate: effectiveDeathRate,
    deathExpLossPct: Number((effectiveDeathRate * 100).toFixed(1)),
    baseGradeDeathExpLossPct: Number((spec.deathExpLossRate * 100).toFixed(1)),
    potionHealBonusRate: spec.potionHealBonusRate,
    potionHealBonusPct: Math.round(spec.potionHealBonusRate * 100),
    pvpDamageMult: spec.pvpDamageMult,
    pvpDamageBonusPct: Math.round((spec.pvpDamageMult - 1) * 100),
    pveDamageMult: 1.0,
    shopSurchargeMult: spec.shopSurchargeMult,
    shopSurchargeBps: spec.shopSurchargeBps,
    shopSurchargePct: spec.shopSurchargePct,
    isShopSurcharged: spec.shopSurchargeBps > 10000,
    sanctuaryShackleSec: spec.sanctuaryShackleSec,
    bountyCollectRate: spec.bountyCollectRate,
    bountyCap: spec.bountyCap,
    hasBountyMark: spec.hasBountyMark,
    canAtoneInSanctuary: clamped < ATONEMENT_NEUTRAL_CAP_SCORE,
    nameplatePaletteKey: spec.nameplatePaletteKey,
    nameplateSubPaletteKey: spec.nameplateSubPaletteKey
  };
}

/**
 * PvP 처치 시 공격자 성향 변동량 (객체 인자 / 위치 인자 모두 지원)
 * - 비안전지대에서 질서/중립 유저 부당 처치 시 큰 폭 혼돈 하락 (-250 ~ -320)
 * - 혼돈/심연의 혼돈 유저 처치 시 정당 집행(페널티 0, 소폭 질서 회복; 단 10분 내 반복 처치 시 회복 0)
 */
export function calcPvpAlignmentDelta(arg0 = {}, victimArg = ALIGNMENT_DEFAULT, optsArg = {}) {
  const isObj = arg0 !== null && typeof arg0 === 'object';
  const previousScore = clampAlignment(
    isObj ? (arg0.killerScore ?? arg0.killerAlignment ?? ALIGNMENT_DEFAULT) : arg0
  );
  const vicScore = clampAlignment(
    isObj ? (arg0.victimScore ?? arg0.victimAlignment ?? ALIGNMENT_DEFAULT) : victimArg
  );
  const repeatKillWithinWindow = Boolean(
    isObj ? arg0.repeatKillWithinWindow : optsArg?.repeatKillWithinWindow
  );
  const warCtx = isObj ? arg0 : (optsArg || {});
  const isOfficialWarPvp =
    Boolean(warCtx?.officialSanctuaryWarPvp) ||
    isSanctuaryOfficialWarPvp({
      mapId: warCtx?.mapId,
      phaseId: warCtx?.warPhaseId ?? warCtx?.phaseId,
      nowMs: warCtx?.nowMs,
      attackerGuildId: warCtx?.attackerGuildId,
      targetGuildId: warCtx?.targetGuildId
    });

  const prevSpec = getAlignmentSpec(previousScore);
  const victimSpec = getAlignmentSpec(vicScore);

  if (isOfficialWarPvp) {
    return {
      rawDelta: 0,
      delta: 0,
      previousScore,
      nextScore: previousScore,
      previousTier: prevSpec.legacyTier,
      nextTier: prevSpec.legacyTier,
      previousGrade: prevSpec.id,
      nextGrade: prevSpec.id,
      victimTier: victimSpec.legacyTier,
      victimGrade: victimSpec.id,
      isPk: false,
      isLawfulKill: false,
      isJustExecution: false,
      isSanctuaryWarOfficialPvp: true,
      repeatKillBlocked: false
    };
  }

  let rawDelta = 0;
  if (victimSpec.id === ALIGNMENT_GRADES_5.DEEP_ORDER) {
    rawDelta = -320;
  } else if (victimSpec.id === ALIGNMENT_GRADES_5.ORDER) {
    rawDelta = -300;
  } else if (victimSpec.id === ALIGNMENT_GRADES_5.NEUTRAL) {
    rawDelta = -250;
  } else if (repeatKillWithinWindow) {
    rawDelta = 0;
  } else if (victimSpec.id === ALIGNMENT_GRADES_5.DEEP_CHAOS) {
    rawDelta = 65;
  } else {
    rawDelta = 50; // chaos
  }

  const nextScore = clampAlignment(previousScore + rawDelta);
  const nextSpec = getAlignmentSpec(nextScore);
  const isJustExecution = victimSpec.group === 'chaos';

  return {
    rawDelta,
    delta: nextScore - previousScore,
    previousScore,
    nextScore,
    previousTier: prevSpec.legacyTier,
    nextTier: nextSpec.legacyTier,
    previousGrade: prevSpec.id,
    nextGrade: nextSpec.id,
    victimTier: victimSpec.legacyTier,
    victimGrade: victimSpec.id,
    isPk: !isJustExecution,
    isLawfulKill: isJustExecution,
    isJustExecution,
    isSanctuaryWarOfficialPvp: false,
    repeatKillBlocked: repeatKillWithinWindow
  };
}

/**
 * 정당 집행 및 무인플레이션 혼돈 현상금 정산 수식 (SQL api_pvp_attack 과 1:1 일치)
 * - 피격자가 혼돈(3%, 상한 3,000) / 심연의 혼돈(5%, 상한 6,000)이고 Lv.11+일 때만 보유 크로니아 내에서 징수
 * - 결의의 성소 활성 각인전 결의단 간 공식 교전 시에는 성향 변동·현상금 징수·성소 속박 모두 0 (면책)
 * - 보유 크로니아가 0이거나 최근 10분 내 동일 공격자-피격자 반복 처치면 징수·지급·성향보상 모두 0 (화폐 무발행)
 * - 징수액 중 80%만 처치자에게 지급하고 잔여(20%, 최소 1 이상)는 세금으로 영구 소각 -> 부캐 자전거래 시 항상 순손실
 */
export function computeChaosBountySettlement({
  killerAlignment = ALIGNMENT_DEFAULT,
  victimAlignment = ALIGNMENT_DEFAULT,
  victimLevel = 1,
  victimCur = 0,
  repeatKillWithinWindow = false,
  officialSanctuaryWarPvp = false,
  mapId = '',
  warPhaseId = '',
  nowMs = null,
  attackerGuildId = null,
  targetGuildId = null
} = {}) {
  const safeKillerAlign = clampAlignment(killerAlignment);
  const safeVictimAlign = clampAlignment(victimAlignment);
  const victimSpec = getAlignmentSpec(safeVictimAlign);
  const safeVictimLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(victimLevel) || 1)));
  const safeVictimCur = Math.max(0, Math.floor(Number(victimCur) || 0));
  const isRepeat = Boolean(repeatKillWithinWindow);
  const isOfficialWarPvp =
    Boolean(officialSanctuaryWarPvp) ||
    isSanctuaryOfficialWarPvp({
      mapId,
      phaseId: warPhaseId,
      nowMs,
      attackerGuildId,
      targetGuildId
    });

  if (isOfficialWarPvp) {
    return {
      isJustExecution: false,
      isSanctuaryWarOfficialPvp: true,
      repeatKillBlocked: false,
      blockReason: 'SANCTUARY_WAR_IMMUNITY',
      victimGrade: victimSpec.id,
      victimLabel: victimSpec.label,
      bountyRate: 0,
      bountyCap: 0,
      victimPrevCur: safeVictimCur,
      victimNextCur: safeVictimCur,
      collectedCronia: 0,
      killerPayout: 0,
      taxBurned: 0,
      netCurrencyDelta: 0,
      alignmentDelta: 0,
      rawAlignmentDelta: 0,
      killerPrevAlignment: safeKillerAlign,
      killerNextAlignment: safeKillerAlign,
      sanctuaryShackleSec: 0
    };
  }

  const isJustExecution = victimSpec.group === 'chaos';

  const alignChange = calcPvpAlignmentDelta({
    killerScore: safeKillerAlign,
    victimScore: safeVictimAlign,
    repeatKillWithinWindow: isRepeat
  });

  let collected = 0;
  let killerPayout = 0;
  let taxBurned = 0;
  let blockReason = null;

  if (!isJustExecution) {
    blockReason = 'NOT_CHAOS_TARGET';
  } else if (isRepeat) {
    blockReason = 'REPEAT_KILL_COOLDOWN';
  } else if (safeVictimLv <= ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL) {
    blockReason = 'NEWBIE_PROTECTED';
  } else if (safeVictimCur <= 0) {
    blockReason = 'ZERO_VICTIM_CUR';
  } else {
    const rawRateAmt = Math.floor((safeVictimCur * victimSpec.bountyCollectBps) / 10000);
    collected = Math.min(safeVictimCur, victimSpec.bountyCap, Math.max(0, rawRateAmt));
    if (collected > 0) {
      killerPayout = Math.floor((collected * CHAOS_BOUNTY_PAYOUT_BPS) / 10000);
      taxBurned = collected - killerPayout;
    } else {
      blockReason = 'BELOW_MIN_COLLECTABLE';
    }
  }

  return {
    isJustExecution,
    isSanctuaryWarOfficialPvp: false,
    repeatKillBlocked: isRepeat,
    blockReason,
    victimGrade: victimSpec.id,
    victimLabel: victimSpec.label,
    bountyRate: victimSpec.bountyCollectRate,
    bountyCap: victimSpec.bountyCap,
    victimPrevCur: safeVictimCur,
    victimNextCur: safeVictimCur - collected,
    collectedCronia: collected,
    killerPayout,
    taxBurned,
    netCurrencyDelta: -taxBurned, // 항상 <= 0 (인플레이션 0건)
    alignmentDelta: alignChange.delta,
    rawAlignmentDelta: alignChange.rawDelta,
    killerPrevAlignment: safeKillerAlign,
    killerNextAlignment: alignChange.nextScore,
    sanctuaryShackleSec: victimSpec.sanctuaryShackleSec
  };
}

/**
 * 몬스터 처치 시 레벨 비례 성향 자연 회복량 (객체 인자 / 위치 인자 모두 지원, SQL과 1:1 일치)
 */
export function calcMonsterAlignmentRecovery(arg0 = {}, monsterLevelArg = 1, isBossArg = false) {
  const isObj = arg0 !== null && typeof arg0 === 'object';
  const previousScore = clampAlignment(
    isObj ? (arg0.currentScore ?? arg0.currentAlignment ?? ALIGNMENT_DEFAULT) : arg0
  );
  const mobLv = Math.max(
    1,
    Math.min(100, Math.floor(Number(isObj ? arg0.monsterLevel : monsterLevelArg) || 1))
  );
  const isBoss = Boolean(isObj ? arg0.isBoss : isBossArg);

  const rawGain = isBoss
    ? Math.min(36, 14 + Math.floor(mobLv / 2))
    : Math.min(18, Math.max(3, 2 + Math.floor(mobLv / 3)));
  const nextScore = clampAlignment(previousScore + rawGain);
  const prevSpec = getAlignmentSpec(previousScore);
  const nextSpec = getAlignmentSpec(nextScore);

  return {
    rawGain,
    gain: nextScore - previousScore,
    previousScore,
    nextScore,
    previousTier: prevSpec.legacyTier,
    nextTier: nextSpec.legacyTier,
    previousGrade: prevSpec.id,
    nextGrade: nextSpec.id
  };
}

/**
 * 속삭임 섬 [속죄 기원] 평가 및 비용 산출 (SQL api_atone_alignment 과 1:1 일치)
 * - 오직 속삭임 섬(whisper_isle)에서 혼돈/심연의 혼돈(score < 300) 상태일 때만 허용
 * - 최대 중립 진입 경계(300점)까지만 회복 가능하며, 중립 이상(>= 300)에서는 돈으로 질서 매수 불가
 */
export function evaluateAlignmentAtonement({
  alignmentScore = ALIGNMENT_DEFAULT,
  steps = 1,
  currentCur = 0,
  mapId = ''
} = {}) {
  const prevScore = clampAlignment(alignmentScore);
  const prevSpec = getAlignmentSpec(prevScore);
  const safeCur = Math.max(0, Math.floor(Number(currentCur) || 0));
  const rawMap = String(mapId || '').trim();
  const normMapId = rawMap === 'village' ? ATONEMENT_SANCTUARY_MAP_ID : rawMap;
  const rawSteps = Number(steps);

  if (!Number.isFinite(rawSteps) || Math.floor(rawSteps) < 1) {
    return {
      canAtone: false,
      code: 'INVALID_STEPS',
      reason: '속죄 기원 단계는 1단계 이상이어야 합니다.',
      prevScore,
      nextScore: prevScore,
      prevGrade: prevSpec.id,
      nextGrade: prevSpec.id,
      requestedSteps: 0,
      effectiveSteps: 0,
      maxStepsNeeded: Math.max(
        0,
        Math.ceil((ATONEMENT_NEUTRAL_CAP_SCORE - prevScore) / ATONEMENT_POINTS_PER_STEP)
      ),
      recoveredPoints: 0,
      croniaCost: 0,
      remainingCur: safeCur
    };
  }

  const requestedSteps = Math.min(ATONEMENT_MAX_STEPS, Math.floor(rawSteps));

  if (normMapId !== ATONEMENT_SANCTUARY_MAP_ID) {
    return {
      canAtone: false,
      code: 'NOT_IN_SANCTUARY',
      reason: '속삭임 섬 성소에서만 속죄 기원을 올릴 수 있습니다.',
      prevScore,
      nextScore: prevScore,
      prevGrade: prevSpec.id,
      nextGrade: prevSpec.id,
      requestedSteps,
      effectiveSteps: 0,
      maxStepsNeeded: Math.max(
        0,
        Math.ceil((ATONEMENT_NEUTRAL_CAP_SCORE - prevScore) / ATONEMENT_POINTS_PER_STEP)
      ),
      recoveredPoints: 0,
      croniaCost: 0,
      remainingCur: safeCur
    };
  }

  if (prevScore >= ATONEMENT_NEUTRAL_CAP_SCORE) {
    return {
      canAtone: false,
      code: 'ALREADY_NEUTRAL_OR_ABOVE',
      reason: '중립 이상의 성향에서는 크로니아로 질서 성향을 매수할 수 없습니다.',
      prevScore,
      nextScore: prevScore,
      prevGrade: prevSpec.id,
      nextGrade: prevSpec.id,
      requestedSteps,
      effectiveSteps: 0,
      maxStepsNeeded: 0,
      recoveredPoints: 0,
      croniaCost: 0,
      remainingCur: safeCur
    };
  }

  const deficitToNeutral = ATONEMENT_NEUTRAL_CAP_SCORE - prevScore;
  const maxStepsNeeded = Math.ceil(deficitToNeutral / ATONEMENT_POINTS_PER_STEP);
  const effectiveSteps = Math.min(requestedSteps, maxStepsNeeded);
  const recoveredPoints = Math.min(deficitToNeutral, effectiveSteps * ATONEMENT_POINTS_PER_STEP);
  const nextScore = prevScore + recoveredPoints;
  const nextSpec = getAlignmentSpec(nextScore);
  const croniaCost = recoveredPoints * ATONEMENT_CRONIA_PER_POINT;

  if (safeCur < croniaCost) {
    return {
      canAtone: false,
      code: 'INSUFFICIENT_CUR',
      reason: `속죄 기원에 필요한 크로니아가 부족합니다. (필요 ${croniaCost.toLocaleString()} 크로니아)`,
      prevScore,
      nextScore,
      prevGrade: prevSpec.id,
      nextGrade: nextSpec.id,
      requestedSteps,
      effectiveSteps,
      maxStepsNeeded,
      recoveredPoints,
      croniaCost,
      remainingCur: safeCur
    };
  }

  return {
    canAtone: true,
    code: 'OK',
    reason: null,
    prevScore,
    nextScore,
    prevGrade: prevSpec.id,
    nextGrade: nextSpec.id,
    prevLabel: prevSpec.label,
    nextLabel: nextSpec.label,
    requestedSteps,
    effectiveSteps,
    maxStepsNeeded,
    recoveredPoints,
    croniaCost,
    remainingCur: safeCur - croniaCost,
    clearsChaos: nextScore >= ATONEMENT_NEUTRAL_CAP_SCORE
  };
}
