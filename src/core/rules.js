/* ==========================================================================
   rules.js - 발트라 연대기 순수 전투·성장·강화·드롭 공식 모듈 (Stage 3 v2)
   - DOM / Canvas / 브라우저 전역 객체 의존 0건 (Node Vitest·시뮬레이터·브라우저 공용)
   - 비율 방어 감산(DEFENSE_CONSTANT=65), Lv.1~40 성장 곡선, 축복 +1~+3 도약, 강화 수수료
   ========================================================================== */

export const MAX_LEVEL = 40;
export const DEFENSE_CONSTANT = 65;

// 전설 아이템 드랍 쿨다운 (일시 완화 10초 | 기존 운영값: 86400초 / UTC 1일 1회)
export const LEGENDARY_COOLDOWN_SECONDS = 10; // previous: 86400 (1 day UTC daily cap)
export const LEGENDARY_COOLDOWN_MS = LEGENDARY_COOLDOWN_SECONDS * 1000;

// 중복 전설 분해 보상 (별철 +2)
export const SALVAGE_STAR_IRON_YIELD = 2;

// 자동사냥·자동버프 기본 설정 및 하위 호환 정규화
export const DEFAULT_AUTO_SETTINGS = Object.freeze({
  autoPotionPct: 70,
  autoReturnPct: 25,
  autoUseSkill: true,
  autoLoot: true,
  autoGreenPotion: false,
  autoPolymorph: false
});

export function normalizeAutoSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const potNum = Number(src.autoPotionPct);
  const retNum = Number(src.autoReturnPct);
  const normalized = {
    autoPotionPct: Number.isFinite(potNum) ? potNum : DEFAULT_AUTO_SETTINGS.autoPotionPct,
    autoReturnPct: Number.isFinite(retNum) ? retNum : DEFAULT_AUTO_SETTINGS.autoReturnPct,
    autoUseSkill:
      src.autoUseSkill !== undefined
        ? Boolean(src.autoUseSkill)
        : DEFAULT_AUTO_SETTINGS.autoUseSkill,
    autoLoot:
      src.autoLoot !== undefined
        ? Boolean(src.autoLoot)
        : DEFAULT_AUTO_SETTINGS.autoLoot,
    autoGreenPotion: Boolean(src.autoGreenPotion),
    autoPolymorph: Boolean(src.autoPolymorph)
  };
  if (typeof src.autoPolymorphId === 'string' && src.autoPolymorphId.trim().length > 0) {
    normalized.autoPolymorphId = src.autoPolymorphId.trim();
  }
  // [P12-2] 오토 세부 정책(선택 필드): 입력에 존재할 때만 범위 보정하여 보존 (기본값 객체 불변)
  const reserveNum = Number(src.mpReservePct);
  if (src.mpReservePct !== undefined && Number.isFinite(reserveNum)) {
    normalized.mpReservePct = Math.min(60, Math.max(0, Math.round(reserveNum)));
  }
  for (const key of ['autoAttackSkill', 'autoSurvivalSkill', 'basicReplaceEnabled']) {
    if (typeof src[key] === 'boolean') normalized[key] = src[key];
  }
  if (src.skillAuto && typeof src.skillAuto === 'object' && !Array.isArray(src.skillAuto)) {
    const cleanSkillAuto = {};
    for (const [skId, flag] of Object.entries(src.skillAuto)) {
      if (/^[a-z0-9_]+$/.test(skId) && typeof flag === 'boolean') {
        cleanSkillAuto[skId] = flag;
      }
    }
    if (Object.keys(cleanSkillAuto).length > 0) {
      normalized.skillAuto = cleanSkillAuto;
    }
  }
  return normalized;
}

export function evaluateAutoBuffTrigger({
  toggleOn = false,
  hp = 0,
  isDead = false,
  remainSec = 0,
  stock = 0,
  autoHunt = false,
  inCombat = false
} = {}) {
  if (!toggleOn) {
    return { shouldConsume: false, reason: 'TOGGLE_OFF', waitingForStock: false };
  }
  if (isDead || !(Number(hp) > 0)) {
    return { shouldConsume: false, reason: 'PLAYER_DEAD', waitingForStock: false };
  }
  if (!(Boolean(autoHunt) || Boolean(inCombat))) {
    return { shouldConsume: false, reason: 'IDLE_NON_COMBAT', waitingForStock: false };
  }
  if (Number(remainSec) > 0) {
    return { shouldConsume: false, reason: 'BUFF_ACTIVE', waitingForStock: false };
  }
  const cleanStock = Math.floor(Number(stock) || 0);
  if (cleanStock < 1) {
    return { shouldConsume: false, reason: 'OUT_OF_STOCK', waitingForStock: true };
  }
  return { shouldConsume: true, reason: 'READY', waitingForStock: false };
}

// 마법사(wizard) 기본공격 3x3 광역 미니 파이어볼 상수
export const WIZARD_BASIC_SPLASH_HALF_TILES = 1.5; // 주 타겟 중심 3x3 타일 영역 (|dx| <= 1.5, |dy| <= 1.5)
export const WIZARD_BASIC_PRIMARY_MULT = 1.0; // 주 타겟 100%
export const WIZARD_BASIC_SPLASH_MULT = 0.45; // 주변 스플래시 45% (반올림 후 최소 1)
export const WIZARD_BASIC_MAX_TARGETS = 4; // 주 타겟 1체 + 가장 가까운 주변 적 최대 3체
export const WIZARD_BASIC_INTERVAL_TEMPO_MULT = 1.13; // 기존 대비 +13% 주기 (약 0.885x 공속 템포)

export const ALIGNMENT_MIN = 0;
export const ALIGNMENT_MAX = 1000;
export const ALIGNMENT_DEFAULT = 500;
export const ALIGNMENT_CHAOTIC_MAX = 299;
export const ALIGNMENT_LAWFUL_MIN = 700;

export const PVP_BEGINNER_MAX_LEVEL = 5;
export const PVP_DAMAGE_FACTOR = 0.7;

const SAFE_ZONE_IDS = Object.freeze(
  new Set(['whisper_isle', 'village', 'town', 'safe', 'safe_zone', 'sanctuary'])
);

const GRADE_BASE_FEES = Object.freeze({
  common: 150,
  rare: 400,
  unique: 1100,
  hero: 1100,
  legendary: 2800,
  legend: 2800
});

export function isMaxLevel(level) {
  return Math.floor(Number(level) || 1) >= MAX_LEVEL;
}

export function calcExpNeeded(level) {
  const rawLv = Math.max(1, Math.floor(Number(level) || 1));
  const lv = Math.min(MAX_LEVEL, rawLv);
  const lateMult = lv >= 20 ? 1 + (lv - 19) * 0.06 : 1;
  return Math.floor(110 * Math.pow(lv, 2.35) * lateMult);
}

export function calcArmorMitigation(targetDef = 0, k = DEFENSE_CONSTANT) {
  const def = Number(targetDef) || 0;
  const c = Math.max(1, Number(k) || DEFENSE_CONSTANT);
  if (def >= 0) return c / (c + def);
  return 2 - c / (c - def);
}

export function calcMeleeDamage({
  atk,
  targetDef = 0,
  damageMult = 1.0,
  variance = 1.0,
  isCrit = false,
  isDouble = false
} = {}) {
  const mitigation = calcArmorMitigation(targetDef);
  let raw = Math.max(
    1,
    Math.max(0, Number(atk) || 0) *
      Number(damageMult || 1) *
      Number(variance || 1) *
      mitigation
  );
  if (isCrit) raw *= 1.60;
  if (isDouble) raw *= 1.75;
  return Math.max(1, Math.round(raw));
}

export function selectWizardSplashTargets(primaryTarget, candidates = [], opts = {}) {
  const halfExtent = Math.max(
    0.5,
    Number(opts.halfExtent ?? WIZARD_BASIC_SPLASH_HALF_TILES)
  );
  const maxTargets = Math.max(
    1,
    Math.floor(Number(opts.maxTargets ?? WIZARD_BASIC_MAX_TARGETS))
  );
  const hasAlivePrimary =
    Boolean(primaryTarget) && Number(primaryTarget.hp ?? 1) > 0;
  const cx = Number(
    opts.centerX !== undefined ? opts.centerX : primaryTarget?.x
  );
  const cy = Number(
    opts.centerY !== undefined ? opts.centerY : primaryTarget?.y
  );

  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    return hasAlivePrimary ? [primaryTarget] : [];
  }

  const splashPool = [];
  for (const m of candidates || []) {
    if (!m || m === primaryTarget) continue;
    if (Number(m.hp ?? 0) <= 0) continue;
    const mx = Number(m.x);
    const my = Number(m.y);
    if (!Number.isFinite(mx) || !Number.isFinite(my)) continue;
    const dx = Math.abs(mx - cx);
    const dy = Math.abs(my - cy);
    if (dx <= halfExtent && dy <= halfExtent) {
      splashPool.push({ mob: m, distSq: dx * dx + dy * dy });
    }
  }

  splashPool.sort((a, b) => a.distSq - b.distSq);
  const maxSplash = hasAlivePrimary ? Math.max(0, maxTargets - 1) : Math.max(0, maxTargets - 1);
  const pickedSplash = splashPool.slice(0, maxSplash).map((e) => e.mob);
  return hasAlivePrimary ? [primaryTarget, ...pickedSplash] : pickedSplash;
}

export function calcWizardSplashDamage({
  atk,
  targetDef = 0,
  isPrimary = false,
  variance = 1.0,
  isCrit = false
} = {}) {
  return calcMeleeDamage({
    atk,
    targetDef,
    damageMult: isPrimary ? WIZARD_BASIC_PRIMARY_MULT : WIZARD_BASIC_SPLASH_MULT,
    variance,
    isCrit,
    isDouble: false
  });
}

function resolveStarIronMaterialId(itemsById) {
  if (itemsById && typeof itemsById === 'object') {
    for (const [id, tpl] of Object.entries(itemsById)) {
      if (tpl && tpl.name === '별철') {
        return tpl.id || id;
      }
    }
    if (itemsById.star_iron) return itemsById.star_iron.id || 'star_iron';
  }
  return 'star_iron';
}

function getSalvageBagList(characterState) {
  if (!characterState || typeof characterState !== 'object') return null;
  if (Array.isArray(characterState.bagEquips)) return characterState.bagEquips;
  if (Array.isArray(characterState.inventory)) return characterState.inventory;
  return null;
}

function extractItemId(entry) {
  if (!entry || typeof entry !== 'object') return '';
  return String(entry.templateId || entry.itemId || entry.item_id || entry.id || '').trim();
}

function isLegendaryGrade(entry, tpl) {
  const grade = String(tpl?.grade || entry?.grade || '').toLowerCase();
  const rarity = String(tpl?.rarity || entry?.rarity || '').toLowerCase();
  return (
    grade === 'legendary' ||
    grade === 'legend' ||
    rarity === 'legendary' ||
    rarity === 'legend'
  );
}

export function canSalvageDuplicateLegendary(characterState, invIndex, itemsById = {}) {
  const bagList = getSalvageBagList(characterState);
  if (!bagList) {
    return { ok: false, code: 'INVALID_CHARACTER' };
  }
  const idx = Number(invIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= bagList.length) {
    return { ok: false, code: 'INVALID_SLOT' };
  }

  const entry = bagList[idx];
  const itemId = extractItemId(entry);
  if (!entry || !itemId) {
    return { ok: false, code: 'INVALID_ITEM' };
  }

  const equippedValues = Object.values(characterState.equipment || {}).filter(Boolean);
  if (
    entry.equipped === true ||
    entry.isEquipped === true ||
    equippedValues.includes(entry)
  ) {
    return { ok: false, code: 'ITEM_EQUIPPED' };
  }

  const tpl = itemsById?.[itemId] || null;
  if (!isLegendaryGrade(entry, tpl)) {
    return { ok: false, code: 'NOT_LEGENDARY' };
  }

  let totalOwned = 0;
  for (const eq of equippedValues) {
    if (extractItemId(eq) === itemId) totalOwned += 1;
  }
  for (const bagItem of bagList) {
    if (extractItemId(bagItem) === itemId) {
      totalOwned += Math.max(1, Math.floor(Number(bagItem.qty ?? bagItem.count ?? 1)));
    }
  }

  if (totalOwned < 2) {
    return { ok: false, code: 'NOT_DUPLICATE', totalOwned };
  }

  const materialId = resolveStarIronMaterialId(itemsById);
  return {
    ok: true,
    code: 'OK',
    itemId,
    totalOwned,
    materialId,
    addedQty: SALVAGE_STAR_IRON_YIELD
  };
}

export function salvageDuplicateLegendary(characterState, invIndex, itemsById = {}) {
  const check = canSalvageDuplicateLegendary(characterState, invIndex, itemsById);
  if (!check.ok) {
    return check;
  }

  const bagList = getSalvageBagList(characterState);
  const entry = bagList[invIndex];
  const entryQty = Math.max(1, Math.floor(Number(entry.qty ?? entry.count ?? 1)));
  if (entryQty > 1) {
    if (entry.qty !== undefined) entry.qty = entryQty - 1;
    else entry.count = entryQty - 1;
  } else {
    bagList.splice(invIndex, 1);
  }

  if (!characterState.consumables || typeof characterState.consumables !== 'object') {
    characterState.consumables = {};
  }
  const prevMatQty = Math.max(
    0,
    Math.floor(Number(characterState.consumables[check.materialId] || 0))
  );
  const newMaterialQty = prevMatQty + SALVAGE_STAR_IRON_YIELD;
  characterState.consumables[check.materialId] = newMaterialQty;

  return {
    ok: true,
    itemId: check.itemId,
    materialId: check.materialId,
    addedQty: SALVAGE_STAR_IRON_YIELD,
    remainingOwned: check.totalOwned - 1,
    newMaterialQty
  };
}

export function getEnchantChance(
  equipCategory,
  currentEnchant = 0,
  isBlessed = false,
  maxEnhance = null
) {
  const cap =
    Number.isFinite(maxEnhance) && maxEnhance > 0
      ? Math.floor(maxEnhance)
      : equipCategory === 'weapon'
        ? 12
        : 10;
  const safe = equipCategory === 'weapon' ? 6 : 4;
  const lv = Math.max(0, Math.floor(Number(currentEnchant) || 0));
  if (lv >= cap) return 0;
  if (lv < safe) return 1.0;

  const over = lv - safe;
  const baseRates = [0.48, 0.35, 0.24, 0.15, 0.10, 0.07];
  const rate = baseRates[Math.min(over, baseRates.length - 1)];

  if (isBlessed) {
    return Math.min(0.85, Number((rate + 0.10).toFixed(4)));
  }
  return rate;
}

export function getEnchantBonus(item) {
  if (!item) return { atk: 0, def: 0, hp: 0 };
  const lv = Math.max(0, Math.floor(Number(item.enchant) || 0));

  if (item.equipCategory === 'weapon') {
    const highBonus = lv >= 7 ? (lv - 6) * 4 : 0;
    return {
      atk: lv * 3 + highBonus,
      def: 0,
      hp: lv >= 7 ? (lv - 6) * 20 : 0
    };
  }

  const highBonus = lv >= 5 ? (lv - 4) * 2 : 0;
  return {
    atk: 0,
    def: lv * 2 + highBonus,
    hp: lv * 14
  };
}

export function rollEnchantStep(
  equipCategory,
  currentEnchant = 0,
  isBlessed = false,
  rng = Math.random,
  maxEnhance = null
) {
  const cap =
    Number.isFinite(maxEnhance) && maxEnhance > 0
      ? Math.floor(maxEnhance)
      : equipCategory === 'weapon'
        ? 12
        : 10;
  const safe = equipCategory === 'weapon' ? 6 : 4;
  const lv = Math.max(0, Math.floor(Number(currentEnchant) || 0));

  if (lv >= cap) {
    return {
      canAttempt: false,
      success: false,
      step: 0,
      nextEnchant: cap,
      destroyed: false,
      chance: 0
    };
  }

  const chance = getEnchantChance(equipCategory, lv, isBlessed, cap);
  const hit = chance >= 1.0 ? true : rng() < chance;

  if (!hit) {
    return {
      canAttempt: true,
      success: false,
      step: 0,
      nextEnchant: 0,
      destroyed: true,
      chance
    };
  }

  let rawStep = 1;
  if (isBlessed) {
    const r = rng();
    if (lv < safe) {
      rawStep = r < 0.50 ? 1 : r < 0.82 ? 2 : 3;
    } else if (lv <= safe + 2) {
      rawStep = r < 0.68 ? 1 : r < 0.92 ? 2 : 3;
    } else {
      rawStep = r < 0.85 ? 1 : 2;
    }
  }

  const nextEnchant = Math.min(cap, lv + rawStep);
  return {
    canAttempt: true,
    success: true,
    step: nextEnchant - lv,
    nextEnchant,
    destroyed: false,
    chance
  };
}

export function calcEnchantFee(item, isBlessed = false) {
  if (!item || typeof item !== 'object') return 0;
  const gradeKey = String(item.grade || item.rarity || 'common').toLowerCase();
  const baseFee = GRADE_BASE_FEES[gradeKey] ?? 150;
  const lv = Math.max(0, Math.floor(Number(item.enchant) || 0));
  const rawFee = baseFee * (1 + lv * 0.45) * (isBlessed ? 1.5 : 1.0);
  return Math.max(10, Math.round(rawFee / 10) * 10);
}

export function rollDrops(drops, rng = Math.random) {
  if (!Array.isArray(drops)) return [];
  const results = [];
  for (const entry of drops) {
    if (!entry || typeof entry.chance !== 'number') continue;
    if (rng() <= entry.chance) {
      results.push({ ...entry });
    }
  }
  return results;
}

export function rollCurrencyDrop(min, max, rng = Math.random) {
  const lo = Math.max(0, Math.floor(Number(min) || 0));
  const hi = Math.max(lo, Math.floor(Number(max) || lo));
  return Math.floor(lo + rng() * (hi - lo + 1));
}

export function clampAlignment(score) {
  if (score === null || score === undefined || score === '') {
    return ALIGNMENT_DEFAULT;
  }
  const num = Number(score);
  if (Number.isNaN(num)) {
    return ALIGNMENT_DEFAULT;
  }
  if (num === -Infinity) return ALIGNMENT_MIN;
  if (num === Infinity) return ALIGNMENT_MAX;
  return Math.max(ALIGNMENT_MIN, Math.min(ALIGNMENT_MAX, Math.round(num)));
}

export function getAlignmentTier(score) {
  const clamped = clampAlignment(score);
  if (clamped <= ALIGNMENT_CHAOTIC_MAX) return 'chaotic';
  if (clamped >= ALIGNMENT_LAWFUL_MIN) return 'lawful';
  return 'neutral';
}

export function isSafeZone(zone) {
  if (zone && typeof zone === 'object') {
    if (
      zone.safe === true ||
      zone.isSafeZone === true ||
      String(zone.type || '').trim().toLowerCase() === 'town'
    ) {
      return true;
    }
    const objId = String(zone.id ?? zone.zone_id ?? zone.mapId ?? '')
      .trim()
      .toLowerCase();
    return objId.length > 0 && SAFE_ZONE_IDS.has(objId);
  }
  const norm = String(zone ?? '')
    .trim()
    .toLowerCase();
  return norm.length > 0 && SAFE_ZONE_IDS.has(norm);
}

export function canEngagePvp({
  attacker,
  target,
  attackerZone,
  targetZone,
  sameParty = false,
  sameGuild = false
} = {}) {
  if (!attacker || !target || typeof attacker !== 'object' || typeof target !== 'object') {
    return { allowed: false, reason: 'INVALID_COMBATANT' };
  }

  const atkId = attacker.id ?? attacker.character_id ?? attacker.characterId ?? null;
  const tgtId = target.id ?? target.character_id ?? target.characterId ?? null;
  if (
    attacker === target ||
    (atkId !== null && tgtId !== null && String(atkId) === String(tgtId))
  ) {
    return { allowed: false, reason: 'SELF_ATTACK_NOT_ALLOWED' };
  }

  const effAtkZone =
    attackerZone ?? attacker.zone ?? attacker.zone_id ?? attacker.mapId ?? attacker.last_map ?? '';
  const effTgtZone =
    targetZone ?? target.zone ?? target.zone_id ?? target.mapId ?? target.last_map ?? '';
  if (
    attacker.inSafeZone === true ||
    target.inSafeZone === true ||
    isSafeZone(effAtkZone) ||
    isSafeZone(effTgtZone)
  ) {
    return { allowed: false, reason: 'SAFE_ZONE_PROTECTED' };
  }

  const atkLv = Math.max(1, Math.floor(Number(attacker.level ?? 1)));
  const tgtLv = Math.max(1, Math.floor(Number(target.level ?? 1)));
  if (atkLv <= PVP_BEGINNER_MAX_LEVEL || tgtLv <= PVP_BEGINNER_MAX_LEVEL) {
    return { allowed: false, reason: 'PVP_BEGINNER_PROTECTED' };
  }

  const isPartyAlly =
    Boolean(sameParty) ||
    Boolean(attacker.partyId && target.partyId && attacker.partyId === target.partyId);
  const isGuildAlly =
    Boolean(sameGuild) ||
    Boolean(attacker.guildId && target.guildId && attacker.guildId === target.guildId);
  if (isPartyAlly || isGuildAlly) {
    return { allowed: false, reason: 'FRIENDLY_FIRE_BLOCKED' };
  }

  const tgtHp = target.hp !== undefined && target.hp !== null ? Number(target.hp) : 1;
  if (tgtHp <= 0) {
    return { allowed: false, reason: 'TARGET_ALREADY_DEAD' };
  }

  const atkHp = attacker.hp !== undefined && attacker.hp !== null ? Number(attacker.hp) : 1;
  if (atkHp <= 0) {
    return { allowed: false, reason: 'ATTACKER_DEAD' };
  }

  return { allowed: true, reason: null };
}

export function calcPvpDamage({
  atk,
  def,
  targetDef,
  isCrit = false,
  pvpFactor = PVP_DAMAGE_FACTOR
} = {}) {
  const effectiveDef = def !== undefined ? def : (targetDef ?? 0);
  const mitigation = calcArmorMitigation(effectiveDef, DEFENSE_CONSTANT);
  const factor =
    Number.isFinite(Number(pvpFactor)) && Number(pvpFactor) > 0
      ? Number(pvpFactor)
      : PVP_DAMAGE_FACTOR;
  let raw = Math.max(0, Number(atk) || 0) * mitigation * factor;
  if (isCrit) {
    raw *= 1.60;
  }
  return Math.max(1, Math.floor(raw + 0.5));
}

export function calcPvpAlignmentDelta({
  killerScore = ALIGNMENT_DEFAULT,
  victimScore = ALIGNMENT_DEFAULT
} = {}) {
  const previousScore = clampAlignment(killerScore);
  const vicScore = clampAlignment(victimScore);
  const victimTier = getAlignmentTier(vicScore);

  let rawDelta = 0;
  if (victimTier === 'chaotic') {
    rawDelta = 50;
  } else if (victimTier === 'lawful') {
    rawDelta = -300;
  } else {
    rawDelta = -250;
  }

  const nextScore = clampAlignment(previousScore + rawDelta);
  return {
    rawDelta,
    delta: nextScore - previousScore,
    previousScore,
    nextScore,
    previousTier: getAlignmentTier(previousScore),
    nextTier: getAlignmentTier(nextScore),
    victimTier,
    isPk: victimTier !== 'chaotic',
    isLawfulKill: victimTier === 'chaotic'
  };
}

export function calcMonsterAlignmentRecovery({
  currentScore = ALIGNMENT_DEFAULT,
  monsterLevel = 1,
  isBoss = false
} = {}) {
  const previousScore = clampAlignment(currentScore);
  const mobLv = Math.max(1, Math.min(100, Math.floor(Number(monsterLevel) || 1)));
  const rawGain = isBoss ? 30 : Math.min(15, Math.max(5, Math.floor(mobLv / 2)));
  const nextScore = clampAlignment(previousScore + rawGain);
  return {
    rawGain,
    gain: nextScore - previousScore,
    previousScore,
    nextScore,
    nextTier: getAlignmentTier(nextScore)
  };
}

export function calcPvpDeathPenalty({
  level = 1,
  currentExp = 0,
  levelFloorExp = 0,
  alignmentScore = ALIGNMENT_DEFAULT
} = {}) {
  const lv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(level) || 1)));
  const curExp = Math.max(0, Math.floor(Number(currentExp) || 0));
  const floorExp = Math.max(0, Math.floor(Number(levelFloorExp) || 0));
  const score = clampAlignment(alignmentScore);
  const tier = getAlignmentTier(score);
  const expNeeded = calcExpNeeded(lv);

  let expLossRate = 0;
  let canDropItem = false;
  let maxItemDropSlots = 0;
  let fallbackCurDropRate = 0;

  if (tier === 'neutral') {
    expLossRate = 0.04;
  } else if (tier === 'chaotic') {
    expLossRate = 0.10;
    canDropItem = true;
    maxItemDropSlots = 1;
    fallbackCurDropRate = 0.10;
  }

  let expLost = 0;
  let nextExp = curExp;
  if (expLossRate > 0 && lv > PVP_BEGINNER_MAX_LEVEL && curExp > floorExp) {
    const rawLoss = Math.max(1, Math.floor(expNeeded * expLossRate));
    nextExp = Math.max(floorExp, curExp - rawLoss);
    expLost = curExp - nextExp;
  }

  return {
    tier,
    alignmentScore: score,
    expLossRate,
    expLost,
    nextExp,
    levelFloorExp: floorExp,
    canDropItem,
    maxItemDropSlots,
    fallbackCurDropRate
  };
}

// ==========================================================================
// Stage 9 (P9-1): 90초 활성 세션 기반 월드 동시접속 20인 정원 및 랭킹 20위 규칙
// ==========================================================================
export const WORLD_MAX_CAPACITY = 20;
export const ACTIVE_SESSION_TTL_SECONDS = 90;
export const ACTIVE_SESSION_TTL_MS = ACTIVE_SESSION_TTL_SECONDS * 1000;
export const RANKING_DEFAULT_LIMIT = 20;
export const RANKING_MAX_LIMIT = 20;

function toEpochMs(ts) {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === 'string' && ts.trim().length > 0) {
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

export function isSessionActiveAt(
  lastSeenAt,
  nowMs = Date.now(),
  ttlSec = ACTIVE_SESSION_TTL_SECONDS
) {
  const seenMs = toEpochMs(lastSeenAt);
  const refNow = toEpochMs(nowMs);
  const windowMs = Math.max(1, Number(ttlSec) || ACTIVE_SESSION_TTL_SECONDS) * 1000;
  if (!Number.isFinite(seenMs) || !Number.isFinite(refNow)) return false;
  return seenMs >= refNow - windowMs;
}

export function evaluateRoomEntryCapacity({
  sessions = [],
  candidateCharacterId = null,
  nowMs = Date.now(),
  maxCapacity = WORLD_MAX_CAPACITY,
  ttlSec = ACTIVE_SESSION_TTL_SECONDS
} = {}) {
  const refNow = Number.isFinite(toEpochMs(nowMs)) ? toEpochMs(nowMs) : Date.now();
  const cap = Math.max(1, Math.floor(Number(maxCapacity) || WORLD_MAX_CAPACITY));
  const activeCharIds = new Set();

  for (const sess of Array.isArray(sessions) ? sessions : []) {
    if (!sess || typeof sess !== 'object') continue;
    const cid = String(sess.characterId ?? sess.character_id ?? '').trim();
    if (!cid) continue;
    if (sess.deletedAt || sess.deleted_at) continue;

    const rawExp = sess.expiresAt ?? sess.expires_at;
    if (rawExp !== undefined && rawExp !== null) {
      const expMs = toEpochMs(rawExp);
      if (!Number.isFinite(expMs) || expMs <= refNow) continue;
    }

    const rawSeen = sess.lastSeenAt ?? sess.last_seen_at;
    if (isSessionActiveAt(rawSeen, refNow, ttlSec)) {
      activeCharIds.add(cid);
    }
  }

  const cleanCandidate =
    candidateCharacterId !== null && candidateCharacterId !== undefined
      ? String(candidateCharacterId).trim()
      : '';
  const isReconnect = Boolean(cleanCandidate && activeCharIds.has(cleanCandidate));
  const activeBefore = activeCharIds.size;

  if (isReconnect) {
    return {
      allowed: true,
      code: 'OK_RECONNECT',
      isReconnect: true,
      activeBefore,
      activeCount: activeBefore,
      maxPlayers: cap
    };
  }

  if (activeBefore >= cap) {
    return {
      allowed: false,
      code: 'ROOM_FULL',
      isReconnect: false,
      activeBefore,
      activeCount: activeBefore,
      maxPlayers: cap
    };
  }

  return {
    allowed: true,
    code: 'OK',
    isReconnect: false,
    activeBefore,
    activeCount: activeBefore + 1,
    maxPlayers: cap
  };
}

export function clampRankingLimit(
  limit = RANKING_DEFAULT_LIMIT,
  maxLimit = RANKING_MAX_LIMIT
) {
  const cap = Math.max(1, Math.floor(Number(maxLimit) || RANKING_MAX_LIMIT));
  if (limit === undefined || limit === null || limit === '') {
    return Math.min(cap, RANKING_DEFAULT_LIMIT);
  }
  const num = Number(limit);
  if (!Number.isFinite(num)) {
    return Math.min(cap, RANKING_DEFAULT_LIMIT);
  }
  return Math.max(1, Math.min(cap, Math.floor(num)));
}

export function sliceTopRankings(entries = [], limit = RANKING_DEFAULT_LIMIT) {
  const safeLimit = clampRankingLimit(limit, RANKING_MAX_LIMIT);
  const list = Array.isArray(entries) ? [...entries] : [];
  list.sort((a, b) => {
    const pDiff = (Number(b?.powerScore ?? b?.power_score) || 0) - (Number(a?.powerScore ?? a?.power_score) || 0);
    if (pDiff !== 0) return pDiff;
    const lvDiff = (Number(b?.level) || 0) - (Number(a?.level) || 0);
    if (lvDiff !== 0) return lvDiff;
    return (Number(b?.exp) || 0) - (Number(a?.exp) || 0);
  });
  return list.slice(0, safeLimit);
}

export {
  MAX_TALENT_POINTS,
  TALENT_UNLOCK_START_LEVEL,
  TALENT_LEVEL_STEP,
  TIER2_REQUIRED_POINTS,
  TIER3_REQUIRED_POINTS,
  TALENT_RESPEC_BASE_COST,
  TALENT_RESPEC_PER_POINT_COST,
  TALENT_RESPEC_PER_LEVEL_COST,
  ZERO_TALENT_MODIFIERS,
  getEarnedTalentPoints,
  getClassTalentTree,
  sanitizePlayerTalents,
  getAllocatedTalentPoints,
  getAvailableTalentPoints,
  computeTalentModifiers,
  calcPotionHealAmount,
  applyTalentDamageReduction,
  canAllocateTalent,
  allocateTalent,
  calcTalentRespecCost,
  resetTalents,
  getTalentTreeState
} from './talents.js';

export {
  COMBAT_FRAME_HZ,
  MIN_ATTACK_INTERVAL_SEC,
  MIN_ATTACK_FRAMES,
  MAX_ATTACK_INTERVAL_SEC,
  HASTE_BUFF_ATK_SPEED_MULT,
  DEFAULT_SKILL_GCD_SEC,
  DEFAULT_ATTACK_ANIM_CAP_SEC,
  DEFAULT_SKILL_ATTACK_ANIM_SEC,
  DEFAULT_SPELL_CAST_ANIM_SEC,
  WEAPON_FAMILIES,
  CLASS_COMBAT_BASELINES,
  POLYMORPH_SPEED_BASELINES,
  CAST_REJECT_CODES,
  ASYMMETRIC_CLASS_SKILL_COUNTS,
  SKILL_CAST_PROFILES,
  MOTION_STATES,
  resolveWeaponFamily,
  resolveAttackSpeedProfile,
  calcExpectedSwingDamage,
  calcExpectedBasicDps,
  estimateSkillCycleMultiplier,
  calcExpectedCombatDps,
  getSkillUnlockLevel,
  isSkillUnlocked,
  evaluateSkillUnlock,
  getClassSkillDefs,
  findClassSkill,
  getUnlockedClassSkills,
  resolveSkillCastSpec,
  evaluateSkillCast,
  normalizeMotionPose,
  createMotionState,
  stepMotionTimers,
  triggerMotionAction,
  resolveEntityMotionPose,
  buildClassWeaponDpsMatrix,
  resolveCounterStanceHit,
  resolveSoulConvertEffect,
  resolveMassHealTargets,
  resolvePlayerEvasionChance,
  resolveManaBoltBasicReplacement,
  resolveSingleHealTarget,
  resolveManaShieldDamage,
  resolveManaDrainEffect,
  resolveBindArrowDebuff,
  estimateSecondarySkillSustainProfile
} from './combatContract.js';
