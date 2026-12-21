import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  LAYOUT_MODES,
  LAYOUT_THRESHOLDS,
  MODAL_SPLIT_CLASSES,
  applyLayoutModeToRoot,
  classifyLayoutMode,
  createSplitModalContainer,
  resolveAdaptiveLayoutState,
  resolveModalSplitContract
} from '../../src/ui/layoutMode.js';
import {
  bindUnifiedViewportResize,
  computeAdaptiveViewport
} from '../../src/game/viewportCamera.js';
import { createPowerSaveManager } from '../../src/core/powerSave.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createAttrNode() {
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  return {
    children,
    setAttribute(k, v) {
      attrs.set(String(k), String(v));
    },
    getAttribute(k) {
      return attrs.has(String(k)) ? attrs.get(String(k)) : null;
    },
    className: '',
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) : (f ? classes.add(c) : classes.delete(c), Boolean(f)))
    },
    appendChild(child) {
      children.push(child);
      return child;
    }
  };
}

describe('[P-Layout-2] 3모드 적응형 HUD · 저높이 가로 2단 공통 모달 · 회전 중 오토/절전 보존', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) 해상도별 3모드(portrait / square / landscape) 판정 및 루트 data-layout-mode 즉시 동기화가 결정론적이어야 한다', () => {
    // 스마트폰 세로 (portrait)
    expect(classifyLayoutMode({ width: 360, height: 740 })).toBe(LAYOUT_MODES.PORTRAIT);
    expect(classifyLayoutMode({ width: 390, height: 844 })).toBe(LAYOUT_MODES.PORTRAIT);
    expect(classifyLayoutMode({ width: 430, height: 932 })).toBe(LAYOUT_MODES.PORTRAIT);

    // 폴더블 펼침 · 태블릿 준정방형 (square)
    expect(classifyLayoutMode({ width: 768, height: 820 })).toBe(LAYOUT_MODES.SQUARE);
    expect(classifyLayoutMode({ width: 800, height: 800 })).toBe(LAYOUT_MODES.SQUARE);
    expect(classifyLayoutMode({ width: 840, height: 760 })).toBe(LAYOUT_MODES.SQUARE);

    // 스마트폰 가로 · PC 와이드 (landscape)
    expect(classifyLayoutMode({ width: 844, height: 390 })).toBe(LAYOUT_MODES.LANDSCAPE);
    expect(classifyLayoutMode({ width: 915, height: 412 })).toBe(LAYOUT_MODES.LANDSCAPE);
    expect(classifyLayoutMode({ width: 1280, height: 720 })).toBe(LAYOUT_MODES.LANDSCAPE);

    // viewportCamera.js 방향 판정과 100% 일치 확인
    for (const [w, h] of [
      [390, 844],
      [768, 820],
      [844, 390],
      [1280, 720]
    ]) {
      const uiState = resolveAdaptiveLayoutState({ width: w, height: h });
      const camState = computeAdaptiveViewport({ cssWidth: w, cssHeight: h });
      expect(camState.orientation).toBe(uiState.mode);
    }

    // 루트 DOM 속성(data-layout-mode, data-low-height, data-modal-layout) 리로드 없는 실시간 전환 검증
    const rootEl = createAttrNode();
    const hudEl = createAttrNode();
    const modalBoxEl = createAttrNode();
    const events = [];
    const mockWin = {
      dispatchEvent: (ev) => events.push(ev)
    };

    const stPortrait = resolveAdaptiveLayoutState({ width: 390, height: 844 });
    const res1 = applyLayoutModeToRoot(rootEl, stPortrait, { hudEl, modalBoxEl, win: mockWin });
    expect(res1.changed).toBe(true);
    expect(rootEl.getAttribute('data-layout-mode')).toBe('portrait');
    expect(rootEl.getAttribute('data-low-height')).toBe('false');
    expect(rootEl.getAttribute('data-modal-layout')).toBe('stacked');
    expect(stPortrait.dockStrategy).toBe('bottom-thumb-dock');

    // 동일 상태 재적용 시 불필요한 이벤트 중복 발행 없음
    const resDup = applyLayoutModeToRoot(rootEl, stPortrait, { hudEl, modalBoxEl, win: mockWin });
    expect(resDup.changed).toBe(false);

    // 정방형(768×820) 전환
    const stSquare = resolveAdaptiveLayoutState({ width: 768, height: 820 });
    const res2 = applyLayoutModeToRoot(rootEl, stSquare, { hudEl, modalBoxEl, win: mockWin });
    expect(res2.changed).toBe(true);
    expect(rootEl.getAttribute('data-layout-mode')).toBe('square');
    expect(rootEl.getAttribute('data-modal-layout')).toBe('stacked');
    expect(stSquare.dockStrategy).toBe('balanced-bounded');

    // 가로 저높이(844×390) 전환
    const stLandLow = resolveAdaptiveLayoutState({ width: 844, height: 390 });
    const res3 = applyLayoutModeToRoot(rootEl, stLandLow, { hudEl, modalBoxEl, win: mockWin });
    expect(res3.changed).toBe(true);
    expect(rootEl.getAttribute('data-layout-mode')).toBe('landscape');
    expect(rootEl.getAttribute('data-low-height')).toBe('true');
    expect(rootEl.getAttribute('data-modal-layout')).toBe('split');
    expect(stLandLow.dockStrategy).toBe('corner-split');
    expect(hudEl.getAttribute('data-layout-mode')).toBe('landscape');
    expect(modalBoxEl.getAttribute('data-modal-layout')).toBe('split');
    expect(events.length).toBe(3);
  });

  it('2) 저높이 가로(360~480px) 공통 모달 2단 분할 분기·독립 스크롤·안전영역·44px 터치·터치 투과 CSS 계약을 충족해야 한다', () => {
    // 360~480px 저높이 가로 뷰포트는 모두 2단 분할(isSplit=true) + 86dvh 상한 + 독립 스크롤
    for (const [w, h] of [
      [667, 360],
      [844, 390],
      [915, 412],
      [854, 480]
    ]) {
      const contract = resolveModalSplitContract({ width: w, height: h, supportsSplit: true });
      expect(contract.mode).toBe(LAYOUT_MODES.LANDSCAPE);
      expect(contract.lowHeight).toBe(true);
      expect(contract.isSplit).toBe(true);
      expect(contract.independentScroll).toBe(true);
      expect(contract.maxModalHeightCss).toBe('86dvh');
      expect(contract.containerClass).toContain(MODAL_SPLIT_CLASSES.container);
      expect(contract.containerClass).toContain(MODAL_SPLIT_CLASSES.splitState);
    }

    // 세로(390×844)와 정방형(768×820)은 단일 스택(isSplit=false)
    const portraitContract = resolveModalSplitContract({ width: 390, height: 844 });
    expect(portraitContract.isSplit).toBe(false);
    expect(portraitContract.containerClass).toContain(MODAL_SPLIT_CLASSES.stackedState);

    const squareContract = resolveModalSplitContract({ width: 768, height: 820 });
    expect(squareContract.isSplit).toBe(false);
    expect(squareContract.containerClass).toContain(MODAL_SPLIT_CLASSES.stackedState);

    // 2단 분할 DOM 스캐폴드 생성 확인 (좌측 목록 / 우측 상세)
    const fakeDoc = { createElement: () => createAttrNode() };
    const scaffold = createSplitModalContainer(fakeDoc, { isSplit: true });
    expect(scaffold.wrap.getAttribute('data-modal-split')).toBe('true');
    expect(scaffold.wrap.className).toContain(MODAL_SPLIT_CLASSES.splitState);
    expect(scaffold.left.className).toBe(MODAL_SPLIT_CLASSES.leftPane);
    expect(scaffold.right.className).toBe(MODAL_SPLIT_CLASSES.rightPane);
    expect(scaffold.wrap.children).toEqual([scaffold.left, scaffold.right]);

    // CSS 정적 계약 검증: 3모드 선택자, safe-area-inset 4방위, 44px 터치, pointer-events: none, 86dvh, 2단 모달 & OLED 가로 절전
    const cssText = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/style.css'), 'utf8');
    expect(cssText).toContain('env(safe-area-inset-top');
    expect(cssText).toContain('env(safe-area-inset-right');
    expect(cssText).toContain('env(safe-area-inset-bottom');
    expect(cssText).toContain('env(safe-area-inset-left');
    expect(cssText).toContain('--touch-min: 44px');
    expect(LAYOUT_THRESHOLDS.minTouchTargetPx).toBe(44);
    expect(cssText).toContain('html[data-layout-mode="portrait"]');
    expect(cssText).toContain('html[data-layout-mode="square"]');
    expect(cssText).toContain('html[data-layout-mode="landscape"]');
    expect(cssText).toContain('html[data-modal-layout="split"]');
    expect(cssText).toContain('86dvh');
    expect(cssText).toContain('.modal-split-left');
    expect(cssText).toContain('.modal-split-right');
    expect(cssText).toContain('pointer-events: none');
    expect(cssText).toContain('pointer-events: auto');
    expect(cssText).toContain('html[data-layout-mode="landscape"][data-low-height="true"] .power-save-card');
  });

  it('3) 세로↔가로↔정방형 연속 회전 시 진행 중인 오토 사냥·타겟 전투 상태 및 OLED 절전·Wake Lock이 해제되지 않고 보존되어야 한다', async () => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();

    const releaseSpy = vi.fn(async () => {});
    const requestWakeLock = vi.fn(async () => ({
      released: false,
      release: releaseSpy,
      addEventListener: () => {}
    }));
    const mockDoc = {
      visibilityState: 'visible',
      hidden: false,
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    const psMgr = createPowerSaveManager({
      navigator: { wakeLock: { request: requestWakeLock } },
      document: mockDoc,
      now: () => 10_000
    });

    let liveRect = { left: 0, top: 0, width: 390, height: 844 };
    const winListeners = {};
    const vvListeners = {};
    const mockWin = {
      innerWidth: 390,
      innerHeight: 844,
      devicePixelRatio: 3,
      visualViewport: {
        width: 390,
        height: 844,
        offsetLeft: 0,
        offsetTop: 0,
        addEventListener: (ev, fn) => {
          vvListeners[ev] = fn;
        },
        removeEventListener: (ev) => {
          delete vvListeners[ev];
        }
      },
      addEventListener: (ev, fn) => {
        winListeners[ev] = fn;
      },
      removeEventListener: (ev) => {
        delete winListeners[ev];
      },
      requestAnimationFrame: (fn) => fn()
    };

    const fakeCtx = new Proxy(
      { fillRect: vi.fn(), canvas: { width: 609, height: 1318 } },
      { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop: () => {} })) }
    );
    const fakeCanvas = {
      width: 609,
      height: 1318,
      getBoundingClientRect: () => ({ ...liveRect }),
      getContext: () => fakeCtx,
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    fakeCtx.canvas = fakeCanvas;

    const state = {
      canvas: fakeCanvas,
      ctx: fakeCtx,
      net: {
        RealtimeClient: { sendMove: () => false, sendFx: () => false, sendState: () => false, getMetrics: () => ({}) },
        PresenceManager: { getOnlineCount: () => 1, updateState: () => {}, attach: () => {}, detach: () => {}, onChange: () => () => {} },
        ready: Promise.resolve()
      },
      callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
    };
    const actions = { log: () => {} };
    const ctx = { state, actions };

    const renderer = Object.assign(actions, createRendererDomain(ctx));
    const entities = Object.assign(actions, createEntitiesDomain(ctx));
    const combat = Object.assign(actions, createCombatDomain(ctx));
    Object.assign(actions, createInputDomain(ctx));
    const loop = Object.assign(actions, createLoopDomain(ctx));

    const hero = GameData.createNewCharacter('회전오토기사', 'knight');
    state.player = hero;
    combat.recalcStats();
    hero.hp = state.derivedStats.maxHp;
    hero.mp = state.derivedStats.maxMp;
    entities.enterMap('ash_forest', 20, 20, true);

    // 오토 사냥 ON + 타겟 고정 + OLED 절전모드 ON (Wake Lock 획득)
    entities.toggleAutoHunt();
    const targetMob = state.monsters[0];
    targetMob.x = hero.x + 1.1;
    targetMob.y = hero.y;
    state.actorState.targetMonster = targetMob;

    await psMgr.setAutoHuntActive(true);
    await psMgr.enterPowerSave(10_000);
    expect(state.actorState.autoHunt).toBe(true);
    expect(psMgr.isPowerSaveActive()).toBe(true);
    expect(psMgr.getWakeLockStatus()).toBe('active');

    const rootEl = createAttrNode();
    const resizePipe = bindUnifiedViewportResize({
      win: mockWin,
      canvasEl: fakeCanvas,
      onResize: (m) => {
        renderer.applyViewportLayout(m);
        const uiLayout = resolveAdaptiveLayoutState({ width: m.cssWidth, height: m.cssHeight });
        applyLayoutModeToRoot(rootEl, uiLayout);
      }
    });
    resizePipe.syncNow('init');
    expect(rootEl.getAttribute('data-layout-mode')).toBe('portrait');

    // 세로(390×844) -> 가로 저높이(844×390) 회전 발생
    liveRect = { left: 0, top: 0, width: 844, height: 390 };
    mockWin.innerWidth = 844;
    mockWin.innerHeight = 390;
    mockWin.visualViewport.width = 844;
    mockWin.visualViewport.height = 390;
    winListeners.orientationchange?.();

    expect(rootEl.getAttribute('data-layout-mode')).toBe('landscape');
    expect(rootEl.getAttribute('data-low-height')).toBe('true');
    expect(rootEl.getAttribute('data-modal-layout')).toBe('split');
    expect(state.actorState.autoHunt).toBe(true);
    expect(state.actorState.targetMonster).toBe(targetMob);
    expect(psMgr.isPowerSaveActive()).toBe(true);
    expect(psMgr.getWakeLockStatus()).toBe('active');
    expect(releaseSpy).not.toHaveBeenCalled();

    // 가로 -> 정방형(768×820) 전환 후 시뮬레이션 틱 진행 검증
    liveRect = { left: 0, top: 0, width: 768, height: 820 };
    mockWin.innerWidth = 768;
    mockWin.innerHeight = 820;
    mockWin.visualViewport.width = 768;
    mockWin.visualViewport.height = 820;
    vvListeners.resize?.();

    expect(rootEl.getAttribute('data-layout-mode')).toBe('square');
    expect(rootEl.getAttribute('data-low-height')).toBe('false');
    expect(state.actorState.autoHunt).toBe(true);
    expect(psMgr.isPowerSaveActive()).toBe(true);

    // 절전 중에도 오토 전투 틱 정상 진행
    const beforeWorldTime = state.worldTime;
    loop.stepTick(0.05, 10_050, 10_050);
    loop.stepTick(0.05, 10_100, 10_100);
    expect(state.worldTime).toBeCloseTo(beforeWorldTime + 0.1, 5);
    expect(state.actorState.autoHunt).toBe(true);

    resizePipe.destroy();
    await psMgr.destroy();
  });
});
