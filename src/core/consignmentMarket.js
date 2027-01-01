/* ==========================================================================
   consignmentMarket.js - [Phase C21] 속삭임 섬 무인 위탁 거래소 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 / Supabase RPC 의존 0건 (브라우저 · Node · Vitest 공용)
   - 핵심 불변식:
     1) 신규 테이블 생성 0건: 기존 public.trades(trade_kind = 'market') + public.trade_items
        에스크로 구조와 public.mails 에스크로 우편 정산을 결합한다.
     2) 귀속(bound: true · bound_abyss_crystal), 잠금(🔒 locked), 장착 중(equipped) 아이템은
        클라이언트 사전 평가와 서버 RPC 양쪽에서 100% 등록 차단된다.
     3) 정산 수수료는 기본 5%(500 bps) 소각이며, 비혼돈(성향 300+) 성소 수호 결의단원은
        [성소 수호의 축복] 혜택으로 3%(300 bps) 감면 수수료가 적용된다.
     4) 장비 감정 접두(affix_id) 및 강화 수치(+0~+30)는 위탁 등록 -> 즉시 구매 -> 회수 전 과정에서
        100% 무손실 보존된다.
   ========================================================================== */

import {
  normalizeEquipAffixId,
  getEquipAffix,
  formatAffixedEquipName,
  formatEquipAffixBadgeText
} from './equipAffixes.js';
import {
  EQUIPMENT_SLOT_ORDER,
  getEquipmentSlotLabel,
  isRingSlot
} from './equipmentSlots.js';
import { isEquipLocked } from './equipLockAndReforge.js';
import {
  isEquipIdentified,
  sanitizeEquipRandomStats,
  formatEquipRandomStatsInlineSummary
} from './equipIdentify.js';

export const MARKET_MIN_PRICE = 10;
export const MARKET_MAX_PRICE = 500_000_000;
export const MARKET_MAX_ACTIVE_LISTINGS = 8;
export const MARKET_LISTING_DURATION_HOURS = 72;
export const MARKET_BASE_FEE_BPS = 500; // 기본 5% 정산 소각 수수료
export const MARKET_SANCTUARY_FEE_BPS = 300; // 성소 수호 결의단(비혼돈) 3% 감면 수수료
export const MARKET_CHAOTIC_THRESHOLD = 300;
export const MARKET_BAG_SLOT_CAP = 50;
export const MARKET_STACK_QTY_CAP = 9999;
export const MARKET_ESCROW_SENDER_NAME = '속삭임 섬 위탁 거래소';

export const MARKET_CATEGORY_TABS = Object.freeze([
  Object.freeze({ id: 'all', label: '전체 매물' }),
  Object.freeze({ id: 'weapon', label: '무기' }),
  Object.freeze({ id: 'armor', label: '방어구·보조' }),
  Object.freeze({ id: 'accessory', label: '장신구' }),
  Object.freeze({ id: 'material', label: '제작 재료' }),
  Object.freeze({ id: 'consumable', label: '주문서·비전서' })
]);

export const MARKET_RARITY_TABS = Object.freeze([
  Object.freeze({ id: 'all', label: '전체 등급' }),
  Object.freeze({ id: 'legend', label: '전설' }),
  Object.freeze({ id: 'unique', label: '영웅' }),
  Object.freeze({ id: 'rare', label: '희귀' }),
  Object.freeze({ id: 'common', label: '일반' })
]);

export const MARKET_SORT_OPTIONS = Object.freeze([
  Object.freeze({ id: 'newest', label: '최신 등록순' }),
  Object.freeze({ id: 'price_asc', label: '총액 낮은순' }),
  Object.freeze({ id: 'price_desc', label: '총액 높은순' }),
  Object.freeze({ id: 'unit_price_asc', label: '개당 단가순' }),
  Object.freeze({ id: 'enhance_desc', label: '고강화순' })
]);

const RARITY_RANK = Object.freeze({
  legend: 4,
  legendary: 4,
  hero: 3,
  unique: 3,
  rare: 2,
  common: 1
});

const RARITY_BASE_VALUE = Object.freeze({
  common: 900,
  rare: 4200,
  unique: 16000,
  legend: 55000
});

/**
 * 아이템 희귀도를 UI/도감 표준 키(common / rare / unique / legend)로 정규화한다.
 */
export function normalizeMarketRarity(item, fallbackTpl = null) {
  const raw = String(
    item?.rarity || item?.grade || fallbackTpl?.rarity || fallbackTpl?.grade || 'common'
  )
    .trim()
    .toLowerCase();
  if (raw === 'legend' || raw === 'legendary') return 'legend';
  if (raw === 'unique' || raw === 'hero') return 'unique';
  if (raw === 'rare') return 'rare';
  return 'common';
}

export function getMarketRarityLabel(rarityKey) {
  const key = normalizeMarketRarity({ rarity: rarityKey });
  if (key === 'legend') return '전설';
  if (key === 'unique') return '영웅';
  if (key === 'rare') return '희귀';
  return '일반';
}

/**
 * 아이템 정의에서 위탁 거래소 카테고리(weapon / armor / accessory / material / consumable)를 분류한다.
 */
export function resolveMarketCategory(itemId, itemsById = {}, equipSlotHint = null) {
  const id = String(itemId || '').trim();
  const tpl = (itemsById && itemsById[id]) || null;
  const slot = String(equipSlotHint || tpl?.slot || '').trim().toLowerCase();

  if (slot === 'weapon') return 'weapon';
  if (isRingSlot(slot) || slot === 'necklace') return 'accessory';
  if (
    slot === 'helm' ||
    slot === 'armor' ||
    slot === 'sub' ||
    slot === 'cloak' ||
    slot === 'gloves' ||
    slot === 'boots'
  ) {
    return 'armor';
  }

  const cat = String(tpl?.category || tpl?.type || '').trim().toLowerCase();
  if (
    cat === 'material' ||
    id.endsWith('_ore') ||
    id.endsWith('_shard') ||
    id.endsWith('_ember') ||
    id.endsWith('_scale') ||
    id.endsWith('_heart') ||
    id === 'star_iron' ||
    id === 'arcane_parchment_scrap'
  ) {
    return 'material';
  }
  return 'consumable';
}

/**
 * 안전지대(속삭임 섬 등) 위치 여부를 판정한다.
 */
export function isMarketSafeZone(mapId, mapsById = {}) {
  const cleanId = String(mapId || '').trim();
  if (!cleanId) return false;
  if (cleanId === 'whisper_isle') return true;
  const mapDef = mapsById?.[cleanId];
  return Boolean(mapDef && (mapDef.isSafeZone || mapDef.safe || mapDef.type === 'town'));
}

/**
 * 귀속 아이템 여부를 판정한다.
 */
export function isMarketBoundItem(item, tpl = null) {
  const itemId = String(item?.templateId || item?.itemId || item?.item_id || tpl?.id || '').trim();
  if (itemId === 'bound_abyss_crystal') return true;
  return Boolean(item?.bound || item?.isBound || tpl?.bound);
}

/**
 * 희망 판매가에 대한 위탁 정산 수수료(소각분) 및 실수령 크로니아를 결정론적으로 산출한다.
 * - 기본 5%(500 bps), 비혼돈(성향 >= 300) 성소 수호 결의단원은 3%(300 bps)
 */
export function computeMarketFee({
  askPrice = 0,
  isSanctuaryHolder = false,
  alignmentScore = 500
} = {}) {
  const cleanAsk = Math.max(0, Math.floor(Number(askPrice) || 0));
  const align = Number.isFinite(Number(alignmentScore)) ? Math.floor(Number(alignmentScore)) : 500;
  const hasSanctuaryDiscount = Boolean(isSanctuaryHolder && align >= MARKET_CHAOTIC_THRESHOLD);
  const feeBps = hasSanctuaryDiscount ? MARKET_SANCTUARY_FEE_BPS : MARKET_BASE_FEE_BPS;
  const feeCur = Math.max(0, Math.floor((cleanAsk * feeBps) / 10000));
  const netProceeds = Math.max(0, cleanAsk - feeCur);

  return {
    askPrice: cleanAsk,
    feeBps,
    feePctText: hasSanctuaryDiscount ? '3%' : '5%',
    feeCur,
    netProceeds,
    hasSanctuaryDiscount
  };
}

/**
 * 아이템의 상점가·희귀도·강화도·감정 접두를 기반으로 위탁 등록 참고가를 제안한다.
 */
export function suggestMarketAskPrice({
  itemId,
  enhance = 0,
  affixId = null,
  qty = 1,
  itemsById = {}
} = {}) {
  const id = String(itemId || '').trim();
  const tpl = itemsById?.[id] || null;
  const rarity = normalizeMarketRarity(tpl);
  const cleanQty = Math.max(1, Math.min(MARKET_STACK_QTY_CAP, Math.floor(Number(qty) || 1)));
  const cleanEnh = Math.max(0, Math.min(30, Math.floor(Number(enhance) || 0)));
  const cleanAffix = normalizeEquipAffixId(affixId);

  const shopPrice = Math.max(0, Math.floor(Number(tpl?.price || tpl?.buyPrice || 0)));
  const isEquip = Boolean(tpl?.slot || tpl?.type === 'equipment' || tpl?.stackable === false);

  let unitRef = shopPrice > 0 ? Math.round(shopPrice * 0.85) : RARITY_BASE_VALUE[rarity] || 900;
  if (isEquip) {
    if (shopPrice <= 0) {
      unitRef = RARITY_BASE_VALUE[rarity] || 1500;
    }
    if (cleanEnh > 0) {
      const safeBonus = Math.min(cleanEnh, 6) * 0.18;
      const highBonus = cleanEnh > 6 ? Math.pow(1.32, Math.min(14, cleanEnh - 6)) - 1 : 0;
      unitRef = Math.round(unitRef * (1 + safeBonus + highBonus));
    }
    if (cleanAffix) {
      unitRef = Math.round(unitRef * 1.25);
    }
    return Math.max(MARKET_MIN_PRICE, Math.min(MARKET_MAX_PRICE, Math.round(unitRef / 10) * 10));
  }

  if (shopPrice <= 0) {
    if (id.startsWith('tome_') || id.startsWith('contract_')) unitRef = 28000;
    else if (id === 'archwyrm_flame_heart') unitRef = 45000;
    else if (id === 'black_wyrm_scale') unitRef = 12000;
    else if (id === 'star_iron' || id === 'hellfire_ember') unitRef = 4500;
    else if (id === 'arcane_leap_scroll' || id === 'blessed_scroll') unitRef = 15000;
    else unitRef = 650;
  }

  const total = unitRef * cleanQty;
  return Math.max(MARKET_MIN_PRICE, Math.min(MARKET_MAX_PRICE, Math.round(total / 10) * 10));
}

/**
 * 플레이어 가방에서 위탁 등록 가능한 후보 목록과 차단 사유별(잠금/귀속/착용) 목록을 수집한다.
 */
export function collectMarketListableBagEntries(
  player,
  itemsById = {},
  equipTemplates = {}
) {
  const listable = [];
  const locked = [];
  const bound = [];
  const equipped = [];

  if (!player || typeof player !== 'object') {
    return { listable, locked, bound, equipped };
  }

  for (const slot of EQUIPMENT_SLOT_ORDER) {
    const eq = player.equipment?.[slot];
    if (!eq) continue;
    const itemId = String(eq.templateId || eq.itemId || slot);
    const tpl = equipTemplates?.[itemId] || itemsById?.[itemId] || null;
    const enh = Math.max(0, Math.floor(Number(eq.enchant ?? eq.enhance ?? 0)));
    const affixId = normalizeEquipAffixId(eq.affixId ?? eq.affix_id);
    const baseName = eq.name || tpl?.name || itemId;
    equipped.push({
      key: `equipped_${slot}`,
      uid: eq.uid || null,
      isEquip: true,
      slot,
      slotLabel: getEquipmentSlotLabel(slot),
      itemId,
      name: baseName,
      fullName: formatAffixedEquipName(baseName, affixId, enh),
      rarity: normalizeMarketRarity(eq, tpl),
      enhance: enh,
      affixId
    });
  }

  const bagEquips = Array.isArray(player.bagEquips) ? player.bagEquips : [];
  bagEquips.forEach((eq, idx) => {
    if (!eq) return;
    const itemId = String(eq.templateId || eq.itemId || '').trim();
    if (!itemId) return;
    const tpl = equipTemplates?.[itemId] || itemsById?.[itemId] || null;
    const enh = Math.max(0, Math.floor(Number(eq.enchant ?? eq.enhance ?? 0)));
    const identified = isEquipIdentified(eq);
    const affixId = identified ? normalizeEquipAffixId(eq.affixId ?? eq.affix_id) : null;
    const baseName = eq.name || tpl?.name || itemId;
    const slot = eq.slot || tpl?.slot || 'weapon';
    const rarity = normalizeMarketRarity(eq, tpl);
    const randomStats = sanitizeEquipRandomStats(eq.randomStats ?? eq.random_stats, {
      slot,
      rarity,
      identified
    });
    const randomStatsSummary = formatEquipRandomStatsInlineSummary(randomStats);
    const entry = {
      key: `eq_${eq.uid || `${idx}_${itemId}_${enh}_${affixId || 'plain'}`}`,
      uid: eq.uid || null,
      rowId: eq.rowId || null,
      isEquip: true,
      bagSlot: 50 + idx,
      itemId,
      name: baseName,
      fullName: formatAffixedEquipName(baseName, affixId, enh, { identified }),
      rarity,
      rarityLabel: getMarketRarityLabel(rarity),
      category: resolveMarketCategory(itemId, itemsById, slot),
      slot,
      slotLabel: getEquipmentSlotLabel(slot),
      enhance: enh,
      identified,
      randomStats,
      randomStatsSummary,
      affixId,
      affixSummary: affixId ? formatEquipAffixBadgeText(affixId) : '',
      maxQty: 1,
      suggestedPrice: suggestMarketAskPrice({
        itemId,
        enhance: enh,
        affixId,
        qty: 1,
        itemsById
      })
    };

    if (isMarketBoundItem(eq, tpl)) {
      bound.push(entry);
    } else if (isEquipLocked(eq)) {
      locked.push(entry);
    } else {
      listable.push(entry);
    }
  });

  const consumables = player.consumables && typeof player.consumables === 'object'
    ? player.consumables
    : {};
  for (const [itemId, rawCnt] of Object.entries(consumables)) {
    const maxQty = Math.floor(Number(rawCnt) || 0);
    if (maxQty <= 0) continue;
    const tpl = itemsById?.[itemId] || null;
    const rarity = normalizeMarketRarity(tpl);
    const baseName = tpl?.name || itemId;
    const entry = {
      key: `st_${itemId}`,
      uid: null,
      rowId: null,
      isEquip: false,
      bagSlot: null,
      itemId,
      name: baseName,
      fullName: baseName,
      rarity,
      rarityLabel: getMarketRarityLabel(rarity),
      category: resolveMarketCategory(itemId, itemsById, null),
      slot: null,
      slotLabel: resolveMarketCategory(itemId, itemsById, null) === 'material' ? '제작 재료' : '소모품·비전서',
      enhance: 0,
      affixId: null,
      affixSummary: '',
      maxQty,
      suggestedPrice: suggestMarketAskPrice({
        itemId,
        enhance: 0,
        affixId: null,
        qty: 1,
        itemsById
      })
    };

    if (isMarketBoundItem({ itemId }, tpl)) {
      bound.push(entry);
    } else {
      listable.push(entry);
    }
  }

  listable.sort((a, b) => {
    if (a.isEquip !== b.isEquip) return a.isEquip ? -1 : 1;
    const rDiff = (RARITY_RANK[b.rarity] || 1) - (RARITY_RANK[a.rarity] || 1);
    if (rDiff !== 0) return rDiff;
    if (b.enhance !== a.enhance) return b.enhance - a.enhance;
    return a.fullName.localeCompare(b.fullName, 'ko');
  });

  return { listable, locked, bound, equipped };
}

/**
 * 위탁 판매 등록 가능 여부와 수수료·실수령액을 사전 검증한다.
 */
export function evaluateMarketListing({
  player,
  itemEntry,
  qty = 1,
  askPrice = 0,
  activeListingCount = 0,
  isSanctuaryHolder = false,
  mapsById = {},
  itemsById = {},
  requireSafeZone = true
} = {}) {
  if (!player) {
    return {
      canList: false,
      code: 'NO_PLAYER',
      reason: '활성 캐릭터 정보를 확인할 수 없습니다.'
    };
  }

  if (requireSafeZone && !isMarketSafeZone(player.mapId, mapsById)) {
    return {
      canList: false,
      code: 'NOT_IN_SAFE_ZONE',
      reason: '위탁 물품 등록은 안전지대(속삭임 섬)에서만 가능합니다. (검색·즉시 구매는 모든 지역 가능)'
    };
  }

  const curCount = Math.max(0, Math.floor(Number(activeListingCount) || 0));
  if (curCount >= MARKET_MAX_ACTIVE_LISTINGS) {
    return {
      canList: false,
      code: 'MAX_LISTINGS_REACHED',
      reason: `동시 위탁 등록 상한(${MARKET_MAX_ACTIVE_LISTINGS}건)에 도달했습니다. 기존 매물을 회수하거나 판매 완료 후 등록하세요.`
    };
  }

  if (!itemEntry || !itemEntry.itemId) {
    return {
      canList: false,
      code: 'NO_ITEM_SELECTED',
      reason: '위탁 등록할 가방 아이템을 먼저 선택하세요.'
    };
  }

  const tpl = itemsById?.[itemEntry.itemId] || null;
  if (itemEntry.equipped === true) {
    return {
      canList: false,
      code: 'ITEM_EQUIPPED',
      reason: '장착 중인 장비는 해제한 뒤에만 위탁 등록할 수 있습니다.'
    };
  }
  if (isMarketBoundItem(itemEntry, tpl)) {
    return {
      canList: false,
      code: 'ITEM_BOUND',
      reason: '귀속 아이템은 위탁 거래소에 등록할 수 없습니다.'
    };
  }
  if (isEquipLocked(itemEntry)) {
    return {
      canList: false,
      code: 'ITEM_LOCKED',
      reason: '잠금(🔒) 보호 중인 장비는 잠금을 해제해야 위탁 등록할 수 있습니다.'
    };
  }

  const cleanQty = Math.floor(Number(qty) || 0);
  const maxQty = itemEntry.isEquip ? 1 : Math.max(1, Math.floor(Number(itemEntry.maxQty) || 1));
  if (cleanQty < 1 || cleanQty > maxQty || cleanQty > MARKET_STACK_QTY_CAP) {
    return {
      canList: false,
      code: 'INVALID_QTY',
      reason: itemEntry.isEquip
        ? '장비 아이템은 1개 단위로만 등록할 수 있습니다.'
        : `수량은 1~${maxQty.toLocaleString()}개 사이여야 합니다.`
    };
  }

  const cleanPrice = Math.floor(Number(askPrice) || 0);
  if (cleanPrice < MARKET_MIN_PRICE || cleanPrice > MARKET_MAX_PRICE) {
    return {
      canList: false,
      code: 'INVALID_PRICE',
      reason: `희망 판매가는 ${MARKET_MIN_PRICE.toLocaleString()} ~ ${MARKET_MAX_PRICE.toLocaleString()} 뎅 사이여야 합니다.`
    };
  }

  const feeInfo = computeMarketFee({
    askPrice: cleanPrice,
    isSanctuaryHolder,
    alignmentScore: player.alignment ?? 500
  });

  return {
    canList: true,
    code: 'OK',
    reason: '',
    qty: cleanQty,
    unitPrice: Math.max(1, Math.floor(cleanPrice / cleanQty)),
    ...feeInfo
  };
}

/**
 * 서버 또는 로컬 위탁 매물 레코드를 UI 표준 뷰모델로 정규화한다.
 */
export function normalizeMarketListingRow(
  rawRow,
  { itemsById = {}, equipTemplates = {}, callerCharacterId = '', nowMs = Date.now() } = {}
) {
  if (!rawRow || typeof rawRow !== 'object') return null;
  const listingId = String(rawRow.listing_id || rawRow.id || '').trim();
  const itemId = String(rawRow.item_id || rawRow.itemId || '').trim();
  if (!listingId || !itemId) return null;

  const tpl = equipTemplates?.[itemId] || itemsById?.[itemId] || null;
  const qty = Math.max(1, Math.floor(Number(rawRow.qty) || 1));
  const enhance = Math.max(0, Math.min(30, Math.floor(Number(rawRow.enhance ?? rawRow.enchant ?? 0))));
  const affixId = normalizeEquipAffixId(rawRow.affix_id ?? rawRow.affixId);
  const affixDef = affixId ? getEquipAffix(affixId) : null;
  const equipSlot = rawRow.equip_slot || rawRow.equipSlot || tpl?.slot || null;
  const isEquip = Boolean(
    equipSlot || enhance > 0 || affixId || tpl?.slot || tpl?.type === 'equipment' || tpl?.stackable === false
  );
  const baseName = rawRow.item_name || tpl?.name || itemId;
  const rarity = normalizeMarketRarity(rawRow, tpl);
  const identified = isEquip ? isEquipIdentified(rawRow) : true;
  const randomStats = isEquip
    ? sanitizeEquipRandomStats(rawRow.random_stats ?? rawRow.randomStats, {
        slot: equipSlot,
        rarity,
        identified
      })
    : {};
  const randomStatsSummary = isEquip ? formatEquipRandomStatsInlineSummary(randomStats) : '';
  const fullName = isEquip
    ? formatAffixedEquipName(baseName, identified ? affixId : null, enhance, { identified })
    : baseName;
  const askPrice = Math.max(0, Math.floor(Number(rawRow.ask_price ?? rawRow.askPrice ?? 0)));
  const feeCur = Math.max(0, Math.floor(Number(rawRow.fee_cur ?? rawRow.feeCur ?? 0)));
  const netProceeds = Math.max(0, askPrice - feeCur);
  const unitPrice = Math.max(1, Math.round(askPrice / qty));

  const sellerId = String(rawRow.seller_character_id || rawRow.sellerId || '').trim();
  const sellerName = String(rawRow.seller_name || rawRow.sellerName || '모험가').trim() || '모험가';
  const buyerName = String(rawRow.buyer_name || rawRow.buyerName || '').trim();
  const status = String(rawRow.status || 'listed').trim().toLowerCase();
  const createdAt = rawRow.created_at || rawRow.createdAt || null;
  const expiresAt = rawRow.expires_at || rawRow.expiresAt || null;
  const completedAt = rawRow.completed_at || rawRow.closed_at || null;
  const expiresAtMs = expiresAt ? Date.parse(expiresAt) : NaN;
  const isExpired =
    status === 'expired' ||
    (status === 'listed' && Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs);
  const remainingMs = Number.isFinite(expiresAtMs) ? Math.max(0, expiresAtMs - nowMs) : 0;
  const isMine = Boolean(callerCharacterId && sellerId && String(callerCharacterId) === sellerId);

  return {
    listingId,
    itemId,
    baseName,
    fullName,
    isEquip,
    equipSlot,
    slotLabel: isEquip
      ? getEquipmentSlotLabel(equipSlot || 'weapon')
      : resolveMarketCategory(itemId, itemsById, null) === 'material'
        ? '제작 재료'
        : '소모품·비전서',
    category: resolveMarketCategory(itemId, itemsById, equipSlot),
    rarity,
    rarityLabel: getMarketRarityLabel(rarity),
    rarityRank: RARITY_RANK[rarity] || 1,
    qty,
    enhance,
    identified,
    randomStats,
    randomStatsSummary,
    affixId,
    affixPrefix: identified ? affixDef?.prefix || '' : '',
    affixSummary: identified && affixId ? formatEquipAffixBadgeText(affixId) : '',
    askPrice,
    unitPrice,
    feeCur,
    netProceeds,
    sellerId,
    sellerName,
    sellerClassId: String(rawRow.seller_class_id || rawRow.sellerClassId || ''),
    buyerName,
    status,
    isExpired,
    isMine,
    createdAt,
    createdAtMs: createdAt ? Date.parse(createdAt) || 0 : 0,
    expiresAt,
    completedAt,
    remainingHours: Math.max(0, Math.ceil(remainingMs / 3600000))
  };
}

/**
 * 즉시 구매 가능 여부(본인 매물 차단 · 잔액 · 가방 50슬롯 여유)를 사전 판정한다.
 */
export function evaluateMarketPurchase({
  buyer,
  buyerCharacterId = '',
  listing,
  nowMs = Date.now()
} = {}) {
  if (!buyer) {
    return { canBuy: false, code: 'NO_PLAYER', reason: '활성 캐릭터 정보를 확인할 수 없습니다.' };
  }
  if (!listing || listing.status !== 'listed') {
    return { canBuy: false, code: 'LISTING_NOT_AVAILABLE', reason: '이미 판매되었거나 취소된 매물입니다.' };
  }
  if (listing.isExpired || (listing.expiresAt && Date.parse(listing.expiresAt) <= nowMs)) {
    return { canBuy: false, code: 'LISTING_EXPIRED', reason: '위탁 게시 기한이 만료된 매물입니다.' };
  }
  const cleanBuyerId = String(buyerCharacterId || buyer.characterId || buyer.id || '').trim();
  if (listing.isMine || (cleanBuyerId && listing.sellerId && cleanBuyerId === listing.sellerId)) {
    return {
      canBuy: false,
      code: 'SELF_PURCHASE_NOT_ALLOWED',
      reason: '본인이 등록한 매물은 구매할 수 없습니다. [내 위탁 관리]에서 회수하세요.'
    };
  }

  const cur = Math.max(0, Math.floor(Number(buyer.cur ?? buyer.gold ?? 0)));
  if (cur < listing.askPrice) {
    return {
      canBuy: false,
      code: 'INSUFFICIENT_CRONIA',
      reason: `뎅이 부족합니다. (필요: ${listing.askPrice.toLocaleString()} / 보유: ${cur.toLocaleString()})`
    };
  }

  if (listing.isEquip) {
    const bagEquipCnt = Array.isArray(buyer.bagEquips) ? buyer.bagEquips.length : 0;
    if (bagEquipCnt >= MARKET_BAG_SLOT_CAP) {
      return {
        canBuy: false,
        code: 'BUYER_BAG_FULL',
        reason: `장비 가방(${MARKET_BAG_SLOT_CAP}칸)이 가득 차 구매할 수 없습니다. 가방을 먼저 비워주세요.`
      };
    }
  } else {
    const consumables = buyer.consumables && typeof buyer.consumables === 'object' ? buyer.consumables : {};
    const existingQty = Math.max(0, Math.floor(Number(consumables[listing.itemId]) || 0));
    if (existingQty > 0) {
      if (existingQty + listing.qty > MARKET_STACK_QTY_CAP) {
        return {
          canBuy: false,
          code: 'STACK_CAP_EXCEEDED',
          reason: `해당 아이템 최대 보유 수량(${MARKET_STACK_QTY_CAP.toLocaleString()}개)을 초과합니다.`
        };
      }
    } else {
      const stackKinds = Object.values(consumables).filter((n) => Math.floor(Number(n) || 0) > 0).length;
      if (stackKinds >= MARKET_BAG_SLOT_CAP) {
        return {
          canBuy: false,
          code: 'BUYER_BAG_FULL',
          reason: `소모품·재료 가방(${MARKET_BAG_SLOT_CAP}종)이 가득 차 구매할 수 없습니다.`
        };
      }
    }
  }

  return {
    canBuy: true,
    code: 'OK',
    reason: '',
    remainingCurAfter: cur - listing.askPrice
  };
}

/**
 * 장터 매물 목록을 검색어·카테고리·등급·감정 접두·보유 크로니아 내 구매 가능 필터 및 정렬 기준으로 필터링한다.
 */
export function filterAndSortMarketListings(
  listings = [],
  {
    query = '',
    category = 'all',
    rarity = 'all',
    affixId = 'all',
    onlyAffordable = false,
    hideMine = false,
    buyerCur = 0,
    sortBy = 'newest'
  } = {}
) {
  const cleanQuery = String(query || '').trim().toLowerCase();
  const cleanCat = String(category || 'all').trim().toLowerCase();
  const cleanRarity = String(rarity || 'all').trim().toLowerCase();
  const cleanAffix = String(affixId || 'all').trim().toLowerCase();
  const wallet = Math.max(0, Math.floor(Number(buyerCur) || 0));

  const filtered = (Array.isArray(listings) ? listings : []).filter((row) => {
    if (!row || row.status !== 'listed' || row.isExpired) return false;
    if (hideMine && row.isMine) return false;
    if (cleanCat !== 'all' && row.category !== cleanCat) return false;
    if (cleanRarity !== 'all' && row.rarity !== cleanRarity) return false;
    if (cleanAffix === 'any_affix') {
      if (!row.affixId) return false;
    } else if (cleanAffix !== 'all' && row.affixId !== cleanAffix) {
      return false;
    }
    if (onlyAffordable && row.askPrice > wallet) return false;

    if (cleanQuery) {
      const hay = [
        row.fullName,
        row.baseName,
        row.sellerName,
        row.slotLabel,
        row.rarityLabel,
        row.affixPrefix,
        row.affixSummary,
        row.enhance > 0 ? `+${row.enhance}` : ''
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(cleanQuery)) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (sortBy === 'price_asc') {
      if (a.askPrice !== b.askPrice) return a.askPrice - b.askPrice;
    } else if (sortBy === 'price_desc') {
      if (b.askPrice !== a.askPrice) return b.askPrice - a.askPrice;
    } else if (sortBy === 'unit_price_asc') {
      if (a.unitPrice !== b.unitPrice) return a.unitPrice - b.unitPrice;
    } else if (sortBy === 'enhance_desc') {
      if (b.enhance !== a.enhance) return b.enhance - a.enhance;
      if (b.rarityRank !== a.rarityRank) return b.rarityRank - a.rarityRank;
    }
    return (b.createdAtMs || 0) - (a.createdAtMs || 0);
  });

  return sorted;
}
