/* ==========================================================================
   equipAffixes.js - 드랍 장비 감정(랜덤 접두 추가 옵션) 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 상점 구매·기본 지급·제작 장비는 기본(무접두)이며, 몬스터/보스 드랍 장비 획득 시
     등급 및 보스 여부에 따른 확률로 8종 다크 판타지 접두 감정 옵션이 부여됨
   - 기본 난수원은 Web Crypto(CSPRNG) 또는 주입된 rng 함수를 사용하여 기존 전투·드랍
     Math.random 시드 스트림을 오염시키지 않음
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

export const EQUIP_AFFIXES_BY_ID = Object.freeze({
  keen: Object.freeze({
    id: 'keen',
    prefix: '예리한',
    color: '#facc15',
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0.02,
    hitBonus: 0.01,
    lifeOnHit: 0,
    mpRegenBonus: 0,
    undeadBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    summary: '치명 +2% · 명중 +1%',
    desc: '예리하게 벼려져 치명타 확률 +2%, 명중률 +1%가 추가됩니다.'
  }),
  fierce: Object.freeze({
    id: 'fierce',
    prefix: '맹공의',
    color: '#fb923c',
    atk: 3,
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
    summary: '공격 +3',
    desc: '사나운 투기가 깃들어 공격력이 +3 추가됩니다.'
  }),
  sturdy: Object.freeze({
    id: 'sturdy',
    prefix: '견고한',
    color: '#93c5fd',
    atk: 0,
    def: 3,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    lifeOnHit: 0,
    mpRegenBonus: 0,
    undeadBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    summary: '방어 +3',
    desc: '단단한 결속 각인으로 방어력이 +3 추가됩니다.'
  }),
  vital: Object.freeze({
    id: 'vital',
    prefix: '회복의',
    color: '#38bdf8',
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    lifeOnHit: 0,
    mpRegenBonus: 3,
    undeadBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    summary: '초당 MP 회복 +3',
    desc: '마력 순환 각인이 깃들어 초당 MP 회복량이 +3 증가합니다.'
  }),
  arcane: Object.freeze({
    id: 'arcane',
    prefix: '정화의',
    color: '#fde68a',
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    lifeOnHit: 0,
    mpRegenBonus: 0,
    undeadBonus: 0.1,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    summary: '언데드 피해 +10%',
    desc: '성스러운 정화 인장이 새겨져 언데드 대상 추가 타격치가 +10% 증가합니다.'
  }),
  vampiric: Object.freeze({
    id: 'vampiric',
    prefix: '흡혈의',
    color: '#f87171',
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    lifeOnHit: 3,
    mpRegenBonus: 0,
    undeadBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    summary: '적중 시 HP +3 회복',
    desc: '타격 적중 시마다 적의 생기를 흡수해 HP를 +3 회복합니다.'
  }),
  avarice: Object.freeze({
    id: 'avarice',
    prefix: '탐욕의',
    color: '#fde047',
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    lifeOnHit: 0,
    mpRegenBonus: 0,
    undeadBonus: 0,
    croniaGainBonus: 0.06,
    bossTelegraphReduction: 0,
    summary: '뎅 획득 +6%',
    desc: '황금 인장이 새겨져 몬스터 처치 시 뎅 획득량이 +6% 증가합니다.'
  }),
  warding: Object.freeze({
    id: 'warding',
    prefix: '결계의',
    color: '#67e8f9',
    atk: 0,
    def: 1,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    lifeOnHit: 0,
    mpRegenBonus: 0,
    undeadBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0.03,
    summary: '보스장판 -3% · 방어 +1',
    desc: '수호 결계가 펼쳐져 보스 예고 장판 피해 -3%, 방어력 +1이 추가됩니다.'
  })
});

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

// 부위별 가중치 테이블 (모든 8종이 등장 가능하되 부위 정체성에 맞는 옵션 가중치 우대)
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

export function getEquipAffix(affixId) {
  const norm = normalizeEquipAffixId(affixId);
  return norm ? EQUIP_AFFIXES_BY_ID[norm] : null;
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

export function formatEquipAffixBadgeText(affixId) {
  const affix = getEquipAffix(affixId);
  if (!affix) return '';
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
  // CSPRNG 미지원 환경용 결정론적 FNV-1a 폴백 (Math.random 미호출)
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
 * 몬스터/보스 드랍 장비의 감정(랜덤 접두 옵션) 부여를 판정한다.
 * @returns {string|null} 부여된 affixId 또는 null
 */
export function rollDropEquipAffix({
  rarity = 'common',
  isBossDrop = false,
  slot = 'armor',
  rng = null
} = {}) {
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
 * 착용 중인 10-슬롯 장비들의 모든 감정 접두 옵션 보너스를 합산한다.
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
    entries: []
  };
  if (!equipment || typeof equipment !== 'object') return totals;

  for (const [slot, inst] of Object.entries(equipment)) {
    if (!inst) continue;
    if (inst.identified === false || inst.is_identified === false) continue;
    const affix = getEquipAffix(inst.affixId ?? inst.affix_id);
    if (!affix) continue;
    totals.count += 1;
    totals.atk += affix.atk;
    totals.def += affix.def;
    totals.bonusHp += affix.bonusHp;
    totals.bonusMp += affix.bonusMp;
    totals.critBonus += affix.critBonus;
    totals.hitBonus += affix.hitBonus;
    totals.lifeOnHit += affix.lifeOnHit;
    totals.mpRegenBonus += Number(affix.mpRegenBonus || 0);
    totals.undeadBonus = Number((totals.undeadBonus + Number(affix.undeadBonus || 0)).toFixed(4));
    totals.croniaGainBonus += affix.croniaGainBonus;
    totals.bossTelegraphReduction += affix.bossTelegraphReduction;
    totals.entries.push({
      slot,
      affixId: affix.id,
      prefix: affix.prefix,
      color: affix.color,
      summary: affix.summary,
      itemName: inst.name || inst.templateId || slot
    });
  }

  totals.croniaGainBonus = Math.min(MAX_TOTAL_CRONIA_AFFIX_BONUS, totals.croniaGainBonus);
  return totals;
}
