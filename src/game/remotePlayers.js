/* ==========================================================================
   remotePlayers.js - 발트라 연대기 원격 플레이어 120ms 보간·Y-깊이정렬 렌더러
   - 직업 4종 및 변신 3종 도트 애니메이션, 발밑 그림자/동맹 링, 직업별 이름표, 미니맵 마커
   ========================================================================== */

import { createInterpBuffer } from '../net/interp.js';
import {
  AOI_RADIUS_TILES,
  calcTileDistance,
  isWithinAoiRadius
} from '../net/netConfig.js';
import {
  SCREEN_READABILITY_SPEC,
  computeReadabilityMetrics
} from './viewportCamera.js';
import { SpriteBank } from '../render/spriteBank.js';
import { VALTRA_PALETTE_BY_KEY } from '../ui/palette.js';
import {
  decodeAlignmentPresenceGrade,
  getAlignmentSpec
} from '../core/alignment.js';
import {
  isValidTacticalFormId,
  normalizeHasteTier,
  resolveVisualTacticalFormId
} from '../core/tacticalForms.js';
import { SpriteAtlas } from '../ui/spriteAtlas.js';
import { drawCompanionSmart } from '../ui/companionSprites.js';
import { resolveCharacterSpriteState } from '../ui/classSprites.js';
import {
  toActionRenderKey,
  resolveMotionRenderDescriptor,
  drawMotionCueOverlay
} from '../gfx/motionRenderer.js';
import { AtlasLoader } from '../gfx/atlasLoader.js';
import { drawWeaponBladeAura } from '../gfx/lootAndAuraFx.js';
import {
  resolveActorAtlasKey,
  createAtlasMotionTracker,
  buildFrameRequest,
  drawActorAtlasFrame
} from '../gfx/atlasDrawPipeline.js';

export const CLASS_NAME_COLORS = Object.freeze({
  knight: VALTRA_PALETTE_BY_KEY.gold_legend,
  elf: VALTRA_PALETTE_BY_KEY.venom_emerald,
  wizard: VALTRA_PALETTE_BY_KEY.arcane_violet,
  dark: VALTRA_PALETTE_BY_KEY.blood_scarlet
});

export function resolveAlignmentNameplatePalette(scoreOrCode) {
  const grade = decodeAlignmentPresenceGrade(scoreOrCode);
  const spec = getAlignmentSpec(grade);
  const textColor =
    VALTRA_PALETTE_BY_KEY[spec.nameplatePaletteKey] || VALTRA_PALETTE_BY_KEY.holy_ivory;
  const subColor =
    VALTRA_PALETTE_BY_KEY[spec.nameplateSubPaletteKey] || VALTRA_PALETTE_BY_KEY.bone_parchment;
  const bountyCoreColor =
    grade === 'deep_chaos'
      ? VALTRA_PALETTE_BY_KEY.gold_legend
      : VALTRA_PALETTE_BY_KEY.gold_antique;
  const bountyOuterColor =
    grade === 'deep_chaos'
      ? VALTRA_PALETTE_BY_KEY.blood_crimson
      : VALTRA_PALETTE_BY_KEY.blood_scarlet;
  return {
    grade,
    label: spec.label,
    textColor,
    subColor,
    pillBgColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    strokeColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    hasBountyMark: Boolean(spec.hasBountyMark),
    bountyOuterColor,
    bountyCoreColor
  };
}

export function drawChaosBountyPixelEmblem(ctx, leftX, topY, style) {
  if (!ctx || typeof ctx.fillRect !== 'function' || !style?.hasBountyMark) return;
  const x = Math.round(leftX);
  const y = Math.round(topY);
  // 8x8 픽셀 현상금 인장 (오직 VALTRA_PALETTE_32 내 색상만 사용)
  ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
  ctx.fillRect(x, y, 8, 8);
  ctx.fillStyle = style.bountyOuterColor;
  ctx.fillRect(x + 1, y + 1, 6, 6);
  ctx.fillStyle = style.bountyCoreColor;
  ctx.fillRect(x + 3, y + 1, 2, 6);
  ctx.fillRect(x + 1, y + 3, 6, 2);
  ctx.fillStyle = VALTRA_PALETTE_BY_KEY.blood_scarlet;
  ctx.fillRect(x + 3, y + 3, 2, 2);
}

export function drawSanctuaryHolderPixelEmblem(ctx, leftX, topY) {
  if (!ctx || typeof ctx.fillRect !== 'function') return;
  const x = Math.round(leftX);
  const y = Math.round(topY);
  // 9x9 황금빛 성소 수호 결의단 픽셀 휘장 (오직 VALTRA_PALETTE_32 내 색상만 사용)
  ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
  ctx.fillRect(x, y, 9, 9);
  ctx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_antique;
  ctx.fillRect(x + 1, y + 2, 7, 6);
  ctx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
  ctx.fillRect(x + 1, y + 1, 1, 3);
  ctx.fillRect(x + 4, y + 1, 1, 3);
  ctx.fillRect(x + 7, y + 1, 1, 3);
  ctx.fillRect(x + 2, y + 3, 5, 4);
  ctx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
  ctx.fillRect(x + 4, y + 2, 1, 4);
  ctx.fillRect(x + 3, y + 4, 3, 1);
  ctx.fillStyle = VALTRA_PALETTE_BY_KEY.arcane_azure;
  ctx.fillRect(x + 4, y + 4, 1, 1);
}

function normalizeMapId(mapId) {
  if (mapId === 'village') return 'whisper_isle';
  if (mapId === 'forest') return 'ash_forest';
  return String(mapId || 'whisper_isle');
}

export function createRemotePlayersTracker(interpOptions = {}) {
  const atlasMotionTracker = createAtlasMotionTracker();
  const interp = createInterpBuffer(interpOptions);
  const peers = new Map();
  let activeMapId = '';
  let aoiOrigin = null;
  let aoiRadiusTiles = Number.isFinite(Number(interpOptions.aoiRadiusTiles))
    ? Number(interpOptions.aoiRadiusTiles)
    : AOI_RADIUS_TILES;
  let remoteActionFxHandler =
    typeof interpOptions.onRemoteActionFx === 'function' ? interpOptions.onRemoteActionFx : null;

  function setRemoteActionFxHandler(handlerFn) {
    remoteActionFxHandler = typeof handlerFn === 'function' ? handlerFn : null;
    return remoteActionFxHandler;
  }

  function normalizeOrigin(rawOrigin) {
    if (!rawOrigin || typeof rawOrigin !== 'object') return null;
    const x = Number(rawOrigin.x ?? rawOrigin.wx);
    const y = Number(rawOrigin.y ?? rawOrigin.wy);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y };
  }

  function buildPeerSnapshot(peer) {
    const snap = {
      x: peer.x,
      y: peer.y,
      map: peer.map,
      dir: peer.dir,
      anim: peer.anim,
      name: peer.name,
      classId: peer.classId,
      polyId: peer.polyId,
      level: peer.level,
      align: peer.align || 'NE',
      companionId: peer.companionId ?? null,
      isSanctuaryHolder: Boolean(peer.isSanctuaryHolder),
      formId: isValidTacticalFormId(peer.formId) ? peer.formId : null,
      hasteTier: normalizeHasteTier(peer.hasteTier),
      weaponEnchant: Math.max(0, Math.min(30, Math.floor(Number(peer.weaponEnchant) || 0)))
    };
    if (peer.hp !== undefined) snap.hp = peer.hp;
    if (peer.maxHp !== undefined) snap.maxHp = peer.maxHp;
    return snap;
  }

  function evictPeerRenderState(peer) {
    peer.inAoi = false;
    peer.lastRenderX = undefined;
    peer.lastRenderY = undefined;
    interp.remove(peer.id);
  }

  function syncPeerAoiState(peer, origin, radius, nowMs, { pushIfAlreadyIn = false, packetSnap = null } = {}) {
    if (!peer) return false;
    const hasCoords = Number.isFinite(peer.x) && Number.isFinite(peer.y);
    if (!hasCoords) {
      evictPeerRenderState(peer);
      return false;
    }

    const activeOrigin = origin || aoiOrigin;
    const effectiveRadius = Number.isFinite(Number(radius)) ? Number(radius) : aoiRadiusTiles;

    if (!activeOrigin) {
      const wasIn = peer.inAoi === true;
      peer.inAoi = true;
      if (packetSnap) {
        interp.pushSnapshot(peer.id, packetSnap, nowMs, { forceSnap: !wasIn });
      } else if (pushIfAlreadyIn || !wasIn || !interp.sample(peer.id, nowMs)) {
        interp.pushSnapshot(peer.id, buildPeerSnapshot(peer), nowMs, { forceSnap: !wasIn });
      }
      return true;
    }

    const inside = isWithinAoiRadius(activeOrigin, peer, effectiveRadius);
    const wasIn = peer.inAoi === true;

    if (!inside) {
      if (wasIn || interp.sample(peer.id, nowMs)) {
        evictPeerRenderState(peer);
      } else {
        peer.inAoi = false;
      }
      return false;
    }

    peer.inAoi = true;
    if (!wasIn) {
      // 12타일 밖에서 안으로 진입하는 순간 보간 잔상 없이 최신 타일 좌표로 즉시 스냅 노출
      peer.lastRenderX = undefined;
      peer.lastRenderY = undefined;
      peer.snappedOnAoiEntryAt = nowMs;
      interp.pushSnapshot(peer.id, packetSnap || buildPeerSnapshot(peer), nowMs, { forceSnap: true });
    } else if (packetSnap) {
      const snapPacket = Boolean(packetSnap.snap === true || packetSnap.reason === 'leap');
      if (snapPacket) {
        peer.lastRenderX = undefined;
        peer.lastRenderY = undefined;
      }
      interp.pushSnapshot(peer.id, packetSnap, nowMs, { forceSnap: snapPacket });
    } else if (pushIfAlreadyIn || !interp.sample(peer.id, nowMs)) {
      interp.pushSnapshot(peer.id, buildPeerSnapshot(peer), nowMs, { forceSnap: false });
    }
    return true;
  }

  function setAoiOrigin(origin, radiusTiles = aoiRadiusTiles, nowMs = Date.now()) {
    aoiOrigin = normalizeOrigin(origin);
    if (Number.isFinite(Number(radiusTiles)) && Number(radiusTiles) >= 0) {
      aoiRadiusTiles = Number(radiusTiles);
    }
    if (aoiOrigin) {
      for (const peer of peers.values()) {
        syncPeerAoiState(peer, aoiOrigin, aoiRadiusTiles, nowMs);
      }
    }
    return aoiOrigin ? { ...aoiOrigin, radius: aoiRadiusTiles } : null;
  }

  function getAoiOrigin() {
    return aoiOrigin ? { ...aoiOrigin, radius: aoiRadiusTiles } : null;
  }

  function syncAoi(origin, nowMs = Date.now(), radiusTiles = aoiRadiusTiles) {
    const normOrigin = normalizeOrigin(origin) || aoiOrigin;
    if (!normOrigin) return { active: peers.size, culled: 0, total: peers.size };
    aoiOrigin = normOrigin;
    const radius = Number.isFinite(Number(radiusTiles)) && Number(radiusTiles) >= 0
      ? Number(radiusTiles)
      : aoiRadiusTiles;
    aoiRadiusTiles = radius;

    let active = 0;
    let culled = 0;
    for (const peer of peers.values()) {
      const inAoi = syncPeerAoiState(peer, normOrigin, radius, nowMs);
      if (inAoi) active += 1;
      else culled += 1;
    }
    return { active, culled, total: peers.size };
  }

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

  function syncFromPresence(onlineList = [], selfId = '', nowMs = Date.now()) {
    const selfKey = String(selfId || '').trim();
    const activeIds = new Set();
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();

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
          align: entry.align || 'NE',
          companionId: entry.companionId ?? null,
          isSanctuaryHolder: Boolean(entry.isSanctuaryHolder ?? entry.sanctuaryHolder),
          formId: isValidTacticalFormId(entry.formId) ? entry.formId : null,
          hasteTier: normalizeHasteTier(entry.hasteTier),
          weaponEnchant: Math.max(0, Math.min(30, Math.floor(Number(entry.weaponEnchant) || 0))),
          map: entryMap,
          x: hasCoords ? Number(entry.x) : NaN,
          y: hasCoords ? Number(entry.y) : NaN,
          dir: entry.dir ?? 1,
          anim: String(entry.anim || 'idle'),
          actionKey: toActionRenderKey(entry.anim || 'idle'),
          actionElapsedSec: 0,
          motionUpdatesApplied: 0,
          motionUpdatesSkipped: 0,
          hp: entry.hp !== undefined ? Number(entry.hp) : undefined,
          maxHp: entry.maxHp !== undefined ? Number(entry.maxHp) : undefined,
          animTimer: 0,
          inAoi: false,
          lastPacketTs: now
        };
        peers.set(id, peer);
        if (hasCoords) {
          syncPeerAoiState(peer, aoiOrigin, aoiRadiusTiles, now, { pushIfAlreadyIn: true });
        }
      } else {
        const prevMap = peer.map;
        const prevCompanionId = peer.companionId ?? null;
        const prevHolder = Boolean(peer.isSanctuaryHolder);
        const prevFormId = peer.formId ?? null;
        const prevHasteTier = normalizeHasteTier(peer.hasteTier);
        const prevWeaponEnchant = Math.max(0, Math.min(30, Math.floor(Number(peer.weaponEnchant) || 0)));
        peer.name = String(entry.name || peer.name || '영웅');
        peer.classId = String(entry.classId || entry.class_id || peer.classId || 'knight');
        peer.polyId = entry.polyId !== undefined ? entry.polyId : peer.polyId;
        peer.level = Number(entry.level || peer.level || 1);
        if (entry.align) peer.align = String(entry.align);
        if (entry.companionId !== undefined) {
          peer.companionId = entry.companionId || null;
        }
        if (entry.isSanctuaryHolder !== undefined || entry.sanctuaryHolder !== undefined) {
          peer.isSanctuaryHolder = Boolean(entry.isSanctuaryHolder ?? entry.sanctuaryHolder);
        }
        if (entry.formId !== undefined) {
          peer.formId = isValidTacticalFormId(entry.formId) ? entry.formId : null;
        }
        if (entry.hasteTier !== undefined) {
          peer.hasteTier = normalizeHasteTier(entry.hasteTier);
        }
        if (entry.weaponEnchant !== undefined) {
          peer.weaponEnchant = Math.max(0, Math.min(30, Math.floor(Number(entry.weaponEnchant) || 0)));
        }
        peer.map = entryMap || peer.map;
        if (entry.dir !== undefined) peer.dir = entry.dir;
        if (entry.anim) {
          const nextKey = toActionRenderKey(entry.anim);
          if (nextKey !== peer.actionKey) {
            peer.actionKey = nextKey;
            peer.actionElapsedSec = 0;
            if (nextKey === 'attack' || nextKey === 'cast') {
              peer.pendingCombatFxKey = nextKey;
            }
          }
          peer.anim = String(entry.anim);
        }
        if (entry.hp !== undefined) peer.hp = Number(entry.hp);
        if (entry.maxHp !== undefined) peer.maxHp = Number(entry.maxHp);
        if (hasCoords) {
          peer.x = Number(entry.x);
          peer.y = Number(entry.y);
        }
        peer.lastPacketTs = now;

        if (hasCoords) {
          const mapSwitched = peer.map !== prevMap;
          const companionChanged = (peer.companionId ?? null) !== prevCompanionId;
          const holderChanged = Boolean(peer.isSanctuaryHolder) !== prevHolder;
          const formChanged = (peer.formId ?? null) !== prevFormId;
          const hasteChanged = normalizeHasteTier(peer.hasteTier) !== prevHasteTier;
          const enchantChanged =
            Math.max(0, Math.min(30, Math.floor(Number(peer.weaponEnchant) || 0))) !== prevWeaponEnchant;
          syncPeerAoiState(peer, aoiOrigin, aoiRadiusTiles, now, {
            pushIfAlreadyIn:
              mapSwitched ||
              companionChanged ||
              holderChanged ||
              formChanged ||
              hasteChanged ||
              enchantChanged ||
              !interp.sample(id, now)
          });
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

  function onMovePacket(pkt, selfId = '', nowMs = Date.now()) {
    if (!pkt || !(pkt.id || pkt.character_id)) return false;
    const id = String(pkt.id ?? pkt.character_id).trim();
    if (!id || id === String(selfId || '').trim()) return false;

    const mapId = normalizeMapId(pkt.map ?? pkt.mapId);
    if (activeMapId && mapId !== activeMapId) {
      return false;
    }

    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const hasCoords = Number.isFinite(Number(pkt.x)) && Number.isFinite(Number(pkt.y));

    let peer = peers.get(id);
    if (!peer) {
      peer = {
        id,
        name: String(pkt.name || '영웅'),
        classId: String(pkt.classId || pkt.class_id || 'knight'),
        polyId: pkt.polyId ?? null,
        level: Number(pkt.level || 1),
        align: pkt.align || 'NE',
        companionId: pkt.companionId ?? null,
        isSanctuaryHolder: Boolean(pkt.isSanctuaryHolder ?? pkt.sanctuaryHolder),
        formId: isValidTacticalFormId(pkt.formId) ? pkt.formId : null,
        hasteTier: normalizeHasteTier(pkt.hasteTier),
        weaponEnchant: Math.max(0, Math.min(30, Math.floor(Number(pkt.weaponEnchant) || 0))),
        map: mapId,
        x: hasCoords ? Number(pkt.x) : NaN,
        y: hasCoords ? Number(pkt.y) : NaN,
        dir: pkt.dir ?? 1,
        anim: String(pkt.anim || 'idle'),
        actionKey: toActionRenderKey(pkt.anim || 'idle'),
        actionElapsedSec: 0,
        motionUpdatesApplied: 0,
        motionUpdatesSkipped: 0,
        hp: pkt.hp !== undefined ? Number(pkt.hp) : undefined,
        maxHp: pkt.maxHp !== undefined ? Number(pkt.maxHp) : undefined,
        animTimer: 0,
        inAoi: false,
        lastPacketTs: now
      };
      peers.set(id, peer);
    } else {
      if (pkt.name) peer.name = String(pkt.name);
      if (pkt.classId || pkt.class_id) peer.classId = String(pkt.classId || pkt.class_id);
      if (pkt.polyId !== undefined) peer.polyId = pkt.polyId;
      if (pkt.level) peer.level = Number(pkt.level);
      if (pkt.align) peer.align = String(pkt.align);
      if (pkt.companionId !== undefined) peer.companionId = pkt.companionId || null;
      if (pkt.isSanctuaryHolder !== undefined || pkt.sanctuaryHolder !== undefined) {
        peer.isSanctuaryHolder = Boolean(pkt.isSanctuaryHolder ?? pkt.sanctuaryHolder);
      }
      if (pkt.formId !== undefined) {
        peer.formId = isValidTacticalFormId(pkt.formId) ? pkt.formId : null;
      }
      if (pkt.hasteTier !== undefined) {
        peer.hasteTier = normalizeHasteTier(pkt.hasteTier);
      }
      if (pkt.weaponEnchant !== undefined) {
        peer.weaponEnchant = Math.max(0, Math.min(30, Math.floor(Number(pkt.weaponEnchant) || 0)));
      }
      if (pkt.hp !== undefined) peer.hp = Number(pkt.hp);
      if (pkt.maxHp !== undefined) peer.maxHp = Number(pkt.maxHp);
      peer.map = mapId;
      peer.dir = pkt.dir ?? peer.dir;
      const incomingAnim = String(pkt.anim || 'idle');
      const incomingActionKey = toActionRenderKey(incomingAnim);
      if (incomingActionKey !== peer.actionKey) {
        peer.actionKey = incomingActionKey;
        peer.actionElapsedSec = 0;
        if (incomingActionKey === 'attack' || incomingActionKey === 'cast') {
          peer.pendingCombatFxKey = incomingActionKey;
        }
      }
      peer.anim = incomingAnim;
      if (hasCoords) {
        peer.x = Number(pkt.x);
        peer.y = Number(pkt.y);
      }
      peer.lastPacketTs = now;
    }

    if (hasCoords) {
      const packetSnap = {
        ...pkt,
        x: Number(pkt.x),
        y: Number(pkt.y),
        map: mapId,
        name: peer.name,
        classId: peer.classId,
        polyId: peer.polyId,
        level: peer.level,
        align: peer.align || 'NE',
        companionId: peer.companionId ?? null,
        isSanctuaryHolder: Boolean(peer.isSanctuaryHolder),
        formId: isValidTacticalFormId(peer.formId) ? peer.formId : null,
        hasteTier: normalizeHasteTier(peer.hasteTier),
        weaponEnchant: Math.max(0, Math.min(30, Math.floor(Number(peer.weaponEnchant) || 0)))
      };
      if (peer.hp !== undefined) packetSnap.hp = peer.hp;
      if (peer.maxHp !== undefined) packetSnap.maxHp = peer.maxHp;
      syncPeerAoiState(peer, aoiOrigin, aoiRadiusTiles, now, { packetSnap });
    }
    return true;
  }

  function removePeer(characterId) {
    const id = String(characterId || '').trim();
    if (!id) return false;
    const existed = peers.delete(id);
    atlasMotionTracker.forget(id);
    interp.remove(id);
    return existed;
  }

  function update(dt, nowMs = Date.now(), aoiOpts = null) {
    const nextOrigin = normalizeOrigin(aoiOpts?.origin ?? aoiOpts);
    const radius = Number.isFinite(Number(aoiOpts?.radius))
      ? Number(aoiOpts.radius)
      : aoiRadiusTiles;
    const isPowerSave = Boolean(aoiOpts?.powerSave);

    if (nextOrigin) {
      aoiOrigin = nextOrigin;
      aoiRadiusTiles = radius;
    }

    for (const peer of peers.values()) {
      if (aoiOrigin) {
        syncPeerAoiState(peer, aoiOrigin, aoiRadiusTiles, nowMs);
        if (!peer.inAoi) {
          peer.motionUpdatesSkipped = (peer.motionUpdatesSkipped || 0) + 1;
          continue;
        }
      }
      if (isPowerSave) {
        peer.motionUpdatesSkipped = (peer.motionUpdatesSkipped || 0) + 1;
        continue;
      }
      peer.animTimer += dt;
      peer.motionUpdatesApplied = (peer.motionUpdatesApplied || 0) + 1;

      const sample = interp.sample(peer.id, nowMs);
      const effectiveAnim = sample?.anim || peer.anim || 'idle';
      const nextActionKey = toActionRenderKey(effectiveAnim);
      if (nextActionKey !== peer.actionKey) {
        peer.actionKey = nextActionKey;
        peer.anim = effectiveAnim;
        peer.actionElapsedSec = 0;
        if (nextActionKey === 'attack' || nextActionKey === 'cast') {
          peer.pendingCombatFxKey = nextActionKey;
        }
      } else {
        peer.actionElapsedSec = (peer.actionElapsedSec || 0) + dt;
        if (peer.actionKey === 'attack' && peer.actionElapsedSec >= 0.85) {
          peer.actionElapsedSec = 0;
          peer.pendingCombatFxKey = 'attack';
        }
      }

      // Phase C8: 무패킷 12타일 AOI 내 원격 캐릭터 공격·시전 모션 감지 시 로컬 시그니처 이펙트 경량 합성
      const fxCallback =
        typeof aoiOpts?.onRemoteActionFx === 'function'
          ? aoiOpts.onRemoteActionFx
          : remoteActionFxHandler;
      if (peer.pendingCombatFxKey && fxCallback && peer.inAoi) {
        const lastFxAt = Number(peer.lastLocalFxAtMs || 0);
        if (nowMs - lastFxAt >= 320) {
          const px = Number(sample?.x ?? peer.x);
          const py = Number(sample?.y ?? peer.y);
          if (Number.isFinite(px) && Number.isFinite(py)) {
            peer.lastLocalFxAtMs = nowMs;
            const emittedKey = peer.pendingCombatFxKey;
            peer.pendingCombatFxKey = null;
            fxCallback({
              peerId: peer.id,
              classId: sample?.classId || peer.classId || 'knight',
              actionKey: emittedKey,
              x: px,
              y: py,
              dir: sample?.dir ?? peer.dir ?? 1
            });
          }
        } else {
          peer.pendingCombatFxKey = null;
        }
      } else if (isPowerSave || !peer.inAoi) {
        peer.pendingCombatFxKey = null;
      }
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

  function drawRemoteActor(ctx, peer, sample, sx, sy, zoom = 1, hudQueue = null) {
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
    const motionDesc = resolveMotionRenderDescriptor({
      pose: sample.anim || peer.anim || 'idle',
      animTimer: peer.animTimer || 0,
      actionElapsedSec: peer.actionElapsedSec || 0,
      facing: visual.facing,
      classId: visual.classId,
      isPolymorphed: visual.isPolymorphed
    });
    const drawX = snapX + motionDesc.offsetX;
    const drawY = snapY + motionDesc.offsetY;

    // 발밑 오프스크린 접지 그림자 + 타원 그림자 및 은은한 청록 동맹 발판 링
    if (canUseDomOffscreenCanvas() && typeof SpriteBank.getContactShadowSprite === 'function') {
      const stamp = SpriteBank.getContactShadowSprite(meta.shadowRx);
      if (stamp && stamp.width > 0 && stamp.height > 0) {
        const dw = Math.round(meta.shadowRx * 2.2);
        const dh = Math.round(meta.shadowRy * 2.2);
        ctx.save();
        ctx.globalAlpha = 0.44;
        ctx.drawImage(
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
        ctx.restore();
      }
    }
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

    if (motionDesc.actionKey === 'cast' || motionDesc.actionKey === 'move') {
      drawMotionCueOverlay(ctx, motionDesc, snapX, snapY, meta);
    }

    const remoteFormId = isValidTacticalFormId(sample.formId ?? peer.formId)
      ? (sample.formId ?? peer.formId)
      : null;
    const remoteVisualFormId = resolveVisualTacticalFormId(remoteFormId);
    const remoteHasteTier = normalizeHasteTier(sample.hasteTier ?? peer.hasteTier);

    if (motionDesc.actionKey === 'move') {
      const prevScreen = peer.lastScreenSample;
      if (!prevScreen || Math.hypot(snapX - prevScreen.sx, snapY - prevScreen.sy) >= 5) {
        peer.trailScreenPoints = prevScreen
          ? [prevScreen, ...(Array.isArray(peer.trailScreenPoints) ? peer.trailScreenPoints.slice(0, 1) : [])]
          : [];
        peer.lastScreenSample = { sx: snapX, sy: snapY };
      }
    } else {
      peer.trailScreenPoints = [];
      peer.lastScreenSample = { sx: snapX, sy: snapY };
    }

    if (remoteHasteTier > 0 && typeof SpriteBank.drawHasteVisualEffects === 'function') {
      SpriteBank.drawHasteVisualEffects(ctx, {
        drawX,
        drawY,
        snapX,
        snapY,
        facing: visual.facing,
        classId,
        hasteTier: remoteHasteTier,
        isMoving: motionDesc.actionKey === 'move',
        trailScreenPoints: peer.trailScreenPoints || [],
        worldTime: peer.animTimer || 0,
        powerSave: false,
        formId: remoteFormId
      });
    }

    const peerSyncedFrameIdx =
      motionDesc.actionKey === 'attack' || motionDesc.actionKey === 'cast'
        ? Math.min(3, Math.max(0, Math.floor(motionDesc.progress * 4)))
        : visual.frameIndex;

    const peerFrameReq = buildFrameRequest({
      motionDesc,
      tracker: atlasMotionTracker,
      entityId: peer.id,
      nowSec: Date.now() / 1000
    });

    let drawnByExternalTacticalForm = false;
    if (remoteVisualFormId && peer.inAoi !== false) {
      AtlasLoader.ensureLoaded?.(remoteVisualFormId);
      const remoteTfDy = motionDesc.actionKey === 'move' ? snapY + 10 : drawY + 10;
      drawnByExternalTacticalForm = drawActorAtlasFrame(
        ctx,
        AtlasLoader,
        remoteVisualFormId,
        peerFrameReq,
        { direction: visual.direction, dx: drawX, dy: remoteTfDy },
        { culled: peer.inAoi === false }
      ).drawn;
    }

    const drawnByTacticalForm =
      drawnByExternalTacticalForm ||
      (remoteVisualFormId && typeof SpriteBank.drawTacticalFormActor === 'function'
        ? SpriteBank.drawTacticalFormActor(
            ctx,
            remoteVisualFormId,
            motionDesc.spriteState || visual.state,
            peerSyncedFrameIdx,
            drawX,
            drawY,
            {
              direction: visual.direction,
              facing: visual.facing,
              worldTime: peer.animTimer || 0,
              powerSave: false
            }
          )
        : false);

    // Stage 11 외부 PNG 아틀라스(12조합·변신) 우선 → 미존재 시 16비트 절차적 아틀라스 즉시 폴백
    const peerAtlasKey = resolveActorAtlasKey({
      classId,
      polyId,
      visualTier: sample.visualTier ?? peer.visualTier ?? null,
      weaponGrade: sample.weaponGrade ?? peer.weaponGrade ?? null,
      weaponEnchant: sample.weaponEnchant ?? peer.weaponEnchant ?? 0
    });
    if (!drawnByTacticalForm && peer.inAoi !== false) {
      AtlasLoader.ensureLoaded?.(peerAtlasKey);
    }
    const drawnByExternal = !drawnByTacticalForm
      ? drawActorAtlasFrame(
          ctx,
          AtlasLoader,
          peerAtlasKey,
          peerFrameReq,
          { direction: visual.direction, dx: drawX, dy: drawY + 6 },
          { culled: peer.inAoi === false }
        ).drawn
      : false;
    const drawnByAtlas =
      drawnByTacticalForm ||
      drawnByExternal ||
      (visual.sheetId
        ? SpriteAtlas.drawSpriteFrame(
            ctx,
            visual.sheetId,
            motionDesc.spriteState || visual.state,
            peerSyncedFrameIdx,
            drawX,
            drawY,
            { direction: visual.direction }
          )
        : false);

    if (!drawnByAtlas) {
      if (canUseDomOffscreenCanvas()) {
        const spriteKey = polyId ? `poly_${polyId}` : visual.classId;
        const spr = SpriteBank.getActorSprite(spriteKey);
        const frames = spr.frames[motionDesc.spriteState || visual.state] || spr.frames.idle;
        const img = frames[visual.frameIndex % frames.length];
        const w = Math.round(spr.w * spr.scale);
        const h = Math.round(spr.h * spr.scale);
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.translate(drawX, drawY + 10);
        if (visual.facing < 0) ctx.scale(-1, 1);
        ctx.drawImage(img, Math.round(-w * 0.5), -h, w, h);
        ctx.restore();
      } else if (typeof ctx.fillRect === 'function') {
        const boxW = visual.isPolymorphed ? 26 : 20;
        const boxH = visual.isPolymorphed ? 60 : 50;
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
        ctx.fillRect(drawX - Math.floor(boxW * 0.5) - 1, drawY - boxH - 1, boxW + 2, boxH + 1);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.cloth_indigo;
        ctx.fillRect(drawX - Math.floor(boxW * 0.5), drawY - boxH, boxW, boxH - 1);
      }
    }

    if (motionDesc.actionKey === 'attack') {
      drawMotionCueOverlay(ctx, motionDesc, drawX, drawY, meta);
    }

    const remoteWeaponEnchant = Math.max(
      0,
      Math.min(30, Math.floor(Number(sample.weaponEnchant ?? peer.weaponEnchant) || 0))
    );
    if (remoteWeaponEnchant >= 7 && peer.inAoi !== false) {
      drawWeaponBladeAura(ctx, {
        weaponEnchant: remoteWeaponEnchant,
        classId: visual.classId,
        isPolymorphed: visual.isPolymorphed,
        tacticalFormId: remoteVisualFormId,
        drawX,
        drawY,
        facing: visual.facing,
        worldTime: peer.animTimer || 0,
        actionKey: motionDesc.actionKey,
        attackProgress: motionDesc.progress,
        meta,
        powerSave: false
      });
    }

    const remoteCompanionId =
      sample.companionId !== undefined ? sample.companionId : (peer.companionId ?? null);
    if (remoteCompanionId && peer.inAoi !== false) {
      const compShadow =
        canUseDomOffscreenCanvas() && typeof SpriteBank.getContactShadowSprite === 'function'
          ? SpriteBank.getContactShadowSprite(8)
          : null;
      drawCompanionSmart(ctx, remoteCompanionId, drawX, drawY, {
        atlasLoader: AtlasLoader,
        facing: visual.facing,
        ownerMoving: motionDesc.actionKey === 'move',
        worldTime: peer.animTimer || 0,
        scale: 2,
        contactShadowStamp: compShadow,
        powerSave: false
      });
    }

    // 머리 위 체력바(선택적) 및 직업별 색상 이름표 (화면 기준 최소 가독성 픽셀 하한선 + 필 배경)
    const renderRemoteHud = (stackShiftY = 0) => {
      const readMetrics = computeReadabilityMetrics(zoom);
      const hasRemoteHp =
        Number.isFinite(Number(sample.hp)) &&
        Number.isFinite(Number(sample.maxHp)) &&
        Number(sample.maxHp) > 0;
      let tagY = Math.round(snapY - visual.hudOffsetY + (Number(stackShiftY) || 0));
      if (hasRemoteHp) {
        const ratio = Math.max(0, Math.min(1, Number(sample.hp) / Number(sample.maxHp)));
        const barW = Math.max(visual.hpBarWidth, readMetrics.minHpBarWidthPx);
        const barH = readMetrics.hpBarHeightPx;
        const barX = Math.round(snapX - barW * 0.5);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
        ctx.fillRect(barX - 1, tagY - 1, barW + 2, barH + 2);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.venom_emerald;
        ctx.fillRect(barX, tagY, Math.round(barW * ratio), barH);
        tagY -= Math.max(6, Math.round(readMetrics.nameFontPx * 0.45));
      }

      const levelVal = Number(sample.level || peer.level || 1);
      const enchantBadge = remoteWeaponEnchant >= 7 ? `[+${remoteWeaponEnchant}] ` : '';
      const displayName = `${enchantBadge}Lv.${levelVal} ${sample.name || peer.name || '영웅'}`;
      const alignStyle = resolveAlignmentNameplatePalette(sample.align ?? peer.align ?? 'NE');
      const isHolder = Boolean(sample.isSanctuaryHolder ?? peer.isSanctuaryHolder);
      const nameColor = alignStyle.textColor;
      const fontPx = readMetrics.nameFontPx;

      ctx.save();
      ctx.font = `bold ${fontPx}px "Malgun Gothic", sans-serif`;
      ctx.textAlign = 'center';
      const measuredW =
        typeof ctx.measureText === 'function'
          ? Number(ctx.measureText(displayName)?.width) || displayName.length * fontPx * 0.62
          : displayName.length * fontPx * 0.62;
      const bountySpace = alignStyle.hasBountyMark ? 11 : 0;
      const holderSpace = isHolder ? 12 : 0;
      const emblemSpace = bountySpace + holderSpace;
      const pillW = Math.max(24, Math.round(measuredW + 10 + emblemSpace));
      const pillH = Math.round(fontPx + 5);
      const pillX = Math.round(snapX - pillW * 0.5);
      const pillY = Math.round(tagY - fontPx + 1);
      if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = alignStyle.pillBgColor;
        ctx.fillRect(pillX, pillY, pillW, pillH);
        let curEmblemX = pillX + 3;
        if (isHolder) {
          ctx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
          ctx.fillRect(pillX, pillY, pillW, 1);
          drawSanctuaryHolderPixelEmblem(
            ctx,
            curEmblemX,
            pillY + Math.max(1, Math.floor((pillH - 9) * 0.5))
          );
          curEmblemX += 11;
        }
        if (alignStyle.hasBountyMark) {
          ctx.fillStyle = alignStyle.subColor;
          ctx.fillRect(pillX, pillY + pillH - 1, pillW, 1);
          drawChaosBountyPixelEmblem(
            ctx,
            curEmblemX,
            pillY + Math.max(1, Math.floor((pillH - 8) * 0.5)),
            alignStyle
          );
        }
      }
      const textCenterX = Math.round(snapX + emblemSpace * 0.5);
      ctx.lineWidth = 3;
      ctx.strokeStyle = alignStyle.strokeColor;
      if (typeof ctx.strokeText === 'function') {
        ctx.strokeText(displayName, textCenterX, tagY);
      }
      ctx.fillStyle = nameColor;
      ctx.fillText(displayName, textCenterX, tagY);
      ctx.restore();
    };

    if (Array.isArray(hudQueue)) {
      hudQueue.push({
        sx: snapX,
        sy: snapY - visual.hudOffsetY,
        priority: 75,
        draw: renderRemoteHud
      });
    } else {
      renderRemoteHud(0);
    }
    return drawnByAtlas;
  }

  function collectRenderables(currentMapId, worldToScreenFn, ctx, nowMs = Date.now(), aoiOpts = null) {
    if (aoiOpts?.powerSave) return [];
    const normCurrent = normalizeMapId(currentMapId);
    const renderables = [];
    const W = ctx?.canvas?.width || 1920;
    const H = ctx?.canvas?.height || 1080;
    const origin = normalizeOrigin(aoiOpts?.origin ?? aoiOpts) || aoiOrigin;
    const radius = Number.isFinite(Number(aoiOpts?.radius))
      ? Number(aoiOpts.radius)
      : aoiRadiusTiles;

    if (origin) {
      aoiOrigin = origin;
      aoiRadiusTiles = radius;
    }

    for (const [id, peer] of peers.entries()) {
      const peerMap = normalizeMapId(peer.map);
      if (peerMap !== normCurrent) continue;

      if (origin) {
        const inside = syncPeerAoiState(peer, origin, radius, nowMs);
        if (!inside) continue;
      }

      const sample = interp.sample(id, nowMs);
      if (!sample) continue;
      if (normalizeMapId(sample.map || peer.map) !== normCurrent) continue;
      if (origin && !isWithinAoiRadius(origin, sample, radius)) {
        evictPeerRenderState(peer);
        continue;
      }

      const pos = worldToScreenFn(sample.x, sample.y);
      if (pos.sx < -180 || pos.sx > W + 180 || pos.sy < -180 || pos.sy > H + 180) {
        continue;
      }

      const zoom = Number(aoiOpts?.zoom) || 1;
      const hudQueue = Array.isArray(aoiOpts?.hudQueue) ? aoiOpts.hudQueue : null;
      renderables.push({
        id,
        depthY: pos.iy,
        x: sample.x,
        y: sample.y,
        actionKey: toActionRenderKey(sample.anim),
        snapped: Boolean(sample.snapped),
        draw: () => drawRemoteActor(ctx, peer, sample, pos.sx, pos.sy, zoom, hudQueue)
      });
    }

    return renderables;
  }

  function drawMinimapDots(minimapCtx, currentMapId, scaleX, scaleY, nowMs = Date.now()) {
    if (!minimapCtx) return;
    const normCurrent = normalizeMapId(currentMapId);

    for (const [id, peer] of peers.entries()) {
      const sample = interp.sample(id, nowMs);
      const peerMap = normalizeMapId(sample?.map || peer.map);
      if (peerMap !== normCurrent) continue;

      const dotX = sample ? sample.x : peer.x;
      const dotY = sample ? sample.y : peer.y;
      if (!Number.isFinite(dotX) || !Number.isFinite(dotY)) continue;

      const mx = dotX * scaleX;
      const my = dotY * scaleY;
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
      const hasCoords = Boolean(sample) || (Number.isFinite(peer.x) && Number.isFinite(peer.y));
      if (hasCoords && peerMap === normCurrent) {
        count += 1;
      }
    }
    return count;
  }

  function getAoiVisibleCount(currentMapId, origin = aoiOrigin, radiusTiles = aoiRadiusTiles) {
    if (!currentMapId) return 0;
    const normCurrent = normalizeMapId(currentMapId);
    const refOrigin = normalizeOrigin(origin) || aoiOrigin;
    const radius = Number.isFinite(Number(radiusTiles)) ? Number(radiusTiles) : aoiRadiusTiles;
    let count = 0;
    for (const peer of peers.values()) {
      if (normalizeMapId(peer.map) !== normCurrent) continue;
      if (!Number.isFinite(peer.x) || !Number.isFinite(peer.y)) continue;
      if (!refOrigin || isWithinAoiRadius(refOrigin, peer, radius)) {
        count += 1;
      }
    }
    return count;
  }

  function getAoiStats(currentMapId, origin = aoiOrigin, radiusTiles = aoiRadiusTiles) {
    const normCurrent = currentMapId ? normalizeMapId(currentMapId) : '';
    const refOrigin = normalizeOrigin(origin) || aoiOrigin;
    const radius = Number.isFinite(Number(radiusTiles)) ? Number(radiusTiles) : aoiRadiusTiles;
    let active = 0;
    let culled = 0;
    let total = 0;
    for (const peer of peers.values()) {
      if (normCurrent && normalizeMapId(peer.map) !== normCurrent) continue;
      total += 1;
      if (!refOrigin || (Number.isFinite(peer.x) && Number.isFinite(peer.y) && isWithinAoiRadius(refOrigin, peer, radius))) {
        active += 1;
      } else {
        culled += 1;
      }
    }
    return { active, culled, total, radius };
  }

  function getPeerMetadata(characterId) {
    const id = String(characterId || '').trim();
    const peer = peers.get(id);
    if (!peer) return null;
    const dist = aoiOrigin ? calcTileDistance(aoiOrigin.x, aoiOrigin.y, peer.x, peer.y) : null;
    return {
      id: peer.id,
      name: peer.name,
      classId: peer.classId,
      level: peer.level,
      align: peer.align || 'NE',
      companionId: peer.companionId ?? null,
      isSanctuaryHolder: Boolean(peer.isSanctuaryHolder),
      formId: isValidTacticalFormId(peer.formId) ? peer.formId : null,
      hasteTier: normalizeHasteTier(peer.hasteTier),
      weaponEnchant: Math.max(0, Math.min(30, Math.floor(Number(peer.weaponEnchant) || 0))),
      map: peer.map,
      x: peer.x,
      y: peer.y,
      dir: peer.dir,
      anim: peer.anim,
      actionKey: peer.actionKey || toActionRenderKey(peer.anim),
      actionElapsedSec: Number(peer.actionElapsedSec || 0),
      animTimer: peer.animTimer,
      motionUpdatesApplied: Number(peer.motionUpdatesApplied || 0),
      motionUpdatesSkipped: Number(peer.motionUpdatesSkipped || 0),
      inAoi: Boolean(peer.inAoi),
      distanceTiles: dist
    };
  }

  function setDensity(playerCount = 1) {
    return interp.setDensity(playerCount);
  }

  function getInterpWindow() {
    return interp.getInterpWindow();
  }

  function getInterpSample(characterId, nowMs = Date.now()) {
    return interp.sample(characterId, nowMs);
  }

  function getPeersOnMap(currentMapId) {
    const normCurrent = currentMapId ? normalizeMapId(currentMapId) : '';
    const out = [];
    for (const peer of peers.values()) {
      if (normCurrent && normalizeMapId(peer.map) !== normCurrent) continue;
      if (!Number.isFinite(peer.x) || !Number.isFinite(peer.y)) continue;
      out.push({
        id: peer.id,
        character_id: peer.id,
        name: peer.name,
        classId: peer.classId,
        level: peer.level,
        align: peer.align || 'NE',
        formId: isValidTacticalFormId(peer.formId) ? peer.formId : null,
        hasteTier: normalizeHasteTier(peer.hasteTier),
        map: peer.map,
        x: peer.x,
        y: peer.y,
        hp: peer.hp,
        maxHp: peer.maxHp
      });
    }
    return out;
  }

  function applyHealToPeers(targetIds = [], healAmount = 0) {
    const amt = Math.max(0, Math.round(Number(healAmount) || 0));
    if (amt <= 0 || !Array.isArray(targetIds)) return 0;
    let updated = 0;
    for (const rawId of targetIds) {
      const peer = peers.get(String(rawId || '').trim());
      if (!peer) continue;
      if (
        Number.isFinite(Number(peer.hp)) &&
        Number.isFinite(Number(peer.maxHp)) &&
        Number(peer.hp) > 0
      ) {
        peer.hp = Math.min(Number(peer.maxHp), Number(peer.hp) + amt);
        updated += 1;
      }
    }
    return updated;
  }

  function clear() {
    peers.clear();
    atlasMotionTracker.clear();
    interp.clear();
    interp.setDensity(1);
    activeMapId = '';
    aoiOrigin = null;
  }

  return {
    setActiveMap,
    handoffToMap,
    getActiveMap,
    setAoiOrigin,
    getAoiOrigin,
    syncAoi,
    setDensity,
    getInterpWindow,
    setRemoteActionFxHandler,
    removePeer,
    syncFromPresence,
    onMovePacket,
    update,
    collectRenderables,
    drawMinimapDots,
    getCount,
    getVisibleCount,
    getAoiVisibleCount,
    getAoiStats,
    getPeerMetadata,
    getInterpSample,
    getPeersOnMap,
    applyHealToPeers,
    clear
  };
}

export const RemotePlayers = createRemotePlayersTracker();
