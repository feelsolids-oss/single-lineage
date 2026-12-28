/* ==========================================================================
   enhanceView.js - G1-2 강화 3구간(안전/도박/질주 +10~+30) 순수 UI 포맷터·뷰모델
   - DOM 의존 0건 (브라우저 uiController.js 및 Node Vitest 공용)
   - 데이터 테이블(ENHANCE_RULES) 기반 성공 확률(%), 구간 배지, 공격력/방어력 상승치, +30 차단 상태 산출
   ========================================================================== */

import {
  MAX_ENHANCE_LEVEL,
  ENHANCE_TIERS,
  ENHANCE_RULES,
  getEnchantTierMeta,
  getEnchantChance,
  getEnchantBonus,
  evaluateEnchantCatalyst,
  calcEnchantFee,
  calcEnchantPowerScore
} from '../core/rules.js';

export const ENHANCE_TIER_LABELS = Object.freeze({
  [ENHANCE_TIERS.SAFE]: '안전 강화 (실패 없음)',
  [ENHANCE_TIERS.GAMBLE]: '도박 구간 (실패 시 장비 증발)',
  [ENHANCE_TIERS.SPRINT]: '질주 구간 (실패 시 장비·강화 유지, 주문서만 소모)',
  [ENHANCE_TIERS.MAX]: `최대 강화 도달(+${MAX_ENHANCE_LEVEL})`
});

export function formatEnhanceChancePct(chance) {
  const num = Number(chance);
  if (!Number.isFinite(num) || num <= 0) return '0%';
  const pct = Math.min(100, Math.max(0, num * 100));
  const rounded = Number(pct.toFixed(2));
  return `${rounded}%`;
}

export function getEnhanceTierBadgeInfo(tier, maxEnhance = MAX_ENHANCE_LEVEL) {
  const cap =
    Number.isFinite(Number(maxEnhance)) && Number(maxEnhance) > 0
      ? Math.floor(Number(maxEnhance))
      : MAX_ENHANCE_LEVEL;

  if (tier === ENHANCE_TIERS.MAX) {
    return {
      tier: ENHANCE_TIERS.MAX,
      badgeClass: 'max',
      textColor: '#9ca3af',
      label: `최대 강화 도달(+${cap})`
    };
  }
  if (tier === ENHANCE_TIERS.SAFE) {
    return {
      tier: ENHANCE_TIERS.SAFE,
      badgeClass: 'safe',
      textColor: '#4ade80',
      label: ENHANCE_TIER_LABELS[ENHANCE_TIERS.SAFE]
    };
  }
  if (tier === ENHANCE_TIERS.SPRINT) {
    return {
      tier: ENHANCE_TIERS.SPRINT,
      badgeClass: 'sprint',
      textColor: '#fbbf24',
      label: ENHANCE_TIER_LABELS[ENHANCE_TIERS.SPRINT]
    };
  }
  return {
    tier: ENHANCE_TIERS.GAMBLE,
    badgeClass: 'danger',
    textColor: '#f87171',
    label: ENHANCE_TIER_LABELS[ENHANCE_TIERS.GAMBLE]
  };
}

function formatDeltaRange(minVal, maxVal) {
  if (maxVal > minVal) return `+${minVal}~+${maxVal}`;
  return `+${minVal}`;
}

export function calcEnhanceNextStatDelta({
  equipCategory = 'weapon',
  currentEnchant = 0,
  isBlessed = false,
  maxEnhance = MAX_ENHANCE_LEVEL,
  rules = ENHANCE_RULES
} = {}) {
  const cat = equipCategory === 'weapon' ? 'weapon' : 'armor';
  const cap =
    Number.isFinite(Number(maxEnhance)) && Number(maxEnhance) > 0
      ? Math.floor(Number(maxEnhance))
      : rules?.maxEnhance || MAX_ENHANCE_LEVEL;
  const curLv = Math.max(0, Math.min(cap, Math.floor(Number(currentEnchant) || 0)));
  const minTarget = Math.min(cap, curLv + 1);
  const maxTarget = Math.min(cap, curLv + (isBlessed ? 3 : 1));

  const curBonus = getEnchantBonus({ equipCategory: cat, enchant: curLv, maxEnhance: cap }, rules);
  const minNextBonus = getEnchantBonus(
    { equipCategory: cat, enchant: minTarget, maxEnhance: cap },
    rules
  );
  const maxNextBonus = getEnchantBonus(
    { equipCategory: cat, enchant: maxTarget, maxEnhance: cap },
    rules
  );

  const atkDeltaMin = Math.max(0, minNextBonus.atk - curBonus.atk);
  const atkDeltaMax = Math.max(0, maxNextBonus.atk - curBonus.atk);
  const defDeltaMin = Math.max(0, minNextBonus.def - curBonus.def);
  const defDeltaMax = Math.max(0, maxNextBonus.def - curBonus.def);
  const hpDeltaMin = Math.max(0, minNextBonus.hp - curBonus.hp);
  const hpDeltaMax = Math.max(0, maxNextBonus.hp - curBonus.hp);
  const powerDeltaMin = Math.max(
    0,
    calcEnchantPowerScore(minTarget, cap, rules) - calcEnchantPowerScore(curLv, cap, rules)
  );
  const powerDeltaMax = Math.max(
    0,
    calcEnchantPowerScore(maxTarget, cap, rules) - calcEnchantPowerScore(curLv, cap, rules)
  );

  const primaryStatName = cat === 'weapon' ? '공격력' : '방어력';
  const primaryMin = cat === 'weapon' ? atkDeltaMin : defDeltaMin;
  const primaryMax = cat === 'weapon' ? atkDeltaMax : defDeltaMax;
  const primaryStatText =
    curLv >= cap ? '' : `${primaryStatName} ${formatDeltaRange(primaryMin, primaryMax)}`;

  const parts = [];
  if (primaryStatText) parts.push(primaryStatText);
  if (hpDeltaMax > 0) parts.push(`HP ${formatDeltaRange(hpDeltaMin, hpDeltaMax)}`);
  if (powerDeltaMax > 0) parts.push(`전투력 ${formatDeltaRange(powerDeltaMin, powerDeltaMax)}`);

  return {
    equipCategory: cat,
    curEnchant: curLv,
    minTarget,
    maxTarget,
    curBonus,
    minNextBonus,
    maxNextBonus,
    atkDeltaMin,
    atkDeltaMax,
    defDeltaMin,
    defDeltaMax,
    hpDeltaMin,
    hpDeltaMax,
    powerDeltaMin,
    powerDeltaMax,
    primaryStatName,
    primaryStatText,
    previewLine: parts.length > 0 ? `성공 시 ${parts.join(' · ')}` : ''
  };
}

export function buildEnhanceAttemptViewModel({
  item = null,
  template = null,
  isBlessed = false,
  scrollCount = 0,
  curBalance = 0,
  scrollName = '강화 두루마리',
  catalystCount = 0,
  catalystName = '결속의 심연 결정',
  useCatalyst = undefined,
  rules = ENHANCE_RULES
} = {}) {
  const cfg = rules || ENHANCE_RULES;
  const cleanScrollCnt = Math.max(0, Math.floor(Number(scrollCount) || 0));
  const cleanCur = Math.max(0, Math.floor(Number(curBalance) || 0));
  const cleanCatalystCnt = Math.max(0, Math.floor(Number(catalystCount) || 0));
  const cleanCatalystName =
    typeof catalystName === 'string' && catalystName.trim().length > 0
      ? catalystName.trim()
      : '결속의 심연 결정';

  if (!item) {
    return {
      hasTarget: false,
      curEnchant: 0,
      maxEnhance: cfg.maxEnhance,
      atCap: false,
      tier: null,
      badgeClass: 'safe',
      textColor: '#9aa6b5',
      tierLabel: '',
      chance: 0,
      chancePctText: '0%',
      targetRangeLabel: '',
      badgeText: '',
      statDelta: null,
      fee: 0,
      shortOfFee: false,
      catalystEnabled: Boolean(
        typeof useCatalyst === 'boolean' ? useCatalyst : cfg.catalyst?.enabled
      ),
      catalystItemId: cfg.catalyst?.catalystItemId || 'bound_abyss_crystal',
      catalystName: cleanCatalystName,
      requireCatalystFrom: cfg.catalyst?.requireCatalystFrom || 7,
      catalystRequired: false,
      requiredCatalystQty: 0,
      catalystCount: cleanCatalystCnt,
      shortOfCatalyst: false,
      catalystRatioText: '',
      catalystLineText: '',
      canAttempt: false,
      buttonLabel: '🔨 모루 위에서 강화 시도',
      disableReason: '강화할 대상 장비를 선택하세요.'
    };
  }

  const equipCategory =
    item.equipCategory === 'weapon' ||
    item.slot === 'weapon' ||
    template?.equipCategory === 'weapon'
      ? 'weapon'
      : 'armor';
  const curEnchant = Math.max(0, Math.floor(Number(item.enchant ?? item.enhance) || 0));
  const maxEnhance =
    Number(template?.maxEnhance ?? item.maxEnhance) || cfg.maxEnhance || MAX_ENHANCE_LEVEL;
  const meta = getEnchantTierMeta(equipCategory, curEnchant, maxEnhance, cfg);
  const atCap = meta.tier === ENHANCE_TIERS.MAX;
  const badgeInfo = getEnhanceTierBadgeInfo(meta.tier, maxEnhance);
  const chance = atCap
    ? 0
    : getEnchantChance(equipCategory, curEnchant, Boolean(isBlessed), maxEnhance, cfg);
  const chancePctText = formatEnhanceChancePct(chance);
  const statDelta = calcEnhanceNextStatDelta({
    equipCategory,
    currentEnchant: curEnchant,
    isBlessed: Boolean(isBlessed),
    maxEnhance,
    rules: cfg
  });
  const fee = atCap
    ? 0
    : calcEnchantFee(
        {
          grade: template?.grade || item.grade,
          rarity: template?.rarity || item.rarity,
          enchant: curEnchant
        },
        Boolean(isBlessed)
      );
  const shortOfFee = !atCap && cleanCur < fee;
  const catEval = evaluateEnchantCatalyst(
    {
      currentEnchant: curEnchant,
      maxEnhance,
      useCatalyst,
      catalystStock: cleanCatalystCnt
    },
    cfg
  );
  const catalystRequired = Boolean(!atCap && catEval.catalystRequired);
  const requiredCatalystQty = catalystRequired ? catEval.requiredQty : 0;
  const shortOfCatalyst = Boolean(catalystRequired && !catEval.allowed);
  const catalystRatioText = catalystRequired
    ? `${catEval.availableQty.toLocaleString()} / ${requiredCatalystQty.toLocaleString()}`
    : '';
  const catalystLineText = catalystRequired
    ? `${cleanCatalystName}: 보유 ${catEval.availableQty.toLocaleString()} / 필요 ${requiredCatalystQty.toLocaleString()}개`
    : '';

  const targetRangeLabel = atCap
    ? `+${maxEnhance} MAX`
    : Boolean(isBlessed) && statDelta.maxTarget > statDelta.minTarget
      ? `+${statDelta.minTarget}~+${statDelta.maxTarget} (축복 +1~+3 도약)`
      : `+${statDelta.minTarget} (${Boolean(isBlessed) ? '축복 상한 클램프' : '일반 +1 상승'})`;

  const badgeText = atCap
    ? `+${curEnchant} MAX | ${badgeInfo.label}`
    : `+${curEnchant} ➔ ${targetRangeLabel} | ${badgeInfo.label} · 성공 확률 ${chancePctText}`;

  let disableReason = '';
  if (atCap) {
    disableReason = `${badgeInfo.label} — 더 이상 강화할 수 없습니다.`;
  } else if (cleanScrollCnt <= 0) {
    disableReason = `[${scrollName}] 수량이 부족합니다. (잡화 상점 구매 가능)`;
  } else if (shortOfCatalyst) {
    disableReason = `+${catEval.requireCatalystFrom} 이상 강화에는 귀속 촉매 [${cleanCatalystName}]이(가) 부족합니다. (보유 ${catEval.availableQty.toLocaleString()} / 필요 ${requiredCatalystQty.toLocaleString()}개 · 지하 미궁 수급)`;
  } else if (shortOfFee) {
    disableReason = `강화 수수료 크로니아가 부족합니다. (필요: ${fee.toLocaleString()} / 부족: ${(fee - cleanCur).toLocaleString()} 크로니아)`;
  }

  const canAttempt = Boolean(
    !atCap && cleanScrollCnt > 0 && !shortOfCatalyst && !shortOfFee
  );
  const buttonLabel = atCap
    ? badgeInfo.label
    : `🔨 모루 위에서 강화 시도 (${fee.toLocaleString()} 크로니아)`;

  return {
    hasTarget: true,
    equipCategory,
    curEnchant,
    maxEnhance,
    atCap,
    tier: meta.tier,
    onFail: meta.onFail,
    badgeClass: badgeInfo.badgeClass,
    textColor: badgeInfo.textColor,
    tierLabel: badgeInfo.label,
    chance,
    chancePctText,
    targetRangeLabel,
    badgeText,
    statDelta,
    fee,
    shortOfFee,
    catalystEnabled: catEval.enabled,
    catalystItemId: catEval.catalystItemId,
    catalystName: cleanCatalystName,
    requireCatalystFrom: catEval.requireCatalystFrom,
    catalystRequired,
    requiredCatalystQty,
    catalystCount: catEval.availableQty,
    shortOfCatalyst,
    catalystRatioText,
    catalystLineText,
    canAttempt,
    buttonLabel,
    disableReason
  };
}
