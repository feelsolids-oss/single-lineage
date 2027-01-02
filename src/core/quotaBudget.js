/* ==========================================================================
   quotaBudget.js - 발트라 연대기 20인 무료 플랜(월 200만 Realtime 메시지) 초저전송 쿼터 정책
   - DOM / 네트워크 의존 0건 순수 정책·추정 모듈
   - 테스트 기간 20인 상시 자동사냥 환경에서도 월 2,000,000건 한도를 넘지 않도록 설계:
     1) 사냥 몬스터 연산을 클라이언트 로컬 시뮬레이션으로 전환(monster_snapshot / mob_hit_batch / mob_kill = 0건)
     2) 전투 FX 브로드캐스트 및 고빈도 전투 우선송신(attack/skill/cast/hit/pickup) 전면 억제
     3) 30초 주기 Presence track 하트비트 및 map_enter_snapshot 응답 폭주 제거
     4) 자동사냥 이동 브로드캐스트는 밀집도(N) 제곱 비례 간격(맵당 ≤ 0.067 msg/s) 및 절전/백그라운드 0건
     5) 파티 경험치 배치를 120초/60킬 + 동일 맵 로컬 채널로 축소하고 전원 만렙 시 RPC·브로드캐스트 생략
   ========================================================================== */

export const QUOTA_PROFILE_STANDARD = 'standard';
export const QUOTA_PROFILE_ULTRA_LOW = 'ultra_low';

export const SUPABASE_FREE_REALTIME_MONTHLY_LIMIT = 2_000_000;

export const ULTRA_LOW_SUPPRESSED_PRIORITY_REASONS = Object.freeze(
  new Set(['attack', 'skill', 'cast', 'hit', 'pickup', 'item_pickup'])
);

export const ULTRA_LOW_QUOTA_POLICY = Object.freeze({
  profile: QUOTA_PROFILE_ULTRA_LOW,
  localMonsterHunting: true,
  suppressCombatFx: true,
  suppressMapEnterSnapshot: true,
  disablePresenceHeartbeat: true,
  suppressActivityPresenceSync: true,
  // 맵당 자동사냥 이동 메시지 상한: 1 / 15s = 0.0667 msg/sec (24시간 × 30일 1맵 ≈ 17.3만건, 5맵 ≈ 86.4만건)
  autoHuntMinMoveMs: 60_000,
  autoHuntPerPeerSqMs: 15_000,
  // 수동 이동(포그라운드 비자동사냥): 2~3인 4초, 10인 30초, 20인 120초
  manualMinMoveMs: 4_000,
  manualPerPeerSqMs: 300,
  priorityCooldownMs: Object.freeze({
    leap: 15_000
  }),
  partyExpBatch: Object.freeze({
    windowMs: 120_000,
    maxKills: 60,
    maxBaseExp: 90_000
  }),
  pollMultiplier: Object.freeze({
    heartbeat: 1,
    social: 2,
    capacity: 2,
    notice: 3,
    autosave: 2.5,
    autosaveDormant: 4
  }),
  valuableLootImmediateSaveCooldownMs: 45_000
});

export function resolveEffectiveAutosaveIntervalSec({
  baseIntervalSec = 30,
  ultraLow = false,
  pollMode = 'foreground'
} = {}) {
  const base = Math.max(5, Number(baseIntervalSec) || 30);
  if (!ultraLow) return base;
  const isDormant = pollMode === 'powerSave' || pollMode === 'hidden';
  const mult = isDormant
    ? ULTRA_LOW_QUOTA_POLICY.pollMultiplier.autosaveDormant
    : ULTRA_LOW_QUOTA_POLICY.pollMultiplier.autosave;
  return Number((base * mult).toFixed(2));
}

export function isUltraLowPrioritySuppressed(reason) {
  if (typeof reason !== 'string') return false;
  return ULTRA_LOW_SUPPRESSED_PRIORITY_REASONS.has(reason.trim().toLowerCase());
}

export function getUltraLowPriorityCooldownMs(reason) {
  if (typeof reason !== 'string') return 0;
  const key = reason.trim().toLowerCase();
  return Number(ULTRA_LOW_QUOTA_POLICY.priorityCooldownMs[key] || 0);
}

/**
 * 초저전송 모드에서 현재 맵 인원수·자동사냥·절전/백그라운드 상태에 따른 이동 브로드캐스트 최소 간격(ms)을 산출한다.
 * - 솔로(mapPlayerCount <= 1) 또는 절전/백그라운드(dormant === true): Infinity (0건 송신)
 * - 포그라운드 자동사냥: max(60s, N^2 * 15s) -> 맵 전체 합산 <= 0.067 msg/sec 보장
 * - 포그라운드 수동 조작: max(4s, N^2 * 0.3s)
 */
export function calcUltraLowMoveIntervalMs({
  mapPlayerCount = 1,
  autoHunt = false,
  dormant = false
} = {}) {
  const n = Math.max(1, Math.floor(Number(mapPlayerCount) || 1));
  if (n <= 1 || dormant) {
    return Infinity;
  }
  if (autoHunt) {
    return Math.max(
      ULTRA_LOW_QUOTA_POLICY.autoHuntMinMoveMs,
      Math.round(n * n * ULTRA_LOW_QUOTA_POLICY.autoHuntPerPeerSqMs)
    );
  }
  return Math.max(
    ULTRA_LOW_QUOTA_POLICY.manualMinMoveMs,
    Math.round(n * n * ULTRA_LOW_QUOTA_POLICY.manualPerPeerSqMs)
  );
}

/**
 * Supabase Realtime 과금 공식(1 브로드캐스트 = 송신 1 + 수신 N-1 = 총 N 메시지) 기반 월간 Realtime 메시지 추정기.
 * 20인 상시 사냥 시 Free Plan 2,000,000건 한도 여유율 검증에 사용한다.
 */
export function estimateMonthlyRealtimeMessages({
  players = 20,
  mapsCount = 5,
  hoursPerDay = 24,
  daysPerMonth = 30,
  foregroundRatio = 0.5,
  partyMemberFraction = 0.8,
  allMaxLevel = false,
  chatAndSocialPerPlayerPerHour = 2
} = {}) {
  const totalPlayers = Math.max(1, Math.floor(Number(players) || 1));
  const maps = Math.max(1, Math.min(totalPlayers, Math.floor(Number(mapsCount) || 1)));
  const totalSeconds = Math.max(0, Number(hoursPerDay) || 0) * 3600 * Math.max(0, Number(daysPerMonth) || 0);
  const fgRatio = Math.max(0, Math.min(1, Number(foregroundRatio) || 0));
  const partyFrac = Math.max(0, Math.min(1, Number(partyMemberFraction) || 0));

  const perMapPlayers = totalPlayers / maps;
  let moveMsgsPerSec = 0;
  if (perMapPlayers > 1) {
    const moveIntervalSec =
      calcUltraLowMoveIntervalMs({
        mapPlayerCount: Math.ceil(perMapPlayers),
        autoHunt: true,
        dormant: false
      }) / 1000;
    if (Number.isFinite(moveIntervalSec) && moveIntervalSec > 0) {
      // 맵당 N명 × 포그라운드 비율 × (1/interval) × N 수신비용 × 맵 수
      moveMsgsPerSec = maps * perMapPlayers * fgRatio * (1 / moveIntervalSec) * perMapPlayers;
    }
  }

  let partyExpMsgsPerSec = 0;
  if (!allMaxLevel && perMapPlayers > 1 && partyFrac > 0) {
    const batchSec = ULTRA_LOW_QUOTA_POLICY.partyExpBatch.windowMs / 1000;
    const partyPlayersPerMap = perMapPlayers * partyFrac;
    // 동일 맵 채널 라우팅 기준: 1 flush = perMapPlayers 메시지
    partyExpMsgsPerSec = maps * partyPlayersPerMap * (1 / batchSec) * perMapPlayers;
  }

  // 채팅·소셜·맵이동 Presence(전역 채널 기준 1건 = totalPlayers 메시지)
  const miscPerSec =
    ((totalPlayers * Math.max(0, Number(chatAndSocialPerPlayerPerHour) || 0)) / 3600) *
    totalPlayers;

  const moveMonthly = Math.round(moveMsgsPerSec * totalSeconds);
  const partyExpMonthly = Math.round(partyExpMsgsPerSec * totalSeconds);
  const miscMonthly = Math.round(miscPerSec * totalSeconds);
  const totalMonthly = moveMonthly + partyExpMonthly + miscMonthly;

  return {
    players: totalPlayers,
    mapsCount: maps,
    hoursPerDay,
    daysPerMonth,
    limit: SUPABASE_FREE_REALTIME_MONTHLY_LIMIT,
    breakdown: {
      monsterSync: 0,
      combatFx: 0,
      presenceHeartbeat: 0,
      move: moveMonthly,
      partyExp: partyExpMonthly,
      misc: miscMonthly
    },
    totalMonthly,
    utilizationPct: Number(((totalMonthly / SUPABASE_FREE_REALTIME_MONTHLY_LIMIT) * 100).toFixed(2)),
    withinFreeLimit: totalMonthly < SUPABASE_FREE_REALTIME_MONTHLY_LIMIT
  };
}
