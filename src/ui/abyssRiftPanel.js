/* ==========================================================================
   abyssRiftPanel.js - [Phase C35] 심연의 균열 토벌전 (4인 파티 협동 웨이브 · 보스 레이드) UI 컨트롤러
   - 다크 판타지 32색 팔레트 고가독성 모달 + 1초 타이머 깜빡임 없는 patchLiveValues 인플레이스 갱신
   - 탭 1 (⚔ 균열 토벌 출정 1~4티어):
     * 현재 파티 편성 인원(1~4인) · 적 체력 배율(1.00x~2.50x) · 협동 보상 배율(100%~155%) · 이종 직업 시너지 배지
     * 주간 정규 풀보상 잔여 횟수 (3/3회, 7일 UTC 에포크 리셋 카운트다운)
     * 1~4티어 카드, 3웨이브(선봉 → 결계 수호장 → 레이드 보스) 패턴 상세, 최초/주간/반복 보상 미리보기, [⚔ 토벌 출정]
   - 탭 2 (🏆 균열 토벌 랭킹): 월드 내 최고 토벌 티어 및 최단 토벌 시간 순위 (최대 20위, GM 제외)
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { mountPixelIconInElement } from '../gfx/uiAtlas.js';
import { MODAL_SPLIT_CLASSES } from './layoutMode.js';
import { MONSTER_TAG_LABELS } from '../core/rules.js';
import {
  ABYSS_RIFT_MAX_TIER,
  ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP,
  getAbyssRiftTierSpec,
  isAbyssRiftTierUnlocked,
  isAbyssRiftSafeEntryMap,
  scaleAbyssRiftItemQty,
  formatAbyssRiftDuration
} from '../core/abyssRiftRaid.js';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveItemIconKey(itemId) {
  const tpl = GameData.ITEMS?.[itemId] || GameData.EQUIP_TEMPLATES?.[itemId] || null;
  return tpl?.iconType || tpl?.sprite || 'star_iron';
}

function resolveItemName(itemId) {
  const tpl = GameData.ITEMS?.[itemId] || GameData.EQUIP_TEMPLATES?.[itemId] || null;
  return tpl?.name || itemId;
}

function formatRemainingWeekTime(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days}일 ${hours}시간`;
  if (hours > 0) return `${hours}시간 ${mins}분`;
  return `${Math.max(1, mins)}분`;
}

function formatPatternShapeLabel(shape) {
  if (shape === 'line') return '직선 광폭 브레스/광선';
  if (shape === 'cone') return '전방 부채꼴 충격파';
  return '원형 분화구 폭발';
}

export function createAbyssRiftPanelController({
  getState,
  getLayoutState,
  getAbyssRiftState,
  startRaid,
  fetchRankings,
  onCloseModal,
  onEnterSafeTown,
  onOpenPartyModal
} = {}) {
  let modeTab = 'tiers'; // 'tiers' | 'ranking'
  let selectedTier = 0;
  let actionBusy = false;
  let loadingRankings = false;
  let feedback = null; // { tone: 'ok' | 'warn' | 'err', text: string }
  let activeContainer = null;

  function openWithContext(ctxParam = null) {
    feedback = null;
    if (ctxParam === 'ranking' || ctxParam === 'tiers') {
      modeTab = ctxParam;
    } else if (
      Number.isInteger(Number(ctxParam)) &&
      Number(ctxParam) >= 1 &&
      Number(ctxParam) <= ABYSS_RIFT_MAX_TIER
    ) {
      modeTab = 'tiers';
      selectedTier = Math.floor(Number(ctxParam));
    } else {
      const ar = getAbyssRiftState?.();
      const highest = ar?.progress?.highestTier || 0;
      const lastTier = ar?.lastResult?.tier || 0;
      if (ar?.lastResult?.outcome === 'victory' && lastTier >= 1 && lastTier < ABYSS_RIFT_MAX_TIER) {
        selectedTier = Math.min(ABYSS_RIFT_MAX_TIER, lastTier + 1);
      } else if (ar?.lastResult?.outcome === 'defeat' && lastTier >= 1) {
        selectedTier = lastTier;
      } else {
        selectedTier = Math.min(ABYSS_RIFT_MAX_TIER, Math.max(1, highest + 1));
      }
    }
  }

  function close() {
    activeContainer = null;
    actionBusy = false;
    loadingRankings = false;
  }

  function isBusy() {
    return Boolean(actionBusy || loadingRankings);
  }

  function getLiveSignature() {
    const st = getState?.() || {};
    const ar = getAbyssRiftState?.() || {};
    const p = st.player;
    const prog = ar.progress || {};
    const ps = ar.partyScaling || {};
    return [
      modeTab,
      selectedTier,
      p?.level || 1,
      p?.mapId || '',
      prog.highestTier || 0,
      (prog.claimedTiers || []).join(','),
      prog.weeklyClears || 0,
      ps.partyCount || 1,
      ps.synergy?.signature || 'none',
      ar.lastResult?.atMs || 0,
      (ar.rankings || []).length
    ].join('|');
  }

  function patchLiveValues(container = activeContainer) {
    if (!container) return;
    const ar = getAbyssRiftState?.();
    if (!ar) return;
    const timerEl = container.querySelector('[data-arr-week-timer]');
    if (timerEl) {
      timerEl.textContent = `초기화까지 ${formatRemainingWeekTime(ar.weekClock?.remainingSec || 0)}`;
    }
  }

  async function refreshFromServer(container = activeContainer, { silent = false } = {}) {
    if (loadingRankings) return;
    loadingRankings = true;
    if (!silent && container && activeContainer === container && modeTab === 'ranking') {
      render(container);
    }
    try {
      await Promise.resolve(fetchRankings?.(20));
    } catch (_) {
      // storage/combat 레이어에서 오류 처리
    } finally {
      loadingRankings = false;
      if (container && activeContainer === container) {
        render(container);
      }
    }
  }

  function isSplitActive() {
    const layout = getLayoutState?.();
    if (!layout) return true;
    return layout.mode !== 'portrait';
  }

  function renderRewardChipHtml(itemId, qty, bound = false) {
    const name = resolveItemName(itemId);
    return `
      <span class="pt-reward-chip arr-reward-chip ${bound ? 'is-bound' : ''}">
        <span class="pt-reward-ico" data-arr-icon="${escapeHtml(itemId)}"></span>
        <span>${escapeHtml(name)} <strong>+${Number(qty || 1).toLocaleString()}</strong>${bound ? ' <em>[귀속]</em>' : ''}</span>
      </span>
    `;
  }

  function mountAllIcons(root) {
    if (!root) return;
    root.querySelectorAll('[data-arr-icon]').forEach((el) => {
      const itemId = el.getAttribute('data-arr-icon');
      if (!itemId) return;
      mountPixelIconInElement(el, resolveItemIconKey(itemId), 18);
    });
  }

  function buildTopBannerHtml(arState) {
    const prog = arState.progress || {
      highestTier: 0,
      bestHighestMs: null,
      weeklyClears: 0,
      weeklyRemainingFullRewards: ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP
    };
    const weekClock = arState.weekClock || { remainingSec: 0 };
    const ps = arState.partyScaling || {
      partyCount: 1,
      enemyHpMultiplier: 1.0,
      perMemberEffectiveHpLoad: 1.0,
      rewardBonusPct: 100,
      tankFloorRatio: 1,
      synergyLine: '파티 시너지 없음'
    };
    const lastRes = arState.lastResult;
    const remWeekly = Math.max(
      0,
      ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP - Number(prog.weeklyClears || 0)
    );

    let lastResultHtml = '';
    if (lastRes && lastRes.outcome === 'victory') {
      const nextTier = lastRes.tier < ABYSS_RIFT_MAX_TIER ? lastRes.tier + 1 : null;
      const rewParts = [`+${Number(lastRes.rewardCur || 0).toLocaleString()} 뎅`];
      for (const it of lastRes.rewardItems || []) {
        rewParts.push(`${resolveItemName(it.item_id || it.itemId)} +${it.qty}`);
      }
      const typeBadge =
        lastRes.rewardType === 'first_clear'
          ? '최초 토벌 보상'
          : lastRes.rewardType === 'weekly_full'
            ? '주간 정규 풀보상'
            : '반복 협동 보상';
      lastResultHtml = `
        <div class="pt-last-result-banner is-victory">
          <div class="pt-lrb-main">
            <strong>🌋 ${lastRes.tier}티어 균열 토벌 성공! (${escapeHtml(typeBadge)} · ${Number(lastRes.partyCount || 1)}인 ${Number(lastRes.bonusPct || 100)}%)</strong>
            <span>기록 <strong>${escapeHtml(formatAbyssRiftDuration(lastRes.clearMs))}</strong>${lastRes.isNewRecord ? ' <em>[최단 신기록]</em>' : ''} · 획득: ${escapeHtml(rewParts.join(' / '))}</span>
          </div>
          ${
            nextTier
              ? `<button type="button" class="btn-classic gold pt-btn-compact" data-arr-quick-start="${nextTier}">⚔ ${nextTier}티어 연속 출정</button>`
              : `<button type="button" class="btn-classic gold pt-btn-compact" data-arr-quick-start="${lastRes.tier}">🔄 ${lastRes.tier}티어 재출정</button>`
          }
        </div>
      `;
    } else if (lastRes && lastRes.outcome === 'defeat') {
      lastResultHtml = `
        <div class="pt-last-result-banner is-defeat">
          <div class="pt-lrb-main">
            <strong>🛡 ${lastRes.tier}티어 토벌 실패 (${escapeHtml(lastRes.reasonLabel || '시간 초과')})</strong>
            <span>웨이브 ${Number(lastRes.waveReached || 1)}/3 · 경과 ${escapeHtml(formatAbyssRiftDuration(lastRes.elapsedMs))}${lastRes.bossHpRemainPct > 0 ? ` · 보스 잔여 체력 ${lastRes.bossHpRemainPct}%` : ''} · 사망 페널티 0%</span>
          </div>
          <button type="button" class="btn-classic pt-btn-compact" data-arr-quick-start="${lastRes.tier}">🔄 ${lastRes.tier}티어 재출정</button>
        </div>
      `;
    }

    const feedbackHtml = feedback
      ? `<div class="pt-feedback-bar tone-${escapeHtml(feedback.tone)}">${escapeHtml(feedback.text)}</div>`
      : '';

    return `
      <div class="arr-summary-grid">
        <div class="pt-summary-metric arr-metric-card">
          <span class="pt-sm-lbl">내 최고 토벌 티어</span>
          <strong class="pt-sm-val">${prog.highestTier > 0 ? `${prog.highestTier} / ${ABYSS_RIFT_MAX_TIER}티어` : `미토벌 (0/${ABYSS_RIFT_MAX_TIER})`}</strong>
          <span class="pt-sm-sub">${prog.bestHighestMs ? `최고 티어 기록 ${formatAbyssRiftDuration(prog.bestHighestMs)}` : 'Lv.45+ 속삭임 섬 출정'}</span>
        </div>

        <div class="pt-summary-metric arr-metric-card">
          <div class="arr-wk-head">
            <span class="pt-sm-lbl">🎁 주간 정규 풀보상 횟수</span>
            <span class="pt-wk-timer" data-arr-week-timer="true">초기화까지 ${escapeHtml(formatRemainingWeekTime(weekClock.remainingSec))}</span>
          </div>
          <strong class="pt-sm-val ${remWeekly > 0 ? 'arr-quota-ready' : 'arr-quota-empty'}">잔여 ${remWeekly} / ${ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP}회</strong>
          <span class="pt-sm-sub">최초 토벌 시 횟수 미차감 · 3회 소진 후에도 반복 협동 뎅 지급</span>
        </div>

        <div class="pt-weekly-card arr-party-card">
          <div class="pt-wk-info">
            <div class="pt-wk-title">
              <span>🤝 현재 편성: <strong>${ps.partyCount}인 ${ps.partyCount >= 2 ? '협동 파티' : '솔로 출정'}</strong></span>
              <span class="arr-coop-pill">보상 ${ps.rewardBonusPct}% · 적 HP ${ps.enemyHpMultiplier.toFixed(2)}x</span>
            </div>
            <div class="pt-wk-desc">
              ${escapeHtml(ps.synergyLine)}${ps.partyCount >= 2 ? ` · 인당 체감 체력 ${Math.round(ps.perMemberEffectiveHpLoad * 100)}% · 철갑기사 기여도 하한 ${Math.round(ps.tankFloorRatio * 100)}%` : ' · 2~4인 파티 결성 시 보상 최대 155% 및 이종 직업 시너지 발동'}
            </div>
          </div>
          <button type="button" class="btn-classic pt-btn-compact" id="btnAbyssRiftOpenParty">
            👥 파티 편성
          </button>
        </div>
      </div>
      ${lastResultHtml}
      ${feedbackHtml}
      <div class="pt-mode-tabs" role="tablist" aria-label="심연의 균열 메뉴">
        <button type="button" class="pt-mode-tab ${modeTab === 'tiers' ? 'active' : ''}" data-arr-tab="tiers">
          🌋 균열 토벌 출정 &amp; 보스 패턴 (1~${ABYSS_RIFT_MAX_TIER}티어)
        </button>
        <button type="button" class="pt-mode-tab ${modeTab === 'ranking' ? 'active' : ''}" data-arr-tab="ranking">
          🏆 심연의 균열 토벌 랭킹 (최대 20위)
        </button>
      </div>
    `;
  }

  function buildTiersTabHtml(st, arState) {
    const player = st?.player;
    const prog = arState.progress || { highestTier: 0, claimedTiers: [], bestClearMs: {}, weeklyClears: 0 };
    const tiers = arState.tiers || [];
    const ps = arState.partyScaling || { partyCount: 1, enemyHpMultiplier: 1.0, rewardBonusPct: 100 };

    if (!selectedTier || selectedTier < 1 || selectedTier > ABYSS_RIFT_MAX_TIER) {
      selectedTier = Math.min(ABYSS_RIFT_MAX_TIER, Math.max(1, (prog.highestTier || 0) + 1));
    }

    const curSpec = getAbyssRiftTierSpec(selectedTier) || tiers[0];
    const unlocked = isAbyssRiftTierUnlocked(curSpec.tier, prog.highestTier);
    const firstCleared =
      (prog.claimedTiers || []).includes(curSpec.tier) || prog.highestTier >= curSpec.tier;
    const bestMs = prog.bestClearMs?.[String(curSpec.tier)] || null;
    const readiness = arState.evaluateTierReadiness?.(curSpec) || null;
    const inSafeTown = isAbyssRiftSafeEntryMap(player?.mapId, GameData.MAPS);
    const playerLv = Math.max(1, Math.floor(Number(player?.level || 1)));
    const lvOk = playerLv >= curSpec.minLevel;
    const shackled = Number(st?.actorState?.sanctuaryShackleTimer || 0) > 0;
    const hpMult = ps.enemyHpMultiplier || 1.0;
    const bonusPct = ps.rewardBonusPct || 100;

    const tierCardsHtml = tiers
      .map((t) => {
        const isSel = t.tier === curSpec.tier;
        const isUnl = isAbyssRiftTierUnlocked(t.tier, prog.highestTier);
        const isClr = (prog.claimedTiers || []).includes(t.tier) || prog.highestTier >= t.tier;
        const tBest = prog.bestClearMs?.[String(t.tier)] || null;
        const statusBadge = isClr
          ? `<span class="pt-st-badge cleared">✓ ${tBest ? formatAbyssRiftDuration(tBest) : '토벌 완료'}</span>`
          : isUnl
            ? `<span class="pt-st-badge open">⚔ 출정 가능</span>`
            : `<span class="pt-st-badge locked">🔒 ${t.tier - 1}티어 필요</span>`;
        return `
          <button
            type="button"
            class="pt-stage-row arr-tier-card ${isSel ? 'selected' : ''} ${isClr ? 'is-cleared' : isUnl ? 'is-open' : 'is-locked'}"
            data-arr-tier="${t.tier}"
          >
            <div class="pt-sr-top">
              <span class="pt-sr-num" style="color:${t.color};">🌋 ${escapeHtml(t.badge)} · Lv.${t.minLevel}+</span>
              ${statusBadge}
            </div>
            <div class="pt-sr-title">${escapeHtml(t.title)}</div>
            <div class="pt-sr-meta">보스: ${escapeHtml(t.wave3.boss.name)} · 권장 전투력 ${t.recommendedPowerScore.toLocaleString()} · ${t.timeLimitSec}초</div>
          </button>
        `;
      })
      .join('');

    const wave1Desc = curSpec.wave1
      .map((m) => {
        const scaledHp = Math.round(m.hp * hpMult);
        return `${escapeHtml(m.name)} ×${m.count} <em>(HP ${scaledHp.toLocaleString()} · 공격 ${m.atk.toLocaleString()})</em>`;
      })
      .join(' · ');

    const warden = curSpec.wave2.warden;
    const wardenHp = Math.round(warden.hp * hpMult);
    const wave2AddsText = curSpec.wave2.adds
      .map((a) => `${escapeHtml(a.name)} ×${a.count}`)
      .join(', ');

    const boss = curSpec.wave3.boss;
    const bossHp = Math.round(boss.hp * hpMult);
    const bossTags = (boss.tags || [])
      .map((tag) => `<span class="pt-tag-chip">[${escapeHtml(MONSTER_TAG_LABELS[tag] || tag)}]</span>`)
      .join(' ');
    const escortsText = curSpec.wave3.escorts
      .map((e) => `${escapeHtml(e.name)} ×${e.count} (HP ${Math.round(e.hp * hpMult).toLocaleString()})`)
      .join(', ');

    const patternsHtml = (boss.patterns || [])
      .map(
        (pat) => `
          <div class="pt-pattern-row">
            <strong>⚠ ${escapeHtml(pat.name)}</strong>
            <span>${escapeHtml(formatPatternShapeLabel(pat.shape))}${pat.multiCount > 1 ? ` (${pat.multiCount}분화구 동시 폭발)` : ''} · 예고 ${pat.windupSec}초 · 배율 ${Math.round((pat.damageMultiplier || 1.8) * 100)}%</span>
          </div>
        `
      )
      .join('');

    const firstClearChips = [
      `<span class="pt-reward-chip is-cronia">💰 <strong>+${curSpec.firstClearReward.cronia.toLocaleString()} 뎅</strong></span>`,
      ...curSpec.firstClearReward.items.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound))
    ].join('');

    const weeklyScaledCronia = Math.floor((curSpec.weeklyFullReward.cronia * bonusPct) / 100);
    const weeklyChips = [
      `<span class="pt-reward-chip is-cronia">💰 <strong>+${weeklyScaledCronia.toLocaleString()} 뎅</strong></span>`,
      ...curSpec.weeklyFullReward.items.map((it) =>
        renderRewardChipHtml(it.itemId, scaleAbyssRiftItemQty(it.qty, bonusPct), it.bound)
      )
    ].join('');

    const repeatScaledCronia = Math.floor((curSpec.repeatCronia * bonusPct) / 100);

    const readinessHtml = readiness
      ? `
        <div class="pt-readiness-box grade-${escapeHtml(readiness.grade)}">
          <div class="pt-rd-head">
            <span>📊 ${ps.partyCount}인 편성 실전 토벌 진단</span>
            <strong>${escapeHtml(readiness.label)}</strong>
          </div>
          <div class="pt-rd-summary">${escapeHtml(readiness.summary)}</div>
          <div class="pt-rd-metrics">
            <span>예상 소요 <strong>${readiness.estimatedClearSec}초</strong> / ${readiness.timeLimitSec}초</span>
            <span>총 균열 체력 <strong>${readiness.totalScaledHp.toLocaleString()}</strong></span>
            <span>보스 장판 직격 시 <strong>-${readiness.bossSingleTelegraphDmg.toLocaleString()} HP</strong></span>
          </div>
        </div>
      `
      : '';

    let ctaHtml = '';
    if (!lvOk) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 Lv.${curSpec.minLevel} 이상 영웅부터 출정 가능 (현재 Lv.${playerLv})</button>`;
    } else if (!unlocked) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 이전 ${curSpec.tier - 1}티어 균열을 먼저 토벌해야 출정할 수 있습니다</button>`;
    } else if (shackled) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>⛓ 성소 속박 해제 후 출정 가능</button>`;
    } else if (!inSafeTown) {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" id="btnAbyssRiftGoTown">
          🌀 [속삭임 섬] 안전지대로 이동 후 ${curSpec.tier}티어 출정하기
        </button>
      `;
    } else {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" id="btnStartAbyssRiftRaid" data-tier="${curSpec.tier}" ${actionBusy ? 'disabled' : ''}>
          ⚔ ${curSpec.tier}티어 토벌 출정 (${ps.partyCount}인 편성 · 보상 ${bonusPct}% · HP·MP 100% 회복 시작)
        </button>
      `;
    }

    const split = isSplitActive();
    const wrapClass = split ? `${MODAL_SPLIT_CLASSES.grid} pt-split-grid` : 'pt-stacked-grid';
    const leftClass = split
      ? `${MODAL_SPLIT_CLASSES.pane} ${MODAL_SPLIT_CLASSES.leftPane} pt-left-pane`
      : 'pt-left-pane';
    const rightClass = split
      ? `${MODAL_SPLIT_CLASSES.pane} ${MODAL_SPLIT_CLASSES.rightPane} pt-right-pane`
      : 'pt-right-pane';

    return `
      <div class="${wrapClass}">
        <div class="${leftClass}">
          <div class="arr-left-guide">
            <strong>4단계 균열 티어 선택</strong>
            <span>1인 솔로 ~ 4인 파티 협동 도전 가능 (순차 해금)</span>
          </div>
          <div class="pt-stage-list arr-tier-list">${tierCardsHtml}</div>
          <div class="arr-coop-table-card">
            <div class="arr-ctc-title">🤝 파티 인원별 협동 스케일링</div>
            <div class="arr-ctc-row ${ps.partyCount === 1 ? 'is-cur' : ''}"><span>1인 (솔로)</span><span>적 HP 1.00x · 보상 100%</span></div>
            <div class="arr-ctc-row ${ps.partyCount === 2 ? 'is-cur' : ''}"><span>2인 협동</span><span>적 HP 1.55x · 보상 120%</span></div>
            <div class="arr-ctc-row ${ps.partyCount === 3 ? 'is-cur' : ''}"><span>3인 협동</span><span>적 HP 2.05x · 보상 135%</span></div>
            <div class="arr-ctc-row ${ps.partyCount === 4 ? 'is-cur' : ''}"><span>4인 풀파티</span><span>적 HP 2.50x · 보상 155%</span></div>
          </div>
        </div>
        <div class="${rightClass}">
          <div class="pt-detail-card">
            <div class="pt-detail-head">
              <div>
                <span class="pt-tier-label" style="color:${curSpec.color};">🌋 심연의 균열 ${curSpec.tier}티어 · 최소 Lv.${curSpec.minLevel} · 권장 전투력 ${curSpec.recommendedPowerScore.toLocaleString()}</span>
                <h4 class="pt-detail-title">${escapeHtml(curSpec.title)}</h4>
              </div>
              <div class="pt-detail-limit">
                <span>⏱ 제한 ${curSpec.timeLimitSec}초</span>
                ${bestMs ? `<span class="pt-best-pill">최단 ${escapeHtml(formatAbyssRiftDuration(bestMs))}</span>` : ''}
              </div>
            </div>

            <div class="pt-wave-section">
              <div class="pt-wave-box">
                <div class="pt-wb-head">${escapeHtml(curSpec.waveTitles[1])}</div>
                <div class="pt-wb-body">${wave1Desc}</div>
              </div>
              <div class="pt-wave-box">
                <div class="pt-wb-head">${escapeHtml(curSpec.waveTitles[2])}</div>
                <div class="pt-wb-body">
                  <strong>⚔ ${escapeHtml(warden.name)}</strong> <em>(HP ${wardenHp.toLocaleString()} · 공격 ${warden.atk.toLocaleString()})</em>
                  + 지원 사제: ${escapeHtml(wave2AddsText)}
                </div>
              </div>
              <div class="pt-wave-box is-boss">
                <div class="pt-wb-head">
                  <span>${escapeHtml(curSpec.waveTitles[3])}</span>
                  <span>${bossTags}</span>
                </div>
                <div class="pt-boss-stat-line">
                  <strong>☠ ${escapeHtml(boss.name)}</strong>
                  <span>HP <strong>${bossHp.toLocaleString()}</strong> · 공격 <strong>${boss.atk.toLocaleString()}</strong> · 방어 <strong>${boss.def.toLocaleString()}</strong></span>
                </div>
                <div class="pt-escort-line">+ 정예 호위: ${escapeHtml(escortsText)}</div>
                <div class="pt-pattern-list">${patternsHtml}</div>
              </div>
            </div>

            ${readinessHtml}

            <div class="pt-reward-box arr-reward-stack">
              <div class="arr-reward-tier-block">
                <div class="pt-rb-head">
                  <span>👑 최초 토벌 확정 보상 ${firstCleared ? '<em class="pt-claimed-tag">(✓ 수령 완료)</em>' : '<em class="pt-unclaimed-tag">(미수령 · 영구 1회 · 주간 횟수 미차감)</em>'}</span>
                </div>
                <div class="pt-reward-chips">${firstClearChips}</div>
              </div>

              <div class="arr-reward-tier-block">
                <div class="pt-rb-head">
                  <span>🎁 주간 정규 토벌 보상 (주 ${ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP}회 · 현재 ${ps.partyCount}인 <strong>${bonusPct}%</strong> 배율 반영)</span>
                  <span class="pt-repeat-hint">3회 소진 후 반복 협동 시 +${repeatScaledCronia.toLocaleString()} 뎅</span>
                </div>
                <div class="pt-reward-chips">${weeklyChips}</div>
              </div>
            </div>

            <div class="pt-cta-row">
              ${ctaHtml}
            </div>
            <div class="pt-safety-note">
              💡 심연의 균열 내부에서는 전투 불능·시간 초과·포기 귀환 시에도 <strong>경험치 손실·성향 하락·성소 속박이 0%</strong>이며 즉시 속삭임 섬으로 안전 귀환합니다.
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function buildRankingTabHtml(st, arState) {
    const myName = st?.player?.nickname || '';
    const rows = Array.isArray(arState.rankings) ? arState.rankings : [];

    const rowsHtml =
      rows.length === 0
        ? `<tr><td colspan="7" style="text-align:center; padding:18px; color:#9c8f7a;">${
            loadingRankings
              ? '심연의 균열 토벌 기록을 불러오는 중입니다...'
              : '아직 심연의 균열 1티어 이상을 토벌한 영웅이 없습니다. 첫 토벌자가 되어 이름을 남기세요!'
          }</td></tr>`
        : rows
            .map((r, i) => {
              const rank = i + 1;
              const medal =
                rank === 1 ? '👑 1위' : rank === 2 ? '🥈 2위' : rank === 3 ? '🥉 3위' : `${rank}위`;
              const clsName = GameData.CLASSES?.[r.class_id]?.name || r.class_id || '모험가';
              const isMe = Boolean(myName && r.nickname === myName);
              return `
                <tr class="${isMe ? 'me-row' : ''}">
                  <td><strong>${medal}</strong></td>
                  <td style="color:#fff6dc; font-weight:700;">${escapeHtml(r.nickname || '')}</td>
                  <td>${escapeHtml(clsName)}</td>
                  <td>Lv.${Number(r.level || 1)}</td>
                  <td style="color:#fbbf24; font-weight:800;">🌋 ${Number(r.highest_tier || 0)}티어</td>
                  <td style="color:#86efac;">${escapeHtml(formatAbyssRiftDuration(r.best_clear_ms))}</td>
                  <td>${Number(r.power_score || 0).toLocaleString()}</td>
                </tr>
              `;
            })
            .join('');

    return `
      <div class="pt-ranking-pane">
        <div class="inv-gold-bar">
          <span>🌋 월드 <strong>[${escapeHtml(st?.session?.secretCode || '1234')}]</strong> 심연의 균열 최고 토벌 티어 · 최단 기록 순위</span>
          <button type="button" class="btn-classic pt-btn-compact" id="btnRefreshAbyssRiftRank" ${loadingRankings ? 'disabled' : ''}>
            ${loadingRankings ? '조회 중...' : '🔄 순위 새로고침'}
          </button>
        </div>
        <div class="ranking-table-wrap">
          <table class="ranking-table">
            <thead>
              <tr>
                <th>순위</th>
                <th>영웅명</th>
                <th>직업</th>
                <th>레벨</th>
                <th>최고 티어</th>
                <th>최고티어 기록</th>
                <th>전투력</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function bindEvents(container) {
    container.querySelectorAll('[data-arr-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-arr-tab') === 'ranking' ? 'ranking' : 'tiers';
        if (nextTab !== modeTab) {
          modeTab = nextTab;
          render(container);
          if (modeTab === 'ranking') {
            refreshFromServer(container, { silent: false }).catch(() => {});
          }
        }
      });
    });

    container.querySelectorAll('[data-arr-tier]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = Math.floor(Number(btn.getAttribute('data-arr-tier')) || 1);
        if (t >= 1 && t <= ABYSS_RIFT_MAX_TIER) {
          selectedTier = t;
          render(container);
        }
      });
    });

    const btnParty = container.querySelector('#btnAbyssRiftOpenParty');
    if (btnParty) {
      btnParty.addEventListener('click', () => {
        onOpenPartyModal?.();
      });
    }

    const launchRaid = (tierNum) => {
      if (actionBusy) return;
      const res = startRaid?.(tierNum);
      if (!res?.ok) {
        feedback = { tone: 'err', text: res?.error || '심연의 균열 출정에 실패했습니다.' };
        render(container);
        return;
      }
      onCloseModal?.();
    };

    const btnStart = container.querySelector('#btnStartAbyssRiftRaid');
    if (btnStart) {
      btnStart.addEventListener('click', () => {
        const t = Math.floor(Number(btnStart.getAttribute('data-tier')) || selectedTier);
        launchRaid(t);
      });
    }

    container.querySelectorAll('[data-arr-quick-start]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = Math.floor(Number(btn.getAttribute('data-arr-quick-start')) || 1);
        const st = getState?.();
        if (!isAbyssRiftSafeEntryMap(st?.player?.mapId, GameData.MAPS)) {
          onEnterSafeTown?.();
        }
        launchRaid(t);
      });
    });

    const btnGoTown = container.querySelector('#btnAbyssRiftGoTown');
    if (btnGoTown) {
      btnGoTown.addEventListener('click', () => {
        onEnterSafeTown?.();
        feedback = {
          tone: 'ok',
          text: '[속삭임 섬]에 도착했습니다. 이제 심연의 균열 토벌전에 출정할 수 있습니다!'
        };
        render(container);
      });
    }

    const btnRefreshRank = container.querySelector('#btnRefreshAbyssRiftRank');
    if (btnRefreshRank) {
      btnRefreshRank.addEventListener('click', () => {
        refreshFromServer(container, { silent: false }).catch(() => {});
      });
    }
  }

  function render(container) {
    if (!container) return;
    activeContainer = container;
    const st = getState?.() || {};
    const arState = getAbyssRiftState?.() || {
      progress: {
        highestTier: 0,
        claimedTiers: [],
        bestClearMs: {},
        bestHighestMs: null,
        weeklyClears: 0,
        weeklyRemainingFullRewards: ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP
      },
      weekClock: { epochId: 'arr_0', remainingSec: 0 },
      partyScaling: {
        partyCount: 1,
        enemyHpMultiplier: 1.0,
        perMemberEffectiveHpLoad: 1.0,
        rewardBonusPct: 100,
        tankFloorRatio: 1,
        synergyLine: '파티 시너지 없음'
      },
      tiers: [],
      rankings: []
    };

    const bodyHtml =
      modeTab === 'ranking'
        ? buildRankingTabHtml(st, arState)
        : buildTiersTabHtml(st, arState);

    container.innerHTML = `
      <div class="proof-tower-root abyss-rift-root" data-abyss-rift-modal="true">
        ${buildTopBannerHtml(arState)}
        ${bodyHtml}
      </div>
    `;
    mountAllIcons(container);
    bindEvents(container);
  }

  return {
    openWithContext,
    close,
    isBusy,
    getLiveSignature,
    patchLiveValues,
    render,
    refreshFromServer
  };
}
