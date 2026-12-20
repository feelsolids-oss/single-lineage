/* ==========================================================================
   remotePlayers.js - 발트라 연대기 원격 플레이어 120ms 보간·Y-깊이정렬 렌더러
   - 직업 4종 및 변신 3종 도트 애니메이션, 발밑 그림자/동맹 링, 직업별 이름표, 미니맵 마커
   ========================================================================== */

import { createInterpBuffer } from '../net/interp.js';
import { SpriteBank } from '../render/spriteBank.js';
import { VALTRA_PALETTE_BY_KEY } from '../ui/palette.js';
import { SpriteAtlas } from '../ui/spriteAtlas.js';
import { resolveCharacterSpriteState } from '../ui/classSprites.js';

export const CLASS_NAME_COLORS = Object.freeze({
  knight: '#fbbf24', // 철갑기사 - 호박금
  elf: '#4ade80',    // 숲의 엘프 - 에메랄드
  wizard: '#c084fc', // 흑마법사 - 비전 퍼플
  dark: '#f87171'    // 그림자 암살자 - 진홍
});

function normalizeMapId(mapId) {
  if (mapId === 'village') return 'whisper_isle';
  if (mapId === 'forest') return 'ash_forest';
  return String(mapId || 'whisper_isle');
}

export function createRemotePlayersTracker(interpOptions = {}) {
  const interp = createInterpBuffer(interpOptions);
  const peers = new Map();
  let activeMapId = '';

  function setActiveMap(mapId, { clearOnChange = true, forceClear = false } = {}) {
    if (mapId === null || mapId === undefined || mapId === '') {
      if (forceClear) {
        peers.clear();
        interp.clear();
      }
      activeMapId = '';
      return activeMapId;
    }
    const nextNorm = normalizeMapId(mapId);
    if (forceClear || (clearOnChange && activeMapId && activeMapId !== nextNorm)) {
      peers.clear();
      interp.clear();
    } else if (clearOnChange) {
      for (const [id, peer] of Array.from(peers.entries())) {
        if (normalizeMapId(peer.map) !== nextNorm) {
          peers.delete(id);
          interp.remove(id);
        }
      }
    }
    activeMapId = nextNorm;
    return activeMapId;
  }

  function handoffToMap(nextMapId) {
    peers.clear();
    interp.clear();
    activeMapId = nextMapId ? normalizeMapId(nextMapId) : '';
    return activeMapId;
  }

  function getActiveMap() {
    return activeMapId;
  }

  function syncFromPresence(onlineList = [], selfId = '') {
    const selfKey = String(selfId || '').trim();
    const activeIds = new Set();
    const now = Date.now();

    for (const entry of onlineList) {
      const id = String(entry?.character_id ?? entry?.id ?? '').trim();
      if (!id || id === selfKey) continue;

      const entryMap = normalizeMapId(entry.map ?? entry.mapId);
      if (activeMapId && entryMap !== activeMapId) {
        continue;
      }
      activeIds.add(id);

      const hasCoords = Number.isFinite(Number(entry.x)) && Number.isFinite(Number(entry.y));
      let peer = peers.get(id);

      if (!peer) {
        peer = {
          id,
          name: String(entry.name || '영웅'),
          classId: String(entry.classId || entry.class_id || 'knight'),
          polyId: entry.polyId ?? null,
          level: Number(entry.level || 1),
          map: entryMap,
          dir: entry.dir ?? 1,
          anim: String(entry.anim || 'idle'),
          animTimer: 0
        };
        peers.set(id, peer);

        if (hasCoords) {
          interp.pushSnapshot(
            id,
            {
              x: Number(entry.x),
              y: Number(entry.y),
              map: peer.map,
              dir: peer.dir,
              anim: peer.anim,
              name: peer.name,
              classId: peer.classId,
              polyId: peer.polyId,
              level: peer.level
            },
            now
          );
        }
      } else {
        const prevMap = peer.map;
        peer.name = String(entry.name || peer.name || '영웅');
        peer.classId = String(entry.classId || entry.class_id || peer.classId || 'knight');
        peer.polyId = entry.polyId !== undefined ? entry.polyId : peer.polyId;
        peer.level = Number(entry.level || peer.level || 1);
        peer.map = entryMap || peer.map;

        if (hasCoords && (!interp.sample(id, now) || peer.map !== prevMap)) {
          interp.pushSnapshot(
            id,
            {
              x: Number(entry.x),
              y: Number(entry.y),
              map: peer.map,
              dir: entry.dir ?? peer.dir ?? 1,
              anim: String(entry.anim || 'idle'),
              name: peer.name,
              classId: peer.classId,
              polyId: peer.polyId,
              level: peer.level
            },
            now
          );
        }
      }
    }

    for (const existingId of Array.from(peers.keys())) {
      if (!activeIds.has(existingId)) {
        peers.delete(existingId);
        interp.remove(existingId);
      }
    }
  }

  function onMovePacket(pkt, selfId = '') {
    if (!pkt || !(pkt.id || pkt.character_id)) return false;
    const id = String(pkt.id ?? pkt.character_id).trim();
    if (!id || id === String(selfId || '').trim()) return false;

    const mapId = normalizeMapId(pkt.map ?? pkt.mapId);
    if (activeMapId && mapId !== activeMapId) {
      return false;
    }

    let peer = peers.get(id);
    if (!peer) {
      peer = {
        id,
        name: String(pkt.name || '영웅'),
        classId: String(pkt.classId || pkt.class_id || 'knight'),
        polyId: pkt.polyId ?? null,
        level: Number(pkt.level || 1),
        map: mapId,
        dir: pkt.dir ?? 1,
        anim: String(pkt.anim || 'idle'),
        animTimer: 0
      };
      peers.set(id, peer);
    } else {
      if (pkt.name) peer.name = String(pkt.name);
      if (pkt.classId || pkt.class_id) peer.classId = String(pkt.classId || pkt.class_id);
      if (pkt.polyId !== undefined) peer.polyId = pkt.polyId;
      if (pkt.level) peer.level = Number(pkt.level);
      peer.map = mapId;
      peer.dir = pkt.dir ?? peer.dir;
      peer.anim = String(pkt.anim || 'idle');
    }

    interp.pushSnapshot(
      id,
      {
        ...pkt,
        map: mapId
      },
      Date.now()
    );
    return true;
  }

  function removePeer(characterId) {
    const id = String(characterId || '').trim();
    if (!id) return false;
    const existed = peers.delete(id);
    interp.remove(id);
    return existed;
  }

  function update(dt) {
    for (const peer of peers.values()) {
      peer.animTimer += dt;
    }
  }

  function canUseDomOffscreenCanvas() {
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

  function drawRemoteActor(ctx, peer, sample, sx, sy) {
    if (!ctx) return false;
    ctx.imageSmoothingEnabled = false;

    const polyId = sample.polyId ?? peer.polyId ?? null;
    const classId = sample.classId || peer.classId || 'knight';
    const prevPos =
      Number.isFinite(peer.lastRenderX) && Number.isFinite(peer.lastRenderY)
        ? { x: peer.lastRenderX, y: peer.lastRenderY }
        : null;

    const visual = resolveCharacterSpriteState({
      player: {
        classId,
        polyId,
        x: Number(sample.x),
        y: Number(sample.y)
      },
      actorState: {
        pose: sample.anim || peer.anim || 'idle',
        animTimer: peer.animTimer || 0,
        facing: sample.dir ?? peer.dir
      },
      prevPos,
      prevFacing: peer.lastRenderFacing || 'right',
      isoSpace: true,
      registry: SpriteAtlas
    });

    peer.lastRenderX = Number(sample.x);
    peer.lastRenderY = Number(sample.y);
    peer.lastRenderFacing = visual.direction;

    const snapX = Math.round(Number(sx) || 0);
    const snapY = Math.round(Number(sy) || 0);
    const meta = visual.meta;

    // 발밑 타원 그림자 및 은은한 청록 동맹 발판 링
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.ellipse(snapX + 3, snapY + 2, meta.shadowRx - 1, meta.shadowRy - 0.5, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = visual.isPolymorphed
      ? 'rgba(242, 201, 76, 0.46)'
      : 'rgba(52, 211, 153, 0.38)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(snapX, snapY, meta.shadowRx, meta.shadowRy + 0.5, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 16비트 픽셀 아틀라스 캐릭터 스프라이트 (폴백 포함)
    const drawnByAtlas = visual.sheetId
      ? SpriteAtlas.drawSpriteFrame(
          ctx,
          visual.sheetId,
          visual.state,
          visual.frameIndex,
          snapX,
          snapY,
          { direction: visual.direction }
        )
      : false;

    if (!drawnByAtlas) {
      if (canUseDomOffscreenCanvas()) {
        const spriteKey = polyId ? `poly_${polyId}` : visual.classId;
        const spr = SpriteBank.getActorSprite(spriteKey);
        const frames = spr.frames[visual.state] || spr.frames.idle;
        const img = frames[visual.frameIndex % frames.length];
        const w = Math.round(spr.w * spr.scale);
        const h = Math.round(spr.h * spr.scale);
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.translate(snapX, snapY + 10);
        if (visual.facing < 0) ctx.scale(-1, 1);
        ctx.drawImage(img, Math.round(-w * 0.5), -h, w, h);
        ctx.restore();
      } else if (typeof ctx.fillRect === 'function') {
        const boxW = visual.isPolymorphed ? 26 : 20;
        const boxH = visual.isPolymorphed ? 60 : 50;
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
        ctx.fillRect(snapX - Math.floor(boxW * 0.5) - 1, snapY - boxH - 1, boxW + 2, boxH + 1);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.cloth_indigo;
        ctx.fillRect(snapX - Math.floor(boxW * 0.5), snapY - boxH, boxW, boxH - 1);
      }
    }

    // 머리 위 체력바(선택적) 및 직업별 색상 이름표 (스프라이트 높이에 맞춰 오프셋 정렬)
    const hasRemoteHp =
      Number.isFinite(Number(sample.hp)) &&
      Number.isFinite(Number(sample.maxHp)) &&
      Number(sample.maxHp) > 0;
    let tagY = snapY - visual.hudOffsetY;
    if (hasRemoteHp) {
      const ratio = Math.max(0, Math.min(1, Number(sample.hp) / Number(sample.maxHp)));
      const barW = visual.hpBarWidth;
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
      ctx.fillRect(Math.round(snapX - barW * 0.5 - 1), tagY - 1, barW + 2, 6);
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.venom_emerald;
      ctx.fillRect(Math.round(snapX - barW * 0.5), tagY, Math.round(barW * ratio), 4);
      tagY -= 6;
    }

    const levelVal = Number(sample.level || peer.level || 1);
    const displayName = `Lv.${levelVal} ${sample.name || peer.name || '영웅'}`;
    const nameColor = CLASS_NAME_COLORS[visual.classId] || '#e2e8f0';

    ctx.save();
    ctx.font = 'bold 12px "Malgun Gothic", sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
    ctx.strokeText(displayName, snapX, tagY);
    ctx.fillStyle = nameColor;
    ctx.fillText(displayName, snapX, tagY);
    ctx.restore();
    return drawnByAtlas;
  }

  function collectRenderables(currentMapId, worldToScreenFn, ctx, nowMs = Date.now()) {
    const normCurrent = normalizeMapId(currentMapId);
    const renderables = [];
    const W = ctx?.canvas?.width || 1920;
    const H = ctx?.canvas?.height || 1080;

    for (const [id, peer] of peers.entries()) {
      const sample = interp.sample(id, nowMs);
      if (!sample) continue;
      const peerMap = normalizeMapId(sample.map || peer.map);
      if (peerMap !== normCurrent) continue;

      const pos = worldToScreenFn(sample.x, sample.y);
      if (pos.sx < -180 || pos.sx > W + 180 || pos.sy < -180 || pos.sy > H + 180) {
        continue;
      }

      renderables.push({
        depthY: pos.iy,
        draw: () => drawRemoteActor(ctx, peer, sample, pos.sx, pos.sy)
      });
    }

    return renderables;
  }

  function drawMinimapDots(minimapCtx, currentMapId, scaleX, scaleY, nowMs = Date.now()) {
    if (!minimapCtx) return;
    const normCurrent = normalizeMapId(currentMapId);

    for (const [id, peer] of peers.entries()) {
      const sample = interp.sample(id, nowMs);
      if (!sample) continue;
      const peerMap = normalizeMapId(sample.map || peer.map);
      if (peerMap !== normCurrent) continue;

      const mx = sample.x * scaleX;
      const my = sample.y * scaleY;
      minimapCtx.save();
      minimapCtx.fillStyle = '#34d399';
      minimapCtx.beginPath();
      minimapCtx.arc(mx, my, 3, 0, Math.PI * 2);
      minimapCtx.fill();
      minimapCtx.strokeStyle = '#064e3b';
      minimapCtx.lineWidth = 1;
      minimapCtx.stroke();
      minimapCtx.restore();
    }
  }

  function getCount() {
    return peers.size;
  }

  function getVisibleCount(currentMapId, nowMs = Date.now()) {
    if (!currentMapId) return 0;
    const normCurrent = normalizeMapId(currentMapId);
    let count = 0;
    for (const [id, peer] of peers.entries()) {
      const sample = interp.sample(id, nowMs);
      const peerMap = normalizeMapId(sample?.map || peer.map);
      if (sample && peerMap === normCurrent) {
        count += 1;
      }
    }
    return count;
  }

  function clear() {
    peers.clear();
    interp.clear();
    activeMapId = '';
  }

  return {
    setActiveMap,
    handoffToMap,
    getActiveMap,
    removePeer,
    syncFromPresence,
    onMovePacket,
    update,
    collectRenderables,
    drawMinimapDots,
    getCount,
    getVisibleCount,
    clear
  };
}

export const RemotePlayers = createRemotePlayersTracker();
