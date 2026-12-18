/* ==========================================================================
   remotePlayers.js - 발트라 연대기 원격 플레이어 120ms 보간·Y-깊이정렬 렌더러
   - 직업 4종 및 변신 3종 도트 애니메이션, 발밑 그림자/동맹 링, 직업별 이름표, 미니맵 마커
   ========================================================================== */

import { createInterpBuffer } from '../net/interp.js';
import { SpriteBank } from '../render/spriteBank.js';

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

export const RemotePlayers = (() => {
  const interp = createInterpBuffer();
  const peers = new Map();

  function syncFromPresence(onlineList = [], selfId = '') {
    const selfKey = String(selfId || '').trim();
    const activeIds = new Set();
    const now = Date.now();

    for (const entry of onlineList) {
      const id = String(entry?.character_id ?? entry?.id ?? '').trim();
      if (!id || id === selfKey) continue;
      activeIds.add(id);

      const entryMap = normalizeMapId(entry.map ?? entry.mapId);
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
    if (!pkt || !pkt.id) return;
    const id = String(pkt.id).trim();
    if (!id || id === String(selfId || '').trim()) return;

    const mapId = normalizeMapId(pkt.map ?? pkt.mapId);
    let peer = peers.get(id);
    if (!peer) {
      peer = {
        id,
        name: String(pkt.name || '영웅'),
        classId: String(pkt.classId || 'knight'),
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
      if (pkt.classId) peer.classId = String(pkt.classId);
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
  }

  function update(dt) {
    for (const peer of peers.values()) {
      peer.animTimer += dt;
    }
  }

  function drawRemoteActor(ctx, peer, sample, sx, sy) {
    const polyId = sample.polyId ?? peer.polyId;
    const classId = sample.classId || peer.classId || 'knight';
    const spriteKey = polyId ? `poly_${polyId}` : classId;
    const spr = SpriteBank.getActorSprite(spriteKey);

    const pose = sample.anim || peer.anim || 'idle';
    const frames = spr.frames[pose] || spr.frames.idle;
    const animSpd = pose === 'attack' ? 11 : pose === 'walk' ? 8.5 : 2.5;
    const fIdx = Math.abs(Math.floor(peer.animTimer * animSpd)) % frames.length;
    const img = frames[fIdx];

    const w = spr.w * spr.scale;
    const h = spr.h * spr.scale;
    const dir = (sample.dir ?? peer.dir ?? 1) < 0 ? -1 : 1;

    // 발밑 타원 그림자 및 은은한 청록 동맹 발판 링
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.ellipse(sx + 3, sy + 2, 17, 8, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(52, 211, 153, 0.38)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(sx, sy, 18, 9, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 도트 캐릭터 스프라이트
    ctx.save();
    ctx.translate(Math.round(sx), Math.round(sy + 10));
    if (dir < 0) ctx.scale(-1, 1);
    ctx.drawImage(img, Math.round(-w * 0.5), Math.round(-h), Math.round(w), Math.round(h));
    ctx.restore();

    // 머리 위 직업별 색상 이름표
    const levelVal = Number(sample.level || peer.level || 1);
    const displayName = `Lv.${levelVal} ${sample.name || peer.name || '영웅'}`;
    const nameColor = CLASS_NAME_COLORS[classId] || '#e2e8f0';
    const tagX = Math.round(sx);
    const tagY = Math.round(sy - h + 4);

    ctx.save();
    ctx.font = 'bold 12px "Malgun Gothic", sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
    ctx.strokeText(displayName, tagX, tagY);
    ctx.fillStyle = nameColor;
    ctx.fillText(displayName, tagX, tagY);
    ctx.restore();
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
  }

  return {
    syncFromPresence,
    onMovePacket,
    update,
    collectRenderables,
    drawMinimapDots,
    getCount,
    getVisibleCount,
    clear
  };
})();
