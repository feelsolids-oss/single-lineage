/* ==========================================================================
   gameData.js - 발트라 연대기 데이터 파사드 (JSON 콘텐츠 로더 기반)
   - data/*.json 5종을 loadAllContent()로 검증·적재하여 기존 공개 API와 1:1 호환 제공
   ========================================================================== */

import { loadAllContent } from './loader.js';
import { buildMapFromDefinition } from '../world/mapGen.js';
import {
  PROOF_TOWER_MAP_ID,
  createProofTowerMapDefinition,
  sanitizeProofTowerProgress
} from '../core/proofTower.js';
import {
  ABYSS_RIFT_MAP_ID,
  createAbyssRiftMapDefinition,
  sanitizeAbyssRiftProgress
} from '../core/abyssRiftRaid.js';
import { sanitizeWorldBossProgress } from '../core/worldBoss.js';
import { sanitizeSanctuarySiegeProgress } from '../core/sanctuaryDefense.js';
import {
  createEmptyEquipmentMap,
  resolveTargetEquipSlot
} from '../core/equipmentSlots.js';
import {
  normalizeEquipAffixId,
  normalizeEquipAffixTier,
  aggregateEquippedAffixModifiers
} from '../core/equipAffixes.js';
import {
  IDENTIFY_SCROLL_ITEM_ID,
  isEquipIdentified,
  sanitizeEquipRandomStats
} from '../core/equipIdentify.js';
import {
  sanitizeEquipCollection,
  computeEquipCollectionModifiers
} from '../core/equipCollection.js';
import {
  MAX_LEVEL,
  LEVEL_GROWTH_RULES,
  MAX_ENHANCE_LEVEL,
  ENHANCE_TIERS,
  ENHANCE_RULES,
  MAX_TALENT_POINTS,
  isMaxLevel,
  getLevelGrowthTier,
  calcExpNeeded,
  calcEffectiveStatGrowthUnits,
  calcClassBaseStatsAtLevel,
  getEnchantTier,
  getEnchantTierMeta,
  getEnchantChance,
  getEnchantBonus,
  rollEnchantStep,
  calcEnchantFee,
  calcEnchantPowerScore,
  calcPowerScore,
  evaluateEnchantCatalyst,
  BOUND_CATALYST_ITEM_ID,
  ABYSSAL_BONE_SHARD_ID,
  ARCANE_LEAP_SCROLL_ID,
  VOLATILE_SALVAGE_YIELD,
  resolveEffectiveSafeEnhance,
  DEFAULT_BOUND_ITEM_IDS,
  isBoundItem,
  calcExpectedEnchantCost,
  calcExpectedEnchantScrolls,
  calcMeleeDamage,
  rollDrops,
  rollCurrencyDrop,
  normalizeAutoSettings,
  getEarnedTalentPoints,
  getAllocatedTalentPoints,
  getAvailableTalentPoints,
  sanitizePlayerTalents,
  computeTalentModifiers,
  calcPotionHealAmount,
  applyTalentDamageReduction,
  canAllocateTalent,
  allocateTalent,
  calcTalentRespecCost,
  resetTalents,
  getTalentTreeState,
  resolveWeaponFamily,
  resolveAttackSpeedProfile,
  calcExpectedBasicDps,
  calcExpectedCombatDps,
  ASYMMETRIC_CLASS_SKILL_COUNTS,
  BASE_LEVEL_CLASS_SKILL_COUNTS,
  TOME_CLASS_SKILL_COUNTS,
  isTomeSkill,
  hasLearnedTomeSkill,
  getSkillUnlockLevel,
  isSkillUnlocked,
  evaluateSkillUnlock,
  getClassSkillDefs,
  findClassSkill,
  getUnlockedClassSkills,
  resolveSkillCastSpec,
  evaluateSkillCast,
  resolveCounterStanceHit,
  resolveSoulConvertEffect,
  resolveMassHealTargets,
  resolvePlayerEvasionChance,
  resolveManaBoltBasicReplacement,
  resolveSingleHealTarget,
  resolveManaShieldDamage,
  resolveManaDrainEffect,
  resolveBindArrowDebuff,
  estimateSecondarySkillSustainProfile,
  WHISPER_RETURN_SCROLL_ID,
  RANDOM_LEAP_SCROLL_ID,
  FORM_IMPRINT_SCROLL_CANONICAL_ID,
  LEGACY_RETURN_SCROLL_ID,
  LEGACY_TELEPORT_SCROLL_ID,
  LEGACY_POLY_SCROLL_ID,
  LEGACY_SCROLL_UNIFICATION_MAP,
  RETURN_SCROLL_IDS,
  LEAP_SCROLL_IDS,
  MOVEMENT_SCROLL_IDS,
  SAFE_RETURN_MAP_ID,
  RANDOM_LEAP_COOLDOWN_SEC,
  RANDOM_LEAP_MIN_SAFE_DIST_TILES,
  resolveCanonicalScrollId,
  consolidateLegacyScrollConsumables,
  getUnifiedScrollStock,
  isSafeZoneMap,
  resolveSafeReturnDestination,
  isLeapTileWalkable,
  findRandomLeapDestination,
  evaluateWhisperReturnScroll,
  evaluateRandomLeapScroll,
  resolvePreferredScrollId,
  VALID_MONSTER_TAGS,
  MONSTER_TAG_LABELS,
  HOLY_WATER_ITEM_ID,
  HOLY_WATER_DURATION_SEC,
  HOLY_WATER_UNDEAD_BONUS,
  HOLY_WATER_NIGHT_FRENZY_BONUS,
  HOLY_WATER_NIGHT_FRENZY_DAMAGE_REDUCTION,
  MAX_TAG_AFFINITY_BONUS,
  NIGHT_UNDEAD_AWAKENING,
  NIGHT_UNDEAD_FRENZY_SPECS,
  NIGHT_UNDEAD_FRENZY_ANNOUNCEMENT,
  computeTagAffinityMultiplier,
  calcCombatDamageWithAffinity,
  resolveNightUndeadAwakening,
  applyNightAwakeningMonsterMetrics,
  applyNightAwakeningKillRewards,
  computeNightUndeadFrenzy,
  formatWorldClockHudBadge,
  applyNightFrenzyKillRewards,
  resolveHolyWaterNightFrenzyMitigation,
  applyHolyWaterNightFrenzyMitigation,
  WORLD_CLOCK_CYCLE_MS,
  DEFAULT_WORLD_PHASE_ID,
  WORLD_PHASES,
  DEFAULT_DAY_WORLD_CLOCK,
  createFixedWorldClock,
  resolveWorldClock,
  CRAFT_MIN_QTY,
  CRAFT_MAX_QTY,
  CRAFT_MAX_STACK_CAP,
  CRAFT_CATEGORIES,
  CRAFT_CATEGORY_LABELS,
  CRAFT_REJECT_CODES,
  TOME_LEARN_CODES,
  sanitizeUnlockedSkills,
  extractCraftingInventorySnapshot,
  clampCraftQuantity,
  listCraftRecipes,
  calcMaxCraftableQuantity,
  evaluateCraftRecipe,
  evaluateSkillTomeLearn,
  ALIGNMENT_MIN,
  ALIGNMENT_MAX,
  ALIGNMENT_DEFAULT,
  ALIGNMENT_CHAOTIC_MAX,
  ALIGNMENT_NEUTRAL_MIN,
  ALIGNMENT_NEUTRAL_MAX,
  ALIGNMENT_LAWFUL_MIN,
  ALIGNMENT_DEEP_CHAOS_MAX,
  ALIGNMENT_CHAOS_MIN,
  ALIGNMENT_CHAOS_MAX,
  ALIGNMENT_ORDER_MIN,
  ALIGNMENT_ORDER_MAX,
  ALIGNMENT_DEEP_ORDER_MIN,
  ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL,
  CHAOS_BOUNTY_REPEAT_WINDOW_SEC,
  CHAOS_BOUNTY_TAX_BURN_BPS,
  CHAOS_BOUNTY_PAYOUT_BPS,
  ATONEMENT_SANCTUARY_MAP_ID,
  ATONEMENT_NEUTRAL_CAP_SCORE,
  ATONEMENT_POINTS_PER_STEP,
  ATONEMENT_CRONIA_PER_POINT,
  ALIGNMENT_GRADES_5,
  ALIGNMENT_GRADE_SPECS,
  clampAlignment,
  getAlignmentTier,
  getAlignmentGrade5,
  getAlignmentSpec,
  getAlignmentLabel,
  encodeAlignmentPresenceCode,
  decodeAlignmentPresenceGrade,
  isChaosAlignment,
  isOrderAlignment,
  getAlignmentDeathExpLossRate,
  getAlignmentPotionHealBonusRate,
  getAlignmentPvpDamageMultiplier,
  getAlignmentPveDamageMultiplier,
  getAlignmentShopSurchargeMultiplier,
  getAlignmentShopSurchargePct,
  resolveShopPriceModifier,
  calcShopEffectiveUnitPrice,
  calcShopSurchargedUnitPrice,
  calcShopSurchargedTotalCost,
  getSanctuaryShackleSeconds,
  calcAlignmentDeathPenalty,
  getAlignmentEffectSummary,
  calcPvpAlignmentDelta,
  computeChaosBountySettlement,
  calcMonsterAlignmentRecovery,
  evaluateAlignmentAtonement,
  SOUL_BOND_STONE_ID,
  DEFAULT_COMPANION_SUMMON_SEC,
  COMPANION_IDS,
  COMPANION_CONTRACT_TO_ID,
  COMPANION_ID_TO_CONTRACT,
  COMPANION_ARCHETYPE_LABELS,
  COMPANION_ELEMENT_LABELS,
  COMPANION_UNLOCK_CODES,
  COMPANION_SELECT_CODES,
  COMPANION_SUMMON_CODES,
  ZERO_COMPANION_AURA,
  isValidCompanionId,
  sanitizeUnlockedCompanions,
  isCompanionUnlocked,
  normalizeActiveCompanionId,
  getPlayerSummonRemainingSec,
  resolveActiveSummonedCompanion,
  isCompanionSummonActive,
  resolvePresenceCompanionId,
  resolveCompanionForContract,
  evaluateCompanionContractUnlock,
  evaluateSelectActiveCompanion,
  evaluateSoulBondSummon,
  tickCompanionSummonTimer,
  computeCompanionAuraModifiers,
  applyCompanionTelegraphReduction,
  computeCompanionAssistDamage,
  evaluateCompanionAssistStrike,
  evaluateAutoCompanionSummon,
  SANCTUARY_CITADEL_MAP_ID,
  SANCTUARY_ALTAR_DEFAULT,
  SANCTUARY_WAR_CYCLE_SEC,
  SANCTUARY_WAR_CYCLE_MS,
  SANCTUARY_WAR_ACTIVE_SEC,
  SANCTUARY_WAR_ACTIVE_MS,
  SANCTUARY_WAR_COOLDOWN_SEC,
  SANCTUARY_WAR_COOLDOWN_MS,
  SANCTUARY_WAR_PHASES,
  SANCTUARY_WAR_PHASE_LABELS,
  SANCTUARY_SCORE_BATCH_WINDOW_MS,
  SANCTUARY_SCORE_BATCH_CAP,
  SANCTUARY_MIN_IMPRINT_SCORE,
  SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS,
  SANCTUARY_HOLDER_SHOP_DISCOUNT_PCT,
  SANCTUARY_HOLDER_MAX_HP_BONUS_RATE,
  SANCTUARY_HOLDER_BOSS_DAMAGE_REDUCTION,
  SANCTUARY_VICTORY_SUPPLY_PACKAGE,
  ZERO_SANCTUARY_HOLDER_AURA,
  resolveSanctuaryWarClock,
  normalizeSanctuaryAltar,
  calcDistanceToSanctuaryAltar,
  isWithinSanctuaryAltar,
  clampSanctuaryBatchScore,
  computeSanctuaryContribution,
  isSanctuaryOfficialWarPvp,
  isSanctuaryHolderActive,
  computeSanctuaryHolderAura,
  applySanctuaryHolderMaxHp,
  applySanctuaryHolderBossDamageReduction,
  evaluateSanctuaryImprintEligibility,
  createSanctuaryScoreBatcher,
  HASTE_STAGE1_ITEM_ID,
  FORM_IMPRINT_SCROLL_ID,
  PREFERRED_FORM_AUTO_HIGHEST,
  BASE_APPEARANCE_AGGRO_FORM_ID,
  HASTE_STAGE1_DURATION_SEC,
  HASTE_STAGE2_DURATION_SEC,
  TACTICAL_FORM_DURATION_SEC,
  MIN_TEMPO_SPEED_MULTIPLIER,
  MAX_TEMPO_SPEED_MULTIPLIER,
  MAX_TOTAL_MOVE_SPEED_MULTIPLIER,
  HASTE_STAGE1_SPEC,
  HASTE_STAGE2_SPECS,
  HASTE_STAGE2_ITEM_IDS,
  CLASS_TO_STAGE2_HASTE_ITEM,
  TACTICAL_FORMS,
  TACTICAL_FORM_IDS,
  MORPHED_TACTICAL_FORMS,
  MORPHED_TACTICAL_FORM_IDS,
  TACTICAL_FORMS_BY_ID,
  ZERO_TEMPO_MODIFIERS,
  isValidTacticalFormId,
  getTacticalFormById,
  isBaseAppearanceTacticalForm,
  resolveVisualTacticalFormId,
  normalizePreferredFormId,
  resolveClassStage2HasteItemId,
  getHasteItemSpec,
  canUseHasteItem,
  evaluateHasteItemUse,
  getUnlockedTacticalForms,
  resolveTacticalForm,
  resolveHasteTier,
  normalizeHasteTier,
  computeTempoModifiers,
  shouldMonsterIgnoreAggro,
  applyTacticalFormTelegraphReduction,
  normalizeActiveTempoBuffs,
  buildActiveTempoBuffsPayload,
  SET_ARMOR_SLOTS,
  SET_TIER_THRESHOLDS,
  EQUIP_SETS,
  EQUIP_SETS_BY_ID,
  ITEM_ID_TO_SET_ID,
  CLASS_TO_SIGNATURE_SET_ID,
  resolveItemSetId,
  getItemSetDefinition,
  createZeroSetModifiers,
  computeEquippedSetModifiers
} from '../core/rules.js';

export const GameData = (() => {
  const content = loadAllContent();
  const {
    ENHANCE_RULES: LOADED_ENHANCE_RULES,
    LEVEL_GROWTH_RULES: LOADED_LEVEL_GROWTH_RULES,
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
  } = content;

  // 인챈트(강화) 3구간(안전/도박/질주) 및 확률·기대값 규칙
  const ACTIVE_ENHANCE_RULES = LOADED_ENHANCE_RULES || ENHANCE_RULES;
  const ACTIVE_LEVEL_GROWTH_RULES = LOADED_LEVEL_GROWTH_RULES || LEVEL_GROWTH_RULES;
  const ENCHANT_RULES = {
    maxEnhance: ACTIVE_ENHANCE_RULES.maxEnhance,
    tiers: ACTIVE_ENHANCE_RULES.tiers,
    catalyst: ACTIVE_ENHANCE_RULES.catalyst,
    safeLimit: {
      weapon: ACTIVE_ENHANCE_RULES.tiers.safe.weaponRange[1],
      armor: ACTIVE_ENHANCE_RULES.tiers.safe.armorRange[1]
    },
    getTier(equipCategory, currentEnchant, maxEnhance = null) {
      return getEnchantTier(equipCategory, currentEnchant, maxEnhance, ACTIVE_ENHANCE_RULES);
    },
    getSuccessChance(equipCategory, currentEnchant, isBlessed = false, maxEnhance = null) {
      return getEnchantChance(equipCategory, currentEnchant, isBlessed, maxEnhance, ACTIVE_ENHANCE_RULES);
    },
    getBonusStats(item) {
      return getEnchantBonus(item, ACTIVE_ENHANCE_RULES);
    },
    evaluateCatalyst(params = {}) {
      return evaluateEnchantCatalyst(params, ACTIVE_ENHANCE_RULES);
    },
    calcExpectedScrolls(equipCategory = 'weapon', targetEnchant = MAX_ENHANCE_LEVEL, options = {}) {
      return calcExpectedEnchantScrolls(equipCategory, targetEnchant, {
        ...options,
        rules: options?.rules || ACTIVE_ENHANCE_RULES
      });
    }
  };

  // 변신 시스템 (3종)
  const POLYMORPHS = [
    {
      id: 'orc',
      name: '오크 전사',
      atkSpeedMult: 1.25,
      moveSpeedMult: 1.10,
      bonusAtk: 3,
      duration: 600,
      badgeText: '변신: 오크',
      desc: '거친 오크 전사의 외형으로 변신합니다. 공격속도 1.25배, 이동속도 1.10배 증가.'
    },
    {
      id: 'red_knight',
      name: '붉은 기사',
      atkSpeedMult: 1.42,
      moveSpeedMult: 1.18,
      bonusAtk: 6,
      duration: 600,
      badgeText: '변신: 붉은기사',
      desc: '정예 붉은 기사로 변신합니다. 공격속도 1.42배, 이동속도 1.18배 증가.'
    },
    {
      id: 'oblivion_knight',
      name: '망각의 기사',
      atkSpeedMult: 1.60,
      moveSpeedMult: 1.25,
      bonusAtk: 10,
      duration: 600,
      badgeText: '변신: 망각기사',
      desc: '고대 전장의 망각의 기사로 변신! 전설적인 검속(공격속도 1.60배)과 이동속도 1.25배를 발휘합니다.'
    }
  ];

  // 구 키 호환용 비열거형(non-enumerable) 별칭 등록
  function defineHiddenAlias(target, oldKey, newKey) {
    if (!target || !(newKey in target)) return;
    Object.defineProperty(target, oldKey, {
      enumerable: false,
      configurable: true,
      get() {
        return target[newKey];
      }
    });
  }

  defineHiddenAlias(MAPS, 'village', 'whisper_isle');
  defineHiddenAlias(MAPS, 'forest', 'ash_forest');
  const proofTowerRuntimeMap = Object.assign(
    buildMapFromDefinition(createProofTowerMapDefinition()),
    {
      isProofTower: true,
      monsterSyncMode: 'local'
    }
  );
  Object.defineProperty(MAPS, PROOF_TOWER_MAP_ID, {
    value: proofTowerRuntimeMap,
    enumerable: false,
    configurable: true,
    writable: true
  });
  const abyssRiftRuntimeMap = Object.assign(
    buildMapFromDefinition(createAbyssRiftMapDefinition()),
    {
      isAbyssRift: true,
      monsterSyncMode: 'local'
    }
  );
  Object.defineProperty(MAPS, ABYSS_RIFT_MAP_ID, {
    value: abyssRiftRuntimeMap,
    enumerable: false,
    configurable: true,
    writable: true
  });
  defineHiddenAlias(MONSTERS, 'hell_skeleton_lord', 'ember_tomb_lord');

  const legacyEquipAliases = [
    ['wp_knight_3', 'sword_oath'],
    ['wp_dark_3', 'dual_obsidian'],
    ['wp_leg_knight', 'sword_judgment'],
    ['wp_leg_death', 'sword_hellfire'],
    ['wp_leg_elf', 'bow_abyss'],
    ['wp_leg_wiz', 'staff_ember'],
    ['wp_leg_dark', 'dual_thunder'],
    ['ar_helm_rare', 'helm_warden'],
    ['ar_plate_rare', 'armor_warden'],
    ['ar_helm_leg', 'helm_tomblord'],
    ['ar_armor_leg', 'armor_goldplate'],
    ['ar_sub_rare', 'cloak_ward']
  ];
  legacyEquipAliases.forEach(([oldKey, newKey]) => {
    defineHiddenAlias(EQUIP_TEMPLATES, oldKey, newKey);
  });

  function getExpNeeded(level) {
    return calcExpNeeded(level, ACTIVE_LEVEL_GROWTH_RULES);
  }

  let uidCounter = Date.now();
  function instantiateEquip(templateId, enchant = 0, affixId = null, options = null) {
    const tpl = EQUIP_TEMPLATES[templateId];
    if (!tpl) return null;
    uidCounter += 1;
    const identified = options && typeof options === 'object' ? options.identified !== false : true;
    const normAffix = identified ? normalizeEquipAffixId(affixId) : null;
    const rawTierOpt = options?.affixTier ?? options?.affix_tier;
    const baseRandomStats =
      rawTierOpt !== undefined && rawTierOpt !== null
        ? { affix_tier: normalizeEquipAffixTier(rawTierOpt) }
        : options?.randomStats ?? options?.random_stats;
    const randomStats = sanitizeEquipRandomStats(baseRandomStats, { identified });
    return {
      uid: `eq_${uidCounter}_${Math.random().toString(36).slice(2, 6)}`,
      templateId: tpl.templateId,
      itemId: tpl.templateId,
      setId: tpl.setId || undefined,
      name: tpl.name,
      slot: tpl.slot,
      equipCategory: tpl.equipCategory,
      iconType: tpl.iconType,
      rarity: tpl.rarity,
      grade: tpl.grade || 'common',
      volatile: Boolean(tpl.volatile),
      safeEnhance: typeof tpl.safeEnhance === 'number' ? tpl.safeEnhance : undefined,
      requiredLevel: Number.isInteger(tpl.requiredLevel) ? tpl.requiredLevel : undefined,
      hitBonus: tpl.hitBonus ? Number(tpl.hitBonus) : undefined,
      vsTags: tpl.vsTags ? { ...tpl.vsTags } : undefined,
      identified,
      randomStats,
      affixTier: randomStats.affix_tier ?? undefined,
      affixId: normAffix,
      enchant: Math.max(0, Math.floor(Number(enchant) || 0))
    };
  }

  function calcPlayerStats(player) {
    const cls = CLASSES[player?.classId] || CLASSES.knight;
    const lv = Math.max(1, Math.min(ACTIVE_LEVEL_GROWTH_RULES.maxLevel, Math.floor(Number(player?.level) || 1)));
    const baseStats = calcClassBaseStatsAtLevel(cls, lv, ACTIVE_LEVEL_GROWTH_RULES);

    let maxHp = baseStats.maxHp;
    let maxMp = baseStats.maxMp;
    let atk = baseStats.atk;
    let def = baseStats.def;
    let crit = cls.critChance;
    let equipHitBonus = 0;
    let equipTelegraphReduction = 0;
    let weaponEnchant = 0;

    Object.values(player?.equipment || {}).forEach((inst) => {
      if (!inst) return;
      const tpl = EQUIP_TEMPLATES[inst.templateId || inst.itemId];
      if (!tpl) return;
      const bonus = ENCHANT_RULES.getBonusStats(inst);
      atk += (tpl.atk || 0) + bonus.atk;
      def += (tpl.def || 0) + bonus.def;
      maxHp += (tpl.bonusHp || 0) + bonus.hp;
      maxMp += tpl.bonusMp || 0;
      crit += tpl.critBonus || 0;
      equipHitBonus += Number(tpl.hitBonus || 0);
      equipTelegraphReduction += Math.max(0, Number(tpl.bossTelegraphReduction) || 0);
      if (inst.slot === 'weapon') {
        weaponEnchant = inst.enchant || 0;
      }
    });

    const affixModifiers = aggregateEquippedAffixModifiers(player?.equipment);
    atk += affixModifiers.atk;
    def += affixModifiers.def;
    maxHp += affixModifiers.bonusHp;
    maxMp += affixModifiers.bonusMp;
    crit += affixModifiers.critBonus;
    equipHitBonus += affixModifiers.hitBonus;
    equipTelegraphReduction += affixModifiers.bossTelegraphReduction;

    const collectionModifiers = computeEquipCollectionModifiers(
      player?.equipCollection ?? player?.equip_collection,
      ITEMS
    );
    if (collectionModifiers.active) {
      atk += collectionModifiers.atk;
      def += collectionModifiers.def;
      maxHp += collectionModifiers.bonusHp;
      maxMp += collectionModifiers.bonusMp;
      crit += collectionModifiers.critBonus;
      equipHitBonus += collectionModifiers.hitBonus;
      equipTelegraphReduction += collectionModifiers.bossTelegraphReduction;
    }

    const setModifiers = computeEquippedSetModifiers(player?.equipment, EQUIP_TEMPLATES);
    if (setModifiers.active) {
      atk += setModifiers.atk;
      def += setModifiers.def;
      maxHp += setModifiers.bonusHp;
      maxMp += setModifiers.bonusMp;
      crit += setModifiers.critBonus;
      equipHitBonus += setModifiers.hitBonus;
      equipTelegraphReduction += setModifiers.bossTelegraphReduction;
    }

    let atkSpeedMult = 1.0;
    let moveSpeedMult = 1.0;
    if (setModifiers.atkSpeedBonus > 0) {
      atkSpeedMult *= 1 + setModifiers.atkSpeedBonus;
    }
    if (setModifiers.moveSpeedBonus > 0) {
      moveSpeedMult *= 1 + setModifiers.moveSpeedBonus;
    }

    if (player?.buffs?.hasteRemainSec > 0) {
      atkSpeedMult *= 1.20;
      moveSpeedMult *= 1.15;
    }

    let activePoly = null;
    if (player?.polymorph?.activeId && player.polymorph.remainSec > 0) {
      activePoly = POLYMORPHS.find((p) => p.id === player.polymorph.activeId) || null;
      if (activePoly) {
        atkSpeedMult *= activePoly.atkSpeedMult;
        moveSpeedMult *= activePoly.moveSpeedMult;
        atk += activePoly.bonusAtk || 0;
      }
    }

    const talentModifiers = computeTalentModifiers(player, TALENT_TREES);
    atk += talentModifiers.bonusAtk;
    def += talentModifiers.bonusDef;
    maxHp += talentModifiers.bonusHp;
    maxMp += talentModifiers.bonusMp;
    if (talentModifiers.critBonus > 0) {
      crit += talentModifiers.critBonus;
    }
    if (talentModifiers.atkSpeedBonus > 0) {
      atkSpeedMult *= 1 + talentModifiers.atkSpeedBonus;
    }
    if (talentModifiers.moveSpeedBonus > 0) {
      moveSpeedMult *= 1 + talentModifiers.moveSpeedBonus;
    }
    const galeSk = cls.skillsById?.gale_bow || null;
    const galeActive = Boolean(galeSk && (player?.buffs?.galeBowRemainSec || 0) > 0);
    const galeAtkSpeedBonus = galeActive ? Math.max(0, Number(galeSk.atkSpeedBonus) || 0.15) : 0;
    const galeHitBonus = galeActive ? Math.max(0, Number(galeSk.hitBonus) || 0.04) : 0;
    if (galeAtkSpeedBonus > 0) {
      atkSpeedMult *= 1 + galeAtkSpeedBonus;
    }

    const abyssSk = cls.skillsById?.abyss_fang || null;
    const abyssActive = Boolean(abyssSk && (player?.buffs?.abyssFangRemainSec || 0) > 0);
    if (abyssActive) {
      crit += Math.max(0, Number(abyssSk.critBonus) || 0.14);
    }
    const abyssCritDamageBonus = abyssActive ? Math.max(0, Number(abyssSk.critDamageBonus) || 0.25) : 0;
    const abyssDoubleBonus = abyssActive ? Math.max(0, Number(abyssSk.doubleHitBonus) || 0.16) : 0;

    // [Phase C6] 동행체 소환 활성 중에만 오라 보정 적용
    const companionAura = computeCompanionAuraModifiers(player, COMPANIONS_BY_ID);
    if (companionAura.active) {
      def += companionAura.defBonus;
      crit += companionAura.critBonus;
      if (companionAura.atkSpeedBonus > 0) {
        atkSpeedMult *= 1 + companionAura.atkSpeedBonus;
      }
      if (companionAura.moveSpeedBonus > 0) {
        moveSpeedMult *= 1 + companionAura.moveSpeedBonus;
      }
    }

    // [Phase C10] 1·2단 가속 도핑 및 6단계 레벨별 전술 형상 합산 속도·스탯 보정
    const tempoModifiers = computeTempoModifiers({
      player,
      companionMoveBonus: companionAura.active ? companionAura.moveSpeedBonus : 0
    });
    if (tempoModifiers.active) {
      atk += tempoModifiers.bonusAtk;
      crit += tempoModifiers.critBonus;
      atkSpeedMult *= tempoModifiers.speedMultiplier;
      moveSpeedMult = Math.min(
        MAX_TOTAL_MOVE_SPEED_MULTIPLIER,
        moveSpeedMult * tempoModifiers.tempoMoveSpeedMultiplier
      );
    } else if (companionAura.active && companionAura.moveSpeedBonus > 0) {
      moveSpeedMult = Math.min(MAX_TOTAL_MOVE_SPEED_MULTIPLIER, moveSpeedMult);
    }

    // [Phase C7] 성소 수호 결의단 오라(성소 수호의 축복): 최대 HP +3%, 보스/예고 장판 피해 -4%
    const sanctuaryAura = computeSanctuaryHolderAura(Boolean(player?.isSanctuaryHolder));
    if (sanctuaryAura.active) {
      maxHp = applySanctuaryHolderMaxHp(maxHp, true);
    }
    const isRangedClass = cls.attackType === 'ranged' || cls.id === 'elf' || cls.id === 'wizard';
    const companionHitBonus =
      companionAura.active && isRangedClass ? companionAura.rangedHitBonus : 0;

    const totalHitBonus =
      equipHitBonus +
      (talentModifiers.hitBonus || 0) +
      galeHitBonus +
      companionHitBonus +
      (tempoModifiers.active ? tempoModifiers.hitBonus : 0);
    const hitRate =
      totalHitBonus > 0
        ? Math.min(0.99, cls.hitRate + totalHitBonus)
        : cls.hitRate;
    const totalDoubleBonus =
      (talentModifiers.doubleHitBonus || 0) +
      abyssDoubleBonus +
      (setModifiers.doubleHitBonus || 0);
    const doubleHitChance =
      totalDoubleBonus > 0
        ? Math.min(0.65, (cls.doubleHitChance || 0) + totalDoubleBonus)
        : cls.doubleHitChance || 0;

    const equippedWeaponInst = player?.equipment?.weapon || null;
    const equippedWeaponTpl = equippedWeaponInst
      ? EQUIP_TEMPLATES[equippedWeaponInst.templateId || equippedWeaponInst.itemId] || equippedWeaponInst
      : null;
    const speedProfile = resolveAttackSpeedProfile({
      classId: cls.id,
      classBaseInterval: cls.attackInterval,
      classAttackRange: cls.attackRange,
      classAttackType: cls.attackType,
      weapon: equippedWeaponTpl,
      hasteActive: Boolean(player?.buffs?.hasteRemainSec > 0),
      polymorphId: activePoly?.id || null,
      polymorphMult: activePoly?.atkSpeedMult || null,
      talentAtkSpeedBonus: talentModifiers.atkSpeedBonus,
      skillAtkSpeedBonus:
        (1 + galeAtkSpeedBonus) *
          (1 + (companionAura.active ? companionAura.atkSpeedBonus : 0)) *
          (1 + (setModifiers.atkSpeedBonus || 0)) -
        1,
      tempoSpeedMult: tempoModifiers.speedMultiplier
    });

    return {
      maxHp,
      maxMp,
      atk,
      def,
      crit: Math.min(0.78, crit),
      critDamageBonus: abyssCritDamageBonus + (setModifiers.critDamageBonus || 0),
      hitRate,
      doubleHitChance,
      evasionBonus: tempoModifiers.evasionBonus + (setModifiers.evasionBonus || 0),
      mpRegenBonus:
        (Number(tempoModifiers.mpRegenBonus) || 0) +
        (Number(affixModifiers.mpRegenBonus) || 0) +
        (Number(setModifiers.mpRegenBonus) || 0),
      undeadAffixBonus: Number(affixModifiers.undeadBonus) || 0,
      bossTelegraphReduction: Math.min(
        0.35,
        (Number(tempoModifiers.bossTelegraphReduction) || 0) + equipTelegraphReduction
      ),
      bossDamageReduction: Math.min(
        0.5,
        Math.max(
          0,
          (Number(affixModifiers.bossDamageReduction) || 0) +
            (Number(setModifiers.bossDamageReduction) || 0)
        )
      ),
      bossDamageBonus: Math.min(
        0.5,
        Math.max(0, Number(affixModifiers.bossDamageBonus) || 0)
      ),
      lifeOnHit: affixModifiers.lifeOnHit + (setModifiers.lifeOnHit || 0),
      croniaGainBonus: Math.min(
        0.5,
        affixModifiers.croniaGainBonus + collectionModifiers.croniaGainBonus
      ),
      affixModifiers,
      collectionModifiers,
      setModifiers,
      unbuffedAttackInterval: speedProfile.unbuffedIntervalSec,
      attackRange: speedProfile.attackRange,
      attackInterval: speedProfile.attackInterval,
      attackFrames: speedProfile.attackFrames,
      attacksPerSec: speedProfile.attacksPerSec,
      swingPowerMult: speedProfile.swingPowerMult,
      weaponFamily: speedProfile.weaponFamily,
      attackDelivery: speedProfile.attackDelivery,
      moveSpeed: cls.moveSpeed * moveSpeedMult,
      atkSpeedMult,
      moveSpeedMult,
      weaponEnchant,
      activePoly,
      talentModifiers,
      companionAura,
      sanctuaryAura,
      tempoModifiers
    };
  }

  const STARTER_CONSUMABLES = Object.freeze({
    red_potion: 35,
    conc_potion: 10,
    whisper_return_scroll: 11,
    random_leap_scroll: 18,
    weapon_scroll: 7,
    armor_scroll: 6,
    haste_potion: 5,
    blessed_scroll: 1,
    form_imprint_scroll: 5
  });

  function createNewCharacter(nickname, classId) {
    const cls = CLASSES[classId] || CLASSES.knight;
    const equipment = createEmptyEquipmentMap();

    (cls.starterEquip || []).forEach((tplId) => {
      const inst = instantiateEquip(tplId, 0);
      if (inst) {
        const targetSlot = resolveTargetEquipSlot(inst, equipment);
        inst.slot = targetSlot;
        equipment[targetSlot] = inst;
      }
    });

    const consumables = {};
    for (const id of Object.keys(CONSUMABLES)) {
      consumables[id] = STARTER_CONSUMABLES[id] ?? 0;
    }

    const spareWeapon = cls.starterEquip?.[0]
      ? instantiateEquip(cls.starterEquip[0], 0)
      : null;
    const bagEquips = spareWeapon ? [spareWeapon] : [];
    const startMap = MAPS.whisper_isle;

    return {
      nickname,
      classId: cls.id,
      className: cls.name,
      level: 1,
      exp: 0,
      expPct: 0,
      hp: cls.baseHp + 40,
      mp: cls.baseMp + 20,
      cur: 5000,
      gold: 5000,
      alignment: 500,
      mapId: 'whisper_isle',
      x: startMap?.spawnX ?? 13.0,
      y: startMap?.spawnY ?? 14.8,
      equipment,
      consumables,
      bagEquips,
      warehouse: {
        cur: 0,
        gold: 0,
        equips: []
      },
      autoSettings: normalizeAutoSettings(),
      polymorph: {
        activeId: null,
        remainSec: 0
      },
      buffs: {
        hasteRemainSec: 0,
        holyWaterRemainSec: 0,
        counterStanceRemainSec: 0,
        shadowEvasionRemainSec: 0,
        galeBowRemainSec: 0,
        manaShieldRemainSec: 0,
        ironwallRoarRemainSec: 0,
        abyssFangRemainSec: 0,
        companionRemainSec: 0,
        hasteStage1RemainSec: 0,
        hasteStage2ItemId: null,
        hasteStage2RemainSec: 0,
        tacticalFormId: null,
        tacticalFormRemainSec: 0
      },
      activeTempoBuffs: buildActiveTempoBuffsPayload(null),
      unlockedSkills: [],
      unlockedCompanions: [],
      activeCompanionId: null,
      companionSummonRemainingSec: 0,
      equipCollection: [],
      proofTower: sanitizeProofTowerProgress(null),
      abyssRift: sanitizeAbyssRiftProgress(null),
      worldBoss: sanitizeWorldBossProgress(null),
      sanctuarySiege: sanitizeSanctuarySiegeProgress(null),
      stats: {
        kills: 0,
        bossKills: 0,
        maxEnchantReached: 0
      },
      talents: {}
    };
  }

  const RULES = {
    MAX_LEVEL: ACTIVE_LEVEL_GROWTH_RULES.maxLevel,
    LEVEL_GROWTH_RULES: ACTIVE_LEVEL_GROWTH_RULES,
    MAX_ENHANCE_LEVEL,
    ENHANCE_TIERS,
    ENHANCE_RULES: ACTIVE_ENHANCE_RULES,
    isMaxLevel,
    getLevelGrowthTier,
    calcExpNeeded,
    calcEffectiveStatGrowthUnits,
    calcClassBaseStatsAtLevel,
    getEnchantTier,
    getEnchantTierMeta,
    getEnchantChance,
    getEnchantBonus,
    rollEnchantStep,
    calcEnchantFee,
    calcEnchantPowerScore,
    calcPowerScore,
    evaluateEnchantCatalyst,
    BOUND_CATALYST_ITEM_ID,
    DEFAULT_BOUND_ITEM_IDS,
    isBoundItem,
    calcExpectedEnchantCost,
    calcExpectedEnchantScrolls,
    calcMeleeDamage,
    rollDrops,
    rollCurrencyDrop,
    getEarnedTalentPoints,
    getAllocatedTalentPoints,
    getAvailableTalentPoints,
    sanitizePlayerTalents,
    computeTalentModifiers,
    calcPotionHealAmount,
    applyTalentDamageReduction,
    canAllocateTalent,
    allocateTalent,
    calcTalentRespecCost,
    resetTalents,
    getTalentTreeState,
    resolveWeaponFamily,
    resolveAttackSpeedProfile,
    calcExpectedBasicDps,
    calcExpectedCombatDps,
    ASYMMETRIC_CLASS_SKILL_COUNTS,
    BASE_LEVEL_CLASS_SKILL_COUNTS,
    TOME_CLASS_SKILL_COUNTS,
    isTomeSkill,
    hasLearnedTomeSkill,
    getSkillUnlockLevel,
    isSkillUnlocked,
    evaluateSkillUnlock,
    getClassSkillDefs,
    findClassSkill,
    getUnlockedClassSkills,
    resolveSkillCastSpec,
    evaluateSkillCast,
    resolveCounterStanceHit,
    resolveSoulConvertEffect,
    resolveMassHealTargets,
    resolvePlayerEvasionChance,
    resolveManaBoltBasicReplacement,
    resolveSingleHealTarget,
    resolveManaShieldDamage,
    resolveManaDrainEffect,
    resolveBindArrowDebuff,
    estimateSecondarySkillSustainProfile,
    WHISPER_RETURN_SCROLL_ID,
    RANDOM_LEAP_SCROLL_ID,
    FORM_IMPRINT_SCROLL_CANONICAL_ID,
    LEGACY_RETURN_SCROLL_ID,
    LEGACY_TELEPORT_SCROLL_ID,
    LEGACY_POLY_SCROLL_ID,
    LEGACY_SCROLL_UNIFICATION_MAP,
    RETURN_SCROLL_IDS,
    LEAP_SCROLL_IDS,
    MOVEMENT_SCROLL_IDS,
    SAFE_RETURN_MAP_ID,
    RANDOM_LEAP_COOLDOWN_SEC,
    RANDOM_LEAP_MIN_SAFE_DIST_TILES,
    resolveCanonicalScrollId,
    consolidateLegacyScrollConsumables,
    getUnifiedScrollStock,
    isSafeZoneMap,
    resolveSafeReturnDestination,
    isLeapTileWalkable,
    findRandomLeapDestination,
    evaluateWhisperReturnScroll,
    evaluateRandomLeapScroll,
    resolvePreferredScrollId,
    VALID_MONSTER_TAGS,
    MONSTER_TAG_LABELS,
    HOLY_WATER_ITEM_ID,
    HOLY_WATER_DURATION_SEC,
    HOLY_WATER_UNDEAD_BONUS,
    HOLY_WATER_NIGHT_FRENZY_BONUS,
    HOLY_WATER_NIGHT_FRENZY_DAMAGE_REDUCTION,
    MAX_TAG_AFFINITY_BONUS,
    NIGHT_UNDEAD_AWAKENING,
    NIGHT_UNDEAD_FRENZY_SPECS,
    NIGHT_UNDEAD_FRENZY_ANNOUNCEMENT,
    ABYSSAL_BONE_SHARD_ID,
    ARCANE_LEAP_SCROLL_ID,
    VOLATILE_SALVAGE_YIELD,
    resolveEffectiveSafeEnhance,
    computeTagAffinityMultiplier,
    calcCombatDamageWithAffinity,
    resolveNightUndeadAwakening,
    applyNightAwakeningMonsterMetrics,
    applyNightAwakeningKillRewards,
    computeNightUndeadFrenzy,
    formatWorldClockHudBadge,
    applyNightFrenzyKillRewards,
    resolveHolyWaterNightFrenzyMitigation,
    applyHolyWaterNightFrenzyMitigation,
    WORLD_CLOCK_CYCLE_MS,
    DEFAULT_WORLD_PHASE_ID,
    WORLD_PHASES,
    DEFAULT_DAY_WORLD_CLOCK,
    createFixedWorldClock,
    resolveWorldClock,
    CRAFT_MIN_QTY,
    CRAFT_MAX_QTY,
    CRAFT_MAX_STACK_CAP,
    CRAFT_CATEGORIES,
    CRAFT_CATEGORY_LABELS,
    CRAFT_REJECT_CODES,
    TOME_LEARN_CODES,
    sanitizeUnlockedSkills,
    extractCraftingInventorySnapshot,
    clampCraftQuantity,
    listCraftRecipes,
    calcMaxCraftableQuantity,
    evaluateCraftRecipe,
    evaluateSkillTomeLearn,
    ALIGNMENT_MIN,
    ALIGNMENT_MAX,
    ALIGNMENT_DEFAULT,
    ALIGNMENT_CHAOTIC_MAX,
    ALIGNMENT_NEUTRAL_MIN,
    ALIGNMENT_NEUTRAL_MAX,
    ALIGNMENT_LAWFUL_MIN,
    ALIGNMENT_DEEP_CHAOS_MAX,
    ALIGNMENT_CHAOS_MIN,
    ALIGNMENT_CHAOS_MAX,
    ALIGNMENT_ORDER_MIN,
    ALIGNMENT_ORDER_MAX,
    ALIGNMENT_DEEP_ORDER_MIN,
    ALIGNMENT_NEWBIE_PROTECTION_MAX_LEVEL,
    CHAOS_BOUNTY_REPEAT_WINDOW_SEC,
    CHAOS_BOUNTY_TAX_BURN_BPS,
    CHAOS_BOUNTY_PAYOUT_BPS,
    ATONEMENT_SANCTUARY_MAP_ID,
    ATONEMENT_NEUTRAL_CAP_SCORE,
    ATONEMENT_POINTS_PER_STEP,
    ATONEMENT_CRONIA_PER_POINT,
    ALIGNMENT_GRADES_5,
    ALIGNMENT_GRADE_SPECS,
    clampAlignment,
    getAlignmentTier,
    getAlignmentGrade5,
    getAlignmentSpec,
    getAlignmentLabel,
    encodeAlignmentPresenceCode,
    decodeAlignmentPresenceGrade,
    isChaosAlignment,
    isOrderAlignment,
    getAlignmentDeathExpLossRate,
    getAlignmentPotionHealBonusRate,
    getAlignmentPvpDamageMultiplier,
    getAlignmentPveDamageMultiplier,
    getAlignmentShopSurchargeMultiplier,
    getAlignmentShopSurchargePct,
    resolveShopPriceModifier,
    calcShopEffectiveUnitPrice,
    calcShopSurchargedUnitPrice,
    calcShopSurchargedTotalCost,
    getSanctuaryShackleSeconds,
    calcAlignmentDeathPenalty,
    getAlignmentEffectSummary,
    calcPvpAlignmentDelta,
    computeChaosBountySettlement,
    calcMonsterAlignmentRecovery,
    evaluateAlignmentAtonement,
    SOUL_BOND_STONE_ID,
    DEFAULT_COMPANION_SUMMON_SEC,
    COMPANION_IDS,
    COMPANION_CONTRACT_TO_ID,
    COMPANION_ID_TO_CONTRACT,
    COMPANION_ARCHETYPE_LABELS,
    COMPANION_ELEMENT_LABELS,
    COMPANION_UNLOCK_CODES,
    COMPANION_SELECT_CODES,
    COMPANION_SUMMON_CODES,
    ZERO_COMPANION_AURA,
    isValidCompanionId,
    sanitizeUnlockedCompanions,
    isCompanionUnlocked,
    normalizeActiveCompanionId,
    getPlayerSummonRemainingSec,
    resolveActiveSummonedCompanion,
    isCompanionSummonActive,
    resolvePresenceCompanionId,
    resolveCompanionForContract,
    evaluateCompanionContractUnlock,
    evaluateSelectActiveCompanion,
    evaluateSoulBondSummon,
    tickCompanionSummonTimer,
    computeCompanionAuraModifiers,
    applyCompanionTelegraphReduction,
    computeCompanionAssistDamage,
    evaluateCompanionAssistStrike,
    evaluateAutoCompanionSummon,
    SANCTUARY_CITADEL_MAP_ID,
    SANCTUARY_ALTAR_DEFAULT,
    SANCTUARY_WAR_CYCLE_SEC,
    SANCTUARY_WAR_CYCLE_MS,
    SANCTUARY_WAR_ACTIVE_SEC,
    SANCTUARY_WAR_ACTIVE_MS,
    SANCTUARY_WAR_COOLDOWN_SEC,
    SANCTUARY_WAR_COOLDOWN_MS,
    SANCTUARY_WAR_PHASES,
    SANCTUARY_WAR_PHASE_LABELS,
    SANCTUARY_SCORE_BATCH_WINDOW_MS,
    SANCTUARY_SCORE_BATCH_CAP,
    SANCTUARY_MIN_IMPRINT_SCORE,
    SANCTUARY_HOLDER_SHOP_DISCOUNT_BPS,
    SANCTUARY_HOLDER_SHOP_DISCOUNT_PCT,
    SANCTUARY_HOLDER_MAX_HP_BONUS_RATE,
    SANCTUARY_HOLDER_BOSS_DAMAGE_REDUCTION,
    SANCTUARY_VICTORY_SUPPLY_PACKAGE,
    ZERO_SANCTUARY_HOLDER_AURA,
    resolveSanctuaryWarClock,
    normalizeSanctuaryAltar,
    calcDistanceToSanctuaryAltar,
    isWithinSanctuaryAltar,
    clampSanctuaryBatchScore,
    computeSanctuaryContribution,
    isSanctuaryOfficialWarPvp,
    isSanctuaryHolderActive,
    computeSanctuaryHolderAura,
    applySanctuaryHolderMaxHp,
    applySanctuaryHolderBossDamageReduction,
    evaluateSanctuaryImprintEligibility,
    createSanctuaryScoreBatcher,
    HASTE_STAGE1_ITEM_ID,
    FORM_IMPRINT_SCROLL_ID,
    PREFERRED_FORM_AUTO_HIGHEST,
    BASE_APPEARANCE_AGGRO_FORM_ID,
    HASTE_STAGE1_DURATION_SEC,
    HASTE_STAGE2_DURATION_SEC,
    TACTICAL_FORM_DURATION_SEC,
    MIN_TEMPO_SPEED_MULTIPLIER,
    MAX_TEMPO_SPEED_MULTIPLIER,
    MAX_TOTAL_MOVE_SPEED_MULTIPLIER,
    HASTE_STAGE1_SPEC,
    HASTE_STAGE2_SPECS,
    HASTE_STAGE2_ITEM_IDS,
    CLASS_TO_STAGE2_HASTE_ITEM,
    TACTICAL_FORMS,
    TACTICAL_FORM_IDS,
    MORPHED_TACTICAL_FORMS,
    MORPHED_TACTICAL_FORM_IDS,
    TACTICAL_FORMS_BY_ID,
    ZERO_TEMPO_MODIFIERS,
    isValidTacticalFormId,
    getTacticalFormById,
    isBaseAppearanceTacticalForm,
    resolveVisualTacticalFormId,
    normalizePreferredFormId,
    resolveClassStage2HasteItemId,
    getHasteItemSpec,
    canUseHasteItem,
    evaluateHasteItemUse,
    getUnlockedTacticalForms,
    resolveTacticalForm,
    resolveHasteTier,
    normalizeHasteTier,
    computeTempoModifiers,
    shouldMonsterIgnoreAggro,
    applyTacticalFormTelegraphReduction,
    normalizeActiveTempoBuffs,
    buildActiveTempoBuffsPayload,
    SET_ARMOR_SLOTS,
    SET_TIER_THRESHOLDS,
    EQUIP_SETS,
    EQUIP_SETS_BY_ID,
    ITEM_ID_TO_SET_ID,
    CLASS_TO_SIGNATURE_SET_ID,
    resolveItemSetId,
    getItemSetDefinition,
    createZeroSetModifiers,
    computeEquippedSetModifiers
  };

  return {
    CLASSES,
    SKILLS,
    ITEMS,
    MATERIALS,
    CONSUMABLES,
    SKILL_TOMES,
    SKILL_TOMES_BY_SKILL_ID,
    COMPANION_CONTRACTS,
    COMPANION_CONTRACTS_BY_COMPANION_ID,
    COMPANIONS,
    COMPANIONS_BY_ID,
    TACTICAL_FORMS,
    TACTICAL_FORMS_BY_ID,
    CRAFT_RECIPES,
    CRAFT_RECIPES_BY_ID,
    EQUIP_TEMPLATES,
    EQUIP_SETS,
    EQUIP_SETS_BY_ID,
    DROP_TABLES,
    ENCHANT_RULES,
    POLYMORPHS,
    SHOP_CATALOG,
    MONSTERS,
    VALID_MONSTER_TAGS,
    MONSTER_TAG_LABELS,
    MAPS,
    TALENT_CONFIG,
    TALENT_TREES,
    TALENTS,
    MAX_LEVEL: ACTIVE_LEVEL_GROWTH_RULES.maxLevel,
    LEVEL_GROWTH_RULES: ACTIVE_LEVEL_GROWTH_RULES,
    MAX_TALENT_POINTS,
    RULES,
    REGISTRY: content.registry,
    LOAD_ERRORS: content.errors,
    loadAllContent,
    BOUND_CATALYST_ITEM_ID,
    DEFAULT_BOUND_ITEM_IDS,
    isBoundItem: (itemOrId) => isBoundItem(itemOrId, ITEMS),
    getExpNeeded,
    instantiateEquip,
    createNewCharacter,
    calcPlayerStats,
    getEarnedTalentPoints,
    getAllocatedTalentPoints,
    getAvailableTalentPoints,
    sanitizePlayerTalents: (p) => sanitizePlayerTalents(p, TALENT_TREES),
    computeTalentModifiers: (p) => computeTalentModifiers(p, TALENT_TREES),
    canAllocateTalent: (p, id) => canAllocateTalent(p, id, TALENT_TREES),
    allocateTalent: (p, id) => allocateTalent(p, id, TALENT_TREES),
    calcTalentRespecCost: (p) => calcTalentRespecCost(p, TALENT_TREES),
    resetTalents: (p) => resetTalents(p, TALENT_TREES),
    getTalentTreeState: (p) => getTalentTreeState(p, TALENT_TREES)
  };
})();
