/* ==========================================================================
   social.js - 발트라 연대기 Stage 4 소셜(파티 4인) 서버 권위 RPC 클라이언트 래퍼
   - SessionManager / StorageService 세션 토큰을 재사용하여 p_session_token 주입
   - 파티 RPC 6종: createParty, inviteToParty, acceptPartyInvite,
                   leaveParty, getPartyState, distributePartyExp
   - 오프라인/로컬 폴백 모드에서도 동일한 반환 스키마({ ok, party, members, invites, ... }) 보장
   ========================================================================== */

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './netConfig.js';
import { SessionManager } from './session.js';
import { StorageService } from './storage.js';
import { MAX_LEVEL, calcExpNeeded } from '../core/rules.js';

const MAX_PARTY_MEMBERS = 4;
const SINGLE_KILL_EXP_CAP = 100000;
const DEFAULT_RPC_TIMEOUT_MS = 8000;

// ---- 오프라인/로컬 폴백 상태 저장소 (4인 정원·중복 가입 방지·리더 위임·EXP 분배 동일 규칙) ----
const localState = {
  seq: 1,
  parties: new Map(), // partyId -> { id, room_id, room_code, status, leader_character_id, max_members, created_at, updated_at }
  members: new Map(), // `${partyId}:${charId}` -> { party_id, character_id, status, invited_by, joined_at, updated_at }
  actors: new Map()   // characterId -> { id, room_code, name, class_id, level, exp, enhance_sum }
};

function nowIso() {
  return new Date().toISOString();
}

function resolveSessionToken(options = {}) {
  if (typeof options?.sessionToken === 'string' && options.sessionToken.trim()) {
    return options.sessionToken.trim();
  }
  const fromSessionMgr = SessionManager?.getToken ? SessionManager.getToken() : '';
  if (fromSessionMgr) return fromSessionMgr;
  const fromStorage = StorageService?.getSession ? StorageService.getSession()?.token : '';
  return fromStorage ? String(fromStorage).trim() : '';
}

function resolveLocalActor(options = {}) {
  const sess =
    (SessionManager?.getSession ? SessionManager.getSession() : null) ||
    (StorageService?.getSession ? StorageService.getSession() : null) ||
    null;

  const actorInput = options?.actor || {};
  const id = String(
    actorInput.id ||
      actorInput.characterId ||
      sess?.characterId ||
      (sess?.nickname ? `local_${sess.roomCode || 'main'}_${sess.nickname}` : 'local_solo_hero')
  );
  const existing = localState.actors.get(id);
  const roomCode = String(actorInput.roomCode || sess?.roomCode || existing?.room_code || 'main').trim() || 'main';
  const name = String(actorInput.name || actorInput.nickname || sess?.nickname || existing?.name || '모험가').trim() || '모험가';
  const classId = String(actorInput.classId || actorInput.class_id || existing?.class_id || 'knight');
  const level = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(actorInput.level ?? existing?.level ?? 1) || 1)));
  const exp = Math.max(0, Math.floor(Number(actorInput.exp ?? existing?.exp ?? 0) || 0));
  const enhanceSum = Math.max(0, Math.floor(Number(actorInput.enhanceSum ?? existing?.enhance_sum ?? 0) || 0));

  const record = {
    id,
    room_code: roomCode,
    name,
    class_id: classId,
    level,
    exp,
    enhance_sum: enhanceSum
  };
  localState.actors.set(id, record);
  return record;
}

function registerLocalCharacter(actor) {
  return resolveLocalActor({ actor });
}

function emitInvalidSessionIfCurrent(usedExplicitToken) {
  if (usedExplicitToken) return;
  if (SessionManager?.clearSession) {
    SessionManager.clearSession();
  } else if (StorageService?.clearSession) {
    StorageService.clearSession();
  }
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('valtra-storage-status', {
        detail: {
          ok: false,
          code: 'INVALID_SESSION',
          message: '세션이 만료되었거나 다른 기기에서 갱신되었습니다. 다시 입장해주세요.'
        }
      })
    );
  }
}

async function callSocialRpc(fnName, params = {}, options = {}) {
  const usedExplicitToken =
    typeof options?.sessionToken === 'string' && options.sessionToken.trim().length > 0;
  const token = resolveSessionToken(options);

  if (!token) {
    return { ok: false, code: 'NO_SESSION', offlineEligible: true };
  }

  if (options?.forceOffline === true || typeof fetch !== 'function') {
    return { ok: false, code: 'OFFLINE_MODE', offlineEligible: true };
  }

  const timeoutMs = Number(options?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        p_session_token: token,
        ...params
      }),
      signal: controller ? controller.signal : undefined
    });

    const rawText = await res.text();
    let parsed = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch (_) {
        parsed = null;
      }
    }

    if (!res.ok) {
      return {
        ok: false,
        code: parsed?.code || `HTTP_${res.status}`,
        error: parsed?.message || parsed?.error || `소셜 RPC 오류 (${res.status})`,
        offlineEligible: res.status >= 500
      };
    }

    if (parsed?.code === 'INVALID_SESSION') {
      emitInvalidSessionIfCurrent(usedExplicitToken);
    }

    return parsed || { ok: false, code: 'EMPTY_RESPONSE' };
  } catch (err) {
    const isAbort = err && (err.name === 'AbortError' || String(err.message).includes('aborted'));
    return {
      ok: false,
      code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: isAbort ? '소셜 요청 시간이 초과되었습니다.' : (err?.message || '네트워크 연결 오류'),
      offlineEligible: true
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---- 오프라인/로컬 폴백 구현 (서버 권위 RPC와 1:1 동일한 출력 스키마) ----
function getLocalJoinedPartyFor(characterId) {
  for (const m of localState.members.values()) {
    if (m.character_id === characterId && m.status === 'joined') {
      const p = localState.parties.get(m.party_id);
      if (p && p.status === 'active') {
        return p;
      }
    }
  }
  return null;
}

function getLocalJoinedMembers(partyId) {
  const list = [];
  for (const m of localState.members.values()) {
    if (m.party_id === partyId && m.status === 'joined') {
      const actor = localState.actors.get(m.character_id) || {
        id: m.character_id,
        name: '모험가',
        class_id: 'knight',
        level: 1,
        exp: 0,
        enhance_sum: 0
      };
      list.push({ member: m, actor });
    }
  }
  list.sort((a, b) => {
    if (a.member.joined_at !== b.member.joined_at) {
      return a.member.joined_at < b.member.joined_at ? -1 : 1;
    }
    return a.actor.id.localeCompare(b.actor.id);
  });
  return list;
}

function buildLocalPartyState(actorId) {
  const activeParty = getLocalJoinedPartyFor(actorId);
  let partyJson = null;
  let membersJson = [];

  if (activeParty) {
    const joined = getLocalJoinedMembers(activeParty.id);
    joined.sort((a, b) => {
      const aLead = a.actor.id === activeParty.leader_character_id ? 1 : 0;
      const bLead = b.actor.id === activeParty.leader_character_id ? 1 : 0;
      if (aLead !== bLead) return bLead - aLead;
      if (a.member.joined_at !== b.member.joined_at) {
        return a.member.joined_at < b.member.joined_at ? -1 : 1;
      }
      return a.actor.id.localeCompare(b.actor.id);
    });

    membersJson = joined.map(({ member, actor }) => ({
      character_id: actor.id,
      name: actor.name,
      class_id: actor.class_id,
      level: actor.level,
      is_leader: actor.id === activeParty.leader_character_id,
      status: member.status,
      joined_at: member.joined_at
    }));

    partyJson = {
      id: activeParty.id,
      room_id: activeParty.room_id,
      room_code: activeParty.room_code,
      status: activeParty.status,
      leader_character_id: activeParty.leader_character_id,
      max_members: activeParty.max_members,
      member_count: membersJson.length,
      created_at: activeParty.created_at,
      updated_at: activeParty.updated_at
    };
  }

  const invitesJson = [];
  for (const m of localState.members.values()) {
    if (m.character_id === actorId && m.status === 'invited') {
      const p = localState.parties.get(m.party_id);
      if (!p || p.status !== 'active') continue;
      const leader = localState.actors.get(p.leader_character_id);
      const inviter = localState.actors.get(m.invited_by);
      const count = getLocalJoinedMembers(p.id).length;
      invitesJson.push({
        party_id: p.id,
        room_id: p.room_id,
        room_code: p.room_code,
        leader_character_id: p.leader_character_id,
        leader_name: leader?.name || '',
        invited_by: m.invited_by,
        invited_by_name: inviter?.name || leader?.name || '',
        member_count: count,
        max_members: p.max_members,
        invited_at: m.updated_at
      });
    }
  }

  return {
    ok: true,
    offline: true,
    character_id: actorId,
    party: partyJson,
    members: membersJson,
    invites: invitesJson
  };
}

function localCreateParty(roomId, options) {
  const actor = resolveLocalActor(options);
  const existing = getLocalJoinedPartyFor(actor.id);
  if (existing) {
    return {
      ok: false,
      offline: true,
      code: 'ALREADY_IN_PARTY',
      party_id: existing.id,
      error: '이미 활성 파티에 가입되어 있습니다.'
    };
  }

  const cleanRoom =
    !roomId || String(roomId).trim() === '' || String(roomId).trim() === 'main'
      ? actor.room_code
      : String(roomId).trim().slice(0, 32);
  const partyId = `local_party_${localState.seq++}`;
  const ts = nowIso();

  localState.parties.set(partyId, {
    id: partyId,
    room_id: cleanRoom,
    room_code: actor.room_code,
    status: 'active',
    leader_character_id: actor.id,
    max_members: MAX_PARTY_MEMBERS,
    created_at: ts,
    updated_at: ts
  });

  localState.members.set(`${partyId}:${actor.id}`, {
    party_id: partyId,
    character_id: actor.id,
    status: 'joined',
    invited_by: actor.id,
    joined_at: ts,
    updated_at: ts
  });

  return {
    ...buildLocalPartyState(actor.id),
    party_id: partyId
  };
}

function localInviteToParty(targetCharacterId, options) {
  const caller = resolveLocalActor(options);
  const targetId = String(targetCharacterId || '').trim();
  if (!targetId) {
    return { ok: false, offline: true, code: 'INVALID_TARGET', error: '초대 대상이 올바르지 않습니다.' };
  }
  if (targetId === caller.id) {
    return { ok: false, offline: true, code: 'CANNOT_INVITE_SELF', error: '자기 자신은 초대할 수 없습니다.' };
  }

  const party = getLocalJoinedPartyFor(caller.id);
  if (!party) {
    return { ok: false, offline: true, code: 'NOT_IN_PARTY', error: '소속된 파티가 없습니다.' };
  }
  if (party.leader_character_id !== caller.id) {
    return { ok: false, offline: true, code: 'NOT_PARTY_LEADER', error: '파티장만 초대할 수 있습니다.' };
  }

  const joinedCount = getLocalJoinedMembers(party.id).length;
  if (joinedCount >= party.max_members) {
    return {
      ok: false,
      offline: true,
      code: 'PARTY_FULL',
      party_id: party.id,
      joined_count: joinedCount,
      max_members: party.max_members,
      error: '파티 최대 정원(4명)이 가득 찼습니다.'
    };
  }

  let target = localState.actors.get(targetId);
  if (!target) {
    target = registerLocalCharacter({
      id: targetId,
      roomCode: caller.room_code,
      name: options?.targetName || `동료_${targetId.slice(0, 4)}`
    });
  }
  if (target.room_code !== caller.room_code) {
    return { ok: false, offline: true, code: 'TARGET_NOT_FOUND', error: '같은 방의 캐릭터만 초대할 수 있습니다.' };
  }

  const targetParty = getLocalJoinedPartyFor(target.id);
  if (targetParty) {
    return {
      ok: false,
      offline: true,
      code: targetParty.id === party.id ? 'ALREADY_PARTY_MEMBER' : 'TARGET_ALREADY_IN_PARTY',
      error: '대상이 이미 파티에 소속되어 있습니다.'
    };
  }

  const ts = nowIso();
  localState.members.set(`${party.id}:${target.id}`, {
    party_id: party.id,
    character_id: target.id,
    status: 'invited',
    invited_by: caller.id,
    joined_at: ts,
    updated_at: ts
  });
  party.updated_at = ts;

  return {
    ok: true,
    offline: true,
    party_id: party.id,
    invited_character_id: target.id,
    invited_name: target.name,
    status: 'invited',
    joined_count: joinedCount,
    max_members: party.max_members
  };
}

function localAcceptPartyInvite(partyId, options) {
  const caller = resolveLocalActor(options);
  const cleanPartyId = String(partyId || '').trim();
  if (!cleanPartyId) {
    return { ok: false, offline: true, code: 'INVALID_PARTY', error: '파티 식별자가 필요합니다.' };
  }

  const party = localState.parties.get(cleanPartyId);
  if (!party || party.status !== 'active') {
    return { ok: false, offline: true, code: 'PARTY_NOT_ACTIVE', error: '활성 상태의 파티가 아닙니다.' };
  }

  const existingParty = getLocalJoinedPartyFor(caller.id);
  if (existingParty) {
    return {
      ok: false,
      offline: true,
      code: existingParty.id === cleanPartyId ? 'ALREADY_JOINED' : 'ALREADY_IN_PARTY',
      party_id: existingParty.id,
      error: '이미 활성 파티에 소속되어 있습니다.'
    };
  }

  const key = `${cleanPartyId}:${caller.id}`;
  const invite = localState.members.get(key);
  if (!invite || invite.status !== 'invited') {
    return { ok: false, offline: true, code: 'INVITE_NOT_FOUND', error: '유효한 파티 초대가 없습니다.' };
  }

  const joinedCount = getLocalJoinedMembers(cleanPartyId).length;
  if (joinedCount >= party.max_members) {
    return {
      ok: false,
      offline: true,
      code: 'PARTY_FULL',
      party_id: cleanPartyId,
      joined_count: joinedCount,
      max_members: party.max_members,
      error: '파티 최대 정원(4명)이 가득 찼습니다.'
    };
  }

  const ts = nowIso();
  invite.status = 'joined';
  invite.joined_at = ts;
  invite.updated_at = ts;
  party.updated_at = ts;

  for (const [mKey, mVal] of localState.members.entries()) {
    if (mVal.character_id === caller.id && mVal.status === 'invited' && mVal.party_id !== cleanPartyId) {
      localState.members.delete(mKey);
    }
  }

  return {
    ...buildLocalPartyState(caller.id),
    party_id: cleanPartyId,
    joined_count: joinedCount + 1
  };
}

function localLeaveParty(options) {
  const caller = resolveLocalActor(options);
  const party = getLocalJoinedPartyFor(caller.id);
  if (!party) {
    return { ok: false, offline: true, code: 'NOT_IN_PARTY', error: '소속된 파티가 없습니다.' };
  }

  localState.members.delete(`${party.id}:${caller.id}`);
  const remaining = getLocalJoinedMembers(party.id);
  const ts = nowIso();

  if (remaining.length === 0) {
    party.status = 'disbanded';
    party.leader_character_id = null;
    party.updated_at = ts;
    for (const [mKey, mVal] of localState.members.entries()) {
      if (mVal.party_id === party.id) {
        localState.members.delete(mKey);
      }
    }
    return {
      ok: true,
      offline: true,
      party_id: party.id,
      disbanded: true,
      new_leader_character_id: null,
      remaining_count: 0
    };
  }

  if (party.leader_character_id === caller.id || !party.leader_character_id) {
    party.leader_character_id = remaining[0].actor.id;
  }
  party.updated_at = ts;

  return {
    ok: true,
    offline: true,
    party_id: party.id,
    disbanded: false,
    new_leader_character_id: party.leader_character_id,
    remaining_count: remaining.length
  };
}

function localDistributePartyExp(baseExp, monsterId, options) {
  const caller = resolveLocalActor(options);
  const rawExp = Math.floor(Number(baseExp));
  if (!Number.isFinite(rawExp) || rawExp <= 0) {
    return { ok: false, offline: true, code: 'INVALID_EXP', error: '유효한 경험치 값이 필요합니다.' };
  }
  if (rawExp > SINGLE_KILL_EXP_CAP) {
    return { ok: false, offline: true, code: 'EXP_CAP_EXCEEDED', error: '단일 처치 경험치 안전 상한을 초과했습니다.' };
  }

  const party = getLocalJoinedPartyFor(caller.id);
  if (!party) {
    return { ok: false, offline: true, code: 'NOT_IN_PARTY', error: '소속된 파티가 없습니다.' };
  }

  const joined = getLocalJoinedMembers(party.id);
  joined.sort((a, b) => a.actor.id.localeCompare(b.actor.id));
  const memberCount = joined.length;
  if (memberCount < 1 || memberCount > MAX_PARTY_MEMBERS) {
    return { ok: false, offline: true, code: 'INVALID_PARTY_SIZE', member_count: memberCount };
  }

  const bonusPct = 100 + (memberCount - 1) * 10;
  const shareExp = Math.max(1, Math.floor(((rawExp * bonusPct) / 100) / memberCount));

  const distributions = joined.map(({ actor }) => {
    const beforeLevel = actor.level;
    const beforeExp = actor.exp;
    let newLevel = Math.max(1, Math.min(MAX_LEVEL, beforeLevel));
    let newExp = Math.max(0, beforeExp);
    let gainedExp = 0;

    if (newLevel >= MAX_LEVEL) {
      newLevel = MAX_LEVEL;
      newExp = 0;
    } else {
      gainedExp = shareExp;
      newExp += shareExp;
      while (newLevel < MAX_LEVEL) {
        const needed = calcExpNeeded(newLevel);
        if (newExp < needed) break;
        newExp -= needed;
        newLevel += 1;
      }
      if (newLevel >= MAX_LEVEL) {
        newLevel = MAX_LEVEL;
        newExp = 0;
      }
    }

    actor.level = newLevel;
    actor.exp = newExp;
    const powerScore = newLevel * 120 + (actor.enhance_sum || 0) * 45;

    return {
      character_id: actor.id,
      name: actor.name,
      before_level: beforeLevel,
      before_exp: beforeExp,
      gained_exp: gainedExp,
      exp_share: shareExp,
      after_level: newLevel,
      after_exp: newExp,
      power_score: powerScore
    };
  });

  return {
    ok: true,
    offline: true,
    party_id: party.id,
    monster_id: monsterId ? String(monsterId).trim() : null,
    base_exp: rawExp,
    member_count: memberCount,
    bonus_pct: bonusPct,
    exp_per_member: shareExp,
    distributions
  };
}

function shouldFallbackOffline(rpcResult, options) {
  if (options?.allowOfflineFallback === false) return false;
  return Boolean(rpcResult?.offlineEligible);
}

// ---- 공개 파티 메서드 6종 ----
export async function createParty(roomId = 'main', options = {}) {
  const cleanRoom = String(roomId || 'main').trim() || 'main';
  const res = await callSocialRpc('api_party_create', { p_room_id: cleanRoom }, options);
  if (shouldFallbackOffline(res, options)) {
    return localCreateParty(cleanRoom, options);
  }
  return res;
}

export async function inviteToParty(targetCharacterId, options = {}) {
  const res = await callSocialRpc(
    'api_party_invite',
    { p_target_character_id: targetCharacterId },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localInviteToParty(targetCharacterId, options);
  }
  return res;
}

export async function acceptPartyInvite(partyId, options = {}) {
  const res = await callSocialRpc('api_party_accept', { p_party_id: partyId }, options);
  if (shouldFallbackOffline(res, options)) {
    return localAcceptPartyInvite(partyId, options);
  }
  return res;
}

export async function leaveParty(options = {}) {
  const res = await callSocialRpc('api_party_leave', {}, options);
  if (shouldFallbackOffline(res, options)) {
    return localLeaveParty(options);
  }
  return res;
}

export async function getPartyState(options = {}) {
  const res = await callSocialRpc('api_party_get_state', {}, options);
  if (shouldFallbackOffline(res, options)) {
    const actor = resolveLocalActor(options);
    return buildLocalPartyState(actor.id);
  }
  return res;
}

export async function distributePartyExp(baseExp, monsterId = null, options = {}) {
  const cleanExp = Math.floor(Number(baseExp));
  const cleanMonster = monsterId ? String(monsterId).trim() : null;
  const res = await callSocialRpc(
    'api_party_distribute_exp',
    {
      p_base_exp: Number.isFinite(cleanExp) ? cleanExp : 0,
      p_monster_id: cleanMonster
    },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localDistributePartyExp(baseExp, monsterId, options);
  }
  return res;
}

export function resetLocalSocialFallback() {
  localState.seq = 1;
  localState.parties.clear();
  localState.members.clear();
  localState.actors.clear();
}

export const SocialService = Object.freeze({
  MAX_PARTY_MEMBERS,
  SINGLE_KILL_EXP_CAP,
  callSocialRpc,
  createParty,
  inviteToParty,
  acceptPartyInvite,
  leaveParty,
  getPartyState,
  distributePartyExp,
  registerLocalCharacter,
  resetLocalSocialFallback
});
