/* ==========================================================================
   UIController - 로그인 성문, 클래식 HUD, 전광판, 퀵슬롯, 인벤토리/강화/변신/상점/창고/랭킹
   ========================================================================== */

import { StorageService } from '../net/storage.js';
import { SessionManager } from '../net/session.js';
import { SocialService } from '../net/social.js';
import { SoundEngine } from '../audio/soundEngine.js';
import { GameData } from '../data/gameData.js';
import { SpriteBank } from '../render/spriteBank.js';
import { SpriteAtlas } from './spriteAtlas.js';
import {
  drawUiIconToCanvas,
  getOrBakeUiAtlas,
  mountPixelIconInElement
} from '../gfx/uiAtlas.js';
import { GameEngine } from '../core/gameEngine.js';
import {
  PARTY_SYNERGY_CLASS_IDS,
  PARTY_CLASS_SYNERGY_EFFECTS,
  PARTY_SYNERGY_SHARE_RADIUS_TILES,
  getPartyExpBonusPct,
  formatPartySynergySummary
} from '../core/partySynergy.js';
import { PowerSaveManager } from '../core/powerSave.js';
import {
  resolveAutoAlerts,
  isSkillAutoEnabled,
  SURVIVAL_SKILL_IDS
} from '../core/autoPolicy.js';
import { sanitizeAutoSettings, saveStoredAutoSettings } from '../core/autoSettingsStore.js';
import {
  resolveEnabledAutoSellRarities,
  partitionBagEquipsForBatchSell
} from '../core/equipAutoSell.js';
import {
  isEquipLocked,
  evaluateEquipReforge
} from '../core/equipLockAndReforge.js';
import { POLL_POLICY, createJitteredPoller, resolvePollMode } from '../core/pollPolicy.js';
import { buildAutoPolicyPanelHtml, bindAutoPolicyPanel } from './autoPolicyPanel.js';
import {
  CAMERA_FOV_PRESETS,
  bindUnifiedViewportResize,
  readLiveViewportMetrics
} from '../game/viewportCamera.js';
import {
  LAYOUT_THRESHOLDS,
  MODAL_SPLIT_CLASSES,
  UI_SCALE_PRESETS,
  UI_SCALE_PRESET_ORDER,
  applyLayoutModeToRoot,
  createSplitModalContainer,
  cycleUiScalePreset,
  normalizeUiScalePreset,
  resolveAdaptiveLayoutState,
  resolveEffectiveUiClusterScale
} from './layoutMode.js';
import {
  SHOP_QUICK_DELTAS,
  computeShopPurchaseBounds,
  computeShopPurchaseSummary,
  createShopKeypadState,
  mapShopKeyboardEventToAction,
  reduceShopKeypadState,
  resolveShopModalSplit
} from '../core/shopPurchase.js';
let lastPowerSaveRenderAt = 0; // OLED 절전 오버레이 갱신 스로틀
import { createTalentPanelController, syncTalentHudBadge } from './talentPanel.js';
import { createSkillBookPanelController } from './skillBookPanel.js';
import { createCraftingPanelController, resolveCraftModalSplit } from './craftingPanel.js';
import { createCompanionPanelController, resolveCompanionModalSplit } from './companionPanel.js';
import { buildClassHeritageSummaryModel, createTitleGateAnimator } from './titleGateScene.js';
import {
  EQUIPMENT_SLOT_ORDER,
  getEquipmentSlotLabel
} from '../core/equipmentSlots.js';
import {
  captureModalScrollState,
  restoreModalScrollState,
  resetModalScrollToTop,
  computeInventoryDomSignature,
  tryPatchInventoryCurrencyOnly,
  computeEquipmentDomSignature,
  tryPatchEquipmentLiveStatsOnly,
  createModalPointerGuard
} from './inventoryScrollGuard.js';
import {
  PAPERDOLL_CONNECTOR_LINES,
  buildPaperDollModel,
  getCompatibleBagEquipsForSlot,
  drawPaperDollHeroCanvas
} from './paperDollView.js';
import {
  createTacticalFormPanelController,
  formatTempoDurationMmSs,
  resolveTacticalFormModalSplit
} from './tacticalFormPanel.js';
import { createDropCodexPanelController } from './dropCodexPanel.js';
import { createHuntingReportPanelController } from './huntingReportPanel.js';
import { createConsignmentMarketPanelController } from './consignmentMarketPanel.js';
import { createProofTowerPanelController } from './proofTowerPanel.js';
import { createAbyssRiftPanelController } from './abyssRiftPanel.js';
import { ABYSS_RIFT_MAX_TIER } from '../core/abyssRiftRaid.js';
import { createWorldBossPanelController } from './worldBossPanel.js';
import { createSanctuarySiegePanelController } from './sanctuarySiegePanel.js';
import { createAncientRelicPanelController } from './ancientRelicPanel.js';
import {
  sanitizeAncientRelicState,
  formatCompactOverflowExp,
  resolveTranscendenceRank
} from '../core/ancientRelicAwakening.js';
import { createGmConsolePanelController } from './gmConsolePanel.js';
import { isGmCharacter } from '../core/gmConsole.js';
import { sanitizePinDigits, validatePinChangeInput } from '../core/pinChange.js';
import {
  makeCollectionKey,
  sanitizeEquipCollection
} from '../core/equipCollection.js';
import {
  normalizeEquipAffixId,
  hasExplicitItemAffixTier,
  getEquipAffix,
  formatAffixedEquipName,
  formatEquipAffixBadgeText
} from '../core/equipAffixes.js';
import {
  IDENTIFY_SCROLL_ITEM_ID,
  isEquipIdentified,
  isHeroOrAboveEquipment,
  evaluateEquipIdentify,
  buildIdentifyResultPopupModel
} from '../core/equipIdentify.js';
import {
  buildIdentifyResultPopupHtml,
  createEquipIdentifyRangePanelController
} from './equipIdentifyRangePanel.js';
import {
  shouldShowEnhanceResultPopup,
  buildEnhanceResultPopupModel,
  buildAwakeningResultPopupModel,
  buildProgressionResultPopupHtml
} from './progressionResultPopup.js';
import {
  MOBILE_BACK_ACTIONS,
  resolveMobileBackAction,
  armHistoryBackGuard
} from './backExitGuard.js';
import { buildEnhanceAttemptViewModel } from './enhanceView.js';
import { evaluateCraftRecipe } from '../core/crafting.js';
import {
  SKILL_QUICKSLOT_HOTKEYS,
  resolveSkillModalSplit,
  resolveBasicReplaceHudStatus
} from '../core/skillBook.js';
import {
  MAX_LEVEL,
  MAX_ENHANCE_LEVEL,
  WORLD_MAX_CAPACITY,
  RANKING_MAX_LIMIT,
  clampRankingLimit,
  isMaxLevel,
  clampAlignment,
  getAlignmentTier,
  getAlignmentGrade5,
  getAlignmentLabel,
  getAlignmentEffectSummary,
  evaluateAlignmentAtonement,
  ATONEMENT_NEUTRAL_CAP_SCORE,
  ATONEMENT_POINTS_PER_STEP,
  ATONEMENT_CRONIA_PER_POINT,
  calcShopSurchargedUnitPrice,
  SALVAGE_STAR_IRON_YIELD,
  canSalvageDuplicateLegendary,
  salvageDuplicateLegendary,
  RANDOM_LEAP_COOLDOWN_SEC,
  consolidateLegacyScrollConsumables,
  getUnifiedScrollStock,
  resolvePreferredScrollId,
  MONSTER_TAG_LABELS,
  DEFAULT_DAY_WORLD_CLOCK,
  ARCANE_LEAP_SCROLL_ID,
  resolveNightUndeadAwakening,
  formatWorldClockHudBadge
} from '../core/rules.js';
import {
  COMBAT_LOG_MAX_LINES,
  computeOrbVitalMetrics,
  formatMinimapLocationLabel,
  buildPartyHudMembersModel,
  classifyUnifiedLogEntry,
  shouldShowTopLeftBuffBadge,
  resolveHudAvailablePointsModel,
  resolveHudVisibilityState,
  normalizeCurrencyText
} from '../core/hudModel.js';

export function buildTargetTagBadgesModel({
  tags = [],
  phaseId = 'day',
  inSafeZone = false
} = {}) {
  const badges = [];
  const seen = new Set();
  const safeTags = Array.isArray(tags) ? tags : [];

  for (const rawTag of safeTags) {
    const key = typeof rawTag === 'string' ? rawTag.trim().toLowerCase() : '';
    if (!key || seen.has(key)) continue;
    const korLabel = MONSTER_TAG_LABELS[key];
    if (!korLabel) continue;
    seen.add(key);
    badges.push({
      key,
      label: korLabel,
      text: `[${korLabel}]`,
      className: `target-tag-pill tag-${key}`,
      isAwakening: false
    });
  }

  const awakening = resolveNightUndeadAwakening({
    tags: safeTags,
    phaseId,
    inSafeZone
  });
  if (awakening.active) {
    badges.push({
      key: 'night-awakened',
      label: '야간 각성',
      text: '[야간 각성]',
      className: 'target-tag-pill tag-night-awakened',
      isAwakening: true
    });
  }

  return badges;
}

export function formatRoomFullBannerMessage(
  roomCode = '1234',
  activeCount = WORLD_MAX_CAPACITY,
  maxPlayers = WORLD_MAX_CAPACITY
) {
  const cleanCode = String(roomCode || '1234').trim() || '1234';
  const maxCap = Math.max(1, Math.floor(Number(maxPlayers) || WORLD_MAX_CAPACITY));
  const curActive = Math.max(maxCap, Math.floor(Number(activeCount) || maxCap));
  return `⚠ 접속 코드 [${cleanCode}] 정원 초과 (${curActive}/${maxCap}명) — 90초 비활성 세션 해제 후 [다시 시도]를 눌러주세요.`;
}

export function buildRankingRowsModel(
  rankings = [],
  myNickname = '',
  maxRows = RANKING_MAX_LIMIT
) {
  const limit = clampRankingLimit(maxRows, RANKING_MAX_LIMIT);
  const safeList = Array.isArray(rankings) ? rankings.slice(0, limit) : [];
  return safeList.map((r, i) => {
    const cleanLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(r?.level) || 1)));
    const trans = resolveTranscendenceRank(cleanLv, r?.ancientRelic ?? r?.ancient_relic);
    return {
      rank: i + 1,
      medal: i === 0 ? '👑 1위' : i === 1 ? '🥈 2위' : i === 2 ? '🥉 3위' : `${i + 1}위`,
      isMe: Boolean(myNickname && r?.nickname === myNickname),
      nickname: String(r?.nickname || r?.name || ''),
      className: String(r?.className || ''),
      level: cleanLv,
      levelLabel: trans.fullLabel,
      transcendenceRank: trans.rank,
      transcendenceBadge: trans.badgeText,
      weaponText: String(r?.weaponText || '맨손'),
      bossKills: Number(r?.bossKills || 0),
      powerScore: Number(r?.powerScore || 0)
    };
  });
}

let uiInitialized = false;

export function initUI() {
  if (uiInitialized) return;
  uiInitialized = true;
  let selectedClassId = 'knight';
  let activeModalType = null;
  let enchantPendingScrollId = null; // 두루마리 클릭 후 강화 대상 장비 선택 대기 상태
  let selectedInvUid = null;
  let selectedEquipSlot = 'weapon';
  let equipModeTab = 'paperdoll'; // 'paperdoll' | 'enhance' | 'awakening'
  let lastRenderedModalType = null;
  let lastInventoryDomSig = '';
  let lastEquipmentDomSig = '';
  let lastEnchantFeedback = null;
  let shopTab = 'consumables';
  let shopSelectedItemId = null;
  let shopKeypadState = null;
  let shopBuyInFlight = false;
  let shopFeedback = null; // { tone: 'ok' | 'err' | 'info', text: string }
  let forgeScrollId = 'weapon_scroll';
  let forgeTargetUid = null;
  let forgeUseLeapScroll = false;
let forgeProtectWithCatalyst = false;
  let forgeModeTab = 'enhance'; // 'enhance' | 'awakening' | 'craft'
  const modalPointerGuard = createModalPointerGuard();
  let tomeLearnInFlight = false;
  let companionUnlockInFlight = false;
  let reforgeInFlight = false;
  let identifyInFlight = false;
  let pdEquipmentFeedback = null;
  let lastAvatarSpriteKey = '';
  let legendaryBadgeTimer = null;
  let wasLegendaryOnCooldown = false;
  let deathToastHideTimer = null;
  let lastTalentModalSignature = '';
  let lastSkillBookModalSignature = '';
  let lastCraftModalSignature = '';
  let lastCompanionModalSignature = '';
  let lastTacticalFormModalSignature = '';
  let lastAncientRelicModalSignature = '';
  let lastAbyssRiftModalSignature = '';
  let lastWorldBossModalSignature = '';
  let lastSanctuarySiegeModalSignature = '';
  let lastQuickslotsSignature = '';

  function closeIdentifyResultPopup() {
    const existing = document.getElementById('identifyResultPopupBackdrop');
    if (existing) {
      existing.remove();
    }
  }

  function closeProgressionResultPopup() {
    const existing = document.getElementById('progressionResultPopupBackdrop');
    if (existing) {
      existing.remove();
    }
  }

  function showProgressionResultPopup(popupModel) {
    if (typeof document === 'undefined' || !popupModel) return;
    closeProgressionResultPopup();
    const backdrop = document.createElement('div');
    backdrop.id = 'progressionResultPopupBackdrop';
    backdrop.className = 'progression-result-popup-backdrop';
    backdrop.innerHTML = buildProgressionResultPopupHtml(popupModel);
    backdrop.querySelectorAll('[data-prog-popup-icon]').forEach((el) => {
      const iconKey = el.getAttribute('data-prog-popup-icon');
      if (iconKey) mountPixelIconInElement(el, iconKey, 24);
    });
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop || e.target.closest('[data-prog-popup-close]')) {
        closeProgressionResultPopup();
      }
    });
    document.body.appendChild(backdrop);
  }

  function maybeShowEnhanceResultPopup(res, fallbackTpl = null) {
    if (!shouldShowEnhanceResultPopup(res)) return;
    const tpl =
      fallbackTpl ||
      GameData.EQUIP_TEMPLATES?.[res?.templateId || res?.item?.templateId || res?.item?.itemId] ||
      null;
    showProgressionResultPopup(buildEnhanceResultPopupModel(res, { template: tpl }));
  }

  function showIdentifyResultPopup(rawModel) {
    if (typeof document === 'undefined' || !rawModel) return;
    closeIdentifyResultPopup();
    const backdrop = document.createElement('div');
    backdrop.id = 'identifyResultPopupBackdrop';
    backdrop.className = 'identify-result-popup-backdrop';
    backdrop.innerHTML = buildIdentifyResultPopupHtml(rawModel);

    const handleClose = () => closeIdentifyResultPopup();
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) handleClose();
    });
    const btnClose = backdrop.querySelector('[data-idpop-close]');
    if (btnClose) {
      btnClose.addEventListener('click', handleClose);
    }
    const btnTable = backdrop.querySelector('[data-idpop-open-table]');
    if (btnTable) {
      btnTable.addEventListener('click', () => {
        const uid = btnTable.dataset.idpopOpenTable || rawModel.uid || null;
        handleClose();
        openModal('identifyrange', {
          uid,
          returnModal: activeModalType === 'equipment' ? 'equipment' : 'inventory'
        });
      });
    }
    document.body.appendChild(backdrop);
  }

  const identifyRangePanel = createEquipIdentifyRangePanelController({
    getState: () => GameEngine.getState(),
    getItemsById: () => GameData.ITEMS,
    getEquipTemplates: () => GameData.EQUIP_TEMPLATES,
    onIdentifyEquip: async (uid) => {
      const res = await GameEngine.identifyEquip?.(uid);
      updateHud();
      return res;
    },
    onShowResultPopup: (popupModel) => {
      showIdentifyResultPopup(popupModel);
    },
    onNavigateModal: (nextModal, param) => {
      if (nextModal === 'inventory' && param) {
        selectedInvUid = param;
      }
      if (nextModal === 'shop' && param === 'consumables') {
        shopTab = 'consumables';
        shopSelectedItemId = IDENTIFY_SCROLL_ITEM_ID;
      }
      openModal(nextModal);
    }
  });

  const talentPanel = createTalentPanelController({
    engine: GameEngine,
    onStateChanged: () => {
      lastTalentModalSignature = talentPanel.getLiveSignature();
      updateHud();
    },
    onSwitchModal: (nextModal) => {
      openModal(nextModal);
    }
  });

  const skillBookPanel = createSkillBookPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    getSkillTreeState: () => GameEngine.getSkillTreeState?.(),
    assignQuickslot: (slotIdx, skillId) => GameEngine.assignSkillQuickslot?.(slotIdx, skillId),
    clearQuickslot: (slotIdx) => GameEngine.clearSkillQuickslot?.(slotIdx),
    resetQuickslots: () => GameEngine.resetSkillQuickslots?.(),
    setSkillAutoEnabled: (skillId, enabled) => GameEngine.setSkillAutoEnabled?.(skillId, enabled),
    setBasicReplaceEnabled: (enabled) => GameEngine.setBasicReplaceEnabled?.(enabled),
    useClassSkill: (skillId, opts) => GameEngine.useClassSkill?.(skillId, opts),
    learnSkillTome: (tomeItemId) => GameEngine.learnSkillTome?.(tomeItemId),
    drawIconToCanvas: (cvs, iconKey) => drawUiIconToCanvas(cvs, iconKey),
    onAfterMutate: () => {
      const stNow = GameEngine.getState();
      if (stNow?.player?.classId) {
        buildQuickslotsUI(stNow.player.classId);
        setupSecondarySkillButton(stNow.player.classId);
      }
      lastSkillBookModalSignature = skillBookPanel.getLiveSignature();
      updateHud();
    }
  });

  const craftingPanel = createCraftingPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    craftItem: (recipeId, qty) => GameEngine.craftItem?.(recipeId, qty),
    drawIconToCanvas: (cvs, iconKey) => drawUiIconToCanvas(cvs, iconKey),
    onAfterMutate: () => {
      lastCraftModalSignature = craftingPanel.getLiveSignature();
      updateHud();
    }
  });

  const companionPanel = createCompanionPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    getCompanionState: () => GameEngine.getCompanionState?.(),
    unlockCompanionContract: (contractItemId) =>
      GameEngine.unlockCompanionContract?.(contractItemId),
    setActiveCompanion: (companionId) => GameEngine.setActiveCompanion?.(companionId),
    summonActiveCompanion: (opts) => GameEngine.summonActiveCompanion?.(opts),
    onChangeAutoSummon: (enabled) => {
      const liveSt = GameEngine.getState();
      if (!liveSt?.player) return;
      const merged = sanitizeAutoSettings({
        ...(liveSt.player.autoSettings || {}),
        autoSummonCompanion: Boolean(enabled)
      });
      liveSt.player.autoSettings = {
        ...(liveSt.player.autoSettings || {}),
        ...merged
      };
      saveStoredAutoSettings(liveSt.player.autoSettings);
      GameEngine.saveCurrentCharacter?.(true);
    },
    drawIconToCanvas: (cvs, iconKey) => drawUiIconToCanvas(cvs, iconKey),
    onAfterMutate: () => {
      lastCompanionModalSignature = companionPanel.getLiveSignature();
      updateHud();
    }
  });

  const tacticalFormPanel = createTacticalFormPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    getTacticalFormState: () => GameEngine.getTacticalFormState?.(),
    setPreferredTacticalForm: (prefId) => GameEngine.setPreferredTacticalForm?.(prefId),
    applyTacticalForm: (formId) => GameEngine.applyTacticalForm?.(formId),
    useConsumableItem: (itemId) => GameEngine.useConsumableItem?.(itemId),
    onChangeAutoToggle: (key, enabled) => {
      const liveSt = GameEngine.getState();
      if (!liveSt?.player) return;
      const merged = sanitizeAutoSettings({
        ...(liveSt.player.autoSettings || {}),
        [key]: Boolean(enabled)
      });
      liveSt.player.autoSettings = {
        ...(liveSt.player.autoSettings || {}),
        ...merged
      };
      saveStoredAutoSettings(liveSt.player.autoSettings);
      GameEngine.saveCurrentCharacter?.(true);
    },
    onAfterMutate: () => {
      lastTacticalFormModalSignature = tacticalFormPanel.getLiveSignature();
      updateHud();
    }
  });

  const dropCodexPanel = createDropCodexPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    enterMap: (mapId) => GameEngine.enterMap?.(mapId),
    registerEquipCollection: (itemId, tier, uid) =>
      GameEngine.registerEquipCollection?.(itemId, tier, uid),
    closeModal,
    log: (msg, tone) => GameEngine.log?.(msg, tone),
    playTeleportSound: () => SoundEngine.playTeleport?.()
  });

  const huntingReportPanel = createHuntingReportPanelController({
    getState: () => GameEngine.getState(),
    getReportSnapshot: () => GameEngine.getHuntingReportSnapshot?.(),
    resetReport: () => GameEngine.resetHuntingReport?.(),
    openAutoSettings: () => openModal('autosetting')
  });

  const consignmentMarketPanel = createConsignmentMarketPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    getMarketState: () => GameEngine.getMarketBoardState?.(),
    fetchMarketBoard: (opts) => GameEngine.fetchMarketBoard?.(opts),
    registerListing: (opts) => GameEngine.registerMarketListing?.(opts),
    buyListing: (listingId) => GameEngine.buyMarketListing?.(listingId),
    cancelListing: (listingId) => GameEngine.cancelMarketListing?.(listingId),
    openMailModal: () => openModal('mail')
  });

  const proofTowerPanel = createProofTowerPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    getProofTowerState: () => GameEngine.getProofTowerState?.(),
    startStage: (stageNum) => GameEngine.startProofTowerStage?.(stageNum),
    claimWeeklyReward: () => GameEngine.claimProofTowerWeeklyReward?.(),
    fetchRankings: (limit) => GameEngine.fetchProofTowerRankings?.(limit),
    onCloseModal: () => closeModal(),
    onEnterSafeTown: () => {
      GameEngine.enterMap?.('whisper_isle', 13.0, 14.8);
      SoundEngine.playTeleport?.();
    }
  });

  const gmConsolePanel = createGmConsolePanelController({
    getState: () => GameEngine.getState(),
    getGmState: () => GameEngine.getGmState?.(),
    executeGmCommand: (act, payload) => GameEngine.executeGmCommand?.(act, payload),
    onCloseModal: () => closeModal()
  });

  const ancientRelicPanel = createAncientRelicPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    getAncientRelicState: () => GameEngine.getAncientRelicState?.(),
    imprintRelic: (relicId) => GameEngine.imprintAncientRelic?.(relicId),
    awakenSlot: (slot) => GameEngine.awakenEquipmentSlot?.(slot),
    onOpenDropCodex: (ctxParam) => openModal('codex', ctxParam),
    onSignatureChange: (sig) => {
      lastAncientRelicModalSignature = sig || '';
    },
    onSelectSlot: (slot) => {
      if (slot && EQUIPMENT_SLOT_ORDER.includes(slot)) {
        selectedEquipSlot = slot;
      }
    },
    onProgressionResult: ({ kind, result }) => {
      showProgressionResultPopup(buildAwakeningResultPopupModel(result, { kind }));
      updateHud();
    }
  });

  const abyssRiftPanel = createAbyssRiftPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    getAbyssRiftState: () => GameEngine.getAbyssRiftState?.(),
    startRaid: (tier) => GameEngine.startAbyssRiftRaid?.(tier),
    fetchRankings: (limit) => GameEngine.fetchAbyssRiftRankings?.(limit),
    onCloseModal: () => closeModal(),
    onEnterSafeTown: () => {
      GameEngine.enterMap?.('whisper_isle', 13.0, 14.8);
      SoundEngine.playTeleport?.();
    },
    onOpenPartyModal: () => openModal('party')
  });

  const worldBossPanel = createWorldBossPanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    getWorldBossState: () => GameEngine.getWorldBossState?.(),
    fetchStatus: () => GameEngine.fetchWorldBossStatus?.(),
    startStrike: () => GameEngine.startWorldBossStrike?.(),
    claimSettlement: () => GameEngine.claimWorldBossSettlement?.(),
    onCloseModal: () => closeModal(),
    onEnterSafeTown: () => {
      GameEngine.enterMap?.('whisper_isle', 13.0, 14.8);
      SoundEngine.playTeleport?.();
    }
  });

  const sanctuarySiegePanel = createSanctuarySiegePanelController({
    getState: () => GameEngine.getState(),
    getLayoutState: () => currentLayoutState,
    getSanctuarySiegeState: () => GameEngine.getSanctuarySiegeState?.(),
    fetchStatus: () => GameEngine.fetchSanctuarySiegeStatus?.(),
    startSiege: (opts) => GameEngine.startSanctuarySiege?.(opts),
    claimSettlement: () => GameEngine.claimSanctuarySiegeSettlement?.(),
    onCloseModal: () => closeModal(),
    onEnterSafeTown: () => {
      GameEngine.enterMap?.('whisper_isle', 13.0, 14.8);
      SoundEngine.playTeleport?.();
    }
  });

  // Stage 4: 소셜 패널 4종(파티 / 1:1 거래 / 우편 / 결의단·공용창고) 및 PvP UI 상태
  const SOCIAL_MODAL_TYPES = new Set(['party', 'trade', 'mail', 'guild']);
  let socialFeedback = null; // { tone: 'ok'|'warn'|'err', text: string }
  let socialUiBusy = false;
  let socialModalPollTimer = null;
  let directPeerTargetDraft = '';
  let partyInviteTargetDraft = '';
  let tradeRequestTargetDraft = '';
  let tradeOfferDraft = { tradeId: '', cur: 0, selectedKeys: {}, qtys: {}, lastSeenVersion: -1 };
  let mailSubTab = 'inbox'; // 'inbox' | 'sent' | 'compose'
  let mailCache = { inbox: [], sent: [], loadedAt: 0 };
  let selectedMailId = '';
  let selectedMailDetail = null;
  let mailComposeDraft = { recipientName: '', title: '', body: '', cur: 0, selectedKeys: {}, qtys: {} };
  let guildCreateDraft = { name: '', notice: '' };
  let guildWarehouseCache = { guildId: '', warehouseCur: 0, items: [], myRole: null, error: null };
  let guildDepDraft = { cur: 0, itemKey: '', qty: 1 };
  let guildWdDraft = { cur: 0, whId: '', qty: 1 };

  // DOM 요소 캐시
  const els = {
    saveAlertBanner: document.getElementById('saveAlertBanner'),
    loginOverlay: document.getElementById('loginOverlay'),
    titleBackdropCanvas: document.getElementById('titleBackdropCanvas'),
    gateCrestCanvas: document.getElementById('gateCrestCanvas'),
    btnTitleAudioToggle: document.getElementById('btnTitleAudioToggle'),
    inputSecretCode: document.getElementById('inputSecretCode'),
    inputNickname: document.getElementById('inputNickname'),
    inputPin: document.getElementById('inputPin'),
    btnToggleGatePinChange: document.getElementById('btnToggleGatePinChange'),
    gatePinChangeBox: document.getElementById('gatePinChangeBox'),
    inputGateCurrentPin: document.getElementById('inputGateCurrentPin'),
    inputGateNewPin: document.getElementById('inputGateNewPin'),
    inputGateConfirmPin: document.getElementById('inputGateConfirmPin'),
    chkGateShowPin: document.getElementById('chkGateShowPin'),
    btnSubmitGatePinChange: document.getElementById('btnSubmitGatePinChange'),
    gatePinChangeMsg: document.getElementById('gatePinChangeMsg'),
    registeredCountText: document.getElementById('registeredCountText'),
    roomCapacityBadge: document.getElementById('roomCapacityBadge'),
    classCardsContainer: document.getElementById('classCardsContainer'),
    selectedClassDesc: document.getElementById('selectedClassDesc'),
    roomFullBanner: document.getElementById('roomFullBanner'),
    roomFullBannerText: document.getElementById('roomFullBannerText'),
    btnRetryEnterWorld: document.getElementById('btnRetryEnterWorld'),
    loginErrorMsg: document.getElementById('loginErrorMsg'),
    btnEnterWorld: document.getElementById('btnEnterWorld'),

    hudLayer: document.getElementById('hudLayer'),
    serverMarqueeFrame: document.getElementById('serverMarqueeFrame'),
    serverMarqueeText: document.getElementById('serverMarqueeText'),

    targetHudBar: document.getElementById('targetHudBar'),
    targetNameText: document.getElementById('targetNameText'),
    targetStatusBadge: document.getElementById('targetStatusBadge'),
    targetTagRow: document.getElementById('targetTagRow'),
    targetHpFill: document.getElementById('targetHpFill'),
    targetHpValue: document.getElementById('targetHpValue'),
    bossGaugeBar: document.getElementById('bossGaugeBar'),
    bossGaugeText: document.getElementById('bossGaugeText'),
    proofTowerHudBar: document.getElementById('proofTowerHudBar'),
    proofTowerHudText: document.getElementById('proofTowerHudText'),
    proofTowerTimerText: document.getElementById('proofTowerTimerText'),
    btnForfeitProofTower: document.getElementById('btnForfeitProofTower'),
    abyssRiftHudBar: document.getElementById('abyssRiftHudBar'),
    abyssRiftHudText: document.getElementById('abyssRiftHudText'),
    abyssRiftTimerText: document.getElementById('abyssRiftTimerText'),
    btnForfeitAbyssRift: document.getElementById('btnForfeitAbyssRift'),
    worldBossHudBar: document.getElementById('worldBossHudBar'),
    worldBossHudText: document.getElementById('worldBossHudText'),
    worldBossTimerText: document.getElementById('worldBossTimerText'),
    btnForfeitWorldBoss: document.getElementById('btnForfeitWorldBoss'),
    sanctuarySiegeHudBar: document.getElementById('sanctuarySiegeHudBar'),
    sanctuarySiegeHudText: document.getElementById('sanctuarySiegeHudText'),
    sanctuarySiegeTimerText: document.getElementById('sanctuarySiegeTimerText'),
    btnForfeitSanctuarySiege: document.getElementById('btnForfeitSanctuarySiege'),

    profileAvatarCanvas: document.getElementById('profileAvatarCanvas'),
    hudLevelBadge: document.getElementById('hudLevelBadge'),
    hudNickname: document.getElementById('hudNickname'),
    hudClassName: document.getElementById('hudClassName'),
    hudAlignment: document.getElementById('hudAlignment'),
    hudAcStat: document.getElementById('hudAcStat'),
    topHpFill: document.getElementById('topHpFill'),
    topHpText: document.getElementById('topHpText'),
    topMpFill: document.getElementById('topMpFill'),
    topMpText: document.getElementById('topMpText'),
    hudGoldText: document.getElementById('hudGoldText'),
    hudAvailablePointsRow: document.getElementById('hudAvailablePointsRow'),
    btnHudAvailPoints: document.getElementById('btnHudAvailPoints'),
    hudAvailPointsIcon: document.getElementById('hudAvailPointsIcon'),
    hudAvailPointsLabel: document.getElementById('hudAvailPointsLabel'),
    hudAvailPointsValue: document.getElementById('hudAvailPointsValue'),
    hudAvailPointsUnit: document.getElementById('hudAvailPointsUnit'),
    btnHudTalentSubBadge: document.getElementById('btnHudTalentSubBadge'),
    btnHudVisibilityToggle: document.getElementById('btnHudVisibilityToggle'),
    btnHudRestoreFloating: document.getElementById('btnHudRestoreFloating'),
    btnPopoverHudHideToggle: document.getElementById('btnPopoverHudHideToggle'),
    popoverHudHideLabel: document.getElementById('popoverHudHideLabel'),
    topLeftBuffWindow: document.getElementById('topLeftBuffWindow'),
    topLeftBuffList: document.getElementById('topLeftBuffList'),
    hudPolyBadge: document.getElementById('hudPolyBadge'),
    hudHasteBadge: document.getElementById('hudHasteBadge'),
    hudCounterBadge: document.getElementById('hudCounterBadge'),
    hudIronwallBadge: document.getElementById('hudIronwallBadge'),
    hudEvasionBadge: document.getElementById('hudEvasionBadge'),
    hudAbyssFangBadge: document.getElementById('hudAbyssFangBadge'),
    hudGaleBadge: document.getElementById('hudGaleBadge'),
    hudShieldBadge: document.getElementById('hudShieldBadge'),
    hudPartySynergyBadge: document.getElementById('hudPartySynergyBadge'),
    hudShackleBadge: document.getElementById('hudShackleBadge'),
    hudCompanionBadge: document.getElementById('hudCompanionBadge'),
    hudAtonementBtn: document.getElementById('hudAtonementBtn'),
    hudBasicReplaceBadge: document.getElementById('hudBasicReplaceBadge'),
    hudSanctuaryHolderBadge: document.getElementById('hudSanctuaryHolderBadge'),
    hudGmConsoleBtn: document.getElementById('hudGmConsoleBtn'),
    btnPopoverGmConsole: document.getElementById('btnPopoverGmConsole'),
    hudPartyFrames: document.getElementById('hudPartyFrames'),
    hudLegendaryBadge: document.getElementById('hudLegendaryBadge'),
    deathPenaltyToast: document.getElementById('deathPenaltyToast'),

    minimapPanel: document.getElementById('minimapPanel'),
    minimapZoneName: document.getElementById('minimapZoneName'),
    minimapCoordText: document.getElementById('minimapCoordText'),
    hudWorldClockBadge: document.getElementById('hudWorldClockBadge'),
    btnMinimapToggle: document.getElementById('btnMinimapToggle'),
    hudOnlineBadge: document.getElementById('hudOnlineBadge'),
    btnHudTalent: document.getElementById('btnHudTalent'),
    hudBadgeTalent: document.getElementById('hudBadgeTalent'),
    btnHudSkills: document.getElementById('btnHudSkills'),
    btnHudCompanion: document.getElementById('btnHudCompanion'),
    btnHudSettingsToggle: document.getElementById('btnHudSettingsToggle'),
    hudSettingsPopover: document.getElementById('hud-settings-popover'),
    btnUiScaleToggle: document.getElementById('btnUiScaleToggle'),
    uiScaleToggleLabel: document.getElementById('uiScaleToggleLabel'),
    btnFovToggle: document.getElementById('btnFovToggle'),
    fovToggleLabel: document.getElementById('fovToggleLabel'),
    btnSoundToggle: document.getElementById('btnSoundToggle'),
    soundToggleIcon: document.getElementById('soundToggleIcon'),
    soundToggleLabel: document.getElementById('soundToggleLabel'),
    btnForceAppRefresh: document.getElementById('btnForceAppRefresh'),
    btnManualSave: document.getElementById('btnManualSave'),
    hudSocialBar: document.getElementById('hudSocialBar'),
    btnSocialBarToggle: document.getElementById('btnSocialBarToggle'),
    hudBadgeSocialTotal: document.getElementById('hudBadgeSocialTotal'),

    systemLogBox: document.getElementById('systemLogBox'),
    systemLogList: document.getElementById('systemLogList'),
    btnToggleLog: document.getElementById('btnToggleLog'),

    btnSubSkill: document.getElementById('btnSubSkill'),
    subSkillLabel: document.getElementById('subSkillLabel'),
    subSkillCdOverlay: document.getElementById('subSkillCdOverlay'),
    btnPowerSaveMode: document.getElementById('btnPowerSaveMode'),
    btnPwaInstall: document.getElementById('btnPwaInstall'),
    btnPickupAction: document.getElementById('btnPickupAction'),
    btnAutoToggle: document.getElementById('btnAutoToggle'),
    autoStateLabel: document.getElementById('autoStateLabel'),
    btnAutoGreenToggle: document.getElementById('btnAutoGreenToggle'),
    autoGreenStateLabel: document.getElementById('autoGreenStateLabel'),
    btnAutoPolyToggle: document.getElementById('btnAutoPolyToggle'),
    autoPolyStateLabel: document.getElementById('autoPolyStateLabel'),

    powerSaveOverlay: document.getElementById('powerSaveOverlay'),
    powerSaveShiftBox: document.getElementById('powerSaveShiftBox'),
    psWakeLockBadge: document.getElementById('psWakeLockBadge'),
    psCurrentClock: document.getElementById('psCurrentClock'),
    psElapsedTime: document.getElementById('psElapsedTime'),
    psCharMeta: document.getElementById('psCharMeta'),
    psAutoStatus: document.getElementById('psAutoStatus'),
    psAlert: document.getElementById('psAlert'),
    psHpFill: document.getElementById('psHpFill'),
    psHpText: document.getElementById('psHpText'),
    psMpFill: document.getElementById('psMpFill'),
    psMpText: document.getElementById('psMpText'),
    psExpGained: document.getElementById('psExpGained'),
    psGoldGained: document.getElementById('psGoldGained'),
    psItemsGained: document.getElementById('psItemsGained'),
    psTopItems: document.getElementById('psTopItems'),
    psUnlockSlider: document.getElementById('psUnlockSlider'),
    btnPowerSaveHoldUnlock: document.getElementById('btnPowerSaveHoldUnlock'),
    psHoldProgressFill: document.getElementById('psHoldProgressFill'),
    psTapHint: document.getElementById('psTapHint'),

    orbHpVessel: document.getElementById('orbHpVessel'),
    orbMpVessel: document.getElementById('orbMpVessel'),
    orbHeroIdentity: document.getElementById('orbHeroIdentity'),
    orbBuffStage1Badge: document.getElementById('orbBuffStage1Badge'),
    orbBuffStage1Icon: document.getElementById('orbBuffStage1Icon'),
    orbBuffStage1Text: document.getElementById('orbBuffStage1Text'),
    orbBuffStage2Badge: document.getElementById('orbBuffStage2Badge'),
    orbBuffStage2Icon: document.getElementById('orbBuffStage2Icon'),
    orbBuffStage2Text: document.getElementById('orbBuffStage2Text'),
    hudTacticalFormBadge: document.getElementById('hudTacticalFormBadge'),
    orbHpFill: document.getElementById('orbHpFill'),
    orbMpFill: document.getElementById('orbMpFill'),
    hudHpBarFill: document.getElementById('hudHpBarFill'),
    hudHpBarText: document.getElementById('hudHpBarText'),
    hudMpBarFill: document.getElementById('hudMpBarFill'),
    hudMpBarText: document.getElementById('hudMpBarText'),
    quickslotsBar: document.getElementById('quickslotsBar'),
    hudExpFill: document.getElementById('hudExpFill'),
    hudExpText: document.getElementById('hudExpText'),

    modalBackdrop: document.getElementById('modalBackdrop'),
    classicModalBox: document.getElementById('classicModalBox'),
    modalTitleText: document.getElementById('modalTitleText'),
    modalTabsSlot: document.getElementById('modalTabsSlot'),
    modalBodyContent: document.getElementById('modalBodyContent'),
    btnCloseModal: document.getElementById('btnCloseModal'),

    enchantCursorBanner: document.getElementById('enchantCursorBanner'),
    enchantCursorText: document.getElementById('enchantCursorText'),
    btnCancelEnchantMode: document.getElementById('btnCancelEnchantMode'),

    exitConfirmBackdrop: document.getElementById('exitConfirmBackdrop'),
    exitConfirmDesc: document.getElementById('exitConfirmDesc'),
    btnExitConfirmCancel: document.getElementById('btnExitConfirmCancel'),
    btnExitConfirmAccept: document.getElementById('btnExitConfirmAccept')
  };

  // ==========================================================================
  // 1. 로그인 성문 및 직업 선택 카드 초기화
  // ==========================================================================
  const classCardCanvases = new Map();
  let heroPreviewAttackTicks = 0;
  let heroPreviewIdleStep = 0;
  let titleGateAnimator = null;

  function drawAtlasPortraitOrFallback(
    canvasEl,
    atlasSheetId,
    fallbackKey,
    animState = 'idle',
    frameIdx = 0
  ) {
    const pCtx = canvasEl?.getContext?.('2d');
    if (pCtx && SpriteAtlas.hasSpriteSheet(atlasSheetId)) {
      pCtx.clearRect(0, 0, canvasEl.width, canvasEl.height);
      pCtx.imageSmoothingEnabled = false;
      // 석실 받침대 접지 그림자
      pCtx.fillStyle = 'rgba(9, 11, 8, 0.55)';
      pCtx.fillRect(Math.round(canvasEl.width * 0.5) - 16, canvasEl.height - 6, 32, 3);
      const ok = SpriteAtlas.drawSpriteFrame(
        pCtx,
        atlasSheetId,
        animState,
        frameIdx,
        Math.round(canvasEl.width * 0.5),
        canvasEl.height - 4,
        { scale: 1 }
      );
      if (ok) return;
    }
    SpriteBank.drawActorPortrait(canvasEl, fallbackKey);
  }

  function syncTitleAudioButtonLabel() {
    if (!els.btnTitleAudioToggle) return;
    const muted = SoundEngine.isMuted();
    els.btnTitleAudioToggle.classList.toggle('muted', muted);
    els.btnTitleAudioToggle.textContent = muted ? '♪ 성문 선율 OFF' : '♪ 성문 선율 ON';
  }

  function ensureTitleAmbienceStarted() {
    SoundEngine.unlock();
    if (!SoundEngine.isMuted() && !els.loginOverlay?.classList.contains('hidden')) {
      if (!SoundEngine.getCurrentBgmTheme()) {
        SoundEngine.playBgm('title');
      }
    }
    syncTitleAudioButtonLabel();
  }

  function tickHeroShowcaseAnimation() {
    const activeCanvas = classCardCanvases.get(selectedClassId);
    if (!activeCanvas) return;
    if (heroPreviewAttackTicks > 0) {
      const total = 3;
      const frame = Math.min(total - 1, total - heroPreviewAttackTicks);
      heroPreviewAttackTicks -= 1;
      drawAtlasPortraitOrFallback(activeCanvas, selectedClassId, selectedClassId, 'attack', frame);
      return;
    }
    heroPreviewIdleStep = (heroPreviewIdleStep + 1) % 6;
    const idleFrame = heroPreviewIdleStep >= 3 ? 1 : 0;
    drawAtlasPortraitOrFallback(activeCanvas, selectedClassId, selectedClassId, 'idle', idleFrame);
  }

  function initLoginScreen() {
    SpriteBank.init();
    SpriteAtlas.prebakeAll();
    renderClassSelectionCards();
    refreshRoomCountBadge();
    syncTitleAudioButtonLabel();

    titleGateAnimator = createTitleGateAnimator({
      overlayEl: els.loginOverlay,
      backdropCanvas: els.titleBackdropCanvas,
      crestCanvas: els.gateCrestCanvas,
      onFrameTick: () => tickHeroShowcaseAnimation()
    });
    titleGateAnimator.start();

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          titleGateAnimator?.stop();
        } else if (!els.loginOverlay?.classList.contains('hidden')) {
          titleGateAnimator?.start();
        }
      });
    }

    if (els.loginOverlay) {
      els.loginOverlay.addEventListener(
        'pointerdown',
        () => {
          ensureTitleAmbienceStarted();
        },
        { once: true }
      );
    }

    if (els.btnTitleAudioToggle) {
      els.btnTitleAudioToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        const nowMuted = SoundEngine.toggleMute();
        SoundEngine.playGateStoneClick?.();
        if (!nowMuted && !els.loginOverlay?.classList.contains('hidden')) {
          SoundEngine.playBgm('title');
        }
        syncTitleAudioButtonLabel();
      });
    }

    els.inputSecretCode.addEventListener('input', () => {
      hideRoomFullBanner();
      refreshRoomCountBadge();
      checkExistingCharacterHint();
    });

    els.inputNickname.addEventListener('input', checkExistingCharacterHint);

    els.inputPin.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleEnterWorld();
    });

    els.btnEnterWorld.addEventListener('click', handleEnterWorld);
    if (els.btnRetryEnterWorld) {
      els.btnRetryEnterWorld.addEventListener('click', retryEnterAfterRoomFull);
    }

    if (els.btnToggleGatePinChange && els.gatePinChangeBox) {
      els.btnToggleGatePinChange.addEventListener('click', () => {
        const willOpen = els.gatePinChangeBox.classList.contains('hidden');
        els.gatePinChangeBox.classList.toggle('hidden', !willOpen);
        els.btnToggleGatePinChange.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        SoundEngine.playGateStoneClick?.();
        if (willOpen) {
          if (els.inputPin?.value && els.inputGateCurrentPin && !els.inputGateCurrentPin.value) {
            els.inputGateCurrentPin.value = sanitizePinDigits(els.inputPin.value);
          }
          if (els.gatePinChangeMsg) {
            els.gatePinChangeMsg.textContent = '';
            els.gatePinChangeMsg.className = 'gate-pin-change-msg';
          }
          els.inputGateCurrentPin?.focus();
        }
      });
    }

    [els.inputGateCurrentPin, els.inputGateNewPin, els.inputGateConfirmPin].forEach((inp) => {
      if (!inp) return;
      inp.addEventListener('input', () => {
        const cleaned = sanitizePinDigits(inp.value);
        if (inp.value !== cleaned) inp.value = cleaned;
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleGatePinChange();
        }
      });
    });

    if (els.chkGateShowPin) {
      els.chkGateShowPin.addEventListener('change', () => {
        const nextType = els.chkGateShowPin.checked ? 'text' : 'password';
        [els.inputGateCurrentPin, els.inputGateNewPin, els.inputGateConfirmPin].forEach((inp) => {
          if (inp) inp.type = nextType;
        });
      });
    }

    if (els.btnSubmitGatePinChange) {
      els.btnSubmitGatePinChange.addEventListener('click', handleGatePinChange);
    }
  }

  let gatePinChangeBusy = false;
  async function handleGatePinChange() {
    if (gatePinChangeBusy) return;
    const roomCode = els.inputSecretCode?.value || '';
    const nickname = els.inputNickname?.value || '';
    const currentPin = sanitizePinDigits(els.inputGateCurrentPin?.value || '');
    const newPin = sanitizePinDigits(els.inputGateNewPin?.value || '');
    const confirmPin = sanitizePinDigits(els.inputGateConfirmPin?.value || '');

    const setGatePinMsg = (text, tone = 'err') => {
      if (!els.gatePinChangeMsg) return;
      els.gatePinChangeMsg.textContent = text;
      els.gatePinChangeMsg.className = `gate-pin-change-msg ${tone}`;
    };

    const pre = validatePinChangeInput({
      currentPin,
      newPin,
      confirmPin,
      requireIdentity: true,
      roomCode,
      nickname
    });
    if (!pre.ok) {
      setGatePinMsg(pre.error, 'err');
      return;
    }

    gatePinChangeBusy = true;
    if (els.btnSubmitGatePinChange) els.btnSubmitGatePinChange.disabled = true;
    setGatePinMsg('⏳ 서버에서 비밀 인장(PIN)을 변경하는 중입니다...', 'info');
    try {
      const res = await StorageService.changeCharacterPin({
        currentPin: pre.currentPin,
        newPin: pre.newPin,
        confirmPin: pre.newPin,
        roomCode: pre.roomCode,
        nickname: pre.nickname,
        useSession: false
      });
      if (!res || res.ok !== true) {
        setGatePinMsg(res?.error || '비밀번호(PIN) 변경에 실패했습니다.', 'err');
        return;
      }

      SoundEngine.playGateStoneClick?.();
      if (els.inputPin) els.inputPin.value = pre.newPin;
      if (els.inputGateCurrentPin) els.inputGateCurrentPin.value = '';
      if (els.inputGateNewPin) els.inputGateNewPin.value = '';
      if (els.inputGateConfirmPin) els.inputGateConfirmPin.value = '';
      if (els.loginErrorMsg) els.loginErrorMsg.textContent = '';
      setGatePinMsg(
        `✓ [${pre.nickname}] 캐릭터의 비밀번호(PIN)가 변경되었습니다. 새 PIN이 자동 입력되었으니 바로 입장하실 수 있습니다.`,
        'ok'
      );
    } finally {
      gatePinChangeBusy = false;
      if (els.btnSubmitGatePinChange) els.btnSubmitGatePinChange.disabled = false;
    }
  }

  let lastRoomFullMode = 'enter'; // 'enter' | 'restore'

  function showRoomFullBanner({
    roomCode = '1234',
    activeCount = WORLD_MAX_CAPACITY,
    maxPlayers = WORLD_MAX_CAPACITY,
    mode = 'enter'
  } = {}) {
    lastRoomFullMode = mode;
    const text = formatRoomFullBannerMessage(roomCode, activeCount, maxPlayers);
    if (els.roomFullBannerText) {
      els.roomFullBannerText.textContent = text;
    }
    if (els.roomFullBanner) {
      els.roomFullBanner.classList.remove('hidden');
    }
  }

  function hideRoomFullBanner() {
    if (els.roomFullBanner) {
      els.roomFullBanner.classList.add('hidden');
    }
  }

  async function retryEnterAfterRoomFull() {
    await refreshRoomCountBadge();
    if (
      lastRoomFullMode === 'restore' &&
      SessionManager.getToken() &&
      !els.inputPin?.value?.trim()
    ) {
      await tryAutoRestoreSession();
      return;
    }
    await handleEnterWorld();
  }

  async function refreshRoomCountBadge() {
    const code = els.inputSecretCode.value.trim() || '1234';
    const localActive = StorageService.getActiveCount
      ? StorageService.getActiveCount(code)
      : StorageService.getRegisteredCount(code);
    const renderLamp = (active, max) => {
      const full = Number(active) >= Number(max);
      const col = full ? '#f2992e' : '#22c55e';
      return `<span class="server-lamp-dot" style="background:${col};box-shadow:0 0 6px ${col}" aria-hidden="true"></span>`;
    };
    els.roomCapacityBadge.innerHTML = `${renderLamp(localActive, WORLD_MAX_CAPACITY)}접속 코드 [${escapeHtml(code)}] 동시접속: <span id="registeredCountText">${localActive}</span> / ${WORLD_MAX_CAPACITY}명`;
    const capInfo = StorageService.getRoomCapacityAsync
      ? await StorageService.getRoomCapacityAsync(code)
      : {
          activeCount: await StorageService.getRegisteredCountAsync(code),
          registeredCount: StorageService.getRegisteredCount(code),
          maxPlayers: WORLD_MAX_CAPACITY
        };
    if ((els.inputSecretCode.value.trim() || '1234') === code) {
      const maxP = Number(capInfo.maxPlayers || WORLD_MAX_CAPACITY);
      const actCount = Number(capInfo.activeCount || 0);
      const regSuffix =
        Number(capInfo.registeredCount || 0) > 0
          ? ` · 등록 ${Number(capInfo.registeredCount)}명`
          : '';
      els.roomCapacityBadge.innerHTML = `${renderLamp(actCount, maxP)}접속 코드 [${escapeHtml(code)}] 동시접속: <span id="registeredCountText">${actCount}</span> / ${maxP}명${regSuffix}`;
    }
  }

  let peekSeq = 0;
  async function checkExistingCharacterHint() {
    const seq = ++peekSeq;
    const code = els.inputSecretCode.value.trim() || '1234';
    const name = els.inputNickname.value.trim();
    if (!name) {
      els.loginErrorMsg.textContent = '';
      return;
    }
    const peek = await StorageService.peekCharacterAsync(code, name);
    if (seq !== peekSeq) return;
    if (peek) {
      const clsName = GameData.CLASSES[peek.classId]?.name || '영웅';
      els.loginErrorMsg.style.color = '#fde047';
      els.loginErrorMsg.textContent = `✓ 기존 캐릭터 확인됨: [Lv.${peek.level} ${clsName}] — 4자리 PIN 입력 시 이어합니다.`;
    } else {
      els.loginErrorMsg.style.color = '#ff6b6b';
      els.loginErrorMsg.textContent = '';
    }
  }

  function renderClassSelectionCards() {
    els.classCardsContainer.innerHTML = '';
    classCardCanvases.clear();
    Object.values(GameData.CLASSES).forEach((cls) => {
      const isSelected = cls.id === selectedClassId;
      const card = document.createElement('div');
      card.className = `class-card ${isSelected ? 'selected' : ''}`;
      card.setAttribute('data-class-id', cls.id);

      const cvs = document.createElement('canvas');
      cvs.width = 72;
      cvs.height = 52;
      classCardCanvases.set(cls.id, cvs);
      drawAtlasPortraitOrFallback(cvs, cls.id, cls.id, 'idle', 0);

      const title = document.createElement('div');
      title.className = 'cc-name';
      title.textContent = cls.name;

      const role = document.createElement('div');
      role.className = 'cc-role';
      role.textContent = cls.subTitle;

      card.appendChild(cvs);
      card.appendChild(title);
      card.appendChild(role);

      card.addEventListener('click', () => {
        ensureTitleAmbienceStarted();
        SoundEngine.playGateStoneClick?.();
        selectedClassId = cls.id;
        heroPreviewAttackTicks = 3;
        renderClassSelectionCards();
        tickHeroShowcaseAnimation();
      });

      els.classCardsContainer.appendChild(card);
    });

    const cur = GameData.CLASSES[selectedClassId];
    const spec = buildClassHeritageSummaryModel(cur);
    els.selectedClassDesc.innerHTML =
      `<div class="heritage-stat-strip">` +
      `<span class="heritage-epithet-badge">${escapeHtml(spec.weaponEpithet)}</span>` +
      `<span class="heritage-stat-chip">체력 <b>${spec.baseHp}</b></span>` +
      `<span class="heritage-stat-chip">마력 <b>${spec.baseMp}</b></span>` +
      `<span class="heritage-stat-chip">공격 <b>${spec.baseAtk}</b></span>` +
      `<span class="heritage-stat-chip">방어 <b>${spec.baseDef}</b></span>` +
      `</div>` +
      `<div><strong>[${escapeHtml(spec.name)} (${escapeHtml(spec.subTitle)})]</strong> ${spec.descHtml}</div>`;
  }

  function formatHms(totalSeconds) {
    const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hh = String(Math.floor(sec / 3600)).padStart(2, '0');
    const mm = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function injectStage3HudStyles() {
    if (typeof document === 'undefined' || document.getElementById('valtraStage3HudStyles')) {
      return;
    }
    const styleEl = document.createElement('style');
    styleEl.id = 'valtraStage3HudStyles';
    styleEl.textContent = [
      '.legendary-cd-badge{margin-top:2px;padding:1px 5px;border-radius:3px;font-size:clamp(8.5px,2.1vw,10px);font-weight:800;letter-spacing:.1px;display:flex;align-items:center;justify-content:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.25}',
      '.legendary-cd-badge.ready{background:rgba(24,48,30,.88);border:1px solid rgba(74,222,128,.55);color:#86efac}',
      '.legendary-cd-badge.cooldown{background:rgba(54,28,16,.9);border:1px solid rgba(251,191,36,.55);color:#fde047}',
      '.death-penalty-toast{margin-top:4px;padding:4px 10px;border-radius:4px;background:rgba(34,14,14,.92);border:1px solid #ef4444;color:#fecaca;font-size:clamp(10px,2.6vw,11.5px);font-weight:800;text-align:center;box-shadow:0 4px 12px rgba(0,0,0,.65);pointer-events:none}',
      '.death-penalty-toast.protected{background:rgba(16,38,28,.92);border-color:#4ade80;color:#bbf7d0}',
      '.forge-fee-line{margin:6px 0 4px;font-size:12px;font-weight:700;color:#fde68a}.forge-fee-line.insufficient{color:#f87171}',
      '.forge-disable-reason{margin-bottom:6px;font-size:11.5px;font-weight:700;color:#fca5a5}',
      '.alignment-tag{padding:1px 5px;border-radius:3px;font-size:clamp(9px,2.3vw,10px);font-weight:800;letter-spacing:.15px;white-space:nowrap}',
      '.alignment-tag.lawful{background:rgba(30,58,138,.45);border:1px solid rgba(96,165,250,.65);color:#93c5fd}',
      '.alignment-tag.neutral{background:rgba(41,37,36,.65);border:1px solid rgba(168,162,158,.45);color:#e7e5e4}',
      '.alignment-tag.chaotic{background:rgba(127,29,29,.55);border:1px solid rgba(248,113,113,.72);color:#fca5a5}',
      '.menu-icon-btn{position:relative}',
      '.social-notif-dot{position:absolute;top:-4px;right:-4px;min-width:14px;height:14px;padding:0 3px;border-radius:999px;background:#dc2626;border:1px solid #fef08a;color:#fff;font-size:8.5px;font-weight:900;line-height:12px;text-align:center;box-shadow:0 2px 5px rgba(0,0,0,.8)}',
      '.social-bar-toggle .social-notif-dot{position:static;min-width:14px;height:14px;line-height:12px;margin-left:1px}',
      '.social-hub-tabs{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid #3f3322}',
      '.social-tab-btn{flex:1 1 auto;padding:5px 7px;background:#17130e;border:1px solid #59472e;border-radius:4px;color:#d6c5a5;font-size:clamp(10.5px,2.7vw,12px);font-weight:800;cursor:pointer;white-space:nowrap}',
      '.social-tab-btn.active{background:linear-gradient(180deg,#6e4f20,#3e2b10);border-color:#ffd86b;color:#fff7dc}',
      '.social-banner{margin-bottom:8px;padding:6px 9px;border-radius:4px;font-size:clamp(10.5px,2.7vw,12px);font-weight:700}',
      '.social-banner.ok{background:rgba(20,52,34,.85);border:1px solid #4ade80;color:#bbf7d0}',
      '.social-banner.warn{background:rgba(66,42,14,.88);border:1px solid #fbbf24;color:#fde68a}',
      '.social-banner.err{background:rgba(64,18,18,.9);border:1px solid #f87171;color:#fecaca}',
      '.social-box{margin-bottom:8px;padding:8px;background:rgba(16,13,10,.9);border:1px solid #473926;border-radius:4px}',
      '.social-box-title{font-size:clamp(11px,2.8vw,12.5px);font-weight:800;color:#ffd86b;margin-bottom:6px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px}',
      '.social-two-col{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:8px;margin-bottom:8px}',
      '.social-input,.social-select,.social-textarea{background:#0d0b08;border:1px solid #5a4830;border-radius:3px;color:#f5ebd6;padding:5px 7px;font-size:clamp(11px,2.8vw,12px);max-width:100%}',
      '.social-textarea{width:100%;min-height:52px;resize:vertical}',
      '.social-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;padding:5px 7px;border-bottom:1px solid rgba(90,72,48,.35);font-size:clamp(10.5px,2.7vw,12px)}',
      '.social-row:last-child{border-bottom:none}',
      '.social-pill{display:inline-block;padding:1px 5px;border-radius:3px;font-size:10px;font-weight:800;border:1px solid #6b5537;background:#1f1912;color:#f3dfb8;white-space:nowrap}',
      '.social-pill.ok{border-color:#4ade80;color:#86efac;background:rgba(20,56,34,.7)}',
      '.social-pill.warn{border-color:#fbbf24;color:#fde047;background:rgba(62,40,12,.7)}',
      '.social-pill.danger{border-color:#f87171;color:#fca5a5;background:rgba(68,18,18,.7)}',
      '.social-muted{font-size:11px;color:#9c8f7a}.social-sub{font-size:10.5px;color:#b8a78c}',
      '.social-scroll{max-height:132px;overflow-y:auto;border:1px solid #3c3020;border-radius:3px;margin-bottom:7px}',
      '.social-card{padding:7px;background:#14100c;border:1px solid #57462e;border-radius:4px}.social-card.ok{border-color:#4ade80}',
      '.social-flex{display:flex;flex-wrap:wrap;gap:5px;align-items:center}',
      '.btn-classic.danger{border-color:#ef4444;color:#fecaca;background:linear-gradient(180deg,#5c1c1c,#341010)}',
      '.btn-classic:disabled{opacity:.46;cursor:not-allowed}'
    ].join('');
    document.head.appendChild(styleEl);
  }

  function renderLegendaryCooldownBadge(cdInput = null) {
    if (!els.hudLegendaryBadge) return;
    const cd = cdInput || GameEngine.getLegendaryCooldownState?.() || null;
    const remSec = Math.max(0, Math.floor(Number(cd?.remaining_seconds ?? cd?.remainingSeconds ?? 0)));
    const canClaim = cd ? Boolean(cd.can_claim ?? cd.canClaim) || remSec <= 0 : true;

    if (!canClaim && remSec > 0) {
      wasLegendaryOnCooldown = true;
      els.hudLegendaryBadge.className = 'legendary-cd-badge cooldown';
      els.hudLegendaryBadge.textContent = `전설 쿨다운: ${formatHms(remSec)}`;
    } else {
      if (wasLegendaryOnCooldown) {
        wasLegendaryOnCooldown = false;
        GameEngine.refreshLegendaryCooldown?.().catch(() => {});
      }
      els.hudLegendaryBadge.className = 'legendary-cd-badge ready';
      els.hudLegendaryBadge.textContent = '전설 드롭: 획득 가능';
    }
  }

  function showDeathPenaltyToast(detail) {
    if (!els.deathPenaltyToast || !detail) return;
    els.deathPenaltyToast.classList.toggle('protected', Boolean(detail.newbieProtected));
    if (detail.newbieProtected) {
      els.deathPenaltyToast.textContent = '🛡 초보자 보호(Lv.1~10) 적용 — 사망 경험치 손실 없음';
    } else if (Number(detail.lostExp) > 0) {
      els.deathPenaltyToast.textContent = `💀 사망 페널티 — 경험치 -${Number(detail.lostExp).toLocaleString()} EXP 차감 (레벨 유지)`;
    } else {
      els.deathPenaltyToast.textContent = '💀 사망 후송 — 현재 레벨 시작 경험치 0 하한 보호 적용';
    }
    els.deathPenaltyToast.classList.remove('hidden');
    if (deathToastHideTimer) clearTimeout(deathToastHideTimer);
    deathToastHideTimer = setTimeout(() => {
      els.deathPenaltyToast?.classList.add('hidden');
    }, 4800);
  }

  function mountStaticHudPixelIcons() {
    if (typeof document === 'undefined') return;
    getOrBakeUiAtlas().applyUiSkinCssVariables(document);

    const crestEl = document.querySelector('.gate-crest');
    if (crestEl) mountPixelIconInElement(crestEl, 'ui_attack', 24);

    const marqueeIco = document.querySelector('.server-marquee-frame .marquee-icon');
    if (marqueeIco) mountPixelIconInElement(marqueeIco, 'ui_notice', 13);

    if (els.hudGoldText?.parentElement && !els.hudGoldText.parentElement.querySelector('canvas.ui-px-icon')) {
      const goldWrap = els.hudGoldText.parentElement;
      goldWrap.classList.add('hud-coin-inline');
      const coinSpan = document.createElement('span');
      coinSpan.className = 'm-ico';
      mountPixelIconInElement(coinSpan, 'ui_currency', 12);
      if (goldWrap.firstChild && goldWrap.firstChild.nodeType === 3) {
        goldWrap.firstChild.nodeValue = '';
      }
      goldWrap.insertBefore(coinSpan, goldWrap.firstChild);
    }

    const modalIconMap = {
      inventory: 'ui_inventory',
      equipment: 'ui_equipment',
      talent: 'ui_talent',
      skills: 'ui_skill',
      codex: 'ui_skill',
      huntreport: 'ui_ranking',
      companion: 'ui_companion',
      tacticalform: 'ui_tactical_form',
      shop: 'ui_shop',
      worldmap: 'ui_worldmap',
      polymorph: 'ui_polymorph',
      ranking: 'ui_ranking',
      autosetting: 'ui_settings',
      party: 'ui_party',
      trade: 'ui_trade',
      mail: 'ui_mail',
      guild: 'ui_guild'
    };

    document.querySelectorAll('.menu-icon-btn[data-modal]').forEach((btn) => {
      const icoEl = btn.querySelector('.m-ico');
      const iconKey = modalIconMap[btn.dataset.modal];
      if (icoEl && iconKey) mountPixelIconInElement(icoEl, iconKey, 14);
    });

    document.querySelectorAll('.popover-menu-item[data-modal]').forEach((btn) => {
      const icoEl = btn.querySelector('.p-ico');
      const iconKey = modalIconMap[btn.dataset.modal];
      if (icoEl && iconKey) mountPixelIconInElement(icoEl, iconKey, 15);
    });

    const settingsIco = els.btnHudSettingsToggle?.querySelector('.m-ico');
    if (settingsIco) mountPixelIconInElement(settingsIco, 'ui_settings', 14);

    const saveIco = els.btnManualSave?.querySelector('.p-ico');
    if (saveIco) mountPixelIconInElement(saveIco, 'ui_save', 15);

    if (els.soundToggleIcon) {
      mountPixelIconInElement(
        els.soundToggleIcon,
        SoundEngine.isMuted() ? 'ui_sound_off' : 'ui_sound_on',
        15
      );
    }

    const socialToggleIco = els.btnSocialBarToggle?.querySelector('.sb-ico');
    if (socialToggleIco) mountPixelIconInElement(socialToggleIco, 'ui_party', 13);

    const greenAutoIco = els.btnAutoGreenToggle?.querySelector('.ab-ico');
    if (greenAutoIco) mountPixelIconInElement(greenAutoIco, 'ui_auto_green_off', 12);

    const polyAutoIco = els.btnAutoPolyToggle?.querySelector('.ab-ico');
    if (polyAutoIco) mountPixelIconInElement(polyAutoIco, 'ui_auto_poly_off', 12);

    const subSkillIco = els.btnSubSkill?.querySelector('.ac-icon');
    if (subSkillIco) mountPixelIconInElement(subSkillIco, 'skill_heal', 15);

    const psIco = els.btnPowerSaveMode?.querySelector('.ac-icon');
    if (psIco) mountPixelIconInElement(psIco, 'ui_powersave', 15);

    const pickupIco = els.btnPickupAction?.querySelector('.ac-icon');
    if (pickupIco) mountPixelIconInElement(pickupIco, 'ui_pickup', 15);

    if (els.orbBuffStage1Icon) mountPixelIconInElement(els.orbBuffStage1Icon, 'ui_haste_s1', 12);
    if (els.orbBuffStage2Icon) mountPixelIconInElement(els.orbBuffStage2Icon, 'ui_haste_s2', 12);

    if (els.btnCloseModal) {
      mountPixelIconInElement(els.btnCloseModal, 'ui_close', 14);
    }

    if (els.hudCompanionBadge) {
      els.hudCompanionBadge.onclick = () => openModal('companion');
    }
    if (els.hudAtonementBtn) {
      els.hudAtonementBtn.onclick = () => openModal('atonement');
    }
    if (els.btnForfeitProofTower) {
      els.btnForfeitProofTower.onclick = () => {
        GameEngine.forfeitProofTowerRun?.();
        updateHud();
        openModal('prooftower');
      };
    }
    if (els.btnForfeitAbyssRift) {
      els.btnForfeitAbyssRift.onclick = () => {
        GameEngine.forfeitAbyssRiftRaid?.();
        updateHud();
        openModal('abyssrift');
      };
    }
    if (els.btnForfeitWorldBoss) {
      els.btnForfeitWorldBoss.onclick = () => {
        Promise.resolve(GameEngine.forfeitWorldBossStrike?.({ silent: true }))
          .catch(() => {})
          .finally(() => {
            updateHud();
            openModal('worldboss');
          });
      };
    }
    if (els.btnForfeitSanctuarySiege) {
      els.btnForfeitSanctuarySiege.onclick = () => {
        Promise.resolve(GameEngine.forfeitSanctuarySiege?.({ silent: true }))
          .catch(() => {})
          .finally(() => {
            updateHud();
            openModal('sanctuarysiege');
          });
      };
    }
    if (els.hudAlignment) {
      els.hudAlignment.onclick = () => {
        const st = GameEngine.getState();
        const p = st?.player;
        if (!p) return;
        const alignVal = clampAlignment(p.alignment ?? st.social?.alignmentScore ?? 500);
        const onSanctuary = p.mapId === 'whisper_isle' || p.mapId === 'village';
        if (onSanctuary && alignVal < ATONEMENT_NEUTRAL_CAP_SCORE) {
          openModal('atonement');
        } else {
          openModal('equipment');
        }
      };
    }
  }

  function mountHudEnhancements() {
    injectStage3HudStyles();

    if (els.hudGoldText?.parentElement) {
      els.hudGoldText.parentElement.style.whiteSpace = 'nowrap';
    }

    if (!els.hudLegendaryBadge) {
      const legBadge = document.createElement('div');
      legBadge.id = 'hudLegendaryBadge';
      legBadge.className = 'legendary-cd-badge ready';
      legBadge.textContent = '전설 드롭: 획득 가능';

      const profileBox = document.querySelector('.top-left-profile');
      if (profileBox) {
        profileBox.appendChild(legBadge);
      } else if (els.hudLayer) {
        els.hudLayer.appendChild(legBadge);
      }
      els.hudLegendaryBadge = legBadge;
    }

    if (!els.deathPenaltyToast) {
      const toast = document.createElement('div');
      toast.id = 'deathPenaltyToast';
      toast.className = 'death-penalty-toast hidden';
      toast.setAttribute('role', 'status');

      const topCenter = document.querySelector('.top-center-wrap');
      if (topCenter) {
        topCenter.appendChild(toast);
      } else if (els.hudLayer) {
        els.hudLayer.appendChild(toast);
      }
      els.deathPenaltyToast = toast;
    }

    if (!els.hudOnlineBadge) {
      const badge = document.createElement('div');
      badge.id = 'hudOnlineBadge';
      badge.className = 'online-count-badge';
      badge.textContent = `🟢 접속 1 / ${WORLD_MAX_CAPACITY}명`;

      const minimapPanel = els.minimapZoneName?.closest('.minimap-panel');
      const canvasWrap = minimapPanel?.querySelector('.minimap-canvas-wrap');
      if (minimapPanel && canvasWrap) {
        minimapPanel.insertBefore(badge, canvasWrap);
      } else if (els.hudLayer) {
        els.hudLayer.appendChild(badge);
      }
      els.hudOnlineBadge = badge;
    }

    const coreRow = document.querySelector('.top-menu-core-row');
    if (coreRow && !coreRow.querySelector('[data-modal="talent"]')) {
      const tBtn = document.createElement('button');
      tBtn.type = 'button';
      tBtn.id = 'btnHudTalent';
      tBtn.className = 'menu-icon-btn talent-menu-btn';
      tBtn.dataset.modal = 'talent';
      tBtn.title = '직업 특성 트리 (T)';
      const ico = document.createElement('span');
      ico.className = 'm-ico';
      ico.textContent = '✦';
      const lbl = document.createElement('span');
      lbl.className = 'm-lbl';
      lbl.textContent = '특성';
      const bdg = document.createElement('span');
      bdg.id = 'hudBadgeTalent';
      bdg.className = 'talent-notif-badge hidden';
      bdg.textContent = '+0';
      tBtn.appendChild(ico);
      tBtn.appendChild(lbl);
      tBtn.appendChild(bdg);
      const shopBtn = coreRow.querySelector('[data-modal="shop"]');
      if (shopBtn) {
        coreRow.insertBefore(tBtn, shopBtn);
      } else {
        coreRow.appendChild(tBtn);
      }
      els.btnHudTalent = tBtn;
      els.hudBadgeTalent = bdg;
    }
    if (coreRow && !coreRow.querySelector('[data-modal="companion"]')) {
      const cBtn = document.createElement('button');
      cBtn.type = 'button';
      cBtn.id = 'btnHudCompanion';
      cBtn.className = 'menu-icon-btn companion-menu-btn';
      cBtn.dataset.modal = 'companion';
      cBtn.title = '사역마·원소 정령 동행 (Y)';
      cBtn.innerHTML = `<span class="m-ico">🐾</span><span class="m-lbl">동행</span>`;
      const shopBtn = coreRow.querySelector('[data-modal="shop"]');
      if (shopBtn) {
        coreRow.insertBefore(cBtn, shopBtn);
      } else {
        coreRow.appendChild(cBtn);
      }
      els.btnHudCompanion = cBtn;
    }

    const menuGrid = document.querySelector('.top-menu-grid');
    if (menuGrid && !menuGrid.querySelector('[data-modal="party"]')) {
      const socialMenus = [
        { modal: 'party', ico: '👥', lbl: '파티', title: '4인 파티 및 협동 사냥', badgeId: 'hudBadgeParty' },
        { modal: 'trade', ico: '🤝', lbl: '거래', title: '1:1 안전 거래', badgeId: 'hudBadgeTrade' },
        { modal: 'mail', ico: '✉', lbl: '우편', title: '에스크로 우편함', badgeId: 'hudBadgeMail' },
        { modal: 'guild', ico: '🚩', lbl: '결의단', title: '결의단 및 공용 창고', badgeId: 'hudBadgeGuild' }
      ];
      socialMenus.forEach((sm) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'menu-icon-btn';
        btn.dataset.modal = sm.modal;
        btn.title = sm.title;
        btn.innerHTML = `
          <span class="m-ico">${sm.ico}</span>
          <span class="m-lbl">${sm.lbl}</span>
          <span id="${sm.badgeId}" class="social-notif-dot hidden">0</span>
        `;
        menuGrid.appendChild(btn);
      });
    }

    mountStaticHudPixelIcons();
  }

  const SOCIAL_BAR_STORAGE_KEY = 'valtra_ui_social_bar_collapsed';
  const MINIMAP_STORAGE_KEY = 'valtra_ui_minimap_collapsed';
  const SYSLOG_STORAGE_KEY = 'valtra_ui_syslog_collapsed';
  const PARTY_FRAMES_STORAGE_KEY = 'valtra_ui_party_frames_collapsed';
  const UI_SCALE_STORAGE_KEY = 'valtra_ui_scale_preset';
  let partyFramesCollapsed = false;
  let currentUiScalePreset = 'auto';
  try {
    partyFramesCollapsed = localStorage.getItem(PARTY_FRAMES_STORAGE_KEY) === '1';
    currentUiScalePreset = normalizeUiScalePreset(localStorage.getItem(UI_SCALE_STORAGE_KEY) || 'auto');
  } catch (_) {}

  function syncUiScaleToggleLabel() {
    if (!els.uiScaleToggleLabel) return;
    const effPct = Math.round(
      resolveEffectiveUiClusterScale({
        layoutState: currentLayoutState,
        presetId: currentUiScalePreset
      }) * 100
    );
    const shortLbl = UI_SCALE_PRESETS[currentUiScalePreset]?.shortLabel || '자동';
    els.uiScaleToggleLabel.textContent =
      currentUiScalePreset === 'auto' ? `UI 크기: 자동(${effPct}%)` : `UI 크기: ${shortLbl}`;
  }

  function applyUiScalePreset(nextPreset, persist = true) {
    currentUiScalePreset = normalizeUiScalePreset(nextPreset);
    if (persist) {
      try {
        localStorage.setItem(UI_SCALE_STORAGE_KEY, currentUiScalePreset);
      } catch (_) {}
    }
    syncAdaptiveLayoutMode();
    syncUiScaleToggleLabel();
    scheduleHudLayoutSync();
    return currentUiScalePreset;
  }
  let hudLayoutRaf = 0;
  let marqueeIdleCollapseTimer = null;

  function applySysLogCollapsed(collapsed, persist = false) {
    if (!els.systemLogBox || !els.btnToggleLog) return;
    const isCollapsed = Boolean(collapsed);
    els.systemLogBox.classList.toggle('collapsed', isCollapsed);
    els.btnToggleLog.textContent = isCollapsed ? '📜 기록' : '접기';
    els.btnToggleLog.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    if (persist) {
      try {
        localStorage.setItem(SYSLOG_STORAGE_KEY, isCollapsed ? '1' : '0');
      } catch (_) {}
    }
    scheduleHudLayoutSync();
  }

  function setSettingsPopoverOpen(open) {
    if (!els.hudSettingsPopover || !els.btnHudSettingsToggle) return;
    const next = Boolean(open);
    els.hudSettingsPopover.classList.toggle('hidden', !next);
    els.btnHudSettingsToggle.classList.toggle('active', next);
    els.btnHudSettingsToggle.setAttribute('aria-expanded', next ? 'true' : 'false');
  }

  function applySocialBarCollapsed(collapsed, persist = false) {
    if (!els.hudSocialBar || !els.btnSocialBarToggle) return;
    const isCollapsed = Boolean(collapsed);
    els.hudSocialBar.classList.toggle('collapsed', isCollapsed);
    els.btnSocialBarToggle.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    if (persist) {
      try {
        localStorage.setItem(SOCIAL_BAR_STORAGE_KEY, isCollapsed ? '1' : '0');
      } catch (_) {}
    }
    scheduleHudLayoutSync();
  }

  function applyMinimapCollapsed(collapsed, persist = false) {
    if (!els.minimapPanel || !els.btnMinimapToggle) return;
    const isCollapsed = Boolean(collapsed);
    els.minimapPanel.classList.toggle('collapsed', isCollapsed);
    els.btnMinimapToggle.textContent = isCollapsed ? '▸' : '▾';
    els.btnMinimapToggle.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    if (persist) {
      try {
        localStorage.setItem(MINIMAP_STORAGE_KEY, isCollapsed ? '1' : '0');
      } catch (_) {}
    }
    scheduleHudLayoutSync();
  }

  let currentLayoutState = null;

  function syncAdaptiveLayoutMode(metrics = null) {
    if (typeof document === 'undefined' || typeof window === 'undefined') return null;
    const live =
      metrics && Number(metrics.cssWidth) > 0 && Number(metrics.cssHeight) > 0
        ? metrics
        : readLiveViewportMetrics(window, document.getElementById('gameCanvas'));
    const nextState = resolveAdaptiveLayoutState({
      width: live.cssWidth || window.innerWidth || 1280,
      height: live.cssHeight || window.innerHeight || 720
    });
    currentLayoutState = nextState;
    applyLayoutModeToRoot(document.documentElement, nextState, {
      hudEl: els.hudLayer,
      modalBoxEl: els.classicModalBox,
      win: window,
      uiScalePreset: currentUiScalePreset
    });
    syncUiScaleToggleLabel();

    // 열려 있는 2단 공통 모달의 분할 상태도 리로드 없이 즉시 동기화 (오토 사냥·절전 상태 보존)
    const shopSplitActive =
      activeModalType === 'shop' &&
      resolveShopModalSplit(nextState, { minSplitWidthPx: LAYOUT_THRESHOLDS.splitModalMinWidthPx });
    const skillSplitActive =
      activeModalType === 'skills' &&
      resolveSkillModalSplit(nextState, { minSplitWidthPx: LAYOUT_THRESHOLDS.splitModalMinWidthPx });
    const craftSplitActive =
      activeModalType === 'forge' &&
      forgeModeTab === 'craft' &&
      resolveCraftModalSplit(nextState, { minSplitWidthPx: LAYOUT_THRESHOLDS.splitModalMinWidthPx });
    const companionSplitActive =
      activeModalType === 'companion' &&
      resolveCompanionModalSplit(nextState, { minSplitWidthPx: LAYOUT_THRESHOLDS.splitModalMinWidthPx });
    const tacticalFormSplitActive =
      activeModalType === 'tacticalform' &&
      resolveTacticalFormModalSplit(nextState, { minSplitWidthPx: LAYOUT_THRESHOLDS.splitModalMinWidthPx });
    if (els.classicModalBox) {
      els.classicModalBox.classList.toggle('is-shop-split', shopSplitActive);
      els.classicModalBox.classList.toggle('is-skill-split', skillSplitActive);
      els.classicModalBox.classList.toggle('is-craft-split', craftSplitActive);
      els.classicModalBox.classList.toggle('is-companion-split', companionSplitActive);
      els.classicModalBox.classList.toggle('is-tacticalform-split', tacticalFormSplitActive);
    }
    if (els.modalBodyContent) {
      const splitNode = els.modalBodyContent.querySelector(`.${MODAL_SPLIT_CLASSES.container}`);
      if (splitNode) {
        const useSplit =
          activeModalType === 'shop'
            ? shopSplitActive
            : activeModalType === 'skills'
              ? skillSplitActive
              : activeModalType === 'forge' && forgeModeTab === 'craft'
                ? craftSplitActive
                : activeModalType === 'companion'
                  ? companionSplitActive
                  : activeModalType === 'tacticalform'
                    ? tacticalFormSplitActive
                    : nextState.isSplitModal;
        splitNode.classList.toggle(MODAL_SPLIT_CLASSES.splitState, useSplit);
        splitNode.classList.toggle(MODAL_SPLIT_CLASSES.stackedState, !useSplit);
      }
    }
    return nextState;
  }

  let isFullHudHidden = false;

  function applyFullHudHidden(nextHidden) {
    isFullHudHidden = Boolean(nextHidden);
    const vis = resolveHudVisibilityState(isFullHudHidden);
    if (els.hudLayer) {
      els.hudLayer.classList.toggle('is-hud-hidden', vis.hidden);
    }
    if (els.btnHudRestoreFloating) {
      els.btnHudRestoreFloating.classList.toggle('hidden', !vis.hidden);
      els.btnHudRestoreFloating.setAttribute('aria-pressed', vis.ariaPressed);
    }
    if (els.btnHudVisibilityToggle) {
      els.btnHudVisibilityToggle.setAttribute('aria-pressed', vis.ariaPressed);
    }
    if (els.popoverHudHideLabel) {
      els.popoverHudHideLabel.textContent = vis.popoverButtonLabel;
    }
    if (vis.hidden) {
      setSettingsPopoverOpen(false);
      if (els.modalBackdrop && !els.modalBackdrop.classList.contains('hidden')) {
        closeModal();
      }
      if (els.enchantCursorBanner && !els.enchantCursorBanner.classList.contains('hidden')) {
        els.enchantCursorBanner.classList.add('hidden');
      }
    }
    scheduleHudLayoutSync();
  }

  function syncHudLayoutVars() {
    hudLayoutRaf = 0;
    if (typeof document === 'undefined') return;
    const layoutState = syncAdaptiveLayoutMode();
    if (!els.hudLayer || els.hudLayer.classList.contains('hidden')) return;
    if (isFullHudHidden || els.hudLayer.classList.contains('is-hud-hidden')) {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('valtra-hud-insets', {
            detail: { top: 0, bottom: 0 }
          })
        );
      }
      return;
    }
    const root = document.documentElement;
    const leftEl = document.querySelector('.top-left-profile');
    const rightEl = document.querySelector('.top-right-cluster');
    const bottomHudEl = document.querySelector('.bottom-classic-hud');
    const sysLogEl = els.systemLogBox;

    const leftBottom = leftEl ? leftEl.getBoundingClientRect().bottom : 0;
    const rightBottom = rightEl ? rightEl.getBoundingClientRect().bottom : 0;
    const topCenterEl = document.querySelector('.top-center-wrap');
    if (leftBottom > 0) {
      root.style.setProperty('--hud-left-bottom', `${Math.ceil(leftBottom)}px`);
    }
    const topSafe = Math.max(46, Math.min(220, Math.ceil(Math.max(leftBottom, rightBottom))));
    if (topSafe > 0) {
      root.style.setProperty('--hud-top-safe', `${topSafe}px`);
    }

    const bottomH = bottomHudEl ? Math.ceil(bottomHudEl.getBoundingClientRect().height) : 64;
    if (bottomH > 20) {
      root.style.setProperty('--hud-bottom-h', `${bottomH}px`);
    }

    const sysLogH = sysLogEl ? Math.ceil(sysLogEl.getBoundingClientRect().height) : 44;
    if (sysLogH > 12) {
      root.style.setProperty('--syslog-h', `${sysLogH}px`);
    }

    const topCenterBottom =
      topCenterEl && topCenterEl.getBoundingClientRect().height > 2
        ? topCenterEl.getBoundingClientRect().bottom
        : 0;
    const effectiveTopInset = Math.min(
      Math.round(window.innerHeight * 0.34),
      Math.ceil(Math.max(leftBottom, topCenterBottom))
    );
    // landscape 모드에서는 하단 중앙이 비어 있으므로 하단 오프셋을 경량 보정해 중앙 시야 유지
    const effectiveBottomInset =
      layoutState?.mode === 'landscape'
        ? Math.min(36, Math.round(bottomH * 0.45))
        : bottomH;
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('valtra-hud-insets', {
          detail: { top: effectiveTopInset, bottom: effectiveBottomInset }
        })
      );
    }
  }

  function scheduleHudLayoutSync() {
    if (typeof requestAnimationFrame !== 'function') {
      syncHudLayoutVars();
      return;
    }
    if (hudLayoutRaf) return;
    hudLayoutRaf = requestAnimationFrame(syncHudLayoutVars);
  }

  function initCompactHudStateAndObserver() {
    syncAdaptiveLayoutMode();

    let savedSocial = null;
    let savedMinimap = null;
    let savedSysLog = null;
    try {
      savedSocial = localStorage.getItem(SOCIAL_BAR_STORAGE_KEY);
      savedMinimap = localStorage.getItem(MINIMAP_STORAGE_KEY);
      savedSysLog = localStorage.getItem(SYSLOG_STORAGE_KEY);
    } catch (_) {}

    const isCompactViewport = window.innerWidth <= 768 || window.innerHeight <= 520;
    const defaultSocialCollapsed =
      savedSocial !== null ? savedSocial === '1' : (window.innerWidth <= 900 || window.innerHeight <= 560);
    const defaultMinimapCollapsed =
      savedMinimap !== null ? savedMinimap === '1' : isCompactViewport;
    const defaultSysLogCollapsed =
      savedSysLog !== null ? savedSysLog === '1' : window.innerHeight <= 520;

    applySocialBarCollapsed(defaultSocialCollapsed, false);
    applyMinimapCollapsed(defaultMinimapCollapsed, false);
    applySysLogCollapsed(defaultSysLogCollapsed, false);

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => scheduleHudLayoutSync());
      [
        document.querySelector('.top-left-profile'),
        document.querySelector('.top-right-cluster'),
        document.querySelector('.bottom-classic-hud'),
        els.systemLogBox
      ].forEach((node) => {
        if (node) ro.observe(node);
      });
    }
    bindUnifiedViewportResize({
      win: window,
      canvasEl: document.getElementById('gameCanvas'),
      onResize: (metrics) => {
        syncAdaptiveLayoutMode(metrics);
        scheduleHudLayoutSync();
      }
    });
  }

  function bootIntoWorld(code, nickname, pin, charData) {
    if (activeModalType) closeModal();
    talentPanel.close();
    titleGateAnimator?.stop();
    SoundEngine.playGateOpenHorn?.();
    // iOS/iPadOS Safari: 로그인/PIN 입력 포커스로 인해 밀려난 스크롤·뷰포트 오프셋을 즉시 해제 후 재정렬
    try {
      const activeEl = document.activeElement;
      if (activeEl && typeof activeEl.blur === 'function' && activeEl !== document.body) {
        activeEl.blur();
      }
      window.scrollTo?.(0, 0);
    } catch (_) {}
    armHistoryBackGuard(window);
    els.loginOverlay.classList.add('hidden');
    els.hudLayer.classList.remove('hidden');
    scheduleHudLayoutSync();
    GameEngine.syncViewportNow?.('boot_world');
    setTimeout(() => {
      try {
        window.scrollTo?.(0, 0);
      } catch (_) {}
      GameEngine.syncViewportNow?.('boot_world_settle_120ms');
      scheduleHudLayoutSync();
    }, 120);
    setTimeout(() => {
      GameEngine.syncViewportNow?.('boot_world_settle_360ms');
      scheduleHudLayoutSync();
    }, 360);

    buildQuickslotsUI(charData.classId);
    setupSecondarySkillButton(charData.classId);
    scheduleIdleMarqueeCompact(4500);
    loadInitialMarquee(code);

    GameEngine.startSession(code, nickname, pin, charData);
    GameEngine.refreshLegendaryCooldown?.().then((cd) => {
      renderLegendaryCooldownBadge(cd);
    }).catch(() => {});
    if (legendaryBadgeTimer) clearInterval(legendaryBadgeTimer);
    legendaryBadgeTimer = setInterval(() => {
      renderLegendaryCooldownBadge();
    }, 1000);
    updateHud();

    const characterId =
      charData.id ||
      SessionManager.getSession()?.characterId ||
      StorageService.getSession()?.characterId ||
      null;
    window.dispatchEvent(
      new CustomEvent('valtra-world-entered', {
        detail: { secretCode: code, nickname, characterId }
      })
    );
  }

  async function tryAutoRestoreSession() {
    if (!SessionManager.getToken()) return;

    // 탭 새로고침 직전 로컬 스냅샷을 미리 읽어 두어 서버 비동기 플러시 지연 시에도 정밀 복원 보장
    let localSnap = null;
    try {
      const rawSnap = sessionStorage.getItem('valtra_pos_snapshot_v2');
      if (rawSnap) localSnap = JSON.parse(rawSnap);
    } catch (_) {}

    els.loginErrorMsg.style.color = '#fde047';
    els.loginErrorMsg.textContent = '기존 접속 세션을 복구하는 중...';

    const res = await SessionManager.restoreCharacterSession();
    if (res?.ok && res.data) {
      const restoredCode = res.session?.roomCode || '1234';
      const restoredName = res.session?.nickname || res.data.nickname;
      const normRestoredMap =
        res.data.mapId === 'village'
          ? 'whisper_isle'
          : res.data.mapId === 'forest'
            ? 'ash_forest'
            : res.data.mapId;

      let adjustedBySnap = false;
      if (
        localSnap &&
        Date.now() - Number(localSnap.savedAt || 0) <= 15000 &&
        String(localSnap.roomCode || '').trim().toLowerCase() === restoredCode.toLowerCase() &&
        String(localSnap.nickname || '').trim().toLowerCase() === String(restoredName || '').toLowerCase() &&
        localSnap.mapId === normRestoredMap &&
        Number.isFinite(Number(localSnap.x)) &&
        Number.isFinite(Number(localSnap.y))
      ) {
        const mapDef = GameData.MAPS[normRestoredMap];
        const maxBound = (mapDef?.size || 40) - 1.5;
        res.data.x = Math.max(1.5, Math.min(maxBound, Number(localSnap.x)));
        res.data.y = Math.max(1.5, Math.min(maxBound, Number(localSnap.y)));
        adjustedBySnap = true;
      }

      hideRoomFullBanner();
      els.loginErrorMsg.textContent = '';
      bootIntoWorld(restoredCode, restoredName, '', res.data);
      GameEngine.log(`⚡ 세션이 복구되어 이전 위치(${res.elapsedMs}ms)에서 이어합니다.`, 'exp');
      if (adjustedBySnap) {
        GameEngine.saveCurrentCharacter(true);
      }
      return;
    }

    if (res?.code === 'ROOM_FULL') {
      const sessRoom = SessionManager.getSession()?.roomCode || els.inputSecretCode.value.trim() || '1234';
      showRoomFullBanner({
        roomCode: sessRoom,
        activeCount: WORLD_MAX_CAPACITY,
        maxPlayers: WORLD_MAX_CAPACITY,
        mode: 'restore'
      });
      els.loginErrorMsg.style.color = '#ff6b6b';
      els.loginErrorMsg.textContent = `월드 동시접속 정원(${WORLD_MAX_CAPACITY}/${WORLD_MAX_CAPACITY}명)이 가득 차 대기 중입니다.`;
      refreshRoomCountBadge();
      return;
    }

    els.loginErrorMsg.style.color = '#ff6b6b';
    els.loginErrorMsg.textContent = '';
  }

  async function handleEnterWorld() {
    SoundEngine.unlock();
    const code = els.inputSecretCode.value.trim() || '1234';
    const nickname = els.inputNickname.value.trim();
    const pin = els.inputPin.value.trim();

    hideRoomFullBanner();
    els.loginErrorMsg.style.color = '#ff6b6b';
    const res = await StorageService.loadGame(code, nickname, pin);
    if (!res.ok) {
      if (res.code === 'ROOM_FULL') {
        showRoomFullBanner({
          roomCode: code,
          activeCount: res.activeCount ?? WORLD_MAX_CAPACITY,
          maxPlayers: res.maxPlayers ?? WORLD_MAX_CAPACITY,
          mode: 'enter'
        });
        refreshRoomCountBadge();
      }
      els.loginErrorMsg.textContent = res.error;
      return;
    }

    let charData = res.data;
    if (res.isNew) {
      charData = GameData.createNewCharacter(nickname, selectedClassId);
      const saveRes = await StorageService.saveGame(code, nickname, pin, charData);
      if (!saveRes || !saveRes.ok) {
        if (saveRes?.code === 'ROOM_FULL') {
          showRoomFullBanner({
            roomCode: code,
            activeCount: saveRes.activeCount ?? WORLD_MAX_CAPACITY,
            maxPlayers: saveRes.maxPlayers ?? WORLD_MAX_CAPACITY,
            mode: 'enter'
          });
          refreshRoomCountBadge();
        }
        els.loginErrorMsg.textContent = saveRes?.error || '신규 캐릭터 서버 생성 및 저장에 실패했습니다. 잠시 후 다시 시도해주세요.';
        return;
      }
      const latestSess = StorageService.getSession();
      if (latestSess?.characterId && !charData.id) {
        charData.id = latestSess.characterId;
      }
    }

    hideRoomFullBanner();
    bootIntoWorld(code, nickname, pin, charData);
  }

  // ==========================================================================
  // 2. 서버 전광판 & 시스템 로그창 & 1~8 퀵슬롯
  // ==========================================================================
  let lastSeenNoticeId = null;
  let noticePollTimer = null;

  async function loadInitialMarquee(secretCode) {
    const notices = await StorageService.getGlobalNotices(secretCode);
    if (notices.length > 0) {
      lastSeenNoticeId = notices[0].id;
      displayMarqueeNotice(notices[0].message, notices[0].tone);
    }
    if (noticePollTimer) noticePollTimer.stop();
    // [P12-3 / C15] 공지 안전망 폴링: 초저전송 180초(백그라운드·절전 중 540초) ±지터
    noticePollTimer = createJitteredPoller({
      kind: 'notice',
      seed: `${secretCode}:${els.hudNickname?.textContent || ''}`,
      intervalMultiplier: 3,
      getMode: () =>
        resolvePollMode({
          hidden: typeof document !== 'undefined' && document.hidden === true,
          powerSave: PowerSaveManager.isPowerSaveActive()
        }),
      task: async () => {
        const latest = await StorageService.getGlobalNotices(secretCode);
        if (latest.length > 0 && latest[0].id !== lastSeenNoticeId) {
          lastSeenNoticeId = latest[0].id;
          displayMarqueeNotice(latest[0].message, latest[0].tone);
        }
      }
    });
  }

  function scheduleIdleMarqueeCompact(delayMs = 5000) {
    if (marqueeIdleCollapseTimer) clearTimeout(marqueeIdleCollapseTimer);
    marqueeIdleCollapseTimer = setTimeout(() => {
      els.serverMarqueeFrame?.classList.add('idle-compact');
      scheduleHudLayoutSync();
    }, delayMs);
  }

  function displayMarqueeNotice(message, tone = 'gold') {
    els.serverMarqueeFrame.classList.remove('alert-gold', 'alert-red', 'idle-compact');
    els.serverMarqueeFrame.classList.add(tone === 'red' ? 'alert-red' : 'alert-gold');

    els.serverMarqueeText.classList.toggle('crimson-notice', tone === 'red');
    els.serverMarqueeText.textContent = message;

    // 애니메이션 재시작 트릭
    els.serverMarqueeText.style.animation = 'none';
    void els.serverMarqueeText.offsetWidth;
    els.serverMarqueeText.style.animation = 'marqueeSlide 13s linear infinite';
    scheduleHudLayoutSync();

    setTimeout(() => {
      els.serverMarqueeFrame.classList.remove('alert-gold', 'alert-red');
      scheduleIdleMarqueeCompact(1200);
    }, 6000);
  }

  window.addEventListener('valtra-global-notice', (e) => {
    if (e.detail && e.detail.message) {
      displayMarqueeNotice(e.detail.message, e.detail.tone);
    }
  });

  window.addEventListener('valtra-legendary-cooldown', (e) => {
    renderLegendaryCooldownBadge(e.detail || null);
  });

  window.addEventListener('valtra-player-death', (e) => {
    if (e.detail) {
      showDeathPenaltyToast(e.detail);
    }
  });

  window.addEventListener('valtra-social-updated', (e) => {
    updateSocialNotificationBadges(e.detail || null);
    if (SOCIAL_MODAL_TYPES.has(activeModalType) && !socialUiBusy) {
      const focusedTag = document.activeElement?.tagName;
      const typingInsideModal =
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(focusedTag) &&
        els.modalBodyContent?.contains(document.activeElement);
      if (!typingInsideModal && (activeModalType === 'party' || activeModalType === 'trade')) {
        renderActiveModal();
      }
    }
  });

  window.addEventListener('valtra-storage-status', (e) => {
    const detail = e.detail;
    if (!detail) return;
    const banner = els.saveAlertBanner || document.getElementById('saveAlertBanner');
    if (detail.ok) {
      if (banner) banner.classList.add('hidden');
      return;
    }
    if (banner) {
      const textEl = banner.querySelector('.save-alert-text');
      if (textEl && detail.message) {
        textEl.textContent = `⚠ ${detail.message}`;
      }
      banner.classList.toggle('session-expired', detail.code === 'INVALID_SESSION');
      banner.classList.remove('hidden');
    }
    if (detail.code === 'INVALID_SESSION') {
      appendSystemLog('⚠ 세션이 만료되었거나 다른 기기에서 갱신되었습니다. 새로고침 후 다시 입장해주세요.', 'warn');
    }
  });

  function appendSystemLog(msg, category = 'info') {
    if (!els.systemLogList) return;
    const parsed = classifyUnifiedLogEntry(msg, category);
    const line = document.createElement('div');
    line.className = `log-line log-${category} ${parsed.lineClass}`;

    const tagSpan = document.createElement('span');
    tagSpan.className = `log-prefix ${parsed.tagClass}`;
    tagSpan.textContent = parsed.prefix;
    line.appendChild(tagSpan);

    const bodySpan = document.createElement('span');
    bodySpan.className = 'log-body';
    for (const seg of parsed.segments) {
      if (!seg.text) continue;
      if (seg.highlightClass) {
        const hl = document.createElement('span');
        hl.className = seg.highlightClass;
        hl.textContent = seg.text;
        bodySpan.appendChild(hl);
      } else {
        bodySpan.appendChild(document.createTextNode(seg.text));
      }
    }
    line.appendChild(bodySpan);
    els.systemLogList.appendChild(line);

    while (els.systemLogList.children.length > COMBAT_LOG_MAX_LINES) {
      els.systemLogList.removeChild(els.systemLogList.firstChild);
    }
    els.systemLogList.scrollTop = els.systemLogList.scrollHeight;
  }

  const SECONDARY_SKILL_ICON_BY_ID = Object.freeze({
    counter_stance: 'skill_counter_stance',
    soul_convert: 'skill_soul_convert',
    mass_heal: 'skill_mass_heal',
    shadow_evasion: 'skill_shadow_evasion',
    light_of_heal: 'skill_heal',
    greater_heal: 'skill_heal'
  });

  function formatSkillCostBadge(skill) {
    if (!skill) return 'MP0';
    if (Number(skill.hpCost) > 0 && !(Number(skill.mpCost) > 0)) {
      return `HP${skill.hpCost}`;
    }
    return `MP${skill.mpCost ?? 0}`;
  }

  function resolveQuickslotSkillId(classId, slotIdx) {
    const tree = GameEngine.getSkillTreeState?.();
    if (Array.isArray(tree?.quickslots)) {
      return tree.quickslots[slotIdx] || null;
    }
    const cls = GameData.CLASSES[classId] || GameData.CLASSES.knight;
    if (slotIdx === 0) return cls?.primarySkill?.id || null;
    if (slotIdx === 1) return cls?.secondarySkill?.id || null;
    return null;
  }

  function resolveSkillIconKey(cls, sk) {
    if (!sk) return 'ui_skill';
    if (sk.icon) return sk.icon;
    if (SECONDARY_SKILL_ICON_BY_ID[sk.id]) return SECONDARY_SKILL_ICON_BY_ID[sk.id];
    return `skill_${cls?.id || 'knight'}`;
  }

  function resolveMovementQuickslotMeta(consumables, kind) {
    const activeId = resolvePreferredScrollId({ consumables, kind });
    if (kind === 'leap') {
      return {
        id: activeId,
        label: '무작위도약',
        icon: 'scroll_random_leap',
        titleText: '무작위 도약 서 (단축키 3 · 1.5초 쿨타임 · 유효 타일 도약)'
      };
    }
    return {
      id: activeId,
      label: '속삭임귀환',
      icon: 'scroll_whisper_return',
      titleText: '속삭임 귀환 서 (단축키 4 · 속삭임 섬 성소 귀환 · 안전지대 미소모)'
    };
  }

  function buildQuickslotsUI(classId) {
    const cls = GameData.CLASSES[classId] || GameData.CLASSES.knight;
    const livePlayer = GameEngine.getState()?.player || null;
    const leapSlot = resolveMovementQuickslotMeta(livePlayer?.consumables, 'leap');
    const retSlot = resolveMovementQuickslotMeta(livePlayer?.consumables, 'return');
    const tree = GameEngine.getSkillTreeState?.();
    const skillMap = new Map((tree?.skills || cls.skillTree || []).map((s) => [s.id, s]));
    const defs = [
      { key: 1, keyBadge: '1', id: 'red_potion', label: '붉은물약', icon: 'potion_red' },
      { key: 2, keyBadge: '2', id: 'conc_potion', label: '농축물약', icon: 'potion_orange' },
      {
        key: 3,
        keyBadge: '3',
        id: leapSlot.id,
        label: leapSlot.label,
        icon: leapSlot.icon,
        titleText: leapSlot.titleText
      },
      {
        key: 4,
        keyBadge: '4',
        id: retSlot.id,
        label: retSlot.label,
        icon: retSlot.icon,
        titleText: retSlot.titleText,
        hasAutoReturnBadge: true
      },
      { key: 5, keyBadge: '5', id: 'weapon_scroll', label: '무기강화', icon: 'scroll_weapon' },
      { key: 6, keyBadge: '6', id: 'armor_scroll', label: '갑주강화', icon: 'scroll_armor' },
      { key: 7, keyBadge: '7', id: 'haste_potion', label: '초록물약', icon: 'potion_green' }
    ];

    // 메인 HUD 컴팩트 액티브 스킬 퀵슬롯 3칸 고정 (8 / Q·9 / 0)
    SKILL_QUICKSLOT_HOTKEYS.forEach((slotMeta) => {
      const assignedId = resolveQuickslotSkillId(classId, slotMeta.index);
      const sk = assignedId ? skillMap.get(assignedId) || cls.skillsById?.[assignedId] || null : null;
      if (sk) {
        const costText = formatSkillCostBadge(sk);
        defs.push({
          key: slotMeta.slotNum,
          keyBadge: slotMeta.keyBadge,
          id: `class_skill_${slotMeta.index}`,
          skillId: sk.id,
          label: sk.name,
          icon: resolveSkillIconKey(cls, sk),
          isSkill: true,
          isEmptySkill: false,
          autoEnabled: sk.autoEnabled !== false,
          costText,
          titleText: `${sk.name} (${costText} / 단축키 ${slotMeta.keyBadge} · 우클릭 자동발동 ON/OFF)`
        });
      } else {
        defs.push({
          key: slotMeta.slotNum,
          keyBadge: slotMeta.keyBadge,
          id: `class_skill_${slotMeta.index}`,
          skillId: null,
          label: '스킬배정',
          icon: 'ui_skill',
          isSkill: true,
          isEmptySkill: true,
          costText: '+',
          titleText: `비어 있는 스킬 슬롯 (${slotMeta.label}) — 클릭해 스킬창(K)에서 배정`
        });
      }
    });

    lastQuickslotsSignature = JSON.stringify([
      classId,
      SKILL_QUICKSLOT_HOTKEYS.map((m) => resolveQuickslotSkillId(classId, m.index))
    ]);

    els.quickslotsBar.innerHTML = '';
    defs.forEach((slot) => {
      const div = document.createElement('div');
      div.className = `quickslot${slot.isSkill ? ' is-skill-slot' : ''}${slot.isEmptySkill ? ' is-empty-skill' : ''}`;
      div.dataset.slotKey = slot.key;
      div.dataset.itemId = slot.id;
      if (slot.skillId) div.dataset.skillId = slot.skillId;
      if (slot.titleText) div.title = slot.titleText;

      const keySpan = document.createElement('span');
      keySpan.className = 'qs-key';
      keySpan.textContent = slot.keyBadge ?? slot.key;

      const cvs = document.createElement('canvas');
      cvs.width = 32;
      cvs.height = 32;
      drawUiIconToCanvas(cvs, slot.icon);

      const nameSpan = document.createElement('span');
      nameSpan.className = 'qs-name';
      nameSpan.textContent = slot.label;

      const countSpan = document.createElement('span');
      countSpan.className = 'qs-count';
      countSpan.id = `qsCount_${slot.key}`;
      countSpan.textContent = slot.isSkill ? slot.costText : '0';

      const cdOverlay = document.createElement('div');
      cdOverlay.className = 'qs-cd-overlay';
      cdOverlay.id = `qsCd_${slot.key}`;
      cdOverlay.style.height = '0%';

      div.appendChild(keySpan);
      div.appendChild(cvs);
      div.appendChild(nameSpan);
      div.appendChild(countSpan);
      div.appendChild(cdOverlay);

      if (slot.id === 'haste_potion') {
        const autoTag = document.createElement('span');
        autoTag.className = 'qs-auto-badge hidden';
        autoTag.id = 'qsAuto_7';
        autoTag.textContent = 'AUTO';
        div.appendChild(autoTag);
      } else if (slot.hasAutoReturnBadge) {
        const autoRetTag = document.createElement('span');
        autoRetTag.className = 'qs-auto-badge hidden';
        autoRetTag.id = 'qsAuto_4';
        autoRetTag.textContent = 'AUTO';
        div.appendChild(autoRetTag);
      } else if (slot.isSkill && !slot.isEmptySkill && slot.skillId) {
        const autoSkillTag = document.createElement('span');
        autoSkillTag.className = `qs-auto-badge${slot.autoEnabled ? '' : ' hidden'}`;
        autoSkillTag.id = `qsAuto_${slot.key}`;
        autoSkillTag.textContent = 'AUTO';
        div.appendChild(autoSkillTag);

        div.addEventListener('contextmenu', (ev) => {
          ev.preventDefault();
          SoundEngine.unlock();
          const curTree = GameEngine.getSkillTreeState?.();
          const curSk = curTree?.skills?.find((s) => s.id === slot.skillId);
          const nextOn = curSk ? !curSk.autoEnabled : false;
          const res = GameEngine.setSkillAutoEnabled?.(slot.skillId, nextOn);
          if (res?.ok) {
            appendLog(
              `[${slot.label}] 스마트 오토 자동 발동이 ${res.autoEnabled ? 'ON' : 'OFF'} 상태로 전환되었습니다.`,
              res.autoEnabled ? 'exp' : 'info'
            );
            updateHud();
          }
        });
      }

      div.addEventListener('click', () => {
        SoundEngine.unlock();
        if (slot.isEmptySkill) {
          openModal('skills');
          return;
        }
        div.classList.add('pressed');
        setTimeout(() => div.classList.remove('pressed'), 120);
        GameEngine.useQuickslot(slot.key);
      });

      els.quickslotsBar.appendChild(div);
    });
  }

  function setupSecondarySkillButton(classId) {
    const cls = GameData.CLASSES[classId];
    const slot2Id = resolveQuickslotSkillId(classId, 1);
    const sk = (slot2Id && cls?.skillsById?.[slot2Id]) || cls?.secondarySkill || null;
    if (sk) {
      const iconKey = resolveSkillIconKey(cls, sk);
      const subSkillIco = els.btnSubSkill?.querySelector('.ac-icon');
      if (subSkillIco) mountPixelIconInElement(subSkillIco, iconKey, 15);
      els.btnSubSkill.classList.remove('hidden');
      els.subSkillLabel.textContent = sk.name.replace(/\s+/g, '').slice(0, 4);
      els.btnSubSkill.title = `${sk.name} (${formatSkillCostBadge(sk)} / 쿨타임 ${sk.cooldown}s / 단축키 Q · 9)`;
    } else {
      els.btnSubSkill.classList.add('hidden');
    }
  }

  let lastPartyHudSignature = '';

  function renderTopLeftPartyFrames(st) {
    const container = els.hudPartyFrames;
    if (!container) return;
    const partyModels = buildPartyHudMembersModel({
      player: st.player,
      derivedStats: st.derivedStats,
      social: st.social,
      onlinePeers: GameEngine.getOnlinePeers?.() || []
    });

    if (partyModels.length === 0) {
      if (lastPartyHudSignature !== '') {
        container.textContent = '';
        container.classList.add('hidden');
        lastPartyHudSignature = '';
        scheduleHudLayoutSync();
      }
      return;
    }

    const sig = JSON.stringify({
      collapsed: partyFramesCollapsed,
      members: partyModels.map((m) => [
        m.characterId,
        m.name,
        m.classId,
        m.level,
        Math.round(m.hpPct),
        Math.round(m.mpPct),
        m.isLeader,
        m.isSanctuaryHolder,
        m.sameMap
      ])
    });
    if (sig === lastPartyHudSignature) return;
    lastPartyHudSignature = sig;

    container.classList.remove('hidden');
    container.classList.toggle('collapsed', partyFramesCollapsed);
    container.textContent = '';

    const partyHeaderBtn = document.createElement('button');
    partyHeaderBtn.type = 'button';
    partyHeaderBtn.className = 'party-frames-header';
    partyHeaderBtn.setAttribute('aria-expanded', partyFramesCollapsed ? 'false' : 'true');
    partyHeaderBtn.title = '파티원 목록 접기/펼치기';
    const headerTitle = document.createElement('span');
    headerTitle.textContent = `👥 파티 ${partyModels.length}명`;
    const headerArrow = document.createElement('span');
    headerArrow.textContent = partyFramesCollapsed ? '▸' : '▾';
    partyHeaderBtn.appendChild(headerTitle);
    partyHeaderBtn.appendChild(headerArrow);
    partyHeaderBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      partyFramesCollapsed = !partyFramesCollapsed;
      try {
        localStorage.setItem(PARTY_FRAMES_STORAGE_KEY, partyFramesCollapsed ? '1' : '0');
      } catch (_) {}
      container.classList.toggle('collapsed', partyFramesCollapsed);
      partyHeaderBtn.setAttribute('aria-expanded', partyFramesCollapsed ? 'false' : 'true');
      headerArrow.textContent = partyFramesCollapsed ? '▸' : '▾';
      lastPartyHudSignature = '';
      scheduleHudLayoutSync();
    });
    container.appendChild(partyHeaderBtn);

    for (const mem of partyModels) {
      const card = document.createElement('div');
      card.className = `party-member-card${mem.isSelf ? ' is-self' : ''}${!mem.sameMap ? ' is-distant' : ''}`;
      card.dataset.memberId = mem.characterId;

      const portraitWrap = document.createElement('div');
      portraitWrap.className = 'party-portrait-box';
      const pCanvas = document.createElement('canvas');
      pCanvas.width = 36;
      pCanvas.height = 36;
      if (typeof SpriteBank.drawClassPortrait === 'function') {
        SpriteBank.drawClassPortrait(pCanvas, mem.classId);
      } else {
        SpriteBank.drawActorPortrait(pCanvas, mem.classId);
      }
      portraitWrap.appendChild(pCanvas);

      const metaCol = document.createElement('div');
      metaCol.className = 'party-member-meta';

      const topRow = document.createElement('div');
      topRow.className = 'party-member-top';

      const nameEl = document.createElement('span');
      nameEl.className = 'party-member-name';
      nameEl.textContent = `${mem.isLeader ? '👑 ' : ''}${mem.name}`;
      topRow.appendChild(nameEl);

      const badgeGroup = document.createElement('span');
      badgeGroup.className = 'party-member-badges';

      if (mem.isSanctuaryHolder) {
        const crest = document.createElement('span');
        crest.className = 'party-sanctuary-badge';
        crest.textContent = '⚜';
        crest.title = '성소 수호 결의단';
        badgeGroup.appendChild(crest);
      }

      const lvEl = document.createElement('span');
      lvEl.className = 'party-member-lv';
      lvEl.textContent = `Lv.${mem.level}`;
      badgeGroup.appendChild(lvEl);

      topRow.appendChild(badgeGroup);

      const barsWrap = document.createElement('div');
      barsWrap.className = 'party-member-bars';

      const hpTrack = document.createElement('div');
      hpTrack.className = 'party-bar-track hp';
      const hpFill = document.createElement('div');
      hpFill.className = 'party-bar-fill hp';
      hpFill.style.width = `${mem.hpPct}%`;
      hpTrack.appendChild(hpFill);

      const mpTrack = document.createElement('div');
      mpTrack.className = 'party-bar-track mp';
      const mpFill = document.createElement('div');
      mpFill.className = 'party-bar-fill mp';
      mpFill.style.width = `${mem.mpPct}%`;
      mpTrack.appendChild(mpFill);

      barsWrap.appendChild(hpTrack);
      barsWrap.appendChild(mpTrack);

      metaCol.appendChild(topRow);
      metaCol.appendChild(barsWrap);

      card.appendChild(portraitWrap);
      card.appendChild(metaCol);
      container.appendChild(card);
    }
    scheduleHudLayoutSync();
  }

  // ==========================================================================
  // 3. 실시간 HUD 동기화
  // ==========================================================================
  function updateHud() {
    const st = GameEngine.getState();
    if (!st.player || !st.derivedStats) return;

    const availTalentPts = syncTalentHudBadge({
      badgeEl: els.hudBadgeTalent,
      buttonEl: els.btnHudTalent,
      talentState: st.talents,
      player: st.player
    });

    if (PowerSaveManager.isPowerSaveActive()) {
      // OLED 절전 화면: 경량 텍스트만 500ms 주기로 갱신 (월드 캔버스·HUD 재그리기 없음)
      const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (nowPerf - lastPowerSaveRenderAt >= 500) {
        lastPowerSaveRenderAt = nowPerf;
        renderPowerSaveOverlay(st);
      }
      return;
    }

    const triggerLiveModalRefresh = () => {
      if (modalPointerGuard.isInteracting()) {
        modalPointerGuard.deferRender();
        return;
      }
      renderActiveModal();
    };

    if (activeModalType === 'talent' && !talentPanel.isMutating()) {
      const liveSig = talentPanel.getLiveSignature();
      if (liveSig && liveSig !== lastTalentModalSignature) {
        triggerLiveModalRefresh();
      }
    }
    if (activeModalType === 'skills') {
      const liveSkillSig = skillBookPanel.getLiveSignature();
      if (liveSkillSig && liveSkillSig !== lastSkillBookModalSignature) {
        triggerLiveModalRefresh();
      }
    }
    if (activeModalType === 'forge' && forgeModeTab === 'craft' && !craftingPanel.isBusy()) {
      const liveCraftSig = craftingPanel.getLiveSignature();
      if (liveCraftSig && liveCraftSig !== lastCraftModalSignature) {
        triggerLiveModalRefresh();
      }
    }
    if (activeModalType === 'companion' && !companionPanel.isBusy()) {
      const liveCompSig = companionPanel.getLiveSignature();
      if (liveCompSig && liveCompSig !== lastCompanionModalSignature) {
        triggerLiveModalRefresh();
      }
    }
    if (activeModalType === 'tacticalform') {
      const liveTfSig = tacticalFormPanel.getLiveSignature();
      if (liveTfSig && liveTfSig !== lastTacticalFormModalSignature) {
        triggerLiveModalRefresh();
      } else {
        tacticalFormPanel.patchLiveValues(els.modalBodyContent);
      }
    }
    const isAncientRelicActiveView =
      activeModalType === 'ancientrelic' ||
      (activeModalType === 'equipment' && equipModeTab === 'awakening') ||
      (activeModalType === 'forge' && forgeModeTab === 'awakening');
    if (isAncientRelicActiveView && !ancientRelicPanel.isBusy()) {
      const liveArSig = ancientRelicPanel.getLiveSignature();
      if (liveArSig && liveArSig !== lastAncientRelicModalSignature) {
        triggerLiveModalRefresh();
      } else {
        ancientRelicPanel.patchLiveValues(els.modalBodyContent);
      }
    }
    if (activeModalType === 'abyssrift' && !abyssRiftPanel.isBusy()) {
      const liveArrSig = abyssRiftPanel.getLiveSignature();
      if (liveArrSig && liveArrSig !== lastAbyssRiftModalSignature) {
        triggerLiveModalRefresh();
      } else {
        abyssRiftPanel.patchLiveValues(els.modalBodyContent);
      }
    }
    if (activeModalType === 'worldboss' && !worldBossPanel.isBusy()) {
      const liveWbSig = worldBossPanel.getLiveSignature();
      if (liveWbSig && liveWbSig !== lastWorldBossModalSignature) {
        triggerLiveModalRefresh();
      } else {
        worldBossPanel.patchLiveValues(els.modalBodyContent);
      }
    }
    if (activeModalType === 'sanctuarysiege' && !sanctuarySiegePanel.isBusy()) {
      const liveSsSig = sanctuarySiegePanel.getLiveSignature();
      if (liveSsSig && liveSsSig !== lastSanctuarySiegeModalSignature) {
        triggerLiveModalRefresh();
      } else {
        sanctuarySiegePanel.patchLiveValues(els.modalBodyContent);
      }
    }

    const p = st.player;
    const d = st.derivedStats;
    const a = st.actorState;

    // 프로필 아바타 (절차적 4클래스 고유 다크 판타지 초상화 또는 변신 초상화)
    const isPolyActive = Boolean(p.polymorph?.activeId && p.polymorph.remainSec > 0);
    const avatarKey = isPolyActive ? `poly_${p.polymorph.activeId}` : `portrait_${p.classId}`;
    if (avatarKey !== lastAvatarSpriteKey) {
      if (!isPolyActive && typeof SpriteBank.drawClassPortrait === 'function') {
        SpriteBank.drawClassPortrait(els.profileAvatarCanvas, p.classId);
      } else {
        drawAtlasPortraitOrFallback(
          els.profileAvatarCanvas,
          isPolyActive ? 'polymorph' : p.classId,
          isPolyActive ? `poly_${p.polymorph.activeId}` : p.classId
        );
      }
      lastAvatarSpriteKey = avatarKey;
    }

    const safeHeroLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(p.level) || 1)));
    const heroTrans = resolveTranscendenceRank(safeHeroLv, p.ancientRelic ?? p.ancient_relic);
    els.hudLevelBadge.textContent = heroTrans.active
      ? `Lv.${safeHeroLv} ${heroTrans.badgeText}`
      : `Lv.${safeHeroLv}`;
    els.hudLevelBadge.classList.toggle('is-max', isMaxLevel(safeHeroLv));
    els.hudNickname.textContent = p.nickname;
    els.hudClassName.textContent = p.className;
    if (els.orbHeroIdentity) {
      els.orbHeroIdentity.textContent = `${heroTrans.fullLabel} ${p.className}`;
    }
    if (els.hudSanctuaryHolderBadge) {
      const isHolder = Boolean(
        st.social?.isSanctuaryHolder || st.social?.guild?.is_sanctuary_holder
      );
      els.hudSanctuaryHolderBadge.classList.toggle('hidden', !isHolder);
    }
    const isGm = isGmCharacter(p);
    if (els.hudGmConsoleBtn) {
      els.hudGmConsoleBtn.classList.toggle('hidden', !isGm);
      if (isGm) {
        const gmSt = GameEngine.getGmState?.();
        const flags = [];
        if (gmSt?.godMode) flags.push('무적');
        if ((gmSt?.damageMultiplier || 1) > 1) flags.push(`${gmSt.damageMultiplier}x`);
        const isPortraitHud = document.documentElement?.dataset?.layoutMode === 'portrait';
        els.hudGmConsoleBtn.textContent =
          flags.length > 0
            ? `👑GM·${flags.join(' ')}`
            : isPortraitHud
              ? '👑GM'
              : '👑 GM 콘솔';
      }
    }
    if (els.btnPopoverGmConsole) {
      els.btnPopoverGmConsole.classList.toggle('hidden', !isGm);
    }
    renderTopLeftPartyFrames(st);

    // 성향치 5단계 (고결한 질서 850~1000 / 질서 700~849 / 중립 300~699 / 혼돈 150~299 / 심연의 혼돈 0~149)
    const align = clampAlignment(p.alignment ?? st.social?.alignmentScore ?? 500);
    const alignTier = getAlignmentTier(align);
    const alignInfo = getAlignmentEffectSummary(align, safeHeroLv);
    els.hudAlignment.className = `alignment-tag ${alignTier} grade-${alignInfo.grade}`;
    els.hudAlignment.textContent = `${alignInfo.label} ${align.toLocaleString()}`;
    const pkCnt = Math.max(0, Math.floor(Number(st.social?.pkCount || 0)));
    const lawCnt = Math.max(0, Math.floor(Number(st.social?.lawfulKills || 0)));
    els.hudAlignment.title =
      `[${alignInfo.label} · ${align}점] 사망 페널티 ${alignInfo.deathExpLossPct}% · 물약 +${alignInfo.potionHealBonusPct}% · 대인 +${alignInfo.pvpDamageBonusPct}% · 상점 할증 +${alignInfo.shopSurchargePct}% · PK ${pkCnt} / 정당집행 ${lawCnt}`;
    els.hudAcStat.textContent = `방어 ${d.def}`;
    updateSocialNotificationBadges(st.social || null);

    if (els.hudShackleBadge) {
      const shackleRem = Math.max(0, Number(a?.sanctuaryShackleTimer || 0));
      if (shackleRem > 0) {
        els.hudShackleBadge.classList.remove('hidden');
        els.hudShackleBadge.textContent = `⛓ 성소 속박 ${Math.ceil(shackleRem)}s`;
      } else {
        els.hudShackleBadge.classList.add('hidden');
      }
    }
    if (els.hudCompanionBadge) {
      const compSt = st.companion || GameEngine.getCompanionState?.() || null;
      if (compSt?.isSummoned && compSt.activeCompanion) {
        els.hudCompanionBadge.classList.remove('hidden');
        els.hudCompanionBadge.classList.add('is-summoned');
        els.hudCompanionBadge.classList.remove('is-standby');
        els.hudCompanionBadge.textContent = `🐾 ${compSt.activeCompanion.shortName || compSt.activeCompanion.name} ${Math.ceil(compSt.summonRemainingSec)}s`;
      } else if (compSt?.activeCompanion) {
        els.hudCompanionBadge.classList.remove('hidden');
        els.hudCompanionBadge.classList.remove('is-summoned');
        els.hudCompanionBadge.classList.add('is-standby');
        els.hudCompanionBadge.textContent = `🐾 ${compSt.activeCompanion.shortName || compSt.activeCompanion.name} 대기`;
      } else {
        els.hudCompanionBadge.classList.add('hidden');
      }
    }
    if (els.hudAtonementBtn) {
      const onSanctuary = p.mapId === 'whisper_isle' || p.mapId === 'village';
      if (onSanctuary && alignInfo.canAtoneInSanctuary) {
        els.hudAtonementBtn.classList.remove('hidden');
      } else {
        els.hudAtonementBtn.classList.add('hidden');
      }
    }

    // HP / MP 바 및 하단 좌우 유리 오브(Orb) 수위·위기 맥동
    const hpCur = Math.ceil(p.hp);
    const mpCur = Math.floor(p.mp);
    const hpOrb = computeOrbVitalMetrics({ cur: hpCur, max: d.maxHp });
    const mpOrb = computeOrbVitalMetrics({ cur: mpCur, max: d.maxMp });
    const hpPct = hpOrb.pct;
    const mpPct = mpOrb.pct;

    els.topHpFill.style.width = `${hpPct}%`;
    els.topHpText.textContent = `${hpCur.toLocaleString()} / ${d.maxHp.toLocaleString()}`;
    els.topMpFill.style.width = `${mpPct}%`;
    els.topMpText.textContent = `${mpCur.toLocaleString()} / ${d.maxMp.toLocaleString()}`;

    els.orbHpFill.style.height = hpOrb.heightCss;
    els.orbMpFill.style.height = mpOrb.heightCss;
    if (els.orbHpVessel) {
      els.orbHpVessel.classList.toggle('is-crisis', hpOrb.isCrisis);
    }
    els.hudHpBarFill.style.width = `${hpPct}%`;
    els.hudHpBarText.textContent = `[HP ${hpCur.toLocaleString()}/${d.maxHp.toLocaleString()}]`;
    els.hudMpBarFill.style.width = `${mpPct}%`;
    els.hudMpBarText.textContent = `[MP ${mpCur.toLocaleString()}/${d.maxMp.toLocaleString()}]`;

    // 경험치 바 (얇고 선명한 황금빛 수평 게이지 + 중앙 {expPct.toFixed(1)}% 텍스트)
    const atMaxHeroLv = isMaxLevel(safeHeroLv);
    els.hudExpText.classList.toggle('is-max', atMaxHeroLv);
    if (atMaxHeroLv) {
      const arSnap = sanitizeAncientRelicState(p.ancientRelic ?? p.ancient_relic);
      els.hudExpFill.style.width = '100%';
      els.hudExpText.textContent =
        arSnap.availableExp > 0
          ? `100.0% (MAX · 유물 EXP +${formatCompactOverflowExp(arSnap.availableExp)})`
          : '100.0% (MAX)';
    } else {
      const expNeeded = Math.max(1, GameData.getExpNeeded(safeHeroLv));
      const curExp = Math.max(0, Math.floor(Number(p.exp) || 0));
      const expPct = Math.max(0, Math.min(100, (curExp / expNeeded) * 100));
      els.hudExpFill.style.width = `${expPct}%`;
      els.hudExpText.textContent = `${expPct.toFixed(1)}%`;
    }

    renderLegendaryCooldownBadge(st.legendaryCooldown || null);

    // 뎅 & 좌상단 뎅 하단 가용 포인트(만렙 초과 EXP / 미사용 특성 PT) & 버프 배지
    els.hudGoldText.textContent = Math.floor(p.cur ?? p.gold ?? 0).toLocaleString();
    if (els.btnHudAvailPoints && els.hudAvailPointsValue) {
      const arHudSnap = sanitizeAncientRelicState(p.ancientRelic ?? p.ancient_relic);
      const availVm = resolveHudAvailablePointsModel({
        level: safeHeroLv,
        maxLevel: MAX_LEVEL,
        overflowAvailableExp: arHudSnap.availableExp,
        overflowEarnedExp: arHudSnap.earnedExp,
        talentAvailablePoints: availTalentPts
      });
      if (els.hudAvailPointsIcon) els.hudAvailPointsIcon.textContent = availVm.icon;
      if (els.hudAvailPointsLabel) els.hudAvailPointsLabel.textContent = availVm.label;
      els.hudAvailPointsValue.textContent = availVm.valueText;
      if (els.hudAvailPointsUnit) els.hudAvailPointsUnit.textContent = availVm.unitText;
      els.btnHudAvailPoints.title = availVm.title;
      els.btnHudAvailPoints.setAttribute('data-target-modal', availVm.targetModal);
      els.btnHudAvailPoints.classList.toggle('has-points', availVm.hasPoints);
      if (els.btnHudTalentSubBadge) {
        els.btnHudTalentSubBadge.textContent = availVm.talentBadgeText;
        els.btnHudTalentSubBadge.classList.toggle('hidden', !availVm.hasTalentSubBadge);
      }
    }
    if (d.activePoly && p.polymorph.remainSec > 0) {
      els.hudPolyBadge.classList.remove('hidden');
      els.hudPolyBadge.textContent = `${d.activePoly.badgeText} ${Math.ceil(p.polymorph.remainSec)}s`;
    } else {
      els.hudPolyBadge.classList.add('hidden');
    }

    if (p.buffs?.hasteRemainSec > 0) {
      els.hudHasteBadge.classList.remove('hidden');
      els.hudHasteBadge.textContent = `가속 ${Math.ceil(p.buffs.hasteRemainSec)}s`;
    } else {
      els.hudHasteBadge.classList.add('hidden');
    }

    // Phase C10 & C27: 1단 가속 · 2단 가속 · 전술 형상(MM:SS) 좌상단 통합 버프창 동기화
    const s1RemSec = Math.max(0, Number(p.buffs?.hasteStage1RemainSec) || 0);
    const s2RemSec = Math.max(0, Number(p.buffs?.hasteStage2RemainSec) || 0);
    const tfRemSec = Math.max(0, Number(p.buffs?.tacticalFormRemainSec) || 0);
    const activeTfSpec = d.activeTacticalForm || null;
    if (els.orbBuffStage1Badge && els.orbBuffStage1Text) {
      if (s1RemSec > 0) {
        els.orbBuffStage1Badge.classList.remove('hidden');
        els.orbBuffStage1Text.textContent = `1단 가속 ${formatTempoDurationMmSs(s1RemSec)}`;
      } else {
        els.orbBuffStage1Badge.classList.add('hidden');
      }
    }
    if (els.orbBuffStage2Badge && els.orbBuffStage2Text) {
      if (s2RemSec > 0) {
        const s2Tpl = GameData.ITEMS?.[p.buffs?.hasteStage2ItemId] || null;
        els.orbBuffStage2Badge.classList.remove('hidden');
        els.orbBuffStage2Badge.title = s2Tpl ? `${s2Tpl.name} (${s2Tpl.desc})` : '클래스 전용 2단 가속';
        els.orbBuffStage2Text.textContent = `2단 가속 ${formatTempoDurationMmSs(s2RemSec)}`;
      } else {
        els.orbBuffStage2Badge.classList.add('hidden');
      }
    }
    if (els.hudTacticalFormBadge) {
      if (tfRemSec > 0 && activeTfSpec) {
        els.hudTacticalFormBadge.classList.remove('hidden');
        els.hudTacticalFormBadge.textContent = `⚜ ${activeTfSpec.name} ${formatTempoDurationMmSs(tfRemSec)}`;
      } else {
        els.hudTacticalFormBadge.classList.add('hidden');
      }
    }

    if (els.hudCounterBadge) {
      if (shouldShowTopLeftBuffBadge('hudCounterBadge') && (p.buffs?.counterStanceRemainSec || 0) > 0) {
        els.hudCounterBadge.classList.remove('hidden');
        els.hudCounterBadge.textContent = `반격 ${Math.ceil(p.buffs.counterStanceRemainSec)}s`;
      } else {
        els.hudCounterBadge.classList.add('hidden');
      }
    }

    if (els.hudIronwallBadge) {
      if (shouldShowTopLeftBuffBadge('hudIronwallBadge') && (p.buffs?.ironwallRoarRemainSec || 0) > 0) {
        els.hudIronwallBadge.classList.remove('hidden');
        els.hudIronwallBadge.textContent = `철벽 ${Math.ceil(p.buffs.ironwallRoarRemainSec)}s`;
      } else {
        els.hudIronwallBadge.classList.add('hidden');
      }
    }

    if (els.hudEvasionBadge) {
      if (shouldShowTopLeftBuffBadge('hudEvasionBadge') && (p.buffs?.shadowEvasionRemainSec || 0) > 0) {
        els.hudEvasionBadge.classList.remove('hidden');
        els.hudEvasionBadge.textContent = `회피 ${Math.ceil(p.buffs.shadowEvasionRemainSec)}s`;
      } else {
        els.hudEvasionBadge.classList.add('hidden');
      }
    }

    if (els.hudAbyssFangBadge) {
      if (shouldShowTopLeftBuffBadge('hudAbyssFangBadge') && (p.buffs?.abyssFangRemainSec || 0) > 0) {
        els.hudAbyssFangBadge.classList.remove('hidden');
        els.hudAbyssFangBadge.textContent = `송곳니 ${Math.ceil(p.buffs.abyssFangRemainSec)}s`;
      } else {
        els.hudAbyssFangBadge.classList.add('hidden');
      }
    }

    if (els.hudGaleBadge) {
      if (shouldShowTopLeftBuffBadge('hudGaleBadge') && (p.buffs?.galeBowRemainSec || 0) > 0) {
        els.hudGaleBadge.classList.remove('hidden');
        els.hudGaleBadge.textContent = `질풍 ${Math.ceil(p.buffs.galeBowRemainSec)}s`;
      } else {
        els.hudGaleBadge.classList.add('hidden');
      }
    }

    if (els.hudShieldBadge) {
      if (shouldShowTopLeftBuffBadge('hudShieldBadge') && (p.buffs?.manaShieldRemainSec || 0) > 0) {
        els.hudShieldBadge.classList.remove('hidden');
        els.hudShieldBadge.textContent = `보호막 ${Math.ceil(p.buffs.manaShieldRemainSec)}s`;
      } else {
        els.hudShieldBadge.classList.add('hidden');
      }
    }

    // [G3-1] 이종 직업 파티 시너지 HUD 배지 (공격력 +0%~+9% 요약, 상세는 툴팁·파티 패널)
    if (els.hudPartySynergyBadge) {
      const syn = st.partySynergy;
      if (syn?.active) {
        const sum = formatPartySynergySummary(syn);
        els.hudPartySynergyBadge.classList.remove('hidden');
        els.hudPartySynergyBadge.textContent = `파티 ${sum.bonusText}`;
        els.hudPartySynergyBadge.title = sum.line;
      } else {
        els.hudPartySynergyBadge.classList.add('hidden');
      }
    }

    if (els.hudBasicReplaceBadge) {
      if (shouldShowTopLeftBuffBadge('hudBasicReplaceBadge')) {
        const basicStatus = resolveBasicReplaceHudStatus({
          cls: GameData.CLASSES[p.classId],
          player: p,
          derivedStats: d
        });
        if (basicStatus?.visible) {
          els.hudBasicReplaceBadge.classList.remove('hidden');
          els.hudBasicReplaceBadge.textContent = basicStatus.shortLabel;
          els.hudBasicReplaceBadge.title = `${basicStatus.detailText} (클릭해 스킬창 열기)`;
          els.hudBasicReplaceBadge.classList.toggle('is-active', basicStatus.mode === 'active');
          els.hudBasicReplaceBadge.classList.toggle('is-fallback', basicStatus.mode === 'fallback');
          els.hudBasicReplaceBadge.classList.toggle('is-off', basicStatus.mode === 'off');
        } else {
          els.hudBasicReplaceBadge.classList.add('hidden');
        }
      } else {
        els.hudBasicReplaceBadge.classList.add('hidden');
      }
    }

    if (els.topLeftBuffWindow && els.topLeftBuffList) {
      const wasBuffWinHidden = els.topLeftBuffWindow.classList.contains('hidden');
      const hasVisibleBuff = Array.from(els.topLeftBuffList.children).some(
        (child) => !child.classList.contains('hidden')
      );
      els.topLeftBuffWindow.classList.toggle('hidden', !hasVisibleBuff);
      if (wasBuffWinHidden !== !hasVisibleBuff) {
        scheduleHudLayoutSync();
      }
    }

    const worldClock = st.worldClock || DEFAULT_DAY_WORLD_CLOCK;
    if (els.hudWorldClockBadge) {
      const phaseId = worldClock.phaseId || 'day';
      const badgeText = formatWorldClockHudBadge(worldClock);
      els.hudWorldClockBadge.textContent = badgeText;
      els.hudWorldClockBadge.className = `world-clock-badge phase-${phaseId}`;
      els.hudWorldClockBadge.title = `월드 시간대: ${badgeText}${
        phaseId === 'night' ? ' (야간 언데드 폭주 · 처치 보상 +15% · 정화의 장비 언데드 피해 유효)' : ''
      }`;
    }

    // 미니맵 지역명 및 실시간 동접 인원 배지 표시 (보스 미존재 안전파밍 사냥터 가드 포함)
    const map = GameData.MAPS[p.mapId];
    if (p.classId) {
      SoundEngine.setPlayerClass?.(p.classId);
    }
    if (map) {
      const nextBgmTheme = map.isSafeZone ? 'town' : st.bossAlive ? 'boss' : 'field';
      SoundEngine.playBgm?.(nextBgmTheme);
    }
    if (map) {
      const mapHasBoss = Boolean(
        !map.isSafeZone &&
          map.hasBoss !== false &&
          map.bossMonsterId &&
          Number(map.killsForBoss) > 0
      );
      const locInfo = formatMinimapLocationLabel({
        mapName:
          map.isProofTower && st.proofTowerRun?.active
            ? st.proofTowerRun.isDeepStage
              ? `증명의 탑 심층 ${st.proofTowerRun.stage}단계`
              : `증명의 탑 ${st.proofTowerRun.stage}단계`
            : map.isAbyssRift && st.sanctuarySiegeRun?.active
              ? st.sanctuarySiegeRun.mode === 'undercroft'
                ? `성소 지하 비밀 던전 ${st.sanctuarySiegeRun.floor}층`
                : `성소 방어전 · ${st.sanctuarySiegeRun.targetName}`
              : map.isAbyssRift && st.worldBossRun?.active
                ? `월드 보스 강습 · ${st.worldBossRun.bossName}`
              : map.isAbyssRift && st.abyssRiftRun?.active
                ? `심연의 균열 ${st.abyssRiftRun.tier}티어`
                : map.name,
        x: p.x,
        y: p.y
      });
      els.minimapZoneName.textContent = locInfo.mapName;
      if (map.isSafeZone) {
        els.minimapZoneName.className = 'zone-title safe';
      } else if (!mapHasBoss) {
        els.minimapZoneName.className = 'zone-title farming';
      } else {
        els.minimapZoneName.className = 'zone-title danger';
      }
      els.minimapZoneName.title = '클릭하여 사냥터 · 지역 이동 창 열기';
      if (els.minimapCoordText) {
        els.minimapCoordText.textContent = locInfo.coordText;
      }

      if (els.hudOnlineBadge) {
        const onlineCnt = Math.max(1, Number(st.onlineCount || 1));
        const sameMapPeers = Number(st.remoteOnMapCount || 0);
        els.hudOnlineBadge.textContent =
          sameMapPeers > 0
            ? `🟢 접속 ${onlineCnt} / ${WORLD_MAX_CAPACITY}명 (${sameMapPeers}명 동행)`
            : `🟢 접속 ${onlineCnt} / ${WORLD_MAX_CAPACITY}명`;
      }

      // 필드 보스 강림 게이지 (보스 없는 안전파밍 사냥터 및 보스 직접 타겟팅 시 숨김)
      const isBossTargeted = Boolean(
        a.targetMonster && a.targetMonster.hp > 0 && a.targetMonster.tpl?.isBoss
      );
      if (!map.isSafeZone && mapHasBoss && !isBossTargeted) {
        const bossName = GameData.MONSTERS[map.bossMonsterId]?.name || '잿불왕 무덤군주';
        els.bossGaugeBar.classList.remove('hidden');
        if (st.bossAlive) {
          els.bossGaugeText.textContent = `🔥 필드 보스 [${bossName}] 출현 중!`;
        } else {
          els.bossGaugeText.textContent = `☠ ${bossName} 강림까지: ${st.forestBossKillGauge} / ${map.killsForBoss}`;
        }
      } else {
        els.bossGaugeBar.classList.add('hidden');
      }
    } else {
      els.bossGaugeBar.classList.add('hidden');
    }

    // 증명의 탑 실시간 타임어택 HUD 바
    if (els.proofTowerHudBar) {
      const ptRun = st.proofTowerRun;
      if (ptRun && ptRun.active && p.mapId === 'proof_tower') {
        const aliveCnt = (st.monsters || []).filter((m) => m && m.hp > 0).length;
        const waveText =
          ptRun.wave >= 2
            ? `웨이브 2/2 · 수문장 [${ptRun.wardenName || '수문장'}]`
            : `웨이브 1/2 · 전위대 잔여 ${aliveCnt}체`;
        const remSec = Math.max(0, Number(ptRun.remainSec || 0));
        els.proofTowerHudBar.classList.remove('hidden');
        els.proofTowerHudBar.classList.toggle('is-urgent', remSec <= 15);
        if (els.proofTowerHudText) {
          const seasonBadge =
            ptRun.isDeepStage && ptRun.activeSeason
              ? ` · 🌪${ptRun.activeSeason.shortName || ptRun.activeSeason.name}`
              : '';
          els.proofTowerHudText.textContent = `🗼 증명의 탑 ${ptRun.isDeepStage ? '심층 ' : ''}${ptRun.stage}단계${seasonBadge} (${waveText})`;
        }
        if (els.proofTowerTimerText) {
          els.proofTowerTimerText.textContent = `⏱ ${remSec.toFixed(1)}초`;
        }
      } else {
        els.proofTowerHudBar.classList.add('hidden');
      }
    }

    // 심연의 균열 토벌전 실시간 3웨이브 레이드 HUD 바
    if (els.abyssRiftHudBar) {
      const arRun = st.abyssRiftRun;
      if (arRun && arRun.active && p.mapId === 'abyss_rift') {
        const aliveCnt = (st.monsters || []).filter((m) => m && m.hp > 0).length;
        const waveText =
          arRun.wave >= 3
            ? `웨이브 3/3 · 보스 [${arRun.bossName || '대균열주'}]`
            : arRun.wave === 2
              ? `웨이브 2/3 · 수호장 [${arRun.wardenName || '수호장'}]`
              : `웨이브 1/3 · 선봉 잔여 ${aliveCnt}체`;
        const remSec = Math.max(0, Number(arRun.remainSec || 0));
        els.abyssRiftHudBar.classList.remove('hidden');
        els.abyssRiftHudBar.classList.toggle('is-urgent', remSec <= 20);
        if (els.abyssRiftHudText) {
          els.abyssRiftHudText.textContent = `🌋 심연의 균열 ${arRun.tier}티어 · ${waveText}`;
        }
        if (els.abyssRiftTimerText) {
          els.abyssRiftTimerText.textContent = `⏱ ${remSec.toFixed(1)}초`;
        }
      } else {
        els.abyssRiftHudBar.classList.add('hidden');
      }
    }

    // 월드 보스 강습 실시간 HUD 바 (누적 피해 · 보스 잔여 체력 · 남은 시간)
    if (els.worldBossHudBar) {
      const wbRun = st.worldBossRun;
      if (wbRun && wbRun.active && p.mapId === 'abyss_rift') {
        const remSec = Math.max(0, Number(wbRun.remainSec || 0));
        els.worldBossHudBar.classList.remove('hidden');
        els.worldBossHudBar.classList.toggle('is-urgent', remSec <= 15);
        if (els.worldBossHudText) {
          els.worldBossHudText.textContent = `🐉 월드 보스 강습 · ${wbRun.bossName || '월드 보스'} · 누적 피해 ${Math.floor(Number(wbRun.damage || 0)).toLocaleString()} (보스 HP ${Math.max(0, Number(wbRun.bossHpPct ?? 100))}%)`;
        }
        if (els.worldBossTimerText) {
          els.worldBossTimerText.textContent = `⏱ ${remSec.toFixed(1)}초`;
        }
      } else {
        els.worldBossHudBar.classList.add('hidden');
      }
    }

    // 결의단 성소 방어전 · 성소 지하 비밀 던전 실시간 HUD 바
    if (els.sanctuarySiegeHudBar) {
      const ssRun = st.sanctuarySiegeRun;
      if (ssRun && ssRun.active && p.mapId === 'abyss_rift') {
        const remSec = Math.max(0, Number(ssRun.remainSec || 0));
        els.sanctuarySiegeHudBar.classList.remove('hidden');
        els.sanctuarySiegeHudBar.classList.toggle('is-urgent', remSec <= 15);
        if (els.sanctuarySiegeHudText) {
          els.sanctuarySiegeHudText.textContent =
            ssRun.mode === 'undercroft'
              ? `🕯 성소 지하 던전 ${ssRun.floor}층 · ${ssRun.targetName || '수문장'} (HP ${Math.max(0, Number(ssRun.bossHpPct ?? 100))}%)`
              : `⚜ 성소 방어전 · ${ssRun.targetName || '습격대장'} · 누적 피해 ${Math.floor(Number(ssRun.damage || 0)).toLocaleString()} (HP ${Math.max(0, Number(ssRun.bossHpPct ?? 100))}%)`;
        }
        if (els.sanctuarySiegeTimerText) {
          els.sanctuarySiegeTimerText.textContent = `⏱ ${remSec.toFixed(1)}초`;
        }
      } else {
        els.sanctuarySiegeHudBar.classList.add('hidden');
      }
    }

    // 상단 타겟 몬스터 정보 바
    if (a.targetMonster && a.targetMonster.hp > 0) {
      const m = a.targetMonster;
      els.targetHudBar.classList.remove('hidden');
      els.targetHudBar.classList.toggle('boss-target', !!m.tpl.isBoss);
      els.targetNameText.textContent = m.tpl.isBoss ? `☠ ${m.tpl.name}` : `Lv.${m.tpl.level} ${m.tpl.name}`;
      if (m.stunTimer > 0) {
        els.targetStatusBadge.classList.remove('hidden');
        els.targetStatusBadge.textContent = `기절 ${m.stunTimer.toFixed(1)}s`;
      } else {
        els.targetStatusBadge.classList.add('hidden');
      }
      if (els.targetTagRow) {
        const tagBadges = buildTargetTagBadgesModel({
          tags: m.tpl?.tags || m.tags || [],
          phaseId: worldClock.phaseId || 'day',
          inSafeZone: Boolean(map?.isSafeZone)
        });
        if (tagBadges.length > 0) {
          els.targetTagRow.classList.remove('hidden');
          els.targetTagRow.innerHTML = tagBadges
            .map(
              (b) =>
                `<span class="${escapeHtml(b.className)}" data-target-tag="${escapeHtml(b.key)}">${escapeHtml(b.text)}</span>`
            )
            .join('');
        } else {
          els.targetTagRow.innerHTML = '';
          els.targetTagRow.classList.add('hidden');
        }
      }
      const mPct = Math.max(0, Math.min(100, (m.hp / m.maxHp) * 100));
      els.targetHpFill.style.width = `${mPct}%`;
      els.targetHpValue.textContent = `${m.hp} / ${m.maxHp}`;
    } else {
      els.targetHudBar.classList.add('hidden');
      if (els.targetTagRow) {
        els.targetTagRow.innerHTML = '';
        els.targetTagRow.classList.add('hidden');
      }
    }

    // AUTO 버튼 및 자동버프(초록물약·변신서) 컴팩트 토글 상태 동기화
    els.btnAutoToggle.classList.toggle('active', a.autoHunt);
    els.autoStateLabel.textContent = a.autoHunt ? 'ON' : 'OFF';

    const autoGreenOn = Boolean(p.autoSettings?.autoGreenPotion);
    const autoFormOn = Boolean(p.autoSettings?.autoTacticalForm);
    const greenStock = Math.max(0, Math.floor(Number(p.consumables?.haste_potion || 0)));
    const formScrollStock =
      Math.max(0, Math.floor(Number(p.consumables?.form_imprint_scroll || 0))) +
      Math.max(0, Math.floor(Number(p.consumables?.poly_scroll || 0)));

    if (els.btnAutoGreenToggle) {
      const greenWaiting = autoGreenOn && greenStock <= 0 && !(p.buffs?.hasteRemainSec > 0);
      els.btnAutoGreenToggle.classList.toggle('active', autoGreenOn);
      els.btnAutoGreenToggle.classList.toggle('waiting', greenWaiting);
      els.btnAutoGreenToggle.setAttribute('aria-pressed', autoGreenOn ? 'true' : 'false');
      const greenIcoEl = els.btnAutoGreenToggle.querySelector('.ab-ico');
      if (greenIcoEl) {
        mountPixelIconInElement(
          greenIcoEl,
          autoGreenOn ? 'ui_auto_green_on' : 'ui_auto_green_off',
          12
        );
      }
      if (els.autoGreenStateLabel) {
        els.autoGreenStateLabel.textContent = !autoGreenOn ? 'OFF' : greenWaiting ? '0대기' : 'AUTO';
      }
      els.btnAutoGreenToggle.title = `초록물약 자동사용 ${autoGreenOn ? 'ON' : 'OFF'} (보유 ${greenStock}개)`;
    }

    if (els.btnAutoPolyToggle) {
      const formRemOn = Number(p.buffs?.tacticalFormRemainSec || 0) > 0;
      const formWaiting = autoFormOn && formScrollStock <= 0 && !formRemOn;
      const tfSnap = GameEngine.getTacticalFormState?.();
      const targetFormName =
        tfSnap?.resolvedTargetForm?.name ||
        tfSnap?.highestUnlockedForm?.name ||
        '전술 형상';
      els.btnAutoPolyToggle.classList.toggle('active', autoFormOn);
      els.btnAutoPolyToggle.classList.toggle('waiting', formWaiting);
      els.btnAutoPolyToggle.setAttribute('aria-pressed', autoFormOn ? 'true' : 'false');
      const polyIcoEl = els.btnAutoPolyToggle.querySelector('.ab-ico');
      if (polyIcoEl) {
        mountPixelIconInElement(
          polyIcoEl,
          autoFormOn ? 'ui_auto_poly_on' : 'ui_auto_poly_off',
          12
        );
      }
      if (els.autoPolyStateLabel) {
        els.autoPolyStateLabel.textContent = !autoFormOn ? 'OFF' : formWaiting ? '0대기' : 'AUTO';
      }
      els.btnAutoPolyToggle.title = `전술 형상 자동변신 ${autoFormOn ? `ON (${targetFormName})` : 'OFF'} (보유 서판 ${formScrollStock}장)`;
    }

    const qs7El = els.quickslotsBar?.querySelector('.quickslot[data-item-id="haste_potion"]');
    const qs7AutoTag = document.getElementById('qsAuto_7');
    if (qs7El) {
      const greenWait = autoGreenOn && greenStock <= 0 && !(p.buffs?.hasteRemainSec > 0);
      qs7El.classList.toggle('auto-buff-on', autoGreenOn);
      qs7El.classList.toggle('waiting', greenWait);
    }
    if (qs7AutoTag) {
      qs7AutoTag.classList.toggle('hidden', !autoGreenOn);
    }

    // 퀵슬롯 1~8 수량 & 쿨타임 갱신 (3번 도약서 / 4번 귀환서는 보유 주문서 우선 자동 전환)
    const leapSlotMeta = resolveMovementQuickslotMeta(p.consumables, 'leap');
    const retSlotMeta = resolveMovementQuickslotMeta(p.consumables, 'return');
    const syncMoveQuickslotDom = (slotNum, meta) => {
      const slotEl = els.quickslotsBar?.querySelector(`.quickslot[data-slot-key="${slotNum}"]`);
      if (!slotEl || slotEl.dataset.itemId === meta.id) return;
      slotEl.dataset.itemId = meta.id;
      slotEl.title = meta.titleText;
      const lblEl = slotEl.querySelector('.qs-name');
      if (lblEl) lblEl.textContent = meta.label;
      const cvsEl = slotEl.querySelector('canvas');
      if (cvsEl) drawUiIconToCanvas(cvsEl, meta.icon);
    };
    syncMoveQuickslotDom(3, leapSlotMeta);
    syncMoveQuickslotDom(4, retSlotMeta);

    const slotIds = [
      'red_potion',
      'conc_potion',
      leapSlotMeta.id,
      retSlotMeta.id,
      'weapon_scroll',
      'armor_scroll',
      'haste_potion'
    ];
    slotIds.forEach((itemId, idx) => {
      const num = idx + 1;
      const cnt =
        num === 3
          ? getUnifiedScrollStock(p.consumables, 'leap')
          : num === 4
            ? getUnifiedScrollStock(p.consumables, 'return')
            : p.consumables[itemId] || 0;
      const el = document.getElementById(`qsCount_${num}`);
      if (el) {
        el.textContent = cnt;
        el.classList.toggle('empty', cnt <= 0);
      }
    });

    const qsCd3 = document.getElementById('qsCd_3');
    if (qsCd3) {
      const leapCdRem = Math.max(0, Number(a.leapScrollCd) || 0);
      const leapCdPct =
        leapCdRem > 0 ? Math.min(100, (leapCdRem / RANDOM_LEAP_COOLDOWN_SEC) * 100) : 0;
      qsCd3.style.height = `${leapCdPct}%`;
    }
    const qs4AutoTag = document.getElementById('qsAuto_4');
    if (qs4AutoTag) {
      const autoRetOn =
        typeof p.autoSettings?.autoReturnEnabled === 'boolean'
          ? p.autoSettings.autoReturnEnabled
          : p.autoSettings?.autoReturnPct !== 0;
      qs4AutoTag.classList.toggle('hidden', !autoRetOn);
    }

    const cls = GameData.CLASSES[p.classId];
    const currentQuickslotsSig = JSON.stringify([
      p.classId,
      SKILL_QUICKSLOT_HOTKEYS.map((m) => resolveQuickslotSkillId(p.classId, m.index))
    ]);
    if (currentQuickslotsSig !== lastQuickslotsSignature) {
      buildQuickslotsUI(p.classId);
      setupSecondarySkillButton(p.classId);
    }

    const gcdRatio = a.skillGcdTimer > 0 ? (a.skillGcdTimer / 0.3) * 100 : 0;
    const getLiveSkillCd = (sid) => {
      if (!sid) return 0;
      if (sid === cls?.primarySkill?.id) return Math.max(0, Number(a.primarySkillCd) || 0);
      if (sid === cls?.secondarySkill?.id) return Math.max(0, Number(a.secondarySkillCd) || 0);
      return Math.max(0, Number(a.skillCooldowns?.[sid]) || 0);
    };

    SKILL_QUICKSLOT_HOTKEYS.forEach((slotMeta) => {
      const sid = resolveQuickslotSkillId(p.classId, slotMeta.index);
      const sk = sid ? cls?.skillsById?.[sid] || null : null;
      const cdEl = document.getElementById(`qsCd_${slotMeta.slotNum}`);
      const qsSkillAutoEl = document.getElementById(`qsAuto_${slotMeta.slotNum}`);
      if (!sk) {
        if (cdEl) cdEl.style.height = '0%';
        if (qsSkillAutoEl) qsSkillAutoEl.classList.add('hidden');
        return;
      }
      if (qsSkillAutoEl) {
        const roleGroup =
          sk.kind === 'mana_cycle'
            ? 'mana_cycle'
            : SURVIVAL_SKILL_IDS[sid]
              ? 'survival'
              : 'attack';
        const isAutoOn = isSkillAutoEnabled(sid, roleGroup, p.autoSettings || {});
        qsSkillAutoEl.classList.toggle('hidden', !isAutoOn);
      }
      const cdRem = getLiveSkillCd(sid);
      const cdRatio = cdRem > 0 ? (cdRem / Math.max(0.1, Number(sk.cooldown) || 1)) * 100 : 0;
      const ratio = Math.min(100, Math.max(cdRatio, gcdRatio));
      if (cdEl) cdEl.style.height = `${ratio}%`;

      if (slotMeta.index === 1) {
        if (els.subSkillCdOverlay) els.subSkillCdOverlay.style.height = `${ratio}%`;
        const isBuffActive = Boolean(
          (sid === 'counter_stance' && (p.buffs?.counterStanceRemainSec || 0) > 0) ||
            (sid === 'ironwall_roar' && (p.buffs?.ironwallRoarRemainSec || 0) > 0) ||
            (sid === 'shadow_evasion' && (p.buffs?.shadowEvasionRemainSec || 0) > 0) ||
            (sid === 'abyss_fang' && (p.buffs?.abyssFangRemainSec || 0) > 0) ||
            (sid === 'gale_bow' && (p.buffs?.galeBowRemainSec || 0) > 0) ||
            (sid === 'mana_shield' && (p.buffs?.manaShieldRemainSec || 0) > 0)
        );
        els.btnSubSkill?.classList.toggle('buff-active', isBuffActive);
      }
    });
  }

  // ==========================================================================
  // 4. 모달 창 열기 / 닫기 & 인벤토리·두루마리 강화·대장간·변신·상점·창고·랭킹·자동설정
  // ==========================================================================
  function resolveCatalystUiParams(player) {
    const catId = GameData.ENCHANT_RULES?.catalyst?.catalystItemId || 'bound_abyss_crystal';
    const catTpl = GameData.CONSUMABLES?.[catId] || GameData.ITEMS?.[catId] || null;
    return {
      catalystName: catTpl?.name || '결속의 심연 결정',
      catalystCount: Math.max(0, Math.floor(Number(player?.consumables?.[catId] || 0)))
    };
  }

  function setEnchantPendingMode(scrollId) {
    enchantPendingScrollId = scrollId;
    if (scrollId) {
      const tpl = GameData.CONSUMABLES[scrollId];
      const targetKor =
        tpl.enchantTarget === 'weapon' ? '무기' :
        tpl.enchantTarget === 'armor' ? '방어구' : '무기 또는 방어구';
      els.enchantCursorText.textContent = `📜 [${tpl.name}] 강화할 ${targetKor}를 클릭하세요!`;
      els.enchantCursorBanner.classList.remove('hidden');
    } else {
      els.enchantCursorBanner.classList.add('hidden');
    }
  }

  function syncForgeSelectionWithEquippedSlot(player, slotKey = selectedEquipSlot) {
    if (!player || !slotKey) return;
    const eq = player.equipment?.[slotKey];
    if (!eq) return;
    forgeTargetUid = eq.uid;
    const curScroll = GameData.CONSUMABLES?.[forgeScrollId];
    if (!curScroll?.blessed) {
      forgeScrollId = eq.equipCategory === 'weapon' ? 'weapon_scroll' : 'armor_scroll';
    }
  }

  function applyEquipmentModalContext(player, extraParam) {
    if (!extraParam) {
      equipModeTab = 'paperdoll';
      return;
    }
    if (extraParam === 'paperdoll' || extraParam === 'enhance' || extraParam === 'awakening') {
      equipModeTab = extraParam;
      if (extraParam === 'enhance') {
        syncForgeSelectionWithEquippedSlot(player, selectedEquipSlot);
      } else if (extraParam === 'awakening') {
        ancientRelicPanel.openWithContext({ tab: 'awakening', slot: selectedEquipSlot });
      }
      return;
    }
    if (typeof extraParam === 'object') {
      if (typeof extraParam.slot === 'string' && EQUIPMENT_SLOT_ORDER.includes(extraParam.slot)) {
        selectedEquipSlot = extraParam.slot;
      }
      if (
        extraParam.tab === 'paperdoll' ||
        extraParam.tab === 'enhance' ||
        extraParam.tab === 'awakening'
      ) {
        equipModeTab = extraParam.tab;
      }
      if (equipModeTab === 'enhance') {
        syncForgeSelectionWithEquippedSlot(player, selectedEquipSlot);
      } else if (equipModeTab === 'awakening') {
        ancientRelicPanel.openWithContext({
          tab: extraParam.relicTab === 'relic' ? 'relic' : 'awakening',
          slot: selectedEquipSlot
        });
      }
    }
  }

  function openModal(type, extraParam = null) {
    if (type === 'polymorph') {
      type = 'tacticalform';
    }
    const st = GameEngine.getState();
    if (!st.player) return;
    if (type === 'gmconsole' && !isGmCharacter(st.player)) {
      return;
    }

    if (
      type === 'equipment' &&
      activeModalType === 'equipment' &&
      !els.modalBackdrop.classList.contains('hidden') &&
      extraParam
    ) {
      applyEquipmentModalContext(st.player, extraParam);
      lastEnchantFeedback = null;
      resetModalScrollToTop(els.modalBodyContent);
      renderActiveModal();
      return;
    }

    if (
      type === 'forge' &&
      activeModalType === 'forge' &&
      !els.modalBackdrop.classList.contains('hidden') &&
      (extraParam === 'enhance' || extraParam === 'craft' || extraParam === 'awakening') &&
      forgeModeTab !== extraParam
    ) {
      forgeModeTab = extraParam;
      if (forgeModeTab === 'awakening') {
        ancientRelicPanel.openWithContext({ tab: 'awakening', slot: selectedEquipSlot });
      }
      renderActiveModal();
      return;
    }

    if (
      type === 'codex' &&
      activeModalType === 'codex' &&
      !els.modalBackdrop.classList.contains('hidden') &&
      extraParam
    ) {
      dropCodexPanel.openWithContext(extraParam);
      renderActiveModal();
      return;
    }

    if (
      type === 'market' &&
      activeModalType === 'market' &&
      !els.modalBackdrop.classList.contains('hidden') &&
      extraParam
    ) {
      consignmentMarketPanel.openWithContext(extraParam);
      renderActiveModal();
      return;
    }

    if (
      type === 'identifyrange' &&
      activeModalType === 'identifyrange' &&
      !els.modalBackdrop.classList.contains('hidden') &&
      extraParam
    ) {
      identifyRangePanel.openWithContext(extraParam);
      renderActiveModal();
      return;
    }

    if (
      type === 'ancientrelic' &&
      activeModalType === 'ancientrelic' &&
      !els.modalBackdrop.classList.contains('hidden') &&
      extraParam
    ) {
      ancientRelicPanel.openWithContext(extraParam);
      renderActiveModal();
      return;
    }

    if (type !== 'enchant_select' && activeModalType === type && !els.modalBackdrop.classList.contains('hidden')) {
      closeModal();
      return;
    }

    if (type === 'enchant_select') {
      activeModalType = 'inventory';
      lastEnchantFeedback = null;
      setEnchantPendingMode(extraParam);
    } else {
      if (activeModalType === 'talent' && type !== 'talent') {
        talentPanel.close();
      }
      if (activeModalType === 'huntreport' && type !== 'huntreport') {
        huntingReportPanel.close();
      }
      if (activeModalType === 'market' && type !== 'market') {
        consignmentMarketPanel.close();
      }
      if (type === 'equipment') {
        applyEquipmentModalContext(st.player, extraParam);
      }
      if (type === 'forge') {
        if (extraParam === 'craft' || extraParam === 'enhance' || extraParam === 'awakening') {
          forgeModeTab = extraParam;
        }
        if (forgeModeTab === 'awakening') {
          ancientRelicPanel.openWithContext({ tab: 'awakening', slot: selectedEquipSlot });
        }
      }
      if (type === 'codex' && extraParam) {
        dropCodexPanel.openWithContext(extraParam);
      }
      if (type === 'market') {
        consignmentMarketPanel.openWithContext(extraParam);
      }
      if (type === 'prooftower') {
        proofTowerPanel.openWithContext(extraParam);
      }
      if (type === 'abyssrift') {
        abyssRiftPanel.openWithContext(extraParam);
      }
      if (type === 'worldboss') {
        worldBossPanel.openWithContext(extraParam);
      }
      if (type === 'sanctuarysiege') {
        sanctuarySiegePanel.openWithContext(extraParam);
      }
      if (type === 'ancientrelic') {
        ancientRelicPanel.openWithContext(extraParam);
      }
      if (type === 'identifyrange') {
        identifyRangePanel.openWithContext(extraParam);
      }
      if (type === 'gmconsole') {
        gmConsolePanel.openWithContext(extraParam);
      }
      activeModalType = type;
      if (type !== 'inventory') {
        setEnchantPendingMode(null);
      }
    }

    setSettingsPopoverOpen(false);
    els.modalBackdrop.classList.remove('hidden');
    GameEngine.setUiModalState?.(true, activeModalType);
    GameEngine.resetMovementInputs?.({ clearTargets: true });
    if (socialModalPollTimer) {
      clearInterval(socialModalPollTimer);
      socialModalPollTimer = null;
    }
    if (SOCIAL_MODAL_TYPES.has(activeModalType)) {
      socialFeedback = null;
      GameEngine.refreshSocialState?.({ silent: true }).then(() => {
        if (SOCIAL_MODAL_TYPES.has(activeModalType) && !socialUiBusy) {
          const focusedTag = document.activeElement?.tagName;
          const typingInsideModal =
            ['INPUT', 'TEXTAREA', 'SELECT'].includes(focusedTag) &&
            els.modalBodyContent?.contains(document.activeElement);
          if (!typingInsideModal) renderActiveModal();
        }
      }).catch(() => {});
      socialModalPollTimer = setInterval(() => {
        if (!SOCIAL_MODAL_TYPES.has(activeModalType)) return;
        GameEngine.refreshSocialState?.({ silent: true }).catch(() => {});
      }, POLL_POLICY.socialSec.modalOpen * 1000);
    }
    renderActiveModal();
    if (activeModalType === 'market') {
      consignmentMarketPanel.refreshFromServer(els.modalBodyContent, { silent: true }).catch(() => {});
    }
    if (activeModalType === 'prooftower') {
      proofTowerPanel.refreshFromServer(els.modalBodyContent, { silent: true }).catch(() => {});
    }
    if (activeModalType === 'abyssrift') {
      abyssRiftPanel.refreshFromServer(els.modalBodyContent, { silent: true }).catch(() => {});
    }
    if (activeModalType === 'worldboss') {
      worldBossPanel.refreshFromServer(els.modalBodyContent, { silent: true }).catch(() => {});
    }
    if (activeModalType === 'sanctuarysiege') {
      sanctuarySiegePanel.refreshFromServer(els.modalBodyContent, { silent: true }).catch(() => {});
    }
  }

  function closeModal() {
    modalPointerGuard.reset();
    activeModalType = null;
    lastRenderedModalType = null;
    lastInventoryDomSig = '';
    lastEquipmentDomSig = '';
    talentPanel.close();
    skillBookPanel.close();
    craftingPanel.close();
    companionPanel.close();
    tacticalFormPanel.close();
    dropCodexPanel.close();
    huntingReportPanel.close();
    consignmentMarketPanel.close();
    proofTowerPanel.close();
    abyssRiftPanel.close();
    worldBossPanel.close();
    sanctuarySiegePanel.close();
    ancientRelicPanel.close();
    identifyRangePanel.close();
    gmConsolePanel.close();
    lastTalentModalSignature = '';
    lastSkillBookModalSignature = '';
    lastCraftModalSignature = '';
    lastCompanionModalSignature = '';
    lastTacticalFormModalSignature = '';
    lastAncientRelicModalSignature = '';
    lastAbyssRiftModalSignature = '';
    lastWorldBossModalSignature = '';
    lastSanctuarySiegeModalSignature = '';
    if (socialModalPollTimer) {
      clearInterval(socialModalPollTimer);
      socialModalPollTimer = null;
    }
    setEnchantPendingMode(null);
    lastEnchantFeedback = null;
    if (els.modalTabsSlot) {
      els.modalTabsSlot.innerHTML = '';
      els.modalTabsSlot.classList.add('hidden');
    }
    if (els.classicModalBox) {
      els.classicModalBox.classList.remove(MODAL_SPLIT_CLASSES.modalHost);
      els.classicModalBox.classList.remove('is-shop-split');
      els.classicModalBox.classList.remove('is-skill-split');
      els.classicModalBox.classList.remove('is-craft-split');
      els.classicModalBox.classList.remove('is-companion-split');
      els.classicModalBox.classList.remove('is-tacticalform-split');
      els.classicModalBox.classList.remove('is-gm-console-modal');
    }
    shopBuyInFlight = false;
    shopFeedback = null;
    atonementInFlight = false;
    atonementFeedback = null;
    pinChangeInFlight = false;
    pinChangeFeedback = null;
    pinChangeShowDigits = false;
    pinChangeDraft = { currentPin: '', newPin: '', confirmPin: '' };
    els.modalBackdrop.classList.add('hidden');
    GameEngine.setUiModalState?.(false, null);
    GameEngine.resetMovementInputs?.({ clearTargets: true });
  }

  let atonementSteps = 1;
  let atonementInFlight = false;
  let atonementFeedback = null;
  let pinChangeInFlight = false;
  let pinChangeFeedback = null;
  let pinChangeShowDigits = false;
  let pinChangeDraft = { currentPin: '', newPin: '', confirmPin: '' };

  const SPLIT_CAPABLE_MODALS = new Set([
    'inventory',
    'shop',
    'autosetting',
    'skills',
    'companion',
    'tacticalform',
    'atonement',
    'codex',
    'market',
    'prooftower',
    'abyssrift',
    'worldboss',
    'sanctuarysiege',
    'ancientrelic'
  ]);

  function countReadyRelicAndAwakeningActions() {
    const arSt = GameEngine.getAncientRelicState?.();
    if (!arSt) return { readySlots: 0, readyRelics: 0, totalReady: 0, activeStars: 0 };
    const readySlots = (arSt.slotEvaluations || []).filter((e) => e?.canAwaken).length;
    const readyRelics = (arSt.relicEvaluations || []).filter((e) => e?.canImprint).length;
    return {
      readySlots,
      readyRelics,
      totalReady: readySlots + readyRelics,
      activeStars: arSt.modifiers?.activeAwakenedStars || 0
    };
  }

  function renderEquipmentModeTabs(st) {
    if (!els.modalTabsSlot) return;
    const p = st?.player;
    const { totalReady, activeStars } = countReadyRelicAndAwakeningActions();
    const curSlotEq = p?.equipment?.[selectedEquipSlot] || null;
    const slotLabel = getEquipmentSlotLabel(selectedEquipSlot);
    const enhSlotSub = curSlotEq
      ? `+${Math.max(0, Math.floor(Number(curSlotEq.enchant ?? curSlotEq.enhance ?? 0)))} ${slotLabel}`
      : slotLabel;

    els.modalTabsSlot.classList.remove('hidden');
    els.modalTabsSlot.innerHTML = `
      <div class="forge-mode-tabs equip-mode-tabs" role="tablist" aria-label="장착 장비·강화·각성 전환">
        <button
          type="button"
          class="forge-mode-tab-btn ${equipModeTab === 'paperdoll' ? 'active' : ''}"
          data-equip-mode="paperdoll"
          role="tab"
          aria-selected="${equipModeTab === 'paperdoll' ? 'true' : 'false'}"
        >
          🛡 장착 · 능력치
        </button>
        <button
          type="button"
          class="forge-mode-tab-btn ${equipModeTab === 'enhance' ? 'active' : ''}"
          data-equip-mode="enhance"
          role="tab"
          aria-selected="${equipModeTab === 'enhance' ? 'true' : 'false'}"
        >
          <span>🔨 장비 강화</span>
          <span class="equip-tab-sub-chip">${escapeHtml(enhSlotSub)}</span>
        </button>
        <button
          type="button"
          class="forge-mode-tab-btn ${equipModeTab === 'awakening' ? 'active' : ''}"
          data-equip-mode="awakening"
          role="tab"
          aria-selected="${equipModeTab === 'awakening' ? 'true' : 'false'}"
        >
          <span>⚡ 장비 각성 · 유물</span>
          ${
            totalReady > 0
              ? `<span class="forge-craftable-dot" title="즉시 각성/각인 가능 ${totalReady}건">${totalReady}</span>`
              : activeStars > 0
                ? `<span class="equip-tab-sub-chip">★${activeStars}</span>`
                : ''
          }
        </button>
      </div>
    `;
    els.modalTabsSlot.querySelectorAll('[data-equip-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (ancientRelicPanel.isBusy()) return;
        const nextMode = btn.getAttribute('data-equip-mode');
        if (
          (nextMode === 'paperdoll' || nextMode === 'enhance' || nextMode === 'awakening') &&
          nextMode !== equipModeTab
        ) {
          equipModeTab = nextMode;
          lastEnchantFeedback = null;
          pdEquipmentFeedback = null;
          const liveP = GameEngine.getState()?.player;
          if (nextMode === 'enhance') {
            syncForgeSelectionWithEquippedSlot(liveP, selectedEquipSlot);
          } else if (nextMode === 'awakening') {
            ancientRelicPanel.openWithContext({ tab: 'awakening', slot: selectedEquipSlot });
          }
          resetModalScrollToTop(els.modalBodyContent);
          renderActiveModal();
        }
      });
    });
  }

  function renderForgeModeTabs(st) {
    if (!els.modalTabsSlot) return;
    const p = st?.player;
    const itemsById = GameData.ITEMS || {};
    let craftableCount = 0;
    if (p && Array.isArray(GameData.CRAFT_RECIPES)) {
      for (const r of GameData.CRAFT_RECIPES) {
        if (evaluateCraftRecipe({ recipe: r, qty: 1, player: p, itemsById }).canCraft) {
          craftableCount += 1;
        }
      }
    }
    const { totalReady } = countReadyRelicAndAwakeningActions();
    els.modalTabsSlot.classList.remove('hidden');
    els.modalTabsSlot.innerHTML = `
      <div class="forge-mode-tabs" role="tablist" aria-label="대장장이 철루 기능 전환">
        <button
          type="button"
          class="forge-mode-tab-btn ${forgeModeTab === 'enhance' ? 'active' : ''}"
          data-forge-mode="enhance"
          role="tab"
          aria-selected="${forgeModeTab === 'enhance' ? 'true' : 'false'}"
        >
          🔨 장비 강화
        </button>
        <button
          type="button"
          class="forge-mode-tab-btn ${forgeModeTab === 'awakening' ? 'active' : ''}"
          data-forge-mode="awakening"
          role="tab"
          aria-selected="${forgeModeTab === 'awakening' ? 'true' : 'false'}"
          title="착용 장비 슬롯 ★1~★5 각성 & Lv.60 만렙 초과 경험치 유물 각인"
        >
          <span>⚡ 장비 각성 · 유물</span>
          ${totalReady > 0 ? `<span class="forge-craftable-dot">${totalReady}</span>` : ''}
        </button>
        <button
          type="button"
          class="forge-mode-tab-btn ${forgeModeTab === 'craft' ? 'active' : ''}"
          data-forge-mode="craft"
          role="tab"
          aria-selected="${forgeModeTab === 'craft' ? 'true' : 'false'}"
        >
          <span>⚒ 제작 공방</span>
          ${craftableCount > 0 ? `<span class="forge-craftable-dot">${craftableCount}</span>` : ''}
        </button>
      </div>
    `;
    els.modalTabsSlot.querySelectorAll('[data-forge-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (craftingPanel.isBusy() || ancientRelicPanel.isBusy()) return;
        const rawMode = btn.dataset.forgeMode;
        const nextMode =
          rawMode === 'craft' ? 'craft' : rawMode === 'awakening' ? 'awakening' : 'enhance';
        if (nextMode !== forgeModeTab) {
          forgeModeTab = nextMode;
          lastEnchantFeedback = null;
          if (nextMode === 'awakening') {
            ancientRelicPanel.openWithContext({ tab: 'awakening', slot: selectedEquipSlot });
          }
          resetModalScrollToTop(els.modalBodyContent);
          renderActiveModal();
        }
      });
    });
  }

  function renderActiveModal() {
    if (!activeModalType) return;
    modalPointerGuard.clearDeferred();
    const st = GameEngine.getState();
    if (!st.player) return;
    if (activeModalType === 'gmconsole' && !isGmCharacter(st.player)) {
      closeModal();
      return;
    }

    syncAdaptiveLayoutMode();
    if (els.classicModalBox) {
      els.classicModalBox.classList.toggle(
        MODAL_SPLIT_CLASSES.modalHost,
        SPLIT_CAPABLE_MODALS.has(activeModalType) ||
          (activeModalType === 'equipment' && equipModeTab === 'awakening') ||
          (activeModalType === 'forge' &&
            (forgeModeTab === 'craft' || forgeModeTab === 'awakening'))
      );
      els.classicModalBox.classList.toggle('is-gm-console-modal', activeModalType === 'gmconsole');
    }

    if (
      els.modalTabsSlot &&
      !SOCIAL_MODAL_TYPES.has(activeModalType) &&
      activeModalType !== 'forge' &&
      activeModalType !== 'equipment'
    ) {
      els.modalTabsSlot.innerHTML = '';
      els.modalTabsSlot.classList.add('hidden');
    }

    if (activeModalType !== lastRenderedModalType && activeModalType !== 'inventory' && activeModalType !== 'equipment') {
      resetModalScrollToTop(els.modalBodyContent);
      lastRenderedModalType = activeModalType;
      lastInventoryDomSig = '';
      lastEquipmentDomSig = '';
    }

    switch (activeModalType) {
      case 'inventory':
        els.modalTitleText.textContent = '🎒 인벤토리 & 강화 두루마리';
        renderInventoryModal(st);
        break;
      case 'equipment': {
        renderEquipmentModeTabs(st);
        if (equipModeTab === 'enhance') {
          els.modalTitleText.textContent = '🔨 장착 장비 강화 모루';
          renderForgeModal(st);
          lastRenderedModalType = 'equipment';
          lastEquipmentDomSig = computeEquipmentDomSignature(st.player, st.derivedStats, {
            selectedEquipSlot,
            equipModeTab
          });
        } else if (equipModeTab === 'awakening') {
          const arSt = GameEngine.getAncientRelicState?.();
          const totalRelic = arSt?.modifiers?.totalRelicRank || 0;
          const activeStars = arSt?.modifiers?.activeAwakenedStars || 0;
          els.modalTitleText.textContent = `⚡ 장비 슬롯 각성 & 유물 각인 (각성 ★${activeStars}/50 · 유물 ${totalRelic}/40)`;
          ancientRelicPanel.render(els.modalBodyContent);
          lastAncientRelicModalSignature = ancientRelicPanel.getLiveSignature();
          lastRenderedModalType = 'equipment';
          lastEquipmentDomSig = computeEquipmentDomSignature(st.player, st.derivedStats, {
            selectedEquipSlot,
            equipModeTab
          });
        } else {
          els.modalTitleText.textContent = '🛡 장착 장비 & 영웅 능력치';
          renderEquipmentModal(st);
        }
        break;
      }
      case 'talent':
        els.modalTitleText.textContent = '✦ 직업 특성 트리';
        talentPanel.render(els.modalBodyContent);
        lastTalentModalSignature = talentPanel.getLiveSignature();
        break;
      case 'skills': {
        const cls = GameData.CLASSES[st.player.classId];
        const cnt = cls?.skillTree?.length || cls?.skills?.length || 0;
        els.modalTitleText.textContent = `📖 전용 스킬창 · ${cls?.name || '모험가'} (${cnt}종)`;
        skillBookPanel.render(els.modalBodyContent);
        lastSkillBookModalSignature = skillBookPanel.getLiveSignature();
        break;
      }
      case 'forge':
        renderForgeModeTabs(st);
        if (forgeModeTab === 'craft') {
          els.modalTitleText.textContent = '⚒ 대장장이 철루 · 제작 공방';
          craftingPanel.render(els.modalBodyContent);
          lastCraftModalSignature = craftingPanel.getLiveSignature();
        } else if (forgeModeTab === 'awakening') {
          const arSt = GameEngine.getAncientRelicState?.();
          const totalRelic = arSt?.modifiers?.totalRelicRank || 0;
          const activeStars = arSt?.modifiers?.activeAwakenedStars || 0;
          els.modalTitleText.textContent = `⚡ 대장장이 철루 · 장비 각성 & 유물 (각성 ★${activeStars}/50 · 유물 ${totalRelic}/40)`;
          ancientRelicPanel.render(els.modalBodyContent);
          lastAncientRelicModalSignature = ancientRelicPanel.getLiveSignature();
        } else {
          els.modalTitleText.textContent = '🔨 강화의 대장장이 철루';
          renderForgeModal(st);
        }
        break;
      case 'companion': {
        const compSt = GameEngine.getCompanionState?.();
        const unlockedCnt = compSt?.unlockedCompanions?.length || 0;
        els.modalTitleText.textContent = `🐾 사역마 · 원소 정령 동행 (${unlockedCnt}/4 계약)`;
        companionPanel.render(els.modalBodyContent);
        lastCompanionModalSignature = companionPanel.getLiveSignature();
        break;
      }
      case 'tacticalform': {
        const tfSt = GameEngine.getTacticalFormState?.();
        const totalForms = tfSt?.forms?.length || 7;
        const unlockedForms = (tfSt?.forms || []).filter((f) => f.unlocked).length;
        els.modalTitleText.textContent = `⚜ 전술 형상 · 가속 도핑 (${unlockedForms}/${totalForms} 해금)`;
        tacticalFormPanel.render(els.modalBodyContent);
        lastTacticalFormModalSignature = tacticalFormPanel.getLiveSignature();
        break;
      }
      case 'shop':
        els.modalTitleText.textContent = '⚖ 도라의 잡화 상점';
        renderShopModal(st);
        break;
      case 'warehouse':
        els.modalTitleText.textContent = '🏛 창고지기 도린의 금고';
        renderWarehouseModal(st);
        break;
      case 'ranking':
        els.modalTitleText.textContent = `🏆 결의단 영웅 랭킹 (최대 ${RANKING_MAX_LIMIT}위)`;
        renderRankingModal(st);
        break;
      case 'autosetting':
        els.modalTitleText.textContent = '⚙ 자동사냥 · 자동버프 · 사냥터 이동';
        renderAutoSettingModal(st);
        break;
      case 'worldmap':
        els.modalTitleText.textContent = '🌀 사냥터 및 안전지대 빠른 이동';
        renderWorldMapModal(st);
        break;
      case 'party':
        els.modalTitleText.textContent = '👥 4인 협동 파티 및 접속 동료';
        renderPartyModal(st);
        break;
      case 'trade':
        els.modalTitleText.textContent = '🤝 1:1 행 잠금 안전 거래소';
        renderTradeModal(st);
        break;
      case 'mail':
        els.modalTitleText.textContent = '✉ 에스크로 우편함';
        renderMailModal(st);
        break;
      case 'guild':
        els.modalTitleText.textContent = '🚩 결의단 및 공용 창고';
        renderGuildModal(st);
        break;
      case 'atonement':
        els.modalTitleText.textContent = '🕯 속삭임 섬 성소 · 속죄 기원';
        renderAtonementModal(st);
        break;
      case 'codex': {
        const colSt = GameEngine.getEquipCollectionState?.();
        const colSuffix = colSt ? ` · 수집 ${colSt.totalCount}/${colSt.maxCount}` : '';
        els.modalTitleText.textContent = `📜 드랍처 & 장비 수집 도감${colSuffix}`;
        dropCodexPanel.render(els.modalBodyContent);
        break;
      }
      case 'huntreport':
        els.modalTitleText.textContent = '📊 방치 사냥 결산 리포트';
        huntingReportPanel.render(els.modalBodyContent);
        huntingReportPanel.startAutoRefresh(els.modalBodyContent);
        break;
      case 'market':
        els.modalTitleText.textContent = '🏛 속삭임 섬 무인 위탁 거래소';
        consignmentMarketPanel.render(els.modalBodyContent);
        break;
      case 'pinchange':
        els.modalTitleText.textContent = '🔑 캐릭터 비밀번호(4자리 PIN) 변경';
        renderPinChangeModal(st);
        break;
      case 'prooftower': {
        const ptSt = GameEngine.getProofTowerState?.();
        const highest = ptSt?.progress?.highestStage || 0;
        const maxStage = ptSt?.maxStage || 40;
        const seasonTag = ptSt?.activeSeason?.shortName ? ` · 심층 변칙: ${ptSt.activeSeason.shortName}` : '';
        els.modalTitleText.textContent = `🗼 증명의 탑 (1~${maxStage}단계 · 최고 ${highest}/${maxStage}단계${seasonTag})`;
        proofTowerPanel.render(els.modalBodyContent);
        break;
      }
      case 'abyssrift': {
        const arRaidSt = GameEngine.getAbyssRiftState?.();
        const highestTier = arRaidSt?.progress?.highestTier || 0;
        const maxTier = arRaidSt?.maxTier || ABYSS_RIFT_MAX_TIER;
        const partyCnt = arRaidSt?.partyScaling?.partyCount || 1;
        els.modalTitleText.textContent = `🌋 심연의 균열 토벌전 (1~${maxTier}티어 · 최고 ${highestTier}/${maxTier}티어 · ${partyCnt}인 편성)`;
        abyssRiftPanel.render(els.modalBodyContent);
        lastAbyssRiftModalSignature = abyssRiftPanel.getLiveSignature();
        break;
      }
      case 'worldboss': {
        const wbSt = GameEngine.getWorldBossState?.();
        const wbBossName = wbSt?.window?.boss?.name || '월드 보스';
        const wbLeft = wbSt?.strikesLeft ?? 0;
        els.modalTitleText.textContent = `🐉 월드 보스 · 공허 침공 (${wbBossName} · 강습 잔여 ${wbLeft}/${wbSt?.strikesPerWindow || 3}회)`;
        worldBossPanel.render(els.modalBodyContent);
        lastWorldBossModalSignature = worldBossPanel.getLiveSignature();
        break;
      }
      case 'sanctuarysiege': {
        const ssSt = GameEngine.getSanctuarySiegeState?.();
        const ssRaider = ssSt?.window?.raider?.name || '습격대장';
        const ssLeft = ssSt?.strikesLeft ?? 0;
        const ssKeys = ssSt?.undercroft?.keys ?? 0;
        els.modalTitleText.textContent = `⚜ 성소 방어전 · 지하 비밀 던전 (${ssRaider} · 방어 잔여 ${ssLeft}/${ssSt?.strikesPerWindow || 2}회 · 열쇠 ${ssKeys}/3)`;
        sanctuarySiegePanel.render(els.modalBodyContent);
        lastSanctuarySiegeModalSignature = sanctuarySiegePanel.getLiveSignature();
        break;
      }
      case 'ancientrelic': {
        const arSt = GameEngine.getAncientRelicState?.();
        const totalRelic = arSt?.modifiers?.totalRelicRank || 0;
        const activeStars = arSt?.modifiers?.activeAwakenedStars || 0;
        els.modalTitleText.textContent = `🏺 고대 유물 각인 & 장비 각성 (유물 ${totalRelic}/40 · 각성 ★${activeStars}/50)`;
        ancientRelicPanel.render(els.modalBodyContent);
        lastAncientRelicModalSignature = ancientRelicPanel.getLiveSignature();
        break;
      }
      case 'identifyrange':
        els.modalTitleText.textContent = '📊 감정 접두 5단계 (최소 ~ 최대) 능력치 수치표';
        identifyRangePanel.render(els.modalBodyContent);
        break;
      case 'gmconsole':
        els.modalTitleText.textContent = `👑 테스트 운영자 전용 콘솔 — ${st.player.nickname} (철저 격리 모드)`;
        gmConsolePanel.render(els.modalBodyContent);
        break;
    }
  }

  function renderPinChangeModal(st) {
    const body = els.modalBodyContent;
    if (!body) return;
    const p = st?.player;
    const sess = st?.session || StorageService.getSession() || {};
    const cls = GameData.CLASSES?.[p?.classId];
    const roomLabel = sess.secretCode || sess.roomCode || '1234';
    const charLabel = p?.nickname || sess.nickname || '영웅';
    const inputType = pinChangeShowDigits ? 'text' : 'password';

    body.innerHTML = `
      <div class="pin-change-modal-root" data-pin-change-modal="true">
        <div class="pc-account-card">
          <div class="pc-account-row">
            <span>월드 비밀코드</span>
            <strong>[${escapeHtml(roomLabel)}]</strong>
          </div>
          <div class="pc-account-row">
            <span>대상 영웅</span>
            <strong>${escapeHtml(charLabel)} (${escapeHtml(cls?.name || '모험가')} · Lv.${Math.max(1, Number(p?.level || 1))})</strong>
          </div>
        </div>

        ${
          pinChangeFeedback
            ? `<div class="pc-feedback-banner ${escapeHtml(pinChangeFeedback.tone || 'info')}">${escapeHtml(pinChangeFeedback.text)}</div>`
            : ''
        }

        <div class="pc-form-card">
          <div class="pc-field">
            <label for="inputModalCurrentPin">현재 비밀번호 (기존 4자리 숫자 PIN)</label>
            <input
              type="${inputType}"
              id="inputModalCurrentPin"
              class="pc-pin-input"
              maxlength="4"
              inputmode="numeric"
              placeholder="현재 4자리 숫자"
              value="${escapeHtml(pinChangeDraft.currentPin)}"
              autocomplete="off"
            />
          </div>
          <div class="pc-field-grid">
            <div class="pc-field">
              <label for="inputModalNewPin">새 비밀번호 (숫자 4자리)</label>
              <input
                type="${inputType}"
                id="inputModalNewPin"
                class="pc-pin-input"
                maxlength="4"
                inputmode="numeric"
                placeholder="새 4자리 숫자"
                value="${escapeHtml(pinChangeDraft.newPin)}"
                autocomplete="off"
              />
            </div>
            <div class="pc-field">
              <label for="inputModalConfirmPin">새 비밀번호 확인</label>
              <input
                type="${inputType}"
                id="inputModalConfirmPin"
                class="pc-pin-input"
                maxlength="4"
                inputmode="numeric"
                placeholder="새 4자리 재입력"
                value="${escapeHtml(pinChangeDraft.confirmPin)}"
                autocomplete="off"
              />
            </div>
          </div>

          <div class="pc-options-row">
            <label class="pc-show-toggle">
              <input type="checkbox" id="chkModalShowPin" ${pinChangeShowDigits ? 'checked' : ''} />
              <span>입력 숫자 표시</span>
            </label>
          </div>

          <button
            type="button"
            class="btn-classic gold pc-submit-btn"
            id="btnSubmitModalPinChange"
            ${pinChangeInFlight ? 'disabled' : ''}
          >
            ${pinChangeInFlight ? '⏳ 비밀번호 갱신 중...' : '🔑 새 비밀번호(PIN) 변경 저장'}
          </button>
        </div>

        <div class="pc-security-notes">
          <div>• 비밀번호는 서버에 단방향 암호화(bcrypt) 해시로만 저장되며 평문은 기록되지 않습니다.</div>
          <div>• 인게임에서 변경해도 현재 사냥·자동사냥 세션은 끊기지 않고 유지되며, 다른 기기에 남아 있던 이전 세션만 자동 만료됩니다.</div>
          <div>• 현재 비밀번호를 5회 연속 잘못 입력하면 계정 보호를 위해 60초간 잠금됩니다.</div>
        </div>
      </div>
    `;

    const curEl = body.querySelector('#inputModalCurrentPin');
    const newEl = body.querySelector('#inputModalNewPin');
    const cfmEl = body.querySelector('#inputModalConfirmPin');
    const showChk = body.querySelector('#chkModalShowPin');
    const submitBtn = body.querySelector('#btnSubmitModalPinChange');

    const bindDigitInput = (el, key) => {
      if (!el) return;
      el.addEventListener('input', () => {
        const cleaned = sanitizePinDigits(el.value);
        if (el.value !== cleaned) el.value = cleaned;
        pinChangeDraft[key] = cleaned;
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitBtn?.click();
        }
      });
    };

    bindDigitInput(curEl, 'currentPin');
    bindDigitInput(newEl, 'newPin');
    bindDigitInput(cfmEl, 'confirmPin');

    if (showChk) {
      showChk.addEventListener('change', () => {
        pinChangeShowDigits = Boolean(showChk.checked);
        const t = pinChangeShowDigits ? 'text' : 'password';
        [curEl, newEl, cfmEl].forEach((el) => {
          if (el) el.type = t;
        });
      });
    }

    if (submitBtn) {
      submitBtn.onclick = async () => {
        if (pinChangeInFlight) return;
        const pre = validatePinChangeInput({
          currentPin: pinChangeDraft.currentPin,
          newPin: pinChangeDraft.newPin,
          confirmPin: pinChangeDraft.confirmPin,
          requireIdentity: false
        });
        if (!pre.ok) {
          pinChangeFeedback = { tone: 'err', text: `⚠ ${pre.error}` };
          renderPinChangeModal(GameEngine.getState());
          return;
        }

        pinChangeInFlight = true;
        submitBtn.disabled = true;
        try {
          const res = await GameEngine.changeCharacterPin?.({
            currentPin: pre.currentPin,
            newPin: pre.newPin,
            confirmPin: pre.newPin
          });
          if (res?.ok) {
            pinChangeDraft = { currentPin: '', newPin: '', confirmPin: '' };
            pinChangeFeedback = {
              tone: 'ok',
              text: '✓ 비밀번호(4자리 PIN)가 안전하게 변경되었습니다. 다음 접속부터 새 PIN을 사용하세요.'
            };
          } else {
            pinChangeFeedback = {
              tone: 'err',
              text: `⚠ ${res?.error || '비밀번호 변경에 실패했습니다.'}`
            };
          }
        } finally {
          pinChangeInFlight = false;
          if (activeModalType === 'pinchange') {
            renderPinChangeModal(GameEngine.getState());
          }
        }
      };
    }
  }

  // --------------------------------------------------------------------------
  // [모달 1] 인벤토리 & 강화 두루마리 클릭 강화
  // --------------------------------------------------------------------------
  function renderInventoryModal(st) {
    const p = st.player;
    const curVal = Math.floor(p.cur ?? p.gold ?? 0);
    const body = els.modalBodyContent;
    const isSameModalRerender = lastRenderedModalType === 'inventory';
    const scrollSnap = isSameModalRerender ? captureModalScrollState(body) : null;
    body.innerHTML = '';

    const split = createSplitModalContainer(document, {
      isSplit: Boolean(currentLayoutState?.isSplitModal)
    });
    const listPane = split ? split.left : body;
    const detailPane = split ? split.right : body;
    if (split) body.appendChild(split.wrap);

    // 상단 보유 뎅 & 안내 바 (우측 상세·조작 영역 상단 배치)
    const goldBar = document.createElement('div');
    goldBar.className = 'inv-gold-bar';
    goldBar.innerHTML = `
      <span>보유 뎅: <strong data-inv-cur-display="true">${curVal.toLocaleString()} 뎅</strong></span>
      <span style="display:inline-flex; align-items:center; gap:8px; flex-wrap:wrap;">
        <span style="font-size:11px; color:#cbb894;">💡 두루마리 클릭 후 장비 선택 시 즉시 강화</span>
        <button type="button" class="btn-classic" id="btnOpenMarketFromInv" style="padding:3px 9px; font-size:11px;">🏛 위탁 장터</button>
        <button type="button" class="btn-classic gold" id="btnOpenCodexFromInv" style="padding:3px 9px; font-size:11px;">📜 드랍·수집 도감</button>
      </span>
    `;
    detailPane.appendChild(goldBar);
    const btnOpenMarketInv = goldBar.querySelector('#btnOpenMarketFromInv');
    if (btnOpenMarketInv) {
      btnOpenMarketInv.onclick = () =>
        openModal('market', selectedInvUid ? `register:${selectedInvUid}` : 'register');
    }
    const btnOpenCodexInv = goldBar.querySelector('#btnOpenCodexFromInv');
    if (btnOpenCodexInv) {
      btnOpenCodexInv.onclick = () => openModal('codex');
    }

    // 직전 강화 결과 피드백 배너
    if (lastEnchantFeedback) {
      const fb = document.createElement('div');
      fb.className = 'item-detail-panel';
      fb.style.marginBottom = '10px';
      fb.style.borderColor = lastEnchantFeedback.vaporized ? '#60a5fa' : '#ffd86b';
      fb.style.color = lastEnchantFeedback.vaporized ? '#93c5fd' : '#ffd86b';
      fb.style.fontWeight = '800';
      fb.style.textAlign = 'center';
      fb.textContent = lastEnchantFeedback.text;
      detailPane.appendChild(fb);
    }

    // 1) 소모품 & 강화 두루마리 섹션
    const sec1Title = document.createElement('div');
    sec1Title.style.cssText = 'font-size:12px; font-weight:800; color:#cfa863; margin: 4px 0 6px;';
    sec1Title.textContent = '📜 소모품 및 강화 두루마리 (클릭하여 사용 / 강화 시작)';
    listPane.appendChild(sec1Title);

    if (p.consumables && typeof p.consumables === 'object') {
      Object.assign(p.consumables, consolidateLegacyScrollConsumables(p.consumables));
    }
    const consGrid = document.createElement('div');
    consGrid.className = 'item-grid';
    Object.values(GameData.CONSUMABLES).forEach((tpl) => {
      const count = p.consumables[tpl.id] || 0;
      if (count <= 0) return;

      const card = document.createElement('div');
      card.className = `item-slot-card rarity-${tpl.rarity}`;
      if (enchantPendingScrollId === tpl.id) {
        card.classList.add('enchant-target-glow');
      }

      const top = document.createElement('div');
      top.className = 'item-card-top';
      const cvs = document.createElement('canvas');
      cvs.width = 32;
      cvs.height = 32;
      drawUiIconToCanvas(cvs, tpl.iconType || tpl.sprite || tpl.id);

      const info = document.createElement('div');
      const isTomeCard = tpl.kind === 'skill_tome';
      const isContractCard = tpl.kind === 'companion_contract';
      const isCompanionFuelCard = tpl.kind === 'companion_fuel';
      const isMatCard = tpl.slot === 'material' || tpl.kind === 'material';
      const isLearnedTomeCard =
        isTomeCard &&
        tpl.skillId &&
        Array.isArray(p.unlockedSkills) &&
        p.unlockedSkills.includes(tpl.skillId);
      const isUnlockedContractCard =
        isContractCard &&
        tpl.companionId &&
        Array.isArray(p.unlockedCompanions) &&
        p.unlockedCompanions.includes(tpl.companionId);
      const subBadgeHtml = isTomeCard
        ? `<div class="item-meta-line" style="color:${isLearnedTomeCard ? '#93c5fd' : '#fde047'}; font-weight:800;">${
            isLearnedTomeCard ? '습득 완료 (거래 가능)' : `비전 각인 · Lv.${tpl.requiredLevel || 32}`
          }</div>`
        : isContractCard
          ? `<div class="item-meta-line" style="color:${isUnlockedContractCard ? '#93c5fd' : '#fde047'}; font-weight:800;">${
              isUnlockedContractCard ? '계약 완료 (거래 가능)' : '동행 계약석 · 클릭하여 영구 해금'
            }</div>`
          : isCompanionFuelCard
            ? `<div class="item-meta-line" style="color:#86efac; font-weight:800;">소환 유지석 · ${tpl.duration || 600}초 지속</div>`
            : tpl.id === IDENTIFY_SCROLL_ITEM_ID
              ? `<div class="item-meta-line" style="color:#67e8f9; font-weight:800;">영웅·전설 미감정 장비 감정</div>`
              : isMatCard
                ? `<div class="item-meta-line" style="color:#a7f3d0;">제작 재료</div>`
                : '';
      info.innerHTML = `
        <div class="item-title">${tpl.name}</div>
        <div class="item-meta-line">수량: <strong>${count}개</strong></div>
        ${subBadgeHtml}
      `;
      top.appendChild(cvs);
      top.appendChild(info);
      card.appendChild(top);

      card.addEventListener('click', async () => {
        if (tpl.kind === 'scroll_enchant') {
          lastEnchantFeedback = null;
          if (enchantPendingScrollId === tpl.id) {
            setEnchantPendingMode(null);
          } else {
            setEnchantPendingMode(tpl.id);
          }
          renderInventoryModal(GameEngine.getState());
        } else if (tpl.kind === 'skill_tome') {
          if (tomeLearnInFlight) return;
          setEnchantPendingMode(null);
          tomeLearnInFlight = true;
          try {
            const res = await GameEngine.learnSkillTome(tpl.id);
            if (res?.ok) {
              const liveSt = GameEngine.getState();
              if (liveSt?.player?.classId) {
                buildQuickslotsUI(liveSt.player.classId);
                setupSecondarySkillButton(liveSt.player.classId);
              }
              lastEnchantFeedback = {
                vaporized: false,
                text: `✦ 비전 각인 완료! 상위 스킬 [${res.skillName}] 잠금이 해제되었습니다! (스킬창 [K]에서 퀵슬롯·오토 확인)`
              };
            } else {
              lastEnchantFeedback = {
                vaporized: false,
                text: `⚠ ${res?.error || '비전 각인서를 습득할 수 없습니다.'}`
              };
            }
          } finally {
            tomeLearnInFlight = false;
            updateHud();
            if (activeModalType === 'inventory') {
              renderInventoryModal(GameEngine.getState());
            }
          }
        } else if (tpl.kind === 'companion_contract') {
          if (companionUnlockInFlight) return;
          setEnchantPendingMode(null);
          companionUnlockInFlight = true;
          try {
            const res = await GameEngine.unlockCompanionContract(tpl.id);
            if (res?.ok) {
              lastEnchantFeedback = {
                vaporized: false,
                text: `🐾 동행 계약 완료! [${res.companionName}] 영구 해금! ([동행] 창 [Y] 또는 [영혼 결속석]으로 즉시 소환 가능)`
              };
            } else {
              lastEnchantFeedback = {
                vaporized: false,
                text: `⚠ ${res?.error || '동행 계약석을 해금할 수 없습니다.'}`
              };
            }
          } finally {
            companionUnlockInFlight = false;
            updateHud();
            if (activeModalType === 'inventory') {
              renderInventoryModal(GameEngine.getState());
            }
          }
        } else if (tpl.kind === 'companion_fuel') {
          setEnchantPendingMode(null);
          const compSt = GameEngine.getCompanionState?.();
          if (!compSt?.activeCompanionId) {
            if ((compSt?.unlockedCompanions?.length || 0) > 0) {
              openModal('companion');
              return;
            }
            lastEnchantFeedback = {
              vaporized: false,
              text: '⚠ 먼저 [동행 계약석]으로 사역마·원소 정령을 해금하고 대표 동행을 장착해주세요.'
            };
          } else {
            const sumRes = GameEngine.summonActiveCompanion?.({ isAuto: false });
            lastEnchantFeedback = {
              vaporized: false,
              text: sumRes?.ok
                ? `🐾 [${sumRes.companionName}] 소환 완료! (${sumRes.durationSec}초 유지)`
                : `⚠ ${sumRes?.error || '동행체를 소환할 수 없습니다.'}`
            };
          }
          updateHud();
          renderInventoryModal(GameEngine.getState());
        } else if (tpl.id === IDENTIFY_SCROLL_ITEM_ID) {
          setEnchantPendingMode(null);
          const firstUnid = (p.bagEquips || []).find((eq) => eq && !isEquipIdentified(eq));
          if (firstUnid) {
            selectedInvUid = firstUnid.uid;
            lastEnchantFeedback = {
              vaporized: false,
              text: `🔍 미감정 장비 [${firstUnid.name}]이(가) 선택되었습니다. 상세 정보의 [🔍 감정 주문서로 감정하기] 버튼을 눌러 감정을 확정하세요.`
            };
          } else {
            lastEnchantFeedback = {
              vaporized: false,
              text: '🔍 현재 가방에 미감정 상태의 영웅·전설 드롭 장비가 없습니다. [📊 감정 최소~최대 수치표]에서 부위별 등장 범위를 확인할 수 있습니다.'
            };
          }
          renderInventoryModal(GameEngine.getState());
        } else if (tpl.slot === 'material' || tpl.kind === 'material') {
          setEnchantPendingMode(null);
          lastEnchantFeedback = {
            vaporized: false,
            text: `⚒ [${tpl.name}] (${count}개 보유) — 속삭임 섬 대장장이 철루의 [제작 공방]에서 장비 단조 및 비전 각인서 합성에 사용합니다.`
          };
          renderInventoryModal(GameEngine.getState());
        } else {
          const used = GameEngine.useConsumableItem(tpl.id, false);
          if (
            used &&
            (tpl.id === 'whisper_return_scroll' ||
              tpl.id === 'random_leap_scroll' ||
              tpl.id === 'return_scroll' ||
              tpl.id === 'teleport_scroll')
          ) {
            closeModal();
          } else {
            renderInventoryModal(GameEngine.getState());
          }
        }
      });

      consGrid.appendChild(card);
    });
    listPane.appendChild(consGrid);

    // 2) 장비 목록 (장착 중 장비 + 가방 보유 장비 모두 강화/착용 가능!)
    const sec2Title = document.createElement('div');
    sec2Title.style.cssText = 'display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px; font-size:12px; font-weight:800; color:#cfa863; margin: 14px 0 6px;';
    sec2Title.innerHTML = `
      <span>${
        enchantPendingScrollId
          ? '⚡ 강화할 대상 장비를 클릭하세요! (무기 +6, 방어구 +4까지 100% 안전 강화)'
          : '⚔ 보유 장비 (착용 중 장비 및 가방 장비)'
      }</span>
      <span style="display:inline-flex; align-items:center; gap:6px; flex-wrap:wrap;">
        <button type="button" class="btn-classic arcane" id="btnOpenIdentifyRangeCodex" style="padding:2px 8px; font-size:10.5px;">📊 감정 최소~최대 수치표</button>
        <span style="font-size:11px; color:${p.bagEquips.length >= 150 ? '#fca5a5' : '#cbd5e1'};">미장착 가방: <strong>${p.bagEquips.length} / 150칸</strong>${p.bagEquips.length > 150 ? ` <span style="color:#fbbf24;">(초과 +${p.bagEquips.length - 150} · 구매 제한)</span>` : ''}</span>
      </span>
    `;
    listPane.appendChild(sec2Title);
    const btnOpenIdrTop = sec2Title.querySelector('#btnOpenIdentifyRangeCodex');
    if (btnOpenIdrTop) {
      btnOpenIdrTop.addEventListener('click', () => {
        openModal('identifyrange', {
          uid: selectedInvUid || null,
          returnModal: 'inventory'
        });
      });
    }

    // 등급별 드롭 자동 판매 & 현재 가방 미강화(+0) 일괄 판매 컨트롤 바
    p.autoSettings = { ...(p.autoSettings || {}), ...sanitizeAutoSettings(p.autoSettings) };
    const invAutoCfg = p.autoSettings;
    const enabledAutoSellRarities = resolveEnabledAutoSellRarities(invAutoCfg);
    const invBatchPreview = partitionBagEquipsForBatchSell(p.bagEquips, {
      rarities: enabledAutoSellRarities,
      protectAffixed: invAutoCfg.autoSellProtectAffixed !== false,
      maxEnhance: 0,
      equipTemplates: GameData.EQUIP_TEMPLATES,
      itemsById: GameData.ITEMS
    });

    const autoSellBar = document.createElement('div');
    autoSellBar.className = 'inv-autosell-bar';
    autoSellBar.innerHTML = `
      <div class="inv-autosell-checks">
        <span class="inv-autosell-title">💰 드롭 자동판매:</span>
        <label class="inv-autosell-chip rarity-chip-common"><input type="checkbox" data-inv-autosell="autoSellCommon" ${invAutoCfg.autoSellCommon ? 'checked' : ''} />일반</label>
        <label class="inv-autosell-chip rarity-chip-rare"><input type="checkbox" data-inv-autosell="autoSellRare" ${invAutoCfg.autoSellRare ? 'checked' : ''} />희귀</label>
        <label class="inv-autosell-chip rarity-chip-hero"><input type="checkbox" data-inv-autosell="autoSellHero" ${invAutoCfg.autoSellHero ? 'checked' : ''} />영웅</label>
        <label class="inv-autosell-chip rarity-chip-affix" title="맹공·흡혈·예리 등 감정 옵션이 붙은 장비는 자동 판매에서 제외합니다"><input type="checkbox" data-inv-autosell="autoSellProtectAffixed" ${invAutoCfg.autoSellProtectAffixed !== false ? 'checked' : ''} />✦감정보호</label>
        <span class="inv-autosell-guard">전설 영구보호</span>
      </div>
      <button type="button" class="btn-classic gold inv-autosell-btn" id="btnInvBatchSellNow" ${enabledAutoSellRarities.length === 0 || invBatchPreview.soldCount === 0 ? 'disabled' : ''}>
        ${
          enabledAutoSellRarities.length === 0
            ? '등급 선택 시 +0 일괄판매'
            : `선택등급(+0) 일괄판매 (${invBatchPreview.soldCount}개 · +${invBatchPreview.totalGold.toLocaleString()})`
        }
      </button>
    `;
    listPane.appendChild(autoSellBar);

    autoSellBar.querySelectorAll('[data-inv-autosell]').forEach((chk) => {
      chk.addEventListener('change', (ev) => {
        const field = chk.dataset.invAutosell;
        if (!field) return;
        p.autoSettings[field] = Boolean(ev.target.checked);
        saveStoredAutoSettings(p.autoSettings);
        GameEngine.saveCurrentCharacter(true);
        renderInventoryModal(GameEngine.getState());
      });
    });
    const btnInvBatch = autoSellBar.querySelector('#btnInvBatchSellNow');
    if (btnInvBatch) {
      btnInvBatch.addEventListener('click', () => {
        const res = GameEngine.batchSellBagEquips();
        if (res?.soldCount > 0) {
          lastEnchantFeedback = { vaporized: false, text: res.msg };
        }
        updateHud();
        renderInventoryModal(GameEngine.getState());
      });
    }

    const allEquips = [];
    EQUIPMENT_SLOT_ORDER.forEach((slotKey) => {
      const eq = p.equipment?.[slotKey];
      if (eq) allEquips.push({ item: eq, isEquipped: true, equippedSlot: slotKey });
    });
    p.bagEquips.forEach((eq) => {
      allEquips.push({ item: eq, isEquipped: false, equippedSlot: null });
    });

    const eqGrid = document.createElement('div');
    eqGrid.className = 'item-grid';

    const pendingScroll = enchantPendingScrollId ? GameData.CONSUMABLES[enchantPendingScrollId] : null;

    allEquips.forEach(({ item, isEquipped }) => {
      const tpl = GameData.EQUIP_TEMPLATES[item.templateId];
      if (!tpl) return;
      const bonus = GameData.ENCHANT_RULES.getBonusStats(item);

      const isValidEnchantTarget = pendingScroll && (
        pendingScroll.enchantTarget === 'any' ||
        pendingScroll.enchantTarget === item.equipCategory
      );

      const card = document.createElement('div');
      const cardLocked = isEquipLocked(item);
      const cardIdentified = isEquipIdentified(item);
      card.className = `item-slot-card rarity-${item.rarity}${cardLocked ? ' is-locked-card' : ''}${!cardIdentified ? ' is-unidentified-card' : ''}`;
      if (isValidEnchantTarget && !cardLocked && cardIdentified) card.classList.add('enchant-target-glow');

      if (!cardIdentified) {
        const unidBadge = document.createElement('span');
        unidBadge.className = 'unidentified-seal-badge';
        unidBadge.title = '감정 주문서로 잠재 능력 해방 필요';
        unidBadge.textContent = '🔍 미감정';
        card.appendChild(unidBadge);
      }

      if (cardLocked) {
        const lkBadge = document.createElement('span');
        lkBadge.className = 'locked-badge-chip';
        lkBadge.title = '잠금 보호 중';
        lkBadge.textContent = '🔒 잠금';
        card.appendChild(lkBadge);
      }

      if (isEquipped) {
        const rib = document.createElement('span');
        rib.className = 'equipped-ribbon';
        rib.textContent = '장착중';
        card.appendChild(rib);
      }

      const top = document.createElement('div');
      top.className = 'item-card-top';
      const cvs = document.createElement('canvas');
      cvs.width = 32;
      cvs.height = 32;
      drawUiIconToCanvas(cvs, item.iconType || tpl.iconType || tpl.sprite || item.templateId);

      const enchPrefix = item.enchant > 0 ? `+${item.enchant} ` : '';
      const titleCls = item.rarity === 'legend' ? 'legend-name' : item.enchant >= 7 ? 'high-enchant' : '';

      let rateHtml = '';
      if (isValidEnchantTarget) {
        const catParams = resolveCatalystUiParams(p);
        const vm = buildEnhanceAttemptViewModel({
          item,
          template: tpl,
          isBlessed: Boolean(pendingScroll.blessed),
          scrollCount: Math.max(0, Math.floor(Number(p.consumables[enchantPendingScrollId] || 0))),
          curBalance: curVal,
          scrollName: pendingScroll.name,
          ...catParams
        });
        const catInline = vm.catalystRequired
          ? ` · 촉매 ${escapeHtml(vm.catalystRatioText)}`
          : '';
        rateHtml = vm.atCap
          ? `<div class="item-meta-line" style="color:${vm.textColor}; font-weight:800;">${escapeHtml(vm.tierLabel)}</div>`
          : `<div class="item-meta-line" style="color:${vm.textColor}; font-weight:800;">
              ${escapeHtml(vm.tierLabel)} · 성공 ${vm.chancePctText} · ${escapeHtml(vm.statDelta.primaryStatText)} · 수수료 ${vm.fee.toLocaleString()}${catInline}
            </div>`;
      }

      const itemAffix = cardIdentified ? getEquipAffix(item.affixId, item) : null;
      const statText = !cardIdentified
        ? '미감정 봉인 (감정 주문서 필요)'
        : item.equipCategory === 'weapon'
          ? `공격 +${(tpl.atk || 0) + bonus.atk + (itemAffix?.atk || 0)}`
          : `방어 +${(tpl.def || 0) + bonus.def + (itemAffix?.def || 0)}`;
      const slotTagLabel = getEquipmentSlotLabel(item.slot || tpl.slot || 'weapon');
      const fullEquipTitle = formatAffixedEquipName(item.name, item.affixId, item.enchant, {
        identified: cardIdentified
      });
      const affixLineHtml = !cardIdentified
        ? `<div class="affix-badge-line" style="color:#fde047;">🔍 감정 시 접두 각인 (1~5단계) 해방</div>`
        : itemAffix
          ? `<div class="affix-badge-line" style="color:${itemAffix.color};">✦ ${escapeHtml(formatEquipAffixBadgeText(itemAffix.id, item))}</div>`
          : '';

      const info = document.createElement('div');
      info.innerHTML = `
        <div class="item-title ${titleCls}">${escapeHtml(fullEquipTitle)}</div>
        <div class="item-meta-line"><span class="inv-slot-chip">${escapeHtml(slotTagLabel)}</span> ${statText}</div>
        ${affixLineHtml}
        ${cardIdentified ? rateHtml : ''}
      `;

      top.appendChild(cvs);
      top.appendChild(info);
      card.appendChild(top);

      card.addEventListener('click', () => {
        if (enchantPendingScrollId) {
          if (!isValidEnchantTarget) {
            lastEnchantFeedback = {
              vaporized: false,
              text: '해당 두루마리로 강화할 수 없는 부위입니다.'
            };
            renderInventoryModal(GameEngine.getState());
            return;
          }

          const res = GameEngine.performEnchant(enchantPendingScrollId, item.uid);
          if (!res.ok) {
            lastEnchantFeedback = { vaporized: false, text: res.msg };
          } else if (res.result === 'success') {
            const jumpTxt = res.isBlessed && res.stepGain > 1
              ? ` (+${res.stepGain} 도약 성공!)`
              : ` (+${res.stepGain} 상승)`;
            lastEnchantFeedback = {
              vaporized: false,
              text: `✨ 강화 성공! [+${res.newEnchant} ${res.item.name}] 달성!${jumpTxt} (수수료 -${res.fee.toLocaleString()} 뎅)`
            };
          } else if (res.result === 'kept') {
            lastEnchantFeedback = {
              vaporized: false,
              text: `🛡 강화 실패 — 질주 구간 보호로 [+${res.oldEnchant} ${res.item.name}] 장비·단계 유지 (수수료 -${res.fee.toLocaleString()} 뎅)`
            };
          } else {
            lastEnchantFeedback = {
              vaporized: true,
              text: `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${res.lostName}, 수수료 -${res.fee.toLocaleString()} 뎅)`
            };
          }

          // 두루마리가 다 떨어졌으면 강화 커서 해제
          const remain = GameEngine.getState().player.consumables[enchantPendingScrollId] || 0;
          if (remain <= 0) setEnchantPendingMode(null);
          updateHud();
          renderInventoryModal(GameEngine.getState());
          maybeShowEnhanceResultPopup(res, tpl);
        } else {
          selectedInvUid = item.uid;
          renderInventoryModal(GameEngine.getState());
        }
      });

      eqGrid.appendChild(card);
    });

    listPane.appendChild(eqGrid);

    // 선택된 장비 상세 정보 및 장착/강화 버튼 패널 (우측 상세 패널)
    let renderedDetail = false;
    if (selectedInvUid && !enchantPendingScrollId) {
      const found = allEquips.find((x) => x.item.uid === selectedInvUid);
      if (found) {
        renderedDetail = true;
        const { item, isEquipped } = found;
        const tpl = GameData.EQUIP_TEMPLATES[item.templateId];
        const bonus = GameData.ENCHANT_RULES.getBonusStats(item);
        const detail = document.createElement('div');
        detail.className = 'item-detail-panel';
        const enchPrefix = item.enchant > 0 ? `+${item.enchant} ` : '';
        const scrollKey = item.equipCategory === 'weapon' ? 'weapon_scroll' : 'armor_scroll';
        const scrollCount = p.consumables[scrollKey] || 0;
        const blessCount = p.consumables.blessed_scroll || 0;

        const catParams = resolveCatalystUiParams(p);
        const normalVm = buildEnhanceAttemptViewModel({
          item,
          template: tpl,
          isBlessed: false,
          scrollCount,
          curBalance: curVal,
          scrollName: item.equipCategory === 'weapon' ? '무기 강화 두루마리' : '방어구 강화 두루마리',
          ...catParams
        });
        const blessVm = buildEnhanceAttemptViewModel({
          item,
          template: tpl,
          isBlessed: true,
          scrollCount: blessCount,
          curBalance: curVal,
          scrollName: '축복의 강화 서',
          ...catParams
        });
        const detailVolatileHtml = normalVm.isVolatile
          ? `<div class="forge-volatile-warning">${escapeHtml(normalVm.volatileWarningBadgeText)}</div>`
          : '';
        const detailTierHtml = normalVm.atCap
          ? `<div style="font-size:11.5px; color:${normalVm.textColor}; font-weight:800; margin-top:4px;">${escapeHtml(normalVm.tierLabel)}</div>`
          : `<div style="font-size:11.5px; color:${normalVm.textColor}; font-weight:800; margin-top:4px;">${escapeHtml(normalVm.tierLabel)} · 성공 ${normalVm.chancePctText} · ${escapeHtml(normalVm.statDelta.previewLine)}</div>`;
        const detailCatalystHtml =
          !normalVm.atCap && normalVm.catalystRequired
            ? `<div class="forge-catalyst-line ${normalVm.shortOfCatalyst ? 'insufficient' : ''}">🔮 귀속 촉매 [${escapeHtml(normalVm.catalystName)}]: <strong>보유 ${normalVm.catalystCount.toLocaleString()} / 필요 ${normalVm.requiredCatalystQty.toLocaleString()}개</strong></div>`
            : '';
        const detailDisableHtml =
          !normalVm.atCap && !normalVm.canAttempt && normalVm.disableReason
            ? `<div class="forge-disable-reason">⚠ ${escapeHtml(normalVm.disableReason)}</div>`
            : '';

        const itemIdentified = isEquipIdentified(item);
        const itemIsHeroPlus = isHeroOrAboveEquipment(item, tpl);
        const detailAffix = itemIdentified ? getEquipAffix(item.affixId, item) : null;
        const itemLocked = isEquipLocked(item);
        const detailFullTitle = formatAffixedEquipName(item.name, item.affixId, item.enchant, {
          identified: itemIdentified
        });
        const identifyEval = evaluateEquipIdentify({
          item,
          template: tpl,
          player: p
        });
        const detailAffixHtml = !itemIdentified
          ? `
            <div class="identify-callout-box" data-identify-callout="true">
              <div class="identify-callout-head">
                <span>🔍 미감정 ${escapeHtml(identifyEval.rarityLabel)} 장비 (${escapeHtml(identifyEval.slotGroupLabel)})</span>
                <span class="identify-scroll-chip ${identifyEval.scrollOwned > 0 ? '' : 'is-short'}">📜 감정 주문서 ${identifyEval.scrollOwned.toLocaleString()}장</span>
              </div>
              <div class="identify-callout-desc">
                감정 주문서 1장을 사용하면 <strong>8종 접두 각인 중 1종</strong>과 <strong>1단계(최소) ~ 5단계(최대)</strong> 능력치가 즉시 해방되며 결과 팝업으로 최소~최대 수치를 확인할 수 있습니다.
              </div>
              ${
                !identifyEval.canIdentify && identifyEval.reason
                  ? `<div class="reforge-reason-line">⚠ ${escapeHtml(identifyEval.reason)}</div>`
                  : ''
              }
            </div>
          `
          : detailAffix
            ? `
              <div class="affix-tier-detail-box" style="border-color:${escapeHtml(detailAffix.color)};" data-affix-tier-box="true">
                <div class="affix-tier-detail-head">
                  <strong style="color:${escapeHtml(detailAffix.color)};">
                    ✦ [${escapeHtml(detailAffix.prefix)}] ${detailAffix.tier}단계${detailAffix.isMaxTier ? ' ★MAX' : ''} · ${escapeHtml(detailAffix.summary)}
                  </strong>
                  <button type="button" class="btn-classic" id="btnDetailOpenIdentifyRange" style="padding:3px 9px; font-size:11.5px;">📊 5단계 수치표</button>
                </div>
                <div class="affix-tier-detail-range">
                  최소(1단계): <strong>${escapeHtml(detailAffix.minSummary)}</strong> &nbsp;~&nbsp; 최대(5단계): <strong style="color:#fde047;">${escapeHtml(detailAffix.maxSummary)}</strong>
                </div>
              </div>
            `
            : itemIsHeroPlus
              ? `<div style="margin:6px 0; display:flex; align-items:center; justify-content:space-between; gap:6px; font-size:12px; color:#cbd5e1;">
                   <span>💡 무접두 기본 장비입니다. [🔮 감정 재연마]로 1~5단계 접두 각인을 부여할 수 있습니다.</span>
                   <button type="button" class="btn-classic" id="btnDetailOpenIdentifyRange" style="padding:3px 9px; font-size:11.5px; flex-shrink:0;">📊 5단계 수치표</button>
                 </div>`
              : '';
        const detailIdentifyOrRandomHtml = '';
        const detailLockPillHtml = itemLocked
          ? `<span class="lock-status-pill" data-lock-status-pill="true">🔒 잠금 보호 중</span>`
          : '';

        const reforgeEval = evaluateEquipReforge({
          item,
          template: tpl,
          player: p,
          itemsById: GameData.ITEMS
        });
        const reforgeMatChipsHtml = [
          `<span class="reforge-mat-chip ${reforgeEval.shortOfCronia ? 'is-short' : ''}">💰 ${reforgeEval.croniaCost.toLocaleString()} 뎅</span>`,
          ...reforgeEval.materialChecks.map(
            (m) =>
              `<span class="reforge-mat-chip ${m.sufficient ? '' : 'is-short'}">${escapeHtml(m.name)} ${m.ownedQty.toLocaleString()}/${m.requiredQty.toLocaleString()}</span>`
          )
        ].join('');
        const reforgeCurrentText = detailAffix
          ? `[${detailAffix.prefix}] ${detailAffix.tier}단계 · ${detailAffix.summary}`
          : '미부여 (재연마 시 새 접두 + 1~5단계 100% 부여)';
        const reforgeBlockHtml =
          !reforgeEval.canReforge && reforgeEval.reason
            ? `<div class="reforge-reason-line">⚠ ${escapeHtml(reforgeEval.reason)}</div>`
            : '';
        const detailReforgeBoxHtml = `
          <div class="reforge-callout-box" data-reforge-callout="true">
            <div class="reforge-callout-head">
              <span>🔮 감정 재연마 (${escapeHtml(reforgeEval.label)} 등급)</span>
              <span class="reforge-guarantee-tag">새 접두 + 1~5단계 100% 추첨</span>
            </div>
            <div style="font-size:12px; color:${detailAffix ? detailAffix.color : '#cbd5e1'};">
              현재 각인: <strong>${escapeHtml(reforgeCurrentText)}</strong>
            </div>
            <div class="reforge-cost-strip">${reforgeMatChipsHtml}</div>
            ${reforgeBlockHtml}
          </div>
        `;

        detail.innerHTML = `
          <div class="item-detail-header">
            <strong style="color:#ffd86b; font-size:14.5px;">${itemLocked ? '🔒 ' : ''}${escapeHtml(detailFullTitle)}</strong>
            <span style="display:inline-flex; align-items:center; gap:6px;">
              ${detailLockPillHtml}
              <span style="font-size:11.5px; color:${normalVm.isVolatile ? '#f87171' : '#a99b84'};">안전 +${normalVm.effectiveSafeEnhance} · 상한 +${normalVm.maxEnhance}</span>
            </span>
          </div>
          ${detailVolatileHtml}
          ${detailAffixHtml}
          ${detailIdentifyOrRandomHtml}
          <div style="font-size:12.5px; color:#d6cfc2; margin-bottom:5px;">${tpl.desc}</div>
          <div style="font-size:12px; color:#86efac;">
            공격력 +${(tpl.atk || 0) + bonus.atk + (detailAffix?.atk || 0)} | 방어력 +${(tpl.def || 0) + bonus.def + (detailAffix?.def || 0)} | 추가 HP +${(tpl.bonusHp || 0) + bonus.hp + (detailAffix?.bonusHp || 0)}${(detailAffix?.mpRegenBonus || 0) > 0 ? ` | 초당 MP +${detailAffix.mpRegenBonus}` : ''}${Math.round((detailAffix?.undeadBonus || 0) * 100) > 0 ? ` | 언데드 피해 +${Math.round((detailAffix?.undeadBonus || 0) * 100)}%` : ''}
          </div>
          ${itemIdentified ? detailReforgeBoxHtml : ''}
          ${itemIdentified ? detailTierHtml : ''}
          ${itemIdentified ? detailCatalystHtml : ''}
          ${itemIdentified ? detailDisableHtml : ''}
          <div class="item-detail-actions" id="invDetailActions"></div>
        `;
        detailPane.appendChild(detail);

        const actWrap = detail.querySelector('#invDetailActions');
        const btnDetailIdr = detail.querySelector('#btnDetailOpenIdentifyRange');
        if (btnDetailIdr) {
          btnDetailIdr.onclick = () => {
            openModal('identifyrange', {
              uid: item.uid,
              item,
              returnModal: 'inventory'
            });
          };
        }

        if (!itemIdentified) {
          const btnIdentify = document.createElement('button');
          btnIdentify.id = 'btnIdentifyEquipNow';
          btnIdentify.className = 'btn-classic gold';
          btnIdentify.disabled = !identifyEval.canIdentify || identifyInFlight;
          btnIdentify.textContent = identifyInFlight
            ? '🔍 장비 감정 중...'
            : `🔍 감정 주문서로 감정하기 (보유 ${identifyEval.scrollOwned}장)`;
          btnIdentify.onclick = async () => {
            if (identifyInFlight || !identifyEval.canIdentify) return;
            identifyInFlight = true;
            renderInventoryModal(GameEngine.getState());
            try {
              const res = await GameEngine.identifyEquip?.(item.uid);
              if (res?.ok) {
                selectedInvUid = res.uid || item.uid;
                const af = res.newAffix;
                lastEnchantFeedback = {
                  vaporized: false,
                  text: `✨ [${res.fullName}] 감정 완료! [${af?.prefix || '감정'} ${res.affixTier}단계] ${af?.summary || ''} (최소 ${af?.minSummary || '-'} ~ 최대 ${af?.maxSummary || '-'})`
                };
                showIdentifyResultPopup(
                  res.popupModel ||
                    buildIdentifyResultPopupModel({
                      uid: res.uid || item.uid,
                      baseName: item.name,
                      affixId: res.newAffixId,
                      affixTier: res.affixTier,
                      rarity: res.rarity,
                      enhance: res.enhance,
                      scrollRemaining: res.scrollRemaining
                    })
                );
              } else {
                lastEnchantFeedback = {
                  vaporized: false,
                  text: `⚠ ${normalizeCurrencyText(res?.error || '장비 감정에 실패했습니다.')}`
                };
              }
            } finally {
              identifyInFlight = false;
              updateHud();
              if (activeModalType === 'inventory') {
                renderInventoryModal(GameEngine.getState());
              }
            }
          };
          actWrap.appendChild(btnIdentify);

          const btnOpenRangeForUnid = document.createElement('button');
          btnOpenRangeForUnid.id = 'btnOpenIdentifyRangeForUnid';
          btnOpenRangeForUnid.className = 'btn-classic arcane';
          btnOpenRangeForUnid.textContent = '📊 최소~최대 능력치 보기';
          btnOpenRangeForUnid.onclick = () => {
            openModal('identifyrange', {
              uid: item.uid,
              item,
              returnModal: 'inventory'
            });
          };
          actWrap.appendChild(btnOpenRangeForUnid);
        }

        const btnLockToggle = document.createElement('button');
        btnLockToggle.id = 'btnToggleEquipLock';
        btnLockToggle.className = itemLocked ? 'btn-classic gold' : 'btn-classic';
        btnLockToggle.textContent = itemLocked ? '🔓 잠금 해제' : '🔒 장비 잠금';
        btnLockToggle.onclick = () => {
          const r = GameEngine.toggleEquipLock?.(item.uid);
          if (r?.msg) {
            lastEnchantFeedback = { vaporized: false, text: r.msg };
          }
          updateHud();
          renderInventoryModal(GameEngine.getState());
        };
        actWrap.appendChild(btnLockToggle);

        const btnReforge = document.createElement('button');
        btnReforge.id = 'btnReforgeEquipAffix';
        btnReforge.className = 'btn-classic arcane';
        btnReforge.disabled = !reforgeEval.canReforge || reforgeInFlight;
        btnReforge.textContent = reforgeInFlight
          ? '🔮 감정 재연마 중...'
          : `🔮 감정 재연마 (${reforgeEval.croniaCost.toLocaleString()} 뎅)`;
        btnReforge.onclick = async () => {
          if (reforgeInFlight || !reforgeEval.canReforge) return;
          reforgeInFlight = true;
          renderInventoryModal(GameEngine.getState());
          try {
            const res = await GameEngine.reforgeEquipAffix?.(item.uid);
            if (res?.ok) {
              selectedInvUid = res.uid || item.uid;
              const prevAf = getEquipAffix(res.previousAffixId, res.previousAffixTier);
              const nextAf = res.newAffix || getEquipAffix(res.newAffixId, res.newAffixTier);
              const prevTxt = prevAf
                ? `[${prevAf.prefix}${res.previousAffixTier ? ` ${res.previousAffixTier}단계` : ''}]`
                : '[무접두]';
              const nextTxt = nextAf
                ? `[${nextAf.prefix}${res.newAffixTier ? ` ${res.newAffixTier}단계` : ''}] (${nextAf.summary})`
                : '[감정]';
              lastEnchantFeedback = {
                vaporized: false,
                text: `🔮 감정 재연마 완료! ${prevTxt} ➔ ${nextTxt} (-${Number(res.croniaCost || 0).toLocaleString()} 뎅)`
              };
            } else {
              lastEnchantFeedback = {
                vaporized: false,
                text: `⚠ ${normalizeCurrencyText(res?.error || '감정 재연마에 실패했습니다.')}`
              };
            }
          } finally {
            reforgeInFlight = false;
            updateHud();
            if (activeModalType === 'inventory') {
              renderInventoryModal(GameEngine.getState());
            }
          }
        };
        if (itemIdentified) {
          actWrap.appendChild(btnReforge);
        }
        if (!isEquipped && itemIdentified) {
          const isRingItem = item.slot === 'ring' || tpl.slot === 'ring';
          if (isRingItem) {
            const btnRing1 = document.createElement('button');
            btnRing1.className = 'btn-classic gold';
            btnRing1.textContent = '반지 1 장착';
            btnRing1.onclick = () => {
              const r = GameEngine.equipItemFromBag(item.uid, 'ring1');
              if (!r.ok) GameEngine.log(r.msg, 'warn');
              renderInventoryModal(GameEngine.getState());
            };
            actWrap.appendChild(btnRing1);

            const btnRing2 = document.createElement('button');
            btnRing2.className = 'btn-classic gold';
            btnRing2.textContent = '반지 2 장착';
            btnRing2.onclick = () => {
              const r = GameEngine.equipItemFromBag(item.uid, 'ring2');
              if (!r.ok) GameEngine.log(r.msg, 'warn');
              renderInventoryModal(GameEngine.getState());
            };
            actWrap.appendChild(btnRing2);
          } else {
            const btnEq = document.createElement('button');
            btnEq.className = 'btn-classic gold';
            btnEq.textContent = `${getEquipmentSlotLabel(item.slot || tpl.slot)} 장착`;
            btnEq.onclick = () => {
              const r = GameEngine.equipItemFromBag(item.uid);
              if (!r.ok) GameEngine.log(r.msg, 'warn');
              renderInventoryModal(GameEngine.getState());
            };
            actWrap.appendChild(btnEq);
          }
        } else {
          const btnUn = document.createElement('button');
          btnUn.className = 'btn-classic';
          btnUn.textContent = `${getEquipmentSlotLabel(item.slot)} 해제`;
          btnUn.onclick = () => {
            GameEngine.unequipSlot(item.slot);
            renderInventoryModal(GameEngine.getState());
          };
          actWrap.appendChild(btnUn);
        }

        // 바로 강화 버튼 (무기/방어구 강화 두루마리 + 수수료 반영)
        const atCap = normalVm.atCap;
        const normalFee = normalVm.fee;
        const blessFee = blessVm.fee;

        const btnEnc = document.createElement('button');
        btnEnc.className = 'btn-classic';
        btnEnc.disabled = !itemIdentified || !normalVm.canAttempt;
        btnEnc.textContent = atCap
          ? normalVm.tierLabel
          : `${item.equipCategory === 'weapon' ? '무기' : '방어구'} 강화 (${scrollCount}장 · ${normalFee.toLocaleString()} 뎅)`;
        btnEnc.onclick = () => {
          const res = GameEngine.performEnchant(scrollKey, item.uid);
          if (!res.ok) {
            lastEnchantFeedback = { vaporized: false, text: res.msg };
          } else if (res.result === 'success') {
            lastEnchantFeedback = {
              vaporized: false,
              text: `✨ [+${res.newEnchant} ${res.item.name}] +${res.stepGain} 강화 성공! (수수료 -${res.fee.toLocaleString()} 뎅)`
            };
          } else if (res.result === 'kept') {
            lastEnchantFeedback = {
              vaporized: false,
              text: `🛡 강화 실패 — 질주 구간 보호로 [+${res.oldEnchant} ${res.item.name}] 장비·단계 유지 (수수료 -${res.fee.toLocaleString()} 뎅)`
            };
          } else if (res.result === 'vaporized') {
            lastEnchantFeedback = {
              vaporized: true,
              text: res.volatileDestroyed
                ? `💥 불안정 고대 무구 강화 실패로 [${res.lostName}]이(가) 소멸하고 [심연 골편] +${res.salvageQty || 1}개가 환원되었습니다! (수수료 -${res.fee.toLocaleString()} 뎅)`
                : `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${res.lostName}, 수수료 -${res.fee.toLocaleString()} 뎅)`
            };
            selectedInvUid = null;
          }
          updateHud();
          renderInventoryModal(GameEngine.getState());
          maybeShowEnhanceResultPopup(res, tpl);
        };
        actWrap.appendChild(btnEnc);

        // 비전 도약 강화 서 바로 사용 버튼 (+2 즉시 도약)
        const leapScrollCount = Math.max(
          0,
          Math.floor(Number(p.consumables?.[ARCANE_LEAP_SCROLL_ID] || 0))
        );
        if (leapScrollCount > 0 && !atCap) {
          const leapVm = buildEnhanceAttemptViewModel({
            item,
            template: tpl,
            isBlessed: false,
            useLeapScroll: true,
            leapScrollCount,
            scrollCount,
            curBalance: curVal,
            scrollName: item.equipCategory === 'weapon' ? '무기 강화 두루마리' : '방어구 강화 두루마리',
            ...catParams
          });
          const btnLeap = document.createElement('button');
          btnLeap.className = 'btn-classic gold';
          btnLeap.disabled = !leapVm.canAttempt;
          btnLeap.textContent = `⚡ 비전 도약 강화 (${leapScrollCount}장 · ${leapVm.leapTargetPreview} · ${leapVm.fee.toLocaleString()} 뎅)`;
          btnLeap.onclick = () => {
            const res = GameEngine.performEnchant(scrollKey, item.uid, undefined, {
              useLeapScroll: true
            });
            if (!res.ok) {
              lastEnchantFeedback = { vaporized: false, text: res.msg };
            } else if (res.result === 'success') {
              lastEnchantFeedback = {
                vaporized: false,
                text: `⚡ 비전 도약 +${res.stepGain} 강화 성공! [+${res.oldEnchant} → +${res.newEnchant} ${res.item.name}]! (수수료 -${res.fee.toLocaleString()} 뎅)`
              };
            } else if (res.result === 'kept') {
              lastEnchantFeedback = {
                vaporized: false,
                text: `🛡 강화 실패 — 질주 구간 보호로 [+${res.oldEnchant} ${res.item.name}] 장비·단계 유지 (수수료 -${res.fee.toLocaleString()} 뎅)`
              };
            } else if (res.result === 'vaporized') {
              lastEnchantFeedback = {
                vaporized: true,
                text: res.volatileDestroyed
                  ? `💥 불안정 고대 무구 강화 실패로 [${res.lostName}]이(가) 소멸하고 [심연 골편] +${res.salvageQty || 1}개가 환원되었습니다! (수수료 -${res.fee.toLocaleString()} 뎅)`
                  : `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${res.lostName}, 수수료 -${res.fee.toLocaleString()} 뎅)`
              };
              selectedInvUid = null;
            }
            updateHud();
            renderInventoryModal(GameEngine.getState());
            maybeShowEnhanceResultPopup(res, tpl);
          };
          actWrap.appendChild(btnLeap);
        }

        // 축복의 강화서 바로 사용 버튼 (+1~+3 도약 + 수수료 반영)
        if (blessCount > 0 && !atCap) {
          const btnBless = document.createElement('button');
          btnBless.className = 'btn-classic gold';
          btnBless.disabled = !blessVm.canAttempt;
          btnBless.textContent = `축복 강화 (${blessCount}장, +1~+3 도약 · ${blessFee.toLocaleString()} 뎅)`;
          btnBless.onclick = () => {
            const res = GameEngine.performEnchant('blessed_scroll', item.uid);
            if (!res.ok) {
              lastEnchantFeedback = { vaporized: false, text: res.msg };
            } else if (res.result === 'success') {
              lastEnchantFeedback = {
                vaporized: false,
                text: `🌟 축복 +${res.stepGain} 도약 성공! -> [+${res.newEnchant} ${res.item.name}]! (수수료 -${res.fee.toLocaleString()} 뎅)`
              };
            } else if (res.result === 'kept') {
              lastEnchantFeedback = {
                vaporized: false,
                text: `🛡 강화 실패 — 질주 구간 보호로 [+${res.oldEnchant} ${res.item.name}] 장비·단계 유지 (수수료 -${res.fee.toLocaleString()} 뎅)`
              };
            } else if (res.result === 'vaporized') {
              lastEnchantFeedback = {
                vaporized: true,
                text: `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${res.lostName}, 수수료 -${res.fee.toLocaleString()} 뎅)`
              };
              selectedInvUid = null;
            }
            updateHud();
            renderInventoryModal(GameEngine.getState());
            maybeShowEnhanceResultPopup(res, tpl);
          };
          actWrap.appendChild(btnBless);
        }

        // 미장착 중복 전설 분해 (별철 +2) 버튼
        const isLegendItem =
          item.rarity === 'legend' ||
          item.grade === 'legendary' ||
          tpl.rarity === 'legend' ||
          tpl.grade === 'legendary';
        if (isLegendItem) {
          const itemsById = { ...GameData.CONSUMABLES, ...GameData.EQUIP_TEMPLATES };
          const bagIdx = isEquipped ? -1 : p.bagEquips.findIndex((eq) => eq.uid === item.uid);
          const salvageCheck = isEquipped
            ? { ok: false, code: 'ITEM_EQUIPPED' }
            : canSalvageDuplicateLegendary(p, bagIdx, itemsById);

          const btnSalvage = document.createElement('button');
          btnSalvage.id = 'btnSalvageLegendary';
          btnSalvage.className = 'btn-classic danger';
          btnSalvage.disabled = !salvageCheck.ok;
          btnSalvage.textContent = salvageCheck.ok
            ? `⚒ 분해 (별철 +${SALVAGE_STAR_IRON_YIELD})`
            : salvageCheck.code === 'ITEM_EQUIPPED'
              ? '⚒ 분해 불가 (장착 중)'
              : salvageCheck.code === 'ITEM_LOCKED'
                ? '🔒 분해 불가 (잠금 보호)'
                : '⚒ 분해 불가 (단일 보유)';
          btnSalvage.onclick = () => {
            const liveState = GameEngine.getState();
            const livePlayer = liveState.player;
            if (!livePlayer) return;
            const liveIdx = livePlayer.bagEquips.findIndex((eq) => eq.uid === item.uid);
            const liveItems = { ...GameData.CONSUMABLES, ...GameData.EQUIP_TEMPLATES };
            const sRes = salvageDuplicateLegendary(livePlayer, liveIdx, liveItems);
            if (!sRes.ok) {
              const reasonText =
                sRes.code === 'NOT_DUPLICATE'
                  ? '동일 전설을 2개 이상 보유해야 분해할 수 있습니다.'
                  : sRes.code === 'ITEM_EQUIPPED'
                    ? '장착 중인 전설 장비는 분해할 수 없습니다.'
                    : sRes.code === 'ITEM_LOCKED'
                      ? '잠금 보호 중인 전설 장비는 잠금을 해제한 뒤 분해할 수 있습니다.'
                      : '분해할 수 없는 아이템입니다.';
              lastEnchantFeedback = { vaporized: false, text: `⚠ ${reasonText}` };
            } else {
              selectedInvUid = null;
              SoundEngine.playGoldDrop();
              const matName = GameData.CONSUMABLES[sRes.materialId]?.name || '별철';
              lastEnchantFeedback = {
                vaporized: false,
                text: `⚒ 중복 전설 [${enchPrefix}${item.name}] 분해 완료! ${matName} +${sRes.addedQty}개 획득 (보유 ${sRes.newMaterialQty}개)`
              };
              GameEngine.log(
                `⚒ [전설 분해] [${enchPrefix}${item.name}] → ${matName} +${sRes.addedQty}개 획득!`,
                'drop'
              );
              GameEngine.saveCurrentCharacter(false);
            }
            updateHud();
            renderInventoryModal(GameEngine.getState());
          };
          actWrap.appendChild(btnSalvage);
        }

        const regColSet = new Set(sanitizeEquipCollection(p.equipCollection, GameData.ITEMS));
        const colSealCnt =
          (regColSet.has(makeCollectionKey(item.templateId, 'base')) ? 1 : 0) +
          (regColSet.has(makeCollectionKey(item.templateId, 'master')) ? 1 : 0);
        const btnColJump = document.createElement('button');
        btnColJump.className = colSealCnt < 2 ? 'btn-classic gold' : 'btn-classic';
        btnColJump.textContent =
          colSealCnt >= 2 ? '🏅 수집 도감 (2/2)' : `🏛 수집 도감 (${colSealCnt}/2)`;
        btnColJump.onclick = () => openModal('codex', `collection:${item.templateId}`);
        actWrap.appendChild(btnColJump);

        const btnCodexItem = document.createElement('button');
        btnCodexItem.className = 'btn-classic';
        btnCodexItem.textContent = '📍 획득처 도감';
        btnCodexItem.onclick = () => openModal('codex', item.templateId);
        actWrap.appendChild(btnCodexItem);
      }
    }

    if (!renderedDetail && split) {
      const hint = document.createElement('div');
      hint.className = 'modal-split-placeholder';
      hint.textContent = enchantPendingScrollId
        ? '좌측 장비 목록에서 강화할 대상을 선택하세요.'
        : '좌측 목록에서 장비를 선택하면 상세 능력치·장착·강화 조작이 이곳에 표시됩니다.';
      detailPane.appendChild(hint);
    }

    lastRenderedModalType = 'inventory';
    lastInventoryDomSig = computeInventoryDomSignature(p, {
      selectedInvUid,
      enchantPendingScrollId,
      feedbackText: lastEnchantFeedback?.text || '',
      isSplitModal: Boolean(currentLayoutState?.isSplitModal)
    });
    if (scrollSnap) {
      restoreModalScrollState(body, scrollSnap);
    } else {
      resetModalScrollToTop(body);
    }
  }

  // --------------------------------------------------------------------------
  // [모달 2] 10-슬롯 캐릭터 모형(페이퍼돌) 장비창 & 상세 스탯
  // --------------------------------------------------------------------------
  function renderEquipmentModal(st) {
    const p = st.player;
    const d = st.derivedStats;
    const body = els.modalBodyContent;
    const isSameModalRerender = lastRenderedModalType === 'equipment';
    const scrollSnap = isSameModalRerender ? captureModalScrollState(body) : null;

    if (!EQUIPMENT_SLOT_ORDER.includes(selectedEquipSlot)) {
      selectedEquipSlot = 'weapon';
    }

    const doll = buildPaperDollModel(p, GameData.EQUIP_TEMPLATES, GameData.ENCHANT_RULES);
    const activeSlotEntry = doll.bySlot[selectedEquipSlot] || doll.bySlot.weapon;
    const compatibleBag = getCompatibleBagEquipsForSlot(
      p.bagEquips,
      activeSlotEntry.slot,
      p,
      GameData.EQUIP_TEMPLATES
    );

    const renderSlotButtonHtml = (entry) => {
      const isSelected = entry.slot === activeSlotEntry.slot;
      const cls = [
        'paperdoll-slot-btn',
        entry.equipped ? 'is-equipped' : 'is-empty',
        entry.equipped ? `rarity-${escapeHtml(entry.rarity)}` : '',
        isSelected ? 'is-selected' : ''
      ]
        .filter(Boolean)
        .join(' ');
      const enhBadge =
        entry.equipped && entry.enchant > 0
          ? `<span class="pd-enh-badge ${entry.enchant >= 7 ? 'high' : ''}">+${entry.enchant}</span>`
          : '';
      const affixDot =
        entry.equipped && entry.affix
          ? `<span class="pd-affix-dot" style="background:${entry.affix.color};" title="${escapeHtml(entry.affixBadgeText)}"></span>`
          : '';
      const lockDot =
        entry.equipped && entry.locked
          ? `<span class="pd-lock-dot" title="잠금 보호 중">🔒</span>`
          : '';
      const awakenBadge =
        entry.awakenStar > 0
          ? `<span class="pd-awaken-badge ${entry.awakenResonant ? 'is-on' : 'is-off'}" title="${entry.awakenResonant ? `슬롯 각성 ★${entry.awakenStar}성 공명 발동 중` : `슬롯 각성 ★${entry.awakenStar}성 (영웅·전설 착용 시 발동)`}">★${entry.awakenStar}</span>`
          : '';
      const titleTip = entry.affixBadgeText
        ? `${entry.label}: ${entry.locked ? '🔒 ' : ''}${entry.setShortName ? `[${entry.setShortName} 세트] ` : ''}${entry.displayName} (${entry.affixBadgeText})`
        : `${entry.label}: ${entry.locked ? '🔒 ' : ''}${entry.setShortName ? `[${entry.setShortName} 세트] ` : ''}${entry.displayName}`;
      return `
        <button
          type="button"
          class="${cls}"
          data-pd-slot="${entry.slot}"
          title="${escapeHtml(titleTip)}"
          aria-pressed="${isSelected ? 'true' : 'false'}"
        >
          ${enhBadge}
          ${affixDot}
          ${lockDot}
          ${awakenBadge}
          <span class="pd-slot-icon-box" data-pd-slot-icon="${entry.slot}"></span>
          <span class="pd-slot-label">${escapeHtml(entry.shortLabel)}</span>
        </button>
      `;
    };

    const leftSlotsHtml = doll.leftSlots.map(renderSlotButtonHtml).join('');
    const rightSlotsHtml = doll.rightSlots.map(renderSlotButtonHtml).join('');

    const connectorLinesSvg = PAPERDOLL_CONNECTOR_LINES.map((ln) => {
      const slotInfo = doll.bySlot[ln.slot];
      const isSel = ln.slot === activeSlotEntry.slot;
      const isEq = Boolean(slotInfo?.equipped);
      const cls = isSel ? 'pd-conn-line active' : isEq ? 'pd-conn-line equipped' : 'pd-conn-line';
      return `<line class="${cls}" x1="${ln.x1}" y1="${ln.y1}" x2="${ln.x2}" y2="${ln.y2}" /><circle class="${cls}-dot" cx="${ln.x2}" cy="${ln.y2}" r="${isSel ? 3 : 2}" />`;
    }).join('');

    const safeModalLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(p.level) || 1)));
    const atMaxModalLv = isMaxLevel(safeModalLv);
    const expNeededModal = Math.max(1, GameData.getExpNeeded(safeModalLv));
    const curExpModal = atMaxModalLv ? 0 : Math.max(0, Math.floor(Number(p.exp) || 0));
    const expPctModal = atMaxModalLv
      ? 100
      : Math.max(0, Math.min(100, (curExpModal / expNeededModal) * 100));
    const expSummaryText = atMaxModalLv
      ? 'MAX (100%)'
      : `${curExpModal.toLocaleString()} / ${expNeededModal.toLocaleString()} (${expPctModal.toFixed(1)}%)`;

    // 선택 슬롯 인스펙터 HTML
    const activeStatParts = [];
    if (activeSlotEntry.totalAtk > 0) activeStatParts.push(`공격 +${activeSlotEntry.totalAtk}`);
    if (activeSlotEntry.totalDef > 0) activeStatParts.push(`방어 +${activeSlotEntry.totalDef}`);
    if (activeSlotEntry.totalHp > 0) activeStatParts.push(`HP +${activeSlotEntry.totalHp}`);
    if (activeSlotEntry.totalMp > 0) activeStatParts.push(`MP +${activeSlotEntry.totalMp}`);
    if (activeSlotEntry.critBonus > 0) {
      activeStatParts.push(`치명 +${Math.round(activeSlotEntry.critBonus * 100)}%`);
    }
    if (activeSlotEntry.hitBonus > 0) {
      activeStatParts.push(`명중 +${Math.round(activeSlotEntry.hitBonus * 100)}%`);
    }
    if (activeSlotEntry.mpRegenBonus > 0) {
      activeStatParts.push(`초당 MP +${activeSlotEntry.mpRegenBonus}`);
    }
    if (activeSlotEntry.undeadBonus > 0) {
      activeStatParts.push(`언데드 피해 +${Math.round(activeSlotEntry.undeadBonus * 100)}%`);
    }
    if (activeSlotEntry.bossTelegraphReduction > 0) {
      activeStatParts.push(`보스장판 -${Math.round(activeSlotEntry.bossTelegraphReduction * 100)}%`);
    }
    if (activeSlotEntry.bossDamageReduction > 0) {
      activeStatParts.push(`보스 피해 -${Math.round(activeSlotEntry.bossDamageReduction * 100)}%`);
    }
    if (activeSlotEntry.bossDamageBonus > 0) {
      activeStatParts.push(`보스 타격 +${Math.round(activeSlotEntry.bossDamageBonus * 100)}%`);
    }

    const pdReforgeEval = activeSlotEntry.equipped
      ? evaluateEquipReforge({
          item: activeSlotEntry.item,
          template: activeSlotEntry.template,
          player: p,
          itemsById: GameData.ITEMS
        })
      : null;
    const pdReforgeChipsHtml = pdReforgeEval
      ? [
          `<span class="reforge-mat-chip ${pdReforgeEval.shortOfCronia ? 'is-short' : ''}">💰 ${pdReforgeEval.croniaCost.toLocaleString()}</span>`,
          ...pdReforgeEval.materialChecks.map(
            (m) =>
              `<span class="reforge-mat-chip ${m.sufficient ? '' : 'is-short'}">${escapeHtml(m.name)} ${m.ownedQty}/${m.requiredQty}</span>`
          )
        ].join('')
      : '';
    const pdFeedbackHtml = pdEquipmentFeedback
      ? `<div style="margin-top:5px; font-size:11px; font-weight:700; color:${pdEquipmentFeedback.tone === 'err' ? '#fca5a5' : '#e9d5ff'};">${escapeHtml(pdEquipmentFeedback.text)}</div>`
      : '';

    const arStateForPd = GameEngine.getAncientRelicState?.();
    const activeSlotAwakenEval =
      arStateForPd?.slotEvaluations?.find((e) => e.slot === activeSlotEntry.slot) || null;
    const canAwakenActiveSlot = Boolean(activeSlotAwakenEval?.canAwaken);

    const activeDetailHtml = activeSlotEntry.equipped
      ? `
        <div class="pd-inspector-current">
          <span class="pd-inspector-icon rarity-${escapeHtml(activeSlotEntry.rarity)}" data-pd-inspector-icon="true"></span>
          <div class="pd-inspector-meta">
            <div class="pd-inspector-name ${activeSlotEntry.enchant >= 7 ? 'high-enchant' : ''}">
              ${activeSlotEntry.locked ? '🔒 ' : ''}${escapeHtml(activeSlotEntry.displayName)}
              ${
                activeSlotEntry.setDef
                  ? `<span style="margin-left:5px; padding:1px 6px; border-radius:999px; font-size:10.5px; font-weight:800; border:1px solid ${activeSlotEntry.setDef.auraColor}; color:${activeSlotEntry.setDef.auraColor}; background:rgba(15,23,42,0.75);">⚜ ${escapeHtml(activeSlotEntry.setDef.shortName)} 세트</span>`
                  : ''
              }
            </div>
            <div class="pd-inspector-stats">${escapeHtml(activeStatParts.join(' · ') || '기본 방어구')}</div>
            ${
              activeSlotEntry.affix
                ? `<div class="affix-badge-line" style="color:${activeSlotEntry.affix.color};">✦ ${escapeHtml(activeSlotEntry.affixBadgeText)} <span style="color:#94a3b8; font-size:11px;">(최소 ${escapeHtml(activeSlotEntry.affix.minSummary)} ~ 최대 ${escapeHtml(activeSlotEntry.affix.maxSummary)})</span></div>`
                : ''
            }
          </div>
          <div class="pd-inspector-actions">
            <button type="button" class="btn-classic gold pd-insp-btn" data-pd-open-enhance="${activeSlotEntry.slot}" title="이 착용 장비를 강화 탭 모루에 올려 즉시 강화">
              🔨 강화
            </button>
            <button type="button" class="btn-classic gold pd-insp-btn ${canAwakenActiveSlot ? 'is-awaken-ready' : ''}" data-pd-open-awaken="${activeSlotEntry.slot}" title="${escapeHtml(canAwakenActiveSlot ? `즉시 ★${activeSlotAwakenEval.targetStar}성 각성 가능!` : activeSlotAwakenEval?.reason || '이 부위의 슬롯 각성 제단 열기')}">
              ⚡ 각성${activeSlotEntry.awakenStar > 0 ? `(★${activeSlotEntry.awakenStar})` : canAwakenActiveSlot ? ' 가능!' : ''}
            </button>
            <button type="button" class="btn-classic pd-insp-btn ${activeSlotEntry.locked ? 'gold' : ''}" id="btnPdToggleLock" data-pd-lock-uid="${escapeHtml(activeSlotEntry.item.uid)}">
              ${activeSlotEntry.locked ? '🔓 잠금해제' : '🔒 잠금'}
            </button>
            <button type="button" class="btn-classic pd-insp-btn" data-unequip="${activeSlotEntry.slot}">해제</button>
          </div>
        </div>
        <div class="pd-inspector-reforge-bar">
          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:4px;">
            <span style="font-size:11px; font-weight:800; color:#e9d5ff;">🔮 감정 재연마:</span>
            ${pdReforgeChipsHtml}
          </div>
          <button
            type="button"
            class="btn-classic arcane"
            id="btnPdReforgeAffix"
            data-pd-reforge-uid="${escapeHtml(activeSlotEntry.item.uid)}"
            ${pdReforgeEval?.canReforge && !reforgeInFlight ? '' : 'disabled'}
            title="${escapeHtml(pdReforgeEval?.reason || '현재 옵션과 다른 새 감정 옵션 100% 확정 부여')}"
            style="padding:4px 9px; font-size:11px; flex-shrink:0;"
          >
            ${reforgeInFlight ? '🔮 재연마 중...' : '🔮 감정 재연마'}
          </button>
        </div>
        ${pdFeedbackHtml}
      `
      : `
        <div class="pd-inspector-empty" style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <span>현재 <strong>${escapeHtml(activeSlotEntry.label)}</strong> 부위가 비어 있습니다. 아래 가방 목록에서 착용하거나 <strong>[드랍 사냥터 찾기]</strong>로 획득 사냥터로 즉시 이동하세요.</span>
          <button type="button" class="btn-classic gold pd-insp-btn" data-pd-open-awaken="${activeSlotEntry.slot}">⚡ 슬롯 각성 확인${activeSlotEntry.awakenStar > 0 ? `(★${activeSlotEntry.awakenStar})` : ''}</button>
        </div>
      `;

    const bagOptionsHtml =
      compatibleBag.length > 0
        ? `
          <div class="pd-bag-swap-list">
            ${compatibleBag
              .map(
                (cand) => `
                  <div class="pd-bag-swap-row rarity-${escapeHtml(cand.rarity)}">
                    <span class="pd-swap-icon" data-pd-swap-icon="${escapeHtml(cand.item.uid)}"></span>
                    <div class="pd-swap-info">
                      <div class="pd-swap-name">
                        ${cand.locked ? '🔒 ' : ''}${escapeHtml(cand.displayName)}
                        ${
                          cand.setDef
                            ? `<span style="margin-left:4px; padding:0 5px; border-radius:999px; font-size:10px; font-weight:800; border:1px solid ${cand.setDef.auraColor}; color:${cand.setDef.auraColor};">⚜ ${escapeHtml(cand.setDef.shortName)} 세트</span>`
                            : ''
                        }
                      </div>
                      <div class="pd-swap-sub">${
                        cand.canEquipNow
                          ? `공격 +${(cand.template?.atk || 0) + (cand.affix?.atk || 0)} · 방어 +${(cand.template?.def || 0) + (cand.affix?.def || 0)}`
                          : escapeHtml(cand.blockReason)
                      }</div>
                      ${
                        cand.affix
                          ? `<div class="affix-badge-line" style="color:${cand.affix.color};">✦ ${escapeHtml(cand.affixBadgeText)}</div>`
                          : ''
                      }
                    </div>
                    <button
                      type="button"
                      class="btn-classic gold"
                      data-pd-equip-uid="${escapeHtml(cand.item.uid)}"
                      data-pd-equip-slot="${activeSlotEntry.slot}"
                      ${cand.canEquipNow ? '' : 'disabled'}
                      style="padding:4px 9px; font-size:11px; flex-shrink:0;"
                    >
                      ${activeSlotEntry.equipped ? '교체' : '장착'}
                    </button>
                  </div>
                `
              )
              .join('')}
          </div>
        `
        : `<div class="pd-bag-empty-hint">가방에 착용 가능한 ${escapeHtml(activeSlotEntry.label)} 장비가 없습니다. 우측 상단 [드랍 사냥터 찾기]로 드랍 몬스터와 확률을 확인하세요.</div>`;

    const alignScore = clampAlignment(p.alignment ?? st.social?.alignmentScore ?? 500);
    const alignSummary = getAlignmentEffectSummary(alignScore, safeModalLv);
    const onSanctuary = p.mapId === 'whisper_isle' || p.mapId === 'village';
    const shackleRemSec = Math.max(0, Math.ceil(Number(st.actorState?.sanctuaryShackleTimer || 0)));
    const deathPenaltyDesc = alignSummary.newbieProtected
      ? `0% (Lv.1~10 초보자 보호 · Lv.11+ 기준 ${alignSummary.baseGradeDeathExpLossPct}%)`
      : atMaxModalLv
        ? '0% (만렙 보호)'
        : `${alignSummary.deathExpLossPct}%${alignSummary.sanctuaryShackleSec > 0 ? ` · 성소 속박 ${alignSummary.sanctuaryShackleSec}초` : ''}`;
    const potionBonusDesc =
      alignSummary.potionHealBonusPct > 0
        ? `+${alignSummary.potionHealBonusPct}% 회복 효율 증가`
        : '기본 (100%)';
    const pvpBonusDesc =
      alignSummary.pvpDamageBonusPct > 0
        ? `대인 +${alignSummary.pvpDamageBonusPct}% (PvE 1.00x)`
        : '기본 (대인·PvE 1.00x)';
    const shopSurchargeDesc = alignSummary.isShopSurcharged
      ? `+${alignSummary.shopSurchargePct}% (${alignSummary.shopSurchargeMult.toFixed(2)}x 혼돈 할증)`
      : '할증 없음 (1.00x)';

    body.innerHTML = `
      <div class="equip-layout equip-layout-paperdoll">
        <div class="paperdoll-left-pane">
          <div class="paperdoll-chamber" data-paperdoll-chamber="true">
            <div class="paperdoll-chamber-head">
              <span>⚔ 영웅 장비 착용도</span>
              <span style="display:inline-flex; align-items:center; gap:6px;">
                <span class="paperdoll-count-pill">장착 ${doll.equippedCount} / ${doll.totalSlotCount} · 합계 +${doll.totalEnhance}</span>
                <button type="button" class="btn-classic gold" id="btnOpenCodexFromPdHead" style="padding:2px 8px; font-size:10.5px;">📜 드랍 도감</button>
              </span>
            </div>
            <div class="paperdoll-stage">
              <svg class="paperdoll-connector-svg" viewBox="0 0 320 340" preserveAspectRatio="none" aria-hidden="true">
                ${connectorLinesSvg}
              </svg>
              <div class="paperdoll-col left">${leftSlotsHtml}</div>
              <div class="paperdoll-hero-center">
                <div class="paperdoll-arch-frame">
                  <canvas class="paperdoll-hero-canvas" id="paperDollHeroCanvas" width="128" height="168"></canvas>
                </div>
                <div class="paperdoll-hero-caption">
                  <strong>Lv.${safeModalLv} ${escapeHtml(p.name)}</strong>
                  <span>${escapeHtml(p.className)}</span>
                </div>
              </div>
              <div class="paperdoll-col right">${rightSlotsHtml}</div>
            </div>
          </div>

          <div class="paperdoll-inspector" data-selected-slot="${activeSlotEntry.slot}">
            <div class="pd-inspector-head">
              <span>선택 부위: <strong>${escapeHtml(activeSlotEntry.label)}</strong></span>
              <span style="display:inline-flex; align-items:center; gap:5px; flex-wrap:wrap;">
                <button type="button" class="btn-classic arcane" id="btnOpenIdentifyRangeFromEq" style="padding:2px 8px; font-size:10.5px;">📊 감정 최소~최대 수치표</button>
                <button type="button" class="btn-classic gold" id="btnFindSlotDropsCodex" style="padding:2px 8px; font-size:10.5px;">📍 ${escapeHtml(activeSlotEntry.label)} 드랍 사냥터 찾기</button>
              </span>
            </div>
            ${activeDetailHtml}
            ${bagOptionsHtml}
          </div>

          <div style="margin-top:10px; display:flex; flex-wrap:wrap; gap:7px;">
            <button class="btn-classic gold" id="btnGoEnhanceTabFromEq" style="flex:1;">🔨 장비 강화 탭</button>
            <button class="btn-classic gold" id="btnGoAwakenTabFromEq" style="flex:1;">⚡ 장비 각성 · 유물 탭</button>
            <button class="btn-classic" id="btnGoInvFromEq" style="flex:1;">🎒 인벤토리</button>
            <button class="btn-classic" id="btnGoCraftFromEq" style="flex:1;">⚒ 철루 제작 공방</button>
            <button class="btn-classic" id="btnGoTalentFromEq" style="flex:1;">✦ 직업 특성 (${st.talents?.allocatedPoints ?? 0}/${st.talents?.earnedPoints ?? 0}pt)</button>
          </div>
        </div>

        <div class="paperdoll-right-pane">
          <div style="font-size:12.5px; font-weight:800; color:#cfa863; margin-bottom:7px;">영웅 전투 능력치</div>
          <div class="stats-summary-box">
            <div class="stat-line"><span>직업 / 레벨</span><strong>${p.className} (Lv.${safeModalLv}${atMaxModalLv ? ' MAX' : ''})</strong></div>
            <div class="stat-line"><span>경험치 (EXP)</span><strong>${expSummaryText}</strong></div>
            <div class="stat-line"><span>최대 HP / MP</span><strong data-eq-live-stat="hpMp">${d.maxHp.toLocaleString()} / ${d.maxMp.toLocaleString()}</strong></div>
            <div class="stat-line"><span>공격력 (ATK)</span><strong data-eq-live-stat="atk">${d.atk.toLocaleString()}</strong></div>
            <div class="stat-line"><span>방어력 (AC)</span><strong data-eq-live-stat="def">${d.def.toLocaleString()}</strong></div>
            <div class="stat-line"><span>치명타 확률</span><strong data-eq-live-stat="crit">${Math.round(d.crit * 100)}%</strong></div>
            <div class="stat-line"><span>공격 속도</span><strong data-eq-live-stat="atkSpeed">${d.atkSpeedMult.toFixed(2)}배</strong></div>
            <div class="stat-line"><span>이동 속도</span><strong data-eq-live-stat="moveSpeed">${d.moveSpeedMult.toFixed(2)}배</strong></div>
            <div class="stat-line"><span>몬스터 처치</span><strong data-eq-live-stat="kills">${(p.stats.kills || 0).toLocaleString()}마리</strong></div>
            <div class="stat-line"><span>보스 토벌</span><strong data-eq-live-stat="bossKills">${(p.stats.bossKills || 0).toLocaleString()}회</strong></div>
            ${
              Number(d.lifeOnHit || 0) > 0
                ? `<div class="stat-line"><span>적중 시 생명력 흡수</span><strong style="color:#f87171;">+${d.lifeOnHit} HP</strong></div>`
                : ''
            }
            ${
              Number(d.croniaGainBonus || 0) > 0
                ? `<div class="stat-line"><span>처치 뎅 보너스</span><strong style="color:#eab308;">+${Math.round(d.croniaGainBonus * 100)}%</strong></div>`
                : ''
            }
          </div>
          ${
            doll.setSummary?.activeSets?.length > 0
              ? doll.setSummary.activeSets
                  .map(
                    (setEntry) => `
                      <div class="pd-affix-summary-box" data-equip-set-box="${escapeHtml(setEntry.setId)}" style="border-color:${setEntry.auraColor}; margin-bottom:8px;">
                        <div class="pd-affix-summary-head" style="display:flex; justify-content:space-between; align-items:center; color:${setEntry.auraColor};">
                          <span>⚜ ${escapeHtml(setEntry.name)}</span>
                          <span style="font-size:11px; font-weight:800;">${setEntry.pieceCount} / ${setEntry.totalPieces}부위</span>
                        </div>
                        <div style="display:flex; flex-direction:column; gap:4px; margin-top:5px;">
                          ${setEntry.tiers
                            .map(
                              (tier) => `
                                <div style="font-size:11px; line-height:1.35; padding:3px 6px; border-radius:4px; background:${tier.unlocked ? 'rgba(251, 191, 36, 0.12)' : 'rgba(15, 23, 42, 0.45)'}; color:${tier.unlocked ? '#fef08a' : '#64748b'}; border-left:2px solid ${tier.unlocked ? setEntry.auraColor : '#334155'};">
                                  <strong>[${escapeHtml(tier.label)}]</strong> ${escapeHtml(tier.summary)}
                                </div>
                              `
                            )
                            .join('')}
                        </div>
                      </div>
                    `
                  )
                  .join('')
              : ''
          }
          ${
            doll.affixSummary.count > 0
              ? `
                <div class="pd-affix-summary-box">
                  <div class="pd-affix-summary-head">✦ 활성 감정 접두 각인 (${doll.affixSummary.count}부위)</div>
                  <div class="pd-affix-summary-pills">
                    ${doll.affixSummary.entries
                      .map(
                        (af) =>
                          `<span class="codex-affix-pill" style="border-color:${af.color}; color:${af.color};">${escapeHtml(getEquipmentSlotLabel(af.slot))}: ${escapeHtml(af.prefix)} (${escapeHtml(af.summary)})</span>`
                      )
                      .join('')}
                  </div>
                </div>
              `
              : ''
          }

          <div class="status-alignment-box ${alignSummary.group === 'chaos' ? 'is-chaos' : ''}" data-status-alignment-grade="${escapeHtml(alignSummary.grade)}">
            <div class="status-alignment-head">
              <span>⚖ 성향 등급 및 실효 보정</span>
              <span class="alignment-tag ${alignSummary.legacyTier} grade-${escapeHtml(alignSummary.grade)}">${escapeHtml(alignSummary.label)} (${alignSummary.score}점)</span>
            </div>
            <div class="stat-line"><span>사망 경험치 차감</span><strong>${escapeHtml(deathPenaltyDesc)}</strong></div>
            <div class="stat-line"><span>물약 회복 효율</span><strong>${escapeHtml(potionBonusDesc)}</strong></div>
            <div class="stat-line"><span>대인(PvP) 공격력</span><strong>${escapeHtml(pvpBonusDesc)}</strong></div>
            <div class="stat-line"><span>도라 상점 할증률</span><strong style="color:${alignSummary.isShopSurcharged ? '#f2c94c' : '#e6dec8'};">${escapeHtml(shopSurchargeDesc)}</strong></div>
            ${shackleRemSec > 0 ? `<div class="stat-line"><span>현재 성소 속박</span><strong style="color:#f2c94c;">포탈 재진입 제한 ${shackleRemSec}초 남음</strong></div>` : ''}
            ${
              onSanctuary && alignSummary.canAtoneInSanctuary
                ? `<div style="margin-top:8px;"><button type="button" class="btn-classic gold" id="btnOpenAtonementFromEq" style="width:100%;">🕯 [속죄 기원] 성소 뎅 헌납 · 중립 정화 열기</button></div>`
                : alignSummary.canAtoneInSanctuary
                  ? `<div style="margin-top:6px; font-size:11px; color:#cfa863;">💡 [속삭임 섬] 성소에서 뎅을 헌납해 중립(300점) 경계까지 [속죄 기원]이 가능합니다.</div>`
                  : ''
            }
          </div>
        </div>
      </div>
    `;

    // 중앙 캐릭터 모형 캔버스 렌더링
    const heroCanvas = body.querySelector('#paperDollHeroCanvas');
    if (heroCanvas) {
      drawPaperDollHeroCanvas(heroCanvas, p, SpriteAtlas, SpriteBank);
    }

    // 10개 페이퍼돌 슬롯 아이콘 마운트
    body.querySelectorAll('[data-pd-slot-icon]').forEach((box) => {
      const slot = box.dataset.pdSlotIcon;
      const entry = doll.bySlot[slot];
      if (!entry) return;
      mountPixelIconInElement(box, entry.iconKey, 28);
    });

    // 인스펙터 현재 장비 아이콘 마운트
    const inspIconBox = body.querySelector('[data-pd-inspector-icon]');
    if (inspIconBox && activeSlotEntry?.equipped) {
      mountPixelIconInElement(inspIconBox, activeSlotEntry.iconKey, 28);
    }

    // 가방 교체 후보 아이콘 마운트
    compatibleBag.forEach((cand) => {
      const box = body.querySelector(`[data-pd-swap-icon="${cand.item.uid}"]`);
      if (box) mountPixelIconInElement(box, cand.iconKey, 24);
    });

    // 페이퍼돌 슬롯 클릭 선택 (강화·각성 버튼은 modalBodyContent 이벤트 위임과 이중 연결)
    body.querySelectorAll('[data-pd-open-enhance]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const sl = btn.getAttribute('data-pd-open-enhance') || activeSlotEntry.slot;
        openModal('equipment', { tab: 'enhance', slot: sl });
      });
    });
    body.querySelectorAll('[data-pd-open-awaken]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const sl = btn.getAttribute('data-pd-open-awaken') || activeSlotEntry.slot;
        openModal('equipment', { tab: 'awakening', slot: sl });
      });
    });
    body.querySelectorAll('[data-pd-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSlot = btn.dataset.pdSlot;
        if (nextSlot && EQUIPMENT_SLOT_ORDER.includes(nextSlot)) {
          selectedEquipSlot = nextSlot;
          pdEquipmentFeedback = null;
          renderEquipmentModal(GameEngine.getState());
        }
      });
    });

    const btnPdLock = body.querySelector('#btnPdToggleLock');
    const btnOpenIdrEq = body.querySelector('#btnOpenIdentifyRangeFromEq');
    if (btnOpenIdrEq) {
      btnOpenIdrEq.onclick = () => {
        openModal('identifyrange', {
          uid: activeSlotEntry?.item?.uid || null,
          item: activeSlotEntry?.item || null,
          slotGroup:
            activeSlotEntry?.slot === 'weapon'
              ? 'weapon'
              : activeSlotEntry?.slot === 'ring1' ||
                  activeSlotEntry?.slot === 'ring2' ||
                  activeSlotEntry?.slot === 'necklace'
                ? 'accessory'
                : 'armor',
          returnModal: 'equipment'
        });
      };
    }
    if (btnPdLock) {
      btnPdLock.onclick = () => {
        const uid = btnPdLock.dataset.pdLockUid;
        const r = GameEngine.toggleEquipLock?.(uid);
        pdEquipmentFeedback = r?.ok ? { tone: 'ok', text: r.msg } : null;
        updateHud();
        renderEquipmentModal(GameEngine.getState());
      };
    }

    const btnPdReforge = body.querySelector('#btnPdReforgeAffix');
    if (btnPdReforge) {
      btnPdReforge.onclick = async () => {
        const uid = btnPdReforge.dataset.pdReforgeUid;
        if (!uid || reforgeInFlight) return;
        reforgeInFlight = true;
        renderEquipmentModal(GameEngine.getState());
        try {
          const res = await GameEngine.reforgeEquipAffix?.(uid);
          if (res?.ok) {
            const prevAf = getEquipAffix(res.previousAffixId, res.previousAffixTier);
            const nextAf = res.newAffix || getEquipAffix(res.newAffixId, res.newAffixTier);
            const prevTxt = prevAf
              ? `[${prevAf.prefix}${res.previousAffixTier ? ` ${res.previousAffixTier}단계` : ''}]`
              : '[무접두]';
            const nextTxt = nextAf
              ? `[${nextAf.prefix}${res.newAffixTier ? ` ${res.newAffixTier}단계` : ''}] (${nextAf.summary})`
              : '[감정]';
            pdEquipmentFeedback = {
              tone: 'ok',
              text: `🔮 감정 재연마 완료! ${prevTxt} ➔ ${nextTxt}`
            };
          } else {
            pdEquipmentFeedback = {
              tone: 'err',
              text: res?.error || '감정 재연마에 실패했습니다.'
            };
          }
        } finally {
          reforgeInFlight = false;
          updateHud();
          if (activeModalType === 'equipment') {
            renderEquipmentModal(GameEngine.getState());
          }
        }
      };
    }

    // 가방 장비 1클릭 장착/교체
    body.querySelectorAll('[data-pd-equip-uid]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uid = btn.dataset.pdEquipUid;
        const targetSlot = btn.dataset.pdEquipSlot;
        const r = GameEngine.equipItemFromBag(uid, targetSlot);
        if (!r.ok) GameEngine.log(r.msg, 'warn');
        updateHud();
        renderEquipmentModal(GameEngine.getState());
      });
    });

    // 장착 해제
    body.querySelectorAll('[data-unequip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        GameEngine.unequipSlot(btn.dataset.unequip);
        updateHud();
        renderEquipmentModal(GameEngine.getState());
      });
    });

    body.querySelector('#btnGoInvFromEq').onclick = () => openModal('inventory');
    const btnGoEnhTab = body.querySelector('#btnGoEnhanceTabFromEq');
    if (btnGoEnhTab) {
      btnGoEnhTab.onclick = () => openModal('equipment', { tab: 'enhance', slot: activeSlotEntry.slot });
    }
    const btnGoAwkTab = body.querySelector('#btnGoAwakenTabFromEq');
    if (btnGoAwkTab) {
      btnGoAwkTab.onclick = () => openModal('equipment', { tab: 'awakening', slot: activeSlotEntry.slot });
    }
    const btnGoCraft = body.querySelector('#btnGoCraftFromEq');
    if (btnGoCraft) btnGoCraft.onclick = () => openModal('forge', 'craft');
    const btnGoTalent = body.querySelector('#btnGoTalentFromEq');
    if (btnGoTalent) btnGoTalent.onclick = () => openModal('talent');
    const btnOpenAtone = body.querySelector('#btnOpenAtonementFromEq');
    if (btnOpenAtone) btnOpenAtone.onclick = () => openModal('atonement');
    const btnOpenCodexPdHead = body.querySelector('#btnOpenCodexFromPdHead');
    if (btnOpenCodexPdHead) {
      btnOpenCodexPdHead.onclick = () => openModal('codex', activeSlotEntry.slot);
    }
    const btnFindSlotDrops = body.querySelector('#btnFindSlotDropsCodex');
    if (btnFindSlotDrops) {
      btnFindSlotDrops.onclick = () => openModal('codex', activeSlotEntry.slot);
    }

    lastRenderedModalType = 'equipment';
    lastEquipmentDomSig = computeEquipmentDomSignature(p, d, {
      selectedEquipSlot,
      equipModeTab
    });
    if (scrollSnap) {
      restoreModalScrollState(body, scrollSnap);
    } else {
      resetModalScrollToTop(body);
    }
  }

  function renderAtonementModal(st) {
    const p = st.player;
    const body = els.modalBodyContent;
    if (!p || !body) return;

    const curVal = Math.max(0, Math.floor(Number(p.cur ?? p.gold ?? 0)));
    const alignScore = clampAlignment(p.alignment ?? st.social?.alignmentScore ?? 500);
    const alignSummary = getAlignmentEffectSummary(alignScore, p.level || 1);
    const maxSteps = Math.max(
      1,
      Math.ceil(Math.max(0, ATONEMENT_NEUTRAL_CAP_SCORE - alignScore) / ATONEMENT_POINTS_PER_STEP)
    );
    if (atonementSteps < 1) atonementSteps = 1;
    if (atonementSteps > maxSteps) atonementSteps = maxSteps;

    const ev = evaluateAlignmentAtonement({
      alignmentScore: alignScore,
      steps: atonementSteps,
      currentCur: curVal,
      mapId: p.mapId
    });

    const splitCls = currentLayoutState?.isSplitModal
      ? MODAL_SPLIT_CLASSES.splitState
      : MODAL_SPLIT_CLASSES.stackedState;

    const feedbackLine = atonementFeedback
      ? `<div class="shop-feedback-line is-${atonementFeedback.tone === 'err' ? 'err' : 'ok'}">${escapeHtml(atonementFeedback.text)}</div>`
      : !ev.canAtone
        ? `<div class="shop-feedback-line is-err">${escapeHtml(ev.reason || '속죄 기원을 진행할 수 없습니다.')}</div>`
        : `<div class="shop-feedback-line is-info">헌납한 뎅은 영구 소각되며 최대 중립(${ATONEMENT_NEUTRAL_CAP_SCORE}점) 경계까지만 정화됩니다.</div>`;

    body.innerHTML = `
      <div class="${MODAL_SPLIT_CLASSES.container} ${splitCls}" data-modal-split="true" data-atonement-modal="true">
        <div class="${MODAL_SPLIT_CLASSES.leftPane}">
          <div class="atonement-card">
            <div class="status-alignment-head">
              <span>🕯 속삭임 섬 성소 제단</span>
              <span class="alignment-tag ${alignSummary.legacyTier} grade-${escapeHtml(alignSummary.grade)}">${escapeHtml(alignSummary.label)} (${alignScore}점)</span>
            </div>
            <div class="stat-line"><span>현재 위치</span><strong>${escapeHtml(GameData.MAPS[p.mapId]?.name || p.mapId)}</strong></div>
            <div class="stat-line"><span>정화 상한 경계</span><strong>중립 (${ATONEMENT_NEUTRAL_CAP_SCORE}점 · 질서 매수 불가)</strong></div>
            <div class="stat-line"><span>현재 도라 상점 할증</span><strong>+${alignSummary.shopSurchargePct}% (${alignSummary.shopSurchargeMult.toFixed(2)}x)</strong></div>
            <div class="stat-line"><span>현재 사망 경험치 차감</span><strong>${alignSummary.deathExpLossPct}%${alignSummary.sanctuaryShackleSec > 0 ? ` · 성소 속박 ${alignSummary.sanctuaryShackleSec}초` : ''}</strong></div>
            <div class="stat-line"><span>단위 헌납 비용</span><strong>1점당 ${ATONEMENT_CRONIA_PER_POINT} 뎅 (1단계 +${ATONEMENT_POINTS_PER_STEP}점)</strong></div>
          </div>
        </div>
        <div class="${MODAL_SPLIT_CLASSES.rightPane}">
          <div class="atonement-card">
            <div class="shop-gold-strip">
              <span>보유 뎅</span>
              <strong>${curVal.toLocaleString()} 뎅</strong>
            </div>
            <div class="atonement-step-row" role="group" aria-label="속죄 기원 단계 조절">
              <button type="button" class="btn-classic atonement-step-btn" id="btnAtoneStepDec" ${atonementInFlight || !alignSummary.canAtoneInSanctuary || atonementSteps <= 1 ? 'disabled' : ''}>-1단계</button>
              <button type="button" class="btn-classic atonement-step-btn" id="btnAtoneStepOne" ${atonementInFlight || !alignSummary.canAtoneInSanctuary ? 'disabled' : ''}>1단계 (+${ATONEMENT_POINTS_PER_STEP})</button>
              <button type="button" class="btn-classic atonement-step-btn" id="btnAtoneStepInc" ${atonementInFlight || !alignSummary.canAtoneInSanctuary || atonementSteps >= maxSteps ? 'disabled' : ''}>+1단계</button>
              <button type="button" class="btn-classic gold atonement-step-btn" id="btnAtoneStepMax" ${atonementInFlight || !alignSummary.canAtoneInSanctuary ? 'disabled' : ''}>중립 최대</button>
            </div>
            <div class="atonement-cost-box">
              <div class="atonement-cost-line">
                <span>선택 기원 단계</span>
                <strong>${ev.effectiveSteps}단계 (성향 +${ev.recoveredPoints}점)</strong>
              </div>
              <div class="atonement-cost-line">
                <span>예상 성향 변화</span>
                <strong>${ev.prevScore}점 → ${ev.nextScore}점 [${escapeHtml(getAlignmentLabel(ev.nextScore))}]</strong>
              </div>
              <div class="atonement-cost-line">
                <span>소모(헌납 소각) 뎅</span>
                <strong style="color:#f2c94c;">${ev.croniaCost.toLocaleString()} 뎅</strong>
              </div>
              <div class="atonement-cost-line">
                <span>기원 후 잔여 뎅</span>
                <strong style="color:${ev.canAtone ? '#e6dec8' : '#c9302c'};">${ev.remainingCur.toLocaleString()} 뎅</strong>
              </div>
            </div>
            ${feedbackLine}
            <button type="button" class="btn-classic gold shop-confirm-btn" id="btnExecuteAtonement" ${ev.canAtone && !atonementInFlight ? '' : 'disabled'}>
              ${
                atonementInFlight
                  ? '성소 속죄 기원 진행 중...'
                  : ev.canAtone
                    ? `🕯 속죄 기원 실행 (-${ev.croniaCost.toLocaleString()} 뎅)`
                    : '속죄 기원 불가'
              }
            </button>
          </div>
        </div>
      </div>
    `;

    const setSteps = (next) => {
      if (atonementInFlight) return;
      atonementSteps = Math.max(1, Math.min(maxSteps, next));
      atonementFeedback = null;
      renderAtonementModal(GameEngine.getState());
    };
    const btnDec = body.querySelector('#btnAtoneStepDec');
    if (btnDec) btnDec.onclick = () => setSteps(atonementSteps - 1);
    const btnOne = body.querySelector('#btnAtoneStepOne');
    if (btnOne) btnOne.onclick = () => setSteps(1);
    const btnInc = body.querySelector('#btnAtoneStepInc');
    if (btnInc) btnInc.onclick = () => setSteps(atonementSteps + 1);
    const btnMax = body.querySelector('#btnAtoneStepMax');
    if (btnMax) btnMax.onclick = () => setSteps(maxSteps);

    const btnExec = body.querySelector('#btnExecuteAtonement');
    if (btnExec) {
      btnExec.onclick = async () => {
        if (atonementInFlight || !ev.canAtone) return;
        atonementInFlight = true;
        atonementFeedback = null;
        renderAtonementModal(GameEngine.getState());
        try {
          const res = await GameEngine.atoneAlignment?.(ev.effectiveSteps);
          if (res?.ok) {
            atonementFeedback = {
              tone: 'ok',
              text: `성향 +${res.recoveredPoints}점 정화 완료! (${res.previousScore} → ${res.alignmentScore} [${res.gradeLabel}], -${Number(res.burnedCur || 0).toLocaleString()} 뎅)`
            };
            atonementSteps = 1;
          } else {
            atonementFeedback = {
              tone: 'err',
              text: res?.error || '속죄 기원 처리에 실패했습니다.'
            };
          }
        } finally {
          atonementInFlight = false;
          updateHud();
          if (activeModalType === 'atonement') {
            renderAtonementModal(GameEngine.getState());
          }
        }
      };
    }
  }

  // --------------------------------------------------------------------------
  // [모달 3] 강화의 대장장이 철루 (전용 모루 인챈트 UI)
  // --------------------------------------------------------------------------
  function renderForgeModal(st) {
    const p = st.player;
    const curVal = Math.max(0, Math.floor(Number(p.cur ?? p.gold ?? 0)));
    const body = els.modalBodyContent;
    // 강화·대상 선택·주문서 전환 재렌더 시 보던 스크롤 위치 유지
    const forgeScrollSnap =
      (lastRenderedModalType === 'forge' ||
        (lastRenderedModalType === 'equipment' && equipModeTab === 'enhance')) &&
      body.childElementCount > 0
        ? captureModalScrollState(body)
        : null;

    const allEquips = [];
    EQUIPMENT_SLOT_ORDER.forEach((slotKey) => {
      const eq = p.equipment?.[slotKey];
      if (eq) allEquips.push(eq);
    });
    p.bagEquips.forEach((eq) => allEquips.push(eq));

    const scrollTpl = GameData.CONSUMABLES[forgeScrollId] || GameData.CONSUMABLES.weapon_scroll;
    const isBlessed = Boolean(scrollTpl.blessed);
    const validTargets = allEquips.filter((eq) =>
      scrollTpl.enchantTarget === 'any' || scrollTpl.enchantTarget === eq.equipCategory
    );

    if (!validTargets.some((e) => e.uid === forgeTargetUid)) {
      forgeTargetUid = validTargets[0]?.uid || null;
    }
    const targetItem = validTargets.find((e) => e.uid === forgeTargetUid) || null;
    const targetTpl = targetItem
      ? GameData.EQUIP_TEMPLATES[targetItem.templateId || targetItem.itemId] || null
      : null;
    const scrollCnt = Math.max(0, Math.floor(Number(p.consumables[forgeScrollId] || 0)));
    const leapScrollCnt = Math.max(
      0,
      Math.floor(Number(p.consumables?.[ARCANE_LEAP_SCROLL_ID] || 0))
    );
    const catParams = resolveCatalystUiParams(p);

    const forgeVm = buildEnhanceAttemptViewModel({
      item: targetItem,
      template: targetTpl,
      isBlessed,
      useLeapScroll: forgeUseLeapScroll,
      protectWithCatalyst: forgeProtectWithCatalyst,
      leapScrollCount: leapScrollCnt,
      scrollCount: scrollCnt,
      curBalance: curVal,
      scrollName: scrollTpl.name,
      ...catParams
    });
    const curEnchant = forgeVm.curEnchant;
    const maxEnhance = forgeVm.maxEnhance;
    const atCap = forgeVm.atCap;
    const requiredFee = forgeVm.fee;
    const volatileBannerHtml = forgeVm.isVolatile
      ? `<div class="forge-volatile-warning" data-volatile-warning="true">${escapeHtml(forgeVm.volatileWarningBadgeText)}</div>`
      : '';
    const leapToggleHtml = forgeVm.hasTarget
      ? `<label class="forge-leap-toggle ${forgeUseLeapScroll ? 'is-checked' : ''} ${leapScrollCnt <= 0 ? 'is-empty' : ''}" for="chkForgeUseLeapScroll">` +
        `<input type="checkbox" id="chkForgeUseLeapScroll" ${forgeUseLeapScroll ? 'checked' : ''} ${atCap ? 'disabled' : ''} />` +
        `<span class="equip-icon-frame rarity-hero" id="forgeLeapScrollIconSlot"></span>` +
        `<span class="forge-leap-toggle-copy">` +
        `<strong>${escapeHtml(forgeVm.leapToggleLabel)}</strong>` +
        `<span>예상 결과 미리보기: <strong>${escapeHtml(forgeVm.leapTargetPreview)}</strong>${forgeVm.tier === 'safe' ? ' · 안전 구간 100% 도약!' : ''}</span>` +
        `</span>` +
        `</label>`
      : '';
    const totalNeedWithProtect = forgeVm.protectWithCatalyst
      ? forgeVm.requiredCatalystQty
      : forgeVm.requiredCatalystQty + 2;
    const protectToggleHtml = forgeVm.protectAvailable
      ? `<label class="forge-leap-toggle ${forgeProtectWithCatalyst ? 'is-checked' : ''} ${catParams.catalystCount < totalNeedWithProtect ? 'is-empty' : ''}" for="chkForgeProtectWithCatalyst">` +
        `<input type="checkbox" id="chkForgeProtectWithCatalyst" ${forgeProtectWithCatalyst ? 'checked' : ''} ${atCap ? 'disabled' : ''} />` +
        `<span class="forge-leap-toggle-copy">` +
        `<strong>🛡 결속 파괴 보호 사용 (결속의 심연 결정 +2개 추가 소모)</strong>` +
        `<span>실패 시 장비·강화 단계 유지 (현재 필요 총 촉매: <strong>${totalNeedWithProtect}개</strong> · 보유 ${catParams.catalystCount.toLocaleString()}개)</span>` +
        `</span>` +
        `</label>`
      : '';
    const rateBadge = forgeVm.hasTarget
      ? `<div class="forge-rate-badge ${forgeVm.badgeClass}">${escapeHtml(forgeVm.badgeText)}</div>`
      : '';
    const statPreviewHtml =
      forgeVm.hasTarget && !atCap && forgeVm.statDelta?.previewLine
        ? `<div class="forge-stat-preview">⚔ ${escapeHtml(forgeVm.statDelta.previewLine)}</div>`
        : '';
    const feeLineHtml =
      forgeVm.hasTarget && !atCap
        ? `<div class="forge-fee-line ${forgeVm.shortOfFee ? 'insufficient' : ''}">
          💰 강화 수수료: <strong>${requiredFee.toLocaleString()} 뎅</strong> (보유: ${curVal.toLocaleString()} 뎅)
        </div>`
        : '';
    const catalystLineHtml =
      forgeVm.hasTarget && !atCap && forgeVm.catalystRequired
        ? `<div class="forge-catalyst-line ${forgeVm.shortOfCatalyst ? 'insufficient' : ''}">
          🔮 귀속 촉매 [${escapeHtml(forgeVm.catalystName)}]: <strong>보유 ${forgeVm.catalystCount.toLocaleString()} / 필요 ${forgeVm.requiredCatalystQty.toLocaleString()}개</strong>
        </div>`
        : '';
    const disableReason = forgeVm.disableReason;
    const canStrike = forgeVm.canAttempt;

    const equippedQuickStripHtml = `<div class="forge-equipped-quick-strip" id="forgeEquippedQuickStrip" role="group" aria-label="착용 중인 10부위 빠른 선택">` +
      EQUIPMENT_SLOT_ORDER.map((slotKey) => {
        const eq = p.equipment?.[slotKey] || null;
        const lbl = getEquipmentSlotLabel(slotKey);
        if (!eq) {
          return `<button type="button" class="forge-eq-quick-pill is-empty" disabled title="${escapeHtml(lbl)}: 미장착"><span>${escapeHtml(lbl)}</span><small>빈칸</small></button>`;
        }
        const enh = Math.max(0, Math.floor(Number(eq.enchant ?? eq.enhance ?? 0)));
        const isTarget = eq.uid === forgeTargetUid;
        const lk = isEquipLocked(eq);
        return `<button type="button" class="forge-eq-quick-pill rarity-${escapeHtml(eq.rarity || 'common')}${isTarget ? ' is-active' : ''}" data-forge-quick-slot="${slotKey}" title="${escapeHtml(`${lbl}: ${lk ? '🔒 ' : ''}+${enh} ${eq.name} (클릭 시 모루에 즉시 올림)`)}">` +
          `<span>${lk ? '🔒' : ''}${escapeHtml(lbl)}</span>` +
          `<strong>+${enh}</strong>` +
          `</button>`;
      }).join('') +
      `</div>`;

    body.innerHTML = `<div class="inv-gold-bar" style="flex-wrap:wrap;gap:6px"><span>보유 뎅: <strong>${curVal.toLocaleString()} 뎅</strong> · ${escapeHtml(catParams.catalystName)}: <strong>${catParams.catalystCount.toLocaleString()}개</strong> · 비전 도약 강화 서: <strong>${leapScrollCnt.toLocaleString()}개</strong></span><span style="font-size:11px;color:#cbb894">+7 이상 귀속 촉매 1개 소모 · 비전 도약 서 사용 시 +2 즉시 도약!</span></div>` +
      equippedQuickStripHtml +
      `<div class="sub-tabs">` +
      `<button class="sub-tab-btn ${forgeScrollId === 'weapon_scroll' ? 'active' : ''}" data-fscroll="weapon_scroll">무기 강화 두루마리 (${p.consumables.weapon_scroll || 0})</button>` +
      `<button class="sub-tab-btn ${forgeScrollId === 'armor_scroll' ? 'active' : ''}" data-fscroll="armor_scroll">방어구 강화 두루마리 (${p.consumables.armor_scroll || 0})</button>` +
      `<button class="sub-tab-btn ${forgeScrollId === 'blessed_scroll' ? 'active' : ''}" data-fscroll="blessed_scroll">축복의 강화 서 (${p.consumables.blessed_scroll || 0})</button></div>` +
      `<div class="forge-box">${volatileBannerHtml}<div style="font-size:12px;color:#d6c39d">"일반 무기 +6·방어구 +4까진 안전 강화, 불안정 고대 무구는 저강화부터 소멸 위험 대신 심연 골편 1개가 남는다네!"</div>` +
      `<div class="forge-slots"><div class="forge-slot ${scrollCnt > 0 ? 'filled' : ''}"><span class="equip-icon-frame rarity-rare" id="forgeScrollIconSlot"></span><strong style="color:#f2c94c">${scrollTpl.name}</strong><span>보유: ${scrollCnt}장 · ${forgeUseLeapScroll ? '비전 도약 +2 상승' : isBlessed ? '예상 +1~+3 도약' : '예상 +1 상승'}</span></div><span style="font-size:20px;color:#a66d46">+</span><div class="forge-slot ${targetItem ? 'filled' : ''}"><span class="equip-icon-frame rarity-${escapeHtml(targetItem?.rarity || 'common')}" id="forgeTargetIconSlot"></span><strong style="color:${forgeVm.isVolatile ? '#fca5a5' : '#fff7d6'}">${targetItem ? escapeHtml(formatAffixedEquipName(targetItem.name, targetItem.affixId, curEnchant)) : '대상 장비 없음'}</strong><span style="color:${forgeVm.isVolatile ? '#f87171' : '#9aa6b5'}">${targetItem ? `${targetItem.equipCategory === 'weapon' ? '무기' : '방어구'} (안전 +${forgeVm.effectiveSafeEnhance} · 상한 +${maxEnhance})` : '-'}</span></div></div>` +
      `${leapToggleHtml}${protectToggleHtml}${rateBadge}${statPreviewHtml}${feeLineHtml}${catalystLineHtml}${disableReason ? `<div class="forge-disable-reason">⚠ ${escapeHtml(disableReason)}</div>` : ''}` +
      `${lastEnchantFeedback ? `<div style="margin:8px 0;font-size:12.5px;font-weight:800;color:${lastEnchantFeedback.shattered ? '#fca5a5' : lastEnchantFeedback.vaporized ? '#93c5fd' : '#ffd86b'}">${escapeHtml(lastEnchantFeedback.text)}</div>` : ''}` +
      `<div style="display:flex;justify-content:center;flex-wrap:wrap;gap:8px"><button class="btn-classic gold" id="btnStrikeAnvil" style="padding:10px 24px;font-size:14px" ${canStrike ? '' : 'disabled'}>${escapeHtml(forgeVm.buttonLabel)}</button>${targetItem ? `<button type="button" class="btn-classic ${forgeVm.isLocked ? 'gold' : ''}" id="btnForgeToggleLock" style="padding:10px 14px;font-size:12.5px">${forgeVm.isLocked ? '🔓 잠금 해제' : '🔒 장비 잠금'}</button>` : ''}</div></div>` +
      `<div style="font-size:12px;font-weight:800;color:#cfa863;margin-bottom:6px">강화할 장비 선택 (착용 중 & 가방 장비)</div><div class="item-grid" id="forgeEquipGrid"></div>`;

    const rerenderForgeHost = () => {
      if (activeModalType === 'equipment' && equipModeTab === 'enhance') {
        renderActiveModal();
      } else {
        renderForgeModal(GameEngine.getState());
      }
    };

    body.querySelectorAll('[data-forge-quick-slot]').forEach((btn) => {
      btn.onclick = () => {
        const sl = btn.getAttribute('data-forge-quick-slot');
        const liveP = GameEngine.getState()?.player;
        if (!sl || !liveP?.equipment?.[sl]) return;
        selectedEquipSlot = sl;
        syncForgeSelectionWithEquippedSlot(liveP, sl);
        lastEnchantFeedback = null;
        rerenderForgeHost();
      };
    });

    body.querySelectorAll('[data-fscroll]').forEach((btn) => {
      btn.onclick = () => {
        forgeScrollId = btn.dataset.fscroll;
        lastEnchantFeedback = null;
        rerenderForgeHost();
      };
    });

    const chkLeap = body.querySelector('#chkForgeUseLeapScroll');
    if (chkLeap) {
      chkLeap.onchange = (ev) => {
        forgeUseLeapScroll = Boolean(ev.target.checked);
        lastEnchantFeedback = null;
        rerenderForgeHost();
      };
    }

    const chkProtect = body.querySelector('#chkForgeProtectWithCatalyst');
    if (chkProtect) {
      chkProtect.onchange = (ev) => {
        forgeProtectWithCatalyst = Boolean(ev.target.checked);
        lastEnchantFeedback = null;
        rerenderForgeHost();
      };
    }

    const forgeLeapIco = body.querySelector('#forgeLeapScrollIconSlot');
    if (forgeLeapIco) {
      mountPixelIconInElement(forgeLeapIco, 'scroll_arcane_leap', 20);
    }

    const forgeScrollIco = body.querySelector('#forgeScrollIconSlot');
    if (forgeScrollIco) {
      mountPixelIconInElement(forgeScrollIco, scrollTpl.iconType || scrollTpl.sprite || forgeScrollId, 20);
    }
    const forgeTargetIco = body.querySelector('#forgeTargetIconSlot');
    if (forgeTargetIco) {
      mountPixelIconInElement(
        forgeTargetIco,
        targetItem?.iconType || targetTpl?.iconType || targetTpl?.sprite || 'ui_forge',
        20
      );
    }

    const grid = body.querySelector('#forgeEquipGrid');
    validTargets.forEach((eq) => {
      const eqTpl = GameData.EQUIP_TEMPLATES[eq.templateId || eq.itemId] || null;
      const eqLv = Math.max(0, Math.floor(Number(eq.enchant) || 0));
      const eqCap = Number(eqTpl?.maxEnhance) || MAX_ENHANCE_LEVEL;
      const eqVm = buildEnhanceAttemptViewModel({
        item: eq,
        template: eqTpl,
        isBlessed,
        useLeapScroll: forgeUseLeapScroll,
        leapScrollCount: leapScrollCnt,
        scrollCount: scrollCnt,
        curBalance: curVal,
        scrollName: scrollTpl.name,
        ...catParams
      });
      const eqCatInline = eqVm.catalystRequired
        ? ` · 촉매 ${escapeHtml(eqVm.catalystRatioText)}`
        : '';
      const card = document.createElement('div');
      const eqLocked = isEquipLocked(eq);
      card.className = `item-slot-card rarity-${eq.rarity}${eqLocked ? ' is-locked-card' : ''} ${eq.uid === forgeTargetUid ? 'enchant-target-glow' : ''}`;
      if (eqLocked) {
        const lkBadge = document.createElement('span');
        lkBadge.className = 'locked-badge-chip';
        lkBadge.title = '잠금 보호 중';
        lkBadge.textContent = '🔒 잠금';
        card.appendChild(lkBadge);
      }
      const top = document.createElement('div');
      top.className = 'item-card-top';
      const cvs = document.createElement('canvas');
      cvs.width = 32;
      cvs.height = 32;
      drawUiIconToCanvas(cvs, eq.iconType || eqTpl?.iconType || eqTpl?.sprite || 'sword');
      const eqAffix = getEquipAffix(eq.affixId);
      const eqFullTitle = formatAffixedEquipName(eq.name, eq.affixId, eqLv);
      const eqAffixHtml = eqAffix
        ? `<div class="affix-badge-line" style="color:${eqAffix.color};">✦ ${escapeHtml(formatEquipAffixBadgeText(eqAffix.id))}</div>`
        : '';
      const txtBox = document.createElement('div');
      txtBox.innerHTML = `
        <div class="item-title ${eqLv >= 7 ? 'high-enchant' : ''}">${escapeHtml(eqFullTitle)}</div>
        <div class="item-meta-line">${eqVm.atCap ? escapeHtml(eqVm.tierLabel) : `${eqVm.chancePctText} · ${escapeHtml(eqVm.statDelta.primaryStatText)} · ${eqVm.fee.toLocaleString()} 뎅${eqCatInline}`}</div>
        ${eqAffixHtml}
      `;
      top.appendChild(cvs);
      top.appendChild(txtBox);
      card.appendChild(top);
      card.onclick = () => {
        forgeTargetUid = eq.uid;
        const eqSlotMatch = EQUIPMENT_SLOT_ORDER.find((sl) => p.equipment?.[sl]?.uid === eq.uid);
        if (eqSlotMatch) selectedEquipSlot = eqSlotMatch;
        lastEnchantFeedback = null;
        rerenderForgeHost();
      };
      grid.appendChild(card);
    });

    if (forgeScrollSnap) {
      restoreModalScrollState(body, forgeScrollSnap);
    }

    const btnForgeLock = body.querySelector('#btnForgeToggleLock');
    if (btnForgeLock && targetItem) {
      btnForgeLock.onclick = () => {
        const r = GameEngine.toggleEquipLock?.(targetItem.uid);
        if (r?.msg) {
          lastEnchantFeedback = { vaporized: false, shattered: false, text: r.msg };
        }
        updateHud();
        rerenderForgeHost();
      };
    }

    const strikeBtn = body.querySelector('#btnStrikeAnvil');
    if (strikeBtn) {
      strikeBtn.onclick = () => {
        if (!targetItem) return;
        const res = GameEngine.performEnchant(forgeScrollId, targetItem.uid, undefined, {
          useLeapScroll: forgeUseLeapScroll,
          protectWithCatalyst: forgeProtectWithCatalyst
        });
        if (!res.ok) {
          lastEnchantFeedback = { vaporized: false, shattered: false, text: res.msg };
        } else if (res.result === 'success') {
          const jumpLabel = res.useLeapScroll
            ? `⚡ +${res.stepGain} 비전 도약 성공!`
            : res.isBlessed && res.stepGain > 1
              ? `+${res.stepGain} 도약 성공!`
              : `+${res.stepGain} 강화 성공!`;
          lastEnchantFeedback = {
            vaporized: false,
            shattered: false,
            text: `✨ ${jumpLabel} [+${res.oldEnchant} → +${res.newEnchant} ${res.item.name}] (수수료 -${res.fee.toLocaleString()} 뎅)`
          };
        } else if (res.result === 'kept') {
          lastEnchantFeedback = {
            vaporized: false,
            shattered: false,
            text: `🛡 강화 실패 — 질주 구간 보호로 [+${res.oldEnchant} ${res.item.name}] 장비·단계 유지 (수수료 -${res.fee.toLocaleString()} 뎅)`
          };
        } else {
          lastEnchantFeedback = {
            vaporized: !res.volatileDestroyed,
            shattered: Boolean(res.volatileDestroyed),
            text: res.volatileDestroyed
              ? `💥 불안정 고대 무구 강화 실패로 [${res.lostName}]이(가) 붉은 파편으로 소멸하고 [심연 골편] +${res.salvageQty || 1}개가 환원되었습니다! (수수료 -${res.fee.toLocaleString()} 뎅)`
              : `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${res.lostName}, 수수료 -${res.fee.toLocaleString()} 뎅)`
          };
          forgeTargetUid = null;
        }
        updateHud();
        rerenderForgeHost();
        maybeShowEnhanceResultPopup(res, targetTpl);
      };
    }
  }

  // --------------------------------------------------------------------------
  // [모달 5] 도라의 잡화 상점 (Phase 2: 1~999 대량 구매 · 터치 숫자 키패드 · 서버 권위 RPC)
  // --------------------------------------------------------------------------
  function getShopCatalogItem(tab, itemId) {
    if (!itemId) return null;
    if (tab === 'consumables') return GameData.CONSUMABLES[itemId] || null;
    if (tab === 'equipment') return GameData.EQUIP_TEMPLATES[itemId] || null;
    return null;
  }

  function ensureShopSelection(tab) {
    if (tab !== 'consumables' && tab !== 'equipment') {
      shopSelectedItemId = null;
      shopKeypadState = null;
      return null;
    }
    const catalogIds =
      tab === 'consumables'
        ? GameData.SHOP_CATALOG.consumables
        : GameData.SHOP_CATALOG.equipment;
    if (!Array.isArray(catalogIds) || catalogIds.length === 0) {
      shopSelectedItemId = null;
      shopKeypadState = null;
      return null;
    }
    if (!shopSelectedItemId || !catalogIds.includes(shopSelectedItemId)) {
      shopSelectedItemId = catalogIds[0];
      shopKeypadState = null;
    }
    return getShopCatalogItem(tab, shopSelectedItemId);
  }

  function translateShopBuyError(code, fallback) {
    switch (code) {
      case 'INSUFFICIENT_CUR':
        return '보유 뎅이 부족합니다.';
      case 'STACK_LIMIT_EXCEEDED':
        return '아이템 최대 보유 한도(9,999개)를 초과할 수 없습니다.';
      case 'INVENTORY_FULL': {
        const bagCnt = GameEngine.getState()?.player?.bagEquips?.length || 0;
        if (bagCnt >= 150) {
          return bagCnt > 150
            ? `가방 용량 초과(${bagCnt}/150칸) — 가방을 비우기 전까지 새 아이템을 구매할 수 없습니다.`
            : '가방(150칸)이 가득 찼습니다 — 가방을 비우기 전까지 새 아이템을 구매할 수 없습니다.';
        }
        return '가방 빈 슬롯이 부족합니다.';
      }
      case 'QTY_LIMIT_EXCEEDED':
        return '1회 최대 구매 수량은 999개입니다.';
      case 'NON_STACKABLE_QTY_LIMIT':
        return '장비 아이템은 1회 1개만 구매할 수 있습니다.';
      case 'ITEM_NOT_IN_SHOP':
        return '상점에서 판매하지 않는 상품입니다.';
      case 'INVALID_SESSION':
        return '세션이 만료되었습니다. 새로고침 후 다시 입장해주세요.';
      case 'NETWORK_ERROR':
        return '네트워크 오류로 구매를 완료하지 못했습니다.';
      default:
        return normalizeCurrencyText(fallback || '구매 처리 중 오류가 발생했습니다.');
    }
  }

  function renderShopDetailPanel(st) {
    const detailSlot = els.modalBodyContent?.querySelector('#shopSplitDetailSlot');
    if (!detailSlot || !st?.player) return;

    const p = st.player;
    const curVal = Math.floor(p.cur ?? p.gold ?? 0);

    if (shopTab === 'sell') {
      detailSlot.innerHTML = `
        <div class="shop-gold-strip">
          <span>보유 뎅</span>
          <strong>${curVal.toLocaleString()} 뎅</strong>
        </div>
        <div class="modal-split-placeholder">
          좌측 목록에서 미장착 가방 장비를 선택해 즉시 판매할 수 있습니다.<br/>
          보유 미장착 장비: <strong>${p.bagEquips.length}개</strong> / 150칸${p.bagEquips.length >= 150 ? '<br/><span style="color:#fca5a5;">※ 가방(150칸)을 비워야 새 아이템 구매가 활성화됩니다.</span>' : ''}
        </div>
      `;
      return;
    }

    const tpl = ensureShopSelection(shopTab);
    if (!tpl) {
      detailSlot.innerHTML = `
        <div class="shop-gold-strip">
          <span>보유 뎅</span>
          <strong>${curVal.toLocaleString()} 뎅</strong>
        </div>
        <div class="modal-split-placeholder">구매할 상품을 좌측 목록에서 선택해주세요.</div>
      `;
      return;
    }

    const bounds = computeShopPurchaseBounds({ item: tpl, player: p });
    shopKeypadState = shopKeypadState
      ? reduceShopKeypadState(shopKeypadState, { type: 'SYNC_BOUNDS' }, bounds)
      : createShopKeypadState(bounds);
    const summary = computeShopPurchaseSummary(shopKeypadState, bounds);
    const keypadDisabled = !bounds.isStackable || !bounds.canBuy || shopBuyInFlight;
    const isEquip = !bounds.isStackable;
    const usable = isEquip ? (tpl.classes || []).includes(p.classId) : true;

    const metaLine = isEquip
      ? `공격 +${tpl.atk || 0} / 방어 +${tpl.def || 0} · ${usable ? '착용가능' : '타직업'}`
      : `현재 보유: ${bounds.currentOwned.toLocaleString()}개 · 1회 최대 ${bounds.maxAffordableQty.toLocaleString()}개`;

    const feedbackHtml = !summary.canBuy
      ? `<div class="shop-feedback-line is-err">${escapeHtml(summary.disabledReason || '구매 불가')}</div>`
      : shopFeedback
        ? `<div class="shop-feedback-line is-${shopFeedback.tone === 'err' ? 'err' : 'ok'}">${escapeHtml(shopFeedback.text)}</div>`
        : isEquip
          ? `<div class="shop-feedback-line is-info">장비 아이템은 1회 1개 고정 구매 (키패드 비활성)</div>`
          : `<div class="shop-feedback-line is-info">터치 키패드 또는 숫자키(0~9)·Enter로 대량 구매</div>`;

    const buyLabel = shopBuyInFlight
      ? '구매 처리 중...'
      : summary.canBuy
        ? `${summary.qty.toLocaleString()}개 구매 (${summary.totalCost.toLocaleString()} 뎅)`
        : '구매 불가';

    const holderBadgeHtml = bounds.isDiscounted
      ? `<div class="shop-sanctuary-discount-banner" data-sanctuary-discount-badge="true"><span>[성소 수호 감면 -${bounds.discountPct}%]</span><strong>${bounds.discountMult.toFixed(2)}x</strong></div>`
      : '';
    const surchargeBadgeHtml = bounds.isSurcharged
      ? `<div class="shop-chaos-surcharge-banner" data-chaos-surcharge-badge="true"><span>⚠ [혼돈 할증 적용 중] ${escapeHtml(bounds.alignmentLabel)}</span><strong>+${bounds.surchargePct}% (${bounds.surchargeMult.toFixed(2)}x)</strong></div>`
      : '';
    const unitPriceLabelHtml = bounds.isSurcharged
      ? `단가 ${bounds.unitPrice.toLocaleString()} 뎅 <span class="shop-surcharge-inline">(기본 ${bounds.baseUnitPrice.toLocaleString()} · +${bounds.surchargePct}%)</span>`
      : `단가 ${bounds.unitPrice.toLocaleString()} 뎅`;
    const surchargeBreakdownHtml = summary.isSurcharged && summary.surchargeAmount > 0
      ? `<div class="shop-cost-row"><span>혼돈 할증 소각</span><strong style="color:#f2c94c;">+${summary.surchargeAmount.toLocaleString()}</strong></div>`
      : '';

    detailSlot.innerHTML = `
      <div class="shop-detail-panel" data-shop-stackable="${bounds.isStackable ? 'true' : 'false'}" data-shop-surcharged="${bounds.isSurcharged ? 'true' : 'false'}">
        <div class="shop-gold-strip">
          <span>보유 뎅</span>
          <strong>${curVal.toLocaleString()} 뎅</strong>
        </div>
        ${surchargeBadgeHtml}
        ${holderBadgeHtml}

        <div class="shop-selected-card">
          <canvas class="shop-selected-icon" id="shopSelectedIconCanvas" width="32" height="32"></canvas>
          <div class="shop-selected-meta">
            <div class="shop-selected-title">${escapeHtml(tpl.name)}</div>
            <div class="shop-selected-sub">${escapeHtml(metaLine)}</div>
            <div class="shop-selected-price">${unitPriceLabelHtml}</div>
          </div>
          <span class="shop-cap-pill">${isEquip ? '1개 고정' : `MAX ${bounds.maxAffordableQty.toLocaleString()}`}</span>
        </div>

        <div class="shop-qty-summary">
          <div class="shop-qty-display" id="shopQtyDisplay" role="status" aria-live="polite" aria-label="선택 구매 수량">
            <span class="shop-qty-label">구매 수량</span>
            <strong class="shop-qty-value">${summary.qty.toLocaleString()}<span>개</span></strong>
          </div>
          <div class="shop-cost-breakdown">
            <div class="shop-cost-row">
              <span>총 구매 가격</span>
              <strong class="shop-cost-total">${summary.totalCost.toLocaleString()}</strong>
            </div>
            ${surchargeBreakdownHtml}
            <div class="shop-cost-row">
              <span>구매 후 잔여</span>
              <strong class="shop-cost-remain ${summary.canBuy ? '' : 'is-warn'}">${summary.remainingGold.toLocaleString()}</strong>
            </div>
          </div>
        </div>

        <div class="shop-quick-row" role="group" aria-label="빠른 수량 추가">
          ${SHOP_QUICK_DELTAS.map(
            (delta) =>
              `<button type="button" class="btn-classic shop-quick-btn" data-shop-add="${delta}" ${keypadDisabled ? 'disabled' : ''}>+${delta}</button>`
          ).join('')}
          <button type="button" class="btn-classic gold shop-quick-btn shop-max-btn" data-shop-action="MAX" ${keypadDisabled ? 'disabled' : ''}>최대(MAX)</button>
        </div>

        <div class="shop-keypad-grid ${keypadDisabled ? 'is-disabled' : ''}" role="group" aria-label="인게임 숫자 키패드">
          ${['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(
            (d) =>
              `<button type="button" class="shop-key-btn" data-shop-digit="${d}" ${keypadDisabled ? 'disabled' : ''}>${d}</button>`
          ).join('')}
          <button type="button" class="shop-key-btn is-fn" data-shop-action="CLEAR" ${keypadDisabled ? 'disabled' : ''}>C</button>
          <button type="button" class="shop-key-btn" data-shop-digit="0" ${keypadDisabled ? 'disabled' : ''}>0</button>
          <button type="button" class="shop-key-btn is-fn" data-shop-action="BACKSPACE" ${keypadDisabled ? 'disabled' : ''} aria-label="한 자리 지우기">⌫</button>
        </div>

        ${feedbackHtml}

        <button type="button" class="btn-classic gold shop-confirm-btn" id="btnShopConfirmBuy" ${summary.canBuy && !shopBuyInFlight ? '' : 'disabled'}>
          ${escapeHtml(buyLabel)}
        </button>
      </div>
    `;

    const iconCvs = detailSlot.querySelector('#shopSelectedIconCanvas');
    if (iconCvs) {
      drawUiIconToCanvas(iconCvs, tpl.iconType || tpl.sprite || tpl.id);
    }

    detailSlot.querySelectorAll('[data-shop-digit]').forEach((btn) => {
      btn.onclick = () => {
        applyShopKeypadAction({ type: 'DIGIT', digit: Number(btn.dataset.shopDigit) });
      };
    });

    detailSlot.querySelectorAll('[data-shop-add]').forEach((btn) => {
      btn.onclick = () => {
        applyShopKeypadAction({ type: 'ADD', delta: Number(btn.dataset.shopAdd) });
      };
    });

    detailSlot.querySelectorAll('[data-shop-action]').forEach((btn) => {
      btn.onclick = () => {
        applyShopKeypadAction({ type: btn.dataset.shopAction });
      };
    });

    const confirmBtn = detailSlot.querySelector('#btnShopConfirmBuy');
    if (confirmBtn) {
      confirmBtn.onclick = () => {
        void executeShopPurchase();
      };
    }
  }

  function applyShopKeypadAction(action) {
    if (shopBuyInFlight || activeModalType !== 'shop') return;
    if (shopTab !== 'consumables' && shopTab !== 'equipment') return;
    const st = GameEngine.getState();
    if (!st?.player) return;
    const tpl = ensureShopSelection(shopTab);
    if (!tpl) return;
    const bounds = computeShopPurchaseBounds({ item: tpl, player: st.player });
    shopFeedback = null;
    shopKeypadState = reduceShopKeypadState(shopKeypadState, action, bounds);
    renderShopDetailPanel(st);
  }

  async function executeShopPurchase() {
    if (shopBuyInFlight || activeModalType !== 'shop') return;
    if (shopTab !== 'consumables' && shopTab !== 'equipment') return;
    const st = GameEngine.getState();
    const p = st?.player;
    if (!p) return;

    const tpl = ensureShopSelection(shopTab);
    if (!tpl) return;
    const itemId = tpl.id || tpl.templateId;
    const bounds = computeShopPurchaseBounds({ item: tpl, player: p });
    shopKeypadState = shopKeypadState
      ? reduceShopKeypadState(shopKeypadState, { type: 'SYNC_BOUNDS' }, bounds)
      : createShopKeypadState(bounds);
    const summary = computeShopPurchaseSummary(shopKeypadState, bounds);

    if (!summary.canBuy || summary.qty < 1) {
      shopFeedback = { tone: 'err', text: summary.disabledReason || '구매할 수 없습니다.' };
      renderShopDetailPanel(st);
      return;
    }

    shopBuyInFlight = true;
    shopFeedback = null;
    renderShopDetailPanel(st);

    try {
      const activeToken = SessionManager.getToken() || StorageService.getSession()?.token || null;

      if (activeToken && typeof StorageService.buyShopItem === 'function') {
        // 사냥·창고 이동 직후 미저장 골드/인벤토리와 진행 중 세이브 큐를 서버와 먼저 맞춘 뒤 서버 권위 구매 RPC 실행
        await GameEngine.saveCurrentCharacter?.(true, { force: true });
        await StorageService.waitForPendingSaves?.();
        const buyRes = await StorageService.buyShopItem(itemId, summary.qty);

        if (!buyRes?.ok) {
          const msg = translateShopBuyError(buyRes?.code, buyRes?.error);
          shopFeedback = { tone: 'err', text: msg };
          GameEngine.log(`[상점] 구매 실패: ${msg}`, 'warn');
          return;
        }

        // 서버 권위 결과 즉시 반영 + 인벤토리/행 ID 정합 리로드
        const reloadRes = await GameEngine.reloadAuthoritativeCharacter?.({
          preserveLocalPosition: true
        });
        if (!reloadRes?.ok) {
          const curAfter = Math.max(0, Math.floor(Number(buyRes.cur ?? (p.cur - buyRes.total_cost))));
          p.cur = curAfter;
          p.gold = curAfter;
          if (bounds.isStackable) {
            p.consumables[itemId] = Number(buyRes.new_qty ?? ((p.consumables[itemId] || 0) + buyRes.qty));
          } else {
            const inst = GameData.instantiateEquip(itemId, 0);
            if (inst) p.bagEquips.push(inst);
          }
        }

        SoundEngine.playGoldDrop();
        const doneText = `${tpl.name} ${buyRes.qty.toLocaleString()}개 구매 완료 (-${buyRes.total_cost.toLocaleString()} 뎅)`;
        shopFeedback = { tone: 'ok', text: doneText };
        GameEngine.log(
          `[상점] ${tpl.name} ${buyRes.qty.toLocaleString()}개를 구매했습니다. (-${buyRes.total_cost.toLocaleString()} 뎅)`,
          bounds.isStackable ? 'gold' : 'drop'
        );
      } else {
        // 오프라인/로컬 테스트 폴백
        const nowCur = Math.floor(p.cur ?? p.gold ?? 0);
        if (nowCur < summary.totalCost) {
          shopFeedback = { tone: 'err', text: '보유 뎅이 부족합니다.' };
          return;
        }
        p.cur = nowCur - summary.totalCost;
        p.gold = p.cur;
        if (bounds.isStackable) {
          p.consumables[itemId] = (p.consumables[itemId] || 0) + summary.qty;
        } else {
          const inst = GameData.instantiateEquip(itemId, 0);
          if (inst) p.bagEquips.push(inst);
        }
        SoundEngine.playGoldDrop();
        shopFeedback = {
          tone: 'ok',
          text: `${tpl.name} ${summary.qty.toLocaleString()}개 구매 완료 (-${summary.totalCost.toLocaleString()} 뎅)`
        };
        GameEngine.log(
          `[상점] ${tpl.name} ${summary.qty.toLocaleString()}개를 구매했습니다. (-${summary.totalCost.toLocaleString()} 뎅)`,
          bounds.isStackable ? 'gold' : 'drop'
        );
        GameEngine.saveCurrentCharacter?.(true);
      }

      const nextBounds = computeShopPurchaseBounds({ item: tpl, player: GameEngine.getState().player });
      shopKeypadState = createShopKeypadState(nextBounds);
      updateHud();
    } finally {
      shopBuyInFlight = false;
      if (activeModalType === 'shop') {
        renderShopModal(GameEngine.getState());
      }
    }
  }

  function renderShopModal(st) {
    const p = st.player;
    const body = els.modalBodyContent;
    const useShopSplit = resolveShopModalSplit(currentLayoutState, {
      minSplitWidthPx: LAYOUT_THRESHOLDS.splitModalMinWidthPx
    });
    if (els.classicModalBox) {
      els.classicModalBox.classList.toggle('is-shop-split', useShopSplit);
    }
    const splitCls = useShopSplit
      ? MODAL_SPLIT_CLASSES.splitState
      : MODAL_SPLIT_CLASSES.stackedState;

    ensureShopSelection(shopTab);

    body.innerHTML = `
      <div class="${MODAL_SPLIT_CLASSES.container} shop-split-layout ${splitCls}" data-modal-split="true" data-shop-split="${useShopSplit ? 'true' : 'false'}">
        <div class="${MODAL_SPLIT_CLASSES.leftPane}">
          <div class="sub-tabs">
            <button type="button" class="sub-tab-btn ${shopTab === 'consumables' ? 'active' : ''}" data-stab="consumables">물약 · 두루마리</button>
            <button type="button" class="sub-tab-btn ${shopTab === 'equipment' ? 'active' : ''}" data-stab="equipment">무기 · 방어구</button>
            <button type="button" class="sub-tab-btn ${shopTab === 'sell' ? 'active' : ''}" data-stab="sell">장비 판매 (${p.bagEquips.length})</button>
          </div>
          <div class="shop-list" id="shopItemsList"></div>
        </div>
        <div class="${MODAL_SPLIT_CLASSES.rightPane}" id="shopSplitDetailSlot"></div>
      </div>
    `;

    body.querySelectorAll('[data-stab]').forEach((b) => {
      b.onclick = () => {
        if (shopBuyInFlight) return;
        shopTab = b.dataset.stab;
        shopSelectedItemId = null;
        shopKeypadState = null;
        shopFeedback = null;
        renderShopModal(GameEngine.getState());
      };
    });

    const listEl = body.querySelector('#shopItemsList');

    if (shopTab === 'consumables') {
      GameData.SHOP_CATALOG.consumables.forEach((id) => {
        const tpl = GameData.CONSUMABLES[id];
        if (!tpl) return;
        const isSelected = id === shopSelectedItemId;
        const row = document.createElement('button');
        row.type = 'button';
        row.className = `shop-row shop-selectable ${isSelected ? 'selected' : ''}`;
        row.dataset.shopItemId = id;

        const left = document.createElement('div');
        left.className = 'shop-item-left';
        const cvs = document.createElement('canvas');
        cvs.width = 32;
        cvs.height = 32;
        drawUiIconToCanvas(cvs, tpl.iconType || tpl.sprite || id);

        const effConsPrice = calcShopSurchargedUnitPrice(tpl.price, p.alignment, { isSanctuaryHolder: Boolean(p.isSanctuaryHolder) });
        const consSurcharged = effConsPrice > tpl.price;
        const txt = document.createElement('div');
        txt.className = 'shop-item-text';
        txt.innerHTML = `
          <div class="item-title">${escapeHtml(tpl.name)} <span style="font-size:11px; color:#93c5fd;">(보유: ${(p.consumables[id] || 0).toLocaleString()})</span></div>
          <div class="item-meta-line">${escapeHtml(tpl.desc)}</div>
          <div class="item-meta-line" style="color:#ffd86b; font-weight:700;">단가: ${effConsPrice.toLocaleString()} 뎅${consSurcharged ? ` <span class="shop-surcharge-inline">[혼돈 할증 적용 중]</span>` : ''}</div>
        `;
        left.appendChild(cvs);
        left.appendChild(txt);

        const badge = document.createElement('span');
        badge.className = `shop-select-badge ${isSelected ? 'active' : ''}`;
        badge.textContent = isSelected ? '선택됨' : '선택';

        row.appendChild(left);
        row.appendChild(badge);
        row.onclick = () => {
          if (shopBuyInFlight) return;
          if (shopSelectedItemId !== id) {
            shopSelectedItemId = id;
            shopKeypadState = null;
            shopFeedback = null;
            listEl.querySelectorAll('.shop-selectable').forEach((el) => {
              const on = el.dataset.shopItemId === id;
              el.classList.toggle('selected', on);
              const b = el.querySelector('.shop-select-badge');
              if (b) {
                b.classList.toggle('active', on);
                b.textContent = on ? '선택됨' : '선택';
              }
            });
            renderShopDetailPanel(GameEngine.getState());
          }
        };
        listEl.appendChild(row);
      });
    } else if (shopTab === 'equipment') {
      GameData.SHOP_CATALOG.equipment.forEach((tplId) => {
        const tpl = GameData.EQUIP_TEMPLATES[tplId];
        if (!tpl) return;
        const usable = tpl.classes.includes(p.classId);
        const isSelected = tplId === shopSelectedItemId;
        const row = document.createElement('button');
        row.type = 'button';
        row.className = `shop-row shop-selectable ${isSelected ? 'selected' : ''}`;
        row.dataset.shopItemId = tplId;

        const left = document.createElement('div');
        left.className = 'shop-item-left';
        const cvs = document.createElement('canvas');
        cvs.width = 32;
        cvs.height = 32;
        drawUiIconToCanvas(cvs, tpl.iconType || tpl.sprite || tplId);

        const effEqPrice = calcShopSurchargedUnitPrice(tpl.price, p.alignment, { isSanctuaryHolder: Boolean(p.isSanctuaryHolder) });
        const eqSurcharged = effEqPrice > tpl.price;
        const txt = document.createElement('div');
        txt.className = 'shop-item-text';
        txt.innerHTML = `
          <div class="item-title">[${tpl.rarity === 'rare' ? '희귀' : '일반'}] ${escapeHtml(tpl.name)} ${usable ? '<span style="color:#4ade80; font-size:10.5px;">(착용가능)</span>' : '<span style="color:#9ca3af; font-size:10.5px;">(타직업)</span>'}</div>
          <div class="item-meta-line">공격 +${tpl.atk || 0} / 방어 +${tpl.def || 0} | ${escapeHtml(tpl.desc)}</div>
          <div class="item-meta-line" style="color:#ffd86b; font-weight:700;">가격: ${effEqPrice.toLocaleString()} 뎅 · 1개 고정${eqSurcharged ? ` <span class="shop-surcharge-inline">[혼돈 할증 적용 중]</span>` : ''}</div>
        `;
        left.appendChild(cvs);
        left.appendChild(txt);

        const badge = document.createElement('span');
        badge.className = `shop-select-badge ${isSelected ? 'active' : ''}`;
        badge.textContent = isSelected ? '선택됨' : '선택';

        row.appendChild(left);
        row.appendChild(badge);
        row.onclick = () => {
          if (shopBuyInFlight) return;
          if (shopSelectedItemId !== tplId) {
            shopSelectedItemId = tplId;
            shopKeypadState = null;
            shopFeedback = null;
            listEl.querySelectorAll('.shop-selectable').forEach((el) => {
              const on = el.dataset.shopItemId === tplId;
              el.classList.toggle('selected', on);
              const b = el.querySelector('.shop-select-badge');
              if (b) {
                b.classList.toggle('active', on);
                b.textContent = on ? '선택됨' : '선택';
              }
            });
            renderShopDetailPanel(GameEngine.getState());
          }
        };
        listEl.appendChild(row);
      });
    } else {
      // 가방 장비 판매
      if (p.bagEquips.length === 0) {
        listEl.innerHTML = `<div style="padding:20px; text-align:center; color:#9ca3af;">판매할 수 있는 미장착 가방 장비가 없습니다.</div>`;
      } else {
        const prevCommon = partitionBagEquipsForBatchSell(p.bagEquips, {
          rarities: ['common'],
          protectAffixed: true,
          maxEnhance: 0,
          equipTemplates: GameData.EQUIP_TEMPLATES,
          itemsById: GameData.ITEMS
        });
        const prevRareDown = partitionBagEquipsForBatchSell(p.bagEquips, {
          rarities: ['common', 'rare'],
          protectAffixed: true,
          maxEnhance: 0,
          equipTemplates: GameData.EQUIP_TEMPLATES,
          itemsById: GameData.ITEMS
        });
        const prevHeroDown = partitionBagEquipsForBatchSell(p.bagEquips, {
          rarities: ['common', 'rare', 'hero'],
          protectAffixed: true,
          maxEnhance: 0,
          equipTemplates: GameData.EQUIP_TEMPLATES,
          itemsById: GameData.ITEMS
        });
        const quickSellBar = document.createElement('div');
        quickSellBar.className = 'inv-autosell-bar';
        quickSellBar.style.marginBottom = '8px';
        quickSellBar.innerHTML = `
          <span class="inv-autosell-title">⚡ 미강화(+0 · 감정제외) 일괄 매각:</span>
          <div style="display:flex; flex-wrap:wrap; gap:5px;">
            <button type="button" class="btn-classic" data-shop-batch="common" ${prevCommon.soldCount === 0 ? 'disabled' : ''}>일반 (${prevCommon.soldCount}개)</button>
            <button type="button" class="btn-classic" data-shop-batch="rare" ${prevRareDown.soldCount === 0 ? 'disabled' : ''}>희귀 이하 (${prevRareDown.soldCount}개)</button>
            <button type="button" class="btn-classic gold" data-shop-batch="hero" ${prevHeroDown.soldCount === 0 ? 'disabled' : ''}>영웅 이하 (${prevHeroDown.soldCount}개)</button>
          </div>
        `;
        quickSellBar.querySelectorAll('[data-shop-batch]').forEach((btn) => {
          btn.onclick = () => {
            const tier = btn.dataset.shopBatch;
            const rarities =
              tier === 'hero'
                ? ['common', 'rare', 'hero']
                : tier === 'rare'
                  ? ['common', 'rare']
                  : ['common'];
            GameEngine.batchSellBagEquips({ rarities, protectAffixed: true });
            updateHud();
            renderShopModal(GameEngine.getState());
          };
        });
        listEl.appendChild(quickSellBar);

        p.bagEquips.forEach((eq, idx) => {
          const tpl = GameData.EQUIP_TEMPLATES[eq.templateId];
          const sellVal = (tpl?.sellPrice || 100) + (eq.enchant || 0) * 250;
          const row = document.createElement('div');
          row.className = 'shop-row';
          const left = document.createElement('div');
          left.className = 'shop-item-left';
          const cvs = document.createElement('canvas');
          cvs.width = 32;
          cvs.height = 32;
          drawUiIconToCanvas(cvs, eq.iconType || tpl?.iconType || tpl?.sprite || eq.templateId);
          const sellFullName = formatAffixedEquipName(eq.name, eq.affixId, eq.enchant);
          const sellAffixText = eq.affixId ? formatEquipAffixBadgeText(eq.affixId) : '';
          const eqLocked = isEquipLocked(eq);
          const infoDiv = document.createElement('div');
          infoDiv.innerHTML = `
            <div class="item-title">${eqLocked ? '🔒 ' : ''}${escapeHtml(sellFullName)}</div>
            ${sellAffixText ? `<div class="item-meta-line" style="color:#a78bfa;">✦ ${escapeHtml(sellAffixText)}</div>` : ''}
            ${eqLocked ? `<div class="item-meta-line" style="color:#fde68a;">🔒 잠금 보호 중 (판매 차단)</div>` : ''}
            <div class="item-meta-line" style="color:#f2c94c;">매입가: ${sellVal.toLocaleString()} 뎅</div>
          `;
          left.appendChild(cvs);
          left.appendChild(infoDiv);
          const sellBtn = document.createElement('button');
          sellBtn.type = 'button';
          sellBtn.className = eqLocked ? 'btn-classic' : 'btn-classic danger';
          sellBtn.disabled = eqLocked;
          sellBtn.textContent = eqLocked ? '🔒 잠금' : '판매';
          row.appendChild(left);
          row.appendChild(sellBtn);
          sellBtn.onclick = () => {
            if (isEquipLocked(eq)) return;
            p.bagEquips.splice(idx, 1);
            p.cur = Math.floor(p.cur ?? p.gold ?? 0) + sellVal;
            p.gold = p.cur;
            SoundEngine.playGoldDrop();
            GameEngine.log(`[상점] ${sellFullName}을(를) 판매하여 +${sellVal.toLocaleString()} 뎅을 받았습니다.`, 'gold');
            GameEngine.saveCurrentCharacter(true);
            updateHud();
            renderShopModal(GameEngine.getState());
          };
          listEl.appendChild(row);
        });
      }
    }

    renderShopDetailPanel(st);
  }

  // --------------------------------------------------------------------------
  // [모달 6] 창고지기 도린의 금고 (아이템 및 뎅 보관 + 즉시 저장)
  // --------------------------------------------------------------------------
  function renderWarehouseModal(st) {
    const p = st.player;
    const wh = p.warehouse;
    const bagCur = Math.floor(p.cur ?? p.gold ?? 0);
    const whCur = Math.floor(wh.cur ?? wh.gold ?? 0);
    const body = els.modalBodyContent;

    body.innerHTML = `
      <div class="inv-gold-bar">
        <span>가방 뎅: <strong>${bagCur.toLocaleString()}</strong> | 창고 보관 뎅: <strong>${whCur.toLocaleString()}</strong></span>
        <div style="display:flex; gap:5px;">
          <button class="btn-classic" id="btnDepGold" ${bagCur < 1000 ? 'disabled' : ''}>1,000 맡기기</button>
          <button class="btn-classic" id="btnWitGold" ${whCur < 1000 ? 'disabled' : ''}>1,000 찾기</button>
        </div>
      </div>

      <div class="equip-layout">
        <div>
          <div style="font-size:12px; font-weight:800; color:#cfa863; margin-bottom:6px;">내 가방 장비 (클릭하여 보관)</div>
          <div class="shop-list" id="whBagList"></div>
        </div>
        <div>
          <div style="font-size:12px; font-weight:800; color:#cfa863; margin-bottom:6px;">창고 보관 장비 (${wh.equips.length} / 100개, 클릭하여 찾기)</div>
          <div class="shop-list" id="whVaultList"></div>
        </div>
      </div>
    `;

    body.querySelector('#btnDepGold').onclick = () => {
      if (typeof GameEngine.transferPersonalWarehouse === 'function') {
        void GameEngine.transferPersonalWarehouse({ action: 'deposit_cur', amount: 1000 });
        renderWarehouseModal(GameEngine.getState());
        return;
      }
      const nowBag = Math.floor(p.cur ?? p.gold ?? 0);
      const nowWh = Math.floor(wh.cur ?? wh.gold ?? 0);
      if (nowBag >= 1000) {
        p.cur = nowBag - 1000;
        p.gold = p.cur;
        wh.cur = nowWh + 1000;
        wh.gold = wh.cur;
        SoundEngine.playGoldDrop();
        GameEngine.saveCurrentCharacter(true, { force: true });
        updateHud();
        renderWarehouseModal(GameEngine.getState());
      }
    };
    body.querySelector('#btnWitGold').onclick = () => {
      if (typeof GameEngine.transferPersonalWarehouse === 'function') {
        void GameEngine.transferPersonalWarehouse({ action: 'withdraw_cur', amount: 1000 });
        renderWarehouseModal(GameEngine.getState());
        return;
      }
      const nowBag = Math.floor(p.cur ?? p.gold ?? 0);
      const nowWh = Math.floor(wh.cur ?? wh.gold ?? 0);
      if (nowWh >= 1000) {
        wh.cur = nowWh - 1000;
        wh.gold = wh.cur;
        p.cur = nowBag + 1000;
        p.gold = p.cur;
        SoundEngine.playGoldDrop();
        GameEngine.saveCurrentCharacter(true, { force: true });
        updateHud();
        renderWarehouseModal(GameEngine.getState());
      }
    };

    const isWarehouseFull = wh.equips.length >= 100;
    const bagEl = body.querySelector('#whBagList');
    if (p.bagEquips.length === 0) {
      bagEl.innerHTML = `<div style="font-size:11.5px; color:#9ca3af; padding:10px;">보관할 미장착 장비가 없습니다.</div>`;
    } else {
      p.bagEquips.forEach((eq, idx) => {
        const tpl = GameData.EQUIP_TEMPLATES[eq.templateId] || null;
        const identified = isEquipIdentified(eq);
        const div = document.createElement('div');
        div.className = 'shop-row';
        const left = document.createElement('div');
        left.className = 'shop-item-left';
        const frame = document.createElement('span');
        frame.className = `equip-icon-frame rarity-${eq.rarity || 'common'}`;
        mountPixelIconInElement(frame, eq.iconType || tpl?.iconType || tpl?.sprite || 'sword', 20);
        const titleSpan = document.createElement('span');
        titleSpan.className = 'item-title';
        titleSpan.textContent = `${isEquipLocked(eq) ? '🔒 ' : ''}${formatAffixedEquipName(eq.name, eq.affixId, eq.enchant, { identified })}`;
        if (identified && eq.affixId) {
          titleSpan.title = formatEquipAffixBadgeText(eq.affixId, eq);
        }
        left.appendChild(frame);
        left.appendChild(titleSpan);
        const depBtn = document.createElement('button');
        depBtn.className = 'btn-classic';
        depBtn.textContent = isWarehouseFull ? '만석' : '보관';
        depBtn.disabled = isWarehouseFull;
        div.appendChild(left);
        div.appendChild(depBtn);
        div.querySelector('button').onclick = () => {
          if (typeof GameEngine.transferPersonalWarehouse === 'function') {
            void GameEngine.transferPersonalWarehouse({
              action: 'deposit_equip',
              uid: eq.uid || '',
              index: idx
            });
            renderWarehouseModal(GameEngine.getState());
            return;
          }
          if (wh.equips.length >= 100) return;
          p.bagEquips.splice(idx, 1);
          wh.equips.push(eq);
          GameEngine.saveCurrentCharacter(true, { force: true });
          renderWarehouseModal(GameEngine.getState());
        };
        bagEl.appendChild(div);
      });
    }

    const vaultEl = body.querySelector('#whVaultList');
    if (wh.equips.length === 0) {
      vaultEl.innerHTML = `<div style="font-size:11.5px; color:#9ca3af; padding:10px;">창고가 비어 있습니다.</div>`;
    } else {
      wh.equips.forEach((eq, idx) => {
        const tpl = GameData.EQUIP_TEMPLATES[eq.templateId] || null;
        const identified = isEquipIdentified(eq);
        const div = document.createElement('div');
        div.className = 'shop-row';
        const left = document.createElement('div');
        left.className = 'shop-item-left';
        const frame = document.createElement('span');
        frame.className = `equip-icon-frame rarity-${eq.rarity || 'common'}`;
        mountPixelIconInElement(frame, eq.iconType || tpl?.iconType || tpl?.sprite || 'sword', 20);
        const titleSpan = document.createElement('span');
        titleSpan.className = 'item-title';
        titleSpan.textContent = `${isEquipLocked(eq) ? '🔒 ' : ''}${formatAffixedEquipName(eq.name, eq.affixId, eq.enchant, { identified })}`;
        if (identified && eq.affixId) {
          titleSpan.title = formatEquipAffixBadgeText(eq.affixId, eq);
        }
        left.appendChild(frame);
        left.appendChild(titleSpan);
        const wdBtn = document.createElement('button');
        wdBtn.className = 'btn-classic gold';
        wdBtn.textContent = '찾기';
        div.appendChild(left);
        div.appendChild(wdBtn);
        div.querySelector('button').onclick = () => {
          if (typeof GameEngine.transferPersonalWarehouse === 'function') {
            void GameEngine.transferPersonalWarehouse({
              action: 'withdraw_equip',
              uid: eq.uid || '',
              index: idx
            });
            renderWarehouseModal(GameEngine.getState());
            return;
          }
          if ((p.bagEquips?.length || 0) >= 150) {
            GameEngine.log(
              `⚠ 장비 가방(${p.bagEquips.length}/150칸)이 가득 차 창고에서 [${eq.name}]을(를) 찾을 수 없습니다.`,
              'warn'
            );
            return;
          }
          wh.equips.splice(idx, 1);
          p.bagEquips.push(eq);
          GameEngine.saveCurrentCharacter(true, { force: true });
          renderWarehouseModal(GameEngine.getState());
        };
        vaultEl.appendChild(div);
      });
    }
  }

  // --------------------------------------------------------------------------
  // [모달 7] 결의단 영웅 최대 20위 랭킹 & 서버 전광판 기록
  // --------------------------------------------------------------------------
  async function renderRankingModal(st) {
    await GameEngine.saveCurrentCharacter(true);
    const rankings = await StorageService.getRankings(st.session.secretCode, RANKING_MAX_LIMIT);
    const notices = await StorageService.getGlobalNotices(st.session.secretCode);
    const body = els.modalBodyContent;

    const rowModels = buildRankingRowsModel(rankings, st.player.nickname, RANKING_MAX_LIMIT);
    let rowsHtml = '';
    rowModels.forEach((row) => {
      rowsHtml += `
        <tr class="${row.isMe ? 'me-row' : ''}">
          <td><strong>${row.medal}</strong></td>
          <td style="color:#fff6dc; font-weight:700;">${escapeHtml(row.nickname)}</td>
          <td>${escapeHtml(row.className)}</td>
          <td>${escapeHtml(row.levelLabel || `Lv.${row.level}`)}</td>
          <td style="color:#ffd86b;">${escapeHtml(row.weaponText)}</td>
          <td>${row.bossKills}회</td>
          <td>${row.powerScore.toLocaleString()}</td>
        </tr>
      `;
    });

    const noticeHtml = notices.length === 0
      ? '<div style="color:#8c806d; font-size:11.5px;">아직 등록된 서버 전광판 알림이 없습니다. +7 강화나 보스 토벌에 도전하세요!</div>'
      : notices.slice(0, 6).map((n) =>
        `<div style="font-size:11.5px; padding:3px 0; color:${n.tone === 'red' ? '#fca5a5' : '#fde047'};">• ${escapeHtml(n.message)}</div>`
      ).join('');

    body.innerHTML = `
      <div class="inv-gold-bar">
        <span>비밀코드 <strong>[${escapeHtml(st.session.secretCode)}]</strong> 랭킹 표시: <strong>${rowModels.length} / ${RANKING_MAX_LIMIT}위</strong> (동시접속 정원 ${WORLD_MAX_CAPACITY}명)</span>
        <div style="display:flex; gap:5px; flex-wrap:wrap;">
          <button type="button" class="btn-classic gold" id="btnOpenAbyssRiftFromRank" style="padding:3px 9px; font-size:11px;">🌋 심연의 균열 랭킹·출정</button>
          <button type="button" class="btn-classic gold" id="btnOpenProofTowerFromRank" style="padding:3px 9px; font-size:11px;">🗼 증명의 탑 랭킹·도전</button>
        </div>
      </div>
      <div class="ranking-table-wrap">
        <table class="ranking-table">
          <thead>
            <tr>
              <th>순위</th>
              <th>닉네임</th>
              <th>직업</th>
              <th>레벨</th>
              <th>장착 무기</th>
              <th>보스</th>
              <th>전투력</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>

      <div style="margin-top:14px; padding:10px; background:#110e0b; border:1px solid #463927; border-radius:4px;">
        <div style="font-size:12px; font-weight:800; color:#cfa863; margin-bottom:5px;">📢 최근 서버 전광판 주요 기록</div>
        ${noticeHtml}
      </div>
    `;
    const btnOpenPtRank = body.querySelector('#btnOpenProofTowerFromRank');
    if (btnOpenPtRank) {
      btnOpenPtRank.addEventListener('click', () => openModal('prooftower', 'ranking'));
    }
    const btnOpenArrRank = body.querySelector('#btnOpenAbyssRiftFromRank');
    if (btnOpenArrRank) {
      btnOpenArrRank.addEventListener('click', () => openModal('abyssrift', 'ranking'));
    }
  }

  // --------------------------------------------------------------------------
  // [모달 8 & 9] 사냥터 빠른 이동 목록 빌더 + 자동사냥/버프 설정 모달
  // --------------------------------------------------------------------------
  const ZONE_DISPLAY_META = Object.freeze({
    whisper_isle: {
      order: 0,
      lvLabel: '전 레벨',
      desc: '잡화 상점 · 강화 대장간 · 창고가 위치한 평화 구역 (HP/MP 고속 회복)'
    },
    dawn_meadow: {
      order: 1,
      lvLabel: 'Lv.1~8 추천',
      isStarter: true,
      desc: '보스 미출현 초보 안전 파밍터 · 물약 흑자 및 기초 장비/초록물약 안정 수급'
    },
    waveend_isle: {
      order: 2,
      lvLabel: 'Lv.5~14',
      desc: '초급 해안 사냥터 · 오크 전사/해골 궁수/이리수인 및 필드 보스 출현'
    },
    ash_forest: {
      order: 3,
      lvLabel: 'Lv.6~22',
      desc: '초·중급 삼림 사냥터 · 오크~돌 골렘 서식 및 18처치마다 잿불왕 보스 강림'
    },
    scale_valley: {
      order: 4,
      lvLabel: 'Lv.14~26',
      desc: '중급 협곡 사냥터 · 반마족 궁수/돌 골렘 서식 및 영웅 장비·고룡의 잔해 파밍'
    },
    hellfire_plain: {
      order: 5,
      lvLabel: `Lv.24~${MAX_LEVEL}`,
      desc: '상급 화염 사냥터 · 불꽃 임프/잿빛 강령술사 서식 및 고효율 성장·재화 획득'
    }
  });

  function getOrderedZonesForTravel() {
    const maps = Object.values(GameData.MAPS || {});
    return [...maps].sort((a, b) => {
      const ordA =
        Number.isFinite(Number(a.sortOrder))
          ? Number(a.sortOrder)
          : (ZONE_DISPLAY_META[a.id]?.order ?? 50);
      const ordB =
        Number.isFinite(Number(b.sortOrder))
          ? Number(b.sortOrder)
          : (ZONE_DISPLAY_META[b.id]?.order ?? 50);
      if (ordA !== ordB) return ordA - ordB;
      return String(a.id).localeCompare(String(b.id));
    });
  }

  function buildZoneTravelListHtml(player) {
    const zones = getOrderedZonesForTravel();
    const rowsHtml = zones
      .map((z) => {
        const meta = ZONE_DISPLAY_META[z.id] || {};
        const isCurrent = player.mapId === z.id;
        const hasBoss = Boolean(
          !z.isSafeZone && z.hasBoss !== false && z.bossMonsterId && Number(z.killsForBoss) > 0
        );
        const isStarter = Boolean(!z.isSafeZone && (!hasBoss || meta.isStarter));
        const lvText = z.recommendedLevel || meta.lvLabel || (z.isSafeZone ? '전 레벨' : 'Lv.1~');
        const typeBadge = z.isSafeZone
          ? '<span class="zone-badge town">안전지대</span>'
          : hasBoss
            ? '<span class="zone-badge boss">보스 출현</span>'
            : `<span class="zone-badge noboss">${escapeHtml(z.zoneTag || '보스 없음 · 안전 파밍')}</span>`;

        const mobNames = Array.from(
          new Set(
            (z.spawnZones || [])
              .map((sz) => GameData.MONSTERS[sz.monsterId]?.name)
              .filter(Boolean)
          )
        );
        const fallbackDesc = z.isSafeZone
          ? '안전 휴식 및 정비 거점'
          : `출현: ${mobNames.join(', ') || '몬스터'}`;
        const descText = meta.desc || fallbackDesc;

        return `
          <div class="zone-travel-row ${isStarter ? 'starter-recommended' : ''} ${isCurrent ? 'current-zone' : ''}" data-zone-row="${escapeHtml(z.id)}">
            <div class="zone-travel-meta">
              <div class="zone-travel-title-line">
                <span class="zone-travel-name">${escapeHtml(z.name)}</span>
                <span class="zone-badge lv">${escapeHtml(lvText)}</span>
                ${typeBadge}
              </div>
              <div class="zone-travel-desc">${escapeHtml(descText)}</div>
            </div>
            <button type="button" class="btn-classic ${isStarter && !isCurrent ? 'gold' : ''} zone-travel-btn" data-enter-map="${escapeHtml(z.id)}" ${isCurrent ? 'disabled' : ''}>
              ${isCurrent ? '현재 위치' : '이동'}
            </button>
          </div>
        `;
      })
      .join('');

    return `<div class="zone-travel-list">${rowsHtml}</div>`;
  }

  function bindZoneTravelEvents(root) {
    root.querySelectorAll('[data-enter-map]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.enterMap;
        if (!targetId || !GameData.MAPS[targetId]) return;
        SoundEngine.playTeleport();
        GameEngine.enterMap(targetId);
        closeModal();
      });
    });
  }

  function renderWorldMapModal(st) {
    const p = st.player;
    const body = els.modalBodyContent;
    body.innerHTML = `
      <div class="inv-gold-bar">
        <span>현재 지역: <strong>${escapeHtml(GameData.MAPS[p.mapId]?.name || p.mapId)}</strong></span>
        <span style="font-size:11px; color:#86efac;">💡 저레벨·절전 자동사냥은 [새벽 수련 평원]을 추천합니다.</span>
      </div>
      ${buildZoneTravelListHtml(p)}
    `;
    bindZoneTravelEvents(body);
  }

  function renderAutoSettingModal(st) {
    const p = st.player;
    p.autoSettings = { ...(p.autoSettings || {}), ...sanitizeAutoSettings(p.autoSettings) };
    const cfg = p.autoSettings;
    const body = els.modalBodyContent;

    const curFov = GameEngine.getCameraFovPreset?.() || 'wide';
    const fovOptionsHtml = Object.values(CAMERA_FOV_PRESETS)
      .map(
        (preset) =>
          `<option value="${preset.id}" ${preset.id === curFov ? 'selected' : ''}>${preset.label}</option>`
      )
      .join('');

    const uiScaleOptionsHtml = UI_SCALE_PRESET_ORDER.map((id) => {
      const pItem = UI_SCALE_PRESETS[id];
      return `<option value="${pItem.id}" ${pItem.id === currentUiScalePreset ? 'selected' : ''}>${pItem.label}</option>`;
    }).join('');

    const splitCls = currentLayoutState?.isSplitModal
      ? MODAL_SPLIT_CLASSES.splitState
      : MODAL_SPLIT_CLASSES.stackedState;

    body.innerHTML = `
      <div class="${MODAL_SPLIT_CLASSES.container} ${splitCls}" data-modal-split="true">
        <div class="${MODAL_SPLIT_CLASSES.leftPane}">
          <div class="setting-group">
            <div style="font-size:13px; font-weight:800; color:#ffd86b; margin-bottom:6px;">🔍 화면 · 인터페이스(HUD) 크기 설정</div>
            <div class="setting-row">
              <span>인터페이스(HUD) 배율 (모바일 64%·74% 슬림 조절 지원)</span>
              <select id="selUiScalePreset" class="social-select">${uiScaleOptionsHtml}</select>
            </div>
            <div class="setting-row">
              <span>사냥터 카메라 시야 배율 (짧은 축 기준 · 12타일 경계 보호)</span>
              <select id="selCameraFovPreset" class="social-select">${fovOptionsHtml}</select>
            </div>
          </div>

          <div class="setting-group">
            <div style="font-size:13px; font-weight:800; color:#ffd86b; margin-bottom:6px;">🧪 자동 생존 및 이동 주문서 현황</div>
            <div class="setting-row">
              <span>붉은 회복약 자동 복용 HP 기준: <strong id="lblAutoPot" style="color:#4ade80;">${cfg.autoPotionPct}%</strong> 이하</span>
              <input type="range" id="rngAutoPot" min="20" max="90" step="5" value="${cfg.autoPotionPct}" />
            </div>
            <div class="setting-row">
              <span>이동 주문서 보유: <strong>속삭임 귀환 서 ${getUnifiedScrollStock(p.consumables, 'return')}장</strong> · <strong>무작위 도약 서 ${getUnifiedScrollStock(p.consumables, 'leap')}장</strong></span>
            </div>
          </div>

          <div class="setting-group">
            <div style="font-size:13px; font-weight:800; color:#ffd86b; margin-bottom:6px;">⚡ 자동 버프 유지 (자동사냥 · 교전 중 만료 시)</div>
            <div class="setting-row">
              <span>초록물약(속도 향상) 자동 재사용 (보유: ${p.consumables.haste_potion || 0}개)</span>
              <input type="checkbox" id="chkAutoGreenPotion" ${cfg.autoGreenPotion ? 'checked' : ''} />
            </div>
          </div>

          <div class="setting-group">
            <div style="font-size:13px; font-weight:800; color:#ffd86b; margin-bottom:6px;">⚔ [AUTO] 자동사냥 세부 동작</div>
            ${buildAutoPolicyPanelHtml(cfg)}
            <div class="setting-row">
              <span>주변 드롭 장비 자동 줍기 (뎅·소모품·재료는 처치 즉시 획득)</span>
              <input type="checkbox" id="chkAutoLoot" ${cfg.autoLoot ? 'checked' : ''} />
            </div>
          </div>
        </div>

        <div class="${MODAL_SPLIT_CLASSES.rightPane}">
          <div class="setting-group">
            <div style="font-size:13px; font-weight:800; color:#ffd86b; margin-bottom:6px;">🌀 사냥터 선택 및 즉시 이동</div>
            ${buildZoneTravelListHtml(p)}
          </div>

          <div class="setting-group" style="display:flex; flex-wrap:wrap; gap:8px; justify-content:space-between;">
            <button class="btn-classic gold" id="btnQuickPortal">
              🌀 ${
                p.mapId === 'whisper_isle'
                  ? p.level <= 8 && GameData.MAPS.dawn_meadow
                    ? '새벽 수련 평원(초보 안전파밍) 즉시 이동'
                    : '잿빛 숲(사냥터) 즉시 이동'
                  : '속삭임 섬(안전지대) 즉시 이동'
              }
            </button>
            <button class="btn-classic" id="btnSwitchChar">
              🚪 저장 후 캐릭터 변경(성문으로)
            </button>
          </div>
        </div>
      </div>
    `;

    const selUiScale = body.querySelector('#selUiScalePreset');
    if (selUiScale) {
      selUiScale.onchange = (e) => {
        const applied = applyUiScalePreset(e.target.value, true);
        const effPct = Math.round(
          resolveEffectiveUiClusterScale({
            layoutState: currentLayoutState,
            presetId: applied
          }) * 100
        );
        GameEngine.log(
          `[UI 크기] 인터페이스 배율이 '${UI_SCALE_PRESETS[applied]?.label || applied}' (${effPct}%)로 적용되었습니다.`,
          'info'
        );
      };
    }

    const selFov = body.querySelector('#selCameraFovPreset');
    if (selFov) {
      selFov.onchange = (e) => {
        const nextPreset = GameEngine.setCameraFovPreset?.(e.target.value) || 'wide';
        if (els.fovToggleLabel) {
          els.fovToggleLabel.textContent = CAMERA_FOV_PRESETS[nextPreset]?.shortLabel || '넓은 시야';
        }
        GameEngine.log(
          `[카메라 시야] '${CAMERA_FOV_PRESETS[nextPreset]?.label || nextPreset}'로 전환되었습니다.`,
          'info'
        );
      };
    }

    const persistAuto = () => {
      saveStoredAutoSettings(cfg);
      updateHud();
    };
    const rngPot = body.querySelector('#rngAutoPot');
    const lblPot = body.querySelector('#lblAutoPot');
    if (rngPot) {
      rngPot.oninput = () => {
        cfg.autoPotionPct = Number(rngPot.value);
        if (lblPot) lblPot.textContent = `${cfg.autoPotionPct}%`;
        persistAuto();
      };
    }

    bindAutoPolicyPanel(
      body,
      (patch) => {
        Object.assign(cfg, patch);
        cfg.autoUseSkill = cfg.autoAttackSkill !== false || cfg.autoSurvivalSkill !== false;
        persistAuto();
        GameEngine.saveCurrentCharacter(true);
      },
      {
        onBatchSellNow: () => {
          GameEngine.batchSellBagEquips();
          updateHud();
          renderAutoSettingModal(GameEngine.getState());
        },
        onRunRestockNow: async () => {
          await GameEngine.runAutoRestockNow?.({ returnToMap: false });
          updateHud();
          if (activeModalType === 'autosetting') {
            renderAutoSettingModal(GameEngine.getState());
          }
        },
        onOpenHuntReport: () => {
          openModal('huntreport');
        }
      }
    );

    body.querySelector('#chkAutoGreenPotion').onchange = (e) => {
      cfg.autoGreenPotion = Boolean(e.target.checked);
      persistAuto();
      updateHud();
      GameEngine.saveCurrentCharacter(true);
    };
    body.querySelector('#chkAutoLoot').onchange = (e) => {
      cfg.autoLoot = e.target.checked;
      persistAuto();
      GameEngine.saveCurrentCharacter(true);
    };

    bindZoneTravelEvents(body);

    body.querySelector('#btnQuickPortal').onclick = () => {
      SoundEngine.playTeleport();
      if (p.mapId === 'whisper_isle') {
        const dest = p.level <= 8 && GameData.MAPS.dawn_meadow ? 'dawn_meadow' : 'ash_forest';
        GameEngine.enterMap(dest);
      } else {
        GameEngine.enterMap('whisper_isle');
      }
      closeModal();
    };

    body.querySelector('#btnSwitchChar').onclick = async () => {
      await GameEngine.saveCurrentCharacter(false);
      await GameEngine.disconnectMultiplayer();
      SessionManager.clearSession();
      window.location.reload();
    };
  }

  // ==========================================================================
  // [Stage 4] 소셜 허브 알림 배지 · 접속 유저 상호작용/PvP · 소셜 UI 패널 4종
  // ==========================================================================
  const CLASS_KOR_MAP = { knight: '철갑기사', elf: '숲의 엘프', wizard: '흑마법사', dark: '그림자 암살자' };
  const SOCIAL_ERR_MAP = {
    ACTION_IN_FLIGHT: '이전 요청을 처리 중입니다.',
    INVALID_SESSION: '세션이 만료되었습니다. 다시 입장해주세요.',
    ALREADY_IN_PARTY: '이미 소속된 파티가 있습니다.',
    TARGET_ALREADY_IN_PARTY: '대상이 이미 다른 파티 소속입니다.',
    PARTY_FULL: '파티 정원(4명)이 가득 찼습니다.',
    NOT_PARTY_LEADER: '파티장만 초대할 수 있습니다.',
    INVITE_NOT_FOUND: '유효한 파티 초대가 없습니다.',
    SELF_TRADE_NOT_ALLOWED: '자기 자신과는 거래할 수 없습니다.',
    CHARACTER_IN_ACTIVE_TRADE: '이미 진행 중인 거래가 있습니다.',
    ITEM_EQUIPPED: '장착 중 장비는 해제 후 이용할 수 있습니다.',
    ITEM_LOCKED: '잠금(🔒) 보호 중인 장비는 잠금 해제 후 거래·우편·공용 창고에 등록할 수 있습니다.',
    ITEM_BOUND: '귀속 아이템은 1:1 거래·우편·결의단 공용 창고로 이전할 수 없습니다.',
    ITEM_IN_WAREHOUSE: '창고 물품은 가방으로 꺼낸 뒤 이용할 수 있습니다.',
    INSUFFICIENT_CURRENCY: '보유 뎅이 부족합니다.',
    INSUFFICIENT_ITEM_QTY: '보유 아이템 수량이 부족합니다.',
    OFFER_VERSION_MISMATCH: '제시 내역이 변경되어 확정 버전이 갱신되었습니다.',
    SELF_MAIL_NOT_ALLOWED: '자기 자신에게는 발송할 수 없습니다.',
    RECIPIENT_NOT_FOUND: '같은 방에서 해당 닉네임을 찾을 수 없습니다.',
    MAIL_ALREADY_CLAIMED: '이미 수령 완료된 우편입니다.',
    UNCLAIMED_ATTACHMENTS: '미수령 첨부가 남아 있어 삭제할 수 없습니다.',
    ALREADY_IN_GUILD: '이미 소속된 결의단이 있습니다.',
    GUILD_NAME_TAKEN: '이미 사용 중인 결의단 이름입니다.',
    INVALID_GUILD_NAME: '결의단 이름은 2~16자로 입력하세요.',
    GUILD_FULL: '결의단 정원이 가득 찼습니다.',
    FORBIDDEN_NOT_GUILD_MEMBER: '결의단 단원 전용입니다 (403).',
    FORBIDDEN_INSUFFICIENT_ROLE: '단장 권한이 필요합니다 (403).',
    FORBIDDEN_WAREHOUSE_ROLE: '공용 창고 출고는 단장·간부 전용입니다 (403).',
    INSUFFICIENT_WAREHOUSE_CURRENCY: '공용 창고 뎅이 부족합니다.',
    INSUFFICIENT_WAREHOUSE_ITEM: '공용 창고 아이템 수량이 부족합니다.',
    WAREHOUSE_NOT_EMPTY: '공용 창고 자산을 모두 출고한 뒤 해산할 수 있습니다.',
    SAFE_ZONE_PROTECTED: '안전지대 보호 — 안전지대에서는 PvP 공격이 차단됩니다.',
    PVP_BEGINNER_PROTECTED: '초보자 보호 — Lv.5 이하 모험가는 PvP가 차단됩니다.',
    FRIENDLY_FIRE_BLOCKED: '아군 공격 불가 — 파티·결의단원은 공격할 수 없습니다.',
    ZONE_MISMATCH: '대상과 같은 사냥터에 있을 때만 공격할 수 있습니다.'
  };

  const formatClassLabel = (cid) => GameData.CLASSES[cid]?.name || CLASS_KOR_MAP[cid] || '모험가';
  const formatGuildRoleLabel = (r) => (r === 'leader' || r === 'master' ? '단장' : r === 'officer' ? '간부' : '단원');
  const translateSocialError = (c, fb = '요청을 처리할 수 없습니다.') =>
    SOCIAL_ERR_MAP[c] || normalizeCurrencyText(fb);
  const pillHtml = (cls, txt) => `<span class="social-pill${cls ? ` ${cls}` : ''}">${txt}</span>`;
  const btnHtml = (cls, attr, txt) => `<button type="button" class="btn-classic${cls ? ` ${cls}` : ''}" ${attr}>${txt}</button>`;
  const boxHtml = (title, right, body, extra = '') =>
    `<div class="social-box"${extra}><div class="social-box-title"><span>${title}</span>${right || ''}</div>${body}</div>`;

  function formatSocialItemLabel(itemId, enhance = 0, qty = 1, affixId = null) {
    const id = String(itemId || '');
    const tpl = GameData.EQUIP_TEMPLATES[id] || GameData.CONSUMABLES[id] || null;
    const enh = Math.max(0, Math.floor(Number(enhance) || 0));
    const cnt = Math.max(1, Math.floor(Number(qty) || 1));
    const cleanAffix = normalizeEquipAffixId(affixId);
    const baseLabel = formatAffixedEquipName(tpl?.name || id || '물품', cleanAffix, enh);
    return `${baseLabel}${cnt > 1 ? ` x${cnt.toLocaleString()}` : ''}`;
  }

  function setBadgeCount(id, count) {
    const el = document.getElementById(id);
    if (!el) return;
    const n = Math.max(0, Math.floor(Number(count) || 0));
    el.textContent = n > 9 ? '9+' : String(n);
    el.classList.toggle('hidden', n <= 0);
  }

  function updateSocialNotificationBadges(socInput = null) {
    const soc = socInput || GameEngine.getSocialState?.() || null;
    if (!soc) return;
    const partyCnt = Array.isArray(soc.partyInvites) ? soc.partyInvites.length : 0;
    const tradeCnt = soc.trade && (soc.trade.status === 'requested' || soc.trade.status === 'active') ? 1 : 0;
    const mailCnt = Math.max(Number(soc.unclaimedMailCount || 0), Number(soc.unreadMailCount || 0));
    const guildCnt = 0;
    setBadgeCount('hudBadgeParty', partyCnt);
    setBadgeCount('hudBadgeTrade', tradeCnt);
    setBadgeCount('hudBadgeMail', mailCnt);
    setBadgeCount('hudBadgeGuild', guildCnt);
    setBadgeCount('hudBadgeSocialTotal', partyCnt + tradeCnt + mailCnt + guildCnt);
  }

  const getMyCharacterId = (st) =>
    String(st?.player?.id || SessionManager.getSession()?.characterId || StorageService.getSession()?.characterId || '');

  function resolvePeerCharacterId(rawInput, st) {
    const clean = String(rawInput || '').trim();
    if (!clean) return '';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean) || clean.startsWith('local_')) return clean;
    const low = clean.toLowerCase();
    for (const arr of [GameEngine.getOnlinePeers?.() || [], st?.social?.partyMembers || [], st?.social?.guildMembers || []]) {
      const hit = arr.find((x) => String(x.name || '').trim().toLowerCase() === low);
      if (hit?.character_id) return String(hit.character_id);
    }
    return '';
  }

  function collectTradeableInventoryEntries(player) {
    const tradeable = [];
    const equipped = [];
    const bound = [];
    const locked = [];
    EQUIPMENT_SLOT_ORDER.forEach((s) => {
      const eq = player?.equipment?.[s];
      if (!eq) return;
      const enh = Math.max(0, Math.floor(Number(eq.enchant ?? eq.enhance ?? 0)));
      const cleanAffix = normalizeEquipAffixId(eq.affixId ?? eq.affix_id);
      equipped.push({
        slot: s,
        slotLabel: getEquipmentSlotLabel(s),
        label: formatAffixedEquipName(eq.name || eq.itemId || s, cleanAffix, enh)
      });
    });
    (player?.bagEquips || []).forEach((eq, idx) => {
      const itemId = String(eq?.templateId || eq?.itemId || '');
      if (!itemId) return;
      const enh = Math.max(0, Math.floor(Number(eq.enchant ?? eq.enhance ?? 0)));
      const cleanAffix = normalizeEquipAffixId(eq.affixId ?? eq.affix_id);
      const baseName = eq.name || GameData.EQUIP_TEMPLATES?.[itemId]?.name || itemId;
      const affixSummary = cleanAffix ? ` (${formatEquipAffixBadgeText(cleanAffix)})` : '';
      const entry = {
        key: `eq_${idx}_${itemId}_${enh}_${cleanAffix || 'plain'}`,
        isEquip: true,
        bagSlot: 50 + idx,
        affixId: cleanAffix,
        itemId,
        enhance: enh,
        maxQty: 1,
        label: `${formatAffixedEquipName(baseName, cleanAffix, enh)}${affixSummary}`
      };
      const isBound = Boolean(
        eq?.bound || eq?.isBound || GameData.ITEMS?.[itemId]?.bound || GameData.isBoundItem?.(eq)
      );
      if (isBound) bound.push(entry);
      else if (isEquipLocked(eq)) locked.push(entry);
      else tradeable.push(entry);
    });
    Object.entries(player?.consumables || {}).forEach(([itemId, rawCnt]) => {
      const maxQty = Math.floor(Number(rawCnt) || 0);
      if (maxQty <= 0) return;
      const tpl = GameData.CONSUMABLES?.[itemId] || GameData.ITEMS?.[itemId] || null;
      const entry = {
        key: `st_${itemId}`,
        isEquip: false,
        itemId,
        enhance: 0,
        maxQty,
        label: `${tpl?.name || itemId} (보유 ${maxQty.toLocaleString()}개)`
      };
      const isBound = Boolean(tpl?.bound || GameData.isBoundItem?.(itemId));
      if (isBound) bound.push(entry);
      else tradeable.push(entry);
    });
    return { tradeable, equipped, bound, locked };
  }

  function buildBagChecklistHtml(player, draft, prefix, noun) {
    const { tradeable, equipped, bound, locked } = collectTradeableInventoryEntries(player);
    const bag = tradeable.length
      ? tradeable
          .map((e) => {
            const q = Math.max(1, Math.min(e.maxQty, Number(draft.qtys[e.key] || 1)));
            const r = e.isEquip
              ? pillHtml('', '장비 1개')
              : `<input type="number" class="social-input inp-${prefix}-qty" data-entry-key="${escapeHtml(e.key)}" min="1" max="${e.maxQty}" value="${q}" style="width:68px"/>`;
            return `<div class="social-row"><label class="social-flex"><input type="checkbox" class="chk-${prefix}-item" data-entry-key="${escapeHtml(e.key)}" ${draft.selectedKeys[e.key] ? 'checked' : ''}/><span>${escapeHtml(e.label)}</span></label>${r}</div>`;
          })
          .join('')
      : `<div class="social-muted">${noun} 가능한 미장착 아이템이 없습니다.</div>`;
    const lks = (locked || [])
      .map((lk) => `<div class="social-row" style="opacity:.62"><label class="social-flex"><input type="checkbox" disabled/><span>[🔒 잠금] ${escapeHtml(lk.label)}</span></label>${pillHtml('warn', `잠금 보호 · ${noun} 불가`)}</div>`)
      .join('');
    const bnds = (bound || [])
      .map((b) => `<div class="social-row" style="opacity:.55"><label class="social-flex"><input type="checkbox" disabled/><span>[귀속] ${escapeHtml(b.label)}</span></label>${pillHtml('warn', `귀속 · ${noun} 불가`)}</div>`)
      .join('');
    const eqs = equipped
      .map((eq) => `<div class="social-row" style="opacity:.55"><label class="social-flex"><input type="checkbox" disabled/><span>[${escapeHtml(eq.slotLabel)}] ${escapeHtml(eq.label)}</span></label>${pillHtml('warn', `장착 중 · ${noun} 불가`)}</div>`)
      .join('');
    return `<div class="social-scroll">${bag}${lks}${bnds}${eqs}</div>`;
  }

  function bindBagChecklistEvents(body, draft, prefix) {
    body.querySelectorAll(`.chk-${prefix}-item`).forEach((c) => { c.onchange = () => { draft.selectedKeys[c.dataset.entryKey] = c.checked; }; });
    body.querySelectorAll(`.inp-${prefix}-qty`).forEach((i) => { i.oninput = () => { draft.qtys[i.dataset.entryKey] = Math.max(1, Math.floor(Number(i.value) || 1)); }; });
  }

  function collectDraftItems(player, draft) {
    return collectTradeableInventoryEntries(player)
      .tradeable.filter((e) => draft.selectedKeys[e.key])
      .map((e) =>
        e.isEquip
          ? {
              item_id: e.itemId,
              enhance: e.enhance,
              bag_slot: e.bagSlot,
              affix_id: e.affixId || null,
              qty: 1
            }
          : {
              item_id: e.itemId,
              enhance: e.enhance,
              qty: Math.max(1, Math.min(e.maxQty, Math.floor(Number(draft.qtys[e.key] || 1))))
            }
      );
  }

  async function runGuardedSocialUiAction(btn, taskFn) {
    if (socialUiBusy) {
      socialFeedback = { tone: 'warn', text: '⏳ 이전 요청 처리 중입니다 (중복 클릭 차단).' };
      const b = els.modalBodyContent?.querySelector('#socialActionBanner');
      if (b) {
        b.className = 'social-banner warn';
        b.textContent = socialFeedback.text;
        b.classList.remove('hidden');
      }
      return { ok: false, inFlight: true, code: 'ACTION_IN_FLIGHT' };
    }
    socialUiBusy = true;
    if (btn) btn.disabled = true;
    try {
      return await taskFn();
    } finally {
      socialUiBusy = false;
      if (SOCIAL_MODAL_TYPES.has(activeModalType)) renderActiveModal();
      updateHud();
    }
  }

  const bindGuardedClick = (root, sel, fn) => {
    const b = root.querySelector(sel);
    if (b) b.onclick = () => runGuardedSocialUiAction(b, () => fn(b));
  };
  const bindVal = (root, sel, cb) => {
    const el = root.querySelector(sel);
    if (el) el.oninput = () => cb(el.value);
  };
  async function execMut(fn, opts, okFn, tone = 'ok') {
    const res = await GameEngine.runSocialAssetMutation(fn, opts);
    if (res?.ok) socialFeedback = { tone, text: typeof okFn === 'function' ? await okFn(res) : okFn };
    else socialFeedback = { tone: 'err', text: translateSocialError(res?.code || res?.error, res?.error) };
    return res;
  }

  function buildSocialHubTopHtml(activeTab, st) {
    const p = st.player;
    const soc = st.social || {};
    const curVal = Math.max(0, Math.floor(Number(p.cur ?? p.gold ?? 0)));
    const alignVal = clampAlignment(p.alignment ?? soc.alignmentScore ?? 500);
    const tier = getAlignmentTier(alignVal);
    const alignLbl = `${getAlignmentLabel(alignVal)} ${alignVal}`;
    const pInv = Array.isArray(soc.partyInvites) ? soc.partyInvites.length : 0;
    const mCnt = Math.max(Number(soc.unclaimedMailCount || 0), Number(soc.unreadMailCount || 0));
    const hasTr = soc.trade && (soc.trade.status === 'requested' || soc.trade.status === 'active');
    const peers = GameEngine.getOnlinePeers?.() || [];
    const curMap = GameData.MAPS[p.mapId];
    const zPill = curMap?.isSafeZone
      ? pillHtml('ok', `${escapeHtml(curMap.name)} [안전지대 · PvP 보호]`)
      : pillHtml('danger', `${escapeHtml(curMap?.name || p.mapId)} [필드 사냥터 · PvP 가능]`);

    const peersHtml = peers.length
      ? peers
          .map((pr) => {
            const pv = pr.canPvp ? '⚔ PvP 공격' : `🛡 PvP (${escapeHtml(pr.pvpBlockLabel || '보호')})`;
            const da = `data-peer-id="${escapeHtml(pr.character_id)}" data-peer-name="${escapeHtml(pr.name)}"`;
            const peerLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(pr.level) || 1)));
            return `<div class="social-row"><div><strong>${escapeHtml(pr.name)}</strong> <span class="social-sub">(${escapeHtml(pr.className)} · <span class="lv-nowrap">Lv.${peerLv}</span> · ${escapeHtml(pr.mapName)})</span>${pr.sameParty ? ' ' + pillHtml('ok', '파티원') : ''}${pr.sameGuild ? ' ' + pillHtml('ok', '결의단원') : ''}</div><div class="social-flex">${btnHtml('btn-peer-party', da, '파티 초대')}${btnHtml('btn-peer-trade', da, '1:1 거래')}${btnHtml('btn-peer-mail', `data-peer-name="${escapeHtml(pr.name)}"`, '우편 쓰기')}${btnHtml(`${pr.canPvp ? 'danger ' : ''}btn-peer-pvp`, da, pv)}</div></div>`;
          })
          .join('')
      : '<div class="social-muted">현재 감지된 다른 온라인 동료가 없습니다. 아래 입력란으로 닉네임·ID를 지정할 수 있습니다.</div>';

    const tab = (k, lbl) => `<button type="button" class="social-tab-btn${activeTab === k ? ' active' : ''}" data-social-tab="${k}">${lbl}</button>`;
    const tabsHtml = `<div class="social-hub-tabs">${tab('party', `👥 파티${pInv ? ` (${pInv})` : ''}`)}${tab('trade', `🤝 1:1 거래${hasTr ? ' (진행)' : ''}`)}<button type="button" class="social-tab-btn" id="btnOpenMarketFromSocial">🏛 위탁 장터</button>${tab('mail', `✉ 우편${mCnt ? ` (${mCnt})` : ''}`)}${tab('guild', '🚩 결의단')}${btnHtml('', 'id="btnRefreshSocialModal"', '🔄 동기화')}</div>`;
    if (els.modalTabsSlot) {
      els.modalTabsSlot.innerHTML = tabsHtml;
      els.modalTabsSlot.classList.remove('hidden');
    }
    const banner = socialFeedback
      ? `<div id="socialActionBanner" class="social-banner ${escapeHtml(socialFeedback.tone || 'warn')}">${escapeHtml(socialFeedback.text)}</div>`
      : '<div id="socialActionBanner" class="social-banner warn hidden"></div>';

    return `<div class="inv-gold-bar social-flex" style="margin-bottom:8px"><span>보유: <strong>${curVal.toLocaleString()} 뎅</strong></span><span>성향: ${pillHtml(tier === 'lawful' ? 'ok' : tier === 'chaotic' ? 'danger' : '', escapeHtml(alignLbl))}</span>${zPill}</div>` +
      (els.modalTabsSlot ? '' : tabsHtml) +
      banner +
      boxHtml(
        '🌐 접속 영웅 상호작용 & 필드 PvP',
        '<span class="social-sub">안전지대 · 초보자(Lv.5 이하) · 아군 보호</span>',
        `${peersHtml}<div class="social-flex" style="margin-top:7px"><input type="text" id="inputDirectPeerTarget" class="social-input" style="flex:1 1 180px" placeholder="대상 닉네임 또는 캐릭터 ID" value="${escapeHtml(directPeerTargetDraft)}"/>${btnHtml('danger', 'id="btnDirectPvpAttack"', '⚔ 대상 PvP 공격')}</div>`
      );
  }

  function bindSocialHubCommonEvents(body, st) {
    const tabRoot = els.modalTabsSlot || body;
    tabRoot.querySelectorAll('[data-social-tab]').forEach((b) => {
      b.onclick = () => {
        if (b.dataset.socialTab && b.dataset.socialTab !== activeModalType) {
          activeModalType = b.dataset.socialTab;
          socialFeedback = null;
          renderActiveModal();
        }
      };
    });
    const btnOpenMarketSocial = tabRoot.querySelector('#btnOpenMarketFromSocial');
    if (btnOpenMarketSocial) {
      btnOpenMarketSocial.onclick = () => openModal('market');
    }
    bindGuardedClick(tabRoot, '#btnRefreshSocialModal', async () => {
      await GameEngine.refreshSocialState?.({ silent: false });
      if (activeModalType === 'mail') await reloadMailBoxData();
      else if (activeModalType === 'guild') await reloadGuildWarehouseData();
      socialFeedback = { tone: 'ok', text: '✓ 소셜·성향 상태를 최신화했습니다.' };
    });
    bindVal(body, '#inputDirectPeerTarget', (v) => { directPeerTargetDraft = v; });
    bindGuardedClick(body, '#btnDirectPvpAttack', async () => {
      const targetId = resolvePeerCharacterId(body.querySelector('#inputDirectPeerTarget')?.value, st);
      if (!targetId) {
        if (GameData.MAPS[st.player?.mapId]?.isSafeZone) {
          const m = translateSocialError('SAFE_ZONE_PROTECTED');
          GameEngine.log(`🛡 [PvP 차단] ${m}`, 'warn');
          socialFeedback = { tone: 'warn', text: `🛡 ${m}` };
          return;
        }
        socialFeedback = { tone: 'err', text: '공격할 동료 닉네임 또는 캐릭터 ID를 입력하세요.' };
        return;
      }
      const r = await GameEngine.attackPlayerTarget(targetId);
      socialFeedback = { tone: r?.ok ? 'ok' : 'warn', text: r?.message || translateSocialError(r?.code) };
    });
    body.querySelectorAll('.btn-peer-party').forEach((b) => {
      b.onclick = () =>
        runGuardedSocialUiAction(b, async () => {
          if (!st.social?.party) {
            const cr = await SocialService.createParty(st.session.secretCode);
            if (!cr?.ok) { socialFeedback = { tone: 'err', text: translateSocialError(cr?.code, cr?.error) }; return; }
          }
          const inv = await SocialService.inviteToParty(b.dataset.peerId);
          await GameEngine.refreshSocialState?.({ silent: true });
          if (inv?.ok) { activeModalType = 'party'; socialFeedback = { tone: 'ok', text: `👥 ${b.dataset.peerName || '동료'}님에게 파티 초대를 보냈습니다.` }; }
          else socialFeedback = { tone: 'err', text: translateSocialError(inv?.code, inv?.error) };
        });
    });
    body.querySelectorAll('.btn-peer-trade').forEach((b) => {
      b.onclick = () =>
        runGuardedSocialUiAction(b, async () => {
          const req = await SocialService.requestTrade(b.dataset.peerId);
          await GameEngine.refreshSocialState?.({ silent: true });
          if (req?.ok) { activeModalType = 'trade'; socialFeedback = { tone: 'ok', text: `🤝 ${b.dataset.peerName || '동료'}님에게 1:1 거래를 요청했습니다.` }; }
          else socialFeedback = { tone: 'err', text: translateSocialError(req?.code, req?.error) };
        });
    });
    body.querySelectorAll('.btn-peer-mail').forEach((b) => {
      b.onclick = () => { mailComposeDraft.recipientName = b.dataset.peerName || ''; mailSubTab = 'compose'; activeModalType = 'mail'; socialFeedback = null; renderActiveModal(); };
    });
    body.querySelectorAll('.btn-peer-pvp').forEach((b) => {
      b.onclick = () =>
        runGuardedSocialUiAction(b, async () => {
          const r = await GameEngine.attackPlayerTarget(b.dataset.peerId);
          socialFeedback = { tone: r?.ok ? 'ok' : 'warn', text: r?.message || translateSocialError(r?.code) };
        });
    });
  }

  function buildPartySynergyPanelHtml(st) {
    if (!st?.social?.party) return '';
    const syn = st.partySynergy;
    const sum = formatPartySynergySummary(syn);
    const chips = PARTY_SYNERGY_CLASS_IDS.map((cid) => {
      const eff = PARTY_CLASS_SYNERGY_EFFECTS[cid];
      const on = Boolean(syn?.effects?.[cid]);
      return `<span class="synergy-chip${on ? ' on' : ''}" title="${escapeHtml(eff.desc)}">${escapeHtml(eff.label)} ${escapeHtml(eff.desc)}</span>`;
    }).join('');
    const excludedCnt = Array.isArray(syn?.excluded) ? syn.excluded.length : 0;
    const note = syn?.active
      ? `활성 ${syn.activeMemberCount}명 · 고유 직업 ${syn.uniqueClassCount}종${excludedCnt ? ` · 제외 ${excludedCnt}명(오프라인/타 맵/반경 ${PARTY_SYNERGY_SHARE_RADIUS_TILES}타일 밖)` : ''}`
      : '동일 맵 반경 내 활성 파티원 2명 이상이면 발동';
    return boxHtml(
      '🤝 이종 직업 파티 시너지',
      pillHtml(syn?.active ? 'ok' : '', `공격력 ${sum.bonusText}`),
      `<div class="synergy-chips">${chips}</div><div class="social-sub synergy-note">${escapeHtml(note)}</div>`
    );
  }

  function renderPartyModal(st) {
    const body = els.modalBodyContent;
    const soc = st.social || {};
    const party = soc.party || null;
    const members = Array.isArray(soc.partyMembers) ? soc.partyMembers : [];
    const invites = Array.isArray(soc.partyInvites) ? soc.partyInvites : [];
    const cnt = party ? Math.max(1, Number(party.member_count || members.length || 1)) : 0;
    const isLeader = Boolean(party && String(party.leader_character_id) === getMyCharacterId(st));

    const invHtml = invites.length
      ? invites.map((i) => `<div class="social-row"><span><strong>${escapeHtml(i.leader_name || i.invited_by_name || '파티장')}</strong>님의 초대 (${Number(i.member_count || 1)}/${Number(i.max_members || 4)}명)</span>${btnHtml('gold btn-party-accept', `data-party-id="${escapeHtml(i.party_id)}"`, '초대 수락')}</div>`).join('')
      : '<div class="social-muted">수신된 파티 초대가 없습니다.</div>';

    const activeExpCnt = party
      ? st.partySynergy?.activeMemberCount >= 1
        ? st.partySynergy.activeMemberCount
        : cnt
      : 1;
    const activeExpBonusPct = getPartyExpBonusPct(activeExpCnt);

    const mainHtml = !party
      ? boxHtml('파티 미가입 상태', pillHtml('', '협동 보너스 2인 130% · 3인 155% · 4인 180%'), `<div class="social-muted" style="margin-bottom:8px">최대 4인 파티 사냥 시 협동 보너스 경험치를 분배합니다.</div>${btnHtml('gold', 'id="btnPartyCreate"', '👥 4인 파티 생성하기')}`)
      : boxHtml(
          `활성 파티원 목록 (${cnt} / 4명)`,
          pillHtml('ok', `협동 EXP 보너스 ${activeExpBonusPct}%`),
          `<div class="social-sub" style="margin-bottom:6px">총 경험치 배율: 1인 100% · 2인 130% · 3인 155% · 4인 180%</div>` +
            members.map((m) => {
              const memLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(m.level) || 1)));
              return `<div class="social-row"><div>${pillHtml(m.is_leader ? 'warn' : '', m.is_leader ? '👑 파티장' : '파티원')} <strong>${escapeHtml(m.name || '모험가')}</strong> <span class="social-sub">(${escapeHtml(formatClassLabel(m.class_id))} · <span class="lv-nowrap">Lv.${memLv}</span>)</span></div>${pillHtml('ok', '참여 중')}</div>`;
            }).join('') +
            `<div class="social-flex" style="margin-top:8px"><input type="text" id="inputPartyInviteTarget" class="social-input" style="flex:1 1 180px" placeholder="초대할 동료 닉네임 또는 ID" value="${escapeHtml(partyInviteTargetDraft)}" ${!isLeader || cnt >= 4 ? 'disabled' : ''}/>${btnHtml('gold', `id="btnPartyInvite" ${!isLeader || cnt >= 4 ? 'disabled' : ''}`, cnt >= 4 ? '정원 마감(4/4)' : isLeader ? '파티 초대' : '파티장 전용')}${btnHtml('danger', 'id="btnPartyLeave"', '파티 탈퇴')}</div>`
        );

    body.innerHTML = buildSocialHubTopHtml('party', st) + buildPartySynergyPanelHtml(st) + mainHtml + boxHtml(`📨 받은 파티 초대 (${invites.length}건)`, '', invHtml);
    bindSocialHubCommonEvents(body, st);
    bindGuardedClick(body, '#btnPartyCreate', () => execMut(() => SocialService.createParty(st.session.secretCode), { flushBefore: false, reloadAfter: false, broadcastDomain: 'party' }, '👥 새 파티(최대 4인)를 결성했습니다!'));
    bindVal(body, '#inputPartyInviteTarget', (v) => { partyInviteTargetDraft = v; });
    bindGuardedClick(body, '#btnPartyInvite', async () => {
      const tid = resolvePeerCharacterId(body.querySelector('#inputPartyInviteTarget')?.value, st);
      if (!tid) { socialFeedback = { tone: 'err', text: '초대할 동료 닉네임 또는 캐릭터 ID를 입력하세요.' }; return; }
      await execMut(() => SocialService.inviteToParty(tid), { flushBefore: false, reloadAfter: false, broadcastDomain: 'party', targetCharacterId: tid }, () => { partyInviteTargetDraft = ''; return '👥 파티 초대를 발송했습니다.'; });
    });
    bindGuardedClick(body, '#btnPartyLeave', () => execMut(() => SocialService.leaveParty(), { flushBefore: true, reloadAfter: false, broadcastDomain: 'party' }, (r) => (r.disbanded ? '파티가 해산되었습니다.' : '파티에서 탈퇴했습니다.')));
    body.querySelectorAll('.btn-party-accept').forEach((b) => {
      b.onclick = () => runGuardedSocialUiAction(b, () => execMut(() => SocialService.acceptPartyInvite(b.dataset.partyId), { flushBefore: true, reloadAfter: false, broadcastDomain: 'party' }, '👥 파티에 합류했습니다!'));
    });
  }

  function renderTradeModal(st) {
    const body = els.modalBodyContent;
    const soc = st.social || {};
    const tr = soc.trade || null;
    const myId = getMyCharacterId(st);
    const curHold = Math.max(0, Math.floor(Number(st.player?.cur ?? st.player?.gold ?? 0)));
    let html = '';

    if (!tr) {
      tradeOfferDraft = { tradeId: '', cur: 0, selectedKeys: {}, qtys: {}, lastSeenVersion: -1 };
      html = boxHtml('진행 중인 1:1 거래 없음', pillHtml('', '행 잠금 · 버전 검증'), `<div class="social-flex"><input type="text" id="inputTradeTarget" class="social-input" style="flex:1 1 200px" placeholder="거래 상대 닉네임 또는 캐릭터 ID" value="${escapeHtml(tradeRequestTargetDraft)}"/>${btnHtml('gold', 'id="btnTradeRequest"', '🤝 1:1 거래 요청')}</div>`);
    } else if (tr.status === 'requested') {
      const amInit = String(tr.initiator_character_id) === myId;
      html = boxHtml(
        '1:1 거래 요청 대기 중',
        pillHtml('warn', '수락 대기'),
        amInit
          ? `<div class="social-sub" style="margin-bottom:8px"><strong>${escapeHtml(tr.partner_name || '상대방')}</strong>님의 수락을 대기 중입니다.</div>${btnHtml('danger', 'id="btnTradeCancel"', '요청 취소')}`
          : `<div class="social-sub" style="margin-bottom:8px"><strong>${escapeHtml(tr.initiator_name || '모험가')}</strong>님의 1:1 거래 요청입니다.</div><div class="social-flex">${btnHtml('gold', 'id="btnTradeAccept"', '거래 수락')}${btnHtml('danger', 'id="btnTradeReject"', '거절')}</div>`
      );
    } else {
      const amInit = String(tr.initiator_character_id) === myId;
      const pName = amInit ? tr.partner_name || '상대방' : tr.initiator_name || '상대방';
      const myCur = Math.max(0, Number(amInit ? tr.initiator_cur : tr.partner_cur) || 0);
      const prtCur = Math.max(0, Number(amInit ? tr.partner_cur : tr.initiator_cur) || 0);
      const myOk = Boolean(amInit ? tr.initiator_confirmed : tr.partner_confirmed);
      const prtOk = Boolean(amInit ? tr.partner_confirmed : tr.initiator_confirmed);
      const myIt = amInit ? soc.tradeInitiatorItems || [] : soc.tradePartnerItems || [];
      const prtIt = amInit ? soc.tradePartnerItems || [] : soc.tradeInitiatorItems || [];
      const ver = Math.max(0, Math.floor(Number(tr.offer_version) || 0));
      if (tradeOfferDraft.tradeId !== tr.id) tradeOfferDraft = { tradeId: tr.id, cur: myCur, selectedKeys: {}, qtys: {}, lastSeenVersion: ver };
      tradeOfferDraft.lastSeenVersion = ver;
      const fmt = (arr) => (arr.length ? arr.map((it) => `<div>• ${escapeHtml(formatSocialItemLabel(it.item_id, it.enhance ?? it.enchant ?? 0, it.qty ?? 1, it.affix_id ?? it.affixId))}</div>`).join('') : '<div class="social-muted">아이템 없음</div>');
      const card = (who, ok, c, arr) => `<div class="social-card${ok ? ' ok' : ''}"><div class="social-box-title"><span>${who}</span>${pillHtml(ok ? 'ok' : '', ok ? '✓ 확정 완료' : '미확정')}</div><div>💰 ${c.toLocaleString()} 뎅</div>${fmt(arr)}</div>`;
      const rst = ver > 0 && !myOk && !prtOk ? `<div class="social-banner warn">⚠ 제시 내역 변경으로 양측 확정이 해제되었습니다 (오퍼 버전 v${ver}).</div>` : '';
      html =
        rst +
        boxHtml(
          `🤝 ${escapeHtml(pName)}님과의 1:1 거래`,
          pillHtml('warn', `오퍼 버전 v${ver}`),
          `<div class="social-two-col">${card('내 제시 목록', myOk, myCur, myIt)}${card(`${escapeHtml(pName)} 제시 목록`, prtOk, prtCur, prtIt)}</div>` +
            `<div class="social-flex" style="margin-bottom:6px"><span class="social-sub">제시 뎅:</span><input type="number" id="inputTradeOfferCur" class="social-input" min="0" max="${curHold}" value="${Math.max(0, Math.floor(Number(tradeOfferDraft.cur) || 0))}" style="width:130px"/></div>` +
            buildBagChecklistHtml(st.player, tradeOfferDraft, 'trade', '거래') +
            `<div class="social-flex" style="justify-content:space-between">${btnHtml('', 'id="btnTradeSetOffer"', '제시 내역 등록/갱신')}<div class="social-flex">${btnHtml('gold', `id="btnTradeConfirm" ${myOk ? 'disabled' : ''}`, myOk ? `상대 확정 대기 (v${ver})` : `거래 확정 (v${ver})`)}${btnHtml('danger', 'id="btnTradeCancel"', '거래 취소')}</div></div>`
        );
    }

    body.innerHTML = buildSocialHubTopHtml('trade', st) + html;
    bindSocialHubCommonEvents(body, st);
    bindVal(body, '#inputTradeTarget', (v) => { tradeRequestTargetDraft = v; });
    bindGuardedClick(body, '#btnTradeRequest', async () => {
      const tid = resolvePeerCharacterId(body.querySelector('#inputTradeTarget')?.value, st);
      if (!tid) { socialFeedback = { tone: 'err', text: '거래 상대 닉네임 또는 ID를 입력하세요.' }; return; }
      await execMut(() => SocialService.requestTrade(tid), { flushBefore: true, reloadAfter: false, broadcastDomain: 'trade', targetCharacterId: tid }, () => { tradeRequestTargetDraft = ''; return '🤝 1:1 거래 요청을 보냈습니다.'; });
    });
    if (tr) {
      const peerTradeTargetId = String(tr.initiator_character_id) === myId
        ? tr.partner_character_id
        : tr.initiator_character_id;
      bindGuardedClick(body, '#btnTradeAccept', () => execMut(() => SocialService.respondTrade(tr.id, true), { flushBefore: false, reloadAfter: false, broadcastDomain: 'trade', targetCharacterId: peerTradeTargetId }, '🤝 거래를 수락했습니다.'));
      bindGuardedClick(body, '#btnTradeReject', () => execMut(() => SocialService.respondTrade(tr.id, false), { flushBefore: false, reloadAfter: false, broadcastDomain: 'trade', targetCharacterId: peerTradeTargetId }, '거래 요청을 거절했습니다.', 'warn'));
      bindVal(body, '#inputTradeOfferCur', (v) => { tradeOfferDraft.cur = Math.max(0, Math.floor(Number(v) || 0)); });
      bindBagChecklistEvents(body, tradeOfferDraft, 'trade');
      bindGuardedClick(body, '#btnTradeSetOffer', async () => {
        const items = collectDraftItems(st.player, tradeOfferDraft);
        if (items.length > 12) { socialFeedback = { tone: 'err', text: '최대 12종까지 등록 가능합니다.' }; return; }
        await execMut(() => SocialService.setTradeOffer(tr.id, { cur: Math.max(0, Math.floor(Number(tradeOfferDraft.cur) || 0)), items }), { flushBefore: true, reloadAfter: false, broadcastDomain: 'trade', targetCharacterId: peerTradeTargetId }, (r) => `📦 제시 내역 갱신 (오퍼 버전 v${r.offer_version})`);
      });
      bindGuardedClick(body, '#btnTradeConfirm', async () => {
        const ver = Math.max(0, Math.floor(Number(tr.offer_version) || 0));
        const r = await execMut(() => SocialService.confirmTrade(tr.id, ver), { flushBefore: false, reloadAfter: true, broadcastDomain: 'trade', targetCharacterId: peerTradeTargetId }, (res) => {
          if (res.settled) {
            tradeOfferDraft = { tradeId: '', cur: 0, selectedKeys: {}, qtys: {}, lastSeenVersion: -1 };
            SoundEngine.playGoldDrop();
            GameEngine.log('🤝 [1:1 거래 체결] 뎅과 아이템이 교환되었습니다!', 'enchant-ok');
            return '✓ 거래가 최종 체결되어 자산이 동기화되었습니다!';
          }
          return `✓ 거래 확정 등록 (v${ver}) — 상대 확정을 대기합니다.`;
        });
        if (!r?.ok) await GameEngine.refreshSocialState?.({ silent: true });
      });
      bindGuardedClick(body, '#btnTradeCancel', () => execMut(() => SocialService.cancelTrade(tr.id), { flushBefore: false, reloadAfter: false, broadcastDomain: 'trade', targetCharacterId: peerTradeTargetId }, () => { tradeOfferDraft = { tradeId: '', cur: 0, selectedKeys: {}, qtys: {}, lastSeenVersion: -1 }; return '거래가 취소되었습니다.'; }, 'warn'));
    }
  }

  async function reloadMailBoxData() {
    const [i, o] = await Promise.all([SocialService.listMails('inbox', 30), SocialService.listMails('sent', 30)]);
    if (i?.ok) mailCache.inbox = Array.isArray(i.mails) ? i.mails : [];
    if (o?.ok) mailCache.sent = Array.isArray(o.mails) ? o.mails : [];
    mailCache.loadedAt = Date.now();
  }

  function renderMailModal(st) {
    const body = els.modalBodyContent;
    if (Date.now() - mailCache.loadedAt > 4000 && !socialUiBusy) {
      mailCache.loadedAt = Date.now();
      reloadMailBoxData().then(() => {
        const t = document.activeElement?.tagName;
        if (activeModalType === 'mail' && !socialUiBusy && !(['INPUT', 'TEXTAREA', 'SELECT'].includes(t) && body.contains(document.activeElement))) renderMailModal(GameEngine.getState());
      }).catch(() => {});
    }
    const curHold = Math.max(0, Math.floor(Number(st.player?.cur ?? st.player?.gold ?? 0)));
    let sub = '';
    if (mailSubTab === 'compose') {
      sub =
        '<div class="social-banner warn">💡 발송 즉시 첨부 뎅과 아이템이 에스크로 차감되며 수신자 수령 시 지급됩니다.</div>' +
        boxHtml(
          '✍ 새 우편 작성 (최대 5종 첨부)',
          '',
          `<div style="display:grid;gap:6px;margin-bottom:8px"><input type="text" id="inputMailRecipient" class="social-input" maxlength="16" placeholder="수신 캐릭터 닉네임" value="${escapeHtml(mailComposeDraft.recipientName)}"/><input type="text" id="inputMailTitle" class="social-input" maxlength="80" placeholder="우편 제목" value="${escapeHtml(mailComposeDraft.title)}"/><textarea id="inputMailBody" class="social-textarea" maxlength="500" placeholder="우편 본문">${escapeHtml(mailComposeDraft.body)}</textarea><div class="social-flex"><span class="social-sub">첨부 뎅:</span><input type="number" id="inputMailCur" class="social-input" min="0" max="${curHold}" value="${Math.max(0, Math.floor(Number(mailComposeDraft.cur) || 0))}" style="width:130px"/></div></div>` +
            buildBagChecklistHtml(st.player, mailComposeDraft, 'mail', '첨부') +
            btnHtml('gold', 'id="btnMailSend"', '📨 에스크로 우편 발송')
        );
    } else {
      const list = mailSubTab === 'sent' ? mailCache.sent : mailCache.inbox;
      const rows = list.length
        ? list.map((m) => {
            const mid = String(m.id || m.mail_id || '');
            const ac = Math.max(0, Number(m.attached_cur ?? m.cur ?? 0));
            const ic = Array.isArray(m.items) ? m.items.length : Number(m.item_count || 0);
            const has = Boolean(m.has_attachments || ac > 0 || ic > 0);
            const b = has ? pillHtml(m.claimed_at ? '' : 'warn', m.claimed_at ? '수령 완료' : '첨부 미수령') : pillHtml(m.is_read ? '' : 'ok', m.is_read ? '읽음' : '새 우편');
            return `<div class="social-row"><div><strong>${escapeHtml(m.title || '(제목 없음)')}</strong><div class="social-sub">${escapeHtml(mailSubTab === 'sent' ? `받는이: ${m.recipient_name || ''}` : `보낸이: ${m.sender_name || ''}`)}${ac > 0 ? ` · 💰 ${ac.toLocaleString()}` : ''}${ic > 0 ? ` · 📦 ${ic}종` : ''}</div></div><div class="social-flex">${b}${btnHtml('btn-mail-open', `data-mail-id="${escapeHtml(mid)}"`, '열람')}</div></div>`;
          }).join('')
        : '<div class="social-muted">우편이 없습니다.</div>';

      let det = '<div class="social-muted">목록에서 [열람]을 선택하세요.</div>';
      if (selectedMailDetail && String(selectedMailDetail.id || selectedMailDetail.mail_id) === selectedMailId) {
        const d = selectedMailDetail;
        const dc = Math.max(0, Number(d.attached_cur ?? d.cur ?? 0));
        const di = Array.isArray(d.items) ? d.items : [];
        const has = Boolean(d.has_attachments || dc > 0 || di.length > 0);
        const clm = Boolean(d.claimed_at);
        const blk = mailSubTab === 'inbox' && has && !clm;
        const att = has
          ? `<div class="social-card" style="margin-bottom:8px"><div class="social-sub">첨부 (${clm ? '수령 완료' : '에스크로 보관 중'})</div>${dc > 0 ? `<div>• 💰 ${dc.toLocaleString()} 뎅</div>` : ''}${di.map((it) => `<div>• 📦 ${escapeHtml(formatSocialItemLabel(it.item_id, it.enhance ?? it.enchant ?? 0, it.qty ?? 1, it.affix_id ?? it.affixId))}</div>`).join('')}</div>`
          : '';
        const acts = mailSubTab === 'inbox'
          ? `<div class="social-flex">${has ? btnHtml('gold', `id="btnMailClaim" ${has && !clm ? '' : 'disabled'}`, clm ? '수령 완료' : '첨부 수령') : ''}${btnHtml('danger', `id="btnMailDelete" ${blk ? 'disabled' : ''}`, '우편 삭제')}${blk ? '<span class="social-sub">🔒 미수령 첨부 보호</span>' : ''}</div>`
          : '';
        det = `<div><strong>${escapeHtml(d.title || '')}</strong><div class="social-sub" style="margin-bottom:6px">${escapeHtml(d.sender_name || '')} → ${escapeHtml(d.recipient_name || '')}</div><div class="social-card" style="margin-bottom:8px;white-space:pre-wrap">${escapeHtml(normalizeCurrencyText(d.body || '(본문 없음)'))}</div>${att}${acts}</div>`;
      }
      sub = boxHtml(mailSubTab === 'sent' ? '📤 발신함' : '📥 수신함', '', `<div class="social-scroll">${rows}</div>`) + boxHtml('📜 우편 상세', '', det, ' id="mailDetailPane"');
    }

    body.innerHTML =
      buildSocialHubTopHtml('mail', st) +
      `<div class="social-flex" style="margin-bottom:8px">${btnHtml(mailSubTab === 'inbox' ? 'gold' : '', 'id="btnMailTabInbox"', `📥 수신함 (${mailCache.inbox.length})`)}${btnHtml(mailSubTab === 'sent' ? 'gold' : '', 'id="btnMailTabSent"', `📤 발신함 (${mailCache.sent.length})`)}${btnHtml(mailSubTab === 'compose' ? 'gold' : '', 'id="btnMailTabCompose"', '✍ 우편 쓰기')}</div>` +
      sub;
    bindSocialHubCommonEvents(body, st);
    ['Inbox', 'Sent', 'Compose'].forEach((k) => { body.querySelector(`#btnMailTab${k}`).onclick = () => { mailSubTab = k.toLowerCase(); renderMailModal(GameEngine.getState()); }; });

    if (mailSubTab === 'compose') {
      bindVal(body, '#inputMailRecipient', (v) => { mailComposeDraft.recipientName = v; });
      bindVal(body, '#inputMailTitle', (v) => { mailComposeDraft.title = v; });
      bindVal(body, '#inputMailBody', (v) => { mailComposeDraft.body = v; });
      bindVal(body, '#inputMailCur', (v) => { mailComposeDraft.cur = Math.max(0, Math.floor(Number(v) || 0)); });
      bindBagChecklistEvents(body, mailComposeDraft, 'mail');
      bindGuardedClick(body, '#btnMailSend', async () => {
        const recipientName = (mailComposeDraft.recipientName || '').trim();
        const title = (mailComposeDraft.title || '').trim();
        if (!recipientName || !title) { socialFeedback = { tone: 'err', text: '수신 닉네임과 제목을 입력하세요.' }; return; }
        const items = collectDraftItems(st.player, mailComposeDraft);
        if (items.length > 5) { socialFeedback = { tone: 'err', text: '첨부 아이템은 최대 5종입니다.' }; return; }
        await execMut(
          () => SocialService.sendMail({ recipientName, title, body: mailComposeDraft.body || '', cur: Math.max(0, Math.floor(Number(mailComposeDraft.cur) || 0)), items }),
          { flushBefore: true, reloadAfter: true, broadcastDomain: 'mail' },
          async () => {
            mailComposeDraft = { recipientName: '', title: '', body: '', cur: 0, selectedKeys: {}, qtys: {} };
            await reloadMailBoxData();
            mailSubTab = 'sent';
            SoundEngine.playGoldDrop();
            return `📨 [${recipientName}]님에게 에스크로 우편을 발송했습니다.`;
          }
        );
      });
    } else {
      body.querySelectorAll('.btn-mail-open').forEach((b) => {
        b.onclick = () => runGuardedSocialUiAction(b, async () => {
          const rd = await SocialService.readMail(b.dataset.mailId);
          if (rd?.ok && rd.mail) { selectedMailId = b.dataset.mailId; selectedMailDetail = rd.mail; await reloadMailBoxData(); await GameEngine.refreshSocialState?.({ silent: true }); }
          else socialFeedback = { tone: 'err', text: translateSocialError(rd?.code, rd?.error) };
        });
      });
      if (selectedMailId) {
        bindGuardedClick(body, '#btnMailClaim', () => execMut(() => SocialService.claimMail(selectedMailId), { flushBefore: false, reloadAfter: true }, async () => {
          const rd = await SocialService.readMail(selectedMailId);
          if (rd?.ok && rd.mail) selectedMailDetail = rd.mail;
          await reloadMailBoxData();
          SoundEngine.playGoldDrop();
          GameEngine.log('✉ [우편 첨부 수령] 뎅 및 아이템을 수령했습니다!', 'enchant-ok');
          return '✓ 첨부 자산을 수령했습니다!';
        }));
        bindGuardedClick(body, '#btnMailDelete', async () => {
          const r = await SocialService.deleteMail(selectedMailId);
          if (r?.ok) { selectedMailId = ''; selectedMailDetail = null; await reloadMailBoxData(); await GameEngine.refreshSocialState?.({ silent: true }); socialFeedback = { tone: 'ok', text: '우편을 삭제했습니다.' }; }
          else socialFeedback = { tone: 'err', text: translateSocialError(r?.code, r?.error) };
        });
      }
    }
  }

  async function reloadGuildWarehouseData(guildId = null) {
    const r = await SocialService.listGuildWarehouse(guildId);
    if (r?.ok) guildWarehouseCache = { guildId: String(r.guild_id || guildId || ''), warehouseCur: Math.max(0, Number(r.warehouse_cur || 0)), items: Array.isArray(r.items) ? r.items : [], myRole: r.my_role || null, error: null };
    else guildWarehouseCache.error = r?.code || r?.error || null;
  }

  function renderGuildModal(st) {
    const body = els.modalBodyContent;
    const soc = st.social || {};
    const guild = soc.guild || null;
    const myRole = soc.guildMyRole || null;
    const members = Array.isArray(soc.guildMembers) ? soc.guildMembers : [];
    const pub = Array.isArray(soc.publicGuilds) ? soc.publicGuilds : [];
    const myId = getMyCharacterId(st);
    const curHold = Math.max(0, Math.floor(Number(st.player?.cur ?? st.player?.gold ?? 0)));
    let html = '';

    if (!guild) {
      const okFee = curHold >= SocialService.GUILD_CREATION_FEE;
      const pubHtml = pub.length
        ? pub.map((g) => `<div class="social-row"><div><strong>🚩 ${escapeHtml(g.name || '결의단')}</strong> <span class="social-sub">(단장: ${escapeHtml(g.leader_name || '')} · ${Number(g.member_count || 1)}/${Number(g.max_members || 10)}명)</span></div>${btnHtml('gold btn-guild-join', `data-guild-id="${escapeHtml(g.id)}"`, '가입하기')}</div>`).join('')
        : '<div class="social-muted">창설된 결의단이 없습니다.</div>';
      html =
        boxHtml('🚩 새 결의단 창설', pillHtml('warn', '창설 비용: 1,000 뎅'), `<div style="display:grid;gap:6px;margin-bottom:8px"><input type="text" id="inputGuildName" class="social-input" maxlength="16" placeholder="결의단 이름 (2~16자)" value="${escapeHtml(guildCreateDraft.name)}"/><input type="text" id="inputGuildNotice" class="social-input" maxlength="120" placeholder="결의단 강령 (선택)" value="${escapeHtml(guildCreateDraft.notice)}"/></div>${btnHtml('gold', `id="btnGuildCreate" ${okFee ? '' : 'disabled'}`, okFee ? '결의단 창설 (1,000 뎅)' : '뎅 부족 (1,000 필요)')}`) +
        boxHtml(`📜 활성 결의단 목록 (${pub.length}개)`, '', pubHtml);
    } else {
      if (guildWarehouseCache.guildId !== String(guild.id) && !socialUiBusy) {
        guildWarehouseCache.guildId = String(guild.id);
        reloadGuildWarehouseData(guild.id).then(() => {
          const t = document.activeElement?.tagName;
          if (activeModalType === 'guild' && !socialUiBusy && !(['INPUT', 'TEXTAREA', 'SELECT'].includes(t) && body.contains(document.activeElement))) renderGuildModal(GameEngine.getState());
        }).catch(() => {});
      }
      const amLeader = myRole === 'leader' || myRole === 'master';
      const canWd = amLeader || myRole === 'officer';
      const whCur = Math.max(0, Number(guildWarehouseCache.guildId === String(guild.id) ? guildWarehouseCache.warehouseCur : soc.guildWarehouseSummary?.warehouse_cur ?? guild.warehouse_cur ?? 0));
      const whItems = guildWarehouseCache.guildId === String(guild.id) ? guildWarehouseCache.items : [];
      const mRows = members.map((m) => {
        const mid = String(m.character_id || '');
        const rl = formatGuildRoleLabel(m.role);
        const nxt = m.role === 'officer' ? 'member' : 'officer';
        const btns = amLeader && mid && mid !== myId
          ? `${btnHtml('btn-guild-role', `data-target-id="${escapeHtml(mid)}" data-role="${nxt}"`, m.role === 'officer' ? '단원 변경' : '간부 임명')}${btnHtml('gold btn-guild-role', `data-target-id="${escapeHtml(mid)}" data-role="leader"`, '단장 위임')}`
          : '';
        const gMemLv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(m.level) || 1)));
        return `<div class="social-row"><div>${pillHtml(m.role === 'leader' ? 'warn' : m.role === 'officer' ? 'ok' : '', rl)} <strong>${escapeHtml(m.name || '단원')}</strong> <span class="social-sub">(${escapeHtml(formatClassLabel(m.class_id || m.class))} · <span class="lv-nowrap">Lv.${gMemLv}</span>)</span></div><div class="social-flex">${btns}</div></div>`;
      }).join('');
      const invEntries = collectTradeableInventoryEntries(st.player);
      const depOpts =
        '<option value="">-- 입고 아이템 선택 --</option>' +
        invEntries.tradeable
          .map((e) => `<option value="${escapeHtml(e.key)}" ${guildDepDraft.itemKey === e.key ? 'selected' : ''}>${escapeHtml(e.label)}</option>`)
          .join('') +
        (invEntries.bound.length
          ? invEntries.bound
              .map((b) => `<option value="" disabled>[귀속 · 입고 불가] ${escapeHtml(b.label)}</option>`)
              .join('')
          : '');
      const wdOpts = '<option value="">-- 출고 아이템 선택 --</option>' + whItems.map((w) => `<option value="${escapeHtml(String(w.id || ''))}" ${guildWdDraft.whId === String(w.id || '') ? 'selected' : ''}>${escapeHtml(formatSocialItemLabel(w.item_id, w.enhance ?? 0, w.qty ?? 1, w.affix_id ?? w.affixId))}</option>`).join('');
      const whList = whItems.length ? whItems.map((w) => `<div>• 📦 ${escapeHtml(formatSocialItemLabel(w.item_id, w.enhance ?? 0, w.qty ?? 1, w.affix_id ?? w.affixId))}</div>`).join('') : '<div class="social-muted">보관 아이템이 없습니다.</div>';

      html =
        boxHtml(
          `🚩 결의단 [${escapeHtml(guild.name || '')}] (${Number(guild.member_count || members.length || 1)}/${Number(guild.max_members || 10)}명)`,
          pillHtml('ok', `내 직책: ${formatGuildRoleLabel(myRole)}`),
          `<div class="social-sub" style="margin-bottom:6px">강령: ${escapeHtml(guild.notice || '강령 없음')}</div><div class="social-scroll">${mRows}</div><div class="social-flex" style="justify-content:space-between"><span class="social-muted">※ 창고 자산 잔존 시 최후 1인 해산 보호(WAREHOUSE_NOT_EMPTY)</span>${btnHtml('danger', 'id="btnGuildLeave"', '결의단 탈퇴 / 해산')}</div>`
        ) +
        boxHtml(
          '🏛 결의단 공용 창고',
          pillHtml('warn', `보관 뎅: ${whCur.toLocaleString()} 뎅`),
          `<div class="social-scroll" style="padding:6px">${whList}</div><div class="social-two-col" style="margin-bottom:0">` +
            `<div class="social-card"><div class="social-sub" style="margin-bottom:5px">⬇ 입고 (전 단원 가능)</div><div style="display:grid;gap:5px"><input type="number" id="inputGuildDepCur" class="social-input" min="0" max="${curHold}" value="${Math.max(0, Math.floor(Number(guildDepDraft.cur) || 0))}"/><select id="selGuildDepItem" class="social-select">${depOpts}</select><input type="number" id="inputGuildDepQty" class="social-input" min="1" max="9999" value="${Math.max(1, Math.floor(Number(guildDepDraft.qty) || 1))}"/>${btnHtml('gold', 'id="btnGuildDeposit"', '공용 창고 입고')}</div></div>` +
            `<div class="social-card"><div class="social-sub" style="margin-bottom:5px">⬆ 출고 (단장·간부 전용)</div>${canWd ? '' : '<div class="social-sub" style="color:#fca5a5;margin-bottom:5px">🔒 단장·간부 전용(403 권한 제한)</div>'}<div style="display:grid;gap:5px"><input type="number" id="inputGuildWdCur" class="social-input" min="0" max="${whCur}" value="${Math.max(0, Math.floor(Number(guildWdDraft.cur) || 0))}" ${canWd ? '' : 'disabled'}/><select id="selGuildWdItem" class="social-select" ${canWd ? '' : 'disabled'}>${wdOpts}</select><input type="number" id="inputGuildWdQty" class="social-input" min="1" max="9999" value="${Math.max(1, Math.floor(Number(guildWdDraft.qty) || 1))}" ${canWd ? '' : 'disabled'}/>${btnHtml('gold', `id="btnGuildWithdraw" ${canWd ? '' : 'disabled'}`, canWd ? '공용 창고 출고' : '출고 불가 (단장·간부 전용 403)')}</div></div></div>`
        );
    }

    const warSt = st.sanctuaryWar || null;
    if (warSt && guild) {
      const clk = warSt.clock;
      const remSec = clk.isStandby ? clk.nextActiveRemainingSec : clk.remainingPhaseSec;
      const fmtT = (s) => `${Math.floor(s / 3600)}시간 ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}분 ${String(s % 60).padStart(2, '0')}초`;
      const rank = (warSt.topGuilds || []).slice(0, 5).map((g, i) => `<div>${i + 1}위 ${escapeHtml(g.guild_name || '')} · ${Number(g.score || 0).toLocaleString()}점${g.is_holder ? ' ⚜' : ''}</div>`).join('') || '<div class="social-muted">이번 회차 각인 점수 기록이 없습니다.</div>';
      const eli = warSt.imprintEligibility;
      const holderLine = warSt.holderGuildName ? `성소 수호 결의단: <strong>${escapeHtml(warSt.holderGuildName)}</strong>` : '성소 수호 결의단: 없음';
      html += boxHtml(
        '⚜ 성소 각인전',
        pillHtml(clk.isWarActive ? 'ok' : 'warn', clk.label),
        `<div class="sanctuary-war-grid" data-sanctuary-war="true"><div class="social-card"><div class="social-sub">${holderLine}</div><div class="social-sub">${clk.isStandby ? '다음 각인전까지' : '남은 시간'}: <strong>${fmtT(remSec)}</strong></div><div class="social-sub">우리 결의단 ${Number(warSt.projectedGuildScore || 0).toLocaleString()}점 / 최소 ${warSt.minImprintScore}점</div><div class="social-sub">혜택: 상점 5% 감면 · 수호 오라(HP +3%, 보스 피해 -4%) · 공용 창고 보급</div></div><div class="social-card"><div class="social-sub" style="margin-bottom:4px">현재 회차 순위</div>${rank}</div></div>` +
          btnHtml('gold', `id="btnSanctuaryImprint" ${eli?.canImprint ? '' : 'disabled'}`, eli?.canImprint ? '⚜ 성소 각인 확정' : `성소 각인 불가${eli?.reason ? ' · ' + escapeHtml(eli.reason) : ''}`)
      );
    }

    body.innerHTML = buildSocialHubTopHtml('guild', st) + html;
    bindSocialHubCommonEvents(body, st);
    bindGuardedClick(body, '#btnSanctuaryImprint', async () => {
      const r = await GameEngine.imprintSanctuary?.();
      socialFeedback = r?.ok
        ? { tone: 'ok', text: '⚜ 성소 각인이 확정되었습니다!' }
        : { tone: 'err', text: r?.error || '성소 각인에 실패했습니다.' };
      await GameEngine.refreshSocialState?.({ silent: true });
    });
    bindVal(body, '#inputGuildName', (v) => { guildCreateDraft.name = v; });
    bindVal(body, '#inputGuildNotice', (v) => { guildCreateDraft.notice = v; });
    bindGuardedClick(body, '#btnGuildCreate', async () => {
      const name = (guildCreateDraft.name || '').trim();
      await execMut(() => SocialService.createGuild(name, (guildCreateDraft.notice || '').trim()), { flushBefore: true, reloadAfter: true, broadcastDomain: 'guild' }, async (r) => {
        guildCreateDraft = { name: '', notice: '' };
        await reloadGuildWarehouseData(r.guild_id || r.guild?.id);
        SoundEngine.playGoldDrop();
        GameEngine.log(`🚩 결의단 [${name}] 창설! (-1,000 뎅)`, 'enchant-ok');
        return `🚩 결의단 [${name}] 창설 완료! (-1,000 뎅)`;
      });
    });
    body.querySelectorAll('.btn-guild-join').forEach((b) => {
      b.onclick = () => runGuardedSocialUiAction(b, () => execMut(() => SocialService.joinGuild(b.dataset.guildId), { flushBefore: false, reloadAfter: true, broadcastDomain: 'guild' }, async () => { await reloadGuildWarehouseData(b.dataset.guildId); return '🚩 결의단에 가입했습니다!'; }));
    });
    body.querySelectorAll('.btn-guild-role').forEach((b) => {
      b.onclick = () => runGuardedSocialUiAction(b, () => execMut(() => SocialService.setGuildRole(b.dataset.targetId, b.dataset.role), { flushBefore: false, reloadAfter: false, broadcastDomain: 'guild' }, `✓ 직책을 [${formatGuildRoleLabel(b.dataset.role)}](으)로 변경했습니다.`));
    });
    if (guild) {
      bindGuardedClick(body, '#btnGuildLeave', () => execMut(() => SocialService.leaveGuild(), { flushBefore: false, reloadAfter: true, broadcastDomain: 'guild' }, (r) => { guildWarehouseCache = { guildId: '', warehouseCur: 0, items: [], myRole: null, error: null }; return r.disbanded ? '결의단이 해산되었습니다.' : '결의단에서 탈퇴했습니다.'; }));
      bindVal(body, '#inputGuildDepCur', (v) => { guildDepDraft.cur = Math.max(0, Math.floor(Number(v) || 0)); });
      const dSel = body.querySelector('#selGuildDepItem');
      if (dSel) dSel.onchange = () => { guildDepDraft.itemKey = dSel.value; };
      bindVal(body, '#inputGuildDepQty', (v) => { guildDepDraft.qty = Math.max(1, Math.floor(Number(v) || 1)); });
      bindGuardedClick(body, '#btnGuildDeposit', async () => {
        const cur = Math.max(0, Math.floor(Number(guildDepDraft.cur) || 0));
        const ch = collectTradeableInventoryEntries(st.player).tradeable.find((e) => e.key === guildDepDraft.itemKey);
        const items = ch
          ? [
              ch.isEquip
                ? {
                    item_id: ch.itemId,
                    enhance: ch.enhance,
                    bag_slot: ch.bagSlot,
                    affix_id: ch.affixId || null,
                    qty: 1
                  }
                : {
                    item_id: ch.itemId,
                    enhance: ch.enhance,
                    qty: Math.max(1, Math.min(ch.maxQty, Math.floor(Number(guildDepDraft.qty) || 1)))
                  }
            ]
          : [];
        if (cur <= 0 && !items.length) { socialFeedback = { tone: 'err', text: '입고할 뎅 또는 아이템을 선택하세요.' }; return; }
        await execMut(() => SocialService.depositGuildWarehouse({ cur, items }), { flushBefore: true, reloadAfter: true, broadcastDomain: 'guild' }, async () => { guildDepDraft = { cur: 0, itemKey: '', qty: 1 }; await reloadGuildWarehouseData(guild.id); SoundEngine.playGoldDrop(); return '🏛 공용 창고 입고 완료!'; });
      });
      bindVal(body, '#inputGuildWdCur', (v) => { guildWdDraft.cur = Math.max(0, Math.floor(Number(v) || 0)); });
      const wSel = body.querySelector('#selGuildWdItem');
      if (wSel) wSel.onchange = () => { guildWdDraft.whId = wSel.value; };
      bindVal(body, '#inputGuildWdQty', (v) => { guildWdDraft.qty = Math.max(1, Math.floor(Number(v) || 1)); });
      bindGuardedClick(body, '#btnGuildWithdraw', async () => {
        const cur = Math.max(0, Math.floor(Number(guildWdDraft.cur) || 0));
        const whRow = guildWdDraft.whId && guildWarehouseCache.items.find((i) => String(i.id) === guildWdDraft.whId);
        const items = guildWdDraft.whId ? [{ warehouse_item_id: guildWdDraft.whId, qty: Math.max(1, Math.min(Math.max(1, Number(whRow?.qty || 1)), Math.floor(Number(guildWdDraft.qty) || 1))) }] : [];
        if (cur <= 0 && !items.length) { socialFeedback = { tone: 'err', text: '출고할 뎅 또는 아이템을 선택하세요.' }; return; }
        await execMut(() => SocialService.withdrawGuildWarehouse({ cur, items }), { flushBefore: false, reloadAfter: true, broadcastDomain: 'guild' }, async () => { guildWdDraft = { cur: 0, whId: '', qty: 1 }; await reloadGuildWarehouseData(guild.id); SoundEngine.playGoldDrop(); return '🏛 공용 창고 출고 완료!'; });
      });
    }
  }

  // ==========================================================================
  // 5. 상단/우하단 버튼 이벤트 바인딩
  // ==========================================================================
  function toggleAutoBuffSetting(kind) {
    const st = GameEngine.getState();
    const p = st?.player;
    if (!p) return;
    if (!p.autoSettings || typeof p.autoSettings !== 'object') {
      p.autoSettings = {
        autoPotionPct: 70,
        autoReturnPct: 25,
        autoUseSkill: true,
        autoLoot: true,
        autoGreenPotion: false,
        autoPolymorph: false
      };
    }
    if (kind === 'haste') {
      p.autoSettings.autoGreenPotion = !p.autoSettings.autoGreenPotion;
      GameEngine.log(
        p.autoSettings.autoGreenPotion
          ? '[자동 버프] 초록물약 자동사용 ON (자동사냥·교전 중 만료 시 자동 갱신)'
          : '[자동 버프] 초록물약 자동사용 OFF',
        p.autoSettings.autoGreenPotion ? 'drop' : 'info'
      );
    } else if (kind === 'poly') {
      p.autoSettings.autoTacticalForm = !Boolean(p.autoSettings.autoTacticalForm);
      p.autoSettings.autoPolymorph = false;
      const tfSnap = GameEngine.getTacticalFormState?.();
      const targetFormName =
        tfSnap?.resolvedTargetForm?.name ||
        tfSnap?.highestUnlockedForm?.name ||
        '전술 형상';
      GameEngine.log(
        p.autoSettings.autoTacticalForm
          ? `[자동 형상] 전술 형상 자동변신 ON (${targetFormName})`
          : '[자동 형상] 전술 형상 자동변신 OFF',
        p.autoSettings.autoTacticalForm ? 'enchant-ok' : 'info'
      );
    }
    updateHud();
    if (activeModalType === 'autosetting' || activeModalType === 'tacticalform') {
      renderActiveModal();
    }
    saveStoredAutoSettings(p.autoSettings);
    GameEngine.saveCurrentCharacter(true);
  }

  function bindHudButtons() {
    if (els.saveAlertBanner) {
      const dismissBtn = els.saveAlertBanner.querySelector('.banner-dismiss-btn');
      if (dismissBtn) {
        dismissBtn.addEventListener('click', () => {
          els.saveAlertBanner.classList.add('hidden');
        });
      }
    }

    document
      .querySelectorAll(
        '.menu-icon-btn[data-modal], .popover-menu-item[data-modal], .orb-dock-btn[data-modal], .gm-console-hud-pill[data-modal]'
      )
      .forEach((btn) => {
        btn.addEventListener('click', (e) => {
          if (btn.classList.contains('gm-console-hud-pill')) {
            e.stopPropagation();
          }
          SoundEngine.unlock();
          setSettingsPopoverOpen(false);
          openModal(btn.dataset.modal);
        });
      });

    if (els.btnHudAvailPoints) {
      els.btnHudAvailPoints.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        const modalTarget = els.btnHudAvailPoints.getAttribute('data-target-modal') || 'ancientrelic';
        openModal(modalTarget);
      });
    }
    if (els.btnHudTalentSubBadge) {
      els.btnHudTalentSubBadge.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        openModal('talent');
      });
    }

    if (els.btnHudSettingsToggle && els.hudSettingsPopover) {
      els.btnHudSettingsToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const isHidden = els.hudSettingsPopover.classList.contains('hidden');
        setSettingsPopoverOpen(isHidden);
      });
      document.addEventListener('pointerdown', (e) => {
        if (els.hudSettingsPopover.classList.contains('hidden')) return;
        if (
          !els.hudSettingsPopover.contains(e.target) &&
          !els.btnHudSettingsToggle.contains(e.target)
        ) {
          setSettingsPopoverOpen(false);
        }
      });
    }

    if (els.btnSocialBarToggle && els.hudSocialBar) {
      els.btnSocialBarToggle.addEventListener('click', () => {
        const nextCollapsed = !els.hudSocialBar.classList.contains('collapsed');
        applySocialBarCollapsed(nextCollapsed, true);
      });
    }

    if (els.minimapZoneName) {
      els.minimapZoneName.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        openModal('worldmap');
      });
    }

    if (els.btnMinimapToggle && els.minimapPanel) {
      els.btnMinimapToggle.addEventListener('click', () => {
        const nextCollapsed = !els.minimapPanel.classList.contains('collapsed');
        applyMinimapCollapsed(nextCollapsed, true);
      });
    }

    els.btnManualSave.addEventListener('click', () => {
      SoundEngine.unlock();
      setSettingsPopoverOpen(false);
      GameEngine.saveCurrentCharacter(false);
    });

    syncUiScaleToggleLabel();
    if (els.btnUiScaleToggle) {
      els.btnUiScaleToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        const nextPreset = cycleUiScalePreset(currentUiScalePreset);
        applyUiScalePreset(nextPreset, true);
        if (activeModalType === 'autosetting') {
          renderActiveModal();
        }
        const effPct = Math.round(
          resolveEffectiveUiClusterScale({
            layoutState: currentLayoutState,
            presetId: nextPreset
          }) * 100
        );
        GameEngine.log(
          `[UI 크기] 인터페이스 배율: ${UI_SCALE_PRESETS[nextPreset]?.label || nextPreset} (${effPct}%)`,
          'info'
        );
      });
    }

    if (els.btnForceAppRefresh) {
      els.btnForceAppRefresh.addEventListener('click', async () => {
        SoundEngine.unlock();
        setSettingsPopoverOpen(false);
        try {
          await GameEngine.saveCurrentCharacter?.(true);
        } catch (_) {}
        try {
          if (window.caches && caches.keys) {
            const ks = await caches.keys();
            await Promise.all(ks.map((k) => caches.delete(k)));
          }
          if (navigator.serviceWorker?.getRegistrations) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.update().catch(() => {})));
          }
        } catch (_) {}
        const url = new URL(window.location.href);
        url.searchParams.set('v', String(Date.now()));
        window.location.replace(url.toString());
      });
    }

    const syncFovToggleLabel = () => {
      if (!els.fovToggleLabel) return;
      const cur = GameEngine.getCameraFovPreset?.() || 'wide';
      els.fovToggleLabel.textContent = CAMERA_FOV_PRESETS[cur]?.shortLabel || '넓은 시야';
    };
    syncFovToggleLabel();
    if (els.btnFovToggle) {
      els.btnFovToggle.addEventListener('click', () => {
        SoundEngine.unlock();
        const nextPreset = GameEngine.toggleCameraFovPreset?.() || 'wide';
        syncFovToggleLabel();
        if (activeModalType === 'autosetting') {
          renderActiveModal();
        }
        GameEngine.log(
          `[카메라 시야] '${CAMERA_FOV_PRESETS[nextPreset]?.label || nextPreset}'로 전환되었습니다.`,
          'info'
        );
      });
    }

    els.btnSoundToggle.addEventListener('click', () => {
      const muted = SoundEngine.toggleMute();
      if (els.soundToggleIcon) {
        mountPixelIconInElement(els.soundToggleIcon, muted ? 'ui_sound_off' : 'ui_sound_on', 15);
      } else {
        els.btnSoundToggle.textContent = muted ? '효과음 OFF' : '효과음 ON';
      }
      if (els.soundToggleLabel) {
        els.soundToggleLabel.textContent = muted ? '효과음 OFF' : '효과음 ON';
      }
      GameEngine.log(muted ? '효과음이 음소거되었습니다.' : '효과음이 활성화되었습니다.', 'info');
    });

    els.btnToggleLog.addEventListener('click', () => {
      const nextCollapsed = !els.systemLogBox.classList.contains('collapsed');
      applySysLogCollapsed(nextCollapsed, true);
    });

    if (els.btnAutoGreenToggle) {
      els.btnAutoGreenToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        toggleAutoBuffSetting('haste');
      });
    }

    if (els.btnAutoPolyToggle) {
      els.btnAutoPolyToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        toggleAutoBuffSetting('poly');
      });
    }

    els.btnAutoToggle.addEventListener('click', () => {
      SoundEngine.unlock();
      GameEngine.toggleAutoHunt();
    });

    if (els.btnPowerSaveMode) {
      els.btnPowerSaveMode.addEventListener('click', () => {
        SoundEngine.unlock();
        openPowerSaveOverlay();
      });
    }

    els.btnPickupAction.addEventListener('click', () => {
      SoundEngine.unlock();
      GameEngine.pickupNearestOrInteract();
    });

    els.btnSubSkill.addEventListener('click', () => {
      SoundEngine.unlock();
      GameEngine.useQuickslot(9);
    });

    if (els.hudBasicReplaceBadge) {
      els.hudBasicReplaceBadge.addEventListener('click', () => {
        SoundEngine.unlock();
        skillBookPanel.setSelectedSkillId('mana_bolt');
        openModal('skills');
      });
    }

    if (els.btnHudVisibilityToggle) {
      els.btnHudVisibilityToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        applyFullHudHidden(!isFullHudHidden);
      });
    }

    if (els.btnHudRestoreFloating) {
      els.btnHudRestoreFloating.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        applyFullHudHidden(false);
      });
    }

    if (els.btnPopoverHudHideToggle) {
      els.btnPopoverHudHideToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        SoundEngine.unlock();
        applyFullHudHidden(!isFullHudHidden);
      });
    }

    if (els.hudTacticalFormBadge) {
      els.hudTacticalFormBadge.addEventListener('click', () => {
        SoundEngine.unlock();
        openModal('tacticalform');
      });
    }

    els.btnCloseModal.addEventListener('click', closeModal);
    if (els.classicModalBox) {
      const handleModalPointerDown = () => modalPointerGuard.onPointerDown();
      const handleModalPointerUp = () =>
        modalPointerGuard.onPointerUp(() => {
          if (activeModalType && !els.modalBackdrop?.classList.contains('hidden')) {
            renderActiveModal();
          }
        });
      els.classicModalBox.addEventListener('pointerdown', handleModalPointerDown, true);
      els.classicModalBox.addEventListener('pointerup', handleModalPointerUp, true);
      els.classicModalBox.addEventListener('pointercancel', handleModalPointerUp, true);
      els.classicModalBox.addEventListener('touchstart', handleModalPointerDown, {
        capture: true,
        passive: true
      });
      els.classicModalBox.addEventListener('touchend', handleModalPointerUp, {
        capture: true,
        passive: true
      });
      els.classicModalBox.addEventListener('touchcancel', handleModalPointerUp, {
        capture: true,
        passive: true
      });
    }
    if (els.modalBodyContent) {
      els.modalBodyContent.addEventListener('click', (e) => {
        const awakenBtn = e.target?.closest?.('[data-pd-open-awaken]');
        if (awakenBtn) {
          e.stopPropagation();
          const sl = awakenBtn.getAttribute('data-pd-open-awaken') || selectedEquipSlot;
          openModal('equipment', { tab: 'awakening', slot: sl });
          return;
        }
        const enhanceBtn = e.target?.closest?.('[data-pd-open-enhance]');
        if (enhanceBtn) {
          e.stopPropagation();
          const sl = enhanceBtn.getAttribute('data-pd-open-enhance') || selectedEquipSlot;
          openModal('equipment', { tab: 'enhance', slot: sl });
        }
      });
    }
    let backdropTouchStarted = false;
    els.modalBackdrop.addEventListener('touchstart', (e) => {
      backdropTouchStarted = e.target === els.modalBackdrop;
    }, { passive: true });
    els.modalBackdrop.addEventListener('touchend', (e) => {
      if (backdropTouchStarted && e.target === els.modalBackdrop) {
        backdropTouchStarted = false;
        closeModal();
      } else {
        backdropTouchStarted = false;
      }
    }, { passive: true });
    els.modalBackdrop.addEventListener('click', (e) => {
      if (e.target === els.modalBackdrop) closeModal();
    });

    els.btnCancelEnchantMode.addEventListener('click', () => {
      setEnchantPendingMode(null);
      if (activeModalType === 'inventory') renderInventoryModal(GameEngine.getState());
    });

    // [P-Shop] 상점 모달 활성 시 PC 물리 키보드 입력(0~9, Backspace, Escape, Enter) 전용 라우팅 및 인게임 단축키 전파 차단
    window.addEventListener(
      'keydown',
      (e) => {
        const modalVisible =
          Boolean(activeModalType) &&
          els.modalBackdrop &&
          !els.modalBackdrop.classList.contains('hidden');
        if (!modalVisible) return;
        const activeTag = document.activeElement?.tagName || '';
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag)) return;

        if (activeModalType === 'shop') {
          const action = mapShopKeyboardEventToAction(e.key);
          if (action) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            if (action.type === 'CLOSE') {
              closeModal();
            } else if (action.type === 'CONFIRM') {
              if (!e.repeat) void executeShopPurchase();
            } else if (shopTab === 'consumables' || shopTab === 'equipment') {
              applyShopKeypadAction(action);
            }
            return;
          }
          // 상점 모달이 열려 있는 동안 인게임 단축키(1~9, q, f, space, wasd 등) 전파 차단
          if (!e.ctrlKey && !e.metaKey && !e.altKey) {
            e.stopPropagation();
          }
        } else if (activeModalType === 'skills') {
          const lower = String(e.key || '').toLowerCase();
          if (e.key === 'Escape' || (lower === 'k' && !e.ctrlKey && !e.metaKey && !e.altKey)) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            closeModal();
            return;
          }
          // 스킬창이 열려 있는 동안 인게임 전투·스킬·물약·이동 단축키 전파 차단
          if (!e.ctrlKey && !e.metaKey && !e.altKey) {
            e.stopPropagation();
          }
        } else if (activeModalType === 'companion') {
          const lower = String(e.key || '').toLowerCase();
          if (e.key === 'Escape' || (lower === 'y' && !e.ctrlKey && !e.metaKey && !e.altKey)) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            closeModal();
            return;
          }
          if (!e.ctrlKey && !e.metaKey && !e.altKey) {
            e.stopPropagation();
          }
        } else if (activeModalType === 'tacticalform') {
          const lower = String(e.key || '').toLowerCase();
          if (
            e.key === 'Escape' ||
            ((lower === 'v' || lower === 'p') && !e.ctrlKey && !e.metaKey && !e.altKey)
          ) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            closeModal();
            return;
          }
          if (!e.ctrlKey && !e.metaKey && !e.altKey) {
            e.stopPropagation();
          }
        } else if (activeModalType === 'gmconsole') {
          if (e.key === 'Escape' || e.key === 'F9') {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            closeModal();
            return;
          }
          if (!e.ctrlKey && !e.metaKey && !e.altKey) {
            e.stopPropagation();
          }
        }
      },
      true
    );

    window.addEventListener('keydown', (e) => {
      if (e.key === 'F9') {
        const curSt = GameEngine.getState();
        if (isGmCharacter(curSt?.player)) {
          e.preventDefault();
          openModal('gmconsole');
          return;
        }
      }
      if (e.key === 'Escape') {
        if (els.exitConfirmBackdrop && !els.exitConfirmBackdrop.classList.contains('hidden')) {
          closeExitConfirmDialog();
        } else if (document.getElementById('progressionResultPopupBackdrop')) {
          closeProgressionResultPopup();
        } else if (document.getElementById('identifyResultPopupBackdrop')) {
          closeIdentifyResultPopup();
        } else if (els.hudSettingsPopover && !els.hudSettingsPopover.classList.contains('hidden')) {
          setSettingsPopoverOpen(false);
        } else if (enchantPendingScrollId) {
          setEnchantPendingMode(null);
          if (activeModalType === 'inventory') renderInventoryModal(GameEngine.getState());
        } else if (activeModalType) {
          closeModal();
        }
      }
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ==========================================================================
  // PH-2.5: 블랙 절전 오버레이(OLED pixel-shift + 오터치 방지 해제) 및 PWA 설치
  // ==========================================================================
  const OLED_SHIFT_OFFSETS = [
    [0, 0],
    [5, -4],
    [-6, 4],
    [4, 6],
    [-5, -5],
    [7, 0],
    [-4, 7],
    [0, -6]
  ];
  const HOLD_UNLOCK_MS = 1200;
  let powerSaveClockTimer = null;
  let powerSaveShiftTimer = null;
  let powerSaveShiftIdx = 0;
  let holdUnlockTimer = null;
  let holdUnlockStartMs = 0;
  let tapHintPulseTimer = null;
  let deferredInstallPrompt = null;

  function formatDurationHms(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function formatWallClock(nowDate = new Date()) {
    const hh = String(nowDate.getHours()).padStart(2, '0');
    const mm = String(nowDate.getMinutes()).padStart(2, '0');
    const ss = String(nowDate.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function renderPowerSaveOverlay(stateOverride = null) {
    if (!els.powerSaveOverlay || els.powerSaveOverlay.classList.contains('hidden')) return;
    const st = stateOverride || GameEngine.getState();
    const ps = PowerSaveManager.getSnapshot();

    if (els.psCurrentClock) els.psCurrentClock.textContent = formatWallClock();
    if (els.psElapsedTime) els.psElapsedTime.textContent = `절전 유지 ${formatDurationHms(ps.elapsedMs)}`;

    if (els.psWakeLockBadge) {
      if (ps.wakeLockStatus === 'active') {
        els.psWakeLockBadge.className = 'ps-wakelock-badge active';
        els.psWakeLockBadge.textContent = '화면유지 ON';
      } else if (ps.wakeLockStatus === 'denied' || ps.wakeLockStatus === 'unsupported') {
        els.psWakeLockBadge.className = 'ps-wakelock-badge warn';
        els.psWakeLockBadge.textContent = 'OS 절전모드 해제 필요';
      } else {
        els.psWakeLockBadge.className = 'ps-wakelock-badge idle';
        els.psWakeLockBadge.textContent = '화면유지 대기';
      }
    }

    const p = st?.player;
    const d = st?.derivedStats;
    if (p && d) {
      const hpCur = Math.ceil(p.hp);
      const mpCur = Math.floor(p.mp);
      const hpPct = Math.max(0, Math.min(100, (hpCur / Math.max(1, d.maxHp)) * 100));
      const mpPct = Math.max(0, Math.min(100, (mpCur / Math.max(1, d.maxMp)) * 100));
      const psTrans = resolveTranscendenceRank(p.level, p.ancientRelic ?? p.ancient_relic);
    if (els.psCharMeta) els.psCharMeta.textContent = `${psTrans.fullLabel} ${p.nickname}`;
      if (els.psHpFill) els.psHpFill.style.width = `${hpPct}%`;
      if (els.psHpText) els.psHpText.textContent = `${hpCur} / ${d.maxHp}`;
      if (els.psMpFill) els.psMpFill.style.width = `${mpPct}%`;
      if (els.psMpText) els.psMpText.textContent = `${mpCur} / ${d.maxMp}`;
    }

    const isAutoOn = Boolean(st?.actorState?.autoHunt);
    const curMapObj = GameData.MAPS[p?.mapId];
    const inSafeMap = Boolean(curMapObj?.safe === true || curMapObj?.isSafeZone);
    const emergencyRecord = ps.emergencyReturn || st?.actorState?.lastEmergencyReturn || null;
    const isSafeStandby = Boolean(!isAutoOn && inSafeMap && (emergencyRecord || st?.actorState?.autoSafeStandby));
    if (els.psAlert) {
      const alerts = p && d
        ? resolveAutoAlerts({
            hp: p.hp,
            maxHp: d.maxHp,
            mp: p.mp,
            maxMp: d.maxMp,
            redPotion: p.consumables?.red_potion || 0,
            concPotion: p.consumables?.conc_potion || 0,
            autoHunt: isAutoOn,
            emergencyReturn: emergencyRecord,
            autoSafeStandby: Boolean(st?.actorState?.autoSafeStandby),
            inSafeZone: inSafeMap
          })
        : [];
      els.psAlert.textContent = alerts.length > 0 ? alerts.map((a) => a.text).join(' · ') : '';
      els.psAlert.classList.toggle('hidden', alerts.length === 0);
    }
    if (els.psAutoStatus) {
      els.psAutoStatus.className = `ps-auto-pill ${isAutoOn ? 'on' : 'off'}`;
      els.psAutoStatus.textContent = isAutoOn
        ? 'AUTO ON'
        : isSafeStandby
          ? '안전 대기 (긴급 귀환)'
          : 'AUTO OFF';
    }

    if (els.psExpGained) els.psExpGained.textContent = `+${ps.expGained.toLocaleString()}`;
    if (els.psGoldGained) els.psGoldGained.textContent = `+${ps.goldGained.toLocaleString()}`;
    if (els.psItemsGained) els.psItemsGained.textContent = `${ps.itemsGained.toLocaleString()}개`;
    if (els.psTopItems) {
      els.psTopItems.textContent =
        ps.topItems.length > 0
          ? `주요 획득: ${ps.topItems.map((it) => `${it.name} x${it.count}`).join(' · ')}`
          : '주요 획득 내역 없음';
    }
  }

  function resetHoldUnlockGesture() {
    if (holdUnlockTimer) {
      clearInterval(holdUnlockTimer);
      holdUnlockTimer = null;
    }
    holdUnlockStartMs = 0;
    if (els.psHoldProgressFill) els.psHoldProgressFill.style.width = '0%';
  }

  function applyOledPixelShift() {
    if (!els.powerSaveShiftBox) return;
    powerSaveShiftIdx = (powerSaveShiftIdx + 1) % OLED_SHIFT_OFFSETS.length;
    const [dx, dy] = OLED_SHIFT_OFFSETS[powerSaveShiftIdx];
    els.powerSaveShiftBox.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  function openPowerSaveOverlay() {
    if (!els.powerSaveOverlay) return;
    if (activeModalType) closeModal();
    setSettingsPopoverOpen(false);

    PowerSaveManager.enterPowerSave();
    SoundEngine.setPowerSaveMute?.(true);
    els.powerSaveOverlay.classList.remove('hidden');
    if (els.btnPowerSaveMode) els.btnPowerSaveMode.classList.add('active');
    if (els.psUnlockSlider) els.psUnlockSlider.value = '0';
    resetHoldUnlockGesture();
    powerSaveShiftIdx = 0;
    if (els.powerSaveShiftBox) els.powerSaveShiftBox.style.transform = 'translate(0px, 0px)';

    renderPowerSaveOverlay();
    if (powerSaveClockTimer) clearInterval(powerSaveClockTimer);
    powerSaveClockTimer = setInterval(() => renderPowerSaveOverlay(), 1000);

    if (powerSaveShiftTimer) clearInterval(powerSaveShiftTimer);
    powerSaveShiftTimer = setInterval(() => applyOledPixelShift(), 60000);
  }

  function closePowerSaveOverlay() {
    resetHoldUnlockGesture();
    if (powerSaveClockTimer) {
      clearInterval(powerSaveClockTimer);
      powerSaveClockTimer = null;
    }
    if (powerSaveShiftTimer) {
      clearInterval(powerSaveShiftTimer);
      powerSaveShiftTimer = null;
    }
    if (els.psUnlockSlider) els.psUnlockSlider.value = '0';
    if (els.powerSaveShiftBox) els.powerSaveShiftBox.style.transform = 'translate(0px, 0px)';
    if (els.powerSaveOverlay) els.powerSaveOverlay.classList.add('hidden');
    if (els.btnPowerSaveMode) els.btnPowerSaveMode.classList.remove('active');

    const psSnapBeforeExit = PowerSaveManager.getSnapshot();
    PowerSaveManager.exitPowerSave();
    SoundEngine.setPowerSaveMute?.(false);
    if (
      psSnapBeforeExit &&
      (psSnapBeforeExit.expGained > 0 ||
        psSnapBeforeExit.goldGained > 0 ||
        psSnapBeforeExit.itemsGained > 0)
    ) {
      GameEngine.log?.(
        `📊 [절전 해제 요약] 누적 EXP +${psSnapBeforeExit.expGained.toLocaleString()} · 뎅 +${psSnapBeforeExit.goldGained.toLocaleString()} · 전리품 ${psSnapBeforeExit.itemsGained}개 — [방치 사냥 리포트(H)]에서 전체 결산 내역을 확인하세요.`,
        'exp'
      );
    }
    updateHud();
  }

  function bindPowerSaveOverlayControls() {
    if (!els.powerSaveOverlay) return;

    els.powerSaveOverlay.addEventListener('click', (e) => {
      if (e.target === els.psUnlockSlider || e.target.closest('#btnPowerSaveHoldUnlock')) return;
      if (els.psTapHint) {
        els.psTapHint.classList.add('pulse');
        if (tapHintPulseTimer) clearTimeout(tapHintPulseTimer);
        tapHintPulseTimer = setTimeout(() => els.psTapHint?.classList.remove('pulse'), 900);
      }
    });

    if (els.psUnlockSlider) {
      els.psUnlockSlider.addEventListener('input', () => {
        if (Number(els.psUnlockSlider.value) >= 92) {
          closePowerSaveOverlay();
        }
      });
      const snapBackSlider = () => {
        if (PowerSaveManager.isPowerSaveActive() && Number(els.psUnlockSlider.value) < 92) {
          els.psUnlockSlider.value = '0';
        }
      };
      els.psUnlockSlider.addEventListener('change', snapBackSlider);
      els.psUnlockSlider.addEventListener('pointerup', snapBackSlider);
      els.psUnlockSlider.addEventListener('touchend', snapBackSlider, { passive: true });
    }

    if (els.btnPowerSaveHoldUnlock) {
      const startHold = (e) => {
        if (e.cancelable) e.preventDefault();
        resetHoldUnlockGesture();
        holdUnlockStartMs = Date.now();
        holdUnlockTimer = setInterval(() => {
          const elapsed = Date.now() - holdUnlockStartMs;
          const pct = Math.min(100, (elapsed / HOLD_UNLOCK_MS) * 100);
          if (els.psHoldProgressFill) els.psHoldProgressFill.style.width = `${pct}%`;
          if (elapsed >= HOLD_UNLOCK_MS) {
            closePowerSaveOverlay();
          }
        }, 40);
      };
      els.btnPowerSaveHoldUnlock.addEventListener('pointerdown', startHold);
      els.btnPowerSaveHoldUnlock.addEventListener('pointerup', resetHoldUnlockGesture);
      els.btnPowerSaveHoldUnlock.addEventListener('pointerleave', resetHoldUnlockGesture);
      els.btnPowerSaveHoldUnlock.addEventListener('pointercancel', resetHoldUnlockGesture);
    }

    PowerSaveManager.subscribe(() => {
      if (PowerSaveManager.isPowerSaveActive()) {
        renderPowerSaveOverlay();
      }
    });
  }

  function isStandalonePwa() {
    if (typeof window === 'undefined') return false;
    const byMedia = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
    const byNavigator = Boolean(window.navigator?.standalone);
    return byMedia || byNavigator;
  }

  function initPwaInstallSupport() {
    if (!els.btnPwaInstall || typeof window === 'undefined') return;
    if (isStandalonePwa()) {
      els.btnPwaInstall.classList.add('hidden');
      return;
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (!isStandalonePwa()) {
        els.btnPwaInstall.classList.remove('hidden');
      }
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      els.btnPwaInstall.classList.add('hidden');
      GameEngine.log('📲 발트라 연대기 앱 설치가 완료되었습니다.', 'enchant-ok');
    });

    els.btnPwaInstall.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      try {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice?.outcome === 'accepted') {
          deferredInstallPrompt = null;
          els.btnPwaInstall.classList.add('hidden');
        }
      } catch (_) {}
    });
  }

  // 엔진 콜백 연결 및 구동 시작
  GameEngine.setCallbacks({
    onLog: appendSystemLog,
    onHudUpdate: updateHud,
    onOpenModal: openModal,
    onInventoryChanged: () => {
      updateHud();
      if (activeModalType === 'market') {
        const liveSt = GameEngine.getState();
        consignmentMarketPanel.updateCurrencyOnly(liveSt?.player?.cur ?? liveSt?.player?.gold ?? 0);
        return;
      }
      if (activeModalType === 'inventory') {
        const liveSt = GameEngine.getState();
        const liveP = liveSt?.player;
        if (!liveP) return;
        const nextSig = computeInventoryDomSignature(liveP, {
          selectedInvUid,
          enchantPendingScrollId,
          feedbackText: lastEnchantFeedback?.text || '',
          isSplitModal: Boolean(currentLayoutState?.isSplitModal)
        });
        if (lastRenderedModalType === 'inventory' && nextSig === lastInventoryDomSig) {
          tryPatchInventoryCurrencyOnly(els.modalBodyContent, liveP.cur ?? liveP.gold ?? 0);
          return;
        }
        if (modalPointerGuard.isInteracting()) {
          modalPointerGuard.deferRender();
          return;
        }
        renderActiveModal();
        return;
      }
      if (activeModalType === 'equipment') {
        const liveSt = GameEngine.getState();
        const liveP = liveSt?.player;
        if (!liveP) return;
        if (equipModeTab === 'awakening') {
          if (!ancientRelicPanel.isBusy()) {
            const liveArSig = ancientRelicPanel.getLiveSignature();
            if (liveArSig && liveArSig !== lastAncientRelicModalSignature) {
              if (modalPointerGuard.isInteracting()) {
                modalPointerGuard.deferRender();
              } else {
                renderActiveModal();
              }
            } else {
              ancientRelicPanel.patchLiveValues(els.modalBodyContent);
            }
          }
          return;
        }
        if (equipModeTab === 'enhance') {
          if (modalPointerGuard.isInteracting()) {
            modalPointerGuard.deferRender();
            return;
          }
          renderActiveModal();
          return;
        }
        const nextEqSig = computeEquipmentDomSignature(liveP, liveSt.derivedStats, {
          selectedEquipSlot,
          equipModeTab
        });
        if (lastRenderedModalType === 'equipment' && nextEqSig === lastEquipmentDomSig) {
          tryPatchEquipmentLiveStatsOnly(els.modalBodyContent, liveP, liveSt.derivedStats);
          return;
        }
        if (modalPointerGuard.isInteracting()) {
          modalPointerGuard.deferRender();
          return;
        }
        renderActiveModal();
        return;
      }
      if (activeModalType === 'tacticalform') {
        const liveTfSig = tacticalFormPanel.getLiveSignature();
        if (liveTfSig && liveTfSig !== lastTacticalFormModalSignature) {
          if (modalPointerGuard.isInteracting()) {
            modalPointerGuard.deferRender();
          } else {
            renderActiveModal();
          }
        } else {
          tacticalFormPanel.patchLiveValues(els.modalBodyContent);
        }
        return;
      }
      if (
        (activeModalType === 'companion' && !companionPanel.isBusy()) ||
        (activeModalType === 'forge' && forgeModeTab === 'craft' && !craftingPanel.isBusy()) ||
        (activeModalType === 'forge' && forgeModeTab === 'awakening' && !ancientRelicPanel.isBusy())
      ) {
        if (modalPointerGuard.isInteracting()) {
          modalPointerGuard.deferRender();
          return;
        }
        renderActiveModal();
      }
    }
  });

  let allowImmediateExit = false;
  let exitConfirmInFlight = false;
  let backGuardGestureArmed = false;

  function isExitConfirmDialogOpen() {
    return Boolean(els.exitConfirmBackdrop && !els.exitConfirmBackdrop.classList.contains('hidden'));
  }

  function openExitConfirmDialog() {
    if (!els.exitConfirmBackdrop) return;
    const hasActivePlayer = Boolean(GameEngine.getState()?.player);
    if (els.exitConfirmDesc) {
      els.exitConfirmDesc.innerHTML = hasActivePlayer
        ? '정말 게임을 종료하시겠습니까?<br /><span class="exit-confirm-sub">종료 시 현재 진행 상태를 서버에 안전하게 저장합니다.</span>'
        : '정말 게임을 종료하시겠습니까?<br /><span class="exit-confirm-sub">종료 버튼을 누르면 발트라 연대기 화면을 닫습니다.</span>';
    }
    if (els.btnExitConfirmAccept) {
      els.btnExitConfirmAccept.disabled = false;
      els.btnExitConfirmAccept.textContent = hasActivePlayer ? '저장 후 종료' : '종료하기';
    }
    if (els.btnExitConfirmCancel) {
      els.btnExitConfirmCancel.disabled = false;
    }
    els.exitConfirmBackdrop.classList.remove('hidden');
  }

  function closeExitConfirmDialog() {
    if (!els.exitConfirmBackdrop || exitConfirmInFlight) return;
    els.exitConfirmBackdrop.classList.add('hidden');
    armHistoryBackGuard(window);
  }

  async function confirmSaveAndExitApp() {
    if (exitConfirmInFlight) return;
    exitConfirmInFlight = true;
    const hasActivePlayer = Boolean(GameEngine.getState()?.player);

    if (els.btnExitConfirmAccept) {
      els.btnExitConfirmAccept.disabled = true;
      els.btnExitConfirmAccept.textContent = hasActivePlayer ? '저장 중...' : '종료 중...';
    }
    if (els.btnExitConfirmCancel) {
      els.btnExitConfirmCancel.disabled = true;
    }

    try {
      if (hasActivePlayer) {
        await Promise.race([
          Promise.resolve(GameEngine.saveCurrentCharacter?.(true, { force: true })).catch(() => null),
          new Promise((resolve) => setTimeout(resolve, 2500))
        ]);
      }
      await Promise.race([
        Promise.resolve(GameEngine.disconnectMultiplayer?.()).catch(() => null),
        new Promise((resolve) => setTimeout(resolve, 800))
      ]);
    } catch (_) {}

    exitConfirmInFlight = false;
    allowImmediateExit = true;
    if (els.exitConfirmBackdrop) {
      els.exitConfirmBackdrop.classList.add('hidden');
    }

    try {
      window.close();
    } catch (_) {}
    try {
      if (window.history.length > 1) {
        window.history.go(-2);
      } else {
        window.history.back();
      }
    } catch (_) {}

    // 일반 모바일 브라우저 탭에서 window.close() / 이전 히스토리 이탈이 제한된 경우 안전하게 성문 타이틀로 복귀
    setTimeout(() => {
      if (typeof document === 'undefined' || document.hidden) return;
      allowImmediateExit = false;
      armHistoryBackGuard(window);
      if (PowerSaveManager.isPowerSaveActive()) {
        closePowerSaveOverlay();
      }
      if (activeModalType) closeModal();
      els.hudLayer?.classList.add('hidden');
      els.loginOverlay?.classList.remove('hidden');
      if (els.loginErrorMsg) {
        els.loginErrorMsg.style.color = '#86efac';
        els.loginErrorMsg.textContent = '진행 상태가 안전하게 저장되었습니다.';
      }
    }, 360);
  }

  function bindMobileBackExitGuard() {
    if (typeof window === 'undefined') return;
    armHistoryBackGuard(window);

    // Chrome/Android History Manipulation Intervention 대응: 최초 사용자 제스처 시점에 유효 히스토리 가드 확정
    const armOnUserGesture = () => {
      const res = armHistoryBackGuard(window, { forcePush: !backGuardGestureArmed });
      if (res.armed) {
        backGuardGestureArmed = true;
      }
    };
    window.addEventListener('pointerdown', armOnUserGesture, { once: true, passive: true });
    window.addEventListener('touchstart', armOnUserGesture, { once: true, passive: true });
    window.addEventListener('keydown', armOnUserGesture, { once: true, passive: true });

    els.btnExitConfirmCancel?.addEventListener('click', () => {
      closeExitConfirmDialog();
    });
    els.btnExitConfirmAccept?.addEventListener('click', () => {
      void confirmSaveAndExitApp();
    });
    els.exitConfirmBackdrop?.addEventListener('click', (e) => {
      if (e.target === els.exitConfirmBackdrop) {
        closeExitConfirmDialog();
      }
    });

    window.addEventListener('popstate', () => {
      const action = resolveMobileBackAction({
        allowImmediateExit,
        exitConfirmOpen: isExitConfirmDialogOpen(),
        progressionPopupOpen: Boolean(document.getElementById('progressionResultPopupBackdrop')),
        identifyPopupOpen: Boolean(document.getElementById('identifyResultPopupBackdrop')),
        settingsPopoverOpen: Boolean(
          els.hudSettingsPopover && !els.hudSettingsPopover.classList.contains('hidden')
        ),
        enchantPendingActive: Boolean(enchantPendingScrollId),
        activeModalOpen: Boolean(
          activeModalType || (els.modalBackdrop && !els.modalBackdrop.classList.contains('hidden'))
        )
      });

      if (action === MOBILE_BACK_ACTIONS.BYPASS_EXIT) {
        return;
      }

      // 히스토리 센티넬이 pop 되었으므로 즉시 재장전하여 브라우저/PWA 강제 이탈을 차단
      armHistoryBackGuard(window, { forcePush: true });
      backGuardGestureArmed = true;

      if (action === MOBILE_BACK_ACTIONS.CLOSE_EXIT_CONFIRM) {
        closeExitConfirmDialog();
      } else if (action === MOBILE_BACK_ACTIONS.CLOSE_PROGRESSION_POPUP) {
        closeProgressionResultPopup();
      } else if (action === MOBILE_BACK_ACTIONS.CLOSE_IDENTIFY_POPUP) {
        closeIdentifyResultPopup();
      } else if (action === MOBILE_BACK_ACTIONS.CLOSE_SETTINGS_POPOVER) {
        setSettingsPopoverOpen(false);
      } else if (action === MOBILE_BACK_ACTIONS.CANCEL_ENCHANT_PENDING) {
        setEnchantPendingMode(null);
        if (activeModalType === 'inventory') renderInventoryModal(GameEngine.getState());
      } else if (action === MOBILE_BACK_ACTIONS.CLOSE_ACTIVE_MODAL) {
        closeModal();
      } else {
        openExitConfirmDialog();
      }
    });
  }

  mountHudEnhancements();
  initCompactHudStateAndObserver();
  bindHudButtons();
  bindPowerSaveOverlayControls();
  bindMobileBackExitGuard();
  if (typeof document !== 'undefined') {
    SoundEngine.setBackgroundMute?.(Boolean(document.hidden));
    document.addEventListener('visibilitychange', () => {
      SoundEngine.setBackgroundMute?.(Boolean(document.hidden));
    });
  }
  initPwaInstallSupport();
  initLoginScreen();

  const optionalChat = import.meta.glob('./chatPanel.js');
  Object.values(optionalChat).forEach((load) => load().then((m) => m.initChatPanel?.()));

  tryAutoRestoreSession();
}
