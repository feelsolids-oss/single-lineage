/* ==========================================================================
   powerSave.js - 화면 꺼짐 방지(Screen Wake Lock) 및 인게임 절전 세션 매니저
   - 자동사냥/절전모드 활성 시 Wake Lock 자동 획득, 모두 해제 시 release()
   - visibilitychange 복귀 시 자동 재획득, 미지원/거부 시 무예외 상태 노출
   - 절전 세션 경과 시간 및 누적 경험치·골드·아이템 드랍 집계
   ========================================================================== */

export function createPowerSaveManager(deps = {}) {
  const getNavigator = () =>
    deps.navigator !== undefined
      ? deps.navigator
      : typeof navigator !== 'undefined'
        ? navigator
        : null;

  const getDocument = () =>
    deps.document !== undefined
      ? deps.document
      : typeof document !== 'undefined'
        ? document
        : null;

  const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now();

  let autoHuntActive = false;
  let powerSaveActive = false;
  let sentinel = null;
  let requestInFlight = false;
  let wakeLockStatus = hasWakeLockSupport() ? 'idle' : 'unsupported';
  let wakeLockReason = null;

  let sessionStats = createEmptyStats();
  const listeners = new Set();
  let visibilityBound = false;
  let visibilityHandler = null;

  function createEmptyStats() {
    return {
      startedAtMs: 0,
      expGained: 0,
      goldGained: 0,
      itemsGained: 0,
      itemCounts: {}
    };
  }

  function hasWakeLockSupport() {
    const nav = getNavigator();
    return Boolean(nav && nav.wakeLock && typeof nav.wakeLock.request === 'function');
  }

  function shouldHoldWakeLock() {
    return autoHuntActive || powerSaveActive;
  }

  function notify() {
    const snap = getSnapshot();
    for (const fn of listeners) {
      try {
        fn(snap);
      } catch (_) {}
    }
  }

  function bindVisibilityListener() {
    if (visibilityBound) return;
    const doc = getDocument();
    if (!doc || typeof doc.addEventListener !== 'function') return;

    visibilityHandler = () => {
      if (doc.visibilityState === 'visible' && shouldHoldWakeLock()) {
        syncWakeLock().catch(() => {});
      }
    };
    doc.addEventListener('visibilitychange', visibilityHandler);
    visibilityBound = true;
  }

  function unbindVisibilityListener() {
    if (!visibilityBound) return;
    const doc = getDocument();
    if (doc && typeof doc.removeEventListener === 'function' && visibilityHandler) {
      doc.removeEventListener('visibilitychange', visibilityHandler);
    }
    visibilityHandler = null;
    visibilityBound = false;
  }

  async function releaseCurrentSentinel() {
    const active = sentinel;
    sentinel = null;
    if (active && !active.released && typeof active.release === 'function') {
      try {
        await active.release();
      } catch (_) {}
    }
  }

  async function syncWakeLock() {
    if (!shouldHoldWakeLock()) {
      await releaseCurrentSentinel();
      wakeLockStatus = hasWakeLockSupport() ? 'idle' : 'unsupported';
      wakeLockReason = null;
      notify();
      return wakeLockStatus;
    }

    if (!hasWakeLockSupport()) {
      wakeLockStatus = 'unsupported';
      wakeLockReason = 'UNSUPPORTED';
      notify();
      return wakeLockStatus;
    }

    if (sentinel && !sentinel.released) {
      wakeLockStatus = 'active';
      wakeLockReason = null;
      notify();
      return wakeLockStatus;
    }

    const doc = getDocument();
    if (doc && doc.visibilityState && doc.visibilityState !== 'visible') {
      wakeLockStatus = 'idle';
      notify();
      return wakeLockStatus;
    }

    if (requestInFlight) {
      return wakeLockStatus;
    }

    requestInFlight = true;
    try {
      const nav = getNavigator();
      const acquired = await nav.wakeLock.request('screen');

      if (!shouldHoldWakeLock()) {
        if (acquired && !acquired.released && typeof acquired.release === 'function') {
          try {
            await acquired.release();
          } catch (_) {}
        }
        sentinel = null;
        wakeLockStatus = 'idle';
        wakeLockReason = null;
        notify();
        return wakeLockStatus;
      }

      sentinel = acquired;
      wakeLockStatus = 'active';
      wakeLockReason = null;

      if (acquired && typeof acquired.addEventListener === 'function') {
        acquired.addEventListener('release', () => {
          if (sentinel === acquired) {
            sentinel = null;
          }
          if (!shouldHoldWakeLock()) {
            wakeLockStatus = hasWakeLockSupport() ? 'idle' : 'unsupported';
          } else if (wakeLockStatus === 'active') {
            wakeLockStatus = 'idle';
          }
          notify();
        });
      }

      notify();
      return wakeLockStatus;
    } catch (err) {
      sentinel = null;
      wakeLockStatus = 'denied';
      wakeLockReason = err?.name || err?.message || 'DENIED';
      notify();
      return wakeLockStatus;
    } finally {
      requestInFlight = false;
    }
  }

  function setAutoHuntActive(active) {
    autoHuntActive = Boolean(active);
    notify();
    return syncWakeLock();
  }

  function enterPowerSave(nowMs = nowFn()) {
    powerSaveActive = true;
    sessionStats = {
      startedAtMs: Number(nowMs) || nowFn(),
      expGained: 0,
      goldGained: 0,
      itemsGained: 0,
      itemCounts: {}
    };
    notify();
    return syncWakeLock();
  }

  function exitPowerSave() {
    powerSaveActive = false;
    sessionStats = createEmptyStats();
    notify();
    return syncWakeLock();
  }

  function recordExpGain(amount) {
    if (!powerSaveActive) return;
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    if (gain <= 0) return;
    sessionStats.expGained += gain;
    notify();
  }

  function recordGoldGain(amount) {
    if (!powerSaveActive) return;
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    if (gain <= 0) return;
    sessionStats.goldGained += gain;
    notify();
  }

  function recordItemGain(itemName, qty = 1) {
    if (!powerSaveActive) return;
    const cleanQty = Math.max(1, Math.floor(Number(qty) || 1));
    const label = String(itemName || '아이템').trim() || '아이템';
    sessionStats.itemsGained += cleanQty;
    sessionStats.itemCounts[label] = (sessionStats.itemCounts[label] || 0) + cleanQty;
    notify();
  }

  function getSnapshot(nowMs = nowFn()) {
    const elapsedMs =
      powerSaveActive && sessionStats.startedAtMs > 0
        ? Math.max(0, Number(nowMs) - sessionStats.startedAtMs)
        : 0;
    const topItems = Object.entries(sessionStats.itemCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([name, count]) => ({ name, count }));

    return {
      autoHuntActive,
      powerSaveActive,
      wakeLockStatus,
      wakeLockReason,
      startedAtMs: sessionStats.startedAtMs,
      elapsedMs,
      expGained: sessionStats.expGained,
      goldGained: sessionStats.goldGained,
      itemsGained: sessionStats.itemsGained,
      topItems
    };
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function destroy() {
    unbindVisibilityListener();
    autoHuntActive = false;
    powerSaveActive = false;
    sessionStats = createEmptyStats();
    return releaseCurrentSentinel();
  }

  bindVisibilityListener();

  return {
    setAutoHuntActive,
    enterPowerSave,
    exitPowerSave,
    syncWakeLock,
    recordExpGain,
    recordGoldGain,
    recordItemGain,
    getSnapshot,
    subscribe,
    destroy,
    isPowerSaveActive: () => powerSaveActive,
    isAutoHuntActive: () => autoHuntActive,
    getWakeLockStatus: () => wakeLockStatus
  };
}

export const PowerSaveManager = createPowerSaveManager();
