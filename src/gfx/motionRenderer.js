/* ==========================================================================
   motionRenderer.js - Stage 10 (P10-3) 3계열 모션 렌더 분기 뼈대 (에셋 비의존)
   - 액션 상태 키('idle' | 'move' | 'attack' | 'cast') -> 스프라이트 상태 키 1:1 매핑
   - 외부 이미지/신규 에셋 없이 기본 도형·팔레트 기반 플레이스홀더 모션/연출 제공
   - 추후 스프라이트 시트 교체 시 customHandlers / ACTION_TO_SPRITE_STATE만으로 즉시 전환 가능
   - 상호 배타 분기 보장: attack / cast 동시 중첩 렌더 0건
   ========================================================================== */

import { VALTRA_PALETTE_BY_KEY } from '../ui/palette.js';

export const ACTION_RENDER_KEYS = Object.freeze({
  IDLE: 'idle',
  MOVE: 'move',
  ATTACK: 'attack',
  CAST: 'cast'
});

export const ACTION_TO_SPRITE_STATE = Object.freeze({
  idle: 'idle',
  move: 'walk',
  attack: 'attack',
  cast: 'cast'
});

export const DEFAULT_MOTION_DURATIONS = Object.freeze({
  attackSec: 0.36,
  castSec: 0.4
});

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export function toActionRenderKey(rawPose) {
  const norm = String(rawPose || '').trim().toLowerCase();
  if (norm === 'move' || norm === 'walk' || norm === 'run') return ACTION_RENDER_KEYS.MOVE;
  if (norm === 'cast' || norm === 'spell' || norm === 'magic') return ACTION_RENDER_KEYS.CAST;
  if (norm === 'attack' || norm === 'swing' || norm === 'skill') return ACTION_RENDER_KEYS.ATTACK;
  return ACTION_RENDER_KEYS.IDLE;
}

export function resolveMotionRenderDescriptor({
  pose = 'idle',
  animTimer = 0,
  attackAnimTimer = 0,
  castAnimTimer = 0,
  attackDurationSec = DEFAULT_MOTION_DURATIONS.attackSec,
  castDurationSec = DEFAULT_MOTION_DURATIONS.castSec,
  actionElapsedSec = null,
  facing = 1,
  classId = 'knight',
  isPolymorphed = false
} = {}) {
  const dir = Number(facing) < 0 ? -1 : 1;
  const safeAnimTimer = Math.max(0, Number(animTimer) || 0);
  const castRem = Math.max(0, Number(castAnimTimer) || 0);
  const atkRem = Math.max(0, Number(attackAnimTimer) || 0);
  const atkDur = Math.max(0.12, Number(attackDurationSec) || DEFAULT_MOTION_DURATIONS.attackSec);
  const castDur = Math.max(0.16, Number(castDurationSec) || DEFAULT_MOTION_DURATIONS.castSec);

  // 상호 배타적 액션 상태 결정 (cast > attack > pose 기준, 중첩 불가)
  let actionKey = toActionRenderKey(pose);
  if (castRem > 0) {
    actionKey = ACTION_RENDER_KEYS.CAST;
  } else if (atkRem > 0 && actionKey !== ACTION_RENDER_KEYS.CAST) {
    actionKey = ACTION_RENDER_KEYS.ATTACK;
  }

  let progress = 0;
  let offsetX = 0;
  let offsetY = 0;
  let overlayKind = 'none';
  let accentColor = VALTRA_PALETTE_BY_KEY.steel_blade;

  if (actionKey === ACTION_RENDER_KEYS.CAST) {
    if (castRem > 0) {
      progress = clamp01(1 - castRem / castDur);
    } else if (actionElapsedSec !== null && actionElapsedSec !== undefined) {
      progress = clamp01((Number(actionElapsedSec) || 0) / castDur);
    } else {
      progress = (safeAnimTimer * 2.5) % 1;
    }
    offsetX = 0;
    offsetY = -Math.round(Math.sin(progress * Math.PI) * 2);
    overlayKind = 'cast_ring';
    accentColor =
      classId === 'elf'
        ? VALTRA_PALETTE_BY_KEY.venom_emerald
        : VALTRA_PALETTE_BY_KEY.arcane_violet;
  } else if (actionKey === ACTION_RENDER_KEYS.ATTACK) {
    if (atkRem > 0) {
      progress = clamp01(1 - atkRem / atkDur);
    } else if (actionElapsedSec !== null && actionElapsedSec !== undefined) {
      progress = clamp01((Number(actionElapsedSec) || 0) / atkDur);
    } else {
      progress = (safeAnimTimer * 3.0) % 1;
    }
    offsetX = dir * Math.round(Math.sin(progress * Math.PI) * 4);
    offsetY = 0;
    overlayKind = 'attack_arc';
    accentColor = isPolymorphed
      ? VALTRA_PALETTE_BY_KEY.gold_legend
      : classId === 'dark'
        ? VALTRA_PALETTE_BY_KEY.blood_scarlet
        : classId === 'elf'
          ? VALTRA_PALETTE_BY_KEY.venom_emerald
          : classId === 'wizard'
            ? VALTRA_PALETTE_BY_KEY.flame_amber
            : VALTRA_PALETTE_BY_KEY.holy_ivory;
  } else if (actionKey === ACTION_RENDER_KEYS.MOVE) {
    progress = (safeAnimTimer * 2.2) % 1;
    offsetX = 0;
    offsetY = -Math.round(Math.abs(Math.sin(progress * Math.PI * 2)) * 2);
    overlayKind = 'move_dust';
    accentColor = VALTRA_PALETTE_BY_KEY.earth_ochre;
  } else {
    progress = (safeAnimTimer * 0.8) % 1;
    offsetX = 0;
    offsetY = 0;
    overlayKind = 'none';
  }

  return {
    actionKey,
    spriteState: ACTION_TO_SPRITE_STATE[actionKey] || 'idle',
    progress: Number(progress.toFixed(4)),
    facing: dir,
    offsetX,
    offsetY,
    overlayKind,
    accentColor
  };
}

function drawIdlePlaceholder() {
  return 'idle';
}

function drawMovePlaceholder(ctx, desc, snapX, snapY) {
  if (typeof ctx.fillRect !== 'function') return 'move';
  const stepPhase = desc.progress < 0.5 ? 0 : 1;
  const dustX = snapX - desc.facing * (7 + stepPhase * 3);
  const dustY = snapY + 1 - stepPhase;
  ctx.save?.();
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = desc.accentColor;
  ctx.fillRect(Math.round(dustX), Math.round(dustY), 3, 2);
  ctx.fillRect(Math.round(dustX - desc.facing * 4), Math.round(dustY + 1), 2, 2);
  ctx.restore?.();
  return 'move';
}

function drawAttackPlaceholder(ctx, desc, snapX, snapY, meta) {
  if (typeof ctx.beginPath === 'function' && typeof ctx.arc === 'function' && typeof ctx.stroke === 'function') {
    const reachX = snapX + desc.facing * Math.round((meta?.weaponAuraOffsetX || 18) * 0.85);
    const reachY = snapY - Math.round((meta?.hudOffsetY || 80) * 0.42);
    const startAng = desc.facing > 0 ? -Math.PI * 0.45 : Math.PI * 0.55;
    const endAng = desc.facing > 0 ? Math.PI * 0.35 : Math.PI * 1.45;
    ctx.save?.();
    ctx.globalAlpha = Math.max(0.25, 0.85 * Math.sin(desc.progress * Math.PI));
    ctx.strokeStyle = desc.accentColor;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(reachX, reachY, 14, startAng, endAng);
    ctx.stroke();
    ctx.restore?.();
  } else if (typeof ctx.fillRect === 'function') {
    const slashX = snapX + desc.facing * 14;
    ctx.save?.();
    ctx.fillStyle = desc.accentColor;
    ctx.fillRect(Math.round(slashX), Math.round(snapY - 34), 6, 3);
    ctx.restore?.();
  }
  return 'attack';
}

function drawCastPlaceholder(ctx, desc, snapX, snapY, meta) {
  const rx = (meta?.shadowRx || 19) + 4 + Math.round(Math.sin(desc.progress * Math.PI) * 3);
  const ry = (meta?.shadowRy || 9) + 2 + Math.round(Math.sin(desc.progress * Math.PI));
  if (typeof ctx.beginPath === 'function' && typeof ctx.ellipse === 'function' && typeof ctx.stroke === 'function') {
    ctx.save?.();
    ctx.globalAlpha = 0.72;
    ctx.strokeStyle = desc.accentColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(snapX, snapY, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    if (typeof ctx.fillRect === 'function') {
      const liftY = Math.round(snapY - 12 - desc.progress * 26);
      ctx.fillStyle = desc.accentColor;
      ctx.fillRect(snapX - 10, liftY, 2, 4);
      ctx.fillRect(snapX + 8, liftY - 4, 2, 4);
    }
    ctx.restore?.();
  } else if (typeof ctx.fillRect === 'function') {
    ctx.save?.();
    ctx.fillStyle = desc.accentColor;
    ctx.fillRect(snapX - 10, snapY - 4, 20, 3);
    ctx.restore?.();
  }
  return 'cast';
}

const DEFAULT_BRANCH_RENDERERS = Object.freeze({
  idle: drawIdlePlaceholder,
  move: drawMovePlaceholder,
  attack: drawAttackPlaceholder,
  cast: drawCastPlaceholder
});

export function drawMotionCueOverlay(ctx, descriptor, anchorX, anchorY, meta = null, customHandlers = null) {
  if (!ctx || !descriptor) return null;
  const branchKey = toActionRenderKey(descriptor.actionKey);
  const handler =
    (customHandlers && typeof customHandlers[branchKey] === 'function'
      ? customHandlers[branchKey]
      : DEFAULT_BRANCH_RENDERERS[branchKey]) || DEFAULT_BRANCH_RENDERERS.idle;

  return handler(ctx, descriptor, Math.round(Number(anchorX) || 0), Math.round(Number(anchorY) || 0), meta);
}
