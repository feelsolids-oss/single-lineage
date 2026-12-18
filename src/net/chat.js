/* ==========================================================================
   chat.js - 발트라 연대기 실시간 채팅 서비스 (Realtime Broadcast + DB RPC 결합)
   - api_chat_post 영속화 확정 후 브로드캐스트 송신, api_chat_list 최근 50건 복구
   - 오프라인 재전송 큐 없음(재연결 시 서버 최근 50건 재조회로 정합성 유지)
   ========================================================================== */

import { RealtimeClient } from './realtime.js';
import { SessionManager } from './session.js';
import { NET_CONFIG, sanitizeRoomCode } from './netConfig.js';

export function createChatService({
  rtClient = RealtimeClient,
  sessionMgr = SessionManager
} = {}) {
  const historyLimit = NET_CONFIG.CHAT_HISTORY_LIMIT;
  const maxMessageLen = NET_CONFIG.CHAT_MAX_LEN;

  let roomCode = null;
  let activeChannel = 'all';
  let messagesByTab = {
    all: [],
    room: []
  };
  const seenKeys = new Set();
  const listeners = new Set();
  let unsubs = [];
  let initGeneration = 0;

  function rememberKey(key) {
    if (!key) return;
    seenKeys.add(key);
    while (seenKeys.size > 500) {
      const oldest = seenKeys.values().next().value;
      if (oldest === undefined) break;
      seenKeys.delete(oldest);
    }
  }

  function hasSeenMessage(msg) {
    const idKey = msg.id ? `id:${msg.id}` : null;
    const cidKey = msg.clientMsgId ? `cid:${msg.clientMsgId}` : null;
    if (idKey && seenKeys.has(idKey)) return true;
    if (cidKey && seenKeys.has(cidKey)) return true;
    return false;
  }

  function markMessageSeen(msg) {
    if (msg.id) rememberKey(`id:${msg.id}`);
    if (msg.clientMsgId) rememberKey(`cid:${msg.clientMsgId}`);
  }

  function normalizeMessage(raw = {}) {
    return {
      id: raw.id !== null && raw.id !== undefined ? String(raw.id) : null,
      clientMsgId: raw.clientMsgId ? String(raw.clientMsgId) : null,
      roomCode: sanitizeRoomCode(raw.room_code || raw.roomCode || roomCode || '1234'),
      channel: raw.channel === 'room' ? 'room' : 'all',
      characterId: String(raw.character_id || raw.characterId || ''),
      name: String(raw.name || raw.name_snapshot || '영웅'),
      message: String(raw.message || raw.text || ''),
      createdAt: raw.created_at || raw.createdAt || new Date().toISOString()
    };
  }

  function getMessages(channel = activeChannel) {
    const ch = channel === 'room' ? 'room' : 'all';
    return [...messagesByTab[ch]];
  }

  function notifyListeners() {
    const snapshot = {
      channel: activeChannel,
      messages: getMessages(activeChannel)
    };
    for (const fn of listeners) {
      try {
        fn(snapshot);
      } catch (_) {}
    }
  }

  function appendToBuffers(msg) {
    if (!msg || !msg.message) return false;
    if (hasSeenMessage(msg)) return false;

    markMessageSeen(msg);

    messagesByTab.all.push(msg);
    if (messagesByTab.all.length > historyLimit) {
      messagesByTab.all = messagesByTab.all.slice(-historyLimit);
    }

    if (msg.channel === 'room') {
      messagesByTab.room.push(msg);
      if (messagesByTab.room.length > historyLimit) {
        messagesByTab.room = messagesByTab.room.slice(-historyLimit);
      }
    }

    return true;
  }

  async function loadRecent(channel = activeChannel) {
    const ch = channel === 'room' ? 'room' : 'all';
    if (!sessionMgr.getToken()) {
      return { ok: false, code: 'NO_SESSION', messages: [] };
    }

    const gen = initGeneration;
    const res = await sessionMgr.callAuthedRpc('api_chat_list', {
      p_channel: ch,
      p_limit: historyLimit
    });

    if (gen !== initGeneration) {
      return { ok: false, code: 'STALE_ROOM', messages: getMessages(ch) };
    }

    if (res?.ok && Array.isArray(res.messages)) {
      const serverNormalized = res.messages.map((row) => normalizeMessage(row));
      const mergedById = new Map();

      for (const m of serverNormalized) {
        markMessageSeen(m);
        const key = m.id ? `id:${m.id}` : `cid:${m.clientMsgId || Math.random()}`;
        mergedById.set(key, m);
      }

      // 로드 도중 실시간 브로드캐스트로 먼저 도착한 최신 메시지가 있으면 유실 없이 병합
      for (const existing of messagesByTab[ch]) {
        const key = existing.id ? `id:${existing.id}` : `cid:${existing.clientMsgId || Math.random()}`;
        if (!mergedById.has(key)) {
          mergedById.set(key, existing);
        }
      }

      const merged = Array.from(mergedById.values()).sort((a, b) => {
        if (a.id && b.id && a.id !== b.id) {
          return Number(a.id) - Number(b.id);
        }
        return String(a.createdAt).localeCompare(String(b.createdAt));
      });

      messagesByTab[ch] = merged.slice(-historyLimit);
      notifyListeners();
      return { ok: true, messages: getMessages(ch) };
    }

    return {
      ok: false,
      code: res?.code || 'CHAT_LIST_FAILED',
      messages: getMessages(ch)
    };
  }

  async function initRoom({ roomCode: nextRoom, channel = 'all' } = {}) {
    const targetRoom = sanitizeRoomCode(nextRoom || '1234');
    const nextChannel = channel === 'room' ? 'room' : 'all';

    for (const off of unsubs) {
      try {
        off();
      } catch (_) {}
    }
    unsubs = [];

    initGeneration += 1;
    roomCode = targetRoom;
    activeChannel = nextChannel;
    messagesByTab = { all: [], room: [] };
    seenKeys.clear();
    notifyListeners();

    unsubs.push(
      rtClient.on('chat', (payload) => {
        if (!payload || !roomCode) return;
        const incomingRoom = sanitizeRoomCode(payload.room_code || payload.roomCode || roomCode);
        if (incomingRoom !== roomCode) return;
        const msg = normalizeMessage(payload);
        if (appendToBuffers(msg)) {
          notifyListeners();
        }
      }),
      rtClient.on('reconnect', () => {
        if (roomCode) {
          loadRecent('all').catch(() => {});
          loadRecent('room').catch(() => {});
        }
      })
    );

    const primary = activeChannel;
    const secondary = primary === 'all' ? 'room' : 'all';
    const resPrimary = await loadRecent(primary);
    await loadRecent(secondary);
    return resPrimary;
  }

  async function sendMessage(rawText, channel = activeChannel) {
    const cleanText = String(rawText ?? '')
      .replace(/[\x00-\x1F\x7F]/g, '')
      .trim();

    if (cleanText.length < 1 || cleanText.length > maxMessageLen) {
      return {
        ok: false,
        code: 'INVALID_MESSAGE',
        error: '메시지는 1~120자로 입력해주세요.'
      };
    }

    const ch = channel === 'room' ? 'room' : 'all';
    const clientMsgId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const res = await sessionMgr.callAuthedRpc('api_chat_post', {
      p_channel: ch,
      p_message: cleanText
    });

    if (!res?.ok || !res.chat) {
      return {
        ok: false,
        code: res?.code || 'CHAT_FAILED',
        error:
          res?.code === 'RATE_LIMITED'
            ? '채팅 입력이 너무 빠릅니다. 잠시 후 다시 시도해주세요.'
            : (res?.error || '채팅 전송에 실패했습니다.')
      };
    }

    const normalized = normalizeMessage({
      ...res.chat,
      clientMsgId
    });
    appendToBuffers(normalized);
    notifyListeners();

    rtClient.sendChat({
      ...res.chat,
      clientMsgId,
      ts: Date.now()
    });

    return {
      ok: true,
      message: normalized
    };
  }

  function setChannel(channel) {
    const next = channel === 'room' ? 'room' : 'all';
    const changed = activeChannel !== next;
    activeChannel = next;
    notifyListeners();
    if (changed && roomCode) {
      loadRecent(next).catch(() => {});
    }
    return activeChannel;
  }

  function getChannel() {
    return activeChannel;
  }

  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function dispose() {
    initGeneration += 1;
    for (const off of unsubs) {
      try {
        off();
      } catch (_) {}
    }
    unsubs = [];
    messagesByTab = { all: [], room: [] };
    seenKeys.clear();
    roomCode = null;
  }

  return {
    initRoom,
    loadRecent,
    sendMessage,
    setChannel,
    getChannel,
    getMessages,
    onChange,
    dispose,
    getRoomCode: () => roomCode
  };
}

export const ChatService = createChatService();
