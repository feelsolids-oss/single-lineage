/* ==========================================================================
   dropCodexPanel.js - 인게임 드랍처 도감 & 사냥터 원클릭 바로가기 모달 컨트롤러
   - 10-슬롯 장비(특히 드랍 전용 장갑·부츠·반지·목걸이·영웅망토)와 제작 재료·비전 각인서·
     동행 계약석의 몬스터별 드랍 확률 및 출현 사냥터를 조회하고 즉시 해당 사냥터로 이동
   - 검색어 입력 시 리스트 영역만 부분 갱신하여 포커스·한글 IME 조합 및 스크롤 유지
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { mountPixelIconInElement } from '../gfx/uiAtlas.js';
import { MODAL_SPLIT_CLASSES } from './layoutMode.js';
import {
  CODEX_SLOT_FILTERS,
  CODEX_RARITY_FILTERS,
  normalizeCodexSlotGroup,
  buildDropCodexCatalog,
  filterDropCodexEntries,
  evaluateCodexMapWarp
} from '../core/dropCodex.js';
import {
  EQUIP_AFFIX_LIST,
  AFFIX_DROP_CHANCE_BY_RARITY,
  AFFIX_BOSS_DROP_BONUS_CHANCE
} from '../core/equipAffixes.js';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const CLASS_KOR = Object.freeze({
  knight: '철갑기사',
  elf: '숲의 엘프',
  wizard: '흑마법사',
  dark: '그림자 암살자'
});

const RARITY_KOR = Object.freeze({
  legend: '전설',
  unique: '영웅',
  rare: '희귀',
  common: '일반'
});

export function createDropCodexPanelController({
  getState,
  getLayoutState,
  enterMap,
  closeModal,
  log,
  playTeleportSound
} = {}) {
  let cachedCatalog = null;
  let slotFilter = 'all';
  let rarityFilter = 'all';
  let dropOnlyOnly = false;
  let searchQuery = '';
  let selectedItemId = null;

  function ensureCatalog() {
    if (!cachedCatalog) {
      cachedCatalog = buildDropCodexCatalog({
        items: GameData.ITEMS,
        monsters: GameData.MONSTERS,
        dropTables: GameData.DROP_TABLES,
        maps: GameData.MAPS,
        shopCatalog: GameData.SHOP_CATALOG,
        craftRecipes: GameData.CRAFT_RECIPES
      });
    }
    return cachedCatalog;
  }

  function openWithContext(param = null) {
    const catalog = ensureCatalog();
    if (!param) return;
    if (typeof param === 'string') {
      const clean = param.trim();
      // 특정 아이템 ID가 전달된 경우 해당 아이템으로 포커스
      const directItem = catalog.find((e) => e.id === clean);
      if (directItem) {
        slotFilter = directItem.slotGroup;
        rarityFilter = 'all';
        dropOnlyOnly = false;
        searchQuery = '';
        selectedItemId = directItem.id;
        return;
      }
      // 슬롯 키(예: ring1, ring2, gloves, boots, cloak, necklace 등)가 전달된 경우
      const normGroup =
        clean === 'all' || clean === 'special' ? clean : normalizeCodexSlotGroup(clean);
      if (CODEX_SLOT_FILTERS.some((f) => f.id === normGroup)) {
        slotFilter = normGroup;
        rarityFilter = 'all';
        searchQuery = '';
        const matching = filterDropCodexEntries(catalog, {
          slotFilter,
          rarityFilter,
          dropOnlyOnly,
          query: searchQuery
        });
        selectedItemId = matching[0]?.id || null;
      }
    }
  }

  function renderDetailHtml(entry, st) {
    if (!entry) {
      return `
        <div class="modal-split-placeholder">
          좌측 목록에서 아이템을 선택하면 드랍 몬스터·확률 및 사냥터 즉시 이동 버튼이 표시됩니다.
        </div>
      `;
    }

    const player = st?.player || {};
    const currentMapId = player.mapId || 'whisper_isle';
    const shackleSec = Math.max(0, Math.ceil(Number(st?.actorState?.sanctuaryShackleTimer || 0)));

    const statChips = [];
    if (entry.atk > 0) statChips.push(`공격 +${entry.atk}`);
    if (entry.def > 0) statChips.push(`방어 +${entry.def}`);
    if (entry.bonusHp > 0) statChips.push(`HP +${entry.bonusHp}`);
    if (entry.bonusMp > 0) statChips.push(`MP +${entry.bonusMp}`);
    if (entry.critBonus > 0) statChips.push(`치명 +${Math.round(entry.critBonus * 100)}%`);
    if (entry.hitBonus > 0) statChips.push(`명중 +${Math.round(entry.hitBonus * 100)}%`);
    if (entry.bossTelegraphReduction > 0) {
      statChips.push(`보스장판 -${Math.round(entry.bossTelegraphReduction * 100)}%`);
    }

    const classText =
      entry.classes.length === 0 || entry.classes.length >= 4
        ? '전 직업 공용'
        : entry.classes.map((c) => CLASS_KOR[c] || c).join(' · ');

    const sourceBadges = [];
    if (entry.isDropOnly) {
      sourceBadges.push('<span class="codex-tag drop-only">드랍 전용</span>');
    } else {
      if (entry.inShop) {
        sourceBadges.push(
          `<span class="codex-tag shop">상점 ${entry.shopPrice ? `${entry.shopPrice.toLocaleString()} 크로니아` : '판매'}</span>`
        );
      }
      if (entry.isCraftable) {
        sourceBadges.push('<span class="codex-tag craft">철루 제작 가능</span>');
      }
    }
    if (entry.requiredLevel > 1) {
      sourceBadges.push(`<span class="codex-tag lv">착용 Lv.${entry.requiredLevel}+</span>`);
    }

    const baseAffixChance = Math.round((AFFIX_DROP_CHANCE_BY_RARITY[entry.rarity] ?? 0.28) * 100);
    const bossAffixChance = Math.min(
      100,
      baseAffixChance + Math.round(AFFIX_BOSS_DROP_BONUS_CHANCE * 100)
    );
    const affixBoxHtml = entry.canRollAffix
      ? `
        <div class="codex-affix-guide">
          <div class="codex-affix-guide-head">
            <span>✨ 드랍 감정 접두 옵션 발현 가능</span>
            <strong>일반몹 ${baseAffixChance}% · 보스 ${bossAffixChance}%</strong>
          </div>
          <div class="codex-affix-pills">
            ${EQUIP_AFFIX_LIST.map(
              (af) =>
                `<span class="codex-affix-pill" style="border-color:${af.color}; color:${af.color};" title="${escapeHtml(af.desc)}">${escapeHtml(af.prefix)} (${escapeHtml(af.summary)})</span>`
            ).join('')}
          </div>
        </div>
      `
      : '';

    const dropsHtml = entry.drops
      .map((d) => {
        const mapButtons =
          d.maps.length > 0
            ? d.maps
                .map((m) => {
                  const warp = evaluateCodexMapWarp({
                    targetMapId: m.id,
                    currentMapId,
                    sanctuaryShackleSec: shackleSec,
                    maps: GameData.MAPS
                  });
                  const btnLabel =
                    warp.code === 'ALREADY_HERE'
                      ? `📍 ${m.name} (현재 위치)`
                      : warp.code === 'SANCTUARY_SHACKLED'
                        ? `⛓ ${m.name} (속박 ${shackleSec}초)`
                        : `🌀 ${m.name} (${m.recommendedLevel}) 이동`;
                  return `
                    <button
                      type="button"
                      class="btn-classic ${warp.canWarp ? 'gold' : ''} codex-warp-btn"
                      data-codex-warp-map="${escapeHtml(m.id)}"
                      data-codex-warp-item="${escapeHtml(entry.name)}"
                      ${warp.canWarp ? '' : 'disabled'}
                      title="${escapeHtml(warp.reason || `${m.name} 사냥터로 즉시 이동`)}"
                    >
                      ${escapeHtml(btnLabel)}
                    </button>
                  `;
                })
                .join('')
            : '<span class="codex-no-map">출현 사냥터 정보 없음</span>';

        return `
          <div class="codex-drop-mob-row ${d.isBoss ? 'is-boss' : ''}">
            <div class="codex-drop-mob-top">
              <div class="codex-drop-mob-title">
                <span class="codex-mob-badge ${d.isBoss ? 'boss' : 'mob'}">${d.isBoss ? '☠ 보스' : '⚔ 일반'}</span>
                <strong>${escapeHtml(d.monsterName)}</strong>
                <span class="codex-mob-lv">Lv.${d.level}</span>
              </div>
              <span class="codex-drop-chance">${escapeHtml(d.chanceText)}</span>
            </div>
            <div class="codex-drop-map-actions">${mapButtons}</div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="codex-detail-card">
        <div class="codex-detail-head">
          <span class="codex-detail-icon rarity-${escapeHtml(entry.rarity)}" data-codex-detail-icon="${escapeHtml(entry.iconKey)}"></span>
          <div class="codex-detail-title-box">
            <div class="codex-detail-name rarity-text-${escapeHtml(entry.rarity)}">${escapeHtml(entry.name)}</div>
            <div class="codex-detail-sub">${escapeHtml(RARITY_KOR[entry.rarity] || '일반')} · ${escapeHtml(entry.slotLabel)} · ${escapeHtml(classText)}</div>
          </div>
        </div>
        <div class="codex-tag-row">${sourceBadges.join('')}</div>
        ${statChips.length > 0 ? `<div class="codex-stat-line">${escapeHtml(statChips.join(' · '))}</div>` : ''}
        <div class="codex-desc">${escapeHtml(entry.desc)}</div>
        ${affixBoxHtml}
        <div class="codex-drops-section-title">📍 드랍 몬스터 및 사냥터 즉시 이동 (${entry.drops.length}곳)</div>
        <div class="codex-drops-list">${dropsHtml}</div>
      </div>
    `;
  }

  function bindDetailEvents(detailHost) {
    if (!detailHost) return;
    const iconBox = detailHost.querySelector('[data-codex-detail-icon]');
    if (iconBox) {
      mountPixelIconInElement(iconBox, iconBox.dataset.codexDetailIcon, 28);
    }
    detailHost.querySelectorAll('[data-codex-warp-map]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mapId = btn.dataset.codexWarpMap;
        const itemName = btn.dataset.codexWarpItem || '목표 아이템';
        const stNow = getState?.();
        const warp = evaluateCodexMapWarp({
          targetMapId: mapId,
          currentMapId: stNow?.player?.mapId || '',
          sanctuaryShackleSec: Number(stNow?.actorState?.sanctuaryShackleTimer || 0),
          maps: GameData.MAPS
        });
        if (!warp.canWarp) {
          if (warp.reason) log?.(`⚠ ${warp.reason}`, 'warn');
          return;
        }
        playTeleportSound?.();
        const moved = enterMap?.(mapId);
        if (moved !== false) {
          log?.(
            `🌀 [드랍 도감] [${itemName}] 파밍을 위해 [${warp.targetMap.name}](으)로 이동했습니다.`,
            'info'
          );
          closeModal?.();
        }
      });
    });
  }

  function renderListAndDetailInPlace(rootEl) {
    const catalog = ensureCatalog();
    const st = getState?.() || {};
    const filtered = filterDropCodexEntries(catalog, {
      slotFilter,
      rarityFilter,
      dropOnlyOnly,
      query: searchQuery
    });

    if (!selectedItemId || !filtered.some((e) => e.id === selectedItemId)) {
      selectedItemId = filtered[0]?.id || null;
    }
    const activeEntry = filtered.find((e) => e.id === selectedItemId) || null;

    const countEl = rootEl.querySelector('[data-codex-count]');
    if (countEl) {
      countEl.textContent = `검색 결과 ${filtered.length}종`;
    }

    const listHost = rootEl.querySelector('[data-codex-list]');
    if (listHost) {
      if (filtered.length === 0) {
        listHost.innerHTML = `<div class="codex-empty-list">조건에 맞는 드랍 아이템이 없습니다. 필터나 검색어를 변경해 보세요.</div>`;
      } else {
        listHost.innerHTML = filtered
          .map((e) => {
            const isSel = e.id === selectedItemId;
            return `
              <button
                type="button"
                class="codex-item-row rarity-${escapeHtml(e.rarity)} ${isSel ? 'is-selected' : ''}"
                data-codex-select="${escapeHtml(e.id)}"
              >
                <span class="codex-item-icon" data-codex-row-icon="${escapeHtml(e.iconKey)}"></span>
                <span class="codex-item-meta">
                  <span class="codex-item-name rarity-text-${escapeHtml(e.rarity)}">${escapeHtml(e.name)}</span>
                  <span class="codex-item-sub">
                    <span class="inv-slot-chip">${escapeHtml(e.slotLabel)}</span>
                    ${e.isDropOnly ? '<span class="codex-mini-drop-only">드랍전용</span>' : ''}
                    <span>Lv.${e.minMonsterLevel}~ · 최대 ${escapeHtml(e.topChanceText)}</span>
                  </span>
                </span>
              </button>
            `;
          })
          .join('');

        listHost.querySelectorAll('[data-codex-row-icon]').forEach((box) => {
          mountPixelIconInElement(box, box.dataset.codexRowIcon, 26);
        });

        listHost.querySelectorAll('[data-codex-select]').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedItemId = btn.dataset.codexSelect;
            listHost.querySelectorAll('.codex-item-row').forEach((r) => {
              r.classList.toggle('is-selected', r.dataset.codexSelect === selectedItemId);
            });
            const detailHost = rootEl.querySelector('[data-codex-detail]');
            const nextEntry = filtered.find((x) => x.id === selectedItemId) || null;
            if (detailHost) {
              detailHost.innerHTML = renderDetailHtml(nextEntry, getState?.() || {});
              bindDetailEvents(detailHost);
            }
          });
        });
      }
    }

    const detailHost = rootEl.querySelector('[data-codex-detail]');
    if (detailHost) {
      detailHost.innerHTML = renderDetailHtml(activeEntry, st);
      bindDetailEvents(detailHost);
    }
  }

  function render(containerEl) {
    if (!containerEl) return;
    ensureCatalog();

    const isSplit = Boolean(getLayoutState?.()?.isSplitModal);
    const splitCls = isSplit
      ? MODAL_SPLIT_CLASSES.splitState
      : MODAL_SPLIT_CLASSES.stackedState;

    const slotChipsHtml = CODEX_SLOT_FILTERS.map(
      (f) => `
        <button
          type="button"
          class="codex-filter-chip ${slotFilter === f.id ? 'active' : ''}"
          data-codex-slot="${f.id}"
        >${escapeHtml(f.label)}</button>
      `
    ).join('');

    const rarityChipsHtml = CODEX_RARITY_FILTERS.map(
      (r) => `
        <button
          type="button"
          class="codex-filter-chip rarity-chip-${r.id} ${rarityFilter === r.id ? 'active' : ''}"
          data-codex-rarity="${r.id}"
        >${escapeHtml(r.label)}</button>
      `
    ).join('');

    containerEl.innerHTML = `
      <div class="${MODAL_SPLIT_CLASSES.container} ${splitCls} codex-modal-root" data-modal-split="true" data-codex-modal="true">
        <div class="${MODAL_SPLIT_CLASSES.leftPane} codex-left-pane">
          <div class="codex-toolbar">
            <div class="codex-search-row">
              <input
                type="search"
                class="codex-search-input"
                data-codex-search="true"
                placeholder="아이템·몬스터·사냥터 검색..."
                value="${escapeHtml(searchQuery)}"
                autocomplete="off"
              />
              <label class="codex-droponly-toggle">
                <input type="checkbox" data-codex-droponly="true" ${dropOnlyOnly ? 'checked' : ''} />
                <span>드랍 전용만</span>
              </label>
            </div>
            <div class="codex-chip-row" role="tablist" aria-label="부위별 필터">${slotChipsHtml}</div>
            <div class="codex-chip-row" role="tablist" aria-label="등급별 필터">
              ${rarityChipsHtml}
              <span class="codex-result-count" data-codex-count="true"></span>
            </div>
          </div>
          <div class="codex-item-list" data-codex-list="true" data-preserve-scroll="true"></div>
        </div>
        <div class="${MODAL_SPLIT_CLASSES.rightPane} codex-right-pane" data-codex-detail="true"></div>
      </div>
    `;

    const rootEl = containerEl.querySelector('.codex-modal-root');
    if (!rootEl) return;

    const searchInput = rootEl.querySelector('[data-codex-search]');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value || '';
        renderListAndDetailInPlace(rootEl);
      });
    }

    const dropOnlyChk = rootEl.querySelector('[data-codex-droponly]');
    if (dropOnlyChk) {
      dropOnlyChk.addEventListener('change', (e) => {
        dropOnlyOnly = Boolean(e.target.checked);
        renderListAndDetailInPlace(rootEl);
      });
    }

    rootEl.querySelectorAll('[data-codex-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        slotFilter = btn.dataset.codexSlot || 'all';
        rootEl.querySelectorAll('[data-codex-slot]').forEach((b) => {
          b.classList.toggle('active', b.dataset.codexSlot === slotFilter);
        });
        renderListAndDetailInPlace(rootEl);
      });
    });

    rootEl.querySelectorAll('[data-codex-rarity]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rarityFilter = btn.dataset.codexRarity || 'all';
        rootEl.querySelectorAll('[data-codex-rarity]').forEach((b) => {
          b.classList.toggle('active', b.dataset.codexRarity === rarityFilter);
        });
        renderListAndDetailInPlace(rootEl);
      });
    });

    renderListAndDetailInPlace(rootEl);
  }

  function close() {
    // 모달 재오픈 시 직전 필터/선택을 기억하되 검색어만 필요 시 유지
  }

  return {
    openWithContext,
    render,
    close
  };
}
