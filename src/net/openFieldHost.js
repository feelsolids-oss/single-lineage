/* ==========================================================================
   openFieldHost.js - 맵 채널 결정론적 몬스터 연산 호스트 선출·활성 탭 자동 승계(Failover) 모듈
   - 선출 우선순위: 정상 응답 생존 여부 -> 활성 탭(visibilityState === 'visible' && !powerSave)
                  -> 맵 진입 시각(joinedAt 오름차순) -> 캐릭터 식별자(characterId 사전순)
   - 승계 트리거: ① 호스트 백그라운드/절전 전환 ② 포탈 이동/퇴장 ③ 하트비트 지연(> 1.8초)
   - 전원 백그라운드/OLED 절전 시: 최우선 생존 클라이언트가 완화된 저주기(1Hz)로 루프 유지
   ========================================================================== */

import {
  AOI_RADIUS_TILES,
  OPEN_FIELD_THROTTLE_TIERS,
  normalizeMapChannelId,
  resolveOpenFieldThrottleProfile
} from './netConfig.js';
import { resolveMapMonsterSyncMode } from '../world/mapGen.js';
import {
  SNAPSHOT_KIND_FULL,
  createEmptySnapshotState,
  encodeMonsterSnapshot,
  applyMonsterSnapshot,
  snapshotStateToArrays
} from './monsterSnapshot.js';

export { OPEN_FIELD_THROTTLE_TIERS, resolveOpenFieldThrottleProfile };

export const HOST_HEARTBEAT_TIMEOUT_MS = 1800;
export const HOST_NORMAL_BROADCAST_INTERVAL_MS = 200;
export const HOST_IDLE_HEARTBEAT_INTERVAL_MS = 750;
export const HOST_RELAXED_BROADCAST_INTERVAL_MS = 1000;
export const HOST_RELAXED_TIMEOUT_MS = 3200;
export const HOST_KEYFRAME_EVERY_N = 15;
export const HOST_JOIN_SYNC_GRACE_MS = 600;

export function resolveEffectiveMonsterSyncMode(mapDef) {
  if (!mapDef) return 'local';
  const safe = Boolean(mapDef.isSafeZone ?? mapDef.safe ?? mapDef.type === 'town');
  if (safe) return 'safe';
  return resolveMapMonsterSyncMode(mapDef);
}

function normalizeCandidate(raw, expectedMapId = '') {
  if (!raw || typeof raw !== 'object') return null;
  const characterId = String(raw.characterId ?? raw.character_id ?? raw.id ?? '').trim();
  if (!characterId) return null;
  if (raw.left === true || raw.connected === false) return null;
  if (raw.isGm === true || raw.is_gm === true) return null;

  const rawMap = raw.map ?? raw.mapId ?? '';
  const map = rawMap ? normalizeMapChannelId(rawMap) : expectedMapId;
  if (expectedMapId && map && map !== expectedMapId) return null;

  const visibilityState =
    raw.visibilityState === 'hidden' || raw.hidden === true ? 'hidden' : 'visible';
  const powerSave = Boolean(raw.powerSave || raw.oledPowerSave);
  const isActiveForeground = visibilityState === 'visible' && !powerSave;
  const joinedAtNum = Number(raw.joinedAt ?? raw.enteredAt ?? raw.ts);
  const joinedAt = Number.isFinite(joinedAtNum) ? joinedAtNum : Number.MAX_SAFE_INTEGER;
  const lastSeenAt = Number.isFinite(Number(raw.lastSeenAt)) ? Number(raw.lastSeenAt) : null;
  const lastHeartbeatAt = Number.isFinite(Number(raw.lastHeartbeatAt))
    ? Number(raw.lastHeartbeatAt)
    : null;

  return {
    characterId,
    map,
    visibilityState,
    powerSave,
    isActiveForeground,
    joinedAt,
    lastSeenAt,
    lastHeartbeatAt,
    responsive: raw.responsive !== false,
    stalled: raw.stalled === true
  };
}

export function compareHostCandidates(a, b) {
  const rankA = a.isActiveForeground ? 0 : 1;
  const rankB = b.isActiveForeground ? 0 : 1;
  if (rankA !== rankB) return rankA - rankB;

  if (a.joinedAt !== b.joinedAt) {
    return a.joinedAt < b.joinedAt ? -1 : 1;
  }

  if (a.characterId < b.characterId) return -1;
  if (a.characterId > b.characterId) return 1;
  return 0;
}

/**
 * 동일 맵 접속 후보 목록에서 몬스터 연산 호스트 1명을 결정론적으로 선출한다.
 */
export function electMapMonsterHost(candidates = [], options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const expectedMapId = options.mapId ? normalizeMapChannelId(options.mapId) : '';
  const hostTimeoutMs = Math.max(
    400,
    Number(options.hostTimeoutMs ?? HOST_HEARTBEAT_TIMEOUT_MS)
  );
  const relaxedTimeoutMs = Math.max(
    hostTimeoutMs,
    Number(options.relaxedTimeoutMs ?? HOST_RELAXED_TIMEOUT_MS)
  );
  const normalIntervalMs = Math.max(
    50,
    Number(options.normalIntervalMs ?? HOST_NORMAL_BROADCAST_INTERVAL_MS)
  );
  const relaxedIntervalMs = Math.max(
    normalIntervalMs,
    Number(options.relaxedIntervalMs ?? HOST_RELAXED_BROADCAST_INTERVAL_MS)
  );
  const presenceStaleMs = Math.max(
    2000,
    Number(options.presenceStaleMs ?? 30000)
  );
  const currentHostId = options.currentHostId ? String(options.currentHostId).trim() : '';
  const lastHostBroadcastAt = Number.isFinite(Number(options.lastHostBroadcastAt))
    ? Number(options.lastHostBroadcastAt)
    : null;
  const hostSinceMs = Number.isFinite(Number(options.hostSinceMs))
    ? Number(options.hostSinceMs)
    : null;
  const stalledSet =
    options.stalledHostIds instanceof Set ? options.stalledHostIds : null;

  // characterId 기준 중복 제거(최신·활성 메타 우선 보존 및 가장 이른 joinedAt 유지)
  const dedupedById = new Map();
  if (Array.isArray(candidates)) {
    for (const raw of candidates) {
      const norm = normalizeCandidate(raw, expectedMapId);
      if (!norm) continue;
      if (norm.lastSeenAt !== null && nowMs - norm.lastSeenAt > presenceStaleMs) {
        continue;
      }
      const prev = dedupedById.get(norm.characterId);
      if (!prev) {
        dedupedById.set(norm.characterId, norm);
      } else {
        dedupedById.set(norm.characterId, {
          ...prev,
          ...norm,
          joinedAt: Math.min(prev.joinedAt, norm.joinedAt)
        });
      }
    }
  }

  const surviving = Array.from(dedupedById.values());
  if (surviving.length === 0) {
    return {
      hostId: null,
      host: null,
      isAllDormant: false,
      cadenceMode: 'none',
      broadcastIntervalMs: 0,
      heartbeatTimeoutMs: hostTimeoutMs,
      failoverOccurred: Boolean(currentHostId),
      previousHostTimedOut: false,
      orderedCandidateIds: []
    };
  }

  const anyActiveOnMap = surviving.some((c) => c.isActiveForeground);
  let previousHostTimedOut = false;

  const responsivePool = surviving.filter((c) => {
    if (!c.responsive || c.stalled) {
      if (c.characterId === currentHostId) previousHostTimedOut = true;
      return false;
    }
    if (stalledSet && stalledSet.has(c.characterId)) {
      if (c.characterId === currentHostId) previousHostTimedOut = true;
      return false;
    }
    const perPeerTimeout = c.isActiveForeground || anyActiveOnMap ? hostTimeoutMs : relaxedTimeoutMs;
    if (c.lastHeartbeatAt !== null && nowMs - c.lastHeartbeatAt > perPeerTimeout) {
      if (c.characterId === currentHostId) previousHostTimedOut = true;
      return false;
    }
    if (c.characterId === currentHostId) {
      const anchorTs =
        lastHostBroadcastAt !== null && hostSinceMs !== null
          ? Math.max(lastHostBroadcastAt, hostSinceMs)
          : lastHostBroadcastAt ?? hostSinceMs;
      if (anchorTs !== null && nowMs - anchorTs > perPeerTimeout) {
        previousHostTimedOut = true;
        return false;
      }
    }
    return true;
  });

  // 모든 생존 클라이언트가 일시 지연 상태일 때 맵 전체 무주공산(headless) 방지를 위해 생존 풀로 폴백
  const pool = responsivePool.length > 0 ? responsivePool : surviving;
  pool.sort(compareHostCandidates);

  const winner = pool[0];
  const isAllDormant = !winner.isActiveForeground;
  const cadenceMode = isAllDormant ? 'relaxed' : 'normal';
  const broadcastIntervalMs = isAllDormant ? relaxedIntervalMs : normalIntervalMs;
  const heartbeatTimeoutMs = isAllDormant ? relaxedTimeoutMs : hostTimeoutMs;
  const throttleProfile = resolveOpenFieldThrottleProfile(surviving.length);

  return {
    hostId: winner.characterId,
    host: winner,
    isAllDormant,
    cadenceMode,
    broadcastIntervalMs,
    heartbeatTimeoutMs,
    activePlayerCount: surviving.length,
    throttleProfile,
    failoverOccurred: Boolean(currentHostId && winner.characterId !== currentHostId),
    previousHostTimedOut,
    orderedCandidateIds: pool.map((c) => c.characterId)
  };
}

/**
 * 맵 채널별 오픈필드 호스트 선출·승계·델타 스냅샷 코디네이터
 */
export function createOpenFieldHostCoordinator(config = {}) {
  const hasExplicitTimeout = Number.isFinite(Number(config.hostTimeoutMs));
  const hasExplicitNormalInterval = Number.isFinite(Number(config.normalIntervalMs));
  const hasExplicitIdleInterval = Number.isFinite(Number(config.idleHeartbeatIntervalMs));
  const hasExplicitKeyframeEveryN = Number.isFinite(Number(config.keyframeEveryN));
  const adaptiveThrottleEnabled = config.adaptiveThrottle !== false;

  const hostTimeoutMs = Math.max(
    400,
    Number(config.hostTimeoutMs ?? HOST_HEARTBEAT_TIMEOUT_MS)
  );
  const relaxedTimeoutMs = Math.max(
    hostTimeoutMs,
    Number(config.relaxedTimeoutMs ?? HOST_RELAXED_TIMEOUT_MS)
  );
  const normalIntervalMs = Math.max(
    50,
    Number(config.normalIntervalMs ?? HOST_NORMAL_BROADCAST_INTERVAL_MS)
  );
  const idleHeartbeatIntervalMs = Math.max(
    normalIntervalMs,
    Number(config.idleHeartbeatIntervalMs ?? HOST_IDLE_HEARTBEAT_INTERVAL_MS)
  );
  const relaxedIntervalMs = Math.max(
    normalIntervalMs,
    Number(config.relaxedIntervalMs ?? HOST_RELAXED_BROADCAST_INTERVAL_MS)
  );
  const keyframeEveryN = Math.max(
    2,
    Math.floor(Number(config.keyframeEveryN ?? HOST_KEYFRAME_EVERY_N))
  );
  const joinSyncGraceMs = Math.max(
    0,
    Number(config.joinSyncGraceMs ?? HOST_JOIN_SYNC_GRACE_MS)
  );

  let selfId = String(config.selfId || '');
  let mapId = config.mapId ? normalizeMapChannelId(config.mapId) : '';
  let effectiveMode = 'local';
  let selfJoinedAt = 0;
  let selfVisibilityState = config.visibilityState === 'hidden' ? 'hidden' : 'visible';
  let selfPowerSave = Boolean(config.powerSave);
  let activePlayerCount = Math.max(1, Math.floor(Number(config.initialPlayerCount) || 1));
  let activeThrottleProfile = resolveOpenFieldThrottleProfile(activePlayerCount);

  let currentHostId = null;
  let hostSinceMs = 0;
  let lastHostBroadcastAt = null;
  let epoch = 1;
  let seq = 0;
  let broadcastsSinceKeyframe = 0;
  let lastBroadcastSentAt = -Infinity;
  let forceNextKeyframe = true;

  let encoderBaseline = null;
  let sharedState = createEmptySnapshotState(mapId);
  let hasReceivedRemoteSnapshot = false;

  const peerHostMeta = new Map();
  const stalledHostMap = new Map();

  function resetMapState(nextMapDef, nextSelfId, nowMs = Date.now()) {
    if (nextSelfId !== undefined && nextSelfId !== null) {
      selfId = String(nextSelfId).trim();
    }
    const rawMapId =
      typeof nextMapDef === 'string' ? nextMapDef : nextMapDef?.id || mapId || 'whisper_isle';
    mapId = normalizeMapChannelId(rawMapId);
    effectiveMode =
      typeof nextMapDef === 'object' && nextMapDef !== null
        ? resolveEffectiveMonsterSyncMode(nextMapDef)
        : 'shared';

    selfJoinedAt = Number(nowMs);
    currentHostId = null;
    hostSinceMs = Number(nowMs);
    lastHostBroadcastAt = null;
    epoch = 1;
    seq = 0;
    broadcastsSinceKeyframe = 0;
    lastBroadcastSentAt = -Infinity;
    forceNextKeyframe = true;

    encoderBaseline = null;
    sharedState = createEmptySnapshotState(mapId);
    hasReceivedRemoteSnapshot = false;

    peerHostMeta.clear();
    stalledHostMap.clear();
    activePlayerCount = 1;
    activeThrottleProfile = resolveOpenFieldThrottleProfile(1);
    return getStatus();
  }

  function syncMapMode(mapDef, nowMs = Date.now()) {
    const nextMode = resolveEffectiveMonsterSyncMode(mapDef);
    if (nextMode === effectiveMode) {
      return { changed: false, mode: effectiveMode };
    }
    const prevMode = effectiveMode;
    effectiveMode = nextMode;
    if (nextMode !== 'shared') {
      currentHostId = null;
      encoderBaseline = null;
      peerHostMeta.clear();
      stalledHostMap.clear();
    } else {
      selfJoinedAt = selfJoinedAt || Number(nowMs);
      hostSinceMs = Number(nowMs);
      forceNextKeyframe = true;
    }
    return { changed: true, prevMode, mode: effectiveMode };
  }

  function setSelfActivity({ visibilityState, powerSave } = {}, nowMs = Date.now()) {
    const nextVis =
      visibilityState !== undefined
        ? visibilityState === 'hidden'
          ? 'hidden'
          : 'visible'
        : selfVisibilityState;
    const nextPs = powerSave !== undefined ? Boolean(powerSave) : selfPowerSave;
    const wasHost = Boolean(selfId && currentHostId === selfId && effectiveMode === 'shared');
    const changed = nextVis !== selfVisibilityState || nextPs !== selfPowerSave;
    selfVisibilityState = nextVis;
    selfPowerSave = nextPs;
    if (changed && selfId) {
      stalledHostMap.delete(selfId);
    }
    return {
      changed,
      wasHost,
      visibilityState: selfVisibilityState,
      powerSave: selfPowerSave,
      isActiveForeground: selfVisibilityState === 'visible' && !selfPowerSave,
      ts: nowMs
    };
  }

  function onPeerHostState(pkt = {}, nowMs = Date.now()) {
    const cid = String(pkt.characterId ?? pkt.character_id ?? pkt.id ?? '').trim();
    if (!cid || cid === selfId) return false;
    if (pkt.map && normalizeMapChannelId(pkt.map) !== mapId) return false;

    const prev = peerHostMeta.get(cid);
    const pktTs = Number.isFinite(Number(pkt.ts)) ? Number(pkt.ts) : nowMs;
    const joinedAt = Number.isFinite(Number(pkt.joinedAt))
      ? Number(pkt.joinedAt)
      : prev?.joinedAt ?? pktTs;

    peerHostMeta.set(cid, {
      characterId: cid,
      visibilityState: pkt.visibilityState === 'hidden' ? 'hidden' : 'visible',
      powerSave: Boolean(pkt.powerSave),
      joinedAt: prev ? Math.min(prev.joinedAt, joinedAt) : joinedAt,
      lastSeenAt: nowMs,
      ts: pktTs
    });

    const stalledAt = stalledHostMap.get(cid);
    if (stalledAt !== undefined && pktTs > stalledAt) {
      stalledHostMap.delete(cid);
    }
    return true;
  }

  function onPeerLeft(characterId) {
    const cid = String(characterId ?? '').trim();
    if (!cid) return false;
    peerHostMeta.delete(cid);
    stalledHostMap.delete(cid);
    return true;
  }

  function requestFullKeyframe() {
    forceNextKeyframe = true;
  }

  function evaluate(peers = [], nowMs = Date.now()) {
    if (effectiveMode !== 'shared') {
      return {
        mode: effectiveMode,
        role: effectiveMode === 'safe' ? 'safe' : 'local',
        isHost: false,
        shouldSimulateLocally: effectiveMode === 'local',
        hostId: null,
        epoch,
        cadenceMode: 'none',
        broadcastIntervalMs: 0,
        promotedToHost: false,
        demotedFromHost: false,
        failoverOccurred: false,
        hasInheritedSnapshot: false
      };
    }

    const candidates = [];
    const seenIds = new Set();

    if (Array.isArray(peers)) {
      for (const p of peers) {
        const cid = String(p?.characterId ?? p?.character_id ?? p?.id ?? '').trim();
        if (!cid || cid === selfId) continue;
        if (p?.map && normalizeMapChannelId(p.map) !== mapId) continue;
        seenIds.add(cid);
        const override = peerHostMeta.get(cid);
        const rawJoined = Number(p?.joinedAt);
        const resolvedJoined = Number.isFinite(rawJoined)
          ? override
            ? Math.min(rawJoined, override.joinedAt)
            : rawJoined
          : override?.joinedAt ?? Number(p?.ts ?? nowMs);
        candidates.push({
          characterId: cid,
          map: mapId,
          visibilityState:
            override?.visibilityState ??
            (p?.visibilityState === 'hidden' ? 'hidden' : 'visible'),
          powerSave: override?.powerSave ?? Boolean(p?.powerSave),
          joinedAt: resolvedJoined,
          lastSeenAt: Number.isFinite(Number(p?.lastSeenAt)) ? Number(p.lastSeenAt) : nowMs,
          lastHeartbeatAt: Number.isFinite(Number(p?.lastHeartbeatAt))
            ? Number(p.lastHeartbeatAt)
            : undefined,
          responsive: p?.responsive !== false
        });
      }
    }

    // 기존 백그라운드 호스트가 있는 맵에 신규 활성 유저가 막 진입한 직후, 첫 스냅샷을 넘겨받기 위한 짧은 유예
    const waitingInitialHandover =
      !hasReceivedRemoteSnapshot &&
      currentHostId !== selfId &&
      candidates.length > 0 &&
      selfJoinedAt > 0 &&
      nowMs - selfJoinedAt < joinSyncGraceMs &&
      candidates.some((c) => c.joinedAt < selfJoinedAt);

    if (selfId) {
      candidates.push({
        characterId: selfId,
        map: mapId,
        visibilityState: waitingInitialHandover ? 'hidden' : selfVisibilityState,
        powerSave: selfPowerSave,
        joinedAt: selfJoinedAt || nowMs,
        lastSeenAt: nowMs,
        responsive: true
      });
    }

    activePlayerCount = Math.max(1, candidates.length);
    activeThrottleProfile = resolveOpenFieldThrottleProfile(activePlayerCount);
    const effectiveHostTimeoutMs =
      adaptiveThrottleEnabled && !hasExplicitTimeout
        ? activeThrottleProfile.hostTimeoutMs
        : hostTimeoutMs;
    const effectiveNormalIntervalMs =
      adaptiveThrottleEnabled && !hasExplicitNormalInterval
        ? activeThrottleProfile.hostDeltaIntervalMs
        : normalIntervalMs;

    // 현재 원격 호스트의 스냅샷 방송이 임계시간을 초과했는지 감사
    if (currentHostId && currentHostId !== selfId && seenIds.has(currentHostId)) {
      const hostCand = candidates.find((c) => c.characterId === currentHostId);
      const anyActive = candidates.some(
        (c) => c.visibilityState === 'visible' && !c.powerSave && !stalledHostMap.has(c.characterId)
      );
      const activeTimeout =
        hostCand?.visibilityState === 'visible' && !hostCand?.powerSave
          ? effectiveHostTimeoutMs
          : anyActive
            ? effectiveHostTimeoutMs
            : relaxedTimeoutMs;
      const anchor =
        lastHostBroadcastAt !== null
          ? Math.max(hostSinceMs, lastHostBroadcastAt)
          : hostSinceMs;
      if (nowMs - anchor > activeTimeout) {
        stalledHostMap.set(currentHostId, nowMs);
      }
    }

    const stalledSet = new Set(stalledHostMap.keys());
    const prevHostId = currentHostId;
    const verdict = electMapMonsterHost(candidates, {
      mapId,
      nowMs,
      currentHostId,
      lastHostBroadcastAt,
      hostSinceMs,
      hostTimeoutMs: effectiveHostTimeoutMs,
      relaxedTimeoutMs,
      normalIntervalMs: effectiveNormalIntervalMs,
      relaxedIntervalMs,
      stalledHostIds: stalledSet
    });

    let promotedToHost = false;
    let demotedFromHost = false;

    if (verdict.hostId !== prevHostId) {
      currentHostId = verdict.hostId;
      hostSinceMs = nowMs;
      if (verdict.hostId === selfId) {
        promotedToHost = true;
        if (prevHostId !== null || sharedState.epoch > 0) {
          epoch = Math.max(epoch, sharedState.epoch) + 1;
        }
        seq = 0;
        encoderBaseline = null;
        forceNextKeyframe = true;
        broadcastsSinceKeyframe = 0;
        lastBroadcastSentAt = -Infinity;
      } else {
        if (prevHostId === selfId) {
          demotedFromHost = true;
          encoderBaseline = null;
        }
        lastHostBroadcastAt = nowMs;
      }
    }

    const isHost = Boolean(selfId && currentHostId === selfId);
    return {
      ...verdict,
      mode: 'shared',
      role: isHost ? 'host' : 'follower',
      isHost,
      shouldSimulateLocally: isHost,
      epoch,
      activePlayerCount,
      throttleTier: activeThrottleProfile.id,
      throttleProfile: activeThrottleProfile,
      hitBatchIntervalMs: activeThrottleProfile.hitBatchIntervalMs,
      interpDurationSec: verdict.isAllDormant ? 0.95 : activeThrottleProfile.interpDurationSec,
      promotedToHost,
      demotedFromHost,
      hasInheritedSnapshot: hasReceivedRemoteSnapshot,
      inheritedSnapshot: hasReceivedRemoteSnapshot
        ? snapshotStateToArrays(sharedState, nowMs)
        : null
    };
  }

  function buildBroadcastIfDue(
    worldState = {},
    nowMs = Date.now(),
    {
      force = false,
      cadenceMode = 'normal',
      playerCount = null,
      activePlayerPositions = null,
      aoiRadiusTiles = AOI_RADIUS_TILES
    } = {}
  ) {
    if (effectiveMode !== 'shared' || !selfId || currentHostId !== selfId) {
      return null;
    }

    if (Number.isFinite(Number(playerCount)) && Number(playerCount) >= 1) {
      activePlayerCount = Math.max(1, Math.floor(Number(playerCount)));
      activeThrottleProfile = resolveOpenFieldThrottleProfile(activePlayerCount);
    }

    const adaptiveNormalInterval =
      adaptiveThrottleEnabled && !hasExplicitNormalInterval
        ? activeThrottleProfile.hostDeltaIntervalMs
        : normalIntervalMs;
    const adaptiveKeyframeEveryN =
      adaptiveThrottleEnabled && !hasExplicitKeyframeEveryN
        ? activeThrottleProfile.keyframeEveryN
        : keyframeEveryN;
    const adaptiveIdleInterval =
      adaptiveThrottleEnabled && !hasExplicitIdleInterval
        ? activeThrottleProfile.idleHeartbeatIntervalMs
        : idleHeartbeatIntervalMs;
    const adaptiveTimeoutMs =
      adaptiveThrottleEnabled && !hasExplicitTimeout
        ? activeThrottleProfile.hostTimeoutMs
        : hostTimeoutMs;

    const minInterval =
      cadenceMode === 'relaxed' ? relaxedIntervalMs : adaptiveNormalInterval;
    if (!force && nowMs - lastBroadcastSentAt < minInterval) {
      return null;
    }

    const shouldForceFull =
      forceNextKeyframe ||
      !encoderBaseline ||
      broadcastsSinceKeyframe >= adaptiveKeyframeEveryN;

    const nextSeq = seq + 1;
    const encoded = encodeMonsterSnapshot({
      monsters: worldState.monsters || [],
      respawnQueue: worldState.respawnQueue || [],
      spawnZones: worldState.spawnZones || [],
      bossKillGauge: worldState.bossKillGauge || 0,
      mapId,
      hostId: selfId,
      epoch,
      seq: nextSeq,
      ts: nowMs,
      prevBaseline: encoderBaseline,
      forceFull: shouldForceFull,
      activePlayerPositions,
      aoiRadiusTiles
    });

    // 변경점이 전혀 없는 정적 상태에서는 하트비트 유지 간격(idleHeartbeatIntervalMs / relaxedIntervalMs)마다만 송신
    const heartbeatKeepAliveInterval =
      cadenceMode === 'relaxed'
        ? relaxedIntervalMs
        : Math.max(
            minInterval,
            Math.min(adaptiveIdleInterval, Math.floor(adaptiveTimeoutMs * 0.45))
          );

    if (
      !force &&
      !encoded.isFull &&
      !encoded.hasChanges &&
      nowMs - lastBroadcastSentAt < heartbeatKeepAliveInterval
    ) {
      return null;
    }

    seq = nextSeq;
    encoderBaseline = encoded.nextBaseline;
    lastBroadcastSentAt = nowMs;
    lastHostBroadcastAt = nowMs;
    forceNextKeyframe = false;
    broadcastsSinceKeyframe = encoded.isFull ? 0 : broadcastsSinceKeyframe + 1;

    // 자기 자신이 호스트일 때도 최신 스냅샷 캐시를 동기화해 재승계/검증 일관성 보장
    const appliedSelf = applyMonsterSnapshot(sharedState, encoded.packet);
    if (appliedSelf.applied) {
      sharedState = appliedSelf.state;
    }

    return encoded;
  }

  function receiveSnapshot(packet, nowMs = Date.now()) {
    if (effectiveMode !== 'shared') {
      return { accepted: false, reason: 'MODE_NOT_SHARED' };
    }
    if (!packet || packet.type !== 'monster_snapshot') {
      return { accepted: false, reason: 'INVALID_TYPE' };
    }
    const pktMap = normalizeMapChannelId(packet.map || '');
    if (mapId && pktMap !== mapId) {
      return { accepted: false, reason: 'MAP_MISMATCH' };
    }
    const senderHost = String(packet.host || '').trim();
    if (!senderHost || senderHost === selfId) {
      return { accepted: false, reason: 'SELF_OR_EMPTY_HOST' };
    }

    const pktEpoch = Math.max(1, Math.floor(Number(packet.ep) || 1));
    if (currentHostId === selfId && pktEpoch < epoch) {
      return { accepted: false, reason: 'STALE_EPOCH_WHILE_HOST' };
    }
    if (currentHostId === selfId && pktEpoch === epoch && senderHost > selfId) {
      return { accepted: false, reason: 'TIE_WON_BY_SELF' };
    }

    const res = applyMonsterSnapshot(sharedState, packet);
    if (!res.applied) {
      return { accepted: false, reason: res.reason, needsKeyframe: res.needsKeyframe };
    }

    sharedState = res.state;
    hasReceivedRemoteSnapshot = true;
    epoch = Math.max(epoch, pktEpoch);
    lastHostBroadcastAt = nowMs;
    stalledHostMap.delete(senderHost);
    if (currentHostId !== senderHost && pktEpoch >= epoch) {
      currentHostId = senderHost;
      hostSinceMs = nowMs;
      encoderBaseline = null;
    }

    return {
      accepted: true,
      isFull: packet.k === SNAPSHOT_KIND_FULL || packet.k === 'full',
      needsKeyframe: res.needsKeyframe,
      snapshot: snapshotStateToArrays(sharedState),
      state: sharedState
    };
  }

  function buildHostStatePacket(nowMs = Date.now(), reason = 'activity_change') {
    return {
      type: 'monster_host_state',
      characterId: selfId,
      map: mapId,
      visibilityState: selfVisibilityState,
      powerSave: selfPowerSave,
      joinedAt: selfJoinedAt || nowMs,
      epoch,
      reason,
      ts: nowMs
    };
  }

  function getSharedSnapshotArrays(nowMs = null) {
    return snapshotStateToArrays(sharedState, nowMs);
  }

  function getStatus() {
    const isHost = Boolean(effectiveMode === 'shared' && selfId && currentHostId === selfId);
    return {
      selfId,
      mapId,
      mode: effectiveMode,
      role:
        effectiveMode === 'safe'
          ? 'safe'
          : effectiveMode === 'local'
            ? 'local'
            : isHost
              ? 'host'
              : 'follower',
      isHost,
      currentHostId,
      epoch,
      seq,
      selfJoinedAt,
      visibilityState: selfVisibilityState,
      powerSave: selfPowerSave,
      hasReceivedRemoteSnapshot,
      lastHostBroadcastAt,
      activePlayerCount,
      throttleTier: activeThrottleProfile.id,
      hostDeltaIntervalMs: activeThrottleProfile.hostDeltaIntervalMs,
      hitBatchIntervalMs: activeThrottleProfile.hitBatchIntervalMs,
      interpDurationSec: activeThrottleProfile.interpDurationSec
    };
  }

  return {
    resetMapState,
    syncMapMode,
    setSelfActivity,
    onPeerHostState,
    onPeerLeft,
    requestFullKeyframe,
    evaluate,
    buildBroadcastIfDue,
    receiveSnapshot,
    buildHostStatePacket,
    getSharedSnapshotArrays,
    getStatus
  };
}
