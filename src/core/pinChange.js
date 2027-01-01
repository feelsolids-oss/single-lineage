/* ==========================================================================
   pinChange.js - [Phase C22] 캐릭터 비밀번호(4자리 비밀 인장 PIN) 변경 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저 · Node · Vitest 공용)
   - 핵심 불변식:
     1) 발트라 연대기 비밀 인장(PIN)은 정확히 숫자 4자리(/^\d{4}$/)만 허용한다.
     2) 현재 PIN 검증, 신규 PIN = 확인 PIN 일치 검증, 기존 PIN과 동일 여부 차단을 수행한다.
     3) 평문 PIN은 어떠한 로그나 브로드캐스트 패킷에도 남기지 않는다.
   ========================================================================== */

export const PIN_REGEX = /^\d{4}$/;

/**
 * 입력 문자열에서 숫자만 추출해 최대 4자리로 정규화한다.
 */
export function sanitizePinDigits(raw) {
  return String(raw ?? '')
    .replace(/\D+/g, '')
    .slice(0, 4);
}

/**
 * 비밀번호(4자리 PIN) 변경 요청 입력값을 사전 검증한다.
 */
export function validatePinChangeInput({
  currentPin = '',
  newPin = '',
  confirmPin = '',
  requireIdentity = false,
  roomCode = '',
  nickname = ''
} = {}) {
  const cleanRoom = String(roomCode ?? '').trim();
  const cleanName = String(nickname ?? '').trim();
  const cur = String(currentPin ?? '').trim();
  const next = String(newPin ?? '').trim();
  const confirm = String(confirmPin ?? '').trim();

  if (requireIdentity) {
    if (cleanRoom.length < 2 || cleanRoom.length > 16) {
      return {
        ok: false,
        code: 'INVALID_ROOM',
        error: '월드 비밀코드를 2~16자로 입력해주세요.'
      };
    }
    if (cleanName.length < 2 || cleanName.length > 10) {
      return {
        ok: false,
        code: 'INVALID_NAME',
        error: '비밀번호를 변경할 캐릭터 이름(2~10자)을 입력해주세요.'
      };
    }
  }

  if (!PIN_REGEX.test(cur)) {
    return {
      ok: false,
      code: 'INVALID_CURRENT_PIN',
      error: '현재 비밀번호(숫자 4자리 PIN)를 정확히 입력해주세요.'
    };
  }

  if (!PIN_REGEX.test(next)) {
    return {
      ok: false,
      code: 'INVALID_NEW_PIN',
      error: '새 비밀번호는 숫자 4자리로 입력해주세요.'
    };
  }

  if (next !== confirm) {
    return {
      ok: false,
      code: 'CONFIRM_MISMATCH',
      error: '새 비밀번호와 새 비밀번호 확인이 일치하지 않습니다.'
    };
  }

  if (next === cur) {
    return {
      ok: false,
      code: 'SAME_PIN',
      error: '새 비밀번호는 현재 비밀번호와 다른 4자리 숫자로 입력해주세요.'
    };
  }

  return {
    ok: true,
    code: 'OK',
    roomCode: cleanRoom,
    nickname: cleanName,
    currentPin: cur,
    newPin: next
  };
}
