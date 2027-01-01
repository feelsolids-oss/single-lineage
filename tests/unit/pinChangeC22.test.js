import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { GameEngine } from '../../src/core/gameEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { sanitizePinDigits, validatePinChangeInput } from '../../src/core/pinChange.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createHarness() {
  const noopClient = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => false,
    sendState: () => false,
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const noopPresence = {
    attach: () => {},
    detach: () => {},
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => [],
    getOnlineCount: () => 0
  };
  const state = {
    net: { RealtimeClient: noopClient, PresenceManager: noopPresence, ready: Promise.resolve() },
    callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
  };
  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, combat, loop };
}

describe('[Phase C22] 캐릭터 비밀번호(4자리 PIN) 변경 순수 규칙·서버 RPC·UI 계약 회귀 테스트', () => {
  afterEach(() => {
    SessionManager.clearSession();
    StorageService.clearSession();
    vi.restoreAllMocks();
  });

  it('1) 숫자 정규화 및 입력 검증: 4자리 숫자·확인 일치·기존 PIN 재사용 차단·성문 계정 식별자 검증', () => {
    expect(sanitizePinDigits('12a3-45')).toBe('1234');
    expect(sanitizePinDigits(' 09 ')).toBe('09');

    expect(
      validatePinChangeInput({ currentPin: '123', newPin: '5678', confirmPin: '5678' }).code
    ).toBe('INVALID_CURRENT_PIN');

    expect(
      validatePinChangeInput({ currentPin: '1234', newPin: '56ab', confirmPin: '56ab' }).code
    ).toBe('INVALID_NEW_PIN');

    expect(
      validatePinChangeInput({ currentPin: '1234', newPin: '5678', confirmPin: '5679' }).code
    ).toBe('CONFIRM_MISMATCH');

    expect(
      validatePinChangeInput({ currentPin: '1234', newPin: '1234', confirmPin: '1234' }).code
    ).toBe('SAME_PIN');

    expect(
      validatePinChangeInput({
        currentPin: '1234',
        newPin: '5678',
        confirmPin: '5678',
        requireIdentity: true,
        roomCode: '1',
        nickname: '철갑'
      }).code
    ).toBe('INVALID_ROOM');

    expect(
      validatePinChangeInput({
        currentPin: '1234',
        newPin: '5678',
        confirmPin: '5678',
        requireIdentity: true,
        roomCode: '1234',
        nickname: '가'
      }).code
    ).toBe('INVALID_NAME');

    const okRes = validatePinChangeInput({
      currentPin: '1234',
      newPin: '9087',
      confirmPin: '9087',
      requireIdentity: true,
      roomCode: ' 1234 ',
      nickname: ' 강철영웅 '
    });
    expect(okRes).toEqual({
      ok: true,
      code: 'OK',
      roomCode: '1234',
      nickname: '강철영웅',
      currentPin: '1234',
      newPin: '9087'
    });
  });

  it('2) 인게임 세션 PIN 변경 연동: 원격 실패 시 무증상 로컬 덮어쓰기 금지 및 성공 시 메모리 세션 PIN 갱신', async () => {
    const h = createHarness();
    const hero = GameData.createNewCharacter('비밀인장영웅', 'knight');
    h.loop.startSession('1234', hero.nickname, '1111', hero);

    SessionManager.saveSession({
      token: 'tok_c22_active',
      characterId: 'uuid_pin_hero',
      roomCode: '1234',
      nickname: hero.nickname
    });
    StorageService.setSession({
      token: 'tok_c22_active',
      characterId: 'uuid_pin_hero',
      roomCode: '1234',
      nickname: hero.nickname
    });

    const rpcSpy = vi
      .spyOn(StorageService, 'changeCharacterPin')
      .mockResolvedValueOnce({
        ok: false,
        source: 'remote',
        code: 'BAD_PIN',
        attemptsLeft: 4,
        error: '현재 비밀번호(PIN)가 일치하지 않습니다. (남은 시도: 4회)'
      });

    const failRes = await h.combat.changeCharacterPin({
      currentPin: '9999',
      newPin: '2580',
      confirmPin: '2580'
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.code).toBe('BAD_PIN');
    expect(h.state.session.pin).toBe('1111');

    rpcSpy.mockResolvedValueOnce({
      ok: true,
      source: 'remote',
      mode: 'session',
      character_id: 'uuid_pin_hero'
    });

    const okRes = await h.combat.changeCharacterPin({
      currentPin: '1111',
      newPin: '2580',
      confirmPin: '2580'
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.mode).toBe('session');
    expect(h.state.session.pin).toBe('2580');
  });

  it('3) 아키텍처·SQL·UI 불변식: gameEngine <= 200줄·32열거키 유지, bcrypt 재해싱·타 세션 정리 및 성문/인게임 UI 확인', () => {
    const engineLines = fs
      .readFileSync(path.join(REPO_ROOT, 'src/core/gameEngine.js'), 'utf8')
      .split(/\r?\n/);
    expect(engineLines.length).toBeLessThanOrEqual(200);
    expect(Object.keys(GameEngine)).toHaveLength(32);
    expect(typeof GameEngine.changeCharacterPin).toBe('function');

    const sqlSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/migrations/20270101070000_phase_c22_pin_change.sql'),
      'utf8'
    );
    expect(sqlSrc).not.toMatch(/create\s+table\b/i);
    expect(sqlSrc).toContain('public.api_change_character_pin');
    expect(sqlSrc).toContain("extensions.crypt(v_new_pin, extensions.gen_salt('bf'))");
    expect(sqlSrc).toContain("'PIN_CHANGED'");

    const htmlSrc = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    expect(htmlSrc).toContain('id="btnToggleGatePinChange"');
    expect(htmlSrc).toContain('data-modal="pinchange"');
  });
});
