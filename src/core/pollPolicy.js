/* ==========================================================================
   pollPolicy.js - Stage 12 (P12-3) 클라이언트 DB 폴링 정책 (20인 무료 티어 부하 완화)
   - DOM / 네트워크 의존 0건. 주기·지터·모드 판정만 담당하는 순수 모듈
   - 지터는 Math.random 을 쓰지 않고 캐릭터 식별 문자열 해시로 결정론적으로 분산한다
     (시드 고정 시뮬레이션·테스트의 난수열을 오염시키지 않기 위함)
   ========================================================================== */

export const POLL_POLICY = Object.freeze({
  // 90초 활성 세션 윈도우 유지용 초경량 하트비트 (3회 연속 실패까지 허용: 25s × 3 = 75s < 90s)
  heartbeatSec: 25,
  // 소셜 5종 통합 스냅샷(파티·거래·우편·결의단·성향) 안전망 폴링
  // 실시간 이벤트(social_sync 브로드캐스트)가 즉시 갱신을 담당하므로 폴링은 보조 수단
  socialSec: Object.freeze({ foreground: 45, modalOpen: 6, powerSave: 120, hidden: 120 }),
  // 월드 정원(api_room_summary) 갱신
  capacitySec: Object.freeze({ foreground: 60, modalOpen: 60, powerSave: 180, hidden: 180 }),
  // 전광판 공지 안전망 폴링 (global:notice 실시간 채널이 즉시 전달)
  noticeSec: Object.freeze({ foreground: 60, modalOpen: 60, powerSave: 180, hidden: 180 }),
  // 진행도 자동 저장
  autosaveSec: 30,
  // 좌표만 바뀐 경우의 최소 저장 간격 및 이동 기준(타일)
  autosavePositionOnlySec: 120,
  autosavePositionMoveTiles: 2,
  // ±20% 클라이언트별 분산
  jitterRatio: 0.2,
  // 파티 경험치 배치 합산
  partyExpBatch: Object.freeze({ windowMs: 20000, maxKills: 8, maxBaseExp: 60000 })
});

/** 문자열 → [0, 1) 결정론적 해시 (FNV-1a 32bit) */
export function hashToUnit(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

export function resolvePollMode({ hidden = false, powerSave = false, socialModalOpen = false } = {}) {
  if (powerSave) return 'powerSave';
  if (hidden) return 'hidden';
  if (socialModalOpen) return 'modalOpen';
  return 'foreground';
}

export function baseIntervalSec(kind, mode = 'foreground') {
  if (kind === 'heartbeat') return POLL_POLICY.heartbeatSec; // 모드와 무관하게 항상 유지
  if (kind === 'autosave') return POLL_POLICY.autosaveSec;
  const table =
    kind === 'social'
      ? POLL_POLICY.socialSec
      : kind === 'capacity'
        ? POLL_POLICY.capacitySec
        : kind === 'notice'
          ? POLL_POLICY.noticeSec
          : null;
  if (!table) return 60;
  return table[mode] ?? table.foreground;
}

/** 다음 폴링까지 지연(ms): 기본 주기 ± jitterRatio, 틱마다 달라지는 결정론적 분산 */
export function nextPollDelayMs(kind, mode, seed, tick = 0) {
  const base = baseIntervalSec(kind, mode) * 1000;
  const u = hashToUnit(`${seed}|${kind}|${tick}`);
  return Math.round(base * (1 + POLL_POLICY.jitterRatio * (2 * u - 1)));
}

/** 최초 호출 지연(ms): 전체 주기에 걸쳐 클라이언트별 위상을 분산(20명이 같은 초에 몰리지 않도록) */
export function initialPollDelayMs(kind, mode, seed) {
  const base = baseIntervalSec(kind, mode) * 1000;
  return Math.round(base * (0.25 + 0.75 * hashToUnit(`${seed}|${kind}|initial`)));
}

/** 자동 저장 주기(초): 30초 ± 20%, 캐릭터별 고정 */
export function autosaveIntervalSec(seed) {
  return Number(
    (POLL_POLICY.autosaveSec * (1 + POLL_POLICY.jitterRatio * (2 * hashToUnit(`${seed}|autosave`) - 1))).toFixed(2)
  );
}

/**
 * 자체 재예약(setTimeout) 방식 폴러. 타이머 주입으로 Node/Vitest 에서 결정론 검증 가능.
 * task 는 비동기여도 되며 실패/예외는 삼키고 다음 주기를 계속 예약한다.
 */
export function createJitteredPoller({
  kind,
  seed,
  getMode = () => 'foreground',
  task,
  intervalMultiplier = 1,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  isEnabled = () => true
}) {
  const mult = Math.max(0.25, Number(intervalMultiplier) || 1);
  let timerId = null;
  let stopped = false;
  let tick = 0;
  let runs = 0;
  let skipped = 0;

  const arm = (delayMs) => {
    if (stopped) return;
    timerId = setTimer(run, Math.max(100, Math.round(delayMs * mult)));
    if (timerId && typeof timerId.unref === 'function') timerId.unref();
  };

  async function run() {
    timerId = null;
    if (stopped) return;
    try {
      if (isEnabled()) {
        runs += 1;
        await task();
      } else {
        skipped += 1;
      }
    } catch (_) {
      // 폴링 실패는 다음 주기에서 자연 복구
    }
    tick += 1;
    arm(nextPollDelayMs(kind, getMode(), seed, tick));
  }

  arm(initialPollDelayMs(kind, getMode(), seed));

  return {
    stop() {
      stopped = true;
      if (timerId !== null) clearTimer(timerId);
      timerId = null;
    },
    getStats: () => ({ runs, skipped, ticks: tick, stopped })
  };
}

/** 클라이언트 1명의 분당 RPC 요청 수 추정(문서·회귀 테스트 기준선) */
export function estimateRpcPerMinute({ mode = 'foreground', killsPerMin = 4.6, partyActive = false } = {}) {
  const legacy = {
    save: 60 / 15,
    social: (60 / 10) * 5, // 성향·파티·거래·우편·결의단 5개 RPC
    capacity: 60 / 10,
    notice: 60 / 12,
    heartbeat: 0,
    partyExp: partyActive ? killsPerMin : 0
  };
  const batch = POLL_POLICY.partyExpBatch;
  const killIntervalSec = killsPerMin > 0 ? 60 / killsPerMin : Infinity;
  const killsPerBatch = Math.max(1, Math.min(batch.maxKills, Math.floor(batch.windowMs / 1000 / killIntervalSec) + 1));
  const next = {
    save: 60 / POLL_POLICY.autosaveSec,
    social: 60 / baseIntervalSec('social', mode), // 통합 스냅샷 1회 = 요청 1건
    capacity: 60 / baseIntervalSec('capacity', mode),
    notice: 60 / baseIntervalSec('notice', mode),
    heartbeat: 60 / POLL_POLICY.heartbeatSec,
    partyExp: partyActive ? killsPerMin / killsPerBatch : 0
  };
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  return { legacy, next, legacyTotal: sum(legacy), nextTotal: sum(next), killsPerBatch };
}
