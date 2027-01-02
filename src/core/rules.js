/* ==========================================================================
   rules.js - 발트라 연대기 순수 전투·성장·강화·드롭 공식 모듈 (Stage 3 v2 / G1-1 / G2-1)
   - DOM / Canvas / 브라우저 전역 객체 의존 0건 (Node Vitest·시뮬레이터·브라우저 공용)
   - 비율 방어 감산(DEFENSE_CONSTANT=65), Lv.1~60 3구간 성장 곡선, 3구간(+1~+30) 데이터 기반 강화 규칙
   ========================================================================== */

import itemsDocDefault from '../../data/items.json' with { type: 'json' };
import {
  DEFAULT_WORLD_PHASE_ID,
  normalizeWorldPhaseId,
  NIGHT_UNDEAD_FRENZY_ANNOUNCEMENT,
  NIGHT_UNDEAD_FRENZY_SPECS,
  computeNightUndeadFrenzy,
  formatWorldClockHudBadge
} from './worldClock.js';
import {
  DEFAULT_LEVEL_GROWTH_SPEC,
  LEVEL_GROWTH_RULES,
  MAX_LEVEL,
  normalizeLevelGrowthRules,
  clampCharacterLevel,
  isMaxLevel,
  getLevelGrowthTier,
  calcExpNeeded,
  calcEffectiveStatGrowthUnits,
  calcClassBaseStatsAtLevel
} from './levelCurve.js';
import {
  ALIGNMENT_MIN,
  ALIGNMENT_MAX,
  ALIGNMENT_DEFAULT,
  ALIGNMENT_CHAOTIC_MAX,
  ALIGNMENT_NEUTRAL_MIN,
  ALIGNMENT_NEUTRAL_MAX,
  ALIGNMENT_LAWFUL_MIN,
  ALIGNMENT_DEEP_CHAOS_MAX,
  ALIGNMENT_CHAOS_MIN,
  ALIGNMENT_CHAOS_MAX,
  ALIGNMENT_ORDER_MIN,
  ALIGNMENT_ORDER_MAX,
  ALIGNMENT_DEEP_ORDER_MIN,
  ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL,
  CHAOS_BOUNTY_REPEAT_WINDOW_SEC,
  CHAOS_BOUNTY_REPEAT_WINDOW_MS,
  CHAOS_BOUNTY_TAX_BURN_BPS,
  CHAOS_BOUNTY_PAYOUT_BPS,
  ATONEMENT_SANCTUARY_MAP_ID,
  ATONEMENT_NEUTRAL_CAP_SCORE,
  ATONEMENT_POINTS_PER_STEP,
  ATONEMENT_CRONIA_PER_POINT,
  ATONEMENT_MAX_STEPS,
  ALIGNMENT_GRADES_5,
  ALIGNMENT_GRADE_SPECS,
  clampAlignment,
  getAlignmentTier,
  getAlignmentGrade5,
  getAlignmentSpec,
  getAlignmentLabel,
  encodeAlignmentPresenceCode,
  decodeAlignmentPresenceGrade,
  isChaosAlignment,
  isOrderAlignment,
  getAlignmentDeathExpLossRate,
  getAlignmentDeathExpLossBps,
  getAlignmentPotionHealBonusRate,
  getAlignmentPvpDamageMultiplier,
  getAlignmentPvpDamageBps,
  getAlignmentPveDamageMultiplier,
  getAlignmentShopSurchargeMultiplier,
  getAlignmentShopSurchargeBps,
  getAlignmentShopSurchargePct,
  calcShopSurchargedUnitPrice,
  calcShopSurchargedTotalCost,
  getSanctuaryShackleSeconds,
  calcAlignmentDeathPenalty,
  getAlignmentEffectSummary,
  calcPvpAlignmentDelta,
  computeChaosBountySettlement,
  calcMonsterAlignmentRecovery,
  evaluateAlignmentAtonement
} from './alignment.js';

export {
  DEFAULT_LEVEL_GROWTH_SPEC,
  LEVEL_GROWTH_RULES,
  MAX_LEVEL,
  normalizeLevelGrowthRules,
  clampCharacterLevel,
  isMaxLevel,
  getLevelGrowthTier,
  calcExpNeeded,
  calcEffectiveStatGrowthUnits,
  calcClassBaseStatsAtLevel
};
export {
  ALIGNMENT_MIN,
  ALIGNMENT_MAX,
  ALIGNMENT_DEFAULT,
  ALIGNMENT_CHAOTIC_MAX,
  ALIGNMENT_NEUTRAL_MIN,
  ALIGNMENT_NEUTRAL_MAX,
  ALIGNMENT_LAWFUL_MIN,
  ALIGNMENT_DEEP_CHAOS_MAX,
  ALIGNMENT_CHAOS_MIN,
  ALIGNMENT_CHAOS_MAX,
  ALIGNMENT_ORDER_MIN,
  ALIGNMENT_ORDER_MAX,
  ALIGNMENT_DEEP_ORDER_MIN,
  ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL,
  CHAOS_BOUNTY_REPEAT_WINDOW_SEC,
  CHAOS_BOUNTY_REPEAT_WINDOW_MS,
  CHAOS_BOUNTY_TAX_BURN_BPS,
  CHAOS_BOUNTY_PAYOUT_BPS,
  ATONEMENT_SANCTUARY_MAP_ID,
  ATONEMENT_NEUTRAL_CAP_SCORE,
  ATONEMENT_POINTS_PER_STEP,
  ATONEMENT_CRONIA_PER_POINT,
  ATONEMENT_MAX_STEPS,
  ALIGNMENT_GRADES_5,
  ALIGNMENT_GRADE_SPECS,
  clampAlignment,
  getAlignmentTier,
  getAlignmentGrade5,
  getAlignmentSpec,
  getAlignmentLabel,
  encodeAlignmentPresenceCode,
  decodeAlignmentPresenceGrade,
  isChaosAlignment,
  isOrderAlignment,
  getAlignmentDeathExpLossRate,
  getAlignmentDeathExpLossBps,
  getAlignmentPotionHealBonusRate,
  getAlignmentPvpDamageMultiplier,
  getAlignmentPvpDamageBps,
  getAlignmentPveDamageMultiplier,
  getAlignmentShopSurchargeMultiplier,
  getAlignmentShopSurchargeBps,
  getAlignmentShopSurchargePct,
  calcShopSurchargedUnitPrice,
  calcShopSurchargedTotalCost,
  getSanctuaryShackleSeconds,
  calcAlignmentDeathPenalty,
  getAlignmentEffectSummary,
  calcPvpAlignmentDelta,
  computeChaosBountySettlement,
  calcMonsterAlignmentRecovery,
  evaluateAlignmentAtonement
};
export {
  PARTY_SYNERGY_CLASS_IDS,
  PARTY_SYNERGY_MIN_ACTIVE_MEMBERS,
  PARTY_SYNERGY_SHARE_RADIUS_TILES,
  PARTY_UNIQUE_CLASS_ATK_BONUS_PER_EXTRA,
  PARTY_UNIQUE_CLASS_ATK_BONUS_MAX,
  PARTY_CLASS_SYNERGY_EFFECTS,
  PARTY_TANK_CLASS_ID,
  TANK_CONTRIBUTION_FLOOR_RATIO,
  PARTY_CONTRIBUTION_WEIGHTS,
  PARTY_EXP_BONUS_PCT_BY_ACTIVE_COUNT,
  PARTY_EXP_MULTIPLIER_BY_ACTIVE_COUNT,
  MIN_PARTY_EXP_BONUS_PCT,
  MAX_PARTY_EXP_BONUS_PCT,
  MAX_PARTY_ACTIVE_MEMBERS,
  SINGLE_PARTY_BATCH_EXP_CAP,
  EMPTY_PARTY_SYNERGY,
  normalizePartyClassId,
  calcUniqueClassAtkBonus,
  calcPartySynergy,
  resolvePartySynergy,
  formatPartySynergySummary,
  applyPartySynergyToAtk,
  applyPartySynergyDamageTaken,
  isEngagedContributionRecord,
  calcPartyContributionShares,
  allocateTotalByShares,
  clampActivePartyCount,
  getPartyExpBonusPct,
  getPartyExpMultiplier,
  applyExpWithLevelCap,
  calcPartyExpSettlement,
  recordMonsterEngagement,
  buildKillContributionRecords
} from './partySynergy.js';
export const DEFENSE_CONSTANT = 65;

// 전설 아이템 드랍 쿨다운 (일시 완화 10초 | 기존 운영값: 86400초 / UTC 1일 1회)
export const LEGENDARY_COOLDOWN_SECONDS = 10; // previous: 86400 (1 day UTC daily cap)
export const LEGENDARY_COOLDOWN_MS = LEGENDARY_COOLDOWN_SECONDS * 1000;

// 중복 전설 분해 보상 (별철 +2)
export const SALVAGE_STAR_IRON_YIELD = 2;

// 자동사냥·자동버프 기본 설정 및 하위 호환 정규화
export const DEFAULT_AUTO_SETTINGS = Object.freeze({
  autoPotionPct: 70,
  autoReturnPct: 25,
  autoUseSkill: true,
  autoLoot: true,
  autoGreenPotion: false,
  autoPolymorph: false
});

export function normalizeAutoSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const potNum = Number(src.autoPotionPct);
  const retNum = Number(src.autoReturnPct);
  const normalized = {
    autoPotionPct: Number.isFinite(potNum) ? potNum : DEFAULT_AUTO_SETTINGS.autoPotionPct,
    autoReturnPct: Number.isFinite(retNum) ? retNum : DEFAULT_AUTO_SETTINGS.autoReturnPct,
    autoUseSkill:
      src.autoUseSkill !== undefined
        ? Boolean(src.autoUseSkill)
        : DEFAULT_AUTO_SETTINGS.autoUseSkill,
    autoLoot:
      src.autoLoot !== undefined
        ? Boolean(src.autoLoot)
        : DEFAULT_AUTO_SETTINGS.autoLoot,
    autoGreenPotion: Boolean(src.autoGreenPotion),
    autoPolymorph: Boolean(src.autoPolymorph)
  };
  if (typeof src.autoPolymorphId === 'string' && src.autoPolymorphId.trim().length > 0) {
    normalized.autoPolymorphId = src.autoPolymorphId.trim();
  }
  // [P12-2] 오토 세부 정책(선택 필드): 입력에 존재할 때만 범위 보정하여 보존 (기본값 객체 불변)
  const reserveNum = Number(src.mpReservePct);
  if (src.mpReservePct !== undefined && Number.isFinite(reserveNum)) {
    normalized.mpReservePct = Math.min(60, Math.max(0, Math.round(reserveNum)));
  }
  for (const key of [
    'autoAttackSkill',
    'autoSurvivalSkill',
    'basicReplaceEnabled',
    'autoReturnEnabled',
    'autoReturnRequireNoPotion',
    'autoLeapOnDanger',
    'autoSummonCompanion',
    'autoHasteStage1',
    'autoHasteStage2',
    'autoTacticalForm',
    'autoSellCommon',
    'autoSellRare',
    'autoSellHero',
    'autoSellProtectAffixed',
    'autoRestockEnabled',
    'autoRestockReturnToMap'
  ]) {
    if (typeof src[key] === 'boolean') normalized[key] = src[key];
  }
  if (
    typeof src.autoRestockPotionId === 'string' &&
    (src.autoRestockPotionId === 'red_potion' || src.autoRestockPotionId === 'conc_potion')
  ) {
    normalized.autoRestockPotionId = src.autoRestockPotionId;
  }
  if (src.autoRestockPotionTargetQty !== undefined && typeof src.autoRestockPotionTargetQty !== 'boolean') {
    const q = Number(src.autoRestockPotionTargetQty);
    if (Number.isFinite(q) && q >= 20 && q <= 500) {
      normalized.autoRestockPotionTargetQty = Math.round(q / 10) * 10;
    }
  }
  if (src.autoRestockKeepReturnScrolls !== undefined && typeof src.autoRestockKeepReturnScrolls !== 'boolean') {
    const sQty = Number(src.autoRestockKeepReturnScrolls);
    if (Number.isFinite(sQty) && sQty >= 0 && sQty <= 30) {
      normalized.autoRestockKeepReturnScrolls = Math.round(sQty);
    }
  }
  if (src.autoRestockMinReserveGold !== undefined && typeof src.autoRestockMinReserveGold !== 'boolean') {
    const minG = Number(src.autoRestockMinReserveGold);
    if (Number.isFinite(minG) && minG >= 0 && minG <= 100000) {
      normalized.autoRestockMinReserveGold = Math.round(minG / 1000) * 1000;
    }
  }
  if (typeof src.preferredFormId === 'string' && src.preferredFormId.trim().length > 0) {
    const cleanPref = src.preferredFormId.trim();
    if (cleanPref === 'auto_highest' || /^form_[a-z0-9_]+$/.test(cleanPref)) {
      normalized.preferredFormId = cleanPref;
    }
  }
  if (src.autoReturnHpPct !== undefined && typeof src.autoReturnHpPct !== 'boolean') {
    const rawHpPct = Number(src.autoReturnHpPct);
    if (Number.isFinite(rawHpPct)) {
      const scaled = rawHpPct > 0 && rawHpPct <= 1 ? rawHpPct * 100 : rawHpPct;
      if (scaled >= 15 && scaled <= 45) {
        normalized.autoReturnHpPct = Math.round(scaled / 5) * 5;
      }
    }
  }
  if (src.skillAuto && typeof src.skillAuto === 'object' && !Array.isArray(src.skillAuto)) {
    const cleanSkillAuto = {};
    for (const [skId, flag] of Object.entries(src.skillAuto)) {
      if (/^[a-z0-9_]+$/.test(skId) && typeof flag === 'boolean') {
        cleanSkillAuto[skId] = flag;
      }
    }
    if (Object.keys(cleanSkillAuto).length > 0) {
      normalized.skillAuto = cleanSkillAuto;
    }
  }
  if (
    typeof src.pvpDefensePolicy === 'string' &&
    ['emergency_return', 'self_defense', 'ignore'].includes(src.pvpDefensePolicy.trim())
  ) {
    normalized.pvpDefensePolicy = src.pvpDefensePolicy.trim();
  }
  return normalized;
}

export function evaluateAutoBuffTrigger({
  toggleOn = false,
  hp = 0,
  isDead = false,
  remainSec = 0,
  stock = 0,
  autoHunt = false,
  inCombat = false
} = {}) {
  if (!toggleOn) {
    return { shouldConsume: false, reason: 'TOGGLE_OFF', waitingForStock: false };
  }
  if (isDead || !(Number(hp) > 0)) {
    return { shouldConsume: false, reason: 'PLAYER_DEAD', waitingForStock: false };
  }
  if (!(Boolean(autoHunt) || Boolean(inCombat))) {
    return { shouldConsume: false, reason: 'IDLE_NON_COMBAT', waitingForStock: false };
  }
  if (Number(remainSec) > 0) {
    return { shouldConsume: false, reason: 'BUFF_ACTIVE', waitingForStock: false };
  }
  const cleanStock = Math.floor(Number(stock) || 0);
  if (cleanStock < 1) {
    return { shouldConsume: false, reason: 'OUT_OF_STOCK', waitingForStock: true };
  }
  return { shouldConsume: true, reason: 'READY', waitingForStock: false };
}

// 마법사(wizard) 기본공격 3x3 광역 미니 파이어볼 상수
export const WIZARD_BASIC_SPLASH_HALF_TILES = 1.5; // 주 타겟 중심 3x3 타일 영역 (|dx| <= 1.5, |dy| <= 1.5)
export const WIZARD_BASIC_PRIMARY_MULT = 1.0; // 주 타겟 100%
export const WIZARD_BASIC_SPLASH_MULT = 0.45; // 주변 스플래시 45% (반올림 후 최소 1)
export const WIZARD_BASIC_MAX_TARGETS = 4; // 주 타겟 1체 + 가장 가까운 주변 적 최대 3체
export const WIZARD_BASIC_INTERVAL_TEMPO_MULT = 1.13; // 기존 대비 +13% 주기 (약 0.885x 공속 템포)

export const PVP_BEGINNER_MAX_LEVEL = 5;
export const PVP_DAMAGE_FACTOR = 0.7;

const SAFE_ZONE_IDS = Object.freeze(
  new Set(['whisper_isle', 'village', 'town', 'safe', 'safe_zone', 'sanctuary'])
);

const GRADE_BASE_FEES = Object.freeze({
  common: 150,
  rare: 400,
  unique: 1100,
  hero: 1100,
  legendary: 2800,
  legend: 2800
});

export const VALID_MONSTER_TAGS = Object.freeze([
  'undead',
  'fire',
  'beast',
  'construct',
  'demon',
  'humanoid'
]);

export const MONSTER_TAG_LABELS = Object.freeze({
  undead: '언데드',
  fire: '화염',
  beast: '야수',
  construct: '구조체',
  demon: '마족',
  humanoid: '인간형'
});

const VALID_MONSTER_TAG_SET = new Set(VALID_MONSTER_TAGS);

export const HOLY_WATER_ITEM_ID = 'holy_water';
export const HOLY_WATER_DURATION_SEC = 300;
export const HOLY_WATER_UNDEAD_BONUS = 0.18;
export const HOLY_WATER_DEMON_BONUS = 0.15;
export const HOLY_WATER_NIGHT_FRENZY_BONUS = 0.06;
export const HOLY_WATER_NIGHT_FRENZY_DAMAGE_REDUCTION = 0.10;
export const MAX_TAG_AFFINITY_BONUS = 0.35;

export const NIGHT_UNDEAD_AWAKENING = Object.freeze({
  atkMult: 1.11,
  aggroRangeBonusTiles: 1.2,
  expMult: 1.12,
  curMult: 1.12
});

export function computeTagAffinityMultiplier({
  targetTags = null,
  weaponVsTags = null,
  skillVsTags = null,
  holyWaterActive = false,
  holyWaterBonus = HOLY_WATER_UNDEAD_BONUS,
  holyWaterDemonBonus = HOLY_WATER_DEMON_BONUS,
  holyWaterNightBonus = HOLY_WATER_NIGHT_FRENZY_BONUS,
  worldPhase = DEFAULT_WORLD_PHASE_ID,
  inSafeZone = false,
  isFrenzied = undefined,
  maxBonus = MAX_TAG_AFFINITY_BONUS
} = {}) {
  if (!Array.isArray(targetTags) || targetTags.length === 0) {
    return {
      multiplier: 1,
      bonus: 0,
      rawBonus: 0,
      isWeaknessHit: false,
      clamped: false,
      matchedTags: []
    };
  }

  const seen = new Set();
  const matchedTags = [];
  let rawBonus = 0;
  let nightPurifyBonusApplied = 0;
  const wMap = weaponVsTags && typeof weaponVsTags === 'object' ? weaponVsTags : null;
  const sMap = skillVsTags && typeof skillVsTags === 'object' ? skillVsTags : null;
  const effHolyBonus =
    holyWaterActive && Number.isFinite(Number(holyWaterBonus)) && Number(holyWaterBonus) > 0
      ? Number(holyWaterBonus)
      : 0;
  const effHolyDemonBonus =
    holyWaterActive && Number.isFinite(Number(holyWaterDemonBonus)) && Number(holyWaterDemonBonus) > 0
      ? Number(holyWaterDemonBonus)
      : 0;
  const nightFrenzyActive =
    typeof isFrenzied === 'boolean'
      ? isFrenzied
      : normalizeWorldPhaseId(worldPhase, DEFAULT_WORLD_PHASE_ID) === 'night' && !inSafeZone;
  const effHolyNightBonus =
    holyWaterActive &&
    nightFrenzyActive &&
    Number.isFinite(Number(holyWaterNightBonus)) &&
    Number(holyWaterNightBonus) > 0
      ? Number(holyWaterNightBonus)
      : 0;

  for (const rawTag of targetTags) {
    const tag = typeof rawTag === 'string' ? rawTag.trim().toLowerCase() : '';
    if (!tag || seen.has(tag) || !VALID_MONSTER_TAG_SET.has(tag)) continue;
    seen.add(tag);

    let tagBonus = 0;
    if (wMap && Number.isFinite(Number(wMap[tag])) && Number(wMap[tag]) > 0) {
      tagBonus += Number(wMap[tag]);
    }
    if (sMap && Number.isFinite(Number(sMap[tag])) && Number(sMap[tag]) > 0) {
      tagBonus += Number(sMap[tag]);
    }
    if (tag === 'undead' && effHolyBonus > 0) {
      tagBonus += effHolyBonus;
    }
    if (tag === 'demon' && effHolyDemonBonus > 0) {
      tagBonus += effHolyDemonBonus;
    }
    if (tag === 'undead' && effHolyNightBonus > 0) {
      tagBonus += effHolyNightBonus;
      nightPurifyBonusApplied = effHolyNightBonus;
    }

    if (tagBonus > 0) {
      rawBonus += tagBonus;
      matchedTags.push(tag);
    }
  }

  if (rawBonus <= 0) {
    return {
      multiplier: 1,
      bonus: 0,
      rawBonus: 0,
      isWeaknessHit: false,
      clamped: false,
      matchedTags: []
    };
  }

  const baseCap =
    Number.isFinite(Number(maxBonus)) && Number(maxBonus) >= 0
      ? Math.min(1.0, Number(maxBonus))
      : MAX_TAG_AFFINITY_BONUS;
  const cap = Math.min(1.0, baseCap + nightPurifyBonusApplied);
  const clamped = rawBonus > cap + 1e-9;
  const bonus = Number(Math.min(cap, rawBonus).toFixed(4));
  const multiplier = Number((1 + bonus).toFixed(4));

  const out = {
    multiplier,
    bonus,
    rawBonus: Number(rawBonus.toFixed(4)),
    isWeaknessHit: bonus > 0,
    clamped,
    matchedTags
  };
  if (nightPurifyBonusApplied > 0) {
    out.nightPurifyBonusApplied = Number(nightPurifyBonusApplied.toFixed(4));
  }
  return out;
}

export function resolveNightUndeadAwakening({
  tags = null,
  phaseId = 'day',
  inSafeZone = false
} = {}) {
  const normPhase = typeof phaseId === 'string' ? phaseId.trim().toLowerCase() : 'day';
  const hasUndead =
    Array.isArray(tags) &&
    tags.some((t) => typeof t === 'string' && t.trim().toLowerCase() === 'undead');

  if (normPhase === 'night' && !inSafeZone && hasUndead) {
    return {
      active: true,
      atkMult: NIGHT_UNDEAD_AWAKENING.atkMult,
      aggroRangeBonusTiles: NIGHT_UNDEAD_AWAKENING.aggroRangeBonusTiles,
      expMult: NIGHT_UNDEAD_AWAKENING.expMult,
      curMult: NIGHT_UNDEAD_AWAKENING.curMult
    };
  }

  return {
    active: false,
    atkMult: 1,
    aggroRangeBonusTiles: 0,
    expMult: 1,
    curMult: 1
  };
}

export function applyNightAwakeningMonsterMetrics({
  atk = 0,
  aggroRange = 0,
  tags = null,
  phaseId = 'day',
  inSafeZone = false
} = {}) {
  const baseAtk = Math.max(0, Number(atk) || 0);
  const baseAggro = Math.max(0, Number(aggroRange) || 0);
  const awk = resolveNightUndeadAwakening({ tags, phaseId, inSafeZone });
  if (!awk.active) {
    return {
      active: false,
      atk: baseAtk,
      aggroRange: baseAggro,
      atkMult: 1,
      aggroRangeBonusTiles: 0
    };
  }
  return {
    active: true,
    atk: baseAtk > 0 ? Math.max(1, Math.round(baseAtk * awk.atkMult)) : 0,
    aggroRange: Number((baseAggro + awk.aggroRangeBonusTiles).toFixed(4)),
    atkMult: awk.atkMult,
    aggroRangeBonusTiles: awk.aggroRangeBonusTiles
  };
}

export function applyNightAwakeningKillRewards({
  exp = 0,
  cur = 0,
  tags = null,
  phaseId = 'day',
  inSafeZone = false
} = {}) {
  const baseExp = Math.max(0, Math.floor(Number(exp) || 0));
  const baseCur = Math.max(0, Math.floor(Number(cur) || 0));
  const awk = resolveNightUndeadAwakening({ tags, phaseId, inSafeZone });
  if (!awk.active) {
    return {
      active: false,
      exp: baseExp,
      cur: baseCur,
      expMult: 1,
      curMult: 1
    };
  }
  return {
    active: true,
    exp: baseExp > 0 ? Math.max(1, Math.round(baseExp * awk.expMult)) : 0,
    cur: baseCur > 0 ? Math.max(1, Math.round(baseCur * awk.curMult)) : 0,
    expMult: awk.expMult,
    curMult: awk.curMult
  };
}

export function applyNightFrenzyKillRewards({
  exp = 0,
  cur = 0,
  monster = null,
  worldPhase = DEFAULT_WORLD_PHASE_ID,
  inSafeZone = false
} = {}) {
  const baseExp = Math.max(0, Math.floor(Number(exp) || 0));
  const baseCur = Math.max(0, Math.floor(Number(cur) || 0));
  const frenzy = computeNightUndeadFrenzy({ monster, worldPhase, inSafeZone });
  if (!frenzy.isFrenzied) {
    return {
      isFrenzied: false,
      exp: baseExp,
      cur: baseCur,
      expMult: 1,
      curMult: 1,
      dropWeightMult: 1
    };
  }
  return {
    isFrenzied: true,
    exp: baseExp > 0 ? Math.max(1, Math.round(baseExp * frenzy.expMult)) : 0,
    cur: baseCur > 0 ? Math.max(1, Math.round(baseCur * frenzy.curMult)) : 0,
    expMult: frenzy.expMult,
    curMult: frenzy.curMult,
    dropWeightMult: frenzy.dropWeightMult
  };
}

export function resolveHolyWaterNightFrenzyMitigation({
  incomingDamage = 0,
  holyWaterActive = false,
  monster = null,
  targetTags = null,
  isBoss = false,
  worldPhase = DEFAULT_WORLD_PHASE_ID,
  inSafeZone = false,
  isFrenzied = undefined,
  reductionRatio = HOLY_WATER_NIGHT_FRENZY_DAMAGE_REDUCTION
} = {}) {
  const rawDmg = Math.max(0, Number(incomingDamage) || 0);
  const frenzied =
    typeof isFrenzied === 'boolean'
      ? isFrenzied
      : computeNightUndeadFrenzy({
          monster: monster || { tags: targetTags, isBoss },
          worldPhase,
          inSafeZone
        }).isFrenzied;

  if (!holyWaterActive || !frenzied) {
    return {
      active: false,
      reductionRatio: 0,
      multiplier: 1,
      finalDamage: Math.round(rawDmg)
    };
  }

  const cleanRatio = Math.max(0, Math.min(0.9, Number(reductionRatio) || 0));
  const mult = Number((1 - cleanRatio).toFixed(4));
  const finalDamage = rawDmg > 0 ? Math.max(1, Math.round(rawDmg * mult)) : 0;
  return {
    active: true,
    reductionRatio: cleanRatio,
    multiplier: mult,
    finalDamage
  };
}

export function applyHolyWaterNightFrenzyMitigation(incomingDamage = 0, opts = {}) {
  return resolveHolyWaterNightFrenzyMitigation({
    ...(opts || {}),
    incomingDamage
  }).finalDamage;
}

export function calcArmorMitigation(targetDef = 0, k = DEFENSE_CONSTANT) {
  const def = Number(targetDef) || 0;
  const c = Math.max(1, Number(k) || DEFENSE_CONSTANT);
  if (def >= 0) return c / (c + def);
  return 2 - c / (c - def);
}

export function calcCombatDamageWithAffinity({
  atk,
  targetDef = 0,
  damageMult = 1.0,
  variance = 1.0,
  isCrit = false,
  critDamageBonus = 0,
  isDouble = false,
  targetTags = null,
  weaponVsTags = null,
  skillVsTags = null,
  holyWaterActive = false,
  holyWaterBonus = HOLY_WATER_UNDEAD_BONUS,
  holyWaterDemonBonus = HOLY_WATER_DEMON_BONUS,
  holyWaterNightBonus = HOLY_WATER_NIGHT_FRENZY_BONUS,
  worldPhase = DEFAULT_WORLD_PHASE_ID,
  inSafeZone = false,
  isFrenzied = undefined,
  maxTagAffinityBonus = MAX_TAG_AFFINITY_BONUS
} = {}) {
  const mitigation = calcArmorMitigation(targetDef);
  const affinity = computeTagAffinityMultiplier({
    targetTags,
    weaponVsTags,
    skillVsTags,
    holyWaterActive,
    holyWaterBonus,
    holyWaterDemonBonus,
    holyWaterNightBonus,
    worldPhase,
    inSafeZone,
    isFrenzied,
    maxBonus: maxTagAffinityBonus
  });
  let raw = Math.max(
    1,
    Math.max(0, Number(atk) || 0) *
      Number(damageMult || 1) *
      Number(variance || 1) *
      mitigation
  );
  if (isCrit) raw *= 1.60 + Math.max(0, Number(critDamageBonus) || 0);
  if (isDouble) raw *= 1.75;
  if (affinity.multiplier > 1) {
    raw *= affinity.multiplier;
  }
  const damage = Math.max(1, Math.round(raw));
  return {
    damage,
    affinity,
    isWeaknessHit: affinity.isWeaknessHit,
    multiplier: affinity.multiplier,
    matchedTags: affinity.matchedTags
  };
}

export function calcMeleeDamage(opts = {}) {
  return calcCombatDamageWithAffinity(opts).damage;
}

export function selectWizardSplashTargets(primaryTarget, candidates = [], opts = {}) {
  const halfExtent = Math.max(
    0.5,
    Number(opts.halfExtent ?? WIZARD_BASIC_SPLASH_HALF_TILES)
  );
  const maxTargets = Math.max(
    1,
    Math.floor(Number(opts.maxTargets ?? WIZARD_BASIC_MAX_TARGETS))
  );
  const hasAlivePrimary =
    Boolean(primaryTarget) && Number(primaryTarget.hp ?? 1) > 0;
  const cx = Number(
    opts.centerX !== undefined ? opts.centerX : primaryTarget?.x
  );
  const cy = Number(
    opts.centerY !== undefined ? opts.centerY : primaryTarget?.y
  );

  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    return hasAlivePrimary ? [primaryTarget] : [];
  }

  const splashPool = [];
  for (const m of candidates || []) {
    if (!m || m === primaryTarget) continue;
    if (Number(m.hp ?? 0) <= 0) continue;
    const mx = Number(m.x);
    const my = Number(m.y);
    if (!Number.isFinite(mx) || !Number.isFinite(my)) continue;
    const dx = Math.abs(mx - cx);
    const dy = Math.abs(my - cy);
    if (dx <= halfExtent && dy <= halfExtent) {
      splashPool.push({ mob: m, distSq: dx * dx + dy * dy });
    }
  }

  splashPool.sort((a, b) => a.distSq - b.distSq);
  const maxSplash = hasAlivePrimary ? Math.max(0, maxTargets - 1) : Math.max(0, maxTargets - 1);
  const pickedSplash = splashPool.slice(0, maxSplash).map((e) => e.mob);
  return hasAlivePrimary ? [primaryTarget, ...pickedSplash] : pickedSplash;
}

export function calcWizardSplashDamage({
  atk,
  targetDef = 0,
  isPrimary = false,
  variance = 1.0,
  isCrit = false
} = {}) {
  return calcMeleeDamage({
    atk,
    targetDef,
    damageMult: isPrimary ? WIZARD_BASIC_PRIMARY_MULT : WIZARD_BASIC_SPLASH_MULT,
    variance,
    isCrit,
    isDouble: false
  });
}

function resolveStarIronMaterialId(itemsById) {
  if (itemsById && typeof itemsById === 'object') {
    for (const [id, tpl] of Object.entries(itemsById)) {
      if (tpl && tpl.name === '별철') {
        return tpl.id || id;
      }
    }
    if (itemsById.star_iron) return itemsById.star_iron.id || 'star_iron';
  }
  return 'star_iron';
}

function getSalvageBagList(characterState) {
  if (!characterState || typeof characterState !== 'object') return null;
  if (Array.isArray(characterState.bagEquips)) return characterState.bagEquips;
  if (Array.isArray(characterState.inventory)) return characterState.inventory;
  return null;
}

function extractItemId(entry) {
  if (!entry || typeof entry !== 'object') return '';
  return String(entry.templateId || entry.itemId || entry.item_id || entry.id || '').trim();
}

function isLegendaryGrade(entry, tpl) {
  const grade = String(tpl?.grade || entry?.grade || '').toLowerCase();
  const rarity = String(tpl?.rarity || entry?.rarity || '').toLowerCase();
  return (
    grade === 'legendary' ||
    grade === 'legend' ||
    rarity === 'legendary' ||
    rarity === 'legend'
  );
}

export function canSalvageDuplicateLegendary(characterState, invIndex, itemsById = {}) {
  const bagList = getSalvageBagList(characterState);
  if (!bagList) {
    return { ok: false, code: 'INVALID_CHARACTER' };
  }
  const idx = Number(invIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= bagList.length) {
    return { ok: false, code: 'INVALID_SLOT' };
  }

  const entry = bagList[idx];
  const itemId = extractItemId(entry);
  if (!entry || !itemId) {
    return { ok: false, code: 'INVALID_ITEM' };
  }

  const equippedValues = Object.values(characterState.equipment || {}).filter(Boolean);
  if (
    entry.equipped === true ||
    entry.isEquipped === true ||
    equippedValues.includes(entry)
  ) {
    return { ok: false, code: 'ITEM_EQUIPPED' };
  }

  if (entry.locked === true || entry.is_locked === true) {
    return { ok: false, code: 'ITEM_LOCKED' };
  }

  const tpl = itemsById?.[itemId] || null;
  if (!isLegendaryGrade(entry, tpl)) {
    return { ok: false, code: 'NOT_LEGENDARY' };
  }

  let totalOwned = 0;
  for (const eq of equippedValues) {
    if (extractItemId(eq) === itemId) totalOwned += 1;
  }
  for (const bagItem of bagList) {
    if (extractItemId(bagItem) === itemId) {
      totalOwned += Math.max(1, Math.floor(Number(bagItem.qty ?? bagItem.count ?? 1)));
    }
  }

  if (totalOwned < 2) {
    return { ok: false, code: 'NOT_DUPLICATE', totalOwned };
  }

  const materialId = resolveStarIronMaterialId(itemsById);
  return {
    ok: true,
    code: 'OK',
    itemId,
    totalOwned,
    materialId,
    addedQty: SALVAGE_STAR_IRON_YIELD
  };
}

export function salvageDuplicateLegendary(characterState, invIndex, itemsById = {}) {
  const check = canSalvageDuplicateLegendary(characterState, invIndex, itemsById);
  if (!check.ok) {
    return check;
  }

  const bagList = getSalvageBagList(characterState);
  const entry = bagList[invIndex];
  const entryQty = Math.max(1, Math.floor(Number(entry.qty ?? entry.count ?? 1)));
  if (entryQty > 1) {
    if (entry.qty !== undefined) entry.qty = entryQty - 1;
    else entry.count = entryQty - 1;
  } else {
    bagList.splice(invIndex, 1);
  }

  if (!characterState.consumables || typeof characterState.consumables !== 'object') {
    characterState.consumables = {};
  }
  const prevMatQty = Math.max(
    0,
    Math.floor(Number(characterState.consumables[check.materialId] || 0))
  );
  const newMaterialQty = prevMatQty + SALVAGE_STAR_IRON_YIELD;
  characterState.consumables[check.materialId] = newMaterialQty;

  return {
    ok: true,
    itemId: check.itemId,
    materialId: check.materialId,
    addedQty: SALVAGE_STAR_IRON_YIELD,
    remainingOwned: check.totalOwned - 1,
    newMaterialQty
  };
}

export const ENHANCE_TIERS = Object.freeze({
  SAFE: 'safe',
  GAMBLE: 'gamble',
  SPRINT: 'sprint',
  MAX: 'max'
});

const FALLBACK_SPRINT_RATES = Object.freeze({
  10: 0.22,
  11: 0.2,
  12: 0.18,
  13: 0.15,
  14: 0.125,
  15: 0.1,
  16: 0.085,
  17: 0.075,
  18: 0.065,
  19: 0.055,
  20: 0.048,
  21: 0.04,
  22: 0.035,
  23: 0.03,
  24: 0.025,
  25: 0.02,
  26: 0.017,
  27: 0.015,
  28: 0.0125,
  29: 0.011,
  30: 0.01
});

export const BOUND_CATALYST_ITEM_ID = 'bound_abyss_crystal';
export const ABYSSAL_BONE_SHARD_ID = 'abyssal_bone_shard';
export const ARCANE_LEAP_SCROLL_ID = 'arcane_leap_scroll';
export const VOLATILE_SALVAGE_YIELD = 1;

const VOLATILE_EARLY_GAMBLE_RATES = Object.freeze({
  weapon: Object.freeze({
    1: 0.76,
    2: 0.70,
    3: 0.64,
    4: 0.59,
    5: 0.54,
    6: 0.50
  }),
  armor: Object.freeze({
    1: 0.82,
    2: 0.78,
    3: 0.74,
    4: 0.71
  })
});
export const DEFAULT_BOUND_ITEM_IDS = Object.freeze(
  Array.from(
    new Set(
      (Array.isArray(itemsDocDefault?.items) ? itemsDocDefault.items : [])
        .filter((it) => it && it.bound === true && typeof it.id === 'string')
        .map((it) => it.id.trim())
    )
  )
);
const DEFAULT_BOUND_ITEM_SET = new Set(DEFAULT_BOUND_ITEM_IDS);

export function isBoundItem(itemOrId, itemsById = null) {
  if (!itemOrId) return false;
  if (typeof itemOrId === 'object') {
    if (itemOrId.bound === true || itemOrId.isBound === true) return true;
    const rawId = String(
      itemOrId.id || itemOrId.templateId || itemOrId.itemId || itemOrId.item_id || ''
    ).trim();
    if (!rawId) return false;
    const tpl = itemsById && typeof itemsById === 'object' ? itemsById[rawId] : null;
    if (tpl && (tpl.bound === true || tpl.isBound === true)) return true;
    return DEFAULT_BOUND_ITEM_SET.has(rawId);
  }
  const cleanId = String(itemOrId).trim();
  if (!cleanId) return false;
  const tpl = itemsById && typeof itemsById === 'object' ? itemsById[cleanId] : null;
  if (tpl && (tpl.bound === true || tpl.isBound === true)) return true;
  return DEFAULT_BOUND_ITEM_SET.has(cleanId);
}

export function normalizeEnhanceRules(rawRules = null) {
  const src =
    rawRules && typeof rawRules === 'object'
      ? rawRules
      : itemsDocDefault?.enhanceRules || {};
  const maxEnhance = Math.max(
    10,
    Math.floor(Number(src.maxEnhance) || 30)
  );

  const safeWeaponMax = Math.max(
    1,
    Math.floor(Number(src.tiers?.safe?.weaponRange?.[1]) || 6)
  );
  const safeArmorMax = Math.max(
    1,
    Math.floor(Number(src.tiers?.safe?.armorRange?.[1]) || 4)
  );
  const gambleWeaponMax = Math.max(
    safeWeaponMax + 1,
    Math.floor(Number(src.tiers?.gamble?.weaponRange?.[1]) || 9)
  );
  const gambleArmorMax = Math.max(
    safeArmorMax + 1,
    Math.floor(Number(src.tiers?.gamble?.armorRange?.[1]) || 9)
  );
  const sprintMin = Math.max(
    gambleWeaponMax + 1,
    Math.floor(Number(src.tiers?.sprint?.commonRange?.[0]) || 10)
  );
  const sprintMax = Math.max(
    sprintMin,
    Math.floor(Number(src.tiers?.sprint?.commonRange?.[1]) || maxEnhance)
  );

  const defaultWeaponGamble = { 7: 0.48, 8: 0.35, 9: 0.24 };
  const defaultArmorGamble = { 5: 0.68, 6: 0.59, 7: 0.5, 8: 0.44, 9: 0.38 };

  const weaponRates = {};
  const armorRates = {};
  for (let target = 1; target <= maxEnhance; target += 1) {
    const rawW = Number(src.rates?.weapon?.[target] ?? src.rates?.weapon?.[String(target)]);
    const rawA = Number(src.rates?.armor?.[target] ?? src.rates?.armor?.[String(target)]);
    weaponRates[target] =
      Number.isFinite(rawW) && rawW > 0 && rawW <= 1
        ? rawW
        : target <= safeWeaponMax
          ? 1.0
          : defaultWeaponGamble[target] ?? FALLBACK_SPRINT_RATES[target] ?? 0.01;
    armorRates[target] =
      Number.isFinite(rawA) && rawA > 0 && rawA <= 1
        ? rawA
        : target <= safeArmorMax
          ? 1.0
          : defaultArmorGamble[target] ?? FALLBACK_SPRINT_RATES[target] ?? 0.01;
  }

  const blessed = Object.freeze({
    maxFlatBonus: Number.isFinite(Number(src.blessed?.maxFlatBonus))
      ? Number(src.blessed.maxFlatBonus)
      : 0.1,
    maxRelativeBonus: Number.isFinite(Number(src.blessed?.maxRelativeBonus))
      ? Number(src.blessed.maxRelativeBonus)
      : 0.5,
    maxChanceCap: Number.isFinite(Number(src.blessed?.maxChanceCap))
      ? Number(src.blessed.maxChanceCap)
      : 0.85
  });

  const growth = Object.freeze({
    weapon: Object.freeze({
      safe: Object.freeze({
        atk: Number(src.growth?.weapon?.safe?.atk ?? 3),
        def: Number(src.growth?.weapon?.safe?.def ?? 0),
        hp: Number(src.growth?.weapon?.safe?.hp ?? 0)
      }),
      gamble: Object.freeze({
        atk: Number(src.growth?.weapon?.gamble?.atk ?? 7),
        def: Number(src.growth?.weapon?.gamble?.def ?? 0),
        hp: Number(src.growth?.weapon?.gamble?.hp ?? 20)
      }),
      sprint: Object.freeze({
        atk: Number(src.growth?.weapon?.sprint?.atk ?? 8),
        def: Number(src.growth?.weapon?.sprint?.def ?? 0),
        hp: Number(src.growth?.weapon?.sprint?.hp ?? 24)
      })
    }),
    armor: Object.freeze({
      safe: Object.freeze({
        atk: Number(src.growth?.armor?.safe?.atk ?? 0),
        def: Number(src.growth?.armor?.safe?.def ?? 2),
        hp: Number(src.growth?.armor?.safe?.hp ?? 14)
      }),
      gamble: Object.freeze({
        atk: Number(src.growth?.armor?.gamble?.atk ?? 0),
        def: Number(src.growth?.armor?.gamble?.def ?? 4),
        hp: Number(src.growth?.armor?.gamble?.hp ?? 14)
      }),
      sprint: Object.freeze({
        atk: Number(src.growth?.armor?.sprint?.atk ?? 0),
        def: Number(src.growth?.armor?.sprint?.def ?? 5),
        hp: Number(src.growth?.armor?.sprint?.hp ?? 18)
      })
    })
  });

  const powerScore = Object.freeze({
    perLevel: Math.max(1, Math.floor(Number(src.powerScore?.perLevel) || 120)),
    perEnhance: Math.max(1, Math.floor(Number(src.powerScore?.perEnhance) || 45))
  });

  const catalyst = Object.freeze({
    enabled: Boolean(src.catalyst?.enabled ?? true),
    requireCatalystFrom: Math.max(
      1,
      Math.floor(Number(src.catalyst?.requireCatalystFrom) || 7)
    ),
    catalystItemId:
      typeof src.catalyst?.catalystItemId === 'string' &&
      src.catalyst.catalystItemId.trim().length > 0
        ? src.catalyst.catalystItemId.trim()
        : BOUND_CATALYST_ITEM_ID,
    qty: Math.max(1, Math.floor(Number(src.catalyst?.qty) || 1))
  });

  return Object.freeze({
    maxEnhance,
    tiers: Object.freeze({
      safe: Object.freeze({
        weaponRange: Object.freeze([1, safeWeaponMax]),
        armorRange: Object.freeze([1, safeArmorMax]),
        onFail: String(src.tiers?.safe?.onFail || 'none')
      }),
      gamble: Object.freeze({
        weaponRange: Object.freeze([safeWeaponMax + 1, gambleWeaponMax]),
        armorRange: Object.freeze([safeArmorMax + 1, gambleArmorMax]),
        onFail: String(src.tiers?.gamble?.onFail || 'destroy')
      }),
      sprint: Object.freeze({
        commonRange: Object.freeze([sprintMin, sprintMax]),
        onFail: String(src.tiers?.sprint?.onFail || 'keep')
      })
    }),
    rates: Object.freeze({
      weapon: Object.freeze(weaponRates),
      armor: Object.freeze(armorRates)
    }),
    blessed,
    growth,
    powerScore,
    catalyst
  });
}

export const ENHANCE_RULES = normalizeEnhanceRules(itemsDocDefault?.enhanceRules);
export const MAX_ENHANCE_LEVEL = ENHANCE_RULES.maxEnhance;
export const DEFAULT_ENHANCE_CATALYST_OPTIONS = ENHANCE_RULES.catalyst;

function resolveEnhanceCap(maxEnhance, rules = ENHANCE_RULES) {
  const baseCap = rules?.maxEnhance || MAX_ENHANCE_LEVEL;
  return Number.isFinite(maxEnhance) && maxEnhance > 0
    ? Math.floor(maxEnhance)
    : baseCap;
}

function resolveCategoryKey(equipCategory) {
  if (equipCategory && typeof equipCategory === 'object') {
    return equipCategory.equipCategory === 'weapon' || equipCategory.slot === 'weapon'
      ? 'weapon'
      : 'armor';
  }
  return equipCategory === 'weapon' ? 'weapon' : 'armor';
}

function extractVolatileEnhanceSpec(equipCategoryOrItem, itemOrOptions = null) {
  const fromArg =
    equipCategoryOrItem && typeof equipCategoryOrItem === 'object' ? equipCategoryOrItem : null;
  const optObj = itemOrOptions && typeof itemOrOptions === 'object' ? itemOrOptions : null;
  const itemRef = optObj?.item && typeof optObj.item === 'object' ? optObj.item : fromArg;
  const isVolatile = Boolean(optObj?.volatile ?? itemRef?.volatile);
  const rawSafe =
    typeof optObj?.safeEnhance === 'number' && Number.isFinite(optObj.safeEnhance)
      ? optObj.safeEnhance
      : typeof itemRef?.safeEnhance === 'number' && Number.isFinite(itemRef.safeEnhance)
        ? itemRef.safeEnhance
        : undefined;
  return {
    isVolatile,
    hasSafeOverride: typeof rawSafe === 'number',
    rawSafeEnhance: rawSafe
  };
}

export function resolveEffectiveSafeEnhance(
  itemOrOptions = null,
  equipCategory = 'weapon',
  rules = ENHANCE_RULES
) {
  const cfg = rules || ENHANCE_RULES;
  const cat = resolveCategoryKey(
    itemOrOptions && typeof itemOrOptions === 'object' && (itemOrOptions.equipCategory || itemOrOptions.slot)
      ? itemOrOptions
      : equipCategory
  );
  const defaultSafe =
    cat === 'weapon'
      ? cfg.tiers.safe.weaponRange[1]
      : cfg.tiers.safe.armorRange[1];
  const spec = extractVolatileEnhanceSpec(itemOrOptions, itemOrOptions);
  if (spec.hasSafeOverride) {
    return Math.max(0, Math.min(defaultSafe, Math.floor(spec.rawSafeEnhance)));
  }
  if (spec.isVolatile) {
    return cat === 'weapon' ? 1 : 0;
  }
  return defaultSafe;
}

export function getEnchantTierMeta(
  equipCategory,
  currentEnchant = 0,
  maxEnhance = null,
  rules = ENHANCE_RULES,
  itemOrOptions = null
) {
  const cfg = rules || ENHANCE_RULES;
  const cat = resolveCategoryKey(equipCategory);
  const cap = resolveEnhanceCap(maxEnhance, cfg);
  const lv = Math.max(0, Math.floor(Number(currentEnchant) || 0));
  const defaultSafeLimit =
    cat === 'weapon'
      ? cfg.tiers.safe.weaponRange[1]
      : cfg.tiers.safe.armorRange[1];
  const vSpec = extractVolatileEnhanceSpec(equipCategory, itemOrOptions);
  const safeLimit =
    vSpec.isVolatile || vSpec.hasSafeOverride
      ? resolveEffectiveSafeEnhance(
          vSpec.hasSafeOverride || vSpec.isVolatile
            ? { volatile: vSpec.isVolatile, safeEnhance: vSpec.rawSafeEnhance }
            : null,
          cat,
          cfg
        )
      : defaultSafeLimit;
  const gambleMax =
    cat === 'weapon'
      ? cfg.tiers.gamble.weaponRange[1]
      : cfg.tiers.gamble.armorRange[1];
  const sprintMin = cfg.tiers.sprint.commonRange[0];

  if (lv >= cap) {
    const maxMeta = {
      tier: ENHANCE_TIERS.MAX,
      onFail: 'none',
      safeLimit,
      gambleMax,
      sprintMin,
      maxEnhance: cap,
      currentEnchant: lv,
      targetEnchant: cap
    };
    if (vSpec.isVolatile || vSpec.hasSafeOverride) {
      maxMeta.isVolatile = vSpec.isVolatile;
      maxMeta.defaultSafeLimit = defaultSafeLimit;
    }
    return maxMeta;
  }

  const targetEnchant = lv + 1;
  if (targetEnchant <= safeLimit) {
    const safeMeta = {
      tier: ENHANCE_TIERS.SAFE,
      onFail: cfg.tiers.safe.onFail,
      safeLimit,
      gambleMax,
      sprintMin,
      maxEnhance: cap,
      currentEnchant: lv,
      targetEnchant
    };
    if (vSpec.isVolatile || vSpec.hasSafeOverride) {
      safeMeta.isVolatile = vSpec.isVolatile;
      safeMeta.defaultSafeLimit = defaultSafeLimit;
    }
    return safeMeta;
  }
  if (vSpec.isVolatile) {
    return {
      tier: targetEnchant <= gambleMax ? ENHANCE_TIERS.GAMBLE : ENHANCE_TIERS.SPRINT,
      onFail: 'destroy',
      safeLimit,
      defaultSafeLimit,
      isVolatile: true,
      gambleMax,
      sprintMin,
      maxEnhance: cap,
      currentEnchant: lv,
      targetEnchant
    };
  }
  if (targetEnchant <= gambleMax) {
    const gambleMeta = {
      tier: ENHANCE_TIERS.GAMBLE,
      onFail: cfg.tiers.gamble.onFail,
      safeLimit,
      gambleMax,
      sprintMin,
      maxEnhance: cap,
      currentEnchant: lv,
      targetEnchant
    };
    if (vSpec.hasSafeOverride) gambleMeta.defaultSafeLimit = defaultSafeLimit;
    return gambleMeta;
  }
  const sprintMeta = {
    tier: ENHANCE_TIERS.SPRINT,
    onFail: cfg.tiers.sprint.onFail,
    safeLimit,
    gambleMax,
    sprintMin,
    maxEnhance: cap,
    currentEnchant: lv,
    targetEnchant
  };
  if (vSpec.hasSafeOverride) sprintMeta.defaultSafeLimit = defaultSafeLimit;
  return sprintMeta;
}

export function getEnchantTier(
  equipCategory,
  currentEnchant = 0,
  maxEnhance = null,
  rules = ENHANCE_RULES,
  itemOrOptions = null
) {
  return getEnchantTierMeta(equipCategory, currentEnchant, maxEnhance, rules, itemOrOptions).tier;
}

export function getEnchantChance(
  equipCategory,
  currentEnchant = 0,
  isBlessed = false,
  maxEnhance = null,
  rules = ENHANCE_RULES,
  itemOrOptions = null
) {
  const cfg = rules || ENHANCE_RULES;
  const cat = resolveCategoryKey(equipCategory);
  const meta = getEnchantTierMeta(equipCategory, currentEnchant, maxEnhance, cfg, itemOrOptions);
  if (meta.tier === ENHANCE_TIERS.MAX) return 0;
  if (meta.tier === ENHANCE_TIERS.SAFE) return 1.0;

  const defaultSafeLimit =
    cat === 'weapon'
      ? cfg.tiers.safe.weaponRange[1]
      : cfg.tiers.safe.armorRange[1];
  const table = cat === 'weapon' ? cfg.rates.weapon : cfg.rates.armor;
  const lookupTarget = Math.min(cfg.maxEnhance, meta.targetEnchant);
  const baseRate =
    lookupTarget <= defaultSafeLimit
      ? Number(VOLATILE_EARLY_GAMBLE_RATES[cat]?.[lookupTarget] ?? 0.5)
      : Number(table[lookupTarget] ?? 0.01);

  if (isBlessed) {
    const bonus = Math.min(
      cfg.blessed.maxFlatBonus,
      baseRate * cfg.blessed.maxRelativeBonus
    );
    return Math.min(
      cfg.blessed.maxChanceCap,
      Number((baseRate + bonus).toFixed(4))
    );
  }
  return baseRate;
}

export function getEnchantBonus(item, rules = ENHANCE_RULES) {
  if (!item) return { atk: 0, def: 0, hp: 0 };
  const cfg = rules || ENHANCE_RULES;
  const isWeapon =
    item.equipCategory === 'weapon' || item.slot === 'weapon';
  const cat = isWeapon ? 'weapon' : 'armor';
  const cap = resolveEnhanceCap(item.maxEnhance, cfg);
  const rawLv = Math.max(0, Math.floor(Number(item.enchant ?? item.enhance) || 0));
  const lv = Math.min(cap, rawLv);

  const safeLimit =
    cat === 'weapon'
      ? cfg.tiers.safe.weaponRange[1]
      : cfg.tiers.safe.armorRange[1];
  const gambleMax =
    cat === 'weapon'
      ? cfg.tiers.gamble.weaponRange[1]
      : cfg.tiers.gamble.armorRange[1];

  const safeSteps = Math.min(lv, safeLimit);
  const gambleSteps = Math.max(0, Math.min(lv, gambleMax) - safeLimit);
  const sprintSteps = Math.max(0, lv - gambleMax);
  const g = cfg.growth[cat];

  return {
    atk:
      safeSteps * g.safe.atk +
      gambleSteps * g.gamble.atk +
      sprintSteps * g.sprint.atk,
    def:
      safeSteps * g.safe.def +
      gambleSteps * g.gamble.def +
      sprintSteps * g.sprint.def,
    hp:
      safeSteps * g.safe.hp +
      gambleSteps * g.gamble.hp +
      sprintSteps * g.sprint.hp
  };
}

export function calcEnchantPowerScore(
  enchantLevel = 0,
  maxEnhance = null,
  rules = ENHANCE_RULES
) {
  const cfg = rules || ENHANCE_RULES;
  const cap = resolveEnhanceCap(maxEnhance, cfg);
  const lv = Math.max(0, Math.min(cap, Math.floor(Number(enchantLevel) || 0)));
  return lv * cfg.powerScore.perEnhance;
}

export function calcPowerScore(
  { level = 1, equipment = null, enhanceSum = null } = {},
  rules = ENHANCE_RULES
) {
  const cfg = rules || ENHANCE_RULES;
  const cleanLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  let totalEnhance = 0;

  if (enhanceSum !== null && enhanceSum !== undefined && Number.isFinite(Number(enhanceSum))) {
    totalEnhance = Math.max(0, Math.floor(Number(enhanceSum)));
  } else if (Array.isArray(equipment)) {
    for (const inst of equipment) {
      if (!inst || typeof inst !== 'object') continue;
      if (inst.equipped === false) continue;
      const cap = resolveEnhanceCap(inst.maxEnhance, cfg);
      const enh = Math.max(0, Math.min(cap, Math.floor(Number(inst.enchant ?? inst.enhance) || 0)));
      totalEnhance += enh;
    }
  } else if (equipment && typeof equipment === 'object') {
    for (const inst of Object.values(equipment)) {
      if (!inst || typeof inst !== 'object') continue;
      const cap = resolveEnhanceCap(inst.maxEnhance, cfg);
      const enh = Math.max(0, Math.min(cap, Math.floor(Number(inst.enchant ?? inst.enhance) || 0)));
      totalEnhance += enh;
    }
  }

  return cleanLv * cfg.powerScore.perLevel + totalEnhance * cfg.powerScore.perEnhance;
}

export const PROTECT_GAMBLE_EXTRA_CATALYST_QTY = 2;

export function evaluateEnchantCatalyst(
  {
    currentEnchant = 0,
    maxEnhance = null,
    useCatalyst = undefined,
    requireCatalystFrom = undefined,
    catalystStock = 0,
    catalystItemId = undefined,
    protectWithCatalyst = false,
    onFail = null
  } = {},
  rules = ENHANCE_RULES
) {
  const cfg = rules || ENHANCE_RULES;
  const cap = resolveEnhanceCap(maxEnhance, cfg);
  const lv = Math.max(0, Math.floor(Number(currentEnchant) || 0));
  const enabled =
    typeof useCatalyst === 'boolean'
      ? useCatalyst
      : Boolean(cfg.catalyst.enabled);
  const threshold = Number.isFinite(Number(requireCatalystFrom))
    ? Math.max(1, Math.floor(Number(requireCatalystFrom)))
    : cfg.catalyst.requireCatalystFrom;
  const itemId =
    typeof catalystItemId === 'string' && catalystItemId.trim().length > 0
      ? catalystItemId.trim()
      : cfg.catalyst.catalystItemId;
  const unitQty = cfg.catalyst.qty;
  const targetEnchant = Math.min(cap, lv + 1);
  const baseRequired = Boolean(enabled && lv < cap && lv + 1 >= threshold);
  const protectActive = Boolean(protectWithCatalyst && lv < cap && onFail === 'destroy');
  const protectExtraQty = protectActive ? PROTECT_GAMBLE_EXTRA_CATALYST_QTY : 0;
  const catalystRequired = Boolean(baseRequired || protectActive);
  const requiredQty = (baseRequired ? unitQty : 0) + protectExtraQty;
  const availableQty = Math.max(0, Math.floor(Number(catalystStock) || 0));
  const allowed = !catalystRequired || availableQty >= requiredQty;

  return {
    allowed,
    code: allowed ? 'OK' : 'MISSING_CATALYST',
    enabled,
    requireCatalystFrom: threshold,
    currentEnchant: lv,
    targetEnchant,
    catalystRequired,
    protectWithCatalyst: protectActive,
    protectExtraQty,
    requiredQty,
    availableQty,
    catalystItemId: itemId
  };
}

export function rollEnchantStep(
  equipCategory,
  currentEnchant = 0,
  isBlessed = false,
  rng = Math.random,
  maxEnhance = null,
  options = null
) {
  const opts = options && typeof options === 'object' ? options : null;
  const cfg = opts?.rules || ENHANCE_RULES;
  const cat = resolveCategoryKey(equipCategory);
  const meta = getEnchantTierMeta(equipCategory, currentEnchant, maxEnhance, cfg, opts);
  const lv = meta.currentEnchant;
  const cap = meta.maxEnhance;
  const useLeapScroll = Boolean(opts?.useLeapScroll);

  if (meta.tier === ENHANCE_TIERS.MAX) {
    return {
      canAttempt: false,
      success: false,
      tier: ENHANCE_TIERS.MAX,
      step: 0,
      nextEnchant: cap,
      destroyed: false,
      chance: 0
    };
  }

  if (useLeapScroll && opts?.leapScrollStock !== undefined) {
    const availableLeap = Math.max(0, Math.floor(Number(opts.leapScrollStock) || 0));
    if (availableLeap < 1) {
      return {
        canAttempt: false,
        reason: 'MISSING_LEAP_SCROLL',
        leapScrollRequired: true,
        requiredLeapScrollQty: 1,
        leapScrollItemId: ARCANE_LEAP_SCROLL_ID,
        success: false,
        tier: meta.tier,
        step: 0,
        nextEnchant: lv,
        destroyed: false,
        chance: 0
      };
    }
  }

  const protectRequested = Boolean(opts?.protectWithCatalyst && meta.onFail === 'destroy');
  if (opts) {
    const catEval = evaluateEnchantCatalyst(
      {
        currentEnchant: lv,
        maxEnhance: cap,
        useCatalyst: opts.useCatalyst,
        requireCatalystFrom: opts.requireCatalystFrom,
        catalystStock:
          opts.catalystStock !== undefined ? opts.catalystStock : Infinity,
        catalystItemId: opts.catalystItemId,
        protectWithCatalyst: protectRequested,
        onFail: meta.onFail
      },
      cfg
    );
    if (!catEval.allowed) {
      return {
        canAttempt: false,
        reason: 'MISSING_CATALYST',
        catalystRequired: true,
        requiredCatalystQty: catEval.requiredQty,
        catalystItemId: catEval.catalystItemId,
        protectWithCatalyst: protectRequested,
        success: false,
        tier: meta.tier,
        step: 0,
        nextEnchant: lv,
        destroyed: false,
        chance: 0
      };
    }
  }

  const chance = getEnchantChance(equipCategory, lv, isBlessed, cap, cfg, opts);
  const hit = chance >= 1.0 ? true : rng() < chance;
  const catUsed = opts
    ? evaluateEnchantCatalyst(
        {
          currentEnchant: lv,
          maxEnhance: cap,
          useCatalyst: opts.useCatalyst,
          requireCatalystFrom: opts.requireCatalystFrom,
          catalystStock: Infinity,
          catalystItemId: opts.catalystItemId,
          protectWithCatalyst: protectRequested,
          onFail: meta.onFail
        },
        cfg
      ).requiredQty
    : 0;

  if (!hit) {
    const shouldDestroy = meta.onFail === 'destroy' && !protectRequested;
    const failResult = {
      canAttempt: true,
      success: false,
      tier: meta.tier,
      step: 0,
      nextEnchant: shouldDestroy ? 0 : lv,
      destroyed: shouldDestroy,
      chance
    };
    if (meta.onFail === 'destroy' && protectRequested) {
      failResult.protectedByCatalyst = true;
    }
    if (opts) failResult.catalystConsumed = catUsed;
    if (useLeapScroll) {
      failResult.usedLeapScroll = true;
      failResult.leapScrollConsumed = 1;
    }
    if (shouldDestroy && meta.isVolatile) {
      failResult.volatileDestroyed = true;
      failResult.salvageItemId = ABYSSAL_BONE_SHARD_ID;
      failResult.salvageQty = VOLATILE_SALVAGE_YIELD;
    }
    return failResult;
  }

  let rawStep = 1;
  if (useLeapScroll) {
    rawStep = 2;
  } else if (isBlessed) {
    const r = rng();
    if (lv < meta.safeLimit) {
      rawStep = r < 0.5 ? 1 : r < 0.82 ? 2 : 3;
    } else if (lv <= meta.safeLimit + 2) {
      rawStep = r < 0.68 ? 1 : r < 0.92 ? 2 : 3;
    } else {
      rawStep = r < 0.85 ? 1 : 2;
    }
  }

  const nextEnchant = Math.min(cap, lv + rawStep);
  const okResult = {
    canAttempt: true,
    success: true,
    tier: meta.tier,
    step: nextEnchant - lv,
    nextEnchant,
    destroyed: false,
    chance
  };
  if (opts) okResult.catalystConsumed = catUsed;
  if (useLeapScroll) {
    okResult.usedLeapScroll = true;
    okResult.leapScrollConsumed = 1;
  }
  return okResult;
}

export function calcExpectedEnchantCost(
  equipCategory = 'weapon',
  targetEnchant = MAX_ENHANCE_LEVEL,
  options = {}
) {
  const opts = options && typeof options === 'object' ? options : {};
  const cfg = opts.rules || ENHANCE_RULES;
  const cat = resolveCategoryKey(equipCategory);
  const cap = resolveEnhanceCap(opts.maxEnhance, cfg);
  const cleanTarget = Math.max(0, Math.min(cap, Math.floor(Number(targetEnchant) || 0)));
  const cleanStart = Math.max(
    0,
    Math.min(cleanTarget, Math.floor(Number(opts.startEnchant) || 0))
  );
  const grade = String(opts.grade || opts.rarity || 'common').toLowerCase();
  const useCatalyst =
    typeof opts.useCatalyst === 'boolean'
      ? opts.useCatalyst
      : Boolean(cfg.catalyst.enabled);
  const requireCatalystFrom = Number.isFinite(Number(opts.requireCatalystFrom))
    ? Math.max(1, Math.floor(Number(opts.requireCatalystFrom)))
    : cfg.catalyst.requireCatalystFrom;

  const scrollsAt = new Array(cleanTarget + 1).fill(0);
  const catalystsAt = new Array(cleanTarget + 1).fill(0);
  const feeAt = new Array(cleanTarget + 1).fill(0);
  const destroyedAt = new Array(cleanTarget + 1).fill(0);
  const steps = [];

  for (let t = 1; t <= cleanTarget; t += 1) {
    const prevLv = t - 1;
    const meta = getEnchantTierMeta(cat, prevLv, cap, cfg);
    const p = getEnchantChance(cat, prevLv, false, cap, cfg);
    const stepFee = calcEnchantFee({ grade, enchant: prevLv }, false);
    const stepCatalyst =
      useCatalyst && t >= requireCatalystFrom ? cfg.catalyst.qty : 0;

    if (meta.onFail === 'destroy') {
      scrollsAt[t] = (scrollsAt[t - 1] + 1) / p;
      catalystsAt[t] = (catalystsAt[t - 1] + stepCatalyst) / p;
      feeAt[t] = (feeAt[t - 1] + stepFee) / p;
      destroyedAt[t] = (destroyedAt[t - 1] + (1 - p)) / p;
    } else {
      scrollsAt[t] = scrollsAt[t - 1] + 1 / p;
      catalystsAt[t] = catalystsAt[t - 1] + stepCatalyst / p;
      feeAt[t] = feeAt[t - 1] + stepFee / p;
      destroyedAt[t] = destroyedAt[t - 1];
    }

    steps.push({
      targetEnchant: t,
      tier: meta.tier,
      onFail: meta.onFail,
      chance: p,
      cumulativeScrolls: Number(scrollsAt[t].toFixed(4)),
      cumulativeCatalysts: Number(catalystsAt[t].toFixed(4)),
      cumulativeFee: Math.round(feeAt[t]),
      cumulativeDestroyedItems: Number(destroyedAt[t].toFixed(4))
    });
  }

  const netScrolls = Math.max(0, scrollsAt[cleanTarget] - scrollsAt[cleanStart]);
  const netCatalysts = Math.max(0, catalystsAt[cleanTarget] - catalystsAt[cleanStart]);
  const netFee = Math.max(0, feeAt[cleanTarget] - feeAt[cleanStart]);
  const netDestroyed = Math.max(0, destroyedAt[cleanTarget] - destroyedAt[cleanStart]);

  return {
    equipCategory: cat,
    startEnchant: cleanStart,
    targetEnchant: cleanTarget,
    maxEnhance: cap,
    useCatalyst,
    requireCatalystFrom,
    expectedScrolls: Number(netScrolls.toFixed(4)),
    expectedCatalysts: Number(netCatalysts.toFixed(4)),
    expectedFee: Math.round(netFee),
    expectedDestroyedItems: Number(netDestroyed.toFixed(4)),
    steps
  };
}

export function calcExpectedEnchantScrolls(
  equipCategory = 'weapon',
  targetEnchant = MAX_ENHANCE_LEVEL,
  options = {}
) {
  return calcExpectedEnchantCost(equipCategory, targetEnchant, options).expectedScrolls;
}

export function calcEnchantFee(item, isBlessed = false) {
  if (!item || typeof item !== 'object') return 0;
  const gradeKey = String(item.grade || item.rarity || 'common').toLowerCase();
  const baseFee = GRADE_BASE_FEES[gradeKey] ?? 150;
  const lv = Math.max(0, Math.floor(Number(item.enchant) || 0));
  const rawFee = baseFee * (1 + lv * 0.45) * (isBlessed ? 1.5 : 1.0);
  return Math.max(10, Math.round(rawFee / 10) * 10);
}

export function rollDrops(drops, rng = Math.random, options = null) {
  if (!Array.isArray(drops)) return [];
  const rawWeightMult = Number(options?.dropWeightMult ?? 1.0);
  const dropWeightMult =
    Number.isFinite(rawWeightMult) && rawWeightMult > 0 ? rawWeightMult : 1.0;
  const results = [];
  for (const entry of drops) {
    if (!entry || typeof entry.chance !== 'number') continue;
    const effChance = Math.min(1, Math.max(0, entry.chance * dropWeightMult));
    if (rng() <= effChance) {
      results.push({ ...entry });
    }
  }
  return results;
}

export function rollCurrencyDrop(min, max, rng = Math.random) {
  const lo = Math.max(0, Math.floor(Number(min) || 0));
  const hi = Math.max(lo, Math.floor(Number(max) || lo));
  return Math.floor(lo + rng() * (hi - lo + 1));
}

export function isSafeZone(zone) {
  if (zone && typeof zone === 'object') {
    if (
      zone.safe === true ||
      zone.isSafeZone === true ||
      String(zone.type || '').trim().toLowerCase() === 'town'
    ) {
      return true;
    }
    const objId = String(zone.id ?? zone.zone_id ?? zone.mapId ?? '')
      .trim()
      .toLowerCase();
    return objId.length > 0 && SAFE_ZONE_IDS.has(objId);
  }
  const norm = String(zone ?? '')
    .trim()
    .toLowerCase();
  return norm.length > 0 && SAFE_ZONE_IDS.has(norm);
}

export function canEngagePvp({
  attacker,
  target,
  attackerZone,
  targetZone,
  sameParty = false,
  sameGuild = false
} = {}) {
  if (!attacker || !target || typeof attacker !== 'object' || typeof target !== 'object') {
    return { allowed: false, reason: 'INVALID_COMBATANT' };
  }

  const atkId = attacker.id ?? attacker.character_id ?? attacker.characterId ?? null;
  const tgtId = target.id ?? target.character_id ?? target.characterId ?? null;
  if (
    attacker === target ||
    (atkId !== null && tgtId !== null && String(atkId) === String(tgtId))
  ) {
    return { allowed: false, reason: 'SELF_ATTACK_NOT_ALLOWED' };
  }

  const effAtkZone =
    attackerZone ?? attacker.zone ?? attacker.zone_id ?? attacker.mapId ?? attacker.last_map ?? '';
  const effTgtZone =
    targetZone ?? target.zone ?? target.zone_id ?? target.mapId ?? target.last_map ?? '';
  if (
    attacker.inSafeZone === true ||
    target.inSafeZone === true ||
    isSafeZone(effAtkZone) ||
    isSafeZone(effTgtZone)
  ) {
    return { allowed: false, reason: 'SAFE_ZONE_PROTECTED' };
  }

  const atkLv = Math.max(1, Math.floor(Number(attacker.level ?? 1)));
  const tgtLv = Math.max(1, Math.floor(Number(target.level ?? 1)));
  if (atkLv <= PVP_BEGINNER_MAX_LEVEL || tgtLv <= PVP_BEGINNER_MAX_LEVEL) {
    return { allowed: false, reason: 'PVP_BEGINNER_PROTECTED' };
  }

  const isPartyAlly =
    Boolean(sameParty) ||
    Boolean(attacker.partyId && target.partyId && attacker.partyId === target.partyId);
  const isGuildAlly =
    Boolean(sameGuild) ||
    Boolean(attacker.guildId && target.guildId && attacker.guildId === target.guildId);
  if (isPartyAlly || isGuildAlly) {
    return { allowed: false, reason: 'FRIENDLY_FIRE_BLOCKED' };
  }

  const tgtHp = target.hp !== undefined && target.hp !== null ? Number(target.hp) : 1;
  if (tgtHp <= 0) {
    return { allowed: false, reason: 'TARGET_ALREADY_DEAD' };
  }

  const atkHp = attacker.hp !== undefined && attacker.hp !== null ? Number(attacker.hp) : 1;
  if (atkHp <= 0) {
    return { allowed: false, reason: 'ATTACKER_DEAD' };
  }

  return { allowed: true, reason: null };
}

export function calcPvpDamage({
  atk,
  def,
  targetDef,
  isCrit = false,
  pvpFactor = PVP_DAMAGE_FACTOR,
  attackerAlignment = ALIGNMENT_DEFAULT
} = {}) {
  const effectiveDef = def !== undefined ? def : (targetDef ?? 0);
  const mitigation = calcArmorMitigation(effectiveDef, DEFENSE_CONSTANT);
  const factor =
    Number.isFinite(Number(pvpFactor)) && Number(pvpFactor) > 0
      ? Number(pvpFactor)
      : PVP_DAMAGE_FACTOR;
  const pvpAlignMult = getAlignmentPvpDamageMultiplier(attackerAlignment);
  let raw = Math.max(0, Number(atk) || 0) * mitigation * factor * pvpAlignMult;
  if (isCrit) {
    raw *= 1.60;
  }
  return Math.max(1, Math.floor(raw + 0.5));
}

export function calcPvpDeathPenalty({
  level = 1,
  currentExp = 0,
  levelFloorExp = 0,
  alignmentScore = ALIGNMENT_DEFAULT
} = {}) {
  return calcAlignmentDeathPenalty({
    level,
    currentExp,
    levelFloorExp,
    alignmentScore
  });
}

// ==========================================================================
// Stage 9 (P9-1): 90초 활성 세션 기반 월드 동시접속 20인 정원 및 랭킹 20위 규칙
// ==========================================================================
export const WORLD_MAX_CAPACITY = 20;
export const ACTIVE_SESSION_TTL_SECONDS = 90;
export const ACTIVE_SESSION_TTL_MS = ACTIVE_SESSION_TTL_SECONDS * 1000;
export const RANKING_DEFAULT_LIMIT = 20;
export const RANKING_MAX_LIMIT = 20;

function toEpochMs(ts) {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === 'string' && ts.trim().length > 0) {
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

export function isSessionActiveAt(
  lastSeenAt,
  nowMs = Date.now(),
  ttlSec = ACTIVE_SESSION_TTL_SECONDS
) {
  const seenMs = toEpochMs(lastSeenAt);
  const refNow = toEpochMs(nowMs);
  const windowMs = Math.max(1, Number(ttlSec) || ACTIVE_SESSION_TTL_SECONDS) * 1000;
  if (!Number.isFinite(seenMs) || !Number.isFinite(refNow)) return false;
  return seenMs >= refNow - windowMs;
}

export function evaluateRoomEntryCapacity({
  sessions = [],
  candidateCharacterId = null,
  nowMs = Date.now(),
  maxCapacity = WORLD_MAX_CAPACITY,
  ttlSec = ACTIVE_SESSION_TTL_SECONDS
} = {}) {
  const refNow = Number.isFinite(toEpochMs(nowMs)) ? toEpochMs(nowMs) : Date.now();
  const cap = Math.max(1, Math.floor(Number(maxCapacity) || WORLD_MAX_CAPACITY));
  const activeCharIds = new Set();

  for (const sess of Array.isArray(sessions) ? sessions : []) {
    if (!sess || typeof sess !== 'object') continue;
    const cid = String(sess.characterId ?? sess.character_id ?? '').trim();
    if (!cid) continue;
    if (sess.deletedAt || sess.deleted_at) continue;

    const rawExp = sess.expiresAt ?? sess.expires_at;
    if (rawExp !== undefined && rawExp !== null) {
      const expMs = toEpochMs(rawExp);
      if (!Number.isFinite(expMs) || expMs <= refNow) continue;
    }

    const rawSeen = sess.lastSeenAt ?? sess.last_seen_at;
    if (isSessionActiveAt(rawSeen, refNow, ttlSec)) {
      activeCharIds.add(cid);
    }
  }

  const cleanCandidate =
    candidateCharacterId !== null && candidateCharacterId !== undefined
      ? String(candidateCharacterId).trim()
      : '';
  const isReconnect = Boolean(cleanCandidate && activeCharIds.has(cleanCandidate));
  const activeBefore = activeCharIds.size;

  if (isReconnect) {
    return {
      allowed: true,
      code: 'OK_RECONNECT',
      isReconnect: true,
      activeBefore,
      activeCount: activeBefore,
      maxPlayers: cap
    };
  }

  if (activeBefore >= cap) {
    return {
      allowed: false,
      code: 'ROOM_FULL',
      isReconnect: false,
      activeBefore,
      activeCount: activeBefore,
      maxPlayers: cap
    };
  }

  return {
    allowed: true,
    code: 'OK',
    isReconnect: false,
    activeBefore,
    activeCount: activeBefore + 1,
    maxPlayers: cap
  };
}

export function clampRankingLimit(
  limit = RANKING_DEFAULT_LIMIT,
  maxLimit = RANKING_MAX_LIMIT
) {
  const cap = Math.max(1, Math.floor(Number(maxLimit) || RANKING_MAX_LIMIT));
  if (limit === undefined || limit === null || limit === '') {
    return Math.min(cap, RANKING_DEFAULT_LIMIT);
  }
  const num = Number(limit);
  if (!Number.isFinite(num)) {
    return Math.min(cap, RANKING_DEFAULT_LIMIT);
  }
  return Math.max(1, Math.min(cap, Math.floor(num)));
}

export function sliceTopRankings(entries = [], limit = RANKING_DEFAULT_LIMIT) {
  const safeLimit = clampRankingLimit(limit, RANKING_MAX_LIMIT);
  const list = Array.isArray(entries) ? [...entries] : [];
  list.sort((a, b) => {
    const pDiff = (Number(b?.powerScore ?? b?.power_score) || 0) - (Number(a?.powerScore ?? a?.power_score) || 0);
    if (pDiff !== 0) return pDiff;
    const lvDiff = (Number(b?.level) || 0) - (Number(a?.level) || 0);
    if (lvDiff !== 0) return lvDiff;
    return (Number(b?.exp) || 0) - (Number(a?.exp) || 0);
  });
  return list.slice(0, safeLimit);
}

export {
  MAX_TALENT_POINTS,
  TALENT_UNLOCK_START_LEVEL,
  TALENT_LEVEL_STEP,
  TIER2_REQUIRED_POINTS,
  TIER3_REQUIRED_POINTS,
  TALENT_RESPEC_BASE_COST,
  TALENT_RESPEC_PER_POINT_COST,
  TALENT_RESPEC_PER_LEVEL_COST,
  ZERO_TALENT_MODIFIERS,
  getEarnedTalentPoints,
  getClassTalentTree,
  sanitizePlayerTalents,
  getAllocatedTalentPoints,
  getAvailableTalentPoints,
  computeTalentModifiers,
  calcPotionHealAmount,
  applyTalentDamageReduction,
  canAllocateTalent,
  allocateTalent,
  calcTalentRespecCost,
  resetTalents,
  getTalentTreeState
} from './talents.js';

export {
  COMBAT_FRAME_HZ,
  MIN_ATTACK_INTERVAL_SEC,
  MIN_ATTACK_FRAMES,
  MAX_ATTACK_INTERVAL_SEC,
  HASTE_BUFF_ATK_SPEED_MULT,
  DEFAULT_SKILL_GCD_SEC,
  DEFAULT_ATTACK_ANIM_CAP_SEC,
  DEFAULT_SKILL_ATTACK_ANIM_SEC,
  DEFAULT_SPELL_CAST_ANIM_SEC,
  WEAPON_FAMILIES,
  CLASS_COMBAT_BASELINES,
  POLYMORPH_SPEED_BASELINES,
  CAST_REJECT_CODES,
  ASYMMETRIC_CLASS_SKILL_COUNTS,
  SKILL_CAST_PROFILES,
  MOTION_STATES,
  resolveWeaponFamily,
  resolveAttackSpeedProfile,
  calcExpectedSwingDamage,
  calcExpectedBasicDps,
  estimateSkillCycleMultiplier,
  calcExpectedCombatDps,
  BASE_LEVEL_CLASS_SKILL_COUNTS,
  TOME_CLASS_SKILL_COUNTS,
  isTomeSkill,
  hasLearnedTomeSkill,
  getSkillUnlockLevel,
  isSkillUnlocked,
  evaluateSkillUnlock,
  getClassSkillDefs,
  findClassSkill,
  getUnlockedClassSkills,
  resolveSkillCastSpec,
  evaluateSkillCast,
  normalizeMotionPose,
  createMotionState,
  stepMotionTimers,
  triggerMotionAction,
  resolveEntityMotionPose,
  buildClassWeaponDpsMatrix,
  resolveCounterStanceHit,
  resolveSoulConvertEffect,
  resolveMassHealTargets,
  resolvePlayerEvasionChance,
  resolveManaBoltBasicReplacement,
  resolveSingleHealTarget,
  resolveManaShieldDamage,
  resolveManaDrainEffect,
  resolveBindArrowDebuff,
  estimateSecondarySkillSustainProfile,
  ATTACK_MOTION_PHASES,
  MIN_MOTION_SPEED_MULTIPLIER,
  MAX_MOTION_SPEED_MULTIPLIER,
  CLASS_SWING_ARCHETYPES,
  SWING_ARCHETYPE_PHASE_SPECS,
  DEFAULT_SINGLE_HIT_STAGGER_MS,
  SKILL_MULTI_HIT_PROFILES,
  HIT_REACTION_CONTRACT,
  clampMotionSpeedMultiplier,
  resolveClassSwingArchetype,
  resolveMultiHitStaggerOffsets,
  resolveCombatPresentationProfile,
  resolveAttackMotionTiming,
  resolveAttackMotionPhase,
  computeMultiHitFloaterLayout,
  computeVisualHitReaction,
  resolveMicroShakeSpec
} from './combatContract.js';

export {
  WHISPER_RETURN_SCROLL_ID,
  RANDOM_LEAP_SCROLL_ID,
  FORM_IMPRINT_SCROLL_CANONICAL_ID,
  LEGACY_RETURN_SCROLL_ID,
  LEGACY_TELEPORT_SCROLL_ID,
  LEGACY_POLY_SCROLL_ID,
  LEGACY_SCROLL_UNIFICATION_MAP,
  RETURN_SCROLL_IDS,
  LEAP_SCROLL_IDS,
  MOVEMENT_SCROLL_IDS,
  SAFE_RETURN_MAP_ID,
  RANDOM_LEAP_COOLDOWN_SEC,
  RANDOM_LEAP_MIN_SAFE_DIST_TILES,
  RANDOM_LEAP_BOUND_MARGIN_TILES,
  RANDOM_LEAP_PORTAL_CLEARANCE_TILES,
  RANDOM_LEAP_ACTOR_RADIUS_TILES,
  MOVEMENT_SCROLL_REJECT_CODES,
  resolveCanonicalScrollId,
  consolidateLegacyScrollConsumables,
  getUnifiedScrollStock,
  isSafeZoneMap,
  resolveSafeReturnDestination,
  isLeapTileWalkable,
  findRandomLeapDestination,
  evaluateWhisperReturnScroll,
  evaluateRandomLeapScroll,
  resolvePreferredScrollId
} from './movementScrolls.js';

export {
  WORLD_CLOCK_CYCLE_MS,
  DEFAULT_WORLD_PHASE_ID,
  WORLD_PHASE_ORDER,
  WORLD_PHASES,
  DEFAULT_DAY_WORLD_CLOCK,
  NIGHT_UNDEAD_FRENZY_ANNOUNCEMENT,
  NIGHT_UNDEAD_FRENZY_SPECS,
  normalizeWorldPhaseId,
  computeWorldLightingCoefficients,
  createFixedWorldClock,
  resolveWorldClock,
  computeNightUndeadFrenzy,
  formatWorldClockHudBadge
} from './worldClock.js';

export {
  CRAFT_MIN_QTY,
  CRAFT_MAX_QTY,
  CRAFT_MAX_STACK_CAP,
  CRAFT_MAX_STACK_BAG_SLOTS,
  CRAFT_MAX_EQUIP_BAG_SLOTS,
  CRAFT_MAX_TOTAL_CHARACTER_ITEM_ROWS,
  CRAFT_CATEGORIES,
  CRAFT_CATEGORY_LABELS,
  CRAFT_REJECT_CODES,
  TOME_LEARN_CODES,
  sanitizeUnlockedSkills,
  extractCraftingInventorySnapshot,
  clampCraftQuantity,
  listCraftRecipes,
  calcMaxCraftableQuantity,
  evaluateCraftRecipe,
  evaluateSkillTomeLearn
} from './crafting.js';

export {
  SOUL_BOND_STONE_ID,
  DEFAULT_COMPANION_SUMMON_SEC,
  COMPANION_IDS,
  COMPANION_CONTRACT_TO_ID,
  COMPANION_ID_TO_CONTRACT,
  COMPANION_ARCHETYPE_LABELS,
  COMPANION_ELEMENT_LABELS,
  COMPANION_UNLOCK_CODES,
  COMPANION_SELECT_CODES,
  COMPANION_SUMMON_CODES,
  DEFAULT_COMPANION_SPECS,
  ZERO_COMPANION_AURA,
  isValidCompanionId,
  sanitizeUnlockedCompanions,
  isCompanionUnlocked,
  normalizeActiveCompanionId,
  getPlayerSummonRemainingSec,
  resolveActiveSummonedCompanion,
  isCompanionSummonActive,
  resolvePresenceCompanionId,
  resolveCompanionForContract,
  evaluateCompanionContractUnlock,
  evaluateSelectActiveCompanion,
  evaluateSoulBondSummon,
  tickCompanionSummonTimer,
  computeCompanionAuraModifiers,
  applyCompanionTelegraphReduction,
  computeCompanionAssistDamage,
  evaluateCompanionAssistStrike,
  evaluateAutoCompanionSummon
} from './companions.js';

export {
  resolveShopPriceModifier,
  calcShopEffectiveUnitPrice
} from './alignment.js';

export {
  SANCTUARY_CITADEL_MAP_ID,
  SANCTUARY_ALTAR_DEFAULT,
  SANCTUARY_WAR_CYCLE_SEC,
  SANCTUARY_WAR_CYCLE_MS,
  SANCTUARY_WAR_ACTIVE_SEC,
  SANCTUARY_WAR_ACTIVE_MS,
  SANCTUARY_WAR_COOLDOWN_SEC,
  SANCTUARY_WAR_COOLDOWN_MS,
  SANCTUARY_WAR_STANDBY_SEC,
  SANCTUARY_WAR_STANDBY_MS,
  SANCTUARY_WAR_PHASES,
  SANCTUARY_WAR_PHASE_LABELS,
  SANCTUARY_SCORE_BATCH_WINDOW_MS,
  SANCTUARY_SCORE_BATCH_CAP,
  SANCTUARY_MIN_IMPRINT_SCORE,
  SANCTUARY_TANK_CLASS_IDS,
  SANCTUARY_TANK_DEFENSE_MULT,
  SANCTUARY_TANK_FLOOR_RATIO,
  SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS,
  SANCTUARY_HOLDER_SHOP_DISCOUNT_PCT,
  SANCTUARY_HOLDER_MAX_HP_BONUS_RATE,
  SANCTUARY_HOLDER_BOSS_DAMAGE_REDUCTION,
  SANCTUARY_VICTORY_SUPPLY_PACKAGE,
  ZERO_SANCTUARY_HOLDER_AURA,
  isValidSanctuaryCycleId,
  parseSanctuaryCycleIndex,
  resolveSanctuaryWarClock,
  normalizeSanctuaryAltar,
  calcDistanceToSanctuaryAltar,
  isWithinSanctuaryAltar,
  clampSanctuaryBatchScore,
  computeSanctuaryContribution,
  isSanctuaryOfficialWarPvp,
  isSanctuaryHolderActive,
  computeSanctuaryHolderAura,
  applySanctuaryHolderMaxHp,
  applySanctuaryHolderBossDamageReduction,
  evaluateSanctuaryImprintEligibility,
  createSanctuaryScoreBatcher
} from './sanctuaryWar.js';

export {
  HASTE_STAGE1_ITEM_ID,
  FORM_IMPRINT_SCROLL_ID,
  PREFERRED_FORM_AUTO_HIGHEST,
  BASE_APPEARANCE_AGGRO_FORM_ID,
  HASTE_STAGE1_DURATION_SEC,
  HASTE_STAGE2_DURATION_SEC,
  TACTICAL_FORM_DURATION_SEC,
  MIN_TEMPO_SPEED_MULTIPLIER,
  MAX_TEMPO_SPEED_MULTIPLIER,
  MAX_TOTAL_MOVE_SPEED_MULTIPLIER,
  HASTE_STAGE1_SPEC,
  HASTE_STAGE2_SPECS,
  HASTE_STAGE2_ITEM_IDS,
  CLASS_TO_STAGE2_HASTE_ITEM,
  TACTICAL_FORMS,
  TACTICAL_FORM_IDS,
  MORPHED_TACTICAL_FORMS,
  MORPHED_TACTICAL_FORM_IDS,
  TACTICAL_FORMS_BY_ID,
  ZERO_TEMPO_MODIFIERS,
  isValidTacticalFormId,
  getTacticalFormById,
  isBaseAppearanceTacticalForm,
  resolveVisualTacticalFormId,
  normalizePreferredFormId,
  resolveClassStage2HasteItemId,
  getHasteItemSpec,
  canUseHasteItem,
  evaluateHasteItemUse,
  getUnlockedTacticalForms,
  resolveTacticalForm,
  resolveHasteTier,
  normalizeHasteTier,
  computeTempoModifiers,
  shouldMonsterIgnoreAggro,
  applyTacticalFormTelegraphReduction,
  normalizeActiveTempoBuffs,
  buildActiveTempoBuffsPayload
} from './tacticalForms.js';

export {
  SET_ARMOR_SLOTS,
  SET_TIER_THRESHOLDS,
  EQUIP_SETS,
  EQUIP_SETS_BY_ID,
  ITEM_ID_TO_SET_ID,
  CLASS_TO_SIGNATURE_SET_ID,
  resolveItemSetId,
  getItemSetDefinition,
  createZeroSetModifiers,
  computeEquippedSetModifiers
} from './equipSets.js';
