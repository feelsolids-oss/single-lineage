/* ==========================================================================
   GameEngine - 발트라 연대기 엔진 파사드 / 오케스트레이터 (<= 200줄 계약 엄수)
   - 5개 도메인 서브모듈(combat, entities, renderer, input, loop) 초기화·조립
   - 외부 모듈(uiController, chatPanel, window.GameEngine)에 기존 공개 API 위임
   ========================================================================== */

import { createCombatDomain } from '../game/combat.js';
import { createEntitiesDomain } from '../game/entities.js';
import { createRendererDomain } from '../game/renderer.js';
import { createInputDomain } from '../game/input.js';
import { createLoopDomain } from '../game/loop.js';
import { resolveWorldClock } from './worldClock.js';
import { QUOTA_PROFILE_ULTRA_LOW } from './quotaBudget.js';

function assembleGameEngine() {
  const net = {
    RealtimeClient: {
      on: () => () => {}, connectRoom: async () => ({ ok: false }),
      switchMap: async () => ({ ok: false }), disconnectRoom: async () => {},
      sendMove: () => false, flushPriorityEvent: () => false,
      setDensity: () => null, getThrottleState: () => null,
      sendFx: () => false, sendCombat: () => false, sendState: () => false,
      getCurrentMapId: () => '', getHandoffState: () => 'IDLE',
      getActiveChannelTopics: () => [],
      getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
    },
    PresenceManager: {
      attach: () => {}, detach: () => {},
      beginMapHandoff: () => false, completeMapHandoff: () => false,
      switchMap: async () => ({ ok: false }), updateState: () => {},
      onChange: () => () => {}, getOnlineList: () => [],
      getOnlineCount: () => 0, getMapId: () => ''
    },
    ready: null
  };

  net.ready = Promise.all([import('../net/realtime.js'), import('../net/presence.js')])
    .then(([rtMod, prMod]) => {
      net.RealtimeClient = rtMod.RealtimeClient;
      net.PresenceManager = prMod.PresenceManager;
    })
    .catch(() => {});

  const state = {
    net,
    quotaSaverProfile: QUOTA_PROFILE_ULTRA_LOW,
    worldClockProvider: resolveWorldClock,
    worldClock: resolveWorldClock(Date.now()),
    callbacks: {
      onLog: () => {}, onHudUpdate: () => {},
      onOpenModal: () => {}, onInventoryChanged: () => {}
    }
  };

  const setCallbacks = (cb) => { state.callbacks = { ...state.callbacks, ...cb }; };
  const log = (msg, category = 'info') => { state.callbacks.onLog(msg, category); };
  const actions = { setCallbacks, log };
  const ctx = { state, actions };

  const renderer = Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));

  const publicApi = {
    setCallbacks, log,
    startSession: loop.startSession,
    disconnectMultiplayer: loop.disconnectMultiplayer,
    getNetMetrics: loop.getNetMetrics,
    getState: loop.getState,
    saveCurrentCharacter: loop.saveCurrentCharacter,
    getGroundDropCount: entities.getGroundDropCount,
    pickupNearestOrInteract: entities.pickupNearestOrInteract,
    toggleAutoHunt: entities.toggleAutoHunt,
    enterMap: entities.enterMap,
    ensurePlayerUnstuck: entities.ensurePlayerUnstuck,
    resetMovementInputs: input.resetMovementInputs,
    getLegendaryCooldownState: combat.getLiveLegendaryCooldown,
    refreshLegendaryCooldown: combat.refreshLegendaryCooldown,
    tryClaimLegendaryDrop: combat.tryClaimLegendaryDrop,
    getSocialState: combat.getSocialState,
    refreshSocialState: combat.refreshSocialState,
    reloadAuthoritativeCharacter: combat.reloadAuthoritativeCharacter,
    runSocialAssetMutation: combat.runSocialAssetMutation,
    getOnlinePeers: combat.getOnlinePeers,
    attackPlayerTarget: combat.attackPlayerTarget,
    applyDamageToPlayer: combat.applyDamageToPlayer,
    recalcStats: combat.recalcStats,
    useQuickslot: combat.useQuickslot,
    useConsumableItem: combat.useConsumableItem,
    usePrimarySkill: combat.usePrimarySkill,
    useSecondarySkill: combat.useSecondarySkill,
    performEnchant: combat.performEnchant,
    equipItemFromBag: combat.equipItemFromBag,
    unequipSlot: combat.unequipSlot,
    applyPolymorph: combat.applyPolymorph
  };

  return Object.defineProperties(publicApi, {
    getTalentState: { value: combat.getTalentState },
    allocateTalent: { value: combat.allocateTalent },
    resetTalents: { value: combat.resetTalents },
    useClassSkill: { value: combat.useClassSkill },
    getSkillTreeState: { value: combat.getSkillTreeState },
    setBasicReplaceEnabled: { value: combat.setBasicReplaceEnabled },
    setSkillAutoEnabled: { value: combat.setSkillAutoEnabled },
    assignSkillQuickslot: { value: combat.assignSkillQuickslot },
    clearSkillQuickslot: { value: combat.clearSkillQuickslot },
    resetSkillQuickslots: { value: combat.resetSkillQuickslots },
    setUiModalState: { value: combat.setUiModalState },
    handoffMultiplayerMap: { value: loop.handoffMultiplayerMap },
    getOpenFieldHostState: { value: loop.getOpenFieldHostState },
    getCameraFovPreset: { value: renderer.getCameraFovPreset },
    setCameraFovPreset: { value: renderer.setCameraFovPreset },
    toggleCameraFovPreset: { value: renderer.toggleCameraFovPreset },
    syncViewportNow: { value: renderer.syncViewportNow },
    getWorldClock: { value: loop.getWorldClock },
    setWorldClockOverride: { value: loop.setWorldClockOverride },
    setWorldClockProvider: { value: loop.setWorldClockProvider },
    craftItem: { value: combat.craftItem },
    learnSkillTome: { value: combat.learnSkillTome },
    atoneAlignment: { value: combat.atoneAlignment },
    getCompanionState: { value: combat.getCompanionState },
    unlockCompanionContract: { value: combat.unlockCompanionContract },
    setActiveCompanion: { value: combat.setActiveCompanion },
    summonActiveCompanion: { value: combat.summonActiveCompanion },
    getSanctuaryWarState: { value: combat.getSanctuaryWarState },
    flushSanctuaryScoreBatchNow: { value: combat.flushSanctuaryScoreBatchNow },
    imprintSanctuary: { value: combat.imprintSanctuary },
    getTacticalFormState: { value: combat.getTacticalFormState },
    setPreferredTacticalForm: { value: combat.setPreferredTacticalForm },
    applyTacticalForm: { value: combat.applyTacticalForm },
    batchSellBagEquips: { value: combat.batchSellBagEquips },
    toggleEquipLock: { value: combat.toggleEquipLock },
    identifyEquip: { value: combat.identifyEquip },
    reforgeEquipAffix: { value: combat.reforgeEquipAffix },
    getEquipCollectionState: { value: combat.getEquipCollectionState },
    registerEquipCollection: { value: combat.registerEquipCollection },
    runAutoRestockNow: { value: combat.runAutoRestockNow },
    getHuntingReportSnapshot: { value: combat.getHuntingReportSnapshot },
    resetHuntingReport: { value: combat.resetHuntingReport },
    getMarketBoardState: { value: combat.getMarketBoardState },
    fetchMarketBoard: { value: combat.fetchMarketBoard },
    registerMarketListing: { value: combat.registerMarketListing },
    buyMarketListing: { value: combat.buyMarketListing },
    cancelMarketListing: { value: combat.cancelMarketListing },
    changeCharacterPin: { value: combat.changeCharacterPin },
    getProofTowerState: { value: combat.getProofTowerState },
    startProofTowerStage: { value: combat.startProofTowerStage },
    forfeitProofTowerRun: { value: combat.forfeitProofTowerRun },
    claimProofTowerWeeklyReward: { value: combat.claimProofTowerWeeklyReward },
    fetchProofTowerRankings: { value: combat.fetchProofTowerRankings },
    getAbyssRiftState: { value: combat.getAbyssRiftState },
    startAbyssRiftRaid: { value: combat.startAbyssRiftRaid },
    forfeitAbyssRiftRaid: { value: combat.forfeitAbyssRiftRaid },
    fetchAbyssRiftRankings: { value: combat.fetchAbyssRiftRankings },
    getWorldBossState: { value: combat.getWorldBossState },
    fetchWorldBossStatus: { value: combat.fetchWorldBossStatus },
    startWorldBossStrike: { value: combat.startWorldBossStrike },
    forfeitWorldBossStrike: { value: combat.forfeitWorldBossStrike },
    claimWorldBossSettlement: { value: combat.claimWorldBossSettlement },
    getSanctuarySiegeState: { value: combat.getSanctuarySiegeState },
    fetchSanctuarySiegeStatus: { value: combat.fetchSanctuarySiegeStatus },
    startSanctuarySiege: { value: combat.startSanctuarySiege },
    forfeitSanctuarySiege: { value: combat.forfeitSanctuarySiege },
    claimSanctuarySiegeSettlement: { value: combat.claimSanctuarySiegeSettlement },
    getGmState: { value: combat.getGmState },
    executeGmCommand: { value: combat.executeGmCommand },
    getAncientRelicState: { value: combat.getAncientRelicState },
    imprintAncientRelic: { value: combat.imprintAncientRelic },
    awakenEquipmentSlot: { value: combat.awakenEquipmentSlot },
    transferPersonalWarehouse: { value: combat.transferPersonalWarehouse }
  });
}

export const GameEngine = (() => {
  const publicApi = assembleGameEngine();
  if (typeof window !== 'undefined') {
    window.GameEngine = publicApi;
  }
  return publicApi;
})();
