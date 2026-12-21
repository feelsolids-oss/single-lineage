import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  AOI_SAFE_MARGIN_TILES,
  CAMERA_FOV_PRESETS,
  MAX_DEVICE_PIXEL_RATIO,
  MAX_RENDER_CULL_RADIUS_TILES,
  SCREEN_READABILITY_SPEC,
  bindUnifiedViewportResize,
  clampDevicePixelRatio,
  computeAdaptiveViewport,
  computeReadabilityMetrics,
  mapClientPointerToCanvas,
  resolveDenseHudClusterOffsets,
  resolveFloaterCanvasFontPx,
  resolveReadableCanvasPx
} from '../../src/game/viewportCamera.js';
import { AOI_RADIUS_TILES } from '../../src/net/netConfig.js';
import { createRendererDomain, computeViewportLayout } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { GameData } from '../../src/data/gameData.js';

function createRecordingCanvas(width = 800, height = 600) {
  const textCalls = [];
  const rectCalls = [];
  const ellipseCalls = [];
  const ctx = {
    canvas: null,
    imageSmoothingEnabled: true,
    fillStyle: '#000',
    strokeStyle: '#000',
    globalAlpha: 1,
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    measureText: vi.fn((t) => ({ width: String(t || '').length * 8 })),
    fillRect: vi.fn((x, y, w, h) => {
      rectCalls.push({ x, y, w, h, fillStyle: ctx.fillStyle });
    }),
    ellipse: vi.fn((x, y, rx, ry) => {
      ellipseCalls.push({ x, y, rx, ry, lineWidth: ctx.lineWidth, strokeStyle: ctx.strokeStyle });
    }),
    arc: vi.fn(),
    fillText: vi.fn((text, x, y) => {
      textCalls.push({ text: String(text), x, y, font: ctx.font, fillStyle: ctx.fillStyle });
    }),
    strokeText: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
  };
  const canvas = {
    width,
    height,
    ctx,
    textCalls,
    rectCalls,
    ellipseCalls,
    getContext: vi.fn((mode) => (mode === '2d' ? ctx : null))
  };
  ctx.canvas = canvas;
  return canvas;
}

describe('[P-Layout-1] 적응형 뷰포트·카메라 시야 확장·회전 좌표 동기화·가독성 하한선', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) 세로(390×844), 정방형(768×820), 가로(844×390) 뷰포트 전환 시 짧은 축 기준 스케일 산출 및 12타일 AOI 컬링 경계 정합성을 만족해야 한다', () => {
    expect(AOI_RADIUS_TILES).toBe(12);
    expect(AOI_SAFE_MARGIN_TILES).toBeGreaterThanOrEqual(1.0);
    expect(MAX_RENDER_CULL_RADIUS_TILES).toBeGreaterThan(AOI_RADIUS_TILES);

    const portrait = computeAdaptiveViewport({
      cssWidth: 390,
      cssHeight: 844,
      dpr: 3,
      fovPreset: 'wide',
      topInset: 54,
      bottomInset: 92
    });
    const square = computeAdaptiveViewport({
      cssWidth: 768,
      cssHeight: 820,
      dpr: 2.5,
      fovPreset: 'wide',
      topInset: 56,
      bottomInset: 72
    });
    const landscape = computeAdaptiveViewport({
      cssWidth: 844,
      cssHeight: 390,
      dpr: 3,
      fovPreset: 'wide',
      topInset: 42,
      bottomInset: 58
    });

    // DPR 상한(최대 2) 클램프 확인
    expect(clampDevicePixelRatio(3.5)).toBe(MAX_DEVICE_PIXEL_RATIO);
    expect(clampDevicePixelRatio(0)).toBe(1);
    expect(portrait.dpr).toBe(2);
    expect(square.dpr).toBe(2);
    expect(landscape.dpr).toBe(2);

    // 짧은 축(shortSide) 인식 및 방향 판별
    expect(portrait.shortSide).toBe(390);
    expect(portrait.orientation).toBe('portrait');
    expect(square.shortSide).toBe(768);
    expect(square.orientation).toBe('square');
    expect(landscape.shortSide).toBe(390);
    expect(landscape.orientation).toBe('landscape');

    // 세로 <-> 가로 회전 시 짧은 축 기본 스케일은 동일하며, 가로 모드 상하 시야(verticalSpanTiles)가 답답하게 좁아지지 않음
    expect(portrait.baseScale).toBe(landscape.baseScale);
    expect(portrait.zoom).toBeCloseTo(0.64, 2); // 기존 0.82 대비 상향된 넓은 시야
    expect(landscape.zoom).toBeCloseTo(0.64, 2); // 기존 0.78 대비 상향된 넓은 시야
    expect(square.zoom).toBeCloseTo(0.797, 2); // 기존 0.90 대비 상향된 넓은 시야
    expect(landscape.verticalSpanTiles).toBeGreaterThanOrEqual(20);

    // 세로(390x844), 정방형(768x820), 가로(844x390) 모두 화면 최외곽 코너 반경이 실효 렌더 컬링 반경 안쪽에
    // 여유 마진(>= AOI_SAFE_MARGIN_TILES)을 두고 보호되어 허공 팝인(pop-in) 완전 차단
    for (const v of [portrait, square, landscape]) {
      expect(v.maxCornerTileRadius).toBeLessThanOrEqual(v.maxVisibleCornerLimitTiles + 0.05);
      expect(v.effectiveRenderCullRadiusTiles).toBeGreaterThanOrEqual(AOI_RADIUS_TILES);
      expect(v.effectiveRenderCullRadiusTiles - v.maxCornerTileRadius).toBeGreaterThanOrEqual(
        AOI_SAFE_MARGIN_TILES - 0.05
      );
    }

    // 초광폭 뷰포트(예: 2400×600)에서는 최대 가시 반경 클램프(aoiClamped)가 작동하여 컬링 경계가 화면 안으로 들어오지 않음
    const ultraWide = computeAdaptiveViewport({ cssWidth: 2400, cssHeight: 600, fovPreset: 'wide' });
    expect(ultraWide.aoiClamped).toBe(true);
    expect(ultraWide.maxCornerTileRadius).toBeLessThanOrEqual(
      ultraWide.maxVisibleCornerLimitTiles + 0.05
    );
    expect(ultraWide.effectiveRenderCullRadiusTiles).toBeGreaterThan(ultraWide.maxCornerTileRadius);

    // 넓은 시야(wide) vs 표준 시야(standard) 모듈화 전환 시 넓은 시야가 더 많은 타일 범위를 노출해야 함
    const squareStandard = computeAdaptiveViewport({
      cssWidth: 768,
      cssHeight: 820,
      fovPreset: 'standard'
    });
    expect(CAMERA_FOV_PRESETS.wide.minScale).toBeLessThan(CAMERA_FOV_PRESETS.standard.minScale);
    expect(square.zoom).toBeLessThan(squareStandard.zoom);
    expect(square.horizontalSpanTiles).toBeGreaterThan(squareStandard.horizontalSpanTiles);
    expect(square.verticalSpanTiles).toBeGreaterThan(squareStandard.verticalSpanTiles);
  });

  it('2) 단일 리사이즈 파이프라인(ResizeObserver + visualViewport + orientationchange) 및 회전 직후 터치↔월드 좌표 왕복 역투영 오차가 없어야 한다', () => {
    let liveRect = { left: 0, top: 0, width: 390, height: 844 };
    const vvListeners = {};
    const winListeners = {};
    let roCallback = null;

    class MockResizeObserver {
      constructor(cb) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {}
    }

    const mockVisualViewport = {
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
    };

    const mockWin = {
      innerWidth: 390,
      innerHeight: 844,
      devicePixelRatio: 3,
      visualViewport: mockVisualViewport,
      addEventListener: (ev, fn) => {
        winListeners[ev] = fn;
      },
      removeEventListener: (ev) => {
        delete winListeners[ev];
      },
      requestAnimationFrame: (fn) => fn()
    };

    const pointerListeners = {};
    const recCanvas = createRecordingCanvas(390, 844);
    recCanvas.getBoundingClientRect = () => ({ ...liveRect });
    recCanvas.addEventListener = (ev, fn) => {
      pointerListeners[ev] = fn;
    };
    recCanvas.removeEventListener = () => {};

    const state = {
      canvas: recCanvas,
      ctx: recCanvas.ctx,
      hudInsets: { top: 52, bottom: 92 },
      monsters: [],
      groundDrops: [],
      groundEffects: [],
      actorState: { moveTarget: null, targetMonster: null, interactTarget: null }
    };
    const actions = {};
    const domainCtx = { state, actions };
    const renderer = Object.assign(actions, createRendererDomain(domainCtx));
    const input = Object.assign(actions, createInputDomain(domainCtx));

    const hero = GameData.createNewCharacter('회전검증', 'knight');
    hero.mapId = 'ash_forest';
    hero.x = 24.5;
    hero.y = 22.25;
    state.player = hero;

    const heroIso = renderer.worldToIso(hero.x, hero.y);
    state.camera.isoX = heroIso.ix;
    state.camera.isoY = heroIso.iy;

    const resizePipe = bindUnifiedViewportResize({
      win: mockWin,
      canvasEl: recCanvas,
      ResizeObserverCtor: MockResizeObserver,
      onResize: (m) => renderer.applyViewportLayout(m)
    });
    actions.syncViewportNow = (reason) => resizePipe.syncNow(reason);
    resizePipe.syncNow('boot');
    input.bindInputEvents(recCanvas);

    // A. 세로(390×844) 상태에서 임의 월드 타일 왕복 변환 및 포인터 터치 검증
    const portraitTargets = [
      { wx: 21.2, wy: 19.6 },
      { wx: 27.8, wy: 24.9 },
      { wx: 24.5, wy: 22.25 }
    ];
    for (const pt of portraitTargets) {
      const scr = renderer.worldToScreen(pt.wx, pt.wy);
      const back = renderer.screenToWorld(scr.sx, scr.sy);
      expect(back.wx).toBeCloseTo(pt.wx, 6);
      expect(back.wy).toBeCloseTo(pt.wy, 6);

      const clientX = liveRect.left + scr.sx * (liveRect.width / recCanvas.width);
      const clientY = liveRect.top + scr.sy * (liveRect.height / recCanvas.height);
      pointerListeners.pointerdown({ clientX, clientY });
      expect(state.actorState.moveTarget.x).toBeCloseTo(pt.wx, 5);
      expect(state.actorState.moveTarget.y).toBeCloseTo(pt.wy, 5);
    }

    // B. 가로(844×390) 회전 발생 — ResizeObserver 콜백 전 pointerdown이 먼저 들어와도 즉시 동기화되어 오차 0 보장
    liveRect = { left: 0, top: 0, width: 844, height: 390 };
    mockWin.innerWidth = 844;
    mockWin.innerHeight = 390;
    mockVisualViewport.width = 844;
    mockVisualViewport.height = 390;

    const expectedLand = computeViewportLayout({
      cssWidth: 844,
      cssHeight: 390,
      dpr: 3,
      fovPreset: state.camera.fovPreset,
      topInset: state.hudInsets.top,
      bottomInset: state.hudInsets.bottom
    });

    // 회전된 레이아웃 기준으로 클릭할 화면 좌표 계산 후 즉시 pointerdown 발생
    const targetAfterRotate = { wx: 28.4, wy: 20.1 };
    const targetIso = renderer.worldToIso(targetAfterRotate.wx, targetAfterRotate.wy);
    const expectedSx = expectedLand.canvasWidth * 0.5 + (targetIso.ix - state.camera.isoX);
    const expectedSy =
      expectedLand.canvasHeight * 0.5 +
      expectedLand.centerOffsetY +
      (targetIso.iy - state.camera.isoY);
    const rotatedClientX = expectedSx * (844 / expectedLand.canvasWidth);
    const rotatedClientY = expectedSy * (390 / expectedLand.canvasHeight);

    pointerListeners.pointerdown({ clientX: rotatedClientX, clientY: rotatedClientY });
    expect(recCanvas.width).toBe(expectedLand.canvasWidth);
    expect(recCanvas.height).toBe(expectedLand.canvasHeight);
    expect(state.actorState.moveTarget.x).toBeCloseTo(targetAfterRotate.wx, 5);
    expect(state.actorState.moveTarget.y).toBeCloseTo(targetAfterRotate.wy, 5);

    // C. 정방형 폴더블(768×820) 및 모바일 주소창 개폐(visualViewport resize) 이벤트 동기화 확인
    liveRect = { left: 0, top: 0, width: 768, height: 820 };
    mockVisualViewport.width = 768;
    mockVisualViewport.height = 820;
    expect(typeof roCallback).toBe('function');
    roCallback();
    expect(state.viewportLayout.orientation).toBe('square');
    expect(state.camera.dpr).toBe(2);

    liveRect = { left: 0, top: 0, width: 768, height: 748 };
    mockVisualViewport.height = 748;
    vvListeners.resize?.();
    expect(state.viewportLayout.cssHeight).toBe(748);

    const mapped = mapClientPointerToCanvas(384, 374, liveRect, recCanvas.width, recCanvas.height);
    expect(mapped.sx).toBeCloseTo(recCanvas.width * 0.5, 5);
    expect(mapped.sy).toBeCloseTo(recCanvas.height * 0.5, 5);

    resizePipe.destroy();
    input.unbindInputEvents();
  });

  it('3) 카메라 줌아웃 시에도 이름표·HP 바·데미지 플로터·타겟 마커가 화면 픽셀 최소 하한선 이상 및 정수 픽셀 스냅을 유지하고 밀집 겹침을 완화해야 한다', () => {
    for (const vp of [
      { w: 390, h: 844 },
      { w: 768, h: 820 },
      { w: 844, h: 390 }
    ]) {
      const layout = computeAdaptiveViewport({ cssWidth: vp.w, cssHeight: vp.h, fovPreset: 'wide' });
      const read = computeReadabilityMetrics(layout.zoom);

      // 모든 캔버스 픽셀 치수는 정수 스냅
      expect(Number.isInteger(read.nameFontPx)).toBe(true);
      expect(Number.isInteger(read.compactNameFontPx)).toBe(true);
      expect(Number.isInteger(read.hpBarHeightPx)).toBe(true);
      expect(Number.isInteger(read.minHpBarWidthPx)).toBe(true);
      expect(Number.isInteger(read.targetRingRxPx)).toBe(true);

      // 실제 화면(CSS) 픽셀 환산 크기가 최소 가독성 하한선 이상 보장
      expect(read.nameFontPx * layout.zoom).toBeGreaterThanOrEqual(
        SCREEN_READABILITY_SPEC.minNameFontCssPx - 1e-6
      );
      expect(read.compactNameFontPx * layout.zoom).toBeGreaterThanOrEqual(
        SCREEN_READABILITY_SPEC.minCompactNameFontCssPx - 1e-6
      );
      expect(read.hpBarHeightPx * layout.zoom).toBeGreaterThanOrEqual(
        SCREEN_READABILITY_SPEC.minHpBarHeightCssPx - 1e-6
      );
      expect(read.minHpBarWidthPx * layout.zoom).toBeGreaterThanOrEqual(
        SCREEN_READABILITY_SPEC.minHpBarWidthCssPx - 1e-6
      );
      expect(read.targetRingRxPx * layout.zoom).toBeGreaterThanOrEqual(
        SCREEN_READABILITY_SPEC.minTargetRingRxCssPx - 1e-6
      );

      // 데미지 플로터(일반 / 치명타 / MISS) 최소 CSS 픽셀 하한선 검증
      const normalFloaterPx = resolveFloaterCanvasFontPx(15, 1, 'normal', layout.zoom);
      const critFloaterPx = resolveFloaterCanvasFontPx(22, 1, 'crit', layout.zoom);
      const missFloaterPx = resolveFloaterCanvasFontPx(13, 1, 'miss', layout.zoom);
      expect(Number.isInteger(normalFloaterPx)).toBe(true);
      expect(normalFloaterPx * layout.zoom).toBeGreaterThanOrEqual(
        SCREEN_READABILITY_SPEC.minFloaterFontCssPx - 1e-6
      );
      expect(critFloaterPx * layout.zoom).toBeGreaterThanOrEqual(
        SCREEN_READABILITY_SPEC.minCritFloaterFontCssPx - 1e-6
      );
      expect(missFloaterPx * layout.zoom).toBeGreaterThanOrEqual(
        SCREEN_READABILITY_SPEC.minMissFloaterFontCssPx - 1e-6
      );
    }

    expect(resolveReadableCanvasPx(12, 0.56, 11)).toBe(20); // 20 * 0.56 = 11.2 CSS px >= 11px

    // 다수 엔티티 밀집 시 체력바·이름표 수직 스태거 분산 및 정수 스냅 검증
    const denseOffsets = resolveDenseHudClusterOffsets(
      [
        { sx: 400, sy: 300, priority: 50 }, // 일반 몬스터 1
        { sx: 404, sy: 302, priority: 100 }, // 로컬 플레이어 (최우선 0 오프셋)
        { sx: 402, sy: 301, priority: 90 }, // 타겟 몬스터 (2순위 -1단계 스태거)
        { sx: 398, sy: 299, priority: 50 } // 일반 몬스터 2 (3순위 -2단계 스태거)
      ],
      0.56
    );
    expect(denseOffsets[1]).toBe(0); // 플레이어는 고정
    expect(denseOffsets[2]).toBeLessThan(0); // 타겟 몬스터 상향 분리
    expect(denseOffsets[0]).toBeLessThan(denseOffsets[2]); // 후순위 몬스터 추가 분리
    expect(denseOffsets.every((v) => Number.isInteger(v))).toBe(true);

    // 실제 renderWorld 시 필(Pill) 배경, 정수 좌표 텍스트 스냅, 12타일 밖 몬스터 컬링 확인
    const layout = computeAdaptiveViewport({ cssWidth: 844, cssHeight: 390, fovPreset: 'wide' });
    const canvas = createRecordingCanvas(layout.canvasWidth, layout.canvasHeight);
    const hero = GameData.createNewCharacter('가독성기사', 'knight');
    hero.mapId = 'ash_forest';
    hero.x = 20;
    hero.y = 20;

    const nearMobA = {
      uid: 'm_near_a',
      monsterId: 'orc_warrior',
      tpl: GameData.MONSTERS.orc_warrior,
      x: 20.1,
      y: 20.1,
      hp: 40,
      maxHp: 100,
      facing: 1
    };
    const nearMobB = {
      uid: 'm_near_b',
      monsterId: 'orc_warrior',
      tpl: GameData.MONSTERS.orc_warrior,
      x: 20.15,
      y: 20.12,
      hp: 60,
      maxHp: 100,
      facing: -1
    };
    const farCulledMob = {
      uid: 'm_far_culled',
      monsterId: 'skeleton_archer',
      tpl: GameData.MONSTERS.skeleton_archer,
      x: 20 + layout.effectiveRenderCullRadiusTiles + 1.5, // 실효 컬링 반경 밖
      y: 20,
      hp: 80,
      maxHp: 100,
      facing: -1
    };

    const state = {
      canvas,
      ctx: canvas.ctx,
      worldTime: 1.0,
      player: hero,
      camera: {
        isoX: 0,
        isoY: 0,
        shakeTime: 0,
        shakeDuration: 0,
        shakeIntensity: 0,
        offsetX: 0,
        offsetY: 0,
        centerOffsetY: layout.centerOffsetY,
        zoom: layout.zoom,
        dpr: layout.dpr,
        cullRadiusTiles: layout.effectiveRenderCullRadiusTiles,
        fovPreset: 'wide',
        flashColor: null,
        flashAlpha: 0
      },
      derivedStats: { maxHp: 250, atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 0 },
      actorState: {
        pose: 'idle',
        animTimer: 0,
        facing: 1,
        hitFlashTimer: 0,
        targetMonster: nearMobA
      },
      monsters: [nearMobA, nearMobB, farCulledMob],
      particles: [],
      floatingTexts: [{ wx: 20.1, wy: 20.1, text: '185!', style: 'crit', age: 0.05, life: 1.0, driftX: 0 }],
      groundEffects: [],
      activeTelegraphs: [],
      groundDrops: []
    };

    const renderer = createRendererDomain({ state, actions: {} });
    const camIso = renderer.worldToIso(hero.x, hero.y);
    state.camera.isoX = camIso.ix;
    state.camera.isoY = camIso.iy;

    renderer.renderWorld();

    // 실효 컬링 반경 밖 몬스터는 와이드 캔버스에서도 렌더링/이름표 출력이 생략되어야 함
    const renderedLabels = canvas.textCalls.map((c) => c.text);
    expect(renderedLabels.some((t) => t.includes('가독성기사'))).toBe(true);
    expect(renderedLabels.some((t) => t.includes(GameData.MONSTERS.orc_warrior.name))).toBe(true);
    expect(renderedLabels.some((t) => t.includes(GameData.MONSTERS.skeleton_archer.name))).toBe(false);

    // 반투명 다크 Pill 배경 드로우 호출 및 모든 텍스트 좌표 정수 픽셀 스냅 검증
    expect(canvas.rectCalls.some((r) => r.fillStyle === SCREEN_READABILITY_SPEC.namePillBg)).toBe(true);
    for (const tc of canvas.textCalls) {
      expect(Number.isInteger(tc.x)).toBe(true);
      expect(Number.isInteger(tc.y)).toBe(true);
    }

    // 밀집된 두 몬스터의 이름표 Y좌표가 서로 겹치지 않도록 분산되었는지 확인
    const mobNameCalls = canvas.textCalls.filter((c) =>
      c.text.includes(GameData.MONSTERS.orc_warrior.name)
    );
    expect(mobNameCalls.length).toBeGreaterThanOrEqual(2);
    expect(mobNameCalls[0].y).not.toBe(mobNameCalls[1].y);
  });
});
