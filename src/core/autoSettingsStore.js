/* ==========================================================================
   autoSettingsStore.js - Stage 12 (P12-2) 오토 세부 정책 설정 상태 모듈 (UI·레이아웃 비의존)
   - 버전 키로 localStorage(또는 주입된 storage)에 저장/복원, 손상·범위 이탈 값은 즉시 기본값 폴백
   - DOM 의존 0건: 가로·세로 적응형 레이아웃 및 전용 스킬창에서도 그대로 재사용
   ========================================================================== */

import {
  PREFERRED_FORM_AUTO_HIGHEST,
  normalizePreferredFormId
} from './tacticalForms.js';

export const AUTO_SETTINGS_SCHEMA_VERSION = 1;
export const AUTO_SETTINGS_STORAGE_KEY = `valtra.autoSettings.v${AUTO_SETTINGS_SCHEMA_VERSION}`;

export const AUTO_SETTING_RANGES = Object.freeze({
  autoPotionPct: Object.freeze({ min: 20, max: 90, step: 5, def: 70 }),
  autoReturnPct: Object.freeze({ min: 0, max: 50, step: 5, def: 25 }),
  autoReturnHpPct: Object.freeze({ min: 15, max: 45, step: 5, def: 25 }),
  mpReservePct: Object.freeze({ min: 0, max: 60, step: 5, def: 20 }),
  autoRestockPotionTargetQty: Object.freeze({ min: 20, max: 500, step: 10, def: 150 }),
  autoRestockKeepReturnScrolls: Object.freeze({ min: 0, max: 30, step: 1, def: 5 }),
  autoRestockMinReserveGold: Object.freeze({ min: 0, max: 100000, step: 1000, def: 2000 })
});

export const AUTO_RESTOCK_POTION_CHOICES = Object.freeze(['red_potion', 'conc_potion']);
export const DEFAULT_AUTO_RESTOCK_POTION_CHOICE = 'red_potion';

export const PVP_DEFENSE_POLICIES = Object.freeze([
  'emergency_return',
  'self_defense',
  'ignore'
]);

export const DEFAULT_PVP_DEFENSE_POLICY = 'emergency_return';

export const AUTO_SETTING_BOOL_DEFAULTS = Object.freeze({
  autoAttackSkill: true,
  autoSurvivalSkill: true,
  autoLoot: true,
  autoGreenPotion: false,
  autoPolymorph: false,
  autoUseHolyWater: true,
  autoReturnEnabled: true,
  autoReturnRequireNoPotion: true,
  autoLeapOnDanger: false,
  autoSummonCompanion: true,
  autoHasteStage1: false,
  autoHasteStage2: false,
  autoTacticalForm: false,
  autoSellCommon: false,
  autoSellRare: false,
  autoSellHero: false,
  autoSellProtectAffixed: true,
  autoRestockEnabled: false,
  autoRestockReturnToMap: true
});

function clampNumber(raw, range) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return range.def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < range.min || n > range.max) return range.def;
  return Math.round(n / range.step) * range.step;
}

function clampReturnHpPct(rawHpPct, fallbackLegacyPct) {
  if (
    rawHpPct !== null &&
    rawHpPct !== undefined &&
    rawHpPct !== '' &&
    typeof rawHpPct !== 'boolean'
  ) {
    const n = Number(rawHpPct);
    if (!Number.isFinite(n)) return AUTO_SETTING_RANGES.autoReturnHpPct.def;
    const scaled = n > 0 && n <= 1 ? n * 100 : n;
    return clampNumber(scaled, AUTO_SETTING_RANGES.autoReturnHpPct);
  }
  if (
    fallbackLegacyPct !== null &&
    fallbackLegacyPct !== undefined &&
    fallbackLegacyPct !== '' &&
    typeof fallbackLegacyPct !== 'boolean'
  ) {
    return clampNumber(fallbackLegacyPct, AUTO_SETTING_RANGES.autoReturnHpPct);
  }
  return AUTO_SETTING_RANGES.autoReturnHpPct.def;
}

function coerceBool(raw, def) {
  return typeof raw === 'boolean' ? raw : def;
}

/** 임의 입력 → 항상 유효한 설정 객체. 범위 밖/비정상 값은 기본값으로 폴백(클램프 아님). */
export function sanitizeAutoSettings(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const autoReturnHpPct = clampReturnHpPct(src.autoReturnHpPct, src.autoReturnPct);
  const autoReturnPct =
    src.autoReturnPct !== undefined
      ? clampNumber(src.autoReturnPct, AUTO_SETTING_RANGES.autoReturnPct)
      : src.autoReturnHpPct !== undefined
        ? autoReturnHpPct
        : AUTO_SETTING_RANGES.autoReturnPct.def;
  const out = {
    autoPotionPct: clampNumber(src.autoPotionPct, AUTO_SETTING_RANGES.autoPotionPct),
    autoReturnPct,
    autoReturnHpPct,
    mpReservePct: clampNumber(src.mpReservePct, AUTO_SETTING_RANGES.mpReservePct),
    autoRestockPotionTargetQty: clampNumber(
      src.autoRestockPotionTargetQty,
      AUTO_SETTING_RANGES.autoRestockPotionTargetQty
    ),
    autoRestockKeepReturnScrolls: clampNumber(
      src.autoRestockKeepReturnScrolls,
      AUTO_SETTING_RANGES.autoRestockKeepReturnScrolls
    ),
    autoRestockMinReserveGold: clampNumber(
      src.autoRestockMinReserveGold,
      AUTO_SETTING_RANGES.autoRestockMinReserveGold
    )
  };
  for (const [key, def] of Object.entries(AUTO_SETTING_BOOL_DEFAULTS)) {
    out[key] = coerceBool(src[key], def);
  }
  if (typeof src.basicReplaceEnabled === 'boolean') {
    out.basicReplaceEnabled = src.basicReplaceEnabled;
  }
  if (src.skillAuto && typeof src.skillAuto === 'object' && !Array.isArray(src.skillAuto)) {
    const cleanSkillAuto = {};
    for (const [skId, flag] of Object.entries(src.skillAuto)) {
      if (/^[a-z0-9_]+$/.test(skId) && typeof flag === 'boolean') {
        cleanSkillAuto[skId] = flag;
      }
    }
    if (Object.keys(cleanSkillAuto).length > 0) {
      out.skillAuto = cleanSkillAuto;
    }
  }
  // [Phase C5] 피습 대응 정책 (valtra.autoSettings.v1 하위 호환 기본값: emergency_return)
  const rawPvpPolicy =
    typeof src.pvpDefensePolicy === 'string' ? src.pvpDefensePolicy.trim() : '';
  out.pvpDefensePolicy = PVP_DEFENSE_POLICIES.includes(rawPvpPolicy)
    ? rawPvpPolicy
    : DEFAULT_PVP_DEFENSE_POLICY;

  // [Phase C10] 선호 전술 형상 (기본값: auto_highest)
  out.preferredFormId = normalizePreferredFormId(
    src.preferredFormId ?? PREFERRED_FORM_AUTO_HIGHEST
  );

  // [Phase C20] 자동 물약 보급 품목 (기본값: red_potion)
  const rawRestockPot =
    typeof src.autoRestockPotionId === 'string' ? src.autoRestockPotionId.trim() : '';
  out.autoRestockPotionId = AUTO_RESTOCK_POTION_CHOICES.includes(rawRestockPot)
    ? rawRestockPot
    : DEFAULT_AUTO_RESTOCK_POTION_CHOICE;

  // 레거시 필드 호환: 공격/생존 스킬 중 하나라도 켜져 있으면 autoUseSkill 유지
  out.autoUseSkill = out.autoAttackSkill || out.autoSurvivalSkill;
  return out;
}

export function serializeAutoSettings(settings) {
  return JSON.stringify({ v: AUTO_SETTINGS_SCHEMA_VERSION, settings: sanitizeAutoSettings(settings) });
}

/** 손상 JSON·버전 불일치·누락 → 기본값. */
export function deserializeAutoSettings(text) {
  try {
    const parsed = JSON.parse(String(text));
    if (!parsed || parsed.v !== AUTO_SETTINGS_SCHEMA_VERSION) return sanitizeAutoSettings(null);
    return sanitizeAutoSettings(parsed.settings);
  } catch (_) {
    return sanitizeAutoSettings(null);
  }
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (_) {
    return null;
  }
}

export function loadStoredAutoSettings(storage) {
  const st = resolveStorage(storage);
  if (!st) return null;
  try {
    const text = st.getItem(AUTO_SETTINGS_STORAGE_KEY);
    return text === null || text === undefined ? null : deserializeAutoSettings(text);
  } catch (_) {
    return null;
  }
}

export function saveStoredAutoSettings(settings, storage) {
  const st = resolveStorage(storage);
  if (!st) return false;
  try {
    st.setItem(AUTO_SETTINGS_STORAGE_KEY, serializeAutoSettings(settings));
    return true;
  } catch (_) {
    return false;
  }
}

/** 저장된 설정이 있으면 player.autoSettings 에 병합(자동 변신 외형 ID 등 기타 키는 보존). */
export function applyStoredAutoSettings(player, storage) {
  if (!player) return false;
  const stored = loadStoredAutoSettings(storage);
  if (!stored) return false;
  player.autoSettings = { ...(player.autoSettings || {}), ...stored };
  return true;
}
