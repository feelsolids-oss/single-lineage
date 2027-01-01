import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { evaluateAutoTempoBuffs } from '../../src/core/autoPolicy.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { resolveAdaptiveLayoutState } from '../../src/ui/layoutMode.js';
import {
  createTacticalFormPanelController,
  resolveTacticalFormModalSplit
} from '../../src/ui/tacticalFormPanel.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createHarness() {
  if (!SoundEngine.isMuted?.()) {
    SoundEngine.toggleMute?.();
  }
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
        getOnlineCount: () => 0
      },
      ready: Promise.resolve()
    },
    callbacks: {
      onLog: () => {},
      onHudUpdate: () => {},
      onOpenModal: () => {},
      onInventoryChanged: () => {}
    }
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
  Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  Object.assign(actions, createLoopDomain(ctx));
  return { state, actions };
}

function createFakeHostDom() {
  const makeNode = (tag = 'div') => {
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      id: '',
      width: 48,
      height: 48,
      isConnected: true,
      attributes: {},
      children: [],
      _innerHTML: '',
      textContent: '',
      scrollTop: 0,
      setAttribute(k, v) {
        this.attributes[k] = String(v);
      },
      getAttribute(k) {
        return this.attributes[k] ?? null;
      },
      appendChild(ch) {
        this.children.push(ch);
        return ch;
      },
      addEventListener() {},
      getContext() {
        return {
          clearRect() {},
          fillRect() {},
          strokeRect() {},
          drawImage() {},
          save() {},
          restore() {},
          beginPath() {},
          arc() {},
          fill() {},
          createLinearGradient() {
            return { addColorStop() {} };
          }
        };
      }
    };

    Object.defineProperty(node, 'innerHTML', {
      get() {
        return this._innerHTML;
      },
      set(val) {
        this._innerHTML = String(val ?? '');
        this.children = [];
        this._liveNodes = new Map();
        this._canvases = [];
        const liveRe = /data-tf-live="([^"]+)"[^>]*>([^<]*)</g;
        let m;
        while ((m = liveRe.exec(this._innerHTML)) !== null) {
          this._liveNodes.set(m[1], { textContent: m[2] });
        }
        const canvasRe = /<canvas[^>]*data-tf-canvas="([^"]+)"[^>]*>/g;
        while ((m = canvasRe.exec(this._innerHTML)) !== null) {
          const cvs = makeNode('canvas');
          cvs.setAttribute('data-tf-canvas', m[1]);
          this._canvases.push(cvs);
        }
        if (this._innerHTML.includes('id="tfDetailPortraitCanvas"')) {
          const detailCvs = makeNode('canvas');
          detailCvs.id = 'tfDetailPortraitCanvas';
          this._detailCanvas = detailCvs;
        } else {
          this._detailCanvas = null;
        }
      }
    });

    node.querySelector = function querySelector(sel) {
      if (sel === '.tactical-form-split-layout') {
        return this.children.find((c) => String(c.className).includes('tactical-form-split-layout')) || null;
      }
      if (sel === '#tfDetailPortraitCanvas') {
        if (this._detailCanvas) return this._detailCanvas;
        for (const ch of this.children) {
          const found = ch.querySelector?.(sel);
          if (found) return found;
        }
        return null;
      }
      const liveMatch = /^\[data-tf-live="([^"]+)"\]$/.exec(sel);
      if (liveMatch) {
        const key = liveMatch[1];
        if (this._liveNodes?.has(key)) return this._liveNodes.get(key);
        for (const ch of this.children) {
          const found = ch.querySelector?.(sel);
          if (found) return found;
        }
        return null;
      }
      return null;
    };

    node.querySelectorAll = function querySelectorAll(sel) {
      if (sel === 'canvas[data-tf-canvas]') {
        const acc = [...(this._canvases || [])];
        for (const ch of this.children) {
          acc.push(...(ch.querySelectorAll?.(sel) || []));
        }
        return acc;
      }
      return [];
    };

    return node;
  };

  const doc = {
    createElement(tag) {
      return makeNode(tag);
    }
  };
  const host = makeNode('div');
  host.ownerDocument = doc;
  return host;
}

describe('전술 형상·변신 통합 및 형상 탭 깜빡임 방지 검증', () => {
  it('1) 메뉴에서 별도 변신 탭(data-modal="polymorph")이 제거되고 단축키 V/P 및 openModal 라우팅이 tacticalform으로 일원화되어야 한다', () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    const inputSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/game/input.js'), 'utf8');

    expect(html).not.toContain('data-modal="polymorph"');
    expect(html).toContain('data-modal="tacticalform"');
    expect(html).toContain('id="btnAutoPolyToggle"');
    expect(uiSrc).not.toContain('function renderPolymorphModal');
    expect(uiSrc).toMatch(/if\s*\(\s*type\s*===\s*'polymorph'\s*\)\s*\{\s*type\s*=\s*'tacticalform'/);
    expect(inputSrc).toMatch(/k\s*===\s*'p'[\s\S]{0,120}onOpenModal\?\.\('tacticalform'\)/);
  });

  it('2) 형상 각인 서와 변신 두루마리가 통합 호환되어 변신·자동 재변신·형상 해제가 모두 동작해야 한다', () => {
    const { state, actions } = createHarness();
    const hero = GameData.createNewCharacter('형상통합검증', 'knight');
    hero.level = 52;
    hero.consumables.form_imprint_scroll = 1;
    hero.consumables.poly_scroll = 2;
    hero.consumables.swift_elixir = 4;
    hero.consumables.valor_draught = 3;
    state.player = hero;
    actions.recalcStats();

    const tf0 = actions.getTacticalFormState();
    expect(tf0.imprintScrollCount).toBe(1);
    expect(tf0.polyScrollCount).toBe(2);
    expect(tf0.scrollCount).toBe(3);
    expect(tf0.stage1ItemCount).toBe(4);
    expect(tf0.stage2ItemCount).toBe(3);
    expect(tf0.highestUnlockedForm?.id).toBe('form_abyss_reaper');

    // 1차 변신: 형상 각인 서 우선 차감
    const res1 = actions.applyTacticalForm('form_abyss_reaper');
    expect(res1.ok).toBe(true);
    expect(hero.consumables.form_imprint_scroll).toBe(0);
    expect(hero.consumables.poly_scroll).toBe(2);
    expect(hero.buffs.tacticalFormId).toBe('form_abyss_reaper');
    expect(hero.buffs.tacticalFormRemainSec).toBe(600);

    // 형상 해제
    const cancelRes = actions.applyTacticalForm('cancel');
    expect(cancelRes).toMatchObject({ ok: true, cancelled: true });
    expect(hero.buffs.tacticalFormId).toBeNull();
    expect(hero.buffs.tacticalFormRemainSec).toBe(0);

    // 2차 변신: 형상 각인 서가 0장일 때 보유 변신 두루마리(poly_scroll) 호환 차감
    const res2 = actions.useConsumableItem('poly_scroll', false);
    expect(res2).toBe(true);
    expect(hero.consumables.poly_scroll).toBe(1);
    expect(hero.buffs.tacticalFormId).toBe('form_abyss_reaper');
    expect(hero.buffs.tacticalFormRemainSec).toBe(600);

    // 오토 정책에서도 형상 각인 서 소진 시 변신 두루마리로 자동 재변신 호환
    const autoFallback = evaluateAutoTempoBuffs({
      settings: { autoTacticalForm: true, preferredFormId: 'auto_highest' },
      classId: 'knight',
      level: 52,
      hp: 500,
      inSafeZone: false,
      buffs: { tacticalFormRemainSec: 0 },
      stock: { form_imprint_scroll: 0, poly_scroll: 1 }
    });
    expect(autoFallback.tacticalForm.shouldConsume).toBe(true);
    expect(autoFallback.tacticalForm.itemId).toBe('poly_scroll');
  });

  it('3) 1080×1258(square 모드) 분할 레이아웃 고정 및 1초 카운트다운 중 DOM/캔버스 무파괴 인플레이스 갱신을 검증한다', () => {
    // 첨부 영상 동일 해상도(1080x1258 -> aspect 0.8585 -> square 모드)
    const squareLayout = resolveAdaptiveLayoutState({ width: 1080, height: 1258 });
    expect(squareLayout.mode).toBe('square');
    expect(squareLayout.isSplitModal).toBe(false);
    expect(resolveTacticalFormModalSplit(squareLayout)).toBe(true);

    // syncAdaptiveLayoutMode가 tacticalform에 대해 nextState.isSplitModal(false)로 덮어쓰지 않고 tacticalFormSplitActive를 사용하는지 정적 확인
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    expect(uiSrc).toContain("activeModalType === 'tacticalform'");
    expect(uiSrc).toContain('? tacticalFormSplitActive');

    const { state, actions } = createHarness();
    const hero = GameData.createNewCharacter('무깜빡임검증', 'knight');
    hero.level = 52;
    hero.consumables.form_imprint_scroll = 3;
    hero.consumables.swift_elixir = 2;
    hero.consumables.valor_draught = 2;
    hero.buffs.tacticalFormId = 'form_abyss_reaper';
    hero.buffs.tacticalFormRemainSec = 600;
    hero.buffs.hasteStage1RemainSec = 300;
    state.player = hero;
    actions.recalcStats();

    const host = createFakeHostDom();
    const panel = createTacticalFormPanelController({
      getState: () => ({ player: state.player, derivedStats: state.derivedStats }),
      getLayoutState: () => squareLayout,
      getTacticalFormState: () => actions.getTacticalFormState()
    });

    panel.render(host);
    const sigBefore = panel.getLiveSignature();
    const splitWrapBefore = host.querySelector('.tactical-form-split-layout');
    const detailCanvasBefore = host.querySelector('#tfDetailPortraitCanvas');
    const rowCanvasesBefore = host.querySelectorAll('canvas[data-tf-canvas]');
    expect(splitWrapBefore.className).toContain('is-split');
    expect(rowCanvasesBefore).toHaveLength(6);
    expect(detailCanvasBefore).toBeTruthy();

    // 1초씩 버프 타이머가 줄고 전리품으로 서판 수량이 3 -> 5로 늘어나도 구조 시그니처는 불변이어야 함 (innerHTML 초기화 0회)
    hero.buffs.tacticalFormRemainSec = 599;
    hero.buffs.hasteStage1RemainSec = 299;
    hero.consumables.poly_scroll += 2;

    const sigAfterTick = panel.getLiveSignature();
    expect(sigAfterTick).toBe(sigBefore);

    // 인플레이스 텍스트 패치만 실행 시 기존 DOM 컨테이너와 캔버스 참조가 100% 보존된 채 시간·수량 텍스트만 갱신됨
    expect(panel.patchLiveValues(host)).toBe(true);
    expect(host.querySelector('.tactical-form-split-layout')).toBe(splitWrapBefore);
    expect(host.querySelector('#tfDetailPortraitCanvas')).toBe(detailCanvasBefore);
    expect(host.querySelector('[data-tf-live="row-active-form_abyss_reaper"]').textContent).toBe(
      '변신 중 09:59'
    );
    expect(host.querySelector('[data-tf-live="s1-sub"]').textContent).toContain('활성 04:59');
  });
});
