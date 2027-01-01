/* ==========================================================================
   tacticalFormPanel.js - [Phase C10] 6단계 레벨별 전술 형상 도감 · 선호 외형 · 가속 도핑 패널
   - portrait / square / landscape 3모드 반응형 2단 분할 규격 준수
   - Canvas 2D 오프스크린 베이킹 실루엣 초상화 + 공속·이속·비선공 상한·부가 보너스 표시
   - 선호 변신 외형('auto_highest' 또는 해금 특정 형상) 지정 및 스마트 오토 도핑 토글 연동
   ========================================================================== */

import {
  BASE_APPEARANCE_AGGRO_FORM_ID,
  FORM_IMPRINT_SCROLL_ID,
  HASTE_STAGE1_ITEM_ID,
  PREFERRED_FORM_AUTO_HIGHEST,
  TACTICAL_FORMS,
  getClassStage2HasteItemId,
  isBaseAppearanceTacticalForm,
  resolveTacticalForm
} from '../core/tacticalForms.js';
import { GameData } from '../data/gameData.js';
import { AtlasLoader } from '../gfx/atlasLoader.js';
import {
  TACTICAL_FORM_ATLAS_KEYS,
  resolveEntityAtlasKey
} from '../gfx/atlasManifest.js';
import { SpriteBank } from '../render/spriteBank.js';
import { SpriteAtlas } from './spriteAtlas.js';
import {
  captureModalScrollState,
  restoreModalScrollState
} from './inventoryScrollGuard.js';
import { createSplitModalContainer } from './layoutMode.js';

const PORTRAIT_THEMES = Object.freeze({
  form_vanguard_recruit: Object.freeze({ top: '#242b33', bot: '#0c1014', trim: '#8a9bae' }),
  form_iron_hound: Object.freeze({ top: '#1a2733', bot: '#090e14', trim: '#38bdf8' }),
  form_ashen_stalker: Object.freeze({ top: '#1c2436', bot: '#090b12', trim: '#60a5fa' }),
  form_crimson_warden: Object.freeze({ top: '#35171c', bot: '#0e090a', trim: '#f2c94c' }),
  form_abyss_reaper: Object.freeze({ top: '#251a36', bot: '#090810', trim: '#7c3aed' }),
  form_valtra_archon: Object.freeze({ top: '#3b2d1c', bot: '#12100d', trim: '#f2c94c' }),
  form_heroic_awakening: Object.freeze({ top: '#36211c', bot: '#100b0a', trim: '#f59e0b' })
});

export function drawTacticalFormPortraitSmart(canvas, formId, player = null) {
  if (!canvas || typeof canvas.getContext !== 'function') return false;
  if (isBaseAppearanceTacticalForm(formId)) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const w = canvas.width || 48;
    const h = canvas.height || 48;
    const theme = PORTRAIT_THEMES.form_heroic_awakening;
    const classId = String(player?.classId || 'knight').trim().toLowerCase() || 'knight';
    const heroAtlasKey = resolveEntityAtlasKey(
      {
        classId,
        equipment: player?.equipment || null,
        weaponEnchant: Number(player?.equipment?.weapon?.enchant) || 0
      },
      { ignoreTacticalForm: true, ignorePolymorph: true }
    );
    AtlasLoader.ensureLoaded?.(heroAtlasKey);
    const readyHero =
      AtlasLoader.getReadySurface?.(heroAtlasKey) ||
      AtlasLoader.getReadySurface?.(`char_${classId}_base`);

    ctx.clearRect?.(0, 0, w, h);
    if (typeof ctx.createLinearGradient === 'function') {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, theme.top);
      grad.addColorStop(1, theme.bot);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = theme.bot;
    }
    ctx.fillRect?.(0, 0, w, h);

    let drawn = false;
    if (readyHero?.surface && readyHero?.entry && typeof ctx.drawImage === 'function') {
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) {
        ctx.imageSmoothingQuality = 'high';
      }
      const cw = readyHero.entry.cellWidth || 96;
      const ch = readyHero.entry.cellHeight || 96;
      ctx.drawImage(readyHero.surface, 4, 2, cw - 8, ch - 4, 2, 2, w - 4, h - 4);
      drawn = true;
    } else if (SpriteAtlas?.hasSpriteSheet?.(classId) && typeof ctx.drawImage === 'function') {
      ctx.imageSmoothingEnabled = false;
      drawn = Boolean(
        SpriteAtlas.drawSpriteFrame(ctx, classId, 'idle', 0, Math.round(w * 0.5), h - 5, {
          scale: w >= 64 ? 1.5 : 1
        })
      );
    } else if (
      typeof document !== 'undefined' &&
      typeof document?.createElement === 'function' &&
      typeof SpriteBank.drawClassPortrait === 'function'
    ) {
      drawn = Boolean(SpriteBank.drawClassPortrait(canvas, classId));
    }

    if (!drawn && typeof ctx.fillRect === 'function') {
      ctx.fillStyle = '#cfa863';
      ctx.fillRect(Math.round(w * 0.28), Math.round(h * 0.22), Math.round(w * 0.44), Math.round(h * 0.58));
      drawn = true;
    }

    if (typeof ctx.strokeRect === 'function') {
      ctx.strokeStyle = theme.trim;
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
    }
    return drawn;
  }

  const ready = AtlasLoader.getReadySurface?.(formId);
  if (ready?.surface && ready?.entry) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const w = canvas.width || 48;
    const h = canvas.height || 48;
    const theme = PORTRAIT_THEMES[formId] || PORTRAIT_THEMES.form_vanguard_recruit;
    ctx.clearRect(0, 0, w, h);
    if (typeof ctx.createLinearGradient === 'function') {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, theme.top);
      grad.addColorStop(1, theme.bot);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = theme.bot;
    }
    ctx.fillRect(0, 0, w, h);

    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'high';
    }
    const cw = ready.entry.cellWidth || 128;
    const ch = ready.entry.cellHeight || 128;
    // idle[0] 셀(0, 0, 128, 128)에서 상단~전신이 꽉 차도록 여백 6px 크롭
    ctx.drawImage(ready.surface, 6, 4, cw - 12, ch - 8, 2, 2, w - 4, h - 4);

    ctx.strokeStyle = theme.trim;
    ctx.lineWidth = 1;
    if (typeof ctx.strokeRect === 'function') {
      ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
    }
    return true;
  }
  return Boolean(SpriteBank.drawTacticalFormPortrait?.(canvas, formId));
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function resolveTacticalFormModalSplit(layoutState, { minSplitWidthPx = 560 } = {}) {
  if (!layoutState || typeof layoutState !== 'object') return false;
  const mode = String(layoutState.mode || 'landscape');
  const width = Math.max(1, Number(layoutState.width) || 1280);
  if (mode === 'portrait') return false;
  if (layoutState.isSplitModal === true) return true;
  return (mode === 'landscape' || mode === 'square') && width >= minSplitWidthPx;
}

export function formatTempoDurationMmSs(seconds) {
  const sec = Math.max(0, Math.ceil(Number(seconds) || 0));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function buildTacticalFormBonusChipsHtml(form) {
  if (!form) return '';
  const chips = [
    `<span class="comp-stat-chip">공격·시전 속도 <strong>+${Math.round(form.atkSpeedBonus * 100)}%</strong></span>`,
    `<span class="comp-stat-chip">이동속도 <strong>+${Math.round(form.moveSpeedBonus * 100)}%</strong></span>`
  ];
  if (form.nonAggroMaxLevel > 0) {
    chips.push(
      `<span class="comp-stat-chip is-assist">일반 몬스터 비선공 <strong>Lv.${form.nonAggroMaxLevel} 이하</strong></span>`
    );
  } else {
    chips.push(
      `<span class="comp-stat-chip is-slot">몬스터 선공 <strong>선공 허용 (반격·몰이 특화)</strong></span>`
    );
  }
  if (form.preservesBaseAppearance) {
    chips.push(`<span class="comp-stat-chip">외형 <strong>기본 캐릭터 외형 유지</strong></span>`);
  }
  if (Number(form.evasionBonusPct) > 0) {
    chips.push(`<span class="comp-stat-chip">회피율 <strong>+${form.evasionBonusPct}%p</strong></span>`);
  }
  if (Number(form.critBonus) > 0) {
    chips.push(
      `<span class="comp-stat-chip">치명타 확률 <strong>+${Math.round(form.critBonus * 100)}%p</strong></span>`
    );
  }
  if (Number(form.bossTelegraphReduction) > 0) {
    chips.push(
      `<span class="comp-stat-chip">보스 예고 장판 피해 <strong>-${Math.round(form.bossTelegraphReduction * 100)}%</strong></span>`
    );
  }
  return chips.join('');
}

export function createTacticalFormPanelController({
  getState,
  getLayoutState,
  getTacticalFormState,
  setPreferredTacticalForm,
  applyTacticalForm,
  useConsumableItem,
  onChangeAutoToggle,
  onAfterMutate
} = {}) {
  let selectedFormId = null;
  let feedback = null;
  let preloadPromise = null;

  function setFeedback(tone, text) {
    feedback = text ? { tone, text } : null;
  }

  function close() {
    feedback = null;
  }

  function resolveSnapshot() {
    const st = typeof getState === 'function' ? getState() : null;
    const tfState =
      (typeof getTacticalFormState === 'function' ? getTacticalFormState() : null) ||
      st?.tacticalForms ||
      null;
    return { st, tfState };
  }

  function readNormalizedTfMetrics(st, tfState) {
    const playerLv = Math.max(1, Number(st?.player?.level || tfState?.level || 1));
    const forms =
      Array.isArray(tfState?.forms) && tfState.forms.length > 0 ? tfState.forms : TACTICAL_FORMS;
    const formRemSec = Math.max(
      0,
      Number(tfState?.formRemainSec ?? tfState?.remainSec ?? 0) || 0
    );
    const activeFormId = formRemSec > 0 && tfState?.activeFormId ? tfState.activeFormId : null;
    const activeForm =
      activeFormId
        ? tfState?.activeForm || forms.find((f) => f.id === activeFormId) || null
        : null;
    const legacyPolyActive = Boolean(
      tfState?.legacyPolymorphActive ??
        (st?.player?.polymorph?.activeId && Number(st?.player?.polymorph?.remainSec) > 0)
    );
    const imprintCnt = Math.max(
      0,
      Math.floor(
        Number(
          tfState?.imprintScrollCount ??
            st?.player?.consumables?.[FORM_IMPRINT_SCROLL_ID] ??
            tfState?.scrollCount ??
            0
        )
      )
    );
    const polyCnt = Math.max(
      0,
      Math.floor(
        Number(
          tfState?.polyScrollCount ??
            (tfState?.imprintScrollCount !== undefined
              ? 0
              : st?.player?.consumables?.poly_scroll ?? 0)
        )
      )
    );
    const scrollCnt =
      tfState?.imprintScrollCount !== undefined || tfState?.polyScrollCount !== undefined
        ? Math.max(0, Math.floor(Number(tfState?.scrollCount ?? imprintCnt + polyCnt)))
        : Math.max(0, Math.floor(Number(tfState?.scrollCount ?? 0))) + polyCnt;
    const s1Cnt = Math.max(
      0,
      Math.floor(Number(tfState?.stage1ItemCount ?? tfState?.stage1Stock ?? 0))
    );
    const s2Cnt = Math.max(
      0,
      Math.floor(Number(tfState?.stage2ItemCount ?? tfState?.classStage2Stock ?? 0))
    );
    const s1Rem = Math.max(0, Number(tfState?.stage1RemainSec) || 0);
    const s2Rem = Math.max(0, Number(tfState?.stage2RemainSec) || 0);
    const stage2ItemId =
      tfState?.stage2CatalogItemId ||
      tfState?.classStage2ItemId ||
      tfState?.stage2ItemId ||
      getClassStage2HasteItemId(st?.player?.classId);
    const highestUnlockedForm =
      tfState?.highestUnlockedForm ||
      resolveTacticalForm(playerLv, PREFERRED_FORM_AUTO_HIGHEST);
    return {
      playerLv,
      forms,
      formRemSec,
      activeFormId,
      activeForm,
      legacyPolyActive,
      imprintCnt,
      polyCnt,
      scrollCnt,
      s1Cnt,
      s2Cnt,
      s1Rem,
      s2Rem,
      stage2ItemId,
      highestUnlockedForm
    };
  }

  function ensureSelection(forms = [], tfState = null) {
    if (!Array.isArray(forms) || forms.length === 0) {
      selectedFormId = null;
      return null;
    }
    if (selectedFormId && forms.some((f) => f.id === selectedFormId)) {
      return forms.find((f) => f.id === selectedFormId) || forms[0];
    }
    const activeId = tfState?.activeFormId;
    if (activeId && forms.some((f) => f.id === activeId)) {
      selectedFormId = activeId;
      return forms.find((f) => f.id === activeId) || forms[0];
    }
    const resolvedId = tfState?.resolvedForm?.id || tfState?.resolvedTargetForm?.id;
    if (resolvedId && forms.some((f) => f.id === resolvedId)) {
      selectedFormId = resolvedId;
      return forms.find((f) => f.id === resolvedId) || forms[0];
    }
    selectedFormId = forms[0].id;
    return forms[0];
  }

  /**
   * 구조적 DOM 시그니처:
   * - 단순 1초 타이머 카운트다운(MM:SS)이나 수량 증감(1 -> 2 등, 0 경계 제외)에서는 변하지 않아
   *   innerHTML 전체 초기화·캔버스 7종 재드로우·스크롤/포커스 점멸을 원천 차단한다.
   */
  function getLiveSignature() {
    const { st, tfState } = resolveSnapshot();
    if (!tfState || !st?.player) return '';
    const layoutState = typeof getLayoutState === 'function' ? getLayoutState() : null;
    const isSplit = resolveTacticalFormModalSplit(layoutState);
    const m = readNormalizedTfMetrics(st, tfState);
    const unlockedCount = m.forms.filter((f) => f.unlocked ?? m.playerLv >= f.unlockLevel).length;
    return JSON.stringify([
      selectedFormId,
      isSplit,
      st.player.classId || 'knight',
      unlockedCount,
      tfState.preferredFormId || PREFERRED_FORM_AUTO_HIGHEST,
      m.activeFormId || '',
      m.legacyPolyActive,
      m.scrollCnt > 0,
      m.s1Cnt > 0,
      m.s2Cnt > 0,
      m.s1Rem > 0,
      m.s2Rem > 0,
      m.stage2ItemId || '',
      Boolean(tfState.autoTacticalForm),
      Boolean(tfState.autoHasteStage1),
      Boolean(tfState.autoHasteStage2),
      feedback ? `${feedback.tone}:${feedback.text}` : ''
    ]);
  }

  function formatScrollStockBreakdown(_imprintCnt, _polyCnt, scrollCnt) {
    return `${scrollCnt.toLocaleString()}장`;
  }

  /**
   * DOM 재생성 없이 카운트다운 타이머(MM:SS), 보유 수량, 합산 속도 배율 텍스트만 인플레이스 갱신한다.
   */
  function patchLiveValues(hostEl) {
    if (!hostEl) return false;
    const root = hostEl.querySelector('.tactical-form-split-layout') || hostEl;
    if (!root.querySelector('[data-tf-live="scroll-summary"]')) return false;
    const { st, tfState } = resolveSnapshot();
    if (!tfState || !st?.player) return false;

    const m = readNormalizedTfMetrics(st, tfState);
    const tempoMultText = `${Number(
      st.derivedStats?.atkSpeedMult || tfState.tempoModifiers?.speedMultiplier || tfState.tempo?.speedMultiplier || 1
    ).toFixed(2)}x`;
    const moveMultText = `${Number(st.derivedStats?.moveSpeedMult || 1).toFixed(2)}x`;
    const stage2Tpl =
      GameData.ITEMS?.[m.stage2ItemId] || GameData.CONSUMABLES?.[m.stage2ItemId] || null;
    const stage2Name = stage2Tpl?.name || '클래스 2단 가속 영약';

    const setTxt = (sel, text) => {
      const node = root.querySelector(sel);
      if (node && node.textContent !== text) {
        node.textContent = text;
      }
    };

    setTxt('[data-tf-live="speed-summary"]', `${tempoMultText} · ${moveMultText}`);
    setTxt('[data-tf-live="scroll-summary"]', `${m.scrollCnt.toLocaleString()}장`);

    if (m.activeFormId) {
      setTxt(
        `[data-tf-live="row-active-${m.activeFormId}"]`,
        `변신 중 ${formatTempoDurationMmSs(m.formRemSec)}`
      );
    }

    const selected = ensureSelection(m.forms, tfState);
    if (selected) {
      const selIsActive = m.activeFormId === selected.id && m.formRemSec > 0;
      setTxt(
        '[data-tf-live="transform-btn-label"]',
        `📜 ${selIsActive ? '형상 지속시간 갱신' : '이 형상으로 즉시 변신'} (${m.scrollCnt}장 · 10분)`
      );
    }

    setTxt('[data-tf-live="s1-title"]', `1단 · 신속의 비약 (${m.s1Cnt}개)`);
    setTxt(
      '[data-tf-live="s1-sub"]',
      `${m.s1Rem > 0 ? `활성 ${formatTempoDurationMmSs(m.s1Rem)}` : '미적용'} · 이속 +10% / 공속 +0.12`
    );
    setTxt('[data-tf-live="s2-title"]', `2단 · ${stage2Name} (${m.s2Cnt}개)`);
    setTxt(
      '[data-tf-live="s2-sub"]',
      `${m.s2Rem > 0 ? `활성 ${formatTempoDurationMmSs(m.s2Rem)}` : '미적용'} · 클래스 전용 2단 가속`
    );
    setTxt(
      '[data-tf-live="form-title"]',
      `전술 형상 · 형상 서판 (${formatScrollStockBreakdown(m.imprintCnt, m.polyCnt, m.scrollCnt)})`
    );
    setTxt(
      '[data-tf-live="form-sub"]',
      m.activeForm
        ? `${m.activeForm.name} (${formatTempoDurationMmSs(m.formRemSec)})`
        : '미적용'
    );
    return true;
  }

  function render(hostEl) {
    if (!hostEl) return;
    const { st, tfState } = resolveSnapshot();
    if (!tfState || !st?.player) {
      hostEl.innerHTML = `<div class="modal-split-placeholder">전술 형상 도감을 불러오는 중입니다.</div>`;
      return;
    }

    const hadExistingLayout = Boolean(hostEl.querySelector('.tactical-form-split-layout'));
    const savedScroll = hadExistingLayout ? captureModalScrollState(hostEl) : null;

    const doc = hostEl.ownerDocument || document;
    const layoutState = typeof getLayoutState === 'function' ? getLayoutState() : null;
    const isSplit = resolveTacticalFormModalSplit(layoutState);
    hostEl.innerHTML = '';

    const split = createSplitModalContainer(doc, {
      isSplit,
      extraClass: 'companion-split-layout tactical-form-split-layout'
    });
    const leftPane = split ? split.left : hostEl;
    const rightPane = split ? split.right : hostEl;
    if (split) {
      hostEl.appendChild(split.wrap);
    }

    const m = readNormalizedTfMetrics(st, tfState);
    const forms = m.forms;
    const selected = ensureSelection(forms, tfState);
    const unlockedCount = forms.filter((f) => f.unlocked ?? m.playerLv >= f.unlockLevel).length;
    const tempoMultText = `${Number(
      st.derivedStats?.atkSpeedMult || tfState.tempoModifiers?.speedMultiplier || tfState.tempo?.speedMultiplier || 1
    ).toFixed(2)}x`;
    const moveMultText = `${Number(st.derivedStats?.moveSpeedMult || 1).toFixed(2)}x`;
    const isAutoHighest =
      !tfState.preferredFormId || tfState.preferredFormId === PREFERRED_FORM_AUTO_HIGHEST;
    const isBaseAggroPreferred = tfState.preferredFormId === BASE_APPEARANCE_AGGRO_FORM_ID;
    const baseAggroUnlocked = m.playerLv >= 60;
    const stage2ItemId = m.stage2ItemId;
    const stage2Tpl = GameData.ITEMS?.[stage2ItemId] || GameData.CONSUMABLES?.[stage2ItemId] || null;
    const stage2Name = stage2Tpl?.name || '클래스 2단 가속 영약';

    const summaryHtml = `
      <div class="comp-summary-bar">
        <div class="comp-summary-cell">
          <span class="comp-sum-k">해금 형상</span>
          <strong>${unlockedCount} / ${forms.length}종</strong>
        </div>
        <div class="comp-summary-cell">
          <span class="comp-sum-k">합산 공속 · 이속</span>
          <strong class="${m.activeFormId ? 'is-summoned' : ''}" data-tf-live="speed-summary">${tempoMultText} · ${moveMultText}</strong>
        </div>
        <div class="comp-summary-cell">
          <span class="comp-sum-k">형상 서판</span>
          <strong data-tf-live="scroll-summary">${m.scrollCnt.toLocaleString()}장</strong>
        </div>
      </div>
      <div class="tf-pref-auto-bar" style="display:flex; flex-direction:column; gap:5px;">
        <button
          type="button"
          class="btn-classic ${isAutoHighest ? 'gold' : ''}"
          data-tf-prefer="${PREFERRED_FORM_AUTO_HIGHEST}"
          style="width:100%; font-size:11.5px; padding:5px 8px;"
        >
          ✦ 선호 외형: 달성 레벨 최상위 형상 자동 (${escapeHtml(m.highestUnlockedForm?.name || '수련 파수병 형상')} · 비선공)
        </button>
        <button
          type="button"
          class="btn-classic ${isBaseAggroPreferred ? 'gold' : ''}"
          data-tf-prefer="${BASE_APPEARANCE_AGGRO_FORM_ID}"
          ${baseAggroUnlocked ? '' : 'disabled'}
          style="width:100%; font-size:11.5px; padding:5px 8px;"
        >
          ⚔ 선호 외형: Lv.60 기본 캐릭터 외형 · 선공 허용 (${baseAggroUnlocked ? '반격 · 광역 사냥 특화' : 'Lv.60 달성 시 해금'})
        </button>
      </div>
    `;

    const listRowsHtml = forms
      .map((f) => {
        const isUnlocked = Boolean(f.unlocked ?? m.playerLv >= f.unlockLevel);
        const isSelected = selected?.id === f.id;
        const isActive = m.activeFormId === f.id && m.formRemSec > 0;
        const isPreferred = tfState.preferredFormId === f.id;

        let statusPill = `<span class="sb-tag is-locked">Lv.${f.unlockLevel} 해금</span>`;
        if (isActive) {
          statusPill = `<span class="sb-tag is-auto-on" data-tf-live="row-active-${escapeHtml(f.id)}">변신 중 ${formatTempoDurationMmSs(m.formRemSec)}</span>`;
        } else if (isPreferred && isUnlocked) {
          statusPill = `<span class="sb-tag is-slot">선호 지정</span>`;
        } else if (isUnlocked) {
          statusPill = `<span class="sb-tag is-unlocked">해금 완료</span>`;
        }

        return `
          <button
            type="button"
            class="comp-row-btn ${isSelected ? 'is-selected' : ''} ${isUnlocked ? 'is-unlocked' : 'is-locked'}"
            data-tf-select="${escapeHtml(f.id)}"
          >
            <canvas class="comp-row-canvas tf-hd-portrait" data-tf-canvas="${escapeHtml(f.id)}" width="44" height="44"></canvas>
            <div class="comp-row-main">
              <div class="comp-row-top">
                <strong class="comp-row-name">Lv.${f.unlockLevel} ${escapeHtml(f.name)}</strong>
                ${statusPill}
              </div>
              <div class="comp-row-tags">
                <span class="sb-tag">공속 +${Math.round(f.atkSpeedBonus * 100)}% · 이속 +${Math.round(f.moveSpeedBonus * 100)}%</span>
                ${
                  f.nonAggroMaxLevel > 0
                    ? `<span class="sb-tag">비선공 Lv.${f.nonAggroMaxLevel}</span>`
                    : `<span class="sb-tag is-slot">기본외형 · 선공허용</span>`
                }
              </div>
            </div>
          </button>
        `;
      })
      .join('');

    leftPane.innerHTML = `
      ${summaryHtml}
      <div class="comp-list" role="listbox" aria-label="전술 형상 6단계 도감">
        ${listRowsHtml}
      </div>
    `;

    if (!selected) {
      rightPane.innerHTML = `<div class="modal-split-placeholder">전술 형상을 선택해주세요.</div>`;
      return;
    }

    const selUnlocked = Boolean(selected.unlocked ?? m.playerLv >= selected.unlockLevel);
    const selIsPreferred = tfState.preferredFormId === selected.id;
    const selIsActive = m.activeFormId === selected.id && m.formRemSec > 0;
    const anyFormActive = Boolean(m.activeFormId || m.legacyPolyActive);
    const scrollCnt = m.scrollCnt;
    const s1Cnt = m.s1Cnt;
    const s2Cnt = m.s2Cnt;
    const s1Rem = m.s1Rem;
    const s2Rem = m.s2Rem;

    const feedbackHtml = feedback
      ? `<div class="comp-feedback-banner tone-${escapeHtml(feedback.tone)}">${escapeHtml(feedback.text)}</div>`
      : '';

    rightPane.innerHTML = `
      <div class="comp-detail-panel">
        ${feedbackHtml}
        <div class="comp-detail-head">
          <canvas class="comp-detail-canvas tf-hd-portrait" id="tfDetailPortraitCanvas" width="72" height="72"></canvas>
          <div class="comp-detail-title-box">
            <div class="comp-detail-title-row">
              <strong>${escapeHtml(selected.name)}</strong>
              <span class="sb-tag ${selUnlocked ? 'is-unlocked' : 'is-locked'}">해금 Lv.${selected.unlockLevel}</span>
            </div>
            <p class="comp-detail-desc">${escapeHtml(selected.desc || '')}</p>
          </div>
        </div>

        <div class="comp-chip-wrap">
          ${buildTacticalFormBonusChipsHtml(selected)}
        </div>

        <div class="tf-rule-callout">
          ${
            selected.nonAggroMaxLevel > 0
              ? `🛡 <strong>비선공 규칙:</strong> 변신 유지 중 <strong>Lv.${selected.nonAggroMaxLevel} 이하</strong> 일반 몬스터는 먼저 공격하지 않습니다.
          <span>(단, 보스 몬스터 · 결의의 성소 수호 몬스터 · 먼저 타격한 몬스터는 정상 교전)</span>`
              : `⚔ <strong>선공 허용 · 기본 외형 규칙:</strong> Lv.60 집행관 화신과 <strong>동일한 최고위 전투 능력치</strong>를 유지하면서 <strong>기본 캐릭터 외형</strong> 그대로 일반 몬스터의 <strong>선공을 허용</strong>합니다.
          <span>(철갑기사 반격 태세 사냥 · 흑마법사 몰이 광역 사냥에 최적화)</span>`
          }
        </div>

        <div class="comp-action-row" style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px;">
          <button
            type="button"
            class="btn-classic ${selIsPreferred ? 'gold' : ''}"
            id="btnTfSetPreferred"
            ${selUnlocked ? '' : 'disabled'}
            style="flex:1 1 130px;"
          >
            ${
              !selUnlocked
                ? `Lv.${selected.unlockLevel} 달성 필요`
                : selIsPreferred
                  ? '✓ 선호 형상 지정됨'
                  : '이 형상을 선호 외형으로 지정'
            }
          </button>
          <button
            type="button"
            class="btn-classic gold"
            id="btnTfTransformNow"
            data-tf-live="transform-btn-label"
            ${selUnlocked && scrollCnt > 0 ? '' : 'disabled'}
            style="flex:1 1 165px;"
          >
            📜 ${selIsActive ? '형상 지속시간 갱신' : '이 형상으로 즉시 변신'} (${scrollCnt}장 · 10분)
          </button>
          ${
            anyFormActive
              ? `<button type="button" class="btn-classic danger" id="btnTfCancelForm" style="flex:0 0 auto; padding:6px 10px;">형상 해제</button>`
              : ''
          }
        </div>

        <div class="tf-doping-section">
          <div class="tf-doping-head">⚡ 1 · 2단 가속 도핑 & 스마트 오토 연동 (소프트캡 공속 1.65x / 이속 1.38x)</div>
          <div class="tf-doping-row">
            <div class="tf-doping-meta">
              <strong data-tf-live="s1-title">1단 · 신속의 비약 (${s1Cnt}개)</strong>
              <span data-tf-live="s1-sub">${s1Rem > 0 ? `활성 ${formatTempoDurationMmSs(s1Rem)}` : '미적용'} · 이속 +10% / 공속 +0.12</span>
            </div>
            <div class="tf-doping-btns">
              <button type="button" class="btn-classic" id="btnTfUseStage1" ${s1Cnt > 0 ? '' : 'disabled'}>즉시 사용</button>
              <label class="tf-auto-chk">
                <input type="checkbox" data-tf-auto="autoHasteStage1" ${tfState.autoHasteStage1 ? 'checked' : ''}>
                <span>자동</span>
              </label>
            </div>
          </div>

          <div class="tf-doping-row">
            <div class="tf-doping-meta">
              <strong data-tf-live="s2-title">2단 · ${escapeHtml(stage2Name)} (${s2Cnt}개)</strong>
              <span data-tf-live="s2-sub">${s2Rem > 0 ? `활성 ${formatTempoDurationMmSs(s2Rem)}` : '미적용'} · 클래스 전용 2단 가속</span>
            </div>
            <div class="tf-doping-btns">
              <button type="button" class="btn-classic" id="btnTfUseStage2" ${s2Cnt > 0 ? '' : 'disabled'}>즉시 사용</button>
              <label class="tf-auto-chk">
                <input type="checkbox" data-tf-auto="autoHasteStage2" ${tfState.autoHasteStage2 ? 'checked' : ''}>
                <span>자동</span>
              </label>
            </div>
          </div>

          <div class="tf-doping-row">
            <div class="tf-doping-meta">
              <strong data-tf-live="form-title">전술 형상 · 형상 서판 (${formatScrollStockBreakdown(m.imprintCnt, m.polyCnt, scrollCnt)})</strong>
              <span data-tf-live="form-sub">${m.activeForm ? `${escapeHtml(m.activeForm.name)} (${formatTempoDurationMmSs(m.formRemSec)})` : '미적용'}</span>
            </div>
            <div class="tf-doping-btns">
              <label class="tf-auto-chk">
                <input type="checkbox" data-tf-auto="autoTacticalForm" ${tfState.autoTacticalForm ? 'checked' : ''}>
                <span>만료 시 자동 재변신</span>
              </label>
            </div>
          </div>
        </div>
      </div>
    `;

    // 트랙 B 고디테일 외부 아틀라스 초상화 우선 렌더링 -> 미로드 시 절차적 초상화 폴백
    const repaintAllPortraits = () => {
      hostEl.querySelectorAll('canvas[data-tf-canvas]').forEach((cvs) => {
        const fId = cvs.getAttribute('data-tf-canvas');
        drawTacticalFormPortraitSmart(cvs, fId, st.player);
      });
      const detailCanvas = rightPane.querySelector('#tfDetailPortraitCanvas');
      if (detailCanvas) {
        drawTacticalFormPortraitSmart(detailCanvas, selected.id, st.player);
      }
    };
    repaintAllPortraits();

    // 도감 진입 시 6종 전술 형상 시트 비동기 프리로드 (중복 호출 없이 1회 캐시) -> 완료 시 현재 마운트된 캔버스만 갱신
    const heroPreviewKey = resolveEntityAtlasKey(
      {
        classId: st.player?.classId || 'knight',
        equipment: st.player?.equipment || null,
        weaponEnchant: Number(st.player?.equipment?.weapon?.enchant) || 0
      },
      { ignoreTacticalForm: true, ignorePolymorph: true }
    );
    const preloadKeys = [...TACTICAL_FORM_ATLAS_KEYS, heroPreviewKey];
    const hasUnloaded = preloadKeys.some(
      (k) => AtlasLoader.getSheetStatus?.(k)?.state === 'UNLOADED'
    );
    if (hasUnloaded && !preloadPromise && typeof AtlasLoader.preloadSheets === 'function') {
      preloadPromise = AtlasLoader.preloadSheets(preloadKeys)
        .then((res) => {
          if (res?.readyCount > 0 && hostEl.isConnected !== false) {
            const liveSnap = resolveSnapshot();
            const livePlayer = liveSnap.st?.player || st.player;
            const liveDetail = hostEl.querySelector('#tfDetailPortraitCanvas');
            hostEl.querySelectorAll('canvas[data-tf-canvas]').forEach((cvs) => {
              const fId = cvs.getAttribute('data-tf-canvas');
              drawTacticalFormPortraitSmart(cvs, fId, livePlayer);
            });
            if (liveDetail && selectedFormId) {
              drawTacticalFormPortraitSmart(liveDetail, selectedFormId, livePlayer);
            }
          }
        })
        .finally(() => {
          preloadPromise = null;
        });
    }

    if (savedScroll) {
      restoreModalScrollState(hostEl, savedScroll);
    }

    // 이벤트 바인딩
    leftPane.querySelectorAll('[data-tf-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedFormId = btn.getAttribute('data-tf-select');
        feedback = null;
        render(hostEl);
        onAfterMutate?.();
      });
    });

    leftPane.querySelectorAll('[data-tf-prefer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pref = btn.getAttribute('data-tf-prefer') || PREFERRED_FORM_AUTO_HIGHEST;
        const res = setPreferredTacticalForm?.(pref);
        if (res?.ok) {
          if (pref === BASE_APPEARANCE_AGGRO_FORM_ID) {
            selectedFormId = BASE_APPEARANCE_AGGRO_FORM_ID;
            setFeedback(
              'ok',
              '선호 변신 외형이 [본연의 영웅 각성 (기본 외형 · 선공 허용)]으로 설정되었습니다.'
            );
          } else {
            setFeedback('ok', '선호 변신 외형이 [달성 레벨 최상위 자동 (비선공)]으로 설정되었습니다.');
          }
        } else {
          setFeedback('err', res?.msg || '선호 형상을 변경할 수 없습니다.');
        }
        render(hostEl);
        onAfterMutate?.();
      });
    });

    const btnPrefer = rightPane.querySelector('#btnTfSetPreferred');
    if (btnPrefer) {
      btnPrefer.addEventListener('click', () => {
        const res = setPreferredTacticalForm?.(selected.id);
        if (res?.ok) {
          setFeedback('ok', `[${selected.name}] 외형이 선호 전술 형상으로 지정되었습니다.`);
        } else {
          setFeedback('err', res?.msg || '선호 형상을 지정할 수 없습니다.');
        }
        render(hostEl);
        onAfterMutate?.();
      });
    }

    const btnTransform = rightPane.querySelector('#btnTfTransformNow');
    if (btnTransform) {
      btnTransform.addEventListener('click', () => {
        const res = applyTacticalForm?.(selected.id);
        if (res?.ok) {
          setFeedback('ok', `✦ [${selected.name}] 전술 형상 각인 완료! (10분 지속)`);
        } else {
          setFeedback('err', res?.msg || `${FORM_IMPRINT_SCROLL_ID} 사용에 실패했습니다.`);
        }
        render(hostEl);
        onAfterMutate?.();
      });
    }

    const btnCancelForm = rightPane.querySelector('#btnTfCancelForm');
    if (btnCancelForm) {
      btnCancelForm.addEventListener('click', () => {
        const res = applyTacticalForm?.('cancel');
        if (res?.ok) {
          setFeedback('info', '전술 형상 각인을 해제하여 본래 외형으로 복귀했습니다.');
        } else {
          setFeedback('err', res?.msg || '형상을 해제할 수 없습니다.');
        }
        render(hostEl);
        onAfterMutate?.();
      });
    }

    const btnUseS1 = rightPane.querySelector('#btnTfUseStage1');
    if (btnUseS1) {
      btnUseS1.addEventListener('click', () => {
        const ok = useConsumableItem?.(HASTE_STAGE1_ITEM_ID);
        setFeedback(ok ? 'ok' : 'err', ok ? '1단 가속 [신속의 비약]이 발동되었습니다.' : '신속의 비약을 사용할 수 없습니다.');
        render(hostEl);
        onAfterMutate?.();
      });
    }

    const btnUseS2 = rightPane.querySelector('#btnTfUseStage2');
    if (btnUseS2) {
      btnUseS2.addEventListener('click', () => {
        const ok = useConsumableItem?.(stage2ItemId);
        setFeedback(ok ? 'ok' : 'err', ok ? `2단 가속 [${stage2Name}]이 발동되었습니다.` : `${stage2Name}을 사용할 수 없습니다.`);
        render(hostEl);
        onAfterMutate?.();
      });
    }

    rightPane.querySelectorAll('input[data-tf-auto]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const key = chk.getAttribute('data-tf-auto');
        if (key && typeof onChangeAutoToggle === 'function') {
          onChangeAutoToggle(key, Boolean(chk.checked));
          render(hostEl);
          onAfterMutate?.();
        }
      });
    });
  }

  return {
    render,
    close,
    getLiveSignature,
    patchLiveValues,
    setSelectedFormId(id) {
      selectedFormId = id;
    }
  };
}
