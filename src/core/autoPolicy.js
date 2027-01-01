/* ==========================================================================
   autoPolicy.js - Stage 12 (P12-1) & Phase 3-1 (P-Skill-1)
   마나 순환 계약 + 14종 비대칭 스킬트리 조건부 스마트 오토 사냥 의사결정 엔진
   - DOM / Canvas / 네트워크 의존 0건 (Node Vitest·시뮬레이터·브라우저 공용 순수 모듈)
   - 이 모듈은 RPC·브로드캐스트를 직접 호출하지 않으며, 호출측(combat/entities)이
     기존 공격·시전 쿨다운 및 AUTO_POLICY.tickIntervalSec 게이트에 맞춰 결과만 실행한다.
   ========================================================================== */

import { MAX_LEVEL } from './levelCurve.js';
import {
  isTomeSkill,
  isSkillUnlocked,
  resolveManaBoltBasicReplacement
} from './combatContract.js';
import { isChaosAlignment } from './alignment.js';
import { isSafeZoneMap, resolvePreferredScrollId } from './movementScrolls.js';
import {
  SOUL_BOND_STONE_ID,
  evaluateAutoCompanionSummon
} from './companions.js';
import {
  HASTE_STAGE1_ITEM_ID,
  FORM_IMPRINT_SCROLL_ID,
  PREFERRED_FORM_AUTO_HIGHEST,
  resolveClassStage2HasteItemId,
  canUseHasteItem,
  resolveTacticalForm,
  normalizePreferredFormId
} from './tacticalForms.js';

export { evaluateAutoCompanionSummon };

export function evaluateAutoTempoBuffs({
  settings = {},
  classId = 'knight',
  level = 1,
  hp = 1,
  inSafeZone = false,
  buffs = {},
  stock = {}
} = {}) {
  const src = settings && typeof settings === 'object' ? settings : {};
  const bag = stock && typeof stock === 'object' ? stock : {};
  const bf = buffs && typeof buffs === 'object' ? buffs : {};
  const actions = [];

  if (!(Number(hp) > 0) || inSafeZone) {
    return {
      actions,
      stage1: { shouldConsume: false, waitingForStock: false, itemId: HASTE_STAGE1_ITEM_ID },
      stage2: { shouldConsume: false, waitingForStock: false, itemId: resolveClassStage2HasteItemId(classId) },
      tacticalForm: { shouldConsume: false, waitingForStock: false, itemId: FORM_IMPRINT_SCROLL_ID, targetFormId: null }
    };
  }

  const s1On = src.autoHasteStage1 === true;
  const s1Rem = Number(bf.hasteStage1RemainSec || 0);
  const s1Stock = Math.max(0, Math.floor(Number(bag[HASTE_STAGE1_ITEM_ID] || 0)));
  const s1Consume = Boolean(s1On && s1Rem <= 0 && s1Stock >= 1);
  if (s1Consume) {
    actions.push({
      id: HASTE_STAGE1_ITEM_ID,
      priority: 3,
      category: 'haste_stage1'
    });
  }

  const s2On = src.autoHasteStage2 === true;
  const s2ItemId = resolveClassStage2HasteItemId(classId);
  const s2Rem = Number(bf.hasteStage2RemainSec || 0);
  const s2Stock = s2ItemId ? Math.max(0, Math.floor(Number(bag[s2ItemId] || 0))) : 0;
  const s2Consume = Boolean(
    s2On && s2ItemId && canUseHasteItem(classId, s2ItemId) && s2Rem <= 0 && s2Stock >= 1
  );
  if (s2Consume) {
    actions.push({
      id: s2ItemId,
      priority: 3,
      category: 'haste_stage2'
    });
  }

  const formOn = src.autoTacticalForm === true;
  const formRem = Number(bf.tacticalFormRemainSec || 0);
  const imprintStock = Math.max(0, Math.floor(Number(bag[FORM_IMPRINT_SCROLL_ID] || 0)));
  const polyCompatStock = Math.max(0, Math.floor(Number(bag.poly_scroll || 0)));
  const formStock = imprintStock + polyCompatStock;
  const consumeFormItemId = imprintStock >= 1 ? FORM_IMPRINT_SCROLL_ID : 'poly_scroll';
  const preferredFormId = normalizePreferredFormId(
    src.preferredFormId ?? PREFERRED_FORM_AUTO_HIGHEST
  );
  const targetForm = resolveTacticalForm(level, preferredFormId);
  const formConsume = Boolean(formOn && formRem <= 0 && formStock >= 1 && targetForm);
  if (formConsume) {
    actions.push({
      id: consumeFormItemId,
      priority: 3,
      category: 'tactical_form',
      formId: targetForm.id,
      preferredFormId
    });
  }

  return {
    actions,
    stage1: {
      shouldConsume: s1Consume,
      waitingForStock: Boolean(s1On && s1Rem <= 0 && s1Stock <= 0),
      itemId: HASTE_STAGE1_ITEM_ID
    },
    stage2: {
      shouldConsume: s2Consume,
      waitingForStock: Boolean(s2On && s2ItemId && s2Rem <= 0 && s2Stock <= 0),
      itemId: s2ItemId
    },
    tacticalForm: {
      shouldConsume: formConsume,
      waitingForStock: Boolean(formOn && formRem <= 0 && formStock <= 0),
      itemId: formStock >= 1 ? consumeFormItemId : FORM_IMPRINT_SCROLL_ID,
      targetFormId: targetForm?.id || null
    }
  };
}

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
// 2. 오토 의사결정 기본 임계치 & 스킬별 설정 판정
// ---------------------------------------------------------------------------
export const AUTO_POLICY = Object.freeze({
  tickIntervalSec: 0.25, // 오토 의사결정 평가 최소 주기 (GCD 0.28s 와 동기)
  potionHpRatio: 0.7, // 설정값(autoPotionPct) 미지정 시 기본
  returnHpRatio: 0.25, // 위기 자동 귀환 기본 HP 상한 (25%)
  criticalReturnHpRatio: 0.15, // 물약 보유 중에도 즉시 긴급 귀환하는 치명적 저체력 상한 (15%)
  leapCooldownSec: 1.5, // 무작위 도약 서 재사용 대기시간 (1.5s)
  singleHealHpRatio: 0.72, // 중경상 생명 치유 발동 HP 상한
  healSkillHpRatio: 0.6, // 광역 치유 기본(단독 보유 시) 발동 HP 상한
  massHealUrgentHpRatio: 0.5, // 생명 치유와 병행 시 위급 광역 치유 발동 HP 상한
  stanceHpRatio: 0.7, // 반격 태세·그림자 회피·비상 마력 보호막 발동 HP 상한(교전 중일 때만)
  soulConvertSafeHpRatio: 0.6, // 영혼 전환은 HP가 이 비율 이상일 때만
  soulConvertMpRatio: 0.72, // 영혼 전환 발동 MP 비율 상한(또는 스킬 MP 부족 시)
  manaDrainSafeHpRatio: 0.5, // 마력 흡수(HP 소모)는 HP가 이 비율 이상일 때만
  manaDrainMpRatio: 0.72, // 마력 흡수 발동 MP 비율 상한(또는 스킬 MP 부족 시)
  searchRadiusTiles: 14, // 탐색 반경
  engagedRadiusTiles: 8 // 교전 중인 적 우선 반경
});

export const SURVIVAL_SKILL_IDS = Object.freeze({
  mass_heal: 'heal',
  single_heal: 'single_heal',
  counter_stance: 'stance',
  shadow_evasion: 'stance',
  mana_shield: 'shield',
  ironwall_roar: 'stance'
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

/** 스킬별 개별 autoEnabled 설정 + 공격/생존 상위 토글 결합 판정 */
export function isSkillAutoEnabled(skillId, roleGroup = 'attack', settings = {}) {
  const cleanId = String(skillId || '').trim();
  if (!cleanId) return false;
  const src = settings && typeof settings === 'object' ? settings : {};
  if (src.autoUseSkill === false) return false;

  const legacySkillOn = src.autoUseSkill !== false;
  const attackGroupOn =
    typeof src.autoAttackSkill === 'boolean' ? src.autoAttackSkill : legacySkillOn;
  const survivalGroupOn =
    typeof src.autoSurvivalSkill === 'boolean' ? src.autoSurvivalSkill : legacySkillOn;
  const groupOn =
    roleGroup === 'mana_cycle'
      ? attackGroupOn || survivalGroupOn
      : roleGroup === 'survival'
        ? survivalGroupOn
        : attackGroupOn;
  if (!groupOn) return false;

  const perSkillFlag =
    typeof src.skillAuto?.[cleanId] === 'boolean'
      ? src.skillAuto[cleanId]
      : typeof src.skills?.[cleanId]?.autoEnabled === 'boolean'
        ? src.skills[cleanId].autoEnabled
        : true;
  return perSkillFlag;
}

export function isBasicReplaceAutoEnabled(settings = {}) {
  const src = settings && typeof settings === 'object' ? settings : {};
  return Boolean(
    src.basicReplaceEnabled === true ||
      src.skillSettings?.mana_bolt?.basicReplaceEnabled === true
  );
}

// ---------------------------------------------------------------------------
// 3. 타겟 선정 (결정론 + 오픈필드 파티 협공 우선 / 비파티 선공 몹 스틸 방지)
// ---------------------------------------------------------------------------
export function classifyMonsterTargetRelation(
  mob,
  { selfActorId = '', partyMemberIds = null } = {}
) {
  if (!mob) return 'unclaimed';
  const selfId = String(selfActorId || '').trim();
  const partySet = new Set();
  if (partyMemberIds instanceof Set) {
    for (const id of partyMemberIds) {
      const clean = String(id || '').trim();
      if (clean && clean !== selfId) partySet.add(clean);
    }
  } else if (Array.isArray(partyMemberIds)) {
    for (const id of partyMemberIds) {
      const clean = String(id || '').trim();
      if (clean && clean !== selfId) partySet.add(clean);
    }
  }

  const isBoss = Boolean(mob.tpl?.isBoss || mob.isBoss);
  const targetId = mob.targetActorId ? String(mob.targetActorId).trim() : '';
  const firstId = mob.firstAttackerId ? String(mob.firstAttackerId).trim() : '';
  const engaged = isEngagedMonster(mob) || Boolean(targetId) || Boolean(firstId && mob.provoked);

  if (engaged) {
    // 솔로/식별자 미지정, 나를 공격(타겟팅) 중인 몬스터, 또는 내가 선공해 타겟 미배정인 교전 몹
    if (!selfId || targetId === selfId || (!targetId && (!firstId || firstId === selfId))) {
      return 'self_engaged';
    }
    // 같은 파티원이 선공했거나 어그로를 잡고 교전 중인 몬스터 -> 협공 우선 허용
    if ((targetId && partySet.has(targetId)) || (firstId && partySet.has(firstId))) {
      return 'party_coop';
    }
    // 보스 몬스터는 오픈필드 공동 토벌 대상이므로 스틸 방지 후순위에서 제외
    if (isBoss) {
      return 'boss_shared';
    }
    // 파티원이 아닌 타 유저가 이미 선공·교전 중인 일반 몬스터 -> 후순위로 유예
    return 'claimed_other';
  }

  if (selfId && !isBoss && firstId && firstId !== selfId && !partySet.has(firstId)) {
    return 'claimed_other';
  }
  return 'unclaimed';
}

/**
 * [Phase C5] 오토 사냥 비선공 가드:
 * - 플레이어 엔티티(특히 질서/고결한 질서/중립 비적대 모험가 포함 모든 플레이어)를 오토가 먼저 선공하지 않도록 원천 차단
 * - 방치 사냥 중 의도치 않은 혼돈 전환(PK)을 방지한다.
 */
export function isPlayerLikeEntity(entity) {
  if (!entity || typeof entity !== 'object') return false;
  if (entity.isPlayer === true || entity.isRemotePlayer === true) return true;
  if (entity.kind === 'player' || entity.entityType === 'player') return true;
  if (
    (typeof entity.character_id === 'string' && entity.character_id.length > 0) ||
    (typeof entity.classId === 'string' && !entity.tpl && !entity.monsterId)
  ) {
    return true;
  }
  return false;
}

export function evaluateAutoPvpFirstStrikeGuard(target) {
  if (!target || typeof target !== 'object') {
    return { allowed: false, reason: 'INVALID_TARGET' };
  }
  if (isPlayerLikeEntity(target)) {
    const rawAlign = target.alignment ?? target.alignmentScore ?? target.align ?? 500;
    const isChaos = isChaosAlignment(rawAlign);
    return {
      allowed: false,
      isPlayer: true,
      isNonHostilePlayer: !isChaos,
      reason: isChaos ? 'AUTO_PVP_FIRST_STRIKE_BLOCKED' : 'NON_HOSTILE_PLAYER_PROTECTED'
    };
  }
  return {
    allowed: true,
    isPlayer: false,
    isNonHostilePlayer: false,
    reason: null
  };
}

export function selectAutoTarget({
  player,
  monsters = [],
  searchRadius = AUTO_POLICY.searchRadiusTiles,
  engagedRadius = AUTO_POLICY.engagedRadiusTiles,
  isExcluded = () => false,
  selfActorId = '',
  partyMemberIds = null
} = {}) {
  if (!player) return { target: null, reason: 'NONE' };
  const selfId = String(selfActorId || '').trim();
  const scored = [];
  for (const mob of monsters) {
    if (!mob || !(Number(mob.hp) > 0)) continue;
    // 비선공 가드: 플레이어 엔티티가 혼입되더라도 오토 사냥 타겟에서 즉시 배제
    if (!evaluateAutoPvpFirstStrikeGuard(mob).allowed) continue;
    const dist = Math.hypot(mob.x - player.x, mob.y - player.y);
    let score = dist;
    if (mob.tpl?.isBoss && player.level < 4 && dist > 4.5) score += 25;
    const relation = classifyMonsterTargetRelation(mob, {
      selfActorId: selfId,
      partyMemberIds
    });
    scored.push({ mob, dist, score, relation, excluded: Boolean(isExcluded(mob)) });
  }
  const byScore = (a, b) =>
    a.score - b.score || String(a.mob.uid ?? '').localeCompare(String(b.mob.uid ?? ''));

  const pick = (list, reason) => {
    if (list.length === 0) return null;
    return { target: [...list].sort(byScore)[0].mob, reason };
  };

  const open = scored.filter((s) => !s.excluded);
  const nonClaimedOpen = open.filter((s) => s.relation !== 'claimed_other');

  return (
    pick(
      open.filter(
        (s) =>
          (s.relation === 'self_engaged' ||
            (s.relation === 'boss_shared' && isEngagedMonster(s.mob))) &&
          s.dist <= engagedRadius
      ),
      'ENGAGED'
    ) ||
    pick(
      open.filter((s) => s.relation === 'party_coop' && s.dist <= engagedRadius),
      'PARTY_COOP'
    ) ||
    pick(
      open.filter((s) => s.relation === 'party_coop' && s.dist <= searchRadius),
      'PARTY_COOP'
    ) ||
    pick(nonClaimedOpen.filter((s) => s.dist <= searchRadius), 'NEAREST_IN_RADIUS') ||
    pick(nonClaimedOpen, 'FALLBACK_NEAREST') ||
    // 맵 내 모든 몬스터가 타 유저 교전 중일 때만 데드락 방지용 최후 순위 폴백
    pick(
      open.filter((s) => s.relation === 'claimed_other'),
      'FALLBACK_CLAIMED_OTHER'
    ) ||
    pick(scored, 'FALLBACK_EXCLUDED') || { target: null, reason: 'NONE' }
  );
}

// ---------------------------------------------------------------------------
// 3-b. 위기 탈출(속삭임 귀환 서 · 무작위 도약 서) 순수 의사결정 헬퍼
// ---------------------------------------------------------------------------
function resolveAutoReturnRatioFromSettings(settings = {}) {
  const src = settings && typeof settings === 'object' ? settings : {};
  if (src.autoReturnHpPct !== undefined && typeof src.autoReturnHpPct !== 'boolean') {
    const raw = Number(src.autoReturnHpPct);
    if (Number.isFinite(raw)) {
      const pct = raw > 0 && raw <= 1 ? raw * 100 : raw;
      if (pct >= 15 && pct <= 45) {
        return (Math.round(pct / 5) * 5) / 100;
      }
    }
    return AUTO_POLICY.returnHpRatio;
  }
  if (src.autoReturnPct !== undefined && typeof src.autoReturnPct !== 'boolean') {
    const leg = Number(src.autoReturnPct);
    if (Number.isFinite(leg) && leg >= 0 && leg <= 50) {
      return leg / 100;
    }
  }
  return AUTO_POLICY.returnHpRatio;
}

export function evaluateAutoCrisisEscape({
  hp = 0,
  maxHp = 1,
  inSafeZone = false,
  returning = false,
  settings = {},
  cooldowns = {},
  stock = {},
  hasCastableSelfHeal = false
} = {}) {
  const src = settings && typeof settings === 'object' ? settings : {};
  const bag = stock && typeof stock === 'object' ? stock : {};
  const cds = cooldowns && typeof cooldowns === 'object' ? cooldowns : {};
  const hpRatio = Math.max(0, (Number(hp) || 0) / Math.max(1, Number(maxHp) || 1));
  const returnHpRatio = resolveAutoReturnRatioFromSettings(src);
  const criticalHpRatio = Math.min(returnHpRatio, AUTO_POLICY.criticalReturnHpRatio);

  if (inSafeZone || returning || !(Number(hp) > 0)) {
    return {
      shouldReturn: false,
      returnItemId: null,
      returnReason: null,
      shouldLeap: false,
      leapItemId: null,
      leapReason: null,
      hpRatio,
      returnHpRatio,
      criticalHpRatio
    };
  }

  const autoReturnEnabled =
    typeof src.autoReturnEnabled === 'boolean'
      ? src.autoReturnEnabled
      : src.autoReturnHpPct === undefined && Number(src.autoReturnPct) === 0
        ? false
        : true;
  const requireNoPotion =
    typeof src.autoReturnRequireNoPotion === 'boolean' ? src.autoReturnRequireNoPotion : true;
  const totalPotions =
    Math.max(0, Math.floor(Number(bag.red_potion) || 0)) +
    Math.max(0, Math.floor(Number(bag.conc_potion) || 0));
  const hasRecoveryMeans = totalPotions > 0 || Boolean(hasCastableSelfHeal);

  const returnItemId =
    (Number(bag.whisper_return_scroll) || 0) > 0
      ? 'whisper_return_scroll'
      : (Number(bag.return_scroll) || 0) > 0
        ? 'return_scroll'
        : null;

  let shouldReturn = false;
  let returnReason = null;
  if (autoReturnEnabled && returnItemId && returnHpRatio > 0) {
    if (hpRatio <= criticalHpRatio) {
      shouldReturn = true;
      returnReason = 'CRITICAL_HP';
    } else if (hpRatio <= returnHpRatio && (!requireNoPotion || !hasRecoveryMeans)) {
      shouldReturn = true;
      returnReason = requireNoPotion ? 'NO_POTION_LOW_HP' : 'LOW_HP_THRESHOLD';
    }
  }

  const autoLeapEnabled = src.autoLeapOnDanger === true;
  const leapCdRem = Math.max(0, Number(cds.leap ?? cds.leapScrollCd ?? 0) || 0);
  const leapItemId =
    (Number(bag.random_leap_scroll) || 0) > 0
      ? 'random_leap_scroll'
      : (Number(bag.teleport_scroll) || 0) > 0
        ? 'teleport_scroll'
        : null;
  let shouldLeap = false;
  let leapReason = null;
  if (autoLeapEnabled && !shouldReturn && leapCdRem <= 0 && leapItemId && returnHpRatio > 0) {
    const dangerThreshold = Math.max(returnHpRatio, AUTO_POLICY.returnHpRatio);
    if (hpRatio <= dangerThreshold) {
      shouldLeap = true;
      leapReason = !hasRecoveryMeans ? 'DANGER_NO_POTION' : 'DANGER_LOW_HP';
    }
  }

  return {
    shouldReturn,
    returnItemId,
    returnReason,
    shouldLeap,
    leapItemId,
    leapReason,
    hpRatio,
    returnHpRatio,
    criticalHpRatio
  };
}

/**
 * [Phase C3] 언데드 교전 시에만 발동하는 정화의 성수 순수 자동 복용 판정:
 * - 안전지대(whisper_isle 등) 발동 0건
 * - 비언데드(야수/골렘/마족/화염 단독/무타겟 등) 사냥터 발동 0건
 * - 이미 성수 버프가 활성(holyWaterRemainSec > 0) 중이면 중복 복용 0건
 */
export function evaluateAutoHolyWater({
  autoUseHolyWater = true,
  hp = 0,
  inSafeZone = false,
  holyWaterRemainSec = 0,
  holyWaterStock = 0,
  targetTags = null,
  engagedUndead = false
} = {}) {
  if (autoUseHolyWater === false) {
    return { shouldConsume: false, reason: 'TOGGLE_OFF', waitingForStock: false };
  }
  if (!(Number(hp) > 0)) {
    return { shouldConsume: false, reason: 'PLAYER_DEAD', waitingForStock: false };
  }
  if (inSafeZone) {
    return { shouldConsume: false, reason: 'SAFE_ZONE_BLOCKED', waitingForStock: false };
  }
  const hasUndeadTag =
    (Array.isArray(targetTags) &&
      targetTags.some((t) => typeof t === 'string' && t.trim().toLowerCase() === 'undead')) ||
    engagedUndead === true;
  if (!hasUndeadTag) {
    return { shouldConsume: false, reason: 'NOT_UNDEAD_TARGET', waitingForStock: false };
  }
  if (Number(holyWaterRemainSec) > 0) {
    return { shouldConsume: false, reason: 'BUFF_ACTIVE', waitingForStock: false };
  }
  const cleanStock = Math.max(0, Math.floor(Number(holyWaterStock) || 0));
  if (cleanStock < 1) {
    return { shouldConsume: false, reason: 'OUT_OF_STOCK', waitingForStock: true };
  }
  return { shouldConsume: true, reason: 'UNDEAD_ENGAGED', waitingForStock: false };
}

/**
 * [Phase C5] 오토 사냥 중 대인(PvP) 피습 대응 순수 의사결정 (movementScrolls.js 연동)
 * - pvpDefensePolicy:
 *   - "emergency_return" (기본값): 속삭임 귀환 서(또는 귀환 주문서) 보유 시 즉시 안전지대 귀환,
 *                                  미보유 시 무작위 도약 서 이탈 또는 정당방위 반격으로 폴백
 *   - "self_defense": 공격자에게 정당방위 반격
 *   - "ignore": 반격하지 않고 무시(혼돈 전환 원천 차단)
 */
export const VALID_PVP_DEFENSE_POLICIES = Object.freeze([
  'emergency_return',
  'self_defense',
  'ignore'
]);

export function evaluateAutoPvpDefenseResponse({
  autoHunt = false,
  hp = 0,
  killed = false,
  inSafeZone = false,
  mapId = '',
  attackerId = '',
  selfId = '',
  settings = {},
  consumables = {},
  cooldowns = {}
} = {}) {
  const cleanAttacker = String(attackerId || '').trim();
  const cleanSelf = String(selfId || '').trim();
  const rawPolicy =
    typeof settings?.pvpDefensePolicy === 'string' ? settings.pvpDefensePolicy.trim() : '';
  const policy = VALID_PVP_DEFENSE_POLICIES.includes(rawPolicy)
    ? rawPolicy
    : 'emergency_return';

  if (!autoHunt) {
    return { action: 'none', policy, scrollItemId: null, targetAttackerId: null, reason: 'AUTO_OFF' };
  }
  if (killed || !(Number(hp) > 0)) {
    return { action: 'none', policy, scrollItemId: null, targetAttackerId: null, reason: 'PLAYER_DEAD' };
  }
  if (inSafeZone || (mapId && isSafeZoneMap(mapId))) {
    return { action: 'none', policy, scrollItemId: null, targetAttackerId: null, reason: 'SAFE_ZONE' };
  }
  if (!cleanAttacker || (cleanSelf && cleanAttacker === cleanSelf)) {
    return { action: 'none', policy, scrollItemId: null, targetAttackerId: null, reason: 'INVALID_ATTACKER' };
  }

  if (policy === 'ignore') {
    return {
      action: 'ignore',
      policy,
      scrollItemId: null,
      targetAttackerId: null,
      reason: 'POLICY_IGNORE'
    };
  }

  if (policy === 'self_defense') {
    return {
      action: 'counter_attack',
      policy,
      scrollItemId: null,
      targetAttackerId: cleanAttacker,
      reason: 'POLICY_SELF_DEFENSE'
    };
  }

  // 기본값: emergency_return -> movementScrolls.js 의 속삭임 귀환 서 우선 탐색
  const preferredReturnId = resolvePreferredScrollId({ consumables, kind: 'return' });
  const returnScrollId =
    preferredReturnId && (Number(consumables?.[preferredReturnId]) || 0) > 0
      ? preferredReturnId
      : null;
  if (returnScrollId) {
    return {
      action: 'emergency_return',
      policy,
      scrollItemId: returnScrollId,
      targetAttackerId: cleanAttacker,
      reason: 'RETURN_SCROLL_AVAILABLE'
    };
  }

  // 귀환 서 미보유 시: 무작위 도약 서(쿨다운 완료 시) 이탈 -> 도약 서도 없으면 정당방위 반격 폴백
  const leapCd = Math.max(0, Number(cooldowns?.leap ?? cooldowns?.leapScrollCd ?? 0) || 0);
  const preferredLeapId =
    leapCd <= 0 ? resolvePreferredScrollId({ consumables, kind: 'leap' }) : null;
  const leapScrollId =
    preferredLeapId && (Number(consumables?.[preferredLeapId]) || 0) > 0
      ? preferredLeapId
      : null;
  if (leapScrollId) {
    return {
      action: 'evade_leap',
      policy,
      scrollItemId: leapScrollId,
      targetAttackerId: cleanAttacker,
      reason: 'FALLBACK_LEAP_EVADE'
    };
  }

  return {
    action: 'counter_attack',
    policy,
    scrollItemId: null,
    targetAttackerId: cleanAttacker,
    reason: 'FALLBACK_COUNTER_NO_SCROLL'
  };
}

// ---------------------------------------------------------------------------
// 4. 우선순위 의사결정 (14종 비대칭 스킬트리 + 평타 대체 마력 탄환 연동)
// ---------------------------------------------------------------------------
/**
 * 입력 스냅샷으로 이번 틱의 행동 계획을 산출한다.
 * 우선순위:
 *   1) 생존(물약 · 위급/다수 광역 치유 vs 중경상 생명 치유 · 반격 태세/그림자 회피/비상 마력 보호막)
 *   2) 마나 순환(영혼 전환 · 마력 흡수)
 *   3) 지속 자가 버프/소모품(가속 물약 · 변신 주문서 · 질풍의 활 · 마력 보호막 선제 갱신)
 *   4) 견제·주력 공격기(속박 화살 · 충격 스턴/삼연사/그림자 강타/유성 낙하) → 평타(또는 마력 탄환 치환) 폴백
 */
export function decideAutoActions(snap = {}) {
  const {
    autoHunt = true,
    hp = 0,
    maxHp = 1,
    mp = 0,
    maxMp = 0,
    inSafeZone = false,
    returning = false,
    settings = {},
    cooldowns = {},
    stock = {},
    buffs = {},
    primary = null,
    secondary = null,
    skills = null,
    engagedCount = 0,
    injuredAllyCount = 0,
    targetBindRemainSec = 0,
    hasTarget = false,
    enforceUnlockLevel = true,
    unlockedSkills = null
  } = snap;

  const hasExplicitLevel = snap.level !== undefined && snap.level !== null;
  const effLevel = hasExplicitLevel ? Math.max(1, Math.floor(Number(snap.level) || 1)) : MAX_LEVEL;
  const checkUnlock = Boolean(enforceUnlockLevel && hasExplicitLevel);
  const enforceTomeUnlock = Boolean(enforceUnlockLevel);

  const reserveRatio = Number.isFinite(Number(snap.reserveRatio))
    ? Number(snap.reserveRatio)
    : Number.isFinite(Number(settings.mpReservePct))
      ? Number(settings.mpReservePct) / 100
      : MANA_POLICY.reserveRatio;

  // 스킬 후보 풀 구성: skills 배열(14종 확장)과 기존 primary/secondary 슬롯 하위 호환 통합
  const skillById = new Map();
  const slotById = new Map();
  if (primary && primary.id) {
    skillById.set(primary.id, primary);
    slotById.set(primary.id, 'primary');
  }
  if (secondary && secondary.id) {
    skillById.set(secondary.id, secondary);
    slotById.set(secondary.id, 'secondary');
  }
  if (Array.isArray(skills)) {
    for (const sk of skills) {
      if (!sk || !sk.id) continue;
      skillById.set(sk.id, { ...(skillById.get(sk.id) || {}), ...sk });
      if (!slotById.has(sk.id)) slotById.set(sk.id, 'skill');
    }
  }

  const manaBoltDef = skillById.get('mana_bolt') || null;
  const basicReplace = resolveManaBoltBasicReplacement({
    skill: manaBoltDef,
    level: effLevel,
    mp,
    maxMp,
    settings,
    reserveRatio,
    enforceUnlockLevel: checkUnlock
  });

  const base = {
    consumables: [],
    skill: null,
    escapeAction: null,
    attackMode: 'none',
    basicAttackVariant: 'basic',
    basicReplace
  };
  const reserveMp = calcReserveMp(maxMp, reserveRatio);
  const reserve = { reserveMp, belowReserve: (Number(mp) || 0) <= reserveMp };

  if (!autoHunt) return { ...base, halted: true, haltReason: AUTO_HALT_REASONS.AUTO_OFF, reserve };
  if (!(Number(hp) > 0)) return { ...base, halted: true, haltReason: AUTO_HALT_REASONS.PLAYER_DEAD, reserve };
  if (inSafeZone) return { ...base, halted: true, haltReason: AUTO_HALT_REASONS.SAFE_ZONE, reserve };
  if (returning) return { ...base, halted: true, haltReason: AUTO_HALT_REASONS.RETURNING, reserve };

  const hpRatio = Math.max(0, Number(hp) / Math.max(1, Number(maxHp)));
  const mpCur = Math.max(0, Number(mp) || 0);
  const mpCap = Math.max(0, Number(maxMp) || 0);
  const mpRatio = mpCap > 0 ? mpCur / mpCap : 0;
  const consumables = [];
  const gcdReady = !((cooldowns.gcd || 0) > 0);
  let skill = null;

  const getCdRem = (skId) => {
    if (cooldowns.skills && cooldowns.skills[skId] !== undefined) {
      return Number(cooldowns.skills[skId]) || 0;
    }
    if (cooldowns[skId] !== undefined) {
      return Number(cooldowns[skId]) || 0;
    }
    const slot = slotById.get(skId);
    if (slot === 'primary') return Number(cooldowns.primary) || 0;
    if (slot === 'secondary') return Number(cooldowns.secondary) || 0;
    return 0;
  };

  const isUnlockedForSnap = (sk) => {
    if (!sk) return false;
    if (isTomeSkill(sk) && enforceTomeUnlock) {
      return isSkillUnlocked(sk, effLevel, { unlockedSkills });
    }
    return Boolean(!checkUnlock || isSkillUnlocked(sk, effLevel, { unlockedSkills }));
  };

  const canCastReady = (skId, roleGroup) => {
    const sk = skillById.get(skId);
    if (!sk || sk.isBasicReplace) return null;
    if (!isUnlockedForSnap(sk)) return null;
    if (!gcdReady || getCdRem(skId) > 0) return null;
    if (!isSkillAutoEnabled(skId, roleGroup, settings)) return null;
    return sk;
  };

  const makeSkillAction = (sk, priority, category) => ({
    slot: slotById.get(sk.id) || 'skill',
    id: sk.id,
    priority,
    category
  });

  // 1-0) 생존 최우선 — 위기 탈출 (속삭임 귀환 서 / 무작위 도약 서)
  const massSk = canCastReady('mass_heal', 'survival');
  const singleSk = canCastReady('single_heal', 'survival');
  const massAffordable = Boolean(massSk && mpCur >= (Number(massSk.mpCost) || 0));
  const singleAffordable = Boolean(singleSk && mpCur >= (Number(singleSk.mpCost) || 0));
  const legHealCand =
    secondary && SURVIVAL_SKILL_IDS[secondary.id] === 'heal' && secondary.id !== 'mass_heal'
      ? canCastReady(secondary.id, 'survival')
      : null;
  const legHealAffordable = Boolean(legHealCand && mpCur >= (Number(legHealCand.mpCost) || 0));
  const hasCastableSelfHeal = massAffordable || singleAffordable || legHealAffordable;

  const crisis = evaluateAutoCrisisEscape({
    hp,
    maxHp,
    inSafeZone,
    returning,
    settings,
    cooldowns,
    stock,
    hasCastableSelfHeal
  });

  if (crisis.shouldReturn) {
    return {
      halted: false,
      haltReason: AUTO_HALT_REASONS.NONE,
      consumables: [
        {
          id: crisis.returnItemId,
          priority: 0,
          category: 'crisis_return',
          reason: crisis.returnReason
        }
      ],
      skill: null,
      escapeAction: {
        type: 'return',
        itemId: crisis.returnItemId,
        reason: crisis.returnReason
      },
      attackMode: 'none',
      basicAttackVariant: 'basic',
      basicReplace,
      reserve
    };
  }

  let escapeAction = null;
  if (crisis.shouldLeap) {
    consumables.push({
      id: crisis.leapItemId,
      priority: 1,
      category: 'crisis_leap',
      reason: crisis.leapReason
    });
    escapeAction = {
      type: 'leap',
      itemId: crisis.leapItemId,
      reason: crisis.leapReason
    };
  }

  // 1) 생존 최우선 — 회복 물약
  const potionPct = Number.isFinite(Number(settings.autoPotionPct))
    ? Number(settings.autoPotionPct) / 100
    : AUTO_POLICY.potionHpRatio;
  if (hpRatio <= potionPct && !((cooldowns.potion || 0) > 0)) {
    if ((stock.red_potion || 0) > 0) consumables.push({ id: 'red_potion', priority: 1 });
    else if ((stock.conc_potion || 0) > 0) consumables.push({ id: 'conc_potion', priority: 1 });
  }

  // 1-a) 생존 최우선 — 치유 스킬 (위급/다수 부상 시 광역 치유 vs 중경상 시 저마나 생명 치유, 보존 MP 제한 없음)
  const singleAvailableInPool = Boolean(
    skillById.has('single_heal') &&
      isUnlockedForSnap(skillById.get('single_heal')) &&
      isSkillAutoEnabled('single_heal', 'survival', settings)
  );

  const urgentOrMultiInjured =
    hpRatio <= AUTO_POLICY.massHealUrgentHpRatio ||
    injuredAllyCount >= 2 ||
    (injuredAllyCount >= 1 && hpRatio <= AUTO_POLICY.healSkillHpRatio) ||
    (!singleAvailableInPool && hpRatio < AUTO_POLICY.healSkillHpRatio);

  if (urgentOrMultiInjured) {
    if (massAffordable) {
      skill = makeSkillAction(massSk, 1, 'survival');
    } else if (singleAffordable) {
      skill = makeSkillAction(singleSk, 1, 'survival');
    }
  } else if (hpRatio <= AUTO_POLICY.singleHealHpRatio || injuredAllyCount >= 1) {
    if (singleAffordable) {
      skill = makeSkillAction(singleSk, 1, 'survival');
    } else if (massAffordable && (hpRatio < AUTO_POLICY.healSkillHpRatio || injuredAllyCount >= 1)) {
      skill = makeSkillAction(massSk, 1, 'survival');
    }
  }

  // 레거시 커스텀 힐 보조기 호환 (mass_heal / single_heal 외 SURVIVAL_SKILL_IDS 확장 시)
  if (!skill && secondary && SURVIVAL_SKILL_IDS[secondary.id] === 'heal' && secondary.id !== 'mass_heal') {
    const legHeal = canCastReady(secondary.id, 'survival');
    if (legHeal && mpCur >= (Number(legHeal.mpCost) || 0) && hpRatio < AUTO_POLICY.healSkillHpRatio) {
      skill = makeSkillAction(legHeal, 1, 'survival');
    }
  }

  // 1-b) 생존 최우선 — 방어 태세·회피·비상 마력 보호막 (교전 중 + HP 임계 이하 + 버프 미적용, 보존 MP 무관)
  const isStanceBuffActive = (skId) => {
    if (skId === 'counter_stance') {
      return Boolean((buffs.counterStanceRemainSec || 0) > 0 || buffs.counterStanceActive || buffs.secondaryActive);
    }
    if (skId === 'shadow_evasion') {
      return Boolean((buffs.shadowEvasionRemainSec || 0) > 0 || buffs.shadowEvasionActive || buffs.secondaryActive);
    }
    if (skId === 'mana_shield') {
      return Boolean((buffs.manaShieldRemainSec || 0) > 0 || buffs.manaShieldActive);
    }
    if (skId === 'gale_bow') {
      return Boolean((buffs.galeBowRemainSec || 0) > 0 || buffs.galeBowActive);
    }
    if (skId === 'ironwall_roar') {
      return Boolean((buffs.ironwallRoarRemainSec || 0) > 0 || buffs.ironwallRoarActive);
    }
    if (skId === 'abyss_fang') {
      return Boolean((buffs.abyssFangRemainSec || 0) > 0 || buffs.abyssFangActive);
    }
    return Boolean(buffs.secondaryActive);
  };

  if (!skill && engagedCount >= 1 && hpRatio <= AUTO_POLICY.stanceHpRatio) {
    for (const stanceId of ['counter_stance', 'ironwall_roar', 'shadow_evasion', 'mana_shield']) {
      const stSk = canCastReady(stanceId, 'survival');
      if (stSk && !isStanceBuffActive(stanceId) && mpCur >= (Number(stSk.mpCost) || 0)) {
        skill = makeSkillAction(stSk, 1, 'survival');
        break;
      }
    }
  }

  // 2) 마나 순환 — 영혼 전환(요정 · HP 소모) & 마력 흡수(법사 · HP 소모)
  const primaryAttackRef =
    primary ||
    Array.from(skillById.values()).find(
      (s) => s && !s.isBasicReplace && (s.kind === 'attack' || Number(s.damageMult) > 0) && s.id !== 'mana_drain'
    ) ||
    null;
  const primaryCostRef = Number(primaryAttackRef?.mpCost) || 0;
  let maxPoolSkillMpCost = primaryCostRef;
  for (const candSk of skillById.values()) {
    if (!candSk || candSk.isBasicReplace || candSk.id === 'soul_convert' || candSk.id === 'mana_drain') {
      continue;
    }
    if (!isUnlockedForSnap(candSk)) continue;
    const candGroup = SURVIVAL_SKILL_IDS[candSk.id] ? 'survival' : 'attack';
    if (!isSkillAutoEnabled(candSk.id, candGroup, settings)) continue;
    const cCost = Number(candSk.mpCost) || 0;
    if (cCost > maxPoolSkillMpCost) maxPoolSkillMpCost = cCost;
  }
  const mpShortForPrimary = !canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: primaryCostRef, reserveRatio }).allowed;
  const mpShortForPoolSkill = !canSpendAttackMp({
    mp: mpCur,
    maxMp: mpCap,
    mpCost: maxPoolSkillMpCost,
    reserveRatio
  }).allowed;

  if (!skill) {
    const soulSk = canCastReady('soul_convert', 'mana_cycle');
    if (soulSk) {
      const hpCost = Number(soulSk.hpCost) || 40;
      const minHp = Math.max(hpCost + 1, Number(soulSk.minSurviveHp) || hpCost + 1);
      if (
        hpRatio >= AUTO_POLICY.soulConvertSafeHpRatio &&
        Number(hp) - hpCost >= minHp &&
        mpCur < mpCap &&
        (mpRatio <= AUTO_POLICY.soulConvertMpRatio || mpShortForPrimary || mpShortForPoolSkill)
      ) {
        skill = makeSkillAction(soulSk, 2, 'mana_cycle');
      }
    }
  }

  if (!skill && hasTarget) {
    const drainSk = canCastReady('mana_drain', 'mana_cycle');
    if (drainSk) {
      const drainHpCost = Math.max(0, Number(drainSk.hpCost) || 0);
      const drainMinHp =
        drainHpCost > 0
          ? Math.max(drainHpCost + 1, Number(drainSk.minSurviveHp) || drainHpCost + 1)
          : 0;
      const drainHpSafe =
        drainHpCost <= 0 ||
        (hpRatio >= AUTO_POLICY.manaDrainSafeHpRatio && Number(hp) - drainHpCost >= drainMinHp);
      if (
        drainHpSafe &&
        mpCur >= (Number(drainSk.mpCost) || 0) &&
        mpCur < mpCap &&
        (mpRatio <= AUTO_POLICY.manaDrainMpRatio || mpShortForPrimary || mpShortForPoolSkill)
      ) {
        skill = makeSkillAction(drainSk, 2, 'mana_cycle');
      }
    }
  }

  // 3) 지속 버프 소모품 & 선제 자가 버프 스킬(마력 보호막 · 질풍의 활) — 미적용 시 갱신 (중복 시전 금지)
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

  // [Phase C10] 1·2단 가속 비약 및 전술 형상 자동 도핑/재변신 (기본값 모두 false, 위기 귀환·물약보다 항상 후순위)
  const tempoAutoCheck = evaluateAutoTempoBuffs({
    settings,
    classId: snap.classId || primary?.classId || secondary?.classId || 'knight',
    level: snap.level || 1,
    hp,
    inSafeZone,
    buffs,
    stock
  });
  for (const act of tempoAutoCheck.actions) {
    consumables.push(act);
  }

  const resolvedTargetTags = Array.isArray(snap.targetTags)
    ? snap.targetTags
    : Array.isArray(snap.target?.tpl?.tags)
      ? snap.target.tpl.tags
      : Array.isArray(snap.target?.tags)
        ? snap.target.tags
        : null;
  const holyCheck = evaluateAutoHolyWater({
    autoUseHolyWater: settings.autoUseHolyWater !== false,
    hp,
    inSafeZone,
    holyWaterRemainSec: buffs.holyWaterRemainSec || 0,
    holyWaterStock: stock.holy_water || 0,
    targetTags: resolvedTargetTags,
    engagedUndead: Boolean(snap.engagedUndead)
  });
  if (holyCheck.shouldConsume) {
    consumables.push({
      id: 'holy_water',
      priority: 3,
      category: 'sanctify_undead',
      reason: holyCheck.reason
    });
  }

  // [Phase C6] 비안전지대 전용 동행체 자동 재소환 (속삭임 섬 안전지대 소모 0건)
  const companionSummonCheck = evaluateAutoCompanionSummon({
    autoSummonCompanion: settings.autoSummonCompanion !== false,
    inSafeZone,
    hp,
    activeCompanionId: snap.activeCompanionId ?? null,
    unlockedCompanions: snap.unlockedCompanions ?? [],
    summonRemainSec:
      snap.companionSummonRemainingSec ?? buffs.companionRemainSec ?? 0,
    soulBondStoneStock: stock[SOUL_BOND_STONE_ID] || 0
  });
  if (companionSummonCheck.shouldSummon) {
    consumables.push({
      id: SOUL_BOND_STONE_ID,
      priority: 3,
      category: 'companion_summon',
      companionId: companionSummonCheck.companionId,
      reason: companionSummonCheck.reason
    });
  }

  if (!skill && (hasTarget || engagedCount >= 1)) {
    const shieldSk = canCastReady('mana_shield', 'survival');
    if (
      shieldSk &&
      !isStanceBuffActive('mana_shield') &&
      canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: shieldSk.mpCost, reserveRatio }).allowed
    ) {
      skill = makeSkillAction(shieldSk, 3, 'buff');
    }
  }

  if (!skill && (hasTarget || engagedCount >= 1)) {
    const galeSk = canCastReady('gale_bow', 'attack');
    if (
      galeSk &&
      !isStanceBuffActive('gale_bow') &&
      canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: galeSk.mpCost, reserveRatio }).allowed
    ) {
      skill = makeSkillAction(galeSk, 3, 'buff');
    }
  }

  if (!skill && (hasTarget || engagedCount >= 1)) {
    const roarSk = canCastReady('ironwall_roar', 'survival');
    if (
      roarSk &&
      !isStanceBuffActive('ironwall_roar') &&
      canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: roarSk.mpCost, reserveRatio }).allowed
    ) {
      skill = makeSkillAction(roarSk, 3, 'buff');
    }
  }

  if (!skill && (hasTarget || engagedCount >= 1)) {
    const abyssSk = canCastReady('abyss_fang', 'attack');
    if (
      abyssSk &&
      !isStanceBuffActive('abyss_fang') &&
      canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: abyssSk.mpCost, reserveRatio }).allowed
    ) {
      skill = makeSkillAction(abyssSk, 3, 'buff');
    }
  }

  // 4) 견제·주력 공격기 — 보존 MP 이상 + 쿨다운 완료 + 타겟 존재
  if (!skill && hasTarget && gcdReady) {
    // 요정 속박 화살: 대상이 아직 속박/둔화 상태가 아닐 때 거리 유지용 선제 발동
    const bindSk = canCastReady('bind_arrow', 'attack');
    if (
      bindSk &&
      !(Number(targetBindRemainSec) > 0.4) &&
      canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: bindSk.mpCost, reserveRatio }).allowed
    ) {
      skill = makeSkillAction(bindSk, 4, 'attack');
    }
  }

  // 상위 각인서 공격기: 정령의 관통살(고계수 확정 명중) · 성광 심판(언데드 특효 또는 상위 폭발)
  if (!skill && hasTarget && gcdReady) {
    const targetHasUndead =
      Array.isArray(resolvedTargetTags) &&
      resolvedTargetTags.some((t) => typeof t === 'string' && t.trim().toLowerCase() === 'undead');
    if (targetHasUndead) {
      const holySk = canCastReady('holy_light_judgment', 'attack');
      if (
        holySk &&
        canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: holySk.mpCost, reserveRatio }).allowed
      ) {
        skill = makeSkillAction(holySk, 4, 'attack');
      }
    }
  }

  if (!skill && hasTarget && gcdReady) {
    const pierceSk = canCastReady('spirit_pierce_arrow', 'attack');
    if (
      pierceSk &&
      canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: pierceSk.mpCost, reserveRatio }).allowed
    ) {
      skill = makeSkillAction(pierceSk, 4, 'attack');
    }
  }

  if (!skill && hasTarget && gcdReady && primary) {
    const priSk = canCastReady(primary.id, 'attack');
    if (
      priSk &&
      canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: priSk.mpCost, reserveRatio }).allowed
    ) {
      skill = makeSkillAction(priSk, 4, 'attack');
    }
  }

  // primary가 미지정되었거나 잠금/쿨다운/OFF일 때 남은 공격형 스킬(성광 심판 포함) 순회 폴백
  if (!skill && hasTarget && gcdReady) {
    for (const cand of skillById.values()) {
      if (!cand || cand.isBasicReplace) continue;
      if (cand.id === primary?.id || cand.id === 'bind_arrow' || cand.id === 'mana_drain') continue;
      if (
        SURVIVAL_SKILL_IDS[cand.id] ||
        cand.id === 'soul_convert' ||
        cand.id === 'gale_bow' ||
        cand.id === 'abyss_fang'
      ) {
        continue;
      }
      if (!(Number(cand.damageMult) > 0)) continue;
      const atkSk = canCastReady(cand.id, 'attack');
      if (
        atkSk &&
        canSpendAttackMp({ mp: mpCur, maxMp: mpCap, mpCost: atkSk.mpCost, reserveRatio }).allowed
      ) {
        skill = makeSkillAction(atkSk, 4, 'attack');
        break;
      }
    }
  }

  return {
    halted: false,
    haltReason: AUTO_HALT_REASONS.NONE,
    consumables,
    skill,
    escapeAction,
    // 스킬을 못 쓰는 모든 경우(MP 보존·쿨다운·GCD) 평타(또는 마력 탄환 치환 평타)로 폴백 → 전투 루프 정지 없음
    attackMode: hasTarget ? (skill?.category === 'attack' ? 'skill' : 'normal') : 'none',
    basicAttackVariant: hasTarget && basicReplace.replaceWithManaBolt ? 'mana_bolt' : 'basic',
    basicReplace,
    reserve
  };
}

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
  autoHunt = false,
  emergencyReturn = null,
  autoSafeStandby = false,
  inSafeZone = false
} = {}) {
  const alerts = [];
  if (emergencyReturn || (autoSafeStandby && inSafeZone)) {
    const customText =
      typeof emergencyReturn === 'object' && typeof emergencyReturn?.summaryText === 'string'
        ? emergencyReturn.summaryText
        : '🛡 [긴급 귀환 완료 — 속삭임 섬 대기 중]';
    alerts.push({ code: 'EMERGENCY_RETURN', text: customText });
  }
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
