/* ==========================================================================
   equipIdentifyRangePanel.js - [Phase C29] 감정 완료 전용 결과 팝업 & 고가독성 접두 5단계(최소~최대) 수치표 창
   - 1) buildIdentifyResultPopupHtml: 감정 주문서 사용 직후 중앙에 팝업으로 띄우는 결과 창
        (발현 접두 · 1~5단계 · 확정 능력치 · 최소 수치[1단계] ~ 최대 수치[5단계] 및 5단계 구간 비교 바 표시)
   - 2) buildEquipIdentifyRangeModalHtml: 복잡한 다중 테이블을 단일 8종 × 5단계 큰 글씨 표 한 장으로 통합한
        전용 최소~최대 수치표 모달
   - DOM 비의존 순수 HTML 빌더 분리로 Node Vitest 완전 검증 지원
   ========================================================================== */

import {
  IDENTIFY_SCROLL_ITEM_ID,
  IDENTIFY_SCROLL_SHOP_PRICE,
  evaluateEquipIdentify,
  buildIdentifyResultPopupModel,
  buildIdentifyRangeCodexCatalog
} from '../core/equipIdentify.js';
import {
  HERO_REFORGE_CRONIA_COST,
  LEGEND_REFORGE_CRONIA_COST
} from '../core/equipLockAndReforge.js';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 감정 완료 직후 화면 중앙에 띄우는 전용 [감정 결과 팝업] HTML 생성기
 * - 발현된 접두어와 단계(1~5단계), 그리고 해당 접두어의 [최소 수치 ~ 최대 수치]를 큼직하게 표시한다.
 */
export function buildIdentifyResultPopupHtml(rawPopupModel = {}) {
  const vm =
    rawPopupModel && Array.isArray(rawPopupModel.steps)
      ? rawPopupModel
      : buildIdentifyResultPopupModel(rawPopupModel || {});

  const stepsHtml = (vm.steps || [])
    .map(
      (st) => `
        <div class="idpop-step-cell ${st.isActive ? 'is-active' : ''} ${st.isMax ? 'is-max' : ''}">
          <div class="idpop-step-tier">${escapeHtml(st.tierLabel)}${st.isMax ? ' MAX' : ''}</div>
          <div class="idpop-step-val">${escapeHtml(st.summary)}</div>
        </div>
      `
    )
    .join('');

  return `
    <div class="identify-result-popup-card rarity-${escapeHtml(vm.rarity)} ${vm.isMaxTier ? 'is-max-tier' : ''}" data-identify-result-popup="true" role="dialog" aria-modal="true" aria-label="장비 감정 결과">
      <div class="idpop-header">
        <div class="idpop-badge-row">
          <span class="idr-rarity-pill rarity-${escapeHtml(vm.rarity)}">${escapeHtml(vm.rarityLabel)} 장비 감정 완료</span>
          <span class="idpop-scroll-left">남은 감정 주문서: ${vm.scrollRemaining.toLocaleString()}장</span>
        </div>
        <h3 class="idpop-item-title">${escapeHtml(vm.fullName)}</h3>
      </div>

      <div class="idpop-main-hero" style="border-color:${escapeHtml(vm.color)};">
        <div class="idpop-prefix-line">
          <span class="idpop-prefix-name" style="color:${escapeHtml(vm.color)};">✦ [${escapeHtml(vm.prefix)}] 각인 발현</span>
          <span class="idpop-tier-pill ${vm.isMaxTier ? 'is-max' : ''}" style="border-color:${escapeHtml(vm.tierColor)}; color:${vm.isMaxTier ? '#1c1917' : escapeHtml(vm.tierColor)};">
            ${vm.isMaxTier ? '👑 5단계 MAX 최고옵!' : `${escapeHtml(vm.tierLabel)} (${escapeHtml(vm.tierGradeLabel)})`}
          </span>
        </div>
        <div class="idpop-confirmed-stat" style="color:${escapeHtml(vm.color)};">
          ${escapeHtml(vm.currentSummary)}
        </div>
      </div>

      <div class="idpop-minmax-box" data-idpop-minmax="true">
        <div class="idpop-minmax-col">
          <span class="idpop-minmax-label">최소 수치 (1단계)</span>
          <strong class="idpop-minmax-val is-min">${escapeHtml(vm.minSummary)}</strong>
        </div>
        <div class="idpop-minmax-arrow" aria-hidden="true">▶</div>
        <div class="idpop-minmax-col is-current" style="border-color:${escapeHtml(vm.color)};">
          <span class="idpop-minmax-label">내 감정 수치 (${escapeHtml(vm.tierLabel)})</span>
          <strong class="idpop-minmax-val" style="color:${escapeHtml(vm.color)};">${escapeHtml(vm.currentSummary)}</strong>
        </div>
        <div class="idpop-minmax-arrow" aria-hidden="true">▶</div>
        <div class="idpop-minmax-col">
          <span class="idpop-minmax-label">최대 수치 (5단계)</span>
          <strong class="idpop-minmax-val is-max">${escapeHtml(vm.maxSummary)}</strong>
        </div>
      </div>

      <div class="idpop-steps-wrap">
        <div class="idpop-steps-caption">[${escapeHtml(vm.prefix)}] 1단계(최소) ~ 5단계(최대) 구간표</div>
        <div class="idpop-steps-grid">
          ${stepsHtml}
        </div>
      </div>

      <div class="idpop-footer">
        <button type="button" class="btn-classic arcane" data-idpop-open-table="${escapeHtml(vm.uid || '')}">📊 전체 8종 최소~최대 수치표</button>
        <button type="button" class="btn-classic gold idpop-confirm-btn" data-idpop-close="true">확인</button>
      </div>
    </div>
  `;
}

/**
 * 고가독성 단일 표 [감정 접두 8종 × 5단계(최소~최대) 수치표] 모달 HTML 생성기
 */
export function buildEquipIdentifyRangeModalHtml({
  inspectItem = null,
  inspectTemplate = null,
  player = null,
  isSafeZone = false,
  returnModal = null,
  identifyInFlight = false,
  feedback = null
} = {}) {
  const catalog = buildIdentifyRangeCodexCatalog({
    inspectItem,
    inspectTemplate
  });

  const scrollOwned = Math.max(
    0,
    Math.floor(Number(player?.consumables?.[IDENTIFY_SCROLL_ITEM_ID] || 0))
  );

  const feedbackHtml = feedback?.text
    ? `<div class="idr-feedback-banner tone-${escapeHtml(feedback.tone || 'ok')}" data-idr-feedback="true">${escapeHtml(feedback.text)}</div>`
    : '';

  let inspectCardHtml = '';
  if (catalog.inspectContext) {
    const ic = catalog.inspectContext;
    const evalRes = evaluateEquipIdentify({
      item: inspectItem,
      template: inspectTemplate,
      player
    });

    const inspectBodyHtml = !ic.identified
      ? `<div class="idr-unid-hint">
           🔍 현재 <strong>미감정 봉인</strong> 상태입니다. 감정 주문서 1장 사용 시 아래 8종 접두 각인 중 1종과 <strong>1단계(최소) ~ 5단계(최대)</strong> 수치가 확정되며 결과 팝업이 표시됩니다.
         </div>`
      : ic.affix
        ? `<div class="idr-current-affix-strip">
             <div class="idr-current-main" style="color:${escapeHtml(ic.affix.color)};">
               ✦ 현재 각인: <strong>[${escapeHtml(ic.affix.prefix)}] ${ic.affix.tier}단계</strong> — <strong>${escapeHtml(ic.affix.summary)}</strong>
               ${ic.affix.isMaxTier ? '<span class="idr-max-badge">★ MAX 최고옵</span>' : ''}
             </div>
             <div class="idr-current-range">
               최소 수치(1단계): <strong>${escapeHtml(ic.affix.minSummary)}</strong> &nbsp;~&nbsp; 최대 수치(5단계): <strong style="color:#fde047;">${escapeHtml(ic.affix.maxSummary)}</strong>
             </div>
           </div>`
        : `<div class="idr-unid-hint">접두 각인이 없는 기본 장비입니다. [🔮 감정 재연마]를 실행하면 8종 접두와 1~5단계 수치를 부여할 수 있습니다.</div>`;

    const quickIdentifyBtnHtml = !ic.identified
      ? `<button
           type="button"
           class="btn-classic gold"
           data-idr-identify-now="${escapeHtml(ic.uid || '')}"
           ${evalRes.canIdentify && !identifyInFlight ? '' : 'disabled'}
         >
           ${
             identifyInFlight
               ? '🔍 장비 감정 진행 중...'
               : `🔍 지금 감정 주문서로 감정하기 (보유 ${scrollOwned}장)`
           }
         </button>`
      : '';

    inspectCardHtml = `
      <div class="idr-inspect-card rarity-${escapeHtml(ic.rarity)}" data-idr-inspect-card="true">
        <div class="idr-inspect-head">
          <div>
            <span class="idr-rarity-pill rarity-${escapeHtml(ic.rarity)}">${escapeHtml(ic.rarityLabel)}</span>
            <span class="idr-group-pill">${escapeHtml(ic.slotGroupLabel)}</span>
            <strong class="idr-inspect-title">${escapeHtml(ic.displayName)}</strong>
          </div>
          ${quickIdentifyBtnHtml}
        </div>
        ${inspectBodyHtml}
        ${!ic.identified && !evalRes.canIdentify && evalRes.reason ? `<div class="idr-warn-line">⚠ ${escapeHtml(evalRes.reason)}</div>` : ''}
      </div>
    `;
  }

  const heroProbText = catalog.tierProbabilities.hero
    .map((r) => `${r.tier}단계 ${r.weight}%`)
    .join(' · ');
  const legendProbText = catalog.tierProbabilities.legend
    .map((r) => `${r.tier}단계 ${r.weight}%`)
    .join(' · ');

  const rowsHtml = catalog.rows
    .map((row) => {
      const cellsHtml = row.tiers
        .map(
          (cell) => `
            <td class="idr-t5-cell tier-${cell.tier} ${cell.isCurrentCell ? 'is-my-tier' : ''}">
              <div class="idr-t5-val">${escapeHtml(cell.summary)}</div>
              ${cell.isCurrentCell ? '<div class="idr-my-tier-tag">★ 내 장비</div>' : ''}
            </td>
          `
        )
        .join('');

      return `
        <tr class="${row.isCurrentRow ? 'is-current-affix-row' : ''}">
          <td class="idr-t5-prefix-col">
            <strong class="idr-t5-prefix-name" style="color:${escapeHtml(row.color)};">✦ ${escapeHtml(row.prefix)}</strong>
            <div class="idr-t5-stat-sub">${escapeHtml(row.statLabel)}</div>
          </td>
          ${cellsHtml}
        </tr>
      `;
    })
    .join('');

  const backBtnLabel =
    returnModal === 'equipment'
      ? '← 장착 장비창으로'
      : returnModal === 'inventory'
        ? '← 인벤토리 가방으로'
        : '🎒 인벤토리 열기';

  return `
    <div class="identify-range-modal-root" data-identify-range-modal="true">
      <div class="idr-top-summary">
        <div class="idr-top-row">
          <div class="idr-scroll-badge">
            📜 감정 주문서 보유: <strong>${scrollOwned.toLocaleString()}장</strong>
            <span class="idr-shop-only-tag">도라의 잡화 상점 단독 판매 (${IDENTIFY_SCROLL_SHOP_PRICE.toLocaleString()} 뎅)</span>
          </div>
          <div class="idr-top-actions">
            ${
              isSafeZone
                ? `<button type="button" class="btn-classic" data-idr-go-shop="true">🛒 잡화 상점 이동</button>`
                : ''
            }
            <button type="button" class="btn-classic gold" data-idr-return="${escapeHtml(returnModal || 'inventory')}">${escapeHtml(backBtnLabel)}</button>
          </div>
        </div>
        <div class="idr-rule-grid">
          <div class="idr-rule-chip hero"><strong>영웅 단계 확률:</strong> ${escapeHtml(heroProbText)}</div>
          <div class="idr-rule-chip legend"><strong>전설 단계 확률:</strong> ${escapeHtml(legendProbText)}</div>
          <div class="idr-rule-chip"><strong>🔮 엔드 재연마(리롤):</strong> 영웅 ${HERO_REFORGE_CRONIA_COST.toLocaleString()} 뎅 · 전설 ${LEGEND_REFORGE_CRONIA_COST.toLocaleString()} 뎅</div>
        </div>
      </div>

      ${feedbackHtml}
      ${inspectCardHtml}

      <div class="idr-section-card">
        <div class="idr-section-head">
          <strong>📊 접두 각인 8종 × 1~5단계 (최소 ~ 최대) 한눈에 보기</strong>
          <span class="idr-section-count">1단계 = 최소 수치 · 5단계 = 최대 수치(MAX)</span>
        </div>
        <div class="idr-table-wrap">
          <table class="idr-tier5-table">
            <thead>
              <tr>
                <th>접두 각인</th>
                <th class="col-min">1단계 (최소)</th>
                <th>2단계 (표준)</th>
                <th>3단계 (상급)</th>
                <th>4단계 (최상급)</th>
                <th class="col-max">5단계 (최대 MAX)</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

/**
 * 감정 접두 5단계 최소~최대 수치표 모달 컨트롤러
 */
export function createEquipIdentifyRangePanelController({
  getState,
  getItemsById,
  getEquipTemplates,
  onIdentifyEquip,
  onShowResultPopup,
  onNavigateModal
} = {}) {
  let inspectUid = null;
  let returnModal = 'inventory';
  let identifyInFlight = false;
  let feedback = null;
  let activeContainer = null;

  function findEquipByUid(player, uid) {
    if (!player || !uid) return null;
    for (const eq of Object.values(player.equipment || {})) {
      if (eq && eq.uid === uid) return eq;
    }
    for (const eq of player.bagEquips || []) {
      if (eq && eq.uid === uid) return eq;
    }
    for (const eq of player.warehouse?.equips || []) {
      if (eq && eq.uid === uid) return eq;
    }
    return null;
  }

  function openWithContext(ctx = null) {
    feedback = null;
    if (!ctx) {
      inspectUid = null;
      returnModal = 'inventory';
      return;
    }
    if (typeof ctx === 'string') {
      inspectUid = ctx;
      return;
    }
    if (typeof ctx === 'object') {
      inspectUid = ctx.uid || ctx.item?.uid || null;
      returnModal = ctx.returnModal || 'inventory';
    }
  }

  function close() {
    activeContainer = null;
    identifyInFlight = false;
    feedback = null;
  }

  function render(containerEl = activeContainer) {
    if (!containerEl) return;
    activeContainer = containerEl;
    const st = getState?.() || {};
    const player = st.player || null;
    const equipTemplates = getEquipTemplates?.() || {};
    const itemsById = getItemsById?.() || {};

    const inspectItem = inspectUid ? findEquipByUid(player, inspectUid) : null;
    const itemId = inspectItem?.templateId || inspectItem?.itemId || '';
    const inspectTemplate = itemId ? equipTemplates[itemId] || itemsById[itemId] || null : null;
    const isSafeZone = player?.mapId === 'whisper_isle' || player?.mapId === 'village';

    containerEl.innerHTML = buildEquipIdentifyRangeModalHtml({
      inspectItem,
      inspectTemplate,
      player,
      isSafeZone,
      returnModal,
      identifyInFlight,
      feedback
    });

    const btnShop = containerEl.querySelector('[data-idr-go-shop]');
    if (btnShop) {
      btnShop.addEventListener('click', () => {
        onNavigateModal?.('shop', 'consumables');
      });
    }

    const btnReturn = containerEl.querySelector('[data-idr-return]');
    if (btnReturn) {
      btnReturn.addEventListener('click', () => {
        const target = btnReturn.dataset.idrReturn || 'inventory';
        onNavigateModal?.(target, inspectUid);
      });
    }

    const btnIdentifyNow = containerEl.querySelector('[data-idr-identify-now]');
    if (btnIdentifyNow) {
      btnIdentifyNow.addEventListener('click', async () => {
        const uid = btnIdentifyNow.dataset.idrIdentifyNow;
        if (!uid || identifyInFlight || typeof onIdentifyEquip !== 'function') return;
        identifyInFlight = true;
        render(containerEl);
        try {
          const res = await onIdentifyEquip(uid);
          if (res?.ok) {
            inspectUid = res.uid || uid;
            const af = res.newAffix;
            feedback = {
              tone: 'ok',
              text: `✨ [${res.fullName}] 감정 완료! [${af?.prefix || '감정'} ${res.affixTier}단계] ${af?.summary || ''} (최소 ${af?.minSummary || '-'} ~ 최대 ${af?.maxSummary || '-'})`
            };
            if (res.popupModel) {
              onShowResultPopup?.(res.popupModel);
            }
          } else {
            feedback = {
              tone: 'err',
              text: `⚠ ${res?.error || '장비 감정에 실패했습니다.'}`
            };
          }
        } finally {
          identifyInFlight = false;
          if (activeContainer === containerEl) {
            render(containerEl);
          }
        }
      });
    }
  }

  return {
    openWithContext,
    close,
    render
  };
}
