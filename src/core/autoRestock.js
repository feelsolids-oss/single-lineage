/* ==========================================================================
   autoRestock.js - [Phase C20] 위기 귀환 후 물약·귀환서 자동 보급 & 직전 사냥터 복귀 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 혼돈 성향 상점 할증(+20%/+35%) 및 성소 수호 결의단(-5%) 단가를 shopPurchase.js SSOT로 정확히 반영
   - 단시간 연속 위기 귀환(3분 내 3회) 서킷 브레이커로 무리한 사냥터 무한 사망 루프를 원천 차단
   ========================================================================== */

import { computeShopPurchaseBounds, SHOP_CONSUMABLE_MAX_STACK } from './shopPurchase.js';
import { WHISPER_RETURN_SCROLL_ID, isSafeZoneMap } from './movementScrolls.js';

export const AUTO_RESTOCK_POTION_IDS = Object.freeze(['red_potion', 'conc_potion']);
export const DEFAULT_AUTO_RESTOCK_POTION_ID = 'red_potion';

export const AUTO_RESTOCK_CIRCUIT_BREAKER = Object.freeze({
  windowMs: 180000, // 3분 내
  maxReturnsInWindow: 3, // 3회 연속 위기 귀환 시 복귀 자동 중단 (마을 안전 대기)
  minTripCooldownMs: 20000 // 최소 20초 재복귀 간격
});

const DEFAULT_SHOP_PRICES = Object.freeze({
  red_potion: { id: 'red_potion', name: '붉은 회복약', shopPrice: 45, stackable: true },
  conc_potion: { id: 'conc_potion', name: '농축 회복약', shopPrice: 140, stackable: true },
  whisper_return_scroll: {
    id: WHISPER_RETURN_SCROLL_ID,
    name: '속삭임 귀환 서',
    shopPrice: 150,
    stackable: true
  }
});

/**
 * 보유 크로니아·비상 보존금·성향 할증/수호 감면을 반영해 자동 보급 구매 계획을 계산한다.
 * - 1순위: 속삭임 귀환 서 (다음 위기 시 사망 방지용 생명줄 먼저 확보!)
 * - 2순위: 지정 회복약 (붉은 회복약 / 농축 회복약 목표 수량까지 보충)
 */
export function planAutoRestockPurchases({
  player,
  settings = {},
  itemsById = {}
} = {}) {
  if (!player || typeof player !== 'object') {
    return {
      ok: false,
      code: 'NO_PLAYER',
      purchases: [],
      totalEstimatedCost: 0,
      hasHealingPotionAfter: false
    };
  }

  const curNow = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)));
  const minReserve = Math.max(
    0,
    Math.min(100000, Math.floor(Number(settings?.autoRestockMinReserveGold ?? 2000) || 0))
  );
  let spendableBudget = Math.max(0, curNow - minReserve);

  const potionId = AUTO_RESTOCK_POTION_IDS.includes(settings?.autoRestockPotionId)
    ? settings.autoRestockPotionId
    : DEFAULT_AUTO_RESTOCK_POTION_ID;
  const targetPotionQty = Math.max(
    20,
    Math.min(500, Math.floor(Number(settings?.autoRestockPotionTargetQty ?? 150) || 150))
  );
  const targetScrollQty = Math.max(
    0,
    Math.min(30, Math.floor(Number(settings?.autoRestockKeepReturnScrolls ?? 5) || 0))
  );

  const consumables = player.consumables || {};
  const purchases = [];
  let totalEstimatedCost = 0;

  function planSingleItem(itemId, desiredTotalQty) {
    if (desiredTotalQty <= 0) return;
    const rawTpl = itemsById?.[itemId] || DEFAULT_SHOP_PRICES[itemId];
    if (!rawTpl) return;
    const itemTpl = {
      ...rawTpl,
      id: itemId,
      stackable: true,
      shopPrice: Number(rawTpl.shopPrice ?? rawTpl.price ?? DEFAULT_SHOP_PRICES[itemId]?.shopPrice ?? 0)
    };
    const owned = Math.max(0, Math.floor(Number(consumables[itemId] || 0)));
    const cappedTarget = Math.min(SHOP_CONSUMABLE_MAX_STACK, desiredTotalQty);
    const needed = Math.max(0, cappedTarget - owned);
    if (needed <= 0) return;

    const bounds = computeShopPurchaseBounds({
      item: itemTpl,
      player: { ...player, cur: spendableBudget, gold: spendableBudget },
      totalRowCap: 220
    });
    if (!(bounds.unitPrice > 0) || bounds.maxAffordableQty <= 0) return;

    const buyQty = Math.min(needed, bounds.maxAffordableQty);
    if (buyQty <= 0) return;

    const lineCost = buyQty * bounds.unitPrice;
    spendableBudget = Math.max(0, spendableBudget - lineCost);
    totalEstimatedCost += lineCost;
    purchases.push({
      itemId,
      name: itemTpl.name || itemId,
      ownedBefore: owned,
      buyQty,
      expectedAfter: owned + buyQty,
      unitPrice: bounds.unitPrice,
      estimatedCost: lineCost
    });
  }

  // 1) 생명줄인 속삭임 귀환 서부터 우선 보충
  planSingleItem(WHISPER_RETURN_SCROLL_ID, targetScrollQty);
  // 2) 주력 회복약 목표 수량까지 보충
  planSingleItem(potionId, targetPotionQty);

  const ownedRed = Math.max(0, Math.floor(Number(consumables.red_potion || 0)));
  const ownedConc = Math.max(0, Math.floor(Number(consumables.conc_potion || 0)));
  const boughtPotions = purchases
    .filter((p) => p.itemId === 'red_potion' || p.itemId === 'conc_potion')
    .reduce((acc, p) => acc + p.buyQty, 0);
  const totalPotionsAfter = ownedRed + ownedConc + boughtPotions;

  return {
    ok: true,
    potionId,
    targetPotionQty,
    targetScrollQty,
    minReserveGold: minReserve,
    curBefore: curNow,
    purchases,
    totalEstimatedCost,
    totalPotionsAfter,
    hasHealingPotionAfter: totalPotionsAfter > 0
  };
}

/**
 * 자동 보급 완료 후 직전 사냥터로 복귀해도 안전한지 서킷 브레이커·맵 조건을 평가한다.
 * - 전쟁구역(warZone: 결의의 성소), 안전지대, 성소 속박 중, 회복약 0개, 단시간 3회 연속 위기 귀환 시 복귀를 차단한다.
 */
export function evaluateAutoReturnToHuntingMap({
  settings = {},
  originMapId = '',
  maps = {},
  sanctuaryShackleSec = 0,
  totalPotionsAfter = 0,
  recentReturnTimestamps = [],
  lastAutoReturnAtMs = 0,
  nowMs = Date.now()
} = {}) {
  if (!settings?.autoRestockEnabled) {
    return { shouldReturn: false, code: 'RESTOCK_DISABLED', reason: '자동 보급 기능이 꺼져 있습니다.' };
  }
  if (settings?.autoRestockReturnToMap === false) {
    return {
      shouldReturn: false,
      code: 'RETURN_TO_MAP_OFF',
      reason: '설정(보급 후 속삭임 섬 안전 대기)에 따라 마을에서 대기합니다.'
    };
  }
  const cleanMapId = String(originMapId || '').trim();
  const targetMap = maps?.[cleanMapId] || null;
  if (!cleanMapId || !targetMap || isSafeZoneMap(targetMap)) {
    return {
      shouldReturn: false,
      code: 'INVALID_ORIGIN_MAP',
      reason: '복귀할 유효한 사냥터 기록이 없습니다.'
    };
  }
  if (targetMap.warZone) {
    return {
      shouldReturn: false,
      code: 'WAR_ZONE_EXCLUDED',
      reason: '결의의 성소(전쟁구역)는 자동 복귀 대상에서 제외되어 안전 대기합니다.'
    };
  }
  if (Number(sanctuaryShackleSec || 0) > 0) {
    return {
      shouldReturn: false,
      code: 'SANCTUARY_SHACKLED',
      reason: '성소 속박 해제 전에는 사냥터로 자동 복귀할 수 없습니다.'
    };
  }
  if (Math.floor(Number(totalPotionsAfter) || 0) < 5) {
    return {
      shouldReturn: false,
      code: 'INSUFFICIENT_POTIONS',
      reason: '보충 후에도 회복약이 5개 미만(크로니아 부족)이므로 안전을 위해 마을에서 대기합니다.'
    };
  }

  const now = Number(nowMs) || Date.now();
  if (lastAutoReturnAtMs > 0 && now - lastAutoReturnAtMs < AUTO_RESTOCK_CIRCUIT_BREAKER.minTripCooldownMs) {
    return {
      shouldReturn: false,
      code: 'COOLDOWN_ACTIVE',
      reason: '직전 자동 복귀 직후 재귀환이 감지되어 안전 대기로 전환합니다.'
    };
  }

  const recentCount = Array.isArray(recentReturnTimestamps)
    ? recentReturnTimestamps.filter(
        (ts) => Number.isFinite(Number(ts)) && now - Number(ts) <= AUTO_RESTOCK_CIRCUIT_BREAKER.windowMs
      ).length
    : 0;
  if (recentCount >= AUTO_RESTOCK_CIRCUIT_BREAKER.maxReturnsInWindow) {
    return {
      shouldReturn: false,
      code: 'CIRCUIT_BREAKER_TRIPPED',
      reason: `3분 내 연속 위기 귀환(${recentCount}회)이 감지되어 캐릭터 사망 방지를 위해 속삭임 섬 안전 대기로 전환합니다.`
    };
  }

  return {
    shouldReturn: true,
    code: 'OK',
    targetMapId: cleanMapId,
    targetMapName: targetMap.name || cleanMapId,
    reason: ''
  };
}
