/* ==========================================================================
   session.js - 발트라 연대기 탭 세션 관리, keepalive 좌표 플러시 및 3초 이내 자동 복원
   - StorageService(valtra_session_v2)와 100% 호환
   - 평소 이동 틱에서는 DB 쓰기를 절대 수행하지 않으며 pagehide / 명시적 플러시 시에만 저장
   ========================================================================== */

import { StorageService } from './storage.js';
import { GameData } from '../data/gameData.js';
import {
  MAX_LEVEL,
  isMaxLevel,
  calcExpNeeded,
  calcClassBaseStatsAtLevel,
  normalizeAutoSettings,
  sanitizePlayerTalents
} from '../core/rules.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY, NET_CONFIG } from './netConfig.js';

const SESSION_STORAGE_KEY = 'valtra_session_v2';
const POS_SNAPSHOT_KEY = 'valtra_pos_snapshot_v2';
const POS_SNAPSHOT_MAX_AGE_MS = 15000;
const POS_SNAPSHOT_MAX_DRIFT_TILES = 2.5;

const CLASS_LABELS = {
  knight: '철갑기사',
  elf: '숲의 엘프',
  wizard: '흑마법사',
  dark: '그림자 암살자'
};

let memorySession = null;
let memoryPosSnapshot = null;
let unloadBound = false;
let unloadStateGetter = null;

function normalizeMapKey(mapId) {
  if (mapId === 'village') return 'whisper_isle';
  if (mapId === 'forest') return 'ash_forest';
  return String(mapId || 'whisper_isle');
}

function readRawStorage(key) {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeRawStorage(key, value) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (value === null || value === undefined) {
      sessionStorage.removeItem(key);
    } else {
      sessionStorage.setItem(key, JSON.stringify(value));
    }
  } catch (_) {}
}

function hydrateEquipRow(row, seq) {
  const tpl = GameData?.EQUIP_TEMPLATES?.[row.item_id] || null;
  const slot = row.equip_slot || tpl?.slot || 'weapon';
  const equipCategory = tpl?.equipCategory || (slot === 'weapon' ? 'weapon' : 'armor');
  const enhanceVal = Number(row.enhance || 0);

  return {
    uid: `eq_v2_${row.id || seq}_${Math.random().toString(36).slice(2, 6)}`,
    templateId: row.item_id,
    itemId: row.item_id,
    name: tpl?.name || row.item_id,
    slot,
    equipCategory,
    iconType: tpl?.iconType || (slot === 'weapon' ? 'sword_iron' : 'armor_plate'),
    rarity: tpl?.rarity || 'common',
    enchant: enhanceVal,
    enhance: enhanceVal
  };
}

function hydrateRestoredCharacter(rpcPayload) {
  const c = rpcPayload?.character || {};
  const prefs = c.client_prefs && typeof c.client_prefs === 'object' ? c.client_prefs : {};
  const classId = c.class_id || 'knight';
  const cls = GameData?.CLASSES?.[classId] || null;
  const level = Math.max(1, Math.min(MAX_LEVEL, Math.floor(Number(c.level || 1))));
  const exp = isMaxLevel(level) ? 0 : Math.max(0, Number(c.exp || 0));
  const curVal = Number(c.cur ?? 5000);
  const whCurVal = Number(c.warehouse_cur ?? 0);

  const equipment = {
    weapon: null,
    helm: null,
    armor: null,
    sub: null
  };
  const consumables = {};
  const bagEquips = [];
  const warehouseEquips = [];

  (rpcPayload?.items || []).forEach((row, idx) => {
    if (!row || !row.item_id) return;
    if (row.equipped) {
      const inst = hydrateEquipRow(row, idx);
      if (Object.prototype.hasOwnProperty.call(equipment, inst.slot)) {
        equipment[inst.slot] = inst;
      }
      return;
    }

    const isKnownConsumable = Boolean(GameData?.CONSUMABLES?.[row.item_id]);
    const isKnownEquip = Boolean(GameData?.EQUIP_TEMPLATES?.[row.item_id]);
    const looksLikeConsumable =
      isKnownConsumable ||
      (!isKnownEquip && !row.equip_slot && (row.bag_slot === null || Number(row.bag_slot) < 50));

    if (looksLikeConsumable) {
      consumables[row.item_id] = (consumables[row.item_id] || 0) + Number(row.qty || 1);
    } else {
      bagEquips.push(hydrateEquipRow(row, idx));
    }
  });

  (rpcPayload?.warehouse || []).forEach((row, idx) => {
    if (!row || !row.item_id) return;
    warehouseEquips.push(hydrateEquipRow(row, 1000 + idx));
  });

  const expNeeded = GameData?.getExpNeeded
    ? GameData.getExpNeeded(level)
    : calcExpNeeded(level);
  const computedExpPct = isMaxLevel(level)
    ? 100
    : Number(Math.min(100, (exp / Math.max(1, expNeeded)) * 100).toFixed(2));
  const baseStats = calcClassBaseStatsAtLevel(cls, level);
  const defaultHp = baseStats.maxHp + 40;
  const defaultMp = baseStats.maxMp + 20;

  return {
    id: c.id,
    nickname: c.name,
    name: c.name,
    classId,
    className: prefs.className || cls?.name || CLASS_LABELS[classId] || '철갑기사',
    level,
    exp,
    expPct: typeof prefs.expPct === 'number' ? prefs.expPct : computedExpPct,
    hp: typeof prefs.hp === 'number' ? prefs.hp : defaultHp,
    mp: typeof prefs.mp === 'number' ? prefs.mp : defaultMp,
    gold: curVal,
    cur: curVal,
    statPoints: Number(c.stat_points || 0),
    powerScore: Number(c.power_score || 120),
    alignment: Number(rpcPayload?.alignment ?? 500),
    mapId: normalizeMapKey(c.last_map || 'whisper_isle'),
    x: typeof prefs.x === 'number' ? prefs.x : Number(c.last_x ?? 13),
    y: typeof prefs.y === 'number' ? prefs.y : Number(c.last_y ?? 15),
    equipment,
    consumables,
    bagEquips,
    warehouse: {
      gold: whCurVal,
      cur: whCurVal,
      equips: warehouseEquips
    },
    autoSettings: normalizeAutoSettings(prefs.autoSettings),
    polymorph: prefs.polymorph || {
      activeId: null,
      remainSec: 0
    },
    buffs: prefs.buffs || {
      hasteRemainSec: 0
    },
    stats: prefs.stats || {
      kills: 0,
      bossKills: 0,
      maxEnchantReached: 0
    },
    talents: sanitizePlayerTalents(
      { classId, level, talents: prefs.talents },
      GameData?.TALENT_TREES
    ),
    guild: rpcPayload?.guild || null
  };
}

function getSession() {
  const fromStorage = readRawStorage(SESSION_STORAGE_KEY);
  if (fromStorage && typeof fromStorage.token === 'string' && fromStorage.token.length > 0) {
    memorySession = {
      roomCode: String(fromStorage.roomCode || '1234').trim() || '1234',
      nickname: String(fromStorage.nickname || '').trim(),
      token: fromStorage.token,
      characterId: fromStorage.characterId || null
    };
    return { ...memorySession };
  }

  const fromService = StorageService?.getSession ? StorageService.getSession() : null;
  if (fromService && typeof fromService.token === 'string' && fromService.token.length > 0) {
    memorySession = {
      roomCode: String(fromService.roomCode || '1234').trim() || '1234',
      nickname: String(fromService.nickname || '').trim(),
      token: fromService.token,
      characterId: fromService.characterId || null
    };
    writeRawStorage(SESSION_STORAGE_KEY, memorySession);
    return { ...memorySession };
  }

  return memorySession ? { ...memorySession } : null;
}

function getToken() {
  return getSession()?.token || '';
}

function saveSession(meta) {
  if (!meta || typeof meta.token !== 'string' || !meta.token.trim()) {
    clearSession();
    return null;
  }
  memorySession = {
    roomCode: String(meta.roomCode || '1234').trim() || '1234',
    nickname: String(meta.nickname || '').trim(),
    token: meta.token.trim(),
    characterId: meta.characterId || null
  };
  writeRawStorage(SESSION_STORAGE_KEY, memorySession);
  return { ...memorySession };
}

function clearSession() {
  memorySession = null;
  memoryPosSnapshot = null;
  writeRawStorage(SESSION_STORAGE_KEY, null);
  writeRawStorage(POS_SNAPSHOT_KEY, null);
  if (StorageService?.clearSession) {
    StorageService.clearSession();
  }
}

function emitInvalidSessionAlert() {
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

async function callAuthedRpc(
  fnName,
  params = {},
  { keepalive = false, timeoutMs = 8000 } = {}
) {
  const token = getToken();
  if (!token) {
    return { ok: false, code: 'NO_SESSION' };
  }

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
      body: JSON.stringify({ ...params, p_token: token }),
      keepalive: Boolean(keepalive),
      signal: controller ? controller.signal : undefined
    });

    const text = await res.text();
    const data = text ? JSON.parse(text) : null;

    if (!res.ok) {
      return {
        ok: false,
        code: data?.code || `HTTP_${res.status}`,
        error: data?.message || `RPC 오류 (${res.status})`
      };
    }

    if (data?.code === 'INVALID_SESSION') {
      clearSession();
      emitInvalidSessionAlert();
    }

    return data;
  } catch (err) {
    const isAbort = err && (err.name === 'AbortError' || String(err.message).includes('aborted'));
    return {
      ok: false,
      code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: isAbort ? '요청 시간이 초과되었습니다.' : (err?.message || '네트워크 오류')
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function recordPositionSnapshot(player, roomCode) {
  if (!player || !Number.isFinite(Number(player.x)) || !Number.isFinite(Number(player.y))) {
    return null;
  }
  const sess = getSession();
  const snapshot = {
    roomCode: String(roomCode || sess?.roomCode || '1234').trim() || '1234',
    nickname: String(player.nickname || player.name || sess?.nickname || '').trim(),
    mapId: normalizeMapKey(player.mapId || player.last_map || 'whisper_isle'),
    x: Number(Number(player.x).toFixed(3)),
    y: Number(Number(player.y).toFixed(3)),
    savedAt: Date.now()
  };
  memoryPosSnapshot = snapshot;
  writeRawStorage(POS_SNAPSHOT_KEY, snapshot);
  return snapshot;
}

function readPositionSnapshot() {
  const raw = readRawStorage(POS_SNAPSHOT_KEY) || memoryPosSnapshot;
  if (!raw || typeof raw !== 'object') return null;
  if (!Number.isFinite(Number(raw.x)) || !Number.isFinite(Number(raw.y))) return null;
  return {
    roomCode: String(raw.roomCode || '1234').trim(),
    nickname: String(raw.nickname || '').trim(),
    mapId: normalizeMapKey(raw.mapId || 'whisper_isle'),
    x: Number(raw.x),
    y: Number(raw.y),
    savedAt: Number(raw.savedAt || 0)
  };
}

function flushPositionKeepalive(player, roomCode) {
  const snap = recordPositionSnapshot(player, roomCode);
  if (!snap || !getToken()) {
    return Promise.resolve({ ok: false, code: 'NO_SESSION' });
  }

  const patch = {
    last_map: snap.mapId.slice(0, 32),
    last_x: Math.max(0, Math.min(200, Math.round(snap.x))),
    last_y: Math.max(0, Math.min(200, Math.round(snap.y))),
    client_prefs: {
      x: snap.x,
      y: snap.y,
      hp: typeof player.hp === 'number' ? Math.round(player.hp) : undefined,
      mp: typeof player.mp === 'number' ? Math.round(player.mp) : undefined,
      expPct: typeof player.expPct === 'number' ? player.expPct : 0,
      className: player.className || CLASS_LABELS[player.classId] || '철갑기사',
      autoSettings: normalizeAutoSettings(player.autoSettings),
      polymorph: player.polymorph || { activeId: null, remainSec: 0 },
      buffs: player.buffs || { hasteRemainSec: 0 },
      stats: player.stats || { kills: 0, bossKills: 0, maxEnchantReached: 0 },
      talents: sanitizePlayerTalents(player, GameData?.TALENT_TREES)
    }
  };

  return callAuthedRpc(
    'api_save_progress',
    { p_patch: patch },
    { keepalive: true, timeoutMs: 2500 }
  );
}

function bindUnloadFlush(getStateFn) {
  if (typeof getStateFn === 'function') {
    unloadStateGetter = getStateFn;
  }
  if (unloadBound || typeof window === 'undefined') {
    return;
  }
  unloadBound = true;
  window.addEventListener('pagehide', () => {
    try {
      const st = unloadStateGetter ? unloadStateGetter() : null;
      if (st?.player) {
        flushPositionKeepalive(st.player, st.session?.secretCode || st.roomCode);
      }
    } catch (_) {}
  });
}

async function restoreCharacterSession({
  timeoutMs = NET_CONFIG.SESSION_RESTORE_TIMEOUT_MS
} = {}) {
  const sess = getSession();
  if (!sess || !sess.token) {
    return { ok: false, code: 'NO_SESSION' };
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const rpcRes = await callAuthedRpc('api_get_character', {}, { timeoutMs });
  const nowVal = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const elapsedMs = Math.round(nowVal - startedAt);

  if (!rpcRes || !rpcRes.ok) {
    return {
      ok: false,
      code: rpcRes?.code || 'RESTORE_FAILED',
      error: rpcRes?.error || '세션 복원에 실패했습니다.',
      elapsedMs
    };
  }

  const data = hydrateRestoredCharacter(rpcRes);
  const resolvedRoom = String(rpcRes.character?.room_code || sess.roomCode || '1234').trim();

  // 최근 15초 이내 탭 스냅샷 좌표가 서버 좌표와 2.5타일 이내면 세밀 보정 (0.5타일 이하 오차 유지)
  const snap = readPositionSnapshot();
  if (
    snap &&
    Date.now() - snap.savedAt <= POS_SNAPSHOT_MAX_AGE_MS &&
    snap.roomCode.toLowerCase() === resolvedRoom.toLowerCase() &&
    snap.nickname.toLowerCase() === String(data.nickname || '').toLowerCase() &&
    snap.mapId === data.mapId
  ) {
    const drift = Math.hypot(snap.x - data.x, snap.y - data.y);
    if (drift <= POS_SNAPSHOT_MAX_DRIFT_TILES) {
      data.x = snap.x;
      data.y = snap.y;
    }
  }

  const updatedSession = saveSession({
    roomCode: resolvedRoom,
    nickname: data.nickname,
    token: sess.token,
    characterId: data.id || sess.characterId || null
  });

  return {
    ok: true,
    session: updatedSession,
    data,
    elapsedMs
  };
}

export const SessionManager = {
  getSession,
  getToken,
  saveSession,
  clearSession,
  callAuthedRpc,
  recordPositionSnapshot,
  flushPositionKeepalive,
  bindUnloadFlush,
  restoreCharacterSession
};
