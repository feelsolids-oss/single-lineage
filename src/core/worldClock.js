/* ==========================================================================
   worldClock.js - 발트라 연대기 패킷 0건 결정론적 주야간 월드 시계 (Phase C3)
   - DOM / Canvas / 네트워크 의존 0건 (순수 ES Module)
   - UTC 밀리초(nowMs) 모듈러 연산만으로 전 클라이언트가 추가 Realtime 패킷·폴링 0건으로 동일 시간대 산출
   - 1주기 = 24분(1,440,000ms):
     dawn(새벽, 3분) -> day(낮, 9분) -> dusk(황혼, 3분) -> night(밤, 9분)
   - 시간대 인자 생략 시 결정론 테스트 보호를 위해 기본값 'day'(낮)로 동작
   ========================================================================== */

export const WORLD_CLOCK_CYCLE_MS = 1_440_000; // 24분

export const DEFAULT_WORLD_PHASE_ID = 'day';

export const WORLD_PHASE_ORDER = Object.freeze(['dawn', 'day', 'dusk', 'night']);

export const WORLD_PHASES = Object.freeze({
  dawn: Object.freeze({
    id: 'dawn',
    label: '새벽',
    startMs: 0,
    endMs: 180_000,
    durationMs: 180_000
  }),
  day: Object.freeze({
    id: 'day',
    label: '낮',
    startMs: 180_000,
    endMs: 720_000,
    durationMs: 540_000
  }),
  dusk: Object.freeze({
    id: 'dusk',
    label: '황혼',
    startMs: 720_000,
    endMs: 900_000,
    durationMs: 180_000
  }),
  night: Object.freeze({
    id: 'night',
    label: '밤',
    startMs: 900_000,
    endMs: 1_440_000,
    durationMs: 540_000
  })
});

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  if (n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

export function normalizeWorldPhaseId(rawPhase, fallback = DEFAULT_WORLD_PHASE_ID) {
  if (typeof rawPhase === 'string') {
    const clean = rawPhase.trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(WORLD_PHASES, clean)) {
      return clean;
    }
  }
  const fb =
    typeof fallback === 'string' && Object.prototype.hasOwnProperty.call(WORLD_PHASES, fallback)
      ? fallback
      : DEFAULT_WORLD_PHASE_ID;
  return fb;
}

/**
 * 시간대 ID와 진행률(0..1)로부터 조명 강도 계수(ambientDarkness, lanternIntensity)를 순수 산출한다.
 * - day(낮): 암전 0, 등불 0
 * - dusk(황혼): 노을 암전 점진 상승, 등불 점진 점등
 * - night(밤): 심연 남색 암전 유지, 등불 최대 밝기(1.0)
 * - dawn(새벽): 암전·등불 점진 소등 -> 낮으로 자연 연결
 */
export function computeWorldLightingCoefficients(phaseId = DEFAULT_WORLD_PHASE_ID, phaseProgress = 0) {
  const phase = normalizeWorldPhaseId(phaseId, DEFAULT_WORLD_PHASE_ID);
  const p = clamp01(phaseProgress);

  if (phase === 'day') {
    return {
      ambientDarkness: 0,
      lanternIntensity: 0
    };
  }

  if (phase === 'dusk') {
    return {
      ambientDarkness: Number((0.14 + 0.34 * p).toFixed(4)),
      lanternIntensity: Number((0.25 + 0.75 * p).toFixed(4))
    };
  }

  if (phase === 'night') {
    return {
      ambientDarkness: 0.52,
      lanternIntensity: 1
    };
  }

  // dawn (새벽: 밤의 여명에서 낮으로 서서히 밝아짐)
  return {
    ambientDarkness: Number((0.36 * (1 - p)).toFixed(4)),
    lanternIntensity: Number((0.72 * (1 - p)).toFixed(4))
  };
}

function buildClockSnapshot(phaseSpec, phaseElapsedMs, cycleElapsedMs) {
  const safePhaseElapsed = Math.max(0, Math.min(phaseSpec.durationMs, Math.floor(phaseElapsedMs)));
  const safeCycleElapsed = Math.max(0, Math.min(WORLD_CLOCK_CYCLE_MS - 1, Math.floor(cycleElapsedMs)));
  const phaseProgress = Number((safePhaseElapsed / phaseSpec.durationMs).toFixed(6));
  const cycleProgress = Number((safeCycleElapsed / WORLD_CLOCK_CYCLE_MS).toFixed(6));
  const lighting = computeWorldLightingCoefficients(phaseSpec.id, phaseProgress);

  return Object.freeze({
    cycleMs: WORLD_CLOCK_CYCLE_MS,
    cycleElapsedMs: safeCycleElapsed,
    cycleProgress,
    phaseId: phaseSpec.id,
    label: phaseSpec.label,
    phaseElapsedMs: safePhaseElapsed,
    phaseDurationMs: phaseSpec.durationMs,
    phaseProgress,
    isDawn: phaseSpec.id === 'dawn',
    isDay: phaseSpec.id === 'day',
    isDusk: phaseSpec.id === 'dusk',
    isNight: phaseSpec.id === 'night',
    ambientDarkness: lighting.ambientDarkness,
    lanternIntensity: lighting.lanternIntensity
  });
}

/**
 * 단위 테스트·시뮬레이터 보호용 고정 시간대 시계 스냅샷 생성기
 */
export function createFixedWorldClock(phaseId = DEFAULT_WORLD_PHASE_ID, phaseProgress = 0.5) {
  const normPhase = normalizeWorldPhaseId(phaseId, DEFAULT_WORLD_PHASE_ID);
  const spec = WORLD_PHASES[normPhase];
  const p = clamp01(phaseProgress);
  const phaseElapsedMs = Math.min(spec.durationMs - 1, Math.floor(spec.durationMs * p));
  const cycleElapsedMs = spec.startMs + phaseElapsedMs;
  return buildClockSnapshot(spec, phaseElapsedMs, cycleElapsedMs);
}

export const DEFAULT_DAY_WORLD_CLOCK = createFixedWorldClock(DEFAULT_WORLD_PHASE_ID, 0.5);

/**
 * 실시간 UTC 타임스탬프(nowMs) 모듈러 연산 기반 결정론적 월드 시계 산출.
 * - nowMs 생략 또는 비정상 값 입력 시 기본값 'day' 스냅샷 반환 (테스트 결정론 보장)
 */
export function resolveWorldClock(nowMs) {
  if (
    nowMs === undefined ||
    nowMs === null ||
    typeof nowMs === 'boolean' ||
    !Number.isFinite(Number(nowMs))
  ) {
    return DEFAULT_DAY_WORLD_CLOCK;
  }

  const intMs = Math.floor(Number(nowMs));
  const cycleElapsedMs =
    ((intMs % WORLD_CLOCK_CYCLE_MS) + WORLD_CLOCK_CYCLE_MS) % WORLD_CLOCK_CYCLE_MS;

  let matchedSpec = WORLD_PHASES.night;
  for (const phaseKey of WORLD_PHASE_ORDER) {
    const spec = WORLD_PHASES[phaseKey];
    if (cycleElapsedMs >= spec.startMs && cycleElapsedMs < spec.endMs) {
      matchedSpec = spec;
      break;
    }
  }

  const phaseElapsedMs = cycleElapsedMs - matchedSpec.startMs;
  return buildClockSnapshot(matchedSpec, phaseElapsedMs, cycleElapsedMs);
}

/* ==========================================================================
   Phase C11 — 패킷 0건 야간 언데드 폭주 순수 규칙 & HUD 배지 헬퍼
   ========================================================================== */

export const NIGHT_UNDEAD_FRENZY_ANNOUNCEMENT =
  '[월드] 밤의 장막이 내려 언데드 몬스터가 붉은 안광을 띠며 폭주합니다! (처치 보상 +15% · 정화의 장비 언데드 피해 유효)';

export const NIGHT_UNDEAD_FRENZY_SPECS = Object.freeze({
  inactive: Object.freeze({
    isFrenzied: false,
    aggroRangeBonusTiles: 0,
    speedMult: 1.0,
    attackSpeedMult: 1.0,
    atkMult: 1.0,
    expMult: 1.0,
    curMult: 1.0,
    dropWeightMult: 1.0
  }),
  regular: Object.freeze({
    isFrenzied: true,
    aggroRangeBonusTiles: 1.8,
    speedMult: 1.12,
    attackSpeedMult: 1.10,
    atkMult: 1.08,
    expMult: 1.15,
    curMult: 1.15,
    dropWeightMult: 1.20
  }),
  boss: Object.freeze({
    isFrenzied: true,
    aggroRangeBonusTiles: 0,
    speedMult: 1.0,
    attackSpeedMult: 1.0,
    atkMult: 1.04,
    expMult: 1.15,
    curMult: 1.15,
    dropWeightMult: 1.0
  })
});

function extractMonsterTagsForFrenzy(monster) {
  if (!monster || typeof monster !== 'object') return [];
  if (Array.isArray(monster.tags)) return monster.tags;
  if (Array.isArray(monster.tpl?.tags)) return monster.tpl.tags;
  return [];
}

/**
 * 결정론적 월드 시간대(worldPhase)와 몬스터 정보만으로 야간 언데드 폭주 배율을 순수 산출한다.
 * - worldPhase 생략 시 기본값 'day'(낮)로 처리되어 sim-balance.mjs 시간 독립성 보장
 */
export function computeNightUndeadFrenzy({
  monster = null,
  worldPhase = DEFAULT_WORLD_PHASE_ID,
  inSafeZone = false
} = {}) {
  const phase = normalizeWorldPhaseId(worldPhase, DEFAULT_WORLD_PHASE_ID);
  const isBoss = Boolean(monster?.isBoss || monster?.tpl?.isBoss);
  const tags = extractMonsterTagsForFrenzy(monster);
  const hasUndead = tags.some(
    (t) => typeof t === 'string' && t.trim().toLowerCase() === 'undead'
  );

  if (phase === 'night' && !inSafeZone && hasUndead) {
    const spec = isBoss
      ? NIGHT_UNDEAD_FRENZY_SPECS.boss
      : NIGHT_UNDEAD_FRENZY_SPECS.regular;
    return {
      isFrenzied: true,
      isBoss,
      aggroRangeBonusTiles: spec.aggroRangeBonusTiles,
      speedMult: spec.speedMult,
      attackSpeedMult: spec.attackSpeedMult,
      atkMult: spec.atkMult,
      expMult: spec.expMult,
      curMult: spec.curMult,
      dropWeightMult: spec.dropWeightMult
    };
  }

  return {
    isFrenzied: false,
    isBoss,
    aggroRangeBonusTiles: 0,
    speedMult: 1.0,
    attackSpeedMult: 1.0,
    atkMult: 1.0,
    expMult: 1.0,
    curMult: 1.0,
    dropWeightMult: 1.0
  };
}

export function formatWorldClockHudBadge(clockOrPhase = DEFAULT_WORLD_PHASE_ID) {
  const rawPhase =
    clockOrPhase && typeof clockOrPhase === 'object'
      ? clockOrPhase.phaseId
      : clockOrPhase;
  const phase = normalizeWorldPhaseId(rawPhase, DEFAULT_WORLD_PHASE_ID);
  if (phase === 'night') return '밤 · 폭주';
  if (phase === 'dusk') return '황혼';
  if (phase === 'dawn') return '새벽';
  return '낮';
}
