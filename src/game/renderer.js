/* ==========================================================================
   renderer.js - 2.5D 아이소메트릭 캔버스 렌더링 파이프라인 및 미니맵/카메라 모듈
   - 좌표 투영(월드 <-> 아이소메트릭/스크린), 화면 흔들림·플래시, Y-깊이정렬 드로잉
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { SpriteBank } from '../render/spriteBank.js';
import { RemotePlayers } from './remotePlayers.js';
import { WIZARD_BASIC_SPLASH_HALF_TILES } from '../core/rules.js';
import { PowerSaveManager } from '../core/powerSave.js';
import { VALTRA_PALETTE_BY_KEY } from '../ui/palette.js';
import { SpriteAtlas, resolveDropAtlasSpriteId } from '../ui/spriteAtlas.js';
import { resolveCharacterSpriteState } from '../ui/classSprites.js';
import {
  drawMonsterSprite,
  getOrBakeMonsterAtlas,
  resolveMonsterArchetype
} from '../ui/monsterSprites.js';

export const TILE_W = 84;
export const TILE_H = 42;

export function computeViewportLayout({
  cssWidth = 1280,
  cssHeight = 720,
  topInset = 0,
  bottomInset = 0
} = {}) {
  const w = Math.max(240, Number(cssWidth) || 1280);
  const h = Math.max(200, Number(cssHeight) || 720);
  const wZoom = w <= 380 ? 0.78 : w <= 440 ? 0.82 : w < 780 ? 0.9 : 1.0;
  const hZoom = h <= 420 ? 0.78 : h < 560 ? 0.86 : 1.0;
  const zoom = Math.min(wZoom, hZoom);

  const canvasWidth = Math.max(240, Math.round(w / zoom));
  const canvasHeight = Math.max(200, Math.round(h / zoom));

  const safeTop = Math.max(0, Number(topInset) || 0);
  const safeBottom = Math.max(0, Number(bottomInset) || 0);
  const rawShift = ((safeTop - safeBottom) * 0.5) / zoom;
  const centerOffsetY = Math.round(Math.max(-48, Math.min(24, rawShift)));

  return {
    cssWidth: w,
    cssHeight: h,
    zoom,
    canvasWidth,
    canvasHeight,
    centerOffsetY
  };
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
      flashColor: null,
      flashAlpha: 0
    };
  }
  if (!state.hudInsets) {
    state.hudInsets = { top: 0, bottom: 0 };
  }

  let prevPlayerRenderTrack = {
    mapId: '',
    x: NaN,
    y: NaN,
    facing: 'right'
  };
  let trackedMonsterMapId = '';
  const liveMonstersLastFrame = new Map();
  const dyingMonsterFades = new Map();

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
    state.camera.shakeIntensity = Math.max(state.camera.shakeIntensity, intensity);
    state.camera.shakeDuration = Math.max(state.camera.shakeDuration, duration);
    state.camera.shakeTime = state.camera.shakeDuration;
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

    const resize = () => {
      if (!state.canvas || !state.ctx || typeof window === 'undefined') return;
      const layout = computeViewportLayout({
        cssWidth: window.innerWidth,
        cssHeight: window.innerHeight,
        topInset: state.hudInsets?.top || 0,
        bottomInset: state.hudInsets?.bottom || 0
      });
      state.canvas.width = layout.canvasWidth;
      state.canvas.height = layout.canvasHeight;
      state.camera.zoom = layout.zoom;
      state.camera.centerOffsetY = layout.centerOffsetY;
      applyCrispPixelContext(state.ctx);
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', resize);
      window.addEventListener('valtra-hud-insets', (e) => {
        if (e?.detail) {
          state.hudInsets = {
            top: Number(e.detail.top) || 0,
            bottom: Number(e.detail.bottom) || 0
          };
          const layout = computeViewportLayout({
            cssWidth: window.innerWidth,
            cssHeight: window.innerHeight,
            topInset: state.hudInsets.top,
            bottomInset: state.hudInsets.bottom
          });
          state.camera.centerOffsetY = layout.centerOffsetY;
        }
      });
    }
    resize();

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

    if (camera.shakeTime > 0) {
      camera.shakeTime = Math.max(0, camera.shakeTime - dt);
      const ratio = camera.shakeTime / (camera.shakeDuration || 0.1);
      const mag = camera.shakeIntensity * ratio;
      camera.offsetX = (Math.random() * 2 - 1) * mag;
      camera.offsetY = (Math.random() * 2 - 1) * mag;
      if (camera.shakeTime === 0) camera.shakeIntensity = 0;
    } else {
      camera.offsetX = 0;
      camera.offsetY = 0;
    }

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

    // 1. 화면 가시 영역 내 아이소메트릭 바닥 타일 렌더링
    for (let ty = 0; ty < map.size; ty++) {
      for (let tx = 0; tx < map.size; tx++) {
        const { sx, sy } = worldToScreen(tx + 0.5, ty + 0.5);
        if (sx < -TILE_W || sx > W + TILE_W || sy < -TILE_H || sy > H + TILE_H) continue;
        const tileImg = SpriteBank.getTileSprite(map.tiles[ty][tx], tx, ty);
        gCtx.drawImage(tileImg, Math.round(sx - TILE_W * 0.5), Math.round(sy - TILE_H * 0.5), TILE_W, TILE_H);
      }
    }

    // 2. 바닥 마커, 포탈 마법진, 타겟 링, 스킬 폭발 범위 렌더링
    renderGroundIndicators();

    // 3. Y좌표 기준 깊이 정렬 (Depth Sorting / Z-index) 큐 구성
    const renderList = [];

    // 3-1) 맵 오브젝트 (나무, 건물, 바위, 묘비, 횃불)
    map.props.forEach((p, idx) => {
      const pos = worldToScreen(p.x, p.y);
      if (pos.sx < -220 || pos.sx > W + 220 || pos.sy < -220 || pos.sy > H + 260) return;
      renderList.push({
        depthY: pos.iy,
        draw: () => drawMapProp(p, pos.sx, pos.sy, idx)
      });
    });

    // 3-2) 포탈 기둥
    map.portals.forEach((portal) => {
      const pos = worldToScreen(portal.x, portal.y);
      renderList.push({
        depthY: pos.iy,
        draw: () => drawPortalColumn(portal, pos.sx, pos.sy)
      });
    });

    // 3-3) 바닥 드롭 아이템
    (state.groundDrops || []).forEach((drop) => {
      const pos = worldToScreen(drop.x, drop.y);
      renderList.push({
        depthY: pos.iy - 1,
        draw: () => drawGroundDrop(drop, pos.sx, pos.sy)
      });
    });

    // 3-4) 마을 NPC
    map.npcs.forEach((npc) => {
      const pos = worldToScreen(npc.x, npc.y);
      renderList.push({
        depthY: pos.iy,
        draw: () => drawNpcEntity(npc, pos.sx, pos.sy)
      });
    });

    // 3-5) 몬스터 및 필드 보스 (+ 사망 페이드 연출)
    if (trackedMonsterMapId !== player.mapId) {
      trackedMonsterMapId = player.mapId;
      liveMonstersLastFrame.clear();
      dyingMonsterFades.clear();
    }
    const currentAliveUids = new Set();
    const nowWorldSec = Number(state.worldTime) || 0;

    (state.monsters || []).forEach((mob) => {
      if (!mob) return;
      if (mob.hp <= 0) {
        if (mob.uid && liveMonstersLastFrame.has(mob.uid)) {
          dyingMonsterFades.set(mob.uid, {
            snap: liveMonstersLastFrame.get(mob.uid),
            startWorldSec: nowWorldSec
          });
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
      const pos = worldToScreen(mob.x, mob.y);
      if (pos.sx < -180 || pos.sx > W + 180 || pos.sy < -180 || pos.sy > H + 180) return;
      renderList.push({
        depthY: pos.iy,
        draw: () => drawMonsterEntity(mob, pos.sx, pos.sy)
      });
    });

    for (const [uid, prevSnap] of Array.from(liveMonstersLastFrame.entries())) {
      if (!currentAliveUids.has(uid)) {
        dyingMonsterFades.set(uid, {
          snap: prevSnap,
          startWorldSec: nowWorldSec
        });
        liveMonstersLastFrame.delete(uid);
      }
    }

    for (const [uid, fadeEntry] of Array.from(dyingMonsterFades.entries())) {
      const deathElapsedMs = Math.max(0, (nowWorldSec - fadeEntry.startWorldSec) * 1000);
      if (deathElapsedMs >= 280) {
        dyingMonsterFades.delete(uid);
        continue;
      }
      const pos = worldToScreen(fadeEntry.snap.x, fadeEntry.snap.y);
      if (pos.sx < -180 || pos.sx > W + 180 || pos.sy < -180 || pos.sy > H + 180) continue;
      renderList.push({
        depthY: pos.iy - 0.5,
        draw: () =>
          drawMonsterEntity(fadeEntry.snap, pos.sx, pos.sy, {
            isDyingFade: true,
            deathElapsedMs
          })
      });
    }

    // 3-6) 동일 맵 원격 플레이어 캐릭터 (120ms 보간 + Y-깊이정렬)
    renderList.push(...RemotePlayers.collectRenderables(player.mapId, worldToScreen, gCtx, Date.now()));

    // 3-7) 내 플레이어 캐릭터
    const playerPos = worldToScreen(player.x, player.y);
    renderList.push({
      depthY: playerPos.iy,
      draw: () => drawPlayerEntity(playerPos.sx, playerPos.sy)
    });

    // 바닥 발끝 Y좌표 오름차순 정렬
    renderList.sort((a, b) => a.depthY - b.depthY);
    for (let i = 0; i < renderList.length; i++) {
      renderList[i].draw();
    }

    // 4. 투사체(화살, 마법탄) & 유성 낙하 이펙트
    renderProjectilesAndMeteors();

    // 5. 횃불 온기 조명 & 다크 판타지 야간 비네팅 연출
    renderTorchLightingAndVignette(map);

    // 6. 타격 파티클 & 데미지 숫자 팝업
    renderParticlesAndDamagePopups();

    // 7. 화면 플래시 효과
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
    gCtx.save();
    gCtx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
    gCtx.beginPath();
    gCtx.ellipse(sx + 3, sy + 2, rx, ry, 0, 0, Math.PI * 2);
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

    for (let i = 0; i < telegraphs.length; i++) {
      const tg = telegraphs[i];
      if (!tg) continue;
      const progress = Math.max(0, Math.min(1, Number(tg.progress) || 0));
      const imminent = progress >= 0.82;
      const borderColor = imminent
        ? 'rgba(254, 240, 138, 0.96)'
        : 'rgba(248, 113, 113, 0.86)';
      const borderWidth = imminent ? 2.6 : 2.1;
      const chargeFillAlpha = (0.18 + progress * 0.30).toFixed(3);
      const chargeRingAlpha = (0.38 + progress * 0.48).toFixed(3);

      gCtx.save();
      if (tg.shape === 'line') {
        const ux = Number(tg.dirX ?? 1);
        const uy = Number(tg.dirY ?? 0);
        const halfW = Math.max(0.2, Number(tg.width || 1.6) * 0.5);
        const len = Math.max(0.4, Number(tg.length || 4.0));

        traceWorldPolygon(gCtx, buildLinePolygon(tg.x, tg.y, ux, uy, halfW, len));
        gCtx.fillStyle = 'rgba(220, 38, 38, 0.14)';
        gCtx.fill();

        if (progress > 0.01) {
          traceWorldPolygon(
            gCtx,
            buildLinePolygon(tg.x, tg.y, ux, uy, halfW, Math.max(0.08, len * progress))
          );
          gCtx.fillStyle = `rgba(239, 68, 68, ${chargeFillAlpha})`;
          gCtx.fill();
          gCtx.strokeStyle = `rgba(253, 224, 71, ${chargeRingAlpha})`;
          gCtx.lineWidth = 1.4;
          gCtx.stroke();
        }

        traceWorldPolygon(gCtx, buildLinePolygon(tg.x, tg.y, ux, uy, halfW, len));
        gCtx.strokeStyle = borderColor;
        gCtx.lineWidth = borderWidth;
        gCtx.stroke();
      } else if (tg.shape === 'cone') {
        const baseAng = Number.isFinite(tg.angleRad)
          ? tg.angleRad
          : Math.atan2(Number(tg.dirY || 0), Number(tg.dirX ?? 1));
        const radius = Math.max(0.4, Number(tg.radius ?? tg.length ?? 4.0));
        const angleDeg = Math.max(10, Math.min(360, Number(tg.angleDeg ?? 75)));
        const halfRad = (angleDeg * Math.PI) / 360;

        traceWorldPolygon(gCtx, buildConePolygon(tg.x, tg.y, baseAng, halfRad, radius));
        gCtx.fillStyle = 'rgba(220, 38, 38, 0.14)';
        gCtx.fill();

        if (progress > 0.01) {
          traceWorldPolygon(
            gCtx,
            buildConePolygon(
              tg.x,
              tg.y,
              baseAng,
              halfRad,
              Math.max(0.08, radius * progress)
            )
          );
          gCtx.fillStyle = `rgba(239, 68, 68, ${chargeFillAlpha})`;
          gCtx.fill();
          gCtx.strokeStyle = `rgba(253, 224, 71, ${chargeRingAlpha})`;
          gCtx.lineWidth = 1.4;
          gCtx.stroke();
        }

        traceWorldPolygon(gCtx, buildConePolygon(tg.x, tg.y, baseAng, halfRad, radius));
        gCtx.strokeStyle = borderColor;
        gCtx.lineWidth = borderWidth;
        gCtx.stroke();
      } else {
        const { sx, sy } = worldToScreen(tg.x, tg.y);
        const rTiles = Math.max(0.4, Number(tg.radius || 2.5));
        const rx = rTiles * (TILE_W * 0.5) * Math.SQRT2;
        const ry = rTiles * (TILE_H * 0.5) * Math.SQRT2;

        gCtx.fillStyle = 'rgba(220, 38, 38, 0.14)';
        gCtx.beginPath();
        gCtx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
        gCtx.fill();

        if (progress > 0.01) {
          gCtx.fillStyle = `rgba(239, 68, 68, ${chargeFillAlpha})`;
          gCtx.strokeStyle = `rgba(253, 224, 71, ${chargeRingAlpha})`;
          gCtx.lineWidth = 1.4;
          gCtx.beginPath();
          gCtx.ellipse(
            sx,
            sy,
            Math.max(2, rx * progress),
            Math.max(1, ry * progress),
            0,
            0,
            Math.PI * 2
          );
          gCtx.fill();
          gCtx.stroke();
        }

        gCtx.strokeStyle = borderColor;
        gCtx.lineWidth = borderWidth;
        gCtx.beginPath();
        gCtx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
        gCtx.stroke();
      }
      gCtx.restore();
    }
  }

  function renderGroundIndicators() {
    const gCtx = state.ctx;
    const actorState = state.actorState;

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
      } else if (ef.type === 'meteor_ring' || ef.type === 'stun_wave') {
        const pxR = ef.radius * (TILE_W * 0.5) * (0.4 + t * 0.65);
        gCtx.strokeStyle = ef.type === 'stun_wave' ? '#fde047' : (ef.color || '#f97316');
        gCtx.globalAlpha = 1 - t;
        gCtx.lineWidth = 4;
        gCtx.beginPath();
        gCtx.ellipse(sx, sy, pxR, pxR * 0.5, 0, 0, Math.PI * 2);
        gCtx.stroke();
      } else if (ef.type === 'boss_pattern_burst') {
        const fade = Math.max(0, 1 - t);
        gCtx.fillStyle = `rgba(239, 68, 68, ${(0.26 * fade).toFixed(3)})`;
        gCtx.strokeStyle = `rgba(254, 240, 138, ${(0.88 * fade).toFixed(3)})`;
        gCtx.lineWidth = 2.6;
        if (ef.shape === 'line') {
          const ux = Number(ef.dirX ?? 1);
          const uy = Number(ef.dirY ?? 0);
          const halfW = Math.max(0.2, Number(ef.width || 1.6) * 0.5);
          const len = Math.max(0.4, Number(ef.length || 4.0));
          traceWorldPolygon(gCtx, buildLinePolygon(ef.x, ef.y, ux, uy, halfW, len));
          gCtx.fill();
          gCtx.stroke();
        } else if (ef.shape === 'cone') {
          const baseAng = Number.isFinite(ef.angleRad)
            ? ef.angleRad
            : Math.atan2(Number(ef.dirY || 0), Number(ef.dirX ?? 1));
          const radius = Math.max(0.4, Number(ef.radius ?? ef.length ?? 4.0));
          const halfRad = (Math.max(10, Math.min(360, Number(ef.angleDeg ?? 75))) * Math.PI) / 360;
          traceWorldPolygon(gCtx, buildConePolygon(ef.x, ef.y, baseAng, halfRad, radius));
          gCtx.fill();
          gCtx.stroke();
        } else {
          const rTiles = Math.max(0.4, Number(ef.radius || 2.5));
          const rx = rTiles * (TILE_W * 0.5) * Math.SQRT2;
          const ry = rTiles * (TILE_H * 0.5) * Math.SQRT2;
          gCtx.beginPath();
          gCtx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
          gCtx.fill();
          gCtx.stroke();
        }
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
      const r = m.tpl.isBoss ? 34 : 22;
      gCtx.save();
      gCtx.strokeStyle = m.tpl.isBoss ? '#facc15' : '#ef4444';
      gCtx.lineWidth = 2.2;
      gCtx.beginPath();
      gCtx.ellipse(sx, sy, r, r * 0.5, 0, 0, Math.PI * 2);
      gCtx.stroke();
      gCtx.restore();
    }
  }

  function drawMapProp(p, sx, sy, idx) {
    const gCtx = state.ctx;
    const player = state.player;
    if (p.type === 'torch') {
      drawShadowEllipse(sx, sy, 10, 5, 0.4);
      const frames = SpriteBank.getPropSprite('torch');
      const fIdx = Math.abs(Math.floor(state.worldTime * 9 + idx)) % frames.length;
      const img = frames[fIdx];
      const w = img.width * 2;
      const h = img.height * 2;
      gCtx.drawImage(img, Math.round(sx - w * 0.5), Math.round(sy - h + 6), w, h);
      return;
    }

    const spr = SpriteBank.getPropSprite(p.type);
    if (!spr) return;
    const w = spr.canvas.width * spr.scale;
    const h = spr.canvas.height * spr.scale;
    const shadowRx = p.type.startsWith('building_') ? 72 : p.type.startsWith('tree_') ? 34 : 20;
    drawShadowEllipse(sx, sy, shadowRx, shadowRx * 0.46, 0.48);

    const playerBehind =
      (p.type.startsWith('tree_') || p.type.startsWith('building_')) &&
      (player.x + player.y) < (p.x + p.y) &&
      Math.hypot(player.x - p.x, player.y - p.y) < (p.type.startsWith('building_') ? 3.2 : 2.1);

    gCtx.save();
    if (playerBehind) gCtx.globalAlpha = 0.84;
    gCtx.drawImage(
      spr.canvas,
      Math.round(sx - w * 0.5),
      Math.round(sy - spr.anchorY * spr.scale),
      Math.round(w),
      Math.round(h)
    );
    gCtx.restore();

    if (p.label) {
      drawNameTag(sx, sy - h + 14, p.label, '#d6c39d', null);
    }
  }

  function drawPortalColumn(portal, sx, sy) {
    const gCtx = state.ctx;
    const pulse = Math.sin(state.worldTime * 4) * 3;
    gCtx.save();
    gCtx.strokeStyle = '#60a5fa';
    gCtx.lineWidth = 2.5;
    gCtx.beginPath();
    gCtx.ellipse(sx, sy, 28 + pulse, 14 + pulse * 0.5, 0, 0, Math.PI * 2);
    gCtx.stroke();

    const grad = gCtx.createLinearGradient(sx, sy, sx, sy - 76);
    grad.addColorStop(0, 'rgba(59, 130, 246, 0.52)');
    grad.addColorStop(0.5, 'rgba(168, 85, 247, 0.26)');
    grad.addColorStop(1, 'rgba(59, 130, 246, 0)');
    gCtx.fillStyle = grad;
    gCtx.fillRect(sx - 22, sy - 76, 44, 76);
    gCtx.restore();

    drawNameTag(sx, sy - 72, `🌀 ${portal.name}`, '#93c5fd', portal.subLabel);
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

  function drawGroundDrop(drop, sx, sy) {
    const gCtx = state.ctx;
    const age = Number(drop.age) || 0;
    const bob = Math.sin(state.worldTime * 5 + age * 2) * 3;
    const snapX = Math.round(sx);
    const snapY = Math.round(sy);
    const snapBobY = Math.round(sy + bob);
    drawShadowEllipse(snapX, snapY, 11, 5, 0.45);

    if (drop.rarity === 'legend' || drop.rarity === 'hero' || drop.rarity === 'rare') {
      gCtx.save();
      const beamCol =
        drop.rarity === 'legend' ? 'rgba(250, 204, 21, 0.45)' :
        drop.rarity === 'hero' ? 'rgba(192, 132, 252, 0.35)' :
        'rgba(96, 165, 250, 0.28)';
      const beamH = drop.rarity === 'legend' ? 74 : 44;
      const grad = gCtx.createLinearGradient(snapX, snapY, snapX, snapY - beamH);
      grad.addColorStop(0, beamCol);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      gCtx.fillStyle = grad;
      gCtx.fillRect(snapX - 10, snapY - beamH, 20, beamH);
      gCtx.restore();
    }

    const atlasSpriteId = resolveDropAtlasSpriteId(drop, SpriteAtlas);
    const shimmerFrame = Math.abs(Math.floor(state.worldTime * 2.5 + age * 1.5)) % 2;
    const drawnByAtlas = atlasSpriteId
      ? drawAtlasSprite(atlasSpriteId, 'idle', shimmerFrame, snapX, snapBobY + 2)
      : false;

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
    drawNameTag(snapX, snapBobY - 28, drop.name, nameColor, null, true);
  }

  function drawNpcEntity(npc, sx, sy) {
    const gCtx = state.ctx;
    drawShadowEllipse(sx, sy, 17, 8, 0.48);
    const spr = SpriteBank.getActorSprite(npc.spriteId);
    const frameIdx = Math.abs(Math.floor(state.worldTime * 2)) % spr.frames.idle.length;
    const img = spr.frames.idle[frameIdx];
    const w = spr.w * spr.scale;
    const h = spr.h * spr.scale;

    gCtx.drawImage(img, Math.round(sx - w * 0.5), Math.round(sy - h + 10), Math.round(w), Math.round(h));
    drawNameTag(sx, sy - h + 6, npc.name, '#4ade80', npc.roleTitle);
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
    const animState = isDying
      ? 'dead'
      : Number(mob.hitFlashTimer) > 0
        ? 'hit'
        : mob.patternState?.state === 'telegraph'
          ? 'attack'
          : mob.pose === 'walk'
            ? 'move'
            : mob.pose || 'idle';
    const elapsedMs = isDying
      ? Math.max(0, Number(renderOpts.deathElapsedMs) || 0)
      : Math.max(0, (Number(mob.animTimer) || 0) * 1000);

    // 1) 발밑 그림자 타원 ([P5-1] 보스 텔레그래프 장판 및 타겟 링은 지면 레이어에서 선행 렌더링되어 가려지지 않음)
    drawShadowEllipse(snapX, snapY, arch.shadowRx, arch.shadowRy, isDying ? 0.24 : 0.5);

    // 2) 32색 픽셀 스프라이트 아틀라스 렌더링 (발밑 중심 앵커 정렬 + 무보간 픽셀 고정)
    applyCrispPixelContext(gCtx);
    const drawnByAtlas = drawMonsterSprite(
      gCtx,
      mob,
      animState,
      dir,
      elapsedMs,
      snapX,
      snapY,
      renderOpts.atlasOptions || {}
    );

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
        gCtx.translate(snapX, snapY + 10);
        if (dir === 'left') gCtx.scale(-1, 1);
        gCtx.drawImage(img, Math.round(-w * 0.5), -h, w, h);

        if (!isDying && Number(mob.hitFlashTimer) > 0) {
          const whiteImg = spr.white[legacyPose]?.[fIdx] || spr.white.idle[0];
          gCtx.globalAlpha = 0.88;
          gCtx.drawImage(whiteImg, Math.round(-w * 0.5), -h, w, h);
        }
        gCtx.restore();
      } else {
        drawHeadlessMonsterFallback(gCtx, arch, dir, snapX, snapY);
      }
    }

    if (isDying) {
      return drawnByAtlas;
    }

    // 3) 기절 표시, HP 바 및 이름표 (아키타입 실제 픽셀 높이 기준 비간섭 오프셋 정렬)
    if (Number(mob.stunTimer) > 0) {
      for (let s = 0; s < 3; s++) {
        const ang = (state.worldTime || 0) * 7 + (s * Math.PI * 2) / 3;
        const starX = snapX + Math.cos(ang) * 16;
        const starY = snapY - arch.hudOffsetY + 6 + Math.sin(ang) * 5;
        gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
        gCtx.fillRect(Math.round(starX - 2), Math.round(starY - 2), 5, 5);
      }
    }

    const maxHp = Math.max(1, Number(mob.maxHp ?? tpl?.hp) || 1);
    const curHp = Math.max(0, Number(mob.hp) || 0);
    const hpRatio = Math.min(1, curHp / maxHp);
    const barW = arch.hpBarWidth;
    const barY = snapY - arch.hudOffsetY;

    if (curHp < maxHp || arch.isBoss || state.actorState?.targetMonster === mob) {
      gCtx.fillStyle = 'rgba(0,0,0,0.82)';
      gCtx.fillRect(Math.round(snapX - barW * 0.5 - 1), barY - 1, barW + 2, 6);
      gCtx.fillStyle = arch.isBoss
        ? VALTRA_PALETTE_BY_KEY.flame_amber
        : VALTRA_PALETTE_BY_KEY.blood_scarlet;
      gCtx.fillRect(Math.round(snapX - barW * 0.5), barY, Math.round(barW * hpRatio), 4);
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
        : '#fca5a5';

    const castSubLabel =
      mob.patternState?.state === 'telegraph' && mob.patternState.activeTelegraph?.name
        ? `⚠ ${mob.patternState.activeTelegraph.name}`
        : null;

    drawNameTag(snapX, barY - 6, mobLabel, mobColor, castSubLabel, !arch.isBoss);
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

  function drawPlayerEntity(sx, sy) {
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

    prevPlayerRenderTrack = {
      mapId: currentMapId,
      x: Number(player.x),
      y: Number(player.y),
      facing: visual.direction
    };

    const snapX = Math.round(Number(sx) || 0);
    const snapY = Math.round(Number(sy) || 0);
    const meta = visual.meta;

    // 1) 발밑 그림자 타원 및 가속·변신 발판 링 ([P5-1] 보스 예고 장판은 지면 레이어에서 선행 렌더링됨)
    drawShadowEllipse(snapX, snapY, meta.shadowRx, meta.shadowRy, 0.52);

    if (player.buffs?.hasteRemainSec > 0) {
      gCtx.save();
      gCtx.strokeStyle = 'rgba(74, 222, 128, 0.45)';
      gCtx.lineWidth = 1.8;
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

    // 2) 캐릭터 16비트 픽셀 스프라이트 (imageSmoothingEnabled = false, 발밑 중앙 정수 스냅)
    applyCrispPixelContext(gCtx);
    const drawnByAtlas = visual.sheetId
      ? drawAtlasSprite(visual.sheetId, visual.state, visual.frameIndex, snapX, snapY, {
          direction: visual.direction
        })
      : false;

    let legacySpr = null;
    let legacyFrameIdx = 0;
    if (!drawnByAtlas) {
      if (canUseOffscreenDomCanvas()) {
        const legacyKey = visual.isPolymorphed
          ? `poly_${player.polymorph?.activeId || 'oblivion_knight'}`
          : visual.classId;
        legacySpr = SpriteBank.getActorSprite(legacyKey);
        const frames = legacySpr.frames[visual.state] || legacySpr.frames.idle;
        legacyFrameIdx = visual.frameIndex % frames.length;
        const img = frames[legacyFrameIdx];
        const w = Math.round(legacySpr.w * legacySpr.scale);
        const h = Math.round(legacySpr.h * legacySpr.scale);
        gCtx.save();
        applyCrispPixelContext(gCtx);
        gCtx.translate(snapX, snapY + 10);
        if (visual.facing < 0) gCtx.scale(-1, 1);
        gCtx.drawImage(img, Math.round(-w * 0.5), -h, w, h);
        gCtx.restore();
      } else {
        drawHeadlessCharacterFallback(gCtx, visual, snapX, snapY);
      }
    }

    // 3) 고강화 무기/변신 오라 및 피격 플래시 연출
    if (visual.isPolymorphed && typeof gCtx.createRadialGradient === 'function') {
      const auraY = snapY - Math.round(meta.hudOffsetY * 0.52);
      gCtx.save();
      const polyGlow = gCtx.createRadialGradient(snapX, auraY, 4, snapX, auraY, 34);
      polyGlow.addColorStop(0, 'rgba(124, 58, 237, 0.20)');
      polyGlow.addColorStop(0.6, 'rgba(242, 201, 76, 0.12)');
      polyGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      gCtx.fillStyle = polyGlow;
      gCtx.beginPath();
      gCtx.arc(snapX, auraY, 34, 0, Math.PI * 2);
      gCtx.fill();
      gCtx.restore();
    }

    const wpEnchant = Number(derivedStats.weaponEnchant) || 0;
    if (wpEnchant >= 7 && typeof gCtx.createRadialGradient === 'function') {
      const auraCol =
        wpEnchant >= 10 ? 'rgba(216, 180, 254, 0.45)' :
        wpEnchant === 9 ? 'rgba(250, 204, 21, 0.44)' :
        wpEnchant === 8 ? 'rgba(248, 113, 113, 0.40)' :
        'rgba(125, 211, 252, 0.38)';
      const wepX = snapX + visual.facing * meta.weaponAuraOffsetX;
      const wepY = snapY - meta.weaponAuraOffsetY;
      gCtx.save();
      const grad = gCtx.createRadialGradient(
        wepX,
        wepY,
        3,
        wepX,
        wepY,
        24 + Math.sin((state.worldTime || 0) * 10) * 4
      );
      grad.addColorStop(0, VALTRA_PALETTE_BY_KEY.holy_ivory);
      grad.addColorStop(0.35, auraCol);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      gCtx.fillStyle = grad;
      gCtx.beginPath();
      gCtx.arc(wepX, wepY, 28, 0, Math.PI * 2);
      gCtx.fill();
      gCtx.restore();
    }

    if (visual.hitFlashing) {
      if (drawnByAtlas) {
        drawAtlasSprite(visual.sheetId, visual.state, visual.frameIndex, snapX, snapY, {
          direction: visual.direction,
          silhouetteColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          alpha: 0.68
        });
      } else if (legacySpr) {
        const whiteImg =
          legacySpr.white[visual.state]?.[legacyFrameIdx] || legacySpr.white.idle[0];
        const w = Math.round(legacySpr.w * legacySpr.scale);
        const h = Math.round(legacySpr.h * legacySpr.scale);
        gCtx.save();
        gCtx.translate(snapX, snapY + 10);
        if (visual.facing < 0) gCtx.scale(-1, 1);
        gCtx.globalAlpha = 0.7;
        gCtx.drawImage(whiteImg, Math.round(-w * 0.5), -h, w, h);
        gCtx.restore();
      }
    }

    // 4) 캐릭터 머리 위 체력바·이름표 (스프라이트 높이에 맞춰 겹치지 않게 오프셋 정렬)
    const maxHp = Math.max(1, Number(derivedStats.maxHp ?? player.maxHp ?? player.hp) || 1);
    const curHp = Math.max(0, Math.min(maxHp, Number(player.hp) || 0));
    const hpRatio = curHp / maxHp;
    const barW = visual.hpBarWidth;
    const barY = snapY - visual.hudOffsetY;

    gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
    gCtx.fillRect(Math.round(snapX - barW * 0.5 - 1), barY - 1, barW + 2, 6);
    gCtx.fillStyle = VALTRA_PALETTE_BY_KEY.shadow_umbral;
    gCtx.fillRect(Math.round(snapX - barW * 0.5), barY, barW, 4);
    gCtx.fillStyle =
      hpRatio <= 0.3
        ? VALTRA_PALETTE_BY_KEY.blood_scarlet
        : visual.isPolymorphed
          ? VALTRA_PALETTE_BY_KEY.gold_legend
          : VALTRA_PALETTE_BY_KEY.venom_emerald;
    gCtx.fillRect(Math.round(snapX - barW * 0.5), barY, Math.round(barW * hpRatio), 4);

    const alignVal = player.alignment ?? 500;
    const nameCol = alignVal >= 600 ? '#93c5fd' : alignVal < 400 ? '#f87171' : '#f8fafc';
    const titlePrefix = wpEnchant >= 7 ? `[+${wpEnchant}] ` : '';
    drawNameTag(snapX, barY - 6, `${titlePrefix}${player.nickname || '모험가'}`, nameCol, null);
    return drawnByAtlas;
  }

  function drawNameTag(sx, sy, text, color, subText = null, compact = false) {
    const gCtx = state.ctx;
    gCtx.save();
    gCtx.font = compact ? 'bold 11px "Malgun Gothic", sans-serif' : 'bold 12px "Malgun Gothic", sans-serif';
    gCtx.textAlign = 'center';
    gCtx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    gCtx.fillText(text, Math.round(sx + 1), Math.round(sy + 1));
    gCtx.fillStyle = color;
    gCtx.fillText(text, Math.round(sx), Math.round(sy));

    if (subText) {
      gCtx.font = 'bold 10px "Malgun Gothic", sans-serif';
      gCtx.fillStyle = '#000';
      gCtx.fillText(subText, Math.round(sx + 1), Math.round(sy - 13));
      gCtx.fillStyle = '#fde047';
      gCtx.fillText(subText, Math.round(sx), Math.round(sy - 14));
    }
    gCtx.restore();
  }

  function renderProjectilesAndMeteors() {
    const gCtx = state.ctx;
    const player = state.player;

    (state.projectiles || []).forEach((p) => {
      const { sx, sy } = worldToScreen(p.x, p.y);
      const py = sy - 24;
      gCtx.save();
      if (p.kind === 'arrow' || p.kind === 'triple_arrow' || p.kind === 'bone_arrow') {
        const targetPos = p.fromPlayer && p.target
          ? worldToScreen(p.target.x, p.target.y)
          : worldToScreen(player.x, player.y);
        const ang = Math.atan2((targetPos.sy - 24) - py, targetPos.sx - sx);
        gCtx.translate(sx, py);
        gCtx.rotate(ang);
        gCtx.fillStyle = p.color;
        gCtx.fillRect(-10, -1.5, 20, 3);
        gCtx.fillStyle = '#ffffff';
        gCtx.fillRect(8, -2.5, 4, 5);
      } else if (p.kind === 'mini_fireball') {
        const targetPos = worldToScreen(
          p.target && p.target.hp > 0 ? p.target.x : (p.targetX ?? p.x),
          p.target && p.target.hp > 0 ? p.target.y : (p.targetY ?? p.y)
        );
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
      const { sx, sy } = worldToScreen(ef.x, ef.y);
      const progress = 1 - ef.life / ef.maxLife;
      const mx = sx + (1 - progress) * 140;
      const my = sy - (1 - progress) * 260;

      gCtx.save();
      gCtx.strokeStyle = 'rgba(249, 115, 22, 0.75)';
      gCtx.lineWidth = 14;
      gCtx.beginPath();
      gCtx.moveTo(mx, my);
      gCtx.lineTo(mx + 45, my - 85);
      gCtx.stroke();

      gCtx.fillStyle = '#ea580c';
      gCtx.beginPath();
      gCtx.arc(mx, my, 18, 0, Math.PI * 2);
      gCtx.fill();
      gCtx.fillStyle = '#fef08a';
      gCtx.beginPath();
      gCtx.arc(mx, my, 10, 0, Math.PI * 2);
      gCtx.fill();
      gCtx.restore();
    });
  }

  function renderTorchLightingAndVignette(map) {
    const gCtx = state.ctx;
    const W = state.canvas.width;
    const H = state.canvas.height;

    gCtx.save();
    gCtx.globalCompositeOperation = 'lighter';
    map.props.forEach((p, idx) => {
      if (p.type !== 'torch') return;
      const { sx, sy } = worldToScreen(p.x, p.y);
      if (sx < -200 || sx > W + 200 || sy < -200 || sy > H + 200) return;

      const flicker = 115 + Math.sin(state.worldTime * 11 + idx * 1.7) * 12;
      const grad = gCtx.createRadialGradient(sx, sy - 26, 6, sx, sy - 16, flicker);
      grad.addColorStop(0, 'rgba(255, 168, 52, 0.24)');
      grad.addColorStop(0.5, 'rgba(234, 88, 12, 0.09)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      gCtx.fillStyle = grad;
      gCtx.beginPath();
      gCtx.arc(sx, sy - 16, flicker, 0, Math.PI * 2);
      gCtx.fill();
    });
    gCtx.restore();

    gCtx.save();
    const outerR = Math.max(W, H) * 0.72;
    const innerR = Math.min(W, H) * (map.isSafeZone ? 0.34 : 0.26);
    const vig = gCtx.createRadialGradient(W * 0.5, H * 0.5, innerR, W * 0.5, H * 0.5, outerR);
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, map.isSafeZone ? 'rgba(6, 5, 4, 0.52)' : 'rgba(5, 7, 5, 0.68)');
    gCtx.fillStyle = vig;
    gCtx.fillRect(0, 0, W, H);
    gCtx.restore();
  }

  function renderParticlesAndDamagePopups() {
    const gCtx = state.ctx;

    (state.particles || []).forEach((pt) => {
      const { sx, sy } = worldToScreen(pt.wx, pt.wy);
      gCtx.save();
      gCtx.globalAlpha = Math.max(0, 1 - pt.age / pt.life);
      gCtx.fillStyle = pt.color;
      gCtx.fillRect(Math.round(sx + pt.ox), Math.round(sy + pt.oy), pt.size, pt.size);
      gCtx.restore();
    });

    (state.floatingTexts || []).forEach((ft) => {
      const { sx, sy } = worldToScreen(ft.wx, ft.wy);
      const t = ft.age / ft.life;
      const liftY = sy - 54 - t * 36;
      const pxX = sx + ft.driftX * t;

      gCtx.save();
      gCtx.globalAlpha = t > 0.7 ? Math.max(0, (1 - t) / 0.3) : 1;
      gCtx.textAlign = 'center';

      let fontSize = 15;
      let color = '#ffffff';
      if (ft.style === 'crit') {
        const popScale = t < 0.18 ? 1 + (0.18 - t) * 2.2 : 1;
        fontSize = Math.round(23 * popScale);
        color = '#fde047';
      } else if (ft.style === 'miss') {
        fontSize = 13;
        color = '#9ca3af';
      } else if (ft.style === 'heal') {
        fontSize = 16;
        color = '#4ade80';
      } else if (ft.style === 'player_hit') {
        fontSize = 15;
        color = '#f87171';
      }

      gCtx.font = `900 ${fontSize}px "Malgun Gothic", sans-serif`;
      gCtx.lineWidth = 3.5;
      gCtx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
      gCtx.strokeText(ft.text, Math.round(pxX), Math.round(liftY));
      gCtx.fillStyle = color;
      gCtx.fillText(ft.text, Math.round(pxX), Math.round(liftY));
      gCtx.restore();
    });
  }

  function renderMinimap() {
    if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return;
    const minimapCtx = state.minimapCtx;
    const minimapCanvas = state.minimapCanvas;
    const player = state.player;
    if (!minimapCtx || !minimapCanvas || !player) return;

    const map = GameData.MAPS[player.mapId];
    if (!map) return;
    const W = minimapCanvas.width;
    const H = minimapCanvas.height;

    minimapCtx.fillStyle = map.isSafeZone ? '#111613' : '#0d130d';
    minimapCtx.fillRect(0, 0, W, H);

    const scaleX = W / map.size;
    const scaleY = H / map.size;

    for (let y = 0; y < map.size; y += 1) {
      for (let x = 0; x < map.size; x += 1) {
        const code = map.tiles[y][x];
        if (code === 1) minimapCtx.fillStyle = '#3f4448';
        else if (code === 2) minimapCtx.fillStyle = '#3b2e21';
        else if (code === 3) minimapCtx.fillStyle = '#451f2b';
        else continue;
        minimapCtx.fillRect(x * scaleX, y * scaleY, Math.ceil(scaleX), Math.ceil(scaleY));
      }
    }

    map.portals.forEach((pt) => {
      minimapCtx.fillStyle = '#c084fc';
      minimapCtx.beginPath();
      minimapCtx.arc(pt.x * scaleX, pt.y * scaleY, 4, 0, Math.PI * 2);
      minimapCtx.fill();
    });

    map.npcs.forEach((npc) => {
      minimapCtx.fillStyle = '#38bdf8';
      minimapCtx.fillRect(npc.x * scaleX - 2, npc.y * scaleY - 2, 4, 4);
    });

    (state.monsters || []).forEach((m) => {
      if (m.hp <= 0) return;
      if (m.tpl.isBoss) {
        const r = 4.5 + Math.sin(state.worldTime * 8) * 1.5;
        minimapCtx.fillStyle = '#facc15';
        minimapCtx.beginPath();
        minimapCtx.arc(m.x * scaleX, m.y * scaleY, r, 0, Math.PI * 2);
        minimapCtx.fill();
        minimapCtx.strokeStyle = '#ef4444';
        minimapCtx.lineWidth = 1.5;
        minimapCtx.stroke();
      } else {
        minimapCtx.fillStyle = '#ef4444';
        minimapCtx.fillRect(m.x * scaleX - 1.5, m.y * scaleY - 1.5, 3, 3);
      }
    });

    RemotePlayers.drawMinimapDots(minimapCtx, player.mapId, scaleX, scaleY, Date.now());

    minimapCtx.fillStyle = '#ffffff';
    minimapCtx.beginPath();
    minimapCtx.arc(player.x * scaleX, player.y * scaleY, 3.5, 0, Math.PI * 2);
    minimapCtx.fill();
  }

  return {
    worldToIso,
    worldToScreen,
    screenToWorld,
    triggerShake,
    triggerScreenFlash,
    initCanvas,
    ensureDisplayReady,
    updateCamera,
    drawAtlasSprite,
    drawMonsterEntity,
    drawPlayerEntity,
    renderBossTelegraphs,
    renderWorld,
    renderMinimap
  };
}
