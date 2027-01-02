/* ==========================================================================
   atlasLoader.js - Stage 11 (P11-1) 비동기 스프라이트 시트 캐시 로더 및 무결성 폴백 엔진
   - 중복 로드 원천 차단: 인플라이트(inFlight) Promise 합류 + 완료/폴백 메모리 캐시
   - 에셋 미존재(404)·손상·타임아웃·Node/Vitest(Image 미존재) 환경에서 콘솔 에러 폭주 없이
     즉시 기존 절차적(코드 기반) 플레이스홀더 아틀라스로 폴백(Graceful Fallback)
   - 무보간 정수 픽셀 스냅(imageSmoothingEnabled = false) 드로잉 헬퍼 제공
   ========================================================================== */

import {
  ATLAS_MANIFEST,
  ALL_ATLAS_KEYS,
  getAtlasManifestEntry,
  resolveEntityAtlasKey,
  resolveAtlasAssetUrl,
  computeAtlasActionFrame,
  buildSpriteAtlasImageLayout
} from './atlasManifest.js';

export const ATLAS_LOAD_STATES = Object.freeze({
  UNLOADED: 'UNLOADED',
  LOADING: 'LOADING',
  READY: 'READY',
  FALLBACK: 'FALLBACK'
});

export const ATLAS_FALLBACK_REASONS = Object.freeze({
  NOT_REQUESTED: 'NOT_REQUESTED',
  LOADING_IN_PROGRESS: 'LOADING_IN_PROGRESS',
  UNKNOWN_ATLAS_KEY: 'UNKNOWN_ATLAS_KEY',
  HEADLESS_NO_IMAGE: 'HEADLESS_NO_IMAGE',
  EXTERNAL_DISABLED: 'EXTERNAL_DISABLED',
  ASSET_MISSING_OR_ERROR: 'ASSET_MISSING_OR_ERROR',
  INVALID_DIMENSIONS: 'INVALID_DIMENSIONS',
  LOAD_TIMEOUT: 'LOAD_TIMEOUT'
});

function readImageDimensions(img) {
  if (!img || (typeof img !== 'object' && typeof img !== 'function')) {
    return { width: 0, height: 0 };
  }
  const width = Number(img.naturalWidth ?? img.width ?? 0) || 0;
  const height = Number(img.naturalHeight ?? img.height ?? 0) || 0;
  return { width, height };
}

export const ATLAS_ASSET_CACHE_VERSION = 'tb12';

function appendDomCacheVersion(url) {
  const raw = String(url || '');
  if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
  return raw.includes('?')
    ? `${raw}&v=${ATLAS_ASSET_CACHE_VERSION}`
    : `${raw}?v=${ATLAS_ASSET_CACHE_VERSION}`;
}

function defaultLoadImageWithDom(url, ImageCtor, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let timerId = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timerId) {
        clearTimeout(timerId);
        timerId = null;
      }
      resolve(result);
    };

    try {
      const img = new ImageCtor();
      if ('decoding' in img) {
        img.decoding = 'async';
      }
      img.onload = () => {
        finish({ ok: true, image: img });
      };
      img.onerror = () => {
        finish({ ok: false, reason: ATLAS_FALLBACK_REASONS.ASSET_MISSING_OR_ERROR });
      };
      if (timeoutMs > 0) {
        timerId = setTimeout(() => {
          finish({ ok: false, reason: ATLAS_FALLBACK_REASONS.LOAD_TIMEOUT });
        }, timeoutMs);
        if (timerId && typeof timerId.unref === 'function') {
          timerId.unref();
        }
      }
      img.src = appendDomCacheVersion(url);
    } catch (_) {
      finish({ ok: false, reason: ATLAS_FALLBACK_REASONS.ASSET_MISSING_OR_ERROR });
    }
  });
}

export function createAtlasLoader(options = {}) {
  const manifest = options.manifest || ATLAS_MANIFEST;
  const baseUrl = options.baseUrl ?? null;
  const timeoutMs = Math.max(0, Number(options.timeoutMs ?? 6000));
  const strictSheetSize = options.strictSheetSize !== false;
  const spriteRegistry = options.spriteRegistry || null;
  const onDiagnostic = typeof options.onDiagnostic === 'function' ? options.onDiagnostic : null;
  let externalEnabled = options.externalEnabled !== false;

  const records = new Map();
  const inFlight = new Map();
  let tintScratchCanvas = null;
  let tintScratchCtx = null;
  let totalLoadCalls = 0;
  let cacheHits = 0;
  let networkFetchCount = 0;
  let fallbackCount = 0;

  function emitDiagnostic(event) {
    if (!onDiagnostic) return;
    try {
      onDiagnostic(event);
    } catch (_) {}
  }

  function resolveImageLoaderFn() {
    if (typeof options.loadImage === 'function') {
      return (url) =>
        Promise.resolve()
          .then(() => options.loadImage(url))
          .then((img) => {
            if (!img) {
              return { ok: false, reason: ATLAS_FALLBACK_REASONS.ASSET_MISSING_OR_ERROR };
            }
            if (typeof img === 'object' && 'ok' in img) {
              return img;
            }
            return { ok: true, image: img };
          })
          .catch(() => ({
            ok: false,
            reason: ATLAS_FALLBACK_REASONS.ASSET_MISSING_OR_ERROR
          }));
    }

    const ImageCtor =
      options.Image !== undefined
        ? options.Image
        : typeof Image === 'function'
          ? Image
          : null;
    if (!ImageCtor) return null;
    return (url) => defaultLoadImageWithDom(url, ImageCtor, timeoutMs);
  }

  function getEntry(atlasKey) {
    if (typeof atlasKey !== 'string') return null;
    return manifest.sheets?.[atlasKey.trim()] || getAtlasManifestEntry(atlasKey);
  }

  function getSheetStatus(atlasKey) {
    const cleanKey = String(atlasKey || '').trim();
    const entry = getEntry(cleanKey);
    if (!entry) {
      return {
        atlasKey: cleanKey,
        state: ATLAS_LOAD_STATES.FALLBACK,
        mode: 'fallback',
        ready: false,
        reason: ATLAS_FALLBACK_REASONS.UNKNOWN_ATLAS_KEY,
        url: null,
        attempts: 0,
        fallback: null
      };
    }

    const rec = records.get(cleanKey);
    const url = resolveAtlasAssetUrl(entry.relativePath, baseUrl);
    if (!rec) {
      return {
        atlasKey: cleanKey,
        state: ATLAS_LOAD_STATES.UNLOADED,
        mode: 'fallback',
        ready: false,
        reason: ATLAS_FALLBACK_REASONS.NOT_REQUESTED,
        url,
        attempts: 0,
        fallback: entry.fallback
      };
    }

    return {
      atlasKey: cleanKey,
      state: rec.state,
      mode: rec.state === ATLAS_LOAD_STATES.READY ? 'atlas' : 'fallback',
      ready: rec.state === ATLAS_LOAD_STATES.READY,
      reason: rec.reason || null,
      url: rec.url || url,
      attempts: rec.attempts,
      width: rec.width || 0,
      height: rec.height || 0,
      fallback: entry.fallback
    };
  }

  function resolveRenderSource(entityOrKey, resolveOpts = {}) {
    const atlasKey =
      typeof entityOrKey === 'string' && getEntry(entityOrKey)
        ? entityOrKey.trim()
        : resolveEntityAtlasKey(entityOrKey, resolveOpts);
    const entry = getEntry(atlasKey);
    const rec = records.get(atlasKey);

    if (entry && rec && rec.state === ATLAS_LOAD_STATES.READY && rec.surface) {
      return {
        atlasKey,
        mode: 'atlas',
        ready: true,
        state: ATLAS_LOAD_STATES.READY,
        surface: rec.surface,
        entry,
        fallback: entry.fallback,
        reason: null
      };
    }

    return {
      atlasKey,
      mode: 'fallback',
      ready: false,
      state: rec ? rec.state : ATLAS_LOAD_STATES.UNLOADED,
      surface: null,
      entry: entry || null,
      fallback: entry ? entry.fallback : null,
      reason: rec?.reason || (entry ? ATLAS_FALLBACK_REASONS.NOT_REQUESTED : ATLAS_FALLBACK_REASONS.UNKNOWN_ATLAS_KEY)
    };
  }

  function loadSheet(atlasKey, loadOpts = {}) {
    totalLoadCalls += 1;
    const cleanKey = String(atlasKey || '').trim();
    const entry = getEntry(cleanKey);

    if (!entry) {
      fallbackCount += 1;
      return Promise.resolve({
        ok: false,
        atlasKey: cleanKey,
        state: ATLAS_LOAD_STATES.FALLBACK,
        mode: 'fallback',
        fromCache: false,
        reason: ATLAS_FALLBACK_REASONS.UNKNOWN_ATLAS_KEY,
        fallback: null
      });
    }

    const forceReload = Boolean(loadOpts?.forceReload);
    if (!forceReload) {
      if (inFlight.has(cleanKey)) {
        cacheHits += 1;
        return inFlight.get(cleanKey);
      }
      const cached = records.get(cleanKey);
      if (
        cached &&
        (cached.state === ATLAS_LOAD_STATES.READY || cached.state === ATLAS_LOAD_STATES.FALLBACK)
      ) {
        cacheHits += 1;
        return Promise.resolve({
          ok: cached.state === ATLAS_LOAD_STATES.READY,
          atlasKey: cleanKey,
          state: cached.state,
          mode: cached.state === ATLAS_LOAD_STATES.READY ? 'atlas' : 'fallback',
          fromCache: true,
          reason: cached.reason,
          url: cached.url,
          surface: cached.surface || null,
          fallback: entry.fallback
        });
      }
    }

    const url = resolveAtlasAssetUrl(entry.relativePath, loadOpts?.baseUrl ?? baseUrl);

    if (!externalEnabled && !loadOpts?.ignoreDisabled) {
      const disabledRec = {
        state: ATLAS_LOAD_STATES.FALLBACK,
        reason: ATLAS_FALLBACK_REASONS.EXTERNAL_DISABLED,
        url,
        surface: null,
        width: 0,
        height: 0,
        attempts: records.get(cleanKey)?.attempts || 0
      };
      records.set(cleanKey, disabledRec);
      return Promise.resolve({
        ok: false,
        atlasKey: cleanKey,
        state: ATLAS_LOAD_STATES.FALLBACK,
        mode: 'fallback',
        fromCache: false,
        reason: ATLAS_FALLBACK_REASONS.EXTERNAL_DISABLED,
        url,
        surface: null,
        fallback: entry.fallback
      });
    }

    const loaderFn = resolveImageLoaderFn();
    if (!loaderFn) {
      // Node/Vitest 등 브라우저 Image 미존재 환경: 네트워크 시도 0회로 즉시 결정론적 폴백 확정
      const headlessRec = {
        state: ATLAS_LOAD_STATES.FALLBACK,
        reason: ATLAS_FALLBACK_REASONS.HEADLESS_NO_IMAGE,
        url,
        surface: null,
        width: 0,
        height: 0,
        attempts: 0
      };
      records.set(cleanKey, headlessRec);
      fallbackCount += 1;
      emitDiagnostic({
        type: 'fallback',
        atlasKey: cleanKey,
        reason: ATLAS_FALLBACK_REASONS.HEADLESS_NO_IMAGE,
        url
      });
      return Promise.resolve({
        ok: false,
        atlasKey: cleanKey,
        state: ATLAS_LOAD_STATES.FALLBACK,
        mode: 'fallback',
        fromCache: false,
        reason: ATLAS_FALLBACK_REASONS.HEADLESS_NO_IMAGE,
        url,
        surface: null,
        fallback: entry.fallback
      });
    }

    const prevAttempts = records.get(cleanKey)?.attempts || 0;
    const nextAttempts = prevAttempts + 1;
    networkFetchCount += 1;

    records.set(cleanKey, {
      state: ATLAS_LOAD_STATES.LOADING,
      reason: ATLAS_FALLBACK_REASONS.LOADING_IN_PROGRESS,
      url,
      surface: null,
      width: 0,
      height: 0,
      attempts: nextAttempts
    });

    const promise = loaderFn(url).then((res) => {
      inFlight.delete(cleanKey);

      if (!res || !res.ok || !res.image) {
        const reason = res?.reason || ATLAS_FALLBACK_REASONS.ASSET_MISSING_OR_ERROR;
        records.set(cleanKey, {
          state: ATLAS_LOAD_STATES.FALLBACK,
          reason,
          url,
          surface: null,
          width: 0,
          height: 0,
          attempts: nextAttempts
        });
        fallbackCount += 1;
        emitDiagnostic({ type: 'fallback', atlasKey: cleanKey, reason, url });
        return {
          ok: false,
          atlasKey: cleanKey,
          state: ATLAS_LOAD_STATES.FALLBACK,
          mode: 'fallback',
          fromCache: false,
          reason,
          url,
          surface: null,
          fallback: entry.fallback
        };
      }

      const { width, height } = readImageDimensions(res.image);
      const minW = strictSheetSize ? entry.cellWidth : 1;
      const minH = strictSheetSize ? entry.cellHeight * entry.rows : 1;
      if (width < minW || height < minH) {
        const reason = ATLAS_FALLBACK_REASONS.INVALID_DIMENSIONS;
        records.set(cleanKey, {
          state: ATLAS_LOAD_STATES.FALLBACK,
          reason,
          url,
          surface: null,
          width,
          height,
          attempts: nextAttempts
        });
        fallbackCount += 1;
        emitDiagnostic({ type: 'fallback', atlasKey: cleanKey, reason, url, width, height });
        return {
          ok: false,
          atlasKey: cleanKey,
          state: ATLAS_LOAD_STATES.FALLBACK,
          mode: 'fallback',
          fromCache: false,
          reason,
          url,
          surface: null,
          fallback: entry.fallback
        };
      }

      records.set(cleanKey, {
        state: ATLAS_LOAD_STATES.READY,
        reason: null,
        url,
        surface: res.image,
        width,
        height,
        attempts: nextAttempts
      });

      if (spriteRegistry && typeof spriteRegistry.registerImageAtlas === 'function') {
        const layout = buildSpriteAtlasImageLayout(cleanKey);
        if (layout) {
          spriteRegistry.registerImageAtlas(cleanKey, res.image, layout);
        }
      }

      emitDiagnostic({ type: 'ready', atlasKey: cleanKey, url, width, height });
      return {
        ok: true,
        atlasKey: cleanKey,
        state: ATLAS_LOAD_STATES.READY,
        mode: 'atlas',
        fromCache: false,
        reason: null,
        url,
        surface: res.image,
        fallback: entry.fallback
      };
    });

    inFlight.set(cleanKey, promise);
    return promise;
  }

  function preloadSheets(keys = ALL_ATLAS_KEYS, loadOpts = {}) {
    const list = Array.isArray(keys) ? keys : [];
    return Promise.all(list.map((k) => loadSheet(k, loadOpts))).then((results) => {
      const readyKeys = results.filter((r) => r.ok).map((r) => r.atlasKey);
      const fallbackKeys = results.filter((r) => !r.ok).map((r) => r.atlasKey);
      return {
        total: results.length,
        readyCount: readyKeys.length,
        fallbackCount: fallbackKeys.length,
        readyKeys,
        fallbackKeys,
        results
      };
    });
  }

  function preloadCategory(category, loadOpts = {}) {
    const targetKeys = Object.values(manifest.sheets || {})
      .filter((s) => s.category === category)
      .map((s) => s.atlasKey);
    return preloadSheets(targetKeys, loadOpts);
  }

  function registerLoadedSurface(atlasKey, imageSurface) {
    const cleanKey = String(atlasKey || '').trim();
    const entry = getEntry(cleanKey);
    if (!entry || !imageSurface) return false;
    const { width, height } = readImageDimensions(imageSurface);
    const minW = strictSheetSize ? entry.cellWidth : 1;
    const minH = strictSheetSize ? entry.cellHeight * entry.rows : 1;
    if (width < minW || height < minH) return false;

    records.set(cleanKey, {
      state: ATLAS_LOAD_STATES.READY,
      reason: null,
      url: resolveAtlasAssetUrl(entry.relativePath, baseUrl),
      surface: imageSurface,
      width,
      height,
      attempts: (records.get(cleanKey)?.attempts || 0) + 1
    });

    if (spriteRegistry && typeof spriteRegistry.registerImageAtlas === 'function') {
      const layout = buildSpriteAtlasImageLayout(cleanKey);
      if (layout) {
        spriteRegistry.registerImageAtlas(cleanKey, imageSurface, layout);
      }
    }
    return true;
  }

  function ensureLoaded(entityOrKey, loadOpts = {}) {
    const atlasKey =
      typeof entityOrKey === 'string'
        ? entityOrKey.trim()
        : resolveEntityAtlasKey(entityOrKey);
    if (!atlasKey || !getEntry(atlasKey)) return null;
    if (records.has(atlasKey) || inFlight.has(atlasKey)) {
      return records.get(atlasKey) || null;
    }
    void loadSheet(atlasKey, loadOpts);
    return records.get(atlasKey) || null;
  }

  function getReadySurface(entityOrKey) {
    const source = resolveRenderSource(entityOrKey);
    if (!source.ready || !source.surface || !source.entry) return null;
    return {
      atlasKey: source.atlasKey,
      surface: source.surface,
      entry: source.entry
    };
  }

  function buildTintedFrameCanvas(surface, sx, sy, sw, sh, tintColor) {
    if (typeof document === 'undefined' || typeof document?.createElement !== 'function') {
      return null;
    }
    try {
      if (!tintScratchCanvas) {
        tintScratchCanvas = document.createElement('canvas');
        tintScratchCtx = tintScratchCanvas.getContext('2d');
      }
      if (!tintScratchCtx || typeof tintScratchCtx.drawImage !== 'function') return null;
      if (tintScratchCanvas.width !== sw || tintScratchCanvas.height !== sh) {
        tintScratchCanvas.width = sw;
        tintScratchCanvas.height = sh;
      } else {
        tintScratchCtx.clearRect(0, 0, sw, sh);
      }
      tintScratchCtx.globalCompositeOperation = 'source-over';
      tintScratchCtx.imageSmoothingEnabled = false;
      tintScratchCtx.drawImage(surface, sx, sy, sw, sh, 0, 0, sw, sh);
      tintScratchCtx.globalCompositeOperation = 'source-in';
      tintScratchCtx.fillStyle = tintColor;
      tintScratchCtx.fillRect(0, 0, sw, sh);
      tintScratchCtx.globalCompositeOperation = 'source-over';
      return tintScratchCanvas;
    } catch (_) {
      return null;
    }
  }

  function drawReadyEntityFrame(
    ctx,
    entityOrKey,
    {
      action = 'idle',
      elapsedMs = 0,
      progress = null,
      speedMult = 1,
      direction = 'right',
      dx = 0,
      dy = 0,
      scale = null,
      alpha = null,
      flashAlpha = 0,
      tintColor = '#fff7d6'
    } = {}
  ) {
    if (!ctx || typeof ctx.drawImage !== 'function') return false;
    const source = resolveRenderSource(entityOrKey);
    if (!source.ready || !source.surface || !source.entry) {
      return false;
    }

    const frame = computeAtlasActionFrame({
      atlasKey: source.atlasKey,
      action,
      elapsedMs,
      progress,
      speedMult,
      direction
    });
    if (!frame) return false;

    ctx.imageSmoothingEnabled = false;
    const effScale = Number(scale) > 0 ? Number(scale) : frame.renderScale;
    const dw = Math.max(1, Math.round(frame.sw * effScale));
    const dh = Math.max(1, Math.round(frame.sh * effScale));
    const ax = Math.round((frame.rawAnchorX / frame.sw) * dw);
    const ay = Math.round((frame.anchorY / frame.sh) * dh);
    const snapX = Math.round(Number(dx) || 0);
    const snapY = Math.round(Number(dy) || 0);
    const customAlpha =
      alpha !== null && alpha !== undefined && Number.isFinite(Number(alpha)) && Number(alpha) < 1
        ? Math.max(0, Number(alpha))
        : null;
    const effFlashAlpha =
      Number.isFinite(Number(flashAlpha)) && Number(flashAlpha) > 0.01
        ? Math.min(1, Number(flashAlpha))
        : 0;
    const tintedSurface =
      effFlashAlpha > 0
        ? buildTintedFrameCanvas(source.surface, frame.sx, frame.sy, frame.sw, frame.sh, tintColor)
        : null;

    if (frame.flipX) {
      if (
        typeof ctx.save === 'function' &&
        typeof ctx.translate === 'function' &&
        typeof ctx.scale === 'function' &&
        typeof ctx.restore === 'function'
      ) {
        ctx.save();
        if (customAlpha !== null) ctx.globalAlpha = customAlpha;
        ctx.imageSmoothingEnabled = false;
        ctx.translate(snapX, snapY);
        ctx.scale(-1, 1);
        ctx.drawImage(source.surface, frame.sx, frame.sy, frame.sw, frame.sh, -ax, -ay, dw, dh);
        if (tintedSurface) {
          ctx.globalAlpha = (customAlpha !== null ? customAlpha : 1) * effFlashAlpha;
          ctx.drawImage(tintedSurface, 0, 0, frame.sw, frame.sh, -ax, -ay, dw, dh);
        }
        ctx.restore();
        return true;
      }
      return false;
    }

    if (
      (customAlpha !== null || tintedSurface) &&
      typeof ctx.save === 'function' &&
      typeof ctx.restore === 'function'
    ) {
      ctx.save();
      if (customAlpha !== null) ctx.globalAlpha = customAlpha;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        source.surface,
        frame.sx,
        frame.sy,
        frame.sw,
        frame.sh,
        snapX - ax,
        snapY - ay,
        dw,
        dh
      );
      if (tintedSurface) {
        ctx.globalAlpha = (customAlpha !== null ? customAlpha : 1) * effFlashAlpha;
        ctx.drawImage(
          tintedSurface,
          0,
          0,
          frame.sw,
          frame.sh,
          snapX - ax,
          snapY - ay,
          dw,
          dh
        );
      }
      ctx.restore();
      return true;
    }

    ctx.drawImage(
      source.surface,
      frame.sx,
      frame.sy,
      frame.sw,
      frame.sh,
      snapX - ax,
      snapY - ay,
      dw,
      dh
    );
    return true;
  }

  function invalidateSheet(atlasKey) {
    const cleanKey = String(atlasKey || '').trim();
    inFlight.delete(cleanKey);
    return records.delete(cleanKey);
  }

  function clearCache() {
    inFlight.clear();
    records.clear();
    totalLoadCalls = 0;
    cacheHits = 0;
    networkFetchCount = 0;
    fallbackCount = 0;
  }

  function setExternalEnabled(enabled) {
    externalEnabled = Boolean(enabled);
    return externalEnabled;
  }

  function getCacheStats() {
    let readySheets = 0;
    let fallbackSheets = 0;
    let loadingSheets = 0;
    for (const rec of records.values()) {
      if (rec.state === ATLAS_LOAD_STATES.READY) readySheets += 1;
      else if (rec.state === ATLAS_LOAD_STATES.FALLBACK) fallbackSheets += 1;
      else if (rec.state === ATLAS_LOAD_STATES.LOADING) loadingSheets += 1;
    }
    return {
      registeredManifestSheets: Object.keys(manifest.sheets || {}).length,
      cachedEntries: records.size,
      inFlightCount: inFlight.size,
      readySheets,
      fallbackSheets,
      loadingSheets,
      totalLoadCalls,
      cacheHits,
      networkFetchCount,
      fallbackCount,
      externalEnabled
    };
  }

  return {
    getEntry,
    getSheetStatus,
    resolveRenderSource,
    getReadySurface,
    ensureLoaded,
    loadSheet,
    preloadSheets,
    preloadCategory,
    registerLoadedSurface,
    drawReadyEntityFrame,
    invalidateSheet,
    clearCache,
    setExternalEnabled,
    getCacheStats
  };
}

export const AtlasLoader = createAtlasLoader();
