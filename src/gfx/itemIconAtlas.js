/* ==========================================================================
   itemIconAtlas.js - 트랙 B 고디테일 32x32 통합 아이템·스킬·UI 아이콘 PNG 로더
   - 단일 통합 시트(public/sprites/items/item_icons_atlas.png, 512x320, 16열x10행) 1회 로드
   - 중복 요청 방지(inFlight 합류), 무보간 정수 스냅(imageSmoothingEnabled = false) 드로잉
   - 미로드·오프라인·헤드리스(Vitest Node) 환경에서는 콘솔 에러 없이 즉시 false를 반환해
     기존 VALTRA_PALETTE_32 16x16 절차적 픽셀 아이콘으로 무중단 폴백
   - 비동기 로드 완료 즉시 마운트된 활성 DOM 아이콘 캔버스를 32x32 고디테일로 자동 재렌더링
   ========================================================================== */

import { resolveAtlasAssetUrl } from './atlasManifest.js';

export const ITEM_ICON_CELL_SIZE = 32;
export const ITEM_ICON_COLUMNS = 16;
export const ITEM_ICON_ROWS = 10;
export const ITEM_ICON_SHEET_WIDTH = ITEM_ICON_COLUMNS * ITEM_ICON_CELL_SIZE;
export const ITEM_ICON_SHEET_HEIGHT = ITEM_ICON_ROWS * ITEM_ICON_CELL_SIZE;
export const ITEM_ICON_RELATIVE_PATH = 'sprites/items/item_icons_atlas.png';
export const ITEM_ICON_CACHE_VERSION = 'tb11';

const MAX_TRACKED_LIVE_CANVASES = 320;

function readSurfaceDimensions(img) {
  if (!img || (typeof img !== 'object' && typeof img !== 'function')) {
    return { width: 0, height: 0 };
  }
  const width = Number(img.naturalWidth ?? img.width ?? 0) || 0;
  const height = Number(img.naturalHeight ?? img.height ?? 0) || 0;
  return { width, height };
}

function appendCacheVersion(url) {
  const raw = String(url || '');
  if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
  return raw.includes('?')
    ? `${raw}&v=${ITEM_ICON_CACHE_VERSION}`
    : `${raw}?v=${ITEM_ICON_CACHE_VERSION}`;
}

export function createItemIconAtlas(options = {}) {
  const baseUrl = options.baseUrl ?? null;
  const timeoutMs = Math.max(0, Number(options.timeoutMs ?? 6000));
  let externalEnabled = options.externalEnabled !== false;

  let indexByKey = new Map();
  let resolveKeyFn = (raw) => ({
    resolvedKey: typeof raw === 'string' && raw.trim() ? raw.trim() : 'ui_fallback',
    isFallback: false
  });

  let state = 'UNLOADED'; // UNLOADED | LOADING | READY | FALLBACK
  let surface = null;
  let lastReason = null;
  let inFlightPromise = null;
  let loadAttempts = 0;
  const trackedCanvases = new Map();

  function configureIconCatalog(iconKeys = [], resolver = null) {
    if (Array.isArray(iconKeys)) {
      indexByKey = new Map(iconKeys.map((k, idx) => [String(k), idx]));
    }
    if (typeof resolver === 'function') {
      resolveKeyFn = resolver;
    }
  }

  if (Array.isArray(options.iconKeys)) {
    configureIconCatalog(options.iconKeys, options.resolveKey);
  }

  function getCellRect(rawKey) {
    const resolved = resolveKeyFn(rawKey) || { resolvedKey: 'ui_fallback', isFallback: true };
    const key = resolved.resolvedKey;
    const index = indexByKey.get(key);
    if (index === undefined) return null;
    const col = index % ITEM_ICON_COLUMNS;
    const row = Math.floor(index / ITEM_ICON_COLUMNS);
    return {
      requestedKey: rawKey,
      resolvedKey: key,
      isFallback: Boolean(resolved.isFallback),
      index,
      col,
      row,
      sx: col * ITEM_ICON_CELL_SIZE,
      sy: row * ITEM_ICON_CELL_SIZE,
      sw: ITEM_ICON_CELL_SIZE,
      sh: ITEM_ICON_CELL_SIZE
    };
  }

  function flushTrackedCanvases() {
    if (trackedCanvases.size === 0) return 0;
    let upgraded = 0;
    for (const [cvs, redraw] of Array.from(trackedCanvases.entries())) {
      if (!cvs || cvs.isConnected === false) {
        trackedCanvases.delete(cvs);
        continue;
      }
      try {
        redraw();
        upgraded += 1;
      } catch (_) {
        trackedCanvases.delete(cvs);
      }
    }
    return upgraded;
  }

  function trackLiveCanvas(canvasEl, redrawFn) {
    if (!canvasEl || typeof redrawFn !== 'function') return;
    if (trackedCanvases.has(canvasEl)) {
      trackedCanvases.delete(canvasEl);
    } else if (trackedCanvases.size >= MAX_TRACKED_LIVE_CANVASES) {
      for (const [oldCvs] of trackedCanvases) {
        trackedCanvases.delete(oldCvs);
        if (trackedCanvases.size < MAX_TRACKED_LIVE_CANVASES) break;
      }
    }
    trackedCanvases.set(canvasEl, redrawFn);
  }

  function registerLoadedSurface(imgSurface) {
    const dims = readSurfaceDimensions(imgSurface);
    if (dims.width < ITEM_ICON_SHEET_WIDTH || dims.height < ITEM_ICON_SHEET_HEIGHT) {
      state = 'FALLBACK';
      surface = null;
      lastReason = 'INVALID_DIMENSIONS';
      return false;
    }
    surface = imgSurface;
    state = 'READY';
    lastReason = null;
    inFlightPromise = null;
    flushTrackedCanvases();
    return true;
  }

  function resolveDomImageLoader() {
    if (typeof options.loadImage === 'function') {
      return options.loadImage;
    }
    const ImageCtor =
      options.Image !== undefined
        ? options.Image
        : typeof Image === 'function'
          ? Image
          : null;
    if (!ImageCtor) return null;

    return (url) =>
      new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const finish = (res) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve(res);
        };
        try {
          const img = new ImageCtor();
          if ('decoding' in img) img.decoding = 'async';
          img.onload = () => finish({ ok: true, image: img });
          img.onerror = () => finish({ ok: false, reason: 'ASSET_MISSING_OR_ERROR' });
          if (timeoutMs > 0) {
            timer = setTimeout(() => finish({ ok: false, reason: 'LOAD_TIMEOUT' }), timeoutMs);
            if (timer && typeof timer.unref === 'function') timer.unref();
          }
          img.src = appendCacheVersion(url);
        } catch (_) {
          finish({ ok: false, reason: 'ASSET_MISSING_OR_ERROR' });
        }
      });
  }

  function loadSheet(loadOpts = {}) {
    const forceReload = Boolean(loadOpts?.forceReload);
    if (!forceReload) {
      if (inFlightPromise) return inFlightPromise;
      if (state === 'READY' || state === 'FALLBACK') {
        return Promise.resolve({
          ok: state === 'READY',
          state,
          mode: state === 'READY' ? 'external' : 'procedural',
          surface,
          reason: lastReason,
          fromCache: true
        });
      }
    }

    if (!externalEnabled) {
      state = 'FALLBACK';
      surface = null;
      lastReason = 'EXTERNAL_DISABLED';
      return Promise.resolve({
        ok: false,
        state,
        mode: 'procedural',
        surface: null,
        reason: lastReason,
        fromCache: false
      });
    }

    const loaderFn = resolveDomImageLoader();
    if (!loaderFn) {
      state = 'FALLBACK';
      surface = null;
      lastReason = 'HEADLESS_NO_IMAGE';
      return Promise.resolve({
        ok: false,
        state,
        mode: 'procedural',
        surface: null,
        reason: lastReason,
        fromCache: false
      });
    }

    state = 'LOADING';
    loadAttempts += 1;
    const url = resolveAtlasAssetUrl(ITEM_ICON_RELATIVE_PATH, loadOpts?.baseUrl ?? baseUrl);

    const p = Promise.resolve()
      .then(() => loaderFn(url))
      .then((res) => {
        inFlightPromise = null;
        const img = res && typeof res === 'object' && 'ok' in res ? (res.ok ? res.image : null) : res;
        if (!img) {
          state = 'FALLBACK';
          surface = null;
          lastReason = (res && res.reason) || 'ASSET_MISSING_OR_ERROR';
          return { ok: false, state, mode: 'procedural', surface: null, reason: lastReason };
        }
        const ok = registerLoadedSurface(img);
        return {
          ok,
          state,
          mode: ok ? 'external' : 'procedural',
          surface: ok ? surface : null,
          reason: lastReason
        };
      })
      .catch(() => {
        inFlightPromise = null;
        state = 'FALLBACK';
        surface = null;
        lastReason = 'ASSET_MISSING_OR_ERROR';
        return { ok: false, state, mode: 'procedural', surface: null, reason: lastReason };
      });

    inFlightPromise = p;
    return p;
  }

  function ensureLoaded() {
    if (state === 'UNLOADED') {
      loadSheet();
    }
    return state === 'READY';
  }

  function drawReadyIcon(ctx, rawKey, dx = 0, dy = 0, destWidth = ITEM_ICON_CELL_SIZE, destHeight = destWidth) {
    if (!ctx || typeof ctx.drawImage !== 'function') return false;
    if (state === 'UNLOADED') {
      ensureLoaded();
    }
    if (state !== 'READY' || !surface) return false;

    const rect = getCellRect(rawKey);
    if (!rect) return false;

    const snapX = Math.round(Number(dx) || 0);
    const snapY = Math.round(Number(dy) || 0);
    const dw = Math.max(8, Math.round(Number(destWidth) || ITEM_ICON_CELL_SIZE));
    const dh = Math.max(8, Math.round(Number(destHeight) || dw));

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(surface, rect.sx, rect.sy, rect.sw, rect.sh, snapX, snapY, dw, dh);
    return true;
  }

  function isReady() {
    return state === 'READY' && Boolean(surface);
  }

  function getStatus() {
    return {
      state,
      ready: isReady(),
      mode: isReady() ? 'external' : 'procedural',
      reason: lastReason,
      attempts: loadAttempts,
      iconCount: indexByKey.size,
      trackedCanvases: trackedCanvases.size,
      sheetWidth: ITEM_ICON_SHEET_WIDTH,
      sheetHeight: ITEM_ICON_SHEET_HEIGHT,
      cellSize: ITEM_ICON_CELL_SIZE
    };
  }

  function setExternalEnabled(enabled) {
    externalEnabled = Boolean(enabled);
    if (!externalEnabled) {
      surface = null;
      state = 'FALLBACK';
      lastReason = 'EXTERNAL_DISABLED';
    } else if (state === 'FALLBACK' && lastReason === 'EXTERNAL_DISABLED') {
      state = 'UNLOADED';
      lastReason = null;
    }
  }

  function clearCache() {
    state = 'UNLOADED';
    surface = null;
    lastReason = null;
    inFlightPromise = null;
    loadAttempts = 0;
    trackedCanvases.clear();
  }

  return {
    configureIconCatalog,
    getCellRect,
    trackLiveCanvas,
    registerLoadedSurface,
    loadSheet,
    ensureLoaded,
    drawReadyIcon,
    isReady,
    getStatus,
    setExternalEnabled,
    clearCache
  };
}

export const ItemIconAtlas = createItemIconAtlas();
