/* ==========================================================================
   loop.js - requestAnimationFrame 틱 스케줄러, dt 보정 및 세션/루프 생명주기 모듈
   - 고정 상한(0.05s) 가변 dt 보정, 시작·정지·일시정지·재개 제어, 멀티플레이/자동저장 연동
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { StorageService } from '../net/storage.js';
import { SessionManager } from '../net/session.js';
import {
  AOI_RADIUS_TILES,
  DEFAULT_MAP_ID,
  isWithinAoiRadius,
  normalizeMapChannelId,
  resolveOpenFieldThrottleProfile
} from '../net/netConfig.js';
import {
  HOST_RELAXED_BROADCAST_INTERVAL_MS,
  resolveEffectiveMonsterSyncMode,
  createOpenFieldHostCoordinator
} from '../net/openFieldHost.js';
import { RemotePlayers } from './remotePlayers.js';
import { PowerSaveManager } from '../core/powerSave.js';
import { HuntingReportTracker } from '../core/huntingReport.js';
import { sanitizeEquipCollection } from '../core/equipCollection.js';
import {
  sanitizeAncientRelicState,
  mergeAuthoritativeAncientRelicState
} from '../core/ancientRelicAwakening.js';
import { sanitizeAbyssRiftProgress } from '../core/abyssRiftRaid.js';
import { SocialService } from '../net/social.js';
import {
  autosaveIntervalSec,
  createJitteredPoller,
  resolvePollMode
} from '../core/pollPolicy.js';
import {
  QUOTA_PROFILE_ULTRA_LOW,
  ULTRA_LOW_QUOTA_POLICY,
  calcUltraLowMoveIntervalMs,
  isUltraLowPrioritySuppressed,
  getUltraLowPriorityCooldownMs,
  resolveEffectiveAutosaveIntervalSec
} from '../core/quotaBudget.js';
import { buildSaveSignature, createSaveGate } from '../core/saveGate.js';
import {
  calcMpRegenPerSec,
  evaluateAutoPvpDefenseResponse
} from '../core/autoPolicy.js';
import { applyStoredAutoSettings } from '../core/autoSettingsStore.js';
import { applyStoredSkillBookToPlayer } from '../core/skillBook.js';
import {
  MAX_LEVEL,
  isMaxLevel,
  calcExpNeeded,
  clampAlignment,
  getAlignmentTier,
  getAlignmentGrade5,
  getAlignmentLabel,
  encodeAlignmentPresenceCode,
  getSanctuaryShackleSeconds,
  normalizeAutoSettings,
  sanitizePlayerTalents,
  stepMotionTimers,
  DEFAULT_DAY_WORLD_CLOCK,
  NIGHT_UNDEAD_FRENZY_ANNOUNCEMENT,
  createFixedWorldClock,
  resolveWorldClock,
  sanitizeUnlockedCompanions,
  normalizeActiveCompanionId,
  getPlayerSummonRemainingSec,
  resolvePresenceCompanionId,
  tickCompanionSummonTimer,
  isValidTacticalFormId,
  getTacticalFormById,
  getHasteItemSpec,
  resolveHasteTier,
  normalizeHasteTier,
  normalizeActiveTempoBuffs,
  buildActiveTempoBuffsPayload
} from '../core/rules.js';

export const MAX_FRAME_DT = 0.05;

export function createLoopDomain(ctx = {}) {
  const state = ctx.state || {};
  const actions = ctx.actions || {};

  if (state.running === undefined) state.running = false;
  if (state.paused === undefined) state.paused = false;
  if (state.rafId === undefined) state.rafId = null;
  if (state.lastTime === undefined) state.lastTime = 0;
  if (state.worldTime === undefined) state.worldTime = 0;
  if (state.autoSaveTimer === undefined) state.autoSaveTimer = 0;
  if (!state.session) {
    state.session = {
      secretCode: '1234',
      nickname: '',
      pin: ''
    };
  }
  if (!state.netUnsubs) state.netUnsubs = [];
  if (state.presenceHeartbeatTimer === undefined) state.presenceHeartbeatTimer = null;
  if (state.socialPollTimer === undefined) state.socialPollTimer = null;
  if (!Array.isArray(state.pollers)) state.pollers = [];
  if (!state.saveGate) state.saveGate = createSaveGate();
  if (state.autoSaveIntervalSec === undefined) state.autoSaveIntervalSec = 30;
  if (state.activeCharacterId === undefined) state.activeCharacterId = '';
  if (state.mpConnectSeq === undefined) state.mpConnectSeq = 0;
  if (state.mapHandoffSeq === undefined) state.mapHandoffSeq = 0;
  if (state.lastSnapshotX === undefined) state.lastSnapshotX = NaN;
  if (!state.worldClock) state.worldClock = DEFAULT_DAY_WORLD_CLOCK;
  if (state.lastAnnouncedWorldPhaseId === undefined) state.lastAnnouncedWorldPhaseId = null;

  function maybeAnnounceNightUndeadFrenzy(prevPhaseId, nextClock) {
    const nextPhaseId = nextClock?.phaseId || 'day';
    if (!state.player) {
      state.lastAnnouncedWorldPhaseId = nextPhaseId;
      return;
    }
    if (
      state.lastAnnouncedWorldPhaseId !== 'night' &&
      prevPhaseId !== 'night' &&
      nextPhaseId === 'night'
    ) {
      state.lastAnnouncedWorldPhaseId = 'night';
      actions.log?.(NIGHT_UNDEAD_FRENZY_ANNOUNCEMENT, 'warn');
      return;
    }
    state.lastAnnouncedWorldPhaseId = nextPhaseId;
  }

  function syncWorldClock(wallNow) {
    const prevPhaseId = state.worldClock?.phaseId || 'day';
    if (state.worldClockOverride) {
      state.worldClock = state.worldClockOverride;
      maybeAnnounceNightUndeadFrenzy(prevPhaseId, state.worldClock);
      return state.worldClock;
    }
    if (typeof state.worldClockProvider === 'function') {
      state.worldClock = state.worldClockProvider(wallNow) || DEFAULT_DAY_WORLD_CLOCK;
      maybeAnnounceNightUndeadFrenzy(prevPhaseId, state.worldClock);
      return state.worldClock;
    }
    if (!state.worldClock) {
      state.worldClock = DEFAULT_DAY_WORLD_CLOCK;
    }
    maybeAnnounceNightUndeadFrenzy(prevPhaseId, state.worldClock);
    return state.worldClock;
  }

  function getWorldClock() {
    return state.worldClock || DEFAULT_DAY_WORLD_CLOCK;
  }

  function setWorldClockOverride(clockOrPhase = null, phaseProgress = 0.5) {
    const prevPhaseId = state.worldClock?.phaseId || 'day';
    if (!clockOrPhase) {
      state.worldClockOverride = null;
      return syncWorldClock(state.lastWallTickAt || Date.now());
    }
    if (typeof clockOrPhase === 'string') {
      state.worldClockOverride = createFixedWorldClock(clockOrPhase, phaseProgress);
    } else if (typeof clockOrPhase === 'number' && Number.isFinite(clockOrPhase)) {
      state.worldClockOverride = resolveWorldClock(clockOrPhase);
    } else if (typeof clockOrPhase === 'object' && clockOrPhase.phaseId) {
      state.worldClockOverride = clockOrPhase;
    }
    state.worldClock = state.worldClockOverride || DEFAULT_DAY_WORLD_CLOCK;
    maybeAnnounceNightUndeadFrenzy(prevPhaseId, state.worldClock);
    return state.worldClock;
  }

  function setWorldClockProvider(providerFn = null) {
    state.worldClockProvider = typeof providerFn === 'function' ? providerFn : null;
    return syncWorldClock(state.lastWallTickAt || Date.now());
  }
  if (state.lastSnapshotY === undefined) state.lastSnapshotY = NaN;
  if (state.lastSnapshotMap === undefined) state.lastSnapshotMap = '';
  if (!state.frameTimestamps) state.frameTimestamps = [];
  if (state.currentFps === undefined) state.currentFps = 60;
  if (!state.openFieldCoordinator) {
    state.openFieldCoordinator = createOpenFieldHostCoordinator();
  }
  if (state.openFieldCadenceMode === undefined) state.openFieldCadenceMode = 'normal';
  if (state.openFieldInterpDurationSec === undefined) state.openFieldInterpDurationSec = 0.26;
  if (state.bgLoopTimer === undefined) state.bgLoopTimer = null;
  if (state.lastWallTickAt === undefined) state.lastWallTickAt = 0;
  if (!state.lastMonsterSyncReplyByPeer) state.lastMonsterSyncReplyByPeer = new Map();

  function getRealtime() {
    return state.net?.RealtimeClient;
  }

  function getPresence() {
    return state.net?.PresenceManager;
  }

  function readSelfActivityFlags() {
    const visibilityState =
      typeof document !== 'undefined' && document.visibilityState === 'hidden'
        ? 'hidden'
        : 'visible';
    const powerSave = Boolean(
      state.powerSaveActive || PowerSaveManager.isPowerSaveActive()
    );
    return { visibilityState, powerSave };
  }

  function buildPresenceTrackMeta(baseProfile = null) {
    const base = baseProfile || actions.buildPresenceProfile?.() || {};
    const activity = readSelfActivityFlags();
    const alignCode = base.align
      ? String(base.align)
      : encodeAlignmentPresenceCode(state.player?.alignment ?? 500);
    const companionId =
      base.companionId !== undefined
        ? base.companionId || null
        : resolvePresenceCompanionId(state.player, GameData.COMPANIONS_BY_ID);
    const isSanctuaryHolder =
      base.isSanctuaryHolder !== undefined
        ? Boolean(base.isSanctuaryHolder)
        : Boolean(state.player?.isSanctuaryHolder);
    const formId =
      base.formId !== undefined
        ? isValidTacticalFormId(base.formId)
          ? base.formId
          : null
        : (state.player?.buffs?.tacticalFormRemainSec || 0) > 0 &&
            isValidTacticalFormId(state.player?.buffs?.tacticalFormId)
          ? state.player.buffs.tacticalFormId
          : null;
    const hasteTier =
      base.hasteTier !== undefined
        ? normalizeHasteTier(base.hasteTier)
        : resolveHasteTier({
            stage1Active: (state.player?.buffs?.hasteStage1RemainSec || 0) > 0,
            stage2Active:
              (state.player?.buffs?.hasteStage2RemainSec || 0) > 0 &&
              Boolean(state.player?.buffs?.hasteStage2ItemId)
          });
    const weaponEnchant = Math.max(
      0,
      Math.min(
        30,
        Math.floor(
          Number(
            base.weaponEnchant ??
              state.derivedStats?.weaponEnchant ??
              state.player?.equipment?.weapon?.enchant
          ) || 0
        )
      )
    );
    return {
      ...base,
      isGm: Boolean(state.player?.isGm),
      align: alignCode,
      companionId,
      isSanctuaryHolder,
      formId,
      hasteTier,
      weaponEnchant,
      visibilityState: activity.visibilityState,
      powerSave: activity.powerSave,
      ...(state.mapEnteredAt ? { joinedAt: state.mapEnteredAt } : {})
    };
  }

  function isUltraLowQuotaMode() {
    return state.quotaSaverProfile === QUOTA_PROFILE_ULTRA_LOW;
  }

  function isRealtimeSharedMapActive(map) {
    if (state.player?.isGm) return false;
    if (isUltraLowQuotaMode() && ULTRA_LOW_QUOTA_POLICY.localMonsterHunting) return false;
    if (!map || resolveEffectiveMonsterSyncMode(map) !== 'shared') return false;
    if (!state.activeCharacterId) return false;
    const rt = getRealtime();
    const metrics = rt?.getMetrics?.();
    if (!metrics || metrics.connected !== true) return false;
    const rtMap = rt?.getCurrentMapId?.() || '';
    return !rtMap || rtMap === map.id;
  }

  function collectActiveMapPlayerPositions(mapId, nowMs = Date.now()) {
    const positions = [];
    if (state.player && state.player.mapId === mapId && Number.isFinite(Number(state.player.x)) && Number.isFinite(Number(state.player.y))) {
      positions.push({ x: Number(state.player.x), y: Number(state.player.y) });
    }
    const onlinePeers = getPresence()?.getOnlineList?.(nowMs) || [];
    for (let i = 0; i < onlinePeers.length; i += 1) {
      const p = onlinePeers[i];
      if (!p) continue;
      const cid = String(p.characterId ?? p.character_id ?? p.id ?? '');
      if (!cid || cid === state.activeCharacterId) continue;
      if (p.map && p.map !== mapId) continue;
      const px = Number(p.x);
      const py = Number(p.y);
      if (Number.isFinite(px) && Number.isFinite(py)) {
        positions.push({ x: px, y: py });
      }
    }
    return positions;
  }

  function isLiveRealtimeQuotaGateActive() {
    const rt = getRealtime();
    return Boolean(
      rt &&
        typeof rt.getHandoffState === 'function' &&
        rt.getHandoffState() === 'ACTIVE'
    );
  }

  function isRealtimeQuotaDormant() {
    return Boolean(
      state.powerSaveActive ||
        PowerSaveManager.isPowerSaveActive() ||
        (typeof document !== 'undefined' && document.visibilityState === 'hidden')
    );
  }

  function hasOtherPeersOnMap(targetMapId = state.player?.mapId) {
    const cleanMap = normalizeMapChannelId(targetMapId || DEFAULT_MAP_ID);
    const selfId = String(state.activeCharacterId || state.player?.id || '').trim();
    const pr = getPresence();
    const onlineList = pr?.getOnlineList?.() || [];
    for (let i = 0; i < onlineList.length; i += 1) {
      const p = onlineList[i];
      if (!p) continue;
      const cid = String(p.character_id ?? p.characterId ?? p.id ?? '').trim();
      if (!cid || cid === selfId) continue;
      const pMap = p.map ? normalizeMapChannelId(p.map) : cleanMap;
      if (pMap === cleanMap) return true;
    }
    const remotes = getSameMapRemotePeers(cleanMap);
    for (let i = 0; i < remotes.length; i += 1) {
      const r = remotes[i];
      if (!r) continue;
      const rid = String(r.id ?? r.character_id ?? '').trim();
      if (!rid || rid === selfId) continue;
      return true;
    }
    return false;
  }

  function broadcastOpenFieldSnapshotIfDue(
    nowMs = Date.now(),
    { force = false, targetMap = null } = {}
  ) {
    const map = targetMap || GameData.MAPS[state.player?.mapId];
    if (!isRealtimeSharedMapActive(map)) return false;
    const coord = state.openFieldCoordinator;
    if (!coord.getStatus().isHost) return false;
    // 솔로(같은 맵 타 유저 0명) 시 빈 Realtime 채널 송신 전면 차단 (쿼터 100% 절감)
    if (!force && isLiveRealtimeQuotaGateActive() && !hasOtherPeersOnMap(map.id)) return false;
    // 다인 공유 시에도 쿼터 절감 최소 주기 적용 (활성 750ms / 절전·백그라운드 2000ms)
    if (!force && isLiveRealtimeQuotaGateActive()) {
      const minQuotaSnapshotMs = isRealtimeQuotaDormant() ? 2000 : 750;
      const lastTx = Number(state.lastOpenFieldSnapshotTxAt || 0);
      if (lastTx > 0 && nowMs - lastTx < minQuotaSnapshotMs) {
        return false;
      }
    }

    const activePlayerPositions = collectActiveMapPlayerPositions(map.id, nowMs);
    const playerCount = Math.max(
      1,
      activePlayerPositions.length,
      getPresence()?.getOnlineCount?.() || 1
    );

    const encoded = coord.buildBroadcastIfDue(
      {
        monsters: state.monsters || [],
        respawnQueue: state.respawnQueue || [],
        spawnZones: map.spawnZones || [],
        bossKillGauge: state.forestBossKillGauge || 0
      },
      nowMs,
      {
        force,
        cadenceMode: state.openFieldCadenceMode || 'normal',
        playerCount,
        activePlayerPositions,
        aoiRadiusTiles: AOI_RADIUS_TILES
      }
    );
    if (!encoded) return false;
    const sent = Boolean(getRealtime()?.sendCombat?.(encoded.packet));
    if (sent) {
      state.lastOpenFieldSnapshotTxAt = nowMs;
    }
    return sent;
  }

  function beforeOpenFieldMapLeave(prevMapId) {
    if (prevMapId === 'sanctuary_citadel') {
      Promise.resolve(actions.flushSanctuaryScoreBatchNow?.('MAP_LEAVE')).catch(() => {});
    }
    const prevMap = GameData.MAPS[prevMapId];
    if (!prevMap || !isRealtimeSharedMapActive(prevMap)) return;
    actions.flushPendingMobHits?.(Date.now(), { force: true });
    if (
      state.openFieldCoordinator.getStatus().isHost &&
      (!isLiveRealtimeQuotaGateActive() || hasOtherPeersOnMap(prevMap.id))
    ) {
      broadcastOpenFieldSnapshotIfDue(Date.now(), { force: true, targetMap: prevMap });
    }
  }

  function onOpenFieldMapEntered(map, enteredAtMs = Date.now()) {
    const activity = readSelfActivityFlags();
    state.openFieldCoordinator.setSelfActivity(activity, enteredAtMs);
    state.openFieldCoordinator.resetMapState(
      map,
      state.activeCharacterId || state.player?.id || '',
      enteredAtMs
    );
    state.openFieldCadenceMode = 'normal';
    state.openFieldInterpDurationSec = resolveOpenFieldThrottleProfile(1).interpDurationSec;
    state.lastMonsterSyncReplyByPeer.clear();
    actions.resetMobHitBatcher?.();
  }

  function evaluateOpenFieldElectionNow(map = GameData.MAPS[state.player?.mapId], nowMs = Date.now()) {
    if (!map) {
      return { shouldSimulateLocally: false, mode: 'safe', role: 'safe', isHost: false };
    }
    const modeChange = state.openFieldCoordinator.syncMapMode(map, nowMs);
    if (modeChange.mode === 'safe') {
      return { shouldSimulateLocally: false, mode: 'safe', role: 'safe', isHost: false };
    }
    if (modeChange.mode === 'local') {
      // 운영 중 특정 맵이 'shared' -> 'local'로 전환된 경우 즉시 공유 상태를 분리하고 개인 스폰으로 폴백
      if (modeChange.changed && modeChange.prevMode === 'shared' && !map.isSafeZone) {
        state.monsters = [];
        state.respawnQueue = [];
        state.activeTelegraphs = [];
        if (state.actorState) state.actorState.targetMonster = null;
        if ((map.spawnZones?.length || 0) > 0) {
          actions.initForestMonsters?.(map);
        }
      } else if (
        !map.isSafeZone &&
        (state.monsters?.length || 0) === 0 &&
        (state.respawnQueue?.length || 0) === 0 &&
        (map.spawnZones?.length || 0) > 0
      ) {
        actions.initForestMonsters?.(map);
      }
      return { shouldSimulateLocally: true, mode: 'local', role: 'local', isHost: false };
    }

    if (!isRealtimeSharedMapActive(map)) {
      return { shouldSimulateLocally: true, mode: 'local', role: 'standalone', isHost: true };
    }

    const activity = readSelfActivityFlags();
    state.openFieldCoordinator.setSelfActivity(activity, nowMs);
    const onlinePeers = getPresence()?.getOnlineList?.(nowMs) || [];
    const verdict = state.openFieldCoordinator.evaluate(onlinePeers, nowMs);
    state.openFieldCadenceMode = verdict.cadenceMode || 'normal';
    state.openFieldInterpDurationSec =
      verdict.interpDurationSec ||
      resolveOpenFieldThrottleProfile(verdict.activePlayerCount || 1).interpDurationSec;

    if (verdict.promotedToHost) {
      if (verdict.hasInheritedSnapshot && verdict.inheritedSnapshot) {
        actions.hydrateWorldFromSharedSnapshot?.(map, verdict.inheritedSnapshot, {
          immediateSnap: true
        });
      } else if (
        (state.monsters?.length || 0) === 0 &&
        (state.respawnQueue?.length || 0) === 0 &&
        (map.spawnZones?.length || 0) > 0
      ) {
        actions.initForestMonsters?.(map);
      }
      if (!isLiveRealtimeQuotaGateActive() || hasOtherPeersOnMap(map.id)) {
        broadcastOpenFieldSnapshotIfDue(nowMs, { force: true, targetMap: map });
      }
    }

    return verdict;
  }

  function resolveOpenFieldMonsterRole(map = GameData.MAPS[state.player?.mapId]) {
    if (!map || map.isSafeZone || map.safe) {
      return { shouldSimulateLocally: false, mode: 'safe', role: 'safe', isHost: false };
    }
    if (resolveEffectiveMonsterSyncMode(map) === 'local' || !isRealtimeSharedMapActive(map)) {
      return { shouldSimulateLocally: true, mode: 'local', role: 'local', isHost: false };
    }
    const status = state.openFieldCoordinator.getStatus();
    if (!status.currentHostId) {
      return evaluateOpenFieldElectionNow(map, state.lastWallTickAt || Date.now());
    }
    return {
      shouldSimulateLocally: status.isHost,
      mode: 'shared',
      role: status.role,
      isHost: status.isHost
    };
  }

  function stepOpenFieldBeforeMonsterTick(map, _dt, nowMs = state.lastWallTickAt || Date.now()) {
    return evaluateOpenFieldElectionNow(map, nowMs);
  }

  function handleSelfActivityTransition(reason = 'activity_change') {
    const now = Date.now();
    const map = GameData.MAPS[state.player?.mapId];
    const activity = readSelfActivityFlags();
    const res = state.openFieldCoordinator.setSelfActivity(activity, now);
    if (!res.changed || !state.player || !state.activeCharacterId) return;

    if (isUltraLowQuotaMode() && ULTRA_LOW_QUOTA_POLICY.suppressActivityPresenceSync) {
      return;
    }

    if (res.wasHost && map && isRealtimeSharedMapActive(map)) {
      broadcastOpenFieldSnapshotIfDue(now, { force: true, targetMap: map });
    }

    const rt = getRealtime();
    if (map && isRealtimeSharedMapActive(map)) {
      rt?.sendCombat?.(state.openFieldCoordinator.buildHostStatePacket(now, reason));
    }
    getPresence()?.updateState?.(buildPresenceTrackMeta());
    if (map) {
      evaluateOpenFieldElectionNow(map, now);
    }
  }

  function getOpenFieldHostState() {
    const map = GameData.MAPS[state.player?.mapId];
    const status = state.openFieldCoordinator.getStatus();
    return {
      ...status,
      mapSyncMode: map ? resolveEffectiveMonsterSyncMode(map) : status.mode,
      cadenceMode: state.openFieldCadenceMode || 'normal'
    };
  }

  function computeClampedDt(now, prevTime = state.lastTime) {
    return Math.max(0, Math.min(MAX_FRAME_DT, (now - prevTime) / 1000));
  }

  function updateTimersAndBuffs(dt) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (!player || !derivedStats || !actorState) return;

    if (actorState.attackCooldown > 0) actorState.attackCooldown -= dt;
    stepMotionTimers(actorState, dt);
    if (actorState.primarySkillCd > 0) actorState.primarySkillCd = Math.max(0, actorState.primarySkillCd - dt);
    if (actorState.secondarySkillCd > 0) actorState.secondarySkillCd = Math.max(0, actorState.secondarySkillCd - dt);
    if (actorState.skillCooldowns && typeof actorState.skillCooldowns === 'object') {
      const cls = GameData.CLASSES[player.classId];
      for (const skId of Object.keys(actorState.skillCooldowns)) {
        if (skId === cls?.primarySkill?.id) {
          actorState.skillCooldowns[skId] = Math.max(0, actorState.primarySkillCd || 0);
        } else if (skId === cls?.secondarySkill?.id) {
          actorState.skillCooldowns[skId] = Math.max(0, actorState.secondarySkillCd || 0);
        } else if (actorState.skillCooldowns[skId] > 0) {
          actorState.skillCooldowns[skId] = Math.max(0, actorState.skillCooldowns[skId] - dt);
        }
      }
    }
    if (actorState.potionCd > 0) actorState.potionCd -= dt;
    if ((actorState.leapScrollCd || 0) > 0) {
      actorState.leapScrollCd = Math.max(0, actorState.leapScrollCd - dt);
    }
    if (actorState.portalCd > 0) actorState.portalCd -= dt;
    if ((actorState.sanctuaryShackleTimer || 0) > 0) {
      actorState.sanctuaryShackleTimer = Math.max(0, actorState.sanctuaryShackleTimer - dt);
      if (actorState.sanctuaryShackleTimer === 0) {
        actions.log?.('[성소 속박] 속삭임 섬 포탈 재진입 제한이 해제되었습니다.', 'info');
      }
    }
    if (actorState.hitFlashTimer > 0) actorState.hitFlashTimer -= dt;
    if ((actorState.companionAssistCd || 0) > 0) {
      actorState.companionAssistCd = Math.max(0, actorState.companionAssistCd - dt);
    }
    if ((actorState.companionAttackAnimTimer || 0) > 0) {
      actorState.companionAttackAnimTimer = Math.max(0, actorState.companionAttackAnimTimer - dt);
    }

    let buffExpired = false;
    if (player.buffs.hasteRemainSec > 0) {
      player.buffs.hasteRemainSec = Math.max(0, player.buffs.hasteRemainSec - dt);
      if (player.buffs.hasteRemainSec === 0) {
        actions.log?.('속도 향상 물약의 가속 효과가 종료되었습니다.', 'info');
        buffExpired = true;
      }
    }
    if ((player.buffs.holyWaterRemainSec || 0) > 0) {
      player.buffs.holyWaterRemainSec = 0;
    }
    if ((player.buffs.counterStanceRemainSec || 0) > 0) {
      player.buffs.counterStanceRemainSec = Math.max(0, player.buffs.counterStanceRemainSec - dt);
      if (player.buffs.counterStanceRemainSec === 0) {
        actions.log?.('[반격 태세] 지속시간이 종료되었습니다.', 'info');
      }
    }
    if ((player.buffs.shadowEvasionRemainSec || 0) > 0) {
      player.buffs.shadowEvasionRemainSec = Math.max(0, player.buffs.shadowEvasionRemainSec - dt);
      if (player.buffs.shadowEvasionRemainSec === 0) {
        actions.log?.('[그림자 회피] 장막 효과가 종료되었습니다.', 'info');
      }
    }
    if ((player.buffs.galeBowRemainSec || 0) > 0) {
      player.buffs.galeBowRemainSec = Math.max(0, player.buffs.galeBowRemainSec - dt);
      if (player.buffs.galeBowRemainSec === 0) {
        actions.log?.('[질풍의 활] 바람의 가호 효과가 종료되었습니다.', 'info');
        buffExpired = true;
      }
    }
    if ((player.buffs.manaShieldRemainSec || 0) > 0) {
      player.buffs.manaShieldRemainSec = Math.max(0, player.buffs.manaShieldRemainSec - dt);
      if (player.buffs.manaShieldRemainSec === 0) {
        actions.log?.('[마력 보호막] 비전 보호막이 소멸했습니다.', 'info');
      }
    }
    if ((player.buffs.ironwallRoarRemainSec || 0) > 0) {
      player.buffs.ironwallRoarRemainSec = Math.max(0, player.buffs.ironwallRoarRemainSec - dt);
      if (player.buffs.ironwallRoarRemainSec === 0) {
        actions.log?.('[철벽의 포효] 수호 포효 효과가 종료되었습니다.', 'info');
      }
    }
    if ((player.buffs.abyssFangRemainSec || 0) > 0) {
      player.buffs.abyssFangRemainSec = Math.max(0, player.buffs.abyssFangRemainSec - dt);
      if (player.buffs.abyssFangRemainSec === 0) {
        actions.log?.('[심연 송곳니] 암살 각성 효과가 종료되었습니다.', 'info');
        buffExpired = true;
      }
    }

    if (player.polymorph.activeId && player.polymorph.remainSec > 0) {
      player.polymorph.remainSec = Math.max(0, player.polymorph.remainSec - dt);
      if (player.polymorph.remainSec === 0) {
        player.polymorph.activeId = null;
        actions.log?.('변신 시간이 종료되어 본래의 모습으로 돌아왔습니다.', 'info');
        buffExpired = true;
      }
    }

    const prevCompanionRem = getPlayerSummonRemainingSec(player);
    if (prevCompanionRem > 0) {
      const compTick = tickCompanionSummonTimer({
        remainSec: prevCompanionRem,
        dt,
        activeCompanionId: player.activeCompanionId,
        unlockedCompanions: player.unlockedCompanions,
        companionsById: GameData.COMPANIONS_BY_ID
      });
      player.companionSummonRemainingSec = compTick.remainSec;
      if (player.buffs) player.buffs.companionRemainSec = compTick.remainSec;
      if (compTick.expired) {
        const expComp = GameData.COMPANIONS_BY_ID?.[player.activeCompanionId];
        actions.log?.(
          `🐾 [동행 소환 종료] [${expComp?.name || '동행체'}]의 영혼 결속 시간이 만료되었습니다.`,
          'info'
        );
        buffExpired = true;
        if (
          state.activeCharacterId &&
          (!isLiveRealtimeQuotaGateActive() || hasOtherPeersOnMap(player.mapId))
        ) {
          getPresence()?.updateState?.(buildPresenceTrackMeta());
        }
      }
    }

    let tempoPresenceChanged = false;
    if ((player.buffs.hasteStage1RemainSec || 0) > 0) {
      player.buffs.hasteStage1RemainSec = Math.max(0, player.buffs.hasteStage1RemainSec - dt);
      if (player.buffs.hasteStage1RemainSec === 0) {
        actions.log?.('[신속의 비약] 1단 가속 효과가 종료되었습니다.', 'info');
        buffExpired = true;
        tempoPresenceChanged = true;
      }
    }
    if ((player.buffs.hasteStage2RemainSec || 0) > 0) {
      player.buffs.hasteStage2RemainSec = Math.max(0, player.buffs.hasteStage2RemainSec - dt);
      if (player.buffs.hasteStage2RemainSec === 0) {
        const prevS2Spec = getHasteItemSpec(player.buffs.hasteStage2ItemId);
        player.buffs.hasteStage2ItemId = null;
        actions.log?.(`[${prevS2Spec?.name || '2단 가속'}] 가속 효과가 종료되었습니다.`, 'info');
        buffExpired = true;
        tempoPresenceChanged = true;
      }
    }
    if ((player.buffs.tacticalFormRemainSec || 0) > 0) {
      player.buffs.tacticalFormRemainSec = Math.max(0, player.buffs.tacticalFormRemainSec - dt);
      if (player.buffs.tacticalFormRemainSec === 0) {
        const prevForm = getTacticalFormById(player.buffs.tacticalFormId);
        player.buffs.tacticalFormId = null;
        actions.log?.(
          `[${prevForm?.name || '전술 형상'}] 각인 지속시간이 종료되어 본래 외형으로 복귀했습니다.`,
          'info'
        );
        buffExpired = true;
        tempoPresenceChanged = true;
      }
    }
    if (tempoPresenceChanged) {
      player.activeTempoBuffs = buildActiveTempoBuffsPayload(player);
      state.saveGate?.markDirty?.('TEMPO_EXPIRED');
      if (
        state.activeCharacterId &&
        (!isLiveRealtimeQuotaGateActive() || hasOtherPeersOnMap(player.mapId))
      ) {
        getPresence()?.updateState?.(buildPresenceTrackMeta());
      }
    }

    if (buffExpired) actions.recalcStats?.();

    const map = GameData.MAPS[player.mapId];
    const inActualCombat = Boolean(actions.isPlayerInActualCombat?.());
    const hpRegen = map.isSafeZone
      ? state.derivedStats.maxHp * 0.10
      : state.derivedStats.maxHp * (inActualCombat ? 0.002 : 0.008);
    const companionMpRegen = Number(state.derivedStats.companionAura?.mpRegenBonus || 0);
    const tempoMpRegen = Number(state.derivedStats.mpRegenBonus || 0);
    const mpRegen =
      calcMpRegenPerSec({
        classId: player.classId,
        maxMp: state.derivedStats.maxMp,
        inSafeZone: Boolean(map.isSafeZone),
        inCombat: Boolean(inActualCombat || state.actorState?.autoHunt)
      }) +
      companionMpRegen +
      tempoMpRegen;

    player.hp = Math.min(state.derivedStats.maxHp, player.hp + hpRegen * dt);
    player.mp = Math.min(state.derivedStats.maxMp, player.mp + mpRegen * dt);

    state.autoSaveTimer += dt;
    const effectiveAutoSaveSec = resolveEffectiveAutosaveIntervalSec({
      baseIntervalSec: state.autoSaveIntervalSec || 30,
      ultraLow: isUltraLowQuotaMode(),
      pollMode: getCurrentPollMode()
    });
    if (state.autoSaveTimer >= effectiveAutoSaveSec) {
      state.autoSaveTimer = 0;
      saveCurrentCharacter(true);
    }

    actions.updateRespawnQueue?.(map, dt);
  }

  function syncAdaptiveDensity() {
    const mapId = state.player?.mapId || '';
    const mapOnlineCount = Math.max(1, getPresence()?.getOnlineCount?.() || 1);
    const aoiCount = state.player
      ? (RemotePlayers.getAoiVisibleCount?.(mapId, state.player, AOI_RADIUS_TILES) || 0) + 1
      : 1;
    const densityCount = Math.max(1, mapOnlineCount, aoiCount);
    getRealtime()?.setDensity?.(densityCount);
    RemotePlayers.setDensity?.(densityCount);
    return densityCount;
  }

  function getSameMapRemotePeers(mapId = state.player?.mapId) {
    if (!mapId || typeof RemotePlayers.getPeersOnMap !== 'function') return [];
    return RemotePlayers.getPeersOnMap(mapId);
  }

  function applyLocalHealToRemotePeers(targetIds = [], healAmount = 0) {
    if (typeof RemotePlayers.applyHealToPeers !== 'function') return 0;
    return RemotePlayers.applyHealToPeers(targetIds, healAmount);
  }

  function applyIncomingMassHealPacket(pkt) {
    if (!state.player || !(state.player.hp > 0) || !state.derivedStats || !pkt || pkt.type !== 'mass_heal') {
      return { applied: false, reason: 'INVALID_STATE' };
    }
    const selfId = String(state.activeCharacterId || state.player.id || '').trim();
    const casterId = String(pkt.casterId || pkt.fromId || '').trim();
    if (selfId && casterId && selfId === casterId) {
      return { applied: false, reason: 'SELF_CASTER' };
    }
    const normMapFn = actions.normalizeMapId || ((m) => m || 'whisper_isle');
    const pktMap = normMapFn(pkt.map ?? pkt.mapId);
    const myMap = normMapFn(state.player.mapId);
    if (pktMap !== myMap) {
      return { applied: false, reason: 'MAP_MISMATCH' };
    }
    const radius = Math.max(0.5, Math.min(AOI_RADIUS_TILES, Number(pkt.radius || 7)));
    const dist = Math.hypot(
      Number(state.player.x) - Number(pkt.x),
      Number(state.player.y) - Number(pkt.y)
    );
    if (!Number.isFinite(dist) || dist > radius) {
      return { applied: false, reason: 'OUT_OF_RADIUS', distanceTiles: dist };
    }
    const healAmount = Math.max(1, Math.round(Number(pkt.healAmount || 0)));
    const prevHp = state.player.hp;
    state.player.hp = Math.min(state.derivedStats.maxHp, state.player.hp + healAmount);
    const actualHealed = Math.max(0, Math.round(state.player.hp - prevHp));
    actions.addFloatingText?.(state.player.x, state.player.y, `+${healAmount}`, 'heal');
    actions.spawnBurstParticles?.(state.player.x, state.player.y, '#4ade80', 12);
    actions.emitSignatureVfx?.({
      classId: 'wizard',
      skillId: 'mass_heal',
      fromWx: Number.isFinite(Number(pkt.x)) ? Number(pkt.x) : state.player.x,
      fromWy: Number.isFinite(Number(pkt.y)) ? Number(pkt.y) : state.player.y,
      wx: state.player.x,
      wy: state.player.y,
      lightweight: true
    });
    const who = String(pkt.casterName || '동료 마도사');
    actions.log?.(`✨ [${who}의 광역 치유] 생명력을 ${healAmount} 회복했습니다.`, 'exp');
    state.callbacks?.onHudUpdate?.();
    return {
      applied: true,
      healAmount,
      actualHealed,
      distanceTiles: Number(dist.toFixed(4))
    };
  }

  function applyIncomingSingleHealPacket(pkt) {
    if (!state.player || !(state.player.hp > 0) || !state.derivedStats || !pkt || pkt.type !== 'single_heal') {
      return { applied: false, reason: 'INVALID_STATE' };
    }
    const selfId = String(state.activeCharacterId || state.player.id || '').trim();
    const targetId = String(pkt.targetId || '').trim();
    const casterId = String(pkt.casterId || pkt.fromId || '').trim();
    if (!selfId || targetId !== selfId || (casterId && casterId === selfId)) {
      return { applied: false, reason: 'NOT_TARGET' };
    }
    const normMapFn = actions.normalizeMapId || ((m) => m || 'whisper_isle');
    if (normMapFn(pkt.map ?? pkt.mapId) !== normMapFn(state.player.mapId)) {
      return { applied: false, reason: 'MAP_MISMATCH' };
    }
    const healAmount = Math.max(1, Math.round(Number(pkt.healAmount || 0)));
    const prevHp = state.player.hp;
    state.player.hp = Math.min(state.derivedStats.maxHp, state.player.hp + healAmount);
    const actualHealed = Math.max(0, Math.round(state.player.hp - prevHp));
    actions.addFloatingText?.(state.player.x, state.player.y, `+${healAmount}`, 'heal');
    actions.spawnBurstParticles?.(state.player.x, state.player.y, '#86efac', 12);
    actions.emitSignatureVfx?.({
      classId: 'wizard',
      skillId: 'single_heal',
      fromWx: Number.isFinite(Number(pkt.x)) ? Number(pkt.x) : state.player.x,
      fromWy: Number.isFinite(Number(pkt.y)) ? Number(pkt.y) : state.player.y,
      wx: state.player.x,
      wy: state.player.y,
      lightweight: true
    });
    const who = String(pkt.casterName || '동료 마도사');
    actions.log?.(`💚 [${who}의 생명 치유] 생명력을 ${healAmount} 회복했습니다.`, 'exp');
    state.callbacks?.onHudUpdate?.();
    return { applied: true, healAmount, actualHealed };
  }

  const PRIORITY_COOLDOWN_MS_BY_REASON = Object.freeze({
    hit: 3000,
    pickup: 2500,
    item_pickup: 2500,
    attack: 1800,
    skill: 1500,
    cast: 1500
  });
  const lastPriorityTxByReason = new Map();

  function flushPriorityNetState(reason = 'priority', extra = null, nowMs = Date.now()) {
    if (!state.player || !state.activeCharacterId) return false;
    const normReason = String(reason || 'priority').trim().toLowerCase();
    const ultraLow = isUltraLowQuotaMode();
    const cooldownMs = ultraLow
      ? getUltraLowPriorityCooldownMs(normReason)
      : PRIORITY_COOLDOWN_MS_BY_REASON[normReason] || 0;
    const quotaGateActive = isLiveRealtimeQuotaGateActive();
    if (quotaGateActive) {
      // 솔로 무전송 게이트: 동일 맵에 타 유저가 0명이면 도약(leap)을 포함한 모든 move 브로드캐스트 0건 유지
      if (!hasOtherPeersOnMap(state.player.mapId)) {
        return false;
      }
      // 초저전송 모드: 사냥 중 고빈도 전투·드롭 우선송신 전면 억제, 도약은 15초 쿨다운
      if (ultraLow && isUltraLowPrioritySuppressed(normReason)) {
        return false;
      }
      // 솔로 맵 외 고빈도 전투/드롭 우선송신은 절전·백그라운드 상태에서 생략 및 사유별 쿨다운 적용
      if (cooldownMs > 0) {
        if (isRealtimeQuotaDormant()) {
          return false;
        }
        const prevAt = lastPriorityTxByReason.get(normReason);
        if (prevAt !== undefined && nowMs - prevAt < cooldownMs) {
          return false;
        }
      }
    }

    const baseProfile = actions.buildPresenceProfile?.();
    if (!baseProfile) return false;
    const merged = extra && typeof extra === 'object' ? { ...baseProfile, ...extra } : baseProfile;
    const rt = getRealtime();
    if (!rt) return false;
    const sent =
      typeof rt.flushPriorityEvent === 'function'
        ? Boolean(rt.flushPriorityEvent(reason, merged, nowMs))
        : Boolean(rt.sendMove?.(merged, nowMs, { priority: true, reason }));
    if (sent && cooldownMs > 0) {
      lastPriorityTxByReason.set(normReason, nowMs);
    }
    return sent;
  }

  function stepTick(dtRaw, wallNow = Date.now(), perfNow = wallNow) {
    const dt = Math.max(0, Math.min(MAX_FRAME_DT, Number(dtRaw) || 0));
    state.worldTime += dt;
    state.lastWallTickAt = wallNow;
    syncWorldClock(wallNow);

    state.frameTimestamps.push(perfNow);
    const fpsCutoff = perfNow - 1000;
    while (state.frameTimestamps.length > 0 && state.frameTimestamps[0] < fpsCutoff) {
      state.frameTimestamps.shift();
    }
    state.currentFps = state.frameTimestamps.length;

    try {
      const player = state.player;
      if (player) {
        updateTimersAndBuffs(dt);
        actions.refreshPartySynergy?.({ nowMs: wallNow });
        actions.updateSanctuaryWarTick?.(dt, wallNow);
        actions.updateAutoPotionAndReturn?.();
        actions.updatePlayerControlAndAI?.(dt);
        actions.updateAutoBuffs?.();
        actions.updateMonsters?.(dt);
        actions.tickProofTowerRun?.(dt);
        actions.tickAbyssRiftRaid?.(dt);
        actions.tickWorldBossStrike?.(dt);
        actions.tickSanctuarySiege?.(dt);
        actions.flushPendingMobHits?.(wallNow);
        broadcastOpenFieldSnapshotIfDue(wallNow);
        actions.updateProjectiles?.(dt);
        actions.updateDropsAndParticles?.(dt);

        syncAdaptiveDensity();
        if (!isLiveRealtimeQuotaGateActive() || hasOtherPeersOnMap(player.mapId)) {
          const mapPlayerCount = Math.max(
            1,
            getPresence()?.getOnlineCount?.() || 1,
            getSameMapRemotePeers(player.mapId).length + 1
          );
          const minQuotaMoveMs = !isLiveRealtimeQuotaGateActive()
            ? 0
            : isUltraLowQuotaMode()
              ? calcUltraLowMoveIntervalMs({
                  mapPlayerCount,
                  autoHunt: Boolean(state.actorState?.autoHunt),
                  dormant: isRealtimeQuotaDormant()
                })
              : isRealtimeQuotaDormant()
                ? 2500
                : state.actorState?.autoHunt
                  ? 750
                  : 450;
          const lastMoveTx = Number(state.lastLoopMoveTxAt || 0);
          if (
            Number.isFinite(minQuotaMoveMs) &&
            (minQuotaMoveMs === 0 || lastMoveTx === 0 || wallNow - lastMoveTx >= minQuotaMoveMs)
          ) {
            if (getRealtime()?.sendMove(actions.buildPresenceProfile?.(), wallNow)) {
              state.lastLoopMoveTxAt = wallNow;
            }
          }
        }
        if (
          player.mapId !== state.lastSnapshotMap ||
          Math.abs(player.x - state.lastSnapshotX) > 0.02 ||
          Math.abs(player.y - state.lastSnapshotY) > 0.02
        ) {
          SessionManager.recordPositionSnapshot(player, state.session.secretCode);
          state.lastSnapshotX = player.x;
          state.lastSnapshotY = player.y;
          state.lastSnapshotMap = player.mapId;
        }
        const skipCanvasRender = Boolean(
          state.powerSaveActive || PowerSaveManager.isPowerSaveActive()
        );
        const activeCullRadius = Math.max(
          AOI_RADIUS_TILES,
          Number(state.camera?.cullRadiusTiles) || AOI_RADIUS_TILES
        );
        RemotePlayers.update(dt, wallNow, {
          origin: player,
          radius: activeCullRadius,
          powerSave: skipCanvasRender,
          onRemoteActionFx: skipCanvasRender
            ? null
            : (ev) => {
                if (!ev || !isWithinAoiRadius(player, ev, AOI_RADIUS_TILES)) return;
                const searchRange =
                  ev.classId === 'elf' || ev.classId === 'wizard' ? 7.5 : 2.8;
                let nearestMob = null;
                let bestDist = searchRange;
                const monsters = state.monsters || [];
                for (let mIdx = 0; mIdx < monsters.length; mIdx += 1) {
                  const m = monsters[mIdx];
                  if (!m || !(m.hp > 0)) continue;
                  const d = Math.hypot(m.x - ev.x, m.y - ev.y);
                  if (d <= bestDist) {
                    bestDist = d;
                    nearestMob = m;
                  }
                }
                const faceSign = Number(ev.dir) < 0 ? -1 : 1;
                const tx = nearestMob ? nearestMob.x : ev.x + faceSign * 0.9;
                const ty = nearestMob ? nearestMob.y : ev.y - faceSign * 0.9;
                const remoteCastSkillId =
                  ev.actionKey === 'cast'
                    ? ev.classId === 'wizard'
                      ? 'mana_bolt'
                      : ev.classId === 'knight'
                        ? 'counter_stance'
                        : ev.classId === 'elf'
                          ? 'gale_bow'
                          : ev.classId === 'dark'
                            ? 'shadow_evasion'
                            : ''
                    : '';
                actions.emitSignatureVfx?.({
                  classId: ev.classId || 'knight',
                  skillId: remoteCastSkillId,
                  fromWx: ev.x,
                  fromWy: ev.y,
                  wx: tx,
                  wy: ty,
                  facing: faceSign,
                  lightweight: true
                });
              }
        });
        actions.updateCamera?.(dt);
        if (!skipCanvasRender) {
          actions.renderWorld?.();
          actions.renderMinimap?.();
        }
        state.callbacks?.onHudUpdate?.();
      }
    } catch (err) {
      console.error('Frame error:', err);
    }
  }

  function gameLoop(now) {
    if (!state.running) return;
    const dt = computeClampedDt(now, state.lastTime);
    state.lastTime = now;

    if (!state.paused) {
      stepTick(dt, Date.now(), now);
    }

    if (typeof requestAnimationFrame === 'function') {
      state.rafId = requestAnimationFrame(gameLoop);
    }
  }

  function startLoop() {
    if (state.running) {
      state.paused = false;
      return;
    }
    state.running = true;
    state.paused = false;
    state.lastTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
    state.lastWallTickAt = Date.now();
    if (typeof requestAnimationFrame === 'function') {
      state.rafId = requestAnimationFrame(gameLoop);
    }
    if (!state.bgLoopTimer) {
      state.bgLoopTimer = setInterval(() => {
        if (!state.running || state.paused) return;
        const isHidden =
          typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (!isHidden) return;
        const nowWall = Date.now();
        if (nowWall - state.lastWallTickAt >= HOST_RELAXED_BROADCAST_INTERVAL_MS - 50) {
          stepTick(MAX_FRAME_DT, nowWall, nowWall);
        }
      }, HOST_RELAXED_BROADCAST_INTERVAL_MS);
      if (state.bgLoopTimer && typeof state.bgLoopTimer.unref === 'function') {
        state.bgLoopTimer.unref();
      }
    }
  }

  function stopLoop() {
    state.running = false;
    state.paused = false;
    if (state.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(state.rafId);
    }
    state.rafId = null;
    if (state.bgLoopTimer) {
      clearInterval(state.bgLoopTimer);
      state.bgLoopTimer = null;
    }
  }

  function pauseLoop() {
    if (!state.running) return;
    state.paused = true;
  }

  function resumeLoop() {
    if (!state.running) return;
    state.paused = false;
    state.lastTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function isRunning() {
    return Boolean(state.running);
  }

  function isPaused() {
    return Boolean(state.paused);
  }

  function prepareLocalMapScope(mapId, { sameMap = false } = {}) {
    if (!mapId) return;
    if (sameMap && typeof RemotePlayers.setActiveMap === 'function') {
      RemotePlayers.setActiveMap(mapId, { clearOnChange: true, forceClear: false });
    } else if (typeof RemotePlayers.handoffToMap === 'function') {
      RemotePlayers.handoffToMap(mapId);
    }
  }

  function handoffMultiplayerMap(nextMapId, nextProfile = null, prevMapId = '', options = null) {
    const normMapFn = actions.normalizeMapId || ((m) => m || 'whisper_isle');
    const targetMapId = normMapFn(nextMapId);
    const switchTopic = options?.topicOverride
      ? normalizeMapChannelId(options.topicOverride)
      : targetMapId;
    const handoffSeq = ++state.mapHandoffSeq;

    // ① 기존 맵 원격 엔티티 및 Presence 캐시 즉시 초기화 + 신규 mapId 필터 고정
    if (typeof RemotePlayers.handoffToMap === 'function') {
      RemotePlayers.handoffToMap(targetMapId);
    } else {
      RemotePlayers.clear();
    }

    const profile = buildPresenceTrackMeta(nextProfile || { map: targetMapId });
    const pr = getPresence();
    pr?.beginMapHandoff?.(targetMapId, profile);
    state.callbacks?.onHudUpdate?.();
    actions.emitSocialStateEvent?.();

    const rt = getRealtime();
    if (!state.activeCharacterId || !rt || typeof rt.switchMap !== 'function') {
      return Promise.resolve({
        ok: false,
        code: 'NO_REALTIME_SWITCH',
        mapId: targetMapId,
        fromMapId: prevMapId || null
      });
    }

    // ② 기존 맵 채널 구독 해제 후 신규 맵 채널 구독 및 초기 Presence·스냅샷 동기화
    return Promise.resolve(rt.switchMap(switchTopic, profile)).then((res) => {
      if (handoffSeq !== state.mapHandoffSeq || !state.player) {
        return res;
      }
      const liveMap = normMapFn(state.player.mapId);
      if (liveMap !== targetMapId) {
        return res;
      }
      if (res?.ok) {
        const freshProfile = buildPresenceTrackMeta(profile);
        pr?.completeMapHandoff?.(targetMapId, freshProfile);
        if (typeof pr?.getOnlineList === 'function') {
          RemotePlayers.syncFromPresence(pr.getOnlineList(), state.activeCharacterId);
        }
        const liveMapObj = GameData.MAPS[targetMapId];
        if (liveMapObj) {
          const verdict = evaluateOpenFieldElectionNow(liveMapObj, Date.now());
          if (verdict.mode === 'shared' && !verdict.isHost) {
            rt.sendCombat?.({
              type: 'monster_sync_req',
              map: targetMapId,
              requesterId: state.activeCharacterId
            });
          }
        }
        state.callbacks?.onHudUpdate?.();
        actions.emitSocialStateEvent?.();
      }
      return res;
    });
  }

  // [P12-3] DB 폴링 스케줄러: 하트비트(25s) / 소셜 통합 스냅샷(45s) / 정원 조회(60s), 클라이언트별 지터 분산
  // 백그라운드 탭·OLED 절전 중에는 비필수 조회만 120~180초로 완화(하트비트는 정원 슬롯 유지를 위해 항상 25초)
  function getPollSeed() {
    return `${state.session?.secretCode || ''}:${state.session?.nickname || ''}`;
  }

  function getCurrentPollMode() {
    return resolvePollMode({
      hidden: typeof document !== 'undefined' && document.hidden === true,
      powerSave: Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive()),
      socialModalOpen: Boolean(state.socialModalOpen)
    });
  }

  function stopPollers() {
    for (const p of state.pollers) {
      try {
        p.stop();
      } catch (_) {}
    }
    state.pollers = [];
  }

  function startPollers() {
    stopPollers();
    const seed = getPollSeed();
    const ultraLow = isUltraLowQuotaMode();
    const make = (kind, task) =>
      createJitteredPoller({
        kind,
        seed,
        getMode: getCurrentPollMode,
        intervalMultiplier: ultraLow ? ULTRA_LOW_QUOTA_POLICY.pollMultiplier[kind] || 1 : 1,
        task
      });
    state.pollers = [
      make('heartbeat', async () => {
        if (state.player && SessionManager.getToken()) await SocialService.sessionHeartbeat();
      }),
      make('social', async () => {
        if (state.player && state.running) await actions.refreshSocialState?.({ silent: true });
      }),
      make('capacity', async () => {
        if (state.player && state.running && SessionManager.getToken()) {
          await StorageService.getRoomCapacityAsync?.(state.session.secretCode);
        }
      })
    ];
  }

  function bindPageExitFlush() {
    if (state.pageExitBound || typeof window === 'undefined' || !window.addEventListener) return;
    state.pageExitBound = true;
    const flush = () => {
      actions.flushPartyExpBatchNow?.('PAGE_EXIT');
      actions.flushSanctuaryScoreBatchNow?.('PAGE_EXIT');
      if (state.player && state.session?.nickname) {
        saveCurrentCharacter(true).catch?.(() => {});
      }
    };
    window.addEventListener('pagehide', () => flush());
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) flush();
      });
    }
  }

  async function disconnectMultiplayer() {
    state.mpConnectSeq += 1;
    state.mapHandoffSeq += 1;
    stopPollers();
    try {
      await actions.flushPartyExpBatchNow?.('DISCONNECT');
      await actions.flushSanctuaryScoreBatchNow?.('DISCONNECT');
    } catch (_) {}
    if (state.presenceHeartbeatTimer) {
      clearInterval(state.presenceHeartbeatTimer);
      state.presenceHeartbeatTimer = null;
    }
    if (state.socialPollTimer) {
      clearInterval(state.socialPollTimer);
      state.socialPollTimer = null;
    }
    for (const off of state.netUnsubs) {
      try {
        off();
      } catch (_) {}
    }
    state.netUnsubs = [];
    state.activeCharacterId = '';
    actions.cancelPendingCombatActions?.({ resetMotion: true });
    actions.resetMobHitBatcher?.();
    PowerSaveManager.setAutoHuntActive(false);
    if (PowerSaveManager.isPowerSaveActive()) {
      PowerSaveManager.exitPowerSave();
    }
    if (state.net?.ready) await state.net.ready;
    getPresence()?.detach();
    RemotePlayers.clear();
    await getRealtime()?.disconnectRoom();
  }

  async function connectMultiplayer() {
    const seq = ++state.mpConnectSeq;
    state.mapHandoffSeq += 1;
    if (state.presenceHeartbeatTimer) {
      clearInterval(state.presenceHeartbeatTimer);
      state.presenceHeartbeatTimer = null;
    }
    for (const off of state.netUnsubs) {
      try {
        off();
      } catch (_) {}
    }
    state.netUnsubs = [];
    if (state.net?.ready) await state.net.ready;
    if (seq !== state.mpConnectSeq) return;
    const rt = getRealtime();
    const pr = getPresence();
    pr?.detach();
    RemotePlayers.clear();

    const player = state.player;
    if (!player || !rt || !pr) return;

    const characterId = String(
      player.id ||
        SessionManager.getSession()?.characterId ||
        StorageService.getSession()?.characterId ||
        `${state.session.secretCode}:${state.session.nickname}`
    );
    state.activeCharacterId = characterId;
    if (typeof RemotePlayers.handoffToMap === 'function') {
      RemotePlayers.handoffToMap(player.mapId);
    }

    SessionManager.bindUnloadFlush(() =>
      state.player
        ? {
            player: state.player,
            roomCode: state.session?.secretCode,
            session: state.session,
            canFlushInventory: !(
              state.socialMutationLockCount > 0 ||
              (state.socialState?.trade &&
                ['requested', 'active'].includes(state.socialState.trade.status))
            )
          }
        : null
    );
    SessionManager.recordPositionSnapshot(player, state.session.secretCode);
    state.lastSnapshotX = player.x;
    state.lastSnapshotY = player.y;
    state.lastSnapshotMap = player.mapId;

    const unsubs = [
      rt.on('move', (pkt) => {
        if (!state.player || !pkt) return;
        const pktMap = actions.normalizeMapId ? actions.normalizeMapId(pkt.map ?? pkt.mapId) : pkt.map;
        if (pktMap && pktMap !== state.player.mapId) return;
        RemotePlayers.onMovePacket(pkt, characterId);
      }),
      rt.on('fx', (pkt) => {
        if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return;
        if (
          state.player &&
          pkt &&
          String(pkt.id || '') !== characterId &&
          actions.normalizeMapId?.(pkt.map) === state.player.mapId &&
          Number.isFinite(Number(pkt.x)) &&
          Number.isFinite(Number(pkt.y)) &&
          isWithinAoiRadius(
            state.player,
            { x: Number(pkt.x), y: Number(pkt.y) },
            AOI_RADIUS_TILES
          )
        ) {
          actions.spawnBurstParticles?.(Number(pkt.x), Number(pkt.y), pkt.color || '#fde047', 12);
          const fxPeer = RemotePlayers.getPeerMetadata?.(String(pkt.id));
          if (fxPeer) {
            const clsId = fxPeer.classId || 'knight';
            const inferredSkill =
              clsId === 'wizard'
                ? 'meteor_strike'
                : clsId === 'dark'
                  ? 'shadow_strike'
                  : clsId === 'elf'
                    ? 'triple_arrow'
                    : 'shock_stun';
            actions.emitSignatureVfx?.({
              classId: clsId,
              skillId: inferredSkill,
              fromWx: Number.isFinite(Number(fxPeer.x)) ? Number(fxPeer.x) : Number(pkt.x),
              fromWy: Number.isFinite(Number(fxPeer.y)) ? Number(fxPeer.y) : Number(pkt.y),
              wx: Number(pkt.x),
              wy: Number(pkt.y),
              isCrit: clsId === 'dark',
              lightweight: true
            });
          }
        }
      }),
      pr.onChange((list) => {
        RemotePlayers.syncFromPresence(list, characterId);
        syncAdaptiveDensity();
        const curMap = GameData.MAPS[state.player?.mapId];
        if (curMap) {
          evaluateOpenFieldElectionNow(curMap, Date.now());
        }
        state.callbacks?.onHudUpdate?.();
        actions.emitSocialStateEvent?.();
      }),
      rt.on('state', (pkt) => {
        if (!state.player || !pkt || typeof pkt !== 'object' || String(pkt.fromId || pkt.attackerId || '') === characterId) return;
        if (pkt.type === 'player_leave' && pkt.character_id) {
          RemotePlayers.removePeer?.(pkt.character_id);
          state.openFieldCoordinator.onPeerLeft(pkt.character_id);
          const curMap = GameData.MAPS[state.player?.mapId];
          if (curMap) evaluateOpenFieldElectionNow(curMap, Date.now());
          return;
        }
        if (pkt.type === 'monster_snapshot') {
          const curMap = GameData.MAPS[state.player?.mapId];
          if (!curMap || resolveEffectiveMonsterSyncMode(curMap) !== 'shared' || state.player?.isGm) return;
          const snapRes = state.openFieldCoordinator.receiveSnapshot(pkt, Date.now());
          if (snapRes.accepted && snapRes.snapshot) {
            const mapCount = Math.max(1, getPresence()?.getOnlineCount?.() || 1);
            const interpSec =
              state.openFieldCadenceMode === 'relaxed'
                ? 0.95
                : state.openFieldInterpDurationSec ||
                  resolveOpenFieldThrottleProfile(mapCount).interpDurationSec;
            actions.hydrateWorldFromSharedSnapshot?.(curMap, snapRes.snapshot, {
              immediateSnap: Boolean(snapRes.isFull),
              interpDurationSec: interpSec
            });
            if (snapRes.needsKeyframe) {
              rt.sendCombat?.({
                type: 'monster_sync_req',
                map: curMap.id,
                requesterId: characterId
              });
            }
          }
          return;
        }
        if (pkt.type === 'mob_hit') {
          actions.applyRemoteMobHitOnHost?.(pkt, Date.now());
          return;
        }
        if (pkt.type === 'mob_hit_batch') {
          actions.applyRemoteMobHitBatchOnHost?.(pkt, Date.now());
          return;
        }
        if (pkt.type === 'mob_kill') {
          actions.applyIncomingMobKillPacket?.(pkt);
          return;
        }
        if (pkt.type === 'monster_host_state') {
          const now = Date.now();
          if (state.openFieldCoordinator.onPeerHostState(pkt, now)) {
            pr.touchPeer?.(pkt.characterId || pkt.character_id, {
              map: pkt.map,
              visibilityState: pkt.visibilityState,
              powerSave: pkt.powerSave,
              joinedAt: pkt.joinedAt,
              ts: pkt.ts || now
            }, now);
            const curMap = GameData.MAPS[state.player?.mapId];
            if (curMap) evaluateOpenFieldElectionNow(curMap, now);
          }
          return;
        }
        if (pkt.type === 'monster_sync_req') {
          const reqId = String(pkt.requesterId || '').trim();
          if (!reqId || reqId === characterId) return;
          const curMap = GameData.MAPS[state.player?.mapId];
          if (!curMap || !isRealtimeSharedMapActive(curMap)) return;
          if (state.openFieldCoordinator.getStatus().isHost) {
            const now = Date.now();
            const prevReplyAt = state.lastMonsterSyncReplyByPeer.get(reqId) || 0;
            if (now - prevReplyAt >= 250) {
              state.lastMonsterSyncReplyByPeer.set(reqId, now);
              state.openFieldCoordinator.requestFullKeyframe();
              broadcastOpenFieldSnapshotIfDue(now, { force: true, targetMap: curMap });
            }
          }
          return;
        }
        if (pkt.type === 'mass_heal') {
          applyIncomingMassHealPacket(pkt);
          return;
        }
        if (pkt.type === 'single_heal') {
          applyIncomingSingleHealPacket(pkt);
          return;
        }
        if (pkt.type === 'social_sync') {
          if (pkt.domain === 'party_exp') {
            actions.applyIncomingPartyExpSyncPacket?.(pkt);
            return;
          }
          const isTargetedToMe = Boolean(pkt.targetId) && String(pkt.targetId) === characterId;
          if (!pkt.targetId || isTargetedToMe || ['party', 'guild', 'trade'].includes(pkt.domain)) {
            // 타인의 방 전체 파티·결의단 브로드캐스트(targetId 미지정)로 인해 로컬 창고·가방 미저장 변경분이 덮어써지지 않도록
            // 내 캐릭터가 직접 지정된 자산 변동(예: 1:1 거래 최종 체결 상대방)일 때만 캐릭터 DB 리로드를 수행한다.
            const shouldReloadMyChar = Boolean(pkt.reloadChar) && isTargetedToMe;
            (shouldReloadMyChar
              ? actions.reloadAuthoritativeCharacter({
                  preserveLocalPosition: true,
                  flushDirtyBeforeReload: false
                })
              : Promise.resolve()
            )
              .then(() => actions.refreshSocialState({ silent: true }))
              .catch(() => {});
          }
        } else if (pkt.type === 'pvp_sync' && String(pkt.targetId || '') === characterId) {
          const pktMap = pkt.map ? (actions.normalizeMapId ? actions.normalizeMapId(pkt.map) : pkt.map) : state.player.mapId;
          if (pktMap !== state.player.mapId) return;
          const dead = Boolean(pkt.killed);
          const who = String(pkt.attackerName || '상대 모험가');
          const attackerId = String(pkt.attackerId || pkt.fromId || '').trim();
          const dmg = Math.max(1, Math.floor(Number(pkt.damage || 1)));
          actions.reloadAuthoritativeCharacter({
            preserveLocalPosition: !dead,
            flushDirtyBeforeReload: false
          })
            .then(() => {
              if (dead) {
                const shackleSec = Math.max(
                  Number(pkt.sanctuaryShackleSec || 0),
                  getSanctuaryShackleSeconds(state.player?.alignment ?? 500)
                );
                if (shackleSec > 0 && state.actorState) {
                  state.actorState.sanctuaryShackleTimer = Math.max(
                    Number(state.actorState.sanctuaryShackleTimer || 0),
                    shackleSec
                  );
                }
                const bountyTaken = Math.max(0, Math.floor(Number(pkt.bountyCollected || 0)));
                const bountyNote =
                  bountyTaken > 0 ? ` · 혼돈 현상금 -${bountyTaken.toLocaleString()} 뎅 징수` : '';
                const shackleNote = shackleSec > 0 ? ` · 성소 속박 ${shackleSec}초` : '';
                const msg = `💀 [PvP 피격 후송] ${who}의 공격(${dmg} 피해)으로 [속삭임 섬]에 후송되었습니다.${bountyNote}${shackleNote}`;
                actions.log?.(msg, 'warn');
                if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('valtra-player-death', {
                    detail: {
                      level: state.player?.level || 1,
                      newbieProtected: (state.player?.level || 1) <= 10,
                      lostExp: Number(pkt.expLost || 0),
                      remainExp: state.player?.exp || 0,
                      sanctuaryShackleSec: shackleSec,
                      bountyCollected: bountyTaken,
                      message: msg
                    }
                  }));
                }
              } else {
                state.actorState.hitFlashTimer = 0.12;
                actions.addFloatingText?.(state.player.x, state.player.y, `-${dmg}`, 'player_hit');
                actions.log?.(`⚔ [PvP 피격] ${who}에게 ${dmg} 피해!`, 'warn');
                handleAutoPvpDefenseReaction({
                  attackerId,
                  attackerName: who,
                  killed: false
                });
              }
              return actions.refreshSocialState({ silent: true });
            })
            .catch(() => {});
        }
      })
    ];

    if (typeof rt.on === 'function') {
      const offLeave = rt.on('map_leaving', (ev) => {
        if (ev?.toMapId && typeof RemotePlayers.handoffToMap === 'function') {
          RemotePlayers.handoffToMap(ev.toMapId);
        }
      });
      const offJoined = rt.on('map_joined', (ev) => {
        if (!state.player || !ev?.mapId) return;
        const curMap = actions.normalizeMapId ? actions.normalizeMapId(state.player.mapId) : state.player.mapId;
        if (ev.mapId === curMap) {
          RemotePlayers.setActiveMap?.(curMap);
          if (typeof pr.getOnlineList === 'function') {
            RemotePlayers.syncFromPresence(pr.getOnlineList(), characterId);
          }
          state.callbacks?.onHudUpdate?.();
        }
      });
      if (typeof offLeave === 'function') unsubs.push(offLeave);
      if (typeof offJoined === 'function') unsubs.push(offJoined);
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const onVisChange = () => {
        handleSelfActivityTransition('visibilitychange');
      };
      document.addEventListener('visibilitychange', onVisChange);
      unsubs.push(() => document.removeEventListener('visibilitychange', onVisChange));
    }
    if (typeof PowerSaveManager.subscribe === 'function') {
      const offPowerSave = PowerSaveManager.subscribe(() => {
        handleSelfActivityTransition('powersave');
      });
      if (typeof offPowerSave === 'function') unsubs.push(offPowerSave);
    }

    state.netUnsubs.push(...unsubs);

    const initialProfile = buildPresenceTrackMeta();
    const connRes = await rt.connectRoom({
      roomCode: state.session.secretCode,
      mapId: player.mapId,
      characterId,
      profile: initialProfile,
      skipMapEnterSnapshot: isUltraLowQuotaMode() && ULTRA_LOW_QUOTA_POLICY.suppressMapEnterSnapshot
    });

    if (seq !== state.mpConnectSeq || !state.player) return;

    if (connRes?.ok) {
      const liveMapId = state.player.mapId;
      const liveMapObj = GameData.MAPS[liveMapId];
      RemotePlayers.setActiveMap?.(liveMapId);
      onOpenFieldMapEntered(liveMapObj || liveMapId, state.mapEnteredAt || Date.now());
      pr.attach({
        roomCode: state.session.secretCode,
        mapId: liveMapId,
        characterId,
        initialProfile: buildPresenceTrackMeta() || initialProfile
      });
      RemotePlayers.syncFromPresence(pr.getOnlineList(), characterId);
      if (liveMapObj) {
        const verdict = evaluateOpenFieldElectionNow(liveMapObj, Date.now());
        if (verdict.mode === 'shared' && !verdict.isHost) {
          rt.sendCombat?.({
            type: 'monster_sync_req',
            map: liveMapId,
            requesterId: characterId
          });
        }
      }
      state.callbacks?.onHudUpdate?.();

      if (!(isUltraLowQuotaMode() && ULTRA_LOW_QUOTA_POLICY.disablePresenceHeartbeat)) {
        state.presenceHeartbeatTimer = setInterval(() => {
          if (state.player && hasOtherPeersOnMap(state.player.mapId)) {
            pr.updateState(buildPresenceTrackMeta());
          }
        }, 30000);
      }
    }
  }

  function startSession(secretCode, nickname, pin, characterData) {
    actions.ensureDisplayReady?.();

    state.session = { secretCode, nickname, pin };
    state.saveGate = createSaveGate();
    state.autoSaveIntervalSec = autosaveIntervalSec(`${secretCode}:${nickname}`);
    state.gmRuntime = { godMode: false, damageMultiplier: 1, worldClockMode: 'auto' };
    state.worldClockOverride = null;
    state.player = characterData;
    const player = state.player;
    player.isGm = Boolean(player.isGm === true || player.is_gm === true);

    player.level = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(player.level) || 1)));
    player.exp = isMaxLevel(player.level)
      ? 0
      : Math.max(0, Math.floor(Number(player.exp) || 0));
    player.expPct = isMaxLevel(player.level)
      ? 100
      : Number(
          Math.min(100, (player.exp / Math.max(1, calcExpNeeded(player.level))) * 100).toFixed(2)
        );
    if (!player.warehouse) player.warehouse = { cur: 0, gold: 0, equips: [] };
    player.cur = Math.max(0, Math.floor(player.cur ?? player.gold ?? 0));
    player.gold = player.cur;
    player.warehouse.cur = Math.max(0, Math.floor(player.warehouse.cur ?? player.warehouse.gold ?? 0));
    player.warehouse.gold = player.warehouse.cur;
    player.alignment = Math.max(0, Math.min(1000, Math.round(player.alignment ?? 500)));
    player.mapId = actions.normalizeMapId ? actions.normalizeMapId(player.mapId) : (player.mapId || 'whisper_isle');

    player.autoSettings = normalizeAutoSettings(player.autoSettings);
    player.unlockedSkills = Array.isArray(player.unlockedSkills)
      ? player.unlockedSkills.filter((s) => typeof s === 'string' && s.trim().length > 0)
      : Array.isArray(player.unlocked_skills)
        ? player.unlocked_skills.filter((s) => typeof s === 'string' && s.trim().length > 0)
        : [];
    player.unlockedCompanions = sanitizeUnlockedCompanions(
      player.unlockedCompanions ?? player.unlocked_companions,
      GameData.COMPANIONS_BY_ID
    );
    player.activeCompanionId = normalizeActiveCompanionId(
      player.activeCompanionId ?? player.active_companion_id,
      player.unlockedCompanions,
      GameData.COMPANIONS_BY_ID
    );
    player.companionSummonRemainingSec = player.activeCompanionId
      ? Math.max(0, Number(getPlayerSummonRemainingSec(player)) || 0)
      : 0;
    player.equipCollection = sanitizeEquipCollection(
      player.equipCollection ?? player.equip_collection,
      GameData.ITEMS
    );
    player.ancientRelic = sanitizeAncientRelicState(
      player.ancientRelic ?? player.ancient_relic
    );
    player.abyssRift = sanitizeAbyssRiftProgress(
      player.abyssRift ?? player.abyss_rift
    );
    HuntingReportTracker.resetSession();
    applyStoredAutoSettings(player); // [P12-2] 로컬 저장 오토 정책(버전 키) 복원, 손상 시 기본값 폴백
    applyStoredSkillBookToPlayer(player, { cls: GameData.CLASSES[player.classId] }); // [P-Skill-2] 캐릭터·클래스별 스킬 퀵슬롯/오토 설정 로컬 복원
    player.talents = sanitizePlayerTalents(player, GameData.TALENT_TREES);
    if (!player.polymorph || typeof player.polymorph !== 'object') {
      player.polymorph = { activeId: null, remainSec: 0 };
    } else if (!player.polymorph.activeId) {
      player.polymorph.remainSec = 0;
    }
    const restoredTempo = normalizeActiveTempoBuffs(
      player.activeTempoBuffs ?? player.active_tempo_buffs,
      { nowMs: Date.now(), classId: player.classId }
    );
    player.activeTempoBuffs = restoredTempo;
    if (
      restoredTempo.preferredFormId &&
      restoredTempo.preferredFormId !== 'auto_highest' &&
      !player.autoSettings?.preferredFormId
    ) {
      player.autoSettings.preferredFormId = restoredTempo.preferredFormId;
    }

    if (!player.buffs || typeof player.buffs !== 'object') {
      player.buffs = {
        hasteRemainSec: 0,
        holyWaterRemainSec: 0,
        counterStanceRemainSec: 0,
        shadowEvasionRemainSec: 0,
        galeBowRemainSec: 0,
        manaShieldRemainSec: 0,
        ironwallRoarRemainSec: 0,
        abyssFangRemainSec: 0,
        companionRemainSec: player.companionSummonRemainingSec || 0,
        hasteStage1RemainSec: restoredTempo.stage1RemainSec || 0,
        hasteStage2ItemId: restoredTempo.stage2ItemId || null,
        hasteStage2RemainSec: restoredTempo.stage2RemainSec || 0,
        tacticalFormId: restoredTempo.activeFormId || null,
        tacticalFormRemainSec: restoredTempo.formRemainSec || 0
      };
    } else {
      player.buffs.hasteRemainSec = Math.max(0, Number(player.buffs.hasteRemainSec) || 0);
      player.buffs.holyWaterRemainSec = 0;
      player.buffs.counterStanceRemainSec = Math.max(
        0,
        Number(player.buffs.counterStanceRemainSec) || 0
      );
      player.buffs.shadowEvasionRemainSec = Math.max(
        0,
        Number(player.buffs.shadowEvasionRemainSec) || 0
      );
      player.buffs.galeBowRemainSec = Math.max(
        0,
        Number(player.buffs.galeBowRemainSec) || 0
      );
      player.buffs.manaShieldRemainSec = Math.max(
        0,
        Number(player.buffs.manaShieldRemainSec) || 0
      );
      player.buffs.ironwallRoarRemainSec = Math.max(
        0,
        Number(player.buffs.ironwallRoarRemainSec) || 0
      );
      player.buffs.abyssFangRemainSec = Math.max(
        0,
        Number(player.buffs.abyssFangRemainSec) || 0
      );
      player.buffs.companionRemainSec = player.companionSummonRemainingSec || 0;
      player.buffs.hasteStage1RemainSec = Math.max(
        0,
        Number(player.buffs.hasteStage1RemainSec) || restoredTempo.stage1RemainSec || 0
      );
      player.buffs.hasteStage2RemainSec = Math.max(
        0,
        Number(player.buffs.hasteStage2RemainSec) || restoredTempo.stage2RemainSec || 0
      );
      player.buffs.hasteStage2ItemId =
        player.buffs.hasteStage2RemainSec > 0
          ? player.buffs.hasteStage2ItemId || restoredTempo.stage2ItemId || null
          : null;
      player.buffs.tacticalFormRemainSec = Math.max(
        0,
        Number(player.buffs.tacticalFormRemainSec) || restoredTempo.formRemainSec || 0
      );
      player.buffs.tacticalFormId =
        player.buffs.tacticalFormRemainSec > 0
          ? player.buffs.tacticalFormId || restoredTempo.activeFormId || null
          : null;
    }
    if (state.actorState) {
      state.actorState.skillCooldowns = {};
      state.actorState.companionAssistCd = 0;
      state.actorState.companionAttackAnimTimer = 0;
    }
    if (!player.stats) player.stats = { kills: 0, bossKills: 0, maxEnchantReached: 0 };
    if (state.autoBuffWaitLogged) {
      state.autoBuffWaitLogged.haste_potion = false;
      state.autoBuffWaitLogged.poly_scroll = false;
      state.autoBuffWaitLogged.holy_water = false;
      state.autoBuffWaitLogged.soul_bond_stone = false;
      state.autoBuffWaitLogged.swift_elixir = false;
      state.autoBuffWaitLogged.haste_stage2 = false;
      state.autoBuffWaitLogged.form_imprint_scroll = false;
    }

    state.groundDropsByMap?.clear?.();
    actions.recalcStats?.();
    actions.enterMap?.(player.mapId, player.x, player.y, true);

    if (actions.worldToIso && state.camera) {
      const { ix, iy } = actions.worldToIso(player.x, player.y);
      state.camera.isoX = ix;
      state.camera.isoY = iy;
    }

    startLoop();
    PowerSaveManager.setAutoHuntActive(Boolean(state.actorState?.autoHunt));

    actions.log?.(`[발트라 대륙] ${player.nickname}(${player.className}, Lv.${player.level})님 환영합니다!`, 'enchant-ok');
    actions.log?.('조작: 바닥/몬스터 클릭 또는 WASD 이동 | 우하단 [AUTO] 자동사냥', 'info');
    state.legendaryClaimInFlight = false;
    state.socialMutationLockCount = 0;
    state.lastTrackedActiveTradeId = null;
    if (state.socialState) {
      state.socialState = {
        ...state.socialState,
        loaded: false,
        mutationInFlight: false,
        alignmentScore: clampAlignment(player.alignment ?? 500),
        alignmentTier: getAlignmentTier(player.alignment ?? 500),
        alignmentGrade: getAlignmentGrade5(player.alignment ?? 500),
        alignmentLabel: getAlignmentLabel(player.alignment ?? 500)
      };
    }
    actions.refreshLegendaryCooldown?.().catch(() => {});
    actions.refreshSocialState?.({ silent: true }).catch(() => {});
    if (SessionManager.getToken()) {
      StorageService.getRoomCapacityAsync?.(state.session.secretCode).catch(() => {});
    }
    if (state.socialPollTimer) clearInterval(state.socialPollTimer);
    startPollers();
    SessionManager.bindUnloadFlush(() =>
      state.player
        ? {
            player: state.player,
            roomCode: state.session?.secretCode,
            session: state.session,
            canFlushInventory: !(
              state.socialMutationLockCount > 0 ||
              (state.socialState?.trade &&
                ['requested', 'active'].includes(state.socialState.trade.status))
            )
          }
        : null
    );
    bindPageExitFlush();
    state.callbacks?.onHudUpdate?.();
    connectMultiplayer().catch(() => {});
  }

  function normalizeSavedClientItemSlots(player) {
    if (!player || typeof player !== 'object') return;
    if (player.equipment && typeof player.equipment === 'object') {
      for (const eq of Object.values(player.equipment)) {
        if (eq && typeof eq === 'object') {
          eq.rowId = null;
          eq.bagSlot = null;
        }
      }
    }
    if (Array.isArray(player.bagEquips)) {
      player.bagEquips.forEach((eq, idx) => {
        if (eq && typeof eq === 'object') {
          eq.rowId = null;
          eq.bagSlot = 50 + idx;
        }
      });
    }
    if (Array.isArray(player.warehouse?.equips)) {
      player.warehouse.equips.forEach((eq, idx) => {
        if (eq && typeof eq === 'object') {
          eq.rowId = null;
          eq.bagSlot = 1000 + idx;
        }
      });
    }
  }

  async function saveCurrentCharacter(silent = false, { force = false } = {}) {
    if (!state.player || !state.session?.nickname) return;
    if (!force && state.socialMutationLockCount > 0) {
      state.saveGate?.markDirty?.('SOCIAL_MUTATION_DEFERRED');
      return { ok: true, skipped: 'SOCIAL_MUTATION_IN_FLIGHT' };
    }
    if (
      !force &&
      state.socialState?.trade &&
      ['requested', 'active'].includes(state.socialState.trade.status)
    ) {
      state.saveGate?.markDirty?.('TRADE_DEFERRED');
      return { ok: true, skipped: 'TRADE_IN_PROGRESS' };
    }
    const gateNowSec = Number(state.worldTime) || 0;
    let gateSig = null;
    try {
      const patch = StorageService.buildProgressPatch?.(state.player);
      if (patch) gateSig = buildSaveSignature(patch);
    } catch (_) {
      gateSig = null;
    }
    if (gateSig !== null && !force && silent) {
      const verdict = state.saveGate.evaluate({
        signature: gateSig,
        x: state.player.x,
        y: state.player.y,
        mapId: state.player.mapId,
        nowSec: gateNowSec
      });
      if (!verdict.shouldSave) return { ok: true, skipped: 'UNCHANGED' };
    }
    const res =
      silent && !force
        ? await StorageService.saveGame(
            state.session.secretCode,
            state.session.nickname,
            state.session.pin,
            state.player,
            { allowOmitUnchangedItems: true }
          )
        : await StorageService.saveGame(
            state.session.secretCode,
            state.session.nickname,
            state.session.pin,
            state.player
          );
    if (res?.code === 'TRADE_SETTLED_RELOAD_REQUIRED') {
      await actions.reloadAuthoritativeCharacter?.({
        preserveLocalPosition: true,
        flushDirtyBeforeReload: false
      });
      await actions.refreshSocialState?.({ silent: true });
      actions.log?.('🤝 체결된 1:1 거래 내역을 서버에서 안전하게 동기화했습니다.', 'enchant-ok');
      return { ok: true, reloaded: true, code: res.code };
    }
    const itemsRejected = Array.isArray(res?.rejected) && res.rejected.includes('items');
    if (!res || !res.ok || itemsRejected) {
      state.saveGate?.markDirty?.('SAVE_RETRY_REQUIRED');
      if (!res || !res.ok) {
        actions.log?.('⚠ 서버 저장에 실패했습니다. 상단 경고 배너와 네트워크 상태를 확인해주세요.', 'warn');
      }
    } else {
      const nextSyncedAt = res.serverState?.synced_at || res.syncedAt || null;
      if (nextSyncedAt && state.player) {
        state.player.serverSyncedAt = nextSyncedAt;
      }
      if (Array.isArray(res.serverState?.equip_collection) && state.player) {
        state.player.equipCollection = sanitizeEquipCollection(
          res.serverState.equip_collection,
          GameData.ITEMS
        );
      }
      if (res.serverState?.ancient_relic && state.player) {
        state.player.ancientRelic = mergeAuthoritativeAncientRelicState(
          state.player.ancientRelic,
          res.serverState.ancient_relic,
          { preserveHigherLocalEarnedExp: true }
        );
      }
      if (res.serverState?.abyss_rift && state.player) {
        state.player.abyssRift = sanitizeAbyssRiftProgress(res.serverState.abyss_rift);
      }
      let liveSig = gateSig;
      try {
        const livePatch = StorageService.buildProgressPatch?.(state.player);
        if (livePatch) liveSig = buildSaveSignature(livePatch);
      } catch (_) {}
      if (res.itemsSynced && state.player && liveSig === gateSig) {
        normalizeSavedClientItemSlots(state.player);
      }
      state.autoSaveTimer = 0;
      if (gateSig !== null) {
        if (liveSig === gateSig) {
          state.saveGate.markSaved({
            signature: gateSig,
            x: state.player?.x,
            y: state.player?.y,
            mapId: state.player?.mapId,
            nowSec: gateNowSec
          });
        } else {
          // 비동기 HTTP 저장 도중 추가 창고/가방 변경이 발생한 경우 dirty 상태를 유지해 다음 플러시에서 누락 없이 저장
          state.saveGate.markDirty('MUTATED_DURING_INFLIGHT_SAVE');
        }
      }
      if (!silent) {
        actions.log?.('💾 캐릭터 상태가 안전하게 저장되었습니다.', 'exp');
      }
    }
    return res;
  }

  function getNetMetrics() {
    const mapId = state.player?.mapId || '';
    const rtMetrics = getRealtime()?.getMetrics?.() || {
      status: 'IDLE',
      txPerSec: 0,
      rxPerSec: 0,
      p50Ms: 0,
      p95Ms: 0
    };
    const mapOnlineCount = Math.max(1, getPresence()?.getOnlineCount?.() || 0);
    const worldActiveCount = Number(StorageService.getActiveCount?.(state.session?.secretCode) || 0);
    const onlineCount = Math.max(mapOnlineCount, worldActiveCount);
    const monsters = state.monsters || [];
    return {
      ...rtMetrics,
      mapOnlineCount,
      onlineCount,
      aoiRadiusTiles: AOI_RADIUS_TILES,
      remoteTotalCount: RemotePlayers.getCount(),
      remoteOnMapCount: RemotePlayers.getVisibleCount(mapId),
      remoteInAoiCount: RemotePlayers.getAoiVisibleCount?.(mapId, state.player, AOI_RADIUS_TILES) ?? RemotePlayers.getVisibleCount(mapId),
      activeMonsterCount: monsters.filter((m) => m.hp > 0).length,
      openFieldHost: getOpenFieldHostState(),
      fps: state.currentFps
    };
  }

  function getState() {
    const mapId = state.player?.mapId || '';
    const monsters = state.monsters || [];
    const mapOnlineCount = Math.max(1, getPresence()?.getOnlineCount?.() || 0);
    const worldActiveCount = Number(StorageService.getActiveCount?.(state.session?.secretCode) || 0);
    const onlineCount = Math.max(mapOnlineCount, worldActiveCount);
    return {
      session: state.session,
      player: state.player,
      derivedStats: state.derivedStats,
      actorState: state.actorState,
      worldClock: state.worldClock || DEFAULT_DAY_WORLD_CLOCK,
      monsters,
      activeTelegraphs: state.activeTelegraphs || [],
      activeMonsterCount: monsters.filter((m) => m.hp > 0).length,
      forestBossKillGauge: state.forestBossKillGauge,
      bossAlive: monsters.some((m) => m.tpl.isBoss),
      mapOnlineCount,
      onlineCount,
      remoteOnMapCount: RemotePlayers.getVisibleCount(mapId),
      openFieldHost: getOpenFieldHostState(),
      legendaryCooldown: actions.getLiveLegendaryCooldown ? actions.getLiveLegendaryCooldown() : null,
      social: actions.getSocialState ? actions.getSocialState() : null,
      partySynergy: actions.getPartySynergyState ? actions.getPartySynergyState() : null,
      talents: actions.getTalentState ? actions.getTalentState() : null,
      companion: actions.getCompanionState ? actions.getCompanionState() : null,
      sanctuaryWar: actions.getSanctuaryWarState ? actions.getSanctuaryWarState() : null,
      tacticalForms: actions.getTacticalFormState ? actions.getTacticalFormState() : null,
      proofTowerRun: state.proofTowerRun || null,
      abyssRiftRun: state.abyssRiftRun || null,
      worldBossRun: state.worldBossRun || null,
      sanctuarySiegeRun: state.sanctuarySiegeRun || null
    };
  }

  let lastAutoPvpCounterAt = 0;

  function handleAutoPvpDefenseReaction({
    attackerId = '',
    attackerName = '상대 모험가',
    killed = false,
    nowMs = Date.now()
  } = {}) {
    const player = state.player;
    const actorState = state.actorState;
    if (!player || !actorState) return { action: 'none', reason: 'NO_PLAYER' };
    const map = GameData.MAPS[player.mapId];
    const selfId = String(state.activeCharacterId || player.id || '').trim();
    const verdict = evaluateAutoPvpDefenseResponse({
      autoHunt: Boolean(actorState.autoHunt),
      hp: player.hp,
      killed,
      inSafeZone: Boolean(map?.isSafeZone || map?.safe),
      mapId: player.mapId,
      attackerId,
      selfId,
      settings: player.autoSettings || {},
      consumables: player.consumables || {},
      cooldowns: { leapScrollCd: actorState.leapScrollCd || 0 }
    });

    if (verdict.action === 'emergency_return' && verdict.scrollItemId) {
      const used = actions.useConsumableItem?.(verdict.scrollItemId, true, {
        emergencyReason: 'PVP_UNDER_ATTACK'
      });
      if (used) {
        actions.log?.(
          `📜 [오토 피습 귀환] ${attackerName}의 선제 공격을 감지하여 [${GameData.CONSUMABLES[verdict.scrollItemId]?.name || '속삭임 귀환 서'}]로 즉시 속삭임 섬에 귀환했습니다!`,
          'warn'
        );
      }
    } else if (verdict.action === 'evade_leap' && verdict.scrollItemId) {
      const used = actions.useConsumableItem?.(verdict.scrollItemId, true);
      if (used) {
        actions.log?.(
          `⚡ [오토 피습 이탈] 귀환 서가 없어 [무작위 도약 서]로 교전 지점을 긴급 이탈했습니다!`,
          'warn'
        );
      }
    } else if (verdict.action === 'counter_attack' && verdict.targetAttackerId) {
      if (nowMs - lastAutoPvpCounterAt >= 1200) {
        lastAutoPvpCounterAt = nowMs;
        actions.log?.(
          `⚔ [오토 정당방위] ${attackerName}의 공격에 정당방위 반격을 개시합니다!`,
          'warn'
        );
        Promise.resolve(
          actions.attackPlayerTarget?.(verdict.targetAttackerId, {
            zone: player.mapId,
            name: attackerName
          })
        ).catch(() => {});
      }
    }
    return verdict;
  }

  return {
    computeClampedDt,
    handleAutoPvpDefenseReaction,
    updateTimersAndBuffs,
    stepTick,
    gameLoop,
    startLoop,
    stopLoop,
    pauseLoop,
    resumeLoop,
    isRunning,
    isPaused,
    prepareLocalMapScope,
    handoffMultiplayerMap,
    beforeOpenFieldMapLeave,
    onOpenFieldMapEntered,
    resolveOpenFieldMonsterRole,
    stepOpenFieldBeforeMonsterTick,
    broadcastOpenFieldSnapshotIfDue,
    getOpenFieldHostState,
    syncAdaptiveDensity,
    buildPresenceTrackMeta,
    isUltraLowQuotaMode,
    isLiveRealtimeQuotaGateActive,
    hasOtherPeersOnMap,
    getSameMapRemotePeers,
    applyLocalHealToRemotePeers,
    applyIncomingMassHealPacket,
    applyIncomingSingleHealPacket,
    flushPriorityNetState,
    connectMultiplayer,
    disconnectMultiplayer,
    startSession,
    saveCurrentCharacter,
    getNetMetrics,
    getWorldClock,
    setWorldClockOverride,
    setWorldClockProvider,
    getState
  };
}
