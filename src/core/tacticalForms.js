/* ==========================================================================
   tacticalForms.js - [Phase C10] 1·2단 가속 소모품 도핑 & 6단계 레벨별 전술 형상 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 순수 ES Module
   - 1단 가속(신속의 비약) + 클래스별 2단 가속(투지의 영약 / 질풍의 정령수 / 비전 각성수) +
     6단계 레벨별 전술 형상(형상 각인 서) 속도 배율·부가 능력치·비선공 판정·세션 복원 정규화를 담당한다.
   ========================================================================== */

export const HASTE_STAGE1_ITEM_ID = 'swift_elixir';
export const FORM_IMPRINT_SCROLL_ID = 'form_imprint_scroll';
export const PREFERRED_FORM_AUTO_HIGHEST = 'auto_highest';
export const BASE_APPEARANCE_AGGRO_FORM_ID = 'form_heroic_awakening';

export const HASTE_STAGE1_DURATION_SEC = 300;
export const HASTE_STAGE2_DURATION_SEC = 300;
export const TACTICAL_FORM_DURATION_SEC = 600;

export const MIN_TEMPO_SPEED_MULTIPLIER = 1.0;
export const MAX_TEMPO_SPEED_MULTIPLIER = 1.65;
export const MAX_TOTAL_MOVE_SPEED_MULTIPLIER = 1.38;

const PLAYABLE_CLASS_ID_SET = new Set(['knight', 'elf', 'wizard', 'dark']);

export const HASTE_STAGE1_SPEC = Object.freeze({
  id: HASTE_STAGE1_ITEM_ID,
  name: '신속의 비약',
  shortName: '신속비약',
  stage: 1,
  price: 180,
  durationSec: HASTE_STAGE1_DURATION_SEC,
  allowedClasses: Object.freeze(['knight', 'elf', 'wizard', 'dark']),
  moveSpeedBonus: 0.1,
  atkSpeedBonus: 0.12,
  bonusAtk: 0,
  hitBonus: 0,
  mpRegenBonus: 0
});

export const HASTE_STAGE2_SPECS = Object.freeze({
  valor_draught: Object.freeze({
    id: 'valor_draught',
    name: '투지의 영약',
    shortName: '투지영약',
    stage: 2,
    price: 340,
    durationSec: HASTE_STAGE2_DURATION_SEC,
    allowedClasses: Object.freeze(['knight', 'dark']),
    moveSpeedBonus: 0.08,
    atkSpeedBonus: 0.15,
    bonusAtk: 3,
    hitBonus: 0,
    mpRegenBonus: 0
  }),
  gale_essence: Object.freeze({
    id: 'gale_essence',
    name: '질풍의 정령수',
    shortName: '질풍정령수',
    stage: 2,
    price: 340,
    durationSec: HASTE_STAGE2_DURATION_SEC,
    allowedClasses: Object.freeze(['elf']),
    moveSpeedBonus: 0.1,
    atkSpeedBonus: 0.15,
    bonusAtk: 0,
    hitBonus: 0.02,
    mpRegenBonus: 0
  }),
  arcane_focus_tonic: Object.freeze({
    id: 'arcane_focus_tonic',
    name: '비전 각성수',
    shortName: '비전각성수',
    stage: 2,
    price: 340,
    durationSec: HASTE_STAGE2_DURATION_SEC,
    allowedClasses: Object.freeze(['wizard']),
    moveSpeedBonus: 0.06,
    atkSpeedBonus: 0.14,
    bonusAtk: 0,
    hitBonus: 0,
    mpRegenBonus: 3
  })
});

export const HASTE_STAGE2_ITEM_IDS = Object.freeze(Object.keys(HASTE_STAGE2_SPECS));

export const CLASS_TO_STAGE2_HASTE_ITEM = Object.freeze({
  knight: 'valor_draught',
  dark: 'valor_draught',
  elf: 'gale_essence',
  wizard: 'arcane_focus_tonic'
});

export const TACTICAL_FORMS = Object.freeze([
  Object.freeze({
    id: 'form_vanguard_recruit',
    formId: 'form_vanguard_recruit',
    tier: 1,
    name: '수련 파수병 형상',
    shortName: '수련 파수병',
    badgeText: '파수병',
    unlockLevel: 1,
    atkSpeedBonus: 0.06,
    moveSpeedBonus: 0.04,
    evasionBonus: 0,
    critBonus: 0,
    bossTelegraphReduction: 0,
    nonAggroMaxLevel: 8,
    bonusSummary: '없음',
    desc: '경량 철제 견갑을 착용한 수련 파수병 전술 형상. Lv.8 이하 일반 몬스터의 선공을 억제합니다.'
  }),
  Object.freeze({
    id: 'form_iron_hound',
    formId: 'form_iron_hound',
    tier: 2,
    name: '강철 사냥개 형상',
    shortName: '강철 사냥개',
    badgeText: '강철견',
    unlockLevel: 15,
    atkSpeedBonus: 0.1,
    moveSpeedBonus: 0.06,
    evasionBonus: 0,
    critBonus: 0,
    bossTelegraphReduction: 0,
    nonAggroMaxLevel: 18,
    bonusSummary: '없음',
    desc: '낮고 날렵한 강철 야수 투구와 전투 장갑으로 무장한 추격 형상. Lv.18 이하 일반 몬스터 비선공.'
  }),
  Object.freeze({
    id: 'form_ashen_stalker',
    formId: 'form_ashen_stalker',
    tier: 3,
    name: '잿빛 망령 추적자',
    shortName: '망령 추적자',
    badgeText: '잿빛망령',
    unlockLevel: 30,
    atkSpeedBonus: 0.15,
    moveSpeedBonus: 0.08,
    evasionBonus: 0.01,
    critBonus: 0,
    bossTelegraphReduction: 0,
    nonAggroMaxLevel: 34,
    bonusSummary: '회피 +1%p',
    desc: '반투명 잿빛 망토와 청색 안광을 두른 망령 추적자 형상. 회피 +1%p 및 Lv.34 이하 일반 몬스터 비선공.'
  }),
  Object.freeze({
    id: 'form_crimson_warden',
    formId: 'form_crimson_warden',
    tier: 4,
    name: '진홍 수호전사',
    shortName: '진홍 수호전사',
    badgeText: '진홍수호',
    unlockLevel: 45,
    atkSpeedBonus: 0.2,
    moveSpeedBonus: 0.1,
    evasionBonus: 0,
    critBonus: 0.02,
    bossTelegraphReduction: 0,
    nonAggroMaxLevel: 46,
    bonusSummary: '치명타 확률 +2%p',
    desc: '진홍 깃 장식 중갑과 붉은 투기를 발산하는 수호전사 형상. 치명타 +2%p 및 Lv.46 이하 일반 몬스터 비선공.'
  }),
  Object.freeze({
    id: 'form_abyss_reaper',
    formId: 'form_abyss_reaper',
    tier: 5,
    name: '심연 사신기사',
    shortName: '심연 사신기사',
    badgeText: '사신기사',
    unlockLevel: 52,
    atkSpeedBonus: 0.26,
    moveSpeedBonus: 0.12,
    evasionBonus: 0,
    critBonus: 0.03,
    bossTelegraphReduction: 0,
    nonAggroMaxLevel: 53,
    bonusSummary: '치명타 확률 +3%p',
    desc: '칠흑 판금 갑주와 뿔 투구, 청백·자색 안광을 번뜩이는 Lv.52 상징 전술 형상. 치명타 +3%p 및 Lv.53 이하 일반 몬스터 비선공.'
  }),
  Object.freeze({
    id: 'form_valtra_archon',
    formId: 'form_valtra_archon',
    tier: 6,
    name: '발트라 집행관 화신',
    shortName: '집행관 화신',
    badgeText: '집행관화신',
    unlockLevel: 60,
    atkSpeedBonus: 0.32,
    moveSpeedBonus: 0.14,
    evasionBonus: 0,
    critBonus: 0.04,
    bossTelegraphReduction: 0.05,
    nonAggroMaxLevel: 58,
    preservesBaseAppearance: false,
    allowMonsterAggro: false,
    autoHighestEligible: true,
    bonusSummary: '치명타 확률 +4%p · 보스 예고 장판 피해 -5%',
    desc: '백금·황금 성광 갑주와 비전 날개 후광이 강림한 Lv.60 최고위 집행관 화신. 치명타 +4%p, 보스 장판 피해 -5%, Lv.58 이하 일반 몬스터 비선공.'
  }),
  Object.freeze({
    id: BASE_APPEARANCE_AGGRO_FORM_ID,
    formId: BASE_APPEARANCE_AGGRO_FORM_ID,
    tier: 6,
    name: '본연의 영웅 각성',
    shortName: '본연 각성',
    badgeText: '본연각성',
    unlockLevel: 60,
    atkSpeedBonus: 0.32,
    moveSpeedBonus: 0.14,
    evasionBonus: 0,
    critBonus: 0.04,
    bossTelegraphReduction: 0.05,
    nonAggroMaxLevel: 0,
    preservesBaseAppearance: true,
    allowMonsterAggro: true,
    autoHighestEligible: false,
    bonusSummary: '치명타 확률 +4%p · 보스 예고 장판 피해 -5% · 기본 외형 유지 · 선공 허용',
    desc: 'Lv.60 집행관 화신과 동일한 최고위 전투 능력치를 유지한 채 기본 캐릭터 외형을 그대로 드러내어 일반 몬스터의 선공을 허용하는 전술 각성입니다. (철갑기사 반격 사냥 · 흑마법사 몰이 광역 사냥 특화)'
  })
]);

export const TACTICAL_FORM_IDS = Object.freeze(TACTICAL_FORMS.map((f) => f.id));

export const MORPHED_TACTICAL_FORMS = Object.freeze(
  TACTICAL_FORMS.filter((f) => !f.preservesBaseAppearance)
);

export const MORPHED_TACTICAL_FORM_IDS = Object.freeze(
  MORPHED_TACTICAL_FORMS.map((f) => f.id)
);

export const TACTICAL_FORMS_BY_ID = Object.freeze(
  Object.fromEntries(TACTICAL_FORMS.map((f) => [f.id, f]))
);

const TACTICAL_FORM_ID_SET = new Set(TACTICAL_FORM_IDS);

export const ZERO_TEMPO_MODIFIERS = Object.freeze({
  active: false,
  stage1Active: false,
  stage2Active: false,
  stage2ItemId: null,
  stage2Name: null,
  formActive: false,
  activeFormId: null,
  activeForm: null,
  hasteTier: 0,
  atkSpeedBonus: 0,
  moveSpeedBonus: 0,
  rawSpeedMultiplier: 1.0,
  speedMultiplier: 1.0,
  tempoMoveSpeedMultiplier: 1.0,
  moveSpeedMultiplier: 1.0,
  bonusAtk: 0,
  hitBonus: 0,
  mpRegenBonus: 0,
  evasionBonus: 0,
  critBonus: 0,
  bossTelegraphReduction: 0,
  nonAggroMaxLevel: 0
});

function clampNumber(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function clampHeroLevel(level) {
  const lv = Math.floor(Number(level) || 1);
  if (!Number.isFinite(lv) || lv < 1) return 1;
  return Math.min(60, lv);
}

export function isValidTacticalFormId(formId) {
  if (typeof formId !== 'string') return false;
  return TACTICAL_FORM_ID_SET.has(formId.trim());
}

export function getTacticalFormById(formId) {
  if (typeof formId !== 'string') return null;
  return TACTICAL_FORMS_BY_ID[formId.trim()] || null;
}

export function isBaseAppearanceTacticalForm(formId) {
  const form = getTacticalFormById(formId);
  return Boolean(form?.preservesBaseAppearance);
}

export function resolveVisualTacticalFormId(formId) {
  if (!isValidTacticalFormId(formId)) return null;
  const clean = formId.trim();
  return isBaseAppearanceTacticalForm(clean) ? null : clean;
}

export function normalizePreferredFormId(preferredFormId) {
  if (typeof preferredFormId !== 'string') return PREFERRED_FORM_AUTO_HIGHEST;
  const clean = preferredFormId.trim();
  if (!clean || clean === PREFERRED_FORM_AUTO_HIGHEST) return PREFERRED_FORM_AUTO_HIGHEST;
  return TACTICAL_FORM_ID_SET.has(clean) ? clean : PREFERRED_FORM_AUTO_HIGHEST;
}

export function resolveClassStage2HasteItemId(classId) {
  const clean = typeof classId === 'string' ? classId.trim().toLowerCase() : '';
  return CLASS_TO_STAGE2_HASTE_ITEM[clean] || null;
}

export const getClassStage2HasteItemId = resolveClassStage2HasteItemId;

export function getHasteItemSpec(itemId) {
  if (typeof itemId !== 'string') return null;
  const clean = itemId.trim();
  if (clean === HASTE_STAGE1_ITEM_ID) return HASTE_STAGE1_SPEC;
  return HASTE_STAGE2_SPECS[clean] || null;
}

/**
 * 클래스별 가속 도핑 소모품 사용 가능 여부 검증
 * - 1단 가속(swift_elixir): 4대 직업 전체 허용
 * - 2단 가속: 투지의 영약(knight/dark), 질풍의 정령수(elf), 비전 각성수(wizard)만 허용
 */
export function canUseHasteItem(classId, itemId) {
  if (typeof classId !== 'string' || typeof itemId !== 'string') return false;
  const cleanClass = classId.trim().toLowerCase();
  const cleanItem = itemId.trim();
  if (!PLAYABLE_CLASS_ID_SET.has(cleanClass) || !cleanItem) return false;
  const spec = getHasteItemSpec(cleanItem);
  if (!spec) return false;
  return spec.allowedClasses.includes(cleanClass);
}

export function evaluateHasteItemUse({ classId, itemId, stock = 1, isDead = false } = {}) {
  if (isDead) {
    return { ok: false, code: 'PLAYER_DEAD', reason: '사망 상태에서는 사용할 수 없습니다.' };
  }
  const spec = getHasteItemSpec(itemId);
  if (!spec) {
    return { ok: false, code: 'INVALID_HASTE_ITEM', reason: '유효하지 않은 가속 비약입니다.' };
  }
  if (!canUseHasteItem(classId, itemId)) {
    return {
      ok: false,
      code: 'CLASS_MISMATCH',
      stage: spec.stage,
      spec,
      reason: `[${spec.name}]은(는) 현재 직업이 복용할 수 없는 전용 2단 가속 비약입니다.`
    };
  }
  const available = Math.max(0, Math.floor(Number(stock) || 0));
  if (available <= 0) {
    return {
      ok: false,
      code: 'OUT_OF_STOCK',
      stage: spec.stage,
      spec,
      reason: `[${spec.name}] 수량이 부족합니다.`
    };
  }
  return {
    ok: true,
    code: 'OK',
    stage: spec.stage,
    spec,
    durationSec: spec.durationSec,
    nextStock: available - 1
  };
}

export function getUnlockedTacticalForms(level) {
  const safeLv = clampHeroLevel(level);
  return TACTICAL_FORMS.filter((f) => f.unlockLevel <= safeLv);
}

/**
 * 달성 레벨 구간 기준 전술 형상 해석
 * - preferredFormId가 해금된 하위/동급 형상 ID면 해당 형상 반환
 * - 'auto_highest'(또는 미지정/미해금 상위 형상)이면 현재 레벨에서 해금된 최상위 형상 반환
 */
export function resolveTacticalForm(level, preferredFormId = PREFERRED_FORM_AUTO_HIGHEST) {
  const safeLv = clampHeroLevel(level);
  const unlocked = getUnlockedTacticalForms(safeLv);
  const autoPool = unlocked.filter((f) => f.autoHighestEligible !== false);
  const highest = autoPool[autoPool.length - 1] || unlocked[unlocked.length - 1] || TACTICAL_FORMS[0];
  const cleanPref = normalizePreferredFormId(preferredFormId);
  if (cleanPref === PREFERRED_FORM_AUTO_HIGHEST) {
    return highest;
  }
  const candidate = TACTICAL_FORMS_BY_ID[cleanPref];
  if (candidate && candidate.unlockLevel <= safeLv) {
    return candidate;
  }
  return highest;
}

/**
 * 현재 플레이어의 유효 Presence 가속 티어(0 | 1 | 2) 산출
 */
export function resolveHasteTier({ stage1Active = false, stage2Active = false } = {}) {
  if (stage2Active) return 2;
  if (stage1Active) return 1;
  return 0;
}

export function normalizeHasteTier(rawTier) {
  const n = Math.floor(Number(rawTier));
  if (n === 2) return 2;
  if (n === 1) return 1;
  return 0;
}

/**
 * 1단 가속 + 클래스 일치 2단 가속 + 활성 전술 형상 합산 속도 배율 및 부가 능력치 산출
 * - 최종 공격·모션 speedMultiplier는 [1.0, 1.65] 구간으로 클램프
 * - 총 이동속도 배율은 동행 오라(companionMoveBonus) 포함 최대 1.38x 이하로 클램프
 * - 아무 버프도 비활성일 때는 모든 배율 1.0 / 부가 스탯 0을 반환하여 기본 밸런스를 100% 보존한다.
 */
export function computeTempoModifiers(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const player = opts.player && typeof opts.player === 'object' ? opts.player : null;
  const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const classId = String(opts.classId ?? player?.classId ?? 'knight')
    .trim()
    .toLowerCase();

  let stage1Applied = false;
  if (typeof opts.stage1Active === 'boolean') {
    stage1Applied = opts.stage1Active;
  } else if (opts.stage1RemainSec !== undefined) {
    stage1Applied = Number(opts.stage1RemainSec) > 0;
  } else if (opts.stage1UntilMs !== undefined) {
    stage1Applied = Number(opts.stage1UntilMs) > nowMs;
  } else if (player) {
    stage1Applied =
      Number(player.buffs?.hasteStage1RemainSec) > 0 ||
      Number(player.activeTempoBuffs?.stage1UntilMs) > nowMs;
  }

  const rawStage2Id =
    opts.stage2ItemId ??
    player?.buffs?.hasteStage2ItemId ??
    player?.activeTempoBuffs?.stage2ItemId ??
    null;
  const cleanStage2Id = typeof rawStage2Id === 'string' ? rawStage2Id.trim() : '';

  let stage2TimerOn = false;
  if (typeof opts.stage2Active === 'boolean') {
    stage2TimerOn = opts.stage2Active;
  } else if (opts.stage2RemainSec !== undefined) {
    stage2TimerOn = Number(opts.stage2RemainSec) > 0;
  } else if (opts.stage2UntilMs !== undefined) {
    stage2TimerOn = Number(opts.stage2UntilMs) > nowMs;
  } else if (player) {
    stage2TimerOn =
      Number(player.buffs?.hasteStage2RemainSec) > 0 ||
      Number(player.activeTempoBuffs?.stage2UntilMs) > nowMs;
  } else if (cleanStage2Id) {
    stage2TimerOn = true;
  }

  const stage2Spec =
    stage2TimerOn && cleanStage2Id && canUseHasteItem(classId, cleanStage2Id)
      ? HASTE_STAGE2_SPECS[cleanStage2Id] || null
      : null;
  const stage2Applied = Boolean(stage2Spec);

  const rawFormId =
    opts.activeFormId ??
    opts.formId ??
    player?.buffs?.tacticalFormId ??
    player?.tacticalForm?.activeId ??
    player?.activeTempoBuffs?.activeFormId ??
    null;
  const cleanFormId = typeof rawFormId === 'string' ? rawFormId.trim() : '';

  let formTimerOn = false;
  if (typeof opts.formActive === 'boolean') {
    formTimerOn = opts.formActive;
  } else if (opts.formRemainSec !== undefined) {
    formTimerOn = Number(opts.formRemainSec) > 0;
  } else if (opts.formUntilMs !== undefined) {
    formTimerOn = Number(opts.formUntilMs) > nowMs;
  } else if (player) {
    formTimerOn =
      Number(player.buffs?.tacticalFormRemainSec) > 0 ||
      Number(player.tacticalForm?.remainSec) > 0 ||
      Number(player.activeTempoBuffs?.formUntilMs) > nowMs;
  } else if (cleanFormId) {
    formTimerOn = true;
  }

  let activeForm = formTimerOn && cleanFormId ? TACTICAL_FORMS_BY_ID[cleanFormId] || null : null;
  if (activeForm && opts.enforceUnlockLevel === true) {
    const safeLv = clampHeroLevel(opts.level ?? player?.level ?? 1);
    if (safeLv < activeForm.unlockLevel) {
      activeForm = null;
    }
  }
  const formApplied = Boolean(activeForm);

  const companionMoveBonus = Math.max(0, Number(opts.companionMoveBonus) || 0);
  const extraAtkSpeedBonus = Math.max(0, Number(opts.extraAtkSpeedBonus) || 0);

  if (
    !stage1Applied &&
    !stage2Applied &&
    !formApplied &&
    companionMoveBonus === 0 &&
    extraAtkSpeedBonus === 0
  ) {
    return ZERO_TEMPO_MODIFIERS;
  }

  const stage1Atk = stage1Applied ? HASTE_STAGE1_SPEC.atkSpeedBonus : 0;
  const stage1Move = stage1Applied ? HASTE_STAGE1_SPEC.moveSpeedBonus : 0;
  const stage2Atk = stage2Applied ? stage2Spec.atkSpeedBonus : 0;
  const stage2Move = stage2Applied ? stage2Spec.moveSpeedBonus : 0;
  const formAtk = formApplied ? activeForm.atkSpeedBonus : 0;
  const formMove = formApplied ? activeForm.moveSpeedBonus : 0;

  const atkSpeedBonus = Number((stage1Atk + stage2Atk + formAtk + extraAtkSpeedBonus).toFixed(4));
  const moveSpeedBonus = Number((stage1Move + stage2Move + formMove).toFixed(4));

  const rawSpeedMultiplier = Number((1.0 + atkSpeedBonus).toFixed(4));
  const speedMultiplier = Number(
    clampNumber(
      rawSpeedMultiplier,
      MIN_TEMPO_SPEED_MULTIPLIER,
      MAX_TEMPO_SPEED_MULTIPLIER
    ).toFixed(4)
  );

  const tempoMoveSpeedMultiplier = Number(
    clampNumber(1.0 + moveSpeedBonus, 1.0, MAX_TOTAL_MOVE_SPEED_MULTIPLIER).toFixed(4)
  );
  const moveSpeedMultiplier = Number(
    clampNumber(
      1.0 + moveSpeedBonus + companionMoveBonus,
      1.0,
      MAX_TOTAL_MOVE_SPEED_MULTIPLIER
    ).toFixed(4)
  );

  return {
    active: stage1Applied || stage2Applied || formApplied,
    stage1Active: stage1Applied,
    stage2Active: stage2Applied,
    stage2ItemId: stage2Applied ? stage2Spec.id : null,
    stage2Name: stage2Applied ? stage2Spec.name : null,
    formActive: formApplied,
    activeFormId: formApplied ? activeForm.id : null,
    activeForm,
    hasteTier: resolveHasteTier({ stage1Active: stage1Applied, stage2Active: stage2Applied }),
    atkSpeedBonus,
    moveSpeedBonus,
    rawSpeedMultiplier,
    speedMultiplier,
    tempoMoveSpeedMultiplier,
    moveSpeedMultiplier,
    bonusAtk: stage2Applied ? stage2Spec.bonusAtk : 0,
    hitBonus: stage2Applied ? stage2Spec.hitBonus : 0,
    mpRegenBonus: stage2Applied ? stage2Spec.mpRegenBonus : 0,
    evasionBonus: formApplied ? activeForm.evasionBonus : 0,
    critBonus: formApplied ? activeForm.critBonus : 0,
    bossTelegraphReduction: formApplied ? activeForm.bossTelegraphReduction : 0,
    nonAggroMaxLevel: formApplied ? activeForm.nonAggroMaxLevel : 0
  };
}

/**
 * 전술 형상 활성 시 일반 몬스터 선공(Aggro) 무시 판정 순수 함수
 * - activeFormId가 유효하고 만료 전이며 아래 3가지 예외가 모두 아닌 경우에만
 *   monster.level <= form.nonAggroMaxLevel 조건에서 true(비선공) 반환:
 *   1) 보스 몬스터 (monster.isBoss === true 또는 'boss' 태그 보유)
 *   2) 전쟁 구역 (mapWarZone === true, 즉 결의의 성소 내 모든 성소 수호 몬스터)
 *   3) 플레이어(또는 동행)가 먼저 타격해 교전 상태(isProvoked === true)가 된 몬스터
 */
export function shouldMonsterIgnoreAggro({
  monster,
  playerLevel = undefined,
  activeFormId,
  mapWarZone = false,
  isProvoked = false,
  formActive = true,
  formRemainSec = undefined,
  formUntilMs = undefined,
  nowMs = undefined
} = {}) {
  if (!monster || typeof monster !== 'object') return false;
  if (formActive === false) return false;
  if (formRemainSec !== undefined && !(Number(formRemainSec) > 0)) return false;
  if (formUntilMs !== undefined) {
    const refNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    if (!(Number(formUntilMs) > refNow)) return false;
  }

  const form = getTacticalFormById(activeFormId);
  if (!form) return false;
  if (!(form.nonAggroMaxLevel > 0) || form.allowMonsterAggro === true) return false;

  if (playerLevel !== undefined && playerLevel !== null) {
    const lv = Number(playerLevel);
    if (Number.isFinite(lv) && lv > 0 && lv < form.unlockLevel) {
      return false;
    }
  }

  if (mapWarZone === true) return false;
  if (
    isProvoked === true ||
    monster.isProvoked === true ||
    monster.provoked === true ||
    Boolean(monster.firstAttackerId) ||
    (monster.threatByActor instanceof Map && monster.threatByActor.size > 0)
  ) {
    return false;
  }

  const tags = Array.isArray(monster.tags)
    ? monster.tags
    : Array.isArray(monster.tpl?.tags)
      ? monster.tpl.tags
      : [];
  const isBoss =
    monster.isBoss === true ||
    monster.tpl?.isBoss === true ||
    tags.some((t) => typeof t === 'string' && t.trim().toLowerCase() === 'boss');
  if (isBoss) return false;

  const mobLevel = Number(monster.level ?? monster.tpl?.level);
  if (!Number.isFinite(mobLevel) || mobLevel <= 0) return false;

  return mobLevel <= form.nonAggroMaxLevel;
}

export function applyTacticalFormTelegraphReduction(incomingDamage, reductionOrFormId = 0) {
  const dmg = Math.max(0, Math.round(Number(incomingDamage) || 0));
  if (dmg <= 0) return 0;
  const rawRed =
    typeof reductionOrFormId === 'string'
      ? getTacticalFormById(reductionOrFormId)?.bossTelegraphReduction || 0
      : reductionOrFormId;
  const red = clampNumber(rawRed, 0, 0.5);
  if (!(red > 0)) return dmg;
  return Math.max(1, Math.round(dmg * (1 - red)));
}

/**
 * DB 영속화(public.characters.active_tempo_buffs) 및 세션 복원용 JSON 정규화
 */
export function normalizeActiveTempoBuffs(raw, { nowMs = Date.now(), classId = null } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const refNow = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();

  const rawS1Until = Math.floor(Number(src.stage1UntilMs) || 0);
  const stage1UntilMs = rawS1Until > refNow ? rawS1Until : 0;

  const rawS2Id = typeof src.stage2ItemId === 'string' ? src.stage2ItemId.trim() : '';
  const rawS2Until = Math.floor(Number(src.stage2UntilMs) || 0);
  const s2ClassOk = classId ? canUseHasteItem(classId, rawS2Id) : Boolean(HASTE_STAGE2_SPECS[rawS2Id]);
  const stage2Active = Boolean(rawS2Id && s2ClassOk && rawS2Until > refNow);
  const stage2ItemId = stage2Active ? rawS2Id : null;
  const stage2UntilMs = stage2Active ? rawS2Until : 0;

  const rawFormId = typeof src.activeFormId === 'string' ? src.activeFormId.trim() : '';
  const rawFormUntil = Math.floor(Number(src.formUntilMs) || 0);
  const formActive = Boolean(isValidTacticalFormId(rawFormId) && rawFormUntil > refNow);
  const activeFormId = formActive ? rawFormId : null;
  const formUntilMs = formActive ? rawFormUntil : 0;

  const preferredFormId = normalizePreferredFormId(src.preferredFormId);

  return {
    stage1UntilMs,
    stage2ItemId,
    stage2UntilMs,
    activeFormId,
    formUntilMs,
    preferredFormId,
    stage1RemainSec: stage1UntilMs > refNow ? Math.max(0, (stage1UntilMs - refNow) / 1000) : 0,
    stage2RemainSec: stage2UntilMs > refNow ? Math.max(0, (stage2UntilMs - refNow) / 1000) : 0,
    formRemainSec: formUntilMs > refNow ? Math.max(0, (formUntilMs - refNow) / 1000) : 0
  };
}

/**
 * 현재 플레이어 런타임 버프 잔여초를 DB 저장용 active_tempo_buffs JSONB 페이로드로 직렬화
 */
export function buildActiveTempoBuffsPayload(player, nowMs = Date.now()) {
  if (!player || typeof player !== 'object') {
    return {
      stage1UntilMs: 0,
      stage2ItemId: null,
      stage2UntilMs: 0,
      activeFormId: null,
      formUntilMs: 0,
      preferredFormId: PREFERRED_FORM_AUTO_HIGHEST
    };
  }
  const refNow = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();
  const rawStored = player.activeTempoBuffs ?? player.active_tempo_buffs ?? null;
  const clsId = player.classId || 'knight';

  let stage1UntilMs = 0;
  if (player.buffs && player.buffs.hasteStage1RemainSec !== undefined) {
    const s1Rem = Math.max(0, Number(player.buffs.hasteStage1RemainSec) || 0);
    stage1UntilMs = s1Rem > 0 ? refNow + Math.round(s1Rem * 1000) : 0;
  } else if (Number(rawStored?.stage1UntilMs) > refNow) {
    stage1UntilMs = Math.floor(Number(rawStored.stage1UntilMs));
  }

  let stage2ItemId = null;
  let stage2UntilMs = 0;
  if (player.buffs && player.buffs.hasteStage2RemainSec !== undefined) {
    const s2Rem = Math.max(0, Number(player.buffs.hasteStage2RemainSec) || 0);
    const rawS2Id =
      typeof player.buffs?.hasteStage2ItemId === 'string'
        ? player.buffs.hasteStage2ItemId.trim()
        : '';
    if (s2Rem > 0 && rawS2Id && canUseHasteItem(clsId, rawS2Id)) {
      stage2ItemId = rawS2Id;
      stage2UntilMs = refNow + Math.round(s2Rem * 1000);
    }
  } else if (
    typeof rawStored?.stage2ItemId === 'string' &&
    canUseHasteItem(clsId, rawStored.stage2ItemId) &&
    Number(rawStored?.stage2UntilMs) > refNow
  ) {
    stage2ItemId = rawStored.stage2ItemId.trim();
    stage2UntilMs = Math.floor(Number(rawStored.stage2UntilMs));
  }

  let activeFormId = null;
  let formUntilMs = 0;
  if (player.buffs && player.buffs.tacticalFormRemainSec !== undefined) {
    const fRem = Math.max(0, Number(player.buffs.tacticalFormRemainSec) || 0);
    const rawFormId =
      typeof player.buffs?.tacticalFormId === 'string'
        ? player.buffs.tacticalFormId.trim()
        : '';
    if (fRem > 0 && isValidTacticalFormId(rawFormId)) {
      activeFormId = rawFormId;
      formUntilMs = refNow + Math.round(fRem * 1000);
    }
  } else if (
    isValidTacticalFormId(rawStored?.activeFormId) &&
    Number(rawStored?.formUntilMs) > refNow
  ) {
    activeFormId = rawStored.activeFormId.trim();
    formUntilMs = Math.floor(Number(rawStored.formUntilMs));
  }

  const preferredFormId = normalizePreferredFormId(
    player.autoSettings?.preferredFormId ?? rawStored?.preferredFormId
  );

  return {
    stage1UntilMs,
    stage2ItemId,
    stage2UntilMs,
    activeFormId,
    formUntilMs,
    preferredFormId
  };
}
