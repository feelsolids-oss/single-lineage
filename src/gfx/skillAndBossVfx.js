/* ==========================================================================
   skillAndBossVfx.js - 18종 전 직업 스킬(비전 각인서 궁극기 4종) & 6보스 예고 장판·폭발 VFX
   - DOM / 네트워크 의존 0건 (순수 ESM, 브라우저 Canvas 2D & Vitest 헤드리스 공용)
   - 모든 색상은 VALTRA_PALETTE_32 토큰만 참조하여 다크 판타지 톤 일관성 유지
   - OLED 절전(powerSave) 활성 시 드로우 연산 0건 즉시 생략
   - bossPattern.js의 circle / line / cone 실제 피격 기하 경계와 1:1 정합 유지
   ========================================================================== */

import { VALTRA_PALETTE_BY_KEY } from '../ui/palette.js';

const RGB_BY_KEY = Object.freeze(
  Object.fromEntries(
    Object.entries(VALTRA_PALETTE_BY_KEY).map(([key, hex]) => {
      const clean = String(hex || '#000000').replace('#', '');
      const n = Number.parseInt(clean, 16) || 0;
      return [key, Object.freeze([(n >> 16) & 255, (n >> 8) & 255, n & 255])];
    })
  )
);

export function vfxRgba(paletteKey, alpha = 1) {
  const rgb = RGB_BY_KEY[paletteKey] || RGB_BY_KEY.abyss_void;
  const a = Math.max(0, Math.min(1, Number(alpha) || 0));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Number(a.toFixed(4))})`;
}

export const ULTIMATE_SKILL_IDS = Object.freeze([
  'ironwall_roar',
  'spirit_pierce_arrow',
  'holy_light_judgment',
  'abyss_fang'
]);

const ULTIMATE_SET = new Set(ULTIMATE_SKILL_IDS);

export const SKILL_VFX_PROFILES = Object.freeze({
  // 1) 철갑기사 (knight - 3종)
  shock_stun: Object.freeze({
    skillId: 'shock_stun',
    classId: 'knight',
    isUltimate: false,
    archetype: 'guillotine_slam',
    primaryKey: 'gold_legend',
    secondaryKey: 'steel_gleam',
    coreKey: 'holy_ivory',
    accentKey: 'flame_amber',
    durationSec: 0.48,
    hasPillar: true,
    hasRuneSeal: true
  }),
  counter_stance: Object.freeze({
    skillId: 'counter_stance',
    classId: 'knight',
    isUltimate: false,
    archetype: 'bastion_guard',
    primaryKey: 'steel_gleam',
    secondaryKey: 'gold_legend',
    coreKey: 'holy_ivory',
    accentKey: 'steel_blade',
    durationSec: 0.46,
    hasPillar: false,
    hasRuneSeal: true,
    sustainBuffField: 'counterStanceRemainSec'
  }),
  ironwall_roar: Object.freeze({
    skillId: 'ironwall_roar',
    classId: 'knight',
    isUltimate: true,
    archetype: 'ult_ironwall_roar',
    primaryKey: 'gold_legend',
    secondaryKey: 'flame_amber',
    coreKey: 'holy_ivory',
    accentKey: 'steel_gleam',
    durationSec: 0.72,
    hasPillar: true,
    hasRuneSeal: true,
    sustainBuffField: 'ironwallRoarRemainSec'
  }),

  // 2) 숲의 엘프 (elf - 5종)
  triple_arrow: Object.freeze({
    skillId: 'triple_arrow',
    classId: 'elf',
    isUltimate: false,
    archetype: 'wind_volley',
    primaryKey: 'venom_emerald',
    secondaryKey: 'flora_fern',
    coreKey: 'holy_ivory',
    accentKey: 'gold_legend',
    durationSec: 0.34,
    hasPillar: false,
    hasRuneSeal: false,
    projectileKind: 'triple_arrow'
  }),
  gale_bow: Object.freeze({
    skillId: 'gale_bow',
    classId: 'elf',
    isUltimate: false,
    archetype: 'gale_vortex',
    primaryKey: 'venom_emerald',
    secondaryKey: 'arcane_azure',
    coreKey: 'holy_ivory',
    accentKey: 'flora_fern',
    durationSec: 0.48,
    hasPillar: false,
    hasRuneSeal: true,
    sustainBuffField: 'galeBowRemainSec'
  }),
  soul_convert: Object.freeze({
    skillId: 'soul_convert',
    classId: 'elf',
    isUltimate: false,
    archetype: 'soul_transmute',
    primaryKey: 'arcane_azure',
    secondaryKey: 'blood_scarlet',
    coreKey: 'holy_ivory',
    accentKey: 'venom_emerald',
    durationSec: 0.54,
    hasPillar: true,
    hasRuneSeal: true
  }),
  bind_arrow: Object.freeze({
    skillId: 'bind_arrow',
    classId: 'elf',
    isUltimate: false,
    archetype: 'thorn_snare',
    primaryKey: 'venom_emerald',
    secondaryKey: 'flora_pine',
    coreKey: 'gold_legend',
    accentKey: 'holy_ivory',
    durationSec: 0.58,
    hasPillar: false,
    hasRuneSeal: true,
    projectileKind: 'bind_arrow'
  }),
  spirit_pierce_arrow: Object.freeze({
    skillId: 'spirit_pierce_arrow',
    classId: 'elf',
    isUltimate: true,
    archetype: 'ult_spirit_pierce',
    primaryKey: 'venom_emerald',
    secondaryKey: 'gold_legend',
    coreKey: 'holy_ivory',
    accentKey: 'arcane_azure',
    durationSec: 0.62,
    hasPillar: false,
    hasRuneSeal: true,
    projectileKind: 'spirit_pierce_arrow'
  }),

  // 3) 흑마법사 (wizard - 7종)
  mana_bolt: Object.freeze({
    skillId: 'mana_bolt',
    classId: 'wizard',
    isUltimate: false,
    archetype: 'arcane_spear_bolt',
    primaryKey: 'arcane_azure',
    secondaryKey: 'arcane_violet',
    coreKey: 'holy_ivory',
    accentKey: 'cloth_indigo',
    durationSec: 0.3,
    hasPillar: false,
    hasRuneSeal: false,
    projectileKind: 'mana_bolt'
  }),
  single_heal: Object.freeze({
    skillId: 'single_heal',
    classId: 'wizard',
    isUltimate: false,
    archetype: 'grace_pillar',
    primaryKey: 'venom_emerald',
    secondaryKey: 'gold_legend',
    coreKey: 'holy_ivory',
    accentKey: 'flora_fern',
    durationSec: 0.5,
    hasPillar: true,
    hasRuneSeal: true
  }),
  mana_shield: Object.freeze({
    skillId: 'mana_shield',
    classId: 'wizard',
    isUltimate: false,
    archetype: 'arcane_aegis_dome',
    primaryKey: 'arcane_azure',
    secondaryKey: 'arcane_violet',
    coreKey: 'holy_ivory',
    accentKey: 'gold_legend',
    durationSec: 0.5,
    hasPillar: false,
    hasRuneSeal: true,
    sustainBuffField: 'manaShieldRemainSec'
  }),
  mana_drain: Object.freeze({
    skillId: 'mana_drain',
    classId: 'wizard',
    isUltimate: false,
    archetype: 'arcane_siphon',
    primaryKey: 'arcane_violet',
    secondaryKey: 'arcane_azure',
    coreKey: 'holy_ivory',
    accentKey: 'cloth_indigo',
    durationSec: 0.52,
    hasPillar: false,
    hasRuneSeal: true
  }),
  mass_heal: Object.freeze({
    skillId: 'mass_heal',
    classId: 'wizard',
    isUltimate: false,
    archetype: 'sanctuary_benediction',
    primaryKey: 'venom_emerald',
    secondaryKey: 'gold_legend',
    coreKey: 'holy_ivory',
    accentKey: 'arcane_azure',
    durationSec: 0.64,
    hasPillar: true,
    hasRuneSeal: true
  }),
  meteor_strike: Object.freeze({
    skillId: 'meteor_strike',
    classId: 'wizard',
    isUltimate: false,
    archetype: 'cataclysm_meteor',
    primaryKey: 'flame_ember',
    secondaryKey: 'flame_amber',
    coreKey: 'holy_ivory',
    accentKey: 'blood_crimson',
    durationSec: 0.66,
    hasPillar: true,
    hasRuneSeal: true
  }),
  holy_light_judgment: Object.freeze({
    skillId: 'holy_light_judgment',
    classId: 'wizard',
    isUltimate: true,
    archetype: 'ult_holy_judgment',
    primaryKey: 'gold_legend',
    secondaryKey: 'arcane_azure',
    coreKey: 'holy_ivory',
    accentKey: 'flame_amber',
    durationSec: 0.76,
    hasPillar: true,
    hasRuneSeal: true
  }),

  // 4) 그림자 암살자 (dark - 3종)
  shadow_strike: Object.freeze({
    skillId: 'shadow_strike',
    classId: 'dark',
    isUltimate: false,
    archetype: 'shadow_rift_execution',
    primaryKey: 'arcane_violet',
    secondaryKey: 'blood_scarlet',
    coreKey: 'holy_ivory',
    accentKey: 'shadow_obsidian',
    durationSec: 0.46,
    hasPillar: false,
    hasRuneSeal: true
  }),
  shadow_evasion: Object.freeze({
    skillId: 'shadow_evasion',
    classId: 'dark',
    isUltimate: false,
    archetype: 'umbral_mirage',
    primaryKey: 'arcane_violet',
    secondaryKey: 'cloth_indigo',
    coreKey: 'steel_gleam',
    accentKey: 'shadow_obsidian',
    durationSec: 0.48,
    hasPillar: false,
    hasRuneSeal: true,
    sustainBuffField: 'shadowEvasionRemainSec'
  }),
  abyss_fang: Object.freeze({
    skillId: 'abyss_fang',
    classId: 'dark',
    isUltimate: true,
    archetype: 'ult_abyss_fang',
    primaryKey: 'blood_scarlet',
    secondaryKey: 'arcane_violet',
    coreKey: 'holy_ivory',
    accentKey: 'blood_crimson',
    durationSec: 0.7,
    hasPillar: true,
    hasRuneSeal: true,
    sustainBuffField: 'abyssFangRemainSec'
  })
});

export const ALL_18_SKILL_IDS = Object.freeze(Object.keys(SKILL_VFX_PROFILES));

export function isUltimateSkillId(skillId) {
  return ULTIMATE_SET.has(String(skillId || '').trim().toLowerCase());
}

export function resolveSkillVfxProfile(skillId) {
  const key = String(skillId || '').trim().toLowerCase();
  return SKILL_VFX_PROFILES[key] || null;
}

/* ==========================================================================
   보스 6종 · 12개 특수 패턴 다크 판타지 테마 매핑
   ========================================================================== */

export const BOSS_TELEGRAPH_THEMES = Object.freeze({
  ember_crypt: Object.freeze({
    themeId: 'ember_crypt',
    label: '잿불 강령 화염진',
    fillKey: 'flame_ember',
    chargeKey: 'blood_scarlet',
    borderKey: 'flame_amber',
    imminentKey: 'holy_ivory',
    runeKey: 'gold_legend',
    crackKey: 'blood_crimson',
    coreKey: 'holy_ivory',
    runeCount: 6,
    hasFissures: true,
    hasPillarBurst: true
  }),
  ossuary_bone: Object.freeze({
    themeId: 'ossuary_bone',
    label: '납골당 백골 파쇄진',
    fillKey: 'shadow_crypt',
    chargeKey: 'arcane_violet',
    borderKey: 'bone_parchment',
    imminentKey: 'holy_ivory',
    runeKey: 'bone_parchment',
    crackKey: 'blood_scarlet',
    coreKey: 'holy_ivory',
    runeCount: 6,
    hasFissures: true,
    hasPillarBurst: true
  }),
  abyssal_void: Object.freeze({
    themeId: 'abyssal_void',
    label: '심연 공허 붕괴진',
    fillKey: 'cloth_indigo',
    chargeKey: 'arcane_violet',
    borderKey: 'blood_scarlet',
    imminentKey: 'holy_ivory',
    runeKey: 'arcane_violet',
    crackKey: 'blood_crimson',
    coreKey: 'holy_ivory',
    runeCount: 8,
    hasFissures: true,
    hasPillarBurst: true
  }),
  sanctuary_archon: Object.freeze({
    themeId: 'sanctuary_archon',
    label: '성물 심판 성광진',
    fillKey: 'gold_antique',
    chargeKey: 'gold_legend',
    borderKey: 'arcane_azure',
    imminentKey: 'holy_ivory',
    runeKey: 'gold_legend',
    crackKey: 'arcane_azure',
    coreKey: 'holy_ivory',
    runeCount: 8,
    hasFissures: false,
    hasPillarBurst: true
  }),
  draconic_flame: Object.freeze({
    themeId: 'draconic_flame',
    label: '검은 비늘 화염 파쇄진',
    fillKey: 'flame_ember',
    chargeKey: 'flame_amber',
    borderKey: 'gold_legend',
    imminentKey: 'holy_ivory',
    runeKey: 'flame_amber',
    crackKey: 'blood_crimson',
    coreKey: 'holy_ivory',
    runeCount: 6,
    hasFissures: true,
    hasPillarBurst: true
  }),
  archwyrm_volcanic: Object.freeze({
    themeId: 'archwyrm_volcanic',
    label: '고룡 업화 화산 분화진',
    fillKey: 'blood_crimson',
    chargeKey: 'flame_ember',
    borderKey: 'gold_legend',
    imminentKey: 'holy_ivory',
    runeKey: 'gold_legend',
    crackKey: 'flame_amber',
    coreKey: 'holy_ivory',
    runeCount: 8,
    hasFissures: true,
    hasPillarBurst: true
  }),
  crimson_dread: Object.freeze({
    themeId: 'crimson_dread',
    label: '심연 위협 예고진',
    fillKey: 'blood_crimson',
    chargeKey: 'blood_scarlet',
    borderKey: 'flame_amber',
    imminentKey: 'gold_legend',
    runeKey: 'gold_legend',
    crackKey: 'blood_crimson',
    coreKey: 'holy_ivory',
    runeCount: 6,
    hasFissures: false,
    hasPillarBurst: true
  })
});

const PATTERN_TO_BOSS_THEME = Object.freeze({
  ember_tomb_nova: 'ember_crypt',
  hellfire_ash_lance: 'ember_crypt',
  ember_tomb_cataclysm: 'ember_crypt',
  morga_ossuary_quake: 'ossuary_bone',
  morga_bone_cleave: 'ossuary_bone',
  morga_death_domain: 'ossuary_bone',
  valkar_abyssal_nova: 'abyssal_void',
  valkar_void_piercer: 'abyssal_void',
  valkar_doom_tempest: 'abyssal_void',
  archon_sanctuary_pulse: 'sanctuary_archon',
  archon_relic_lance: 'sanctuary_archon',
  archon_judgment_domain: 'sanctuary_archon',
  kargon_flame_breath: 'draconic_flame',
  kargon_crag_shockwave: 'draconic_flame',
  kargon_eruption_roar: 'draconic_flame',
  velkor_inferno_breath: 'archwyrm_volcanic',
  velkor_volcanic_eruption: 'archwyrm_volcanic',
  velkor_cataclysm_roar: 'archwyrm_volcanic'
});

const BOSS_ID_TO_THEME = Object.freeze({
  ember_tomb_lord: 'ember_crypt',
  ossuary_warden_morga: 'ossuary_bone',
  abyss_lord_valkar: 'abyssal_void',
  sanctuary_relic_warden: 'sanctuary_archon',
  black_scale_overlord: 'draconic_flame',
  ashen_archwyrm_velkor: 'archwyrm_volcanic'
});

export function resolveBossTelegraphTheme(telegraphOrBurst = {}) {
  if (!telegraphOrBurst || typeof telegraphOrBurst !== 'object') {
    return BOSS_TELEGRAPH_THEMES.crimson_dread;
  }
  const patId = String(telegraphOrBurst.patternId || '').trim();
  if (patId && PATTERN_TO_BOSS_THEME[patId]) {
    return BOSS_TELEGRAPH_THEMES[PATTERN_TO_BOSS_THEME[patId]];
  }
  const bossId = String(telegraphOrBurst.bossId || '').trim();
  if (bossId && BOSS_ID_TO_THEME[bossId]) {
    return BOSS_TELEGRAPH_THEMES[BOSS_ID_TO_THEME[bossId]];
  }
  const fxStyle = String(telegraphOrBurst.fxStyle || '').trim();
  if (fxStyle === 'volcanic_eruption') {
    return BOSS_TELEGRAPH_THEMES.archwyrm_volcanic;
  }
  if (fxStyle === 'flame_breath') {
    return Number(telegraphOrBurst.width) >= 2.6
      ? BOSS_TELEGRAPH_THEMES.archwyrm_volcanic
      : BOSS_TELEGRAPH_THEMES.draconic_flame;
  }
  return BOSS_TELEGRAPH_THEMES.crimson_dread;
}

/* ==========================================================================
   공통 다크 판타지 도형 헬퍼 (정수 스냅 & 헤드리스 안전 폴백)
   ========================================================================== */

function drawRuneDiamond(ctx, cx, cy, sizePx, outerHex, coreHex) {
  if (typeof ctx.fillRect !== 'function') return;
  const x = Math.round(cx);
  const y = Math.round(cy);
  const s = Math.max(2, Math.round(sizePx));
  ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
  ctx.fillRect(x - s - 1, y - s - 1, s * 2 + 2, s * 2 + 2);
  ctx.fillStyle = outerHex;
  ctx.fillRect(x - s, y - s, s * 2, s * 2);
  ctx.fillStyle = coreHex;
  const cs = Math.max(1, Math.floor(s * 0.5));
  ctx.fillRect(x - cs, y - cs, cs * 2, cs * 2);
}

function drawStarFlare(ctx, cx, cy, armPx, outerHex, coreHex) {
  if (typeof ctx.fillRect !== 'function') return;
  const x = Math.round(cx);
  const y = Math.round(cy);
  const arm = Math.max(3, Math.round(armPx));
  ctx.fillStyle = outerHex;
  ctx.fillRect(x - arm, y - 1, arm * 2 + 1, 3);
  ctx.fillRect(x - 1, y - arm, 3, arm * 2 + 1);
  ctx.fillStyle = coreHex;
  const inner = Math.max(2, Math.round(arm * 0.65));
  ctx.fillRect(x - inner, y, inner * 2 + 1, 1);
  ctx.fillRect(x, y - inner, 1, inner * 2 + 1);
  ctx.fillRect(x - 2, y - 2, 5, 5);
}

function drawVerticalPillar(ctx, sx, sy, outerWidth, height, primaryKey, secondaryKey, coreKey, alpha = 0.72) {
  const snapX = Math.round(sx);
  const snapY = Math.round(sy);
  const wOuter = Math.max(6, Math.round(outerWidth));
  const wCore = Math.max(2, Math.round(wOuter * 0.38));
  const h = Math.max(16, Math.round(height));

  if (typeof ctx.createLinearGradient === 'function' && typeof ctx.fillRect === 'function') {
    const outerGrad = ctx.createLinearGradient(snapX, snapY, snapX, snapY - h);
    outerGrad.addColorStop(0, vfxRgba(primaryKey, alpha));
    outerGrad.addColorStop(0.55, vfxRgba(secondaryKey, alpha * 0.52));
    outerGrad.addColorStop(1, vfxRgba(primaryKey, 0));
    ctx.fillStyle = outerGrad;
    ctx.fillRect(Math.round(snapX - wOuter * 0.5), snapY - h, wOuter, h);

    const coreH = Math.round(h * 0.92);
    const coreGrad = ctx.createLinearGradient(snapX, snapY, snapX, snapY - coreH);
    coreGrad.addColorStop(0, vfxRgba(coreKey, Math.min(1, alpha * 1.25)));
    coreGrad.addColorStop(0.6, vfxRgba(primaryKey, alpha * 0.65));
    coreGrad.addColorStop(1, vfxRgba(coreKey, 0));
    ctx.fillStyle = coreGrad;
    ctx.fillRect(Math.round(snapX - wCore * 0.5), snapY - coreH, wCore, coreH);
  } else if (typeof ctx.fillRect === 'function') {
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha * 0.65));
    ctx.fillStyle = VALTRA_PALETTE_BY_KEY[primaryKey];
    ctx.fillRect(Math.round(snapX - wOuter * 0.5), snapY - h, wOuter, h);
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.fillStyle = VALTRA_PALETTE_BY_KEY[coreKey];
    ctx.fillRect(Math.round(snapX - wCore * 0.5), snapY - Math.round(h * 0.9), wCore, Math.round(h * 0.9));
  }
}

function drawIsoPolygonRing(ctx, cx, cy, rx, ry, sides, rotationRad = 0) {
  if (typeof ctx.beginPath !== 'function' || typeof ctx.moveTo !== 'function' || typeof ctx.lineTo !== 'function') {
    return false;
  }
  ctx.beginPath();
  for (let i = 0; i <= sides; i += 1) {
    const ang = rotationRad + (i / sides) * Math.PI * 2;
    const px = cx + Math.cos(ang) * rx;
    const py = cy + Math.sin(ang) * ry;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath?.();
  return true;
}

/* ==========================================================================
   1. 보스 예고 장판 (Telegraph: circle / line / cone) 고밀도 다크 판타지 렌더링
   ========================================================================== */

export function drawBossTelegraphDarkFantasy(ctx, tg, helpers = {}, options = {}) {
  if (!ctx || !tg || options.powerSave) {
    return { drawn: false, themeId: 'none', skippedByPowerSave: Boolean(options.powerSave) };
  }

  const {
    worldToScreen,
    traceWorldPolygon,
    buildLinePolygon,
    buildConePolygon,
    tileW = 84,
    tileH = 42
  } = helpers;

  if (typeof worldToScreen !== 'function') {
    return { drawn: false, themeId: 'none', skippedByPowerSave: false };
  }

  const theme = resolveBossTelegraphTheme(tg);
  const worldTime = Number(options.worldTime) || 0;
  const progress = Math.max(0, Math.min(1, Number(tg.progress) || 0));
  const imminent = progress >= 0.82;
  const pulse = 0.5 + 0.5 * Math.sin(worldTime * (imminent ? 18 : 7.5));

  const borderKey = imminent ? theme.imminentKey : theme.borderKey;
  const borderWidth = imminent ? 2.8 : 2.2;
  const baseFillAlpha = 0.14 + progress * 0.08;
  const chargeFillAlpha = 0.22 + progress * 0.34;
  const chargeStrokeAlpha = 0.48 + progress * 0.45;

  ctx.save?.();

  if (tg.shape === 'line' && typeof traceWorldPolygon === 'function' && typeof buildLinePolygon === 'function') {
    const ux = Number(tg.dirX ?? 1);
    const uy = Number(tg.dirY ?? 0);
    const px = -uy;
    const py = ux;
    const halfW = Math.max(0.2, Number(tg.width || 1.6) * 0.5);
    const len = Math.max(0.4, Number(tg.length || 4.0));

    // 1) 바닥 기본 예고 영역
    traceWorldPolygon(ctx, buildLinePolygon(tg.x, tg.y, ux, uy, halfW, len));
    ctx.fillStyle = vfxRgba(theme.fillKey, baseFillAlpha);
    ctx.fill?.();

    // 2) 외곽 다크 콘트라스트 테두리 (시인성 극대화)
    ctx.strokeStyle = vfxRgba('abyss_void', 0.72);
    ctx.lineWidth = borderWidth + 2.2;
    ctx.stroke?.();

    // 3) 진행도 차오르는 에너지 충전 레일
    if (progress > 0.01) {
      const chargeLen = Math.max(0.08, len * progress);
      traceWorldPolygon(ctx, buildLinePolygon(tg.x, tg.y, ux, uy, halfW, chargeLen));
      ctx.fillStyle = vfxRgba(theme.chargeKey, chargeFillAlpha);
      ctx.fill?.();
      ctx.strokeStyle = vfxRgba(theme.runeKey, chargeStrokeAlpha);
      ctx.lineWidth = 1.8;
      ctx.stroke?.();

      // 중앙 코어 에너지 도관선
      traceWorldPolygon(ctx, buildLinePolygon(tg.x, tg.y, ux, uy, halfW * 0.28, chargeLen));
      ctx.fillStyle = vfxRgba(theme.coreKey, 0.16 + progress * 0.28);
      ctx.fill?.();
    }

    // 4) 진행 방향 셰브론(Chevron) 화살표 문양 (직선 브레스/창격/광선 방향 즉시 인지)
    if (typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
      const chevronCount = Math.max(2, Math.min(5, Math.floor(len / 1.45)));
      const flowShift = (worldTime * 1.8) % 1;
      ctx.strokeStyle = vfxRgba(imminent ? theme.coreKey : theme.runeKey, 0.42 + progress * 0.42);
      ctx.lineWidth = 1.8;
      for (let c = 0; c < chevronCount; c += 1) {
        const frac = ((c + flowShift) / chevronCount) * 0.88 + 0.06;
        const tipDist = len * frac;
        const wingBack = Math.max(0.28, halfW * 0.55);
        const wingSpan = halfW * 0.66;
        const pLeft = worldToScreen(
          tg.x + ux * (tipDist - wingBack) + px * wingSpan,
          tg.y + uy * (tipDist - wingBack) + py * wingSpan
        );
        const pTip = worldToScreen(tg.x + ux * tipDist, tg.y + uy * tipDist);
        const pRight = worldToScreen(
          tg.x + ux * (tipDist - wingBack) - px * wingSpan,
          tg.y + uy * (tipDist - wingBack) - py * wingSpan
        );
        ctx.beginPath();
        ctx.moveTo(pLeft.sx, pLeft.sy);
        ctx.lineTo(pTip.sx, pTip.sy);
        ctx.lineTo(pRight.sx, pRight.sy);
        ctx.stroke?.();
      }
    }

    // 5) 발원점(보스 아가리/창끝) 응축 코어 플레어
    const originPos = worldToScreen(tg.x, tg.y);
    drawStarFlare(
      ctx,
      originPos.sx,
      originPos.sy - 6,
      Math.round(5 + progress * 6 + pulse * 2),
      VALTRA_PALETTE_BY_KEY[theme.runeKey],
      VALTRA_PALETTE_BY_KEY[theme.coreKey]
    );

    // 6) 정확한 히트박스 외곽 경계선 (임박 시 점멸 강조)
    traceWorldPolygon(ctx, buildLinePolygon(tg.x, tg.y, ux, uy, halfW, len));
    ctx.strokeStyle = vfxRgba(borderKey, imminent ? 0.85 + pulse * 0.15 : 0.88);
    ctx.lineWidth = borderWidth;
    ctx.stroke?.();
  } else if (tg.shape === 'cone' && typeof traceWorldPolygon === 'function' && typeof buildConePolygon === 'function') {
    const baseAng = Number.isFinite(tg.angleRad)
      ? tg.angleRad
      : Math.atan2(Number(tg.dirY || 0), Number(tg.dirX ?? 1));
    const radius = Math.max(0.4, Number(tg.radius ?? tg.length ?? 4.0));
    const angleDeg = Math.max(10, Math.min(360, Number(tg.angleDeg ?? 75)));
    const halfRad = (angleDeg * Math.PI) / 360;

    traceWorldPolygon(ctx, buildConePolygon(tg.x, tg.y, baseAng, halfRad, radius));
    ctx.fillStyle = vfxRgba(theme.fillKey, baseFillAlpha);
    ctx.fill?.();

    ctx.strokeStyle = vfxRgba('abyss_void', 0.7);
    ctx.lineWidth = borderWidth + 2;
    ctx.stroke?.();

    if (progress > 0.01) {
      traceWorldPolygon(ctx, buildConePolygon(tg.x, tg.y, baseAng, halfRad, Math.max(0.08, radius * progress)));
      ctx.fillStyle = vfxRgba(theme.chargeKey, chargeFillAlpha);
      ctx.fill?.();
      ctx.strokeStyle = vfxRgba(theme.runeKey, chargeStrokeAlpha);
      ctx.lineWidth = 1.6;
      ctx.stroke?.();
    }

    // 부채꼴 내부 방사형 충격 리브 3줄
    if (typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
      const oScr = worldToScreen(tg.x, tg.y);
      ctx.strokeStyle = vfxRgba(theme.runeKey, 0.35 + progress * 0.35);
      ctx.lineWidth = 1.3;
      for (const ratio of [-0.55, 0, 0.55]) {
        const rayAng = baseAng + halfRad * ratio;
        const endScr = worldToScreen(tg.x + Math.cos(rayAng) * radius, tg.y + Math.sin(rayAng) * radius);
        ctx.beginPath();
        ctx.moveTo(oScr.sx, oScr.sy);
        ctx.lineTo(endScr.sx, endScr.sy);
        ctx.stroke?.();
      }
    }

    traceWorldPolygon(ctx, buildConePolygon(tg.x, tg.y, baseAng, halfRad, radius));
    ctx.strokeStyle = vfxRgba(borderKey, imminent ? 0.85 + pulse * 0.15 : 0.88);
    ctx.lineWidth = borderWidth;
    ctx.stroke?.();
  } else {
    // circle (단일 원형 또는 벨코르 3분화구 다중 원형 zones)
    const circleZones =
      Array.isArray(tg.zones) && tg.zones.length > 0
        ? tg.zones
        : [{ x: tg.x, y: tg.y, radius: tg.radius }];

    // 다중 분화구(벨코르 화산 폭발 등)일 경우 분화구 간 용암 지맥 연결선 먼저 드로우
    if (circleZones.length > 1 && typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
      const centerScr = worldToScreen(Number(circleZones[0].x ?? tg.x), Number(circleZones[0].y ?? tg.y));
      ctx.strokeStyle = vfxRgba(theme.crackKey, 0.38 + progress * 0.45);
      ctx.lineWidth = 2.0;
      for (let zi = 1; zi < circleZones.length; zi += 1) {
        const satScr = worldToScreen(Number(circleZones[zi].x ?? tg.x), Number(circleZones[zi].y ?? tg.y));
        ctx.beginPath();
        ctx.moveTo(centerScr.sx, centerScr.sy);
        ctx.lineTo(satScr.sx, satScr.sy);
        ctx.stroke?.();
      }
    }

    for (let zi = 0; zi < circleZones.length; zi += 1) {
      const z = circleZones[zi];
      const { sx, sy } = worldToScreen(Number(z.x ?? tg.x), Number(z.y ?? tg.y));
      const rTiles = Math.max(0.4, Number(z.radius ?? tg.radius ?? 2.5));
      const rx = rTiles * (tileW * 0.5) * Math.SQRT2;
      const ry = rTiles * (tileH * 0.5) * Math.SQRT2;

      if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
        // 1) 바닥 기본 마법진 채움
        ctx.fillStyle = vfxRgba(theme.fillKey, baseFillAlpha);
        ctx.beginPath();
        ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill?.();

        // 2) 외곽 심연 테두리
        ctx.strokeStyle = vfxRgba('abyss_void', 0.72);
        ctx.lineWidth = borderWidth + 2.2;
        ctx.beginPath();
        ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke?.();

        // 3) 내부 룬 기하 다각형(6각/8각 마법진) & 지각 균열선
        const rot = worldTime * (theme.themeId === 'abyssal_void' ? -0.9 : 0.75) + zi * 0.5;
        ctx.strokeStyle = vfxRgba(theme.runeKey, 0.28 + progress * 0.36);
        ctx.lineWidth = 1.35;
        if (drawIsoPolygonRing(ctx, sx, sy, rx * 0.74, ry * 0.74, theme.runeCount, rot)) {
          ctx.stroke?.();
        }

        if (theme.hasFissures && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
          const crackCount = Math.min(6, theme.runeCount);
          ctx.strokeStyle = vfxRgba(theme.crackKey, 0.26 + progress * 0.44);
          ctx.lineWidth = 1.4;
          for (let ci = 0; ci < crackCount; ci += 1) {
            const cAng = (ci / crackCount) * Math.PI * 2 + zi * 0.4;
            const midAng = cAng + 0.14;
            const rMid = 0.48 + (ci % 2) * 0.12;
            const rEnd = 0.88;
            ctx.beginPath();
            ctx.moveTo(sx + Math.cos(cAng) * rx * 0.14, sy + Math.sin(cAng) * ry * 0.14);
            ctx.lineTo(sx + Math.cos(midAng) * rx * rMid, sy + Math.sin(midAng) * ry * rMid);
            ctx.lineTo(sx + Math.cos(cAng) * rx * rEnd, sy + Math.sin(cAng) * ry * rEnd);
            ctx.stroke?.();
          }
        }

        // 4) 진행도 확장 차징 코어 타원
        if (progress > 0.01) {
          ctx.fillStyle = vfxRgba(theme.chargeKey, chargeFillAlpha);
          ctx.strokeStyle = vfxRgba(theme.runeKey, chargeStrokeAlpha);
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.ellipse(
            sx,
            sy,
            Math.max(2, rx * progress),
            Math.max(1, ry * progress),
            0,
            0,
            Math.PI * 2
          );
          ctx.fill?.();
          ctx.stroke?.();
        }

        // 5) 둘레 회전 룬 인장 노드 & 중심 코어 점화점
        const runeHex = VALTRA_PALETTE_BY_KEY[theme.runeKey];
        const coreHex = VALTRA_PALETTE_BY_KEY[theme.coreKey];
        const nodeStep = theme.runeCount >= 8 ? 2 : 1;
        for (let ri = 0; ri < theme.runeCount; ri += nodeStep) {
          const rAng = rot + (ri / theme.runeCount) * Math.PI * 2;
          drawRuneDiamond(
            ctx,
            sx + Math.cos(rAng) * rx * 0.96,
            sy + Math.sin(rAng) * ry * 0.96,
            imminent ? 3 : 2,
            runeHex,
            coreHex
          );
        }
        if (imminent) {
          drawStarFlare(ctx, sx, sy, 6 + pulse * 3, runeHex, coreHex);
        }

        // 6) 정확한 히트박스 외곽 경계선
        ctx.strokeStyle = vfxRgba(borderKey, imminent ? 0.86 + pulse * 0.14 : 0.88);
        ctx.lineWidth = borderWidth;
        ctx.beginPath();
        ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke?.();
      }
    }
  }

  ctx.restore?.();
  return { drawn: true, themeId: theme.themeId, imminent };
}

/* ==========================================================================
   2. 보스 패턴 발동 폭발·브레스·광선 (boss_pattern_burst) 다크 판타지 연출
   ========================================================================== */

export function drawBossPatternBurstDarkFantasy(ctx, ef, helpers = {}, options = {}) {
  if (!ctx || !ef || options.powerSave) {
    return { drawn: false, themeId: 'none', skippedByPowerSave: Boolean(options.powerSave) };
  }
  const {
    worldToScreen,
    traceWorldPolygon,
    buildLinePolygon,
    buildConePolygon,
    tileW = 84,
    tileH = 42
  } = helpers;
  if (typeof worldToScreen !== 'function') {
    return { drawn: false, themeId: 'none', skippedByPowerSave: false };
  }

  const theme = resolveBossTelegraphTheme(ef);
  const maxLife = Math.max(0.05, Number(ef.maxLife) || 0.44);
  const life = Math.max(0, Number(ef.life) || 0);
  const t = Math.max(0, Math.min(1, 1 - life / maxLife));
  const fade = Math.max(0, 1 - t);

  ctx.save?.();

  if (ef.shape === 'line' && typeof traceWorldPolygon === 'function' && typeof buildLinePolygon === 'function') {
    const ux = Number(ef.dirX ?? 1);
    const uy = Number(ef.dirY ?? 0);
    const px = -uy;
    const py = ux;
    const halfW = Math.max(0.2, Number(ef.width || 1.6) * 0.5);
    const len = Math.max(0.4, Number(ef.length || 4.0));

    // 1) 외곽 열기·충격 그을음 경계
    traceWorldPolygon(ctx, buildLinePolygon(ef.x, ef.y, ux, uy, halfW * (1.0 + t * 0.14), len));
    ctx.fillStyle = vfxRgba(theme.fillKey, 0.34 * fade);
    ctx.fill?.();
    ctx.strokeStyle = vfxRgba(theme.runeKey, 0.92 * fade);
    ctx.lineWidth = 3.0;
    ctx.stroke?.();

    // 2) 중단 고밀도 화염류 / 공허 광선 / 성광 창격 본체
    traceWorldPolygon(ctx, buildLinePolygon(ef.x, ef.y, ux, uy, halfW * 0.68, len));
    ctx.fillStyle = vfxRgba(theme.chargeKey, 0.58 * fade);
    ctx.fill?.();

    // 3) 중심 백열 코어 줄기 (holy_ivory)
    traceWorldPolygon(ctx, buildLinePolygon(ef.x, ef.y, ux, uy, Math.max(0.12, halfW * (0.34 - t * 0.14)), len));
    ctx.fillStyle = vfxRgba(theme.coreKey, 0.78 * fade);
    ctx.fill?.();

    // 4) 직선 경로 충격 링 & 화염 분화 노드 4단
    for (let s = 1; s <= 4; s += 1) {
      const frac = s / 4.2;
      const nodePos = worldToScreen(
        ef.x + ux * len * frac + px * ((s % 2 === 0 ? 1 : -1) * halfW * 0.16 * t),
        ef.y + uy * len * frac + py * ((s % 2 === 0 ? 1 : -1) * halfW * 0.16 * t)
      );
      if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
        const ringRx = Math.max(8, Math.round(halfW * tileW * 0.48 * (0.65 + t * 0.55)));
        ctx.strokeStyle = vfxRgba(theme.coreKey, 0.66 * fade);
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.ellipse(nodePos.sx, nodePos.sy - 8, ringRx, Math.round(ringRx * 0.5), 0, 0, Math.PI * 2);
        ctx.stroke?.();
      }
      drawStarFlare(
        ctx,
        nodePos.sx,
        nodePos.sy - 10 - Math.round(t * 10),
        Math.max(3, Math.round(8 * fade)),
        VALTRA_PALETTE_BY_KEY[theme.runeKey],
        VALTRA_PALETTE_BY_KEY[theme.coreKey]
      );
    }
  } else if (ef.shape === 'cone' && typeof traceWorldPolygon === 'function' && typeof buildConePolygon === 'function') {
    const baseAng = Number.isFinite(ef.angleRad)
      ? ef.angleRad
      : Math.atan2(Number(ef.dirY || 0), Number(ef.dirX ?? 1));
    const radius = Math.max(0.4, Number(ef.radius ?? ef.length ?? 4.0));
    const halfRad = (Math.max(10, Math.min(360, Number(ef.angleDeg ?? 75))) * Math.PI) / 360;

    traceWorldPolygon(ctx, buildConePolygon(ef.x, ef.y, baseAng, halfRad, radius));
    ctx.fillStyle = vfxRgba(theme.chargeKey, 0.38 * fade);
    ctx.fill?.();
    ctx.strokeStyle = vfxRgba(theme.coreKey, 0.92 * fade);
    ctx.lineWidth = 2.8;
    ctx.stroke?.();

    traceWorldPolygon(ctx, buildConePolygon(ef.x, ef.y, baseAng, halfRad * 0.65, radius * (0.55 + t * 0.45)));
    ctx.fillStyle = vfxRgba(theme.coreKey, 0.44 * fade);
    ctx.fill?.();
  } else {
    const burstZones =
      Array.isArray(ef.zones) && ef.zones.length > 0
        ? ef.zones
        : [{ x: ef.x, y: ef.y, radius: ef.radius }];

    for (let zi = 0; zi < burstZones.length; zi += 1) {
      const z = burstZones[zi];
      const zPos = worldToScreen(Number(z.x ?? ef.x), Number(z.y ?? ef.y));
      const rTiles = Math.max(0.4, Number(z.radius ?? ef.radius ?? 2.5));
      const rx = rTiles * (tileW * 0.5) * Math.SQRT2;
      const ry = rTiles * (tileH * 0.5) * Math.SQRT2;

      if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
        // 1) 바닥 분화구 섬광 & 외곽 이중 충격파
        ctx.fillStyle = vfxRgba(theme.chargeKey, 0.36 * fade);
        ctx.strokeStyle = vfxRgba(theme.coreKey, 0.94 * fade);
        ctx.lineWidth = 3.0;
        ctx.beginPath();
        ctx.ellipse(zPos.sx, zPos.sy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill?.();
        ctx.stroke?.();

        const shockScale = 0.42 + t * 0.76;
        ctx.strokeStyle = vfxRgba(theme.runeKey, 0.82 * fade);
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.ellipse(zPos.sx, zPos.sy, rx * shockScale, ry * shockScale, 0, 0, Math.PI * 2);
        ctx.stroke?.();
      }

      // 2) 수직 마그마/공허/성광 분출 기둥 (화산 분화구·발카르 붕괴·아르콘 심판·모르가 지진)
      if (theme.hasPillarBurst) {
        const pillarW = Math.max(12, Math.round(rx * 0.52 * (1 - t * 0.42)));
        const pillarH = Math.round(92 + rTiles * 22 + t * 34);
        drawVerticalPillar(
          ctx,
          zPos.sx,
          zPos.sy,
          pillarW,
          pillarH,
          theme.chargeKey,
          theme.runeKey,
          theme.coreKey,
          0.74 * fade
        );
        drawStarFlare(
          ctx,
          zPos.sx,
          zPos.sy - Math.round(16 + t * 22),
          Math.max(4, Math.round(10 * fade)),
          VALTRA_PALETTE_BY_KEY[theme.runeKey],
          VALTRA_PALETTE_BY_KEY[theme.coreKey]
        );
      }
    }
  }

  ctx.restore?.();
  return { drawn: true, themeId: theme.themeId };
}

/* ==========================================================================
   3. 궁극기 4종 & 18종 스킬 시전·폭발·지속 오라·투사체 다크 판타지 연출
   ========================================================================== */

export function drawSkillGroundAndPillarEffect(ctx, ef, worldToScreen, options = {}) {
  if (!ctx || !ef || options.powerSave || typeof worldToScreen !== 'function') {
    return { drawn: false, skillId: '', skippedByPowerSave: Boolean(options.powerSave) };
  }

  const tileW = Number(options.tileW) || 84;
  const skillId = String(ef.skillId || '').trim().toLowerCase();
  const profile = resolveSkillVfxProfile(skillId);
  if (!profile) {
    return { drawn: false, skillId, skippedByPowerSave: false };
  }

  const maxLife = Math.max(0.05, Number(ef.maxLife) || profile.durationSec || 0.5);
  const life = Math.max(0, Number(ef.life) || 0);
  const t = Math.max(0, Math.min(1, 1 - life / maxLife));
  const fade = Math.max(0, 1 - t);
  const pos = worldToScreen(Number(ef.x) || 0, Number(ef.y) || 0);
  const sx = Math.round(pos.sx);
  const sy = Math.round(pos.sy);
  const rTiles = Math.max(0.8, Number(ef.radius) || 2.0);
  const baseRx = Math.round(rTiles * (tileW * 0.5) * Math.SQRT2);
  const baseRy = Math.max(8, Math.round(baseRx * 0.5));

  const primaryHex = VALTRA_PALETTE_BY_KEY[profile.primaryKey];
  const secondaryHex = VALTRA_PALETTE_BY_KEY[profile.secondaryKey];
  const coreHex = VALTRA_PALETTE_BY_KEY[profile.coreKey];

  ctx.save?.();

  // [궁극기 1] 철갑기사 — 철벽의 포효 (ironwall_roar)
  if (skillId === 'ironwall_roar') {
    const expandRx = Math.round(baseRx * (0.35 + t * 0.68));
    const expandRy = Math.max(10, Math.round(expandRx * 0.5));

    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      // 도발 반경 황금 성채 결계진
      ctx.fillStyle = vfxRgba('gold_legend', 0.14 * fade);
      ctx.beginPath();
      ctx.ellipse(sx, sy, expandRx, expandRy, 0, 0, Math.PI * 2);
      ctx.fill?.();

      ctx.strokeStyle = vfxRgba('gold_legend', 0.92 * fade);
      ctx.lineWidth = 3.2;
      if (drawIsoPolygonRing(ctx, sx, sy, expandRx, expandRy, 8, t * 0.35)) {
        ctx.stroke?.();
      }

      // 위협 집중 수축 파동 링 (바깥 -> 기사로 수렴)
      const pullRatio = Math.max(0.22, 1.0 - t * 0.78);
      ctx.strokeStyle = vfxRgba('holy_ivory', 0.85 * fade);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(sx, sy, Math.round(baseRx * pullRatio), Math.round(baseRy * pullRatio), 0, 0, Math.PI * 2);
      ctx.stroke?.();
    }

    // 8방위 성채 방패 기둥(Bastion Shield Pillars) 솟구침
    for (let i = 0; i < 8; i += 1) {
      const ang = (i / 8) * Math.PI * 2 + t * 0.28;
      const px = Math.round(sx + Math.cos(ang) * expandRx * 0.86);
      const py = Math.round(sy + Math.sin(ang) * expandRy * 0.86);
      drawVerticalPillar(ctx, px, py, 10, Math.round(38 + (1 - t) * 18), 'gold_legend', 'flame_amber', 'holy_ivory', 0.68 * fade);
      drawRuneDiamond(ctx, px, py, 3, primaryHex, coreHex);
    }

    // 중심 전장 포효 황금 충격 기둥
    drawVerticalPillar(ctx, sx, sy, Math.round(34 * (1 - t * 0.45)), Math.round(138 + t * 26), 'gold_legend', 'flame_amber', 'holy_ivory', 0.82 * fade);
    drawStarFlare(ctx, sx, sy - 38 - Math.round(t * 14), Math.round(12 * fade + 3), primaryHex, coreHex);

    ctx.restore?.();
    return { drawn: true, skillId, isUltimate: true };
  }

  // [궁극기 2] 숲의 엘프 — 정령의 관통살 (spirit_pierce_arrow)
  if (skillId === 'spirit_pierce_arrow') {
    const fromPos = worldToScreen(Number(ef.fromX ?? ef.x) || 0, Number(ef.fromY ?? ef.y) || 0);
    const fx = Math.round(fromPos.sx);
    const fy = Math.round(fromPos.sy - 24);
    const ty = sy - 24;
    const dx = sx - fx;
    const dy = ty - fy;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const nx = -uy;
    const ny = ux;

    // 1) 시전자->타겟 관통 초고속 정령 광선 & 이중 나선 바람 궤적
    if (typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
      const pierceTailX = Math.round(sx + ux * 46);
      const pierceTailY = Math.round(ty + uy * 46);

      ctx.strokeStyle = vfxRgba('venom_emerald', 0.62 * fade);
      ctx.lineWidth = Math.max(2, 9 * fade);
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(pierceTailX, pierceTailY);
      ctx.stroke?.();

      ctx.strokeStyle = vfxRgba('holy_ivory', 0.92 * fade);
      ctx.lineWidth = Math.max(1.2, 3.5 * fade);
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(pierceTailX, pierceTailY);
      ctx.stroke?.();

      // 이중 나선 용오름 리본
      const steps = 12;
      for (const sign of [-1, 1]) {
        ctx.strokeStyle = sign > 0 ? vfxRgba('gold_legend', 0.78 * fade) : vfxRgba('venom_emerald', 0.85 * fade);
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        for (let s = 0; s <= steps; s += 1) {
          const u = s / steps;
          const wave = Math.sin(u * Math.PI * 3.5 - t * 9) * (11 * fade) * sign;
          const hx = fx + (pierceTailX - fx) * u + nx * wave;
          const hy = fy + (pierceTailY - fy) * u + ny * wave;
          if (s === 0) ctx.moveTo(hx, hy);
          else ctx.lineTo(hx, hy);
        }
        ctx.stroke?.();
      }
    }

    // 2) 타겟 관통 소닉붐 링 2단 & 에메랄드 성광 십자 섬광
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      const boomR = Math.round(22 + t * 34);
      ctx.strokeStyle = vfxRgba('venom_emerald', 0.88 * fade);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(sx, ty, boomR, Math.round(boomR * 0.58), Math.atan2(uy, ux), 0, Math.PI * 2);
      ctx.stroke?.();
    }
    drawStarFlare(ctx, sx, ty, Math.round(15 * fade + 4), primaryHex, coreHex);

    ctx.restore?.();
    return { drawn: true, skillId, isUltimate: true };
  }

  // [궁극기 3] 흑마법사 — 성광 심판 (holy_light_judgment)
  if (skillId === 'holy_light_judgment') {
    const rx = Math.round(baseRx * (0.52 + t * 0.52));
    const ry = Math.max(10, Math.round(rx * 0.5));

    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      // 성광 심판 이중 마법진 & 8각 성스러운 인장
      ctx.fillStyle = vfxRgba('gold_legend', 0.22 * fade);
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill?.();

      ctx.strokeStyle = vfxRgba('holy_ivory', 0.95 * fade);
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke?.();

      ctx.strokeStyle = vfxRgba('arcane_azure', 0.82 * fade);
      ctx.lineWidth = 2.0;
      if (drawIsoPolygonRing(ctx, sx, sy, rx * 0.68, ry * 0.68, 8, -t * 0.8)) {
        ctx.stroke?.();
      }
    }

    // 지면 8방위 성광 십자 광선
    if (typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
      ctx.strokeStyle = vfxRgba('holy_ivory', 0.84 * fade);
      ctx.lineWidth = 2.4;
      for (let i = 0; i < 4; i += 1) {
        const ang = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(sx - Math.cos(ang) * rx * 0.95, sy - Math.sin(ang) * ry * 0.95);
        ctx.lineTo(sx + Math.cos(ang) * rx * 0.95, sy + Math.sin(ang) * ry * 0.95);
        ctx.stroke?.();
      }
    }

    // 외곽 4개 위성 심판 광선 + 중앙 대천사 성광 기둥
    for (let s = 0; s < 4; s += 1) {
      const sAng = t * 1.1 + (s * Math.PI) / 2;
      const satX = Math.round(sx + Math.cos(sAng) * rx * 0.64);
      const satY = Math.round(sy + Math.sin(sAng) * ry * 0.64);
      drawVerticalPillar(ctx, satX, satY, 12, Math.round(106 + t * 24), 'arcane_azure', 'gold_legend', 'holy_ivory', 0.62 * fade);
    }
    drawVerticalPillar(
      ctx,
      sx,
      sy,
      Math.round(46 * (1 - t * 0.38)),
      Math.round(196 + t * 36),
      'gold_legend',
      'arcane_azure',
      'holy_ivory',
      0.92 * fade
    );
    drawStarFlare(ctx, sx, sy - 24, Math.round(18 * fade + 4), primaryHex, coreHex);

    ctx.restore?.();
    return { drawn: true, skillId, isUltimate: true };
  }

  // [궁극기 4] 그림자 암살자 — 심연 송곳니 (abyss_fang)
  if (skillId === 'abyss_fang') {
    const rx = Math.round(52 * (0.48 + t * 0.62));
    const ry = Math.round(rx * 0.5);

    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      // 심연 개기일식 암흑 원반
      ctx.fillStyle = vfxRgba('shadow_obsidian', 0.55 * fade);
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill?.();

      ctx.strokeStyle = vfxRgba('blood_scarlet', 0.94 * fade);
      ctx.lineWidth = 3.0;
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke?.();

      ctx.strokeStyle = vfxRgba('arcane_violet', 0.86 * fade);
      ctx.lineWidth = 2.0;
      if (drawIsoPolygonRing(ctx, sx, sy, rx * 0.72, ry * 0.72, 6, t * 1.2)) {
        ctx.stroke?.();
      }
    }

    // 심연의 거대 쌍검 송곳니(Twin Abyssal Fangs) 교차 참격 문장
    if (typeof ctx.quadraticCurveTo === 'function' && typeof ctx.beginPath === 'function') {
      const fangSpread = Math.round(32 * (1.15 - t * 0.35));
      const fangTopY = sy - 74 - Math.round(t * 10);
      const fangBotY = sy - 8;
      for (const side of [-1, 1]) {
        ctx.strokeStyle = vfxRgba('blood_scarlet', 0.92 * fade);
        ctx.lineWidth = 5.2;
        ctx.beginPath();
        ctx.moveTo(sx + side * fangSpread, fangTopY);
        ctx.quadraticCurveTo(sx + side * (fangSpread + 16), sy - 42, sx - side * 8, fangBotY);
        ctx.stroke?.();

        ctx.strokeStyle = vfxRgba('holy_ivory', 0.88 * fade);
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(sx + side * fangSpread, fangTopY);
        ctx.quadraticCurveTo(sx + side * (fangSpread + 14), sy - 42, sx - side * 6, fangBotY);
        ctx.stroke?.();
      }
    }
    drawVerticalPillar(ctx, sx, sy, Math.round(24 * fade + 6), Math.round(112 + t * 22), 'arcane_violet', 'blood_crimson', 'holy_ivory', 0.66 * fade);
    drawStarFlare(ctx, sx, sy - 34, Math.round(14 * fade + 3), primaryHex, coreHex);

    ctx.restore?.();
    return { drawn: true, skillId, isUltimate: true };
  }

  // [일반/핵심 스킬 14종 맞춤형 다크 판타지 연출]
  if (skillId === 'meteor_strike') {
    const rx = Math.round(baseRx * (0.42 + t * 0.64));
    const ry = Math.max(10, Math.round(rx * 0.5));
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      ctx.fillStyle = vfxRgba('blood_crimson', 0.28 * fade);
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill?.();

      ctx.strokeStyle = vfxRgba('flame_amber', 0.95 * fade);
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke?.();

      ctx.strokeStyle = vfxRgba('gold_legend', 0.82 * fade);
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.ellipse(sx, sy, Math.round(rx * 0.6), Math.round(ry * 0.6), 0, 0, Math.PI * 2);
      ctx.stroke?.();
    }
    drawVerticalPillar(ctx, sx, sy, Math.round(38 * fade + 8), Math.round(132 + t * 28), 'flame_ember', 'flame_amber', 'holy_ivory', 0.78 * fade);
  } else if (skillId === 'shock_stun') {
    const rx = Math.round(46 * (0.4 + t * 0.65));
    const ry = Math.round(rx * 0.5);
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      ctx.strokeStyle = vfxRgba('gold_legend', 0.94 * fade);
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke?.();
    }
    if (typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
      ctx.strokeStyle = vfxRgba('holy_ivory', 0.82 * fade);
      ctx.lineWidth = 2.0;
      for (let i = 0; i < 6; i += 1) {
        const ang = (i / 6) * Math.PI * 2 + 0.25;
        ctx.beginPath();
        ctx.moveTo(sx + Math.cos(ang) * 6, sy + Math.sin(ang) * 3);
        ctx.lineTo(sx + Math.cos(ang) * rx * 0.92, sy + Math.sin(ang) * ry * 0.92);
        ctx.stroke?.();
      }
    }
    drawVerticalPillar(ctx, sx, sy, Math.round(18 * fade + 4), Math.round(86 * (1 - t * 0.2)), 'gold_legend', 'steel_gleam', 'holy_ivory', 0.76 * fade);
  } else if (skillId === 'shadow_strike') {
    const fromPos = worldToScreen(Number(ef.fromX ?? ef.x) || 0, Number(ef.fromY ?? ef.y) || 0);
    if (typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
      // 그림자 돌진 잔영 균열선
      ctx.strokeStyle = vfxRgba('arcane_violet', 0.75 * fade);
      ctx.lineWidth = Math.max(2, 7 * fade);
      ctx.beginPath();
      ctx.moveTo(fromPos.sx, fromPos.sy - 20);
      ctx.lineTo(sx, sy - 20);
      ctx.stroke?.();

      // 고밀도 테이퍼드 쌍검 X자 처형 참격
      const span = Math.round(30 * (0.8 + t * 0.35));
      const cy = sy - 24;
      ctx.strokeStyle = vfxRgba('blood_scarlet', 0.95 * fade);
      ctx.lineWidth = 4.6;
      ctx.beginPath();
      ctx.moveTo(sx - span, cy - Math.round(span * 0.75));
      ctx.lineTo(sx + span, cy + Math.round(span * 0.75));
      ctx.moveTo(sx + span, cy - Math.round(span * 0.75));
      ctx.lineTo(sx - span, cy + Math.round(span * 0.75));
      ctx.stroke?.();

      ctx.strokeStyle = vfxRgba('holy_ivory', 0.92 * fade);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sx - span * 0.85, cy - Math.round(span * 0.64));
      ctx.lineTo(sx + span * 0.85, cy + Math.round(span * 0.64));
      ctx.moveTo(sx + span * 0.85, cy - Math.round(span * 0.64));
      ctx.lineTo(sx - span * 0.85, cy + Math.round(span * 0.64));
      ctx.stroke?.();
    }
    drawStarFlare(ctx, sx, sy - 24, Math.round(12 * fade + 3), secondaryHex, coreHex);
  } else if (skillId === 'soul_convert' || skillId === 'mana_drain') {
    const isDrain = skillId === 'mana_drain';
    const fromPos = isDrain
      ? worldToScreen(Number(ef.fromX ?? ef.x) || 0, Number(ef.fromY ?? ef.y) || 0)
      : { sx, sy };
    if (isDrain && typeof ctx.quadraticCurveTo === 'function' && typeof ctx.beginPath === 'function') {
      const mx = (fromPos.sx + sx) * 0.5;
      const my = Math.min(fromPos.sy, sy) - 48;
      ctx.strokeStyle = vfxRgba('arcane_violet', 0.82 * fade);
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(fromPos.sx, fromPos.sy - 24);
      ctx.quadraticCurveTo(mx, my, sx, sy - 24);
      ctx.stroke?.();

      ctx.strokeStyle = vfxRgba('arcane_azure', 0.9 * fade);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(fromPos.sx, fromPos.sy - 24);
      ctx.quadraticCurveTo(mx, my - 8, sx, sy - 24);
      ctx.stroke?.();
    } else {
      drawVerticalPillar(ctx, sx, sy, 20, Math.round(88 + t * 18), 'arcane_azure', 'blood_scarlet', 'holy_ivory', 0.66 * fade);
    }
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      const ringR = Math.round(28 * (0.6 + t * 0.5));
      ctx.strokeStyle = vfxRgba(profile.primaryKey, 0.88 * fade);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.ellipse(sx, sy, ringR, Math.round(ringR * 0.5), 0, 0, Math.PI * 2);
      ctx.stroke?.();
    }
  } else if (skillId === 'bind_arrow') {
    const rx = Math.round(32 * (1.12 - t * 0.22));
    const ry = Math.round(rx * 0.5);
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      ctx.strokeStyle = vfxRgba('venom_emerald', 0.94 * fade);
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke?.();
    }
    for (let i = 0; i < 4; i += 1) {
      const ang = (i * Math.PI) / 2 + 0.4 + t * 0.4;
      drawRuneDiamond(
        ctx,
        sx + Math.cos(ang) * rx,
        sy + Math.sin(ang) * ry,
        3,
        primaryHex,
        VALTRA_PALETTE_BY_KEY.gold_legend
      );
    }
  } else {
    // counter_stance, gale_bow, single_heal, mass_heal, mana_shield, shadow_evasion 등 성역/수호/가속 파동
    const rx = Math.round(Math.min(180, Math.max(30, baseRx)) * (0.42 + t * 0.62));
    const ry = Math.max(10, Math.round(rx * 0.5));
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      ctx.fillStyle = vfxRgba(profile.primaryKey, 0.14 * fade);
      ctx.beginPath();
      ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill?.();

      ctx.strokeStyle = vfxRgba(profile.primaryKey, 0.9 * fade);
      ctx.lineWidth = 2.6;
      if (drawIsoPolygonRing(ctx, sx, sy, rx, ry, skillId === 'mass_heal' ? 8 : 6, t * 0.6)) {
        ctx.stroke?.();
      }
    }
    if (profile.hasPillar) {
      drawVerticalPillar(
        ctx,
        sx,
        sy,
        skillId === 'mass_heal' ? 32 : 20,
        skillId === 'mass_heal' ? 116 : 84,
        profile.primaryKey,
        profile.secondaryKey,
        profile.coreKey,
        0.65 * fade
      );
    }
  }

  ctx.restore?.();
  return { drawn: true, skillId, isUltimate: profile.isUltimate };
}

/* ==========================================================================
   4. 유성 낙하(meteor_fall) 소환 마법진 & 다층 화염 운석 강하 연출
   ========================================================================== */

export function drawMeteorFallDarkFantasy(ctx, ef, worldToScreen, options = {}) {
  if (!ctx || !ef || options.powerSave || typeof worldToScreen !== 'function') {
    return false;
  }
  const tileW = Number(options.tileW) || 84;
  const maxLife = Math.max(0.05, Number(ef.maxLife) || 0.35);
  const progress = Math.max(0, Math.min(1, 1 - (Number(ef.life) || 0) / maxLife));
  const { sx, sy } = worldToScreen(ef.x, ef.y);

  const rTiles = Math.max(1.2, Number(ef.radius) || 2.85);
  const rx = Math.round(rTiles * (tileW * 0.5) * Math.SQRT2);
  const ry = Math.max(10, Math.round(rx * 0.5));

  ctx.save?.();

  // 1) 탄착 예정 지면 화염 비전 소환 마법진
  if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
    ctx.fillStyle = vfxRgba('blood_crimson', 0.14 + progress * 0.22);
    ctx.beginPath();
    ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill?.();

    ctx.strokeStyle = vfxRgba('flame_amber', 0.55 + progress * 0.4);
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke?.();

    ctx.strokeStyle = vfxRgba('gold_legend', 0.5 + progress * 0.45);
    ctx.lineWidth = 1.6;
    if (drawIsoPolygonRing(ctx, sx, sy, rx * (1 - progress * 0.28), ry * (1 - progress * 0.28), 6, progress * 1.6)) {
      ctx.stroke?.();
    }
  }

  // 2) 하늘에서 꽂히는 다층 마그마 운석 코어 & 화염 꼬리
  const mx = sx + (1 - progress) * 145;
  const my = sy - (1 - progress) * 265;

  if (typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
    ctx.strokeStyle = vfxRgba('blood_crimson', 0.58);
    ctx.lineWidth = 20;
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(mx + 56, my - 102);
    ctx.stroke?.();

    ctx.strokeStyle = vfxRgba('flame_amber', 0.84);
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(mx + 42, my - 78);
    ctx.stroke?.();

    ctx.strokeStyle = vfxRgba('holy_ivory', 0.9);
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(mx + 24, my - 44);
    ctx.stroke?.();
  }

  if (typeof ctx.arc === 'function' && typeof ctx.beginPath === 'function') {
    ctx.fillStyle = VALTRA_PALETTE_BY_KEY.blood_crimson;
    ctx.beginPath();
    ctx.arc(mx, my, 20, 0, Math.PI * 2);
    ctx.fill?.();

    ctx.fillStyle = VALTRA_PALETTE_BY_KEY.flame_ember;
    ctx.beginPath();
    ctx.arc(mx, my, 15, 0, Math.PI * 2);
    ctx.fill?.();

    ctx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
    ctx.beginPath();
    ctx.arc(mx, my, 10, 0, Math.PI * 2);
    ctx.fill?.();

    ctx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
    ctx.beginPath();
    ctx.arc(mx - 2, my + 2, 5, 0, Math.PI * 2);
    ctx.fill?.();
  } else if (typeof ctx.fillRect === 'function') {
    ctx.fillStyle = VALTRA_PALETTE_BY_KEY.flame_ember;
    ctx.fillRect(Math.round(mx - 12), Math.round(my - 12), 24, 24);
  }

  ctx.restore?.();
  return true;
}

/* ==========================================================================
   5. 투사체(정령의 관통살 · 삼연사 · 속박 화살 · 마력 탄환 등) 고밀도 렌더링
   ========================================================================== */

export function drawSkillProjectileDarkFantasy(ctx, p, sx, py, targetSx, targetSy, options = {}) {
  if (!ctx || !p || options.powerSave) return false;
  const kind = String(p.kind || '');
  const worldTime = Number(options.worldTime) || 0;
  const ang = Math.atan2(targetSy - py, targetSx - sx);

  ctx.save?.();

  if (kind === 'spirit_pierce_arrow') {
    if (typeof ctx.translate === 'function' && typeof ctx.rotate === 'function') {
      ctx.translate(sx, py);
      ctx.rotate(ang);
      // 후방 에메랄드·황금 이중 슬립스트림 꼬리
      if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = vfxRgba('venom_emerald', 0.48);
        ctx.fillRect(-38, -5, 42, 10);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.venom_emerald;
        ctx.fillRect(-26, -2.5, 34, 5);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
        ctx.fillRect(-14, -3.5, 22, 7);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
        ctx.fillRect(-18, -1.5, 32, 3);
      }
      // 관통 정령 창촉
      if (typeof ctx.beginPath === 'function' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
        ctx.beginPath();
        ctx.moveTo(20, 0);
        ctx.lineTo(7, -6);
        ctx.lineTo(10, 0);
        ctx.lineTo(7, 6);
        ctx.closePath?.();
        ctx.fill?.();
      }
      ctx.restore?.();
      return true;
    }
  }

  if (kind === 'triple_arrow' || kind === 'bind_arrow' || kind === 'arrow' || kind === 'bone_arrow') {
    if (typeof ctx.translate === 'function' && typeof ctx.rotate === 'function' && typeof ctx.fillRect === 'function') {
      ctx.translate(sx, py);
      ctx.rotate(ang);
      const isTriple = kind === 'triple_arrow';
      const isBind = kind === 'bind_arrow';
      const isBone = kind === 'bone_arrow';
      const shaftKey = isTriple || isBind ? 'venom_emerald' : isBone ? 'bone_parchment' : 'gold_legend';
      const tipKey = isBind ? 'gold_legend' : isBone ? 'steel_gleam' : 'holy_ivory';

      if (isTriple || isBind) {
        ctx.fillStyle = vfxRgba('venom_emerald', 0.36);
        ctx.fillRect(-22, -3.5, 24, 7);
      }
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
      ctx.fillRect(-13, -2.5, 26, 5);
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY[shaftKey];
      ctx.fillRect(-12, -1.5, 22, 3);
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY[tipKey];
      ctx.fillRect(8, -3, 6, 6);

      if (isBind) {
        const vineY = Math.sin(worldTime * 22) * 2.5;
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.flora_fern;
        ctx.fillRect(-6, Math.round(vineY - 2), 10, 2);
      }
      ctx.restore?.();
      return true;
    }
  }

  if (kind === 'mana_bolt') {
    if (typeof ctx.translate === 'function' && typeof ctx.rotate === 'function') {
      ctx.translate(sx, py);
      ctx.rotate(ang);
      if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = vfxRgba('arcane_violet', 0.45);
        ctx.fillRect(-22, -4, 22, 8);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.arcane_azure;
        ctx.fillRect(-12, -2.5, 18, 5);
      }
      if (typeof ctx.arc === 'function' && typeof ctx.beginPath === 'function') {
        ctx.fillStyle = vfxRgba('arcane_azure', 0.72);
        ctx.beginPath();
        ctx.arc(2, 0, 8, 0, Math.PI * 2);
        ctx.fill?.();
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
        ctx.beginPath();
        ctx.arc(3, 0, 4, 0, Math.PI * 2);
        ctx.fill?.();
      }
      ctx.restore?.();
      return true;
    }
  }

  ctx.restore?.();
  return false;
}

/* ==========================================================================
   6. 플레이어 활성 스킬 버프 6종 지속 다크 판타지 오라 (절전 시 0건 생략)
   ========================================================================== */

export function resolveActiveSkillBuffVisualList(buffs = null) {
  if (!buffs || typeof buffs !== 'object') return [];
  const active = [];
  if ((Number(buffs.ironwallRoarRemainSec) || 0) > 0) active.push('ironwall_roar');
  if ((Number(buffs.counterStanceRemainSec) || 0) > 0) active.push('counter_stance');
  if ((Number(buffs.galeBowRemainSec) || 0) > 0) active.push('gale_bow');
  if ((Number(buffs.manaShieldRemainSec) || 0) > 0) active.push('mana_shield');
  if ((Number(buffs.shadowEvasionRemainSec) || 0) > 0) active.push('shadow_evasion');
  if ((Number(buffs.abyssFangRemainSec) || 0) > 0) active.push('abyss_fang');
  return active;
}

export function drawActiveSkillBuffAuras(ctx, buffs, drawX, drawY, options = {}) {
  if (!ctx || options.powerSave) {
    return { drawnCount: 0, activeSkills: [], skippedByPowerSave: Boolean(options.powerSave) };
  }
  const activeSkills = resolveActiveSkillBuffVisualList(buffs);
  if (activeSkills.length === 0) {
    return { drawnCount: 0, activeSkills, skippedByPowerSave: false };
  }

  const worldTime = Number(options.worldTime) || 0;
  const x = Math.round(Number(drawX) || 0);
  const y = Math.round(Number(drawY) || 0);
  let drawnCount = 0;

  ctx.save?.();

  // 1) 철벽의 포효 (ironwall_roar): 3개 회전 황금 방패 인장 + 지면 8각 성채 링
  if (activeSkills.includes('ironwall_roar')) {
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      ctx.strokeStyle = vfxRgba('gold_legend', 0.56);
      ctx.lineWidth = 2.0;
      if (drawIsoPolygonRing(ctx, x, y, 26, 13, 8, worldTime * 1.1)) {
        ctx.stroke?.();
      }
    }
    for (let i = 0; i < 3; i += 1) {
      const ang = worldTime * 2.4 + (i * Math.PI * 2) / 3;
      const sx = Math.round(x + Math.cos(ang) * 24);
      const sy = Math.round(y - 26 + Math.sin(ang) * 9);
      drawRuneDiamond(
        ctx,
        sx,
        sy,
        3,
        VALTRA_PALETTE_BY_KEY.gold_legend,
        VALTRA_PALETTE_BY_KEY.holy_ivory
      );
    }
    drawnCount += 1;
  }

  // 2) 반격 태세 (counter_stance): 좌우 부유 강철·황금 반격 검날 인장
  if (activeSkills.includes('counter_stance')) {
    const bob = Math.round(Math.sin(worldTime * 5.5) * 2.5);
    for (const side of [-1, 1]) {
      drawRuneDiamond(
        ctx,
        x + side * 21,
        y - 30 + bob,
        2,
        VALTRA_PALETTE_BY_KEY.steel_gleam,
        VALTRA_PALETTE_BY_KEY.gold_legend
      );
    }
    drawnCount += 1;
  }

  // 3) 질풍의 활 (gale_bow): 회전하는 에메랄드 바람 궤도 링
  if (activeSkills.includes('gale_bow')) {
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      const pulse = Math.sin(worldTime * 7) * 1.8;
      ctx.strokeStyle = vfxRgba('venom_emerald', 0.52);
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.ellipse(x, y - 18, 22 + pulse, 10 + pulse * 0.4, 0, 0, Math.PI * 2);
      ctx.stroke?.();
    }
    const wAng = worldTime * 4.6;
    drawRuneDiamond(
      ctx,
      x + Math.cos(wAng) * 22,
      y - 18 + Math.sin(wAng) * 9,
      2,
      VALTRA_PALETTE_BY_KEY.venom_emerald,
      VALTRA_PALETTE_BY_KEY.holy_ivory
    );
    drawnCount += 1;
  }

  // 4) 마력 보호막 (mana_shield): 회전 6각 비전 프리즘 돔 + 4방위 마력 수정 노드
  if (activeSkills.includes('mana_shield')) {
    const shieldPulse = Math.sin(worldTime * 6.5) * 1.5;
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      ctx.strokeStyle = vfxRgba('arcane_azure', 0.52);
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.ellipse(x, y - 28, 23 + shieldPulse, 27 + shieldPulse, 0, 0, Math.PI * 2);
      ctx.stroke?.();

      ctx.strokeStyle = vfxRgba('arcane_violet', 0.38);
      ctx.lineWidth = 1.3;
      if (drawIsoPolygonRing(ctx, x, y - 28, 20, 23, 6, worldTime * 1.4)) {
        ctx.stroke?.();
      }
    }
    for (let i = 0; i < 2; i += 1) {
      const ang = worldTime * 2.8 + i * Math.PI;
      drawRuneDiamond(
        ctx,
        x + Math.cos(ang) * 23,
        y - 28 + Math.sin(ang) * 11,
        2,
        VALTRA_PALETTE_BY_KEY.arcane_azure,
        VALTRA_PALETTE_BY_KEY.holy_ivory
      );
    }
    drawnCount += 1;
  }

  // 5) 그림자 회피 (shadow_evasion): 심연 보라 잔영 베일
  if (activeSkills.includes('shadow_evasion')) {
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      ctx.strokeStyle = vfxRgba('arcane_violet', 0.48);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.ellipse(x, y - 10, 22, 10, 0, 0, Math.PI * 2);
      ctx.stroke?.();
    }
    for (let i = 0; i < 2; i += 1) {
      const ang = -worldTime * 3.8 + i * Math.PI;
      drawRuneDiamond(
        ctx,
        x + Math.cos(ang) * 20,
        y - 24 + Math.sin(ang) * 8,
        2,
        VALTRA_PALETTE_BY_KEY.arcane_violet,
        VALTRA_PALETTE_BY_KEY.steel_gleam
      );
    }
    drawnCount += 1;
  }

  // 6) 심연 송곳니 (abyss_fang): 진홍·심연 포식자 쌍검 혼불 오라
  if (activeSkills.includes('abyss_fang')) {
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      ctx.strokeStyle = vfxRgba('blood_scarlet', 0.62);
      ctx.lineWidth = 2.0;
      if (drawIsoPolygonRing(ctx, x, y, 24, 12, 6, -worldTime * 1.9)) {
        ctx.stroke?.();
      }
    }
    for (let i = 0; i < 2; i += 1) {
      const ang = worldTime * 4.2 + i * Math.PI;
      const fx = Math.round(x + Math.cos(ang) * 22);
      const fy = Math.round(y - 28 + Math.sin(ang) * 9);
      drawRuneDiamond(
        ctx,
        fx,
        fy,
        3,
        VALTRA_PALETTE_BY_KEY.blood_scarlet,
        VALTRA_PALETTE_BY_KEY.holy_ivory
      );
    }
    drawnCount += 1;
  }

  ctx.restore?.();
  return { drawnCount, activeSkills, skippedByPowerSave: false };
}
