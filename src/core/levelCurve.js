/* ==========================================================================
   levelCurve.js - 발트라 연대기 Lv.1~60 3구간 경험치·스탯 성장 곡선 SSOT 모듈 (G2-1)
   - DOM / Canvas / 네트워크 의존 0건 (순수 ES Module, data/classes.json 기반)
   - [구간 1: Lv.1~40] 기존 경험치 곡선 및 레벨당 기본 스탯 증가치(1.0x) 동결
   - [구간 2: Lv.41~50] Lv.40 기준점 대비 레벨당 필요 경험치 +1% 복리, 스탯 배율 1.6x
   - [구간 3: Lv.51~60] Lv.50 기준점 대비 레벨당 필요 경험치 +7% 복리, 스탯 배율 1.4x
   ========================================================================== */

import classesDocDefault from '../../data/classes.json' with { type: 'json' };

export const DEFAULT_LEVEL_GROWTH_SPEC = Object.freeze({
  maxLevel: 60,
  tiers: Object.freeze([
    Object.freeze({
      id: 'tier1_base',
      minLevel: 1,
      maxLevel: 40,
      expFormula: 'legacy_power',
      expBase: 110,
      expPower: 2.35,
      lateStartLevel: 20,
      lateSlope: 0.06,
      statGrowthMult: 1.0
    }),
    Object.freeze({
      id: 'tier2_mid_high',
      minLevel: 41,
      maxLevel: 50,
      expFormula: 'compound_from_anchor',
      anchorLevel: 40,
      expStepRate: 0.01,
      statGrowthMult: 1.6
    }),
    Object.freeze({
      id: 'tier3_master',
      minLevel: 51,
      maxLevel: 60,
      expFormula: 'compound_from_anchor',
      anchorLevel: 50,
      expStepRate: 0.07,
      statGrowthMult: 1.4
    })
  ])
});

function round6(val) {
  return Math.round(Number(val) * 1e6) / 1e6;
}

function floorExact(val) {
  return Math.floor(round6(val));
}

function pickFiniteNumber(primary, secondary, fallback) {
  if (primary !== undefined && primary !== null && Number.isFinite(Number(primary))) {
    return Number(primary);
  }
  if (secondary !== undefined && secondary !== null && Number.isFinite(Number(secondary))) {
    return Number(secondary);
  }
  return fallback;
}

export function normalizeLevelGrowthRules(rawRules = null) {
  const src =
    rawRules && typeof rawRules === 'object'
      ? rawRules
      : classesDocDefault?.levelGrowthRules || DEFAULT_LEVEL_GROWTH_SPEC;

  const rawTiers =
    Array.isArray(src.tiers) && src.tiers.length > 0
      ? src.tiers
      : DEFAULT_LEVEL_GROWTH_SPEC.tiers;

  const normalizedTiers = rawTiers
    .filter((t) => t && typeof t === 'object')
    .map((t, idx) => {
      const fallbackTier =
        DEFAULT_LEVEL_GROWTH_SPEC.tiers[idx] ||
        DEFAULT_LEVEL_GROWTH_SPEC.tiers[DEFAULT_LEVEL_GROWTH_SPEC.tiers.length - 1];
      const minLevel = Math.max(1, Math.floor(pickFiniteNumber(t.minLevel, undefined, fallbackTier.minLevel)));
      const maxLevel = Math.max(
        minLevel,
        Math.floor(pickFiniteNumber(t.maxLevel, undefined, fallbackTier.maxLevel))
      );
      const expFormula =
        t.expFormula === 'compound_from_anchor' || t.expFormula === 'legacy_power'
          ? t.expFormula
          : fallbackTier.expFormula;
      const statGrowthMult = Math.max(
        0,
        pickFiniteNumber(t.statGrowthMult, undefined, fallbackTier.statGrowthMult ?? 1.0)
      );

      if (expFormula === 'legacy_power') {
        return Object.freeze({
          id: String(t.id || fallbackTier.id || `tier_${idx + 1}`),
          minLevel,
          maxLevel,
          expFormula,
          expBase: Math.max(1, pickFiniteNumber(t.expBase, undefined, 110)),
          expPower: Math.max(0.1, pickFiniteNumber(t.expPower, undefined, 2.35)),
          lateStartLevel: Math.max(1, Math.floor(pickFiniteNumber(t.lateStartLevel, undefined, 20))),
          lateSlope: Math.max(0, pickFiniteNumber(t.lateSlope, undefined, 0.06)),
          statGrowthMult
        });
      }

      return Object.freeze({
        id: String(t.id || fallbackTier.id || `tier_${idx + 1}`),
        minLevel,
        maxLevel,
        expFormula,
        anchorLevel: Math.max(1, Math.floor(pickFiniteNumber(t.anchorLevel, undefined, minLevel - 1))),
        expStepRate: Math.max(0, pickFiniteNumber(t.expStepRate, undefined, 0.01)),
        statGrowthMult
      });
    })
    .sort((a, b) => a.minLevel - b.minLevel);

  const highestTierMax =
    normalizedTiers.length > 0
      ? normalizedTiers[normalizedTiers.length - 1].maxLevel
      : DEFAULT_LEVEL_GROWTH_SPEC.maxLevel;
  const maxLevel = Math.max(
    highestTierMax,
    Math.floor(pickFiniteNumber(src.maxLevel, undefined, highestTierMax))
  );

  const tierByLevel = {};
  for (let lv = 1; lv <= maxLevel; lv += 1) {
    const matched =
      normalizedTiers.find((t) => lv >= t.minLevel && lv <= t.maxLevel) ||
      normalizedTiers[normalizedTiers.length - 1];
    tierByLevel[lv] = matched;
  }

  const expTable = {};
  for (let lv = 1; lv <= maxLevel; lv += 1) {
    const tier = tierByLevel[lv];
    if (tier.expFormula === 'legacy_power') {
      const lateMult =
        lv >= tier.lateStartLevel
          ? 1 + (lv - (tier.lateStartLevel - 1)) * tier.lateSlope
          : 1;
      expTable[lv] = Math.max(1, Math.floor(tier.expBase * Math.pow(lv, tier.expPower) * lateMult));
    } else {
      const anchorLv = Math.max(1, Math.min(lv - 1, tier.anchorLevel));
      const anchorExp = expTable[anchorLv] ?? 110;
      const steps = Math.max(0, lv - anchorLv);
      expTable[lv] = Math.max(1, Math.floor(anchorExp * Math.pow(1 + tier.expStepRate, steps)));
    }
  }

  const effectiveStatUnitsTable = { 1: 0 };
  let accUnits = 0;
  for (let lv = 2; lv <= maxLevel; lv += 1) {
    const tier = tierByLevel[lv];
    accUnits = round6(accUnits + (tier?.statGrowthMult ?? 1.0));
    effectiveStatUnitsTable[lv] = accUnits;
  }

  return Object.freeze({
    maxLevel,
    tiers: Object.freeze(normalizedTiers),
    tierByLevel: Object.freeze(tierByLevel),
    expTable: Object.freeze(expTable),
    effectiveStatUnitsTable: Object.freeze(effectiveStatUnitsTable)
  });
}

export const LEVEL_GROWTH_RULES = normalizeLevelGrowthRules(
  classesDocDefault?.levelGrowthRules
);

export const MAX_LEVEL = LEVEL_GROWTH_RULES.maxLevel;

export function clampCharacterLevel(level, rules = LEVEL_GROWTH_RULES) {
  const cfg = rules || LEVEL_GROWTH_RULES;
  const raw = Math.floor(Number(level) || 1);
  if (!Number.isFinite(raw) || raw < 1) return 1;
  return Math.min(cfg.maxLevel, raw);
}

export function isMaxLevel(level, rules = LEVEL_GROWTH_RULES) {
  const cfg = rules || LEVEL_GROWTH_RULES;
  return Math.floor(Number(level) || 1) >= cfg.maxLevel;
}

export function getLevelGrowthTier(level, rules = LEVEL_GROWTH_RULES) {
  const cfg = rules || LEVEL_GROWTH_RULES;
  const lv = clampCharacterLevel(level, cfg);
  return cfg.tierByLevel[lv] || cfg.tiers[cfg.tiers.length - 1];
}

export function calcExpNeeded(level, rules = LEVEL_GROWTH_RULES) {
  const cfg = rules || LEVEL_GROWTH_RULES;
  const lv = clampCharacterLevel(level, cfg);
  return cfg.expTable[lv] ?? 110;
}

export function calcEffectiveStatGrowthUnits(level, rules = LEVEL_GROWTH_RULES) {
  const cfg = rules || LEVEL_GROWTH_RULES;
  const lv = clampCharacterLevel(level, cfg);
  return cfg.effectiveStatUnitsTable[lv] ?? 0;
}

export function calcClassBaseStatsAtLevel(cls, level = 1, rules = LEVEL_GROWTH_RULES) {
  const cfg = rules || LEVEL_GROWTH_RULES;
  const lv = clampCharacterLevel(level, cfg);
  const tier = getLevelGrowthTier(lv, cfg);
  const units = calcEffectiveStatGrowthUnits(lv, cfg);

  const baseHp = pickFiniteNumber(cls?.baseHp, undefined, 240);
  const baseMp = pickFiniteNumber(cls?.baseMp, undefined, 38);
  const baseAtk = pickFiniteNumber(cls?.baseAtk, undefined, 18);
  const baseDef = pickFiniteNumber(cls?.baseDef, undefined, 7);

  const hpPerLv = pickFiniteNumber(cls?.growth?.hpPerLevel, cls?.hpPerLv, 20);
  const mpPerLv = pickFiniteNumber(cls?.growth?.mpPerLevel, cls?.mpPerLv, 6);
  const atkPerLv = pickFiniteNumber(cls?.growth?.atkPerLevel, cls?.atkPerLv, 3);
  const defPerLv = pickFiniteNumber(cls?.growth?.defPerLevel, cls?.defPerLv, 0.8);

  return {
    level: lv,
    tierId: tier?.id || 'tier1_base',
    statGrowthMult: tier?.statGrowthMult ?? 1.0,
    effectiveGrowthUnits: units,
    maxHp: Math.max(1, floorExact(baseHp + units * hpPerLv)),
    maxMp: Math.max(0, floorExact(baseMp + units * mpPerLv)),
    atk: Math.max(0, floorExact(baseAtk + units * atkPerLv)),
    def: Math.max(0, floorExact(baseDef + units * defPerLv))
  };
}
