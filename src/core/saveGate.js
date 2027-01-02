/* ==========================================================================
   saveGate.js - Stage 12 (P12-3) 진행도 저장 dirty 게이트
   - 서버에 저장되는 값(StorageService.buildProgressPatch 결과)에서 매 프레임 변하는 휘발성 필드
     (좌표·HP/MP·버프 잔여시간 등)를 제외한 서명을 만들어, 변경이 없으면 저장 RPC 를 생략한다.
   - 좌표만 바뀐 경우는 이동 거리·최소 간격 조건을 만족할 때만 저장한다.
   - DOM / 네트워크 의존 0건.
   ========================================================================== */

import { POLL_POLICY } from './pollPolicy.js';

export const SAVE_GATE_REASONS = Object.freeze({
  FORCED: 'FORCED',
  FIRST: 'FIRST',
  CHANGED: 'CHANGED',
  POSITION: 'POSITION',
  UNCHANGED: 'UNCHANGED'
});

/** 서버 저장 패치에서 휘발성 필드를 뺀 안정 서명 문자열 */
export function buildSaveSignature(patch) {
  const p = patch && typeof patch === 'object' ? patch : {};
  const prefs = p.client_prefs && typeof p.client_prefs === 'object' ? p.client_prefs : {};
  const poly = prefs.polymorph && typeof prefs.polymorph === 'object' ? prefs.polymorph : {};
  const tb =
    p.active_tempo_buffs && typeof p.active_tempo_buffs === 'object'
      ? p.active_tempo_buffs
      : null;
  const tempoSig = tb
    ? [
        Number(tb.stage1UntilMs || 0) > 0 ? 1 : 0,
        tb.stage2ItemId ?? null,
        tb.activeFormId ?? null,
        tb.preferredFormId ?? 'auto_highest'
      ]
    : null;
  return JSON.stringify([
    p.level,
    p.exp,
    p.cur,
    p.warehouse_cur,
    p.stat_points,
    p.alignment,
    p.last_map,
    p.items,
    prefs.autoSettings,
    prefs.talents,
    prefs.stats,
    prefs.className,
    poly.activeId ?? null,
    p.active_companion_id ?? null,
    tempoSig,
    Number(p.relic_earned_exp || 0)
  ]);
}

export function createSaveGate({
  positionOnlySec = POLL_POLICY.autosavePositionOnlySec,
  positionMoveTiles = POLL_POLICY.autosavePositionMoveTiles
} = {}) {
  let lastSignature = null;
  let lastSavedAtSec = -Infinity;
  let lastX = 0;
  let lastY = 0;
  let lastMap = '';
  let dirty = false;
  let dirtyReason = null;
  let skipped = 0;
  let sent = 0;

  function markDirty(reason = 'DIRTY') {
    dirty = true;
    dirtyReason = String(reason || 'DIRTY');
    return true;
  }

  function evaluate({ signature, x = 0, y = 0, mapId = '', nowSec = 0, force = false } = {}) {
    if (force) return { shouldSave: true, reason: SAVE_GATE_REASONS.FORCED };
    if (lastSignature === null) return { shouldSave: true, reason: SAVE_GATE_REASONS.FIRST };
    if (dirty || signature !== lastSignature) {
      return { shouldSave: true, reason: SAVE_GATE_REASONS.CHANGED };
    }

    const moved = Math.hypot((Number(x) || 0) - lastX, (Number(y) || 0) - lastY);
    if (
      mapId === lastMap &&
      moved >= positionMoveTiles &&
      nowSec - lastSavedAtSec >= positionOnlySec
    ) {
      return { shouldSave: true, reason: SAVE_GATE_REASONS.POSITION };
    }
    skipped += 1;
    return { shouldSave: false, reason: SAVE_GATE_REASONS.UNCHANGED };
  }

  function markSaved({ signature, x = 0, y = 0, mapId = '', nowSec = 0 } = {}) {
    lastSignature = signature;
    lastSavedAtSec = nowSec;
    lastX = Number(x) || 0;
    lastY = Number(y) || 0;
    lastMap = mapId;
    dirty = false;
    dirtyReason = null;
    sent += 1;
  }

  return {
    evaluate,
    markDirty,
    markSaved,
    isDirty: () => dirty,
    getDirtyReason: () => dirtyReason,
    reset() {
      lastSignature = null;
      lastSavedAtSec = -Infinity;
      dirty = false;
      dirtyReason = null;
    },
    getStats: () => ({ skipped, sent, dirty, dirtyReason })
  };
}
