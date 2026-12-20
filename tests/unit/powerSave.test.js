import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPowerSaveManager, PowerSaveManager } from '../../src/core/powerSave.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain, computeViewportLayout } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';

function createMockDocument(initialVisibility = 'visible') {
  const listeners = new Map();
  return {
    visibilityState: initialVisibility,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of listeners.get(type) || []) fn();
    }
  };
}

function createMockSentinel() {
  const releaseListeners = new Set();
  const sentinel = {
    released: false,
    release: vi.fn(async () => {
      if (sentinel.released) return;
      sentinel.released = true;
      for (const fn of releaseListeners) fn();
    }),
    addEventListener: vi.fn((ev, fn) => {
      if (ev === 'release') releaseListeners.add(fn);
    }),
    simulateOsRelease() {
      sentinel.released = true;
      for (const fn of releaseListeners) fn();
    }
  };
  return sentinel;
}

describe('[PH-2.5] powerSave.js — Wake Lock 제어, 거부 처리, 세션 통계 및 렌더 스킵', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
  });

  afterEach(async () => {
    await PowerSaveManager.exitPowerSave();
    await PowerSaveManager.setAutoHuntActive(false);
    vi.restoreAllMocks();
  });

  it('1) Wake Lock 획득/해제 및 visibilitychange 복귀 시 자동 재획득을 수행해야 한다', async () => {
    const doc = createMockDocument('visible');
    const sentinels = [];
    const requestMock = vi.fn(async () => {
      const s = createMockSentinel();
      sentinels.push(s);
      return s;
    });
    let clock = 10000;
    const mgr = createPowerSaveManager({
      navigator: { wakeLock: { request: requestMock } },
      document: doc,
      now: () => clock
    });

    expect(mgr.getWakeLockStatus()).toBe('idle');

    // 자동사냥 ON -> Wake Lock 획득
    await mgr.setAutoHuntActive(true);
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith('screen');
    expect(mgr.getWakeLockStatus()).toBe('active');

    // 절전모드 ON -> 이미 유지 중이므로 중복 요청 없이 active 유지
    await mgr.enterPowerSave(clock);
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(mgr.isPowerSaveActive()).toBe(true);

    // 자동사냥 OFF여도 절전모드가 ON이면 release 하지 않고 유지
    await mgr.setAutoHuntActive(false);
    expect(sentinels[0].release).not.toHaveBeenCalled();
    expect(mgr.getWakeLockStatus()).toBe('active');

    // 백그라운드 전환 시 OS가 sentinel을 해제 -> 화면 복귀(visible) 시 자동 재요청
    doc.visibilityState = 'hidden';
    sentinels[0].simulateOsRelease();
    doc.dispatch('visibilitychange');
    expect(mgr.getWakeLockStatus()).toBe('idle');

    doc.visibilityState = 'visible';
    doc.dispatch('visibilitychange');
    await Promise.resolve();
    await Promise.resolve();
    expect(requestMock).toHaveBeenCalledTimes(2);
    expect(mgr.getWakeLockStatus()).toBe('active');

    // 절전모드 OFF -> 두 기능 모두 비활성이므로 release() 호출 및 통계 초기화
    mgr.recordExpGain(420);
    mgr.recordGoldGain(1500);
    mgr.recordItemGain('붉은 회복약', 2);
    clock += 65000;
    const activeSnap = mgr.getSnapshot();
    expect(activeSnap).toMatchObject({
      powerSaveActive: true,
      elapsedMs: 65000,
      expGained: 420,
      goldGained: 1500,
      itemsGained: 2
    });

    await mgr.exitPowerSave();
    expect(sentinels[1].release).toHaveBeenCalledTimes(1);
    expect(mgr.getWakeLockStatus()).toBe('idle');
    expect(mgr.getSnapshot()).toMatchObject({
      powerSaveActive: false,
      elapsedMs: 0,
      expGained: 0,
      goldGained: 0,
      itemsGained: 0
    });

    await mgr.destroy();
  });

  it('2) Wake Lock 거부(reject) 또는 미지원 브라우저에서도 예외 없이 상태를 denied/unsupported로 전환해야 한다', async () => {
    const doc = createMockDocument('visible');
    const err = new Error('Battery saver enabled');
    err.name = 'NotAllowedError';
    const denyMgr = createPowerSaveManager({
      navigator: { wakeLock: { request: vi.fn(async () => { throw err; }) } },
      document: doc
    });

    await expect(denyMgr.enterPowerSave(1000)).resolves.toBe('denied');
    expect(denyMgr.getWakeLockStatus()).toBe('denied');
    expect(denyMgr.getSnapshot().wakeLockReason).toBe('NotAllowedError');
    await denyMgr.destroy();

    const unsupMgr = createPowerSaveManager({ navigator: {}, document: doc });
    expect(unsupMgr.getWakeLockStatus()).toBe('unsupported');
    await expect(unsupMgr.setAutoHuntActive(true)).resolves.toBe('unsupported');
    expect(unsupMgr.getWakeLockStatus()).toBe('unsupported');
    await unsupMgr.destroy();
  });

  it('3) 절전모드 ON 상태에서 시뮬레이션 틱은 진행되고 렌더러 드로잉만 스킵되며, 해제 시 즉시 복귀해야 한다', async () => {
    const fillRectSpy = vi.fn();
    const fakeCtx = new Proxy(
      { fillRect: fillRectSpy, canvas: { width: 800, height: 600 } },
      { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop: () => {} })) }
    );
    const state = {
      canvas: { width: 800, height: 600 },
      ctx: fakeCtx,
      minimapCanvas: { width: 156, height: 114 },
      minimapCtx: fakeCtx,
      net: {
        RealtimeClient: { sendMove: vi.fn(), getMetrics: () => ({}) },
        PresenceManager: { getOnlineCount: () => 1, updateState: () => {} },
        ready: Promise.resolve()
      },
      callbacks: { onLog: () => {}, onHudUpdate: vi.fn(), onOpenModal: () => {}, onInventoryChanged: () => {} }
    };
    const actions = { log: () => {} };
    const ctx = { state, actions };

    const renderer = createRendererDomain(ctx);
    const renderWorldSpy = vi.fn(() => renderer.renderWorld());
    const renderMinimapSpy = vi.fn(() => renderer.renderMinimap());
    Object.assign(actions, renderer, {
      renderWorld: renderWorldSpy,
      renderMinimap: renderMinimapSpy
    });
    const entities = Object.assign(actions, createEntitiesDomain(ctx));
    const combat = Object.assign(actions, createCombatDomain(ctx));
    const loop = Object.assign(actions, createLoopDomain(ctx));

    const hero = GameData.createNewCharacter('절전기사', 'knight');
    state.player = hero;
    combat.recalcStats();
    entities.enterMap('ash_forest', 20, 20, true);
    state.keysHeld = { d: true };

    // 절전모드 ON -> 시뮬레이션 틱(worldTime, 이동, HUD 콜백)은 진행하되 렌더 호출은 0회
    await PowerSaveManager.enterPowerSave(1000);
    state.callbacks.onHudUpdate.mockClear();
    const beforeX = hero.x;
    const beforeTime = state.worldTime;

    for (let i = 0; i < 10; i += 1) {
      loop.stepTick(0.05, 1000 + i * 50, 1000 + i * 50);
    }

    expect(state.worldTime).toBeCloseTo(beforeTime + 0.5, 5);
    expect(hero.x).not.toBe(beforeX);
    expect(state.callbacks.onHudUpdate).toHaveBeenCalledTimes(10);
    expect(renderWorldSpy).not.toHaveBeenCalled();
    expect(renderMinimapSpy).not.toHaveBeenCalled();
    expect(fillRectSpy).not.toHaveBeenCalled();

    // 절전모드 직접 호출 방어 확인 (renderer.js 가드)
    renderer.renderWorld();
    renderer.renderMinimap();
    expect(fillRectSpy).not.toHaveBeenCalled();

    // 절전모드 OFF -> 다음 틱에서 즉시 렌더러 드로잉 복귀 (SpriteBank용 최소 캔버스 목업)
    const prevDoc = globalThis.document;
    globalThis.document = {
      hidden: false,
      createElement: () => ({ width: 32, height: 32, getContext: () => fakeCtx })
    };
    try {
      await PowerSaveManager.exitPowerSave();
      loop.stepTick(0.05, 2000, 2000);
      expect(renderWorldSpy).toHaveBeenCalledTimes(1);
      expect(renderMinimapSpy).toHaveBeenCalledTimes(1);
      expect(fillRectSpy).toHaveBeenCalled();
    } finally {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    }
  });
});

describe('[BUG-2] 반응형 뷰포트 시야 확장·가시 중심 보정 및 포인터 좌표 역변환 정합성', () => {
  it('1) computeViewportLayout은 소형 모바일(360x740, 390x844)과 가로(844x390)에서 시야를 확장하고 가시 중심을 상향 보정해야 한다', () => {
    const m360 = computeViewportLayout({ cssWidth: 360, cssHeight: 740, topInset: 58, bottomInset: 98 });
    expect(m360.zoom).toBeCloseTo(0.78, 3);
    expect(m360.canvasWidth).toBeGreaterThan(360);
    expect(m360.canvasHeight).toBeGreaterThan(740);
    expect(m360.centerOffsetY).toBeLessThan(0);

    const m390 = computeViewportLayout({ cssWidth: 390, cssHeight: 844, topInset: 58, bottomInset: 98 });
    expect(m390.zoom).toBeCloseTo(0.82, 3);
    expect(m390.canvasWidth).toBe(Math.round(390 / 0.82));
    expect(m390.centerOffsetY).toBeLessThan(0);

    const land = computeViewportLayout({ cssWidth: 844, cssHeight: 390, topInset: 38, bottomInset: 52 });
    expect(land.zoom).toBeCloseTo(0.78, 3);
    expect(land.canvasHeight).toBe(Math.round(390 / 0.78));

    const desk = computeViewportLayout({ cssWidth: 1280, cssHeight: 800, topInset: 64, bottomInset: 64 });
    expect(desk.zoom).toBe(1);
    expect(desk.canvasWidth).toBe(1280);
    expect(desk.canvasHeight).toBe(800);
    expect(desk.centerOffsetY).toBe(0);
  });

  it('2) 가시 중심 오프셋(centerOffsetY) 및 모바일 스케일 적용 시에도 worldToScreen <-> screenToWorld 및 바닥 클릭 이동 좌표가 정확히 일치해야 한다', async () => {
    const pointerHandlers = {};
    const layout = computeViewportLayout({ cssWidth: 390, cssHeight: 844, topInset: 56, bottomInset: 104 });
    const fakeCanvas = {
      width: layout.canvasWidth,
      height: layout.canvasHeight,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
      addEventListener: (ev, fn) => {
        pointerHandlers[ev] = fn;
      },
      removeEventListener: () => {}
    };

    const state = {
      canvas: fakeCanvas,
      camera: {
        isoX: 120,
        isoY: 340,
        shakeTime: 0,
        shakeDuration: 0,
        shakeIntensity: 0,
        offsetX: 3.5,
        offsetY: -2.5,
        centerOffsetY: layout.centerOffsetY,
        zoom: layout.zoom,
        flashColor: null,
        flashAlpha: 0
      },
      monsters: [],
      groundDrops: [],
      groundEffects: [],
      actorState: {
        moveTarget: null,
        targetMonster: null,
        interactTarget: null
      }
    };
    const actions = {};
    const ctx = { state, actions };
    const renderer = Object.assign(actions, createRendererDomain(ctx));
    const input = Object.assign(actions, createInputDomain(ctx));

    const hero = GameData.createNewCharacter('뷰포트검증', 'knight');
    hero.mapId = 'ash_forest';
    hero.x = 18.4;
    hero.y = 21.2;
    state.player = hero;

    // 1) 임의 월드 좌표 왕복 역변환 오차 1e-6 미만 검증
    const targetWorld = { wx: 21.75, wy: 19.35 };
    const scr = renderer.worldToScreen(targetWorld.wx, targetWorld.wy);
    const roundTrip = renderer.screenToWorld(scr.sx, scr.sy);
    expect(roundTrip.wx).toBeCloseTo(targetWorld.wx, 6);
    expect(roundTrip.wy).toBeCloseTo(targetWorld.wy, 6);

    // 2) CSS 픽셀 포인터 클릭 -> 캔버스 버퍼 스케일 보정 -> 정확한 월드 moveTarget 설정 검증
    input.bindInputEvents(fakeCanvas);
    const cssClickX = scr.sx * (390 / fakeCanvas.width);
    const cssClickY = scr.sy * (844 / fakeCanvas.height);
    pointerHandlers.pointerdown({ clientX: cssClickX, clientY: cssClickY });

    expect(state.actorState.moveTarget).not.toBeNull();
    expect(state.actorState.moveTarget.x).toBeCloseTo(targetWorld.wx, 5);
    expect(state.actorState.moveTarget.y).toBeCloseTo(targetWorld.wy, 5);

    // 3) 절전모드 ON 중에는 캔버스 포인터 입력이 차단되어야 함 (오터치 방지 호환성)
    state.actorState.moveTarget = null;
    await PowerSaveManager.enterPowerSave(5000);
    pointerHandlers.pointerdown({ clientX: cssClickX, clientY: cssClickY });
    expect(state.actorState.moveTarget).toBeNull();
    await PowerSaveManager.exitPowerSave();
    input.unbindInputEvents();
  });
});
