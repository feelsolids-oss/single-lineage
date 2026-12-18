/* ==========================================================================
   social.js - 발트라 연대기 Stage 4 소셜(파티 · 1:1 거래 · 우편 · 결의단/공용창고) RPC 클라이언트 래퍼
   - SessionManager / StorageService 세션 토큰을 재사용하여 p_session_token 주입
   - 파티 RPC 6종: createParty, inviteToParty, acceptPartyInvite,
                   leaveParty, getPartyState, distributePartyExp
   - 거래 RPC 6종: requestTrade, respondTrade, setTradeOffer,
                   confirmTrade, cancelTrade, getTradeState
   - 우편 RPC 5종: sendMail, listMails, readMail, claimMail, deleteMail
   - 결의단·창고 RPC 8종: createGuild, joinGuild, setGuildRole, leaveGuild, getGuildState,
                         listGuildWarehouse, depositGuildWarehouse, withdrawGuildWarehouse
   - 오프라인/로컬 폴백 모드에서도 동일한 반환 스키마 및 403 권한·자산 보존 규칙 보장
   ========================================================================== */

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './netConfig.js';
import { SessionManager } from './session.js';
import { StorageService } from './storage.js';
import { MAX_LEVEL, calcExpNeeded } from '../core/rules.js';

const MAX_PARTY_MEMBERS = 4;
const SINGLE_KILL_EXP_CAP = 100000;
const MAX_TRADE_CUR_AMOUNT = 999999999;
const MAX_TRADE_OFFER_ITEMS = 12;
const MAX_MAIL_ATTACHMENTS = 5;
const GUILD_CREATION_FEE = 1000;
const DEFAULT_GUILD_MAX_MEMBERS = 10;
const DEFAULT_RPC_TIMEOUT_MS = 8000;

// ---- 오프라인/로컬 폴백 상태 저장소 (파티 4인 + 1:1 거래 + 에스크로 우편 + 결의단/공용창고 동일 규칙) ----
const localState = {
  seq: 1,
  itemSeq: 1000,
  parties: new Map(),             // partyId -> { id, room_id, room_code, status, leader_character_id, max_members, created_at, updated_at }
  members: new Map(),             // `${partyId}:${charId}` -> { party_id, character_id, status, invited_by, joined_at, updated_at }
  trades: new Map(),              // tradeId -> { id, room_code, status, offer_version, initiator_character_id, partner_character_id, initiator_cur, partner_cur, initiator_confirmed, partner_confirmed, created_at, updated_at, completed_at }
  tradeItems: new Map(),          // tradeId -> Array<{ id, character_item_id, owner_character_id, item_id, enchant, enhance, qty, equip_slot, bag_slot, durability }>
  mails: new Map(),               // mailId -> { id, room_code, sender_character_id, sender_name, recipient_character_id, recipient_name, title, body, attached_cur, is_read, read_at, claimed_at, deleted_at, status, created_at, updated_at }
  mailItems: new Map(),           // mailId -> Array<{ id, item_id, qty, enhance, enchant, equip_slot, durability, is_equipment }>
  guilds: new Map(),              // guildId -> { id, room_code, name, notice, level, status, leader_character_id, warehouse_cur, max_members, created_at, updated_at }
  guildMembers: new Map(),        // `${guildId}:${charId}` -> { guild_id, character_id, role, status, joined_at, updated_at }
  guildWarehouseItems: new Map(), // guildId -> Array<{ id, item_id, qty, enhance, equip_slot, durability, is_equipment, deposited_by, created_at, updated_at }>
  actors: new Map()               // characterId -> { id, room_code, name, class_id, level, exp, cur, enhance_sum, items: Array<item> }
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
  if (existing && options?.overwriteActor !== true) {
    return existing;
  }
  const roomCode = String(actorInput.roomCode || sess?.roomCode || existing?.room_code || 'main').trim() || 'main';
  const name = String(actorInput.name || actorInput.nickname || sess?.nickname || existing?.name || '모험가').trim() || '모험가';
  const classId = String(actorInput.classId || actorInput.class_id || existing?.class_id || 'knight');
  const level = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(actorInput.level ?? existing?.level ?? 1) || 1)));
  const exp = Math.max(0, Math.floor(Number(actorInput.exp ?? existing?.exp ?? 0) || 0));
  const cur = Math.max(0, Math.floor(Number(actorInput.cur ?? actorInput.gold ?? existing?.cur ?? 5000) || 0));
  const enhanceSum = Math.max(0, Math.floor(Number(actorInput.enhanceSum ?? existing?.enhance_sum ?? 0) || 0));
  const items = Array.isArray(actorInput.items)
    ? actorInput.items.map((it, idx) => ({
        id: Number(it.id ?? it.character_item_id ?? localState.itemSeq++),
        item_id: String(it.item_id || it.itemId || ''),
        enhance: Math.max(0, Math.floor(Number(it.enchant ?? it.enhance ?? 0) || 0)),
        qty: Math.max(1, Math.floor(Number(it.qty ?? 1) || 1)),
        bag_slot:
          it.bag_slot === null || it.bag_slot === undefined
            ? it.equipped
              ? null
              : idx
            : Number(it.bag_slot),
        equip_slot: it.equip_slot || null,
        equipped: Boolean(it.equipped),
        durability: Math.max(0, Math.floor(Number(it.durability ?? 100) || 100)),
        bound: Boolean(it.bound)
      }))
    : existing?.items || [];

  const record = {
    id,
    room_code: roomCode,
    name,
    class_id: classId,
    level,
    exp,
    cur,
    enhance_sum: enhanceSum,
    items
  };
  localState.actors.set(id, record);
  return record;
}

function registerLocalCharacter(actor) {
  return resolveLocalActor({ actor, overwriteActor: true });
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

// ---- 오프라인/로컬 1:1 거래 폴백 구현 (서버 권위 0008 RPC와 동일 규칙·스키마) ----
function getLocalOpenTradeFor(characterId, excludeTradeId = null) {
  for (const t of localState.trades.values()) {
    if (excludeTradeId && t.id === excludeTradeId) continue;
    if (
      (t.status === 'requested' || t.status === 'active') &&
      (t.initiator_character_id === characterId || t.partner_character_id === characterId)
    ) {
      return t;
    }
  }
  return null;
}

function buildLocalTradeState(callerId, tradeId = null) {
  let trade = null;
  if (tradeId) {
    trade = localState.trades.get(String(tradeId)) || null;
    if (!trade) {
      return { ok: false, offline: true, code: 'TRADE_NOT_FOUND', error: '거래를 찾을 수 없습니다.' };
    }
    if (callerId !== trade.initiator_character_id && callerId !== trade.partner_character_id) {
      return { ok: false, offline: true, code: 'NOT_TRADE_PARTICIPANT', error: '거래 참여자만 조회할 수 있습니다.' };
    }
  } else {
    trade = getLocalOpenTradeFor(callerId);
    if (!trade) {
      return {
        ok: true,
        offline: true,
        character_id: callerId,
        trade: null,
        initiator_items: [],
        partner_items: []
      };
    }
  }

  const initActor = localState.actors.get(trade.initiator_character_id);
  const partActor = localState.actors.get(trade.partner_character_id);
  const allItems = localState.tradeItems.get(trade.id) || [];

  return {
    ok: true,
    offline: true,
    character_id: callerId,
    trade: {
      id: trade.id,
      room_code: trade.room_code,
      status: trade.status,
      offer_version: trade.offer_version,
      initiator_character_id: trade.initiator_character_id,
      initiator_name: initActor?.name || '',
      partner_character_id: trade.partner_character_id,
      partner_name: partActor?.name || '',
      initiator_cur: trade.initiator_cur,
      partner_cur: trade.partner_cur,
      initiator_confirmed: trade.initiator_confirmed,
      partner_confirmed: trade.partner_confirmed,
      created_at: trade.created_at,
      updated_at: trade.updated_at,
      completed_at: trade.completed_at
    },
    initiator_items: allItems
      .filter((it) => it.owner_character_id === trade.initiator_character_id)
      .map((it) => ({ ...it })),
    partner_items: allItems
      .filter((it) => it.owner_character_id === trade.partner_character_id)
      .map((it) => ({ ...it }))
  };
}

function localRequestTrade(targetCharacterId, options) {
  const caller = resolveLocalActor(options);
  const targetId = String(targetCharacterId || '').trim();
  if (!targetId) {
    return { ok: false, offline: true, code: 'INVALID_TARGET', error: '거래 대상 식별자가 필요합니다.' };
  }
  if (targetId === caller.id) {
    return { ok: false, offline: true, code: 'SELF_TRADE_NOT_ALLOWED', error: '자기 자신과는 거래할 수 없습니다.' };
  }

  let target = localState.actors.get(targetId);
  if (!target) {
    target = registerLocalCharacter({
      id: targetId,
      roomCode: caller.room_code,
      name: options?.targetName || `거래상대_${targetId.slice(0, 4)}`
    });
  }
  if (target.room_code !== caller.room_code) {
    return { ok: false, offline: true, code: 'TARGET_NOT_FOUND', error: '같은 방의 캐릭터만 거래할 수 있습니다.' };
  }

  if (getLocalOpenTradeFor(caller.id) || getLocalOpenTradeFor(target.id)) {
    return {
      ok: false,
      offline: true,
      code: 'CHARACTER_IN_ACTIVE_TRADE',
      error: '이미 진행 중인 거래가 있습니다.'
    };
  }

  const tradeId = `local_trade_${localState.seq++}`;
  const ts = nowIso();
  localState.trades.set(tradeId, {
    id: tradeId,
    room_code: caller.room_code,
    status: 'requested',
    offer_version: 0,
    initiator_character_id: caller.id,
    partner_character_id: target.id,
    initiator_cur: 0,
    partner_cur: 0,
    initiator_confirmed: false,
    partner_confirmed: false,
    created_at: ts,
    updated_at: ts,
    completed_at: null
  });
  localState.tradeItems.set(tradeId, []);

  return {
    ...buildLocalTradeState(caller.id, tradeId),
    trade_id: tradeId,
    status: 'requested'
  };
}

function localRespondTrade(tradeId, accept, options) {
  const caller = resolveLocalActor(options);
  const cleanId = String(tradeId || '').trim();
  const trade = localState.trades.get(cleanId);
  if (!trade) {
    return { ok: false, offline: true, code: 'TRADE_NOT_FOUND', error: '거래를 찾을 수 없습니다.' };
  }
  if (caller.id !== trade.partner_character_id) {
    return { ok: false, offline: true, code: 'NOT_TRADE_PARTNER', error: '거래 수신자만 응답할 수 있습니다.' };
  }
  if (trade.status !== 'requested') {
    return { ok: false, offline: true, code: 'INVALID_TRADE_STATE', status: trade.status, error: '요청 대기 상태의 거래가 아닙니다.' };
  }

  const ts = nowIso();
  if (!accept) {
    trade.status = 'cancelled';
    trade.updated_at = ts;
    return { ok: true, offline: true, trade_id: cleanId, accepted: false, status: 'cancelled' };
  }

  if (
    getLocalOpenTradeFor(trade.initiator_character_id, cleanId) ||
    getLocalOpenTradeFor(trade.partner_character_id, cleanId)
  ) {
    return { ok: false, offline: true, code: 'CHARACTER_IN_ACTIVE_TRADE', error: '참여자가 다른 거래를 진행 중입니다.' };
  }

  trade.status = 'active';
  trade.updated_at = ts;

  return {
    ...buildLocalTradeState(caller.id, cleanId),
    trade_id: cleanId,
    accepted: true,
    status: 'active'
  };
}

function localSetTradeOffer(tradeId, curAmount, rawItems, options) {
  const caller = resolveLocalActor(options);
  const cleanId = String(tradeId || '').trim();
  const trade = localState.trades.get(cleanId);
  if (!trade) {
    return { ok: false, offline: true, code: 'TRADE_NOT_FOUND', error: '거래를 찾을 수 없습니다.' };
  }
  const isInitiator = caller.id === trade.initiator_character_id;
  if (!isInitiator && caller.id !== trade.partner_character_id) {
    return { ok: false, offline: true, code: 'NOT_TRADE_PARTICIPANT', error: '거래 참여자만 오퍼를 등록할 수 있습니다.' };
  }
  if (trade.status !== 'active') {
    return { ok: false, offline: true, code: 'TRADE_NOT_ACTIVE', status: trade.status, error: '활성 거래 상태에서만 오퍼를 수정할 수 있습니다.' };
  }

  const offerCur = Math.floor(Number(curAmount ?? 0));
  if (!Number.isFinite(offerCur) || offerCur < 0 || offerCur > MAX_TRADE_CUR_AMOUNT) {
    return { ok: false, offline: true, code: 'INVALID_AMOUNT', error: '유효하지 않은 크로니아 금액입니다.' };
  }
  if (offerCur > caller.cur) {
    return {
      ok: false,
      offline: true,
      code: 'INSUFFICIENT_CURRENCY',
      available_cur: caller.cur,
      requested_cur: offerCur,
      error: '보유 크로니아가 부족합니다.'
    };
  }

  if (!Array.isArray(rawItems) || rawItems.length > MAX_TRADE_OFFER_ITEMS) {
    return { ok: false, offline: true, code: 'INVALID_ITEMS', error: '등록 가능한 아이템 개수를 초과했습니다.' };
  }

  const usedIds = new Set();
  const usedSlots = new Set();
  const validated = [];

  for (const elem of rawItems) {
    if (!elem || typeof elem !== 'object') {
      return { ok: false, offline: true, code: 'INVALID_ITEMS', error: '아이템 형식이 올바르지 않습니다.' };
    }
    const reqRowId = elem.character_item_id ?? elem.item_row_id ?? elem.id ?? null;
    const reqSlot = elem.bag_slot !== undefined && elem.bag_slot !== null ? Number(elem.bag_slot) : null;
    const reqItemId = elem.item_id ? String(elem.item_id).trim() : '';
    const reqEnchant =
      typeof elem.enchant === 'number'
        ? Math.floor(elem.enchant)
        : typeof elem.enhance === 'number'
          ? Math.floor(elem.enhance)
          : null;
    const reqQty = Math.floor(Number(elem.qty ?? 1));
    if (!Number.isFinite(reqQty) || reqQty <= 0 || reqQty > 9999) {
      return { ok: false, offline: true, code: 'INVALID_ITEM_QTY', error: '아이템 수량이 올바르지 않습니다.' };
    }

    let found = null;
    if (reqRowId !== null) {
      found = caller.items.find((it) => Number(it.id) === Number(reqRowId)) || null;
      if (!found) {
        return { ok: false, offline: true, code: 'ITEM_NOT_OWNED', error: '보유하지 않은 아이템입니다.' };
      }
      if (found.equipped) {
        return { ok: false, offline: true, code: 'ITEM_EQUIPPED', item_id: found.item_id, error: '장착 중인 장비는 거래할 수 없습니다.' };
      }
    } else if (reqSlot !== null) {
      found = caller.items.find((it) => !it.equipped && Number(it.bag_slot) === reqSlot) || null;
      if (!found) {
        return { ok: false, offline: true, code: 'ITEM_NOT_OWNED', error: '해당 슬롯에 아이템이 없습니다.' };
      }
    } else if (reqItemId) {
      found =
        caller.items.find(
          (it) =>
            !it.equipped &&
            Number(it.bag_slot ?? 0) < 100 &&
            it.item_id === reqItemId &&
            (reqEnchant === null || it.enhance === reqEnchant) &&
            !usedIds.has(it.id)
        ) || null;
      if (!found) {
        const equippedMatch = caller.items.find(
          (it) =>
            it.equipped &&
            it.item_id === reqItemId &&
            (reqEnchant === null || it.enhance === reqEnchant)
        );
        if (equippedMatch) {
          return { ok: false, offline: true, code: 'ITEM_EQUIPPED', item_id: reqItemId, error: '장착 중인 장비는 거래할 수 없습니다.' };
        }
        return { ok: false, offline: true, code: 'ITEM_NOT_OWNED', item_id: reqItemId, error: '보유하지 않은 아이템입니다.' };
      }
    } else {
      return { ok: false, offline: true, code: 'INVALID_ITEMS', error: '아이템 식별 정보가 필요합니다.' };
    }

    if (Number(found.bag_slot ?? 0) >= 100) {
      return { ok: false, offline: true, code: 'ITEM_IN_WAREHOUSE', error: '창고 보관 아이템은 먼저 인벤토리로 꺼내야 합니다.' };
    }
    if (found.bound) {
      return { ok: false, offline: true, code: 'ITEM_BOUND', error: '귀속 아이템은 거래할 수 없습니다.' };
    }
    if (reqItemId && found.item_id !== reqItemId) {
      return { ok: false, offline: true, code: 'ITEM_MISMATCH', error: '아이템 정보가 일치하지 않습니다.' };
    }
    if (reqEnchant !== null && found.enhance !== reqEnchant) {
      return { ok: false, offline: true, code: 'ITEM_MISMATCH', error: '강화 수치가 일치하지 않습니다.' };
    }
    if (found.qty < reqQty) {
      return { ok: false, offline: true, code: 'INSUFFICIENT_ITEM_QTY', error: '아이템 수량이 부족합니다.' };
    }
    if (usedIds.has(found.id) || (found.bag_slot !== null && usedSlots.has(found.bag_slot))) {
      return { ok: false, offline: true, code: 'DUPLICATE_TRADE_ITEM', error: '동일 인벤토리 슬롯을 중복 등록할 수 없습니다.' };
    }

    usedIds.add(found.id);
    if (found.bag_slot !== null) usedSlots.add(found.bag_slot);

    validated.push({
      id: localState.itemSeq++,
      character_item_id: found.id,
      owner_character_id: caller.id,
      item_id: found.item_id,
      enchant: found.enhance,
      enhance: found.enhance,
      qty: reqQty,
      equip_slot: found.equip_slot,
      bag_slot: found.bag_slot,
      durability: found.durability
    });
  }

  const prevOtherSide = (localState.tradeItems.get(cleanId) || []).filter(
    (it) => it.owner_character_id !== caller.id
  );
  localState.tradeItems.set(cleanId, [...prevOtherSide, ...validated]);

  if (isInitiator) {
    trade.initiator_cur = offerCur;
  } else {
    trade.partner_cur = offerCur;
  }
  trade.initiator_confirmed = false;
  trade.partner_confirmed = false;
  trade.offer_version += 1;
  trade.updated_at = nowIso();

  return {
    ...buildLocalTradeState(caller.id, cleanId),
    trade_id: cleanId,
    offer_version: trade.offer_version,
    confirmations_reset: true
  };
}

function localConfirmTrade(tradeId, expectedVersion, options) {
  const caller = resolveLocalActor(options);
  const cleanId = String(tradeId || '').trim();
  const trade = localState.trades.get(cleanId);
  if (!trade) {
    return { ok: false, offline: true, code: 'TRADE_NOT_FOUND', error: '거래를 찾을 수 없습니다.' };
  }
  const isInitiator = caller.id === trade.initiator_character_id;
  if (!isInitiator && caller.id !== trade.partner_character_id) {
    return { ok: false, offline: true, code: 'NOT_TRADE_PARTICIPANT', error: '거래 참여자만 확정할 수 있습니다.' };
  }

  if (trade.status === 'completed') {
    return {
      ok: true,
      offline: true,
      trade_id: cleanId,
      status: 'completed',
      settled: false,
      already_completed: true,
      offer_version: trade.offer_version
    };
  }
  if (trade.status === 'cancelled') {
    return { ok: false, offline: true, code: 'TRADE_CANCELLED', status: 'cancelled', error: '취소된 거래입니다.' };
  }
  if (trade.status !== 'active') {
    return { ok: false, offline: true, code: 'TRADE_NOT_ACTIVE', status: trade.status, error: '활성 거래가 아닙니다.' };
  }
  if (
    expectedVersion !== null &&
    expectedVersion !== undefined &&
    Math.floor(Number(expectedVersion)) !== trade.offer_version
  ) {
    return {
      ok: false,
      offline: true,
      code: 'OFFER_VERSION_MISMATCH',
      expected_version: Math.floor(Number(expectedVersion)),
      current_version: trade.offer_version,
      error: '오퍼가 변경되어 확정이 취소되었습니다.'
    };
  }

  if (isInitiator) {
    trade.initiator_confirmed = true;
  } else {
    trade.partner_confirmed = true;
  }
  trade.updated_at = nowIso();

  if (!(trade.initiator_confirmed && trade.partner_confirmed)) {
    return {
      ok: true,
      offline: true,
      trade_id: cleanId,
      status: 'waiting_partner',
      settled: false,
      initiator_confirmed: trade.initiator_confirmed,
      partner_confirmed: trade.partner_confirmed,
      offer_version: trade.offer_version
    };
  }

  const initActor = localState.actors.get(trade.initiator_character_id);
  const partActor = localState.actors.get(trade.partner_character_id);
  if (!initActor || !partActor) {
    return { ok: false, offline: true, code: 'PARTICIPANT_UNAVAILABLE', error: '거래 상대를 찾을 수 없습니다.' };
  }

  if (initActor.cur < trade.initiator_cur || partActor.cur < trade.partner_cur) {
    trade.initiator_confirmed = false;
    trade.partner_confirmed = false;
    trade.offer_version += 1;
    return { ok: false, offline: true, code: 'INSUFFICIENT_CURRENCY', error: '정산 시점 크로니아가 부족합니다.' };
  }

  const offered = localState.tradeItems.get(cleanId) || [];
  for (const ti of offered) {
    const owner = ti.owner_character_id === initActor.id ? initActor : partActor;
    const src = owner.items.find((it) => Number(it.id) === Number(ti.character_item_id));
    if (!src || src.equipped || src.bound || src.item_id !== ti.item_id || src.enhance !== ti.enchant || src.qty < ti.qty) {
      trade.initiator_confirmed = false;
      trade.partner_confirmed = false;
      trade.offer_version += 1;
      return {
        ok: false,
        offline: true,
        code: src?.equipped ? 'ITEM_EQUIPPED' : 'ITEM_STATE_CHANGED',
        error: '등록 아이템 상태가 변경되어 정산이 중단되었습니다.'
      };
    }
  }

  // 원자적 정산
  initActor.cur = initActor.cur - trade.initiator_cur + trade.partner_cur;
  partActor.cur = partActor.cur - trade.partner_cur + trade.initiator_cur;

  const transferredItems = [];
  for (const ti of offered) {
    const sender = ti.owner_character_id === initActor.id ? initActor : partActor;
    const receiver = sender === initActor ? partActor : initActor;
    const srcIdx = sender.items.findIndex((it) => Number(it.id) === Number(ti.character_item_id));
    const src = sender.items[srcIdx];
    const isEquip = Boolean(src.equip_slot || src.enhance > 0 || Number(src.bag_slot ?? 0) >= 50);

    if (src.qty === ti.qty) {
      sender.items.splice(srcIdx, 1);
    } else {
      src.qty -= ti.qty;
    }

    if (isEquip) {
      let nextSlot = 50;
      const used = new Set(receiver.items.filter((i) => !i.equipped).map((i) => i.bag_slot));
      while (used.has(nextSlot) && nextSlot <= 99) nextSlot += 1;
      receiver.items.push({
        ...src,
        id: src.qty === ti.qty ? src.id : localState.itemSeq++,
        qty: ti.qty,
        equipped: false,
        bag_slot: nextSlot
      });
    } else {
      const stack = receiver.items.find(
        (i) => !i.equipped && !i.equip_slot && i.enhance === 0 && !i.bound && i.item_id === src.item_id
      );
      if (stack) {
        stack.qty += ti.qty;
      } else {
        let nextSlot = 0;
        const used = new Set(receiver.items.filter((i) => !i.equipped).map((i) => i.bag_slot));
        while (used.has(nextSlot) && nextSlot <= 49) nextSlot += 1;
        receiver.items.push({
          ...src,
          id: localState.itemSeq++,
          qty: ti.qty,
          enhance: 0,
          equip_slot: null,
          equipped: false,
          bag_slot: nextSlot
        });
      }
    }

    transferredItems.push({
      from_character_id: sender.id,
      to_character_id: receiver.id,
      item_id: ti.item_id,
      enchant: ti.enchant,
      qty: ti.qty
    });
  }

  const ts = nowIso();
  trade.status = 'completed';
  trade.completed_at = ts;
  trade.updated_at = ts;

  return {
    ok: true,
    offline: true,
    trade_id: cleanId,
    status: 'completed',
    settled: true,
    offer_version: trade.offer_version,
    initiator_cur_after: initActor.cur,
    partner_cur_after: partActor.cur,
    transferred_items: transferredItems
  };
}

function localCancelTrade(tradeId, options) {
  const caller = resolveLocalActor(options);
  const cleanId = String(tradeId || '').trim();
  const trade = localState.trades.get(cleanId);
  if (!trade) {
    return { ok: false, offline: true, code: 'TRADE_NOT_FOUND', error: '거래를 찾을 수 없습니다.' };
  }
  if (caller.id !== trade.initiator_character_id && caller.id !== trade.partner_character_id) {
    return { ok: false, offline: true, code: 'NOT_TRADE_PARTICIPANT', error: '거래 참여자만 취소할 수 있습니다.' };
  }
  if (trade.status === 'completed') {
    return { ok: false, offline: true, code: 'TRADE_ALREADY_COMPLETED', status: 'completed', error: '이미 완료된 거래는 취소할 수 없습니다.' };
  }
  trade.status = 'cancelled';
  trade.initiator_confirmed = false;
  trade.partner_confirmed = false;
  trade.updated_at = nowIso();
  return { ok: true, offline: true, trade_id: cleanId, status: 'cancelled' };
}

// ---- 공개 1:1 거래 메서드 6종 ----
export async function requestTrade(targetCharacterId, options = {}) {
  const res = await callSocialRpc(
    'api_trade_request',
    { p_target_character_id: targetCharacterId },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localRequestTrade(targetCharacterId, options);
  }
  return res;
}

export async function respondTrade(tradeId, accept = true, options = {}) {
  const res = await callSocialRpc(
    'api_trade_respond',
    { p_trade_id: tradeId, p_accept: Boolean(accept) },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localRespondTrade(tradeId, Boolean(accept), options);
  }
  return res;
}

export async function setTradeOffer(tradeId, offerOrCur = {}, maybeItemsOrOpts = {}, maybeOpts = {}) {
  let cur = 0;
  let items = [];
  let options = {};

  if (typeof offerOrCur === 'number') {
    cur = Math.floor(offerOrCur);
    items = Array.isArray(maybeItemsOrOpts) ? maybeItemsOrOpts : [];
    options = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
  } else {
    const offerObj = offerOrCur && typeof offerOrCur === 'object' ? offerOrCur : {};
    cur = Math.floor(Number(offerObj.cur ?? offerObj.cronia ?? 0) || 0);
    items = Array.isArray(offerObj.items) ? offerObj.items : [];
    options = maybeItemsOrOpts && typeof maybeItemsOrOpts === 'object' ? maybeItemsOrOpts : {};
  }

  const res = await callSocialRpc(
    'api_trade_set_offer',
    {
      p_trade_id: tradeId,
      p_cur: cur,
      p_items: items
    },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localSetTradeOffer(tradeId, cur, items, options);
  }
  return res;
}

export async function confirmTrade(tradeId, expectedVersion = null, options = {}) {
  const cleanExpected =
    expectedVersion === null || expectedVersion === undefined
      ? null
      : Math.floor(Number(expectedVersion));
  const res = await callSocialRpc(
    'api_trade_confirm',
    {
      p_trade_id: tradeId,
      p_expected_version: Number.isFinite(cleanExpected) ? cleanExpected : null
    },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localConfirmTrade(tradeId, cleanExpected, options);
  }
  return res;
}

export async function cancelTrade(tradeId, options = {}) {
  const res = await callSocialRpc('api_trade_cancel', { p_trade_id: tradeId }, options);
  if (shouldFallbackOffline(res, options)) {
    return localCancelTrade(tradeId, options);
  }
  return res;
}

export async function getTradeState(tradeId = null, options = {}) {
  const res = await callSocialRpc(
    'api_trade_get_state',
    { p_trade_id: tradeId || null },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    const actor = resolveLocalActor(options);
    return buildLocalTradeState(actor.id, tradeId || null);
  }
  return res;
}

// ---- 오프라인/로컬 에스크로 우편 폴백 구현 (서버 권위 0009 RPC와 동일 규칙·스키마) ----
function formatLocalMailSummary(mail, callerId) {
  const items = (localState.mailItems.get(mail.id) || []).map((mi) => ({
    id: mi.id,
    item_id: mi.item_id,
    qty: mi.qty,
    enhance: mi.enhance,
    enchant: mi.enhance,
    equip_slot: mi.equip_slot,
    durability: mi.durability
  }));
  const hasAttachments = mail.attached_cur > 0 || items.length > 0;
  const canClaim =
    hasAttachments &&
    mail.claimed_at === null &&
    mail.deleted_at === null &&
    mail.recipient_character_id === callerId;

  return {
    id: mail.id,
    mail_id: mail.id,
    sender_character_id: mail.sender_character_id,
    sender_name: mail.sender_name,
    recipient_character_id: mail.recipient_character_id,
    recipient_name: mail.recipient_name,
    title: mail.title,
    body: mail.body,
    attached_cur: mail.attached_cur,
    cur: mail.attached_cur,
    items,
    is_read: mail.is_read,
    read_at: mail.read_at,
    claimed_at: mail.claimed_at,
    status: mail.status,
    has_attachments: hasAttachments,
    can_claim: canClaim,
    created_at: mail.created_at
  };
}

function localSendMail(payload, options) {
  const sender = resolveLocalActor(options);
  const cleanTitle = String(payload?.title ?? payload?.subject ?? '').trim();
  const cleanBody = String(payload?.body ?? '');
  const attachCur = Math.floor(Number(payload?.cur ?? payload?.cronia ?? 0));
  const rawItems = payload?.items ?? [];

  if (cleanTitle.length < 1 || cleanTitle.length > 80) {
    return { ok: false, offline: true, code: 'INVALID_TITLE', error: 'INVALID_TITLE' };
  }
  if (cleanBody.length > 500) {
    return { ok: false, offline: true, code: 'INVALID_BODY', error: 'INVALID_BODY' };
  }
  if (!Number.isFinite(attachCur) || attachCur < 0 || attachCur > MAX_TRADE_CUR_AMOUNT) {
    return { ok: false, offline: true, code: 'INVALID_AMOUNT', error: 'INVALID_AMOUNT' };
  }
  if (!Array.isArray(rawItems)) {
    return { ok: false, offline: true, code: 'INVALID_ITEMS', error: 'INVALID_ITEMS' };
  }
  if (rawItems.length > MAX_MAIL_ATTACHMENTS) {
    return { ok: false, offline: true, code: 'TOO_MANY_ATTACHMENTS', error: 'TOO_MANY_ATTACHMENTS' };
  }

  const recipIdArg = payload?.recipientCharacterId ?? payload?.recipientId ?? null;
  const recipNameArg = String(payload?.recipientName ?? payload?.toName ?? '').trim();

  let recipient = null;
  if (recipIdArg) {
    if (String(recipIdArg) === sender.id) {
      return { ok: false, offline: true, code: 'SELF_MAIL_NOT_ALLOWED', error: 'SELF_MAIL_NOT_ALLOWED' };
    }
    const cand = localState.actors.get(String(recipIdArg));
    if (cand && cand.room_code === sender.room_code) {
      recipient = cand;
    }
  } else if (recipNameArg) {
    if (recipNameArg === sender.name) {
      return { ok: false, offline: true, code: 'SELF_MAIL_NOT_ALLOWED', error: 'SELF_MAIL_NOT_ALLOWED' };
    }
    for (const cand of localState.actors.values()) {
      if (cand.room_code === sender.room_code && cand.name === recipNameArg) {
        recipient = cand;
        break;
      }
    }
  }

  if (!recipient) {
    return { ok: false, offline: true, code: 'RECIPIENT_NOT_FOUND', error: 'RECIPIENT_NOT_FOUND' };
  }
  if (recipient.id === sender.id) {
    return { ok: false, offline: true, code: 'SELF_MAIL_NOT_ALLOWED', error: 'SELF_MAIL_NOT_ALLOWED' };
  }

  if (sender.cur < attachCur) {
    return {
      ok: false,
      offline: true,
      code: 'INSUFFICIENT_CURRENCY',
      error: 'INSUFFICIENT_CURRENCY',
      available_cur: sender.cur,
      requested_cur: attachCur
    };
  }

  const usedIds = new Set();
  const usedSlots = new Set();
  const escrowPlan = [];

  for (const elem of rawItems) {
    if (!elem || typeof elem !== 'object') {
      return { ok: false, offline: true, code: 'INVALID_ITEMS', error: 'INVALID_ITEMS' };
    }
    const reqRowId = elem.character_item_id ?? elem.item_row_id ?? elem.id ?? null;
    const reqSlot = elem.bag_slot !== undefined && elem.bag_slot !== null ? Number(elem.bag_slot) : null;
    const reqItemId = elem.item_id ? String(elem.item_id).trim() : '';
    const reqEnhance =
      typeof elem.enhance === 'number'
        ? Math.floor(elem.enhance)
        : typeof elem.enchant === 'number'
          ? Math.floor(elem.enchant)
          : null;
    const reqQty = Math.floor(Number(elem.qty ?? 1));
    if (!Number.isFinite(reqQty) || reqQty <= 0 || reqQty > 9999) {
      return { ok: false, offline: true, code: 'INVALID_ITEM_QTY', error: 'INVALID_ITEM_QTY' };
    }

    let found = null;
    if (reqRowId !== null) {
      found = sender.items.find((it) => Number(it.id) === Number(reqRowId)) || null;
      if (!found) {
        return { ok: false, offline: true, code: 'ITEM_NOT_OWNED', error: 'ITEM_NOT_OWNED' };
      }
      if (found.equipped) {
        return { ok: false, offline: true, code: 'ITEM_EQUIPPED', error: 'ITEM_EQUIPPED', item_id: found.item_id };
      }
    } else if (reqSlot !== null) {
      found = sender.items.find((it) => !it.equipped && Number(it.bag_slot) === reqSlot) || null;
      if (!found) {
        return { ok: false, offline: true, code: 'ITEM_NOT_OWNED', error: 'ITEM_NOT_OWNED' };
      }
    } else if (reqItemId) {
      found =
        sender.items.find(
          (it) =>
            !it.equipped &&
            Number(it.bag_slot ?? 0) < 100 &&
            it.item_id === reqItemId &&
            (reqEnhance === null || it.enhance === reqEnhance) &&
            !usedIds.has(it.id)
        ) || null;
      if (!found) {
        const eqMatch = sender.items.find(
          (it) =>
            it.equipped &&
            it.item_id === reqItemId &&
            (reqEnhance === null || it.enhance === reqEnhance)
        );
        if (eqMatch) {
          return { ok: false, offline: true, code: 'ITEM_EQUIPPED', error: 'ITEM_EQUIPPED', item_id: reqItemId };
        }
        return { ok: false, offline: true, code: 'ITEM_NOT_OWNED', error: 'ITEM_NOT_OWNED', item_id: reqItemId };
      }
    } else {
      return { ok: false, offline: true, code: 'INVALID_ITEMS', error: 'INVALID_ITEMS' };
    }

    if (Number(found.bag_slot ?? 0) >= 100) {
      return { ok: false, offline: true, code: 'ITEM_IN_WAREHOUSE', error: 'ITEM_IN_WAREHOUSE' };
    }
    if (found.bound) {
      return { ok: false, offline: true, code: 'ITEM_BOUND', error: 'ITEM_BOUND' };
    }
    if (reqItemId && found.item_id !== reqItemId) {
      return { ok: false, offline: true, code: 'ITEM_MISMATCH', error: 'ITEM_MISMATCH' };
    }
    if (reqEnhance !== null && found.enhance !== reqEnhance) {
      return { ok: false, offline: true, code: 'ITEM_MISMATCH', error: 'ITEM_MISMATCH' };
    }
    if (found.qty < reqQty) {
      return { ok: false, offline: true, code: 'INSUFFICIENT_ITEM_QTY', error: 'INSUFFICIENT_ITEM_QTY' };
    }
    if (usedIds.has(found.id) || (found.bag_slot !== null && usedSlots.has(found.bag_slot))) {
      return { ok: false, offline: true, code: 'DUPLICATE_ATTACHMENT', error: 'DUPLICATE_ATTACHMENT' };
    }

    usedIds.add(found.id);
    if (found.bag_slot !== null) usedSlots.add(found.bag_slot);
    escrowPlan.push({
      src: found,
      qty: reqQty,
      is_equipment: Boolean(found.equip_slot || found.enhance > 0 || Number(found.bag_slot ?? 0) >= 50)
    });
  }

  // 즉시 에스크로 차감
  sender.cur -= attachCur;
  const savedMailItems = [];
  for (const entry of escrowPlan) {
    if (entry.src.qty === entry.qty) {
      const idx = sender.items.findIndex((it) => it.id === entry.src.id);
      if (idx !== -1) sender.items.splice(idx, 1);
    } else {
      entry.src.qty -= entry.qty;
    }
    savedMailItems.push({
      id: localState.itemSeq++,
      item_id: entry.src.item_id,
      qty: entry.qty,
      enhance: entry.src.enhance,
      enchant: entry.src.enhance,
      equip_slot: entry.src.equip_slot || null,
      durability: entry.src.durability ?? 100,
      is_equipment: entry.is_equipment
    });
  }

  const mailId = `local_mail_${localState.seq++}`;
  const ts = nowIso();
  const mailRec = {
    id: mailId,
    room_code: sender.room_code,
    sender_character_id: sender.id,
    sender_name: sender.name,
    recipient_character_id: recipient.id,
    recipient_name: recipient.name,
    title: cleanTitle,
    body: cleanBody,
    attached_cur: attachCur,
    is_read: false,
    read_at: null,
    claimed_at: null,
    deleted_at: null,
    status: 'unread',
    created_at: ts,
    updated_at: ts
  };
  localState.mails.set(mailId, mailRec);
  localState.mailItems.set(mailId, savedMailItems);

  return {
    ok: true,
    offline: true,
    mail_id: mailId,
    sender_cur_after: sender.cur,
    mail: formatLocalMailSummary(mailRec, recipient.id)
  };
}

function localListMails(box, limit, options) {
  const caller = resolveLocalActor(options);
  const cleanBox = String(box || 'inbox').trim().toLowerCase();
  if (cleanBox !== 'inbox' && cleanBox !== 'sent') {
    return { ok: false, offline: true, code: 'INVALID_BOX', error: 'INVALID_BOX' };
  }
  const lim = Math.min(100, Math.max(1, Math.floor(Number(limit) || 50)));
  const all = Array.from(localState.mails.values()).filter((m) => {
    if (cleanBox === 'inbox') {
      return m.recipient_character_id === caller.id && m.deleted_at === null && m.status !== 'deleted';
    }
    return m.sender_character_id === caller.id;
  });
  all.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));

  return {
    ok: true,
    offline: true,
    box: cleanBox,
    mails: all.slice(0, lim).map((m) => formatLocalMailSummary(m, caller.id))
  };
}

function localReadMail(mailId, options) {
  const caller = resolveLocalActor(options);
  const mail = localState.mails.get(String(mailId || '').trim());
  if (!mail) {
    return { ok: false, offline: true, code: 'MAIL_NOT_FOUND', error: 'MAIL_NOT_FOUND' };
  }
  if (caller.id !== mail.sender_character_id && caller.id !== mail.recipient_character_id) {
    return { ok: false, offline: true, code: 'FORBIDDEN', error: 'FORBIDDEN' };
  }
  if (caller.id === mail.recipient_character_id && (mail.deleted_at !== null || mail.status === 'deleted')) {
    return { ok: false, offline: true, code: 'MAIL_DELETED', error: 'MAIL_DELETED' };
  }
  if (caller.id === mail.recipient_character_id && !mail.is_read) {
    const ts = nowIso();
    mail.is_read = true;
    mail.read_at = mail.read_at || ts;
    if (mail.status === 'unread') mail.status = 'read';
    mail.updated_at = ts;
  }
  return {
    ok: true,
    offline: true,
    mail: formatLocalMailSummary(mail, caller.id)
  };
}

function localClaimMail(mailId, options) {
  const caller = resolveLocalActor(options);
  const cleanId = String(mailId || '').trim();
  const mail = localState.mails.get(cleanId);
  if (!mail) {
    return { ok: false, offline: true, claimed: false, code: 'MAIL_NOT_FOUND', error: 'MAIL_NOT_FOUND' };
  }
  if (caller.id !== mail.recipient_character_id) {
    return {
      ok: false,
      offline: true,
      claimed: false,
      code: 'FORBIDDEN_NOT_RECIPIENT',
      error: 'FORBIDDEN_NOT_RECIPIENT'
    };
  }
  if (mail.deleted_at !== null || mail.status === 'deleted') {
    return { ok: false, offline: true, claimed: false, code: 'MAIL_DELETED', error: 'MAIL_DELETED' };
  }
  if (mail.claimed_at !== null) {
    return {
      ok: false,
      offline: true,
      claimed: false,
      already_claimed: true,
      code: 'MAIL_ALREADY_CLAIMED',
      error: 'MAIL_ALREADY_CLAIMED'
    };
  }

  const attachedItems = localState.mailItems.get(cleanId) || [];
  if (mail.attached_cur === 0 && attachedItems.length === 0) {
    return { ok: false, offline: true, claimed: false, code: 'NO_ATTACHMENTS', error: 'NO_ATTACHMENTS' };
  }

  caller.cur += mail.attached_cur;
  const claimedItems = [];

  for (const mi of attachedItems) {
    if (mi.is_equipment || mi.equip_slot || mi.enhance > 0) {
      let nextSlot = 50;
      const used = new Set(caller.items.filter((i) => !i.equipped).map((i) => i.bag_slot));
      while (used.has(nextSlot) && nextSlot <= 99) nextSlot += 1;
      caller.items.push({
        id: localState.itemSeq++,
        item_id: mi.item_id,
        enhance: mi.enhance,
        qty: mi.qty,
        bag_slot: nextSlot,
        equip_slot: mi.equip_slot || null,
        equipped: false,
        durability: mi.durability ?? 100,
        bound: false
      });
    } else {
      const stack = caller.items.find(
        (i) => !i.equipped && !i.equip_slot && i.enhance === 0 && !i.bound && i.item_id === mi.item_id
      );
      if (stack) {
        stack.qty += mi.qty;
      } else {
        let nextSlot = 0;
        const used = new Set(caller.items.filter((i) => !i.equipped).map((i) => i.bag_slot));
        while (used.has(nextSlot) && nextSlot <= 49) nextSlot += 1;
        caller.items.push({
          id: localState.itemSeq++,
          item_id: mi.item_id,
          enhance: 0,
          qty: mi.qty,
          bag_slot: nextSlot,
          equip_slot: null,
          equipped: false,
          durability: mi.durability ?? 100,
          bound: false
        });
      }
    }

    claimedItems.push({
      item_id: mi.item_id,
      qty: mi.qty,
      enhance: mi.enhance,
      enchant: mi.enhance,
      equip_slot: mi.equip_slot || null
    });
  }

  const ts = nowIso();
  mail.claimed_at = ts;
  mail.is_read = true;
  mail.read_at = mail.read_at || ts;
  mail.status = 'claimed';
  mail.updated_at = ts;

  return {
    ok: true,
    offline: true,
    mail_id: cleanId,
    claimed: true,
    already_claimed: false,
    claimed_cur: mail.attached_cur,
    recipient_cur_after: caller.cur,
    claimed_items: claimedItems
  };
}

function localDeleteMail(mailId, options) {
  const caller = resolveLocalActor(options);
  const cleanId = String(mailId || '').trim();
  const mail = localState.mails.get(cleanId);
  if (!mail) {
    return { ok: false, offline: true, code: 'MAIL_NOT_FOUND', error: 'MAIL_NOT_FOUND' };
  }
  if (caller.id !== mail.recipient_character_id) {
    return {
      ok: false,
      offline: true,
      code: 'FORBIDDEN_NOT_RECIPIENT',
      error: 'FORBIDDEN_NOT_RECIPIENT'
    };
  }
  if (mail.deleted_at !== null || mail.status === 'deleted') {
    return { ok: true, offline: true, mail_id: cleanId, deleted: true, already_deleted: true, status: 'deleted' };
  }

  const hasAtt = mail.attached_cur > 0 || (localState.mailItems.get(cleanId) || []).length > 0;
  if (hasAtt && mail.claimed_at === null) {
    return {
      ok: false,
      offline: true,
      code: 'UNCLAIMED_ATTACHMENTS',
      error: 'UNCLAIMED_ATTACHMENTS'
    };
  }

  const ts = nowIso();
  mail.deleted_at = ts;
  mail.status = 'deleted';
  mail.updated_at = ts;
  return { ok: true, offline: true, mail_id: cleanId, deleted: true, status: 'deleted' };
}

// ---- 공개 에스크로 우편 메서드 5종 ----
export async function sendMail(payload = {}, options = {}) {
  const recipientId = payload?.recipientCharacterId ?? payload?.recipientId ?? null;
  const recipientName = payload?.recipientName ?? payload?.toName ?? null;
  const title = String(payload?.title ?? payload?.subject ?? '');
  const body = String(payload?.body ?? '');
  const cur = Math.floor(Number(payload?.cur ?? payload?.cronia ?? 0) || 0);
  const items = Array.isArray(payload?.items) ? payload.items : [];

  const res = await callSocialRpc(
    'api_mail_send',
    {
      p_recipient_character_id: recipientId || null,
      p_recipient_name: recipientName ? String(recipientName) : null,
      p_title: title,
      p_body: body,
      p_cur: cur,
      p_items: items
    },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localSendMail(payload, options);
  }
  return res;
}

export async function listMails(boxOrOpts = 'inbox', limitOrOpts = 50, maybeOpts = {}) {
  let box = 'inbox';
  let limit = 50;
  let options = {};

  if (boxOrOpts && typeof boxOrOpts === 'object') {
    box = String(boxOrOpts.box || 'inbox');
    limit = Math.floor(Number(boxOrOpts.limit ?? 50) || 50);
    options = limitOrOpts && typeof limitOrOpts === 'object' ? limitOrOpts : {};
  } else {
    box = String(boxOrOpts || 'inbox');
    if (limitOrOpts && typeof limitOrOpts === 'object') {
      options = limitOrOpts;
    } else {
      limit = Math.floor(Number(limitOrOpts ?? 50) || 50);
      options = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
    }
  }

  const res = await callSocialRpc(
    'api_mail_list',
    { p_box: box, p_limit: limit },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localListMails(box, limit, options);
  }
  return res;
}

export async function readMail(mailId, options = {}) {
  const res = await callSocialRpc('api_mail_read', { p_mail_id: mailId }, options);
  if (shouldFallbackOffline(res, options)) {
    return localReadMail(mailId, options);
  }
  return res;
}

export async function claimMail(mailId, options = {}) {
  const res = await callSocialRpc('api_mail_claim', { p_mail_id: mailId }, options);
  if (shouldFallbackOffline(res, options)) {
    return localClaimMail(mailId, options);
  }
  return res;
}

export async function deleteMail(mailId, options = {}) {
  const res = await callSocialRpc('api_mail_delete', { p_mail_id: mailId }, options);
  if (shouldFallbackOffline(res, options)) {
    return localDeleteMail(mailId, options);
  }
  return res;
}

// ---- 오프라인/로컬 결의단(guild) 및 공용 창고 폴백 구현 (서버 권위 0010 RPC와 동일 규칙·스키마) ----
function getLocalJoinedGuildFor(characterId) {
  for (const gm of localState.guildMembers.values()) {
    if (gm.character_id === characterId && gm.status === 'joined') {
      const g = localState.guilds.get(gm.guild_id);
      if (g && g.status === 'active') {
        return { guild: g, member: gm };
      }
    }
  }
  return null;
}

function getLocalGuildMembersList(guildId) {
  const roleOrder = { leader: 0, officer: 1, member: 2 };
  const rows = [];
  for (const gm of localState.guildMembers.values()) {
    if (gm.guild_id === guildId && gm.status === 'joined') {
      const actor = localState.actors.get(gm.character_id) || {
        id: gm.character_id,
        name: '모험가',
        class_id: 'knight',
        level: 1
      };
      rows.push({ gm, actor });
    }
  }
  rows.sort((a, b) => {
    const rDiff = (roleOrder[a.gm.role] ?? 2) - (roleOrder[b.gm.role] ?? 2);
    if (rDiff !== 0) return rDiff;
    if (a.gm.joined_at !== b.gm.joined_at) {
      return a.gm.joined_at < b.gm.joined_at ? -1 : 1;
    }
    return a.actor.id.localeCompare(b.actor.id);
  });
  return rows;
}

function buildLocalGuildState(caller, targetGuildId = null) {
  const myMembership = getLocalJoinedGuildFor(caller.id);
  const myGuildId = myMembership?.guild?.id || null;
  const myRole = myMembership?.member?.role || null;

  const publicGuilds = Array.from(localState.guilds.values())
    .filter((g) => g.room_code === caller.room_code && g.status === 'active')
    .map((g) => {
      const leader = localState.actors.get(g.leader_character_id);
      const count = getLocalGuildMembersList(g.id).length;
      return {
        id: g.id,
        name: g.name,
        notice: g.notice,
        level: g.level,
        status: g.status,
        leader_character_id: g.leader_character_id,
        leader_name: leader?.name || '',
        member_count: count,
        max_members: g.max_members,
        created_at: g.created_at
      };
    });

  const resolvedId = targetGuildId ? String(targetGuildId) : myGuildId;
  if (!resolvedId) {
    return {
      ok: true,
      offline: true,
      character_id: caller.id,
      my_role: null,
      guild: null,
      members: [],
      warehouse_summary: null,
      public_guilds: publicGuilds
    };
  }

  const guild = localState.guilds.get(resolvedId);
  if (!guild) {
    return { ok: false, offline: true, code: 'GUILD_NOT_FOUND', error: 'GUILD_NOT_FOUND' };
  }

  const leaderActor = localState.actors.get(guild.leader_character_id);
  const memberEntries = getLocalGuildMembersList(guild.id);
  const membersJson = memberEntries.map(({ gm, actor }) => ({
    character_id: actor.id,
    name: actor.name,
    class: actor.class_id,
    class_id: actor.class_id,
    level: actor.level,
    role: gm.role,
    joined_at: gm.joined_at
  }));

  const isMyGuild = myGuildId === guild.id;
  const whItems = (localState.guildWarehouseItems.get(guild.id) || []).filter((i) => i.qty > 0);
  const whSummary = isMyGuild
    ? { warehouse_cur: guild.warehouse_cur, item_count: whItems.length }
    : null;

  return {
    ok: true,
    offline: true,
    character_id: caller.id,
    my_role: isMyGuild ? myRole : null,
    guild: {
      id: guild.id,
      room_code: guild.room_code,
      name: guild.name,
      notice: guild.notice,
      level: guild.level,
      status: guild.status,
      leader_character_id: guild.leader_character_id,
      leader_name: leaderActor?.name || '',
      member_count: membersJson.length,
      max_members: guild.max_members,
      warehouse_cur: isMyGuild ? guild.warehouse_cur : null,
      created_at: guild.created_at,
      updated_at: guild.updated_at
    },
    members: membersJson,
    warehouse_summary: whSummary,
    public_guilds: publicGuilds
  };
}

function localCreateGuild(name, notice, options) {
  const caller = resolveLocalActor(options);
  const cleanName = String(name ?? '').trim();
  const cleanNotice = String(notice ?? '').trim().slice(0, 200);

  if (cleanName.length < 2 || cleanName.length > 16) {
    return { ok: false, offline: true, code: 'INVALID_GUILD_NAME', error: 'INVALID_GUILD_NAME' };
  }
  if (getLocalJoinedGuildFor(caller.id)) {
    return { ok: false, offline: true, code: 'ALREADY_IN_GUILD', error: 'ALREADY_IN_GUILD' };
  }
  for (const g of localState.guilds.values()) {
    if (g.room_code === caller.room_code && g.name.trim().toLowerCase() === cleanName.toLowerCase()) {
      return { ok: false, offline: true, code: 'GUILD_NAME_TAKEN', error: 'GUILD_NAME_TAKEN' };
    }
  }
  if (caller.cur < GUILD_CREATION_FEE) {
    return {
      ok: false,
      offline: true,
      code: 'INSUFFICIENT_CURRENCY',
      error: 'INSUFFICIENT_CURRENCY',
      required_cur: GUILD_CREATION_FEE,
      available_cur: caller.cur
    };
  }

  caller.cur -= GUILD_CREATION_FEE;
  const guildId = `local_guild_${localState.seq++}`;
  const ts = nowIso();

  localState.guilds.set(guildId, {
    id: guildId,
    room_code: caller.room_code,
    name: cleanName,
    notice: cleanNotice,
    level: 1,
    status: 'active',
    leader_character_id: caller.id,
    warehouse_cur: 0,
    max_members: DEFAULT_GUILD_MAX_MEMBERS,
    created_at: ts,
    updated_at: ts
  });
  localState.guildMembers.set(`${guildId}:${caller.id}`, {
    guild_id: guildId,
    character_id: caller.id,
    role: 'leader',
    status: 'joined',
    joined_at: ts,
    updated_at: ts
  });
  localState.guildWarehouseItems.set(guildId, []);

  return {
    ...buildLocalGuildState(caller, guildId),
    guild_id: guildId,
    creation_fee: GUILD_CREATION_FEE,
    character_cur_after: caller.cur
  };
}

function localJoinGuild(guildId, options) {
  const caller = resolveLocalActor(options);
  const cleanId = String(guildId || '').trim();
  if (!cleanId) {
    return { ok: false, offline: true, code: 'INVALID_GUILD', error: 'INVALID_GUILD' };
  }
  const guild = localState.guilds.get(cleanId);
  if (!guild || guild.status !== 'active') {
    return { ok: false, offline: true, code: 'GUILD_NOT_ACTIVE', error: 'GUILD_NOT_ACTIVE' };
  }
  if (guild.room_code !== caller.room_code) {
    return { ok: false, offline: true, code: 'ROOM_MISMATCH', error: 'ROOM_MISMATCH' };
  }
  if (getLocalJoinedGuildFor(caller.id)) {
    return { ok: false, offline: true, code: 'ALREADY_IN_GUILD', error: 'ALREADY_IN_GUILD' };
  }
  const currentMembers = getLocalGuildMembersList(cleanId);
  if (currentMembers.length >= guild.max_members) {
    return {
      ok: false,
      offline: true,
      code: 'GUILD_FULL',
      error: 'GUILD_FULL',
      joined_count: currentMembers.length,
      max_members: guild.max_members
    };
  }

  const ts = nowIso();
  localState.guildMembers.set(`${cleanId}:${caller.id}`, {
    guild_id: cleanId,
    character_id: caller.id,
    role: 'member',
    status: 'joined',
    joined_at: ts,
    updated_at: ts
  });
  guild.updated_at = ts;

  return {
    ...buildLocalGuildState(caller, cleanId),
    guild_id: cleanId,
    role: 'member'
  };
}

function localSetGuildRole(targetCharacterId, newRole, options) {
  const caller = resolveLocalActor(options);
  const membership = getLocalJoinedGuildFor(caller.id);
  if (!membership) {
    return {
      ok: false,
      offline: true,
      status_code: 403,
      code: 'FORBIDDEN_NOT_GUILD_MEMBER',
      error: 'FORBIDDEN_NOT_GUILD_MEMBER'
    };
  }
  const { guild, member: callerGm } = membership;
  if (callerGm.role !== 'leader' || guild.leader_character_id !== caller.id) {
    return {
      ok: false,
      offline: true,
      status_code: 403,
      code: 'FORBIDDEN_INSUFFICIENT_ROLE',
      error: 'FORBIDDEN_INSUFFICIENT_ROLE'
    };
  }

  const cleanRole = String(newRole || '').trim().toLowerCase();
  if (!['leader', 'officer', 'member'].includes(cleanRole)) {
    return { ok: false, offline: true, code: 'INVALID_ROLE', error: 'INVALID_ROLE' };
  }
  const targetId = String(targetCharacterId || '').trim();
  if (!targetId || targetId === caller.id) {
    return { ok: false, offline: true, code: 'CANNOT_CHANGE_OWN_ROLE', error: 'CANNOT_CHANGE_OWN_ROLE' };
  }

  const targetGm = localState.guildMembers.get(`${guild.id}:${targetId}`);
  if (!targetGm || targetGm.status !== 'joined') {
    return { ok: false, offline: true, code: 'TARGET_NOT_GUILD_MEMBER', error: 'TARGET_NOT_GUILD_MEMBER' };
  }

  const ts = nowIso();
  if (cleanRole === 'leader') {
    callerGm.role = 'officer';
    callerGm.updated_at = ts;
    targetGm.role = 'leader';
    targetGm.updated_at = ts;
    guild.leader_character_id = targetId;
  } else {
    targetGm.role = cleanRole;
    targetGm.updated_at = ts;
  }
  guild.updated_at = ts;

  return {
    ok: true,
    offline: true,
    guild_id: guild.id,
    target_character_id: targetId,
    new_role: cleanRole,
    leader_character_id: guild.leader_character_id
  };
}

function localLeaveGuild(options) {
  const caller = resolveLocalActor(options);
  const membership = getLocalJoinedGuildFor(caller.id);
  if (!membership) {
    return { ok: false, offline: true, code: 'NOT_IN_GUILD', error: 'NOT_IN_GUILD' };
  }
  const { guild, member: callerGm } = membership;
  const allJoined = getLocalGuildMembersList(guild.id);
  const others = allJoined.filter((e) => e.actor.id !== caller.id);
  const ts = nowIso();

  if (others.length === 0) {
    const whItems = (localState.guildWarehouseItems.get(guild.id) || []).filter((i) => i.qty > 0);
    if (guild.warehouse_cur > 0 || whItems.length > 0) {
      return {
        ok: false,
        offline: true,
        code: 'WAREHOUSE_NOT_EMPTY',
        error: 'WAREHOUSE_NOT_EMPTY',
        warehouse_cur: guild.warehouse_cur,
        warehouse_item_count: whItems.length
      };
    }
    localState.guildMembers.delete(`${guild.id}:${caller.id}`);
    guild.status = 'disbanded';
    guild.leader_character_id = null;
    guild.updated_at = ts;
    return {
      ok: true,
      offline: true,
      guild_id: guild.id,
      disbanded: true,
      new_leader_character_id: null,
      remaining_count: 0
    };
  }

  localState.guildMembers.delete(`${guild.id}:${caller.id}`);
  if (callerGm.role === 'leader' || guild.leader_character_id === caller.id) {
    // getLocalGuildMembersList 정렬상 officer가 member보다 먼저 오며 동일 직책은 joined_at 오름차순
    const successor = others[0];
    successor.gm.role = 'leader';
    successor.gm.updated_at = ts;
    guild.leader_character_id = successor.actor.id;
  }
  guild.updated_at = ts;

  return {
    ok: true,
    offline: true,
    guild_id: guild.id,
    disbanded: false,
    new_leader_character_id: guild.leader_character_id,
    remaining_count: others.length
  };
}

function localListGuildWarehouse(guildId, options) {
  const caller = resolveLocalActor(options);
  const membership = getLocalJoinedGuildFor(caller.id);
  if (!membership || (guildId && membership.guild.id !== String(guildId))) {
    return {
      ok: false,
      offline: true,
      status_code: 403,
      code: 'FORBIDDEN_NOT_GUILD_MEMBER',
      error: 'FORBIDDEN_NOT_GUILD_MEMBER'
    };
  }
  const { guild, member } = membership;
  const items = (localState.guildWarehouseItems.get(guild.id) || [])
    .filter((i) => i.qty > 0)
    .map((i) => ({
      id: i.id,
      item_id: i.item_id,
      qty: i.qty,
      enhance: i.enhance,
      enchant: i.enhance,
      equip_slot: i.equip_slot,
      durability: i.durability,
      deposited_by: i.deposited_by,
      deposited_by_name: localState.actors.get(i.deposited_by)?.name || '',
      created_at: i.created_at,
      updated_at: i.updated_at
    }));

  return {
    ok: true,
    offline: true,
    guild_id: guild.id,
    my_role: member.role,
    warehouse_cur: guild.warehouse_cur,
    items
  };
}

function localDepositGuildWarehouse(curAmount, rawItems, options) {
  const caller = resolveLocalActor(options);
  const membership = getLocalJoinedGuildFor(caller.id);
  if (!membership) {
    return {
      ok: false,
      offline: true,
      status_code: 403,
      code: 'FORBIDDEN_NOT_GUILD_MEMBER',
      error: 'FORBIDDEN_NOT_GUILD_MEMBER'
    };
  }
  const { guild } = membership;
  const depCur = Math.floor(Number(curAmount ?? 0));
  if (!Number.isFinite(depCur) || depCur < 0 || depCur > MAX_TRADE_CUR_AMOUNT) {
    return { ok: false, offline: true, code: 'INVALID_AMOUNT', error: 'INVALID_AMOUNT' };
  }
  if (!Array.isArray(rawItems) || rawItems.length > 20) {
    return { ok: false, offline: true, code: 'INVALID_ITEMS', error: 'INVALID_ITEMS' };
  }
  if (depCur === 0 && rawItems.length === 0) {
    return { ok: false, offline: true, code: 'EMPTY_TRANSACTION', error: 'EMPTY_TRANSACTION' };
  }
  if (caller.cur < depCur) {
    return {
      ok: false,
      offline: true,
      code: 'INSUFFICIENT_CURRENCY',
      error: 'INSUFFICIENT_CURRENCY',
      available_cur: caller.cur,
      requested_cur: depCur
    };
  }

  const usedIds = new Set();
  const usedSlots = new Set();
  const plan = [];

  for (const elem of rawItems) {
    if (!elem || typeof elem !== 'object') {
      return { ok: false, offline: true, code: 'INVALID_ITEMS', error: 'INVALID_ITEMS' };
    }
    const reqRowId = elem.character_item_id ?? elem.item_row_id ?? elem.id ?? null;
    const reqSlot = elem.bag_slot !== undefined && elem.bag_slot !== null ? Number(elem.bag_slot) : null;
    const reqItemId = elem.item_id ? String(elem.item_id).trim() : '';
    const reqEnhance =
      typeof elem.enhance === 'number'
        ? Math.floor(elem.enhance)
        : typeof elem.enchant === 'number'
          ? Math.floor(elem.enchant)
          : null;
    const reqQty = Math.floor(Number(elem.qty ?? 1));
    if (!Number.isFinite(reqQty) || reqQty <= 0 || reqQty > 9999) {
      return { ok: false, offline: true, code: 'INVALID_ITEM_QTY', error: 'INVALID_ITEM_QTY' };
    }

    let found = null;
    if (reqRowId !== null) {
      found = caller.items.find((it) => Number(it.id) === Number(reqRowId)) || null;
      if (!found) return { ok: false, offline: true, code: 'ITEM_NOT_OWNED', error: 'ITEM_NOT_OWNED' };
      if (found.equipped) return { ok: false, offline: true, code: 'ITEM_EQUIPPED', error: 'ITEM_EQUIPPED' };
    } else if (reqSlot !== null) {
      found = caller.items.find((it) => !it.equipped && Number(it.bag_slot) === reqSlot) || null;
      if (!found) return { ok: false, offline: true, code: 'ITEM_NOT_OWNED', error: 'ITEM_NOT_OWNED' };
    } else if (reqItemId) {
      found =
        caller.items.find(
          (it) =>
            !it.equipped &&
            Number(it.bag_slot ?? 0) < 100 &&
            it.item_id === reqItemId &&
            (reqEnhance === null || it.enhance === reqEnhance) &&
            !usedIds.has(it.id)
        ) || null;
      if (!found) {
        const eqMatch = caller.items.find(
          (it) => it.equipped && it.item_id === reqItemId && (reqEnhance === null || it.enhance === reqEnhance)
        );
        if (eqMatch) return { ok: false, offline: true, code: 'ITEM_EQUIPPED', error: 'ITEM_EQUIPPED' };
        return { ok: false, offline: true, code: 'ITEM_NOT_OWNED', error: 'ITEM_NOT_OWNED' };
      }
    } else {
      return { ok: false, offline: true, code: 'INVALID_ITEMS', error: 'INVALID_ITEMS' };
    }

    if (Number(found.bag_slot ?? 0) >= 100) return { ok: false, offline: true, code: 'ITEM_IN_WAREHOUSE', error: 'ITEM_IN_WAREHOUSE' };
    if (found.bound) return { ok: false, offline: true, code: 'ITEM_BOUND', error: 'ITEM_BOUND' };
    if (reqItemId && found.item_id !== reqItemId) return { ok: false, offline: true, code: 'ITEM_MISMATCH', error: 'ITEM_MISMATCH' };
    if (reqEnhance !== null && found.enhance !== reqEnhance) return { ok: false, offline: true, code: 'ITEM_MISMATCH', error: 'ITEM_MISMATCH' };
    if (found.qty < reqQty) return { ok: false, offline: true, code: 'INSUFFICIENT_ITEM_QTY', error: 'INSUFFICIENT_ITEM_QTY' };
    if (usedIds.has(found.id) || (found.bag_slot !== null && usedSlots.has(found.bag_slot))) {
      return { ok: false, offline: true, code: 'DUPLICATE_DEPOSIT_ITEM', error: 'DUPLICATE_DEPOSIT_ITEM' };
    }
    usedIds.add(found.id);
    if (found.bag_slot !== null) usedSlots.add(found.bag_slot);
    plan.push({
      src: found,
      qty: reqQty,
      is_equipment: Boolean(found.equip_slot || found.enhance > 0 || Number(found.bag_slot ?? 0) >= 50)
    });
  }

  caller.cur -= depCur;
  guild.warehouse_cur += depCur;
  const whItems = localState.guildWarehouseItems.get(guild.id) || [];
  const ts = nowIso();
  const depositedItems = [];

  for (const entry of plan) {
    if (entry.src.qty === entry.qty) {
      const idx = caller.items.findIndex((i) => i.id === entry.src.id);
      if (idx !== -1) caller.items.splice(idx, 1);
    } else {
      entry.src.qty -= entry.qty;
    }

    let whId;
    if (entry.is_equipment) {
      whId = `local_wh_item_${localState.seq++}`;
      whItems.push({
        id: whId,
        item_id: entry.src.item_id,
        qty: entry.qty,
        enhance: entry.src.enhance,
        equip_slot: entry.src.equip_slot || null,
        durability: entry.src.durability ?? 100,
        is_equipment: true,
        deposited_by: caller.id,
        created_at: ts,
        updated_at: ts
      });
    } else {
      const stack = whItems.find(
        (w) => !w.is_equipment && !w.equip_slot && w.enhance === 0 && w.item_id === entry.src.item_id
      );
      if (stack) {
        stack.qty += entry.qty;
        stack.deposited_by = caller.id;
        stack.updated_at = ts;
        whId = stack.id;
      } else {
        whId = `local_wh_item_${localState.seq++}`;
        whItems.push({
          id: whId,
          item_id: entry.src.item_id,
          qty: entry.qty,
          enhance: 0,
          equip_slot: null,
          durability: entry.src.durability ?? 100,
          is_equipment: false,
          deposited_by: caller.id,
          created_at: ts,
          updated_at: ts
        });
      }
    }

    depositedItems.push({
      warehouse_item_id: whId,
      item_id: entry.src.item_id,
      qty: entry.qty,
      enhance: entry.src.enhance
    });
  }

  localState.guildWarehouseItems.set(guild.id, whItems);
  guild.updated_at = ts;

  return {
    ok: true,
    offline: true,
    guild_id: guild.id,
    deposited_cur: depCur,
    character_cur_after: caller.cur,
    warehouse_cur: guild.warehouse_cur,
    deposited_items: depositedItems
  };
}

function localWithdrawGuildWarehouse(curAmount, rawItems, options) {
  const caller = resolveLocalActor(options);
  const membership = getLocalJoinedGuildFor(caller.id);
  if (!membership) {
    return {
      ok: false,
      offline: true,
      status_code: 403,
      code: 'FORBIDDEN_NOT_GUILD_MEMBER',
      error: 'FORBIDDEN_NOT_GUILD_MEMBER'
    };
  }
  const { guild, member } = membership;
  if (member.role !== 'leader' && member.role !== 'officer') {
    return {
      ok: false,
      offline: true,
      status_code: 403,
      code: 'FORBIDDEN_WAREHOUSE_ROLE',
      error: 'FORBIDDEN_WAREHOUSE_ROLE'
    };
  }

  const wdCur = Math.floor(Number(curAmount ?? 0));
  if (!Number.isFinite(wdCur) || wdCur < 0 || wdCur > MAX_TRADE_CUR_AMOUNT) {
    return { ok: false, offline: true, code: 'INVALID_AMOUNT', error: 'INVALID_AMOUNT' };
  }
  if (!Array.isArray(rawItems) || rawItems.length > 20) {
    return { ok: false, offline: true, code: 'INVALID_ITEMS', error: 'INVALID_ITEMS' };
  }
  if (wdCur === 0 && rawItems.length === 0) {
    return { ok: false, offline: true, code: 'EMPTY_TRANSACTION', error: 'EMPTY_TRANSACTION' };
  }
  if (guild.warehouse_cur < wdCur) {
    return {
      ok: false,
      offline: true,
      code: 'INSUFFICIENT_WAREHOUSE_CURRENCY',
      error: 'INSUFFICIENT_WAREHOUSE_CURRENCY',
      available_cur: guild.warehouse_cur,
      requested_cur: wdCur
    };
  }

  const whItems = localState.guildWarehouseItems.get(guild.id) || [];
  const usedIds = new Set();
  const plan = [];

  for (const elem of rawItems) {
    if (!elem || typeof elem !== 'object') {
      return { ok: false, offline: true, code: 'INVALID_ITEMS', error: 'INVALID_ITEMS' };
    }
    const reqWhId = elem.warehouse_item_id ?? elem.id ?? null;
    const reqItemId = elem.item_id ? String(elem.item_id).trim() : '';
    const reqEnhance =
      typeof elem.enhance === 'number'
        ? Math.floor(elem.enhance)
        : typeof elem.enchant === 'number'
          ? Math.floor(elem.enchant)
          : null;
    const reqQty = Math.floor(Number(elem.qty ?? 1));
    if (!Number.isFinite(reqQty) || reqQty <= 0 || reqQty > 9999) {
      return { ok: false, offline: true, code: 'INVALID_ITEM_QTY', error: 'INVALID_ITEM_QTY' };
    }

    let found = null;
    if (reqWhId !== null) {
      found = whItems.find((w) => String(w.id) === String(reqWhId)) || null;
    } else if (reqItemId) {
      found =
        whItems.find(
          (w) =>
            w.item_id === reqItemId &&
            (reqEnhance === null || w.enhance === reqEnhance) &&
            w.qty > 0 &&
            !usedIds.has(w.id)
        ) || null;
    } else {
      return { ok: false, offline: true, code: 'INVALID_ITEMS', error: 'INVALID_ITEMS' };
    }

    if (
      !found ||
      (reqItemId && found.item_id !== reqItemId) ||
      (reqEnhance !== null && found.enhance !== reqEnhance) ||
      found.qty < reqQty
    ) {
      return {
        ok: false,
        offline: true,
        code: 'INSUFFICIENT_WAREHOUSE_ITEM',
        error: 'INSUFFICIENT_WAREHOUSE_ITEM'
      };
    }
    if (usedIds.has(found.id)) {
      return { ok: false, offline: true, code: 'DUPLICATE_WITHDRAW_ITEM', error: 'DUPLICATE_WITHDRAW_ITEM' };
    }
    usedIds.add(found.id);
    plan.push({ wh: found, qty: reqQty });
  }

  guild.warehouse_cur -= wdCur;
  caller.cur += wdCur;
  const ts = nowIso();
  const withdrawnItems = [];

  for (const { wh, qty } of plan) {
    if (wh.qty === qty) {
      const idx = whItems.findIndex((w) => w.id === wh.id);
      if (idx !== -1) whItems.splice(idx, 1);
    } else {
      wh.qty -= qty;
      wh.updated_at = ts;
    }

    if (wh.is_equipment || wh.equip_slot || wh.enhance > 0) {
      let nextSlot = 50;
      const used = new Set(caller.items.filter((i) => !i.equipped).map((i) => i.bag_slot));
      while (used.has(nextSlot) && nextSlot <= 99) nextSlot += 1;
      caller.items.push({
        id: localState.itemSeq++,
        item_id: wh.item_id,
        enhance: wh.enhance,
        qty,
        bag_slot: nextSlot,
        equip_slot: wh.equip_slot || null,
        equipped: false,
        durability: wh.durability ?? 100,
        bound: false
      });
    } else {
      const stack = caller.items.find(
        (i) => !i.equipped && !i.equip_slot && i.enhance === 0 && !i.bound && i.item_id === wh.item_id
      );
      if (stack) {
        stack.qty += qty;
      } else {
        let nextSlot = 0;
        const used = new Set(caller.items.filter((i) => !i.equipped).map((i) => i.bag_slot));
        while (used.has(nextSlot) && nextSlot <= 49) nextSlot += 1;
        caller.items.push({
          id: localState.itemSeq++,
          item_id: wh.item_id,
          enhance: 0,
          qty,
          bag_slot: nextSlot,
          equip_slot: null,
          equipped: false,
          durability: wh.durability ?? 100,
          bound: false
        });
      }
    }

    withdrawnItems.push({
      warehouse_item_id: wh.id,
      item_id: wh.item_id,
      qty,
      enhance: wh.enhance
    });
  }

  guild.updated_at = ts;

  return {
    ok: true,
    offline: true,
    guild_id: guild.id,
    withdrawn_cur: wdCur,
    character_cur_after: caller.cur,
    warehouse_cur: guild.warehouse_cur,
    withdrawn_items: withdrawnItems
  };
}

// ---- 공개 결의단(guild) 및 공용 창고 메서드 8종 ----
export async function createGuild(nameOrObj, noticeOrOpts = '', maybeOpts = {}) {
  let name = '';
  let notice = '';
  let options = {};

  if (nameOrObj && typeof nameOrObj === 'object') {
    name = String(nameOrObj.name ?? '');
    notice = String(nameOrObj.notice ?? '');
    options = noticeOrOpts && typeof noticeOrOpts === 'object' ? noticeOrOpts : {};
  } else {
    name = String(nameOrObj ?? '');
    if (noticeOrOpts && typeof noticeOrOpts === 'object') {
      options = noticeOrOpts;
    } else {
      notice = String(noticeOrOpts ?? '');
      options = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
    }
  }

  const res = await callSocialRpc(
    'api_guild_create',
    { p_name: name, p_notice: notice },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localCreateGuild(name, notice, options);
  }
  return res;
}

export async function joinGuild(guildId, options = {}) {
  const res = await callSocialRpc('api_guild_join', { p_guild_id: guildId }, options);
  if (shouldFallbackOffline(res, options)) {
    return localJoinGuild(guildId, options);
  }
  return res;
}

export async function setGuildRole(targetCharacterId, role, options = {}) {
  const res = await callSocialRpc(
    'api_guild_set_role',
    { p_target_character_id: targetCharacterId, p_role: String(role ?? '') },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localSetGuildRole(targetCharacterId, role, options);
  }
  return res;
}

export async function leaveGuild(options = {}) {
  const res = await callSocialRpc('api_guild_leave', {}, options);
  if (shouldFallbackOffline(res, options)) {
    return localLeaveGuild(options);
  }
  return res;
}

export async function getGuildState(guildIdOrOpts = null, maybeOpts = {}) {
  let guildId = null;
  let options = {};

  if (guildIdOrOpts && typeof guildIdOrOpts === 'object') {
    guildId = guildIdOrOpts.guildId ?? null;
    options = guildIdOrOpts;
  } else {
    guildId = guildIdOrOpts || null;
    options = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
  }

  const res = await callSocialRpc(
    'api_guild_get_state',
    { p_guild_id: guildId },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    const caller = resolveLocalActor(options);
    return buildLocalGuildState(caller, guildId);
  }
  return res;
}

export async function listGuildWarehouse(guildIdOrOpts = null, maybeOpts = {}) {
  let guildId = null;
  let options = {};

  if (guildIdOrOpts && typeof guildIdOrOpts === 'object') {
    guildId = guildIdOrOpts.guildId ?? null;
    options = guildIdOrOpts;
  } else {
    guildId = guildIdOrOpts || null;
    options = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
  }

  const res = await callSocialRpc(
    'api_guild_warehouse_list',
    { p_guild_id: guildId },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localListGuildWarehouse(guildId, options);
  }
  return res;
}

export async function depositGuildWarehouse(payloadOrCur = {}, maybeItemsOrOpts = {}, maybeOpts = {}) {
  let cur = 0;
  let items = [];
  let options = {};

  if (typeof payloadOrCur === 'number') {
    cur = Math.floor(payloadOrCur);
    items = Array.isArray(maybeItemsOrOpts) ? maybeItemsOrOpts : [];
    options = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
  } else {
    const obj = payloadOrCur && typeof payloadOrCur === 'object' ? payloadOrCur : {};
    cur = Math.floor(Number(obj.cur ?? obj.cronia ?? 0) || 0);
    items = Array.isArray(obj.items) ? obj.items : [];
    options = maybeItemsOrOpts && typeof maybeItemsOrOpts === 'object' ? maybeItemsOrOpts : {};
  }

  const res = await callSocialRpc(
    'api_guild_warehouse_deposit',
    { p_cur: cur, p_items: items },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localDepositGuildWarehouse(cur, items, options);
  }
  return res;
}

export async function withdrawGuildWarehouse(payloadOrCur = {}, maybeItemsOrOpts = {}, maybeOpts = {}) {
  let cur = 0;
  let items = [];
  let options = {};

  if (typeof payloadOrCur === 'number') {
    cur = Math.floor(payloadOrCur);
    items = Array.isArray(maybeItemsOrOpts) ? maybeItemsOrOpts : [];
    options = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
  } else {
    const obj = payloadOrCur && typeof payloadOrCur === 'object' ? payloadOrCur : {};
    cur = Math.floor(Number(obj.cur ?? obj.cronia ?? 0) || 0);
    items = Array.isArray(obj.items) ? obj.items : [];
    options = maybeItemsOrOpts && typeof maybeItemsOrOpts === 'object' ? maybeItemsOrOpts : {};
  }

  const res = await callSocialRpc(
    'api_guild_warehouse_withdraw',
    { p_cur: cur, p_items: items },
    options
  );
  if (shouldFallbackOffline(res, options)) {
    return localWithdrawGuildWarehouse(cur, items, options);
  }
  return res;
}

export function resetLocalSocialFallback() {
  localState.seq = 1;
  localState.itemSeq = 1000;
  localState.parties.clear();
  localState.members.clear();
  localState.trades.clear();
  localState.tradeItems.clear();
  localState.mails.clear();
  localState.mailItems.clear();
  localState.guilds.clear();
  localState.guildMembers.clear();
  localState.guildWarehouseItems.clear();
  localState.actors.clear();
}

export const SocialService = Object.freeze({
  MAX_PARTY_MEMBERS,
  SINGLE_KILL_EXP_CAP,
  MAX_TRADE_CUR_AMOUNT,
  MAX_TRADE_OFFER_ITEMS,
  MAX_MAIL_ATTACHMENTS,
  GUILD_CREATION_FEE,
  callSocialRpc,
  createParty,
  inviteToParty,
  acceptPartyInvite,
  leaveParty,
  getPartyState,
  distributePartyExp,
  requestTrade,
  respondTrade,
  setTradeOffer,
  confirmTrade,
  cancelTrade,
  getTradeState,
  sendMail,
  listMails,
  readMail,
  claimMail,
  deleteMail,
  createGuild,
  joinGuild,
  setGuildRole,
  leaveGuild,
  getGuildState,
  listGuildWarehouse,
  depositGuildWarehouse,
  withdrawGuildWarehouse,
  registerLocalCharacter,
  resetLocalSocialFallback
});
