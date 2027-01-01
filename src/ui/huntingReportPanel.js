/* ==========================================================================
   huntingReportPanel.js - [Phase C20] 밤새 방치형 사냥 결산 리포트 모달 컨트롤러
   - 누적 사냥 시간, 획득 경험치·시간당 EXP, 순수익 크로니아·시간당 수익,
     자동 판매 건수·수익, 자동 물약 보급·복귀 내역, 영웅·전설·감정 장비 전리품 타임라인 표시
   ========================================================================== */

import { HuntingReportTracker } from '../core/huntingReport.js';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatWallTimeHm(tsMs) {
  if (!Number.isFinite(Number(tsMs)) || Number(tsMs) <= 0) return '--:--';
  const d = new Date(Number(tsMs));
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

const RARITY_BADGE_LABELS = Object.freeze({
  legend: '전설',
  legendary: '전설',
  hero: '영웅',
  unique: '영웅',
  rare: '희귀',
  common: '일반'
});

export function buildHuntingReportHtml(snap, { autoHunt = false, autoRestockEnabled = false } = {}) {
  const s = snap || HuntingReportTracker.getSnapshot();
  const netSign = s.netGold >= 0 ? '+' : '';
  const rateSign = s.goldPerHour >= 0 ? '+' : '';

  const autoSellBreakdown = [
    s.autoSellByRarity?.common ? `일반 ${s.autoSellByRarity.common}` : '',
    s.autoSellByRarity?.rare ? `희귀 ${s.autoSellByRarity.rare}` : '',
    s.autoSellByRarity?.hero ? `영웅 ${s.autoSellByRarity.hero}` : ''
  ]
    .filter(Boolean)
    .join(' · ');

  const restockItemsText =
    Array.isArray(s.restockSummary) && s.restockSummary.length > 0
      ? s.restockSummary.map((it) => `${escapeHtml(it.name)} x${it.count.toLocaleString()}`).join(' · ')
      : '자동 보급 구매 내역 없음';

  const notableHtml =
    Array.isArray(s.notableEquips) && s.notableEquips.length > 0
      ? s.notableEquips
          .map((eq) => {
            const rKey = eq.rarity === 'legend' ? 'legend' : eq.rarity === 'hero' ? 'unique' : eq.rarity;
            const rLabel = RARITY_BADGE_LABELS[eq.rarity] || '일반';
            return `
              <div class="hr-loot-row rarity-${escapeHtml(rKey)}">
                <div class="hr-loot-main">
                  <span class="hr-loot-badge rarity-${escapeHtml(rKey)}">${escapeHtml(rLabel)}</span>
                  <strong class="hr-loot-name rarity-text-${escapeHtml(rKey)}">${escapeHtml(eq.fullName)}</strong>
                  ${
                    eq.affixSummary
                      ? `<span class="hr-loot-affix">✦ ${escapeHtml(eq.affixSummary)}</span>`
                      : ''
                  }
                </div>
                <div class="hr-loot-meta">
                  ${eq.mapName ? `<span>📍 ${escapeHtml(eq.mapName)}</span>` : ''}
                  <span>${escapeHtml(formatWallTimeHm(eq.atMs))}</span>
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="hr-empty-box">아직 기록된 영웅·전설·감정 옵션(✦) 장비 전리품이 없습니다. 밤새 자동사냥 시 이곳에 획득 시각과 사냥터가 순서대로 기록됩니다.</div>`;

  const materialsHtml =
    Array.isArray(s.topMaterials) && s.topMaterials.length > 0
      ? `<div class="hr-mat-chips">${s.topMaterials
          .map(
            (m) =>
              `<span class="hr-mat-chip">${escapeHtml(m.name)} <strong>+${m.count.toLocaleString()}</strong></span>`
          )
          .join('')}</div>`
      : `<div class="hr-empty-box">획득한 재료·소모품 기록이 없습니다.</div>`;

  return `
    <div class="hunting-report-root" data-hunting-report="true">
      <div class="hr-header-bar">
        <div class="hr-header-left">
          <span class="hr-time-pill">⏱ 측정 경과 <strong>${escapeHtml(s.elapsedText)}</strong></span>
          <span class="hr-state-pill ${autoHunt ? 'is-on' : ''}">${autoHunt ? '⚔ AUTO 사냥 중' : '⏸ 수동/대기'}</span>
          <span class="hr-state-pill ${autoRestockEnabled ? 'is-restock' : ''}">${
            autoRestockEnabled ? '🧪 자동 보급·복귀 ON' : '🧪 자동 보급 OFF'
          }</span>
        </div>
        <div class="hr-header-actions">
          <button type="button" class="btn-classic" id="btnHuntReportOpenAuto">⚙ 자동보급 설정</button>
          <button type="button" class="btn-classic danger" id="btnHuntReportReset">🔄 기록 초기화</button>
        </div>
      </div>

      <div class="hr-kpi-grid">
        <div class="hr-kpi-card">
          <div class="hr-kpi-label">✨ 누적 획득 경험치</div>
          <div class="hr-kpi-value exp">+${s.expGained.toLocaleString()} EXP</div>
          <div class="hr-kpi-sub">시간당 <strong>+${s.expPerHour.toLocaleString()} EXP/h</strong> · 레벨업 ${s.levelUps}회</div>
        </div>

        <div class="hr-kpi-card">
          <div class="hr-kpi-label">💰 순수익 크로니아</div>
          <div class="hr-kpi-value gold">${netSign}${s.netGold.toLocaleString()}</div>
          <div class="hr-kpi-sub">시간당 <strong>${rateSign}${s.goldPerHour.toLocaleString()}/h</strong> · 루팅 +${s.lootGold.toLocaleString()}</div>
        </div>

        <div class="hr-kpi-card">
          <div class="hr-kpi-label">⚔ 처치 몬스터 · 보스</div>
          <div class="hr-kpi-value kills">${s.totalKills.toLocaleString()}마리</div>
          <div class="hr-kpi-sub">일반 ${s.normalKills.toLocaleString()} · <strong>☠ 보스 ${s.bossKills.toLocaleString()}</strong> (${s.killsPerHour.toLocaleString()}/h)</div>
        </div>

        <div class="hr-kpi-card">
          <div class="hr-kpi-label">⚖ 자동·일괄 장비 매각</div>
          <div class="hr-kpi-value sell">+${(s.autoSellGold + s.batchSellGold).toLocaleString()}</div>
          <div class="hr-kpi-sub">자동 ${s.autoSellCount}건${autoSellBreakdown ? ` (${escapeHtml(autoSellBreakdown)})` : ''} · 일괄 ${s.batchSellCount}건</div>
        </div>
      </div>

      <div class="hr-restock-banner">
        <div class="hr-restock-top">
          <strong>🔄 위기 귀환 & 자동 물약 보급 루프 요약</strong>
          <span>위기 귀환 <strong>${s.emergencyReturns}회</strong> · 보급 구매 <strong>${s.autoRestockRuns}회</strong> · 사냥터 복귀 <strong>${s.autoReturnTrips}회</strong> · 보급 지출 <strong>-${s.autoRestockSpentGold.toLocaleString()} 크로니아</strong></span>
        </div>
        <div class="hr-restock-items">보급 내역: ${restockItemsText}</div>
      </div>

      <div class="hr-two-col">
        <div class="hr-section-box">
          <div class="hr-section-title">🏆 주요 획득 장비 타임라인 (영웅 · 전설 · ✦감정 장비 ${s.notableEquips.length}건 / 총 가방 획득 ${s.equipLootCount}점)</div>
          <div class="hr-loot-list" data-preserve-scroll="true">${notableHtml}</div>
        </div>

        <div class="hr-section-box">
          <div class="hr-section-title">📦 획득 재료 · 비전 소모품 집계</div>
          ${materialsHtml}
        </div>
      </div>
    </div>
  `;
}

export function createHuntingReportPanelController({
  getState,
  getReportSnapshot,
  resetReport,
  openAutoSettings
} = {}) {
  let liveTimer = null;

  function render(containerEl) {
    if (!containerEl) return;
    const st = getState?.() || {};
    const snap = getReportSnapshot?.() || HuntingReportTracker.getSnapshot();
    const autoHunt = Boolean(st?.actorState?.autoHunt);
    const autoRestockEnabled = Boolean(st?.player?.autoSettings?.autoRestockEnabled);

    containerEl.innerHTML = buildHuntingReportHtml(snap, {
      autoHunt,
      autoRestockEnabled
    });

    const btnReset = containerEl.querySelector('#btnHuntReportReset');
    if (btnReset) {
      btnReset.onclick = () => {
        resetReport?.();
        render(containerEl);
      };
    }

    const btnAuto = containerEl.querySelector('#btnHuntReportOpenAuto');
    if (btnAuto) {
      btnAuto.onclick = () => {
        openAutoSettings?.();
      };
    }
  }

  function startAutoRefresh(containerEl) {
    stopAutoRefresh();
    liveTimer = setInterval(() => {
      if (!containerEl || !containerEl.isConnected) {
        stopAutoRefresh();
        return;
      }
      render(containerEl);
    }, 2000);
  }

  function stopAutoRefresh() {
    if (liveTimer) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
  }

  function close() {
    stopAutoRefresh();
  }

  return {
    render,
    startAutoRefresh,
    close
  };
}
