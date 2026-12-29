/* ==========================================================================
   chatPanel.js - 발트라 연대기 실시간 채팅 패널 UI
   - 방/전체 탭 전환, 최근 50건 스크롤 뷰, Enter 즉시 채팅 포커스 및 전송
   - textContent 전용 렌더링(XSS 원천 차단) 및 타이핑 중 게임 단축키 간섭 완전 격리
   ========================================================================== */

import { ChatService } from '../net/chat.js';
import { GameEngine } from '../core/gameEngine.js';
import { SessionManager } from '../net/session.js';
import { sanitizeRoomCode } from '../net/netConfig.js';
import { COMBAT_LOG_MAX_LINES } from '../core/hudModel.js';

let panelInitialized = false;

function injectChatPanelStyles() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('valtraChatPanelStyles')) return;

  const styleEl = document.createElement('style');
  styleEl.id = 'valtraChatPanelStyles';
  styleEl.textContent = `
    #chatPanel {
      position: fixed;
      left: max(6px, env(safe-area-inset-left, 0px));
      bottom: calc(var(--hud-bottom-h, 64px) + var(--syslog-h, 68px) + 8px + env(safe-area-inset-bottom, 0px));
      width: min(296px, calc(100vw - 134px));
      z-index: 23;
      transform-origin: bottom left;
      transform: scale(var(--ui-cluster-scale, 1));
      background: rgba(14, 13, 12, 0.76);
      border: 1px solid #8c734b;
      box-shadow: inset 0 1px 0 rgba(201, 168, 106, 0.2), 0 4px 14px rgba(0, 0, 0, 0.72);
      border-radius: 4px;
      backdrop-filter: blur(2px);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      pointer-events: auto;
    }

    #chatPanel.collapsed {
      width: auto;
      max-width: 164px;
      border-radius: 999px;
      background: rgba(14, 13, 12, 0.76);
      border-color: #8c734b;
    }

    html[data-layout-mode="landscape"] #chatPanel {
      left: max(8px, env(safe-area-inset-left, 0px));
      bottom: calc(var(--syslog-h, 60px) + 10px + env(safe-area-inset-bottom, 0px));
      width: min(244px, calc(22vw / var(--ui-cluster-scale, 1)));
    }

    @media (max-width: 1080px) {
      html[data-layout-mode="landscape"] #chatPanel {
        bottom: calc(var(--syslog-h, 46px) + 10px + env(safe-area-inset-bottom, 0px));
        width: min(196px, calc((50vw - 200px - env(safe-area-inset-left, 0px)) / var(--ui-cluster-scale, 1)));
      }
    }

    @media (max-width: 680px) {
      html[data-layout-mode="landscape"] #chatPanel {
        bottom: calc(var(--hud-bottom-h, 52px) + var(--syslog-h, 46px) + 9px + env(safe-area-inset-bottom, 0px));
      }
    }

    html[data-layout-mode="square"] #chatPanel {
      left: max(10px, env(safe-area-inset-left, 0px));
      width: min(240px, 34vw);
    }

    html[data-layout-mode="portrait"] #chatPanel {
      left: max(5px, env(safe-area-inset-left, 0px));
      bottom: calc(var(--hud-bottom-h, 108px) + var(--syslog-h, 46px) + 9px + env(safe-area-inset-bottom, 0px));
    }

    html[data-layout-mode="portrait"] #chatPanel:not(.collapsed) {
      width: min(192px, calc((100vw - 16px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)) / var(--ui-cluster-scale, 1) - 180px));
    }

    html[data-layout-mode="portrait"] #chatPanel.collapsed .chat-panel-header {
      min-height: 20px;
      padding: 1px 7px;
    }

    html[data-layout-mode="portrait"] #chatPanel.collapsed .chat-count-label,
    html[data-layout-mode="portrait"] #chatPanel.collapsed .chat-collapse-btn {
      font-size: 9px;
    }

    html[data-layout-mode="portrait"] #chatMessageList {
      height: 36px;
      font-size: 9px;
    }

    .chat-panel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 5px;
      padding: 2px 7px;
      background: rgba(30, 24, 18, 0.85);
      border-bottom: 1px solid rgba(143, 111, 59, 0.34);
      font-size: 10.5px;
      min-height: 24px;
    }

    #chatPanel.collapsed .chat-panel-header {
      border-bottom: none;
      padding: 2px 9px;
      background: transparent;
    }

    #chatPanel.collapsed .chat-tab-group {
      display: none;
    }

    .chat-tab-group {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .chat-tab-btn {
      padding: 2px 8px;
      background: rgba(18, 15, 11, 0.85);
      border: 1px solid #53432c;
      border-radius: 3px;
      color: #bfb198;
      font-size: 10.5px;
      font-weight: 800;
      cursor: pointer;
    }

    .chat-tab-btn.active {
      background: linear-gradient(180deg, #523e20, #291e0f);
      border-color: #ffd86b;
      color: #ffd86b;
    }

    .chat-header-right {
      display: flex;
      align-items: center;
      gap: 7px;
    }

    .chat-count-label {
      color: #a99b84;
      font-size: 10px;
      font-weight: 700;
    }

    .chat-collapse-btn {
      background: none;
      border: none;
      color: #cfa863;
      font-size: 10.5px;
      font-weight: 700;
      cursor: pointer;
      padding: 1px 3px;
    }

    #chatMessageList {
      height: clamp(46px, 9.5vh, 78px);
      overflow-y: auto;
      padding: 3px 7px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: clamp(9.5px, 2.3vw, 11px);
      line-height: 1.34;
    }

    #chatMessageList::-webkit-scrollbar {
      width: 5px;
    }

    #chatMessageList::-webkit-scrollbar-thumb {
      background: #5c492d;
      border-radius: 3px;
    }

    .chat-msg-row {
      word-break: break-word;
      text-shadow: 0 1px 2px #000;
    }

    .chat-msg-tag {
      font-weight: 800;
      margin-right: 3px;
    }

    .chat-msg-tag.tag-room {
      color: #6ee7b7;
    }

    .chat-msg-tag.tag-all {
      color: #c9a86a;
    }

    .chat-msg-tag.tag-party {
      color: #34d399;
    }

    .chat-msg-tag.tag-guild {
      color: #fbbf24;
    }

    .chat-msg-tag.tag-sanctuary {
      color: #c084fc;
    }

    .chat-msg-name {
      font-weight: 800;
      margin-right: 4px;
    }

    .chat-msg-name.self-name {
      color: #ffd86b;
    }

    .chat-msg-name.peer-name {
      color: #93c5fd;
    }

    .chat-msg-body {
      color: #f3ede2;
      user-select: text;
      -webkit-user-select: text;
    }

    #chatStatusHint {
      padding: 0 8px 3px;
      font-size: 10.5px;
      font-weight: 700;
      color: #fca5a5;
      min-height: 0;
    }

    #chatStatusHint:empty {
      display: none;
    }

    #chatForm {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 4px 6px 5px;
      background: rgba(20, 16, 12, 0.92);
      border-top: 1px solid rgba(143, 111, 59, 0.32);
    }

    #chatInput {
      flex: 1;
      min-width: 0;
      height: 26px;
      padding: 2px 7px;
      background: #0d0b08;
      border: 1px solid #55452e;
      border-radius: 3px;
      color: #f8f2e6;
      font-size: 11.5px;
      outline: none;
      user-select: text;
      -webkit-user-select: text;
      touch-action: manipulation;
    }

    #chatInput:focus {
      border-color: #ffd86b;
      box-shadow: 0 0 6px rgba(255, 216, 107, 0.3);
    }

    #btnChatSend {
      height: 26px;
      padding: 0 10px;
      background: linear-gradient(180deg, #574120, #2c2010);
      border: 1px solid #cfa863;
      border-radius: 3px;
      color: #ffd86b;
      font-size: 11px;
      font-weight: 800;
      cursor: pointer;
      flex-shrink: 0;
    }

    #btnChatSend:disabled {
      opacity: 0.55;
      cursor: default;
    }

    #chatPanel.collapsed #chatMessageList,
    #chatPanel.collapsed #chatStatusHint,
    #chatPanel.collapsed #chatForm {
      display: none;
    }

    @media (max-width: 768px) {
      #chatPanel:not(.collapsed) {
        width: min(214px, calc(100vw - 120px));
      }

      #chatMessageList {
        height: 46px;
        font-size: 9.5px;
      }

      #chatInput,
      #btnChatSend {
        height: 24px;
        font-size: 10.5px;
      }
    }

    @media (max-width: 420px) {
      #chatPanel:not(.collapsed) {
        width: min(196px, calc(100vw - 112px));
      }
    }

    @media (max-height: 520px) {
      #chatMessageList {
        height: 36px;
        font-size: 9.5px;
      }
      #chatInput,
      #btnChatSend {
        height: 22px;
        font-size: 10px;
      }
    }
  `;
  document.head.appendChild(styleEl);
}

export function initChatPanel() {
  if (panelInitialized || typeof document === 'undefined') return;
  const hudLayer = document.getElementById('hudLayer');
  if (!hudLayer) return;

  panelInitialized = true;
  injectChatPanelStyles();

  // DOM 구성 (textContent 기반 생성으로 XSS 원천 차단)
  const panel = document.createElement('div');
  panel.id = 'chatPanel';

  const header = document.createElement('div');
  header.className = 'chat-panel-header';

  const tabGroup = document.createElement('div');
  tabGroup.className = 'chat-tab-group';

  const btnTabAll = document.createElement('button');
  btnTabAll.type = 'button';
  btnTabAll.className = 'chat-tab-btn active';
  btnTabAll.dataset.chatTab = 'all';
  btnTabAll.textContent = '전체';

  const btnTabRoom = document.createElement('button');
  btnTabRoom.type = 'button';
  btnTabRoom.className = 'chat-tab-btn';
  btnTabRoom.dataset.chatTab = 'room';
  btnTabRoom.textContent = '방';

  tabGroup.appendChild(btnTabAll);
  tabGroup.appendChild(btnTabRoom);

  const headerRight = document.createElement('div');
  headerRight.className = 'chat-header-right';

  const countLabel = document.createElement('span');
  countLabel.id = 'chatCountLabel';
  countLabel.className = 'chat-count-label';
  countLabel.textContent = '0/50';

  const btnToggle = document.createElement('button');
  btnToggle.type = 'button';
  btnToggle.id = 'btnToggleChat';
  btnToggle.className = 'chat-collapse-btn';
  btnToggle.textContent = '접기';

  headerRight.appendChild(countLabel);
  headerRight.appendChild(btnToggle);

  header.appendChild(tabGroup);
  header.appendChild(headerRight);

  const msgList = document.createElement('div');
  msgList.id = 'chatMessageList';

  const statusHint = document.createElement('div');
  statusHint.id = 'chatStatusHint';

  const form = document.createElement('form');
  form.id = 'chatForm';

  const input = document.createElement('input');
  input.id = 'chatInput';
  input.type = 'text';
  input.maxLength = 120;
  input.placeholder = 'Enter로 대화 입력 (최대 120자)';
  input.autocomplete = 'off';

  const btnSend = document.createElement('button');
  btnSend.type = 'submit';
  btnSend.id = 'btnChatSend';
  btnSend.textContent = '전송';

  form.appendChild(input);
  form.appendChild(btnSend);

  panel.appendChild(header);
  panel.appendChild(msgList);
  panel.appendChild(statusHint);
  panel.appendChild(form);
  hudLayer.appendChild(panel);

  let hintClearTimer = null;
  let sending = false;
  let lastBoundSessionKey = '';

  function showStatusHint(text) {
    if (hintClearTimer) clearTimeout(hintClearTimer);
    statusHint.textContent = text || '';
    if (text) {
      hintClearTimer = setTimeout(() => {
        statusHint.textContent = '';
      }, 3200);
    }
  }

  function updateTabButtons(activeCh) {
    btnTabAll.classList.toggle('active', activeCh === 'all');
    btnTabRoom.classList.toggle('active', activeCh === 'room');
  }

  function renderMessages(messages = []) {
    const st = GameEngine.getState?.() || {};
    const selfCharId = String(
      st.player?.id || SessionManager.getSession()?.characterId || ''
    );
    const selfName = String(
      st.player?.nickname || SessionManager.getSession()?.nickname || ''
    ).toLowerCase();

    const cappedMessages = Array.isArray(messages)
      ? messages.slice(-COMBAT_LOG_MAX_LINES)
      : [];

    msgList.textContent = '';
    for (const m of cappedMessages) {
      const row = document.createElement('div');
      row.className = 'chat-msg-row';
      if (m.id) row.dataset.msgId = String(m.id);

      const rawBody = String(m.message ?? '');
      const tagSpan = document.createElement('span');
      if (rawBody.startsWith('[성소]')) {
        tagSpan.className = 'chat-msg-tag tag-sanctuary';
        tagSpan.textContent = '[성소]';
      } else if (rawBody.startsWith('[결의단]')) {
        tagSpan.className = 'chat-msg-tag tag-guild';
        tagSpan.textContent = '[결의단]';
      } else if (rawBody.startsWith('[파티]') || m.channel === 'room') {
        tagSpan.className = 'chat-msg-tag tag-party';
        tagSpan.textContent = rawBody.startsWith('[파티]') ? '[파티]' : '[방]';
      } else {
        tagSpan.className = 'chat-msg-tag tag-all';
        tagSpan.textContent = '[전체]';
      }

      const isSelf =
        (selfCharId && m.characterId && String(m.characterId) === selfCharId) ||
        (selfName && String(m.name || '').toLowerCase() === selfName);

      const nameSpan = document.createElement('span');
      nameSpan.className = `chat-msg-name ${isSelf ? 'self-name' : 'peer-name'}`;
      nameSpan.textContent = `${m.name}:`;

      const bodySpan = document.createElement('span');
      bodySpan.className = 'chat-msg-body';
      bodySpan.textContent = rawBody.replace(/^\[(파티|결의단|성소)\]\s*/, '');

      row.appendChild(tagSpan);
      row.appendChild(nameSpan);
      row.appendChild(bodySpan);
      msgList.appendChild(row);
    }

    while (msgList.children.length > COMBAT_LOG_MAX_LINES) {
      msgList.removeChild(msgList.firstChild);
    }

    countLabel.textContent = `${cappedMessages.length}/${COMBAT_LOG_MAX_LINES}`;
    msgList.scrollTop = msgList.scrollHeight;
  }

  ChatService.onChange(({ channel, messages }) => {
    updateTabButtons(channel);
    renderMessages(messages);
  });

  btnTabAll.addEventListener('click', () => {
    ChatService.setChannel('all');
  });

  btnTabRoom.addEventListener('click', () => {
    ChatService.setChannel('room');
  });

  const CHAT_COLLAPSED_KEY = 'valtra_ui_chat_collapsed';
  function applyChatCollapsed(collapsed, persist = false) {
    const next = Boolean(collapsed);
    panel.classList.toggle('collapsed', next);
    btnToggle.textContent = next ? '💬 채팅' : '접기';
    btnToggle.setAttribute('aria-expanded', next ? 'false' : 'true');
    if (persist) {
      try {
        localStorage.setItem(CHAT_COLLAPSED_KEY, next ? '1' : '0');
      } catch (_) {}
    }
  }

  let savedChatCollapsed = null;
  try {
    savedChatCollapsed = localStorage.getItem(CHAT_COLLAPSED_KEY);
  } catch (_) {}
  const defaultChatCollapsed =
    savedChatCollapsed !== null
      ? savedChatCollapsed === '1'
      : (typeof window !== 'undefined' && (window.innerWidth <= 900 || window.innerHeight <= 560));
  applyChatCollapsed(defaultChatCollapsed, false);

  btnToggle.addEventListener('click', () => {
    const next = !panel.classList.contains('collapsed');
    applyChatCollapsed(next, true);
  });

  async function submitInputMessage() {
    if (sending) return;
    const raw = input.value;
    if (!raw.trim()) {
      input.blur();
      return;
    }

    sending = true;
    btnSend.disabled = true;
    try {
      const res = await ChatService.sendMessage(raw, ChatService.getChannel());
      if (res.ok) {
        input.value = '';
        showStatusHint('');
      } else {
        showStatusHint(res.error || '채팅 전송에 실패했습니다.');
      }
    } finally {
      sending = false;
      btnSend.disabled = false;
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submitInputMessage();
  });

  // 입력창 포커스 중 모든 게임 단축키(WASD, Space, 1~8, Q, F, I, E, P, B, R, O) 전파 완전 차단
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      input.blur();
      return;
    }
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      submitInputMessage();
    }
  });

  input.addEventListener('keyup', (e) => {
    e.stopPropagation();
  });

  input.addEventListener('keypress', (e) => {
    e.stopPropagation();
  });

  // 인게임 상태에서 Enter 입력 시 즉시 채팅창 펼침 및 포커스
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

    const loginOverlay = document.getElementById('loginOverlay');
    const modalBackdrop = document.getElementById('modalBackdrop');
    if (
      hudLayer.classList.contains('hidden') ||
      (loginOverlay && !loginOverlay.classList.contains('hidden')) ||
      (modalBackdrop && !modalBackdrop.classList.contains('hidden'))
    ) {
      return;
    }

    e.preventDefault();
    if (panel.classList.contains('collapsed')) {
      applyChatCollapsed(false, true);
    }
    input.focus();
  });

  function bindWorldRoom(rawRoomCode) {
    const cleanRoom = sanitizeRoomCode(
      rawRoomCode || SessionManager.getSession()?.roomCode || '1234'
    );
    const tokenKey = `${cleanRoom}:${SessionManager.getToken().slice(0, 12)}`;
    if (tokenKey === lastBoundSessionKey && ChatService.getRoomCode() === cleanRoom) {
      return;
    }
    lastBoundSessionKey = tokenKey;
    ChatService.initRoom({
      roomCode: cleanRoom,
      channel: ChatService.getChannel()
    });
  }

  window.addEventListener('valtra-world-entered', (e) => {
    bindWorldRoom(e.detail?.secretCode);
  });

  // 비동기 동적 로드 완료 시 이미 월드에 입장해 있는 경우 즉시 초기화
  const currentState = GameEngine.getState?.();
  if (currentState?.player) {
    bindWorldRoom(currentState.session?.secretCode);
  }
}
