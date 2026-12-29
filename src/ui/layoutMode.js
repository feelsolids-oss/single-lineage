/* ==========================================================================
   layoutMode.js - [P-Layout-2] 3모드 적응형 UI 판별·안전영역·2단 공통 모달 규격
   - 뷰포트 비율과 크기에 따라 portrait / square / landscape 결정론적 산출
   - 루트 속성(data-layout-mode, data-low-height, data-modal-layout) 즉시 동기화
   - 가로 저높이(360~480px) 대응 2단 분할 공통 모달 및 최소 44px 터치 규격 상수
   ========================================================================== */

export const LAYOUT_MODES = Object.freeze({
  PORTRAIT: 'portrait',
  SQUARE: 'square',
  LANDSCAPE: 'landscape'
});

export const LAYOUT_THRESHOLDS = Object.freeze({
  squareMinAspect: 0.85,
  squareMaxAspect: 1.22,
  lowHeightMaxPx: 500,
  splitModalMinWidthPx: 560,
  minTouchTargetPx: 44,
  squareMaxDockWidthPx: 560,
  modalMaxHeightDvh: 86
});

export const MODAL_SPLIT_CLASSES = Object.freeze({
  modalHost: 'has-split-layout',
  container: 'modal-split-layout',
  splitState: 'is-split',
  stackedState: 'is-stacked',
  leftPane: 'modal-split-left',
  rightPane: 'modal-split-right'
});

/**
 * 뷰포트 CSS 크기(width, height)를 기반으로 3모드(portrait / square / landscape)를 결정론적으로 판별한다.
 * - portrait : aspect < 0.85 (스마트폰 세로 한 손 조작: 360×740, 390×844 등)
 * - square   : 0.85 <= aspect <= 1.22 (폴더블 펼침·태블릿 준정방형: 768×820, 800×800 등)
 * - landscape: aspect > 1.22 (스마트폰 가로 양손·PC 와이드: 844×390, 915×412, 1280×720 등)
 */
export function classifyLayoutMode({ width = 1280, height = 720 } = {}) {
  const w = Math.max(1, Number(width) || 1280);
  const h = Math.max(1, Number(height) || 720);
  const aspect = w / h;

  if (aspect >= LAYOUT_THRESHOLDS.squareMinAspect && aspect <= LAYOUT_THRESHOLDS.squareMaxAspect) {
    return LAYOUT_MODES.SQUARE;
  }
  return aspect > LAYOUT_THRESHOLDS.squareMaxAspect
    ? LAYOUT_MODES.LANDSCAPE
    : LAYOUT_MODES.PORTRAIT;
}

export const HUD_SCALE_TOKENS_BY_MODE = Object.freeze({
  landscape: Object.freeze({
    orbSizePx: 72,
    minimapSizePx: 116,
    hudScale: 1,
    logVisibleLines: 6,
    compactLog: false
  }),
  landscape_low: Object.freeze({
    orbSizePx: 54,
    minimapSizePx: 90,
    hudScale: 0.88,
    logVisibleLines: 3,
    compactLog: true
  }),
  square: Object.freeze({
    orbSizePx: 60,
    minimapSizePx: 102,
    hudScale: 0.94,
    logVisibleLines: 4,
    compactLog: false
  }),
  portrait: Object.freeze({
    orbSizePx: 48,
    minimapSizePx: 88,
    hudScale: 0.86,
    logVisibleLines: 3,
    compactLog: true
  })
});

export const UI_SCALE_PRESETS = Object.freeze({
  auto: Object.freeze({
    id: 'auto',
    scale: null,
    label: '자동 (모바일 슬림 / PC 표준)',
    shortLabel: '자동'
  }),
  xs: Object.freeze({
    id: 'xs',
    scale: 0.64,
    label: '아주 작게 (64%)',
    shortLabel: '64%'
  }),
  sm: Object.freeze({
    id: 'sm',
    scale: 0.74,
    label: '작게 (74%)',
    shortLabel: '74%'
  }),
  md: Object.freeze({
    id: 'md',
    scale: 0.85,
    label: '보통 (85%)',
    shortLabel: '85%'
  }),
  lg: Object.freeze({
    id: 'lg',
    scale: 1.0,
    label: '크게 (100%)',
    shortLabel: '100%'
  })
});

export const UI_SCALE_PRESET_ORDER = Object.freeze(['auto', 'xs', 'sm', 'md', 'lg']);

export function normalizeUiScalePreset(rawPreset = 'auto') {
  const key = String(rawPreset || 'auto').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(UI_SCALE_PRESETS, key) ? key : 'auto';
}

export function cycleUiScalePreset(currentPreset = 'auto') {
  const cur = normalizeUiScalePreset(currentPreset);
  const idx = UI_SCALE_PRESET_ORDER.indexOf(cur);
  return UI_SCALE_PRESET_ORDER[(idx + 1) % UI_SCALE_PRESET_ORDER.length];
}

/**
 * 뷰포트 상태와 사용자 배율 프리셋을 결합해 실제 HUD 클러스터 스케일(0.64 ~ 1.0)을 산출한다.
 * - 모바일 가로 저높이(<=500px): 기본 0.72 (화면 중앙 사냥터 시야 대폭 확보)
 * - 모바일 세로(portrait): 기본 0.80
 * - 소형 태블릿/폴더블(<=1024px): 기본 0.88
 * - PC 데스크톱(>1024px): 기본 1.00
 */
export function resolveEffectiveUiClusterScale({
  layoutState = null,
  presetId = 'auto'
} = {}) {
  const norm = normalizeUiScalePreset(presetId);
  const preset = UI_SCALE_PRESETS[norm];
  if (preset && typeof preset.scale === 'number') {
    return preset.scale;
  }
  const mode = layoutState?.mode || LAYOUT_MODES.LANDSCAPE;
  const lowHeight = Boolean(layoutState?.lowHeight);
  const width = Number(layoutState?.width) || 1280;

  if (lowHeight) return 0.72;
  if (mode === LAYOUT_MODES.PORTRAIT) return 0.8;
  if (mode === LAYOUT_MODES.SQUARE || width <= 1024) return 0.88;
  return 1;
}

export function resolveHudScaleTokens({ mode = LAYOUT_MODES.LANDSCAPE, lowHeight = false } = {}) {
  if (mode === LAYOUT_MODES.PORTRAIT) {
    return HUD_SCALE_TOKENS_BY_MODE.portrait;
  }
  if (mode === LAYOUT_MODES.SQUARE) {
    return lowHeight ? HUD_SCALE_TOKENS_BY_MODE.landscape_low : HUD_SCALE_TOKENS_BY_MODE.square;
  }
  return lowHeight ? HUD_SCALE_TOKENS_BY_MODE.landscape_low : HUD_SCALE_TOKENS_BY_MODE.landscape;
}

/**
 * 현재 뷰포트에 대한 전체 적응형 UI 상태(3모드, 저높이 여부, 공통 모달 분할 여부, HUD 정책)를 산출한다.
 */
export function resolveAdaptiveLayoutState({ width = 1280, height = 720 } = {}) {
  const w = Math.max(1, Math.round(Number(width) || 1280));
  const h = Math.max(1, Math.round(Number(height) || 720));
  const aspect = Number((w / h).toFixed(4));
  const mode = classifyLayoutMode({ width: w, height: h });
  const lowHeight = h <= LAYOUT_THRESHOLDS.lowHeightMaxPx;
  const isSplitModal =
    mode === LAYOUT_MODES.LANDSCAPE && w >= LAYOUT_THRESHOLDS.splitModalMinWidthPx;
  const modalLayout = isSplitModal ? 'split' : 'stacked';
  const hudTokens = resolveHudScaleTokens({ mode, lowHeight });

  return {
    width: w,
    height: h,
    aspect,
    mode,
    lowHeight,
    modalLayout,
    isSplitModal,
    minTouchTargetPx: LAYOUT_THRESHOLDS.minTouchTargetPx,
    modalMaxHeightCss: `${LAYOUT_THRESHOLDS.modalMaxHeightDvh}dvh`,
    hudTokens,
    orbSizeCss: `${hudTokens.orbSizePx}px`,
    minimapSizeCss: `${hudTokens.minimapSizePx}px`,
    hudScaleCss: String(hudTokens.hudScale),
    dockStrategy:
      mode === LAYOUT_MODES.LANDSCAPE
        ? 'corner-split'
        : mode === LAYOUT_MODES.SQUARE
          ? 'balanced-bounded'
          : 'bottom-thumb-dock'
  };
}

/**
 * 공통 모달 2단 분할 규격 계산기 (Phase 2 상점 키패드 · Phase 3 전용 스킬창 재사용 계약)
 */
export function resolveModalSplitContract({
  width = 1280,
  height = 720,
  supportsSplit = true
} = {}) {
  const layout = resolveAdaptiveLayoutState({ width, height });
  const activeSplit = Boolean(supportsSplit && layout.isSplitModal);
  return {
    mode: layout.mode,
    lowHeight: layout.lowHeight,
    isSplit: activeSplit,
    modalLayout: activeSplit ? 'split' : 'stacked',
    maxModalHeightCss: layout.modalMaxHeightCss,
    containerClass: `${MODAL_SPLIT_CLASSES.container} ${
      activeSplit ? MODAL_SPLIT_CLASSES.splitState : MODAL_SPLIT_CLASSES.stackedState
    }`,
    leftPaneClass: MODAL_SPLIT_CLASSES.leftPane,
    rightPaneClass: MODAL_SPLIT_CLASSES.rightPane,
    independentScroll: activeSplit
  };
}

/**
 * DOM 루트 요소(document.documentElement 및 선택적 HUD 컨테이너)에 data-layout-mode 등 속성을 반영한다.
 * 리로드 없이 회전/리사이즈 즉시 CSS 레이아웃을 전환하며, 실제 상태가 바뀐 경우에만 변경 플래그를 true로 반환한다.
 */
export function applyLayoutModeToRoot(
  rootEl,
  layoutState,
  { hudEl = null, modalBoxEl = null, win = null, uiScalePreset = 'auto' } = {}
) {
  if (!layoutState) return { changed: false, state: null };

  const prevMode = rootEl?.getAttribute?.('data-layout-mode') || '';
  const prevLow = rootEl?.getAttribute?.('data-low-height') || '';
  const prevModal = rootEl?.getAttribute?.('data-modal-layout') || '';

  const nextMode = String(layoutState.mode || LAYOUT_MODES.LANDSCAPE);
  const nextLow = layoutState.lowHeight ? 'true' : 'false';
  const nextModal = String(layoutState.modalLayout || 'stacked');
  const normPreset = normalizeUiScalePreset(uiScalePreset);
  const clusterScale = resolveEffectiveUiClusterScale({
    layoutState,
    presetId: normPreset
  });

  if (rootEl && typeof rootEl.setAttribute === 'function') {
    rootEl.setAttribute('data-layout-mode', nextMode);
    rootEl.setAttribute('data-low-height', nextLow);
    rootEl.setAttribute('data-modal-layout', nextModal);
    rootEl.setAttribute('data-ui-scale-preset', normPreset);
  }
  const tokens = layoutState.hudTokens || resolveHudScaleTokens({
    mode: nextMode,
    lowHeight: Boolean(layoutState.lowHeight)
  });
  if (rootEl?.style && typeof rootEl.style.setProperty === 'function') {
    rootEl.style.setProperty('--orb-size', `${tokens.orbSizePx}px`);
    rootEl.style.setProperty('--minimap-size', `${tokens.minimapSizePx}px`);
    rootEl.style.setProperty('--hud-scale', String(tokens.hudScale));
    rootEl.style.setProperty('--ui-cluster-scale', String(clusterScale));
    rootEl.style.setProperty('--log-visible-lines', String(tokens.logVisibleLines));
  }
  if (hudEl && typeof hudEl.setAttribute === 'function') {
    hudEl.setAttribute('data-layout-mode', nextMode);
    hudEl.setAttribute('data-low-height', nextLow);
  }
  if (modalBoxEl && typeof modalBoxEl.setAttribute === 'function') {
    modalBoxEl.setAttribute('data-modal-layout', nextModal);
  }

  const changed = prevMode !== nextMode || prevLow !== nextLow || prevModal !== nextModal;
  if (changed && win && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    win.dispatchEvent(
      new CustomEvent('valtra-layout-mode-changed', {
        detail: { ...layoutState, prevMode: prevMode || null }
      })
    );
  }
  return { changed, state: layoutState };
}

/**
 * 2단 가로 분할 공통 모달 DOM 스캐폴드 생성기
 * - 좌측(.modal-split-left): 목록/탭 스크롤 영역
 * - 우측(.modal-split-right): 상세 정보·조작 패널
 */
export function createSplitModalContainer(doc, { isSplit = false, extraClass = '' } = {}) {
  if (!doc || typeof doc.createElement !== 'function') return null;
  const wrap = doc.createElement('div');
  const extra = String(extraClass || '').trim();
  wrap.className = `${MODAL_SPLIT_CLASSES.container} ${
    isSplit ? MODAL_SPLIT_CLASSES.splitState : MODAL_SPLIT_CLASSES.stackedState
  }${extra ? ` ${extra}` : ''}`;
  wrap.setAttribute('data-modal-split', 'true');

  const left = doc.createElement('div');
  left.className = MODAL_SPLIT_CLASSES.leftPane;

  const right = doc.createElement('div');
  right.className = MODAL_SPLIT_CLASSES.rightPane;

  wrap.appendChild(left);
  wrap.appendChild(right);
  return { wrap, left, right };
}
