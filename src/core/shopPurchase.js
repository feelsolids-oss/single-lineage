/* ==========================================================================
   shopPurchase.js - [P-Shop] Phase 2 상점 대량 구매 · 터치 숫자 키패드 순수 도메인 모듈
   - DOM / 브라우저 전역 의존 0건 (Vitest 단위 테스트 · UI 컨트롤러 공용)
   - 중첩 가능 소모품 1~999개 일괄 구매 / 비중첩 장비 1회 1개 고정
   - MAX 결정론적 산출: min(999, floor(보유 크로니아 / 단가), 인벤토리 잔여 수용량)
   - 키패드 리듀서(첫 숫자 입력 치환 · ⌫ · C->1 · +10/+50/+100 · MAX · 클램프)
   - 모달 활성 중 인게임 전투/물약/스킬 단축키 전파 차단 가드
   ========================================================================== */

import {
  ALIGNMENT_DEFAULT,
  clampAlignment,
  getAlignmentSpec,
  resolveShopPriceModifier,
  calcShopEffectiveUnitPrice
} from './alignment.js';
import { EQUIPMENT_SLOT_ORDER } from './equipmentSlots.js';

export const SHOP_MAX_BULK_QTY = 999;
export const SHOP_CONSUMABLE_MAX_STACK = 9999;
export const SHOP_CONSUMABLE_SLOTS = 50; // bag_slot 0..49
export const SHOP_EQUIP_BAG_SLOTS = 150; // bag_slot 50..199 (초과 줍기 버퍼 200..999, 창고 1000..1099)
export const EQUIP_BAG_OVERFLOW_MAX_SLOTS = 950; // bag_slot 50..999 영속화 안전 상한
export const PERSONAL_WAREHOUSE_SLOT_BASE = 1000; // bag_slot 1000..1099 개인 창고
export const PERSONAL_WAREHOUSE_MAX_SLOTS = 100;
export const SHOP_TOTAL_ITEM_ROWS_MAX = 1150;

export const SHOP_QUICK_DELTAS = Object.freeze([10, 50, 100]);

/**
 * 도라의 잡화 상점 서버 권위 카탈로그 32종(소모품 14종 + 장비 18종) 기본 단가표 (data/items.json & api_shop_buy 1:1 동기화)
 * - 중복 주문서 3종(teleport_scroll, return_scroll, poly_scroll)은 각각 random_leap_scroll, whisper_return_scroll, form_imprint_scroll로 단일 통합
 * - 축복의 강화 서(blessed_scroll)는 상점 판매에서 제외하고 보스·상위 사냥터 드랍 및 성소/증명의 탑 보상으로 획득
 * - 정화의 성수(holy_water) 제거 (드랍 장비 '정화의' 감정 옵션으로 역할 일원화)
 * - 감정 주문서(identify_scroll, 100 뎅) 상점 전용 판매 추가 (영웅 이상 미감정 드롭 장비 감정용)
 */
export const CANONICAL_SHOP_CATALOG_PRICES = Object.freeze({
  // 중첩 가능 소모품 (14종: 통합 이동·전투·동행·감정 9종 + Phase C10 가속·전술 형상 5종)
  red_potion: 45,
  conc_potion: 140,
  whisper_return_scroll: 150,
  random_leap_scroll: 115,
  identify_scroll: 100,
  weapon_scroll: 2600,
  armor_scroll: 2000,
  haste_potion: 320,
  soul_bond_stone: 320,
  swift_elixir: 180,
  valor_draught: 340,
  gale_essence: 340,
  arcane_focus_tonic: 340,
  form_imprint_scroll: 420,
  // 비중첩 장비 (18종: 신규 장갑·부츠·반지·목걸이는 드랍 전용)
  wp_knight_1: 650,
  wp_elf_1: 650,
  wp_wiz_1: 650,
  wp_dark_1: 650,
  wp_knight_2: 5000,
  wp_elf_2: 5000,
  wp_wiz_2: 5000,
  wp_dark_2: 5000,
  ar_helm_1: 420,
  helm_warden: 3600,
  ar_chain_1: 700,
  ar_tunic_1: 700,
  ar_robe_1: 700,
  ar_leather_1: 700,
  armor_warden: 4600,
  ar_shield_1: 500,
  ar_cloak_1: 500,
  cloak_ward: 3400
});

export function resolveShopCatalogBasePrice(itemOrId) {
  if (typeof itemOrId === 'string') {
    const clean = itemOrId.trim();
    return Object.prototype.hasOwnProperty.call(CANONICAL_SHOP_CATALOG_PRICES, clean)
      ? CANONICAL_SHOP_CATALOG_PRICES[clean]
      : 0;
  }
  if (itemOrId && typeof itemOrId === 'object') {
    if (Number.isFinite(Number(itemOrId.price)) && Number(itemOrId.price) >= 0) {
      return Math.floor(Number(itemOrId.price));
    }
    const id = String(itemOrId.id || itemOrId.templateId || '').trim();
    return id && Object.prototype.hasOwnProperty.call(CANONICAL_SHOP_CATALOG_PRICES, id)
      ? CANONICAL_SHOP_CATALOG_PRICES[id]
      : 0;
  }
  return 0;
}

export function resolveShopCatalogUnitPrice(
  itemOrId,
  { alignmentScore = ALIGNMENT_DEFAULT, isSanctuaryHolder = false } = {}
) {
  const basePrice = resolveShopCatalogBasePrice(itemOrId);
  if (basePrice <= 0) return 0;
  return calcShopEffectiveUnitPrice(basePrice, alignmentScore, {
    isSanctuaryHolder: Boolean(isSanctuaryHolder)
  });
}

function toNonNegInt(val, fallback = 0) {
  const n = Math.floor(Number(val));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function countTotalInventoryRows(player) {
  if (!player || typeof player !== 'object') return 0;
  let total = 0;
  for (const slot of EQUIPMENT_SLOT_ORDER) {
    if (player.equipment?.[slot]) total += 1;
  }
  for (const count of Object.values(player.consumables || {})) {
    if (toNonNegInt(count) > 0) total += 1;
  }
  if (Array.isArray(player.bagEquips)) {
    total += player.bagEquips.length;
  }
  if (Array.isArray(player.warehouse?.equips)) {
    total += player.warehouse.equips.length;
  }
  return total;
}

/**
 * 아이템의 중첩 가능 여부를 판별한다.
 * - 명시적 stackable boolean 우선
 * - 없으면 shopCategory === 'consumables' 또는 slot === 'consumable' / 'material'로 판별
 */
export function isShopItemStackable(item) {
  if (!item || typeof item !== 'object') return false;
  if (typeof item.stackable === 'boolean') return item.stackable;
  if (item.shopCategory === 'equipment') return false;
  if (item.shopCategory === 'consumables') return true;
  return item.slot === 'consumable' || item.slot === 'material';
}

/**
 * 현재 플레이어 인벤토리 기준으로 해당 아이템을 추가로 수용할 수 있는 최대 수량을 계산한다.
 */
export function computeShopInventoryCapacity({
  item,
  player,
  maxStack = SHOP_CONSUMABLE_MAX_STACK,
  consumableSlotCap = SHOP_CONSUMABLE_SLOTS,
  equipSlotCap = SHOP_EQUIP_BAG_SLOTS,
  totalRowCap = SHOP_TOTAL_ITEM_ROWS_MAX
} = {}) {
  if (!item || typeof item !== 'object') {
    return { capacity: 0, currentOwned: 0, freeSlots: 0, reasonCode: 'INVALID_ITEM' };
  }

  const stackable = isShopItemStackable(item);
  const itemId = String(item.id || item.templateId || '').trim();
  const totalRows = countTotalInventoryRows(player);
  const hasGlobalRowRoom = totalRows < Math.max(1, toNonNegInt(totalRowCap, SHOP_TOTAL_ITEM_ROWS_MAX));
  const resolvedEquipCap = Math.max(1, toNonNegInt(equipSlotCap, SHOP_EQUIP_BAG_SLOTS));
  const usedEquipSlots = Array.isArray(player?.bagEquips) ? player.bagEquips.length : 0;

  // 가방이 150칸에 도달했거나 초과 줍기로 150칸을 넘은 상태에서는 비우기 전까지 새 아이템(소모품·장비 모두) 구매 차단
  if (usedEquipSlots >= resolvedEquipCap) {
    const currentOwned =
      stackable && player?.consumables && typeof player.consumables === 'object'
        ? toNonNegInt(player.consumables[itemId], 0)
        : 0;
    const resolvedMaxStack = stackable
      ? Math.max(1, toNonNegInt(item.maxStack ?? maxStack, SHOP_CONSUMABLE_MAX_STACK))
      : 1;
    return {
      capacity: 0,
      currentOwned,
      freeSlots: 0,
      maxStack: resolvedMaxStack,
      usedEquipSlots,
      equipSlotCap: resolvedEquipCap,
      bagPurchaseLocked: true,
      reasonCode: 'INVENTORY_FULL'
    };
  }

  if (stackable) {
    const resolvedMaxStack = Math.max(
      1,
      toNonNegInt(item.maxStack ?? maxStack, SHOP_CONSUMABLE_MAX_STACK)
    );
    const consumablesMap = player?.consumables && typeof player.consumables === 'object'
      ? player.consumables
      : {};
    const currentOwned = toNonNegInt(consumablesMap[itemId], 0);
    const usedConsSlots = Object.values(consumablesMap).filter((v) => toNonNegInt(v) > 0).length;
    const freeConsSlots = Math.max(
      0,
      Math.max(1, toNonNegInt(consumableSlotCap, SHOP_CONSUMABLE_SLOTS)) - usedConsSlots
    );

    if (currentOwned > 0) {
      const remaining = Math.max(0, resolvedMaxStack - currentOwned);
      return {
        capacity: remaining,
        currentOwned,
        freeSlots: freeConsSlots,
        maxStack: resolvedMaxStack,
        reasonCode: remaining > 0 ? null : 'STACK_LIMIT_EXCEEDED'
      };
    }

    if (!hasGlobalRowRoom || freeConsSlots <= 0) {
      return {
        capacity: 0,
        currentOwned: 0,
        freeSlots: freeConsSlots,
        maxStack: resolvedMaxStack,
        reasonCode: 'INVENTORY_FULL'
      };
    }

    return {
      capacity: resolvedMaxStack,
      currentOwned: 0,
      freeSlots: freeConsSlots,
      maxStack: resolvedMaxStack,
      reasonCode: null
    };
  }

  // 비중첩 장비: 1회 구매 상한 1개, bag_slot 50..199 잔여 슬롯 필요
  const freeEquipSlots = Math.max(0, resolvedEquipCap - usedEquipSlots);
  const canFitOne = hasGlobalRowRoom && freeEquipSlots > 0;
  return {
    capacity: canFitOne ? 1 : 0,
    currentOwned: 0,
    freeSlots: freeEquipSlots,
    maxStack: 1,
    usedEquipSlots,
    equipSlotCap: resolvedEquipCap,
    bagPurchaseLocked: !canFitOne,
    reasonCode: canFitOne ? null : 'INVENTORY_FULL'
  };
}

/**
 * 결정론적 구매 가능 상한 산출:
 *   maxAffordableQty = min(hardCap, floor(currentGold / unitPrice), maxByInventory)
 *   - 중첩 소모품: hardCap = 999
 *   - 비중첩 장비: hardCap = 1
 */
export function computeShopPurchaseBounds({
  item,
  player,
  alignmentScore = undefined,
  isSanctuaryHolder = undefined,
  maxBulkQty = SHOP_MAX_BULK_QTY,
  maxStack = SHOP_CONSUMABLE_MAX_STACK,
  consumableSlotCap = SHOP_CONSUMABLE_SLOTS,
  equipSlotCap = SHOP_EQUIP_BAG_SLOTS,
  totalRowCap = SHOP_TOTAL_ITEM_ROWS_MAX
} = {}) {
  const stackable = isShopItemStackable(item);
  const baseUnitPrice = resolveShopCatalogBasePrice(item);
  const resolvedAlignScore = clampAlignment(
    alignmentScore !== undefined ? alignmentScore : (player?.alignment ?? ALIGNMENT_DEFAULT)
  );
  const holderActive =
    isSanctuaryHolder !== undefined
      ? Boolean(isSanctuaryHolder)
      : Boolean(player?.isSanctuaryHolder);
  const alignSpec = getAlignmentSpec(resolvedAlignScore);
  const priceMod = resolveShopPriceModifier(resolvedAlignScore, {
    isSanctuaryHolder: holderActive
  });
  const unitPrice = calcShopEffectiveUnitPrice(baseUnitPrice, resolvedAlignScore, {
    isSanctuaryHolder: holderActive
  });
  const currentGold = toNonNegInt(player?.cur ?? player?.gold ?? 0, 0);
  const hardCap = stackable
    ? Math.max(1, toNonNegInt(maxBulkQty, SHOP_MAX_BULK_QTY))
    : 1;
  const maxByGold = unitPrice > 0 ? Math.floor(currentGold / unitPrice) : 0;
  const inv = computeShopInventoryCapacity({
    item,
    player,
    maxStack,
    consumableSlotCap,
    equipSlotCap,
    totalRowCap
  });
  const maxByInventory = Math.max(0, inv.capacity);
  const maxAffordableQty = unitPrice > 0
    ? Math.max(0, Math.min(hardCap, maxByGold, maxByInventory))
    : 0;

  let disabledCode = null;
  let disabledReason = null;
  if (unitPrice <= 0) {
    disabledCode = 'INVALID_ITEM';
    disabledReason = '구매할 수 없는 상품입니다.';
  } else if (maxByInventory <= 0) {
    disabledCode = inv.reasonCode || 'INVENTORY_FULL';
    if (disabledCode === 'STACK_LIMIT_EXCEEDED') {
      disabledReason = `최대 보유 한도(${inv.maxStack.toLocaleString()}개)에 도달했습니다.`;
    } else if (inv.bagPurchaseLocked) {
      disabledReason =
        inv.usedEquipSlots > inv.equipSlotCap
          ? `가방 용량 초과(${inv.usedEquipSlots}/${inv.equipSlotCap}칸) — 가방을 비우기 전까지 새 아이템을 구매할 수 없습니다.`
          : `가방(${inv.equipSlotCap}칸)이 가득 찼습니다 — 가방을 비우기 전까지 새 아이템을 구매할 수 없습니다.`;
    } else {
      disabledReason = '가방 빈 슬롯이 부족합니다.';
    }
  } else if (maxByGold <= 0) {
    disabledCode = 'INSUFFICIENT_CUR';
    disabledReason = `뎅 부족 (최소 ${unitPrice.toLocaleString()} 필요)`;
  }

  return {
    isStackable: stackable,
    baseUnitPrice,
    unitPrice,
    alignmentScore: resolvedAlignScore,
    alignmentGrade: alignSpec.id,
    alignmentLabel: alignSpec.label,
    isSanctuaryHolder: holderActive,
    priceBps: priceMod.priceBps,
    priceMult: priceMod.priceMult,
    surchargeBps: priceMod.surchargeBps,
    surchargeMult: priceMod.surchargeMult,
    surchargePct: priceMod.surchargePct,
    isSurcharged: priceMod.isSurcharged,
    discountBps: priceMod.discountBps,
    discountMult: priceMod.discountMult,
    discountPct: priceMod.discountPct,
    isDiscounted: priceMod.isDiscounted,
    currentGold,
    hardCap,
    maxByGold,
    maxByInventory,
    maxAffordableQty,
    currentOwned: inv.currentOwned,
    freeSlots: inv.freeSlots,
    canBuy: maxAffordableQty >= 1,
    disabledCode,
    disabledReason
  };
}

/**
 * 인게임 터치 숫자 키패드 초기 상태 생성
 * - isFresh=true 상태에서 첫 숫자키(1~9) 입력 시 기본값 1을 즉시 해당 숫자로 치환한다.
 */
export function createShopKeypadState(bounds, { initialQty = 1 } = {}) {
  const maxQty = Math.max(0, toNonNegInt(bounds?.maxAffordableQty, 0));
  const stackable = Boolean(bounds?.isStackable);
  if (maxQty <= 0) {
    return {
      qty: 0,
      isFresh: true,
      clamped: false
    };
  }
  const desired = stackable ? Math.max(1, toNonNegInt(initialQty, 1)) : 1;
  const clampedQty = Math.min(maxQty, desired);
  return {
    qty: clampedQty,
    isFresh: true,
    clamped: clampedQty !== desired
  };
}

/**
 * 터치 숫자 키패드 순수 상태 리듀서
 * 지원 액션:
 * - { type: 'DIGIT', digit: 0..9 } : 첫 입력 치환(isFresh=true) / 이어붙이기 / maxAffordableQty 실시간 클램프
 * - { type: 'BACKSPACE' }          : 한 자리 지우기 (0이 되면 기본값 1로 복귀, isFresh=true)
 * - { type: 'CLEAR' }              : 초기화 (기본값 1, isFresh=true; 구매 불가 시 0)
 * - { type: 'ADD', delta }         : 빠른 증감 (+10, +50, +100 등) + 실시간 클램프
 * - { type: 'MAX' }                : 최대 구매 가능 수량 즉시 반영
 * - { type: 'SYNC_BOUNDS' }        : 구매 직후 보유 골드/슬롯 변동에 맞춰 수량 재클램프
 */
export function reduceShopKeypadState(state, action, bounds) {
  const maxQty = Math.max(0, toNonNegInt(bounds?.maxAffordableQty, 0));
  const stackable = Boolean(bounds?.isStackable);
  const prev = state && typeof state === 'object'
    ? state
    : createShopKeypadState(bounds);

  if (!action || typeof action !== 'object') {
    return prev;
  }

  if (maxQty <= 0) {
    return {
      qty: 0,
      isFresh: true,
      clamped: action.type !== 'CLEAR' && action.type !== 'SYNC_BOUNDS'
    };
  }

  // 비중첩 장비는 항상 수량 1 고정
  if (!stackable) {
    return {
      qty: 1,
      isFresh: true,
      clamped: action.type === 'ADD' || (action.type === 'DIGIT' && Number(action.digit) > 1)
    };
  }

  switch (action.type) {
    case 'DIGIT': {
      const digit = Math.floor(Number(action.digit));
      if (!Number.isInteger(digit) || digit < 0 || digit > 9) {
        return prev;
      }
      if (prev.isFresh) {
        if (digit === 0) {
          return {
            qty: 1,
            isFresh: true,
            clamped: false
          };
        }
        const nextQty = Math.min(maxQty, digit);
        return {
          qty: nextQty,
          isFresh: false,
          clamped: nextQty !== digit
        };
      }
      const raw = prev.qty * 10 + digit;
      const nextQty = Math.min(maxQty, Math.max(1, raw));
      return {
        qty: nextQty,
        isFresh: false,
        clamped: nextQty !== raw
      };
    }

    case 'BACKSPACE': {
      if (prev.isFresh || prev.qty < 10) {
        return {
          qty: 1,
          isFresh: true,
          clamped: false
        };
      }
      const truncated = Math.floor(prev.qty / 10);
      if (truncated < 1) {
        return {
          qty: 1,
          isFresh: true,
          clamped: false
        };
      }
      const nextQty = Math.min(maxQty, truncated);
      return {
        qty: nextQty,
        isFresh: false,
        clamped: false
      };
    }

    case 'CLEAR': {
      return {
        qty: 1,
        isFresh: true,
        clamped: false
      };
    }

    case 'ADD': {
      const delta = Math.floor(Number(action.delta));
      if (!Number.isFinite(delta) || delta === 0) {
        return prev;
      }
      const base = prev.qty >= 1 ? prev.qty : 1;
      const raw = base + delta;
      const nextQty = Math.max(1, Math.min(maxQty, raw));
      return {
        qty: nextQty,
        isFresh: false,
        clamped: nextQty !== raw
      };
    }

    case 'MAX': {
      return {
        qty: maxQty,
        isFresh: false,
        clamped: false
      };
    }

    case 'SYNC_BOUNDS': {
      const base = prev.qty >= 1 ? prev.qty : 1;
      const nextQty = Math.max(1, Math.min(maxQty, base));
      return {
        qty: nextQty,
        isFresh: prev.isFresh,
        clamped: nextQty !== base
      };
    }

    default:
      return prev;
  }
}

/**
 * 실시간 총 구매 가격 · 구매 후 예상 잔여 크로니아 · 구매 버튼 활성 여부 계산
 */
export function computeShopPurchaseSummary(keypadState, bounds) {
  const maxQty = Math.max(0, toNonNegInt(bounds?.maxAffordableQty, 0));
  const unitPrice = Math.max(0, toNonNegInt(bounds?.unitPrice, 0));
  const baseUnitPrice = Math.max(0, toNonNegInt(bounds?.baseUnitPrice ?? unitPrice, 0));
  const currentGold = Math.max(0, toNonNegInt(bounds?.currentGold, 0));
  const isSurcharged = Boolean(bounds?.isSurcharged);
  const surchargePct = Math.max(0, toNonNegInt(bounds?.surchargePct, 0));
  const surchargeMult = Number(bounds?.surchargeMult || 1);
  const isDiscounted = Boolean(bounds?.isDiscounted);
  const discountPct = Math.max(0, toNonNegInt(bounds?.discountPct, 0));
  const discountMult = Number(bounds?.discountMult || 1);

  if (maxQty <= 0 || !bounds?.canBuy) {
    return {
      qty: 0,
      baseUnitPrice,
      unitPrice,
      baseTotalCost: 0,
      surchargeAmount: 0,
      discountAmount: 0,
      totalCost: 0,
      isSurcharged,
      surchargePct,
      surchargeMult,
      isDiscounted,
      discountPct,
      discountMult,
      currentGold,
      remainingGold: currentGold,
      canBuy: false,
      disabledCode: bounds?.disabledCode || 'UNAVAILABLE',
      disabledReason: bounds?.disabledReason || '구매할 수 없습니다.'
    };
  }

  const rawQty = toNonNegInt(keypadState?.qty, 1);
  const qty = Math.max(1, Math.min(maxQty, rawQty || 1));
  const baseTotalCost = qty * baseUnitPrice;
  const totalCost = qty * unitPrice;
  const surchargeAmount = Math.max(0, totalCost - baseTotalCost);
  const discountAmount = Math.max(0, baseTotalCost - totalCost);
  const remainingGold = Math.max(0, currentGold - totalCost);
  const canBuy = qty >= 1 && totalCost <= currentGold;

  return {
    qty,
    baseUnitPrice,
    unitPrice,
    baseTotalCost,
    surchargeAmount,
    discountAmount,
    totalCost,
    isSurcharged,
    surchargePct,
    surchargeMult,
    isDiscounted,
    discountPct,
    discountMult,
    currentGold,
    remainingGold,
    canBuy,
    disabledCode: canBuy ? null : 'INSUFFICIENT_CUR',
    disabledReason: canBuy ? null : `뎅 부족 (${totalCost.toLocaleString()} 필요)`
  };
}

/**
 * PC 물리 키보드 입력을 상점 키패드 액션으로 변환한다.
 * - 숫자 0~9, Backspace, Delete/C(초기화), Enter(구매 확정), Escape(닫기)
 */
export function mapShopKeyboardEventToAction(key) {
  const k = String(key ?? '');
  if (k.length === 1 && k >= '0' && k <= '9') {
    return { type: 'DIGIT', digit: Number(k) };
  }
  if (k === 'Backspace') {
    return { type: 'BACKSPACE' };
  }
  if (k === 'Delete' || k === 'c' || k === 'C') {
    return { type: 'CLEAR' };
  }
  if (k === 'Enter') {
    return { type: 'CONFIRM' };
  }
  if (k === 'Escape') {
    return { type: 'CLOSE' };
  }
  return null;
}

/**
 * 모달/입력창/절전 모드 활성 중 인게임 전투·스킬·물약 단축키 전파 차단 가드
 */
export function shouldBlockInGameHotkey({
  modalOpen = false,
  activeModalType = null,
  skillBookOpen = false,
  activeTag = '',
  powerSaveActive = false
} = {}) {
  if (powerSaveActive) return true;
  if (modalOpen) return true;
  if (skillBookOpen) return true;
  if (typeof activeModalType === 'string' && activeModalType.trim().length > 0) return true;
  const tag = String(activeTag || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return false;
}

/**
 * 상점 모달의 2단 분할 여부 판별 (landscape 및 square에서 2단 가로 분할 적용, portrait는 세로 스택)
 */
export function resolveShopModalSplit(layoutState, { minSplitWidthPx = 560 } = {}) {
  if (!layoutState || typeof layoutState !== 'object') return false;
  const mode = String(layoutState.mode || '').toLowerCase();
  const width = Number(layoutState.width) || 0;
  if (layoutState.isSplitModal === true) return true;
  if (mode === 'square' && width >= minSplitWidthPx) return true;
  if (mode === 'landscape' && width >= minSplitWidthPx) return true;
  return false;
}
