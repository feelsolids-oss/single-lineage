/* ==========================================================================
   equipAffixes.js - 드랍 장비 감정 접두(8종 × 5단계 티어) 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - HP/MP 접두나 별도 중복 부옵션 없이 8종 다크 판타지 접두 각인 × 5단계(1~5단계) 단일 체계로 통합
   - 기존 세이브 및 일반·희귀 기본 드롭 장비(affix_tier 미지정)는 표준 2단계(DEFAULT_EQUIP_AFFIX_TIER = 2)로
     100% 하위 호환되며, 영웅·전설 미감정 장비 감정 및 감정 재연마 시 1~5단계 수치가 확정됨
   ========================================================================== */

export const EQUIP_AFFIX_IDS = Object.freeze([
  'keen',
  'fierce',
  'sturdy',
  'vital',
  'arcane',
  'vampiric',
  'avarice',
  'warding'
]);

export const EQUIP_AFFIX_SET = Object.freeze(new Set(EQUIP_AFFIX_IDS));

export const MIN_EQUIP_AFFIX_TIER = 1;
export const MAX_EQUIP_AFFIX_TIER = 5;
export const DEFAULT_EQUIP_AFFIX_TIER = 2;
export const EQUIP_AFFIX_TIERS = Object.freeze([1, 2, 3, 4, 5]);

export const EQUIP_AFFIX_TIER_META = Object.freeze({
  1: Object.freeze({ tier: 1, label: '1단계', gradeLabel: '하급', badgeColor: '#94a3b8' }),
  2: Object.freeze({ tier: 2, label: '2단계', gradeLabel: '표준', badgeColor: '#cbd5e1' }),
  3: Object.freeze({ tier: 3, label: '3단계', gradeLabel: '상급', badgeColor: '#67e8f9' }),
  4: Object.freeze({ tier: 4, label: '4단계', gradeLabel: '최상급', badgeColor: '#c084fc' }),
  5: Object.freeze({ tier: 5, label: '5단계', gradeLabel: '최대 MAX', badgeColor: '#facc15' })
});

const RAW_AFFIX_DEFS = {
  keen: {
    id: 'keen',
    prefix: '예리한',
    statLabel: '치명타 · 명중',
    color: '#facc15',
    desc: '예리하게 벼려져 치명타 확률과 명중률이 추가됩니다.',
    tiers: {
      1: { critBonus: 0.01, hitBonus: 0.01, summary: '치명 +1% · 명중 +1%' },
      2: { critBonus: 0.02, hitBonus: 0.01, summary: '치명 +2% · 명중 +1%' },
      3: { critBonus: 0.03, hitBonus: 0.02, summary: '치명 +3% · 명중 +2%' },
      4: { critBonus: 0.04, hitBonus: 0.02, summary: '치명 +4% · 명중 +2%' },
      5: { critBonus: 0.05, hitBonus: 0.03, summary: '치명 +5% · 명중 +3%' }
    }
  },
  fierce: {
    id: 'fierce',
    prefix: '맹공의',
    statLabel: '공격력',
    color: '#fb923c',
    desc: '사나운 투기가 깃들어 기본 공격력이 영구 추가됩니다.',
    tiers: {
      1: { atk: 2, summary: '공격 +2' },
      2: { atk: 3, summary: '공격 +3' },
      3: { atk: 5, summary: '공격 +5' },
      4: { atk: 7, summary: '공격 +7' },
      5: { atk: 9, summary: '공격 +9' }
    }
  },
  sturdy: {
    id: 'sturdy',
    prefix: '견고한',
    statLabel: '방어력',
    color: '#93c5fd',
    desc: '단단한 결속 각인으로 물리·원거리 방어력이 추가됩니다.',
    tiers: {
      1: { def: 2, summary: '방어 +2' },
      2: { def: 3, summary: '방어 +3' },
      3: { def: 5, summary: '방어 +5' },
      4: { def: 7, summary: '방어 +7' },
      5: { def: 9, summary: '방어 +9' }
    }
  },
  vital: {
    id: 'vital',
    prefix: '회복의',
    statLabel: '초당 MP 회복',
    color: '#38bdf8',
    desc: '마력 순환 각인이 깃들어 초당 자연 MP 회복량이 증가합니다.',
    tiers: {
      1: { mpRegenBonus: 2, summary: '초당 MP 회복 +2' },
      2: { mpRegenBonus: 3, summary: '초당 MP 회복 +3' },
      3: { mpRegenBonus: 4, summary: '초당 MP 회복 +4' },
      4: { mpRegenBonus: 5, summary: '초당 MP 회복 +5' },
      5: { mpRegenBonus: 7, summary: '초당 MP 회복 +7' }
    }
  },
  arcane: {
    id: 'arcane',
    prefix: '정화의',
    statLabel: '언데드 추가 피해',
    color: '#fde68a',
    desc: '성스러운 정화 인장이 새겨져 언데드 대상 추가 피해량이 증가합니다.',
    tiers: {
      1: { undeadBonus: 0.07, summary: '언데드 피해 +7%' },
      2: { undeadBonus: 0.1, summary: '언데드 피해 +10%' },
      3: { undeadBonus: 0.13, summary: '언데드 피해 +13%' },
      4: { undeadBonus: 0.16, summary: '언데드 피해 +16%' },
      5: { undeadBonus: 0.2, summary: '언데드 피해 +20%' }
    }
  },
  vampiric: {
    id: 'vampiric',
    prefix: '흡혈의',
    statLabel: '적중 시 HP 회복',
    color: '#f87171',
    desc: '타격 적중 시마다 적의 생기를 흡수해 생명력을 즉시 회복합니다.',
    tiers: {
      1: { lifeOnHit: 2, summary: '적중 시 HP +2 회복' },
      2: { lifeOnHit: 3, summary: '적중 시 HP +3 회복' },
      3: { lifeOnHit: 4, summary: '적중 시 HP +4 회복' },
      4: { lifeOnHit: 5, summary: '적중 시 HP +5 회복' },
      5: { lifeOnHit: 7, summary: '적중 시 HP +7 회복' }
    }
  },
  avarice: {
    id: 'avarice',
    prefix: '탐욕의',
    statLabel: '뎅 획득량',
    color: '#fde047',
    desc: '황금 인장이 새겨져 몬스터 처치 시 뎅 획득량이 증가합니다.',
    tiers: {
      1: { croniaGainBonus: 0.04, summary: '뎅 획득 +4%' },
      2: { croniaGainBonus: 0.06, summary: '뎅 획득 +6%' },
      3: { croniaGainBonus: 0.08, summary: '뎅 획득 +8%' },
      4: { croniaGainBonus: 0.1, summary: '뎅 획득 +10%' },
      5: { croniaGainBonus: 0.12, summary: '뎅 획득 +12%' }
    }
  },
  warding: {
    id: 'warding',
    prefix: '결계의',
    statLabel: '보스 피해 감소 · 보스 타격 증가',
    color: '#67e8f9',
    desc: '수호 결계가 펼쳐져 보스에게 받는 피해가 감소하고 보스에게 가하는 피해가 증가합니다.',
    tiers: {
      1: { bossDamageReduction: 0.01, bossDamageBonus: 0.01, summary: '보스 피해 -1% · 보스 타격 +1%' },
      2: { bossDamageReduction: 0.02, bossDamageBonus: 0.02, summary: '보스 피해 -2% · 보스 타격 +2%' },
      3: { bossDamageReduction: 0.03, bossDamageBonus: 0.03, summary: '보스 피해 -3% · 보스 타격 +3%' },
      4: { bossDamageReduction: 0.04, bossDamageBonus: 0.04, summary: '보스 피해 -4% · 보스 타격 +4%' },
      5: { bossDamageReduction: 0.05, bossDamageBonus: 0.05, summary: '보스 피해 -5% · 보스 타격 +5%' }
    }
  }
};

export const MAX_TOTAL_BOSS_DAMAGE_REDUCTION = 0.5;
export const MAX_TOTAL_BOSS_DAMAGE_BONUS = 0.5;

function buildFrozenAffixTierEntry(def, tierNum) {
  const rawTier = def.tiers[tierNum];
  const meta = EQUIP_AFFIX_TIER_META[tierNum];
  const minSummary = def.tiers[MIN_EQUIP_AFFIX_TIER].summary;
  const maxSummary = def.tiers[MAX_EQUIP_AFFIX_TIER].summary;
  return Object.freeze({
    id: def.id,
    prefix: def.prefix,
    statLabel: def.statLabel,
    color: def.color,
    tier: tierNum,
    tierLabel: meta.label,
    tierGradeLabel: meta.gradeLabel,
    tierColor: meta.badgeColor,
    isMinTier: tierNum === MIN_EQUIP_AFFIX_TIER,
    isMaxTier: tierNum === MAX_EQUIP_AFFIX_TIER,
    atk: Number(rawTier.atk || 0),
    def: Number(rawTier.def || 0),
    bonusHp: 0,
    bonusMp: 0,
    critBonus: Number(rawTier.critBonus || 0),
    hitBonus: Number(rawTier.hitBonus || 0),
    lifeOnHit: Number(rawTier.lifeOnHit || 0),
    mpRegenBonus: Number(rawTier.mpRegenBonus || 0),
    undeadBonus: Number(rawTier.undeadBonus || 0),
    croniaGainBonus: Number(rawTier.croniaGainBonus || 0),
    bossTelegraphReduction: Number(rawTier.bossTelegraphReduction || 0),
    bossDamageReduction: Number(rawTier.bossDamageReduction || 0),
    bossDamageBonus: Number(rawTier.bossDamageBonus || 0),
    summary: rawTier.summary,
    minSummary,
    maxSummary,
    rangeSummary: `${minSummary} ~ ${maxSummary}`,
    desc: `${def.desc} (${meta.label}: ${rawTier.summary})`
  });
}

const BUILT_AFFIX_TIERS = {};
const BUILT_DEFAULT_AFFIXES = {};

for (const id of EQUIP_AFFIX_IDS) {
  const def = RAW_AFFIX_DEFS[id];
  const tierMap = {};
  for (const t of EQUIP_AFFIX_TIERS) {
    tierMap[t] = buildFrozenAffixTierEntry(def, t);
  }
  const frozenTiers = Object.freeze(tierMap);
  BUILT_AFFIX_TIERS[id] = frozenTiers;
  const baseDefault = frozenTiers[DEFAULT_EQUIP_AFFIX_TIER];
  BUILT_DEFAULT_AFFIXES[id] = Object.freeze({
    ...baseDefault,
    tiers: frozenTiers
  });
}

export const EQUIP_AFFIX_TIERS_BY_ID = Object.freeze(BUILT_AFFIX_TIERS);
export const EQUIP_AFFIXES_BY_ID = Object.freeze(BUILT_DEFAULT_AFFIXES);

export const EQUIP_AFFIX_LIST = Object.freeze(
  EQUIP_AFFIX_IDS.map((id) => EQUIP_AFFIXES_BY_ID[id])
);

export const AFFIX_DROP_CHANCE_BY_RARITY = Object.freeze({
  common: 0.28,
  rare: 0.45,
  unique: 0.65,
  legend: 0.85,
  legendary: 0.85
});

export const AFFIX_BOSS_DROP_BONUS_CHANCE = 0.15;
export const MAX_TOTAL_CRONIA_AFFIX_BONUS = 0.36;

export const SLOT_AFFIX_WEIGHTS = Object.freeze({
  weapon: Object.freeze({
    fierce: 26,
    keen: 24,
    vampiric: 20,
    arcane: 12,
    vital: 6,
    sturdy: 4,
    avarice: 4,
    warding: 4
  }),
  accessory: Object.freeze({
    keen: 18,
    avarice: 18,
    vampiric: 15,
    arcane: 15,
    vital: 12,
    fierce: 8,
    warding: 8,
    sturdy: 6
  }),
  armor: Object.freeze({
    sturdy: 22,
    vital: 22,
    warding: 16,
    arcane: 10,
    avarice: 10,
    keen: 8,
    fierce: 6,
    vampiric: 6
  })
});

const EQUIP_AFFIX_ALIAS_MAP = Object.freeze({
  purifying: 'arcane',
  recovery: 'vital'
});

export function isValidEquipAffixId(affixId) {
  if (typeof affixId !== 'string') return false;
  const clean = affixId.trim().toLowerCase();
  const mapped = EQUIP_AFFIX_ALIAS_MAP[clean] || clean;
  return EQUIP_AFFIX_SET.has(mapped);
}

export function normalizeEquipAffixId(affixId) {
  if (typeof affixId !== 'string') return null;
  const clean = affixId.trim().toLowerCase();
  const mapped = EQUIP_AFFIX_ALIAS_MAP[clean] || clean;
  return EQUIP_AFFIX_SET.has(mapped) ? mapped : null;
}

export function normalizeEquipAffixTier(rawTier, fallback = DEFAULT_EQUIP_AFFIX_TIER) {
  const num = Number(rawTier);
  if (!Number.isFinite(num)) return fallback;
  const intVal = Math.floor(num);
  if (intVal < MIN_EQUIP_AFFIX_TIER || intVal > MAX_EQUIP_AFFIX_TIER) {
    return Math.max(MIN_EQUIP_AFFIX_TIER, Math.min(MAX_EQUIP_AFFIX_TIER, intVal));
  }
  return intVal;
}

export function hasExplicitItemAffixTier(item) {
  if (!item || typeof item !== 'object') return false;
  const cand =
    item.affixTier ??
    item.affix_tier ??
    item.randomStats?.affix_tier ??
    item.randomStats?.affixTier ??
    item.random_stats?.affix_tier ??
    item.random_stats?.affixTier;
  return Number.isFinite(Number(cand)) && Number(cand) >= MIN_EQUIP_AFFIX_TIER;
}

export function resolveItemAffixTier(item, fallback = DEFAULT_EQUIP_AFFIX_TIER) {
  if (typeof item === 'number') {
    return normalizeEquipAffixTier(item, fallback);
  }
  if (!item || typeof item !== 'object') {
    return fallback;
  }
  const cand =
    item.affixTier ??
    item.affix_tier ??
    item.randomStats?.affix_tier ??
    item.randomStats?.affixTier ??
    item.random_stats?.affix_tier ??
    item.random_stats?.affixTier;
  if (cand === undefined || cand === null || cand === '') {
    return fallback;
  }
  return normalizeEquipAffixTier(cand, fallback);
}

export function getEquipAffix(affixId, tierOrItem = null) {
  const norm = normalizeEquipAffixId(affixId);
  if (!norm) return null;
  if (tierOrItem === null || tierOrItem === undefined) {
    return EQUIP_AFFIXES_BY_ID[norm];
  }
  const tier = resolveItemAffixTier(tierOrItem, DEFAULT_EQUIP_AFFIX_TIER);
  return EQUIP_AFFIX_TIERS_BY_ID[norm]?.[tier] || EQUIP_AFFIXES_BY_ID[norm];
}

export function getEquipAffixTierTable(affixId) {
  const norm = normalizeEquipAffixId(affixId);
  if (!norm) return null;
  return EQUIP_AFFIX_TIERS.map((t) => EQUIP_AFFIX_TIERS_BY_ID[norm][t]);
}

export function formatAffixedEquipName(baseName, affixId, enchant = 0, options = null) {
  const safeName = String(baseName || '장비');
  const enh = Math.max(0, Math.floor(Number(enchant || 0)));
  const enhPrefix = enh > 0 ? `+${enh} ` : '';
  if (options && typeof options === 'object' && options.identified === false) {
    return `[미감정] ${enhPrefix}${safeName}`;
  }
  const affix = getEquipAffix(affixId);
  const affixPrefix = affix ? `${affix.prefix} ` : '';
  return `${enhPrefix}${affixPrefix}${safeName}`;
}

export function formatEquipAffixBadgeText(affixId, tierOrItem = null) {
  const affix = getEquipAffix(affixId, tierOrItem);
  if (!affix) return '';
  const showTier =
    typeof tierOrItem === 'number' ||
    (tierOrItem && typeof tierOrItem === 'object' && hasExplicitItemAffixTier(tierOrItem));
  if (showTier) {
    const maxTag = affix.isMaxTier ? ' ★MAX' : '';
    return `[${affix.prefix}] ${affix.tier}단계${maxTag} · ${affix.summary}`;
  }
  return `[${affix.prefix}] ${affix.summary}`;
}

function nextIndependentUnitFloat(rng = null, salt = 0) {
  if (typeof rng === 'function') {
    const v = Number(rng());
    return Number.isFinite(v) ? Math.max(0, Math.min(0.999999, v)) : 0;
  }
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return buf[0] / 4294967296;
  }
  const str = `${Date.now()}:${salt}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

function resolveWeightProfileForSlot(slot) {
  const s = String(slot || '').trim().toLowerCase();
  if (s === 'weapon') return SLOT_AFFIX_WEIGHTS.weapon;
  if (s === 'ring' || s === 'ring1' || s === 'ring2' || s === 'necklace') {
    return SLOT_AFFIX_WEIGHTS.accessory;
  }
  return SLOT_AFFIX_WEIGHTS.armor;
}

/**
 * 몬스터/보스 드랍 장비의 감정 접두 옵션 부여를 판정한다.
 * - guarantee === true 인 경우(영웅·전설 감정 주문서 해방 시) 100% 확률로 8종 중 1종을 추첨한다.
 */
export function rollDropEquipAffix({
  rarity = 'common',
  isBossDrop = false,
  slot = 'armor',
  guarantee = false,
  rng = null
} = {}) {
  if (!guarantee) {
    const cleanRarity = String(rarity || 'common').trim().toLowerCase();
    const baseChance = AFFIX_DROP_CHANCE_BY_RARITY[cleanRarity] ?? 0.28;
    const effectiveChance = Math.max(
      0,
      Math.min(1, baseChance + (isBossDrop ? AFFIX_BOSS_DROP_BONUS_CHANCE : 0))
    );

    const rollChance = nextIndependentUnitFloat(rng, 1);
    if (rollChance >= effectiveChance) {
      return null;
    }
  }

  const weights = resolveWeightProfileForSlot(slot);
  let totalWeight = 0;
  for (const id of EQUIP_AFFIX_IDS) {
    totalWeight += Math.max(1, Number(weights[id] || 1));
  }

  let pick = nextIndependentUnitFloat(rng, 2) * totalWeight;
  for (const id of EQUIP_AFFIX_IDS) {
    const w = Math.max(1, Number(weights[id] || 1));
    if (pick < w) return id;
    pick -= w;
  }
  return EQUIP_AFFIX_IDS[0];
}

/**
 * 착용 중인 10-슬롯 장비들의 모든 감정 접두 옵션(1~5단계 반영) 보너스를 합산한다.
 */
export function aggregateEquippedAffixModifiers(equipment = null) {
  const totals = {
    count: 0,
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    lifeOnHit: 0,
    mpRegenBonus: 0,
    undeadBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    bossDamageReduction: 0,
    bossDamageBonus: 0,
    entries: []
  };
  if (!equipment || typeof equipment !== 'object') return totals;

  for (const [slot, inst] of Object.entries(equipment)) {
    if (!inst) continue;
    if (inst.identified === false || inst.is_identified === false) continue;
    const affix = getEquipAffix(inst.affixId ?? inst.affix_id, inst);
    if (!affix) continue;
    const hasExplicitTier = hasExplicitItemAffixTier(inst);
    totals.count += 1;
    totals.atk += affix.atk;
    totals.def += affix.def;
    totals.bonusHp += affix.bonusHp;
    totals.bonusMp += affix.bonusMp;
    totals.critBonus = Number((totals.critBonus + affix.critBonus).toFixed(4));
    totals.hitBonus = Number((totals.hitBonus + affix.hitBonus).toFixed(4));
    totals.lifeOnHit += affix.lifeOnHit;
    totals.mpRegenBonus += Number(affix.mpRegenBonus || 0);
    totals.undeadBonus = Number((totals.undeadBonus + Number(affix.undeadBonus || 0)).toFixed(4));
    totals.croniaGainBonus = Number((totals.croniaGainBonus + affix.croniaGainBonus).toFixed(4));
    totals.bossTelegraphReduction = Number(
      (totals.bossTelegraphReduction + affix.bossTelegraphReduction).toFixed(4)
    );
    totals.bossDamageReduction = Number(
      (totals.bossDamageReduction + Number(affix.bossDamageReduction || 0)).toFixed(4)
    );
    totals.bossDamageBonus = Number(
      (totals.bossDamageBonus + Number(affix.bossDamageBonus || 0)).toFixed(4)
    );
    totals.entries.push({
      slot,
      affixId: affix.id,
      prefix: affix.prefix,
      tier: affix.tier,
      tierLabel: affix.tierLabel,
      hasExplicitTier,
      isMaxTier: affix.isMaxTier,
      color: affix.color,
      summary: hasExplicitTier ? `${affix.tier}단계 · ${affix.summary}` : affix.summary,
      rawSummary: affix.summary,
      rangeSummary: affix.rangeSummary,
      itemName: inst.name || inst.templateId || slot
    });
  }

  totals.croniaGainBonus = Math.min(MAX_TOTAL_CRONIA_AFFIX_BONUS, totals.croniaGainBonus);
  totals.bossDamageReduction = Math.min(MAX_TOTAL_BOSS_DAMAGE_REDUCTION, totals.bossDamageReduction);
  totals.bossDamageBonus = Math.min(MAX_TOTAL_BOSS_DAMAGE_BONUS, totals.bossDamageBonus);
  return totals;
}
