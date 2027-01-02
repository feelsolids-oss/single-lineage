/* ==========================================================================
   craftingPanel.js - [Phase C4] 속삭임 섬 대장장이 '철루' 제작 공방 3모드 적응형 UI
   - landscape(저높이 <=500px 포함) · square: 2단 가로 분할(좌측 카테고리·레시피 / 우측 재료·수량·제작)
   - portrait: 상단 컴팩트 스크롤 목록 + 하단 한 손 엄지 조작 패널
   - 순수 규칙은 src/core/crafting.js SSOT에 위임, 실제 차감·지급은 서버 권위 api_craft_item RPC 호출
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import {
  CRAFT_CATEGORIES,
  CRAFT_CATEGORY_LABELS,
  CRAFT_REJECT_CODES,
  clampCraftQuantity,
  listCraftRecipes,
  evaluateCraftRecipe
} from '../core/crafting.js';
import { MONSTER_TAG_LABELS } from '../core/rules.js';
import { resolveItemSources, formatItemSourceLines } from '../core/itemSources.js';
import { createSplitModalContainer } from './layoutMode.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const GRADE_KOR_LABELS = Object.freeze({
  common: '일반',
  uncommon: '고급',
  rare: '희귀',
  unique: '영웅',
  legendary: '전설'
});

const SLOT_KOR_LABELS = Object.freeze({
  weapon: '무기',
  helm: '투구',
  armor: '갑옷',
  cloak: '망토',
  gloves: '장갑',
  boots: '부츠',
  sub: '보조·장신구',
  necklace: '목걸이',
  ring: '반지',
  consumable: '비전 소모품',
  material: '정련 재료'
});

/**
 * 제작 공방 모달 2단 분할 여부 판정 (portrait / square / landscape 및 저높이 <= 500px 규격 대응)
 */
export function resolveCraftModalSplit(layoutState, { minSplitWidthPx = 560 } = {}) {
  if (!layoutState || typeof layoutState !== 'object') return false;
  const mode = String(layoutState.mode || 'landscape');
  const width = Math.max(1, Number(layoutState.width) || 1280);
  if (mode === 'portrait') return false;
  if (layoutState.isSplitModal === true) return true;
  return (mode === 'landscape' || mode === 'square') && width >= minSplitWidthPx;
}

function formatClassBadgeText(item, myClassId) {
  if (!item) return '공용';
  if (item.kind === 'skill_tome') {
    const clsName = GameData.CLASSES?.[item.requiredClass]?.name || item.requiredClass;
    return item.requiredClass === myClassId ? `${clsName} (내 직업)` : `${clsName} 전용`;
  }
  if (Array.isArray(item.classes) && item.classes.length > 0 && item.classes.length < 4) {
    const names = item.classes.map((cid) => GameData.CLASSES?.[cid]?.name || cid).join('·');
    return item.classes.includes(myClassId) ? `${names} (착용 가능)` : `${names} 전용`;
  }
  return '전 직업 공용';
}

function buildResultItemStatsHtml(item) {
  if (!item) return '';
  const chips = [];
  if (item.kind === 'skill_tome') {
    const sk = item.skillId ? GameData.SKILLS?.[item.skillId] : null;
    chips.push(`<span class="craft-stat-chip">요구 레벨 <strong>Lv.${item.requiredLevel || 32}</strong></span>`);
    if (sk) {
      chips.push(`<span class="craft-stat-chip">해금 스킬 <strong>${escapeHtml(sk.name)}</strong></span>`);
    }
    chips.push(`<span class="craft-stat-chip">거래·우편·결의단 창고 <strong>가능(습득 전)</strong></span>`);
    return chips.join('');
  }
  if (item.kind === 'scroll_leap_enchant') {
    chips.push(`<span class="craft-stat-chip">효과 <strong>강화 성공 시 +2 단계 즉시 도약</strong></span>`);
    chips.push(`<span class="craft-stat-chip">안전 구간 <strong>100% 성공 도약</strong></span>`);
    chips.push(`<span class="craft-stat-chip">거래·우편·결의단 창고 <strong>가능</strong></span>`);
    return chips.join('');
  }
  if (item.slot === 'material' || item.kind === 'material') {
    chips.push(`<span class="craft-stat-chip">분류 <strong>스택형 정련 재료</strong></span>`);
    chips.push(`<span class="craft-stat-chip">거래·우편·결의단 창고 <strong>가능</strong></span>`);
    return chips.join('');
  }
  if (item.volatile) {
    chips.push(
      `<span class="craft-stat-chip is-volatile">불안정 고대 무구 <strong>안전 +${item.safeEnhance ?? 0} · 실패 시 소멸(골편 1개 환원)</strong></span>`
    );
  }
  if (Number.isInteger(item.requiredLevel) && item.requiredLevel > 1) {
    chips.push(`<span class="craft-stat-chip">착용 요구 <strong>Lv.${item.requiredLevel}+</strong></span>`);
  }
  if (Number(item.atk) > 0) {
    chips.push(`<span class="craft-stat-chip">공격력 <strong>+${item.atk}</strong></span>`);
  }
  if (Number(item.def) > 0) {
    chips.push(`<span class="craft-stat-chip">방어력 <strong>+${item.def}</strong></span>`);
  }
  if (Number(item.bonusHp) > 0) {
    chips.push(`<span class="craft-stat-chip">최대 HP <strong>+${item.bonusHp}</strong></span>`);
  }
  if (Number(item.bonusMp) > 0) {
    chips.push(`<span class="craft-stat-chip">최대 MP <strong>+${item.bonusMp}</strong></span>`);
  }
  if (Number(item.critBonus) > 0) {
    chips.push(`<span class="craft-stat-chip">치명타 <strong>+${Math.round(item.critBonus * 100)}%</strong></span>`);
  }
  if (Number(item.hitBonus) > 0) {
    chips.push(`<span class="craft-stat-chip">명중 <strong>+${Math.round(item.hitBonus * 100)}%p</strong></span>`);
  }
  if (item.vsTags && typeof item.vsTags === 'object') {
    for (const [tagKey, bonusVal] of Object.entries(item.vsTags)) {
      if (Number(bonusVal) > 0) {
        const kor = MONSTER_TAG_LABELS?.[tagKey] || tagKey;
        chips.push(
          `<span class="craft-stat-chip">대 ${escapeHtml(kor)} <strong>+${Math.round(Number(bonusVal) * 100)}%</strong></span>`
        );
      }
    }
  }
  if (Number(item.maxEnhance) > 0) {
    chips.push(`<span class="craft-stat-chip">강화 상한 <strong>+${item.maxEnhance}</strong></span>`);
  }
  return chips.join('');
}

function formatRejectReasonText(evalRes) {
  if (!evalRes || evalRes.canCraft) return '';
  switch (evalRes.code) {
    case CRAFT_REJECT_CODES.INSUFFICIENT_MATERIALS: {
      const names = (evalRes.missingMaterials || [])
        .map((m) => `${m.itemName} ${m.deficitQty}개`)
        .join(', ');
      return `부족 재료: ${names}`;
    }
    case CRAFT_REJECT_CODES.INSUFFICIENT_CRONIA:
      return `뎅이 ${evalRes.deficitCronia.toLocaleString()} 부족합니다.`;
    case CRAFT_REJECT_CODES.STACK_CAP_EXCEEDED:
      return '최대 보유 수량(9,999개)을 초과할 수 없습니다.';
    case CRAFT_REJECT_CODES.INVENTORY_FULL:
      return '가방 빈 슬롯이 부족합니다. 장비를 정리한 뒤 시도해주세요.';
    case CRAFT_REJECT_CODES.NON_STACKABLE_MULTI_QTY:
      return '장비 아이템은 1회 1개씩만 단조할 수 있습니다.';
    default:
      return '제작 조건을 충족하지 못했습니다.';
  }
}

export function createCraftingPanelController({
  getState,
  getLayoutState,
  craftItem,
  drawIconToCanvas,
  onAfterMutate
} = {}) {
  let activeCategory = 'all';
  let selectedRecipeId = null;
  let selectedQty = 1;
  let craftInFlight = false;
  let feedback = null;
  let expandedMaterialId = null;

  function setFeedback(tone, text) {
    feedback = text ? { tone, text } : null;
  }

  function clearFeedback() {
    feedback = null;
  }

  function getCatalogRecipes(classId = null, category = activeCategory) {
    return listCraftRecipes(GameData.CRAFT_RECIPES || [], {
      category,
      classId,
      itemsById: GameData.ITEMS || {}
    });
  }

  function ensureSelectedRecipe(recipes) {
    if (!Array.isArray(recipes) || recipes.length === 0) {
      selectedRecipeId = null;
      return null;
    }
    const found = recipes.find((r) => r.id === selectedRecipeId);
    if (found) return found;
    selectedRecipeId = recipes[0].id;
    selectedQty = 1;
    return recipes[0];
  }

  function countCraftableInCategory(player, category) {
    const list = getCatalogRecipes(player?.classId || null, category);
    const itemsById = GameData.ITEMS || {};
    let count = 0;
    for (const r of list) {
      const ev = evaluateCraftRecipe({ recipe: r, qty: 1, player, itemsById });
      if (ev.canCraft) count += 1;
    }
    return count;
  }

  function getLiveSignature() {
    const st = getState?.();
    const p = st?.player;
    if (!p) return '';
    const recipes = GameData.CRAFT_RECIPES || [];
    const matIds = new Set();
    for (const r of recipes) {
      matIds.add(r.resultItemId);
      for (const m of r.materials || []) {
        matIds.add(m.itemId);
      }
    }
    const matSnap = Array.from(matIds)
      .sort()
      .map((id) => [id, Math.max(0, Math.floor(Number(p.consumables?.[id]) || 0))]);
    return JSON.stringify([
      p.classId,
      p.level,
      Math.floor(Number(p.cur ?? p.gold ?? 0)),
      Array.isArray(p.bagEquips) ? p.bagEquips.length : 0,
      p.unlockedSkills || [],
      matSnap
    ]);
  }

  function render(containerEl) {
    if (!containerEl) return;
    const st = getState?.();
    const p = st?.player;
    if (!p) return;

    const itemsById = GameData.ITEMS || {};
    const layoutState = getLayoutState?.();
    const useSplit = resolveCraftModalSplit(layoutState);
    const recipes = getCatalogRecipes(p.classId, activeCategory);
    const selectedRecipe = ensureSelectedRecipe(recipes);
    const selectedItem = selectedRecipe ? itemsById[selectedRecipe.resultItemId] || null : null;
    const isStackableResult = Boolean(selectedItem?.stackable);

    selectedQty = clampCraftQuantity(selectedQty, { stackable: isStackableResult });

    containerEl.innerHTML = '';
    const scaffold = createSplitModalContainer(document, {
      isSplit: useSplit,
      extraClass: 'craft-split-layout'
    });
    containerEl.appendChild(scaffold.wrap);

    // ------------------------------------------------------------------
    // 좌측(또는 portrait 상단): 카테고리 필터 탭 + 레시피 목록
    // ------------------------------------------------------------------
    const catTabsHtml = CRAFT_CATEGORIES.map((cat) => {
      const craftableCnt = countCraftableInCategory(p, cat);
      const isAct = activeCategory === cat;
      return `
        <button type="button" class="craft-cat-btn ${isAct ? 'active' : ''}" data-craft-cat="${escapeHtml(cat)}">
          <span>${escapeHtml(CRAFT_CATEGORY_LABELS[cat] || cat)}</span>
          ${craftableCnt > 0 ? `<span class="craft-cat-ready-badge">${craftableCnt}</span>` : ''}
        </button>
      `;
    }).join('');

    const recipeRowsHtml =
      recipes.length === 0
        ? `<div class="modal-split-placeholder">해당 카테고리에 등록된 레시피가 없습니다.</div>`
        : recipes
            .map((recipe) => {
              const resTpl = itemsById[recipe.resultItemId] || null;
              const unitEval = evaluateCraftRecipe({
                recipe,
                qty: 1,
                player: p,
                itemsById
              });
              const isSel = selectedRecipe?.id === recipe.id;
              const gradeKey = resTpl?.grade || 'common';
              const gradeLabel =
                resTpl?.kind === 'skill_tome'
                  ? '비전 각인서'
                  : GRADE_KOR_LABELS[gradeKey] || '일반';
              const isLearnedTome =
                resTpl?.kind === 'skill_tome' &&
                resTpl.skillId &&
                Array.isArray(p.unlockedSkills) &&
                p.unlockedSkills.includes(resTpl.skillId);

              let statusPillHtml = '';
              if (unitEval.canCraft) {
                const maxTxt =
                  resTpl?.stackable && unitEval.maxCraftableQty > 1
                    ? ` · 최대 ${unitEval.maxCraftableQty}`
                    : '';
                statusPillHtml = `<span class="craft-status-pill is-craftable">⚒ 제작 가능${escapeHtml(maxTxt)}</span>`;
              } else if (unitEval.code === CRAFT_REJECT_CODES.INSUFFICIENT_MATERIALS) {
                statusPillHtml = `<span class="craft-status-pill is-short">재료 부족</span>`;
              } else if (unitEval.code === CRAFT_REJECT_CODES.INSUFFICIENT_CRONIA) {
                statusPillHtml = `<span class="craft-status-pill is-short">뎅 부족</span>`;
              } else {
                statusPillHtml = `<span class="craft-status-pill is-short">가방 한도</span>`;
              }

              const outQtySuffix = Number(recipe.resultQty) > 1 ? ` ×${recipe.resultQty}` : '';
              const iconKey = resTpl?.iconType || resTpl?.sprite || recipe.resultItemId;

              return `
                <button
                  type="button"
                  class="craft-recipe-row ${isSel ? 'selected' : ''} ${unitEval.canCraft ? 'is-craftable' : ''}"
                  data-craft-recipe-id="${escapeHtml(recipe.id)}"
                >
                  <canvas class="craft-row-icon" width="30" height="30" data-craft-icon="${escapeHtml(iconKey)}"></canvas>
                  <div class="craft-row-body">
                    <div class="craft-row-top">
                      <strong class="craft-row-name grade-${escapeHtml(gradeKey)}">${escapeHtml(recipe.name)}${escapeHtml(outQtySuffix)}</strong>
                      ${statusPillHtml}
                    </div>
                    <div class="craft-row-meta">
                      <span class="craft-grade-pill grade-${escapeHtml(gradeKey)}">${escapeHtml(gradeLabel)}</span>
                      <span>${Number(recipe.croniaCost || 0).toLocaleString()} 뎅</span>
                      ${isLearnedTome ? `<span class="craft-learned-pill">습득 완료</span>` : ''}
                    </div>
                  </div>
                </button>
              `;
            })
            .join('');

    scaffold.left.innerHTML = `
      <div class="craft-cat-tabs" role="tablist" aria-label="제작 공방 카테고리">
        ${catTabsHtml}
      </div>
      <div class="craft-recipe-list" role="listbox" aria-label="철루 제작 레시피 목록">
        ${recipeRowsHtml}
      </div>
    `;

    // ------------------------------------------------------------------
    // 우측(또는 portrait 하단): 선택 레시피 결과 스펙 · 보유/필요 재료 · 수량 · 제작 버튼
    // ------------------------------------------------------------------
    if (!selectedRecipe || !selectedItem) {
      scaffold.right.innerHTML = `<div class="modal-split-placeholder">좌측 목록에서 단조하거나 합성할 레시피를 선택하세요.</div>`;
    } else {
      const evalRes = evaluateCraftRecipe({
        recipe: selectedRecipe,
        qty: selectedQty,
        player: p,
        itemsById
      });
      const curVal = evalRes.availableCronia;
      const reqCronia = evalRes.totalCroniaCost;
      const croniaShort = evalRes.deficitCronia > 0;
      const gradeKey = selectedItem.grade || 'common';
      const slotKor =
        selectedItem.kind === 'skill_tome'
          ? '비전 각인서'
          : SLOT_KOR_LABELS[selectedItem.slot] || '장비';
      const classBadge = formatClassBadgeText(selectedItem, p.classId);
      const unitOut = Math.max(1, Number(selectedRecipe.resultQty) || 1);
      const totalOut = unitOut * evalRes.effectiveQty;
      const currentOwnedStack = isStackableResult
        ? Math.max(0, Math.floor(Number(p.consumables?.[selectedItem.id]) || 0))
        : 0;
      const isLearnedTome =
        selectedItem.kind === 'skill_tome' &&
        selectedItem.skillId &&
        Array.isArray(p.unlockedSkills) &&
        p.unlockedSkills.includes(selectedItem.skillId);

      const materialsHtml = evalRes.materials
        .map((m) => {
          const okCls = m.sufficient ? 'is-ok' : 'is-short';
          const countBadge = m.sufficient
            ? `${m.ownedQty.toLocaleString()} / ${m.requiredQty.toLocaleString()}`
            : `${m.ownedQty.toLocaleString()} / ${m.requiredQty.toLocaleString()} (-${m.deficitQty.toLocaleString()})`;
          const isOpen = expandedMaterialId === m.itemId;
          let sourceHtml = '';
          if (isOpen) {
            const srcLines = formatItemSourceLines(
              resolveItemSources(m.itemId, {
                monsters: GameData.MONSTERS,
                dropTables: GameData.DROP_TABLES,
                maps: GameData.MAPS,
                items: itemsById,
                shopCatalog: GameData.SHOP_CATALOG,
                craftRecipes: GameData.CRAFT_RECIPES
              })
            );
            sourceHtml = `<div class="craft-mat-source">${srcLines
              .map((l) => `<div>${escapeHtml(l)}</div>`)
              .join('')}</div>`;
          }
          return `
            <div class="craft-mat-block">
            <div class="craft-mat-row ${okCls} is-clickable" data-craft-mat="${escapeHtml(m.itemId)}" role="button" tabindex="0" aria-expanded="${isOpen ? 'true' : 'false'}">
              <div class="craft-mat-left">
                <canvas class="craft-mat-icon" width="22" height="22" data-craft-icon="${escapeHtml(m.sprite)}"></canvas>
                <span class="craft-mat-name">${escapeHtml(m.itemName)} <small>${isOpen ? '▲ 획득처' : '▼ 획득처'}</small></span>
              </div>
              <strong class="craft-mat-qty">${escapeHtml(countBadge)}</strong>
            </div>
            ${sourceHtml}
            </div>
          `;
        })
        .join('');

      const qtyControlHtml = isStackableResult
        ? `
          <div class="craft-qty-bar" aria-label="스택형 제작 수량 조절">
            <button type="button" class="btn-classic craft-qty-btn" data-craft-qty-delta="-10" ${craftInFlight || selectedQty <= 1 ? 'disabled' : ''}>-10</button>
            <button type="button" class="btn-classic craft-qty-btn" data-craft-qty-delta="-1" ${craftInFlight || selectedQty <= 1 ? 'disabled' : ''}>-1</button>
            <div class="craft-qty-readout">
              <strong>${evalRes.effectiveQty}회</strong>
              <span>총 +${totalOut.toLocaleString()}개 (보유 ${currentOwnedStack.toLocaleString()})</span>
            </div>
            <button type="button" class="btn-classic craft-qty-btn" data-craft-qty-delta="1" ${craftInFlight || selectedQty >= 99 ? 'disabled' : ''}>+1</button>
            <button type="button" class="btn-classic craft-qty-btn" data-craft-qty-delta="10" ${craftInFlight || selectedQty >= 99 ? 'disabled' : ''}>+10</button>
            <button type="button" class="btn-classic gold craft-qty-btn" data-craft-qty-max="1" ${craftInFlight || evalRes.maxCraftableQty <= 0 ? 'disabled' : ''}>MAX(${evalRes.maxCraftableQty})</button>
          </div>
        `
        : `
          <div class="craft-fixed-qty-line">
            <span>단조 수량: <strong>1개 고정</strong> (장비 아이템)</span>
            <span>미장착 가방: <strong>${Array.isArray(p.bagEquips) ? p.bagEquips.length : 0} / 150칸</strong></span>
          </div>
        `;

      const rejectReason = formatRejectReasonText(evalRes);
      const feedbackHtml = feedback
        ? `<div class="craft-feedback is-${feedback.tone === 'err' ? 'err' : 'ok'}">${escapeHtml(feedback.text)}</div>`
        : !evalRes.canCraft
          ? `<div class="craft-feedback is-err">⚠ ${escapeHtml(rejectReason)}</div>`
          : isLearnedTome
            ? `<div class="craft-feedback is-info">💡 이미 습득한 스킬의 각인서입니다. 합성 후 동료 거래·우편·결의단 창고 지원용으로 활용할 수 있습니다.</div>`
            : `<div class="craft-feedback is-ok">✓ 모든 재료와 뎅이 준비되었습니다. 서버 단일 트랜잭션으로 즉시 제작합니다.</div>`;

      const submitLabel = craftInFlight
        ? '⚒ 모루 단조 처리 중...'
        : evalRes.canCraft
          ? `⚒ [${selectedItem.name}] ${totalOut > 1 ? `${totalOut}개 ` : ''}제작하기 (${reqCronia.toLocaleString()} 뎅)`
          : '제작 재료 또는 뎅 부족';

      const iconKey = selectedItem.iconType || selectedItem.sprite || selectedItem.id;

      scaffold.right.innerHTML = `
        <div class="craft-detail-panel">
          <div class="craft-gold-strip ${croniaShort ? 'is-short' : ''}">
            <span>보유 <strong>${curVal.toLocaleString()}</strong> 뎅</span>
            <span>필요 <strong>${reqCronia.toLocaleString()}</strong> 뎅</span>
          </div>

          <div class="craft-result-card">
            <canvas class="craft-detail-icon" width="36" height="36" data-craft-icon="${escapeHtml(iconKey)}"></canvas>
            <div class="craft-result-meta">
              <div class="craft-result-title-row">
                <strong class="grade-${escapeHtml(gradeKey)}">${escapeHtml(selectedItem.name)}${unitOut > 1 ? ` ×${unitOut}` : ''}</strong>
                <span class="craft-slot-pill">${escapeHtml(slotKor)} · ${escapeHtml(classBadge)}</span>
              </div>
              <div class="craft-result-desc">${escapeHtml(selectedRecipe.desc || selectedItem.desc || '')}</div>
            </div>
          </div>

          <div class="craft-stats-row">
            ${buildResultItemStatsHtml(selectedItem)}
          </div>

          <div class="craft-mat-section">
            <div class="craft-section-title">
              <span>투입 재료 (보유 / 필요)</span>
              <span>${evalRes.missingMaterials.length === 0 ? '전종 충족' : `${evalRes.missingMaterials.length}종 부족`}</span>
            </div>
            <div class="craft-mat-list">
              ${materialsHtml}
            </div>
          </div>

          ${qtyControlHtml}
          ${feedbackHtml}

          <button
            type="button"
            class="btn-classic gold craft-submit-btn"
            id="btnSubmitCraftItem"
            ${evalRes.canCraft && !craftInFlight ? '' : 'disabled'}
          >
            ${escapeHtml(submitLabel)}
          </button>
        </div>
      `;
    }

    // 픽셀 아이콘 일괄 렌더링
    containerEl.querySelectorAll('canvas[data-craft-icon]').forEach((cvs) => {
      drawIconToCanvas?.(cvs, cvs.dataset.craftIcon);
    });

    // 재료 클릭: 획득처(드랍 몬스터·출현 맵·상점·제작) 펼침/접기
    containerEl.querySelectorAll('[data-craft-mat]').forEach((row) => {
      const toggle = () => {
        const id = row.dataset.craftMat;
        expandedMaterialId = expandedMaterialId === id ? null : id;
        render(containerEl);
      };
      row.addEventListener('click', toggle);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });
    });

    // 카테고리 전환
    containerEl.querySelectorAll('[data-craft-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (craftInFlight) return;
        const nextCat = btn.dataset.craftCat;
        if (nextCat && CRAFT_CATEGORIES.includes(nextCat) && nextCat !== activeCategory) {
          activeCategory = nextCat;
          selectedQty = 1;
          clearFeedback();
          render(containerEl);
        }
      });
    });

    // 레시피 선택
    containerEl.querySelectorAll('[data-craft-recipe-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (craftInFlight) return;
        const nextId = btn.dataset.craftRecipeId;
        if (nextId && nextId !== selectedRecipeId) {
          selectedRecipeId = nextId;
          expandedMaterialId = null;
          selectedQty = 1;
          clearFeedback();
          render(containerEl);
        }
      });
    });

    // 수량 증감
    containerEl.querySelectorAll('[data-craft-qty-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (craftInFlight || !isStackableResult) return;
        const delta = Number(btn.dataset.craftQtyDelta) || 0;
        selectedQty = clampCraftQuantity(selectedQty + delta, { stackable: true });
        clearFeedback();
        render(containerEl);
      });
    });

    const maxBtn = containerEl.querySelector('[data-craft-qty-max]');
    if (maxBtn && selectedRecipe && isStackableResult) {
      maxBtn.addEventListener('click', () => {
        if (craftInFlight) return;
        const ev = evaluateCraftRecipe({
          recipe: selectedRecipe,
          qty: 1,
          player: p,
          itemsById
        });
        if (ev.maxCraftableQty >= 1) {
          selectedQty = clampCraftQuantity(ev.maxCraftableQty, { stackable: true });
          clearFeedback();
          render(containerEl);
        }
      });
    }

    // 서버 권위 제작 실행
    const submitBtn = containerEl.querySelector('#btnSubmitCraftItem');
    if (submitBtn && selectedRecipe) {
      submitBtn.addEventListener('click', async () => {
        if (craftInFlight || typeof craftItem !== 'function') return;
        const reqRecipeId = selectedRecipe.id;
        const reqQty = selectedQty;
        craftInFlight = true;
        clearFeedback();
        render(containerEl);

        try {
          const res = await craftItem(reqRecipeId, reqQty);
          if (res?.ok) {
            setFeedback(
              'ok',
              `⚒ [${res.resultItemName}] ${res.resultQty}개 제작 완료! (-${Number(res.totalCost || 0).toLocaleString()} 뎅)`
            );
            const stAfter = getState?.();
            if (stAfter?.player && isStackableResult) {
              const afterEval = evaluateCraftRecipe({
                recipe: selectedRecipe,
                qty: 1,
                player: stAfter.player,
                itemsById
              });
              selectedQty =
                afterEval.maxCraftableQty >= 1
                  ? Math.min(selectedQty, afterEval.maxCraftableQty)
                  : 1;
            } else {
              selectedQty = 1;
            }
            onAfterMutate?.();
          } else {
            setFeedback('err', res?.error || '서버에서 제작 요청이 거부되었습니다.');
          }
        } catch (err) {
          setFeedback('err', err?.message || '제작 요청 중 네트워크 오류가 발생했습니다.');
        } finally {
          craftInFlight = false;
          if (containerEl.isConnected) {
            render(containerEl);
          }
        }
      });
    }
  }

  function close() {
    expandedMaterialId = null;
    clearFeedback();
    selectedQty = 1;
  }

  return {
    render,
    close,
    getLiveSignature,
    isBusy: () => craftInFlight,
    getActiveCategory: () => activeCategory,
    setCategory: (cat) => {
      if (CRAFT_CATEGORIES.includes(cat)) {
        activeCategory = cat;
        selectedQty = 1;
        clearFeedback();
      }
    },
    getSelectedRecipeId: () => selectedRecipeId,
    setSelectedRecipeId: (recipeId) => {
      selectedRecipeId = recipeId || null;
      selectedQty = 1;
      clearFeedback();
    }
  };
}

