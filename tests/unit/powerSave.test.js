import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createPowerSaveManager, PowerSaveManager } from '../../src/core/powerSave.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain, computeViewportLayout } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { GameEngine } from '../../src/core/gameEngine.js';
import {
  createTalentPanelController,
  syncTalentHudBadge,
  TALENT_CLASS_NAMES
} from '../../src/ui/talentPanel.js';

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
  it('1) computeViewportLayout은 소형 모바일(360x740, 390x844)과 가로(844x390)에서 짧은 축 기준으로 시야를 확장하고 12타일 컬링 경계를 보호해야 한다', () => {
    const m360 = computeViewportLayout({ cssWidth: 360, cssHeight: 740, topInset: 58, bottomInset: 98 });
    expect(m360.zoom).toBeCloseTo(0.64, 2);
    expect(m360.canvasWidth).toBeGreaterThan(360);
    expect(m360.canvasHeight).toBeGreaterThan(740);
    expect(m360.centerOffsetY).toBeLessThan(0);
    expect(m360.maxCornerTileRadius).toBeLessThan(m360.effectiveRenderCullRadiusTiles);

    const m390 = computeViewportLayout({ cssWidth: 390, cssHeight: 844, topInset: 58, bottomInset: 98 });
    expect(m390.zoom).toBeLessThan(0.82);
    expect(m390.canvasWidth).toBe(Math.round(390 / m390.zoom));
    expect(m390.centerOffsetY).toBeLessThan(0);
    expect(m390.maxCornerTileRadius).toBeLessThan(m390.effectiveRenderCullRadiusTiles);

    const land = computeViewportLayout({ cssWidth: 844, cssHeight: 390, topInset: 38, bottomInset: 52 });
    expect(land.shortSide).toBe(390);
    expect(land.zoom).toBeCloseTo(0.64, 2);
    expect(land.canvasHeight).toBe(Math.round(390 / land.zoom));
    expect(land.maxCornerTileRadius).toBeLessThan(land.effectiveRenderCullRadiusTiles);

    const desk = computeViewportLayout({ cssWidth: 1280, cssHeight: 800, topInset: 64, bottomInset: 64 });
    expect(desk.zoom).toBeGreaterThan(0.75);
    expect(desk.zoom).toBeLessThan(1.0);
    expect(desk.canvasWidth).toBe(Math.round(1280 / desk.zoom));
    expect(desk.canvasHeight).toBe(Math.round(800 / desk.zoom));
    expect(desk.centerOffsetY).toBe(0);
    expect(desk.maxCornerTileRadius).toBeLessThan(desk.effectiveRenderCullRadiusTiles);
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

function kebabToCamel(str) {
  return str.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function createMiniDomDocument() {
  const doc = {
    activeElement: null,
    hidden: false,
    body: null,
    createElement(tagName) {
      const listeners = new Map();
      const attrs = new Map();
      const classSet = new Set();
      let rawText = '';
      const datasetStore = {};

      const dataset = new Proxy(datasetStore, {
        set(target, prop, value) {
          const strVal = String(value);
          target[prop] = strVal;
          const kebab = String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          attrs.set(`data-${kebab}`, strVal);
          return true;
        },
        get(target, prop) {
          return target[prop];
        }
      });

      const el = {
        tagName: String(tagName || 'div').toUpperCase(),
        ownerDocument: doc,
        parentElement: null,
        children: [],
        style: {},
        dataset,
        disabled: false,
        title: '',
        get id() {
          return attrs.get('id') || '';
        },
        set id(val) {
          if (val === undefined || val === null || val === '') attrs.delete('id');
          else attrs.set('id', String(val));
        },
        get className() {
          return Array.from(classSet).join(' ');
        },
        set className(val) {
          classSet.clear();
          String(val || '')
            .split(/\s+/)
            .filter(Boolean)
            .forEach((c) => classSet.add(c));
        },
        classList: {
          add(...tokens) {
            tokens.filter(Boolean).forEach((t) => classSet.add(t));
          },
          remove(...tokens) {
            tokens.forEach((t) => classSet.delete(t));
          },
          contains(token) {
            return classSet.has(token);
          },
          toggle(token, force) {
            const next = force === undefined ? !classSet.has(token) : Boolean(force);
            if (next) classSet.add(token);
            else classSet.delete(token);
            return next;
          }
        },
        get textContent() {
          if (el.children.length === 0) return rawText;
          return rawText + el.children.map((c) => c.textContent).join('');
        },
        set textContent(val) {
          el.children.forEach((c) => {
            c.parentElement = null;
          });
          el.children = [];
          rawText = val === undefined || val === null ? '' : String(val);
        },
        setAttribute(name, val) {
          const strVal = String(val);
          attrs.set(name, strVal);
          if (name.startsWith('data-')) {
            datasetStore[kebabToCamel(name.slice(5))] = strVal;
          }
        },
        getAttribute(name) {
          return attrs.has(name) ? attrs.get(name) : null;
        },
        appendChild(child) {
          if (child.parentElement) {
            const idx = child.parentElement.children.indexOf(child);
            if (idx >= 0) child.parentElement.children.splice(idx, 1);
          }
          child.parentElement = el;
          child.ownerDocument = doc;
          el.children.push(child);
          return child;
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
          listeners.get(type)?.delete(fn);
        },
        dispatchEvent(ev) {
          const eventObj = {
            target: el,
            stopPropagation: () => {},
            preventDefault: () => {},
            ...ev
          };
          for (const fn of listeners.get(eventObj.type) || []) {
            fn(eventObj);
          }
        },
        click() {
          if (el.tagName === 'BUTTON' && el.disabled) return;
          el.dispatchEvent({ type: 'click' });
        },
        querySelector(selector) {
          return queryAllFrom(el, selector)[0] || null;
        },
        querySelectorAll(selector) {
          return queryAllFrom(el, selector);
        }
      };
      return el;
    },
    getElementById(id) {
      if (!doc.body) return null;
      return queryAllFrom(doc.body, `#${id}`)[0] || null;
    },
    querySelector(selector) {
      if (!doc.body) return null;
      return queryAllFrom(doc.body, selector)[0] || null;
    },
    querySelectorAll(selector) {
      if (!doc.body) return [];
      return queryAllFrom(doc.body, selector);
    },
    addEventListener() {},
    removeEventListener() {}
  };

  function matchesCompound(node, selector) {
    let rest = selector.trim();
    if (!rest) return false;

    const tagMatch = rest.match(/^[a-zA-Z0-9]+/);
    if (tagMatch) {
      if (node.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }

    const tokenRegex = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
    let matchedLen = 0;
    let m;
    while ((m = tokenRegex.exec(rest)) !== null) {
      matchedLen += m[0].length;
      if (m[1]) {
        if (node.id !== m[1]) return false;
      } else if (m[2]) {
        if (!node.classList.contains(m[2])) return false;
      } else if (m[3]) {
        const attrVal = node.getAttribute(m[3]);
        if (m[4] !== undefined) {
          if (attrVal !== m[4]) return false;
        } else if (attrVal === null) {
          return false;
        }
      }
    }
    return matchedLen === rest.length;
  }

  function queryAllFrom(root, selectorGroup) {
    const selectors = String(selectorGroup)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const results = [];
    function walk(node) {
      for (const child of node.children) {
        if (selectors.some((sel) => matchesCompound(child, sel))) {
          results.push(child);
        }
        walk(child);
      }
    }
    walk(root);
    return results;
  }

  doc.body = doc.createElement('body');
  return doc;
}

function createTalentUiHarness(classId = 'knight', level = 1, cur = 5000) {
  const doc = createMiniDomDocument();

  const btnHudTalent = doc.createElement('button');
  btnHudTalent.id = 'btnHudTalent';
  btnHudTalent.className = 'menu-icon-btn talent-menu-btn';
  btnHudTalent.dataset.modal = 'talent';

  const hudBadgeTalent = doc.createElement('span');
  hudBadgeTalent.id = 'hudBadgeTalent';
  hudBadgeTalent.className = 'talent-notif-badge hidden';
  hudBadgeTalent.textContent = '+0';
  btnHudTalent.appendChild(hudBadgeTalent);

  const modalBackdrop = doc.createElement('div');
  modalBackdrop.id = 'modalBackdrop';
  modalBackdrop.className = 'modal-backdrop hidden';

  const modalBox = doc.createElement('div');
  modalBox.id = 'classicModalBox';
  modalBox.className = 'classic-modal stone-panel';

  const modalTitleText = doc.createElement('h2');
  modalTitleText.id = 'modalTitleText';

  const btnCloseModal = doc.createElement('button');
  btnCloseModal.id = 'btnCloseModal';

  const modalBodyContent = doc.createElement('div');
  modalBodyContent.id = 'modalBodyContent';
  modalBodyContent.className = 'modal-body-content';

  modalBox.appendChild(modalTitleText);
  modalBox.appendChild(btnCloseModal);
  modalBox.appendChild(modalBodyContent);
  modalBackdrop.appendChild(modalBox);

  const chatInput = doc.createElement('input');
  chatInput.id = 'chatInput';

  doc.body.appendChild(btnHudTalent);
  doc.body.appendChild(modalBackdrop);
  doc.body.appendChild(chatInput);

  const logs = [];
  const state = {
    net: {
      RealtimeClient: {
        on: () => () => {},
        connectRoom: async () => ({ ok: false }),
        disconnectRoom: async () => {},
        sendMove: () => false,
        sendFx: () => false,
        sendState: () => false,
        getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
      },
      PresenceManager: {
        attach: () => {},
        detach: () => {},
        updateState: () => {},
        onChange: () => () => {},
        getOnlineList: () => [],
        getOnlineCount: () => 1
      },
      ready: Promise.resolve()
    },
    callbacks: {
      onLog: (msg, cat) => logs.push({ msg, cat }),
      onHudUpdate: () => {},
      onOpenModal: () => {},
      onInventoryChanged: () => {}
    }
  };

  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: (msg, cat = 'info') => state.callbacks.onLog(msg, cat)
  };
  const ctx = { state, actions };
  const renderer = Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));

  const engineLike = {
    getState: loop.getState,
    getTalentState: combat.getTalentState,
    allocateTalent: combat.allocateTalent,
    resetTalents: combat.resetTalents
  };

  let activeModal = null;
  const panel = createTalentPanelController({
    engine: engineLike,
    doc,
    confirmTimeoutMs: 4000,
    onStateChanged: () => {
      syncHud();
    }
  });

  function syncHud() {
    const st = loop.getState();
    syncTalentHudBadge({
      badgeEl: hudBadgeTalent,
      buttonEl: btnHudTalent,
      talentState: st.talents,
      player: st.player
    });
  }

  function openModal(type) {
    if (activeModal === type && !modalBackdrop.classList.contains('hidden')) {
      closeModal();
      return;
    }
    activeModal = type;
    modalBackdrop.classList.remove('hidden');
    input.resetMovementInputs({ clearTargets: true });
    if (type === 'talent') {
      modalTitleText.textContent = '✦ 직업 특성 트리';
      panel.render(modalBodyContent);
    }
  }

  function closeModal() {
    activeModal = null;
    panel.close();
    modalBackdrop.classList.add('hidden');
    input.resetMovementInputs({ clearTargets: true });
  }

  btnHudTalent.addEventListener('click', () => openModal('talent'));
  btnCloseModal.addEventListener('click', closeModal);
  state.callbacks.onHudUpdate = syncHud;
  state.callbacks.onOpenModal = openModal;

  const hero = GameData.createNewCharacter(`특성검증_${classId}`, classId);
  hero.level = level;
  hero.cur = cur;
  hero.gold = cur;
  loop.startSession('1234', hero.nickname, '1111', hero);
  loop.stopLoop();
  combat.recalcStats();
  hero.hp = state.derivedStats.maxHp;
  hero.mp = state.derivedStats.maxMp;
  entities.enterMap('ash_forest', 20, 20, true);
  syncHud();

  return {
    doc,
    state,
    actions,
    renderer,
    entities,
    combat,
    input,
    loop,
    panel,
    logs,
    els: {
      btnHudTalent,
      hudBadgeTalent,
      modalBackdrop,
      modalTitleText,
      btnCloseModal,
      modalBodyContent,
      chatInput
    },
    openModal,
    closeModal,
    syncHud,
    getActiveModal: () => activeModal
  };
}

describe('[P5-4] 컴팩트 직업 특성 트리 UI — HUD 배지·6노드 렌더링·스탯/세이브 연동·2단계 초기화·절전/입력 격리', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
  });

  afterEach(async () => {
    await PowerSaveManager.exitPowerSave();
    await GameEngine.disconnectMultiplayer();
    vi.restoreAllMocks();
  });

  it('1) 레벨업으로 미사용 특성 포인트 발생 시 HUD 특성 배지(+N) 노출 및 전량 소진 시 배지 숨김이 동작해야 한다', () => {
    const h = createTalentUiHarness('knight', 1, 5000);
    const { btnHudTalent, hudBadgeTalent } = h.els;

    // Lv.1~3: 획득 포인트 0 -> 배지 숨김
    expect(hudBadgeTalent.classList.contains('hidden')).toBe(true);
    expect(btnHudTalent.classList.contains('has-points')).toBe(false);

    h.state.player.level = 3;
    h.combat.recalcStats();
    h.syncHud();
    expect(hudBadgeTalent.classList.contains('hidden')).toBe(true);

    // 실제 경험치 획득 레벨업(Lv.3 -> Lv.4): 첫 특성 1pt 발생 -> 배지 +1 점등
    const expToLv4 = GameData.getExpNeeded(3);
    h.combat.grantExp(expToLv4, '오크 전사');
    h.syncHud();
    expect(h.state.player.level).toBe(4);
    expect(hudBadgeTalent.classList.contains('hidden')).toBe(false);
    expect(hudBadgeTalent.textContent).toBe('+1');
    expect(btnHudTalent.classList.contains('has-points')).toBe(true);

    // Lv.8 도달 시 획득 3pt -> 배지 +3 갱신
    h.state.player.level = 8;
    h.combat.recalcStats();
    h.syncHud();
    expect(hudBadgeTalent.textContent).toBe('+3');

    // UI 패널을 열어 3pt 전량 소진 -> 배지 즉시 숨김 및 has-points 해제
    btnHudTalent.click();
    const heavyEdgeBtn = h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_heavy_edge"]');
    expect(heavyEdgeBtn).not.toBeNull();
    heavyEdgeBtn.click();
    expect(hudBadgeTalent.textContent).toBe('+2');

    h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_heavy_edge"]').click();
    expect(hudBadgeTalent.textContent).toBe('+1');

    h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_iron_bulwark"]').click();
    expect(hudBadgeTalent.classList.contains('hidden')).toBe(true);
    expect(btnHudTalent.classList.contains('has-points')).toBe(false);
  });

  it('2) 특성 패널 열기/닫기 및 4직업 전수 2계열×3티어(6노드) 렌더링·잠금 조건/비활성 상태가 정확해야 한다', () => {
    for (const classId of ['knight', 'elf', 'wizard', 'dark']) {
      const h = createTalentUiHarness(classId, 10, 8000); // Lv.10 -> 4pt 획득
      expect(h.els.modalBackdrop.classList.contains('hidden')).toBe(true);

      // HUD 특성 버튼 클릭으로 열기
      h.els.btnHudTalent.click();
      expect(h.els.modalBackdrop.classList.contains('hidden')).toBe(false);
      expect(h.getActiveModal()).toBe('talent');

      // 직업 한글명 및 포인트 현황 헤더 확인
      const clsEl = h.doc.getElementById('talentClassName');
      const ptsEl = h.doc.getElementById('talentPointsSummary');
      expect(clsEl.textContent).toBe(TALENT_CLASS_NAMES[classId]);
      expect(ptsEl.textContent).toBe('남은 포인트: 4 / 획득: 4 (상한 15pt)');

      // 2계열 컬럼 헤더 및 3티어 6개 노드 렌더링 확인
      const branchHeads = h.els.modalBodyContent.querySelectorAll('.talent-branch-col-head');
      expect(branchHeads).toHaveLength(2);
      expect(branchHeads[0].textContent).toContain('공세 계열');
      expect(branchHeads[1].textContent).toContain('생존·보스 대응 계열');

      const cards = h.els.modalBodyContent.querySelectorAll('.talent-node-card');
      expect(cards).toHaveLength(6);

      // 미투자(0pt) 상태에서 Tier 1(2개)는 투자 가능, Tier 2(2개) 및 Tier 3(2개)는 잠김/비활성
      const tier1Cards = cards.filter((c) => c.dataset.tier === '1');
      const tier2Cards = cards.filter((c) => c.dataset.tier === '2');
      const tier3Cards = cards.filter((c) => c.dataset.tier === '3');
      expect(tier1Cards).toHaveLength(2);
      expect(tier2Cards).toHaveLength(2);
      expect(tier3Cards).toHaveLength(2);

      for (const c of tier1Cards) {
        expect(c.classList.contains('is-allocatable')).toBe(true);
        const btn = c.querySelector('.talent-alloc-btn');
        expect(btn.disabled).toBe(false);
      }
      for (const c of tier2Cards) {
        expect(c.classList.contains('is-locked')).toBe(true);
        expect(c.querySelector('.talent-lock-reason').textContent).toContain('누적 4pt 필요');
        const btn = c.querySelector('.talent-alloc-btn');
        expect(btn.disabled).toBe(true);
      }
      for (const c of tier3Cards) {
        expect(c.classList.contains('is-locked')).toBe(true);
        expect(c.querySelector('.talent-lock-reason').textContent).toContain('선행 2랭크 필요');
        const btn = c.querySelector('.talent-alloc-btn');
        expect(btn.disabled).toBe(true);
      }

      // 잠금 노드 버튼 클릭 시도 시 아무 변화가 없어야 함
      tier2Cards[0].querySelector('.talent-alloc-btn').click();
      expect(h.doc.getElementById('talentPointsSummary').dataset.allocatedPoints).toBe('0');

      // 닫기(✕) 버튼 클릭 시 모달 닫힘 확인
      h.els.btnCloseModal.click();
      expect(h.els.modalBackdrop.classList.contains('hidden')).toBe(true);
      expect(h.getActiveModal()).toBeNull();
    }
  });

  it('3) 노드 (+) 클릭 시 GameEngine/combat allocateTalent 연동·랭크(MAX)·파생 스탯 실시간 갱신 및 client_prefs.talents 세이브가 트리거되어야 한다', () => {
    const savedSnapshots = [];
    StorageService.saveGame.mockImplementation(async (_code, _name, _pin, charSnap) => {
      savedSnapshots.push(StorageService.buildProgressPatch(charSnap));
      return { ok: true, remote: false };
    });

    // GameEngine 비열거형 위임 메서드 동작 함께 확인
    const geHero = GameData.createNewCharacter('엔진위임기사', 'knight');
    geHero.level = 10;
    GameEngine.startSession('1234', geHero.nickname, '1111', geHero);
    expect(GameEngine.getTalentState().availablePoints).toBe(4);
    expect(GameEngine.allocateTalent('knight_heavy_edge').ok).toBe(true);
    expect(GameEngine.getTalentState().allocatedPoints).toBe(1);

    // UI 패널 통합 검증 (Lv.32 철갑기사 -> 15pt 상한 획득)
    const h = createTalentUiHarness('knight', 32, 20000);
    const baseAtk = h.state.derivedStats.atk;
    const baseDef = h.state.derivedStats.def;
    const baseMaxHp = h.state.derivedStats.maxHp;
    savedSnapshots.length = 0;

    h.openModal('talent');

    // 중검 단련(maxRank 5: 랭크당 ATK +2, 명중 +0.6%p) 5회 투자 -> 마스터(5/5 MAX) 전환 확인
    for (let r = 1; r <= 5; r += 1) {
      const btn = h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_heavy_edge"]');
      expect(btn.disabled).toBe(false);
      btn.click();
      const rankPill = h.els.modalBodyContent.querySelector('[data-rank-for="knight_heavy_edge"]');
      expect(rankPill.textContent).toBe(r === 5 ? '5/5 MAX' : `${r}/5`);
    }

    const masteredCard = h.els.modalBodyContent.querySelector('[data-talent-id="knight_heavy_edge"]');
    expect(masteredCard.classList.contains('is-mastered')).toBe(true);
    const masteredBtn = masteredCard.querySelector('.talent-alloc-btn');
    expect(masteredBtn.disabled).toBe(true);
    expect(masteredBtn.textContent).toBe('MAX');

    // 강철 방벽(랭크당 DEF +2, HP +22) 3회 투자 -> 총 8pt 달성, 그러나 선행(파쇄 강타 2랭크) 미충족으로 Tier 3 여전히 선행 잠금
    for (let i = 0; i < 3; i += 1) {
      h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_iron_bulwark"]').click();
    }
    const tier3OffCard = h.els.modalBodyContent.querySelector('[data-talent-id="knight_oath_vanguard"]');
    expect(tier3OffCard.classList.contains('is-locked')).toBe(true);
    expect(tier3OffCard.querySelector('.talent-lock-reason').textContent).toContain('선행 2랭크 필요');

    // 파쇄 강타(Tier 2) 2랭크 투자 -> Tier 3(맹세의 선봉장) 즉시 해금 및 1랭크(ATK +4) 투자 성공
    h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_crushing_impact"]').click();
    h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_crushing_impact"]').click();

    const unlockedTier3Btn = h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_oath_vanguard"]');
    expect(unlockedTier3Btn.disabled).toBe(false);
    unlockedTier3Btn.click();

    // 실시간 파생 스탯, 요약 텍스트, HUD 배지, 시스템 로그 및 client_prefs.talents 직렬화 검증
    expect(h.state.derivedStats.atk).toBe(baseAtk + 5 * 2 + 4);
    expect(h.state.derivedStats.def).toBe(baseDef + 3 * 2);
    expect(h.state.derivedStats.maxHp).toBe(baseMaxHp + 3 * 22);
    expect(h.doc.getElementById('talentPointsSummary').textContent).toBe(
      '남은 포인트: 4 / 획득: 15 (상한 15pt)'
    );
    expect(h.doc.getElementById('talentDerivedSummary').textContent).toContain(
      `공격 ${h.state.derivedStats.atk}`
    );
    expect(h.els.hudBadgeTalent.textContent).toBe('+4');
    expect(h.logs.some((l) => l.msg.includes('[특성 습득]'))).toBe(true);

    expect(savedSnapshots.length).toBe(11);
    const latestPatch = savedSnapshots[savedSnapshots.length - 1];
    expect(latestPatch.client_prefs.talents).toEqual({
      knight_heavy_edge: 5,
      knight_iron_bulwark: 3,
      knight_crushing_impact: 2,
      knight_oath_vanguard: 1
    });
  });

  it('4) 인라인 2단계 초기화(Respec) 클릭 시 크로니아 차감·포인트 환급이 연동되고 미투자/재화 부족 시 비활성 차단되어야 한다', () => {
    vi.useFakeTimers();
    try {
      const savedPatches = [];
      StorageService.saveGame.mockImplementation(async (_c, _n, _p, snap) => {
        savedPatches.push(StorageService.buildProgressPatch(snap));
        return { ok: true, remote: false };
      });

      const h = createTalentUiHarness('wizard', 20, 10000); // Lv.20 -> 9pt 획득
      h.openModal('talent');

      // A. 미투자(0pt) 상태 -> 초기화 버튼 비활성
      let respecBtn = h.doc.getElementById('btnTalentRespec');
      expect(respecBtn.disabled).toBe(true);
      expect(respecBtn.textContent).toBe('초기화 (비용: 0 크로니아)');

      // 비전 응축 4pt 투자 -> 초기화 비용 = 300 + 4*250 + 20*40 = 2,100 크로니아
      for (let i = 0; i < 4; i += 1) {
        h.els.modalBodyContent.querySelector('[data-allocate-talent="wizard_ember_focus"]').click();
      }
      expect(h.els.hudBadgeTalent.textContent).toBe('+5');

      // B. 보유 크로니아가 부족할 때(2,090 < 2,100) -> 버튼 비활성 차단
      h.state.player.cur = 2090;
      h.state.player.gold = 2090;
      h.panel.render(h.els.modalBodyContent);
      respecBtn = h.doc.getElementById('btnTalentRespec');
      expect(respecBtn.disabled).toBe(true);
      expect(h.doc.getElementById('talentCurrencyText').classList.contains('insufficient')).toBe(true);
      respecBtn.click();
      expect(h.state.player.talents).toEqual({ wizard_ember_focus: 4 });

      // C. 충분한 크로니아(5,000) 보유 시: 1차 클릭 -> 인라인 확인 상태 전환(차감 없음) & 타임아웃 시 자동 해제
      h.state.player.cur = 5000;
      h.state.player.gold = 5000;
      h.panel.render(h.els.modalBodyContent);

      respecBtn = h.doc.getElementById('btnTalentRespec');
      expect(respecBtn.disabled).toBe(false);
      expect(respecBtn.textContent).toBe('초기화 (비용: 2,100 크로니아)');

      respecBtn.click(); // 1차 클릭 (무장)
      expect(h.panel.isRespecArmed()).toBe(true);
      expect(h.state.player.cur).toBe(5000);
      respecBtn = h.doc.getElementById('btnTalentRespec');
      expect(respecBtn.dataset.confirmArmed).toBe('true');
      expect(respecBtn.textContent).toBe('확인 (2,100 크로니아)');

      // 4초 경과 시 오터치 보호 타이머로 자동 무장 해제
      vi.advanceTimersByTime(4100);
      expect(h.panel.isRespecArmed()).toBe(false);
      respecBtn = h.doc.getElementById('btnTalentRespec');
      expect(respecBtn.textContent).toBe('초기화 (비용: 2,100 크로니아)');

      // D. 다시 1차 클릭 -> 즉시 2차 클릭 시 resetTalents 실행 (크로니아 -2,100 차감, 9pt 환급, 세이브 반영)
      savedPatches.length = 0;
      respecBtn.click();
      respecBtn = h.doc.getElementById('btnTalentRespec');
      expect(respecBtn.textContent).toBe('확인 (2,100 크로니아)');
      respecBtn.click();

      expect(h.state.player.cur).toBe(2900);
      expect(h.state.player.talents).toEqual({});
      expect(h.doc.getElementById('talentPointsSummary').textContent).toBe(
        '남은 포인트: 9 / 획득: 9 (상한 15pt)'
      );
      expect(h.els.hudBadgeTalent.textContent).toBe('+9');
      expect(h.doc.getElementById('btnTalentRespec').disabled).toBe(true);
      expect(savedPatches).toHaveLength(1);
      expect(savedPatches[0].client_prefs.talents).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it('5) 특성 모달 열림 중 바닥 클릭 이동 투과 차단·입력창 단축키 무시 및 블랙 절전모드 무간섭을 보장해야 한다', async () => {
    const h = createTalentUiHarness('dark', 12, 6000);
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;

    const winListeners = new Map();
    const canvasListeners = new Map();
    const fakeCanvas = {
      width: 800,
      height: 600,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      addEventListener(type, fn) {
        canvasListeners.set(type, fn);
      },
      removeEventListener(type) {
        canvasListeners.delete(type);
      }
    };

    globalThis.document = h.doc;
    globalThis.window = {
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        winListeners.get(type)?.delete(fn);
      },
      dispatchKey(key, extra = {}) {
        for (const fn of winListeners.get('keydown') || []) {
          fn({ key, preventDefault: () => {}, ...extra });
        }
      }
    };

    try {
      h.state.canvas = fakeCanvas;
      h.state.camera = {
        isoX: 400,
        isoY: 300,
        shakeTime: 0,
        shakeDuration: 0,
        shakeIntensity: 0,
        offsetX: 0,
        offsetY: 0,
        centerOffsetY: 0,
        zoom: 1
      };
      h.input.bindInputEvents(fakeCanvas);

      // 1) 채팅 입력창(INPUT) 포커스 중에는 단축키 T를 눌러도 특성 모달이 열리지 않아야 함
      h.doc.activeElement = h.els.chatInput;
      globalThis.window.dispatchKey('t');
      expect(h.els.modalBackdrop.classList.contains('hidden')).toBe(true);

      // 2) 일반 필드 상태에서 단축키 T 입력 시 특성 모달 열림
      h.doc.activeElement = h.doc.body;
      globalThis.window.dispatchKey('t');
      expect(h.els.modalBackdrop.classList.contains('hidden')).toBe(false);
      expect(h.getActiveModal()).toBe('talent');

      // 3) 특성 모달이 열려 있을 때 바닥 캔버스 pointerdown이 발생해도 moveTarget 이동으로 투과되지 않아야 함
      h.state.actorState.moveTarget = null;
      canvasListeners.get('pointerdown')({ clientX: 520, clientY: 360 });
      expect(h.state.actorState.moveTarget).toBeNull();

      // 모달 닫은 후에는 정상 바닥 클릭 이동 동작
      h.closeModal();
      canvasListeners.get('pointerdown')({ clientX: 520, clientY: 360 });
      expect(h.state.actorState.moveTarget).not.toBeNull();

      // 4) 블랙 절전모드 ON 중에는 단축키 T와 바닥 클릭 이동이 모두 차단되며, 절전 해제 후 레벨업 배지가 정상 유지됨
      h.state.actorState.moveTarget = null;
      await PowerSaveManager.enterPowerSave(3000);
      globalThis.window.dispatchKey('t');
      canvasListeners.get('pointerdown')({ clientX: 520, clientY: 360 });
      expect(h.els.modalBackdrop.classList.contains('hidden')).toBe(true);
      expect(h.state.actorState.moveTarget).toBeNull();

      // 절전 자동사냥 중 레벨업(Lv.12 -> Lv.14: 획득 5pt -> 6pt) 발생 시 배지 동기화 확인
      h.state.player.level = 14;
      h.combat.recalcStats();
      await PowerSaveManager.exitPowerSave();
      h.syncHud();
      expect(h.els.hudBadgeTalent.classList.contains('hidden')).toBe(false);
      expect(h.els.hudBadgeTalent.textContent).toBe('+6');
    } finally {
      h.input.unbindInputEvents();
      if (prevWin === undefined) delete globalThis.window;
      else globalThis.window = prevWin;
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    }
  });

  it('6) 직업 전환 및 세이브 복원(client_prefs.talents) 시 해당 직업 트리와 포인트·무장 해제 상태로 즉시 리렌더링되어야 한다', () => {
    const h = createTalentUiHarness('knight', 16, 12000); // 철갑기사 Lv.16 -> 7pt
    h.openModal('talent');
    h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_heavy_edge"]').click();
    h.els.modalBodyContent.querySelector('[data-allocate-talent="knight_heavy_edge"]').click();

    // 초기화 1단계 무장 상태에서 다른 직업 캐릭터(숲의 엘프 세이브 복원)로 전환
    h.doc.getElementById('btnTalentRespec').click();
    expect(h.panel.isRespecArmed()).toBe(true);
    expect(h.doc.getElementById('talentClassName').textContent).toBe('철갑기사');

    const restoredElf = StorageService.hydrateCharacter({
      character: {
        id: 'char_elf_restore',
        name: '복원엘프',
        class_id: 'elf',
        level: 14, // 획득 6pt
        exp: 250,
        cur: 9000,
        last_map: 'whisper_isle',
        client_prefs: {
          talents: {
            elf_wind_archery: 3,
            elf_forest_vitality: 1
          }
        }
      },
      items: []
    });

    h.panel.close();
    h.loop.startSession('1234', restoredElf.nickname, '1111', restoredElf);
    h.loop.stopLoop();
    h.combat.recalcStats();
    h.syncHud();
    h.panel.render(h.els.modalBodyContent);

    expect(h.panel.isRespecArmed()).toBe(false);
    expect(h.doc.getElementById('talentClassName').textContent).toBe('숲의 엘프');
    expect(h.doc.getElementById('talentPointsSummary').textContent).toBe(
      '남은 포인트: 2 / 획득: 6 (상한 15pt)'
    );
    expect(h.els.hudBadgeTalent.textContent).toBe('+2');
    expect(
      h.els.modalBodyContent.querySelector('[data-rank-for="elf_wind_archery"]').textContent
    ).toBe('3/5');
    expect(
      h.els.modalBodyContent.querySelector('[data-rank-for="elf_forest_vitality"]').textContent
    ).toBe('1/5');
    // 누적 4pt 달성 상태이므로 숲의 엘프 Tier 2 노드들이 해금되어 즉시 투자 가능해야 함
    expect(
      h.els.modalBodyContent.querySelector('[data-allocate-talent="elf_rapid_volley"]').disabled
    ).toBe(false);
  });
});
