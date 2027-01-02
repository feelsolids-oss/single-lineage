/* ==========================================================================
   backExitGuard.js - 모바일 취소(뒤로가기) 하드웨어 버튼·스와이프 제스처 종료 방어 SSOT
   - 열린 서브 팝업/모달이 있으면 최상단 UI 레이어를 먼저 닫고 앱 종료를 차단
   - 기본 화면(월드 HUD / 절전 오버레이 / 성문 대기)에서는 종료 확인 팝업 호출
   - DOM 직접 결합 없는 순수 판정 + History API 안전 래퍼
   ========================================================================== */

export const BACK_GUARD_STATE_KEY = '__valtraBackGuard';

export const MOBILE_BACK_ACTIONS = Object.freeze({
  BYPASS_EXIT: 'BYPASS_EXIT',
  CLOSE_EXIT_CONFIRM: 'CLOSE_EXIT_CONFIRM',
  CLOSE_PROGRESSION_POPUP: 'CLOSE_PROGRESSION_POPUP',
  CLOSE_IDENTIFY_POPUP: 'CLOSE_IDENTIFY_POPUP',
  CLOSE_SETTINGS_POPOVER: 'CLOSE_SETTINGS_POPOVER',
  CANCEL_ENCHANT_PENDING: 'CANCEL_ENCHANT_PENDING',
  CLOSE_ACTIVE_MODAL: 'CLOSE_ACTIVE_MODAL',
  OPEN_EXIT_CONFIRM: 'OPEN_EXIT_CONFIRM'
});

/**
 * popstate 발생 시 현재 열린 UI 레이어 우선순위에 따라 수행할 액션을 결정한다.
 */
export function resolveMobileBackAction({
  allowImmediateExit = false,
  exitConfirmOpen = false,
  progressionPopupOpen = false,
  identifyPopupOpen = false,
  settingsPopoverOpen = false,
  enchantPendingActive = false,
  activeModalOpen = false
} = {}) {
  if (allowImmediateExit) {
    return MOBILE_BACK_ACTIONS.BYPASS_EXIT;
  }
  if (exitConfirmOpen) {
    return MOBILE_BACK_ACTIONS.CLOSE_EXIT_CONFIRM;
  }
  if (progressionPopupOpen) {
    return MOBILE_BACK_ACTIONS.CLOSE_PROGRESSION_POPUP;
  }
  if (identifyPopupOpen) {
    return MOBILE_BACK_ACTIONS.CLOSE_IDENTIFY_POPUP;
  }
  if (settingsPopoverOpen) {
    return MOBILE_BACK_ACTIONS.CLOSE_SETTINGS_POPOVER;
  }
  if (enchantPendingActive) {
    return MOBILE_BACK_ACTIONS.CANCEL_ENCHANT_PENDING;
  }
  if (activeModalOpen) {
    return MOBILE_BACK_ACTIONS.CLOSE_ACTIVE_MODAL;
  }
  return MOBILE_BACK_ACTIONS.OPEN_EXIT_CONFIRM;
}

/**
 * 브라우저/PWA 히스토리 스택 최상단에 뒤로가기 보호 센티넬 엔트리를 적재한다.
 * - 이미 센티넬 엔트리 위에 있는 경우 중복 pushState 로 히스토리가 무한 누적되는 것을 방지한다.
 * - popstate 직후(센티넬이 방금 pop 된 상태)에는 forcePush=true 로 즉시 재적재한다.
 */
export function armHistoryBackGuard(win = typeof window !== 'undefined' ? window : null, { forcePush = false } = {}) {
  const hist = win?.history;
  if (!hist || typeof hist.pushState !== 'function') {
    return { armed: false, pushed: false };
  }
  try {
    const curState = hist.state && typeof hist.state === 'object' ? hist.state : {};
    if (!forcePush && curState[BACK_GUARD_STATE_KEY] === true) {
      return { armed: true, pushed: false };
    }
    const nextState = {
      ...curState,
      [BACK_GUARD_STATE_KEY]: true,
      armedAt: Date.now()
    };
    hist.pushState(nextState, '');
    return { armed: true, pushed: true };
  } catch (_) {
    return { armed: false, pushed: false };
  }
}
