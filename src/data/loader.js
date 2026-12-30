/* ==========================================================================
   loader.js - 발트라 연대기 통합 콘텐츠 로더
   - 5대 JSON(items, classes, drops, monsters, maps) 스키마·중복·교차참조 검증
   - 불량 항목 발견 시 크래시 없이 경고 출력 후 건너뛰고 엔진 런타임 구조로 변환
   ========================================================================== */

import itemsDocDefault from '../../data/items.json' with { type: 'json' };
import classesDocDefault from '../../data/classes.json' with { type: 'json' };
import dropsDocDefault from '../../data/drops.json' with { type: 'json' };
import monstersDocDefault from '../../data/monsters.json' with { type: 'json' };
import mapsDocDefault from '../../data/maps.json' with { type: 'json' };
import talentsDocDefault from '../../data/talents.json' with { type: 'json' };

import {
  validateItemsDoc,
  validateClassesDoc,
  validateDropsDoc,
  validateMonstersDoc,
  validateMapsDoc,
  validateTalentsDoc
} from './schema.js';
import { createContentRegistry } from './registry.js';
import { buildMapFromDefinition } from '../world/mapGen.js';
import {
  MAX_LEVEL,
  normalizeEnhanceRules,
  normalizeLevelGrowthRules
} from '../core/rules.js';

export const DEFAULT_CONTENT_DOCS = Object.freeze({
  items: itemsDocDefault,
  classes: classesDocDefault,
  drops: dropsDocDefault,
  monsters: monstersDocDefault,
  maps: mapsDocDefault,
  talents: talentsDocDefault
});

export const GRADE_TO_RARITY = Object.freeze({
  common: 'common',
  rare: 'rare',
  unique: 'hero',
  legendary: 'legend'
});

const VALID_RUNTIME_EQUIP_SLOTS = new Set([
  'weapon',
  'sub',
  'helm',
  'armor',
  'cloak',
  'gloves',
  'boots',
  'ring',
  'ring1',
  'ring2',
  'necklace'
]);

export function loadAllContent(
  docs = DEFAULT_CONTENT_DOCS,
  { logger = console.warn } = {}
) {
  const emit = typeof logger === 'function' ? logger : null;
  const sourceDocs = {
    ...DEFAULT_CONTENT_DOCS,
    ...(docs || {})
  };

  const rItems = validateItemsDoc(sourceDocs.items, {
    file: 'data/items.json',
    logger
  });
  const rClasses = validateClassesDoc(sourceDocs.classes, {
    file: 'data/classes.json',
    logger
  });
  const rDrops = validateDropsDoc(sourceDocs.drops, {
    file: 'data/drops.json',
    logger
  });
  const rMonsters = validateMonstersDoc(sourceDocs.monsters, {
    file: 'data/monsters.json',
    logger
  });
  const rMaps = validateMapsDoc(sourceDocs.maps, {
    file: 'data/maps.json',
    logger
  });
  const rTalents =
    sourceDocs.talents !== undefined
      ? validateTalentsDoc(sourceDocs.talents, {
          file: 'data/talents.json',
          logger
        })
      : { ok: true, valid: [], errors: [] };

  const registry = createContentRegistry({ logger });
  registry.registerAll('items', rItems.valid);
  registry.registerAll('classes', rClasses.valid);
  registry.registerAll('drops', rDrops.valid);
  registry.registerAll('monsters', rMonsters.valid);
  registry.registerAll('maps', rMaps.valid);
  if (rTalents.valid.length > 0) {
    registry.registerAll('talents', rTalents.valid);
  }
  if (Array.isArray(rItems.companions) && rItems.companions.length > 0) {
    registry.registerCompanions(rItems.companions);
  }

  const crossRef = registry.validateCrossReferences();
  if (!crossRef.ok && emit) {
    for (const err of crossRef.errors) {
      emit(`[ContentLoader] Cross-reference error (${err.domain}.${err.id}): ${err.message}`);
    }
  }

  const errors = [
    ...rItems.errors,
    ...rClasses.errors,
    ...rDrops.errors,
    ...rMonsters.errors,
    ...rMaps.errors,
    ...rTalents.errors,
    ...registry.getDuplicateErrors(),
    ...crossRef.errors
  ];

  const ITEMS = {};
  const MATERIALS = {};
  const CONSUMABLES = {};
  const EQUIP_TEMPLATES = {};
  const SKILL_TOMES = {};
  const SKILL_TOMES_BY_SKILL_ID = {};
  const COMPANION_CONTRACTS = {};
  const COMPANION_CONTRACTS_BY_COMPANION_ID = {};

  for (const item of registry.getAll('items')) {
    const rarity = item.rarity || GRADE_TO_RARITY[item.grade] || 'common';
    const iconType = item.iconType || item.sprite;

    if (item.stackable === true) {
      const normalized = {
        ...item,
        bound: Boolean(item.bound),
        rarity,
        iconType,
        healHp: Number(item.healHp ?? item.heal ?? 0),
        shortName: item.shortName || item.name,
        kind: item.kind || (item.slot === 'material' ? 'material' : 'misc'),
        vsTags: item.vsTags ? { ...item.vsTags } : undefined
      };
      ITEMS[item.id] = normalized;
      if (item.slot === 'consumable' || item.slot === 'material') {
        CONSUMABLES[item.id] = normalized;
      }
      if (item.slot === 'material') {
        MATERIALS[item.id] = normalized;
      }
      if (normalized.kind === 'skill_tome') {
        SKILL_TOMES[item.id] = normalized;
        if (normalized.skillId) {
          SKILL_TOMES_BY_SKILL_ID[normalized.skillId] = normalized;
        }
      }
      if (normalized.kind === 'companion_contract') {
        COMPANION_CONTRACTS[item.id] = normalized;
        if (normalized.companionId) {
          COMPANION_CONTRACTS_BY_COMPANION_ID[normalized.companionId] = normalized;
        }
      }
    } else {
      const resolvedSlot =
        item.equipSlot ||
        (VALID_RUNTIME_EQUIP_SLOTS.has(item.slot) ? item.slot : 'sub');
      const normalized = {
        ...item,
        bound: Boolean(item.bound),
        volatile: Boolean(item.volatile),
        safeEnhance: Number.isInteger(item.safeEnhance) ? item.safeEnhance : undefined,
        templateId: item.id,
        slot: resolvedSlot,
        equipCategory:
          item.equipCategory || (resolvedSlot === 'weapon' ? 'weapon' : 'armor'),
        rarity,
        iconType,
        atk: Number(item.atk ?? 0),
        def: Number(item.def ?? 0),
        bonusHp: Number(item.bonusHp ?? 0),
        bonusMp: Number(item.bonusMp ?? 0),
        critBonus: Number(item.critBonus ?? 0),
        hitBonus: Number(item.hitBonus ?? 0),
        vsTags: item.vsTags ? { ...item.vsTags } : undefined,
        classes: Array.isArray(item.classes)
          ? [...item.classes]
          : ['knight', 'elf', 'wizard', 'dark']
      };
      ITEMS[item.id] = normalized;
      EQUIP_TEMPLATES[item.id] = normalized;
    }
  }

  const allValidItems = registry.getAll('items');
  const SHOP_CATALOG = {
    consumables: allValidItems
      .filter((item) => item.shopCategory === 'consumables')
      .map((item) => item.id),
    equipment: allValidItems
      .filter((item) => item.shopCategory === 'equipment')
      .map((item) => item.id)
  };

  const CLASSES = {};
  const SKILLS = {};
  for (const cls of registry.getAll('classes')) {
    const rawTree =
      Array.isArray(cls.skillTree) && cls.skillTree.length > 0
        ? cls.skillTree
        : [cls.primarySkill, cls.secondarySkill].filter((s) => s && typeof s === 'object');
    const normalizedTree = rawTree
      .map((sk) => ({
        ...sk,
        classId: cls.id,
        unlockLevel: Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(sk.unlockLevel) || 1))),
        unlockType: sk.unlockType === 'tome' ? 'tome' : 'level',
        requiredTomeId: sk.unlockType === 'tome' ? String(sk.requiredTomeId || '') : null,
        isBasicReplace: Boolean(sk.isBasicReplace),
        vsTags: sk.vsTags ? { ...sk.vsTags } : undefined
      }))
      .sort((a, b) => a.unlockLevel - b.unlockLevel || String(a.id).localeCompare(String(b.id)));
    const skillsById = {};
    for (const sk of normalizedTree) {
      skillsById[sk.id] = sk;
      SKILLS[sk.id] = sk;
    }

    CLASSES[cls.id] = {
      ...cls,
      primarySkill: cls.primarySkill
        ? {
            ...cls.primarySkill,
            vsTags: cls.primarySkill.vsTags ? { ...cls.primarySkill.vsTags } : undefined
          }
        : cls.primarySkill,
      secondarySkill: cls.secondarySkill
        ? {
            ...cls.secondarySkill,
            vsTags: cls.secondarySkill.vsTags ? { ...cls.secondarySkill.vsTags } : undefined
          }
        : cls.secondarySkill,
      skillTree: normalizedTree,
      skillsById,
      hpPerLv: Number(cls.hpPerLv ?? cls.growth?.hpPerLevel ?? 20),
      mpPerLv: Number(cls.mpPerLv ?? cls.growth?.mpPerLevel ?? 6),
      atkPerLv: Number(cls.atkPerLv ?? cls.growth?.atkPerLevel ?? 3),
      defPerLv: Number(cls.defPerLv ?? cls.growth?.defPerLevel ?? 0.8)
    };
  }

  const DROP_TABLES = {};
  for (const [tableId, entries] of Object.entries(registry.getMap('drops'))) {
    DROP_TABLES[tableId] = Array.isArray(entries)
      ? entries.map((entry) => ({ ...entry }))
      : [];
  }

  const MONSTERS = {};
  for (const mob of registry.getAll('monsters')) {
    const table = DROP_TABLES[mob.dropTable] || [];
    const curRow = table.find((entry) => entry.itemId === 'cur');
    const goldMin = Number(curRow?.min ?? mob.goldMin ?? 0);
    const goldMax = Number(curRow?.max ?? mob.goldMax ?? goldMin);

    const drops = table
      .filter((entry) => entry.itemId !== 'cur' && Boolean(ITEMS[entry.itemId]))
      .map((entry) => {
        const isEquip = Boolean(EQUIP_TEMPLATES[entry.itemId]);
        if (isEquip) {
          return {
            kind: 'equip',
            id: entry.itemId,
            equipId: entry.itemId,
            min: entry.min,
            max: entry.max,
            chance: entry.chance
          };
        }
        return {
          kind: 'consumable',
          id: entry.itemId,
          itemId: entry.itemId,
          min: entry.min,
          max: entry.max,
          chance: entry.chance
        };
      });

    MONSTERS[mob.id] = {
      ...mob,
      tags: Array.isArray(mob.tags) ? [...mob.tags] : [],
      maxHp: mob.hp,
      moveSpeed: mob.speed,
      goldMin,
      goldMax,
      drops
    };
  }

  const MAPS = {};
  for (const mapDef of registry.getAll('maps')) {
    const validSpawns = Array.isArray(mapDef.spawns)
      ? mapDef.spawns.filter((sp) => Boolean(MONSTERS[sp.monsterId]))
      : [];
    MAPS[mapDef.id] = buildMapFromDefinition({
      ...mapDef,
      spawns: validSpawns
    });
  }

  const TALENT_CONFIG = Object.freeze({
    maxTalentPoints: Number(sourceDocs.talents?.maxTalentPoints) || 15,
    unlockStartLevel: Number(sourceDocs.talents?.unlockStartLevel) || 4,
    levelStep: Number(sourceDocs.talents?.levelStep) || 2
  });
  const TALENT_TREES = {};
  const TALENTS = {};
  for (const tree of registry.getAll('talents')) {
    const normalizedNodes = (tree.nodes || []).map((n) => ({
      ...n,
      classId: tree.classId,
      requiresTalentId: n.requiresTalentId || null,
      requiresTalentRank: n.requiresTalentId ? Number(n.requiresTalentRank || 1) : 0,
      effectsPerRank: { ...(n.effectsPerRank || {}) }
    }));
    TALENT_TREES[tree.classId] = {
      id: tree.classId,
      classId: tree.classId,
      name: tree.name,
      nodes: normalizedNodes
    };
    for (const node of normalizedNodes) {
      TALENTS[node.id] = node;
    }
  }

  const CRAFT_RECIPES = Array.isArray(rItems.craftRecipes)
    ? [...rItems.craftRecipes].sort(
        (a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || String(a.id).localeCompare(String(b.id))
      )
    : [];
  const CRAFT_RECIPES_BY_ID = Object.fromEntries(CRAFT_RECIPES.map((r) => [r.id, r]));

  const COMPANIONS = Array.isArray(rItems.companions)
    ? [...rItems.companions].sort(
        (a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || String(a.id).localeCompare(String(b.id))
      )
    : [];
  const COMPANIONS_BY_ID = Object.fromEntries(COMPANIONS.map((c) => [c.id, c]));

  const ENHANCE_RULES = normalizeEnhanceRules(sourceDocs.items?.enhanceRules);
  const LEVEL_GROWTH_RULES = normalizeLevelGrowthRules(sourceDocs.classes?.levelGrowthRules);

  return {
    registry,
    errors,
    ENHANCE_RULES,
    LEVEL_GROWTH_RULES,
    ITEMS,
    MATERIALS,
    CONSUMABLES,
    SKILL_TOMES,
    SKILL_TOMES_BY_SKILL_ID,
    COMPANION_CONTRACTS,
    COMPANION_CONTRACTS_BY_COMPANION_ID,
    COMPANIONS,
    COMPANIONS_BY_ID,
    CRAFT_RECIPES,
    CRAFT_RECIPES_BY_ID,
    EQUIP_TEMPLATES,
    SHOP_CATALOG,
    CLASSES,
    SKILLS,
    DROP_TABLES,
    MONSTERS,
    MAPS,
    TALENT_CONFIG,
    TALENT_TREES,
    TALENTS
  };
}
