/* ==========================================================================
   autoPolicy.js - Stage 12 (P12-1) 마나 순환 계약 + 조건부 스마트 오토 사냥 의사결정 엔진
   - DOM / Canvas / 네트워크 의존 0건 (Node Vitest·시뮬레이터·브라우저 공용 순수 모듈)
   - 이 모듈은 RPC·브로드캐스트를 직접 호출하지 않으며, 호출측(combat/entities)이
     기존 공격·시전 쿨다운 및 AUTO_POLICY.tickIntervalSec 게이트에 맞춰 결과만 실행한다.
   ========================================================================== */

// ---------------------------------------------------------------------------
// 1. 마나 순환 계약
// ---------------------------------------------------------------------------
export const MANA_POLICY = Object.freeze({
  // 최소 보존 MP 비율: 시전 후 MP가 기준선 미만이 되는 공격 스킬 자동 발동은 억제
  reserveRatio: 0.2,
  // 마을(안전지대) 회복: 초당 최대 MP의 14% (기존 규칙 유지)
  safeZoneRegenRatioPerSec: 0.14,
  // 필드 전투 중 회복: 초당 고정량 (기존 규칙 유지)
  fieldCombatRegenPerSec: Object.freeze({ default: 1.4, wizard: 3.2 }),
  // 필드 비전투 구간 회복 배율 (전투 이탈 후 회복 가속)
  fieldIdleRegenMult: 1.5
});

export function clampRatio(v, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(0.9, Math.max(0, n));
}

export function calcMpRegenPerSec({
  classId = 'knight',
  maxMp = 0,
  inSafeZone = false,
  inCombat = false
} = {}) {
  const cap = Math.max(0, Number(maxMp) || 0);
  if (inSafeZone) return cap * MANA_POLICY.safeZoneRegenRatioPerSec;
  const table = MANA_POLICY.fieldCombatRegenPerSec;
  const base = table[classId] ?? table.default;
  return inCombat ? base : base * MANA_POLICY.fieldIdleRegenMult;
}

export function applyMpRegen(mp, maxMp, perSec, dtSec) {
  const cap = Math.max(0, Number(maxMp) || 0);
  const next = (Number(mp) || 0) + Math.max(0, Number(perSec) || 0) * Math.max(0, Number(dtSec) || 0);
  return Math.min(cap, Math.max(0, next));
}

export function calcReserveMp(maxMp, reserveRatio = MANA_POLICY.reserveRatio) {
  return Math.ceil(Math.max(0, Number(maxMp) || 0) * clampRatio(reserveRatio, MANA_POLICY.reserveRatio));
}

/** 공격용 액티브 스킬 허용 여부: 시전 후에도 보존 MP 이상이어야 한다. */
export function canSpendAttackMp({ mp = 0, maxMp = 0, mpCost = 0, reserveRatio = MANA_POLICY.reserveRatio } = {}) {
  const reserveMp = calcReserveMp(maxMp, reserveRatio);
  const cur = Number(mp) || 0;
  const cost = Math.max(0, Number(mpCost) || 0);
  return {
    allowed: cur > reserveMp && cur - cost >= reserveMp,
    reserveMp,
    belowReserve: cur <= reserveMp
  };
}

// ---------------------------------------------------------------------------
// 2. 오토 의사결정 기본 임계치
// ---------------------------------------------------------------------------
export const AUTO_POLICY = Object.freeze({
  tickIntervalSec: 0.25, // 오토 의사결정 평가 최소 주기 (GCD 0.28s 와 동기)
  potionHpRatio: 0.7, // 설정값(autoPotionPct) 미지정 시 기본
  healSkillHpRatio: 0.6, // 광역 치유 발동 HP 상한
  stanceHpRatio: 0.7, // 반격 태세·그림자 회피 발동 HP 상한(교전 중일 때만)
  soulConvertSafeHpRatio: 0.6, // 영혼 전환은 HP가 이 비율 이상일 때만
  searchRadiusTiles: 14, // 탐색 반경
  engagedRadiusTiles: 8 // 교전 중인 적 우선 반경
});

export const SURVIVAL_SKILL_IDS = Object.freeze({
  mass_heal: 'heal',
  counter_stance: 'stance',
  shadow_evasion: 'stance'
});

export const AUTO_HALT_REASONS = Object.freeze({
  NONE: 'NONE',
  AUTO_OFF: 'AUTO_OFF',
  PLAYER_DEAD: 'PLAYER_DEAD',
  SAFE_ZONE: 'SAFE_ZONE',
  RETURNING: 'RETURNING'
});

export function isEngagedMonster(mob) {
  const s = String(mob?.aiState || '').toLowerCase();
  return (s === 'chase' || s === 'attack') && Number(mob?.hp) > 0;
}

// ---------------------------------------------------------------------------
// 3. 타겟 선정 (결정론)
// ---------------------------------------------------------------------------
export function selectAutoTarget({
  player,
  monsters = [],
  searchRadius = AUTO_POLICY.searchRadiusTiles,
  engagedRadius = AUTO_POLICY.engagedRadiusTiles,
  isExcluded = () => false
} = {}) {
  if (!player) return { target: null, reason: 'NONE' };
  const scored = [];
  for (const mob of monsters) {
    if (!mob || !(Number(mob.hp) > 0)) continue;
    const dist = Math.hypot(mob.x - player.x, mob.y - player.y);
    let score = dist;
    if (mob.tpl?.isBoss && player.level < 4 && dist > 4.5) score += 25;
    scored.push({ mob, dist, score, excluded: Boolean(isExcluded(mob)) });
  }
  const byScore = (a, b) =>
    a.score - b.score || String(a.mob.uid ?? '').localeCompare(String(b.mob.uid ?? ''));

  const pick = (list, reason) => {
    if (list.length === 0) return null;
    return { target: [...list].sort(byScore)[0].mob, reason };
  };

  const open = scored.filter((s) => !s.excluded);
  return (
    pick(open.filter((s) => isEngagedMonster(s.mob) && s.dist <= engagedRadius), 'ENGAGED') ||
    pick(open.filter((s) => s.dist <= searchRadius), 'NEAREST_IN_RADIUS') ||
    // 데드락 방지: 반경 밖이거나 전부 제외 상태여도 가장 가까운 적으로 계속 진행
    pick(open, 'FALLBACK_NEAREST') ||
    pick(scored, 'FALLBACK_EXCLUDED') || { target: null, reason: 'NONE' }
  );
}

// ---------------------------------------------------------------------------
// 4. 우선순위 의사결정
// ---------------------------------------------------------------------------
/**
 * 입력 스냅샷으로 이번 틱의 행동 계획을 산출한다.
 * 우선순위: 1) 생존(물약·치유·태세) 2) 마나 순환(영혼 전환) 3) 지속 버프/소모품 4) 주력 공격기 → 평타 폴백
 * 반환: { halted, haltReason, consumables: [...], skill: {slot,id,priority,category}|null, attackMode, reserve }
 */
export function decideAutoActions(snap = {}) {
  const {
    autoHunt = true, hp = 0, maxHp = 1, mp = 0, maxMp = 0,
    inSafeZone = false, returning = false,
    settings = {}, cooldowns = {}, stock = {}, buffs = {},
    primary = null, secondary = null,
    engagedCount = 0, hasTarget = false
  } = snap;
  // [P12-2] 사용자 설정: 보존 MP 비율·공격/생존 스킬 개별 ON/OFF (레거시 autoUseSkill 하위 호환)
  const reserveRatio = Number.isFinite(Number(snap.reserveRatio))
    ? Number(snap.reserveRatio)
    : Number.isFinite(Number(settings.mpReservePct))
      ? Number(settings.mpReservePct) / 100
      : MANA_POLICY.reserveRatio;
  const legacySkillOn = settings.autoUseSkill !== false;
  const attackSkillOn = typeof settings.autoAttackSkill === 'boolean' ? settings.autoAttackSkill : legacySkillOn;
  const survivalSkillOn = typeof settings.autoSurvivalSkill === 'boolean' ? settings.autoSurvivalSkill : legacySkillOn;

  const base = { consumables: [], skill: null, attackMode: 'none' };
  const reserveMp = calcReserveMp(maxMp, reserveRatio);
  const reserve = { reserveMp, belowReserve: (Number(mp) || 0) <= reserveMp };

  if (!autoHunt) return { ...base, halted: true, haltReason: AUTO_HALT_REASONS.AUTO_OFF, reserve };
  if (!(Number(hp) > 0)) return { ...base, halted: true, haltReason: AUTO_HALT_REASONS.PLAYER_DEAD, reserve };
  if (inSafeZone) return { ...base, halted: true, haltReason: AUTO_HALT_REASONS.SAFE_ZONE, reserve };
  if (returning) return { ...base, halted: true, haltReason: AUTO_HALT_REASONS.RETURNING, reserve };

  const hpRatio = Math.max(0, Number(hp) / Math.max(1, Number(maxHp)));
  const consumables = [];
  const gcdReady = !((cooldowns.gcd || 0) > 0);
  let skill = null;

  // 1) 생존 최우선 — 회복 물약
  const potionPct = Number.isFinite(Number(settings.autoPotionPct))
    ? Number(settings.autoPotionPct) / 100
    : AUTO_POLICY.potionHpRatio;
  if (hpRatio <= potionPct && !((cooldowns.potion || 0) > 0)) {
    if ((stock.red_potion || 0) > 0) consumables.push({ id: 'red_potion', priority: 1 });
    else if ((stock.conc_potion || 0) > 0) consumables.push({ id: 'conc_potion', priority: 1 });
  }

  const secReady =
    Boolean(secondary) && !((cooldowns.secondary || 0) > 0) && gcdReady && survivalSkillOn;
  const secCategory = secondary ? SURVIVAL_SKILL_IDS[secondary.id] || null : null;

  // 1) 생존 최우선 — 광역 치유 / 반격 태세 / 그림자 회피 (생존기는 보존 MP와 무관, 순수 MP 보유만 확인)
  if (secReady && secCategory && (Number(mp) || 0) >= (Number(secondary.mpCost) || 0)) {
    if (secCategory === 'heal' && hpRatio < AUTO_POLICY.healSkillHpRatio) {
      skill = { slot: 'secondary', id: secondary.id, priority: 1, category: 'survival' };
    } else if (
      secCategory === 'stance' &&
      engagedCount >= 1 &&
      hpRatio <= AUTO_POLICY.stanceHpRatio &&
      !buffs.secondaryActive
    ) {
      skill = { slot: 'secondary', id: secondary.id, priority: 1, category: 'survival' };
    }
  }

  // 2) 마나 순환 — 영혼 전환: HP 안전 임계 이상 + 최소 생존 HP 가드 + MP 부족(주력기 불가)일 때만
  if (!skill && secReady && secondary?.id === 'soul_convert') {
    const hpCost = Number(secondary.hpCost) || 40;
    const minHp = Math.max(hpCost + 1, Number(secondary.minSurviveHp) || hpCost + 1);
    const primaryCost = Number(primary?.mpCost) || 0;
    const mpShort = !canSpendAttackMp({ mp, maxMp, mpCost: primaryCost, reserveRatio }).allowed;
    if (
      hpRatio >= AUTO_POLICY.soulConvertSafeHpRatio &&
      Number(hp) - hpCost >= minHp &&
      mpShort &&
      (Number(mp) || 0) < (Number(maxMp) || 0)
    ) {
      skill = { slot: 'secondary', id: 'soul_convert', priority: 2, category: 'mana_cycle' };
    }
  }

  // 3) 지속 버프 소모품 — 만료 + 재고 있음 + 토글 ON 일 때만 (중복 소모 금지)
  if ((buffs.hasteRemainSec || 0) <= 0 && settings.autoGreenPotion && (stock.haste_potion || 0) >= 1) {
    consumables.push({ id: 'haste_potion', priority: 3 });
  }
  if (
    (buffs.polymorphRemainSec || 0) <= 0 &&
    settings.autoPolymorph &&
    (stock.poly_scroll || 0) >= 1
  ) {
    consumables.push({ id: 'poly_scroll', priority: 3 });
  }

  // 4) 주력 공격기 — 보존 MP 이상 + 쿨다운 완료 + 타겟 존재
  if (!skill && hasTarget && gcdReady && attackSkillOn && primary) {
    const priReady = !((cooldowns.primary || 0) > 0);
    const guard = canSpendAttackMp({ mp, maxMp, mpCost: primary.mpCost, reserveRatio });
    if (priReady && guard.allowed) {
      skill = { slot: 'primary', id: primary.id, priority: 4, category: 'attack' };
    }
  }

  return {
    halted: false,
    haltReason: AUTO_HALT_REASONS.NONE,
    consumables,
    skill,
    // 스킬을 못 쓰는 모든 경우(MP 보존·쿨다운·GCD) 평타로 폴백 → 전투 루프 정지 없음
    attackMode: hasTarget ? (skill?.category === 'attack' ? 'skill' : 'normal') : 'none',
    reserve
  };
}

// ---------------------------------------------------------------------------
// 5. 틱 게이트 (프레임당 중복 평가·RPC/브로드캐스트 방지)
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 5-a. OLED 절전 화면 경량 경고 (번인 방지용 최소 정보)
// ---------------------------------------------------------------------------
export const POWER_SAVE_ALERT = Object.freeze({
  lowHpRatio: 0.3,
  lowMpRatio: 0.1,
  lowPotionStock: 0
});

export function resolveAutoAlerts({
  hp = 0,
  maxHp = 1,
  mp = 0,
  maxMp = 1,
  redPotion = 0,
  concPotion = 0,
  autoHunt = false
} = {}) {
  const alerts = [];
  const hpRatio = Math.max(0, (Number(hp) || 0) / Math.max(1, Number(maxHp) || 1));
  const mpRatio = Math.max(0, (Number(mp) || 0) / Math.max(1, Number(maxMp) || 1));
  if (hpRatio <= POWER_SAVE_ALERT.lowHpRatio) alerts.push({ code: 'LOW_HP', text: '⚠ 저체력' });
  if ((Number(redPotion) || 0) + (Number(concPotion) || 0) <= POWER_SAVE_ALERT.lowPotionStock) {
    alerts.push({ code: 'NO_POTION', text: '⚠ 물약 부족' });
  }
  if (autoHunt && mpRatio <= POWER_SAVE_ALERT.lowMpRatio) alerts.push({ code: 'LOW_MP', text: 'MP 회복 중' });
  return alerts;
}

export function createAutoTickGate(intervalSec = AUTO_POLICY.tickIntervalSec) {
  let nextAt = -Infinity;
  return {
    shouldRun(nowSec) {
      const now = Number(nowSec) || 0;
      if (now < nextAt - intervalSec * 4) nextAt = -Infinity; // 시간 역행(맵 전환 등) 자가 복구
      if (now >= nextAt) {
        nextAt = now + intervalSec;
        return true;
      }
      return false;
    },
    reset() {
      nextAt = -Infinity;
    }
  };
}
