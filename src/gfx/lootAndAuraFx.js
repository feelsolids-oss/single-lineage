/* ==========================================================================
   lootAndAuraFx.js - 영웅·전설 드롭 빛기둥 & 고강화(+7~+30) 무기 검기 오라 연출
   - DOM / 네트워크 의존 0건 (순수 ESM, 브라우저 Canvas 2D & Vitest 헤드리스 공용)
   - 모든 색상은 VALTRA_PALETTE_32 토큰만 참조하여 다크 판타지 톤 일관성 유지
   - OLED 절전(powerSave) 활성 시 드로우 연산 0건 즉시 생략
   ========================================================================== */

import { VALTRA_PALETTE_BY_KEY } from '../ui/palette.js';
import { resolveVisualTacticalFormId } from '../core/tacticalForms.js';

const RGB_BY_KEY = Object.freeze(
  Object.fromEntries(
    Object.entries(VALTRA_PALETTE_BY_KEY).map(([key, hex]) => {
      const clean = String(hex || '#000000').replace('#', '');
      const n = Number.parseInt(clean, 16) || 0;
      return [key, Object.freeze([(n >> 16) & 255, (n >> 8) & 255, n & 255])];
    })
  )
);

function rgbaKey(paletteKey, alpha = 1) {
  const rgb = RGB_BY_KEY[paletteKey] || RGB_BY_KEY.abyss_void;
  const a = Math.max(0, Math.min(1, Number(alpha) || 0));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Number(a.toFixed(4))})`;
}

export function normalizeLootPillarRarity(rarityOrGrade) {
  const raw = String(rarityOrGrade || '').trim().toLowerCase();
  if (raw === 'legend' || raw === 'legendary') return 'legend';
  if (raw === 'hero' || raw === 'unique' || raw === 'epic') return 'hero';
  if (raw === 'rare') return 'rare';
  return 'none';
}

export function resolveLootPillarVisualSpec(drop, worldTime = 0) {
  const tier = normalizeLootPillarRarity(drop?.rarity ?? drop?.grade);
  if (tier === 'none') {
    return {
      active: false,
      tier: 'none',
      beamHeight: 0,
      outerWidth: 0,
      coreWidth: 0,
      ringCount: 0,
      moteCount: 0,
      hasCrownFlare: false,
      surgeRatio: 0
    };
  }

  const age = Math.max(0, Number(drop?.age) || 0);
  const t = Math.max(0, Number(worldTime) || 0);
  const pulse = 0.5 + 0.5 * Math.sin(t * (tier === 'legend' ? 5.6 : 4.2) + age * 1.7);

  if (tier === 'legend') {
    const surgeWindow = 0.55;
    const surgeRatio = age < surgeWindow ? Number((1 - age / surgeWindow).toFixed(4)) : 0;
    return {
      active: true,
      tier: 'legend',
      primaryKey: 'gold_legend',
      secondaryKey: 'flame_amber',
      coreKey: 'holy_ivory',
      beamHeight: Math.round(134 + pulse * 10 + surgeRatio * 24),
      outerWidth: Math.round(30 + pulse * 4 + surgeRatio * 10),
      coreWidth: Math.round(9 + pulse * 2 + surgeRatio * 4),
      baseAlpha: Number((0.52 + pulse * 0.14 + surgeRatio * 0.2).toFixed(4)),
      coreAlpha: Number((0.78 + pulse * 0.16).toFixed(4)),
      groundRx: 22,
      groundRy: 10.5,
      ringCount: 2,
      moteCount: 5,
      hasCrownFlare: true,
      surgeRatio
    };
  }

  if (tier === 'hero') {
    const surgeWindow = 0.45;
    const surgeRatio = age < surgeWindow ? Number((1 - age / surgeWindow).toFixed(4)) : 0;
    return {
      active: true,
      tier: 'hero',
      primaryKey: 'arcane_violet',
      secondaryKey: 'cloth_indigo',
      coreKey: 'holy_ivory',
      beamHeight: Math.round(94 + pulse * 8 + surgeRatio * 18),
      outerWidth: Math.round(23 + pulse * 3 + surgeRatio * 7),
      coreWidth: Math.round(6 + pulse * 1.5 + surgeRatio * 3),
      baseAlpha: Number((0.44 + pulse * 0.12 + surgeRatio * 0.18).toFixed(4)),
      coreAlpha: Number((0.68 + pulse * 0.14).toFixed(4)),
      groundRx: 18,
      groundRy: 8.5,
      ringCount: 2,
      moteCount: 3,
      hasCrownFlare: true,
      surgeRatio
    };
  }

  return {
    active: true,
    tier: 'rare',
    primaryKey: 'arcane_azure',
    secondaryKey: 'cloth_indigo',
    coreKey: 'steel_gleam',
    beamHeight: Math.round(52 + pulse * 4),
    outerWidth: 18,
    coreWidth: 4,
    baseAlpha: Number((0.30 + pulse * 0.08).toFixed(4)),
    coreAlpha: Number((0.46 + pulse * 0.1).toFixed(4)),
    groundRx: 14,
    groundRy: 6.5,
    ringCount: 1,
    moteCount: 1,
    hasCrownFlare: false,
    surgeRatio: 0
  };
}

function drawPixelStarFlare(ctx, cx, cy, armPx, outerColor, coreColor) {
  if (typeof ctx.fillRect !== 'function') return;
  const x = Math.round(cx);
  const y = Math.round(cy);
  const arm = Math.max(2, Math.round(armPx));
  ctx.fillStyle = outerColor;
  ctx.fillRect(x - arm, y, arm * 2 + 1, 1);
  ctx.fillRect(x, y - arm, 1, arm * 2 + 1);
  ctx.fillRect(x - 1, y - 1, 3, 3);
  ctx.fillStyle = coreColor;
  ctx.fillRect(x - Math.max(1, arm - 2), y, Math.max(1, arm - 2) * 2 + 1, 1);
  ctx.fillRect(x, y - Math.max(1, arm - 2), 1, Math.max(1, arm - 2) * 2 + 1);
}

export function drawLootPillarEffect(ctx, drop, sx, sy, options = {}) {
  if (!ctx || options.powerSave) {
    return { drawn: false, tier: 'none', skippedByPowerSave: Boolean(options.powerSave) };
  }
  const worldTime = Number(options.worldTime) || 0;
  const spec = resolveLootPillarVisualSpec(drop, worldTime);
  if (!spec.active) {
    return { drawn: false, tier: 'none', skippedByPowerSave: false };
  }

  const snapX = Math.round(Number(sx) || 0);
  const snapY = Math.round(Number(sy) || 0);
  const primaryHex = VALTRA_PALETTE_BY_KEY[spec.primaryKey];
  const coreHex = VALTRA_PALETTE_BY_KEY[spec.coreKey];

  ctx.save?.();

  // 1) 지면 아이소메트릭 마법진 링 & 초기 드롭 충격파(Surge)
  if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
    ctx.fillStyle = rgbaKey(spec.primaryKey, spec.tier === 'legend' ? 0.22 : 0.16);
    ctx.beginPath();
    ctx.ellipse(snapX, snapY, spec.groundRx, spec.groundRy, 0, 0, Math.PI * 2);
    ctx.fill?.();

    ctx.strokeStyle = rgbaKey(spec.primaryKey, spec.tier === 'legend' ? 0.85 : 0.72);
    ctx.lineWidth = spec.tier === 'legend' ? 2.2 : 1.7;
    ctx.beginPath();
    ctx.ellipse(snapX, snapY, spec.groundRx, spec.groundRy, 0, 0, Math.PI * 2);
    ctx.stroke?.();

    if (spec.ringCount >= 2) {
      ctx.strokeStyle = rgbaKey(spec.coreKey, 0.78);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.ellipse(
        snapX,
        snapY,
        Math.round(spec.groundRx * 0.58),
        Math.round(spec.groundRy * 0.58),
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke?.();
    }

    if (spec.surgeRatio > 0.02) {
      const expand = 1 + (1 - spec.surgeRatio) * 1.15;
      ctx.strokeStyle = rgbaKey(spec.coreKey, spec.surgeRatio * 0.88);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.ellipse(
        snapX,
        snapY,
        spec.groundRx * expand,
        spec.groundRy * expand,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke?.();
    }
  }

  // 1-b) 지면 4방위 회전 룬 마커 (영웅/전설 전용)
  if (spec.ringCount >= 2 && typeof ctx.fillRect === 'function') {
    const rot = worldTime * (spec.tier === 'legend' ? 2.2 : 1.6);
    for (let i = 0; i < 4; i += 1) {
      const ang = rot + (i * Math.PI) / 2;
      const rx = Math.round(snapX + Math.cos(ang) * spec.groundRx);
      const ry = Math.round(snapY + Math.sin(ang) * spec.groundRy);
      ctx.fillStyle = primaryHex;
      ctx.fillRect(rx - 2, ry - 1, 4, 3);
      ctx.fillStyle = coreHex;
      ctx.fillRect(rx - 1, ry, 2, 1);
    }
  }

  // 2) 다층 수직 빛기둥 (외곽 후광 기둥 + 고밀도 코어 광선)
  if (typeof ctx.fillRect === 'function') {
    const halfOuter = Math.round(spec.outerWidth * 0.5);
    const halfCore = Math.max(2, Math.round(spec.coreWidth * 0.5));

    if (typeof ctx.createLinearGradient === 'function') {
      const outerGrad = ctx.createLinearGradient(snapX, snapY, snapX, snapY - spec.beamHeight);
      outerGrad.addColorStop(0, rgbaKey(spec.primaryKey, spec.baseAlpha));
      outerGrad.addColorStop(0.45, rgbaKey(spec.secondaryKey, spec.baseAlpha * 0.52));
      outerGrad.addColorStop(1, rgbaKey(spec.primaryKey, 0));
      ctx.fillStyle = outerGrad;
      ctx.fillRect(snapX - halfOuter, snapY - spec.beamHeight, halfOuter * 2, spec.beamHeight);

      const coreH = Math.round(spec.beamHeight * 0.88);
      const coreGrad = ctx.createLinearGradient(snapX, snapY, snapX, snapY - coreH);
      coreGrad.addColorStop(0, rgbaKey(spec.coreKey, spec.coreAlpha));
      coreGrad.addColorStop(0.55, rgbaKey(spec.primaryKey, spec.coreAlpha * 0.55));
      coreGrad.addColorStop(1, rgbaKey(spec.coreKey, 0));
      ctx.fillStyle = coreGrad;
      ctx.fillRect(snapX - halfCore, snapY - coreH, halfCore * 2, coreH);
    } else {
      ctx.globalAlpha = spec.baseAlpha;
      ctx.fillStyle = primaryHex;
      ctx.fillRect(snapX - halfOuter, snapY - spec.beamHeight, halfOuter * 2, spec.beamHeight);
      ctx.globalAlpha = spec.coreAlpha;
      ctx.fillStyle = coreHex;
      ctx.fillRect(snapX - halfCore, snapY - Math.round(spec.beamHeight * 0.85), halfCore * 2, Math.round(spec.beamHeight * 0.85));
      ctx.globalAlpha = 1;
    }

    // 3) 상승하는 나선 빛 입자(Rising Spark Motes)
    const seed = String(drop?.uid || drop?.name || '0').length * 0.61;
    for (let m = 0; m < spec.moteCount; m += 1) {
      const cycle = ((worldTime * (0.65 + m * 0.14) + seed + m * 0.27) % 1 + 1) % 1;
      const sway = Math.sin(worldTime * 4.5 + m * 1.9 + seed) * (halfOuter * 0.62);
      const mx = Math.round(snapX + sway);
      const my = Math.round(snapY - 6 - cycle * (spec.beamHeight * 0.82));
      const fade = Math.sin(cycle * Math.PI);
      ctx.globalAlpha = Number(Math.max(0.18, fade * 0.92).toFixed(3));
      ctx.fillStyle = m % 2 === 0 ? coreHex : primaryHex;
      const sz = spec.tier === 'legend' && m === 0 ? 3 : 2;
      ctx.fillRect(mx - 1, my - 1, sz, sz);
    }
    ctx.globalAlpha = 1;

    // 4) 상단 십자 성광 크라운 플레어
    if (spec.hasCrownFlare) {
      const bobY = Number(options.iconTopY ?? snapY - 26);
      const flareArm = spec.tier === 'legend' ? 5 : 3;
      drawPixelStarFlare(ctx, snapX, bobY - 4, flareArm, primaryHex, coreHex);
    }
  }

  ctx.restore?.();
  return { drawn: true, tier: spec.tier, beamHeight: spec.beamHeight };
}

export function drawLootDropBurstGroundEffect(ctx, ef, sx, sy) {
  if (!ctx) return false;
  const tier = normalizeLootPillarRarity(ef?.rarity ?? 'legend');
  const maxLife = Math.max(0.1, Number(ef?.maxLife) || 1.6);
  const t = Math.max(0, Math.min(1, 1 - (Number(ef?.life) || 0) / maxLife));
  const fade = Math.max(0, 1 - t);
  const snapX = Math.round(Number(sx) || 0);
  const snapY = Math.round(Number(sy) || 0);

  const primaryKey = tier === 'hero' ? 'arcane_violet' : 'gold_legend';
  const secondaryKey = tier === 'hero' ? 'arcane_azure' : 'flame_amber';
  const coreKey = 'holy_ivory';

  ctx.save?.();
  if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
    const outerRx = Math.round((tier === 'legend' ? 20 : 15) + t * (tier === 'legend' ? 42 : 28));
    const outerRy = Math.round(outerRx * 0.48);
    ctx.strokeStyle = rgbaKey(primaryKey, fade * 0.9);
    ctx.lineWidth = tier === 'legend' ? 3 : 2.2;
    ctx.beginPath();
    ctx.ellipse(snapX, snapY, outerRx, outerRy, 0, 0, Math.PI * 2);
    ctx.stroke?.();

    const innerRx = Math.max(6, Math.round(outerRx * 0.56));
    ctx.strokeStyle = rgbaKey(coreKey, fade * 0.82);
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.ellipse(snapX, snapY, innerRx, Math.round(innerRx * 0.48), 0, 0, Math.PI * 2);
    ctx.stroke?.();
  }

  if (typeof ctx.fillRect === 'function') {
    const beamW = Math.max(4, Math.round((tier === 'legend' ? 32 : 22) * (1 - t * 0.72)));
    const beamH = Math.round((tier === 'legend' ? 168 : 112) + t * 26);
    if (typeof ctx.createLinearGradient === 'function') {
      const grad = ctx.createLinearGradient(snapX, snapY, snapX, snapY - beamH);
      grad.addColorStop(0, rgbaKey(primaryKey, 0.58 * fade));
      grad.addColorStop(0.5, rgbaKey(secondaryKey, 0.34 * fade));
      grad.addColorStop(1, rgbaKey(primaryKey, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(Math.round(snapX - beamW * 0.5), snapY - beamH, beamW, beamH);
    } else {
      ctx.globalAlpha = Number((0.48 * fade).toFixed(3));
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY[primaryKey];
      ctx.fillRect(Math.round(snapX - beamW * 0.5), snapY - beamH, beamW, beamH);
    }

    const coreW = Math.max(2, Math.round(beamW * 0.38));
    ctx.globalAlpha = Number((0.86 * fade).toFixed(3));
    ctx.fillStyle = VALTRA_PALETTE_BY_KEY[coreKey];
    ctx.fillRect(Math.round(snapX - coreW * 0.5), snapY - Math.round(beamH * 0.9), coreW, Math.round(beamH * 0.9));

    const sparkCnt = tier === 'legend' ? 6 : 4;
    for (let i = 0; i < sparkCnt; i += 1) {
      const ang = (i / sparkCnt) * Math.PI * 2 + t * 2.5;
      const sxOff = Math.round(Math.cos(ang) * (8 + t * 22));
      const syOff = Math.round(12 + t * (54 + (i % 3) * 24));
      ctx.globalAlpha = Number((fade * 0.9).toFixed(3));
      ctx.fillStyle = i % 2 === 0 ? VALTRA_PALETTE_BY_KEY[coreKey] : VALTRA_PALETTE_BY_KEY[primaryKey];
      ctx.fillRect(snapX + sxOff - 1, snapY - syOff, 3, 3);
    }
  }
  ctx.restore?.();
  return true;
}

/* ==========================================================================
   2. 고강화(+7 ~ +30) 직업별 무기 검기(Blade Qi) 오라 규격 및 렌더러
   ========================================================================== */

export function resolveWeaponArchetypeByClass(classId = 'knight', isPolymorphed = false) {
  if (isPolymorphed) return 'greatsword';
  const cid = String(classId || 'knight').trim().toLowerCase();
  if (cid === 'elf') return 'longbow';
  if (cid === 'wizard') return 'staff';
  if (cid === 'dark') return 'twinblade';
  return 'greatsword';
}

export function resolveWeaponBladeAuraSpec({
  weaponEnchant = 0,
  classId = 'knight',
  isPolymorphed = false,
  tacticalFormId = null
} = {}) {
  const enchant = Math.max(0, Math.min(30, Math.floor(Number(weaponEnchant) || 0)));
  const weaponArchetype = resolveWeaponArchetypeByClass(classId, isPolymorphed);
  if (enchant < 7) {
    return {
      active: false,
      enchant,
      tier: 'none',
      weaponArchetype,
      sparkCount: 0,
      bladeLengthPx: 0,
      hasTipCrossFlare: false,
      hasFootResonance: false,
      hasDualWave: false
    };
  }

  const visualFormId = resolveVisualTacticalFormId(tacticalFormId);
  const formScale = visualFormId ? 1.18 : isPolymorphed ? 1.12 : 1.0;

  if (enchant === 7) {
    return {
      active: true,
      enchant,
      tier: 'azure_frost',
      weaponArchetype,
      outerKey: 'arcane_azure',
      midKey: 'steel_gleam',
      accentKey: 'cloth_indigo',
      coreKey: 'holy_ivory',
      intensity: 0.70,
      bladeLengthPx: Math.round(22 * formScale),
      sparkCount: 2,
      hasTipCrossFlare: false,
      hasFootResonance: false,
      hasDualWave: false
    };
  }

  if (enchant === 8) {
    return {
      active: true,
      enchant,
      tier: 'crimson_ember',
      weaponArchetype,
      outerKey: 'blood_crimson',
      midKey: 'blood_scarlet',
      accentKey: 'flame_amber',
      coreKey: 'holy_ivory',
      intensity: 0.80,
      bladeLengthPx: Math.round(25 * formScale),
      sparkCount: 3,
      hasTipCrossFlare: false,
      hasFootResonance: false,
      hasDualWave: false
    };
  }

  if (enchant === 9) {
    return {
      active: true,
      enchant,
      tier: 'golden_radiance',
      weaponArchetype,
      outerKey: 'flame_amber',
      midKey: 'gold_legend',
      accentKey: 'gold_antique',
      coreKey: 'holy_ivory',
      intensity: 0.90,
      bladeLengthPx: Math.round(28 * formScale),
      sparkCount: 4,
      hasTipCrossFlare: true,
      hasFootResonance: false,
      hasDualWave: false
    };
  }

  if (enchant < 15) {
    return {
      active: true,
      enchant,
      tier: 'arcane_phantom',
      weaponArchetype,
      outerKey: 'arcane_violet',
      midKey: 'arcane_azure',
      accentKey: 'gold_legend',
      coreKey: 'holy_ivory',
      intensity: 0.96,
      bladeLengthPx: Math.round(31 * formScale),
      sparkCount: 5,
      hasTipCrossFlare: true,
      hasFootResonance: false,
      hasDualWave: true
    };
  }

  return {
    active: true,
    enchant,
    tier: 'mythic_archon',
    weaponArchetype,
    outerKey: 'blood_scarlet',
    midKey: 'gold_legend',
    accentKey: 'arcane_violet',
    coreKey: 'holy_ivory',
    intensity: 1.0,
    bladeLengthPx: Math.round(35 * formScale),
    sparkCount: 6,
    hasTipCrossFlare: true,
    hasFootResonance: true,
    hasDualWave: true
  };
}

function strokeEnergySegment(ctx, x0, y0, x1, y1, outerCol, midCol, coreCol, widthScale = 1) {
  if (typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function' && typeof ctx.stroke === 'function') {
    ctx.lineCap = 'round';
    ctx.strokeStyle = outerCol;
    ctx.lineWidth = 6.2 * widthScale;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    ctx.strokeStyle = midCol;
    ctx.lineWidth = 3.4 * widthScale;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    ctx.strokeStyle = coreCol;
    ctx.lineWidth = 1.5 * widthScale;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    return;
  }

  if (typeof ctx.fillRect === 'function') {
    const steps = 6;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const px = Math.round(x0 + (x1 - x0) * t);
      const py = Math.round(y0 + (y1 - y0) * t);
      ctx.fillStyle = midCol;
      ctx.fillRect(px - 2, py - 2, 4, 4);
      ctx.fillStyle = coreCol;
      ctx.fillRect(px - 1, py - 1, 2, 2);
    }
  }
}

export function drawWeaponBladeAura(ctx, options = {}) {
  if (!ctx || options.powerSave) {
    return { drawn: false, tier: 'none', skippedByPowerSave: Boolean(options.powerSave) };
  }

  const spec = resolveWeaponBladeAuraSpec({
    weaponEnchant: options.weaponEnchant,
    classId: options.classId,
    isPolymorphed: options.isPolymorphed,
    tacticalFormId: options.tacticalFormId
  });
  if (!spec.active) {
    return { drawn: false, tier: 'none', skippedByPowerSave: false };
  }

  const drawX = Math.round(Number(options.drawX) || 0);
  const drawY = Math.round(Number(options.drawY) || 0);
  const facing = Number(options.facing) < 0 ? -1 : 1;
  const worldTime = Number(options.worldTime) || 0;
  const actionKey = String(options.actionKey || 'idle');
  const atkProgress = Math.max(0, Math.min(1, Number(options.attackProgress) || 0));
  const meta = options.meta || {};

  const isTactical = Boolean(resolveVisualTacticalFormId(options.tacticalFormId));
  const baseOffX = Math.round((Number(meta.weaponAuraOffsetX) || 18) * (isTactical ? 1.22 : 1));
  const baseOffY = Math.round((Number(meta.weaponAuraOffsetY) || 36) * (isTactical ? 1.28 : 1));
  const handX = drawX + facing * baseOffX;
  const handY = drawY - baseOffY;

  const pulse = 0.5 + 0.5 * Math.sin(worldTime * 8.4);
  const outerRgba = rgbaKey(spec.outerKey, 0.34 * spec.intensity + pulse * 0.1);
  const midRgba = rgbaKey(spec.midKey, 0.66 * spec.intensity + pulse * 0.12);
  const accentHex = VALTRA_PALETTE_BY_KEY[spec.accentKey];
  const midHex = VALTRA_PALETTE_BY_KEY[spec.midKey];
  const coreHex = VALTRA_PALETTE_BY_KEY[spec.coreKey];

  ctx.save?.();

  // 1) +15 이상 신화 검기 발밑 공명 오라 링
  if (spec.hasFootResonance && typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
    const footRx = (Number(meta.shadowRx) || 19) + 5 + pulse * 2.5;
    const footRy = (Number(meta.shadowRy) || 9) + 2.5 + pulse * 1.2;
    ctx.strokeStyle = rgbaKey(spec.midKey, 0.42 + pulse * 0.16);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(drawX, drawY, footRx, footRy, 0, 0, Math.PI * 2);
    ctx.stroke?.();
  }

  // 2) 무기 중심 소프트 발광 후광 (방사형 그라디언트 지원 시)
  if (typeof ctx.createRadialGradient === 'function' && typeof ctx.arc === 'function') {
    const haloR = Math.round(18 + spec.bladeLengthPx * 0.42 + pulse * 3);
    const grad = ctx.createRadialGradient(handX, handY - 4, 2, handX, handY - 4, haloR);
    grad.addColorStop(0, rgbaKey(spec.coreKey, 0.40 * spec.intensity));
    grad.addColorStop(0.42, rgbaKey(spec.midKey, 0.28 * spec.intensity));
    grad.addColorStop(1, rgbaKey(spec.outerKey, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(handX, handY - 4, haloR, 0, Math.PI * 2);
    ctx.fill?.();
  }

  // 3) 직업 무기 형상별 검기(Blade Qi) 외곽선 & 코어 에너지 스트로크
  let tipX = handX + facing * 12;
  let tipY = handY - 18;

  if (spec.weaponArchetype === 'twinblade') {
    // 그림자 암살자 쌍검: 전방 주무기 검기 + 후방 역수 보조검 검기 동시 발광
    const swingTilt = actionKey === 'attack' ? Math.sin(atkProgress * Math.PI) * 0.75 : 0;
    const mainAng = -Math.PI * 0.32 + swingTilt;
    const len = Math.round(spec.bladeLengthPx * 0.78);
    tipX = Math.round(handX + facing * Math.cos(mainAng) * len);
    tipY = Math.round(handY + Math.sin(mainAng) * len);
    strokeEnergySegment(ctx, handX - facing * 2, handY + 3, tipX, tipY, outerRgba, midRgba, coreHex, 0.88);

    const offHandX = drawX - facing * Math.round(baseOffX * 0.62);
    const offHandY = handY + 5;
    const offTipX = Math.round(offHandX - facing * len * 0.74);
    const offTipY = Math.round(offHandY - len * 0.52);
    strokeEnergySegment(
      ctx,
      offHandX,
      offHandY,
      offTipX,
      offTipY,
      outerRgba,
      spec.hasDualWave ? rgbaKey(spec.accentKey, 0.62) : midRgba,
      coreHex,
      0.78
    );
  } else if (spec.weaponArchetype === 'longbow') {
    // 숲의 엘프 장궁: 상·하 활대 마력 호 + 시위에 메겨진 정령 화살촉 광채
    const limbSpan = Math.round(spec.bladeLengthPx * 0.56);
    const upperTipX = handX - facing * 3;
    const upperTipY = handY - limbSpan;
    const lowerTipX = handX - facing * 3;
    const lowerTipY = handY + Math.round(limbSpan * 0.85);
    strokeEnergySegment(ctx, handX + facing * 4, handY, upperTipX, upperTipY, outerRgba, midRgba, coreHex, 0.82);
    strokeEnergySegment(ctx, handX + facing * 4, handY, lowerTipX, lowerTipY, outerRgba, midRgba, coreHex, 0.82);
    tipX = handX + facing * Math.round(spec.bladeLengthPx * 0.52);
    tipY = handY - 2;
    strokeEnergySegment(ctx, handX - facing * 2, handY - 1, tipX, tipY, outerRgba, midRgba, coreHex, 0.72);
  } else if (spec.weaponArchetype === 'staff') {
    // 흑마법사 지팡이: 마력 도관 샤프트 + 정점 비전 보주 코로나 & 궤도 룬 입자
    const crownY = handY - Math.round(spec.bladeLengthPx * 0.68);
    tipX = handX + facing * 3;
    tipY = crownY;
    strokeEnergySegment(ctx, handX - facing * 2, handY + 10, tipX, tipY, outerRgba, midRgba, coreHex, 0.78);
    if (typeof ctx.ellipse === 'function' && typeof ctx.beginPath === 'function') {
      const orbR = 6 + pulse * 2;
      ctx.strokeStyle = midRgba;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(tipX, tipY, orbR, orbR, 0, 0, Math.PI * 2);
      ctx.stroke?.();
    }
  } else {
    // 철갑기사·전술 형상 양손대검: 사선 대검 검기 날 + 공격 스윙 시 전방 검기 호
    const swingAng =
      actionKey === 'attack'
        ? -Math.PI * 0.48 + atkProgress * Math.PI * 0.68
        : -Math.PI * 0.36 + Math.sin(worldTime * 3.2) * 0.05;
    const bx0 = handX - facing * 3;
    const by0 = handY + 4;
    tipX = Math.round(bx0 + facing * Math.cos(swingAng) * spec.bladeLengthPx);
    tipY = Math.round(by0 + Math.sin(swingAng) * spec.bladeLengthPx);
    strokeEnergySegment(ctx, bx0, by0, tipX, tipY, outerRgba, midRgba, coreHex, 1.0);

    if (spec.hasDualWave) {
      const waveOff = Math.round(Math.sin(worldTime * 11) * 2.5);
      strokeEnergySegment(
        ctx,
        bx0,
        by0 - 2,
        tipX + facing * 2,
        tipY + waveOff,
        rgbaKey(spec.accentKey, 0.36),
        rgbaKey(spec.accentKey, 0.58),
        coreHex,
        0.64
      );
    }
  }

  // 4) 공격 모션 중 검기 초승달 슬래시 잔영 (검기 파동)
  if (
    actionKey === 'attack' &&
    typeof ctx.arc === 'function' &&
    typeof ctx.beginPath === 'function' &&
    typeof ctx.stroke === 'function'
  ) {
    const slashR = Math.round(16 + spec.bladeLengthPx * 0.45);
    const startA = facing > 0 ? -Math.PI * 0.48 : Math.PI * 0.52;
    const endA = facing > 0 ? Math.PI * 0.42 : Math.PI * 1.48;
    ctx.strokeStyle = rgbaKey(spec.midKey, 0.72);
    ctx.lineWidth = spec.enchant >= 15 ? 3.4 : 2.6;
    ctx.beginPath();
    ctx.arc(handX + facing * 4, handY - 2, slashR, startA, endA);
    ctx.stroke();
  }

  // 5) 검 끝 십자 스타플레어(+9+) & 검신을 타고 피어오르는 검기 불꽃 스파크
  if (typeof ctx.fillRect === 'function') {
    if (spec.hasTipCrossFlare) {
      drawPixelStarFlare(ctx, tipX, tipY, spec.enchant >= 15 ? 5 : 4, midHex, coreHex);
    }
    for (let s = 0; s < spec.sparkCount; s += 1) {
      const cycle = ((worldTime * (1.5 + s * 0.22) + s * 0.31) % 1 + 1) % 1;
      const px = Math.round(
        handX + (tipX - handX) * cycle + Math.sin(worldTime * 9 + s * 2.1) * 3
      );
      const py = Math.round(handY + (tipY - handY) * cycle - cycle * 7);
      ctx.globalAlpha = Number(((1 - cycle) * 0.9).toFixed(3));
      ctx.fillStyle = s % 3 === 0 ? coreHex : s % 2 === 0 ? midHex : accentHex;
      const sz = spec.enchant >= 15 && s === 0 ? 3 : 2;
      ctx.fillRect(px - 1, py - 1, sz, sz);
    }
    ctx.globalAlpha = 1;
  }

  ctx.restore?.();
  return {
    drawn: true,
    tier: spec.tier,
    enchant: spec.enchant,
    weaponArchetype: spec.weaponArchetype
  };
}
