/* ==========================================================================
   ancientRelicPanel.js - [Phase C34] 고대 유물 각인 & 10-슬롯 장비 각성 UI 컨트롤러
   - 탭 1 (🏺 고대 유물 각인): Lv.60 만렙 초과 경험치 + 잉여 보스 재료 + 뎅 소각으로
     4대 성물(각 1~10단계, 총 40단계) 및 공명 마일스톤(10/20/30/40단계) 영구 성장
   - 탭 2 (⚡ 10-슬롯 장비 각성): 착용 영웅·전설 고강화 장비 공명 기반 부위별 ★1~★5 영구 각성
   - 전투 중 초과 경험치 적립 시 innerHTML 재구축 없이 숫자·게이지만 patchLiveValues로 무깜빡임 갱신
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { mountPixelIconInElement } from '../gfx/uiAtlas.js';
import { EQUIPMENT_SLOT_ORDER, EQUIPMENT_SLOT_META, getEquipmentSlotLabel } from '../core/equipmentSlots.js';
import { formatAffixedEquipName } from '../core/equipAffixes.js';
import {
  ANCIENT_RELIC_UNLOCK_LEVEL,
  MAX_RELIC_RANK,
  MAX_SLOT_AWAKEN_STAR,
  ANCIENT_RELIC_IDS,
  ANCIENT_RELIC_CATALOG,
  ANCIENT_RELIC_MILESTONES,
  sanitizeAncientRelicState,
  resolveSlotAwakeningBonus,
  formatRelicBonusSummary,
  formatAwakeningBonusSummary
} from '../core/ancientRelicAwakening.js';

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
  return tpl?.iconType || tpl?.sprite || 'star_iron';
}

export function createAncientRelicPanelController({
  getState,
  getLayoutState,
  getAncientRelicState,
  imprintRelic,
  awakenSlot,
  onOpenDropCodex,
  onProgressionResult,
  onSignatureChange,
  onSelectSlot
} = {}) {
  let activeTab = 'relic'; // 'relic' | 'awakening'
  let selectedRelicId = ANCIENT_RELIC_IDS[0];
  let selectedSlot = 'weapon';
  let busy = false;
  let feedback = null; // { tone: 'ok' | 'warn' | 'err', text: string }
  let activeContainer = null;

  function openWithContext(ctxParam = null) {
    feedback = null;
    if (ctxParam === 'relic' || ctxParam === 'awakening') {
      activeTab = ctxParam;
      return;
    }
    if (ctxParam && typeof ctxParam === 'object') {
      if (ctxParam.tab === 'relic' || ctxParam.tab === 'awakening') {
        activeTab = ctxParam.tab;
      }
      if (typeof ctxParam.relicId === 'string' && ANCIENT_RELIC_IDS.includes(ctxParam.relicId)) {
        selectedRelicId = ctxParam.relicId;
      }
      if (typeof ctxParam.slot === 'string' && EQUIPMENT_SLOT_ORDER.includes(ctxParam.slot)) {
        selectedSlot = ctxParam.slot;
        if (!ctxParam.tab) activeTab = 'awakening';
      }
    }
  }

  function close() {
    activeContainer = null;
    busy = false;
  }

  function isBusy() {
    return busy;
  }

  function isSplitActive() {
    const layout = getLayoutState?.();
    if (!layout) return true;
    return layout.mode !== 'portrait';
  }

  /**
   * 구조적 변경(유물 단계, 슬롯 각성 성급, 보유 재료, 착용 장비, 레벨) 시그니처.
   * 단순 사냥 초과 경험치/뎅 증가는 patchLiveValues로 인플레이스 패치하여 깜빡임을 차단한다.
   */
  function getLiveSignature() {
    const st = getState?.();
    const p = st?.player;
    if (!p) return '';
    const ar = sanitizeAncientRelicState(p.ancientRelic ?? p.ancient_relic);
    const relicRanks = ANCIENT_RELIC_IDS.map((id) => ar.relics[id] || 0).join('.');
    const slotStars = EQUIPMENT_SLOT_ORDER.map((sl) => ar.slotAwakenings[sl] || 0).join('.');
    const eqSig = EQUIPMENT_SLOT_ORDER.map((sl) => {
      const eq = p.equipment?.[sl];
      if (!eq) return '-';
      return `${eq.templateId || eq.itemId}:${eq.enchant ?? eq.enhance ?? 0}:${eq.identified === false ? 0 : 1}`;
    }).join(',');
    const arSt = getAncientRelicState?.();
    const relicReadySig = Array.isArray(arSt?.relicEvaluations)
      ? arSt.relicEvaluations
          .map(
            (ev) =>
              `${ev.canImprint ? 1 : 0}:${ev.shortOfCronia ? 1 : 0}:${(ev.materialChecks || [])
                .map((m) => (m.sufficient ? 1 : 0))
                .join('')}`
          )
          .join(',')
      : '';
    const slotReadySig = Array.isArray(arSt?.slotEvaluations)
      ? arSt.slotEvaluations
          .map(
            (ev) =>
              `${ev.canAwaken ? 1 : 0}:${ev.shortOfCronia ? 1 : 0}:${(ev.materialChecks || [])
                .map((m) => (m.sufficient ? 1 : 0))
                .join('')}`
          )
          .join(',')
      : '';
    return `${activeTab}|${selectedRelicId}|${selectedSlot}|${p.level}|${relicRanks}|${slotStars}|${eqSig}|${relicReadySig}|${slotReadySig}|${isSplitActive() ? 1 : 0}`;
  }

  function patchLiveValues(root = activeContainer) {
    if (!root || busy) return;
    const arSt = getAncientRelicState?.();
    const st = getState?.();
    const p = st?.player;
    if (!arSt || !p) return;

    const availEl = root.querySelector('[data-ar-avail-exp]');
    if (availEl) {
      availEl.textContent = `${arSt.relicState.availableExp.toLocaleString()} EXP`;
    }
    const earnedEl = root.querySelector('[data-ar-earned-exp]');
    if (earnedEl) {
      earnedEl.textContent = `누적 획득 ${arSt.relicState.earnedExp.toLocaleString()} · 소각 ${arSt.relicState.spentExp.toLocaleString()}`;
    }
    const curEl = root.querySelector('[data-ar-cur-gold]');
    if (curEl) {
      curEl.textContent = `${Math.floor(Number(p.cur ?? p.gold ?? 0)).toLocaleString()} 뎅`;
    }
    root.querySelectorAll('[data-ar-mat-qty]').forEach((qtyEl) => {
      const itemId = qtyEl.getAttribute('data-ar-mat-qty');
      const reqQty = Math.max(0, Math.floor(Number(qtyEl.getAttribute('data-ar-mat-req') || 0)));
      if (!itemId) return;
      const ownedQty = Math.max(0, Math.floor(Number(p.consumables?.[itemId] || 0)));
      qtyEl.textContent = `${ownedQty.toLocaleString()} / ${reqQty.toLocaleString()}`;
    });

    if (activeTab === 'relic') {
      const selEval =
        arSt.relicEvaluations.find((e) => e.relicId === selectedRelicId) ||
        arSt.relicEvaluations[0];
      if (selEval && selEval.expCost > 0) {
        const expFill = root.querySelector('[data-ar-exp-fill]');
        const expTxt = root.querySelector('[data-ar-exp-text]');
        const pct = Math.max(0, Math.min(100, (selEval.availableExp / selEval.expCost) * 100));
        if (expFill) expFill.style.width = `${pct.toFixed(1)}%`;
        if (expTxt) {
          expTxt.textContent = `${selEval.availableExp.toLocaleString()} / ${selEval.expCost.toLocaleString()} EXP (${pct.toFixed(1)}%)`;
        }
        const btn = root.querySelector('#btnExecuteRelicImprint');
        if (btn) {
          btn.disabled = !selEval.canImprint;
        }
        const reasonEl = root.querySelector('[data-ar-eval-reason]');
        if (reasonEl) {
          reasonEl.textContent = selEval.canImprint ? '' : selEval.reason;
          reasonEl.classList.toggle('hidden', selEval.canImprint);
        }
      }
    }
  }

  function mountAllIcons(root) {
    if (!root) return;
    root.querySelectorAll('[data-ar-icon]').forEach((el) => {
      const key = el.getAttribute('data-ar-icon');
      const sz = Number(el.getAttribute('data-ar-icon-size')) || 22;
      if (key) mountPixelIconInElement(el, key, sz);
    });
    root.querySelectorAll('[data-ar-item-icon]').forEach((el) => {
      const itemId = el.getAttribute('data-ar-item-icon');
      if (itemId) mountPixelIconInElement(el, resolveItemIconKey(itemId), 18);
    });
  }

  function buildModifierSummaryChips(mod) {
    const chips = [];
    if (mod.atk > 0) chips.push(`공격 +${mod.atk}`);
    if (mod.def > 0) chips.push(`방어 +${mod.def}`);
    if (mod.bonusHp > 0) chips.push(`최대 HP +${mod.bonusHp}`);
    if (mod.bonusMp > 0) chips.push(`최대 MP +${mod.bonusMp}`);
    if (mod.critBonus > 0) chips.push(`치명 +${Number((mod.critBonus * 100).toFixed(1))}%p`);
    if (mod.hitBonus > 0) chips.push(`명중 +${Number((mod.hitBonus * 100).toFixed(1))}%p`);
    if (mod.undeadBonus > 0) chips.push(`언데드 +${Number((mod.undeadBonus * 100).toFixed(1))}%`);
    if (mod.mpRegenBonus > 0) chips.push(`초당 MP +${mod.mpRegenBonus}`);
    if (mod.bossTelegraphReduction > 0) {
      chips.push(`보스장판 -${Number((mod.bossTelegraphReduction * 100).toFixed(1))}%`);
    }
    if (mod.croniaGainBonus > 0) {
      chips.push(`처치 뎅 +${Number((mod.croniaGainBonus * 100).toFixed(1))}%`);
    }
    if (mod.powerScoreBonus > 0) {
      chips.push(`전투력 +${mod.powerScoreBonus.toLocaleString()}`);
    }
    return chips.length > 0
      ? chips.map((c) => `<span class="ar-stat-pill">${escapeHtml(c)}</span>`).join('')
      : '<span class="ar-stat-pill is-muted">아직 활성화된 고대 유물 각인·장비 각성 보너스가 없습니다.</span>';
  }

  function renderMaterialChipsHtml(materialChecks, croniaCost, shortOfCronia) {
    const curChip = `
      <span class="ar-mat-chip ${shortOfCronia ? 'is-short' : 'is-ok'}">
        <span>💰 뎅</span>
        <strong>${Number(croniaCost || 0).toLocaleString()}</strong>
      </span>
    `;
    const matChips = (materialChecks || [])
      .map(
        (m) => `
        <button
          type="button"
          class="ar-mat-chip is-clickable ${m.sufficient ? 'is-ok' : 'is-short'}"
          data-ar-find-item="${escapeHtml(m.itemId)}"
          title="[${escapeHtml(m.name)}] 드랍 사냥터 도감 열기"
        >
          <span class="ar-mat-ico" data-ar-item-icon="${escapeHtml(m.itemId)}"></span>
          <span>${escapeHtml(m.name)}</span>
          <strong data-ar-mat-qty="${escapeHtml(m.itemId)}" data-ar-mat-req="${m.requiredQty}">${m.ownedQty.toLocaleString()} / ${m.requiredQty.toLocaleString()}</strong>
        </button>
      `
      )
      .join('');
    return curChip + matChips;
  }

  function renderRelicTabHtml(arSt) {
    const evalsById = Object.fromEntries(arSt.relicEvaluations.map((e) => [e.relicId, e]));
    const selSpec =
      ANCIENT_RELIC_CATALOG.find((r) => r.id === selectedRelicId) || ANCIENT_RELIC_CATALOG[0];
    const selEval = evalsById[selSpec.id];
    const isMax = selEval.currentRank >= MAX_RELIC_RANK;
    const expPct =
      !isMax && selEval.expCost > 0
        ? Math.max(0, Math.min(100, (selEval.availableExp / selEval.expCost) * 100))
        : 100;

    const cardsHtml = ANCIENT_RELIC_CATALOG.map((spec) => {
      const ev = evalsById[spec.id];
      const rank = ev?.currentRank || 0;
      const isSel = spec.id === selSpec.id;
      const ready = Boolean(ev?.canImprint);
      return `
        <button
          type="button"
          class="ar-list-card ${isSel ? 'is-selected' : ''} ${rank >= MAX_RELIC_RANK ? 'is-mastered' : ''}"
          data-ar-select-relic="${escapeHtml(spec.id)}"
        >
          <span class="ar-card-ico" data-ar-icon="${escapeHtml(spec.iconKey)}" data-ar-icon-size="26"></span>
          <div class="ar-card-body">
            <div class="ar-card-title-row">
              <strong style="color:${escapeHtml(spec.accentColor)};">${escapeHtml(spec.name)}</strong>
              <span class="ar-rank-badge ${rank >= MAX_RELIC_RANK ? 'max' : ''}">${rank} / ${MAX_RELIC_RANK}단계</span>
            </div>
            <div class="ar-card-sub">${escapeHtml(spec.subtitle)} · ${escapeHtml(formatRelicBonusSummary(ev?.currentBonus))}</div>
          </div>
          ${ready ? '<span class="ar-ready-dot" title="즉시 각인 가능">각인가능</span>' : ''}
        </button>
      `;
    }).join('');

    const milestonesHtml = ANCIENT_RELIC_MILESTONES.map((ms) => {
      const unlocked = arSt.modifiers.totalRelicRank >= ms.requiredTotalRank;
      return `
        <div class="ar-milestone-chip ${unlocked ? 'is-unlocked' : ''}">
          <div class="ar-ms-head">
            <span>${unlocked ? '✦' : '◇'} ${escapeHtml(ms.title)}</span>
            <strong>${ms.requiredTotalRank}단계</strong>
          </div>
          <div class="ar-ms-desc">${escapeHtml(ms.summary)}</div>
        </div>
      `;
    }).join('');

    const detailHtml = isMax
      ? `
        <div class="ar-detail-max-box">
          <div class="ar-max-crown">👑 최고 단계(10단계) 각인 완성</div>
          <p>${escapeHtml(selSpec.maxRankSummary)}</p>
        </div>
      `
      : `
        <div class="ar-step-compare">
          <div class="ar-step-col">
            <span class="ar-step-lbl">현재 (${selEval.currentRank}단계)</span>
            <strong>${escapeHtml(formatRelicBonusSummary(selEval.currentBonus))}</strong>
          </div>
          <span class="ar-step-arrow">➔</span>
          <div class="ar-step-col is-next">
            <span class="ar-step-lbl">다음 (${selEval.targetRank}단계 확정)</span>
            <strong>${escapeHtml(formatRelicBonusSummary(selEval.nextBonus))}</strong>
          </div>
        </div>

        <div class="ar-exp-gauge-card">
          <div class="ar-exp-gauge-head">
            <span>🔥 필요 만렙 초과 경험치</span>
            <strong data-ar-exp-text>${selEval.availableExp.toLocaleString()} / ${selEval.expCost.toLocaleString()} EXP (${expPct.toFixed(1)}%)</strong>
          </div>
          <div class="ar-exp-track">
            <div class="ar-exp-fill ${selEval.shortOfExp ? 'is-short' : ''}" data-ar-exp-fill style="width:${expPct.toFixed(1)}%;"></div>
          </div>
        </div>

        <div class="ar-cost-section">
          <div class="ar-cost-title">소각 비용 & 보스 전리품 (아이콘 클릭 시 사냥터 도감 이동)</div>
          <div class="ar-mat-list">
            ${renderMaterialChipsHtml(selEval.materialChecks, selEval.croniaCost, selEval.shortOfCronia)}
          </div>
        </div>

        <div class="ar-eval-reason ${selEval.canImprint ? 'hidden' : ''}" data-ar-eval-reason>
          ${escapeHtml(selEval.reason || '')}
        </div>

        <button
          type="button"
          id="btnExecuteRelicImprint"
          class="btn-classic gold ar-action-btn"
          ${selEval.canImprint && !busy ? '' : 'disabled'}
        >
          ${busy ? '🏺 고대 유물 각인 중...' : `🏺 [${escapeHtml(selSpec.shortName)}] ${selEval.targetRank}단계 확정 각인`}
        </button>
      `;

    return `
      <div class="ar-split-grid ${isSplitActive() ? 'is-split' : 'is-stacked'}">
        <div class="ar-left-pane">
          <div class="ar-section-label">4대 고대 성물 목록 (총 ${arSt.modifiers.totalRelicRank} / ${arSt.modifiers.maxTotalRelicRank}단계)</div>
          <div class="ar-card-stack">${cardsHtml}</div>
          <div class="ar-section-label" style="margin-top:10px;">성물 공명 마일스톤 (합산 단계 달성 보너스)</div>
          <div class="ar-milestone-grid">${milestonesHtml}</div>
        </div>

        <div class="ar-right-pane">
          <div class="ar-inspector-head">
            <span class="ar-insp-ico" data-ar-icon="${escapeHtml(selSpec.iconKey)}" data-ar-icon-size="32"></span>
            <div>
              <h3 style="color:${escapeHtml(selSpec.accentColor)}; margin:0; font-size:15px;">${escapeHtml(selSpec.name)}</h3>
              <div class="ar-insp-sub">${escapeHtml(selSpec.perRankSummary)}</div>
            </div>
          </div>
          <p class="ar-insp-desc">${escapeHtml(selSpec.desc)}</p>
          ${detailHtml}
        </div>
      </div>
    `;
  }

  function renderAwakeningTabHtml(arSt) {
    const evalsBySlot = Object.fromEntries(arSt.slotEvaluations.map((e) => [e.slot, e]));
    const selSlot = EQUIPMENT_SLOT_ORDER.includes(selectedSlot) ? selectedSlot : 'weapon';
    const selEval = evalsBySlot[selSlot];
    const selMeta = EQUIPMENT_SLOT_META[selSlot] || { label: getEquipmentSlotLabel(selSlot) };
    const isMax = selEval.currentStar >= MAX_SLOT_AWAKEN_STAR;

    const slotsHtml = EQUIPMENT_SLOT_ORDER.map((slot) => {
      const ev = evalsBySlot[slot];
      const meta = EQUIPMENT_SLOT_META[slot] || {
        label: getEquipmentSlotLabel(slot),
        shortLabel: getEquipmentSlotLabel(slot),
        defaultIcon: 'ui_equipment'
      };
      const eq = ev?.equippedItem || null;
      const tpl = eq ? GameData.EQUIP_TEMPLATES?.[eq.templateId || eq.itemId] : null;
      const iconKey = eq ? eq.iconType || tpl?.iconType || tpl?.sprite || meta.defaultIcon : meta.defaultIcon;
      const star = ev?.currentStar || 0;
      const isSel = slot === selSlot;
      const eqName = eq
        ? formatAffixedEquipName(eq.name || tpl?.name || slot, eq.affixId, eq.enchant ?? eq.enhance ?? 0, {
            identified: eq.identified !== false
          })
        : '미장착';
      const stateBadge =
        star > 0
          ? ev.isResonant
            ? `<span class="ar-res-pill on">⚡ ★${star} 공명</span>`
            : `<span class="ar-res-pill off">⏸ ★${star} 대기</span>`
          : `<span class="ar-res-pill none">미각성</span>`;

      return `
        <button
          type="button"
          class="ar-slot-card ${isSel ? 'is-selected' : ''} ${ev?.isResonant && star > 0 ? 'is-resonant' : ''}"
          data-ar-select-slot="${escapeHtml(slot)}"
        >
          <span class="ar-card-ico" data-ar-icon="${escapeHtml(iconKey)}" data-ar-icon-size="24"></span>
          <div class="ar-card-body">
            <div class="ar-card-title-row">
              <strong>${escapeHtml(meta.label)}</strong>
              ${stateBadge}
            </div>
            <div class="ar-card-sub">${escapeHtml(eqName)}</div>
          </div>
          ${ev?.canAwaken ? '<span class="ar-ready-dot">각성가능</span>' : ''}
        </button>
      `;
    }).join('');

    const eq = selEval.equippedItem;
    const eqTpl = eq ? GameData.EQUIP_TEMPLATES?.[eq.templateId || eq.itemId] : null;
    const eqDisplay = eq
      ? formatAffixedEquipName(eq.name || eqTpl?.name || selSlot, eq.affixId, selEval.equippedEnhance, {
          identified: eq.identified !== false
        })
      : '착용 중인 장비 없음';
    const starBar = Array.from({ length: MAX_SLOT_AWAKEN_STAR }, (_, idx) =>
      idx < selEval.currentStar ? '★' : '☆'
    ).join(' ');

    const allStarTableRows = [1, 2, 3, 4, 5]
      .map((s) => {
        const b = resolveSlotAwakeningBonus(selSlot, s);
        const curMark = s === selEval.currentStar ? ' (현재)' : s === selEval.targetStar && !isMax ? ' (목표)' : '';
        return `
          <div class="ar-star-table-row ${s === selEval.currentStar ? 'is-cur' : ''}">
            <span>★${s}성${curMark}</span>
            <strong>${escapeHtml(formatAwakeningBonusSummary(b))}</strong>
          </div>
        `;
      })
      .join('');

    const detailHtml = isMax
      ? `
        <div class="ar-detail-max-box">
          <div class="ar-max-crown">⚡ ★5성 초월 슬롯 각성 완성</div>
          <p>${escapeHtml(formatAwakeningBonusSummary(selEval.currentBonus))}</p>
        </div>
      `
      : `
        <div class="ar-step-compare">
          <div class="ar-step-col">
            <span class="ar-step-lbl">현재 (★${selEval.currentStar}성)</span>
            <strong>${escapeHtml(formatAwakeningBonusSummary(selEval.currentBonus))}</strong>
          </div>
          <span class="ar-step-arrow">➔</span>
          <div class="ar-step-col is-next">
            <span class="ar-step-lbl">다음 (★${selEval.targetStar}성 확정)</span>
            <strong>${escapeHtml(formatAwakeningBonusSummary(selEval.nextBonus))}</strong>
          </div>
        </div>

        <div class="ar-req-equip-box ${selEval.isResonant && selEval.equippedEnhance >= selEval.requiredEnhance ? 'is-ok' : 'is-short'}">
          <span>착용 장비 조건: <strong>감정된 영웅·전설 +${selEval.requiredEnhance} 이상</strong></span>
          <span>현재: <strong>${escapeHtml(eqDisplay)}</strong></span>
        </div>

        <div class="ar-cost-section">
          <div class="ar-cost-title">각성 소각 비용 & 잉여 보스 재료 (슬롯 영구 보존 · 장비 교체 시에도 유지)</div>
          <div class="ar-mat-list">
            ${renderMaterialChipsHtml(selEval.materialChecks, selEval.croniaCost, selEval.shortOfCronia)}
          </div>
        </div>

        <div class="ar-eval-reason ${selEval.canAwaken ? 'hidden' : ''}">
          ${escapeHtml(selEval.reason || '')}
        </div>

        <button
          type="button"
          id="btnExecuteSlotAwaken"
          class="btn-classic gold ar-action-btn"
          ${selEval.canAwaken && !busy ? '' : 'disabled'}
        >
          ${busy ? '⚡ 장비 슬롯 각성 중...' : `⚡ [${escapeHtml(selMeta.label)}] ★${selEval.targetStar}성 확정 각성`}
        </button>
      `;

    return `
      <div class="ar-split-grid ${isSplitActive() ? 'is-split' : 'is-stacked'}">
        <div class="ar-left-pane">
          <div class="ar-section-label">10-슬롯 장비 각성 현황 (활성 공명 ★${arSt.modifiers.activeAwakenedStars} / 보유 ★${arSt.modifiers.totalAwakenedStars} / 최대 ★${arSt.modifiers.maxAwakenedStars})</div>
          <div class="ar-awaken-guide-note">
            💡 <strong>만렙 초과 경험치(가용 포인트)</strong>는 <button type="button" class="ar-inline-tab-link" data-ar-tab="relic">[🏺 고대 유물 각인]</button> 탭에서 사용하며, 이 탭에서는 <strong>착용 영웅·전설 강화 조건 + 보스 재료·뎅</strong>으로 부위별 ★1~★5성을 영구 각성합니다.
          </div>
          <div class="ar-slot-grid">${slotsHtml}</div>
        </div>

        <div class="ar-right-pane">
          <div class="ar-inspector-head">
            <div>
              <h3 style="color:#fbbf24; margin:0; font-size:15px;">[${escapeHtml(selMeta.label)}] 슬롯 각성 제단 <span class="ar-star-strip">${starBar}</span></h3>
              <div class="ar-insp-sub">
                ${
                  selEval.currentStar > 0 && !selEval.isResonant
                    ? '⚠ 현재 영웅·전설 장비 미착용으로 각성 공명이 대기 상태입니다. (영웅·전설 착용 즉시 재발동)'
                    : '슬롯 각성은 부위에 영구 귀속되어 추후 상위 전설 장비로 교체해도 증발하지 않습니다.'
                }
              </div>
            </div>
          </div>
          ${detailHtml}
          <div class="ar-star-table">
            <div class="ar-cost-title">[${escapeHtml(selMeta.label)}] ★1 ~ ★5성 누적 공명 능력치</div>
            ${allStarTableRows}
          </div>
        </div>
      </div>
    `;
  }

  function render(container) {
    if (!container) return;
    activeContainer = container;
    const st = getState?.();
    const p = st?.player;
    const arSt = getAncientRelicState?.();
    if (!p || !arSt) {
      container.innerHTML = '<div class="empty-hint">캐릭터 정보를 불러오는 중입니다.</div>';
      return;
    }

    const lvLocked = Number(p.level || 1) < ANCIENT_RELIC_UNLOCK_LEVEL;
    const curGold = Math.floor(Number(p.cur ?? p.gold ?? 0));

    container.innerHTML = `
      <div class="ar-panel-root">
        <div class="ar-top-plaque">
          <div class="ar-plaque-metrics">
            <div class="ar-metric-box">
              <span class="ar-m-lbl">🔥 가용 만렙 초과 경험치</span>
              <strong class="ar-m-val exp" data-ar-avail-exp>${arSt.relicState.availableExp.toLocaleString()} EXP</strong>
              <span class="ar-m-sub" data-ar-earned-exp>누적 획득 ${arSt.relicState.earnedExp.toLocaleString()} · 소각 ${arSt.relicState.spentExp.toLocaleString()}</span>
            </div>
            <div class="ar-metric-box">
              <span class="ar-m-lbl">💰 보유 뎅</span>
              <strong class="ar-m-val gold" data-ar-cur-gold>${curGold.toLocaleString()} 뎅</strong>
              <span class="ar-m-sub">유물 ${arSt.modifiers.totalRelicRank}/40단계 · 각성 ★${arSt.modifiers.activeAwakenedStars}/50</span>
            </div>
          </div>
          ${
            lvLocked
              ? `<div class="ar-lv-lock-banner">🔒 현재 Lv.${p.level} — <strong>Lv.${ANCIENT_RELIC_UNLOCK_LEVEL} 만렙</strong> 달성 시부터 사냥 초과 경험치가 자동 적립되며 고대 유물 각인 & 장비 각성이 해금됩니다.</div>`
              : ''
          }
          <div class="ar-total-bonus-strip">
            ${buildModifierSummaryChips(arSt.modifiers)}
          </div>
        </div>

        <div class="ar-mode-tabs" role="tablist">
          <button
            type="button"
            class="ar-mode-tab ${activeTab === 'relic' ? 'active' : ''}"
            data-ar-tab="relic"
            role="tab"
            aria-selected="${activeTab === 'relic' ? 'true' : 'false'}"
          >
            🏺 고대 유물 각인 (${arSt.modifiers.totalRelicRank}/40)
          </button>
          <button
            type="button"
            class="ar-mode-tab ${activeTab === 'awakening' ? 'active' : ''}"
            data-ar-tab="awakening"
            role="tab"
            aria-selected="${activeTab === 'awakening' ? 'true' : 'false'}"
          >
            ⚡ 10-슬롯 장비 각성 (★${arSt.modifiers.activeAwakenedStars}/50)
          </button>
        </div>

        ${
          feedback
            ? `<div class="ar-feedback-banner tone-${escapeHtml(feedback.tone)}">${escapeHtml(feedback.text)}</div>`
            : ''
        }

        ${activeTab === 'relic' ? renderRelicTabHtml(arSt) : renderAwakeningTabHtml(arSt)}
      </div>
    `;

    mountAllIcons(container);

    container.querySelectorAll('[data-ar-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (busy) return;
        const nextTab = btn.getAttribute('data-ar-tab');
        if (nextTab && nextTab !== activeTab) {
          activeTab = nextTab;
          feedback = null;
          render(container);
        }
      });
    });

    container.querySelectorAll('[data-ar-select-relic]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (busy) return;
        const rid = btn.getAttribute('data-ar-select-relic');
        if (rid && rid !== selectedRelicId) {
          selectedRelicId = rid;
          feedback = null;
          render(container);
        }
      });
    });

    container.querySelectorAll('[data-ar-select-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (busy) return;
        const sl = btn.getAttribute('data-ar-select-slot');
        if (sl && sl !== selectedSlot) {
          selectedSlot = sl;
          feedback = null;
          onSelectSlot?.(sl);
          render(container);
        }
      });
    });

    container.querySelectorAll('[data-ar-find-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const itemId = btn.getAttribute('data-ar-find-item');
        if (itemId && typeof onOpenDropCodex === 'function') {
          onOpenDropCodex({ itemId });
        }
      });
    });

    const btnImprint = container.querySelector('#btnExecuteRelicImprint');
    if (btnImprint) {
      btnImprint.addEventListener('click', async () => {
        if (busy || typeof imprintRelic !== 'function') return;
        busy = true;
        feedback = null;
        render(container);
        try {
          const res = await imprintRelic(selectedRelicId);
          if (res?.ok) {
            feedback = {
              tone: 'ok',
              text: `🏺 각인 성공! ${res.newRank}단계 달성 (${res.bonusSummary})`
            };
          } else {
            feedback = {
              tone: 'err',
              text: res?.error || '고대 유물 각인에 실패했습니다.'
            };
          }
          onProgressionResult?.({ kind: 'relic_imprint', result: res });
        } catch (err) {
          feedback = {
            tone: 'err',
            text: err?.message || '고대 유물 각인 중 오류가 발생했습니다.'
          };
        } finally {
          busy = false;
          if (activeContainer === container) render(container);
        }
      });
    }

    const btnAwaken = container.querySelector('#btnExecuteSlotAwaken');
    if (btnAwaken) {
      btnAwaken.addEventListener('click', async () => {
        if (busy || typeof awakenSlot !== 'function') return;
        busy = true;
        feedback = null;
        render(container);
        try {
          const res = await awakenSlot(selectedSlot);
          if (res?.ok) {
            feedback = {
              tone: 'ok',
              text: `⚡ [${res.slotLabel}] ★${res.newStar}성 슬롯 각성 성공! (${res.bonusSummary})`
            };
          } else {
            feedback = {
              tone: 'err',
              text: res?.error || '장비 슬롯 각성에 실패했습니다.'
            };
          }
          onProgressionResult?.({ kind: 'slot_awaken', result: res });
        } catch (err) {
          feedback = {
            tone: 'err',
            text: err?.message || '장비 슬롯 각성 중 오류가 발생했습니다.'
          };
        } finally {
          busy = false;
          if (activeContainer === container) render(container);
        }
      });
    }
    onSignatureChange?.(getLiveSignature());
  }

  return {
    openWithContext,
    close,
    isBusy,
    getActiveTab: () => activeTab,
    getSelectedSlot: () => selectedSlot,
    getLiveSignature,
    patchLiveValues,
    render
  };
}
