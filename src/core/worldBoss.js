/* ==========================================================================
   worldBoss.js - [Phase C37] 4번 엔드컨텐츠: 월드 보스 '공허 침공' (서버 전체 공유 체력풀 · 2시간 강림 주기) 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 2시간(7,200초) UTC 결정론 강림 창(window)마다 4종 월드 보스가 순환 강림 (windowIdx % 4)
     * 서버 패킷·추가 폴링 0건으로 현재 보스·남은 시간을 클라이언트가 동일하게 산출
   - 강습(strike) 방식: 속삭임 섬 안전지대에서 출정 → 120초 자동 전투 → 누적 피해량을 서버 RPC로 정산
     * 창당 캐릭터별 강습 3회 (WORLD_BOSS_STRIKES_PER_WINDOW)
     * 강습 보스 체력바 400,000 (강습 1회 최대 피해 = 체력바 상한)
     * 서버는 전투력 기반 초당 피해 상한으로 피해량을 보정(위조 차단)
   - 서버 전체 공유 체력풀: 같은 월드(room_code) 영웅들의 창당 누적 피해 합계가 풀 체력에 도달하면 격파
   - 창 종료 후 2시간 이내 정산(격파 보너스 + 피해 순위 보너스)
   - 모든 수치는 SQL (20270102130000_phase_c37_world_boss_void_invasion.sql) 과 1:1 정수 일치
   ========================================================================== */

import { ABYSS_RIFT_MAP_ID } from './abyssRiftRaid.js';

/** 강습 전장은 기존 비열거형 인스턴스 아레나(`abyss_rift`)를 재사용한다. */
export const WORLD_BOSS_ARENA_MAP_ID = ABYSS_RIFT_MAP_ID;
export const WORLD_BOSS_NAME = '월드 보스 · 공허 침공';
export const WORLD_BOSS_MIN_LEVEL = 50;
export const WORLD_BOSS_BOSS_COUNT = 4;
export const WORLD_BOSS_WINDOW_SEC = 2 * 3600; // 7,200s (UTC 결정론 강림 창)
export const WORLD_BOSS_WINDOW_MS = WORLD_BOSS_WINDOW_SEC * 1000;
export const WORLD_BOSS_STRIKE_SEC = 120;
export const WORLD_BOSS_STRIKES_PER_WINDOW = 3;
export const WORLD_BOSS_STRIKE_HP = 400000;
export const WORLD_BOSS_MIN_VALID_STRIKE_MS = 3000;
export const WORLD_BOSS_MAX_VALID_STRIKE_MS = 128000;
/** 전투력 1당 초당 피해 상한(×10 정수 표현: 전투력 × 3 = DPS×10) 및 최저 상한 DPS×10 */
export const WORLD_BOSS_DPS_X10_PER_POWER = 3;
export const WORLD_BOSS_DPS_X10_FLOOR = 15000;
export const WORLD_BOSS_SETTLE_GRACE_WINDOWS = 1; // 종료된 창 직후 1개 창(2시간) 동안만 정산 수령 가능
export const WORLD_BOSS_MIN_CONTRIBUTION_PER_MILLE = 10; // 풀 체력의 1% 이상 기여해야 정산 보상 대상
export const WORLD_BOSS_RANKING_LIMIT = 10;

export const WORLD_BOSS_ENTRY_SAFE_MAPS = Object.freeze(new Set(['whisper_isle', 'village']));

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

/**
 * 4종 월드 보스 카탈로그 (강림 순서 = windowIdx % 4)
 * poolHp / defeatItems 는 SQL public.world_boss_pool_hp / api_world_boss_claim 과 1:1 일치
 */
export const WORLD_BOSSES = Object.freeze([
  Object.freeze({
    idx: 0,
    code: 'wb_ashen_calamity',
    badge: '강림 ①',
    color: '#f97316',
    name: '잿불의 재앙룡 벨카르',
    title: '재의 하늘을 불태우는 고룡',
    subtitle: '직선 광폭 브레스와 4중 분화구 폭격으로 전장을 불바다로 만드는 재앙의 고룡',
    baseMonsterId: 'ashen_archwyrm_velkor',
    level: 60,
    strikeHp: WORLD_BOSS_STRIKE_HP,
    poolHp: 1200000,
    atk: 1480,
    def: 420,
    speed: 2.9,
    attackRange: 2.4,
    attackInterval: 0.92,
    tags: Object.freeze(['fire', 'demon']),
    size: 'large',
    patterns: Object.freeze(
      [
        {
          id: 'wb0_calamity_breath',
          name: '재앙의 광폭 브레스',
          shape: 'line',
          anchor: 'self',
          width: 3.2,
          length: 8.6,
          windupSec: 1.1,
          cooldownSec: 7.4,
          damageMultiplier: 2.1,
          fxStyle: 'flame_breath'
        },
        {
          id: 'wb0_quad_eruption',
          name: '4중 잿불 분화구',
          shape: 'circle',
          anchor: 'target',
          radius: 2.5,
          multiCount: 4,
          multiSpreadRadius: 3.5,
          windupSec: 1.1,
          cooldownSec: 8.6,
          damageMultiplier: 2.05,
          fxStyle: 'volcanic_eruption'
        },
        {
          id: 'wb0_ash_shockwave',
          name: '잿빛 날개 충격파',
          shape: 'cone',
          anchor: 'self',
          radius: 4.4,
          angleDeg: 118,
          windupSec: 1.0,
          cooldownSec: 8.2,
          damageMultiplier: 2.0
        }
      ].map(freezePattern)
    ),
    defeatItems: freezeReward([
      { itemId: 'blessed_scroll', qty: 1 },
      { itemId: 'archwyrm_flame_heart', qty: 1 }
    ])
  }),
  Object.freeze({
    idx: 1,
    code: 'wb_void_necrolord',
    badge: '강림 ②',
    color: '#a855f7',
    name: '공허 사령술사 네크로스',
    title: '죽음을 수확하는 공허의 사제',
    subtitle: '다중 심판진과 직선 사령 광선으로 회피 동선을 끊어내는 공허의 사령술사',
    baseMonsterId: 'void_necromancer',
    level: 60,
    strikeHp: WORLD_BOSS_STRIKE_HP,
    poolHp: 1300000,
    atk: 1500,
    def: 410,
    speed: 2.85,
    attackRange: 4.8,
    attackInterval: 0.95,
    tags: Object.freeze(['undead', 'demon']),
    size: 'large',
    patterns: Object.freeze(
      [
        {
          id: 'wb1_soul_lance',
          name: '영혼 수확 광선',
          shape: 'line',
          anchor: 'self',
          width: 2.6,
          length: 9.2,
          windupSec: 1.05,
          cooldownSec: 7.0,
          damageMultiplier: 2.05,
          fxStyle: 'flame_breath'
        },
        {
          id: 'wb1_triple_judgment',
          name: '3중 공허 심판진',
          shape: 'circle',
          anchor: 'target',
          radius: 2.6,
          multiCount: 3,
          multiSpreadRadius: 3.3,
          windupSec: 1.08,
          cooldownSec: 8.0,
          damageMultiplier: 2.1,
          fxStyle: 'volcanic_eruption'
        },
        {
          id: 'wb1_grave_wave',
          name: '무덤 파동',
          shape: 'cone',
          anchor: 'self',
          radius: 4.2,
          angleDeg: 124,
          windupSec: 1.0,
          cooldownSec: 8.4,
          damageMultiplier: 2.0
        }
      ].map(freezePattern)
    ),
    defeatItems: freezeReward([
      { itemId: 'blessed_scroll', qty: 1 },
      { itemId: 'abyssal_bone_shard', qty: 4 }
    ])
  }),
  Object.freeze({
    idx: 2,
    code: 'wb_black_legion',
    badge: '강림 ③',
    color: '#38bdf8',
    name: '흑린 군단장 오브람',
    title: '검은 비늘 군단을 이끄는 파멸의 장군',
    subtitle: '광역 충격파와 중첩 분화구를 연쇄하는 정면 돌파형 군단 장군',
    baseMonsterId: 'black_scale_overlord',
    level: 60,
    strikeHp: WORLD_BOSS_STRIKE_HP,
    poolHp: 1400000,
    atk: 1520,
    def: 430,
    speed: 2.95,
    attackRange: 2.5,
    attackInterval: 0.9,
    tags: Object.freeze(['beast', 'fire']),
    size: 'large',
    patterns: Object.freeze(
      [
        {
          id: 'wb2_legion_cleave',
          name: '군단 대참격 충격파',
          shape: 'cone',
          anchor: 'self',
          radius: 4.6,
          angleDeg: 120,
          windupSec: 1.0,
          cooldownSec: 7.2,
          damageMultiplier: 2.1
        },
        {
          id: 'wb2_scale_barrage',
          name: '흑린 포격 분화구',
          shape: 'circle',
          anchor: 'target',
          radius: 2.4,
          multiCount: 4,
          multiSpreadRadius: 3.6,
          windupSec: 1.1,
          cooldownSec: 8.8,
          damageMultiplier: 2.05,
          fxStyle: 'volcanic_eruption'
        },
        {
          id: 'wb2_overlord_ray',
          name: '파멸 돌진광',
          shape: 'line',
          anchor: 'self',
          width: 3.0,
          length: 8.8,
          windupSec: 1.05,
          cooldownSec: 7.6,
          damageMultiplier: 2.0,
          fxStyle: 'flame_breath'
        }
      ].map(freezePattern)
    ),
    defeatItems: freezeReward([
      { itemId: 'blessed_scroll', qty: 1 },
      { itemId: 'black_wyrm_scale', qty: 3 }
    ])
  }),
  Object.freeze({
    idx: 3,
    code: 'wb_ossuary_regent',
    badge: '강림 ④',
    color: '#fbbf24',
    name: '백골 성채 집정관 모르가스',
    title: '뼈의 성채를 수호하는 영겁의 집정관',
    subtitle: '5중 대분화구와 초광역 충격파로 시험하는 최종 강림 월드 보스',
    baseMonsterId: 'ossuary_warden_morga',
    level: 60,
    strikeHp: WORLD_BOSS_STRIKE_HP,
    poolHp: 1500000,
    atk: 1560,
    def: 440,
    speed: 2.9,
    attackRange: 2.6,
    attackInterval: 0.9,
    tags: Object.freeze(['undead', 'construct']),
    size: 'large',
    patterns: Object.freeze(
      [
        {
          id: 'wb3_bone_beam',
          name: '영겁의 뼈 광선',
          shape: 'line',
          anchor: 'self',
          width: 3.2,
          length: 9.0,
          windupSec: 1.05,
          cooldownSec: 7.4,
          damageMultiplier: 2.1,
          fxStyle: 'flame_breath'
        },
        {
          id: 'wb3_quint_crater',
          name: '5중 뼈 분화구',
          shape: 'circle',
          anchor: 'target',
          radius: 2.3,
          multiCount: 5,
          multiSpreadRadius: 3.8,
          windupSec: 1.15,
          cooldownSec: 9.2,
          damageMultiplier: 2.05,
          fxStyle: 'volcanic_eruption'
        },
        {
          id: 'wb3_regent_shockwave',
          name: '집정관의 초광역 충격파',
          shape: 'cone',
          anchor: 'self',
          radius: 4.8,
          angleDeg: 130,
          windupSec: 1.02,
          cooldownSec: 8.6,
          damageMultiplier: 2.05
        }
      ].map(freezePattern)
    ),
    defeatItems: freezeReward([
      { itemId: 'blessed_scroll', qty: 1 },
      { itemId: 'abyssal_bone_shard', qty: 3 },
      { itemId: 'star_iron', qty: 3 }
    ])
  })
]);

/** 강습 1회 참여 보상 (서버 api_world_boss_strike 와 1:1 정수 일치) */
export const WORLD_BOSS_STRIKE_REWARD = Object.freeze({
  croniaPerMille: 120, // 피해량의 12.0%
  croniaMin: 2500,
  croniaMax: 60000,
  minRewardDamage: 1000,
  firstStrikeItems: freezeReward([{ itemId: 'bound_abyss_crystal', qty: 2, bound: true }]),
  heavyStrikeDamageHalfPct: 50, // 체력바 50% 이상 피해 시
  heavyStrikeItems: freezeReward([{ itemId: 'abyssal_bone_shard', qty: 1 }])
});

/** 창 종료 후 정산 보상 (서버 api_world_boss_claim 과 1:1 정수 일치) */
export const WORLD_BOSS_SETTLEMENT_REWARD = Object.freeze({
  defeatCronia: 120000,
  notDefeatedRankCroniaPct: 50,
  rankTiers: Object.freeze([
    Object.freeze({
      id: 'first',
      label: '피해 1위',
      minRank: 1,
      maxRank: 1,
      cronia: 300000,
      items: freezeReward([
        { itemId: 'arcane_leap_scroll', qty: 2 },
        { itemId: 'archwyrm_flame_heart', qty: 2 }
      ])
    }),
    Object.freeze({
      id: 'top3',
      label: '피해 2~3위',
      minRank: 2,
      maxRank: 3,
      cronia: 150000,
      items: freezeReward([{ itemId: 'archwyrm_flame_heart', qty: 1 }])
    }),
    Object.freeze({
      id: 'top10',
      label: '피해 4~10위',
      minRank: 4,
      maxRank: 10,
      cronia: 60000,
      items: freezeReward([{ itemId: 'black_wyrm_scale', qty: 2 }])
    })
  ])
});

export function getWorldBossSpec(bossIdx) {
  const n = Math.floor(Number(bossIdx));
  if (!Number.isFinite(n) || n < 0 || n >= WORLD_BOSS_BOSS_COUNT) return null;
  return WORLD_BOSSES[n] || null;
}

export function getWorldBossPoolHp(bossIdx) {
  return getWorldBossSpec(bossIdx)?.poolHp ?? WORLD_BOSSES[0].poolHp;
}

/**
 * 2시간 UTC 결정론 강림 창 산출 (SQL floor(extract(epoch from now()) / 7200) 과 1:1 일치)
 */
export function resolveWorldBossWindow(nowMs = Date.now()) {
  const safeMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const windowIdx = Math.max(0, Math.floor(safeMs / WORLD_BOSS_WINDOW_MS));
  const bossIdx = windowIdx % WORLD_BOSS_BOSS_COUNT;
  const startsAtMs = windowIdx * WORLD_BOSS_WINDOW_MS;
  const endsAtMs = (windowIdx + 1) * WORLD_BOSS_WINDOW_MS;
  return {
    windowIdx,
    windowId: `wb_${windowIdx}`,
    bossIdx,
    boss: WORLD_BOSSES[bossIdx],
    poolHp: WORLD_BOSSES[bossIdx].poolHp,
    startsAtMs,
    endsAtMs,
    elapsedSec: Math.max(0, Math.floor((safeMs - startsAtMs) / 1000)),
    remainingSec: Math.max(0, Math.ceil((endsAtMs - safeMs) / 1000))
  };
}

const MAX_WINDOW_IDX = 99999999;

function cleanWindowIdx(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(MAX_WINDOW_IDX, n);
}

function cleanInt(v, lo, hi) {
  const n = Math.floor(Number(v) || 0);
  return Math.max(lo, Math.min(hi, n));
}

/**
 * DB / 로컬 캐릭터의 world_boss JSONB 정규화 (SQL public.sanitize_world_boss_progress 와 1:1 일치)
 */
export function sanitizeWorldBossProgress(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const windowIdx = cleanWindowIdx(src.window_idx ?? src.windowIdx);
  const prevWindowIdx = cleanWindowIdx(src.prev_window_idx ?? src.prevWindowIdx);
  const damage = windowIdx === null ? 0 : cleanInt(src.damage, 0, 999999999);
  const strikes = windowIdx === null ? 0 : cleanInt(src.strikes, 0, 9);
  const settled = windowIdx === null ? false : src.settled === true;
  const prevDamage = prevWindowIdx === null ? 0 : cleanInt(src.prev_damage ?? src.prevDamage, 0, 999999999);
  const prevSettled =
    prevWindowIdx === null ? false : (src.prev_settled ?? src.prevSettled) === true;
  return {
    windowIdx,
    damage,
    strikes,
    settled,
    bestStrike: cleanInt(src.best_strike ?? src.bestStrike, 0, WORLD_BOSS_STRIKE_HP),
    prevWindowIdx,
    prevDamage,
    prevSettled,
    totalStrikes: cleanInt(src.total_strikes ?? src.totalStrikes, 0, 9999999),
    lifetimeDamage: cleanInt(src.lifetime_damage ?? src.lifetimeDamage, 0, 9000000000000),
    kills: cleanInt(src.kills, 0, 999999),
    topRanks: cleanInt(src.top_ranks ?? src.topRanks, 0, 999999)
  };
}

/** 특정 창 기준 내 누적 피해·강습 횟수 (현재 슬롯 → 이전 슬롯 순으로 조회) */
export function resolveWorldBossSlot(progress, windowIdx) {
  const p = sanitizeWorldBossProgress(progress);
  if (p.windowIdx !== null && p.windowIdx === windowIdx) {
    return { found: true, slot: 'cur', damage: p.damage, strikes: p.strikes, settled: p.settled };
  }
  if (p.prevWindowIdx !== null && p.prevWindowIdx === windowIdx) {
    return { found: true, slot: 'prev', damage: p.prevDamage, strikes: 0, settled: p.prevSettled };
  }
  return { found: false, slot: null, damage: 0, strikes: 0, settled: false };
}

export function resolveWorldBossStrikesLeft(progress, windowIdx) {
  const slot = resolveWorldBossSlot(progress, windowIdx);
  const used = slot.found && slot.slot === 'cur' ? slot.strikes : 0;
  return Math.max(0, WORLD_BOSS_STRIKES_PER_WINDOW - used);
}

/** 전투력·강습 시간 기반 피해 상한 (정수 산술, SQL 동일) */
export function computeWorldBossMaxStrikeDamage(powerScore = 0, elapsedMs = 0) {
  const power = Math.max(0, Math.floor(Number(powerScore) || 0));
  const ms = Math.max(0, Math.floor(Number(elapsedMs) || 0));
  const dpsX10 = Math.max(WORLD_BOSS_DPS_X10_FLOOR, power * WORLD_BOSS_DPS_X10_PER_POWER);
  return Math.min(WORLD_BOSS_STRIKE_HP, Math.floor((dpsX10 * ms) / 10000));
}

export function clampWorldBossStrikeDamage({ damage = 0, elapsedMs = 0, powerScore = 0 } = {}) {
  const raw = Math.max(0, Math.floor(Number(damage) || 0));
  const maxDamage = computeWorldBossMaxStrikeDamage(powerScore, elapsedMs);
  const clamped = raw > maxDamage;
  return { damage: Math.min(raw, maxDamage), maxDamage, clamped };
}

export function isWorldBossStrikeTimeValid(elapsedMs) {
  const ms = Math.floor(Number(elapsedMs) || 0);
  return ms >= WORLD_BOSS_MIN_VALID_STRIKE_MS && ms <= WORLD_BOSS_MAX_VALID_STRIKE_MS;
}

/**
 * 강습 1회 즉시 참여 보상 (SQL 정수 산술: (damage * 120) / 1000 → 하한/상한 보정)
 */
export function computeWorldBossStrikeReward({ damage = 0, isFirstStrikeOfWindow = false } = {}) {
  const cfg = WORLD_BOSS_STRIKE_REWARD;
  const dmg = Math.max(0, Math.floor(Number(damage) || 0));
  if (dmg < cfg.minRewardDamage) {
    return { cronia: 0, items: [] };
  }
  const cronia = Math.max(
    cfg.croniaMin,
    Math.min(cfg.croniaMax, Math.floor((dmg * cfg.croniaPerMille) / 1000))
  );
  const items = [];
  if (isFirstStrikeOfWindow) {
    for (const it of cfg.firstStrikeItems) items.push({ ...it });
  }
  if (dmg * 100 >= WORLD_BOSS_STRIKE_HP * cfg.heavyStrikeDamageHalfPct) {
    for (const it of cfg.heavyStrikeItems) items.push({ ...it });
  }
  return { cronia, items };
}

export function resolveWorldBossRankTier(rank) {
  const r = Math.floor(Number(rank) || 0);
  if (r < 1) return null;
  return (
    WORLD_BOSS_SETTLEMENT_REWARD.rankTiers.find((t) => r >= t.minRank && r <= t.maxRank) || null
  );
}

/**
 * 창 종료 후 정산 보상 계산 (SQL api_world_boss_claim 과 1:1 정수 일치)
 * - 기여도(풀 체력 1% 이상)가 부족하면 보상 0
 * - 격파 시: 격파 보너스 + 보스별 전리품 + 피해 순위 보너스(전액)
 * - 미격파 시: 피해 순위 뎅 보너스의 50% (아이템 없음)
 */
export function computeWorldBossSettlement({
  bossIdx = 0,
  defeated = false,
  rank = 0,
  damage = 0,
  poolHp = null
} = {}) {
  const boss = getWorldBossSpec(bossIdx) || WORLD_BOSSES[0];
  const pool = Math.max(1, Math.floor(Number(poolHp ?? boss.poolHp) || boss.poolHp));
  const dmg = Math.max(0, Math.floor(Number(damage) || 0));
  const eligible = dmg * 1000 >= pool * WORLD_BOSS_MIN_CONTRIBUTION_PER_MILLE && dmg > 0;
  const result = {
    eligible,
    defeated: Boolean(defeated),
    rank: Math.max(0, Math.floor(Number(rank) || 0)),
    cronia: 0,
    items: [],
    rankTierId: null
  };
  if (!eligible) return result;

  if (defeated) {
    result.cronia += WORLD_BOSS_SETTLEMENT_REWARD.defeatCronia;
    for (const it of boss.defeatItems) result.items.push({ ...it });
  }
  const tier = resolveWorldBossRankTier(result.rank);
  if (tier) {
    result.rankTierId = tier.id;
    if (defeated) {
      result.cronia += tier.cronia;
      for (const it of tier.items) result.items.push({ ...it });
    } else {
      result.cronia += Math.floor(
        (tier.cronia * WORLD_BOSS_SETTLEMENT_REWARD.notDefeatedRankCroniaPct) / 100
      );
    }
  }
  return result;
}

/** 정산 수령 가능 여부: 종료된 직전 창이며 미정산·미수령 상태 */
export function isWorldBossSettlementClaimable(progress, currentWindowIdx) {
  const target = Math.floor(Number(currentWindowIdx) || 0) - WORLD_BOSS_SETTLE_GRACE_WINDOWS;
  if (target < 0) return { claimable: false, windowIdx: null, slot: null, damage: 0 };
  const slot = resolveWorldBossSlot(progress, target);
  if (!slot.found || slot.settled || slot.damage <= 0) {
    return { claimable: false, windowIdx: target, slot: slot.slot, damage: slot.damage };
  }
  return { claimable: true, windowIdx: target, slot: slot.slot, damage: slot.damage };
}

export function isWorldBossSafeEntryMap(mapId, mapsById = null) {
  const clean = String(mapId || '').trim();
  if (!clean || clean === WORLD_BOSS_ARENA_MAP_ID || clean === 'proof_tower') return false;
  if (WORLD_BOSS_ENTRY_SAFE_MAPS.has(clean)) return true;
  const mapObj = mapsById && typeof mapsById === 'object' ? mapsById[clean] : null;
  return Boolean(
    mapObj && (mapObj.isSafeZone || mapObj.safe) && !mapObj.isAbyssRift && !mapObj.isProofTower
  );
}

/**
 * 월드 보스 강습 출정 가능 여부 사전 검증
 */
export function evaluateWorldBossEntry({
  player,
  actorState = null,
  mapsById = null,
  activeRun = null,
  activeProofTowerRun = null,
  activeAbyssRiftRun = null,
  progress = null,
  nowMs = Date.now()
} = {}) {
  if (!player) {
    return { ok: false, code: 'NO_PLAYER', msg: '캐릭터 정보를 불러오지 못했습니다.' };
  }
  if (activeRun && activeRun.active) {
    return { ok: false, code: 'ALREADY_IN_STRIKE', msg: '이미 월드 보스 강습을 진행 중입니다.' };
  }
  if (activeProofTowerRun && activeProofTowerRun.active) {
    return {
      ok: false,
      code: 'IN_PROOF_TOWER',
      msg: '증명의 탑 진행 중에는 월드 보스 강습에 출정할 수 없습니다.'
    };
  }
  if (activeAbyssRiftRun && activeAbyssRiftRun.active) {
    return {
      ok: false,
      code: 'IN_ABYSS_RIFT',
      msg: '심연의 균열 토벌 중에는 월드 보스 강습에 출정할 수 없습니다.'
    };
  }
  if (!(Number(player.hp) > 0)) {
    return { ok: false, code: 'PLAYER_DEAD', msg: '체력을 회복한 뒤 월드 보스 강습에 출정할 수 있습니다.' };
  }
  const lv = Math.max(1, Math.floor(Number(player.level) || 1));
  if (lv < WORLD_BOSS_MIN_LEVEL) {
    return {
      ok: false,
      code: 'LEVEL_TOO_LOW',
      msg: `월드 보스 강습은 Lv.${WORLD_BOSS_MIN_LEVEL} 이상 영웅부터 출정할 수 있습니다. (현재 Lv.${lv})`
    };
  }
  const shackleRem = Number(actorState?.sanctuaryShackleTimer || 0);
  if (shackleRem > 0) {
    return {
      ok: false,
      code: 'SANCTUARY_SHACKLED',
      msg: `성소 속박 제재 중(${Math.ceil(shackleRem)}초 남음)에는 월드 보스 강습에 출정할 수 없습니다.`
    };
  }
  if (!isWorldBossSafeEntryMap(player.mapId, mapsById)) {
    return {
      ok: false,
      code: 'NOT_IN_SAFE_TOWN',
      msg: '[속삭임 섬] 안전지대에서만 월드 보스 강습에 출정할 수 있습니다.'
    };
  }
  const win = resolveWorldBossWindow(nowMs);
  const left = resolveWorldBossStrikesLeft(progress ?? player.worldBoss ?? player.world_boss, win.windowIdx);
  if (left <= 0) {
    return {
      ok: false,
      code: 'STRIKES_EXHAUSTED',
      msg: `이번 강림 창의 강습 횟수(${WORLD_BOSS_STRIKES_PER_WINDOW}회)를 모두 사용했습니다. 다음 강림을 기다려 주세요.`
    };
  }
  return { ok: true, code: 'READY', window: win, boss: win.boss, strikesLeft: left };
}

/**
 * 강습 인스턴스 보스 스폰 명세 (체력바 = WORLD_BOSS_STRIKE_HP)
 */
export function buildWorldBossStrikeEntitySpec(bossOrIdx) {
  const boss =
    typeof bossOrIdx === 'object' && bossOrIdx ? bossOrIdx : getWorldBossSpec(bossOrIdx);
  if (!boss) return null;
  return {
    baseMonsterId: boss.baseMonsterId,
    name: boss.name,
    level: boss.level,
    hp: boss.strikeHp,
    maxHp: boss.strikeHp,
    atk: boss.atk,
    def: boss.def,
    speed: boss.speed,
    attackRange: boss.attackRange,
    attackInterval: boss.attackInterval,
    tags: [...boss.tags],
    size: boss.size,
    patterns: boss.patterns.map((p) => ({ ...p })),
    x: 17.0,
    y: 13.8,
    uid: `wb_boss_${boss.idx}`,
    slotId: 980 + boss.idx,
    isBoss: true,
    isRaidBoss: true,
    isMidBoss: false
  };
}

/** 강습 누적 피해량 산출 (체력바 총량 - 잔여 체력) */
export function measureWorldBossStrikeDamage(bossMob) {
  if (!bossMob) return 0;
  const maxHp = Math.max(1, Math.floor(Number(bossMob.maxHp) || WORLD_BOSS_STRIKE_HP));
  const hp = Math.max(0, Math.min(maxHp, Number(bossMob.hp) || 0));
  return Math.max(0, Math.min(WORLD_BOSS_STRIKE_HP, Math.floor(maxHp - hp)));
}

export function formatWorldBossDamage(n) {
  const v = Math.max(0, Math.floor(Number(n) || 0));
  if (v >= 100000000) return `${(v / 100000000).toFixed(2)}억`;
  if (v >= 10000) return `${(v / 10000).toFixed(1)}만`;
  return v.toLocaleString();
}

export function formatWorldBossRemaining(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}시간 ${String(m).padStart(2, '0')}분`;
  return `${m}분 ${String(s).padStart(2, '0')}초`;
}

/**
 * 강습 결과를 진행 상태에 반영하는 순수 함수 (오프라인·헤드리스 로컬 정산 및 단위 테스트용)
 * - 서버 api_world_boss_strike 와 동일하게 창 전환 시 현재 슬롯을 직전 슬롯으로 이월한다.
 * - 이월되는 직전 창이 종료 후 1개 창(2시간)을 초과했으면 정산 불가(settled=true)로 처리한다.
 */
export function applyWorldBossStrikeToProgress(progress, { damage = 0, windowIdx = 0 } = {}) {
  const p = sanitizeWorldBossProgress(progress);
  const win = Math.max(0, Math.floor(Number(windowIdx) || 0));
  const dmg = Math.max(0, Math.min(WORLD_BOSS_STRIKE_HP, Math.floor(Number(damage) || 0)));
  const next = { ...p };

  if (p.windowIdx === null || p.windowIdx !== win) {
    if (p.windowIdx !== null) {
      let prevSettled = p.settled;
      if (p.windowIdx < win - WORLD_BOSS_SETTLE_GRACE_WINDOWS) prevSettled = true;
      if (p.damage <= 0) prevSettled = true;
      next.prevWindowIdx = p.windowIdx;
      next.prevDamage = p.damage;
      next.prevSettled = prevSettled;
    }
    next.windowIdx = win;
    next.damage = 0;
    next.strikes = 0;
    next.settled = false;
  }

  const isFirstStrikeOfWindow = next.strikes === 0;
  next.damage = Math.min(999999999, next.damage + dmg);
  next.strikes = Math.min(9, next.strikes + 1);
  next.bestStrike = Math.max(next.bestStrike, dmg);
  next.totalStrikes = Math.min(9999999, next.totalStrikes + 1);
  next.lifetimeDamage = Math.min(9000000000000, next.lifetimeDamage + dmg);
  return { progress: sanitizeWorldBossProgress(toWorldBossWire(next)), isFirstStrikeOfWindow };
}

/** camelCase 진행 상태 → DB(JSONB) 스네이크 케이스 변환 */
export function toWorldBossWire(progress) {
  const p = sanitizeWorldBossProgress(progress);
  return {
    window_idx: p.windowIdx,
    damage: p.damage,
    strikes: p.strikes,
    settled: p.settled,
    best_strike: p.bestStrike,
    prev_window_idx: p.prevWindowIdx,
    prev_damage: p.prevDamage,
    prev_settled: p.prevSettled,
    total_strikes: p.totalStrikes,
    lifetime_damage: p.lifetimeDamage,
    kills: p.kills,
    top_ranks: p.topRanks
  };
}