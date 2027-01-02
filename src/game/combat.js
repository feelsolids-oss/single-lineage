/* ==========================================================================
   combat.js - 전투·스킬·소비/전설 쿨다운·강화/장착/변신·경험치/드랍·소셜/PvP 모듈
   - 공격 판정(명중·회피·치명타·데미지), 10초 전설 쿨다운, 처치 보상·성장, 필드 PvP
   ========================================================================== */

import { StorageService } from '../net/storage.js';
import { SessionManager } from '../net/session.js';
import { SocialService } from '../net/social.js';
import {
  AOI_RADIUS_TILES,
  isWithinAoiRadius,
  resolveOpenFieldThrottleProfile
} from '../net/netConfig.js';
import {
  calcPopulationScaledRespawnSec,
  recordMonsterThreat,
  createKillSettlementGuard,
  createMobHitBatcher,
  decodeMobHitBatchPacket
} from '../net/openFieldCombat.js';
import {
  EMPTY_PARTY_SYNERGY,
  PARTY_EXP_BONUS_PCT_BY_ACTIVE_COUNT,
  resolvePartySynergy,
  formatPartySynergySummary,
  applyPartySynergyToAtk,
  applyPartySynergyDamageTaken,
  recordMonsterEngagement,
  buildKillContributionRecords,
  calcPartyContributionShares
} from '../core/partySynergy.js';
import { SoundEngine } from '../audio/soundEngine.js';
import { GameData } from '../data/gameData.js';
import {
  EQUIPMENT_SLOT_ORDER,
  createEmptyEquipmentMap,
  getCanonicalItemSlot,
  normalizeEquipmentMap,
  resolveTargetEquipSlot
} from '../core/equipmentSlots.js';
import {
  normalizeEquipAffixId,
  getEquipAffix,
  formatAffixedEquipName,
  formatEquipAffixBadgeText,
  rollDropEquipAffix,
  aggregateEquippedAffixModifiers
} from '../core/equipAffixes.js';
import {
  EQUIP_SELL_RARITY_LABELS,
  resolveEnabledAutoSellRarities,
  partitionBagEquipsForBatchSell
} from '../core/equipAutoSell.js';
import {
  isEquipLocked,
  evaluateEquipReforge
} from '../core/equipLockAndReforge.js';
import {
  IDENTIFY_SCROLL_ITEM_ID,
  isEquipIdentified,
  shouldDropUnidentified,
  sanitizeEquipRandomStats,
  evaluateEquipIdentify,
  buildIdentifyResultPopupModel
} from '../core/equipIdentify.js';
import {
  COLLECTION_TIER_LABELS,
  sanitizeEquipCollection,
  computeEquipCollectionModifiers,
  evaluateCollectionRegistration,
  formatCollectionRewardSummary
} from '../core/equipCollection.js';
import {
  ANCIENT_RELIC_CATALOG,
  ANCIENT_RELICS_BY_ID,
  sanitizeAncientRelicState,
  mergeAuthoritativeAncientRelicState,
  addAncientRelicOverflowExp,
  computeAncientRelicAndAwakeningModifiers,
  evaluateRelicImprint,
  evaluateSlotAwakening,
  formatRelicBonusSummary,
  formatAwakeningBonusSummary
} from '../core/ancientRelicAwakening.js';
import { HuntingReportTracker } from '../core/huntingReport.js';
import {
  planAutoRestockPurchases,
  evaluateAutoReturnToHuntingMap
} from '../core/autoRestock.js';
import {
  MARKET_MAX_ACTIVE_LISTINGS,
  MARKET_BASE_FEE_BPS,
  MARKET_SANCTUARY_FEE_BPS,
  collectMarketListableBagEntries,
  evaluateMarketListing,
  evaluateMarketPurchase,
  normalizeMarketListingRow
} from '../core/consignmentMarket.js';
import { validatePinChangeInput } from '../core/pinChange.js';
import {
  isGmCharacter,
  createDefaultGmRuntimeState,
  normalizeGmDamageMultiplier,
  normalizeGmWorldClockMode,
  checkGmEconomyActionAllowed,
  buildAllCollectionSealsList
} from '../core/gmConsole.js';
import {
  PROOF_TOWER_MAP_ID,
  PROOF_TOWER_BASE_MAX_STAGE,
  PROOF_TOWER_DEEP_MIN_STAGE,
  PROOF_TOWER_MAX_STAGE,
  PROOF_TOWER_DEEP_MIN_LEVEL,
  PROOF_TOWER_STAGES,
  PROOF_TOWER_MIN_VALID_CLEAR_MS,
  getProofTowerStageSpec,
  isProofTowerDeepStage,
  resolveProofTowerWeekCycle,
  resolveProofTowerWeeklyAffixSeason,
  getProofTowerSeasonRotationPreview,
  resolveProofTowerEffectiveStageSpec,
  computeProofTowerStageClearReward,
  computeProofTowerWeeklyReward,
  sanitizeProofTowerProgress,
  evaluateProofTowerEntry,
  evaluateProofTowerReadiness,
  formatProofTowerDuration
} from '../core/proofTower.js';
import {
  ABYSS_RIFT_MAP_ID,
  ABYSS_RIFT_MAX_TIER,
  ABYSS_RIFT_TOTAL_WAVES,
  ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP,
  ABYSS_RIFT_TIERS,
  ABYSS_RIFT_MIN_VALID_CLEAR_MS,
  getAbyssRiftTierSpec,
  resolveAbyssRiftWeekClock,
  resolveAbyssRiftPartyScaling,
  sanitizeAbyssRiftProgress,
  evaluateAbyssRiftEntry,
  computeAbyssRiftClearReward,
  buildAbyssRiftWaveEntitiesSpec,
  evaluateAbyssRiftReadiness,
  formatAbyssRiftDuration
} from '../core/abyssRiftRaid.js';
import {
  WORLD_BOSS_ARENA_MAP_ID,
  WORLD_BOSS_STRIKE_SEC,
  WORLD_BOSS_STRIKE_HP,
  WORLD_BOSS_STRIKES_PER_WINDOW,
  WORLD_BOSS_MIN_LEVEL,
  WORLD_BOSS_MIN_VALID_STRIKE_MS,
  WORLD_BOSS_MAX_VALID_STRIKE_MS,
  WORLD_BOSSES,
  resolveWorldBossWindow,
  sanitizeWorldBossProgress,
  resolveWorldBossSlot,
  resolveWorldBossStrikesLeft,
  clampWorldBossStrikeDamage,
  computeWorldBossStrikeReward,
  computeWorldBossSettlement,
  isWorldBossSettlementClaimable,
  evaluateWorldBossEntry,
  buildWorldBossStrikeEntitySpec,
  measureWorldBossStrikeDamage,
  applyWorldBossStrikeToProgress,
  formatWorldBossDamage
} from '../core/worldBoss.js';
import {
  SANCTUARY_SIEGE_ARENA_MAP_ID,
  SANCTUARY_SIEGE_MIN_LEVEL,
  SIEGE_DEFENSE_STRIKE_SEC,
  SIEGE_DEFENSE_STRIKE_HP,
  SIEGE_DEFENSE_STRIKES_PER_WINDOW,
  SIEGE_DEFENSE_MIN_VALID_MS,
  SIEGE_DEFENSE_MAX_VALID_MS,
  SIEGE_UNDERCROFT_MIN_VALID_MS,
  SIEGE_UNDERCROFT_TIME_GRACE_MS,
  SIEGE_RAIDERS,
  SIEGE_UNDERCROFT_FLOORS,
  resolveSiegeWindow,
  resolveSiegeDay,
  sanitizeSanctuarySiegeProgress,
  resolveDefenseSlot,
  resolveDefenseStrikesLeft,
  resolveUndercroftState,
  clampSiegeStrikeDamage,
  evaluateUndercroftClear,
  computeDefenseStrikeReward,
  computeDefenseSettlement,
  isDefenseSettlementClaimable,
  evaluateSiegeEntry,
  buildSiegeEntitySpec,
  measureSiegeDamage,
  applyDefenseStrikeToProgress,
  applyUndercroftClearToProgress,
  getUndercroftFloorSpec,
  getSiegeRaiderSpec,
  formatSiegeDamage
} from '../core/sanctuaryDefense.js';
import { PowerSaveManager } from '../core/powerSave.js';
import { RemotePlayers } from './remotePlayers.js';
import { createPartyExpBatcher } from '../core/expBatcher.js';
import { buildSaveSignature } from '../core/saveGate.js';
import { POLL_POLICY } from '../core/pollPolicy.js';
import {
  QUOTA_PROFILE_ULTRA_LOW,
  ULTRA_LOW_QUOTA_POLICY
} from '../core/quotaBudget.js';
import {
  decideAutoActions,
  evaluateAutoCrisisEscape,
  evaluateAutoHolyWater,
  evaluateAutoTempoBuffs,
  isSkillAutoEnabled,
  createAutoTickGate,
  isEngagedMonster
} from '../core/autoPolicy.js';
import { VALTRA_PALETTE_BY_KEY } from '../ui/palette.js';
import {
  saveStoredAutoSettings
} from '../core/autoSettingsStore.js';
import {
  getDefaultSkillQuickslots,
  sanitizeSkillQuickslots,
  reduceSkillQuickslots,
  saveStoredSkillBook
} from '../core/skillBook.js';
import {
  isPointInTelegraph,
  calcBossPatternDamage,
  cancelBossTelegraph
} from '../ai/bossPattern.js';
import {
  MAX_LEVEL,
  MAX_ENHANCE_LEVEL,
  ENHANCE_RULES,
  getEnchantTierMeta,
  isMaxLevel,
  calcExpNeeded,
  calcClassBaseStatsAtLevel,
  calcMeleeDamage,
  calcCombatDamageWithAffinity,
  HOLY_WATER_ITEM_ID,
  HOLY_WATER_DURATION_SEC,
  computeNightUndeadFrenzy,
  applyNightFrenzyKillRewards,
  applyHolyWaterNightFrenzyMitigation,
  evaluateEnchantCatalyst,
  ABYSSAL_BONE_SHARD_ID,
  ARCANE_LEAP_SCROLL_ID,
  VOLATILE_SALVAGE_YIELD,
  resolveEffectiveSafeEnhance,
  rollEnchantStep,
  calcEnchantFee,
  clampAlignment,
  getAlignmentTier,
  getAlignmentGrade5,
  getAlignmentLabel,
  encodeAlignmentPresenceCode,
  getAlignmentEffectSummary,
  calcAlignmentDeathPenalty,
  evaluateAlignmentAtonement,
  ATONEMENT_NEUTRAL_CAP_SCORE,
  canEngagePvp,
  calcMonsterAlignmentRecovery,
  normalizeAutoSettings,
  evaluateAutoBuffTrigger,
  WIZARD_BASIC_SPLASH_HALF_TILES,
  WIZARD_BASIC_PRIMARY_MULT,
  WIZARD_BASIC_SPLASH_MULT,
  WIZARD_BASIC_MAX_TARGETS,
  selectWizardSplashTargets,
  sanitizePlayerTalents,
  computeTalentModifiers,
  calcPotionHealAmount,
  applyTalentDamageReduction,
  allocateTalent as allocatePlayerTalentRule,
  resetTalents as resetPlayerTalentsRule,
  getTalentTreeState,
  CAST_REJECT_CODES,
  MOTION_STATES,
  HIT_REACTION_CONTRACT,
  resolveMultiHitStaggerOffsets,
  computeMultiHitFloaterLayout,
  findClassSkill,
  getClassSkillDefs,
  sanitizeUnlockedSkills,
  evaluateCraftRecipe,
  evaluateSkillTomeLearn,
  evaluateSkillUnlock,
  resolveAttackSpeedProfile,
  resolveAttackMotionTiming,
  evaluateSkillCast,
  triggerMotionAction,
  resolveCounterStanceHit,
  resolveSoulConvertEffect,
  resolveMassHealTargets,
  resolvePlayerEvasionChance,
  resolveManaBoltBasicReplacement,
  resolveSingleHealTarget,
  resolveManaShieldDamage,
  resolveManaDrainEffect,
  resolveBindArrowDebuff,
  WHISPER_RETURN_SCROLL_ID,
  RANDOM_LEAP_SCROLL_ID,
  MOVEMENT_SCROLL_REJECT_CODES,
  isSafeZoneMap,
  isSkillUnlocked,
  evaluateWhisperReturnScroll,
  evaluateRandomLeapScroll,
  resolvePreferredScrollId,
  SOUL_BOND_STONE_ID,
  COMPANION_UNLOCK_CODES,
  COMPANION_SELECT_CODES,
  COMPANION_SUMMON_CODES,
  sanitizeUnlockedCompanions,
  normalizeActiveCompanionId,
  getPlayerSummonRemainingSec,
  isCompanionSummonActive,
  resolveActiveSummonedCompanion,
  evaluateCompanionContractUnlock,
  evaluateSelectActiveCompanion,
  evaluateSoulBondSummon,
  computeCompanionAuraModifiers,
  applyCompanionTelegraphReduction,
  evaluateCompanionAssistStrike,
  evaluateAutoCompanionSummon,
  SANCTUARY_CITADEL_MAP_ID,
  SANCTUARY_MIN_IMPRINT_SCORE,
  SANCTUARY_SCORE_BATCH_CAP,
  SANCTUARY_SCORE_BATCH_WINDOW_MS,
  SANCTUARY_VICTORY_SUPPLY_PACKAGE,
  resolveSanctuaryWarClock,
  normalizeSanctuaryAltar,
  isWithinSanctuaryAltar,
  isSanctuaryHolderActive,
  computeSanctuaryHolderAura,
  applySanctuaryHolderMaxHp,
  applySanctuaryHolderBossDamageReduction,
  evaluateSanctuaryImprintEligibility,
  createSanctuaryScoreBatcher,
  HASTE_STAGE1_ITEM_ID,
  FORM_IMPRINT_SCROLL_ID,
  PREFERRED_FORM_AUTO_HIGHEST,
  TACTICAL_FORM_DURATION_SEC,
  MAX_TOTAL_MOVE_SPEED_MULTIPLIER,
  HASTE_STAGE1_SPEC,
  HASTE_STAGE2_SPECS,
  TACTICAL_FORMS,
  TACTICAL_FORMS_BY_ID,
  isValidTacticalFormId,
  getTacticalFormById,
  normalizePreferredFormId,
  resolveClassStage2HasteItemId,
  getHasteItemSpec,
  canUseHasteItem,
  evaluateHasteItemUse,
  resolveTacticalForm,
  resolveHasteTier,
  computeTempoModifiers,
  applyTacticalFormTelegraphReduction,
  normalizeActiveTempoBuffs,
  buildActiveTempoBuffsPayload,
  computeEquippedSetModifiers
} from '../core/rules.js';

const NEWBIE_PROTECT_LEVEL = 10;
const DEATH_EXP_PENALTY_RATE = 0.05;
const PLAYER_COLLISION_RADIUS = 0.34;

const PVP_REJECT_MESSAGES = {
  SELF_ATTACK_NOT_ALLOWED: '자기 자신은 공격할 수 없습니다.',
  SAFE_ZONE_PROTECTED: '안전지대 보호 — 마을 및 안전지대에서는 PvP 공격이 차단됩니다.',
  PVP_BEGINNER_PROTECTED: '초보자 보호 — Lv.5 이하 모험가는 PvP 교전이 차단됩니다.',
  FRIENDLY_FIRE_BLOCKED: '아군 공격 불가 — 동일 파티 또는 동일 결의단원은 공격할 수 없습니다.',
  ZONE_MISMATCH: '대상과 같은 필드 사냥터에 있을 때만 교전할 수 있습니다.',
  TARGET_ALREADY_DEAD: '대상이 이미 전투 불능 상태이거나 마을로 후송되었습니다.',
  ACTION_IN_FLIGHT: '이전 PvP 공격 요청을 처리 중입니다.'
};

const translatePvpRejectReason = (code) =>
  PVP_REJECT_MESSAGES[code] || '대상을 공격할 수 없는 상태입니다.';

let nextCombatDomainInstanceSeq = 0;

export function createCombatDomain(ctx = {}) {
  const state = ctx.state || {};
  const actions = ctx.actions || {};

  if (state.legendaryClaimInFlight === undefined) state.legendaryClaimInFlight = false;
  if (!state.pendingSkillTimers) state.pendingSkillTimers = new Set();
  if (state.combatActionEpoch === undefined) state.combatActionEpoch = 0;

  // 오토 스킬 의사결정은 0.25초 틱 게이트로 제한하여 프레임당 중복 시전·RPC·브로드캐스트를 방지
  const autoCastGate = createAutoTickGate();
  const killSettlementGuard = createKillSettlementGuard(512);
  const remoteHitDedupGuard = createKillSettlementGuard(512);
  let localPartyBatchSeq = 0;

  function resolveCurrentOpenFieldThrottle() {
    const mapPlayers = Math.max(1, state.net?.PresenceManager?.getOnlineCount?.() || 1);
    return resolveOpenFieldThrottleProfile(mapPlayers);
  }

  const isCombatQuotaDormant = () =>
    Boolean(
      state.powerSaveActive ||
        PowerSaveManager.isPowerSaveActive() ||
        (typeof document !== 'undefined' && document.visibilityState === 'hidden')
    );

  const mobHitBatcher = createMobHitBatcher({
    getIntervalMs: () => {
      const base = resolveCurrentOpenFieldThrottle().hitBatchIntervalMs;
      if (actions.isLiveRealtimeQuotaGateActive && !actions.isLiveRealtimeQuotaGateActive()) {
        return base;
      }
      return isCombatQuotaDormant() ? Math.max(base, 1800) : Math.max(base, 850);
    },
    getLeadingEdge: () => !isCombatQuotaDormant() && resolveCurrentOpenFieldThrottle().leadingEdgeHits,
    onFlush: (packet) => {
      if (
        actions.isLiveRealtimeQuotaGateActive?.() &&
        actions.hasOtherPeersOnMap &&
        !actions.hasOtherPeersOnMap(packet?.map)
      ) {
        return;
      }
      state.net?.RealtimeClient?.sendCombat?.(packet);
    }
  });

  let lastRealtimeFxTxAt = 0;
  function emitRealtimeFx(payload, { force = false } = {}) {
    if (!state.activeCharacterId || !state.player || !payload) return false;
    if (
      (actions.isUltraLowQuotaMode?.() || state.quotaSaverProfile === QUOTA_PROFILE_ULTRA_LOW) &&
      ULTRA_LOW_QUOTA_POLICY.suppressCombatFx
    ) {
      return false;
    }
    const quotaGate = Boolean(actions.isLiveRealtimeQuotaGateActive?.());
    const mapId = payload.map || state.player.mapId;
    if (quotaGate && actions.hasOtherPeersOnMap && !actions.hasOtherPeersOnMap(mapId)) {
      return false;
    }
    if (quotaGate && !force && isCombatQuotaDormant()) return false;
    const now = Date.now();
    if (quotaGate && !force && now - lastRealtimeFxTxAt < 2500) return false;
    const sent = Boolean(state.net?.RealtimeClient?.sendFx?.(payload));
    if (sent) {
      lastRealtimeFxTxAt = now;
    }
    return sent;
  }

  function flushPendingMobHits(nowMs = Date.now(), { force = false } = {}) {
    return force ? mobHitBatcher.flush(nowMs) : mobHitBatcher.flushDue(nowMs);
  }

  function resetMobHitBatcher() {
    mobHitBatcher.reset();
  }

  function resolveCurrentSharedCombatMode() {
    if (isGmCharacter(state.player)) {
      return { isShared: false, isHost: false, isFollower: false };
    }
    const map = state.player ? GameData.MAPS[state.player.mapId] : null;
    if (!map || map.isSafeZone || map.safe) {
      return { isShared: false, isHost: false, isFollower: false };
    }
    const rt = state.net?.RealtimeClient;
    const connected = Boolean(
      state.activeCharacterId && rt?.getMetrics?.()?.connected === true
    );
    const role = actions.resolveOpenFieldMonsterRole?.(map);
    if (!connected || role?.mode !== 'shared') {
      return { isShared: false, isHost: false, isFollower: false };
    }
    const isHost = Boolean(role.shouldSimulateLocally);
    return {
      isShared: true,
      isHost,
      isFollower: !isHost
    };
  }

  function cancelPendingCombatActions({ resetMotion = true } = {}) {
    state.combatActionEpoch = (state.combatActionEpoch || 0) + 1;
    autoCastGate.reset();
    if (state.pendingSkillTimers && typeof state.pendingSkillTimers.forEach === 'function') {
      state.pendingSkillTimers.forEach((tid) => {
        try {
          clearTimeout(tid);
        } catch (_) {}
      });
      state.pendingSkillTimers.clear();
    }
    if (resetMotion && state.actorState) {
      triggerMotionAction(state.actorState, 'reset');
    }
    return state.combatActionEpoch;
  }
  if (!state.autoBuffWaitLogged) {
    state.autoBuffWaitLogged = {
      haste_potion: false,
      poly_scroll: false,
      holy_water: false,
      soul_bond_stone: false
    };
  }
  if (!state.legendaryCooldownState) {
    state.legendaryCooldownState = {
      loaded: false,
      can_claim: true,
      canClaim: true,
      claimed_today: false,
      claimedToday: false,
      last_item_id: null,
      last_claimed_at: null,
      next_reset_at: null,
      remaining_seconds: 0,
      syncedAtMs: 0
    };
  }
  if (state.socialSyncInFlight === undefined) state.socialSyncInFlight = false;
  if (state.socialMutationLockCount === undefined) state.socialMutationLockCount = 0;
  if (state.lastTrackedActiveTradeId === undefined) state.lastTrackedActiveTradeId = null;
  if (!state.socialState) {
    state.socialState = {
      loaded: false,
      mutationInFlight: false,
      alignmentScore: 500,
      alignmentTier: 'neutral',
      pkCount: 0,
      lawfulKills: 0,
      party: null,
      partyMembers: [],
      partyInvites: [],
      trade: null,
      tradeInitiatorItems: [],
      tradePartnerItems: [],
      unreadMailCount: 0,
      unclaimedMailCount: 0,
      guild: null,
      guildMyRole: null,
      guildMembers: [],
      guildWarehouseSummary: null,
      publicGuilds: [],
      lastSyncedAt: 0
    };
  }

  function formatCooldownHms(totalSec) {
    const s = Math.max(0, Math.floor(Number(totalSec) || 0));
    const hh = String(Math.floor(s / 3600)).padStart(2, '0');
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function getLiveLegendaryCooldown() {
    const nowMs = Date.now();
    const cdState = state.legendaryCooldownState;
    if (cdState.can_claim) {
      return {
        ...cdState,
        inFlight: state.legendaryClaimInFlight,
        can_claim: true,
        canClaim: true,
        claimed_today: false,
        claimedToday: false,
        remaining_seconds: 0,
        remainingSeconds: 0
      };
    }

    let remSec = 0;
    if (cdState.next_reset_at) {
      const resetMs = new Date(cdState.next_reset_at).getTime();
      if (Number.isFinite(resetMs)) {
        remSec = Math.max(0, Math.ceil((resetMs - nowMs) / 1000));
      }
    } else if (cdState.syncedAtMs > 0) {
      const elapsedSec = Math.floor((nowMs - cdState.syncedAtMs) / 1000);
      remSec = Math.max(0, (cdState.remaining_seconds || 0) - elapsedSec);
    }

    if (remSec <= 0) {
      state.legendaryCooldownState = {
        ...cdState,
        can_claim: true,
        canClaim: true,
        claimed_today: false,
        claimedToday: false,
        remaining_seconds: 0,
        syncedAtMs: nowMs
      };
      return {
        ...state.legendaryCooldownState,
        inFlight: state.legendaryClaimInFlight,
        remainingSeconds: 0
      };
    }

    return {
      ...cdState,
      inFlight: state.legendaryClaimInFlight,
      can_claim: false,
      canClaim: false,
      claimed_today: true,
      claimedToday: true,
      remaining_seconds: remSec,
      remainingSeconds: remSec
    };
  }

  function emitLegendaryCooldownEvent() {
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('valtra-legendary-cooldown', {
          detail: getLiveLegendaryCooldown()
        })
      );
    }
  }

  async function refreshLegendaryCooldown() {
    try {
      const res = await StorageService.getLegendaryCooldown();
      if (res && res.ok) {
        const claimed = Boolean(res.claimed_today);
        const canClaim = res.can_claim !== undefined ? Boolean(res.can_claim) : !claimed;
        state.legendaryCooldownState = {
          loaded: true,
          can_claim: canClaim,
          canClaim,
          claimed_today: claimed,
          claimedToday: claimed,
          last_item_id: res.last_item_id || null,
          last_claimed_at: res.last_claimed_at || null,
          next_reset_at: res.next_reset_at || null,
          remaining_seconds: canClaim ? 0 : Math.max(1, Number(res.remaining_seconds || 0)),
          syncedAtMs: Date.now()
        };
      }
    } catch (_) {}
    emitLegendaryCooldownEvent();
    state.callbacks?.onHudUpdate?.();
    return getLiveLegendaryCooldown();
  }

  async function tryClaimLegendaryDrop(itemOrId, monsterId = null, dropOrigin = null) {
    const player = state.player;
    if (!player) return { ok: false, allowed: false, reason: 'NO_PLAYER' };
    const eTpl =
      typeof itemOrId === 'string'
        ? GameData.EQUIP_TEMPLATES[itemOrId]
        : itemOrId;
    if (!eTpl) return { ok: false, allowed: false, reason: 'UNKNOWN_ITEM' };

    const itemId = eTpl.templateId || eTpl.id;
    if (state.legendaryClaimInFlight) {
      return { ok: false, allowed: false, reason: 'IN_FLIGHT' };
    }

    state.legendaryClaimInFlight = true;
    emitLegendaryCooldownEvent();

    try {
      const res = await StorageService.claimLegendaryDrop({
        itemId,
        monsterId
      });

      if (res && res.allowed === true) {
        state.legendaryCooldownState = {
          loaded: true,
          can_claim: false,
          canClaim: false,
          claimed_today: true,
          claimedToday: true,
          last_item_id: itemId,
          last_claimed_at: res.claimed_at || new Date().toISOString(),
          next_reset_at: res.next_reset_at || null,
          remaining_seconds: Math.max(1, Number(res.remaining_seconds || 1)),
          syncedAtMs: Date.now()
        };

        const preAssignedAffix =
          dropOrigin && typeof dropOrigin === 'object'
            ? normalizeEquipAffixId(dropOrigin.affixId ?? dropOrigin.affix_id)
            : null;
        const explicitPreIdentified = Boolean(
          dropOrigin &&
            typeof dropOrigin === 'object' &&
            (dropOrigin.identified === true ||
              (dropOrigin.identified !== false && preAssignedAffix !== null))
        );
        const rolledAffixId = explicitPreIdentified ? preAssignedAffix : null;
        const newEquip = {
          uid: `eq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          templateId: itemId,
          itemId,
          name: eTpl.name,
          slot: eTpl.slot,
          equipCategory: eTpl.equipCategory,
          iconType: eTpl.iconType,
          rarity: eTpl.rarity || 'legend',
          grade: eTpl.grade || 'legendary',
          identified: explicitPreIdentified,
          randomStats: {},
          affixId: rolledAffixId,
          bound: Boolean(isGmCharacter(player)),
          enchant: 0
        };
        const fullLegendName = formatAffixedEquipName(eTpl.name, rolledAffixId, 0, {
          identified: explicitPreIdentified
        });
        if ((player.bagEquips?.length || 0) >= 950) {
          if (!player.warehouse) player.warehouse = { cur: 0, gold: 0, equips: [] };
          if (!Array.isArray(player.warehouse.equips)) player.warehouse.equips = [];
          if (player.warehouse.equips.length < 100) {
            player.warehouse.equips.push(newEquip);
            actions.log?.(
              `📦 가방 초과 보관 상한(950개)에 도달해 전설 장비 [${fullLegendName}]을(를) 개인 창고에 자동 보관했습니다!`,
              'legend'
            );
          } else {
            player.bagEquips.push(newEquip);
          }
        } else {
          player.bagEquips.push(newEquip);
        }
        PowerSaveManager.recordItemGain(fullLegendName, 1);
        HuntingReportTracker.recordEquipPickup({
          itemId,
          fullName: fullLegendName,
          rarity: 'legend',
          affixId: rolledAffixId,
          affixSummary: !explicitPreIdentified
            ? '미감정 전설 (감정 주문서 필요)'
            : rolledAffixId
              ? formatEquipAffixBadgeText(rolledAffixId)
              : '',
          mapName: GameData.MAPS?.[player.mapId]?.name || player.mapId || ''
        });

        SoundEngine.playItemDrop(true);
        actions.triggerScreenFlash?.('rgba(255, 215, 70, 1)', 0.28);
        const pillarX = Number.isFinite(Number(dropOrigin?.x)) ? Number(dropOrigin.x) : player.x;
        const pillarY = Number.isFinite(Number(dropOrigin?.y)) ? Number(dropOrigin.y) : player.y;
        actions.spawnBurstParticles?.(pillarX, pillarY, '#fde047', 28);
        if (
          !state.powerSaveActive &&
          !PowerSaveManager.isPowerSaveActive() &&
          Array.isArray(state.groundEffects)
        ) {
          state.groundEffects.push({
            type: 'loot_drop_pillar',
            rarity: 'legend',
            x: pillarX,
            y: pillarY,
            life: 2.2,
            maxLife: 2.2
          });
        }

        const affixSuffix =
          explicitPreIdentified && rolledAffixId
            ? ` (✦ ${formatEquipAffixBadgeText(rolledAffixId)})`
            : '';
        const notice = `★ [전설 획득] ${player.nickname}님이 전설 장비 [${fullLegendName}]을(를) 획득했습니다!${affixSuffix} ★`;
        actions.log?.(notice, 'legend');
        if (state.session && !isGmCharacter(player)) {
          StorageService.pushGlobalNotice(state.session.secretCode, notice, 'gold');
        }

        emitLegendaryCooldownEvent();
        state.callbacks?.onInventoryChanged?.();
        state.callbacks?.onHudUpdate?.();
        await actions.saveCurrentCharacter?.(true, { force: true });
        return res;
      }

      if (res?.reason === 'DAILY_CAP_REACHED' || res?.claimed_today) {
        const prevCd = state.legendaryCooldownState;
        state.legendaryCooldownState = {
          loaded: true,
          can_claim: false,
          canClaim: false,
          claimed_today: true,
          claimedToday: true,
          last_item_id: res.last_item_id || prevCd.last_item_id,
          last_claimed_at: res.last_claimed_at || prevCd.last_claimed_at,
          next_reset_at: res.next_reset_at || prevCd.next_reset_at,
          remaining_seconds: Math.max(
            1,
            Number(res.remaining_seconds || prevCd.remaining_seconds || 1)
          ),
          syncedAtMs: Date.now()
        };
        const liveCd = getLiveLegendaryCooldown();
        const remainHms = formatCooldownHms(liveCd.remaining_seconds);
        actions.log?.(
          `⛔ [전설 드롭 쿨다운] 계정 전설 획득 쿨다운 적용 중으로 [${eTpl.name}] 획득이 제한되었습니다. (초기화까지 ${remainHms})`,
          'warn'
        );
      } else {
        actions.log?.(`⚠ 전설 전리품 [${eTpl.name}] 서버 귀속 확인에 실패하여 지급이 보류되었습니다.`, 'warn');
      }

      emitLegendaryCooldownEvent();
      state.callbacks?.onHudUpdate?.();
      return res;
    } finally {
      state.legendaryClaimInFlight = false;
      emitLegendaryCooldownEvent();
    }
  }

  function recalcStats() {
    const player = state.player;
    if (!player) return null;
    const cls = GameData.CLASSES[player.classId] || GameData.CLASSES.knight;
    const lv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(player.level) || 1)));
    const baseStats = calcClassBaseStatsAtLevel(cls, lv);

    let maxHp = baseStats.maxHp;
    let maxMp = baseStats.maxMp;
    let atk = baseStats.atk;
    let def = baseStats.def;
    let crit = cls.critChance;
    let weaponEnchant = 0;
    let equipHitBonus = 0;
    let equipTelegraphReduction = 0;

    Object.values(player.equipment).forEach((inst) => {
      if (!inst) return;
      const tpl = GameData.EQUIP_TEMPLATES[inst.templateId];
      if (!tpl) return;
      const bonus = GameData.ENCHANT_RULES.getBonusStats(inst);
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

    const affixModifiers = aggregateEquippedAffixModifiers(player.equipment);
    atk += affixModifiers.atk;
    def += affixModifiers.def;
    maxHp += affixModifiers.bonusHp;
    maxMp += affixModifiers.bonusMp;
    crit += affixModifiers.critBonus;
    equipHitBonus += affixModifiers.hitBonus;
    equipTelegraphReduction += affixModifiers.bossTelegraphReduction;

    const collectionModifiers = computeEquipCollectionModifiers(
      player.equipCollection ?? player.equip_collection,
      GameData.ITEMS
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

    const ancientRelicModifiers = computeAncientRelicAndAwakeningModifiers(
      player.ancientRelic ?? player.ancient_relic,
      player.equipment,
      GameData.ITEMS
    );
    if (ancientRelicModifiers.active) {
      atk += ancientRelicModifiers.atk;
      def += ancientRelicModifiers.def;
      maxHp += ancientRelicModifiers.bonusHp;
      maxMp += ancientRelicModifiers.bonusMp;
      crit += ancientRelicModifiers.critBonus;
      equipHitBonus += ancientRelicModifiers.hitBonus;
      equipTelegraphReduction += ancientRelicModifiers.bossTelegraphReduction;
    }

    const setModifiers = computeEquippedSetModifiers(player.equipment, GameData.EQUIP_TEMPLATES);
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

    if (player.buffs?.hasteRemainSec > 0) {
      atkSpeedMult *= 1.20;
      moveSpeedMult *= 1.15;
    }

    let activePoly = null;
    if (player.polymorph?.activeId && player.polymorph.remainSec > 0) {
      activePoly = GameData.POLYMORPHS.find((p) => p.id === player.polymorph.activeId) || null;
      if (activePoly) {
        atkSpeedMult *= activePoly.atkSpeedMult;
        moveSpeedMult *= activePoly.moveSpeedMult;
        atk += activePoly.bonusAtk || 0;
      }
    }

    if (player.talents && typeof player.talents === 'object' && !Array.isArray(player.talents)) {
      player.talents = sanitizePlayerTalents(player, GameData.TALENT_TREES);
    } else {
      player.talents = {};
    }
    const talentModifiers = computeTalentModifiers(player, GameData.TALENT_TREES);
    atk += talentModifiers.bonusAtk;
    def += talentModifiers.bonusDef;
    maxHp += talentModifiers.bonusHp;
    maxMp += talentModifiers.bonusMp;
    if (talentModifiers.critBonus > 0) {
      crit += talentModifiers.critBonus;
    }

    // [G3-1] 이종 직업 파티 시너지: 활성 고유 직업 수 기반 공격력 + 4직업 고유 효과(중복 편성 미중첩)
    const partySyn = state.partySynergy?.active ? state.partySynergy : EMPTY_PARTY_SYNERGY;
    if (partySyn.active) {
      atk = applyPartySynergyToAtk(atk, partySyn);
      if (partySyn.critChanceBonus > 0) {
        crit += partySyn.critChanceBonus;
      }
    }
    const partyAtkSpeedBonus = partySyn.active ? partySyn.atkSpeedBonus : 0;
    if (partyAtkSpeedBonus > 0) {
      atkSpeedMult *= 1 + partyAtkSpeedBonus;
    }
    if (talentModifiers.atkSpeedBonus > 0) {
      atkSpeedMult *= 1 + talentModifiers.atkSpeedBonus;
    }
    if (talentModifiers.moveSpeedBonus > 0) {
      moveSpeedMult *= 1 + talentModifiers.moveSpeedBonus;
    }
    const galeSk = cls.skillsById?.gale_bow || null;
    const galeActive = Boolean(galeSk && (player.buffs?.galeBowRemainSec || 0) > 0);
    const galeAtkSpeedBonus = galeActive ? Math.max(0, Number(galeSk.atkSpeedBonus) || 0.15) : 0;
    const galeHitBonus = galeActive ? Math.max(0, Number(galeSk.hitBonus) || 0.04) : 0;
    if (galeAtkSpeedBonus > 0) {
      atkSpeedMult *= 1 + galeAtkSpeedBonus;
    }

    const abyssSk = cls.skillsById?.abyss_fang || null;
    const abyssActive = Boolean(abyssSk && (player.buffs?.abyssFangRemainSec || 0) > 0);
    if (abyssActive) {
      crit += Math.max(0, Number(abyssSk.critBonus) || 0.14);
    }
    const abyssCritDamageBonus = abyssActive ? Math.max(0, Number(abyssSk.critDamageBonus) || 0.25) : 0;
    const abyssDoubleBonus = abyssActive ? Math.max(0, Number(abyssSk.doubleHitBonus) || 0.16) : 0;

    // [Phase C6] 동행체 소환 활성 중에만 오라 보정 적용 (미소환·만료 시 0)
    const companionAura = computeCompanionAuraModifiers(player, GameData.COMPANIONS_BY_ID);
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

    // [Phase C10] 1·2단 가속 도핑 + 레벨별 전술 형상 합산 속도·부가 스탯 반영 (미적용 시 변화 0)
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
    const sanctuaryAura = computeSanctuaryHolderAura(Boolean(player.isSanctuaryHolder));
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

    player.hp = player.hp > 0 ? Math.max(1, Math.min(player.hp, maxHp)) : Math.min(player.hp, maxHp);
    player.mp = Math.max(0, Math.min(player.mp, maxMp));

    const equippedWeaponInst = player.equipment?.weapon || null;
    const equippedWeaponTpl = equippedWeaponInst
      ? GameData.EQUIP_TEMPLATES[equippedWeaponInst.templateId || equippedWeaponInst.itemId] ||
        equippedWeaponInst
      : null;
    const compAtkSpeedBonus = companionAura.active ? companionAura.atkSpeedBonus : 0;
    const speedProfile = resolveAttackSpeedProfile({
      classId: cls.id,
      classBaseInterval: cls.attackInterval,
      classAttackRange: cls.attackRange,
      classAttackType: cls.attackType,
      weapon: equippedWeaponTpl,
      hasteActive: Boolean(player.buffs?.hasteRemainSec > 0),
      polymorphId: activePoly?.id || null,
      polymorphMult: activePoly?.atkSpeedMult || null,
      talentAtkSpeedBonus: talentModifiers.atkSpeedBonus,
      skillAtkSpeedBonus:
        (1 + galeAtkSpeedBonus) *
          (1 + partyAtkSpeedBonus) *
          (1 + compAtkSpeedBonus) *
          (1 + (setModifiers.atkSpeedBonus || 0)) -
        1,
      tempoSpeedMult: tempoModifiers.speedMultiplier
    });

    const gmMult = isGmCharacter(player)
      ? normalizeGmDamageMultiplier(state.gmRuntime?.damageMultiplier)
      : 1;
    if (gmMult > 1) {
      atk = Math.max(1, Math.round(atk * gmMult));
    }

    const deepTowerMods =
      state.proofTowerRun?.active &&
      state.proofTowerRun?.isDeepStage &&
      player.mapId === PROOF_TOWER_MAP_ID
        ? state.proofTowerRun.activeSeason?.modifiers || null
        : null;
    const deepCritBonus = Number(deepTowerMods?.bonusCritRate || 0);
    const deepCritDmgBonus = Number(deepTowerMods?.bonusCritDamage || 0);
    const deepLifeOnHitBonus = Math.max(0, Math.floor(Number(deepTowerMods?.bonusLifeOnHit || 0)));
    const deepMpRegenBonus = Math.max(0, Math.floor(Number(deepTowerMods?.bonusMpRegen || 0)));
    const deepMoveSpeedMult = Math.max(0.5, Number(deepTowerMods?.playerMoveSpeedMult || 1));

    state.derivedStats = {
      maxHp,
      maxMp,
      atk,
      def,
      crit: Math.min(deepCritBonus > 0 ? 0.85 : 0.78, crit + deepCritBonus),
      critDamageBonus: abyssCritDamageBonus + deepCritDmgBonus + (setModifiers.critDamageBonus || 0),
      hitRate,
      doubleHitChance,
      evasionBonus: tempoModifiers.evasionBonus + (setModifiers.evasionBonus || 0),
      mpRegenBonus:
        (Number(tempoModifiers.mpRegenBonus) || 0) +
        (Number(affixModifiers.mpRegenBonus) || 0) +
        (Number(ancientRelicModifiers.mpRegenBonus) || 0) +
        (Number(setModifiers.mpRegenBonus) || 0) +
        deepMpRegenBonus,
      undeadAffixBonus:
        (Number(affixModifiers.undeadBonus) || 0) +
        (Number(ancientRelicModifiers.undeadBonus) || 0),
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
      lifeOnHit: affixModifiers.lifeOnHit + (setModifiers.lifeOnHit || 0) + deepLifeOnHitBonus,
      croniaGainBonus: Math.min(
        0.5,
        affixModifiers.croniaGainBonus +
          collectionModifiers.croniaGainBonus +
          ancientRelicModifiers.croniaGainBonus
      ),
      affixModifiers,
      collectionModifiers,
      ancientRelicModifiers,
      setModifiers,
      unbuffedAttackInterval: speedProfile.unbuffedIntervalSec,
      attackRange: speedProfile.attackRange,
      attackInterval: speedProfile.attackInterval,
      attackFrames: speedProfile.attackFrames,
      attacksPerSec: speedProfile.attacksPerSec,
      swingPowerMult: speedProfile.swingPowerMult,
      weaponFamily: speedProfile.weaponFamily,
      attackDelivery: speedProfile.attackDelivery,
      moveSpeed: cls.moveSpeed * moveSpeedMult * deepMoveSpeedMult,
      atkSpeedMult,
      moveSpeedMult,
      weaponEnchant,
      activePoly,
      talentModifiers,
      partySynergy: partySyn,
      companionAura,
      sanctuaryAura,
      tempoModifiers
    };

    return state.derivedStats;
  }

  // ---------------------------------------------------------------------------
  // [G3-1] 이종 직업 파티 시너지 재계산 (접속·동일 채널(맵)·공유 반경 내 활성 파티원 집계)
  // ---------------------------------------------------------------------------
  const PARTY_SYNERGY_REFRESH_INTERVAL_MS = 500;

  function resolveSelfCharacterId() {
    return String(
      state.activeCharacterId ||
        state.player?.id ||
        SessionManager.getSession()?.characterId ||
        ''
    ).trim();
  }

  function computePartySynergyNow() {
    const player = state.player;
    const members = state.socialState?.partyMembers;
    if (!player || !Array.isArray(members) || members.length < 2) {
      return EMPTY_PARTY_SYNERGY;
    }
    const presenceList = state.net?.PresenceManager?.getOnlineList?.() || [];
    return resolvePartySynergy({
      self: {
        characterId: resolveSelfCharacterId(),
        classId: player.classId,
        mapId: player.mapId,
        x: player.x,
        y: player.y
      },
      partyMembers: members,
      presenceList
    });
  }

  function refreshPartySynergy({ force = false, nowMs = Date.now() } = {}) {
    if (!state.player) {
      state.partySynergy = EMPTY_PARTY_SYNERGY;
      return EMPTY_PARTY_SYNERGY;
    }
    if (!force && nowMs < (state.partySynergyNextAt || 0)) {
      return state.partySynergy || EMPTY_PARTY_SYNERGY;
    }
    state.partySynergyNextAt = nowMs + PARTY_SYNERGY_REFRESH_INTERVAL_MS;

    const prev = state.partySynergy || EMPTY_PARTY_SYNERGY;
    const next = computePartySynergyNow();
    state.partySynergy = next;
    if (next.signature !== prev.signature) {
      recalcStats();
      if (next.active) {
        actions.log?.(`🤝 [파티 시너지] ${formatPartySynergySummary(next).line}`, 'exp');
      } else if (prev.active) {
        actions.log?.('🤝 [파티 시너지] 활성 파티원 조건이 해제되어 시너지 효과가 종료되었습니다.', 'info');
      }
      state.callbacks?.onHudUpdate?.();
    }
    return next;
  }

  function getPartySynergyState() {
    return state.partySynergy || EMPTY_PARTY_SYNERGY;
  }

  function hasCastableHealSkillNow(player, actorState) {
    if (!player || !actorState) return false;
    if ((actorState.skillGcdTimer || 0) > 0) return false;
    if ((actorState.stunTimer || 0) > 0 || actorState.cannotAct === true) return false;
    const cls = GameData.CLASSES[player.classId];
    if (!cls) return false;
    const settings = player.autoSettings || {};
    const defs = getClassSkillDefs(cls);
    const mpCur = Math.max(0, Number(player.mp) || 0);
    for (const sk of defs) {
      if (!sk || !sk.id) continue;
      const isHeal =
        sk.id === 'mass_heal' || sk.id === 'single_heal' || Number(sk.healBase) > 0;
      if (!isHeal) continue;
      if (!isSkillUnlocked(sk, player.level, { unlockedSkills: player.unlockedSkills })) continue;
      if (!isSkillAutoEnabled(sk.id, 'survival', settings)) continue;
      if (getSkillCooldownRemaining(cls, sk.id) > 0) continue;
      if (mpCur >= (Number(sk.mpCost) || 0)) {
        return true;
      }
    }
    return false;
  }

  function updateAutoPotionAndReturn() {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (!player || !derivedStats || player.hp <= 0) return;
    if (!player.autoSettings || typeof player.autoSettings !== 'object') {
      player.autoSettings = normalizeAutoSettings(null);
    }
    const hpPct = (player.hp / Math.max(1, derivedStats.maxHp)) * 100;
    const curMap = GameData.MAPS[player.mapId];
    const inSafeZone = isSafeZoneMap(curMap);
    const inProofTower = Boolean(curMap?.isProofTower || player.mapId === PROOF_TOWER_MAP_ID);
    const inAbyssRift = Boolean(curMap?.isAbyssRift || player.mapId === ABYSS_RIFT_MAP_ID);
    const inVirtualRaid = inProofTower || inAbyssRift;

    if (curMap && !inSafeZone && !inVirtualRaid) {
      const crisis = evaluateAutoCrisisEscape({
        hp: player.hp,
        maxHp: derivedStats.maxHp,
        inSafeZone,
        settings: player.autoSettings,
        cooldowns: {
          leap: actorState.leapScrollCd || 0,
          potion: actorState.potionCd || 0
        },
        stock: player.consumables || {},
        hasCastableSelfHeal: hasCastableHealSkillNow(player, actorState)
      });

      if (crisis.shouldReturn && crisis.returnItemId) {
        const scrollTpl = GameData.CONSUMABLES[crisis.returnItemId];
        const scrollLabel = scrollTpl?.name || '속삭임 귀환 서';
        const used = useConsumableItem(crisis.returnItemId, true, {
          crisisReason: crisis.returnReason
        });
        if (used) {
          const reasonKor =
            crisis.returnReason === 'CRITICAL_HP'
              ? `치명적 저체력(HP ${Math.round(hpPct)}%)`
              : `회복 수단 소진 및 HP ${Math.round(hpPct)}% 이하`;
          actions.log?.(
            `🛡 [위기 자동 귀환] ${reasonKor} 감지로 [${scrollLabel}]을(를) 자동 사용해 속삭임 섬 안전 대기 상태로 전환했습니다!`,
            'warn'
          );
          return;
        }
      } else if (
        crisis.shouldLeap &&
        crisis.leapItemId &&
        (actorState.autoHunt || isPlayerInActualCombat())
      ) {
        useConsumableItem(crisis.leapItemId, true, {
          crisisReason: crisis.leapReason
        });
      }
    }

    if (hpPct <= player.autoSettings.autoPotionPct && actorState.potionCd <= 0) {
      if (inVirtualRaid && (player.consumables.conc_potion || 0) > 0) {
        useConsumableItem('conc_potion', true);
      } else if ((player.consumables.red_potion || 0) > 0) {
        useConsumableItem('red_potion', true);
      } else if ((player.consumables.conc_potion || 0) > 0) {
        useConsumableItem('conc_potion', true);
      }
    }

    updateAutoBuffs();
  }

  function isPlayerInActualCombat() {
    const player = state.player;
    const actorState = state.actorState;
    if (!player || !(player.hp > 0) || !actorState) return false;
    const curMap = GameData.MAPS[player.mapId];
    if (!curMap || curMap.isSafeZone || curMap.safe) return false;

    if (actorState.targetMonster && actorState.targetMonster.hp > 0) {
      return true;
    }
    if ((actorState.attackAnimTimer || 0) > 0 || (actorState.hitFlashTimer || 0) > 0) {
      return true;
    }

    const monsters = state.monsters || [];
    const inSafePad = Boolean(actions.isPointInSafePad?.(curMap, player.x, player.y));
    if (!inSafePad) {
      for (let i = 0; i < monsters.length; i++) {
        const m = monsters[i];
        if (
          m &&
          m.hp > 0 &&
          (m.aiState === 'chase' || m.aiState === 'attack' || m.provoked)
        ) {
          return true;
        }
      }
    }

    const projectiles = state.projectiles || [];
    if (projectiles.length > 0) {
      return true;
    }
    if ((state.activeTelegraphs || []).length > 0) {
      return true;
    }
    return false;
  }

  function resolveAutoPolymorphId(player) {
    const candidates = [
      player?.autoSettings?.autoPolymorphId,
      player?.polymorph?.lastId,
      player?.polymorph?.activeId
    ];
    for (const id of candidates) {
      if (id && GameData.POLYMORPHS.some((p) => p.id === id)) {
        return id;
      }
    }
    const list = GameData.POLYMORPHS;
    return list[list.length - 1]?.id || 'oblivion_knight';
  }

  function updateAutoBuffs() {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (!player || !derivedStats || !actorState) return;
    if (!player.autoSettings || typeof player.autoSettings !== 'object') {
      player.autoSettings = normalizeAutoSettings(null);
    }
    if (!player.buffs) player.buffs = { hasteRemainSec: 0 };
    if (!player.polymorph) player.polymorph = { activeId: null, remainSec: 0 };

    const hasteStock = Math.max(0, Math.floor(Number(player.consumables?.haste_potion || 0)));
    const polyStock = Math.max(0, Math.floor(Number(player.consumables?.poly_scroll || 0)));

    if (hasteStock >= 1 || !player.autoSettings.autoGreenPotion) {
      state.autoBuffWaitLogged.haste_potion = false;
    }
    if (polyStock >= 1 || !player.autoSettings.autoPolymorph) {
      state.autoBuffWaitLogged.poly_scroll = false;
    }

    const autoHunt = Boolean(actorState.autoHunt);
    const inCombat = autoHunt ? false : isPlayerInActualCombat();

    const hasteCheck = evaluateAutoBuffTrigger({
      toggleOn: Boolean(player.autoSettings.autoGreenPotion),
      hp: player.hp,
      remainSec: Number(player.buffs.hasteRemainSec || 0),
      stock: hasteStock,
      autoHunt,
      inCombat
    });
    if (hasteCheck.shouldConsume) {
      state.autoBuffWaitLogged.haste_potion = false;
      useConsumableItem('haste_potion', true);
    } else if (hasteCheck.waitingForStock && !state.autoBuffWaitLogged.haste_potion) {
      state.autoBuffWaitLogged.haste_potion = true;
      actions.log?.(
        '[자동 버프] 속도 향상 물약이 소진되어 재보충 시까지 대기합니다. (AUTO 유지)',
        'warn'
      );
    }

    const polyRemain = Number(player.polymorph.remainSec || 0);
    const polyCheck = evaluateAutoBuffTrigger({
      toggleOn: Boolean(player.autoSettings.autoPolymorph),
      hp: player.hp,
      remainSec: polyRemain,
      stock: polyStock,
      autoHunt,
      inCombat
    });
    if (polyCheck.shouldConsume) {
      state.autoBuffWaitLogged.poly_scroll = false;
      applyPolymorph(resolveAutoPolymorphId(player), true);
    } else if (polyCheck.waitingForStock && !state.autoBuffWaitLogged.poly_scroll) {
      state.autoBuffWaitLogged.poly_scroll = true;
      actions.log?.(
        '[자동 버프] 변신 두루마리가 소진되어 재보충 시까지 대기합니다. (AUTO 유지)',
        'warn'
      );
    }

    const curMap = GameData.MAPS[player.mapId];

    // [Phase C6] 비안전지대에서 활성 동행이 지정되어 있고 소환 시간이 만료되었으며 영혼 결속석을 보유 중일 때만 자동 재소환
    // (속삭임 섬 안전지대에서는 절대 자동 소모되지 않음)
    const isMapSafeZone = isSafeZoneMap(curMap);
    const stoneStock = Math.max(
      0,
      Math.floor(Number(player.consumables?.[SOUL_BOND_STONE_ID] || 0))
    );
    const autoSummonOn = player.autoSettings.autoSummonCompanion !== false;
    if (stoneStock >= 1 || !autoSummonOn) {
      state.autoBuffWaitLogged.soul_bond_stone = false;
    }
    const compAutoCheck = evaluateAutoCompanionSummon({
      autoSummonCompanion: autoSummonOn,
      inSafeZone: isMapSafeZone,
      hp: player.hp,
      activeCompanionId: player.activeCompanionId,
      unlockedCompanions: player.unlockedCompanions,
      summonRemainSec: getPlayerSummonRemainingSec(player),
      soulBondStoneStock: stoneStock,
      companionsById: GameData.COMPANIONS_BY_ID
    });
    if (compAutoCheck.shouldSummon) {
      state.autoBuffWaitLogged.soul_bond_stone = false;
      summonActiveCompanion({ isAuto: true });
    } else if (
      compAutoCheck.waitingForStock &&
      (autoHunt || inCombat) &&
      !state.autoBuffWaitLogged.soul_bond_stone
    ) {
      state.autoBuffWaitLogged.soul_bond_stone = true;
      actions.log?.(
        '[자동 동행] 영혼 결속석이 소진되어 재보충 시까지 단독 교전을 지속합니다. (AUTO 유지)',
        'info'
      );
    }

    // [Phase C10] 1·2단 가속 소모품 도핑 및 전술 형상 자동 재변신 (기본값 false, 사냥터 AUTO/전투 중에만 발동)
    if (autoHunt || inCombat) {
      const tempoAuto = evaluateAutoTempoBuffs({
        settings: player.autoSettings,
        classId: player.classId,
        level: player.level,
        hp: player.hp,
        inSafeZone: isMapSafeZone,
        buffs: player.buffs,
        stock: player.consumables || {}
      });

      if (tempoAuto.stage1.shouldConsume) {
        state.autoBuffWaitLogged.swift_elixir = false;
        useConsumableItem(HASTE_STAGE1_ITEM_ID, true);
      } else if (tempoAuto.stage1.waitingForStock && !state.autoBuffWaitLogged.swift_elixir) {
        state.autoBuffWaitLogged.swift_elixir = true;
        actions.log?.(
          '[자동 가속] 1단 가속 [신속의 비약]이 소진되어 재보충 시까지 대기합니다. (AUTO 유지)',
          'info'
        );
      } else if (!tempoAuto.stage1.waitingForStock) {
        state.autoBuffWaitLogged.swift_elixir = false;
      }

      if (tempoAuto.stage2.shouldConsume && tempoAuto.stage2.itemId) {
        state.autoBuffWaitLogged.haste_stage2 = false;
        useConsumableItem(tempoAuto.stage2.itemId, true);
      } else if (tempoAuto.stage2.waitingForStock && !state.autoBuffWaitLogged.haste_stage2) {
        state.autoBuffWaitLogged.haste_stage2 = true;
        const s2Tpl = tempoAuto.stage2.itemId ? GameData.CONSUMABLES[tempoAuto.stage2.itemId] : null;
        actions.log?.(
          `[자동 가속] 2단 가속 [${s2Tpl?.name || '전용 영약'}]이 소진되어 재보충 시까지 대기합니다. (AUTO 유지)`,
          'info'
        );
      } else if (!tempoAuto.stage2.waitingForStock) {
        state.autoBuffWaitLogged.haste_stage2 = false;
      }

      if (tempoAuto.tacticalForm.shouldConsume) {
        state.autoBuffWaitLogged.form_imprint_scroll = false;
        useConsumableItem(tempoAuto.tacticalForm.itemId || FORM_IMPRINT_SCROLL_ID, true, {
          preferredFormId: player.autoSettings?.preferredFormId
        });
      } else if (
        tempoAuto.tacticalForm.waitingForStock &&
        !state.autoBuffWaitLogged.form_imprint_scroll
      ) {
        state.autoBuffWaitLogged.form_imprint_scroll = true;
        actions.log?.(
          '[자동 전술 형상] [형상 각인 서]가 소진되어 재보충 시까지 본래 외형으로 교전을 지속합니다. (AUTO 유지)',
          'info'
        );
      } else if (!tempoAuto.tacticalForm.waitingForStock) {
        state.autoBuffWaitLogged.form_imprint_scroll = false;
      }
    }
  }

  // 시전·공격 거부 피드백: 상태·네트워크 변경 없이 로그 1줄만 출력하며, 동일 사유는 0.6초(월드 시간) 내 중복 억제
  const CAST_FEEDBACK_DEDUPE_SEC = 0.6;
  function emitCastFeedback(code, text, level = 'info') {
    if (!state.castFeedbackAt) state.castFeedbackAt = {};
    const now = Number(state.worldTime) || 0;
    const feedbackKey = `${code}:${text}`;
    const prev = state.castFeedbackAt[feedbackKey];
    if (prev !== undefined && now - prev < CAST_FEEDBACK_DEDUPE_SEC && now >= prev) return false;
    state.castFeedbackAt[feedbackKey] = now;
    actions.log?.(text, level);
    return true;
  }

  function ensureSkillCooldownMap(actorState) {
    if (!actorState.skillCooldowns || typeof actorState.skillCooldowns !== 'object') {
      actorState.skillCooldowns = {};
    }
    return actorState.skillCooldowns;
  }

  function getSkillCooldownRemaining(cls, skillId) {
    const actorState = state.actorState;
    if (!actorState || !skillId) return 0;
    if (skillId === cls?.primarySkill?.id) {
      return Math.max(0, Number(actorState.primarySkillCd) || 0);
    }
    if (skillId === cls?.secondarySkill?.id) {
      return Math.max(0, Number(actorState.secondarySkillCd) || 0);
    }
    const map = ensureSkillCooldownMap(actorState);
    return Math.max(0, Number(map[skillId]) || 0);
  }

  function getActiveProofTowerDeepModifiers() {
    const run = state.proofTowerRun;
    if (!run || !run.active || !run.isDeepStage) return null;
    if (state.player?.mapId !== PROOF_TOWER_MAP_ID) return null;
    return run.activeSeason?.modifiers || null;
  }

  function setSkillCooldownRemaining(cls, skillId, sec) {
    const actorState = state.actorState;
    if (!actorState || !skillId) return;
    const rawSec = Math.max(0, Number(sec) || 0);
    const deepMods = rawSec > 0 ? getActiveProofTowerDeepModifiers() : null;
    const cdMult = deepMods ? Math.max(0.4, Number(deepMods.skillCooldownMult || 1)) : 1;
    const clean = Math.round(rawSec * cdMult * 1000) / 1000;
    const map = ensureSkillCooldownMap(actorState);
    map[skillId] = clean;
    if (skillId === cls?.primarySkill?.id) {
      actorState.primarySkillCd = clean;
    } else if (skillId === cls?.secondarySkill?.id) {
      actorState.secondarySkillCd = clean;
    }
  }

  function countInjuredSameMapAllies(radiusTiles = 7.0) {
    const player = state.player;
    if (!player) return 0;
    const candidates = collectSameMapHealCandidates();
    if (!candidates.length) return 0;
    const selfId = String(state.activeCharacterId || player.id || player.nickname || 'self').trim();
    const myMap = actions.normalizeMapId ? actions.normalizeMapId(player.mapId) : player.mapId;
    const seen = new Set([selfId]);
    let count = 0;
    for (const c of candidates) {
      if (!c || typeof c !== 'object' || c === player) continue;
      if (c.isMonster || c.isHostile || c.aiState !== undefined || c.tpl?.dropTable) continue;
      const cid = String(c.id ?? c.character_id ?? c.characterId ?? c.uid ?? '').trim();
      if (!cid || seen.has(cid)) continue;
      const cMap = actions.normalizeMapId
        ? actions.normalizeMapId(c.mapId ?? c.map ?? myMap)
        : (c.mapId ?? c.map ?? myMap);
      if (cMap !== myMap) continue;
      const hpCur = Number(c.hp);
      const hpMax = Number(c.maxHp);
      if (!Number.isFinite(hpCur) || !Number.isFinite(hpMax) || hpCur <= 0 || hpMax <= 0) continue;
      const dist = Math.hypot(Number(c.x) - player.x, Number(c.y) - player.y);
      if (!Number.isFinite(dist) || dist > radiusTiles) continue;
      seen.add(cid);
      if (hpCur / hpMax <= 0.8) count += 1;
    }
    return count;
  }

  function tryAutoCastSkills() {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (!player || !derivedStats || !actorState) return;
    if ((actorState.skillGcdTimer || 0) > 0) return;
    if ((actorState.stunTimer || 0) > 0 || actorState.cannotAct === true) return;
    const cls = GameData.CLASSES[player.classId];
    if (!cls) return;
    if (!autoCastGate.shouldRun(Number(state.worldTime) || 0)) return;

    const sec = cls.secondarySkill || null;
    const skillDefs = getClassSkillDefs(cls);
    const skillCds = {};
    for (const sk of skillDefs) {
      if (sk?.id) skillCds[sk.id] = getSkillCooldownRemaining(cls, sk.id);
    }

    const engagedCount = (state.monsters || []).reduce(
      (n, m) =>
        n + (isEngagedMonster(m) && Math.hypot(m.x - player.x, m.y - player.y) <= 8 ? 1 : 0),
      0
    );
    const stanceActive =
      sec?.id === 'counter_stance'
        ? (player.buffs?.counterStanceRemainSec || 0) > 0
        : sec?.id === 'shadow_evasion'
          ? (player.buffs?.shadowEvasionRemainSec || 0) > 0
          : false;
    const injuredAllyCount = cls.id === 'wizard' ? countInjuredSameMapAllies(7.0) : 0;
    const rawTargetMob =
      actorState.targetMonster && actorState.targetMonster.hp > 0 ? actorState.targetMonster : null;
    const baseAtkRange = Number(derivedStats.attackRange || cls.attackRange || 1.55);
    const targetDist = rawTargetMob
      ? Math.hypot(rawTargetMob.x - player.x, rawTargetMob.y - player.y)
      : Infinity;
    const targetMob = targetDist <= baseAtkRange ? rawTargetMob : null;

    const plan = decideAutoActions({
      autoHunt: Boolean(actorState.autoHunt),
      classId: player.classId,
      hp: player.hp,
      maxHp: derivedStats.maxHp,
      mp: player.mp,
      maxMp: derivedStats.maxMp,
      level: player.level,
      inSafeZone: Boolean(GameData.MAPS[player.mapId]?.isSafeZone),
      settings: player.autoSettings || {},
      cooldowns: {
        gcd: actorState.skillGcdTimer,
        primary: actorState.primarySkillCd,
        secondary: actorState.secondarySkillCd,
        potion: actorState.potionCd,
        skills: skillCds
      },
      buffs: {
        secondaryActive: stanceActive,
        holyWaterRemainSec: 0,
        counterStanceRemainSec: player.buffs?.counterStanceRemainSec || 0,
        shadowEvasionRemainSec: player.buffs?.shadowEvasionRemainSec || 0,
        galeBowRemainSec: player.buffs?.galeBowRemainSec || 0,
        manaShieldRemainSec: player.buffs?.manaShieldRemainSec || 0,
        ironwallRoarRemainSec: player.buffs?.ironwallRoarRemainSec || 0,
        abyssFangRemainSec: player.buffs?.abyssFangRemainSec || 0,
        companionRemainSec: getPlayerSummonRemainingSec(player),
        hasteStage1RemainSec: player.buffs?.hasteStage1RemainSec || 0,
        hasteStage2RemainSec: player.buffs?.hasteStage2RemainSec || 0,
        tacticalFormRemainSec: player.buffs?.tacticalFormRemainSec || 0
      },
      stock: player.consumables || {},
      primary: cls.primarySkill || null,
      secondary: sec,
      skills: skillDefs,
      engagedCount,
      injuredAllyCount,
      targetBindRemainSec: targetMob?.bindTimer || 0,
      targetTags: targetMob?.tpl?.tags || targetMob?.tags || null,
      isBossTarget: Boolean(
        rawTargetMob?.tpl?.isBoss ||
          rawTargetMob?.isBoss ||
          rawTargetMob?.isAbyssRiftBoss ||
          rawTargetMob?.isWorldBoss ||
          rawTargetMob?.isSanctuaryRaider ||
          rawTargetMob?.isProofTowerBoss
      ),
      hasTarget: Boolean(targetMob),
      enforceUnlockLevel: true,
      unlockedSkills: player.unlockedSkills || [],
      activeCompanionId: player.activeCompanionId || null,
      unlockedCompanions: player.unlockedCompanions || [],
      companionSummonRemainingSec: getPlayerSummonRemainingSec(player)
    });

    // 소모품(물약·버프)은 updateAutoPotionAndReturn / updateAutoBuffs 경로가 단독 처리 (중복 소모 금지)
    if (plan.halted || !plan.skill) return;
    if (plan.skill.id === cls.primarySkill?.id) {
      usePrimarySkill({ enforceUnlockLevel: true });
    } else if (plan.skill.id === sec?.id) {
      useSecondarySkill({ enforceUnlockLevel: true });
    } else {
      useClassSkill(plan.skill.id, { enforceUnlockLevel: true });
    }
  }

  function computeIsoHitScreenVector(fromX, fromY, toX, toY, fallbackSign = 1) {
    const dwx = Number(toX) - Number(fromX);
    const dwy = Number(toY) - Number(fromY);
    const sdx = (dwx - dwy) * 42;
    const sdy = (dwx + dwy) * 21;
    const sLen = Math.hypot(sdx, sdy);
    if (sLen > 1e-3) {
      return { dirX: sdx / sLen, dirY: sdy / sLen };
    }
    return { dirX: Number(fallbackSign) < 0 ? -1 : 1, dirY: 0 };
  }

  function recordEntityVisualHit(
    targetEntity,
    fromX,
    fromY,
    toX,
    toY,
    { isCrit = false, isStun = false, fallbackSign = 1 } = {}
  ) {
    if (!targetEntity || typeof targetEntity !== 'object') return;
    const vec = computeIsoHitScreenVector(fromX, fromY, toX, toY, fallbackSign);
    targetEntity.hitFlashTimer = HIT_REACTION_CONTRACT.hitFlashMs / 1000;
    targetEntity.lastHitAtMs = Math.max(0, (Number(state.worldTime) || 0) * 1000);
    targetEntity.lastHitCrit = Boolean(isCrit);
    targetEntity.lastHitStun = Boolean(isStun);
    targetEntity.hitScreenDirX = vec.dirX;
    targetEntity.hitScreenDirY = vec.dirY;
  }

  function performNormalAttack(mob) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    const cls = GameData.CLASSES[player.classId];
    const swingPowerMult = Number(derivedStats.swingPowerMult) || 1.0;
    const delivery = derivedStats.attackDelivery || cls.attackType;

    // 평타 주기 우회(공속 초과 DPS) 가드: 사망·대상 무효·공격 주기 미경과·시전 선딜레이 중에는 어떠한 상태 변경도 없이 거부
    if (!(player.hp > 0)) return { ok: false, code: 'CASTER_DEAD' };
    if (!mob || !(mob.hp > 0)) return { ok: false, code: 'NO_TARGET' };
    if ((actorState.attackCooldown || 0) > 0) return { ok: false, code: 'ATTACK_COOLDOWN' };
    if ((actorState.castLockTimer || 0) > 0) return { ok: false, code: 'CAST_LOCKED' };

    actorState.attackCooldown = derivedStats.attackInterval;
    const tempoSpeedMult = Math.max(1.0, Number(derivedStats.tempoModifiers?.speedMultiplier) || 1.0);
    const baseSwingCapSec = Math.min(
      0.32,
      Number(derivedStats.unbuffedAttackInterval || derivedStats.attackInterval) * 0.75
    );
    const motionTiming = resolveAttackMotionTiming({
      classId: player.classId,
      baseDurationSec: baseSwingCapSec,
      speedMultiplier: tempoSpeedMult
    });
    const attackAnimDurSec = Math.min(
      motionTiming.totalDurationMs / 1000,
      derivedStats.attackInterval * 0.75
    );
    actorState.lastActionSkillId = null;
    actorState.lastAttackAnimDurSec = attackAnimDurSec;
    const nextPose = triggerMotionAction(actorState, MOTION_STATES.ATTACK, {
      durationSec: attackAnimDurSec
    });
    actions.facePoint?.(mob.x, mob.y);
    actions.flushPriorityNetState?.('attack', { anim: nextPose });

    if (delivery === 'bow') {
      SoundEngine.playBowShoot();
      actions.emitSignatureVfx?.({
        classId: player.classId,
        skillId: '',
        fromWx: player.x,
        fromWy: player.y,
        wx: mob.x,
        wy: mob.y,
        facing: actorState.facing
      });
      actions.spawnProjectile?.({
        fromPlayer: true,
        kind: 'arrow',
        x: player.x,
        y: player.y,
        target: mob,
        speed: 13.5,
        damageMult: swingPowerMult,
        color: '#fde047'
      });
      return { ok: true, code: 'OK', attackVariant: 'basic', replacedBySkill: null, mpSpent: 0 };
    }

    if (delivery === 'magic') {
      // [P-Skill-1] 법사 기본 공격 단일화 + 마력 탄환(mana_bolt) 평타 주기 치환 및 보존 MP 이하 시 MP 0 일반 단일 평타 폴백
      const rep = resolveManaBoltBasicReplacement({
        cls,
        level: player.level,
        mp: player.mp,
        maxMp: derivedStats.maxMp,
        settings: player.autoSettings,
        enforceUnlockLevel: true
      });
      SoundEngine.playMagicBolt();

      if (rep.replaceWithManaBolt) {
        player.mp = Math.max(0, player.mp - rep.mpCost);
        const manaBoltSk = findClassSkill(cls, 'mana_bolt');
        const skillBonus =
          (Number(derivedStats.talentModifiers?.skillDamageBonus) || 0) +
          (Number(derivedStats.setModifiers?.skillDamageBonus) || 0);
        const boltMult = rep.damageMult * (1 + skillBonus) * swingPowerMult;
        actions.emitSignatureVfx?.({
          classId: player.classId,
          skillId: 'mana_bolt',
          fromWx: player.x,
          fromWy: player.y,
          wx: mob.x,
          wy: mob.y,
          facing: actorState.facing
        });
        actions.spawnProjectile?.({
          fromPlayer: true,
          kind: 'mana_bolt',
          skillId: 'mana_bolt',
          x: player.x,
          y: player.y,
          target: mob,
          speed: 13.2,
          damageMult: boltMult,
          color: '#38bdf8',
          isSkill: true,
          skillVsTags: manaBoltSk?.vsTags || null
        });
        return {
          ok: true,
          code: 'OK',
          attackVariant: 'mana_bolt',
          replacedBySkill: rep.skillId,
          mpSpent: rep.mpCost,
          fallbackToBasic: false
        };
      }

      actions.emitSignatureVfx?.({
        classId: player.classId,
        skillId: '',
        fromWx: player.x,
        fromWy: player.y,
        wx: mob.x,
        wy: mob.y,
        facing: actorState.facing
      });
      actions.spawnProjectile?.({
        fromPlayer: true,
        kind: 'magic_bolt',
        x: player.x,
        y: player.y,
        target: mob,
        speed: 12.2,
        damageMult: swingPowerMult,
        color: '#60a5fa'
      });
      return {
        ok: true,
        code: 'OK',
        attackVariant: 'basic',
        replacedBySkill: null,
        mpSpent: 0,
        fallbackToBasic: Boolean(rep.fallbackToBasic),
        fallbackReason: rep.reason
      };
    }

    const activeBasicSkillId =
      player.classId === 'dark' && (Number(player.buffs?.abyssFangRemainSec) || 0) > 0
        ? 'abyss_fang'
        : '';
    resolvePlayerHitOnMonster(mob, swingPowerMult, { skillId: activeBasicSkillId });
    return { ok: true, code: 'OK', attackVariant: 'basic', replacedBySkill: null, mpSpent: 0 };
  }

  function resolveEquippedWeaponVsTags() {
    const weaponInst = state.player?.equipment?.weapon;
    const tpl = weaponInst
      ? GameData.EQUIP_TEMPLATES[weaponInst.templateId || weaponInst.itemId] || weaponInst
      : null;
    const baseVs = tpl?.vsTags || weaponInst?.vsTags || null;
    const undeadAffix =
      Number(state.derivedStats?.undeadAffixBonus) ||
      Number(state.derivedStats?.affixModifiers?.undeadBonus) ||
      Number(aggregateEquippedAffixModifiers(state.player?.equipment).undeadBonus) ||
      0;
    if (!baseVs && !(undeadAffix > 0)) return null;
    const merged = baseVs ? { ...baseVs } : {};
    if (undeadAffix > 0) {
      merged.undead = Number(((Number(merged.undead) || 0) + undeadAffix).toFixed(4));
    }
    return merged;
  }

  function isHolyWaterBuffActive() {
    return false;
  }

  function isBossMonsterEntity(mob) {
    return Boolean(
      mob &&
        (mob.tpl?.isBoss ||
          mob.isBoss ||
          mob.isProofTowerBoss ||
          mob.isAbyssRiftBoss ||
          mob.isWorldBossMob ||
          mob.isSiegeBossMob ||
          mob.isSiegeMob)
    );
  }

  function resolvePlayerHitOnMonster(mob, damageMult = 1.0, opts = {}) {
    const derivedStats = state.derivedStats;
    if (!mob || mob.hp <= 0 || !derivedStats) return;

    if (!opts.guaranteedHit && Math.random() > derivedStats.hitRate) {
      actions.addFloatingText?.(mob.x, mob.y, 'MISS', 'miss');
      return;
    }

    const isCrit = opts.guaranteedCrit || Math.random() < derivedStats.crit;
    const isDouble = !opts.isSkill && derivedStats.doubleHitChance > 0 && Math.random() < derivedStats.doubleHitChance;

    const variance = 0.90 + Math.random() * 0.20;
    // [G3-1] 마법사 파티 시너지: 광역(AoE) 피해 +10% (동일 직업 중복 편성 미중첩)
    const aoeSynergyMult = opts.isAoe
      ? Math.max(1, Number(derivedStats.partySynergy?.aoeDamageMult) || 1)
      : 1;
    let effDamageMult = aoeSynergyMult > 1 ? damageMult * aoeSynergyMult : damageMult;
    const deepMods = getActiveProofTowerDeepModifiers();
    if (deepMods) {
      effDamageMult *= Number(deepMods.playerDamageMult || 1);
      if (opts.isSkill) {
        effDamageMult *= Number(deepMods.playerSkillDamageMult || 1);
      }
      if (mob.isProofTowerBoss || mob.tpl?.isBoss) {
        effDamageMult *= Number(deepMods.vsBossDamageMult || 1);
      }
      if (
        Number(deepMods.executeLowHpMult || 1) > 1 &&
        Number(deepMods.executeThresholdPct || 0) > 0 &&
        Number(mob.maxHp) > 0 &&
        mob.hp / mob.maxHp <= Number(deepMods.executeThresholdPct)
      ) {
        effDamageMult *= Number(deepMods.executeLowHpMult);
      }
    }
    const curMapForAffinity = state.player ? GameData.MAPS[state.player.mapId] : null;
    const dmgRes = calcCombatDamageWithAffinity({
      atk: derivedStats.atk,
      targetDef: mob.def ?? mob.tpl.def ?? 0,
      damageMult: effDamageMult,
      variance,
      isCrit,
      critDamageBonus: Number(derivedStats.critDamageBonus) || 0,
      isDouble,
      targetTags: mob.tpl?.tags || mob.tags || null,
      weaponVsTags: resolveEquippedWeaponVsTags(),
      skillVsTags: opts.skillVsTags || null,
      holyWaterActive: isHolyWaterBuffActive(),
      worldPhase: state.worldClock?.phaseId || 'day',
      inSafeZone: Boolean(curMapForAffinity?.isSafeZone)
    });
    const isBossTarget = isBossMonsterEntity(mob);
    const bossDamageBonus = isBossTarget
      ? Math.max(0, Math.min(0.5, Number(derivedStats.bossDamageBonus) || 0))
      : 0;
    const ownerHitDmg =
      bossDamageBonus > 0
        ? Math.max(1, Math.round(dmgRes.damage * (1 + bossDamageBonus)))
        : dmgRes.damage;
    const isWeaknessHit = dmgRes.isWeaknessHit;

    // [Phase C14] 흡혈의(vampiric) 장비 감정 옵션: 주 공격 적중 시 HP 즉시 흡수 회복
    if (
      !opts.isSplash &&
      Number(derivedStats.lifeOnHit) > 0 &&
      state.player &&
      state.player.hp > 0 &&
      state.player.hp < derivedStats.maxHp
    ) {
      const healGain = Math.min(
        derivedStats.maxHp - state.player.hp,
        Math.max(1, Math.floor(Number(derivedStats.lifeOnHit)))
      );
      if (healGain > 0) {
        state.player.hp += healGain;
      }
    }

    // [Phase C6] 동행체 보조 타격: 별도 네트워크 패킷 0건 원칙 — 주인 유효 타격 및 mob_hit_batch 누적 피해량에 즉시 합산
    const assistRes = !opts.isSplash
      ? evaluateCompanionAssistStrike({
          player: state.player,
          companionsById: GameData.COMPANIONS_BY_ID,
          ownerAtk: derivedStats.atk,
          ownerLevel: state.player?.level || 1,
          targetDef: mob.def ?? mob.tpl.def ?? 0,
          assistCooldownSec: Number(state.actorState?.companionAssistCd || 0)
        })
      : { triggered: false, damage: 0 };
    const assistDmg = assistRes.triggered
      ? bossDamageBonus > 0
        ? Math.max(1, Math.round(assistRes.damage * (1 + bossDamageBonus)))
        : assistRes.damage
      : 0;
    if (assistRes.triggered && state.actorState) {
      state.actorState.companionAssistCd = assistRes.nextCooldownSec;
      state.actorState.companionAttackAnimTimer = 0.28;
    }

    const finalDmg = ownerHitDmg + assistDmg;
    const sharedMode = resolveCurrentSharedCombatMode();
    const selfId = String(state.activeCharacterId || state.player?.id || '').trim();
    const predictedKill = mob.hp <= finalDmg;

    if (selfId) {
      // [G3-1] 탱커 기여도 정규화용 교전 기록(딜·근접 타격·스턴 도발 어그로)
      const stunHit = Boolean(opts.stunDuration && opts.stunDuration > 0);
      recordMonsterEngagement(mob, selfId, {
        dealt: finalDmg,
        aggro: stunHit ? finalDmg * 0.85 + 85 : 0,
        meleeHit: (Number(derivedStats.attackRange) || 0) <= 2.5 && !opts.isSplash
      });
    }
    recordSanctuaryWarContributionEvent({
      monsterDamage: mob.tpl?.isBoss ? 0 : finalDmg,
      bossDamage: mob.tpl?.isBoss ? finalDmg : 0,
      aggroPoints: opts.stunDuration && opts.stunDuration > 0 ? finalDmg * 0.85 + 85 : 0
    });

    if (sharedMode.isFollower) {
      // 비호스트: 로컬에서 즉시 타격 피드백과 예측 체력 감소를 보여주되 사망 판정과 보상은 호스트 권위에 위임
      mob.hp = Math.max(1, mob.hp - finalDmg);
    } else {
      mob.hp = Math.max(0, mob.hp - finalDmg);
      if (sharedMode.isHost && selfId) {
        recordMonsterThreat(mob, {
          attackerId: selfId,
          damage: finalDmg,
          isStun: Boolean(opts.stunDuration && opts.stunDuration > 0),
          nowMs: Date.now()
        });
      }
    }
    const willStun = Boolean(opts.stunDuration && mob.hp > 0);
    recordEntityVisualHit(
      mob,
      state.player?.x ?? mob.x,
      state.player?.y ?? mob.y,
      mob.x,
      mob.y,
      {
        isCrit: Boolean(isCrit || isDouble),
        isStun: willStun,
        fallbackSign: state.actorState?.facing || 1
      }
    );
    mob.provoked = true;

    if (!opts.skipAutoSignatureVfx) {
      actions.emitSignatureVfx?.({
        classId: state.player?.classId || 'knight',
        skillId: opts.skillId || '',
        fromWx: state.player?.x ?? mob.x,
        fromWy: state.player?.y ?? mob.y,
        wx: mob.x,
        wy: mob.y,
        isCrit: Boolean(isCrit || isDouble),
        stunDurationSec: opts.stunDuration || 0,
        facing: state.actorState?.facing || 1
      });
    }

    if (!opts.silentSlash) {
      SoundEngine.playSwordSlash(isCrit || isDouble, state.player?.classId);
    }

    if (isCrit || isDouble || willStun || opts.isUltimate) {
      actions.triggerMicroShake?.({
        isCrit: Boolean(isCrit || isDouble),
        isStun: willStun,
        isUltimate: Boolean(opts.isUltimate)
      });
    }
    if (isCrit || isDouble || opts.heavyShake) {
      if (!opts.isSplash) {
        actions.triggerShake?.(opts.heavyShake ? 9 : 4.5, opts.heavyShake ? 0.24 : 0.13);
      }
    } else if (!opts.isSplash) {
      actions.triggerShake?.(1.8, 0.07);
    }

    if (!opts.suppressBurst) {
      const burstColor = isWeaknessHit
        ? isCrit || isDouble
          ? VALTRA_PALETTE_BY_KEY.gold_legend
          : VALTRA_PALETTE_BY_KEY.arcane_azure
        : isDouble
          ? VALTRA_PALETTE_BY_KEY.blood_scarlet
          : isCrit
            ? VALTRA_PALETTE_BY_KEY.gold_legend
            : VALTRA_PALETTE_BY_KEY.holy_ivory;
      actions.spawnBurstParticles?.(
        mob.x,
        mob.y,
        burstColor,
        isCrit || isDouble ? 13 : isWeaknessHit ? 10 : 6
      );
    }

    const willBind = Boolean(opts.bindDuration && mob.hp > 0);
    const statusTag = willStun ? 'STUN!' : willBind ? 'BIND!' : '';
    const activeSkillId = String(opts.skillId || '');
    const isDualStaggerHit =
      (activeSkillId === 'shadow_strike' || activeSkillId === 'abyss_fang' || isDouble) &&
      ownerHitDmg >= 2;
    const isTriplePierceHit = activeSkillId === 'spirit_pierce_arrow' && ownerHitDmg >= 3;

    if (isTriplePierceHit || isDualStaggerHit) {
      const splitDamages = isTriplePierceHit
        ? (() => {
            const h1 = Math.max(1, Math.floor(ownerHitDmg * 0.32));
            const h2 = Math.max(1, Math.floor(ownerHitDmg * 0.33));
            return [h1, h2, Math.max(1, ownerHitDmg - h1 - h2)];
          })()
        : (() => {
            const h1 = Math.max(1, Math.floor(ownerHitDmg * 0.48));
            return [h1, Math.max(1, ownerHitDmg - h1)];
          })();
      const layout = computeMultiHitFloaterLayout({
        skillId: isTriplePierceHit ? 'spirit_pierce_arrow' : 'shadow_strike',
        hitCount: splitDamages.length,
        yStepPx: 13,
        xStepPx: 11
      });
      for (let sIdx = 0; sIdx < layout.length; sIdx += 1) {
        const step = layout[sIdx];
        const isLastStep = sIdx === layout.length - 1;
        const suffix = isLastStep && statusTag ? ` ${statusTag}` : '';
        const prefix = isWeaknessHit ? '✦ ' : '';
        const hitStyle =
          isLastStep && statusTag === 'STUN!'
            ? 'stun'
            : isLastStep && statusTag === 'BIND!'
              ? 'bind'
              : isWeaknessHit
                ? 'weakness'
                : isCrit || isDouble
                  ? 'crit'
                  : 'damage';
        actions.addFloatingText?.(
          mob.x,
          mob.y,
          `${prefix}-${splitDamages[sIdx]}${suffix}`,
          hitStyle,
          0,
          {
            source: 'self',
            isSkill: Boolean(opts.isSkill),
            isCrit: Boolean(isCrit || isDouble),
            isWeaknessHit,
            preserveRawText: true,
            headerLabel: isCrit || isDouble ? 'CRITICAL' : '',
            delayMs: step.delayMs,
            stepIndex: step.stepIndex,
            staggerX: step.offsetX,
            staggerY: step.offsetY
          }
        );
      }
    } else {
      let stepLayout = null;
      if (Number.isInteger(opts.multiHitStepIndex) && Number(opts.multiHitTotal) > 1) {
        const layout = computeMultiHitFloaterLayout({
          skillId: activeSkillId || 'triple_arrow',
          hitCount: Number(opts.multiHitTotal),
          yStepPx: 13,
          xStepPx: 11
        });
        stepLayout = layout[Math.min(layout.length - 1, Math.max(0, opts.multiHitStepIndex))] || null;
      }
      const suffix = statusTag ? ` ${statusTag}` : '';
      const prefix = isWeaknessHit ? '✦ ' : '';
      const floaterStyle =
        statusTag === 'STUN!'
          ? 'stun'
          : statusTag === 'BIND!'
            ? 'bind'
            : isWeaknessHit
              ? 'weakness'
              : isCrit || isDouble
                ? 'crit'
                : 'damage';
      actions.addFloatingText?.(
        mob.x,
        mob.y,
        `${prefix}-${ownerHitDmg}${suffix}`,
        floaterStyle,
        stepLayout ? 0 : null,
        {
          source: 'self',
          isSkill: Boolean(opts.isSkill),
          isCrit: Boolean(isCrit || isDouble),
          isWeaknessHit,
          isStatus: Boolean(statusTag),
          preserveRawText: true,
          headerLabel: isCrit || isDouble ? 'CRITICAL' : '',
          stepIndex: stepLayout ? stepLayout.stepIndex : undefined,
          staggerX: stepLayout ? stepLayout.offsetX : undefined,
          staggerY: stepLayout ? stepLayout.offsetY : undefined
        }
      );
    }

    if (assistDmg > 0 && !isCombatQuotaDormant()) {
      const elemColors =
        assistRes.element === 'fire'
          ? { primary: VALTRA_PALETTE_BY_KEY.flame_amber, core: VALTRA_PALETTE_BY_KEY.blood_scarlet }
          : assistRes.element === 'wind'
            ? { primary: VALTRA_PALETTE_BY_KEY.venom_emerald, core: VALTRA_PALETTE_BY_KEY.holy_ivory }
            : assistRes.element === 'dark'
              ? { primary: VALTRA_PALETTE_BY_KEY.arcane_violet, core: VALTRA_PALETTE_BY_KEY.arcane_azure }
              : { primary: VALTRA_PALETTE_BY_KEY.steel_gleam, core: VALTRA_PALETTE_BY_KEY.stone_ash };
      const px = Number(state.player?.x ?? mob.x);
      const py = Number(state.player?.y ?? mob.y);
      state.groundEffects?.push({
        type: 'companion_assist_fx',
        fromX: px - 0.55,
        fromY: py - 0.45,
        x: mob.x,
        y: mob.y,
        element: assistRes.element,
        attackStyle: assistRes.attackStyle,
        primaryColor: elemColors.primary,
        coreColor: elemColors.core,
        life: 0.24,
        maxLife: 0.24
      });
      actions.spawnBurstParticles?.(mob.x, mob.y, elemColors.primary, 5);
      actions.addFloatingText?.(mob.x + 0.16, mob.y - 0.24, `+${assistDmg}`, 'weakness', null, {
        source: 'self',
        isCompanionAssist: true
      });
    }

    let appliedStunSec = 0;
    if (opts.stunDuration && mob.hp > 0) {
      appliedStunSec = Number(opts.stunDuration) || 0;
      mob.stunTimer = Math.max(mob.stunTimer, appliedStunSec);
      actions.addFloatingText?.(mob.x, mob.y - 0.3, 'STUN!', 'stun', null, {
        source: 'self',
        isStatus: true,
        preserveRawText: true
      });
    }

    let appliedBindSec = 0;
    let appliedSlowRatio = 0;
    if (opts.bindDuration && mob.hp > 0) {
      const bindDebuff = resolveBindArrowDebuff({
        bindDuration: opts.bindDuration,
        slowRatio: opts.slowRatio,
        isBoss: Boolean(mob.tpl?.isBoss)
      });
      appliedBindSec = bindDebuff.durationSec;
      appliedSlowRatio = bindDebuff.slowRatio;
      mob.bindTimer = Math.max(mob.bindTimer || 0, bindDebuff.durationSec);
      mob.bindSlowRatio = Math.max(mob.bindSlowRatio || 0, bindDebuff.slowRatio);
      actions.addFloatingText?.(mob.x, mob.y - 0.3, 'BIND!', 'bind', null, {
        source: 'self',
        isStatus: true,
        preserveRawText: true
      });
    }

    if (sharedMode.isFollower) {
      mobHitBatcher.enqueue(
        {
          map: state.player.mapId,
          slotId: mob.slotId,
          monsterId: mob.monsterId || mob.tpl?.id,
          attackerId: selfId,
          dmg: finalDmg,
          skill: Boolean(opts.isSkill),
          crit: Boolean(isCrit || isDouble),
          counter: false,
          stunSec: appliedStunSec,
          bindSec: appliedBindSec,
          slowRatio: appliedSlowRatio,
          flushImmediate: predictedKill
        },
        Date.now()
      );
      return finalDmg;
    }

    if (mob.hp <= 0) {
      handleMonsterDeath(mob, { killerActorId: selfId || null });
    }
    return finalDmg;
  }

  function resolveMiniFireballImpact(p, impactX, impactY) {
    const victims = selectWizardSplashTargets(p.target, state.monsters || [], {
      centerX: impactX,
      centerY: impactY,
      halfExtent: p.splashHalfTiles ?? WIZARD_BASIC_SPLASH_HALF_TILES,
      maxTargets: p.maxTargets ?? WIZARD_BASIC_MAX_TARGETS
    });

    const primaryMult = Number(p.damageMult ?? WIZARD_BASIC_PRIMARY_MULT);
    const splashMult = Number(p.splashMult ?? WIZARD_BASIC_SPLASH_MULT);
    for (let i = 0; i < victims.length; i++) {
      const m = victims[i];
      if (!m || m.hp <= 0) continue;
      const isPrimary = m === p.target;
      resolvePlayerHitOnMonster(m, isPrimary ? primaryMult : splashMult, {
        guaranteedHit: p.guaranteedHit,
        silentSlash: true,
        isSplash: !isPrimary,
        isAoe: !isPrimary,
        suppressBurst: true
      });
    }

    state.groundEffects?.push({
      type: 'mini_fireball_burst',
      x: impactX,
      y: impactY,
      radius: p.splashHalfTiles ?? WIZARD_BASIC_SPLASH_HALF_TILES,
      life: 0.24,
      maxLife: 0.24
    });
    if (!actions.isPowerSaveActive?.()) {
      actions.spawnBurstParticles?.(impactX, impactY, '#fb923c', 6);
    }
  }

  function usePrimarySkill(extraOpts = null) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (!player || !derivedStats) return { ok: false, code: CAST_REJECT_CODES.CASTER_DEAD };
    const cls = GameData.CLASSES[player.classId];
    const sk = cls?.primarySkill;
    if (!sk) return { ok: false, code: CAST_REJECT_CODES.NO_SKILL };

    const inSafeZone = Boolean(GameData.MAPS[player.mapId]?.isSafeZone);
    const monsters = state.monsters || [];
    let target = actorState.targetMonster;
    // 대상 자동 선택은 지역 변수로만 수행하고, 시전이 확정된 경우에만 actorState에 반영(실패 시 상태 변경 0건)
    let pickedNearest = false;
    if (!target || !monsters.includes(target) || target.hp <= 0) {
      let nearest = null;
      let minD = (derivedStats.attackRange || cls.attackRange) + 3.0;
      monsters.forEach((m) => {
        if (!m || m.hp <= 0) return;
        const d = Math.hypot(m.x - player.x, m.y - player.y);
        if (d < minD) {
          minD = d;
          nearest = m;
        }
      });
      if (nearest) {
        target = nearest;
        pickedNearest = true;
      }
    }

    const validTarget = target && monsters.includes(target) && target.hp > 0 ? target : null;
    const castCheck = evaluateSkillCast({
      skill: sk,
      cls,
      player,
      derivedStats,
      actorState,
      cooldownRemaining: actorState.primarySkillCd,
      target: validTarget,
      inSafeZone,
      enforceUnlockLevel: Boolean(extraOpts?.enforceUnlockLevel)
    });

    if (!castCheck.allowed) {
      const c = castCheck.code;
      if (c === CAST_REJECT_CODES.SKILL_LOCKED) {
        if (castCheck.unlockType === 'tome' && !castCheck.tomeLearned) {
          emitCastFeedback(
            c,
            `[${sk.name}] 스킬은 Lv.${castCheck.requiredLevel} 및 [비전 각인서] 습득 후 사용할 수 있습니다.`,
            'warn'
          );
        } else {
          emitCastFeedback(c, `[${sk.name}] 스킬은 Lv.${castCheck.requiredLevel} 달성 시 해금됩니다.`, 'warn');
        }
      } else if (c === CAST_REJECT_CODES.SAFE_ZONE_BLOCKED) {
        emitCastFeedback(c, '안전지대에서는 공격 스킬을 사용할 수 없습니다.');
      } else if (c === CAST_REJECT_CODES.CASTER_STUNNED) {
        emitCastFeedback(c, '행동 불능 상태에서는 스킬을 시전할 수 없습니다.', 'warn');
      } else if (c === CAST_REJECT_CODES.GCD_ACTIVE) {
        emitCastFeedback(c, '직전 시전 동작이 끝나지 않았습니다.');
      } else if (c === CAST_REJECT_CODES.COOLDOWN_ACTIVE) {
        emitCastFeedback(
          c,
          `[${sk.name}] 재사용 대기시간이 ${actorState.primarySkillCd.toFixed(1)}초 남았습니다.`
        );
      } else if (c === CAST_REJECT_CODES.INSUFFICIENT_MP) {
        emitCastFeedback(c, `MP가 부족하여 [${sk.name}] 스킬을 사용할 수 없습니다.`, 'warn');
      } else if (c === CAST_REJECT_CODES.INSUFFICIENT_HP) {
        emitCastFeedback(
          c,
          `HP가 최소 생존 임계치(${castCheck.minSurviveHp}) 미만이라 [${sk.name}] 스킬을 사용할 수 없습니다.`,
          'warn'
        );
      } else if (c === CAST_REJECT_CODES.NO_TARGET) {
        emitCastFeedback(c, '주변에 공격할 대상 몬스터가 없습니다.');
      } else if (c === CAST_REJECT_CODES.OUT_OF_RANGE) {
        emitCastFeedback(c, '대상이 사거리 밖에 있어 접근합니다.');
      }
      return { ok: false, ...castCheck };
    }

    const spec = castCheck.spec;
    const tempoSpeedMult = Math.max(1.0, Number(derivedStats.tempoModifiers?.speedMultiplier) || 1.0);
    const skillMotionTiming = resolveAttackMotionTiming({
      classId: player.classId,
      skillId: sk.id,
      baseDurationSec: spec.animDurationSec,
      speedMultiplier: tempoSpeedMult
    });
    const effSkillAnimSec = Number((skillMotionTiming.totalDurationMs / 1000).toFixed(4));
    const effCancelLockSec =
      tempoSpeedMult > 1.0
        ? Number((spec.cancelLockSec / tempoSpeedMult).toFixed(4))
        : spec.cancelLockSec;
    if (pickedNearest) actorState.targetMonster = validTarget;
    player.mp -= spec.mpCost;
    setSkillCooldownRemaining(cls, sk.id, spec.cooldownSec);
    actorState.lastActionSkillId = sk.id;
    if (spec.motionFamily === MOTION_STATES.CAST) {
      actorState.lastCastAnimDurSec = effSkillAnimSec;
      // 마법 시전 동작 중에는 평타 주기도 함께 점유되어 시전+평타 동시 타격(초과 DPS)을 차단
      actorState.attackCooldown = Math.max(actorState.attackCooldown || 0, effSkillAnimSec);
    } else {
      actorState.lastAttackAnimDurSec = effSkillAnimSec;
    }
    const nextPose = triggerMotionAction(actorState, spec.motionFamily, {
      durationSec: effSkillAnimSec,
      lockSec: effCancelLockSec,
      gcdSec: spec.gcdSec,
      interruptCast: spec.motionFamily === MOTION_STATES.ATTACK
    });
    actions.facePoint?.(validTarget.x, validTarget.y);
    actions.flushPriorityNetState?.(
      spec.motionFamily === MOTION_STATES.CAST ? 'cast' : 'skill',
      { anim: nextPose }
    );
    if (state.activeCharacterId) {
      emitRealtimeFx({
        id: state.activeCharacterId,
        type: 'burst',
        map: player.mapId,
        x: Number(validTarget.x.toFixed(2)),
        y: Number(validTarget.y.toFixed(2)),
        color: spec.motionFamily === MOTION_STATES.CAST ? '#fb923c' : '#fde047'
      });
    }

    const skillBonus =
      (Number(derivedStats.talentModifiers?.skillDamageBonus) || 0) +
      (Number(derivedStats.setModifiers?.skillDamageBonus) || 0);
    const skillMult = skillBonus > 0 ? sk.damageMult * (1 + skillBonus) : sk.damageMult;
    target = validTarget;

    if (sk.id === 'shock_stun') {
      SoundEngine.playStunSlam();
      const cleaveRadius = Math.max(1.5, Number(sk.aoeRadius) || 2.1);
      const cleaveMaxExtra = Math.max(0, (Number(sk.aoeMaxTargets) || 3) - 1);
      const cleaveMult =
        skillMult *
        ((Number(sk.aoeSplashMult) || 0.65) +
          (Number(derivedStats.setModifiers?.shockStunSplashBonus) || 0));
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'shock_stun',
        x: target.x,
        y: target.y,
        radius: cleaveRadius,
        life: 0.48,
        maxLife: 0.48
      });
      resolvePlayerHitOnMonster(target, skillMult, {
        isSkill: true,
        skillId: 'shock_stun',
        skillVsTags: sk.vsTags || null,
        guaranteedHit: true,
        stunDuration: sk.stunDuration,
        heavyShake: true,
        silentSlash: true
      });
      let cleaveHits = 0;
      if (player.level >= 30 && cleaveMaxExtra > 0 && Array.isArray(state.monsters)) {
        const nearby = state.monsters
          .filter(
            (m) =>
              m &&
              m !== target &&
              !m.dead &&
              m.hp > 0 &&
              Math.hypot(m.x - target.x, m.y - target.y) <= cleaveRadius
          )
          .sort(
            (a, b) =>
              Math.hypot(a.x - target.x, a.y - target.y) -
              Math.hypot(b.x - target.x, b.y - target.y)
          )
          .slice(0, cleaveMaxExtra);
        for (const extraMob of nearby) {
          resolvePlayerHitOnMonster(extraMob, cleaveMult, {
            isSkill: true,
            skillId: 'shock_stun',
            skillVsTags: sk.vsTags || null,
            guaranteedHit: true,
            stunDuration: 0,
            heavyShake: false,
            silentSlash: true
          });
          cleaveHits += 1;
        }
      }
      const cleaveSuffix = cleaveHits > 0 ? ` (주변 ${cleaveHits}체 충격파 파급!)` : '';
      actions.log?.(
        `[충격 스턴] ${target.tpl.name}을(를) 강타하여 2초간 기절시켰습니다!${cleaveSuffix}`,
        'combat'
      );
    } else if (sk.id === 'triple_arrow') {
      const castEpoch = state.combatActionEpoch || 0;
      const castMapId = player.mapId;
      const staggerOffsets = resolveMultiHitStaggerOffsets('triple_arrow');
      SoundEngine.playTripleArrow ? SoundEngine.playTripleArrow() : SoundEngine.playBowShoot();
      actions.emitSignatureVfx?.({
        classId: player.classId,
        skillId: 'triple_arrow',
        fromWx: player.x,
        fromWy: player.y,
        wx: target.x,
        wy: target.y,
        facing: actorState.facing
      });
      for (let i = 0; i < staggerOffsets.length; i++) {
        const tid = setTimeout(() => {
          state.pendingSkillTimers?.delete(tid);
          if (
            castEpoch !== state.combatActionEpoch ||
            !state.player ||
            !state.running ||
            !(state.player.hp > 0) ||
            state.player.mapId !== castMapId
          ) {
            return;
          }
          if (i > 0 && !SoundEngine.playTripleArrow) {
            SoundEngine.playBowShoot();
          }
          actions.spawnProjectile?.({
            fromPlayer: true,
            kind: 'triple_arrow',
            skillId: 'triple_arrow',
            multiHitStepIndex: i,
            multiHitTotal: staggerOffsets.length,
            x: state.player.x,
            y: state.player.y,
            target,
            speed: 16.5,
            damageMult: skillMult,
            color: '#4ade80',
            guaranteedHit: true,
            isSkill: true,
            skillVsTags: sk.vsTags || null
          });
        }, staggerOffsets[i]);
        state.pendingSkillTimers?.add(tid);
      }
      actions.log?.(`[삼연사] ${target.tpl.name}에게 바람의 화살 3연사를 퍼붓습니다!`, 'combat');
    } else if (sk.id === 'meteor_strike') {
      const tx = target.x;
      const ty = target.y;
      const castEpoch = state.combatActionEpoch || 0;
      const castMapId = player.mapId;
      actions.emitSignatureVfx?.({
        classId: player.classId,
        skillId: 'meteor_strike',
        fromWx: player.x,
        fromWy: player.y,
        wx: tx,
        wy: ty,
        facing: actorState.facing
      });
      state.groundEffects?.push({
        type: 'meteor_fall',
        x: tx,
        y: ty,
        radius: sk.aoeRadius,
        life: 0.35,
        maxLife: 0.35
      });
      const tid = setTimeout(() => {
        state.pendingSkillTimers?.delete(tid);
        if (
          castEpoch !== state.combatActionEpoch ||
          !state.player ||
          !state.running ||
          !(state.player.hp > 0) ||
          state.player.mapId !== castMapId
        ) {
          return;
        }
        SoundEngine.playMagicExplosion();
        actions.triggerShake?.(11, 0.36);
        actions.triggerMicroShake?.({ isUltimate: true });
        actions.triggerScreenFlash?.('rgba(251, 146, 60, 1)', 0.24);
        state.groundEffects?.push({
          type: 'skill_vfx',
          skillId: 'meteor_strike',
          x: tx,
          y: ty,
          radius: sk.aoeRadius,
          life: 0.64,
          maxLife: 0.64,
          color: '#f97316'
        });
        actions.spawnBurstParticles?.(tx, ty, '#f97316', 32);

        const victims = (state.monsters || []).filter(
          (m) => m.hp > 0 && Math.hypot(m.x - tx, m.y - ty) <= sk.aoeRadius
        );
        victims.forEach((m) => {
          resolvePlayerHitOnMonster(m, skillMult, {
            isSkill: true,
            skillId: 'meteor_strike',
            isUltimate: true,
            skipAutoSignatureVfx: true,
            skillVsTags: sk.vsTags || null,
            guaranteedHit: true,
            isAoe: true,
            silentSlash: true
          });
        });
      }, Math.max(0, Math.round(spec.castLeadSec * 1000)));
      state.pendingSkillTimers?.add(tid);
      actions.log?.('[유성 낙하] 하늘에서 거대한 화염 유성을 소환합니다!', 'combat');
    } else if (sk.id === 'shadow_strike') {
      const startX = player.x;
      const startY = player.y;
      actions.spawnBurstParticles?.(player.x, player.y, '#a855f7', 14);
      const ang = Math.atan2(player.y - target.y, player.x - target.x);
      const landX = target.x + Math.cos(ang) * 0.85;
      const landY = target.y + Math.sin(ang) * 0.85;
      const map = GameData.MAPS[player.mapId];
      if (!actions.isBlockedByProp?.(map, landX, landY, PLAYER_COLLISION_RADIUS)) {
        player.x = landX;
        player.y = landY;
        actions.ensurePlayerUnstuck?.(map);
      }
      SoundEngine.playClassAttack?.('dark', true);
      actions.emitSignatureVfx?.({
        classId: player.classId,
        skillId: 'shadow_strike',
        fromWx: startX,
        fromWy: startY,
        wx: target.x,
        wy: target.y,
        isCrit: true,
        facing: actorState.facing
      });
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'shadow_strike',
        fromX: startX,
        fromY: startY,
        x: target.x,
        y: target.y,
        radius: 1.4,
        life: 0.44,
        maxLife: 0.44
      });
      resolvePlayerHitOnMonster(target, skillMult, {
        isSkill: true,
        skillId: 'shadow_strike',
        skipAutoSignatureVfx: true,
        silentSlash: true,
        skillVsTags: sk.vsTags || null,
        guaranteedHit: true,
        guaranteedCrit: true,
        heavyShake: true
      });
      actions.log?.(`[그림자 강타] 그림자를 갈라 ${target.tpl.name}에게 치명타 일격을 꽂았습니다!`, 'combat');
    }
    return { ok: true, code: CAST_REJECT_CODES.OK, spec, pose: nextPose };
  }

  function collectSameMapHealCandidates(extraCandidates = null) {
    const out = [];
    if (Array.isArray(extraCandidates)) {
      out.push(...extraCandidates);
    }
    if (Array.isArray(state.allyPeers)) {
      out.push(...state.allyPeers);
    }
    const remoteOnMap = actions.getSameMapRemotePeers?.(state.player?.mapId);
    if (Array.isArray(remoteOnMap)) {
      out.push(...remoteOnMap);
    }
    const presenceList = state.net?.PresenceManager?.getOnlineList?.();
    if (Array.isArray(presenceList)) {
      out.push(...presenceList);
    }
    return out;
  }

  function useSecondarySkill(extraOpts = null) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (!player || !derivedStats) return { ok: false, code: CAST_REJECT_CODES.CASTER_DEAD };
    const cls = GameData.CLASSES[player.classId];
    const sk = cls?.secondarySkill;
    if (!sk) return { ok: false, code: CAST_REJECT_CODES.NO_SKILL };

    const castCheck = evaluateSkillCast({
      skill: sk,
      cls,
      player,
      derivedStats,
      actorState,
      cooldownRemaining: actorState.secondarySkillCd,
      inSafeZone: Boolean(GameData.MAPS[player.mapId]?.isSafeZone),
      enforceUnlockLevel: Boolean(extraOpts?.enforceUnlockLevel)
    });

    if (!castCheck.allowed) {
      const c = castCheck.code;
      if (c === CAST_REJECT_CODES.SKILL_LOCKED) {
        emitCastFeedback(c, `[${sk.name}] 스킬은 Lv.${castCheck.requiredLevel} 달성 시 해금됩니다.`, 'warn');
      } else if (c === CAST_REJECT_CODES.CASTER_STUNNED) {
        emitCastFeedback(c, '행동 불능 상태에서는 주문을 시전할 수 없습니다.', 'warn');
      } else if (c === CAST_REJECT_CODES.GCD_ACTIVE) {
        emitCastFeedback(c, '직전 시전 동작이 끝나지 않았습니다.');
      } else if (c === CAST_REJECT_CODES.COOLDOWN_ACTIVE) {
        emitCastFeedback(
          c,
          `[${sk.name}] 대기시간이 ${actorState.secondarySkillCd.toFixed(1)}초 남았습니다.`
        );
      } else if (c === CAST_REJECT_CODES.INSUFFICIENT_MP) {
        emitCastFeedback(c, `MP가 부족하여 [${sk.name}]을(를) 시전할 수 없습니다.`, 'warn');
      } else if (c === CAST_REJECT_CODES.INSUFFICIENT_HP) {
        emitCastFeedback(
          c,
          `HP가 최소 생존 임계치(${castCheck.minSurviveHp}) 미만이라 [${sk.name}]을(를) 시전할 수 없습니다.`,
          'warn'
        );
      }
      return { ok: false, ...castCheck };
    }

    const spec = castCheck.spec;
    if (!player.buffs || typeof player.buffs !== 'object') {
      player.buffs = {
        hasteRemainSec: 0,
        counterStanceRemainSec: 0,
        shadowEvasionRemainSec: 0
      };
    }

    player.mp = Math.max(0, player.mp - spec.mpCost);
    setSkillCooldownRemaining(cls, sk.id, spec.cooldownSec);
    actorState.lastActionSkillId = sk.id;
    actorState.lastCastAnimDurSec = spec.animDurationSec;
    actorState.attackCooldown = Math.max(actorState.attackCooldown || 0, spec.animDurationSec);
    const nextPose = triggerMotionAction(actorState, spec.motionFamily, {
      durationSec: spec.animDurationSec,
      lockSec: spec.cancelLockSec,
      gcdSec: spec.gcdSec
    });
    actions.flushPriorityNetState?.(
      spec.motionFamily === MOTION_STATES.CAST ? 'cast' : 'skill',
      { anim: nextPose }
    );
    actions.emitSignatureVfx?.({
      classId: player.classId,
      skillId: sk.id,
      fromWx: player.x,
      fromWy: player.y,
      wx: player.x,
      wy: player.y,
      facing: actorState.facing
    });

    if (sk.id === 'counter_stance') {
      const dur = Math.max(1, Number(sk.duration) || 8);
      player.buffs.counterStanceRemainSec = dur;
      SoundEngine.playStunSlam?.();
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'counter_stance',
        x: player.x,
        y: player.y,
        radius: 1.45,
        life: 0.46,
        maxLife: 0.46
      });
      actions.spawnBurstParticles?.(player.x, player.y, '#fbbf24', 14);
      actions.addFloatingText?.(player.x, player.y, '반격 태세!', 'crit');
      actions.log?.(
        `[${sk.name}] ${dur}초간 받는 근접 피해 ${Math.round((Number(sk.meleeDamageReduction) || 0.25) * 100)}% 감소 및 근접 반격 태세에 돌입합니다.`,
        'combat'
      );
      return {
        ok: true,
        code: CAST_REJECT_CODES.OK,
        spec,
        pose: nextPose,
        buffDurationSec: dur
      };
    }

    if (sk.id === 'soul_convert') {
      const conv = resolveSoulConvertEffect({
        currentHp: player.hp,
        maxHp: derivedStats.maxHp,
        currentMp: player.mp,
        maxMp: derivedStats.maxMp,
        level: player.level,
        hpCost: sk.hpCost,
        minSurviveHp: sk.minSurviveHp,
        mpRecoverBase: sk.mpRecoverBase,
        mpRecoverPerLv: sk.mpRecoverPerLv
      });
      player.hp = conv.hpAfter;
      player.mp = conv.mpAfter;
      SoundEngine.playHeal?.();
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'soul_convert',
        x: player.x,
        y: player.y,
        radius: 1.35,
        life: 0.54,
        maxLife: 0.54
      });
      actions.spawnBurstParticles?.(player.x, player.y, '#38bdf8', 16);
      actions.addFloatingText?.(
        player.x,
        player.y,
        `-${conv.hpSpent}HP / +${conv.mpGained}MP`,
        'heal'
      );
      actions.log?.(
        `[${sk.name}] 생명력 ${conv.hpSpent}을(를) 소모하여 마나를 ${conv.mpGained} 회복했습니다.`,
        'exp'
      );
      return {
        ok: true,
        code: CAST_REJECT_CODES.OK,
        spec,
        pose: nextPose,
        hpSpent: conv.hpSpent,
        mpGained: conv.mpGained
      };
    }

    if (sk.id === 'shadow_evasion') {
      const dur = Math.max(1, Number(sk.duration) || 7);
      player.buffs.shadowEvasionRemainSec = dur;
      SoundEngine.playTeleport?.();
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'shadow_evasion',
        x: player.x,
        y: player.y,
        radius: 1.45,
        life: 0.48,
        maxLife: 0.48
      });
      actions.spawnBurstParticles?.(player.x, player.y, '#c084fc', 14);
      actions.addFloatingText?.(player.x, player.y, '그림자 회피!', 'crit');
      actions.log?.(
        `[${sk.name}] ${dur}초간 근·원거리 회피율이 ${Math.round((Number(sk.meleeEvasionBonus) || 0.28) * 100)}% 상승합니다.`,
        'combat'
      );
      return {
        ok: true,
        code: CAST_REJECT_CODES.OK,
        spec,
        pose: nextPose,
        buffDurationSec: dur
      };
    }

    if (sk.id === 'mass_heal') {
      const casterId = String(
        state.activeCharacterId || player.id || player.nickname || 'self'
      );
      const candidates = collectSameMapHealCandidates(extraOpts?.candidates);
      const massRes = resolveMassHealTargets({
        caster: {
          id: casterId,
          nickname: player.nickname,
          mapId: player.mapId,
          x: player.x,
          y: player.y,
          hp: player.hp,
          maxHp: derivedStats.maxHp,
          level: player.level
        },
        candidates,
        level: player.level,
        healBase: sk.healBase,
        healPerLv: sk.healPerLv,
        radiusTiles: sk.aoeRadius ?? 7.0,
        maxAoiRadiusTiles: AOI_RADIUS_TILES,
        mutateTargets: Boolean(extraOpts?.mutateCandidates ?? true),
        nowMs: Date.now()
      });

      player.hp = Math.min(derivedStats.maxHp, player.hp + massRes.healAmount);
      if (massRes.allyIds.length > 0) {
        actions.applyLocalHealToRemotePeers?.(massRes.allyIds, massRes.healAmount);
      }

      // 20인 채널 패킷 급증 방어: 대상별 개별 송신 없이 맵 전투 채널로 단일 광역 치유 이벤트 1회만 브로드캐스트
      let broadcastSent = false;
      if (state.activeCharacterId) {
        const rt = state.net?.RealtimeClient;
        if (typeof rt?.sendCombat === 'function') {
          broadcastSent = Boolean(rt.sendCombat(massRes.broadcastPayload));
        } else if (typeof rt?.sendState === 'function') {
          broadcastSent = Boolean(rt.sendState(massRes.broadcastPayload));
        }
      }

      SoundEngine.playHeal?.();
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'mass_heal',
        x: player.x,
        y: player.y,
        radius: Math.min(3.4, massRes.radiusTiles * 0.55),
        life: 0.62,
        maxLife: 0.62,
        color: '#4ade80'
      });
      actions.spawnBurstParticles?.(player.x, player.y, '#4ade80', 18);
      actions.addFloatingText?.(player.x, player.y, `+${massRes.healAmount}`, 'heal');
      const allyNote =
        massRes.allyCount > 0 ? ` (주변 아군 ${massRes.allyCount}명 동시 치유)` : '';
      actions.log?.(
        `[${sk.name}] 생명력을 ${massRes.healAmount} 회복했습니다.${allyNote}`,
        'exp'
      );
      return {
        ok: true,
        code: CAST_REJECT_CODES.OK,
        spec,
        pose: nextPose,
        healAmt: massRes.healAmount,
        allyCount: massRes.allyCount,
        targetIds: massRes.targetIds,
        broadcastPayload: massRes.broadcastPayload,
        broadcastSent
      };
    }

    const healAmt = Math.round((Number(sk.healBase) || 0) + player.level * (Number(sk.healPerLv) || 0));
    player.hp = Math.min(derivedStats.maxHp, player.hp + healAmt);
    SoundEngine.playHeal?.();
    actions.spawnBurstParticles?.(player.x, player.y, '#4ade80', 18);
    actions.addFloatingText?.(player.x, player.y, `+${healAmt}`, 'heal');
    actions.log?.(`[${sk.name}] 생명력을 ${healAmt} 회복했습니다.`, 'exp');
    return { ok: true, code: CAST_REJECT_CODES.OK, spec, pose: nextPose, healAmt };
  }

  function persistLocalSkillBook(player, cls) {
    if (!player || !cls) return false;
    const unlockedSkills = sanitizeUnlockedSkills(player.unlockedSkills);
    const quickslots = Array.isArray(player.skillQuickslots)
      ? sanitizeSkillQuickslots(player.skillQuickslots, {
          cls,
          level: null,
          unlockedSkills,
          fallbackToDefault: true
        })
      : getDefaultSkillQuickslots(cls, { level: player.level, unlockedSkills });
    player.skillQuickslots = quickslots;
    return saveStoredSkillBook(
      player,
      {
        classId: cls.id,
        quickslots,
        skillAuto: player.autoSettings?.skillAuto || {},
        basicReplaceEnabled: Boolean(player.autoSettings?.basicReplaceEnabled)
      },
      { cls, level: null, unlockedSkills }
    );
  }

  function setUiModalState(open, modalType = null) {
    state.uiModalOpen = Boolean(open);
    state.activeModalType = open && modalType ? String(modalType) : null;
    return { uiModalOpen: state.uiModalOpen, activeModalType: state.activeModalType };
  }

  function setBasicReplaceEnabled(enabled) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER' };
    const cls = GameData.CLASSES[player.classId];
    if (!player.autoSettings || typeof player.autoSettings !== 'object') {
      player.autoSettings = normalizeAutoSettings(null);
    }
    const nextFlag = Boolean(enabled);
    player.autoSettings.basicReplaceEnabled = nextFlag;
    saveStoredAutoSettings(player.autoSettings);
    if (cls) persistLocalSkillBook(player, cls);
    state.callbacks?.onHudUpdate?.();
    return { ok: true, basicReplaceEnabled: nextFlag };
  }

  function setSkillAutoEnabled(skillId, enabled) {
    const player = state.player;
    const cleanId = String(skillId || '').trim();
    if (!player || !cleanId) return { ok: false, code: 'INVALID_INPUT' };
    const cls = GameData.CLASSES[player.classId];
    const sk = findClassSkill(cls, cleanId);
    if (!sk) return { ok: false, code: CAST_REJECT_CODES.NO_SKILL };
    if (!player.autoSettings || typeof player.autoSettings !== 'object') {
      player.autoSettings = normalizeAutoSettings(null);
    }
    if (!player.autoSettings.skillAuto || typeof player.autoSettings.skillAuto !== 'object') {
      player.autoSettings.skillAuto = {};
    }
    const nextFlag = Boolean(enabled);
    player.autoSettings.skillAuto[cleanId] = nextFlag;
    saveStoredAutoSettings(player.autoSettings);
    persistLocalSkillBook(player, cls);
    state.callbacks?.onHudUpdate?.();
    return { ok: true, skillId: cleanId, autoEnabled: nextFlag };
  }

  function assignSkillQuickslot(slotIndex, skillId) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER' };
    const cls = GameData.CLASSES[player.classId];
    if (!cls) return { ok: false, code: 'NO_CLASS' };
    const unlockedSkills = player.unlockedSkills || [];
    const current = Array.isArray(player.skillQuickslots)
      ? player.skillQuickslots
      : getDefaultSkillQuickslots(cls, { level: player.level, unlockedSkills });
    const res = reduceSkillQuickslots(
      current,
      { type: 'ASSIGN', slotIndex, skillId },
      { cls, level: player.level, unlockedSkills }
    );
    if (!res.ok) return res;
    player.skillQuickslots = [...res.slots];
    persistLocalSkillBook(player, cls);
    state.callbacks?.onHudUpdate?.();
    return res;
  }

  function clearSkillQuickslot(slotIndex) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER' };
    const cls = GameData.CLASSES[player.classId];
    if (!cls) return { ok: false, code: 'NO_CLASS' };
    const unlockedSkills = player.unlockedSkills || [];
    const current = Array.isArray(player.skillQuickslots)
      ? player.skillQuickslots
      : getDefaultSkillQuickslots(cls, { level: player.level, unlockedSkills });
    const res = reduceSkillQuickslots(
      current,
      { type: 'CLEAR', slotIndex },
      { cls, level: player.level, unlockedSkills }
    );
    if (!res.ok) return res;
    player.skillQuickslots = [...res.slots];
    persistLocalSkillBook(player, cls);
    state.callbacks?.onHudUpdate?.();
    return res;
  }

  function resetSkillQuickslots() {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER' };
    const cls = GameData.CLASSES[player.classId];
    if (!cls) return { ok: false, code: 'NO_CLASS' };
    const unlockedSkills = player.unlockedSkills || [];
    const res = reduceSkillQuickslots(
      player.skillQuickslots,
      { type: 'RESET_DEFAULT' },
      { cls, level: player.level, unlockedSkills }
    );
    player.skillQuickslots = [...res.slots];
    persistLocalSkillBook(player, cls);
    state.callbacks?.onHudUpdate?.();
    return res;
  }

  function getSkillTreeState() {
    const player = state.player;
    if (!player) return null;
    const cls = GameData.CLASSES[player.classId];
    if (!cls) return null;
    const defs = getClassSkillDefs(cls);
    const settings = player.autoSettings || {};
    const unlockedSkills = sanitizeUnlockedSkills(player.unlockedSkills);
    const quickslots = Array.isArray(player.skillQuickslots)
      ? sanitizeSkillQuickslots(player.skillQuickslots, {
          cls,
          level: null,
          unlockedSkills,
          fallbackToDefault: true
        })
      : getDefaultSkillQuickslots(cls, { level: player.level, unlockedSkills });
    return {
      classId: cls.id,
      level: player.level,
      unlockedSkills,
      quickslots,
      basicReplaceEnabled: Boolean(settings.basicReplaceEnabled),
      skills: defs.map((sk) => {
        const unlock = evaluateSkillUnlock(sk, player.level, { unlockedSkills });
        const perAuto =
          typeof settings.skillAuto?.[sk.id] === 'boolean' ? settings.skillAuto[sk.id] : true;
        const tomeItem =
          unlock.requiredTomeId && GameData.SKILL_TOMES
            ? GameData.SKILL_TOMES[unlock.requiredTomeId] || null
            : null;
        return {
          ...sk,
          unlocked: unlock.unlocked,
          requiredLevel: unlock.requiredLevel,
          deficitLevels: unlock.deficitLevels,
          unlockType: unlock.unlockType || (sk.unlockType === 'tome' ? 'tome' : 'level'),
          requiredTomeId: unlock.requiredTomeId || sk.requiredTomeId || null,
          requiredTomeName: tomeItem?.name || null,
          tomeLearned: unlock.tomeLearned ?? true,
          lockReason: unlock.lockReason || (unlock.unlocked ? null : 'LOCKED_LEVEL'),
          ownedTomeCount:
            unlock.requiredTomeId && player.consumables
              ? Math.max(0, Math.floor(Number(player.consumables[unlock.requiredTomeId]) || 0))
              : 0,
          cooldownRemaining: getSkillCooldownRemaining(cls, sk.id),
          autoEnabled: sk.isBasicReplace ? Boolean(settings.basicReplaceEnabled) : perAuto,
          basicReplaceEnabled: sk.isBasicReplace ? Boolean(settings.basicReplaceEnabled) : undefined
        };
      })
    };
  }

  function useClassSkill(skillId, extraOpts = null) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (!player || !derivedStats || !actorState) {
      return { ok: false, code: CAST_REJECT_CODES.CASTER_DEAD };
    }
    const cls = GameData.CLASSES[player.classId];
    const sk = findClassSkill(cls, skillId);
    if (!sk) return { ok: false, code: CAST_REJECT_CODES.NO_SKILL };

    const enforceUnlockLevel = extraOpts?.enforceUnlockLevel !== false;

    // 평타 대체형(마력 탄환): 별도 추가 타격(이중 타격·공속 우회) 금지 — 토글 전환 또는 기본 공격 주기에 위임
    if (sk.isBasicReplace) {
      if (enforceUnlockLevel) {
        const unlockCheck = evaluateSkillUnlock(sk, player.level);
        if (!unlockCheck.unlocked) {
          emitCastFeedback(
            CAST_REJECT_CODES.SKILL_LOCKED,
            `[${sk.name}] 스킬은 Lv.${unlockCheck.requiredLevel} 달성 시 해금됩니다.`,
            'warn'
          );
          return {
            ok: false,
            code: CAST_REJECT_CODES.SKILL_LOCKED,
            requiredLevel: unlockCheck.requiredLevel,
            currentLevel: unlockCheck.currentLevel
          };
        }
      }
      if (extraOpts?.toggle === true) {
        const toggled = setBasicReplaceEnabled(!Boolean(player.autoSettings?.basicReplaceEnabled));
        actions.log?.(
          `[${sk.name}] 평타 대체가 ${toggled.basicReplaceEnabled ? 'ON' : 'OFF'} 상태로 전환되었습니다.`,
          'info'
        );
        return { ok: true, code: CAST_REJECT_CODES.OK, toggledBasicReplace: toggled.basicReplaceEnabled };
      }
      return {
        ok: false,
        code: CAST_REJECT_CODES.BASIC_REPLACE_PASSIVE,
        basicReplaceEnabled: Boolean(player.autoSettings?.basicReplaceEnabled)
      };
    }

    if (sk.id === cls?.primarySkill?.id) {
      return usePrimarySkill({ ...(extraOpts || {}), enforceUnlockLevel });
    }
    if (sk.id === cls?.secondarySkill?.id) {
      return useSecondarySkill({ ...(extraOpts || {}), enforceUnlockLevel });
    }

    const inSafeZone = Boolean(GameData.MAPS[player.mapId]?.isSafeZone);
    const monsters = state.monsters || [];
    let target = actorState.targetMonster;
    let pickedNearest = false;
    const preliminarySpec = evaluateSkillCast({
      skill: sk,
      cls,
      player,
      derivedStats,
      actorState: { skillGcdTimer: 0, stunTimer: 0 },
      cooldownRemaining: 0,
      target: { hp: 1, x: player.x, y: player.y },
      inSafeZone: false,
      enforceUnlockLevel: false
    }).spec;

    if (preliminarySpec?.targetType === 'enemy') {
      if (!target || !monsters.includes(target) || target.hp <= 0) {
        let nearest = null;
        let minD = (derivedStats.attackRange || cls.attackRange) + 3.0;
        monsters.forEach((m) => {
          if (!m || m.hp <= 0) return;
          const d = Math.hypot(m.x - player.x, m.y - player.y);
          if (d < minD) {
            minD = d;
            nearest = m;
          }
        });
        if (nearest) {
          target = nearest;
          pickedNearest = true;
        }
      }
    }

    const validTarget = target && monsters.includes(target) && target.hp > 0 ? target : null;
    const cdRem = getSkillCooldownRemaining(cls, sk.id);
    const castCheck = evaluateSkillCast({
      skill: sk,
      cls,
      player,
      derivedStats,
      actorState,
      cooldownRemaining: cdRem,
      target: validTarget,
      inSafeZone,
      enforceUnlockLevel
    });

    if (!castCheck.allowed) {
      const c = castCheck.code;
      if (c === CAST_REJECT_CODES.SKILL_LOCKED) {
        if (castCheck.unlockType === 'tome' && !castCheck.tomeLearned) {
          emitCastFeedback(
            c,
            `[${sk.name}] 스킬은 Lv.${castCheck.requiredLevel} 및 [비전 각인서] 습득 후 사용할 수 있습니다.`,
            'warn'
          );
        } else {
          emitCastFeedback(c, `[${sk.name}] 스킬은 Lv.${castCheck.requiredLevel} 달성 시 해금됩니다.`, 'warn');
        }
      } else if (c === CAST_REJECT_CODES.SAFE_ZONE_BLOCKED) {
        emitCastFeedback(c, '안전지대에서는 공격 스킬을 사용할 수 없습니다.');
      } else if (c === CAST_REJECT_CODES.CASTER_STUNNED) {
        emitCastFeedback(c, '행동 불능 상태에서는 스킬을 시전할 수 없습니다.', 'warn');
      } else if (c === CAST_REJECT_CODES.GCD_ACTIVE) {
        emitCastFeedback(c, '직전 시전 동작이 끝나지 않았습니다.');
      } else if (c === CAST_REJECT_CODES.COOLDOWN_ACTIVE) {
        emitCastFeedback(c, `[${sk.name}] 재사용 대기시간이 ${cdRem.toFixed(1)}초 남았습니다.`);
      } else if (c === CAST_REJECT_CODES.INSUFFICIENT_MP) {
        emitCastFeedback(c, `MP가 부족하여 [${sk.name}] 스킬을 사용할 수 없습니다.`, 'warn');
      } else if (c === CAST_REJECT_CODES.INSUFFICIENT_HP) {
        emitCastFeedback(
          c,
          `HP가 최소 생존 임계치(${castCheck.minSurviveHp}) 미만이라 [${sk.name}] 스킬을 사용할 수 없습니다.`,
          'warn'
        );
      } else if (c === CAST_REJECT_CODES.NO_TARGET) {
        emitCastFeedback(c, '주변에 공격할 대상 몬스터가 없습니다.');
      } else if (c === CAST_REJECT_CODES.OUT_OF_RANGE) {
        emitCastFeedback(c, '대상이 사거리 밖에 있어 접근합니다.');
      }
      return { ok: false, ...castCheck };
    }

    const spec = castCheck.spec;
    if (spec.targetType === 'enemy' && pickedNearest) {
      actorState.targetMonster = validTarget;
    }
    if (!player.buffs || typeof player.buffs !== 'object') {
      player.buffs = {
        hasteRemainSec: 0,
        counterStanceRemainSec: 0,
        shadowEvasionRemainSec: 0,
        galeBowRemainSec: 0,
        manaShieldRemainSec: 0,
        ironwallRoarRemainSec: 0,
        abyssFangRemainSec: 0
      };
    }

    const tempoSpeedMult = Math.max(1.0, Number(derivedStats.tempoModifiers?.speedMultiplier) || 1.0);
    const skillMotionTiming = resolveAttackMotionTiming({
      classId: player.classId,
      skillId: sk.id,
      baseDurationSec: spec.animDurationSec,
      speedMultiplier: tempoSpeedMult
    });
    const effSkillAnimSec = Number((skillMotionTiming.totalDurationMs / 1000).toFixed(4));
    const effCancelLockSec =
      tempoSpeedMult > 1.0
        ? Number((spec.cancelLockSec / tempoSpeedMult).toFixed(4))
        : spec.cancelLockSec;

    const hpBeforeSkillCost = player.hp;
    if (spec.hpCost > 0) {
      player.hp = Math.min(derivedStats.maxHp, Math.max(1, player.hp - spec.hpCost));
    }
    const hpSpentOnCast = spec.hpCost > 0 ? Math.max(0, hpBeforeSkillCost - player.hp) : 0;
    player.mp = Math.max(0, player.mp - spec.mpCost);
    setSkillCooldownRemaining(cls, sk.id, spec.cooldownSec);
    actorState.lastActionSkillId = sk.id;
    if (spec.motionFamily === MOTION_STATES.CAST) {
      actorState.lastCastAnimDurSec = effSkillAnimSec;
      actorState.attackCooldown = Math.max(actorState.attackCooldown || 0, effSkillAnimSec);
    } else {
      actorState.lastAttackAnimDurSec = effSkillAnimSec;
    }
    const nextPose = triggerMotionAction(actorState, spec.motionFamily, {
      durationSec: effSkillAnimSec,
      lockSec: effCancelLockSec,
      gcdSec: spec.gcdSec,
      interruptCast: spec.motionFamily === MOTION_STATES.ATTACK
    });
    if (spec.targetType === 'enemy' && validTarget) {
      actions.facePoint?.(validTarget.x, validTarget.y);
    }
    actions.flushPriorityNetState?.(
      spec.motionFamily === MOTION_STATES.CAST ? 'cast' : 'skill',
      { anim: nextPose }
    );
    actions.emitSignatureVfx?.({
      classId: player.classId,
      skillId: sk.id,
      fromWx: player.x,
      fromWy: player.y,
      wx: validTarget ? validTarget.x : player.x,
      wy: validTarget ? validTarget.y : player.y,
      facing: actorState.facing
    });

    const skillBonus =
      (Number(derivedStats.talentModifiers?.skillDamageBonus) || 0) +
      (Number(derivedStats.setModifiers?.skillDamageBonus) || 0);
    const skillMult =
      Number(sk.damageMult) > 0
        ? skillBonus > 0
          ? sk.damageMult * (1 + skillBonus)
          : sk.damageMult
        : 1.0;

    if (sk.id === 'gale_bow') {
      const dur = Math.max(1, Number(sk.duration) || 10);
      player.buffs.galeBowRemainSec = dur;
      recalcStats();
      SoundEngine.playPotionDrink?.();
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'gale_bow',
        x: player.x,
        y: player.y,
        radius: 1.45,
        life: 0.48,
        maxLife: 0.48
      });
      actions.spawnBurstParticles?.(player.x, player.y, '#4ade80', 14);
      actions.addFloatingText?.(player.x, player.y, '질풍의 활!', 'crit');
      actions.log?.(
        `[${sk.name}] ${dur}초간 원거리 공격속도 +${Math.round((Number(sk.atkSpeedBonus) || 0.15) * 100)}%, 명중률 +${Math.round((Number(sk.hitBonus) || 0.04) * 100)}%p 상승합니다.`,
        'combat'
      );
      return { ok: true, code: CAST_REJECT_CODES.OK, spec, pose: nextPose, buffDurationSec: dur };
    }

    if (sk.id === 'bind_arrow') {
      SoundEngine.playBowShoot?.();
      actions.spawnProjectile?.({
        fromPlayer: true,
        kind: 'bind_arrow',
        x: player.x,
        y: player.y,
        target: validTarget,
        speed: 15.8,
        damageMult: skillMult,
        color: '#22c55e',
        guaranteedHit: true,
        isSkill: true,
        skillVsTags: sk.vsTags || null,
        bindDuration: sk.bindDuration,
        slowRatio: sk.slowRatio
      });
      actions.log?.(
        `[${sk.name}] ${validTarget.tpl?.name || '적'}에게 속박 화살을 발사하여 이동을 둔화시킵니다!`,
        'combat'
      );
      return { ok: true, code: CAST_REJECT_CODES.OK, spec, pose: nextPose };
    }

    if (sk.id === 'single_heal') {
      const casterId = String(state.activeCharacterId || player.id || player.nickname || 'self');
      const candidates = collectSameMapHealCandidates(extraOpts?.candidates);
      const healRes = resolveSingleHealTarget({
        caster: {
          id: casterId,
          nickname: player.nickname,
          mapId: player.mapId,
          x: player.x,
          y: player.y,
          hp: player.hp,
          maxHp: derivedStats.maxHp,
          level: player.level
        },
        targetAlly: extraOpts?.targetAlly || null,
        candidates,
        level: player.level,
        healBase: sk.healBase,
        healPerLv: sk.healPerLv,
        rangeTiles: sk.allyRange ?? 6.0,
        mutateTarget: Boolean(extraOpts?.mutateCandidates ?? true)
      });

      if (healRes.isSelf) {
        player.hp = Math.min(derivedStats.maxHp, player.hp + healRes.healAmount);
      } else {
        actions.applyLocalHealToRemotePeers?.([healRes.targetId], healRes.healAmount);
        if (state.activeCharacterId) {
          state.net?.RealtimeClient?.sendCombat?.({
            type: 'single_heal',
            map: player.mapId,
            casterId,
            casterName: player.nickname,
            targetId: healRes.targetId,
            healAmount: healRes.healAmount,
            x: Number(player.x.toFixed(2)),
            y: Number(player.y.toFixed(2)),
            rangeTiles: sk.allyRange ?? 6.0,
            ts: Date.now()
          });
        }
      }
      SoundEngine.playHeal?.();
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'single_heal',
        x: player.x,
        y: player.y,
        radius: 1.25,
        life: 0.5,
        maxLife: 0.5
      });
      actions.spawnBurstParticles?.(player.x, player.y, '#86efac', 12);
      actions.addFloatingText?.(player.x, player.y, `+${healRes.healAmount}`, 'heal');
      const targetNote = healRes.isSelf ? '자신' : healRes.targetName;
      actions.log?.(
        `[${sk.name}] ${targetNote}의 생명력을 ${healRes.healAmount} 회복했습니다.`,
        'exp'
      );
      return {
        ok: true,
        code: CAST_REJECT_CODES.OK,
        spec,
        pose: nextPose,
        healAmt: healRes.healAmount,
        targetId: healRes.targetId,
        isSelf: healRes.isSelf
      };
    }

    if (sk.id === 'mana_shield') {
      const dur = Math.max(1, Number(sk.duration) || 10);
      player.buffs.manaShieldRemainSec = dur;
      SoundEngine.playHeal?.();
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'mana_shield',
        x: player.x,
        y: player.y,
        radius: 1.4,
        life: 0.5,
        maxLife: 0.5,
        color: '#38bdf8'
      });
      actions.spawnBurstParticles?.(player.x, player.y, '#38bdf8', 14);
      actions.addFloatingText?.(player.x, player.y, '마력 보호막!', 'crit');
      actions.log?.(
        `[${sk.name}] ${dur}초간 비전 보호막을 전개하여 받는 피해를 ${Math.round((Number(sk.damageReduction) || 0.22) * 100)}% 줄입니다.`,
        'combat'
      );
      return { ok: true, code: CAST_REJECT_CODES.OK, spec, pose: nextPose, buffDurationSec: dur };
    }

    if (sk.id === 'mana_drain') {
      SoundEngine.playMagicBolt?.();
      const dealt =
        resolvePlayerHitOnMonster(validTarget, skillMult, {
          isSkill: true,
          skillVsTags: sk.vsTags || null,
          guaranteedHit: true,
          silentSlash: true
        }) || 0;
      const drainRes = resolveManaDrainEffect({
        currentHp: player.hp,
        maxHp: derivedStats.maxHp,
        hpCost: sk.hpCost ?? 0,
        minSurviveHp: sk.minSurviveHp ?? 0,
        hpCostAlreadyPaid: true,
        currentMp: player.mp,
        maxMp: derivedStats.maxMp,
        mpCost: sk.mpCost ?? 0,
        level: player.level,
        mpDrainBase: sk.mpDrainBase,
        mpDrainPerLv: sk.mpDrainPerLv,
        costAlreadyPaid: true
      });
      player.mp = drainRes.mpAfter;
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'mana_drain',
        fromX: validTarget.x,
        fromY: validTarget.y,
        x: player.x,
        y: player.y,
        radius: 1.3,
        life: 0.52,
        maxLife: 0.52
      });
      actions.spawnBurstParticles?.(player.x, player.y, '#38bdf8', 12);
      const floatLabel =
        hpSpentOnCast > 0
          ? `-${hpSpentOnCast}HP / +${drainRes.mpRecovered}MP`
          : `+${drainRes.mpRecovered}MP`;
      actions.addFloatingText?.(player.x, player.y, floatLabel, 'heal');
      const hpNote = hpSpentOnCast > 0 ? `생명력 ${hpSpentOnCast}을(를) 소모해 ` : '';
      actions.log?.(
        `[${sk.name}] ${hpNote}${validTarget.tpl?.name || '적'}에게 ${dealt} 마법 피해를 입히고 MP를 ${drainRes.mpRecovered} 회수했습니다.`,
        'exp'
      );
      return {
        ok: true,
        code: CAST_REJECT_CODES.OK,
        spec,
        pose: nextPose,
        hpSpent: hpSpentOnCast,
        damageDealt: dealt,
        mpRecovered: drainRes.mpRecovered
      };
    }

    if (sk.id === 'ironwall_roar') {
      const dur = Math.max(1, Number(sk.duration) || 8);
      const radius = Math.max(1, Number(sk.aggroRadius) || 5.5);
      player.buffs.ironwallRoarRemainSec = dur;
      const selfId = String(state.activeCharacterId || player.id || player.nickname || 'self').trim();
      const sharedMode = resolveCurrentSharedCombatMode();
      let provokedCount = 0;
      if (!inSafeZone) {
        for (const m of monsters) {
          if (!m || !(m.hp > 0)) continue;
          const d = Math.hypot(m.x - player.x, m.y - player.y);
          if (d <= radius) {
            m.provoked = true;
            m.targetActorId = selfId;
            if (!m.aiState || m.aiState === 'idle' || m.aiState === 'patrol') {
              m.aiState = 'chase';
            }
            provokedCount += 1;
            if (selfId) {
              recordMonsterEngagement(m, selfId, { aggro: 320, meleeHit: true });
              if (sharedMode.isHost) {
                recordMonsterThreat(m, {
                  attackerId: selfId,
                  damage: Math.max(1, Math.round(Number(derivedStats.atk) || 40)),
                  isStun: true,
                  nowMs: Date.now()
                });
              }
            }
          }
        }
      }
      if (typeof SoundEngine.playUltimateSkill === 'function') {
        SoundEngine.playUltimateSkill('ironwall_roar');
      } else {
        SoundEngine.playSwordSlash?.(true);
      }
      actions.triggerMicroShake?.({ isUltimate: true });
      actions.triggerScreenFlash?.('rgba(242, 201, 76, 1)', 0.16);
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'ironwall_roar',
        x: player.x,
        y: player.y,
        radius: Math.min(3.4, radius * 0.62),
        life: 0.72,
        maxLife: 0.72,
        color: VALTRA_PALETTE_BY_KEY.gold_legend
      });
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.gold_legend, 22);
      actions.addFloatingText?.(player.x, player.y, '철벽의 포효!', 'crit');
      actions.log?.(
        `[${sk.name}] 전장의 포효로 주변 적(${provokedCount}기)의 위협을 집중시키고 ${dur}초간 받는 피해를 ${Math.round((Number(sk.damageReduction) || 0.2) * 100)}% 추가 감쇄합니다!`,
        'combat'
      );
      return {
        ok: true,
        code: CAST_REJECT_CODES.OK,
        spec,
        pose: nextPose,
        buffDurationSec: dur,
        provokedCount
      };
    }

    if (sk.id === 'spirit_pierce_arrow') {
      if (typeof SoundEngine.playUltimateSkill === 'function') {
        SoundEngine.playUltimateSkill('spirit_pierce_arrow');
      } else if (SoundEngine.playTripleArrow) {
        SoundEngine.playTripleArrow();
      } else {
        SoundEngine.playBowShoot?.();
      }
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.venom_emerald, 14);
      actions.spawnProjectile?.({
        fromPlayer: true,
        kind: 'spirit_pierce_arrow',
        skillId: 'spirit_pierce_arrow',
        x: player.x,
        y: player.y,
        target: validTarget,
        speed: 18.4,
        damageMult: skillMult,
        color: VALTRA_PALETTE_BY_KEY.venom_emerald,
        guaranteedHit: true,
        isSkill: true,
        skillVsTags: sk.vsTags || null
      });
      actions.log?.(
        `[${sk.name}] ${validTarget.tpl?.name || '적'}을 향해 정령의 관통살을 쏘아 올립니다!`,
        'combat'
      );
      return { ok: true, code: CAST_REJECT_CODES.OK, spec, pose: nextPose };
    }

    if (sk.id === 'holy_light_judgment') {
      const tx = validTarget.x;
      const ty = validTarget.y;
      const radius = Math.max(1.0, Number(sk.aoeRadius) || 2.6);
      if (typeof SoundEngine.playUltimateSkill === 'function') {
        SoundEngine.playUltimateSkill('holy_light_judgment');
      } else {
        SoundEngine.playMagicExplosion?.();
      }
      actions.triggerShake?.(8.5, 0.26);
      actions.triggerMicroShake?.({ isUltimate: true });
      actions.triggerScreenFlash?.('rgba(255, 247, 214, 1)', 0.22);
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'holy_light_judgment',
        x: tx,
        y: ty,
        radius,
        life: 0.76,
        maxLife: 0.76,
        color: VALTRA_PALETTE_BY_KEY.gold_legend
      });
      actions.spawnBurstParticles?.(tx, ty, VALTRA_PALETTE_BY_KEY.holy_ivory, 28);
      const victims = monsters.filter(
        (m) => m && m.hp > 0 && Math.hypot(m.x - tx, m.y - ty) <= radius
      );
      let totalDamage = 0;
      for (const m of victims) {
        const dealt =
          resolvePlayerHitOnMonster(m, skillMult, {
            isSkill: true,
            skillId: 'holy_light_judgment',
            isUltimate: true,
            skipAutoSignatureVfx: true,
            skillVsTags: sk.vsTags || null,
            guaranteedHit: true,
            isAoe: true,
            silentSlash: true
          }) || 0;
        totalDamage += dealt;
      }
      actions.log?.(
        `[${sk.name}] 성광의 비전 폭발이 ${victims.length}기의 적을 심판합니다! (총 ${totalDamage} 피해)`,
        'combat'
      );
      return {
        ok: true,
        code: CAST_REJECT_CODES.OK,
        spec,
        pose: nextPose,
        hitCount: victims.length,
        totalDamage
      };
    }

    if (sk.id === 'abyss_fang') {
      const dur = Math.max(1, Number(sk.duration) || 9);
      player.buffs.abyssFangRemainSec = dur;
      recalcStats();
      if (typeof SoundEngine.playUltimateSkill === 'function') {
        SoundEngine.playUltimateSkill('abyss_fang');
      } else {
        SoundEngine.playPotionDrink?.();
      }
      actions.triggerMicroShake?.({ isUltimate: true });
      actions.triggerScreenFlash?.('rgba(201, 48, 44, 1)', 0.16);
      state.groundEffects?.push({
        type: 'skill_vfx',
        skillId: 'abyss_fang',
        x: player.x,
        y: player.y,
        radius: 1.85,
        life: 0.7,
        maxLife: 0.7
      });
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.blood_scarlet, 22);
      actions.addFloatingText?.(player.x, player.y, '심연 송곳니!', 'crit');
      actions.log?.(
        `[${sk.name}] ${dur}초간 치명타 확률 +${Math.round((Number(sk.critBonus) || 0.14) * 100)}%p, 치명타 피해 +${Math.round((Number(sk.critDamageBonus) || 0.25) * 100)}%p, 이중타격 +${Math.round((Number(sk.doubleHitBonus) || 0.16) * 100)}%p 각성합니다!`,
        'combat'
      );
      return { ok: true, code: CAST_REJECT_CODES.OK, spec, pose: nextPose, buffDurationSec: dur };
    }

    return { ok: false, code: CAST_REJECT_CODES.NO_SKILL };
  }

  function executeMonsterAttack(mob, atkInfo = null) {
    const kind =
      atkInfo?.kind ||
      (mob.tpl.attackType === 'bow' || mob.tpl.attackType === 'magic'
        ? 'projectile'
        : 'melee');
    const attackType = atkInfo?.attackType || mob.tpl.attackType || 'melee';
    const dmg = Number(atkInfo?.damage ?? mob.tpl.atk ?? 10);

    if (kind === 'boss_aoe') {
      const player = state.player;
      const curMap = player ? GameData.MAPS[player.mapId] : null;
      const aoeRadius = Math.max(6.0, Number(atkInfo?.aoeRadius || mob.tpl?.leashRange || 14.0));
      state.groundEffects?.push({
        type: 'meteor_ring',
        x: mob.x,
        y: mob.y,
        radius: Math.min(8.5, aoeRadius),
        life: 0.46,
        maxLife: 0.46,
        color: '#dc2626'
      });
      if (
        !player ||
        player.hp <= 0 ||
        !curMap ||
        curMap.isSafeZone ||
        actions.isPointInSafePad?.(curMap, player.x, player.y)
      ) {
        return;
      }
      if (Math.hypot(player.x - mob.x, player.y - mob.y) <= aoeRadius + 1e-6) {
        state.groundEffects?.push({
          type: 'meteor_ring',
          x: player.x,
          y: player.y,
          radius: 1.75,
          life: 0.38,
          maxLife: 0.38,
          color: '#ef4444'
        });
        actions.spawnBurstParticles?.(player.x, player.y, '#ef4444', 10);
        applyDamageToPlayer(dmg, true, {
          attackKind: 'boss_aoe',
          attacker: mob,
          cannotEvade: atkInfo?.cannotEvade !== false
        });
      }
      return;
    }

    if (kind === 'projectile') {
      if (attackType === 'magic') {
        actions.spawnProjectile?.({
          fromPlayer: false,
          kind: 'enemy_magic',
          x: mob.x,
          y: mob.y,
          speed: 9.8,
          atk: dmg,
          attacker: mob,
          color: mob.tpl.id === 'flame_imp' ? '#fb923c' : '#c084fc'
        });
      } else {
        actions.spawnProjectile?.({
          fromPlayer: false,
          kind: 'bone_arrow',
          x: mob.x,
          y: mob.y,
          speed: 10.5,
          atk: dmg,
          attacker: mob,
          color: '#e5e7eb'
        });
      }
    } else {
      if (mob.tpl.isBoss || attackType === 'boss_flame') {
        state.groundEffects?.push({
          type: 'meteor_ring',
          x: state.player.x,
          y: state.player.y,
          radius: 1.4,
          life: 0.35,
          maxLife: 0.35,
          color: '#ef4444'
        });
      }
      applyDamageToPlayer(dmg, Boolean(mob.tpl.isBoss), {
        attackKind: 'melee',
        attacker: mob
      });
    }
  }

  function applyDamageToPlayer(rawAtk, isBossHit = false, hitOpts = null) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    if (!player || !derivedStats || GameData.MAPS[player.mapId]?.isSafeZone) return;
    if (isGmCharacter(player) && state.gmRuntime?.godMode === true) {
      actions.addFloatingText?.(player.x, player.y, '무적 0', 'miss', null, { preserveRawText: true });
      return { evaded: false, damage: 0, countered: false, counterDamage: 0 };
    }

    const attackKind = hitOpts?.attackKind || 'melee';
    const attacker = hitOpts?.attacker || null;
    const cannotEvade = Boolean(hitOpts?.cannotEvade);
    const shadowEvadeActive = Boolean((player.buffs?.shadowEvasionRemainSec || 0) > 0);
    const darkSec = GameData.CLASSES.dark?.secondarySkill;
    const evadeChance = cannotEvade
      ? 0
      : resolvePlayerEvasionChance({
          baseEvasion: 0.08 + Math.max(0, Number(derivedStats.evasionBonus) || 0),
          shadowEvasionActive: shadowEvadeActive,
          meleeEvasionBonus: Number(darkSec?.meleeEvasionBonus ?? 0.28),
          rangedEvasionBonus: Number(darkSec?.rangedEvasionBonus ?? 0.28),
          attackKind,
          isBossHit
        });

    if (evadeChance > 0 && Math.random() < evadeChance) {
      actions.addFloatingText?.(
        player.x,
        player.y,
        'MISS',
        'miss',
        null,
        { preserveRawText: true }
      );
      return { evaded: true, damage: 0, countered: false, counterDamage: 0 };
    }

    const variance = 0.90 + Math.random() * 0.20;
    let dmg = calcMeleeDamage({
      atk: rawAtk,
      targetDef: derivedStats.def,
      damageMult: 1.0,
      variance,
      isCrit: false,
      isDouble: false
    });
    if (attacker && isHolyWaterBuffActive()) {
      dmg = applyHolyWaterNightFrenzyMitigation(dmg, {
        holyWaterActive: true,
        monster: attacker,
        worldPhase: state.worldClock?.phaseId || 'day',
        inSafeZone: false
      });
    }
    const isBossAttacker = Boolean(isBossHit || isBossMonsterEntity(attacker));
    if (isBossAttacker) {
      dmg = applyTalentDamageReduction(dmg, derivedStats.talentModifiers, {
        isBoss: true,
        isTelegraph: false
      });
      dmg = applySanctuaryHolderBossDamageReduction(
        dmg,
        Boolean(derivedStats.sanctuaryAura?.active),
        { isBoss: true, isTelegraph: false }
      );
      if (Number(derivedStats.bossDamageReduction) > 0) {
        const wardingRed = Math.max(0, Math.min(0.5, Number(derivedStats.bossDamageReduction) || 0));
        dmg = Math.max(1, Math.round(dmg * (1 - wardingRed)));
      }
    }
    // [G3-1] 기사 파티 시너지: 받는 피해 -8%
    dmg = applyPartySynergyDamageTaken(dmg, derivedStats.partySynergy);
    const deepHitMods = getActiveProofTowerDeepModifiers();
    if (deepHitMods && Number(deepHitMods.normalHitTakenMult || 1) !== 1) {
      dmg = Math.max(1, Math.round(dmg * Number(deepHitMods.normalHitTakenMult)));
    }

    if ((player.buffs?.manaShieldRemainSec || 0) > 0) {
      const shieldSk = GameData.SKILLS?.mana_shield || null;
      const shieldRes = resolveManaShieldDamage({
        incomingDamage: dmg,
        shieldActive: true,
        damageReduction: Math.min(
          0.65,
          Number(shieldSk?.damageReduction ?? 0.22) +
            (Number(derivedStats.setModifiers?.manaShieldExtraReduction) || 0)
        )
      });
      dmg = shieldRes.finalIncomingDamage;
    }

    if ((player.buffs?.ironwallRoarRemainSec || 0) > 0) {
      const roarSk = GameData.SKILLS?.ironwall_roar || null;
      const roarRes = resolveManaShieldDamage({
        incomingDamage: dmg,
        shieldActive: true,
        damageReduction: Number(roarSk?.damageReduction ?? 0.2)
      });
      dmg = roarRes.finalIncomingDamage;
    }

    let counterRes = null;
    const counterActive = Boolean((player.buffs?.counterStanceRemainSec || 0) > 0);
    if (counterActive && attackKind === 'melee') {
      const knightSec = GameData.CLASSES.knight?.secondarySkill;
      counterRes = resolveCounterStanceHit({
        incomingDamage: dmg,
        stanceActive: true,
        attackKind: 'melee',
        meleeDamageReduction: Number(knightSec?.meleeDamageReduction ?? 0.25),
        counterChance: Number(knightSec?.counterChance ?? 0.45),
        counterDamageMult:
          Number(knightSec?.counterDamageMult ?? 1.15) *
          (1 + (Number(derivedStats.setModifiers?.counterDamageBonus) || 0)),
        defenderAtk: derivedStats.atk,
        attackerDef: attacker ? (attacker.def ?? attacker.tpl?.def ?? 0) : 0,
        attackerAlive: Boolean(attacker && attacker.hp > 0),
        rng: Math.random,
        calcDamageFn: (dOpts) =>
          calcMeleeDamage({
            ...dOpts,
            targetTags: attacker?.tpl?.tags || attacker?.tags || null,
            weaponVsTags: resolveEquippedWeaponVsTags(),
            holyWaterActive: isHolyWaterBuffActive(),
            worldPhase: state.worldClock?.phaseId || 'day',
            inSafeZone: false
          })
      });
      if (
        isBossAttacker &&
        counterRes?.countered &&
        Number(counterRes.counterDamage) > 0 &&
        Number(derivedStats.bossDamageBonus) > 0
      ) {
        const bossBonus = Math.max(0, Math.min(0.5, Number(derivedStats.bossDamageBonus) || 0));
        counterRes = {
          ...counterRes,
          counterDamage: Math.max(1, Math.round(counterRes.counterDamage * (1 + bossBonus)))
        };
      }
      dmg = counterRes.finalIncomingDamage;
    }

    player.hp = Math.max(0, player.hp - dmg);
    recordEntityVisualHit(
      state.actorState,
      attacker?.x ?? player.x,
      attacker?.y ?? player.y,
      player.x,
      player.y,
      {
        isCrit: Boolean(isBossHit),
        fallbackSign: -(state.actorState?.facing || 1)
      }
    );
    if (attacker && dmg > 0) {
      const takenSelfId = resolveSelfCharacterId();
      if (takenSelfId) {
        recordMonsterEngagement(attacker, takenSelfId, {
          taken: dmg,
          aggro: counterRes?.countered ? (Number(counterRes.counterDamage) || 0) * 0.85 + 85 : 0
        });
      }
      recordSanctuaryWarContributionEvent({
        damageTaken: dmg,
        aggroPoints: counterRes?.countered
          ? (Number(counterRes.counterDamage) || 0) * 0.85 + 85
          : dmg * 0.4,
        counterHits: counterRes?.countered ? 1 : 0
      });
    }
    actions.addFloatingText?.(player.x, player.y, `-${dmg}`, 'player_hit');

    if (isBossHit) {
      actions.triggerShake?.(5.5, 0.16);
    }

    if (player.hp <= 0) {
      handlePlayerDeath();
      return { evaded: false, damage: dmg, countered: false, counterDamage: 0 };
    }

    actions.flushPriorityNetState?.('hit');

    if (counterRes?.countered && attacker && attacker.hp > 0) {
      const sharedMode = resolveCurrentSharedCombatMode();
      const selfId = String(state.activeCharacterId || state.player?.id || '').trim();
      if (sharedMode.isFollower) {
        const predictedCounterKill = attacker.hp <= counterRes.counterDamage;
        attacker.hp = Math.max(1, attacker.hp - counterRes.counterDamage);
        attacker.hitFlashTimer = 0.11;
        attacker.provoked = true;
        SoundEngine.playSwordSlash?.(false);
        state.groundEffects?.push({
          type: 'skill_vfx',
          skillId: 'counter_stance',
          x: attacker.x,
          y: attacker.y,
          radius: 1.15,
          life: 0.34,
          maxLife: 0.34
        });
        actions.spawnBurstParticles?.(attacker.x, attacker.y, '#fbbf24', 8);
        actions.addFloatingText?.(
          attacker.x,
          attacker.y - 0.2,
          `반격 ${counterRes.counterDamage}`,
          'crit',
          null,
          { source: 'self', isStatus: true }
        );
        mobHitBatcher.enqueue(
          {
            map: player.mapId,
            slotId: attacker.slotId,
            monsterId: attacker.monsterId || attacker.tpl?.id,
            attackerId: selfId,
            dmg: counterRes.counterDamage,
            skill: true,
            crit: true,
            counter: true,
            stunSec: 0,
            bindSec: 0,
            slowRatio: 0,
            flushImmediate: predictedCounterKill
          },
          Date.now()
        );
      } else {
        attacker.hp = Math.max(0, attacker.hp - counterRes.counterDamage);
        attacker.hitFlashTimer = 0.11;
        attacker.provoked = true;
        if (sharedMode.isHost && selfId) {
          recordMonsterThreat(attacker, {
            attackerId: selfId,
            damage: counterRes.counterDamage,
            isCounter: true,
            nowMs: Date.now()
          });
        }
        SoundEngine.playSwordSlash?.(false);
        state.groundEffects?.push({
          type: 'skill_vfx',
          skillId: 'counter_stance',
          x: attacker.x,
          y: attacker.y,
          radius: 1.15,
          life: 0.34,
          maxLife: 0.34
        });
        actions.spawnBurstParticles?.(attacker.x, attacker.y, '#fbbf24', 8);
        actions.addFloatingText?.(
          attacker.x,
          attacker.y - 0.2,
          `반격 ${counterRes.counterDamage}`,
          'crit'
        );
        if (attacker.hp <= 0) {
          handleMonsterDeath(attacker, { killerActorId: selfId || null });
        }
      }
    }

    return {
      evaded: false,
      damage: dmg,
      countered: Boolean(counterRes?.countered),
      counterDamage: counterRes?.counterDamage || 0
    };
  }

  function executeBossPattern(boss, pattern, telegraph) {
    if (boss?.uid) {
      actions.clearBossTelegraphs?.(boss.uid);
      if (Array.isArray(state.activeTelegraphs)) {
        state.activeTelegraphs = state.activeTelegraphs.filter((t) => t.bossUid !== boss.uid);
      }
    }

    if (telegraph) {
      const fxStyle = telegraph.fxStyle || pattern?.fxStyle || null;
      const zones = Array.isArray(telegraph.zones) ? telegraph.zones : null;
      state.groundEffects?.push({
        type: 'boss_pattern_burst',
        patternId: telegraph.patternId || pattern?.id || null,
        bossId: boss?.monsterId || boss?.tpl?.id || null,
        shape: telegraph.shape,
        x: telegraph.x,
        y: telegraph.y,
        zones,
        fxStyle,
        dirX: telegraph.dirX,
        dirY: telegraph.dirY,
        angleRad: telegraph.angleRad,
        radius: telegraph.radius,
        width: telegraph.width,
        length: telegraph.length,
        angleDeg: telegraph.angleDeg,
        life: fxStyle ? 0.52 : 0.44,
        maxLife: fxStyle ? 0.52 : 0.44,
        color: fxStyle === 'flame_breath' || fxStyle === 'volcanic_eruption' ? '#f97316' : '#ef4444'
      });

      if (
        fxStyle === 'flame_breath' ||
        fxStyle === 'volcanic_eruption' ||
        boss?.monsterId === 'black_scale_overlord' ||
        boss?.monsterId === 'ashen_archwyrm_velkor'
      ) {
        SoundEngine.playWyrmBreathRoar?.(fxStyle === 'volcanic_eruption' ? 'eruption' : 'breath');
        if (fxStyle === 'flame_breath' && telegraph.shape === 'line') {
          const ux = Number(telegraph.dirX ?? 1);
          const uy = Number(telegraph.dirY ?? 0);
          const len = Math.max(1.5, Number(telegraph.length || 5.5));
          for (let step = 1; step <= 4; step += 1) {
            const frac = step / 4;
            actions.spawnBurstParticles?.(
              telegraph.x + ux * len * frac,
              telegraph.y + uy * len * frac,
              '#f97316',
              5
            );
          }
        } else if (Array.isArray(zones) && zones.length > 0) {
          for (let zi = 0; zi < zones.length; zi += 1) {
            actions.spawnBurstParticles?.(zones[zi].x, zones[zi].y, '#ea580c', 6);
          }
        } else {
          actions.spawnBurstParticles?.(telegraph.x, telegraph.y, '#f97316', 6);
        }
      }
    }

    const player = state.player;
    const derivedStats = state.derivedStats;
    const curMap = player ? GameData.MAPS[player.mapId] : null;
    if (
      !player ||
      !derivedStats ||
      player.hp <= 0 ||
      !telegraph ||
      !curMap ||
      curMap.isSafeZone ||
      actions.isPointInSafePad?.(curMap, player.x, player.y)
    ) {
      return { hit: false, dodged: false, damage: 0 };
    }

    const inside = isPointInTelegraph(telegraph, player.x, player.y);
    if (!inside) {
      actions.addFloatingText?.(player.x, player.y, '회피!', 'miss', 0);
      return { hit: false, dodged: true, damage: 0 };
    }

    const bossFrenzy = computeNightUndeadFrenzy({
      monster: boss,
      worldPhase: state.worldClock?.phaseId || 'day',
      inSafeZone: Boolean(curMap?.isSafeZone)
    });
    const baseBossAtk = Math.max(0, Number(boss?.tpl?.atk ?? 10));
    const effBossAtk =
      baseBossAtk > 0 ? Math.max(1, Math.round(baseBossAtk * bossFrenzy.atkMult)) : 0;
    const rawDmg = calcBossPatternDamage({
      bossAtk: effBossAtk,
      targetDef: derivedStats.def,
      damageMultiplier: pattern?.damageMultiplier,
      fixedDamage: pattern?.fixedDamage
    });
    let dmg = applyTalentDamageReduction(rawDmg, derivedStats.talentModifiers, {
      isBoss: Boolean(boss?.tpl?.isBoss ?? true),
      isTelegraph: true
    });
    if (bossFrenzy.isFrenzied && isHolyWaterBuffActive()) {
      dmg = applyHolyWaterNightFrenzyMitigation(dmg, {
        holyWaterActive: true,
        isFrenzied: true
      });
    }
    dmg = applyCompanionTelegraphReduction(dmg, derivedStats.companionAura);
    dmg = applyTacticalFormTelegraphReduction(dmg, derivedStats.bossTelegraphReduction);
    if (Number(derivedStats.bossDamageReduction) > 0) {
      const wardingRed = Math.max(0, Math.min(0.5, Number(derivedStats.bossDamageReduction) || 0));
      dmg = Math.max(1, Math.round(dmg * (1 - wardingRed)));
    }
    dmg = applySanctuaryHolderBossDamageReduction(
      dmg,
      Boolean(derivedStats.sanctuaryAura?.active),
      { isBoss: Boolean(boss?.tpl?.isBoss ?? true), isTelegraph: true }
    );
    dmg = applyPartySynergyDamageTaken(dmg, derivedStats.partySynergy);
    const deepTeleMods = getActiveProofTowerDeepModifiers();
    if (deepTeleMods && Number(deepTeleMods.telegraphDamageTakenMult || 1) !== 1) {
      dmg = Math.max(1, Math.round(dmg * Number(deepTeleMods.telegraphDamageTakenMult)));
    }
    if ((player.buffs?.manaShieldRemainSec || 0) > 0) {
      const shieldSk = GameData.SKILLS?.mana_shield || null;
      dmg = resolveManaShieldDamage({
        incomingDamage: dmg,
        shieldActive: true,
        damageReduction: Math.min(
          0.65,
          Number(shieldSk?.damageReduction ?? 0.22) +
            (Number(derivedStats.setModifiers?.manaShieldExtraReduction) || 0)
        )
      }).finalIncomingDamage;
    }
    if ((player.buffs?.ironwallRoarRemainSec || 0) > 0) {
      const roarSk = GameData.SKILLS?.ironwall_roar || null;
      dmg = resolveManaShieldDamage({
        incomingDamage: dmg,
        shieldActive: true,
        damageReduction: Number(roarSk?.damageReduction ?? 0.2)
      }).finalIncomingDamage;
    }

    if (isGmCharacter(player) && state.gmRuntime?.godMode === true) {
      actions.addFloatingText?.(player.x, player.y, '무적 0', 'miss', null, { preserveRawText: true });
      return;
    }

    player.hp = Math.max(0, player.hp - dmg);
    if (state.actorState) {
      recordEntityVisualHit(
        state.actorState,
        boss?.x ?? telegraph?.x ?? player.x,
        boss?.y ?? telegraph?.y ?? player.y,
        player.x,
        player.y,
        {
          isCrit: true,
          fallbackSign: -(state.actorState?.facing || 1)
        }
      );
    }
    actions.triggerMicroShake?.({ isBossTelegraph: true });
    {
      const patternSelfId = resolveSelfCharacterId();
      if (patternSelfId && boss && dmg > 0) {
        recordMonsterEngagement(boss, patternSelfId, { taken: dmg });
      }
      if (dmg > 0) {
        recordSanctuaryWarContributionEvent({
          damageTaken: dmg,
          aggroPoints: dmg * 0.5
        });
      }
    }
    actions.addFloatingText?.(player.x, player.y, `-${dmg}!`, 'player_hit', 0);
    actions.triggerShake?.(7.5, 0.22);

    if (player.hp <= 0) {
      handlePlayerDeath();
    } else {
      actions.flushPriorityNetState?.('hit');
    }
    return { hit: true, dodged: false, damage: dmg };
  }

  function handlePlayerDeath() {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (!player || !derivedStats) return;

    if (state.sanctuarySiegeRun?.active) {
      Promise.resolve(finishSanctuarySiege('DEFEAT_DEATH')).catch(() => {});
      return;
    }
    if (state.worldBossRun?.active) {
      Promise.resolve(finishWorldBossStrike('DEFEAT_DEATH')).catch(() => {});
      return;
    }
    if (player.mapId === PROOF_TOWER_MAP_ID || state.proofTowerRun?.active) {
      failActiveProofTowerRun('DEFEAT_DEATH');
      return;
    }
    if (player.mapId === ABYSS_RIFT_MAP_ID || state.abyssRiftRun?.active) {
      failActiveAbyssRiftRaid('DEFEAT_DEATH');
      return;
    }

    const curLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(player.level) || 1)));
    const prevExp = Math.max(0, Math.floor(Number(player.exp) || 0));
    const deathPen = calcAlignmentDeathPenalty({
      level: curLv,
      currentExp: prevExp,
      alignmentScore: player.alignment ?? 500
    });
    const newbieProtected = deathPen.newbieProtected;
    const lostExp = deathPen.lostExp;
    player.exp = deathPen.remainExp;

    const needed = calcExpNeeded(curLv);
    player.expPct = isMaxLevel(curLv)
      ? 100
      : Number(Math.min(100, (player.exp / Math.max(1, needed)) * 100).toFixed(2));

    actorState.autoHunt = false;
    PowerSaveManager.setAutoHuntActive(false);
    actorState.targetMonster = null;
    actorState.moveTarget = null;
    actorState.interactTarget = null;
    actorState.attackCooldown = 0;
    const hadGaleBow = Boolean((player.buffs?.galeBowRemainSec || 0) > 0);
    const hadAbyssFang = Boolean((player.buffs?.abyssFangRemainSec || 0) > 0);
    if (player.buffs && typeof player.buffs === 'object') {
      player.buffs.counterStanceRemainSec = 0;
      player.buffs.shadowEvasionRemainSec = 0;
      player.buffs.galeBowRemainSec = 0;
      player.buffs.manaShieldRemainSec = 0;
      player.buffs.ironwallRoarRemainSec = 0;
      player.buffs.abyssFangRemainSec = 0;
    }
    if (hadGaleBow || hadAbyssFang) recalcStats();
    cancelPendingCombatActions({ resetMotion: true });
    player.hp = Math.floor(derivedStats.maxHp * 0.65);
    player.mp = Math.floor(derivedStats.maxMp * 0.65);

    SoundEngine.playTeleport();
    actions.flushPriorityNetState?.('death', { anim: 'idle' });
    actions.enterMap?.('whisper_isle', undefined, undefined, true);
    if (deathPen.sanctuaryShackleSec > 0) {
      actorState.sanctuaryShackleTimer = Math.max(
        Number(actorState.sanctuaryShackleTimer || 0),
        deathPen.sanctuaryShackleSec
      );
    }

    const shackleSuffix =
      deathPen.sanctuaryShackleSec > 0
        ? ` · 성소 속박 ${deathPen.sanctuaryShackleSec}초 적용`
        : '';
    const pctLabel = `${(deathPen.penaltyRate * 100).toFixed(1)}%`;

    let deathMsg = '';
    if (newbieProtected) {
      deathMsg = `🛡 전투 중 쓰러져 [속삭임 섬] 성소로 후송되었습니다. (초보자 보호 Lv.1~${NEWBIE_PROTECT_LEVEL} 적용: 경험치 손실 없음${shackleSuffix})`;
    } else if (lostExp > 0) {
      deathMsg = `💀 전투 중 쓰러져 [속삭임 섬] 성소로 후송되었습니다. (${deathPen.gradeLabel} 사망 페널티 ${pctLabel}: 경험치 -${lostExp.toLocaleString()} EXP 차감, 레벨 유지${shackleSuffix})`;
    } else {
      deathMsg = `💀 전투 중 쓰러져 [속삭임 섬] 성소로 후송되었습니다. (현재 레벨 시작 경험치 0 하한 보호로 레벨 다운 방지${shackleSuffix})`;
    }

    actions.log?.(deathMsg, 'warn');
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('valtra-player-death', {
          detail: {
            level: curLv,
            newbieProtected,
            lostExp,
            remainExp: player.exp,
            alignmentGrade: deathPen.grade,
            alignmentLabel: deathPen.gradeLabel,
            sanctuaryShackleSec: deathPen.sanctuaryShackleSec,
            message: deathMsg
          }
        })
      );
    }

    actions.saveCurrentCharacter?.(true);
    state.callbacks?.onHudUpdate?.();
  }

  function settleMonsterKillRewardsForSelf(mobTpl, { x = null, y = null, killId = null, mob = null } = {}) {
    const mobRef = mob;
    const player = state.player;
    if (!player || !mobTpl) return false;
    if (killId && !killSettlementGuard.tryClaim(`reward:${killId}`)) {
      return false;
    }

    const dropX = Number.isFinite(Number(x)) ? Number(x) : player.x;
    const dropY = Number.isFinite(Number(y)) ? Number(y) : player.y;

    player.stats.kills = (player.stats.kills || 0) + 1;
    recordSanctuaryWarContributionEvent({
      monsterKills: mobTpl.isBoss ? 0 : 1,
      bossKills: mobTpl.isBoss ? 1 : 0
    });
    if (mobTpl.isBoss && player.mapId === SANCTUARY_CITADEL_MAP_ID) {
      Promise.resolve(flushSanctuaryScoreBatchNow('BOSS_KILL')).catch(() => {});
    }

    const prevAlign = clampAlignment(player.alignment ?? 500);
    if (prevAlign < 1000) {
      const localRec = calcMonsterAlignmentRecovery({
        currentScore: prevAlign,
        monsterLevel: mobTpl.level || 1,
        isBoss: Boolean(mobTpl.isBoss)
      });
      player.alignment = localRec.nextScore;
      state.socialState.alignmentScore = localRec.nextScore;
      state.socialState.alignmentTier = localRec.nextTier;
      state.socialState.alignmentGrade = localRec.nextGrade;
      state.socialState.alignmentLabel = getAlignmentLabel(localRec.nextScore);
      if (
        localRec.previousGrade !== localRec.nextGrade &&
        state.activeCharacterId &&
        (!actions.isLiveRealtimeQuotaGateActive?.() || actions.hasOtherPeersOnMap?.(player.mapId))
      ) {
        const prof = actions.buildPresenceProfile?.();
        if (prof) {
          state.net?.PresenceManager?.updateState?.({
            ...prof,
            align: encodeAlignmentPresenceCode(player.alignment)
          });
        }
      }

      if (localRec.nextScore !== prevAlign) {
        state.saveGate?.markDirty?.('ALIGNMENT_RECOVERY');
      }

      if (localRec.previousGrade !== localRec.nextGrade || Boolean(mobTpl.isBoss)) {
        SocialService.recoverAlignment({
          monsterId: mobTpl.id || 'monster',
          monsterLevel: mobTpl.level || 1,
          isBoss: Boolean(mobTpl.isBoss)
        })
          .then((recRes) => {
            if (recRes?.ok && state.player) {
              const prevG = getAlignmentGrade5(state.player.alignment);
              state.player.alignment = clampAlignment(recRes.alignment_score);
              const nextG = getAlignmentGrade5(state.player.alignment);
              state.socialState.alignmentScore = state.player.alignment;
              state.socialState.alignmentTier = getAlignmentTier(state.player.alignment);
              state.socialState.alignmentGrade = nextG;
              state.socialState.alignmentLabel = getAlignmentLabel(state.player.alignment);
              if (
                prevG !== nextG &&
                state.activeCharacterId &&
                (!actions.isLiveRealtimeQuotaGateActive?.() ||
                  actions.hasOtherPeersOnMap?.(state.player.mapId))
              ) {
                const prof = actions.buildPresenceProfile?.();
                if (prof) {
                  state.net?.PresenceManager?.updateState?.({
                    ...prof,
                    align: encodeAlignmentPresenceCode(state.player.alignment)
                  });
                }
              }
              state.callbacks?.onHudUpdate?.();
              emitSocialStateEvent();
            }
          })
          .catch(() => {});
      }
    }

    const curMap = GameData.MAPS[player.mapId];
    const currentPhaseId = state.worldClock?.phaseId || 'day';
    const rawGoldAmt = GameData.RULES.rollCurrencyDrop(mobTpl.goldMin, mobTpl.goldMax);
    const frenzyRewards = applyNightFrenzyKillRewards({
      exp: mobTpl.exp,
      cur: rawGoldAmt,
      monster: mobTpl,
      worldPhase: currentPhaseId,
      inSafeZone: Boolean(curMap?.isSafeZone)
    });
    const rewardExp = frenzyRewards.exp;
    const croniaMult = 1 + Math.min(0.5, Math.max(0, Number(state.derivedStats?.croniaGainBonus || 0)));
    const goldAmt = croniaMult > 1 ? Math.round(frenzyRewards.cur * croniaMult) : frenzyRewards.cur;
    HuntingReportTracker.recordMonsterKill({ isBoss: Boolean(mobTpl.isBoss) });

    const activePartyCount = Number(
      state.socialState.party?.member_count || state.socialState.partyMembers?.length || 0
    );
    if (activePartyCount >= 2 && (SessionManager.getToken() || state.socialState?.party?.id)) {
      distributePartyKillExp({ ...mobTpl, exp: rewardExp }, mobRef).catch(() => {
        if (state.player) grantExp(rewardExp, mobTpl.name);
      });
    } else {
      grantExp(rewardExp, mobTpl.name);
    }

    let directLootChanged = false;
    let directRareItemLooted = false;
    if (goldAmt > 0) {
      player.cur = Math.min(
        999999999,
        Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + goldAmt))
      );
      player.gold = player.cur;
      directLootChanged = true;
      state.saveGate?.markDirty?.('GOLD_LOOT');
      PowerSaveManager.recordGoldGain(goldAmt);
      HuntingReportTracker.recordGoldLoot(goldAmt);
      actions.log?.(`💰 ${goldAmt.toLocaleString()} 뎅을 획득했습니다.`, 'gold');
    }

    let legendaryCandidateTpl = null;
    let droppedAnyItem = false;
    let directLootedAnyItem = false;
    const rolledEntries = GameData.RULES.rollDrops(mobTpl.drops || [], Math.random, {
      dropWeightMult: frenzyRewards.dropWeightMult
    });
    rolledEntries.forEach((entry) => {
      const dropId = entry.id || entry.itemId || entry.equipId;
      const qty = GameData.RULES.rollCurrencyDrop(entry.min ?? 1, entry.max ?? 1);
      if (entry.kind === 'equip' || entry.equipId || GameData.EQUIP_TEMPLATES[dropId]) {
        const eTpl = GameData.EQUIP_TEMPLATES[dropId];
        if (!eTpl) return;
        const isLegend = eTpl.rarity === 'legend' || eTpl.grade === 'legendary';
        if (isLegend) {
          if (!legendaryCandidateTpl) {
            legendaryCandidateTpl = eTpl;
          }
          return;
        }
        droppedAnyItem = true;
        const dropUnidentified = shouldDropUnidentified(eTpl);
        const rolledAffixId = dropUnidentified
          ? null
          : rollDropEquipAffix({
              rarity: eTpl.rarity,
              isBossDrop: Boolean(mobTpl.isBoss),
              slot: eTpl.slot
            });
        actions.spawnGroundDrop?.({
          kind: 'equip',
          templateId: eTpl.templateId,
          identified: !dropUnidentified,
          affixId: rolledAffixId,
          name: formatAffixedEquipName(eTpl.name, rolledAffixId, 0, {
            identified: !dropUnidentified
          }),
          iconType: eTpl.iconType,
          rarity: eTpl.rarity,
          x: dropX + (Math.random() - 0.5) * 0.9,
          y: dropY + (Math.random() - 0.5) * 0.9
        });
      } else {
        const cTpl =
          GameData.CONSUMABLES?.[dropId] ||
          GameData.MATERIALS?.[dropId] ||
          GameData.SKILL_TOMES?.[dropId] ||
          GameData.COMPANION_CONTRACTS?.[dropId] ||
          (!GameData.EQUIP_TEMPLATES?.[dropId] ? GameData.ITEMS?.[dropId] : null);
        if (!cTpl) return;
        const cleanQty = Math.max(1, Math.floor(Number(qty || 1)));
        if (!player.consumables || typeof player.consumables !== 'object') {
          player.consumables = {};
        }
        const prevQty = Math.max(0, Math.floor(Number(player.consumables[cTpl.id] || 0)));
        const nextQty = Math.min(9999, prevQty + cleanQty);
        const addedQty = Math.max(0, nextQty - prevQty);
        if (addedQty > 0) {
          player.consumables[cTpl.id] = nextQty;
          directLootChanged = true;
          directLootedAnyItem = true;
          state.saveGate?.markDirty?.('ITEM_LOOT');
          PowerSaveManager.recordItemGain(cTpl.name, addedQty);
          HuntingReportTracker.recordMaterialGain(cTpl.name, addedQty);
          actions.log?.(`📦 [${cTpl.name}] ${addedQty}개를 획득했습니다.`, 'drop');
          if (
            cTpl.rarity === 'legend' ||
            cTpl.grade === 'legendary' ||
            cTpl.kind === 'skill_tome' ||
            cTpl.kind === 'companion_contract' ||
            cTpl.id === 'archwyrm_flame_heart' ||
            cTpl.id === 'blessed_scroll' ||
            cTpl.id === 'arcane_leap_scroll'
          ) {
            directRareItemLooted = true;
          }
        }
      }
    });

    if (droppedAnyItem || directLootedAnyItem) {
      SoundEngine.playItemDrop(false);
    } else if (goldAmt > 0) {
      SoundEngine.playGoldDrop();
    }

    if (directLootChanged) {
      actions.flushPriorityNetState?.('pickup');
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      if (directRareItemLooted && !mobTpl.isBoss) {
        const nowLootMs = Date.now();
        if (!state.lastDirectRareLootSaveAt || nowLootMs - state.lastDirectRareLootSaveAt >= 45000) {
          state.lastDirectRareLootSaveAt = nowLootMs;
          actions.saveCurrentCharacter?.(true);
        }
      }
    }

    if (mobTpl.isBoss) {
      player.stats.bossKills = (player.stats.bossKills || 0) + 1;
      if (!legendaryCandidateTpl && Math.random() < 0.75) {
        const classLegendMap = {
          knight: ['sword_judgment', 'sword_hellfire', 'armor_goldplate', 'helm_tomblord'],
          elf: ['bow_abyss', 'sword_hellfire', 'armor_goldplate', 'helm_tomblord'],
          wizard: ['staff_ember', 'sword_hellfire', 'armor_goldplate', 'helm_tomblord'],
          dark: ['dual_thunder', 'sword_judgment', 'armor_goldplate', 'helm_tomblord']
        };
        const pool = classLegendMap[player.classId] || ['sword_hellfire'];
        const chosenId = pool[Math.floor(Math.random() * pool.length)];
        legendaryCandidateTpl = GameData.EQUIP_TEMPLATES[chosenId] || null;
      }

      const bossMsg = `★ [보스 토벌] ${player.nickname}님이 필드 보스 '${mobTpl.name}'를 처치하였습니다! ★`;
      actions.log?.(bossMsg, 'legend');
      if (state.session && !isGmCharacter(player)) {
        StorageService.pushGlobalNotice(state.session.secretCode, bossMsg, 'gold');
      }
      SoundEngine.playEnchantSuccess(8);
      actions.saveCurrentCharacter?.(true);
    }

    return { rewarded: true, legendaryCandidateTpl };
  }

  function handleMonsterDeath(mob, deathOpts = null) {
    const player = state.player;
    const monsters = state.monsters;
    const actorState = state.actorState;
    if (!mob || !player) return;

    const sharedMode = resolveCurrentSharedCombatMode();
    let killId = null;
    if (sharedMode.isHost) {
      if (mob.authoritativeKilled) return;
      const epoch = actions.getOpenFieldHostState?.()?.epoch || 1;
      killId = `${player.mapId}:ep${epoch}:s${mob.slotId ?? 0}:g${mob.spawnSeq ?? 1}`;
      if (!killSettlementGuard.tryClaim(`host_death:${killId}`)) {
        return;
      }
      mob.authoritativeKilled = true;
    }

    if (mob?.patternState) {
      cancelBossTelegraph(mob.patternState);
    }
    actions.clearBossTelegraphs?.(mob?.uid);
    if (Array.isArray(state.activeTelegraphs) && mob?.uid) {
      state.activeTelegraphs = state.activeTelegraphs.filter((t) => t.bossUid !== mob.uid);
    }
    const idx = monsters.indexOf(mob);
    if (idx >= 0) monsters.splice(idx, 1);
    if (actorState.targetMonster === mob) {
      actorState.targetMonster = null;
    }

    if (state.sanctuarySiegeRun?.active && mob?.isSiegeMob) {
      actions.spawnBurstParticles?.(mob.x, mob.y, '#fbbf24', 40);
      onSanctuarySiegeMonsterKilled();
      return;
    }
    if (state.worldBossRun?.active && mob?.isWorldBossMob) {
      actions.spawnBurstParticles?.(mob.x, mob.y, '#fbbf24', 44);
      onWorldBossMonsterKilled(mob);
      return;
    }
    if (mob?.isProofTowerMob || player?.mapId === PROOF_TOWER_MAP_ID) {
      actions.spawnBurstParticles?.(mob.x, mob.y, mob.isProofTowerBoss ? '#fbbf24' : '#f87171', mob.isProofTowerBoss ? 32 : 12);
      onProofTowerMonsterKilled(mob);
      return;
    }
    if (mob?.isAbyssRiftMob || player?.mapId === ABYSS_RIFT_MAP_ID) {
      actions.spawnBurstParticles?.(
        mob.x,
        mob.y,
        mob.isAbyssRiftBoss ? '#fbbf24' : mob.isAbyssRiftMidBoss ? '#c084fc' : '#f87171',
        mob.isAbyssRiftBoss ? 36 : mob.isAbyssRiftMidBoss ? 22 : 12
      );
      onAbyssRiftMonsterKilled(mob);
      return;
    }

    if (mob.isSummonedMinion) {
      actions.spawnBurstParticles?.(mob.x, mob.y, '#a855f7', 10);
      if (
        sharedMode.isHost &&
        (!actions.isLiveRealtimeQuotaGateActive?.() ||
          !actions.hasOtherPeersOnMap ||
          actions.hasOtherPeersOnMap(player.mapId))
      ) {
        actions.broadcastOpenFieldSnapshotIfDue?.(Date.now(), { force: true });
      }
      return;
    }

    for (let i = monsters.length - 1; i >= 0; i--) {
      const m = monsters[i];
      if (m.summonerUid === mob.uid) {
        m.hp = 0;
        if (actorState.targetMonster === m) {
          actorState.targetMonster = null;
        }
        actions.spawnBurstParticles?.(m.x, m.y, '#a855f7', 8);
        monsters.splice(i, 1);
      }
    }

    if (!mob.tpl.isBoss && mob.zoneRef) {
      const baseRespawn = Number(mob.zoneRef.respawnSec ?? 6.5);
      const activePlayers = sharedMode.isHost
        ? Math.max(1, state.net?.PresenceManager?.getOnlineCount?.() || 1)
        : 1;
      const scaledRespawnTimer = calcPopulationScaledRespawnSec({
        baseRespawnSec: baseRespawn,
        activePlayerCount: activePlayers,
        isBoss: false,
        applyJitter: true
      });
      state.respawnQueue.push({
        slotId: Number.isInteger(mob.slotId) ? mob.slotId : undefined,
        zoneIdx: Number.isInteger(mob.zoneIdx) ? mob.zoneIdx : undefined,
        zone: mob.zoneRef,
        timer: scaledRespawnTimer
      });
    }

    let legendaryCandidateTpl = null;
    captureKillContributionSnapshot(mob);
    if (sharedMode.isHost) {
      const selfId = String(state.activeCharacterId || player.id || '').trim();
      const killerId = String(deathOpts?.killerActorId || selfId).trim() || selfId;
      if (
        !actions.isLiveRealtimeQuotaGateActive?.() ||
        !actions.hasOtherPeersOnMap ||
        actions.hasOtherPeersOnMap(player.mapId)
      ) {
        state.net?.RealtimeClient?.sendCombat?.({
          type: 'mob_kill',
          killId,
          map: player.mapId,
          slotId: mob.slotId,
          monsterId: mob.monsterId || mob.tpl.id,
          killerId,
          x: Number(mob.x.toFixed(2)),
          y: Number(mob.y.toFixed(2)),
          isBoss: Boolean(mob.tpl.isBoss),
          ts: Date.now()
        });
      }

      if (killerId === selfId) {
        const res = settleMonsterKillRewardsForSelf(mob.tpl, {
          x: mob.x,
          y: mob.y,
          killId,
          mob
        });
        legendaryCandidateTpl = res?.legendaryCandidateTpl || null;
      }
    } else {
      const res = settleMonsterKillRewardsForSelf(mob.tpl, {
        x: mob.x,
        y: mob.y,
        killId: null,
        mob
      });
      legendaryCandidateTpl = res?.legendaryCandidateTpl || null;
    }

    const curMap = GameData.MAPS[player.mapId];
    if (
      !mob.tpl.isBoss &&
      curMap &&
      !curMap.isSafeZone &&
      curMap.hasBoss !== false &&
      curMap.bossMonsterId &&
      Number(curMap.killsForBoss) > 0
    ) {
      const bossAlive = monsters.some((m) => m.tpl.isBoss);
      if (!bossAlive) {
        state.forestBossKillGauge = (state.forestBossKillGauge || 0) + 1;
        const needed = Number(curMap.killsForBoss);
        if (state.forestBossKillGauge >= needed) {
          state.forestBossKillGauge = 0;
          actions.spawnFieldBoss?.();
        }
      }
    }

    if (legendaryCandidateTpl) {
      tryClaimLegendaryDrop(legendaryCandidateTpl, mob.tpl.id, { x: mob.x, y: mob.y }).catch(() => {});
    }

    if (
      sharedMode.isHost &&
      (!actions.isLiveRealtimeQuotaGateActive?.() ||
        !actions.hasOtherPeersOnMap ||
        actions.hasOtherPeersOnMap(player.mapId))
    ) {
      actions.broadcastOpenFieldSnapshotIfDue?.(Date.now(), { force: true });
    }
  }

  function applyRemoteMobHitOnHost(pkt, nowMs = Date.now()) {
    if (!pkt || pkt.type !== 'mob_hit' || !state.player) {
      return { applied: false, reason: 'INVALID_PACKET' };
    }
    const sharedMode = resolveCurrentSharedCombatMode();
    if (!sharedMode.isHost) {
      return { applied: false, reason: 'NOT_HOST' };
    }
    const normMap = actions.normalizeMapId ? actions.normalizeMapId(pkt.map) : pkt.map;
    if (normMap && normMap !== state.player.mapId) {
      return { applied: false, reason: 'MAP_MISMATCH' };
    }
    const selfId = String(state.activeCharacterId || state.player.id || '').trim();
    const attackerId = String(pkt.attackerId || '').trim();
    if (!attackerId || attackerId === selfId) {
      return { applied: false, reason: 'SELF_OR_EMPTY_ATTACKER' };
    }
    if (pkt.hitId && !remoteHitDedupGuard.tryClaim(String(pkt.hitId))) {
      return { applied: false, reason: 'DUPLICATE_HIT_ID' };
    }

    const slotId = Number(pkt.slotId);
    const mob = (state.monsters || []).find(
      (m) =>
        m &&
        m.hp > 0 &&
        !m.authoritativeKilled &&
        Number.isInteger(m.slotId) &&
        m.slotId === slotId &&
        (!pkt.monsterId || m.monsterId === pkt.monsterId || m.tpl?.id === pkt.monsterId)
    );
    if (!mob) {
      return { applied: false, reason: 'ALREADY_DEAD_OR_MISSING' };
    }

    const maxAllowedSingleHit = Math.max(mob.maxHp * 2, 50000);
    const dmg = Math.max(1, Math.min(maxAllowedSingleHit, Math.floor(Number(pkt.dmg) || 0)));
    const stunSec = Math.max(0, Math.min(5, Number(pkt.stunSec) || 0));
    const bindSec = Math.max(0, Math.min(8, Number(pkt.bindSec) || 0));

    recordMonsterThreat(mob, {
      attackerId,
      damage: dmg,
      isStun: stunSec > 0,
      isCounter: Boolean(pkt.counter),
      nowMs
    });

    mob.provoked = true;
    const remotePeer = RemotePlayers.getPeerMetadata?.(attackerId);
    recordEntityVisualHit(
      mob,
      remotePeer?.x ?? mob.x,
      remotePeer?.y ?? mob.y,
      mob.x,
      mob.y,
      {
        isCrit: Boolean(pkt.crit),
        isStun: stunSec > 0
      }
    );
    if (
      !state.powerSaveActive &&
      !PowerSaveManager.isPowerSaveActive() &&
      isWithinAoiRadius(state.player, mob, AOI_RADIUS_TILES)
    ) {
      actions.emitSignatureVfx?.({
        classId: remotePeer?.classId || 'knight',
        skillId: stunSec > 0 ? 'shock_stun' : bindSec > 0 ? 'bind_arrow' : '',
        fromWx: remotePeer?.x ?? mob.x,
        fromWy: remotePeer?.y ?? mob.y,
        wx: mob.x,
        wy: mob.y,
        isCrit: Boolean(pkt.crit),
        stunDurationSec: stunSec,
        lightweight: true
      });
    }
    if (stunSec > 0 || !mob.targetActorId || mob.aiState === 'idle' || mob.aiState === 'patrol') {
      if (mob.aiState === 'idle' || mob.aiState === 'patrol') {
        mob.aiState = 'chase';
      }
      if (stunSec > 0 || !mob.targetActorId) {
        mob.targetActorId = attackerId;
      }
    }

    const label = pkt.crit ? `${dmg}!` : `${dmg}`;
    actions.addFloatingText?.(mob.x, mob.y, label, pkt.crit ? 'crit' : 'normal', null, {
      source: 'remote',
      isSkill: Boolean(pkt.skill),
      isCrit: Boolean(pkt.crit),
      isStatus: false
    });

    mob.hp = Math.max(0, mob.hp - dmg);

    if (mob.hp > 0) {
      if (stunSec > 0) {
        mob.stunTimer = Math.max(mob.stunTimer || 0, stunSec);
        actions.addFloatingText?.(mob.x, mob.y - 0.3, '기절!', 'crit', null, {
          source: 'remote',
          isStatus: true
        });
      }
      if (bindSec > 0) {
        const bindDebuff = resolveBindArrowDebuff({
          bindDuration: bindSec,
          slowRatio: Number(pkt.slowRatio) || 0.35,
          isBoss: Boolean(mob.tpl?.isBoss)
        });
        mob.bindTimer = Math.max(mob.bindTimer || 0, bindDebuff.durationSec);
        mob.bindSlowRatio = Math.max(mob.bindSlowRatio || 0, bindDebuff.slowRatio);
        actions.addFloatingText?.(mob.x, mob.y - 0.3, '속박!', 'crit', null, {
          source: 'remote',
          isStatus: true
        });
      }
    }

    let killed = false;
    if (mob.hp <= 0) {
      killed = true;
      handleMonsterDeath(mob, { killerActorId: attackerId });
    }

    return {
      applied: true,
      killed,
      damage: dmg,
      remainHp: mob.hp,
      targetActorId: mob.targetActorId,
      firstAttackerId: mob.firstAttackerId
    };
  }

  function applyRemoteMobHitBatchOnHost(pkt, nowMs = Date.now()) {
    const entries = decodeMobHitBatchPacket(pkt);
    if (entries.length === 0) {
      return { applied: false, count: 0, killedCount: 0, reason: 'EMPTY_OR_INVALID_BATCH' };
    }
    let appliedCount = 0;
    let killedCount = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const res = applyRemoteMobHitOnHost(entries[i], nowMs);
      if (res.applied) {
        appliedCount += 1;
        if (res.killed) killedCount += 1;
      }
    }
    return {
      applied: appliedCount > 0,
      count: appliedCount,
      killedCount
    };
  }

  function applyIncomingMobKillPacket(pkt) {
    if (!pkt || pkt.type !== 'mob_kill' || !state.player) {
      return { applied: false, reason: 'INVALID_PACKET' };
    }
    const normMap = actions.normalizeMapId ? actions.normalizeMapId(pkt.map) : pkt.map;
    if (normMap && normMap !== state.player.mapId) {
      return { applied: false, reason: 'MAP_MISMATCH' };
    }
    const curMap = GameData.MAPS[state.player.mapId];
    if (!curMap || curMap.isSafeZone || curMap.monsterSyncMode === 'local') {
      return { applied: false, reason: 'NOT_SHARED_MAP' };
    }

    const slotId = Number(pkt.slotId);
    const idx = (state.monsters || []).findIndex(
      (m) => m && Number.isInteger(m.slotId) && m.slotId === slotId
    );
    let victimRef = null;
    if (idx >= 0) {
      const victim = state.monsters[idx];
      victimRef = victim;
      victim.hp = 0;
      if (victim.patternState) cancelBossTelegraph(victim.patternState);
      actions.clearBossTelegraphs?.(victim.uid);
      if (state.actorState?.targetMonster === victim) {
        state.actorState.targetMonster = null;
      }
      state.monsters.splice(idx, 1);
    }

    const selfId = String(state.activeCharacterId || state.player.id || '').trim();
    const killerId = String(pkt.killerId || '').trim();
    let rewarded = false;
    if (selfId && killerId === selfId) {
      if (victimRef) captureKillContributionSnapshot(victimRef);
      const tpl = GameData.MONSTERS[pkt.monsterId];
      if (tpl) {
        const res = settleMonsterKillRewardsForSelf(tpl, {
          x: Number(pkt.x),
          y: Number(pkt.y),
          killId: pkt.killId,
          mob: victimRef
        });
        rewarded = Boolean(res?.rewarded);
        if (res?.legendaryCandidateTpl) {
          tryClaimLegendaryDrop(res.legendaryCandidateTpl, tpl.id).catch(() => {});
        }
      }
    }

    return { applied: true, rewarded };
  }

  function applyIncomingPartyExpSyncPacket(pkt) {
    if (!pkt || pkt.domain !== 'party_exp' || !state.player) return false;
    const myPartyId = state.socialState?.party?.id;
    if (!myPartyId || !pkt.partyId || String(myPartyId) !== String(pkt.partyId)) return false;
    const selfId = resolveSelfCharacterId();
    if (selfId && pkt.fromId && String(pkt.fromId) === selfId) return false;

    let share = 0;
    if (Array.isArray(pkt.distributions) && selfId) {
      const mine = pkt.distributions.find((d) => d && String(d.character_id) === selfId);
      if (!mine || mine.active === false) return false;
      share = Math.floor(Number(mine.exp_share ?? mine.gained_exp ?? 0) || 0);
    } else {
      share = Math.floor(Number(pkt.shareExp) || 0);
    }
    if (!(share > 0)) return false;
    const dedupKey = `pexp:${pkt.batchId || `${pkt.fromId}_${pkt.ts}`}`;
    if (!killSettlementGuard.tryClaim(dedupKey)) return false;
    grantExp(share, pkt.label || '파티 협공');
    return true;
  }

  function grantExp(amount, mobName) {
    const player = state.player;
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    if (isMaxLevel(player.level)) {
      player.level = MAX_LEVEL;
      player.exp = 0;
      player.expPct = 100;
      if (gain > 0) {
        const ov = addAncientRelicOverflowExp(player.ancientRelic, gain, MAX_LEVEL);
        player.ancientRelic = ov.state;
        PowerSaveManager.recordExpGain(gain);
        HuntingReportTracker.recordExpGain(gain);
        actions.log?.(
          `${mobName} 처치! 만렙 유물 초과 경험치 +${gain.toLocaleString()} 적립 (가용 ${ov.state.availableExp.toLocaleString()} EXP)`,
          'exp'
        );
      } else {
        actions.log?.(`${mobName} 처치! (최고 레벨 Lv.${MAX_LEVEL} MAX 달성 상태)`, 'exp');
      }
      return;
    }

    player.exp = Math.max(0, Math.floor((player.exp || 0) + gain));
    PowerSaveManager.recordExpGain(gain);
    HuntingReportTracker.recordExpGain(gain);
    let needed = calcExpNeeded(player.level);
    actions.log?.(`${mobName} 처치! 경험치 +${gain.toLocaleString()} 획득`, 'exp');

    while (!isMaxLevel(player.level) && player.exp >= needed) {
      player.exp -= needed;
      player.level = Math.min(MAX_LEVEL, player.level + 1);
      HuntingReportTracker.recordLevelUp(1);
      recalcStats();
      player.hp = state.derivedStats.maxHp;
      player.mp = state.derivedStats.maxMp;

      SoundEngine.playLevelUp();
      actions.triggerScreenFlash?.('rgba(250, 204, 21, 1)', 0.25);
      actions.spawnBurstParticles?.(player.x, player.y, '#fde047', 28);
      actions.addFloatingText?.(player.x, player.y - 0.3, `LEVEL UP! Lv.${player.level}`, 'crit');
      actions.log?.(`★ 축하합니다! 레벨 ${player.level} 달성! 최대 HP/MP와 공격력이 상승했습니다.`, 'enchant-ok');
      if (state.activeCharacterId) {
        state.net?.PresenceManager?.updateState(actions.buildPresenceProfile?.());
        emitRealtimeFx(
          {
            id: state.activeCharacterId,
            type: 'burst',
            map: player.mapId,
            x: Number(player.x.toFixed(2)),
            y: Number(player.y.toFixed(2)),
            color: '#fde047'
          },
          { force: true }
        );
      }

      if (isMaxLevel(player.level)) {
        const leftoverExp = Math.max(0, Math.floor(Number(player.exp) || 0));
        if (leftoverExp > 0) {
          player.ancientRelic = addAncientRelicOverflowExp(
            player.ancientRelic,
            leftoverExp,
            MAX_LEVEL
          ).state;
        }
        player.exp = 0;
        break;
      }
      needed = calcExpNeeded(player.level);
    }

    player.expPct = isMaxLevel(player.level)
      ? 100
      : Number(Math.min(100, (player.exp / Math.max(1, needed)) * 100).toFixed(2));
  }

  function useQuickslot(slotNum) {
    if (!state.player) return;
    const slotMap = {
      1: 'red_potion',
      2: 'conc_potion',
      3: resolvePreferredScrollId({ consumables: state.player.consumables, kind: 'leap' }),
      4: resolvePreferredScrollId({ consumables: state.player.consumables, kind: 'return' }),
      5: 'weapon_scroll',
      6: 'armor_scroll',
      7: 'haste_potion'
    };

    if (slotNum === 8) {
      if (Array.isArray(state.player.skillQuickslots)) {
        const sid = state.player.skillQuickslots[0];
        return sid ? useClassSkill(sid, { enforceUnlockLevel: true }) : { ok: false, code: 'EMPTY_SLOT' };
      }
      return usePrimarySkill();
    }
    if (slotNum === 9 || slotNum === 'q' || slotNum === 'Q') {
      if (Array.isArray(state.player.skillQuickslots)) {
        const sid = state.player.skillQuickslots[1];
        return sid ? useClassSkill(sid, { enforceUnlockLevel: true }) : { ok: false, code: 'EMPTY_SLOT' };
      }
      return useSecondarySkill();
    }
    if (slotNum === 10 || slotNum === 0) {
      if (Array.isArray(state.player.skillQuickslots)) {
        const sid = state.player.skillQuickslots[2];
        return sid ? useClassSkill(sid, { enforceUnlockLevel: true }) : { ok: false, code: 'EMPTY_SLOT' };
      }
      return { ok: false, code: 'EMPTY_SLOT' };
    }

    const itemId = slotMap[slotNum];
    if (!itemId) return;

    if (itemId === 'weapon_scroll' || itemId === 'armor_scroll') {
      state.callbacks?.onOpenModal?.('enchant_select', itemId);
    } else {
      useConsumableItem(itemId, false);
    }
  }

  function resetStuckWatchdogAfterJump(player) {
    if (!state.stuckWatchdog || !player) return;
    state.stuckWatchdog.anchorX = player.x;
    state.stuckWatchdog.anchorY = player.y;
    state.stuckWatchdog.timer = 0;
    state.stuckWatchdog.collisionTicks = 0;
    state.stuckWatchdog.strikes = 0;
    if (state.stuckWatchdog.detour) {
      state.stuckWatchdog.detour.sign = 0;
      state.stuckWatchdog.detour.prop = null;
      state.stuckWatchdog.detour.timer = 0;
      state.stuckWatchdog.detour.hitStreak = 0;
    }
    if (state.evasionState) {
      state.evasionState.active = false;
      state.evasionState.telegraphId = null;
      state.evasionState.chosenSide = 0;
    }
  }

  function transitionToWhisperIsleReturn({ itemId, tpl, isAuto = false, crisisReason = null }) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    const prevMap = GameData.MAPS[player.mapId];
    const originMapId = prevMap?.id || player.mapId;
    const originMapName = prevMap?.name || player.mapId;
    const destMap = GameData.MAPS.whisper_isle;
    const wasAuto = Boolean(actorState.autoHunt);

    if (wasAuto || isAuto) {
      actorState.autoHunt = false;
      actorState.autoSafeStandby = true;
      PowerSaveManager.setAutoHuntActive(false);
    }
    if (isAuto) {
      const hpPct = Math.round(
        (Math.max(0, Number(player.hp) || 0) / Math.max(1, Number(derivedStats?.maxHp) || 1)) * 100
      );
      const record = PowerSaveManager.recordEmergencyReturn({
        itemId,
        itemName: tpl?.name || '속삭임 귀환 서',
        fromMapId: originMapId,
        fromMapName: originMapName,
        toMapId: destMap?.id || 'whisper_isle',
        toMapName: destMap?.name || '속삭임 섬',
        reason: crisisReason || 'CRISIS_HP',
        hpPct
      });
      actorState.lastEmergencyReturn = record;
      HuntingReportTracker.recordEmergencyReturn({
        fromMapName: originMapName,
        reason: crisisReason || 'CRISIS_HP'
      });
      if (!Array.isArray(state.recentEmergencyReturnTimestamps)) {
        state.recentEmergencyReturnTimestamps = [];
      }
      state.recentEmergencyReturnTimestamps.push(Date.now());
      if (state.recentEmergencyReturnTimestamps.length > 10) {
        state.recentEmergencyReturnTimestamps.shift();
      }
    }

    actorState.targetMonster = null;
    actorState.moveTarget = null;
    actorState.interactTarget = null;
    cancelPendingCombatActions({ resetMotion: true });
    SoundEngine.playTeleport();
    actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.gold_legend, 16);
    actions.triggerScreenFlash?.(VALTRA_PALETTE_BY_KEY.holy_ivory, 0.24);
    actions.enterMap?.('whisper_isle', destMap?.spawnX, destMap?.spawnY);
    state.saveGate?.markDirty?.('MAP_RETURN');
    actions.saveCurrentCharacter?.(true);

    if (isAuto && player.autoSettings?.autoRestockEnabled === true) {
      void executeAutoRestockAndResume({
        originMapId,
        crisisReason: crisisReason || 'CRISIS_HP',
        manualOnly: false
      });
    }
  }

  function useConsumableItem(itemId, isAuto = false, extraOpts = null) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (!player) return false;
    const count = player.consumables[itemId] || 0;
    const tpl = GameData.CONSUMABLES[itemId];
    if (!tpl) return false;

    if (tpl.slot === 'material' || tpl.kind === 'material') {
      if (!isAuto) {
        actions.log?.(
          `⚒ [${tpl.name}] 속삭임 섬 대장장이 철루의 [제작 공방] 또는 고강화 촉매로 사용하는 재료입니다.`,
          'info'
        );
      }
      return false;
    }

    if (tpl.kind === 'skill_tome') {
      if (!isAuto && typeof actions.learnSkillTome === 'function') {
        actions.learnSkillTome(itemId);
      }
      return false;
    }

    if (tpl.kind === 'companion_contract') {
      if (!isAuto) {
        void unlockCompanionContract(itemId);
      }
      return false;
    }

    if (itemId === IDENTIFY_SCROLL_ITEM_ID) {
      if (!isAuto) {
        state.callbacks?.onOpenModal?.('inventory');
        actions.log?.(
          '🔍 [감정 주문서] 장비 가방에서 [미감정] 영웅·전설 장비를 선택한 뒤 [🔍 감정하기] 버튼을 눌러주세요.',
          'info'
        );
      }
      return false;
    }

    if (itemId === SOUL_BOND_STONE_ID || tpl.kind === 'companion_fuel') {
      const sumRes = summonActiveCompanion({ isAuto });
      return Boolean(sumRes?.ok);
    }

    if (itemId === HASTE_STAGE1_ITEM_ID || HASTE_STAGE2_SPECS[itemId]) {
      const hasteEval = evaluateHasteItemUse({
        classId: player.classId,
        itemId,
        stock: count,
        isDead: player.hp <= 0
      });
      if (!hasteEval.ok) {
        if (!isAuto) {
          actions.log?.(`⚠ ${hasteEval.reason}`, 'warn');
        }
        return false;
      }
      if (!player.buffs || typeof player.buffs !== 'object') {
        player.buffs = { hasteRemainSec: 0 };
      }
      player.consumables[itemId] = hasteEval.nextStock;
      const dur = Math.max(1, Number(tpl.duration) || hasteEval.durationSec);
      if (hasteEval.stage === 1) {
        player.buffs.hasteStage1RemainSec = dur;
      } else {
        player.buffs.hasteStage2ItemId = itemId;
        player.buffs.hasteStage2RemainSec = dur;
      }
      player.activeTempoBuffs = buildActiveTempoBuffsPayload(player);
      recalcStats();
      SoundEngine.playPotionDrink?.();
      if (!isAuto) {
        const fxColor =
          hasteEval.stage === 1
            ? VALTRA_PALETTE_BY_KEY.venom_emerald
            : player.classId === 'elf'
              ? VALTRA_PALETTE_BY_KEY.venom_emerald
              : player.classId === 'wizard'
                ? VALTRA_PALETTE_BY_KEY.arcane_azure
                : VALTRA_PALETTE_BY_KEY.blood_scarlet;
        actions.spawnBurstParticles?.(player.x, player.y, fxColor, 16);
      }
      actions.addFloatingText?.(
        player.x,
        player.y - 0.18,
        hasteEval.stage === 1 ? '1단 가속!' : '2단 가속!',
        'crit'
      );
      actions.log?.(
        isAuto
          ? `⚡ [자동 가속] [${tpl.name}]을(를) 자동 복용하여 ${hasteEval.stage}단 가속을 갱신했습니다! (${dur}초)`
          : `⚡ [${tpl.name}] ${hasteEval.stage}단 가속 발동! (${dur}초 · 현재 공속 배율 ${state.derivedStats.tempoModifiers?.speedMultiplier?.toFixed(2) || '1.00'}x)`,
        'drop'
      );
      state.saveGate?.markDirty?.('TEMPO_HASTE');
      syncPresenceCompanionNow();
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return true;
    }

    if (itemId === FORM_IMPRINT_SCROLL_ID || itemId === 'poly_scroll') {
      const formRes = applyTacticalForm(extraOpts?.preferredFormId ?? null, {
        isAuto,
        preferredScrollId: itemId
      });
      return Boolean(formRes?.ok);
    }

    if (itemId === WHISPER_RETURN_SCROLL_ID) {
      const whisperStock = Math.max(0, Math.floor(Number(player.consumables?.[WHISPER_RETURN_SCROLL_ID]) || 0));
      const legacyRetStock = Math.max(0, Math.floor(Number(player.consumables?.return_scroll) || 0));
      const combinedRetStock = whisperStock + legacyRetStock;
      const curMap = GameData.MAPS[player.mapId];
      const evalRes = evaluateWhisperReturnScroll({
        currentMap: curMap,
        targetMap: GameData.MAPS.whisper_isle,
        stock: combinedRetStock,
        isDead: player.hp <= 0
      });
      if (!evalRes.ok) {
        if (evalRes.code === MOVEMENT_SCROLL_REJECT_CODES.ALREADY_IN_SAFE_ZONE) {
          if (!isAuto) {
            actions.addFloatingText?.(player.x, player.y - 0.2, '안전지대 보호', 'heal');
            actions.log?.(
              `🛡 [${tpl.name}] 이미 안전지대(속삭임 섬)에 머무르고 있어 수량이 차감되지 않습니다.`,
              'info'
            );
          }
        } else if (evalRes.code === MOVEMENT_SCROLL_REJECT_CODES.OUT_OF_STOCK && !isAuto) {
          actions.log?.(`[${tpl.name}] 수량이 부족합니다. 상점에서 구매할 수 있습니다.`, 'warn');
        }
        return false;
      }

      if (whisperStock > 0) {
        player.consumables[WHISPER_RETURN_SCROLL_ID] = whisperStock - 1;
      } else {
        player.consumables.return_scroll = Math.max(0, legacyRetStock - 1);
      }
      if (state.sanctuarySiegeRun?.active) {
        Promise.resolve(finishSanctuarySiege('FORFEIT')).catch(() => {});
        state.callbacks?.onInventoryChanged?.();
        return true;
      }
      if (state.worldBossRun?.active) {
        Promise.resolve(finishWorldBossStrike('FORFEIT')).catch(() => {});
        state.callbacks?.onInventoryChanged?.();
        return true;
      }
      if (player.mapId === PROOF_TOWER_MAP_ID || state.proofTowerRun?.active) {
        failActiveProofTowerRun('FORFEIT');
        state.callbacks?.onInventoryChanged?.();
        return true;
      }
      if (player.mapId === ABYSS_RIFT_MAP_ID || state.abyssRiftRun?.active) {
        failActiveAbyssRiftRaid('FORFEIT');
        state.callbacks?.onInventoryChanged?.();
        return true;
      }
      transitionToWhisperIsleReturn({
        itemId,
        tpl,
        isAuto,
        crisisReason: extraOpts?.crisisReason || null
      });
      if (!isAuto) {
        actions.log?.(
          `📜 [${tpl.name}] 성소의 인도를 받아 속삭임 섬 안전지대로 즉시 귀환했습니다.`,
          'exp'
        );
      }
      state.callbacks?.onInventoryChanged?.();
      return true;
    }

    if (itemId === RANDOM_LEAP_SCROLL_ID) {
      const leapStock = Math.max(0, Math.floor(Number(player.consumables?.[RANDOM_LEAP_SCROLL_ID]) || 0));
      const legacyTpStock = Math.max(0, Math.floor(Number(player.consumables?.teleport_scroll) || 0));
      const combinedLeapStock = leapStock + legacyTpStock;
      const map = GameData.MAPS[player.mapId];
      const evalRes = evaluateRandomLeapScroll({
        map,
        fromX: player.x,
        fromY: player.y,
        stock: combinedLeapStock,
        cooldownRemainSec: actorState.leapScrollCd || 0,
        isDead: player.hp <= 0,
        rng: typeof extraOpts?.rng === 'function' ? extraOpts.rng : Math.random,
        isBlockedFn:
          typeof actions.isBlockedByProp === 'function'
            ? (wx, wy, rad) => Boolean(actions.isBlockedByProp(map, wx, wy, rad))
            : null
      });
      if (!evalRes.ok) {
        if (evalRes.code === MOVEMENT_SCROLL_REJECT_CODES.OUT_OF_STOCK && !isAuto) {
          actions.log?.(`[${tpl.name}] 수량이 부족합니다. 상점에서 구매할 수 있습니다.`, 'warn');
        } else if (evalRes.code === MOVEMENT_SCROLL_REJECT_CODES.COOLDOWN_ACTIVE && !isAuto) {
          emitCastFeedback(
            'LEAP_SCROLL_CD',
            `⏳ [${tpl.name}] 재사용 대기 중입니다. (${evalRes.cooldownRemainSec.toFixed(1)}초 남음)`,
            'info'
          );
        } else if (evalRes.code === MOVEMENT_SCROLL_REJECT_CODES.NO_VALID_DESTINATION && !isAuto) {
          actions.log?.(`⚠ [${tpl.name}] 도약 가능한 안전 보행 타일을 찾지 못했습니다.`, 'warn');
        }
        return false;
      }

      const oldX = player.x;
      const oldY = player.y;
      if (leapStock > 0) {
        player.consumables[RANDOM_LEAP_SCROLL_ID] = leapStock - 1;
      } else {
        player.consumables.teleport_scroll = Math.max(0, legacyTpStock - 1);
      }
      actorState.leapScrollCd = evalRes.cooldownSec;

      state.groundEffects?.push({
        type: 'arcane_leap_ring',
        x: oldX,
        y: oldY,
        radius: 1.05,
        life: 0.32,
        maxLife: 0.32,
        outerColor: VALTRA_PALETTE_BY_KEY.arcane_violet,
        innerColor: VALTRA_PALETTE_BY_KEY.arcane_azure
      });
      actions.spawnBurstParticles?.(oldX, oldY, VALTRA_PALETTE_BY_KEY.arcane_violet, 14);

      player.x = evalRes.toX;
      player.y = evalRes.toY;
      actions.ensurePlayerUnstuck?.(map);

      actorState.moveTarget = null;
      actorState.targetMonster = null;
      actorState.interactTarget = null;
      resetStuckWatchdogAfterJump(player);
      cancelPendingCombatActions({ resetMotion: true });

      if (typeof SoundEngine.playArcaneLeap === 'function') {
        SoundEngine.playArcaneLeap();
      } else {
        SoundEngine.playTeleport();
      }

      state.groundEffects?.push({
        type: 'arcane_leap_ring',
        x: player.x,
        y: player.y,
        radius: 1.2,
        life: 0.38,
        maxLife: 0.38,
        outerColor: VALTRA_PALETTE_BY_KEY.arcane_azure,
        innerColor: VALTRA_PALETTE_BY_KEY.holy_ivory
      });
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.arcane_azure, 18);
      actions.triggerScreenFlash?.(VALTRA_PALETTE_BY_KEY.arcane_azure, 0.18);

      state.saveGate?.markDirty?.('RANDOM_LEAP');
      actions.flushPriorityNetState?.('leap', { anim: 'idle', snap: true });
      if (state.activeCharacterId) {
        emitRealtimeFx(
          {
            id: state.activeCharacterId,
            type: 'burst',
            map: player.mapId,
            x: Number(player.x.toFixed(2)),
            y: Number(player.y.toFixed(2)),
            color: VALTRA_PALETTE_BY_KEY.arcane_azure
          },
          { force: true }
        );
      }
      actions.log?.(
        isAuto
          ? `⚡ [위기 무작위 도약] 위험을 피해 ${evalRes.distance.toFixed(1)}타일 거리로 비전 도약했습니다!`
          : `⚡ [${tpl.name}] 비전 균열을 넘어 ${evalRes.distance.toFixed(1)}타일 거리로 도약했습니다!`,
        'exp'
      );
      state.callbacks?.onInventoryChanged?.();
      return true;
    }

    const effectiveLegacyFallbackCount =
      itemId === 'teleport_scroll'
        ? count + Math.max(0, Math.floor(Number(player.consumables?.[RANDOM_LEAP_SCROLL_ID]) || 0))
        : itemId === 'return_scroll'
          ? count + Math.max(0, Math.floor(Number(player.consumables?.[WHISPER_RETURN_SCROLL_ID]) || 0))
          : count;
    if (effectiveLegacyFallbackCount <= 0) {
      if (!isAuto) actions.log?.(`[${tpl.name}] 수량이 부족합니다. 상점에서 구매할 수 있습니다.`, 'warn');
      return false;
    }

    if (itemId === 'red_potion' || itemId === 'conc_potion') {
      if (actorState.potionCd > 0) return false;
      player.consumables[itemId] -= 1;
      actorState.potionCd = 0.55;
      const rawHeal = calcPotionHealAmount(
        tpl.healHp,
        derivedStats?.talentModifiers,
        player.alignment
      );
      const deepPotionMods = getActiveProofTowerDeepModifiers();
      const heal =
        deepPotionMods && Number(deepPotionMods.potionHealMult || 1) !== 1
          ? Math.max(1, Math.round(rawHeal * Number(deepPotionMods.potionHealMult)))
          : rawHeal;
      player.hp = Math.min(derivedStats.maxHp, player.hp + heal);
      SoundEngine.playPotionDrink();
      actions.spawnBurstParticles?.(player.x, player.y, '#f87171', 8);
      actions.addFloatingText?.(player.x, player.y, `+${heal}`, 'heal');
      if (!isAuto) actions.log?.(`[${tpl.name}]을(를) 복용하여 HP +${heal} 회복했습니다.`, 'info');
    } else if (itemId === 'haste_potion') {
      player.consumables[itemId] -= 1;
      player.buffs.hasteRemainSec = tpl.duration;
      recalcStats();
      SoundEngine.playPotionDrink();
      if (!isAuto) {
        actions.spawnBurstParticles?.(player.x, player.y, '#4ade80', 16);
      }
      actions.log?.(
        isAuto
          ? `[자동 버프] 속도 향상 물약을 자동 사용하여 가속 효과를 갱신했습니다! (${tpl.duration}초)`
          : `[속도 향상 물약] 몸이 가벼워지며 공격속도와 이동속도가 빨라집니다! (${tpl.duration}초)`,
        'drop'
      );
    } else if (itemId === 'teleport_scroll') {
      if ((player.consumables.teleport_scroll || 0) > 0) {
        player.consumables.teleport_scroll -= 1;
      } else {
        player.consumables[RANDOM_LEAP_SCROLL_ID] = Math.max(
          0,
          (player.consumables[RANDOM_LEAP_SCROLL_ID] || 0) - 1
        );
      }
      const map = GameData.MAPS[player.mapId];
      const pos = actions.findWalkablePointNear
        ? actions.findWalkablePointNear(map, map.size * 0.5, map.size * 0.5, map.size * 0.36)
        : { x: map.spawnX, y: map.spawnY };
      SoundEngine.playTeleport();
      actions.spawnBurstParticles?.(player.x, player.y, '#93c5fd', 14);
      player.x = pos.x;
      player.y = pos.y;
      actions.ensurePlayerUnstuck?.(map);
      actorState.moveTarget = null;
      actorState.targetMonster = null;
      actorState.interactTarget = null;
      resetStuckWatchdogAfterJump(player);
      cancelPendingCombatActions({ resetMotion: true });
      state.saveGate?.markDirty?.('TELEPORT_SCROLL');
      actions.flushPriorityNetState?.('map_change', { anim: 'idle', snap: true });
      actions.triggerScreenFlash?.('rgba(147, 197, 253, 1)', 0.22);
      actions.spawnBurstParticles?.(player.x, player.y, '#93c5fd', 18);
      actions.log?.('[무작위 도약 서] 공간이 일그러지며 새로운 위치로 도약했습니다.', 'exp');
    } else if (itemId === 'return_scroll') {
      if ((player.consumables.return_scroll || 0) > 0) {
        player.consumables.return_scroll -= 1;
      } else {
        player.consumables[WHISPER_RETURN_SCROLL_ID] = Math.max(
          0,
          (player.consumables[WHISPER_RETURN_SCROLL_ID] || 0) - 1
        );
      }
      if (state.sanctuarySiegeRun?.active) {
        Promise.resolve(finishSanctuarySiege('FORFEIT')).catch(() => {});
        state.callbacks?.onInventoryChanged?.();
        return true;
      }
      if (state.worldBossRun?.active) {
        Promise.resolve(finishWorldBossStrike('FORFEIT')).catch(() => {});
        state.callbacks?.onInventoryChanged?.();
        return true;
      }
      if (player.mapId === PROOF_TOWER_MAP_ID || state.proofTowerRun?.active) {
        failActiveProofTowerRun('FORFEIT');
        state.callbacks?.onInventoryChanged?.();
        return true;
      }
      if (player.mapId === ABYSS_RIFT_MAP_ID || state.abyssRiftRun?.active) {
        failActiveAbyssRiftRaid('FORFEIT');
        state.callbacks?.onInventoryChanged?.();
        return true;
      }
      transitionToWhisperIsleReturn({
        itemId,
        tpl,
        isAuto,
        crisisReason: extraOpts?.crisisReason || null
      });
    }

    state.callbacks?.onInventoryChanged?.();
    return true;
  }

  function performEnchant(scrollId, equipUid, customRng = Math.random, options = null) {
    const player = state.player;
    const scrollTpl = GameData.CONSUMABLES[scrollId];
    const isDirectLeapScroll = scrollId === ARCANE_LEAP_SCROLL_ID;
    if (
      !scrollTpl ||
      (scrollTpl.kind !== 'scroll_enchant' && scrollTpl.kind !== 'scroll_leap_enchant')
    ) {
      return { ok: false, code: 'INVALID_SCROLL', msg: '유효하지 않은 강화 두루마리입니다.' };
    }
    if ((player.consumables[scrollId] || 0) <= 0) {
      return { ok: false, code: 'NO_SCROLL', msg: `[${scrollTpl.name}]이(가) 부족합니다.` };
    }

    let targetItem = null;
    let equippedSlot = null;
    let bagIndex = -1;

    Object.entries(player.equipment || {}).forEach(([slot, eq]) => {
      if (eq && eq.uid === equipUid) {
        targetItem = eq;
        equippedSlot = slot;
      }
    });

    if (!targetItem) {
      bagIndex = player.bagEquips.findIndex((eq) => eq.uid === equipUid);
      if (bagIndex >= 0) targetItem = player.bagEquips[bagIndex];
    }

    if (!targetItem) {
      return { ok: false, code: 'NO_TARGET', msg: '강화할 대상 장비를 찾을 수 없습니다.' };
    }

    if (!isEquipIdentified(targetItem)) {
      const unidMsg = '🔍 미감정 장비는 [감정 주문서]로 감정을 완료한 뒤 강화할 수 있습니다.';
      actions.log?.(`⚠ ${unidMsg}`, 'warn');
      return { ok: false, code: 'UNIDENTIFIED_EQUIP', msg: unidMsg };
    }

    if (isEquipLocked(targetItem)) {
      const lockMsg = '🔒 잠금 보호 중인 장비는 강화할 수 없습니다. 잠금을 먼저 해제해주세요.';
      actions.log?.(`⚠ ${lockMsg}`, 'warn');
      return { ok: false, code: 'ITEM_LOCKED', msg: lockMsg };
    }

    if (
      !isDirectLeapScroll &&
      scrollTpl.enchantTarget !== 'any' &&
      scrollTpl.enchantTarget !== targetItem.equipCategory
    ) {
      return {
        ok: false,
        code: 'WRONG_CATEGORY',
        msg: scrollTpl.enchantTarget === 'weapon'
          ? '무기 강화 두루마리는 무기에만 사용할 수 있습니다.'
          : '방어구 강화 두루마리는 방어구에만 사용할 수 있습니다.'
      };
    }

    const equipTpl = GameData.EQUIP_TEMPLATES[targetItem.templateId || targetItem.itemId] || null;
    const oldEnchant = Math.max(0, Math.floor(Number(targetItem.enchant) || 0));
    const isBlessed = Boolean(scrollTpl.blessed);
    const maxEnhance = Number(equipTpl?.maxEnhance) || MAX_ENHANCE_LEVEL;
    const isVolatile = Boolean(targetItem.volatile ?? equipTpl?.volatile);
    const effectiveSafeEnhance = resolveEffectiveSafeEnhance(
      equipTpl || targetItem,
      targetItem.equipCategory
    );
    const snapItemMeta = {
      itemName: targetItem.name || equipTpl?.name || '장비',
      templateId: targetItem.templateId || targetItem.itemId || '',
      equipCategory: targetItem.equipCategory || equipTpl?.equipCategory || 'weapon',
      rarity: targetItem.rarity || equipTpl?.rarity || 'common',
      iconKey: targetItem.iconType || equipTpl?.iconType || equipTpl?.sprite || 'sword',
      affixId: targetItem.affixId || null
    };

    if (oldEnchant >= maxEnhance) {
      return {
        ok: false,
        code: 'MAX_ENHANCE_REACHED',
        maxEnhance,
        msg: `[+${oldEnchant} ${targetItem.name}]은(는) 이미 최대 강화 상한(+${maxEnhance})에 도달했습니다.`
      };
    }

    const opts = options && typeof options === 'object' ? options : null;
    const useLeapScroll = Boolean(isDirectLeapScroll || opts?.useLeapScroll);
    const leapScrollStock = Math.max(
      0,
      Math.floor(Number(player.consumables?.[ARCANE_LEAP_SCROLL_ID] || 0))
    );
    if (useLeapScroll && leapScrollStock < 1) {
      const leapName =
        GameData.CONSUMABLES?.[ARCANE_LEAP_SCROLL_ID]?.name || '비전 도약 강화 서';
      const leapMsg = `[${leapName}] 수량이 부족하여 +2 도약 강화를 시도할 수 없습니다. (보유: 0개)`;
      actions.log?.(`⚠ ${leapMsg}`, 'warn');
      return {
        ok: false,
        code: 'NO_LEAP_SCROLL',
        leapScrollItemId: ARCANE_LEAP_SCROLL_ID,
        availableQty: leapScrollStock,
        msg: leapMsg
      };
    }
    const tierMetaPre = getEnchantTierMeta(
      targetItem.equipCategory,
      oldEnchant,
      maxEnhance,
      ENHANCE_RULES,
      { volatile: isVolatile, safeEnhance: effectiveSafeEnhance }
    );
    const protectWithCatalyst = Boolean(
      opts?.protectWithCatalyst && tierMetaPre.onFail === 'destroy'
    );
    const preCatalyst = evaluateEnchantCatalyst({
      currentEnchant: oldEnchant,
      maxEnhance,
      useCatalyst: opts?.useCatalyst,
      requireCatalystFrom: opts?.requireCatalystFrom,
      catalystItemId: opts?.catalystItemId,
      protectWithCatalyst,
      onFail: tierMetaPre.onFail,
      catalystStock: 0
    });
    const catalystStock = Math.max(
      0,
      Math.floor(Number(player.consumables?.[preCatalyst.catalystItemId] || 0))
    );
    const catEval = evaluateEnchantCatalyst({
      currentEnchant: oldEnchant,
      maxEnhance,
      useCatalyst: opts?.useCatalyst,
      requireCatalystFrom: opts?.requireCatalystFrom,
      catalystItemId: preCatalyst.catalystItemId,
      protectWithCatalyst,
      onFail: tierMetaPre.onFail,
      catalystStock
    });

    if (!catEval.allowed) {
      const catName =
        GameData.CONSUMABLES?.[catEval.catalystItemId]?.name ||
        GameData.ITEMS?.[catEval.catalystItemId]?.name ||
        catEval.catalystItemId;
      const catMsg = protectWithCatalyst
        ? `결속 파괴 보호 강화에는 귀속 촉매 [${catName}] ${catEval.requiredQty}개가 필요합니다. (보유: ${catEval.availableQty}개)`
        : `+${catEval.requireCatalystFrom} 이상 강화 시도에는 귀속 촉매 [${catName}] ${catEval.requiredQty}개가 필요합니다. (보유: ${catEval.availableQty}개)`;
      actions.log?.(`⚠ ${catMsg}`, 'warn');
      return {
        ok: false,
        code: 'NO_CATALYST',
        catalystItemId: catEval.catalystItemId,
        requireCatalystFrom: catEval.requireCatalystFrom,
        requiredQty: catEval.requiredQty,
        availableQty: catEval.availableQty,
        msg: catMsg
      };
    }

    const fee = calcEnchantFee(
      {
        grade: equipTpl?.grade || targetItem.grade,
        rarity: equipTpl?.rarity || targetItem.rarity,
        enchant: oldEnchant
      },
      isBlessed
    );
    const curBalance = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)));
    if (curBalance < fee) {
      const shortMsg = `강화 수수료가 부족합니다. (필요: ${fee.toLocaleString()} 뎅 / 보유: ${curBalance.toLocaleString()} 뎅)`;
      actions.log?.(`⚠ ${shortMsg}`, 'warn');
      return {
        ok: false,
        code: 'INSUFFICIENT_FEE',
        fee,
        curBalance,
        msg: shortMsg
      };
    }

    const rngFn = typeof customRng === 'function' ? customRng : Math.random;
    const roll = rollEnchantStep(
      targetItem.equipCategory,
      oldEnchant,
      isBlessed,
      rngFn,
      maxEnhance,
      {
        volatile: isVolatile,
        safeEnhance: effectiveSafeEnhance,
        useLeapScroll,
        leapScrollStock,
        useCatalyst: catEval.enabled,
        requireCatalystFrom: catEval.requireCatalystFrom,
        catalystItemId: catEval.catalystItemId,
        catalystStock: catEval.availableQty,
        protectWithCatalyst
      }
    );

    if (!roll.canAttempt) {
      return {
        ok: false,
        code: roll.reason === 'MISSING_LEAP_SCROLL' ? 'NO_LEAP_SCROLL' : 'MAX_ENHANCE_REACHED',
        maxEnhance,
        msg: `최대 강화 단계(+${maxEnhance})를 초과할 수 없습니다.`
      };
    }

    player.cur = curBalance - fee;
    player.gold = player.cur;
    player.consumables[scrollId] -= 1;
    if (useLeapScroll && !isDirectLeapScroll) {
      player.consumables[ARCANE_LEAP_SCROLL_ID] = Math.max(
        0,
        (player.consumables[ARCANE_LEAP_SCROLL_ID] || 0) - 1
      );
    }
    if (catEval.catalystRequired && catEval.requiredQty > 0) {
      player.consumables[catEval.catalystItemId] = Math.max(
        0,
        catalystStock - catEval.requiredQty
      );
    }

    if (roll.success) {
      const stepGain = roll.step;
      targetItem.enchant = roll.nextEnchant;
      targetItem.enhance = roll.nextEnchant;
      player.stats.maxEnchantReached = Math.max(
        player.stats.maxEnchantReached || 0,
        targetItem.enchant
      );

      recalcStats();
      if (useLeapScroll && stepGain >= 2) {
        if (typeof SoundEngine.playLeapEnchantSuccess === 'function') {
          SoundEngine.playLeapEnchantSuccess(targetItem.enchant);
        } else {
          SoundEngine.playEnchantSuccess(targetItem.enchant);
        }
        state.groundEffects?.push({
          type: 'meteor_ring',
          x: player.x,
          y: player.y,
          radius: 1.35,
          life: 0.42,
          maxLife: 0.42,
          color: VALTRA_PALETTE_BY_KEY.gold_legend
        });
        state.groundEffects?.push({
          type: 'meteor_ring',
          x: player.x,
          y: player.y,
          radius: 2.05,
          life: 0.54,
          maxLife: 0.54,
          color: VALTRA_PALETTE_BY_KEY.holy_ivory
        });
        actions.triggerScreenFlash?.('rgba(253, 224, 71, 1)', 0.34);
        actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.gold_legend, 34);
        actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.holy_ivory, 18);
        actions.addFloatingText?.(
          player.x,
          player.y - 0.32,
          `+${stepGain} 비전 도약!`,
          'crit'
        );
      } else {
        SoundEngine.playEnchantSuccess(targetItem.enchant);
        actions.spawnBurstParticles?.(
          player.x,
          player.y,
          '#fde047',
          targetItem.enchant >= 7 ? 36 : 18
        );
      }

      const jumpNote = useLeapScroll
        ? ` (비전 도약 +${stepGain} 상승!)`
        : isBlessed
          ? stepGain > 1
            ? ` (축복 +${stepGain} 도약 대성공!!)`
            : ' (축복 +1 상승)'
          : '';
      const okMsg = `✨ [+${oldEnchant} ${targetItem.name}] ➔ [+${targetItem.enchant} ${targetItem.name}] 강화 성공!${jumpNote} (수수료 -${fee.toLocaleString()} 뎅)`;
      actions.log?.(okMsg, 'enchant-ok');

      if (targetItem.enchant >= 7) {
        actions.triggerShake?.(7.5, 0.28);
        actions.triggerScreenFlash?.('rgba(255, 215, 70, 1)', 0.36);
        if (!useLeapScroll) {
          actions.addFloatingText?.(
            player.x,
            player.y - 0.3,
            `+${targetItem.enchant} 강화 성공!`,
            'crit'
          );
        }
        const globalMsg = `★ [강화 성공] ${player.nickname}님이 +${targetItem.enchant} ${targetItem.name} 강화에 성공하였습니다! ★`;
        if (state.session && !isGmCharacter(player)) {
          StorageService.pushGlobalNotice(state.session.secretCode, globalMsg, 'gold');
        }
      }

      actions.saveCurrentCharacter?.(true);
      state.callbacks?.onInventoryChanged?.();
      return {
        ok: true,
        result: 'success',
        tier: roll.tier,
        destroyed: false,
        oldEnchant,
        newEnchant: targetItem.enchant,
        stepGain,
        fee,
        isBlessed,
        useLeapScroll,
        leapScrollUsed: useLeapScroll ? 1 : 0,
        isVolatile,
        effectiveSafeEnhance,
        maxEnhance,
        catalystUsed: catEval.requiredQty,
        ...snapItemMeta,
        item: targetItem
      };
    }

    if (!roll.destroyed) {
      targetItem.enchant = oldEnchant;
      targetItem.enhance = oldEnchant;
      actions.spawnBurstParticles?.(player.x, player.y, '#cbd5e1', 14);
      actions.addFloatingText?.(player.x, player.y - 0.2, `+${oldEnchant} 유지`, 'miss');

      const keptMsg = roll.protectedByCatalyst
        ? `🛡 결속 파괴 보호 발동! 강화에 실패했으나 [+${oldEnchant} ${targetItem.name}] 장비와 강화 단계가 안전하게 보존되었습니다. (촉매 -${catEval.requiredQty}개 · 수수료 -${fee.toLocaleString()} 뎅)`
        : `🛡 강화 실패 — 질주 구간 보호로 [+${oldEnchant} ${targetItem.name}] 장비와 강화 단계가 유지되었습니다. (수수료 -${fee.toLocaleString()} 뎅)`;
      actions.log?.(keptMsg, 'warn');

      actions.saveCurrentCharacter?.(true);
      state.callbacks?.onInventoryChanged?.();
      return {
        ok: true,
        result: 'kept',
        tier: roll.tier,
        destroyed: false,
        protectedByCatalyst: Boolean(roll.protectedByCatalyst),
        oldEnchant,
        newEnchant: oldEnchant,
        fee,
        isBlessed,
        useLeapScroll,
        leapScrollUsed: useLeapScroll ? 1 : 0,
        isVolatile,
        effectiveSafeEnhance,
        maxEnhance,
        catalystUsed: catEval.requiredQty,
        ...snapItemMeta,
        item: targetItem
      };
    }

    // [Phase C11] 장착 중인 불안정 무구가 소멸할 경우 장착 슬롯부터 즉시 null 해제 후 스탯 재계산 (Null-Safe 가드)
    const lostName = `+${oldEnchant} ${targetItem.name}`;
    if (equippedSlot && player.equipment) {
      player.equipment[equippedSlot] = null;
    } else if (bagIndex >= 0) {
      player.bagEquips.splice(bagIndex, 1);
    }

    recalcStats();

    if (isVolatile) {
      const salvageItemId = roll.salvageItemId || ABYSSAL_BONE_SHARD_ID;
      const salvageQty = Math.max(1, Number(roll.salvageQty) || VOLATILE_SALVAGE_YIELD);
      if (!player.consumables || typeof player.consumables !== 'object') {
        player.consumables = {};
      }
      player.consumables[salvageItemId] =
        Math.max(0, Math.floor(Number(player.consumables[salvageItemId] || 0))) + salvageQty;
      const salvageName =
        GameData.ITEMS?.[salvageItemId]?.name || '심연 골편';

      if (typeof SoundEngine.playVolatileShatter === 'function') {
        SoundEngine.playVolatileShatter();
      } else {
        SoundEngine.playEnchantVaporize();
      }
      state.groundEffects?.push({
        type: 'meteor_ring',
        x: player.x,
        y: player.y,
        radius: 1.5,
        life: 0.38,
        maxLife: 0.38,
        color: VALTRA_PALETTE_BY_KEY.blood_scarlet
      });
      actions.triggerShake?.(10.0, 0.36);
      actions.triggerScreenFlash?.('rgba(220, 38, 38, 0.92)', 0.34);
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.blood_scarlet, 26);
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.holy_ivory, 12);
      actions.addFloatingText?.(player.x, player.y - 0.2, '고대 무구 소멸...', 'player_hit');

      const shatterMsg = `💥 불안정 고대 무구 강화 실패로 [${lostName}]이(가) 붉은 균열과 함께 소멸하고 [${salvageName}] +${salvageQty}개가 환원되었습니다. (수수료 -${fee.toLocaleString()} 뎅)`;
      actions.log?.(shatterMsg, 'enchant-vapor');

      if (oldEnchant >= 4 && state.session && !isGmCharacter(player)) {
        const globalShatter = `☠ [고대 무구 소멸] ${player.nickname}님의 불안정 고대 무구 ${lostName}이(가) 붉은 파편으로 산산조각 났습니다...`;
        StorageService.pushGlobalNotice(state.session.secretCode, globalShatter, 'red');
      }

      actions.saveCurrentCharacter?.(true);
      state.callbacks?.onInventoryChanged?.();
      return {
        ok: true,
        result: 'vaporized',
        volatileDestroyed: true,
        tier: roll.tier,
        destroyed: true,
        unequippedSlot: equippedSlot,
        salvageItemId,
        salvageQty,
        salvageName,
        oldEnchant,
        fee,
        isBlessed,
        useLeapScroll,
        leapScrollUsed: useLeapScroll ? 1 : 0,
        isVolatile,
        effectiveSafeEnhance,
        maxEnhance,
        catalystUsed: catEval.requiredQty,
        ...snapItemMeta,
        lostName
      };
    }

    SoundEngine.playEnchantVaporize();
    actions.triggerShake?.(9.5, 0.34);
    actions.triggerScreenFlash?.('rgba(96, 165, 250, 1)', 0.34);
    actions.spawnBurstParticles?.(player.x, player.y, '#93c5fd', 32);
    actions.addFloatingText?.(player.x, player.y - 0.2, '장비 증발...', 'miss');

    const vaporMsg = `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${lostName}, 수수료 -${fee.toLocaleString()} 뎅)`;
    actions.log?.(vaporMsg, 'enchant-vapor');

    if (oldEnchant >= 6 && state.session && !isGmCharacter(player)) {
      const globalVapor = `☠ [장비 증발] ${player.nickname}님의 ${lostName}이(가) 푸른 빛을 내며 증발했습니다...`;
      StorageService.pushGlobalNotice(state.session.secretCode, globalVapor, 'red');
    }

    actions.saveCurrentCharacter?.(true);
    state.callbacks?.onInventoryChanged?.();
    return {
      ok: true,
      result: 'vaporized',
      volatileDestroyed: false,
      tier: roll.tier,
      destroyed: true,
      unequippedSlot: equippedSlot,
      salvageItemId: null,
      salvageQty: 0,
      oldEnchant,
      fee,
      isBlessed,
      useLeapScroll,
      leapScrollUsed: useLeapScroll ? 1 : 0,
      isVolatile,
      effectiveSafeEnhance,
      maxEnhance,
      catalystUsed: catEval.requiredQty,
      ...snapItemMeta,
      lostName
    };
  }

  function equipItemFromBag(uid, preferredSlot = null) {
    const player = state.player;
    const idx = player.bagEquips.findIndex((e) => e.uid === uid);
    if (idx < 0) return { ok: false, msg: '장비를 찾을 수 없습니다.' };

    const item = player.bagEquips[idx];
    if (!isEquipIdentified(item)) {
      const unidMsg = '🔍 미감정 장비는 [감정 주문서]로 감정을 완료한 뒤 착용할 수 있습니다.';
      actions.log?.(`⚠ ${unidMsg}`, 'warn');
      return { ok: false, code: 'UNIDENTIFIED_EQUIP', msg: unidMsg };
    }
    const tpl = GameData.EQUIP_TEMPLATES[item.templateId];
    if (tpl && !tpl.classes.includes(player.classId)) {
      return { ok: false, code: 'CLASS_MISMATCH', msg: `${player.className} 직업은 착용할 수 없는 장비입니다.` };
    }
    const reqLv = Number(tpl?.requiredLevel ?? item.requiredLevel ?? 0);
    if (reqLv > 1 && (Number(player.level) || 1) < reqLv) {
      return {
        ok: false,
        code: 'LEVEL_TOO_LOW',
        requiredLevel: reqLv,
        msg: `[${item.name}] 착용에는 Lv.${reqLv} 이상이 필요합니다. (현재 Lv.${player.level || 1})`
      };
    }

    player.equipment = normalizeEquipmentMap(player.equipment);
    const targetSlot = resolveTargetEquipSlot(item, player.equipment, preferredSlot);
    const prev = player.equipment[targetSlot];
    player.bagEquips.splice(idx, 1);
    if (prev) {
      prev.slot = getCanonicalItemSlot(prev.templateId || prev.itemId, prev.slot);
      player.bagEquips.push(prev);
    }
    item.slot = targetSlot;
    player.equipment[targetSlot] = item;

    recalcStats();
    SoundEngine.playItemDrop(item.rarity === 'legend');
    actions.log?.(`[${item.enchant > 0 ? '+' + item.enchant + ' ' : ''}${item.name}] 장비를 착용했습니다.`, 'info');
    actions.saveCurrentCharacter?.(true);
    state.callbacks?.onInventoryChanged?.();
    return { ok: true, slot: targetSlot };
  }

  function unequipSlot(slot) {
    const player = state.player;
    player.equipment = normalizeEquipmentMap(player.equipment);
    const cur = player.equipment[slot];
    if (!cur) return { ok: false, code: 'EMPTY_SLOT' };
    if ((player.bagEquips?.length || 0) >= 150) {
      const msg = `장비 가방(${player.bagEquips.length}/150칸)이 가득 차 [${cur.name}] 장착을 해제할 수 없습니다. 불필요한 장비를 판매하거나 창고에 보관해주세요.`;
      actions.log?.(`⚠ ${msg}`, 'warn');
      return { ok: false, code: 'BAG_FULL', msg };
    }
    player.equipment[slot] = null;
    cur.slot = getCanonicalItemSlot(cur.templateId || cur.itemId, cur.slot);
    player.bagEquips.push(cur);
    recalcStats();
    actions.log?.(`[${cur.name}] 장착을 해제했습니다.`, 'info');
    actions.saveCurrentCharacter?.(true);
    state.callbacks?.onInventoryChanged?.();
    return { ok: true, slot };
  }

  function applyPolymorph(polyId, isAuto = false) {
    const player = state.player;
    if (!player) return { ok: false, msg: '접속 중인 캐릭터가 없습니다.' };
    if (!polyId) {
      player.polymorph.activeId = null;
      player.polymorph.remainSec = 0;
      recalcStats();
      actions.log?.('변신을 해제했습니다.', 'info');
      if (state.activeCharacterId) {
        state.net?.PresenceManager?.updateState(actions.buildPresenceProfile?.());
      }
      state.callbacks?.onInventoryChanged?.();
      return { ok: true };
    }

    const poly = GameData.POLYMORPHS.find((p) => p.id === polyId);
    if (!poly) return { ok: false, msg: '존재하지 않는 변신입니다.' };

    if ((player.consumables.poly_scroll || 0) <= 0) {
      return { ok: false, msg: '변신 두루마리가 부족합니다. 잡화 상점에서 구매할 수 있습니다.' };
    }

    player.consumables.poly_scroll -= 1;
    player.polymorph.activeId = poly.id;
    player.polymorph.remainSec = poly.duration;
    player.polymorph.lastId = poly.id;
    if (player.autoSettings && typeof player.autoSettings === 'object') {
      player.autoSettings.autoPolymorphId = poly.id;
    }
    recalcStats();

    SoundEngine.playTeleport();
    if (!isAuto) {
      actions.triggerScreenFlash?.('rgba(192, 132, 252, 1)', 0.28);
      actions.spawnBurstParticles?.(player.x, player.y, '#c084fc', 26);
    }
    actions.log?.(
      isAuto
        ? `💀 [자동 변신] [${poly.name}] 변신을 자동 갱신했습니다! (${poly.duration}초)`
        : `💀 [${poly.name}] 변신 성공! 공격속도 ${poly.atkSpeedMult}배, 이동속도 ${poly.moveSpeedMult}배 증가!`,
      'enchant-ok'
    );
    if (state.activeCharacterId) {
      state.net?.PresenceManager?.updateState(actions.buildPresenceProfile?.());
    }
    if (!isAuto) {
      actions.saveCurrentCharacter?.(true);
    }
    state.callbacks?.onInventoryChanged?.();
    return { ok: true };
  }

  function getTacticalFormState() {
    const player = state.player;
    if (!player) return null;
    const preferredFormId = normalizePreferredFormId(
      player.autoSettings?.preferredFormId ??
        player.activeTempoBuffs?.preferredFormId ??
        PREFERRED_FORM_AUTO_HIGHEST
    );
    const remainSec = Math.max(0, Number(player.buffs?.tacticalFormRemainSec) || 0);
    const rawActiveId = player.buffs?.tacticalFormId || null;
    const activeForm =
      remainSec > 0 && isValidTacticalFormId(rawActiveId)
        ? getTacticalFormById(rawActiveId)
        : null;
    const resolvedTargetForm = resolveTacticalForm(player.level || 1, preferredFormId);
    const highestUnlockedForm = resolveTacticalForm(
      player.level || 1,
      PREFERRED_FORM_AUTO_HIGHEST
    );
    const imprintScrollCount = Math.max(
      0,
      Math.floor(Number(player.consumables?.[FORM_IMPRINT_SCROLL_ID] || 0))
    );
    const polyScrollCount = Math.max(
      0,
      Math.floor(Number(player.consumables?.poly_scroll || 0))
    );
    const scrollCount = imprintScrollCount + polyScrollCount;
    const stage1RemainSec = Math.max(0, Number(player.buffs?.hasteStage1RemainSec) || 0);
    const stage1Stock = Math.max(
      0,
      Math.floor(Number(player.consumables?.[HASTE_STAGE1_ITEM_ID] || 0))
    );
    const stage2RemainSec = Math.max(0, Number(player.buffs?.hasteStage2RemainSec) || 0);
    const stage2ItemId =
      stage2RemainSec > 0 && player.buffs?.hasteStage2ItemId
        ? player.buffs.hasteStage2ItemId
        : null;
    const classStage2Id = resolveClassStage2HasteItemId(player.classId);
    const classStage2Stock = classStage2Id
      ? Math.max(0, Math.floor(Number(player.consumables?.[classStage2Id] || 0)))
      : 0;
    const legacyPolymorphActive = Boolean(
      player.polymorph?.activeId && Number(player.polymorph?.remainSec) > 0
    );
    const tempoModifiers =
      state.derivedStats?.tempoModifiers ||
      computeTempoModifiers({
        player,
        companionMoveBonus: state.derivedStats?.companionAura?.active
          ? state.derivedStats.companionAura.moveSpeedBonus
          : 0
      });

    return {
      level: player.level || 1,
      classId: player.classId || 'knight',
      preferredFormId,
      resolvedTargetForm,
      resolvedForm: resolvedTargetForm,
      highestUnlockedForm,
      activeFormId: activeForm ? activeForm.id : null,
      activeForm,
      remainSec,
      formRemainSec: remainSec,
      isTransformed: Boolean(activeForm && remainSec > 0),
      legacyPolymorphActive,
      imprintScrollCount,
      polyScrollCount,
      scrollCount,
      stage1RemainSec,
      stage1Stock,
      stage1ItemCount: stage1Stock,
      stage2ItemId,
      stage2CatalogItemId: classStage2Id,
      stage2RemainSec,
      classStage2ItemId: classStage2Id,
      classStage2Stock,
      stage2ItemCount: classStage2Stock,
      autoHasteStage1: Boolean(player.autoSettings?.autoHasteStage1),
      autoHasteStage2: Boolean(player.autoSettings?.autoHasteStage2),
      autoTacticalForm: Boolean(player.autoSettings?.autoTacticalForm),
      tempoModifiers,
      forms: TACTICAL_FORMS.map((f) => ({
        ...f,
        unlocked: (player.level || 1) >= f.unlockLevel,
        isActive: Boolean(activeForm && activeForm.id === f.id),
        isPreferred: preferredFormId === f.id,
        isResolvedTarget: resolvedTargetForm?.id === f.id
      }))
    };
  }

  function setPreferredTacticalForm(preferredFormId) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', msg: '접속 중인 캐릭터가 없습니다.' };
    const cleanPref = normalizePreferredFormId(preferredFormId);
    if (cleanPref !== PREFERRED_FORM_AUTO_HIGHEST) {
      const form = getTacticalFormById(cleanPref);
      if (!form) {
        return { ok: false, code: 'INVALID_FORM', msg: '존재하지 않는 전술 형상입니다.' };
      }
      if ((player.level || 1) < form.unlockLevel) {
        return {
          ok: false,
          code: 'LEVEL_LOCKED',
          msg: `[${form.name}]은(는) Lv.${form.unlockLevel} 달성 시 해금됩니다.`
        };
      }
    }
    if (!player.autoSettings || typeof player.autoSettings !== 'object') {
      player.autoSettings = normalizeAutoSettings(null);
    }
    player.autoSettings.preferredFormId = cleanPref;
    saveStoredAutoSettings(player.autoSettings);
    player.activeTempoBuffs = buildActiveTempoBuffsPayload(player);
    state.saveGate?.markDirty?.('PREFERRED_FORM');
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      preferredFormId: cleanPref,
      resolvedForm: resolveTacticalForm(player.level || 1, cleanPref)
    };
  }

  function applyTacticalForm(
    preferredOverride = null,
    { isAuto = false, preferredScrollId = null } = {}
  ) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', msg: '접속 중인 캐릭터가 없습니다.' };

    if (preferredOverride === 'cancel' || preferredOverride === '__cancel__') {
      const hadForm = Boolean(
        (player.buffs?.tacticalFormId && Number(player.buffs?.tacticalFormRemainSec) > 0) ||
          (player.polymorph?.activeId && Number(player.polymorph?.remainSec) > 0)
      );
      if (player.buffs && typeof player.buffs === 'object') {
        player.buffs.tacticalFormId = null;
        player.buffs.tacticalFormRemainSec = 0;
      }
      if (player.polymorph && typeof player.polymorph === 'object') {
        player.polymorph.activeId = null;
        player.polymorph.remainSec = 0;
      }
      player.activeTempoBuffs = buildActiveTempoBuffsPayload(player);
      recalcStats();
      if (hadForm) {
        actions.log?.('전술 형상 각인을 해제하여 본래 외형으로 복귀했습니다.', 'info');
      }
      state.saveGate?.markDirty?.('TACTICAL_FORM_CANCEL');
      syncPresenceCompanionNow();
      if (!isAuto) {
        actions.saveCurrentCharacter?.(true);
      }
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return { ok: true, cancelled: true };
    }

    if (player.hp <= 0) {
      return { ok: false, code: 'PLAYER_DEAD', msg: '사망 상태에서는 전술 형상을 각인할 수 없습니다.' };
    }
    const scrollTpl = GameData.CONSUMABLES?.[FORM_IMPRINT_SCROLL_ID] || null;
    const imprintStock = Math.max(
      0,
      Math.floor(Number(player.consumables?.[FORM_IMPRINT_SCROLL_ID] || 0))
    );
    const polyStock = Math.max(
      0,
      Math.floor(Number(player.consumables?.poly_scroll || 0))
    );
    const totalStock = imprintStock + polyStock;
    if (totalStock <= 0) {
      const msg = '[형상 각인 서] 수량이 부족합니다. 속삭임 섬 잡화 상점에서 구매할 수 있습니다.';
      if (!isAuto) actions.log?.(`⚠ ${msg}`, 'warn');
      return { ok: false, code: 'OUT_OF_STOCK', msg };
    }

    const consumeScrollId =
      preferredScrollId === 'poly_scroll' && polyStock > 0
        ? 'poly_scroll'
        : imprintStock > 0
          ? FORM_IMPRINT_SCROLL_ID
          : 'poly_scroll';
    const consumedScrollName =
      consumeScrollId === 'poly_scroll' ? '변신 두루마리' : '형상 각인 서';

    const effectivePref = normalizePreferredFormId(
      preferredOverride ??
        player.autoSettings?.preferredFormId ??
        player.activeTempoBuffs?.preferredFormId ??
        PREFERRED_FORM_AUTO_HIGHEST
    );
    const targetForm = resolveTacticalForm(player.level || 1, effectivePref);
    const dur = Math.max(1, Number(scrollTpl?.duration) || TACTICAL_FORM_DURATION_SEC);

    if (!player.buffs || typeof player.buffs !== 'object') {
      player.buffs = { hasteRemainSec: 0 };
    }
    if (consumeScrollId === 'poly_scroll') {
      player.consumables.poly_scroll = polyStock - 1;
    } else {
      player.consumables[FORM_IMPRINT_SCROLL_ID] = imprintStock - 1;
    }
    if (player.polymorph && typeof player.polymorph === 'object') {
      player.polymorph.activeId = null;
      player.polymorph.remainSec = 0;
    }
    player.buffs.tacticalFormId = targetForm.id;
    player.buffs.tacticalFormRemainSec = dur;
    player.activeTempoBuffs = buildActiveTempoBuffsPayload(player);
    recalcStats();

    if (typeof SoundEngine.playTacticalFormTransform === 'function') {
      SoundEngine.playTacticalFormTransform(targetForm.id);
    } else {
      SoundEngine.playTeleport?.();
    }

    const isArchonTier =
      targetForm.id === 'form_valtra_archon' || targetForm.id === 'form_heroic_awakening';
    const isHighForm = targetForm.unlockLevel >= 52;
    const pillarColor =
      isArchonTier
        ? VALTRA_PALETTE_BY_KEY.gold_legend
        : targetForm.id === 'form_abyss_reaper'
          ? VALTRA_PALETTE_BY_KEY.arcane_violet
          : targetForm.id === 'form_crimson_warden'
            ? VALTRA_PALETTE_BY_KEY.blood_scarlet
            : VALTRA_PALETTE_BY_KEY.arcane_azure;

    if (!state.powerSaveActive && !PowerSaveManager.isPowerSaveActive()) {
      state.groundEffects?.push({
        type: 'tactical_form_pillar',
        formId: targetForm.id,
        x: player.x,
        y: player.y,
        radius: isHighForm ? 1.65 : 1.3,
        life: 0.58,
        maxLife: 0.58,
        color: pillarColor,
        coreColor:
          isArchonTier
            ? VALTRA_PALETTE_BY_KEY.holy_ivory
            : VALTRA_PALETTE_BY_KEY.arcane_azure
      });
      actions.emitTacticalFormTransformVfx?.({
        formId: targetForm.id,
        wx: player.x,
        wy: player.y
      });
      if (!isAuto) {
        actions.triggerScreenFlash?.(pillarColor, 0.22);
        actions.spawnBurstParticles?.(player.x, player.y, pillarColor, isHighForm ? 26 : 18);
      }
    }

    const aggroRuleSummary =
      targetForm.nonAggroMaxLevel > 0
        ? `비선공 Lv.${targetForm.nonAggroMaxLevel} 이하`
        : '기본 외형 유지 · 몬스터 선공 허용';
    const manualAggroSummary =
      targetForm.nonAggroMaxLevel > 0
        ? `일반 몬스터 Lv.${targetForm.nonAggroMaxLevel} 이하 비선공`
        : '기본 캐릭터 외형 유지 · 일반 몬스터 선공 허용';
    actions.addFloatingText?.(player.x, player.y - 0.28, `✦ ${targetForm.name}!`, 'crit');
    actions.log?.(
      isAuto
        ? `⚔ [자동 전술 형상] [${targetForm.name}] 형상을 자동 갱신했습니다! (${dur}초 · ${aggroRuleSummary})`
        : `⚔ [${consumedScrollName}] [${targetForm.name}] 강림! (${dur}초 · 공속 +${Math.round(targetForm.atkSpeedBonus * 100)}%, 이속 +${Math.round(targetForm.moveSpeedBonus * 100)}%, ${manualAggroSummary})`,
      'enchant-ok'
    );

    state.saveGate?.markDirty?.('TACTICAL_FORM');
    syncPresenceCompanionNow();
    if (!isAuto) {
      actions.saveCurrentCharacter?.(true);
    }
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      formId: targetForm.id,
      form: targetForm,
      durationSec: dur
    };
  }

  function getSocialState() {
    const score = clampAlignment(state.player?.alignment ?? state.socialState.alignmentScore ?? 500);
    return {
      ...state.socialState,
      mutationInFlight: state.socialMutationLockCount > 0,
      alignmentScore: score,
      alignmentTier: getAlignmentTier(score),
      alignmentGrade: getAlignmentGrade5(score),
      alignmentLabel: getAlignmentLabel(score)
    };
  }

  function emitSocialStateEvent() {
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('valtra-social-updated', {
          detail: getSocialState()
        })
      );
    }
  }

  function hydrateEquipFromRpcRow(row, seq) {
    const tpl = GameData.EQUIP_TEMPLATES[row.item_id] || null;
    const rawSlot = row.equip_slot || tpl?.slot || 'weapon';
    const slot = getCanonicalItemSlot(row.item_id, rawSlot, {
      equipped: Boolean(row.equipped)
    });
    const equipCategory = tpl?.equipCategory || (slot === 'weapon' ? 'weapon' : 'armor');
    const enhanceVal = Math.max(0, Math.floor(Number(row.enhance ?? 0) || 0));
    return {
      uid: `eq_srv_${row.id || seq}_${Math.random().toString(36).slice(2, 6)}`,
      rowId: row.id ?? null,
      bagSlot: row.bag_slot ?? null,
      templateId: row.item_id,
      itemId: row.item_id,
      name: tpl?.name || row.item_id,
      slot,
      equipCategory,
      iconType: tpl?.iconType || (slot === 'weapon' ? 'sword_iron' : 'armor_plate'),
      rarity: tpl?.rarity || 'common',
      grade: tpl?.grade || 'common',
      volatile: Boolean(tpl?.volatile),
      safeEnhance: typeof tpl?.safeEnhance === 'number' ? tpl.safeEnhance : undefined,
      requiredLevel: Number.isInteger(tpl?.requiredLevel) ? tpl.requiredLevel : undefined,
      hitBonus: tpl?.hitBonus ? Number(tpl.hitBonus) : undefined,
      vsTags: tpl?.vsTags ? { ...tpl.vsTags } : undefined,
      identified: isEquipIdentified(row),
      randomStats: sanitizeEquipRandomStats(row.random_stats ?? row.randomStats, {
        slot,
        rarity: tpl?.rarity || tpl?.grade || 'common',
        identified: isEquipIdentified(row)
      }),
      affixTier: sanitizeEquipRandomStats(row.random_stats ?? row.randomStats, {
        slot,
        rarity: tpl?.rarity || tpl?.grade || 'common',
        identified: isEquipIdentified(row)
      }).affix_tier,
      affixId: isEquipIdentified(row) ? normalizeEquipAffixId(row.affix_id ?? row.affixId) : null,
      bound: Boolean(row.bound === true || isGmCharacter(state.player)),
      locked: Boolean(row.locked === true || row.is_locked === true),
      enchant: enhanceVal,
      enhance: enhanceVal
    };
  }

  const MAX_PERSONAL_WAREHOUSE_EQUIPS = 100;
  const MAX_BAG_EQUIPS_CAPACITY = 150;

  function reindexLocalBagAndWarehouseSlots(player) {
    if (!player) return;
    if (Array.isArray(player.bagEquips)) {
      player.bagEquips.forEach((eq, i) => {
        if (eq && typeof eq === 'object') {
          eq.bagSlot = 50 + i;
        }
      });
    }
    if (Array.isArray(player.warehouse?.equips)) {
      player.warehouse.equips.forEach((eq, i) => {
        if (eq && typeof eq === 'object') {
          eq.bagSlot = 1000 + i;
        }
      });
    }
  }

  async function transferPersonalWarehouse({
    action = '',
    uid = '',
    index = -1,
    amount = 1000
  } = {}) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    }
    if (!Array.isArray(player.bagEquips)) player.bagEquips = [];
    if (!player.warehouse || typeof player.warehouse !== 'object') {
      player.warehouse = { cur: 0, gold: 0, equips: [] };
    }
    if (!Array.isArray(player.warehouse.equips)) {
      player.warehouse.equips = [];
    }
    const wh = player.warehouse;
    const stepCur = Math.max(1, Math.floor(Number(amount) || 1000));

    if (action === 'deposit_equip') {
      if (wh.equips.length >= MAX_PERSONAL_WAREHOUSE_EQUIPS) {
        actions.log?.(
          `⚠ 개인 창고(${wh.equips.length}/${MAX_PERSONAL_WAREHOUSE_EQUIPS}칸)가 가득 차 더 이상 장비를 맡길 수 없습니다.`,
          'warn'
        );
        return {
          ok: false,
          code: 'WAREHOUSE_FULL',
          error: `개인 창고 최대 보관 한도(${MAX_PERSONAL_WAREHOUSE_EQUIPS}칸)를 초과할 수 없습니다.`
        };
      }
      const cleanUid = String(uid || '').trim();
      let bagIdx = cleanUid
        ? player.bagEquips.findIndex((e) => e && String(e.uid || '') === cleanUid)
        : -1;
      if (bagIdx < 0 && !cleanUid && Number.isInteger(index) && index >= 0 && index < player.bagEquips.length) {
        bagIdx = index;
      }
      if (bagIdx < 0) {
        return { ok: false, code: 'ITEM_NOT_IN_BAG', error: '가방에서 보관할 장비를 찾을 수 없습니다.' };
      }
      const [moved] = player.bagEquips.splice(bagIdx, 1);
      moved.rowId = null;
      wh.equips.push(moved);
      reindexLocalBagAndWarehouseSlots(player);
    } else if (action === 'withdraw_equip') {
      if (player.bagEquips.length >= MAX_BAG_EQUIPS_CAPACITY) {
        actions.log?.(
          `⚠ 장비 가방(${player.bagEquips.length}/${MAX_BAG_EQUIPS_CAPACITY}칸)이 가득 차 창고에서 장비를 찾을 수 없습니다.`,
          'warn'
        );
        return {
          ok: false,
          code: 'BAG_FULL',
          error: `장비 가방(${MAX_BAG_EQUIPS_CAPACITY}칸)이 가득 찼습니다.`
        };
      }
      const cleanUid = String(uid || '').trim();
      let whIdx = cleanUid
        ? wh.equips.findIndex((e) => e && String(e.uid || '') === cleanUid)
        : -1;
      if (whIdx < 0 && !cleanUid && Number.isInteger(index) && index >= 0 && index < wh.equips.length) {
        whIdx = index;
      }
      if (whIdx < 0) {
        return { ok: false, code: 'ITEM_NOT_IN_WAREHOUSE', error: '창고에서 찾을 장비를 찾을 수 없습니다.' };
      }
      const [moved] = wh.equips.splice(whIdx, 1);
      moved.rowId = null;
      player.bagEquips.push(moved);
      reindexLocalBagAndWarehouseSlots(player);
    } else if (action === 'deposit_cur') {
      const nowBag = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)));
      const nowWh = Math.max(0, Math.floor(Number(wh.cur ?? wh.gold ?? 0)));
      if (nowBag < stepCur) {
        return { ok: false, code: 'INSUFFICIENT_BAG_CUR', error: '보유 뎅이 부족합니다.' };
      }
      player.cur = nowBag - stepCur;
      player.gold = player.cur;
      wh.cur = nowWh + stepCur;
      wh.gold = wh.cur;
      SoundEngine.playGoldDrop?.();
    } else if (action === 'withdraw_cur') {
      const nowBag = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)));
      const nowWh = Math.max(0, Math.floor(Number(wh.cur ?? wh.gold ?? 0)));
      if (nowWh < stepCur) {
        return { ok: false, code: 'INSUFFICIENT_WAREHOUSE_CUR', error: '창고 보관 뎅이 부족합니다.' };
      }
      wh.cur = nowWh - stepCur;
      wh.gold = wh.cur;
      player.cur = nowBag + stepCur;
      player.gold = player.cur;
      SoundEngine.playGoldDrop?.();
    } else {
      return { ok: false, code: 'INVALID_WAREHOUSE_ACTION', error: '알 수 없는 창고 작업입니다.' };
    }

    StorageService.invalidateSyncedItemsCache?.();
    state.saveGate?.markDirty?.('PERSONAL_WAREHOUSE_TRANSFER');
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();

    const saveRes = await actions.saveCurrentCharacter?.(true, { force: true });
    return {
      ok: true,
      saveOk: !saveRes || saveRes.ok !== false,
      saveRes: saveRes || null
    };
  }

  async function reloadAuthoritativeCharacter({
    preserveLocalPosition = true,
    forceServerAncientRelic = false,
    flushDirtyBeforeReload = true
  } = {}) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER' };
    const token = SessionManager.getToken() || StorageService.getSession()?.token || '';
    if (!token) {
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      emitSocialStateEvent();
      return { ok: true, offline: true };
    }

    // 직전에 큐잉된 창고 보관·찾기 등 비동기 api_save_progress 가 서버에 먼저 커밋되도록 대기하여 구버전 DB 스냅샷 역전 현상을 원천 차단
    await StorageService.waitForPendingSaves?.();
    if (flushDirtyBeforeReload && state.saveGate?.isDirty?.() && typeof actions.saveCurrentCharacter === 'function') {
      await actions.saveCurrentCharacter(true, { force: true });
      await StorageService.waitForPendingSaves?.();
    }

    const prevLevel = player.level;
    const rpcRes = await SessionManager.callAuthedRpc('api_get_character', {});
    if (!rpcRes || !rpcRes.ok || !rpcRes.character) {
      return rpcRes || { ok: false, code: 'RELOAD_FAILED' };
    }

    const c = rpcRes.character;
    const prevClassId = player.classId;
    if (c.is_gm !== undefined) {
      player.isGm = Boolean(c.is_gm === true);
    }
    if (c.class_id && GameData.CLASSES?.[c.class_id]) {
      player.classId = c.class_id;
      player.className = GameData.CLASSES[c.class_id]?.name || player.className;
    }
    if (c.proof_tower !== undefined) {
      player.proofTower = sanitizeProofTowerProgress(c.proof_tower);
    }
    if (c.abyss_rift !== undefined) {
      player.abyssRift = sanitizeAbyssRiftProgress(c.abyss_rift);
    }
    const newLevel = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(c.level) || player.level)));
    const newExp = isMaxLevel(newLevel) ? 0 : Math.max(0, Math.floor(Number(c.exp) || 0));
    const needed = Math.max(1, calcExpNeeded(newLevel));

    player.id = c.id || player.id;
    player.serverSyncedAt = rpcRes.server_time || c.updated_at || player.serverSyncedAt || null;
    player.level = newLevel;
    player.exp = newExp;
    player.expPct = isMaxLevel(newLevel)
      ? 100
      : Number(Math.min(100, (newExp / needed) * 100).toFixed(2));
    player.cur = Math.max(0, Math.floor(Number(c.cur ?? player.cur ?? 0)));
    player.gold = player.cur;
    if (!player.warehouse) player.warehouse = { cur: 0, gold: 0, equips: [] };
    player.warehouse.cur = Math.max(0, Math.floor(Number(c.warehouse_cur ?? player.warehouse.cur ?? 0)));
    player.warehouse.gold = player.warehouse.cur;
    player.statPoints = Math.max(0, Math.floor(Number(c.stat_points ?? player.statPoints ?? 0)));
    player.powerScore = Math.max(120, Math.floor(Number(c.power_score ?? player.powerScore ?? 120)));
    player.alignment = clampAlignment(rpcRes.alignment ?? player.alignment ?? 500);
    player.guild = rpcRes.guild || null;
    if (rpcRes.guild && typeof rpcRes.guild.is_sanctuary_holder === 'boolean') {
      player.isSanctuaryHolder = rpcRes.guild.is_sanctuary_holder;
    } else if (!rpcRes.guild) {
      player.isSanctuaryHolder = false;
    }
    if (c.unlocked_skills !== undefined) {
      player.unlockedSkills = sanitizeUnlockedSkills(c.unlocked_skills);
    }
    if (c.unlocked_companions !== undefined) {
      player.unlockedCompanions = sanitizeUnlockedCompanions(
        c.unlocked_companions,
        GameData.COMPANIONS_BY_ID
      );
    }
    if (c.active_companion_id !== undefined) {
      player.activeCompanionId = normalizeActiveCompanionId(
        c.active_companion_id,
        player.unlockedCompanions,
        GameData.COMPANIONS_BY_ID
      );
    }
    if (c.equip_collection !== undefined) {
      player.equipCollection = sanitizeEquipCollection(c.equip_collection, GameData.ITEMS);
    }
    if (c.ancient_relic !== undefined) {
      player.ancientRelic = mergeAuthoritativeAncientRelicState(
        player.ancientRelic,
        c.ancient_relic,
        { preserveHigherLocalEarnedExp: !forceServerAncientRelic }
      );
    }
    if (c.active_tempo_buffs && typeof c.active_tempo_buffs === 'object') {
      const normTempo = normalizeActiveTempoBuffs(c.active_tempo_buffs, {
        nowMs: Date.now(),
        classId: player.classId
      });
      player.activeTempoBuffs = normTempo;
      if (!player.buffs || typeof player.buffs !== 'object') {
        player.buffs = { hasteRemainSec: 0 };
      }
      player.buffs.hasteStage1RemainSec = normTempo.stage1RemainSec;
      player.buffs.hasteStage2ItemId = normTempo.stage2ItemId || null;
      player.buffs.hasteStage2RemainSec = normTempo.stage2RemainSec;
      player.buffs.tacticalFormId = normTempo.activeFormId || null;
      player.buffs.tacticalFormRemainSec = normTempo.formRemainSec;
    }

    const nextEquip = createEmptyEquipmentMap();
    const nextConsumables = {};
    const nextBagEquips = [];
    const nextWhEquips = [];

    (rpcRes.items || []).forEach((row, idx) => {
      if (!row || !row.item_id) return;
      if (row.equipped) {
        const inst = hydrateEquipFromRpcRow(row, idx);
        const targetSlot = resolveTargetEquipSlot(inst, nextEquip, inst.slot);
        if (targetSlot && !nextEquip[targetSlot]) {
          inst.slot = targetSlot;
          nextEquip[targetSlot] = inst;
        } else {
          inst.slot = getCanonicalItemSlot(inst.templateId, inst.slot, { equipped: false });
          nextBagEquips.push(inst);
        }
        return;
      }
      const isKnownCons = Boolean(
        GameData.CONSUMABLES[row.item_id] || GameData.MATERIALS?.[row.item_id]
      );
      const isKnownEquip = Boolean(GameData.EQUIP_TEMPLATES[row.item_id]);
      const isStackable =
        isKnownCons ||
        (!isKnownEquip && !row.equip_slot && (row.bag_slot === null || Number(row.bag_slot) < 50));
      if (isStackable) {
        nextConsumables[row.item_id] = (nextConsumables[row.item_id] || 0) + Math.max(1, Number(row.qty || 1));
      } else {
        nextBagEquips.push(hydrateEquipFromRpcRow(row, idx));
      }
    });

    (rpcRes.warehouse || []).forEach((row, idx) => {
      if (!row || !row.item_id) return;
      nextWhEquips.push(hydrateEquipFromRpcRow(row, 1000 + idx));
    });

    player.equipment = nextEquip;
    player.consumables = nextConsumables;
    player.bagEquips = nextBagEquips;
    player.warehouse.equips = nextWhEquips;
    StorageService.invalidateSyncedItemsCache?.();
    if (state.saveGate && typeof StorageService.buildProgressPatch === 'function') {
      try {
        const patch = StorageService.buildProgressPatch(player);
        if (patch) {
          state.saveGate.markSaved({
            signature: buildSaveSignature(patch),
            x: player.x,
            y: player.y,
            mapId: player.mapId,
            nowSec: Number(state.worldTime) || 0
          });
        }
      } catch (_) {}
    }
    if (c.client_prefs && typeof c.client_prefs === 'object' && c.client_prefs.talents !== undefined) {
      player.talents = sanitizePlayerTalents(
        { classId: player.classId, level: player.level, talents: c.client_prefs.talents },
        GameData.TALENT_TREES
      );
    } else {
      player.talents = sanitizePlayerTalents(player, GameData.TALENT_TREES);
    }

    if (player.classId !== prevClassId) {
      player.talents = {};
      player.skillBook = undefined;
      applyStoredSkillBookToPlayer(player);
    }

    recalcStats();

    const normMapFn = actions.normalizeMapId || ((m) => m || 'whisper_isle');
    const serverMap = normMapFn(c.zone_id || c.last_map || player.mapId);
    if (!preserveLocalPosition && serverMap !== player.mapId) {
      actions.enterMap?.(serverMap, Number(c.last_x ?? 13), Number(c.last_y ?? 15), true);
    } else {
      actions.ensurePlayerUnstuck?.(GameData.MAPS[player.mapId]);
    }
    if (typeof c.hp === 'number' && Number.isFinite(c.hp)) {
      if (!preserveLocalPosition || newLevel > prevLevel) {
        player.hp = Math.min(state.derivedStats.maxHp, Math.max(1, Math.round(c.hp)));
      } else {
        player.hp = Math.min(state.derivedStats.maxHp, Math.max(1, player.hp));
      }
    }
    if (newLevel > prevLevel) {
      player.hp = state.derivedStats.maxHp;
      player.mp = state.derivedStats.maxMp;
      SoundEngine.playLevelUp();
      actions.triggerScreenFlash?.('rgba(250, 204, 21, 1)', 0.25);
      actions.spawnBurstParticles?.(player.x, player.y, '#fde047', 24);
      actions.addFloatingText?.(player.x, player.y - 0.3, `LEVEL UP! Lv.${newLevel}`, 'crit');
    }

    state.socialState.alignmentScore = player.alignment;
    state.socialState.alignmentTier = getAlignmentTier(player.alignment);
    state.socialState.alignmentGrade = getAlignmentGrade5(player.alignment);
    state.socialState.alignmentLabel = getAlignmentLabel(player.alignment);
    if (rpcRes.alignment_detail) {
      state.socialState.pkCount = Math.max(0, Number(rpcRes.alignment_detail.pk_count || 0));
      state.socialState.lawfulKills = Math.max(0, Number(rpcRes.alignment_detail.lawful_kills || 0));
    }
    if (state.actorState) {
      const shackleUntilMs = Number(c.client_prefs?.sanctuaryShackleUntilMs || 0);
      if (player.alignment >= ATONEMENT_NEUTRAL_CAP_SCORE) {
        state.actorState.sanctuaryShackleTimer = 0;
      } else if (shackleUntilMs > Date.now()) {
        const remainSec = (shackleUntilMs - Date.now()) / 1000;
        state.actorState.sanctuaryShackleTimer = Math.max(
          Number(state.actorState.sanctuaryShackleTimer || 0),
          remainSec
        );
      }
    }

    if (state.saveGate && typeof StorageService.buildProgressPatch === 'function') {
      try {
        const patch = StorageService.buildProgressPatch(player);
        if (patch) {
          state.saveGate.markSaved({
            signature: buildSaveSignature(patch),
            x: player.x,
            y: player.y,
            mapId: player.mapId,
            nowSec: Number(state.worldTime) || 0
          });
        }
      } catch (_) {}
    }
    state.autoSaveTimer = 0;
    if (
      state.activeCharacterId &&
      (!actions.isLiveRealtimeQuotaGateActive?.() || actions.hasOtherPeersOnMap?.(player.mapId))
    ) {
      const prof = actions.buildPresenceProfile?.();
      if (prof) {
        state.net?.PresenceManager?.updateState({
          ...prof,
          align: encodeAlignmentPresenceCode(player.alignment)
        });
      }
    }
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    emitSocialStateEvent();
    return { ok: true, character: c };
  }

  function applyAuthoritativeInventorySnapshot({
    cur = null,
    items = null,
    warehouse = null,
    unlockedSkills = null,
    unlockedCompanions = null,
    activeCompanionId = undefined,
    equipCollection = null,
    ancientRelic = null,
    preserveUidHint = null,
    serverTime = null
  } = {}) {
    const player = state.player;
    if (!player) return;

    if (typeof serverTime === 'string' && serverTime.trim().length > 0) {
      player.serverSyncedAt = serverTime.trim();
    }

    if (cur !== null && cur !== undefined && Number.isFinite(Number(cur))) {
      player.cur = Math.max(0, Math.floor(Number(cur)));
      player.gold = player.cur;
    }
    if (equipCollection !== null && equipCollection !== undefined) {
      player.equipCollection = sanitizeEquipCollection(equipCollection, GameData.ITEMS);
    }
    if (ancientRelic !== null && ancientRelic !== undefined) {
      player.ancientRelic = mergeAuthoritativeAncientRelicState(
        player.ancientRelic,
        ancientRelic,
        { preserveHigherLocalEarnedExp: true }
      );
    }

    if (unlockedSkills !== null && unlockedSkills !== undefined) {
      player.unlockedSkills = sanitizeUnlockedSkills(unlockedSkills);
    }
    if (unlockedCompanions !== null && unlockedCompanions !== undefined) {
      player.unlockedCompanions = sanitizeUnlockedCompanions(
        unlockedCompanions,
        GameData.COMPANIONS_BY_ID
      );
    }
    if (activeCompanionId !== undefined) {
      player.activeCompanionId = normalizeActiveCompanionId(
        activeCompanionId,
        player.unlockedCompanions,
        GameData.COMPANIONS_BY_ID
      );
    }

    if (Array.isArray(items)) {
      const nextEquip = createEmptyEquipmentMap();
      const nextConsumables = {};
      const nextBagEquips = [];
      items.forEach((row, idx) => {
        if (!row || !row.item_id) return;
        if (row.equipped) {
          const inst = hydrateEquipFromRpcRow(row, idx);
          const targetSlot = resolveTargetEquipSlot(inst, nextEquip, inst.slot);
          if (targetSlot && !nextEquip[targetSlot]) {
            inst.slot = targetSlot;
            nextEquip[targetSlot] = inst;
          } else {
            inst.slot = getCanonicalItemSlot(inst.templateId, inst.slot, { equipped: false });
            nextBagEquips.push(inst);
          }
          return;
        }
        const isKnownCons = Boolean(
          GameData.CONSUMABLES[row.item_id] || GameData.MATERIALS?.[row.item_id]
        );
        const isKnownEquip = Boolean(GameData.EQUIP_TEMPLATES[row.item_id]);
        const isStackable =
          isKnownCons ||
          (!isKnownEquip && !row.equip_slot && (row.bag_slot === null || Number(row.bag_slot) < 50));
        if (isStackable) {
          nextConsumables[row.item_id] =
            (nextConsumables[row.item_id] || 0) + Math.max(1, Number(row.qty || 1));
        } else {
          nextBagEquips.push(hydrateEquipFromRpcRow(row, idx));
        }
      });
      // 모든 등록 CONSUMABLES 키 기본 0 슬롯 보장
      for (const id of Object.keys(GameData.CONSUMABLES)) {
        if (nextConsumables[id] === undefined) nextConsumables[id] = 0;
      }
      player.equipment = nextEquip;
      player.consumables = nextConsumables;
      player.bagEquips = nextBagEquips;

      if (preserveUidHint && preserveUidHint.uid) {
        let matched = null;
        if (
          preserveUidHint.equipped &&
          preserveUidHint.equipSlot &&
          player.equipment?.[preserveUidHint.equipSlot]
        ) {
          matched = player.equipment[preserveUidHint.equipSlot];
        } else if (preserveUidHint.targetRowId != null) {
          matched =
            player.bagEquips.find(
              (e) => Number(e.rowId) === Number(preserveUidHint.targetRowId)
            ) || null;
        }
        if (
          !matched &&
          !preserveUidHint.equipped &&
          Number.isInteger(preserveUidHint.bagIndex)
        ) {
          matched = player.bagEquips[preserveUidHint.bagIndex] || null;
        }
        if (matched) {
          matched.uid = preserveUidHint.uid;
        }
      }
    }

    if (Array.isArray(warehouse)) {
      if (!player.warehouse) player.warehouse = { cur: 0, gold: 0, equips: [] };
      player.warehouse.equips = warehouse
        .filter((row) => row && row.item_id)
        .map((row, idx) => hydrateEquipFromRpcRow(row, 1000 + idx));
    }

    recalcStats();
    StorageService.invalidateSyncedItemsCache?.();

    if (state.saveGate && typeof StorageService.buildProgressPatch === 'function') {
      try {
        const patch = StorageService.buildProgressPatch(player);
        if (patch) {
          state.saveGate.markSaved({
            signature: buildSaveSignature(patch),
            x: player.x,
            y: player.y,
            mapId: player.mapId,
            nowSec: Number(state.worldTime) || 0
          });
        }
      } catch (_) {}
    }
    state.autoSaveTimer = 0;
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
  }

  async function flushDirtyProgressBeforeAuthorityRpc() {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };

    const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
    if (partyExpBatcher.pendingKills() > 0 && activeToken) {
      await flushPartyExpBatchNow('FLUSH_BEFORE_AUTHORITY_RPC');
    }

    let shouldFlush = !activeToken;
    if (!shouldFlush && state.saveGate) {
      if (state.saveGate.isDirty?.()) {
        shouldFlush = true;
      } else if (typeof StorageService.buildProgressPatch === 'function') {
        try {
          const patch = StorageService.buildProgressPatch(player);
          const sig = patch ? buildSaveSignature(patch) : null;
          if (sig !== null) {
            const verdict = state.saveGate.evaluate({
              signature: sig,
              x: player.x,
              y: player.y,
              mapId: player.mapId,
              nowSec: Number(state.worldTime) || 0
            });
            shouldFlush = Boolean(verdict.shouldSave);
          }
        } catch (_) {
          shouldFlush = true;
        }
      }
    }

    if (shouldFlush && typeof actions.saveCurrentCharacter === 'function') {
      const saveRes = await actions.saveCurrentCharacter(true, { force: true });
      if (saveRes && saveRes.ok === false) {
        return {
          ok: false,
          code: saveRes.code || 'PRE_SAVE_FLUSH_FAILED',
          error:
            saveRes.error ||
            '미저장 진행도를 서버에 먼저 동기화하지 못해 요청이 중단되었습니다.'
        };
      }
    }
    await StorageService.waitForPendingSaves?.();

    return { ok: true, flushed: shouldFlush };
  }

  async function craftItem(recipeId, qty = 1) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };

    const recipe = GameData.CRAFT_RECIPES_BY_ID?.[String(recipeId || '').trim()] || null;
    const preEval = evaluateCraftRecipe({
      recipe,
      qty,
      player,
      itemsById: GameData.ITEMS
    });
    if (!preEval.canCraft) {
      const errText =
        preEval.code === 'INSUFFICIENT_MATERIALS'
          ? '제작 재료가 부족합니다.'
          : preEval.code === 'INSUFFICIENT_CRONIA'
            ? '제작 비용(뎅)이 부족합니다.'
            : preEval.code === 'INVENTORY_FULL'
              ? '가방 빈 슬롯이 부족합니다.'
              : preEval.code === 'STACK_CAP_EXCEEDED'
                ? '보유 한도(9,999개)를 초과할 수 없습니다.'
                : preEval.code === 'NON_STACKABLE_MULTI_QTY'
                  ? '장비 아이템은 1개씩만 제작할 수 있습니다.'
                  : '제작 조건을 만족하지 않습니다.';
      return {
        ok: false,
        code: preEval.code,
        error: errText,
        evaluation: preEval
      };
    }

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
      if (!flushRes.ok) {
        actions.log?.(`⚠ [제작 중단] ${flushRes.error}`, 'warn');
        return flushRes;
      }

      const rpcRes = await StorageService.craftItem(recipe.id, preEval.effectiveQty);
      if (!rpcRes || rpcRes.ok !== true) {
        const failMsg = rpcRes?.error || '서버에서 제작 요청이 거부되었습니다.';
        actions.log?.(`⚠ [제작 실패] ${failMsg}`, 'warn');
        return {
          ok: false,
          code: rpcRes?.code || 'CRAFT_FAILED',
          error: failMsg
        };
      }

      const craftRowsHaveAffix =
        Array.isArray(rpcRes.items) &&
        (rpcRes.items.length === 0 ||
          Object.prototype.hasOwnProperty.call(rpcRes.items[0] || {}, 'affix_id'));
      if (craftRowsHaveAffix) {
        applyAuthoritativeInventorySnapshot({
          cur: rpcRes.cur,
          items: rpcRes.items,
          warehouse: rpcRes.warehouse
        });
      } else {
        await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      }

      SoundEngine.playEnchantSuccess?.();
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.gold_legend, 18);
      actions.addFloatingText?.(
        player.x,
        player.y - 0.25,
        `⚒ ${preEval.resultItem.name} x${rpcRes.result_qty}`,
        'crit'
      );
      actions.log?.(
        `⚒ [제작 완료] [${preEval.resultItem.name}] ${rpcRes.result_qty}개 제작 성공! (-${Number(rpcRes.total_cost || preEval.totalCroniaCost).toLocaleString()} 뎅)`,
        'enchant-ok'
      );
      return {
        ok: true,
        recipeId: recipe.id,
        qty: rpcRes.qty,
        resultItemId: rpcRes.result_item_id,
        resultItemName: preEval.resultItem.name,
        resultQty: rpcRes.result_qty,
        totalCost: rpcRes.total_cost,
        cur: player.cur
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  async function learnSkillTome(tomeItemId) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };

    const cleanTomeId = String(tomeItemId || '').trim();
    const tomeItem = GameData.SKILL_TOMES?.[cleanTomeId] || GameData.ITEMS?.[cleanTomeId] || null;
    const skillDef = tomeItem?.skillId ? GameData.SKILLS?.[tomeItem.skillId] || null : null;
    const preEval = evaluateSkillTomeLearn({
      player,
      tomeItem,
      skill: skillDef,
      unlockedSkills: player.unlockedSkills
    });

    if (!preEval.allowed) {
      const targetClsName = GameData.CLASSES?.[preEval.requiredClass]?.name || preEval.requiredClass;
      const errText =
        preEval.code === 'ALREADY_LEARNED'
          ? `이미 습득한 스킬([${skillDef?.name || preEval.skillId}])입니다. 각인서가 소모되지 않았습니다.`
          : preEval.code === 'CLASS_MISMATCH'
            ? `[${tomeItem?.name || cleanTomeId}]은(는) [${targetClsName}] 전용 비전 각인서입니다.`
            : preEval.code === 'LEVEL_TOO_LOW'
              ? `[${tomeItem?.name || cleanTomeId}] 습득에는 Lv.${preEval.requiredLevel} 이상이 필요합니다. (현재 Lv.${preEval.currentLevel})`
              : preEval.code === 'TOME_NOT_OWNED'
                ? '가방에 해당 비전 각인서를 보유하고 있지 않습니다.'
                : '유효하지 않은 비전 각인서입니다.';
      actions.log?.(`⚠ [각인서 습득 불가] ${errText}`, 'warn');
      return {
        ok: false,
        code: preEval.code,
        error: errText,
        evaluation: preEval
      };
    }

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
      if (!flushRes.ok) {
        actions.log?.(`⚠ [각인서 습득 중단] ${flushRes.error}`, 'warn');
        return flushRes;
      }

      const rpcRes = await StorageService.learnSkillTome(cleanTomeId);
      if (!rpcRes || rpcRes.ok !== true) {
        if (rpcRes?.code === 'ALREADY_LEARNED' && Array.isArray(rpcRes.unlocked_skills)) {
          player.unlockedSkills = sanitizeUnlockedSkills(rpcRes.unlocked_skills);
          state.callbacks?.onHudUpdate?.();
        }
        const failMsg = rpcRes?.error || '비전 각인서 습득 처리에 실패했습니다.';
        actions.log?.(`⚠ [각인서 습득 실패] ${failMsg}`, 'warn');
        return {
          ok: false,
          code: rpcRes?.code || 'LEARN_TOME_FAILED',
          error: failMsg
        };
      }

      if (Array.isArray(rpcRes.items)) {
        applyAuthoritativeInventorySnapshot({
          cur: rpcRes.cur ?? player.cur,
          items: rpcRes.items,
          warehouse: rpcRes.warehouse,
          unlockedSkills: rpcRes.unlocked_skills
        });
      } else {
        player.unlockedSkills = sanitizeUnlockedSkills(rpcRes.unlocked_skills);
        await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      }

      // 빈 스킬 퀵슬롯(3칸 중 null 슬롯)이 남아 있다면 새로 해금된 상위 스킬을 자동 배치해 즉시 사용 편의 제공
      const cls = GameData.CLASSES?.[player.classId];
      let autoAssignedSlot = null;
      if (cls) {
        const curSlots = Array.isArray(player.skillQuickslots)
          ? sanitizeSkillQuickslots(player.skillQuickslots, {
              cls,
              level: null,
              unlockedSkills: player.unlockedSkills,
              fallbackToDefault: true
            })
          : getDefaultSkillQuickslots(cls, {
              level: player.level,
              unlockedSkills: player.unlockedSkills
            });
        const emptyIdx = curSlots.findIndex((s) => s === null);
        if (emptyIdx >= 0 && !curSlots.includes(rpcRes.skill_id)) {
          const assignRes = assignSkillQuickslot(emptyIdx, rpcRes.skill_id);
          if (assignRes?.ok) {
            autoAssignedSlot = emptyIdx;
          }
        } else {
          persistLocalSkillBook(player, cls);
        }
      }

      const learnedSkillName = skillDef?.name || rpcRes.skill_id;
      SoundEngine.playLevelUp?.();
      actions.triggerScreenFlash?.('rgba(242, 201, 76, 0.85)', 0.22);
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.gold_legend, 26);
      actions.addFloatingText?.(
        player.x,
        player.y - 0.3,
        `✦ 비전 해금: ${learnedSkillName}!`,
        'crit'
      );
      actions.log?.(
        `📖 [비전 각인 완료] 상위 스킬 [${learnedSkillName}]을(를) 영구 습득했습니다!${autoAssignedSlot !== null ? ` (스킬 퀵슬롯 ${autoAssignedSlot + 1}번 자동 장착)` : ' (스킬창[K]에서 퀵슬롯에 장착할 수 있습니다)'}`,
        'enchant-ok'
      );
      return {
        ok: true,
        tomeItemId: cleanTomeId,
        skillId: rpcRes.skill_id,
        skillName: learnedSkillName,
        unlockedSkills: [...player.unlockedSkills],
        autoAssignedSlot
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  async function atoneAlignment(steps = 1) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };

    const preEval = evaluateAlignmentAtonement({
      alignmentScore: player.alignment,
      steps,
      currentCur: player.cur ?? player.gold ?? 0,
      mapId: player.mapId
    });

    if (!preEval.canAtone) {
      actions.log?.(`⚠ [속죄 기원 불가] ${preEval.reason}`, 'warn');
      return {
        ok: false,
        code: preEval.code,
        error: preEval.reason,
        evaluation: preEval
      };
    }

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
      if (!flushRes.ok) {
        actions.log?.(`⚠ [속죄 기원 중단] ${flushRes.error}`, 'warn');
        return flushRes;
      }

      const rpcRes = await StorageService.atoneAlignment(preEval.effectiveSteps);
      if (!rpcRes || rpcRes.ok !== true) {
        const failMsg =
          rpcRes?.code === 'NOT_IN_SANCTUARY'
            ? '속삭임 섬 성소에서만 속죄 기원을 올릴 수 있습니다.'
            : rpcRes?.code === 'ALREADY_NEUTRAL_OR_ABOVE'
              ? '중립 이상의 성향에서는 뎅으로 질서 성향을 매수할 수 없습니다.'
              : rpcRes?.code === 'INSUFFICIENT_CUR'
                ? '속죄 기원에 필요한 뎅이 부족합니다.'
                : rpcRes?.error || '서버에서 속죄 기원 요청이 거부되었습니다.';
        actions.log?.(`⚠ [속죄 기원 실패] ${failMsg}`, 'warn');
        return {
          ok: false,
          code: rpcRes?.code || 'ATONE_FAILED',
          error: failMsg
        };
      }

      await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      player.cur = Math.max(0, Math.floor(Number(rpcRes.cur ?? player.cur ?? preEval.remainingCur)));
      player.gold = player.cur;
      player.alignment = clampAlignment(rpcRes.alignment_score ?? preEval.nextScore);
      state.socialState.alignmentScore = player.alignment;
      state.socialState.alignmentTier = getAlignmentTier(player.alignment);
      state.socialState.alignmentGrade = getAlignmentGrade5(player.alignment);
      state.socialState.alignmentLabel = getAlignmentLabel(player.alignment);

      if (player.alignment >= ATONEMENT_NEUTRAL_CAP_SCORE && state.actorState) {
        state.actorState.sanctuaryShackleTimer = 0;
      }

      if (
        state.activeCharacterId &&
        (!actions.isLiveRealtimeQuotaGateActive?.() || actions.hasOtherPeersOnMap?.(player.mapId))
      ) {
        const prof = actions.buildPresenceProfile?.();
        if (prof) {
          state.net?.PresenceManager?.updateState?.({
            ...prof,
            align: encodeAlignmentPresenceCode(player.alignment)
          });
        }
      }

      const nextLabel = getAlignmentLabel(player.alignment);
      SoundEngine.playLevelUp?.();
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.holy_ivory, 20);
      actions.addFloatingText?.(
        player.x,
        player.y - 0.25,
        `✦ 속죄 기원 +${rpcRes.recovered_points}`,
        'heal'
      );
      actions.log?.(
        `🕯 [속죄 기원] ${Number(rpcRes.burned_cur || preEval.croniaCost).toLocaleString()} 뎅을 성소에 헌납하여 성향이 ${rpcRes.previous_score} → ${player.alignment} [${nextLabel}]로 정화되었습니다!`,
        'enchant-ok'
      );
      return {
        ok: true,
        previousScore: rpcRes.previous_score,
        alignmentScore: player.alignment,
        recoveredPoints: rpcRes.recovered_points,
        burnedCur: rpcRes.burned_cur,
        cur: player.cur,
        grade: getAlignmentGrade5(player.alignment),
        gradeLabel: nextLabel,
        clearsChaos: Boolean(rpcRes.clears_chaos)
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  // ---------------------------------------------------------------------------
  // [Phase C6] 동행 계약석 영구 해금(서버 권위 RPC) · 대표 동행 장착 · 영혼 결속석 소환
  // ---------------------------------------------------------------------------
  function syncPresenceCompanionNow() {
    const player = state.player;
    if (!player || !state.activeCharacterId) return;
    if (actions.isLiveRealtimeQuotaGateActive?.() && !actions.hasOtherPeersOnMap?.(player.mapId)) {
      return;
    }
    const prof = actions.buildPresenceTrackMeta?.() || actions.buildPresenceProfile?.();
    if (prof) {
      state.net?.PresenceManager?.updateState?.(prof);
    }
  }

  function getCompanionState() {
    const player = state.player;
    if (!player) return null;
    const unlockedCompanions = sanitizeUnlockedCompanions(
      player.unlockedCompanions,
      GameData.COMPANIONS_BY_ID
    );
    const activeCompanionId = normalizeActiveCompanionId(
      player.activeCompanionId,
      unlockedCompanions,
      GameData.COMPANIONS_BY_ID
    );
    const summonRemainingSec = getPlayerSummonRemainingSec(player);
    const activeCompanion = activeCompanionId
      ? GameData.COMPANIONS_BY_ID?.[activeCompanionId] || null
      : null;
    const isSummoned = Boolean(activeCompanion && summonRemainingSec > 0);
    const soulBondStoneCount = Math.max(
      0,
      Math.floor(Number(player.consumables?.[SOUL_BOND_STONE_ID] || 0))
    );
    const aura = computeCompanionAuraModifiers(player, GameData.COMPANIONS_BY_ID);
    const companions = (GameData.COMPANIONS || []).map((comp) => {
      const unlocked = unlockedCompanions.includes(comp.id);
      const contractCount = Math.max(
        0,
        Math.floor(Number(player.consumables?.[comp.contractItemId] || 0))
      );
      return {
        ...comp,
        unlocked,
        isActive: activeCompanionId === comp.id,
        isSummoned: isSummoned && activeCompanionId === comp.id,
        contractCount
      };
    });

    return {
      unlockedCompanions,
      activeCompanionId,
      activeCompanion,
      summonRemainingSec,
      isSummoned,
      soulBondStoneCount,
      autoSummonCompanion: player.autoSettings?.autoSummonCompanion !== false,
      aura,
      companions
    };
  }

  async function unlockCompanionContract(contractItemId) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };

    const cleanContractId = String(contractItemId || '').trim();
    const preEval = evaluateCompanionContractUnlock({
      contractItemId: cleanContractId,
      player,
      itemsById: GameData.ITEMS,
      companionsById: GameData.COMPANIONS_BY_ID
    });

    if (!preEval.allowed) {
      const errText =
        preEval.code === COMPANION_UNLOCK_CODES.ALREADY_UNLOCKED
          ? `이미 계약이 체결된 동행체([${preEval.companionName}])입니다. 계약석이 소모되지 않았습니다.`
          : preEval.code === COMPANION_UNLOCK_CODES.CONTRACT_NOT_OWNED
            ? '가방에 해당 동행 계약석을 보유하고 있지 않습니다.'
            : '유효하지 않은 동행 계약석입니다.';
      actions.log?.(`⚠ [동행 계약 불가] ${errText}`, 'warn');
      return {
        ok: false,
        code: preEval.code,
        error: errText,
        evaluation: preEval
      };
    }

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
      if (!flushRes.ok) {
        actions.log?.(`⚠ [동행 계약 중단] ${flushRes.error}`, 'warn');
        return flushRes;
      }

      const rpcRes = await StorageService.unlockCompanion(cleanContractId);
      if (!rpcRes || rpcRes.ok !== true) {
        if (
          rpcRes?.code === COMPANION_UNLOCK_CODES.ALREADY_UNLOCKED &&
          Array.isArray(rpcRes.unlocked_companions)
        ) {
          player.unlockedCompanions = sanitizeUnlockedCompanions(
            rpcRes.unlocked_companions,
            GameData.COMPANIONS_BY_ID
          );
          state.callbacks?.onHudUpdate?.();
        }
        const failMsg = rpcRes?.error || '동행 계약석 해금 처리에 실패했습니다.';
        actions.log?.(`⚠ [동행 계약 실패] ${failMsg}`, 'warn');
        return {
          ok: false,
          code: rpcRes?.code || 'UNLOCK_COMPANION_FAILED',
          error: failMsg
        };
      }

      const nextActiveId =
        rpcRes.active_companion_id !== undefined
          ? rpcRes.active_companion_id
          : player.activeCompanionId || preEval.companionId;

      if (Array.isArray(rpcRes.items)) {
        applyAuthoritativeInventorySnapshot({
          cur: rpcRes.cur ?? player.cur,
          items: rpcRes.items,
          warehouse: rpcRes.warehouse,
          unlockedCompanions: rpcRes.unlocked_companions,
          activeCompanionId: nextActiveId
        });
      } else {
        player.unlockedCompanions = sanitizeUnlockedCompanions(
          rpcRes.unlocked_companions,
          GameData.COMPANIONS_BY_ID
        );
        player.activeCompanionId = normalizeActiveCompanionId(
          nextActiveId,
          player.unlockedCompanions,
          GameData.COMPANIONS_BY_ID
        );
        await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      }

      const compName = preEval.companionName || rpcRes.companion_id || preEval.companionId;
      SoundEngine.playLevelUp?.();
      if (!isCombatQuotaDormant()) {
        actions.triggerScreenFlash?.(VALTRA_PALETTE_BY_KEY.gold_legend, 0.2);
        actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.gold_legend, 22);
        actions.addFloatingText?.(player.x, player.y - 0.28, `✦ 동행 계약: ${compName}!`, 'crit');
      }
      actions.log?.(
        `🐾 [동행 계약 완료] [${compName}] 계약이 영구 해금되었습니다! ([동행] 창에서 영혼 결속석으로 소환 가능)`,
        'enchant-ok'
      );
      return {
        ok: true,
        contractItemId: cleanContractId,
        companionId: preEval.companionId,
        companionName: compName,
        unlockedCompanions: [...player.unlockedCompanions],
        activeCompanionId: player.activeCompanionId
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
    }
  }

  function setActiveCompanion(companionId = null) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };

    const verdict = evaluateSelectActiveCompanion({
      companionId,
      unlockedCompanions: player.unlockedCompanions,
      companionsById: GameData.COMPANIONS_BY_ID
    });
    if (!verdict.allowed) {
      const errText =
        verdict.code === COMPANION_SELECT_CODES.NOT_UNLOCKED
          ? '아직 계약이 해금되지 않은 동행체입니다.'
          : '유효하지 않은 동행체입니다.';
      actions.log?.(`⚠ [동행 장착 불가] ${errText}`, 'warn');
      return { ok: false, code: verdict.code, error: errText };
    }

    const prevSummonedId = resolveActiveSummonedCompanion(player, GameData.COMPANIONS_BY_ID)?.id || null;
    player.activeCompanionId = verdict.activeCompanionId;
    if (!verdict.activeCompanionId) {
      player.companionSummonRemainingSec = 0;
      if (player.buffs) player.buffs.companionRemainSec = 0;
    }
    if (state.actorState) {
      state.actorState.companionAssistCd = 0;
    }
    recalcStats();

    const nextSummonedId = resolveActiveSummonedCompanion(player, GameData.COMPANIONS_BY_ID)?.id || null;
    if (prevSummonedId !== nextSummonedId) {
      syncPresenceCompanionNow();
    }

    if (verdict.unequipped) {
      actions.log?.('🐾 대표 동행 장착을 해제했습니다.', 'info');
    } else {
      const comp = GameData.COMPANIONS_BY_ID?.[verdict.activeCompanionId];
      const rem = Math.ceil(getPlayerSummonRemainingSec(player));
      actions.log?.(
        rem > 0
          ? `🐾 대표 동행을 [${comp?.name || verdict.activeCompanionId}](으)로 전환했습니다. (남은 소환 ${rem}초)`
          : `🐾 대표 동행을 [${comp?.name || verdict.activeCompanionId}](으)로 지정했습니다. [영혼 결속석] 사용 시 소환됩니다.`,
        'enchant-ok'
      );
    }

    state.saveGate?.markDirty?.('COMPANION_SELECT');
    actions.saveCurrentCharacter?.(true);
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      activeCompanionId: player.activeCompanionId,
      isSummoned: isCompanionSummonActive(player, GameData.COMPANIONS_BY_ID)
    };
  }

  function summonActiveCompanion({ isAuto = false } = {}) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };

    const evalRes = evaluateSoulBondSummon({
      player,
      companionsById: GameData.COMPANIONS_BY_ID,
      itemsById: GameData.ITEMS,
      allowRefresh: !isAuto
    });

    if (!evalRes.canSummon) {
      if (!isAuto && evalRes.reason) {
        actions.log?.(`⚠ [동행 소환] ${evalRes.reason}`, 'warn');
      }
      return {
        ok: false,
        code: evalRes.code,
        error: evalRes.reason || '동행체를 소환할 수 없습니다.'
      };
    }

    const wasSummoned = isCompanionSummonActive(player, GameData.COMPANIONS_BY_ID);
    player.consumables[SOUL_BOND_STONE_ID] = evalRes.stoneStockAfter;
    player.companionSummonRemainingSec = evalRes.nextRemainSec;
    if (!player.buffs) player.buffs = {};
    player.buffs.companionRemainSec = evalRes.nextRemainSec;
    if (state.actorState) {
      state.actorState.companionAssistCd = 0;
    }
    recalcStats();

    if (!wasSummoned) {
      syncPresenceCompanionNow();
    }

    SoundEngine.playTeleport?.();
    if (!isAuto && !isCombatQuotaDormant()) {
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.venom_emerald, 16);
      actions.addFloatingText?.(player.x, player.y - 0.2, `🐾 ${evalRes.companionName}`, 'heal');
    }
    actions.log?.(
      isAuto
        ? `🐾 [자동 동행] [영혼 결속석] 1개를 소모하여 [${evalRes.companionName}] 소환을 자동 유지합니다! (${evalRes.durationSec}초)`
        : `🐾 [동행 소환] [영혼 결속석] 1개를 사용하여 [${evalRes.companionName}]을(를) ${evalRes.durationSec}초 동안 소환했습니다!`,
      'enchant-ok'
    );

    state.saveGate?.markDirty?.('COMPANION_SUMMON');
    if (!isAuto) {
      actions.saveCurrentCharacter?.(true);
    }
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      companionId: evalRes.companionId,
      companionName: evalRes.companionName,
      durationSec: evalRes.durationSec,
      remainSec: player.companionSummonRemainingSec,
      remainingStoneCount: evalRes.stoneStockAfter
    };
  }

  // [P12-3] 소셜 5종을 api_social_snapshot 1회 요청으로 조회. 미배포·실패 시 기존 5회 개별 호출로 자동 폴백
  async function fetchSocialBundle() {
    if (!state.socialSnapshotUnsupported && typeof SocialService.getSocialSnapshot === 'function') {
      try {
        const snap = await SocialService.getSocialSnapshot({ mailLimit: 30 });
        if (snap?.ok === true) {
          const guildWithWar =
            snap.guild && typeof snap.guild === 'object'
              ? {
                  ...snap.guild,
                  sanctuary_war: snap.sanctuary_war || snap.guild.sanctuary_war || null
                }
              : snap.guild;
          const wrap = (value) => ({ status: 'fulfilled', value });
          return [
            wrap(snap.alignment),
            wrap(snap.party),
            wrap(snap.trade),
            wrap(snap.mail),
            wrap(guildWithWar)
          ];
        }
        if (snap && (snap.code === 'PGRST202' || snap.code === 'HTTP_404')) {
          state.socialSnapshotUnsupported = true;
        }
      } catch (_) {}
    }
    return Promise.allSettled([
      SocialService.getAlignment(),
      SocialService.getPartyState(),
      SocialService.getTradeState(),
      SocialService.listMails('inbox', 30),
      SocialService.getGuildState()
    ]);
  }

  async function refreshSocialState({ silent = true } = {}) {
    if (!state.player || state.socialSyncInFlight) return getSocialState();
    state.socialSyncInFlight = true;

    try {
      const prevActiveTradeId = state.lastTrackedActiveTradeId;
      const [alignRes, partyRes, tradeRes, mailRes, guildRes] = await fetchSocialBundle();

      if (alignRes.status === 'fulfilled' && alignRes.value?.ok && state.player) {
        const sc = clampAlignment(alignRes.value.alignment_score);
        state.player.alignment = sc;
        state.socialState.alignmentScore = sc;
        state.socialState.alignmentTier = getAlignmentTier(sc);
        state.socialState.alignmentGrade = getAlignmentGrade5(sc);
        state.socialState.alignmentLabel = getAlignmentLabel(sc);
        state.socialState.pkCount = Math.max(0, Number(alignRes.value.pk_count || 0));
        state.socialState.lawfulKills = Math.max(0, Number(alignRes.value.lawful_kills || 0));
      }

      if (partyRes.status === 'fulfilled' && partyRes.value?.ok) {
        const nextParty = partyRes.value.party || null;
        const nextMembers = Array.isArray(partyRes.value.members) ? partyRes.value.members : [];
        const prevSig = `${state.socialState.party?.id || ''}|${(state.socialState.partyMembers || [])
          .map((m) => m?.character_id)
          .filter(Boolean)
          .sort()
          .join(',')}`;
        const nextSig = `${nextParty?.id || ''}|${nextMembers
          .map((m) => m?.character_id)
          .filter(Boolean)
          .sort()
          .join(',')}`;
        if (prevSig !== nextSig && partyExpBatcher.pendingKills() > 0) {
          await flushPartyExpBatchNow('PARTY_SYNC');
        }
        state.socialState.party = nextParty;
        state.socialState.partyMembers = nextMembers;
        state.socialState.partyInvites = Array.isArray(partyRes.value.invites) ? partyRes.value.invites : [];
        refreshPartySynergy({ force: true });
      }

      if (tradeRes.status === 'fulfilled' && tradeRes.value?.ok) {
        const tr = tradeRes.value.trade || null;
        state.socialState.trade = tr;
        state.socialState.tradeInitiatorItems = Array.isArray(tradeRes.value.initiator_items)
          ? tradeRes.value.initiator_items
          : [];
        state.socialState.tradePartnerItems = Array.isArray(tradeRes.value.partner_items)
          ? tradeRes.value.partner_items
          : [];

        if (tr && tr.status === 'active') {
          state.lastTrackedActiveTradeId = tr.id;
        } else if (!tr && prevActiveTradeId) {
          state.lastTrackedActiveTradeId = null;
          const settledCheck = await SocialService.getTradeState(prevActiveTradeId).catch(() => null);
          if (settledCheck?.ok && settledCheck?.trade?.status === 'completed') {
            await reloadAuthoritativeCharacter({
              preserveLocalPosition: true,
              flushDirtyBeforeReload: false
            });
            actions.log?.('🤝 1:1 거래가 최종 체결되어 뎅과 인벤토리가 최신화되었습니다!', 'enchant-ok');
          }
        }
      }

      if (mailRes.status === 'fulfilled' && mailRes.value?.ok) {
        const inboxList = Array.isArray(mailRes.value.mails) ? mailRes.value.mails : [];
        state.socialState.unreadMailCount = inboxList.filter((m) => !m.is_read).length;
        state.socialState.unclaimedMailCount = inboxList.filter(
          (m) => m.can_claim || (m.has_attachments && !m.claimed_at)
        ).length;
      }

      if (guildRes.status === 'fulfilled' && guildRes.value?.ok) {
        state.socialState.guild = guildRes.value.guild || null;
        state.socialState.guildMyRole = guildRes.value.my_role || null;
        state.socialState.guildMembers = Array.isArray(guildRes.value.members) ? guildRes.value.members : [];
        state.socialState.guildWarehouseSummary = guildRes.value.warehouse_summary || null;
        state.socialState.publicGuilds = Array.isArray(guildRes.value.public_guilds)
          ? guildRes.value.public_guilds
          : [];
        if (guildRes.value.sanctuary_war && typeof guildRes.value.sanctuary_war === 'object') {
          state.socialState.sanctuaryWar = guildRes.value.sanctuary_war;
        }
        syncSanctuaryHolderFlagFromSocial();
      }

      state.socialState.loaded = true;
      state.socialState.lastSyncedAt = Date.now();
    } catch (err) {
      if (!silent) {
        actions.log?.(`⚠ 소셜 상태 동기화 중 오류가 발생했습니다: ${err?.message || '알 수 없는 오류'}`, 'warn');
      }
    } finally {
      state.socialSyncInFlight = false;
      state.callbacks?.onHudUpdate?.();
      emitSocialStateEvent();
    }

    return getSocialState();
  }

  async function runSocialAssetMutation(
    actionFn,
    {
      flushBefore = false,
      reloadAfter = true,
      preserveLocalPosition = true,
      broadcastDomain = null,
      targetCharacterId = null
    } = {}
  ) {
    const gmCheck = checkGmEconomyActionAllowed(state.player, '소셜·거래·결의단');
    if (!gmCheck.allowed) {
      actions.log?.(gmCheck.error, 'warn');
      return { ok: false, code: gmCheck.code, error: gmCheck.error };
    }
    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      if (flushBefore && state.player && SessionManager.getToken()) {
        await flushPartyExpBatchNow('FLUSH_BEFORE_MUTATION');
        await actions.saveCurrentCharacter?.(true, { force: true });
      }
      const res = await actionFn();
      if (res && (res.ok === true || res.settled === true)) {
        if (reloadAfter) {
          await reloadAuthoritativeCharacter({ preserveLocalPosition });
        }
        await refreshSocialState({ silent: true });
        if (broadcastDomain) {
          state.net?.RealtimeClient?.sendState({
            type: 'social_sync',
            domain: broadcastDomain,
            fromId: state.activeCharacterId,
            targetId: targetCharacterId || null,
            reloadChar: Boolean(reloadAfter),
            ts: Date.now()
          });
        }
      }
      return res;
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  const partyBatchEpoch = `${Date.now().toString(36)}_i${++nextCombatDomainInstanceSeq}`;

  function resolvePartyKillBatchContext(mob = null) {
    const members = state.socialState?.partyMembers;
    const partyId = state.socialState?.party?.id || null;
    if (!state.player || !Array.isArray(members) || members.length < 2) {
      return { partyId, activeMemberIds: null, contributions: null };
    }
    const selfId = resolveSelfCharacterId();
    const presenceList = state.net?.PresenceManager?.getOnlineList?.() || [];
    const rtConnected = Boolean(state.net?.RealtimeClient?.isConnected?.());
    const hasPresenceCoords = rtConnected || presenceList.length > 0;
    const presById = new Map(presenceList.map((p) => [String(p.character_id), p]));

    let activeMemberIds = null;
    if (hasPresenceCoords && selfId) {
      const syn = resolvePartySynergy({
        self: {
          characterId: selfId,
          classId: state.player.classId,
          mapId: state.player.mapId,
          x: state.player.x,
          y: state.player.y
        },
        partyMembers: members,
        presenceList
      });
      activeMemberIds =
        Array.isArray(syn.activeMemberIds) && syn.activeMemberIds.length > 0
          ? [...syn.activeMemberIds]
          : [selfId];
    }

    const activeFilter = activeMemberIds ? new Set(activeMemberIds) : null;
    const memberDefs = members
      .map((m) => {
        const cid = String(m?.character_id ?? '').trim();
        if (!cid || (activeFilter && !activeFilter.has(cid))) return null;
        const isSelf = cid === selfId;
        return {
          characterId: cid,
          classId: isSelf ? state.player.classId : presById.get(cid)?.classId || m.class_id || m.classId
        };
      })
      .filter(Boolean);

    const contributions =
      mob && memberDefs.length > 0 ? buildKillContributionRecords({ mob, members: memberDefs }) : null;
    return { partyId, activeMemberIds, contributions };
  }

  // [P12-3 + G3-2] 파티 경험치는 20초 시간창(최대 8킬)으로 합산해 api_party_distribute_exp 1회로 처리
  // - 멱등 키(batchKey)·단조 시퀀스(seq)·반경 내 활성 인원(130%/155%/180%)·탱커 기여도 하한을 일관 전송
  async function flushPartyExpBatch({
    baseExp,
    kills,
    monsterId,
    monsterName,
    seq,
    batchKey,
    partyId,
    activeMemberIds,
    contributions
  }) {
    if (!state.player) return null;
    const label = kills > 1 ? `${monsterName} 외 ${kills - 1}회` : monsterName;
    state.partyContributionBatch = { selfShareSum: 0, kills: 0 };
    const effectiveBatchKey = batchKey || `pexp_${partyBatchEpoch}_${++localPartyBatchSeq}`;
    try {
      const distRes = await SocialService.distributePartyExp({
        baseExp,
        monsterId,
        batchKey: effectiveBatchKey,
        batchSeq: seq || null,
        activeMemberIds,
        contributions
      });
      if (distRes?.ok) {
        if (distRes.duplicate_batch === true) {
          return distRes;
        }
        const selfId = resolveSelfCharacterId();
        const myDist =
          Array.isArray(distRes.distributions) && selfId
            ? distRes.distributions.find((d) => d && String(d.character_id) === selfId)
            : null;
        const share = myDist
          ? Math.floor(Number(myDist.exp_share ?? myDist.gained_exp ?? 0) || 0)
          : Math.floor(Number(distRes.exp_per_member || 0));
        if (share > 0 || isMaxLevel(state.player.level)) {
          grantExp(share, label);
        }
        const activeCnt = Number(distRes.active_member_count || distRes.member_count || 1);
        actions.log?.(
          `🤝 [파티 협동 ${activeCnt}인 · ${distRes.bonus_pct}%] ${label} 처치 경험치 +${share.toLocaleString()} EXP 분배!`,
          'exp'
        );
        const ultraLow = Boolean(
          actions.isUltraLowQuotaMode?.() || state.quotaSaverProfile === QUOTA_PROFILE_ULTRA_LOW
        );
        const peerGainedExp = Array.isArray(distRes.distributions)
          ? distRes.distributions.some(
              (d) =>
                d &&
                String(d.character_id) !== selfId &&
                d.active !== false &&
                Number(d.gained_exp ?? d.exp_share ?? 0) > 0
            )
          : activeCnt >= 2 && Number(distRes.exp_per_member || share || 0) > 0;
        if (!ultraLow || (activeCnt >= 2 && peerGainedExp)) {
          state.net?.RealtimeClient?.sendState({
            type: 'social_sync',
            domain: 'party_exp',
            map: state.player.mapId,
            fromId: state.activeCharacterId,
            partyId: partyId || state.socialState?.party?.id || null,
            shareExp: Number(distRes.exp_per_member || share || 0),
            distributions: Array.isArray(distRes.distributions) ? distRes.distributions : null,
            label,
            batchId: effectiveBatchKey,
            reloadChar: false,
            ts: Date.now()
          });
        }
        return distRes;
      }
      grantExp(baseExp, label);
      return distRes;
    } catch (_) {
      grantExp(baseExp, label);
      return null;
    }
  }

  const partyBatchConfig =
    state.quotaSaverProfile === QUOTA_PROFILE_ULTRA_LOW
      ? ULTRA_LOW_QUOTA_POLICY.partyExpBatch
      : POLL_POLICY.partyExpBatch;

  const partyExpBatcher = createPartyExpBatcher({
    ...partyBatchConfig,
    keyPrefix: () => `pexp_${resolveSelfCharacterId() || 'local'}_${partyBatchEpoch}`,
    flushFn: flushPartyExpBatch
  });

  function areAllActivePartyMembersMaxLevel(activeMemberIds = null) {
    if (!state.player || !isMaxLevel(state.player.level)) return false;
    const members = state.socialState?.partyMembers;
    if (!Array.isArray(members) || members.length === 0) return true;
    const selfId = resolveSelfCharacterId();
    const filterSet =
      Array.isArray(activeMemberIds) && activeMemberIds.length > 0
        ? new Set(activeMemberIds.map((id) => String(id)))
        : null;
    for (const m of members) {
      const cid = String(m?.character_id ?? '').trim();
      if (!cid || cid === selfId) continue;
      if (filterSet && !filterSet.has(cid)) continue;
      if (!isMaxLevel(Number(m?.level || 1))) return false;
    }
    return true;
  }

  async function distributePartyKillExp(mobTpl, mob = null) {
    if (!state.player || !mobTpl) return null;
    const ctx = resolvePartyKillBatchContext(mob);
    const ultraLow = Boolean(
      actions.isUltraLowQuotaMode?.() || state.quotaSaverProfile === QUOTA_PROFILE_ULTRA_LOW
    );
    if (ultraLow && areAllActivePartyMembersMaxLevel(ctx.activeMemberIds)) {
      const activeCnt = Math.max(
        1,
        Math.min(
          4,
          Array.isArray(ctx.activeMemberIds) && ctx.activeMemberIds.length > 0
            ? ctx.activeMemberIds.length
            : 1
        )
      );
      const bonusPct = PARTY_EXP_BONUS_PCT_BY_ACTIVE_COUNT[activeCnt] || 100;
      const localMaxShare = Math.max(
        0,
        Math.floor(((Number(mobTpl.exp || 0) * bonusPct) / 100) / activeCnt)
      );
      grantExp(localMaxShare, mobTpl.name || mobTpl.id || '몬스터');
      return { ok: true, skipped: 'ALL_MAX_LEVEL' };
    }
    partyExpBatcher.add({
      baseExp: mobTpl.exp,
      monsterId: mobTpl.id,
      name: mobTpl.name,
      partyId: ctx.partyId,
      activeMemberIds: ctx.activeMemberIds,
      contributions: ctx.contributions
    });
    return { ok: true, queued: true };
  }

  // [G3-1] 처치 시점 파티 기여도(딜·피격·어그로) 정규화 + 탱커(기사) 최소 기여 하한 적용 스냅샷
  function captureKillContributionSnapshot(mob) {
    const members = state.socialState?.partyMembers;
    if (!mob || !state.player || !Array.isArray(members) || members.length < 2) return null;
    const selfId = resolveSelfCharacterId();
    const presenceList = state.net?.PresenceManager?.getOnlineList?.() || [];
    const presById = new Map(presenceList.map((p) => [String(p.character_id), p]));
    const memberDefs = members
      .map((m) => {
        const cid = String(m.character_id ?? '').trim();
        if (!cid) return null;
        const isSelf = cid === selfId;
        return {
          characterId: cid,
          classId: isSelf ? state.player.classId : presById.get(cid)?.classId || m.class_id || m.classId
        };
      })
      .filter(Boolean);
    const records = buildKillContributionRecords({ mob, members: memberDefs });
    const res = calcPartyContributionShares(records);
    const selfShare = Number(res.shares[selfId]);
    const snapshot = {
      monsterId: mob.tpl?.id || mob.monsterId || null,
      shares: res.shares,
      rawShares: res.rawShares,
      floorShare: res.floorShare,
      floorAppliedIds: res.floorAppliedIds,
      idleIds: res.idleIds,
      fallbackEqual: res.fallbackEqual,
      ts: Date.now()
    };
    state.socialState.lastKillContribution = snapshot;
    if (!state.partyContributionBatch) state.partyContributionBatch = { selfShareSum: 0, kills: 0 };
    state.partyContributionBatch.selfShareSum += Number.isFinite(selfShare) ? selfShare : 1 / memberDefs.length;
    state.partyContributionBatch.kills += 1;
    if (res.floorAppliedIds.includes(selfId)) {
      actions.log?.(
        `🛡 [탱커 기여도 하한] 전방 교전 기여를 인정하여 기여도 ${(res.floorShare * 100).toFixed(0)}% 하한이 적용되었습니다.`,
        'info'
      );
    }
    return snapshot;
  }

  function flushPartyExpBatchNow(reason = 'EXTERNAL') {
    return partyExpBatcher.flush(reason);
  }

  // ---------------------------------------------------------------------------
  // [Phase C7] 결의단 성소 각인전 20초 배치 점수 정산기 · 수호 결의단 오라 동기화 · 성소 각인 확정
  // ---------------------------------------------------------------------------
  function syncSanctuaryHolderFlagFromSocial(nowMs = Date.now()) {
    const player = state.player;
    if (!player) return false;
    const guild = state.socialState?.guild || player.guild || null;
    const warSnap = state.socialState?.sanctuaryWar || null;
    const nextHolder = isSanctuaryHolderActive({
      guildId: guild?.id || null,
      holderGuildId: warSnap?.holder_guild_id || null,
      holderUntil: guild?.sanctuary_holder_until ?? warSnap?.holder_until ?? null,
      nowMs,
      isSanctuaryHolder:
        typeof guild?.is_sanctuary_holder === 'boolean' ? guild.is_sanctuary_holder : undefined
    });
    const prevHolder = Boolean(player.isSanctuaryHolder);
    player.isSanctuaryHolder = nextHolder;
    if (prevHolder !== nextHolder) {
      recalcStats();
      syncPresenceCompanionNow();
    }
    return nextHolder;
  }

  async function flushSanctuaryScorePayload(payload) {
    if (!state.player || !payload || !(payload.scoreDelta > 0)) return null;
    const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
    if (!activeToken) return null;

    // 서버가 현재 맵(sanctuary_citadel) 위치를 검증하므로 변경분이 있으면 선반영
    await flushDirtyProgressBeforeAuthorityRpc().catch(() => null);
    const res = await StorageService.submitSanctuaryScore(
      payload.cycleId,
      payload.scoreDelta,
      payload.batchKey
    );

    if (res?.ok) {
      if (!state.socialState.sanctuaryWar) {
        state.socialState.sanctuaryWar = {};
      }
      state.socialState.sanctuaryWar = {
        ...state.socialState.sanctuaryWar,
        cycle_id: res.cycle_id || payload.cycleId,
        top_guilds: Array.isArray(res.top_guilds)
          ? res.top_guilds
          : state.socialState.sanctuaryWar.top_guilds || []
      };
      if (state.socialState.guild && String(state.socialState.guild.id) === String(res.guild_id)) {
        state.socialState.guild = {
          ...state.socialState.guild,
          sanctuary_cycle_id: res.cycle_id || payload.cycleId,
          sanctuary_score: Number(res.guild_score ?? state.socialState.guild.sanctuary_score ?? 0)
        };
      }
      if (!res.duplicate_batch && Number(res.applied_delta) > 0) {
        actions.log?.(
          `⚜ [성소 각인 점수] +${Number(res.applied_delta).toLocaleString()}점 정산 완료! (결의단 누적 ${Number(res.guild_score || 0).toLocaleString()}점)`,
          'enchant-ok'
        );
      }
      state.callbacks?.onHudUpdate?.();
      emitSocialStateEvent();
    } else if (res?.error) {
      actions.log?.(`⚠ [성소 각인 점수 정산 실패] ${res.error}`, 'warn');
    }
    return res;
  }

  const sanctuaryScoreBatcher = createSanctuaryScoreBatcher({
    windowMs: SANCTUARY_SCORE_BATCH_WINDOW_MS,
    batchCap: SANCTUARY_SCORE_BATCH_CAP,
    keyPrefix: () => `swb_${resolveSelfCharacterId() || 'hero'}_${partyBatchEpoch}`,
    flushFn: flushSanctuaryScorePayload
  });

  function recordSanctuaryWarContributionEvent(eventPatch = {}, nowMs = Date.now()) {
    const player = state.player;
    const guildId = state.socialState?.guild?.id || player?.guild?.id || null;
    if (!player || !guildId || player.mapId !== SANCTUARY_CITADEL_MAP_ID) return null;
    const clock = resolveSanctuaryWarClock(nowMs);
    if (!clock.isWarActive) return null;
    return sanctuaryScoreBatcher.record(
      {
        ...eventPatch,
        cycleId: clock.cycleId,
        phaseId: clock.phaseId,
        mapId: player.mapId,
        guildId,
        classId: player.classId
      },
      nowMs
    );
  }

  function updateSanctuaryWarTick(dt, nowMs = Date.now()) {
    const player = state.player;
    if (!player) return;
    syncSanctuaryHolderFlagFromSocial(nowMs);

    const guildId = state.socialState?.guild?.id || player.guild?.id || null;
    if (guildId && player.hp > 0 && player.mapId === SANCTUARY_CITADEL_MAP_ID) {
      const clock = resolveSanctuaryWarClock(nowMs);
      if (clock.isWarActive) {
        const curMap = GameData.MAPS[SANCTUARY_CITADEL_MAP_ID];
        const altar = normalizeSanctuaryAltar(curMap?.altar);
        if (isWithinSanctuaryAltar(player.x, player.y, altar)) {
          sanctuaryScoreBatcher.record(
            {
              cycleId: clock.cycleId,
              phaseId: clock.phaseId,
              mapId: player.mapId,
              guildId,
              classId: player.classId,
              altarHoldSec: Math.max(0, Number(dt) || 0)
            },
            nowMs
          );
        }
      }
    }
    sanctuaryScoreBatcher.tick(nowMs);
  }

  function flushSanctuaryScoreBatchNow(reason = 'EXTERNAL', nowMs = Date.now()) {
    return sanctuaryScoreBatcher.flush(reason, nowMs);
  }

  function getSanctuaryWarState(nowMs = Date.now()) {
    const player = state.player;
    const clock = resolveSanctuaryWarClock(nowMs);
    const snap = state.socialState?.sanctuaryWar || null;
    const guild = state.socialState?.guild || player?.guild || null;
    const myRole = state.socialState?.guildMyRole || guild?.role || null;
    const curMap = GameData.MAPS[SANCTUARY_CITADEL_MAP_ID];
    const altar = normalizeSanctuaryAltar(curMap?.altar);

    const rawTopGuilds =
      snap && snap.cycle_id === clock.cycleId && Array.isArray(snap.top_guilds)
        ? snap.top_guilds
        : [];
    const topGuildId = rawTopGuilds.length > 0 ? String(rawTopGuilds[0].guild_id || '') : null;

    const serverGuildScore =
      guild && String(guild.sanctuary_cycle_id || '') === clock.cycleId
        ? Math.max(0, Math.floor(Number(guild.sanctuary_score) || 0))
        : rawTopGuilds.find((g) => String(g.guild_id) === String(guild?.id || ''))
          ? Math.max(
              0,
              Math.floor(
                Number(rawTopGuilds.find((g) => String(g.guild_id) === String(guild?.id || '')).score) || 0
              )
            )
          : 0;
    const pendingBatchScore = sanctuaryScoreBatcher.peekScore();

    const holderActive = isSanctuaryHolderActive({
      guildId: guild?.id || null,
      holderGuildId: snap?.holder_guild_id || null,
      holderUntil: guild?.sanctuary_holder_until ?? snap?.holder_until ?? null,
      nowMs,
      isSanctuaryHolder:
        player && typeof player.isSanctuaryHolder === 'boolean'
          ? player.isSanctuaryHolder
          : undefined
    });

    const holderUntilRaw = snap?.holder_until || (holderActive ? guild?.sanctuary_holder_until : null);
    const holderUntilMs = holderUntilRaw ? Date.parse(String(holderUntilRaw)) : NaN;
    const holderValid = Number.isFinite(holderUntilMs) ? holderUntilMs > nowMs : Boolean(snap?.holder_guild_id);

    const imprintEligibility = evaluateSanctuaryImprintEligibility({
      clock,
      mapId: player?.mapId || '',
      x: player?.x,
      y: player?.y,
      altar,
      guildId: guild?.id || null,
      myGuildRole: myRole,
      guildCycleId: clock.cycleId,
      currentCycleId: clock.cycleId,
      guildScore: serverGuildScore + pendingBatchScore,
      topGuildId:
        topGuildId && topGuildId !== String(guild?.id || '') && (rawTopGuilds[0]?.score || 0) > serverGuildScore + pendingBatchScore
          ? topGuildId
          : guild?.id || topGuildId,
      rewardCycleId: guild?.sanctuary_reward_cycle || null,
      minScore: SANCTUARY_MIN_IMPRINT_SCORE
    });

    return {
      clock,
      altar,
      holderGuildId: holderValid ? snap?.holder_guild_id || (holderActive ? guild?.id : null) : null,
      holderGuildName: holderValid
        ? snap?.holder_guild_name || (holderActive ? guild?.name : null)
        : null,
      holderUntil: holderValid ? holderUntilRaw : null,
      isMyGuildHolder: holderActive,
      myGuildId: guild?.id || null,
      myGuildName: guild?.name || null,
      myGuildRole: myRole,
      myGuildScore: serverGuildScore,
      pendingBatchScore,
      projectedGuildScore: serverGuildScore + pendingBatchScore,
      minImprintScore: SANCTUARY_MIN_IMPRINT_SCORE,
      batchScoreCap: SANCTUARY_SCORE_BATCH_CAP,
      topGuilds: rawTopGuilds,
      victorySupplyPackage: SANCTUARY_VICTORY_SUPPLY_PACKAGE,
      imprintEligibility
    };
  }

  async function imprintSanctuary() {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    const gmCheck = checkGmEconomyActionAllowed(player, '성소 각인전');
    if (!gmCheck.allowed) {
      actions.log?.(gmCheck.error, 'warn');
      return { ok: false, code: gmCheck.code, error: gmCheck.error };
    }

    const warState = getSanctuaryWarState(Date.now());
    if (!warState.imprintEligibility.canImprint) {
      const reason = warState.imprintEligibility.reason || '성소 각인 조건을 만족하지 않습니다.';
      actions.log?.(`⚠ [성소 각인 불가] ${reason}`, 'warn');
      return {
        ok: false,
        code: warState.imprintEligibility.code,
        error: reason,
        eligibility: warState.imprintEligibility
      };
    }

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
      if (!flushRes.ok) {
        actions.log?.(`⚠ [성소 각인 중단] ${flushRes.error}`, 'warn');
        return flushRes;
      }

      if (sanctuaryScoreBatcher.hasPending()) {
        await sanctuaryScoreBatcher.flush('BEFORE_IMPRINT', Date.now());
      }

      const rpcRes = await StorageService.imprintSanctuary(warState.clock.cycleId);
      if (!rpcRes || rpcRes.ok !== true) {
        const failMsg = rpcRes?.error || '서버에서 성소 각인 요청이 거부되었습니다.';
        actions.log?.(`⚠ [성소 각인 실패] ${failMsg}`, 'warn');
        return {
          ok: false,
          code: rpcRes?.code || 'IMPRINT_SANCTUARY_FAILED',
          error: failMsg
        };
      }

      player.isSanctuaryHolder = true;
      recalcStats();
      syncPresenceCompanionNow();
      await refreshSocialState({ silent: true });

      state.net?.RealtimeClient?.sendState?.({
        type: 'social_sync',
        domain: 'guild',
        fromId: state.activeCharacterId,
        reloadChar: false,
        ts: Date.now()
      });

      SoundEngine.playLevelUp?.();
      if (!isCombatQuotaDormant()) {
        actions.triggerScreenFlash?.(VALTRA_PALETTE_BY_KEY.gold_legend, 0.26);
        actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.gold_legend, 28);
        actions.addFloatingText?.(
          player.x,
          player.y - 0.32,
          `⚜ 성소 수호 등극: ${rpcRes.guild_name}!`,
          'crit'
        );
      }
      actions.log?.(
        `⚜ [성소 각인 확정] [${rpcRes.guild_name}] 결의단이 성소 수호 결의단에 등극했습니다! (상점 -5% 감면 · 수호 오라 · 공용 창고 비귀속 보급품 입고)`,
        'legend'
      );

      return {
        ok: true,
        guildId: rpcRes.guild_id,
        guildName: rpcRes.guild_name,
        cycleId: rpcRes.cycle_id,
        guildScore: rpcRes.guild_score,
        holderUntil: rpcRes.holder_until,
        rewardGranted: rpcRes.reward_granted,
        rewardItems: rpcRes.reward_items,
        noticeMessage: rpcRes.notice_message
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  function getOnlinePeers() {
    const player = state.player;
    const myId = String(
      player?.id ||
        state.activeCharacterId ||
        SessionManager.getSession()?.characterId ||
        StorageService.getSession()?.characterId ||
        ''
    );
    const byId = new Map();
    const clsNames = { knight: '철갑기사', elf: '숲의 엘프', wizard: '흑마법사', dark: '그림자 암살자' };
    const myZone = player?.mapId || 'whisper_isle';
    const normMapFn = actions.normalizeMapId || ((m) => m || 'whisper_isle');

    const putPeer = (cidRaw, name, clsKey, lv, mapRaw, isOnline, x, y) => {
      const cid = String(cidRaw || '').trim();
      if (!cid || cid === myId || byId.has(cid)) return;
      const mapKey = normMapFn(mapRaw || myZone);
      const ck = clsKey || 'knight';
      byId.set(cid, {
        character_id: cid,
        name: name || '모험가',
        classId: ck,
        className: GameData.CLASSES[ck]?.name || clsNames[ck] || '철갑기사',
        level: Math.max(1, Number(lv || 1)),
        map: mapKey,
        mapName: GameData.MAPS[mapKey]?.name || mapKey,
        x,
        y,
        isOnline
      });
    };

    const onlineList = state.net?.PresenceManager?.getOnlineList?.() || [];
    for (const p of onlineList) putPeer(p.character_id, p.name, p.classId, p.level, p.map, true, p.x, p.y);
    for (const pm of state.socialState.partyMembers) putPeer(pm.character_id, pm.name, pm.class_id, pm.level, myZone, false);
    for (const gm of state.socialState.guildMembers) putPeer(gm.character_id, gm.name, gm.class_id || gm.class, gm.level, myZone, false);

    const blockLabels = {
      SAFE_ZONE_PROTECTED: '안전지대 보호',
      PVP_BEGINNER_PROTECTED: '초보자 보호',
      FRIENDLY_FIRE_BLOCKED: '아군 공격 불가',
      ZONE_MISMATCH: '다른 지역'
    };

    return Array.from(byId.values()).map((peer) => {
      const sameParty = state.socialState.partyMembers.some((m) => String(m.character_id) === peer.character_id);
      const sameGuild = state.socialState.guildMembers.some((m) => String(m.character_id) === peer.character_id);
      const check = canEngagePvp({
        attacker: { id: myId || 'me', level: player?.level || 1, hp: player?.hp || 100 },
        target: { id: peer.character_id, level: peer.level, hp: 100 },
        attackerZone: myZone,
        targetZone: peer.isOnline ? peer.map : myZone,
        sameParty,
        sameGuild
      });
      const sameZone = !peer.isOnline || peer.map === myZone;
      const canPvp = check.allowed && sameZone;
      const reason = !check.allowed ? check.reason : !sameZone ? 'ZONE_MISMATCH' : null;
      return {
        ...peer,
        sameParty,
        sameGuild,
        canPvp,
        pvpBlockReason: reason,
        pvpBlockLabel: blockLabels[reason] || null
      };
    });
  }

  async function attackPlayerTarget(targetCharacterId, targetMeta = null) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', message: '접속 중인 캐릭터가 없습니다.' };
    const gmCheck = checkGmEconomyActionAllowed(player, '필드 PvP');
    if (!gmCheck.allowed) {
      actions.log?.(gmCheck.error, 'warn');
      return { ok: false, code: gmCheck.code, message: gmCheck.error, error: gmCheck.error };
    }
    const cleanTargetId = String(targetCharacterId || '').trim();
    if (!cleanTargetId) {
      return { ok: false, code: 'INVALID_TARGET', message: '공격할 대상 캐릭터를 선택해주세요.' };
    }

    const myId = String(
      player.id ||
        state.activeCharacterId ||
        SessionManager.getSession()?.characterId ||
        StorageService.getSession()?.characterId ||
        'me'
    );
    const peer = getOnlinePeers().find((p) => p.character_id === cleanTargetId) || targetMeta || null;
    const targetName = String(peer?.name || '상대 모험가');
    const myZone = player.mapId || 'whisper_isle';
    const targetZone = peer?.isOnline && peer?.map ? peer.map : (targetMeta?.zone || null);

    const sameParty = state.socialState.partyMembers.some(
      (m) => String(m.character_id) === cleanTargetId
    );
    const sameGuild = state.socialState.guildMembers.some(
      (m) => String(m.character_id) === cleanTargetId
    );

    const preCheck = canEngagePvp({
      attacker: { id: myId, level: player.level, hp: player.hp },
      target: {
        id: cleanTargetId,
        level: peer?.level ? Number(peer.level) : MAX_LEVEL,
        hp: 100
      },
      attackerZone: myZone,
      targetZone: targetZone || myZone,
      sameParty,
      sameGuild
    });

    if (!preCheck.allowed) {
      const msg = translatePvpRejectReason(preCheck.reason);
      actions.log?.(`🛡 [PvP 차단] ${msg}`, 'warn');
      return { ok: false, code: preCheck.reason, reason: preCheck.reason, message: msg };
    }

    const res = await runSocialAssetMutation(
      () =>
        SocialService.attackPlayer({
          targetCharacterId: cleanTargetId,
          attackerZone: myZone,
          targetZone
        }),
      {
        flushBefore: true,
        reloadAfter: false,
        preserveLocalPosition: true
      }
    );

    if (!res?.ok) {
      const code = res?.code || res?.reason || 'PVP_FAILED';
      const msg = translatePvpRejectReason(code);
      actions.log?.(`🛡 [PvP 차단] ${msg}`, 'warn');
      return { ...res, ok: false, code, message: msg };
    }

    if (
      peer?.isOnline &&
      Number.isFinite(Number(peer.x)) &&
      Number.isFinite(Number(peer.y)) &&
      isWithinAoiRadius(player, peer, AOI_RADIUS_TILES)
    ) {
      actions.spawnBurstParticles?.(
        Number(peer.x),
        Number(peer.y),
        res.killed ? '#ef4444' : '#fb923c',
        res.killed ? 24 : 12
      );
      actions.addFloatingText?.(Number(peer.x), Number(peer.y), `-${res.damage}`, 'crit');
    }

    state.net?.RealtimeClient?.sendState({
      type: 'pvp_sync',
      map: myZone,
      attackerId: myId,
      attackerName: player.nickname,
      targetId: cleanTargetId,
      damage: res.damage,
      killed: Boolean(res.killed),
      expLost: Number(res.target_exp_lost || 0),
      bountyCollected: Number(res.bounty_collected || 0),
      bountyPayout: Number(res.bounty_payout || 0),
      bountyTaxBurned: Number(res.bounty_tax_burned || 0),
      sanctuaryShackleSec: Number(res.sanctuary_shackle_sec || 0),
      isJustExecution: Boolean(res.is_just_execution),
      loot: res.loot || null,
      ts: Date.now()
    });

    recordSanctuaryWarContributionEvent({
      pvpDamage: res.damage,
      pvpKills: res.killed ? 1 : 0
    });

    if (res.killed) {
      await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      await refreshSocialState({ silent: true });
      const gradeLabel = getAlignmentLabel(res.attacker_alignment);
      const dNum = Number(res.attacker_alignment_delta || 0);
      const execPrefix = res.is_sanctuary_war_pvp
        ? '[성소 각인전 공식 교전]'
        : res.is_just_execution
          ? '[정당 집행]'
          : '[PvP 처치]';
      const immunityNote = res.is_sanctuary_war_pvp ? ' · 성향 페널티/현상금/성소 속박 면책' : '';
      actions.log?.(
        `⚔ ${execPrefix} ${targetName} 제압! (${res.damage} 피해 · 성향 ${res.attacker_alignment_before} → ${res.attacker_alignment} [${gradeLabel}, ${dNum >= 0 ? `+${dNum}` : dNum}]${immunityNote})`,
        dNum >= 0 ? 'enchant-ok' : 'warn'
      );
      if (Number(res.bounty_payout || 0) > 0) {
        actions.log?.(
          `💰 [혼돈 현상금] ${targetName} 처치 보상 +${Number(res.bounty_payout).toLocaleString()} 뎅 수령! (징수 ${Number(res.bounty_collected || 0).toLocaleString()} 중 세금 ${Number(res.bounty_tax_burned || 0).toLocaleString()} 소각)`,
          'gold'
        );
      } else if (res.is_just_execution && res.repeat_kill_blocked) {
        actions.log?.(
          `🛡 [정당 집행 안내] 최근 10분 이내 동일 대상 반복 처치로 현상금 및 성향 보상이 지급되지 않습니다.`,
          'info'
        );
      }
      return {
        ...res,
        message: `${targetName} 처치! (${res.damage} 피해, 성향 ${res.attacker_alignment_before} → ${res.attacker_alignment} [${gradeLabel}])`
      };
    }

    actions.log?.(`⚔ [PvP 타격] ${targetName}에게 ${res.damage} 피해! (HP ${res.target_hp_after}/${res.target_max_hp})`, 'info');
    return {
      ...res,
      message: `${targetName}에게 ${res.damage} 피해! (HP ${res.target_hp_after}/${res.target_max_hp})`
    };
  }

  function getTalentState() {
    if (!state.player) return null;
    return getTalentTreeState(state.player, GameData.TALENT_TREES);
  }

  function allocateTalent(talentId) {
    const player = state.player;
    if (!player) return { ok: false, code: 'INVALID_PLAYER' };
    const res = allocatePlayerTalentRule(player, talentId, GameData.TALENT_TREES);
    if (!res.ok) return res;
    recalcStats();
    actions.log?.(
      `✦ [특성 습득] [${res.node.name}] (${res.newRank}/${res.maxRank}랭크) 효과를 활성화했습니다. (잔여 ${res.availablePoints}pt)`,
      'enchant-ok'
    );
    state.callbacks?.onHudUpdate?.();
    actions.saveCurrentCharacter?.(true);
    return res;
  }

  function batchSellBagEquips({ rarities = null, protectAffixed = null } = {}) {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', soldCount: 0, totalGold: 0 };

    const activeRarities = Array.isArray(rarities)
      ? rarities
      : resolveEnabledAutoSellRarities(player.autoSettings);
    if (activeRarities.length === 0) {
      const msg = '자동 판매할 장비 등급(일반·희귀·영웅)을 먼저 1개 이상 선택해주세요.';
      actions.log?.(`⚠ ${msg}`, 'warn');
      return { ok: false, code: 'NO_RARITY_SELECTED', soldCount: 0, totalGold: 0, msg };
    }

    const effProtectAffixed =
      typeof protectAffixed === 'boolean'
        ? protectAffixed
        : player.autoSettings?.autoSellProtectAffixed !== false;

    const part = partitionBagEquipsForBatchSell(player.bagEquips, {
      rarities: activeRarities,
      protectAffixed: effProtectAffixed,
      maxEnhance: 0,
      equipTemplates: GameData.EQUIP_TEMPLATES,
      itemsById: GameData.ITEMS
    });

    if (part.soldCount === 0) {
      const msg = '가방에 선택 등급 조건(미강화 +0 · 비전설)에 해당하는 판매 가능 장비가 없습니다.';
      actions.log?.(`ℹ ${msg}`, 'info');
      return {
        ok: true,
        soldCount: 0,
        totalGold: 0,
        byRarityCounts: part.byRarityCounts,
        msg
      };
    }

    player.bagEquips = part.keptItems;
    player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + part.totalGold));
    player.gold = player.cur;
    PowerSaveManager.recordGoldGain(part.totalGold);
    HuntingReportTracker.recordBatchSell({
      count: part.soldCount,
      gold: part.totalGold
    });
    SoundEngine.playGoldDrop();

    const summaryParts = ['common', 'rare', 'hero']
      .filter((r) => (part.byRarityCounts[r] || 0) > 0)
      .map((r) => `${EQUIP_SELL_RARITY_LABELS[r]} ${part.byRarityCounts[r]}개`);
    const msg = `💰 [일괄 판매] 미강화(+0) 가방 장비 ${part.soldCount}개(${summaryParts.join(' · ')}) 매각 완료 ➔ +${part.totalGold.toLocaleString()} 뎅`;
    actions.log?.(msg, 'gold');

    actions.saveCurrentCharacter?.(true);
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      soldCount: part.soldCount,
      totalGold: part.totalGold,
      byRarityCounts: part.byRarityCounts,
      msg
    };
  }

  function findPlayerEquipByUid(player, equipUid) {
    if (!player || !equipUid) return null;
    const cleanUid = String(equipUid);

    for (const [slot, eq] of Object.entries(player.equipment || {})) {
      if (eq && eq.uid === cleanUid) {
        return {
          item: eq,
          location: 'equipped',
          equipSlot: slot,
          bagIndex: -1,
          warehouseIndex: -1
        };
      }
    }

    const bagList = Array.isArray(player.bagEquips) ? player.bagEquips : [];
    const bagIdx = bagList.findIndex((eq) => eq && eq.uid === cleanUid);
    if (bagIdx >= 0) {
      return {
        item: bagList[bagIdx],
        location: 'bag',
        equipSlot: null,
        bagIndex: bagIdx,
        warehouseIndex: -1
      };
    }

    const whList = Array.isArray(player.warehouse?.equips) ? player.warehouse.equips : [];
    const whIdx = whList.findIndex((eq) => eq && eq.uid === cleanUid);
    if (whIdx >= 0) {
      return {
        item: whList[whIdx],
        location: 'warehouse',
        equipSlot: null,
        bagIndex: -1,
        warehouseIndex: whIdx
      };
    }

    return null;
  }

  function toggleEquipLock(equipUid) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', msg: '활성 캐릭터가 없습니다.' };
    }
    const found = findPlayerEquipByUid(player, equipUid);
    if (!found) {
      return { ok: false, code: 'NO_TARGET', msg: '잠금 상태를 변경할 장비를 찾을 수 없습니다.' };
    }

    const nextLocked = !isEquipLocked(found.item);
    found.item.locked = nextLocked;
    state.saveGate?.markDirty?.('EQUIP_LOCK');

    const title = formatAffixedEquipName(
      found.item.name || found.item.templateId,
      found.item.affixId,
      found.item.enchant
    );
    const msg = nextLocked
      ? `🔒 [${title}] 잠금 보호가 설정되었습니다. (판매·분해·강화·재연마·거래 차단)`
      : `🔓 [${title}] 잠금 보호가 해제되었습니다.`;
    actions.log?.(msg, 'info');

    actions.saveCurrentCharacter?.(true);
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      uid: found.item.uid,
      locked: nextLocked,
      location: found.location,
      item: found.item,
      msg
    };
  }

  async function identifyEquip(equipUid) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    }

    const found = findPlayerEquipByUid(player, equipUid);
    if (!found) {
      return {
        ok: false,
        code: 'NO_TARGET',
        error: '감정할 대상 장비를 찾을 수 없습니다.'
      };
    }
    if (found.location === 'warehouse') {
      return {
        ok: false,
        code: 'ITEM_IN_WAREHOUSE',
        error: '창고에 보관 중인 미감정 장비는 가방으로 꺼낸 뒤 감정할 수 있습니다.'
      };
    }

    const itemId = String(found.item.templateId || found.item.itemId || '');
    const tpl = GameData.EQUIP_TEMPLATES?.[itemId] || null;
    const preEval = evaluateEquipIdentify({
      item: found.item,
      template: tpl,
      player
    });

    if (!preEval.canIdentify) {
      actions.log?.(`⚠ [장비 감정 불가] ${preEval.reason}`, 'warn');
      return {
        ok: false,
        code: preEval.code,
        error: preEval.reason,
        evaluation: preEval
      };
    }

    const prevUid = found.item.uid;
    const baseName = found.item.name || tpl?.name || itemId;
    const itemEnhance = Math.max(
      0,
      Math.floor(Number(found.item.enchant ?? found.item.enhance ?? 0))
    );

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
      if (!flushRes.ok) {
        actions.log?.(`⚠ [장비 감정 중단] ${flushRes.error}`, 'warn');
        return flushRes;
      }

      const liveFound = findPlayerEquipByUid(player, prevUid) || found;
      const targetPayload = {
        ...(liveFound.item.rowId ? { character_item_id: liveFound.item.rowId } : {}),
        item_id: itemId,
        enhance: itemEnhance,
        equipped: liveFound.location === 'equipped',
        equip_slot:
          liveFound.location === 'equipped'
            ? liveFound.equipSlot
            : liveFound.item.slot || tpl?.slot || null,
        bag_slot:
          liveFound.location === 'bag'
            ? 50 + Math.max(0, liveFound.bagIndex)
            : null
      };

      const rpcRes = await StorageService.identifyEquip(targetPayload);
      if (!rpcRes || rpcRes.ok !== true) {
        const failMsg = rpcRes?.error || '서버에서 장비 감정 요청이 거부되었습니다.';
        actions.log?.(`⚠ [장비 감정 실패] ${failMsg}`, 'warn');
        return {
          ok: false,
          code: rpcRes?.code || 'IDENTIFY_FAILED',
          error: failMsg
        };
      }

      if (Array.isArray(rpcRes.items)) {
        applyAuthoritativeInventorySnapshot({
          cur: rpcRes.cur,
          items: rpcRes.items,
          warehouse: rpcRes.warehouse,
          preserveUidHint: {
            uid: prevUid,
            targetRowId: rpcRes.target_row_id,
            equipped: liveFound.location === 'equipped',
            equipSlot: liveFound.equipSlot,
            bagIndex: liveFound.bagIndex
          }
        });
      } else {
        await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      }

      const newAffixId = normalizeEquipAffixId(rpcRes.new_affix_id);
      const rarityForFormat = preEval.rarity || 'hero';
      const randomStats = sanitizeEquipRandomStats(
        rpcRes.random_stats ?? (rpcRes.affix_tier ? { affix_tier: rpcRes.affix_tier } : {}),
        { identified: true }
      );
      const affixTier = Number(randomStats.affix_tier || rpcRes.affix_tier || 2);
      const newAffix = getEquipAffix(newAffixId, affixTier);
      const fullRevealedName = formatAffixedEquipName(baseName, newAffixId, itemEnhance);
      const scrollRemaining = Number(
        rpcRes.scroll_remaining ?? player.consumables?.[IDENTIFY_SCROLL_ITEM_ID] ?? 0
      );
      const popupModel = buildIdentifyResultPopupModel({
        uid: prevUid,
        baseName,
        affixId: newAffixId,
        affixTier,
        rarity: rarityForFormat,
        enhance: itemEnhance,
        scrollRemaining
      });

      SoundEngine.playEnchantSuccess?.(newAffix?.isMaxTier ? 10 : preEval.rarity === 'legend' ? 8 : 5);
      actions.spawnBurstParticles?.(
        player.x,
        player.y,
        newAffix?.color || VALTRA_PALETTE_BY_KEY.gold_legend,
        newAffix?.isMaxTier ? 32 : 24
      );
      actions.addFloatingText?.(
        player.x,
        player.y - 0.28,
        `🔍 [${newAffix?.prefix || '감정'} ${affixTier}단계] 해방!`,
        'crit'
      );
      actions.log?.(
        `🔍 [장비 감정 완료] [${fullRevealedName}] ✦ [${newAffix?.prefix || '감정'}] ${affixTier}단계 (${newAffix?.summary || '-'}) 확정! [최소 ${newAffix?.minSummary || '-'} ~ 최대 ${newAffix?.maxSummary || '-'}]`,
        'enchant-ok'
      );

      return {
        ok: true,
        uid: prevUid,
        itemId,
        baseName,
        fullName: fullRevealedName,
        enhance: itemEnhance,
        rarity: rarityForFormat,
        newAffixId,
        affixTier,
        newAffix,
        randomStats,
        popupModel,
        scrollRemaining
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
    }
  }

  async function reforgeEquipAffix(equipUid) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    }

    const found = findPlayerEquipByUid(player, equipUid);
    if (!found) {
      return {
        ok: false,
        code: 'NO_TARGET',
        error: '감정 재연마할 대상 장비를 찾을 수 없습니다.'
      };
    }
    if (found.location === 'warehouse') {
      return {
        ok: false,
        code: 'ITEM_IN_WAREHOUSE',
        error: '창고에 보관 중인 장비는 가방으로 꺼낸 뒤 감정 재연마할 수 있습니다.'
      };
    }

    const itemId = String(found.item.templateId || found.item.itemId || '');
    const tpl = GameData.EQUIP_TEMPLATES?.[itemId] || null;
    const preEval = evaluateEquipReforge({
      item: found.item,
      template: tpl,
      player,
      itemsById: GameData.ITEMS
    });

    if (!preEval.canReforge) {
      actions.log?.(`⚠ [감정 재연마 불가] ${preEval.reason}`, 'warn');
      return {
        ok: false,
        code: preEval.code,
        error: preEval.reason,
        evaluation: preEval
      };
    }

    const prevUid = found.item.uid;
    const prevAffixId = preEval.currentAffixId;
    const prevAffix = getEquipAffix(prevAffixId);
    const baseName = found.item.name || tpl?.name || itemId;
    const itemEnhance = Math.max(
      0,
      Math.floor(Number(found.item.enchant ?? found.item.enhance ?? 0))
    );

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
      if (!flushRes.ok) {
        actions.log?.(`⚠ [감정 재연마 중단] ${flushRes.error}`, 'warn');
        return flushRes;
      }

      const liveFound = findPlayerEquipByUid(player, prevUid) || found;
      const targetPayload = {
        ...(liveFound.item.rowId ? { character_item_id: liveFound.item.rowId } : {}),
        item_id: itemId,
        enhance: itemEnhance,
        equipped: liveFound.location === 'equipped',
        equip_slot:
          liveFound.location === 'equipped'
            ? liveFound.equipSlot
            : liveFound.item.slot || tpl?.slot || null,
        bag_slot:
          liveFound.location === 'bag'
            ? 50 + Math.max(0, liveFound.bagIndex)
            : null
      };

      const rpcRes = await StorageService.reforgeEquipAffix(targetPayload);
      if (!rpcRes || rpcRes.ok !== true) {
        const failMsg = rpcRes?.error || '서버에서 감정 재연마 요청이 거부되었습니다.';
        actions.log?.(`⚠ [감정 재연마 실패] ${failMsg}`, 'warn');
        return {
          ok: false,
          code: rpcRes?.code || 'REFORGE_FAILED',
          error: failMsg
        };
      }

      if (Array.isArray(rpcRes.items)) {
        applyAuthoritativeInventorySnapshot({
          cur: rpcRes.cur,
          items: rpcRes.items,
          warehouse: rpcRes.warehouse,
          preserveUidHint: {
            uid: prevUid,
            targetRowId: rpcRes.target_row_id,
            equipped: liveFound.location === 'equipped',
            equipSlot: liveFound.equipSlot,
            bagIndex: liveFound.bagIndex
          }
        });
      } else {
        await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      }

      const newAffixId = normalizeEquipAffixId(rpcRes.new_affix_id);
      const newAffixTier = Number.isFinite(Number(rpcRes.new_affix_tier ?? rpcRes.random_stats?.affix_tier))
        ? Number(rpcRes.new_affix_tier ?? rpcRes.random_stats?.affix_tier)
        : null;
      const newAffix = newAffixTier !== null ? getEquipAffix(newAffixId, newAffixTier) : getEquipAffix(newAffixId);
      const prevLabel = prevAffix
        ? `[${prevAffix.prefix}${preEval.currentAffixTier ? ` ${preEval.currentAffixTier}단계` : ''}]`
        : '[무접두]';
      const nextLabel = newAffix
        ? `[${newAffix.prefix}${newAffixTier ? ` ${newAffixTier}단계` : ''}]`
        : '[감정]';
      const nextSummary = newAffix ? newAffix.summary : '';

      SoundEngine.playEnchantSuccess?.();
      actions.spawnBurstParticles?.(
        player.x,
        player.y,
        newAffix?.color || VALTRA_PALETTE_BY_KEY.gold_legend,
        20
      );
      actions.addFloatingText?.(
        player.x,
        player.y - 0.28,
        `🔮 ${nextLabel} 재연마!`,
        'crit'
      );
      actions.log?.(
        `🔮 [감정 재연마] [+${itemEnhance} ${baseName}] ${prevLabel} ➔ ${nextLabel} (${nextSummary}) 부여! (-${Number(rpcRes.cronia_cost || preEval.croniaCost).toLocaleString()} 뎅)`,
        'enchant-ok'
      );

      return {
        ok: true,
        uid: prevUid,
        itemId,
        baseName,
        enhance: itemEnhance,
        previousAffixId: prevAffixId,
        previousAffixTier: preEval.currentAffixTier,
        newAffixId,
        newAffixTier,
        newAffix,
        croniaCost: Number(rpcRes.cronia_cost || preEval.croniaCost),
        cur: player.cur
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  function getEquipCollectionState() {
    const player = state.player;
    return computeEquipCollectionModifiers(player?.equipCollection, GameData.ITEMS);
  }

  function getAncientRelicState() {
    const player = state.player;
    const relicState = sanitizeAncientRelicState(player?.ancientRelic ?? player?.ancient_relic);
    const modifiers = computeAncientRelicAndAwakeningModifiers(
      relicState,
      player?.equipment,
      GameData.ITEMS
    );
    const relicEvaluations = ANCIENT_RELIC_CATALOG.map((spec) =>
      evaluateRelicImprint({
        relicId: spec.id,
        player,
        itemsById: GameData.ITEMS
      })
    );
    const slotEvaluations = EQUIPMENT_SLOT_ORDER.map((slot) =>
      evaluateSlotAwakening({
        slot,
        player,
        itemsById: GameData.ITEMS
      })
    );
    return {
      relicState,
      modifiers,
      catalog: ANCIENT_RELIC_CATALOG,
      relicEvaluations,
      slotEvaluations
    };
  }

  async function imprintAncientRelic(relicId) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    }
    const cleanRelicId = String(relicId || '').trim().toLowerCase();
    const preEval = evaluateRelicImprint({
      relicId: cleanRelicId,
      player,
      itemsById: GameData.ITEMS
    });
    if (!preEval.canImprint) {
      actions.log?.(`⚠ [고대 유물 각인 불가] ${preEval.reason}`, 'warn');
      return {
        ok: false,
        code: preEval.code,
        error: preEval.reason,
        evaluation: preEval
      };
    }

    const spec = ANCIENT_RELICS_BY_ID[cleanRelicId];
    const prevMilestones = computeAncientRelicAndAwakeningModifiers(
      player.ancientRelic,
      player.equipment,
      GameData.ITEMS
    ).unlockedMilestones.length;

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
      if (activeToken) {
        const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
        if (!flushRes.ok) {
          actions.log?.(`⚠ [고대 유물 각인 중단] ${flushRes.error}`, 'warn');
          return flushRes;
        }
        const curRelic = sanitizeAncientRelicState(player.ancientRelic);
        const rpcRes = await StorageService.imprintAncientRelic(cleanRelicId, curRelic.earnedExp);
        if (!rpcRes || rpcRes.ok !== true) {
          const failMsg = rpcRes?.error || '서버에서 고대 유물 각인 요청이 거부되었습니다.';
          actions.log?.(`⚠ [고대 유물 각인 실패] ${failMsg}`, 'warn');
          return {
            ok: false,
            code: rpcRes?.code || 'RELIC_IMPRINT_FAILED',
            error: failMsg
          };
        }

        if (Array.isArray(rpcRes.items)) {
          applyAuthoritativeInventorySnapshot({
            cur: rpcRes.cur,
            items: rpcRes.items,
            warehouse: rpcRes.warehouse,
            ancientRelic: rpcRes.ancient_relic
          });
        } else {
          player.ancientRelic = sanitizeAncientRelicState(rpcRes.ancient_relic);
          await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
        }
        if (Number.isFinite(Number(rpcRes.power_score)) && rpcRes.power_score > 0) {
          player.powerScore = Math.floor(Number(rpcRes.power_score));
        }
        recalcStats();
        if (Number.isFinite(Number(rpcRes.hp)) && rpcRes.hp > 0) {
          player.hp = Math.min(state.derivedStats.maxHp, Math.max(player.hp, Math.round(rpcRes.hp)));
        }
      } else {
        // 오프라인/단위테스트 전용 로컬 정산
        const curRelic = sanitizeAncientRelicState(player.ancientRelic);
        for (const mat of preEval.materialChecks) {
          player.consumables[mat.itemId] = Math.max(
            0,
            Math.floor(Number(player.consumables[mat.itemId] || 0)) - mat.requiredQty
          );
          if (player.consumables[mat.itemId] <= 0) delete player.consumables[mat.itemId];
        }
        player.cur = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)) - preEval.croniaCost);
        player.gold = player.cur;
        const nextRelics = { ...curRelic.relics, [cleanRelicId]: preEval.targetRank };
        const nextSpent = curRelic.spentExp + preEval.expCost;
        player.ancientRelic = sanitizeAncientRelicState({
          earnedExp: curRelic.earnedExp,
          spentExp: nextSpent,
          relics: nextRelics,
          slotAwakenings: curRelic.slotAwakenings
        });
        const prevMaxHp = state.derivedStats?.maxHp || player.hp;
        recalcStats();
        const hpDelta = Math.max(0, (state.derivedStats?.maxHp || prevMaxHp) - prevMaxHp);
        if (player.hp > 0 && hpDelta > 0) {
          player.hp = Math.min(state.derivedStats.maxHp, player.hp + hpDelta);
        }
        state.saveGate?.markDirty?.('ANCIENT_RELIC_IMPRINT');
      }

      const nextMod = computeAncientRelicAndAwakeningModifiers(
        player.ancientRelic,
        player.equipment,
        GameData.ITEMS
      );
      const bonusSummary = formatRelicBonusSummary(preEval.nextBonus);
      SoundEngine.playEnchantSuccess?.(Math.min(12, 6 + preEval.targetRank));
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.gold_legend, 26);
      actions.addFloatingText?.(
        player.x,
        player.y - 0.3,
        `🏺 ${spec?.shortName || '고대 유물'} ${preEval.targetRank}단계!`,
        'crit'
      );
      actions.log?.(
        `🏺 [고대 유물 각인] [${spec?.name || cleanRelicId}] ${preEval.targetRank}단계 달성! (${bonusSummary} · 총 ${nextMod.totalRelicRank}/${nextMod.maxTotalRelicRank}단계)`,
        'enchant-ok'
      );
      let unlockedMilestone = null;
      if (nextMod.unlockedMilestones.length > prevMilestones) {
        const latestMs = nextMod.unlockedMilestones[nextMod.unlockedMilestones.length - 1];
        if (latestMs) {
          unlockedMilestone = latestMs;
          actions.log?.(
            `★ [유물 공명 마일스톤 개방] '${latestMs.title}' (${latestMs.requiredTotalRank}단계) 달성! 추가 보너스: ${latestMs.summary}`,
            'gold'
          );
        }
      }
      const postRelicSnap = sanitizeAncientRelicState(player.ancientRelic);
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return {
        ok: true,
        relicId: cleanRelicId,
        relicName: spec?.name || cleanRelicId,
        iconKey: spec?.iconKey || 'ancient_dragon_relic',
        prevRank: preEval.currentRank,
        newRank: preEval.targetRank,
        prevBonus: preEval.currentBonus,
        nextBonus: preEval.nextBonus,
        expCost: preEval.expCost,
        availableExpAfter: postRelicSnap.availableExp,
        unlockedMilestone,
        bonusSummary,
        ancientRelic: player.ancientRelic,
        modifiers: nextMod
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
    }
  }

  async function awakenEquipmentSlot(slot) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    }
    const cleanSlot = String(slot || '').trim().toLowerCase();
    const preEval = evaluateSlotAwakening({
      slot: cleanSlot,
      player,
      itemsById: GameData.ITEMS
    });
    if (!preEval.canAwaken) {
      actions.log?.(`⚠ [장비 각성 불가] ${preEval.reason}`, 'warn');
      return {
        ok: false,
        code: preEval.code,
        error: preEval.reason,
        evaluation: preEval
      };
    }

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
      if (activeToken) {
        const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
        if (!flushRes.ok) {
          actions.log?.(`⚠ [장비 각성 중단] ${flushRes.error}`, 'warn');
          return flushRes;
        }
        const rpcRes = await StorageService.awakenEquipmentSlot(cleanSlot);
        if (!rpcRes || rpcRes.ok !== true) {
          const failMsg = rpcRes?.error || '서버에서 장비 각성 요청이 거부되었습니다.';
          actions.log?.(`⚠ [장비 각성 실패] ${failMsg}`, 'warn');
          return {
            ok: false,
            code: rpcRes?.code || 'SLOT_AWAKEN_FAILED',
            error: failMsg
          };
        }

        if (Array.isArray(rpcRes.items)) {
          applyAuthoritativeInventorySnapshot({
            cur: rpcRes.cur,
            items: rpcRes.items,
            warehouse: rpcRes.warehouse,
            ancientRelic: rpcRes.ancient_relic
          });
        } else {
          player.ancientRelic = sanitizeAncientRelicState(rpcRes.ancient_relic);
          await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
        }
        if (Number.isFinite(Number(rpcRes.power_score)) && rpcRes.power_score > 0) {
          player.powerScore = Math.floor(Number(rpcRes.power_score));
        }
        recalcStats();
        if (Number.isFinite(Number(rpcRes.hp)) && rpcRes.hp > 0) {
          player.hp = Math.min(state.derivedStats.maxHp, Math.max(player.hp, Math.round(rpcRes.hp)));
        }
      } else {
        // 오프라인/단위테스트 전용 로컬 정산
        const curRelic = sanitizeAncientRelicState(player.ancientRelic);
        for (const mat of preEval.materialChecks) {
          player.consumables[mat.itemId] = Math.max(
            0,
            Math.floor(Number(player.consumables[mat.itemId] || 0)) - mat.requiredQty
          );
          if (player.consumables[mat.itemId] <= 0) delete player.consumables[mat.itemId];
        }
        player.cur = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)) - preEval.croniaCost);
        player.gold = player.cur;
        const nextSlots = { ...curRelic.slotAwakenings, [cleanSlot]: preEval.targetStar };
        player.ancientRelic = sanitizeAncientRelicState({
          earnedExp: curRelic.earnedExp,
          spentExp: curRelic.spentExp,
          relics: curRelic.relics,
          slotAwakenings: nextSlots
        });
        const prevMaxHp = state.derivedStats?.maxHp || player.hp;
        recalcStats();
        const hpDelta = Math.max(0, (state.derivedStats?.maxHp || prevMaxHp) - prevMaxHp);
        if (player.hp > 0 && hpDelta > 0) {
          player.hp = Math.min(state.derivedStats.maxHp, player.hp + hpDelta);
        }
        state.saveGate?.markDirty?.('EQUIP_SLOT_AWAKEN');
      }

      const nextMod = computeAncientRelicAndAwakeningModifiers(
        player.ancientRelic,
        player.equipment,
        GameData.ITEMS
      );
      const bonusSummary = formatAwakeningBonusSummary(preEval.nextBonus);
      SoundEngine.playEnchantSuccess?.(Math.min(12, 7 + preEval.targetStar));
      actions.spawnBurstParticles?.(player.x, player.y, VALTRA_PALETTE_BY_KEY.gold_legend, 28);
      actions.addFloatingText?.(
        player.x,
        player.y - 0.3,
        `★${preEval.targetStar} ${preEval.slotLabel} 각성!`,
        'crit'
      );
      actions.log?.(
        `⚡ [장비 각성] [${preEval.slotLabel}] 슬롯 ★${preEval.targetStar}성 각성 완료! (공명 능력치: ${bonusSummary} · 활성 ★${nextMod.activeAwakenedStars}/${nextMod.maxAwakenedStars})`,
        'enchant-ok'
      );
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      const eqNow = player.equipment?.[cleanSlot] || preEval.equippedItem || null;
      const eqTplNow = eqNow ? GameData.EQUIP_TEMPLATES?.[eqNow.templateId || eqNow.itemId] : null;
      const eqNameNow = eqNow
        ? formatAffixedEquipName(
            eqNow.name || eqTplNow?.name || cleanSlot,
            eqNow.affixId,
            eqNow.enchant ?? eqNow.enhance ?? 0,
            { identified: eqNow.identified !== false }
          )
        : '';
      return {
        ok: true,
        slot: cleanSlot,
        slotLabel: preEval.slotLabel,
        iconKey: eqNow?.iconType || eqTplNow?.iconType || eqTplNow?.sprite || 'ui_equipment',
        equippedItemName: eqNameNow,
        prevStar: preEval.currentStar,
        newStar: preEval.targetStar,
        prevBonus: preEval.currentBonus,
        nextBonus: preEval.nextBonus,
        bonusSummary,
        ancientRelic: player.ancientRelic,
        modifiers: nextMod
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
    }
  }

  async function registerEquipCollection(itemId, tier = 'base', targetUid = null) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    }

    const cleanId = String(itemId || '').trim();
    const cleanTier = tier === 'master' ? 'master' : 'base';
    const preEval = evaluateCollectionRegistration({
      player,
      itemId: cleanId,
      tier: cleanTier,
      targetUid,
      itemsById: GameData.ITEMS
    });

    if (!preEval.canRegister) {
      actions.log?.(`⚠ [수집 도감 등록 불가] ${preEval.reason}`, 'warn');
      return {
        ok: false,
        code: preEval.code,
        error: preEval.reason,
        evaluation: preEval
      };
    }

    const cand = preEval.candidate;
    const tpl = GameData.ITEMS?.[cleanId] || GameData.EQUIP_TEMPLATES?.[cleanId] || null;
    const consumedName = formatAffixedEquipName(
      cand.item.name || tpl?.name || cleanId,
      cand.item.affixId,
      cand.enhance
    );
    const prevMilestones = computeEquipCollectionModifiers(player.equipCollection, GameData.ITEMS)
      .activeMilestones.length;

    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
      if (activeToken) {
        const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
        if (!flushRes.ok) {
          actions.log?.(`⚠ [수집 도감 등록 중단] ${flushRes.error}`, 'warn');
          return flushRes;
        }

        const liveEval = evaluateCollectionRegistration({
          player,
          itemId: cleanId,
          tier: cleanTier,
          targetUid: cand.item.uid,
          itemsById: GameData.ITEMS
        });
        const liveCand = liveEval.canRegister ? liveEval.candidate : cand;

        const targetPayload = {
          ...(liveCand.item.rowId ? { character_item_id: liveCand.item.rowId } : {}),
          item_id: cleanId,
          tier: cleanTier,
          bag_slot: 50 + Math.max(0, liveCand.bagIndex)
        };

        const rpcRes = await StorageService.registerEquipCollection(targetPayload);
        if (!rpcRes || rpcRes.ok !== true) {
          const failMsg = rpcRes?.error || '서버에서 장비 도감 등록 요청이 거부되었습니다.';
          actions.log?.(`⚠ [수집 도감 등록 실패] ${failMsg}`, 'warn');
          return {
            ok: false,
            code: rpcRes?.code || 'COLLECTION_REGISTER_FAILED',
            error: failMsg
          };
        }

        if (Array.isArray(rpcRes.items)) {
          applyAuthoritativeInventorySnapshot({
            cur: rpcRes.cur,
            items: rpcRes.items,
            warehouse: rpcRes.warehouse,
            equipCollection: rpcRes.equip_collection
          });
        } else {
          player.equipCollection = sanitizeEquipCollection(rpcRes.equip_collection, GameData.ITEMS);
          await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
        }

        recalcStats();
        if (Number.isFinite(Number(rpcRes.hp)) && rpcRes.hp > 0) {
          player.hp = Math.min(state.derivedStats.maxHp, Math.max(player.hp, Math.round(rpcRes.hp)));
        }
      } else {
        // 오프라인/로컬 테스트 모드 (세션 토큰 미보유 시에만 동작)
        const bagIdx = player.bagEquips.findIndex((eq) => eq && eq.uid === cand.item.uid);
        if (bagIdx < 0) {
          return { ok: false, code: 'ITEM_NOT_IN_BAG', error: '가방에서 대상 장비를 찾을 수 없습니다.' };
        }
        player.bagEquips.splice(bagIdx, 1);
        player.equipCollection = sanitizeEquipCollection(
          [...(player.equipCollection || []), preEval.key],
          GameData.ITEMS
        );
        const prevMaxHp = state.derivedStats?.maxHp || player.hp;
        recalcStats();
        const hpDelta = Math.max(0, (state.derivedStats?.maxHp || prevMaxHp) - prevMaxHp);
        if (player.hp > 0 && hpDelta > 0) {
          player.hp = Math.min(state.derivedStats.maxHp, player.hp + hpDelta);
        }
        state.saveGate?.markDirty?.('EQUIP_COLLECTION');
        actions.saveCurrentCharacter?.(true);
      }

      const nextMod = computeEquipCollectionModifiers(player.equipCollection, GameData.ITEMS);
      const tierLabel = COLLECTION_TIER_LABELS[cleanTier] || cleanTier;
      const rewardSummary = formatCollectionRewardSummary(preEval.reward);

      SoundEngine.playEnchantSuccess?.(cleanTier === 'master' ? 8 : 6);
      actions.spawnBurstParticles?.(
        player.x,
        player.y,
        VALTRA_PALETTE_BY_KEY.gold_legend,
        22
      );
      actions.addFloatingText?.(
        player.x,
        player.y - 0.28,
        `🏛 도감 각인! (${nextMod.totalCount}/${nextMod.maxCount})`,
        'crit'
      );
      actions.log?.(
        `🏛 [수집 도감 각인] [${consumedName}] 소모 ➔ ${tierLabel} 완료! (영구 보너스: ${rewardSummary} · 총 ${nextMod.totalCount}/${nextMod.maxCount} 인장)`,
        'enchant-ok'
      );

      if (nextMod.activeMilestones.length > prevMilestones) {
        const latestMs = nextMod.activeMilestones[nextMod.activeMilestones.length - 1];
        if (latestMs) {
          actions.log?.(
            `★ [수집 마일스톤 달성] '${latestMs.title}' (${latestMs.requiredCount}인장) 해금! 추가 영구 보너스: ${latestMs.summary}`,
            'legend'
          );
        }
      }

      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return {
        ok: true,
        key: preEval.key,
        itemId: cleanId,
        tier: cleanTier,
        consumedName,
        rewardSummary,
        collectionModifiers: nextMod
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  async function executeAutoRestockAndResume({
    originMapId = '',
    manualOnly = false
  } = {}) {
    if (state.autoRestockInFlight) {
      return { ok: false, code: 'IN_FLIGHT', error: '이미 자동 보급이 진행 중입니다.' };
    }
    const player = state.player;
    const actorState = state.actorState;
    if (!player || !actorState || !(player.hp > 0)) {
      return { ok: false, code: 'INVALID_PLAYER', error: '보급 가능한 캐릭터 상태가 아닙니다.' };
    }

    const curMap = GameData.MAPS?.[player.mapId];
    if (!curMap || !(curMap.isSafeZone || curMap.safe || curMap.id === 'whisper_isle')) {
      return {
        ok: false,
        code: 'NOT_IN_SAFE_ZONE',
        error: '안전지대(속삭임 섬)에서만 물약 자동 보급을 실행할 수 있습니다.'
      };
    }

    state.autoRestockInFlight = true;
    try {
      const settings = player.autoSettings || {};
      const plan = planAutoRestockPurchases({
        player,
        settings,
        itemsById: GameData.ITEMS
      });

      let spentGold = 0;
      const purchasedItems = [];
      const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';

      if (plan.purchases.length > 0) {
        if (activeToken && typeof StorageService.buyShopItem === 'function') {
          const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
          if (!flushRes.ok) {
            actions.log?.(`⚠ [자동 보급 중단] ${flushRes.error}`, 'warn');
            return flushRes;
          }

          let buyFailed = null;
          for (const line of plan.purchases) {
            const buyRes = await StorageService.buyShopItem(line.itemId, line.buyQty);
            if (!buyRes || buyRes.ok !== true) {
              buyFailed = buyRes || { code: 'SHOP_BUY_FAILED', error: '상점 구매 실패' };
              break;
            }
            const actualQty = Math.max(0, Math.floor(Number(buyRes.qty ?? line.buyQty)));
            const actualCost = Math.max(0, Math.floor(Number(buyRes.total_cost ?? line.estimatedCost)));
            spentGold += actualCost;
            purchasedItems.push({ itemId: line.itemId, name: line.name, qty: actualQty, cost: actualCost });
          }

          await reloadAuthoritativeCharacter({ preserveLocalPosition: true });

          if (buyFailed) {
            actions.log?.(
              `⚠ [자동 보급 부분 중단] ${buyFailed.error || buyFailed.code} — 안전을 위해 속삭임 섬에서 대기합니다.`,
              'warn'
            );
            return { ok: false, code: buyFailed.code || 'SHOP_BUY_FAILED', error: buyFailed.error };
          }
        } else {
          // 오프라인/로컬 모드
          for (const line of plan.purchases) {
            const nowCur = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)));
            if (nowCur < line.estimatedCost) break;
            player.cur = nowCur - line.estimatedCost;
            player.gold = player.cur;
            player.consumables[line.itemId] = (player.consumables[line.itemId] || 0) + line.buyQty;
            spentGold += line.estimatedCost;
            purchasedItems.push({
              itemId: line.itemId,
              name: line.name,
              qty: line.buyQty,
              cost: line.estimatedCost
            });
          }
          if (purchasedItems.length > 0) {
            state.saveGate?.markDirty?.('AUTO_RESTOCK');
            actions.saveCurrentCharacter?.(true);
          }
        }
      }

      if (purchasedItems.length > 0) {
        SoundEngine.playGoldDrop?.();
        const itemSummary = purchasedItems.map((it) => `${it.name} +${it.qty}개`).join(' · ');
        actions.log?.(
          `🧪 [자동 보급 완료] ${itemSummary} 구매 (-${spentGold.toLocaleString()} 뎅)`,
          'gold'
        );
      }

      const totalPotionsNow =
        Math.max(0, Math.floor(Number(player.consumables?.red_potion || 0))) +
        Math.max(0, Math.floor(Number(player.consumables?.conc_potion || 0)));

      if (manualOnly) {
        HuntingReportTracker.recordAutoRestock({
          spentGold,
          purchasedItems,
          returnedMapName: ''
        });
        state.callbacks?.onInventoryChanged?.();
        state.callbacks?.onHudUpdate?.();
        return {
          ok: true,
          spentGold,
          purchasedItems,
          returnedToMap: false,
          totalPotionsAfter: totalPotionsNow
        };
      }

      const retEval = evaluateAutoReturnToHuntingMap({
        settings: { ...settings, autoRestockEnabled: true },
        originMapId,
        maps: GameData.MAPS,
        sanctuaryShackleSec: Number(actorState.sanctuaryShackleTimer || 0),
        totalPotionsAfter: totalPotionsNow,
        recentReturnTimestamps: state.recentEmergencyReturnTimestamps || [],
        lastAutoReturnAtMs: Number(state.lastAutoReturnAtMs || 0),
        nowMs: Date.now()
      });

      if (!retEval.shouldReturn) {
        HuntingReportTracker.recordAutoRestock({
          spentGold,
          purchasedItems,
          returnedMapName: ''
        });
        actorState.autoSafeStandby = true;
        actorState.autoHunt = false;
        PowerSaveManager.setAutoHuntActive(false);
        actions.log?.(`🛡 [자동 보급 후 마을 대기] ${retEval.reason}`, 'info');
        state.callbacks?.onInventoryChanged?.();
        state.callbacks?.onHudUpdate?.();
        return {
          ok: true,
          spentGold,
          purchasedItems,
          returnedToMap: false,
          haltCode: retEval.code,
          haltReason: retEval.reason,
          totalPotionsAfter: totalPotionsNow
        };
      }

      // 복귀 전 체력이 낮으면 보유 회복약을 최대 3개까지 실제 복용해 안전 체력(80%+) 확보
      const maxHp = Math.max(1, Number(state.derivedStats?.maxHp) || 1);
      let guardDrinks = 0;
      while (player.hp < maxHp * 0.8 && guardDrinks < 3) {
        const drinkId =
          (player.consumables?.conc_potion || 0) > 0
            ? 'conc_potion'
            : (player.consumables?.red_potion || 0) > 0
              ? 'red_potion'
              : null;
        if (!drinkId) break;
        const pTpl = GameData.CONSUMABLES?.[drinkId];
        const healVal = Math.max(35, Number(pTpl?.healAmount || pTpl?.heal || 65));
        player.consumables[drinkId] -= 1;
        player.hp = Math.min(maxHp, player.hp + healVal);
        guardDrinks += 1;
      }

      const moved = actions.enterMap?.(retEval.targetMapId);
      if (moved === false) {
        HuntingReportTracker.recordAutoRestock({
          spentGold,
          purchasedItems,
          returnedMapName: ''
        });
        return {
          ok: false,
          code: 'WARP_BLOCKED',
          spentGold,
          purchasedItems,
          returnedToMap: false
        };
      }

      state.lastAutoReturnAtMs = Date.now();
      actorState.autoSafeStandby = false;
      actorState.autoHunt = true;
      PowerSaveManager.setAutoHuntActive(true);
      PowerSaveManager.clearEmergencyReturn?.();
      HuntingReportTracker.recordAutoRestock({
        spentGold,
        purchasedItems,
        returnedMapName: retEval.targetMapName
      });
      actions.log?.(
        `🔄 [자동 보급·사냥 재개] 물약 보충을 마치고 [${retEval.targetMapName}] 사냥터로 복귀하여 자동사냥을 재개합니다! (보유 회복약 ${
          Math.max(0, Number(player.consumables?.red_potion || 0)) +
          Math.max(0, Number(player.consumables?.conc_potion || 0))
        }개)`,
        'exp'
      );
      state.saveGate?.markDirty?.('AUTO_RESTOCK_RETURN');
      actions.saveCurrentCharacter?.(true);
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return {
        ok: true,
        spentGold,
        purchasedItems,
        returnedToMap: true,
        targetMapId: retEval.targetMapId,
        targetMapName: retEval.targetMapName
      };
    } finally {
      state.autoRestockInFlight = false;
    }
  }

  function runAutoRestockNow(opts = {}) {
    return executeAutoRestockAndResume({
      originMapId: opts?.originMapId || '',
      manualOnly: opts?.returnToMap !== true
    });
  }

  function getHuntingReportSnapshot() {
    return HuntingReportTracker.getSnapshot();
  }

  function resetHuntingReport() {
    const snap = HuntingReportTracker.resetSession();
    actions.log?.('📊 [방치 사냥 리포트] 누적 사냥 측정 기록을 초기화하고 새 측정을 시작합니다.', 'info');
    return snap;
  }

  // ---- [Phase C21] 속삭임 섬 무인 위탁 거래소(장터 게시판) 도메인 ----
  const localOfflineMarketStore = {
    seq: 1,
    rows: []
  };

  function resolveIsCallerSanctuaryHolder() {
    const g = state.socialState?.guild;
    const holderUntil = g?.sanctuary_holder_until || state.socialState?.sanctuaryWar?.holder_until;
    if (g?.is_sanctuary_holder) return true;
    if (holderUntil && Date.parse(holderUntil) > Date.now()) return true;
    return Boolean(state.player?.isSanctuaryHolder);
  }

  function ensureMarketBoardState() {
    if (!state.marketBoardState) {
      const holder = resolveIsCallerSanctuaryHolder();
      const align = Number(state.player?.alignment ?? 500);
      state.marketBoardState = {
        listings: [],
        myListings: [],
        activeListingCount: 0,
        maxActiveListings: MARKET_MAX_ACTIVE_LISTINGS,
        feeBps: holder && align >= 300 ? MARKET_SANCTUARY_FEE_BPS : MARKET_BASE_FEE_BPS,
        isSanctuaryHolder: holder,
        loadedAtMs: 0
      };
    }
    return state.marketBoardState;
  }

  function getMarketBoardState() {
    const mbs = ensureMarketBoardState();
    const bagEntries = collectMarketListableBagEntries(
      state.player,
      GameData.ITEMS,
      GameData.EQUIP_TEMPLATES
    );
    return {
      ...mbs,
      bagEntries
    };
  }

  async function fetchMarketBoard({ limit = 80 } = {}) {
    const mbs = ensureMarketBoardState();
    const player = state.player;
    const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
    const callerId = String(
      state.activeCharacterId ||
        SessionManager.getSession()?.characterId ||
        StorageService.getSession()?.characterId ||
        player?.characterId ||
        player?.nickname ||
        'local_hero'
    );

    if (activeToken && typeof StorageService.listMarketItems === 'function') {
      const res = await StorageService.listMarketItems(limit);
      if (!res || res.ok !== true) {
        return {
          ok: false,
          code: res?.code || 'MARKET_LIST_FAILED',
          error: res?.error || '위탁 거래소 목록을 불러오지 못했습니다.'
        };
      }
      const nowMs = res.server_time ? Date.parse(res.server_time) || Date.now() : Date.now();
      const effectiveCallerId = String(res.character_id || callerId);
      const listings = (res.listings || [])
        .map((r) =>
          normalizeMarketListingRow(r, {
            itemsById: GameData.ITEMS,
            equipTemplates: GameData.EQUIP_TEMPLATES,
            callerCharacterId: effectiveCallerId,
            nowMs
          })
        )
        .filter(Boolean);
      const myListings = (res.my_listings || [])
        .map((r) =>
          normalizeMarketListingRow(r, {
            itemsById: GameData.ITEMS,
            equipTemplates: GameData.EQUIP_TEMPLATES,
            callerCharacterId: effectiveCallerId,
            nowMs
          })
        )
        .filter(Boolean);

      mbs.listings = listings;
      mbs.myListings = myListings;
      mbs.activeListingCount = Number(res.active_listing_count ?? 0);
      mbs.maxActiveListings = Number(res.max_active_listings ?? MARKET_MAX_ACTIVE_LISTINGS);
      mbs.feeBps = Number(res.fee_bps ?? MARKET_BASE_FEE_BPS);
      mbs.isSanctuaryHolder = Boolean(res.is_sanctuary_holder);
      mbs.loadedAtMs = Date.now();
      return {
        ok: true,
        ...getMarketBoardState()
      };
    }

    // 오프라인/로컬 헤드리스 테스트 모드 (원격 세션 토큰이 전혀 없을 때만 동작)
    const nowMs = Date.now();
    const holder = resolveIsCallerSanctuaryHolder();
    const align = Number(player?.alignment ?? 500);
    mbs.listings = localOfflineMarketStore.rows
      .filter((r) => r.status === 'listed' && (!r.expires_at || Date.parse(r.expires_at) > nowMs))
      .map((r) =>
        normalizeMarketListingRow(r, {
          itemsById: GameData.ITEMS,
          equipTemplates: GameData.EQUIP_TEMPLATES,
          callerCharacterId: callerId,
          nowMs
        })
      )
      .filter(Boolean);
    mbs.myListings = localOfflineMarketStore.rows
      .filter((r) => r.seller_character_id === callerId)
      .map((r) =>
        normalizeMarketListingRow(r, {
          itemsById: GameData.ITEMS,
          equipTemplates: GameData.EQUIP_TEMPLATES,
          callerCharacterId: callerId,
          nowMs
        })
      )
      .filter(Boolean);
    mbs.activeListingCount = localOfflineMarketStore.rows.filter(
      (r) => r.seller_character_id === callerId && r.status === 'listed'
    ).length;
    mbs.feeBps = holder && align >= 300 ? MARKET_SANCTUARY_FEE_BPS : MARKET_BASE_FEE_BPS;
    mbs.isSanctuaryHolder = holder;
    mbs.loadedAtMs = nowMs;
    return {
      ok: true,
      ...getMarketBoardState()
    };
  }

  async function registerMarketListing({
    entryKey = '',
    uid = '',
    itemId = '',
    qty = 1,
    askPrice = 0
  } = {}) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    }
    const gmCheck = checkGmEconomyActionAllowed(player, '무인 위탁 등록');
    if (!gmCheck.allowed) {
      actions.log?.(gmCheck.error, 'warn');
      return { ok: false, code: gmCheck.code, error: gmCheck.error };
    }

    const mbs = ensureMarketBoardState();
    const bagGroups = collectMarketListableBagEntries(
      player,
      GameData.ITEMS,
      GameData.EQUIP_TEMPLATES
    );
    const targetEntry =
      bagGroups.listable.find(
        (e) =>
          (entryKey && e.key === entryKey) ||
          (uid && e.uid && e.uid === uid) ||
          (!entryKey && !uid && itemId && e.itemId === itemId)
      ) ||
      bagGroups.locked.find((e) => (entryKey && e.key === entryKey) || (uid && e.uid === uid)) ||
      bagGroups.bound.find((e) => (entryKey && e.key === entryKey) || (uid && e.uid === uid)) ||
      null;

    const holder = mbs.isSanctuaryHolder || resolveIsCallerSanctuaryHolder();
    const preEval = evaluateMarketListing({
      player,
      itemEntry: targetEntry,
      qty,
      askPrice,
      activeListingCount: mbs.activeListingCount,
      isSanctuaryHolder: holder,
      mapsById: GameData.MAPS,
      itemsById: GameData.ITEMS,
      requireSafeZone: true
    });

    if (!preEval.canList) {
      actions.log?.(`⚠ [위탁 등록 불가] ${preEval.reason}`, 'warn');
      return {
        ok: false,
        code: preEval.code,
        error: preEval.reason
      };
    }

    const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      if (activeToken && typeof StorageService.registerMarketItem === 'function') {
        const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
        if (!flushRes.ok) {
          actions.log?.(`⚠ [위탁 등록 중단] ${flushRes.error}`, 'warn');
          return flushRes;
        }

        // 플러시 후 최신 rowId / bagSlot 재동기화
        const liveGroups = collectMarketListableBagEntries(
          player,
          GameData.ITEMS,
          GameData.EQUIP_TEMPLATES
        );
        const liveEntry =
          liveGroups.listable.find(
            (e) =>
              (targetEntry.uid && e.uid === targetEntry.uid) ||
              e.key === targetEntry.key ||
              (e.itemId === targetEntry.itemId &&
                e.enhance === targetEntry.enhance &&
                e.affixId === targetEntry.affixId)
          ) || targetEntry;

        const payload = {
          ...(liveEntry.rowId ? { character_item_id: liveEntry.rowId } : {}),
          ...(liveEntry.bagSlot !== null && liveEntry.bagSlot !== undefined
            ? { bag_slot: liveEntry.bagSlot }
            : {}),
          item_id: liveEntry.itemId,
          item_name: liveEntry.name,
          qty: preEval.qty,
          enhance: liveEntry.enhance || 0,
          affix_id: liveEntry.affixId || null
        };

        const rpcRes = await StorageService.registerMarketItem(payload, preEval.askPrice);
        if (!rpcRes || rpcRes.ok !== true) {
          const failMsg = rpcRes?.error || '위탁 매물 등록에 실패했습니다.';
          actions.log?.(`⚠ [위탁 등록 실패] ${failMsg}`, 'warn');
          return {
            ok: false,
            code: rpcRes?.code || 'MARKET_REGISTER_FAILED',
            error: failMsg
          };
        }

        if (Array.isArray(rpcRes.items)) {
          applyAuthoritativeInventorySnapshot({
            cur: rpcRes.cur,
            items: rpcRes.items,
            warehouse: rpcRes.warehouse
          });
        } else {
          await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
        }

        await fetchMarketBoard();
        const qtyLabel = preEval.qty > 1 ? ` x${preEval.qty.toLocaleString()}` : '';
        actions.log?.(
          `⚖ [위탁 등록 완료] [${targetEntry.fullName}${qtyLabel}] ➔ 희망가 ${preEval.askPrice.toLocaleString()} 뎅 등록! (판매 시 우편 수령액: ${Number(rpcRes.net_proceeds ?? preEval.netProceeds).toLocaleString()} 뎅)`,
          'gold'
        );
        state.callbacks?.onInventoryChanged?.();
        state.callbacks?.onHudUpdate?.();
        return {
          ok: true,
          listingId: rpcRes.listing_id,
          askPrice: preEval.askPrice,
          feeCur: Number(rpcRes.fee_cur ?? preEval.feeCur),
          netProceeds: Number(rpcRes.net_proceeds ?? preEval.netProceeds)
        };
      }

      // 오프라인/로컬 헤드리스 테스트 모드
      const callerId = String(player.characterId || player.nickname || 'local_hero');
      if (targetEntry.isEquip) {
        const idx = player.bagEquips.findIndex(
          (eq) => eq && (eq.uid === targetEntry.uid || `eq_${eq.uid}` === targetEntry.key)
        );
        if (idx < 0) {
          return { ok: false, code: 'ITEM_NOT_FOUND', error: '가방에서 장비를 찾을 수 없습니다.' };
        }
        player.bagEquips.splice(idx, 1);
      } else {
        const curQty = Math.floor(Number(player.consumables?.[targetEntry.itemId] || 0));
        if (curQty < preEval.qty) {
          return { ok: false, code: 'INSUFFICIENT_ITEM_QTY', error: '보유 수량이 부족합니다.' };
        }
        player.consumables[targetEntry.itemId] = curQty - preEval.qty;
      }

      const listingId = `local_mkt_${localOfflineMarketStore.seq++}`;
      localOfflineMarketStore.rows.unshift({
        listing_id: listingId,
        seller_character_id: callerId,
        seller_name: player.nickname || '영웅',
        seller_class_id: player.classId || 'knight',
        item_id: targetEntry.itemId,
        item_name: targetEntry.name,
        qty: preEval.qty,
        enhance: targetEntry.enhance || 0,
        equip_slot: targetEntry.slot || null,
        affix_id: targetEntry.affixId || null,
        ask_price: preEval.askPrice,
        fee_cur: preEval.feeCur,
        status: 'listed',
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 72 * 3600 * 1000).toISOString()
      });

      await fetchMarketBoard();
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return {
        ok: true,
        listingId,
        askPrice: preEval.askPrice,
        feeCur: preEval.feeCur,
        netProceeds: preEval.netProceeds
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  async function buyMarketListing(listingId) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    }
    const gmBuyCheck = checkGmEconomyActionAllowed(player, '무인 위탁 구매');
    if (!gmBuyCheck.allowed) {
      actions.log?.(gmBuyCheck.error, 'warn');
      return { ok: false, code: gmBuyCheck.code, error: gmBuyCheck.error };
    }
    const cleanId = String(listingId || '').trim();
    if (!cleanId) {
      return { ok: false, code: 'INVALID_LISTING', error: '유효하지 않은 매물 번호입니다.' };
    }

    const mbs = ensureMarketBoardState();
    const cachedListing = mbs.listings.find((r) => r.listingId === cleanId) || null;
    const callerId = String(
      state.activeCharacterId ||
        SessionManager.getSession()?.characterId ||
        StorageService.getSession()?.characterId ||
        player.characterId ||
        player.nickname ||
        'local_hero'
    );

    if (cachedListing) {
      const preEval = evaluateMarketPurchase({
        buyer: player,
        buyerCharacterId: callerId,
        listing: cachedListing
      });
      if (!preEval.canBuy) {
        actions.log?.(`⚠ [위탁 구매 불가] ${preEval.reason}`, 'warn');
        return {
          ok: false,
          code: preEval.code,
          error: preEval.reason
        };
      }
    }

    const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      if (activeToken && typeof StorageService.buyMarketListing === 'function') {
        const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
        if (!flushRes.ok) {
          actions.log?.(`⚠ [위탁 구매 중단] ${flushRes.error}`, 'warn');
          return flushRes;
        }

        const rpcRes = await StorageService.buyMarketListing(cleanId);
        if (!rpcRes || rpcRes.ok !== true) {
          const failMsg = rpcRes?.error || '위탁 매물 구매에 실패했습니다.';
          actions.log?.(`⚠ [위탁 구매 실패] ${failMsg}`, 'warn');
          await fetchMarketBoard();
          return {
            ok: false,
            code: rpcRes?.code || 'MARKET_BUY_FAILED',
            error: failMsg
          };
        }

        if (Array.isArray(rpcRes.items)) {
          applyAuthoritativeInventorySnapshot({
            cur: rpcRes.cur,
            items: rpcRes.items,
            warehouse: rpcRes.warehouse
          });
        } else {
          await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
        }

        // 판매자가 접속 중이면 기존 전역 state 채널(추가 채널 0개)로 우편 정산 알림만 경량 전송
        if (rpcRes.seller_character_id) {
          state.net?.RealtimeClient?.sendState?.({
            type: 'social_sync',
            domain: 'mail',
            fromId: state.activeCharacterId,
            targetId: rpcRes.seller_character_id,
            reloadChar: false,
            ts: Date.now()
          });
        }

        await fetchMarketBoard();
        const tpl = GameData.ITEMS?.[rpcRes.item_id] || GameData.EQUIP_TEMPLATES?.[rpcRes.item_id];
        const baseName = tpl?.name || cachedListing?.baseName || rpcRes.item_id;
        const itemLabel =
          rpcRes.equip_slot || rpcRes.enhance > 0 || rpcRes.affix_id || rpcRes.identified === false
            ? formatAffixedEquipName(baseName, rpcRes.affix_id, rpcRes.enhance, {
                identified: rpcRes.identified !== false
              })
            : `${baseName}${rpcRes.qty > 1 ? ` x${rpcRes.qty.toLocaleString()}` : ''}`;

        SoundEngine.playGoldDrop?.();
        actions.addFloatingText?.(
          player.x,
          player.y - 0.28,
          `⚖ ${itemLabel} 구매!`,
          'gold'
        );
        actions.log?.(
          `⚖ [위탁 즉시 구매] [${itemLabel}] 매물을 ${Number(rpcRes.paid_cur).toLocaleString()} 뎅에 구매했습니다! (정산 대금은 [${rpcRes.seller_name}] 영웅의 우편함으로 발송)`,
          'gold'
        );
        state.callbacks?.onInventoryChanged?.();
        state.callbacks?.onHudUpdate?.();
        return {
          ok: true,
          listingId: cleanId,
          itemLabel,
          paidCur: Number(rpcRes.paid_cur ?? 0),
          sellerName: rpcRes.seller_name || '모험가'
        };
      }

      // 오프라인/로컬 헤드리스 테스트 모드
      const rawIdx = localOfflineMarketStore.rows.findIndex((r) => r.listing_id === cleanId);
      if (rawIdx < 0) {
        return { ok: false, code: 'LISTING_NOT_FOUND', error: '해당 위탁 매물을 찾을 수 없습니다.' };
      }
      const rawRow = localOfflineMarketStore.rows[rawIdx];
      const norm = normalizeMarketListingRow(rawRow, {
        itemsById: GameData.ITEMS,
        equipTemplates: GameData.EQUIP_TEMPLATES,
        callerCharacterId: callerId
      });
      const preEval = evaluateMarketPurchase({
        buyer: player,
        buyerCharacterId: callerId,
        listing: norm
      });
      if (!preEval.canBuy) {
        return { ok: false, code: preEval.code, error: preEval.reason };
      }

      player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) - norm.askPrice));
      player.gold = player.cur;
      if (norm.isEquip) {
        const inst = GameData.instantiateEquip(norm.itemId, norm.enhance, norm.affixId, {
          identified: norm.identified,
          randomStats: norm.randomStats
        });
        if (inst) player.bagEquips.push(inst);
      } else {
        player.consumables[norm.itemId] = (player.consumables[norm.itemId] || 0) + norm.qty;
      }
      rawRow.status = 'sold';
      rawRow.buyer_character_id = callerId;
      rawRow.buyer_name = player.nickname || '구매자';
      rawRow.completed_at = new Date().toISOString();

      await fetchMarketBoard();
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return {
        ok: true,
        listingId: cleanId,
        itemLabel: norm.fullName,
        paidCur: norm.askPrice,
        sellerName: norm.sellerName
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  async function cancelMarketListing(listingId) {
    const player = state.player;
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', error: '활성 캐릭터가 없습니다.' };
    }
    const cleanId = String(listingId || '').trim();
    if (!cleanId) {
      return { ok: false, code: 'INVALID_LISTING', error: '유효하지 않은 매물 번호입니다.' };
    }

    const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
    state.socialMutationLockCount += 1;
    emitSocialStateEvent();
    try {
      if (activeToken && typeof StorageService.cancelMarketListing === 'function') {
        const flushRes = await flushDirtyProgressBeforeAuthorityRpc();
        if (!flushRes.ok) {
          actions.log?.(`⚠ [위탁 회수 중단] ${flushRes.error}`, 'warn');
          return flushRes;
        }

        const rpcRes = await StorageService.cancelMarketListing(cleanId);
        if (!rpcRes || rpcRes.ok !== true) {
          const failMsg = rpcRes?.error || '위탁 매물 회수에 실패했습니다.';
          actions.log?.(`⚠ [위탁 회수 실패] ${failMsg}`, 'warn');
          return {
            ok: false,
            code: rpcRes?.code || 'MARKET_CANCEL_FAILED',
            error: failMsg
          };
        }

        if (Array.isArray(rpcRes.items)) {
          applyAuthoritativeInventorySnapshot({
            cur: rpcRes.cur,
            items: rpcRes.items,
            warehouse: rpcRes.warehouse
          });
        } else {
          await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
        }

        await fetchMarketBoard();
        const tpl = GameData.ITEMS?.[rpcRes.item_id] || GameData.EQUIP_TEMPLATES?.[rpcRes.item_id];
        const baseName = tpl?.name || rpcRes.item_id;
        const itemLabel =
          rpcRes.equip_slot || rpcRes.enhance > 0 || rpcRes.affix_id || rpcRes.identified === false
            ? formatAffixedEquipName(baseName, rpcRes.affix_id, rpcRes.enhance, {
                identified: rpcRes.identified !== false
              })
            : `${baseName}${rpcRes.qty > 1 ? ` x${rpcRes.qty.toLocaleString()}` : ''}`;

        actions.log?.(`⚖ [위탁 회수 완료] [${itemLabel}] 매물을 가방으로 안전하게 회수했습니다.`, 'info');
        state.callbacks?.onInventoryChanged?.();
        state.callbacks?.onHudUpdate?.();
        return {
          ok: true,
          listingId: cleanId,
          itemLabel
        };
      }

      // 오프라인/로컬 헤드리스 테스트 모드
      const callerId = String(player.characterId || player.nickname || 'local_hero');
      const rawRow = localOfflineMarketStore.rows.find(
        (r) => r.listing_id === cleanId && r.seller_character_id === callerId && r.status === 'listed'
      );
      if (!rawRow) {
        return { ok: false, code: 'LISTING_NOT_ACTIVE', error: '회수 가능한 위탁 매물을 찾을 수 없습니다.' };
      }
      const norm = normalizeMarketListingRow(rawRow, {
        itemsById: GameData.ITEMS,
        equipTemplates: GameData.EQUIP_TEMPLATES,
        callerCharacterId: callerId
      });
      if (norm.isEquip) {
        if ((player.bagEquips?.length || 0) >= 150) {
          return { ok: false, code: 'BAG_FULL', error: '장비 가방(150칸)을 비운 뒤 회수해주세요.' };
        }
        const inst = GameData.instantiateEquip(norm.itemId, norm.enhance, norm.affixId, {
          identified: norm.identified,
          randomStats: norm.randomStats
        });
        if (inst) player.bagEquips.push(inst);
      } else {
        player.consumables[norm.itemId] = (player.consumables[norm.itemId] || 0) + norm.qty;
      }
      rawRow.status = 'cancelled';
      rawRow.completed_at = new Date().toISOString();

      await fetchMarketBoard();
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return {
        ok: true,
        listingId: cleanId,
        itemLabel: norm.fullName
      };
    } finally {
      state.socialMutationLockCount = Math.max(0, state.socialMutationLockCount - 1);
      emitSocialStateEvent();
      state.callbacks?.onHudUpdate?.();
    }
  }

  function resetTalents() {
    const player = state.player;
    if (!player) return { ok: false, code: 'INVALID_PLAYER' };
    const res = resetPlayerTalentsRule(player, GameData.TALENT_TREES);
    if (!res.ok) return res;
    recalcStats();
    actions.log?.(
      `♻ [특성 초기화] ${res.cost.toLocaleString()} 뎅을 소모하여 특성 ${res.refundedPoints}포인트를 초기화했습니다.`,
      'info'
    );
    state.callbacks?.onHudUpdate?.();
    actions.saveCurrentCharacter?.(true);
    return res;
  }

  async function changeCharacterPin({ currentPin = '', newPin = '', confirmPin = '' } = {}) {
    const preEval = validatePinChangeInput({
      currentPin,
      newPin,
      confirmPin: confirmPin !== '' ? confirmPin : newPin,
      requireIdentity: false
    });
    if (!preEval.ok) {
      return preEval;
    }

    const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || '';
    if (activeToken && typeof StorageService.changeCharacterPin === 'function') {
      const rpcRes = await StorageService.changeCharacterPin({
        currentPin: preEval.currentPin,
        newPin: preEval.newPin,
        confirmPin: preEval.newPin,
        useSession: true
      });
      if (!rpcRes || rpcRes.ok !== true) {
        return {
          ok: false,
          code: rpcRes?.code || 'PIN_CHANGE_FAILED',
          attemptsLeft: rpcRes?.attemptsLeft,
          retryAfterSec: rpcRes?.retryAfterSec,
          error: rpcRes?.error || '비밀번호(PIN) 변경에 실패했습니다.'
        };
      }

      if (state.session) {
        state.session.pin = preEval.newPin;
      }
      SoundEngine.playEnchantSuccess?.(5);
      actions.log?.(
        '🔑 [비밀번호 변경 완료] 캐릭터 비밀 인장(4자리 PIN)이 서버에 안전하게 갱신되었습니다.',
        'info'
      );
      return {
        ok: true,
        mode: rpcRes.mode || 'session'
      };
    }

    // 오프라인/로컬 헤드리스 테스트 모드 (원격 세션 토큰 미보유 시에만 동작)
    if (state.session?.pin && state.session.pin !== preEval.currentPin) {
      return {
        ok: false,
        code: 'BAD_PIN',
        error: '현재 비밀번호(PIN)가 일치하지 않습니다.'
      };
    }
    if (state.session) {
      state.session.pin = preEval.newPin;
    }
    return {
      ok: true,
      mode: 'local'
    };
  }

  // ---------------------------------------------------------------------------
  // [Phase C23] 증명의 탑 (1~20단계 단계별 도전 던전 · 주간 정산 · 랭킹)
  // ---------------------------------------------------------------------------
  if (!state.proofTowerBoard) {
    state.proofTowerBoard = {
      rankings: [],
      seasonRankings: [],
      seasonAffixId: null,
      weekCycleId: null,
      weekRemainingSec: 0,
      lastResult: null,
      lastFetchedAt: 0
    };
  }

  function ensurePlayerProofTowerProgress(player = state.player, nowMs = null) {
    if (!player) return sanitizeProofTowerProgress(null, nowMs);
    player.proofTower = sanitizeProofTowerProgress(player.proofTower, nowMs);
    return player.proofTower;
  }

  function spawnProofTowerWave1(stageSpec) {
    let slotCursor = 1;
    const angles = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5, Math.PI * 0.25, Math.PI * 1.25];
    let idx = 0;
    for (const grp of stageSpec.wave1 || []) {
      const count = Math.max(1, Math.floor(Number(grp.count) || 1));
      for (let i = 0; i < count; i += 1) {
        const ang = angles[idx % angles.length];
        const rad = 2.6 + (idx % 2) * 0.9;
        const sx = 14.0 + Math.cos(ang) * rad;
        const sy = 12.8 + Math.sin(ang) * rad;
        actions.spawnProofTowerMonster?.(grp, {
          x: sx,
          y: sy,
          uid: `pt_s${stageSpec.stage}_w1_${slotCursor}`,
          isBoss: false,
          slotId: slotCursor
        });
        slotCursor += 1;
        idx += 1;
      }
    }
  }

  function spawnProofTowerWave2(stageSpec) {
    const bossSpec = stageSpec.wave2?.boss;
    if (!bossSpec) return null;
    const bossMob = actions.spawnProofTowerMonster?.(bossSpec, {
      x: 14.0,
      y: 11.8,
      uid: `pt_s${stageSpec.stage}_boss`,
      isBoss: true,
      slotId: 900 + stageSpec.stage
    });

    let escSlot = 20;
    const escorts = stageSpec.wave2?.escorts || [];
    let escIdx = 0;
    for (const grp of escorts) {
      const count = Math.max(1, Math.floor(Number(grp.count) || 1));
      for (let i = 0; i < count; i += 1) {
        const side = escIdx % 2 === 0 ? -1 : 1;
        actions.spawnProofTowerMonster?.(grp, {
          x: 14.0 + side * (2.5 + Math.floor(escIdx / 2)),
          y: 12.8,
          uid: `pt_s${stageSpec.stage}_esc_${escSlot}`,
          isBoss: false,
          slotId: escSlot
        });
        escSlot += 1;
        escIdx += 1;
      }
    }

    SoundEngine.playBossSpawn?.();
    actions.triggerShake?.(9, 0.35);
    actions.triggerScreenFlash?.('rgba(251, 191, 36, 0.85)', 0.25);
    actions.spawnBurstParticles?.(14.0, 11.8, '#fbbf24', 32);
    state.groundEffects?.push({
      type: 'meteor_ring',
      x: 14.0,
      y: 11.8,
      radius: 3.1,
      life: 0.75,
      maxLife: 0.75,
      color: '#fbbf24'
    });
    return bossMob;
  }

  function startProofTowerStage(stageNumber, opts = null) {
    const player = state.player;
    const actorState = state.actorState;
    const nowMs =
      opts?.nowMs !== undefined && Number.isFinite(Number(opts.nowMs))
        ? Number(opts.nowMs)
        : Date.now();
    recalcStats();
    const check = evaluateProofTowerEntry({
      stageNumber,
      player,
      actorState,
      mapsById: GameData.MAPS,
      activeRun: state.proofTowerRun,
      nowMs
    });
    if (!check.ok) {
      actions.log?.(`⚠ [증명의 탑] ${check.msg}`, 'warn');
      return { ok: false, code: check.code, error: check.msg };
    }

    const spec = check.stageSpec;
    actorState.potionCd = 0;

    state.proofTowerRun = {
      active: true,
      settling: false,
      stage: spec.stage,
      isDeepStage: Boolean(spec.isDeepStage),
      activeSeason: spec.activeSeason || null,
      effectiveSpec: spec,
      title: spec.title,
      wardenName: spec.wave2.boss.name,
      wave: 1,
      totalWaves: 2,
      timeLimitSec: spec.timeLimitSec,
      baseTimeLimitSec: spec.baseTimeLimitSec || spec.timeLimitSec,
      elapsedSec: 0,
      remainSec: spec.timeLimitSec,
      startedAtMs: nowMs
    };

    actions.enterMap?.(PROOF_TOWER_MAP_ID, 14.0, 20.5, true);
    recalcStats();
    if (state.derivedStats) {
      player.hp = state.derivedStats.maxHp;
      player.mp = state.derivedStats.maxMp;
    }
    spawnProofTowerWave1(spec);

    actorState.autoHunt = true;
    PowerSaveManager.setAutoHuntActive(true);

    if (spec.isDeepStage && spec.activeSeason) {
      actions.log?.(
        `🗼 [증명의 탑 심층 ${spec.stage}단계 · 변칙 시즌: ${spec.activeSeason.name}] "${spec.title}" 개시! (제한 ${spec.timeLimitSec}초 · 위협: ${spec.activeSeason.hazardSummary} / 축복: ${spec.activeSeason.boonSummary})`,
        'warn'
      );
    } else {
      actions.log?.(
        `🗼 [증명의 탑 ${spec.stage}단계] "${spec.title}" 도전 개시! (제한시간 ${spec.timeLimitSec}초 · 웨이브 1 전위 결사대 출현)`,
        'warn'
      );
    }
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      stage: spec.stage,
      isDeepStage: Boolean(spec.isDeepStage),
      activeSeasonId: spec.activeSeason?.id || null,
      timeLimitSec: spec.timeLimitSec
    };
  }

  function restoreSafeTownAfterProofTower() {
    const player = state.player;
    const actorState = state.actorState;
    if (!player || !actorState) return;

    actorState.autoHunt = false;
    PowerSaveManager.setAutoHuntActive(false);
    actorState.targetMonster = null;
    actorState.moveTarget = null;
    actorState.interactTarget = null;
    actorState.attackCooldown = 0;
    cancelPendingCombatActions({ resetMotion: true });

    actions.enterMap?.('whisper_isle', 13.0, 14.8, true);
    const derivedStats = recalcStats() || state.derivedStats;
    if (derivedStats) {
      player.hp = derivedStats.maxHp;
      player.mp = derivedStats.maxMp;
    }
    state.callbacks?.onHudUpdate?.();
  }

  function failActiveProofTowerRun(reasonCode = 'TIMEOUT') {
    const run = state.proofTowerRun;
    const player = state.player;
    if (!run || !run.active || run.settling) {
      if (player && player.mapId === PROOF_TOWER_MAP_ID) {
        restoreSafeTownAfterProofTower();
      }
      return { ok: false, reason: reasonCode };
    }

    const aliveMobs = (state.monsters || []).filter((m) => m && m.hp > 0);
    const bossMob = aliveMobs.find((m) => m.isProofTowerBoss) || null;
    const bossHpRemainPct = bossMob
      ? Math.max(1, Math.round((bossMob.hp / Math.max(1, bossMob.maxHp)) * 100))
      : run.wave === 1
        ? 100
        : 0;
    const elapsedMs = Math.max(100, Math.round(run.elapsedSec * 1000));
    const stageNum = run.stage;
    const stageTitle = run.title;
    const wardenName = run.wardenName;
    const waveReached = run.wave;

    state.proofTowerRun = null;
    restoreSafeTownAfterProofTower();

    const reasonLabel =
      reasonCode === 'DEFEAT_DEATH'
        ? '전투 불능 (경험치·성향 페널티 없음)'
        : reasonCode === 'FORFEIT'
          ? '도전 중단 · 자진 귀환'
          : `제한시간(${run.timeLimitSec}초) 초과`;

    state.proofTowerBoard.lastResult = {
      outcome: 'defeat',
      reasonCode,
      reasonLabel,
      stage: stageNum,
      title: stageTitle,
      wardenName,
      waveReached,
      bossHpRemainPct,
      elapsedMs,
      atMs: Date.now()
    };

    actions.log?.(
      `🛡 [증명의 탑 ${stageNum}단계 실패] ${reasonLabel} — 속삭임 섬으로 안전 귀환했습니다.${bossHpRemainPct > 0 ? ` (수문장 잔여 체력 ${bossHpRemainPct}%)` : ''}`,
      'warn'
    );
    state.saveGate?.markDirty?.('PROOF_TOWER_EXIT');
    actions.saveCurrentCharacter?.(false);
    if (reasonCode !== 'FORFEIT') {
      state.callbacks?.onOpenModal?.('prooftower');
    }
    return {
      ok: true,
      outcome: 'defeat',
      reasonCode,
      stage: stageNum
    };
  }

  function forfeitProofTowerRun() {
    if (!state.proofTowerRun?.active && state.player?.mapId !== PROOF_TOWER_MAP_ID) {
      return { ok: false, code: 'NOT_IN_TOWER' };
    }
    return failActiveProofTowerRun('FORFEIT');
  }

  async function completeActiveProofTowerRun() {
    const run = state.proofTowerRun;
    const player = state.player;
    if (!run || !run.active || run.settling || !player) return { ok: false };
    run.settling = true;

    const stageNum = run.stage;
    const settleNowMs = run.startedAtMs || Date.now();
    const spec = run.effectiveSpec || getProofTowerStageSpec(stageNum);
    const activeSeason = run.activeSeason || null;
    const rawElapsedMs = Math.round(run.elapsedSec * 1000);
    const elapsedMs = Math.max(
      PROOF_TOWER_MIN_VALID_CLEAR_MS,
      Math.min(run.timeLimitSec * 1000, rawElapsedMs)
    );

    state.proofTowerRun = null;
    restoreSafeTownAfterProofTower();

    const sess = StorageService.getSession?.();
    const hasRemoteToken = Boolean(sess && sess.token);

    if (hasRemoteToken) {
      // 소모한 회복약·버프·창고 변경 내역을 먼저 서버에 강제 저장 완료한 뒤 클리어 보상 RPC로 원자 적립한다.
      await Promise.resolve(actions.saveCurrentCharacter?.(true, { force: true })).catch(() => {});
      await StorageService.waitForPendingSaves?.();
      const rpcRes = await StorageService.completeProofTowerStage({
        stage: stageNum,
        elapsedMs
      });

      if (!rpcRes?.ok) {
        state.proofTowerBoard.lastResult = {
          outcome: 'error',
          stage: stageNum,
          title: spec?.title || `${stageNum}단계`,
          elapsedMs,
          error: rpcRes?.error || '서버 클리어 정산에 실패했습니다.',
          atMs: Date.now()
        };
        actions.log?.(`⚠ [증명의 탑] ${rpcRes?.error || '클리어 보상 정산에 실패했습니다.'}`, 'warn');
        state.callbacks?.onOpenModal?.('prooftower');
        return rpcRes;
      }

      player.proofTower = sanitizeProofTowerProgress(rpcRes.proof_tower);
      if (Array.isArray(rpcRes.items)) {
        applyAuthoritativeInventorySnapshot({
          cur: rpcRes.cur,
          items: rpcRes.items,
          warehouse: rpcRes.warehouse
        });
      } else {
        player.cur = Number(rpcRes.cur ?? player.cur);
        player.gold = player.cur;
      }

      SoundEngine.playGoldDrop?.();
      state.proofTowerBoard.lastResult = {
        outcome: 'victory',
        stage: stageNum,
        isDeepStage: isProofTowerDeepStage(stageNum),
        seasonName: activeSeason?.name || null,
        title: spec?.title || `${stageNum}단계`,
        wardenName: spec?.wave2?.boss?.name || '',
        elapsedMs: rpcRes.elapsed_ms,
        bestMs: rpcRes.best_ms,
        firstClear: rpcRes.first_clear,
        seasonGateClaimed: Boolean(rpcRes.season_gate_claimed),
        seasonBonusCur: Number(rpcRes.season_bonus_cur || 0),
        isNewRecord: rpcRes.is_new_record,
        rewardCur: rpcRes.reward_cur,
        rewardItems: rpcRes.reward_items,
        atMs: Date.now()
      };

      actions.log?.(
        `🏆 [증명의 탑 ${stageNum}단계 돌파!] 기록 ${formatProofTowerDuration(rpcRes.elapsed_ms)}${rpcRes.is_new_record ? ' (최단 신기록!)' : ''} · 보상 +${Number(rpcRes.reward_cur).toLocaleString()} 뎅${rpcRes.first_clear ? ' 및 최초 돌파 보급품 수령!' : ''}${rpcRes.season_gate_claimed ? ' · [주간 심층 시즌 관문 보너스 추가 달성!]' : ''}`,
        'gold'
      );
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      state.callbacks?.onOpenModal?.('prooftower');
      return {
        ok: true,
        stage: stageNum,
        elapsedMs: rpcRes.elapsed_ms,
        firstClear: rpcRes.first_clear,
        seasonGateClaimed: Boolean(rpcRes.season_gate_claimed),
        seasonBonusCur: Number(rpcRes.season_bonus_cur || 0),
        rewardCur: rpcRes.reward_cur,
        rewardItems: rpcRes.reward_items
      };
    }

    // 오프라인/헤드리스 단위 테스트 모드 (원격 세션 토큰 미보유 시에만 로컬 규칙으로 정산)
    const prog = ensurePlayerProofTowerProgress(player, settleNowMs);
    const calcRew = computeProofTowerStageClearReward(stageNum, prog, settleNowMs);
    const firstClear = Boolean(calcRew?.firstClear);
    const seasonGateClaimed = Boolean(calcRew?.seasonGateClaimedNow);
    const seasonBonusCur = Number((calcRew?.seasonRepeatBonusCronia || 0) + (calcRew?.seasonGateCronia || 0));
    const rewardCur = Number(calcRew?.totalCronia || 0);
    const rewardItems = (calcRew?.items || []).map((it) => ({ item_id: it.itemId, qty: it.qty }));

    player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + rewardCur));
    player.gold = player.cur;
    for (const it of rewardItems) {
      player.consumables[it.item_id] = Math.min(9999, (player.consumables[it.item_id] || 0) + it.qty);
    }

    const prevBest = prog.bestTimes[String(stageNum)] || null;
    const isNewRecord = !prevBest || elapsedMs < prevBest;
    const nextBestTimes = {
      ...prog.bestTimes,
      [String(stageNum)]: isNewRecord ? elapsedMs : prevBest
    };
    const nextHighest = Math.max(prog.highestStage, stageNum);

    const wk = resolveProofTowerWeekCycle(settleNowMs);
    const isDeep = isProofTowerDeepStage(stageNum);
    let nextSeasonHighest = prog.seasonCycleId === wk.cycleId ? prog.seasonHighestStage : 0;
    let nextSeasonBestMs = prog.seasonCycleId === wk.cycleId ? prog.seasonBestMs : null;
    let nextSeasonClears = prog.seasonCycleId === wk.cycleId ? prog.seasonClears : 0;
    const nextSeasonClaimed =
      prog.seasonCycleId === wk.cycleId ? [...prog.seasonClaimedTiers] : [];
    if (isDeep) {
      nextSeasonClears += 1;
      if (stageNum > nextSeasonHighest) {
        nextSeasonHighest = stageNum;
        nextSeasonBestMs = elapsedMs;
      } else if (stageNum === nextSeasonHighest && (!nextSeasonBestMs || elapsedMs < nextSeasonBestMs)) {
        nextSeasonBestMs = elapsedMs;
      }
      if (seasonGateClaimed && !nextSeasonClaimed.includes(stageNum)) {
        nextSeasonClaimed.push(stageNum);
      }
    }

    player.proofTower = sanitizeProofTowerProgress({
      highest_stage: nextHighest,
      claimed_stages: firstClear ? [...prog.claimedStages, stageNum] : prog.claimedStages,
      best_times: nextBestTimes,
      best_highest_ms: nextBestTimes[String(nextHighest)] || elapsedMs,
      last_weekly_cycle: prog.lastWeeklyCycle,
      total_clears: prog.totalClears + 1,
      season_cycle_id: wk.cycleId,
      season_highest_stage: nextSeasonHighest,
      season_best_ms: nextSeasonBestMs,
      season_clears: nextSeasonClears,
      season_claimed_tiers: nextSeasonClaimed
    }, settleNowMs);

    state.proofTowerBoard.lastResult = {
      outcome: 'victory',
      stage: stageNum,
      isDeepStage: isDeep,
      seasonName: activeSeason?.name || null,
      title: spec?.title || `${stageNum}단계`,
      wardenName: spec?.wave2?.boss?.name || '',
      elapsedMs,
      bestMs: nextBestTimes[String(stageNum)],
      firstClear,
      seasonGateClaimed,
      seasonBonusCur,
      isNewRecord,
      rewardCur,
      rewardItems,
      atMs: Date.now()
    };
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    state.callbacks?.onOpenModal?.('prooftower');
    return {
      ok: true,
      stage: stageNum,
      elapsedMs,
      firstClear,
      seasonGateClaimed,
      seasonBonusCur,
      rewardCur,
      rewardItems
    };
  }

  function onProofTowerMonsterKilled() {
    const run = state.proofTowerRun;
    if (!run || !run.active || run.settling) return;
    const alive = (state.monsters || []).filter((m) => m && m.hp > 0);
    if (alive.length > 0) {
      state.callbacks?.onHudUpdate?.();
      return;
    }

    const spec =
      run.effectiveSpec ||
      resolveProofTowerEffectiveStageSpec(run.stage, run.startedAtMs || Date.now());
    if (!spec) {
      failActiveProofTowerRun('FORFEIT');
      return;
    }

    if (run.wave === 1) {
      run.wave = 2;
      const boss = spawnProofTowerWave2(spec);
      if (boss && state.actorState?.autoHunt) {
        state.actorState.targetMonster = boss;
      }
      actions.log?.(
        `⚡ [증명의 탑 ${run.stage}단계 · 웨이브 2/2] 전위 결사대 격파! 수문장 [${spec.wave2.boss.name}]이(가) 성단 중앙에 강림합니다!`,
        'warn'
      );
      state.callbacks?.onHudUpdate?.();
      return;
    }

    Promise.resolve(completeActiveProofTowerRun()).catch(() => {});
  }

  function tickProofTowerRun(dt = 0) {
    const run = state.proofTowerRun;
    if (!run || !run.active || run.settling) return;
    if (state.player?.mapId !== PROOF_TOWER_MAP_ID) {
      state.proofTowerRun = null;
      return;
    }
    const step = Math.max(0, Number(dt) || 0);
    run.elapsedSec += step;
    run.remainSec = Math.max(0, run.timeLimitSec - run.elapsedSec);
    if (run.remainSec <= 0) {
      const alive = (state.monsters || []).filter((m) => m && m.hp > 0);
      if (alive.length > 0) {
        failActiveProofTowerRun('TIMEOUT');
      }
    }
  }

  async function claimProofTowerWeeklyReward() {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '캐릭터 정보를 찾을 수 없습니다.' };
    const prog = ensurePlayerProofTowerProgress(player);
    const week = resolveProofTowerWeekCycle(Date.now());
    if (prog.highestStage < 1) {
      return {
        ok: false,
        code: 'NO_CLEARED_STAGE',
        error: '증명의 탑 1단계 이상 돌파한 뒤 주간 도달 보상을 수령할 수 있습니다.'
      };
    }
    if (prog.lastWeeklyCycle === week.cycleId) {
      return {
        ok: false,
        code: 'ALREADY_CLAIMED_THIS_WEEK',
        error: '이번 주간 회차의 증명의 탑 도달 보상을 이미 수령했습니다.'
      };
    }

    const sess = StorageService.getSession?.();
    if (sess?.token) {
      const rpcRes = await StorageService.claimProofTowerWeekly();
      if (!rpcRes?.ok) return rpcRes;

      player.proofTower = sanitizeProofTowerProgress(rpcRes.proof_tower);
      if (Array.isArray(rpcRes.items)) {
        applyAuthoritativeInventorySnapshot({
          cur: rpcRes.cur,
          items: rpcRes.items,
          warehouse: rpcRes.warehouse
        });
      } else {
        player.cur = Number(rpcRes.cur ?? player.cur);
        player.gold = player.cur;
      }
      SoundEngine.playGoldDrop?.();
      actions.log?.(
        `🎁 [증명의 탑 주간 정산] 최고 ${rpcRes.highest_stage}단계 달성 보상으로 +${Number(rpcRes.reward_cur).toLocaleString()} 뎅 및 주간 보급품을 수령했습니다!`,
        'gold'
      );
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return {
        ok: true,
        cycleId: rpcRes.cycle_id,
        rewardCur: rpcRes.reward_cur,
        rewardItems: rpcRes.reward_items
      };
    }

    // 오프라인/헤드리스 테스트 모드
    const weekly = computeProofTowerWeeklyReward(prog.highestStage);
    player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + weekly.cronia));
    player.gold = player.cur;
    for (const it of weekly.items) {
      player.consumables[it.itemId] = Math.min(9999, (player.consumables[it.itemId] || 0) + it.qty);
    }
    player.proofTower = sanitizeProofTowerProgress({
      ...prog,
      highest_stage: prog.highestStage,
      claimed_stages: prog.claimedStages,
      best_times: prog.bestTimes,
      best_highest_ms: prog.bestHighestMs,
      last_weekly_cycle: week.cycleId,
      total_clears: prog.totalClears
    });
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      cycleId: week.cycleId,
      rewardCur: weekly.cronia,
      rewardItems: weekly.items.map((it) => ({ item_id: it.itemId, qty: it.qty }))
    };
  }

  async function fetchProofTowerRankings(limit = 20) {
    const sess = StorageService.getSession?.();
    if (sess?.token) {
      const res = await StorageService.getProofTowerRankings(limit);
      if (res?.ok) {
        state.proofTowerBoard.rankings = res.rankings;
        state.proofTowerBoard.seasonRankings = Array.isArray(res.season_rankings)
          ? res.season_rankings
          : [];
        state.proofTowerBoard.seasonAffixId = res.season_affix_id || null;
        state.proofTowerBoard.weekCycleId = res.week_cycle_id;
        state.proofTowerBoard.weekRemainingSec = res.week_remaining_sec;
        state.proofTowerBoard.lastFetchedAt = Date.now();
        if (state.player && res.my_proof_tower) {
          state.player.proofTower = sanitizeProofTowerProgress(res.my_proof_tower);
        }
      }
      return res;
    }

    const nowMs = Date.now();
    const player = state.player;
    const prog = ensurePlayerProofTowerProgress(player, nowMs);
    const week = resolveProofTowerWeekCycle(nowMs);
    const activeSeason = resolveProofTowerWeeklyAffixSeason(nowMs);
    const rows =
      player && prog.highestStage > 0
        ? [
            {
              character_id: player.id || 'local_self',
              nickname: player.nickname || '영웅',
              class_id: player.classId || 'knight',
              level: player.level || 1,
              power_score: player.powerScore || 120,
              highest_stage: prog.highestStage,
              best_highest_ms: prog.bestHighestMs,
              total_clears: prog.totalClears
            }
          ]
        : [];
    const seasonRows =
      player && prog.seasonCycleId === week.cycleId && prog.seasonHighestStage >= PROOF_TOWER_DEEP_MIN_STAGE
        ? [
            {
              character_id: player.id || 'local_self',
              nickname: player.nickname || '영웅',
              class_id: player.classId || 'knight',
              level: player.level || 60,
              power_score: player.powerScore || 120,
              season_highest_stage: prog.seasonHighestStage,
              season_best_ms: prog.seasonBestMs,
              season_clears: prog.seasonClears
            }
          ]
        : [];
    state.proofTowerBoard.rankings = rows;
    state.proofTowerBoard.seasonRankings = seasonRows;
    state.proofTowerBoard.seasonAffixId = activeSeason.id;
    state.proofTowerBoard.weekCycleId = week.cycleId;
    state.proofTowerBoard.weekRemainingSec = week.remainingSec;
    state.proofTowerBoard.lastFetchedAt = nowMs;
    return {
      ok: true,
      rankings: rows,
      season_rankings: seasonRows,
      season_affix_id: activeSeason.id,
      week_cycle_id: week.cycleId,
      week_remaining_sec: week.remainingSec
    };
  }

  function getProofTowerState(nowMs = Date.now()) {
    const player = state.player;
    const derived = state.derivedStats || (player ? recalcStats() : null);
    const progress = ensurePlayerProofTowerProgress(player, nowMs);
    const weekCycle = resolveProofTowerWeekCycle(nowMs);
    const activeSeason = resolveProofTowerWeeklyAffixSeason(nowMs);
    const seasonRotation = getProofTowerSeasonRotationPreview(nowMs, 6);
    const weeklyReward = computeProofTowerWeeklyReward(progress.highestStage);
    const weeklyClaimed = Boolean(
      progress.highestStage >= 1 && progress.lastWeeklyCycle === weekCycle.cycleId
    );
    const aliveCount = state.proofTowerRun?.active
      ? (state.monsters || []).filter((m) => m && m.hp > 0).length
      : 0;

    return {
      maxStage: PROOF_TOWER_MAX_STAGE,
      baseMaxStage: PROOF_TOWER_BASE_MAX_STAGE,
      deepMinStage: PROOF_TOWER_DEEP_MIN_STAGE,
      stages: PROOF_TOWER_STAGES,
      progress,
      weekCycle,
      activeSeason,
      seasonRotation,
      weeklyReward,
      weeklyClaimed,
      activeRun: state.proofTowerRun?.active
        ? {
            ...state.proofTowerRun,
            aliveCount
          }
        : null,
      lastResult: state.proofTowerBoard?.lastResult || null,
      rankings: state.proofTowerBoard?.rankings || [],
      seasonRankings: state.proofTowerBoard?.seasonRankings || [],
      resolveEffectiveStage: (stNum) => resolveProofTowerEffectiveStageSpec(stNum, nowMs),
      computeClearRewardPreview: (stNum) => computeProofTowerStageClearReward(stNum, progress, nowMs),
      evaluateStageReadiness: (stNum) => evaluateProofTowerReadiness(stNum, derived, player, { nowMs })
    };
  }

  // ---------------------------------------------------------------------------
  // [Phase C35] 1번 엔드컨텐츠: 심연의 균열 토벌전 (4인 파티 협동 웨이브 · 보스 레이드)
  // ---------------------------------------------------------------------------
  if (!state.abyssRiftBoard) {
    state.abyssRiftBoard = {
      rankings: [],
      weeklyEpoch: null,
      weekRemainingSec: 0,
      lastResult: null,
      lastFetchedAt: 0
    };
  }

  function ensurePlayerAbyssRiftProgress(player = state.player, nowMs = Date.now()) {
    if (!player) return sanitizeAbyssRiftProgress(null, nowMs);
    player.abyssRift = sanitizeAbyssRiftProgress(player.abyssRift ?? player.abyss_rift, nowMs);
    return player.abyssRift;
  }

  function resolveCurrentAbyssRiftPartyContext(player = state.player) {
    if (!player || isGmCharacter(player)) {
      return resolveAbyssRiftPartyScaling(1, [player?.classId || 'knight']);
    }
    const members = Array.isArray(state.socialState?.partyMembers)
      ? state.socialState.partyMembers.filter(
          (m) => m && (m.status === undefined || m.status === null || m.status === 'joined')
        )
      : [];
    const partyCount = Math.max(
      1,
      Math.min(4, Number(state.socialState?.party?.member_count || members.length || 1))
    );
    const classIds =
      members.length >= 2
        ? members.map((m) => m.class_id ?? m.classId ?? 'knight')
        : [player.classId || 'knight'];
    return resolveAbyssRiftPartyScaling(partyCount, classIds);
  }

  function spawnAbyssRiftWave(tierSpec, waveNum, partyCount = 1) {
    const specs = buildAbyssRiftWaveEntitiesSpec({
      tier: tierSpec,
      wave: waveNum,
      partyCount
    });
    let leadTarget = null;
    for (const sp of specs) {
      const mob = actions.spawnAbyssRiftMonster?.(sp, {
        x: sp.x,
        y: sp.y,
        uid: sp.uid,
        isBoss: Boolean(sp.isBoss),
        isMidBoss: Boolean(sp.isMidBoss),
        slotId: sp.slotId
      });
      if (mob && (sp.isRaidBoss || sp.isMidBoss || !leadTarget)) {
        leadTarget = mob;
      }
    }

    if (waveNum >= 2) {
      const flashColor =
        waveNum === 3 ? 'rgba(249, 115, 22, 0.85)' : 'rgba(192, 132, 252, 0.72)';
      const ringColor = waveNum === 3 ? '#f97316' : '#c084fc';
      SoundEngine.playBossSpawn?.();
      actions.triggerShake?.(waveNum === 3 ? 11 : 7, waveNum === 3 ? 0.42 : 0.28);
      actions.triggerScreenFlash?.(flashColor, 0.25);
      actions.spawnBurstParticles?.(17.0, 14.2, ringColor, waveNum === 3 ? 38 : 22);
      state.groundEffects?.push({
        type: 'meteor_ring',
        x: 17.0,
        y: 14.2,
        radius: waveNum === 3 ? 3.5 : 2.8,
        life: 0.8,
        maxLife: 0.8,
        color: ringColor
      });
    }
    return leadTarget;
  }

  function startAbyssRiftRaid(tier) {
    const player = state.player;
    const actorState = state.actorState;
    recalcStats();
    const derivedStats = state.derivedStats;
    const check = evaluateAbyssRiftEntry({
      tier,
      player,
      actorState,
      mapsById: GameData.MAPS,
      activeRun: state.abyssRiftRun,
      activeProofTowerRun: state.proofTowerRun
    });
    if (!check.ok) {
      actions.log?.(`⚠ [심연의 균열] ${check.msg}`, 'warn');
      return { ok: false, code: check.code, error: check.msg };
    }

    const spec = check.tierSpec;
    const partyScaling = resolveCurrentAbyssRiftPartyContext(player);
    player.hp = derivedStats.maxHp;
    player.mp = derivedStats.maxMp;
    actorState.potionCd = 0;

    state.abyssRiftRun = {
      active: true,
      settling: false,
      tier: spec.tier,
      title: spec.title,
      wardenName: spec.wave2.warden.name,
      bossName: spec.wave3.boss.name,
      partyCount: partyScaling.partyCount,
      rewardBonusPct: partyScaling.rewardBonusPct,
      enemyHpMultiplier: partyScaling.enemyHpMultiplier,
      wave: 1,
      totalWaves: ABYSS_RIFT_TOTAL_WAVES,
      timeLimitSec: spec.timeLimitSec,
      elapsedSec: 0,
      remainSec: spec.timeLimitSec,
      startedAtMs: Date.now()
    };

    actions.enterMap?.(ABYSS_RIFT_MAP_ID, 17.0, 25.5, true);
    const firstTarget = spawnAbyssRiftWave(spec, 1, partyScaling.partyCount);
    actorState.autoHunt = true;
    if (firstTarget) actorState.targetMonster = firstTarget;
    PowerSaveManager.setAutoHuntActive(true);

    actions.log?.(
      `🌋 [심연의 균열 ${spec.tier}티어 출정] "${spec.title}" (${partyScaling.partyCount}인 편성 · 보상 ${partyScaling.rewardBonusPct}% · 제한 ${spec.timeLimitSec}초) — 웨이브 1/3 선봉 군단이 쇄도합니다!`,
      'warn'
    );
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      tier: spec.tier,
      partyCount: partyScaling.partyCount,
      rewardBonusPct: partyScaling.rewardBonusPct,
      timeLimitSec: spec.timeLimitSec
    };
  }

  function restoreSafeTownAfterAbyssRift() {
    const player = state.player;
    const actorState = state.actorState;
    const derivedStats = state.derivedStats || recalcStats();
    if (!player || !actorState) return;

    actorState.autoHunt = false;
    PowerSaveManager.setAutoHuntActive(false);
    actorState.targetMonster = null;
    actorState.moveTarget = null;
    actorState.interactTarget = null;
    actorState.attackCooldown = 0;
    cancelPendingCombatActions({ resetMotion: true });

    if (derivedStats) {
      player.hp = derivedStats.maxHp;
      player.mp = derivedStats.maxMp;
    }
    actions.enterMap?.('whisper_isle', 13.0, 14.8, true);
    state.callbacks?.onHudUpdate?.();
  }

  function failActiveAbyssRiftRaid(reasonCode = 'TIMEOUT', { silent = false } = {}) {
    const run = state.abyssRiftRun;
    const player = state.player;
    if (!run || !run.active || run.settling) {
      if (player && player.mapId === ABYSS_RIFT_MAP_ID) {
        restoreSafeTownAfterAbyssRift();
      }
      return { ok: false, reason: reasonCode };
    }

    const aliveMobs = (state.monsters || []).filter((m) => m && m.hp > 0);
    const bossMob = aliveMobs.find((m) => m.isAbyssRiftBoss || m.isAbyssRiftMidBoss) || null;
    const bossHpRemainPct = bossMob
      ? Math.max(1, Math.round((bossMob.hp / Math.max(1, bossMob.maxHp)) * 100))
      : run.wave < 3
        ? 100
        : 0;
    const elapsedMs = Math.max(100, Math.round(run.elapsedSec * 1000));
    const tierNum = run.tier;
    const tierTitle = run.title;
    const bossName = run.bossName;
    const waveReached = run.wave;

    state.abyssRiftRun = null;
    restoreSafeTownAfterAbyssRift();

    const reasonLabel =
      reasonCode === 'DEFEAT_DEATH'
        ? '전투 불능 (경험치·성향 페널티 0%)'
        : reasonCode === 'FORFEIT'
          ? '토벌 중단 · 안전 귀환'
          : `제한시간(${run.timeLimitSec}초) 초과`;

    state.abyssRiftBoard.lastResult = {
      outcome: 'defeat',
      reasonCode,
      reasonLabel,
      tier: tierNum,
      title: tierTitle,
      bossName,
      waveReached,
      bossHpRemainPct,
      elapsedMs,
      atMs: Date.now()
    };

    if (!silent) {
      actions.log?.(
        `🛡 [심연의 균열 ${tierNum}티어 실패] ${reasonLabel} — 속삭임 섬으로 무페널티 안전 귀환했습니다.${bossHpRemainPct > 0 ? ` (보스 잔여 체력 ${bossHpRemainPct}%)` : ''}`,
        'warn'
      );
    }
    state.saveGate?.markDirty?.('ABYSS_RIFT_EXIT');
    actions.saveCurrentCharacter?.(false);
    if (!silent && reasonCode !== 'FORFEIT') {
      state.callbacks?.onOpenModal?.('abyssrift');
    }
    return {
      ok: true,
      outcome: 'defeat',
      reasonCode,
      tier: tierNum
    };
  }

  function forfeitAbyssRiftRaid(opts = {}) {
    if (!state.abyssRiftRun?.active && state.player?.mapId !== ABYSS_RIFT_MAP_ID) {
      return { ok: false, code: 'NOT_IN_RIFT' };
    }
    return failActiveAbyssRiftRaid('FORFEIT', opts);
  }

  async function completeActiveAbyssRiftRaid() {
    const run = state.abyssRiftRun;
    const player = state.player;
    if (!run || !run.active || run.settling || !player) return { ok: false };
    run.settling = true;

    const tierNum = run.tier;
    const spec = getAbyssRiftTierSpec(tierNum);
    const rawClearMs = Math.round(run.elapsedSec * 1000);
    const clearMs = Math.max(
      ABYSS_RIFT_MIN_VALID_CLEAR_MS,
      Math.min(run.timeLimitSec * 1000, rawClearMs)
    );
    const localPartyCount = run.partyCount || 1;

    state.abyssRiftRun = null;
    restoreSafeTownAfterAbyssRift();

    const sess = StorageService.getSession?.();
    const hasRemoteToken = Boolean(sess && sess.token);

    if (hasRemoteToken) {
      await Promise.resolve(actions.saveCurrentCharacter?.(true, { force: true })).catch(() => {});
      await StorageService.waitForPendingSaves?.();
      const rpcRes = await StorageService.completeAbyssRiftRaid(tierNum, clearMs);

      if (!rpcRes?.ok) {
        state.abyssRiftBoard.lastResult = {
          outcome: 'error',
          tier: tierNum,
          title: spec?.title || `${tierNum}티어`,
          clearMs,
          error: rpcRes?.error || '서버 토벌 정산에 실패했습니다.',
          atMs: Date.now()
        };
        actions.log?.(`⚠ [심연의 균열] ${rpcRes?.error || '토벌 보상 정산에 실패했습니다.'}`, 'warn');
        state.callbacks?.onOpenModal?.('abyssrift');
        return rpcRes;
      }

      player.abyssRift = sanitizeAbyssRiftProgress(rpcRes.abyss_rift, Date.now());
      if (Array.isArray(rpcRes.items)) {
        applyAuthoritativeInventorySnapshot({
          cur: rpcRes.cur,
          items: rpcRes.items,
          warehouse: rpcRes.warehouse
        });
      } else {
        player.cur = Number(rpcRes.cur ?? player.cur);
        player.gold = player.cur;
      }

      SoundEngine.playGoldDrop?.();
      state.abyssRiftBoard.lastResult = {
        outcome: 'victory',
        tier: tierNum,
        title: spec?.title || `${tierNum}티어`,
        bossName: spec?.wave3?.boss?.name || '',
        clearMs: rpcRes.clear_ms,
        bestMs: rpcRes.best_ms,
        partyCount: rpcRes.party_count,
        bonusPct: rpcRes.bonus_pct,
        rewardType: rpcRes.reward_type,
        firstClear: rpcRes.first_clear,
        isNewRecord: rpcRes.is_new_record,
        rewardCur: rpcRes.reward_cur,
        rewardItems: rpcRes.reward_items,
        weeklyRemaining: rpcRes.weekly_remaining,
        atMs: Date.now()
      };

      const modeTag =
        rpcRes.reward_type === 'first_clear'
          ? '최초 토벌 보상'
          : rpcRes.reward_type === 'weekly_full'
            ? `주간 정규 보상 (잔여 ${rpcRes.weekly_remaining}/${ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP}회)`
            : '반복 협동 보상';
      actions.log?.(
        `🌋 [심연의 균열 ${tierNum}티어 토벌 완료!] 기록 ${formatAbyssRiftDuration(rpcRes.clear_ms)}${rpcRes.is_new_record ? ' (최단 신기록!)' : ''} · ${rpcRes.party_count}인 협동(${rpcRes.bonus_pct}%) ${modeTag}: +${Number(rpcRes.reward_cur).toLocaleString()} 뎅`,
        'gold'
      );
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      state.callbacks?.onOpenModal?.('abyssrift');
      return {
        ok: true,
        tier: tierNum,
        clearMs: rpcRes.clear_ms,
        partyCount: rpcRes.party_count,
        bonusPct: rpcRes.bonus_pct,
        rewardType: rpcRes.reward_type,
        firstClear: rpcRes.first_clear,
        rewardCur: rpcRes.reward_cur,
        rewardItems: rpcRes.reward_items
      };
    }

    // 오프라인/헤드리스 단위 테스트 모드 (원격 세션 토큰 미보유 시에만 순수 SSOT 수식으로 정산)
    const nowMs = Date.now();
    const prog = ensurePlayerAbyssRiftProgress(player, nowMs);
    const calc = computeAbyssRiftClearReward({
      tier: tierNum,
      progress: prog,
      partyCount: localPartyCount,
      nowMs,
      isGm: isGmCharacter(player)
    });

    player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + (calc?.rewardCur || 0)));
    player.gold = player.cur;
    for (const it of calc?.rewardItems || []) {
      player.consumables[it.item_id] = Math.min(
        9999,
        (player.consumables[it.item_id] || 0) + it.qty
      );
    }

    const prevBest = prog.bestClearMs[String(tierNum)] || null;
    const isNewRecord = !prevBest || clearMs < prevBest;
    const nextBestMap = {
      ...prog.bestClearMs,
      [String(tierNum)]: isNewRecord ? clearMs : prevBest
    };
    const nextHighest = Math.max(prog.highestTier, tierNum);
    player.abyssRift = sanitizeAbyssRiftProgress(
      {
        highest_tier: nextHighest,
        claimed_tiers: calc?.firstClear ? [...prog.claimedTiers, tierNum] : prog.claimedTiers,
        best_clear_ms: nextBestMap,
        best_highest_ms: nextBestMap[String(nextHighest)] || clearMs,
        weekly_epoch: calc?.weeklyEpoch,
        weekly_clears: calc?.weeklyClearsAfter ?? prog.weeklyClears,
        total_clears: prog.totalClears + 1
      },
      nowMs
    );

    state.abyssRiftBoard.lastResult = {
      outcome: 'victory',
      tier: tierNum,
      title: spec?.title || `${tierNum}티어`,
      bossName: spec?.wave3?.boss?.name || '',
      clearMs,
      bestMs: nextBestMap[String(tierNum)],
      partyCount: calc?.partyCount || 1,
      bonusPct: calc?.rewardBonusPct || 100,
      rewardType: calc?.rewardType || 'weekly_full',
      firstClear: Boolean(calc?.firstClear),
      isNewRecord,
      rewardCur: calc?.rewardCur || 0,
      rewardItems: calc?.rewardItems || [],
      weeklyRemaining: calc?.weeklyRemainingAfter ?? 0,
      atMs: nowMs
    };
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    state.callbacks?.onOpenModal?.('abyssrift');
    return {
      ok: true,
      tier: tierNum,
      clearMs,
      partyCount: calc?.partyCount || 1,
      bonusPct: calc?.rewardBonusPct || 100,
      rewardType: calc?.rewardType || 'weekly_full',
      firstClear: Boolean(calc?.firstClear),
      rewardCur: calc?.rewardCur || 0,
      rewardItems: calc?.rewardItems || []
    };
  }

  function onAbyssRiftMonsterKilled() {
    const run = state.abyssRiftRun;
    if (!run || !run.active || run.settling) return;
    const alive = (state.monsters || []).filter((m) => m && m.hp > 0);
    if (alive.length > 0) {
      state.callbacks?.onHudUpdate?.();
      return;
    }

    const spec = getAbyssRiftTierSpec(run.tier);
    if (!spec) {
      failActiveAbyssRiftRaid('FORFEIT');
      return;
    }

    if (run.wave === 1) {
      run.wave = 2;
      const warden = spawnAbyssRiftWave(spec, 2, run.partyCount || 1);
      if (warden && state.actorState?.autoHunt) {
        state.actorState.targetMonster = warden;
      }
      actions.log?.(
        `⚡ [심연의 균열 ${run.tier}티어 · 웨이브 2/3] 선봉 군단 궤멸! 결계 수호장 [${spec.wave2.warden.name}]이(가) 전장에 출현합니다!`,
        'warn'
      );
      state.callbacks?.onHudUpdate?.();
      return;
    }

    if (run.wave === 2) {
      run.wave = 3;
      const boss = spawnAbyssRiftWave(spec, 3, run.partyCount || 1);
      if (boss && state.actorState?.autoHunt) {
        state.actorState.targetMonster = boss;
      }
      actions.log?.(
        `🔥 [심연의 균열 ${run.tier}티어 · 최종 웨이브 3/3] 결계가 붕괴하며 레이드 보스 [${spec.wave3.boss.name}]이(가) 대균열 핵에 강림합니다! 예고 장판을 회피하세요!`,
        'legend'
      );
      state.callbacks?.onHudUpdate?.();
      return;
    }

    Promise.resolve(completeActiveAbyssRiftRaid()).catch(() => {});
  }

  function tickAbyssRiftRaid(dt = 0) {
    const run = state.abyssRiftRun;
    if (!run || !run.active || run.settling) return;
    if (state.player?.mapId !== ABYSS_RIFT_MAP_ID) {
      state.abyssRiftRun = null;
      return;
    }
    const step = Math.max(0, Number(dt) || 0);
    run.elapsedSec += step;
    run.remainSec = Math.max(0, run.timeLimitSec - run.elapsedSec);
    if (run.remainSec <= 0) {
      const alive = (state.monsters || []).filter((m) => m && m.hp > 0);
      if (alive.length > 0) {
        failActiveAbyssRiftRaid('TIMEOUT');
      }
    }
  }

  async function fetchAbyssRiftRankings(limit = 20) {
    const sess = StorageService.getSession?.();
    if (sess?.token) {
      const res = await StorageService.fetchAbyssRiftRankings(limit);
      if (res?.ok) {
        state.abyssRiftBoard.rankings = res.rankings;
        state.abyssRiftBoard.weeklyEpoch = res.weekly_epoch;
        state.abyssRiftBoard.weekRemainingSec = res.week_remaining_sec;
        state.abyssRiftBoard.lastFetchedAt = Date.now();
        if (state.player && res.my_abyss_rift) {
          state.player.abyssRift = sanitizeAbyssRiftProgress(res.my_abyss_rift, Date.now());
        }
      }
      return res;
    }

    const nowMs = Date.now();
    const player = state.player;
    const prog = ensurePlayerAbyssRiftProgress(player, nowMs);
    const week = resolveAbyssRiftWeekClock(nowMs);
    const rows =
      player && prog.highestTier > 0 && !isGmCharacter(player)
        ? [
            {
              character_id: player.id || 'local_self',
              nickname: player.nickname || '영웅',
              class_id: player.classId || 'knight',
              level: player.level || 1,
              power_score: player.powerScore || 120,
              highest_tier: prog.highestTier,
              best_clear_ms: prog.bestHighestMs,
              total_clears: prog.totalClears
            }
          ]
        : [];
    state.abyssRiftBoard.rankings = rows;
    state.abyssRiftBoard.weeklyEpoch = week.epochId;
    state.abyssRiftBoard.weekRemainingSec = week.remainingSec;
    state.abyssRiftBoard.lastFetchedAt = nowMs;
    return {
      ok: true,
      rankings: rows,
      weekly_epoch: week.epochId,
      week_remaining_sec: week.remainingSec
    };
  }

  function getAbyssRiftState(nowMs = Date.now()) {
    const player = state.player;
    const derived = state.derivedStats || (player ? recalcStats() : null);
    const progress = ensurePlayerAbyssRiftProgress(player, nowMs);
    const weekClock = resolveAbyssRiftWeekClock(nowMs);
    const partyScaling = resolveCurrentAbyssRiftPartyContext(player);
    const liveSynergy = getPartySynergyState();
    const aliveCount = state.abyssRiftRun?.active
      ? (state.monsters || []).filter((m) => m && m.hp > 0).length
      : 0;

    return {
      maxTier: ABYSS_RIFT_MAX_TIER,
      weeklyCap: ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP,
      tiers: ABYSS_RIFT_TIERS,
      progress,
      weekClock,
      partyScaling,
      liveSynergy,
      activeRun: state.abyssRiftRun?.active
        ? {
            ...state.abyssRiftRun,
            aliveCount
          }
        : null,
      lastResult: state.abyssRiftBoard?.lastResult || null,
      rankings: state.abyssRiftBoard?.rankings || [],
      evaluateTierReadiness: (tierNum) =>
        evaluateAbyssRiftReadiness(tierNum, derived, player, {
          partyCount: partyScaling.partyCount,
          activeClassIds: partyScaling.synergy?.uniqueClassIds || [player?.classId || 'knight']
        }),
      previewClearReward: (tierNum) =>
        computeAbyssRiftClearReward({
          tier: tierNum,
          progress,
          partyCount: partyScaling.partyCount,
          nowMs,
          isGm: isGmCharacter(player)
        })
    };
  }

  // ---------------------------------------------------------------------------
  // [Phase C37] 월드 보스 '공허 침공' (2시간 강림 · 서버 전체 공유 체력풀 · 120초 강습 정산)
  // ---------------------------------------------------------------------------
  if (!state.worldBossBoard) {
    state.worldBossBoard = {
      status: null,
      lastResult: null,
      lastSettlement: null,
      lastFetchedAt: 0
    };
  }

  function ensurePlayerWorldBossProgress(player = state.player) {
    if (!player) return sanitizeWorldBossProgress(null);
    player.worldBoss = sanitizeWorldBossProgress(player.worldBoss ?? player.world_boss);
    return player.worldBoss;
  }

  function buildLocalWorldBossStatus(nowMs = Date.now()) {
    const player = state.player;
    const prog = ensurePlayerWorldBossProgress(player);
    const win = resolveWorldBossWindow(nowMs);
    const mySlot = resolveWorldBossSlot(prog, win.windowIdx);
    const myDamage = mySlot.found && mySlot.slot === 'cur' ? mySlot.damage : 0;
    const prevWin = win.windowIdx - 1;
    const prevSlot = prevWin >= 0 ? resolveWorldBossSlot(prog, prevWin) : null;
    const isGm = isGmCharacter(player);
    const rows =
      player && myDamage > 0 && !isGm
        ? [
            {
              rank: 1,
              character_id: player.id || 'local_self',
              nickname: player.nickname || '영웅',
              class_id: player.classId || 'knight',
              level: player.level || 1,
              damage: myDamage
            }
          ]
        : [];
    const prevBoss = prevWin >= 0 ? WORLD_BOSSES[prevWin % WORLD_BOSSES.length] : null;
    const prevDamage = prevSlot?.found ? prevSlot.damage : 0;
    const claim = isWorldBossSettlementClaimable(prog, win.windowIdx);
    let preview = null;
    if (claim.claimable && !isGm && prevBoss) {
      const settle = computeWorldBossSettlement({
        bossIdx: prevBoss.idx,
        defeated: prevDamage >= prevBoss.poolHp,
        rank: 1,
        damage: prevDamage,
        poolHp: prevBoss.poolHp
      });
      preview = {
        eligible: settle.eligible,
        defeated: settle.defeated,
        rank: settle.rank,
        rank_tier: settle.rankTierId,
        reward_cur: settle.cronia,
        reward_items: settle.items.map((it) => ({ item_id: it.itemId, qty: it.qty, bound: it.bound }))
      };
    }
    return {
      ok: true,
      source: 'local',
      window: {
        window_idx: win.windowIdx,
        window_id: win.windowId,
        boss_idx: win.bossIdx,
        boss_name: win.boss.name,
        starts_at_ms: win.startsAtMs,
        ends_at_ms: win.endsAtMs,
        remaining_sec: win.remainingSec,
        pool_hp: win.poolHp,
        pool_damage: isGm ? 0 : myDamage,
        defeated: !isGm && myDamage >= win.poolHp,
        participants: rows.length,
        my_damage: myDamage,
        my_strikes: mySlot.found && mySlot.slot === 'cur' ? mySlot.strikes : 0,
        strikes_left: resolveWorldBossStrikesLeft(prog, win.windowIdx),
        my_rank: rows.length ? 1 : 0
      },
      rankings: rows,
      previous: prevBoss
        ? {
            window_idx: prevWin,
            boss_idx: prevBoss.idx,
            boss_name: prevBoss.name,
            pool_hp: prevBoss.poolHp,
            pool_damage: isGm ? 0 : prevDamage,
            defeated: !isGm && prevDamage >= prevBoss.poolHp,
            participants: prevDamage > 0 && !isGm ? 1 : 0,
            my_damage: prevDamage,
            settled: Boolean(prevSlot?.settled),
            claimable: claim.claimable && !isGm,
            preview,
            top: []
          }
        : null,
      world_boss: prog
    };
  }

  async function fetchWorldBossStatus() {
    const sess = StorageService.getSession?.();
    const board = state.worldBossBoard;
    if (sess?.token) {
      const res = await StorageService.fetchWorldBossStatus();
      if (res?.ok) {
        board.status = res;
        board.lastFetchedAt = Date.now();
        if (state.player && res.world_boss) {
          state.player.worldBoss = sanitizeWorldBossProgress(res.world_boss);
        }
      }
      return res;
    }
    const local = buildLocalWorldBossStatus(Date.now());
    board.status = local;
    board.lastFetchedAt = Date.now();
    return local;
  }

  function startWorldBossStrike(opts = null) {
    const player = state.player;
    const actorState = state.actorState;
    const nowMs =
      opts?.nowMs !== undefined && Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    recalcStats();
    const derivedStats = state.derivedStats;
    const check = evaluateWorldBossEntry({
      player,
      actorState,
      mapsById: GameData.MAPS,
      activeRun: state.worldBossRun,
      activeProofTowerRun: state.proofTowerRun,
      activeAbyssRiftRun: state.abyssRiftRun,
      progress: player?.worldBoss,
      nowMs
    });
    if (!check.ok) {
      actions.log?.(`⚠ [월드 보스] ${check.msg}`, 'warn');
      return { ok: false, code: check.code, error: check.msg };
    }

    const win = check.window;
    const boss = win.boss;
    player.hp = derivedStats.maxHp;
    player.mp = derivedStats.maxMp;
    actorState.potionCd = 0;

    state.worldBossRun = {
      active: true,
      settling: false,
      windowIdx: win.windowIdx,
      bossIdx: boss.idx,
      bossName: boss.name,
      bossTitle: boss.title,
      bossColor: boss.color,
      timeLimitSec: WORLD_BOSS_STRIKE_SEC,
      elapsedSec: 0,
      remainSec: WORLD_BOSS_STRIKE_SEC,
      damage: 0,
      bossHpPct: 100,
      startedAtMs: nowMs
    };

    actions.enterMap?.(WORLD_BOSS_ARENA_MAP_ID, 17.0, 25.5, true);
    const spec = buildWorldBossStrikeEntitySpec(boss);
    const bossMob = actions.spawnAbyssRiftMonster?.(spec, {
      x: spec.x,
      y: spec.y,
      uid: spec.uid,
      isBoss: true,
      isMidBoss: false,
      slotId: spec.slotId
    });
    if (bossMob) {
      bossMob.isWorldBossMob = true;
      actorState.targetMonster = bossMob;
    }
    actorState.autoHunt = true;
    PowerSaveManager.setAutoHuntActive(true);

    SoundEngine.playBossSpawn?.();
    actions.triggerShake?.(10, 0.4);
    actions.triggerScreenFlash?.('rgba(168, 85, 247, 0.8)', 0.25);
    actions.spawnBurstParticles?.(17.0, 13.8, boss.color, 34);

    actions.log?.(
      `🐉 [월드 보스 강습 개시] ${boss.name} — ${WORLD_BOSS_STRIKE_SEC}초 동안 최대 피해를 누적하세요! (이번 창 강습 잔여 ${check.strikesLeft}회 · 사망·중단 시에도 누적 피해는 정산됩니다)`,
      'legend'
    );
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      bossIdx: boss.idx,
      windowIdx: win.windowIdx,
      timeLimitSec: WORLD_BOSS_STRIKE_SEC,
      strikesLeft: check.strikesLeft
    };
  }

  function resolveWorldBossPowerScore(player) {
    const fromPlayer = Math.floor(Number(player?.powerScore ?? player?.power_score ?? 0) || 0);
    return Math.max(120, fromPlayer);
  }

  async function finishWorldBossStrike(reasonCode = 'TIMEOUT', opts = {}) {
    const run = state.worldBossRun;
    const player = state.player;
    if (!run || !run.active || run.settling || !player) {
      if (player && player.mapId === WORLD_BOSS_ARENA_MAP_ID && !state.abyssRiftRun?.active) {
        restoreSafeTownAfterAbyssRift();
      }
      return { ok: false, reason: reasonCode };
    }
    run.settling = true;

    const bossMob = (state.monsters || []).find((m) => m && m.isWorldBossMob) || null;
    const rawDamage =
      reasonCode === 'BOSS_DOWN'
        ? WORLD_BOSS_STRIKE_HP
        : bossMob
          ? measureWorldBossStrikeDamage(bossMob)
          : Math.max(0, Math.floor(Number(run.damage) || 0));
    const elapsedMs = Math.max(
      WORLD_BOSS_MIN_VALID_STRIKE_MS,
      Math.min(WORLD_BOSS_MAX_VALID_STRIKE_MS, Math.round(run.elapsedSec * 1000))
    );
    const bossName = run.bossName;
    const windowIdx = run.windowIdx;
    const bossIdx = run.bossIdx;
    const board = state.worldBossBoard;
    const silent = Boolean(opts?.silent);

    state.worldBossRun = null;
    restoreSafeTownAfterAbyssRift();

    const reasonLabel =
      reasonCode === 'DEFEAT_DEATH'
        ? '전투 불능 (경험치·성향 페널티 0%)'
        : reasonCode === 'FORFEIT'
          ? '강습 중단 · 안전 귀환'
          : reasonCode === 'BOSS_DOWN'
            ? '강습 보스 완파'
            : `${WORLD_BOSS_STRIKE_SEC}초 강습 종료`;

    if (rawDamage <= 0) {
      board.lastResult = {
        outcome: 'no_damage',
        reasonCode,
        reasonLabel,
        bossName,
        bossIdx,
        windowIdx,
        elapsedMs,
        damage: 0,
        atMs: Date.now()
      };
      if (!silent) {
        actions.log?.(
          `🛡 [월드 보스 강습 종료] ${reasonLabel} — 누적 피해가 없어 강습 횟수가 차감되지 않았습니다.`,
          'warn'
        );
        if (reasonCode !== 'FORFEIT') state.callbacks?.onOpenModal?.('worldboss');
      }
      return { ok: true, outcome: 'no_damage', reasonCode };
    }

    const sess = StorageService.getSession?.();
    if (sess?.token) {
      await Promise.resolve(actions.saveCurrentCharacter?.(true, { force: true })).catch(() => {});
      await StorageService.waitForPendingSaves?.();
      const rpcRes = await StorageService.strikeWorldBoss(rawDamage, elapsedMs);
      if (!rpcRes?.ok) {
        board.lastResult = {
          outcome: 'error',
          reasonCode,
          reasonLabel,
          bossName,
          bossIdx,
          windowIdx,
          elapsedMs,
          damage: rawDamage,
          error: rpcRes?.error || '서버 강습 정산에 실패했습니다.',
          atMs: Date.now()
        };
        actions.log?.(`⚠ [월드 보스] ${rpcRes?.error || '강습 정산에 실패했습니다.'}`, 'warn');
        if (!silent) state.callbacks?.onOpenModal?.('worldboss');
        return rpcRes;
      }

      player.worldBoss = sanitizeWorldBossProgress(rpcRes.world_boss);
      if (Array.isArray(rpcRes.items)) {
        applyAuthoritativeInventorySnapshot({
          cur: rpcRes.cur,
          items: rpcRes.items,
          warehouse: rpcRes.warehouse
        });
      } else {
        player.cur = Number(rpcRes.cur ?? player.cur);
        player.gold = player.cur;
      }
      SoundEngine.playGoldDrop?.();
      board.lastResult = {
        outcome: 'settled',
        reasonCode,
        reasonLabel,
        bossName: rpcRes.boss_name || bossName,
        bossIdx: rpcRes.boss_idx,
        windowIdx: rpcRes.window_idx,
        elapsedMs: rpcRes.elapsed_ms,
        rawDamage: rpcRes.raw_damage,
        damage: rpcRes.damage,
        maxDamage: rpcRes.max_damage,
        clamped: rpcRes.clamped,
        myDamage: rpcRes.my_damage,
        myStrikes: rpcRes.my_strikes,
        strikesLeft: rpcRes.strikes_left,
        bestStrike: rpcRes.best_strike,
        poolHp: rpcRes.pool_hp,
        poolDamage: rpcRes.pool_damage,
        defeated: rpcRes.defeated,
        defeatedNow: rpcRes.defeated_now,
        rewardCur: rpcRes.reward_cur,
        rewardItems: rpcRes.reward_items,
        itemsSkipped: rpcRes.items_skipped,
        autoSettlement: rpcRes.auto_settlement,
        atMs: Date.now()
      };
      board.lastFetchedAt = 0;
      actions.log?.(
        `🐉 [월드 보스 강습 정산] ${rpcRes.boss_name || bossName} 누적 피해 ${formatWorldBossDamage(rpcRes.damage)} · 창 누적 ${formatWorldBossDamage(rpcRes.my_damage)} · 공유 체력풀 ${formatWorldBossDamage(rpcRes.pool_damage)} / ${formatWorldBossDamage(rpcRes.pool_hp)}${rpcRes.defeated_now ? ' — 월드 보스 격파!' : ''} · 보상 +${Number(rpcRes.reward_cur || 0).toLocaleString()} 뎅${rpcRes.items_skipped ? ' (가방 부족: 재료 보상 생략)' : ''}`,
        'gold'
      );
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      if (!silent) state.callbacks?.onOpenModal?.('worldboss');
      return { ok: true, outcome: 'settled', reasonCode, damage: rpcRes.damage, rewardCur: rpcRes.reward_cur };
    }

    // 오프라인/헤드리스 단위 테스트 모드 (원격 세션 토큰 미보유 시에만 순수 SSOT 수식으로 정산)
    const nowMs = Date.now();
    const win = resolveWorldBossWindow(nowMs);
    const clampRes = clampWorldBossStrikeDamage({
      damage: rawDamage,
      elapsedMs,
      powerScore: resolveWorldBossPowerScore(player)
    });
    const applied = applyWorldBossStrikeToProgress(player.worldBoss, {
      damage: clampRes.damage,
      windowIdx: win.windowIdx
    });
    player.worldBoss = applied.progress;
    const reward = computeWorldBossStrikeReward({
      damage: clampRes.damage,
      isFirstStrikeOfWindow: applied.isFirstStrikeOfWindow
    });
    player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + reward.cronia));
    player.gold = player.cur;
    for (const it of reward.items) {
      player.consumables[it.itemId] = Math.min(9999, (player.consumables[it.itemId] || 0) + it.qty);
    }
    const mySlot = resolveWorldBossSlot(player.worldBoss, win.windowIdx);
    board.lastResult = {
      outcome: 'settled',
      reasonCode,
      reasonLabel,
      bossName: win.boss.name,
      bossIdx: win.bossIdx,
      windowIdx: win.windowIdx,
      elapsedMs,
      rawDamage,
      damage: clampRes.damage,
      maxDamage: clampRes.maxDamage,
      clamped: clampRes.clamped,
      myDamage: mySlot.damage,
      myStrikes: mySlot.strikes,
      strikesLeft: resolveWorldBossStrikesLeft(player.worldBoss, win.windowIdx),
      bestStrike: player.worldBoss.bestStrike,
      poolHp: win.poolHp,
      poolDamage: isGmCharacter(player) ? 0 : mySlot.damage,
      defeated: !isGmCharacter(player) && mySlot.damage >= win.poolHp,
      defeatedNow: false,
      rewardCur: reward.cronia,
      rewardItems: reward.items.map((it) => ({ item_id: it.itemId, qty: it.qty, bound: it.bound })),
      itemsSkipped: false,
      autoSettlement: null,
      atMs: nowMs
    };
    board.lastFetchedAt = 0;
    actions.log?.(
      `🐉 [월드 보스 강습 정산] ${win.boss.name} 누적 피해 ${formatWorldBossDamage(clampRes.damage)} · 보상 +${reward.cronia.toLocaleString()} 뎅`,
      'gold'
    );
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    if (!silent) state.callbacks?.onOpenModal?.('worldboss');
    return { ok: true, outcome: 'settled', reasonCode, damage: clampRes.damage, rewardCur: reward.cronia };
  }

  function forfeitWorldBossStrike(opts = {}) {
    if (!state.worldBossRun?.active && state.player?.mapId !== WORLD_BOSS_ARENA_MAP_ID) {
      return { ok: false, code: 'NOT_IN_STRIKE' };
    }
    return finishWorldBossStrike('FORFEIT', opts);
  }

  function onWorldBossMonsterKilled() {
    const run = state.worldBossRun;
    if (!run || !run.active || run.settling) return;
    Promise.resolve(finishWorldBossStrike('BOSS_DOWN')).catch(() => {});
  }

  function tickWorldBossStrike(dt = 0) {
    const run = state.worldBossRun;
    if (!run || !run.active || run.settling) return;
    if (state.player?.mapId !== WORLD_BOSS_ARENA_MAP_ID) {
      state.worldBossRun = null;
      return;
    }
    const step = Math.max(0, Number(dt) || 0);
    run.elapsedSec += step;
    run.remainSec = Math.max(0, run.timeLimitSec - run.elapsedSec);
    const bossMob = (state.monsters || []).find((m) => m && m.isWorldBossMob && m.hp > 0) || null;
    if (bossMob) {
      run.damage = measureWorldBossStrikeDamage(bossMob);
      run.bossHpPct = Math.max(0, Math.round((bossMob.hp / Math.max(1, bossMob.maxHp)) * 100));
    }
    if (run.remainSec <= 0) {
      Promise.resolve(finishWorldBossStrike('TIMEOUT')).catch(() => {});
    }
  }

  async function claimWorldBossSettlement() {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '캐릭터 정보를 찾을 수 없습니다.' };
    const board = state.worldBossBoard;
    const sess = StorageService.getSession?.();
    if (sess?.token) {
      await Promise.resolve(actions.saveCurrentCharacter?.(true, { force: true })).catch(() => {});
      await StorageService.waitForPendingSaves?.();
      const res = await StorageService.claimWorldBossSettlement();
      if (!res?.ok) {
        board.lastSettlement = {
          outcome: 'error',
          error: res?.error || '월드 보스 정산 수령에 실패했습니다.',
          code: res?.code || 'WORLD_BOSS_CLAIM_FAILED',
          atMs: Date.now()
        };
        actions.log?.(`⚠ [월드 보스] ${board.lastSettlement.error}`, 'warn');
        return res;
      }
      player.worldBoss = sanitizeWorldBossProgress(res.world_boss);
      if (Array.isArray(res.items)) {
        applyAuthoritativeInventorySnapshot({ cur: res.cur, items: res.items, warehouse: res.warehouse });
      } else {
        player.cur = Number(res.cur ?? player.cur);
        player.gold = player.cur;
      }
      SoundEngine.playGoldDrop?.();
      board.lastSettlement = {
        outcome: 'claimed',
        bossName: res.boss_name,
        bossIdx: res.boss_idx,
        windowIdx: res.window_idx,
        damage: res.damage,
        poolHp: res.pool_hp,
        poolDamage: res.pool_damage,
        defeated: res.defeated,
        eligible: res.eligible,
        rank: res.rank,
        rankTier: res.rank_tier,
        rewardCur: res.reward_cur,
        rewardItems: res.reward_items,
        atMs: Date.now()
      };
      board.lastFetchedAt = 0;
      actions.log?.(
        `🎁 [월드 보스 정산] ${res.boss_name} ${res.defeated ? '격파' : '미격파'} · 피해 ${res.rank > 0 ? `${res.rank}위` : '순위권 밖'} · 보상 +${Number(res.reward_cur || 0).toLocaleString()} 뎅`,
        'gold'
      );
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return res;
    }

    // 오프라인/헤드리스 단위 테스트 모드
    const nowMs = Date.now();
    const win = resolveWorldBossWindow(nowMs);
    const prog = ensurePlayerWorldBossProgress(player);
    const claim = isWorldBossSettlementClaimable(prog, win.windowIdx);
    if (!claim.claimable || isGmCharacter(player)) {
      return {
        ok: false,
        code: 'NOTHING_TO_CLAIM',
        error: '수령할 월드 보스 정산이 없습니다. (종료 후 2시간 이내 · 1회 한정)'
      };
    }
    const targetBoss = WORLD_BOSSES[claim.windowIdx % WORLD_BOSSES.length];
    const settle = computeWorldBossSettlement({
      bossIdx: targetBoss.idx,
      defeated: claim.damage >= targetBoss.poolHp,
      rank: 1,
      damage: claim.damage,
      poolHp: targetBoss.poolHp
    });
    player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + settle.cronia));
    player.gold = player.cur;
    for (const it of settle.items) {
      player.consumables[it.itemId] = Math.min(9999, (player.consumables[it.itemId] || 0) + it.qty);
    }
    player.worldBoss = sanitizeWorldBossProgress({
      window_idx: prog.windowIdx,
      damage: prog.damage,
      strikes: prog.strikes,
      settled: claim.slot === 'cur' ? true : prog.settled,
      best_strike: prog.bestStrike,
      prev_window_idx: prog.prevWindowIdx,
      prev_damage: prog.prevDamage,
      prev_settled: claim.slot === 'prev' ? true : prog.prevSettled,
      total_strikes: prog.totalStrikes,
      lifetime_damage: prog.lifetimeDamage,
      kills: prog.kills + (settle.eligible && settle.defeated ? 1 : 0),
      top_ranks: prog.topRanks + (settle.eligible && settle.rank >= 1 && settle.rank <= 3 ? 1 : 0)
    });
    board.lastSettlement = {
      outcome: 'claimed',
      bossName: targetBoss.name,
      bossIdx: targetBoss.idx,
      windowIdx: claim.windowIdx,
      damage: claim.damage,
      poolHp: targetBoss.poolHp,
      poolDamage: claim.damage,
      defeated: settle.defeated,
      eligible: settle.eligible,
      rank: settle.rank,
      rankTier: settle.rankTierId,
      rewardCur: settle.cronia,
      rewardItems: settle.items.map((it) => ({ item_id: it.itemId, qty: it.qty, bound: it.bound })),
      atMs: nowMs
    };
    board.lastFetchedAt = 0;
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      window_idx: claim.windowIdx,
      boss_idx: targetBoss.idx,
      boss_name: targetBoss.name,
      damage: claim.damage,
      defeated: settle.defeated,
      eligible: settle.eligible,
      rank: settle.rank,
      reward_cur: settle.cronia,
      reward_items: board.lastSettlement.rewardItems
    };
  }

  function getWorldBossState(nowMs = Date.now()) {
    const player = state.player;
    const derived = state.derivedStats || (player ? recalcStats() : null);
    const progress = ensurePlayerWorldBossProgress(player);
    const win = resolveWorldBossWindow(nowMs);
    const board = state.worldBossBoard || {};
    const claim = isWorldBossSettlementClaimable(progress, win.windowIdx);
    const aliveBoss = state.worldBossRun?.active
      ? (state.monsters || []).find((m) => m && m.isWorldBossMob && m.hp > 0) || null
      : null;
    return {
      minLevel: WORLD_BOSS_MIN_LEVEL,
      strikeSec: WORLD_BOSS_STRIKE_SEC,
      strikeHp: WORLD_BOSS_STRIKE_HP,
      strikesPerWindow: WORLD_BOSS_STRIKES_PER_WINDOW,
      bosses: WORLD_BOSSES,
      window: win,
      progress,
      strikesLeft: resolveWorldBossStrikesLeft(progress, win.windowIdx),
      claim,
      powerScore: resolveWorldBossPowerScore(player),
      maxHp: derived?.maxHp || 0,
      status: board.status || null,
      lastResult: board.lastResult || null,
      lastSettlement: board.lastSettlement || null,
      activeRun: state.worldBossRun?.active
        ? {
            ...state.worldBossRun,
            bossAlive: Boolean(aliveBoss)
          }
        : null,
      evaluateEntry: () =>
        evaluateWorldBossEntry({
          player,
          actorState: state.actorState,
          mapsById: GameData.MAPS,
          activeRun: state.worldBossRun,
          activeProofTowerRun: state.proofTowerRun,
          activeAbyssRiftRun: state.abyssRiftRun,
          progress,
          nowMs
        })
    };
  }

  // ---------------------------------------------------------------------------
  // [Phase C38] 결의단 성소 방어전 & 성소 지하 비밀 던전 (점령 결의단 전용 · 서버 권위 정산)
  // ---------------------------------------------------------------------------
  if (!state.sanctuarySiegeBoard) {
    state.sanctuarySiegeBoard = {
      status: null,
      lastResult: null,
      lastSettlement: null,
      lastFetchedAt: 0
    };
  }

  function ensurePlayerSanctuarySiegeProgress(player = state.player) {
    if (!player) return sanitizeSanctuarySiegeProgress(null);
    player.sanctuarySiege = sanitizeSanctuarySiegeProgress(player.sanctuarySiege ?? player.sanctuary_siege);
    return player.sanctuarySiege;
  }

  const LOCAL_SIEGE_FALLBACK_GUILD_ID = '00000000-0000-0000-0000-000000000001';

  function resolveLocalSiegeGuildInfo(player = state.player) {
    const isGm = isGmCharacter(player);
    const socialGuild = state.socialState?.guild || null;
    const rawGuildId = String(socialGuild?.id || player?.guildId || '').trim().toLowerCase();
    const validUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(rawGuildId)
      ? rawGuildId
      : null;
    const localHolder =
      !isGm &&
      Boolean(
        state.socialState?.isSanctuaryHolder ||
          socialGuild?.is_sanctuary_holder ||
          player?.isSanctuaryHolder
      );
    const hasGuild = Boolean(validUuid || socialGuild?.name || localHolder);
    const guildId = validUuid || (hasGuild ? LOCAL_SIEGE_FALLBACK_GUILD_ID : null);
    const guildName = socialGuild?.name || player?.guildName || (localHolder ? '성소 수호 결의단' : null);
    return {
      has_guild: hasGuild,
      guild_id: guildId,
      guild_name: guildName,
      is_holder: localHolder,
      holder_until: socialGuild?.sanctuary_holder_until || null
    };
  }

  function isSanctuarySiegeHolder() {
    if (isGmCharacter(state.player)) return false;
    const board = state.sanctuarySiegeBoard;
    if (board?.status?.source === 'remote' && board.status.guild) {
      return Boolean(board.status.guild.is_holder);
    }
    if (board?.status?.guild?.is_holder) return true;
    return resolveLocalSiegeGuildInfo(state.player).is_holder;
  }

  function buildLocalSanctuarySiegeStatus(nowMs = Date.now()) {
    const player = state.player;
    const isGm = isGmCharacter(player);
    const prog = ensurePlayerSanctuarySiegeProgress(player);
    const guildInfo = resolveLocalSiegeGuildInfo(player);
    const win = resolveSiegeWindow(nowMs);
    const day = resolveSiegeDay(nowMs);
    const uc = resolveUndercroftState(prog, day.dayIdx);
    const mySlot = guildInfo.guild_id
      ? resolveDefenseSlot(prog, win.windowIdx, guildInfo.guild_id)
      : { found: false, slot: null, damage: 0, strikes: 0 };
    const myDamage = mySlot.found && mySlot.slot === 'cur' ? mySlot.damage : 0;
    const poolDamage = !isGm && guildInfo.has_guild ? myDamage : 0;
    const rankings =
      player && poolDamage > 0
        ? [
            {
              rank: 1,
              character_id: player.id || 'local',
              nickname: player.nickname || player.name || '영웅',
              class_id: player.classId || 'knight',
              level: player.level || 1,
              damage: poolDamage
            }
          ]
        : [];

    const prevWin = win.windowIdx - 1;
    let previous = null;
    if (prevWin >= 0 && guildInfo.has_guild && !isGm) {
      const prevRaider = getSiegeRaiderSpec(prevWin % 3) || SIEGE_RAIDERS[0];
      const prevSlot = resolveDefenseSlot(prog, prevWin, guildInfo.guild_id);
      const prevDmg = prevSlot.found ? prevSlot.damage : 0;
      const claimable = Boolean(prevSlot.found && !prevSlot.settled && prevDmg > 0);
      const prevSuccess = prevDmg >= prevRaider.poolHp;
      const settle = claimable
        ? computeDefenseSettlement({
            raiderIdx: prevRaider.idx,
            success: prevSuccess,
            rank: 1,
            damage: prevDmg,
            poolHp: prevRaider.poolHp
          })
        : null;
      previous = {
        window_idx: prevWin,
        raider_idx: prevRaider.idx,
        raider_name: prevRaider.name,
        pool_hp: prevRaider.poolHp,
        pool_damage: prevDmg,
        success: prevSuccess,
        participants: prevDmg > 0 ? 1 : 0,
        my_damage: prevDmg,
        settled: prevSlot.settled,
        claimable,
        preview: settle
          ? {
              window_idx: prevWin,
              raider_idx: prevRaider.idx,
              raider_name: prevRaider.name,
              pool_hp: prevRaider.poolHp,
              pool_damage: prevDmg,
              participants: prevDmg > 0 ? 1 : 0,
              success: settle.success,
              eligible: settle.eligible,
              damage: prevDmg,
              rank: settle.rank,
              rank_tier: settle.rankTierId,
              reward_cur: settle.cronia,
              reward_items: settle.items.map((it) => ({ item_id: it.itemId, qty: it.qty, bound: it.bound })),
              reward_keys: settle.keys
            }
          : null
      };
    }

    return {
      ok: true,
      source: 'local',
      guild: guildInfo,
      window: {
        window_idx: win.windowIdx,
        window_id: win.windowId,
        raider_idx: win.raiderIdx,
        raider_name: win.raider.name,
        starts_at_ms: win.startsAtMs,
        ends_at_ms: win.endsAtMs,
        remaining_sec: win.remainingSec,
        pool_hp: win.poolHp,
        pool_damage: poolDamage,
        success: poolDamage >= win.poolHp,
        participants: poolDamage > 0 ? 1 : 0,
        my_damage: myDamage,
        my_strikes: mySlot.found && mySlot.slot === 'cur' ? mySlot.strikes : 0,
        strikes_left: resolveDefenseStrikesLeft(prog, win.windowIdx),
        my_rank: poolDamage > 0 ? 1 : 0
      },
      rankings,
      previous,
      undercroft: {
        day_idx: day.dayIdx,
        mask: uc.mask,
        keys: uc.keys,
        remaining_sec: day.remainingSec
      },
      sanctuary_siege: prog
    };
  }

  async function fetchSanctuarySiegeStatus() {
    const sess = StorageService.getSession?.();
    const board = state.sanctuarySiegeBoard;
    if (sess?.token) {
      const res = await StorageService.fetchSanctuarySiegeStatus();
      if (res?.ok) {
        board.status = res;
        board.lastFetchedAt = Date.now();
        if (state.player && res.sanctuary_siege) {
          state.player.sanctuarySiege = sanitizeSanctuarySiegeProgress(res.sanctuary_siege);
        }
      }
      return res;
    }
    const local = buildLocalSanctuarySiegeStatus(Date.now());
    board.status = local;
    board.lastFetchedAt = Date.now();
    return local;
  }

  function startSanctuarySiege(opts = null) {
    const player = state.player;
    const actorState = state.actorState;
    const mode = opts?.mode === 'undercroft' ? 'undercroft' : 'defense';
    const floor = mode === 'undercroft' ? Math.floor(Number(opts?.floor) || 1) : 0;
    const nowMs =
      opts?.nowMs !== undefined && Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    recalcStats();
    const derivedStats = state.derivedStats;
    const check = evaluateSiegeEntry({
      player,
      actorState,
      mapsById: GameData.MAPS,
      mode,
      floor,
      isHolder: opts?.isHolder !== undefined ? Boolean(opts.isHolder) : isSanctuarySiegeHolder(),
      activeRun: state.sanctuarySiegeRun,
      activeProofTowerRun: state.proofTowerRun,
      activeAbyssRiftRun: state.abyssRiftRun,
      activeWorldBossRun: state.worldBossRun,
      progress: player?.sanctuarySiege,
      nowMs
    });
    if (!check.ok) {
      actions.log?.(`⚠ [성소 방어전] ${check.msg}`, 'warn');
      return { ok: false, code: check.code, error: check.msg };
    }

    const isDefense = mode === 'defense';
    const target = isDefense ? check.raider : check.spec;
    const timeLimitSec = isDefense ? SIEGE_DEFENSE_STRIKE_SEC : target.timeSec;
    const capHp = isDefense ? SIEGE_DEFENSE_STRIKE_HP : target.hp;
    player.hp = derivedStats.maxHp;
    player.mp = derivedStats.maxMp;
    actorState.potionCd = 0;

    state.sanctuarySiegeRun = {
      active: true,
      settling: false,
      mode,
      floor: isDefense ? 0 : target.floor,
      windowIdx: isDefense ? check.window.windowIdx : 0,
      raiderIdx: isDefense ? target.idx : -1,
      targetName: target.name,
      targetColor: target.color,
      capHp,
      timeLimitSec,
      elapsedSec: 0,
      remainSec: timeLimitSec,
      damage: 0,
      bossHpPct: 100,
      startedAtMs: nowMs
    };

    actions.enterMap?.(SANCTUARY_SIEGE_ARENA_MAP_ID, 17.0, 25.5, true);
    const spec = buildSiegeEntitySpec(target, mode);
    const bossMob = actions.spawnAbyssRiftMonster?.(spec, {
      x: spec.x,
      y: spec.y,
      uid: spec.uid,
      isBoss: true,
      isMidBoss: false,
      slotId: spec.slotId
    });
    if (bossMob) {
      bossMob.isSiegeMob = true;
      actorState.targetMonster = bossMob;
    }
    actorState.autoHunt = true;
    PowerSaveManager.setAutoHuntActive(true);

    SoundEngine.playBossSpawn?.();
    actions.triggerShake?.(8, 0.35);
    actions.triggerScreenFlash?.('rgba(251, 191, 36, 0.7)', 0.25);
    actions.spawnBurstParticles?.(17.0, 13.8, target.color, 30);

    actions.log?.(
      isDefense
        ? `⚜ [성소 방어전 출정] ${target.name} — ${timeLimitSec}초 동안 최대 피해를 누적해 결의단 방벽을 지키세요! (이번 창 출정 잔여 ${check.strikesLeft}회 · 사망·중단 시에도 누적 피해는 정산됩니다)`
        : `🕯 [성소 지하 던전 ${target.floor}층] ${target.name} — ${timeLimitSec}초 안에 격파하세요! (격파 실패 시 소모 없음)`,
      'legend'
    );
    state.callbacks?.onHudUpdate?.();
    return { ok: true, mode, floor: isDefense ? 0 : target.floor, timeLimitSec, strikesLeft: check.strikesLeft ?? null };
  }

  async function finishSanctuarySiege(reasonCode = 'TIMEOUT', opts = {}) {
    const run = state.sanctuarySiegeRun;
    const player = state.player;
    if (!run || !run.active || run.settling || !player) {
      if (
        player &&
        player.mapId === SANCTUARY_SIEGE_ARENA_MAP_ID &&
        !state.abyssRiftRun?.active &&
        !state.worldBossRun?.active
      ) {
        restoreSafeTownAfterAbyssRift();
      }
      return { ok: false, reason: reasonCode };
    }
    run.settling = true;

    const isDefense = run.mode === 'defense';
    const bossMob = (state.monsters || []).find((m) => m && m.isSiegeMob) || null;
    const bossDead = reasonCode === 'BOSS_DOWN' || Boolean(bossMob && !(bossMob.hp > 0));
    const rawDamage = bossDead
      ? run.capHp
      : bossMob
        ? measureSiegeDamage(bossMob, run.capHp)
        : Math.max(0, Math.floor(Number(run.damage) || 0));
    const minMs = isDefense ? SIEGE_DEFENSE_MIN_VALID_MS : SIEGE_UNDERCROFT_MIN_VALID_MS;
    const maxMs = isDefense ? SIEGE_DEFENSE_MAX_VALID_MS : run.timeLimitSec * 1000 + SIEGE_UNDERCROFT_TIME_GRACE_MS;
    const elapsedMs = Math.max(minMs, Math.min(maxMs, Math.round(run.elapsedSec * 1000)));
    const snapshot = { ...run };
    const board = state.sanctuarySiegeBoard;
    const silent = Boolean(opts?.silent);

    state.sanctuarySiegeRun = null;
    restoreSafeTownAfterAbyssRift();

    const reasonLabel =
      reasonCode === 'DEFEAT_DEATH'
        ? '전투 불능 (경험치·성향 페널티 0%)'
        : reasonCode === 'FORFEIT'
          ? '출정 중단 · 안전 귀환'
          : reasonCode === 'BOSS_DOWN'
            ? isDefense
              ? '강습 보스 완파'
              : '층 수문장 격파'
            : `${run.timeLimitSec}초 제한시간 종료`;

    const base = {
      mode: run.mode,
      floor: run.floor,
      reasonCode,
      reasonLabel,
      targetName: snapshot.targetName,
      windowIdx: snapshot.windowIdx,
      elapsedMs,
      atMs: Date.now()
    };

    // 지하 던전: 격파하지 못하면 서버 정산·소모 없이 귀환
    if (!isDefense && !bossDead) {
      board.lastResult = { ...base, outcome: 'failed', damage: rawDamage };
      if (!silent) {
        actions.log?.(
          `🕯 [성소 지하 던전 ${run.floor}층] ${reasonLabel} — 격파에 실패했지만 소모된 것은 없습니다. 다시 도전하세요.`,
          'warn'
        );
        if (reasonCode !== 'FORFEIT') state.callbacks?.onOpenModal?.('sanctuarysiege');
      }
      return { ok: true, outcome: 'failed', reasonCode };
    }
    if (isDefense && rawDamage <= 0) {
      board.lastResult = { ...base, outcome: 'no_damage', damage: 0 };
      if (!silent) {
        actions.log?.(
          `🛡 [성소 방어전 종료] ${reasonLabel} — 누적 피해가 없어 출정 횟수가 차감되지 않았습니다.`,
          'warn'
        );
        if (reasonCode !== 'FORFEIT') state.callbacks?.onOpenModal?.('sanctuarysiege');
      }
      return { ok: true, outcome: 'no_damage', reasonCode };
    }

    const sess = StorageService.getSession?.();
    if (!sess?.token) {
      // 오프라인/헤드리스 단위 테스트 모드 (원격 세션 토큰 미보유 시에만 순수 SSOT 수식으로 정산)
      const nowMs = Date.now();
      const powerScore = resolveWorldBossPowerScore(player);
      const guildInfo = resolveLocalSiegeGuildInfo(player);
      if (!guildInfo.is_holder) {
        board.lastResult = {
          ...base,
          outcome: 'error',
          damage: rawDamage,
          error: '결의의 성소를 점령 중인 [성소 수호 결의단] 단원만 출정 결과를 정산할 수 있습니다.'
        };
        if (!silent) state.callbacks?.onOpenModal?.('sanctuarysiege');
        return { ok: false, code: 'NOT_SANCTUARY_HOLDER' };
      }
      if (isDefense) {
        const win = resolveSiegeWindow(nowMs);
        const clampRes = clampSiegeStrikeDamage({
          damage: rawDamage,
          elapsedMs,
          powerScore,
          cap: SIEGE_DEFENSE_STRIKE_HP
        });
        const applied = applyDefenseStrikeToProgress(player.sanctuarySiege, {
          damage: clampRes.damage,
          windowIdx: win.windowIdx,
          guildId: guildInfo.guild_id
        });
        player.sanctuarySiege = applied.progress;
        const reward = computeDefenseStrikeReward({
          damage: clampRes.damage,
          isFirstStrikeOfWindow: applied.isFirstStrikeOfWindow
        });
        player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + reward.cronia));
        player.gold = player.cur;
        for (const it of reward.items) {
          player.consumables[it.itemId] = Math.min(9999, (player.consumables[it.itemId] || 0) + it.qty);
        }
        const mySlot = resolveDefenseSlot(player.sanctuarySiege, win.windowIdx, guildInfo.guild_id);
        board.lastResult = {
          ...base,
          outcome: 'settled',
          cleared: false,
          raiderName: win.raider.name,
          floorName: '',
          rawDamage,
          damage: clampRes.damage,
          maxDamage: clampRes.maxDamage,
          clamped: clampRes.clamped,
          myDamage: mySlot.damage,
          myStrikes: mySlot.strikes,
          strikesLeft: resolveDefenseStrikesLeft(player.sanctuarySiege, win.windowIdx),
          poolHp: win.poolHp,
          poolDamage: mySlot.damage,
          successNow: mySlot.damage >= win.poolHp && mySlot.damage - clampRes.damage < win.poolHp,
          keys: player.sanctuarySiege.keys,
          rewardCur: reward.cronia,
          rewardItems: reward.items.map((it) => ({ item_id: it.itemId, qty: it.qty, bound: it.bound })),
          itemsSkipped: false
        };
        board.lastFetchedAt = 0;
        actions.log?.(
          `⚜ [성소 방어전 정산] ${win.raider.name} 누적 피해 ${formatSiegeDamage(clampRes.damage)} · 보상 +${reward.cronia.toLocaleString()} 뎅`,
          'legend'
        );
        state.callbacks?.onInventoryChanged?.();
        state.callbacks?.onHudUpdate?.();
        if (!silent) state.callbacks?.onOpenModal?.('sanctuarysiege');
        return { ok: true, outcome: 'settled', reasonCode, damage: clampRes.damage, rewardCur: reward.cronia };
      }

      const floorSpec = getUndercroftFloorSpec(run.floor);
      const clearCheck = evaluateUndercroftClear({
        floor: run.floor,
        damage: rawDamage,
        elapsedMs,
        powerScore
      });
      if (!floorSpec || !clearCheck.cleared) {
        board.lastResult = {
          ...base,
          outcome: 'error',
          damage: rawDamage,
          error: '지하 던전 층 격파 기록이 검증되지 않았습니다.'
        };
        if (!silent) state.callbacks?.onOpenModal?.('sanctuarysiege');
        return { ok: false, code: clearCheck.code || 'NOT_CLEARED' };
      }
      const day = resolveSiegeDay(nowMs);
      const appliedUc = applyUndercroftClearToProgress(player.sanctuarySiege, {
        floor: floorSpec.floor,
        dayIdx: day.dayIdx
      });
      if (!appliedUc.applied) {
        board.lastResult = {
          ...base,
          outcome: 'error',
          damage: rawDamage,
          error: '이미 격파했거나 출정 조건을 충족하지 못했습니다.'
        };
        if (!silent) state.callbacks?.onOpenModal?.('sanctuarysiege');
        return { ok: false, code: 'FLOOR_LOCKED' };
      }
      player.sanctuarySiege = appliedUc.progress;
      player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + floorSpec.rewardCronia));
      player.gold = player.cur;
      for (const it of floorSpec.rewardItems) {
        player.consumables[it.itemId] = Math.min(9999, (player.consumables[it.itemId] || 0) + it.qty);
      }
      board.lastResult = {
        ...base,
        outcome: 'settled',
        cleared: true,
        raiderName: '',
        floorName: floorSpec.name,
        rawDamage,
        damage: floorSpec.hp,
        maxDamage: clearCheck.maxDamage,
        clamped: false,
        myDamage: 0,
        myStrikes: 0,
        strikesLeft: resolveDefenseStrikesLeft(player.sanctuarySiege, resolveSiegeWindow(nowMs).windowIdx),
        poolHp: 0,
        poolDamage: 0,
        successNow: false,
        keys: player.sanctuarySiege.keys,
        rewardCur: floorSpec.rewardCronia,
        rewardItems: floorSpec.rewardItems.map((it) => ({ item_id: it.itemId, qty: it.qty, bound: it.bound })),
        itemsSkipped: false
      };
      board.lastFetchedAt = 0;
      actions.log?.(
        `🕯 [성소 지하 던전 ${floorSpec.floor}층 격파] ${floorSpec.name} · 보상 +${floorSpec.rewardCronia.toLocaleString()} 뎅`,
        'legend'
      );
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      if (!silent) state.callbacks?.onOpenModal?.('sanctuarysiege');
      return { ok: true, outcome: 'settled', reasonCode, damage: floorSpec.hp, rewardCur: floorSpec.rewardCronia };
    }

    await Promise.resolve(actions.saveCurrentCharacter?.(true, { force: true })).catch(() => {});
    await StorageService.waitForPendingSaves?.();
    const rpcRes = await StorageService.strikeSanctuarySiege(run.mode, run.floor, rawDamage, elapsedMs);
    if (!rpcRes?.ok) {
      board.lastResult = {
        ...base,
        outcome: 'error',
        damage: rawDamage,
        error: rpcRes?.error || '서버 정산에 실패했습니다.'
      };
      actions.log?.(`⚠ [성소 방어전] ${rpcRes?.error || '정산에 실패했습니다.'}`, 'warn');
      if (!silent) state.callbacks?.onOpenModal?.('sanctuarysiege');
      return rpcRes;
    }

    player.sanctuarySiege = sanitizeSanctuarySiegeProgress(rpcRes.sanctuary_siege);
    if (Array.isArray(rpcRes.items)) {
      applyAuthoritativeInventorySnapshot({ cur: rpcRes.cur, items: rpcRes.items, warehouse: rpcRes.warehouse });
    } else {
      player.cur = Number(rpcRes.cur ?? player.cur);
      player.gold = player.cur;
    }
    SoundEngine.playGoldDrop?.();
    board.lastResult = {
      ...base,
      outcome: 'settled',
      cleared: rpcRes.cleared,
      raiderName: rpcRes.raider_name,
      floorName: rpcRes.floor_name,
      rawDamage: rpcRes.raw_damage,
      damage: rpcRes.damage,
      maxDamage: rpcRes.max_damage,
      clamped: rpcRes.clamped,
      myDamage: rpcRes.my_damage,
      myStrikes: rpcRes.my_strikes,
      strikesLeft: rpcRes.strikes_left,
      poolHp: rpcRes.pool_hp,
      poolDamage: rpcRes.pool_damage,
      successNow: rpcRes.success_now,
      keys: rpcRes.keys,
      rewardCur: rpcRes.reward_cur,
      rewardItems: rpcRes.reward_items,
      itemsSkipped: rpcRes.items_skipped
    };
    board.lastFetchedAt = 0;
    actions.log?.(
      isDefense
        ? `⚜ [성소 방어전 정산] ${rpcRes.raider_name} 누적 피해 ${formatSiegeDamage(rpcRes.damage)} · 결의단 방벽 ${formatSiegeDamage(rpcRes.pool_damage)} / ${formatSiegeDamage(rpcRes.pool_hp)}${rpcRes.success_now ? ' — 방어 성공!' : ''} · 보상 +${Number(rpcRes.reward_cur || 0).toLocaleString()} 뎅${rpcRes.items_skipped ? ' (가방 부족: 재료 보상 생략)' : ''}`
        : `🕯 [성소 지하 던전 ${rpcRes.floor}층 격파] ${rpcRes.floor_name} · 보상 +${Number(rpcRes.reward_cur || 0).toLocaleString()} 뎅${rpcRes.items_skipped ? ' (가방 부족: 재료 보상 생략)' : ''}${rpcRes.floor === 4 ? ` · 남은 열쇠 ${rpcRes.keys}개` : ''}`,
      'legend'
    );
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    if (!silent) state.callbacks?.onOpenModal?.('sanctuarysiege');
    return { ok: true, outcome: 'settled', reasonCode, damage: rpcRes.damage, rewardCur: rpcRes.reward_cur };
  }

  function forfeitSanctuarySiege(opts = {}) {
    if (!state.sanctuarySiegeRun?.active && state.player?.mapId !== SANCTUARY_SIEGE_ARENA_MAP_ID) {
      return { ok: false, code: 'NOT_IN_SIEGE' };
    }
    return finishSanctuarySiege('FORFEIT', opts);
  }

  function onSanctuarySiegeMonsterKilled() {
    const run = state.sanctuarySiegeRun;
    if (!run || !run.active || run.settling) return;
    Promise.resolve(finishSanctuarySiege('BOSS_DOWN')).catch(() => {});
  }

  function tickSanctuarySiege(dt = 0) {
    const run = state.sanctuarySiegeRun;
    if (!run || !run.active || run.settling) return;
    if (state.player?.mapId !== SANCTUARY_SIEGE_ARENA_MAP_ID) {
      state.sanctuarySiegeRun = null;
      return;
    }
    const step = Math.max(0, Number(dt) || 0);
    run.elapsedSec += step;
    run.remainSec = Math.max(0, run.timeLimitSec - run.elapsedSec);
    const bossMob = (state.monsters || []).find((m) => m && m.isSiegeMob && m.hp > 0) || null;
    if (bossMob) {
      run.damage = measureSiegeDamage(bossMob, run.capHp);
      run.bossHpPct = Math.max(0, Math.round((bossMob.hp / Math.max(1, bossMob.maxHp)) * 100));
    }
    if (run.remainSec <= 0) {
      Promise.resolve(finishSanctuarySiege('TIMEOUT')).catch(() => {});
    }
  }

  async function claimSanctuarySiegeSettlement() {
    const player = state.player;
    if (!player) return { ok: false, code: 'NO_PLAYER', error: '캐릭터 정보를 찾을 수 없습니다.' };
    const board = state.sanctuarySiegeBoard;
    const sess = StorageService.getSession?.();
    if (!sess?.token) {
      const nowMs = Date.now();
      const win = resolveSiegeWindow(nowMs);
      const prog = ensurePlayerSanctuarySiegeProgress(player);
      const claim = isDefenseSettlementClaimable(prog, win.windowIdx);
      if (!claim.claimable || isGmCharacter(player)) {
        return {
          ok: false,
          code: 'NOTHING_TO_CLAIM',
          error: '수령할 성소 방어전 정산이 없습니다. (종료 후 1시간 이내 · 1회 한정)'
        };
      }
      const raider = getSiegeRaiderSpec(claim.windowIdx % 3) || SIEGE_RAIDERS[0];
      const settle = computeDefenseSettlement({
        raiderIdx: raider.idx,
        success: claim.damage >= raider.poolHp,
        rank: 1,
        damage: claim.damage,
        poolHp: raider.poolHp
      });
      const prevKeys = prog.keys;
      const nextKeys = Math.min(3, prevKeys + settle.keys);
      const addedKeys = nextKeys - prevKeys;
      player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + settle.cronia));
      player.gold = player.cur;
      for (const it of settle.items) {
        player.consumables[it.itemId] = Math.min(9999, (player.consumables[it.itemId] || 0) + it.qty);
      }
      player.sanctuarySiege = sanitizeSanctuarySiegeProgress({
        ...prog,
        defSettled: claim.slot === 'cur' ? true : prog.defSettled,
        prevSettled: claim.slot === 'prev' ? true : prog.prevSettled,
        keys: nextKeys,
        defensesWon: prog.defensesWon + (settle.eligible && settle.success ? 1 : 0),
        mvps: prog.mvps + (settle.eligible && settle.success && settle.rank === 1 ? 1 : 0)
      });
      board.lastSettlement = {
        outcome: 'claimed',
        raiderName: raider.name,
        windowIdx: claim.windowIdx,
        damage: claim.damage,
        poolHp: raider.poolHp,
        poolDamage: claim.damage,
        success: settle.success,
        eligible: settle.eligible,
        rank: settle.rank,
        rankTier: settle.rankTierId,
        rewardCur: settle.cronia,
        rewardItems: settle.items.map((it) => ({ item_id: it.itemId, qty: it.qty, bound: it.bound })),
        rewardKeys: addedKeys,
        keys: nextKeys,
        atMs: nowMs
      };
      board.lastFetchedAt = 0;
      state.callbacks?.onInventoryChanged?.();
      state.callbacks?.onHudUpdate?.();
      return {
        ok: true,
        window_idx: claim.windowIdx,
        raider_idx: raider.idx,
        raider_name: raider.name,
        damage: claim.damage,
        success: settle.success,
        eligible: settle.eligible,
        rank: settle.rank,
        reward_cur: settle.cronia,
        reward_items: board.lastSettlement.rewardItems,
        reward_keys: addedKeys,
        keys: nextKeys
      };
    }
    await Promise.resolve(actions.saveCurrentCharacter?.(true, { force: true })).catch(() => {});
    await StorageService.waitForPendingSaves?.();
    const res = await StorageService.claimSanctuarySiegeSettlement();
    if (!res?.ok) {
      board.lastSettlement = {
        outcome: 'error',
        error: res?.error || '성소 방어전 정산 수령에 실패했습니다.',
        code: res?.code || 'SANCTUARY_SIEGE_CLAIM_FAILED',
        atMs: Date.now()
      };
      actions.log?.(`⚠ [성소 방어전] ${board.lastSettlement.error}`, 'warn');
      return res;
    }
    player.sanctuarySiege = sanitizeSanctuarySiegeProgress(res.sanctuary_siege);
    if (Array.isArray(res.items)) {
      applyAuthoritativeInventorySnapshot({ cur: res.cur, items: res.items, warehouse: res.warehouse });
    } else {
      player.cur = Number(res.cur ?? player.cur);
      player.gold = player.cur;
    }
    SoundEngine.playGoldDrop?.();
    board.lastSettlement = {
      outcome: 'claimed',
      raiderName: res.raider_name,
      windowIdx: res.window_idx,
      damage: res.damage,
      poolHp: res.pool_hp,
      poolDamage: res.pool_damage,
      success: res.success,
      eligible: res.eligible,
      rank: res.rank,
      rankTier: res.rank_tier,
      rewardCur: res.reward_cur,
      rewardItems: res.reward_items,
      rewardKeys: res.reward_keys,
      keys: res.keys,
      atMs: Date.now()
    };
    board.lastFetchedAt = 0;
    actions.log?.(
      `🎁 [성소 방어전 정산] ${res.raider_name} ${res.success ? '방어 성공' : '방어 실패'} · 결의단 내 피해 ${res.rank > 0 ? `${res.rank}위` : '순위권 밖'} · 보상 +${Number(res.reward_cur || 0).toLocaleString()} 뎅${res.reward_keys > 0 ? ` · 지하 묘실 열쇠 +${res.reward_keys}` : ''}`,
      'gold'
    );
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    return res;
  }

  function getSanctuarySiegeState(nowMs = Date.now()) {
    const player = state.player;
    const progress = ensurePlayerSanctuarySiegeProgress(player);
    const win = resolveSiegeWindow(nowMs);
    const day = resolveSiegeDay(nowMs);
    const board = state.sanctuarySiegeBoard || {};
    const claim = isDefenseSettlementClaimable(progress, win.windowIdx);
    const run = state.sanctuarySiegeRun;
    const isHolder = isSanctuarySiegeHolder();
    return {
      minLevel: SANCTUARY_SIEGE_MIN_LEVEL,
      strikeSec: SIEGE_DEFENSE_STRIKE_SEC,
      strikeHp: SIEGE_DEFENSE_STRIKE_HP,
      strikesPerWindow: SIEGE_DEFENSE_STRIKES_PER_WINDOW,
      raiders: SIEGE_RAIDERS,
      floors: SIEGE_UNDERCROFT_FLOORS,
      window: win,
      day,
      progress,
      isHolder,
      strikesLeft: resolveDefenseStrikesLeft(progress, win.windowIdx),
      undercroft: resolveUndercroftState(progress, day.dayIdx),
      claim,
      powerScore: resolveWorldBossPowerScore(player),
      status: board.status || null,
      lastResult: board.lastResult || null,
      lastSettlement: board.lastSettlement || null,
      activeRun: run?.active ? { ...run } : null,
      evaluateEntry: (mode = 'defense', floor = 1) =>
        evaluateSiegeEntry({
          player,
          actorState: state.actorState,
          mapsById: GameData.MAPS,
          mode,
          floor,
          isHolder,
          activeRun: state.sanctuarySiegeRun,
          activeProofTowerRun: state.proofTowerRun,
          activeAbyssRiftRun: state.abyssRiftRun,
          activeWorldBossRun: state.worldBossRun,
          progress,
          nowMs
        })
    };
  }

  function ensureGmRuntimeState() {
    if (!state.gmRuntime || typeof state.gmRuntime !== 'object') {
      state.gmRuntime = createDefaultGmRuntimeState();
    }
    return state.gmRuntime;
  }

  function getGmState() {
    const player = state.player;
    const isGm = isGmCharacter(player);
    const rt = ensureGmRuntimeState();
    const curMap = player ? GameData.MAPS[player.mapId] : null;
    const bossTpl = curMap?.bossMonsterId ? GameData.MONSTERS[curMap.bossMonsterId] : null;
    const aliveBossCount = (state.monsters || []).filter((m) => m?.tpl?.isBoss && m.hp > 0).length;
    const aliveRegularCount = (state.monsters || []).filter((m) => m && !m.tpl?.isBoss && m.hp > 0).length;
    return {
      isGm,
      godMode: isGm ? Boolean(rt.godMode) : false,
      damageMultiplier: isGm ? normalizeGmDamageMultiplier(rt.damageMultiplier) : 1,
      worldClockMode: isGm ? normalizeGmWorldClockMode(rt.worldClockMode) : 'auto',
      worldPhaseId: state.worldClock?.phaseId || 'day',
      currentMapId: player?.mapId || 'whisper_isle',
      currentMapName: curMap?.name || '속삭임 섬',
      isSafeZone: Boolean(curMap?.isSafeZone),
      mapBossId: bossTpl?.id || null,
      mapBossName: bossTpl?.name || null,
      aliveBossCount,
      aliveRegularCount
    };
  }

  async function executeGmCommand(rawAction, rawPayload = {}) {
    const player = state.player;
    if (!isGmCharacter(player)) {
      return {
        ok: false,
        code: 'FORBIDDEN_NOT_GM',
        error: '운영자 권한이 없는 캐릭터입니다.'
      };
    }
    const action = String(rawAction || '').trim().toLowerCase();
    const payload = rawPayload && typeof rawPayload === 'object' ? { ...rawPayload } : {};
    const rt = ensureGmRuntimeState();

    if (action === 'toggle_god_mode') {
      rt.godMode = typeof payload.enabled === 'boolean' ? payload.enabled : !rt.godMode;
      recalcStats();
      if (rt.godMode && state.derivedStats) {
        player.hp = state.derivedStats.maxHp;
        player.mp = state.derivedStats.maxMp;
        if (state.actorState) state.actorState.sanctuaryShackleTimer = 0;
      }
      const msg = rt.godMode
        ? '🛡 [GM 무적 ON] 모든 일반·보스 장판 피해가 0으로 무효화됩니다.'
        : '⚔ [GM 무적 OFF] 일반 피격 판정으로 복귀했습니다.';
      actions.log?.(msg, 'gold');
      state.callbacks?.onHudUpdate?.();
      return { ok: true, gmState: getGmState(), summary: msg };
    }

    if (action === 'set_damage_multiplier') {
      rt.damageMultiplier = normalizeGmDamageMultiplier(payload.multiplier);
      recalcStats();
      const msg = `⚡ [GM 공격 배율] 공격력 배율이 ${rt.damageMultiplier}배로 적용되었습니다. (현재 공격력: ${state.derivedStats?.atk?.toLocaleString() || 0})`;
      actions.log?.(msg, 'gold');
      state.callbacks?.onHudUpdate?.();
      return { ok: true, gmState: getGmState(), summary: msg };
    }

    if (action === 'full_heal') {
      recalcStats();
      player.hp = state.derivedStats?.maxHp || player.hp;
      player.mp = state.derivedStats?.maxMp || player.mp;
      if (state.actorState) {
        state.actorState.primarySkillCd = 0;
        state.actorState.secondarySkillCd = 0;
        state.actorState.skillCooldowns = {};
        state.actorState.potionCd = 0;
        state.actorState.sanctuaryShackleTimer = 0;
      }
      const msg = '✨ [GM 완전 회복] HP/MP 100% 회복 및 모든 스킬·물약 재사용 대기시간을 초기화했습니다.';
      actions.log?.(msg, 'gold');
      state.callbacks?.onHudUpdate?.();
      return { ok: true, gmState: getGmState(), summary: msg };
    }

    if (action === 'set_world_clock') {
      const mode = normalizeGmWorldClockMode(payload.mode);
      rt.worldClockMode = mode;
      actions.setWorldClockOverride?.(mode === 'auto' ? null : mode);
      const labelMap = { auto: '실시간(자동)', day: '낮', dusk: '황혼', night: '밤(언데드 폭주)' };
      const msg = `🌙 [GM 월드 시간대] 로컬 테스트 시간대를 '${labelMap[mode] || mode}'(으)로 전환했습니다.`;
      actions.log?.(msg, 'gold');
      state.callbacks?.onHudUpdate?.();
      return { ok: true, gmState: getGmState(), summary: msg };
    }

    if (action === 'spawn_boss') {
      const spawnRes = actions.gmSpawnBossNow?.({
        bossId: payload.bossId || null,
        allowDuplicate: Boolean(payload.allowDuplicate)
      });
      state.callbacks?.onHudUpdate?.();
      return spawnRes
        ? { ...spawnRes, gmState: getGmState(), summary: spawnRes.ok ? `보스 '${spawnRes.bossName}' 소환 완료` : spawnRes.error }
        : { ok: false, code: 'SPAWN_UNAVAILABLE', error: '보스 소환 모듈을 찾을 수 없습니다.' };
    }

    if (action === 'kill_nearby_mobs') {
      const curMap = GameData.MAPS[player.mapId];
      if (!curMap || curMap.isSafeZone) {
        return { ok: false, code: 'SAFE_ZONE', error: '안전지대에는 처치할 몬스터가 없습니다.' };
      }
      const includeBoss = Boolean(payload.includeBoss);
      const targets = (state.monsters || []).filter(
        (m) => m && m.hp > 0 && (includeBoss || !m.tpl?.isBoss)
      );
      if (targets.length === 0) {
        return { ok: false, code: 'NO_TARGETS', error: '현재 맵에 처치할 생존 몬스터가 없습니다.' };
      }
      for (const mob of targets) {
        mob.hp = 0;
        handleMonsterDeath(mob);
      }
      const msg = `💥 [GM 일괄 처치] 현재 맵 몬스터 ${targets.length}마리를 즉시 토벌했습니다.`;
      actions.log?.(msg, 'gold');
      state.callbacks?.onHudUpdate?.();
      return { ok: true, killedCount: targets.length, gmState: getGmState(), summary: msg };
    }

    if (action === 'jump_proof_tower_stage') {
      const targetStage = Math.max(1, Math.min(PROOF_TOWER_MAX_STAGE, Math.floor(Number(payload.stage) || 1)));
      const reqTowerLv = isProofTowerDeepStage(targetStage) ? PROOF_TOWER_DEEP_MIN_LEVEL : 20;
      if (state.proofTowerRun?.active) {
        forfeitProofTowerRun({ silent: true });
      }
      if (state.abyssRiftRun?.active) {
        forfeitAbyssRiftRaid({ silent: true });
      }
      if (state.actorState) {
        state.actorState.sanctuaryShackleTimer = 0;
      }
      if (player.mapId !== 'whisper_isle') {
        actions.enterMap?.('whisper_isle', 13.0, 14.8, true);
      }
      const preStage = Math.max(targetStage - 1, Number(player.proofTower?.highestStage || 0));
      const token = SessionManager.getToken() || StorageService.getSession()?.token || '';
      if (token) {
        if (Number(player.level || 1) < reqTowerLv) {
          const lvRes = await StorageService.executeGmAction('set_level', { level: reqTowerLv });
          if (!lvRes?.ok) return lvRes;
        }
        if (preStage > Number(player.proofTower?.highestStage || 0)) {
          const preRes = await StorageService.executeGmAction('set_proof_tower', {
            highest_stage: preStage,
            reset: false
          });
          if (!preRes?.ok) return preRes;
        }
        await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      } else {
        if (Number(player.level || 1) < reqTowerLv) player.level = reqTowerLv;
        player.proofTower = sanitizeProofTowerProgress({
          ...(player.proofTower || {}),
          highest_stage: preStage
        });
      }
      recalcStats();
      player.hp = state.derivedStats?.maxHp || player.hp;
      player.mp = state.derivedStats?.maxMp || player.mp;
      const enterRes = startProofTowerStage(targetStage);
      if (!enterRes?.ok) return enterRes;
      return {
        ok: true,
        stage: targetStage,
        gmState: getGmState(),
        summary: `🗼 증명의 탑 ${targetStage}단계 테스트 도전을 즉시 시작했습니다.`
      };
    }

    if (action === 'jump_abyss_rift_tier') {
      const targetTier = Math.max(1, Math.min(ABYSS_RIFT_MAX_TIER, Math.floor(Number(payload.tier) || 1)));
      const reqLv = getAbyssRiftTierSpec(targetTier)?.minLevel || 45;
      if (state.proofTowerRun?.active) forfeitProofTowerRun({ silent: true });
      if (state.abyssRiftRun?.active) forfeitAbyssRiftRaid({ silent: true });
      if (state.actorState) state.actorState.sanctuaryShackleTimer = 0;
      if (player.mapId !== 'whisper_isle') {
        actions.enterMap?.('whisper_isle', 13.0, 14.8, true);
      }
      const preTier = Math.max(targetTier - 1, Number(player.abyssRift?.highestTier || 0));
      const token = SessionManager.getToken() || StorageService.getSession()?.token || '';
      if (token) {
        if (Number(player.level || 1) < reqLv) {
          const lvRes = await StorageService.executeGmAction('set_level', { level: reqLv });
          if (!lvRes?.ok) return lvRes;
        }
        if (preTier > Number(player.abyssRift?.highestTier || 0)) {
          const preRes = await StorageService.executeGmAction('unlock_abyss_rift', {
            highest_tier: preTier,
            reset: false
          });
          if (!preRes?.ok) return preRes;
        }
        await reloadAuthoritativeCharacter({ preserveLocalPosition: true });
      } else {
        if (Number(player.level || 1) < reqLv) player.level = reqLv;
        player.abyssRift = sanitizeAbyssRiftProgress({
          ...(player.abyssRift || {}),
          highest_tier: preTier
        });
      }
      recalcStats();
      player.hp = state.derivedStats?.maxHp || player.hp;
      player.mp = state.derivedStats?.maxMp || player.mp;
      const enterRes = startAbyssRiftRaid(targetTier);
      if (!enterRes?.ok) return enterRes;
      return {
        ok: true,
        tier: targetTier,
        gmState: getGmState(),
        summary: `🌋 심연의 균열 ${targetTier}티어 테스트 토벌을 즉시 시작했습니다.`
      };
    }

    if (action === 'unlock_all_mastery' && payload.include_collection) {
      payload.collection_seals = buildAllCollectionSealsList(GameData.ITEMS);
    }

    if (action === 'teleport_map') {
      const targetMapId = String(payload.map_id || 'whisper_isle').trim();
      const mapDef = GameData.MAPS[targetMapId];
      if (!mapDef) {
        return { ok: false, code: 'INVALID_MAP_ID', error: '존재하지 않는 지역입니다.' };
      }
      if (state.proofTowerRun?.active) {
        forfeitProofTowerRun({ silent: true });
      }
      if (state.abyssRiftRun?.active) {
        forfeitAbyssRiftRaid({ silent: true });
      }
      if (state.sanctuarySiegeRun?.active) {
        Promise.resolve(forfeitSanctuarySiege({ silent: true })).catch(() => {});
      }
      if (state.worldBossRun?.active) {
        Promise.resolve(forfeitWorldBossStrike({ silent: true })).catch(() => {});
      }
      payload.x = Number.isFinite(Number(payload.x)) ? Number(payload.x) : Math.round(Number(mapDef.spawnX ?? 13));
      payload.y = Number.isFinite(Number(payload.y)) ? Number(payload.y) : Math.round(Number(mapDef.spawnY ?? 15));
    }

    const token = SessionManager.getToken() || StorageService.getSession()?.token || '';
    if (!token) {
      return {
        ok: false,
        code: 'INVALID_SESSION',
        error: '서버 인증 세션이 없어 운영자 DB 명령을 실행할 수 없습니다.'
      };
    }

    await flushDirtyProgressBeforeAuthorityRpc();
    const rpcRes = await StorageService.executeGmAction(action, payload);
    if (!rpcRes || rpcRes.ok !== true) {
      const errMsg = rpcRes?.error || '운영자 서버 명령 처리에 실패했습니다.';
      actions.log?.(`⚠ [GM 명령 실패] ${errMsg}`, 'warn');
      return {
        ok: false,
        code: rpcRes?.code || 'GM_ACTION_FAILED',
        error: errMsg
      };
    }

    if (action === 'teleport_map') {
      const destMap = GameData.MAPS[payload.map_id] || GameData.MAPS.whisper_isle;
      if (state.actorState) state.actorState.sanctuaryShackleTimer = 0;
      actions.enterMap?.(destMap.id, Number(destMap.spawnX ?? payload.x), Number(destMap.spawnY ?? payload.y));
    }

    await reloadAuthoritativeCharacter({
      preserveLocalPosition: action !== 'teleport_map',
      forceServerAncientRelic: action === 'reset_ancient_relics' || action === 'set_level',
      flushDirtyBeforeReload: false
    });

    if (action === 'set_level' || action === 'set_class') {
      recalcStats();
      player.hp = state.derivedStats?.maxHp || player.hp;
      player.mp = state.derivedStats?.maxMp || player.mp;
    }

    if (action === 'unlock_all_mastery' && player.activeCompanionId) {
      player.companionSummonRemainingSec = Math.max(600, Number(player.companionSummonRemainingSec || 0));
      if (player.buffs) player.buffs.companionRemainSec = player.companionSummonRemainingSec;
      recalcStats();
    }

    const summary = rpcRes.gm_summary || `운영자 명령(${action})이 적용되었습니다.`;
    actions.log?.(`👑 [GM 콘솔] ${summary}`, 'gold');
    state.callbacks?.onInventoryChanged?.();
    state.callbacks?.onHudUpdate?.();
    return {
      ok: true,
      action,
      summary,
      gmState: getGmState()
    };
  }

  return {
    getLiveLegendaryCooldown,
    emitLegendaryCooldownEvent,
    refreshLegendaryCooldown,
    tryClaimLegendaryDrop,
    recalcStats,
    refreshPartySynergy,
    getPartySynergyState,
    updateAutoPotionAndReturn,
    updateAutoBuffs,
    isPlayerInActualCombat,
    resolveAutoPolymorphId,
    tryAutoCastSkills,
    performNormalAttack,
    resolvePlayerHitOnMonster,
    resolveMiniFireballImpact,
    cancelPendingCombatActions,
    usePrimarySkill,
    useSecondarySkill,
    useClassSkill,
    getSkillTreeState,
    setBasicReplaceEnabled,
    setSkillAutoEnabled,
    assignSkillQuickslot,
    clearSkillQuickslot,
    resetSkillQuickslots,
    setUiModalState,
    executeMonsterAttack,
    executeBossPattern,
    applyDamageToPlayer,
    handlePlayerDeath,
    handleMonsterDeath,
    grantExp,
    useQuickslot,
    useConsumableItem,
    performEnchant,
    equipItemFromBag,
    unequipSlot,
    batchSellBagEquips,
    toggleEquipLock,
    identifyEquip,
    reforgeEquipAffix,
    getEquipCollectionState,
    registerEquipCollection,
    runAutoRestockNow,
    getHuntingReportSnapshot,
    resetHuntingReport,
    getMarketBoardState,
    fetchMarketBoard,
    registerMarketListing,
    buyMarketListing,
    cancelMarketListing,
    changeCharacterPin,
    getProofTowerState,
    startProofTowerStage,
    forfeitProofTowerRun,
    tickProofTowerRun,
    claimProofTowerWeeklyReward,
    fetchProofTowerRankings,
    getAbyssRiftState,
    startAbyssRiftRaid,
    forfeitAbyssRiftRaid,
    tickAbyssRiftRaid,
    fetchAbyssRiftRankings,
    getWorldBossState,
    fetchWorldBossStatus,
    startWorldBossStrike,
    forfeitWorldBossStrike,
    finishWorldBossStrike,
    tickWorldBossStrike,
    claimWorldBossSettlement,
    getSanctuarySiegeState,
    fetchSanctuarySiegeStatus,
    startSanctuarySiege,
    forfeitSanctuarySiege,
    finishSanctuarySiege,
    tickSanctuarySiege,
    claimSanctuarySiegeSettlement,
    applyPolymorph,
    getTacticalFormState,
    setPreferredTacticalForm,
    applyTacticalForm,
    getSocialState,
    emitSocialStateEvent,
    transferPersonalWarehouse,
    reloadAuthoritativeCharacter,
    craftItem,
    learnSkillTome,
    atoneAlignment,
    getCompanionState,
    unlockCompanionContract,
    setActiveCompanion,
    summonActiveCompanion,
    updateSanctuaryWarTick,
    flushSanctuaryScoreBatchNow,
    getSanctuaryWarState,
    imprintSanctuary,
    getAlignmentEffectSummary,
    refreshSocialState,
    runSocialAssetMutation,
    distributePartyKillExp,
    flushPartyExpBatchNow,
    flushPendingMobHits,
    resetMobHitBatcher,
    applyRemoteMobHitOnHost,
    applyRemoteMobHitBatchOnHost,
    applyIncomingMobKillPacket,
    applyIncomingPartyExpSyncPacket,
    getOnlinePeers,
    attackPlayerTarget,
    getTalentState,
    allocateTalent,
    resetTalents,
    getGmState,
    executeGmCommand,
    getAncientRelicState,
    imprintAncientRelic,
    awakenEquipmentSlot
  };
}
