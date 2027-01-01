/* ==========================================================================
   equipIdentify.js - [Phase C29] 접두 8종 × 5단계 티어 단일화 감정 · 감정 결과 팝업 · 최소~최대 수치표 SSOT
   - DOM / Canvas / 네트워크 / Supabase RPC 의존 0건 (브라우저 · Node · Vitest 공용)
   - 핵심 불변식:
     1) 중복 부옵션 전면 제거: 접두어와 겹치던 1~4줄 별도 부옵션을 폐지하고,
        8종 접두 각인(예리한/맹공의/견고한/회복의/정화의/흡혈의/탐욕의/결계의) × 5단계(1단계 최소 ~ 5단계 최대) 단일 체계로 통합한다.
        (HP/MP 접두어는 추가하지 않음)
     2) 미감정 드롭 대상: 영웅(unique/hero) 및 전설(legend/legendary) 몬스터·보스 드롭 장비만 미감정(identified: false)으로 획득된다.
     3) 감정 주문서(identify_scroll, 100 뎅): 도라의 잡화 상점에서만 판매한다(몬스터 드롭 테이블 미배치).
     4) 감정 시 100% 유효 접두(8종 중 1종) + 1~5단계(affix_tier) 확정 및 전용 결과 팝업(최소~최대 수치 포함) 표시.
     5) DB 신규 테이블·컬럼 0건: 기존 random_stats JSONB에 { "affix_tier": 1..5 } 단일 메타만 정규화 저장한다.
   ========================================================================== */

import {
  EQUIP_AFFIX_IDS,
  MIN_EQUIP_AFFIX_TIER,
  MAX_EQUIP_AFFIX_TIER,
  DEFAULT_EQUIP_AFFIX_TIER,
  EQUIP_AFFIX_TIERS,
  EQUIP_AFFIX_TIER_META,
  EQUIP_AFFIX_TIERS_BY_ID,
  normalizeEquipAffixId,
  normalizeEquipAffixTier,
  resolveItemAffixTier,
  hasExplicitItemAffixTier,
  getEquipAffix,
  getEquipAffixTierTable,
  formatAffixedEquipName,
  rollDropEquipAffix
} from './equipAffixes.js';

export const IDENTIFY_SCROLL_ITEM_ID = 'identify_scroll';
export const IDENTIFY_SCROLL_SHOP_PRICE = 100;
export const IDENTIFY_SCROLL_SELL_PRICE = 20;

export const IDENTIFIABLE_RARITIES = Object.freeze(['hero', 'legend']);
export const IDENTIFIABLE_RARITY_SET = Object.freeze(new Set(IDENTIFIABLE_RARITIES));

export const IDENTIFY_RARITY_LABELS = Object.freeze({
  common: '일반',
  rare: '희귀',
  hero: '영웅',
  legend: '전설'
});

export const IDENTIFY_SLOT_GROUPS = Object.freeze(['weapon', 'armor', 'accessory']);

export const IDENTIFY_SLOT_GROUP_META = Object.freeze({
  weapon: Object.freeze({
    id: 'weapon',
    label: '무기',
    slotsLabel: '무기 (대검 · 장궁 · 지팡이 · 쌍검)',
    slots: Object.freeze(['weapon'])
  }),
  armor: Object.freeze({
    id: 'armor',
    label: '방어구 · 보조',
    slotsLabel: '투구 · 갑옷 · 보조/방패 · 망토 · 장갑 · 부츠',
    slots: Object.freeze(['sub', 'helm', 'armor', 'cloak', 'gloves', 'boots'])
  }),
  accessory: Object.freeze({
    id: 'accessory',
    label: '장신구',
    slotsLabel: '반지 1 · 반지 2 · 목걸이',
    slots: Object.freeze(['ring', 'ring1', 'ring2', 'necklace'])
  })
});

/**
 * 등급별 접두 단계(1~5단계) 추첨 가중치 테이블 (합계 100%)
 * - 영웅(hero): 1단계 20% · 2단계 30% · 3단계 26% · 4단계 16% · 5단계 8%
 * - 전설(legend): 1단계 10% · 2단계 20% · 3단계 32% · 4단계 24% · 5단계 14%
 * - 일반/희귀(common/rare 재연마 시): 1단계 28% · 2단계 42% · 3단계 20% · 4단계 8% · 5단계 2%
 */
export const AFFIX_TIER_WEIGHTS_BY_RARITY = Object.freeze({
  common: Object.freeze([
    Object.freeze({ tier: 1, weight: 28 }),
    Object.freeze({ tier: 2, weight: 42 }),
    Object.freeze({ tier: 3, weight: 20 }),
    Object.freeze({ tier: 4, weight: 8 }),
    Object.freeze({ tier: 5, weight: 2 })
  ]),
  rare: Object.freeze([
    Object.freeze({ tier: 1, weight: 28 }),
    Object.freeze({ tier: 2, weight: 42 }),
    Object.freeze({ tier: 3, weight: 20 }),
    Object.freeze({ tier: 4, weight: 8 }),
    Object.freeze({ tier: 5, weight: 2 })
  ]),
  hero: Object.freeze([
    Object.freeze({ tier: 1, weight: 20 }),
    Object.freeze({ tier: 2, weight: 30 }),
    Object.freeze({ tier: 3, weight: 26 }),
    Object.freeze({ tier: 4, weight: 16 }),
    Object.freeze({ tier: 5, weight: 8 })
  ]),
  legend: Object.freeze([
    Object.freeze({ tier: 1, weight: 10 }),
    Object.freeze({ tier: 2, weight: 20 }),
    Object.freeze({ tier: 3, weight: 32 }),
    Object.freeze({ tier: 4, weight: 24 }),
    Object.freeze({ tier: 5, weight: 14 })
  ])
});

export function normalizeIdentifyRarity(itemOrTpl, fallbackTpl = null) {
  const raw =
    typeof itemOrTpl === 'string'
      ? itemOrTpl.trim().toLowerCase()
      : String(
          itemOrTpl?.rarity ||
            fallbackTpl?.rarity ||
            itemOrTpl?.grade ||
            fallbackTpl?.grade ||
            'common'
        )
          .trim()
          .toLowerCase();

  if (raw === 'legend' || raw === 'legendary') return 'legend';
  if (raw === 'hero' || raw === 'unique' || raw === 'epic') return 'hero';
  if (raw === 'rare') return 'rare';
  return 'common';
}

export function getIdentifyRarityLabel(itemOrRarity, fallbackTpl = null) {
  const key = normalizeIdentifyRarity(itemOrRarity, fallbackTpl);
  return IDENTIFY_RARITY_LABELS[key] || '일반';
}

export function isHeroOrAboveEquipment(itemOrTpl, fallbackTpl = null) {
  const rarity = normalizeIdentifyRarity(itemOrTpl, fallbackTpl);
  return IDENTIFIABLE_RARITY_SET.has(rarity);
}

export function shouldDropUnidentified(itemOrTpl, fallbackTpl = null) {
  return isHeroOrAboveEquipment(itemOrTpl, fallbackTpl);
}

export function isEquipIdentified(item) {
  if (!item || typeof item !== 'object') return true;
  if (item.identified === false || item.is_identified === false) return false;
  return true;
}

export function resolveIdentifySlotGroup(rawSlot = '') {
  const s = String(rawSlot || '').trim().toLowerCase();
  if (s === 'weapon') return 'weapon';
  if (s === 'ring' || s === 'ring1' || s === 'ring2' || s === 'necklace') {
    return 'accessory';
  }
  return 'armor';
}

export function getIdentifySlotGroupLabel(rawSlotOrGroup = '') {
  const clean = String(rawSlotOrGroup || '').trim().toLowerCase();
  if (IDENTIFY_SLOT_GROUP_META[clean]) return IDENTIFY_SLOT_GROUP_META[clean].label;
  const grp = resolveIdentifySlotGroup(clean);
  return IDENTIFY_SLOT_GROUP_META[grp]?.label || '방어구 · 보조';
}

/**
 * DB JSONB random_stats 정규화:
 * - 구 다중 부옵션 키(atk, bonusHp 등)를 전면 제거하고 오직 { affix_tier: 1..5 } 단일 정수만 허용한다.
 * - 미감정(identified === false) 상태이면 항상 빈 객체 {}를 반환한다.
 */
export function sanitizeEquipRandomStats(
  rawStats,
  { identified = true } = {}
) {
  if (!identified) return {};
  if (!rawStats || typeof rawStats !== 'object' || Array.isArray(rawStats)) {
    return {};
  }
  const rawTier = rawStats.affix_tier ?? rawStats.affixTier;
  if (rawTier === undefined || rawTier === null || rawTier === '') {
    return {};
  }
  const num = Number(rawTier);
  if (!Number.isFinite(num)) return {};
  const tier = Math.max(
    MIN_EQUIP_AFFIX_TIER,
    Math.min(MAX_EQUIP_AFFIX_TIER, Math.floor(num))
  );
  return { affix_tier: tier };
}

export function hasEquipRandomStats(rawStats) {
  if (!rawStats || typeof rawStats !== 'object' || Array.isArray(rawStats)) return false;
  const clean = sanitizeEquipRandomStats(rawStats, { identified: true });
  return Number.isInteger(clean.affix_tier);
}

function nextIdentifyUnitFloat(rng = null, salt = 0) {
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
  const str = `${Date.now()}:identify:${salt}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

/**
 * 등급별 가중치에 따라 접두 단계(1~5단계)를 추첨한다.
 */
export function rollIdentifyAffixTier(rarityOrItem = 'hero', rng = null) {
  const rarity = normalizeIdentifyRarity(rarityOrItem);
  const table = AFFIX_TIER_WEIGHTS_BY_RARITY[rarity] || AFFIX_TIER_WEIGHTS_BY_RARITY.hero;
  const totalWeight = table.reduce((acc, row) => acc + row.weight, 0);
  let cursor = nextIdentifyUnitFloat(rng, 10) * totalWeight;
  for (const row of table) {
    if (cursor < row.weight) return row.tier;
    cursor -= row.weight;
  }
  return table[0].tier;
}

/**
 * 감정 주문서 해방 결과를 추첨한다:
 * - 100% 확률로 유효 8종 접두 중 1종(부위 가중치 반영) + 1~5단계(affixTier)를 추첨하여 반환한다.
 */
export function rollIdentifyEquipResult({
  rarity = 'hero',
  slot = 'armor',
  currentAffixId = null,
  rng = null
} = {}) {
  const normRarity = normalizeIdentifyRarity(rarity) === 'legend' ? 'legend' : 'hero';
  const existingAffix = normalizeEquipAffixId(currentAffixId);
  const affixId =
    existingAffix ||
    rollDropEquipAffix({
      rarity: normRarity === 'legend' ? 'legend' : 'unique',
      slot,
      guarantee: true,
      rng
    });
  const affixTier = rollIdentifyAffixTier(normRarity, rng);
  const affix = getEquipAffix(affixId, affixTier);
  return {
    identified: true,
    affixId,
    affixTier,
    affix,
    randomStats: { affix_tier: affixTier }
  };
}

export function formatIdentifiedEquipDisplayName(
  baseName,
  { affixId = null, enchant = 0, identified = true } = {}
) {
  const safeName = String(baseName || '장비');
  if (!identified) {
    const enh = Math.max(0, Math.floor(Number(enchant || 0)));
    const enhPrefix = enh > 0 ? `+${enh} ` : '';
    return `[미감정] ${enhPrefix}${safeName}`;
  }
  return formatAffixedEquipName(safeName, affixId, enchant);
}

/**
 * 선택한 장비에 감정 주문서(identify_scroll)를 사용할 수 있는지 평가한다.
 */
export function evaluateEquipIdentify({
  item = null,
  template = null,
  player = null
} = {}) {
  const scrollOwned = Math.max(
    0,
    Math.floor(Number(player?.consumables?.[IDENTIFY_SCROLL_ITEM_ID] || 0))
  );

  if (!item || typeof item !== 'object') {
    return {
      canIdentify: false,
      code: 'NO_TARGET',
      reason: '감정할 미감정 영웅·전설 장비를 선택하세요.',
      isIdentified: true,
      isHeroOrAbove: false,
      rarity: 'common',
      rarityLabel: '일반',
      slotGroup: 'armor',
      slotGroupLabel: '방어구 · 보조',
      scrollOwned,
      scrollRequired: 1
    };
  }

  const rarity = normalizeIdentifyRarity(item, template);
  const rarityLabel = IDENTIFY_RARITY_LABELS[rarity] || '일반';
  const heroOrAbove = IDENTIFIABLE_RARITY_SET.has(rarity);
  const identified = isEquipIdentified(item);
  const slotGroup = resolveIdentifySlotGroup(item.slot || template?.slot || 'armor');
  const slotGroupLabel = IDENTIFY_SLOT_GROUP_META[slotGroup]?.label || '방어구 · 보조';

  if (identified) {
    return {
      canIdentify: false,
      code: 'ALREADY_IDENTIFIED',
      reason: '이미 감정이 완료된 장비입니다. 접두·단계 변경은 [🔮 감정 재연마]를 이용하세요.',
      isIdentified: true,
      isHeroOrAbove: heroOrAbove,
      rarity,
      rarityLabel,
      slotGroup,
      slotGroupLabel,
      scrollOwned,
      scrollRequired: 1
    };
  }

  if (!heroOrAbove) {
    return {
      canIdentify: false,
      code: 'RARITY_NOT_ELIGIBLE',
      reason: '영웅 이상(영웅·전설) 등급 미감정 장비만 감정할 수 있습니다.',
      isIdentified: false,
      isHeroOrAbove: false,
      rarity,
      rarityLabel,
      slotGroup,
      slotGroupLabel,
      scrollOwned,
      scrollRequired: 1
    };
  }

  if (scrollOwned < 1) {
    return {
      canIdentify: false,
      code: 'NO_IDENTIFY_SCROLL',
      reason: `가방에 [감정 주문서]가 부족합니다. 도라의 잡화 상점에서 구매하세요. (보유 ${scrollOwned}/1장)`,
      isIdentified: false,
      isHeroOrAbove: true,
      rarity,
      rarityLabel,
      slotGroup,
      slotGroupLabel,
      scrollOwned,
      scrollRequired: 1
    };
  }

  return {
    canIdentify: true,
    code: 'OK',
    reason: '',
    isIdentified: false,
    isHeroOrAbove: true,
    rarity,
    rarityLabel,
    slotGroup,
    slotGroupLabel,
    scrollOwned,
    scrollRequired: 1
  };
}

/**
 * 감정 완료 직후 띄우는 전용 [감정 결과 팝업] 뷰 모델 생성기
 * - 발현된 접두명, 단계(1~5단계), 확정 능력치와 함께 해당 접두의 [최소 수치(1단계) ~ 최대 수치(5단계)] 및
 *   1~5단계 전체 구간 비교를 한눈에 보여준다.
 */
export function buildIdentifyResultPopupModel({
  uid = null,
  baseName = '장비',
  affixId = null,
  affixTier = DEFAULT_EQUIP_AFFIX_TIER,
  rarity = 'hero',
  enhance = 0,
  scrollRemaining = 0
} = {}) {
  const normRarity = normalizeIdentifyRarity(rarity);
  const rarityLabel = IDENTIFY_RARITY_LABELS[normRarity] || '영웅';
  const tier = normalizeEquipAffixTier(affixTier, DEFAULT_EQUIP_AFFIX_TIER);
  const affix = getEquipAffix(affixId, tier);
  const tierSteps = getEquipAffixTierTable(affixId) || [];
  const fullName = formatAffixedEquipName(baseName, affixId, enhance, { identified: true });

  return {
    uid,
    baseName,
    fullName,
    enhance: Math.max(0, Math.floor(Number(enhance || 0))),
    rarity: normRarity,
    rarityLabel,
    affixId: affix?.id || null,
    prefix: affix?.prefix || '무접두',
    statLabel: affix?.statLabel || '감정 능력치',
    color: affix?.color || '#facc15',
    tier,
    tierLabel: affix?.tierLabel || `${tier}단계`,
    tierGradeLabel: affix?.tierGradeLabel || '표준',
    tierColor: affix?.tierColor || '#cbd5e1',
    isMinTier: Boolean(affix?.isMinTier),
    isMaxTier: Boolean(affix?.isMaxTier),
    currentSummary: affix?.summary || '-',
    minSummary: affix?.minSummary || '-',
    maxSummary: affix?.maxSummary || '-',
    rangeSummary: affix?.rangeSummary || '-',
    scrollRemaining: Math.max(0, Math.floor(Number(scrollRemaining || 0))),
    steps: tierSteps.map((st) => ({
      tier: st.tier,
      tierLabel: st.tierLabel,
      summary: st.summary,
      isActive: st.tier === tier,
      isMax: st.tier === MAX_EQUIP_AFFIX_TIER
    }))
  };
}

/**
 * 고가독성 단일 표 [감정 접두 8종 × 5단계(최소~최대) 수치표] 전용 창 뷰 모델 생성기
 */
export function buildIdentifyRangeCodexCatalog({
  inspectItem = null,
  inspectTemplate = null
} = {}) {
  let inspectContext = null;
  if (inspectItem && typeof inspectItem === 'object') {
    const iRarity = normalizeIdentifyRarity(inspectItem, inspectTemplate);
    const iSlot = inspectItem.slot || inspectTemplate?.slot || 'armor';
    const iGroup = resolveIdentifySlotGroup(iSlot);
    const iIdentified = isEquipIdentified(inspectItem);
    const iAffixId = iIdentified
      ? normalizeEquipAffixId(inspectItem.affixId ?? inspectItem.affix_id)
      : null;
    const iTier = iIdentified
      ? resolveItemAffixTier(inspectItem, DEFAULT_EQUIP_AFFIX_TIER)
      : null;
    const iAffix = iAffixId ? getEquipAffix(iAffixId, iTier) : null;
    const baseName =
      inspectItem.name || inspectTemplate?.name || inspectItem.templateId || '장비';

    inspectContext = {
      uid: inspectItem.uid || null,
      itemId: inspectItem.templateId || inspectItem.itemId || null,
      baseName,
      displayName: formatIdentifiedEquipDisplayName(baseName, {
        affixId: iAffixId,
        enchant: inspectItem.enchant ?? inspectItem.enhance ?? 0,
        identified: iIdentified
      }),
      rarity: iRarity,
      rarityLabel: IDENTIFY_RARITY_LABELS[iRarity] || '영웅',
      slot: iSlot,
      slotGroup: iGroup,
      slotGroupLabel: IDENTIFY_SLOT_GROUP_META[iGroup]?.label || '방어구 · 보조',
      identified: iIdentified,
      hasExplicitTier: hasExplicitItemAffixTier(inspectItem),
      affixId: iAffixId,
      affixTier: iTier,
      affix: iAffix
    };
  }

  const rows = EQUIP_AFFIX_IDS.map((id) => {
    const t1 = EQUIP_AFFIX_TIERS_BY_ID[id][1];
    const tiers = EQUIP_AFFIX_TIERS.map((t) => {
      const entry = EQUIP_AFFIX_TIERS_BY_ID[id][t];
      const isCurrentCell = Boolean(
        inspectContext?.identified &&
          inspectContext.affixId === id &&
          inspectContext.affixTier === t
      );
      return {
        tier: t,
        tierLabel: entry.tierLabel,
        summary: entry.summary,
        isCurrentCell
      };
    });
    const isCurrentRow = Boolean(
      inspectContext?.identified && inspectContext.affixId === id
    );
    return {
      id,
      prefix: t1.prefix,
      statLabel: t1.statLabel,
      color: t1.color,
      desc: RAW_DESC_SHORT(t1),
      minSummary: t1.minSummary,
      maxSummary: t1.maxSummary,
      rangeSummary: t1.rangeSummary,
      isCurrentRow,
      currentTier: isCurrentRow ? inspectContext.affixTier : null,
      tiers
    };
  });

  return {
    minTier: MIN_EQUIP_AFFIX_TIER,
    maxTier: MAX_EQUIP_AFFIX_TIER,
    tierHeaders: EQUIP_AFFIX_TIERS.map((t) => EQUIP_AFFIX_TIER_META[t]),
    tierProbabilities: {
      hero: AFFIX_TIER_WEIGHTS_BY_RARITY.hero,
      legend: AFFIX_TIER_WEIGHTS_BY_RARITY.legend
    },
    rows,
    inspectContext
  };
}

function RAW_DESC_SHORT(affixEntry) {
  return affixEntry?.statLabel || '';
}
