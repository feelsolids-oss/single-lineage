/* ==========================================================================
   progressionResultPopup.js - 장비 강화(안전강화 이후) & 고대 유물 각인 / 10-슬롯 장비 각성 결과 팝업 SSOT
   - DOM 비의존 순수 뷰모델·HTML 빌더 (브라우저 uiController.js 및 Node Vitest 공용)
   - 모달(#modalBackdrop) 위에 표시되는 고가시성 성공/실패 배너, 전후 단계(몇 강 / ★몇 성 / 몇 단계),
     상승 능력치 비교표, 가용 포인트(초과 경험치) 차감 내역 및 방사형 파티클·충격파 이펙트 제공
   ========================================================================== */

import {
  MAX_ENHANCE_LEVEL,
  ENHANCE_RULES,
  getEnchantBonus,
  calcEnchantPowerScore
} from '../core/rules.js';
import {
  MAX_RELIC_RANK,
  MAX_SLOT_AWAKEN_STAR,
  resolveSingleRelicBonus,
  resolveSlotAwakeningBonus
} from '../core/ancientRelicAwakening.js';
import { formatAffixedEquipName } from '../core/equipAffixes.js';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPct(val) {
  const pct = Number((Number(val || 0) * 100).toFixed(2));
  return `${pct}%`;
}

function buildBonusDiffRows(prevBonus = {}, nextBonus = {}, extraRows = []) {
  const rows = [];
  const pushIntDiff = (key, label, unit = '') => {
    const b = Math.round(Number(prevBonus?.[key] || 0));
    const a = Math.round(Number(nextBonus?.[key] || 0));
    if (a !== b || a > 0) {
      const diff = a - b;
      rows.push({
        label,
        beforeText: `+${b.toLocaleString()}${unit}`,
        afterText: `+${a.toLocaleString()}${unit}`,
        deltaText: diff > 0 ? `+${diff.toLocaleString()}${unit} 상승` : '유지',
        isGain: diff > 0
      });
    }
  };
  const pushPctDiff = (key, label, suffix = '%p', sign = '+') => {
    const b = Number(prevBonus?.[key] || 0);
    const a = Number(nextBonus?.[key] || 0);
    if (Math.abs(a - b) > 1e-6 || a > 0) {
      const diff = a - b;
      const bPct = Number((b * 100).toFixed(2));
      const aPct = Number((a * 100).toFixed(2));
      const dPct = Number((diff * 100).toFixed(2));
      rows.push({
        label,
        beforeText: `${sign}${bPct}${suffix.replace('p', '')}`,
        afterText: `${sign}${aPct}${suffix.replace('p', '')}`,
        deltaText: diff > 0 ? `${sign}${dPct}${suffix} 상승` : '유지',
        isGain: diff > 0
      });
    }
  };

  pushIntDiff('atk', '공격력');
  pushIntDiff('def', '방어력');
  pushIntDiff('bonusHp', '최대 HP');
  pushIntDiff('hp', '최대 HP');
  pushIntDiff('bonusMp', '최대 MP');
  pushPctDiff('critBonus', '치명타 확률', '%p', '+');
  pushPctDiff('hitBonus', '명중률', '%p', '+');
  pushPctDiff('undeadBonus', '언데드 추가 피해', '%', '+');
  pushIntDiff('mpRegenBonus', '초당 MP 회복');
  pushPctDiff('bossTelegraphReduction', '보스 예고 장판 감쇄', '%', '-');

  for (const ex of extraRows) {
    if (ex) rows.push(ex);
  }
  return rows;
}

/**
 * 안전강화 구간을 지나서부터(oldEnchant >= effectiveSafeEnhance, 또는 도약으로 안전강화를 돌파한 성공, 또는 모든 실패)
 * 장비 강화 결과 팝업을 띄울지 여부를 판정한다.
 */
export function shouldShowEnhanceResultPopup(enchantResult) {
  if (!enchantResult || enchantResult.ok !== true) return false;
  const fallbackSafe = enchantResult.equipCategory === 'weapon' ? 6 : 4;
  const safeMax = Number.isFinite(Number(enchantResult.effectiveSafeEnhance))
    ? Math.max(0, Math.floor(Number(enchantResult.effectiveSafeEnhance)))
    : fallbackSafe;
  const oldLv = Math.max(0, Math.floor(Number(enchantResult.oldEnchant) || 0));
  const newLv = Math.max(0, Math.floor(Number(enchantResult.newEnchant ?? oldLv)));

  if (enchantResult.result !== 'success') {
    return true;
  }
  return oldLv >= safeMax || newLv > safeMax;
}

/**
 * 장비 강화(안전강화 이후 성공 / 질주 보호 실패 / 도박 증발·불안정 소멸) 전용 결과 팝업 뷰모델 생성
 */
export function buildEnhanceResultPopupModel(enchantResult = {}, { template = null } = {}) {
  const res = enchantResult || {};
  const item = res.item || null;
  const equipCategory =
    res.equipCategory || item?.equipCategory || template?.equipCategory || 'weapon';
  const maxEnhance =
    Number(res.maxEnhance || template?.maxEnhance || item?.maxEnhance) || MAX_ENHANCE_LEVEL;
  const safeEnhance = Number.isFinite(Number(res.effectiveSafeEnhance))
    ? Math.max(0, Math.floor(Number(res.effectiveSafeEnhance)))
    : equipCategory === 'weapon'
      ? 6
      : 4;
  const oldLv = Math.max(0, Math.floor(Number(res.oldEnchant) || 0));
  const stepAttempt = res.useLeapScroll ? 2 : 1;
  const targetAttemptLv = Math.min(maxEnhance, oldLv + stepAttempt);
  const newLv =
    res.result === 'success'
      ? Math.max(0, Math.floor(Number(res.newEnchant ?? oldLv + (res.stepGain || 1))))
      : oldLv;
  const stepGain = Math.max(0, newLv - oldLv);

  const baseName =
    res.itemName ||
    item?.name ||
    template?.name ||
    String(res.lostName || '장비').replace(/^\+\d+\s*/, '');
  const affixId = item?.affixId ?? res.affixId ?? null;
  const displayName =
    res.result === 'vaporized'
      ? res.lostName || `+${oldLv} ${baseName}`
      : formatAffixedEquipName(baseName, affixId, newLv, {
          identified: item ? item.identified !== false : true
        });
  const iconKey =
    res.iconKey ||
    item?.iconType ||
    template?.iconType ||
    template?.sprite ||
    (equipCategory === 'weapon' ? 'sword' : 'armor');
  const rarity = res.rarity || item?.rarity || template?.rarity || 'common';
  const fee = Math.max(0, Math.floor(Number(res.fee) || 0));

  if (res.result === 'success') {
    const baseAtk = Math.floor(Number(template?.atk || item?.atk || 0));
    const baseDef = Math.floor(Number(template?.def || item?.def || 0));
    const baseHp = Math.floor(Number(template?.bonusHp || item?.bonusHp || 0));
    const beforeBonus = getEnchantBonus(
      { equipCategory, enchant: oldLv, maxEnhance },
      ENHANCE_RULES
    );
    const afterBonus = getEnchantBonus(
      { equipCategory, enchant: newLv, maxEnhance },
      ENHANCE_RULES
    );
    const prevPower = calcEnchantPowerScore(oldLv, maxEnhance, ENHANCE_RULES);
    const nextPower = calcEnchantPowerScore(newLv, maxEnhance, ENHANCE_RULES);
    const powerGain = Math.max(0, nextPower - prevPower);

    const statRows = [];
    const pushEquipStat = (label, baseVal, bAdd, aAdd) => {
      const bTot = baseVal + bAdd;
      const aTot = baseVal + aAdd;
      const gain = aTot - bTot;
      if (gain > 0 || aTot > 0) {
        statRows.push({
          label,
          beforeText: `${bTot.toLocaleString()}`,
          afterText: `${aTot.toLocaleString()}`,
          deltaText: gain > 0 ? `+${gain.toLocaleString()} 상승` : '유지',
          isGain: gain > 0
        });
      }
    };
    pushEquipStat('장비 공격력', baseAtk, beforeBonus.atk, afterBonus.atk);
    pushEquipStat('장비 방어력', baseDef, beforeBonus.def, afterBonus.def);
    pushEquipStat('장비 최대 HP', baseHp, beforeBonus.hp, afterBonus.hp);
    if (powerGain > 0) {
      statRows.push({
        label: '강화 전투력',
        beforeText: `+${prevPower.toLocaleString()}`,
        afterText: `+${nextPower.toLocaleString()}`,
        deltaText: `+${powerGain.toLocaleString()} 상승`,
        isGain: true
      });
    }

    const isLeap = Boolean(res.useLeapScroll && stepGain >= 2);
    const isBlessedJump = Boolean(res.isBlessed && stepGain >= 2);
    const isHighMilestone = newLv >= 10 || stepGain >= 2;
    const badgeText = isLeap
      ? `⚡ 비전 도약 +${stepGain}강 성공!`
      : isBlessedJump
        ? `🌟 축복 도약 +${stepGain}강 대성공!`
        : `✦ 안전강화(+${safeEnhance}) 돌파 강화 성공!`;

    return {
      kind: 'enhance',
      outcome: 'success',
      tone: isHighMilestone ? 'jackpot' : 'success',
      badgeText,
      headline: `+${newLv}강 강화 성공!`,
      itemTitle: displayName,
      iconKey,
      rarity,
      oldEnchant: oldLv,
      newEnchant: newLv,
      stepGain,
      safeEnhance,
      stageBeforeText: `+${oldLv}강`,
      stageAfterText: `+${newLv}강`,
      stageDeltaText: `+${stepGain}강 상승!`,
      starStripText: '',
      statRows,
      milestoneBanner: newLv >= 10 ? `👑 고강화 질주 구간(+${newLv}강) 도달!` : '',
      subNotice: `강화 수수료 -${fee.toLocaleString()} 뎅${res.catalystUsed ? ` · 결속의 심연 결정 -${res.catalystUsed}개` : ''}`,
      pointsNotice: ''
    };
  }

  if (res.result === 'kept') {
    return {
      kind: 'enhance',
      outcome: 'fail_kept',
      tone: 'fail_kept',
      badgeText: '🛡 강화 실패 · 장비 및 단계 보호',
      headline: `+${targetAttemptLv}강 강화 실패 (+${oldLv}강 유지)`,
      itemTitle: displayName,
      iconKey,
      rarity,
      oldEnchant: oldLv,
      newEnchant: oldLv,
      stepGain: 0,
      safeEnhance,
      stageBeforeText: `+${oldLv}강`,
      stageAfterText: `+${oldLv}강 유지`,
      stageDeltaText: `+${targetAttemptLv}강 도전 실패`,
      starStripText: '',
      statRows: [],
      milestoneBanner: '',
      subNotice: `질주 구간 파괴 보호가 발동되어 장비 소멸 없이 [+${oldLv}강] 상태가 그대로 유지되었습니다. (수수료 -${fee.toLocaleString()} 뎅)`,
      pointsNotice: ''
    };
  }

  const isVolatile = Boolean(res.volatileDestroyed);
  const salvageName = res.salvageName || '심연 골편';
  const salvageQty = Math.max(1, Number(res.salvageQty) || 1);
  return {
    kind: 'enhance',
    outcome: 'fail_destroy',
    tone: 'fail_destroy',
    badgeText: isVolatile ? '💥 강화 실패 · 불안정 고대 무구 소멸' : '💠 강화 실패 · 장비 증발',
    headline: `+${targetAttemptLv}강 강화 실패 (장비 소멸)`,
    itemTitle: displayName,
    iconKey,
    rarity,
    oldEnchant: oldLv,
    newEnchant: 0,
    stepGain: 0,
    safeEnhance,
    stageBeforeText: `+${oldLv}강`,
    stageAfterText: '장비 소멸',
    stageDeltaText: `+${targetAttemptLv}강 도전 실패`,
    starStripText: '',
    statRows: [],
    milestoneBanner: '',
    subNotice: isVolatile
      ? `[${displayName}]이(가) 붉은 균열과 함께 소멸하고 [${salvageName}] +${salvageQty}개가 가방으로 환원되었습니다. (수수료 -${fee.toLocaleString()} 뎅)`
      : `안전 강화(+${safeEnhance}강) 이후 도박 구간 강화에 실패하여 [${displayName}]이(가) 푸른 빛을 내며 증발했습니다. (수수료 -${fee.toLocaleString()} 뎅)`,
    pointsNotice: ''
  };
}

/**
 * 10-슬롯 장비 각성(★1~★5성) 및 Lv.60 초과 경험치 고대 유물 각인(1~10단계) 결과 팝업 뷰모델 생성
 */
export function buildAwakeningResultPopupModel(
  actionResult = {},
  { kind = 'slot_awaken' } = {}
) {
  const res = actionResult || {};
  const isRelic = kind === 'relic_imprint';

  if (!res.ok) {
    return {
      kind,
      outcome: 'fail_blocked',
      tone: 'fail_kept',
      badgeText: isRelic ? '⚠ 고대 유물 각인 실패' : '⚠ 장비 슬롯 각성 실패',
      headline: isRelic ? '고대 유물 각인 불가' : '장비 슬롯 각성 불가',
      itemTitle: isRelic
        ? res.relicName || res.evaluation?.relicName || '고대 유물'
        : `${res.slotLabel || res.evaluation?.slotLabel || '장비'} 슬롯`,
      iconKey: res.iconKey || (isRelic ? 'ancient_dragon_relic' : 'ui_equipment'),
      rarity: 'legend',
      stageBeforeText: isRelic
        ? `${res.evaluation?.currentRank ?? 0}단계`
        : `★${res.evaluation?.currentStar ?? 0}성`,
      stageAfterText: '미변동',
      stageDeltaText: '조건 미충족',
      starStripText: '',
      statRows: [],
      milestoneBanner: '',
      subNotice:
        res.error ||
        res.evaluation?.reason ||
        '필요한 가용 포인트(초과 경험치), 착용 장비 강화 수치, 보스 재료 또는 뎅이 부족합니다.',
      pointsNotice: ''
    };
  }

  if (isRelic) {
    const newRank = Math.max(1, Math.min(MAX_RELIC_RANK, Math.floor(Number(res.newRank) || 1)));
    const prevRank = Math.max(0, Number.isFinite(Number(res.prevRank)) ? Math.floor(Number(res.prevRank)) : newRank - 1);
    const prevBonus = res.prevBonus || resolveSingleRelicBonus(res.relicId, prevRank);
    const nextBonus = res.nextBonus || resolveSingleRelicBonus(res.relicId, newRank);
    const statRows = buildBonusDiffRows(prevBonus, nextBonus, [
      {
        label: '유물 전투력',
        beforeText: `+${(prevRank * 35).toLocaleString()}`,
        afterText: `+${(newRank * 35).toLocaleString()}`,
        deltaText: '+35 상승',
        isGain: true
      }
    ]);
    const expCost = Math.max(0, Math.floor(Number(res.expCost) || 0));
    const availAfter = Math.max(
      0,
      Math.floor(
        Number(
          res.availableExpAfter ??
            (res.ancientRelic
              ? Math.max(0, Number(res.ancientRelic.earnedExp || 0) - Number(res.ancientRelic.spentExp || 0))
              : 0)
        )
      )
    );
    const ms = res.unlockedMilestone || null;

    return {
      kind: 'relic_imprint',
      outcome: 'success',
      tone: 'awaken_success',
      badgeText: '🔥 만렙 초과 경험치 · 고대 유물 각인 성공!',
      headline: `${newRank}단계 유물 각인 성공!`,
      itemTitle: res.relicName || '고대 유물',
      iconKey: res.iconKey || 'ancient_dragon_relic',
      rarity: 'legend',
      stageBeforeText: `${prevRank}단계`,
      stageAfterText: `${newRank}단계`,
      stageDeltaText: `+${newRank - prevRank}단계 상승!`,
      starStripText: '',
      statRows,
      milestoneBanner: ms
        ? `👑 공명 마일스톤 [${ms.title}] (${ms.requiredTotalRank}단계) 개방! (${ms.summary})`
        : '',
      subNotice: `전체 고대 유물 각인 합계: ${res.modifiers?.totalRelicRank ?? newRank} / 40단계`,
      pointsNotice:
        expCost > 0
          ? `🔥 가용 포인트 소모: -${expCost.toLocaleString()} EXP · 남은 가용 포인트: ${availAfter.toLocaleString()} EXP`
          : `🔥 남은 가용 포인트: ${availAfter.toLocaleString()} EXP`
    };
  }

  const newStar = Math.max(1, Math.min(MAX_SLOT_AWAKEN_STAR, Math.floor(Number(res.newStar) || 1)));
  const prevStar = Math.max(0, Number.isFinite(Number(res.prevStar)) ? Math.floor(Number(res.prevStar)) : newStar - 1);
  const prevBonus = res.prevBonus || resolveSlotAwakeningBonus(res.slot, prevStar);
  const nextBonus = res.nextBonus || resolveSlotAwakeningBonus(res.slot, newStar);
  const statRows = buildBonusDiffRows(prevBonus, nextBonus, [
    {
      label: '공명 전투력',
      beforeText: `+${(prevStar * 60).toLocaleString()}`,
      afterText: `+${(newStar * 60).toLocaleString()}`,
      deltaText: '+60 상승',
      isGain: true
    }
  ]);
  const starStripText = Array.from({ length: MAX_SLOT_AWAKEN_STAR }, (_, i) =>
    i < newStar ? '★' : '☆'
  ).join(' ');
  const slotLabel = res.slotLabel || '장비';
  const eqName = res.equippedItemName ? ` (${res.equippedItemName} 공명 중)` : '';

  return {
    kind: 'slot_awaken',
    outcome: 'success',
    tone: 'awaken_success',
    badgeText: '⚡ 10-슬롯 장비 각성 성공!',
    headline: `[${slotLabel}] ★${newStar}성 각성 성공!`,
    itemTitle: `${slotLabel} 슬롯${eqName}`,
    iconKey: res.iconKey || 'ui_equipment',
    rarity: 'legend',
    stageBeforeText: `★${prevStar}성`,
    stageAfterText: `★${newStar}성`,
    stageDeltaText: `+${newStar - prevStar}성 각성!`,
    starStripText,
    statRows,
    milestoneBanner:
      newStar >= MAX_SLOT_AWAKEN_STAR
        ? `👑 [${slotLabel}] 부위 최고 ★5성 초월 각성 달성!`
        : '',
    subNotice: `활성 공명 성급: ★${res.modifiers?.activeAwakenedStars ?? newStar} / ★50 (장비를 교체해도 슬롯 각성은 영구 유지됩니다)`,
    pointsNotice: ''
  };
}

/**
 * 모달 위에 띄우는 강화·각성·유물 각인 전용 결과 팝업 HTML (방사형 충격파 + 12개 스파크 이펙트 포함)
 */
export function buildProgressionResultPopupHtml(vm = {}) {
  const tone = escapeHtml(vm.tone || 'success');
  const sparksHtml = Array.from({ length: 12 }, (_, idx) => {
    const angleDeg = idx * 30;
    return `<span class="prog-fx-spark" style="--spark-angle:${angleDeg}deg;" aria-hidden="true"></span>`;
  }).join('');

  const statRowsHtml =
    Array.isArray(vm.statRows) && vm.statRows.length > 0
      ? `
        <div class="prog-stat-box" data-prog-stat-box="true">
          <div class="prog-stat-caption">상승한 능력치 상세</div>
          <div class="prog-stat-list">
            ${vm.statRows
              .map(
                (r) => `
                  <div class="prog-stat-row">
                    <span class="prog-stat-lbl">${escapeHtml(r.label)}</span>
                    <span class="prog-stat-vals">
                      <span class="prog-stat-before">${escapeHtml(r.beforeText)}</span>
                      <span class="prog-stat-arr" aria-hidden="true">➔</span>
                      <strong class="prog-stat-after">${escapeHtml(r.afterText)}</strong>
                      <span class="prog-stat-delta ${r.isGain ? 'is-gain' : ''}">(${escapeHtml(r.deltaText)})</span>
                    </span>
                  </div>
                `
              )
              .join('')}
          </div>
        </div>
      `
      : '';

  const starStripHtml = vm.starStripText
    ? `<div class="prog-star-strip" aria-label="각성 성급">${escapeHtml(vm.starStripText)}</div>`
    : '';

  const milestoneHtml = vm.milestoneBanner
    ? `<div class="prog-milestone-banner">${escapeHtml(vm.milestoneBanner)}</div>`
    : '';

  const pointsHtml = vm.pointsNotice
    ? `<div class="prog-points-banner">${escapeHtml(vm.pointsNotice)}</div>`
    : '';

  const subNoticeHtml = vm.subNotice
    ? `<p class="prog-sub-notice">${escapeHtml(vm.subNotice)}</p>`
    : '';

  return `
    <div
      class="prog-result-popup-card tone-${tone}"
      data-progression-result-popup="true"
      data-prog-outcome="${escapeHtml(vm.outcome || '')}"
      role="dialog"
      aria-modal="true"
      aria-label="${escapeHtml(vm.headline || '성장 결과')}"
    >
      <div class="prog-fx-stage" aria-hidden="true">
        <span class="prog-fx-ring ring-a"></span>
        <span class="prog-fx-ring ring-b"></span>
        ${sparksHtml}
      </div>

      <div class="prog-header">
        <span class="prog-badge tone-${tone}">${escapeHtml(vm.badgeText || '')}</span>
        <h3 class="prog-headline">${escapeHtml(vm.headline || '')}</h3>
      </div>

      <div class="prog-item-strip">
        <span
          class="prog-item-icon rarity-${escapeHtml(vm.rarity || 'common')}"
          data-prog-popup-icon="${escapeHtml(vm.iconKey || 'sword')}"
        ></span>
        <div class="prog-item-meta">
          <strong class="prog-item-title">${escapeHtml(vm.itemTitle || '')}</strong>
          ${starStripHtml}
        </div>
      </div>

      <div class="prog-stage-banner tone-${tone}">
        <div class="prog-stage-col">
          <span class="prog-stage-lbl">이전</span>
          <strong class="prog-stage-val is-before">${escapeHtml(vm.stageBeforeText || '')}</strong>
        </div>
        <span class="prog-stage-arrow" aria-hidden="true">➔</span>
        <div class="prog-stage-col">
          <span class="prog-stage-lbl">결과</span>
          <strong class="prog-stage-val is-after">${escapeHtml(vm.stageAfterText || '')}</strong>
        </div>
        <span class="prog-stage-delta-pill">${escapeHtml(vm.stageDeltaText || '')}</span>
      </div>

      ${milestoneHtml}
      ${statRowsHtml}
      ${pointsHtml}
      ${subNoticeHtml}

      <div class="prog-footer">
        <button type="button" class="btn-classic gold prog-confirm-btn" data-prog-popup-close="true">
          확인
        </button>
      </div>
    </div>
  `;
}
