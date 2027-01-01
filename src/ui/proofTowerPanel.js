/* ==========================================================================
   proofTowerPanel.js - [Phase C23] 증명의 탑 (1~20단계 도전 던전 · 주간 정산 · 랭킹) UI 컨트롤러
   - 탭 1 (⚔ 단계 도전 & 수문장 정보): 1~20단계 전 구간 열람, 웨이브·수문장 패턴 제원,
     현재 캐릭터 스펙 기반 실시간 돌파 예상 진단(DPS 타임어택 & 초당 생존 압박),
     최초 돌파 보상·주간 도달 정산 수령 및 결투 성단 즉시 입장
   - 탭 2 (🏆 증명의 탑 랭킹): 월드 내 최고 도달 단계 및 최단 클리어 타임 순위(최대 20위)
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { mountPixelIconInElement } from '../gfx/uiAtlas.js';
import { MODAL_SPLIT_CLASSES } from './layoutMode.js';
import { MONSTER_TAG_LABELS } from '../core/rules.js';
import {
  PROOF_TOWER_MAX_STAGE,
  PROOF_TOWER_MIN_LEVEL,
  PROOF_TOWER_TIER_BANDS,
  getProofTowerStageSpec,
  getProofTowerTierBand,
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
  let modeTab = 'stages'; // 'stages' | 'ranking'
  let tierFilter = 'all'; // 'all' | 'bronze' | 'crimson' | 'wyrm' | 'apex'
  let selectedStage = 0;
  let actionBusy = false;
  let loadingRankings = false;
  let feedback = null; // { tone: 'ok' | 'warn' | 'err', text: string }
  let activeContainer = null;

  function openWithContext(ctxParam = null) {
    feedback = null;
    if (ctxParam === 'ranking' || ctxParam === 'stages') {
      modeTab = ctxParam;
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
    const lastRes = ptState.lastResult;

    const weeklyItemsText = weekly.eligible
      ? weekly.items.map((it) => `${resolveItemName(it.itemId)} +${it.qty}`).join(' · ')
      : '1단계 이상 돌파 시 주간 정산 해금';

    let lastResultHtml = '';
    if (lastRes && lastRes.outcome === 'victory') {
      const nextSt = lastRes.stage < PROOF_TOWER_MAX_STAGE ? lastRes.stage + 1 : null;
      const rewParts = [`+${Number(lastRes.rewardCur || 0).toLocaleString()} 크로니아`];
      for (const it of lastRes.rewardItems || []) {
        rewParts.push(`${resolveItemName(it.item_id || it.itemId)} +${it.qty}`);
      }
      lastResultHtml = `
        <div class="pt-last-result-banner is-victory">
          <div class="pt-lrb-main">
            <strong>🏆 ${lastRes.stage}단계 돌파 성공!</strong>
            <span>기록 <strong>${escapeHtml(formatProofTowerDuration(lastRes.elapsedMs))}</strong>${lastRes.isNewRecord ? ' <em>[최단 신기록]</em>' : ''} · 획득: ${escapeHtml(rewParts.join(' / '))}</span>
          </div>
          ${
            nextSt
              ? `<button type="button" class="btn-classic gold pt-btn-compact" data-pt-quick-start="${nextSt}">⚔ ${nextSt}단계 연속 도전</button>`
              : `<span class="pt-apex-crown-tag">👑 전 단계 정복 완료</span>`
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

    const feedbackHtml = feedback
      ? `<div class="pt-feedback-bar tone-${escapeHtml(feedback.tone)}">${escapeHtml(feedback.text)}</div>`
      : '';

    return `
      <div class="pt-summary-strip">
        <div class="pt-summary-metric">
          <span class="pt-sm-lbl">내 최고 도달</span>
          <strong class="pt-sm-val">${prog.highestStage > 0 ? `${prog.highestStage} / ${PROOF_TOWER_MAX_STAGE}단계` : '미도전 (0/20)'}</strong>
          <span class="pt-sm-sub">${prog.bestHighestMs ? `최고 단계 기록 ${formatProofTowerDuration(prog.bestHighestMs)}` : `Lv.${PROOF_TOWER_MIN_LEVEL}+ 속삭임 섬 입장`}</span>
        </div>
        <div class="pt-weekly-card">
          <div class="pt-wk-info">
            <div class="pt-wk-title">
              <span>🎁 주간 도달 정산</span>
              <span class="pt-wk-timer">초기화까지 ${escapeHtml(formatRemainingWeekTime(weekCycle.remainingSec))}</span>
            </div>
            <div class="pt-wk-desc">
              ${
                weekly.eligible
                  ? `<strong>+${weekly.cronia.toLocaleString()} 크로니아</strong> · ${escapeHtml(weeklyItemsText)}`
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
      ${lastResultHtml}
      ${feedbackHtml}
      <div class="pt-mode-tabs" role="tablist" aria-label="증명의 탑 메뉴">
        <button type="button" class="pt-mode-tab ${modeTab === 'stages' ? 'active' : ''}" data-pt-tab="stages">
          ⚔ 단계 도전 &amp; 수문장 정보 (1~20단계)
        </button>
        <button type="button" class="pt-mode-tab ${modeTab === 'ranking' ? 'active' : ''}" data-pt-tab="ranking">
          🏆 증명의 탑 랭킹 (최대 20위)
        </button>
      </div>
    `;
  }

  function buildStagesTabHtml(st, ptState) {
    const player = st?.player;
    const prog = ptState.progress;
    const stages = ptState.stages || [];
    if (!selectedStage || selectedStage < 1 || selectedStage > PROOF_TOWER_MAX_STAGE) {
      selectedStage = Math.min(PROOF_TOWER_MAX_STAGE, Math.max(1, prog.highestStage + 1));
    }

    const filteredStages = stages.filter((s) => tierFilter === 'all' || s.tierId === tierFilter);
    if (filteredStages.length > 0 && !filteredStages.some((s) => s.stage === selectedStage)) {
      selectedStage = filteredStages[0].stage;
    }

    const curSpec = getProofTowerStageSpec(selectedStage) || stages[0];
    const curTier = getProofTowerTierBand(curSpec.stage);
    const unlocked = isProofTowerStageUnlocked(curSpec.stage, prog.highestStage);
    const cleared = prog.claimedStages.includes(curSpec.stage) || prog.highestStage >= curSpec.stage;
    const bestMs = prog.bestTimes[String(curSpec.stage)] || null;
    const readiness = ptState.evaluateStageReadiness?.(curSpec) || null;
    const inSafeTown = isProofTowerSafeEntryMap(player?.mapId, GameData.MAPS);
    const lvOk = Math.floor(Number(player?.level || 1)) >= PROOF_TOWER_MIN_LEVEL;
    const shackled = Number(st?.actorState?.sanctuaryShackleTimer || 0) > 0;

    const tierFilterHtml = [
      { id: 'all', label: '전체 (1~20)' },
      { id: 'bronze', label: '1~5 강철' },
      { id: 'crimson', label: '6~10 심연' },
      { id: 'wyrm', label: '11~15 고룡' },
      { id: 'apex', label: '16~20 초월' }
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
        const statusBadge = isClr
          ? `<span class="pt-st-badge cleared">✓ ${sBest ? formatProofTowerDuration(sBest) : '돌파'}</span>`
          : isUnl
            ? `<span class="pt-st-badge open">⚔ 도전 가능</span>`
            : `<span class="pt-st-badge locked">🔒 미해금</span>`;
        return `
          <button
            type="button"
            class="pt-stage-row ${isSel ? 'selected' : ''} ${isClr ? 'is-cleared' : isUnl ? 'is-open' : 'is-locked'}"
            data-pt-stage="${s.stage}"
          >
            <div class="pt-sr-top">
              <span class="pt-sr-num" style="color:${band.color};">${s.stage}단계</span>
              ${statusBadge}
            </div>
            <div class="pt-sr-title">${escapeHtml(s.title)}</div>
            <div class="pt-sr-meta">권장 Lv.${s.recommendedLevel}+ · 전투력 ${s.recommendedPowerScore.toLocaleString()} · 제한 ${s.timeLimitSec}초</div>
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
            <span>${escapeHtml(formatPatternShapeLabel(pat.shape))}${pat.multiCount > 1 ? ` (${pat.multiCount}중 동시 폭발)` : ''} · 예고 ${pat.windupSec}초 · 배율 ${Math.round((pat.damageMultiplier || 1.6) * 100)}%</span>
          </div>
        `
      )
      .join('');

    const rewardChipsHtml = [
      `<span class="pt-reward-chip is-cronia">💰 <strong>+${curSpec.reward.cronia.toLocaleString()} 크로니아</strong></span>`,
      ...(curSpec.reward.items || []).map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound))
    ].join('');

    const readinessHtml = readiness
      ? `
        <div class="pt-readiness-box grade-${escapeHtml(readiness.grade)}">
          <div class="pt-rd-head">
            <span>📊 현재 내 캐릭터 스펙 돌파 진단</span>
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
          ⚔ ${curSpec.stage}단계 결투 성단 입장 (HP·MP 100% 회복 상태로 시작)
        </button>
      `;
    }

    const split = isSplitActive();
    const wrapClass = split
      ? `${MODAL_SPLIT_CLASSES.grid} pt-split-grid`
      : 'pt-stacked-grid';
    const leftClass = split ? `${MODAL_SPLIT_CLASSES.pane} ${MODAL_SPLIT_CLASSES.leftPane} pt-left-pane` : 'pt-left-pane';
    const rightClass = split ? `${MODAL_SPLIT_CLASSES.pane} ${MODAL_SPLIT_CLASSES.rightPane} pt-right-pane` : 'pt-right-pane';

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
                <span>⏱ 제한 ${curSpec.timeLimitSec}초</span>
                ${bestMs ? `<span class="pt-best-pill">최단 ${escapeHtml(formatProofTowerDuration(bestMs))}</span>` : ''}
              </div>
            </div>

            <div class="pt-wave-section">
              <div class="pt-wave-box">
                <div class="pt-wb-head">웨이브 1 — 전위 결사대</div>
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
                <span>🎁 최초 돌파 확정 보상 ${cleared ? '<em class="pt-claimed-tag">(✓ 수령 완료)</em>' : '<em class="pt-unclaimed-tag">(미수령 · 최초 1회 확정)</em>'}</span>
                <span class="pt-repeat-hint">반복 돌파 시 +${curSpec.reward.repeatCronia.toLocaleString()} 크로니아</span>
              </div>
              <div class="pt-reward-chips">${rewardChipsHtml}</div>
            </div>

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

  function buildRankingTabHtml(st, ptState) {
    const myName = st?.player?.nickname || '';
    const rows = Array.isArray(ptState.rankings) ? ptState.rankings : [];

    const rowsHtml =
      rows.length === 0
        ? `<tr><td colspan="7" style="text-align:center; padding:18px; color:#9c8f7a;">${
            loadingRankings
              ? '증명의 탑 돌파 기록을 불러오는 중입니다...'
              : '아직 증명의 탑 1단계 이상을 돌파한 영웅이 없습니다. 첫 등반자가 되어 이름을 각인하세요!'
          }</td></tr>`
        : rows
            .map((r, i) => {
              const rank = i + 1;
              const medal = rank === 1 ? '👑 1위' : rank === 2 ? '🥈 2위' : rank === 3 ? '🥉 3위' : `${rank}위`;
              const clsName = GameData.CLASSES?.[r.class_id]?.name || r.class_id || '모험가';
              const isMe = Boolean(myName && r.nickname === myName);
              return `
                <tr class="${isMe ? 'me-row' : ''}">
                  <td><strong>${medal}</strong></td>
                  <td style="color:#fff6dc; font-weight:700;">${escapeHtml(r.nickname || '')}</td>
                  <td>${escapeHtml(clsName)}</td>
                  <td>Lv.${Number(r.level || 1)}</td>
                  <td style="color:#fbbf24; font-weight:800;">🗼 ${Number(r.highest_stage || 0)}단계</td>
                  <td style="color:#86efac;">${escapeHtml(formatProofTowerDuration(r.best_highest_ms))}</td>
                  <td>${Number(r.power_score || 0).toLocaleString()}</td>
                </tr>
              `;
            })
            .join('');

    return `
      <div class="pt-ranking-pane">
        <div class="inv-gold-bar">
          <span>🗼 월드 <strong>[${escapeHtml(st?.session?.secretCode || '1234')}]</strong> 증명의 탑 최고 단계 · 최단 시간 순위</span>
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
                <th>최고 단계</th>
                <th>최고단계 기록</th>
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
        const nextTab = btn.getAttribute('data-pt-tab') === 'ranking' ? 'ranking' : 'stages';
        if (nextTab !== modeTab) {
          modeTab = nextTab;
          render(container);
          if (modeTab === 'ranking') {
            refreshFromServer(container, { silent: false }).catch(() => {});
          }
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
              text: `🎁 주간 도달 정산 완료! +${Number(res.rewardCur || 0).toLocaleString()} 크로니아 및 보급품이 가방에 지급되었습니다.`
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
