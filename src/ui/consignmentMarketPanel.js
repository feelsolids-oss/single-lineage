/* ==========================================================================
   consignmentMarketPanel.js - [Phase C21] 속삭임 섬 무인 위탁 거래소 모달 컨트롤러
   - 탭 1 (⚖ 장터 매물 검색): 전체/무기/방어구/장신구/재료/비전서 필터, 등급·감정 옵션·정렬,
     검색어 한글 IME 포커스 보존 부분 갱신, 즉시 구매 확정
   - 탭 2 (📦 물품 위탁 등록): 속삭임 섬 안전지대 검증, 잠금(🔒)·귀속·착용 보호 표시,
     추천가 프리셋 및 실시간 수수료(기본 5% / 성소 수호 결의단 3%)·실수령액 미리보기
   - 탭 3 (📋 내 위탁 관리): 게시 중 매물 1클릭 회수, 최근 판매 완료(우편 정산) 이력 확인
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { mountPixelIconInElement } from '../gfx/uiAtlas.js';
import { MODAL_SPLIT_CLASSES } from './layoutMode.js';
import { EQUIP_AFFIX_LIST, getEquipAffix } from '../core/equipAffixes.js';
import {
  MARKET_MIN_PRICE,
  MARKET_MAX_PRICE,
  MARKET_MAX_ACTIVE_LISTINGS,
  MARKET_LISTING_DURATION_HOURS,
  MARKET_CATEGORY_TABS,
  MARKET_RARITY_TABS,
  MARKET_SORT_OPTIONS,
  isMarketSafeZone,
  computeMarketFee,
  suggestMarketAskPrice,
  evaluateMarketListing,
  evaluateMarketPurchase,
  filterAndSortMarketListings
} from '../core/consignmentMarket.js';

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
  return tpl?.iconType || tpl?.sprite || (tpl?.slot ? 'sword' : 'potion_red');
}

function formatEquipStatsSummary(itemId, enhance = 0, affixId = null) {
  const tpl = GameData.EQUIP_TEMPLATES?.[itemId] || GameData.ITEMS?.[itemId] || null;
  if (!tpl) return '';
  const parts = [];
  const baseAtk = Number(tpl.atk || 0);
  const baseDef = Number(tpl.def || 0);
  const bonusHp = Number(tpl.bonusHp || tpl.hpBonus || 0);
  const bonusMp = Number(tpl.bonusMp || tpl.mpBonus || 0);
  if (baseAtk > 0 || tpl.slot === 'weapon') {
    const enhBonus = tpl.slot === 'weapon' ? enhance * 2 : 0;
    if (baseAtk + enhBonus > 0) parts.push(`공격 +${baseAtk + enhBonus}`);
  }
  if (baseDef > 0 || (tpl.slot && tpl.slot !== 'weapon')) {
    const enhDef = tpl.slot && tpl.slot !== 'weapon' ? enhance : 0;
    if (baseDef + enhDef > 0) parts.push(`방어 +${baseDef + enhDef}`);
  }
  if (bonusHp > 0) parts.push(`최대 HP +${bonusHp}`);
  if (bonusMp > 0) parts.push(`최대 MP +${bonusMp}`);
  if (Number(tpl.reqLevel) > 1) parts.push(`요구 Lv.${tpl.reqLevel}`);
  const affix = affixId ? getEquipAffix(affixId) : null;
  if (affix?.summary) parts.push(`✦ ${affix.prefix}: ${affix.summary}`);
  return parts.join(' · ');
}

export function createConsignmentMarketPanelController({
  getState,
  getLayoutState,
  getMarketState,
  fetchMarketBoard,
  registerListing,
  buyListing,
  cancelListing,
  openMailModal
} = {}) {
  let modeTab = 'browse'; // 'browse' | 'register' | 'mine'
  let categoryFilter = 'all';
  let rarityFilter = 'all';
  let affixFilter = 'all';
  let sortBy = 'newest';
  let onlyAffordable = false;
  let hideMine = false;
  let searchQuery = '';
  let selectedListingId = '';
  let selectedRegisterKey = '';
  let registerQty = 1;
  let registerAskPrice = 1000;
  let loading = false;
  let actionBusy = false;
  let feedback = null; // { tone: 'ok' | 'warn' | 'err', text: string }
  let activeContainer = null;

  function openWithContext(ctxParam = null) {
    feedback = null;
    if (ctxParam === 'register' || ctxParam === 'mine' || ctxParam === 'browse') {
      modeTab = ctxParam;
    } else if (typeof ctxParam === 'string' && ctxParam.startsWith('register:')) {
      modeTab = 'register';
      const targetHint = ctxParam.slice('register:'.length).trim();
      if (targetHint) {
        selectedRegisterKey = targetHint;
      }
    }
  }

  function close() {
    activeContainer = null;
    loading = false;
    actionBusy = false;
  }

  function isBusy() {
    return Boolean(loading || actionBusy);
  }

  async function refreshFromServer(containerEl = activeContainer, { silent = false } = {}) {
    if (loading) return;
    loading = true;
    if (!silent && containerEl) render(containerEl);
    try {
      const res = await fetchMarketBoard?.({ limit: 90 });
      if (res && res.ok === false) {
        feedback = {
          tone: 'err',
          text: res.error || '위탁 거래소 목록을 불러오지 못했습니다.'
        };
      }
    } finally {
      loading = false;
      if (activeContainer && (!containerEl || containerEl === activeContainer)) {
        render(activeContainer);
      }
    }
  }

  function updateCurrencyOnly(curValue) {
    if (!activeContainer) return;
    const clean = Math.max(0, Math.floor(Number(curValue) || 0));
    activeContainer.querySelectorAll('[data-market-cur-display="true"]').forEach((el) => {
      el.textContent = `${clean.toLocaleString()} 뎅`;
    });
  }

  function mountIconsIn(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll('[data-mkt-icon]').forEach((box) => {
      mountPixelIconInElement(box, resolveItemIconKey(box.dataset.mktIcon), Number(box.dataset.mktIconSize || 24));
    });
  }

  function buildBrowseListItemsHtml(filteredListings, selectedId, playerCur) {
    if (loading && filteredListings.length === 0) {
      return `<div class="cm-empty-box">⏳ 속삭임 섬 위탁 장부의 매물을 불러오는 중입니다...</div>`;
    }
    if (filteredListings.length === 0) {
      return `<div class="cm-empty-box">조건에 맞는 위탁 매물이 없습니다. 검색어나 필터를 완화하거나 <strong>[📦 물품 위탁 등록]</strong> 탭에서 첫 매물을 등록해 보세요.</div>`;
    }

    return filteredListings
      .map((row) => {
        const isSel = row.listingId === selectedId;
        const canAfford = playerCur >= row.askPrice;
        const qtyBadge = row.qty > 1 ? `<span class="cm-qty-pill">x${row.qty.toLocaleString()}</span>` : '';
        const unitText =
          row.qty > 1 ? `<span class="cm-unit-sub">(개당 ${row.unitPrice.toLocaleString()})</span>` : '';
        const mineBadge = row.isMine
          ? `<span class="cm-tag-pill mine">내 매물</span>`
          : '';
        return `
          <button
            type="button"
            class="cm-listing-row rarity-${escapeHtml(row.rarity)} ${isSel ? 'is-selected' : ''}"
            data-mkt-select-listing="${escapeHtml(row.listingId)}"
          >
            <span class="cm-icon-frame rarity-${escapeHtml(row.rarity)}" data-mkt-icon="${escapeHtml(row.itemId)}" data-mkt-icon-size="26"></span>
            <div class="cm-row-body">
              <div class="cm-row-title-line">
                <span class="cm-rarity-tag rarity-${escapeHtml(row.rarity)}">${escapeHtml(row.rarityLabel)}</span>
                <strong class="cm-item-name rarity-text-${escapeHtml(row.rarity)}">${escapeHtml(row.fullName)}</strong>
                ${qtyBadge}
                ${mineBadge}
              </div>
              <div class="cm-row-sub-line">
                <span>${escapeHtml(row.slotLabel)}</span>
                ${row.isEquip && row.identified === false ? `<span class="cm-affix-chip" style="color:#fde047;">🔍 미감정 봉인</span>` : ''}
                ${row.affixSummary ? `<span class="cm-affix-chip">✦ ${escapeHtml(row.affixSummary)}</span>` : ''}
                ${row.randomStatsSummary ? `<span class="cm-affix-chip" style="color:#67e8f9;">💠 ${escapeHtml(row.randomStatsSummary)}</span>` : ''}
                <span>판매자: ${escapeHtml(row.sellerName)}</span>
                <span>⏳ ${row.remainingHours}시간</span>
              </div>
            </div>
            <div class="cm-row-price-col">
              <strong class="cm-price-val ${!row.isMine && !canAfford ? 'is-short' : ''}">${row.askPrice.toLocaleString()}</strong>
              <span class="cm-price-unit">뎅 ${unitText}</span>
            </div>
          </button>
        `;
      })
      .join('');
  }

  function buildBrowseDetailHtml(selectedRow, st) {
    if (!selectedRow) {
      return `
        <div class="cm-inspector-empty">
          <div class="cm-empty-title">⚖ 매물을 선택하세요</div>
          <p>좌측 목록에서 위탁 매물을 클릭하면 장비 능력치·감정 옵션·개당 단가를 확인하고 즉시 구매할 수 있습니다.</p>
          <p class="cm-tip-line">💡 구매 즉시 가방으로 아이템이 지급되며, 판매 대금은 판매자의 <strong>에스크로 우편함</strong>으로 안전하게 정산됩니다.</p>
        </div>
      `;
    }

    const player = st?.player;
    const callerId = String(st?.activeCharacterId || player?.characterId || '');
    const buyEval = evaluateMarketPurchase({
      buyer: player,
      buyerCharacterId: callerId,
      listing: selectedRow
    });
    const statsText = formatEquipStatsSummary(
      selectedRow.itemId,
      selectedRow.enhance,
      selectedRow.affixId
    );
    const tplDesc = GameData.ITEMS?.[selectedRow.itemId]?.desc || '';
    const curVal = Math.max(0, Math.floor(Number(player?.cur ?? player?.gold ?? 0)));

    return `
      <div class="cm-inspector-card">
        <div class="cm-insp-head">
          <span class="cm-icon-frame lg rarity-${escapeHtml(selectedRow.rarity)}" data-mkt-icon="${escapeHtml(selectedRow.itemId)}" data-mkt-icon-size="30"></span>
          <div class="cm-insp-head-meta">
            <div class="cm-insp-badges">
              <span class="cm-rarity-tag rarity-${escapeHtml(selectedRow.rarity)}">${escapeHtml(selectedRow.rarityLabel)}</span>
              <span class="cm-slot-tag">${escapeHtml(selectedRow.slotLabel)}</span>
              ${selectedRow.qty > 1 ? `<span class="cm-qty-pill">수량 ${selectedRow.qty.toLocaleString()}개</span>` : ''}
            </div>
            <h3 class="cm-insp-title rarity-text-${escapeHtml(selectedRow.rarity)}">${escapeHtml(selectedRow.fullName)}</h3>
          </div>
        </div>

        ${statsText ? `<div class="cm-stats-box">${escapeHtml(statsText)}</div>` : ''}
        ${
          selectedRow.isEquip && selectedRow.identified === false
            ? `<div class="cm-stats-box" style="color:#fde047; border-color:rgba(250,204,21,0.45);">🔍 미감정 영웅·전설 장비 — 구매 후 [감정 주문서]로 접두 각인 및 1~4줄 상세 부옵션을 해방할 수 있습니다.</div>`
            : selectedRow.randomStatsSummary
              ? `<div class="cm-stats-box" style="color:#67e8f9;">💠 상세 부옵션: ${escapeHtml(selectedRow.randomStatsSummary)}</div>`
              : ''
        }
        ${tplDesc ? `<div class="cm-desc-box">${escapeHtml(tplDesc)}</div>` : ''}

        <div class="cm-receipt-box">
          <div class="cm-receipt-row">
            <span>판매 영웅</span>
            <strong>${escapeHtml(selectedRow.sellerName)}${selectedRow.isMine ? ' (본인)' : ''}</strong>
          </div>
          <div class="cm-receipt-row">
            <span>남은 게시 기한</span>
            <span>약 ${selectedRow.remainingHours}시간</span>
          </div>
          ${
            selectedRow.qty > 1
              ? `<div class="cm-receipt-row"><span>개당 단가</span><span>${selectedRow.unitPrice.toLocaleString()} 뎅</span></div>`
              : ''
          }
          <div class="cm-receipt-row total">
            <span>즉시 구매 총액</span>
            <strong class="gold">${selectedRow.askPrice.toLocaleString()} 뎅</strong>
          </div>
          ${
            !selectedRow.isMine
              ? `<div class="cm-receipt-row">
                   <span>구매 후 잔여 뎅</span>
                   <strong class="${curVal >= selectedRow.askPrice ? 'ok' : 'err'}">${(curVal - selectedRow.askPrice).toLocaleString()} 뎅</strong>
                 </div>`
              : ''
          }
        </div>

        ${
          selectedRow.isMine
            ? `
              <div class="cm-guard-note">본인이 등록한 매물입니다. 수수료 손실 없이 언제든 가방으로 회수할 수 있습니다.</div>
              <button type="button" class="btn-classic cm-primary-btn" id="btnMarketCancelSelected" ${actionBusy ? 'disabled' : ''}>
                ↩ 등록 취소 · 가방으로 회수
              </button>
            `
            : `
              ${!buyEval.canBuy ? `<div class="cm-guard-note err">⚠ ${escapeHtml(buyEval.reason)}</div>` : ''}
              <button
                type="button"
                class="btn-classic gold cm-primary-btn"
                id="btnMarketBuySelected"
                ${!buyEval.canBuy || actionBusy ? 'disabled' : ''}
              >
                💰 ${selectedRow.askPrice.toLocaleString()} 뎅 즉시 구매
              </button>
            `
        }
      </div>
    `;
  }

  function renderBrowseView(bodyHost, st, mbs) {
    const player = st?.player;
    const playerCur = Math.max(0, Math.floor(Number(player?.cur ?? player?.gold ?? 0)));
    const isSplit = Boolean(getLayoutState?.()?.isSplitModal);

    const getFiltered = () =>
      filterAndSortMarketListings(mbs.listings, {
        query: searchQuery,
        category: categoryFilter,
        rarity: rarityFilter,
        affixId: affixFilter,
        onlyAffordable,
        hideMine,
        buyerCur: playerCur,
        sortBy
      });

    let filtered = getFiltered();
    if (!selectedListingId || !filtered.some((r) => r.listingId === selectedListingId)) {
      selectedListingId = filtered[0]?.listingId || '';
    }
    const selectedRow = filtered.find((r) => r.listingId === selectedListingId) || null;

    const catButtons = MARKET_CATEGORY_TABS.map(
      (c) =>
        `<button type="button" class="cm-chip-btn ${categoryFilter === c.id ? 'active' : ''}" data-mkt-cat="${escapeHtml(c.id)}">${escapeHtml(c.label)}</button>`
    ).join('');

    const rarityButtons = MARKET_RARITY_TABS.map(
      (r) =>
        `<button type="button" class="cm-chip-btn ${rarityFilter === r.id ? 'active' : ''}" data-mkt-rarity="${escapeHtml(r.id)}">${escapeHtml(r.label)}</button>`
    ).join('');

    const affixOptions = [
      `<option value="all" ${affixFilter === 'all' ? 'selected' : ''}>전체 감정 옵션</option>`,
      `<option value="any_affix" ${affixFilter === 'any_affix' ? 'selected' : ''}>✦ 감정 옵션 보유만</option>`,
      ...EQUIP_AFFIX_LIST.map(
        (af) =>
          `<option value="${escapeHtml(af.id)}" ${affixFilter === af.id ? 'selected' : ''}>✦ ${escapeHtml(af.prefix)} (${escapeHtml(af.summary)})</option>`
      )
    ].join('');

    const sortOptions = MARKET_SORT_OPTIONS.map(
      (s) =>
        `<option value="${escapeHtml(s.id)}" ${sortBy === s.id ? 'selected' : ''}>${escapeHtml(s.label)}</option>`
    ).join('');

    bodyHost.innerHTML = `
      <div class="cm-filter-panel">
        <div class="cm-search-row">
          <input
            type="text"
            id="inputMarketSearch"
            class="cm-search-input"
            placeholder="매물 검색 (아이템명 · 판매자 · +7 · 흡혈...)"
            value="${escapeHtml(searchQuery)}"
            autocomplete="off"
          />
          <select id="selectMarketAffix" class="cm-select" aria-label="감정 접두 필터">${affixOptions}</select>
          <select id="selectMarketSort" class="cm-select" aria-label="정렬 기준">${sortOptions}</select>
        </div>
        <div class="cm-chip-row">${catButtons}</div>
        <div class="cm-chip-row cm-chip-row-sub">
          <div class="cm-chip-group">${rarityButtons}</div>
          <div class="cm-toggle-group">
            <label class="cm-chk-lbl">
              <input type="checkbox" id="chkMarketAffordable" ${onlyAffordable ? 'checked' : ''} />
              <span>구매 가능만</span>
            </label>
            <label class="cm-chk-lbl">
              <input type="checkbox" id="chkMarketHideMine" ${hideMine ? 'checked' : ''} />
              <span>내 매물 숨김</span>
            </label>
          </div>
        </div>
      </div>

      <div class="${MODAL_SPLIT_CLASSES.container} cm-split-wrap ${isSplit ? MODAL_SPLIT_CLASSES.active : ''}" data-modal-split="true">
        <div class="${MODAL_SPLIT_CLASSES.leftPane} cm-list-pane" id="cmBrowseListHost" data-preserve-scroll="true">
          ${buildBrowseListItemsHtml(filtered, selectedListingId, playerCur)}
        </div>
        <div class="${MODAL_SPLIT_CLASSES.rightPane} cm-detail-pane" id="cmBrowseDetailHost">
          ${buildBrowseDetailHtml(selectedRow, st)}
        </div>
      </div>
    `;

    const listHost = bodyHost.querySelector('#cmBrowseListHost');
    const detailHost = bodyHost.querySelector('#cmBrowseDetailHost');

    const bindDetailActions = () => {
      mountIconsIn(detailHost);
      const btnBuy = detailHost?.querySelector('#btnMarketBuySelected');
      if (btnBuy) {
        btnBuy.onclick = async () => {
          if (actionBusy || !selectedListingId) return;
          actionBusy = true;
          btnBuy.disabled = true;
          try {
            const res = await buyListing?.(selectedListingId);
            if (res?.ok) {
              feedback = {
                tone: 'ok',
                text: `✓ [${res.itemLabel}] 즉시 구매 완료! (-${Number(res.paidCur || 0).toLocaleString()} 뎅 · 가방 지급 완료)`
              };
            } else {
              feedback = {
                tone: 'err',
                text: res?.error || '위탁 매물 구매에 실패했습니다.'
              };
            }
          } finally {
            actionBusy = false;
            if (activeContainer) render(activeContainer);
          }
        };
      }

      const btnCancel = detailHost?.querySelector('#btnMarketCancelSelected');
      if (btnCancel) {
        btnCancel.onclick = async () => {
          if (actionBusy || !selectedListingId) return;
          actionBusy = true;
          btnCancel.disabled = true;
          try {
            const res = await cancelListing?.(selectedListingId);
            if (res?.ok) {
              feedback = {
                tone: 'ok',
                text: `↩ [${res.itemLabel}] 위탁 등록을 취소하고 가방으로 회수했습니다.`
              };
            } else {
              feedback = {
                tone: 'err',
                text: res?.error || '위탁 매물 회수에 실패했습니다.'
              };
            }
          } finally {
            actionBusy = false;
            if (activeContainer) render(activeContainer);
          }
        };
      }
    };

    const bindListRows = () => {
      mountIconsIn(listHost);
      listHost?.querySelectorAll('[data-mkt-select-listing]').forEach((btn) => {
        btn.onclick = () => {
          const nextId = btn.dataset.mktSelectListing || '';
          if (nextId && nextId !== selectedListingId) {
            selectedListingId = nextId;
            listHost.querySelectorAll('[data-mkt-select-listing]').forEach((b) => {
              b.classList.toggle('is-selected', b.dataset.mktSelectListing === selectedListingId);
            });
            const row = filtered.find((r) => r.listingId === selectedListingId) || null;
            if (detailHost) {
              detailHost.innerHTML = buildBrowseDetailHtml(row, getState?.());
              bindDetailActions();
            }
          }
        };
      });
    };

    const refreshFilteredResultsInPlace = () => {
      const liveSt = getState?.();
      const liveCur = Math.max(0, Math.floor(Number(liveSt?.player?.cur ?? liveSt?.player?.gold ?? 0)));
      filtered = filterAndSortMarketListings(getMarketState?.()?.listings || mbs.listings, {
        query: searchQuery,
        category: categoryFilter,
        rarity: rarityFilter,
        affixId: affixFilter,
        onlyAffordable,
        hideMine,
        buyerCur: liveCur,
        sortBy
      });
      if (!selectedListingId || !filtered.some((r) => r.listingId === selectedListingId)) {
        selectedListingId = filtered[0]?.listingId || '';
      }
      if (listHost) {
        listHost.innerHTML = buildBrowseListItemsHtml(filtered, selectedListingId, liveCur);
        bindListRows();
      }
      if (detailHost) {
        const row = filtered.find((r) => r.listingId === selectedListingId) || null;
        detailHost.innerHTML = buildBrowseDetailHtml(row, liveSt);
        bindDetailActions();
      }
    };

    bindListRows();
    bindDetailActions();

    const searchInput = bodyHost.querySelector('#inputMarketSearch');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        refreshFilteredResultsInPlace();
      });
    }

    bodyHost.querySelectorAll('[data-mkt-cat]').forEach((btn) => {
      btn.onclick = () => {
        categoryFilter = btn.dataset.mktCat || 'all';
        render(activeContainer);
      };
    });

    bodyHost.querySelectorAll('[data-mkt-rarity]').forEach((btn) => {
      btn.onclick = () => {
        rarityFilter = btn.dataset.mktRarity || 'all';
        render(activeContainer);
      };
    });

    const selAffix = bodyHost.querySelector('#selectMarketAffix');
    if (selAffix) {
      selAffix.onchange = () => {
        affixFilter = selAffix.value || 'all';
        refreshFilteredResultsInPlace();
      };
    }

    const selSort = bodyHost.querySelector('#selectMarketSort');
    if (selSort) {
      selSort.onchange = () => {
        sortBy = selSort.value || 'newest';
        refreshFilteredResultsInPlace();
      };
    }

    const chkAff = bodyHost.querySelector('#chkMarketAffordable');
    if (chkAff) {
      chkAff.onchange = () => {
        onlyAffordable = Boolean(chkAff.checked);
        refreshFilteredResultsInPlace();
      };
    }

    const chkHide = bodyHost.querySelector('#chkMarketHideMine');
    if (chkHide) {
      chkHide.onchange = () => {
        hideMine = Boolean(chkHide.checked);
        refreshFilteredResultsInPlace();
      };
    }
  }

  function renderRegisterView(bodyHost, st, mbs) {
    const player = st?.player;
    const isSplit = Boolean(getLayoutState?.()?.isSplitModal);
    const inSafeZone = isMarketSafeZone(player?.mapId, GameData.MAPS);
    const bagGroups = mbs.bagEntries || { listable: [], locked: [], bound: [], equipped: [] };

    if (
      !selectedRegisterKey ||
      !bagGroups.listable.some(
        (e) =>
          e.key === selectedRegisterKey ||
          (e.uid && e.uid === selectedRegisterKey) ||
          e.itemId === selectedRegisterKey
      )
    ) {
      const first = bagGroups.listable[0] || null;
      selectedRegisterKey = first ? first.key : '';
      registerQty = 1;
      registerAskPrice = first ? first.suggestedPrice : 1000;
    } else {
      const matched = bagGroups.listable.find(
        (e) =>
          e.key === selectedRegisterKey ||
          (e.uid && e.uid === selectedRegisterKey) ||
          e.itemId === selectedRegisterKey
      );
      if (matched && selectedRegisterKey !== matched.key) {
        selectedRegisterKey = matched.key;
        registerQty = 1;
        registerAskPrice = matched.suggestedPrice;
      }
    }

    const selectedEntry = bagGroups.listable.find((e) => e.key === selectedRegisterKey) || null;
    if (selectedEntry) {
      registerQty = selectedEntry.isEquip
        ? 1
        : Math.max(1, Math.min(selectedEntry.maxQty, Math.floor(Number(registerQty) || 1)));
    }

    const bagRowsHtml =
      bagGroups.listable.length > 0
        ? bagGroups.listable
            .map((e) => {
              const isSel = e.key === selectedRegisterKey;
              return `
                <button
                  type="button"
                  class="cm-listing-row rarity-${escapeHtml(e.rarity)} ${isSel ? 'is-selected' : ''}"
                  data-mkt-pick-bag="${escapeHtml(e.key)}"
                >
                  <span class="cm-icon-frame rarity-${escapeHtml(e.rarity)}" data-mkt-icon="${escapeHtml(e.itemId)}" data-mkt-icon-size="24"></span>
                  <div class="cm-row-body">
                    <div class="cm-row-title-line">
                      <span class="cm-rarity-tag rarity-${escapeHtml(e.rarity)}">${escapeHtml(e.rarityLabel)}</span>
                      <strong class="cm-item-name rarity-text-${escapeHtml(e.rarity)}">${escapeHtml(e.fullName)}</strong>
                      ${!e.isEquip ? `<span class="cm-qty-pill">보유 ${e.maxQty.toLocaleString()}</span>` : ''}
                    </div>
                    <div class="cm-row-sub-line">
                      <span>${escapeHtml(e.slotLabel)}</span>
                      ${e.affixSummary ? `<span class="cm-affix-chip">✦ ${escapeHtml(e.affixSummary)}</span>` : ''}
                    </div>
                  </div>
                  <div class="cm-row-price-col">
                    <span class="cm-price-unit">참고가</span>
                    <strong class="cm-price-val">${e.suggestedPrice.toLocaleString()}</strong>
                  </div>
                </button>
              `;
            })
            .join('')
        : `<div class="cm-empty-box">가방에 위탁 등록 가능한 미장착·비귀속·미잠금 아이템이 없습니다.</div>`;

    const protectedNotes = [
      ...bagGroups.locked.map((e) => `<div class="cm-prot-row">🔒 <span>${escapeHtml(e.fullName)}</span> <em>잠금 보호 중</em></div>`),
      ...bagGroups.bound.map((e) => `<div class="cm-prot-row">⛓ <span>${escapeHtml(e.fullName)}</span> <em>귀속 아이템</em></div>`)
    ]
      .slice(0, 8)
      .join('');

    const zoneBannerHtml = inSafeZone
      ? `<div class="cm-zone-banner ok">📍 <strong>속삭임 섬 안전지대</strong> — 물품 위탁 등록 가능 (내 게시 슬롯 <strong>${mbs.activeListingCount} / ${mbs.maxActiveListings}건</strong>)</div>`
      : `<div class="cm-zone-banner warn">⚠ 현재 필드 사냥터에 위치해 있습니다. <strong>위탁 물품 등록은 안전지대(속삭임 섬)에서만 가능</strong>하며, 매물 검색·즉시 구매·회수는 현재 위치에서도 바로 이용할 수 있습니다.</div>`;

    const buildFormHtml = () => {
      if (!selectedEntry) {
        return `<div class="cm-inspector-empty"><div class="cm-empty-title">📦 등록할 가방 물품을 선택하세요</div><p>장착 중이거나 잠금(🔒) 설정된 장비, 귀속 아이템은 실수 방지를 위해 자동 보호됩니다.</p></div>`;
      }

      const evalRes = evaluateMarketListing({
        player,
        itemEntry: selectedEntry,
        qty: registerQty,
        askPrice: registerAskPrice,
        activeListingCount: mbs.activeListingCount,
        isSanctuaryHolder: mbs.isSanctuaryHolder,
        mapsById: GameData.MAPS,
        itemsById: GameData.ITEMS,
        requireSafeZone: true
      });
      const feePreview = computeMarketFee({
        askPrice: registerAskPrice,
        isSanctuaryHolder: mbs.isSanctuaryHolder,
        alignmentScore: player?.alignment ?? 500
      });
      const refPrice = suggestMarketAskPrice({
        itemId: selectedEntry.itemId,
        enhance: selectedEntry.enhance,
        affixId: selectedEntry.affixId,
        qty: registerQty,
        itemsById: GameData.ITEMS
      });
      const unitPreview = Math.max(1, Math.round(Math.max(0, Number(registerAskPrice) || 0) / Math.max(1, registerQty)));

      return `
        <div class="cm-inspector-card">
          <div class="cm-insp-head">
            <span class="cm-icon-frame lg rarity-${escapeHtml(selectedEntry.rarity)}" data-mkt-icon="${escapeHtml(selectedEntry.itemId)}" data-mkt-icon-size="30"></span>
            <div class="cm-insp-head-meta">
              <div class="cm-insp-badges">
                <span class="cm-rarity-tag rarity-${escapeHtml(selectedEntry.rarity)}">${escapeHtml(selectedEntry.rarityLabel)}</span>
                <span class="cm-slot-tag">${escapeHtml(selectedEntry.slotLabel)}</span>
              </div>
              <h3 class="cm-insp-title rarity-text-${escapeHtml(selectedEntry.rarity)}">${escapeHtml(selectedEntry.fullName)}</h3>
            </div>
          </div>

          ${
            !selectedEntry.isEquip
              ? `
                <div class="cm-field-group">
                  <label for="inputMarketRegQty">위탁 수량 (최대 ${selectedEntry.maxQty.toLocaleString()}개)</label>
                  <div class="cm-inline-inputs">
                    <input type="number" id="inputMarketRegQty" class="cm-num-input" min="1" max="${selectedEntry.maxQty}" value="${registerQty}" />
                    <button type="button" class="cm-chip-btn" data-mkt-qty-preset="1">1개</button>
                    <button type="button" class="cm-chip-btn" data-mkt-qty-preset="10">10개</button>
                    <button type="button" class="cm-chip-btn" data-mkt-qty-preset="max">최대</button>
                  </div>
                </div>
              `
              : ''
          }

          <div class="cm-field-group">
            <label for="inputMarketRegPrice">희망 판매 총액 (${MARKET_MIN_PRICE} ~ ${MARKET_MAX_PRICE.toLocaleString()} 뎅)</label>
            <div class="cm-inline-inputs">
              <input type="number" id="inputMarketRegPrice" class="cm-num-input price" min="${MARKET_MIN_PRICE}" max="${MARKET_MAX_PRICE}" step="10" value="${registerAskPrice}" />
            </div>
            <div class="cm-preset-strip">
              <button type="button" class="cm-chip-btn" data-mkt-price-val="${Math.max(MARKET_MIN_PRICE, Math.round((refPrice * 0.85) / 10) * 10)}">-15%</button>
              <button type="button" class="cm-chip-btn active" data-mkt-price-val="${refPrice}">추천가 (${refPrice.toLocaleString()})</button>
              <button type="button" class="cm-chip-btn" data-mkt-price-val="${Math.min(MARKET_MAX_PRICE, Math.round((refPrice * 1.2) / 10) * 10)}">+20%</button>
              <button type="button" class="cm-chip-btn" data-mkt-price-val="${Math.min(MARKET_MAX_PRICE, Math.round((refPrice * 1.5) / 10) * 10)}">+50%</button>
            </div>
          </div>

          <div class="cm-receipt-box" id="cmRegReceiptBox">
            <div class="cm-receipt-row">
              <span>희망 판매 총액${registerQty > 1 ? ` (개당 ${unitPreview.toLocaleString()})` : ''}</span>
              <strong data-reg-ask>${feePreview.askPrice.toLocaleString()} 뎅</strong>
            </div>
            <div class="cm-receipt-row">
              <span>정산 소각 수수료 (${feePreview.feePctText}${feePreview.hasSanctuaryDiscount ? ' · ⚜성소 수호 감면' : ''})</span>
              <span class="warn" data-reg-fee>-${feePreview.feeCur.toLocaleString()} 뎅</span>
            </div>
            <div class="cm-receipt-row total">
              <span>판매 완료 시 우편 수령액</span>
              <strong class="gold" data-reg-net>+${feePreview.netProceeds.toLocaleString()} 뎅</strong>
            </div>
            <div class="cm-receipt-row">
              <span>위탁 게시 기한</span>
              <span>${MARKET_LISTING_DURATION_HOURS}시간 (취소·회수 수수료 0)</span>
            </div>
          </div>

          ${!evalRes.canList ? `<div class="cm-guard-note err" id="cmRegGuardMsg">⚠ ${escapeHtml(evalRes.reason)}</div>` : `<div class="cm-guard-note" id="cmRegGuardMsg">✓ 등록 즉시 가방에서 장터 에스크로로 안전 격리되며, 판매 시 에스크로 우편함으로 대금이 도착합니다.</div>`}

          <button
            type="button"
            class="btn-classic gold cm-primary-btn"
            id="btnMarketSubmitRegister"
            ${!evalRes.canList || actionBusy ? 'disabled' : ''}
          >
            ⚖ 위탁 거래소에 매물 등록
          </button>
        </div>
      `;
    };

    bodyHost.innerHTML = `
      ${zoneBannerHtml}
      <div class="${MODAL_SPLIT_CLASSES.container} cm-split-wrap ${isSplit ? MODAL_SPLIT_CLASSES.active : ''}" data-modal-split="true">
        <div class="${MODAL_SPLIT_CLASSES.leftPane} cm-list-pane" data-preserve-scroll="true">
          ${bagRowsHtml}
          ${
            protectedNotes
              ? `<div class="cm-prot-section"><div class="cm-prot-head">🛡 자동 보호 항목 (등록 제외)</div>${protectedNotes}</div>`
              : ''
          }
        </div>
        <div class="${MODAL_SPLIT_CLASSES.rightPane} cm-detail-pane" id="cmRegDetailHost">
          ${buildFormHtml()}
        </div>
      </div>
    `;

    mountIconsIn(bodyHost);

    bodyHost.querySelectorAll('[data-mkt-pick-bag]').forEach((btn) => {
      btn.onclick = () => {
        const key = btn.dataset.mktPickBag || '';
        const found = bagGroups.listable.find((e) => e.key === key);
        if (found) {
          selectedRegisterKey = found.key;
          registerQty = 1;
          registerAskPrice = found.suggestedPrice;
          render(activeContainer);
        }
      };
    });

    const detailHost = bodyHost.querySelector('#cmRegDetailHost');
    const qtyInput = detailHost?.querySelector('#inputMarketRegQty');
    const priceInput = detailHost?.querySelector('#inputMarketRegPrice');

    const updateReceiptPreviewInPlace = () => {
      if (!selectedEntry || !detailHost) return;
      const liveEval = evaluateMarketListing({
        player: getState?.()?.player || player,
        itemEntry: selectedEntry,
        qty: registerQty,
        askPrice: registerAskPrice,
        activeListingCount: mbs.activeListingCount,
        isSanctuaryHolder: mbs.isSanctuaryHolder,
        mapsById: GameData.MAPS,
        itemsById: GameData.ITEMS,
        requireSafeZone: true
      });
      const fee = computeMarketFee({
        askPrice: registerAskPrice,
        isSanctuaryHolder: mbs.isSanctuaryHolder,
        alignmentScore: player?.alignment ?? 500
      });
      const askEl = detailHost.querySelector('[data-reg-ask]');
      const feeEl = detailHost.querySelector('[data-reg-fee]');
      const netEl = detailHost.querySelector('[data-reg-net]');
      const guardEl = detailHost.querySelector('#cmRegGuardMsg');
      const submitBtn = detailHost.querySelector('#btnMarketSubmitRegister');
      if (askEl) askEl.textContent = `${fee.askPrice.toLocaleString()} 뎅`;
      if (feeEl) feeEl.textContent = `-${fee.feeCur.toLocaleString()} 뎅`;
      if (netEl) netEl.textContent = `+${fee.netProceeds.toLocaleString()} 뎅`;
      if (guardEl) {
        guardEl.className = liveEval.canList ? 'cm-guard-note' : 'cm-guard-note err';
        guardEl.textContent = liveEval.canList
          ? '✓ 등록 즉시 가방에서 장터 에스크로로 안전 격리되며, 판매 시 에스크로 우편함으로 대금이 도착합니다.'
          : `⚠ ${liveEval.reason}`;
      }
      if (submitBtn) {
        submitBtn.disabled = !liveEval.canList || actionBusy;
      }
    };

    if (qtyInput && selectedEntry) {
      qtyInput.oninput = () => {
        registerQty = Math.max(1, Math.min(selectedEntry.maxQty, Math.floor(Number(qtyInput.value) || 1)));
        registerAskPrice = suggestMarketAskPrice({
          itemId: selectedEntry.itemId,
          enhance: selectedEntry.enhance,
          affixId: selectedEntry.affixId,
          qty: registerQty,
          itemsById: GameData.ITEMS
        });
        if (priceInput) priceInput.value = String(registerAskPrice);
        updateReceiptPreviewInPlace();
      };
    }

    detailHost?.querySelectorAll('[data-mkt-qty-preset]').forEach((btn) => {
      btn.onclick = () => {
        if (!selectedEntry) return;
        const p = btn.dataset.mktQtyPreset;
        registerQty = p === 'max' ? selectedEntry.maxQty : Math.min(selectedEntry.maxQty, Math.max(1, Number(p) || 1));
        registerAskPrice = suggestMarketAskPrice({
          itemId: selectedEntry.itemId,
          enhance: selectedEntry.enhance,
          affixId: selectedEntry.affixId,
          qty: registerQty,
          itemsById: GameData.ITEMS
        });
        render(activeContainer);
      };
    });

    if (priceInput) {
      priceInput.oninput = () => {
        registerAskPrice = Math.max(0, Math.floor(Number(priceInput.value) || 0));
        updateReceiptPreviewInPlace();
      };
    }

    detailHost?.querySelectorAll('[data-mkt-price-val]').forEach((btn) => {
      btn.onclick = () => {
        registerAskPrice = Math.max(MARKET_MIN_PRICE, Math.floor(Number(btn.dataset.mktPriceVal) || MARKET_MIN_PRICE));
        if (priceInput) priceInput.value = String(registerAskPrice);
        updateReceiptPreviewInPlace();
      };
    });

    const submitBtn = detailHost?.querySelector('#btnMarketSubmitRegister');
    if (submitBtn && selectedEntry) {
      submitBtn.onclick = async () => {
        if (actionBusy) return;
        actionBusy = true;
        submitBtn.disabled = true;
        try {
          const res = await registerListing?.({
            entryKey: selectedEntry.key,
            uid: selectedEntry.uid,
            itemId: selectedEntry.itemId,
            qty: registerQty,
            askPrice: registerAskPrice
          });
          if (res?.ok) {
            feedback = {
              tone: 'ok',
              text: `✓ [${selectedEntry.fullName}${registerQty > 1 ? ` x${registerQty}` : ''}] 위탁 등록 완료! (희망가 ${Number(res.askPrice || registerAskPrice).toLocaleString()} · 우편 예상 정산액 ${Number(res.netProceeds || 0).toLocaleString()} 뎅)`
            };
            selectedRegisterKey = '';
          } else {
            feedback = {
              tone: 'err',
              text: res?.error || '위탁 매물 등록에 실패했습니다.'
            };
          }
        } finally {
          actionBusy = false;
          if (activeContainer) render(activeContainer);
        }
      };
    }
  }

  function renderMineView(bodyHost, st, mbs) {
    const myRows = Array.isArray(mbs.myListings) ? mbs.myListings : [];
    const activeRows = myRows.filter((r) => r.status === 'listed');
    const historyRows = myRows.filter((r) => r.status !== 'listed');
    const unclaimedMails = Math.max(
      Number(st?.social?.unclaimedMailCount || 0),
      Number(st?.social?.unreadMailCount || 0)
    );

    const activeHtml =
      activeRows.length > 0
        ? activeRows
            .map((row) => {
              const expPill = row.isExpired
                ? `<span class="cm-tag-pill warn">기한 만료 · 회수 대기</span>`
                : `<span class="cm-tag-pill ok">게시 중 · ${row.remainingHours}시간 남음</span>`;
              return `
                <div class="cm-my-row rarity-${escapeHtml(row.rarity)}">
                  <span class="cm-icon-frame rarity-${escapeHtml(row.rarity)}" data-mkt-icon="${escapeHtml(row.itemId)}" data-mkt-icon-size="26"></span>
                  <div class="cm-row-body">
                    <div class="cm-row-title-line">
                      <span class="cm-rarity-tag rarity-${escapeHtml(row.rarity)}">${escapeHtml(row.rarityLabel)}</span>
                      <strong class="cm-item-name rarity-text-${escapeHtml(row.rarity)}">${escapeHtml(row.fullName)}</strong>
                      ${row.qty > 1 ? `<span class="cm-qty-pill">x${row.qty.toLocaleString()}</span>` : ''}
                      ${expPill}
                    </div>
                    <div class="cm-row-sub-line">
                      <span>희망가 <strong>${row.askPrice.toLocaleString()}</strong> 뎅</span>
                      <span>판매 시 우편 정산: <strong class="gold">+${row.netProceeds.toLocaleString()}</strong> (수수료 ${row.feeCur.toLocaleString()})</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    class="btn-classic"
                    data-mkt-cancel-mine="${escapeHtml(row.listingId)}"
                    ${actionBusy ? 'disabled' : ''}
                  >
                    ↩ 가방 회수
                  </button>
                </div>
              `;
            })
            .join('')
        : `<div class="cm-empty-box">현재 위탁 게시 중인 매물이 없습니다. (${mbs.activeListingCount} / ${MARKET_MAX_ACTIVE_LISTINGS}건)</div>`;

    const historyHtml =
      historyRows.length > 0
        ? historyRows
            .map((row) => {
              const isSold = row.status === 'sold';
              const statusPill = isSold
                ? `<span class="cm-tag-pill sold">💰 판매 완료 ➔ 우편 정산</span>`
                : `<span class="cm-tag-pill">↩ 회수 완료</span>`;
              return `
                <div class="cm-my-row history">
                  <span class="cm-icon-frame rarity-${escapeHtml(row.rarity)}" data-mkt-icon="${escapeHtml(row.itemId)}" data-mkt-icon-size="22"></span>
                  <div class="cm-row-body">
                    <div class="cm-row-title-line">
                      <strong class="cm-item-name rarity-text-${escapeHtml(row.rarity)}">${escapeHtml(row.fullName)}</strong>
                      ${row.qty > 1 ? `<span class="cm-qty-pill">x${row.qty.toLocaleString()}</span>` : ''}
                      ${statusPill}
                    </div>
                    <div class="cm-row-sub-line">
                      ${
                        isSold
                          ? `<span>구매 영웅: <strong>${escapeHtml(row.buyerName || '모험가')}</strong> · 정산 대금 <strong class="gold">+${row.netProceeds.toLocaleString()} 뎅</strong> 우편 발송됨</span>`
                          : `<span>판매가 ${row.askPrice.toLocaleString()} 뎅 매물 가방 회수됨</span>`
                      }
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')
        : `<div class="cm-empty-box">최근 완료된 판매·회수 내역이 없습니다.</div>`;

    bodyHost.innerHTML = `
      <div class="cm-mine-wrap">
        <div class="cm-mail-callout">
          <div>
            <strong>✉ 판매 대금 에스크로 우편 정산 안내</strong>
            <div class="cm-callout-sub">다른 영웅이 내 매물을 구매하면 사냥 중에도 끊김 없이 <strong>에스크로 우편함</strong>으로 정산 뎅이 즉시 도착합니다.</div>
          </div>
          <button type="button" class="btn-classic gold" id="btnMarketJumpMail">
            ✉ 우편함 열기${unclaimedMails > 0 ? ` (${unclaimedMails})` : ''}
          </button>
        </div>

        <div class="cm-section-box">
          <div class="cm-section-title">📌 현재 게시·회수 대기 매물 (${activeRows.length} / ${mbs.maxActiveListings}건)</div>
          <div class="cm-my-list">${activeHtml}</div>
        </div>

        <div class="cm-section-box">
          <div class="cm-section-title">📜 최근 판매 완료 · 회수 기록</div>
          <div class="cm-my-list">${historyHtml}</div>
        </div>
      </div>
    `;

    mountIconsIn(bodyHost);

    const btnMail = bodyHost.querySelector('#btnMarketJumpMail');
    if (btnMail) {
      btnMail.onclick = () => openMailModal?.();
    }

    bodyHost.querySelectorAll('[data-mkt-cancel-mine]').forEach((btn) => {
      btn.onclick = async () => {
        const lid = btn.dataset.mktCancelMine || '';
        if (!lid || actionBusy) return;
        actionBusy = true;
        btn.disabled = true;
        try {
          const res = await cancelListing?.(lid);
          if (res?.ok) {
            feedback = {
              tone: 'ok',
              text: `↩ [${res.itemLabel}] 매물을 가방으로 안전하게 회수했습니다.`
            };
          } else {
            feedback = {
              tone: 'err',
              text: res?.error || '위탁 매물 회수에 실패했습니다.'
            };
          }
        } finally {
          actionBusy = false;
          if (activeContainer) render(activeContainer);
        }
      };
    });
  }

  function render(containerEl) {
    if (!containerEl) return;
    activeContainer = containerEl;
    const st = getState?.() || {};
    const player = st.player;
    if (!player) return;

    const mbs = getMarketState?.() || {
      listings: [],
      myListings: [],
      activeListingCount: 0,
      maxActiveListings: MARKET_MAX_ACTIVE_LISTINGS,
      feeBps: 500,
      isSanctuaryHolder: false,
      loadedAtMs: 0,
      bagEntries: { listable: [], locked: [], bound: [], equipped: [] }
    };

    const curVal = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)));
    const unclaimedMails = Math.max(
      Number(st.social?.unclaimedMailCount || 0),
      Number(st.social?.unreadMailCount || 0)
    );
    const feeInfo = computeMarketFee({
      askPrice: 10000,
      isSanctuaryHolder: mbs.isSanctuaryHolder,
      alignmentScore: player.alignment ?? 500
    });

    containerEl.innerHTML = `
      <div class="consignment-market-root" data-consignment-market="true">
        <div class="cm-top-bar">
          <div class="cm-top-stats">
            <span>보유: <strong class="gold" data-market-cur-display="true">${curVal.toLocaleString()} 뎅</strong></span>
            <span class="cm-fee-pill ${feeInfo.hasSanctuaryDiscount ? 'is-holder' : ''}">
              ${feeInfo.hasSanctuaryDiscount ? '⚜ 성소 수호 수수료 3%' : '정산 수수료 5%'}
            </span>
            <span class="cm-slot-pill">내 위탁 <strong>${mbs.activeListingCount}/${mbs.maxActiveListings}</strong></span>
          </div>
          <div class="cm-top-actions">
            <button type="button" class="btn-classic" id="btnMarketOpenMailTop">
              ✉ 정산 우편${unclaimedMails > 0 ? ` (${unclaimedMails})` : ''}
            </button>
            <button type="button" class="btn-classic" id="btnMarketRefresh" ${loading ? 'disabled' : ''}>
              ${loading ? '⏳ 조회 중' : '🔄 새로고침'}
            </button>
          </div>
        </div>

        <div class="cm-mode-tabs" role="tablist" aria-label="속삭임 섬 위탁 거래소 탭">
          <button type="button" class="cm-mode-tab ${modeTab === 'browse' ? 'active' : ''}" data-mkt-mode="browse">
            ⚖ 장터 매물 검색 (${mbs.listings.length})
          </button>
          <button type="button" class="cm-mode-tab ${modeTab === 'register' ? 'active' : ''}" data-mkt-mode="register">
            📦 물품 위탁 등록
          </button>
          <button type="button" class="cm-mode-tab ${modeTab === 'mine' ? 'active' : ''}" data-mkt-mode="mine">
            📋 내 위탁 관리 (${mbs.activeListingCount})
          </button>
        </div>

        ${
          feedback
            ? `<div class="cm-feedback-banner ${escapeHtml(feedback.tone || 'ok')}">${escapeHtml(feedback.text)}</div>`
            : ''
        }

        <div id="cmModeBodyHost" class="cm-mode-body"></div>
      </div>
    `;

    const bodyHost = containerEl.querySelector('#cmModeBodyHost');
    if (modeTab === 'register') {
      renderRegisterView(bodyHost, st, mbs);
    } else if (modeTab === 'mine') {
      renderMineView(bodyHost, st, mbs);
    } else {
      renderBrowseView(bodyHost, st, mbs);
    }

    containerEl.querySelectorAll('[data-mkt-mode]').forEach((btn) => {
      btn.onclick = () => {
        const next = btn.dataset.mktMode || 'browse';
        if (next !== modeTab) {
          modeTab = next;
          feedback = null;
          render(containerEl);
        }
      };
    });

    const btnRefresh = containerEl.querySelector('#btnMarketRefresh');
    if (btnRefresh) {
      btnRefresh.onclick = () => refreshFromServer(containerEl, { silent: false });
    }

    const btnOpenMailTop = containerEl.querySelector('#btnMarketOpenMailTop');
    if (btnOpenMailTop) {
      btnOpenMailTop.onclick = () => openMailModal?.();
    }

    if (mbs.loadedAtMs === 0 && !loading) {
      refreshFromServer(containerEl, { silent: true });
    }
  }

  return {
    openWithContext,
    close,
    isBusy,
    render,
    refreshFromServer,
    updateCurrencyOnly
  };
}
