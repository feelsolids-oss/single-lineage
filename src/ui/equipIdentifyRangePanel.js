/* ==========================================================================
   equipIdentifyRangePanel.js - [Phase C28 · A안 전용 신설] 감정 능력치 최소~최대 수치표 창
   - 부위 그룹(무기 / 방어구·보조 / 장신구) 및 등급(영웅 / 전설)별 상세 부옵션(1~4줄) 최소~최대 수치 일람
   - 선택한 장비(미감정 또는 감정 완료)가 있을 경우 해당 부위의 등장 범위 및 내 장비 수치 위치·MAX 최고옵 배지 시각화
   - 미감정 장비 조회 중일 때는 창 내부에서도 즉시 [🔍 감정 주문서로 감정하기] 원클릭 실행 지원
   - DOM 비의존 순수 HTML 빌더(buildEquipIdentifyRangeModalHtml) 분리로 Node Vitest 완전 검증 지원
   ========================================================================== */

import {
  IDENTIFY_SCROLL_ITEM_ID,
  IDENTIFY_SCROLL_SHOP_PRICE,
  IDENTIFY_SLOT_GROUPS,
  IDENTIFY_SLOT_GROUP_META,
  evaluateEquipIdentify,
  buildIdentifyRangeCodexCatalog
} from '../core/equipIdentify.js';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 감정 능력치 최소~최대 수치표 모달 HTML을 순수 문자열로 생성한다.
 */
export function buildEquipIdentifyRangeModalHtml({
  slotGroupFilter = 'all',
  rarityFilter = 'all',
  inspectItem = null,
  inspectTemplate = null,
  player = null,
  isSafeZone = false,
  returnModal = null,
  identifyInFlight = false,
  feedback = null
} = {}) {
  const catalog = buildIdentifyRangeCodexCatalog({
    slotGroupFilter,
    rarityFilter,
    inspectItem,
    inspectTemplate
  });

  const scrollOwned = Math.max(
    0,
    Math.floor(Number(player?.consumables?.[IDENTIFY_SCROLL_ITEM_ID] || 0))
  );

  const groupTabs = [
    { id: 'all', label: '전체 부위' },
    { id: 'weapon', label: '⚔ 무기' },
    { id: 'armor', label: '🛡 방어구 · 보조' },
    { id: 'accessory', label: '💍 장신구' }
  ];

  const rarityTabs = [
    { id: 'all', label: '영웅 + 전설 비교' },
    { id: 'hero', label: '영웅 등급만' },
    { id: 'legend', label: '전설 등급만' }
  ];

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

    const inspectLinesHtml = !ic.identified
      ? `<div class="idr-unid-hint">🔍 현재 <strong>미감정 봉인</strong> 상태입니다. 감정 주문서 1장 사용 시 기존 8종 접두 각인 추첨과 함께 아래 <strong>[${escapeHtml(ic.slotGroupLabel)} · ${escapeHtml(ic.rarityLabel)}]</strong> 범위에서 중복 없는 부옵션 <strong>${ic.rarity === 'legend' ? '2~4줄' : '1~4줄'}</strong>이 서버에서 즉시 확정됩니다.</div>`
      : ic.formattedLines.length > 0
        ? `<div class="idr-rolled-lines">
            ${ic.formattedLines
              .map(
                (ln) => `
                <div class="idr-rolled-row ${ln.isMaxRoll ? 'is-max' : ''}">
                  <span class="idr-rolled-label" style="color:${escapeHtml(ln.color)};">
                    💠 ${escapeHtml(ln.label)} <strong>${escapeHtml(ln.formattedValue)}</strong>
                    ${ln.isMaxRoll ? '<span class="idr-max-badge">★ MAX 최고옵</span>' : ''}
                  </span>
                  <span class="idr-rolled-range">허용 범위: ${escapeHtml(ln.rangeText || '-')}</span>
                </div>
              `
              )
              .join('')}
          </div>`
        : `<div class="idr-unid-hint">기존 세이브·상점·제작으로 획득한 기본 감정 완료 장비입니다. (몬스터 드롭 미감정 영웅·전설 장비 감정 시 1~4줄 부옵션 부여)</div>`;

    const quickIdentifyBtnHtml = !ic.identified
      ? `<button
           type="button"
           class="btn-classic gold"
           data-idr-identify-now="${escapeHtml(ic.uid || '')}"
           ${evalRes.canIdentify && !identifyInFlight ? '' : 'disabled'}
         >
           ${
             identifyInFlight
               ? '🔍 비전 감정 진행 중...'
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
        ${inspectLinesHtml}
        ${!ic.identified && !evalRes.canIdentify && evalRes.reason ? `<div class="idr-warn-line">⚠ ${escapeHtml(evalRes.reason)}</div>` : ''}
      </div>
    `;
  }

  const heroLineProbText = catalog.lineProbabilities.hero
    .map((r) => `${r.lines}줄 ${r.weight}%`)
    .join(' · ');
  const legendLineProbText = catalog.lineProbabilities.legend
    .map((r) => `${r.lines}줄 ${r.weight}%`)
    .join(' · ');

  const showHeroCol = catalog.rarityFilter === 'all' || catalog.rarityFilter === 'hero';
  const showLegendCol = catalog.rarityFilter === 'all' || catalog.rarityFilter === 'legend';
  const showCurrentCol = Boolean(catalog.inspectContext && catalog.inspectContext.identified);

  const sectionsHtml = catalog.sections
    .map((sec) => {
      const rowsHtml = sec.rows
        .map((r) => {
          const isRolled = r.currentValue !== null;
          return `
            <tr class="${isRolled ? 'is-rolled-row' : ''}">
              <td class="idr-col-stat">
                <strong style="color:${escapeHtml(r.color)};">${escapeHtml(r.label)}</strong>
                <div class="idr-stat-desc">${escapeHtml(r.desc)}</div>
              </td>
              ${
                showHeroCol
                  ? `<td class="idr-col-range hero-col">${escapeHtml(r.heroRangeText)}</td>`
                  : ''
              }
              ${
                showLegendCol
                  ? `<td class="idr-col-range legend-col">${escapeHtml(r.legendRangeText)}</td>`
                  : ''
              }
              ${
                showCurrentCol
                  ? `<td class="idr-col-current">${
                      isRolled
                        ? `<strong style="color:${escapeHtml(r.color)};">${escapeHtml(r.currentFormatted)}</strong>${
                            r.isCurrentMax ? ' <span class="idr-max-badge">MAX</span>' : ''
                          }`
                        : '<span style="color:#64748b;">-</span>'
                    }</td>`
                  : ''
              }
            </tr>
          `;
        })
        .join('');

      return `
        <div class="idr-section-card" data-idr-section="${escapeHtml(sec.groupId)}">
          <div class="idr-section-head">
            <div>
              <strong>${escapeHtml(sec.label)}</strong>
              <span class="idr-section-slots">${escapeHtml(sec.slotsLabel)}</span>
            </div>
            <span class="idr-section-count">등장 후보 ${sec.optionCount}종</span>
          </div>
          <div class="idr-table-wrap">
            <table class="idr-range-table">
              <thead>
                <tr>
                  <th>상세 부옵션</th>
                  ${showHeroCol ? '<th class="hero-col">영웅 [최소 ~ 최대]</th>' : ''}
                  ${showLegendCol ? '<th class="legend-col">전설 [최소 ~ 최대]</th>' : ''}
                  ${showCurrentCol ? '<th>선택 장비 수치</th>' : ''}
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
          </div>
        </div>
      `;
    })
    .join('');

  const prefixPillsHtml = catalog.prefixCatalog
    .map(
      (af) =>
        `<span class="idr-prefix-chip" style="border-color:${escapeHtml(af.color)}; color:${escapeHtml(af.color)};">✦ <strong>${escapeHtml(af.prefix)}</strong>: ${escapeHtml(af.summary)}</span>`
    )
    .join('');

  const backBtnLabel =
    returnModal === 'equipment'
      ? '← 장착 장비창으로 돌아가기'
      : returnModal === 'inventory'
        ? '← 인벤토리 가방으로 돌아가기'
        : '🎒 인벤토리 가방 열기';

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
                ? `<button type="button" class="btn-classic" data-idr-go-shop="true" style="padding:4px 9px; font-size:11px;">🛒 잡화 상점 이동</button>`
                : ''
            }
            <button type="button" class="btn-classic gold" data-idr-return="${escapeHtml(returnModal || 'inventory')}" style="padding:4px 10px; font-size:11px;">${escapeHtml(backBtnLabel)}</button>
          </div>
        </div>
        <div class="idr-rule-grid">
          <div class="idr-rule-chip"><strong>미감정 대상:</strong> 영웅 · 전설 몬스터/보스 드롭 장비만</div>
          <div class="idr-rule-chip hero"><strong>영웅 부옵션(1~4줄):</strong> ${escapeHtml(heroLineProbText)}</div>
          <div class="idr-rule-chip legend"><strong>전설 부옵션(2~4줄):</strong> ${escapeHtml(legendLineProbText)}</div>
        </div>
        <div class="idr-reroll-notice">🔒 ${escapeHtml(catalog.rerollNotice)}</div>
      </div>

      ${feedbackHtml}
      ${inspectCardHtml}

      <div class="idr-filter-bar">
        <div class="idr-filter-group" role="tablist" aria-label="부위별 최소최대 수치 필터">
          ${groupTabs
            .map(
              (t) =>
                `<button type="button" class="idr-tab-btn ${catalog.slotGroupFilter === t.id ? 'active' : ''}" data-idr-group="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>`
            )
            .join('')}
        </div>
        <div class="idr-filter-group" role="tablist" aria-label="등급별 최소최대 수치 필터">
          ${rarityTabs
            .map(
              (t) =>
                `<button type="button" class="idr-tab-btn ${catalog.rarityFilter === t.id ? 'active' : ''}" data-idr-rarity="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>`
            )
            .join('')}
        </div>
      </div>

      <div class="idr-sections-stack">
        ${sectionsHtml}
      </div>

      <div class="idr-prefix-box">
        <div class="idr-prefix-head">✦ A안 동시 유지 — 기존 8종 감정 접두 옵션 일람 (감정 시 함께 발현 가능)</div>
        <div class="idr-prefix-grid">${prefixPillsHtml}</div>
      </div>
    </div>
  `;
}

/**
 * 감정 능력치 최소~최대 수치표 모달 컨트롤러
 */
export function createEquipIdentifyRangePanelController({
  getState,
  getItemsById,
  getEquipTemplates,
  onIdentifyEquip,
  onNavigateModal
} = {}) {
  let slotGroupFilter = 'all';
  let rarityFilter = 'all';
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
      slotGroupFilter = 'all';
      rarityFilter = 'all';
      returnModal = 'inventory';
      return;
    }
    if (typeof ctx === 'string') {
      if (IDENTIFY_SLOT_GROUPS.includes(ctx)) {
        slotGroupFilter = ctx;
      } else {
        inspectUid = ctx;
      }
      return;
    }
    if (typeof ctx === 'object') {
      inspectUid = ctx.uid || ctx.item?.uid || null;
      returnModal = ctx.returnModal || 'inventory';
      if (ctx.slotGroup && (ctx.slotGroup === 'all' || IDENTIFY_SLOT_GROUPS.includes(ctx.slotGroup))) {
        slotGroupFilter = ctx.slotGroup;
      } else if (ctx.item) {
        const s = String(ctx.item.slot || '').toLowerCase();
        if (s === 'weapon') slotGroupFilter = 'weapon';
        else if (s === 'ring' || s === 'ring1' || s === 'ring2' || s === 'necklace') {
          slotGroupFilter = 'accessory';
        } else if (s) {
          slotGroupFilter = 'armor';
        }
      } else {
        slotGroupFilter = 'all';
      }
      rarityFilter = ctx.rarityFilter || 'all';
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
      slotGroupFilter,
      rarityFilter,
      inspectItem,
      inspectTemplate,
      player,
      isSafeZone,
      returnModal,
      identifyInFlight,
      feedback
    });

    containerEl.querySelectorAll('[data-idr-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        slotGroupFilter = btn.dataset.idrGroup || 'all';
        render(containerEl);
      });
    });

    containerEl.querySelectorAll('[data-idr-rarity]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rarityFilter = btn.dataset.idrRarity || 'all';
        render(containerEl);
      });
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
            const linesTxt = (res.formattedLines || []).map((l) => l.text).join(' · ');
            feedback = {
              tone: 'ok',
              text: `🔍 [${res.fullName}] 감정 완료! 부옵션 ${res.lineCount}줄 확정: ${linesTxt}`
            };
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
