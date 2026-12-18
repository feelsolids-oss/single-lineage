/* ==========================================================================
   UIController - 로그인 성문, 클래식 HUD, 전광판, 퀵슬롯, 인벤토리/강화/변신/상점/창고/랭킹
   ========================================================================== */

import { StorageService } from '../net/storage.js';
import { SessionManager } from '../net/session.js';
import { SoundEngine } from '../audio/soundEngine.js';
import { GameData } from '../data/gameData.js';
import { SpriteBank } from '../render/spriteBank.js';
import { GameEngine } from '../core/gameEngine.js';
import {
  MAX_LEVEL,
  isMaxLevel,
  getEnchantChance,
  calcEnchantFee
} from '../core/rules.js';

let uiInitialized = false;

export function initUI() {
  if (uiInitialized) return;
  uiInitialized = true;
  let selectedClassId = 'knight';
  let activeModalType = null;
  let enchantPendingScrollId = null; // 두루마리 클릭 후 강화 대상 장비 선택 대기 상태
  let selectedInvUid = null;
  let lastEnchantFeedback = null;
  let shopTab = 'consumables';
  let forgeScrollId = 'weapon_scroll';
  let forgeTargetUid = null;
  let lastAvatarSpriteKey = '';
  let legendaryBadgeTimer = null;
  let wasLegendaryOnCooldown = false;
  let deathToastHideTimer = null;

  // DOM 요소 캐시
  const els = {
    saveAlertBanner: document.getElementById('saveAlertBanner'),
    loginOverlay: document.getElementById('loginOverlay'),
    inputSecretCode: document.getElementById('inputSecretCode'),
    inputNickname: document.getElementById('inputNickname'),
    inputPin: document.getElementById('inputPin'),
    registeredCountText: document.getElementById('registeredCountText'),
    roomCapacityBadge: document.getElementById('roomCapacityBadge'),
    classCardsContainer: document.getElementById('classCardsContainer'),
    selectedClassDesc: document.getElementById('selectedClassDesc'),
    loginErrorMsg: document.getElementById('loginErrorMsg'),
    btnEnterWorld: document.getElementById('btnEnterWorld'),

    hudLayer: document.getElementById('hudLayer'),
    serverMarqueeFrame: document.getElementById('serverMarqueeFrame'),
    serverMarqueeText: document.getElementById('serverMarqueeText'),

    targetHudBar: document.getElementById('targetHudBar'),
    targetNameText: document.getElementById('targetNameText'),
    targetStatusBadge: document.getElementById('targetStatusBadge'),
    targetHpFill: document.getElementById('targetHpFill'),
    targetHpValue: document.getElementById('targetHpValue'),
    bossGaugeBar: document.getElementById('bossGaugeBar'),
    bossGaugeText: document.getElementById('bossGaugeText'),

    profileAvatarCanvas: document.getElementById('profileAvatarCanvas'),
    hudLevelBadge: document.getElementById('hudLevelBadge'),
    hudNickname: document.getElementById('hudNickname'),
    hudClassName: document.getElementById('hudClassName'),
    hudAlignment: document.getElementById('hudAlignment'),
    hudAcStat: document.getElementById('hudAcStat'),
    topHpFill: document.getElementById('topHpFill'),
    topHpText: document.getElementById('topHpText'),
    topMpFill: document.getElementById('topMpFill'),
    topMpText: document.getElementById('topMpText'),
    hudGoldText: document.getElementById('hudGoldText'),
    hudPolyBadge: document.getElementById('hudPolyBadge'),
    hudHasteBadge: document.getElementById('hudHasteBadge'),
    hudLegendaryBadge: document.getElementById('hudLegendaryBadge'),
    deathPenaltyToast: document.getElementById('deathPenaltyToast'),

    minimapZoneName: document.getElementById('minimapZoneName'),
    hudOnlineBadge: document.getElementById('hudOnlineBadge'),
    btnSoundToggle: document.getElementById('btnSoundToggle'),
    btnManualSave: document.getElementById('btnManualSave'),

    systemLogBox: document.getElementById('systemLogBox'),
    systemLogList: document.getElementById('systemLogList'),
    btnToggleLog: document.getElementById('btnToggleLog'),

    btnSubSkill: document.getElementById('btnSubSkill'),
    subSkillLabel: document.getElementById('subSkillLabel'),
    btnPickupAction: document.getElementById('btnPickupAction'),
    btnAutoToggle: document.getElementById('btnAutoToggle'),
    autoStateLabel: document.getElementById('autoStateLabel'),

    orbHpFill: document.getElementById('orbHpFill'),
    orbMpFill: document.getElementById('orbMpFill'),
    hudHpBarFill: document.getElementById('hudHpBarFill'),
    hudHpBarText: document.getElementById('hudHpBarText'),
    hudMpBarFill: document.getElementById('hudMpBarFill'),
    hudMpBarText: document.getElementById('hudMpBarText'),
    quickslotsBar: document.getElementById('quickslotsBar'),
    hudExpFill: document.getElementById('hudExpFill'),
    hudExpText: document.getElementById('hudExpText'),

    modalBackdrop: document.getElementById('modalBackdrop'),
    modalTitleText: document.getElementById('modalTitleText'),
    modalBodyContent: document.getElementById('modalBodyContent'),
    btnCloseModal: document.getElementById('btnCloseModal'),

    enchantCursorBanner: document.getElementById('enchantCursorBanner'),
    enchantCursorText: document.getElementById('enchantCursorText'),
    btnCancelEnchantMode: document.getElementById('btnCancelEnchantMode')
  };

  // ==========================================================================
  // 1. 로그인 성문 및 직업 선택 카드 초기화
  // ==========================================================================
  function initLoginScreen() {
    SpriteBank.init();
    renderClassSelectionCards();
    refreshRoomCountBadge();

    els.inputSecretCode.addEventListener('input', () => {
      refreshRoomCountBadge();
      checkExistingCharacterHint();
    });

    els.inputNickname.addEventListener('input', checkExistingCharacterHint);

    els.inputPin.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleEnterWorld();
    });

    els.btnEnterWorld.addEventListener('click', handleEnterWorld);
  }

  async function refreshRoomCountBadge() {
    const code = els.inputSecretCode.value.trim() || '1234';
    const localCount = StorageService.getRegisteredCount(code);
    els.roomCapacityBadge.innerHTML = `접속 코드 [${escapeHtml(code)}] 등록 영웅: <span id="registeredCountText">${localCount}</span> / 10명`;
    const remoteCount = await StorageService.getRegisteredCountAsync(code);
    if ((els.inputSecretCode.value.trim() || '1234') === code) {
      els.roomCapacityBadge.innerHTML = `접속 코드 [${escapeHtml(code)}] 등록 영웅: <span id="registeredCountText">${remoteCount}</span> / 10명`;
    }
  }

  let peekSeq = 0;
  async function checkExistingCharacterHint() {
    const seq = ++peekSeq;
    const code = els.inputSecretCode.value.trim() || '1234';
    const name = els.inputNickname.value.trim();
    if (!name) {
      els.loginErrorMsg.textContent = '';
      return;
    }
    const peek = await StorageService.peekCharacterAsync(code, name);
    if (seq !== peekSeq) return;
    if (peek) {
      const clsName = GameData.CLASSES[peek.classId]?.name || '영웅';
      els.loginErrorMsg.style.color = '#fde047';
      els.loginErrorMsg.textContent = `✓ 기존 캐릭터 확인됨: [Lv.${peek.level} ${clsName}] — 4자리 PIN 입력 시 이어합니다.`;
    } else {
      els.loginErrorMsg.style.color = '#ff6b6b';
      els.loginErrorMsg.textContent = '';
    }
  }

  function renderClassSelectionCards() {
    els.classCardsContainer.innerHTML = '';
    Object.values(GameData.CLASSES).forEach((cls) => {
      const card = document.createElement('div');
      card.className = `class-card ${cls.id === selectedClassId ? 'selected' : ''}`;

      const cvs = document.createElement('canvas');
      cvs.width = 44;
      cvs.height = 44;
      SpriteBank.drawActorPortrait(cvs, cls.id);

      const title = document.createElement('div');
      title.className = 'cc-name';
      title.textContent = cls.name;

      const role = document.createElement('div');
      role.className = 'cc-role';
      role.textContent = cls.subTitle;

      card.appendChild(cvs);
      card.appendChild(title);
      card.appendChild(role);

      card.addEventListener('click', () => {
        selectedClassId = cls.id;
        renderClassSelectionCards();
      });

      els.classCardsContainer.appendChild(card);
    });

    const cur = GameData.CLASSES[selectedClassId];
    els.selectedClassDesc.innerHTML = `<strong>[${cur.name} (${cur.subTitle})]</strong> ${cur.desc}`;
  }

  function formatHms(totalSeconds) {
    const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hh = String(Math.floor(sec / 3600)).padStart(2, '0');
    const mm = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function injectStage3HudStyles() {
    if (typeof document === 'undefined' || document.getElementById('valtraStage3HudStyles')) {
      return;
    }
    const styleEl = document.createElement('style');
    styleEl.id = 'valtraStage3HudStyles';
    styleEl.textContent = `
      .legendary-cd-badge {
        margin-top: 5px;
        padding: 3px 8px;
        border-radius: 3px;
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.2px;
        display: flex;
        align-items: center;
        justify-content: center;
        white-space: nowrap;
      }
      .legendary-cd-badge.ready {
        background: rgba(24, 48, 30, 0.88);
        border: 1px solid rgba(74, 222, 128, 0.55);
        color: #86efac;
      }
      .legendary-cd-badge.cooldown {
        background: rgba(54, 28, 16, 0.90);
        border: 1px solid rgba(251, 191, 36, 0.55);
        color: #fde047;
      }
      .death-penalty-toast {
        margin-top: 6px;
        padding: 6px 14px;
        border-radius: 4px;
        background: rgba(34, 14, 14, 0.92);
        border: 1px solid #ef4444;
        color: #fecaca;
        font-size: 12px;
        font-weight: 800;
        text-align: center;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.65);
        pointer-events: none;
      }
      .death-penalty-toast.protected {
        background: rgba(16, 38, 28, 0.92);
        border-color: #4ade80;
        color: #bbf7d0;
      }
      .forge-fee-line {
        margin: 6px 0 4px;
        font-size: 12px;
        font-weight: 700;
        color: #fde68a;
      }
      .forge-fee-line.insufficient {
        color: #f87171;
      }
      .forge-disable-reason {
        margin-bottom: 6px;
        font-size: 11.5px;
        font-weight: 700;
        color: #fca5a5;
      }
    `;
    document.head.appendChild(styleEl);
  }

  function renderLegendaryCooldownBadge(cdInput = null) {
    if (!els.hudLegendaryBadge) return;
    const cd = cdInput || GameEngine.getLegendaryCooldownState?.() || null;
    const remSec = Math.max(0, Math.floor(Number(cd?.remaining_seconds ?? cd?.remainingSeconds ?? 0)));
    const canClaim = cd ? Boolean(cd.can_claim ?? cd.canClaim) || remSec <= 0 : true;

    if (!canClaim && remSec > 0) {
      wasLegendaryOnCooldown = true;
      els.hudLegendaryBadge.className = 'legendary-cd-badge cooldown';
      els.hudLegendaryBadge.textContent = `전설 쿨다운: ${formatHms(remSec)}`;
    } else {
      if (wasLegendaryOnCooldown) {
        wasLegendaryOnCooldown = false;
        GameEngine.refreshLegendaryCooldown?.().catch(() => {});
      }
      els.hudLegendaryBadge.className = 'legendary-cd-badge ready';
      els.hudLegendaryBadge.textContent = '전설 드롭: 획득 가능';
    }
  }

  function showDeathPenaltyToast(detail) {
    if (!els.deathPenaltyToast || !detail) return;
    els.deathPenaltyToast.classList.toggle('protected', Boolean(detail.newbieProtected));
    if (detail.newbieProtected) {
      els.deathPenaltyToast.textContent = '🛡 초보자 보호(Lv.1~10) 적용 — 사망 경험치 손실 없음';
    } else if (Number(detail.lostExp) > 0) {
      els.deathPenaltyToast.textContent = `💀 사망 페널티 — 경험치 -${Number(detail.lostExp).toLocaleString()} EXP 차감 (레벨 유지)`;
    } else {
      els.deathPenaltyToast.textContent = '💀 사망 후송 — 현재 레벨 시작 경험치 0 하한 보호 적용';
    }
    els.deathPenaltyToast.classList.remove('hidden');
    if (deathToastHideTimer) clearTimeout(deathToastHideTimer);
    deathToastHideTimer = setTimeout(() => {
      els.deathPenaltyToast?.classList.add('hidden');
    }, 4800);
  }

  function mountHudEnhancements() {
    injectStage3HudStyles();

    if (els.hudGoldText?.parentElement) {
      els.hudGoldText.parentElement.style.whiteSpace = 'nowrap';
    }

    if (!els.hudLegendaryBadge) {
      const legBadge = document.createElement('div');
      legBadge.id = 'hudLegendaryBadge';
      legBadge.className = 'legendary-cd-badge ready';
      legBadge.textContent = '전설 드롭: 획득 가능';

      const profileBox = document.querySelector('.top-left-profile');
      if (profileBox) {
        profileBox.appendChild(legBadge);
      } else if (els.hudLayer) {
        els.hudLayer.appendChild(legBadge);
      }
      els.hudLegendaryBadge = legBadge;
    }

    if (!els.deathPenaltyToast) {
      const toast = document.createElement('div');
      toast.id = 'deathPenaltyToast';
      toast.className = 'death-penalty-toast hidden';
      toast.setAttribute('role', 'status');

      const topCenter = document.querySelector('.top-center-wrap');
      if (topCenter) {
        topCenter.appendChild(toast);
      } else if (els.hudLayer) {
        els.hudLayer.appendChild(toast);
      }
      els.deathPenaltyToast = toast;
    }

    if (!els.hudOnlineBadge) {
      const badge = document.createElement('div');
      badge.id = 'hudOnlineBadge';
      badge.className = 'online-count-badge';
      badge.style.width = '100%';
      badge.style.justifyContent = 'center';
      badge.style.marginBottom = '4px';
      badge.textContent = '🟢 접속 1 / 10명';

      const minimapPanel = els.minimapZoneName?.closest('.minimap-panel');
      const canvasWrap = minimapPanel?.querySelector('.minimap-canvas-wrap');
      if (minimapPanel && canvasWrap) {
        minimapPanel.insertBefore(badge, canvasWrap);
      } else if (els.hudLayer) {
        els.hudLayer.appendChild(badge);
      }
      els.hudOnlineBadge = badge;
    }
  }

  function bootIntoWorld(code, nickname, pin, charData) {
    els.loginOverlay.classList.add('hidden');
    els.hudLayer.classList.remove('hidden');

    buildQuickslotsUI(charData.classId);
    setupSecondarySkillButton(charData.classId);
    loadInitialMarquee(code);

    GameEngine.startSession(code, nickname, pin, charData);
    GameEngine.refreshLegendaryCooldown?.().then((cd) => {
      renderLegendaryCooldownBadge(cd);
    }).catch(() => {});
    if (legendaryBadgeTimer) clearInterval(legendaryBadgeTimer);
    legendaryBadgeTimer = setInterval(() => {
      renderLegendaryCooldownBadge();
    }, 1000);
    updateHud();

    const characterId =
      charData.id ||
      SessionManager.getSession()?.characterId ||
      StorageService.getSession()?.characterId ||
      null;
    window.dispatchEvent(
      new CustomEvent('valtra-world-entered', {
        detail: { secretCode: code, nickname, characterId }
      })
    );
  }

  async function tryAutoRestoreSession() {
    if (!SessionManager.getToken()) return;

    // 탭 새로고침 직전 로컬 스냅샷을 미리 읽어 두어 서버 비동기 플러시 지연 시에도 정밀 복원 보장
    let localSnap = null;
    try {
      const rawSnap = sessionStorage.getItem('valtra_pos_snapshot_v2');
      if (rawSnap) localSnap = JSON.parse(rawSnap);
    } catch (_) {}

    els.loginErrorMsg.style.color = '#fde047';
    els.loginErrorMsg.textContent = '기존 접속 세션을 복구하는 중...';

    const res = await SessionManager.restoreCharacterSession();
    if (res?.ok && res.data) {
      const restoredCode = res.session?.roomCode || '1234';
      const restoredName = res.session?.nickname || res.data.nickname;
      const normRestoredMap =
        res.data.mapId === 'village'
          ? 'whisper_isle'
          : res.data.mapId === 'forest'
            ? 'ash_forest'
            : res.data.mapId;

      if (
        localSnap &&
        Date.now() - Number(localSnap.savedAt || 0) <= 15000 &&
        String(localSnap.roomCode || '').trim().toLowerCase() === restoredCode.toLowerCase() &&
        String(localSnap.nickname || '').trim().toLowerCase() === String(restoredName || '').toLowerCase() &&
        localSnap.mapId === normRestoredMap &&
        Number.isFinite(Number(localSnap.x)) &&
        Number.isFinite(Number(localSnap.y))
      ) {
        const mapDef = GameData.MAPS[normRestoredMap];
        const maxBound = (mapDef?.size || 40) - 1.5;
        res.data.x = Math.max(1.5, Math.min(maxBound, Number(localSnap.x)));
        res.data.y = Math.max(1.5, Math.min(maxBound, Number(localSnap.y)));
      }

      els.loginErrorMsg.textContent = '';
      bootIntoWorld(restoredCode, restoredName, '', res.data);
      GameEngine.log(`⚡ 세션이 복구되어 이전 위치(${res.elapsedMs}ms)에서 이어합니다.`, 'exp');
      GameEngine.saveCurrentCharacter(true);
      return;
    }

    els.loginErrorMsg.style.color = '#ff6b6b';
    els.loginErrorMsg.textContent = '';
  }

  async function handleEnterWorld() {
    SoundEngine.unlock();
    const code = els.inputSecretCode.value.trim() || '1234';
    const nickname = els.inputNickname.value.trim();
    const pin = els.inputPin.value.trim();

    els.loginErrorMsg.style.color = '#ff6b6b';
    const res = await StorageService.loadGame(code, nickname, pin);
    if (!res.ok) {
      els.loginErrorMsg.textContent = res.error;
      return;
    }

    let charData = res.data;
    if (res.isNew) {
      charData = GameData.createNewCharacter(nickname, selectedClassId);
      const saveRes = await StorageService.saveGame(code, nickname, pin, charData);
      if (!saveRes || !saveRes.ok) {
        els.loginErrorMsg.textContent = saveRes?.error || '신규 캐릭터 서버 생성 및 저장에 실패했습니다. 잠시 후 다시 시도해주세요.';
        return;
      }
      const latestSess = StorageService.getSession();
      if (latestSess?.characterId && !charData.id) {
        charData.id = latestSess.characterId;
      }
    }

    bootIntoWorld(code, nickname, pin, charData);
  }

  // ==========================================================================
  // 2. 서버 전광판 & 시스템 로그창 & 1~8 퀵슬롯
  // ==========================================================================
  let lastSeenNoticeId = null;
  let noticePollTimer = null;

  async function loadInitialMarquee(secretCode) {
    const notices = await StorageService.getGlobalNotices(secretCode);
    if (notices.length > 0) {
      lastSeenNoticeId = notices[0].id;
      displayMarqueeNotice(notices[0].message, notices[0].tone);
    }
    if (noticePollTimer) clearInterval(noticePollTimer);
    noticePollTimer = setInterval(async () => {
      const latest = await StorageService.getGlobalNotices(secretCode);
      if (latest.length > 0 && latest[0].id !== lastSeenNoticeId) {
        lastSeenNoticeId = latest[0].id;
        displayMarqueeNotice(latest[0].message, latest[0].tone);
      }
    }, 12000);
  }

  function displayMarqueeNotice(message, tone = 'gold') {
    els.serverMarqueeFrame.classList.remove('alert-gold', 'alert-red');
    els.serverMarqueeFrame.classList.add(tone === 'red' ? 'alert-red' : 'alert-gold');

    els.serverMarqueeText.classList.toggle('crimson-notice', tone === 'red');
    els.serverMarqueeText.textContent = message;

    // 애니메이션 재시작 트릭
    els.serverMarqueeText.style.animation = 'none';
    void els.serverMarqueeText.offsetWidth;
    els.serverMarqueeText.style.animation = 'marqueeSlide 13s linear infinite';

    setTimeout(() => {
      els.serverMarqueeFrame.classList.remove('alert-gold', 'alert-red');
    }, 6000);
  }

  window.addEventListener('valtra-global-notice', (e) => {
    if (e.detail && e.detail.message) {
      displayMarqueeNotice(e.detail.message, e.detail.tone);
    }
  });

  window.addEventListener('valtra-legendary-cooldown', (e) => {
    renderLegendaryCooldownBadge(e.detail || null);
  });

  window.addEventListener('valtra-player-death', (e) => {
    if (e.detail) {
      showDeathPenaltyToast(e.detail);
    }
  });

  window.addEventListener('valtra-storage-status', (e) => {
    const detail = e.detail;
    if (!detail) return;
    const banner = els.saveAlertBanner || document.getElementById('saveAlertBanner');
    if (detail.ok) {
      if (banner) banner.classList.add('hidden');
      return;
    }
    if (banner) {
      const textEl = banner.querySelector('.save-alert-text');
      if (textEl && detail.message) {
        textEl.textContent = `⚠ ${detail.message}`;
      }
      banner.classList.toggle('session-expired', detail.code === 'INVALID_SESSION');
      banner.classList.remove('hidden');
    }
    if (detail.code === 'INVALID_SESSION') {
      appendSystemLog('⚠ 세션이 만료되었거나 다른 기기에서 갱신되었습니다. 새로고침 후 다시 입장해주세요.', 'warn');
    }
  });

  function appendSystemLog(msg, category = 'info') {
    const line = document.createElement('div');
    line.className = `log-line log-${category}`;
    line.textContent = msg;
    els.systemLogList.appendChild(line);

    while (els.systemLogList.children.length > 60) {
      els.systemLogList.removeChild(els.systemLogList.firstChild);
    }
    els.systemLogList.scrollTop = els.systemLogList.scrollHeight;
  }

  function buildQuickslotsUI(classId) {
    const cls = GameData.CLASSES[classId] || GameData.CLASSES.knight;
    const defs = [
      { key: 1, id: 'red_potion', label: '붉은물약', icon: 'potion_red' },
      { key: 2, id: 'conc_potion', label: '농축물약', icon: 'potion_orange' },
      { key: 3, id: 'teleport_scroll', label: '순간이동', icon: 'scroll_blue' },
      { key: 4, id: 'return_scroll', label: '귀환서', icon: 'scroll_return' },
      { key: 5, id: 'weapon_scroll', label: '무기강화', icon: 'scroll_weapon' },
      { key: 6, id: 'armor_scroll', label: '갑주강화', icon: 'scroll_armor' },
      { key: 7, id: 'haste_potion', label: '초록물약', icon: 'potion_green' },
      { key: 8, id: 'class_skill', label: cls.primarySkill.name, icon: `skill_${cls.id}`, isSkill: true }
    ];

    els.quickslotsBar.innerHTML = '';
    defs.forEach((slot) => {
      const div = document.createElement('div');
      div.className = 'quickslot';
      div.dataset.slotKey = slot.key;
      div.dataset.itemId = slot.id;

      const keySpan = document.createElement('span');
      keySpan.className = 'qs-key';
      keySpan.textContent = slot.key;

      const cvs = document.createElement('canvas');
      cvs.width = 24;
      cvs.height = 24;
      SpriteBank.drawIconToCanvas(cvs, slot.icon);

      const nameSpan = document.createElement('span');
      nameSpan.className = 'qs-name';
      nameSpan.textContent = slot.label;

      const countSpan = document.createElement('span');
      countSpan.className = 'qs-count';
      countSpan.id = `qsCount_${slot.key}`;
      countSpan.textContent = slot.isSkill ? `MP${cls.primarySkill.mpCost}` : '0';

      const cdOverlay = document.createElement('div');
      cdOverlay.className = 'qs-cd-overlay';
      cdOverlay.id = `qsCd_${slot.key}`;
      cdOverlay.style.height = '0%';

      div.appendChild(keySpan);
      div.appendChild(cvs);
      div.appendChild(nameSpan);
      div.appendChild(countSpan);
      div.appendChild(cdOverlay);

      div.addEventListener('click', () => {
        SoundEngine.unlock();
        div.classList.add('pressed');
        setTimeout(() => div.classList.remove('pressed'), 120);
        GameEngine.useQuickslot(slot.key);
      });

      els.quickslotsBar.appendChild(div);
    });
  }

  function setupSecondarySkillButton(classId) {
    const cls = GameData.CLASSES[classId];
    if (cls?.secondarySkill) {
      els.btnSubSkill.classList.remove('hidden');
      els.subSkillLabel.textContent = cls.secondarySkill.name.replace(/\s+/g, '').slice(0, 4);
      els.btnSubSkill.title = `${cls.secondarySkill.name} (MP ${cls.secondarySkill.mpCost} / 단축키 Q)`;
    } else {
      els.btnSubSkill.classList.add('hidden');
    }
  }

  // ==========================================================================
  // 3. 실시간 HUD 동기화
  // ==========================================================================
  function updateHud() {
    const st = GameEngine.getState();
    if (!st.player || !st.derivedStats) return;

    const p = st.player;
    const d = st.derivedStats;
    const a = st.actorState;

    // 프로필 아바타 (변신 중일 때는 변신 초상화로 실시간 전환!)
    const avatarKey = (p.polymorph?.activeId && p.polymorph.remainSec > 0)
      ? `poly_${p.polymorph.activeId}`
      : p.classId;
    if (avatarKey !== lastAvatarSpriteKey) {
      SpriteBank.drawActorPortrait(els.profileAvatarCanvas, avatarKey);
      lastAvatarSpriteKey = avatarKey;
    }

    els.hudLevelBadge.textContent = `Lv.${p.level}`;
    els.hudNickname.textContent = p.nickname;
    els.hudClassName.textContent = p.className;

    // 성향치 (로우풀 / 뉴트럴 / 카오틱)
    const align = Math.max(0, Math.min(1000, Math.round(p.alignment ?? 500)));
    if (align >= 600) {
      els.hudAlignment.className = 'alignment-tag lawful';
      els.hudAlignment.textContent = `로우풀 ${align.toLocaleString()}`;
    } else if (align < 400) {
      els.hudAlignment.className = 'alignment-tag chaotic';
      els.hudAlignment.textContent = `카오틱 ${align.toLocaleString()}`;
    } else {
      els.hudAlignment.className = 'alignment-tag neutral';
      els.hudAlignment.textContent = `뉴트럴 ${align.toLocaleString()}`;
    }
    els.hudAcStat.textContent = `방어 ${d.def}`;

    // HP / MP 바 및 하단 구슬
    const hpCur = Math.ceil(p.hp);
    const mpCur = Math.floor(p.mp);
    const hpPct = Math.max(0, Math.min(100, (hpCur / d.maxHp) * 100));
    const mpPct = Math.max(0, Math.min(100, (mpCur / d.maxMp) * 100));

    els.topHpFill.style.width = `${hpPct}%`;
    els.topHpText.textContent = `${hpCur} / ${d.maxHp}`;
    els.topMpFill.style.width = `${mpPct}%`;
    els.topMpText.textContent = `${mpCur} / ${d.maxMp}`;

    els.orbHpFill.style.height = `${hpPct}%`;
    els.orbMpFill.style.height = `${mpPct}%`;
    els.hudHpBarFill.style.width = `${hpPct}%`;
    els.hudHpBarText.textContent = `HP ${hpCur} / ${d.maxHp}`;
    els.hudMpBarFill.style.width = `${mpPct}%`;
    els.hudMpBarText.textContent = `MP ${mpCur} / ${d.maxMp}`;

    // 경험치 바 (Lv.40 만렙 도달 시 MAX 100% 깔끔 렌더링)
    if (isMaxLevel(p.level)) {
      els.hudExpFill.style.width = '100%';
      els.hudExpText.textContent = `Lv.${MAX_LEVEL} EXP MAX (100%)`;
    } else {
      const expNeeded = Math.max(1, GameData.getExpNeeded(p.level));
      const curExp = Math.max(0, Math.floor(Number(p.exp) || 0));
      const expPct = Math.max(0, Math.min(100, (curExp / expNeeded) * 100));
      els.hudExpFill.style.width = `${expPct}%`;
      els.hudExpText.textContent = `Lv.${p.level} EXP ${expPct.toFixed(2)}% (${curExp.toLocaleString()} / ${expNeeded.toLocaleString()})`;
    }

    renderLegendaryCooldownBadge(st.legendaryCooldown || null);

    // 크로니아 & 버프 배지
    els.hudGoldText.textContent = Math.floor(p.cur ?? p.gold ?? 0).toLocaleString();
    if (d.activePoly && p.polymorph.remainSec > 0) {
      els.hudPolyBadge.classList.remove('hidden');
      els.hudPolyBadge.textContent = `${d.activePoly.badgeText} ${Math.ceil(p.polymorph.remainSec)}s`;
    } else {
      els.hudPolyBadge.classList.add('hidden');
    }

    if (p.buffs?.hasteRemainSec > 0) {
      els.hudHasteBadge.classList.remove('hidden');
      els.hudHasteBadge.textContent = `가속 ${Math.ceil(p.buffs.hasteRemainSec)}s`;
    } else {
      els.hudHasteBadge.classList.add('hidden');
    }

    // 미니맵 지역명 및 실시간 동접 인원 배지 표시
    const map = GameData.MAPS[p.mapId];
    els.minimapZoneName.textContent = map.isSafeZone ? `${map.name} [안전지대]` : `${map.name} [사냥터]`;
    els.minimapZoneName.className = `zone-title ${map.isSafeZone ? 'safe' : 'danger'}`;

    if (els.hudOnlineBadge) {
      const onlineCnt = Math.max(1, Number(st.onlineCount || 1));
      const sameMapPeers = Number(st.remoteOnMapCount || 0);
      els.hudOnlineBadge.textContent =
        sameMapPeers > 0
          ? `🟢 접속 ${onlineCnt} / 10명 (${sameMapPeers}명 동행)`
          : `🟢 접속 ${onlineCnt} / 10명`;
    }

    // 필드 보스 강림 게이지 (모든 비안전 사냥터 지원)
    if (!map.isSafeZone) {
      els.bossGaugeBar.classList.remove('hidden');
      if (st.bossAlive) {
        els.bossGaugeText.textContent = `🔥 필드 보스 [잿불왕 무덤군주] 출현 중! (미니맵 노란 점)`;
      } else {
        els.bossGaugeText.textContent = `☠ 잿불왕 무덤군주 강림까지: ${st.forestBossKillGauge} / ${map.killsForBoss} 처치`;
      }
    } else {
      els.bossGaugeBar.classList.add('hidden');
    }

    // 상단 타겟 몬스터 정보 바
    if (a.targetMonster && a.targetMonster.hp > 0) {
      const m = a.targetMonster;
      els.targetHudBar.classList.remove('hidden');
      els.targetHudBar.classList.toggle('boss-target', !!m.tpl.isBoss);
      els.targetNameText.textContent = m.tpl.isBoss ? `☠ ${m.tpl.name}` : `Lv.${m.tpl.level} ${m.tpl.name}`;
      if (m.stunTimer > 0) {
        els.targetStatusBadge.classList.remove('hidden');
        els.targetStatusBadge.textContent = `기절 ${m.stunTimer.toFixed(1)}s`;
      } else {
        els.targetStatusBadge.classList.add('hidden');
      }
      const mPct = Math.max(0, Math.min(100, (m.hp / m.maxHp) * 100));
      els.targetHpFill.style.width = `${mPct}%`;
      els.targetHpValue.textContent = `${m.hp} / ${m.maxHp}`;
    } else {
      els.targetHudBar.classList.add('hidden');
    }

    // AUTO 버튼 상태
    els.btnAutoToggle.classList.toggle('active', a.autoHunt);
    els.autoStateLabel.textContent = a.autoHunt ? 'ON' : 'OFF';

    // 퀵슬롯 1~8 수량 & 쿨타임 갱신
    const slotIds = ['red_potion', 'conc_potion', 'teleport_scroll', 'return_scroll', 'weapon_scroll', 'armor_scroll', 'haste_potion'];
    slotIds.forEach((itemId, idx) => {
      const num = idx + 1;
      const cnt = p.consumables[itemId] || 0;
      const el = document.getElementById(`qsCount_${num}`);
      if (el) {
        el.textContent = cnt;
        el.classList.toggle('empty', cnt <= 0);
      }
    });

    const cls = GameData.CLASSES[p.classId];
    const skCdEl = document.getElementById('qsCd_8');
    if (skCdEl && cls?.primarySkill) {
      const ratio = a.primarySkillCd > 0 ? (a.primarySkillCd / cls.primarySkill.cooldown) * 100 : 0;
      skCdEl.style.height = `${Math.min(100, ratio)}%`;
    }
  }

  // ==========================================================================
  // 4. 모달 창 열기 / 닫기 & 인벤토리·두루마리 강화·대장간·변신·상점·창고·랭킹·자동설정
  // ==========================================================================
  function setEnchantPendingMode(scrollId) {
    enchantPendingScrollId = scrollId;
    if (scrollId) {
      const tpl = GameData.CONSUMABLES[scrollId];
      const targetKor =
        tpl.enchantTarget === 'weapon' ? '무기' :
        tpl.enchantTarget === 'armor' ? '방어구' : '무기 또는 방어구';
      els.enchantCursorText.textContent = `📜 [${tpl.name}] 강화할 ${targetKor}를 클릭하세요!`;
      els.enchantCursorBanner.classList.remove('hidden');
    } else {
      els.enchantCursorBanner.classList.add('hidden');
    }
  }

  function openModal(type, extraParam = null) {
    const st = GameEngine.getState();
    if (!st.player) return;

    if (type !== 'enchant_select' && activeModalType === type && !els.modalBackdrop.classList.contains('hidden')) {
      closeModal();
      return;
    }

    if (type === 'enchant_select') {
      activeModalType = 'inventory';
      lastEnchantFeedback = null;
      setEnchantPendingMode(extraParam);
    } else {
      activeModalType = type;
      if (type !== 'inventory') {
        setEnchantPendingMode(null);
      }
    }

    els.modalBackdrop.classList.remove('hidden');
    renderActiveModal();
  }

  function closeModal() {
    activeModalType = null;
    setEnchantPendingMode(null);
    lastEnchantFeedback = null;
    els.modalBackdrop.classList.add('hidden');
  }

  function renderActiveModal() {
    if (!activeModalType) return;
    const st = GameEngine.getState();
    if (!st.player) return;

    switch (activeModalType) {
      case 'inventory':
        els.modalTitleText.textContent = '🎒 인벤토리 & 강화 두루마리';
        renderInventoryModal(st);
        break;
      case 'equipment':
        els.modalTitleText.textContent = '🛡 장착 장비 & 영웅 능력치';
        renderEquipmentModal(st);
        break;
      case 'forge':
        els.modalTitleText.textContent = '🔨 강화의 대장장이 철루';
        renderForgeModal(st);
        break;
      case 'polymorph':
        els.modalTitleText.textContent = '💀 클래식 변신 목록';
        renderPolymorphModal(st);
        break;
      case 'shop':
        els.modalTitleText.textContent = '⚖ 도라의 잡화 상점';
        renderShopModal(st);
        break;
      case 'warehouse':
        els.modalTitleText.textContent = '🏛 창고지기 도린의 금고';
        renderWarehouseModal(st);
        break;
      case 'ranking':
        els.modalTitleText.textContent = '🏆 결의단 영웅 랭킹 (최대 10인)';
        renderRankingModal(st);
        break;
      case 'autosetting':
        els.modalTitleText.textContent = '⚙ 자동사냥 · 자동물약 · 귀환 설정';
        renderAutoSettingModal(st);
        break;
    }
  }

  // --------------------------------------------------------------------------
  // [모달 1] 인벤토리 & 강화 두루마리 클릭 강화
  // --------------------------------------------------------------------------
  function renderInventoryModal(st) {
    const p = st.player;
    const curVal = Math.floor(p.cur ?? p.gold ?? 0);
    const body = els.modalBodyContent;
    body.innerHTML = '';

    // 상단 보유 크로니아 & 안내 바
    const goldBar = document.createElement('div');
    goldBar.className = 'inv-gold-bar';
    goldBar.innerHTML = `
      <span>보유 크로니아: <strong>${curVal.toLocaleString()} 크로니아</strong></span>
      <span style="font-size:11px; color:#cbb894;">💡 무기/방어구/축복 강화 두루마리 클릭 후 장비를 누르면 즉시 강화됩니다.</span>
    `;
    body.appendChild(goldBar);

    // 직전 강화 결과 피드백 배너
    if (lastEnchantFeedback) {
      const fb = document.createElement('div');
      fb.className = 'item-detail-panel';
      fb.style.marginBottom = '10px';
      fb.style.borderColor = lastEnchantFeedback.vaporized ? '#60a5fa' : '#ffd86b';
      fb.style.color = lastEnchantFeedback.vaporized ? '#93c5fd' : '#ffd86b';
      fb.style.fontWeight = '800';
      fb.style.textAlign = 'center';
      fb.textContent = lastEnchantFeedback.text;
      body.appendChild(fb);
    }

    // 1) 소모품 & 강화 두루마리 섹션
    const sec1Title = document.createElement('div');
    sec1Title.style.cssText = 'font-size:12px; font-weight:800; color:#cfa863; margin: 4px 0 6px;';
    sec1Title.textContent = '📜 소모품 및 강화 두루마리 (클릭하여 사용 / 강화 시작)';
    body.appendChild(sec1Title);

    const consGrid = document.createElement('div');
    consGrid.className = 'item-grid';
    Object.values(GameData.CONSUMABLES).forEach((tpl) => {
      const count = p.consumables[tpl.id] || 0;
      if (count <= 0) return;

      const card = document.createElement('div');
      card.className = `item-slot-card rarity-${tpl.rarity}`;
      if (enchantPendingScrollId === tpl.id) {
        card.classList.add('enchant-target-glow');
      }

      const top = document.createElement('div');
      top.className = 'item-card-top';
      const cvs = document.createElement('canvas');
      cvs.width = 24;
      cvs.height = 24;
      SpriteBank.drawIconToCanvas(cvs, tpl.iconType);

      const info = document.createElement('div');
      info.innerHTML = `
        <div class="item-title">${tpl.name}</div>
        <div class="item-meta-line">수량: <strong>${count}개</strong></div>
      `;
      top.appendChild(cvs);
      top.appendChild(info);
      card.appendChild(top);

      card.addEventListener('click', () => {
        if (tpl.kind === 'scroll_enchant') {
          lastEnchantFeedback = null;
          if (enchantPendingScrollId === tpl.id) {
            setEnchantPendingMode(null);
          } else {
            setEnchantPendingMode(tpl.id);
          }
          renderInventoryModal(GameEngine.getState());
        } else if (tpl.id === 'poly_scroll') {
          openModal('polymorph');
        } else {
          GameEngine.useConsumableItem(tpl.id, false);
          if (tpl.id === 'return_scroll' || tpl.id === 'teleport_scroll') {
            closeModal();
          } else {
            renderInventoryModal(GameEngine.getState());
          }
        }
      });

      consGrid.appendChild(card);
    });
    body.appendChild(consGrid);

    // 2) 장비 목록 (장착 중 장비 + 가방 보유 장비 모두 강화/착용 가능!)
    const sec2Title = document.createElement('div');
    sec2Title.style.cssText = 'font-size:12px; font-weight:800; color:#cfa863; margin: 14px 0 6px;';
    sec2Title.textContent = enchantPendingScrollId
      ? '⚡ 강화할 대상 장비를 클릭하세요! (무기 +6, 방어구 +4까지 100% 안전 강화)'
      : '⚔ 보유 장비 (착용 중 장비 및 가방 장비)';
    body.appendChild(sec2Title);

    const allEquips = [];
    Object.values(p.equipment).forEach((eq) => {
      if (eq) allEquips.push({ item: eq, isEquipped: true });
    });
    p.bagEquips.forEach((eq) => {
      allEquips.push({ item: eq, isEquipped: false });
    });

    const eqGrid = document.createElement('div');
    eqGrid.className = 'item-grid';

    const pendingScroll = enchantPendingScrollId ? GameData.CONSUMABLES[enchantPendingScrollId] : null;

    allEquips.forEach(({ item, isEquipped }) => {
      const tpl = GameData.EQUIP_TEMPLATES[item.templateId];
      if (!tpl) return;
      const bonus = GameData.ENCHANT_RULES.getBonusStats(item);

      const isValidEnchantTarget = pendingScroll && (
        pendingScroll.enchantTarget === 'any' ||
        pendingScroll.enchantTarget === item.equipCategory
      );

      const card = document.createElement('div');
      card.className = `item-slot-card rarity-${item.rarity}`;
      if (isValidEnchantTarget) card.classList.add('enchant-target-glow');

      if (isEquipped) {
        const rib = document.createElement('span');
        rib.className = 'equipped-ribbon';
        rib.textContent = '장착중';
        card.appendChild(rib);
      }

      const top = document.createElement('div');
      top.className = 'item-card-top';
      const cvs = document.createElement('canvas');
      cvs.width = 24;
      cvs.height = 24;
      SpriteBank.drawIconToCanvas(cvs, item.iconType);

      const enchPrefix = item.enchant > 0 ? `+${item.enchant} ` : '';
      const titleCls = item.rarity === 'legend' ? 'legend-name' : item.enchant >= 7 ? 'high-enchant' : '';

      let rateHtml = '';
      if (isValidEnchantTarget) {
        const curEnc = Math.max(0, Math.floor(Number(item.enchant) || 0));
        const maxEnc = Number(tpl.maxEnhance) || (item.equipCategory === 'weapon' ? 12 : 10);
        const atCap = curEnc >= maxEnc;
        const rate = atCap
          ? 0
          : Math.round(
              getEnchantChance(item.equipCategory, curEnc, Boolean(pendingScroll.blessed), maxEnc) * 100
            );
        const fee = atCap
          ? 0
          : calcEnchantFee(
              { grade: tpl.grade || item.grade, rarity: tpl.rarity || item.rarity, enchant: curEnc },
              Boolean(pendingScroll.blessed)
            );
        const safe = rate === 100;
        const jumpTxt = pendingScroll.blessed ? '+1~+3 도약' : '+1 상승';
        rateHtml = atCap
          ? `<div class="item-meta-line" style="color:#9ca3af; font-weight:800;">최대 상한 도달 (+${maxEnc} MAX)</div>`
          : `<div class="item-meta-line" style="color:${safe ? '#4ade80' : '#f87171'}; font-weight:800;">
              ${safe ? `안전 100% (${jumpTxt})` : `성공 ${rate}% (${jumpTxt} · 실패시 증발)`} · 수수료 ${fee.toLocaleString()}
            </div>`;
      }

      const statText = item.equipCategory === 'weapon'
        ? `공격 +${(tpl.atk || 0) + bonus.atk}`
        : `방어 +${(tpl.def || 0) + bonus.def}`;

      const info = document.createElement('div');
      info.innerHTML = `
        <div class="item-title ${titleCls}">${enchPrefix}${item.name}</div>
        <div class="item-meta-line">${statText}</div>
        ${rateHtml}
      `;

      top.appendChild(cvs);
      top.appendChild(info);
      card.appendChild(top);

      card.addEventListener('click', () => {
        if (enchantPendingScrollId) {
          if (!isValidEnchantTarget) {
            lastEnchantFeedback = {
              vaporized: false,
              text: '해당 두루마리로 강화할 수 없는 부위입니다.'
            };
            renderInventoryModal(GameEngine.getState());
            return;
          }

          const res = GameEngine.performEnchant(enchantPendingScrollId, item.uid);
          if (!res.ok) {
            lastEnchantFeedback = { vaporized: false, text: res.msg };
          } else if (res.result === 'success') {
            const jumpTxt = res.isBlessed && res.stepGain > 1
              ? ` (+${res.stepGain} 도약 성공!)`
              : ` (+${res.stepGain} 상승)`;
            lastEnchantFeedback = {
              vaporized: false,
              text: `✨ 강화 성공! [+${res.newEnchant} ${res.item.name}] 달성!${jumpTxt} (수수료 -${res.fee.toLocaleString()} 크로니아)`
            };
          } else {
            lastEnchantFeedback = {
              vaporized: true,
              text: `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${res.lostName}, 수수료 -${res.fee.toLocaleString()} 크로니아)`
            };
          }

          // 두루마리가 다 떨어졌으면 강화 커서 해제
          const remain = GameEngine.getState().player.consumables[enchantPendingScrollId] || 0;
          if (remain <= 0) setEnchantPendingMode(null);
          updateHud();
          renderInventoryModal(GameEngine.getState());
        } else {
          selectedInvUid = item.uid;
          renderInventoryModal(GameEngine.getState());
        }
      });

      eqGrid.appendChild(card);
    });

    body.appendChild(eqGrid);

    // 선택된 장비 상세 정보 및 장착/강화 버튼 패널
    if (selectedInvUid && !enchantPendingScrollId) {
      const found = allEquips.find((x) => x.item.uid === selectedInvUid);
      if (found) {
        const { item, isEquipped } = found;
        const tpl = GameData.EQUIP_TEMPLATES[item.templateId];
        const bonus = GameData.ENCHANT_RULES.getBonusStats(item);
        const detail = document.createElement('div');
        detail.className = 'item-detail-panel';
        const enchPrefix = item.enchant > 0 ? `+${item.enchant} ` : '';
        const scrollKey = item.equipCategory === 'weapon' ? 'weapon_scroll' : 'armor_scroll';
        const scrollCount = p.consumables[scrollKey] || 0;
        const blessCount = p.consumables.blessed_scroll || 0;

        detail.innerHTML = `
          <div class="item-detail-header">
            <strong style="color:#ffd86b; font-size:14px;">${enchPrefix}${item.name}</strong>
            <span style="font-size:11px; color:#a99b84;">안전강화 +${item.equipCategory === 'weapon' ? 6 : 4}</span>
          </div>
          <div style="font-size:12px; color:#d6cfc2; margin-bottom:5px;">${tpl.desc}</div>
          <div style="font-size:11.5px; color:#86efac;">
            공격력 +${(tpl.atk || 0) + bonus.atk} | 방어력 +${(tpl.def || 0) + bonus.def} | 추가 HP +${(tpl.bonusHp || 0) + bonus.hp}
          </div>
          <div class="item-detail-actions" id="invDetailActions"></div>
        `;
        body.appendChild(detail);

        const actWrap = detail.querySelector('#invDetailActions');
        if (!isEquipped) {
          const btnEq = document.createElement('button');
          btnEq.className = 'btn-classic gold';
          btnEq.textContent = '장착하기';
          btnEq.onclick = () => {
            const r = GameEngine.equipItemFromBag(item.uid);
            if (!r.ok) GameEngine.log(r.msg, 'warn');
            renderInventoryModal(GameEngine.getState());
          };
          actWrap.appendChild(btnEq);
        } else {
          const btnUn = document.createElement('button');
          btnUn.className = 'btn-classic';
          btnUn.textContent = '장착 해제';
          btnUn.onclick = () => {
            GameEngine.unequipSlot(item.slot);
            renderInventoryModal(GameEngine.getState());
          };
          actWrap.appendChild(btnUn);
        }

        // 바로 강화 버튼 (무기/방어구 강화 두루마리 + 수수료 반영)
        const curEnc = Math.max(0, Math.floor(Number(item.enchant) || 0));
        const maxEnc = Number(tpl.maxEnhance) || (item.equipCategory === 'weapon' ? 12 : 10);
        const atCap = curEnc >= maxEnc;
        const normalFee = atCap
          ? 0
          : calcEnchantFee({ grade: tpl.grade || item.grade, rarity: tpl.rarity || item.rarity, enchant: curEnc }, false);
        const blessFee = atCap
          ? 0
          : calcEnchantFee({ grade: tpl.grade || item.grade, rarity: tpl.rarity || item.rarity, enchant: curEnc }, true);

        const btnEnc = document.createElement('button');
        btnEnc.className = 'btn-classic';
        btnEnc.disabled = atCap || scrollCount <= 0 || curVal < normalFee;
        btnEnc.textContent = atCap
          ? `최대 강화 (+${maxEnc} MAX)`
          : `${item.equipCategory === 'weapon' ? '무기' : '방어구'} 강화 (${scrollCount}장 · ${normalFee.toLocaleString()} 크로니아)`;
        btnEnc.onclick = () => {
          const res = GameEngine.performEnchant(scrollKey, item.uid);
          if (!res.ok) {
            lastEnchantFeedback = { vaporized: false, text: res.msg };
          } else if (res.result === 'success') {
            lastEnchantFeedback = {
              vaporized: false,
              text: `✨ [+${res.newEnchant} ${res.item.name}] +${res.stepGain} 강화 성공! (수수료 -${res.fee.toLocaleString()} 크로니아)`
            };
          } else if (res.result === 'vaporized') {
            lastEnchantFeedback = {
              vaporized: true,
              text: `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${res.lostName}, 수수료 -${res.fee.toLocaleString()} 크로니아)`
            };
            selectedInvUid = null;
          }
          updateHud();
          renderInventoryModal(GameEngine.getState());
        };
        actWrap.appendChild(btnEnc);

        // 축복의 강화서 바로 사용 버튼 (+1~+3 도약 + 수수료 반영)
        if (blessCount > 0 && !atCap) {
          const btnBless = document.createElement('button');
          btnBless.className = 'btn-classic gold';
          btnBless.disabled = curVal < blessFee;
          btnBless.textContent = `축복 강화 (${blessCount}장, +1~+3 도약 · ${blessFee.toLocaleString()} 크로니아)`;
          btnBless.onclick = () => {
            const res = GameEngine.performEnchant('blessed_scroll', item.uid);
            if (!res.ok) {
              lastEnchantFeedback = { vaporized: false, text: res.msg };
            } else if (res.result === 'success') {
              lastEnchantFeedback = {
                vaporized: false,
                text: `🌟 축복 +${res.stepGain} 도약 성공! -> [+${res.newEnchant} ${res.item.name}]! (수수료 -${res.fee.toLocaleString()} 크로니아)`
              };
            } else if (res.result === 'vaporized') {
              lastEnchantFeedback = {
                vaporized: true,
                text: `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${res.lostName}, 수수료 -${res.fee.toLocaleString()} 크로니아)`
              };
              selectedInvUid = null;
            }
            updateHud();
            renderInventoryModal(GameEngine.getState());
          };
          actWrap.appendChild(btnBless);
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // [모달 2] 장비 장착창 & 상세 스탯
  // --------------------------------------------------------------------------
  function renderEquipmentModal(st) {
    const p = st.player;
    const d = st.derivedStats;
    const body = els.modalBodyContent;

    const slotLabels = {
      weapon: '무기',
      helm: '투구',
      armor: '갑옷',
      sub: '보조'
    };

    let slotsHtml = '';
    Object.entries(slotLabels).forEach(([slot, label]) => {
      const eq = p.equipment[slot];
      const nameTxt = eq
        ? `${eq.enchant > 0 ? '+' + eq.enchant + ' ' : ''}${eq.name}`
        : '<span style="color:#6b7280;">미장착</span>';
      slotsHtml += `
        <div class="equip-slot-row">
          <span class="slot-type">${label}</span>
          <span class="slot-item-name" style="color:${eq?.enchant >= 7 ? '#ffd86b' : '#f5ead6'}">${nameTxt}</span>
          ${eq ? `<button class="btn-classic" data-unequip="${slot}" style="padding:4px 8px; font-size:11px;">해제</button>` : ''}
        </div>
      `;
    });

    body.innerHTML = `
      <div class="equip-layout">
        <div>
          <div style="font-size:12.5px; font-weight:800; color:#cfa863; margin-bottom:7px;">현재 착용 장비</div>
          <div class="equip-slots-list">${slotsHtml}</div>
          <div style="margin-top:12px; display:flex; gap:8px;">
            <button class="btn-classic gold" id="btnGoInvFromEq" style="flex:1;">인벤토리 / 두루마리 강화</button>
            <button class="btn-classic" id="btnGoForgeFromEq" style="flex:1;">대장간 모루 강화</button>
          </div>
        </div>
        <div>
          <div style="font-size:12.5px; font-weight:800; color:#cfa863; margin-bottom:7px;">영웅 전투 능력치</div>
          <div class="stats-summary-box">
            <div class="stat-line"><span>직업 / 레벨</span><strong>${p.className} (Lv.${p.level})</strong></div>
            <div class="stat-line"><span>최대 HP / MP</span><strong>${d.maxHp} / ${d.maxMp}</strong></div>
            <div class="stat-line"><span>공격력 (ATK)</span><strong>${d.atk}</strong></div>
            <div class="stat-line"><span>방어력 (AC)</span><strong>${d.def}</strong></div>
            <div class="stat-line"><span>치명타 확률</span><strong>${Math.round(d.crit * 100)}%</strong></div>
            <div class="stat-line"><span>공격 속도</span><strong>${d.atkSpeedMult.toFixed(2)}배</strong></div>
            <div class="stat-line"><span>이동 속도</span><strong>${d.moveSpeedMult.toFixed(2)}배</strong></div>
            <div class="stat-line"><span>몬스터 처치</span><strong>${p.stats.kills || 0}마리</strong></div>
            <div class="stat-line"><span>보스 토벌</span><strong>${p.stats.bossKills || 0}회</strong></div>
          </div>
        </div>
      </div>
    `;

    body.querySelectorAll('[data-unequip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        GameEngine.unequipSlot(btn.dataset.unequip);
        renderEquipmentModal(GameEngine.getState());
      });
    });

    body.querySelector('#btnGoInvFromEq').onclick = () => openModal('inventory');
    body.querySelector('#btnGoForgeFromEq').onclick = () => openModal('forge');
  }

  // --------------------------------------------------------------------------
  // [모달 3] 강화의 대장장이 철루 (전용 모루 인챈트 UI)
  // --------------------------------------------------------------------------
  function renderForgeModal(st) {
    const p = st.player;
    const curVal = Math.max(0, Math.floor(Number(p.cur ?? p.gold ?? 0)));
    const body = els.modalBodyContent;

    const allEquips = [];
    Object.values(p.equipment).forEach((eq) => { if (eq) allEquips.push(eq); });
    p.bagEquips.forEach((eq) => allEquips.push(eq));

    const scrollTpl = GameData.CONSUMABLES[forgeScrollId] || GameData.CONSUMABLES.weapon_scroll;
    const isBlessed = Boolean(scrollTpl.blessed);
    const validTargets = allEquips.filter((eq) =>
      scrollTpl.enchantTarget === 'any' || scrollTpl.enchantTarget === eq.equipCategory
    );

    if (!validTargets.some((e) => e.uid === forgeTargetUid)) {
      forgeTargetUid = validTargets[0]?.uid || null;
    }
    const targetItem = validTargets.find((e) => e.uid === forgeTargetUid) || null;
    const targetTpl = targetItem
      ? GameData.EQUIP_TEMPLATES[targetItem.templateId || targetItem.itemId] || null
      : null;
    const scrollCnt = Math.max(0, Math.floor(Number(p.consumables[forgeScrollId] || 0)));

    let curEnchant = 0;
    let maxEnhance = 12;
    let atCap = false;
    let requiredFee = 0;
    let rateBadge = '';
    let feeLineHtml = '';
    let disableReason = '';

    if (targetItem) {
      curEnchant = Math.max(0, Math.floor(Number(targetItem.enchant) || 0));
      maxEnhance =
        Number(targetTpl?.maxEnhance) ||
        (targetItem.equipCategory === 'weapon' ? 12 : 10);
      atCap = curEnchant >= maxEnhance;
      requiredFee = atCap
        ? 0
        : calcEnchantFee(
            {
              grade: targetTpl?.grade || targetItem.grade,
              rarity: targetTpl?.rarity || targetItem.rarity,
              enchant: curEnchant
            },
            isBlessed
          );

      if (atCap) {
        rateBadge = `<div class="forge-rate-badge safe">
          +${curEnchant} MAX | 최대 강화 상한(+${maxEnhance})에 도달한 장비입니다.
        </div>`;
      } else {
        const rate = Math.round(
          getEnchantChance(targetItem.equipCategory, curEnchant, isBlessed, maxEnhance) * 100
        );
        const isSafe = rate === 100;
        const minTarget = Math.min(maxEnhance, curEnchant + 1);
        const maxTarget = Math.min(maxEnhance, curEnchant + (isBlessed ? 3 : 1));
        const targetRangeLabel =
          isBlessed && maxTarget > minTarget
            ? `+${minTarget}~+${maxTarget} (축복 +1~+3 도약)`
            : `+${minTarget} (${isBlessed ? '축복 상한 클램프' : '일반 +1 상승'})`;

        rateBadge = `<div class="forge-rate-badge ${isSafe ? 'safe' : 'danger'}">
          +${curEnchant} ➔ ${targetRangeLabel} |
          ${isSafe ? '안전 구간 (성공률 100% · 파괴 없음)' : `위험 구간! 성공 확률 ${rate}% (실패 시 장비 증발)`}
        </div>`;
        const shortOfFee = curVal < requiredFee;
        feeLineHtml = `<div class="forge-fee-line ${shortOfFee ? 'insufficient' : ''}">
          💰 강화 수수료: <strong>${requiredFee.toLocaleString()} 크로니아</strong> (보유: ${curVal.toLocaleString()} 크로니아)
        </div>`;
      }
    }

    if (!targetItem) {
      disableReason = '강화할 대상 장비를 선택하세요.';
    } else if (atCap) {
      disableReason = `최대 강화 단계(+${maxEnhance})에 도달하여 더 이상 강화할 수 없습니다.`;
    } else if (scrollCnt <= 0) {
      disableReason = `[${scrollTpl.name}] 수량이 부족합니다. (잡화 상점 구매 가능)`;
    } else if (curVal < requiredFee) {
      disableReason = `강화 수수료 크로니아가 부족합니다. (필요: ${requiredFee.toLocaleString()} / 부족: ${(requiredFee - curVal).toLocaleString()} 크로니아)`;
    }

    const canStrike = Boolean(targetItem && !atCap && scrollCnt > 0 && curVal >= requiredFee);

    body.innerHTML = `
      <div class="inv-gold-bar">
        <span>보유 크로니아: <strong>${curVal.toLocaleString()} 크로니아</strong></span>
        <span style="font-size:11px; color:#cbb894;">축복의 강화 서 사용 시 성공 확률 보정 및 +1 ~ +3 도약!</span>
      </div>

      <div class="sub-tabs">
        <button class="sub-tab-btn ${forgeScrollId === 'weapon_scroll' ? 'active' : ''}" data-fscroll="weapon_scroll">
          무기 강화 두루마리 (${p.consumables.weapon_scroll || 0})
        </button>
        <button class="sub-tab-btn ${forgeScrollId === 'armor_scroll' ? 'active' : ''}" data-fscroll="armor_scroll">
          방어구 강화 두루마리 (${p.consumables.armor_scroll || 0})
        </button>
        <button class="sub-tab-btn ${forgeScrollId === 'blessed_scroll' ? 'active' : ''}" data-fscroll="blessed_scroll">
          축복의 강화 서 (${p.consumables.blessed_scroll || 0})
        </button>
      </div>

      <div class="forge-box">
        <div style="font-size:12px; color:#d6c39d;">"무기는 +6, 방어구는 +4까지 내 이름을 걸고 안전하게 벼려주지. 그 이상은 운명에 맡기게!"</div>
        <div class="forge-slots">
          <div class="forge-slot ${scrollCnt > 0 ? 'filled' : ''}">
            <strong style="color:#ffd86b;">${scrollTpl.name}</strong>
            <span>보유: ${scrollCnt}장 · ${isBlessed ? '예상 +1~+3 도약' : '예상 +1 상승'}</span>
          </div>
          <span style="font-size:20px; color:#cfa863;">+</span>
          <div class="forge-slot ${targetItem ? 'filled' : ''}">
            <strong style="color:#fff;">${targetItem ? `+${curEnchant} ${targetItem.name}` : '대상 장비 없음'}</strong>
            <span style="color:#a99b84;">${targetItem ? `${targetItem.equipCategory === 'weapon' ? '무기' : '방어구'} (상한 +${maxEnhance})` : '-'}</span>
          </div>
        </div>
        ${rateBadge}
        ${feeLineHtml}
        ${disableReason ? `<div class="forge-disable-reason">⚠ ${escapeHtml(disableReason)}</div>` : ''}
        ${lastEnchantFeedback ? `<div style="margin:8px 0; font-size:12.5px; font-weight:800; color:${lastEnchantFeedback.vaporized ? '#93c5fd' : '#ffd86b'};">${escapeHtml(lastEnchantFeedback.text)}</div>` : ''}
        <div>
          <button class="btn-classic gold" id="btnStrikeAnvil" style="padding:10px 24px; font-size:14px;" ${canStrike ? '' : 'disabled'}>
            🔨 모루 위에서 강화 시도${targetItem && !atCap ? ` (${requiredFee.toLocaleString()} 크로니아)` : ''}
          </button>
        </div>
      </div>

      <div style="font-size:12px; font-weight:800; color:#cfa863; margin-bottom:6px;">강화할 장비 선택</div>
      <div class="item-grid" id="forgeEquipGrid"></div>
    `;

    body.querySelectorAll('[data-fscroll]').forEach((btn) => {
      btn.onclick = () => {
        forgeScrollId = btn.dataset.fscroll;
        lastEnchantFeedback = null;
        renderForgeModal(GameEngine.getState());
      };
    });

    const grid = body.querySelector('#forgeEquipGrid');
    validTargets.forEach((eq) => {
      const eqTpl = GameData.EQUIP_TEMPLATES[eq.templateId || eq.itemId] || null;
      const eqLv = Math.max(0, Math.floor(Number(eq.enchant) || 0));
      const eqCap = Number(eqTpl?.maxEnhance) || (eq.equipCategory === 'weapon' ? 12 : 10);
      const eqFee = eqLv >= eqCap
        ? 0
        : calcEnchantFee(
            { grade: eqTpl?.grade || eq.grade, rarity: eqTpl?.rarity || eq.rarity, enchant: eqLv },
            isBlessed
          );
      const card = document.createElement('div');
      card.className = `item-slot-card rarity-${eq.rarity} ${eq.uid === forgeTargetUid ? 'enchant-target-glow' : ''}`;
      card.innerHTML = `
        <div class="item-title ${eqLv >= 7 ? 'high-enchant' : ''}">+${eqLv} ${eq.name}</div>
        <div class="item-meta-line">${eqLv >= eqCap ? `최대 강화 (+${eqCap} MAX)` : `수수료: ${eqFee.toLocaleString()} 크로니아`}</div>
      `;
      card.onclick = () => {
        forgeTargetUid = eq.uid;
        lastEnchantFeedback = null;
        renderForgeModal(GameEngine.getState());
      };
      grid.appendChild(card);
    });

    const strikeBtn = body.querySelector('#btnStrikeAnvil');
    if (strikeBtn) {
      strikeBtn.onclick = () => {
        if (!targetItem) return;
        const res = GameEngine.performEnchant(forgeScrollId, targetItem.uid);
        if (!res.ok) {
          lastEnchantFeedback = { vaporized: false, text: res.msg };
        } else if (res.result === 'success') {
          const jumpLabel =
            res.isBlessed && res.stepGain > 1
              ? `+${res.stepGain} 도약 성공!`
              : `+${res.stepGain} 강화 성공!`;
          lastEnchantFeedback = {
            vaporized: false,
            text: `✨ ${jumpLabel} [+${res.oldEnchant} ➔ +${res.newEnchant} ${res.item.name}] (수수료 -${res.fee.toLocaleString()} 크로니아)`
          };
        } else {
          lastEnchantFeedback = {
            vaporized: true,
            text: `💠 강화에 실패하여 장비가 푸른 빛을 내며 증발했습니다! (${res.lostName}, 수수료 -${res.fee.toLocaleString()} 크로니아)`
          };
          forgeTargetUid = null;
        }
        updateHud();
        renderForgeModal(GameEngine.getState());
      };
    }
  }

  // --------------------------------------------------------------------------
  // [모달 4] 변신 시스템 (오크 전사 / 붉은 기사 / 망각의 기사)
  // --------------------------------------------------------------------------
  function renderPolymorphModal(st) {
    const p = st.player;
    const body = els.modalBodyContent;
    const scrollCnt = p.consumables.poly_scroll || 0;

    body.innerHTML = `
      <div class="inv-gold-bar">
        <span>보유 변신 두루마리: <strong>${scrollCnt}장</strong></span>
        ${p.polymorph.activeId
          ? `<button class="btn-classic danger" id="btnCancelPoly" style="padding:4px 10px;">변신 해제</button>`
          : '<span style="font-size:11.5px; color:#a99b84;">변신 시 외형과 공격/이동 속도가 비약적으로 상승합니다!</span>'}
      </div>
      <div class="poly-grid" id="polyCardsGrid"></div>
    `;

    const cancelBtn = body.querySelector('#btnCancelPoly');
    if (cancelBtn) {
      cancelBtn.onclick = () => {
        GameEngine.applyPolymorph(null);
        renderPolymorphModal(GameEngine.getState());
      };
    }

    const grid = body.querySelector('#polyCardsGrid');
    GameData.POLYMORPHS.forEach((poly) => {
      const isActive = p.polymorph.activeId === poly.id && p.polymorph.remainSec > 0;
      const card = document.createElement('div');
      card.className = `poly-card ${isActive ? 'active-poly' : ''}`;

      const cvs = document.createElement('canvas');
      cvs.width = 56;
      cvs.height = 56;
      SpriteBank.drawActorPortrait(cvs, `poly_${poly.id}`);

      const info = document.createElement('div');
      info.innerHTML = `
        <div class="poly-title">${poly.name}</div>
        <div class="poly-stats">
          ⚡ 공격속도 <strong>${poly.atkSpeedMult.toFixed(2)}배</strong><br/>
          💨 이동속도 <strong>${poly.moveSpeedMult.toFixed(2)}배</strong><br/>
          ⚔ 추가 공격력 +${poly.bonusAtk}
        </div>
      `;

      const btn = document.createElement('button');
      btn.className = 'btn-classic gold';
      btn.style.width = '100%';
      btn.textContent = isActive ? `변신 적용중 (${Math.ceil(p.polymorph.remainSec)}s)` : '변신하기 (두루마리 1장)';
      btn.onclick = () => {
        const res = GameEngine.applyPolymorph(poly.id);
        if (!res.ok) {
          GameEngine.log(res.msg, 'warn');
        } else {
          closeModal();
        }
      };

      card.appendChild(cvs);
      card.appendChild(info);
      card.appendChild(btn);
      grid.appendChild(card);
    });
  }

  // --------------------------------------------------------------------------
  // [모달 5] 도라의 잡화 상점 (물약 / 강화 두루마리 / 장비 구매 & 전리품 판매 + 즉시 저장)
  // --------------------------------------------------------------------------
  function renderShopModal(st) {
    const p = st.player;
    const curVal = Math.floor(p.cur ?? p.gold ?? 0);
    const body = els.modalBodyContent;

    body.innerHTML = `
      <div class="inv-gold-bar">
        <span>보유 크로니아: <strong>${curVal.toLocaleString()} 크로니아</strong></span>
        <span style="font-size:11px; color:#a99b84;">도라: "모험에 필요한 물약과 강화 두루마리가 준비되어 있어요!"</span>
      </div>
      <div class="sub-tabs">
        <button class="sub-tab-btn ${shopTab === 'consumables' ? 'active' : ''}" data-stab="consumables">물약 · 두루마리 구매</button>
        <button class="sub-tab-btn ${shopTab === 'equipment' ? 'active' : ''}" data-stab="equipment">무기 · 방어구 구매</button>
        <button class="sub-tab-btn ${shopTab === 'sell' ? 'active' : ''}" data-stab="sell">가방 장비 판매 (${p.bagEquips.length})</button>
      </div>
      <div class="shop-list" id="shopItemsList"></div>
    `;

    body.querySelectorAll('[data-stab]').forEach((b) => {
      b.onclick = () => {
        shopTab = b.dataset.stab;
        renderShopModal(GameEngine.getState());
      };
    });

    const listEl = body.querySelector('#shopItemsList');

    if (shopTab === 'consumables') {
      GameData.SHOP_CATALOG.consumables.forEach((id) => {
        const tpl = GameData.CONSUMABLES[id];
        if (!tpl) return;
        const row = document.createElement('div');
        row.className = 'shop-row';

        const left = document.createElement('div');
        left.className = 'shop-item-left';
        const cvs = document.createElement('canvas');
        cvs.width = 24;
        cvs.height = 24;
        SpriteBank.drawIconToCanvas(cvs, tpl.iconType);

        const txt = document.createElement('div');
        txt.innerHTML = `
          <div class="item-title">${tpl.name} <span style="font-size:11px; color:#93c5fd;">(보유: ${p.consumables[id] || 0})</span></div>
          <div class="item-meta-line">${tpl.desc}</div>
          <div class="item-meta-line" style="color:#ffd86b; font-weight:700;">가격: ${tpl.price.toLocaleString()} 크로니아</div>
        `;
        left.appendChild(cvs);
        left.appendChild(txt);

        const btns = document.createElement('div');
        btns.className = 'shop-buy-btns';
        [1, 10].forEach((qty) => {
          const cost = tpl.price * qty;
          const b = document.createElement('button');
          b.className = 'btn-classic';
          b.disabled = curVal < cost;
          b.textContent = `${qty}개 구매`;
          b.onclick = () => {
            const nowCur = Math.floor(p.cur ?? p.gold ?? 0);
            if (nowCur < cost) return;
            p.cur = nowCur - cost;
            p.gold = p.cur;
            p.consumables[id] = (p.consumables[id] || 0) + qty;
            SoundEngine.playGoldDrop();
            GameEngine.log(`[상점] ${tpl.name} ${qty}개를 구매했습니다. (-${cost.toLocaleString()} 크로니아)`, 'gold');
            GameEngine.saveCurrentCharacter(true);
            updateHud();
            renderShopModal(GameEngine.getState());
          };
          btns.appendChild(b);
        });

        row.appendChild(left);
        row.appendChild(btns);
        listEl.appendChild(row);
      });
    } else if (shopTab === 'equipment') {
      GameData.SHOP_CATALOG.equipment.forEach((tplId) => {
        const tpl = GameData.EQUIP_TEMPLATES[tplId];
        if (!tpl) return;
        const usable = tpl.classes.includes(p.classId);
        const row = document.createElement('div');
        row.className = 'shop-row';

        const left = document.createElement('div');
        left.className = 'shop-item-left';
        const cvs = document.createElement('canvas');
        cvs.width = 24;
        cvs.height = 24;
        SpriteBank.drawIconToCanvas(cvs, tpl.iconType);

        const txt = document.createElement('div');
        txt.innerHTML = `
          <div class="item-title">[${tpl.rarity === 'rare' ? '희귀' : '일반'}] ${tpl.name} ${usable ? '<span style="color:#4ade80; font-size:10.5px;">(착용가능)</span>' : '<span style="color:#9ca3af; font-size:10.5px;">(타직업)</span>'}</div>
          <div class="item-meta-line">공격 +${tpl.atk || 0} / 방어 +${tpl.def || 0} | ${tpl.desc}</div>
          <div class="item-meta-line" style="color:#ffd86b; font-weight:700;">가격: ${tpl.price.toLocaleString()} 크로니아</div>
        `;
        left.appendChild(cvs);
        left.appendChild(txt);

        const b = document.createElement('button');
        b.className = 'btn-classic gold';
        b.disabled = curVal < tpl.price;
        b.textContent = '구매';
        b.onclick = () => {
          const nowCur = Math.floor(p.cur ?? p.gold ?? 0);
          if (nowCur < tpl.price) return;
          p.cur = nowCur - tpl.price;
          p.gold = p.cur;
          p.bagEquips.push({
            uid: `eq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            templateId: tpl.templateId,
            name: tpl.name,
            slot: tpl.slot,
            equipCategory: tpl.equipCategory,
            iconType: tpl.iconType,
            rarity: tpl.rarity,
            enchant: 0
          });
          SoundEngine.playGoldDrop();
          GameEngine.log(`[상점] [${tpl.name}] 장비를 구매하여 인벤토리에 넣었습니다. (-${tpl.price.toLocaleString()} 크로니아)`, 'drop');
          GameEngine.saveCurrentCharacter(true);
          updateHud();
          renderShopModal(GameEngine.getState());
        };

        row.appendChild(left);
        row.appendChild(b);
        listEl.appendChild(row);
      });
    } else {
      // 가방 장비 판매
      if (p.bagEquips.length === 0) {
        listEl.innerHTML = `<div style="padding:20px; text-align:center; color:#9ca3af;">판매할 수 있는 미장착 가방 장비가 없습니다.</div>`;
        return;
      }
      p.bagEquips.forEach((eq, idx) => {
        const tpl = GameData.EQUIP_TEMPLATES[eq.templateId];
        const sellVal = (tpl?.sellPrice || 100) + (eq.enchant || 0) * 250;
        const row = document.createElement('div');
        row.className = 'shop-row';
        row.innerHTML = `
          <div>
            <div class="item-title">${eq.enchant > 0 ? '+' + eq.enchant + ' ' : ''}${eq.name}</div>
            <div class="item-meta-line" style="color:#fde047;">매입가: ${sellVal.toLocaleString()} 크로니아</div>
          </div>
          <button class="btn-classic danger">판매</button>
        `;
        row.querySelector('button').onclick = () => {
          p.bagEquips.splice(idx, 1);
          p.cur = Math.floor(p.cur ?? p.gold ?? 0) + sellVal;
          p.gold = p.cur;
          SoundEngine.playGoldDrop();
          GameEngine.log(`[상점] ${eq.name}을(를) 판매하여 +${sellVal.toLocaleString()} 크로니아를 받았습니다.`, 'gold');
          GameEngine.saveCurrentCharacter(true);
          updateHud();
          renderShopModal(GameEngine.getState());
        };
        listEl.appendChild(row);
      });
    }
  }

  // --------------------------------------------------------------------------
  // [모달 6] 창고지기 도린의 금고 (아이템 및 크로니아 보관 + 즉시 저장)
  // --------------------------------------------------------------------------
  function renderWarehouseModal(st) {
    const p = st.player;
    const wh = p.warehouse;
    const bagCur = Math.floor(p.cur ?? p.gold ?? 0);
    const whCur = Math.floor(wh.cur ?? wh.gold ?? 0);
    const body = els.modalBodyContent;

    body.innerHTML = `
      <div class="inv-gold-bar">
        <span>가방 크로니아: <strong>${bagCur.toLocaleString()}</strong> | 창고 보관 크로니아: <strong>${whCur.toLocaleString()}</strong></span>
        <div style="display:flex; gap:5px;">
          <button class="btn-classic" id="btnDepGold" ${bagCur < 1000 ? 'disabled' : ''}>1,000 맡기기</button>
          <button class="btn-classic" id="btnWitGold" ${whCur < 1000 ? 'disabled' : ''}>1,000 찾기</button>
        </div>
      </div>

      <div class="equip-layout">
        <div>
          <div style="font-size:12px; font-weight:800; color:#cfa863; margin-bottom:6px;">내 가방 장비 (클릭하여 보관)</div>
          <div class="shop-list" id="whBagList"></div>
        </div>
        <div>
          <div style="font-size:12px; font-weight:800; color:#cfa863; margin-bottom:6px;">창고 보관 장비 (${wh.equips.length}개, 클릭하여 찾기)</div>
          <div class="shop-list" id="whVaultList"></div>
        </div>
      </div>
    `;

    body.querySelector('#btnDepGold').onclick = () => {
      const nowBag = Math.floor(p.cur ?? p.gold ?? 0);
      const nowWh = Math.floor(wh.cur ?? wh.gold ?? 0);
      if (nowBag >= 1000) {
        p.cur = nowBag - 1000;
        p.gold = p.cur;
        wh.cur = nowWh + 1000;
        wh.gold = wh.cur;
        SoundEngine.playGoldDrop();
        GameEngine.saveCurrentCharacter(true);
        updateHud();
        renderWarehouseModal(GameEngine.getState());
      }
    };
    body.querySelector('#btnWitGold').onclick = () => {
      const nowBag = Math.floor(p.cur ?? p.gold ?? 0);
      const nowWh = Math.floor(wh.cur ?? wh.gold ?? 0);
      if (nowWh >= 1000) {
        wh.cur = nowWh - 1000;
        wh.gold = wh.cur;
        p.cur = nowBag + 1000;
        p.gold = p.cur;
        SoundEngine.playGoldDrop();
        GameEngine.saveCurrentCharacter(true);
        updateHud();
        renderWarehouseModal(GameEngine.getState());
      }
    };

    const bagEl = body.querySelector('#whBagList');
    if (p.bagEquips.length === 0) {
      bagEl.innerHTML = `<div style="font-size:11.5px; color:#9ca3af; padding:10px;">보관할 미장착 장비가 없습니다.</div>`;
    } else {
      p.bagEquips.forEach((eq, idx) => {
        const div = document.createElement('div');
        div.className = 'shop-row';
        div.innerHTML = `<span class="item-title">${eq.enchant > 0 ? '+' + eq.enchant + ' ' : ''}${eq.name}</span><button class="btn-classic">보관</button>`;
        div.querySelector('button').onclick = () => {
          p.bagEquips.splice(idx, 1);
          wh.equips.push(eq);
          GameEngine.saveCurrentCharacter(true);
          renderWarehouseModal(GameEngine.getState());
        };
        bagEl.appendChild(div);
      });
    }

    const vaultEl = body.querySelector('#whVaultList');
    if (wh.equips.length === 0) {
      vaultEl.innerHTML = `<div style="font-size:11.5px; color:#9ca3af; padding:10px;">창고가 비어 있습니다.</div>`;
    } else {
      wh.equips.forEach((eq, idx) => {
        const div = document.createElement('div');
        div.className = 'shop-row';
        div.innerHTML = `<span class="item-title">${eq.enchant > 0 ? '+' + eq.enchant + ' ' : ''}${eq.name}</span><button class="btn-classic gold">찾기</button>`;
        div.querySelector('button').onclick = () => {
          wh.equips.splice(idx, 1);
          p.bagEquips.push(eq);
          GameEngine.saveCurrentCharacter(true);
          renderWarehouseModal(GameEngine.getState());
        };
        vaultEl.appendChild(div);
      });
    }
  }

  // --------------------------------------------------------------------------
  // [모달 7] 결의단 영웅 최대 10인 랭킹 & 서버 전광판 기록
  // --------------------------------------------------------------------------
  async function renderRankingModal(st) {
    await GameEngine.saveCurrentCharacter(true);
    const rankings = await StorageService.getRankings(st.session.secretCode);
    const notices = await StorageService.getGlobalNotices(st.session.secretCode);
    const body = els.modalBodyContent;

    let rowsHtml = '';
    rankings.forEach((r, i) => {
      const medal = i === 0 ? '👑 1위' : i === 1 ? '🥈 2위' : i === 2 ? '🥉 3위' : `${i + 1}위`;
      const isMe = r.nickname === st.player.nickname;
      rowsHtml += `
        <tr class="${isMe ? 'me-row' : ''}">
          <td><strong>${medal}</strong></td>
          <td style="color:#fff6dc; font-weight:700;">${escapeHtml(r.nickname)}</td>
          <td>${r.className}</td>
          <td>Lv.${r.level}</td>
          <td style="color:#ffd86b;">${escapeHtml(r.weaponText)}</td>
          <td>${r.bossKills}회</td>
          <td>${r.powerScore.toLocaleString()}</td>
        </tr>
      `;
    });

    const noticeHtml = notices.length === 0
      ? '<div style="color:#8c806d; font-size:11.5px;">아직 등록된 서버 전광판 알림이 없습니다. +7 강화나 보스 토벌에 도전하세요!</div>'
      : notices.slice(0, 6).map((n) =>
        `<div style="font-size:11.5px; padding:3px 0; color:${n.tone === 'red' ? '#fca5a5' : '#fde047'};">• ${escapeHtml(n.message)}</div>`
      ).join('');

    body.innerHTML = `
      <div class="inv-gold-bar">
        <span>비밀코드 <strong>[${escapeHtml(st.session.secretCode)}]</strong> 등록 영웅: <strong>${rankings.length} / 10명</strong></span>
        <span style="font-size:11px; color:#a99b84;">실시간 전투력 및 레벨 기준 순위</span>
      </div>
      <table class="ranking-table">
        <thead>
          <tr>
            <th>순위</th>
            <th>닉네임</th>
            <th>직업</th>
            <th>레벨</th>
            <th>장착 무기</th>
            <th>보스</th>
            <th>전투력</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>

      <div style="margin-top:14px; padding:10px; background:#110e0b; border:1px solid #463927; border-radius:4px;">
        <div style="font-size:12px; font-weight:800; color:#cfa863; margin-bottom:5px;">📢 최근 서버 전광판 주요 기록</div>
        ${noticeHtml}
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // [모달 8] 자동사냥 · 자동물약 · 자동귀환 설정 및 편의 이동
  // --------------------------------------------------------------------------
  function renderAutoSettingModal(st) {
    const p = st.player;
    const cfg = p.autoSettings;
    const body = els.modalBodyContent;

    body.innerHTML = `
      <div class="setting-group">
        <div style="font-size:13px; font-weight:800; color:#ffd86b; margin-bottom:6px;">🧪 자동 생존 설정</div>
        <div class="setting-row">
          <span>붉은 회복약 자동 복용 HP 기준: <strong id="lblAutoPot" style="color:#4ade80;">${cfg.autoPotionPct}%</strong> 이하</span>
          <input type="range" id="rngAutoPot" min="20" max="90" step="5" value="${cfg.autoPotionPct}" />
        </div>
        <div class="setting-row">
          <span>귀환 두루마리 긴급 사용 HP 기준: <strong id="lblAutoRet" style="color:#f87171;">${cfg.autoReturnPct}%</strong> 이하</span>
          <input type="range" id="rngAutoRet" min="0" max="50" step="5" value="${cfg.autoReturnPct}" />
        </div>
      </div>

      <div class="setting-group">
        <div style="font-size:13px; font-weight:800; color:#ffd86b; margin-bottom:6px;">⚔ [AUTO] 자동사냥 세부 동작</div>
        <div class="setting-row">
          <span>자동사냥 중 직업 스킬 자동 시전 (MP 여유 시)</span>
          <input type="checkbox" id="chkAutoSkill" ${cfg.autoUseSkill ? 'checked' : ''} />
        </div>
        <div class="setting-row">
          <span>주변 크로니아 및 드롭 아이템 자동 줍기</span>
          <input type="checkbox" id="chkAutoLoot" ${cfg.autoLoot ? 'checked' : ''} />
        </div>
      </div>

      <div class="setting-group" style="display:flex; flex-wrap:wrap; gap:8px; justify-content:space-between;">
        <button class="btn-classic gold" id="btnQuickPortal">
          🌀 ${p.mapId === 'whisper_isle' ? '잿빛 숲(사냥터) 즉시 이동' : '속삭임 섬(안전지대) 즉시 이동'}
        </button>
        <button class="btn-classic" id="btnSwitchChar">
          🚪 저장 후 캐릭터 변경(성문으로)
        </button>
      </div>
    `;

    const rngPot = body.querySelector('#rngAutoPot');
    const lblPot = body.querySelector('#lblAutoPot');
    rngPot.oninput = () => {
      cfg.autoPotionPct = Number(rngPot.value);
      lblPot.textContent = `${cfg.autoPotionPct}%`;
    };

    const rngRet = body.querySelector('#rngAutoRet');
    const lblRet = body.querySelector('#lblAutoRet');
    rngRet.oninput = () => {
      cfg.autoReturnPct = Number(rngRet.value);
      lblRet.textContent = `${cfg.autoReturnPct}%`;
    };

    body.querySelector('#chkAutoSkill').onchange = (e) => {
      cfg.autoUseSkill = e.target.checked;
    };
    body.querySelector('#chkAutoLoot').onchange = (e) => {
      cfg.autoLoot = e.target.checked;
    };

    body.querySelector('#btnQuickPortal').onclick = () => {
      SoundEngine.playTeleport();
      if (p.mapId === 'whisper_isle') {
        GameEngine.enterMap('ash_forest');
      } else {
        GameEngine.enterMap('whisper_isle');
      }
      closeModal();
    };

    body.querySelector('#btnSwitchChar').onclick = async () => {
      await GameEngine.saveCurrentCharacter(false);
      await GameEngine.disconnectMultiplayer();
      SessionManager.clearSession();
      window.location.reload();
    };
  }

  // ==========================================================================
  // 5. 상단/우하단 버튼 이벤트 바인딩
  // ==========================================================================
  function bindHudButtons() {
    if (els.saveAlertBanner) {
      const dismissBtn = els.saveAlertBanner.querySelector('.banner-dismiss-btn');
      if (dismissBtn) {
        dismissBtn.addEventListener('click', () => {
          els.saveAlertBanner.classList.add('hidden');
        });
      }
    }

    document.querySelectorAll('.menu-icon-btn[data-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        SoundEngine.unlock();
        openModal(btn.dataset.modal);
      });
    });

    els.btnManualSave.addEventListener('click', () => {
      SoundEngine.unlock();
      GameEngine.saveCurrentCharacter(false);
    });

    els.btnSoundToggle.addEventListener('click', () => {
      const muted = SoundEngine.toggleMute();
      els.btnSoundToggle.textContent = muted ? '🔇' : '🔊';
      GameEngine.log(muted ? '효과음이 음소거되었습니다.' : '효과음이 활성화되었습니다.', 'info');
    });

    els.btnToggleLog.addEventListener('click', () => {
      const collapsed = els.systemLogBox.classList.toggle('collapsed');
      els.btnToggleLog.textContent = collapsed ? '펼치기' : '접기';
    });

    els.btnAutoToggle.addEventListener('click', () => {
      SoundEngine.unlock();
      GameEngine.toggleAutoHunt();
    });

    els.btnPickupAction.addEventListener('click', () => {
      SoundEngine.unlock();
      GameEngine.pickupNearestOrInteract();
    });

    els.btnSubSkill.addEventListener('click', () => {
      SoundEngine.unlock();
      GameEngine.useSecondarySkill();
    });

    els.btnCloseModal.addEventListener('click', closeModal);
    els.modalBackdrop.addEventListener('click', (e) => {
      if (e.target === els.modalBackdrop) closeModal();
    });

    els.btnCancelEnchantMode.addEventListener('click', () => {
      setEnchantPendingMode(null);
      if (activeModalType === 'inventory') renderInventoryModal(GameEngine.getState());
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (enchantPendingScrollId) {
          setEnchantPendingMode(null);
          if (activeModalType === 'inventory') renderInventoryModal(GameEngine.getState());
        } else if (activeModalType) {
          closeModal();
        }
      }
    });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // 엔진 콜백 연결 및 구동 시작
  GameEngine.setCallbacks({
    onLog: appendSystemLog,
    onHudUpdate: updateHud,
    onOpenModal: openModal,
    onInventoryChanged: () => {
      updateHud();
      if (activeModalType === 'inventory' || activeModalType === 'equipment') {
        renderActiveModal();
      }
    }
  });

  mountHudEnhancements();
  bindHudButtons();
  initLoginScreen();

  const optionalChat = import.meta.glob('./chatPanel.js');
  Object.values(optionalChat).forEach((load) => load().then((m) => m.initChatPanel?.()));

  tryAutoRestoreSession();
}
