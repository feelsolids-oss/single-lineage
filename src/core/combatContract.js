/* ==========================================================================
   combatContract.js - 발트라 연대기 Stage 10 (P10-1) 전투 심화 핵심 기준선 계약
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·밸런스 시뮬레이터 공용 순수 ESM)
   - 1) 클래스·무기·가속·변신 공속 프레임(60Hz) 및 단발 위력(DPS) 재배분 계약
   - 2) 마법·스킬 시전 규칙(사거리·MP·선딜레이·글로벌 쿨다운·거부 사유 코드) 순수 판정
   - 3) 3계열 모션(이동 walk / 물리공격 attack / 마법시전 cast + 대기 idle) 무중첩 상태 머신
   ========================================================================== */

import { MAX_LEVEL, calcClassBaseStatsAtLevel } from './levelCurve.js';

export const COMBAT_FRAME_HZ = 60;
export const MIN_ATTACK_INTERVAL_SEC = 0.24;
export const MIN_ATTACK_FRAMES = 15; // ceil(0.24 * 60) -> 14.4 => 15f 기준 하한(0.24s 실수 클램프 병행)
export const MAX_ATTACK_INTERVAL_SEC = 2.4;
export const HASTE_BUFF_ATK_SPEED_MULT = 1.2;

export const DEFAULT_SKILL_GCD_SEC = 0.28;
export const DEFAULT_ATTACK_ANIM_CAP_SEC = 0.32;
export const DEFAULT_SKILL_ATTACK_ANIM_SEC = 0.36;
export const DEFAULT_SPELL_CAST_ANIM_SEC = 0.38;

const CROSS_WEAPON_CLASS_WEIGHT = 0.2;
const CROSS_WEAPON_FAMILY_WEIGHT = 0.8;
const CROSS_WEAPON_POWER_EXPONENT = 0.25;
const CROSS_WEAPON_OFFCLASS_FACTOR = 0.9;

export const WEAPON_FAMILIES = Object.freeze({
  greatsword: Object.freeze({
    id: 'greatsword',
    label: '양손대검·장검',
    baseIntervalSec: 0.86,
    baseFrames60: 52,
    basePowerMult: 1.0,
    effectiveRangeTiles: 1.55,
    attackDelivery: 'melee',
    motionFamily: 'attack'
  }),
  bow: Object.freeze({
    id: 'bow',
    label: '장궁·석궁',
    baseIntervalSec: 0.78,
    baseFrames60: 47,
    basePowerMult: 1.0,
    effectiveRangeTiles: 5.8,
    attackDelivery: 'bow',
    motionFamily: 'attack'
  }),
  staff: Object.freeze({
    id: 'staff',
    label: '마도 지팡이',
    baseIntervalSec: 1.06,
    baseFrames60: 64,
    basePowerMult: 1.0,
    effectiveRangeTiles: 5.3,
    attackDelivery: 'magic',
    motionFamily: 'attack'
  }),
  dual_blades: Object.freeze({
    id: 'dual_blades',
    label: '쌍수·이도류',
    baseIntervalSec: 0.68,
    baseFrames60: 41,
    basePowerMult: 1.0,
    effectiveRangeTiles: 1.42,
    attackDelivery: 'dual',
    motionFamily: 'attack'
  }),
  unarmed: Object.freeze({
    id: 'unarmed',
    label: '맨손',
    baseIntervalSec: 0.78,
    baseFrames60: 47,
    basePowerMult: 1.0,
    effectiveRangeTiles: null,
    attackDelivery: null,
    motionFamily: 'attack'
  })
});

export const CLASS_COMBAT_BASELINES = Object.freeze({
  knight: Object.freeze({
    classId: 'knight',
    signatureWeapon: 'greatsword',
    baseIntervalSec: 0.86,
    baseFrames60: 52,
    basePowerMult: 1.0,
    attackRange: 1.55,
    attackDelivery: 'melee'
  }),
  elf: Object.freeze({
    classId: 'elf',
    signatureWeapon: 'bow',
    baseIntervalSec: 0.78,
    baseFrames60: 47,
    basePowerMult: 1.0,
    attackRange: 5.8,
    attackDelivery: 'bow'
  }),
  wizard: Object.freeze({
    classId: 'wizard',
    signatureWeapon: 'staff',
    baseIntervalSec: 1.06,
    baseFrames60: 64,
    basePowerMult: 1.0,
    attackRange: 5.3,
    attackDelivery: 'magic'
  }),
  dark: Object.freeze({
    classId: 'dark',
    signatureWeapon: 'dual_blades',
    baseIntervalSec: 0.68,
    baseFrames60: 41,
    basePowerMult: 1.0,
    attackRange: 1.42,
    attackDelivery: 'dual'
  })
});

export const POLYMORPH_SPEED_BASELINES = Object.freeze({
  none: Object.freeze({
    id: null,
    label: '기본 외형',
    atkSpeedMult: 1.0,
    moveSpeedMult: 1.0,
    bonusAtk: 0
  }),
  orc: Object.freeze({
    id: 'orc',
    label: '오크 전사',
    atkSpeedMult: 1.25,
    moveSpeedMult: 1.1,
    bonusAtk: 3
  }),
  red_knight: Object.freeze({
    id: 'red_knight',
    label: '붉은 기사',
    atkSpeedMult: 1.42,
    moveSpeedMult: 1.18,
    bonusAtk: 6
  }),
  oblivion_knight: Object.freeze({
    id: 'oblivion_knight',
    label: '망각의 기사',
    atkSpeedMult: 1.6,
    moveSpeedMult: 1.25,
    bonusAtk: 10
  })
});

function clampNumber(val, lo, hi, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

export function resolveWeaponFamily(weaponOrTpl) {
  if (!weaponOrTpl) return 'unarmed';
  if (typeof weaponOrTpl === 'string') {
    const raw = weaponOrTpl.trim().toLowerCase();
    if (!raw) return 'unarmed';
    if (WEAPON_FAMILIES[raw]) return raw;
    if (raw.startsWith('dual_') || raw.startsWith('wp_dark')) return 'dual_blades';
    if (raw.startsWith('bow_') || raw.startsWith('wp_elf')) return 'bow';
    if (raw.startsWith('staff_') || raw.startsWith('wp_wiz')) return 'staff';
    if (raw.startsWith('sword_') || raw.startsWith('wp_knight')) return 'greatsword';
    return 'unarmed';
  }

  if (typeof weaponOrTpl !== 'object') return 'unarmed';
  const explicitFamily = String(weaponOrTpl.weaponFamily || weaponOrTpl.weaponType || '')
    .trim()
    .toLowerCase();
  if (explicitFamily && WEAPON_FAMILIES[explicitFamily]) {
    return explicitFamily;
  }

  const key = String(
    weaponOrTpl.templateId || weaponOrTpl.itemId || weaponOrTpl.id || ''
  )
    .trim()
    .toLowerCase();
  const sprite = String(weaponOrTpl.sprite || weaponOrTpl.iconType || '')
    .trim()
    .toLowerCase();

  if (
    key.startsWith('dual_') ||
    key.startsWith('wp_dark') ||
    sprite.startsWith('dual_')
  ) {
    return 'dual_blades';
  }
  if (
    key.startsWith('bow_') ||
    key.startsWith('wp_elf') ||
    sprite.startsWith('bow_')
  ) {
    return 'bow';
  }
  if (
    key.startsWith('staff_') ||
    key.startsWith('wp_wiz') ||
    sprite.startsWith('staff_')
  ) {
    return 'staff';
  }
  if (
    key.startsWith('sword_') ||
    key.startsWith('wp_knight') ||
    sprite.startsWith('sword_')
  ) {
    return 'greatsword';
  }
  return 'unarmed';
}

export function resolveAttackSpeedProfile({
  classId = 'knight',
  classBaseInterval = null,
  classAttackRange = null,
  classAttackType = null,
  weapon = null,
  hasteActive = false,
  hasteMult = HASTE_BUFF_ATK_SPEED_MULT,
  polymorphId = null,
  polymorphMult = null,
  talentAtkSpeedBonus = 0,
  skillAtkSpeedBonus = 0,
  tempoSpeedMult = 1.0
} = {}) {
  const normClassId = CLASS_COMBAT_BASELINES[classId] ? classId : 'knight';
  const clsBase = CLASS_COMBAT_BASELINES[normClassId];
  const baseClsInterval =
    Number.isFinite(Number(classBaseInterval)) && Number(classBaseInterval) > 0
      ? Number(classBaseInterval)
      : clsBase.baseIntervalSec;
  const baseClsRange =
    Number.isFinite(Number(classAttackRange)) && Number(classAttackRange) > 0
      ? Number(classAttackRange)
      : clsBase.attackRange;
  const baseDelivery = classAttackType || clsBase.attackDelivery;

  const weaponFamily = resolveWeaponFamily(weapon);
  const weaponSpec = WEAPON_FAMILIES[weaponFamily] || WEAPON_FAMILIES.unarmed;
  const isUnarmed = weaponFamily === 'unarmed';
  const isSignatureWeapon = !isUnarmed && weaponFamily === clsBase.signatureWeapon;

  let unbuffedIntervalSec = baseClsInterval;
  let baseSwingPowerMult = 1.0;
  let effectiveRange = baseClsRange;
  let attackDelivery = baseDelivery;

  if (!isUnarmed && !isSignatureWeapon) {
    // 교차 계열 무기(예: 암살자/마법사/엘프의 공용 전설 대검 장착) 시 무게감 반영 및 단발 위력 재배분
    unbuffedIntervalSec = Number(
      (
        baseClsInterval * CROSS_WEAPON_CLASS_WEIGHT +
        weaponSpec.baseIntervalSec * CROSS_WEAPON_FAMILY_WEIGHT
      ).toFixed(4)
    );
    const tempoRatio = unbuffedIntervalSec / Math.max(MIN_ATTACK_INTERVAL_SEC, baseClsInterval);
    baseSwingPowerMult = Number(
      (Math.pow(tempoRatio, CROSS_WEAPON_POWER_EXPONENT) * CROSS_WEAPON_OFFCLASS_FACTOR).toFixed(4)
    );
    if (Number.isFinite(weaponSpec.effectiveRangeTiles)) {
      effectiveRange = weaponSpec.effectiveRangeTiles;
    }
    if (weaponSpec.attackDelivery) {
      attackDelivery = weaponSpec.attackDelivery;
    }
  }

  const effHasteMult = hasteActive
    ? Math.max(1.0, Number(hasteMult) || HASTE_BUFF_ATK_SPEED_MULT)
    : 1.0;

  let effPolyMult = 1.0;
  if (Number.isFinite(Number(polymorphMult)) && Number(polymorphMult) > 0) {
    effPolyMult = Number(polymorphMult);
  } else if (polymorphId && POLYMORPH_SPEED_BASELINES[polymorphId]) {
    effPolyMult = POLYMORPH_SPEED_BASELINES[polymorphId].atkSpeedMult;
  }

  const effTalentMult = 1 + Math.max(0, Number(talentAtkSpeedBonus) || 0);
  const effSkillMult = 1 + Math.max(0, Number(skillAtkSpeedBonus) || 0);
  const effTempoMult =
    Number.isFinite(Number(tempoSpeedMult)) && Number(tempoSpeedMult) > 1
      ? Math.min(1.65, Number(tempoSpeedMult))
      : 1.0;
  const totalSpeedMult = Number(
    (effHasteMult * effPolyMult * effTalentMult * effSkillMult * effTempoMult).toFixed(6)
  );

  const rawIntervalSec = unbuffedIntervalSec / Math.max(0.1, totalSpeedMult);
  const clampedByFloor = rawIntervalSec < MIN_ATTACK_INTERVAL_SEC;
  const attackInterval = clampNumber(
    rawIntervalSec,
    MIN_ATTACK_INTERVAL_SEC,
    MAX_ATTACK_INTERVAL_SEC,
    baseClsInterval
  );

  // 0.24s(15f) 하한 도달 시 초과 가속분의 50%를 단발 위력으로 보존해 공속->DPS 단조 증가 보장
  const overcapRatio = clampedByFloor ? MIN_ATTACK_INTERVAL_SEC / Math.max(0.05, rawIntervalSec) : 1.0;
  const overcapPowerMult = clampedByFloor ? 1 + (overcapRatio - 1) * 0.5 : 1.0;
  const swingPowerMult = Number((baseSwingPowerMult * overcapPowerMult).toFixed(4));

  const attackFrames = Math.max(
    MIN_ATTACK_FRAMES,
    Math.round(attackInterval * COMBAT_FRAME_HZ)
  );
  const attacksPerSec = Number((1 / attackInterval).toFixed(4));

  return {
    classId: normClassId,
    weaponFamily,
    signatureWeapon: clsBase.signatureWeapon,
    isSignatureWeapon,
    isUnarmed,
    unbuffedIntervalSec,
    totalSpeedMult,
    attackInterval,
    attackFrames,
    attacksPerSec,
    swingPowerMult,
    attackRange: effectiveRange,
    attackDelivery,
    clampedByFloor
  };
}

export function calcExpectedSwingDamage({
  atk = 1,
  targetDef = 0,
  swingPowerMult = 1.0,
  critChance = 0,
  doubleHitChance = 0,
  targetTags = null,
  weaponVsTags = null,
  skillVsTags = null,
  holyWaterActive = false,
  calcDamageFn = null
} = {}) {
  const pC = clampNumber(critChance, 0, 1, 0);
  const pD = clampNumber(doubleHitChance, 0, 1, 0);
  const mult = Math.max(0.1, Number(swingPowerMult) || 1.0);

  const evalHit = (isCrit, isDouble) => {
    if (typeof calcDamageFn === 'function') {
      return calcDamageFn({
        atk,
        targetDef,
        damageMult: mult,
        isCrit,
        isDouble,
        targetTags,
        weaponVsTags,
        skillVsTags,
        holyWaterActive
      });
    }
    const def = Number(targetDef) || 0;
    const mitigation = def >= 0 ? 65 / (65 + def) : 2 - 65 / (65 - def);
    let raw = Math.max(1, Math.max(0, Number(atk) || 0) * mult * mitigation);
    if (isCrit) raw *= 1.6;
    if (isDouble) raw *= 1.75;
    return Math.max(1, Math.round(raw));
  };

  const d00 = evalHit(false, false);
  const d10 = evalHit(true, false);
  const d01 = evalHit(false, true);
  const d11 = evalHit(true, true);

  return (
    (1 - pC) * (1 - pD) * d00 +
    pC * (1 - pD) * d10 +
    (1 - pC) * pD * d01 +
    pC * pD * d11
  );
}

export function calcExpectedBasicDps({
  atk = 1,
  targetDef = 0,
  attackInterval = 0.86,
  hitRate = 0.9,
  critChance = 0,
  doubleHitChance = 0,
  swingPowerMult = 1.0,
  extraSplashTargets = 0,
  splashDamageMult = 0.45,
  targetTags = null,
  weaponVsTags = null,
  holyWaterActive = false,
  calcDamageFn = null
} = {}) {
  const interval = Math.max(MIN_ATTACK_INTERVAL_SEC, Number(attackInterval) || 0.86);
  const hit = clampNumber(hitRate, 0.05, 1.0, 0.9);
  const avgPrimarySwing = calcExpectedSwingDamage({
    atk,
    targetDef,
    swingPowerMult,
    critChance,
    doubleHitChance,
    targetTags,
    weaponVsTags,
    holyWaterActive,
    calcDamageFn
  });

  let avgTotalPerAttack = avgPrimarySwing;
  const splashCnt = Math.max(0, Math.min(3, Math.floor(Number(extraSplashTargets) || 0)));
  if (splashCnt > 0) {
    const avgSplashSwing = calcExpectedSwingDamage({
      atk,
      targetDef,
      swingPowerMult: (Number(swingPowerMult) || 1.0) * (Number(splashDamageMult) || 0.45),
      critChance,
      doubleHitChance: 0,
      targetTags,
      weaponVsTags,
      holyWaterActive,
      calcDamageFn
    });
    avgTotalPerAttack += splashCnt * avgSplashSwing;
  }

  const swingsPerSec = (1 / interval) * hit;
  return Number((avgTotalPerAttack * swingsPerSec).toFixed(4));
}

export function estimateSkillCycleMultiplier(cls, stats, { includeAoe = true, level = null } = {}) {
  const sk = cls?.primarySkill;
  if (!sk) return 1.12;
  const effLevel = level !== null && level !== undefined ? Math.max(1, Math.floor(Number(level) || 1)) : null;
  const interval = Math.max(
    MIN_ATTACK_INTERVAL_SEC,
    Number(stats?.effAtkInterval ?? stats?.attackInterval ?? cls?.attackInterval) || 0.85
  );
  const crit = clampNumber(stats?.crit ?? cls?.critChance, 0, 0.78, 0.12);

  let bonus = 0;
  if (effLevel === null || isSkillUnlocked(sk, effLevel)) {
    const shots = includeAoe || !sk.aoeRadius ? Number(sk.shots) || 1 : 1;
    const aoeFactor = includeAoe && sk.aoeRadius ? 1.15 : 1.0;
    const critFactor =
      includeAoe || !sk.aoeRadius ? (sk.guaranteedCrit ? 1.6 / (1 + crit * 0.6) : 1.0) : 1.0;
    const skillPower = (Number(sk.damageMult) || 1) * shots * aoeFactor * critFactor;
    const cd = Math.max(2.5, Number(sk.cooldown) || 6.0);
    bonus += ((skillPower - 1) * interval) / (cd * 1.45);
  }

  // 비대칭 보조 공격/버프 스킬(마력 탄환 평타 치환, 질풍의 활, 속박 화살, 마력 흡수) 사이클 보정
  const extraDefs = Array.isArray(cls?.skillTree) ? cls.skillTree : [];
  for (const ex of extraDefs) {
    if (!ex || ex.id === sk.id) continue;
    if (effLevel !== null && !isSkillUnlocked(ex, effLevel)) continue;
    if (ex.id === 'mana_bolt' && ex.isBasicReplace) {
      // 보존 MP(20%) 가드 하 마나 순환 범위 내 유효 치환 업타임 반영
      bonus += Math.max(0, (Number(ex.damageMult) || 1.38) - 1) * 0.1;
    } else if (ex.id === 'gale_bow') {
      const dur = Math.max(0, Number(ex.duration) || 10);
      const cd = Math.max(4, Number(ex.cooldown) || 16);
      const uptime = Math.min(0.55, (dur / cd) * 0.75);
      bonus += uptime * (Number(ex.atkSpeedBonus) || 0.15) * 0.18;
    } else if (ex.id === 'bind_arrow') {
      const cd = Math.max(3, Number(ex.cooldown) || 8.5);
      bonus += (((Number(ex.damageMult) || 1.55) - 1) * interval) / (cd * 2.2);
    } else if (ex.id === 'mana_drain') {
      const cd = Math.max(4, Number(ex.cooldown) || 11);
      bonus += (((Number(ex.damageMult) || 1.35) - 1) * interval) / (cd * 2.4);
    }
  }

  return 1 + Math.min(0.27, Math.max(0.1, bonus));
}

export function calcExpectedCombatDps({
  cls,
  stats,
  targetDef = 0,
  includeAoe = true,
  targetTags = null,
  weaponVsTags = null,
  holyWaterActive = false,
  calcDamageFn = null
} = {}) {
  const interval = Math.max(
    MIN_ATTACK_INTERVAL_SEC,
    Number(stats?.effAtkInterval ?? stats?.attackInterval ?? cls?.attackInterval) || 0.85
  );
  const avgSwing = calcExpectedSwingDamage({
    atk: stats?.atk ?? cls?.baseAtk ?? 10,
    targetDef,
    swingPowerMult: stats?.swingPowerMult ?? 1.0,
    critChance: stats?.crit ?? cls?.critChance ?? 0,
    doubleHitChance: stats?.doubleHitChance ?? cls?.doubleHitChance ?? 0,
    targetTags,
    weaponVsTags,
    holyWaterActive,
    calcDamageFn
  });
  const hitRate = clampNumber(stats?.hitRate ?? cls?.hitRate, 0.05, 1.0, 0.9);
  const swingsPerSec = (1 / interval) * hitRate;
  const skillMult = estimateSkillCycleMultiplier(cls, { ...stats, effAtkInterval: interval }, { includeAoe });
  return avgSwing * swingsPerSec * skillMult;
}

// ============================================================================
// 2) 마법·스킬 시전 규칙 (Magic & Skill Casting Contract)
// ============================================================================

export const CAST_REJECT_CODES = Object.freeze({
  OK: 'OK',
  NO_SKILL: 'NO_SKILL',
  SKILL_LOCKED: 'SKILL_LOCKED',
  BASIC_REPLACE_PASSIVE: 'BASIC_REPLACE_PASSIVE',
  CASTER_DEAD: 'CASTER_DEAD',
  SAFE_ZONE_BLOCKED: 'SAFE_ZONE_BLOCKED',
  CASTER_STUNNED: 'CASTER_STUNNED',
  GCD_ACTIVE: 'GCD_ACTIVE',
  COOLDOWN_ACTIVE: 'COOLDOWN_ACTIVE',
  INSUFFICIENT_MP: 'INSUFFICIENT_MP',
  INSUFFICIENT_HP: 'INSUFFICIENT_HP',
  NO_TARGET: 'NO_TARGET',
  OUT_OF_RANGE: 'OUT_OF_RANGE'
});

export const BASE_LEVEL_CLASS_SKILL_COUNTS = Object.freeze({
  knight: 2,
  elf: 4,
  dark: 2,
  wizard: 6
});

export const TOME_CLASS_SKILL_COUNTS = Object.freeze({
  knight: 1,
  elf: 1,
  dark: 1,
  wizard: 1
});

export const ASYMMETRIC_CLASS_SKILL_COUNTS = Object.freeze({
  knight: 3,
  elf: 5,
  dark: 3,
  wizard: 7
});

export function isTomeSkill(skill) {
  return Boolean(skill && typeof skill === 'object' && skill.unlockType === 'tome');
}

export function hasLearnedTomeSkill(skillId, unlockedSkills = null) {
  const cleanId = String(skillId || '').trim();
  if (!cleanId || !unlockedSkills) return false;
  if (unlockedSkills instanceof Set) return unlockedSkills.has(cleanId);
  if (Array.isArray(unlockedSkills)) return unlockedSkills.includes(cleanId);
  if (typeof unlockedSkills === 'object') return Boolean(unlockedSkills[cleanId]);
  return false;
}

export function getSkillUnlockLevel(skill) {
  if (!skill || typeof skill !== 'object') return 1;
  const lv = Math.floor(Number(skill.unlockLevel));
  if (!Number.isFinite(lv) || lv < 1) return 1;
  return Math.min(MAX_LEVEL, lv);
}

export function isSkillUnlocked(
  skill,
  level = 1,
  { bypassUnlock = false, unlockedSkills = null } = {}
) {
  if (!skill || typeof skill !== 'object') return false;
  if (bypassUnlock === true) return true;
  const curLv = Math.max(1, Math.floor(Number(level) || 1));
  if (curLv < getSkillUnlockLevel(skill)) return false;
  if (isTomeSkill(skill)) {
    return hasLearnedTomeSkill(skill.id, unlockedSkills);
  }
  return true;
}

export function evaluateSkillUnlock(
  skill,
  level = 1,
  { bypassUnlock = false, unlockedSkills = null } = {}
) {
  const requiredLevel = getSkillUnlockLevel(skill);
  const currentLevel = Math.max(1, Math.floor(Number(level) || 1));
  const levelMet = Boolean(skill && (bypassUnlock === true || currentLevel >= requiredLevel));
  const deficitLevels = levelMet ? 0 : Math.max(0, requiredLevel - currentLevel);

  if (!isTomeSkill(skill)) {
    return {
      unlocked: levelMet,
      requiredLevel,
      currentLevel,
      deficitLevels
    };
  }

  const tomeLearned = bypassUnlock === true || hasLearnedTomeSkill(skill.id, unlockedSkills);
  const unlocked = Boolean(skill && levelMet && tomeLearned);
  let lockReason = null;
  if (!unlocked) {
    if (!levelMet && !tomeLearned) lockReason = 'LOCKED_LEVEL_AND_TOME';
    else if (!tomeLearned) lockReason = 'LOCKED_TOME';
    else lockReason = 'LOCKED_LEVEL';
  }

  return {
    unlocked,
    requiredLevel,
    currentLevel,
    deficitLevels,
    unlockType: 'tome',
    requiredTomeId: skill.requiredTomeId || null,
    tomeLearned,
    lockReason
  };
}

export function getClassSkillDefs(cls) {
  if (!cls || typeof cls !== 'object') return [];
  if (Array.isArray(cls.skillTree) && cls.skillTree.length > 0) {
    return cls.skillTree;
  }
  const fallback = [];
  if (cls.primarySkill && typeof cls.primarySkill === 'object') fallback.push(cls.primarySkill);
  if (
    cls.secondarySkill &&
    typeof cls.secondarySkill === 'object' &&
    cls.secondarySkill.id !== cls.primarySkill?.id
  ) {
    fallback.push(cls.secondarySkill);
  }
  return fallback;
}

export function findClassSkill(cls, skillId) {
  const cleanId = String(skillId || '').trim();
  if (!cls || !cleanId) return null;
  if (cls.skillsById && cls.skillsById[cleanId]) return cls.skillsById[cleanId];
  return getClassSkillDefs(cls).find((s) => s && s.id === cleanId) || null;
}

export function getUnlockedClassSkills(cls, level = 1, opts = {}) {
  return getClassSkillDefs(cls).filter((sk) => isSkillUnlocked(sk, level, opts));
}

export const SKILL_CAST_PROFILES = Object.freeze({
  shock_stun: Object.freeze({
    skillId: 'shock_stun',
    category: 'physical_skill',
    motionFamily: 'attack',
    targetType: 'enemy',
    allowInSafeZone: false,
    castLeadSec: 0,
    gcdSec: 0.25,
    animDurationSec: 0.36,
    cancelLockSec: 0.12,
    rangeBonusTiles: 0.9
  }),
  triple_arrow: Object.freeze({
    skillId: 'triple_arrow',
    category: 'physical_skill',
    motionFamily: 'attack',
    targetType: 'enemy',
    allowInSafeZone: false,
    castLeadSec: 0,
    volleyIntervalSec: 0.095,
    gcdSec: 0.25,
    animDurationSec: 0.36,
    cancelLockSec: 0.12,
    rangeBonusTiles: 0.9
  }),
  shadow_strike: Object.freeze({
    skillId: 'shadow_strike',
    category: 'physical_skill',
    motionFamily: 'attack',
    targetType: 'enemy',
    allowInSafeZone: false,
    castLeadSec: 0,
    gcdSec: 0.25,
    animDurationSec: 0.36,
    cancelLockSec: 0.12,
    fixedCastRangeTiles: 4.2
  }),
  meteor_strike: Object.freeze({
    skillId: 'meteor_strike',
    category: 'magic_spell',
    motionFamily: 'cast',
    targetType: 'enemy',
    allowInSafeZone: false,
    castLeadSec: 0.28,
    gcdSec: 0.3,
    animDurationSec: 0.4,
    cancelLockSec: 0.16,
    rangeBonusTiles: 0.9
  }),
  counter_stance: Object.freeze({
    skillId: 'counter_stance',
    category: 'stance_buff',
    motionFamily: 'cast',
    targetType: 'self',
    allowInSafeZone: true,
    castLeadSec: 0.1,
    gcdSec: 0.28,
    animDurationSec: 0.34,
    cancelLockSec: 0.1
  }),
  soul_convert: Object.freeze({
    skillId: 'soul_convert',
    category: 'magic_spell',
    motionFamily: 'cast',
    targetType: 'self',
    allowInSafeZone: true,
    castLeadSec: 0.12,
    gcdSec: 0.28,
    animDurationSec: 0.34,
    cancelLockSec: 0.1,
    minSurviveHp: 50
  }),
  mass_heal: Object.freeze({
    skillId: 'mass_heal',
    category: 'magic_spell',
    motionFamily: 'cast',
    targetType: 'aoe_ally',
    allowInSafeZone: true,
    castLeadSec: 0.14,
    gcdSec: 0.3,
    animDurationSec: 0.38,
    cancelLockSec: 0.12,
    aoeRadiusTiles: 7
  }),
  shadow_evasion: Object.freeze({
    skillId: 'shadow_evasion',
    category: 'stance_buff',
    motionFamily: 'cast',
    targetType: 'self',
    allowInSafeZone: true,
    castLeadSec: 0.1,
    gcdSec: 0.28,
    animDurationSec: 0.34,
    cancelLockSec: 0.1
  }),
  gale_bow: Object.freeze({
    skillId: 'gale_bow',
    category: 'stance_buff',
    motionFamily: 'cast',
    targetType: 'self',
    allowInSafeZone: true,
    castLeadSec: 0.08,
    gcdSec: 0.28,
    animDurationSec: 0.32,
    cancelLockSec: 0.1
  }),
  bind_arrow: Object.freeze({
    skillId: 'bind_arrow',
    category: 'physical_skill',
    motionFamily: 'attack',
    targetType: 'enemy',
    allowInSafeZone: false,
    castLeadSec: 0,
    gcdSec: 0.25,
    animDurationSec: 0.35,
    cancelLockSec: 0.12,
    rangeBonusTiles: 0.9
  }),
  mana_bolt: Object.freeze({
    skillId: 'mana_bolt',
    category: 'basic_replace_magic',
    motionFamily: 'attack',
    targetType: 'enemy',
    allowInSafeZone: false,
    castLeadSec: 0,
    gcdSec: 0,
    animDurationSec: 0.32,
    cancelLockSec: 0,
    rangeBonusTiles: 0,
    isBasicReplace: true
  }),
  single_heal: Object.freeze({
    skillId: 'single_heal',
    category: 'magic_spell',
    motionFamily: 'cast',
    targetType: 'self_or_ally',
    allowInSafeZone: true,
    castLeadSec: 0.1,
    gcdSec: 0.28,
    animDurationSec: 0.34,
    cancelLockSec: 0.1,
    allyRangeTiles: 6
  }),
  mana_shield: Object.freeze({
    skillId: 'mana_shield',
    category: 'stance_buff',
    motionFamily: 'cast',
    targetType: 'self',
    allowInSafeZone: true,
    castLeadSec: 0.1,
    gcdSec: 0.28,
    animDurationSec: 0.34,
    cancelLockSec: 0.1
  }),
  mana_drain: Object.freeze({
    skillId: 'mana_drain',
    category: 'magic_spell',
    motionFamily: 'cast',
    targetType: 'enemy',
    allowInSafeZone: false,
    castLeadSec: 0.12,
    gcdSec: 0.28,
    animDurationSec: 0.36,
    cancelLockSec: 0.12,
    rangeBonusTiles: 0.7,
    minSurviveHp: 45
  }),
  ironwall_roar: Object.freeze({
    skillId: 'ironwall_roar',
    category: 'stance_buff',
    motionFamily: 'cast',
    targetType: 'self',
    allowInSafeZone: true,
    castLeadSec: 0.1,
    gcdSec: 0.28,
    animDurationSec: 0.36,
    cancelLockSec: 0.1
  }),
  spirit_pierce_arrow: Object.freeze({
    skillId: 'spirit_pierce_arrow',
    category: 'physical_skill',
    motionFamily: 'attack',
    targetType: 'enemy',
    allowInSafeZone: false,
    castLeadSec: 0,
    gcdSec: 0.26,
    animDurationSec: 0.36,
    cancelLockSec: 0.12,
    rangeBonusTiles: 1.1
  }),
  holy_light_judgment: Object.freeze({
    skillId: 'holy_light_judgment',
    category: 'magic_spell',
    motionFamily: 'cast',
    targetType: 'enemy',
    allowInSafeZone: false,
    castLeadSec: 0.2,
    gcdSec: 0.3,
    animDurationSec: 0.38,
    cancelLockSec: 0.14,
    rangeBonusTiles: 0.9,
    aoeRadiusTiles: 2.6
  }),
  abyss_fang: Object.freeze({
    skillId: 'abyss_fang',
    category: 'stance_buff',
    motionFamily: 'cast',
    targetType: 'self',
    allowInSafeZone: true,
    castLeadSec: 0.08,
    gcdSec: 0.28,
    animDurationSec: 0.34,
    cancelLockSec: 0.1
  }),
  light_of_heal: Object.freeze({
    skillId: 'light_of_heal',
    category: 'magic_spell',
    motionFamily: 'cast',
    targetType: 'self',
    allowInSafeZone: true,
    castLeadSec: 0.12,
    gcdSec: 0.28,
    animDurationSec: 0.34,
    cancelLockSec: 0.1
  }),
  greater_heal: Object.freeze({
    skillId: 'greater_heal',
    category: 'magic_spell',
    motionFamily: 'cast',
    targetType: 'self',
    allowInSafeZone: true,
    castLeadSec: 0.12,
    gcdSec: 0.28,
    animDurationSec: 0.34,
    cancelLockSec: 0.1
  })
});

export function resolveSkillCastSpec(skill, cls = null, derivedStats = null) {
  if (!skill || typeof skill !== 'object') return null;
  const skillId = String(skill.id || '').trim();
  const preset = SKILL_CAST_PROFILES[skillId] || null;
  const isSelfOrBuff =
    Number(skill.healBase) > 0 ||
    Number(skill.hpCost) > 0 ||
    Number(skill.duration) > 0 ||
    skill.targetType === 'self' ||
    skill.targetType === 'aoe_ally';
  const isMagic =
    preset?.category === 'magic_spell' ||
    skill.isMagic === true ||
    Number(skill.healBase) > 0 ||
    Number(skill.hpCost) > 0 ||
    cls?.attackType === 'magic';

  const category = preset?.category || (isMagic ? 'magic_spell' : 'physical_skill');
  const motionFamily =
    preset?.motionFamily ||
    (category === 'magic_spell' || category === 'stance_buff' ? 'cast' : 'attack');
  const targetType = preset?.targetType || (isSelfOrBuff ? 'self' : 'enemy');
  const allowInSafeZone =
    skill.allowInSafeZone !== undefined
      ? Boolean(skill.allowInSafeZone)
      : preset
        ? preset.allowInSafeZone
        : targetType !== 'enemy';

  const baseAttackRange = Number(
    derivedStats?.attackRange ?? cls?.attackRange ?? 1.55
  );
  let castRangeTiles = 0;
  if (targetType === 'enemy') {
    if (Number.isFinite(Number(skill.castRange)) && Number(skill.castRange) > 0) {
      castRangeTiles = Number(skill.castRange);
    } else if (preset?.fixedCastRangeTiles) {
      castRangeTiles = preset.fixedCastRangeTiles;
    } else {
      castRangeTiles = Number((baseAttackRange + (preset?.rangeBonusTiles ?? 0.9)).toFixed(4));
    }
  }

  const mpCost = Math.max(0, Number(skill.mpCost) || 0);
  const hpCost = Math.max(0, Number(skill.hpCost) || 0);
  const minSurviveHp =
    hpCost > 0
      ? Math.max(hpCost + 1, Number(skill.minSurviveHp ?? preset?.minSurviveHp ?? hpCost + 1))
      : 0;
  const aoeRadiusTiles = Math.max(
    0,
    Number(skill.aoeRadius ?? preset?.aoeRadiusTiles ?? 0) || 0
  );
  const durationSec = Math.max(0, Number(skill.duration) || 0);
  const cooldownSec = Math.max(0, Number(skill.cooldown) || 0);
  const castLeadSec = Math.max(
    0,
    Number(skill.castLeadSec ?? preset?.castLeadSec ?? 0)
  );
  const gcdSec = Math.max(
    0,
    Number(skill.gcdSec ?? preset?.gcdSec ?? DEFAULT_SKILL_GCD_SEC)
  );
  const animDurationSec = Math.max(
    0.16,
    Number(
      skill.animDurationSec ??
        preset?.animDurationSec ??
        (motionFamily === 'cast' ? DEFAULT_SPELL_CAST_ANIM_SEC : DEFAULT_SKILL_ATTACK_ANIM_SEC)
    )
  );
  const cancelLockSec = Math.max(
    0,
    Math.min(animDurationSec, Number(skill.cancelLockSec ?? preset?.cancelLockSec ?? 0.12))
  );

  return {
    skillId,
    name: String(skill.name || skillId || '스킬'),
    category,
    motionFamily,
    targetType,
    allowInSafeZone,
    mpCost,
    hpCost,
    minSurviveHp,
    aoeRadiusTiles,
    durationSec,
    cooldownSec,
    castRangeTiles,
    castLeadSec,
    gcdSec,
    animDurationSec,
    cancelLockSec
  };
}

export function evaluateSkillCast({
  skill = null,
  cls = null,
  player = null,
  derivedStats = null,
  actorState = null,
  cooldownRemaining = null,
  target = null,
  distanceTiles = null,
  inSafeZone = false,
  enforceUnlockLevel = false,
  unlockedSkills = null
} = {}) {
  const spec = resolveSkillCastSpec(skill, cls, derivedStats);
  if (!spec) {
    return { allowed: false, code: CAST_REJECT_CODES.NO_SKILL, spec: null };
  }

  if (!player || !(Number(player.hp ?? 1) > 0)) {
    return { allowed: false, code: CAST_REJECT_CODES.CASTER_DEAD, spec };
  }

  if (enforceUnlockLevel) {
    const unlockCheck = evaluateSkillUnlock(skill, player.level, {
      unlockedSkills: unlockedSkills ?? player.unlockedSkills ?? player.unlocked_skills ?? null
    });
    if (!unlockCheck.unlocked) {
      return {
        allowed: false,
        code: CAST_REJECT_CODES.SKILL_LOCKED,
        spec,
        requiredLevel: unlockCheck.requiredLevel,
        currentLevel: unlockCheck.currentLevel,
        deficitLevels: unlockCheck.deficitLevels,
        unlockType: unlockCheck.unlockType || 'level',
        requiredTomeId: unlockCheck.requiredTomeId || null,
        tomeLearned: unlockCheck.tomeLearned ?? true,
        lockReason: unlockCheck.lockReason || 'LOCKED_LEVEL'
      };
    }
  }

  if (inSafeZone && !spec.allowInSafeZone) {
    return { allowed: false, code: CAST_REJECT_CODES.SAFE_ZONE_BLOCKED, spec };
  }

  if (Number(actorState?.stunTimer) > 0 || actorState?.cannotAct === true) {
    return {
      allowed: false,
      code: CAST_REJECT_CODES.CASTER_STUNNED,
      spec,
      remainingSec: Math.max(0, Number(actorState?.stunTimer) || 0)
    };
  }

  const gcdRem = Math.max(0, Number(actorState?.skillGcdTimer) || 0);
  if (gcdRem > 0) {
    return {
      allowed: false,
      code: CAST_REJECT_CODES.GCD_ACTIVE,
      spec,
      remainingSec: Number(gcdRem.toFixed(3))
    };
  }

  const cdRem = Math.max(0, Number(cooldownRemaining) || 0);
  if (cdRem > 0) {
    return {
      allowed: false,
      code: CAST_REJECT_CODES.COOLDOWN_ACTIVE,
      spec,
      remainingSec: Number(cdRem.toFixed(3))
    };
  }

  const currentMp = Math.max(0, Number(player.mp) || 0);
  if (currentMp < spec.mpCost) {
    return {
      allowed: false,
      code: CAST_REJECT_CODES.INSUFFICIENT_MP,
      spec,
      requiredMp: spec.mpCost,
      currentMp,
      deficitMp: Number((spec.mpCost - currentMp).toFixed(2))
    };
  }

  const currentHp = Math.max(0, Number(player.hp) || 0);
  if (spec.hpCost > 0 && (currentHp <= spec.hpCost || currentHp < spec.minSurviveHp)) {
    return {
      allowed: false,
      code: CAST_REJECT_CODES.INSUFFICIENT_HP,
      spec,
      hpCost: spec.hpCost,
      minSurviveHp: spec.minSurviveHp,
      currentHp,
      deficitHp: Number((spec.minSurviveHp - currentHp).toFixed(2))
    };
  }

  let resolvedDist = 0;
  if (spec.targetType === 'enemy') {
    if (!target || !(Number(target.hp ?? 0) > 0)) {
      return { allowed: false, code: CAST_REJECT_CODES.NO_TARGET, spec };
    }
    if (
      distanceTiles !== null &&
      distanceTiles !== undefined &&
      Number.isFinite(Number(distanceTiles)) &&
      Number(distanceTiles) >= 0
    ) {
      resolvedDist = Number(distanceTiles);
    } else if (
      Number.isFinite(Number(player.x)) &&
      Number.isFinite(Number(player.y)) &&
      Number.isFinite(Number(target.x)) &&
      Number.isFinite(Number(target.y))
    ) {
      resolvedDist = Math.hypot(Number(target.x) - Number(player.x), Number(target.y) - Number(player.y));
    }
    if (resolvedDist > spec.castRangeTiles) {
      return {
        allowed: false,
        code: CAST_REJECT_CODES.OUT_OF_RANGE,
        spec,
        distanceTiles: Number(resolvedDist.toFixed(4)),
        maxRangeTiles: spec.castRangeTiles
      };
    }
  }

  return {
    allowed: true,
    code: CAST_REJECT_CODES.OK,
    spec,
    distanceTiles: Number(resolvedDist.toFixed(4)),
    maxRangeTiles: spec.castRangeTiles,
    mpAfter: Number((currentMp - spec.mpCost).toFixed(2)),
    hpAfter: Number((currentHp - spec.hpCost).toFixed(2))
  };
}

// ============================================================================
// 3) 3계열 모션 상태 머신 계약 (이동 move/walk · 물리공격 attack · 마법시전 cast + 대기 idle)
//    - 네트워크 동기화 페이로드는 기존 단일 `anim` 문자열('idle'|'walk'|'attack'|'cast')만 사용 (0바이트 추가)
//    - attackAnimTimer와 castAnimTimer의 동시 활성(>0) 원천 차단 (모션 중첩 버그 0건)
// ============================================================================

export const MOTION_STATES = Object.freeze({
  IDLE: 'idle',
  MOVE: 'walk',
  ATTACK: 'attack',
  CAST: 'cast'
});

export function normalizeMotionPose(rawPose) {
  const p = String(rawPose || '').trim().toLowerCase();
  if (p === 'move' || p === 'walk' || p === 'run') return MOTION_STATES.MOVE;
  if (p === 'cast' || p === 'spell' || p === 'magic') return MOTION_STATES.CAST;
  if (p === 'attack' || p === 'swing' || p === 'skill') return MOTION_STATES.ATTACK;
  if (p === 'hurt') return 'hurt';
  return MOTION_STATES.IDLE;
}

export function createMotionState(initial = {}) {
  return {
    pose: normalizeMotionPose(initial.pose),
    attackAnimTimer: Math.max(0, Number(initial.attackAnimTimer) || 0),
    castAnimTimer: Math.max(0, Number(initial.castAnimTimer) || 0),
    castLockTimer: Math.max(0, Number(initial.castLockTimer) || 0),
    skillGcdTimer: Math.max(0, Number(initial.skillGcdTimer) || 0)
  };
}

export function stepMotionTimers(actorState, dtRaw) {
  if (!actorState || typeof actorState !== 'object') return null;
  const dt = Math.max(0, Number(dtRaw) || 0);
  if ((actorState.attackAnimTimer || 0) > 0) {
    actorState.attackAnimTimer = Math.max(0, actorState.attackAnimTimer - dt);
  } else {
    actorState.attackAnimTimer = 0;
  }
  if ((actorState.castAnimTimer || 0) > 0) {
    actorState.castAnimTimer = Math.max(0, actorState.castAnimTimer - dt);
  } else {
    actorState.castAnimTimer = 0;
  }
  if ((actorState.castLockTimer || 0) > 0) {
    actorState.castLockTimer = Math.max(0, actorState.castLockTimer - dt);
  } else {
    actorState.castLockTimer = 0;
  }
  if ((actorState.skillGcdTimer || 0) > 0) {
    actorState.skillGcdTimer = Math.max(0, actorState.skillGcdTimer - dt);
  } else {
    actorState.skillGcdTimer = 0;
  }
  return actorState;
}

export function triggerMotionAction(actorState, action, opts = {}) {
  if (!actorState || typeof actorState !== 'object') return MOTION_STATES.IDLE;
  const kind = normalizeMotionPose(action);
  const rawAction = String(action || '').trim().toLowerCase();

  if (rawAction === 'reset') {
    actorState.attackAnimTimer = 0;
    actorState.castAnimTimer = 0;
    actorState.castLockTimer = 0;
    actorState.skillGcdTimer = 0;
    actorState.pose = MOTION_STATES.IDLE;
    return actorState.pose;
  }

  if (Number(opts.gcdSec) > 0) {
    actorState.skillGcdTimer = Math.max(
      Number(actorState.skillGcdTimer) || 0,
      Number(opts.gcdSec)
    );
  }

  if (kind === MOTION_STATES.CAST) {
    const dur = Math.max(0.16, Number(opts.durationSec) || DEFAULT_SPELL_CAST_ANIM_SEC);
    const lock = Math.max(0, Math.min(dur, Number(opts.lockSec ?? 0.14)));
    // 시전 진입 시 잔여 물리 공격 모션을 즉시 클리어해 중첩 차단
    actorState.attackAnimTimer = 0;
    actorState.castAnimTimer = Math.max(Number(actorState.castAnimTimer) || 0, dur);
    actorState.castLockTimer = Math.max(Number(actorState.castLockTimer) || 0, lock);
    actorState.pose = MOTION_STATES.CAST;
    return actorState.pose;
  }

  if (kind === MOTION_STATES.ATTACK) {
    const dur = Math.max(0.12, Number(opts.durationSec) || DEFAULT_ATTACK_ANIM_CAP_SEC);
    // 마법 시전 선딜레이(castLockTimer) 중에는 평타 모션이 시전 모션을 덮어쓰지 않도록 보호
    if ((Number(actorState.castLockTimer) || 0) > 0 && !opts.interruptCast) {
      actorState.attackAnimTimer = 0;
      actorState.pose = MOTION_STATES.CAST;
      return actorState.pose;
    }
    actorState.castAnimTimer = 0;
    actorState.castLockTimer = 0;
    actorState.attackAnimTimer = Math.max(Number(actorState.attackAnimTimer) || 0, dur);
    actorState.pose = MOTION_STATES.ATTACK;
    return actorState.pose;
  }

  if (kind === MOTION_STATES.MOVE) {
    if ((Number(actorState.castLockTimer) || 0) > 0 && !opts.forceCancel) {
      actorState.pose = MOTION_STATES.CAST;
      return actorState.pose;
    }
    actorState.attackAnimTimer = 0;
    actorState.castAnimTimer = 0;
    actorState.castLockTimer = 0;
    actorState.pose = MOTION_STATES.MOVE;
    return actorState.pose;
  }

  actorState.attackAnimTimer = 0;
  actorState.castAnimTimer = 0;
  actorState.castLockTimer = 0;
  actorState.pose = MOTION_STATES.IDLE;
  return actorState.pose;
}

export function resolveEntityMotionPose(
  actorState,
  { moved = false, forceMoveCancel = false } = {}
) {
  if (!actorState || typeof actorState !== 'object') return MOTION_STATES.IDLE;

  const castLock = Number(actorState.castLockTimer) || 0;
  let castTimer = Number(actorState.castAnimTimer) || 0;
  let atkTimer = Number(actorState.attackAnimTimer) || 0;

  // 불변식: castAnimTimer와 attackAnimTimer는 동시에 > 0 일 수 없음 (cast 우선)
  if (castTimer > 0 && atkTimer > 0) {
    atkTimer = 0;
    actorState.attackAnimTimer = 0;
  }

  if (moved) {
    if (forceMoveCancel) {
      actorState.castAnimTimer = 0;
      actorState.castLockTimer = 0;
      actorState.attackAnimTimer = 0;
      actorState.pose = MOTION_STATES.MOVE;
      return actorState.pose;
    }
    if (castLock > 0 && castTimer > 0) {
      actorState.pose = MOTION_STATES.CAST;
      return actorState.pose;
    }
    // 실제 타일 이동 발생 시 후딜레이(backswing) 잔상을 정리해 스윙 고정 미끄러짐(문워크) 방지
    actorState.castAnimTimer = 0;
    actorState.castLockTimer = 0;
    actorState.attackAnimTimer = 0;
    actorState.pose = MOTION_STATES.MOVE;
    return actorState.pose;
  }

  if (castTimer > 0) {
    actorState.pose = MOTION_STATES.CAST;
    return actorState.pose;
  }
  if (atkTimer > 0) {
    actorState.pose = MOTION_STATES.ATTACK;
    return actorState.pose;
  }

  actorState.pose = MOTION_STATES.IDLE;
  return actorState.pose;
}

export function buildClassWeaponDpsMatrix({
  classesById = {},
  itemsList = [],
  level = 25,
  targetDef = 84,
  hasteActive = false,
  polymorphId = null,
  targetTags = null,
  holyWaterActive = false,
  calcDamageFn = null,
  getEnchantBonusFn = null
} = {}) {
  const rawList = Array.isArray(itemsList)
    ? itemsList
    : itemsList && typeof itemsList === 'object'
      ? Object.values(itemsList)
      : [];
  const weapons = rawList.filter(
    (it) => it && (it.slot === 'weapon' || it.equipSlot === 'weapon')
  );
  const rows = [];

  for (const classId of ['knight', 'elf', 'wizard', 'dark']) {
    const cls = classesById[classId];
    if (!cls) continue;

    const usableWeapons = weapons.filter(
      (w) => !Array.isArray(w.classes) || w.classes.length === 0 || w.classes.includes(classId)
    );

    for (const weapon of usableWeapons) {
      const enchant = Math.min(weapon.maxEnhance || 30, 6);
      const enchBonus =
        typeof getEnchantBonusFn === 'function'
          ? getEnchantBonusFn({ equipCategory: 'weapon', enchant })
          : { atk: enchant * 3, def: 0, hp: 0 };
      const polyBase =
        polymorphId && POLYMORPH_SPEED_BASELINES[polymorphId]
          ? POLYMORPH_SPEED_BASELINES[polymorphId]
          : POLYMORPH_SPEED_BASELINES.none;

      const baseStats = calcClassBaseStatsAtLevel(cls, level);
      const baseAtk = baseStats.atk;
      const totalAtk = baseAtk + (Number(weapon.atk) || 0) + (enchBonus.atk || 0) + polyBase.bonusAtk;
      const crit = Math.min(
        0.78,
        (Number(cls.critChance) || 0) + (Number(weapon.critBonus) || 0)
      );

      const speedProfile = resolveAttackSpeedProfile({
        classId,
        classBaseInterval: cls.attackInterval,
        classAttackRange: cls.attackRange,
        classAttackType: cls.attackType,
        weapon,
        hasteActive,
        polymorphId
      });

      const stats = {
        maxHp: baseStats.maxHp,
        atk: totalAtk,
        crit,
        hitRate: Number(cls.hitRate) || 0.9,
        doubleHitChance: Number(cls.doubleHitChance) || 0,
        attackInterval: speedProfile.attackInterval,
        effAtkInterval: speedProfile.attackInterval,
        swingPowerMult: speedProfile.swingPowerMult
      };

      const basicDps = calcExpectedBasicDps({
        atk: totalAtk,
        targetDef,
        attackInterval: speedProfile.attackInterval,
        hitRate: stats.hitRate,
        critChance: crit,
        doubleHitChance: stats.doubleHitChance,
        swingPowerMult: speedProfile.swingPowerMult,
        targetTags,
        weaponVsTags: weapon.vsTags || null,
        holyWaterActive,
        calcDamageFn
      });

      const combatDps = Number(
        calcExpectedCombatDps({
          cls,
          stats,
          targetDef,
          includeAoe: false,
          targetTags,
          weaponVsTags: weapon.vsTags || null,
          holyWaterActive,
          calcDamageFn
        }).toFixed(2)
      );

      rows.push({
        classId,
        weaponId: weapon.id || weapon.templateId,
        weaponName: weapon.name,
        grade: weapon.grade,
        weaponFamily: speedProfile.weaponFamily,
        isSignatureWeapon: speedProfile.isSignatureWeapon,
        polymorphId: polyBase.id,
        hasteActive: Boolean(hasteActive),
        attackInterval: speedProfile.attackInterval,
        attackFrames: speedProfile.attackFrames,
        attacksPerSec: speedProfile.attacksPerSec,
        swingPowerMult: speedProfile.swingPowerMult,
        basicDps: Number(basicDps.toFixed(2)),
        combatDps
      });
    }
  }

  return rows;
}

// ============================================================================
// 4) Stage 10 (P10-5) 4클래스 2번째 고유스킬 순수 효과·밸런스 판정 계약
//    - counter_stance(반격 태세), soul_convert(영혼 전환), mass_heal(광역 치유), shadow_evasion(그림자 회피)
// ============================================================================

function normalizeSkillMapKey(rawMap) {
  const m = String(rawMap || '').trim();
  if (m === 'village') return 'whisper_isle';
  if (m === 'forest') return 'ash_forest';
  return m || 'whisper_isle';
}

export function resolveCounterStanceHit({
  incomingDamage = 0,
  stanceActive = false,
  attackKind = 'melee',
  meleeDamageReduction = 0.25,
  counterChance = 0.45,
  counterDamageMult = 1.15,
  defenderAtk = 0,
  attackerDef = 0,
  attackerAlive = true,
  rng = Math.random,
  calcDamageFn = null
} = {}) {
  const baseDmg = Math.max(0, Math.round(Number(incomingDamage) || 0));
  const isMelee = String(attackKind || 'melee').toLowerCase() === 'melee';
  if (!stanceActive || !isMelee) {
    return {
      finalIncomingDamage: baseDmg,
      mitigatedDamage: 0,
      countered: false,
      counterDamage: 0
    };
  }

  const red = clampNumber(meleeDamageReduction, 0, 0.75, 0.25);
  const finalIncomingDamage =
    baseDmg > 0 ? Math.max(1, Math.round(baseDmg * (1 - red))) : 0;
  const mitigatedDamage = Math.max(0, baseDmg - finalIncomingDamage);

  const chance = clampNumber(counterChance, 0, 1, 0.45);
  const roll = typeof rng === 'function' ? Number(rng()) : 1;
  if (!attackerAlive || !(roll < chance)) {
    return {
      finalIncomingDamage,
      mitigatedDamage,
      countered: false,
      counterDamage: 0
    };
  }

  const mult = Math.max(0.1, Number(counterDamageMult) || 1.15);
  let counterDamage = 1;
  if (typeof calcDamageFn === 'function') {
    counterDamage = calcDamageFn({
      atk: Math.max(0, Number(defenderAtk) || 0),
      targetDef: Number(attackerDef) || 0,
      damageMult: mult,
      variance: 1.0,
      isCrit: false,
      isDouble: false
    });
  } else {
    const def = Number(attackerDef) || 0;
    const mitigation = def >= 0 ? 65 / (65 + def) : 2 - 65 / (65 - def);
    counterDamage = Math.max(
      1,
      Math.round(Math.max(0, Number(defenderAtk) || 0) * mult * mitigation)
    );
  }

  return {
    finalIncomingDamage,
    mitigatedDamage,
    countered: true,
    counterDamage: Math.max(1, Math.round(counterDamage))
  };
}

export function resolveSoulConvertEffect({
  currentHp = 0,
  maxHp = 100,
  currentMp = 0,
  maxMp = 100,
  level = 1,
  hpCost = 40,
  minSurviveHp = 50,
  mpRecoverBase = 26,
  mpRecoverPerLv = 1
} = {}) {
  const hpCur = Math.max(0, Number(currentHp) || 0);
  const hpCap = Math.max(1, Number(maxHp) || Math.max(1, hpCur));
  const mpCur = Math.max(0, Number(currentMp) || 0);
  const mpCap = Math.max(0, Number(maxMp) || mpCur);
  const cost = Math.max(1, Math.round(Number(hpCost) || 40));
  const minHp = Math.max(cost + 1, Math.round(Number(minSurviveHp) || cost + 1));

  if (!(hpCur > 0)) {
    return {
      ok: false,
      code: CAST_REJECT_CODES.CASTER_DEAD,
      hpBefore: hpCur,
      hpAfter: hpCur,
      mpBefore: mpCur,
      mpAfter: mpCur,
      hpSpent: 0,
      rawMpGain: 0,
      mpGained: 0,
      minSurviveHp: minHp
    };
  }

  if (hpCur <= cost || hpCur < minHp) {
    return {
      ok: false,
      code: CAST_REJECT_CODES.INSUFFICIENT_HP,
      hpBefore: hpCur,
      hpAfter: hpCur,
      mpBefore: mpCur,
      mpAfter: mpCur,
      hpSpent: 0,
      rawMpGain: 0,
      mpGained: 0,
      minSurviveHp: minHp
    };
  }

  const hpAfter = Math.min(hpCap, Math.max(1, hpCur - cost));
  const lv = Math.max(1, Math.floor(Number(level) || 1));
  const rawMpGain = Math.max(
    1,
    Math.round((Number(mpRecoverBase) || 26) + lv * (Number(mpRecoverPerLv) || 1))
  );
  const mpAfter = Math.min(mpCap, mpCur + rawMpGain);
  const mpGained = Math.max(0, Number((mpAfter - mpCur).toFixed(2)));

  return {
    ok: true,
    code: CAST_REJECT_CODES.OK,
    hpBefore: hpCur,
    hpAfter,
    mpBefore: mpCur,
    mpAfter,
    hpSpent: cost,
    rawMpGain,
    mpGained,
    minSurviveHp: minHp
  };
}

export function resolveMassHealTargets({
  caster = null,
  candidates = [],
  level = null,
  healBase = 95,
  healPerLv = 14,
  radiusTiles = 7.0,
  maxAoiRadiusTiles = 12.0,
  mutateTargets = false,
  nowMs = Date.now()
} = {}) {
  const casterId = String(
    caster?.id ?? caster?.character_id ?? caster?.characterId ?? caster?.nickname ?? 'self'
  ).trim() || 'self';
  const casterName = String(caster?.nickname ?? caster?.name ?? '마도사');
  const casterMap = normalizeSkillMapKey(caster?.mapId ?? caster?.map);
  const cx = Number(caster?.x ?? 0);
  const cy = Number(caster?.y ?? 0);
  const lv = Math.max(1, Math.floor(Number(level ?? caster?.level ?? 1) || 1));
  const effectiveRadius = clampNumber(
    radiusTiles,
    0.5,
    Math.max(1, Number(maxAoiRadiusTiles) || 12),
    7.0
  );
  const healAmount = Math.max(
    1,
    Math.round((Number(healBase) || 95) + lv * (Number(healPerLv) || 14))
  );

  const healedTargets = [];
  const seenIds = new Set();

  if (caster && Number(caster.hp ?? 1) > 0) {
    seenIds.add(casterId);
    const prevHp = Number(caster.hp ?? 0);
    const capHp = Number(caster.maxHp ?? Math.max(prevHp + healAmount, 1));
    const nextHp = Math.min(capHp, prevHp + healAmount);
    if (mutateTargets && Number.isFinite(prevHp) && Number.isFinite(capHp)) {
      caster.hp = nextHp;
    }
    healedTargets.push({
      id: casterId,
      name: casterName,
      isSelf: true,
      distanceTiles: 0,
      hpBefore: Number.isFinite(prevHp) ? prevHp : null,
      hpAfter: Number.isFinite(nextHp) ? nextHp : null
    });
  }

  for (const cand of Array.isArray(candidates) ? candidates : []) {
    if (!cand || typeof cand !== 'object' || cand === caster) continue;
    // 몬스터·적대 엔티티 제외 (오직 동일 맵 아군 플레이어만 치유)
    if (
      cand.isMonster === true ||
      cand.isHostile === true ||
      cand.kind === 'monster' ||
      cand.aiState !== undefined ||
      Boolean(cand.tpl?.dropTable)
    ) {
      continue;
    }
    const peerId = String(
      cand.id ?? cand.character_id ?? cand.characterId ?? cand.uid ?? ''
    ).trim();
    if (!peerId || seenIds.has(peerId)) continue;

    if (cand.hp !== undefined && cand.hp !== null && !(Number(cand.hp) > 0)) {
      continue;
    }

    const peerMap = normalizeSkillMapKey(cand.mapId ?? cand.map ?? casterMap);
    if (peerMap !== casterMap) continue;

    const px = Number(cand.x);
    const py = Number(cand.y);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(cx) || !Number.isFinite(cy)) {
      continue;
    }

    const dist = Math.hypot(px - cx, py - cy);
    if (dist > effectiveRadius) continue;

    seenIds.add(peerId);
    const hasHp = Number.isFinite(Number(cand.hp));
    const prevHp = hasHp ? Number(cand.hp) : null;
    const capHp = Number.isFinite(Number(cand.maxHp))
      ? Number(cand.maxHp)
      : prevHp !== null
        ? Math.max(prevHp, prevHp + healAmount)
        : null;
    const nextHp = prevHp !== null && capHp !== null ? Math.min(capHp, prevHp + healAmount) : null;

    if (mutateTargets && prevHp !== null && nextHp !== null) {
      cand.hp = nextHp;
    }

    healedTargets.push({
      id: peerId,
      name: String(cand.name ?? cand.nickname ?? '동료'),
      isSelf: false,
      distanceTiles: Number(dist.toFixed(4)),
      hpBefore: prevHp,
      hpAfter: nextHp
    });
  }

  const targetIds = healedTargets.map((t) => t.id);
  const allyIds = healedTargets.filter((t) => !t.isSelf).map((t) => t.id);
  const broadcastPayload = {
    type: 'mass_heal',
    skillId: 'mass_heal',
    casterId,
    casterName,
    map: casterMap,
    x: Number((Number.isFinite(cx) ? cx : 0).toFixed(2)),
    y: Number((Number.isFinite(cy) ? cy : 0).toFixed(2)),
    radius: Number(effectiveRadius.toFixed(2)),
    healAmount,
    targetIds,
    allyCount: allyIds.length,
    ts: Number(nowMs)
  };

  return {
    healAmount,
    radiusTiles: effectiveRadius,
    healedTargets,
    targetIds,
    allyIds,
    allyCount: allyIds.length,
    totalHealedCount: healedTargets.length,
    broadcastPayload
  };
}

export function resolvePlayerEvasionChance({
  baseEvasion = 0.08,
  shadowEvasionActive = false,
  meleeEvasionBonus = 0.28,
  rangedEvasionBonus = 0.28,
  attackKind = 'melee',
  isBossHit = false
} = {}) {
  const base = clampNumber(baseEvasion, 0, 0.5, 0.08);
  if (!shadowEvasionActive) {
    return isBossHit ? 0 : base;
  }
  const kind = String(attackKind || 'melee').toLowerCase();
  const isRanged = kind === 'ranged' || kind === 'projectile' || kind === 'bow' || kind === 'magic';
  const bonus = clampNumber(
    isRanged ? rangedEvasionBonus : meleeEvasionBonus,
    0,
    0.65,
    0.28
  );
  if (isBossHit) {
    return Number(Math.min(0.35, bonus * 0.5).toFixed(4));
  }
  return Number(Math.min(0.75, base + bonus).toFixed(4));
}

export function resolveManaBoltBasicReplacement({
  cls = null,
  skill = null,
  level = 1,
  mp = 0,
  maxMp = 0,
  settings = null,
  reserveRatio = null,
  enforceUnlockLevel = true
} = {}) {
  const manaBolt = skill || findClassSkill(cls, 'mana_bolt');
  const effRatio =
    reserveRatio !== null && reserveRatio !== undefined && Number.isFinite(Number(reserveRatio))
      ? clampNumber(reserveRatio, 0, 0.9, 0.2)
      : Number.isFinite(Number(settings?.mpReservePct))
        ? clampNumber(Number(settings.mpReservePct) / 100, 0, 0.9, 0.2)
        : 0.2;
  const reserveMp = Math.ceil(Math.max(0, Number(maxMp) || 0) * effRatio);

  if (!manaBolt || !manaBolt.isBasicReplace) {
    return {
      replaceWithManaBolt: false,
      fallbackToBasic: false,
      reason: 'NO_REPLACE_SKILL',
      mpCost: 0,
      damageMult: 1.0,
      reserveMp
    };
  }

  const toggleOn = Boolean(
    settings?.basicReplaceEnabled === true ||
      settings?.skillSettings?.mana_bolt?.basicReplaceEnabled === true
  );
  if (!toggleOn) {
    return {
      replaceWithManaBolt: false,
      fallbackToBasic: false,
      reason: 'TOGGLE_OFF',
      mpCost: 0,
      damageMult: 1.0,
      reserveMp
    };
  }

  if (enforceUnlockLevel && !isSkillUnlocked(manaBolt, level)) {
    return {
      replaceWithManaBolt: false,
      fallbackToBasic: true,
      reason: 'SKILL_LOCKED',
      mpCost: 0,
      damageMult: 1.0,
      reserveMp
    };
  }

  const curMp = Math.max(0, Number(mp) || 0);
  const mpCost = Math.max(0, Number(manaBolt.mpCost) || 0);

  if (curMp <= reserveMp) {
    return {
      replaceWithManaBolt: false,
      fallbackToBasic: true,
      reason: 'BELOW_RESERVE_MP',
      mpCost: 0,
      damageMult: 1.0,
      reserveMp
    };
  }

  if (curMp < mpCost || curMp - mpCost < reserveMp) {
    return {
      replaceWithManaBolt: false,
      fallbackToBasic: true,
      reason: 'INSUFFICIENT_MP',
      mpCost: 0,
      damageMult: 1.0,
      reserveMp
    };
  }

  return {
    replaceWithManaBolt: true,
    fallbackToBasic: false,
    reason: 'REPLACED',
    skillId: manaBolt.id,
    mpCost,
    damageMult: Math.max(1.0, Number(manaBolt.damageMult) || 1.38),
    reserveMp,
    mpAfter: Number((curMp - mpCost).toFixed(2))
  };
}

export function resolveSingleHealTarget({
  caster = null,
  targetAlly = null,
  candidates = [],
  level = null,
  healBase = 52,
  healPerLv = 7,
  rangeTiles = 6.0,
  mutateTarget = false
} = {}) {
  const casterId =
    String(caster?.id ?? caster?.character_id ?? caster?.characterId ?? caster?.nickname ?? 'self').trim() ||
    'self';
  const casterMap = normalizeSkillMapKey(caster?.mapId ?? caster?.map);
  const cx = Number(caster?.x ?? 0);
  const cy = Number(caster?.y ?? 0);
  const lv = Math.max(1, Math.floor(Number(level ?? caster?.level ?? 1) || 1));
  const effRange = clampNumber(rangeTiles, 0.5, 12.0, 6.0);
  const healAmount = Math.max(
    1,
    Math.round((Number(healBase) || 52) + lv * (Number(healPerLv) || 7))
  );

  const isValidPeer = (cand) => {
    if (!cand || typeof cand !== 'object' || cand === caster) return null;
    if (
      cand.isMonster === true ||
      cand.isHostile === true ||
      cand.kind === 'monster' ||
      cand.aiState !== undefined ||
      Boolean(cand.tpl?.dropTable)
    ) {
      return null;
    }
    const peerId = String(cand.id ?? cand.character_id ?? cand.characterId ?? cand.uid ?? '').trim();
    if (!peerId || peerId === casterId) return null;
    if (cand.hp !== undefined && cand.hp !== null && !(Number(cand.hp) > 0)) return null;
    const peerMap = normalizeSkillMapKey(cand.mapId ?? cand.map ?? casterMap);
    if (peerMap !== casterMap) return null;
    const px = Number(cand.x);
    const py = Number(cand.y);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(cx) || !Number.isFinite(cy)) {
      return null;
    }
    const dist = Math.hypot(px - cx, py - cy);
    if (dist > effRange) return null;
    const hpCur = Number.isFinite(Number(cand.hp)) ? Number(cand.hp) : null;
    const hpMax = Number.isFinite(Number(cand.maxHp)) ? Number(cand.maxHp) : null;
    const hpRatio = hpCur !== null && hpMax !== null && hpMax > 0 ? hpCur / hpMax : 1;
    return { ref: cand, id: peerId, name: String(cand.name ?? cand.nickname ?? '동료'), dist, hpCur, hpMax, hpRatio };
  };

  let chosen = null;
  if (targetAlly) {
    const explicit = isValidPeer(targetAlly);
    if (explicit) chosen = { ...explicit, isSelf: false };
  }

  const selfHp = Number(caster?.hp ?? 0);
  const selfMaxHp = Number(caster?.maxHp ?? Math.max(selfHp + healAmount, 1));
  const selfRatio = selfMaxHp > 0 ? selfHp / selfMaxHp : 1;

  if (!chosen) {
    const injuredPeers = [];
    for (const c of Array.isArray(candidates) ? candidates : []) {
      const info = isValidPeer(c);
      if (info && info.hpRatio < 0.995) injuredPeers.push(info);
    }
    injuredPeers.sort(
      (a, b) => a.hpRatio - b.hpRatio || a.dist - b.dist || a.id.localeCompare(b.id)
    );
    const mostInjuredPeer = injuredPeers[0] || null;
    const prioritizeSelf =
      selfRatio < 0.995 &&
      (selfRatio <= 0.75 || !mostInjuredPeer || selfRatio <= mostInjuredPeer.hpRatio);

    if (prioritizeSelf) {
      chosen = {
        ref: caster,
        id: casterId,
        name: String(caster?.nickname ?? caster?.name ?? '마도사'),
        dist: 0,
        hpCur: selfHp,
        hpMax: selfMaxHp,
        hpRatio: selfRatio,
        isSelf: true
      };
    } else if (mostInjuredPeer) {
      chosen = { ...mostInjuredPeer, isSelf: false };
    } else {
      chosen = {
        ref: caster,
        id: casterId,
        name: String(caster?.nickname ?? caster?.name ?? '마도사'),
        dist: 0,
        hpCur: selfHp,
        hpMax: selfMaxHp,
        hpRatio: selfRatio,
        isSelf: true
      };
    }
  }

  const nextHp =
    chosen.hpCur !== null && chosen.hpMax !== null
      ? Math.min(chosen.hpMax, chosen.hpCur + healAmount)
      : null;
  if (mutateTarget && chosen.ref && nextHp !== null) {
    chosen.ref.hp = nextHp;
  }

  return {
    healAmount,
    targetId: chosen.id,
    targetName: chosen.name,
    isSelf: chosen.isSelf,
    distanceTiles: Number(chosen.dist.toFixed(4)),
    hpBefore: chosen.hpCur,
    hpAfter: nextHp
  };
}

export function resolveManaShieldDamage({
  incomingDamage = 0,
  shieldActive = false,
  damageReduction = 0.22
} = {}) {
  const baseDmg = Math.max(0, Math.round(Number(incomingDamage) || 0));
  if (!shieldActive || baseDmg <= 0) {
    return {
      finalIncomingDamage: baseDmg,
      mitigatedDamage: 0
    };
  }
  const red = clampNumber(damageReduction, 0, 0.7, 0.22);
  const finalIncomingDamage = Math.max(1, Math.round(baseDmg * (1 - red)));
  return {
    finalIncomingDamage,
    mitigatedDamage: Math.max(0, baseDmg - finalIncomingDamage)
  };
}

export function resolveManaDrainEffect({
  currentHp = null,
  maxHp = null,
  hpCost = 32,
  minSurviveHp = 45,
  hpCostAlreadyPaid = false,
  currentMp = 0,
  maxMp = 100,
  mpCost = 0,
  level = 1,
  mpDrainBase = 22,
  mpDrainPerLv = 0.9,
  costAlreadyPaid = false
} = {}) {
  const mpCur = Math.max(0, Number(currentMp) || 0);
  const mpCap = Math.max(0, Number(maxMp) || mpCur);
  const mCost = Math.max(0, Number(mpCost) || 0);
  const hCost = Math.max(0, Math.round(Number(hpCost) || 0));
  const minHp = hCost > 0 ? Math.max(hCost + 1, Math.round(Number(minSurviveHp) || hCost + 1)) : 0;

  let hpBefore = null;
  let hpAfter = null;
  let hpSpent = 0;
  if (currentHp !== null && currentHp !== undefined) {
    const hpCur = Math.max(0, Number(currentHp) || 0);
    const hpCap = Math.max(1, Number(maxHp) || Math.max(1, hpCur));
    hpBefore = hpCur;
    if (!(hpCur > 0)) {
      return {
        ok: false,
        code: CAST_REJECT_CODES.CASTER_DEAD,
        hpBefore: hpCur,
        hpAfter: hpCur,
        hpSpent: 0,
        minSurviveHp: minHp,
        mpBefore: mpCur,
        mpAfterCost: mpCur,
        mpAfter: mpCur,
        rawMpDrain: 0,
        mpRecovered: 0,
        netMpDelta: 0
      };
    }
    if (!hpCostAlreadyPaid && hCost > 0 && (hpCur <= hCost || hpCur < minHp)) {
      return {
        ok: false,
        code: CAST_REJECT_CODES.INSUFFICIENT_HP,
        hpBefore: hpCur,
        hpAfter: hpCur,
        hpSpent: 0,
        minSurviveHp: minHp,
        mpBefore: mpCur,
        mpAfterCost: mpCur,
        mpAfter: mpCur,
        rawMpDrain: 0,
        mpRecovered: 0,
        netMpDelta: 0
      };
    }
    hpAfter = hpCostAlreadyPaid
      ? Math.min(hpCap, hpCur)
      : hCost > 0
        ? Math.min(hpCap, Math.max(1, hpCur - hCost))
        : Math.min(hpCap, hpCur);
    hpSpent = hpCostAlreadyPaid ? hCost : Math.max(0, hpCur - hpAfter);
  }

  const mpAfterCost = costAlreadyPaid ? mpCur : Math.max(0, mpCur - mCost);
  const lv = Math.max(1, Math.floor(Number(level) || 1));
  const rawMpDrain = Math.max(
    1,
    Math.round((Number(mpDrainBase) || 22) + lv * (Number(mpDrainPerLv) || 0.9))
  );
  const mpAfter = Math.min(mpCap, mpAfterCost + rawMpDrain);
  const mpRecovered = Math.max(0, Number((mpAfter - mpAfterCost).toFixed(2)));
  return {
    ok: true,
    code: CAST_REJECT_CODES.OK,
    hpBefore,
    hpAfter,
    hpSpent,
    minSurviveHp: minHp,
    mpBefore: mpCur,
    mpAfterCost,
    mpAfter,
    rawMpDrain,
    mpRecovered,
    netMpDelta: Number((mpAfter - (costAlreadyPaid ? mpCur + mCost : mpCur)).toFixed(2))
  };
}

export function resolveBindArrowDebuff({
  bindDuration = 2.5,
  slowRatio = 0.6,
  isBoss = false
} = {}) {
  const baseDur = clampNumber(bindDuration, 0.4, 8.0, 2.5);
  const baseSlow = clampNumber(slowRatio, 0.1, 0.85, 0.6);
  return {
    durationSec: Number((isBoss ? baseDur * 0.5 : baseDur).toFixed(2)),
    slowRatio: Number((isBoss ? baseSlow * 0.5 : baseSlow).toFixed(4))
  };
}

export function estimateSecondarySkillSustainProfile(
  cls,
  level = 1,
  { isMeleeMob = true } = {}
) {
  const lv = Math.max(1, Math.floor(Number(level) || 1));
  const sec = cls?.secondarySkill;
  let hpLossMult = 1.0;
  let extraHpCostPerKill = 0;
  let primaryCdCadenceMult = 1.55;
  let counterDpsBonusMult = 1.0;

  if (sec && typeof sec === 'object' && isSkillUnlocked(sec, lv)) {
    const cd = Math.max(3.0, Number(sec.cooldown) || 10.0);
    const dur = Math.max(0, Number(sec.duration) || 0);
    const uptime = dur > 0 ? Math.min(0.45, (dur / cd) * 0.65) : 0;

    if (sec.id === 'counter_stance') {
      const red = clampNumber(sec.meleeDamageReduction, 0, 0.75, 0.25);
      const cChance = clampNumber(sec.counterChance, 0, 1, 0.45);
      hpLossMult *= isMeleeMob ? 1 - uptime * red : 1.0;
      counterDpsBonusMult *= isMeleeMob ? 1 + uptime * cChance * 0.06 : 1.0;
    } else if (sec.id === 'soul_convert') {
      const hpCost = Math.max(0, Number(sec.hpCost) || 40);
      const castsPerKill = Math.min(0.28, 2.0 / cd);
      extraHpCostPerKill += hpCost * castsPerKill * (0.72 + Math.min(20, lv) * 0.008);
      primaryCdCadenceMult = 1.34;
    } else if (sec.id === 'shadow_evasion') {
      const evadeBonus = isMeleeMob
        ? clampNumber(sec.meleeEvasionBonus, 0, 0.65, 0.28)
        : clampNumber(sec.rangedEvasionBonus, 0, 0.65, 0.28);
      hpLossMult *= 1 - uptime * evadeBonus;
    } else if (Number(sec.healBase) > 0) {
      const healSave = Math.min(0.28, (0.26 * 5.5) / cd);
      hpLossMult *= 1 - healSave;
    }
  }

  // 비대칭 추가 스킬(요정 질풍의 활·속박 화살, 법사 생명 치유·마력 보호막·마력 흡수) 해금 반영
  const tree = Array.isArray(cls?.skillTree) ? cls.skillTree : [];
  for (const sk of tree) {
    if (!sk || sk.id === sec?.id || sk.id === cls?.primarySkill?.id) continue;
    if (!isSkillUnlocked(sk, lv)) continue;
    if (sk.id === 'gale_bow') {
      const cd = Math.max(4, Number(sk.cooldown) || 16);
      const dur = Math.max(0, Number(sk.duration) || 10);
      const up = Math.min(0.5, (dur / cd) * 0.68);
      counterDpsBonusMult *= 1 + up * (Number(sk.atkSpeedBonus) || 0.15) * 0.22;
    } else if (sk.id === 'bind_arrow' && isMeleeMob) {
      hpLossMult *= 0.95;
    } else if (sk.id === 'single_heal') {
      // 광역 치유 해금 전 초중반 유지력 보완, 해금 후 중경상 분담
      const singleSave = sec && isSkillUnlocked(sec, lv) ? 0.03 : 0.12;
      hpLossMult *= 1 - singleSave;
    } else if (sk.id === 'mana_shield') {
      const cd = Math.max(4, Number(sk.cooldown) || 16);
      const dur = Math.max(0, Number(sk.duration) || 10);
      const up = Math.min(0.42, (dur / cd) * 0.5);
      hpLossMult *= 1 - up * clampNumber(sk.damageReduction, 0, 0.5, 0.22) * 0.55;
    } else if (sk.id === 'mana_drain') {
      primaryCdCadenceMult = Math.min(primaryCdCadenceMult, 1.48);
    }
  }

  return {
    hpLossMult: Number(Math.max(0.45, hpLossMult).toFixed(4)),
    extraHpCostPerKill: Number(extraHpCostPerKill.toFixed(2)),
    primaryCdCadenceMult: Number(primaryCdCadenceMult.toFixed(4)),
    counterDpsBonusMult: Number(counterDpsBonusMult.toFixed(4))
  };
}

// ============================================================================
// 5) Phase C8 — 3단계 공격 모션 FSM(windup/strike/recovery)·다단 히트 시차·시각 전용 피격 리액션 계약
//    - DOM / Canvas / window 의존 0건 (순수 규칙 SSOT)
//    - speedMultiplier = 1.0 기본 호출 시 기존 공격 주기와 1ms 오차 없이 100% 일치
//    - 피격 넉백 오프셋은 순수 렌더링 전용(논리 타일 x, y 및 서버 저장 좌표 절대 불변)
// ============================================================================

export const ATTACK_MOTION_PHASES = Object.freeze({
  IDLE: 'idle',
  WINDUP: 'windup',
  STRIKE: 'strike',
  RECOVERY: 'recovery'
});

export const MIN_MOTION_SPEED_MULTIPLIER = 0.5;
export const MAX_MOTION_SPEED_MULTIPLIER = 2.0;

export const CLASS_SWING_ARCHETYPES = Object.freeze({
  knight: 'heavy_slash',
  elf: 'bow_shot',
  wizard: 'staff_cast',
  dark: 'dual_slash'
});

export const SWING_ARCHETYPE_PHASE_SPECS = Object.freeze({
  heavy_slash: Object.freeze({
    archetype: 'heavy_slash',
    windupEnd: 0.3,
    strikeEnd: 0.62,
    hitMoment: 0.36,
    windupPullbackPx: -1.5,
    strikeLungePx: 3.5
  }),
  bow_shot: Object.freeze({
    archetype: 'bow_shot',
    windupEnd: 0.34,
    strikeEnd: 0.58,
    hitMoment: 0.38,
    windupPullbackPx: -1.5,
    strikeLungePx: 3.5
  }),
  staff_cast: Object.freeze({
    archetype: 'staff_cast',
    windupEnd: 0.36,
    strikeEnd: 0.64,
    hitMoment: 0.42,
    windupPullbackPx: -1.5,
    strikeLungePx: 3.5
  }),
  dual_slash: Object.freeze({
    archetype: 'dual_slash',
    windupEnd: 0.22,
    strikeEnd: 0.58,
    hitMoment: 0.28,
    windupPullbackPx: -1.5,
    strikeLungePx: 3.5
  })
});

export const DEFAULT_SINGLE_HIT_STAGGER_MS = Object.freeze([0]);

export const SKILL_MULTI_HIT_PROFILES = Object.freeze({
  triple_arrow: Object.freeze({
    skillId: 'triple_arrow',
    classId: 'elf',
    swingArchetype: 'bow_shot',
    vfxSignature: 'elf_triple_volley',
    hitCount: 3,
    staggerOffsetsMs: Object.freeze([0, 75, 150])
  }),
  spirit_pierce_arrow: Object.freeze({
    skillId: 'spirit_pierce_arrow',
    classId: 'elf',
    swingArchetype: 'bow_shot',
    vfxSignature: 'elf_spirit_pierce',
    hitCount: 3,
    staggerOffsetsMs: Object.freeze([0, 75, 150]),
    isUltimate: true
  }),
  shadow_strike: Object.freeze({
    skillId: 'shadow_strike',
    classId: 'dark',
    swingArchetype: 'dual_slash',
    vfxSignature: 'dark_cross_strike',
    hitCount: 2,
    staggerOffsetsMs: Object.freeze([0, 65])
  }),
  abyss_fang: Object.freeze({
    skillId: 'abyss_fang',
    classId: 'dark',
    swingArchetype: 'dual_slash',
    vfxSignature: 'dark_abyss_fang',
    hitCount: 2,
    staggerOffsetsMs: Object.freeze([0, 65]),
    isUltimate: true
  }),
  shock_stun: Object.freeze({
    skillId: 'shock_stun',
    classId: 'knight',
    swingArchetype: 'heavy_slash',
    vfxSignature: 'knight_shock_stun',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS,
    appliesStun: true
  }),
  counter_stance: Object.freeze({
    skillId: 'counter_stance',
    classId: 'knight',
    swingArchetype: 'heavy_slash',
    vfxSignature: 'knight_steel_bastion',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS
  }),
  ironwall_roar: Object.freeze({
    skillId: 'ironwall_roar',
    classId: 'knight',
    swingArchetype: 'heavy_slash',
    vfxSignature: 'knight_ironwall_roar',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS,
    isUltimate: true
  }),
  gale_bow: Object.freeze({
    skillId: 'gale_bow',
    classId: 'elf',
    swingArchetype: 'bow_shot',
    vfxSignature: 'elf_gale_wind',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS
  }),
  bind_arrow: Object.freeze({
    skillId: 'bind_arrow',
    classId: 'elf',
    swingArchetype: 'bow_shot',
    vfxSignature: 'elf_bind_snare',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS,
    appliesBind: true
  }),
  meteor_strike: Object.freeze({
    skillId: 'meteor_strike',
    classId: 'wizard',
    swingArchetype: 'staff_cast',
    vfxSignature: 'wizard_meteor_strike',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS
  }),
  holy_light_judgment: Object.freeze({
    skillId: 'holy_light_judgment',
    classId: 'wizard',
    swingArchetype: 'staff_cast',
    vfxSignature: 'wizard_holy_judgment',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS,
    isUltimate: true
  }),
  single_heal: Object.freeze({
    skillId: 'single_heal',
    classId: 'wizard',
    swingArchetype: 'staff_cast',
    vfxSignature: 'wizard_emerald_heal',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS,
    isHeal: true
  }),
  mass_heal: Object.freeze({
    skillId: 'mass_heal',
    classId: 'wizard',
    swingArchetype: 'staff_cast',
    vfxSignature: 'wizard_emerald_heal',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS,
    isHeal: true
  }),
  mana_bolt: Object.freeze({
    skillId: 'mana_bolt',
    classId: 'wizard',
    swingArchetype: 'staff_cast',
    vfxSignature: 'wizard_arcane_bolt',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS
  }),
  mana_drain: Object.freeze({
    skillId: 'mana_drain',
    classId: 'wizard',
    swingArchetype: 'staff_cast',
    vfxSignature: 'wizard_mana_drain',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS
  }),
  mana_shield: Object.freeze({
    skillId: 'mana_shield',
    classId: 'wizard',
    swingArchetype: 'staff_cast',
    vfxSignature: 'wizard_mana_shield',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS
  }),
  shadow_evasion: Object.freeze({
    skillId: 'shadow_evasion',
    classId: 'dark',
    swingArchetype: 'dual_slash',
    vfxSignature: 'dark_shadow_mist',
    hitCount: 1,
    staggerOffsetsMs: DEFAULT_SINGLE_HIT_STAGGER_MS
  })
});

export const HIT_REACTION_CONTRACT = Object.freeze({
  hitFlashMs: 85,
  knockbackDecayMs: 140,
  // 논리 타일 좌표(x, y) 및 서버 저장 좌표는 절대 변경하지 않는 순수 렌더링 오프셋 계약
  logicalCoordsImmutable: true,
  knockbackPx: Object.freeze({
    normal: 3.5,
    crit: 6.5,
    stun: 6.5,
    critOrStun: 6.5
  }),
  microShake: Object.freeze({
    crit: Object.freeze({ ampPx: 2.5, durationMs: 100 }),
    stun: Object.freeze({ ampPx: 4.0, durationMs: 150 }),
    ultimate: Object.freeze({ ampPx: 4.0, durationMs: 150 }),
    bossTelegraph: Object.freeze({ ampPx: 4.0, durationMs: 150 }),
    heavy: Object.freeze({ ampPx: 4.0, durationMs: 150 })
  })
});

export function clampMotionSpeedMultiplier(speedMultiplier = 1.0) {
  const n = Number(speedMultiplier);
  if (!Number.isFinite(n)) return 1.0;
  return Math.max(MIN_MOTION_SPEED_MULTIPLIER, Math.min(MAX_MOTION_SPEED_MULTIPLIER, n));
}

export function resolveClassSwingArchetype(classId = 'knight') {
  const clean = String(classId || '').trim().toLowerCase();
  return CLASS_SWING_ARCHETYPES[clean] || CLASS_SWING_ARCHETYPES.knight;
}

export function resolveMultiHitStaggerOffsets(skillId = null) {
  const clean = String(skillId || '').trim();
  const profile = clean ? SKILL_MULTI_HIT_PROFILES[clean] : null;
  if (profile && Array.isArray(profile.staggerOffsetsMs)) {
    return [...profile.staggerOffsetsMs];
  }
  return [...DEFAULT_SINGLE_HIT_STAGGER_MS];
}

export function resolveCombatPresentationProfile({
  classId = 'knight',
  skillId = null
} = {}) {
  const cleanClass = CLASS_COMBAT_BASELINES[classId] ? classId : 'knight';
  const cleanSkill = String(skillId || '').trim();
  const skillProfile = cleanSkill ? SKILL_MULTI_HIT_PROFILES[cleanSkill] || null : null;
  const swingArchetype =
    skillProfile?.swingArchetype || resolveClassSwingArchetype(cleanClass);
  const staggerOffsetsMs = skillProfile
    ? [...skillProfile.staggerOffsetsMs]
    : [...DEFAULT_SINGLE_HIT_STAGGER_MS];
  const defaultVfxByClass = {
    knight: 'knight_crescent_slash',
    elf: 'elf_emerald_arrow',
    wizard: 'wizard_arcane_cast',
    dark: 'dark_dual_cross'
  };

  return {
    classId: cleanClass,
    skillId: cleanSkill || null,
    swingArchetype,
    vfxSignature: skillProfile?.vfxSignature || defaultVfxByClass[cleanClass],
    hitCount: staggerOffsetsMs.length,
    staggerOffsetsMs,
    isMultiHit: staggerOffsetsMs.length > 1,
    isUltimate: Boolean(skillProfile?.isUltimate),
    appliesStun: Boolean(skillProfile?.appliesStun),
    appliesBind: Boolean(skillProfile?.appliesBind),
    isHeal: Boolean(skillProfile?.isHeal)
  };
}

/**
 * 3단계 공격 모션 FSM(windup -> strike -> recovery) 정규화 비율(0.0~1.0) 및 실효 시간(ms) 산출.
 * - speedMultiplier 기본값(1.0) 호출 시 baseDurationMs와 1ms도 어긋나지 않고 정확히 일치한다.
 */
export function resolveAttackMotionTiming({
  classId = 'knight',
  skillId = null,
  swingArchetype = null,
  baseDurationMs = null,
  baseDurationSec = null,
  speedMultiplier = 1.0
} = {}) {
  const cleanClass = CLASS_COMBAT_BASELINES[classId] ? classId : 'knight';
  const cleanSkill = String(skillId || '').trim();
  const resolvedArchetype =
    (swingArchetype && SWING_ARCHETYPE_PHASE_SPECS[swingArchetype] ? swingArchetype : null) ||
    SKILL_MULTI_HIT_PROFILES[cleanSkill]?.swingArchetype ||
    resolveClassSwingArchetype(cleanClass);
  const phaseSpec =
    SWING_ARCHETYPE_PHASE_SPECS[resolvedArchetype] || SWING_ARCHETYPE_PHASE_SPECS.heavy_slash;

  let rawBaseMs;
  if (baseDurationMs !== null && baseDurationMs !== undefined && Number(baseDurationMs) > 0) {
    rawBaseMs = Number(baseDurationMs);
  } else if (
    baseDurationSec !== null &&
    baseDurationSec !== undefined &&
    Number(baseDurationSec) > 0
  ) {
    rawBaseMs = Number(baseDurationSec) * 1000;
  } else if (cleanSkill && SKILL_CAST_PROFILES[cleanSkill]) {
    rawBaseMs = SKILL_CAST_PROFILES[cleanSkill].animDurationSec * 1000;
  } else {
    rawBaseMs = CLASS_COMBAT_BASELINES[cleanClass].baseIntervalSec * 1000;
  }

  const effSpeed = clampMotionSpeedMultiplier(speedMultiplier);
  const totalDurationMs =
    effSpeed === 1.0 ? rawBaseMs : Number((rawBaseMs / effSpeed).toFixed(3));

  const windupRatio = phaseSpec.windupEnd;
  const strikeRatio = Number((phaseSpec.strikeEnd - phaseSpec.windupEnd).toFixed(6));
  const recoveryRatio = Number((1 - phaseSpec.strikeEnd).toFixed(6));

  const windupMs = Number((totalDurationMs * windupRatio).toFixed(3));
  const strikeMs = Number((totalDurationMs * strikeRatio).toFixed(3));
  const recoveryMs = Number(Math.max(0, totalDurationMs - windupMs - strikeMs).toFixed(3));
  const hitMomentMs = Number((totalDurationMs * phaseSpec.hitMoment).toFixed(3));

  return {
    classId: cleanClass,
    skillId: cleanSkill || null,
    swingArchetype: phaseSpec.archetype,
    speedMultiplier: effSpeed,
    baseDurationMs: rawBaseMs,
    totalDurationMs,
    windupRange: Object.freeze([0.0, phaseSpec.windupEnd]),
    strikeRange: Object.freeze([phaseSpec.windupEnd, phaseSpec.strikeEnd]),
    recoveryRange: Object.freeze([phaseSpec.strikeEnd, 1.0]),
    windupRatio,
    strikeRatio,
    recoveryRatio,
    hitMomentNorm: phaseSpec.hitMoment,
    windupMs,
    strikeMs,
    recoveryMs,
    strikeStartMs: windupMs,
    recoveryStartMs: Number((windupMs + strikeMs).toFixed(3)),
    hitMomentMs,
    windupPullbackPx: phaseSpec.windupPullbackPx,
    strikeLungePx: phaseSpec.strikeLungePx
  };
}

function normalizeUnitDirection(dirX = 1, dirY = 0) {
  const dx = Number(dirX);
  const dy = Number(dirY);
  if (!Number.isFinite(dx) && !Number.isFinite(dy)) {
    return { dirX: 1, dirY: 0 };
  }
  const safeX = Number.isFinite(dx) ? dx : 0;
  const safeY = Number.isFinite(dy) ? dy : 0;
  const len = Math.hypot(safeX, safeY);
  if (len <= 1e-6) {
    return { dirX: 1, dirY: 0 };
  }
  return {
    dirX: Number((safeX / len).toFixed(6)),
    dirY: Number((safeY / len).toFixed(6))
  };
}

/**
 * 경과 시간(elapsedMs) 또는 정규화 진행률(progress 0~1)에서 현재 공격 모션 위상(windup/strike/recovery)과
 * 타깃 방향 전진/후진 시각 오프셋(lungePx, lungeOffsetX, lungeOffsetY)을 순수 계산한다.
 */
export function resolveAttackMotionPhase({
  elapsedMs = 0,
  progress = null,
  classId = 'knight',
  skillId = null,
  swingArchetype = null,
  baseDurationMs = null,
  baseDurationSec = null,
  speedMultiplier = 1.0,
  dirX = 1,
  dirY = 0
} = {}) {
  const timing = resolveAttackMotionTiming({
    classId,
    skillId,
    swingArchetype,
    baseDurationMs,
    baseDurationSec,
    speedMultiplier
  });
  const unitDir = normalizeUnitDirection(dirX, dirY);

  let normProgress;
  if (progress !== null && progress !== undefined && Number.isFinite(Number(progress))) {
    normProgress = clampNumber(progress, 0, 1, 0);
  } else {
    const safeElapsed = Math.max(0, Number(elapsedMs) || 0);
    normProgress = clampNumber(
      timing.totalDurationMs > 0 ? safeElapsed / timing.totalDurationMs : 1,
      0,
      1,
      0
    );
  }

  const wEnd = timing.windupRange[1];
  const sEnd = timing.strikeRange[1];

  let phase = ATTACK_MOTION_PHASES.RECOVERY;
  let phaseProgress = 0;
  let lungeScalarPx = 0;

  if (normProgress < wEnd) {
    phase = ATTACK_MOTION_PHASES.WINDUP;
    phaseProgress = wEnd > 0 ? normProgress / wEnd : 1;
    // windup: 미세 후진 (-1.5px)
    const easeIn = Math.sin(phaseProgress * Math.PI * 0.5);
    lungeScalarPx = timing.windupPullbackPx * easeIn;
  } else if (normProgress < sEnd) {
    phase = ATTACK_MOTION_PHASES.STRIKE;
    const span = Math.max(1e-6, sEnd - wEnd);
    phaseProgress = (normProgress - wEnd) / span;
    // strike: 타깃 방향 전진 (+3.5px)
    const snapIn = phaseProgress < 0.25 ? phaseProgress / 0.25 : 1;
    lungeScalarPx =
      timing.windupPullbackPx * (1 - snapIn) + timing.strikeLungePx * snapIn;
  } else {
    phase = ATTACK_MOTION_PHASES.RECOVERY;
    const span = Math.max(1e-6, 1 - sEnd);
    phaseProgress = Math.min(1, (normProgress - sEnd) / span);
    // recovery: ease-out 원위치 보간 복귀 (+3.5px -> 0px)
    const remain = Math.pow(1 - phaseProgress, 1.65);
    lungeScalarPx = timing.strikeLungePx * remain;
  }

  const cleanLunge = Number(lungeScalarPx.toFixed(4));
  return {
    phase,
    progress: Number(normProgress.toFixed(6)),
    phaseProgress: Number(Math.max(0, Math.min(1, phaseProgress)).toFixed(6)),
    passedHitMoment: normProgress >= timing.hitMomentNorm,
    isStrikeWindow: phase === ATTACK_MOTION_PHASES.STRIKE,
    isHitWindow: phase === ATTACK_MOTION_PHASES.STRIKE,
    swingArchetype: timing.swingArchetype,
    speedMultiplier: timing.speedMultiplier,
    totalDurationMs: timing.totalDurationMs,
    dirX: unitDir.dirX,
    dirY: unitDir.dirY,
    lungePx: cleanLunge,
    lungeOffsetX: Number((unitDir.dirX * cleanLunge).toFixed(4)),
    lungeOffsetY: Number((unitDir.dirY * cleanLunge).toFixed(4)),
    timing
  };
}

/**
 * 다단 히트 시차(staggerOffsetsMs) 기반 플로팅 전투 텍스트 계단식 비겹침 오프셋 산출기
 * - Y축 단차(12~14px, 기본 13px)와 미세 X축 교차 오프셋을 부여해 숫자가 겹치지 않도록 보장
 */
export function computeMultiHitFloaterLayout(
  skillIdOrOffsets = null,
  { stepYPx = 13, stepXPx = 9, yStepPx = null, xStepPx = null } = {}
) {
  let offsetsMs;
  let effStepY = yStepPx ?? stepYPx;
  let effStepX = xStepPx ?? stepXPx;

  if (
    skillIdOrOffsets &&
    typeof skillIdOrOffsets === 'object' &&
    !Array.isArray(skillIdOrOffsets)
  ) {
    const cfg = skillIdOrOffsets;
    effStepY = cfg.yStepPx ?? cfg.stepYPx ?? effStepY;
    effStepX = cfg.xStepPx ?? cfg.stepXPx ?? effStepX;
    if (Array.isArray(cfg.staggerOffsetsMs) && cfg.staggerOffsetsMs.length > 0) {
      offsetsMs = cfg.staggerOffsetsMs.map((v) => Math.max(0, Number(v) || 0));
    } else {
      offsetsMs = resolveMultiHitStaggerOffsets(cfg.skillId || null);
    }
    const targetCount = Math.trunc(Number(cfg.hitCount) || 0);
    if (targetCount > offsetsMs.length) {
      const gap = offsetsMs.length >= 2 ? offsetsMs[1] - offsetsMs[0] : 70;
      while (offsetsMs.length < targetCount) {
        offsetsMs.push((offsetsMs[offsetsMs.length - 1] || 0) + gap);
      }
    } else if (targetCount > 0 && targetCount < offsetsMs.length) {
      offsetsMs = offsetsMs.slice(0, targetCount);
    }
  } else if (Array.isArray(skillIdOrOffsets)) {
    offsetsMs = skillIdOrOffsets.map((v) => Math.max(0, Number(v) || 0));
  } else {
    offsetsMs = resolveMultiHitStaggerOffsets(skillIdOrOffsets);
  }

  const cleanStepY = clampNumber(effStepY, 12, 16, 13);
  const cleanStepX = clampNumber(effStepX, 4, 18, 9);
  const xPattern = [0, -1, 1, -0.65, 0.65];

  return offsetsMs.map((delayMs, hitIndex) => ({
    hitIndex,
    stepIndex: hitIndex,
    delayMs,
    offsetX: Math.round(xPattern[hitIndex % xPattern.length] * cleanStepX),
    offsetY: -Math.round(hitIndex * cleanStepY)
  }));
}

/**
 * 시각 전용 피격 리액션(플래시 85ms + ease-out 미세 넉백 140ms) 순수 산출기
 * - entity를 전달받더라도 논리 좌표(entity.x, entity.y)는 단 1비트도 변경하지 않는다.
 */
export function computeVisualHitReaction({
  elapsedMs = Infinity,
  dirX = 1,
  dirY = 0,
  isCrit = false,
  isStun = false,
  entity = null
} = {}) {
  const logicalX = entity && typeof entity === 'object' ? entity.x : undefined;
  const logicalY = entity && typeof entity === 'object' ? entity.y : undefined;
  const elapsed = Number(elapsedMs);

  if (!Number.isFinite(elapsed) || elapsed < 0) {
    return {
      flashActive: false,
      flashAlpha: 0,
      knockbackActive: false,
      maxKnockbackPx: 0,
      knockbackMagPx: 0,
      visualOffsetX: 0,
      visualOffsetY: 0,
      logicalPositionImmutable: true,
      logicalX,
      logicalY
    };
  }

  const flashWindow = HIT_REACTION_CONTRACT.hitFlashMs;
  const decayWindow = HIT_REACTION_CONTRACT.knockbackDecayMs;
  const flashActive = elapsed < flashWindow;
  const flashRatio = flashActive ? 1 - elapsed / flashWindow : 0;
  const flashAlpha = flashActive ? Number((0.32 + flashRatio * 0.56).toFixed(4)) : 0;

  const knockbackActive = elapsed < decayWindow;
  const maxKb =
    isCrit || isStun
      ? HIT_REACTION_CONTRACT.knockbackPx.critOrStun
      : HIT_REACTION_CONTRACT.knockbackPx.normal;

  let knockbackMagPx = 0;
  let visualOffsetX = 0;
  let visualOffsetY = 0;

  if (knockbackActive) {
    const t = elapsed / decayWindow;
    // ease-out 감쇠 복원: t=0에서 최대 반동(maxKb), t->1에서 부드럽게 0으로 수렴
    const easeOut = Math.pow(1 - t, 2);
    knockbackMagPx = Number((maxKb * easeOut).toFixed(4));
    const unit = normalizeUnitDirection(dirX, dirY);
    visualOffsetX = Number((unit.dirX * knockbackMagPx).toFixed(4));
    visualOffsetY = Number((unit.dirY * knockbackMagPx).toFixed(4));
  }

  return {
    flashActive,
    flashAlpha,
    knockbackActive,
    maxKnockbackPx: maxKb,
    knockbackMagPx,
    visualOffsetX,
    visualOffsetY,
    logicalPositionImmutable: true,
    logicalX,
    logicalY
  };
}

/**
 * HIT_REACTION_CONTRACT.microShake 규격에 따른 카메라 마이크로 쉐이크 스펙 산출기
 * - powerSave 활성 시 즉시 { active: false, ampPx: 0, durationMs: 0 } 반환
 */
export function resolveMicroShakeSpec({
  isCrit = false,
  isStun = false,
  isUltimate = false,
  isBossTelegraph = false,
  powerSave = false
} = {}) {
  if (powerSave) {
    return { active: false, ampPx: 0, durationMs: 0, kind: 'none' };
  }
  if (isStun || isUltimate || isBossTelegraph) {
    const spec = isBossTelegraph
      ? HIT_REACTION_CONTRACT.microShake.bossTelegraph
      : isUltimate
        ? HIT_REACTION_CONTRACT.microShake.ultimate
        : HIT_REACTION_CONTRACT.microShake.stun;
    return {
      active: true,
      ampPx: spec.ampPx,
      durationMs: spec.durationMs,
      kind: isBossTelegraph ? 'bossTelegraph' : isUltimate ? 'ultimate' : 'stun'
    };
  }
  if (isCrit) {
    const spec = HIT_REACTION_CONTRACT.microShake.crit;
    return {
      active: true,
      ampPx: spec.ampPx,
      durationMs: spec.durationMs,
      kind: 'crit'
    };
  }
  return { active: false, ampPx: 0, durationMs: 0, kind: 'none' };
}
