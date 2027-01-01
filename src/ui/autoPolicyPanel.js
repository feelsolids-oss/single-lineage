/* ==========================================================================
   autoPolicyPanel.js - Stage 12 (P12-2) & Phase C2 오토 마나·스킬·위기 탈출 정책 패널
   - 상태는 autoSettingsStore 가 소유, 이 모듈은 마크업/이벤트 바인딩만 담당
   - 고정 픽셀 대신 .auto-policy-panel 컨테이너(flex/grid, rem·% 단위)로 배치
   ========================================================================== */

import { AUTO_SETTING_RANGES, sanitizeAutoSettings } from '../core/autoSettingsStore.js';
import {
  PREFERRED_FORM_AUTO_HIGHEST,
  TACTICAL_FORMS
} from '../core/tacticalForms.js';

function checkRow(id, label, checked) {
  return `
    <label class="ap-row ap-check" for="${id}">
      <span class="ap-label">${label}</span>
      <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} />
    </label>`;
}

export function buildAutoPolicyPanelHtml(cfg = {}) {
  const s = sanitizeAutoSettings(cfg);
  const rMp = AUTO_SETTING_RANGES.mpReservePct;
  const rRet = AUTO_SETTING_RANGES.autoReturnHpPct;
  const formOptionsHtml = [
    `<option value="${PREFERRED_FORM_AUTO_HIGHEST}" ${s.preferredFormId === PREFERRED_FORM_AUTO_HIGHEST ? 'selected' : ''}>최상위 해금 형상 자동 (권장)</option>`,
    ...TACTICAL_FORMS.map(
      (f) =>
        `<option value="${f.id}" ${s.preferredFormId === f.id ? 'selected' : ''}>Lv.${f.unlockLevel} ${f.name} (공속 +${Math.round(f.atkSpeedBonus * 100)}% · 비선공 Lv.${f.nonAggroMaxLevel})</option>`
    )
  ].join('');
  return `
    <div class="auto-policy-panel" data-panel="auto-policy">
      <div class="ap-title">🔮 마나·스킬 자동 정책</div>
      <div class="ap-row ap-slider">
        <span class="ap-label">최소 보존 MP <strong id="lblAutoMpReserve">${s.mpReservePct}%</strong> (이하이면 공격 스킬 대신 평타)</span>
        <input type="range" id="rngAutoMpReserve" min="${rMp.min}" max="${rMp.max}" step="${rMp.step}" value="${s.mpReservePct}" />
      </div>
      ${checkRow('chkAutoAttackSkill', '공격 스킬 자동 사용', s.autoAttackSkill)}
      ${checkRow('chkAutoSurvivalSkill', '생존·회복 스킬 자동 사용', s.autoSurvivalSkill)}
      ${checkRow('chkAutoUseHolyWater', '언데드 교전 시 정화의 성수 자동 사용', s.autoUseHolyWater)}

      <div class="ap-title">⚡ 1·2단 가속 & 전술 형상 자동 도핑 정책</div>
      ${checkRow('chkAutoHasteStage1', '1단 가속 [신속의 비약] 만료 시 자동 사용 (공용 300초)', s.autoHasteStage1)}
      ${checkRow('chkAutoHasteStage2', '직업 전용 2단 가속 영약 만료 시 자동 사용 (300초)', s.autoHasteStage2)}
      ${checkRow('chkAutoTacticalForm', '[형상 각인 서] 만료 시 전술 형상 자동 재변신 (600초)', s.autoTacticalForm)}
      <div class="ap-row">
        <span class="ap-label">선호 전술 형상 외형 지정</span>
        <select id="selAutoPreferredFormId" class="social-select" aria-label="선호 전술 형상 선택">
          ${formOptionsHtml}
        </select>
      </div>

      <div class="ap-title">🐾 사역마·원소 정령 동행 자동 정책</div>
      ${checkRow('chkAutoSummonCompanion', '사냥터 동행 자동 재소환 (만료 시 영혼 결속석 1개 자동 소모 · 안전지대 미소모)', s.autoSummonCompanion)}

      <div class="ap-title">💰 드롭 장비 등급별 자동 판매 (가방 50칸 포화 방지 · 전설 영구 보호)</div>
      ${checkRow('chkAutoSellCommon', '일반(Common) 등급 드롭 장비 즉시 자동 판매', s.autoSellCommon)}
      ${checkRow('chkAutoSellRare', '희귀(Rare) 등급 드롭 장비 즉시 자동 판매', s.autoSellRare)}
      ${checkRow('chkAutoSellHero', '영웅(Hero) 등급 드롭 장비 즉시 자동 판매', s.autoSellHero)}
      ${checkRow('chkAutoSellProtectAffixed', '✦ 감정 옵션(맹공·흡혈·예리 등) 부여 장비는 자동 판매 제외 (보호)', s.autoSellProtectAffixed)}
      <div class="ap-row">
        <span class="ap-label">이미 가방에 쌓인 선택 등급 미강화(+0) 장비 정리</span>
        <button type="button" class="btn-classic gold" id="btnAutoSellBagNow">💰 선택 등급(+0) 즉시 일괄 판매</button>
      </div>

      <div class="ap-title">🛡 위기 탈출 자동 정책</div>
      ${checkRow('chkAutoReturnEnabled', '위기 자동 귀환 (속삭임 귀환 서 · 물약 소진 또는 HP 15% 이하)', s.autoReturnEnabled)}
      <div class="ap-row ap-slider">
        <span class="ap-label">귀환 HP 임계치 <strong id="lblAutoReturnHpPct">${s.autoReturnHpPct}%</strong> (${rRet.min}%~${rRet.max}%)</span>
        <input type="range" id="rngAutoReturnHpPct" min="${rRet.min}" max="${rRet.max}" step="${rRet.step}" value="${s.autoReturnHpPct}" />
      </div>
      ${checkRow('chkAutoLeapOnDanger', '위기 무작위 도약 (무작위 도약 서 자동 사용)', s.autoLeapOnDanger)}

      <div class="ap-title">⚔ 대인(PvP) 피습 대응 정책 (오토 비선공 고정)</div>
      <div class="ap-row">
        <span class="ap-label">오토 중 타 모험가에게 피습 시 대응</span>
        <select id="selAutoPvpDefensePolicy" class="social-select" aria-label="오토 피습 대응 모드">
          <option value="emergency_return" ${s.pvpDefensePolicy === 'emergency_return' ? 'selected' : ''}>긴급 귀환 (속삭임 귀환 서 즉시 귀환 · 미보유 시 이탈/반격)</option>
          <option value="self_defense" ${s.pvpDefensePolicy === 'self_defense' ? 'selected' : ''}>정당방위 반격 (공격자 즉시 응징)</option>
          <option value="ignore" ${s.pvpDefensePolicy === 'ignore' ? 'selected' : ''}>무시 (반격하지 않고 사냥 유지)</option>
        </select>
      </div>
    </div>`;
}

/** onChange(partialSettings) 로 변경분만 전달 — 저장·적용은 호출측 책임. */
export function bindAutoPolicyPanel(root, onChange, hooks = {}) {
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
  const holy = root?.querySelector('#chkAutoUseHolyWater');
  if (holy) {
    holy.onchange = (e) => onChange({ autoUseHolyWater: Boolean(e.target.checked) });
  }
  const hs1 = root?.querySelector('#chkAutoHasteStage1');
  if (hs1) hs1.onchange = (e) => onChange({ autoHasteStage1: Boolean(e.target.checked) });
  const hs2 = root?.querySelector('#chkAutoHasteStage2');
  if (hs2) hs2.onchange = (e) => onChange({ autoHasteStage2: Boolean(e.target.checked) });
  const tfAuto = root?.querySelector('#chkAutoTacticalForm');
  if (tfAuto) tfAuto.onchange = (e) => onChange({ autoTacticalForm: Boolean(e.target.checked) });
  const selPrefForm = root?.querySelector('#selAutoPreferredFormId');
  if (selPrefForm) {
    selPrefForm.onchange = (e) => {
      const v = sanitizeAutoSettings({ preferredFormId: String(e.target.value || '') }).preferredFormId;
      onChange({ preferredFormId: v });
    };
  }
  const compAuto = root?.querySelector('#chkAutoSummonCompanion');
  if (compAuto) {
    compAuto.onchange = (e) => onChange({ autoSummonCompanion: Boolean(e.target.checked) });
  }
  const asCommon = root?.querySelector('#chkAutoSellCommon');
  if (asCommon) {
    asCommon.onchange = (e) => onChange({ autoSellCommon: Boolean(e.target.checked) });
  }
  const asRare = root?.querySelector('#chkAutoSellRare');
  if (asRare) {
    asRare.onchange = (e) => onChange({ autoSellRare: Boolean(e.target.checked) });
  }
  const asHero = root?.querySelector('#chkAutoSellHero');
  if (asHero) {
    asHero.onchange = (e) => onChange({ autoSellHero: Boolean(e.target.checked) });
  }
  const asProtAffix = root?.querySelector('#chkAutoSellProtectAffixed');
  if (asProtAffix) {
    asProtAffix.onchange = (e) => onChange({ autoSellProtectAffixed: Boolean(e.target.checked) });
  }
  const btnBatchNow = root?.querySelector('#btnAutoSellBagNow');
  if (btnBatchNow && typeof hooks?.onBatchSellNow === 'function') {
    btnBatchNow.onclick = () => hooks.onBatchSellNow();
  }

  const retOn = root?.querySelector('#chkAutoReturnEnabled');
  if (retOn) {
    retOn.onchange = (e) => onChange({ autoReturnEnabled: Boolean(e.target.checked) });
  }
  const rngRetHp = root?.querySelector('#rngAutoReturnHpPct');
  const lblRetHp = root?.querySelector('#lblAutoReturnHpPct');
  if (rngRetHp) {
    rngRetHp.oninput = () => {
      const v = sanitizeAutoSettings({ autoReturnHpPct: Number(rngRetHp.value) }).autoReturnHpPct;
      if (lblRetHp) lblRetHp.textContent = `${v}%`;
      onChange({ autoReturnHpPct: v, autoReturnPct: v });
    };
  }
  const leapOn = root?.querySelector('#chkAutoLeapOnDanger');
  if (leapOn) {
    leapOn.onchange = (e) => onChange({ autoLeapOnDanger: Boolean(e.target.checked) });
  }
  const pvpDef = root?.querySelector('#selAutoPvpDefensePolicy');
  if (pvpDef) {
    pvpDef.onchange = (e) => {
      const v = sanitizeAutoSettings({ pvpDefensePolicy: String(e.target.value || '') }).pvpDefensePolicy;
      onChange({ pvpDefensePolicy: v });
    };
  }
}
