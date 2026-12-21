/* ==========================================================================
   expBatcher.js - Stage 12 (P12-3) + G3-2 파티 경험치 배치 합산·멱등 시퀀스 관리기
   - 킬마다 api_party_distribute_exp(파티원 전원 행 FOR UPDATE + 감사 로그 1행)를 호출하던 구조를
     짧은 시간창 단위의 1회 호출로 합산한다. 서버 권위(분배 계산)는 그대로 유지된다.
   - G3-2: 단조 증가 시퀀스(seq)·고유 배치 멱등 키(batchKey) 발급, 동일 키 재전송 차단,
     파티/활성 인원 구성이 바뀌면 직전 배치를 즉시 분리 플러시(PARTY_STATE_CHANGE)해 정산 충돌을 막는다.
   - DOM / 네트워크 의존 0건. flush 실행기와 타이머는 주입한다.
   ========================================================================== */

const MAX_SETTLED_KEY_HISTORY = 128;

function resolvePrefix(keyPrefix) {
  const raw = typeof keyPrefix === 'function' ? keyPrefix() : keyPrefix;
  const clean = String(raw || 'pexp').trim().replace(/[^A-Za-z0-9_:-]/g, '_');
  return clean || 'pexp';
}

function normalizeScopeIds(activeMemberIds) {
  if (!Array.isArray(activeMemberIds) || activeMemberIds.length === 0) return null;
  const uniq = Array.from(
    new Set(
      activeMemberIds
        .map((id) => String(id ?? '').trim())
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));
  return uniq.length > 0 ? uniq : null;
}

function buildScopeSignature(partyId, activeIds) {
  const pid = partyId != null ? String(partyId).trim() : '';
  const idsSig = Array.isArray(activeIds) ? activeIds.join(',') : '';
  return pid || idsSig ? `${pid}|${idsSig}` : '';
}

function mergeContributionList(map, records) {
  if (!Array.isArray(records)) return;
  for (const r of records) {
    const id = String(r?.actorId ?? r?.actor_id ?? r?.characterId ?? r?.character_id ?? '').trim();
    if (!id) continue;
    const prev = map.get(id) || {
      actorId: id,
      classId: r?.classId ?? r?.class_id ?? null,
      damageDealt: 0,
      damageTaken: 0,
      aggro: 0,
      meleeHits: 0
    };
    map.set(id, {
      actorId: id,
      classId: prev.classId || r?.classId || r?.class_id || null,
      damageDealt: prev.damageDealt + Math.max(0, Number(r?.damageDealt ?? r?.dealt) || 0),
      damageTaken: prev.damageTaken + Math.max(0, Number(r?.damageTaken ?? r?.taken) || 0),
      aggro: prev.aggro + Math.max(0, Number(r?.aggro) || 0),
      meleeHits: prev.meleeHits + Math.max(0, Math.floor(Number(r?.meleeHits ?? r?.melee_hits) || 0))
    });
  }
}

export function createPartyExpBatcher({
  windowMs = 20000,
  maxKills = 8,
  maxBaseExp = 60000,
  keyPrefix = 'pexp',
  flushFn,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id)
} = {}) {
  let pending = null;
  let timerId = null;
  let flushing = Promise.resolve();
  let seq = 0;
  const settledKeys = new Set();
  const settledQueue = [];
  const stats = { added: 0, flushes: 0, rpcSavedKills: 0, duplicateBlocked: 0, partyStateSplits: 0 };

  function rememberSettledKey(k) {
    if (!k) return;
    if (!settledKeys.has(k)) {
      settledKeys.add(k);
      settledQueue.push(k);
      if (settledQueue.length > MAX_SETTLED_KEY_HISTORY) {
        const oldest = settledQueue.shift();
        if (oldest) settledKeys.delete(oldest);
      }
    }
  }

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
    if (settledKeys.has(batch.batchKey)) {
      stats.duplicateBlocked += 1;
      return flushing;
    }
    rememberSettledKey(batch.batchKey);
    stats.flushes += 1;
    stats.rpcSavedKills += Math.max(0, batch.kills - 1);
    const contributions =
      batch.contributionsByActor.size > 0
        ? Array.from(batch.contributionsByActor.values())
        : null;

    // 이전 flush 가 끝난 뒤 순서대로 실행(서버 분배 시퀀스 순서 보존)
    flushing = flushing.then(() =>
      Promise.resolve(
        flushFn({
          baseExp: batch.baseExp,
          kills: batch.kills,
          monsterId: batch.topMonsterId,
          monsterName: batch.topMonsterName,
          names: batch.names,
          reason,
          seq: batch.seq,
          batchKey: batch.batchKey,
          partyId: batch.partyId,
          activeMemberIds: batch.activeMemberIds,
          contributions
        })
      ).catch(() => null)
    );
    return flushing;
  }

  function add({
    baseExp,
    monsterId = null,
    name = '',
    partyId = null,
    activeMemberIds = null,
    contributions = null
  } = {}) {
    const exp = Math.floor(Number(baseExp) || 0);
    if (!(exp > 0)) return false;

    const cleanPartyId = partyId != null && String(partyId).trim() !== '' ? String(partyId).trim() : null;
    const cleanActiveIds = normalizeScopeIds(activeMemberIds);
    const scopeSig = buildScopeSignature(cleanPartyId, cleanActiveIds);

    // 파티 ID 또는 반경 내 활성 파티원 구성이 변경되면 기존 누적분을 먼저 정산해 배율 혼선을 막는다.
    if (pending && pending.scopeSig !== scopeSig) {
      stats.partyStateSplits += 1;
      flush('PARTY_STATE_CHANGE');
    }

    // 합산 시 서버 단일 호출 상한(100,000)을 넘기지 않도록 먼저 비운다
    if (pending && pending.baseExp + exp > maxBaseExp) flush('EXP_CAP');

    stats.added += 1;

    if (!pending) {
      seq += 1;
      const prefix = resolvePrefix(keyPrefix);
      pending = {
        seq,
        batchKey: `${prefix}_s${seq}`,
        partyId: cleanPartyId,
        activeMemberIds: cleanActiveIds,
        scopeSig,
        baseExp: 0,
        kills: 0,
        topExp: 0,
        topMonsterId: null,
        topMonsterName: '',
        names: {},
        contributionsByActor: new Map()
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
    mergeContributionList(pending.contributionsByActor, contributions);

    if (pending.kills >= maxKills || pending.baseExp >= maxBaseExp) flush('LIMIT');
    return true;
  }

  return {
    add,
    flush,
    pendingKills: () => pending?.kills || 0,
    pendingBaseExp: () => pending?.baseExp || 0,
    getLastSeq: () => seq,
    hasSettledKey: (key) => settledKeys.has(String(key || '')),
    whenIdle: () => flushing,
    getStats: () => ({ ...stats }),
    dispose() {
      clearTimerSafe();
      pending = null;
    }
  };
}
