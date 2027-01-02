/* ==========================================================================
   renderer.js - 2.5D 아이소메트릭 캔버스 렌더링 파이프라인 및 미니맵/카메라 모듈
   - 좌표 투영(월드 <-> 아이소메트릭/스크린), 화면 흔들림·플래시, Y-깊이정렬 드로잉
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { SpriteBank } from '../render/spriteBank.js';
import {
  RemotePlayers,
  resolveAlignmentNameplatePalette,
  drawChaosBountyPixelEmblem,
  drawSanctuaryHolderPixelEmblem
} from './remotePlayers.js';
import { AOI_RADIUS_TILES, isWithinAoiRadius } from '../net/netConfig.js';
import {
  WIZARD_BASIC_SPLASH_HALF_TILES,
  DEFAULT_DAY_WORLD_CLOCK,
  computeNightUndeadFrenzy,
  HIT_REACTION_CONTRACT,
  resolveAttackMotionPhase,
  computeVisualHitReaction,
  resolvePresenceCompanionId,
  resolveSanctuaryWarClock,
  normalizeSanctuaryAltar,
  isWithinSanctuaryAltar,
  isValidTacticalFormId,
  resolveVisualTacticalFormId
} from '../core/rules.js';
import { PowerSaveManager } from '../core/powerSave.js';
import { resolveTranscendenceRank } from '../core/ancientRelicAwakening.js';
import {
  drawCompanionSmart,
  drawProceduralCompanion,
  drawCompanionAssistEffect
} from '../ui/companionSprites.js';
import {
  resolveMotionRenderDescriptor,
  drawMotionCueOverlay
} from '../gfx/motionRenderer.js';
import { VALTRA_PALETTE_BY_KEY } from '../ui/palette.js';
import { SpriteAtlas, resolveDropAtlasSpriteId } from '../ui/spriteAtlas.js';
import { resolveCharacterSpriteState } from '../ui/classSprites.js';
import {
  drawMonsterSprite,
  getOrBakeMonsterAtlas,
  resolveMonsterArchetype
} from '../ui/monsterSprites.js';
import {
  computeHitVisualOffset,
  createCombatFxManager,
  getOrBakeCombatFxAtlas
} from '../gfx/combatFx.js';
import { AtlasLoader } from '../gfx/atlasLoader.js';
import { ItemIconAtlas } from '../gfx/itemIconAtlas.js';
import { WorldTerrainAtlas } from '../gfx/worldTerrainAtlas.js';
import {
  drawLootDropBurstGroundEffect,
  drawLootPillarEffect,
  drawWeaponBladeAura
} from '../gfx/lootAndAuraFx.js';
import {
  drawBossTelegraphDarkFantasy,
  drawBossPatternBurstDarkFantasy,
  drawSkillGroundAndPillarEffect,
  drawMeteorFallDarkFantasy,
  drawSkillProjectileDarkFantasy,
  drawActiveSkillBuffAuras
} from '../gfx/skillAndBossVfx.js';
import { resolveEntityAtlasKey } from '../gfx/atlasManifest.js';
import {
  resolveActorAtlasKey,
  createAtlasMotionTracker,
  buildFrameRequest,
  drawActorAtlasFrame
} from '../gfx/atlasDrawPipeline.js';
import {
  CAMERA_FOV_PRESETS,
  DEFAULT_CAMERA_FOV_PRESET,
  SCREEN_READABILITY_SPEC,
  bindUnifiedViewportResize,
  computeAdaptiveViewport,
  computeReadabilityMetrics,
  loadStoredCameraFovPreset,
  normalizeFovPreset,
  readLiveViewportMetrics,
  resolveDenseHudClusterOffsets,
  resolveFloaterCanvasFontPx,
  saveStoredCameraFovPreset,
  createCameraMicroShakeState,
  triggerCameraMicroShake,
  stepCameraMicroShake
} from './viewportCamera.js';

export const TILE_W = 84;
export const TILE_H = 42;
export const MINIMAP_THROTTLE_MS = 100;

export function resolveWorldAmbientLightingSpec(
  phaseId = 'day',
  mapType = 'field',
  isSafeZone = false
) {
  const normPhase = String(phaseId || 'day').trim().toLowerCase();
  const normType = String(mapType || 'field').trim().toLowerCase();
  const isDungeon = normType === 'dungeon';

  if (isDungeon || normPhase === 'night') {
    return Object.freeze({
      mode: isDungeon ? 'dungeon' : 'night',
      tintPrimaryKey: 'cloth_indigo',
      tintPrimaryAlpha: isDungeon ? 0.28 : 0.24,
      tintSecondaryKey: 'abyss_void',
      tintSecondaryAlpha: isDungeon ? 0.24 : 0.18,
      vignetteKey: 'abyss_void',
      vignetteAlpha: 0.32,
      needsWarmHalo: true,
      haloIntensity: isSafeZone ? 0.85 : 1.0
    });
  }

  if (normPhase === 'dusk') {
    return Object.freeze({
      mode: 'dusk',
      tintPrimaryKey: 'flame_amber',
      tintPrimaryAlpha: 0.12,
      tintSecondaryKey: 'blood_crimson',
      tintSecondaryAlpha: 0.09,
      vignetteKey: 'shadow_obsidian',
      vignetteAlpha: 0.22,
      needsWarmHalo: true,
      haloIntensity: 0.58
    });
  }

  if (normPhase === 'dawn') {
    return Object.freeze({
      mode: 'dawn',
      tintPrimaryKey: 'cloth_indigo',
      tintPrimaryAlpha: 0.1,
      tintSecondaryKey: 'gold_legend',
      tintSecondaryAlpha: 0.05,
      vignetteKey: 'shadow_obsidian',
      vignetteAlpha: 0.18,
      needsWarmHalo: true,
      haloIntensity: 0.42
    });
  }

  // day (기본 선명 채도 + 외곽 얕은 다크 비네팅 0.14)
  return Object.freeze({
    mode: 'day',
    tintPrimaryKey: 'abyss_void',
    tintPrimaryAlpha: 0,
    tintSecondaryKey: 'abyss_void',
    tintSecondaryAlpha: 0,
    vignetteKey: isSafeZone ? 'shadow_obsidian' : 'abyss_void',
    vignetteAlpha: 0.14,
    needsWarmHalo: false,
    haloIntensity: 0
  });
}

export function normalizeMinimapCoord({
  wx = 0,
  wy = 0,
  mapWidth = 32,
  mapHeight = 32,
  canvasSize = 124,
  padding = 7
} = {}) {
  const safeW = Math.max(1, Number(mapWidth) || 32);
  const safeH = Math.max(1, Number(mapHeight) || 32);
  const size = Math.max(24, Number(canvasSize) || 124);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const maxR = Math.max(4, cx - Math.max(2, Number(padding) || 7));

  const nx = Math.max(0, Math.min(1, Number(wx) / safeW));
  const ny = Math.max(0, Math.min(1, Number(wy) / safeH));
  let px = padding + nx * (size - padding * 2);
  let py = padding + ny * (size - padding * 2);

  const dx = px - cx;
  const dy = py - cy;
  const dist = Math.hypot(dx, dy);
  const clamped = dist > maxR;
  if (clamped && dist > 1e-5) {
    const ratio = maxR / dist;
    px = cx + dx * ratio;
    py = cy + dy * ratio;
  }

  return {
    nx: Number(nx.toFixed(4)),
    ny: Number(ny.toFixed(4)),
    x: Number(px.toFixed(2)),
    y: Number(py.toFixed(2)),
    radiusLimit: maxR,
    clamped
  };
}

const PALETTE_RGB_CACHE = Object.freeze(
  Object.fromEntries(
    Object.entries(VALTRA_PALETTE_BY_KEY).map(([key, hex]) => {
      const clean = String(hex || '#000000').replace('#', '');
      const num = Number.parseInt(clean, 16) || 0;
      return [key, Object.freeze([(num >> 16) & 255, (num >> 8) & 255, num & 255])];
    })
  )
);

export function paletteKeyToRgba(paletteKey, alpha = 1) {
  const rgb = PALETTE_RGB_CACHE[paletteKey] || PALETTE_RGB_CACHE.abyss_void;
  const clampedAlpha = Math.max(0, Math.min(1, Number(alpha) || 0));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Number(clampedAlpha.toFixed(4))})`;
}

export function computeViewportLayout({
  cssWidth = 1280,
  cssHeight = 720,
  dpr = 1,
  fovPreset = DEFAULT_CAMERA_FOV_PRESET,
  topInset = 0,
  bottomInset = 0
} = {}) {
  return computeAdaptiveViewport({
    cssWidth,
    cssHeight,
    dpr,
    fovPreset,
    topInset,
    bottomInset,
    tileW: TILE_W,
    tileH: TILE_H
  });
}

export function createRendererDomain(ctx = {}) {
  const state = ctx.state || {};
  const actions = ctx.actions || {};

  if (state.canvas === undefined) state.canvas = null;
  if (state.ctx === undefined) state.ctx = null;
  if (state.minimapCanvas === undefined) state.minimapCanvas = null;
  if (state.minimapCtx === undefined) state.minimapCtx = null;
  if (state.worldTime === undefined) state.worldTime = 0;
  if (!state.camera) {
    state.camera = {
      isoX: 0,
      isoY: 0,
      shakeTime: 0,
      shakeDuration: 0,
      shakeIntensity: 0,
      offsetX: 0,
      offsetY: 0,
      centerOffsetY: 0,
      zoom: 1,
      dpr: 1,
      fovPreset: loadStoredCameraFovPreset(),
      flashColor: null,
      flashAlpha: 0,
      microShake: createCameraMicroShakeState()
    };
  } else {
    if (!state.camera.fovPreset) {
      state.camera.fovPreset = loadStoredCameraFovPreset();
    }
    if (!state.camera.microShake) {
      state.camera.microShake = createCameraMicroShakeState();
    }
  }
  if (!state.hudInsets) {
    state.hudInsets = { top: 0, bottom: 0 };
  }

  let viewportResizeBinding = null;

  let prevPlayerRenderTrack = {
    mapId: '',
    x: NaN,
    y: NaN,
    facing: 'right'
  };
  let trackedMonsterMapId = '';
  const liveMonstersLastFrame = new Map();
  const dyingMonsterFades = new Map();
  const combatFx = createCombatFxManager();
  const atlasMotionTracker = createAtlasMotionTracker();
  let nightMaskSurface = null;
  let nightMaskCtx = null;
  let minimapStaticCache = {
    mapId: '',
    width: 0,
    height: 0,
    surface: null
  };
  let lastMinimapDrawAtMs = -Infinity;

  function worldToIso(wx, wy) {
    return {
      ix: (wx - wy) * (TILE_W * 0.5),
      iy: (wx + wy) * (TILE_H * 0.5)
    };
  }

  function worldToScreen(wx, wy) {
    const { ix, iy } = worldToIso(wx, wy);
    const cw = state.canvas ? state.canvas.width : 1280;
    const ch = state.canvas ? state.canvas.height : 720;
    const cy = ch * 0.5 + (state.camera.centerOffsetY || 0);
    return {
      sx: cw * 0.5 + (ix - state.camera.isoX) + state.camera.offsetX,
      sy: cy + (iy - state.camera.isoY) + state.camera.offsetY,
      iy
    };
  }

  function screenToWorld(sx, sy) {
    const cw = state.canvas ? state.canvas.width : 1280;
    const ch = state.canvas ? state.canvas.height : 720;
    const cy = ch * 0.5 + (state.camera.centerOffsetY || 0);
    const relX = sx - cw * 0.5 - (state.camera.offsetX || 0) + state.camera.isoX;
    const relY = sy - cy - (state.camera.offsetY || 0) + state.camera.isoY;
    const halfW = TILE_W * 0.5;
    const halfH = TILE_H * 0.5;
    const wx = (relY / halfH + relX / halfW) * 0.5;
    const wy = (relY / halfH - relX / halfW) * 0.5;
    return { wx, wy };
  }

  function triggerShake(intensity = 6, duration = 0.18) {
    if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return;
    state.camera.shakeIntensity = Math.max(state.camera.shakeIntensity, intensity);
    state.camera.shakeDuration = Math.max(state.camera.shakeDuration, duration);
    state.camera.shakeTime = state.camera.shakeDuration;
  }

  function triggerMicroShake(triggerOpts = {}) {
    const isPs = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());
    if (!state.camera.microShake) {
      state.camera.microShake = createCameraMicroShakeState();
    }
    return triggerCameraMicroShake(state.camera.microShake, {
      ...triggerOpts,
      powerSave: isPs
    });
  }

  function emitSignatureVfx(eventSpec = {}) {
    const isPs = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());
    combatFx.setPowerSave(isPs);
    if (isPs) {
      return { spawned: 0, skipped: true, skippedByPowerSave: true };
    }
    const aoiOrigin =
      state.player && Number.isFinite(Number(state.player.x)) && Number.isFinite(Number(state.player.y))
        ? state.player
        : undefined;
    const activeRadius = Math.max(
      AOI_RADIUS_TILES,
      Number(state.camera?.cullRadiusTiles) || AOI_RADIUS_TILES
    );
    return combatFx.spawnClassSignatureVfx({
      ...eventSpec,
      aoiOrigin,
      aoiRadius: activeRadius,
      powerSave: false
    });
  }

  function triggerScreenFlash(color = 'rgba(255, 215, 90, 1)', alpha = 0.32) {
    state.camera.flashColor = color;
    state.camera.flashAlpha = alpha;
  }

  function applyCrispPixelContext(targetCtx) {
    if (!targetCtx) return;
    targetCtx.imageSmoothingEnabled = false;
    if ('webkitImageSmoothingEnabled' in targetCtx) {
      targetCtx.webkitImageSmoothingEnabled = false;
    }
    if ('mozImageSmoothingEnabled' in targetCtx) {
      targetCtx.mozImageSmoothingEnabled = false;
    }
  }

  function canUseOffscreenDomCanvas() {
    if (typeof document === 'undefined' || typeof document?.createElement !== 'function') {
      return false;
    }
    try {
      const probe = document.createElement('canvas');
      const pCtx = probe && typeof probe.getContext === 'function' ? probe.getContext('2d') : null;
      return Boolean(pCtx && typeof pCtx.fillRect === 'function');
    } catch (_) {
      return false;
    }
  }

  function drawAtlasSprite(spriteId, animState = 'idle', frameIndex = 0, sx = 0, sy = 0, options = {}) {
    const gCtx = state.ctx;
    if (!gCtx || !spriteId) return false;
    applyCrispPixelContext(gCtx);
    const atlas = options.atlas || SpriteAtlas;
    return atlas.drawSpriteFrame(
      gCtx,
      spriteId,
      animState,
      frameIndex,
      Math.round(sx),
      Math.round(sy),
      options
    );
  }

  function applyViewportLayout(metrics = null) {
    if (!state.canvas) return null;
    const live =
      metrics && Number(metrics.cssWidth) > 0 && Number(metrics.cssHeight) > 0
        ? metrics
        : readLiveViewportMetrics(typeof window !== 'undefined' ? window : null, state.canvas);
    const layout = computeViewportLayout({
      cssWidth: live.cssWidth,
      cssHeight: live.cssHeight,
      dpr: live.dpr,
      fovPreset: state.camera?.fovPreset || DEFAULT_CAMERA_FOV_PRESET,
      topInset: state.hudInsets?.top || 0,
      bottomInset: state.hudInsets?.bottom || 0
    });
    if (state.canvas.width !== layout.canvasWidth) {
      state.canvas.width = layout.canvasWidth;
    }
    if (state.canvas.height !== layout.canvasHeight) {
      state.canvas.height = layout.canvasHeight;
    }
    // Apple iOS/iPadOS Safari & PWA: 실제 DOM 캔버스 CSS 박스를 visualViewport 가시 영역과 1:1 일치시켜
    // 100dvw/100dvh 회전 지연이나 상하 주소창/키보드 이동으로 인한 터치 역투영 축 왜곡을 방지한다.
    if (state.canvas.style && typeof state.canvas.style === 'object' && live.cssWidth > 0 && live.cssHeight > 0) {
      const targetCssW = `${Math.round(live.cssWidth)}px`;
      const targetCssH = `${Math.round(live.cssHeight)}px`;
      if (state.canvas.style.width !== targetCssW) {
        state.canvas.style.width = targetCssW;
      }
      if (state.canvas.style.height !== targetCssH) {
        state.canvas.style.height = targetCssH;
      }
      const vvScale = Number(live.scale) || 1;
      const offX = vvScale <= 1.02 ? Number(live.offsetLeft) || 0 : 0;
      const offY = vvScale <= 1.02 ? Number(live.offsetTop) || 0 : 0;
      const nextTransform =
        Math.abs(offX) > 0.5 || Math.abs(offY) > 0.5
          ? `translate3d(${Math.round(offX)}px, ${Math.round(offY)}px, 0)`
          : '';
      if ((state.canvas.style.transform || '') !== nextTransform) {
        state.canvas.style.transform = nextTransform;
      }
    }
    state.camera.zoom = layout.zoom;
    state.camera.dpr = layout.dpr;
    state.camera.centerOffsetY = layout.centerOffsetY;
    state.camera.cullRadiusTiles = layout.effectiveRenderCullRadiusTiles;
    state.viewportLayout = layout;
    applyCrispPixelContext(state.ctx);
    return layout;
  }

  function syncViewportNow(reason = 'manual') {
    if (viewportResizeBinding) {
      return viewportResizeBinding.syncNow(reason);
    }
    return null;
  }

  function getCameraFovPreset() {
    return normalizeFovPreset(state.camera?.fovPreset);
  }

  function setCameraFovPreset(nextPreset, { persist = true } = {}) {
    const norm = normalizeFovPreset(nextPreset);
    if (!state.camera) state.camera = { zoom: 1, centerOffsetY: 0 };
    state.camera.fovPreset = norm;
    if (persist) {
      saveStoredCameraFovPreset(norm);
    }
    applyViewportLayout();
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('valtra-camera-fov-changed', {
          detail: {
            preset: norm,
            label: CAMERA_FOV_PRESETS[norm]?.label || norm,
            zoom: state.camera.zoom
          }
        })
      );
    }
    return norm;
  }

  function toggleCameraFovPreset() {
    const cur = getCameraFovPreset();
    return setCameraFovPreset(cur === 'wide' ? 'standard' : 'wide');
  }

  function initCanvas() {
    if (typeof document === 'undefined') return;
    const canvasEl = document.getElementById?.('gameCanvas');
    if (!canvasEl) return;
    state.canvas = canvasEl;
    state.ctx = canvasEl.getContext('2d');
    state.minimapCanvas = document.getElementById?.('minimapCanvas') || null;
    state.minimapCtx = state.minimapCanvas ? state.minimapCanvas.getContext('2d') : null;
    applyCrispPixelContext(state.ctx);
    applyCrispPixelContext(state.minimapCtx);

    if (viewportResizeBinding) {
      viewportResizeBinding.destroy();
      viewportResizeBinding = null;
    }

    viewportResizeBinding = bindUnifiedViewportResize({
      win: typeof window !== 'undefined' ? window : null,
      canvasEl,
      onResize: (liveMetrics) => applyViewportLayout(liveMetrics)
    });

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('valtra-hud-insets', (e) => {
        if (e?.detail) {
          state.hudInsets = {
            top: Number(e.detail.top) || 0,
            bottom: Number(e.detail.bottom) || 0
          };
          syncViewportNow('hud_insets');
        }
      });
    }
    syncViewportNow('init');

    actions.bindInputEvents?.();
  }

  function ensureDisplayReady() {
    if (typeof document === 'undefined') return;
    if (typeof document.createElement === 'function') {
      if (canUseOffscreenDomCanvas()) {
        SpriteBank.init();
      }
      SpriteAtlas.prebakeAll();
      getOrBakeMonsterAtlas();
      getOrBakeCombatFxAtlas();
      ItemIconAtlas.ensureLoaded?.();
      WorldTerrainAtlas.ensureLoaded?.();
    }
    if (!state.canvas) {
      initCanvas();
    }
  }

  function updateCamera(dt) {
    const player = state.player;
    if (!player) return;
    const camera = state.camera;
    const targetIso = worldToIso(player.x, player.y);
    const lerp = Math.min(1, dt * 8.5);
    camera.isoX += (targetIso.ix - camera.isoX) * lerp;
    camera.isoY += (targetIso.iy - camera.isoY) * lerp;

    const isPs = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());
    if (!camera.microShake) {
      camera.microShake = createCameraMicroShakeState();
    }
    const micro = stepCameraMicroShake(camera.microShake, dt, { powerSave: isPs });

    if (isPs) {
      camera.shakeTime = 0;
      camera.shakeIntensity = 0;
      camera.offsetX = 0;
      camera.offsetY = 0;
      camera.flashAlpha = 0;
      return;
    }

    let baseOffX = 0;
    let baseOffY = 0;
    if (camera.shakeTime > 0) {
      camera.shakeTime = Math.max(0, camera.shakeTime - dt);
      const ratio = camera.shakeTime / (camera.shakeDuration || 0.1);
      const mag = camera.shakeIntensity * ratio;
      baseOffX = (Math.random() * 2 - 1) * mag;
      baseOffY = (Math.random() * 2 - 1) * mag;
      if (camera.shakeTime === 0) camera.shakeIntensity = 0;
    }
    camera.offsetX = baseOffX + micro.offsetX;
    camera.offsetY = baseOffY + micro.offsetY;

    if (camera.flashAlpha > 0) {
      camera.flashAlpha = Math.max(0, camera.flashAlpha - dt * 1.1);
    }
  }

  function renderWorld() {
    if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return;
    const canvas = state.canvas;
    const gCtx = state.ctx;
    const player = state.player;
    if (!canvas || !gCtx || !player) return;

    const W = canvas.width;
    const H = canvas.height;
    const map = GameData.MAPS[player.mapId];
    if (!map) return;

    // 배경 심연색 클리어 (VALTRA_PALETTE_32 1번 abyss_void)
    gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
    gCtx.fillRect(0, 0, W, H);
    applyCrispPixelContext(gCtx);

    // 1. 레이어 1 - 다층 바닥 지형 -> 2.5D 절벽 단차 -> 비충돌 환경 프롭 -> 지면 마커/장판 -> 구조물/포탈/드롭
    const hasOffscreenDom = canUseOffscreenDomCanvas();
    if (hasOffscreenDom) {
      WorldTerrainAtlas.ensureLoaded?.();
    }
    const trackBTilesReady = WorldTerrainAtlas.isTilesReady();
    const trackBPropsReady = WorldTerrainAtlas.isPropsReady();
    const mapW = map.width || map.size;
    const mapH = map.height || map.size;
    for (let ty = 0; ty < mapH; ty++) {
      for (let tx = 0; tx < mapW; tx++) {
        const { sx, sy } = worldToScreen(tx + 0.5, ty + 0.5);
        if (sx < -TILE_W || sx > W + TILE_W || sy < -TILE_H || sy > H + TILE_H) continue;
        const code = map.tiles?.[ty]?.[tx] ?? 0;
        const dx = Math.round(sx - TILE_W * 0.5);
        const dy = Math.round(sy - TILE_H * 0.5);
        const drawnTrackBTile =
          trackBTilesReady &&
          WorldTerrainAtlas.drawFloorTile(gCtx, code, tx, ty, map, dx, dy, TILE_W, TILE_H);
        if (!drawnTrackBTile && hasOffscreenDom) {
          const tileImg = SpriteBank.getTileSprite(code, tx, ty, map.tileset);
          gCtx.drawImage(tileImg, dx, dy, TILE_W, TILE_H);
        }
        // 도로·광장·제단 석판과 야지(code 0) 경계에 2.5D 석재 단차 턱 음영 표현 (논리 충돌 불변)
        if (code === 0 && ty + 1 < mapH && (map.tiles?.[ty + 1]?.[tx] ?? 0) > 0) {
          const drawnTrackBLip =
            trackBTilesReady &&
            WorldTerrainAtlas.drawCliffStamp(
              gCtx,
              'step_lip',
              2,
              (tx + ty) & 1,
              map,
              sx,
              sy,
              TILE_W,
              TILE_H,
              0.55
            );
          if (!drawnTrackBLip && hasOffscreenDom) {
            const ridgeStamp = SpriteBank.getCliffSprite?.('cliff_ridge', 2, (tx + ty) & 1);
            if (ridgeStamp) {
              gCtx.save();
              gCtx.globalAlpha = 0.45;
              gCtx.drawImage(
                ridgeStamp,
                dx,
                Math.round(sy - TILE_H * 0.12),
                TILE_W,
                Math.round(TILE_H * 0.62)
              );
              gCtx.restore();
            }
          }
        }
      }
    }

    // 1-A) 2.5D 절벽 암벽 & 능선 & 측면 음영 스탬프 (논리 충돌 불변 순수 시각 레이어)
    if (
      Array.isArray(map.cliffTiles) &&
      (trackBTilesReady || (hasOffscreenDom && typeof SpriteBank.getCliffSprite === 'function'))
    ) {
      for (let i = 0; i < map.cliffTiles.length; i += 1) {
        const cf = map.cliffTiles[i];
        const { sx, sy } = worldToScreen(cf.tx + 0.5, cf.ty + 0.5);
        if (sx < -TILE_W * 1.2 || sx > W + TILE_W * 1.2 || sy < -TILE_H * 1.6 || sy > H + TILE_H * 1.6) {
          continue;
        }
        if (
          trackBTilesReady &&
          WorldTerrainAtlas.drawCliffStamp(
            gCtx,
            cf.kind,
            cf.mask,
            cf.variant,
            map,
            sx,
            sy,
            TILE_W,
            TILE_H
          )
        ) {
          continue;
        }
        if (!hasOffscreenDom || typeof SpriteBank.getCliffSprite !== 'function') continue;
        const stamp = SpriteBank.getCliffSprite(cf.kind, cf.mask, cf.variant);
        if (!stamp) continue;
        const drawW = TILE_W;
        const drawH = Math.round((stamp.height / Math.max(1, stamp.width)) * TILE_W);
        const offsetY = cf.kind === 'cliff_front' ? Math.round(TILE_H * 0.62) : Math.round(TILE_H * 0.5);
        gCtx.drawImage(stamp, Math.round(sx - drawW * 0.5), Math.round(sy - offsetY), drawW, drawH);
      }
    }

    // 1-B) 비충돌 지면 데코 프롭 (유적 잔해·괴수 두개골·백골·균열 석판·경계석: 지면 위·엔티티 아래)
    if (
      Array.isArray(map.decorProps) &&
      (trackBPropsReady || (hasOffscreenDom && typeof SpriteBank.getDecorPropSprite === 'function'))
    ) {
      for (let i = 0; i < map.decorProps.length; i += 1) {
        const dp = map.decorProps[i];
        const { sx, sy } = worldToScreen(dp.x, dp.y);
        if (sx < -120 || sx > W + 120 || sy < -120 || sy > H + 120) continue;
        if (trackBPropsReady && WorldTerrainAtlas.drawDecorProp(gCtx, dp.type, dp.variant, sx, sy)) {
          continue;
        }
        if (!hasOffscreenDom || typeof SpriteBank.getDecorPropSprite !== 'function') continue;
        const spr = SpriteBank.getDecorPropSprite(dp.type, dp.variant);
        if (!spr?.canvas) continue;
        const dw = Math.round(spr.canvas.width * (spr.scale || 1.6));
        const dh = Math.round(spr.canvas.height * (spr.scale || 1.6));
        const ay = Math.round((spr.anchorY || spr.canvas.height * 0.7) * (spr.scale || 1.6));
        gCtx.drawImage(spr.canvas, Math.round(sx - dw * 0.5), Math.round(sy - ay), dw, dh);
      }
    }

    renderGroundIndicators();

    const structureList = [];
    const shadowQueue = [];
    const entityList = [];
    const worldTopHudQueue = [];

    // 1-1) 맵 오브젝트 (나무, 건물, 바위, 묘비, 횃불)
    map.props.forEach((p, idx) => {
      const pos = worldToScreen(p.x, p.y);
      if (pos.sx < -220 || pos.sx > W + 220 || pos.sy < -220 || pos.sy > H + 260) return;
      structureList.push({
        depthY: pos.iy,
        draw: () => drawMapProp(p, pos.sx, pos.sy, idx, worldTopHudQueue)
      });
    });

    // 1-2) 포탈 기둥
    map.portals.forEach((portal) => {
      const pos = worldToScreen(portal.x, portal.y);
      structureList.push({
        depthY: pos.iy,
        draw: () => drawPortalColumn(portal, pos.sx, pos.sy, worldTopHudQueue)
      });
    });

    // 1-3) 바닥 드롭 아이템
    (state.groundDrops || []).forEach((drop) => {
      const pos = worldToScreen(drop.x, drop.y);
      structureList.push({
        depthY: pos.iy - 1,
        draw: () => drawGroundDrop(drop, pos.sx, pos.sy, worldTopHudQueue)
      });
    });

    structureList.sort((a, b) => a.depthY - b.depthY);
    for (let i = 0; i < structureList.length; i++) {
      structureList[i].draw();
    }

    // 2 & 3. 엔티티 그림자 패스 및 Y-깊이정렬 엔티티(NPC·몬스터·보스·플레이어 + 히트 플래시) 큐 구성
    map.npcs.forEach((npc) => {
      const pos = worldToScreen(npc.x, npc.y);
      const snapX = Math.round(pos.sx);
      const snapY = Math.round(pos.sy);
      shadowQueue.push(() => drawShadowEllipse(snapX, snapY, 17, 8, 0.48));
      entityList.push({
        depthY: pos.iy,
        draw: () =>
          drawNpcEntity(npc, snapX, snapY, {
            skipShadow: true,
            hudQueue: worldTopHudQueue
          })
      });
    });

    // 몬스터 및 필드 보스 (+ 사망 페이드 & 처치 픽셀 파편 연출)
    if (trackedMonsterMapId !== player.mapId) {
      trackedMonsterMapId = player.mapId;
      liveMonstersLastFrame.clear();
      dyingMonsterFades.clear();
      combatFx.clear();
    }
    const currentAliveUids = new Set();
    const nowWorldSec = Number(state.worldTime) || 0;
    const activeCullRadius = Math.max(
      AOI_RADIUS_TILES,
      Number(state.camera?.cullRadiusTiles) || AOI_RADIUS_TILES
    );

    (state.monsters || []).forEach((mob) => {
      if (!mob) return;
      if (mob.hp <= 0) {
        if (mob.uid && liveMonstersLastFrame.has(mob.uid)) {
          const prevSnap = liveMonstersLastFrame.get(mob.uid);
          dyingMonsterFades.set(mob.uid, {
            snap: prevSnap,
            startWorldSec: nowWorldSec
          });
          if (isWithinAoiRadius(player, prevSnap, activeCullRadius)) {
            combatFx.spawnDeathBurst(prevSnap.x, prevSnap.y, Boolean(prevSnap.tpl?.isBoss), {
              aoiOrigin: player,
              aoiRadius: activeCullRadius
            });
          }
          liveMonstersLastFrame.delete(mob.uid);
        }
        return;
      }
      if (mob.uid) {
        currentAliveUids.add(mob.uid);
        dyingMonsterFades.delete(mob.uid);
        liveMonstersLastFrame.set(mob.uid, {
          uid: mob.uid,
          monsterId: mob.monsterId,
          tpl: mob.tpl,
          x: mob.x,
          y: mob.y,
          facing: mob.facing,
          hp: 0,
          maxHp: mob.maxHp
        });
      }
      // 9단계 12타일 AOI 및 확장 뷰포트 코너 여유 마진 컬링 경계 준수 (화면 안쪽 팝인 방지)
      if (!isWithinAoiRadius(player, mob, activeCullRadius)) return;
      const pos = worldToScreen(mob.x, mob.y);
      if (pos.sx < -180 || pos.sx > W + 180 || pos.sy < -180 || pos.sy > H + 180) return;
      const arch = resolveMonsterArchetype(mob);
      const snapX = Math.round(pos.sx);
      const snapY = Math.round(pos.sy);
      const isArchwyrm = mob.monsterId === 'ashen_archwyrm_velkor';
      const mobShadowRx = isArchwyrm
        ? Math.round(arch.shadowRx * 1.42)
        : arch.isBoss
          ? Math.round(arch.shadowRx * 1.15)
          : arch.shadowRx;
      const mobShadowRy = isArchwyrm
        ? Math.round(arch.shadowRy * 1.38)
        : arch.isBoss
          ? Math.round(arch.shadowRy * 1.15)
          : arch.shadowRy;
      shadowQueue.push(() =>
        drawShadowEllipse(snapX, snapY, mobShadowRx, mobShadowRy, arch.isBoss ? 0.62 : 0.52)
      );
      entityList.push({
        depthY: pos.iy,
        draw: () =>
          drawMonsterEntity(mob, snapX, snapY, {
            skipShadow: true,
            hudQueue: worldTopHudQueue
          })
      });
    });

    for (const [uid, prevSnap] of Array.from(liveMonstersLastFrame.entries())) {
      if (!currentAliveUids.has(uid)) {
        dyingMonsterFades.set(uid, {
          snap: prevSnap,
          startWorldSec: nowWorldSec
        });
        if (isWithinAoiRadius(player, prevSnap, AOI_RADIUS_TILES)) {
          combatFx.spawnDeathBurst(prevSnap.x, prevSnap.y, Boolean(prevSnap.tpl?.isBoss), {
            aoiOrigin: player,
            aoiRadius: AOI_RADIUS_TILES
          });
        }
        liveMonstersLastFrame.delete(uid);
      }
    }

    for (const [uid, fadeEntry] of Array.from(dyingMonsterFades.entries())) {
      const deathElapsedMs = Math.max(0, (nowWorldSec - fadeEntry.startWorldSec) * 1000);
      if (deathElapsedMs >= 280) {
        dyingMonsterFades.delete(uid);
        continue;
      }
      if (!isWithinAoiRadius(player, fadeEntry.snap, activeCullRadius)) continue;
      const pos = worldToScreen(fadeEntry.snap.x, fadeEntry.snap.y);
      if (pos.sx < -180 || pos.sx > W + 180 || pos.sy < -180 || pos.sy > H + 180) continue;
      const arch = resolveMonsterArchetype(fadeEntry.snap);
      const snapX = Math.round(pos.sx);
      const snapY = Math.round(pos.sy);
      shadowQueue.push(() => drawShadowEllipse(snapX, snapY, arch.shadowRx, arch.shadowRy, 0.24));
      entityList.push({
        depthY: pos.iy - 0.5,
        draw: () =>
          drawMonsterEntity(fadeEntry.snap, snapX, snapY, {
            isDyingFade: true,
            deathElapsedMs,
            skipShadow: true,
            hudQueue: worldTopHudQueue
          })
      });
    }

    // 동일 맵 원격 플레이어 캐릭터 (12타일 AOI + 와이드 코너 팝인 보호 여유 마진 + 120ms 보간 + Y-깊이정렬)
    const currentZoom = Math.max(0.25, Number(state.camera?.zoom) || 1);
    entityList.push(
      ...RemotePlayers.collectRenderables(player.mapId, worldToScreen, gCtx, Date.now(), {
        origin: player,
        radius: activeCullRadius,
        zoom: currentZoom,
        hudQueue: worldTopHudQueue
      })
    );

    // 내 플레이어 캐릭터 그림자 & 엔티티
    const playerPos = worldToScreen(player.x, player.y);
    const playerSnapX = Math.round(playerPos.sx);
    const playerSnapY = Math.round(playerPos.sy);
    shadowQueue.push(() => drawPlayerShadowAndFootRings(playerSnapX, playerSnapY));
    entityList.push({
      depthY: playerPos.iy,
      draw: () =>
        drawPlayerEntity(playerSnapX, playerSnapY, {
          skipShadow: true,
          hudQueue: worldTopHudQueue
        })
    });

    // 레이어 2 - 그림자 일괄 드로잉
    for (let i = 0; i < shadowQueue.length; i++) {
      shadowQueue[i]();
    }

    // 레이어 3 - 엔티티(몬스터·보스·플레이어 + 히트 플래시) 발끝 Y좌표 오름차순 드로잉
    applyCrispPixelContext(gCtx);
    entityList.sort((a, b) => a.depthY - b.depthY);
    for (let i = 0; i < entityList.length; i++) {
      entityList[i].draw();
    }

    // 투사체·유성 -> 레이어 4 & 5 타격 VFX·데미지 플로터 -> 다크 판타지 시간대 조명·비네팅 패스
    renderProjectilesAndMeteors();
    renderParticlesAndDamagePopups();
    renderTorchLightingAndVignette(map);

    // 레이어 6 - 월드 상단 HUD/UI (밀집 시 체력바·이름표 겹침 완화 스태거 + 정수 픽셀 스냅)
    const hudEntries = worldTopHudQueue.map((entry) =>
      typeof entry === 'function' ? { sx: 0, sy: 0, priority: 50, noStack: true, draw: entry } : entry
    );
    const stackableList = hudEntries.filter((e) => !e.noStack);
    const stackOffsets = resolveDenseHudClusterOffsets(stackableList, currentZoom);
    let stackCursor = 0;
    for (let i = 0; i < hudEntries.length; i++) {
      const entry = hudEntries[i];
      const shiftY = entry.noStack ? 0 : stackOffsets[stackCursor++] || 0;
      entry.draw(shiftY);
    }

    if (state.camera.flashAlpha > 0 && state.camera.flashColor) {
      gCtx.save();
      gCtx.globalAlpha = state.camera.flashAlpha;
      gCtx.fillStyle = state.camera.flashColor;
      gCtx.fillRect(0, 0, W, H);
      gCtx.restore();
    }
  }

  function drawShadowEllipse(sx, sy, rx, ry, alpha = 0.46) {
    const gCtx = state.ctx;
    const snapX = Math.round(sx);
    const snapY = Math.round(sy);
    if (canUseOffscreenDomCanvas() && typeof SpriteBank.getContactShadowSprite === 'function') {
      const stamp = SpriteBank.getContactShadowSprite(rx);
      if (stamp && stamp.width > 0 && stamp.height > 0) {
        const dw = Math.round(rx * 2.25);
        const dh = Math.round(ry * 2.25);
        gCtx.save();
        gCtx.globalAlpha = Math.min(1, alpha * 0.92);
        gCtx.drawImage(
          stamp,
          0,
          0,
          stamp.width,
          stamp.height,
          Math.round(snapX + 2 - dw * 0.5),
          Math.round(snapY + 2 - dh * 0.5),
          dw,
          dh
        );
        gCtx.restore();
      }
    }
    gCtx.save();
    gCtx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
    gCtx.beginPath();
    gCtx.ellipse(snapX + 3, snapY + 2, rx, ry, 0, 0, Math.PI * 2);
    gCtx.fill();
    gCtx.restore();
  }

  function traceWorldPolygon(gCtx, points) {
    if (!points || points.length === 0) return;
    gCtx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const pt = worldToScreen(points[i].x, points[i].y);
      if (i === 0) gCtx.moveTo(pt.sx, pt.sy);
      else gCtx.lineTo(pt.sx, pt.sy);
    }
    gCtx.closePath();
  }

  function buildLinePolygon(ox, oy, ux, uy, halfW, reach) {
    const px = -uy;
    const py = ux;
    return [
      { x: ox + px * halfW, y: oy + py * halfW },
      { x: ox + ux * reach + px * halfW, y: oy + uy * reach + py * halfW },
      { x: ox + ux * reach - px * halfW, y: oy + uy * reach - py * halfW },
      { x: ox - px * halfW, y: oy - py * halfW }
    ];
  }

  function buildConePolygon(ox, oy, baseAng, halfRad, reach, segments = 18) {
    const pts = [{ x: ox, y: oy }];
    for (let s = 0; s <= segments; s++) {
      const a = baseAng - halfRad + (2 * halfRad * s) / segments;
      pts.push({
        x: ox + Math.cos(a) * reach,
        y: oy + Math.sin(a) * reach
      });
    }
    return pts;
  }

  function renderBossTelegraphs() {
    if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return;
    const gCtx = state.ctx;
    const telegraphs = state.activeTelegraphs;
    if (!gCtx || !Array.isArray(telegraphs) || telegraphs.length === 0) return;

    const telegraphHelpers = {
      worldToScreen,
      traceWorldPolygon,
      buildLinePolygon,
      buildConePolygon,
      tileW: TILE_W,
      tileH: TILE_H
    };

    for (let i = 0; i < telegraphs.length; i++) {
      const tg = telegraphs[i];
      if (!tg) continue;
      drawBossTelegraphDarkFantasy(gCtx, tg, telegraphHelpers, {
        worldTime: Number(state.worldTime) || 0,
        powerSave: false
      });
    }
  }

  function renderSanctuaryAltar() {
    if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return;
    const gCtx = state.ctx;
    const player = state.player;
    if (!gCtx || !player) return;
    const map = GameData.MAPS[player.mapId];
    if (!map?.altar) return;

    const altar = normalizeSanctuaryAltar(map.altar);
    const { sx, sy } = worldToScreen(altar.x, altar.y);
    const W = state.canvas?.width || 1920;
    const H = state.canvas?.height || 1080;
    if (sx < -320 || sx > W + 320 || sy < -320 || sy > H + 320) return;

    const warClock = resolveSanctuaryWarClock(state.lastWallTickAt || Date.now());
    const isActive = warClock.isWarActive;
    const isCooldown = warClock.isCooldown;
    const playerOnAltar = isWithinSanctuaryAltar(player.x, player.y, altar);
    const pulse = 0.5 + 0.5 * Math.sin((state.worldTime || 0) * (isActive ? 5.2 : 2.2));

    const rTiles = Math.max(1.0, Number(altar.radius) || 3.5);
    const rx = Math.round(rTiles * (TILE_W * 0.5) * Math.SQRT2);
    const ry = Math.round(rTiles * (TILE_H * 0.5) * Math.SQRT2);
    const innerRx = Math.round(rx * 0.58);
    const innerRy = Math.round(ry * 0.58);
    const snapX = Math.round(sx);
    const snapY = Math.round(sy);

    const outerRingKey = isActive
      ? playerOnAltar
        ? 'holy_ivory'
        : 'gold_legend'
      : isCooldown
        ? 'arcane_azure'
        : 'arcane_violet';
    const midRingKey = isActive ? 'arcane_azure' : isCooldown ? 'gold_antique' : 'cloth_indigo';
    const fillKey = isActive ? 'gold_legend' : isCooldown ? 'arcane_azure' : 'cloth_indigo';

    gCtx.save();

    // 1) 3.5타일 제단 반경 가이드 바닥 채움 & 이중 룬 테두리 (100% VALTRA_PALETTE_32 색상)
    if (typeof gCtx.ellipse === 'function') {
      gCtx.fillStyle = paletteKeyToRgba(fillKey, isActive ? 0.14 + pulse * 0.08 : 0.09);
      gCtx.beginPath();
      gCtx.ellipse(snapX, snapY, rx, ry, 0, 0, Math.PI * 2);
      gCtx.fill();

      gCtx.strokeStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
      gCtx.lineWidth = 4;
      gCtx.beginPath();
      gCtx.ellipse(snapX, snapY, rx, ry, 0, 0, Math.PI * 2);
      gCtx.stroke();

      gCtx.strokeStyle = VALTRA_PALETTE_BY_KEY[outerRingKey];
      gCtx.lineWidth = isActive ? 2.5 : 2;
      if (typeof gCtx.setLineDash === 'function' && !isActive) {
        gCtx.setLineDash([8, 5]);
      }
      gCtx.beginPath();
      gCtx.ellipse(snapX, snapY, rx, ry, 0, 0, Math.PI * 2);
      gCtx.stroke();
      if (typeof gCtx.setLineDash === 'function') {
        gCtx.setLineDash([]);
      }

      gCtx.strokeStyle = VALTRA_PALETTE_BY_KEY[midRingKey];
      gCtx.lineWidth = 2;
      gCtx.beginPath();
      gCtx.ellipse(snapX, snapY, innerRx, innerRy, 0, 0, Math.PI * 2);
      gCtx.stroke();
    }

    // 2) 8방위 비전·성광 픽셀 룬 마커 및 중심 고디테일 성소 제단(트랙 B 외부 PNG 우선 -> 절차적 폴백)
    AtlasLoader.ensureLoaded?.('structure_sanctuary_altar');
    const altarAction = isActive ? 'cast' : isCooldown ? 'move' : 'idle';
    const altarRawMs = Math.max(0, (Number(state.worldTime) || 0) * 1000);
    const drawnAltarExt = AtlasLoader.drawReadyEntityFrame(gCtx, 'structure_sanctuary_altar', {
      action: altarAction,
      elapsedMs: altarAction === 'cast' ? altarRawMs % 400 : altarRawMs,
      direction: 'right',
      dx: snapX,
      dy: snapY + 8
    });

    if (typeof gCtx.fillRect === 'function') {
      const runeOuterCol = isActive
        ? VALTRA_PALETTE_BY_KEY.gold_legend
        : VALTRA_PALETTE_BY_KEY.gold_antique;
      const runeCoreCol = isActive
        ? VALTRA_PALETTE_BY_KEY.holy_ivory
        : isCooldown
          ? VALTRA_PALETTE_BY_KEY.arcane_azure
          : VALTRA_PALETTE_BY_KEY.arcane_violet;

      for (let i = 0; i < 8; i += 1) {
        const ang = (i * Math.PI) / 4 + (isActive ? (state.worldTime || 0) * 0.45 : 0);
        const px = Math.round(snapX + Math.cos(ang) * rx);
        const py = Math.round(snapY + Math.sin(ang) * ry);
        gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
        gCtx.fillRect(px - 4, py - 4, 8, 8);
        gCtx.fillStyle = runeOuterCol;
        gCtx.fillRect(px - 3, py - 3, 6, 6);
        gCtx.fillStyle = runeCoreCol;
        gCtx.fillRect(px - 1, py - 1, 2, 2);
      }

      if (!drawnAltarExt) {
        // 제단 중심 16비트 성광 십자·마름모 인장 (외부 시트 미로드/오프라인 폴백)
        gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
        gCtx.fillRect(snapX - 11, snapY - 7, 22, 14);
        gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.stone_slate;
        gCtx.fillRect(snapX - 9, snapY - 5, 18, 10);
        gCtx.fillStyle = runeOuterCol;
        gCtx.fillRect(snapX - 7, snapY - 1, 14, 2);
        gCtx.fillRect(snapX - 2, snapY - 4, 4, 8);
        gCtx.fillStyle = runeCoreCol;
        gCtx.fillRect(snapX - 2, snapY - 2, 4, 4);

        if (isActive || playerOnAltar) {
          const lift = Math.round(pulse * 6);
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
          gCtx.fillRect(snapX - 1, snapY - 14 - lift, 2, 6);
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
          gCtx.fillRect(snapX - 3, snapY - 12 - lift, 6, 2);
        }
      }
    }

    gCtx.restore();

    const phaseSub = isActive
      ? playerOnAltar
        ? '✦ 각인전 진행 중 · 제단 점유 활성'
        : '⚔ 각인전 진행 중 (반경 3.5타일)'
      : isCooldown
        ? '⚜ 각인 정산 시간 (1위 결의단 각인 가능)'
        : '🕯 각인전 대기 (반경 3.5타일)';
    const tagCol = isActive
      ? VALTRA_PALETTE_BY_KEY.gold_legend
      : isCooldown
        ? VALTRA_PALETTE_BY_KEY.arcane_azure
        : VALTRA_PALETTE_BY_KEY.bone_parchment;
    const altarTagY = drawnAltarExt ? snapY - 104 : snapY - innerRy - 8;
    drawNameTag(snapX, altarTagY, `⚜ ${altar.name}`, tagCol, phaseSub, true);
  }

  function renderGroundIndicators() {
    const gCtx = state.ctx;
    const actorState = state.actorState;

    renderSanctuaryAltar();
    renderBossTelegraphs();

    (state.groundEffects || []).forEach((ef) => {
      const { sx, sy } = worldToScreen(ef.x, ef.y);
      const t = 1 - ef.life / ef.maxLife;
      gCtx.save();

      if (ef.type === 'move_marker') {
        const pulseR = 16 - t * 6;
        gCtx.strokeStyle = `rgba(74, 222, 128, ${1 - t * 0.7})`;
        gCtx.lineWidth = 2.2;
        gCtx.beginPath();
        gCtx.ellipse(sx, sy, pulseR, pulseR * 0.5, 0, 0, Math.PI * 2);
        gCtx.stroke();

        gCtx.fillStyle = `rgba(134, 239, 172, ${1 - t * 0.6})`;
        gCtx.beginPath();
        gCtx.moveTo(sx, sy + 1);
        gCtx.lineTo(sx - 5, sy - 9 + t * 4);
        gCtx.lineTo(sx + 5, sy - 9 + t * 4);
        gCtx.closePath();
        gCtx.fill();
      } else if (ef.type === 'mini_fireball_burst') {
        const half = Number(ef.radius || WIZARD_BASIC_SPLASH_HALF_TILES) * (0.55 + t * 0.45);
        const cTop = worldToScreen(ef.x - half, ef.y - half);
        const cRight = worldToScreen(ef.x + half, ef.y - half);
        const cBottom = worldToScreen(ef.x + half, ef.y + half);
        const cLeft = worldToScreen(ef.x - half, ef.y + half);
        const fade = Math.max(0, 1 - t);

        gCtx.fillStyle = `rgba(249, 115, 22, ${0.22 * fade})`;
        gCtx.strokeStyle = `rgba(253, 224, 71, ${0.78 * fade})`;
        gCtx.lineWidth = 1.8;
        gCtx.beginPath();
        gCtx.moveTo(cTop.sx, cTop.sy);
        gCtx.lineTo(cRight.sx, cRight.sy);
        gCtx.lineTo(cBottom.sx, cBottom.sy);
        gCtx.lineTo(cLeft.sx, cLeft.sy);
        gCtx.closePath();
        gCtx.fill();
        gCtx.stroke();

        const coreR = Math.max(4, 15 * (0.45 + t * 0.55));
        const glow = gCtx.createRadialGradient(sx, sy - 8, 1, sx, sy - 8, coreR);
        glow.addColorStop(0, `rgba(254, 240, 138, ${0.75 * fade})`);
        glow.addColorStop(0.55, `rgba(234, 88, 12, ${0.42 * fade})`);
        glow.addColorStop(1, 'rgba(234, 88, 12, 0)');
        gCtx.fillStyle = glow;
        gCtx.beginPath();
        gCtx.arc(sx, sy - 8, coreR, 0, Math.PI * 2);
        gCtx.fill();
      } else if (ef.type === 'arcane_leap_ring') {
        const pxR = Math.max(8, Math.round((Number(ef.radius) || 1.15) * (TILE_W * 0.5) * (0.45 + t * 0.65)));
        gCtx.globalAlpha = Math.max(0, 1 - t);
        gCtx.strokeStyle = ef.outerColor || VALTRA_PALETTE_BY_KEY.arcane_violet;
        gCtx.lineWidth = 3;
        gCtx.beginPath();
        gCtx.ellipse(Math.round(sx), Math.round(sy), pxR, Math.round(pxR * 0.5), 0, 0, Math.PI * 2);
        gCtx.stroke();

        const innerR = Math.max(4, Math.round(pxR * 0.58));
        gCtx.strokeStyle = ef.innerColor || VALTRA_PALETTE_BY_KEY.arcane_azure;
        gCtx.lineWidth = 2;
        gCtx.beginPath();
        gCtx.ellipse(Math.round(sx), Math.round(sy), innerR, Math.round(innerR * 0.5), 0, 0, Math.PI * 2);
        gCtx.stroke();

        if (typeof gCtx.fillRect === 'function') {
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
          gCtx.fillRect(Math.round(sx) - 2, Math.round(sy) - Math.round(10 + t * 14), 4, 4);
        }
      } else if (ef.type === 'tactical_form_pillar') {
        const fade = Math.max(0, 1 - t);
        const snapPillarX = Math.round(sx);
        const snapPillarY = Math.round(sy);
        const pxR = Math.max(10, Math.round((Number(ef.radius) || 1.45) * (TILE_W * 0.5) * (0.35 + t * 0.85)));
        const pillarCol = ef.color || VALTRA_PALETTE_BY_KEY.arcane_azure;
        const coreCol = ef.coreColor || VALTRA_PALETTE_BY_KEY.holy_ivory;

        // 바닥 파동 이중 링
        gCtx.globalAlpha = fade;
        gCtx.strokeStyle = pillarCol;
        gCtx.lineWidth = 3;
        if (typeof gCtx.ellipse === 'function') {
          gCtx.beginPath();
          gCtx.ellipse(snapPillarX, snapPillarY, pxR, Math.round(pxR * 0.5), 0, 0, Math.PI * 2);
          gCtx.stroke();
          const innerR = Math.max(5, Math.round(pxR * 0.56));
          gCtx.strokeStyle = coreCol;
          gCtx.lineWidth = 2;
          gCtx.beginPath();
          gCtx.ellipse(snapPillarX, snapPillarY, innerR, Math.round(innerR * 0.5), 0, 0, Math.PI * 2);
          gCtx.stroke();
        }

        // 수직 성광/심연 기둥
        if (typeof gCtx.fillRect === 'function') {
          const beamW = Math.max(6, Math.round(26 * (1 - t * 0.65)));
          const beamH = Math.round(108 + t * 28);
          gCtx.globalAlpha = Number((0.42 * fade).toFixed(3));
          gCtx.fillStyle = pillarCol;
          gCtx.fillRect(Math.round(snapPillarX - beamW * 0.5), snapPillarY - beamH, beamW, beamH);
          const coreW = Math.max(2, Math.round(beamW * 0.42));
          gCtx.globalAlpha = Number((0.78 * fade).toFixed(3));
          gCtx.fillStyle = coreCol;
          gCtx.fillRect(Math.round(snapPillarX - coreW * 0.5), snapPillarY - beamH, coreW, beamH);
        }
      } else if (ef.type === 'loot_drop_pillar') {
        drawLootDropBurstGroundEffect(gCtx, ef, sx, sy);
      } else if (ef.type === 'skill_vfx') {
        drawSkillGroundAndPillarEffect(gCtx, ef, worldToScreen, {
          tileW: TILE_W,
          powerSave: Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive())
        });
      } else if (ef.type === 'meteor_ring' || ef.type === 'stun_wave') {
        const pxR = ef.radius * (TILE_W * 0.5) * (0.4 + t * 0.65);
        gCtx.strokeStyle = ef.type === 'stun_wave' ? '#fde047' : (ef.color || '#f97316');
        gCtx.globalAlpha = 1 - t;
        gCtx.lineWidth = 4;
        gCtx.beginPath();
        gCtx.ellipse(sx, sy, pxR, pxR * 0.5, 0, 0, Math.PI * 2);
        gCtx.stroke();
      } else if (ef.type === 'boss_pattern_burst') {
        drawBossPatternBurstDarkFantasy(
          gCtx,
          ef,
          {
            worldToScreen,
            traceWorldPolygon,
            buildLinePolygon,
            buildConePolygon,
            tileW: TILE_W,
            tileH: TILE_H
          },
          {
            worldTime: Number(state.worldTime) || 0,
            powerSave: Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive())
          }
        );
      } else if (ef.type === 'companion_assist_fx') {
        drawCompanionAssistEffect(gCtx, ef, worldToScreen, {
          powerSave: Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive())
        });
      } else if (ef.type === 'cross_slash') {
        gCtx.strokeStyle = `rgba(248, 113, 113, ${1 - t})`;
        gCtx.lineWidth = 3;
        gCtx.beginPath();
        gCtx.moveTo(sx - 24, sy - 42);
        gCtx.lineTo(sx + 24, sy - 6);
        gCtx.moveTo(sx + 24, sy - 42);
        gCtx.lineTo(sx - 24, sy - 6);
        gCtx.stroke();
      }
      gCtx.restore();
    });

    if (actorState?.moveTarget) {
      const { sx, sy } = worldToScreen(actorState.moveTarget.x, actorState.moveTarget.y);
      const pulse = 12 + Math.sin(state.worldTime * 8) * 2.5;
      gCtx.save();
      gCtx.strokeStyle = 'rgba(34, 197, 94, 0.85)';
      gCtx.lineWidth = 2;
      gCtx.beginPath();
      gCtx.ellipse(sx, sy, pulse, pulse * 0.5, 0, 0, Math.PI * 2);
      gCtx.stroke();
      gCtx.restore();
    }

    if (actorState?.targetMonster && actorState.targetMonster.hp > 0) {
      const m = actorState.targetMonster;
      const { sx, sy } = worldToScreen(m.x, m.y);
      const readMetrics = computeReadabilityMetrics(state.camera?.zoom || 1);
      const r = m.tpl.isBoss ? readMetrics.bossTargetRingRxPx : readMetrics.targetRingRxPx;
      const snapTx = Math.round(sx);
      const snapTy = Math.round(sy);
      gCtx.save();
      gCtx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
      gCtx.lineWidth = readMetrics.targetLineWidthPx + 2;
      gCtx.beginPath();
      gCtx.ellipse(snapTx, snapTy, r, Math.round(r * 0.5), 0, 0, Math.PI * 2);
      gCtx.stroke();

      gCtx.strokeStyle = m.tpl.isBoss ? '#facc15' : '#ef4444';
      gCtx.lineWidth = readMetrics.targetLineWidthPx;
      gCtx.beginPath();
      gCtx.ellipse(snapTx, snapTy, r, Math.round(r * 0.5), 0, 0, Math.PI * 2);
      gCtx.stroke();
      gCtx.restore();
    }
  }

  function drawMapProp(p, sx, sy, idx, hudQueue = null) {
    const hasOffscreenDom = canUseOffscreenDomCanvas();
    const trackBPropsReady = WorldTerrainAtlas.isPropsReady();
    if (!trackBPropsReady && !hasOffscreenDom) return;
    const gCtx = state.ctx;
    const player = state.player;
    const currentMap = player ? GameData.MAPS[player.mapId] : null;
    const snapX = Math.round(sx);
    const snapY = Math.round(sy);
    const isPowerSaveProp = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());
    if (p.type === 'torch') {
      drawShadowEllipse(snapX, snapY, 12, 6, 0.46);
      if (!isPowerSaveProp && typeof gCtx.createRadialGradient === 'function') {
        const flick = 0.16 + Math.sin((state.worldTime || 0) * 11 + idx * 1.7) * 0.035;
        gCtx.save();
        const tGlow = gCtx.createRadialGradient(snapX, snapY - 18, 2, snapX, snapY - 12, 42);
        tGlow.addColorStop(0, `rgba(255, 176, 59, ${flick.toFixed(3)})`);
        tGlow.addColorStop(0.55, `rgba(234, 88, 12, ${(flick * 0.45).toFixed(3)})`);
        tGlow.addColorStop(1, 'rgba(234, 88, 12, 0)');
        gCtx.fillStyle = tGlow;
        gCtx.beginPath();
        gCtx.arc(snapX, snapY - 12, 42, 0, Math.PI * 2);
        gCtx.fill();
        gCtx.restore();
      }
      if (
        trackBPropsReady &&
        WorldTerrainAtlas.drawSolidProp(gCtx, 'torch', currentMap, snapX, snapY, {
          idx,
          worldTime: state.worldTime || 0
        })
      ) {
        return;
      }
      if (!hasOffscreenDom) return;
      const frames = SpriteBank.getPropSprite('torch');
      const fIdx = Math.abs(Math.floor(state.worldTime * 9 + idx)) % frames.length;
      const img = frames[fIdx];
      const w = img.width * 2;
      const h = img.height * 2;
      gCtx.drawImage(img, Math.round(snapX - w * 0.5), Math.round(snapY - h + 6), w, h);
      return;
    }

    const shadowRx = p.type.startsWith('building_') ? 72 : p.type.startsWith('tree_') ? 34 : 20;
    const playerBehind =
      Boolean(player) &&
      (p.type.startsWith('tree_') || p.type.startsWith('building_')) &&
      (player.x + player.y) < (p.x + p.y) &&
      Math.hypot(player.x - p.x, player.y - p.y) < (p.type.startsWith('building_') ? 3.2 : 2.1);

    let drawnHeight = 0;
    if (trackBPropsReady) {
      drawShadowEllipse(snapX, snapY + 2, shadowRx * 1.08, shadowRx * 0.5, 0.28);
      drawShadowEllipse(snapX, snapY, shadowRx * 0.86, shadowRx * 0.4, 0.46);
      if (
        p.type === 'building_forge' &&
        !isPowerSaveProp &&
        typeof gCtx.createRadialGradient === 'function'
      ) {
        const forgeFlick = 0.18 + Math.sin((state.worldTime || 0) * 8.5 + idx) * 0.04;
        gCtx.save();
        const fGlow = gCtx.createRadialGradient(snapX - 6, snapY - 22, 4, snapX - 4, snapY - 14, 68);
        fGlow.addColorStop(0, `rgba(255, 152, 48, ${forgeFlick.toFixed(3)})`);
        fGlow.addColorStop(0.6, `rgba(220, 68, 18, ${(forgeFlick * 0.45).toFixed(3)})`);
        fGlow.addColorStop(1, 'rgba(220, 68, 18, 0)');
        gCtx.fillStyle = fGlow;
        gCtx.beginPath();
        gCtx.arc(snapX - 4, snapY - 14, 68, 0, Math.PI * 2);
        gCtx.fill();
        gCtx.restore();
      }
      const trackBRes = WorldTerrainAtlas.drawSolidProp(gCtx, p.type, currentMap, snapX, snapY, {
        idx,
        worldTime: state.worldTime || 0,
        alpha: playerBehind ? 0.84 : 1
      });
      if (trackBRes?.drawn) {
        drawnHeight = trackBRes.height;
      }
    }

    if (!drawnHeight) {
      if (!hasOffscreenDom) return;
      const spr = SpriteBank.getPropSprite(p.type);
      if (!spr) return;
      const w = spr.canvas.width * spr.scale;
      const h = spr.canvas.height * spr.scale;
      if (!trackBPropsReady) {
        drawShadowEllipse(snapX, snapY, shadowRx, shadowRx * 0.46, 0.48);
      }
      gCtx.save();
      if (playerBehind) gCtx.globalAlpha = 0.84;
      gCtx.drawImage(
        spr.canvas,
        Math.round(snapX - w * 0.5),
        Math.round(snapY - spr.anchorY * spr.scale),
        Math.round(w),
        Math.round(h)
      );
      gCtx.restore();
      drawnHeight = h;
    }

    if (p.label && drawnHeight > 0) {
      const labelY = Math.round(snapY - drawnHeight + 14);
      const renderLabel = (shiftY = 0) =>
        drawNameTag(snapX, labelY + shiftY, p.label, '#d6c39d', null);
      if (Array.isArray(hudQueue)) {
        hudQueue.push({ sx: snapX, sy: labelY, priority: 30, noStack: true, draw: renderLabel });
      } else {
        renderLabel(0);
      }
    }
  }

  function drawPortalColumn(portal, sx, sy, hudQueue = null) {
    const gCtx = state.ctx;
    const snapX = Math.round(sx);
    const snapY = Math.round(sy);
    const isPowerSaveNow = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());
    if (!isPowerSaveNow) {
      AtlasLoader.ensureLoaded?.('structure_portal_gate');
    }
    const nearPortal =
      state.player &&
      Number.isFinite(Number(state.player.x)) &&
      Number.isFinite(Number(state.player.y)) &&
      Math.hypot(Number(state.player.x) - Number(portal.x), Number(state.player.y) - Number(portal.y)) < 2.8;

    let drawnPortalExt = false;
    if (!isPowerSaveNow) {
      drawShadowEllipse(snapX, snapY + 4, 38, 17, 0.46);
      const portalAction = nearPortal ? 'cast' : 'idle';
      const portalRawMs = Math.max(0, (Number(state.worldTime) || 0) * 1000);
      drawnPortalExt = AtlasLoader.drawReadyEntityFrame(gCtx, 'structure_portal_gate', {
        action: portalAction,
        elapsedMs: portalAction === 'cast' ? portalRawMs % 400 : portalRawMs,
        direction: 'right',
        dx: snapX,
        dy: snapY + 6
      });
    }

    if (!drawnPortalExt) {
      const pulse = Math.sin(state.worldTime * 4) * 3;
      gCtx.save();
      gCtx.strokeStyle = '#60a5fa';
      gCtx.lineWidth = 2.5;
      gCtx.beginPath();
      gCtx.ellipse(snapX, snapY, 28 + pulse, 14 + pulse * 0.5, 0, 0, Math.PI * 2);
      gCtx.stroke();

      const grad = gCtx.createLinearGradient(snapX, snapY, snapX, snapY - 76);
      grad.addColorStop(0, 'rgba(59, 130, 246, 0.52)');
      grad.addColorStop(0.5, 'rgba(168, 85, 247, 0.26)');
      grad.addColorStop(1, 'rgba(59, 130, 246, 0)');
      gCtx.fillStyle = grad;
      gCtx.fillRect(snapX - 22, snapY - 76, 44, 76);
      gCtx.restore();
    }

    const portalTagY = drawnPortalExt ? snapY - 108 : snapY - 72;
    const renderPortalTag = (shiftY = 0) =>
      drawNameTag(snapX, portalTagY + shiftY, `🌀 ${portal.name}`, '#93c5fd', portal.subLabel);
    if (Array.isArray(hudQueue)) {
      hudQueue.push({ sx: snapX, sy: portalTagY, priority: 85, noStack: true, draw: renderPortalTag });
    } else {
      renderPortalTag(0);
    }
  }

  function drawHeadlessDropFallback(gCtx, drop, snapX, snapBobY) {
    if (!gCtx || typeof gCtx.fillRect !== 'function') return;
    const fillCol =
      drop.rarity === 'legend'
        ? VALTRA_PALETTE_BY_KEY.gold_legend
        : drop.rarity === 'hero'
          ? VALTRA_PALETTE_BY_KEY.arcane_violet
          : drop.rarity === 'rare'
            ? VALTRA_PALETTE_BY_KEY.arcane_azure
            : drop.kind === 'gold'
              ? VALTRA_PALETTE_BY_KEY.gold_antique
              : drop.iconType === 'potion_red'
                ? VALTRA_PALETTE_BY_KEY.blood_scarlet
                : drop.iconType === 'potion_orange'
                  ? VALTRA_PALETTE_BY_KEY.flame_amber
                  : drop.iconType === 'potion_green'
                    ? VALTRA_PALETTE_BY_KEY.venom_emerald
                    : VALTRA_PALETTE_BY_KEY.earth_ochre;

    gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
    gCtx.fillRect(snapX - 10, snapBobY - 20, 20, 18);
    gCtx.fillStyle = fillCol;
    gCtx.fillRect(snapX - 8, snapBobY - 18, 16, 14);
    gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
    gCtx.fillRect(snapX - 4, snapBobY - 16, 4, 4);
  }

  function drawGroundDrop(drop, sx, sy, hudQueue = null) {
    const gCtx = state.ctx;
    const age = Number(drop.age) || 0;
    const bob = Math.sin(state.worldTime * 5 + age * 2) * 3;
    const snapX = Math.round(sx);
    const snapY = Math.round(sy);
    const snapBobY = Math.round(sy + bob);
    const isPowerSaveNow = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());
    drawShadowEllipse(snapX, snapY, 11, 5, 0.45);

    const isHighTierDrop =
      drop.rarity === 'legend' ||
      drop.rarity === 'legendary' ||
      drop.rarity === 'hero' ||
      drop.rarity === 'unique';
    const iconSize = isHighTierDrop ? 28 : 26;

    drawLootPillarEffect(gCtx, drop, snapX, snapY, {
      worldTime: state.worldTime,
      iconTopY: snapBobY - iconSize + 2,
      powerSave: isPowerSaveNow
    });

    const dropIconKey =
      drop.iconType ||
      drop.itemId ||
      drop.templateId ||
      (drop.kind === 'gold' ? 'gold' : '');
    const drawnByExternalItemIcon =
      !isPowerSaveNow && dropIconKey
        ? ItemIconAtlas.drawReadyIcon(
            gCtx,
            dropIconKey,
            Math.round(snapX - iconSize * 0.5),
            snapBobY - iconSize + 2,
            iconSize,
            iconSize
          )
        : false;

    const atlasSpriteId = !drawnByExternalItemIcon
      ? resolveDropAtlasSpriteId(drop, SpriteAtlas)
      : null;
    const shimmerFrame = Math.abs(Math.floor(state.worldTime * 2.5 + age * 1.5)) % 2;
    const drawnByAtlas =
      drawnByExternalItemIcon ||
      (atlasSpriteId
        ? drawAtlasSprite(atlasSpriteId, 'idle', shimmerFrame, snapX, snapBobY + 2)
        : false);

    if (!drawnByAtlas) {
      if (canUseOffscreenDomCanvas()) {
        applyCrispPixelContext(gCtx);
        const icon = SpriteBank.getIconCanvas(drop.iconType);
        gCtx.drawImage(icon, snapX - 13, snapBobY - 24, 26, 26);
      } else {
        drawHeadlessDropFallback(gCtx, drop, snapX, snapBobY);
      }
    }

    const nameColor =
      drop.rarity === 'legend' ? '#fbbf24' :
      drop.rarity === 'hero' ? '#d8b4fe' :
      drop.rarity === 'rare' ? '#93c5fd' :
      drop.rarity === 'uncommon' ? '#86efac' :
      drop.kind === 'gold' ? '#fde047' : '#e5e7eb';
    const dropTagY = snapBobY - 28;
    const renderDropTag = (shiftY = 0) =>
      drawNameTag(snapX, dropTagY + shiftY, drop.name, nameColor, null, true);
    if (Array.isArray(hudQueue)) {
      hudQueue.push({
        sx: snapX,
        sy: dropTagY,
        priority: drop.rarity === 'legend' ? 88 : drop.rarity === 'hero' ? 72 : 35,
        draw: renderDropTag
      });
    } else {
      renderDropTag(0);
    }
  }

  function drawNpcEntity(npc, sx, sy, renderOpts = {}) {
    const gCtx = state.ctx;
    if (!gCtx || !npc) return false;
    const snapX = Math.round(sx);
    const snapY = Math.round(sy);
    if (!renderOpts.skipShadow) {
      drawShadowEllipse(snapX, snapY, 17, 8, 0.48);
    }
    applyCrispPixelContext(gCtx);
    const isPowerSaveNow = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());
    const npcAtlasKey = resolveEntityAtlasKey(npc);
    if (!isPowerSaveNow) {
      AtlasLoader.ensureLoaded?.(npcAtlasKey);
    }
    const drawnByExternal = !isPowerSaveNow
      ? AtlasLoader.drawReadyEntityFrame(gCtx, npcAtlasKey, {
          action: 'idle',
          elapsedMs: Math.max(0, (Number(state.worldTime) || 0) * 1000),
          direction: 'right',
          dx: snapX,
          dy: snapY
        })
      : false;

    let tagBaseY = snapY - 84;
    if (!drawnByExternal) {
      if (canUseOffscreenDomCanvas()) {
        const spr = SpriteBank.getActorSprite(npc.spriteId);
        const frameIdx = Math.abs(Math.floor(state.worldTime * 2)) % spr.frames.idle.length;
        const img = spr.frames.idle[frameIdx];
        const w = spr.w * spr.scale;
        const h = spr.h * spr.scale;
        gCtx.drawImage(
          img,
          Math.round(snapX - w * 0.5),
          Math.round(snapY - h + 10),
          Math.round(w),
          Math.round(h)
        );
        tagBaseY = snapY - h + 6;
      } else if (typeof gCtx.fillRect === 'function') {
        gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
        gCtx.fillRect(snapX - 11, snapY - 52, 22, 52);
        gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.venom_emerald;
        gCtx.fillRect(snapX - 10, snapY - 51, 20, 50);
        tagBaseY = snapY - 56;
      }
    }

    const renderNpcTag = (shiftY = 0) =>
      drawNameTag(snapX, Math.round(tagBaseY + shiftY), npc.name, '#4ade80', npc.roleTitle);
    if (Array.isArray(renderOpts.hudQueue)) {
      renderOpts.hudQueue.push({
        sx: snapX,
        sy: Math.round(tagBaseY),
        priority: 82,
        noStack: true,
        draw: renderNpcTag
      });
    } else {
      renderNpcTag(0);
    }
    return drawnByExternal;
  }

  function drawHeadlessMonsterFallback(gCtx, arch, dir, snapX, snapY) {
    if (!gCtx || typeof gCtx.fillRect !== 'function') return;
    const boxW = arch.isBoss ? 36 : 22;
    const boxH = arch.isBoss ? 72 : 44;
    const bodyCol = arch.isBoss
      ? VALTRA_PALETTE_BY_KEY.blood_crimson
      : arch.category === 'undead_fiend'
        ? VALTRA_PALETTE_BY_KEY.cloth_indigo
        : arch.category === 'small_beast'
          ? VALTRA_PALETTE_BY_KEY.leather_saddle
          : VALTRA_PALETTE_BY_KEY.flora_pine;
    const eyeCol = arch.isBoss
      ? VALTRA_PALETTE_BY_KEY.flame_amber
      : VALTRA_PALETTE_BY_KEY.blood_scarlet;
    const faceSign = dir === 'left' ? -1 : 1;

    gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
    gCtx.fillRect(snapX - Math.floor(boxW * 0.5) - 2, snapY - boxH - 2, boxW + 4, boxH + 2);
    gCtx.fillStyle = bodyCol;
    gCtx.fillRect(snapX - Math.floor(boxW * 0.5), snapY - boxH, boxW, boxH - 2);
    gCtx.fillStyle = eyeCol;
    gCtx.fillRect(snapX + faceSign * 4 - 2, snapY - boxH + 8, 4, 4);
  }

  function drawMonsterEntity(mob, sx, sy, renderOpts = {}) {
    const gCtx = state.ctx;
    if (!gCtx || !mob) return false;

    const tpl = mob.tpl || mob;
    const arch = resolveMonsterArchetype(mob);
    const snapX = Math.round(Number(sx) || 0);
    const snapY = Math.round(Number(sy) || 0);
    const isDying = Boolean(renderOpts.isDyingFade || Number(mob.hp) <= 0);
    const dir = Number(mob.facing) < 0 ? 'left' : 'right';

    const nowMs = Math.max(0, (Number(state.worldTime) || 0) * 1000);
    const hasHitTimestamp = Number.isFinite(Number(mob.lastHitAtMs));
    const hitReaction =
      !isDying && hasHitTimestamp
        ? computeVisualHitReaction({
            elapsedMs: Math.max(0, nowMs - Number(mob.lastHitAtMs)),
            dirX: Number.isFinite(Number(mob.hitScreenDirX))
              ? Number(mob.hitScreenDirX)
              : dir === 'left'
                ? 1
                : -1,
            dirY: Number.isFinite(Number(mob.hitScreenDirY)) ? Number(mob.hitScreenDirY) : 0,
            isCrit: Boolean(mob.lastHitCrit),
            isStun: Boolean(mob.lastHitStun || Number(mob.stunTimer) > 0),
            entity: mob
          })
        : null;
    const hitVisual = !isDying
      ? hitReaction && (hitReaction.flashActive || hitReaction.knockbackActive)
        ? {
            active: hitReaction.flashActive,
            flashAlpha: hitReaction.flashAlpha,
            offsetX: Math.round(hitReaction.visualOffsetX),
            offsetY: Math.round(hitReaction.visualOffsetY),
            tintColor: mob.lastHitCrit
              ? VALTRA_PALETTE_BY_KEY.holy_ivory
              : VALTRA_PALETTE_BY_KEY.blood_scarlet
          }
        : computeHitVisualOffset(mob.hitFlashTimer, {
            duration: HIT_REACTION_CONTRACT.hitFlashMs / 1000,
            seed: String(mob.uid || '').length
          })
      : { active: false, flashAlpha: 0, offsetX: 0, offsetY: 0 };

    // 몬스터 공격 스윙 모션(windup -> strike -> recovery) 방향성 전진 오프셋
    let mobLungeX = 0;
    let mobLungeY = 0;
    let mobAtkProgress = null;
    if (!isDying && ((Number(mob.attackAnimTimer) || 0) > 0 || mob.pose === 'attack')) {
      const playerRef = state.player;
      let tdx = dir === 'left' ? -1 : 1;
      let tdy = 0;
      if (playerRef && Number.isFinite(Number(playerRef.x)) && Number.isFinite(Number(playerRef.y))) {
        const pScr = worldToScreen(playerRef.x, playerRef.y);
        const sdx = pScr.sx - snapX;
        const sdy = pScr.sy - snapY;
        const sLen = Math.hypot(sdx, sdy);
        if (sLen > 1) {
          tdx = sdx / sLen;
          tdy = sdy / sLen;
        }
      }
      const atkDurMs = 340;
      const atkProgress =
        Number(mob.attackAnimTimer) > 0
          ? Math.max(0, Math.min(1, 1 - (Number(mob.attackAnimTimer) * 1000) / atkDurMs))
          : ((Number(mob.animTimer) || 0) * 3) % 1;
      mobAtkProgress = atkProgress;
      const lungePhase = resolveAttackMotionPhase({
        progress: atkProgress,
        swingArchetype: tpl?.attackType === 'bow' ? 'bow_shot' : tpl?.attackType === 'magic' ? 'staff_cast' : 'heavy_slash',
        baseDurationMs: atkDurMs,
        dirX: tdx,
        dirY: tdy
      });
      mobLungeX = Math.round(lungePhase.lungeOffsetX);
      mobLungeY = Math.round(lungePhase.lungeOffsetY);
    }

    const drawX = snapX + hitVisual.offsetX + mobLungeX;
    const drawY = snapY + hitVisual.offsetY + mobLungeY;

    const animState = isDying
      ? 'dead'
      : hitVisual.active
        ? 'hit'
        : mob.patternState?.state === 'telegraph'
          ? 'attack'
          : mob.pose === 'walk'
            ? 'move'
            : mob.pose || 'idle';
    const elapsedMs = isDying
      ? Math.max(0, Number(renderOpts.deathElapsedMs) || 0)
      : Math.max(0, (Number(mob.animTimer) || 0) * 1000);

    // 1) 발밑 그림자 타원 및 속박 고리 (월드 논리 좌표 정수 스냅 고정)
    if (!renderOpts.skipShadow) {
      drawShadowEllipse(snapX, snapY, arch.shadowRx, arch.shadowRy, isDying ? 0.24 : 0.5);
    }
    if (!isDying && Number(mob.bindTimer) > 0 && typeof gCtx.ellipse === 'function') {
      const bindPulse = 1 + Math.sin((state.worldTime || 0) * 7.5) * 1.4;
      gCtx.save();
      gCtx.strokeStyle = VALTRA_PALETTE_BY_KEY.venom_emerald;
      gCtx.lineWidth = 2;
      gCtx.beginPath();
      gCtx.ellipse(
        snapX,
        snapY,
        Math.max(10, arch.shadowRx + 2 + bindPulse),
        Math.max(5, arch.shadowRy + 1 + bindPulse * 0.5),
        0,
        0,
        Math.PI * 2
      );
      gCtx.stroke();
      gCtx.restore();
    }

    // 2) Stage 11 / Track B 외부 PNG 아틀라스 우선 → 미존재 시 32색 절차적 픽셀 스프라이트 폴백
    const isPowerSaveNow = Boolean(
      state.powerSaveActive || PowerSaveManager.isPowerSaveActive()
    );
    applyCrispPixelContext(gCtx);
    const mobAtlasKey = resolveEntityAtlasKey(mob);
    if (
      !isPowerSaveNow &&
      (!state.player || isWithinAoiRadius(state.player, mob, AOI_RADIUS_TILES))
    ) {
      AtlasLoader.ensureLoaded?.(mobAtlasKey);
    }

    const isTelegraphing = !isDying && mob.patternState?.state === 'telegraph';
    const extMobAction = isDying
      ? 'idle'
      : isTelegraphing
        ? 'cast'
        : mobAtkProgress !== null
          ? 'attack'
          : mob.pose === 'walk' || mob.pose === 'move'
            ? 'move'
            : 'idle';
    const mobTrack = !isDying
      ? atlasMotionTracker.advance(
          `mob_${mob.uid || mob.monsterId || mob.id || '0'}`,
          extMobAction,
          Number(state.worldTime) || 0
        )
      : { elapsedMs: 0 };
    let extMobProgress = isDying ? 0 : mobAtkProgress;
    if (isTelegraphing && Number(mob.patternState?.windupSec) > 0) {
      const rem = Number(mob.patternState?.windupRemaining ?? mob.patternState?.timer);
      if (Number.isFinite(rem)) {
        extMobProgress = Math.max(
          0,
          Math.min(0.999, 1 - rem / Number(mob.patternState.windupSec))
        );
      }
    }

    const drawnByExternal = !isPowerSaveNow
      ? AtlasLoader.drawReadyEntityFrame(gCtx, mobAtlasKey, {
          action: extMobAction,
          elapsedMs: mobTrack.elapsedMs,
          progress: extMobProgress,
          direction: dir,
          dx: drawX,
          dy: drawY,
          alpha: isDying ? Math.max(0, 1 - elapsedMs / 280) : null,
          flashAlpha: !isDying && hitVisual.active ? hitVisual.flashAlpha : 0,
          tintColor: hitVisual.tintColor || VALTRA_PALETTE_BY_KEY.holy_ivory
        })
      : false;
    const atlasOpts = hitVisual.active
      ? { ...(renderOpts.atlasOptions || {}), flashAlpha: hitVisual.flashAlpha }
      : renderOpts.atlasOptions || {};
    const preferCustomSpriteBank =
      !drawnByExternal &&
      canUseOffscreenDomCanvas() &&
      Boolean(SpriteBank.hasCustomActorSprite?.(mob.monsterId));
    const drawnByAtlas =
      drawnByExternal ||
      (!preferCustomSpriteBank &&
        drawMonsterSprite(
          gCtx,
          mob,
          animState,
          dir,
          elapsedMs,
          drawX,
          drawY,
          atlasOpts
        ));

    if (!drawnByAtlas) {
      if (canUseOffscreenDomCanvas()) {
        const spr = SpriteBank.getActorSprite(tpl?.sprite || mob.monsterId || arch.monsterId);
        const legacyPose = mob.pose === 'move' ? 'walk' : mob.pose;
        const frames = spr.frames[legacyPose] || spr.frames.idle;
        const speed = legacyPose === 'walk' ? 7 : legacyPose === 'attack' ? 10 : 2.5;
        const fIdx = Math.abs(Math.floor((Number(mob.animTimer) || 0) * speed)) % frames.length;
        const img = frames[fIdx];
        const w = Math.round(spr.w * spr.scale);
        const h = Math.round(spr.h * spr.scale);

        gCtx.save();
        applyCrispPixelContext(gCtx);
        if (isDying) {
          gCtx.globalAlpha = Math.max(0, 1 - elapsedMs / 280);
        }
        gCtx.translate(drawX, drawY + 10);
        if (dir === 'left') gCtx.scale(-1, 1);
        gCtx.drawImage(img, Math.round(-w * 0.5), -h, w, h);

        if (!isDying && hitVisual.active) {
          const whiteImg = spr.white[legacyPose]?.[fIdx] || spr.white.idle[0];
          gCtx.globalAlpha = hitVisual.flashAlpha;
          gCtx.drawImage(whiteImg, Math.round(-w * 0.5), -h, w, h);
        }
        gCtx.restore();
      } else {
        drawHeadlessMonsterFallback(gCtx, arch, dir, drawX, drawY);
        if (!isDying && hitVisual.active && typeof gCtx.fillRect === 'function') {
          const boxW = arch.isBoss ? 36 : 22;
          const boxH = arch.isBoss ? 72 : 44;
          gCtx.save?.();
          gCtx.globalAlpha = hitVisual.flashAlpha;
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
          gCtx.fillRect(drawX - Math.floor(boxW * 0.5), drawY - boxH, boxW, boxH - 2);
          gCtx.restore?.();
        }
      }
    }

    if (isDying) {
      return drawnByAtlas;
    }

    // 2.5) [Phase C11] 밤 시간대 12타일 가시 반경 내 폭주 언데드 2px 쌍둥이 진홍색 안광 & 검붉은 아지랑이 입자 (절전 활성 시 생략)
    const activeMap = state.player ? GameData.MAPS[state.player.mapId] : null;
    if (
      !isPowerSaveNow &&
      typeof gCtx.fillRect === 'function' &&
      (!state.player || isWithinAoiRadius(state.player, mob, AOI_RADIUS_TILES))
    ) {
      const frenzyState = computeNightUndeadFrenzy({
        monster: mob,
        worldPhase: state.worldClock?.phaseId || 'day',
        inSafeZone: Boolean(activeMap?.isSafeZone)
      });
      if (frenzyState.isFrenzied) {
        const wTime = Number(state.worldTime) || 0;
        const seedPhase = ((String(mob.uid || '').charCodeAt(0) || 0) % 7) * 0.9;
        const headOffsetY = drawnByExternal && arch.isBoss
          ? 106
          : arch.isBoss
            ? 50
            : tpl?.size === 'small'
              ? 25
              : 34;
        const faceOffset = (dir === 'left' ? -1 : 1) * (arch.isBoss ? 2 : 1);
        const eyeBaseX = Math.round(drawX + faceOffset);
        const eyeBaseY = Math.round(drawY - headOffsetY);
        const eyeGap = arch.isBoss ? 4 : 3;

        gCtx.save?.();
        // 옅은 검붉은 아지랑이 입자 2개 (1px~2px 픽셀 상승)
        gCtx.globalAlpha = 0.42;
        for (let hIdx = 0; hIdx < 2; hIdx += 1) {
          const cycle = ((wTime * 1.45 + seedPhase + hIdx * 0.5) % 1 + 1) % 1;
          const hx = Math.round(
            drawX + Math.sin(wTime * 3.2 + seedPhase + hIdx * 2.1) * (arch.isBoss ? 14 : 5)
          );
          const hy = Math.round(eyeBaseY + 6 - cycle * (arch.isBoss ? 14 : 10));
          gCtx.fillStyle =
            hIdx === 0
              ? VALTRA_PALETTE_BY_KEY.blood_crimson
              : VALTRA_PALETTE_BY_KEY.shadow_crypt;
          gCtx.fillRect(hx, hy, 2, 2);
        }

        // 외부 고디테일 보스 시트는 자체 안광이 내장되어 있으므로 저해상도 사각 점 오버레이는 절차적 폴백 시에만 표시
        if (!drawnByExternal) {
          const pulseAlpha = 0.78 + 0.22 * Math.sin(wTime * 7.2 + seedPhase);
          gCtx.globalAlpha = pulseAlpha * 0.45;
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.blood_crimson;
          gCtx.fillRect(eyeBaseX - eyeGap - 1, eyeBaseY - 1, 4, 4);
          gCtx.fillRect(eyeBaseX + eyeGap - 2, eyeBaseY - 1, 4, 4);

          gCtx.globalAlpha = pulseAlpha;
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.blood_scarlet;
          gCtx.fillRect(eyeBaseX - eyeGap, eyeBaseY, 2, 2);
          gCtx.fillRect(eyeBaseX + eyeGap - 1, eyeBaseY, 2, 2);
        }
        gCtx.restore?.();
      }
    }

    // 3) 기절 표시, HP 바 및 이름표 (화면 픽셀 기준 최소 크기 하한선 + 밀집 겹침 완화)
    const isTargeted = state.actorState?.targetMonster === mob;
    const renderMonsterHud = (stackShiftY = 0) => {
      const readMetrics = computeReadabilityMetrics(state.camera?.zoom || 1);
      const shiftY = Math.round(Number(stackShiftY) || 0);
      if (Number(mob.stunTimer) > 0) {
        const ringY = Math.round(snapY - arch.hudOffsetY + shiftY + 6);
        if (typeof gCtx.ellipse === 'function') {
          gCtx.save();
          gCtx.strokeStyle = 'rgba(242, 201, 76, 0.55)';
          gCtx.lineWidth = 1.4;
          gCtx.beginPath();
          gCtx.ellipse(snapX, ringY, 17, 5.5, 0, 0, Math.PI * 2);
          gCtx.stroke();
          gCtx.restore();
        }
        for (let s = 0; s < 3; s++) {
          const ang = (state.worldTime || 0) * 7 + (s * Math.PI * 2) / 3;
          const starX = Math.round(snapX + Math.cos(ang) * 17);
          const starY = Math.round(ringY + Math.sin(ang) * 5.5);
          const trailAng = ang - 0.36;
          const trailX = Math.round(snapX + Math.cos(trailAng) * 17);
          const trailY = Math.round(ringY + Math.sin(trailAng) * 5.5);
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_antique;
          gCtx.fillRect(trailX - 1, trailY - 1, 3, 3);
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
          gCtx.fillRect(starX - 3, starY - 1, 7, 3);
          gCtx.fillRect(starX - 1, starY - 3, 3, 7);
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
          gCtx.fillRect(starX - 2, starY, 5, 1);
          gCtx.fillRect(starX, starY - 2, 1, 5);
          gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
          gCtx.fillRect(starX, starY, 1, 1);
        }
      }

      const maxHp = Math.max(1, Number(mob.maxHp ?? tpl?.hp) || 1);
      const curHp = Math.max(0, Number(mob.hp) || 0);
      const hpRatio = Math.min(1, curHp / maxHp);
      const minBarW = arch.isBoss ? readMetrics.minBossHpBarWidthPx : readMetrics.minHpBarWidthPx;
      const barW = Math.max(arch.hpBarWidth, minBarW);
      const barH = readMetrics.hpBarHeightPx;
      const barY = Math.round(snapY - arch.hudOffsetY + shiftY);
      const barX = Math.round(snapX - barW * 0.5);

      if (curHp < maxHp || arch.isBoss || isTargeted) {
        gCtx.fillStyle = 'rgba(0,0,0,0.88)';
        gCtx.fillRect(barX - 1, barY - 1, barW + 2, barH + 2);
        gCtx.fillStyle = arch.isBoss
          ? VALTRA_PALETTE_BY_KEY.flame_amber
          : VALTRA_PALETTE_BY_KEY.blood_scarlet;
        gCtx.fillRect(barX, barY, Math.round(barW * hpRatio), barH);
      }

      const mobName = tpl?.name || arch.label;
      const mobLevel = tpl?.level ?? 1;
      const mobLabel = arch.isBoss
        ? `☠ ${mobName} (보스)`
        : mob.isSummonedMinion
          ? `[소환] Lv.${mobLevel} ${mobName}`
          : `Lv.${mobLevel} ${mobName}`;
      const mobColor = arch.isBoss
        ? VALTRA_PALETTE_BY_KEY.gold_legend
        : mob.isSummonedMinion
          ? '#d8b4fe'
          : isTargeted
            ? '#fef08a'
            : '#fca5a5';

      const castSubLabel =
        mob.patternState?.state === 'telegraph' && mob.patternState.activeTelegraph?.name
          ? `⚠ ${mob.patternState.activeTelegraph.name}`
          : null;

      const nameGap = Math.max(6, Math.round(readMetrics.compactNameFontPx * 0.45));
      drawNameTag(snapX, barY - nameGap, mobLabel, mobColor, castSubLabel, !arch.isBoss);
    };

    if (Array.isArray(renderOpts.hudQueue)) {
      renderOpts.hudQueue.push({
        sx: snapX,
        sy: snapY - arch.hudOffsetY,
        priority: arch.isBoss ? 95 : isTargeted ? 90 : 50,
        draw: renderMonsterHud
      });
    } else {
      renderMonsterHud(0);
    }
    return drawnByAtlas;
  }

  function drawHeadlessCharacterFallback(gCtx, visual, snapX, snapY) {
    if (!gCtx || typeof gCtx.fillRect !== 'function') return;
    const bodyCol = visual.isPolymorphed
      ? VALTRA_PALETTE_BY_KEY.gold_antique
      : visual.classId === 'elf'
        ? VALTRA_PALETTE_BY_KEY.flora_pine
        : visual.classId === 'wizard'
          ? VALTRA_PALETTE_BY_KEY.cloth_indigo
          : visual.classId === 'dark'
            ? VALTRA_PALETTE_BY_KEY.shadow_obsidian
            : VALTRA_PALETTE_BY_KEY.steel_blade;
    const accentCol = visual.isPolymorphed
      ? VALTRA_PALETTE_BY_KEY.arcane_violet
      : visual.classId === 'elf'
        ? VALTRA_PALETTE_BY_KEY.gold_legend
        : visual.classId === 'wizard'
          ? VALTRA_PALETTE_BY_KEY.arcane_violet
          : visual.classId === 'dark'
            ? VALTRA_PALETTE_BY_KEY.blood_scarlet
            : VALTRA_PALETTE_BY_KEY.blood_crimson;
    const boxW = visual.isPolymorphed ? 28 : 22;
    const boxH = visual.isPolymorphed ? 62 : 52;

    gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
    gCtx.fillRect(snapX - Math.floor(boxW * 0.5) - 2, snapY - boxH - 2, boxW + 4, boxH + 2);
    gCtx.fillStyle = bodyCol;
    gCtx.fillRect(snapX - Math.floor(boxW * 0.5), snapY - boxH, boxW, boxH - 2);
    gCtx.fillStyle = accentCol;
    gCtx.fillRect(snapX + visual.facing * 4 - 3, snapY - boxH + 10, 6, 6);
  }

  function drawPlayerShadowAndFootRings(snapX, snapY) {
    const gCtx = state.ctx;
    const player = state.player;
    if (!gCtx || !player) return;

    const visual = resolveCharacterSpriteState({
      player,
      actorState: state.actorState || { pose: 'idle', animTimer: 0, facing: 1, hitFlashTimer: 0 },
      derivedStats: state.derivedStats || { atkSpeedMult: 1, moveSpeedMult: 1 },
      prevFacing: prevPlayerRenderTrack.facing,
      isoSpace: true,
      registry: SpriteAtlas
    });
    const meta = visual.meta;

    drawShadowEllipse(snapX, snapY, meta.shadowRx, meta.shadowRy, 0.52);

    // [Phase C48/C50] 5세트 착용 완성 시 직업 전용 발밑 시그니처 세트 오라(VFX) 발현 (절전 시 생략)
    const activeSetMods = state.derivedStats?.setModifiers;
    const isPsFoot = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());
    if (!isPsFoot && activeSetMods?.activeAuraId) {
      const auraT = Number(state.worldTime) || 0;
      const pulse = 1 + Math.sin(auraT * 3.8) * 0.06;
      const rxOuter = (meta.shadowRx + 9) * pulse;
      const ryOuter = (meta.shadowRy + 4.5) * pulse;
      const colPrimary = activeSetMods.activeAuraColor || '#ffd166';
      const colSecondary = activeSetMods.activeAuraSecondaryColor || '#f59e0b';

      gCtx.save();
      if (typeof gCtx.createRadialGradient === 'function') {
        const sGlow = gCtx.createRadialGradient(snapX, snapY, 2, snapX, snapY, rxOuter * 1.25);
        sGlow.addColorStop(0, `${colPrimary}38`);
        sGlow.addColorStop(0.65, `${colSecondary}1f`);
        sGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        gCtx.fillStyle = sGlow;
        gCtx.beginPath();
        gCtx.ellipse(snapX, snapY, rxOuter * 1.25, ryOuter * 1.25, 0, 0, Math.PI * 2);
        gCtx.fill();
      }

      gCtx.strokeStyle = colPrimary;
      gCtx.globalAlpha = 0.72;
      gCtx.lineWidth = 1.8;
      gCtx.beginPath();
      gCtx.ellipse(snapX, snapY, rxOuter, ryOuter, 0, 0, Math.PI * 2);
      gCtx.stroke();

      gCtx.strokeStyle = colSecondary;
      gCtx.globalAlpha = 0.52;
      gCtx.lineWidth = 1.2;
      gCtx.beginPath();
      gCtx.ellipse(snapX, snapY, rxOuter * 0.74, ryOuter * 0.74, 0, 0, Math.PI * 2);
      gCtx.stroke();

      // 직업별 고유 회전 문양 포인트 (성채 4방위 방패점 / 엘프 3정령잎 / 마법사 6성좌룬 / 암살자 4환영인)
      const nodeCount =
        activeSetMods.activeAuraId === 'aura_set_wizard_nebula'
          ? 6
          : activeSetMods.activeAuraId === 'aura_set_elf_windstalker'
            ? 3
            : 4;
      const rotSpeed =
        activeSetMods.activeAuraId === 'aura_set_dark_phantom'
          ? -2.6
          : activeSetMods.activeAuraId === 'aura_set_elf_windstalker'
            ? 2.4
            : 1.5;
      gCtx.fillStyle = colPrimary;
      gCtx.globalAlpha = 0.86;
      for (let ni = 0; ni < nodeCount; ni += 1) {
        const ang = auraT * rotSpeed + (ni * Math.PI * 2) / nodeCount;
        const nx = snapX + Math.cos(ang) * rxOuter;
        const ny = snapY + Math.sin(ang) * ryOuter;
        gCtx.beginPath();
        gCtx.arc(nx, ny, 2.2, 0, Math.PI * 2);
        gCtx.fill();
      }
      gCtx.restore();
    }

    const hasStage2Haste = Number(player.buffs?.hasteStage2RemainSec) > 0;
    const hasAnyHaste =
      hasStage2Haste ||
      Number(player.buffs?.hasteStage1RemainSec) > 0 ||
      Number(player.buffs?.hasteRemainSec) > 0;
    if (hasAnyHaste) {
      gCtx.save();
      gCtx.strokeStyle = hasStage2Haste
        ? 'rgba(242, 201, 76, 0.52)'
        : 'rgba(74, 222, 128, 0.45)';
      gCtx.lineWidth = hasStage2Haste ? 2.1 : 1.8;
      gCtx.beginPath();
      gCtx.ellipse(snapX, snapY, meta.shadowRx + 2, meta.shadowRy + 1.5, 0, 0, Math.PI * 2);
      gCtx.stroke();
      gCtx.restore();
    }

    if (visual.isPolymorphed) {
      const polyPulse = 1 + Math.sin((state.worldTime || 0) * 6) * 1.5;
      gCtx.save();
      gCtx.strokeStyle = 'rgba(242, 201, 76, 0.52)';
      gCtx.lineWidth = 2;
      gCtx.beginPath();
      gCtx.ellipse(
        snapX,
        snapY,
        meta.shadowRx + 3 + polyPulse,
        meta.shadowRy + 1.8 + polyPulse * 0.5,
        0,
        0,
        Math.PI * 2
      );
      gCtx.stroke();
      gCtx.restore();
    }
  }

  function drawPlayerEntity(sx, sy, renderOpts = {}) {
    const gCtx = state.ctx;
    const player = state.player;
    if (!gCtx || !player) return false;

    const derivedStats = state.derivedStats || {
      atkSpeedMult: 1,
      moveSpeedMult: 1,
      weaponEnchant: 0,
      maxHp: Math.max(1, Number(player.hp) || 100)
    };
    const actorState = state.actorState || {
      pose: 'idle',
      animTimer: 0,
      facing: 1,
      hitFlashTimer: 0
    };

    const currentMapId = String(player.mapId || '');
    const prevPos =
      prevPlayerRenderTrack.mapId === currentMapId &&
      Number.isFinite(prevPlayerRenderTrack.x) &&
      Number.isFinite(prevPlayerRenderTrack.y)
        ? { x: prevPlayerRenderTrack.x, y: prevPlayerRenderTrack.y }
        : null;

    const visual = resolveCharacterSpriteState({
      player,
      actorState,
      derivedStats,
      prevPos,
      prevFacing: prevPlayerRenderTrack.facing,
      isoSpace: true,
      registry: SpriteAtlas
    });

    const prevTrail = Array.isArray(prevPlayerRenderTrack.trail) ? prevPlayerRenderTrack.trail : [];
    const lastTrailSampleAt = Number(prevPlayerRenderTrack.lastTrailSampleAt) || 0;
    const curWorldSec = Number(state.worldTime) || 0;
    let nextTrail = prevPlayerRenderTrack.mapId === currentMapId ? prevTrail : [];
    if (
      prevPos &&
      Math.hypot(Number(player.x) - prevPos.x, Number(player.y) - prevPos.y) > 0.002 &&
      curWorldSec - lastTrailSampleAt >= 0.045
    ) {
      nextTrail = [{ x: prevPos.x, y: prevPos.y }, ...(nextTrail.slice(0, 1))];
    }

    prevPlayerRenderTrack = {
      mapId: currentMapId,
      x: Number(player.x),
      y: Number(player.y),
      facing: visual.direction,
      trail: nextTrail,
      lastTrailSampleAt: nextTrail !== prevTrail ? curWorldSec : lastTrailSampleAt
    };

    const snapX = Math.round(Number(sx) || 0);
    const snapY = Math.round(Number(sy) || 0);
    const nowMs = Math.max(0, (Number(state.worldTime) || 0) * 1000);
    const hasPlayerHitTs = Number.isFinite(Number(actorState.lastHitAtMs));
    const playerHitReaction = hasPlayerHitTs
      ? computeVisualHitReaction({
          elapsedMs: Math.max(0, nowMs - Number(actorState.lastHitAtMs)),
          dirX: Number.isFinite(Number(actorState.hitScreenDirX))
            ? Number(actorState.hitScreenDirX)
            : -visual.facing,
          dirY: Number.isFinite(Number(actorState.hitScreenDirY))
            ? Number(actorState.hitScreenDirY)
            : 0,
          isCrit: Boolean(actorState.lastHitCrit),
          isStun: Boolean(Number(actorState.stunTimer) > 0),
          entity: player
        })
      : null;
    const hitVisual =
      playerHitReaction && (playerHitReaction.flashActive || playerHitReaction.knockbackActive)
        ? {
            active: playerHitReaction.flashActive,
            flashAlpha: playerHitReaction.flashAlpha,
            offsetX: Math.round(playerHitReaction.visualOffsetX),
            offsetY: Math.round(playerHitReaction.visualOffsetY),
            tintColor: VALTRA_PALETTE_BY_KEY.blood_scarlet
          }
        : computeHitVisualOffset(actorState.hitFlashTimer, {
            duration: HIT_REACTION_CONTRACT.hitFlashMs / 1000,
            isPlayer: true
          });

    let targetScreenDirX = null;
    let targetScreenDirY = null;
    const activeTarget = actorState.targetMonster;
    if (
      activeTarget &&
      Number(activeTarget.hp) > 0 &&
      Number.isFinite(Number(activeTarget.x)) &&
      Number.isFinite(Number(activeTarget.y))
    ) {
      const tPos = worldToScreen(activeTarget.x, activeTarget.y);
      const sdx = tPos.sx - snapX;
      const sdy = tPos.sy - snapY;
      const sLen = Math.hypot(sdx, sdy);
      if (sLen > 1) {
        targetScreenDirX = sdx / sLen;
        targetScreenDirY = sdy / sLen;
      }
    }

    const motionDesc = resolveMotionRenderDescriptor({
      pose: actorState.pose,
      animTimer: actorState.animTimer,
      attackAnimTimer: actorState.attackAnimTimer,
      castAnimTimer: actorState.castAnimTimer,
      attackDurationSec: actorState.lastAttackAnimDurSec || undefined,
      castDurationSec: actorState.lastCastAnimDurSec || undefined,
      facing: visual.facing,
      dirX: targetScreenDirX,
      dirY: targetScreenDirY,
      speedMultiplier: derivedStats.atkSpeedMult || 1.0,
      skillId: actorState.lastActionSkillId || null,
      classId: visual.classId,
      isPolymorphed: visual.isPolymorphed
    });
    const drawX = snapX + hitVisual.offsetX + motionDesc.offsetX;
    const drawY = snapY + hitVisual.offsetY + motionDesc.offsetY;
    const meta = visual.meta;

    // 1) 발밑 그림자 타원 및 가속·변신 발판 링 (논리 좌표 고정)
    if (!renderOpts.skipShadow) {
      drawPlayerShadowAndFootRings(snapX, snapY);
    }

    // 1-b) 3계열 모션(이동·공격·시전) 에셋 비의존 기본 연출 분기 (cast 발밑 룬링은 스프라이트 하단)
    if (motionDesc.actionKey === 'cast' || motionDesc.actionKey === 'move') {
      drawMotionCueOverlay(gCtx, motionDesc, snapX, snapY, meta);
    }

    // 1-c) Phase C10: 1·2단 가속 발밑 바람 티끌 · 2프레임 반투명 잔상 · 무기 끝 광채 (절전 시 생략)
    const isPowerSaveNow = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());
    const localHasteTier =
      Number(player.buffs?.hasteStage2RemainSec) > 0
        ? 2
        : Number(player.buffs?.hasteStage1RemainSec) > 0 || Number(player.buffs?.hasteRemainSec) > 0
          ? 1
          : 0;
    const activeTacticalFormId =
      Number(player.buffs?.tacticalFormRemainSec) > 0 &&
      isValidTacticalFormId(player.buffs?.tacticalFormId)
        ? player.buffs.tacticalFormId
        : null;
    const visualTacticalFormId = resolveVisualTacticalFormId(activeTacticalFormId);

    if (!isPowerSaveNow && localHasteTier > 0 && typeof SpriteBank.drawHasteVisualEffects === 'function') {
      const trailScreenPoints = (prevPlayerRenderTrack.trail || []).map((pt) => worldToScreen(pt.x, pt.y));
      SpriteBank.drawHasteVisualEffects(gCtx, {
        drawX,
        drawY,
        snapX,
        snapY,
        facing: visual.facing,
        classId: player.classId,
        hasteTier: localHasteTier,
        isMoving: motionDesc.actionKey === 'move',
        trailScreenPoints,
        worldTime: Number(state.worldTime) || 0,
        powerSave: isPowerSaveNow,
        formId: activeTacticalFormId
      });
    }

    // 2) Phase C10 전술 형상(트랙 B 고디테일 외부 PNG 아틀라스 우선 -> 절차적 스탬프 폴백)
    //    -> Stage 11 외부 아틀라스 -> 절차적 픽셀 스프라이트 폴백
    applyCrispPixelContext(gCtx);
    const activeSpriteState = motionDesc.spriteState || visual.state;
    const syncedFrameIdx =
      motionDesc.actionKey === 'attack' || motionDesc.actionKey === 'cast'
        ? Math.min(3, Math.max(0, Math.floor(motionDesc.progress * 4)))
        : visual.frameIndex;

    const playerFrameReq = buildFrameRequest({
      motionDesc,
      tracker: atlasMotionTracker,
      entityId: 'local_player',
      nowSec: Number(state.worldTime) || 0,
      derived: derivedStats
    });

    const hitFlashAlpha =
      visual.hitFlashing || hitVisual.active
        ? (hitVisual.active ? hitVisual.flashAlpha : 0.68)
        : 0;
    const hitTintColor = hitVisual.tintColor || VALTRA_PALETTE_BY_KEY.holy_ivory;

    let drawnByExternalTacticalForm = false;
    if (visualTacticalFormId) {
      AtlasLoader.ensureLoaded?.(visualTacticalFormId);
      const tfDy =
        motionDesc.actionKey === 'move'
          ? snapY + hitVisual.offsetY + 10
          : drawY + 10;
      const tfDraw = drawActorAtlasFrame(
        gCtx,
        AtlasLoader,
        visualTacticalFormId,
        playerFrameReq,
        {
          direction: visual.direction,
          dx: drawX,
          dy: tfDy,
          flashAlpha: hitFlashAlpha,
          tintColor: hitTintColor
        },
        { powerSave: isPowerSaveNow }
      );
      drawnByExternalTacticalForm = tfDraw.drawn;
    }

    const drawnByTacticalForm =
      drawnByExternalTacticalForm ||
      (visualTacticalFormId && typeof SpriteBank.drawTacticalFormActor === 'function'
        ? SpriteBank.drawTacticalFormActor(
            gCtx,
            visualTacticalFormId,
            activeSpriteState,
            syncedFrameIdx,
            drawX,
            drawY,
            {
              direction: visual.direction,
              facing: visual.facing,
              worldTime: Number(state.worldTime) || 0,
              powerSave: isPowerSaveNow,
              flashAlpha: hitFlashAlpha,
              tintColor: hitTintColor
            }
          )
        : false);

    const playerAtlasKey = resolveActorAtlasKey({
      classId: player.classId,
      polymorph: player.polymorph,
      polyId: player.polyId,
      equipment: player.equipment,
      weaponEnchant: derivedStats.weaponEnchant
    });
    if (!drawnByTacticalForm && !isPowerSaveNow) {
      AtlasLoader.ensureLoaded?.(playerAtlasKey);
    }
    const playerDraw = !drawnByTacticalForm
      ? drawActorAtlasFrame(
          gCtx,
          AtlasLoader,
          playerAtlasKey,
          playerFrameReq,
          {
            direction: visual.direction,
            dx: drawX,
            dy: drawY + 6,
            flashAlpha: hitFlashAlpha,
            tintColor: hitTintColor
          },
          { powerSave: isPowerSaveNow }
        )
      : { drawn: false };
    const drawnByExternal = playerDraw.drawn;
    const drawnByProceduralAtlas =
      !drawnByTacticalForm && !drawnByExternal && visual.sheetId
        ? drawAtlasSprite(
            visual.sheetId,
            activeSpriteState,
            syncedFrameIdx,
            drawX,
            drawY,
            {
              direction: visual.direction
            }
          )
        : false;
    const drawnByAtlas = drawnByTacticalForm || drawnByExternal || drawnByProceduralAtlas;

    let legacySpr = null;
    let legacyFrameIdx = 0;
    if (!drawnByAtlas) {
      if (canUseOffscreenDomCanvas()) {
        const legacyKey = visual.isPolymorphed
          ? `poly_${player.polymorph?.activeId || 'oblivion_knight'}`
          : visual.classId;
        legacySpr = SpriteBank.getActorSprite(legacyKey);
        const frames = legacySpr.frames[motionDesc.spriteState || visual.state] || legacySpr.frames.idle;
        legacyFrameIdx = visual.frameIndex % frames.length;
        const img = frames[legacyFrameIdx];
        const w = Math.round(legacySpr.w * legacySpr.scale);
        const h = Math.round(legacySpr.h * legacySpr.scale);
        gCtx.save();
        applyCrispPixelContext(gCtx);
        gCtx.translate(drawX, drawY + 10);
        if (visual.facing < 0) gCtx.scale(-1, 1);
        gCtx.drawImage(img, Math.round(-w * 0.5), -h, w, h);
        gCtx.restore();
      } else {
        drawHeadlessCharacterFallback(gCtx, visual, drawX, drawY);
      }
    }

    // 2-b) 물리공격 전방 호(arc) 연출은 스프라이트 전면 배치 (시전 룬링과 상호 배타)
    if (motionDesc.actionKey === 'attack') {
      drawMotionCueOverlay(gCtx, motionDesc, drawX, drawY, meta);
    }

    // 2-c) 소환 활성 동행체(사역마·원소 정령) 32색 절차적 추종/부유 드로잉 (절전 시 생략)
    const activeCompanionId = resolvePresenceCompanionId(player, GameData.COMPANIONS_BY_ID);
    if (activeCompanionId) {
      const companionShadow =
        canUseOffscreenDomCanvas() && typeof SpriteBank.getContactShadowSprite === 'function'
          ? SpriteBank.getContactShadowSprite(8)
          : null;
      drawCompanionSmart(gCtx, activeCompanionId, drawX, drawY, {
        atlasLoader: AtlasLoader,
        facing: visual.facing,
        ownerMoving: motionDesc.actionKey === 'move',
        worldTime: Number(state.worldTime) || 0,
        attackAnimTimer: Number(actorState.companionAttackAnimTimer) || 0,
        scale: 2,
        contactShadowStamp: companionShadow,
        powerSave: isPowerSaveNow
      });
    }

    drawActiveSkillBuffAuras(gCtx, player.buffs, drawX, drawY, {
      worldTime: Number(state.worldTime) || 0,
      powerSave: isPowerSaveNow
    });

    // 3) 고강화 무기/변신 오라 및 피격 히트 플래시 연출
    if (visual.isPolymorphed && typeof gCtx.createRadialGradient === 'function') {
      const auraY = drawY - Math.round(meta.hudOffsetY * 0.52);
      gCtx.save();
      const polyGlow = gCtx.createRadialGradient(drawX, auraY, 4, drawX, auraY, 34);
      polyGlow.addColorStop(0, 'rgba(124, 58, 237, 0.20)');
      polyGlow.addColorStop(0.6, 'rgba(242, 201, 76, 0.12)');
      polyGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      gCtx.fillStyle = polyGlow;
      gCtx.beginPath();
      gCtx.arc(drawX, auraY, 34, 0, Math.PI * 2);
      gCtx.fill();
      gCtx.restore();
    }

    const wpEnchant = Number(derivedStats.weaponEnchant) || 0;
    if (wpEnchant >= 7) {
      drawWeaponBladeAura(gCtx, {
        weaponEnchant: wpEnchant,
        classId: visual.classId,
        isPolymorphed: visual.isPolymorphed,
        tacticalFormId: visualTacticalFormId,
        drawX,
        drawY,
        facing: visual.facing,
        worldTime: Number(state.worldTime) || 0,
        actionKey: motionDesc.actionKey,
        attackProgress: motionDesc.progress,
        meta,
        powerSave: isPowerSaveNow
      });
    }

    if (!drawnByTacticalForm && (visual.hitFlashing || hitVisual.active)) {
      const flashAlpha = hitVisual.active ? hitVisual.flashAlpha : 0.68;
      if (drawnByExternal) {
        AtlasLoader.drawReadyEntityFrame(gCtx, playerAtlasKey, {
          action: playerFrameReq.action,
          elapsedMs: playerFrameReq.elapsedMs,
          progress: playerFrameReq.progress,
          speedMult: playerFrameReq.speedMult,
          direction: visual.direction,
          dx: drawX,
          dy: drawY,
          alpha: Math.min(0.45, flashAlpha * 0.5)
        });
      } else if (drawnByProceduralAtlas) {
        drawAtlasSprite(visual.sheetId, visual.state, visual.frameIndex, drawX, drawY, {
          direction: visual.direction,
          silhouetteColor: hitVisual.tintColor || VALTRA_PALETTE_BY_KEY.holy_ivory,
          alpha: flashAlpha
        });
      } else if (legacySpr) {
        const flashSet =
          hitVisual.tintColor === VALTRA_PALETTE_BY_KEY.blood_scarlet && legacySpr.crimson
            ? legacySpr.crimson
            : legacySpr.white;
        const whiteImg =
          flashSet[visual.state]?.[legacyFrameIdx] || legacySpr.white.idle[0];
        const w = Math.round(legacySpr.w * legacySpr.scale);
        const h = Math.round(legacySpr.h * legacySpr.scale);
        gCtx.save();
        gCtx.translate(drawX, drawY + 10);
        if (visual.facing < 0) gCtx.scale(-1, 1);
        gCtx.globalAlpha = flashAlpha;
        gCtx.drawImage(whiteImg, Math.round(-w * 0.5), -h, w, h);
        gCtx.restore();
      } else if (typeof gCtx.fillRect === 'function') {
        const boxW = visual.isPolymorphed ? 28 : 22;
        const boxH = visual.isPolymorphed ? 62 : 52;
        gCtx.save?.();
        gCtx.globalAlpha = flashAlpha;
        gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
        gCtx.fillRect(drawX - Math.floor(boxW * 0.5), drawY - boxH, boxW, boxH - 2);
        gCtx.restore?.();
      }
    }

    // 4) 캐릭터 머리 위 체력바·이름표 (화면 픽셀 기준 최소 크기 하한선 + 최우선 위치 고정)
    const renderPlayerHud = (stackShiftY = 0) => {
      const readMetrics = computeReadabilityMetrics(state.camera?.zoom || 1);
      const maxHp = Math.max(1, Number(derivedStats.maxHp ?? player.maxHp ?? player.hp) || 1);
      const curHp = Math.max(0, Math.min(maxHp, Number(player.hp) || 0));
      const hpRatio = curHp / maxHp;
      const barW = Math.max(visual.hpBarWidth, readMetrics.minHpBarWidthPx);
      const barH = readMetrics.hpBarHeightPx;
      const barY = Math.round(snapY - visual.hudOffsetY + (Number(stackShiftY) || 0));
      const barX = Math.round(snapX - barW * 0.5);

      gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
      gCtx.fillRect(barX - 1, barY - 1, barW + 2, barH + 2);
      gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.shadow_umbral;
      gCtx.fillRect(barX, barY, barW, barH);
      gCtx.fillStyle =
        hpRatio <= 0.3
          ? VALTRA_PALETTE_BY_KEY.blood_scarlet
          : visual.isPolymorphed
            ? VALTRA_PALETTE_BY_KEY.gold_legend
            : VALTRA_PALETTE_BY_KEY.venom_emerald;
      gCtx.fillRect(barX, barY, Math.round(barW * hpRatio), barH);

      if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return;
      const alignStyle = {
        ...resolveAlignmentNameplatePalette(player.alignment ?? 500),
        isSanctuaryHolder: Boolean(player.isSanctuaryHolder)
      };
      const trans = resolveTranscendenceRank(player.level, player.ancientRelic ?? player.ancient_relic);
      const transPrefix = trans.active ? `[${trans.badgeText}] ` : '';
      const titlePrefix = wpEnchant >= 7 ? `[+${wpEnchant}] ` : '';
      const nameGap = Math.max(6, Math.round(readMetrics.nameFontPx * 0.45));
      drawNameTag(
        snapX,
        barY - nameGap,
        `${transPrefix}${titlePrefix}${player.nickname || '모험가'}`,
        alignStyle.textColor,
        null,
        false,
        alignStyle
      );
    };

    if (Array.isArray(renderOpts.hudQueue)) {
      renderOpts.hudQueue.push({
        sx: snapX,
        sy: snapY - visual.hudOffsetY,
        priority: 100,
        draw: renderPlayerHud
      });
    } else {
      renderPlayerHud(0);
    }
    return drawnByAtlas;
  }

  function drawNameTag(sx, sy, text, color, subText = null, compact = false, alignStyle = null) {
    const gCtx = state.ctx;
    if (!gCtx || state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return;
    const readMetrics = computeReadabilityMetrics(state.camera?.zoom || 1);
    const fontPx = compact ? readMetrics.compactNameFontPx : readMetrics.nameFontPx;
    const snapX = Math.round(Number(sx) || 0);
    const snapY = Math.round(Number(sy) || 0);

    gCtx.save();
    gCtx.font = `bold ${fontPx}px "Malgun Gothic", sans-serif`;
    gCtx.textAlign = 'center';

    const labelStr = String(text ?? '');
    const estWidth =
      typeof gCtx.measureText === 'function'
        ? Number(gCtx.measureText(labelStr)?.width) || labelStr.length * fontPx * 0.62
        : labelStr.length * fontPx * 0.62;
    const padX = compact ? 5 : 6;
    const bountySpace = alignStyle?.hasBountyMark ? 11 : 0;
    const holderSpace = alignStyle?.isSanctuaryHolder ? 12 : 0;
    const emblemSpace = bountySpace + holderSpace;
    const pillW = Math.max(20, Math.round(estWidth + padX * 2 + emblemSpace));
    const pillH = Math.round(fontPx + (compact ? 4 : 5));
    const pillX = Math.round(snapX - pillW * 0.5);
    const pillY = Math.round(snapY - fontPx + 1);

    // 반투명 어두운 필(Pill) 배경 및 32색 팔레트 전용 성소 수호 휘장 / 성향 현상금 픽셀 인장
    if (typeof gCtx.fillRect === 'function') {
      gCtx.fillStyle = alignStyle ? alignStyle.pillBgColor : SCREEN_READABILITY_SPEC.namePillBg;
      gCtx.fillRect(pillX, pillY, pillW, pillH);
      let curEmblemX = pillX + 3;
      if (alignStyle?.isSanctuaryHolder) {
        gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
        gCtx.fillRect(pillX, pillY, pillW, 1);
        drawSanctuaryHolderPixelEmblem(
          gCtx,
          curEmblemX,
          pillY + Math.max(1, Math.floor((pillH - 9) * 0.5))
        );
        curEmblemX += 11;
      }
      if (alignStyle?.hasBountyMark) {
        gCtx.fillStyle = alignStyle.subColor;
        gCtx.fillRect(pillX, pillY + pillH - 1, pillW, 1);
        drawChaosBountyPixelEmblem(
          gCtx,
          curEmblemX,
          pillY + Math.max(1, Math.floor((pillH - 8) * 0.5)),
          alignStyle
        );
      }
    }

    const textCenterX = Math.round(snapX + emblemSpace * 0.5);
    const strokeCol = alignStyle ? alignStyle.strokeColor : 'rgba(0, 0, 0, 0.92)';
    if (typeof gCtx.strokeText === 'function') {
      gCtx.lineWidth = 3;
      gCtx.strokeStyle = strokeCol;
      gCtx.strokeText(labelStr, textCenterX, snapY);
    } else {
      gCtx.fillStyle = strokeCol;
      gCtx.fillText(labelStr, textCenterX + 1, snapY + 1);
    }
    gCtx.fillStyle = color;
    gCtx.fillText(labelStr, textCenterX, snapY);

    if (subText) {
      const subFontPx = readMetrics.subLabelFontPx;
      const subStr = String(subText);
      const subY = Math.round(snapY - fontPx - 4);
      gCtx.font = `bold ${subFontPx}px "Malgun Gothic", sans-serif`;
      const subEstW =
        typeof gCtx.measureText === 'function'
          ? Number(gCtx.measureText(subStr)?.width) || subStr.length * subFontPx * 0.62
          : subStr.length * subFontPx * 0.62;
      const subPillW = Math.max(18, Math.round(subEstW + 8));
      const subPillH = Math.round(subFontPx + 4);
      if (typeof gCtx.fillRect === 'function') {
        gCtx.fillStyle = SCREEN_READABILITY_SPEC.namePillBg;
        gCtx.fillRect(Math.round(snapX - subPillW * 0.5), Math.round(subY - subFontPx + 1), subPillW, subPillH);
      }
      if (typeof gCtx.strokeText === 'function') {
        gCtx.lineWidth = 2.5;
        gCtx.strokeStyle = '#000000';
        gCtx.strokeText(subStr, snapX, subY);
      } else {
        gCtx.fillStyle = '#000000';
        gCtx.fillText(subStr, snapX + 1, subY + 1);
      }
      gCtx.fillStyle = '#fde047';
      gCtx.fillText(subStr, snapX, subY);
    }
    gCtx.restore();
  }

  function renderProjectilesAndMeteors() {
    const gCtx = state.ctx;
    const player = state.player;
    const isPowerSaveNow = Boolean(state.powerSaveActive || PowerSaveManager.isPowerSaveActive());

    (state.projectiles || []).forEach((p) => {
      const { sx, sy } = worldToScreen(p.x, p.y);
      const py = sy - 24;
      const targetPos = p.fromPlayer
        ? worldToScreen(
            p.target && p.target.hp > 0 ? p.target.x : (p.targetX ?? p.x),
            p.target && p.target.hp > 0 ? p.target.y : (p.targetY ?? p.y)
          )
        : worldToScreen(player.x, player.y);

      const drawnSkillProj = drawSkillProjectileDarkFantasy(
        gCtx,
        p,
        sx,
        py,
        targetPos.sx,
        targetPos.sy - 24,
        {
          worldTime: Number(state.worldTime) || 0,
          powerSave: isPowerSaveNow
        }
      );
      if (drawnSkillProj) return;

      gCtx.save();
      if (p.kind === 'mini_fireball') {
        const ang = Math.atan2((targetPos.sy - 24) - py, targetPos.sx - sx);
        gCtx.translate(sx, py);
        gCtx.rotate(ang);
        gCtx.strokeStyle = 'rgba(249, 115, 22, 0.55)';
        gCtx.lineWidth = 4;
        gCtx.beginPath();
        gCtx.moveTo(-10, 0);
        gCtx.lineTo(0, 0);
        gCtx.stroke();
        const fGrad = gCtx.createRadialGradient(0, 0, 1, 0, 0, 7.5);
        fGrad.addColorStop(0, '#fef9c3');
        fGrad.addColorStop(0.45, '#f97316');
        fGrad.addColorStop(1, 'rgba(234, 88, 12, 0)');
        gCtx.fillStyle = fGrad;
        gCtx.beginPath();
        gCtx.arc(0, 0, 7.5, 0, Math.PI * 2);
        gCtx.fill();
      } else {
        const grad = gCtx.createRadialGradient(sx, py, 2, sx, py, 11);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.45, p.color);
        grad.addColorStop(1, 'rgba(168, 85, 247, 0)');
        gCtx.fillStyle = grad;
        gCtx.beginPath();
        gCtx.arc(sx, py, 11, 0, Math.PI * 2);
        gCtx.fill();
      }
      gCtx.restore();
    });

    (state.groundEffects || []).forEach((ef) => {
      if (ef.type !== 'meteor_fall') return;
      drawMeteorFallDarkFantasy(gCtx, ef, worldToScreen, {
        tileW: TILE_W,
        powerSave: isPowerSaveNow
      });
    });
  }

  function ensureNightLightmapMask(maskW, maskH) {
    if (!canUseOffscreenDomCanvas()) return null;
    if (!nightMaskSurface) {
      nightMaskSurface = document.createElement('canvas');
      nightMaskCtx = nightMaskSurface?.getContext?.('2d') || null;
    }
    if (!nightMaskSurface || !nightMaskCtx) return null;
    if (nightMaskSurface.width !== maskW) nightMaskSurface.width = maskW;
    if (nightMaskSurface.height !== maskH) nightMaskSurface.height = maskH;
    nightMaskCtx.imageSmoothingEnabled = false;
    return { surface: nightMaskSurface, ctx: nightMaskCtx };
  }

  function collectWorldLanternSources(map, W, H, lanternIntensity) {
    const sources = [];
    const player = state.player;
    const zoom = Math.max(0.55, Math.min(1.6, Number(state.camera?.zoom) || 1));
    const margin = 240;

    const pushSource = (wx, wy, liftPx, radiusPx, coreKey, midKey, alphaScale = 1) => {
      const { sx, sy } = worldToScreen(wx, wy);
      const ly = sy - liftPx;
      if (sx < -margin || sx > W + margin || ly < -margin || ly > H + margin) return;
      sources.push({
        sx: Math.round(sx),
        sy: Math.round(ly),
        radiusPx: Math.max(24, Math.round(radiusPx)),
        coreKey,
        midKey,
        alphaScale
      });
    };

    // 1) 맵 고정 횃불(torch) 오브젝트 — 전 시간대 은은한 불꽃, 황혼/야간 등불 시야원 확장
    (map.props || []).forEach((p, idx) => {
      if (p.type === 'torch') {
        const flicker = 112 + Math.sin((state.worldTime || 0) * 11 + idx * 1.7) * 10;
        pushSource(
          p.x,
          p.y,
          20,
          flicker * (0.9 + lanternIntensity * 0.22),
          'flame_amber',
          'flame_ember',
          0.95
        );
      } else if (
        lanternIntensity > 0.05 &&
        map.isSafeZone &&
        (p.type === 'monument' ||
          p.type === 'sanctuary' ||
          p.type === 'building' ||
          String(p.type || '').startsWith('building_'))
      ) {
        const isForgeBldg = p.type === 'building_forge';
        pushSource(
          p.x,
          p.y,
          isForgeBldg ? 22 : 26,
          (isForgeBldg ? 164 : 150) * zoom,
          isForgeBldg ? 'flame_amber' : 'holy_ivory',
          isForgeBldg ? 'flame_ember' : 'gold_legend',
          isForgeBldg ? 0.94 : 0.88
        );
      }
    });

    if (lanternIntensity <= 0.02) {
      return sources;
    }

    // 2) 내 캐릭터 등불 시야원
    if (player && Number.isFinite(Number(player.x)) && Number.isFinite(Number(player.y))) {
      pushSource(
        player.x,
        player.y,
        20,
        152 * zoom,
        'gold_legend',
        'flame_amber',
        1.0
      );
    }

    // 3) AOI 내 동일 맵 원격 플레이어 등불 시야원 (추가 패킷 0건, 기존 보간 좌표만 참조)
    if (player && typeof RemotePlayers?.getPeersOnMap === 'function') {
      const cullRadius = Math.max(
        AOI_RADIUS_TILES,
        Number(state.camera?.cullRadiusTiles) || AOI_RADIUS_TILES
      );
      const peers = RemotePlayers.getPeersOnMap(player.mapId) || [];
      for (let i = 0; i < peers.length; i += 1) {
        const peer = peers[i];
        if (!peer || !isWithinAoiRadius(player, peer, cullRadius)) continue;
        const rx = Number(peer.lastRenderX ?? peer.x);
        const ry = Number(peer.lastRenderY ?? peer.y);
        if (!Number.isFinite(rx) || !Number.isFinite(ry)) continue;
        pushSource(rx, ry, 18, 112 * zoom, 'gold_legend', 'flame_amber', 0.78);
      }
    }

    // 4) 포탈 비콘 및 결의의 성소 각인의 제단 시야원
    (map.portals || []).forEach((pt) => {
      pushSource(pt.x, pt.y, 22, 116 * zoom, 'holy_ivory', 'arcane_azure', 0.82);
    });
    if (map.altar) {
      const warClock = resolveSanctuaryWarClock(state.lastWallTickAt || Date.now());
      pushSource(
        map.altar.x,
        map.altar.y,
        24,
        172 * zoom,
        warClock.isWarActive ? 'holy_ivory' : 'arcane_azure',
        warClock.isWarActive ? 'gold_legend' : 'arcane_violet',
        0.92
      );
    }

    // 5) whisper_isle(안전지대) 성소 광장 중심 및 NPC 등불 시야원
    if (map.isSafeZone) {
      if (Number.isFinite(Number(map.spawnX)) && Number.isFinite(Number(map.spawnY))) {
        pushSource(map.spawnX, map.spawnY - 0.8, 24, 178 * zoom, 'holy_ivory', 'gold_legend', 0.95);
      }
      (map.npcs || []).forEach((npc) => {
        pushSource(npc.x, npc.y, 18, 118 * zoom, 'gold_legend', 'flame_amber', 0.85);
      });
    }

    return sources;
  }

  function renderTorchLightingAndVignette(map) {
    if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return false;
    const gCtx = state.ctx;
    const canvas = state.canvas;
    if (!gCtx || !canvas || !map) return false;
    const W = canvas.width;
    const H = canvas.height;
    if (!(W > 0 && H > 0)) return false;

    applyCrispPixelContext(gCtx);
    const clock = state.worldClock || DEFAULT_DAY_WORLD_CLOCK;
    const phaseId = clock.phaseId || 'day';
    const lightSpec = resolveWorldAmbientLightingSpec(phaseId, map.type, Boolean(map.isSafeZone));
    const isDungeon = String(map.type || '').toLowerCase() === 'dungeon';
    const ambientDarkness = isDungeon
      ? Math.max(0.42, Math.min(0.85, Number(clock.ambientDarkness) || 0.42))
      : Math.max(0, Math.min(0.85, Number(clock.ambientDarkness) || 0));
    const lanternIntensity = lightSpec.needsWarmHalo
      ? Math.max(lightSpec.haloIntensity, Math.min(1, Number(clock.lanternIntensity) || 0))
      : 0;
    const sources = collectWorldLanternSources(map, W, H, lanternIntensity);

    // 1) 시간대·던전별 색온도 틴트 (day=무틴트 선명 채도, dusk=황혼 앰버·적갈색, night/dungeon=심연 청회색·암흑)
    if (lightSpec.tintPrimaryAlpha > 0.005) {
      gCtx.save();
      gCtx.fillStyle = paletteKeyToRgba(lightSpec.tintPrimaryKey, lightSpec.tintPrimaryAlpha);
      gCtx.fillRect(0, 0, W, H);
      if (lightSpec.tintSecondaryAlpha > 0.005) {
        gCtx.fillStyle = paletteKeyToRgba(lightSpec.tintSecondaryKey, lightSpec.tintSecondaryAlpha);
        gCtx.fillRect(0, 0, W, H);
      }
      gCtx.restore();
    }

    if (ambientDarkness >= 0.2 && (lightSpec.mode === 'night' || lightSpec.mode === 'dungeon')) {
      const pixelStep = 4;
      const maskW = Math.max(16, Math.ceil(W / pixelStep));
      const maskH = Math.max(16, Math.ceil(H / pixelStep));
      const maskObj = ensureNightLightmapMask(maskW, maskH);
      const darkAlpha = map.isSafeZone ? ambientDarkness * 0.68 : ambientDarkness * 0.76;

      if (maskObj && typeof maskObj.ctx.createRadialGradient === 'function') {
        const mCtx = maskObj.ctx;
        mCtx.save();
        mCtx.globalCompositeOperation = 'source-over';
        mCtx.clearRect(0, 0, maskW, maskH);
        mCtx.fillStyle = paletteKeyToRgba('abyss_void', darkAlpha * 0.58);
        mCtx.fillRect(0, 0, maskW, maskH);
        mCtx.fillStyle = paletteKeyToRgba('cloth_indigo', darkAlpha * 0.46);
        mCtx.fillRect(0, 0, maskW, maskH);

        if (sources.length > 0 && lanternIntensity > 0.02) {
          mCtx.globalCompositeOperation = 'destination-out';
          for (let i = 0; i < sources.length; i += 1) {
            const s = sources[i];
            const mx = Math.round(s.sx / pixelStep);
            const my = Math.round(s.sy / pixelStep);
            const mr = Math.max(8, Math.round((s.radiusPx / pixelStep) * (0.72 + lanternIntensity * 0.34)));
            const cutGrad = mCtx.createRadialGradient(mx, my, Math.max(1, Math.round(mr * 0.18)), mx, my, mr);
            cutGrad.addColorStop(0, `rgba(0, 0, 0, ${Number(Math.min(0.97, 0.9 * s.alphaScale).toFixed(3))})`);
            cutGrad.addColorStop(0.58, `rgba(0, 0, 0, ${Number((0.55 * s.alphaScale).toFixed(3))})`);
            cutGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
            mCtx.fillStyle = cutGrad;
            mCtx.beginPath();
            mCtx.arc(mx, my, mr, 0, Math.PI * 2);
            mCtx.fill();
          }
        }
        mCtx.restore();

        gCtx.save();
        gCtx.imageSmoothingEnabled = false;
        gCtx.drawImage(maskObj.surface, 0, 0, maskW, maskH, 0, 0, W, H);
        gCtx.restore();
      } else {
        gCtx.save();
        gCtx.fillStyle = paletteKeyToRgba('cloth_indigo', darkAlpha * 0.42);
        gCtx.fillRect(0, 0, W, H);
        gCtx.restore();
      }
    }

    // 2) 로컬 플레이어·포탈 마법진·각인의 제단 주변 부드러운 원형 시야 광원 (Warm Torchlight Halo)
    if (lightSpec.needsWarmHalo && sources.length > 0 && typeof gCtx.createRadialGradient === 'function') {
      gCtx.save();
      gCtx.globalCompositeOperation = 'lighter';
      const glowScale = Math.max(0.45, lanternIntensity);
      for (let i = 0; i < sources.length; i += 1) {
        const s = sources[i];
        const r = s.radiusPx;
        const coreA = 0.2 * glowScale * s.alphaScale;
        const midA = 0.085 * glowScale * s.alphaScale;
        const grad = gCtx.createRadialGradient(s.sx, s.sy, 4, s.sx, s.sy, r);
        grad.addColorStop(0, paletteKeyToRgba(s.coreKey, coreA));
        grad.addColorStop(0.54, paletteKeyToRgba(s.midKey, midA));
        grad.addColorStop(1, paletteKeyToRgba(s.midKey, 0));
        gCtx.fillStyle = grad;
        gCtx.beginPath();
        gCtx.arc(s.sx, s.sy, r, 0, Math.PI * 2);
        gCtx.fill();
      }
      gCtx.restore();
    }

    // 2.5) [Phase C12/C49] 화산·업화 지형 바닥 용암 반사광 및 심연 묘지 냉기 안개 그레이딩
    if (
      (map.tileset === 'volcanic_lair' || map.tileset === 'hellfire_waste') &&
      typeof gCtx.createRadialGradient === 'function'
    ) {
      const baseP = map.tileset === 'volcanic_lair' ? 0.085 : 0.048;
      const pulse = baseP + 0.025 * Math.sin((state.worldTime || 0) * 2.4);
      gCtx.save();
      gCtx.globalCompositeOperation = 'lighter';
      const lavaGlow = gCtx.createRadialGradient(W * 0.5, H * 0.58, 24, W * 0.5, H * 0.58, Math.max(W, H) * 0.58);
      lavaGlow.addColorStop(0, paletteKeyToRgba('flame_ember', pulse));
      lavaGlow.addColorStop(0.55, paletteKeyToRgba('blood_crimson', pulse * 0.55));
      lavaGlow.addColorStop(1, paletteKeyToRgba('blood_crimson', 0));
      gCtx.fillStyle = lavaGlow;
      gCtx.fillRect(0, 0, W, H);
      gCtx.restore();
    }

    // 3) 다크 판타지 외곽 비네팅 (day=0.14, dusk=0.22, night/dungeon=0.32)
    if (typeof gCtx.createRadialGradient === 'function') {
      gCtx.save();
      const outerR = Math.max(W, H) * 0.72;
      const innerR = Math.min(W, H) * (lightSpec.mode === 'day' ? 0.36 : 0.28);
      const vig = gCtx.createRadialGradient(W * 0.5, H * 0.5, innerR, W * 0.5, H * 0.5, outerR);
      vig.addColorStop(0, paletteKeyToRgba(lightSpec.vignetteKey, 0));
      vig.addColorStop(1, paletteKeyToRgba(lightSpec.vignetteKey, lightSpec.vignetteAlpha));
      gCtx.fillStyle = vig;
      gCtx.fillRect(0, 0, W, H);
      gCtx.restore();
    } else {
      gCtx.save();
      gCtx.fillStyle = paletteKeyToRgba(lightSpec.vignetteKey, lightSpec.vignetteAlpha * 0.25);
      gCtx.fillRect(0, 0, W, H);
      gCtx.restore();
    }
    return true;
  }

  function renderParticlesAndDamagePopups() {
    const gCtx = state.ctx;
    if (!gCtx) return;

    applyCrispPixelContext(gCtx);
    combatFx.syncFromGameState(state);

    const fxAtlas = getOrBakeCombatFxAtlas();
    const atlasReady = fxAtlas.isBaked('slash');
    const aoiPlayer = state.player || null;
    const currentZoom = Math.max(0.25, Number(state.camera?.zoom) || 1);

    if (atlasReady) {
      // 레이어 4 - 32색 오프스크린 베이킹 타격 이펙트 아틀라스 & 64 상한 픽셀 파티클 풀
      combatFx.renderHitEffectsAndParticles(gCtx, worldToScreen, {
        atlas: fxAtlas,
        aoiOrigin: aoiPlayer,
        aoiRadius: Math.max(AOI_RADIUS_TILES, Number(state.camera?.cullRadiusTiles) || AOI_RADIUS_TILES)
      });
      // 레이어 5 - 1px 다크 아웃라인 고가시성 데미지 플로터 풀 (화면 픽셀 최소 하한선)
      combatFx.renderDamageFloaters(gCtx, worldToScreen, {
        aoiOrigin: aoiPlayer,
        aoiRadius: Math.max(AOI_RADIUS_TILES, Number(state.camera?.cullRadiusTiles) || AOI_RADIUS_TILES),
        zoom: currentZoom
      });
      return;
    }

    // 아틀라스 미준비(헤드리스/오프스크린 미지원) 시 즉시 도형·텍스트 안전 폴백
    const activeFxRadius = Math.max(
      AOI_RADIUS_TILES,
      Number(state.camera?.cullRadiusTiles) || AOI_RADIUS_TILES
    );
    combatFx.renderHitEffectsAndParticles(gCtx, worldToScreen, {
      atlas: fxAtlas,
      aoiOrigin: aoiPlayer,
      aoiRadius: activeFxRadius
    });

    if (combatFx.getStats().activeFloaters > 0) {
      combatFx.renderDamageFloaters(gCtx, worldToScreen, {
        aoiOrigin: aoiPlayer,
        aoiRadius: activeFxRadius,
        zoom: currentZoom
      });
      return;
    }

    (state.particles || []).forEach((pt) => {
      if (aoiPlayer && !isWithinAoiRadius(aoiPlayer, { x: pt.wx, y: pt.wy }, AOI_RADIUS_TILES)) {
        return;
      }
      const { sx, sy } = worldToScreen(pt.wx, pt.wy);
      gCtx.save();
      gCtx.globalAlpha = Math.max(0, 1 - pt.age / pt.life);
      gCtx.fillStyle = pt.color;
      gCtx.fillRect(Math.round(sx + pt.ox), Math.round(sy + pt.oy), Math.round(pt.size), Math.round(pt.size));
      gCtx.restore();
    });

    (state.floatingTexts || []).forEach((ft) => {
      if (aoiPlayer && !isWithinAoiRadius(aoiPlayer, { x: ft.wx, y: ft.wy }, AOI_RADIUS_TILES)) {
        return;
      }
      const { sx, sy } = worldToScreen(ft.wx, ft.wy);
      const t = ft.age / ft.life;
      const liftY = sy - 54 - t * 36;
      const pxX = sx + ft.driftX * t;

      gCtx.save();
      gCtx.globalAlpha = t > 0.7 ? Math.max(0, (1 - t) / 0.3) : 1;
      gCtx.textAlign = 'center';

      let baseFontSize = 15;
      let popScale = 1;
      let color = VALTRA_PALETTE_BY_KEY.holy_ivory;
      if (ft.style === 'crit') {
        popScale = t < 0.18 ? 1 + (0.18 - t) * 2.2 : 1;
        baseFontSize = 22;
        color = VALTRA_PALETTE_BY_KEY.gold_legend;
      } else if (ft.style === 'miss') {
        baseFontSize = 13;
        color = VALTRA_PALETTE_BY_KEY.steel_blade;
      } else if (ft.style === 'heal') {
        baseFontSize = 16;
        color = VALTRA_PALETTE_BY_KEY.venom_emerald;
      } else if (ft.style === 'weakness') {
        popScale = t < 0.18 ? 1 + (0.18 - t) * 1.8 : 1;
        baseFontSize = 19;
        color = VALTRA_PALETTE_BY_KEY.arcane_azure;
      } else if (ft.style === 'player_hit') {
        baseFontSize = 16;
        color = VALTRA_PALETTE_BY_KEY.blood_scarlet;
      }
      const fontSize = resolveFloaterCanvasFontPx(baseFontSize, popScale, ft.style, currentZoom);

      gCtx.font = `900 ${fontSize}px "Malgun Gothic", sans-serif`;
      gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
      const rx = Math.round(pxX);
      const ry = Math.round(liftY);
      gCtx.fillText(ft.text, rx - 1, ry);
      gCtx.fillText(ft.text, rx + 1, ry);
      gCtx.fillText(ft.text, rx, ry - 1);
      gCtx.fillText(ft.text, rx, ry + 1);
      gCtx.fillStyle = color;
      gCtx.fillText(ft.text, rx, ry);
      gCtx.restore();
    });
  }

  function drawStaticMinimapBackdrop(targetCtx, map, size) {
    const cx = size * 0.5;
    const cy = size * 0.5;
    const radius = Math.max(10, cx - 2);
    const pad = 7;
    const mapW = map.width || map.size;
    const mapH = map.height || map.size;
    const cellW = (size - pad * 2) / mapW;
    const cellH = (size - pad * 2) / mapH;

    if (typeof targetCtx.clearRect === 'function') {
      targetCtx.clearRect(0, 0, size, size);
    }

    targetCtx.save?.();
    if (typeof targetCtx.beginPath === 'function' && typeof targetCtx.arc === 'function' && typeof targetCtx.clip === 'function') {
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, radius, 0, Math.PI * 2);
      targetCtx.clip();
    }

    targetCtx.fillStyle = map.isSafeZone ? '#121614' : map.type === 'dungeon' ? '#101218' : '#0f1410';
    targetCtx.fillRect(0, 0, size, size);

    // 지형 통로/광장/절벽 벽 실루엣 베이킹
    for (let y = 0; y < mapH; y += 1) {
      for (let x = 0; x < mapW; x += 1) {
        const walkable = typeof map.isWalkable === 'function' ? map.isWalkable(x, y) : true;
        const code = map.tiles?.[y]?.[x] ?? 0;
        if (!walkable) {
          targetCtx.fillStyle = '#24292e';
        } else if (code === 1) {
          targetCtx.fillStyle = '#3f454a';
        } else if (code === 2) {
          targetCtx.fillStyle = '#3b2f22';
        } else if (code === 3) {
          targetCtx.fillStyle = '#4a222d';
        } else {
          continue;
        }
        targetCtx.fillRect(
          Math.floor(pad + x * cellW),
          Math.floor(pad + y * cellH),
          Math.ceil(cellW),
          Math.ceil(cellH)
        );
      }
    }

    // 원형 레이더 십자 방위선 & 동심원 눈금
    if (typeof targetCtx.strokeRect === 'function' || typeof targetCtx.beginPath === 'function') {
      targetCtx.fillStyle = 'rgba(201, 168, 106, 0.14)';
      targetCtx.fillRect(Math.round(cx), 4, 1, size - 8);
      targetCtx.fillRect(4, Math.round(cy), size - 8, 1);
      if (typeof targetCtx.arc === 'function' && typeof targetCtx.stroke === 'function') {
        targetCtx.strokeStyle = 'rgba(201, 168, 106, 0.18)';
        targetCtx.lineWidth = 1;
        targetCtx.beginPath();
        targetCtx.arc(cx, cy, Math.round(radius * 0.56), 0, Math.PI * 2);
        targetCtx.stroke();
      }
    }

    targetCtx.restore?.();
  }

  function ensureMinimapStaticSurface(map, size) {
    if (!canUseOffscreenDomCanvas()) return null;
    if (
      minimapStaticCache.surface &&
      minimapStaticCache.mapId === map.id &&
      minimapStaticCache.width === size &&
      minimapStaticCache.height === size
    ) {
      return minimapStaticCache.surface;
    }
    const surface = document.createElement('canvas');
    surface.width = size;
    surface.height = size;
    const sCtx = surface.getContext('2d');
    if (!sCtx) return null;
    sCtx.imageSmoothingEnabled = false;
    drawStaticMinimapBackdrop(sCtx, map, size);
    minimapStaticCache = {
      mapId: map.id,
      width: size,
      height: size,
      surface
    };
    return surface;
  }

  function renderMinimap(nowMs = undefined) {
    if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return false;
    const minimapCtx = state.minimapCtx;
    const minimapCanvas = state.minimapCanvas;
    const player = state.player;
    if (!minimapCtx || !minimapCanvas || !player) return false;

    const map = GameData.MAPS[player.mapId];
    if (!map) return false;

    const clockNow = Number.isFinite(Number(nowMs))
      ? Number(nowMs)
      : typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    const mapChanged = minimapStaticCache.mapId !== map.id;
    if (!mapChanged && clockNow - lastMinimapDrawAtMs < MINIMAP_THROTTLE_MS) {
      return false;
    }
    lastMinimapDrawAtMs = clockNow;

    const size = Math.min(minimapCanvas.width || 124, minimapCanvas.height || 124);
    const cx = size * 0.5;
    const cy = size * 0.5;
    const radius = Math.max(10, cx - 2);
    const pad = 7;
    const mapW = map.width || map.size;
    const mapH = map.height || map.size;

    if (typeof minimapCtx.clearRect === 'function') {
      minimapCtx.clearRect(0, 0, minimapCanvas.width, minimapCanvas.height);
    }

    const staticSurface = ensureMinimapStaticSurface(map, size);
    if (staticSurface && typeof minimapCtx.drawImage === 'function') {
      minimapCtx.drawImage(staticSurface, 0, 0);
    } else {
      minimapStaticCache.mapId = map.id;
      drawStaticMinimapBackdrop(minimapCtx, map, size);
    }

    minimapCtx.save?.();
    if (typeof minimapCtx.beginPath === 'function' && typeof minimapCtx.arc === 'function' && typeof minimapCtx.clip === 'function') {
      minimapCtx.beginPath();
      minimapCtx.arc(cx, cy, radius, 0, Math.PI * 2);
      minimapCtx.clip();
    }

    const toPt = (wx, wy) =>
      normalizeMinimapCoord({
        wx,
        wy,
        mapWidth: mapW,
        mapHeight: mapH,
        canvasSize: size,
        padding: pad
      });

    // 1) 포탈 강조 마커 (비전 보라·청색 이중 링)
    (map.portals || []).forEach((pt) => {
      const p = toPt(pt.x, pt.y);
      minimapCtx.fillStyle = '#090b08';
      minimapCtx.fillRect(Math.round(p.x - 3), Math.round(p.y - 3), 7, 7);
      minimapCtx.fillStyle = '#a855f7';
      minimapCtx.fillRect(Math.round(p.x - 2), Math.round(p.y - 2), 5, 5);
      minimapCtx.fillStyle = '#e9d5ff';
      minimapCtx.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
    });

    // 2) 결의의 성소 각인의 제단 강조 마커
    if (map.altar) {
      const ap = toPt(map.altar.x, map.altar.y);
      const ax = Math.round(ap.x);
      const ay = Math.round(ap.y);
      minimapCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
      minimapCtx.fillRect(ax - 4, ay - 4, 9, 9);
      minimapCtx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
      minimapCtx.fillRect(ax - 3, ay - 3, 7, 7);
      minimapCtx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
      minimapCtx.fillRect(ax - 1, ay - 1, 3, 3);
    }

    // 3) 마을 NPC (하늘색 점)
    (map.npcs || []).forEach((npc) => {
      const np = toPt(npc.x, npc.y);
      minimapCtx.fillStyle = '#38bdf8';
      minimapCtx.fillRect(Math.round(np.x - 2), Math.round(np.y - 2), 4, 4);
    });

    // 4) 주변 몬스터(적색 점) & 보스 강조 마커(황금·진홍 맥동)
    (state.monsters || []).forEach((m) => {
      if (!m || m.hp <= 0) return;
      const mp = toPt(m.x, m.y);
      if (m.tpl?.isBoss) {
        const r = 4.2 + Math.sin((state.worldTime || 0) * 7) * 1.1;
        if (typeof minimapCtx.arc === 'function') {
          minimapCtx.fillStyle = '#f2c94c';
          minimapCtx.beginPath();
          minimapCtx.arc(mp.x, mp.y, r, 0, Math.PI * 2);
          minimapCtx.fill();
          minimapCtx.strokeStyle = '#c9302c';
          minimapCtx.lineWidth = 1.5;
          minimapCtx.stroke();
        } else {
          minimapCtx.fillStyle = '#f2c94c';
          minimapCtx.fillRect(Math.round(mp.x - 3), Math.round(mp.y - 3), 7, 7);
        }
      } else {
        minimapCtx.fillStyle = '#ef4444';
        minimapCtx.fillRect(Math.round(mp.x - 1.5), Math.round(mp.y - 1.5), 3, 3);
      }
    });

    // 5) 파티원·원격 유저 녹색 점 (#22c55e)
    const peers =
      typeof RemotePlayers?.getPeersOnMap === 'function'
        ? RemotePlayers.getPeersOnMap(player.mapId) || []
        : [];
    for (let i = 0; i < peers.length; i += 1) {
      const pr = peers[i];
      const pp = toPt(pr.x, pr.y);
      minimapCtx.fillStyle = '#090b08';
      minimapCtx.fillRect(Math.round(pp.x - 2), Math.round(pp.y - 2), 5, 5);
      minimapCtx.fillStyle = '#22c55e';
      minimapCtx.fillRect(Math.round(pp.x - 1.5), Math.round(pp.y - 1.5), 3, 3);
    }

    // 6) 내 위치 밝은 금색/백색 점
    const me = toPt(player.x, player.y);
    if (typeof minimapCtx.arc === 'function') {
      minimapCtx.fillStyle = '#f2c94c';
      minimapCtx.beginPath();
      minimapCtx.arc(me.x, me.y, 4.2, 0, Math.PI * 2);
      minimapCtx.fill();
      minimapCtx.fillStyle = '#fff7d6';
      minimapCtx.beginPath();
      minimapCtx.arc(me.x, me.y, 2.3, 0, Math.PI * 2);
      minimapCtx.fill();
    } else {
      minimapCtx.fillStyle = '#fff7d6';
      minimapCtx.fillRect(Math.round(me.x - 2), Math.round(me.y - 2), 4, 4);
    }

    minimapCtx.restore?.();

    // 외곽 앤틱 골드·브론즈 방위 눈금 링
    if (typeof minimapCtx.arc === 'function' && typeof minimapCtx.stroke === 'function') {
      minimapCtx.save?.();
      minimapCtx.strokeStyle = '#8c734b';
      minimapCtx.lineWidth = 2;
      minimapCtx.beginPath();
      minimapCtx.arc(cx, cy, radius, 0, Math.PI * 2);
      minimapCtx.stroke();
      minimapCtx.fillStyle = '#c9a86a';
      minimapCtx.fillRect(Math.round(cx - 1), 1, 2, 4);
      minimapCtx.fillRect(Math.round(cx - 1), size - 5, 2, 4);
      minimapCtx.fillRect(1, Math.round(cy - 1), 4, 2);
      minimapCtx.fillRect(size - 5, Math.round(cy - 1), 4, 2);
      minimapCtx.restore?.();
    }

    return true;
  }

  return {
    worldToIso,
    worldToScreen,
    screenToWorld,
    triggerShake,
    triggerMicroShake,
    triggerScreenFlash,
    emitSignatureVfx,
    emitTacticalFormTransformVfx: (payload = {}) => combatFx.spawnTacticalFormVfx?.(payload) || 0,
    applyViewportLayout,
    syncViewportNow,
    getCameraFovPreset,
    setCameraFovPreset,
    toggleCameraFovPreset,
    initCanvas,
    ensureDisplayReady,
    updateCamera,
    drawAtlasSprite,
    drawMonsterEntity,
    drawPlayerEntity,
    renderBossTelegraphs,
    renderTorchLightingAndVignette,
    renderWorld,
    renderMinimap,
    combatFx
  };
}
