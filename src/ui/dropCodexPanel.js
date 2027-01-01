/* ==========================================================================
   dropCodexPanel.js - 인게임 드랍처 도감 · 사냥터 바로가기 & 장비 수집(컬렉션 영구 보너스) 컨트롤러
   - 탭 1 (📜 드랍처 도감): 10-슬롯 장비·재료·각인서·계약석의 몬스터별 드랍 확률 조회 및 사냥터 즉시 이동
   - 탭 2 (🏛 장비 수집 도감): 전체 65종 장비 × 2단계(기본 +0↑ / 숙련 +5·+7↑) 영구 등록 및 누적 보너스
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
  AFFIX_BOSS_DROP_BONUS_CHANCE,
  formatAffixedEquipName,
  formatEquipAffixBadgeText
} from '../core/equipAffixes.js';
import {
  COLLECTION_MILESTONES,
  MAX_COLLECTION_SEALS,
  makeCollectionKey,
  sanitizeEquipCollection,
  computeEquipCollectionModifiers,
  evaluateCollectionRegistration,
  buildEquipCollectionCatalog,
  formatCollectionRewardSummary
} from '../core/equipCollection.js';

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

const COLLECTION_SLOT_FILTERS = Object.freeze(
  CODEX_SLOT_FILTERS.filter((f) => f.id !== 'special')
);

export function createDropCodexPanelController({
  getState,
  getLayoutState,
  enterMap,
  registerEquipCollection,
  closeModal,
  log,
  playTeleportSound
} = {}) {
  let cachedDropCatalog = null;
  let cachedCollectionCatalog = null;
  let codexMode = 'drop'; // 'drop' | 'collection'
  let slotFilter = 'all';
  let rarityFilter = 'all';
  let dropOnlyOnly = false;
  let registrableOnly = false;
  let incompleteOnly = false;
  let searchQuery = '';
  let selectedItemId = null;
  let registerBusy = false;
  let collectionFeedback = null;

  function ensureDropCatalog() {
    if (!cachedDropCatalog) {
      cachedDropCatalog = buildDropCodexCatalog({
        items: GameData.ITEMS,
        monsters: GameData.MONSTERS,
        dropTables: GameData.DROP_TABLES,
        maps: GameData.MAPS,
        shopCatalog: GameData.SHOP_CATALOG,
        craftRecipes: GameData.CRAFT_RECIPES
      });
    }
    return cachedDropCatalog;
  }

  function ensureCollectionCatalog() {
    if (!cachedCollectionCatalog) {
      cachedCollectionCatalog = buildEquipCollectionCatalog({
        items: GameData.ITEMS,
        monsters: GameData.MONSTERS,
        dropTables: GameData.DROP_TABLES,
        maps: GameData.MAPS,
        shopCatalog: GameData.SHOP_CATALOG,
        craftRecipes: GameData.CRAFT_RECIPES
      });
    }
    return cachedCollectionCatalog;
  }

  function openWithContext(param = null) {
    const dropCat = ensureDropCatalog();
    const colCat = ensureCollectionCatalog();
    collectionFeedback = null;
    if (!param) return;

    if (typeof param === 'object' && param !== null) {
      if (param.mode === 'collection') {
        codexMode = 'collection';
        slotFilter = 'all';
        rarityFilter = 'all';
        registrableOnly = false;
        incompleteOnly = false;
        searchQuery = '';
        if (param.itemId && colCat.some((e) => e.id === param.itemId)) {
          selectedItemId = param.itemId;
        }
        return;
      }
    }

    if (typeof param === 'string') {
      const clean = param.trim();
      if (clean === 'collection') {
        codexMode = 'collection';
        return;
      }
      if (clean.startsWith('collection:')) {
        const targetId = clean.slice('collection:'.length).trim();
        codexMode = 'collection';
        slotFilter = 'all';
        rarityFilter = 'all';
        registrableOnly = false;
        incompleteOnly = false;
        searchQuery = '';
        if (targetId && colCat.some((e) => e.id === targetId)) {
          selectedItemId = targetId;
        }
        return;
      }

      const directDrop = dropCat.find((e) => e.id === clean);
      if (directDrop) {
        codexMode = 'drop';
        slotFilter = directDrop.slotGroup;
        rarityFilter = 'all';
        dropOnlyOnly = false;
        searchQuery = '';
        selectedItemId = directDrop.id;
        return;
      }

      const directCol = colCat.find((e) => e.id === clean);
      if (directCol) {
        codexMode = 'collection';
        slotFilter = directCol.slotGroup;
        rarityFilter = 'all';
        registrableOnly = false;
        incompleteOnly = false;
        searchQuery = '';
        selectedItemId = directCol.id;
        return;
      }

      const normGroup =
        clean === 'all' || clean === 'special' ? clean : normalizeCodexSlotGroup(clean);
      if (CODEX_SLOT_FILTERS.some((f) => f.id === normGroup)) {
        codexMode = 'drop';
        slotFilter = normGroup;
        rarityFilter = 'all';
        searchQuery = '';
        const matching = filterDropCodexEntries(dropCat, {
          slotFilter,
          rarityFilter,
          dropOnlyOnly,
          query: searchQuery
        });
        selectedItemId = matching[0]?.id || null;
      }
    }
  }

  function countItemSeals(registeredSet, itemId) {
    let cnt = 0;
    if (registeredSet.has(makeCollectionKey(itemId, 'base'))) cnt += 1;
    if (registeredSet.has(makeCollectionKey(itemId, 'master'))) cnt += 1;
    return cnt;
  }

  function renderDropDetailHtml(entry, st, registeredSet) {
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

    let collectionJumpHtml = '';
    if (entry.isEquip) {
      const seals = countItemSeals(registeredSet, entry.id);
      collectionJumpHtml = `
        <div class="codex-collection-jump-row">
          <span>🏛 장비 수집 도감 상태: <strong>${seals} / 2 각인 ${seals === 2 ? '(완성)' : ''}</strong></span>
          <button type="button" class="btn-classic gold" data-codex-jump-collection="${escapeHtml(entry.id)}">
            🏛 수집 도감에서 등록·보너스 확인
          </button>
        </div>
      `;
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
        ${collectionJumpHtml}
        ${affixBoxHtml}
        <div class="codex-drops-section-title">📍 드랍 몬스터 및 사냥터 즉시 이동 (${entry.drops.length}곳)</div>
        <div class="codex-drops-list">${dropsHtml}</div>
      </div>
    `;
  }

  function renderCollectionStageCardHtml(entry, tierKey, player, registeredSet) {
    const tierMeta = entry.tiers[tierKey];
    const isRegistered = registeredSet.has(tierMeta.key);
    const reqText =
      tierMeta.requiredEnhance > 0 ? `+${tierMeta.requiredEnhance} 이상` : '+0 이상 (미강화 포함)';

    if (isRegistered) {
      return `
        <div class="col-stage-card is-registered">
          <div class="col-stage-top">
            <div>
              <span class="col-stage-title">🏅 ${escapeHtml(tierMeta.label)} (${escapeHtml(reqText)})</span>
              <div class="col-stage-reward">영구 효과: <strong>${escapeHtml(tierMeta.rewardSummary)}</strong></div>
            </div>
            <span class="col-stage-status done">영구 각인 완료</span>
          </div>
        </div>
      `;
    }

    const ev = evaluateCollectionRegistration({
      player,
      itemId: entry.id,
      tier: tierKey,
      itemsById: GameData.ITEMS
    });

    if (ev.canRegister && ev.candidate) {
      const candEq = ev.candidate.item;
      const candFullName = formatAffixedEquipName(
        candEq.name || entry.name,
        candEq.affixId,
        ev.candidate.enhance
      );
      const affixWarn = candEq.affixId
        ? `<div class="col-affix-warn">⚠ 주의: 감정 옵션(${escapeHtml(formatEquipAffixBadgeText(candEq.affixId))})이 붙은 장비가 소모됩니다. 보존하려면 먼저 잠금(🔒)해 주세요!</div>`
        : '';

      return `
        <div class="col-stage-card is-ready">
          <div class="col-stage-top">
            <div>
              <span class="col-stage-title">✨ ${escapeHtml(tierMeta.label)} (${escapeHtml(reqText)})</span>
              <div class="col-stage-reward">해금 영구 효과: <strong>${escapeHtml(tierMeta.rewardSummary)}</strong></div>
              <div class="col-stage-cand">소모 대상 가방 장비: <strong>[${escapeHtml(candFullName)}]</strong></div>
            </div>
            <button
              type="button"
              class="btn-classic gold col-register-btn"
              data-col-register-item="${escapeHtml(entry.id)}"
              data-col-register-tier="${escapeHtml(tierKey)}"
              data-col-register-uid="${escapeHtml(candEq.uid || '')}"
              ${registerBusy ? 'disabled' : ''}
            >
              ${registerBusy ? '각인 중...' : '📥 도감 영구 등록 (소모)'}
            </button>
          </div>
          ${affixWarn}
        </div>
      `;
    }

    return `
      <div class="col-stage-card is-locked">
        <div class="col-stage-top">
          <div>
            <span class="col-stage-title">🔒 ${escapeHtml(tierMeta.label)} (${escapeHtml(reqText)})</span>
            <div class="col-stage-reward">해금 영구 효과: <strong>${escapeHtml(tierMeta.rewardSummary)}</strong></div>
            <div class="col-stage-missing">${escapeHtml(ev.reason || '조건 충족 가방 장비 없음')}</div>
          </div>
          <button type="button" class="btn-classic" disabled>미보유</button>
        </div>
      </div>
    `;
  }

  function renderCollectionDetailHtml(entry, st, registeredSet, colModifiers) {
    if (!entry) {
      return `
        <div class="modal-split-placeholder">
          좌측 목록에서 장비를 선택하면 1단계(+0↑)·2단계(+5/+7↑) 수집 각인 상태와 영구 보너스가 표시됩니다.
        </div>
      `;
    }

    const player = st?.player || {};
    const currentMapId = player.mapId || 'whisper_isle';
    const shackleSec = Math.max(0, Math.ceil(Number(st?.actorState?.sanctuaryShackleTimer || 0)));
    const seals = countItemSeals(registeredSet, entry.id);

    const sourceTags = [];
    if (entry.inShop) {
      sourceTags.push(`<span class="codex-tag shop">상점 구매 가능 (${entry.shopPrice.toLocaleString()} 크로니아)</span>`);
    }
    if (entry.isCraftable) {
      sourceTags.push('<span class="codex-tag craft">대장장이 철루 제작 가능</span>');
    }
    if (entry.volatile) {
      sourceTags.push('<span class="codex-tag drop-only">불안정 고대 무구 (숙련 요구치 완화)</span>');
    }
    if (!entry.inShop && !entry.isCraftable) {
      sourceTags.push('<span class="codex-tag drop-only">몬스터 드랍 전용</span>');
    }

    const mapButtonsHtml =
      entry.huntingMaps.length > 0
        ? `<div class="codex-drop-map-actions">${entry.huntingMaps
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
                  : `🌀 ${m.name} (${m.recommendedLevel}) 파밍 이동`;
              return `
                <button
                  type="button"
                  class="btn-classic ${warp.canWarp ? 'gold' : ''} codex-warp-btn"
                  data-codex-warp-map="${escapeHtml(m.id)}"
                  data-codex-warp-item="${escapeHtml(entry.name)}"
                  ${warp.canWarp ? '' : 'disabled'}
                >${escapeHtml(btnLabel)}</button>
              `;
            })
            .join('')}</div>`
        : '';

    const milestonesHtml = COLLECTION_MILESTONES.map((ms) => {
      const unlocked = colModifiers.totalCount >= ms.requiredCount;
      return `
        <div class="col-milestone-row ${unlocked ? 'is-unlocked' : ''}">
          <span>${unlocked ? '★' : '☆'} <strong>${ms.requiredCount}인장 · ${escapeHtml(ms.title)}</strong></span>
          <span>${escapeHtml(ms.summary)}</span>
        </div>
      `;
    }).join('');

    const feedbackHtml = collectionFeedback
      ? `<div class="col-feedback-banner ${collectionFeedback.ok ? 'is-ok' : 'is-err'}">${escapeHtml(collectionFeedback.text)}</div>`
      : '';

    return `
      <div class="codex-detail-card">
        <div class="codex-detail-head">
          <span class="codex-detail-icon rarity-${escapeHtml(entry.rarity)}" data-codex-detail-icon="${escapeHtml(entry.iconKey)}"></span>
          <div class="codex-detail-title-box">
            <div class="codex-detail-name rarity-text-${escapeHtml(entry.rarity)}">${escapeHtml(entry.name)}</div>
            <div class="codex-detail-sub">${escapeHtml(RARITY_KOR[entry.rarity] || '일반')} · ${escapeHtml(entry.slotLabel)} · 수집 달성 ${seals} / 2</div>
          </div>
        </div>
        <div class="codex-tag-row">${sourceTags.join('')}</div>
        ${feedbackHtml}

        <div class="codex-drops-section-title">🏛 장비 도감 영구 각인 (등록 시 장비 1개 영구 소모 · 잠금 장비 보호)</div>
        <div class="col-stages-stack">
          ${renderCollectionStageCardHtml(entry, 'base', player, registeredSet)}
          ${renderCollectionStageCardHtml(entry, 'master', player, registeredSet)}
        </div>

        ${
          mapButtonsHtml
            ? `<div class="codex-drops-section-title">📍 획득 사냥터 바로가기</div>${mapButtonsHtml}`
            : ''
        }

        <div class="codex-drops-section-title">🏆 수집 인장 누적 마일스톤 보너스 (현재 ${colModifiers.totalCount} / ${MAX_COLLECTION_SEALS} 인장)</div>
        <div class="col-milestones-box">${milestonesHtml}</div>
      </div>
    `;
  }

  function bindDetailEvents(detailHost, rootEl) {
    if (!detailHost) return;
    const iconBox = detailHost.querySelector('[data-codex-detail-icon]');
    if (iconBox) {
      mountPixelIconInElement(iconBox, iconBox.dataset.codexDetailIcon, 28);
    }

    detailHost.querySelectorAll('[data-codex-jump-collection]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedItemId = btn.dataset.codexJumpCollection || selectedItemId;
        codexMode = 'collection';
        collectionFeedback = null;
        if (slotFilter === 'special') slotFilter = 'all';
        const host = rootEl?.parentElement;
        if (host) render(host);
      });
    });

    detailHost.querySelectorAll('[data-col-register-item]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (registerBusy || typeof registerEquipCollection !== 'function') return;
        const itemId = btn.dataset.colRegisterItem;
        const tier = btn.dataset.colRegisterTier || 'base';
        const uid = btn.dataset.colRegisterUid || null;
        registerBusy = true;
        collectionFeedback = null;
        if (rootEl) renderListAndDetailInPlace(rootEl);

        try {
          const res = await registerEquipCollection(itemId, tier, uid);
          if (res?.ok) {
            collectionFeedback = {
              ok: true,
              text: `🏛 [${res.consumedName}] 각인 완료! 영구 효과(${res.rewardSummary})가 적용되었습니다.`
            };
          } else {
            collectionFeedback = {
              ok: false,
              text: `⚠ ${res?.error || '도감 등록에 실패했습니다.'}`
            };
          }
        } finally {
          registerBusy = false;
          if (rootEl && rootEl.isConnected) {
            updateCollectionBannerInPlace(rootEl);
            renderListAndDetailInPlace(rootEl);
          }
        }
      });
    });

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
            `🌀 [도감 이동] [${itemName}] 파밍을 위해 [${warp.targetMap.name}](으)로 이동했습니다.`,
            'info'
          );
          closeModal?.();
        }
      });
    });
  }

  function updateCollectionBannerInPlace(rootEl) {
    const bannerEl = rootEl?.querySelector('[data-col-summary-banner]');
    if (!bannerEl) return;
    const st = getState?.() || {};
    const mod = computeEquipCollectionModifiers(st?.player?.equipCollection, GameData.ITEMS);
    const activeSummary = formatCollectionRewardSummary(mod);
    const nextMsText = mod.nextMilestone
      ? `다음 마일스톤 [${mod.nextMilestone.requiredCount}인장 ${mod.nextMilestone.title}: ${mod.nextMilestone.summary}]`
      : '★ 전 구간 마일스톤 달성 완료!';

    bannerEl.innerHTML = `
      <div class="col-summary-top">
        <span>🏛 수집 달성도 <strong>${mod.totalCount} / ${mod.maxCount} 인장 (${mod.completionPct}%)</strong> <small>(기본 ${mod.baseCount}/65 · 숙련 ${mod.masterCount}/65)</small></span>
        <span class="col-summary-next">${escapeHtml(nextMsText)}</span>
      </div>
      <div class="col-progress-track">
        <div class="col-progress-fill" style="width:${Math.min(100, mod.completionPct)}%;"></div>
      </div>
      <div class="col-summary-bonuses">
        현재 활성 영구 보너스: <strong>${escapeHtml(mod.active ? activeSummary : '아직 등록된 장비가 없습니다 (남는 +0 또는 +5/+7 장비를 각인해 영구 스탯을 획득하세요!)')}</strong>
      </div>
    `;
  }

  function filterCollectionCatalog(catalog, player, registeredSet) {
    const q = String(searchQuery || '').trim().toLowerCase();
    return catalog.filter((entry) => {
      if (slotFilter !== 'all' && entry.slotGroup !== slotFilter) return false;
      if (rarityFilter !== 'all' && entry.rarity !== rarityFilter) return false;
      const seals = countItemSeals(registeredSet, entry.id);
      if (incompleteOnly && seals >= 2) return false;
      if (registrableOnly) {
        const canBase = evaluateCollectionRegistration({
          player,
          itemId: entry.id,
          tier: 'base',
          itemsById: GameData.ITEMS
        }).canRegister;
        const canMaster = evaluateCollectionRegistration({
          player,
          itemId: entry.id,
          tier: 'master',
          itemsById: GameData.ITEMS
        }).canRegister;
        if (!canBase && !canMaster) return false;
      }
      if (q) {
        const inName = entry.name.toLowerCase().includes(q) || entry.slotLabel.toLowerCase().includes(q);
        const inMap = entry.huntingMaps.some((m) => m.name.toLowerCase().includes(q));
        if (!inName && !inMap) return false;
      }
      return true;
    });
  }

  function renderListAndDetailInPlace(rootEl) {
    const st = getState?.() || {};
    const player = st?.player || {};
    const registeredKeys = sanitizeEquipCollection(player?.equipCollection, GameData.ITEMS);
    const registeredSet = new Set(registeredKeys);
    const colModifiers = computeEquipCollectionModifiers(registeredKeys, GameData.ITEMS);

    if (codexMode === 'collection') {
      const catalog = ensureCollectionCatalog();
      const filtered = filterCollectionCatalog(catalog, player, registeredSet);

      if (!selectedItemId || !filtered.some((e) => e.id === selectedItemId)) {
        selectedItemId = filtered[0]?.id || null;
      }
      const activeEntry = filtered.find((e) => e.id === selectedItemId) || null;

      const countEl = rootEl.querySelector('[data-codex-count]');
      if (countEl) countEl.textContent = `장비 ${filtered.length}종`;

      const listHost = rootEl.querySelector('[data-codex-list]');
      if (listHost) {
        if (filtered.length === 0) {
          listHost.innerHTML = `<div class="codex-empty-list">조건에 맞는 수집 도감 장비가 없습니다. 필터를 완화해 보세요.</div>`;
        } else {
          listHost.innerHTML = filtered
            .map((e) => {
              const isSel = e.id === selectedItemId;
              const seals = countItemSeals(registeredSet, e.id);
              const canBase =
                seals < 2 &&
                evaluateCollectionRegistration({
                  player,
                  itemId: e.id,
                  tier: 'base',
                  itemsById: GameData.ITEMS
                }).canRegister;
              const canMaster =
                seals < 2 &&
                evaluateCollectionRegistration({
                  player,
                  itemId: e.id,
                  tier: 'master',
                  itemsById: GameData.ITEMS
                }).canRegister;
              const readyBadge =
                canBase || canMaster
                  ? '<span class="col-row-badge ready">📥 등록가능</span>'
                  : seals === 2
                    ? '<span class="col-row-badge done">🏅 2/2 완성</span>'
                    : `<span class="col-row-badge">${seals}/2 각인</span>`;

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
                      ${readyBadge}
                      <span>숙련 +${e.tiers.master.requiredEnhance}↑</span>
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
              collectionFeedback = null;
              listHost.querySelectorAll('.codex-item-row').forEach((r) => {
                r.classList.toggle('is-selected', r.dataset.codexSelect === selectedItemId);
              });
              const detailHost = rootEl.querySelector('[data-codex-detail]');
              const nextEntry = filtered.find((x) => x.id === selectedItemId) || null;
              if (detailHost) {
                detailHost.innerHTML = renderCollectionDetailHtml(
                  nextEntry,
                  getState?.() || {},
                  registeredSet,
                  colModifiers
                );
                bindDetailEvents(detailHost, rootEl);
              }
            });
          });
        }
      }

      const detailHost = rootEl.querySelector('[data-codex-detail]');
      if (detailHost) {
        detailHost.innerHTML = renderCollectionDetailHtml(
          activeEntry,
          st,
          registeredSet,
          colModifiers
        );
        bindDetailEvents(detailHost, rootEl);
      }
      return;
    }

    // ---- 기본 탭: 드랍처 도감 · 사냥터 이동 ----
    const catalog = ensureDropCatalog();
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
            const seals = e.isEquip ? countItemSeals(registeredSet, e.id) : -1;
            const sealPill =
              seals === 2
                ? '<span class="col-row-badge done">🏅 2/2</span>'
                : seals === 1
                  ? '<span class="col-row-badge">🏛 1/2</span>'
                  : '';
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
                    ${sealPill}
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
              detailHost.innerHTML = renderDropDetailHtml(
                nextEntry,
                getState?.() || {},
                registeredSet
              );
              bindDetailEvents(detailHost, rootEl);
            }
          });
        });
      }
    }

    const detailHost = rootEl.querySelector('[data-codex-detail]');
    if (detailHost) {
      detailHost.innerHTML = renderDropDetailHtml(activeEntry, st, registeredSet);
      bindDetailEvents(detailHost, rootEl);
    }
  }

  function render(containerEl) {
    if (!containerEl) return;
    ensureDropCatalog();
    ensureCollectionCatalog();

    const st = getState?.() || {};
    const colMod = computeEquipCollectionModifiers(st?.player?.equipCollection, GameData.ITEMS);

    let readyCount = 0;
    for (const e of cachedCollectionCatalog) {
      if (
        evaluateCollectionRegistration({
          player: st?.player,
          itemId: e.id,
          tier: 'base',
          itemsById: GameData.ITEMS
        }).canRegister ||
        evaluateCollectionRegistration({
          player: st?.player,
          itemId: e.id,
          tier: 'master',
          itemsById: GameData.ITEMS
        }).canRegister
      ) {
        readyCount += 1;
      }
    }

    const isSplit = Boolean(getLayoutState?.()?.isSplitModal);
    const splitCls = isSplit
      ? MODAL_SPLIT_CLASSES.splitState
      : MODAL_SPLIT_CLASSES.stackedState;

    const activeSlotFilters =
      codexMode === 'collection' ? COLLECTION_SLOT_FILTERS : CODEX_SLOT_FILTERS;
    if (codexMode === 'collection' && slotFilter === 'special') {
      slotFilter = 'all';
    }

    const slotChipsHtml = activeSlotFilters
      .map(
        (f) => `
        <button
          type="button"
          class="codex-filter-chip ${slotFilter === f.id ? 'active' : ''}"
          data-codex-slot="${f.id}"
        >${escapeHtml(f.label)}</button>
      `
      )
      .join('');

    const rarityChipsHtml = CODEX_RARITY_FILTERS.map(
      (r) => `
        <button
          type="button"
          class="codex-filter-chip rarity-chip-${r.id} ${rarityFilter === r.id ? 'active' : ''}"
          data-codex-rarity="${r.id}"
        >${escapeHtml(r.label)}</button>
      `
    ).join('');

    const modeTogglesHtml =
      codexMode === 'collection'
        ? `
          <label class="codex-droponly-toggle">
            <input type="checkbox" data-col-registrable="true" ${registrableOnly ? 'checked' : ''} />
            <span>등록 가능만</span>
          </label>
          <label class="codex-droponly-toggle">
            <input type="checkbox" data-col-incomplete="true" ${incompleteOnly ? 'checked' : ''} />
            <span>미완성만</span>
          </label>
        `
        : `
          <label class="codex-droponly-toggle">
            <input type="checkbox" data-codex-droponly="true" ${dropOnlyOnly ? 'checked' : ''} />
            <span>드랍 전용만</span>
          </label>
        `;

    containerEl.innerHTML = `
      <div class="codex-mode-tabs-bar" role="tablist" aria-label="도감 모드 전환">
        <button
          type="button"
          class="forge-mode-tab-btn ${codexMode === 'drop' ? 'active' : ''}"
          data-codex-mode="drop"
        >
          📜 드랍처 도감 · 사냥터 이동
        </button>
        <button
          type="button"
          class="forge-mode-tab-btn ${codexMode === 'collection' ? 'active' : ''}"
          data-codex-mode="collection"
        >
          <span>🏛 장비 수집 도감 (${colMod.totalCount}/${colMod.maxCount})</span>
          ${readyCount > 0 ? `<span class="forge-craftable-dot">${readyCount}</span>` : ''}
        </button>
      </div>
      ${
        codexMode === 'collection'
          ? '<div class="col-summary-banner" data-col-summary-banner="true"></div>'
          : ''
      }
      <div class="${MODAL_SPLIT_CLASSES.container} ${splitCls} codex-modal-root" data-modal-split="true" data-codex-modal="true">
        <div class="${MODAL_SPLIT_CLASSES.leftPane} codex-left-pane">
          <div class="codex-toolbar">
            <div class="codex-search-row">
              <input
                type="search"
                class="codex-search-input"
                data-codex-search="true"
                placeholder="${codexMode === 'collection' ? '수집 장비·부위·사냥터 검색...' : '아이템·몬스터·사냥터 검색...'}"
                value="${escapeHtml(searchQuery)}"
                autocomplete="off"
              />
              ${modeTogglesHtml}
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

    containerEl.querySelectorAll('[data-codex-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.codexMode === 'collection' ? 'collection' : 'drop';
        if (nextMode !== codexMode) {
          codexMode = nextMode;
          collectionFeedback = null;
          render(containerEl);
        }
      });
    });

    const rootEl = containerEl.querySelector('.codex-modal-root');
    if (!rootEl) return;

    if (codexMode === 'collection') {
      updateCollectionBannerInPlace(containerEl);
    }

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

    const regOnlyChk = rootEl.querySelector('[data-col-registrable]');
    if (regOnlyChk) {
      regOnlyChk.addEventListener('change', (e) => {
        registrableOnly = Boolean(e.target.checked);
        renderListAndDetailInPlace(rootEl);
      });
    }

    const incOnlyChk = rootEl.querySelector('[data-col-incomplete]');
    if (incOnlyChk) {
      incOnlyChk.addEventListener('change', (e) => {
        incompleteOnly = Boolean(e.target.checked);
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
    collectionFeedback = null;
  }

  return {
    openWithContext,
    render,
    close
  };
}
