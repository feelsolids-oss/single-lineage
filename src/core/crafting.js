/* ==========================================================================
   crafting.js - [Phase C4] 대장장이 '철루' 제작(크래프팅) 및 '비전 각인서' 습득 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 / Supabase RPC 의존 0건 (Node Vitest · UI · 엔진 공용)
   - 제작 레시피 목록 필터링, 수량(1~99 / 비스택 장비 1 고정) 정규화,
     보유 재료·크로니아·가방 용량 충족 여부 및 부족분·예상 차감/지급 결과 순수 산출
   - 비전 각인서 습득 자격(직업 일치·요구 레벨·미습득 여부·보유 수량) 순수 판정
   ========================================================================== */

export const CRAFT_MIN_QTY = 1;
export const CRAFT_MAX_QTY = 99;
export const CRAFT_MAX_STACK_CAP = 9999;
export const CRAFT_MAX_STACK_BAG_SLOTS = 50;
export const CRAFT_MAX_EQUIP_BAG_SLOTS = 150;
export const CRAFT_MAX_TOTAL_CHARACTER_ITEM_ROWS = 1150;

export const CRAFT_CATEGORIES = Object.freeze(['all', 'weapon', 'armor', 'arcane']);

export const CRAFT_CATEGORY_LABELS = Object.freeze({
  all: '전체',
  weapon: '무기 단조',
  armor: '방어구·장신구',
  arcane: '비전 합성'
});

export const CRAFT_REJECT_CODES = Object.freeze({
  OK: 'OK',
  INVALID_RECIPE: 'INVALID_RECIPE',
  INVALID_RESULT_ITEM: 'INVALID_RESULT_ITEM',
  INVALID_QTY: 'INVALID_QTY',
  NON_STACKABLE_MULTI_QTY: 'NON_STACKABLE_MULTI_QTY',
  INSUFFICIENT_CRONIA: 'INSUFFICIENT_CRONIA',
  INSUFFICIENT_MATERIALS: 'INSUFFICIENT_MATERIALS',
  STACK_CAP_EXCEEDED: 'STACK_CAP_EXCEEDED',
  INVENTORY_FULL: 'INVENTORY_FULL'
});

export const TOME_LEARN_CODES = Object.freeze({
  OK: 'OK',
  INVALID_TOME: 'INVALID_TOME',
  INVALID_SKILL: 'INVALID_SKILL',
  CLASS_MISMATCH: 'CLASS_MISMATCH',
  LEVEL_TOO_LOW: 'LEVEL_TOO_LOW',
  ALREADY_LEARNED: 'ALREADY_LEARNED',
  TOME_NOT_OWNED: 'TOME_NOT_OWNED'
});

const SKILL_ID_PATTERN = /^[a-z0-9_]+$/;

/**
 * 서버/클라이언트 해금 스킬 목록을 중복 없는 유효 ID 배열로 정화한다.
 */
export function sanitizeUnlockedSkills(rawUnlockedSkills) {
  const out = [];
  const seen = new Set();
  const source =
    rawUnlockedSkills instanceof Set
      ? Array.from(rawUnlockedSkills)
      : Array.isArray(rawUnlockedSkills)
        ? rawUnlockedSkills
        : [];
  for (const raw of source) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim();
    if (!clean || !SKILL_ID_PATTERN.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * 플레이어 런타임 객체 또는 원시 스냅샷으로부터 제작 평가용 보유 자산 스냅샷을 추출한다.
 */
export function extractCraftingInventorySnapshot(playerOrSnapshot = null) {
  const src = playerOrSnapshot && typeof playerOrSnapshot === 'object' ? playerOrSnapshot : {};
  const cur = Math.max(0, Math.floor(Number(src.cur ?? src.gold ?? 0)));
  const rawStocks =
    src.stocks && typeof src.stocks === 'object'
      ? src.stocks
      : src.consumables && typeof src.consumables === 'object'
        ? src.consumables
        : {};
  const stocks = {};
  let usedStackSlots = 0;
  for (const [itemId, rawQty] of Object.entries(rawStocks)) {
    const cleanQty = Math.max(0, Math.floor(Number(rawQty) || 0));
    if (cleanQty > 0) {
      stocks[itemId] = cleanQty;
      usedStackSlots += 1;
    }
  }
  if (Number.isInteger(src.usedStackSlots) && src.usedStackSlots >= usedStackSlots) {
    usedStackSlots = src.usedStackSlots;
  }

  const bagEquipCount = Number.isInteger(src.bagEquipCount)
    ? Math.max(0, src.bagEquipCount)
    : Array.isArray(src.bagEquips)
      ? src.bagEquips.length
      : 0;

  const equippedCount = Number.isInteger(src.equippedCount)
    ? Math.max(0, src.equippedCount)
    : src.equipment && typeof src.equipment === 'object'
      ? Object.values(src.equipment).filter(Boolean).length
      : 0;

  const warehouseCount = Number.isInteger(src.warehouseCount)
    ? Math.max(0, src.warehouseCount)
    : Array.isArray(src.warehouse?.equips)
      ? src.warehouse.equips.length
      : 0;

  return {
    cur,
    stocks,
    usedStackSlots,
    bagEquipCount,
    totalItemRows: equippedCount + usedStackSlots + bagEquipCount + warehouseCount,
    unlockedSkills: sanitizeUnlockedSkills(src.unlockedSkills ?? src.unlocked_skills)
  };
}

/**
 * 스택 여부에 따라 제작 수량을 [1..99] (비스택 장비는 1 고정)으로 클램핑한다.
 */
export function clampCraftQuantity(rawQty, { stackable = false, maxQty = CRAFT_MAX_QTY } = {}) {
  if (!stackable) return 1;
  const cap = Math.max(CRAFT_MIN_QTY, Math.min(CRAFT_MAX_QTY, Math.floor(Number(maxQty) || CRAFT_MAX_QTY)));
  const n = Math.floor(Number(rawQty));
  if (!Number.isFinite(n) || n < CRAFT_MIN_QTY) return CRAFT_MIN_QTY;
  return Math.min(cap, n);
}

/**
 * 레시피 목록 조회 및 카테고리 필터링
 */
export function listCraftRecipes(
  recipes = [],
  { category = 'all', classId = null, itemsById = null } = {}
) {
  const source = Array.isArray(recipes)
    ? recipes
    : recipes && typeof recipes === 'object'
      ? Object.values(recipes)
      : [];
  const normCat = CRAFT_CATEGORIES.includes(category) ? category : 'all';
  const filtered = source.filter((r) => {
    if (!r || typeof r !== 'object' || !r.id) return false;
    if (normCat !== 'all' && r.category !== normCat) return false;
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (classId && itemsById) {
      const itemA = itemsById[a.resultItemId] || null;
      const itemB = itemsById[b.resultItemId] || null;
      const matchA = isRecipePreferredForClass(itemA, classId) ? 0 : 1;
      const matchB = isRecipePreferredForClass(itemB, classId) ? 0 : 1;
      if (matchA !== matchB) return matchA - matchB;
    }
    const orderDiff = (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0);
    if (orderDiff !== 0) return orderDiff;
    return String(a.id).localeCompare(String(b.id));
  });
}

function isRecipePreferredForClass(resultItem, classId) {
  if (!resultItem || !classId) return false;
  if (resultItem.kind === 'skill_tome') {
    return resultItem.requiredClass === classId;
  }
  if (Array.isArray(resultItem.classes) && resultItem.classes.length === 1) {
    return resultItem.classes[0] === classId;
  }
  return false;
}

/**
 * 보유 크로니아·재료·가방 슬롯/스택 한도 기준 최대 제작 가능 횟수(0~99, 비스택은 0~1)를 계산한다.
 */
export function calcMaxCraftableQuantity({
  recipe = null,
  resultItem = null,
  snapshot = null
} = {}) {
  if (!recipe || !resultItem) return 0;
  const snap = snapshot || extractCraftingInventorySnapshot(null);
  const stackable = resultItem.stackable === true;
  const unitOutput = Math.max(1, Math.floor(Number(recipe.resultQty) || 1));
  const unitCronia = Math.max(0, Math.floor(Number(recipe.croniaCost) || 0));

  let maxByResources = stackable ? CRAFT_MAX_QTY : 1;
  if (unitCronia > 0) {
    maxByResources = Math.min(maxByResources, Math.floor(snap.cur / unitCronia));
  }

  const materials = Array.isArray(recipe.materials) ? recipe.materials : [];
  if (materials.length === 0) return 0;

  for (const mat of materials) {
    const reqUnit = Math.max(1, Math.floor(Number(mat?.qty) || 1));
    const owned = Math.max(0, Math.floor(Number(snap.stocks[mat?.itemId]) || 0));
    maxByResources = Math.min(maxByResources, Math.floor(owned / reqUnit));
  }
  if (maxByResources <= 0) return 0;

  if (!stackable) {
    if (snap.bagEquipCount + unitOutput > CRAFT_MAX_EQUIP_BAG_SLOTS) return 0;
    const freedRows = countFreedRowsIfCrafted(materials, snap.stocks, 1);
    if (snap.totalItemRows - freedRows + unitOutput > CRAFT_MAX_TOTAL_CHARACTER_ITEM_ROWS) return 0;
    return 1;
  }

  const currentResultOwned = Math.max(0, Math.floor(Number(snap.stocks[resultItem.id]) || 0));
  const maxByStackCap = Math.floor(Math.max(0, CRAFT_MAX_STACK_CAP - currentResultOwned) / unitOutput);
  const upper = Math.min(maxByResources, maxByStackCap);
  if (upper <= 0) return 0;

  // 신규 스택 슬롯을 열어야 할 경우(기존 보유 0개), 재료 전량 소진으로 비는 슬롯까지 고려해 최댓값 탐색
  for (let q = upper; q >= 1; q -= 1) {
    const freedRows = countFreedRowsIfCrafted(materials, snap.stocks, q);
    const addRow = currentResultOwned > 0 ? 0 : 1;
    if (
      snap.usedStackSlots - freedRows + addRow <= CRAFT_MAX_STACK_BAG_SLOTS &&
      snap.totalItemRows - freedRows + addRow <= CRAFT_MAX_TOTAL_CHARACTER_ITEM_ROWS
    ) {
      return q;
    }
  }
  return 0;
}

function countFreedRowsIfCrafted(materials, stocks, craftQty) {
  let freed = 0;
  for (const mat of materials) {
    const owned = Math.max(0, Math.floor(Number(stocks[mat?.itemId]) || 0));
    const spent = Math.max(1, Math.floor(Number(mat?.qty) || 1)) * craftQty;
    if (owned > 0 && owned === spent) {
      freed += 1;
    }
  }
  return freed;
}

/**
 * 단일 레시피 제작 자격·부족분·예상 차감/지급 결과를 순수 평가한다.
 */
export function evaluateCraftRecipe({
  recipe = null,
  qty = 1,
  player = null,
  cur = null,
  stocks = null,
  bagEquipCount = null,
  itemsById = {}
} = {}) {
  if (!recipe || typeof recipe !== 'object' || !recipe.id || !Array.isArray(recipe.materials) || recipe.materials.length === 0) {
    return {
      canCraft: false,
      code: CRAFT_REJECT_CODES.INVALID_RECIPE,
      recipe: null,
      resultItem: null,
      requestedQty: qty,
      effectiveQty: 0,
      maxCraftableQty: 0,
      totalCroniaCost: 0,
      availableCronia: 0,
      deficitCronia: 0,
      materials: [],
      missingMaterials: [],
      expectedOutcome: null
    };
  }

  const catalog = itemsById && typeof itemsById === 'object' ? itemsById : {};
  const resultItem = catalog[recipe.resultItemId] || null;
  if (!resultItem || typeof resultItem !== 'object') {
    return {
      canCraft: false,
      code: CRAFT_REJECT_CODES.INVALID_RESULT_ITEM,
      recipe,
      resultItem: null,
      requestedQty: qty,
      effectiveQty: 0,
      maxCraftableQty: 0,
      totalCroniaCost: 0,
      availableCronia: 0,
      deficitCronia: 0,
      materials: [],
      missingMaterials: [],
      expectedOutcome: null
    };
  }

  const snap = player
    ? extractCraftingInventorySnapshot(player)
    : extractCraftingInventorySnapshot({
        cur: cur ?? 0,
        stocks: stocks || {},
        bagEquipCount: bagEquipCount ?? 0
      });

  const stackable = resultItem.stackable === true;
  const maxCraftableQty = calcMaxCraftableQuantity({ recipe, resultItem, snapshot: snap });

  const numericQty = Number(qty);
  const isIntQty = Number.isInteger(numericQty);
  let qtyRejectCode = null;
  if (!isIntQty || numericQty < CRAFT_MIN_QTY || numericQty > CRAFT_MAX_QTY) {
    qtyRejectCode = CRAFT_REJECT_CODES.INVALID_QTY;
  } else if (!stackable && numericQty !== 1) {
    qtyRejectCode = CRAFT_REJECT_CODES.NON_STACKABLE_MULTI_QTY;
  }

  const evalQty = qtyRejectCode
    ? clampCraftQuantity(qty, { stackable })
    : numericQty;

  const unitCronia = Math.max(0, Math.floor(Number(recipe.croniaCost) || 0));
  const totalCroniaCost = unitCronia * evalQty;
  const deficitCronia = Math.max(0, totalCroniaCost - snap.cur);

  const materials = recipe.materials.map((mat) => {
    const matTpl = catalog[mat.itemId] || null;
    const unitQty = Math.max(1, Math.floor(Number(mat.qty) || 1));
    const requiredQty = unitQty * evalQty;
    const ownedQty = Math.max(0, Math.floor(Number(snap.stocks[mat.itemId]) || 0));
    const deficitQty = Math.max(0, requiredQty - ownedQty);
    return {
      itemId: mat.itemId,
      itemName: matTpl?.name || mat.itemId,
      shortName: matTpl?.shortName || matTpl?.name || mat.itemId,
      sprite: matTpl?.sprite || matTpl?.iconType || mat.itemId,
      grade: matTpl?.grade || 'common',
      unitQty,
      requiredQty,
      ownedQty,
      deficitQty,
      sufficient: deficitQty === 0
    };
  });

  const missingMaterials = materials.filter((m) => !m.sufficient);
  const unitOutput = Math.max(1, Math.floor(Number(recipe.resultQty) || 1));
  const totalOutputQty = unitOutput * evalQty;

  let code = CRAFT_REJECT_CODES.OK;
  if (qtyRejectCode) {
    code = qtyRejectCode;
  } else if (missingMaterials.length > 0) {
    code = CRAFT_REJECT_CODES.INSUFFICIENT_MATERIALS;
  } else if (deficitCronia > 0) {
    code = CRAFT_REJECT_CODES.INSUFFICIENT_CRONIA;
  } else if (stackable) {
    const currentOwned = Math.max(0, Math.floor(Number(snap.stocks[resultItem.id]) || 0));
    const freedRows = countFreedRowsIfCrafted(recipe.materials, snap.stocks, evalQty);
    const addRow = currentOwned > 0 ? 0 : 1;
    if (currentOwned + totalOutputQty > CRAFT_MAX_STACK_CAP) {
      code = CRAFT_REJECT_CODES.STACK_CAP_EXCEEDED;
    } else if (
      snap.usedStackSlots - freedRows + addRow > CRAFT_MAX_STACK_BAG_SLOTS ||
      snap.totalItemRows - freedRows + addRow > CRAFT_MAX_TOTAL_CHARACTER_ITEM_ROWS
    ) {
      code = CRAFT_REJECT_CODES.INVENTORY_FULL;
    }
  } else {
    const freedRows = countFreedRowsIfCrafted(recipe.materials, snap.stocks, evalQty);
    if (
      snap.bagEquipCount + totalOutputQty > CRAFT_MAX_EQUIP_BAG_SLOTS ||
      snap.totalItemRows - freedRows + totalOutputQty > CRAFT_MAX_TOTAL_CHARACTER_ITEM_ROWS
    ) {
      code = CRAFT_REJECT_CODES.INVENTORY_FULL;
    }
  }

  const canCraft = code === CRAFT_REJECT_CODES.OK;
  let expectedOutcome = null;
  if (canCraft) {
    const nextStocks = { ...snap.stocks };
    const materialDeductions = [];
    for (const m of materials) {
      const after = Math.max(0, m.ownedQty - m.requiredQty);
      if (after > 0) {
        nextStocks[m.itemId] = after;
      } else {
        delete nextStocks[m.itemId];
      }
      materialDeductions.push({
        itemId: m.itemId,
        deductedQty: m.requiredQty,
        beforeQty: m.ownedQty,
        afterQty: after
      });
    }
    if (stackable) {
      nextStocks[resultItem.id] = Math.max(0, Number(nextStocks[resultItem.id]) || 0) + totalOutputQty;
    }
    expectedOutcome = {
      recipeId: recipe.id,
      craftQty: evalQty,
      resultItemId: resultItem.id,
      resultItemName: resultItem.name,
      resultQty: totalOutputQty,
      stackable,
      curBefore: snap.cur,
      curAfter: snap.cur - totalCroniaCost,
      croniaSpent: totalCroniaCost,
      materialDeductions,
      stocksAfter: nextStocks,
      bagEquipCountAfter: stackable ? snap.bagEquipCount : snap.bagEquipCount + totalOutputQty
    };
  }

  return {
    canCraft,
    code,
    recipe,
    resultItem,
    stackable,
    requestedQty: qty,
    effectiveQty: evalQty,
    maxCraftableQty,
    unitCroniaCost: unitCronia,
    totalCroniaCost,
    availableCronia: snap.cur,
    deficitCronia,
    totalOutputQty,
    materials,
    missingMaterials,
    expectedOutcome
  };
}

/**
 * 비전 각인서(skill_tome) 습득 자격을 순수 검증한다.
 * - ALREADY_LEARNED 시 소모 없이 즉시 거부할 수 있도록 명확한 코드와 다음 해금 목록을 산출한다.
 */
export function evaluateSkillTomeLearn({
  player = null,
  tomeItem = null,
  skill = null,
  unlockedSkills = null
} = {}) {
  if (!tomeItem || typeof tomeItem !== 'object' || tomeItem.kind !== 'skill_tome' || !tomeItem.id || !tomeItem.skillId) {
    return {
      allowed: false,
      code: TOME_LEARN_CODES.INVALID_TOME,
      tomeItemId: tomeItem?.id || null,
      skillId: null
    };
  }

  if (skill !== null && skill !== undefined) {
    if (
      typeof skill !== 'object' ||
      skill.id !== tomeItem.skillId ||
      skill.unlockType !== 'tome' ||
      (skill.requiredTomeId && skill.requiredTomeId !== tomeItem.id)
    ) {
      return {
        allowed: false,
        code: TOME_LEARN_CODES.INVALID_SKILL,
        tomeItemId: tomeItem.id,
        skillId: tomeItem.skillId
      };
    }
  }

  const p = player && typeof player === 'object' ? player : {};
  const currentClass = String(p.classId ?? p.class_id ?? '').trim();
  const requiredClass = String(tomeItem.requiredClass || '').trim();
  const currentLevel = Math.max(1, Math.floor(Number(p.level) || 1));
  const requiredLevel = Math.max(
    1,
    Math.floor(Number(skill?.unlockLevel ?? tomeItem.requiredLevel ?? 1))
  );
  const currentUnlocked = sanitizeUnlockedSkills(
    unlockedSkills ?? p.unlockedSkills ?? p.unlocked_skills
  );
  const ownedQty = Math.max(
    0,
    Math.floor(Number(p.consumables?.[tomeItem.id] ?? p.stocks?.[tomeItem.id] ?? 0))
  );

  if (currentUnlocked.includes(tomeItem.skillId)) {
    return {
      allowed: false,
      code: TOME_LEARN_CODES.ALREADY_LEARNED,
      tomeItemId: tomeItem.id,
      skillId: tomeItem.skillId,
      requiredClass,
      currentClass,
      requiredLevel,
      currentLevel,
      deficitLevels: 0,
      ownedQty,
      nextUnlockedSkills: currentUnlocked,
      stockAfter: ownedQty
    };
  }

  if (!currentClass || currentClass !== requiredClass) {
    return {
      allowed: false,
      code: TOME_LEARN_CODES.CLASS_MISMATCH,
      tomeItemId: tomeItem.id,
      skillId: tomeItem.skillId,
      requiredClass,
      currentClass,
      requiredLevel,
      currentLevel,
      deficitLevels: Math.max(0, requiredLevel - currentLevel),
      ownedQty,
      nextUnlockedSkills: currentUnlocked,
      stockAfter: ownedQty
    };
  }

  if (currentLevel < requiredLevel) {
    return {
      allowed: false,
      code: TOME_LEARN_CODES.LEVEL_TOO_LOW,
      tomeItemId: tomeItem.id,
      skillId: tomeItem.skillId,
      requiredClass,
      currentClass,
      requiredLevel,
      currentLevel,
      deficitLevels: requiredLevel - currentLevel,
      ownedQty,
      nextUnlockedSkills: currentUnlocked,
      stockAfter: ownedQty
    };
  }

  if (ownedQty < 1) {
    return {
      allowed: false,
      code: TOME_LEARN_CODES.TOME_NOT_OWNED,
      tomeItemId: tomeItem.id,
      skillId: tomeItem.skillId,
      requiredClass,
      currentClass,
      requiredLevel,
      currentLevel,
      deficitLevels: 0,
      ownedQty: 0,
      nextUnlockedSkills: currentUnlocked,
      stockAfter: 0
    };
  }

  return {
    allowed: true,
    code: TOME_LEARN_CODES.OK,
    tomeItemId: tomeItem.id,
    skillId: tomeItem.skillId,
    requiredClass,
    currentClass,
    requiredLevel,
    currentLevel,
    deficitLevels: 0,
    ownedQty,
    nextUnlockedSkills: [...currentUnlocked, tomeItem.skillId],
    stockAfter: ownedQty - 1
  };
}
