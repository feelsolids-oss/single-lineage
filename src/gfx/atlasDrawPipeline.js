/* ==========================================================================
   atlasDrawPipeline.js - Stage 11 (P11-2) 12조합 아틀라스 드로우 파이프라인
   - 12조합 키 도출(resolveActorAtlasKey) → 액션 전환 추적(프레임 인덱스 리셋)
     → 공속·시전 스케일 프레임 요청 → 컬링/절전 가드 → 아틀라스/폴백 이중 경로 분기
   - DOM/Canvas 의존 0건 (로더는 주입 가능, Node/Vitest 결정론 동작)
   ========================================================================== */

import { normalizeAtlasActionState, resolveEntityAtlasKey } from './atlasManifest.js';

export const ATLAS_DRAW_SKIP = Object.freeze({
  NONE: 'none',
  CULLED: 'culled',
  POWER_SAVE: 'power_save',
  NOT_READY: 'not_ready'
});

/** 로컬/원격 액터 상태 → 매니페스트 키 (전술 형상 > 변신 > 무장 티어 > 직업 base). */
export function resolveActorAtlasKey(actor = {}) {
  return resolveEntityAtlasKey({
    classId: actor.classId,
    tacticalFormId: actor.tacticalFormId ?? actor.formId ?? null,
    polyId: actor.polyId,
    polymorph: actor.polymorph,
    visualTier: actor.visualTier ?? null,
    weaponGrade: actor.weaponGrade ?? null,
    weaponEnchant: actor.weaponEnchant ?? 0,
    equipment: actor.equipment
  });
}

/**
 * 엔티티별 액션 전환 추적기.
 * 액션 키가 바뀌는 순간 시작 시각을 갱신하여 프레임 인덱스를 0부터 재생(이전 프레임 잔상 방지).
 * 방향 전환은 프레임 인덱스를 초기화하지 않는다(좌우 플립만 변경).
 */
export function createAtlasMotionTracker() {
  const entries = new Map();

  function advance(entityId, rawAction, nowSec) {
    const action = normalizeAtlasActionState(rawAction);
    const now = Number(nowSec) || 0;
    const id = String(entityId ?? '');
    const prev = entries.get(id);
    if (!prev || prev.action !== action || now < prev.startSec) {
      entries.set(id, { action, startSec: now });
      return { action, elapsedMs: 0, changed: true };
    }
    return { action, elapsedMs: Math.max(0, (now - prev.startSec) * 1000), changed: false };
  }

  return {
    advance,
    forget: (entityId) => entries.delete(String(entityId ?? '')),
    clear: () => entries.clear(),
    size: () => entries.size
  };
}

/**
 * 프레임 요청 산출.
 * - attack/cast: 10단계 모션 진행도(progress)를 그대로 사용 → 공속/시전 시간에 자동 동기화
 * - move: 이동속도 배율, idle: 1배 속도로 전환 시점부터 재생
 */
export function buildFrameRequest({ motionDesc, tracker, entityId, nowSec, derived = {} }) {
  const track = tracker.advance(entityId, motionDesc.actionKey, nowSec);
  const oneShot = track.action === 'attack' || track.action === 'cast';
  const speedMult =
    track.action === 'move'
      ? Math.max(0.25, Number(derived.moveSpeedMult) || 1)
      : oneShot
        ? Math.max(0.25, Number(derived.atkSpeedMult) || 1)
        : 1;
  return {
    action: track.action,
    changed: track.changed,
    elapsedMs: track.elapsedMs,
    progress: oneShot ? motionDesc.progress : null,
    speedMult
  };
}

/**
 * 이중 경로 드로우. 컬링/절전이면 프레임 연산·드로우 모두 생략.
 * 반환: { drawn, skipped } — drawn=false && skipped=NOT_READY 이면 호출측이 절차적 폴백 수행.
 */
export function drawActorAtlasFrame(ctx, loader, atlasKey, request, placement = {}, guards = {}) {
  if (guards.powerSave) return { drawn: false, skipped: ATLAS_DRAW_SKIP.POWER_SAVE };
  if (guards.culled) return { drawn: false, skipped: ATLAS_DRAW_SKIP.CULLED };
  const drawn = loader.drawReadyEntityFrame(ctx, atlasKey, {
    action: request.action,
    elapsedMs: request.elapsedMs,
    progress: request.progress,
    speedMult: request.speedMult,
    direction: placement.direction,
    dx: placement.dx,
    dy: placement.dy,
    alpha: placement.alpha ?? null,
    flashAlpha: placement.flashAlpha ?? 0,
    tintColor: placement.tintColor ?? '#fff7d6'
  });
  return { drawn, skipped: drawn ? ATLAS_DRAW_SKIP.NONE : ATLAS_DRAW_SKIP.NOT_READY };
}
