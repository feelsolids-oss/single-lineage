/* ==========================================================================
   sanctuaryDefense.js - [Phase C38] 5번 엔드컨텐츠: 결의단 성소 방어전 & 성소 지하 비밀 던전 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 대상: 결의의 성소를 점령 중인(성소 수호) 결의단의 단원 전용 (Lv.48+)
   - 1) 성소 방어전 (Defense): 1시간(3,600초) UTC 결정론 습격 창마다 3종 공허 습격대장이 순환 강림
        * 결의단 단위 공유 방벽 체력풀(400,000 / 450,000 / 500,000): 같은 결의단원의 창별 누적 피해 합계가
          풀 체력에 도달하면 방어 성공 (서버 패킷·폴링 0건으로 현재 습격대장·남은 시간을 동일하게 산출)
        * 출정은 속삭임 섬 안전지대에서 90초 강습, 창당 캐릭터별 2회, 강습 체력바 150,000
        * 창 종료 후 1시간 이내 정산 수령 (방어 성공 시 지하 묘실 열쇠 +1, 최대 3개 보유)
   - 2) 성소 지하 비밀 던전 (Undercroft): UTC 일 단위 1~3층 순차 격파(매일 1회씩) + 열쇠 소모형 4층 심층 통치자
        * 서버는 전투력 기반 초당 피해 상한으로 "층 격파"를 검증 (위조 차단)
   - 모든 수치는 SQL (20270102140000_phase_c38_sanctuary_defense_undercroft.sql) 과 1:1 정수 일치
   ========================================================================== */

import { ABYSS_RIFT_MAP_ID } from './abyssRiftRaid.js';
import { formatWorldBossDamage, formatWorldBossRemaining } from './worldBoss.js';

/** 전장은 기존 비열거형 인스턴스 아레나(`abyss_rift`)를 재사용한다 (기존 12개 오픈필드 불변). */
export const SANCTUARY_SIEGE_ARENA_MAP_ID = ABYSS_RIFT_MAP_ID;
export const SANCTUARY_SIEGE_NAME = '성소 방어전 · 지하 비밀 던전';
export const SANCTUARY_SIEGE_MIN_LEVEL = 48;

export const SIEGE_DEFENSE_WINDOW_SEC = 3600;
export const SIEGE_DEFENSE_WINDOW_MS = SIEGE_DEFENSE_WINDOW_SEC * 1000;
export const SIEGE_DEFENSE_RAIDER_COUNT = 3;
export const SIEGE_DEFENSE_STRIKE_SEC = 90;
export const SIEGE_DEFENSE_STRIKES_PER_WINDOW = 2;
export const SIEGE_DEFENSE_STRIKE_HP = 150000;
export const SIEGE_DEFENSE_MIN_VALID_MS = 3000;
export const SIEGE_DEFENSE_MAX_VALID_MS = 98000;
export const SIEGE_SETTLE_GRACE_WINDOWS = 1;
export const SIEGE_MIN_CONTRIBUTION_PER_MILLE = 50; // 방벽 풀 체력의 5% 이상 기여해야 정산 대상
export const SIEGE_RANKING_LIMIT = 10;
/** 전투력 1당 초당 피해 상한(×10 정수 표현: 전투력 × 3 = DPS×10) 및 최저 상한 DPS×10 (월드 보스와 동일 산식) */
export const SIEGE_DPS_X10_PER_POWER = 3;
export const SIEGE_DPS_X10_FLOOR = 15000;

export const SIEGE_UNDERCROFT_FLOOR_COUNT = 4;
export const SIEGE_UNDERCROFT_FREE_FLOORS = 3;
export const SIEGE_UNDERCROFT_DAY_MS = 86400000;
export const SIEGE_UNDERCROFT_MAX_KEYS = 3;
export const SIEGE_UNDERCROFT_TIME_GRACE_MS = 8000;
export const SIEGE_UNDERCROFT_MIN_VALID_MS = 3000;

export const SIEGE_ENTRY_SAFE_MAPS = Object.freeze(new Set(['whisper_isle', 'village']));

function freezePattern(pat) {
  return Object.freeze({ ...pat });
}

function freezeReward(items = []) {
  return Object.freeze(
    (Array.isArray(items) ? items : []).map((it) => {
      const itemId = String(it?.itemId ?? it?.item_id ?? '').trim();
      return Object.freeze({
        itemId,
        qty: Math.max(1, Math.floor(Number(it?.qty) || 1)),
        bound: itemId === 'bound_abyss_crystal' || Boolean(it?.bound)
      });
    })
  );
}

/** 3종 공허 습격대장 (습격 순서 = windowIdx % 3). poolHp / defeatItems 는 SQL 과 1:1 일치 */
export const SIEGE_RAIDERS = Object.freeze([
  Object.freeze({
    idx: 0,
    code: 'sd_fallen_warden',
    badge: '습격 ①',
    color: '#f59e0b',
    name: '타락한 성물 수호자 아르콘',
    title: '성소의 제단을 짓밟으러 온 변질된 수호자',
    subtitle: '직선 성광 파쇄와 다중 제단 붕괴진으로 방벽을 부수는 변질 수호자',
    baseMonsterId: 'sanctuary_relic_warden',
    level: 58,
    strikeHp: SIEGE_DEFENSE_STRIKE_HP,
    poolHp: 400000,
    atk: 1300,
    def: 380,
    speed: 2.8,
    attackRange: 2.4,
    attackInterval: 0.95,
    tags: Object.freeze(['construct']),
    size: 'large',
    patterns: Object.freeze(
      [
        { id: 'sd0_relic_beam', name: '변질 성광 파쇄', shape: 'line', anchor: 'self', width: 3.0, length: 8.4, windupSec: 1.1, cooldownSec: 7.4, damageMultiplier: 2.0, fxStyle: 'flame_breath' },
        { id: 'sd0_altar_collapse', name: '삼중 제단 붕괴진', shape: 'circle', anchor: 'target', radius: 2.5, multiCount: 3, multiSpreadRadius: 3.3, windupSec: 1.1, cooldownSec: 8.4, damageMultiplier: 2.0, fxStyle: 'volcanic_eruption' },
        { id: 'sd0_warden_wave', name: '수호자의 충격파', shape: 'cone', anchor: 'self', radius: 4.2, angleDeg: 116, windupSec: 1.0, cooldownSec: 8.2, damageMultiplier: 1.95 }
      ].map(freezePattern)
    ),
    defeatItems: freezeReward([
      { itemId: 'blessed_scroll', qty: 1 },
      { itemId: 'star_iron', qty: 2 }
    ])
  }),
  Object.freeze({
    idx: 1,
    code: 'sd_void_inquisitor',
    badge: '습격 ②',
    color: '#a855f7',
    name: '공허 심문관 네카르',
    title: '성소의 결계를 갈라 여는 공허의 사도',
    subtitle: '영혼 결박 광선과 중첩 심판진으로 전열을 흩뜨리는 공허 심문관',
    baseMonsterId: 'void_necromancer',
    level: 58,
    strikeHp: SIEGE_DEFENSE_STRIKE_HP,
    poolHp: 450000,
    atk: 1320,
    def: 370,
    speed: 2.8,
    attackRange: 4.6,
    attackInterval: 0.98,
    tags: Object.freeze(['undead', 'demon']),
    size: 'large',
    patterns: Object.freeze(
      [
        { id: 'sd1_bind_lance', name: '영혼 결박 광선', shape: 'line', anchor: 'self', width: 2.6, length: 9.0, windupSec: 1.05, cooldownSec: 7.2, damageMultiplier: 2.0, fxStyle: 'flame_breath' },
        { id: 'sd1_judgment_field', name: '중첩 공허 심판진', shape: 'circle', anchor: 'target', radius: 2.6, multiCount: 3, multiSpreadRadius: 3.2, windupSec: 1.1, cooldownSec: 8.2, damageMultiplier: 2.05, fxStyle: 'volcanic_eruption' },
        { id: 'sd1_grave_wave', name: '결계 파열파', shape: 'cone', anchor: 'self', radius: 4.2, angleDeg: 120, windupSec: 1.0, cooldownSec: 8.4, damageMultiplier: 1.95 }
      ].map(freezePattern)
    ),
    defeatItems: freezeReward([
      { itemId: 'blessed_scroll', qty: 1 },
      { itemId: 'abyssal_bone_shard', qty: 3 }
    ])
  }),
  Object.freeze({
    idx: 2,
    code: 'sd_black_vanguard',
    badge: '습격 ③',
    color: '#38bdf8',
    name: '흑린 선봉장 그라브',
    title: '성문을 정면으로 부수는 검은 비늘의 선봉',
    subtitle: '전방 대충격파와 4중 포격 분화구로 방벽을 단숨에 깎아내는 돌파형 선봉장',
    baseMonsterId: 'black_scale_overlord',
    level: 58,
    strikeHp: SIEGE_DEFENSE_STRIKE_HP,
    poolHp: 500000,
    atk: 1340,
    def: 390,
    speed: 2.9,
    attackRange: 2.5,
    attackInterval: 0.92,
    tags: Object.freeze(['beast', 'fire']),
    size: 'large',
    patterns: Object.freeze(
      [
        { id: 'sd2_vanguard_cleave', name: '선봉 대참격 충격파', shape: 'cone', anchor: 'self', radius: 4.5, angleDeg: 120, windupSec: 1.0, cooldownSec: 7.2, damageMultiplier: 2.05 },
        { id: 'sd2_scale_barrage', name: '흑린 4중 포격', shape: 'circle', anchor: 'target', radius: 2.4, multiCount: 4, multiSpreadRadius: 3.5, windupSec: 1.1, cooldownSec: 8.8, damageMultiplier: 2.0, fxStyle: 'volcanic_eruption' },
        { id: 'sd2_breach_ray', name: '성문 파쇄 돌진광', shape: 'line', anchor: 'self', width: 3.0, length: 8.6, windupSec: 1.05, cooldownSec: 7.6, damageMultiplier: 2.0, fxStyle: 'flame_breath' }
      ].map(freezePattern)
    ),
    defeatItems: freezeReward([
      { itemId: 'blessed_scroll', qty: 1 },
      { itemId: 'black_wyrm_scale', qty: 2 }
    ])
  })
]);

/** 방어전 강습 1회 참여 보상 (서버 api_sanctuary_siege_strike 와 1:1 정수 일치) */
export const SIEGE_DEFENSE_STRIKE_REWARD = Object.freeze({
  croniaPerMille: 100, // 피해량의 10.0%
  croniaMin: 2000,
  croniaMax: 15000,
  minRewardDamage: 1000,
  firstStrikeItems: freezeReward([{ itemId: 'bound_abyss_crystal', qty: 1, bound: true }])
});

/** 방어전 창 종료 후 정산 보상 (서버 api_sanctuary_siege_claim 과 1:1 정수 일치) */
export const SIEGE_DEFENSE_SETTLEMENT_REWARD = Object.freeze({
  successCronia: 50000,
  failConsolationCronia: 10000,
  successKeys: 1,
  rankTiers: Object.freeze([
    Object.freeze({ id: 'mvp', label: '결의단 피해 1위', minRank: 1, maxRank: 1, cronia: 40000, items: freezeReward([{ itemId: 'arcane_leap_scroll', qty: 1 }]) }),
    Object.freeze({ id: 'top3', label: '결의단 피해 2~3위', minRank: 2, maxRank: 3, cronia: 15000, items: freezeReward([]) })
  ])
});

/** 성소 지하 비밀 던전 4개 층 (1~3층 매일 1회 / 4층 열쇠 소모형). hp·timeSec·rewards 는 SQL 과 1:1 일치 */
export const SIEGE_UNDERCROFT_FLOORS = Object.freeze([
  Object.freeze({
    floor: 1,
    code: 'uc_crypt_guard',
    name: '지하 묘실 수문장 · 철갑 묘지기',
    subtitle: '묘실 입구를 지키는 철갑 파수병. 직선 참격과 부채꼴 강타를 반복한다.',
    color: '#94a3b8',
    baseMonsterId: 'sanctuary_sentinel',
    level: 52,
    hp: 80000,
    timeSec: 110,
    needsKey: false,
    atk: 1150,
    def: 330,
    speed: 2.7,
    attackRange: 2.3,
    attackInterval: 0.95,
    tags: Object.freeze(['construct']),
    size: 'large',
    patterns: Object.freeze(
      [
        { id: 'uc1_guard_slash', name: '묘지기 직선 참격', shape: 'line', anchor: 'self', width: 2.8, length: 7.6, windupSec: 1.15, cooldownSec: 7.6, damageMultiplier: 1.9, fxStyle: 'flame_breath' },
        { id: 'uc1_guard_smash', name: '철갑 강타', shape: 'cone', anchor: 'self', radius: 4.0, angleDeg: 110, windupSec: 1.1, cooldownSec: 8.2, damageMultiplier: 1.9 }
      ].map(freezePattern)
    ),
    rewardCronia: 30000,
    rewardItems: freezeReward([{ itemId: 'star_iron', qty: 2 }])
  }),
  Object.freeze({
    floor: 2,
    code: 'uc_crypt_priest',
    name: '지하 비전 사제장 · 납골 주술사',
    subtitle: '지하 제단의 비전을 다루는 사제장. 다중 원형 저주진을 퍼붓는다.',
    color: '#a78bfa',
    baseMonsterId: 'sanctuary_arc_priest',
    level: 55,
    hp: 120000,
    timeSec: 120,
    needsKey: false,
    atk: 1240,
    def: 350,
    speed: 2.7,
    attackRange: 4.4,
    attackInterval: 1.0,
    tags: Object.freeze(['humanoid']),
    size: 'large',
    patterns: Object.freeze(
      [
        { id: 'uc2_curse_field', name: '납골 저주진', shape: 'circle', anchor: 'target', radius: 2.5, multiCount: 3, multiSpreadRadius: 3.2, windupSec: 1.1, cooldownSec: 8.0, damageMultiplier: 2.0, fxStyle: 'volcanic_eruption' },
        { id: 'uc2_arc_beam', name: '비전 관통 광선', shape: 'line', anchor: 'self', width: 2.6, length: 9.0, windupSec: 1.1, cooldownSec: 7.4, damageMultiplier: 2.0, fxStyle: 'flame_breath' }
      ].map(freezePattern)
    ),
    rewardCronia: 50000,
    rewardItems: freezeReward([{ itemId: 'abyssal_bone_shard', qty: 2 }])
  }),
  Object.freeze({
    floor: 3,
    code: 'uc_ossuary_keeper',
    name: '지하 납골당 감시자 · 모르가의 잔영',
    subtitle: '납골당을 지키는 집정관의 잔영. 5중 분화구와 초광역 충격파를 동시에 운용한다.',
    color: '#fbbf24',
    baseMonsterId: 'ossuary_warden_morga',
    level: 58,
    hp: 170000,
    timeSec: 130,
    needsKey: false,
    atk: 1360,
    def: 390,
    speed: 2.8,
    attackRange: 2.5,
    attackInterval: 0.92,
    tags: Object.freeze(['undead', 'construct']),
    size: 'large',
    patterns: Object.freeze(
      [
        { id: 'uc3_bone_beam', name: '잔영의 뼈 광선', shape: 'line', anchor: 'self', width: 3.0, length: 8.8, windupSec: 1.05, cooldownSec: 7.4, damageMultiplier: 2.0, fxStyle: 'flame_breath' },
        { id: 'uc3_quint_crater', name: '5중 납골 분화구', shape: 'circle', anchor: 'target', radius: 2.3, multiCount: 5, multiSpreadRadius: 3.7, windupSec: 1.15, cooldownSec: 9.0, damageMultiplier: 2.0, fxStyle: 'volcanic_eruption' },
        { id: 'uc3_regent_wave', name: '잔영 초광역 충격파', shape: 'cone', anchor: 'self', radius: 4.7, angleDeg: 128, windupSec: 1.02, cooldownSec: 8.6, damageMultiplier: 2.0 }
      ].map(freezePattern)
    ),
    rewardCronia: 80000,
    rewardItems: freezeReward([
      { itemId: 'black_wyrm_scale', qty: 2 },
      { itemId: 'blessed_scroll', qty: 1 }
    ])
  }),
  Object.freeze({
    floor: 4,
    code: 'uc_primal_lord',
    name: '심층 통치자 · 원초 아르콘',
    subtitle: '성소 지하 가장 깊은 곳에 잠든 원초의 수호자. 지하 묘실 열쇠 1개를 소모하며 하루 횟수 제한이 없다.',
    color: '#f97316',
    baseMonsterId: 'sanctuary_relic_warden',
    level: 60,
    hp: 230000,
    timeSec: 140,
    needsKey: true,
    atk: 1500,
    def: 430,
    speed: 2.9,
    attackRange: 2.6,
    attackInterval: 0.9,
    tags: Object.freeze(['construct', 'demon']),
    size: 'large',
    patterns: Object.freeze(
      [
        { id: 'uc4_primal_beam', name: '원초 성광 대파쇄', shape: 'line', anchor: 'self', width: 3.2, length: 9.2, windupSec: 1.05, cooldownSec: 7.2, damageMultiplier: 2.1, fxStyle: 'flame_breath' },
        { id: 'uc4_primal_crater', name: '원초 4중 제단 폭발', shape: 'circle', anchor: 'target', radius: 2.4, multiCount: 4, multiSpreadRadius: 3.6, windupSec: 1.1, cooldownSec: 8.6, damageMultiplier: 2.1, fxStyle: 'volcanic_eruption' },
        { id: 'uc4_primal_wave', name: '원초 수호의 초충격파', shape: 'cone', anchor: 'self', radius: 4.8, angleDeg: 130, windupSec: 1.0, cooldownSec: 8.4, damageMultiplier: 2.05 }
      ].map(freezePattern)
    ),
    rewardCronia: 120000,
    rewardItems: freezeReward([
      { itemId: 'archwyrm_flame_heart', qty: 1 },
      { itemId: 'arcane_leap_scroll', qty: 1 }
    ])
  })
]);

export function getSiegeRaiderSpec(idx) {
  const n = Math.floor(Number(idx));
  if (!Number.isFinite(n) || n < 0 || n >= SIEGE_DEFENSE_RAIDER_COUNT) return null;
  return SIEGE_RAIDERS[n] || null;
}

export function getUndercroftFloorSpec(floor) {
  const n = Math.floor(Number(floor));
  if (!Number.isFinite(n) || n < 1 || n > SIEGE_UNDERCROFT_FLOOR_COUNT) return null;
  return SIEGE_UNDERCROFT_FLOORS[n - 1] || null;
}

export function getSiegePoolHp(raiderIdx) {
  return getSiegeRaiderSpec(raiderIdx)?.poolHp ?? SIEGE_RAIDERS[0].poolHp;
}

/** 1시간 UTC 결정론 습격 창 (SQL floor(extract(epoch from now()) / 3600) 과 1:1 일치) */
export function resolveSiegeWindow(nowMs = Date.now()) {
  const safeMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const windowIdx = Math.max(0, Math.floor(safeMs / SIEGE_DEFENSE_WINDOW_MS));
  const raiderIdx = windowIdx % SIEGE_DEFENSE_RAIDER_COUNT;
  const startsAtMs = windowIdx * SIEGE_DEFENSE_WINDOW_MS;
  const endsAtMs = (windowIdx + 1) * SIEGE_DEFENSE_WINDOW_MS;
  return {
    windowIdx,
    windowId: `sd_${windowIdx}`,
    raiderIdx,
    raider: SIEGE_RAIDERS[raiderIdx],
    poolHp: SIEGE_RAIDERS[raiderIdx].poolHp,
    startsAtMs,
    endsAtMs,
    elapsedSec: Math.max(0, Math.floor((safeMs - startsAtMs) / 1000)),
    remainingSec: Math.max(0, Math.ceil((endsAtMs - safeMs) / 1000))
  };
}

/** UTC 일 인덱스 (SQL floor(extract(epoch from now()) / 86400) 과 1:1 일치) */
export function resolveSiegeDay(nowMs = Date.now()) {
  const safeMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const dayIdx = Math.max(0, Math.floor(safeMs / SIEGE_UNDERCROFT_DAY_MS));
  return {
    dayIdx,
    startsAtMs: dayIdx * SIEGE_UNDERCROFT_DAY_MS,
    endsAtMs: (dayIdx + 1) * SIEGE_UNDERCROFT_DAY_MS,
    remainingSec: Math.max(0, Math.ceil(((dayIdx + 1) * SIEGE_UNDERCROFT_DAY_MS - safeMs) / 1000))
  };
}

const MAX_IDX = 99999999;
const GUILD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanIdx(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(MAX_IDX, n);
}

function cleanInt(v, lo, hi) {
  const n = Math.floor(Number(v) || 0);
  return Math.max(lo, Math.min(hi, n));
}

function cleanGuild(v) {
  const s = String(v ?? '').trim().toLowerCase();
  return GUILD_ID_RE.test(s) ? s : null;
}

/** DB / 로컬 캐릭터의 sanctuary_siege JSONB 정규화 (SQL public.sanitize_sanctuary_siege 와 1:1 일치) */
export function sanitizeSanctuarySiegeProgress(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const defWindowIdx = cleanIdx(src.def_window_idx ?? src.defWindowIdx);
  const prevWindowIdx = cleanIdx(src.prev_window_idx ?? src.prevWindowIdx);
  const ucDay = cleanIdx(src.uc_day ?? src.ucDay);
  return {
    defWindowIdx,
    defGuild: defWindowIdx === null ? null : cleanGuild(src.def_guild ?? src.defGuild),
    defDamage: defWindowIdx === null ? 0 : cleanInt(src.def_damage ?? src.defDamage, 0, 999999999),
    defStrikes: defWindowIdx === null ? 0 : cleanInt(src.def_strikes ?? src.defStrikes, 0, 9),
    defSettled: defWindowIdx === null ? false : (src.def_settled ?? src.defSettled) === true,
    prevWindowIdx,
    prevGuild: prevWindowIdx === null ? null : cleanGuild(src.prev_guild ?? src.prevGuild),
    prevDamage: prevWindowIdx === null ? 0 : cleanInt(src.prev_damage ?? src.prevDamage, 0, 999999999),
    prevSettled: prevWindowIdx === null ? false : (src.prev_settled ?? src.prevSettled) === true,
    ucDay,
    ucMask: ucDay === null ? 0 : cleanInt(src.uc_mask ?? src.ucMask, 0, 7),
    keys: cleanInt(src.keys, 0, SIEGE_UNDERCROFT_MAX_KEYS),
    bestStrike: cleanInt(src.best_strike ?? src.bestStrike, 0, SIEGE_DEFENSE_STRIKE_HP),
    totalStrikes: cleanInt(src.total_strikes ?? src.totalStrikes, 0, 9999999),
    lifetimeDamage: cleanInt(src.lifetime_damage ?? src.lifetimeDamage, 0, 9000000000000),
    defensesWon: cleanInt(src.defenses_won ?? src.defensesWon, 0, 999999),
    mvps: cleanInt(src.mvps, 0, 999999),
    clears: cleanInt(src.clears, 0, 9999999),
    deepClears: cleanInt(src.deep_clears ?? src.deepClears, 0, 9999999)
  };
}

/** camelCase 진행 상태 → DB(JSONB) 스네이크 케이스 변환 */
export function toSanctuarySiegeWire(progress) {
  const p = sanitizeSanctuarySiegeProgress(progress);
  return {
    def_window_idx: p.defWindowIdx,
    def_guild: p.defGuild,
    def_damage: p.defDamage,
    def_strikes: p.defStrikes,
    def_settled: p.defSettled,
    prev_window_idx: p.prevWindowIdx,
    prev_guild: p.prevGuild,
    prev_damage: p.prevDamage,
    prev_settled: p.prevSettled,
    uc_day: p.ucDay,
    uc_mask: p.ucMask,
    keys: p.keys,
    best_strike: p.bestStrike,
    total_strikes: p.totalStrikes,
    lifetime_damage: p.lifetimeDamage,
    defenses_won: p.defensesWon,
    mvps: p.mvps,
    clears: p.clears,
    deep_clears: p.deepClears
  };
}

/**
 * 특정 창·결의단 기준 내 방어전 슬롯 (현재 슬롯 → 직전 슬롯 순으로 조회)
 * guildId 를 지정하면 같은 결의단 소속으로 기록된 슬롯만 유효하다.
 */
export function resolveDefenseSlot(progress, windowIdx, guildId = null) {
  const p = sanitizeSanctuarySiegeProgress(progress);
  const g = guildId ? cleanGuild(guildId) : null;
  const guildOk = (slotGuild) => !g || slotGuild === g;
  if (p.defWindowIdx !== null && p.defWindowIdx === windowIdx && guildOk(p.defGuild)) {
    return { found: true, slot: 'cur', damage: p.defDamage, strikes: p.defStrikes, settled: p.defSettled, guild: p.defGuild };
  }
  if (p.prevWindowIdx !== null && p.prevWindowIdx === windowIdx && guildOk(p.prevGuild)) {
    return { found: true, slot: 'prev', damage: p.prevDamage, strikes: 0, settled: p.prevSettled, guild: p.prevGuild };
  }
  return { found: false, slot: null, damage: 0, strikes: 0, settled: false, guild: null };
}

export function resolveDefenseStrikesLeft(progress, windowIdx) {
  const p = sanitizeSanctuarySiegeProgress(progress);
  const used = p.defWindowIdx !== null && p.defWindowIdx === windowIdx ? p.defStrikes : 0;
  return Math.max(0, SIEGE_DEFENSE_STRIKES_PER_WINDOW - used);
}

/** UTC 일이 바뀌면 격파 마스크가 초기화된 것으로 취급한 지하 던전 상태 */
export function resolveUndercroftState(progress, dayIdx) {
  const p = sanitizeSanctuarySiegeProgress(progress);
  const mask = p.ucDay !== null && p.ucDay === dayIdx ? p.ucMask : 0;
  const floors = SIEGE_UNDERCROFT_FLOORS.map((f) => {
    const cleared = f.needsKey ? false : (mask & (1 << (f.floor - 1))) !== 0;
    let unlocked = true;
    if (f.floor >= 2 && f.floor <= SIEGE_UNDERCROFT_FREE_FLOORS) {
      unlocked = (mask & (1 << (f.floor - 2))) !== 0;
    }
    if (f.needsKey) {
      unlocked = mask === 7 && p.keys > 0;
    }
    return {
      floor: f.floor,
      cleared,
      unlocked,
      available: f.needsKey ? unlocked : unlocked && !cleared
    };
  });
  return { dayIdx, mask, keys: p.keys, floors };
}

export function computeSiegeMaxStrikeDamage(powerScore = 0, elapsedMs = 0, cap = SIEGE_DEFENSE_STRIKE_HP) {
  const power = Math.max(0, Math.floor(Number(powerScore) || 0));
  const ms = Math.max(0, Math.floor(Number(elapsedMs) || 0));
  const dpsX10 = Math.max(SIEGE_DPS_X10_FLOOR, power * SIEGE_DPS_X10_PER_POWER);
  return Math.min(cap, Math.floor((dpsX10 * ms) / 10000));
}

export function clampSiegeStrikeDamage({ damage = 0, elapsedMs = 0, powerScore = 0, cap = SIEGE_DEFENSE_STRIKE_HP } = {}) {
  const raw = Math.max(0, Math.floor(Number(damage) || 0));
  const maxDamage = computeSiegeMaxStrikeDamage(powerScore, elapsedMs, cap);
  return { damage: Math.min(raw, maxDamage), maxDamage, clamped: raw > maxDamage };
}

export function isDefenseStrikeTimeValid(elapsedMs) {
  const ms = Math.floor(Number(elapsedMs) || 0);
  return ms >= SIEGE_DEFENSE_MIN_VALID_MS && ms <= SIEGE_DEFENSE_MAX_VALID_MS;
}

export function isUndercroftTimeValid(floor, elapsedMs) {
  const spec = getUndercroftFloorSpec(floor);
  if (!spec) return false;
  const ms = Math.floor(Number(elapsedMs) || 0);
  return ms >= SIEGE_UNDERCROFT_MIN_VALID_MS && ms <= spec.timeSec * 1000 + SIEGE_UNDERCROFT_TIME_GRACE_MS;
}

/**
 * 지하 던전 층 격파 판정 (서버 api_sanctuary_siege_strike 와 1:1 동일):
 *  - 보고 피해가 층 체력 이상이고, 전투력 × 제한시간 기준 피해 상한도 층 체력 이상이어야 격파로 인정한다.
 */
export function evaluateUndercroftClear({ floor = 1, damage = 0, elapsedMs = 0, powerScore = 0 } = {}) {
  const spec = getUndercroftFloorSpec(floor);
  if (!spec) return { cleared: false, code: 'INVALID_FLOOR', maxDamage: 0 };
  if (!isUndercroftTimeValid(floor, elapsedMs)) return { cleared: false, code: 'INVALID_CLEAR_TIME', maxDamage: 0 };
  const raw = Math.max(0, Math.floor(Number(damage) || 0));
  // 격파 가능성은 제한시간 전체 기준 전투력 상한으로 판정한다 (빠른 격파가 불이익을 받지 않도록 소요시간 보정 제외)
  const maxDamage = computeSiegeMaxStrikeDamage(powerScore, spec.timeSec * 1000, spec.hp);
  const cleared = raw >= spec.hp && maxDamage >= spec.hp;
  return { cleared, code: cleared ? 'CLEARED' : 'NOT_CLEARED', maxDamage, hp: spec.hp };
}

/** 방어전 강습 1회 즉시 참여 보상 ((damage * 100) / 1000 → 하한/상한 보정) */
export function computeDefenseStrikeReward({ damage = 0, isFirstStrikeOfWindow = false } = {}) {
  const cfg = SIEGE_DEFENSE_STRIKE_REWARD;
  const dmg = Math.max(0, Math.floor(Number(damage) || 0));
  if (dmg < cfg.minRewardDamage) return { cronia: 0, items: [] };
  const cronia = Math.max(cfg.croniaMin, Math.min(cfg.croniaMax, Math.floor((dmg * cfg.croniaPerMille) / 1000)));
  const items = [];
  if (isFirstStrikeOfWindow) for (const it of cfg.firstStrikeItems) items.push({ ...it });
  return { cronia, items };
}

export function resolveDefenseRankTier(rank) {
  const r = Math.floor(Number(rank) || 0);
  if (r < 1) return null;
  return SIEGE_DEFENSE_SETTLEMENT_REWARD.rankTiers.find((t) => r >= t.minRank && r <= t.maxRank) || null;
}

/**
 * 방어전 창 정산 보상 (SQL api_sanctuary_siege_claim 과 1:1 정수 일치)
 * - 방벽 풀 5% 미만 기여 시 보상 0
 * - 방어 성공: 성공 보너스 + 습격대장 전리품 + 결의단 내 피해 순위 보너스 + 지하 묘실 열쇠 +1
 * - 방어 실패: 위로금만 지급 (아이템·열쇠 없음)
 */
export function computeDefenseSettlement({ raiderIdx = 0, success = false, rank = 0, damage = 0, poolHp = null } = {}) {
  const raider = getSiegeRaiderSpec(raiderIdx) || SIEGE_RAIDERS[0];
  const pool = Math.max(1, Math.floor(Number(poolHp ?? raider.poolHp) || raider.poolHp));
  const dmg = Math.max(0, Math.floor(Number(damage) || 0));
  const eligible = dmg > 0 && dmg * 1000 >= pool * SIEGE_MIN_CONTRIBUTION_PER_MILLE;
  const result = {
    eligible,
    success: Boolean(success),
    rank: Math.max(0, Math.floor(Number(rank) || 0)),
    cronia: 0,
    items: [],
    keys: 0,
    rankTierId: null
  };
  if (!eligible) return result;
  const cfg = SIEGE_DEFENSE_SETTLEMENT_REWARD;
  if (!success) {
    result.cronia = cfg.failConsolationCronia;
    return result;
  }
  result.cronia = cfg.successCronia;
  result.keys = cfg.successKeys;
  for (const it of raider.defeatItems) result.items.push({ ...it });
  const tier = resolveDefenseRankTier(result.rank);
  if (tier) {
    result.rankTierId = tier.id;
    result.cronia += tier.cronia;
    for (const it of tier.items) result.items.push({ ...it });
  }
  return result;
}

/** 정산 수령 가능 여부: 종료된 직전 창이며 같은 결의단 소속으로 기록된 미수령 슬롯 */
export function isDefenseSettlementClaimable(progress, currentWindowIdx) {
  const target = Math.floor(Number(currentWindowIdx) || 0) - SIEGE_SETTLE_GRACE_WINDOWS;
  if (target < 0) return { claimable: false, windowIdx: null, slot: null, damage: 0 };
  const slot = resolveDefenseSlot(progress, target);
  if (!slot.found || slot.settled || slot.damage <= 0) {
    return { claimable: false, windowIdx: target, slot: slot.slot, damage: slot.damage };
  }
  return { claimable: true, windowIdx: target, slot: slot.slot, damage: slot.damage };
}

export function isSiegeSafeEntryMap(mapId, mapsById = null) {
  const clean = String(mapId || '').trim();
  if (!clean || clean === SANCTUARY_SIEGE_ARENA_MAP_ID || clean === 'proof_tower') return false;
  if (SIEGE_ENTRY_SAFE_MAPS.has(clean)) return true;
  const mapObj = mapsById && typeof mapsById === 'object' ? mapsById[clean] : null;
  return Boolean(mapObj && (mapObj.isSafeZone || mapObj.safe) && !mapObj.isAbyssRift && !mapObj.isProofTower);
}

/**
 * 출정 가능 여부 사전 검증 (mode: 'defense' | 'undercroft')
 * - isHolder: 서버 상태 조회로 확인된 "내 결의단이 성소를 점령 중인가" 여부
 */
export function evaluateSiegeEntry({
  player,
  actorState = null,
  mapsById = null,
  mode = 'defense',
  floor = 1,
  isHolder = false,
  activeRun = null,
  activeProofTowerRun = null,
  activeAbyssRiftRun = null,
  activeWorldBossRun = null,
  progress = null,
  nowMs = Date.now()
} = {}) {
  if (!player) return { ok: false, code: 'NO_PLAYER', msg: '캐릭터 정보를 불러오지 못했습니다.' };
  if (activeRun && activeRun.active) {
    return { ok: false, code: 'ALREADY_IN_SIEGE', msg: '이미 성소 방어전·지하 던전을 진행 중입니다.' };
  }
  if (activeProofTowerRun && activeProofTowerRun.active) {
    return { ok: false, code: 'IN_PROOF_TOWER', msg: '증명의 탑 진행 중에는 출정할 수 없습니다.' };
  }
  if (activeAbyssRiftRun && activeAbyssRiftRun.active) {
    return { ok: false, code: 'IN_ABYSS_RIFT', msg: '심연의 균열 토벌 중에는 출정할 수 없습니다.' };
  }
  if (activeWorldBossRun && activeWorldBossRun.active) {
    return { ok: false, code: 'IN_WORLD_BOSS', msg: '월드 보스 강습 중에는 출정할 수 없습니다.' };
  }
  if (!(Number(player.hp) > 0)) {
    return { ok: false, code: 'PLAYER_DEAD', msg: '체력을 회복한 뒤 출정할 수 있습니다.' };
  }
  const lv = Math.max(1, Math.floor(Number(player.level) || 1));
  if (lv < SANCTUARY_SIEGE_MIN_LEVEL) {
    return {
      ok: false,
      code: 'LEVEL_TOO_LOW',
      msg: `성소 방어전·지하 던전은 Lv.${SANCTUARY_SIEGE_MIN_LEVEL} 이상 영웅부터 출정할 수 있습니다. (현재 Lv.${lv})`
    };
  }
  const shackleRem = Number(actorState?.sanctuaryShackleTimer || 0);
  if (shackleRem > 0) {
    return {
      ok: false,
      code: 'SANCTUARY_SHACKLED',
      msg: `성소 속박 제재 중(${Math.ceil(shackleRem)}초 남음)에는 출정할 수 없습니다.`
    };
  }
  if (!isSiegeSafeEntryMap(player.mapId, mapsById)) {
    return { ok: false, code: 'NOT_IN_SAFE_TOWN', msg: '[속삭임 섬] 안전지대에서만 출정할 수 있습니다.' };
  }
  if (!isHolder) {
    return {
      ok: false,
      code: 'NOT_SANCTUARY_HOLDER',
      msg: '결의의 성소를 점령 중인 [성소 수호 결의단] 단원만 출정할 수 있습니다.'
    };
  }
  if (mode === 'undercroft') {
    const spec = getUndercroftFloorSpec(floor);
    if (!spec) return { ok: false, code: 'INVALID_FLOOR', msg: '존재하지 않는 지하 던전 층입니다.' };
    const day = resolveSiegeDay(nowMs);
    const uc = resolveUndercroftState(progress ?? player.sanctuarySiege ?? player.sanctuary_siege, day.dayIdx);
    const row = uc.floors[spec.floor - 1];
    if (spec.needsKey) {
      if (uc.mask !== 7) {
        return { ok: false, code: 'FLOOR_LOCKED', msg: '지하 1~3층을 오늘 모두 격파해야 심층 통치자의 옥좌가 열립니다.' };
      }
      if (uc.keys <= 0) {
        return { ok: false, code: 'NO_KEY', msg: '[지하 묘실 열쇠]가 없습니다. 성소 방어전에 성공하면 열쇠를 얻습니다.' };
      }
    } else if (row.cleared) {
      return { ok: false, code: 'FLOOR_ALREADY_CLEARED', msg: `지하 ${spec.floor}층은 오늘 이미 격파했습니다. (UTC 자정 초기화)` };
    } else if (!row.unlocked) {
      return { ok: false, code: 'FLOOR_LOCKED', msg: `지하 ${spec.floor - 1}층을 먼저 격파해야 합니다.` };
    }
    return { ok: true, code: 'READY', mode, floor: spec.floor, spec, keys: uc.keys };
  }
  const win = resolveSiegeWindow(nowMs);
  const left = resolveDefenseStrikesLeft(progress ?? player.sanctuarySiege ?? player.sanctuary_siege, win.windowIdx);
  if (left <= 0) {
    return {
      ok: false,
      code: 'STRIKES_EXHAUSTED',
      msg: `이번 습격 창의 방어전 출정 횟수(${SIEGE_DEFENSE_STRIKES_PER_WINDOW}회)를 모두 사용했습니다. 다음 습격을 기다려 주세요.`
    };
  }
  return { ok: true, code: 'READY', mode, window: win, raider: win.raider, strikesLeft: left };
}

/** 인스턴스 보스 스폰 명세 (방어전: 습격대장 / 지하: 층 수문장) */
export function buildSiegeEntitySpec(target, mode = 'defense') {
  if (!target) return null;
  const isDefense = mode !== 'undercroft';
  const hp = isDefense ? target.strikeHp : target.hp;
  const uid = isDefense ? `sd_raider_${target.idx}` : `uc_floor_${target.floor}`;
  const slotId = isDefense ? 970 + target.idx : 960 + target.floor;
  return {
    baseMonsterId: target.baseMonsterId,
    name: target.name,
    level: target.level,
    hp,
    maxHp: hp,
    atk: target.atk,
    def: target.def,
    speed: target.speed,
    attackRange: target.attackRange,
    attackInterval: target.attackInterval,
    tags: [...target.tags],
    size: target.size,
    patterns: target.patterns.map((p) => ({ ...p })),
    x: 17.0,
    y: 13.8,
    uid,
    slotId,
    isBoss: true,
    isRaidBoss: true,
    isMidBoss: false
  };
}

/** 누적 피해량 산출 (체력바 총량 - 잔여 체력) */
export function measureSiegeDamage(bossMob, cap = SIEGE_DEFENSE_STRIKE_HP) {
  if (!bossMob) return 0;
  const maxHp = Math.max(1, Math.floor(Number(bossMob.maxHp) || cap));
  const hp = Math.max(0, Math.min(maxHp, Number(bossMob.hp) || 0));
  return Math.max(0, Math.min(cap, Math.floor(maxHp - hp)));
}

export const formatSiegeDamage = formatWorldBossDamage;
export const formatSiegeRemaining = formatWorldBossRemaining;

/**
 * 방어전 강습 결과를 진행 상태에 반영하는 순수 함수 (오프라인·헤드리스 및 단위 테스트용)
 * - 서버와 동일하게 창 전환 시 현재 슬롯을 직전 슬롯으로 이월하고, 정산 기한(1개 창)을 넘긴 슬롯은 settled 처리한다.
 */
export function applyDefenseStrikeToProgress(progress, { damage = 0, windowIdx = 0, guildId = null } = {}) {
  const p = sanitizeSanctuarySiegeProgress(progress);
  const win = Math.max(0, Math.floor(Number(windowIdx) || 0));
  const dmg = Math.max(0, Math.min(SIEGE_DEFENSE_STRIKE_HP, Math.floor(Number(damage) || 0)));
  const next = { ...p };
  if (p.defWindowIdx === null || p.defWindowIdx !== win) {
    if (p.defWindowIdx !== null) {
      let prevSettled = p.defSettled;
      if (p.defWindowIdx < win - SIEGE_SETTLE_GRACE_WINDOWS) prevSettled = true;
      if (p.defDamage <= 0) prevSettled = true;
      next.prevWindowIdx = p.defWindowIdx;
      next.prevGuild = p.defGuild;
      next.prevDamage = p.defDamage;
      next.prevSettled = prevSettled;
    }
    next.defWindowIdx = win;
    next.defGuild = cleanGuild(guildId);
    next.defDamage = 0;
    next.defStrikes = 0;
    next.defSettled = false;
  }
  const isFirstStrikeOfWindow = next.defStrikes === 0;
  next.defDamage = Math.min(999999999, next.defDamage + dmg);
  next.defStrikes = Math.min(9, next.defStrikes + 1);
  next.bestStrike = Math.max(next.bestStrike, dmg);
  next.totalStrikes = Math.min(9999999, next.totalStrikes + 1);
  next.lifetimeDamage = Math.min(9000000000000, next.lifetimeDamage + dmg);
  return {
    progress: sanitizeSanctuarySiegeProgress(toSanctuarySiegeWire(next)),
    isFirstStrikeOfWindow
  };
}

/** 지하 던전 층 격파를 진행 상태에 반영 (UTC 일 전환 시 마스크 초기화, 4층은 열쇠 1개 소모) */
export function applyUndercroftClearToProgress(progress, { floor = 1, dayIdx = 0 } = {}) {
  const p = sanitizeSanctuarySiegeProgress(progress);
  const spec = getUndercroftFloorSpec(floor);
  if (!spec) return { progress: p, applied: false };
  const day = Math.max(0, Math.floor(Number(dayIdx) || 0));
  const next = { ...p };
  if (p.ucDay === null || p.ucDay !== day) {
    next.ucDay = day;
    next.ucMask = 0;
  }
  if (spec.needsKey) {
    if (next.ucMask !== 7 || next.keys <= 0) return { progress: p, applied: false };
    next.keys -= 1;
    next.deepClears = Math.min(9999999, next.deepClears + 1);
  } else {
    const bit = 1 << (spec.floor - 1);
    if ((next.ucMask & bit) !== 0) return { progress: p, applied: false };
    if (spec.floor >= 2 && (next.ucMask & (1 << (spec.floor - 2))) === 0) return { progress: p, applied: false };
    next.ucMask |= bit;
  }
  next.clears = Math.min(9999999, next.clears + 1);
  return { progress: sanitizeSanctuarySiegeProgress(toSanctuarySiegeWire(next)), applied: true };
}
