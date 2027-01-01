/* ==========================================================================
   gmConsole.js - [Phase C30] 테스트용 운영자(is_gm) 콘솔 및 경제·소셜·랭킹 격리 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 핵심 원칙:
     1) 서버 권위(characters.is_gm === true) 캐릭터만 운영자 기능 및 콘솔 활성화
     2) 운영자가 보유·획득·생성하는 모든 아이템은 bound: true(귀속)로 고정
     3) 일반 유저 경제(1:1 거래, 위탁 거래소 등록·구매, 우편 발송·수령), 결의단·공용 창고,
        파티 경험치/시너지, PvP 현상금, 오픈필드 몬스터 공유 연산에서 100% 물리 격리
   ========================================================================== */

import { isEquipmentTemplate, makeCollectionKey } from './equipCollection.js';

export const GM_ISOLATION_ERROR_CODE = 'GM_ISOLATION_FORBIDDEN';

export const GM_ISOLATION_MESSAGE =
  '🔒 [운영자 격리] 테스트용 운영자 캐릭터는 일반 유저 경제(거래·거래소·우편)·결의단·파티·PvP와 철저히 격리되어 있습니다.';

export const GM_DAMAGE_MULTIPLIERS = Object.freeze([1, 5, 20, 100]);

export const GM_WORLD_CLOCK_MODES = Object.freeze([
  Object.freeze({ id: 'auto', label: '실시간(자동)' }),
  Object.freeze({ id: 'day', label: '☀ 낮 고정' }),
  Object.freeze({ id: 'dusk', label: '🌇 황혼 고정' }),
  Object.freeze({ id: 'night', label: '🌙 밤(언데드 폭주)' })
]);

export const GM_CURRENCY_PRESETS = Object.freeze([
  Object.freeze({ label: '+10만 뎅', mode: 'add', amount: 100000 }),
  Object.freeze({ label: '+100만 뎅', mode: 'add', amount: 1000000 }),
  Object.freeze({ label: '+1,000만 뎅', mode: 'add', amount: 10000000 }),
  Object.freeze({ label: '+5,000만 뎅', mode: 'add', amount: 50000000 }),
  Object.freeze({ label: '0 뎅 초기화', mode: 'set', amount: 0 })
]);

export const GM_ALIGNMENT_PRESETS = Object.freeze([
  Object.freeze({ score: 0, label: '심연의 혼돈 (0)' }),
  Object.freeze({ score: 200, label: '혼돈 (200)' }),
  Object.freeze({ score: 500, label: '중립 (500)' }),
  Object.freeze({ score: 780, label: '질서 (780)' }),
  Object.freeze({ score: 950, label: '고결한 질서 (950)' })
]);

export const GM_SLOT_FILTER_OPTIONS = Object.freeze([
  Object.freeze({ id: 'all', label: '전체 분류' }),
  Object.freeze({ id: 'weapon', label: '무기' }),
  Object.freeze({ id: 'armor_all', label: '방어구·보조' }),
  Object.freeze({ id: 'accessory', label: '장신구(반지·목걸이)' }),
  Object.freeze({ id: 'consumable', label: '소모품·주문서' }),
  Object.freeze({ id: 'material', label: '제작·강화 재료' })
]);

export const GM_RARITY_FILTER_OPTIONS = Object.freeze([
  Object.freeze({ id: 'all', label: '전체 등급' }),
  Object.freeze({ id: 'legend', label: '전설' }),
  Object.freeze({ id: 'unique', label: '영웅' }),
  Object.freeze({ id: 'rare', label: '희귀' }),
  Object.freeze({ id: 'common', label: '일반' })
]);

const RARITY_ORDER = Object.freeze({
  legendary: 4,
  legend: 4,
  hero: 3,
  unique: 3,
  rare: 2,
  uncommon: 1,
  common: 1
});

export function isGmCharacter(entity) {
  if (!entity || typeof entity !== 'object') return false;
  return entity.isGm === true || entity.is_gm === true;
}

export function createDefaultGmRuntimeState() {
  return {
    godMode: false,
    damageMultiplier: 1,
    worldClockMode: 'auto'
  };
}

export function normalizeGmDamageMultiplier(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 1) return 1;
  return Math.max(1, Math.min(500, Math.round(num)));
}

export function normalizeGmWorldClockMode(raw) {
  const clean = String(raw || 'auto').trim().toLowerCase();
  if (clean === 'day' || clean === 'dusk' || clean === 'night') return clean;
  return 'auto';
}

export function checkGmEconomyActionAllowed(player, featureLabel = '') {
  if (!isGmCharacter(player)) {
    return { allowed: true, code: null, error: null };
  }
  const prefix = featureLabel ? `[${featureLabel} 차단] ` : '';
  return {
    allowed: false,
    code: GM_ISOLATION_ERROR_CODE,
    error: `${prefix}${GM_ISOLATION_MESSAGE}`
  };
}

export function isHeroPlusRarity(item) {
  const r = String(item?.rarity || item?.grade || 'common').trim().toLowerCase();
  return r === 'unique' || r === 'hero' || r === 'legend' || r === 'legendary';
}

export function normalizeItemRarityGroup(item) {
  const r = String(item?.rarity || item?.grade || 'common').trim().toLowerCase();
  if (r === 'legend' || r === 'legendary') return 'legend';
  if (r === 'unique' || r === 'hero') return 'unique';
  if (r === 'rare') return 'rare';
  return 'common';
}

export function filterGmItemCatalog(itemsInput, filters = {}) {
  const list = Array.isArray(itemsInput)
    ? itemsInput
    : itemsInput && typeof itemsInput === 'object'
      ? Object.values(itemsInput)
      : [];

  const q = String(filters.query || '').trim().toLowerCase();
  const slotFilter = String(filters.slotFilter || 'all').trim().toLowerCase();
  const rarityFilter = String(filters.rarityFilter || 'all').trim().toLowerCase();

  const matched = [];
  for (const item of list) {
    if (!item || !item.id || item.id === 'holy_water') continue;
    const slot = String(item.slot || '').trim().toLowerCase();
    const rarityGroup = normalizeItemRarityGroup(item);

    if (slotFilter !== 'all') {
      if (slotFilter === 'armor_all') {
        if (!['sub', 'helm', 'armor', 'cloak', 'gloves', 'boots'].includes(slot)) continue;
      } else if (slotFilter === 'accessory') {
        if (!['ring', 'ring1', 'ring2', 'necklace'].includes(slot)) continue;
      } else if (slot !== slotFilter) {
        continue;
      }
    }

    if (rarityFilter !== 'all' && rarityGroup !== rarityFilter) {
      continue;
    }

    if (q) {
      const hay = `${item.name || ''} ${item.id} ${slot}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    matched.push(item);
  }

  matched.sort((a, b) => {
    const ra = RARITY_ORDER[String(a.rarity || a.grade || 'common').toLowerCase()] || 0;
    const rb = RARITY_ORDER[String(b.rarity || b.grade || 'common').toLowerCase()] || 0;
    if (rb !== ra) return rb - ra;
    const eqA = isEquipmentTemplate(a) ? 1 : 0;
    const eqB = isEquipmentTemplate(b) ? 1 : 0;
    if (eqB !== eqA) return eqB - eqA;
    return String(a.name || a.id).localeCompare(String(b.name || b.id), 'ko');
  });

  return matched;
}

export function buildAllCollectionSealsList(itemsById) {
  if (!itemsById || typeof itemsById !== 'object') return [];
  const seals = [];
  for (const item of Object.values(itemsById)) {
    if (!isEquipmentTemplate(item)) continue;
    const baseKey = makeCollectionKey(item.id, 'base');
    const masterKey = makeCollectionKey(item.id, 'master');
    if (baseKey) seals.push(baseKey);
    if (masterKey) seals.push(masterKey);
  }
  return seals.sort();
}
