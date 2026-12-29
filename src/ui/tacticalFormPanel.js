/* ==========================================================================
   tacticalFormPanel.js - [Phase C10] 6단계 레벨별 전술 형상 도감 · 선호 외형 · 가속 도핑 패널
   - portrait / square / landscape 3모드 반응형 2단 분할 규격 준수
   - Canvas 2D 오프스크린 베이킹 실루엣 초상화 + 공속·이속·비선공 상한·부가 보너스 표시
   - 선호 변신 외형('auto_highest' 또는 해금 특정 형상) 지정 및 스마트 오토 도핑 토글 연동
   ========================================================================== */

import {
  FORM_IMPRINT_SCROLL_ID,
  HASTE_STAGE1_ITEM_ID,
  PREFERRED_FORM_AUTO_HIGHEST,
  TACTICAL_FORMS,
  getClassStage2HasteItemId
} from '../core/tacticalForms.js';
import { GameData } from '../data/gameData.js';
import { SpriteBank } from '../render/spriteBank.js';
import { createSplitModalContainer } from './layoutMode.js';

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
    `<span class="comp-stat-chip">이동속도 <strong>+${Math.round(form.moveSpeedBonus * 100)}%</strong></span>`,
    `<span class="comp-stat-chip is-assist">일반 몬스터 비선공 <strong>Lv.${form.nonAggroMaxLevel} 이하</strong></span>`
  ];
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
    const resolvedId = tfState?.resolvedForm?.id;
    if (resolvedId && forms.some((f) => f.id === resolvedId)) {
      selectedFormId = resolvedId;
      return forms.find((f) => f.id === resolvedId) || forms[0];
    }
    selectedFormId = forms[0].id;
    return forms[0];
  }

  function getLiveSignature() {
    const { st, tfState } = resolveSnapshot();
    if (!tfState || !st?.player) return '';
    return JSON.stringify([
      selectedFormId,
      st.player.level,
      tfState.preferredFormId,
      tfState.activeFormId,
      Math.ceil(Number(tfState.formRemainSec) || 0),
      Math.ceil(Number(tfState.stage1RemainSec) || 0),
      Math.ceil(Number(tfState.stage2RemainSec) || 0),
      tfState.scrollCount,
      tfState.stage1ItemCount,
      tfState.stage2ItemCount,
      tfState.autoTacticalForm,
      tfState.autoHasteStage1,
      tfState.autoHasteStage2
    ]);
  }

  function render(hostEl) {
    if (!hostEl) return;
    const { st, tfState } = resolveSnapshot();
    if (!tfState || !st?.player) {
      hostEl.innerHTML = `<div class="modal-split-placeholder">전술 형상 도감을 불러오는 중입니다.</div>`;
      return;
    }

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

    const forms = Array.isArray(tfState.forms) && tfState.forms.length > 0 ? tfState.forms : TACTICAL_FORMS;
    const selected = ensureSelection(forms, tfState);
    const unlockedCount = forms.filter((f) => f.unlocked || st.player.level >= f.unlockLevel).length;
    const tempoMultText = `${Number(st.derivedStats?.atkSpeedMult || tfState.tempo?.speedMultiplier || 1).toFixed(2)}x`;
    const moveMultText = `${Number(st.derivedStats?.moveSpeedMult || 1).toFixed(2)}x`;
    const isAutoHighest =
      !tfState.preferredFormId || tfState.preferredFormId === PREFERRED_FORM_AUTO_HIGHEST;
    const stage2ItemId = tfState.stage2ItemId || getClassStage2HasteItemId(st.player.classId);
    const stage2Tpl = GameData.ITEMS?.[stage2ItemId] || GameData.CONSUMABLES?.[stage2ItemId] || null;
    const stage2Name = stage2Tpl?.name || '클래스 2단 가속 영약';

    const summaryHtml = `
      <div class="comp-summary-bar">
        <div class="comp-summary-cell">
          <span class="comp-sum-k">해금 형상</span>
          <strong>${unlockedCount} / ${forms.length}단계</strong>
        </div>
        <div class="comp-summary-cell">
          <span class="comp-sum-k">합산 공속 · 이속</span>
          <strong class="${tfState.activeFormId ? 'is-summoned' : ''}">${tempoMultText} · ${moveMultText}</strong>
        </div>
        <div class="comp-summary-cell">
          <span class="comp-sum-k">형상 각인 서</span>
          <strong>${Number(tfState.scrollCount || 0).toLocaleString()}장</strong>
        </div>
      </div>
      <div class="tf-pref-auto-bar">
        <button
          type="button"
          class="btn-classic ${isAutoHighest ? 'gold' : ''}"
          data-tf-prefer="${PREFERRED_FORM_AUTO_HIGHEST}"
          style="width:100%; font-size:11.5px; padding:5px 8px;"
        >
          ✦ 선호 외형: 달성 레벨 최상위 형상 자동 (${escapeHtml(tfState.highestUnlockedForm?.name || '수련 파수병 형상')})
        </button>
      </div>
    `;

    const listRowsHtml = forms
      .map((f) => {
        const isUnlocked = Boolean(f.unlocked ?? st.player.level >= f.unlockLevel);
        const isSelected = selected?.id === f.id;
        const isActive = tfState.activeFormId === f.id && Number(tfState.formRemainSec) > 0;
        const isPreferred = tfState.preferredFormId === f.id;

        let statusPill = `<span class="sb-tag is-locked">Lv.${f.unlockLevel} 해금</span>`;
        if (isActive) {
          statusPill = `<span class="sb-tag is-auto-on">변신 중 ${formatTempoDurationMmSs(tfState.formRemainSec)}</span>`;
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
            <canvas class="comp-row-canvas" data-tf-canvas="${escapeHtml(f.id)}" width="38" height="38"></canvas>
            <div class="comp-row-main">
              <div class="comp-row-top">
                <strong class="comp-row-name">Lv.${f.unlockLevel} ${escapeHtml(f.name)}</strong>
                ${statusPill}
              </div>
              <div class="comp-row-tags">
                <span class="sb-tag">공속 +${Math.round(f.atkSpeedBonus * 100)}% · 이속 +${Math.round(f.moveSpeedBonus * 100)}%</span>
                <span class="sb-tag">비선공 Lv.${f.nonAggroMaxLevel}</span>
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

    const selUnlocked = Boolean(selected.unlocked ?? st.player.level >= selected.unlockLevel);
    const selIsPreferred = tfState.preferredFormId === selected.id;
    const selIsActive = tfState.activeFormId === selected.id && Number(tfState.formRemainSec) > 0;
    const scrollCnt = Number(tfState.scrollCount || 0);
    const s1Cnt = Number(tfState.stage1ItemCount || 0);
    const s2Cnt = Number(tfState.stage2ItemCount || 0);
    const s1Rem = Math.max(0, Number(tfState.stage1RemainSec) || 0);
    const s2Rem = Math.max(0, Number(tfState.stage2RemainSec) || 0);

    const feedbackHtml = feedback
      ? `<div class="comp-feedback-banner tone-${escapeHtml(feedback.tone)}">${escapeHtml(feedback.text)}</div>`
      : '';

    rightPane.innerHTML = `
      <div class="comp-detail-panel">
        ${feedbackHtml}
        <div class="comp-detail-head">
          <canvas class="comp-detail-canvas" id="tfDetailPortraitCanvas" width="48" height="48"></canvas>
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
          🛡 <strong>비선공 규칙:</strong> 변신 유지 중 <strong>Lv.${selected.nonAggroMaxLevel} 이하</strong> 일반 몬스터는 먼저 공격하지 않습니다.
          <span>(단, 보스 몬스터 · 결의의 성소 수호 몬스터 · 먼저 타격한 몬스터는 정상 교전)</span>
        </div>

        <div class="comp-action-row" style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px;">
          <button
            type="button"
            class="btn-classic ${selIsPreferred ? 'gold' : ''}"
            id="btnTfSetPreferred"
            ${selUnlocked ? '' : 'disabled'}
            style="flex:1 1 140px;"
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
            ${selUnlocked && scrollCnt > 0 ? '' : 'disabled'}
            style="flex:1 1 170px;"
          >
            📜 ${selIsActive ? '형상 지속시간 갱신' : '이 형상으로 즉시 변신'} (${scrollCnt}장 · 10분)
          </button>
        </div>

        <div class="tf-doping-section">
          <div class="tf-doping-head">⚡ 1 · 2단 가속 도핑 & 스마트 오토 연동 (소프트캡 공속 1.65x / 이속 1.38x)</div>
          <div class="tf-doping-row">
            <div class="tf-doping-meta">
              <strong>1단 · 신속의 비약 (${s1Cnt}개)</strong>
              <span>${s1Rem > 0 ? `활성 ${formatTempoDurationMmSs(s1Rem)}` : '미적용'} · 이속 +10% / 공속 +0.12</span>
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
              <strong>2단 · ${escapeHtml(stage2Name)} (${s2Cnt}개)</strong>
              <span>${s2Rem > 0 ? `활성 ${formatTempoDurationMmSs(s2Rem)}` : '미적용'} · 클래스 전용 2단 가속</span>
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
              <strong>전술 형상 · 형상 각인 서 (${scrollCnt}장)</strong>
              <span>${tfState.activeForm ? `${escapeHtml(tfState.activeForm.name)} (${formatTempoDurationMmSs(tfState.formRemainSec)})` : '미적용'}</span>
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

    // 베이킹된 오프스크린 실루엣 초상화 캔버스 마운트
    hostEl.querySelectorAll('canvas[data-tf-canvas]').forEach((cvs) => {
      const fId = cvs.getAttribute('data-tf-canvas');
      SpriteBank.drawTacticalFormPortrait(cvs, fId);
    });
    const detailCanvas = rightPane.querySelector('#tfDetailPortraitCanvas');
    if (detailCanvas) {
      SpriteBank.drawTacticalFormPortrait(detailCanvas, selected.id);
    }

    // 이벤트 바인딩
    leftPane.querySelectorAll('[data-tf-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedFormId = btn.getAttribute('data-tf-select');
        feedback = null;
        render(hostEl);
      });
    });

    leftPane.querySelectorAll('[data-tf-prefer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pref = btn.getAttribute('data-tf-prefer') || PREFERRED_FORM_AUTO_HIGHEST;
        const res = setPreferredTacticalForm?.(pref);
        if (res?.ok) {
          setFeedback('ok', '선호 변신 외형이 [달성 레벨 최상위 자동]으로 설정되었습니다.');
        } else {
          setFeedback('err', res?.msg || '선호 형상을 변경할 수 없습니다.');
        }
        onAfterMutate?.();
        render(hostEl);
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
        onAfterMutate?.();
        render(hostEl);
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
        onAfterMutate?.();
        render(hostEl);
      });
    }

    const btnUseS1 = rightPane.querySelector('#btnTfUseStage1');
    if (btnUseS1) {
      btnUseS1.addEventListener('click', () => {
        const ok = useConsumableItem?.(HASTE_STAGE1_ITEM_ID);
        setFeedback(ok ? 'ok' : 'err', ok ? '1단 가속 [신속의 비약]이 발동되었습니다.' : '신속의 비약을 사용할 수 없습니다.');
        onAfterMutate?.();
        render(hostEl);
      });
    }

    const btnUseS2 = rightPane.querySelector('#btnTfUseStage2');
    if (btnUseS2) {
      btnUseS2.addEventListener('click', () => {
        const ok = useConsumableItem?.(stage2ItemId);
        setFeedback(ok ? 'ok' : 'err', ok ? `2단 가속 [${stage2Name}]이 발동되었습니다.` : `${stage2Name}을 사용할 수 없습니다.`);
        onAfterMutate?.();
        render(hostEl);
      });
    }

    rightPane.querySelectorAll('input[data-tf-auto]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const key = chk.getAttribute('data-tf-auto');
        if (key && typeof onChangeAutoToggle === 'function') {
          onChangeAutoToggle(key, Boolean(chk.checked));
          onAfterMutate?.();
          render(hostEl);
        }
      });
    });
  }

  return {
    render,
    close,
    getLiveSignature,
    setSelectedFormId(id) {
      selectedFormId = id;
    }
  };
}
