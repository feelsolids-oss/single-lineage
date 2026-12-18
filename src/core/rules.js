/* ==========================================================================
   rules.js - 발트라 연대기 순수 전투·성장·강화·드롭 공식 모듈
   - DOM / Canvas / 브라우저 전역 객체 의존 0건 (Node Vitest 및 브라우저 공용)
   ========================================================================== */

export function calcExpNeeded(level) {
  const lv = Math.max(1, Math.floor(Number(level) || 1));
  return Math.floor(90 * Math.pow(lv, 1.55));
}

export function getEnchantChance(equipCategory, currentEnchant = 0, isBlessed = false) {
  const safe = equipCategory === 'weapon' ? 6 : 4;
  const lv = Math.max(0, Math.floor(Number(currentEnchant) || 0));
  if (lv < safe) return 1.0;

  const over = lv - safe;
  const baseRates = [0.48, 0.35, 0.24, 0.15, 0.10, 0.07];
  const rate = baseRates[Math.min(over, baseRates.length - 1)];

  if (isBlessed) {
    return Math.min(0.85, Number((rate + 0.10).toFixed(4)));
  }
  return rate;
}

export function getEnchantBonus(item) {
  if (!item) return { atk: 0, def: 0, hp: 0 };
  const lv = Math.max(0, Math.floor(Number(item.enchant) || 0));

  if (item.equipCategory === 'weapon') {
    const highBonus = lv >= 7 ? (lv - 6) * 4 : 0;
    return {
      atk: lv * 3 + highBonus,
      def: 0,
      hp: lv >= 7 ? (lv - 6) * 20 : 0
    };
  }

  const highBonus = lv >= 5 ? (lv - 4) * 2 : 0;
  return {
    atk: 0,
    def: lv * 2 + highBonus,
    hp: lv * 14
  };
}

export function calcMeleeDamage({
  atk,
  targetDef = 0,
  damageMult = 1.0,
  variance = 1.0,
  isCrit = false,
  isDouble = false
}) {
  let raw = Number(atk) * Number(damageMult) * Number(variance) - Number(targetDef) * 0.55;
  raw = Math.max(4, raw);
  if (isCrit) raw *= 1.65;
  if (isDouble) raw *= 1.85;
  return Math.round(raw);
}

export function rollDrops(drops, rng = Math.random) {
  if (!Array.isArray(drops)) return [];
  const results = [];
  for (const entry of drops) {
    if (!entry || typeof entry.chance !== 'number') continue;
    if (rng() <= entry.chance) {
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
