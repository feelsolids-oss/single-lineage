/* ==========================================================================
   ancientRelicAwakening.js - [Phase C34] 고대 유물 각인 & 10-슬롯 장비 각성 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 / Supabase RPC 의존 0건 (브라우저 · Node · Vitest 공용)
   - 핵심 설계:
     1) Lv.60 만렙 달성 이후 사냥 경험치(솔로·파티·레벨업 초과분)를 버리지 않고
        단조 비감소 누적치 `earned_exp`로 적립하며, `available_exp = earned_exp - spent_exp`로
        분산 저장 레이스 컨디션 없이 4대 고대 유물(각 1~10단계, 총 40단계)을 확정 각인한다.
     2) 10개 장비 부위(무기·보조·투구·갑옷·망토·장갑·부츠·반지1·반지2·목걸이)별로
        잉여 보스 재료 7종과 뎅을 소각해 ★1성~★5성(총 50성) 장비 각성을 영구 개방한다.
        각성 보너스는 해당 슬롯에 감정 완료된 영웅·전설 장비가 실제 착용 중일 때 공명 발동한다.
     3) 신규 DB 테이블 추가 0건: 기존 `public.characters.ancient_relic` JSONB 단일 컬럼과
        서버 SECURITY DEFINER RPC(`api_imprint_ancient_relic`, `api_awaken_equipment_slot`,
        `calc_character_combat_stats`)와 1:1 정수 일치한다.
   ========================================================================== */

import { MAX_LEVEL, isMaxLevel } from './levelCurve.js';
import {
  EQUIPMENT_SLOT_ORDER,
  getEquipmentSlotLabel
} from './equipmentSlots.js';
import { isEquipIdentified } from './equipIdentify.js';

export const ANCIENT_RELIC_UNLOCK_LEVEL = MAX_LEVEL; // Lv.60
export const MAX_RELIC_RANK = 10;
export const MAX_SLOT_AWAKEN_STAR = 5;
export const MAX_RELIC_OVERFLOW_EXP = 9999999999;
export const MAX_RELIC_SAVE_EXP_DELTA = 50000000;

export const RELIC_POWER_SCORE_PER_RANK = 35;
export const AWAKEN_POWER_SCORE_PER_ACTIVE_STAR = 60;

export const ANCIENT_RELIC_IDS = Object.freeze([
  'relic_crimson_blade',
  'relic_iron_bastion',
  'relic_arcane_chalice',
  'relic_wyrm_sovereign'
]);

const ANCIENT_RELIC_ID_SET = new Set(ANCIENT_RELIC_IDS);
const VALID_EQUIP_SLOT_SET = new Set(EQUIPMENT_SLOT_ORDER);

// 유물 1~10단계별 필요 만렙 초과 경험치 (단일 유물 마스터 1,640만 EXP · 4종 마스터 6,560만 EXP)
export const RELIC_EXP_COST_BY_RANK = Object.freeze([
  0,
  250000,
  400000,
  600000,
  850000,
  1150000,
  1500000,
  1950000,
  2500000,
  3200000,
  4000000
]);

// 유물 1~10단계별 필요 뎅(화폐) 소각량
export const RELIC_CRONIA_COST_BY_RANK = Object.freeze([
  0,
  35000,
  50000,
  70000,
  95000,
  125000,
  160000,
  200000,
  245000,
  300000,
  360000
]);

export const DEFAULT_BOSS_MATERIAL_NAMES = Object.freeze({
  hellfire_ember: '업화의 불씨',
  star_iron: '별철',
  ancient_dragon_relic: '고룡의 잔해',
  abyssal_bone_shard: '심연 골편',
  arcane_parchment_scrap: '비전 양피지 조각',
  bound_abyss_crystal: '결속의 심연 결정',
  black_wyrm_scale: '검은 고룡 비늘',
  archwyrm_flame_heart: '고룡의 업화 심장'
});

export const ANCIENT_RELIC_CATALOG = Object.freeze([
  Object.freeze({
    id: 'relic_crimson_blade',
    name: '업화의 투신 성물',
    shortName: '투신 성물',
    subtitle: '공격 · 치명 각인',
    iconKey: 'sword_flame',
    accentColor: '#f87171',
    perRankSummary: '단계당 공격력 +2 · 치명타 확률 +0.4%p',
    maxRankSummary: '10단계 완성 시 공격력 +20 · 치명타 확률 +4.0%p',
    desc: '만렙 초과 경험치와 업화의 불씨·별철·업화 심장을 불살라 무기의 파괴력과 치명타 예리함을 영구 각인합니다.'
  }),
  Object.freeze({
    id: 'relic_iron_bastion',
    name: '불멸의 성채 성물',
    shortName: '성채 성물',
    subtitle: '방어 · 생명 각인',
    iconKey: 'armor_wyrmscale',
    accentColor: '#60a5fa',
    perRankSummary: '단계당 방어력 +2 · 최대 HP +45',
    maxRankSummary: '10단계 완성 시 방어력 +20 · 최대 HP +450',
    desc: '고룡의 잔해와 심연 골편·검은 비늘을 성채 문양에 융해하여 철벽같은 방어력과 생명력을 영구 각인합니다.'
  }),
  Object.freeze({
    id: 'relic_arcane_chalice',
    name: '심연의 비전 성배',
    shortName: '비전 성배',
    subtitle: '마력 · 명중 · 정화 각인',
    iconKey: 'staff_legend',
    accentColor: '#c084fc',
    perRankSummary: '단계당 최대 MP +22 · 명중 +0.3%p · 언데드 피해 +0.8% (5/10단계 MP회복 +1)',
    maxRankSummary: '10단계 완성 시 최대 MP +220 · 명중 +3.0%p · 언데드 피해 +8.0% · 초당 MP회복 +2',
    desc: '비전 양피지와 심연 골편의 마력을 성배에 정련하여 마나 총량, 명중률, 언데드 토벌 위력을 영구 각인합니다.'
  }),
  Object.freeze({
    id: 'relic_wyrm_sovereign',
    name: '고룡의 제왕 인장',
    shortName: '고룡 인장',
    subtitle: '결전 · 장판 감쇄 각인',
    iconKey: 'sub_archwyrm_aegis',
    accentColor: '#fbbf24',
    perRankSummary: '단계당 공격 +1 · 방어 +1 · 최대 HP +25 · 보스 장판 피해 -0.5%',
    maxRankSummary: '10단계 완성 시 공격 +10 · 방어 +10 · 최대 HP +250 · 보스 장판 피해 -5.0%',
    desc: '검은 고룡 비늘과 업화 심장을 인장에 봉인하여 공방 체급과 최상위 보스 예고 장판 저항력을 동시에 끌어올립니다.'
  })
]);

export const ANCIENT_RELICS_BY_ID = Object.freeze(
  Object.fromEntries(ANCIENT_RELIC_CATALOG.map((r) => [r.id, r]))
);

export const ANCIENT_RELIC_MILESTONES = Object.freeze([
  Object.freeze({
    id: 'relic_ms_10',
    requiredTotalRank: 10,
    title: '고대 각인자',
    atk: 3,
    def: 3,
    bonusHp: 80,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    summary: '공격 +3 · 방어 +3 · 최대 HP +80'
  }),
  Object.freeze({
    id: 'relic_ms_20',
    requiredTotalRank: 20,
    title: '심연 성물사',
    atk: 4,
    def: 4,
    bonusHp: 120,
    bonusMp: 0,
    critBonus: 0.01,
    hitBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    summary: '공격 +4 · 방어 +4 · 최대 HP +120 · 치명 +1%p'
  }),
  Object.freeze({
    id: 'relic_ms_30',
    requiredTotalRank: 30,
    title: '고룡 각성자',
    atk: 5,
    def: 5,
    bonusHp: 180,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    croniaGainBonus: 0.04,
    bossTelegraphReduction: 0,
    summary: '공격 +5 · 방어 +5 · 최대 HP +180 · 처치 뎅 +4%'
  }),
  Object.freeze({
    id: 'relic_ms_40',
    requiredTotalRank: 40,
    title: '발트라 초월자',
    atk: 8,
    def: 8,
    bonusHp: 260,
    bonusMp: 0,
    critBonus: 0.02,
    hitBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0.03,
    summary: '공격 +8 · 방어 +8 · 최대 HP +260 · 치명 +2%p · 보스 장판 -3%'
  })
]);

export const ZERO_ANCIENT_RELIC_MODIFIERS = Object.freeze({
  active: false,
  totalRelicRank: 0,
  maxTotalRelicRank: ANCIENT_RELIC_IDS.length * MAX_RELIC_RANK,
  totalAwakenedStars: 0,
  activeAwakenedStars: 0,
  maxAwakenedStars: EQUIPMENT_SLOT_ORDER.length * MAX_SLOT_AWAKEN_STAR,
  atk: 0,
  def: 0,
  bonusHp: 0,
  bonusMp: 0,
  critBonus: 0,
  hitBonus: 0,
  mpRegenBonus: 0,
  undeadBonus: 0,
  bossTelegraphReduction: 0,
  croniaGainBonus: 0,
  powerScoreBonus: 0,
  unlockedMilestones: Object.freeze([]),
  nextMilestone: ANCIENT_RELIC_MILESTONES[0]
});

function round6(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || Math.abs(n) < 1e-9) return 0;
  return Math.round(n * 1e6) / 1e6;
}

function clampSafeInt(val, min, max) {
  const n = Math.floor(Number(val) || 0);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export function createEmptyAncientRelicState() {
  const relics = {};
  for (const id of ANCIENT_RELIC_IDS) {
    relics[id] = 0;
  }
  const slotAwakenings = {};
  for (const slot of EQUIPMENT_SLOT_ORDER) {
    slotAwakenings[slot] = 0;
  }
  return {
    earnedExp: 0,
    spentExp: 0,
    availableExp: 0,
    relics,
    slotAwakenings
  };
}

/**
 * DB JSONB(ancient_relic) 또는 로컬 플레이어 객체를 안전한 정규 구조로 정화한다.
 */
export function sanitizeAncientRelicState(raw) {
  const empty = createEmptyAncientRelicState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return empty;
  }

  const rawEarned = raw.earnedExp ?? raw.earned_exp ?? raw.overflowExp ?? raw.overflow_exp ?? 0;
  const rawSpent = raw.spentExp ?? raw.spent_exp ?? 0;
  const earnedExp = clampSafeInt(rawEarned, 0, MAX_RELIC_OVERFLOW_EXP);
  const spentExp = clampSafeInt(rawSpent, 0, earnedExp);

  const srcRelics = raw.relics && typeof raw.relics === 'object' && !Array.isArray(raw.relics)
    ? raw.relics
    : {};
  const relics = {};
  for (const id of ANCIENT_RELIC_IDS) {
    relics[id] = clampSafeInt(srcRelics[id], 0, MAX_RELIC_RANK);
  }

  const srcSlots =
    (raw.slotAwakenings && typeof raw.slotAwakenings === 'object' && !Array.isArray(raw.slotAwakenings)
      ? raw.slotAwakenings
      : null) ||
    (raw.slot_awakenings && typeof raw.slot_awakenings === 'object' && !Array.isArray(raw.slot_awakenings)
      ? raw.slot_awakenings
      : {});
  const slotAwakenings = {};
  for (const slot of EQUIPMENT_SLOT_ORDER) {
    slotAwakenings[slot] = clampSafeInt(srcSlots[slot], 0, MAX_SLOT_AWAKEN_STAR);
  }

  return {
    earnedExp,
    spentExp,
    availableExp: Math.max(0, earnedExp - spentExp),
    relics,
    slotAwakenings
  };
}

/**
 * 서버 JSONB 직렬화 포맷(snake_case) 변환
 */
export function serializeAncientRelicState(raw) {
  const clean = sanitizeAncientRelicState(raw);
  return {
    earned_exp: clean.earnedExp,
    spent_exp: clean.spentExp,
    relics: { ...clean.relics },
    slot_awakenings: { ...clean.slotAwakenings }
  };
}

/**
 * 클라이언트 사냥으로 증가한 earnedExp와 서버 권위 스냅샷을 레이스 없이 병합한다.
 * - earnedExp는 단조 증가하므로 서버값과 로컬값 중 큰 값(단, 비정상 폭증 제외)을 보존하되,
 *   GM 초기화(reset) 등 명시적 서버 덮어쓰기(authoritativeReset=true) 시에는 서버값을 그대로 따른다.
 * - spentExp, relics, slotAwakenings는 항상 서버 권위 값을 우선 적용한다.
 */
export function mergeAuthoritativeAncientRelicState(
  localRaw,
  serverRaw,
  { preserveHigherLocalEarnedExp = true } = {}
) {
  const srv = sanitizeAncientRelicState(serverRaw);
  if (!preserveHigherLocalEarnedExp || !localRaw) {
    return srv;
  }
  const loc = sanitizeAncientRelicState(localRaw);
  const delta = loc.earnedExp - srv.earnedExp;
  const mergedEarned =
    delta > 0 && delta <= MAX_RELIC_SAVE_EXP_DELTA ? loc.earnedExp : srv.earnedExp;
  const mergedSpent = clampSafeInt(srv.spentExp, 0, mergedEarned);
  return {
    earnedExp: mergedEarned,
    spentExp: mergedSpent,
    availableExp: Math.max(0, mergedEarned - mergedSpent),
    relics: { ...srv.relics },
    slotAwakenings: { ...srv.slotAwakenings }
  };
}

/**
 * Lv.60 만렙 상태에서 획득한 초과 경험치를 적립한다.
 */
export function addAncientRelicOverflowExp(rawState, gainedExp, playerLevel = ANCIENT_RELIC_UNLOCK_LEVEL) {
  const clean = sanitizeAncientRelicState(rawState);
  const add = Math.max(0, Math.floor(Number(gainedExp) || 0));
  if (!isMaxLevel(playerLevel) || add <= 0) {
    return { state: clean, addedExp: 0 };
  }
  const nextEarned = Math.min(MAX_RELIC_OVERFLOW_EXP, clean.earnedExp + add);
  const actualAdded = Math.max(0, nextEarned - clean.earnedExp);
  const nextState = {
    ...clean,
    earnedExp: nextEarned,
    availableExp: Math.max(0, nextEarned - clean.spentExp)
  };
  return { state: nextState, addedExp: actualAdded };
}

export function formatCompactOverflowExp(expAmount) {
  const n = Math.max(0, Math.floor(Number(expAmount) || 0));
  if (n >= 100000000) {
    return `${(n / 100000000).toFixed(2)}억`;
  }
  if (n >= 10000) {
    return `${(n / 10000).toFixed(1)}만`;
  }
  return n.toLocaleString();
}

/**
 * 단일 유물의 현재 단계(0~10)에 따른 누적 스탯 보너스 산출 (SQL calc_character_combat_stats 1:1 일치)
 */
export function resolveSingleRelicBonus(relicId, rank = 0) {
  const r = clampSafeInt(rank, 0, MAX_RELIC_RANK);
  const out = {
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    mpRegenBonus: 0,
    undeadBonus: 0,
    bossTelegraphReduction: 0
  };
  if (r <= 0) return out;

  if (relicId === 'relic_crimson_blade') {
    out.atk = r * 2;
    out.critBonus = round6(r * 0.004);
  } else if (relicId === 'relic_iron_bastion') {
    out.def = r * 2;
    out.bonusHp = r * 45;
  } else if (relicId === 'relic_arcane_chalice') {
    out.bonusMp = r * 22;
    out.hitBonus = round6(r * 0.003);
    out.undeadBonus = round6(r * 0.008);
    out.mpRegenBonus = Math.floor(r / 5);
  } else if (relicId === 'relic_wyrm_sovereign') {
    out.atk = r;
    out.def = r;
    out.bonusHp = r * 25;
    out.bossTelegraphReduction = round6(r * 0.005);
  }
  return out;
}

/**
 * 유물 targetRank(1~10) 각인 시 필요한 초과 경험치·뎅·보스 재료 목록 (SQL api_imprint_ancient_relic 1:1 일치)
 */
export function getRelicImprintCost(relicId, targetRank = 1) {
  if (!ANCIENT_RELIC_ID_SET.has(relicId)) return null;
  const r = clampSafeInt(targetRank, 1, MAX_RELIC_RANK);
  const idx = r - 1;
  const expCost = RELIC_EXP_COST_BY_RANK[r];
  const croniaCost = RELIC_CRONIA_COST_BY_RANK[r];
  const materials = [];

  const pushMat = (itemId, qty) => {
    if (qty > 0) materials.push({ itemId, qty });
  };

  if (relicId === 'relic_crimson_blade') {
    pushMat('hellfire_ember', [2, 3, 4, 5, 6, 7, 8, 10, 12, 15][idx]);
    pushMat('star_iron', [1, 2, 2, 3, 4, 4, 5, 6, 7, 8][idx]);
    pushMat('ancient_dragon_relic', [0, 0, 0, 0, 0, 2, 3, 4, 5, 6][idx]);
    pushMat('archwyrm_flame_heart', [0, 0, 0, 0, 0, 0, 0, 0, 1, 2][idx]);
  } else if (relicId === 'relic_iron_bastion') {
    pushMat('ancient_dragon_relic', [2, 2, 3, 4, 5, 6, 7, 8, 10, 12][idx]);
    pushMat('abyssal_bone_shard', [2, 3, 3, 4, 5, 6, 7, 8, 10, 12][idx]);
    pushMat('black_wyrm_scale', [0, 0, 0, 0, 0, 2, 3, 4, 5, 6][idx]);
    pushMat('bound_abyss_crystal', [0, 0, 0, 0, 0, 0, 0, 0, 3, 5][idx]);
  } else if (relicId === 'relic_arcane_chalice') {
    pushMat('arcane_parchment_scrap', [4, 5, 6, 8, 10, 12, 14, 16, 18, 22][idx]);
    pushMat('abyssal_bone_shard', [1, 2, 2, 3, 4, 5, 6, 7, 8, 10][idx]);
    pushMat('star_iron', [1, 1, 2, 2, 3, 3, 4, 5, 6, 7][idx]);
    pushMat('bound_abyss_crystal', [0, 0, 0, 0, 0, 0, 2, 3, 4, 5][idx]);
  } else if (relicId === 'relic_wyrm_sovereign') {
    pushMat('black_wyrm_scale', [2, 3, 4, 5, 6, 7, 8, 10, 12, 15][idx]);
    pushMat('ancient_dragon_relic', [1, 2, 2, 3, 4, 4, 5, 6, 7, 8][idx]);
    pushMat('bound_abyss_crystal', [0, 0, 0, 0, 2, 2, 3, 4, 5, 6][idx]);
    pushMat('archwyrm_flame_heart', [0, 0, 0, 0, 0, 0, 0, 1, 1, 2][idx]);
  }

  return {
    relicId,
    targetRank: r,
    expCost,
    croniaCost,
    materials
  };
}

/**
 * 10-슬롯을 4개 역할군으로 분류한다.
 */
export function classifyAwakeningSlotRole(slot) {
  const s = String(slot || '').trim().toLowerCase();
  if (s === 'weapon') return 'weapon';
  if (s === 'helm' || s === 'armor' || s === 'sub') return 'armor_core';
  if (s === 'cloak' || s === 'gloves' || s === 'boots') return 'armor_aux';
  if (s === 'ring' || s === 'ring1' || s === 'ring2' || s === 'necklace') return 'accessory';
  return 'armor_core';
}

export function isHeroOrLegendEquipForAwakening(equippedItem, itemsById = null) {
  if (!equippedItem || typeof equippedItem !== 'object') return false;
  if (!isEquipIdentified(equippedItem)) return false;
  const tplId = equippedItem.templateId || equippedItem.itemId || equippedItem.id;
  const tpl = itemsById && tplId ? itemsById[tplId] : null;
  const raw = String(
    equippedItem.rarity || tpl?.rarity || equippedItem.grade || tpl?.grade || 'common'
  )
    .trim()
    .toLowerCase();
  return raw === 'unique' || raw === 'hero' || raw === 'legend' || raw === 'legendary';
}

export function isVolatileEquipForAwakening(equippedItem, itemsById = null) {
  if (!equippedItem || typeof equippedItem !== 'object') return false;
  if (equippedItem.volatile === true) return true;
  const tplId = equippedItem.templateId || equippedItem.itemId || equippedItem.id;
  const tpl = itemsById && tplId ? itemsById[tplId] : null;
  return Boolean(tpl?.volatile);
}

/**
 * 슬롯 각성 targetStar(1~5) 달성에 필요한 착용 영웅·전설 장비의 최소 강화 단계
 */
export function resolveAwakeningRequiredEnhance(
  slot,
  targetStar = 1,
  equippedItem = null,
  itemsById = null
) {
  const star = clampSafeInt(targetStar, 1, MAX_SLOT_AWAKEN_STAR);
  const idx = star - 1;
  if (isVolatileEquipForAwakening(equippedItem, itemsById)) {
    return [3, 5, 8, 11, 14][idx];
  }
  const role = classifyAwakeningSlotRole(slot);
  if (role === 'weapon') {
    return [7, 9, 12, 15, 18][idx];
  }
  return [5, 7, 10, 12, 15][idx];
}

/**
 * 슬롯별 각성 성급(0~5성)의 누적 능력치 보너스 (SQL calc_character_combat_stats 1:1 일치)
 */
export function resolveSlotAwakeningBonus(slot, star = 0) {
  const s = clampSafeInt(star, 0, MAX_SLOT_AWAKEN_STAR);
  const out = {
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0
  };
  if (s <= 0) return out;

  const role = classifyAwakeningSlotRole(slot);
  if (role === 'weapon') {
    out.atk = [0, 4, 9, 15, 22, 30][s];
    out.bonusHp = [0, 25, 55, 90, 130, 180][s];
    out.critBonus = [0, 0.005, 0.01, 0.018, 0.026, 0.035][s];
  } else if (role === 'armor_core') {
    out.atk = [0, 1, 2, 3, 5, 7][s];
    out.def = [0, 3, 6, 10, 15, 21][s];
    out.bonusHp = [0, 40, 85, 140, 205, 280][s];
  } else if (role === 'armor_aux') {
    out.atk = [0, 1, 2, 4, 6, 9][s];
    out.def = [0, 2, 4, 7, 11, 15][s];
    out.bonusHp = [0, 30, 65, 105, 155, 215][s];
    out.hitBonus = [0, 0.003, 0.006, 0.01, 0.015, 0.02][s];
  } else {
    out.atk = [0, 2, 4, 7, 10, 14][s];
    out.def = [0, 1, 2, 4, 6, 9][s];
    out.bonusHp = [0, 25, 55, 90, 135, 190][s];
    out.bonusMp = [0, 12, 25, 40, 60, 85][s];
  }
  return out;
}

/**
 * 슬롯 targetStar(1~5) 각성 시 필요한 뎅 및 잉여 보스 재료 목록 (SQL api_awaken_equipment_slot 1:1 일치)
 */
export function getSlotAwakeningCost(slot, targetStar = 1) {
  const cleanSlot = String(slot || '').trim().toLowerCase();
  if (!VALID_EQUIP_SLOT_SET.has(cleanSlot)) return null;
  const s = clampSafeInt(targetStar, 1, MAX_SLOT_AWAKEN_STAR);
  const idx = s - 1;
  const role = classifyAwakeningSlotRole(cleanSlot);

  const croniaCost =
    role === 'weapon'
      ? [75000, 135000, 225000, 350000, 525000][idx]
      : [60000, 110000, 180000, 280000, 420000][idx];

  const materials = [];
  const pushMat = (itemId, qty) => {
    if (qty > 0) materials.push({ itemId, qty });
  };

  if (role === 'weapon') {
    pushMat('hellfire_ember', [3, 5, 7, 10, 14][idx]);
    pushMat('star_iron', [2, 3, 5, 7, 10][idx]);
    pushMat('bound_abyss_crystal', [2, 3, 5, 7, 10][idx]);
    pushMat('black_wyrm_scale', [0, 0, 3, 5, 8][idx]);
    pushMat('archwyrm_flame_heart', [0, 0, 0, 1, 2][idx]);
  } else if (role === 'armor_core') {
    pushMat('ancient_dragon_relic', [2, 4, 6, 8, 11][idx]);
    pushMat('black_wyrm_scale', [2, 3, 5, 7, 10][idx]);
    pushMat('bound_abyss_crystal', [2, 3, 4, 6, 8][idx]);
    pushMat('archwyrm_flame_heart', [0, 0, 0, 1, 1][idx]);
  } else if (role === 'armor_aux') {
    pushMat('abyssal_bone_shard', [3, 5, 7, 9, 12][idx]);
    pushMat('hellfire_ember', [2, 3, 5, 7, 9][idx]);
    pushMat('star_iron', [1, 2, 3, 5, 7][idx]);
    pushMat('bound_abyss_crystal', [0, 0, 2, 4, 6][idx]);
    pushMat('archwyrm_flame_heart', [0, 0, 0, 0, 1][idx]);
  } else {
    pushMat('star_iron', [2, 3, 5, 7, 9][idx]);
    pushMat('ancient_dragon_relic', [2, 3, 4, 6, 8][idx]);
    pushMat('abyssal_bone_shard', [2, 3, 4, 6, 8][idx]);
    pushMat('black_wyrm_scale', [0, 0, 2, 4, 6][idx]);
    pushMat('archwyrm_flame_heart', [0, 0, 0, 0, 1][idx]);
  }

  return {
    slot: cleanSlot,
    role,
    targetStar: s,
    croniaCost,
    materials
  };
}

/**
 * 플레이어의 고대 유물 각인 + 공명 마일스톤 + 활성 착용 장비 각성 능력치를 통합 집계한다.
 */
export function computeAncientRelicAndAwakeningModifiers(
  rawState,
  equipment = null,
  itemsById = null
) {
  const clean = sanitizeAncientRelicState(rawState);
  let totalRelicRank = 0;
  let atk = 0;
  let def = 0;
  let bonusHp = 0;
  let bonusMp = 0;
  let critBonus = 0;
  let hitBonus = 0;
  let mpRegenBonus = 0;
  let undeadBonus = 0;
  let bossTelegraphReduction = 0;
  let croniaGainBonus = 0;

  for (const relicId of ANCIENT_RELIC_IDS) {
    const r = clean.relics[relicId] || 0;
    totalRelicRank += r;
    if (r > 0) {
      const b = resolveSingleRelicBonus(relicId, r);
      atk += b.atk;
      def += b.def;
      bonusHp += b.bonusHp;
      bonusMp += b.bonusMp;
      critBonus += b.critBonus;
      hitBonus += b.hitBonus;
      mpRegenBonus += b.mpRegenBonus;
      undeadBonus += b.undeadBonus;
      bossTelegraphReduction += b.bossTelegraphReduction;
    }
  }

  const unlockedMilestones = [];
  let nextMilestone = null;
  for (const ms of ANCIENT_RELIC_MILESTONES) {
    if (totalRelicRank >= ms.requiredTotalRank) {
      unlockedMilestones.push(ms);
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

  let totalAwakenedStars = 0;
  let activeAwakenedStars = 0;
  const equipMap = equipment && typeof equipment === 'object' ? equipment : {};

  for (const slot of EQUIPMENT_SLOT_ORDER) {
    const star = clean.slotAwakenings[slot] || 0;
    if (star <= 0) continue;
    totalAwakenedStars += star;
    const eqItem = equipMap[slot] || null;
    if (isHeroOrLegendEquipForAwakening(eqItem, itemsById)) {
      activeAwakenedStars += star;
      const sb = resolveSlotAwakeningBonus(slot, star);
      atk += sb.atk;
      def += sb.def;
      bonusHp += sb.bonusHp;
      bonusMp += sb.bonusMp;
      critBonus += sb.critBonus;
      hitBonus += sb.hitBonus;
    }
  }

  if (totalRelicRank === 0 && totalAwakenedStars === 0) {
    return ZERO_ANCIENT_RELIC_MODIFIERS;
  }

  const powerScoreBonus =
    totalRelicRank * RELIC_POWER_SCORE_PER_RANK +
    activeAwakenedStars * AWAKEN_POWER_SCORE_PER_ACTIVE_STAR;

  return {
    active: totalRelicRank > 0 || activeAwakenedStars > 0,
    totalRelicRank,
    maxTotalRelicRank: ANCIENT_RELIC_IDS.length * MAX_RELIC_RANK,
    totalAwakenedStars,
    activeAwakenedStars,
    maxAwakenedStars: EQUIPMENT_SLOT_ORDER.length * MAX_SLOT_AWAKEN_STAR,
    atk: Math.round(atk),
    def: Math.round(def),
    bonusHp: Math.round(bonusHp),
    bonusMp: Math.round(bonusMp),
    critBonus: round6(critBonus),
    hitBonus: round6(hitBonus),
    mpRegenBonus: Math.round(mpRegenBonus),
    undeadBonus: round6(undeadBonus),
    bossTelegraphReduction: round6(bossTelegraphReduction),
    croniaGainBonus: round6(croniaGainBonus),
    powerScoreBonus,
    unlockedMilestones,
    nextMilestone
  };
}

/**
 * 고대 유물 각인 가능 여부, 필요 초과 경험치·뎅·보스 재료 검증
 */
export function evaluateRelicImprint({
  relicId = '',
  player = null,
  itemsById = null
} = {}) {
  const cleanRelicId = String(relicId || '').trim();
  const spec = ANCIENT_RELICS_BY_ID[cleanRelicId] || null;
  if (!spec) {
    return {
      canImprint: false,
      code: 'INVALID_RELIC_ID',
      reason: '유효하지 않은 고대 유물입니다.'
    };
  }

  const level = Math.max(1, Math.floor(Number(player?.level) || 1));
  const relicState = sanitizeAncientRelicState(player?.ancientRelic ?? player?.ancient_relic);
  const currentRank = relicState.relics[cleanRelicId] || 0;

  if (currentRank >= MAX_RELIC_RANK) {
    return {
      canImprint: false,
      code: 'MAX_RELIC_RANK',
      reason: `[${spec.name}] 각인이 이미 최고 단계(${MAX_RELIC_RANK}단계)에 도달했습니다.`,
      relicId: cleanRelicId,
      spec,
      currentRank,
      targetRank: MAX_RELIC_RANK,
      availableExp: relicState.availableExp,
      expCost: 0,
      croniaCost: 0,
      currentCur: Math.max(0, Math.floor(Number(player?.cur ?? player?.gold ?? 0))),
      materialChecks: []
    };
  }

  const targetRank = currentRank + 1;
  const cost = getRelicImprintCost(cleanRelicId, targetRank);
  const currentCur = Math.max(0, Math.floor(Number(player?.cur ?? player?.gold ?? 0)));
  const consumables =
    player?.consumables && typeof player.consumables === 'object' ? player.consumables : {};

  const materialChecks = cost.materials.map((mat) => {
    const ownedQty = Math.max(0, Math.floor(Number(consumables[mat.itemId] || 0)));
    const itemName =
      itemsById?.[mat.itemId]?.name || DEFAULT_BOSS_MATERIAL_NAMES[mat.itemId] || mat.itemId;
    return {
      itemId: mat.itemId,
      name: itemName,
      requiredQty: mat.qty,
      ownedQty,
      sufficient: ownedQty >= mat.qty
    };
  });

  const shortOfLevel = level < ANCIENT_RELIC_UNLOCK_LEVEL;
  const shortOfExp = relicState.availableExp < cost.expCost;
  const shortOfCronia = currentCur < cost.croniaCost;
  const missingMat = materialChecks.find((m) => !m.sufficient) || null;

  let canImprint = true;
  let code = 'OK';
  let reason = '';

  if (shortOfLevel) {
    canImprint = false;
    code = 'LEVEL_TOO_LOW';
    reason = `Lv.${ANCIENT_RELIC_UNLOCK_LEVEL} 만렙 달성 후 고대 유물 각인이 해금됩니다. (현재 Lv.${level})`;
  } else if (shortOfExp) {
    canImprint = false;
    code = 'INSUFFICIENT_OVERFLOW_EXP';
    reason = `만렙 초과 경험치가 부족합니다. (보유 ${relicState.availableExp.toLocaleString()} / 필요 ${cost.expCost.toLocaleString()} EXP)`;
  } else if (missingMat) {
    canImprint = false;
    code = 'INSUFFICIENT_MATERIALS';
    reason = `각인 재료 [${missingMat.name}]이(가) 부족합니다. (보유 ${missingMat.ownedQty} / 필요 ${missingMat.requiredQty}개)`;
  } else if (shortOfCronia) {
    canImprint = false;
    code = 'INSUFFICIENT_CRONIA';
    reason = `각인 비용 뎅이 부족합니다. (보유 ${currentCur.toLocaleString()} / 필요 ${cost.croniaCost.toLocaleString()} 뎅)`;
  }

  return {
    canImprint,
    code,
    reason,
    relicId: cleanRelicId,
    spec,
    currentRank,
    targetRank,
    availableExp: relicState.availableExp,
    expCost: cost.expCost,
    shortOfExp,
    croniaCost: cost.croniaCost,
    currentCur,
    shortOfCronia,
    materialChecks,
    currentBonus: resolveSingleRelicBonus(cleanRelicId, currentRank),
    nextBonus: resolveSingleRelicBonus(cleanRelicId, targetRank)
  };
}

/**
 * 10-슬롯 장비 부위 각성 가능 여부, 착용 영웅·전설 강화 요구치 및 보스 재료 검증
 */
export function evaluateSlotAwakening({
  slot = '',
  player = null,
  itemsById = null
} = {}) {
  const cleanSlot = String(slot || '').trim().toLowerCase();
  if (!VALID_EQUIP_SLOT_SET.has(cleanSlot)) {
    return {
      canAwaken: false,
      code: 'INVALID_SLOT',
      reason: '유효하지 않은 장비 슬롯입니다.'
    };
  }

  const slotLabel = getEquipmentSlotLabel(cleanSlot);
  const level = Math.max(1, Math.floor(Number(player?.level) || 1));
  const relicState = sanitizeAncientRelicState(player?.ancientRelic ?? player?.ancient_relic);
  const currentStar = relicState.slotAwakenings[cleanSlot] || 0;
  const equippedItem = player?.equipment?.[cleanSlot] || null;
  const isResonant = isHeroOrLegendEquipForAwakening(equippedItem, itemsById);
  const equippedEnhance = equippedItem
    ? Math.max(0, Math.floor(Number(equippedItem.enchant ?? equippedItem.enhance ?? 0)))
    : 0;

  if (currentStar >= MAX_SLOT_AWAKEN_STAR) {
    return {
      canAwaken: false,
      code: 'MAX_AWAKEN_STAR',
      reason: `[${slotLabel}] 슬롯이 이미 최고 각성(★${MAX_SLOT_AWAKEN_STAR})에 도달했습니다.`,
      slot: cleanSlot,
      slotLabel,
      currentStar,
      targetStar: MAX_SLOT_AWAKEN_STAR,
      equippedItem,
      isResonant,
      equippedEnhance,
      requiredEnhance: 0,
      croniaCost: 0,
      currentCur: Math.max(0, Math.floor(Number(player?.cur ?? player?.gold ?? 0))),
      materialChecks: [],
      currentBonus: resolveSlotAwakeningBonus(cleanSlot, currentStar),
      nextBonus: resolveSlotAwakeningBonus(cleanSlot, currentStar)
    };
  }

  const targetStar = currentStar + 1;
  const cost = getSlotAwakeningCost(cleanSlot, targetStar);
  const requiredEnhance = resolveAwakeningRequiredEnhance(
    cleanSlot,
    targetStar,
    equippedItem,
    itemsById
  );
  const currentCur = Math.max(0, Math.floor(Number(player?.cur ?? player?.gold ?? 0)));
  const consumables =
    player?.consumables && typeof player.consumables === 'object' ? player.consumables : {};

  const materialChecks = cost.materials.map((mat) => {
    const ownedQty = Math.max(0, Math.floor(Number(consumables[mat.itemId] || 0)));
    const itemName =
      itemsById?.[mat.itemId]?.name || DEFAULT_BOSS_MATERIAL_NAMES[mat.itemId] || mat.itemId;
    return {
      itemId: mat.itemId,
      name: itemName,
      requiredQty: mat.qty,
      ownedQty,
      sufficient: ownedQty >= mat.qty
    };
  });

  const missingMat = materialChecks.find((m) => !m.sufficient) || null;
  const shortOfCronia = currentCur < cost.croniaCost;

  let canAwaken = true;
  let code = 'OK';
  let reason = '';

  if (level < ANCIENT_RELIC_UNLOCK_LEVEL) {
    canAwaken = false;
    code = 'LEVEL_TOO_LOW';
    reason = `Lv.${ANCIENT_RELIC_UNLOCK_LEVEL} 만렙 달성 후 장비 각성이 해금됩니다. (현재 Lv.${level})`;
  } else if (!equippedItem) {
    canAwaken = false;
    code = 'NO_EQUIPPED_ITEM';
    reason = `[${slotLabel}] 슬롯에 감정 완료된 영웅·전설 장비를 착용해야 각성할 수 있습니다.`;
  } else if (!isResonant) {
    canAwaken = false;
    code = 'RARITY_NOT_ELIGIBLE';
    reason = `[${slotLabel}] 슬롯에 감정 완료된 영웅 또는 전설 등급 장비를 착용해야 각성할 수 있습니다.`;
  } else if (equippedEnhance < requiredEnhance) {
    canAwaken = false;
    code = 'ENHANCE_TOO_LOW';
    reason = `★${targetStar} 각성을 위해 착용 장비 강화 +${requiredEnhance} 이상이 필요합니다. (현재 +${equippedEnhance})`;
  } else if (missingMat) {
    canAwaken = false;
    code = 'INSUFFICIENT_MATERIALS';
    reason = `각성 재료 [${missingMat.name}]이(가) 부족합니다. (보유 ${missingMat.ownedQty} / 필요 ${missingMat.requiredQty}개)`;
  } else if (shortOfCronia) {
    canAwaken = false;
    code = 'INSUFFICIENT_CRONIA';
    reason = `각성 비용 뎅이 부족합니다. (보유 ${currentCur.toLocaleString()} / 필요 ${cost.croniaCost.toLocaleString()} 뎅)`;
  }

  return {
    canAwaken,
    code,
    reason,
    slot: cleanSlot,
    slotLabel,
    role: cost.role,
    currentStar,
    targetStar,
    equippedItem,
    isResonant,
    equippedEnhance,
    requiredEnhance,
    croniaCost: cost.croniaCost,
    currentCur,
    shortOfCronia,
    materialChecks,
    currentBonus: resolveSlotAwakeningBonus(cleanSlot, currentStar),
    nextBonus: resolveSlotAwakeningBonus(cleanSlot, targetStar)
  };
}

export function formatAwakeningBonusSummary(bonus) {
  if (!bonus) return '보너스 없음';
  const parts = [];
  if (bonus.atk > 0) parts.push(`공격 +${bonus.atk}`);
  if (bonus.def > 0) parts.push(`방어 +${bonus.def}`);
  if (bonus.bonusHp > 0) parts.push(`HP +${bonus.bonusHp}`);
  if (bonus.bonusMp > 0) parts.push(`MP +${bonus.bonusMp}`);
  if (bonus.critBonus > 0) parts.push(`치명 +${Number((bonus.critBonus * 100).toFixed(1))}%p`);
  if (bonus.hitBonus > 0) parts.push(`명중 +${Number((bonus.hitBonus * 100).toFixed(1))}%p`);
  return parts.length > 0 ? parts.join(' · ') : '보너스 없음';
}

export function formatRelicBonusSummary(bonus) {
  if (!bonus) return '각인 전 (0단계)';
  const parts = [];
  if (bonus.atk > 0) parts.push(`공격 +${bonus.atk}`);
  if (bonus.def > 0) parts.push(`방어 +${bonus.def}`);
  if (bonus.bonusHp > 0) parts.push(`HP +${bonus.bonusHp}`);
  if (bonus.bonusMp > 0) parts.push(`MP +${bonus.bonusMp}`);
  if (bonus.critBonus > 0) parts.push(`치명 +${Number((bonus.critBonus * 100).toFixed(1))}%p`);
  if (bonus.hitBonus > 0) parts.push(`명중 +${Number((bonus.hitBonus * 100).toFixed(1))}%p`);
  if (bonus.undeadBonus > 0) parts.push(`언데드 +${Number((bonus.undeadBonus * 100).toFixed(1))}%`);
  if (bonus.mpRegenBonus > 0) parts.push(`MP회복 +${bonus.mpRegenBonus}`);
  if (bonus.bossTelegraphReduction > 0) {
    parts.push(`보스장판 -${Number((bonus.bossTelegraphReduction * 100).toFixed(1))}%`);
  }
  return parts.length > 0 ? parts.join(' · ') : '각인 전 (0단계)';
}

/**
 * [Phase C45] Lv.60 만렙 이후 고대 유물 각인 총합(1~40단계)을 '초월 등급(★T1~★T40)'으로 산출한다.
 * - 신규 DB 컬럼 추가 0건: 기존 characters.ancient_relic.relics 4대 유물 단계 합산에서 결정론 산출
 */
export function resolveTranscendenceRank(level = 1, rawAncientRelic = null) {
  const safeLv = Math.max(1, Math.floor(Number(level) || 1));
  const maxRank = ANCIENT_RELIC_IDS.length * MAX_RELIC_RANK; // 40
  const st = sanitizeAncientRelicState(rawAncientRelic);
  let rank = 0;
  for (const id of ANCIENT_RELIC_IDS) {
    rank += Math.max(0, Math.min(MAX_RELIC_RANK, Math.floor(Number(st.relics?.[id]) || 0)));
  }
  const active = safeLv >= MAX_LEVEL && rank > 0;
  return {
    active,
    level: safeLv,
    rank: active ? rank : 0,
    maxRank,
    badgeText: active ? `★T${rank}` : '',
    fullLabel: active ? `Lv.${safeLv} ★T${rank}` : `Lv.${safeLv}`
  };
}
