/* ==========================================================================
   openFieldCombat.js - Phase 4-2 오픈필드 공통 몬스터 어그로·인원 비례 리스폰·보간·플로팅 정책
   - 순수 함수 모듈 (DOM / 네트워크 / DB 의존 0건)
   - 포함 기능:
     1) 선공자(firstAttackerId) + 누적 위협(Threat) + 전열 근접 스턴 도발 유지 및 이탈/사망 시 차순위 어그로 전환
     2) 맵 활성 접속 인원(1~20인) 비례 일반 몬스터 단계적 리스폰 단축 (보스 몬스터는 기존 주기 고정)
     3) 동시 막타 단일 처치 정산 가드(killId 중복 방지 레지스트리)
     4) 비호스트 몬스터 프레임 간 선형 보간(Linear Interpolation) 및 20인 보스 점사 플로팅 텍스트 축약/생략 정책
   ========================================================================== */

import { shouldMonsterIgnoreAggro } from '../core/tacticalForms.js';

export const MIN_REGULAR_RESPAWN_SEC = 1.6;
export const MAX_CHANNEL_PLAYERS = 20;
export const STUN_TAUNT_DURATION_MS = 3200;
export const STUN_THREAT_MULTIPLIER = 1.85;
export const STUN_FLAT_THREAT_BONUS = 85;
export const FIRST_STRIKE_THREAT_BONUS = 45;
export const AGGRO_STICKY_HYSTERESIS = 1.1;
export const MONSTER_INTERP_SNAP_TILES = 6.0;
export const MONSTER_INTERP_DEFAULT_SEC = 0.2;

/**
 * 맵 채널 활성 인원(1~20인)에 따른 일반 몬스터 리스폰 배율을 산출한다.
 * - 1인: 1.00 (솔로 기준선 100% 보존)
 * - 2~3인(소규모): 0.86 ~ 0.82
 * - 4~6인(파티권): 0.75 ~ 0.69
 * - 7~12인(중밀집): 0.62 ~ 0.52
 * - 13~20인(고밀집): 0.48 ~ 0.375
 * - 보스 몬스터(isBoss === true)는 인원과 무관하게 항상 1.00 유지
 */
export function resolvePopulationRespawnMultiplier(activePlayerCount = 1, isBoss = false) {
  if (isBoss) return 1.0;
  const count = Math.max(1, Math.min(MAX_CHANNEL_PLAYERS, Math.floor(Number(activePlayerCount) || 1)));
  if (count <= 1) return 1.0;
  if (count <= 3) {
    return Number((0.86 - (count - 2) * 0.04).toFixed(4));
  }
  if (count <= 6) {
    return Number((0.75 - (count - 4) * 0.03).toFixed(4));
  }
  if (count <= 12) {
    return Number((0.62 - (count - 7) * 0.02).toFixed(4));
  }
  return Number((0.48 - (count - 13) * 0.015).toFixed(4));
}

/**
 * 접속 인원 비례 리스폰 대기시간(초)을 산출한다.
 * - 1인 일반 몬스터 지터 공식: Math.max(2.5, baseRespawn - 1.0 + rng() * 2.0) 과 100% 호환
 */
export function calcPopulationScaledRespawnSec({
  baseRespawnSec = 6.5,
  activePlayerCount = 1,
  isBoss = false,
  applyJitter = false,
  rng = Math.random
} = {}) {
  const base = Math.max(0.5, Number(baseRespawnSec) || 6.5);
  if (isBoss) {
    return base;
  }

  const count = Math.max(1, Math.min(MAX_CHANNEL_PLAYERS, Math.floor(Number(activePlayerCount) || 1)));
  const mult = resolvePopulationRespawnMultiplier(count, false);

  if (!applyJitter) {
    if (count <= 1) return base;
    return Math.max(MIN_REGULAR_RESPAWN_SEC, Number((base * mult).toFixed(3)));
  }

  const jitterRoll = typeof rng === 'function' ? Number(rng()) : 0.5;
  const rawWithJitter = Math.max(2.5, base - 1.0 + jitterRoll * 2.0);
  if (count <= 1) {
    return rawWithJitter;
  }
  return Math.max(MIN_REGULAR_RESPAWN_SEC, Number((rawWithJitter * mult).toFixed(3)));
}

/**
 * 몬스터에 대한 공격자의 누적 위협(Threat) 및 선공자·스턴 도발 상태를 기록한다.
 */
export function recordMonsterThreat(
  mob,
  {
    attackerId,
    damage = 0,
    isStun = false,
    isCounter = false,
    nowMs = Date.now()
  } = {}
) {
  if (!mob || typeof mob !== 'object') return null;
  const actorId = String(attackerId || '').trim();
  if (!actorId) return null;

  if (!(mob.threatByActor instanceof Map)) {
    mob.threatByActor = new Map();
  }

  const cleanDmg = Math.max(0, Number(damage) || 0);
  const wasUnclaimed = !mob.firstAttackerId && mob.threatByActor.size === 0;
  if (wasUnclaimed) {
    mob.firstAttackerId = actorId;
  }

  const prev = mob.threatByActor.get(actorId) || {
    actorId,
    threat: 0,
    totalDamage: 0,
    tauntUntilMs: 0,
    firstHitAt: nowMs,
    lastHitAt: nowMs
  };

  let addedThreat = cleanDmg;
  if (wasUnclaimed) {
    addedThreat += FIRST_STRIKE_THREAT_BONUS;
  }
  if (isStun || isCounter) {
    addedThreat = cleanDmg * STUN_THREAT_MULTIPLIER + STUN_FLAT_THREAT_BONUS;
  }

  const nextEntry = {
    actorId,
    threat: prev.threat + Math.max(1, addedThreat),
    totalDamage: prev.totalDamage + cleanDmg,
    tauntUntilMs: isStun
      ? Math.max(prev.tauntUntilMs || 0, Number(nowMs) + STUN_TAUNT_DURATION_MS)
      : prev.tauntUntilMs || 0,
    firstHitAt: prev.firstHitAt,
    lastHitAt: Number(nowMs)
  };

  mob.threatByActor.set(actorId, nextEntry);
  return nextEntry;
}

export function clearMonsterThreat(mob) {
  if (!mob || typeof mob !== 'object') return;
  if (mob.threatByActor instanceof Map) {
    mob.threatByActor.clear();
  } else {
    mob.threatByActor = new Map();
  }
  mob.firstAttackerId = null;
  mob.targetActorId = null;
}

/**
 * 호스트 권위 어그로 타겟 선정:
 * 1) 유효 생존 후보 필터링(동일 맵, 안전지대 외부, HP > 0, 리쉬 반경 이내)
 * 2) 이탈/사망한 타겟은 위협 테이블에서 즉시 배제하고 차순위 위협 대상자로 자동 전환
 * 3) 전열 근접 스턴 도발(tauntUntilMs) 활성자 최우선 -> 누적 위협 최고자(현재 타겟 10% 히스테리시스 유지)
 * 4) 위협 기록이 없는 비전투 몹은 최근접 유효 유저(동거리 시 로컬 호스트 우선) 반환
 */
export function selectAuthoritativeAggroTarget(
  mob,
  candidates = [],
  { nowMs = Date.now(), mapWarZone = false } = {}
) {
  if (!mob || !Array.isArray(candidates) || candidates.length === 0) {
    return { actorId: null, entity: null, inSafe: true, isRemote: false };
  }

  const leash = Math.max(3.0, Number(mob.tpl?.leashRange ?? 11.0));
  const homeX = Number.isFinite(Number(mob.homeX)) ? Number(mob.homeX) : Number(mob.x || 0);
  const homeY = Number.isFinite(Number(mob.homeY)) ? Number(mob.homeY) : Number(mob.y || 0);

  const validById = new Map();
  for (const c of candidates) {
    const cid = String(c?.actorId ?? c?.id ?? '').trim();
    if (!cid) continue;
    if (c.inSafe) continue;
    if (c.hp !== undefined && !(Number(c.hp) > 0)) continue;
    const distFromHome = Math.hypot(Number(c.x) - homeX, Number(c.y) - homeY);
    if (!Number.isFinite(distFromHome) || distFromHome > leash * 1.15) continue;
    validById.set(cid, c);
  }

  // 위협 테이블에서 맵 이탈·사망·안전지대 도피·리쉬 초과 인원 정리
  if (mob.threatByActor instanceof Map && mob.threatByActor.size > 0) {
    for (const trackedId of Array.from(mob.threatByActor.keys())) {
      if (!validById.has(trackedId)) {
        mob.threatByActor.delete(trackedId);
      }
    }
    if (mob.firstAttackerId && !validById.has(mob.firstAttackerId)) {
      // 선공자가 이탈/사망하면 남은 최상위 위협자에게 선공 소유권 승계
      let topRemainingId = null;
      let topRemainingThreat = -1;
      for (const [tid, entry] of mob.threatByActor.entries()) {
        if (entry.threat > topRemainingThreat) {
          topRemainingThreat = entry.threat;
          topRemainingId = tid;
        }
      }
      mob.firstAttackerId = topRemainingId;
    }
  }

  if (validById.size === 0) {
    const fallback = candidates[0];
    return {
      actorId: fallback?.actorId ?? null,
      entity: fallback?.entity ?? null,
      inSafe: true,
      isRemote: Boolean(fallback?.isRemote)
    };
  }

  if (mob.threatByActor instanceof Map && mob.threatByActor.size > 0) {
    let bestCandidate = null;
    let bestScore = -Infinity;

    for (const [cid, entry] of mob.threatByActor.entries()) {
      const cand = validById.get(cid);
      if (!cand) continue;
      const tauntActive = (entry.tauntUntilMs || 0) > nowMs;
      let effectiveScore = entry.threat;
      if (cid === mob.targetActorId) {
        effectiveScore *= AGGRO_STICKY_HYSTERESIS;
      }
      if (tauntActive) {
        effectiveScore += 1_000_000;
      }

      if (
        effectiveScore > bestScore ||
        (Math.abs(effectiveScore - bestScore) < 1e-6 && cid === mob.firstAttackerId)
      ) {
        bestScore = effectiveScore;
        bestCandidate = cand;
      }
    }

    if (bestCandidate) {
      return {
        actorId: bestCandidate.actorId,
        entity: bestCandidate.entity,
        formId: bestCandidate.formId ?? null,
        level: bestCandidate.level,
        inSafe: false,
        isRemote: Boolean(bestCandidate.isRemote)
      };
    }
  }

  const isCandidateNonAggro = (cand) => {
    if (!cand || mob.provoked) return false;
    const candFormId =
      cand.formId ??
      cand.activeFormId ??
      ((cand.entity?.buffs?.tacticalFormRemainSec || 0) > 0
        ? cand.entity?.buffs?.tacticalFormId
        : cand.entity?.formId) ??
      null;
    if (!candFormId) return false;
    return shouldMonsterIgnoreAggro({
      monster: mob,
      playerLevel: cand.level ?? cand.entity?.level,
      activeFormId: candFormId,
      mapWarZone: Boolean(mapWarZone || cand.mapWarZone),
      isProvoked: Boolean(mob.provoked)
    });
  };

  // 비전투 상태 또는 모든 위협자 이탈 후: 기존 sticky 타겟 또는 최단거리 유저 탐색 (비선공 대상 제외)
  if (mob.targetActorId && validById.has(mob.targetActorId)) {
    const sticky = validById.get(mob.targetActorId);
    if (!isCandidateNonAggro(sticky)) {
      return {
        actorId: sticky.actorId,
        entity: sticky.entity,
        formId: sticky.formId ?? null,
        level: sticky.level,
        inSafe: false,
        isRemote: Boolean(sticky.isRemote)
      };
    }
  }

  let nearest = null;
  let bestDist = Infinity;
  for (const cand of validById.values()) {
    if (isCandidateNonAggro(cand)) continue;
    const d = Math.hypot(Number(cand.x) - Number(mob.x), Number(cand.y) - Number(mob.y));
    if (d < bestDist || (Math.abs(d - bestDist) < 1e-6 && !cand.isRemote)) {
      bestDist = d;
      nearest = cand;
    }
  }

  if (!nearest) {
    return {
      actorId: null,
      entity: null,
      formId: null,
      inSafe: true,
      isRemote: false,
      ignoredByTacticalForm: true
    };
  }

  return {
    actorId: nearest.actorId,
    entity: nearest.entity,
    formId: nearest.formId ?? null,
    level: nearest.level,
    inSafe: false,
    isRemote: Boolean(nearest.isRemote)
  };
}

/**
 * 동시 막타 시 단일 처치 정산만 허용하는 경량 슬라이딩 중복 방지 가드
 */
export function createKillSettlementGuard(maxEntries = 512) {
  const cap = Math.max(32, Math.floor(Number(maxEntries) || 512));
  const settled = new Set();

  function tryClaim(killKey) {
    const key = String(killKey || '').trim();
    if (!key) return false;
    if (settled.has(key)) return false;
    settled.add(key);
    while (settled.size > cap) {
      const oldest = settled.values().next().value;
      if (oldest === undefined) break;
      settled.delete(oldest);
    }
    return true;
  }

  function has(killKey) {
    return settled.has(String(killKey || '').trim());
  }

  function clear() {
    settled.clear();
  }

  return {
    tryClaim,
    has,
    clear,
    size: () => settled.size
  };
}

/**
 * 비호스트(팔로워) 수신 몬스터 좌표의 선형 보간 목표점 설정 및 프레임 보간 진행
 */
export function beginMonsterPositionInterpolation(
  mob,
  nextX,
  nextY,
  {
    durationSec = MONSTER_INTERP_DEFAULT_SEC,
    snapDistanceTiles = MONSTER_INTERP_SNAP_TILES,
    immediateSnap = false
  } = {}
) {
  if (!mob || typeof mob !== 'object') return;
  const tx = Number(nextX);
  const ty = Number(nextY);
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return;

  const curX = Number(mob.x);
  const curY = Number(mob.y);
  const dist = Number.isFinite(curX) && Number.isFinite(curY) ? Math.hypot(tx - curX, ty - curY) : Infinity;

  if (immediateSnap || dist >= snapDistanceTiles || dist < 1e-4 || !(durationSec > 0)) {
    mob.x = tx;
    mob.y = ty;
    mob.interpFromX = tx;
    mob.interpFromY = ty;
    mob.interpToX = tx;
    mob.interpToY = ty;
    mob.interpDurationSec = 0;
    mob.interpElapsedSec = 0;
    return;
  }

  mob.interpFromX = curX;
  mob.interpFromY = curY;
  mob.interpToX = tx;
  mob.interpToY = ty;
  mob.interpDurationSec = Math.max(0.04, Number(durationSec));
  mob.interpElapsedSec = 0;
}

export function stepMonsterPositionInterpolation(mob, dtSec) {
  if (!mob || typeof mob !== 'object') return false;
  const dur = Number(mob.interpDurationSec) || 0;
  if (!(dur > 0)) return false;

  const dt = Math.max(0, Number(dtSec) || 0);
  mob.interpElapsedSec = Math.min(dur, (Number(mob.interpElapsedSec) || 0) + dt);
  const alpha = Math.min(1, mob.interpElapsedSec / dur);
  mob.x = mob.interpFromX + (mob.interpToX - mob.interpFromX) * alpha;
  mob.y = mob.interpFromY + (mob.interpToY - mob.interpFromY) * alpha;

  if (alpha >= 1) {
    mob.x = mob.interpToX;
    mob.y = mob.interpToY;
    mob.interpDurationSec = 0;
  }
  return true;
}

/**
 * 20인 보스 점사 시 모바일 프레임 보호용 플로팅 텍스트 필터링 정책
 * - 내 데미지/내 피격/치유(source === 'self') 및 핵심 상태 이상('기절!', '속박!' 등): 항상 표시 및 강조 유지
 * - 원격 유저(source === 'remote')의 일반 평타 숫자: 생략
 * - 원격 유저의 치명타/스킬 타격 숫자: 고밀집(>=6인) 또는 화면 플로터 과밀(>=8개) 시 생략, 저밀집에서는 축약 표시
 */
export function evaluateCombatFloatingText({
  text = '',
  style = 'normal',
  source = 'self',
  isSkill = false,
  isCrit = false,
  isStatus = false,
  mapPlayerCount = 1,
  activeFloatingCount = 0
} = {}) {
  const rawText = String(text ?? '');
  if (!rawText) {
    return { allow: false, text: '', style, emphasized: false, reason: 'EMPTY' };
  }

  if (source !== 'remote') {
    return {
      allow: true,
      text: rawText,
      style,
      emphasized: style === 'crit' || style === 'weakness' || isCrit || isStatus,
      reason: 'SELF_OR_SYSTEM'
    };
  }

  // 원격 유저가 발생시킨 핵심 상태 텍스트(기절/속박 등)는 허용
  if (isStatus) {
    if (activeFloatingCount >= 28) {
      return { allow: false, text: '', style, emphasized: false, reason: 'CROWD_STATUS_CAP' };
    }
    return {
      allow: true,
      text: rawText,
      style: 'crit',
      emphasized: true,
      reason: 'REMOTE_CORE_STATUS'
    };
  }

  // 원격 유저의 일반 평타 데미지 플로팅 숫자는 즉시 생략
  if (!isSkill && !isCrit && style === 'normal') {
    return {
      allow: false,
      text: '',
      style,
      emphasized: false,
      reason: 'REMOTE_BASIC_SUPPRESSED'
    };
  }

  // 20인 보스 점사 등 중·고밀집 상황에서는 원격 스킬/치명타 숫자도 생략해 내 데미지와 상태 텍스트만 선명히 유지
  if (Number(mapPlayerCount) >= 6 || Number(activeFloatingCount) >= 8) {
    return {
      allow: false,
      text: '',
      style,
      emphasized: false,
      reason: 'DENSE_REMOTE_SKILL_SUPPRESSED'
    };
  }

  // 소규모 인원일 때만 원격 강타 숫자를 축약 표기
  const digitsOnly = rawText.replace(/[^0-9]/g, '');
  const compactLabel = digitsOnly ? `·${digitsOnly}` : rawText;
  return {
    allow: true,
    text: compactLabel,
    style: 'normal',
    emphasized: false,
    reason: 'REMOTE_COMPACT'
  };
}

export const MOB_HIT_FLAGS = Object.freeze({
  SKILL: 1 << 0,
  CRIT: 1 << 1,
  COUNTER: 1 << 2
});

/**
 * 비호스트(팔로워) 오픈필드 몬스터 타격 배치기:
 * - 리딩 엣지(직전 송신 후 intervalMs 경과) 및 치명타 막타 예측 시 즉시 송신
 * - 윈도우 내 연속 타격·삼연사·광역 마법은 동일 (slotId, monsterId) 단위로 데미지/상태이상을 합산해
 *   1개의 경량 mob_hit_batch 패킷으로 전송하여 20인 단일 맵 팬아웃 폭주를 원천 차단한다.
 */
export function createMobHitBatcher({
  getIntervalMs = () => 280,
  getLeadingEdge = () => true,
  onFlush = null
} = {}) {
  const pendingByKey = new Map();
  let currentMapId = '';
  let currentAttackerId = '';
  let lastFlushAt = -Infinity;
  let windowOpenedAt = -Infinity;
  let batchSeq = 0;

  function resolveIntervalMs() {
    const raw = typeof getIntervalMs === 'function' ? Number(getIntervalMs()) : Number(getIntervalMs);
    return Math.max(50, Number.isFinite(raw) ? raw : 280);
  }

  function resolveLeadingEdge() {
    return typeof getLeadingEdge === 'function' ? Boolean(getLeadingEdge()) : Boolean(getLeadingEdge);
  }

  function clear() {
    pendingByKey.clear();
    windowOpenedAt = -Infinity;
  }

  function reset() {
    pendingByKey.clear();
    currentMapId = '';
    currentAttackerId = '';
    lastFlushAt = -Infinity;
    windowOpenedAt = -Infinity;
  }

  function flush(nowMs = Date.now()) {
    if (pendingByKey.size === 0 || !currentAttackerId) return null;
    const tuples = [];
    for (const entry of pendingByKey.values()) {
      let flags = 0;
      if (entry.skill) flags |= MOB_HIT_FLAGS.SKILL;
      if (entry.crit) flags |= MOB_HIT_FLAGS.CRIT;
      if (entry.counter) flags |= MOB_HIT_FLAGS.COUNTER;
      const stunDs = Math.max(0, Math.min(255, Math.round(entry.stunSec * 10)));
      const bindDs = Math.max(0, Math.min(255, Math.round(entry.bindSec * 10)));
      const slowPct = Math.max(0, Math.min(100, Math.round(entry.slowRatio * 100)));
      tuples.push([
        entry.slotId,
        Math.max(1, Math.floor(entry.dmg)),
        flags,
        stunDs,
        bindDs,
        slowPct,
        entry.monsterId || ''
      ]);
    }
    pendingByKey.clear();
    batchSeq += 1;
    lastFlushAt = Number(nowMs);
    windowOpenedAt = -Infinity;

    const packet = {
      type: 'mob_hit_batch',
      map: currentMapId,
      attackerId: currentAttackerId,
      batchId: `${currentAttackerId}_b${batchSeq}`,
      h: tuples,
      ts: lastFlushAt
    };

    if (typeof onFlush === 'function') {
      onFlush(packet);
    }
    return packet;
  }

  function enqueue(hit = {}, nowMs = Date.now()) {
    const attackerId = String(hit.attackerId || '').trim();
    const mapId = String(hit.map || '').trim();
    const slotId = Number(hit.slotId);
    const dmg = Math.max(1, Math.floor(Number(hit.dmg) || 0));
    if (!attackerId || !Number.isInteger(slotId) || slotId < 0) {
      return { queued: false, flushed: false, packet: null };
    }

    if ((currentMapId && mapId && mapId !== currentMapId) || (currentAttackerId && attackerId !== currentAttackerId)) {
      // 맵 이동이나 주체 변경 시 이전 맵 잔류 타격은 폐기해 크로스맵 오타격 차단
      pendingByKey.clear();
      lastFlushAt = -Infinity;
      windowOpenedAt = -Infinity;
    }
    currentMapId = mapId || currentMapId;
    currentAttackerId = attackerId;

    const wasEmpty = pendingByKey.size === 0;
    const monsterId = String(hit.monsterId || '').trim();
    const key = `${slotId}:${monsterId}`;
    const prev = pendingByKey.get(key);
    if (prev) {
      prev.dmg += dmg;
      prev.skill = prev.skill || Boolean(hit.skill);
      prev.crit = prev.crit || Boolean(hit.crit);
      prev.counter = prev.counter || Boolean(hit.counter);
      prev.stunSec = Math.max(prev.stunSec, Math.max(0, Number(hit.stunSec) || 0));
      prev.bindSec = Math.max(prev.bindSec, Math.max(0, Number(hit.bindSec) || 0));
      prev.slowRatio = Math.max(prev.slowRatio, Math.max(0, Number(hit.slowRatio) || 0));
    } else {
      pendingByKey.set(key, {
        slotId,
        monsterId,
        dmg,
        skill: Boolean(hit.skill),
        crit: Boolean(hit.crit),
        counter: Boolean(hit.counter),
        stunSec: Math.max(0, Number(hit.stunSec) || 0),
        bindSec: Math.max(0, Number(hit.bindSec) || 0),
        slowRatio: Math.max(0, Number(hit.slowRatio) || 0)
      });
    }

    if (wasEmpty) {
      windowOpenedAt = Number(nowMs);
    }

    const intervalMs = resolveIntervalMs();
    const allowLeading = resolveLeadingEdge();
    const shouldImmediate =
      hit.flushImmediate === true ||
      (allowLeading && Number(nowMs) - lastFlushAt >= intervalMs);

    if (shouldImmediate) {
      const packet = flush(nowMs);
      return { queued: true, flushed: Boolean(packet), packet };
    }
    return { queued: true, flushed: false, packet: null, pendingCount: pendingByKey.size };
  }

  function flushDue(nowMs = Date.now()) {
    if (pendingByKey.size === 0) return null;
    const intervalMs = resolveIntervalMs();
    const anchor = Math.max(lastFlushAt, windowOpenedAt);
    if (Number(nowMs) - anchor < intervalMs) return null;
    return flush(nowMs);
  }

  return {
    enqueue,
    flushDue,
    flush,
    clear,
    reset,
    pendingSize: () => pendingByKey.size,
    getLastFlushAt: () => lastFlushAt
  };
}

export function decodeMobHitBatchPacket(pkt) {
  if (!pkt || pkt.type !== 'mob_hit_batch' || !Array.isArray(pkt.h)) {
    return [];
  }
  const map = String(pkt.map || '');
  const attackerId = String(pkt.attackerId || '').trim();
  const batchId = String(pkt.batchId || `${attackerId}_${pkt.ts || 0}`);
  const out = [];
  for (let i = 0; i < pkt.h.length; i += 1) {
    const tuple = pkt.h[i];
    if (!Array.isArray(tuple) || tuple.length < 2) continue;
    const slotId = Number(tuple[0]);
    const dmg = Math.max(1, Math.floor(Number(tuple[1]) || 0));
    if (!Number.isInteger(slotId) || slotId < 0) continue;
    const flags = Number(tuple[2] || 0) >>> 0;
    const stunDs = Math.max(0, Number(tuple[3] || 0));
    const bindDs = Math.max(0, Number(tuple[4] || 0));
    const slowPct = Math.max(0, Math.min(100, Number(tuple[5] || 0)));
    const monsterId = tuple[6] ? String(tuple[6]) : '';
    out.push({
      type: 'mob_hit',
      map,
      attackerId,
      hitId: `${batchId}:${i}`,
      slotId,
      monsterId,
      dmg,
      skill: (flags & MOB_HIT_FLAGS.SKILL) !== 0,
      crit: (flags & MOB_HIT_FLAGS.CRIT) !== 0,
      counter: (flags & MOB_HIT_FLAGS.COUNTER) !== 0,
      stunSec: stunDs / 10,
      bindSec: bindDs / 10,
      slowRatio: slowPct / 100
    });
  }
  return out;
}
