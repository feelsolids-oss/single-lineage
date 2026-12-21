/* ==========================================================================
   autoPolicyPanel.js - Stage 12 (P12-2) 오토 마나·스킬 정책 패널 (레이아웃 분리 모듈)
   - 상태는 autoSettingsStore 가 소유, 이 모듈은 마크업/이벤트 바인딩만 담당
   - 고정 픽셀 대신 .auto-policy-panel 컨테이너(flex/grid, rem·% 단위)로 배치
   ========================================================================== */

import { AUTO_SETTING_RANGES, sanitizeAutoSettings } from '../core/autoSettingsStore.js';

function checkRow(id, label, checked) {
  return `
    <label class="ap-row ap-check" for="${id}">
      <span class="ap-label">${label}</span>
      <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} />
    </label>`;
}

export function buildAutoPolicyPanelHtml(cfg = {}) {
  const s = sanitizeAutoSettings(cfg);
  const r = AUTO_SETTING_RANGES.mpReservePct;
  return `
    <div class="auto-policy-panel" data-panel="auto-policy">
      <div class="ap-title">🔮 마나·스킬 자동 정책</div>
      <div class="ap-row ap-slider">
        <span class="ap-label">최소 보존 MP <strong id="lblAutoMpReserve">${s.mpReservePct}%</strong> (이하이면 공격 스킬 대신 평타)</span>
        <input type="range" id="rngAutoMpReserve" min="${r.min}" max="${r.max}" step="${r.step}" value="${s.mpReservePct}" />
      </div>
      ${checkRow('chkAutoAttackSkill', '공격 스킬 자동 사용', s.autoAttackSkill)}
      ${checkRow('chkAutoSurvivalSkill', '생존·회복 스킬 자동 사용', s.autoSurvivalSkill)}
    </div>`;
}

/** onChange(partialSettings) 로 변경분만 전달 — 저장·적용은 호출측 책임. */
export function bindAutoPolicyPanel(root, onChange) {
  const rng = root?.querySelector('#rngAutoMpReserve');
  const lbl = root?.querySelector('#lblAutoMpReserve');
  if (rng) {
    rng.oninput = () => {
      const v = sanitizeAutoSettings({ mpReservePct: Number(rng.value) }).mpReservePct;
      if (lbl) lbl.textContent = `${v}%`;
      onChange({ mpReservePct: v });
    };
  }
  const atk = root?.querySelector('#chkAutoAttackSkill');
  if (atk) atk.onchange = (e) => onChange({ autoAttackSkill: Boolean(e.target.checked) });
  const sur = root?.querySelector('#chkAutoSurvivalSkill');
  if (sur) sur.onchange = (e) => onChange({ autoSurvivalSkill: Boolean(e.target.checked) });
}
