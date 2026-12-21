/* ==========================================================================
   expBatcher.js - Stage 12 (P12-3) 파티 경험치 배치 합산기
   - 킬마다 api_party_distribute_exp(파티원 전원 행 FOR UPDATE + 감사 로그 1행)를 호출하던 구조를
     짧은 시간창 단위의 1회 호출로 합산한다. 서버 권위(분배 계산)는 그대로 유지된다.
   - DOM / 네트워크 의존 0건. flush 실행기와 타이머는 주입한다.
   ========================================================================== */

export function createPartyExpBatcher({
  windowMs = 20000,
  maxKills = 8,
  maxBaseExp = 60000,
  flushFn,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id)
} = {}) {
  let pending = null;
  let timerId = null;
  let flushing = Promise.resolve();
  let stats = { added: 0, flushes: 0, rpcSavedKills: 0 };

  function clearTimerSafe() {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  }

  function snapshotPending() {
    if (!pending) return null;
    const batch = pending;
    pending = null;
    clearTimerSafe();
    return batch;
  }

  function flush(reason = 'MANUAL') {
    const batch = snapshotPending();
    if (!batch) return flushing;
    stats.flushes += 1;
    stats.rpcSavedKills += Math.max(0, batch.kills - 1);
    // 이전 flush 가 끝난 뒤 순서대로 실행(서버 분배 순서 보존)
    flushing = flushing.then(() =>
      Promise.resolve(
        flushFn({
          baseExp: batch.baseExp,
          kills: batch.kills,
          monsterId: batch.topMonsterId,
          monsterName: batch.topMonsterName,
          names: batch.names,
          reason
        })
      ).catch(() => null)
    );
    return flushing;
  }

  function add({ baseExp, monsterId = null, name = '' } = {}) {
    const exp = Math.floor(Number(baseExp) || 0);
    if (!(exp > 0)) return false;
    stats.added += 1;

    // 합산 시 서버 단일 호출 상한(100,000)을 넘기지 않도록 먼저 비운다
    if (pending && pending.baseExp + exp > maxBaseExp) flush('EXP_CAP');

    if (!pending) {
      pending = {
        baseExp: 0,
        kills: 0,
        topExp: 0,
        topMonsterId: null,
        topMonsterName: '',
        names: {}
      };
      timerId = setTimer(() => {
        timerId = null;
        flush('WINDOW');
      }, windowMs);
      if (timerId && typeof timerId.unref === 'function') timerId.unref();
    }

    pending.baseExp += exp;
    pending.kills += 1;
    const label = String(name || monsterId || '몬스터');
    pending.names[label] = (pending.names[label] || 0) + 1;
    if (exp >= pending.topExp) {
      pending.topExp = exp;
      pending.topMonsterId = monsterId;
      pending.topMonsterName = label;
    }

    if (pending.kills >= maxKills || pending.baseExp >= maxBaseExp) flush('LIMIT');
    return true;
  }

  return {
    add,
    flush,
    pendingKills: () => pending?.kills || 0,
    pendingBaseExp: () => pending?.baseExp || 0,
    whenIdle: () => flushing,
    getStats: () => ({ ...stats }),
    dispose() {
      clearTimerSafe();
      pending = null;
    }
  };
}
