/* ==========================================================================
   combatContract.js - 발트라 연대기 Stage 10 (P10-1) 전투 심화 핵심 기준선 계약
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·밸런스 시뮬레이터 공용 순수 ESM)
   - 1) 클래스·무기·가속·변신 공속 프레임(60Hz) 및 단발 위력(DPS) 재배분 계약
   - 2) 마법·스킬 시전 규칙(사거리·MP·선딜레이·글로벌 쿨다운·거부 사유 코드) 순수 판정
   - 3) 3계열 모션(이동 walk / 물리공격 attack / 마법시전 cast + 대기 idle) 무중첩 상태 머신
   ========================================================================== */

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
  talentAtkSpeedBonus = 0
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
  const totalSpeedMult = Number((effHasteMult * effPolyMult * effTalentMult).toFixed(6));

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
        isDouble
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
      calcDamageFn
    });
    avgTotalPerAttack += splashCnt * avgSplashSwing;
  }

  const swingsPerSec = (1 / interval) * hit;
  return Number((avgTotalPerAttack * swingsPerSec).toFixed(4));
}

export function estimateSkillCycleMultiplier(cls, stats, { includeAoe = true } = {}) {
  const sk = cls?.primarySkill;
  if (!sk) return 1.12;
  const interval = Math.max(
    MIN_ATTACK_INTERVAL_SEC,
    Number(stats?.effAtkInterval ?? stats?.attackInterval ?? cls?.attackInterval) || 0.85
  );
  const crit = clampNumber(stats?.crit ?? cls?.critChance, 0, 0.78, 0.12);
  const shots = includeAoe || !sk.aoeRadius ? Number(sk.shots) || 1 : 1;
  const aoeFactor = includeAoe && sk.aoeRadius ? 1.15 : 1.0;
  const critFactor = includeAoe || !sk.aoeRadius
    ? (sk.guaranteedCrit ? 1.6 / (1 + crit * 0.6) : 1.0)
    : 1.0;

  const skillPower = (Number(sk.damageMult) || 1) * shots * aoeFactor * critFactor;
  const cd = Math.max(2.5, Number(sk.cooldown) || 6.0);
  const bonus = ((skillPower - 1) * interval) / (cd * 1.45);
  return 1 + Math.min(0.26, Math.max(0.1, bonus));
}

export function calcExpectedCombatDps({
  cls,
  stats,
  targetDef = 0,
  includeAoe = true,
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
  CASTER_DEAD: 'CASTER_DEAD',
  SAFE_ZONE_BLOCKED: 'SAFE_ZONE_BLOCKED',
  CASTER_STUNNED: 'CASTER_STUNNED',
  GCD_ACTIVE: 'GCD_ACTIVE',
  COOLDOWN_ACTIVE: 'COOLDOWN_ACTIVE',
  INSUFFICIENT_MP: 'INSUFFICIENT_MP',
  NO_TARGET: 'NO_TARGET',
  OUT_OF_RANGE: 'OUT_OF_RANGE'
});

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
  const isSelfHeal = Number(skill.healBase) > 0 || skill.targetType === 'self';
  const isMagic =
    preset?.category === 'magic_spell' ||
    skill.isMagic === true ||
    isSelfHeal ||
    cls?.attackType === 'magic';

  const category = preset?.category || (isMagic ? 'magic_spell' : 'physical_skill');
  const motionFamily = preset?.motionFamily || (category === 'magic_spell' ? 'cast' : 'attack');
  const targetType = preset?.targetType || (isSelfHeal ? 'self' : 'enemy');
  const allowInSafeZone =
    skill.allowInSafeZone !== undefined
      ? Boolean(skill.allowInSafeZone)
      : preset
        ? preset.allowInSafeZone
        : targetType === 'self';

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
  inSafeZone = false
} = {}) {
  const spec = resolveSkillCastSpec(skill, cls, derivedStats);
  if (!spec) {
    return { allowed: false, code: CAST_REJECT_CODES.NO_SKILL, spec: null };
  }

  if (!player || !(Number(player.hp ?? 1) > 0)) {
    return { allowed: false, code: CAST_REJECT_CODES.CASTER_DEAD, spec };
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
    mpAfter: Number((currentMp - spec.mpCost).toFixed(2))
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
      const enchant = Math.min(weapon.maxEnhance || 12, 6);
      const enchBonus =
        typeof getEnchantBonusFn === 'function'
          ? getEnchantBonusFn({ equipCategory: 'weapon', enchant })
          : { atk: enchant * 3, def: 0, hp: 0 };
      const polyBase =
        polymorphId && POLYMORPH_SPEED_BASELINES[polymorphId]
          ? POLYMORPH_SPEED_BASELINES[polymorphId]
          : POLYMORPH_SPEED_BASELINES.none;

      const hpPerLv = Number(cls.growth?.hpPerLevel ?? cls.hpPerLv) || 20;
      const atkPerLv = Number(cls.growth?.atkPerLevel ?? cls.atkPerLv) || 3;
      const baseAtk = Math.floor(cls.baseAtk + (level - 1) * atkPerLv);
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
        maxHp: Math.floor(cls.baseHp + (level - 1) * hpPerLv),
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
        calcDamageFn
      });

      const combatDps = Number(
        calcExpectedCombatDps({
          cls,
          stats,
          targetDef,
          includeAoe: false,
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
