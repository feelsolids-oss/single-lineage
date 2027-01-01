/* ==========================================================================
   equipLockAndReforge.js - 장비 잠금(🔒) 보호 & 감정 재연마(🔮 접두·5단계 티어 리롤) 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 / Supabase RPC 의존 0건 (브라우저 · Node · Vitest 공용)
   - 핵심 불변식:
     1) locked === true 장비는 상점 판매·일괄 판매·중복 전설 분해·강화·감정 재연마·
        1:1 거래·우편 첨부·결의단 공용 창고 입고에서 100% 보호 차단된다.
     2) 감정 재연마(리롤)는 등급별 뎅(일반 1,200 / 희귀 3,800 / 영웅 100,000 / 전설 500,000 뎅) +
        사냥 재료를 소모하여 기존 affixId를 제외한 새 접두(8종 중 1종)와 1~5단계 티어를 100% 확정 부여한다.
     3) 엔드 콘텐츠 뎅 소각 밸런스(Lv.60 순여유 자금 ~870만 뎅, 시간당 순수익 ~12.4~15.4만 뎅 기준):
        영웅 10만 뎅(약 39~48분 파밍), 전설 50만 뎅(약 3.2~4시간 파밍, Lv.60 소각률 54% -> ~74% 황금 구간 안착).
   ========================================================================== */

import {
  EQUIP_AFFIX_IDS,
  SLOT_AFFIX_WEIGHTS,
  DEFAULT_EQUIP_AFFIX_TIER,
  normalizeEquipAffixId,
  resolveItemAffixTier,
  getEquipAffix
} from './equipAffixes.js';
import { normalizeEquipSellRarity } from './equipAutoSell.js';
import { rollIdentifyAffixTier } from './equipIdentify.js';

export const HERO_REFORGE_CRONIA_COST = 100000;
export const LEGEND_REFORGE_CRONIA_COST = 500000;

export const REFORGE_COST_BY_RARITY = Object.freeze({
  common: Object.freeze({
    rarity: 'common',
    label: '일반',
    croniaCost: 1200,
    materials: Object.freeze([Object.freeze({ itemId: 'ash_iron_ore', qty: 2 })])
  }),
  rare: Object.freeze({
    rarity: 'rare',
    label: '희귀',
    croniaCost: 3800,
    materials: Object.freeze([
      Object.freeze({ itemId: 'arcane_parchment_scrap', qty: 2 }),
      Object.freeze({ itemId: 'ancient_bone_shard', qty: 2 })
    ])
  }),
  hero: Object.freeze({
    rarity: 'hero',
    label: '영웅',
    croniaCost: HERO_REFORGE_CRONIA_COST,
    materials: Object.freeze([
      Object.freeze({ itemId: 'star_iron', qty: 1 }),
      Object.freeze({ itemId: 'arcane_parchment_scrap', qty: 3 })
    ])
  }),
  legend: Object.freeze({
    rarity: 'legend',
    label: '전설',
    croniaCost: LEGEND_REFORGE_CRONIA_COST,
    materials: Object.freeze([
      Object.freeze({ itemId: 'star_iron', qty: 2 }),
      Object.freeze({ itemId: 'hellfire_ember', qty: 1 })
    ])
  })
});

export const DEFAULT_REFORGE_MATERIAL_NAMES = Object.freeze({
  ash_iron_ore: '잿빛 철광석',
  arcane_parchment_scrap: '비전 양피지 조각',
  ancient_bone_shard: '고대 해골 파편',
  star_iron: '별철',
  hellfire_ember: '업화의 불씨'
});

export function isEquipLocked(item) {
  return Boolean(item && typeof item === 'object' && (item.locked === true || item.is_locked === true));
}

export function getReforgeRecipeForItem(item, fallbackTpl = null) {
  const rarity = normalizeEquipSellRarity(item, fallbackTpl);
  return REFORGE_COST_BY_RARITY[rarity] || REFORGE_COST_BY_RARITY.common;
}

function resolveReforgeWeightProfile(slot) {
  const s = String(slot || '').trim().toLowerCase();
  if (s === 'weapon') return SLOT_AFFIX_WEIGHTS.weapon;
  if (s === 'ring' || s === 'ring1' || s === 'ring2' || s === 'necklace') {
    return SLOT_AFFIX_WEIGHTS.accessory;
  }
  return SLOT_AFFIX_WEIGHTS.armor;
}

function nextReforgeUnitFloat(rng = null) {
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
  const str = `${Date.now()}:reforge`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

/**
 * 부위별 가중치 프로필을 따르되 현재 감정 접두(currentAffixId)를 제외한 후보 중
 * 새로운 감정 접두 1종을 100% 확률로 추첨한다.
 */
export function rollReforgedEquipAffix({
  slot = 'armor',
  currentAffixId = null,
  rng = null
} = {}) {
  const prevAffix = normalizeEquipAffixId(currentAffixId);
  const candidates = prevAffix
    ? EQUIP_AFFIX_IDS.filter((id) => id !== prevAffix)
    : [...EQUIP_AFFIX_IDS];

  const weights = resolveReforgeWeightProfile(slot);
  let totalWeight = 0;
  for (const id of candidates) {
    totalWeight += Math.max(1, Number(weights[id] || 1));
  }

  let cursor = nextReforgeUnitFloat(rng) * totalWeight;
  for (const id of candidates) {
    cursor -= Math.max(1, Number(weights[id] || 1));
    if (cursor < 0) return id;
  }
  return candidates[candidates.length - 1] || EQUIP_AFFIX_IDS[0];
}

/**
 * 새로운 감정 접두(affixId)와 등급별 1~5단계(affixTier)를 동시에 추첨한다.
 */
export function rollReforgedEquipAffixWithTier({
  slot = 'armor',
  rarity = 'hero',
  currentAffixId = null,
  rng = null
} = {}) {
  const affixId = rollReforgedEquipAffix({ slot, currentAffixId, rng });
  const affixTier = rollIdentifyAffixTier(rarity, rng);
  return {
    affixId,
    affixTier,
    affix: getEquipAffix(affixId, affixTier),
    randomStats: { affix_tier: affixTier }
  };
}

/**
 * 장비 감정 재연마 가능 여부, 필요 뎅·재료 보유 현황, 차단 사유를 산출한다.
 */
export function evaluateEquipReforge({
  item = null,
  template = null,
  player = null,
  itemsById = null
} = {}) {
  if (!item || typeof item !== 'object') {
    return {
      canReforge: false,
      code: 'NO_TARGET',
      reason: '감정 재연마할 대상 장비를 선택하세요.',
      isLocked: false,
      rarity: 'common',
      label: '일반',
      croniaCost: 0,
      currentCur: 0,
      shortOfCronia: false,
      currentAffixId: null,
      currentAffixTier: null,
      currentAffix: null,
      materialChecks: []
    };
  }

  const recipe = getReforgeRecipeForItem(item, template);
  const currentCur = Math.max(0, Math.floor(Number(player?.cur ?? player?.gold ?? 0)));
  const consumables = player?.consumables && typeof player.consumables === 'object'
    ? player.consumables
    : {};
  const locked = isEquipLocked(item);
  const currentAffixId = normalizeEquipAffixId(item.affixId ?? item.affix_id);
  const currentAffixTier = currentAffixId
    ? resolveItemAffixTier(item, DEFAULT_EQUIP_AFFIX_TIER)
    : null;
  const currentAffix = currentAffixId ? getEquipAffix(currentAffixId, item) : null;

  const materialChecks = recipe.materials.map((mat) => {
    const ownedQty = Math.max(0, Math.floor(Number(consumables[mat.itemId] || 0)));
    const tplMeta = (itemsById && itemsById[mat.itemId]) || null;
    const itemName =
      tplMeta?.name || DEFAULT_REFORGE_MATERIAL_NAMES[mat.itemId] || mat.itemId;
    return {
      itemId: mat.itemId,
      name: itemName,
      requiredQty: mat.qty,
      ownedQty,
      sufficient: ownedQty >= mat.qty
    };
  });

  const shortOfCronia = currentCur < recipe.croniaCost;
  const missingMat = materialChecks.find((m) => !m.sufficient) || null;

  let code = 'OK';
  let reason = '';
  let canReforge = true;
  const unidentified = item.identified === false || item.is_identified === false;

  if (unidentified) {
    canReforge = false;
    code = 'UNIDENTIFIED_EQUIP';
    reason = '미감정 장비는 [감정 주문서]로 먼저 감정한 뒤에만 재연마할 수 있습니다.';
  } else if (locked) {
    canReforge = false;
    code = 'ITEM_LOCKED';
    reason = '잠금(🔒) 보호 중인 장비는 잠금을 해제한 뒤 감정 재연마할 수 있습니다.';
  } else if (missingMat) {
    canReforge = false;
    code = 'INSUFFICIENT_MATERIALS';
    reason = `재연마 재료 [${missingMat.name}]이(가) 부족합니다. (보유 ${missingMat.ownedQty} / 필요 ${missingMat.requiredQty}개)`;
  } else if (shortOfCronia) {
    canReforge = false;
    code = 'INSUFFICIENT_CRONIA';
    reason = `감정 재연마 비용 뎅이 부족합니다. (필요 ${recipe.croniaCost.toLocaleString()} / 보유 ${currentCur.toLocaleString()})`;
  }

  return {
    canReforge,
    code,
    reason,
    isLocked: locked,
    rarity: recipe.rarity,
    label: recipe.label,
    croniaCost: recipe.croniaCost,
    currentCur,
    shortOfCronia,
    currentAffixId,
    currentAffixTier,
    currentAffix,
    materialChecks
  };
}
