/* ==========================================================================
   companionSprites.js - VALTRA_PALETTE_32 전용 4종 동행체 절차적 픽셀 렌더러
   - 외부 PNG 시트 의존 0건 (브라우저 Canvas & 헤드리스 렌더러 공통 호환)
   - 모든 픽셀·그림자·보조 타격 이펙트는 32색 고정 팔레트(VALTRA_PALETTE_32)만 사용
   - OLED 블랙 절전(powerSave) 활성 시 동행체 및 보조 이펙트 드로우 완전 생략
   ========================================================================== */

import {
  DEFAULT_GLYPH_TO_INDEX,
  VALTRA_PALETTE_BY_KEY,
  VALTRA_PALETTE_INDEX
} from './palette.js';
import { resolveCompanionAtlasKey } from '../gfx/atlasManifest.js';

const COMPANION_PORTRAIT_THEMES = Object.freeze({
  ash_wolf_familiar: Object.freeze({ top: '#242c34', bot: '#0c1014', trim: '#c7b28a' }),
  abyss_bone_sentinel: Object.freeze({ top: '#261a38', bot: '#090812', trim: '#9333ea' }),
  verdant_wind_spirit: Object.freeze({ top: '#143229', bot: '#07120e', trim: '#34d399' }),
  hellfire_ember_spirit: Object.freeze({ top: '#3a1a14', bot: '#120807', trim: '#f59e0b' })
});

// 14x14 2프레임(idle_0, idle_1) 절차적 도트 매트릭스 (DEFAULT_GLYPH_TO_INDEX 문자만 사용)
export const COMPANION_SPRITE_SPECS = Object.freeze({
  ash_wolf_familiar: Object.freeze({
    id: 'ash_wolf_familiar',
    archetype: 'familiar',
    element: 'physical',
    primaryKey: 'steel_gleam',
    accentKey: 'flame_amber',
    hoverBaseY: -4,
    bobAmpPx: 1.8,
    bobFreq: 4.8,
    frames: Object.freeze([
      Object.freeze([
        '..11......11..',
        '.1HI1....1IH1.',
        '.1GHI1111IHG1.',
        '.1GHIIIIIIHG1.',
        '1CGHIQ11QIHGC1',
        '1CGHII22IIHGC1',
        '.1CGHIIIIHGC1.',
        '..11GGHHGG11..',
        '.1CGHHHHHHGC1.',
        '1IHCGGGGGGCH1.',
        '11.1GG11GG1...',
        '...1H1..1H1...',
        '...121..121...',
        '..............'
      ]),
      Object.freeze([
        '..11......11..',
        '.1HI1....1IH1.',
        '.1GHI1111IHG1.',
        '.1GHIIIIIIHG1.',
        '1CGHIT11TIHGC1',
        '1CGHII22IIHGC1',
        '.1CGHIIIIHGC1.',
        '.1I1GGHHGG11..',
        '1IHGHHHHHHGC1.',
        '.11CGGGGGGCH1.',
        '...1GG11GG1...',
        '..1H1....1H1..',
        '..121....121..',
        '..............'
      ])
    ])
  }),

  abyss_bone_sentinel: Object.freeze({
    id: 'abyss_bone_sentinel',
    archetype: 'familiar',
    element: 'dark',
    primaryKey: 'arcane_violet',
    accentKey: 'bone_parchment',
    hoverBaseY: -13,
    bobAmpPx: 2.6,
    bobFreq: 3.3,
    frames: Object.freeze([
      Object.freeze([
        '.1S1......1S1.',
        '1SM11111111MS1',
        '.11MMMMMMMM11.',
        '..1MMMMMMMM1..',
        '..1M1U11U1M1..',
        '..1M1VMMV1M1..',
        '...1MM11MM1...',
        '..1J1M11M1J1..',
        '.1JUJ1111JUJ1.',
        '.1JUUJSSJUUJ1.',
        '..1JUUUUUUJ1..',
        '...14UUUU41...',
        '....141141....',
        '.....1..1.....'
      ]),
      Object.freeze([
        '.1T1......1T1.',
        '1SM11111111MS1',
        '.11MMMMMMMM11.',
        '..1MMMMMMMM1..',
        '..1M1V11V1M1..',
        '..1M1UMMU1M1..',
        '...1MM11MM1...',
        '.1JU1M11M1UJ1.',
        '1JUUJ1111JUUJ1',
        '.1JUUJTTJUUJ1.',
        '..1JUUUUUUJ1..',
        '...14UVVU41...',
        '....14..41....',
        '..............'
      ])
    ])
  }),

  verdant_wind_spirit: Object.freeze({
    id: 'verdant_wind_spirit',
    archetype: 'spirit',
    element: 'wind',
    primaryKey: 'venom_emerald',
    accentKey: 'holy_ivory',
    hoverBaseY: -24,
    bobAmpPx: 3.6,
    bobFreq: 3.9,
    frames: Object.freeze([
      Object.freeze([
        '.....1WW1.....',
        '...11WTTW11...',
        '..1AWTTTTWA1..',
        '.19WTWWWWWT91.',
        '1W9WTV11VTW9W1',
        '1WTWWWWWWWWWT1',
        '.19WWWWWWWW91.',
        '..1AWWTTWWA1..',
        '.19A1WWWW1A91.',
        '1WA1.1WW1.1AW1',
        '.11..1AA1..11.',
        '......191.....',
        '......18......',
        '..............'
      ]),
      Object.freeze([
        '....1WWWW1....',
        '..1AWTTTTWA1..',
        '.19WTWWWWWT91.',
        '1WAWTWWWWWTWA1',
        '1WTWTV11VTWTW1',
        '.19WWWWWWWW91.',
        '..1AWWTTWWA1..',
        '.1WA1WWWW1AW1.',
        '1WT1.1WW1.1TW1',
        '.11...1A1..11.',
        '.....191......',
        '......18......',
        '..............',
        '..............'
      ])
    ])
  }),

  hellfire_ember_spirit: Object.freeze({
    id: 'hellfire_ember_spirit',
    archetype: 'spirit',
    element: 'fire',
    primaryKey: 'flame_amber',
    accentKey: 'blood_scarlet',
    hoverBaseY: -23,
    bobAmpPx: 3.4,
    bobFreq: 4.4,
    frames: Object.freeze([
      Object.freeze([
        '.....1Q1......',
        '...11QSQ11....',
        '..1OQSTTSQO1..',
        '.1NQSTTTTTSQN1',
        '.1OPQ1TT1QPO1.',
        '1NOPQSTTSQPON1',
        '1NOQQSSSSQQON1',
        '.1NOPQQQQPON1.',
        '..1NOOPPPON1..',
        '...1NNOOON1...',
        '....11NN11....',
        '...1Q1..1P1...',
        '..............',
        '..............'
      ]),
      Object.freeze([
        '......1S1.....',
        '....11STQ11...',
        '..1OQSTTTSQO1.',
        '.1NQSTTTTTSQN1',
        '1NOPQ1SS1QPON1',
        '1NOQQSTTSQQON1',
        '.1NOPQSSQPON1.',
        '..1NOPQQPON1..',
        '...1NOPPON1...',
        '....1NOON1....',
        '..1P1.11..1Q1.',
        '..............',
        '..............',
        '..............'
      ])
    ])
  })
});

function compileMatrixRuns(rows) {
  const height = rows.length;
  const width = rows[0]?.length || 14;
  const runs = [];
  for (let y = 0; y < height; y += 1) {
    const row = rows[y] || '';
    let x = 0;
    while (x < width) {
      const ch = row[x] || '.';
      const palIdx = DEFAULT_GLYPH_TO_INDEX[ch] || 0;
      if (palIdx <= 0) {
        x += 1;
        continue;
      }
      let endX = x + 1;
      while (endX < width && (DEFAULT_GLYPH_TO_INDEX[row[endX] || '.'] || 0) === palIdx) {
        endX += 1;
      }
      const color = VALTRA_PALETTE_INDEX[palIdx];
      if (color) {
        runs.push(Object.freeze({ x, y, w: endX - x, color }));
      }
      x = endX;
    }
  }
  return Object.freeze({ width, height, runs: Object.freeze(runs) });
}

const COMPILED_COMPANION_FRAMES = Object.freeze(
  Object.fromEntries(
    Object.entries(COMPANION_SPRITE_SPECS).map(([id, spec]) => [
      id,
      Object.freeze(spec.frames.map((rows) => compileMatrixRuns(rows)))
    ])
  )
);

export function computeCompanionFollowScreenOffset({
  companionId,
  ownerFacing = 1,
  worldTime = 0,
  attackAnimTimer = 0
} = {}) {
  const spec = COMPANION_SPRITE_SPECS[companionId] || COMPANION_SPRITE_SPECS.ash_wolf_familiar;
  const faceSign = Number(ownerFacing) < 0 ? -1 : 1;
  const t = Number.isFinite(Number(worldTime)) ? Number(worldTime) : 0;
  const isSpirit = spec.archetype === 'spirit';

  const baseX = -faceSign * (isSpirit ? 21 : 24);
  const driftX = isSpirit ? Math.cos(t * 2.3) * 2.4 : Math.cos(t * 2.8) * 1.2;
  const bobY =
    spec.id === 'ash_wolf_familiar'
      ? -Math.abs(Math.sin(t * spec.bobFreq)) * spec.bobAmpPx
      : Math.sin(t * spec.bobFreq) * spec.bobAmpPx;

  const atkRem = Math.max(0, Math.min(0.35, Number(attackAnimTimer) || 0));
  const lungeRatio = atkRem > 0 ? Math.sin((atkRem / 0.28) * Math.PI) : 0;
  const lungeX = faceSign * Math.round(lungeRatio * 8);
  const lungeY = -Math.round(lungeRatio * 3);

  return {
    offsetX: Math.round(baseX + driftX + lungeX),
    offsetY: Math.round(spec.hoverBaseY + bobY + lungeY),
    groundOffsetY: Math.round(isSpirit ? -2 : 0),
    faceSign
  };
}

export function drawProceduralCompanion(
  ctx,
  companionId,
  ownerSx,
  ownerSy,
  {
    facing = 1,
    worldTime = 0,
    attackAnimTimer = 0,
    scale = 2,
    contactShadowStamp = null,
    powerSave = false,
    centered = false
  } = {}
) {
  if (!ctx || typeof ctx.fillRect !== 'function' || powerSave) {
    return { drawn: false, pixelsDrawn: 0 };
  }
  const spec = COMPANION_SPRITE_SPECS[companionId];
  const compiledFrames = COMPILED_COMPANION_FRAMES[companionId];
  if (!spec || !compiledFrames || compiledFrames.length === 0) {
    return { drawn: false, pixelsDrawn: 0 };
  }

  const pxScale = Math.max(1, Math.round(Number(scale) || 2));
  const t = Number.isFinite(Number(worldTime)) ? Math.abs(Number(worldTime)) : 0;
  const frameIdx = Math.floor(t * 3.6) % compiledFrames.length;
  const frame = compiledFrames[frameIdx];
  const faceSign = Number(facing) < 0 ? -1 : 1;

  let anchorX = Math.round(Number(ownerSx) || 0);
  let anchorY = Math.round(Number(ownerSy) || 0);
  let shadowY = anchorY;

  if (!centered) {
    const follow = computeCompanionFollowScreenOffset({
      companionId,
      ownerFacing: faceSign,
      worldTime: t,
      attackAnimTimer
    });
    anchorX += follow.offsetX;
    shadowY = anchorY + follow.groundOffsetY;
    anchorY += follow.offsetY;
  }

  const spriteW = frame.width * pxScale;
  const spriteH = frame.height * pxScale;
  const leftX = Math.round(anchorX - spriteW * 0.5);
  const topY = centered ? Math.round(anchorY - spriteH * 0.5) : Math.round(anchorY - spriteH);

  let rectCount = 0;

  // 발밑 오프스크린 접지 그림자 스탬프 + 픽셀 그림자 (오직 VALTRA_PALETTE_32 색상만 사용)
  if (!centered) {
    if (
      contactShadowStamp &&
      typeof ctx.drawImage === 'function' &&
      contactShadowStamp.width > 0
    ) {
      const stamp = contactShadowStamp;
      const dw = Math.round(9 * Math.min(2, pxScale));
      const dh = Math.round(4.5 * Math.min(2, pxScale));
      ctx.save?.();
      if ('globalAlpha' in ctx) ctx.globalAlpha = 0.42;
      ctx.drawImage(
        stamp,
        0,
        0,
        stamp.width,
        stamp.height,
        Math.round(anchorX - dw * 0.5),
        Math.round(shadowY - dh * 0.5),
        dw,
        dh
      );
      ctx.restore?.();
    }
    ctx.save?.();
    if ('globalAlpha' in ctx) ctx.globalAlpha = 0.44;
    ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
    ctx.fillRect(anchorX - 7 * Math.min(2, pxScale) * 0.5, shadowY - 1, 7 * Math.min(2, pxScale), 3);
    ctx.fillStyle = VALTRA_PALETTE_BY_KEY.shadow_obsidian;
    ctx.fillRect(anchorX - 5 * Math.min(2, pxScale) * 0.5, shadowY - 2, 5 * Math.min(2, pxScale), 2);
    rectCount += 2;
    ctx.restore?.();
  }

  for (let i = 0; i < frame.runs.length; i += 1) {
    const run = frame.runs[i];
    const drawRunX =
      faceSign >= 0
        ? leftX + run.x * pxScale
        : leftX + (frame.width - run.x - run.w) * pxScale;
    const drawRunY = topY + run.y * pxScale;
    ctx.fillStyle = run.color;
    ctx.fillRect(drawRunX, drawRunY, run.w * pxScale, pxScale);
    rectCount += 1;
  }

  return {
    drawn: true,
    pixelsDrawn: rectCount,
    anchorX,
    anchorY
  };
}

export function drawCompanionAssistEffect(
  ctx,
  fx,
  worldToScreenFn,
  { powerSave = false } = {}
) {
  if (!ctx || !fx || typeof worldToScreenFn !== 'function' || powerSave) {
    return false;
  }
  const maxLife = Math.max(0.05, Number(fx.maxLife) || 0.24);
  const progress = Math.max(0, Math.min(1, 1 - (Number(fx.life) || 0) / maxLife));
  const fromPos = worldToScreenFn(Number(fx.fromX ?? fx.x), Number(fx.fromY ?? fx.y));
  const toPos = worldToScreenFn(Number(fx.x), Number(fx.y));
  const startX = Math.round(fromPos.sx);
  const startY = Math.round(fromPos.sy - 20);
  const endX = Math.round(toPos.sx);
  const endY = Math.round(toPos.sy - 22);

  const primaryCol =
    fx.element === 'fire'
      ? VALTRA_PALETTE_BY_KEY.flame_amber
      : fx.element === 'wind'
        ? VALTRA_PALETTE_BY_KEY.venom_emerald
        : fx.element === 'dark'
          ? VALTRA_PALETTE_BY_KEY.arcane_violet
          : VALTRA_PALETTE_BY_KEY.steel_gleam;
  const coreCol =
    fx.element === 'fire'
      ? VALTRA_PALETTE_BY_KEY.blood_scarlet
      : fx.element === 'wind'
        ? VALTRA_PALETTE_BY_KEY.holy_ivory
        : fx.element === 'dark'
          ? VALTRA_PALETTE_BY_KEY.arcane_azure
          : VALTRA_PALETTE_BY_KEY.holy_ivory;

  ctx.save?.();
  if ('globalAlpha' in ctx) {
    ctx.globalAlpha = Math.max(0.18, 1 - progress * 0.75);
  }

  if (typeof ctx.fillRect === 'function') {
    const steps = 4;
    for (let s = 0; s <= steps; s += 1) {
      const u = Math.min(1, progress * 0.55 + (s / steps) * 0.45);
      const px = Math.round(startX + (endX - startX) * u);
      const py = Math.round(startY + (endY - startY) * u);
      const sz = s === steps ? 6 : 4;
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
      ctx.fillRect(px - Math.floor(sz * 0.5) - 1, py - Math.floor(sz * 0.5) - 1, sz + 2, sz + 2);
      ctx.fillStyle = s === steps ? coreCol : primaryCol;
      ctx.fillRect(px - Math.floor(sz * 0.5), py - Math.floor(sz * 0.5), sz, sz);
    }

    const burstSpread = Math.round(4 + progress * 10);
    ctx.fillStyle = primaryCol;
    ctx.fillRect(endX - burstSpread, endY - 1, 4, 3);
    ctx.fillRect(endX + burstSpread - 4, endY - 1, 4, 3);
    ctx.fillRect(endX - 1, endY - burstSpread, 3, 4);
    ctx.fillRect(endX - 1, endY + burstSpread - 4, 3, 4);
  }

  ctx.restore?.();
  return true;
}

export function drawCompanionPortraitToCanvas(canvas, companionId, { worldTime = 0 } = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return false;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.fillRect !== 'function') return false;
  const w = Number(canvas.width) || 36;
  const h = Number(canvas.height) || 36;
  ctx.imageSmoothingEnabled = false;
  if (typeof ctx.clearRect === 'function') {
    ctx.clearRect(0, 0, w, h);
  }
  const scale = w >= 40 ? 2 : 2;
  const res = drawProceduralCompanion(ctx, companionId, Math.round(w * 0.5), Math.round(h * 0.52), {
    facing: 1,
    worldTime,
    scale,
    powerSave: false,
    centered: true
  });
  return res.drawn;
}

/**
 * [Track B] 외부 고디테일 동행 아틀라스(80x80 셀) 우선 렌더링 + 미로드/오프라인 시 32색 절차적 폴백
 */
export function drawCompanionSmart(
  ctx,
  companionId,
  ownerSx,
  ownerSy,
  {
    atlasLoader = null,
    facing = 1,
    ownerMoving = false,
    worldTime = 0,
    attackAnimTimer = 0,
    scale = 2,
    contactShadowStamp = null,
    powerSave = false
  } = {}
) {
  if (!ctx || powerSave) {
    return { drawn: false, mode: 'skipped' };
  }
  const atlasKey = resolveCompanionAtlasKey(companionId);
  if (atlasLoader && atlasKey) {
    atlasLoader.ensureLoaded?.(atlasKey);
    const ready = atlasLoader.getReadySurface?.(atlasKey);
    if (ready?.surface && typeof ctx.drawImage === 'function') {
      const faceSign = Number(facing) < 0 ? -1 : 1;
      const t = Number.isFinite(Number(worldTime)) ? Math.abs(Number(worldTime)) : 0;
      const spec = COMPANION_SPRITE_SPECS[companionId] || COMPANION_SPRITE_SPECS.ash_wolf_familiar;
      const isSpirit = spec.archetype === 'spirit';

      // 고디테일 80x80 셀 기준 자연스러운 측면 호위 간격
      const follow = computeCompanionFollowScreenOffset({
        companionId,
        ownerFacing: faceSign,
        worldTime: t,
        attackAnimTimer
      });
      const extraSideX = -faceSign * (isSpirit ? 8 : 11);
      const anchorX = Math.round((Number(ownerSx) || 0) + follow.offsetX + extraSideX);
      const groundY = Math.round((Number(ownerSy) || 0) + follow.groundOffsetY + 2);
      const hoverLift = isSpirit ? Math.round(follow.offsetY * 0.42) : Math.round(follow.offsetY * 0.35);
      const drawY = groundY + hoverLift;

      // 접지 그림자 타원
      if (contactShadowStamp && contactShadowStamp.width > 0) {
        const dw = isSpirit ? 22 : 28;
        const dh = isSpirit ? 10 : 12;
        ctx.save?.();
        if ('globalAlpha' in ctx) ctx.globalAlpha = isSpirit ? 0.34 : 0.46;
        ctx.drawImage(
          contactShadowStamp,
          0,
          0,
          contactShadowStamp.width,
          contactShadowStamp.height,
          Math.round(anchorX - dw * 0.5),
          Math.round(groundY - dh * 0.5),
          dw,
          dh
        );
        ctx.restore?.();
      } else if (typeof ctx.ellipse === 'function') {
        ctx.save?.();
        if ('globalAlpha' in ctx) ctx.globalAlpha = isSpirit ? 0.32 : 0.45;
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
        ctx.beginPath();
        ctx.ellipse(anchorX, groundY, isSpirit ? 11 : 14, isSpirit ? 5 : 6, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore?.();
      }

      const atkRem = Math.max(0, Number(attackAnimTimer) || 0);
      const action = atkRem > 0 ? 'attack' : ownerMoving ? 'move' : 'idle';
      const progress =
        atkRem > 0 ? Math.max(0, Math.min(0.999, 1 - atkRem / 0.32)) : null;
      const drawnExt = atlasLoader.drawReadyEntityFrame?.(ctx, atlasKey, {
        action,
        elapsedMs: Math.round(t * 1000),
        progress,
        direction: faceSign < 0 ? 'left' : 'right',
        dx: anchorX,
        dy: drawY
      });
      if (drawnExt) {
        return { drawn: true, mode: 'external', anchorX, anchorY: drawY };
      }
    }
  }

  const fallbackRes = drawProceduralCompanion(ctx, companionId, ownerSx, ownerSy, {
    facing,
    worldTime,
    attackAnimTimer,
    scale,
    contactShadowStamp,
    powerSave
  });
  return { ...fallbackRes, mode: fallbackRes.drawn ? 'procedural' : 'skipped' };
}

/**
 * [Track B] 동행 패널 초상화 스마트 렌더러 (외부 PNG idle[0] 고디테일 초상화 우선 -> 32색 절차적 폴백)
 */
export function drawCompanionPortraitSmart(
  canvas,
  companionId,
  { atlasLoader = null, worldTime = 0 } = {}
) {
  if (!canvas || typeof canvas.getContext !== 'function') return false;
  const atlasKey = resolveCompanionAtlasKey(companionId);
  const ready = atlasLoader && atlasKey ? atlasLoader.getReadySurface?.(atlasKey) : null;
  if (ready?.surface && ready?.entry) {
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.drawImage !== 'function') return false;
    const w = Number(canvas.width) || 44;
    const h = Number(canvas.height) || 44;
    const theme =
      COMPANION_PORTRAIT_THEMES[companionId] || COMPANION_PORTRAIT_THEMES.ash_wolf_familiar;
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

    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'high';
    }
    const cw = ready.entry.cellWidth || 80;
    const ch = ready.entry.cellHeight || 80;
    ctx.drawImage(ready.surface, 4, 4, cw - 8, ch - 8, 2, 2, w - 4, h - 4);

    ctx.strokeStyle = theme.trim;
    ctx.lineWidth = 1;
    ctx.strokeRect?.(0.5, 0.5, w - 1, h - 1);
    return true;
  }
  return drawCompanionPortraitToCanvas(canvas, companionId, { worldTime });
}
