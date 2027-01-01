/* ==========================================================================
   equipAutoSell.js - 등급별 드롭 장비 자동 판매 및 가방 미강화(+0) 일괄 판매 순수 규칙 모듈
   - DOM / Canvas / 네트워크 / Supabase RPC 의존 0건 (Vitest · 엔진 · UI 공용)
   - 안전 불변식:
     1) 전설(legend / legendary) 등급은 어떤 설정에서도 자동 판매·일괄 판매 대상에서 영구 제외
     2) 귀속(bound) 아이템은 자동 판매·일괄 판매 대상에서 제외
     3) 가방 일괄 판매는 반드시 미강화(+0) 장비만 대상으로 하며 +1 이상 강화 장비는 영구 보호
     4) autoSellProtectAffixed !== false(기본 true)이면 감정 옵션(affixId) 보유 장비 자동 보호
   ========================================================================== */

import { normalizeEquipAffixId } from './equipAffixes.js';

export const AUTO_SELLABLE_RARITIES = Object.freeze(['common', 'rare', 'hero']);

export const EQUIP_SELL_RARITY_LABELS = Object.freeze({
  common: '일반',
  rare: '희귀',
  hero: '영웅',
  legend: '전설'
});

/**
 * 아이템 인스턴스 또는 템플릿의 희귀도를 4단 정규 키(common | rare | hero | legend)로 변환한다.
 */
export function normalizeEquipSellRarity(itemOrTpl, fallbackTpl = null) {
  const raw = String(
    itemOrTpl?.rarity ||
      fallbackTpl?.rarity ||
      itemOrTpl?.grade ||
      fallbackTpl?.grade ||
      'common'
  )
    .trim()
    .toLowerCase();

  if (raw === 'legend' || raw === 'legendary') return 'legend';
  if (raw === 'hero' || raw === 'unique') return 'hero';
  if (raw === 'rare') return 'rare';
  return 'common';
}

export function getEquipSellRarityLabel(rarityOrItem, fallbackTpl = null) {
  const key =
    typeof rarityOrItem === 'string'
      ? normalizeEquipSellRarity({ rarity: rarityOrItem })
      : normalizeEquipSellRarity(rarityOrItem, fallbackTpl);
  return EQUIP_SELL_RARITY_LABELS[key] || '일반';
}

/**
 * 상점 장비 매입가 공식과 100% 동일한 판매가 산출:
 *   기본 매입가(tpl.sellPrice || 100) + 강화 수치 * 250
 */
export function calcEquipSellPrice(item, equipTemplates = null) {
  const itemId = item?.templateId || item?.itemId || item?.id || '';
  const tpl =
    (equipTemplates && itemId ? equipTemplates[itemId] : null) ||
    (item && typeof item.sellPrice === 'number' ? item : null);
  const basePrice = Math.max(0, Math.floor(Number(tpl?.sellPrice ?? item?.sellPrice ?? 100) || 100));
  const enh = Math.max(0, Math.floor(Number(item?.enchant ?? item?.enhance ?? 0) || 0));
  return basePrice + enh * 250;
}

/**
 * autoSettings에서 현재 활성화된 자동 판매 등급 배열(['common', 'rare', 'hero'] 부분집합)을 추출한다.
 */
export function resolveEnabledAutoSellRarities(settings = null) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const list = [];
  if (s.autoSellCommon === true) list.push('common');
  if (s.autoSellRare === true) list.push('rare');
  if (s.autoSellHero === true) list.push('hero');
  return list;
}

/**
 * 필드 드롭 장비가 즉시 자동 판매 대상인지 판정한다.
 */
export function shouldAutoSellDroppedEquip({
  tpl = null,
  affixId = null,
  identified = true,
  settings = null,
  isBound = false
} = {}) {
  if (!tpl || typeof tpl !== 'object') return false;
  if (isBound || tpl.bound === true) return false;
  if (identified === false) return false;

  const rarity = normalizeEquipSellRarity(tpl);
  if (rarity === 'legend') return false;

  const s = settings && typeof settings === 'object' ? settings : {};
  const protectAffixed = s.autoSellProtectAffixed !== false;
  const cleanAffix = normalizeEquipAffixId(affixId);
  if (protectAffixed && cleanAffix) return false;

  if (rarity === 'common') return Boolean(s.autoSellCommon);
  if (rarity === 'rare') return Boolean(s.autoSellRare);
  if (rarity === 'hero') return Boolean(s.autoSellHero);
  return false;
}

/**
 * 가방 미장착 장비 배열(bagEquips)에서 일괄 판매 대상(+0, 비귀속, 비전설, 선택 등급)과 보존 대상을 분리한다.
 */
export function partitionBagEquipsForBatchSell(
  bagEquips,
  {
    rarities = [],
    protectAffixed = true,
    maxEnhance = 0,
    equipTemplates = null,
    itemsById = null
  } = {}
) {
  const src = Array.isArray(bagEquips) ? bagEquips : [];
  const allowedSet = new Set(
    (Array.isArray(rarities) ? rarities : [])
      .map((r) => normalizeEquipSellRarity({ rarity: r }))
      .filter((r) => AUTO_SELLABLE_RARITIES.includes(r))
  );

  const soldItems = [];
  const keptItems = [];
  let totalGold = 0;
  const byRarityCounts = { common: 0, rare: 0, hero: 0 };

  for (const eq of src) {
    if (!eq || typeof eq !== 'object') continue;
    const itemId = String(eq.templateId || eq.itemId || '');
    const tpl = (equipTemplates && itemId ? equipTemplates[itemId] : null) || null;
    const rawItemDef = (itemsById && itemId ? itemsById[itemId] : null) || null;
    const rarity = normalizeEquipSellRarity(eq, tpl);
    const enh = Math.max(0, Math.floor(Number(eq.enchant ?? eq.enhance ?? 0) || 0));
    const hasAffix = Boolean(normalizeEquipAffixId(eq.affixId ?? eq.affix_id));
    const bound = Boolean(eq.bound || eq.isBound || tpl?.bound || rawItemDef?.bound);
    const locked = Boolean(eq.locked === true || eq.is_locked === true);
    const unidentified = eq.identified === false || eq.is_identified === false;
    const hasRandomStats = Boolean(
      eq.randomStats &&
        typeof eq.randomStats === 'object' &&
        Object.keys(eq.randomStats).length > 0
    );

    const eligible =
      rarity !== 'legend' &&
      !bound &&
      !locked &&
      !unidentified &&
      enh <= maxEnhance &&
      allowedSet.has(rarity) &&
      !(protectAffixed && (hasAffix || hasRandomStats));

    if (eligible) {
      const price = calcEquipSellPrice(eq, equipTemplates);
      soldItems.push({ item: eq, rarity, price });
      totalGold += price;
      byRarityCounts[rarity] = (byRarityCounts[rarity] || 0) + 1;
    } else {
      keptItems.push(eq);
    }
  }

  return {
    soldItems,
    keptItems,
    soldCount: soldItems.length,
    totalGold,
    byRarityCounts
  };
}
