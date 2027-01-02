/* ==========================================================================
   proofTowerPanel.js - [Phase C23 / C36] 증명의 탑 (1~40단계 · 심층 21~40층 & 주간 변칙 어픽스 시즌제 · 주간 정산 · 랭킹) UI 컨트롤러
   - 탭 1 (⚔ 단계 도전 & 수문장 정보): 1~40단계 전 구간 열람, 심층 변칙 어픽스 실시간 제원,
     현재 캐릭터 스펙 기반 돌파 예상 진단, 영구 최초 돌파 보상·주간 심층 관문 보너스 및 즉시 입장
   - 탭 2 (🌪 주간 변칙 시즌제): 7일 주기 6종 변칙 어픽스 로테이션 일정·공략 팁·주간 관문(25/30/35/40층) 보상
   - 탭 3 (🏆 등반 · 시즌 랭킹): 역대 최고 등반(1~40층) 및 이번 주 심층 시즌(21~40층) 순위(최대 20위)
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { mountPixelIconInElement } from '../gfx/uiAtlas.js';
import { MODAL_SPLIT_CLASSES } from './layoutMode.js';
import { MONSTER_TAG_LABELS } from '../core/rules.js';
import {
  PROOF_TOWER_MAX_STAGE,
  PROOF_TOWER_BASE_MAX_STAGE,
  PROOF_TOWER_DEEP_MIN_STAGE,
  PROOF_TOWER_MIN_LEVEL,
  PROOF_TOWER_DEEP_MIN_LEVEL,
  PROOF_TOWER_DEEP_REPEAT_BONUS_MULT,
  PROOF_TOWER_SEASON_GATE_STAGES,
  getProofTowerStageSpec,
  getProofTowerTierBand,
  isProofTowerDeepStage,
  resolveProofTowerWeeklyAffixSeason,
  getProofTowerSeasonRotationPreview,
  resolveProofTowerEffectiveStageSpec,
  getProofTowerSeasonGateReward,
  isProofTowerStageUnlocked,
  isProofTowerSafeEntryMap,
  formatProofTowerDuration
} from '../core/proofTower.js';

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
  if (shape === 'line') return '직선 광선/브레스';
  if (shape === 'cone') return '전방 부채꼴 참격';
  return '원형 폭발 장판';
}

export function createProofTowerPanelController({
  getState,
  getLayoutState,
  getProofTowerState,
  startStage,
  claimWeeklyReward,
  fetchRankings,
  onCloseModal,
  onEnterSafeTown
} = {}) {
  let modeTab = 'stages'; // 'stages' | 'season' | 'ranking'
  let rankingMode = 'alltime'; // 'alltime' | 'season'
  let tierFilter = 'all'; // 'all' | 'surface' | 'deep_all' | 'deep_iron' | 'deep_blood' | 'deep_void' | 'deep_eternal'
  let selectedStage = 0;
  let actionBusy = false;
  let loadingRankings = false;
  let feedback = null; // { tone: 'ok' | 'warn' | 'err', text: string }
  let activeContainer = null;

  function openWithContext(ctxParam = null) {
    feedback = null;
    if (ctxParam === 'ranking' || ctxParam === 'stages' || ctxParam === 'season') {
      modeTab = ctxParam;
    } else if (ctxParam === 'season_ranking') {
      modeTab = 'ranking';
      rankingMode = 'season';
    } else if (Number.isInteger(Number(ctxParam)) && Number(ctxParam) >= 1 && Number(ctxParam) <= PROOF_TOWER_MAX_STAGE) {
      modeTab = 'stages';
      selectedStage = Math.floor(Number(ctxParam));
    } else {
      const pt = getProofTowerState?.();
      const highest = pt?.progress?.highestStage || 0;
      const lastStage = pt?.lastResult?.stage || 0;
      if (pt?.lastResult?.outcome === 'victory' && lastStage >= 1 && lastStage < PROOF_TOWER_MAX_STAGE) {
        selectedStage = Math.min(PROOF_TOWER_MAX_STAGE, lastStage + 1);
      } else if (pt?.lastResult?.outcome === 'defeat' && lastStage >= 1) {
        selectedStage = lastStage;
      } else {
        selectedStage = Math.min(PROOF_TOWER_MAX_STAGE, Math.max(1, highest + 1));
      }
    }
  }

  function close() {
    activeContainer = null;
    actionBusy = false;
    loadingRankings = false;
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
      <span class="pt-reward-chip ${bound ? 'is-bound' : ''}">
        <span class="pt-reward-ico" data-pt-icon="${escapeHtml(itemId)}"></span>
        <span>${escapeHtml(name)} <strong>+${Number(qty || 1).toLocaleString()}</strong>${bound ? ' <em>[귀속]</em>' : ''}</span>
      </span>
    `;
  }

  function mountAllIcons(root) {
    if (!root) return;
    root.querySelectorAll('[data-pt-icon]').forEach((el) => {
      const itemId = el.getAttribute('data-pt-icon');
      if (!itemId) return;
      mountPixelIconInElement(el, resolveItemIconKey(itemId), 18);
    });
  }

  function buildTopBannerHtml(ptState) {
    const prog = ptState.progress;
    const weekly = ptState.weeklyReward;
    const weekCycle = ptState.weekCycle;
    const season = ptState.activeSeason || resolveProofTowerWeeklyAffixSeason();
    const lastRes = ptState.lastResult;

    const weeklyItemsText = weekly.eligible
      ? weekly.items.map((it) => `${resolveItemName(it.itemId)} +${it.qty}`).join(' · ')
      : '1단계 이상 돌파 시 주간 정산 해금';

    let lastResultHtml = '';
    if (lastRes && lastRes.outcome === 'victory') {
      const nextSt = lastRes.stage < PROOF_TOWER_MAX_STAGE ? lastRes.stage + 1 : null;
      const rewParts = [`+${Number(lastRes.rewardCur || 0).toLocaleString()} 뎅`];
      for (const it of lastRes.rewardItems || []) {
        rewParts.push(`${resolveItemName(it.item_id || it.itemId)} +${it.qty}`);
      }
      const seasonNote = lastRes.seasonGateClaimed
        ? ' <em>[주간 심층 관문 보너스 달성!]</em>'
        : lastRes.seasonBonusCur > 0
          ? ` <em>(변칙 수당 +${Number(lastRes.seasonBonusCur).toLocaleString()} 뎅 포함)</em>`
          : '';
      lastResultHtml = `
        <div class="pt-last-result-banner is-victory">
          <div class="pt-lrb-main">
            <strong>🏆 ${lastRes.stage}단계${lastRes.isDeepStage ? ' (심층)' : ''} 돌파 성공!</strong>
            <span>기록 <strong>${escapeHtml(formatProofTowerDuration(lastRes.elapsedMs))}</strong>${lastRes.isNewRecord ? ' <em>[최단 신기록]</em>' : ''}${seasonNote} · 획득: ${escapeHtml(rewParts.join(' / '))}</span>
          </div>
          ${
            nextSt
              ? `<button type="button" class="btn-classic gold pt-btn-compact" data-pt-quick-start="${nextSt}">⚔ ${nextSt}단계 연속 도전</button>`
              : `<span class="pt-apex-crown-tag">👑 40층 심층 종점 정복 완료</span>`
          }
        </div>
      `;
    } else if (lastRes && lastRes.outcome === 'defeat') {
      lastResultHtml = `
        <div class="pt-last-result-banner is-defeat">
          <div class="pt-lrb-main">
            <strong>🛡 ${lastRes.stage}단계 도전 실패 (${escapeHtml(lastRes.reasonLabel || '시간 초과')})</strong>
            <span>경과 ${escapeHtml(formatProofTowerDuration(lastRes.elapsedMs))}${lastRes.bossHpRemainPct > 0 ? ` · 수문장 잔여 체력 ${lastRes.bossHpRemainPct}%` : ''} · 사망 경험치 손실 0%</span>
          </div>
          <button type="button" class="btn-classic pt-btn-compact" data-pt-quick-start="${lastRes.stage}">🔄 ${lastRes.stage}단계 재도전</button>
        </div>
      `;
    }

    const seasonClaimed = Array.isArray(prog.seasonClaimedTiers) ? prog.seasonClaimedTiers : [];
    const gateChipsHtml = PROOF_TOWER_SEASON_GATE_STAGES.map((gs) => {
      const done = seasonClaimed.includes(gs);
      return `<span class="pt-season-gate-pill ${done ? 'is-done' : ''}" data-pt-jump-stage="${gs}">${done ? '✓' : '◇'} ${gs}층 관문</span>`;
    }).join('');

    const feedbackHtml = feedback
      ? `<div class="pt-feedback-bar tone-${escapeHtml(feedback.tone)}">${escapeHtml(feedback.text)}</div>`
      : '';

    return `
      <div class="pt-summary-strip">
        <div class="pt-summary-metric">
          <span class="pt-sm-lbl">내 최고 도달 (표층·심층)</span>
          <strong class="pt-sm-val">${prog.highestStage > 0 ? `${prog.highestStage} / ${PROOF_TOWER_MAX_STAGE}단계` : `미도전 (0/${PROOF_TOWER_MAX_STAGE})`}</strong>
          <span class="pt-sm-sub">${
            prog.seasonHighestStage >= PROOF_TOWER_DEEP_MIN_STAGE
              ? `이번 주 심층 최고 ${prog.seasonHighestStage}단계 (${formatProofTowerDuration(prog.seasonBestMs)})`
              : prog.bestHighestMs
                ? `최고 단계 기록 ${formatProofTowerDuration(prog.bestHighestMs)}`
                : `1~20층 Lv.${PROOF_TOWER_MIN_LEVEL}+ · 21~40층 심층 Lv.${PROOF_TOWER_DEEP_MIN_LEVEL}`
          }</span>
        </div>
        <div class="pt-weekly-card">
          <div class="pt-wk-info">
            <div class="pt-wk-title">
              <span>🎁 주간 도달 정산</span>
              <span class="pt-wk-timer">시즌 전환까지 ${escapeHtml(formatRemainingWeekTime(weekCycle.remainingSec))}</span>
            </div>
            <div class="pt-wk-desc">
              ${
                weekly.eligible
                  ? `<strong>+${weekly.cronia.toLocaleString()} 뎅</strong> · ${escapeHtml(weeklyItemsText)}`
                  : escapeHtml(weeklyItemsText)
              }
            </div>
          </div>
          <button
            type="button"
            id="btnClaimProofTowerWeekly"
            class="btn-classic ${weekly.eligible && !ptState.weeklyClaimed ? 'gold' : ''} pt-btn-compact"
            ${!weekly.eligible || ptState.weeklyClaimed || actionBusy ? 'disabled' : ''}
          >
            ${
              !weekly.eligible
                ? '1단계 필요'
                : ptState.weeklyClaimed
                  ? '✓ 이번 주 수령 완료'
                  : '🎁 주간 보상 수령'
            }
          </button>
        </div>
      </div>
      <div class="pt-season-strip" style="border-color:${escapeHtml(season.accentColor || '#f59e0b')};">
        <div class="pt-ss-head">
          <div class="pt-ss-title">
            <span class="pt-ss-badge" style="color:${escapeHtml(season.accentColor || '#f59e0b')};">🌪 심층(21~40층) 주간 변칙 시즌</span>
            <strong>${escapeHtml(season.name)}</strong>
          </div>
          <div class="pt-ss-gates">${gateChipsHtml}</div>
        </div>
        <div class="pt-ss-effects">
          <span class="pt-ss-hazard">⚠ 적 변칙: ${escapeHtml(season.hazardSummary)}</span>
          <span class="pt-ss-boon">✦ 시즌 축복: ${escapeHtml(season.boonSummary)}</span>
        </div>
      </div>
      ${lastResultHtml}
      ${feedbackHtml}
      <div class="pt-mode-tabs" role="tablist" aria-label="증명의 탑 메뉴">
        <button type="button" class="pt-mode-tab ${modeTab === 'stages' ? 'active' : ''}" data-pt-tab="stages">
          ⚔ 단계 도전 &amp; 수문장 (1~${PROOF_TOWER_MAX_STAGE}단계)
        </button>
        <button type="button" class="pt-mode-tab ${modeTab === 'season' ? 'active' : ''}" data-pt-tab="season">
          🌪 주간 변칙 시즌제 (심층 21~40)
        </button>
        <button type="button" class="pt-mode-tab ${modeTab === 'ranking' ? 'active' : ''}" data-pt-tab="ranking">
          🏆 등반 · 시즌 랭킹
        </button>
      </div>
    `;
  }

  function matchesStageTierFilter(stageObj, filterId) {
    if (!filterId || filterId === 'all') return true;
    if (filterId === 'surface') return stageObj.stage <= PROOF_TOWER_BASE_MAX_STAGE;
    if (filterId === 'deep_all') return stageObj.stage >= PROOF_TOWER_DEEP_MIN_STAGE;
    return stageObj.tierId === filterId;
  }

  function buildStagesTabHtml(st, ptState) {
    const player = st?.player;
    const prog = ptState.progress;
    const stages = ptState.stages || [];
    const activeSeason = ptState.activeSeason || resolveProofTowerWeeklyAffixSeason();
    if (!selectedStage || selectedStage < 1 || selectedStage > PROOF_TOWER_MAX_STAGE) {
      selectedStage = Math.min(PROOF_TOWER_MAX_STAGE, Math.max(1, prog.highestStage + 1));
    }

    const filteredStages = stages.filter((s) => matchesStageTierFilter(s, tierFilter));
    if (filteredStages.length > 0 && !filteredStages.some((s) => s.stage === selectedStage)) {
      selectedStage = filteredStages[0].stage;
    }

    const baseSpec = getProofTowerStageSpec(selectedStage) || stages[0];
    const curSpec =
      ptState.resolveEffectiveStage?.(baseSpec.stage) ||
      resolveProofTowerEffectiveStageSpec(baseSpec, activeSeason);
    const isDeep = isProofTowerDeepStage(curSpec.stage);
    const curTier = getProofTowerTierBand(curSpec.stage);
    const unlocked = isProofTowerStageUnlocked(curSpec.stage, prog.highestStage);
    const cleared = prog.claimedStages.includes(curSpec.stage) || prog.highestStage >= curSpec.stage;
    const bestMs = prog.bestTimes[String(curSpec.stage)] || null;
    const readiness = ptState.evaluateStageReadiness?.(curSpec) || null;
    const inSafeTown = isProofTowerSafeEntryMap(player?.mapId, GameData.MAPS);
    const playerLv = Math.floor(Number(player?.level || 1));
    const lvOk = playerLv >= PROOF_TOWER_MIN_LEVEL;
    const deepLvOk = !isDeep || playerLv >= PROOF_TOWER_DEEP_MIN_LEVEL;
    const shackled = Number(st?.actorState?.sanctuaryShackleTimer || 0) > 0;
    const gateReward = isDeep ? getProofTowerSeasonGateReward(curSpec.stage) : null;
    const gateClaimedThisWeek = Boolean(
      gateReward && Array.isArray(prog.seasonClaimedTiers) && prog.seasonClaimedTiers.includes(curSpec.stage)
    );
    const effectiveRepeatCronia = isDeep
      ? Math.floor(baseSpec.reward.repeatCronia * PROOF_TOWER_DEEP_REPEAT_BONUS_MULT)
      : baseSpec.reward.repeatCronia;

    const tierFilterHtml = [
      { id: 'all', label: '전체 (1~40)' },
      { id: 'surface', label: '1~20 표층·초월' },
      { id: 'deep_all', label: '21~40 심층 전체' },
      { id: 'deep_iron', label: '21~25 칠흑' },
      { id: 'deep_blood', label: '26~30 혈염' },
      { id: 'deep_void', label: '31~35 공허' },
      { id: 'deep_eternal', label: '36~40 신화' }
    ]
      .map(
        (tf) => `
          <button type="button" class="pt-tier-pill ${tierFilter === tf.id ? 'active' : ''}" data-pt-tier="${tf.id}">
            ${escapeHtml(tf.label)}
          </button>
        `
      )
      .join('');

    const stageRowsHtml = filteredStages
      .map((s) => {
        const isSel = s.stage === curSpec.stage;
        const isUnl = isProofTowerStageUnlocked(s.stage, prog.highestStage);
        const isClr = prog.claimedStages.includes(s.stage) || prog.highestStage >= s.stage;
        const sBest = prog.bestTimes[String(s.stage)] || null;
        const band = getProofTowerTierBand(s.stage);
        const sDeep = isProofTowerDeepStage(s.stage);
        const sEff = sDeep
          ? ptState.resolveEffectiveStage?.(s.stage) || resolveProofTowerEffectiveStageSpec(s, activeSeason)
          : s;
        const sGate = sDeep ? getProofTowerSeasonGateReward(s.stage) : null;
        const sGateDone = Boolean(sGate && prog.seasonClaimedTiers?.includes(s.stage));
        const statusBadge = isClr
          ? `<span class="pt-st-badge cleared">✓ ${sBest ? formatProofTowerDuration(sBest) : '돌파'}</span>`
          : isUnl
            ? `<span class="pt-st-badge open">⚔ 도전 가능</span>`
            : `<span class="pt-st-badge locked">🔒 미해금</span>`;
        const deepTag = sGate
          ? `<span class="pt-sr-deep-tag ${sGateDone ? 'done' : 'gate'}">${sGateDone ? '🌪 시즌관문✓' : '🌪 시즌관문'}</span>`
          : sDeep
            ? `<span class="pt-sr-deep-tag">심층</span>`
            : '';
        return `
          <button
            type="button"
            class="pt-stage-row ${isSel ? 'selected' : ''} ${isClr ? 'is-cleared' : isUnl ? 'is-open' : 'is-locked'} ${sDeep ? 'is-deep' : ''}"
            data-pt-stage="${s.stage}"
          >
            <div class="pt-sr-top">
              <span class="pt-sr-num" style="color:${band.color};">${s.stage}단계 ${deepTag}</span>
              ${statusBadge}
            </div>
            <div class="pt-sr-title">${escapeHtml(s.title)}</div>
            <div class="pt-sr-meta">권장 Lv.${s.recommendedLevel}${sDeep ? ' 만렙' : '+'} · 전투력 ${s.recommendedPowerScore.toLocaleString()} · 제한 ${sEff.timeLimitSec}초</div>
          </button>
        `;
      })
      .join('');

    const boss = curSpec.wave2.boss;
    const bossTags = (boss.tags || [])
      .map((t) => `<span class="pt-tag-chip">[${escapeHtml(MONSTER_TAG_LABELS[t] || t)}]</span>`)
      .join(' ');
    const wave1Desc = curSpec.wave1
      .map(
        (m) =>
          `${escapeHtml(m.name)} ×${m.count} <em>(HP ${m.hp.toLocaleString()} · 공격 ${m.atk.toLocaleString()} · 방어 ${m.def.toLocaleString()})</em>`
      )
      .join('<br/>');
    const escortDesc =
      (curSpec.wave2.escorts || []).length > 0
        ? `<div class="pt-escort-line">+ 정예 호위: ${(curSpec.wave2.escorts || [])
            .map((e) => `${escapeHtml(e.name)} ×${e.count} (HP ${e.hp.toLocaleString()} · 공격 ${e.atk.toLocaleString()})`)
            .join(', ')}</div>`
        : '';
    const patternsHtml = (boss.patterns || [])
      .map(
        (pat) => `
          <div class="pt-pattern-row">
            <strong>⚠ ${escapeHtml(pat.name)}</strong>
            <span>${escapeHtml(formatPatternShapeLabel(pat.shape))}${pat.multiCount > 1 ? ` (${pat.multiCount}중 동시 폭발)` : ''} · 예고 ${pat.windupSec}초 · 주기 ${pat.cooldownSec}초 · 배율 ${Math.round((pat.damageMultiplier || 1.6) * 100)}%</span>
          </div>
        `
      )
      .join('');

    const deepAffixCardHtml = isDeep
      ? `
        <div class="pt-deep-affix-callout" style="border-color:${escapeHtml(activeSeason.accentColor || '#f59e0b')};">
          <div class="pt-dac-head">
            <strong>🌪 이번 주 심층 변칙 적용 중 — [${escapeHtml(activeSeason.name)}]</strong>
            <span>실전 제원 반영됨</span>
          </div>
          <div class="pt-dac-row"><span>⚠ 위협: ${escapeHtml(activeSeason.hazardSummary)}</span><span>✦ 축복: ${escapeHtml(activeSeason.boonSummary)}</span></div>
          <div class="pt-dac-tip">💡 전술 조언: ${escapeHtml(activeSeason.tacticalTip)}</div>
        </div>
      `
      : '';

    const rewardChipsHtml = [
      `<span class="pt-reward-chip is-cronia">💰 <strong>+${baseSpec.reward.cronia.toLocaleString()} 뎅</strong></span>`,
      ...(baseSpec.reward.items || []).map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound))
    ].join('');

    const seasonGateBoxHtml = gateReward
      ? `
        <div class="pt-reward-box is-season-gate">
          <div class="pt-rb-head">
            <span>🌪 주간 심층 시즌 관문 보너스 ${
              gateClaimedThisWeek
                ? '<em class="pt-claimed-tag">(✓ 이번 주 수령 완료 · 다음 시즌 초기화)</em>'
                : '<em class="pt-unclaimed-tag">(이번 주 첫 돌파 시 즉시 추가 지급!)</em>'
            }</span>
            <span class="pt-repeat-hint">매주 새 변칙 시즌마다 1회</span>
          </div>
          <div class="pt-reward-chips">
            <span class="pt-reward-chip is-cronia">💰 <strong>+${gateReward.cronia.toLocaleString()} 뎅</strong></span>
            ${gateReward.items.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound)).join('')}
          </div>
        </div>
      `
      : '';

    const readinessHtml = readiness
      ? `
        <div class="pt-readiness-box grade-${escapeHtml(readiness.grade)}">
          <div class="pt-rd-head">
            <span>📊 현재 내 캐릭터 스펙 돌파 진단${isDeep ? ` (${escapeHtml(activeSeason.shortName)} 반영)` : ''}</span>
            <strong>${escapeHtml(readiness.label)}</strong>
          </div>
          <div class="pt-rd-summary">${escapeHtml(readiness.summary)}</div>
          <div class="pt-rd-metrics">
            <span>예상 소요 <strong>${readiness.estimatedClearSec}초</strong> / ${readiness.timeLimitSec}초</span>
            <span>초당 예상 피격 <strong>${readiness.bossWaveIncomingDps.toLocaleString()}/s</strong> (회복 한계 ${readiness.maxPotionHps.toLocaleString()}/s)</span>
            <span>예고 장판 피격 시 <strong>-${readiness.bossSingleTelegraphDmg.toLocaleString()} HP</strong></span>
          </div>
        </div>
      `
      : '';

    let ctaHtml = '';
    if (!lvOk) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 Lv.${PROOF_TOWER_MIN_LEVEL} 이상 입장 가능</button>`;
    } else if (!deepLvOk) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 심층(21~40단계)은 Lv.${PROOF_TOWER_DEEP_MIN_LEVEL} 만렙 달성 후 입장할 수 있습니다</button>`;
    } else if (!unlocked) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 이전 ${curSpec.stage - 1}단계를 먼저 돌파해야 도전할 수 있습니다</button>`;
    } else if (shackled) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>⛓ 성소 속박 해제 후 입장 가능</button>`;
    } else if (!inSafeTown) {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" id="btnProofTowerGoTown">
          🌀 [속삭임 섬] 안전지대로 이동 후 ${curSpec.stage}단계 도전하기
        </button>
      `;
    } else {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" id="btnStartProofTowerStage" data-stage="${curSpec.stage}" ${actionBusy ? 'disabled' : ''}>
          ⚔ ${curSpec.stage}단계${isDeep ? ` 심층 [${escapeHtml(activeSeason.shortName)}]` : ''} 결투 성단 입장 (HP·MP 100% 회복 시작)
        </button>
      `;
    }

    const split = isSplitActive();
    const wrapClass = split
      ? `${MODAL_SPLIT_CLASSES.grid} pt-split-grid`
      : 'pt-stacked-grid';
    const leftClass = split ? `${MODAL_SPLIT_CLASSES.pane} ${MODAL_SPLIT_CLASSES.leftPane} pt-left-pane` : 'pt-left-pane';
    const rightClass = split ? `${MODAL_SPLIT_CLASSES.pane} ${MODAL_SPLIT_CLASSES.rightPane} pt-right-pane` : 'pt-right-pane';

    const timeLimitLabel =
      isDeep && curSpec.baseTimeLimitSec && curSpec.timeLimitSec !== curSpec.baseTimeLimitSec
        ? `⏱ 제한 ${curSpec.timeLimitSec}초 (기본 ${curSpec.baseTimeLimitSec}초)`
        : `⏱ 제한 ${curSpec.timeLimitSec}초`;

    return `
      <div class="${wrapClass}">
        <div class="${leftClass}">
          <div class="pt-tier-bar">${tierFilterHtml}</div>
          <div class="pt-stage-list">${stageRowsHtml}</div>
        </div>
        <div class="${rightClass}">
          <div class="pt-detail-card">
            <div class="pt-detail-head">
              <div>
                <span class="pt-tier-label" style="color:${curTier.color};">${escapeHtml(curTier.label)}</span>
                <h4 class="pt-detail-title">${curSpec.stage}단계 · ${escapeHtml(curSpec.title)}</h4>
              </div>
              <div class="pt-detail-limit">
                <span>${escapeHtml(timeLimitLabel)}</span>
                ${bestMs ? `<span class="pt-best-pill">최단 ${escapeHtml(formatProofTowerDuration(bestMs))}</span>` : ''}
              </div>
            </div>

            ${deepAffixCardHtml}

            <div class="pt-wave-section">
              <div class="pt-wave-box">
                <div class="pt-wb-head">웨이브 1 — 전위 결사대${isDeep ? ' (시즌 변칙 수치)' : ''}</div>
                <div class="pt-wb-body">${wave1Desc}</div>
              </div>
              <div class="pt-wave-box is-boss">
                <div class="pt-wb-head">
                  <span>웨이브 2 — ${escapeHtml(curSpec.wardenTitle)}</span>
                  <span>${bossTags}</span>
                </div>
                <div class="pt-boss-stat-line">
                  <strong>☠ ${escapeHtml(boss.name)}</strong>
                  <span>HP <strong>${boss.hp.toLocaleString()}</strong> · 공격 <strong>${boss.atk.toLocaleString()}</strong> · 방어 <strong>${boss.def.toLocaleString()}</strong></span>
                </div>
                ${escortDesc}
                <div class="pt-pattern-list">${patternsHtml}</div>
              </div>
            </div>

            ${readinessHtml}

            <div class="pt-reward-box">
              <div class="pt-rb-head">
                <span>🎁 영구 최초 돌파 확정 보상 ${cleared ? '<em class="pt-claimed-tag">(✓ 수령 완료)</em>' : '<em class="pt-unclaimed-tag">(미수령 · 최초 1회 확정)</em>'}</span>
                <span class="pt-repeat-hint">반복 돌파 시 +${effectiveRepeatCronia.toLocaleString()} 뎅${isDeep ? ' (심층 변칙 +25%)' : ''}</span>
              </div>
              <div class="pt-reward-chips">${rewardChipsHtml}</div>
            </div>

            ${seasonGateBoxHtml}

            <div class="pt-cta-row">
              ${ctaHtml}
            </div>
            <div class="pt-safety-note">
              💡 증명의 탑 내부에서는 사망하거나 포기해도 <strong>경험치 손실·성향 하락·성소 속박이 일절 발생하지 않으며</strong> 즉시 속삭임 섬으로 안전 복귀합니다.
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function buildSeasonTabHtml(ptState) {
    const prog = ptState.progress;
    const weekCycle = ptState.weekCycle;
    const rotation =
      Array.isArray(ptState.seasonRotation) && ptState.seasonRotation.length > 0
        ? ptState.seasonRotation
        : getProofTowerSeasonRotationPreview();
    const seasonClaimed = Array.isArray(prog.seasonClaimedTiers) ? prog.seasonClaimedTiers : [];

    const gatesHtml = PROOF_TOWER_SEASON_GATE_STAGES.map((gs) => {
      const gate = getProofTowerSeasonGateReward(gs);
      if (!gate) return '';
      const done = seasonClaimed.includes(gs);
      const unlocked = isProofTowerStageUnlocked(gs, prog.highestStage);
      return `
        <div class="pt-sg-card ${done ? 'is-done' : ''}">
          <div class="pt-sg-top">
            <strong>${escapeHtml(gate.label)}</strong>
            <span class="pt-st-badge ${done ? 'cleared' : unlocked ? 'open' : 'locked'}">
              ${done ? '✓ 이번 주 달성' : unlocked ? '도전 가능' : `${gs - 1}층 필요`}
            </span>
          </div>
          <div class="pt-reward-chips">
            <span class="pt-reward-chip is-cronia">💰 <strong>+${gate.cronia.toLocaleString()} 뎅</strong></span>
            ${gate.items.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound)).join('')}
          </div>
          <button type="button" class="btn-classic pt-btn-compact" data-pt-jump-stage="${gs}">
            ⚔ ${gs}단계 정보 보기
          </button>
        </div>
      `;
    }).join('');

    const rotationCardsHtml = rotation
      .map((rot) => {
        const badge = rot.isCurrent
          ? `<span class="pt-rot-now">이번 주 활성 (${escapeHtml(formatRemainingWeekTime(weekCycle.remainingSec))} 남음)</span>`
          : `<span class="pt-rot-future">+${rot.offsetWeeks}주 뒤 예정</span>`;
        return `
          <div class="pt-rot-card ${rot.isCurrent ? 'is-current' : ''}" style="${rot.isCurrent ? `border-color:${escapeHtml(rot.accentColor)};` : ''}">
            <div class="pt-rot-head">
              <strong style="color:${escapeHtml(rot.accentColor)};">🌪 ${escapeHtml(rot.name)}</strong>
              ${badge}
            </div>
            <div class="pt-rot-line hazard">⚠ 적 변칙: ${escapeHtml(rot.hazardSummary)}</div>
            <div class="pt-rot-line boon">✦ 시즌 축복: ${escapeHtml(rot.boonSummary)}</div>
            <div class="pt-rot-tip">💡 ${escapeHtml(rot.tacticalTip)}</div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="pt-season-pane">
        <div class="pt-season-intro">
          <div>
            <strong>🏛 심층(21~40단계) 주간 변칙 어픽스 시즌 규칙</strong>
            <p>1~20단계는 변칙 없이 고정 제원으로 유지되며, <strong>20단계를 정복한 Lv.60 영웅</strong>이 입장하는 <strong>심층(21~40단계)</strong>에는 매주(7일 UTC 주기) 새로운 변칙 어픽스 위협과 시즌 축복이 적용됩니다. 매주 초기화되는 <strong>4대 심층 시즌 관문(25·30·35·40층)</strong>을 돌파해 반복 시즌 전리품을 획득하세요!</p>
          </div>
        </div>
        <div class="pt-sg-grid">${gatesHtml}</div>
        <h4 class="pt-rot-section-title">📅 6주 순환 변칙 어픽스 시즌 일정표</h4>
        <div class="pt-rot-grid">${rotationCardsHtml}</div>
      </div>
    `;
  }

  function buildRankingTabHtml(st, ptState) {
    const myName = st?.player?.nickname || '';
    const activeSeason = ptState.activeSeason || resolveProofTowerWeeklyAffixSeason();
    const isSeasonBoard = rankingMode === 'season';
    const rows = isSeasonBoard
      ? Array.isArray(ptState.seasonRankings)
        ? ptState.seasonRankings
        : []
      : Array.isArray(ptState.rankings)
        ? ptState.rankings
        : [];

    const emptyText = loadingRankings
      ? '증명의 탑 돌파 기록을 불러오는 중입니다...'
      : isSeasonBoard
        ? `이번 주 [${activeSeason.name}] 시즌에 심층(21~40단계)을 돌파한 영웅이 아직 없습니다. 첫 시즌 정복자가 되어보세요!`
        : '아직 증명의 탑 1단계 이상을 돌파한 영웅이 없습니다. 첫 등반자가 되어 이름을 각인하세요!';

    const rowsHtml =
      rows.length === 0
        ? `<tr><td colspan="7" style="text-align:center; padding:18px; color:#9c8f7a;">${escapeHtml(emptyText)}</td></tr>`
        : rows
            .map((r, i) => {
              const rank = i + 1;
              const medal = rank === 1 ? '👑 1위' : rank === 2 ? '🥈 2위' : rank === 3 ? '🥉 3위' : `${rank}위`;
              const clsName = GameData.CLASSES?.[r.class_id]?.name || r.class_id || '모험가';
              const isMe = Boolean(myName && r.nickname === myName);
              const stageVal = isSeasonBoard
                ? Number(r.season_highest_stage ?? r.highest_stage ?? 0)
                : Number(r.highest_stage || 0);
              const timeVal = isSeasonBoard
                ? r.season_best_ms ?? r.best_highest_ms
                : r.best_highest_ms;
              return `
                <tr class="${isMe ? 'me-row' : ''}">
                  <td><strong>${medal}</strong></td>
                  <td style="color:#fff6dc; font-weight:700;">${escapeHtml(r.nickname || '')}</td>
                  <td>${escapeHtml(clsName)}</td>
                  <td>Lv.${Number(r.level || 1)}</td>
                  <td style="color:${stageVal >= PROOF_TOWER_DEEP_MIN_STAGE ? '#38bdf8' : '#fbbf24'}; font-weight:800;">🗼 ${stageVal}단계${stageVal >= PROOF_TOWER_DEEP_MIN_STAGE ? ' (심층)' : ''}</td>
                  <td style="color:#86efac;">${escapeHtml(formatProofTowerDuration(timeVal))}</td>
                  <td>${Number(r.power_score || 0).toLocaleString()}</td>
                </tr>
              `;
            })
            .join('');

    return `
      <div class="pt-ranking-pane">
        <div class="inv-gold-bar" style="flex-wrap:wrap; gap:6px;">
          <div class="pt-rank-subtabs">
            <button type="button" class="pt-tier-pill ${!isSeasonBoard ? 'active' : ''}" data-pt-rank-mode="alltime">
              🏆 역대 최고 등반 (1~${PROOF_TOWER_MAX_STAGE}층)
            </button>
            <button type="button" class="pt-tier-pill ${isSeasonBoard ? 'active' : ''}" data-pt-rank-mode="season">
              🌪 이번 주 심층 시즌 (${escapeHtml(activeSeason.shortName)} · 21~40층)
            </button>
          </div>
          <button type="button" class="btn-classic pt-btn-compact" id="btnRefreshProofTowerRank" ${loadingRankings ? 'disabled' : ''}>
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
                <th>${isSeasonBoard ? '이번 주 심층 최고' : '최고 단계'}</th>
                <th>${isSeasonBoard ? '시즌 최고층 기록' : '최고단계 기록'}</th>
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
    container.querySelectorAll('[data-pt-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rawTab = btn.getAttribute('data-pt-tab');
        const nextTab = rawTab === 'ranking' ? 'ranking' : rawTab === 'season' ? 'season' : 'stages';
        if (nextTab !== modeTab) {
          modeTab = nextTab;
          render(container);
          if (modeTab === 'ranking') {
            refreshFromServer(container, { silent: false }).catch(() => {});
          }
        }
      });
    });

    container.querySelectorAll('[data-pt-rank-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.getAttribute('data-pt-rank-mode') === 'season' ? 'season' : 'alltime';
        if (nextMode !== rankingMode) {
          rankingMode = nextMode;
          render(container);
        }
      });
    });

    container.querySelectorAll('[data-pt-jump-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = Math.floor(Number(btn.getAttribute('data-pt-jump-stage')) || 25);
        if (s >= 1 && s <= PROOF_TOWER_MAX_STAGE) {
          modeTab = 'stages';
          tierFilter = s >= PROOF_TOWER_DEEP_MIN_STAGE ? 'deep_all' : 'all';
          selectedStage = s;
          render(container);
        }
      });
    });

    container.querySelectorAll('[data-pt-tier]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tierFilter = btn.getAttribute('data-pt-tier') || 'all';
        render(container);
      });
    });

    container.querySelectorAll('[data-pt-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = Math.floor(Number(btn.getAttribute('data-pt-stage')) || 1);
        if (s >= 1 && s <= PROOF_TOWER_MAX_STAGE) {
          selectedStage = s;
          render(container);
        }
      });
    });

    const launchStage = (stageNum) => {
      if (actionBusy) return;
      const res = startStage?.(stageNum);
      if (!res?.ok) {
        feedback = { tone: 'err', text: res?.error || '증명의 탑 입장에 실패했습니다.' };
        render(container);
        return;
      }
      onCloseModal?.();
    };

    const btnStart = container.querySelector('#btnStartProofTowerStage');
    if (btnStart) {
      btnStart.addEventListener('click', () => {
        const s = Math.floor(Number(btnStart.getAttribute('data-stage')) || selectedStage);
        launchStage(s);
      });
    }

    container.querySelectorAll('[data-pt-quick-start]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = Math.floor(Number(btn.getAttribute('data-pt-quick-start')) || 1);
        const st = getState?.();
        if (!isProofTowerSafeEntryMap(st?.player?.mapId, GameData.MAPS)) {
          onEnterSafeTown?.();
        }
        launchStage(s);
      });
    });

    const btnGoTown = container.querySelector('#btnProofTowerGoTown');
    if (btnGoTown) {
      btnGoTown.addEventListener('click', () => {
        onEnterSafeTown?.();
        feedback = { tone: 'ok', text: '[속삭임 섬]에 도착했습니다. 이제 결투 성단에 입장할 수 있습니다!' };
        render(container);
      });
    }

    const btnClaimWeekly = container.querySelector('#btnClaimProofTowerWeekly');
    if (btnClaimWeekly) {
      btnClaimWeekly.addEventListener('click', async () => {
        if (actionBusy) return;
        actionBusy = true;
        render(container);
        try {
          const res = await Promise.resolve(claimWeeklyReward?.());
          if (!res?.ok) {
            feedback = { tone: 'err', text: res?.error || '주간 정산 보상 수령에 실패했습니다.' };
          } else {
            feedback = {
              tone: 'ok',
              text: `🎁 주간 도달 정산 완료! +${Number(res.rewardCur || 0).toLocaleString()} 뎅 및 보급품이 가방에 지급되었습니다.`
            };
          }
        } finally {
          actionBusy = false;
          if (activeContainer === container) render(container);
        }
      });
    }

    const btnRefreshRank = container.querySelector('#btnRefreshProofTowerRank');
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
    const ptState = getProofTowerState?.() || {
      progress: { highestStage: 0, claimedStages: [], bestTimes: {}, bestHighestMs: null },
      weekCycle: { cycleId: 'ptw_0', remainingSec: 0 },
      weeklyReward: { eligible: false, cronia: 0, items: [] },
      weeklyClaimed: false,
      stages: [],
      rankings: []
    };

    const bodyHtml =
      modeTab === 'ranking'
        ? buildRankingTabHtml(st, ptState)
        : modeTab === 'season'
          ? buildSeasonTabHtml(ptState)
          : buildStagesTabHtml(st, ptState);

    container.innerHTML = `
      <div class="proof-tower-root" data-proof-tower-modal="true">
        ${buildTopBannerHtml(ptState)}
        ${bodyHtml}
      </div>
    `;
    mountAllIcons(container);
    bindEvents(container);
  }

  return {
    openWithContext,
    close,
    render,
    refreshFromServer
  };
}
