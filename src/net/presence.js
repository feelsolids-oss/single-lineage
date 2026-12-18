/* ==========================================================================
   presence.js - 발트라 연대기 방 동시 접속자 추적기
   - character_id 기준 중복 제거, 탭 종료(pagehide) 즉시 퇴장(<= 3초 제거)
   - 30초 무응답 유령 캐릭터 자동 제거(pruneStale) 및 재연결 자동 재등록
   ========================================================================== */

import { NET_CONFIG } from './netConfig.js';
import { RealtimeClient } from './realtime.js';

export function createPresenceManager(rtClient = RealtimeClient) {
  const changeListeners = new Set();
  const peers = new Map();
  const recentlyLeft = new Map();

  let attached = false;
  let roomCode = '';
  let selfId = '';
  let selfProfile = null;
  let pruneTimer = null;
  let unsubscribers = [];
  let pageHideHandler = null;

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
    return {
      character_id: cid,
      name: String(raw?.name ?? ''),
      classId: String(raw?.classId ?? raw?.class_id ?? 'knight'),
      level: Number(raw?.level || 1),
      map: String(raw?.map ?? raw?.mapId ?? 'whisper_isle'),
      x: Number.isFinite(Number(raw?.x)) ? Number(raw.x) : 13,
      y: Number.isFinite(Number(raw?.y)) ? Number(raw.y) : 15,
      dir: raw?.dir ?? 1,
      anim: String(raw?.anim ?? 'idle'),
      polyId: raw?.polyId ?? null,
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
          lastSeenAt: Math.max(cur.lastSeenAt, nowMs)
        };
        peers.set(cid, merged);
        if (
          cur.name !== merged.name ||
          cur.level !== merged.level ||
          cur.map !== merged.map ||
          cur.polyId !== merged.polyId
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

    const leftTs = recentlyLeft.get(cid);
    const packetTs = Number(patch?.ts || nowMs);
    if (leftTs !== undefined) {
      if (packetTs <= leftTs) return false;
      recentlyLeft.delete(cid);
    }

    const existing = peers.get(cid);
    const isNew = !existing;
    const next = {
      character_id: cid,
      name: patch.name ?? existing?.name ?? '',
      classId: patch.classId ?? existing?.classId ?? 'knight',
      level: Number(patch.level ?? existing?.level ?? 1),
      map: String(patch.map ?? existing?.map ?? 'whisper_isle'),
      x: Number.isFinite(Number(patch.x)) ? Number(patch.x) : (existing?.x ?? 13),
      y: Number.isFinite(Number(patch.y)) ? Number(patch.y) : (existing?.y ?? 15),
      dir: patch.dir ?? existing?.dir ?? 1,
      anim: String(patch.anim ?? existing?.anim ?? 'idle'),
      polyId: patch.polyId !== undefined ? patch.polyId : (existing?.polyId ?? null),
      ts: packetTs,
      lastSeenAt: nowMs
    };

    peers.set(cid, next);
    if (isNew || existing.map !== next.map || existing.level !== next.level || existing.polyId !== next.polyId) {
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

  function pruneStale(nowMs = Date.now()) {
    const removed = [];
    for (const [cid, peer] of peers.entries()) {
      if (cid === selfId) continue;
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

  function attach({ roomCode: nextRoom, characterId, initialProfile = {} } = {}) {
    detach();
    if (!characterId) return false;

    attached = true;
    roomCode = String(nextRoom || '1234');
    selfId = String(characterId);
    const now = Date.now();
    selfProfile = normalizeMeta(
      {
        character_id: selfId,
        ...initialProfile,
        ts: now
      },
      selfId,
      now
    );

    unsubscribers.push(
      rtClient.on('presence_sync', () => syncFromRealtimePresence()),
      rtClient.on('presence_join', () => syncFromRealtimePresence()),
      rtClient.on('presence_leave', () => syncFromRealtimePresence()),
      rtClient.on('move', (payload) => {
        if (payload?.id) {
          touchPeer(payload.id, payload);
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

    rtClient.trackPresence({ ...selfProfile });
    notifyChange();
    return true;
  }

  async function updateState(partialProfile = {}) {
    if (!attached || !selfProfile) return false;
    const now = Date.now();
    selfProfile = {
      ...selfProfile,
      ...partialProfile,
      character_id: selfId,
      ts: now,
      lastSeenAt: now
    };
    const ok = await rtClient.trackPresence({ ...selfProfile });
    notifyChange();
    return ok;
  }

  function getOnlineList(nowMs = Date.now()) {
    if (!attached) return [];
    const byId = new Map();
    if (selfProfile && selfId) {
      byId.set(selfId, { ...selfProfile, isSelf: true });
    }
    for (const [cid, peer] of peers.entries()) {
      if (cid === selfId) continue;
      if (nowMs - peer.lastSeenAt > NET_CONFIG.PRESENCE_STALE_MS) continue;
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

    if (pageHideHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', pageHideHandler);
      pageHideHandler = null;
    }

    peers.clear();
    recentlyLeft.clear();
    roomCode = '';
    selfId = '';
    selfProfile = null;
  }

  return {
    attach,
    detach,
    updateState,
    touchPeer,
    markPeerLeft,
    pruneStale,
    getOnlineList,
    getOnlineCount,
    onChange,
    getRoomCode: () => roomCode
  };
}

export const PresenceManager = createPresenceManager(RealtimeClient);
