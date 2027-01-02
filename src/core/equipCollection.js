/* ==========================================================================
   equipCollection.js - [Phase C20] 장비 도감 수집(컬렉션 영구 보너스) 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 전체 65종 장비 × 2단계(기본 +0↑ / 숙련 강화 +5·+7↑ [불안정 무구 +2·+3↑]) = 총 130개 수집 인장
   - 등록된 장비는 영구 소모되며, 신규 테이블 추가 없이 characters.equip_collection JSONB 배열과
     서버 SECURITY DEFINER RPC(api_register_equip_collection / calc_character_combat_stats)로 동기화
   ========================================================================== */

import { resolveItemSources } from './itemSources.js';
import { getEquipmentSlotLabel, isRingSlot } from './equipmentSlots.js';
import { isEquipLocked } from './equipLockAndReforge.js';

export const COLLECTION_TIERS = Object.freeze(['base', 'master']);

export const COLLECTION_TIER_LABELS = Object.freeze({
  base: '1단계 기본 각인',
  master: '2단계 숙련 각인'
});

export const MAX_COLLECTION_SEALS = 194; // 97종 장비 × 2단계

export const COLLECTION_MILESTONES = Object.freeze([
  Object.freeze({
    id: 'ms_10',
    requiredCount: 10,
    title: '초보 수집가',
    atk: 0,
    def: 0,
    bonusHp: 30,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    croniaGainBonus: 0.02,
    bossTelegraphReduction: 0,
    summary: '최대 HP +30 · 뎅 +2%'
  }),
  Object.freeze({
    id: 'ms_25',
    requiredCount: 25,
    title: '성채 기록관',
    atk: 2,
    def: 2,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0.01,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    summary: '공격 +2 · 방어 +2 · 명중 +1%'
  }),
  Object.freeze({
    id: 'ms_45',
    requiredCount: 45,
    title: '강철 감정사',
    atk: 0,
    def: 0,
    bonusHp: 60,
    bonusMp: 40,
    critBonus: 0.01,
    hitBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    summary: '최대 HP +60 · 최대 MP +40 · 치명 +1%'
  }),
  Object.freeze({
    id: 'ms_70',
    requiredCount: 70,
    title: '심연 유물사',
    atk: 3,
    def: 3,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    croniaGainBonus: 0.03,
    bossTelegraphReduction: 0,
    summary: '공격 +3 · 방어 +3 · 뎅 +3%'
  }),
  Object.freeze({
    id: 'ms_100',
    requiredCount: 100,
    title: '고룡 연대기장',
    atk: 4,
    def: 4,
    bonusHp: 100,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0.02,
    summary: '공격 +4 · 방어 +4 · 최대 HP +100 · 보스장판 -2%'
  }),
  Object.freeze({
    id: 'ms_130',
    requiredCount: 130,
    title: '발트라 대수집관',
    atk: 5,
    def: 5,
    bonusHp: 150,
    bonusMp: 0,
    critBonus: 0.02,
    hitBonus: 0.01,
    croniaGainBonus: 0.04,
    bossTelegraphReduction: 0,
    summary: '공격 +5 · 방어 +5 · 최대 HP +150 · 치명 +2% · 명중 +1% · 뎅 +4%'
  }),
  Object.freeze({
    id: 'ms_160',
    requiredCount: 160,
    title: '전설 성물 감식관',
    atk: 5,
    def: 5,
    bonusHp: 140,
    bonusMp: 60,
    critBonus: 0.01,
    hitBonus: 0.01,
    croniaGainBonus: 0.03,
    bossTelegraphReduction: 0.02,
    summary: '공격 +5 · 방어 +5 · 최대 HP +140 · 최대 MP +60 · 치명 +1% · 명중 +1% · 뎅 +3% · 보스장판 -2%'
  }),
  Object.freeze({
    id: 'ms_194',
    requiredCount: 194,
    title: '발트라 만물 연대기왕',
    atk: 7,
    def: 7,
    bonusHp: 200,
    bonusMp: 80,
    critBonus: 0.02,
    hitBonus: 0.01,
    croniaGainBonus: 0.04,
    bossTelegraphReduction: 0.02,
    summary: '공격 +7 · 방어 +7 · 최대 HP +200 · 최대 MP +80 · 치명 +2% · 명중 +1% · 뎅 +4% · 보스장판 -2%'
  })
]);

const RARITY_RANK = Object.freeze({
  legend: 4,
  legendary: 4,
  unique: 3,
  hero: 3,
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
  necklace: 9
});

export function normalizeCollectionRarity(item) {
  const r = String(item?.rarity || item?.grade || 'common').trim().toLowerCase();
  if (r === 'legendary' || r === 'legend') return 'legend';
  if (r === 'unique' || r === 'hero') return 'unique';
  if (r === 'rare') return 'rare';
  return 'common';
}

export function normalizeCollectionSlotGroup(rawSlot) {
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
  return 'armor';
}

export function classifyCollectionStatRole(slotGroup) {
  if (slotGroup === 'weapon') return 'weapon';
  if (slotGroup === 'helm' || slotGroup === 'armor' || slotGroup === 'sub') return 'armor_core';
  if (slotGroup === 'cloak' || slotGroup === 'gloves' || slotGroup === 'boots') return 'armor_aux';
  if (slotGroup === 'ring' || slotGroup === 'necklace') return 'accessory';
  return 'armor_core';
}

export function makeCollectionKey(itemId, tier = 'base') {
  const cleanId = String(itemId || '').trim();
  const cleanTier = tier === 'master' ? 'master' : 'base';
  if (!cleanId || !/^[a-z0-9_]+$/.test(cleanId)) return '';
  return `${cleanId}:${cleanTier}`;
}

export function parseCollectionKey(rawKey) {
  const s = String(rawKey || '').trim().toLowerCase();
  const idx = s.indexOf(':');
  if (idx <= 0) return null;
  const itemId = s.slice(0, idx);
  const tier = s.slice(idx + 1);
  if (!/^[a-z0-9_]+$/.test(itemId)) return null;
  if (tier !== 'base' && tier !== 'master') return null;
  return { itemId, tier, key: `${itemId}:${tier}` };
}

export function isEquipmentTemplate(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.stackable === false) return true;
  if (item.equipCategory || item.equipSlot) return true;
  const sl = String(item.slot || '').toLowerCase();
  return (
    sl === 'weapon' ||
    sl === 'helm' ||
    sl === 'armor' ||
    sl === 'sub' ||
    sl === 'cloak' ||
    sl === 'gloves' ||
    sl === 'boots' ||
    sl === 'ring' ||
    sl === 'ring1' ||
    sl === 'ring2' ||
    sl === 'necklace'
  );
}

/**
 * DB / 로컬 배열에서 유효하고 중복 없는 컬렉션 키 목록만 정규화해 반환한다.
 */
export function sanitizeEquipCollection(rawList, itemsById = null) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of rawList) {
    const parsed = parseCollectionKey(raw);
    if (!parsed) continue;
    if (itemsById && typeof itemsById === 'object') {
      const tpl = itemsById[parsed.itemId];
      if (!tpl || !isEquipmentTemplate(tpl)) continue;
    }
    if (!seen.has(parsed.key)) {
      seen.add(parsed.key);
      out.push(parsed.key);
    }
  }
  return out.sort();
}

/**
 * 각 장비 및 단계별 도감 등록 요구 강화 수치를 결정론적으로 산출한다.
 * - 1단계(base): +0 이상
 * - 2단계(master):
 *   - 불안정 고대 무구(volatile): 무기 +3 이상 (안전 +1), 방어구 +2 이상 (안전 +0)
 *   - 일반·희귀·영웅·전설 장비: 무기 +7 이상 (안전 +6), 방어구·장신구 +5 이상 (안전 +4)
 */
export function resolveCollectionRequiredEnhance(item, tier = 'base') {
  if (tier !== 'master') return 0;
  const slotGroup = normalizeCollectionSlotGroup(item?.equipSlot || item?.slot);
  const isWeapon = item?.equipCategory === 'weapon' || slotGroup === 'weapon';
  const isVolatile = Boolean(item?.volatile);
  if (isVolatile) {
    return isWeapon ? 3 : 2;
  }
  return isWeapon ? 7 : 5;
}

/**
 * 단일 장비 도감 항목의 영구 스탯 보너스 (SQL calc_character_combat_stats 와 1:1 정수 일치).
 */
export function resolveCollectionEntryReward(item, tier = 'base') {
  const rarity = normalizeCollectionRarity(item);
  const slotGroup = normalizeCollectionSlotGroup(item?.equipSlot || item?.slot);
  const role = classifyCollectionStatRole(slotGroup);

  const reward = {
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0
  };

  if (tier !== 'master') {
    if (role === 'weapon') {
      reward.bonusHp =
        rarity === 'legend' ? 20 : rarity === 'unique' ? 14 : rarity === 'rare' ? 10 : 6;
    } else if (role === 'accessory') {
      reward.bonusMp =
        rarity === 'legend' ? 25 : rarity === 'unique' ? 18 : rarity === 'rare' ? 12 : 8;
      reward.bonusHp =
        rarity === 'legend' ? 15 : rarity === 'unique' ? 10 : rarity === 'rare' ? 6 : 4;
    } else {
      reward.bonusHp =
        rarity === 'legend' ? 22 : rarity === 'unique' ? 16 : rarity === 'rare' ? 12 : 8;
    }
    return Object.freeze(reward);
  }

  // 2단계(master) 강화 수집 영구 보너스
  if (role === 'weapon') {
    reward.atk = rarity === 'legend' ? 2 : 1;
    if (rarity === 'legend') reward.hitBonus = 0.002;
    else if (rarity === 'unique') reward.critBonus = 0.003;
  } else if (role === 'armor_core') {
    reward.def = rarity === 'legend' ? 2 : 1;
    if (rarity === 'legend') reward.bonusHp = 15;
    else if (rarity === 'unique') reward.bonusHp = 12;
  } else if (role === 'armor_aux') {
    if (rarity === 'legend' || rarity === 'unique') {
      reward.def = 1;
      reward.bonusHp = 20;
    } else {
      reward.bonusHp = 15;
    }
  } else {
    // accessory (반지 / 목걸이)
    if (rarity === 'legend') {
      reward.atk = 1;
      reward.def = 1;
      reward.critBonus = 0.005;
      reward.hitBonus = 0.005;
      reward.croniaGainBonus = 0.015;
    } else if (rarity === 'unique') {
      reward.critBonus = 0.005;
      reward.hitBonus = 0.005;
      reward.croniaGainBonus = 0.01;
    } else {
      reward.hitBonus = 0.005;
      reward.croniaGainBonus = 0.01;
    }
  }

  return Object.freeze(reward);
}

export function formatCollectionRewardSummary(reward) {
  if (!reward || typeof reward !== 'object') return '';
  const parts = [];
  if (reward.atk > 0) parts.push(`공격 +${reward.atk}`);
  if (reward.def > 0) parts.push(`방어 +${reward.def}`);
  if (reward.bonusHp > 0) parts.push(`HP +${reward.bonusHp}`);
  if (reward.bonusMp > 0) parts.push(`MP +${reward.bonusMp}`);
  if (reward.critBonus > 0) parts.push(`치명 +${Number((reward.critBonus * 100).toFixed(1))}%`);
  if (reward.hitBonus > 0) parts.push(`명중 +${Number((reward.hitBonus * 100).toFixed(1))}%`);
  if (reward.croniaGainBonus > 0) {
    parts.push(`뎅 +${Number((reward.croniaGainBonus * 100).toFixed(1))}%`);
  }
  if (reward.bossTelegraphReduction > 0) {
    parts.push(`보스장판 -${Number((reward.bossTelegraphReduction * 100).toFixed(1))}%`);
  }
  return parts.join(' · ') || '수집 인장 +1';
}

/**
 * 등록된 컬렉션 키 배열로부터 캐릭터 영구 보너스 합계를 계산한다.
 * - 미등록([]) 상태일 때는 전 항목 0을 반환해 기존 전투 밸런스 밴드(sim-balance)를 100% 보존한다.
 */
export function computeEquipCollectionModifiers(rawCollection, itemsById = {}) {
  const cleanKeys = sanitizeEquipCollection(rawCollection, itemsById);
  let atk = 0;
  let def = 0;
  let bonusHp = 0;
  let bonusMp = 0;
  let critBonus = 0;
  let hitBonus = 0;
  let croniaGainBonus = 0;
  let bossTelegraphReduction = 0;
  let baseCount = 0;
  let masterCount = 0;

  for (const key of cleanKeys) {
    const parsed = parseCollectionKey(key);
    if (!parsed) continue;
    const tpl = itemsById?.[parsed.itemId];
    if (!tpl || !isEquipmentTemplate(tpl)) continue;
    if (parsed.tier === 'master') masterCount += 1;
    else baseCount += 1;
    const rw = resolveCollectionEntryReward(tpl, parsed.tier);
    atk += rw.atk;
    def += rw.def;
    bonusHp += rw.bonusHp;
    bonusMp += rw.bonusMp;
    critBonus += rw.critBonus;
    hitBonus += rw.hitBonus;
    croniaGainBonus += rw.croniaGainBonus;
    bossTelegraphReduction += rw.bossTelegraphReduction;
  }

  const totalCount = baseCount + masterCount;
  const activeMilestones = [];
  let nextMilestone = null;

  for (const ms of COLLECTION_MILESTONES) {
    if (totalCount >= ms.requiredCount) {
      activeMilestones.push(ms);
      atk += ms.atk;
      def += ms.def;
      bonusHp += ms.bonusHp;
      bonusMp += ms.bonusMp;
      critBonus += ms.critBonus;
      hitBonus += ms.hitBonus;
      croniaGainBonus += ms.croniaGainBonus;
      bossTelegraphReduction += ms.bossTelegraphReduction;
    } else if (!nextMilestone) {
      nextMilestone = ms;
    }
  }

  return {
    active: totalCount > 0,
    totalCount,
    maxCount: MAX_COLLECTION_SEALS,
    baseCount,
    masterCount,
    completionPct: Number(((totalCount / MAX_COLLECTION_SEALS) * 100).toFixed(1)),
    atk,
    def,
    bonusHp,
    bonusMp,
    critBonus: Number(critBonus.toFixed(4)),
    hitBonus: Number(hitBonus.toFixed(4)),
    croniaGainBonus: Number(croniaGainBonus.toFixed(4)),
    bossTelegraphReduction: Number(bossTelegraphReduction.toFixed(4)),
    activeMilestones,
    nextMilestone,
    registeredKeys: cleanKeys
  };
}

/**
 * 가방 장비 중 도감 등록 조건(동일 itemId, 미잠금, 요구 강화 이상)을 충족하는 가장 안전한 후보를 탐색한다.
 * - 무접두(affixId 없음) 우선 -> 낮은 강화 수치 우선 순으로 정렬하여 고강화/감정 장비 오소모를 방지한다.
 */
export function findBestBagCandidateForCollection(bagEquips = [], itemId, requiredEnhance = 0) {
  if (!Array.isArray(bagEquips) || !itemId) return null;
  const cleanId = String(itemId).trim();
  const reqEnh = Math.max(0, Math.floor(Number(requiredEnhance) || 0));

  const candidates = [];
  for (let i = 0; i < bagEquips.length; i += 1) {
    const eq = bagEquips[i];
    if (!eq) continue;
    const eqId = String(eq.templateId || eq.itemId || '').trim();
    if (eqId !== cleanId) continue;
    const enh = Math.max(0, Math.floor(Number(eq.enchant ?? eq.enhance ?? 0)));
    if (enh < reqEnh) continue;
    if (isEquipLocked(eq)) continue;
    if (eq.identified === false || eq.is_identified === false) continue;
    candidates.push({
      item: eq,
      bagIndex: i,
      enhance: enh,
      hasAffix: Boolean(
        eq.affixId ||
          eq.affix_id ||
          (eq.randomStats && typeof eq.randomStats === 'object' && Object.keys(eq.randomStats).length > 0)
      )
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.hasAffix !== b.hasAffix) return a.hasAffix ? 1 : -1;
    if (a.enhance !== b.enhance) return a.enhance - b.enhance;
    return a.bagIndex - b.bagIndex;
  });

  return candidates[0];
}

/**
 * 특정 장비·단계의 도감 등록 가능 여부를 사전 평가한다.
 */
export function evaluateCollectionRegistration({
  player,
  itemId,
  tier = 'base',
  targetUid = null,
  itemsById = {}
} = {}) {
  const cleanId = String(itemId || '').trim();
  const cleanTier = tier === 'master' ? 'master' : 'base';
  const tpl = itemsById?.[cleanId] || null;
  if (!cleanId || !tpl || !isEquipmentTemplate(tpl)) {
    return {
      canRegister: false,
      code: 'NOT_EQUIPMENT',
      reason: '도감에 등록할 수 있는 장비 아이템이 아닙니다.'
    };
  }

  const key = makeCollectionKey(cleanId, cleanTier);
  const registeredSet = new Set(sanitizeEquipCollection(player?.equipCollection, itemsById));
  if (registeredSet.has(key)) {
    return {
      canRegister: false,
      code: 'ALREADY_REGISTERED',
      key,
      reason: '이미 도감에 영구 각인된 단계입니다.'
    };
  }

  const requiredEnhance = resolveCollectionRequiredEnhance(tpl, cleanTier);
  const bagList = Array.isArray(player?.bagEquips) ? player.bagEquips : [];

  if (targetUid) {
    const cleanUid = String(targetUid);
    const equippedMatch = Object.values(player?.equipment || {}).some((eq) => eq && eq.uid === cleanUid);
    if (equippedMatch) {
      return {
        canRegister: false,
        code: 'ITEM_EQUIPPED',
        key,
        requiredEnhance,
        reason: '착용 중인 장비는 해제한 뒤 도감에 등록할 수 있습니다.'
      };
    }
    const bagIdx = bagList.findIndex((eq) => eq && eq.uid === cleanUid);
    if (bagIdx < 0) {
      return {
        canRegister: false,
        code: 'ITEM_NOT_IN_BAG',
        key,
        requiredEnhance,
        reason: '가방에서 등록할 대상 장비를 찾을 수 없습니다.'
      };
    }
    const targetEq = bagList[bagIdx];
    const eqId = String(targetEq.templateId || targetEq.itemId || '').trim();
    if (eqId !== cleanId) {
      return {
        canRegister: false,
        code: 'ITEM_MISMATCH',
        key,
        requiredEnhance,
        reason: '선택한 장비와 도감 항목이 일치하지 않습니다.'
      };
    }
    if (isEquipLocked(targetEq)) {
      return {
        canRegister: false,
        code: 'ITEM_LOCKED',
        key,
        requiredEnhance,
        reason: '잠금(🔒) 보호 중인 장비는 도감에 소모 등록할 수 없습니다.'
      };
    }
    if (targetEq.identified === false || targetEq.is_identified === false) {
      return {
        canRegister: false,
        code: 'UNIDENTIFIED_EQUIP',
        key,
        requiredEnhance,
        reason: '미감정 장비는 [감정 주문서]로 감정을 완료한 뒤 도감에 등록할 수 있습니다.'
      };
    }
    const enh = Math.max(0, Math.floor(Number(targetEq.enchant ?? targetEq.enhance ?? 0)));
    if (enh < requiredEnhance) {
      return {
        canRegister: false,
        code: 'INSUFFICIENT_ENHANCE',
        key,
        requiredEnhance,
        currentEnhance: enh,
        reason: `요구 강화 수치(+${requiredEnhance} 이상)를 충족하지 못했습니다. (현재 +${enh})`
      };
    }
    return {
      canRegister: true,
      code: 'OK',
      key,
      itemId: cleanId,
      tier: cleanTier,
      requiredEnhance,
      candidate: { item: targetEq, bagIndex: bagIdx, enhance: enh, hasAffix: Boolean(targetEq.affixId) },
      reward: resolveCollectionEntryReward(tpl, cleanTier)
    };
  }

  const best = findBestBagCandidateForCollection(bagList, cleanId, requiredEnhance);
  if (!best) {
    const lockedMatch = bagList.some((eq) => {
      if (!eq) return false;
      const eqId = String(eq.templateId || eq.itemId || '').trim();
      const enh = Math.max(0, Math.floor(Number(eq.enchant ?? eq.enhance ?? 0)));
      return eqId === cleanId && enh >= requiredEnhance && isEquipLocked(eq);
    });
    if (lockedMatch) {
      return {
        canRegister: false,
        code: 'ITEM_LOCKED',
        key,
        requiredEnhance,
        reason: `조건을 충족하는 가방 장비가 잠금(🔒) 보호 상태입니다.`
      };
    }
    return {
      canRegister: false,
      code: 'NO_QUALIFYING_ITEM',
      key,
      requiredEnhance,
      reason:
        requiredEnhance > 0
          ? `가방에 미착용·미잠금 [+${requiredEnhance} 이상 ${tpl.name}] 장비가 필요합니다.`
          : `가방에 미착용·미잠금 [${tpl.name}] 장비가 필요합니다.`
    };
  }

  return {
    canRegister: true,
    code: 'OK',
    key,
    itemId: cleanId,
    tier: cleanTier,
    requiredEnhance,
    candidate: best,
    reward: resolveCollectionEntryReward(tpl, cleanTier)
  };
}

/**
 * 전체 65종 장비 도감 카탈로그를 생성한다 (상점·제작 전용 장비까지 모두 수록).
 */
export function buildEquipCollectionCatalog({
  items = {},
  monsters = {},
  dropTables = {},
  maps = {},
  shopCatalog = null,
  craftRecipes = []
} = {}) {
  const entries = [];
  for (const item of Object.values(items || {})) {
    if (!item || !item.id || !isEquipmentTemplate(item)) continue;

    const slotGroup = normalizeCollectionSlotGroup(item.equipSlot || item.slot);
    const rarity = normalizeCollectionRarity(item);
    const sources = resolveItemSources(item.id, {
      monsters,
      dropTables,
      maps,
      items,
      shopCatalog,
      craftRecipes
    });

    const seenMapIds = new Set();
    const huntingMaps = [];
    for (const d of sources.drops || []) {
      for (const mRef of d.maps || []) {
        const fullMap = maps?.[mRef.id] || {};
        if (!seenMapIds.has(mRef.id) && !fullMap.isSafeZone) {
          seenMapIds.add(mRef.id);
          huntingMaps.push({
            id: mRef.id,
            name: fullMap.name || mRef.name || mRef.id,
            recommendedLevel: fullMap.recommendedLevel || `Lv.${d.level}~`
          });
        }
      }
    }

    const baseReq = resolveCollectionRequiredEnhance(item, 'base');
    const masterReq = resolveCollectionRequiredEnhance(item, 'master');
    const baseReward = resolveCollectionEntryReward(item, 'base');
    const masterReward = resolveCollectionEntryReward(item, 'master');

    entries.push({
      id: item.id,
      name: item.name || item.id,
      slotGroup,
      slotLabel: getEquipmentSlotLabel(slotGroup === 'ring' ? 'ring' : slotGroup),
      rarity,
      rarityRank: RARITY_RANK[rarity] || 1,
      volatile: Boolean(item.volatile),
      requiredLevel: Number.isInteger(item.requiredLevel) ? item.requiredLevel : 1,
      iconKey: item.iconType || item.sprite || item.id,
      inShop: Boolean(sources.shop),
      shopPrice: sources.shopPrice || 0,
      isCraftable: Array.isArray(sources.crafts) && sources.crafts.length > 0,
      hasDrops: Array.isArray(sources.drops) && sources.drops.length > 0,
      huntingMaps,
      tiers: {
        base: {
          tier: 'base',
          key: makeCollectionKey(item.id, 'base'),
          label: COLLECTION_TIER_LABELS.base,
          requiredEnhance: baseReq,
          reward: baseReward,
          rewardSummary: formatCollectionRewardSummary(baseReward)
        },
        master: {
          tier: 'master',
          key: makeCollectionKey(item.id, 'master'),
          label: COLLECTION_TIER_LABELS.master,
          requiredEnhance: masterReq,
          reward: masterReward,
          rewardSummary: formatCollectionRewardSummary(masterReward)
        }
      }
    });
  }

  entries.sort((a, b) => {
    const srA = SLOT_SORT_RANK[a.slotGroup] || 99;
    const srB = SLOT_SORT_RANK[b.slotGroup] || 99;
    if (srA !== srB) return srA - srB;
    if (a.rarityRank !== b.rarityRank) return a.rarityRank - b.rarityRank;
    if (a.requiredLevel !== b.requiredLevel) return a.requiredLevel - b.requiredLevel;
    return a.name.localeCompare(b.name, 'ko');
  });

  return entries;
}
