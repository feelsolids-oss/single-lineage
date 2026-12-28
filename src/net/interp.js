/* ==========================================================================
   interp.js - 발트라 연대기 120ms 지연 선형 보간 및 장거리·맵전환 스냅 버퍼
   - DOM / 브라우저 전역 / 네트워크 의존 0건 (순수 ESM 모듈)
   ========================================================================== */

import { NET_CONFIG, resolveAdaptiveThrottleProfile } from './netConfig.js';

export function createInterpBuffer(options = {}) {
  let interpDelayMs = Number(options.interpDelayMs ?? NET_CONFIG.INTERP_DELAY_MS);
  let idleDecayMs = Number(options.idleDecayMs ?? 450);
  let densityTier = 'low';
  const snapDistanceTiles = Number(options.snapDistanceTiles ?? NET_CONFIG.SNAP_DISTANCE_TILES);
  const staleMs = Number(options.staleMs ?? NET_CONFIG.PRESENCE_STALE_MS);
  const maxSnapshots = Math.max(2, Number(options.maxSnapshots ?? 12));

  const entities = new Map();

  function setInterpWindow({ interpDelayMs: nextDelay, idleDecayMs: nextDecay, tier } = {}) {
    if (Number.isFinite(Number(nextDelay))) {
      interpDelayMs = Math.max(60, Math.min(600, Number(nextDelay)));
    }
    if (Number.isFinite(Number(nextDecay))) {
      idleDecayMs = Math.max(250, Math.min(1500, Number(nextDecay)));
    }
    if (typeof tier === 'string' && tier) {
      densityTier = tier;
    }
    return { interpDelayMs, idleDecayMs, tier: densityTier };
  }

  function setDensity(playerCount = 1) {
    const profile = resolveAdaptiveThrottleProfile(playerCount);
    return setInterpWindow({
      interpDelayMs: profile.interpDelayMs,
      idleDecayMs: profile.idleDecayMs,
      tier: profile.id
    });
  }

  function getInterpWindow() {
    return { interpDelayMs, idleDecayMs, tier: densityTier };
  }

  function cloneOut(snap, overrides = {}) {
    const out = {
      x: snap.x,
      y: snap.y,
      t: snap.t,
      map: snap.map,
      dir: snap.dir,
      anim: snap.anim,
      name: snap.name,
      classId: snap.classId,
      polyId: snap.polyId,
      level: snap.level,
      snapped: Boolean(snap.snapped),
      ...overrides
    };
    if (snap.hp !== undefined) out.hp = snap.hp;
    if (snap.maxHp !== undefined) out.maxHp = snap.maxHp;
    return out;
  }

  function pushSnapshot(entityId, snapshot, recvNowMs, opts = {}) {
    const id = entityId !== null && entityId !== undefined ? String(entityId).trim() : '';
    if (!id || !snapshot) return false;

    const x = Number(snapshot.x);
    const y = Number(snapshot.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;

    const rawT =
      typeof recvNowMs === 'number' && Number.isFinite(recvNowMs)
        ? recvNowMs
        : typeof snapshot.ts === 'number' && Number.isFinite(snapshot.ts)
          ? snapshot.ts
          : typeof snapshot.t === 'number' && Number.isFinite(snapshot.t)
            ? snapshot.t
            : Date.now();

    const entry = entities.get(id);
    const last = entry && entry.snapshots.length > 0
      ? entry.snapshots[entry.snapshots.length - 1]
      : null;

    const nextMap = String(snapshot.map ?? snapshot.mapId ?? (last ? last.map : ''));
    const nextSnap = {
      x,
      y,
      t: rawT,
      map: nextMap,
      dir: snapshot.dir ?? (last ? last.dir : 1),
      anim: String(snapshot.anim ?? snapshot.pose ?? 'idle'),
      name: snapshot.name ?? (last ? last.name : ''),
      classId: snapshot.classId ?? (last ? last.classId : 'knight'),
      polyId: snapshot.polyId !== undefined ? snapshot.polyId : (last ? last.polyId : null),
      level: Number(snapshot.level ?? (last ? last.level : 1)),
      snapped: false
    };
    if (snapshot.hp !== undefined) nextSnap.hp = Number(snapshot.hp);
    else if (last && last.hp !== undefined) nextSnap.hp = last.hp;
    if (snapshot.maxHp !== undefined) nextSnap.maxHp = Number(snapshot.maxHp);
    else if (last && last.maxHp !== undefined) nextSnap.maxHp = last.maxHp;

    const forceSnap = Boolean(
      opts?.forceSnap || snapshot?.snap === true || snapshot?.reason === 'leap'
    );
    const shouldSnap =
      forceSnap ||
      !last ||
      nextSnap.map !== last.map ||
      Math.hypot(x - last.x, y - last.y) >= snapDistanceTiles;

    if (shouldSnap) {
      nextSnap.snapped = true;
      entities.set(id, {
        snapshots: [nextSnap],
        lastUpdatedAt: rawT
      });
      return true;
    }

    nextSnap.t = Math.max(rawT, last.t);
    entry.snapshots.push(nextSnap);
    while (entry.snapshots.length > maxSnapshots) {
      entry.snapshots.shift();
    }
    entry.lastUpdatedAt = nextSnap.t;
    return true;
  }

  function sample(entityId, nowMs = Date.now()) {
    const id = entityId !== null && entityId !== undefined ? String(entityId).trim() : '';
    const entry = entities.get(id);
    if (!entry || entry.snapshots.length === 0) return null;

    const snaps = entry.snapshots;
    const first = snaps[0];
    const last = snaps[snaps.length - 1];
    const targetT = Number(nowMs) - interpDelayMs;

    const isTransientPose = (anim) =>
      anim === 'walk' || anim === 'attack' || anim === 'cast';

    if (snaps.length === 1 || targetT <= first.t) {
      const singleDecay =
        snaps.length === 1 &&
        Number(nowMs) - first.t > idleDecayMs &&
        isTransientPose(first.anim);
      return cloneOut(first, singleDecay ? { anim: 'idle' } : undefined);
    }

    if (targetT >= last.t) {
      const idleDecay = Number(nowMs) - last.t > idleDecayMs && isTransientPose(last.anim);
      return cloneOut(last, {
        anim: idleDecay ? 'idle' : last.anim
      });
    }

    for (let i = 0; i < snaps.length - 1; i += 1) {
      const s0 = snaps[i];
      const s1 = snaps[i + 1];
      if (s0.t <= targetT && targetT <= s1.t) {
        const span = s1.t - s0.t;
        const alpha = span <= 0 ? 1 : (targetT - s0.t) / span;
        const interpOut = {
          x: s0.x + (s1.x - s0.x) * alpha,
          y: s0.y + (s1.y - s0.y) * alpha,
          t: targetT,
          map: s1.map,
          dir: s1.dir,
          anim: s1.anim,
          name: s1.name,
          classId: s1.classId,
          polyId: s1.polyId,
          level: s1.level,
          snapped: false
        };
        if (s1.hp !== undefined) interpOut.hp = s1.hp;
        if (s1.maxHp !== undefined) interpOut.maxHp = s1.maxHp;
        return interpOut;
      }
    }

    return cloneOut(last);
  }

  function sampleAll(nowMs = Date.now()) {
    const out = [];
    for (const id of entities.keys()) {
      const s = sample(id, nowMs);
      if (s) {
        out.push({ id, ...s });
      }
    }
    return out;
  }

  function remove(entityId) {
    const id = entityId !== null && entityId !== undefined ? String(entityId).trim() : '';
    return entities.delete(id);
  }

  function clear() {
    entities.clear();
  }

  function size() {
    return entities.size;
  }

  function pruneStale(nowMs = Date.now()) {
    const removed = [];
    for (const [id, entry] of entities.entries()) {
      if (Number(nowMs) - entry.lastUpdatedAt > staleMs) {
        entities.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  return {
    pushSnapshot,
    sample,
    sampleAll,
    setInterpWindow,
    setDensity,
    getInterpWindow,
    remove,
    clear,
    size,
    pruneStale
  };
}
