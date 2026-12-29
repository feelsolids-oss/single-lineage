/* ==========================================================================
   talents.js - 포인트 상한제 기반 직업별 3티어 특성 트리(Talent Tree) 순수 규칙 모듈
   - DOM / Canvas / 비결정적 API(Math.random, Date.now, performance.now) 의존 0건
   - 미투자(0포인트) 상태에서 파생 스탯 및 전투 수식 100% 항등원(보너스 0) 보장
   ========================================================================== */

import talentsDocDefault from '../../data/talents.json' with { type: 'json' };
import classesDocDefault from '../../data/classes.json' with { type: 'json' };
import itemsDocDefault from '../../data/items.json' with { type: 'json' };
import { MAX_LEVEL, calcClassBaseStatsAtLevel } from './levelCurve.js';

const TALENT_MAX_CHAR_LEVEL = MAX_LEVEL;

export const MAX_TALENT_POINTS = Number(talentsDocDefault?.maxTalentPoints) || 15;
export const TALENT_UNLOCK_START_LEVEL = Number(talentsDocDefault?.unlockStartLevel) || 4;
export const TALENT_LEVEL_STEP = Number(talentsDocDefault?.levelStep) || 2;

export const TIER2_REQUIRED_POINTS = 4;
export const TIER3_REQUIRED_POINTS = 8;

export const TALENT_RESPEC_BASE_COST = 300;
export const TALENT_RESPEC_PER_POINT_COST = 250;
export const TALENT_RESPEC_PER_LEVEL_COST = 40;

export const ZERO_TALENT_MODIFIERS = Object.freeze({
  bonusAtk: 0,
  bonusDef: 0,
  bonusHp: 0,
  bonusMp: 0,
  critBonus: 0,
  hitBonus: 0,
  doubleHitBonus: 0,
  atkSpeedBonus: 0,
  moveSpeedBonus: 0,
  skillDamageBonus: 0,
  potionHealBonus: 0,
  bossDamageReduction: 0,
  telegraphDamageReduction: 0
});

function round6(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || Math.abs(n) < 1e-9) return 0;
  return Math.round(n * 1e6) / 1e6;
}

function buildCatalogFromDoc(doc = talentsDocDefault) {
  const src = doc && typeof doc === 'object' ? doc : talentsDocDefault;
  const maxTalentPoints =
    Number.isInteger(src.maxTalentPoints) && src.maxTalentPoints > 0
      ? src.maxTalentPoints
      : MAX_TALENT_POINTS;
  const unlockStartLevel =
    Number.isInteger(src.unlockStartLevel) && src.unlockStartLevel > 0
      ? src.unlockStartLevel
      : TALENT_UNLOCK_START_LEVEL;
  const levelStep =
    Number.isInteger(src.levelStep) && src.levelStep > 0
      ? src.levelStep
      : TALENT_LEVEL_STEP;

  const treesByClass = {};
  const nodesById = {};
  const rawTrees = Array.isArray(src.trees)
    ? src.trees
    : src.trees && typeof src.trees === 'object'
      ? Object.values(src.trees)
      : [];

  for (const tree of rawTrees) {
    if (!tree || typeof tree !== 'object' || typeof tree.classId !== 'string') continue;
    const nodes = Array.isArray(tree.nodes)
      ? tree.nodes
          .filter((n) => n && typeof n === 'object' && typeof n.id === 'string')
          .map((n) => ({
            ...n,
            classId: tree.classId,
            tier: Number(n.tier) || 1,
            maxRank: Math.max(1, Math.floor(Number(n.maxRank) || 1)),
            requiredTreePoints: Math.max(0, Math.floor(Number(n.requiredTreePoints) || 0)),
            requiresTalentId: n.requiresTalentId || null,
            requiresTalentRank: n.requiresTalentId
              ? Math.max(1, Math.floor(Number(n.requiresTalentRank) || 1))
              : 0,
            effectsPerRank:
              n.effectsPerRank && typeof n.effectsPerRank === 'object'
                ? { ...n.effectsPerRank }
                : {}
          }))
      : [];

    treesByClass[tree.classId] = {
      id: tree.classId,
      classId: tree.classId,
      name: tree.name || `${tree.classId} 특성`,
      nodes
    };
    for (const node of nodes) {
      nodesById[node.id] = node;
    }
  }

  return {
    maxTalentPoints,
    unlockStartLevel,
    levelStep,
    treesByClass,
    nodesById
  };
}

const DEFAULT_TALENT_CATALOG = buildCatalogFromDoc(talentsDocDefault);

const DEFAULT_CLASSES_BY_ID = Object.fromEntries(
  (classesDocDefault?.classes || []).map((c) => [c.id, c])
);
const DEFAULT_EQUIP_BY_ID = Object.fromEntries(
  (itemsDocDefault?.items || [])
    .filter((it) => it && it.stackable === false)
    .map((it) => [it.id, it])
);

function resolveCatalog(catalogOrTrees) {
  if (!catalogOrTrees) return DEFAULT_TALENT_CATALOG;
  if (catalogOrTrees.treesByClass && catalogOrTrees.nodesById) {
    return catalogOrTrees;
  }
  if (Array.isArray(catalogOrTrees.trees)) {
    return buildCatalogFromDoc(catalogOrTrees);
  }
  if (typeof catalogOrTrees === 'object') {
    const looksLikeTreesMap = Object.values(catalogOrTrees).some(
      (v) => v && typeof v === 'object' && Array.isArray(v.nodes)
    );
    if (looksLikeTreesMap) {
      return buildCatalogFromDoc({
        maxTalentPoints: MAX_TALENT_POINTS,
        unlockStartLevel: TALENT_UNLOCK_START_LEVEL,
        levelStep: TALENT_LEVEL_STEP,
        trees: Object.values(catalogOrTrees)
      });
    }
  }
  return DEFAULT_TALENT_CATALOG;
}

function calcEnchantHpBonus(equipCategory, enchantLv) {
  const maxEnhance = Number(itemsDocDefault?.enhanceRules?.maxEnhance) || 30;
  const lv = Math.max(0, Math.min(maxEnhance, Math.floor(Number(enchantLv) || 0)));
  if (equipCategory === 'weapon') {
    const gambleSteps = Math.max(0, Math.min(lv, 9) - 6);
    const sprintSteps = Math.max(0, lv - 9);
    const gHp = Number(itemsDocDefault?.enhanceRules?.growth?.weapon?.gamble?.hp ?? 20);
    const sHp = Number(itemsDocDefault?.enhanceRules?.growth?.weapon?.sprint?.hp ?? 24);
    return gambleSteps * gHp + sprintSteps * sHp;
  }
  const safeSteps = Math.min(lv, 4);
  const gambleSteps = Math.max(0, Math.min(lv, 9) - 4);
  const sprintSteps = Math.max(0, lv - 9);
  const safeHp = Number(itemsDocDefault?.enhanceRules?.growth?.armor?.safe?.hp ?? 14);
  const gHp = Number(itemsDocDefault?.enhanceRules?.growth?.armor?.gamble?.hp ?? 14);
  const sHp = Number(itemsDocDefault?.enhanceRules?.growth?.armor?.sprint?.hp ?? 18);
  return safeSteps * safeHp + gambleSteps * gHp + sprintSteps * sHp;
}

function estimateUntalentedMaxCaps(player) {
  const cls = DEFAULT_CLASSES_BY_ID[player?.classId];
  const lv = Math.max(
    1,
    Math.min(TALENT_MAX_CHAR_LEVEL, Math.floor(Number(player?.level) || 1))
  );

  if (!cls) {
    return null;
  }

  const baseStats = calcClassBaseStatsAtLevel(cls, lv);
  let maxHp = baseStats.maxHp;
  let maxMp = baseStats.maxMp;

  if (player?.equipment && typeof player.equipment === 'object') {
    for (const inst of Object.values(player.equipment)) {
      if (!inst || typeof inst !== 'object') continue;
      const tplId = inst.templateId || inst.itemId || inst.id;
      const tpl = DEFAULT_EQUIP_BY_ID[tplId];
      const cat =
        inst.equipCategory ||
        tpl?.equipCategory ||
        ((inst.slot || tpl?.slot) === 'weapon' ? 'weapon' : 'armor');
      const bonusHp = Number(tpl?.bonusHp ?? inst.bonusHp ?? 0) || 0;
      const bonusMp = Number(tpl?.bonusMp ?? inst.bonusMp ?? 0) || 0;
      maxHp += bonusHp + calcEnchantHpBonus(cat, inst.enchant ?? inst.enhance ?? 0);
      maxMp += bonusMp;
    }
  }

  return {
    maxHp: Math.max(1, maxHp),
    maxMp: Math.max(0, maxMp)
  };
}

export function getEarnedTalentPoints(level, catalog = null) {
  const cat = resolveCatalog(catalog);
  const lv = Math.max(
    1,
    Math.min(TALENT_MAX_CHAR_LEVEL, Math.floor(Number(level) || 1))
  );
  if (lv < cat.unlockStartLevel) return 0;
  const raw = Math.floor((lv - cat.unlockStartLevel) / cat.levelStep) + 1;
  return Math.max(0, Math.min(cat.maxTalentPoints, raw));
}

export function getClassTalentTree(classId, catalog = null) {
  const cat = resolveCatalog(catalog);
  if (!classId || typeof classId !== 'string') return null;
  return cat.treesByClass[classId] || null;
}

export function sanitizePlayerTalents(playerOrState, catalog = null) {
  if (!playerOrState || typeof playerOrState !== 'object' || Array.isArray(playerOrState)) {
    return {};
  }
  const cat = resolveCatalog(catalog);
  const classId = String(playerOrState.classId || playerOrState.class_id || '').trim();
  const tree = cat.treesByClass[classId];
  if (!tree || !Array.isArray(tree.nodes)) {
    return {};
  }

  const rawTalents = playerOrState.talents;
  if (!rawTalents || typeof rawTalents !== 'object' || Array.isArray(rawTalents)) {
    return {};
  }

  const allowedPoints = hasExplicitLevel(playerOrState)
    ? Math.min(cat.maxTalentPoints, getEarnedTalentPoints(playerOrState.level, cat))
    : cat.maxTalentPoints;

  if (allowedPoints <= 0) {
    return {};
  }

  // 티어 오름차순(Tier 1 -> Tier 2 -> Tier 3) 및 선언 순서 기준으로 선행 조건과 상한을 결정론적으로 정화
  const orderedNodes = tree.nodes
    .map((node, idx) => ({ node, idx }))
    .sort((a, b) => a.node.tier - b.node.tier || a.idx - b.idx)
    .map((entry) => entry.node);

  const clean = {};
  let acceptedTotal = 0;

  for (const node of orderedNodes) {
    const remaining = allowedPoints - acceptedTotal;
    if (remaining <= 0) break;

    const rawVal = rawTalents[node.id];
    const num = Number(rawVal);
    if (!Number.isFinite(num) || num <= 0) continue;
    const rankInt = Math.floor(num);
    if (rankInt <= 0) continue;

    if (acceptedTotal < node.requiredTreePoints) continue;
    if (node.requiresTalentId) {
      const prereqRank = clean[node.requiresTalentId] || 0;
      if (prereqRank < (node.requiresTalentRank || 1)) continue;
    }

    const finalRank = Math.min(rankInt, node.maxRank, remaining);
    if (finalRank > 0) {
      clean[node.id] = finalRank;
      acceptedTotal += finalRank;
    }
  }

  return clean;
}

function hasExplicitLevel(obj) {
  return Boolean(obj && obj.level !== undefined && obj.level !== null && Number.isFinite(Number(obj.level)));
}

export function getAllocatedTalentPoints(playerOrTalents, catalog = null) {
  if (!playerOrTalents || typeof playerOrTalents !== 'object' || Array.isArray(playerOrTalents)) {
    return 0;
  }
  if ('classId' in playerOrTalents || 'class_id' in playerOrTalents || 'talents' in playerOrTalents) {
    const clean = sanitizePlayerTalents(playerOrTalents, catalog);
    return Object.values(clean).reduce((acc, r) => acc + r, 0);
  }
  let sum = 0;
  for (const val of Object.values(playerOrTalents)) {
    const n = Math.floor(Number(val) || 0);
    if (n > 0) sum += n;
  }
  return sum;
}

export function getAvailableTalentPoints(player, catalog = null) {
  if (!player || typeof player !== 'object') return 0;
  const cat = resolveCatalog(catalog);
  const earned = getEarnedTalentPoints(player.level, cat);
  const allocated = getAllocatedTalentPoints(player, cat);
  return Math.max(0, Math.min(cat.maxTalentPoints, earned) - allocated);
}

export function computeTalentModifiers(player, catalog = null) {
  if (
    !player ||
    typeof player !== 'object' ||
    !player.talents ||
    typeof player.talents !== 'object' ||
    Array.isArray(player.talents)
  ) {
    return { ...ZERO_TALENT_MODIFIERS };
  }

  const rawKeys = Object.keys(player.talents);
  if (rawKeys.length === 0) {
    return { ...ZERO_TALENT_MODIFIERS };
  }

  const cat = resolveCatalog(catalog);
  const clean = sanitizePlayerTalents(player, cat);
  const cleanEntries = Object.entries(clean);
  if (cleanEntries.length === 0) {
    return { ...ZERO_TALENT_MODIFIERS };
  }

  const acc = { ...ZERO_TALENT_MODIFIERS };
  for (const [talentId, rank] of cleanEntries) {
    const node = cat.nodesById[talentId];
    if (!node || !node.effectsPerRank) continue;
    for (const [key, perRankVal] of Object.entries(node.effectsPerRank)) {
      if (!(key in acc)) continue;
      const num = Number(perRankVal);
      if (Number.isFinite(num) && num > 0) {
        acc[key] += num * rank;
      }
    }
  }

  return {
    bonusAtk: Math.max(0, Math.round(acc.bonusAtk)),
    bonusDef: Math.max(0, Math.round(acc.bonusDef)),
    bonusHp: Math.max(0, Math.round(acc.bonusHp)),
    bonusMp: Math.max(0, Math.round(acc.bonusMp)),
    critBonus: round6(Math.min(0.25, Math.max(0, acc.critBonus))),
    hitBonus: round6(Math.min(0.15, Math.max(0, acc.hitBonus))),
    doubleHitBonus: round6(Math.min(0.2, Math.max(0, acc.doubleHitBonus))),
    atkSpeedBonus: round6(Math.min(0.25, Math.max(0, acc.atkSpeedBonus))),
    moveSpeedBonus: round6(Math.min(0.2, Math.max(0, acc.moveSpeedBonus))),
    skillDamageBonus: round6(Math.min(0.35, Math.max(0, acc.skillDamageBonus))),
    potionHealBonus: round6(Math.min(0.5, Math.max(0, acc.potionHealBonus))),
    bossDamageReduction: round6(Math.min(0.35, Math.max(0, acc.bossDamageReduction))),
    telegraphDamageReduction: round6(Math.min(0.45, Math.max(0, acc.telegraphDamageReduction)))
  };
}

import {
  ALIGNMENT_DEFAULT,
  getAlignmentPotionHealBonusRate
} from './alignment.js';

export function calcPotionHealAmount(
  baseHeal,
  talentModifiers = null,
  alignmentScore = ALIGNMENT_DEFAULT
) {
  const base = Math.max(0, Number(baseHeal) || 0);
  if (base <= 0) return 0;
  const talentBonus = Math.max(0, Number(talentModifiers?.potionHealBonus) || 0);
  const alignBonus = Math.max(0, getAlignmentPotionHealBonusRate(alignmentScore));
  if (talentBonus <= 0 && alignBonus <= 0) return Math.round(base);
  return Math.max(1, Math.round(base * (1 + talentBonus) * (1 + alignBonus)));
}

export function applyTalentDamageReduction(
  rawDamage,
  talentModifiers = null,
  { isBoss = false, isTelegraph = false } = {}
) {
  const base = Math.max(1, Math.round(Number(rawDamage) || 1));
  if (!talentModifiers || (!isBoss && !isTelegraph)) return base;
  const bossRed = isBoss ? Math.max(0, Number(talentModifiers.bossDamageReduction) || 0) : 0;
  const tgRed = isTelegraph
    ? Math.max(0, Number(talentModifiers.telegraphDamageReduction) || 0)
    : 0;
  const totalRed = Math.min(0.5, bossRed + tgRed);
  if (totalRed <= 0) return base;
  return Math.max(1, Math.round(base * (1 - totalRed)));
}

export function canAllocateTalent(player, talentId, catalog = null) {
  if (!player || typeof player !== 'object') {
    return { ok: false, code: 'INVALID_PLAYER' };
  }
  if (typeof talentId !== 'string' || talentId.trim().length === 0) {
    return { ok: false, code: 'INVALID_TALENT_ID' };
  }

  const cat = resolveCatalog(catalog);
  const node = cat.nodesById[talentId];
  if (!node) {
    return { ok: false, code: 'UNKNOWN_TALENT', talentId };
  }

  const classId = String(player.classId || player.class_id || '').trim();
  if (node.classId !== classId) {
    return {
      ok: false,
      code: 'CLASS_MISMATCH',
      talentId,
      requiredClassId: node.classId,
      playerClassId: classId
    };
  }

  const clean = sanitizePlayerTalents(player, cat);
  const currentRank = clean[talentId] || 0;
  const allocatedPoints = Object.values(clean).reduce((a, b) => a + b, 0);
  const earnedPoints = getEarnedTalentPoints(player.level, cat);
  const availablePoints = Math.max(0, Math.min(cat.maxTalentPoints, earnedPoints) - allocatedPoints);

  if (currentRank >= node.maxRank) {
    return {
      ok: false,
      code: 'MAX_RANK_REACHED',
      talentId,
      currentRank,
      maxRank: node.maxRank
    };
  }

  if (availablePoints <= 0 || allocatedPoints >= cat.maxTalentPoints) {
    return {
      ok: false,
      code: 'NO_TALENT_POINTS',
      talentId,
      earnedPoints,
      allocatedPoints,
      availablePoints: 0,
      maxTalentPoints: cat.maxTalentPoints
    };
  }

  if (allocatedPoints < node.requiredTreePoints) {
    return {
      ok: false,
      code: 'TIER_LOCKED_POINTS',
      talentId,
      tier: node.tier,
      requiredTreePoints: node.requiredTreePoints,
      allocatedPoints
    };
  }

  if (node.requiresTalentId) {
    const prereqRank = clean[node.requiresTalentId] || 0;
    const reqRank = node.requiresTalentRank || 1;
    if (prereqRank < reqRank) {
      return {
        ok: false,
        code: 'PREREQ_TALENT_LOCKED',
        talentId,
        requiresTalentId: node.requiresTalentId,
        requiresTalentRank: reqRank,
        currentPrereqRank: prereqRank
      };
    }
  }

  return {
    ok: true,
    code: 'OK',
    talentId,
    node,
    currentRank,
    nextRank: currentRank + 1,
    maxRank: node.maxRank,
    earnedPoints,
    allocatedPoints,
    availablePoints
  };
}

export function allocateTalent(player, talentId, catalog = null) {
  const check = canAllocateTalent(player, talentId, catalog);
  if (!check.ok) {
    return check;
  }

  const cat = resolveCatalog(catalog);
  const clean = sanitizePlayerTalents(player, cat);
  clean[talentId] = check.nextRank;
  player.talents = clean;

  const modifiers = computeTalentModifiers(player, cat);
  return {
    ok: true,
    code: 'OK',
    talentId,
    node: check.node,
    previousRank: check.currentRank,
    newRank: check.nextRank,
    maxRank: check.maxRank,
    earnedPoints: check.earnedPoints,
    allocatedPoints: check.allocatedPoints + 1,
    availablePoints: check.availablePoints - 1,
    modifiers
  };
}

export function calcTalentRespecCost(player, catalog = null) {
  if (!player || typeof player !== 'object') return 0;
  const cat = resolveCatalog(catalog);
  const allocated = getAllocatedTalentPoints(player, cat);
  if (allocated <= 0) return 0;
  const lv = Math.max(
    1,
    Math.min(TALENT_MAX_CHAR_LEVEL, Math.floor(Number(player.level) || 1))
  );
  const raw =
    TALENT_RESPEC_BASE_COST +
    allocated * TALENT_RESPEC_PER_POINT_COST +
    lv * TALENT_RESPEC_PER_LEVEL_COST;
  return Math.max(10, Math.round(raw / 10) * 10);
}

export function resetTalents(player, catalog = null) {
  if (!player || typeof player !== 'object') {
    return { ok: false, code: 'INVALID_PLAYER' };
  }

  const cat = resolveCatalog(catalog);
  const cleanBefore = sanitizePlayerTalents(player, cat);
  const allocated = Object.values(cleanBefore).reduce((a, b) => a + b, 0);
  const earned = getEarnedTalentPoints(player.level, cat);

  if (allocated <= 0) {
    player.talents = {};
    return {
      ok: false,
      code: 'NO_TALENTS_ALLOCATED',
      cost: 0,
      refundedPoints: 0,
      availablePoints: earned
    };
  }

  const cost = calcTalentRespecCost(player, cat);
  const curBalance = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)));
  if (curBalance < cost) {
    return {
      ok: false,
      code: 'INSUFFICIENT_CURRENCY',
      cost,
      balance: curBalance,
      allocatedPoints: allocated
    };
  }

  const prevModifiers = computeTalentModifiers(player, cat);
  const remainingCurrency = curBalance - cost;
  player.cur = remainingCurrency;
  player.gold = remainingCurrency;
  player.talents = {};

  // 최대 HP/MP 특성 해제로 상한이 줄어든 경우 현재 HP/MP 안전 클램핑 (생존 중이면 최소 1 보장)
  const hasExplicitMaxHp = typeof player.maxHp === 'number' && Number.isFinite(player.maxHp);
  const hasExplicitMaxMp = typeof player.maxMp === 'number' && Number.isFinite(player.maxMp);
  const untalentedCaps = estimateUntalentedMaxCaps(player);

  let newMaxHp = null;
  if (hasExplicitMaxHp && !player.equipment) {
    newMaxHp = Math.max(1, Math.round(player.maxHp - prevModifiers.bonusHp));
  } else if (untalentedCaps) {
    newMaxHp = untalentedCaps.maxHp;
  } else if (hasExplicitMaxHp) {
    newMaxHp = Math.max(1, Math.round(player.maxHp - prevModifiers.bonusHp));
  }

  let newMaxMp = null;
  if (hasExplicitMaxMp && !player.equipment) {
    newMaxMp = Math.max(0, Math.round(player.maxMp - prevModifiers.bonusMp));
  } else if (untalentedCaps) {
    newMaxMp = untalentedCaps.maxMp;
  } else if (hasExplicitMaxMp) {
    newMaxMp = Math.max(0, Math.round(player.maxMp - prevModifiers.bonusMp));
  }

  if (newMaxHp !== null) {
    if (hasExplicitMaxHp) {
      player.maxHp = newMaxHp;
    }
    if (typeof player.hp === 'number' && Number.isFinite(player.hp)) {
      player.hp = player.hp > 0 ? Math.max(1, Math.min(player.hp, newMaxHp)) : 0;
    }
  }

  if (newMaxMp !== null) {
    if (hasExplicitMaxMp) {
      player.maxMp = newMaxMp;
    }
    if (typeof player.mp === 'number' && Number.isFinite(player.mp)) {
      player.mp = Math.max(0, Math.min(player.mp, newMaxMp));
    }
  }

  return {
    ok: true,
    code: 'OK',
    cost,
    remainingCurrency,
    refundedPoints: allocated,
    earnedPoints: earned,
    allocatedPoints: 0,
    availablePoints: earned,
    newMaxHp,
    newMaxMp,
    hp: player.hp,
    mp: player.mp,
    modifiers: { ...ZERO_TALENT_MODIFIERS }
  };
}

export function getTalentTreeState(player, catalog = null) {
  const cat = resolveCatalog(catalog);
  const classId = String(player?.classId || player?.class_id || 'knight').trim();
  const tree = cat.treesByClass[classId] || null;
  const clean = sanitizePlayerTalents(player, cat);
  const earnedPoints = getEarnedTalentPoints(player?.level, cat);
  const allocatedPoints = Object.values(clean).reduce((a, b) => a + b, 0);
  const availablePoints = Math.max(0, Math.min(cat.maxTalentPoints, earnedPoints) - allocatedPoints);
  const respecCost = calcTalentRespecCost(player, cat);
  const curBalance = Math.max(0, Math.floor(Number(player?.cur ?? player?.gold ?? 0)));

  const nodes = (tree?.nodes || []).map((node) => {
    const rank = clean[node.id] || 0;
    const tierUnlocked = allocatedPoints >= node.requiredTreePoints;
    const prereqUnlocked = node.requiresTalentId
      ? (clean[node.requiresTalentId] || 0) >= (node.requiresTalentRank || 1)
      : true;
    const check = canAllocateTalent(player, node.id, cat);
    return {
      ...node,
      rank,
      unlocked: tierUnlocked && prereqUnlocked,
      canAllocate: check.ok,
      lockReason: check.ok ? null : check.code
    };
  });

  return {
    classId,
    treeName: tree?.name || '',
    level: Math.max(1, Math.min(TALENT_MAX_CHAR_LEVEL, Math.floor(Number(player?.level) || 1))),
    maxTalentPoints: cat.maxTalentPoints,
    earnedPoints,
    allocatedPoints,
    availablePoints,
    respecCost,
    canRespec: allocatedPoints > 0 && curBalance >= respecCost,
    modifiers: computeTalentModifiers(player, cat),
    nodes
  };
}
