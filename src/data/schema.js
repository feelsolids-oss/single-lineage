/* ==========================================================================
   schema.js - 발트라 연대기 5대 콘텐츠 JSON(items, classes, drops, monsters, maps) 스키마 검증기
   - 브라우저(Vite), Vitest, Node CLI 공용 순수 ES Module (외부 패키지 의존 없음)
   - 필수 필드 누락·타입 불일치 시 크래시(throw) 없이 경고 출력 후 불량 항목만 건너뜀
   ========================================================================== */

import { MAX_LEVEL } from '../core/levelCurve.js';

export const SUPPORTED_SCHEMA_VERSION = 1;
export const EXPECTED_MAX_ENHANCE = 30;
export const EXPECTED_MAX_LEVEL = MAX_LEVEL;

export const VALID_ITEM_SLOTS = Object.freeze([
  'weapon',
  'armor',
  'helm',
  'sub',
  'cloak',
  'gloves',
  'boots',
  'ring',
  'necklace',
  'consumable',
  'material',
  'quest'
]);

export const VALID_EQUIP_SLOTS = Object.freeze([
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

export const VALID_ITEM_GRADES = Object.freeze(['common', 'rare', 'unique', 'legendary']);

export const VALID_MONSTER_AIS = Object.freeze(['melee', 'ranged', 'flee', 'summoner']);

export const VALID_MONSTER_TAGS = Object.freeze([
  'undead',
  'fire',
  'beast',
  'construct',
  'demon',
  'humanoid'
]);

export const MONSTER_TAG_LABELS = Object.freeze({
  undead: '언데드',
  fire: '화염',
  beast: '야수',
  construct: '구조체',
  demon: '마족',
  humanoid: '인간형'
});

const VALID_MONSTER_TAG_SET = new Set(VALID_MONSTER_TAGS);

export const VALID_BOSS_PATTERN_SHAPES = Object.freeze(['circle', 'line', 'cone']);

export const VALID_MAP_TYPES = Object.freeze(['town', 'field', 'dungeon']);

export const VALID_MONSTER_SYNC_MODES = Object.freeze(['shared', 'local']);

export const VALID_TALENT_BRANCHES = Object.freeze(['offense', 'survival', 'hybrid']);

export const VALID_CRAFT_CATEGORIES = Object.freeze(['weapon', 'armor', 'arcane']);

export const VALID_SKILL_UNLOCK_TYPES = Object.freeze(['level', 'tome']);

export const VALID_COMPANION_ARCHETYPES = Object.freeze(['familiar', 'spirit']);

export const VALID_COMPANION_ELEMENTS = Object.freeze(['physical', 'dark', 'wind', 'fire']);

export const VALID_COMPANION_ATTACK_STYLES = Object.freeze(['melee', 'ranged']);

export const VALID_COMPANION_AURA_KEYS = Object.freeze([
  'moveSpeedBonus',
  'atkSpeedBonus',
  'defBonus',
  'bossTelegraphReduction',
  'mpRegenBonus',
  'rangedHitBonus',
  'critBonus'
]);

export const VALID_PLAYABLE_CLASSES = Object.freeze(['knight', 'elf', 'wizard', 'dark']);

export const VALID_TALENT_EFFECT_KEYS = Object.freeze([
  'bonusAtk',
  'bonusDef',
  'bonusHp',
  'bonusMp',
  'critBonus',
  'hitBonus',
  'doubleHitBonus',
  'atkSpeedBonus',
  'moveSpeedBonus',
  'skillDamageBonus',
  'potionHealBonus',
  'bossDamageReduction',
  'telegraphDamageReduction'
]);

const ID_PATTERN = /^[a-z0-9_]+$/;

const OPTIONAL_ITEM_NUMBER_FIELDS = Object.freeze([
  'atk',
  'def',
  'bonusHp',
  'bonusMp',
  'critBonus',
  'hitBonus',
  'bossTelegraphReduction',
  'sellPrice',
  'maxEnhance',
  'weight',
  'heal',
  'mp',
  'duration',
  'cooldownSec'
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyStringArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every((v) => isNonEmptyString(v));
}

function validateMonsterTagsArray(rawTags, fail, fieldName = 'tags') {
  if (rawTags === undefined) {
    return [];
  }
  if (!Array.isArray(rawTags)) {
    fail(fieldName, `Optional field "${fieldName}" must be an array of valid monster tags.`);
    return [];
  }
  const normalized = [];
  const seen = new Set();
  rawTags.forEach((rawTag, idx) => {
    if (!isNonEmptyString(rawTag) || !VALID_MONSTER_TAG_SET.has(rawTag)) {
      fail(
        `${fieldName}[${idx}]`,
        `Tag ${JSON.stringify(rawTag)} must be one of [${VALID_MONSTER_TAGS.join(', ')}].`
      );
      return;
    }
    if (seen.has(rawTag)) {
      fail(`${fieldName}[${idx}]`, `Duplicate monster tag "${rawTag}".`);
      return;
    }
    seen.add(rawTag);
    normalized.push(rawTag);
  });
  return normalized;
}

function validateVsTagsMap(rawVsTags, fail, fieldName = 'vsTags') {
  if (rawVsTags === undefined) {
    return undefined;
  }
  if (!isPlainObject(rawVsTags)) {
    fail(fieldName, `Optional field "${fieldName}" must be an object mapping tag -> bonus ratio.`);
    return undefined;
  }
  const entries = Object.entries(rawVsTags);
  if (entries.length === 0) {
    fail(fieldName, `Optional field "${fieldName}" must contain at least one tag bonus.`);
    return undefined;
  }
  const cleaned = {};
  for (const [tag, val] of entries) {
    if (!VALID_MONSTER_TAG_SET.has(tag)) {
      fail(
        `${fieldName}.${tag}`,
        `Tag "${tag}" in "${fieldName}" must be one of [${VALID_MONSTER_TAGS.join(', ')}].`
      );
      continue;
    }
    if (!isFiniteNumber(val) || val <= 0 || val > 1.0) {
      fail(
        `${fieldName}.${tag}`,
        `Affinity bonus for "${tag}" must satisfy 0 < bonus <= 1.0 (received ${JSON.stringify(val)}).`
      );
      continue;
    }
    cleaned[tag] = val;
  }
  return cleaned;
}

function createReporter(file, logger, errors) {
  const emit = typeof logger === 'function' ? logger : null;
  return function report(id, field, message) {
    const entryId = isNonEmptyString(id) ? id : '$unknown';
    errors.push({ file, id: entryId, field, message });
    if (emit) {
      emit(`[ContentSchema] ${file} -> entry "${entryId}" field "${field}": ${message}`);
    }
  };
}

function checkRootVersion(doc, report) {
  if (!isPlainObject(doc)) {
    report('$root', '$root', 'Document root must be a JSON object.');
    return false;
  }
  if (doc.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    report(
      '$root',
      'schemaVersion',
      `Expected schemaVersion ${SUPPORTED_SCHEMA_VERSION}, received ${JSON.stringify(doc.schemaVersion)}.`
    );
    return false;
  }
  return true;
}

export function validateEnhanceRules(
  enhanceRules,
  { file = 'data/items.json', logger = console.warn } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!isPlainObject(enhanceRules)) {
    report('$enhanceRules', 'enhanceRules', 'Required object "enhanceRules" in items.json.');
    return { ok: false, valid: null, errors };
  }

  const maxEnhance = enhanceRules.maxEnhance;
  if (!Number.isInteger(maxEnhance) || maxEnhance !== EXPECTED_MAX_ENHANCE) {
    report(
      '$enhanceRules',
      'maxEnhance',
      `Expected enhanceRules.maxEnhance === ${EXPECTED_MAX_ENHANCE}, received ${JSON.stringify(maxEnhance)}.`
    );
  }

  const tiers = enhanceRules.tiers;
  if (!isPlainObject(tiers)) {
    report('$enhanceRules', 'tiers', 'Field "enhanceRules.tiers" must be an object.');
  } else {
    const safe = tiers.safe;
    const gamble = tiers.gamble;
    const sprint = tiers.sprint;

    const validRange = (arr) =>
      Array.isArray(arr) &&
      arr.length === 2 &&
      Number.isInteger(arr[0]) &&
      Number.isInteger(arr[1]) &&
      arr[0] >= 1 &&
      arr[0] <= arr[1];

    if (!isPlainObject(safe) || !validRange(safe.weaponRange) || !validRange(safe.armorRange)) {
      report('$enhanceRules', 'tiers.safe', 'Safe tier requires valid integer [min, max] weaponRange and armorRange.');
    } else {
      if (safe.weaponRange[0] !== 1 || safe.weaponRange[1] !== 6) {
        report('$enhanceRules', 'tiers.safe.weaponRange', 'Weapon safe range must be [1, 6].');
      }
      if (safe.armorRange[0] !== 1 || safe.armorRange[1] !== 4) {
        report('$enhanceRules', 'tiers.safe.armorRange', 'Armor safe range must be [1, 4].');
      }
      if (safe.onFail !== 'none') {
        report('$enhanceRules', 'tiers.safe.onFail', 'Safe tier onFail must be "none".');
      }
    }

    if (!isPlainObject(gamble) || !validRange(gamble.weaponRange) || !validRange(gamble.armorRange)) {
      report('$enhanceRules', 'tiers.gamble', 'Gamble tier requires valid integer [min, max] weaponRange and armorRange.');
    } else {
      if (
        validRange(safe?.weaponRange) &&
        (gamble.weaponRange[0] !== safe.weaponRange[1] + 1 || gamble.weaponRange[1] !== 9)
      ) {
        report(
          '$enhanceRules',
          'tiers.gamble.weaponRange',
          'Weapon gamble range must be contiguous after safe tier and end at 9 ([7, 9]).'
        );
      }
      if (
        validRange(safe?.armorRange) &&
        (gamble.armorRange[0] !== safe.armorRange[1] + 1 || gamble.armorRange[1] !== 9)
      ) {
        report(
          '$enhanceRules',
          'tiers.gamble.armorRange',
          'Armor gamble range must be contiguous after safe tier and end at 9 ([5, 9]).'
        );
      }
      if (gamble.onFail !== 'destroy') {
        report('$enhanceRules', 'tiers.gamble.onFail', 'Gamble tier onFail must be "destroy".');
      }
    }

    if (!isPlainObject(sprint) || !validRange(sprint.commonRange)) {
      report('$enhanceRules', 'tiers.sprint', 'Sprint tier requires valid integer [min, max] commonRange.');
    } else {
      if (
        validRange(gamble?.weaponRange) &&
        validRange(gamble?.armorRange) &&
        (sprint.commonRange[0] !== gamble.weaponRange[1] + 1 ||
          sprint.commonRange[0] !== gamble.armorRange[1] + 1 ||
          sprint.commonRange[0] !== 10 ||
          sprint.commonRange[1] !== EXPECTED_MAX_ENHANCE)
      ) {
        report(
          '$enhanceRules',
          'tiers.sprint.commonRange',
          `Sprint commonRange must be contiguous after gamble tier ([10, ${EXPECTED_MAX_ENHANCE}]).`
        );
      }
      if (sprint.onFail !== 'keep') {
        report('$enhanceRules', 'tiers.sprint.onFail', 'Sprint tier onFail must be "keep".');
      }
    }
  }

  const rates = enhanceRules.rates;
  if (!isPlainObject(rates) || !isPlainObject(rates.weapon) || !isPlainObject(rates.armor)) {
    report('$enhanceRules', 'rates', 'Field "enhanceRules.rates" must contain weapon and armor probability maps.');
  } else if (Number.isInteger(maxEnhance) && maxEnhance > 0) {
    for (const [cat, safeEnd] of [
      ['weapon', 6],
      ['armor', 4]
    ]) {
      const table = rates[cat];
      let prevProb = 1.0;
      for (let t = 1; t <= maxEnhance; t += 1) {
        const p = table[String(t)] ?? table[t];
        if (!isFiniteNumber(p) || p <= 0 || p > 1) {
          report(
            '$enhanceRules',
            `rates.${cat}.${t}`,
            `Probability for +${t} must satisfy 0 < p <= 1 (received ${JSON.stringify(p)}).`
          );
          continue;
        }
        if (t <= safeEnd && p !== 1.0) {
          report(
            '$enhanceRules',
            `rates.${cat}.${t}`,
            `Safe tier step +${t} (${cat}) must have probability 1.0.`
          );
        }
        if (t > safeEnd && p >= 1.0) {
          report(
            '$enhanceRules',
            `rates.${cat}.${t}`,
            `Non-safe tier step +${t} (${cat}) must have probability < 1.0.`
          );
        }
        if (p > prevProb + 1e-9) {
          report(
            '$enhanceRules',
            `rates.${cat}.${t}`,
            `Probabilities must be non-increasing (+${t} has ${p} > +${t - 1} ${prevProb}).`
          );
        }
        prevProb = p;
      }
      const extraKeys = Object.keys(table).filter((k) => {
        const n = Number(k);
        return !Number.isInteger(n) || n < 1 || n > maxEnhance;
      });
      if (extraKeys.length > 0) {
        report(
          '$enhanceRules',
          `rates.${cat}`,
          `Unexpected out-of-range keys in rates.${cat}: [${extraKeys.join(', ')}].`
        );
      }
    }

    for (let t = 10; t <= maxEnhance; t += 1) {
      const pw = rates.weapon[String(t)] ?? rates.weapon[t];
      const pa = rates.armor[String(t)] ?? rates.armor[t];
      if (isFiniteNumber(pw) && isFiniteNumber(pa) && Math.abs(pw - pa) > 1e-9) {
        report(
          '$enhanceRules',
          `rates.sprint.${t}`,
          `Common sprint tier +${t} must share identical weapon (${pw}) and armor (${pa}) probability.`
        );
      }
    }
  }

  const catalyst = enhanceRules.catalyst;
  if (!isPlainObject(catalyst)) {
    report('$enhanceRules', 'catalyst', 'Field "enhanceRules.catalyst" must be an object.');
  } else {
    if (typeof catalyst.enabled !== 'boolean') {
      report('$enhanceRules', 'catalyst.enabled', 'Field "catalyst.enabled" must be boolean.');
    }
    if (!Number.isInteger(catalyst.requireCatalystFrom) || catalyst.requireCatalystFrom !== 7) {
      report(
        '$enhanceRules',
        'catalyst.requireCatalystFrom',
        'Field "catalyst.requireCatalystFrom" must be integer 7.'
      );
    }
    if (!Number.isInteger(catalyst.qty) || catalyst.qty < 1) {
      report('$enhanceRules', 'catalyst.qty', 'Field "catalyst.qty" must be integer >= 1.');
    }
    if (!isNonEmptyString(catalyst.catalystItemId) || !ID_PATTERN.test(catalyst.catalystItemId)) {
      report(
        '$enhanceRules',
        'catalyst.catalystItemId',
        'Field "catalyst.catalystItemId" must be a valid item id (/^[a-z0-9_]+$/).'
      );
    }
  }

  return {
    ok: errors.length === 0,
    valid: errors.length === 0 ? enhanceRules : null,
    errors
  };
}

export function validateCraftRecipes(
  craftRecipes,
  { file = 'data/items.json', logger = console.warn, itemsById = null } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!Array.isArray(craftRecipes) || craftRecipes.length === 0) {
    report('$craftRecipes', 'craftRecipes', 'Field "craftRecipes" must be a non-empty array.');
    return { ok: false, valid: [], errors };
  }

  const valid = [];
  const seenRecipeIds = new Set();

  craftRecipes.forEach((recipe, idx) => {
    const fallbackId = `$craftRecipes[${idx}]`;
    if (!isPlainObject(recipe)) {
      report(fallbackId, '$entry', 'Craft recipe entry must be an object.');
      return;
    }

    const recipeId = isNonEmptyString(recipe.id) ? recipe.id : fallbackId;
    let entryOk = true;
    const fail = (field, msg) => {
      entryOk = false;
      report(recipeId, field, msg);
    };

    if (!isNonEmptyString(recipe.id) || !ID_PATTERN.test(recipe.id)) {
      fail('id', 'Required lowercase alphanumeric/underscore recipe id (/^[a-z0-9_]+$/).');
    } else if (seenRecipeIds.has(recipe.id)) {
      fail('id', `Duplicate craft recipe id "${recipe.id}".`);
    }

    if (!isNonEmptyString(recipe.name)) {
      fail('name', 'Required non-empty recipe name string.');
    }

    if (!isNonEmptyString(recipe.category) || !VALID_CRAFT_CATEGORIES.includes(recipe.category)) {
      fail('category', `Recipe category must be one of [${VALID_CRAFT_CATEGORIES.join(', ')}].`);
    }

    if (!isNonEmptyString(recipe.resultItemId) || !ID_PATTERN.test(recipe.resultItemId)) {
      fail('resultItemId', 'Required valid resultItemId (/^[a-z0-9_]+$/).');
    } else if (itemsById && !itemsById.has(recipe.resultItemId)) {
      fail('resultItemId', `Craft recipe "${recipeId}" references missing resultItemId "${recipe.resultItemId}".`);
    }

    const resultItem = itemsById && isNonEmptyString(recipe.resultItemId) ? itemsById.get(recipe.resultItemId) : null;
    if (!Number.isInteger(recipe.resultQty) || recipe.resultQty < 1 || recipe.resultQty > 99) {
      fail('resultQty', 'Required integer resultQty in [1, 99].');
    } else if (resultItem && resultItem.stackable === false && recipe.resultQty !== 1) {
      fail('resultQty', `Non-stackable crafted item "${recipe.resultItemId}" must have resultQty === 1.`);
    }

    if (!Number.isInteger(recipe.croniaCost) || recipe.croniaCost < 0) {
      fail('croniaCost', 'Required integer croniaCost >= 0.');
    }

    if (recipe.sortOrder !== undefined && (!Number.isInteger(recipe.sortOrder) || recipe.sortOrder < 0)) {
      fail('sortOrder', 'Optional field "sortOrder" must be an integer >= 0.');
    }

    if (!Array.isArray(recipe.materials) || recipe.materials.length === 0) {
      fail('materials', 'Required non-empty array of { itemId, qty } materials.');
    } else {
      const seenMatIds = new Set();
      recipe.materials.forEach((mat, mIdx) => {
        const mField = `materials[${mIdx}]`;
        if (!isPlainObject(mat)) {
          fail(mField, 'Material entry must be an object.');
          return;
        }
        if (!isNonEmptyString(mat.itemId) || !ID_PATTERN.test(mat.itemId)) {
          fail(`${mField}.itemId`, 'Required valid material itemId (/^[a-z0-9_]+$/).');
        } else {
          if (seenMatIds.has(mat.itemId)) {
            fail(`${mField}.itemId`, `Duplicate material itemId "${mat.itemId}" in recipe "${recipeId}".`);
          }
          seenMatIds.add(mat.itemId);
          if (mat.itemId === recipe.resultItemId) {
            fail(`${mField}.itemId`, `Material "${mat.itemId}" cannot equal resultItemId.`);
          }
          if (itemsById) {
            const matItem = itemsById.get(mat.itemId);
            if (!matItem) {
              fail(`${mField}.itemId`, `Craft recipe "${recipeId}" references missing material itemId "${mat.itemId}".`);
            } else if (matItem.stackable !== true) {
              fail(`${mField}.itemId`, `Craft material "${mat.itemId}" must be a stackable item.`);
            }
          }
        }
        if (!Number.isInteger(mat.qty) || mat.qty < 1 || mat.qty > 999) {
          fail(`${mField}.qty`, 'Required integer material qty in [1, 999].');
        }
      });
    }

    if (entryOk) {
      seenRecipeIds.add(recipe.id);
      valid.push({
        ...recipe,
        sortOrder: Number.isInteger(recipe.sortOrder) ? recipe.sortOrder : (idx + 1) * 10,
        materials: recipe.materials.map((m) => ({ itemId: m.itemId, qty: m.qty }))
      });
    }
  });

  return {
    ok: errors.length === 0,
    valid,
    errors
  };
}

export function validateCompanions(
  companions,
  { file = 'data/items.json', logger = console.warn, itemsById = null } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!Array.isArray(companions) || companions.length === 0) {
    report('$companions', 'companions', 'Field "companions" must be a non-empty array.');
    return { ok: false, valid: [], errors };
  }

  const valid = [];
  const seenCompanionIds = new Set();
  const seenContractIds = new Set();

  companions.forEach((comp, idx) => {
    const fallbackId = `$companions[${idx}]`;
    if (!isPlainObject(comp)) {
      report(fallbackId, '$entry', 'Companion entry must be an object.');
      return;
    }

    const compId = isNonEmptyString(comp.id) ? comp.id : fallbackId;
    let entryOk = true;
    const fail = (field, msg) => {
      entryOk = false;
      report(compId, field, msg);
    };

    if (!isNonEmptyString(comp.id) || !ID_PATTERN.test(comp.id)) {
      fail('id', 'Required lowercase alphanumeric/underscore companion id (/^[a-z0-9_]+$/).');
    } else if (seenCompanionIds.has(comp.id)) {
      fail('id', `Duplicate companion id "${comp.id}".`);
    }

    if (!isNonEmptyString(comp.name)) {
      fail('name', 'Required non-empty companion name string.');
    }

    if (!isNonEmptyString(comp.contractItemId) || !ID_PATTERN.test(comp.contractItemId)) {
      fail('contractItemId', 'Required valid contractItemId (/^[a-z0-9_]+$/).');
    } else if (seenContractIds.has(comp.contractItemId)) {
      fail('contractItemId', `Duplicate contractItemId "${comp.contractItemId}" across companions.`);
    } else if (itemsById) {
      const contractItem = itemsById.get(comp.contractItemId);
      if (!contractItem) {
        fail('contractItemId', `Companion "${compId}" references missing contract item "${comp.contractItemId}".`);
      } else {
        if (contractItem.kind !== 'companion_contract') {
          fail(
            'contractItemId',
            `Contract item "${comp.contractItemId}" referenced by companion "${compId}" must have kind="companion_contract".`
          );
        }
        if (contractItem.companionId !== comp.id) {
          fail(
            'contractItemId',
            `Contract item "${comp.contractItemId}" companionId ("${contractItem.companionId}") does not match companion "${comp.id}".`
          );
        }
        if (contractItem.bound === true) {
          fail(
            'contractItemId',
            `Contract item "${comp.contractItemId}" must remain unbound (bound=false) before unlock.`
          );
        }
      }
    }

    if (!isNonEmptyString(comp.archetype) || !VALID_COMPANION_ARCHETYPES.includes(comp.archetype)) {
      fail('archetype', `Companion archetype must be one of [${VALID_COMPANION_ARCHETYPES.join(', ')}].`);
    }

    if (!isNonEmptyString(comp.element) || !VALID_COMPANION_ELEMENTS.includes(comp.element)) {
      fail('element', `Companion element must be one of [${VALID_COMPANION_ELEMENTS.join(', ')}].`);
    }

    if (!isNonEmptyString(comp.attackStyle) || !VALID_COMPANION_ATTACK_STYLES.includes(comp.attackStyle)) {
      fail('attackStyle', `Companion attackStyle must be one of [${VALID_COMPANION_ATTACK_STYLES.join(', ')}].`);
    }

    if (!isFiniteNumber(comp.assistIntervalSec) || comp.assistIntervalSec < 1.0 || comp.assistIntervalSec > 10.0) {
      fail('assistIntervalSec', 'Required finite number assistIntervalSec in [1.0, 10.0].');
    }

    if (!isFiniteNumber(comp.assistAtkRatio) || comp.assistAtkRatio <= 0 || comp.assistAtkRatio > 0.35) {
      fail('assistAtkRatio', 'Required finite number assistAtkRatio in (0, 0.35].');
    }

    if (
      comp.assistFlatPerLevel !== undefined &&
      (!isFiniteNumber(comp.assistFlatPerLevel) || comp.assistFlatPerLevel < 0 || comp.assistFlatPerLevel > 5)
    ) {
      fail('assistFlatPerLevel', 'Optional assistFlatPerLevel must be a finite number in [0, 5].');
    }

    if (!isNonEmptyString(comp.spriteKey)) {
      fail('spriteKey', 'Required non-empty spriteKey string.');
    }

    if (!isPlainObject(comp.aura)) {
      fail('aura', 'Required aura object.');
    } else {
      for (const [k, v] of Object.entries(comp.aura)) {
        if (!VALID_COMPANION_AURA_KEYS.includes(k)) {
          fail(`aura.${k}`, `Unknown aura key "${k}". Valid keys: [${VALID_COMPANION_AURA_KEYS.join(', ')}].`);
        } else if (!isFiniteNumber(v) || v < 0) {
          fail(`aura.${k}`, `Aura modifier "${k}" must be a finite number >= 0.`);
        }
      }
    }

    if (entryOk) {
      seenCompanionIds.add(comp.id);
      seenContractIds.add(comp.contractItemId);
      valid.push({
        ...comp,
        sortOrder: Number.isInteger(comp.sortOrder) ? comp.sortOrder : (idx + 1) * 10,
        assistFlatPerLevel: Number(comp.assistFlatPerLevel || 0),
        aura: {
          moveSpeedBonus: Number(comp.aura.moveSpeedBonus || 0),
          atkSpeedBonus: Number(comp.aura.atkSpeedBonus || 0),
          defBonus: Number(comp.aura.defBonus || 0),
          bossTelegraphReduction: Number(comp.aura.bossTelegraphReduction || 0),
          mpRegenBonus: Number(comp.aura.mpRegenBonus || 0),
          rangedHitBonus: Number(comp.aura.rangedHitBonus || 0),
          critBonus: Number(comp.aura.critBonus || 0)
        }
      });
    }
  });

  if (itemsById) {
    const validCompById = new Map(valid.map((c) => [c.id, c]));
    for (const [itemId, item] of itemsById.entries()) {
      if (item?.kind !== 'companion_contract') continue;
      const linked = validCompById.get(item.companionId);
      if (!linked) {
        report(
          itemId,
          'companionId',
          `Contract item "${itemId}" references missing companionId "${String(item.companionId ?? '')}".`
        );
      } else if (linked.contractItemId !== itemId) {
        report(
          itemId,
          'companionId',
          `Contract item "${itemId}" points to companion "${linked.id}" whose contractItemId is "${linked.contractItemId}".`
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    valid,
    errors
  };
}

export function validateItemsDoc(
  doc,
  {
    file = 'data/items.json',
    logger = console.warn,
    strict = false,
    requireEnhanceRules = false,
    requireCraftRecipes = false,
    requireCompanions = false
  } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!checkRootVersion(doc, report)) {
    return { ok: false, valid: [], errors };
  }
  if (!Array.isArray(doc.items)) {
    report('$root', 'items', 'Field "items" must be an array.');
    return { ok: false, valid: [], errors };
  }

  const enforceEnhanceContract =
    requireEnhanceRules || doc.enhanceRules !== undefined;
  let validEnhanceRules = null;
  if (enforceEnhanceContract) {
    const erRes = validateEnhanceRules(doc.enhanceRules, { file, logger });
    errors.push(...erRes.errors);
    validEnhanceRules = erRes.valid;
  }

  const valid = [];
  const seenIds = new Set();

  doc.items.forEach((item, idx) => {
    const fallbackId = `#${idx}`;
    if (!isPlainObject(item)) {
      report(fallbackId, '$entry', 'Item entry must be an object.');
      return;
    }

    const entryId = isNonEmptyString(item.id) ? item.id : fallbackId;
    let entryOk = true;
    const fail = (field, msg) => {
      entryOk = false;
      report(entryId, field, msg);
    };

    if (!isNonEmptyString(item.id) || !ID_PATTERN.test(item.id)) {
      fail('id', 'Required lowercase alphanumeric/underscore id (/^[a-z0-9_]+$/).');
    } else if (seenIds.has(item.id)) {
      fail('id', `Duplicate item id "${item.id}".`);
    }

    if (!isNonEmptyString(item.name)) {
      fail('name', 'Required non-empty string.');
    }

    if (!isNonEmptyString(item.slot) || !VALID_ITEM_SLOTS.includes(item.slot)) {
      fail('slot', `Must be one of [${VALID_ITEM_SLOTS.join(', ')}].`);
    }

    if (!isNonEmptyString(item.grade) || !VALID_ITEM_GRADES.includes(item.grade)) {
      fail('grade', `Must be one of [${VALID_ITEM_GRADES.join(', ')}].`);
    }

    if (!isFiniteNumber(item.price) || item.price < 0) {
      fail('price', 'Required finite number >= 0.');
    }

    if (typeof item.stackable !== 'boolean') {
      fail('stackable', 'Required boolean.');
    }

    if (item.bound !== undefined && typeof item.bound !== 'boolean') {
      fail('bound', 'Optional field "bound" must be boolean.');
    }

    if (item.volatile !== undefined && typeof item.volatile !== 'boolean') {
      fail('volatile', 'Optional field "volatile" must be boolean.');
    }

    if (item.safeEnhance !== undefined) {
      if (item.stackable === true) {
        fail('safeEnhance', 'Optional field "safeEnhance" is only allowed on non-stackable equipment.');
      } else if (
        !Number.isInteger(item.safeEnhance) ||
        item.safeEnhance < 0 ||
        item.safeEnhance > 6
      ) {
        fail('safeEnhance', 'Optional field "safeEnhance" must be an integer in [0, 6].');
      }
    }

    if (!isNonEmptyString(item.sprite)) {
      fail('sprite', 'Required non-empty sprite identifier string.');
    }

    for (const numField of OPTIONAL_ITEM_NUMBER_FIELDS) {
      if (item[numField] !== undefined && !isFiniteNumber(item[numField])) {
        fail(numField, `Optional field "${numField}" must be a finite number.`);
      }
    }

    if (item.classes !== undefined && !isNonEmptyStringArray(item.classes)) {
      fail('classes', 'Optional field "classes" must be a non-empty string array.');
    }

    if (item.equipSlot !== undefined && !VALID_EQUIP_SLOTS.includes(item.equipSlot)) {
      fail('equipSlot', `Optional field "equipSlot" must be one of [${VALID_EQUIP_SLOTS.join(', ')}].`);
    }

    if (item.setId !== undefined && (!isNonEmptyString(item.setId) || !ID_PATTERN.test(item.setId))) {
      fail('setId', 'Optional field "setId" must be a lowercase alphanumeric/underscore id (/^[a-z0-9_]+$/).');
    }

    if (
      item.requiredLevel !== undefined &&
      (!Number.isInteger(item.requiredLevel) ||
        item.requiredLevel < 1 ||
        item.requiredLevel > EXPECTED_MAX_LEVEL)
    ) {
      fail(
        'requiredLevel',
        `Optional field "requiredLevel" must be an integer in [1, ${EXPECTED_MAX_LEVEL}].`
      );
    }

    if (item.kind === 'skill_tome') {
      if (item.slot !== 'consumable' || item.stackable !== true) {
        fail('kind', 'Skill tome items (kind="skill_tome") must have slot="consumable" and stackable=true.');
      }
      if (!isNonEmptyString(item.skillId) || !ID_PATTERN.test(item.skillId)) {
        fail('skillId', 'Skill tome requires valid skillId (/^[a-z0-9_]+$/).');
      }
      if (!isNonEmptyString(item.requiredClass) || !VALID_PLAYABLE_CLASSES.includes(item.requiredClass)) {
        fail(
          'requiredClass',
          `Skill tome requires requiredClass in [${VALID_PLAYABLE_CLASSES.join(', ')}].`
        );
      }
      if (
        !Number.isInteger(item.requiredLevel) ||
        item.requiredLevel < 1 ||
        item.requiredLevel > EXPECTED_MAX_LEVEL
      ) {
        fail(
          'requiredLevel',
          `Skill tome requires integer requiredLevel in [1, ${EXPECTED_MAX_LEVEL}].`
        );
      }
    }

    if (item.kind === 'companion_contract') {
      if (item.slot !== 'consumable' || item.stackable !== true) {
        fail('kind', 'Companion contract items (kind="companion_contract") must have slot="consumable" and stackable=true.');
      }
      if (item.bound === true) {
        fail('bound', 'Companion contract items must be unbound (bound=false) before unlock.');
      }
      if (!isNonEmptyString(item.companionId) || !ID_PATTERN.test(item.companionId)) {
        fail('companionId', 'Companion contract requires valid companionId (/^[a-z0-9_]+$/).');
      }
    }

    if (item.kind === 'companion_fuel') {
      if (item.slot !== 'consumable' || item.stackable !== true) {
        fail('kind', 'Companion fuel items (kind="companion_fuel") must have slot="consumable" and stackable=true.');
      }
      if (!isFiniteNumber(item.duration) || item.duration <= 0) {
        fail('duration', 'Companion fuel items require positive numeric duration.');
      }
    }

    if (enforceEnhanceContract && item.stackable === false) {
      if (item.maxEnhance !== EXPECTED_MAX_ENHANCE) {
        fail(
          'maxEnhance',
          `Enhanceable equipment "${entryId}" must have maxEnhance === ${EXPECTED_MAX_ENHANCE} (received ${JSON.stringify(item.maxEnhance)}).`
        );
      }
    }

    let normalizedVsTags;
    if (item.vsTags !== undefined) {
      const effectiveSlot = item.equipSlot || item.slot;
      if (effectiveSlot !== 'weapon' && item.slot !== 'consumable') {
        fail('vsTags', 'Optional field "vsTags" is only allowed on weapon or consumable items.');
      } else {
        normalizedVsTags = validateVsTagsMap(item.vsTags, fail, 'vsTags');
      }
    }

    if (entryOk) {
      seenIds.add(item.id);
      valid.push(
        normalizedVsTags !== undefined ? { ...item, vsTags: normalizedVsTags } : item
      );
    }
  });

  const validItemsMap = new Map(valid.map((it) => [it.id, it]));

  const enforceCraftContract = requireCraftRecipes || doc.craftRecipes !== undefined;
  let validCraftRecipes = [];
  if (enforceCraftContract) {
    const crRes = validateCraftRecipes(doc.craftRecipes, {
      file,
      logger,
      itemsById: validItemsMap
    });
    errors.push(...crRes.errors);
    validCraftRecipes = crRes.valid;
  }

  const enforceCompanionContract = requireCompanions || doc.companions !== undefined;
  let validCompanions = [];
  if (enforceCompanionContract) {
    const cpRes = validateCompanions(doc.companions, {
      file,
      logger,
      itemsById: validItemsMap
    });
    errors.push(...cpRes.errors);
    validCompanions = cpRes.valid;
  }

  return {
    ok: strict ? errors.length === 0 : true,
    valid,
    enhanceRules: validEnhanceRules,
    craftRecipes: validCraftRecipes,
    companions: validCompanions,
    errors
  };
}

export function validateLevelGrowthRules(
  levelGrowthRules,
  { file = 'data/classes.json', logger = console.warn } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!isPlainObject(levelGrowthRules)) {
    report('$levelGrowthRules', 'levelGrowthRules', 'Required object "levelGrowthRules" in classes.json.');
    return { ok: false, valid: null, errors };
  }

  const maxLevel = levelGrowthRules.maxLevel;
  if (!Number.isInteger(maxLevel) || maxLevel !== EXPECTED_MAX_LEVEL) {
    report(
      '$levelGrowthRules',
      'maxLevel',
      `Expected levelGrowthRules.maxLevel === ${EXPECTED_MAX_LEVEL}, received ${JSON.stringify(maxLevel)}.`
    );
  }

  const tiers = levelGrowthRules.tiers;
  if (!Array.isArray(tiers) || tiers.length !== 3) {
    report('$levelGrowthRules', 'tiers', 'Field "levelGrowthRules.tiers" must be an array of 3 contiguous tiers.');
  } else {
    const expectedTiers = [
      { minLevel: 1, maxLevel: 40, expFormula: 'legacy_power', statGrowthMult: 1.0 },
      { minLevel: 41, maxLevel: 50, expFormula: 'compound_from_anchor', anchorLevel: 40, expStepRate: 0.04, statGrowthMult: 1.6 },
      { minLevel: 51, maxLevel: EXPECTED_MAX_LEVEL, expFormula: 'compound_from_anchor', anchorLevel: 50, expStepRate: 0.09, statGrowthMult: 1.4 }
    ];

    tiers.forEach((tier, idx) => {
      const exp = expectedTiers[idx];
      const prefix = `tiers[${idx}]`;
      if (!isPlainObject(tier)) {
        report('$levelGrowthRules', prefix, 'Tier entry must be an object.');
        return;
      }
      if (!isNonEmptyString(tier.id) || !ID_PATTERN.test(tier.id)) {
        report('$levelGrowthRules', `${prefix}.id`, 'Required lowercase alphanumeric/underscore tier id.');
      }
      if (!Number.isInteger(tier.minLevel) || tier.minLevel !== exp.minLevel) {
        report(
          '$levelGrowthRules',
          `${prefix}.minLevel`,
          `Expected minLevel === ${exp.minLevel}, received ${JSON.stringify(tier.minLevel)}.`
        );
      }
      if (!Number.isInteger(tier.maxLevel) || tier.maxLevel !== exp.maxLevel) {
        report(
          '$levelGrowthRules',
          `${prefix}.maxLevel`,
          `Expected maxLevel === ${exp.maxLevel}, received ${JSON.stringify(tier.maxLevel)}.`
        );
      }
      if (tier.expFormula !== exp.expFormula) {
        report(
          '$levelGrowthRules',
          `${prefix}.expFormula`,
          `Expected expFormula === "${exp.expFormula}", received ${JSON.stringify(tier.expFormula)}.`
        );
      }
      if (!isFiniteNumber(tier.statGrowthMult) || Math.abs(tier.statGrowthMult - exp.statGrowthMult) > 1e-9) {
        report(
          '$levelGrowthRules',
          `${prefix}.statGrowthMult`,
          `Expected statGrowthMult === ${exp.statGrowthMult}, received ${JSON.stringify(tier.statGrowthMult)}.`
        );
      }
      if (exp.expFormula === 'legacy_power') {
        if (!isFiniteNumber(tier.expBase) || tier.expBase <= 0) {
          report('$levelGrowthRules', `${prefix}.expBase`, 'Required positive number expBase.');
        }
        if (!isFiniteNumber(tier.expPower) || tier.expPower <= 0) {
          report('$levelGrowthRules', `${prefix}.expPower`, 'Required positive number expPower.');
        }
        if (!Number.isInteger(tier.lateStartLevel) || tier.lateStartLevel < 2 || tier.lateStartLevel > exp.maxLevel) {
          report('$levelGrowthRules', `${prefix}.lateStartLevel`, `Required integer lateStartLevel in [2, ${exp.maxLevel}].`);
        }
        if (!isFiniteNumber(tier.lateSlope) || tier.lateSlope < 0) {
          report('$levelGrowthRules', `${prefix}.lateSlope`, 'Required finite number lateSlope >= 0.');
        }
      } else {
        if (!Number.isInteger(tier.anchorLevel) || tier.anchorLevel !== exp.anchorLevel) {
          report(
            '$levelGrowthRules',
            `${prefix}.anchorLevel`,
            `Expected anchorLevel === ${exp.anchorLevel}, received ${JSON.stringify(tier.anchorLevel)}.`
          );
        }
        if (!isFiniteNumber(tier.expStepRate) || Math.abs(tier.expStepRate - exp.expStepRate) > 1e-9) {
          report(
            '$levelGrowthRules',
            `${prefix}.expStepRate`,
            `Expected expStepRate === ${exp.expStepRate}, received ${JSON.stringify(tier.expStepRate)}.`
          );
        }
      }
    });
  }

  return {
    ok: errors.length === 0,
    valid: errors.length === 0 ? levelGrowthRules : null,
    errors
  };
}

export function validateClassesDoc(
  doc,
  {
    file = 'data/classes.json',
    logger = console.warn,
    strict = false,
    requireLevelGrowthRules = false
  } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!checkRootVersion(doc, report)) {
    return { ok: false, valid: [], errors };
  }
  if (!Array.isArray(doc.classes)) {
    report('$root', 'classes', 'Field "classes" must be an array.');
    return { ok: false, valid: [], errors };
  }

  const enforceLevelGrowthContract =
    requireLevelGrowthRules || doc.levelGrowthRules !== undefined;
  let validLevelGrowthRules = null;
  if (enforceLevelGrowthContract) {
    const lgRes = validateLevelGrowthRules(doc.levelGrowthRules, { file, logger });
    errors.push(...lgRes.errors);
    validLevelGrowthRules = lgRes.valid;
  }

  const valid = [];
  const seenIds = new Set();
  const seenGlobalSkillIds = new Set();

  doc.classes.forEach((cls, idx) => {
    const fallbackId = `#${idx}`;
    if (!isPlainObject(cls)) {
      report(fallbackId, '$entry', 'Class entry must be an object.');
      return;
    }

    const entryId = isNonEmptyString(cls.id) ? cls.id : fallbackId;
    let entryOk = true;
    const fail = (field, msg) => {
      entryOk = false;
      report(entryId, field, msg);
    };

    if (!isNonEmptyString(cls.id) || !ID_PATTERN.test(cls.id)) {
      fail('id', 'Required lowercase alphanumeric/underscore id (/^[a-z0-9_]+$/).');
    } else if (seenIds.has(cls.id)) {
      fail('id', `Duplicate class id "${cls.id}".`);
    }

    if (!isNonEmptyString(cls.name)) {
      fail('name', 'Required non-empty string.');
    }

    if (!isFiniteNumber(cls.baseHp) || cls.baseHp <= 0) {
      fail('baseHp', 'Required finite number > 0.');
    }

    if (!isFiniteNumber(cls.baseAtk) || cls.baseAtk < 0) {
      fail('baseAtk', 'Required finite number >= 0.');
    }

    if (!isFiniteNumber(cls.baseDef) || cls.baseDef < 0) {
      fail('baseDef', 'Required finite number >= 0.');
    }

    if (!isPlainObject(cls.growth)) {
      fail('growth', 'Required object containing hpPerLevel, atkPerLevel, defPerLevel.');
    } else {
      for (const gKey of ['hpPerLevel', 'atkPerLevel', 'defPerLevel']) {
        if (!isFiniteNumber(cls.growth[gKey])) {
          fail(`growth.${gKey}`, `Required finite number for growth.${gKey}.`);
        }
      }
      if (cls.growth.mpPerLevel !== undefined && !isFiniteNumber(cls.growth.mpPerLevel)) {
        fail('growth.mpPerLevel', 'Optional growth.mpPerLevel must be a finite number.');
      }
    }

    if (!isNonEmptyStringArray(cls.skills)) {
      fail('skills', 'Required non-empty string array.');
    } else {
      const localSkillSet = new Set();
      cls.skills.forEach((skId, sIdx) => {
        if (!ID_PATTERN.test(skId)) {
          fail(`skills[${sIdx}]`, 'Skill id must match /^[a-z0-9_]+$/.');
        } else if (localSkillSet.has(skId)) {
          fail(`skills[${sIdx}]`, `Duplicate skill id "${skId}" in class "${entryId}".`);
        } else {
          localSkillSet.add(skId);
        }
      });
    }

    if (cls.skillTree !== undefined) {
      if (!Array.isArray(cls.skillTree) || cls.skillTree.length === 0) {
        fail('skillTree', 'Optional field "skillTree" must be a non-empty array.');
      } else {
        const treeIds = new Set();
        cls.skillTree.forEach((sk, sIdx) => {
          const sField = (sub) => `skillTree[${sIdx}].${sub}`;
          if (!isPlainObject(sk)) {
            fail(`skillTree[${sIdx}]`, 'Skill tree entry must be an object.');
            return;
          }
          if (!isNonEmptyString(sk.id) || !ID_PATTERN.test(sk.id)) {
            fail(sField('id'), 'Required lowercase alphanumeric/underscore skill id (/^[a-z0-9_]+$/).');
          } else if (treeIds.has(sk.id) || seenGlobalSkillIds.has(sk.id)) {
            fail(sField('id'), `Duplicate skill id "${sk.id}".`);
          } else {
            treeIds.add(sk.id);
          }
          if (!isNonEmptyString(sk.name)) {
            fail(sField('name'), 'Required non-empty skill name string.');
          }
          if (
            !Number.isInteger(sk.unlockLevel) ||
            sk.unlockLevel < 1 ||
            sk.unlockLevel > EXPECTED_MAX_LEVEL
          ) {
            fail(
              sField('unlockLevel'),
              `Required integer unlockLevel in [1, ${EXPECTED_MAX_LEVEL}].`
            );
          }
          if (!isFiniteNumber(sk.mpCost) || sk.mpCost < 0) {
            fail(sField('mpCost'), 'Required finite number mpCost >= 0.');
          }
          if (!isFiniteNumber(sk.cooldown) || sk.cooldown < 0) {
            fail(sField('cooldown'), 'Required finite number cooldown >= 0.');
          }
          if (sk.unlockType !== undefined && !VALID_SKILL_UNLOCK_TYPES.includes(sk.unlockType)) {
            fail(
              sField('unlockType'),
              `Optional field "unlockType" must be one of [${VALID_SKILL_UNLOCK_TYPES.join(', ')}].`
            );
          }
          if (sk.unlockType === 'tome') {
            if (!isNonEmptyString(sk.requiredTomeId) || !ID_PATTERN.test(sk.requiredTomeId)) {
              fail(
                sField('requiredTomeId'),
                'Tome-unlocked skill (unlockType="tome") requires a valid requiredTomeId (/^[a-z0-9_]+$/).'
              );
            }
          } else if (sk.requiredTomeId !== undefined) {
            fail(
              sField('requiredTomeId'),
              'Field "requiredTomeId" is only allowed when unlockType === "tome".'
            );
          }
          if (sk.vsTags !== undefined) {
            validateVsTagsMap(sk.vsTags, fail, sField('vsTags'));
          }
        });

        if (isNonEmptyStringArray(cls.skills)) {
          if (cls.skills.length !== treeIds.size || cls.skills.some((id) => !treeIds.has(id))) {
            fail('skills', 'Field "skills" must contain the exact set of ids defined in "skillTree".');
          }
        }
        if (entryOk) {
          for (const id of treeIds) seenGlobalSkillIds.add(id);
        }
      }
    }

    for (const skKey of ['primarySkill', 'secondarySkill']) {
      if (isPlainObject(cls[skKey])) {
        if (cls[skKey].unlockLevel !== undefined) {
          const ul = cls[skKey].unlockLevel;
          if (!Number.isInteger(ul) || ul < 1 || ul > EXPECTED_MAX_LEVEL) {
            fail(
              `${skKey}.unlockLevel`,
              `Optional integer unlockLevel must be in [1, ${EXPECTED_MAX_LEVEL}].`
            );
          }
        }
        if (cls[skKey].vsTags !== undefined) {
          validateVsTagsMap(cls[skKey].vsTags, fail, `${skKey}.vsTags`);
        }
      }
    }

    if (!isNonEmptyString(cls.spriteSet)) {
      fail('spriteSet', 'Required non-empty string.');
    }

    if (entryOk) {
      seenIds.add(cls.id);
      valid.push(cls);
    }
  });

  return {
    ok: strict ? errors.length === 0 : true,
    valid,
    levelGrowthRules: validLevelGrowthRules,
    errors
  };
}

export function validateDropsDoc(
  doc,
  { file = 'data/drops.json', logger = console.warn, strict = false } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!checkRootVersion(doc, report)) {
    return { ok: false, valid: {}, errors };
  }
  if (!isPlainObject(doc.tables)) {
    report('$root', 'tables', 'Field "tables" must be an object mapping tableId -> entries[].');
    return { ok: false, valid: {}, errors };
  }

  const valid = {};

  for (const [tableId, entries] of Object.entries(doc.tables)) {
    if (!ID_PATTERN.test(tableId)) {
      report(tableId || '$table', 'tableId', 'Drop tableId must match /^[a-z0-9_]+$/.');
      continue;
    }
    if (!Array.isArray(entries)) {
      report(tableId, 'entries', 'Drop table entries must be an array.');
      continue;
    }

    const validEntries = [];
    entries.forEach((entry, idx) => {
      const entryId = `${tableId}[${idx}]`;
      if (!isPlainObject(entry)) {
        report(entryId, '$entry', 'Drop entry must be an object.');
        return;
      }

      let entryOk = true;
      const fail = (field, msg) => {
        entryOk = false;
        report(entryId, field, msg);
      };

      if (!isNonEmptyString(entry.itemId)) {
        fail('itemId', 'Required non-empty string.');
      }

      const minOk = typeof entry.min === 'number' && Number.isInteger(entry.min) && entry.min >= 0;
      if (!minOk) {
        fail('min', 'Required integer >= 0.');
      }

      const maxOk =
        typeof entry.max === 'number' &&
        Number.isInteger(entry.max) &&
        entry.max >= (minOk ? entry.min : 0);
      if (!maxOk) {
        fail('max', 'Required integer >= min.');
      }

      if (!isFiniteNumber(entry.chance) || entry.chance <= 0 || entry.chance > 1) {
        fail('chance', 'Required finite number in (0, 1].');
      }

      if (entryOk) {
        validEntries.push(entry);
      }
    });

    valid[tableId] = validEntries;
  }

  return {
    ok: strict ? errors.length === 0 : true,
    valid,
    errors
  };
}

export function validateMonstersDoc(
  doc,
  { file = 'data/monsters.json', logger = console.warn, strict = false } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!checkRootVersion(doc, report)) {
    return { ok: false, valid: [], errors };
  }
  if (!Array.isArray(doc.monsters)) {
    report('$root', 'monsters', 'Field "monsters" must be an array.');
    return { ok: false, valid: [], errors };
  }

  const valid = [];
  const seenIds = new Set();

  doc.monsters.forEach((mob, idx) => {
    const fallbackId = `#${idx}`;
    if (!isPlainObject(mob)) {
      report(fallbackId, '$entry', 'Monster entry must be an object.');
      return;
    }

    const entryId = isNonEmptyString(mob.id) ? mob.id : fallbackId;
    let entryOk = true;
    const fail = (field, msg) => {
      entryOk = false;
      report(entryId, field, msg);
    };

    if (!isNonEmptyString(mob.id) || !ID_PATTERN.test(mob.id)) {
      fail('id', 'Required lowercase alphanumeric/underscore id (/^[a-z0-9_]+$/).');
    } else if (seenIds.has(mob.id)) {
      fail('id', `Duplicate monster id "${mob.id}".`);
    }

    if (!isNonEmptyString(mob.name)) {
      fail('name', 'Required non-empty string.');
    }

    if (!isFiniteNumber(mob.level) || mob.level < 1 || mob.level > EXPECTED_MAX_LEVEL) {
      fail('level', `Required finite number in [1, ${EXPECTED_MAX_LEVEL}].`);
    }

    if (!isFiniteNumber(mob.hp) || mob.hp <= 0) {
      fail('hp', 'Required finite number > 0.');
    }

    if (!isFiniteNumber(mob.atk) || mob.atk < 0) {
      fail('atk', 'Required finite number >= 0.');
    }

    if (!isFiniteNumber(mob.def) || mob.def < 0) {
      fail('def', 'Required finite number >= 0.');
    }

    if (!isFiniteNumber(mob.exp) || mob.exp < 0) {
      fail('exp', 'Required finite number >= 0.');
    }

    if (!isFiniteNumber(mob.speed) || mob.speed <= 0) {
      fail('speed', 'Required finite number > 0.');
    }

    if (!isFiniteNumber(mob.aggroRange) || mob.aggroRange < 0) {
      fail('aggroRange', 'Required finite number >= 0.');
    }

    if (!isFiniteNumber(mob.leashRange) || mob.leashRange <= 0) {
      fail('leashRange', 'Required finite number > 0.');
    }

    if (!isFiniteNumber(mob.attackInterval) || mob.attackInterval <= 0) {
      fail('attackInterval', 'Required finite number > 0.');
    }

    if (!isNonEmptyString(mob.ai) || !VALID_MONSTER_AIS.includes(mob.ai)) {
      fail('ai', `Must be one of [${VALID_MONSTER_AIS.join(', ')}].`);
    }

    if (!isNonEmptyString(mob.dropTable)) {
      fail('dropTable', 'Required non-empty dropTable string.');
    }

    if (!isNonEmptyString(mob.sprite)) {
      fail('sprite', 'Required non-empty sprite string.');
    }

    const normalizedTags = validateMonsterTagsArray(mob.tags, fail, 'tags');

    if (mob.patterns !== undefined) {
      if (!Array.isArray(mob.patterns)) {
        fail('patterns', 'Optional field "patterns" must be an array.');
      } else {
        const seenPatternIds = new Set();
        mob.patterns.forEach((pat, pIdx) => {
          const pField = (sub) => `patterns[${pIdx}].${sub}`;
          if (!isPlainObject(pat)) {
            fail(`patterns[${pIdx}]`, 'Boss pattern entry must be an object.');
            return;
          }
          if (!isNonEmptyString(pat.id) || !ID_PATTERN.test(pat.id)) {
            fail(pField('id'), 'Required lowercase alphanumeric/underscore id (/^[a-z0-9_]+$/).');
          } else if (seenPatternIds.has(pat.id)) {
            fail(pField('id'), `Duplicate pattern id "${pat.id}" in monster "${entryId}".`);
          } else {
            seenPatternIds.add(pat.id);
          }

          if (!isNonEmptyString(pat.name)) {
            fail(pField('name'), 'Required non-empty pattern name string.');
          }

          if (!isNonEmptyString(pat.shape) || !VALID_BOSS_PATTERN_SHAPES.includes(pat.shape)) {
            fail(
              pField('shape'),
              `Must be one of [${VALID_BOSS_PATTERN_SHAPES.join(', ')}].`
            );
          } else if (pat.shape === 'circle') {
            if (!isFiniteNumber(pat.radius) || pat.radius <= 0) {
              fail(pField('radius'), 'Circle pattern requires finite radius > 0.');
            }
          } else if (pat.shape === 'line') {
            if (!isFiniteNumber(pat.width) || pat.width <= 0) {
              fail(pField('width'), 'Line pattern requires finite width > 0.');
            }
            if (!isFiniteNumber(pat.length) || pat.length <= 0) {
              fail(pField('length'), 'Line pattern requires finite length > 0.');
            }
          } else if (pat.shape === 'cone') {
            const coneReach = pat.radius ?? pat.length;
            if (!isFiniteNumber(coneReach) || coneReach <= 0) {
              fail(pField('radius'), 'Cone pattern requires finite radius or length > 0.');
            }
            const coneAngle = pat.angleDeg ?? pat.angle;
            if (
              coneAngle !== undefined &&
              (!isFiniteNumber(coneAngle) || coneAngle <= 0 || coneAngle > 360)
            ) {
              fail(pField('angleDeg'), 'Optional cone angleDeg must be in (0, 360].');
            }
          }

          if (pat.anchor !== undefined && pat.anchor !== 'self' && pat.anchor !== 'target') {
            fail(pField('anchor'), 'Optional anchor must be "self" or "target".');
          }

          const hasWindup =
            pat.windupTicks !== undefined ||
            pat.windupMs !== undefined ||
            pat.windupSec !== undefined;
          if (!hasWindup) {
            fail(pField('windupTicks'), 'Pattern requires windupTicks, windupMs, or windupSec.');
          } else {
            for (const wk of ['windupTicks', 'windupMs', 'windupSec']) {
              if (pat[wk] !== undefined && (!isFiniteNumber(pat[wk]) || pat[wk] <= 0)) {
                fail(pField(wk), `Field "${wk}" must be a finite number > 0.`);
              }
            }
          }

          const hasCooldown =
            pat.cooldownTicks !== undefined ||
            pat.cooldownMs !== undefined ||
            pat.cooldownSec !== undefined;
          if (!hasCooldown) {
            fail(
              pField('cooldownTicks'),
              'Pattern requires cooldownTicks, cooldownMs, or cooldownSec.'
            );
          } else {
            for (const ck of ['cooldownTicks', 'cooldownMs', 'cooldownSec']) {
              if (pat[ck] !== undefined && (!isFiniteNumber(pat[ck]) || pat[ck] < 0)) {
                fail(pField(ck), `Field "${ck}" must be a finite number >= 0.`);
              }
            }
          }

          const hasDmgMult = pat.damageMultiplier !== undefined;
          const hasFixedDmg = pat.fixedDamage !== undefined;
          if (!hasDmgMult && !hasFixedDmg) {
            fail(
              pField('damageMultiplier'),
              'Pattern requires damageMultiplier or fixedDamage.'
            );
          }
          if (hasDmgMult && (!isFiniteNumber(pat.damageMultiplier) || pat.damageMultiplier <= 0)) {
            fail(pField('damageMultiplier'), 'Optional damageMultiplier must be > 0.');
          }
          if (hasFixedDmg && (!isFiniteNumber(pat.fixedDamage) || pat.fixedDamage <= 0)) {
            fail(pField('fixedDamage'), 'Optional fixedDamage must be > 0.');
          }
        });
      }
    }

    if (entryOk) {
      seenIds.add(mob.id);
      valid.push({
        ...mob,
        tags: normalizedTags
      });
    }
  });

  return {
    ok: strict ? errors.length === 0 : true,
    valid,
    errors
  };
}

export function validateMapsDoc(
  doc,
  { file = 'data/maps.json', logger = console.warn, strict = false } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!checkRootVersion(doc, report)) {
    return { ok: false, valid: [], errors };
  }
  if (!Array.isArray(doc.maps)) {
    report('$root', 'maps', 'Field "maps" must be an array.');
    return { ok: false, valid: [], errors };
  }

  const valid = [];
  const seenIds = new Set();

  doc.maps.forEach((mapDef, idx) => {
    const fallbackId = `#${idx}`;
    if (!isPlainObject(mapDef)) {
      report(fallbackId, '$entry', 'Map entry must be an object.');
      return;
    }

    const entryId = isNonEmptyString(mapDef.id) ? mapDef.id : fallbackId;
    let entryOk = true;
    const fail = (field, msg) => {
      entryOk = false;
      report(entryId, field, msg);
    };

    if (!isNonEmptyString(mapDef.id) || !ID_PATTERN.test(mapDef.id)) {
      fail('id', 'Required lowercase alphanumeric/underscore id (/^[a-z0-9_]+$/).');
    } else if (seenIds.has(mapDef.id)) {
      fail('id', `Duplicate map id "${mapDef.id}".`);
    }

    if (!isNonEmptyString(mapDef.name)) {
      fail('name', 'Required non-empty string.');
    }

    if (!isNonEmptyString(mapDef.type) || !VALID_MAP_TYPES.includes(mapDef.type)) {
      fail('type', `Must be one of [${VALID_MAP_TYPES.join(', ')}].`);
    }

    if (!isNonEmptyString(mapDef.tileset)) {
      fail('tileset', 'Required non-empty tileset string.');
    }

    if (typeof mapDef.width !== 'number' || !Number.isInteger(mapDef.width) || mapDef.width < 10) {
      fail('width', 'Required integer >= 10.');
    }

    if (typeof mapDef.height !== 'number' || !Number.isInteger(mapDef.height) || mapDef.height < 10) {
      fail('height', 'Required integer >= 10.');
    }

    if (typeof mapDef.safe !== 'boolean') {
      fail('safe', 'Required boolean.');
    }

    if (
      mapDef.monsterSyncMode !== undefined &&
      (!isNonEmptyString(mapDef.monsterSyncMode) ||
        !VALID_MONSTER_SYNC_MODES.includes(mapDef.monsterSyncMode))
    ) {
      fail(
        'monsterSyncMode',
        `Optional field "monsterSyncMode" must be one of [${VALID_MONSTER_SYNC_MODES.join(', ')}].`
      );
    }

    if (!Array.isArray(mapDef.spawns)) {
      fail('spawns', 'Required array.');
    } else {
      mapDef.spawns.forEach((sp, sIdx) => {
        if (!isPlainObject(sp)) {
          fail(`spawns[${sIdx}]`, 'Spawn entry must be an object.');
          return;
        }
        if (!isNonEmptyString(sp.monsterId)) {
          fail(`spawns[${sIdx}].monsterId`, 'Spawn monsterId must be a non-empty string.');
        }
        if (!isFiniteNumber(sp.count) || sp.count < 1) {
          fail(`spawns[${sIdx}].count`, 'Spawn count must be a number >= 1.');
        }
      });
    }

    if (!Array.isArray(mapDef.portals)) {
      fail('portals', 'Required array.');
    } else {
      mapDef.portals.forEach((pt, pIdx) => {
        if (!isPlainObject(pt)) {
          fail(`portals[${pIdx}]`, 'Portal entry must be an object.');
          return;
        }
        if (!isFiniteNumber(pt.x)) fail(`portals[${pIdx}].x`, 'Portal x must be a finite number.');
        if (!isFiniteNumber(pt.y)) fail(`portals[${pIdx}].y`, 'Portal y must be a finite number.');
        if (!isNonEmptyString(pt.toMap)) {
          fail(`portals[${pIdx}].toMap`, 'Portal toMap must be a non-empty string.');
        }
        if (!isFiniteNumber(pt.toX)) {
          fail(`portals[${pIdx}].toX`, 'Portal toX must be a finite number.');
        }
        if (!isFiniteNumber(pt.toY)) {
          fail(`portals[${pIdx}].toY`, 'Portal toY must be a finite number.');
        }
      });
    }

    if (entryOk) {
      seenIds.add(mapDef.id);
      valid.push(mapDef);
    }
  });

  return {
    ok: strict ? errors.length === 0 : true,
    valid,
    errors
  };
}

export function validateTalentsDoc(
  doc,
  { file = 'data/talents.json', logger = console.warn, strict = false } = {}
) {
  const errors = [];
  const report = createReporter(file, logger, errors);

  if (!checkRootVersion(doc, report)) {
    return { ok: false, valid: [], errors };
  }

  const maxTalentPoints = Number(doc.maxTalentPoints);
  if (
    !Number.isInteger(maxTalentPoints) ||
    maxTalentPoints < 3 ||
    maxTalentPoints > EXPECTED_MAX_LEVEL
  ) {
    report(
      '$root',
      'maxTalentPoints',
      `Required integer maxTalentPoints in [3, ${EXPECTED_MAX_LEVEL}].`
    );
  }
  if (
    doc.unlockStartLevel !== undefined &&
    (!Number.isInteger(doc.unlockStartLevel) ||
      doc.unlockStartLevel < 1 ||
      doc.unlockStartLevel > EXPECTED_MAX_LEVEL)
  ) {
    report(
      '$root',
      'unlockStartLevel',
      `Optional integer unlockStartLevel must be in [1, ${EXPECTED_MAX_LEVEL}].`
    );
  }
  if (
    doc.levelStep !== undefined &&
    (!Number.isInteger(doc.levelStep) || doc.levelStep < 1 || doc.levelStep > 10)
  ) {
    report('$root', 'levelStep', 'Optional integer levelStep must be in [1, 10].');
  }

  if (!Array.isArray(doc.trees)) {
    report('$root', 'trees', 'Field "trees" must be an array.');
    return { ok: false, valid: [], errors };
  }

  const valid = [];
  const seenClassIds = new Set();
  const seenGlobalNodeIds = new Set();

  doc.trees.forEach((tree, tIdx) => {
    const fallbackId = `#tree_${tIdx}`;
    if (!isPlainObject(tree)) {
      report(fallbackId, '$entry', 'Talent tree entry must be an object.');
      return;
    }

    const classId = isNonEmptyString(tree.classId) ? tree.classId : fallbackId;
    let treeOk = true;
    const fail = (field, msg) => {
      treeOk = false;
      report(classId, field, msg);
    };

    if (!isNonEmptyString(tree.classId) || !ID_PATTERN.test(tree.classId)) {
      fail('classId', 'Required lowercase alphanumeric/underscore classId (/^[a-z0-9_]+$/).');
    } else if (seenClassIds.has(tree.classId)) {
      fail('classId', `Duplicate talent tree for classId "${tree.classId}".`);
    }

    if (!isNonEmptyString(tree.name)) {
      fail('name', 'Required non-empty talent tree name string.');
    }

    if (!Array.isArray(tree.nodes) || tree.nodes.length < 6) {
      fail('nodes', 'Required "nodes" array with at least 6 talent nodes per class.');
    } else {
      const localNodesById = new Map();
      const tiersSeen = new Set();
      let sumMaxRank = 0;

      tree.nodes.forEach((node, nIdx) => {
        const nField = (sub) => `nodes[${nIdx}].${sub}`;
        if (!isPlainObject(node)) {
          fail(`nodes[${nIdx}]`, 'Talent node must be an object.');
          return;
        }

        if (!isNonEmptyString(node.id) || !ID_PATTERN.test(node.id)) {
          fail(nField('id'), 'Required lowercase alphanumeric/underscore id (/^[a-z0-9_]+$/).');
        } else if (seenGlobalNodeIds.has(node.id) || localNodesById.has(node.id)) {
          fail(nField('id'), `Duplicate talent node id "${node.id}".`);
        }

        if (!isNonEmptyString(node.name)) {
          fail(nField('name'), 'Required non-empty talent name string.');
        }

        if (!isNonEmptyString(node.desc)) {
          fail(nField('desc'), 'Required non-empty talent desc string.');
        }

        if (!Number.isInteger(node.tier) || node.tier < 1 || node.tier > 3) {
          fail(nField('tier'), 'Talent tier must be an integer 1, 2, or 3.');
        } else {
          tiersSeen.add(node.tier);
        }

        if (!isNonEmptyString(node.branch) || !VALID_TALENT_BRANCHES.includes(node.branch)) {
          fail(nField('branch'), `Must be one of [${VALID_TALENT_BRANCHES.join(', ')}].`);
        }

        if (!Number.isInteger(node.maxRank) || node.maxRank < 1 || node.maxRank > 10) {
          fail(nField('maxRank'), 'Required integer maxRank in [1, 10].');
        } else {
          sumMaxRank += node.maxRank;
        }

        if (
          !Number.isInteger(node.requiredTreePoints) ||
          node.requiredTreePoints < 0 ||
          (Number.isInteger(maxTalentPoints) && node.requiredTreePoints >= maxTalentPoints)
        ) {
          fail(
            nField('requiredTreePoints'),
            'Required integer requiredTreePoints >= 0 and < maxTalentPoints.'
          );
        } else if (node.tier === 1 && node.requiredTreePoints !== 0) {
          fail(nField('requiredTreePoints'), 'Tier 1 talents must have requiredTreePoints === 0.');
        } else if ((node.tier === 2 || node.tier === 3) && node.requiredTreePoints <= 0) {
          fail(
            nField('requiredTreePoints'),
            'Tier 2 and Tier 3 talents must have requiredTreePoints > 0.'
          );
        }

        if (node.requiresTalentId !== undefined && node.requiresTalentId !== null) {
          if (!isNonEmptyString(node.requiresTalentId) || !ID_PATTERN.test(node.requiresTalentId)) {
            fail(nField('requiresTalentId'), 'Optional requiresTalentId must match /^[a-z0-9_]+$/.');
          }
          if (node.requiresTalentRank !== undefined) {
            if (!Number.isInteger(node.requiresTalentRank) || node.requiresTalentRank < 1) {
              fail(nField('requiresTalentRank'), 'Optional requiresTalentRank must be integer >= 1.');
            }
          }
        }

        if (!isPlainObject(node.effectsPerRank)) {
          fail(nField('effectsPerRank'), 'Required non-empty effectsPerRank object.');
        } else {
          const effectKeys = Object.keys(node.effectsPerRank);
          if (effectKeys.length === 0) {
            fail(nField('effectsPerRank'), 'effectsPerRank must define at least 1 stat modifier.');
          }
          for (const ek of effectKeys) {
            if (!VALID_TALENT_EFFECT_KEYS.includes(ek)) {
              fail(
                nField(`effectsPerRank.${ek}`),
                `Unknown effect key "${ek}". Valid keys: [${VALID_TALENT_EFFECT_KEYS.join(', ')}].`
              );
            } else if (!isFiniteNumber(node.effectsPerRank[ek]) || node.effectsPerRank[ek] <= 0) {
              fail(
                nField(`effectsPerRank.${ek}`),
                `Effect value for "${ek}" must be a finite number > 0.`
              );
            }
          }
        }

        if (isNonEmptyString(node.id)) {
          localNodesById.set(node.id, node);
        }
      });

      if (!tiersSeen.has(1) || !tiersSeen.has(2) || !tiersSeen.has(3)) {
        fail('nodes', 'Each class talent tree must include Tier 1, Tier 2, and Tier 3 nodes.');
      }

      if (Number.isInteger(maxTalentPoints) && sumMaxRank <= maxTalentPoints) {
        fail(
          'nodes',
          `Total maxRank sum (${sumMaxRank}) must exceed maxTalentPoints (${maxTalentPoints}) to enforce build choice.`
        );
      }

      tree.nodes.forEach((node, nIdx) => {
        if (!isPlainObject(node) || !node.requiresTalentId) return;
        const prereq = localNodesById.get(node.requiresTalentId);
        const nField = (sub) => `nodes[${nIdx}].${sub}`;
        if (!prereq) {
          fail(
            nField('requiresTalentId'),
            `Prerequisite talent "${node.requiresTalentId}" does not exist in "${classId}" tree.`
          );
        } else {
          if (prereq.tier >= node.tier) {
            fail(
              nField('requiresTalentId'),
              `Prerequisite talent "${prereq.id}" (tier ${prereq.tier}) must be in a lower tier than "${node.id}" (tier ${node.tier}).`
            );
          }
          const reqRank = node.requiresTalentRank ?? 1;
          if (Number.isInteger(prereq.maxRank) && reqRank > prereq.maxRank) {
            fail(
              nField('requiresTalentRank'),
              `requiresTalentRank (${reqRank}) exceeds prerequisite "${prereq.id}" maxRank (${prereq.maxRank}).`
            );
          }
        }
      });
    }

    if (treeOk) {
      seenClassIds.add(tree.classId);
      tree.nodes.forEach((n) => seenGlobalNodeIds.add(n.id));
      valid.push({
        ...tree,
        id: tree.classId
      });
    }
  });

  return {
    ok: strict ? errors.length === 0 : true,
    valid,
    errors
  };
}
