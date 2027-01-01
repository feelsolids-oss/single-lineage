/* ==========================================================================
   presence.js - 발트라 연대기 맵 단위 동시 접속자(Presence) 추적기
   - 현재 mapId 기준 원격 캐릭터 격리, 맵 전환 핸드오프 시 이전 맵 유저 목록 즉시 초기화
   - character_id 기준 중복 제거, 탭 종료(pagehide) 즉시 퇴장, 30초 무응답 유령 자동 제거
   ========================================================================== */

import { NET_CONFIG, DEFAULT_MAP_ID, normalizeMapChannelId } from './netConfig.js';
import { RealtimeClient } from './realtime.js';
import {
  encodeAlignmentPresenceCode,
  decodeAlignmentPresenceGrade
} from '../core/alignment.js';
import {
  isValidTacticalFormId,
  normalizeHasteTier
} from '../core/tacticalForms.js';

export const PRESENCE_TRACK_MIN_INTERVAL_MS = 5000;

export function createPresenceManager(rtClient = RealtimeClient) {
  const changeListeners = new Set();
  const peers = new Map();
  const recentlyLeft = new Map();

  let attached = false;
  let roomCode = '';
  let currentMapId = '';
  let selfId = '';
  let selfMapJoinedAt = 0;
  let selfProfile = null;
  let pruneTimer = null;
  let trailingTrackTimer = null;
  let unsubscribers = [];
  let pageHideHandler = null;
  let lastPresenceTrackAt = 0;

  function clearTrailingTrackTimer() {
    if (trailingTrackTimer) {
      clearTimeout(trailingTrackTimer);
      trailingTrackTimer = null;
    }
  }

  function notifyChange() {
    const list = getOnlineList();
    for (const fn of changeListeners) {
      try {
        fn(list);
      } catch (_) {}
    }
  }

  function normalizeMeta(raw, fallbackId = '', nowMs = Date.now()) {
    const cid = String(raw?.character_id ?? raw?.id ?? fallbackId ?? '').trim();
    if (!cid) return null;
    const normMap = normalizeMapChannelId(
      raw?.map ?? raw?.mapId ?? currentMapId ?? DEFAULT_MAP_ID
    );
    const rawAlign = raw?.align ?? raw?.alignmentGrade ?? raw?.alignment;
    const alignCode =
      rawAlign !== undefined && rawAlign !== null
        ? encodeAlignmentPresenceCode(decodeAlignmentPresenceGrade(rawAlign))
        : 'NE';
    const rawComp = typeof raw?.companionId === 'string' ? raw.companionId.trim() : '';
    const companionId = rawComp && /^[a-z0-9_]+$/.test(rawComp) ? rawComp : null;
    const isSanctuaryHolder = Boolean(raw?.isSanctuaryHolder ?? raw?.sanctuaryHolder);
    const formId = isValidTacticalFormId(raw?.formId) ? raw.formId.trim() : null;
    const hasteTier = normalizeHasteTier(raw?.hasteTier);
    const weaponEnchant = Math.max(0, Math.min(30, Math.floor(Number(raw?.weaponEnchant) || 0)));
    return {
      character_id: cid,
      name: String(raw?.name ?? ''),
      classId: String(raw?.classId ?? raw?.class_id ?? 'knight'),
      level: Number(raw?.level || 1),
      map: normMap,
      x: Number.isFinite(Number(raw?.x)) ? Number(raw.x) : 13,
      y: Number.isFinite(Number(raw?.y)) ? Number(raw.y) : 15,
      dir: raw?.dir ?? 1,
      anim: String(raw?.anim ?? 'idle'),
      polyId: raw?.polyId ?? null,
      formId,
      hasteTier,
      weaponEnchant,
      align: alignCode,
      companionId,
      isSanctuaryHolder,
      visibilityState: raw?.visibilityState === 'hidden' ? 'hidden' : 'visible',
      powerSave: Boolean(raw?.powerSave),
      joinedAt: Number.isFinite(Number(raw?.joinedAt))
        ? Number(raw.joinedAt)
        : Number(raw?.ts || nowMs),
      ts: Number(raw?.ts || nowMs),
      lastSeenAt: nowMs
    };
  }

  function syncFromRealtimePresence(nowMs = Date.now()) {
    if (!attached) return;
    const rawState = rtClient.getPresenceState() || {};
    const latestByChar = new Map();

    for (const [key, metas] of Object.entries(rawState)) {
      if (!Array.isArray(metas)) continue;
      for (const meta of metas) {
        const norm = normalizeMeta(meta, key, nowMs);
        if (!norm || norm.character_id === selfId) continue;
        if (currentMapId && norm.map !== currentMapId) continue;

        const leftTs = recentlyLeft.get(norm.character_id);
        if (leftTs !== undefined && norm.ts <= leftTs + 500) {
          continue;
        }
        if (leftTs !== undefined && norm.ts > leftTs + 500) {
          recentlyLeft.delete(norm.character_id);
        }

        const prev = latestByChar.get(norm.character_id);
        if (!prev || norm.ts >= prev.ts) {
          latestByChar.set(norm.character_id, norm);
        }
      }
    }

    let changed = false;

    for (const existingId of Array.from(peers.keys())) {
      if (!latestByChar.has(existingId)) {
        peers.delete(existingId);
        changed = true;
      }
    }

    for (const [cid, fresh] of latestByChar.entries()) {
      const cur = peers.get(cid);
      if (!cur) {
        peers.set(cid, fresh);
        changed = true;
      } else {
        const merged = {
          ...cur,
          ...fresh,
          x: Number.isFinite(fresh.x) ? fresh.x : cur.x,
          y: Number.isFinite(fresh.y) ? fresh.y : cur.y,
          joinedAt: Number.isFinite(Number(fresh.joinedAt))
            ? Math.min(cur.joinedAt ?? fresh.joinedAt, fresh.joinedAt)
            : cur.joinedAt ?? fresh.ts,
          lastSeenAt: Math.max(cur.lastSeenAt, nowMs)
        };
        peers.set(cid, merged);
        if (
          cur.name !== merged.name ||
          cur.level !== merged.level ||
          cur.map !== merged.map ||
          cur.polyId !== merged.polyId ||
          cur.formId !== merged.formId ||
          cur.hasteTier !== merged.hasteTier ||
          cur.weaponEnchant !== merged.weaponEnchant ||
          cur.align !== merged.align ||
          cur.companionId !== merged.companionId ||
          cur.isSanctuaryHolder !== merged.isSanctuaryHolder ||
          cur.visibilityState !== merged.visibilityState ||
          cur.powerSave !== merged.powerSave
        ) {
          changed = true;
        }
      }
    }

    if (changed) {
      notifyChange();
    }
  }

  function touchPeer(characterId, patch = {}, nowMs = Date.now()) {
    const cid = String(characterId ?? '').trim();
    if (!cid || cid === selfId) return false;

    const existing = peers.get(cid);
    const patchMap = normalizeMapChannelId(
      patch?.map ?? patch?.mapId ?? existing?.map ?? currentMapId ?? DEFAULT_MAP_ID
    );
    if (attached && currentMapId && patchMap !== currentMapId) {
      return false;
    }

    const leftTs = recentlyLeft.get(cid);
    const packetTs = Number(patch?.ts || nowMs);
    if (leftTs !== undefined) {
      if (packetTs <= leftTs) return false;
      recentlyLeft.delete(cid);
    }

    const isNew = !existing;
    const explicitJoined = Number(patch?.joinedAt);
    const resolvedJoinedAt = Number.isFinite(explicitJoined)
      ? existing
        ? Math.min(existing.joinedAt ?? explicitJoined, explicitJoined)
        : explicitJoined
      : existing?.joinedAt ?? packetTs;
    const next = {
      character_id: cid,
      name: patch.name ?? existing?.name ?? '',
      classId: patch.classId ?? patch.class_id ?? existing?.classId ?? 'knight',
      level: Number(patch.level ?? existing?.level ?? 1),
      map: patchMap,
      x: Number.isFinite(Number(patch.x)) ? Number(patch.x) : (existing?.x ?? 13),
      y: Number.isFinite(Number(patch.y)) ? Number(patch.y) : (existing?.y ?? 15),
      dir: patch.dir ?? existing?.dir ?? 1,
      anim: String(patch.anim ?? existing?.anim ?? 'idle'),
      polyId: patch.polyId !== undefined ? patch.polyId : (existing?.polyId ?? null),
      formId:
        patch.formId !== undefined
          ? isValidTacticalFormId(patch.formId)
            ? patch.formId.trim()
            : null
          : (existing?.formId ?? null),
      hasteTier:
        patch.hasteTier !== undefined
          ? normalizeHasteTier(patch.hasteTier)
          : normalizeHasteTier(existing?.hasteTier),
      weaponEnchant:
        patch.weaponEnchant !== undefined
          ? Math.max(0, Math.min(30, Math.floor(Number(patch.weaponEnchant) || 0)))
          : Math.max(0, Math.min(30, Math.floor(Number(existing?.weaponEnchant) || 0))),
      align:
        patch.align !== undefined || patch.alignment !== undefined
          ? encodeAlignmentPresenceCode(
              decodeAlignmentPresenceGrade(patch.align ?? patch.alignment)
            )
          : (existing?.align ?? 'NE'),
      companionId:
        patch.companionId !== undefined
          ? typeof patch.companionId === 'string' && /^[a-z0-9_]+$/.test(patch.companionId.trim())
            ? patch.companionId.trim()
            : null
          : (existing?.companionId ?? null),
      isSanctuaryHolder:
        patch.isSanctuaryHolder !== undefined
          ? Boolean(patch.isSanctuaryHolder)
          : patch.sanctuaryHolder !== undefined
            ? Boolean(patch.sanctuaryHolder)
            : Boolean(existing?.isSanctuaryHolder),
      visibilityState:
        patch.visibilityState !== undefined
          ? patch.visibilityState === 'hidden'
            ? 'hidden'
            : 'visible'
          : (existing?.visibilityState ?? 'visible'),
      powerSave:
        patch.powerSave !== undefined
          ? Boolean(patch.powerSave)
          : Boolean(existing?.powerSave),
      joinedAt: resolvedJoinedAt,
      ts: packetTs,
      lastSeenAt: nowMs
    };

    peers.set(cid, next);
    if (
      isNew ||
      existing.map !== next.map ||
      existing.level !== next.level ||
      existing.polyId !== next.polyId ||
      existing.formId !== next.formId ||
      existing.hasteTier !== next.hasteTier ||
      existing.weaponEnchant !== next.weaponEnchant ||
      existing.align !== next.align ||
      existing.companionId !== next.companionId ||
      existing.isSanctuaryHolder !== next.isSanctuaryHolder ||
      existing.visibilityState !== next.visibilityState ||
      existing.powerSave !== next.powerSave
    ) {
      notifyChange();
    }
    return true;
  }

  function markPeerLeft(characterId, nowMs = Date.now()) {
    const cid = String(characterId ?? '').trim();
    if (!cid || cid === selfId) return false;
    recentlyLeft.set(cid, nowMs);
    const existed = peers.delete(cid);
    if (existed) {
      notifyChange();
    }
    return existed;
  }

  function getLivePresenceIds() {
    const rawState = rtClient.getPresenceState?.() || {};
    const liveIds = new Set();
    for (const [key, metas] of Object.entries(rawState)) {
      if (!Array.isArray(metas) || metas.length === 0) continue;
      for (const meta of metas) {
        const cid = String(meta?.character_id ?? meta?.id ?? key ?? '').trim();
        if (!cid || cid === selfId) continue;
        const normMap = normalizeMapChannelId(
          meta?.map ?? meta?.mapId ?? currentMapId ?? DEFAULT_MAP_ID
        );
        if (currentMapId && normMap !== currentMapId) continue;
        liveIds.add(cid);
      }
    }
    return liveIds;
  }

  function pruneStale(nowMs = Date.now()) {
    const liveIds = attached ? getLivePresenceIds() : new Set();
    const removed = [];
    for (const [cid, peer] of peers.entries()) {
      if (cid === selfId) continue;
      if (currentMapId && peer.map !== currentMapId) {
        peers.delete(cid);
        removed.push(cid);
        continue;
      }
      if (liveIds.has(cid)) {
        peer.lastSeenAt = Math.max(peer.lastSeenAt, nowMs);
        continue;
      }
      if (nowMs - peer.lastSeenAt > NET_CONFIG.PRESENCE_STALE_MS) {
        peers.delete(cid);
        removed.push(cid);
      }
    }
    for (const [cid, leftAt] of recentlyLeft.entries()) {
      if (nowMs - leftAt > NET_CONFIG.PRESENCE_STALE_MS) {
        recentlyLeft.delete(cid);
      }
    }
    if (removed.length > 0) {
      notifyChange();
    }
    return removed;
  }

  function beginMapHandoff(nextMapId, partialProfile = null) {
    if (!attached) return false;
    const targetMap = normalizeMapChannelId(nextMapId || currentMapId || DEFAULT_MAP_ID);
    const hadPeers = peers.size > 0;
    const mapChanged = currentMapId !== targetMap;

    peers.clear();
    recentlyLeft.clear();
    currentMapId = targetMap;

    const now = Date.now();
    if (mapChanged || !selfMapJoinedAt) {
      selfMapJoinedAt = Number.isFinite(Number(partialProfile?.joinedAt))
        ? Number(partialProfile.joinedAt)
        : now;
    }
    if (selfProfile) {
      selfProfile = {
        ...selfProfile,
        ...(partialProfile && typeof partialProfile === 'object' ? partialProfile : {}),
        character_id: selfId,
        map: targetMap,
        joinedAt: selfMapJoinedAt,
        ts: now,
        lastSeenAt: now
      };
    }

    if (hadPeers || mapChanged || partialProfile) {
      notifyChange();
    }
    return true;
  }

  function completeMapHandoff(nextMapId, partialProfile = null) {
    if (!attached) return false;
    const targetMap = normalizeMapChannelId(nextMapId || currentMapId || DEFAULT_MAP_ID);
    if (currentMapId && targetMap !== currentMapId) {
      return false;
    }
    currentMapId = targetMap;

    const now = Date.now();
    if (selfProfile && partialProfile && typeof partialProfile === 'object') {
      selfProfile = {
        ...selfProfile,
        ...partialProfile,
        character_id: selfId,
        map: targetMap,
        ts: now,
        lastSeenAt: now
      };
    }

    syncFromRealtimePresence(now);
    notifyChange();
    return true;
  }

  function attach({ roomCode: nextRoom, mapId: nextMap, characterId, initialProfile = {} } = {}) {
    detach();
    if (!characterId) return false;

    attached = true;
    roomCode = String(nextRoom || '1234');
    selfId = String(characterId);
    currentMapId = normalizeMapChannelId(
      nextMap ??
        initialProfile?.map ??
        initialProfile?.mapId ??
        rtClient.getCurrentMapId?.() ??
        DEFAULT_MAP_ID
    );
    const now = Date.now();
    selfMapJoinedAt = Number.isFinite(Number(initialProfile?.joinedAt))
      ? Number(initialProfile.joinedAt)
      : now;
    selfProfile = normalizeMeta(
      {
        character_id: selfId,
        ...initialProfile,
        map: currentMapId,
        joinedAt: selfMapJoinedAt,
        ts: now
      },
      selfId,
      now
    );

    unsubscribers.push(
      rtClient.on('map_leaving', (ev) => {
        if (ev?.toMapId) {
          beginMapHandoff(ev.toMapId);
        }
      }),
      rtClient.on('map_joined', (ev) => {
        if (ev?.mapId) {
          completeMapHandoff(ev.mapId);
        }
      }),
      rtClient.on('presence_sync', () => syncFromRealtimePresence()),
      rtClient.on('presence_join', () => syncFromRealtimePresence()),
      rtClient.on('presence_leave', () => syncFromRealtimePresence()),
      rtClient.on('move', (payload) => {
        const pid = payload?.id ?? payload?.character_id;
        if (pid) {
          touchPeer(pid, payload);
        }
      }),
      rtClient.on('combat', (payload) => {
        if (payload?.type === 'player_leave' && payload.character_id) {
          markPeerLeft(payload.character_id, Number(payload.ts || Date.now()));
        }
      }),
      rtClient.on('state', (payload) => {
        if (payload?.type === 'player_leave' && payload.character_id) {
          markPeerLeft(payload.character_id, Number(payload.ts || Date.now()));
        }
      }),
      rtClient.on('reconnect', () => {
        if (attached && selfProfile) {
          selfProfile.ts = Date.now();
          selfProfile.map = currentMapId;
          rtClient.trackPresence({ ...selfProfile });
        }
      })
    );

    syncFromRealtimePresence(now);

    pruneTimer = setInterval(() => {
      pruneStale();
    }, 5000);
    if (pruneTimer && typeof pruneTimer.unref === 'function') {
      pruneTimer.unref();
    }

    if (typeof window !== 'undefined') {
      pageHideHandler = () => {
        rtClient.disconnectRoom();
      };
      window.addEventListener('pagehide', pageHideHandler);
    }

    lastPresenceTrackAt = Date.now();
    rtClient.trackPresence({ ...selfProfile });
    notifyChange();
    return true;
  }

  async function updateState(partialProfile = {}, opts = null) {
    if (!attached || !selfProfile) return false;
    const now = Date.now();
    const nextMap =
      partialProfile?.map || partialProfile?.mapId
        ? normalizeMapChannelId(partialProfile.map ?? partialProfile.mapId)
        : currentMapId;

    const mapChanged = Boolean(nextMap && currentMapId && nextMap !== currentMapId);
    if (mapChanged) {
      beginMapHandoff(nextMap, partialProfile);
    } else {
      selfProfile = {
        ...selfProfile,
        ...partialProfile,
        character_id: selfId,
        map: currentMapId,
        joinedAt: selfMapJoinedAt || selfProfile.joinedAt || now,
        ts: now,
        lastSeenAt: now
      };
    }

    const forceTrack = Boolean(opts?.force === true || mapChanged);
    if (!forceTrack && lastPresenceTrackAt > 0 && now - lastPresenceTrackAt < PRESENCE_TRACK_MIN_INTERVAL_MS) {
      if (!trailingTrackTimer) {
        const waitMs = Math.max(50, PRESENCE_TRACK_MIN_INTERVAL_MS - (now - lastPresenceTrackAt));
        trailingTrackTimer = setTimeout(() => {
          trailingTrackTimer = null;
          if (!attached || !selfProfile) return;
          lastPresenceTrackAt = Date.now();
          selfProfile.ts = lastPresenceTrackAt;
          Promise.resolve(rtClient.trackPresence({ ...selfProfile })).catch(() => {});
        }, waitMs);
        if (trailingTrackTimer && typeof trailingTrackTimer.unref === 'function') {
          trailingTrackTimer.unref();
        }
      }
      notifyChange();
      return true;
    }

    clearTrailingTrackTimer();
    lastPresenceTrackAt = now;
    const ok = await rtClient.trackPresence({ ...selfProfile });
    notifyChange();
    return ok;
  }

  async function switchMap(nextMapId, partialProfile = {}) {
    if (!attached) return { ok: false, code: 'NOT_ATTACHED' };
    const targetMap = normalizeMapChannelId(nextMapId || DEFAULT_MAP_ID);
    beginMapHandoff(targetMap, partialProfile);
    if (typeof rtClient.switchMap === 'function') {
      const res = await rtClient.switchMap(targetMap, selfProfile || partialProfile);
      if (res?.ok) {
        completeMapHandoff(targetMap);
      }
      return res;
    }
    completeMapHandoff(targetMap);
    return { ok: true, mapId: targetMap };
  }

  function getOnlineList(nowMs = Date.now()) {
    if (!attached) return [];
    const liveIds = getLivePresenceIds();
    const byId = new Map();
    if (selfProfile && selfId) {
      byId.set(selfId, { ...selfProfile, map: currentMapId, isSelf: true });
    }
    for (const [cid, peer] of peers.entries()) {
      if (cid === selfId) continue;
      if (currentMapId && peer.map !== currentMapId) continue;
      if (!liveIds.has(cid) && nowMs - peer.lastSeenAt > NET_CONFIG.PRESENCE_STALE_MS) continue;
      byId.set(cid, { ...peer, isSelf: false });
    }
    return Array.from(byId.values());
  }

  function getOnlineCount(nowMs = Date.now()) {
    return getOnlineList(nowMs).length;
  }

  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    changeListeners.add(listener);
    return () => {
      changeListeners.delete(listener);
    };
  }

  function detach() {
    attached = false;
    for (const off of unsubscribers) {
      try {
        off();
      } catch (_) {}
    }
    unsubscribers = [];

    if (pruneTimer) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }
    clearTrailingTrackTimer();

    if (pageHideHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', pageHideHandler);
      pageHideHandler = null;
    }

    peers.clear();
    recentlyLeft.clear();
    roomCode = '';
    currentMapId = '';
    selfId = '';
    selfMapJoinedAt = 0;
    selfProfile = null;
  }

  return {
    attach,
    detach,
    beginMapHandoff,
    completeMapHandoff,
    switchMap,
    updateState,
    touchPeer,
    markPeerLeft,
    pruneStale,
    getOnlineList,
    getOnlineCount,
    onChange,
    getRoomCode: () => roomCode,
    getMapId: () => currentMapId
  };
}

export const PresenceManager = createPresenceManager(RealtimeClient);
