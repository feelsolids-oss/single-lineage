/* ==========================================================================
   viewportCamera.js - [P-Layout-1] 적응형 뷰포트·카메라 시야 확장·가독성 계약 모듈
   - 단일 리사이즈 파이프라인(ResizeObserver + visualViewport + orientationchange)
   - 짧은 축(min(width, height)) 기준 월드 스케일 + 12타일 AOI 컬링 경계 팝인 보호
   - 넓은 시야(기본) / 표준 시야 프리셋, DPR 상한(최대 2), 화면 픽셀 가독성 하한선
   ========================================================================== */

import { AOI_RADIUS_TILES } from '../net/netConfig.js';
import { classifyLayoutMode } from '../ui/layoutMode.js';
import { HIT_REACTION_CONTRACT, resolveMicroShakeSpec } from '../core/combatContract.js';

export const VIEWPORT_TILE_W = 84;
export const VIEWPORT_TILE_H = 42;
export const MAX_DEVICE_PIXEL_RATIO = 2;

// 9단계 12타일 AOI 컬링 경계가 화면 안쪽에서 드러나 팝인(pop-in)이 보이지 않도록 보호
// 9단계 기본 AOI 반경(12타일) 및 원경 카메라 시야 확장 시 화면 끝단 팝인 방지를 위한 컬링 여유 마진
export const AOI_SAFE_MARGIN_TILES = 1.25;
export const MAX_RENDER_CULL_RADIUS_TILES = 25;

export const CAMERA_FOV_STORAGE_KEY = 'valtra.cameraFovPreset.v1';
export const DEFAULT_CAMERA_FOV_PRESET = 'wide';

export const CAMERA_FOV_PRESETS = Object.freeze({
  wide: Object.freeze({
    id: 'wide',
    label: '넓은 시야 (기본)',
    shortLabel: '넓은 시야',
    // 짧은 축(min(width, height)) 기준 기존(0.78~1.00)보다 높인 원경 시야
    // 세로(390×844) & 가로(844×390) -> 0.64x, 정방형(768×820) -> 0.80x, 대형 데스크톱 -> 0.86x
    minShortSidePx: 390,
    maxShortSidePx: 920,
    minScale: 0.64,
    maxScale: 0.86,
    multiplier: 1.0
  }),
  standard: Object.freeze({
    id: 'standard',
    label: '표준 시야',
    shortLabel: '표준 시야',
    minShortSidePx: 390,
    maxShortSidePx: 920,
    minScale: 0.76,
    maxScale: 0.98,
    multiplier: 1.0
  })
});

export const SCREEN_READABILITY_SPEC = Object.freeze({
  minNameFontCssPx: 11,
  minCompactNameFontCssPx: 10,
  minSubLabelFontCssPx: 9.5,
  minFloaterFontCssPx: 13,
  minCritFloaterFontCssPx: 18,
  minMissFloaterFontCssPx: 11,
  minHpBarWidthCssPx: 32,
  minBossHpBarWidthCssPx: 54,
  minHpBarHeightCssPx: 4,
  minTargetRingRxCssPx: 18,
  minBossTargetRingRxCssPx: 28,
  minTargetLineWidthCssPx: 2,
  namePillBg: 'rgba(9, 11, 8, 0.78)',
  namePillBorder: 'rgba(242, 201, 76, 0.24)',
  hudClusterCellPx: 44,
  hudStackStepPx: 16,
  maxHudStackShiftPx: 48
});

export function normalizeFovPreset(presetId) {
  const key = typeof presetId === 'string' ? presetId.trim().toLowerCase() : '';
  return key in CAMERA_FOV_PRESETS ? key : DEFAULT_CAMERA_FOV_PRESET;
}

export function loadStoredCameraFovPreset(storage) {
  const st =
    storage !== undefined
      ? storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (!st || typeof st.getItem !== 'function') return DEFAULT_CAMERA_FOV_PRESET;
  try {
    return normalizeFovPreset(st.getItem(CAMERA_FOV_STORAGE_KEY));
  } catch (_) {
    return DEFAULT_CAMERA_FOV_PRESET;
  }
}

export function saveStoredCameraFovPreset(presetId, storage) {
  const norm = normalizeFovPreset(presetId);
  const st =
    storage !== undefined
      ? storage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (!st || typeof st.setItem !== 'function') return false;
  try {
    st.setItem(CAMERA_FOV_STORAGE_KEY, norm);
    return true;
  } catch (_) {
    return false;
  }
}

export function clampDevicePixelRatio(rawDpr = 1, maxDpr = MAX_DEVICE_PIXEL_RATIO) {
  const cap = Math.max(1, Number(maxDpr) || MAX_DEVICE_PIXEL_RATIO);
  const dpr = Number(rawDpr);
  if (!Number.isFinite(dpr) || dpr <= 0) return 1;
  return Math.max(1, Math.min(cap, Number(dpr.toFixed(3))));
}

/**
 * 논리 월드 버퍼 크기(worldWidth, worldHeight)와 중심 오프셋(centerOffsetY)에서
 * 화면에 노출되는 아이소메트릭 가시 타일 반경을 계산한다.
 * - horizontalAxisRadiusTiles: 화면 좌우 가장자리 중앙(sy = cy)까지의 월드 타일 반경
 * - verticalAxisRadiusTiles: 화면 상하 가장자리 중앙(sx = cx)까지의 월드 타일 반경
 * - edgeRadiusTiles: 상·하·좌·우 4개 긴 축/짧은 축 가장자리 중앙 중 최대 월드 타일 반경
 * - maxCornerTileRadius: 화면 4모서리 꼭짓점까지의 최대 월드 타일 반경 (비네팅 영역 포함)
 */
export function computeVisibleTileMetrics({
  worldWidth = 1280,
  worldHeight = 720,
  centerOffsetY = 0,
  tileW = VIEWPORT_TILE_W,
  tileH = VIEWPORT_TILE_H
} = {}) {
  const ww = Math.max(1, Number(worldWidth) || 1280);
  const wh = Math.max(1, Number(worldHeight) || 720);
  const halfTw = tileW * 0.5;
  const halfTh = tileH * 0.5;
  const cyShift = Number(centerOffsetY) || 0;

  const halfIsoX = ww * 0.5;
  const maxHalfIsoY = wh * 0.5 + Math.abs(cyShift);

  // 월드 유클리드 반경: r^2 = wx^2 + wy^2 = 0.5 * ((ix / halfTw)^2 + (iy / halfTh)^2)
  const u = halfIsoX / halfTw; // Δ(wx - wy) from center to left/right edge
  const vCenter = (wh * 0.5) / halfTh; // Δ(wx + wy) without HUD shift
  const vMax = maxHalfIsoY / halfTh; // Δ(wx + wy) to farthest top/bottom edge

  const horizontalRadiusTiles = u / Math.SQRT2;
  const verticalRadiusTiles = vCenter / Math.SQRT2;
  const edgeRadiusTiles = Math.max(horizontalRadiusTiles, vMax / Math.SQRT2);
  const maxCornerTileRadius = Math.sqrt(0.5 * (u * u + vMax * vMax));

  return {
    horizontalSpanTiles: Number((horizontalRadiusTiles * 2).toFixed(3)),
    verticalSpanTiles: Number((verticalRadiusTiles * 2).toFixed(3)),
    horizontalRadiusTiles: Number(horizontalRadiusTiles.toFixed(3)),
    verticalRadiusTiles: Number(verticalRadiusTiles.toFixed(3)),
    edgeRadiusTiles: Number(edgeRadiusTiles.toFixed(3)),
    maxCornerTileRadius: Number(maxCornerTileRadius.toFixed(3))
  };
}

/**
 * 짧은 축(min(cssWidth, cssHeight)) 기반 카메라 스케일 산출 + 12타일 컬링 경계 팝인 보호
 * - 기존(0.78~1.00) 대비 카메라 시점을 상향(zoom < 1, 기본 0.64~0.86)하여 세로·정방형·가로 모두
 *   더 넓은 사냥터 시야를 확보한다.
 * - 긴 축 가장자리 및 4모서리 대각선에서 엔티티 컬링 경계가 화면 안쪽에 드러나 팝인(pop-in)이 보이지 않도록:
 *   1) 최대 가시 반경 상한(MAX_RENDER_CULL_RADIUS_TILES - safeMargin)을 넘는 초광폭 해상도에서는 최소 안전 스케일로 클램프하고,
 *   2) 렌더/원격 보간 컬링 반경(`effectiveRenderCullRadiusTiles`)을 `max(12, ceil(maxCornerTileRadius + safeMargin))`으로
 *      자동 정합하여 화면 내부 어디에서도 엔티티가 허공에서 팝인되지 않도록 보호한다.
 */
export function computeAdaptiveViewport({
  cssWidth = 1280,
  cssHeight = 720,
  dpr = 1,
  fovPreset = DEFAULT_CAMERA_FOV_PRESET,
  topInset = 0,
  bottomInset = 0,
  aoiRadiusTiles = AOI_RADIUS_TILES,
  maxRenderCullRadiusTiles = MAX_RENDER_CULL_RADIUS_TILES,
  aoiSafeMarginTiles = AOI_SAFE_MARGIN_TILES,
  tileW = VIEWPORT_TILE_W,
  tileH = VIEWPORT_TILE_H
} = {}) {
  const w = Math.max(240, Number(cssWidth) || 1280);
  const h = Math.max(200, Number(cssHeight) || 720);
  const clampedDpr = clampDevicePixelRatio(dpr, MAX_DEVICE_PIXEL_RATIO);
  const presetKey = normalizeFovPreset(fovPreset);
  const preset = CAMERA_FOV_PRESETS[presetKey];

  // 1) 뷰포트 짧은 축(min(width, height)) 기준 기본 월드 스케일 산출
  //    세로(390×844) <-> 가로(844×390) 회전 시 짧은 축(390px)이 동일하므로 상하 시야가 확대되어 답답해지지 않음
  const shortSide = Math.min(w, h);
  const longSide = Math.max(w, h);
  const tShort = Math.max(
    0,
    Math.min(
      1,
      (shortSide - preset.minShortSidePx) /
        Math.max(1, preset.maxShortSidePx - preset.minShortSidePx)
    )
  );
  const baseScale =
    (preset.minScale + (preset.maxScale - preset.minScale) * tShort) * preset.multiplier;

  // 2) 초광폭 해상도에서도 최대 가시 코너 반경이 maxVisibleCornerLimit을 넘지 않도록 안전 하한 스케일 클램프
  const safeTop = Math.max(0, Number(topInset) || 0);
  const safeBottom = Math.max(0, Number(bottomInset) || 0);
  const rawCssShift = (safeTop - safeBottom) * 0.5;
  const clampedCssShift = Math.max(-36, Math.min(20, rawCssShift));
  const safeMargin = Math.max(0.5, Number(aoiSafeMarginTiles) || AOI_SAFE_MARGIN_TILES);

  const maxCullCap = Math.max(Number(aoiRadiusTiles) + safeMargin, Number(maxRenderCullRadiusTiles) || MAX_RENDER_CULL_RADIUS_TILES);
  const maxVisibleCornerLimit = maxCullCap - safeMargin;

  const halfTw = tileW * 0.5;
  const halfTh = tileH * 0.5;
  const halfCssX = w * 0.5;
  const maxHalfCssY = h * 0.5 + Math.abs(clampedCssShift);

  const unscaledU = halfCssX / halfTw;
  const unscaledV = maxHalfCssY / halfTh;
  const unscaledCornerRadius = Math.sqrt(0.5 * (unscaledU * unscaledU + unscaledV * unscaledV));
  const minSafeScaleForCullCap = unscaledCornerRadius / maxVisibleCornerLimit;

  const aoiClamped = baseScale < minSafeScaleForCullCap;
  const zoom = Number(Math.max(baseScale, minSafeScaleForCullCap).toFixed(4));

  const canvasWidth = Math.max(240, Math.round(w / zoom));
  const canvasHeight = Math.max(200, Math.round(h / zoom));
  const actualZoomX = w / canvasWidth;
  const actualZoomY = h / canvasHeight;

  const centerOffsetY = Math.round(
    Math.max(-48, Math.min(24, clampedCssShift / zoom))
  );

  const tileMetrics = computeVisibleTileMetrics({
    worldWidth: canvasWidth,
    worldHeight: canvasHeight,
    centerOffsetY,
    tileW,
    tileH
  });

  // 3) 9단계 기본 12타일 AOI와 현재 화면 최외곽 코너 반경 + 여유 마진을 정합하여 화면 안쪽 팝인(pop-in) 완전 차단
  const effectiveRenderCullRadiusTiles = Number(
    Math.min(
      maxCullCap,
      Math.max(
        Number(aoiRadiusTiles),
        Number((tileMetrics.maxCornerTileRadius + safeMargin).toFixed(2))
      )
    ).toFixed(2)
  );

  const orientation = classifyLayoutMode({ width: w, height: h });

  return {
    cssWidth: w,
    cssHeight: h,
    shortSide,
    longSide,
    orientation,
    fovPreset: presetKey,
    dpr: clampedDpr,
    baseScale: Number(baseScale.toFixed(4)),
    minSafeScaleForAoi: Number(minSafeScaleForCullCap.toFixed(4)),
    aoiClamped,
    aoiRadiusTiles: Number(aoiRadiusTiles),
    cullMarginTiles: Number(safeMargin.toFixed(2)),
    maxVisibleCornerLimitTiles: Number(maxVisibleCornerLimit.toFixed(3)),
    effectiveRenderCullRadiusTiles,
    zoom,
    actualZoomX,
    actualZoomY,
    canvasWidth,
    canvasHeight,
    backingWidth: Math.round(w * clampedDpr),
    backingHeight: Math.round(h * clampedDpr),
    centerOffsetY,
    ...tileMetrics
  };
}

/**
 * 화면(CSS) 픽셀 기준 최소 크기를 보장하기 위해 현재 카메라 줌(zoom)에 맞춘
 * 캔버스 논리 픽셀 크기(정수 스냅)를 반환한다.
 * - 카메라가 줌아웃(zoom < 1)되어 월드 엔티티가 작아져도, 화면에 찍히는 실제 CSS 픽셀은
 *   `canvasPx * zoom >= minCssPx` 를 항상 만족한다.
 */
export function resolveReadableCanvasPx(baseWorldPx, zoom = 1, minCssPx = 11, maxCanvasPx = 64) {
  const safeZoom = Math.max(0.25, Number(zoom) || 1);
  const basePx = Math.max(1, Number(baseWorldPx) || 1);
  const floorCanvasPx = Math.ceil(Math.max(1, Number(minCssPx) || 1) / safeZoom);
  return Math.min(maxCanvasPx, Math.max(Math.round(basePx), floorCanvasPx));
}

export function computeReadabilityMetrics(zoom = 1, spec = SCREEN_READABILITY_SPEC) {
  const z = Math.max(0.25, Number(zoom) || 1);
  const nameFontPx = resolveReadableCanvasPx(12, z, spec.minNameFontCssPx, 28);
  const compactNameFontPx = resolveReadableCanvasPx(11, z, spec.minCompactNameFontCssPx, 26);
  const subLabelFontPx = resolveReadableCanvasPx(10, z, spec.minSubLabelFontCssPx, 24);
  const hpBarHeightPx = resolveReadableCanvasPx(4, z, spec.minHpBarHeightCssPx, 12);
  const minHpBarWidthPx = resolveReadableCanvasPx(34, z, spec.minHpBarWidthCssPx, 96);
  const minBossHpBarWidthPx = resolveReadableCanvasPx(56, z, spec.minBossHpBarWidthCssPx, 132);
  const targetRingRxPx = resolveReadableCanvasPx(22, z, spec.minTargetRingRxCssPx, 52);
  const bossTargetRingRxPx = resolveReadableCanvasPx(34, z, spec.minBossTargetRingRxCssPx, 72);
  const targetLineWidthPx = resolveReadableCanvasPx(2.2, z, spec.minTargetLineWidthCssPx, 6);

  return {
    zoom: z,
    nameFontPx,
    compactNameFontPx,
    subLabelFontPx,
    hpBarHeightPx,
    minHpBarWidthPx,
    minBossHpBarWidthPx,
    targetRingRxPx,
    bossTargetRingRxPx,
    targetLineWidthPx,
    effectiveNameCssPx: Number((nameFontPx * z).toFixed(2)),
    effectiveCompactNameCssPx: Number((compactNameFontPx * z).toFixed(2)),
    effectiveHpBarHeightCssPx: Number((hpBarHeightPx * z).toFixed(2)),
    effectiveMinHpBarWidthCssPx: Number((minHpBarWidthPx * z).toFixed(2))
  };
}

export function resolveFloaterCanvasFontPx(baseFontSize, bounceScale = 1, style = 'normal', zoom = 1) {
  const z = Math.max(0.25, Number(zoom) || 1);
  const rawScaled = Math.max(11, Math.round((Number(baseFontSize) || 15) * (Number(bounceScale) || 1)));
  const minCss =
    style === 'crit'
      ? SCREEN_READABILITY_SPEC.minCritFloaterFontCssPx
      : style === 'miss'
        ? SCREEN_READABILITY_SPEC.minMissFloaterFontCssPx
        : SCREEN_READABILITY_SPEC.minFloaterFontCssPx;
  return resolveReadableCanvasPx(rawScaled, z, minCss, 56);
}

/**
 * 다수 엔티티 밀집 시 월드 상단 이름표/체력바 겹침 완화 오프셋 산출기
 * - 중요도가 높은 항목(플레이어/타겟/보스)은 기준 위치를 우선 점유하고,
 *   동일 화면 셀에 겹치는 일반 몬스터/드롭 HUD는 정수 스냅 단위로 상향 분산한다.
 */
export function resolveDenseHudClusterOffsets(entries = [], zoom = 1) {
  const z = Math.max(0.25, Number(zoom) || 1);
  const cellW = Math.max(28, Math.round(SCREEN_READABILITY_SPEC.hudClusterCellPx / z));
  const cellH = Math.max(16, Math.round((SCREEN_READABILITY_SPEC.hudClusterCellPx * 0.48) / z));
  const stepY = Math.max(12, Math.round(SCREEN_READABILITY_SPEC.hudStackStepPx / z));
  const maxShiftY = Math.max(stepY * 2, Math.round(SCREEN_READABILITY_SPEC.maxHudStackShiftPx / z));

  const ordered = entries
    .map((item, index) => ({
      index,
      sx: Math.round(Number(item?.sx) || 0),
      sy: Math.round(Number(item?.sy) || 0),
      priority: Number(item?.priority) || 0
    }))
    .sort((a, b) => b.priority - a.priority || a.sy - b.sy || a.index - b.index);

  const cellCounts = new Map();
  const offsets = new Array(entries.length).fill(0);

  for (let i = 0; i < ordered.length; i += 1) {
    const item = ordered[i];
    const gx = Math.round(item.sx / cellW);
    const gy = Math.round(item.sy / cellH);
    const key = `${gx}:${gy}`;
    const slotCount = cellCounts.get(key) || 0;
    cellCounts.set(key, slotCount + 1);
    const shift = Math.min(maxShiftY, slotCount * stepY);
    offsets[item.index] = shift > 0 ? -Math.round(shift) : 0;
  }

  return offsets;
}

/**
 * 포인터 이벤트(clientX, clientY)를 최신 뷰포트/캔버스 상태 기준 논리 캔버스 좌표(sx, sy)로 변환
 * - Apple iOS/iPadOS 화면 회전 애니메이션 직후 layout rect 가 아직 이전 축(세로↔가로)에 머물러 있을 때
 *   visualViewport 실측 크기로 즉시 보정해 아이소메트릭 X/Y 방향 왜곡을 차단한다.
 */
export function mapClientPointerToCanvas(
  clientX,
  clientY,
  canvasRect,
  canvasWidth,
  canvasHeight,
  visualViewport = null
) {
  const vvW = Number(visualViewport?.width) || 0;
  const vvH = Number(visualViewport?.height) || 0;
  const rawRectW = Number(canvasRect?.width) || 0;
  const rawRectH = Number(canvasRect?.height) || 0;
  const isOrientationMismatch =
    vvW > 0 &&
    vvH > 0 &&
    rawRectW > 0 &&
    rawRectH > 0 &&
    Math.abs(vvW - vvH) > 24 &&
    Math.abs(rawRectW - rawRectH) > 24 &&
    vvW > vvH !== rawRectW > rawRectH;

  const rectLeft = isOrientationMismatch ? Number(visualViewport?.offsetLeft) || 0 : Number(canvasRect?.left) || 0;
  const rectTop = isOrientationMismatch ? Number(visualViewport?.offsetTop) || 0 : Number(canvasRect?.top) || 0;
  const rectW = isOrientationMismatch
    ? vvW
    : rawRectW || vvW || Number(canvasWidth) || 1;
  const rectH = isOrientationMismatch
    ? vvH
    : rawRectH || vvH || Number(canvasHeight) || 1;
  const cw = Math.max(1, Number(canvasWidth) || rectW);
  const ch = Math.max(1, Number(canvasHeight) || rectH);

  const scaleX = rectW > 0 ? cw / rectW : 1;
  const scaleY = rectH > 0 ? ch / rectH : 1;
  return {
    sx: (Number(clientX) - rectLeft) * scaleX,
    sy: (Number(clientY) - rectTop) * scaleY
  };
}

/**
 * 브라우저/모바일 뷰포트의 실측 CSS 크기를 읽는다. (visualViewport 우선 -> canvas rect -> clientWidth/innerWidth 폴백)
 */
export function readLiveViewportMetrics(win = typeof window !== 'undefined' ? window : null, canvasEl = null) {
  const vv = win?.visualViewport;
  const rect =
    canvasEl && typeof canvasEl.getBoundingClientRect === 'function'
      ? canvasEl.getBoundingClientRect()
      : null;
  const vvScale = Number(vv?.scale) || 1;
  const useVv = Boolean(vv && Number(vv.width) > 0 && Number(vv.height) > 0);

  // 브라우저/iOS Safari 에서는 실제 가시 영역인 visualViewport 크기를 최우선 사용하고,
  // window/visualViewport가 없는 순수 목업 캔버스 단위 테스트 환경에서는 canvas.getBoundingClientRect()로 폴백한다.
  const cssWidth =
    (useVv ? Number(vv.width) : 0) ||
    (rect && rect.width > 0 ? rect.width : 0) ||
    Number(win?.document?.documentElement?.clientWidth) ||
    Number(win?.innerWidth) ||
    0;

  const cssHeight =
    (useVv ? Number(vv.height) : 0) ||
    (rect && rect.height > 0 ? rect.height : 0) ||
    Number(win?.document?.documentElement?.clientHeight) ||
    Number(win?.innerHeight) ||
    0;

  const rawDpr = Number(win?.devicePixelRatio) || 1;
  return {
    cssWidth,
    cssHeight,
    dpr: clampDevicePixelRatio(rawDpr, MAX_DEVICE_PIXEL_RATIO),
    scale: vvScale,
    hasVisualViewport: useVv,
    offsetLeft: Number(vv?.offsetLeft) || 0,
    offsetTop: Number(vv?.offsetTop) || 0
  };
}

/**
 * ResizeObserver + window.resize + orientationchange + visualViewport(resize/scroll)
 * 단일 리사이즈 파이프라인 바인더
 */
export function bindUnifiedViewportResize({
  win = typeof window !== 'undefined' ? window : null,
  canvasEl = null,
  ResizeObserverCtor = typeof ResizeObserver !== 'undefined' ? ResizeObserver : null,
  onResize
} = {}) {
  if (typeof onResize !== 'function') {
    return { syncNow: () => null, destroy: () => {} };
  }

  const cleanups = [];
  const syncNow = (reason = 'manual') => {
    const metrics = readLiveViewportMetrics(win, canvasEl);
    return onResize({ ...metrics, reason });
  };

  if (ResizeObserverCtor && canvasEl) {
    try {
      const ro = new ResizeObserverCtor(() => {
        syncNow('resize_observer');
      });
      ro.observe(canvasEl);
      cleanups.push(() => ro.disconnect());
    } catch (_) {}
  }

  if (win && typeof win.addEventListener === 'function') {
    const pendingTimers = new Set();
    const setTimerFn = typeof win.setTimeout === 'function' ? win.setTimeout.bind(win) : setTimeout;
    const clearTimerFn =
      typeof win.clearTimeout === 'function' ? win.clearTimeout.bind(win) : clearTimeout;
    const scheduleDelayedSync = (delayMs, reason) => {
      const tid = setTimerFn(() => {
        pendingTimers.delete(tid);
        syncNow(reason);
      }, delayMs);
      pendingTimers.add(tid);
    };
    cleanups.push(() => {
      for (const tid of pendingTimers) {
        clearTimerFn(tid);
      }
      pendingTimers.clear();
    });

    const onWinResize = () => syncNow('window_resize');
    const onOrientation = () => {
      syncNow('orientationchange');
      // 모바일/iOS 회전 애니메이션(~300ms) 및 주소창 재정착 완료 시점까지 다단계 재동기화
      if (typeof win.requestAnimationFrame === 'function') {
        win.requestAnimationFrame(() => syncNow('orientation_raf'));
      }
      scheduleDelayedSync(120, 'orientation_settle_120ms');
      scheduleDelayedSync(360, 'orientation_settle_360ms');
    };
    const onFocusOut = (e) => {
      const tag = String(e?.target?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        try {
          win.scrollTo?.(0, 0);
        } catch (_) {}
        scheduleDelayedSync(80, 'input_blur_80ms');
        scheduleDelayedSync(300, 'input_blur_300ms');
      }
    };
    win.addEventListener('resize', onWinResize, { passive: true });
    win.addEventListener('orientationchange', onOrientation, { passive: true });
    win.addEventListener('focusout', onFocusOut, { passive: true });
    cleanups.push(() => {
      win.removeEventListener?.('resize', onWinResize);
      win.removeEventListener?.('orientationchange', onOrientation);
      win.removeEventListener?.('focusout', onFocusOut);
    });

    const vv = win.visualViewport;
    if (vv && typeof vv.addEventListener === 'function') {
      const onVvResize = () => syncNow('visual_viewport_resize');
      const onVvScroll = () => syncNow('visual_viewport_scroll');
      vv.addEventListener('resize', onVvResize, { passive: true });
      vv.addEventListener('scroll', onVvScroll, { passive: true });
      cleanups.push(() => {
        vv.removeEventListener?.('resize', onVvResize);
        vv.removeEventListener?.('scroll', onVvScroll);
      });
    }
  }

  return {
    syncNow,
    destroy() {
      while (cleanups.length > 0) {
        const fn = cleanups.pop();
        try {
          fn();
        } catch (_) {}
      }
    }
  };
}

/* ==========================================================================
   Phase C8 — 카메라 마이크로 쉐이크 (HIT_REACTION_CONTRACT.microShake 정합)
   - 치명타(2.5px / 100ms), 스턴·궁극기·보스 예고 장판 피격(4.0px / 150ms)
   - OLED 절전(powerSave) 활성 시 오프셋 0 고정
   ========================================================================== */

export function createCameraMicroShakeState() {
  return {
    ampPx: 0,
    durationSec: 0,
    remainingSec: 0,
    elapsedSec: 0,
    phaseSeed: 0,
    offsetX: 0,
    offsetY: 0
  };
}

export function triggerCameraMicroShake(
  shakeState,
  {
    isCrit = false,
    isStun = false,
    isUltimate = false,
    isBossTelegraph = false,
    ampPx = null,
    durationMs = null,
    powerSave = false
  } = {}
) {
  if (!shakeState || typeof shakeState !== 'object') return null;
  if (powerSave) {
    shakeState.ampPx = 0;
    shakeState.durationSec = 0;
    shakeState.remainingSec = 0;
    shakeState.offsetX = 0;
    shakeState.offsetY = 0;
    return shakeState;
  }

  let targetAmp = 0;
  let targetDurMs = 0;
  if (Number(ampPx) > 0 && Number(durationMs) > 0) {
    targetAmp = Math.min(6, Math.max(0.5, Number(ampPx)));
    targetDurMs = Math.min(400, Math.max(30, Number(durationMs)));
  } else {
    const spec = resolveMicroShakeSpec({
      isCrit,
      isStun,
      isUltimate,
      isBossTelegraph,
      powerSave: false
    });
    if (!spec.active) return shakeState;
    targetAmp = spec.ampPx;
    targetDurMs = spec.durationMs;
  }

  const targetDurSec = targetDurMs / 1000;
  if (targetAmp >= shakeState.ampPx || shakeState.remainingSec <= 0) {
    shakeState.ampPx = targetAmp;
    shakeState.durationSec = Math.max(shakeState.durationSec || 0, targetDurSec);
    shakeState.remainingSec = targetDurSec;
    shakeState.elapsedSec = 0;
    shakeState.phaseSeed = ((shakeState.phaseSeed || 0) + 1) % 16;
  }
  return shakeState;
}

export function stepCameraMicroShake(shakeState, dtRaw = 0, { powerSave = false } = {}) {
  if (!shakeState || typeof shakeState !== 'object') {
    return { active: false, offsetX: 0, offsetY: 0 };
  }
  if (powerSave) {
    shakeState.ampPx = 0;
    shakeState.remainingSec = 0;
    shakeState.offsetX = 0;
    shakeState.offsetY = 0;
    return { active: false, offsetX: 0, offsetY: 0 };
  }

  const dt = Math.max(0, Number(dtRaw) || 0);
  if (!(shakeState.remainingSec > 0) || !(shakeState.ampPx > 0)) {
    shakeState.remainingSec = 0;
    shakeState.ampPx = 0;
    shakeState.offsetX = 0;
    shakeState.offsetY = 0;
    return { active: false, offsetX: 0, offsetY: 0 };
  }

  shakeState.elapsedSec = (shakeState.elapsedSec || 0) + dt;
  shakeState.remainingSec = Math.max(0, shakeState.remainingSec - dt);
  if (shakeState.remainingSec <= 0) {
    shakeState.ampPx = 0;
    shakeState.durationSec = 0;
    shakeState.offsetX = 0;
    shakeState.offsetY = 0;
    return { active: false, offsetX: 0, offsetY: 0 };
  }

  const dur = Math.max(0.03, shakeState.durationSec || HIT_REACTION_CONTRACT.microShake.crit.durationMs / 1000);
  const decay = Math.pow(shakeState.remainingSec / dur, 1.35);
  const mag = shakeState.ampPx * decay;
  const freq = 56;
  const phase = shakeState.elapsedSec * freq + (shakeState.phaseSeed || 0) * 1.17;
  shakeState.offsetX = Number((Math.cos(phase) * mag).toFixed(3));
  shakeState.offsetY = Number((Math.sin(phase * 1.31) * mag * 0.82).toFixed(3));

  return {
    active: true,
    offsetX: shakeState.offsetX,
    offsetY: shakeState.offsetY
  };
}
