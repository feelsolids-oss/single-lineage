/* ==========================================================================
   social.js - 발트라 연대기 Stage 4 소셜(파티 · 1:1 거래 · 우편 · 결의단/공용창고 · 성향/PvP) RPC 클라이언트
   ========================================================================== */

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './netConfig.js';
import { SessionManager } from './session.js';
import { StorageService } from './storage.js';
import {
  MAX_LEVEL,
  ALIGNMENT_DEFAULT,
  CHAOS_BOUNTY_REPEAT_WINDOW_MS,
  calcExpNeeded,
  clampAlignment,
  getAlignmentTier,
  getAlignmentGrade5,
  getAlignmentLabel,
  isSafeZone,
  canEngagePvp,
  calcPvpDamage,
  computeChaosBountySettlement,
  calcMonsterAlignmentRecovery,
  calcPvpDeathPenalty,
  evaluateAlignmentAtonement,
  calcPartyExpSettlement,
  isBoundItem
} from '../core/rules.js';

const MAX_PARTY_MEMBERS = 4;
const SINGLE_KILL_EXP_CAP = 100000;
const MAX_TRADE_CUR_AMOUNT = 999999999;
const MAX_TRADE_OFFER_ITEMS = 12;
const MAX_MAIL_ATTACHMENTS = 5;
const GUILD_CREATION_FEE = 1000;
const DEFAULT_RPC_TIMEOUT_MS = 8000;
const LOCAL_ALIGN_KEY = 'valtra_local_alignments_v1';

const inFlight = new Map();
const ls = {
  seq: 1,
  party: null,
  trade: null,
  mails: [],
  guild: null,
  wh: [],
  aligns: new Map(),
  actors: new Map(),
  pvpKills: new Map(),
  expBatches: new Map()
};
const nowIso = () => new Date().toISOString();
const ok = (d = {}) => ({ ok: true, offline: true, ...d });
const fail = (code, d = {}) => ({ ok: false, offline: true, code, error: code, ...d });

const getTok = (o = {}) =>
  String((typeof o?.sessionToken === 'string' && o.sessionToken.trim()) || SessionManager?.getToken?.() || StorageService?.getSession?.()?.token || '').trim();

function diskAligns(writeObj) {
  if (typeof localStorage === 'undefined') return {};
  try {
    if (writeObj) localStorage.setItem(LOCAL_ALIGN_KEY, JSON.stringify(writeObj));
    else return JSON.parse(localStorage.getItem(LOCAL_ALIGN_KEY) || '{}') || {};
  } catch (_) {}
  return {};
}

function getAlign(cidRaw) {
  const cid = String(cidRaw || 'local_solo_hero').trim() || 'local_solo_hero';
  let r = ls.aligns.get(cid);
  if (!r) {
    const d = diskAligns()[cid] || {};
    r = { alignment_score: clampAlignment(d.alignment_score ?? ALIGNMENT_DEFAULT), pk_count: Number(d.pk_count || 0), lawful_kills: Number(d.lawful_kills || 0), last_pvp_at: d.last_pvp_at || null };
    ls.aligns.set(cid, r);
  }
  return r;
}

function putAlign(cidRaw, patch = {}) {
  const cid = String(cidRaw || 'local_solo_hero').trim() || 'local_solo_hero';
  const p = getAlign(cid);
  const n = {
    alignment_score: clampAlignment(patch.alignment_score ?? p.alignment_score),
    pk_count: Math.max(0, Math.floor(Number(patch.pk_count ?? p.pk_count) || 0)),
    lawful_kills: Math.max(0, Math.floor(Number(patch.lawful_kills ?? p.lawful_kills) || 0)),
    last_pvp_at: patch.last_pvp_at !== undefined ? patch.last_pvp_at : p.last_pvp_at
  };
  ls.aligns.set(cid, n);
  const all = diskAligns();
  all[cid] = n;
  diskAligns(all);
  return n;
}

function getActor(o = {}) {
  const s = SessionManager?.getSession?.() || StorageService?.getSession?.() || null;
  const i = o?.actor || {};
  const id = String(
    o?.actorId ||
      i.id ||
      i.characterId ||
      s?.characterId ||
      (s?.nickname ? `local_${s.roomCode || 'main'}_${s.nickname}` : 'local_solo_hero')
  );
  const ex = ls.actors.get(id);
  if (ex && o?.overwriteActor !== true) return ex;
  const lv = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(i.level ?? ex?.level ?? 1) || 1)));
  const rec = {
    id,
    room_code: String(i.roomCode || i.room_code || s?.roomCode || ex?.room_code || 'main').trim() || 'main',
    name: String(i.name || i.nickname || s?.nickname || ex?.name || '모험가').trim() || '모험가',
    class_id: String(i.classId || i.class_id || ex?.class_id || 'knight'),
    level: lv,
    exp: Math.max(0, Math.floor(Number(i.exp ?? ex?.exp ?? 0) || 0)),
    cur: Math.max(0, Math.floor(Number(i.cur ?? i.gold ?? ex?.cur ?? 5000) || 0)),
    hp: Math.max(0, Math.floor(Number(i.hp ?? ex?.hp ?? 240) || 240)),
    max_hp: Math.max(1, Math.floor(Number(i.maxHp ?? i.max_hp ?? ex?.max_hp ?? 240) || 240)),
    atk: Math.max(1, Math.floor(Number(i.atk ?? ex?.atk ?? 18 + (lv - 1) * 3) || 18)),
    def: Math.max(0, Math.floor(Number(i.def ?? ex?.def ?? 7 + (lv - 1)) || 7)),
    zone_id: String(i.zone ?? i.zone_id ?? i.mapId ?? ex?.zone_id ?? 'whisper_isle').trim() || 'whisper_isle',
    enhance_sum: Math.max(0, Math.floor(Number(i.enhanceSum ?? ex?.enhance_sum ?? 0) || 0)),
    items: Array.isArray(i.items) ? i.items.map((x) => ({ ...x, enhance: Number(x.enchant ?? x.enhance ?? 0), qty: Math.max(1, Number(x.qty ?? 1)) })) : ex?.items || []
  };
  ls.actors.set(id, rec);
  if (i.alignment !== undefined || i.alignment_score !== undefined) putAlign(id, { alignment_score: i.alignment_score ?? i.alignment });
  return rec;
}

const registerLocalCharacter = (actor) => getActor({ actor, overwriteActor: true });

const scopeKey = (k, o = {}) => {
  const t = getTok(o);
  return `${t ? `t_${t.slice(0, 16)}` : `a_${o?.actor?.id || o?.actor?.characterId || SessionManager?.getSession?.()?.characterId || 'd'}`}::${k}`;
};

export function isActionInFlight(actionKey, opts = {}) {
  if (!actionKey) return inFlight.size > 0;
  if (inFlight.has(scopeKey(actionKey, opts))) return true;
  if (!opts?.sessionToken && !opts?.actor) {
    for (const k of inFlight.keys()) if (k.endsWith(`::${actionKey}`) || k.includes(`::${actionKey}:`)) return true;
  }
  return false;
}

const SOCIAL_ITEM_MUTATING_RPCS = new Set([
  'api_trade_set_offer',
  'api_trade_confirm',
  'api_mail_send',
  'api_mail_claim',
  'api_guild_warehouse_deposit',
  'api_guild_warehouse_withdraw'
]);

async function callSocialRpc(fnName, params = {}, opts = {}) {
  if (SOCIAL_ITEM_MUTATING_RPCS.has(fnName)) {
    StorageService?.invalidateSyncedItemsCache?.();
  }
  const explicit = typeof opts?.sessionToken === 'string' && opts.sessionToken.trim().length > 0;
  const tok = getTok(opts);
  if (!tok) return { ok: false, code: 'NO_SESSION', offlineEligible: true };
  if (opts?.forceOffline === true || typeof fetch !== 'function') return { ok: false, code: 'OFFLINE_MODE', offlineEligible: true };

  const ms = Number(opts?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS);
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const tmr = ctrl && ms > 0 ? setTimeout(() => ctrl.abort(), ms) : null;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_session_token: tok, ...params }),
      signal: ctrl?.signal
    });
    const txt = await res.text();
    let p = null;
    if (txt) try { p = JSON.parse(txt); } catch (_) {}
    if (!res.ok) {
      const rawErr = String(p?.message || p?.error || '');
      if (rawErr.includes('GM_ISOLATION_FORBIDDEN')) {
        return {
          ok: false,
          code: 'GM_ISOLATION_FORBIDDEN',
          reason: 'GM_ISOLATION_FORBIDDEN',
          error: rawErr.replace(/^GM_ISOLATION_FORBIDDEN:\s*/i, '').trim() || '운영자 캐릭터 격리 보호',
          offlineEligible: false
        };
      }
      return { ok: false, code: p?.code || `HTTP_${res.status}`, error: p?.message || p?.error || `RPC_${res.status}`, offlineEligible: res.status >= 500 };
    }
    if (p?.code === 'INVALID_SESSION' && !explicit) {
      if (SessionManager?.clearSession) SessionManager.clearSession();
      else StorageService?.clearSession?.();
      if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
        window.dispatchEvent(new CustomEvent('valtra-storage-status', { detail: { ok: false, code: 'INVALID_SESSION', message: '세션이 만료되었습니다. 다시 입장해주세요.' } }));
      }
    }
    return p || { ok: false, code: 'EMPTY_RESPONSE' };
  } catch (e) {
    const abt = e && (e.name === 'AbortError' || String(e.message).includes('aborted'));
    return { ok: false, code: abt ? 'TIMEOUT' : 'NETWORK_ERROR', error: e?.message || 'NETWORK_ERROR', offlineEligible: true };
  } finally {
    if (tmr) clearTimeout(tmr);
  }
}

async function exec(lockKey, fnName, params, opts, fallback) {
  if (lockKey && opts?.bypassInFlightLock !== true) {
    const k = scopeKey(lockKey, opts);
    if (inFlight.has(k)) return { ok: false, inFlight: true, code: 'ACTION_IN_FLIGHT', reason: 'ACTION_IN_FLIGHT', error: '이전 요청을 처리 중입니다.' };
    inFlight.set(k, 1);
    try {
      const r = await callSocialRpc(fnName, params, opts);
      return opts?.allowOfflineFallback !== false && r?.offlineEligible ? fallback() : r;
    } finally {
      inFlight.delete(k);
    }
  }
  const r = await callSocialRpc(fnName, params, opts);
  return opts?.allowOfflineFallback !== false && r?.offlineEligible ? fallback() : r;
}

// ---- 1. 파티 RPC 6종 ----
const createParty = (roomId = 'main', o = {}) => {
  const r = String(roomId || 'main').trim() || 'main';
  return exec('party_create', 'api_party_create', { p_room_id: r }, o, () => {
    const a = getActor(o);
    if (ls.party) return fail('ALREADY_IN_PARTY');
    ls.party = { id: `lp_${ls.seq++}`, room_id: r, status: 'active', leader_character_id: a.id, max_members: MAX_PARTY_MEMBERS, members: [{ character_id: a.id, name: a.name, class_id: a.class_id, level: a.level, is_leader: true, status: 'joined' }] };
    return ok({ party_id: ls.party.id, party: { ...ls.party, member_count: 1 }, members: ls.party.members, invites: [] });
  });
};
const inviteToParty = (tid, o = {}) =>
  exec(`party_invite:${tid || ''}`, 'api_party_invite', { p_target_character_id: tid }, o, () => (ls.party ? ok({ party_id: ls.party.id, invited_character_id: tid, status: 'invited' }) : fail('NOT_IN_PARTY')));
const acceptPartyInvite = (pid, o = {}) =>
  exec(`party_accept:${pid || ''}`, 'api_party_accept', { p_party_id: pid }, o, () => (ls.party ? ok({ party_id: ls.party.id, party: ls.party, members: ls.party.members, invites: [] }) : fail('INVITE_NOT_FOUND')));
const leaveParty = (o = {}) =>
  exec('party_leave', 'api_party_leave', {}, o, () => {
    if (!ls.party) return fail('NOT_IN_PARTY');
    const pid = ls.party.id;
    ls.party = null;
    return ok({ party_id: pid, disbanded: true, new_leader_id: null });
  });
const getPartyState = (o = {}) =>
  exec(null, 'api_party_get_state', {}, o, () => ok({ party: ls.party ? { ...ls.party, member_count: ls.party.members.length } : null, members: ls.party?.members || [], invites: [], pending_invites: [] }));
// [P12-3] 소셜 5종 통합 조회(1회 요청) 및 세션 하트비트(초경량). 오프라인 대체 동작 없이 실패 시 원 응답을 그대로 반환한다.
const getSocialSnapshot = (o = {}) =>
  exec(null, 'api_social_snapshot', { p_mail_limit: Math.min(100, Math.max(1, Math.floor(Number(o?.mailLimit) || 30))) }, { ...o, allowOfflineFallback: false }, () => null);
const sessionHeartbeat = (o = {}) =>
  exec(null, 'api_session_heartbeat', {}, { ...o, allowOfflineFallback: false }, () => null);
const distributePartyExp = (baseOrObj, mobOrOpts = null, maybeOpts = {}) => {
  const isO = baseOrObj && typeof baseOrObj === 'object';
  const exp = Math.floor(Number(isO ? baseOrObj.baseExp ?? baseOrObj.exp ?? 0 : baseOrObj));
  const mob = (isO ? baseOrObj.monsterId ?? baseOrObj.monster_id : mobOrOpts) || null;
  const o = isO ? mobOrOpts || {} : maybeOpts || {};
  const batchKeyRaw = isO ? baseOrObj.batchKey ?? baseOrObj.batch_key ?? o?.batchKey : o?.batchKey;
  const batchKey = batchKeyRaw != null && String(batchKeyRaw).trim() !== '' ? String(batchKeyRaw).trim() : null;
  const batchSeqRaw = isO ? baseOrObj.batchSeq ?? baseOrObj.batch_seq ?? o?.batchSeq : o?.batchSeq;
  const batchSeq = Number.isFinite(Number(batchSeqRaw)) && Number(batchSeqRaw) > 0 ? Math.floor(Number(batchSeqRaw)) : null;
  const activeMemberIds = isO
    ? baseOrObj.activeMemberIds ?? baseOrObj.active_member_ids ?? o?.activeMemberIds ?? null
    : o?.activeMemberIds ?? null;
  const bonusPctRaw = isO
    ? baseOrObj.bonusPct ?? baseOrObj.bonus_pct ?? o?.bonusPct ?? null
    : o?.bonusPct ?? null;
  const bonusPct = bonusPctRaw != null ? Number(bonusPctRaw) : null;
  const contributions = isO
    ? baseOrObj.contributions ?? o?.contributions ?? null
    : o?.contributions ?? null;

  const rpcParams = {
    p_base_exp: Number.isFinite(exp) ? exp : 0,
    p_monster_id: mob ? String(mob) : null
  };
  if (batchKey !== null) rpcParams.p_batch_key = batchKey;
  if (Array.isArray(activeMemberIds)) rpcParams.p_active_member_ids = activeMemberIds;
  if (bonusPct !== null) rpcParams.p_bonus_pct = bonusPct;
  if (Array.isArray(contributions)) rpcParams.p_contributions = contributions;
  if (batchSeq !== null) rpcParams.p_batch_seq = batchSeq;

  const lockKey = batchKey ? `party_exp:${batchKey}` : 'party_exp';
  return exec(lockKey, 'api_party_distribute_exp', rpcParams, o, () => {
    if (!Number.isFinite(exp) || exp <= 0) return fail('INVALID_EXP');
    if (exp > SINGLE_KILL_EXP_CAP) return fail('EXP_CAP_EXCEEDED');
    if (batchKey && ls.expBatches.has(batchKey)) {
      return ok({ ...ls.expBatches.get(batchKey), duplicate_batch: true });
    }

    const a = getActor(o);
    const partyMembers =
      ls.party && Array.isArray(ls.party.members) && ls.party.members.length > 0
        ? ls.party.members.map((m) => {
            const act = ls.actors.get(String(m.character_id)) || null;
            return {
              character_id: m.character_id,
              name: act?.name ?? m.name,
              class_id: act?.class_id ?? m.class_id,
              level: act?.level ?? m.level ?? 1,
              exp: act?.exp ?? 0,
              status: m.status || 'joined'
            };
          })
        : [{ character_id: a.id, name: a.name, class_id: a.class_id, level: a.level, exp: a.exp, status: 'joined' }];

    const settled = calcPartyExpSettlement({
      baseExp: exp,
      partyMembers,
      callerId: a.id,
      activeMemberIds,
      requestedBonusPct: bonusPct,
      contributions
    });
    if (!settled.ok) {
      return fail(settled.code, settled);
    }

    for (const d of settled.distributions) {
      const targetActor = ls.actors.get(String(d.character_id)) || (String(d.character_id) === a.id ? a : null);
      if (targetActor) {
        targetActor.level = d.after_level;
        targetActor.exp = d.after_exp;
      }
      if (ls.party && Array.isArray(ls.party.members)) {
        const pm = ls.party.members.find((m) => String(m.character_id) === String(d.character_id));
        if (pm) pm.level = d.after_level;
      }
    }

    const payload = {
      party_id: ls.party?.id || null,
      monster_id: mob ? String(mob) : null,
      batch_key: batchKey,
      duplicate_batch: false,
      member_count: settled.member_count,
      active_member_count: settled.active_member_count,
      bonus_pct: settled.bonus_pct,
      base_exp: settled.base_exp,
      total_party_exp: settled.total_party_exp,
      total_distributed_exp: settled.total_distributed_exp,
      each_exp: settled.exp_per_member,
      exp_per_member: settled.exp_per_member,
      distributions: settled.distributions
    };
    if (batchKey) {
      ls.expBatches.set(batchKey, payload);
      if (ls.expBatches.size > 64) {
        const firstKey = ls.expBatches.keys().next().value;
        if (firstKey) ls.expBatches.delete(firstKey);
      }
    }
    return ok(payload);
  });
};

// ---- 2. 1:1 거래 RPC 6종 ----
const requestTrade = (tid, o = {}) =>
  exec(`trade_request:${tid || ''}`, 'api_trade_request', { p_target_character_id: tid }, o, () => {
    const a = getActor(o);
    if (!tid || String(tid) === a.id) return fail(tid ? 'SELF_TRADE_NOT_ALLOWED' : 'TARGET_REQUIRED');
    if (ls.trade) return fail('CHARACTER_IN_ACTIVE_TRADE');
    ls.trade = { id: `lt_${ls.seq++}`, status: 'requested', offer_version: 0, initiator_character_id: a.id, partner_character_id: String(tid), initiator_cur: 0, partner_cur: 0, initiator_confirmed: false, partner_confirmed: false, iItems: [], pItems: [] };
    return ok({ trade_id: ls.trade.id, status: 'requested', offer_version: 0 });
  });
const respondTrade = (id, accept = true, o = {}) =>
  exec(`trade_respond:${id || ''}`, 'api_trade_respond', { p_trade_id: id, p_accept: Boolean(accept) }, o, () => {
    if (!ls.trade || ls.trade.id !== String(id)) return fail('TRADE_NOT_FOUND');
    ls.trade.status = accept ? 'active' : 'cancelled';
    const st = ls.trade.status;
    if (!accept) ls.trade = null;
    return ok({ trade_id: id, status: st, offer_version: 0 });
  });
const parseCurItems = (pOrC = {}, iOrO = {}, mO = {}) => {
  const isN = typeof pOrC === 'number';
  return {
    cur: isN ? Math.floor(pOrC) : Math.floor(Number(pOrC?.cur ?? pOrC?.cronia ?? 0) || 0),
    items: isN ? (Array.isArray(iOrO) ? iOrO : []) : Array.isArray(pOrC?.items) ? pOrC.items : [],
    o: isN ? mO || {} : iOrO || {}
  };
};
const findBoundTransferItem = (items) => {
  if (!Array.isArray(items)) return null;
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    if (it.bound === true || it.isBound === true) return it;
    const itemId = String(it.item_id ?? it.itemId ?? it.templateId ?? it.id ?? '').trim();
    if (itemId && isBoundItem(itemId)) return it;
  }
  return null;
};
const setTradeOffer = (id, offerOrCur = {}, maybeItemsOrOpts = {}, maybeOpts = {}) => {
  const { cur, items, o } = parseCurItems(offerOrCur, maybeItemsOrOpts, maybeOpts);
  const boundHit = findBoundTransferItem(items);
  if (boundHit) {
    const itemId = String(boundHit.item_id ?? boundHit.itemId ?? '');
    return Promise.resolve({ ok: false, code: 'ITEM_BOUND', error: 'ITEM_BOUND', item_id: itemId });
  }
  return exec(`trade_offer:${id || ''}`, 'api_trade_set_offer', { p_trade_id: id, p_cur: cur, p_items: items }, o, () => {
    if (!ls.trade || ls.trade.status !== 'active') return fail('TRADE_NOT_ACTIVE');
    ls.trade.initiator_cur = cur;
    ls.trade.iItems = items;
    ls.trade.initiator_confirmed = false;
    ls.trade.partner_confirmed = false;
    ls.trade.offer_version += 1;
    return ok({ trade_id: id, status: 'active', offer_version: ls.trade.offer_version });
  });
};
const confirmTrade = (id, ver = null, o = {}) => {
  const v = ver == null ? null : Math.floor(Number(ver));
  return exec(`trade_confirm:${id || ''}`, 'api_trade_confirm', { p_trade_id: id, p_expected_version: Number.isFinite(v) ? v : null }, o, () => {
    if (!ls.trade || ls.trade.status !== 'active') return fail('TRADE_NOT_ACTIVE');
    if (v != null && v !== ls.trade.offer_version) return fail('OFFER_VERSION_MISMATCH', { current_version: ls.trade.offer_version });
    ls.trade.initiator_confirmed = true;
    return ok({ trade_id: id, status: 'active', settled: false, offer_version: ls.trade.offer_version });
  });
};
const cancelTrade = (id, o = {}) =>
  exec(`trade_cancel:${id || ''}`, 'api_trade_cancel', { p_trade_id: id }, o, () => { ls.trade = null; return ok({ trade_id: id, status: 'cancelled' }); });
const getTradeState = (id = null, o = {}) =>
  exec(null, 'api_trade_get_state', { p_trade_id: id || null }, o, () => ok({ trade: ls.trade, initiator_items: ls.trade?.iItems || [], partner_items: ls.trade?.pItems || [] }));

// ---- 3. 에스크로 우편 RPC 5종 ----
const sendMail = (p = {}, o = {}) => {
  const rid = p?.recipientCharacterId ?? p?.recipientId ?? null;
  const rnm = p?.recipientName ?? p?.toName ?? null;
  const title = String(p?.title ?? p?.subject ?? '').trim();
  const body = String(p?.body ?? '');
  const cur = Math.floor(Number(p?.cur ?? p?.cronia ?? 0) || 0);
  const items = Array.isArray(p?.items) ? p.items : [];
  const boundHit = findBoundTransferItem(items);
  if (boundHit) {
    const itemId = String(boundHit.item_id ?? boundHit.itemId ?? '');
    return Promise.resolve({ ok: false, code: 'ITEM_BOUND', error: 'ITEM_BOUND', item_id: itemId });
  }
  return exec('mail_send', 'api_mail_send', { p_recipient_character_id: rid || null, p_recipient_name: rnm ? String(rnm) : null, p_title: title, p_body: body, p_cur: cur, p_items: items }, o, () => {
    const a = getActor(o);
    if (!title || cur < 0 || a.cur < cur) return fail(!title ? 'INVALID_TITLE' : 'INSUFFICIENT_CURRENCY');
    a.cur -= cur;
    const m = { id: `lm_${ls.seq++}`, sender_character_id: a.id, sender_name: a.name, recipient_character_id: String(rid || 'peer'), recipient_name: String(rnm || '동료'), title, body, attached_cur: cur, items, has_attachments: cur > 0 || items.length > 0, is_read: false, claimed_at: null, created_at: nowIso() };
    ls.mails.unshift(m);
    return ok({ mail_id: m.id, attached_cur: cur, item_count: items.length });
  });
};
const listMails = (boxOrO = 'inbox', limOrO = 50, mO = {}) => {
  const isO = boxOrO && typeof boxOrO === 'object';
  const box = String(isO ? boxOrO.box || 'inbox' : boxOrO || 'inbox');
  const limit = Math.floor(Number(isO ? boxOrO.limit ?? 50 : typeof limOrO === 'number' ? limOrO : 50) || 50);
  const o = isO ? limOrO || {} : typeof limOrO === 'object' ? limOrO : mO || {};
  return exec(null, 'api_mail_list', { p_box: box, p_limit: limit }, o, () => ok({ box, mails: ls.mails.slice(0, limit) }));
};
const readMail = (id, o = {}) =>
  exec(null, 'api_mail_read', { p_mail_id: id }, o, () => {
    const m = ls.mails.find((x) => x.id === String(id));
    if (!m) return fail('MAIL_NOT_FOUND');
    m.is_read = true;
    return ok({ mail: m });
  });
const claimMail = (id, o = {}) =>
  exec(`mail_claim:${id || ''}`, 'api_mail_claim', { p_mail_id: id }, o, () => {
    const m = ls.mails.find((x) => x.id === String(id));
    if (!m || m.claimed_at) return fail(m ? 'MAIL_ALREADY_CLAIMED' : 'MAIL_NOT_FOUND');
    const a = getActor(o);
    a.cur += m.attached_cur;
    m.claimed_at = nowIso();
    return ok({ mail_id: m.id, claimed: true, claimed_cur: m.attached_cur });
  });
const deleteMail = (id, o = {}) =>
  exec(`mail_delete:${id || ''}`, 'api_mail_delete', { p_mail_id: id }, o, () => {
    const idx = ls.mails.findIndex((x) => x.id === String(id));
    if (idx < 0) return fail('MAIL_NOT_FOUND');
    if (ls.mails[idx].has_attachments && !ls.mails[idx].claimed_at) return fail('UNCLAIMED_ATTACHMENTS');
    ls.mails.splice(idx, 1);
    return ok({ mail_id: id, deleted: true });
  });

// ---- 4. 결의단(guild) 및 공용 창고 RPC 8종 ----
const createGuild = (nOrO, ntOrO = '', mO = {}) => {
  const isO = nOrO && typeof nOrO === 'object';
  const name = String(isO ? nOrO.name ?? '' : nOrO ?? '').trim();
  const notice = String(isO ? nOrO.notice ?? '' : typeof ntOrO === 'string' ? ntOrO : '').trim();
  const o = isO ? ntOrO || {} : typeof ntOrO === 'object' ? ntOrO : mO || {};
  return exec('guild_create', 'api_guild_create', { p_name: name, p_notice: notice }, o, () => {
    const a = getActor(o);
    if (name.length < 2 || name.length > 16) return fail('INVALID_GUILD_NAME');
    if (ls.guild) return fail('ALREADY_IN_GUILD');
    if (a.cur < GUILD_CREATION_FEE) return fail('INSUFFICIENT_CURRENCY');
    a.cur -= GUILD_CREATION_FEE;
    ls.guild = { id: `lg_${ls.seq++}`, name, notice, leader_character_id: a.id, warehouse_cur: 0, max_members: 10, role: 'leader', members: [{ character_id: a.id, name: a.name, class_id: a.class_id, level: a.level, role: 'leader' }] };
    ls.wh = [];
    return ok({ guild_id: ls.guild.id, guild: ls.guild, my_role: 'leader', members: ls.guild.members });
  });
};
const joinGuild = (gid, o = {}) => exec(`guild_join:${gid || ''}`, 'api_guild_join', { p_guild_id: gid }, o, () => (ls.guild ? ok({ guild_id: ls.guild.id, role: 'member' }) : fail('GUILD_NOT_FOUND')));
const setGuildRole = (tid, role, o = {}) => exec(`guild_role:${tid || ''}`, 'api_guild_set_role', { p_target_character_id: tid, p_role: String(role ?? '') }, o, () => (ls.guild?.role === 'leader' ? ok({ target_character_id: tid, new_role: role }) : fail('FORBIDDEN_INSUFFICIENT_ROLE', { status: 403 })));
const leaveGuild = (o = {}) =>
  exec('guild_leave', 'api_guild_leave', {}, o, () => {
    if (!ls.guild) return fail('NOT_IN_GUILD');
    if (ls.guild.warehouse_cur > 0 || ls.wh.length > 0) return fail('WAREHOUSE_NOT_EMPTY');
    ls.guild = null;
    return ok({ disbanded: true });
  });
const getGuildState = (gOrO = null, mO = {}) => {
  const isO = gOrO && typeof gOrO === 'object';
  return exec(null, 'api_guild_get_state', { p_guild_id: isO ? gOrO.guildId ?? null : gOrO || null }, isO ? gOrO : mO || {}, () =>
    ok({ guild: ls.guild, my_role: ls.guild?.role || null, members: ls.guild?.members || [], warehouse_summary: ls.guild ? { warehouse_cur: ls.guild.warehouse_cur, item_stacks: ls.wh.length } : null, public_guilds: ls.guild ? [ls.guild] : [] })
  );
};
const listGuildWarehouse = (gOrO = null, mO = {}) => {
  const isO = gOrO && typeof gOrO === 'object';
  return exec(null, 'api_guild_warehouse_list', { p_guild_id: isO ? gOrO.guildId ?? null : gOrO || null }, isO ? gOrO : mO || {}, () =>
    ls.guild ? ok({ guild_id: ls.guild.id, my_role: ls.guild.role, warehouse_cur: ls.guild.warehouse_cur, items: ls.wh }) : fail('FORBIDDEN_NOT_GUILD_MEMBER', { status: 403 })
  );
};
const depositGuildWarehouse = (pOrC = {}, iOrO = {}, mO = {}) => {
  const { cur, items, o } = parseCurItems(pOrC, iOrO, mO);
  const boundHit = findBoundTransferItem(items);
  if (boundHit) {
    const itemId = String(boundHit.item_id ?? boundHit.itemId ?? '');
    return Promise.resolve({ ok: false, code: 'ITEM_BOUND', error: 'ITEM_BOUND', item_id: itemId });
  }
  return exec('guild_wh_deposit', 'api_guild_warehouse_deposit', { p_cur: cur, p_items: items }, o, () => {
    if (!ls.guild) return fail('FORBIDDEN_NOT_GUILD_MEMBER', { status: 403 });
    const a = getActor(o);
    if (cur < 0 || a.cur < cur) return fail('INSUFFICIENT_CURRENCY');
    a.cur -= cur;
    ls.guild.warehouse_cur += cur;
    items.forEach((it) => ls.wh.push({ id: `wh_${ls.seq++}`, ...it }));
    return ok({ guild_id: ls.guild.id, warehouse_cur: ls.guild.warehouse_cur });
  });
};
const withdrawGuildWarehouse = (pOrC = {}, iOrO = {}, mO = {}) => {
  const { cur, items, o } = parseCurItems(pOrC, iOrO, mO);
  return exec('guild_wh_withdraw', 'api_guild_warehouse_withdraw', { p_cur: cur, p_items: items }, o, () => {
    if (!ls.guild) return fail('FORBIDDEN_NOT_GUILD_MEMBER', { status: 403 });
    if (ls.guild.role !== 'leader' && ls.guild.role !== 'officer') return fail('FORBIDDEN_WAREHOUSE_ROLE', { status: 403 });
    if (cur < 0 || ls.guild.warehouse_cur < cur) return fail('INSUFFICIENT_WAREHOUSE_CURRENCY');
    ls.guild.warehouse_cur -= cur;
    getActor(o).cur += cur;
    return ok({ guild_id: ls.guild.id, warehouse_cur: ls.guild.warehouse_cur });
  });
};

// ---- 5. 성향치(0~1000) 5단계·무인플레이션 현상금·성소 속죄 및 PvP RPC 클라이언트 ----
const getAlignment = (tOrO = null, mO = {}) => {
  const isO = tOrO && typeof tOrO === 'object';
  const tid = isO ? tOrO.targetCharacterId ?? tOrO.characterId ?? null : tOrO || null;
  const o = isO ? tOrO : mO || {};
  return exec(null, 'api_alignment_get', { p_target_character_id: tid }, o, () => {
    const cid = String(tid || getActor(o).id);
    const r = getAlign(cid);
    const sc = clampAlignment(r.alignment_score);
    return ok({
      character_id: cid,
      alignment_score: sc,
      tier: getAlignmentTier(sc),
      grade: getAlignmentGrade5(sc),
      grade_label: getAlignmentLabel(sc),
      pk_count: r.pk_count,
      lawful_kills: r.lawful_kills
    });
  });
};

const recoverAlignment = (p = {}, o = {}) => {
  const mid = String(p?.monsterId ?? p?.monster_id ?? 'monster').trim() || 'monster';
  const mlv = Math.max(1, Math.min(100, Math.floor(Number(p?.monsterLevel ?? p?.monster_level ?? 1) || 1)));
  const boss = Boolean(p?.isBoss ?? p?.is_boss);
  return exec('alignment_recover', 'api_alignment_recover', { p_monster_id: mid, p_monster_level: mlv, p_is_boss: boss }, o, () => {
    const a = getActor(o);
    const r = calcMonsterAlignmentRecovery({ currentScore: getAlign(a.id).alignment_score, monsterLevel: mlv, isBoss: boss });
    const nxt = putAlign(a.id, { alignment_score: r.nextScore });
    return ok({
      character_id: a.id,
      monster_id: mid,
      alignment_before: r.previousScore,
      gain: r.gain,
      recovered: r.gain,
      alignment_score: nxt.alignment_score,
      tier: r.nextTier,
      grade: getAlignmentGrade5(nxt.alignment_score),
      grade_label: getAlignmentLabel(nxt.alignment_score)
    });
  });
};

const attackPlayer = (pOrId = {}, mO = {}) => {
  const isS = typeof pOrId === 'string';
  const obj = isS ? {} : pOrId || {};
  const o = mO || {};
  const tid = isS ? pOrId.trim() : String(obj.targetCharacterId ?? obj.target_character_id ?? '').trim();
  const azArg = isS ? o.attackerZone ?? null : obj.attackerZone ?? obj.attacker_zone ?? null;
  const tzArg = isS ? o.targetZone ?? null : obj.targetZone ?? obj.target_zone ?? null;
  return exec(`pvp_attack:${tid || 'none'}`, 'api_pvp_attack', { p_target_character_id: tid || null, p_attacker_zone: azArg ? String(azArg).trim() : null, p_target_zone: tzArg ? String(tzArg).trim() : null }, o, () => {
    const atk = getActor(o);
    const tgt = ls.actors.get(tid);
    if (!tid || !tgt || atk.room_code !== tgt.room_code) return fail(tid ? 'TARGET_NOT_FOUND' : 'TARGET_REQUIRED');
    const az = String(azArg || atk.zone_id || 'whisper_isle').trim();
    const tz = String(tzArg || tgt.zone_id || az).trim();
    if (!isSafeZone(az) && !isSafeZone(tz) && az !== tz) return fail('ZONE_MISMATCH', { killed: false, reason: 'ZONE_MISMATCH' });
    const gate = canEngagePvp({
      attacker: { id: atk.id, level: atk.level, hp: atk.hp },
      target: { id: tgt.id, level: tgt.level, hp: tgt.hp },
      attackerZone: az,
      targetZone: tz,
      sameParty: Boolean(ls.party?.members.some((m) => m.character_id === tid)),
      sameGuild: Boolean(ls.guild?.members.some((m) => m.character_id === tid))
    });
    if (!gate.allowed) return fail(gate.reason, { killed: false, reason: gate.reason });

    const aRec = getAlign(atk.id);
    const tRec = getAlign(tgt.id);
    const aBefore = clampAlignment(aRec.alignment_score);
    const vScore = clampAlignment(tRec.alignment_score);
    const damage = calcPvpDamage({
      atk: atk.atk + atk.enhance_sum * 2,
      def: tgt.def,
      attackerAlignment: aBefore
    });
    const beforeHp = tgt.hp;
    const killed = beforeHp - damage <= 0;
    let aAfter = aBefore;
    let aDelta = 0;
    let expLost = 0;
    let loot = null;
    let bountyCollected = 0;
    let bountyPayout = 0;
    let bountyTaxBurned = 0;
    let repeatKillBlocked = false;
    let isJustExecution = false;
    let sanctuaryShackleSec = 0;

    if (killed) {
      const nowMs = Number.isFinite(Number(o.nowMs)) ? Number(o.nowMs) : Date.now();
      const pairKey = `${atk.id}:${tgt.id}`;
      const lastKillAt = ls.pvpKills.get(pairKey);
      repeatKillBlocked =
        lastKillAt !== undefined && nowMs - lastKillAt < CHAOS_BOUNTY_REPEAT_WINDOW_MS;

      const settlement = computeChaosBountySettlement({
        killerAlignment: aBefore,
        victimAlignment: vScore,
        victimLevel: tgt.level,
        victimCur: tgt.cur,
        repeatKillWithinWindow: repeatKillBlocked
      });
      aAfter = settlement.killerNextAlignment;
      aDelta = settlement.alignmentDelta;
      isJustExecution = settlement.isJustExecution;
      sanctuaryShackleSec = settlement.sanctuaryShackleSec;
      bountyCollected = settlement.collectedCronia;
      bountyPayout = settlement.killerPayout;
      bountyTaxBurned = settlement.taxBurned;

      ls.pvpKills.set(pairKey, nowMs);
      putAlign(atk.id, {
        alignment_score: aAfter,
        pk_count: aRec.pk_count + (!isJustExecution ? 1 : 0),
        lawful_kills: aRec.lawful_kills + (isJustExecution && !repeatKillBlocked ? 1 : 0),
        last_pvp_at: nowIso()
      });

      const pen = calcPvpDeathPenalty({
        level: tgt.level,
        currentExp: tgt.exp,
        levelFloorExp: 0,
        alignmentScore: vScore
      });
      expLost = pen.expLost;
      tgt.exp = pen.nextExp;
      tgt.cur = settlement.victimNextCur;
      atk.cur += bountyPayout;
      loot =
        bountyCollected > 0
          ? {
              dropped: true,
              kind: 'bounty',
              cur_amount: bountyPayout,
              collected_cur: bountyCollected,
              tax_burned: bountyTaxBurned
            }
          : { dropped: false, kind: 'none' };
      tgt.hp = tgt.max_hp;
      tgt.zone_id = 'whisper_isle';
    } else {
      tgt.hp = beforeHp - damage;
    }

    return ok({
      killed,
      is_just_execution: isJustExecution,
      repeat_kill_blocked: repeatKillBlocked,
      attacker_id: atk.id,
      target_id: tgt.id,
      zone: tz,
      respawn_zone: killed ? 'whisper_isle' : null,
      damage,
      target_hp_before: beforeHp,
      target_hp_after: killed ? 0 : tgt.hp,
      target_exp_lost: expLost,
      attacker_alignment_before: aBefore,
      attacker_alignment: aAfter,
      attacker_alignment_delta: aDelta,
      attacker_tier: getAlignmentTier(aAfter),
      attacker_grade: getAlignmentGrade5(aAfter),
      target_alignment: vScore,
      target_tier: getAlignmentTier(vScore),
      target_grade: getAlignmentGrade5(vScore),
      bounty_collected: bountyCollected,
      bounty_payout: bountyPayout,
      bounty_tax_burned: bountyTaxBurned,
      attacker_cur_after: atk.cur,
      target_cur_after: tgt.cur,
      sanctuary_shackle_sec: sanctuaryShackleSec,
      loot
    });
  });
};

const atoneAlignment = async (stepsOrOpts = 1, mO = {}) => {
  const isObj = stepsOrOpts !== null && typeof stepsOrOpts === 'object';
  const steps = Math.max(1, Math.min(12, Math.floor(Number(isObj ? stepsOrOpts.steps : stepsOrOpts) || 1)));
  const o = isObj ? stepsOrOpts : mO || {};
  const tok = getTok(o);
  if (tok && o.offline !== true && typeof StorageService?.atoneAlignment === 'function') {
    return StorageService.atoneAlignment(steps);
  }
  if (o.offline !== true) {
    return {
      ok: false,
      code: 'NO_SESSION',
      error: '서버 세션이 없어 속죄 기원을 진행할 수 없습니다.'
    };
  }
  const a = getActor(o);
  const r = getAlign(a.id);
  const ev = evaluateAlignmentAtonement({
    alignmentScore: r.alignment_score,
    steps,
    currentCur: a.cur,
    mapId: a.zone_id || 'whisper_isle'
  });
  if (!ev.canAtone) return fail(ev.code, { reason: ev.reason });
  a.cur = ev.remainingCur;
  const nxt = putAlign(a.id, { alignment_score: ev.nextScore });
  return ok({
    character_id: a.id,
    requested_steps: ev.requestedSteps,
    effective_steps: ev.effectiveSteps,
    previous_score: ev.prevScore,
    alignment_score: nxt.alignment_score,
    recovered_points: ev.recoveredPoints,
    burned_cur: ev.croniaCost,
    cur: a.cur,
    tier: getAlignmentTier(nxt.alignment_score),
    grade: getAlignmentGrade5(nxt.alignment_score),
    grade_label: getAlignmentLabel(nxt.alignment_score),
    clears_chaos: ev.clearsChaos
  });
};

const submitSanctuaryScore = async (p = {}, mO = {}) => {
  const cycleId = String(p?.cycleId ?? p?.cycle_id ?? '').trim();
  const scoreDelta = Math.floor(Number(p?.scoreDelta ?? p?.score_delta ?? 0) || 0);
  const batchKey = String(p?.batchKey ?? p?.batch_key ?? '').trim();
  const tok = getTok(mO);
  if (tok && typeof StorageService?.submitSanctuaryScore === 'function') {
    return StorageService.submitSanctuaryScore(cycleId, scoreDelta, batchKey);
  }
  return {
    ok: false,
    code: 'NO_SESSION',
    error: '서버 세션이 없어 성소 각인 점수를 정산할 수 없습니다.'
  };
};

const imprintSanctuary = async (cycleOrObj = '', mO = {}) => {
  const cycleId =
    typeof cycleOrObj === 'string'
      ? cycleOrObj.trim()
      : String(cycleOrObj?.cycleId ?? cycleOrObj?.cycle_id ?? '').trim();
  const tok = getTok(typeof cycleOrObj === 'object' ? cycleOrObj : mO);
  if (tok && typeof StorageService?.imprintSanctuary === 'function') {
    return StorageService.imprintSanctuary(cycleId);
  }
  return {
    ok: false,
    code: 'NO_SESSION',
    error: '서버 세션이 없어 성소 각인을 확정할 수 없습니다.'
  };
};

export { getAlignment, recoverAlignment, attackPlayer, atoneAlignment, submitSanctuaryScore, imprintSanctuary };

function resetLocalSocialFallback() {
  ls.seq = 1;
  ls.party = null;
  ls.trade = null;
  ls.mails = [];
  ls.guild = null;
  ls.wh = [];
  ls.aligns.clear();
  ls.actors.clear();
  ls.pvpKills.clear();
  inFlight.clear();
  diskAligns({});
}

export const SocialService = Object.freeze({
  MAX_PARTY_MEMBERS,
  SINGLE_KILL_EXP_CAP,
  MAX_TRADE_CUR_AMOUNT,
  MAX_TRADE_OFFER_ITEMS,
  MAX_MAIL_ATTACHMENTS,
  GUILD_CREATION_FEE,
  isActionInFlight,
  callSocialRpc,
  createParty,
  inviteToParty,
  acceptPartyInvite,
  leaveParty,
  getPartyState,
  getSocialSnapshot,
  sessionHeartbeat,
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
  getAlignment,
  recoverAlignment,
  attackPlayer,
  atoneAlignment,
  submitSanctuaryScore,
  imprintSanctuary,
  registerLocalCharacter,
  resetLocalSocialFallback
});
