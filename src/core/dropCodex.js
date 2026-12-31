/* ==========================================================================
   dropCodex.js - 인게임 드랍처 도감 · 부위별 파밍 검색 · 사냥터 바로가기 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - data/*.json 단일 진실 공급원에서 몬스터 드랍 장비·핵심 재료/각인서/계약석 카탈로그를
     결정론적으로 구축하고 부위·등급·검색어 필터링 및 사냥터 즉시 이동 가능 여부를 판정
   ========================================================================== */

import { resolveItemSources } from './itemSources.js';
import { getEquipmentSlotLabel, isRingSlot } from './equipmentSlots.js';

export const CODEX_SLOT_FILTERS = Object.freeze([
  Object.freeze({ id: 'all', label: '전체' }),
  Object.freeze({ id: 'weapon', label: '무기' }),
  Object.freeze({ id: 'helm', label: '투구' }),
  Object.freeze({ id: 'armor', label: '갑옷' }),
  Object.freeze({ id: 'sub', label: '보조' }),
  Object.freeze({ id: 'cloak', label: '망토' }),
  Object.freeze({ id: 'gloves', label: '장갑' }),
  Object.freeze({ id: 'boots', label: '부츠' }),
  Object.freeze({ id: 'ring', label: '반지' }),
  Object.freeze({ id: 'necklace', label: '목걸이' }),
  Object.freeze({ id: 'special', label: '재료·비전서' })
]);

export const CODEX_RARITY_FILTERS = Object.freeze([
  Object.freeze({ id: 'all', label: '전체 등급' }),
  Object.freeze({ id: 'legend', label: '전설' }),
  Object.freeze({ id: 'unique', label: '영웅' }),
  Object.freeze({ id: 'rare', label: '희귀' }),
  Object.freeze({ id: 'common', label: '일반' })
]);

const RARITY_RANK = Object.freeze({
  legend: 4,
  legendary: 4,
  unique: 3,
  rare: 2,
  common: 1
});

const SLOT_SORT_RANK = Object.freeze({
  weapon: 1,
  helm: 2,
  armor: 3,
  sub: 4,
  cloak: 5,
  gloves: 6,
  boots: 7,
  ring: 8,
  necklace: 9,
  special: 10
});

export function normalizeCodexSlotGroup(rawSlot) {
  const s = String(rawSlot || '').trim().toLowerCase();
  if (isRingSlot(s)) return 'ring';
  if (
    s === 'weapon' ||
    s === 'helm' ||
    s === 'armor' ||
    s === 'sub' ||
    s === 'cloak' ||
    s === 'gloves' ||
    s === 'boots' ||
    s === 'necklace'
  ) {
    return s;
  }
  return 'special';
}

export function normalizeCodexRarity(item) {
  const r = String(item?.rarity || item?.grade || 'common').trim().toLowerCase();
  if (r === 'legendary' || r === 'legend') return 'legend';
  if (r === 'unique') return 'unique';
  if (r === 'rare') return 'rare';
  return 'common';
}

export function formatDropChancePct(chance) {
  const v = Math.max(0, Number(chance) || 0) * 100;
  if (v >= 10) return `${Math.round(v)}%`;
  if (v >= 1) return `${Number(v.toFixed(1))}%`;
  return `${Number(v.toFixed(2))}%`;
}

/**
 * 전체 아이템·몬스터·드롭 테이블·맵 정의로부터 인게임 드랍 도감 카탈로그를 생성한다.
 * - 몬스터 드롭이 존재하는 모든 장비 + 주요 비소모성 특수 드롭(제작 재료·비전 각인서·동행 계약석·도약/축복 서)을 수록
 */
export function buildDropCodexCatalog({
  items = {},
  monsters = {},
  dropTables = {},
  maps = {},
  shopCatalog = null,
  craftRecipes = []
} = {}) {
  const entries = [];

  for (const item of Object.values(items || {})) {
    if (!item || !item.id) continue;
    const isEquip = item.stackable === false;
    const isSpecialCollectible =
      item.slot === 'material' ||
      item.kind === 'material' ||
      item.kind === 'skill_tome' ||
      item.kind === 'companion_contract' ||
      item.kind === 'scroll_leap_enchant' ||
      item.id === 'blessed_scroll' ||
      item.id === 'bound_abyss_crystal';

    if (!isEquip && !isSpecialCollectible) continue;

    const sources = resolveItemSources(item.id, {
      monsters,
      dropTables,
      maps,
      items,
      shopCatalog,
      craftRecipes
    });

    // 드랍 도감은 몬스터 드롭 획득처가 1곳 이상인 아이템을 핵심 대상으로 수록
    if (!Array.isArray(sources.drops) || sources.drops.length === 0) continue;

    const slotGroup = isEquip ? normalizeCodexSlotGroup(item.equipSlot || item.slot) : 'special';
    const rarity = normalizeCodexRarity(item);
    const isDropOnly = !sources.shop && sources.crafts.length === 0;

    // 출현 사냥터 중복 제거 목록 (권장 이동 대상)
    const seenMapIds = new Set();
    const huntingMaps = [];
    const enrichedDrops = sources.drops.map((d) => {
      const richMaps = (d.maps || []).map((mRef) => {
        const fullMap = maps[mRef.id] || {};
        const mapObj = {
          id: mRef.id,
          name: fullMap.name || mRef.name || mRef.id,
          recommendedLevel: fullMap.recommendedLevel || `Lv.${d.level}~`,
          isSafeZone: Boolean(fullMap.isSafeZone)
        };
        if (!seenMapIds.has(mapObj.id) && !mapObj.isSafeZone) {
          seenMapIds.add(mapObj.id);
          huntingMaps.push(mapObj);
        }
        return mapObj;
      });

      return {
        monsterId: d.monsterId,
        monsterName: d.monsterName,
        level: d.level,
        isBoss: d.isBoss,
        chance: d.chance,
        chanceText: formatDropChancePct(d.chance),
        maps: richMaps
      };
    });

    const minMonsterLevel = enrichedDrops.reduce(
      (minLv, d) => Math.min(minLv, Number(d.level) || 1),
      99
    );

    entries.push({
      id: item.id,
      name: item.name || item.id,
      slotGroup,
      slotLabel: isEquip
        ? getEquipmentSlotLabel(slotGroup === 'ring' ? 'ring' : slotGroup)
        : item.kind === 'skill_tome'
          ? '비전 각인서'
          : item.kind === 'companion_contract'
            ? '동행 계약석'
            : item.slot === 'material' || item.kind === 'material'
              ? '제작 재료'
              : '특수 주문서',
      rarity,
      rarityRank: RARITY_RANK[rarity] || 1,
      isEquip,
      canRollAffix: isEquip,
      isDropOnly,
      inShop: Boolean(sources.shop),
      shopPrice: sources.shopPrice,
      isCraftable: sources.crafts.length > 0,
      requiredLevel: Number.isInteger(item.requiredLevel) ? item.requiredLevel : 1,
      minMonsterLevel: minMonsterLevel === 99 ? 1 : minMonsterLevel,
      iconKey: item.iconType || item.sprite || item.id,
      atk: Number(item.atk || 0),
      def: Number(item.def || 0),
      bonusHp: Number(item.bonusHp || 0),
      bonusMp: Number(item.bonusMp || 0),
      critBonus: Number(item.critBonus || 0),
      hitBonus: Number(item.hitBonus || 0),
      bossTelegraphReduction: Number(item.bossTelegraphReduction || 0),
      classes: Array.isArray(item.classes) ? item.classes : [],
      desc: item.desc || '',
      drops: enrichedDrops,
      huntingMaps,
      topChanceText: enrichedDrops[0]?.chanceText || ''
    });
  }

  entries.sort((a, b) => {
    const srA = SLOT_SORT_RANK[a.slotGroup] || 99;
    const srB = SLOT_SORT_RANK[b.slotGroup] || 99;
    if (srA !== srB) return srA - srB;
    if (b.rarityRank !== a.rarityRank) return b.rarityRank - a.rarityRank;
    if (a.minMonsterLevel !== b.minMonsterLevel) return a.minMonsterLevel - b.minMonsterLevel;
    return a.name.localeCompare(b.name, 'ko');
  });

  return entries;
}

/**
 * 드랍 도감 항목을 부위·등급·드랍전용 여부·검색어(아이템명/몬스터명/사냥터명)로 필터링한다.
 */
export function filterDropCodexEntries(
  catalog = [],
  { slotFilter = 'all', rarityFilter = 'all', dropOnlyOnly = false, query = '' } = {}
) {
  if (!Array.isArray(catalog)) return [];
  const normSlot =
    slotFilter === 'all' || slotFilter === 'special'
      ? slotFilter
      : normalizeCodexSlotGroup(slotFilter);
  const normRarity = String(rarityFilter || 'all').trim().toLowerCase();
  const q = String(query || '').trim().toLowerCase();

  return catalog.filter((entry) => {
    if (normSlot && normSlot !== 'all' && entry.slotGroup !== normSlot) {
      return false;
    }
    if (normRarity && normRarity !== 'all' && entry.rarity !== normRarity) {
      return false;
    }
    if (dropOnlyOnly && !entry.isDropOnly) {
      return false;
    }
    if (q) {
      const inName = entry.name.toLowerCase().includes(q) || entry.slotLabel.toLowerCase().includes(q);
      const inMob = entry.drops.some((d) => d.monsterName.toLowerCase().includes(q));
      const inMap = entry.huntingMaps.some((m) => m.name.toLowerCase().includes(q));
      if (!inName && !inMob && !inMap) return false;
    }
    return true;
  });
}

/**
 * 도감에서 선택한 사냥터로 즉시 이동 가능한지 검증한다 (성소 속박·현재 맵 중복 보호).
 */
export function evaluateCodexMapWarp({
  targetMapId,
  currentMapId = '',
  sanctuaryShackleSec = 0,
  maps = {}
} = {}) {
  const tid = String(targetMapId || '').trim();
  const targetMap = maps?.[tid] || null;
  if (!tid || !targetMap) {
    return { canWarp: false, code: 'UNKNOWN_MAP', reason: '이동할 수 없는 지역입니다.', targetMap: null };
  }
  if (tid === currentMapId) {
    return { canWarp: false, code: 'ALREADY_HERE', reason: '현재 머무르고 있는 지역입니다.', targetMap };
  }
  const shackle = Math.max(0, Math.ceil(Number(sanctuaryShackleSec || 0)));
  if ((currentMapId === 'whisper_isle' || currentMapId === 'village') && shackle > 0) {
    return {
      canWarp: false,
      code: 'SANCTUARY_SHACKLED',
      reason: `성소 속박 제재 중에는 ${shackle}초 뒤 이동할 수 있습니다.`,
      targetMap
    };
  }
  return { canWarp: true, code: 'OK', reason: '', targetMap };
}
