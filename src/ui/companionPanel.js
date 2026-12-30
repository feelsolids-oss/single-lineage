/* ==========================================================================
   companionPanel.js - [Phase C6] 1인 1슬롯 '사역마·원소 정령' 동행 계약·소환·오토 패널
   - portrait / square / landscape 3모드 반응형 및 저높이(<=500px) 2단 분할 규격 준수
   - VALTRA_PALETTE_32 절차적 도트 스프라이트 초상화 + 해금·장착·수동 소환·비안전지대 자동 재소환
   - 순수 규칙은 src/core/companions.js SSOT에 위임, 영구 해금은 서버 권위 api_unlock_companion 연동
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import {
  COMPANION_ARCHETYPE_LABELS,
  COMPANION_ELEMENT_LABELS,
  DEFAULT_COMPANION_SUMMON_SEC,
  SOUL_BOND_STONE_ID
} from '../core/companions.js';
import { createSplitModalContainer } from './layoutMode.js';
import {
  drawCompanionPortraitSmart,
  drawCompanionPortraitToCanvas
} from './companionSprites.js';
import { AtlasLoader } from '../gfx/atlasLoader.js';
import { COMPANION_ATLAS_KEYS } from '../gfx/atlasManifest.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 동행 관리 모달 2단 분할 여부 판정 (portrait / square / landscape 및 저높이 <= 500px 규격 대응)
 */
export function resolveCompanionModalSplit(layoutState, { minSplitWidthPx = 560 } = {}) {
  if (!layoutState || typeof layoutState !== 'object') return false;
  const mode = String(layoutState.mode || 'landscape');
  const width = Math.max(1, Number(layoutState.width) || 1280);
  if (mode === 'portrait') return false;
  if (layoutState.isSplitModal === true) return true;
  return (mode === 'landscape' || mode === 'square') && width >= minSplitWidthPx;
}

export function formatCompanionDurationMmSs(seconds) {
  const sec = Math.max(0, Math.ceil(Number(seconds) || 0));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function buildCompanionAuraChipsHtml(comp) {
  if (!comp) return '';
  const chips = [];
  if (Number(comp.moveSpeedBonus) > 0) {
    chips.push(
      `<span class="comp-stat-chip">이동속도 <strong>+${Math.round(comp.moveSpeedBonus * 100)}%</strong></span>`
    );
  }
  if (Number(comp.atkSpeedBonus) > 0) {
    chips.push(
      `<span class="comp-stat-chip">공격속도 <strong>+${Math.round(comp.atkSpeedBonus * 100)}%</strong></span>`
    );
  }
  if (Number(comp.defBonus) > 0) {
    chips.push(`<span class="comp-stat-chip">방어력(DEF) <strong>+${comp.defBonus}</strong></span>`);
  }
  if (Number(comp.bossTelegraphReduction) > 0) {
    chips.push(
      `<span class="comp-stat-chip">보스 장판 감쇄 <strong>-${Math.round(comp.bossTelegraphReduction * 100)}%</strong></span>`
    );
  }
  if (Number(comp.mpRegenBonus) > 0) {
    chips.push(`<span class="comp-stat-chip">초당 MP 회복 <strong>+${comp.mpRegenBonus}</strong></span>`);
  }
  if (Number(comp.rangedHitBonus) > 0) {
    chips.push(
      `<span class="comp-stat-chip">원거리 명중 <strong>+${Math.round(comp.rangedHitBonus * 100)}%p</strong></span>`
    );
  }
  if (Number(comp.critBonus) > 0) {
    chips.push(
      `<span class="comp-stat-chip">치명타 확률 <strong>+${Math.round(comp.critBonus * 100)}%p</strong></span>`
    );
  }

  const elemKor = COMPANION_ELEMENT_LABELS[comp.element] || comp.element;
  const intervalText = Number(comp.assistIntervalSec || 2.8).toFixed(1);
  const ratioPct = Math.round(Number(comp.assistDamageRatio || 0.16) * 100);
  chips.push(
    `<span class="comp-stat-chip is-assist">보조 타격 <strong>${intervalText}초 주기 ${escapeHtml(elemKor)} (${ratioPct}% + 레벨 보정)</strong></span>`
  );
  return chips.join('');
}

export function createCompanionPanelController({
  getState,
  getLayoutState,
  getCompanionState,
  unlockCompanionContract,
  setActiveCompanion,
  summonActiveCompanion,
  onChangeAutoSummon,
  drawIconToCanvas,
  onAfterMutate
} = {}) {
  let selectedCompanionId = null;
  let busy = false;
  let feedback = null;

  function setFeedback(tone, text) {
    feedback = text ? { tone, text } : null;
  }

  function clearFeedback() {
    feedback = null;
  }

  function resolveSnapshot() {
    const st = typeof getState === 'function' ? getState() : null;
    const compSt =
      (typeof getCompanionState === 'function' ? getCompanionState() : null) ||
      st?.companion ||
      null;
    return { st, compSt };
  }

  function ensureSelection(companions = [], activeCompanionId = null) {
    if (!Array.isArray(companions) || companions.length === 0) {
      selectedCompanionId = null;
      return null;
    }
    if (selectedCompanionId && companions.some((c) => c.id === selectedCompanionId)) {
      return companions.find((c) => c.id === selectedCompanionId) || companions[0];
    }
    if (activeCompanionId && companions.some((c) => c.id === activeCompanionId)) {
      selectedCompanionId = activeCompanionId;
      return companions.find((c) => c.id === activeCompanionId) || companions[0];
    }
    const firstUnlocked = companions.find((c) => c.unlocked);
    const firstWithContract = companions.find((c) => c.contractCount > 0);
    const picked = firstUnlocked || firstWithContract || companions[0];
    selectedCompanionId = picked.id;
    return picked;
  }

  function getLiveSignature() {
    const { st, compSt } = resolveSnapshot();
    if (!compSt) return '';
    const remRounded = Math.ceil(Number(compSt.summonRemainingSec) || 0);
    return JSON.stringify([
      selectedCompanionId,
      compSt.unlockedCompanions,
      compSt.activeCompanionId,
      remRounded,
      compSt.soulBondStoneCount,
      compSt.autoSummonCompanion,
      compSt.companions.map((c) => [c.id, c.unlocked, c.contractCount]),
      st?.player?.mapId || '',
      busy
    ]);
  }

  function render(hostEl) {
    if (!hostEl) return;
    const { st, compSt } = resolveSnapshot();
    if (!compSt || !st?.player) {
      hostEl.innerHTML = `<div class="modal-split-placeholder">동행 데이터를 불러오는 중입니다.</div>`;
      return;
    }

    const doc = hostEl.ownerDocument || document;
    const layoutState = typeof getLayoutState === 'function' ? getLayoutState() : null;
    const isSplit = resolveCompanionModalSplit(layoutState);
    hostEl.innerHTML = '';

    const split = createSplitModalContainer(doc, {
      isSplit,
      extraClass: 'companion-split-layout'
    });
    const leftPane = split ? split.left : hostEl;
    const rightPane = split ? split.right : hostEl;
    if (split) {
      hostEl.appendChild(split.wrap);
    }

    const companions = compSt.companions || [];
    const selected = ensureSelection(companions, compSt.activeCompanionId);
    const unlockedCount = compSt.unlockedCompanions?.length || 0;
    const remSec = Math.max(0, Number(compSt.summonRemainingSec) || 0);
    const stoneTpl = GameData.ITEMS?.[SOUL_BOND_STONE_ID] || null;
    const stoneDurationSec = Number(stoneTpl?.duration) || DEFAULT_COMPANION_SUMMON_SEC;
    const onSafeZone = Boolean(GameData.MAPS?.[st.player.mapId]?.isSafeZone);
    const worldTime = Number(st.worldTime) || 0;

    // 좌측 상단 요약 스트립
    const summaryHtml = `
      <div class="comp-summary-bar">
        <div class="comp-summary-cell">
          <span class="comp-sum-k">해금 계약</span>
          <strong>${unlockedCount} / ${companions.length}종</strong>
        </div>
        <div class="comp-summary-cell">
          <span class="comp-sum-k">소환 상태</span>
          <strong class="${compSt.isSummoned ? 'is-summoned' : ''}">${
            compSt.isSummoned
              ? `${escapeHtml(compSt.activeCompanion?.shortName || compSt.activeCompanion?.name || '활성')} (${formatCompanionDurationMmSs(remSec)})`
              : compSt.activeCompanion
                ? `${escapeHtml(compSt.activeCompanion.shortName || compSt.activeCompanion.name)} (미소환)`
                : '미장착'
          }</strong>
        </div>
        <div class="comp-summary-cell">
          <span class="comp-sum-k">영혼 결속석</span>
          <strong>${compSt.soulBondStoneCount.toLocaleString()}개</strong>
        </div>
      </div>
    `;

    const listRowsHtml = companions
      .map((c) => {
        const archKor = COMPANION_ARCHETYPE_LABELS[c.archetype] || '사역마';
        const elemKor = COMPANION_ELEMENT_LABELS[c.element] || c.element;
        const isSelected = selected?.id === c.id;
        let statusPill = `<span class="sb-tag is-locked">미해금</span>`;
        if (c.isSummoned) {
          statusPill = `<span class="sb-tag is-auto-on">소환 중 ${formatCompanionDurationMmSs(remSec)}</span>`;
        } else if (c.isActive) {
          statusPill = `<span class="sb-tag is-slot">대표 장착</span>`;
        } else if (c.unlocked) {
          statusPill = `<span class="sb-tag is-unlocked">계약 완료</span>`;
        } else if (c.contractCount > 0) {
          statusPill = `<span class="sb-tag is-tome-ready">계약석 ${c.contractCount}개 보유</span>`;
        }

        return `
          <button
            type="button"
            class="comp-row-btn ${isSelected ? 'is-selected' : ''} ${c.unlocked ? 'is-unlocked' : 'is-locked'}"
            data-companion-select="${escapeHtml(c.id)}"
          >
            <canvas class="comp-row-canvas tf-hd-portrait" data-companion-canvas="${escapeHtml(c.id)}" width="44" height="44"></canvas>
            <div class="comp-row-main">
              <div class="comp-row-top">
                <strong class="comp-row-name">${escapeHtml(c.name)}</strong>
                ${statusPill}
              </div>
              <div class="comp-row-tags">
                <span class="sb-tag">${escapeHtml(archKor)} · ${escapeHtml(elemKor)}</span>
              </div>
            </div>
          </button>
        `;
      })
      .join('');

    leftPane.innerHTML = `
      ${summaryHtml}
      <div class="comp-list" role="listbox" aria-label="동행체 목록">
        ${listRowsHtml}
      </div>
    `;

    // 우측 상세·조작 패널
    if (!selected) {
      rightPane.innerHTML = `<div class="modal-split-placeholder">동행체를 선택해주세요.</div>`;
    } else {
      const archKor = COMPANION_ARCHETYPE_LABELS[selected.archetype] || '사역마';
      const elemKor = COMPANION_ELEMENT_LABELS[selected.element] || selected.element;
      const contractTpl = GameData.ITEMS?.[selected.contractItemId] || null;
      const contractName = contractTpl?.name || selected.contractItemId;
      const autoOn = Boolean(compSt.autoSummonCompanion);

      const feedbackHtml = feedback
        ? `<div class="sb-feedback is-${feedback.tone === 'err' ? 'err' : feedback.tone === 'ok' ? 'ok' : 'info'}">${escapeHtml(feedback.text)}</div>`
        : '';

      let actionSectionHtml = '';
      if (!selected.unlocked) {
        const canUnlock = selected.contractCount >= 1 && !busy;
        actionSectionHtml = `
          <div class="sb-tome-learn-box comp-contract-box">
            <div class="sb-tome-badge-line">
              <canvas class="comp-mini-icon" id="compContractIconCanvas" width="24" height="24"></canvas>
              <span class="sb-tome-req-name">${escapeHtml(contractName)} (보유 ${selected.contractCount}개)</span>
              <span class="sb-tag">습득 전 거래·우편·결의단 창고 가능</span>
            </div>
            <div class="sb-tome-source-hint">
              비늘 골짜기·업화 벌판·잊혀진 지하 묘소(B1~B3) 및 보스 사냥에서 희귀 획득하며, 해금 시 영구 귀속 등록됩니다.
            </div>
            <button
              type="button"
              class="btn-classic gold sb-tome-learn-btn"
              id="btnCompanionUnlock"
              ${canUnlock ? '' : 'disabled'}
            >
              ${
                busy
                  ? '서버 권위 계약 체결 중...'
                  : selected.contractCount >= 1
                    ? `✦ [${escapeHtml(contractName)}] 1개 소모하여 영구 계약 해금`
                    : `가방에 [${escapeHtml(contractName)}] 미보유`
              }
            </button>
          </div>
        `;
      } else {
        const canSummonNow = compSt.soulBondStoneCount >= 1 && !busy;
        const summonBtnLabel = busy
          ? '처리 중...'
          : selected.isActive
            ? compSt.isSummoned
              ? `🐾 영혼 결속 시간 갱신 (${stoneDurationSec}초 · 결속석 1개)`
              : `🐾 [${escapeHtml(selected.shortName || selected.name)}] 수동 소환 (${stoneDurationSec}초 · 결속석 1개)`
            : `🐾 대표 동행 장착 후 즉시 소환 (${stoneDurationSec}초 · 결속석 1개)`;

        actionSectionHtml = `
          <div class="comp-action-grid">
            <button
              type="button"
              class="btn-classic ${selected.isActive ? 'danger' : ''}"
              id="btnCompanionToggleEquip"
              ${busy ? 'disabled' : ''}
            >
              ${selected.isActive ? '대표 동행 장착 해제' : '대표 동행으로 장착'}
            </button>
            <button
              type="button"
              class="btn-classic gold"
              id="btnCompanionSummonNow"
              ${canSummonNow ? '' : 'disabled'}
            >
              ${
                compSt.soulBondStoneCount >= 1
                  ? summonBtnLabel
                  : '영혼 결속석 부족 (도라 상점 구매 또는 사냥터 획득)'
              }
            </button>
          </div>
        `;
      }

      rightPane.innerHTML = `
        <div class="comp-detail-panel">
          <div class="sb-detail-head">
            <canvas class="comp-detail-canvas tf-hd-portrait" id="compSelectedPortraitCanvas" width="68" height="68"></canvas>
            <div class="sb-detail-title-wrap">
              <div class="sb-detail-title-row">
                <strong>${escapeHtml(selected.name)}</strong>
                <span class="sb-kind-pill">${escapeHtml(archKor)} · ${escapeHtml(elemKor)}</span>
              </div>
              <div class="sb-detail-desc">${escapeHtml(selected.desc || '')}</div>
            </div>
          </div>

          <div class="comp-aura-box">
            <div class="sb-section-label">✦ 소환 활성 오라 & 주기적 본체 합산 타격 (미소환/만료 시 비활성)</div>
            <div class="comp-stat-chips">
              ${buildCompanionAuraChipsHtml(selected)}
            </div>
          </div>

          <div class="sb-control-section comp-fuel-box">
            <div class="comp-fuel-row">
              <div class="comp-fuel-meta">
                <canvas class="comp-mini-icon" id="compFuelIconCanvas" width="24" height="24"></canvas>
                <div>
                  <strong>영혼 결속석 ${compSt.soulBondStoneCount.toLocaleString()}개 보유</strong>
                  <div class="sb-toggle-sub">
                    ${
                      compSt.isSummoned
                        ? `현재 [${escapeHtml(compSt.activeCompanion?.name || '')}] 소환 활성 · 잔여 ${formatCompanionDurationMmSs(remSec)} (${Math.ceil(remSec)}초)`
                        : `1개 소모 시 ${stoneDurationSec}초 소환 유지 · 속삭임 섬 잡화 상인 도라 상점 판매`
                    }
                  </div>
                </div>
              </div>
            </div>

            <div class="sb-toggle-row">
              <div>
                <strong>사냥터 자동 재소환</strong>
                <div class="sb-toggle-sub">
                  비안전지대에서 소환 만료 시 자동 소모 · ${onSafeZone ? '현재 속삭임 섬 안전지대(자동 소모 0건)' : '현재 사냥터 활성 가능'}
                </div>
              </div>
              <button
                type="button"
                class="btn-classic sb-toggle-btn ${autoOn ? 'is-on' : 'is-off'}"
                id="btnCompanionAutoToggle"
                aria-pressed="${autoOn ? 'true' : 'false'}"
              >
                ${autoOn ? 'AUTO ON' : 'AUTO OFF'}
              </button>
            </div>
          </div>

          ${feedbackHtml}
          ${actionSectionHtml}
        </div>
      `;
    }

    // 트랙 B 고디테일 외부 아틀라스 동행 초상화 우선 -> 미로드 시 32색 절차적 동행 초상화 폴백
    const repaintCompanionPortraits = () => {
      hostEl.querySelectorAll('[data-companion-canvas]').forEach((cvs) => {
        const cid = cvs.getAttribute('data-companion-canvas');
        if (cid) {
          drawCompanionPortraitSmart(cvs, cid, { atlasLoader: AtlasLoader, worldTime });
        }
      });
      const detailPortrait = hostEl.querySelector('#compSelectedPortraitCanvas');
      if (detailPortrait && selected) {
        drawCompanionPortraitSmart(detailPortrait, selected.id, {
          atlasLoader: AtlasLoader,
          worldTime
        });
      }
    };
    repaintCompanionPortraits();

    const hasUnloadedComp = COMPANION_ATLAS_KEYS.some(
      (k) => AtlasLoader.getSheetStatus?.(k)?.state === 'UNLOADED'
    );
    if (hasUnloadedComp && typeof AtlasLoader.preloadSheets === 'function') {
      AtlasLoader.preloadSheets(COMPANION_ATLAS_KEYS).then((res) => {
        if (res?.readyCount > 0 && hostEl.isConnected !== false) {
          repaintCompanionPortraits();
        }
      });
    }
    const fuelIconCvs = hostEl.querySelector('#compFuelIconCanvas');
    if (fuelIconCvs && typeof drawIconToCanvas === 'function') {
      drawIconToCanvas(fuelIconCvs, stoneTpl?.sprite || SOUL_BOND_STONE_ID);
    }
    const contractIconCvs = hostEl.querySelector('#compContractIconCanvas');
    if (contractIconCvs && selected && typeof drawIconToCanvas === 'function') {
      const cTpl = GameData.ITEMS?.[selected.contractItemId];
      drawIconToCanvas(contractIconCvs, cTpl?.sprite || selected.contractItemId);
    }

    // 이벤트 바인딩
    hostEl.querySelectorAll('[data-companion-select]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (busy) return;
        const cid = btn.getAttribute('data-companion-select');
        if (cid && cid !== selectedCompanionId) {
          selectedCompanionId = cid;
          clearFeedback();
          render(hostEl);
        }
      });
    });

    const autoBtn = hostEl.querySelector('#btnCompanionAutoToggle');
    if (autoBtn) {
      autoBtn.addEventListener('click', () => {
        const nextVal = !Boolean(compSt.autoSummonCompanion);
        onChangeAutoSummon?.(nextVal);
        setFeedback(
          'info',
          nextVal
            ? '사냥터 동행 자동 재소환이 켜졌습니다. (속삭임 섬 안전지대에서는 결속석을 소모하지 않습니다.)'
            : '사냥터 동행 자동 재소환이 꺼졌습니다.'
        );
        onAfterMutate?.();
        render(hostEl);
      });
    }

    const unlockBtn = hostEl.querySelector('#btnCompanionUnlock');
    if (unlockBtn && selected) {
      unlockBtn.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        clearFeedback();
        render(hostEl);
        try {
          const res = await unlockCompanionContract?.(selected.contractItemId);
          if (res?.ok) {
            setFeedback(
              'ok',
              `✦ [${res.companionName || selected.name}] 동행 계약이 영구 해금되었습니다! [영혼 결속석]으로 즉시 소환할 수 있습니다.`
            );
          } else {
            setFeedback('err', res?.error || '동행 계약 해금에 실패했습니다.');
          }
        } finally {
          busy = false;
          onAfterMutate?.();
          render(hostEl);
        }
      });
    }

    const equipBtn = hostEl.querySelector('#btnCompanionToggleEquip');
    if (equipBtn && selected) {
      equipBtn.addEventListener('click', () => {
        if (busy) return;
        const nextId = selected.isActive ? null : selected.id;
        const res = setActiveCompanion?.(nextId);
        if (res?.ok) {
          setFeedback(
            'ok',
            nextId
              ? `[${selected.name}]을(를) 대표 동행으로 장착했습니다.`
              : '대표 동행 장착을 해제했습니다.'
          );
        } else {
          setFeedback('err', res?.error || '대표 동행 변경에 실패했습니다.');
        }
        onAfterMutate?.();
        render(hostEl);
      });
    }

    const summonBtn = hostEl.querySelector('#btnCompanionSummonNow');
    if (summonBtn && selected) {
      summonBtn.addEventListener('click', () => {
        if (busy) return;
        if (!selected.isActive) {
          const eqRes = setActiveCompanion?.(selected.id);
          if (!eqRes?.ok) {
            setFeedback('err', eqRes?.error || '대표 동행 장착에 실패했습니다.');
            render(hostEl);
            return;
          }
        }
        const sumRes = summonActiveCompanion?.({ isAuto: false });
        if (sumRes?.ok) {
          setFeedback(
            'ok',
            `🐾 [영혼 결속석] 1개를 사용하여 [${sumRes.companionName || selected.name}]을(를) ${sumRes.durationSec}초 동안 소환했습니다!`
          );
        } else {
          setFeedback('err', sumRes?.error || '동행체를 소환할 수 없습니다.');
        }
        onAfterMutate?.();
        render(hostEl);
      });
    }
  }

  function close() {
    clearFeedback();
  }

  return {
    render,
    close,
    isBusy: () => busy,
    getLiveSignature,
    setSelectedCompanionId(id) {
      selectedCompanionId = id || null;
      clearFeedback();
    }
  };
}
