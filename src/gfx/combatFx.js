/* ==========================================================================
   combatFx.js - 32색 팔레트 기반 타격 이펙트 아틀라스, 픽셀 파티클 풀 & 데미지 플로터
   - VALTRA_PALETTE_32 전용 결정론적 오프스크린 베이킹 (slash, pierce, crit, skill)
   - 고정 상한 오브젝트 풀링 (파티클 최대 64, 데미지 플로터 최대 24, 이펙트 최대 24)
   - 1px 심연 다크 외곽선 고가시성 데미지 플로터, 연타 분산 스태거, 헤드리스 안전 폴백
   ========================================================================== */

import {
  VALTRA_PALETTE_32,
  VALTRA_PALETTE_BY_KEY,
  VALTRA_PALETTE_KEY_TO_INDEX,
  isPaletteHex,
  normalizeHexColor
} from '../ui/palette.js';
import {
  createSpriteAtlasRegistry,
  validatePaletteCompliance
} from '../ui/spriteAtlas.js';
import { AOI_RADIUS_TILES, isWithinAoiRadius } from '../net/netConfig.js';
import { resolveFloaterCanvasFontPx } from '../game/viewportCamera.js';
import {
  computeMultiHitFloaterLayout,
  resolveMultiHitStaggerOffsets
} from '../core/combatContract.js';

export const DEFAULT_MAX_PARTICLES = 64;
export const DEFAULT_MAX_FLOATERS = 24;
export const DEFAULT_MAX_HIT_EFFECTS = 24;
export const MAX_FX_PRIMITIVES = 120;
export const MAX_COMBAT_FLOATERS = 48;

export const HIT_FLASH_MIN_SEC = 0.08;
export const HIT_FLASH_MAX_SEC = 0.12;
export const HIT_FLASH_DEFAULT_SEC = 0.11;

export const HIT_EFFECT_TYPES = Object.freeze(['slash', 'pierce', 'crit', 'skill']);

export const HIT_EFFECT_SPECS = Object.freeze({
  slash: Object.freeze({
    id: 'slash',
    sheetId: 'fx_slash',
    frameWidth: 32,
    frameHeight: 32,
    frames: 4,
    frameDuration: 0.045,
    totalDuration: 0.18,
    scale: 2,
    anchorX: 16,
    anchorY: 16
  }),
  pierce: Object.freeze({
    id: 'pierce',
    sheetId: 'fx_pierce',
    frameWidth: 32,
    frameHeight: 32,
    frames: 4,
    frameDuration: 0.042,
    totalDuration: 0.168,
    scale: 2,
    anchorX: 16,
    anchorY: 16
  }),
  crit: Object.freeze({
    id: 'crit',
    sheetId: 'fx_crit',
    frameWidth: 40,
    frameHeight: 40,
    frames: 5,
    frameDuration: 0.048,
    totalDuration: 0.24,
    scale: 2,
    anchorX: 20,
    anchorY: 20
  }),
  skill: Object.freeze({
    id: 'skill',
    sheetId: 'fx_skill',
    frameWidth: 40,
    frameHeight: 40,
    frames: 5,
    frameDuration: 0.052,
    totalDuration: 0.26,
    scale: 2,
    anchorX: 20,
    anchorY: 20
  })
});

export const FLOATER_STYLE_SPECS = Object.freeze({
  normal: Object.freeze({
    style: 'normal',
    fillColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    accentColor: VALTRA_PALETTE_BY_KEY.bone_parchment,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 15,
    life: 0.82,
    liftPx: 36,
    bounce: false
  }),
  damage: Object.freeze({
    style: 'damage',
    fillColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    accentColor: VALTRA_PALETTE_BY_KEY.flame_amber,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 16,
    life: 0.84,
    liftPx: 37,
    bounce: false
  }),
  crit: Object.freeze({
    style: 'crit',
    fillColor: VALTRA_PALETTE_BY_KEY.gold_legend,
    accentColor: VALTRA_PALETTE_BY_KEY.flame_amber,
    highlightColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 22,
    life: 1.05,
    liftPx: 44,
    bounce: true
  }),
  stun: Object.freeze({
    style: 'stun',
    fillColor: VALTRA_PALETTE_BY_KEY.gold_legend,
    accentColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 18,
    life: 0.98,
    liftPx: 40,
    bounce: true
  }),
  bind: Object.freeze({
    style: 'bind',
    fillColor: VALTRA_PALETTE_BY_KEY.venom_emerald,
    accentColor: VALTRA_PALETTE_BY_KEY.gold_legend,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 17,
    life: 0.92,
    liftPx: 38,
    bounce: false
  }),
  player_hit: Object.freeze({
    style: 'player_hit',
    fillColor: VALTRA_PALETTE_BY_KEY.blood_scarlet,
    accentColor: VALTRA_PALETTE_BY_KEY.blood_crimson,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 16,
    life: 0.86,
    liftPx: 34,
    bounce: false
  }),
  miss: Object.freeze({
    style: 'miss',
    fillColor: VALTRA_PALETTE_BY_KEY.steel_blade,
    accentColor: VALTRA_PALETTE_BY_KEY.steel_iron,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 13,
    life: 0.76,
    liftPx: 28,
    bounce: false
  }),
  heal: Object.freeze({
    style: 'heal',
    fillColor: VALTRA_PALETTE_BY_KEY.venom_emerald,
    accentColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 16,
    life: 0.9,
    liftPx: 38,
    bounce: false
  }),
  weakness: Object.freeze({
    style: 'weakness',
    fillColor: VALTRA_PALETTE_BY_KEY.arcane_azure,
    accentColor: VALTRA_PALETTE_BY_KEY.gold_legend,
    highlightColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 19,
    life: 0.96,
    liftPx: 41,
    bounce: true
  })
});

export const PARTICLE_PALETTE_PRESETS = Object.freeze({
  hit: Object.freeze([
    VALTRA_PALETTE_BY_KEY.holy_ivory,
    VALTRA_PALETTE_BY_KEY.steel_gleam,
    VALTRA_PALETTE_BY_KEY.bone_parchment
  ]),
  slash: Object.freeze([
    VALTRA_PALETTE_BY_KEY.holy_ivory,
    VALTRA_PALETTE_BY_KEY.steel_gleam,
    VALTRA_PALETTE_BY_KEY.steel_blade
  ]),
  pierce: Object.freeze([
    VALTRA_PALETTE_BY_KEY.holy_ivory,
    VALTRA_PALETTE_BY_KEY.gold_legend,
    VALTRA_PALETTE_BY_KEY.flame_amber
  ]),
  crit: Object.freeze([
    VALTRA_PALETTE_BY_KEY.holy_ivory,
    VALTRA_PALETTE_BY_KEY.gold_legend,
    VALTRA_PALETTE_BY_KEY.flame_amber,
    VALTRA_PALETTE_BY_KEY.blood_scarlet
  ]),
  skill: Object.freeze([
    VALTRA_PALETTE_BY_KEY.holy_ivory,
    VALTRA_PALETTE_BY_KEY.arcane_azure,
    VALTRA_PALETTE_BY_KEY.arcane_violet,
    VALTRA_PALETTE_BY_KEY.gold_legend
  ]),
  death: Object.freeze([
    VALTRA_PALETTE_BY_KEY.bone_parchment,
    VALTRA_PALETTE_BY_KEY.blood_scarlet,
    VALTRA_PALETTE_BY_KEY.flame_ember,
    VALTRA_PALETTE_BY_KEY.stone_ash,
    VALTRA_PALETTE_BY_KEY.shadow_umbral
  ]),
  player_hit: Object.freeze([
    VALTRA_PALETTE_BY_KEY.blood_scarlet,
    VALTRA_PALETTE_BY_KEY.blood_crimson,
    VALTRA_PALETTE_BY_KEY.flame_ember
  ]),
  heal: Object.freeze([
    VALTRA_PALETTE_BY_KEY.venom_emerald,
    VALTRA_PALETTE_BY_KEY.holy_ivory,
    VALTRA_PALETTE_BY_KEY.flora_fern
  ]),
  weakness: Object.freeze([
    VALTRA_PALETTE_BY_KEY.holy_ivory,
    VALTRA_PALETTE_BY_KEY.arcane_azure,
    VALTRA_PALETTE_BY_KEY.gold_legend
  ])
});

const P = VALTRA_PALETTE_KEY_TO_INDEX;

const EXTERNAL_COLOR_REMAP = Object.freeze({
  '#ffffff': VALTRA_PALETTE_BY_KEY.holy_ivory,
  '#f8fafc': VALTRA_PALETTE_BY_KEY.holy_ivory,
  '#fef9c3': VALTRA_PALETTE_BY_KEY.holy_ivory,
  '#fef08a': VALTRA_PALETTE_BY_KEY.gold_legend,
  '#fde047': VALTRA_PALETTE_BY_KEY.gold_legend,
  '#facc15': VALTRA_PALETTE_BY_KEY.gold_legend,
  '#fbbf24': VALTRA_PALETTE_BY_KEY.gold_legend,
  '#fb923c': VALTRA_PALETTE_BY_KEY.flame_amber,
  '#f97316': VALTRA_PALETTE_BY_KEY.flame_ember,
  '#ea580c': VALTRA_PALETTE_BY_KEY.flame_ember,
  '#ef4444': VALTRA_PALETTE_BY_KEY.blood_scarlet,
  '#f87171': VALTRA_PALETTE_BY_KEY.blood_scarlet,
  '#dc2626': VALTRA_PALETTE_BY_KEY.blood_crimson,
  '#4ade80': VALTRA_PALETTE_BY_KEY.venom_emerald,
  '#86efac': VALTRA_PALETTE_BY_KEY.venom_emerald,
  '#22c55e': VALTRA_PALETTE_BY_KEY.venom_emerald,
  '#a855f7': VALTRA_PALETTE_BY_KEY.arcane_violet,
  '#c084fc': VALTRA_PALETTE_BY_KEY.arcane_violet,
  '#d8b4fe': VALTRA_PALETTE_BY_KEY.arcane_violet,
  '#60a5fa': VALTRA_PALETTE_BY_KEY.arcane_azure,
  '#93c5fd': VALTRA_PALETTE_BY_KEY.arcane_azure,
  '#38bdf8': VALTRA_PALETTE_BY_KEY.arcane_azure,
  '#9ca3af': VALTRA_PALETTE_BY_KEY.steel_blade,
  '#e5e7eb': VALTRA_PALETTE_BY_KEY.steel_gleam
});

const PALETTE_RGB_CACHE = VALTRA_PALETTE_32.map((hex) => ({
  hex,
  r: parseInt(hex.slice(1, 3), 16),
  g: parseInt(hex.slice(3, 5), 16),
  b: parseInt(hex.slice(5, 7), 16)
}));

export function resolvePaletteFxColor(rawColor, fallbackKey = 'holy_ivory') {
  const fallback = VALTRA_PALETTE_BY_KEY[fallbackKey] || VALTRA_PALETTE_BY_KEY.holy_ivory;
  if (typeof rawColor !== 'string') return fallback;
  const trimmed = rawColor.trim();
  if (trimmed in VALTRA_PALETTE_BY_KEY) {
    return VALTRA_PALETTE_BY_KEY[trimmed];
  }
  const norm = normalizeHexColor(trimmed);
  if (!norm) return fallback;
  if (isPaletteHex(norm)) return norm;
  if (EXTERNAL_COLOR_REMAP[norm]) return EXTERNAL_COLOR_REMAP[norm];

  const r = parseInt(norm.slice(1, 3), 16);
  const g = parseInt(norm.slice(3, 5), 16);
  const b = parseInt(norm.slice(5, 7), 16);
  let bestHex = fallback;
  let bestDist = Infinity;
  for (let i = 0; i < PALETTE_RGB_CACHE.length; i += 1) {
    const entry = PALETTE_RGB_CACHE[i];
    const dr = r - entry.r;
    const dg = g - entry.g;
    const db = b - entry.b;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      bestHex = entry.hex;
    }
  }
  return bestHex;
}

/* ==========================================================================
   1. 결정론적 32색 타격 이펙트 픽셀 행렬 빌더 (slash / pierce / crit / skill)
   ========================================================================== */

function createMatrix(w, h) {
  const rows = new Array(h);
  for (let y = 0; y < h; y += 1) {
    rows[y] = new Uint8Array(w);
  }
  return rows;
}

function setPx(mat, x, y, idx) {
  const h = mat.length;
  const w = mat[0].length;
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix >= 0 && ix < w && iy >= 0 && iy < h) {
    mat[iy][ix] = idx;
  }
}

function drawLinePx(mat, x0, y0, x1, y1, idx, thickness = 1) {
  let ax = Math.round(x0);
  let ay = Math.round(y0);
  const bx = Math.round(x1);
  const by = Math.round(y1);
  const dx = Math.abs(bx - ax);
  const sx = ax < bx ? 1 : -1;
  const dy = -Math.abs(by - ay);
  const sy = ay < by ? 1 : -1;
  let err = dx + dy;
  const half = Math.floor((thickness - 1) * 0.5);

  for (;;) {
    for (let oy = -half; oy <= thickness - 1 - half; oy += 1) {
      for (let ox = -half; ox <= thickness - 1 - half; ox += 1) {
        setPx(mat, ax + ox, ay + oy, idx);
      }
    }
    if (ax === bx && ay === by) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      ax += sx;
    }
    if (e2 <= dx) {
      err += dx;
      ay += sy;
    }
  }
}

function drawRingPx(mat, cx, cy, radius, idx, thickness = 1) {
  const steps = Math.max(24, Math.round(radius * 10));
  for (let s = 0; s < steps; s += 1) {
    const ang = (s / steps) * Math.PI * 2;
    for (let rOff = 0; rOff < thickness; rOff += 1) {
      const r = radius + rOff - (thickness - 1) * 0.5;
      setPx(mat, cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, idx);
    }
  }
}

function drawDiamondPx(mat, cx, cy, rad, fillIdx, coreIdx = 0) {
  const ir = Math.round(rad);
  for (let dy = -ir; dy <= ir; dy += 1) {
    for (let dx = -ir; dx <= ir; dx += 1) {
      const manhattan = Math.abs(dx) + Math.abs(dy);
      if (manhattan <= ir) {
        setPx(mat, cx + dx, cy + dy, coreIdx > 0 && manhattan <= Math.floor(ir * 0.45) ? coreIdx : fillIdx);
      }
    }
  }
}

function applyDarkOutline1Px(mat, outlineIdx = P.abyss_void) {
  const h = mat.length;
  const w = mat[0].length;
  const copy = mat.map((row) => Uint8Array.from(row));
  const dirs = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1]
  ];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (copy[y][x] !== 0) continue;
      for (let d = 0; d < dirs.length; d += 1) {
        const nx = x + dirs[d][0];
        const ny = y + dirs[d][1];
        if (nx >= 0 && nx < w && ny >= 0 && ny < h && copy[ny][nx] > 0 && copy[ny][nx] !== outlineIdx) {
          mat[y][x] = outlineIdx;
          break;
        }
      }
    }
  }
  return mat;
}

function buildSlashFrames() {
  const frames = [];

  // Frame 0: 상단 우측 칼끝 진입 섬광
  {
    const m = createMatrix(32, 32);
    drawLinePx(m, 25, 4, 17, 12, P.steel_blade, 2);
    drawLinePx(m, 24, 5, 19, 10, P.holy_ivory, 1);
    drawDiamondPx(m, 24, 6, 2, P.steel_gleam, P.holy_ivory);
    setPx(m, 27, 4, P.gold_legend);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 1: 전성기 초승달 대각선 베기 아크
  {
    const m = createMatrix(32, 32);
    for (let i = 0; i <= 24; i += 1) {
      const t = i / 24;
      const bow = Math.sin(t * Math.PI) * 4.2;
      const x = 26 - t * 20 + bow * 0.72;
      const y = 5 + t * 20 + bow * 0.72;
      setPx(m, x + 1, y + 1, P.steel_iron);
      drawDiamondPx(m, x, y, t > 0.2 && t < 0.82 ? 2 : 1, P.steel_gleam, P.holy_ivory);
    }
    drawDiamondPx(m, 16, 16, 2, P.gold_legend, P.holy_ivory);
    setPx(m, 21, 9, P.holy_ivory);
    setPx(m, 11, 22, P.steel_gleam);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 2: 하단 좌측 잔상 확산 + 금속 파편
  {
    const m = createMatrix(32, 32);
    for (let i = 5; i <= 24; i += 1) {
      const t = i / 24;
      const bow = Math.sin(t * Math.PI) * 5.0;
      const x = 26 - t * 21 + bow * 0.78;
      const y = 6 + t * 21 + bow * 0.78;
      setPx(m, x, y, t > 0.45 ? P.steel_gleam : P.steel_blade);
      if (t > 0.52 && t < 0.88) {
        setPx(m, x - 1, y, P.holy_ivory);
      }
    }
    drawDiamondPx(m, 7, 25, 2, P.steel_gleam, P.holy_ivory);
    setPx(m, 13, 19, P.gold_legend);
    setPx(m, 19, 13, P.steel_iron);
    setPx(m, 5, 22, P.holy_ivory);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 3: 흩어지는 칼날 잔광 입자
  {
    const m = createMatrix(32, 32);
    const shards = [
      [22, 8, P.steel_iron],
      [18, 13, P.steel_blade],
      [15, 17, P.steel_gleam],
      [11, 21, P.steel_gleam],
      [7, 26, P.holy_ivory],
      [9, 24, P.gold_legend]
    ];
    for (let i = 0; i < shards.length; i += 1) {
      const [sx, sy, col] = shards[i];
      setPx(m, sx, sy, col);
      setPx(m, sx + 1, sy, P.steel_iron);
    }
    frames.push(applyDarkOutline1Px(m));
  }

  return frames;
}

function buildPierceFrames() {
  const frames = [];

  // Frame 0: 관통 탄착 코어 섬광
  {
    const m = createMatrix(32, 32);
    drawLinePx(m, 6, 18, 25, 14, P.flame_amber, 1);
    drawLinePx(m, 10, 17, 23, 14, P.holy_ivory, 1);
    drawDiamondPx(m, 16, 16, 3, P.gold_legend, P.holy_ivory);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 1: 집중형 방사 침 스파크
  {
    const m = createMatrix(32, 32);
    drawLinePx(m, 4, 19, 28, 13, P.holy_ivory, 1);
    drawLinePx(m, 11, 8, 21, 24, P.gold_legend, 1);
    drawLinePx(m, 10, 23, 22, 9, P.flame_amber, 1);
    drawDiamondPx(m, 16, 16, 3, P.flame_amber, P.holy_ivory);
    setPx(m, 26, 11, P.steel_gleam);
    setPx(m, 24, 19, P.gold_legend);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 2: 관통 충격파 고리 및 파편 분리
  {
    const m = createMatrix(32, 32);
    drawRingPx(m, 16, 16, 6, P.flame_amber, 1);
    drawLinePx(m, 18, 15, 29, 12, P.holy_ivory, 1);
    drawLinePx(m, 20, 11, 25, 7, P.gold_legend, 1);
    drawLinePx(m, 20, 20, 26, 24, P.gold_legend, 1);
    drawLinePx(m, 11, 12, 7, 9, P.flame_ember, 1);
    setPx(m, 16, 16, P.holy_ivory);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 3: 외곽 잔불 스파크 소멸
  {
    const m = createMatrix(32, 32);
    const sparks = [
      [28, 11, P.holy_ivory],
      [25, 7, P.gold_legend],
      [26, 23, P.flame_amber],
      [9, 10, P.flame_ember],
      [8, 21, P.flame_ember],
      [21, 15, P.gold_legend]
    ];
    for (let i = 0; i < sparks.length; i += 1) {
      const [sx, sy, col] = sparks[i];
      setPx(m, sx, sy, col);
      setPx(m, sx - 1, sy, P.flame_ember);
    }
    frames.push(applyDarkOutline1Px(m));
  }

  return frames;
}

function buildCritFrames() {
  const frames = [];

  // Frame 0: 응축 황금·심홍 충격 코어
  {
    const m = createMatrix(40, 40);
    drawDiamondPx(m, 20, 20, 6, P.blood_scarlet, P.gold_legend);
    drawDiamondPx(m, 20, 20, 3, P.gold_legend, P.holy_ivory);
    drawLinePx(m, 12, 20, 28, 20, P.holy_ivory, 1);
    drawLinePx(m, 20, 12, 20, 28, P.holy_ivory, 1);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 1: 굵은 십자 섬광 폭발 (강조 프레임 1)
  {
    const m = createMatrix(40, 40);
    drawLinePx(m, 4, 20, 36, 20, P.gold_legend, 3);
    drawLinePx(m, 20, 4, 20, 36, P.gold_legend, 3);
    drawLinePx(m, 6, 20, 34, 20, P.holy_ivory, 1);
    drawLinePx(m, 20, 6, 20, 34, P.holy_ivory, 1);
    drawLinePx(m, 10, 10, 30, 30, P.blood_scarlet, 2);
    drawLinePx(m, 30, 10, 10, 30, P.blood_scarlet, 2);
    drawDiamondPx(m, 20, 20, 5, P.flame_amber, P.holy_ivory);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 2: 이중 대각 교차 + 충격 링 (강조 프레임 2)
  {
    const m = createMatrix(40, 40);
    drawRingPx(m, 20, 20, 10, P.flame_amber, 2);
    drawLinePx(m, 3, 20, 37, 20, P.flame_amber, 2);
    drawLinePx(m, 20, 3, 20, 37, P.flame_amber, 2);
    drawLinePx(m, 7, 7, 33, 33, P.gold_legend, 2);
    drawLinePx(m, 33, 7, 7, 33, P.gold_legend, 2);
    drawLinePx(m, 9, 9, 31, 31, P.holy_ivory, 1);
    drawLinePx(m, 31, 9, 9, 31, P.holy_ivory, 1);
    drawDiamondPx(m, 20, 20, 4, P.gold_legend, P.holy_ivory);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 3: 외곽 파쇄 링 & 크림슨·골드 크라운 파편
  {
    const m = createMatrix(40, 40);
    drawRingPx(m, 20, 20, 14, P.gold_antique, 1);
    drawRingPx(m, 20, 20, 13, P.gold_legend, 1);
    const rays = [
      [20, 3, 20, 9],
      [20, 31, 20, 37],
      [3, 20, 9, 20],
      [31, 20, 37, 20],
      [7, 7, 12, 12],
      [28, 28, 33, 33],
      [33, 7, 28, 12],
      [7, 33, 12, 28]
    ];
    for (let i = 0; i < rays.length; i += 1) {
      const [x0, y0, x1, y1] = rays[i];
      drawLinePx(m, x0, y0, x1, y1, i % 2 === 0 ? P.holy_ivory : P.blood_scarlet, 1);
    }
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 4: 잔류 황금 불씨 페이드
  {
    const m = createMatrix(40, 40);
    const embers = [
      [20, 3, P.holy_ivory],
      [20, 37, P.holy_ivory],
      [3, 20, P.holy_ivory],
      [37, 20, P.holy_ivory],
      [8, 8, P.gold_legend],
      [32, 8, P.gold_legend],
      [8, 32, P.gold_legend],
      [32, 32, P.gold_legend],
      [14, 6, P.blood_scarlet],
      [26, 34, P.blood_scarlet],
      [6, 26, P.flame_amber],
      [34, 14, P.flame_amber]
    ];
    for (let i = 0; i < embers.length; i += 1) {
      const [ex, ey, col] = embers[i];
      drawDiamondPx(m, ex, ey, 1, col, col);
    }
    frames.push(applyDarkOutline1Px(m));
  }

  return frames;
}

function buildSkillFrames() {
  const frames = [];

  // Frame 0: 비전 룬 코어 점화
  {
    const m = createMatrix(40, 40);
    drawDiamondPx(m, 20, 20, 5, P.arcane_violet, P.arcane_azure);
    drawDiamondPx(m, 20, 20, 2, P.holy_ivory, P.holy_ivory);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 1: 내부 마법진 다이아몬드 & 4방위 룬 각인
  {
    const m = createMatrix(40, 40);
    drawRingPx(m, 20, 20, 7, P.arcane_violet, 1);
    drawLinePx(m, 20, 10, 30, 20, P.arcane_azure, 1);
    drawLinePx(m, 30, 20, 20, 30, P.arcane_azure, 1);
    drawLinePx(m, 20, 30, 10, 20, P.arcane_azure, 1);
    drawLinePx(m, 10, 20, 20, 10, P.arcane_azure, 1);
    drawDiamondPx(m, 20, 20, 3, P.arcane_azure, P.holy_ivory);
    setPx(m, 20, 9, P.holy_ivory);
    setPx(m, 20, 31, P.holy_ivory);
    setPx(m, 9, 20, P.holy_ivory);
    setPx(m, 31, 20, P.holy_ivory);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 2: 이중 비전 링 & 팔각 룬 확산
  {
    const m = createMatrix(40, 40);
    drawRingPx(m, 20, 20, 11, P.arcane_violet, 2);
    drawRingPx(m, 20, 20, 6, P.arcane_azure, 1);
    const nodes = [
      [20, 8],
      [20, 32],
      [8, 20],
      [32, 20],
      [12, 12],
      [28, 12],
      [12, 28],
      [28, 28]
    ];
    for (let i = 0; i < nodes.length; i += 1) {
      const [nx, ny] = nodes[i];
      drawDiamondPx(m, nx, ny, 1, i < 4 ? P.gold_legend : P.arcane_azure, P.holy_ivory);
    }
    setPx(m, 20, 20, P.holy_ivory);
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 3: 외곽 룬 파동 팽창
  {
    const m = createMatrix(40, 40);
    drawRingPx(m, 20, 20, 15, P.arcane_azure, 1);
    drawRingPx(m, 20, 20, 13, P.arcane_violet, 1);
    const glyphs = [
      [20, 4],
      [20, 36],
      [4, 20],
      [36, 20],
      [9, 9],
      [31, 9],
      [9, 31],
      [31, 31]
    ];
    for (let i = 0; i < glyphs.length; i += 1) {
      const [gx, gy] = glyphs[i];
      drawDiamondPx(m, gx, gy, 1, P.arcane_violet, P.holy_ivory);
    }
    frames.push(applyDarkOutline1Px(m));
  }

  // Frame 4: 잔류 마력 입자 소멸
  {
    const m = createMatrix(40, 40);
    const motes = [
      [20, 3, P.holy_ivory],
      [20, 37, P.holy_ivory],
      [3, 20, P.holy_ivory],
      [37, 20, P.holy_ivory],
      [8, 8, P.arcane_azure],
      [32, 8, P.arcane_azure],
      [8, 32, P.arcane_azure],
      [32, 32, P.arcane_azure],
      [14, 5, P.arcane_violet],
      [26, 35, P.arcane_violet],
      [5, 26, P.gold_legend],
      [35, 14, P.gold_legend]
    ];
    for (let i = 0; i < motes.length; i += 1) {
      const [mx, my, col] = motes[i];
      setPx(m, mx, my, col);
      setPx(m, mx, my + (my < 20 ? 1 : -1), P.cloth_indigo);
    }
    frames.push(applyDarkOutline1Px(m));
  }

  return frames;
}

const DETERMINISTIC_FX_MATRICES = Object.freeze({
  slash: Object.freeze(buildSlashFrames()),
  pierce: Object.freeze(buildPierceFrames()),
  crit: Object.freeze(buildCritFrames()),
  skill: Object.freeze(buildSkillFrames())
});

export function buildCombatFxSheetDefinitions() {
  const defs = {};
  for (let i = 0; i < HIT_EFFECT_TYPES.length; i += 1) {
    const type = HIT_EFFECT_TYPES[i];
    const spec = HIT_EFFECT_SPECS[type];
    defs[type] = {
      id: spec.sheetId,
      effectType: type,
      frameWidth: spec.frameWidth,
      frameHeight: spec.frameHeight,
      anchorX: spec.anchorX,
      anchorY: spec.anchorY,
      scale: spec.scale,
      mirrorLeft: true,
      states: {
        play: DETERMINISTIC_FX_MATRICES[type]
      }
    };
  }
  return defs;
}

const FX_SHEET_DEFINITIONS = Object.freeze(buildCombatFxSheetDefinitions());

export function normalizeHitEffectType(type) {
  if (typeof type !== 'string') return 'slash';
  const key = type.trim().toLowerCase();
  return key in HIT_EFFECT_SPECS ? key : 'slash';
}

export function createCombatFxAtlas(options = {}) {
  const registry = createSpriteAtlasRegistry(options);

  for (let i = 0; i < HIT_EFFECT_TYPES.length; i += 1) {
    const type = HIT_EFFECT_TYPES[i];
    const spec = HIT_EFFECT_SPECS[type];
    registry.registerSpriteSheet(spec.sheetId, FX_SHEET_DEFINITIONS[type], {
      strictPalette: true,
      eagerBake: options.eagerBake === true
    });
  }

  function bakeAll() {
    return registry.prebakeAll();
  }

  function isBaked(type = 'slash') {
    const spec = HIT_EFFECT_SPECS[normalizeHitEffectType(type)];
    const stats = registry.getSheetStats(spec.sheetId);
    return Boolean(stats?.baked);
  }

  function getFrameMetadata(type, frameIndex = 0, direction = 'right') {
    const normType = normalizeHitEffectType(type);
    const spec = HIT_EFFECT_SPECS[normType];
    const clampedFrame = Math.max(0, Math.min(spec.frames - 1, Math.trunc(Number(frameIndex) || 0)));
    const desc = registry.getSpriteFrame(spec.sheetId, 'play', clampedFrame, direction);
    return {
      effectType: normType,
      sheetId: spec.sheetId,
      frameIndex: clampedFrame,
      frameCount: spec.frames,
      frameDuration: spec.frameDuration,
      totalDuration: spec.totalDuration,
      frameWidth: spec.frameWidth,
      frameHeight: spec.frameHeight,
      scale: spec.scale,
      anchorX: desc ? desc.anchorX : spec.anchorX,
      anchorY: desc ? desc.anchorY : spec.anchorY,
      sx: desc ? desc.sx : clampedFrame * spec.frameWidth,
      sy: desc ? desc.sy : 0,
      sw: spec.frameWidth,
      sh: spec.frameHeight,
      flipX: Boolean(desc?.flipX),
      baked: isBaked(normType)
    };
  }

  function validateAllPaletteCompliance() {
    const reports = {};
    const usedColorSet = new Set();
    let allValid = true;
    let totalCheckedPixels = 0;

    for (let i = 0; i < HIT_EFFECT_TYPES.length; i += 1) {
      const type = HIT_EFFECT_TYPES[i];
      const report = validatePaletteCompliance(FX_SHEET_DEFINITIONS[type]);
      reports[type] = report;
      if (!report.valid) allValid = false;
      totalCheckedPixels += report.checkedPixels;
      for (let c = 0; c < report.usedColors.length; c += 1) {
        usedColorSet.add(report.usedColors[c]);
      }
    }

    return {
      valid: allValid,
      checkedPixels: totalCheckedPixels,
      usedColors: Array.from(usedColorSet),
      reports
    };
  }

  function drawFallbackHitEffect(ctx, normType, frameIndex, snapX, snapY, scale = 2) {
    if (!ctx || typeof ctx.fillRect !== 'function') return false;
    const spec = HIT_EFFECT_SPECS[normType];
    const progress = spec.frames > 1 ? frameIndex / (spec.frames - 1) : 0;
    const radius = Math.max(3, Math.round((6 + progress * 10) * (scale * 0.5)));

    ctx.save?.();
    ctx.imageSmoothingEnabled = false;
    if (ctx.globalAlpha !== undefined) {
      ctx.globalAlpha = Number(Math.max(0.25, 1 - progress * 0.65).toFixed(3));
    }

    if (normType === 'crit') {
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
      ctx.fillRect(snapX - radius - 1, snapY - 2, radius * 2 + 2, 4);
      ctx.fillRect(snapX - 2, snapY - radius - 1, 4, radius * 2 + 2);
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.gold_legend;
      ctx.fillRect(snapX - radius, snapY - 1, radius * 2, 2);
      ctx.fillRect(snapX - 1, snapY - radius, 2, radius * 2);
    } else if (normType === 'skill') {
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.arcane_violet;
      ctx.fillRect(snapX - radius, snapY - 1, 3, 2);
      ctx.fillRect(snapX + radius - 3, snapY - 1, 3, 2);
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.arcane_azure;
      ctx.fillRect(snapX - 1, snapY - radius, 2, 3);
      ctx.fillRect(snapX - 1, snapY + radius - 3, 2, 3);
    } else if (normType === 'pierce') {
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.flame_amber;
      ctx.fillRect(snapX - radius, snapY - 1, radius * 2, 2);
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
      ctx.fillRect(snapX - 2, snapY - 2, 4, 4);
    } else {
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.steel_gleam;
      ctx.fillRect(snapX - radius, snapY + radius - 2, radius, 2);
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
      ctx.fillRect(snapX, snapY - radius, radius, 2);
    }

    ctx.restore?.();
    return true;
  }

  function drawHitEffectFrame(ctx, type, frameIndex, sx, sy, drawOpts = {}) {
    if (!ctx) return { drawnByAtlas: false, fallbackUsed: false };
    const normType = normalizeHitEffectType(type);
    const spec = HIT_EFFECT_SPECS[normType];
    const clampedFrame = Math.max(0, Math.min(spec.frames - 1, Math.trunc(Number(frameIndex) || 0)));
    const snapX = Math.round(Number(sx) || 0);
    const snapY = Math.round(Number(sy) || 0);
    ctx.imageSmoothingEnabled = false;

    const drawn = registry.drawSpriteFrame(
      ctx,
      spec.sheetId,
      'play',
      clampedFrame,
      snapX,
      snapY,
      {
        direction: drawOpts.direction || 'right',
        scale: Number(drawOpts.scale) > 0 ? Number(drawOpts.scale) : spec.scale,
        alpha: drawOpts.alpha
      }
    );

    if (drawn) {
      return { drawnByAtlas: true, fallbackUsed: false };
    }

    if (drawOpts.allowFallback !== false) {
      const fb = drawFallbackHitEffect(
        ctx,
        normType,
        clampedFrame,
        snapX,
        snapY,
        Number(drawOpts.scale) > 0 ? Number(drawOpts.scale) : spec.scale
      );
      return { drawnByAtlas: false, fallbackUsed: fb };
    }

    return { drawnByAtlas: false, fallbackUsed: false };
  }

  return {
    registry,
    bakeAll,
    prebakeAll: bakeAll,
    isBaked,
    getFrameMetadata,
    validateAllPaletteCompliance,
    drawHitEffectFrame,
    clearBakedSurfaces: () => registry.clearBakedSurfaces()
  };
}

let sharedCombatFxAtlas = null;

export function getOrBakeCombatFxAtlas(options = {}) {
  if (typeof options.createCanvas === 'function') {
    const custom = createCombatFxAtlas(options);
    custom.bakeAll();
    return custom;
  }
  if (!sharedCombatFxAtlas) {
    sharedCombatFxAtlas = createCombatFxAtlas();
  }
  sharedCombatFxAtlas.bakeAll();
  return sharedCombatFxAtlas;
}

export function clearCombatFxAtlasCache() {
  if (sharedCombatFxAtlas) {
    sharedCombatFxAtlas.clearBakedSurfaces();
  }
  sharedCombatFxAtlas = null;
}

/* ==========================================================================
   2. 피격 히트 플래시 & 시각 전용 미세 흔들림 오프셋 (월드 좌표 불변)
   ========================================================================== */

export function computeHitVisualOffset(hitFlashTimer, options = {}) {
  const timer = Number(hitFlashTimer) || 0;
  if (!(timer > 0)) {
    return {
      active: false,
      flashAlpha: 0,
      offsetX: 0,
      offsetY: 0,
      tintColor: VALTRA_PALETTE_BY_KEY.holy_ivory
    };
  }

  const windowSec = Math.max(
    HIT_FLASH_MIN_SEC,
    Math.min(0.2, Number(options.duration) || HIT_FLASH_DEFAULT_SEC)
  );
  const ratio = Math.max(0, Math.min(1, timer / windowSec));
  const phaseSeed = Math.trunc(Number(options.seed) || 0);
  const step = Math.floor((1 - ratio) * 6) + phaseSeed;
  const amp = ratio >= 0.45 ? 2 : 1;
  const signX = step % 2 === 0 ? 1 : -1;
  const signY = (step + 1) % 3 === 0 ? -1 : 0;

  return {
    active: true,
    flashAlpha: Number((0.26 + ratio * 0.58).toFixed(3)),
    offsetX: Math.round(signX * amp),
    offsetY: Math.round(signY),
    tintColor: options.isPlayer
      ? VALTRA_PALETTE_BY_KEY.holy_ivory
      : VALTRA_PALETTE_BY_KEY.holy_ivory
  };
}

/* ==========================================================================
   3. 고정 상한 오브젝트 풀 매니저 (이펙트 / 64 파티클 / 24 데미지 플로터)
   - Math.random() 미사용 (내부 결정론적 xorshift32 PRNG로 전투 시뮬레이션 무간섭 보장)
   ========================================================================== */

function createDeterministicPrng(initialSeed = 0x56414c54) {
  let state = (Math.trunc(Number(initialSeed)) || 0x56414c54) >>> 0;
  if (state === 0) state = 0x56414c54;
  return function nextFloat() {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return (state >>> 0) / 4294967296;
  };
}

const STAGGER_X_PATTERN = Object.freeze([0, -18, 18, -10, 25, -25, 12, -22]);
const STAGGER_Y_PATTERN = Object.freeze([0, -14, -28, -18, -34, -10, -24, -38]);

export function computeCritBounceScale(normProgress) {
  const t = Math.max(0, Math.min(1, Number(normProgress) || 0));
  // 초기 1.28x 탄성 팝업 -> 1.34x 피크 -> 0.98x 수축 -> 1.00x 안착
  if (t < 0.09) {
    return Number((1.28 + Math.sin((t / 0.09) * (Math.PI * 0.5)) * 0.06).toFixed(4));
  }
  if (t < 0.24) {
    const u = (t - 0.09) / 0.15;
    return Number((1.34 - u * 0.36).toFixed(4));
  }
  if (t < 0.34) {
    const u = (t - 0.24) / 0.1;
    return Number((0.98 + Math.sin(u * Math.PI) * 0.05 + u * 0.02).toFixed(4));
  }
  return 1;
}

export function drawCrispOutlinedText(
  ctx,
  text,
  sx,
  sy,
  fillColor,
  outlineColor = VALTRA_PALETTE_BY_KEY.abyss_void
) {
  if (!ctx || typeof ctx.fillText !== 'function') return;
  const rx = Math.round(Number(sx) || 0);
  const ry = Math.round(Number(sy) || 0);

  // 1.5~2px 다크 외곽선 stroke 우선 드로우 (어두운 지형·발광 이펙트 위 고대비 가독성 확보)
  if (typeof ctx.strokeText === 'function') {
    ctx.strokeStyle = outlineColor;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, rx, ry);
  }

  // 1px 8방향 정수 오프셋 다크 아웃라인 (서브픽셀 번짐 없는 픽셀 외곽선)
  ctx.fillStyle = outlineColor;
  for (let oy = -1; oy <= 1; oy += 1) {
    for (let ox = -1; ox <= 1; ox += 1) {
      if (ox === 0 && oy === 0) continue;
      ctx.fillText(text, rx + ox, ry + oy);
    }
  }

  ctx.fillStyle = fillColor;
  ctx.fillText(text, rx, ry);
}

export function createCombatFxManager(options = {}) {
  const maxParticles = Math.max(4, Math.trunc(Number(options.maxParticles) || DEFAULT_MAX_PARTICLES));
  const maxFloaters = Math.max(4, Math.trunc(Number(options.maxFloaters) || MAX_COMBAT_FLOATERS));
  const maxHitEffects = Math.max(4, Math.trunc(Number(options.maxHitEffects) || DEFAULT_MAX_HIT_EFFECTS));
  const maxFxPrimitives = Math.max(
    8,
    Math.trunc(Number(options.maxFxPrimitives) || MAX_FX_PRIMITIVES)
  );
  const nextRand = createDeterministicPrng(options.seed ?? 0x56414c54);

  let seqCounter = 1;
  let elapsedClock = 0;
  let powerSaveActive = Boolean(options.powerSave);
  let skippedByPowerSaveCount = 0;

  // 사전 할당 고정 상한 오브젝트 풀 (배열 길이 불변, GC 스파이크 방지)
  const hitEffectPool = Array.from({ length: maxHitEffects }, () => ({
    active: false,
    seq: 0,
    type: 'slash',
    wx: 0,
    wy: 0,
    offsetX: 0,
    offsetY: -26,
    direction: 'right',
    scale: 2,
    age: 0,
    duration: 0.18,
    frameDuration: 0.045,
    frameCount: 4,
    frameIndex: 0
  }));

  const particlePool = Array.from({ length: maxParticles }, () => ({
    active: false,
    seq: 0,
    wx: 0,
    wy: 0,
    ox: 0,
    oy: 0,
    vx: 0,
    vy: 0,
    gravity: 130,
    color: VALTRA_PALETTE_BY_KEY.holy_ivory,
    rimColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    size: 2,
    age: 0,
    life: 0.45,
    sourceRef: null
  }));

  // Phase C8: 4클래스 시그니처 절차적 VFX 프리미티브 고정 풀 (상한 120개)
  const fxPrimitivePool = Array.from({ length: maxFxPrimitives }, () => ({
    active: false,
    seq: 0,
    kind: 'crescent_arc',
    layer: 'glow',
    classId: 'knight',
    skillId: '',
    wx: 0,
    wy: 0,
    fromWx: 0,
    fromWy: 0,
    ox: 0,
    oy: 0,
    vx: 0,
    vy: 0,
    gravity: 0,
    angleRad: 0,
    radiusPx: 22,
    lengthPx: 30,
    thicknessPx: 2.5,
    primaryColor: VALTRA_PALETTE_BY_KEY.gold_legend,
    secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    delaySec: 0,
    age: 0,
    duration: 0.24,
    seed: 0
  }));

  // Phase C8: 계층형 플로팅 전투 텍스트 고정 풀 (기본 상한 48개)
  const floaterPool = Array.from({ length: maxFloaters }, () => ({
    active: false,
    seq: 0,
    wx: 0,
    wy: 0,
    text: '',
    displayText: '',
    headerLabel: '',
    style: 'normal',
    fillColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    accentColor: VALTRA_PALETTE_BY_KEY.bone_parchment,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 15,
    delaySec: 0,
    age: 0,
    life: 0.82,
    driftX: 0,
    comboIndex: 0,
    staggerX: 0,
    staggerY: 0,
    liftPx: 36,
    bounce: false,
    spawnClock: 0,
    sourceRef: null
  }));

  const ingestedFloaters = new WeakSet();
  const ingestedParticles = new WeakSet();
  const ingestedGroundEffects = new WeakSet();
  const ingestedSignatureEvents = new WeakSet();
  let lastSyncedMapId = '';
  let lastSyncedWorldTime = null;
  let defaultAoiOrigin = null;
  let defaultAoiRadius = Number.isFinite(Number(options.aoiRadiusTiles))
    ? Number(options.aoiRadiusTiles)
    : AOI_RADIUS_TILES;
  let culledByAoiCount = 0;

  function setPowerSave(active) {
    powerSaveActive = Boolean(active);
    return powerSaveActive;
  }

  function isPowerSave() {
    return powerSaveActive;
  }

  function isSkippedByPowerSave(params = null) {
    if (powerSaveActive || params?.powerSave === true) {
      skippedByPowerSaveCount += 1;
      return true;
    }
    return false;
  }

  function setAoiOrigin(origin, radiusTiles = defaultAoiRadius) {
    if (origin && Number.isFinite(Number(origin.x ?? origin.wx)) && Number.isFinite(Number(origin.y ?? origin.wy))) {
      defaultAoiOrigin = { x: Number(origin.x ?? origin.wx), y: Number(origin.y ?? origin.wy) };
    } else {
      defaultAoiOrigin = null;
    }
    if (Number.isFinite(Number(radiusTiles)) && Number(radiusTiles) >= 0) {
      defaultAoiRadius = Number(radiusTiles);
    }
    return defaultAoiOrigin ? { ...defaultAoiOrigin, radius: defaultAoiRadius } : null;
  }

  function isCulledOutsideAoi(wx, wy, params = null) {
    const origin = params?.aoiOrigin !== undefined ? params.aoiOrigin : defaultAoiOrigin;
    if (!origin) return false;
    const radius = Number.isFinite(Number(params?.aoiRadius))
      ? Number(params.aoiRadius)
      : defaultAoiRadius;
    if (!isWithinAoiRadius(origin, { x: wx, y: wy }, radius)) {
      culledByAoiCount += 1;
      return true;
    }
    return false;
  }

  function acquireSlot(pool) {
    let oldestIdx = 0;
    let oldestSeq = Infinity;
    for (let i = 0; i < pool.length; i += 1) {
      if (!pool[i].active) {
        return { slot: pool[i], recycled: false, index: i };
      }
      if (pool[i].seq < oldestSeq) {
        oldestSeq = pool[i].seq;
        oldestIdx = i;
      }
    }
    return { slot: pool[oldestIdx], recycled: true, index: oldestIdx };
  }

  function spawnHitEffect(params = {}) {
    if (isSkippedByPowerSave(params)) {
      return { slot: null, recycled: false, skipped: true, skippedByPowerSave: true };
    }
    const wx = Number(params.wx) || 0;
    const wy = Number(params.wy) || 0;
    if (isCulledOutsideAoi(wx, wy, params)) {
      return { slot: null, recycled: false, skipped: true, culledByAoi: true };
    }
    const normType = normalizeHitEffectType(params.type);
    const spec = HIT_EFFECT_SPECS[normType];
    const { slot, recycled } = acquireSlot(hitEffectPool);

    slot.active = true;
    slot.seq = seqCounter++;
    slot.type = normType;
    slot.wx = wx;
    slot.wy = wy;
    slot.offsetX = Math.round(Number(params.offsetX) || 0);
    slot.offsetY = Math.round(Number.isFinite(Number(params.offsetY)) ? Number(params.offsetY) : -26);
    slot.direction = params.direction || 'right';
    slot.scale = Number(params.scale) > 0 ? Number(params.scale) : spec.scale;
    slot.age = 0;
    slot.duration = spec.totalDuration;
    slot.frameDuration = spec.frameDuration;
    slot.frameCount = spec.frames;
    slot.frameIndex = 0;

    return { slot, recycled };
  }

  function spawnParticles(params = {}) {
    if (isSkippedByPowerSave(params)) {
      return { spawned: 0, recycledCount: 0, skipped: true, skippedByPowerSave: true };
    }
    const wx = Number(params.wx) || 0;
    const wy = Number(params.wy) || 0;
    if (isCulledOutsideAoi(wx, wy, params)) {
      return { spawned: 0, recycledCount: 0, skipped: true, culledByAoi: true };
    }
    const kind = typeof params.kind === 'string' && params.kind in PARTICLE_PALETTE_PRESETS
      ? params.kind
      : 'hit';
    const preset = PARTICLE_PALETTE_PRESETS[kind];
    const count = Math.max(1, Math.min(maxParticles, Math.trunc(Number(params.count) || 8)));
    const explicitColor = params.color ? resolvePaletteFxColor(params.color) : null;
    let recycledCount = 0;

    for (let i = 0; i < count; i += 1) {
      const { slot, recycled } = acquireSlot(particlePool);
      if (recycled) recycledCount += 1;

      const ang = nextRand() * Math.PI * 2;
      const speed = (kind === 'death' ? 32 : 26) + nextRand() * (kind === 'crit' ? 86 : 68);
      const chosenColor = explicitColor && i % 3 !== 2
        ? explicitColor
        : preset[i % preset.length];

      slot.active = true;
      slot.seq = seqCounter++;
      slot.wx = wx;
      slot.wy = wy;
      slot.ox = (nextRand() - 0.5) * 6;
      slot.oy = -18 - nextRand() * 16;
      slot.vx = Math.cos(ang) * speed;
      slot.vy = Math.sin(ang) * speed - (kind === 'death' ? 46 : 34);
      slot.gravity = kind === 'heal' ? -24 : 135;
      slot.color = chosenColor;
      slot.rimColor = VALTRA_PALETTE_BY_KEY.abyss_void;
      slot.size = kind === 'crit' || kind === 'death' ? 2 + Math.floor(nextRand() * 3) : 2 + Math.floor(nextRand() * 2);
      slot.age = 0;
      slot.life = (kind === 'death' ? 0.42 : 0.32) + nextRand() * 0.32;
      slot.sourceRef = null;
    }

    return { spawned: count, recycledCount };
  }

  function spawnFxPrimitive(params = {}) {
    if (isSkippedByPowerSave(params)) {
      return { slot: null, recycled: false, skipped: true, skippedByPowerSave: true };
    }
    const wx = Number(params.wx) || 0;
    const wy = Number(params.wy) || 0;
    if (isCulledOutsideAoi(wx, wy, params)) {
      return { slot: null, recycled: false, skipped: true, culledByAoi: true };
    }
    const { slot, recycled } = acquireSlot(fxPrimitivePool);
    slot.active = true;
    slot.seq = seqCounter++;
    slot.kind = String(params.kind || 'crescent_arc');
    slot.layer = params.layer === 'ground' ? 'ground' : 'glow';
    slot.classId = String(params.classId || 'knight');
    slot.skillId = String(params.skillId || '');
    slot.wx = wx;
    slot.wy = wy;
    slot.fromWx = Number.isFinite(Number(params.fromWx)) ? Number(params.fromWx) : wx;
    slot.fromWy = Number.isFinite(Number(params.fromWy)) ? Number(params.fromWy) : wy;
    slot.ox = Number(params.ox) || 0;
    slot.oy = Number.isFinite(Number(params.oy)) ? Number(params.oy) : -24;
    slot.vx = Number(params.vx) || 0;
    slot.vy = Number(params.vy) || 0;
    slot.gravity = Number(params.gravity) || 0;
    slot.angleRad = Number(params.angleRad) || 0;
    slot.radiusPx = Math.max(2, Number(params.radiusPx) || 24);
    slot.lengthPx = Math.max(4, Number(params.lengthPx) || 30);
    slot.thicknessPx = Math.max(1, Number(params.thicknessPx) || 2.5);
    slot.primaryColor = resolvePaletteFxColor(params.primaryColor, 'gold_legend');
    slot.secondaryColor = resolvePaletteFxColor(params.secondaryColor, 'holy_ivory');
    slot.delaySec = Math.max(0, (Number(params.delayMs) || 0) / 1000);
    slot.age = 0;
    slot.duration = Math.max(0.06, Number(params.duration) || 0.24);
    slot.seed = Math.floor(nextRand() * 1000);
    return { slot, recycled };
  }

  function computeIsoScreenAngle(fromWx, fromWy, toWx, toWy, fallbackFacing = 1) {
    const dwx = Number(toWx) - Number(fromWx);
    const dwy = Number(toWy) - Number(fromWy);
    const sx = (dwx - dwy) * 42;
    const sy = (dwx + dwy) * 21;
    if (Math.hypot(sx, sy) < 1e-3) {
      return Number(fallbackFacing) < 0 ? Math.PI : 0;
    }
    return Math.atan2(sy, sx);
  }

  function spawnClassSignatureVfx(params = {}) {
    if (isSkippedByPowerSave(params)) {
      return { spawned: 0, recycledCount: 0, skipped: true, skippedByPowerSave: true };
    }
    const classId = String(params.classId || 'knight').trim().toLowerCase();
    const skillId = String(params.skillId || '').trim().toLowerCase();
    const fromWx = Number(params.fromWx ?? params.wx) || 0;
    const fromWy = Number(params.fromWy ?? params.wy) || 0;
    const wx = Number(params.wx ?? fromWx) || 0;
    const wy = Number(params.wy ?? fromWy) || 0;
    const isCrit = Boolean(params.isCrit);
    const lightweight = Boolean(params.lightweight);
    const aoiOpts = {
      aoiOrigin: params.aoiOrigin,
      aoiRadius: params.aoiRadius
    };

    if (isCulledOutsideAoi(wx, wy, params) && isCulledOutsideAoi(fromWx, fromWy, params)) {
      return { spawned: 0, recycledCount: 0, skipped: true, culledByAoi: true };
    }

    const angleRad = computeIsoScreenAngle(fromWx, fromWy, wx, wy, params.facing ?? 1);
    let spawned = 0;
    let recycledCount = 0;
    const pushPrim = (spec) => {
      const res = spawnFxPrimitive({ ...spec, classId, skillId, ...aoiOpts });
      if (res.slot) {
        spawned += 1;
        if (res.recycled) recycledCount += 1;
      }
    };

    if (classId === 'knight') {
      if (skillId === 'counter_stance' || skillId === 'ironwall_roar') {
        pushPrim({
          kind: 'hex_bastion_ring',
          layer: 'ground',
          wx: fromWx,
          wy: fromWy,
          oy: 0,
          radiusPx: skillId === 'ironwall_roar' ? 68 : 40,
          primaryColor: VALTRA_PALETTE_BY_KEY.gold_legend,
          secondaryColor: VALTRA_PALETTE_BY_KEY.steel_gleam,
          duration: skillId === 'ironwall_roar' ? 0.56 : 0.44
        });
        if (skillId === 'ironwall_roar') {
          pushPrim({
            kind: 'vertical_shock_ring',
            wx: fromWx,
            wy: fromWy,
            oy: -30,
            radiusPx: 48,
            primaryColor: VALTRA_PALETTE_BY_KEY.gold_legend,
            secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
            duration: 0.46
          });
          pushPrim({
            kind: 'radial_burst_ring',
            wx: fromWx,
            wy: fromWy,
            oy: -10,
            radiusPx: 74,
            primaryColor: VALTRA_PALETTE_BY_KEY.flame_amber,
            secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
            delayMs: 55,
            duration: 0.42
          });
        }
      } else if (skillId === 'shock_stun') {
        pushPrim({
          kind: 'vertical_shock_ring',
          wx,
          wy,
          oy: -24,
          radiusPx: 36,
          primaryColor: VALTRA_PALETTE_BY_KEY.gold_legend,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          duration: 0.36
        });
        pushPrim({
          kind: 'stun_star_orbit',
          wx,
          wy,
          oy: -56,
          radiusPx: 18,
          primaryColor: VALTRA_PALETTE_BY_KEY.gold_legend,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          duration: Math.min(2.0, Math.max(0.9, Number(params.stunDurationSec) || 1.6))
        });
      }
      if (skillId !== 'counter_stance' && skillId !== 'ironwall_roar') {
        pushPrim({
          kind: 'crescent_arc',
          wx,
          wy,
          fromWx,
          fromWy,
          oy: -24,
          angleRad,
          radiusPx: isCrit || skillId === 'shock_stun' ? 30 : 24,
          thicknessPx: isCrit ? 4 : 3,
          primaryColor: VALTRA_PALETTE_BY_KEY.gold_legend,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          duration: 0.22
        });
        const sparkCount = lightweight ? 3 : isCrit ? 6 : 4;
        for (let i = 0; i < sparkCount; i += 1) {
          const spAng = angleRad + (nextRand() - 0.5) * 1.4;
          const spd = 46 + nextRand() * 64;
          pushPrim({
            kind: 'metal_spark',
            wx,
            wy,
            ox: (nextRand() - 0.5) * 6,
            oy: -24 + (nextRand() - 0.5) * 8,
            vx: Math.cos(spAng) * spd,
            vy: Math.sin(spAng) * spd - 26,
            gravity: 150,
            radiusPx: 3,
            primaryColor: i % 2 === 0 ? VALTRA_PALETTE_BY_KEY.gold_legend : VALTRA_PALETTE_BY_KEY.holy_ivory,
            secondaryColor: VALTRA_PALETTE_BY_KEY.flame_amber,
            duration: 0.22 + nextRand() * 0.1
          });
        }
      }
      return { spawned, recycledCount };
    }

    if (classId === 'elf') {
      pushPrim({
        kind: 'wind_gather_ring',
        wx: fromWx,
        wy: fromWy,
        oy: -24,
        angleRad,
        radiusPx: skillId === 'gale_bow' ? 26 : 16,
        primaryColor: VALTRA_PALETTE_BY_KEY.venom_emerald,
        secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
        duration: skillId === 'gale_bow' ? 0.36 : 0.18
      });
      if (skillId === 'gale_bow') {
        pushPrim({
          kind: 'radial_burst_ring',
          wx: fromWx,
          wy: fromWy,
          oy: -14,
          radiusPx: 42,
          primaryColor: VALTRA_PALETTE_BY_KEY.venom_emerald,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          duration: 0.38
        });
        return { spawned, recycledCount };
      }
      if (skillId === 'soul_convert') {
        pushPrim({
          kind: 'heal_ring',
          layer: 'ground',
          wx: fromWx,
          wy: fromWy,
          oy: 0,
          radiusPx: 34,
          primaryColor: VALTRA_PALETTE_BY_KEY.arcane_azure,
          secondaryColor: VALTRA_PALETTE_BY_KEY.blood_scarlet,
          duration: 0.46
        });
        pushPrim({
          kind: 'vertical_shock_ring',
          wx: fromWx,
          wy: fromWy,
          oy: -24,
          radiusPx: 26,
          primaryColor: VALTRA_PALETTE_BY_KEY.arcane_azure,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          duration: 0.42
        });
        return { spawned, recycledCount };
      }

      const offsets =
        skillId === 'triple_arrow' || skillId === 'spirit_pierce_arrow'
          ? resolveMultiHitStaggerOffsets(skillId)
          : [0];
      const fanAngles = offsets.length === 3 ? [-0.14, 0, 0.14] : [0];
      for (let s = 0; s < offsets.length; s += 1) {
        const delayMs = offsets[s];
        const shotAng = angleRad + (fanAngles[s] || 0);
        pushPrim({
          kind: 'arrow_wind_trail',
          wx,
          wy,
          fromWx,
          fromWy,
          oy: -24 + (s - 1) * 3,
          angleRad: shotAng,
          lengthPx: skillId === 'spirit_pierce_arrow' ? 38 : 28,
          primaryColor: VALTRA_PALETTE_BY_KEY.venom_emerald,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          delayMs,
          duration: 0.2
        });
        pushPrim({
          kind: 'pierce_flash',
          wx,
          wy,
          ox: (s - 1) * 5,
          oy: -24 + (s - 1) * 4,
          angleRad: shotAng,
          radiusPx: isCrit || skillId === 'spirit_pierce_arrow' ? 18 : 13,
          primaryColor: VALTRA_PALETTE_BY_KEY.venom_emerald,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          delayMs: delayMs + 55,
          duration: 0.18
        });
      }
      if (skillId === 'bind_arrow') {
        pushPrim({
          kind: 'bind_snare_ring',
          layer: 'ground',
          wx,
          wy,
          oy: 0,
          radiusPx: 26,
          primaryColor: VALTRA_PALETTE_BY_KEY.venom_emerald,
          secondaryColor: VALTRA_PALETTE_BY_KEY.flora_fern,
          delayMs: 60,
          duration: 0.65
        });
      }
      return { spawned, recycledCount };
    }

    if (classId === 'wizard') {
      if (skillId) {
        pushPrim({
          kind: 'arcane_magic_circle',
          layer: 'ground',
          wx: fromWx,
          wy: fromWy,
          oy: 0,
          radiusPx: 30,
          primaryColor:
            skillId === 'single_heal' || skillId === 'mass_heal'
              ? VALTRA_PALETTE_BY_KEY.venom_emerald
              : VALTRA_PALETTE_BY_KEY.gold_legend,
          secondaryColor: VALTRA_PALETTE_BY_KEY.arcane_azure,
          duration: 0.42
        });
      }

      if (skillId === 'meteor_strike' || skillId === 'holy_light_judgment') {
        const isHoly = skillId === 'holy_light_judgment';
        pushPrim({
          kind: 'meteor_core_drop',
          wx,
          wy,
          oy: -20,
          radiusPx: isHoly ? 20 : 22,
          primaryColor: isHoly ? VALTRA_PALETTE_BY_KEY.gold_legend : VALTRA_PALETTE_BY_KEY.flame_ember,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          duration: 0.28
        });
        pushPrim({
          kind: 'radial_burst_ring',
          wx,
          wy,
          oy: -6,
          radiusPx: isHoly ? 62 : 68,
          primaryColor: isHoly ? VALTRA_PALETTE_BY_KEY.gold_legend : VALTRA_PALETTE_BY_KEY.flame_amber,
          secondaryColor: isHoly ? VALTRA_PALETTE_BY_KEY.holy_ivory : VALTRA_PALETTE_BY_KEY.blood_scarlet,
          delayMs: isHoly ? 40 : 220,
          duration: 0.36
        });
        pushPrim({
          kind: 'scorch_decal',
          layer: 'ground',
          wx,
          wy,
          oy: 0,
          radiusPx: 46,
          primaryColor: VALTRA_PALETTE_BY_KEY.shadow_obsidian,
          secondaryColor: isHoly ? VALTRA_PALETTE_BY_KEY.gold_antique : VALTRA_PALETTE_BY_KEY.flame_ember,
          delayMs: isHoly ? 40 : 220,
          duration: 1.2
        });
        const emberCount = lightweight ? 3 : 6;
        for (let i = 0; i < emberCount; i += 1) {
          const eAng = (i / emberCount) * Math.PI * 2 + nextRand() * 0.5;
          const spd = 38 + nextRand() * 58;
          pushPrim({
            kind: 'ember_spark',
            wx,
            wy,
            ox: (nextRand() - 0.5) * 10,
            oy: -12,
            vx: Math.cos(eAng) * spd,
            vy: Math.sin(eAng) * spd - 52,
            gravity: 135,
            radiusPx: 3,
            primaryColor: isHoly ? VALTRA_PALETTE_BY_KEY.gold_legend : VALTRA_PALETTE_BY_KEY.flame_amber,
            secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
            delayMs: isHoly ? 45 : 225,
            duration: 0.38 + nextRand() * 0.16
          });
        }
        return { spawned, recycledCount };
      }

      if (skillId === 'single_heal' || skillId === 'mass_heal') {
        pushPrim({
          kind: 'heal_ring',
          layer: 'ground',
          wx,
          wy,
          oy: 0,
          radiusPx: skillId === 'mass_heal' ? 54 : 30,
          primaryColor: VALTRA_PALETTE_BY_KEY.venom_emerald,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          duration: 0.48
        });
        const crossCount = skillId === 'mass_heal' ? 5 : 4;
        for (let i = 0; i < crossCount; i += 1) {
          pushPrim({
            kind: 'heal_cross',
            wx,
            wy,
            ox: (i - (crossCount - 1) * 0.5) * 11,
            oy: -16 - (i % 2) * 8,
            vx: 0,
            vy: -36 - nextRand() * 14,
            radiusPx: 5,
            primaryColor: VALTRA_PALETTE_BY_KEY.venom_emerald,
            secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
            delayMs: i * 45,
            duration: 0.52
          });
        }
        return { spawned, recycledCount };
      }

      if (skillId === 'mana_shield') {
        pushPrim({
          kind: 'mana_sphere_shield',
          wx: fromWx,
          wy: fromWy,
          oy: -26,
          radiusPx: 28,
          primaryColor: VALTRA_PALETTE_BY_KEY.arcane_azure,
          secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
          duration: 0.52
        });
        return { spawned, recycledCount };
      }

      if (skillId === 'mana_drain') {
        const moteCount = lightweight ? 2 : 4;
        for (let i = 0; i < moteCount; i += 1) {
          pushPrim({
            kind: 'mana_siphon_mote',
            wx: fromWx,
            wy: fromWy,
            fromWx: wx,
            fromWy: wy,
            oy: -24 + (i - 1.5) * 5,
            radiusPx: 4,
            primaryColor: VALTRA_PALETTE_BY_KEY.arcane_azure,
            secondaryColor: VALTRA_PALETTE_BY_KEY.arcane_violet,
            delayMs: i * 45,
            duration: 0.28
          });
        }
      }

      pushPrim({
        kind: 'arcane_bolt_trail',
        wx,
        wy,
        fromWx,
        fromWy,
        oy: -24,
        angleRad,
        radiusPx: skillId === 'mana_bolt' ? 14 : 11,
        primaryColor: VALTRA_PALETTE_BY_KEY.arcane_azure,
        secondaryColor: VALTRA_PALETTE_BY_KEY.arcane_violet,
        duration: 0.22
      });
      return { spawned, recycledCount };
    }

    // 그림자 암살자 (dark)
    if (skillId === 'shadow_evasion') {
      pushPrim({
        kind: 'shadow_mist_wave',
        wx: fromWx,
        wy: fromWy,
        oy: -18,
        radiusPx: 36,
        primaryColor: VALTRA_PALETTE_BY_KEY.arcane_violet,
        secondaryColor: VALTRA_PALETTE_BY_KEY.shadow_obsidian,
        duration: 0.44
      });
      return { spawned, recycledCount };
    }

    if (skillId === 'abyss_fang' && Math.hypot(wx - fromWx, wy - fromWy) < 0.05) {
      pushPrim({
        kind: 'shadow_mist_wave',
        wx: fromWx,
        wy: fromWy,
        oy: -20,
        radiusPx: 48,
        primaryColor: VALTRA_PALETTE_BY_KEY.blood_scarlet,
        secondaryColor: VALTRA_PALETTE_BY_KEY.arcane_violet,
        duration: 0.48
      });
      pushPrim({
        kind: 'dual_x_slash',
        wx: fromWx,
        wy: fromWy,
        oy: -28,
        radiusPx: 34,
        primaryColor: VALTRA_PALETTE_BY_KEY.blood_scarlet,
        secondaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
        duration: 0.34
      });
      pushPrim({
        kind: 'crit_center_flash',
        wx: fromWx,
        wy: fromWy,
        oy: -28,
        radiusPx: 22,
        primaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
        secondaryColor: VALTRA_PALETTE_BY_KEY.blood_scarlet,
        duration: 0.28
      });
      return { spawned, recycledCount };
    }

    pushPrim({
      kind: 'shadow_dash_ghost',
      wx,
      wy,
      fromWx,
      fromWy,
      oy: -24,
      angleRad,
      lengthPx: skillId === 'shadow_strike' ? 38 : 22,
      primaryColor: VALTRA_PALETTE_BY_KEY.arcane_violet,
      secondaryColor: VALTRA_PALETTE_BY_KEY.shadow_obsidian,
      duration: 0.18
    });

    const slashDelays =
      skillId === 'shadow_strike' || skillId === 'abyss_fang'
        ? resolveMultiHitStaggerOffsets(skillId)
        : [0];
    for (let s = 0; s < slashDelays.length; s += 1) {
      pushPrim({
        kind: 'dual_x_slash',
        wx,
        wy,
        ox: s * 3,
        oy: -25 - s * 2,
        angleRad: angleRad + (s === 0 ? 0 : 0.35),
        radiusPx: skillId === 'shadow_strike' || isCrit ? 26 : 20,
        primaryColor: VALTRA_PALETTE_BY_KEY.arcane_violet,
        secondaryColor: VALTRA_PALETTE_BY_KEY.blood_scarlet,
        delayMs: slashDelays[s],
        duration: 0.2
      });
    }
    pushPrim({
      kind: 'crit_center_flash',
      wx,
      wy,
      oy: -25,
      radiusPx: isCrit || skillId === 'shadow_strike' ? 18 : 12,
      primaryColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
      secondaryColor: VALTRA_PALETTE_BY_KEY.arcane_violet,
      delayMs: slashDelays[slashDelays.length - 1],
      duration: 0.18
    });

    return { spawned, recycledCount };
  }

  function ingestExternalParticle(pt, aoiOpts = null) {
    if (powerSaveActive) return null;
    if (!pt || ingestedParticles.has(pt)) return null;
    ingestedParticles.add(pt);
    const wx = Number(pt.wx) || 0;
    const wy = Number(pt.wy) || 0;
    if (isCulledOutsideAoi(wx, wy, aoiOpts)) {
      return null;
    }
    const { slot, recycled } = acquireSlot(particlePool);

    slot.active = true;
    slot.seq = seqCounter++;
    slot.wx = wx;
    slot.wy = wy;
    slot.ox = Number(pt.ox) || 0;
    slot.oy = Number(pt.oy) || -20;
    slot.vx = Number(pt.vx) || 0;
    slot.vy = Number(pt.vy) || 0;
    slot.gravity = 130;
    slot.color = resolvePaletteFxColor(pt.color, 'holy_ivory');
    slot.rimColor = VALTRA_PALETTE_BY_KEY.abyss_void;
    slot.size = Math.max(1, Math.min(5, Math.round(Number(pt.size) || 2)));
    slot.age = Math.max(0, Number(pt.age) || 0);
    slot.life = Math.max(0.05, Number(pt.life) || 0.45);
    slot.sourceRef = pt;

    return { slot, recycled };
  }

  function computeComboStagger(wx, wy) {
    let maxNearbyCombo = -1;
    for (let i = 0; i < floaterPool.length; i += 1) {
      const f = floaterPool[i];
      if (!f.active) continue;
      if (elapsedClock - f.spawnClock <= 0.55 && Math.hypot(f.wx - wx, f.wy - wy) <= 0.9) {
        if (f.comboIndex > maxNearbyCombo) {
          maxNearbyCombo = f.comboIndex;
        }
      }
    }
    const nextCombo = maxNearbyCombo + 1;
    const idx = nextCombo % STAGGER_X_PATTERN.length;
    return {
      comboIndex: nextCombo,
      staggerX: STAGGER_X_PATTERN[idx],
      staggerY: STAGGER_Y_PATTERN[idx]
    };
  }

  function formatFloaterDisplayText(rawText, normStyle, preserveRawText = false) {
    const str = String(rawText ?? '');
    if (preserveRawText) {
      return str;
    }
    if (normStyle === 'damage') {
      if (!str) return '-0';
      return /^[0-9]+$/.test(str) ? `-${str}` : str;
    }
    if (normStyle === 'crit') {
      const suffixed = str.endsWith('!') ? str : `${str}!`;
      return `✦ ${suffixed}`;
    }
    if (normStyle === 'stun') {
      if (!str) return 'STUN!';
      return str.toUpperCase().includes('STUN') || str.includes('기절') ? str : `${str} STUN!`;
    }
    if (normStyle === 'bind') {
      if (!str) return 'BIND!';
      return str.toUpperCase().includes('BIND') || str.includes('속박') ? str : `${str} BIND!`;
    }
    if (normStyle === 'weakness') {
      if (str.startsWith('✦')) {
        return str.startsWith('✦ ') ? str : `✦ ${str.slice(1).trim()}`;
      }
      return `✦ ${str}`;
    }
    if (normStyle === 'miss') {
      return str || 'MISS';
    }
    if (normStyle === 'heal') {
      if (!str) return '+0';
      return /^[0-9]+$/.test(str) ? `+${str}` : str;
    }
    return str;
  }

  function spawnFloater(params = {}) {
    if (isSkippedByPowerSave(params)) {
      return { slot: null, recycled: false, stagger: null, skipped: true, skippedByPowerSave: true };
    }
    const wx = Number(params.wx) || 0;
    const wy = Number(params.wy) || 0;
    if (isCulledOutsideAoi(wx, wy, params)) {
      return { slot: null, recycled: false, stagger: null, skipped: true, culledByAoi: true };
    }
    const rawStyle = typeof params.style === 'string' ? params.style.trim().toLowerCase() : 'normal';
    const normStyle = rawStyle in FLOATER_STYLE_SPECS ? rawStyle : 'normal';
    const spec = FLOATER_STYLE_SPECS[normStyle];
    const hasExplicitStagger =
      Number.isFinite(Number(params.staggerX)) || Number.isFinite(Number(params.staggerY));
    const stagger = hasExplicitStagger
      ? {
          comboIndex: Math.max(0, Math.trunc(Number(params.stepIndex) || 0)),
          staggerX: Math.round(Number(params.staggerX) || 0),
          staggerY: Math.round(Number(params.staggerY) || 0)
        }
      : computeComboStagger(wx, wy);
    const { slot, recycled } = acquireSlot(floaterPool);

    slot.active = true;
    slot.seq = seqCounter++;
    slot.wx = wx;
    slot.wy = wy;
    slot.text = String(params.text ?? '');
    slot.displayText = formatFloaterDisplayText(
      slot.text,
      normStyle,
      Boolean(params.preserveRawText)
    );
    slot.headerLabel = params.headerLabel
      ? String(params.headerLabel)
      : params.showCritHeader === true && normStyle === 'crit'
        ? 'CRITICAL'
        : '';
    slot.style = normStyle;
    slot.fillColor = spec.fillColor;
    slot.accentColor = spec.accentColor;
    slot.outlineColor = spec.outlineColor;
    slot.baseFontSize = spec.baseFontSize;
    slot.delaySec = Math.max(0, (Number(params.delayMs) || 0) / 1000);
    slot.age = Math.max(0, Number(params.age) || 0);
    slot.life = Math.max(0.1, Number(params.life) || spec.life);
    slot.driftX = Number.isFinite(Number(params.driftX))
      ? Number(params.driftX)
      : Math.round((nextRand() - 0.5) * 14);
    slot.comboIndex = stagger.comboIndex;
    slot.staggerX = stagger.staggerX;
    slot.staggerY = stagger.staggerY;
    slot.liftPx = spec.liftPx;
    slot.bounce = spec.bounce;
    slot.spawnClock = elapsedClock;
    slot.sourceRef = params.sourceRef || null;

    return { slot, recycled, stagger };
  }

  function spawnMultiHitFloaters({
    wx = 0,
    wy = 0,
    damages = [],
    skillId = null,
    staggerOffsetsMs = null,
    isCrit = false,
    statusTag = '',
    aoiOrigin,
    aoiRadius,
    powerSave
  } = {}) {
    if (isSkippedByPowerSave({ powerSave })) {
      return { spawned: 0, entries: [], skipped: true, skippedByPowerSave: true };
    }
    const list = Array.isArray(damages) && damages.length > 0 ? damages : [0];
    const layout = computeMultiHitFloaterLayout({
      skillId,
      staggerOffsetsMs,
      hitCount: list.length,
      yStepPx: 13,
      xStepPx: 11
    });
    const entries = [];
    for (let i = 0; i < layout.length; i += 1) {
      const dmgVal = Math.max(0, Math.round(Number(list[i] ?? list[list.length - 1]) || 0));
      const step = layout[i];
      const tagSuffix = i === layout.length - 1 && statusTag ? ` ${statusTag}` : '';
      const style = statusTag === 'STUN!' && i === layout.length - 1
        ? 'stun'
        : statusTag === 'BIND!' && i === layout.length - 1
          ? 'bind'
          : isCrit
            ? 'crit'
            : 'damage';
      const res = spawnFloater({
        wx,
        wy,
        text: `-${dmgVal}${tagSuffix}`,
        preserveRawText: true,
        headerLabel: isCrit ? 'CRITICAL' : '',
        style,
        delayMs: step.delayMs,
        stepIndex: step.stepIndex,
        staggerX: step.offsetX,
        staggerY: step.offsetY,
        driftX: 0,
        aoiOrigin,
        aoiRadius
      });
      if (res.slot) {
        entries.push({
          slot: res.slot,
          delayMs: step.delayMs,
          offsetX: step.offsetX,
          offsetY: step.offsetY
        });
      }
    }
    return { spawned: entries.length, entries, skipped: false };
  }

  function resolveAttackEffectType(state, floaterStyle) {
    if (floaterStyle === 'crit') return 'crit';
    const classId = state?.player?.classId || 'knight';
    if (classId === 'elf') return 'pierce';
    if (classId === 'wizard') return 'skill';
    return 'slash';
  }

  function update(dtRaw = 0) {
    if (powerSaveActive) return;
    const dt = Math.max(0, Number(dtRaw) || 0);
    elapsedClock += dt;

    for (let i = 0; i < hitEffectPool.length; i += 1) {
      const fx = hitEffectPool[i];
      if (!fx.active) continue;
      fx.age += dt;
      if (fx.age >= fx.duration) {
        fx.active = false;
        continue;
      }
      fx.frameIndex = Math.min(
        fx.frameCount - 1,
        Math.max(0, Math.floor(fx.age / fx.frameDuration))
      );
    }

    for (let i = 0; i < particlePool.length; i += 1) {
      const pt = particlePool[i];
      if (!pt.active) continue;
      if (pt.sourceRef) {
        pt.wx = Number(pt.sourceRef.wx) || pt.wx;
        pt.wy = Number(pt.sourceRef.wy) || pt.wy;
        pt.ox = Number(pt.sourceRef.ox) || 0;
        pt.oy = Number(pt.sourceRef.oy) || 0;
        pt.age = Number(pt.sourceRef.age) || 0;
        pt.life = Math.max(0.05, Number(pt.sourceRef.life) || pt.life);
        if (pt.age >= pt.life) {
          pt.active = false;
          pt.sourceRef = null;
        }
      } else {
        pt.age += dt;
        if (pt.age >= pt.life) {
          pt.active = false;
          continue;
        }
        pt.ox += pt.vx * dt;
        pt.oy += pt.vy * dt;
        pt.vy += pt.gravity * dt;
      }
    }

    for (let i = 0; i < fxPrimitivePool.length; i += 1) {
      const prim = fxPrimitivePool[i];
      if (!prim.active) continue;
      if (prim.delaySec > 0) {
        if (dt <= prim.delaySec) {
          prim.delaySec -= dt;
          continue;
        }
        const remDt = dt - prim.delaySec;
        prim.delaySec = 0;
        prim.age += remDt;
      } else {
        prim.age += dt;
      }
      if (prim.age >= prim.duration) {
        prim.active = false;
        continue;
      }
      if (prim.vx !== 0 || prim.vy !== 0 || prim.gravity !== 0) {
        prim.ox += prim.vx * dt;
        prim.oy += prim.vy * dt;
        prim.vy += prim.gravity * dt;
      }
    }

    for (let i = 0; i < floaterPool.length; i += 1) {
      const fl = floaterPool[i];
      if (!fl.active) continue;
      if (fl.delaySec > 0) {
        if (dt <= fl.delaySec) {
          fl.delaySec -= dt;
          continue;
        }
        const remDt = dt - fl.delaySec;
        fl.delaySec = 0;
        fl.age += remDt;
        if (fl.age >= fl.life) {
          fl.active = false;
          fl.sourceRef = null;
        }
        continue;
      }
      if (fl.sourceRef && !(Number(fl.sourceRef.delayMs) > 0)) {
        fl.age = Number(fl.sourceRef.age) || 0;
        fl.life = Math.max(0.1, Number(fl.sourceRef.life) || fl.life);
        if (fl.age >= fl.life) {
          fl.active = false;
          fl.sourceRef = null;
        }
      } else {
        fl.age += dt;
        if (fl.age >= fl.life) {
          fl.active = false;
          fl.sourceRef = null;
        }
      }
    }
  }

  function clear() {
    for (let i = 0; i < hitEffectPool.length; i += 1) hitEffectPool[i].active = false;
    for (let i = 0; i < particlePool.length; i += 1) {
      particlePool[i].active = false;
      particlePool[i].sourceRef = null;
    }
    for (let i = 0; i < fxPrimitivePool.length; i += 1) {
      fxPrimitivePool[i].active = false;
    }
    for (let i = 0; i < floaterPool.length; i += 1) {
      floaterPool[i].active = false;
      floaterPool[i].sourceRef = null;
      floaterPool[i].headerLabel = '';
      floaterPool[i].delaySec = 0;
    }
  }

  function syncFromGameState(state) {
    if (!state) return;
    setPowerSave(Boolean(state.powerSaveActive));
    if (powerSaveActive) return;

    const mapId = String(state.player?.mapId || '');
    if (mapId && lastSyncedMapId && mapId !== lastSyncedMapId) {
      clear();
      lastSyncedWorldTime = null;
    }
    if (mapId) lastSyncedMapId = mapId;

    const nowWorld = Number(state.worldTime);
    let dt = 0;
    if (Number.isFinite(nowWorld)) {
      if (lastSyncedWorldTime !== null && nowWorld >= lastSyncedWorldTime) {
        dt = Math.min(0.1, nowWorld - lastSyncedWorldTime);
      }
      lastSyncedWorldTime = nowWorld;
    }

    const aoiOrigin =
      state.player && Number.isFinite(Number(state.player.x)) && Number.isFinite(Number(state.player.y))
        ? state.player
        : defaultAoiOrigin;
    const aoiOpts = aoiOrigin ? { aoiOrigin, aoiRadius: defaultAoiRadius } : null;

    if (Array.isArray(state.signatureFxEvents) && state.signatureFxEvents.length > 0) {
      for (let i = 0; i < state.signatureFxEvents.length; i += 1) {
        const sig = state.signatureFxEvents[i];
        if (!sig || ingestedSignatureEvents.has(sig)) continue;
        ingestedSignatureEvents.add(sig);
        spawnClassSignatureVfx({
          ...sig,
          ...(aoiOpts || {})
        });
      }
      state.signatureFxEvents.length = 0;
    }

    const groundEffects = state.groundEffects;
    if (Array.isArray(groundEffects)) {
      for (let i = 0; i < groundEffects.length; i += 1) {
        const ef = groundEffects[i];
        if (!ef || ingestedGroundEffects.has(ef)) continue;
        ingestedGroundEffects.add(ef);
        if (ef.type === 'skill_vfx') {
          const hitType =
            ef.skillId === 'shadow_strike' || ef.skillId === 'abyss_fang'
              ? 'crit'
              : ef.skillId === 'spirit_pierce_arrow' || ef.skillId === 'bind_arrow'
                ? 'pierce'
                : 'skill';
          spawnHitEffect({ type: hitType, wx: ef.x, wy: ef.y, offsetY: -24, ...(aoiOpts || {}) });
        } else if (
          ef.type === 'mini_fireball_burst' ||
          ef.type === 'stun_wave' ||
          ef.type === 'meteor_ring'
        ) {
          spawnHitEffect({ type: 'skill', wx: ef.x, wy: ef.y, offsetY: -22, ...(aoiOpts || {}) });
        } else if (ef.type === 'cross_slash') {
          spawnHitEffect({ type: 'crit', wx: ef.x, wy: ef.y, offsetY: -26, ...(aoiOpts || {}) });
        }
      }
    }

    const particles = state.particles;
    if (Array.isArray(particles)) {
      for (let i = 0; i < particles.length; i += 1) {
        ingestExternalParticle(particles[i], aoiOpts);
      }
    }

    const floatingTexts = state.floatingTexts;
    if (Array.isArray(floatingTexts)) {
      const facingDir = Number(state.actorState?.facing) < 0 ? 'left' : 'right';
      for (let i = 0; i < floatingTexts.length; i += 1) {
        const ft = floatingTexts[i];
        if (!ft || ingestedFloaters.has(ft)) continue;
        ingestedFloaters.add(ft);

        const res = spawnFloater({
          wx: ft.wx,
          wy: ft.wy,
          text: ft.text,
          style: ft.style,
          preserveRawText: Boolean(ft.preserveRawText),
          headerLabel: ft.headerLabel || '',
          showCritHeader: Boolean(ft.showCritHeader),
          delayMs: ft.delayMs || 0,
          stepIndex: ft.stepIndex,
          staggerX: ft.staggerX,
          staggerY: ft.staggerY,
          age: ft.age,
          life: ft.life,
          driftX: ft.driftX,
          sourceRef: ft,
          ...(aoiOpts || {})
        });
        if (!res.slot) continue;

        const txt = String(ft.text || '');
        if (
          (res.slot.style === 'normal' ||
            res.slot.style === 'damage' ||
            res.slot.style === 'crit' ||
            res.slot.style === 'stun' ||
            res.slot.style === 'weakness') &&
          !txt.includes('소환') &&
          !txt.includes('기절') &&
          !txt.includes('축성') &&
          !(Number(ft.stepIndex) > 0)
        ) {
          const fxType =
            res.slot.style === 'weakness'
              ? 'skill'
              : resolveAttackEffectType(state, res.slot.style === 'stun' ? 'crit' : res.slot.style);
          spawnHitEffect({
            type: fxType,
            wx: ft.wx,
            wy: ft.wy,
            offsetX: Math.round(res.stagger.staggerX * 0.35),
            offsetY: -28 + Math.round(res.stagger.staggerY * 0.25),
            direction: facingDir,
            ...(aoiOpts || {})
          });
          if (res.slot.style === 'weakness') {
            spawnParticles({
              wx: ft.wx,
              wy: ft.wy,
              kind: 'weakness',
              count: 6,
              ...(aoiOpts || {})
            });
          }
        } else if (res.slot.style === 'player_hit') {
          spawnHitEffect({
            type: 'slash',
            wx: ft.wx,
            wy: ft.wy,
            offsetY: -28,
            direction: facingDir === 'right' ? 'left' : 'right',
            ...(aoiOpts || {})
          });
          spawnParticles({ wx: ft.wx, wy: ft.wy, kind: 'player_hit', count: 5, ...(aoiOpts || {}) });
        }
      }
    }

    update(dt);
  }

  function drawSingleSignaturePrimitive(ctx, prim, worldToScreen) {
    const t = Math.max(0, Math.min(1, prim.age / prim.duration));
    const fade = Math.max(0.05, 1 - t);
    const pos = worldToScreen(prim.wx, prim.wy);
    const sx = Math.round(pos.sx + prim.ox);
    const sy = Math.round(pos.sy + prim.oy);

    if (prim.kind === 'scorch_decal') {
      const rx = Math.round(prim.radiusPx * (0.9 + t * 0.12));
      const ry = Math.max(4, Math.round(rx * 0.5));
      ctx.globalAlpha = Number((0.46 * (1 - t * t)).toFixed(3));
      if (typeof ctx.ellipse === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.beginPath();
        ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = prim.secondaryColor;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(sx, sy, Math.round(rx * 0.68), Math.round(ry * 0.68), 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.fillRect(sx - Math.round(rx * 0.6), sy - Math.round(ry * 0.4), Math.round(rx * 1.2), Math.round(ry * 0.8));
      }
      return;
    }

    if (
      prim.kind === 'hex_bastion_ring' ||
      prim.kind === 'bind_snare_ring' ||
      prim.kind === 'arcane_magic_circle' ||
      prim.kind === 'heal_ring'
    ) {
      const expand = prim.kind === 'bind_snare_ring' ? 1.15 - t * 0.22 : 0.55 + t * 0.55;
      const rx = Math.max(6, Math.round(prim.radiusPx * expand));
      const ry = Math.max(3, Math.round(rx * 0.5));
      ctx.globalAlpha = Number((0.78 * fade).toFixed(3));
      if (prim.kind === 'hex_bastion_ring' && typeof ctx.moveTo === 'function' && typeof ctx.stroke === 'function') {
        ctx.strokeStyle = prim.primaryColor;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        for (let v = 0; v <= 6; v += 1) {
          const ang = (v / 6) * Math.PI * 2 + t * 0.5;
          const vx = sx + Math.cos(ang) * rx;
          const vy = sy + Math.sin(ang) * ry;
          if (v === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.stroke();
      } else if (typeof ctx.ellipse === 'function') {
        ctx.strokeStyle = prim.primaryColor;
        ctx.lineWidth = prim.kind === 'arcane_magic_circle' ? 2.2 : 2.5;
        ctx.beginPath();
        ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = prim.secondaryColor;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(sx, sy, Math.round(rx * 0.64), Math.round(ry * 0.64), 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.fillRect(sx - rx, sy - 1, rx * 2, 2);
      }
      return;
    }

    if (prim.kind === 'crescent_arc') {
      const r = prim.radiusPx * (0.72 + t * 0.42);
      const ang = prim.angleRad;
      ctx.globalAlpha = Number((0.92 * fade).toFixed(3));
      if (
        typeof ctx.quadraticCurveTo === 'function' &&
        typeof ctx.beginPath === 'function' &&
        typeof ctx.stroke === 'function'
      ) {
        const startX = sx + Math.cos(ang - 1.15) * r;
        const startY = sy + Math.sin(ang - 1.15) * r;
        const ctrlX = sx + Math.cos(ang) * (r * 1.55);
        const ctrlY = sy + Math.sin(ang) * (r * 1.55);
        const endX = sx + Math.cos(ang + 1.15) * r;
        const endY = sy + Math.sin(ang + 1.15) * r;

        ctx.strokeStyle = prim.primaryColor;
        ctx.lineWidth = prim.thicknessPx + 1.5;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        ctx.stroke();

        ctx.strokeStyle = prim.secondaryColor;
        ctx.lineWidth = Math.max(1.2, prim.thicknessPx - 0.8);
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        ctx.stroke();
      } else if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.fillRect(sx - 6, sy - 2, 12, 4);
      }
      return;
    }

    if (prim.kind === 'vertical_shock_ring' || prim.kind === 'radial_burst_ring' || prim.kind === 'mana_sphere_shield' || prim.kind === 'shadow_mist_wave' || prim.kind === 'wind_gather_ring') {
      const grow =
        prim.kind === 'wind_gather_ring'
          ? 1.15 - t * 0.55
          : prim.kind === 'mana_sphere_shield'
            ? 0.88 + Math.sin(t * Math.PI) * 0.16
            : 0.38 + t * 0.78;
      const rx = Math.max(4, Math.round(prim.radiusPx * grow));
      const ry =
        prim.kind === 'vertical_shock_ring'
          ? Math.max(6, Math.round(rx * 1.25))
          : prim.kind === 'mana_sphere_shield'
            ? rx
            : Math.max(4, Math.round(rx * 0.54));
      ctx.globalAlpha = Number((0.86 * fade).toFixed(3));
      if (typeof ctx.ellipse === 'function') {
        ctx.strokeStyle = prim.primaryColor;
        ctx.lineWidth = prim.kind === 'radial_burst_ring' ? 3.2 : 2.2;
        ctx.beginPath();
        ctx.ellipse(sx, sy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = prim.secondaryColor;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(sx, sy, Math.max(2, Math.round(rx * 0.65)), Math.max(2, Math.round(ry * 0.65)), 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.fillRect(sx - 4, sy - 4, 8, 8);
      }
      return;
    }

    if (prim.kind === 'stun_star_orbit') {
      ctx.globalAlpha = Number(Math.min(1, fade * 1.35).toFixed(3));
      for (let s = 0; s < 3; s += 1) {
        const ang = prim.age * 7.2 + (s * Math.PI * 2) / 3;
        const starX = Math.round(sx + Math.cos(ang) * prim.radiusPx);
        const starY = Math.round(sy + Math.sin(ang) * (prim.radiusPx * 0.34));
        const trailX = Math.round(sx + Math.cos(ang - 0.35) * prim.radiusPx);
        const trailY = Math.round(sy + Math.sin(ang - 0.35) * (prim.radiusPx * 0.34));
        if (typeof ctx.fillRect === 'function') {
          ctx.fillStyle = prim.primaryColor;
          ctx.fillRect(trailX - 1, trailY - 1, 2, 2);
          ctx.fillRect(starX - 2, starY, 5, 1);
          ctx.fillRect(starX, starY - 2, 1, 5);
          ctx.fillStyle = prim.secondaryColor;
          ctx.fillRect(starX, starY, 1, 1);
        }
      }
      return;
    }

    if (
      prim.kind === 'arrow_wind_trail' ||
      prim.kind === 'arcane_bolt_trail' ||
      prim.kind === 'shadow_dash_ghost' ||
      prim.kind === 'mana_siphon_mote'
    ) {
      const fromPos = worldToScreen(prim.fromWx, prim.fromWy);
      const u = Math.min(1, t * 1.15);
      const curX = Math.round(fromPos.sx + (pos.sx - fromPos.sx) * u);
      const curY = Math.round(fromPos.sy + prim.oy + (pos.sy - fromPos.sy) * u);
      ctx.globalAlpha = Number((0.9 * fade).toFixed(3));
      if (prim.kind === 'mana_siphon_mote') {
        if (typeof ctx.fillRect === 'function') {
          ctx.fillStyle = prim.primaryColor;
          ctx.fillRect(curX - 3, curY - 3, 6, 6);
          ctx.fillStyle = prim.secondaryColor;
          ctx.fillRect(curX - 1, curY - 1, 2, 2);
        }
        return;
      }
      const tailX = Math.round(curX - Math.cos(prim.angleRad) * prim.lengthPx);
      const tailY = Math.round(curY - Math.sin(prim.angleRad) * prim.lengthPx);
      if (typeof ctx.moveTo === 'function' && typeof ctx.stroke === 'function') {
        ctx.strokeStyle = prim.primaryColor;
        ctx.lineWidth = prim.kind === 'shadow_dash_ghost' ? 5 : 2.6;
        ctx.beginPath();
        ctx.moveTo(tailX, tailY);
        ctx.lineTo(curX, curY);
        ctx.stroke();
        ctx.strokeStyle = prim.secondaryColor;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(Math.round((tailX + curX) * 0.5), Math.round((tailY + curY) * 0.5));
        ctx.lineTo(curX, curY);
        ctx.stroke();
      } else if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.fillRect(curX - 3, curY - 2, 6, 4);
      }
      return;
    }

    if (prim.kind === 'dual_x_slash') {
      const r = Math.round(prim.radiusPx * (0.75 + t * 0.35));
      ctx.globalAlpha = Number((0.94 * fade).toFixed(3));
      if (typeof ctx.moveTo === 'function' && typeof ctx.stroke === 'function') {
        ctx.strokeStyle = prim.primaryColor;
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.moveTo(sx - r, sy - Math.round(r * 0.8));
        ctx.lineTo(sx + r, sy + Math.round(r * 0.8));
        ctx.moveTo(sx + r, sy - Math.round(r * 0.8));
        ctx.lineTo(sx - r, sy + Math.round(r * 0.8));
        ctx.stroke();

        ctx.strokeStyle = prim.secondaryColor;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(sx - Math.round(r * 0.85), sy - Math.round(r * 0.68));
        ctx.lineTo(sx + Math.round(r * 0.85), sy + Math.round(r * 0.68));
        ctx.moveTo(sx + Math.round(r * 0.85), sy - Math.round(r * 0.68));
        ctx.lineTo(sx - Math.round(r * 0.85), sy + Math.round(r * 0.68));
        ctx.stroke();
      } else if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.fillRect(sx - 5, sy - 5, 10, 10);
      }
      return;
    }

    if (prim.kind === 'meteor_core_drop') {
      const dropX = Math.round(sx + (1 - t) * 110);
      const dropY = Math.round(sy - (1 - t) * 210);
      ctx.globalAlpha = Number((0.94 * (1 - t * 0.35)).toFixed(3));
      if (typeof ctx.arc === 'function') {
        ctx.strokeStyle = prim.primaryColor;
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.moveTo(dropX, dropY);
        ctx.lineTo(dropX + 36, dropY - 68);
        ctx.stroke();

        ctx.fillStyle = prim.primaryColor;
        ctx.beginPath();
        ctx.arc(dropX, dropY, Math.round(prim.radiusPx * 0.65), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = prim.secondaryColor;
        ctx.beginPath();
        ctx.arc(dropX, dropY, Math.round(prim.radiusPx * 0.34), 0, Math.PI * 2);
        ctx.fill();
      } else if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.fillRect(dropX - 6, dropY - 6, 12, 12);
      }
      return;
    }

    if (prim.kind === 'heal_cross') {
      const arm = Math.max(3, Math.round(prim.radiusPx));
      ctx.globalAlpha = Number((0.92 * fade).toFixed(3));
      if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.fillRect(sx - arm, sy - 1, arm * 2 + 1, 3);
        ctx.fillRect(sx - 1, sy - arm, 3, arm * 2 + 1);
        ctx.fillStyle = prim.secondaryColor;
        ctx.fillRect(sx - 1, sy - 1, 3, 3);
      }
      return;
    }

    if (prim.kind === 'pierce_flash' || prim.kind === 'crit_center_flash') {
      const r = Math.max(4, Math.round(prim.radiusPx * (1.1 - t * 0.45)));
      ctx.globalAlpha = Number((0.95 * fade).toFixed(3));
      if (typeof ctx.fillRect === 'function') {
        ctx.fillStyle = prim.primaryColor;
        ctx.fillRect(sx - r, sy - 1, r * 2 + 1, 3);
        ctx.fillRect(sx - 1, sy - r, 3, r * 2 + 1);
        ctx.fillStyle = prim.secondaryColor;
        ctx.fillRect(sx - 2, sy - 2, 5, 5);
      }
      return;
    }

    // metal_spark / ember_spark
    ctx.globalAlpha = Number((0.92 * fade).toFixed(3));
    if (typeof ctx.fillRect === 'function') {
      const sz = Math.max(2, Math.round(prim.radiusPx));
      ctx.fillStyle = prim.primaryColor;
      ctx.fillRect(sx - Math.floor(sz * 0.5), sy - Math.floor(sz * 0.5), sz, sz);
      ctx.fillStyle = prim.secondaryColor;
      ctx.fillRect(sx, sy, 1, 1);
    }
  }

  function renderSignatureVfx(ctx, worldToScreen, renderOpts = {}) {
    if (powerSaveActive || renderOpts.powerSave) return 0;
    if (!ctx || typeof worldToScreen !== 'function') return 0;
    const targetLayer = renderOpts.layer || 'all';
    const aoiOrigin = renderOpts.aoiOrigin ?? defaultAoiOrigin;
    const aoiRadius = Number.isFinite(Number(renderOpts.aoiRadius))
      ? Number(renderOpts.aoiRadius)
      : defaultAoiRadius;

    let drawnCount = 0;

    if (targetLayer === 'all' || targetLayer === 'ground') {
      ctx.save?.();
      ctx.imageSmoothingEnabled = false;
      for (let i = 0; i < fxPrimitivePool.length; i += 1) {
        const prim = fxPrimitivePool[i];
        if (!prim.active || prim.delaySec > 0 || prim.layer !== 'ground') continue;
        if (aoiOrigin && !isWithinAoiRadius(aoiOrigin, { x: prim.wx, y: prim.wy }, aoiRadius)) continue;
        drawSingleSignaturePrimitive(ctx, prim, worldToScreen);
        drawnCount += 1;
      }
      ctx.restore?.();
    }

    if (targetLayer === 'all' || targetLayer === 'glow') {
      ctx.save?.();
      ctx.imageSmoothingEnabled = false;
      if ('globalCompositeOperation' in ctx) {
        ctx.globalCompositeOperation = 'lighter';
      }
      for (let i = 0; i < fxPrimitivePool.length; i += 1) {
        const prim = fxPrimitivePool[i];
        if (!prim.active || prim.delaySec > 0 || prim.layer !== 'glow') continue;
        if (aoiOrigin && !isWithinAoiRadius(aoiOrigin, { x: prim.wx, y: prim.wy }, aoiRadius)) continue;
        drawSingleSignaturePrimitive(ctx, prim, worldToScreen);
        drawnCount += 1;
      }
      ctx.restore?.();
    }

    return drawnCount;
  }

  function renderHitEffectsAndParticles(ctx, worldToScreen, renderOpts = {}) {
    if (powerSaveActive || renderOpts.powerSave) return;
    if (!ctx || typeof worldToScreen !== 'function') return;
    const atlas = renderOpts.atlas || getOrBakeCombatFxAtlas();
    const aoiOrigin = renderOpts.aoiOrigin ?? defaultAoiOrigin;
    const aoiRadius = Number.isFinite(Number(renderOpts.aoiRadius))
      ? Number(renderOpts.aoiRadius)
      : defaultAoiRadius;
    ctx.imageSmoothingEnabled = false;

    if (renderOpts.includeGroundSignature !== false) {
      renderSignatureVfx(ctx, worldToScreen, {
        layer: 'ground',
        aoiOrigin,
        aoiRadius
      });
    }

    // 1) 타격 이펙트 시퀀스 드로우
    for (let i = 0; i < hitEffectPool.length; i += 1) {
      const fx = hitEffectPool[i];
      if (!fx.active) continue;
      if (aoiOrigin && !isWithinAoiRadius(aoiOrigin, { x: fx.wx, y: fx.wy }, aoiRadius)) continue;
      const pos = worldToScreen(fx.wx, fx.wy);
      const sx = Math.round(pos.sx + fx.offsetX);
      const sy = Math.round(pos.sy + fx.offsetY);
      const fadeRatio = fx.age / fx.duration;
      const alpha = fadeRatio > 0.78 ? Math.max(0.2, (1 - fadeRatio) / 0.22) : 1;

      atlas.drawHitEffectFrame(ctx, fx.type, fx.frameIndex, sx, sy, {
        direction: fx.direction,
        scale: fx.scale,
        alpha,
        allowFallback: true
      });
    }

    // 2) 픽셀 파티클 풀 드로우 (정수 좌표 스냅 + 대형 파편 1px 심연 테두리)
    for (let i = 0; i < particlePool.length; i += 1) {
      const pt = particlePool[i];
      if (!pt.active) continue;
      if (aoiOrigin && !isWithinAoiRadius(aoiOrigin, { x: pt.wx, y: pt.wy }, aoiRadius)) continue;
      const pos = worldToScreen(pt.wx, pt.wy);
      const px = Math.round(pos.sx + pt.ox);
      const py = Math.round(pos.sy + pt.oy);
      const size = Math.max(1, Math.round(pt.size));
      const alpha = Math.max(0, Math.min(1, 1 - pt.age / pt.life));
      if (alpha <= 0) continue;

      ctx.save?.();
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = Number(alpha.toFixed(3));
      if (size >= 3) {
        ctx.fillStyle = pt.rimColor;
        ctx.fillRect(px - 1, py - 1, size + 2, size + 2);
      }
      ctx.fillStyle = pt.color;
      ctx.fillRect(px, py, size, size);
      ctx.restore?.();
    }

    // 3) 4클래스 고유 시그니처 발광('lighter') 레이어 드로우
    if (renderOpts.skipSignatureVfx !== true) {
      renderSignatureVfx(ctx, worldToScreen, {
        layer: 'glow',
        aoiOrigin,
        aoiRadius
      });
    }
  }

  function renderDamageFloaters(ctx, worldToScreen, renderOpts = {}) {
    if (powerSaveActive || renderOpts.powerSave) return;
    if (!ctx || typeof worldToScreen !== 'function') return;
    const aoiOrigin = renderOpts.aoiOrigin ?? defaultAoiOrigin;
    const aoiRadius = Number.isFinite(Number(renderOpts.aoiRadius))
      ? Number(renderOpts.aoiRadius)
      : defaultAoiRadius;
    const zoom = Math.max(0.25, Number(renderOpts.zoom) || 1);
    ctx.imageSmoothingEnabled = false;

    for (let i = 0; i < floaterPool.length; i += 1) {
      const fl = floaterPool[i];
      if (!fl.active || fl.delaySec > 0) continue;
      if (aoiOrigin && !isWithinAoiRadius(aoiOrigin, { x: fl.wx, y: fl.wy }, aoiRadius)) continue;
      const t = Math.max(0, Math.min(1, fl.age / fl.life));
      const alpha = t > 0.72 ? Math.max(0, (1 - t) / 0.28) : 1;
      if (alpha <= 0) continue;

      const pos = worldToScreen(fl.wx, fl.wy);
      const easeLift = 1 - (1 - t) * (1 - t);
      const staggerScale = Math.max(1, 1 / Math.max(0.55, zoom));
      const px = Math.round(pos.sx + fl.staggerX * staggerScale + fl.driftX * t);
      const py = Math.round(pos.sy - 58 + fl.staggerY * staggerScale - easeLift * fl.liftPx);
      const scale = fl.bounce ? computeCritBounceScale(t) : 1;
      const fontSize = resolveFloaterCanvasFontPx(fl.baseFontSize, scale, fl.style, zoom);

      ctx.save?.();
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = Number(alpha.toFixed(3));
      ctx.textAlign = 'center';

      if (fl.headerLabel) {
        const headerFontPx = Math.max(10, Math.round(fontSize * 0.52));
        const headerY = Math.round(py - fontSize - 3);
        ctx.font = `900 ${headerFontPx}px "Malgun Gothic", sans-serif`;
        drawCrispOutlinedText(
          ctx,
          fl.headerLabel,
          px,
          headerY,
          fl.accentColor || VALTRA_PALETTE_BY_KEY.flame_amber,
          fl.outlineColor
        );
      } else if ((fl.style === 'crit' || fl.style === 'weakness') && typeof ctx.fillRect === 'function') {
        // 치명타·약점 적중 픽셀 인장 강조 아이콘 (1px 심연 테두리 + 32색 성광/비전 코어)
        ctx.fillStyle = fl.outlineColor;
        ctx.fillRect(px - 3, py - fontSize - 7, 6, 6);
        ctx.fillStyle = fl.accentColor;
        ctx.fillRect(px - 2, py - fontSize - 6, 4, 4);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
        ctx.fillRect(px - 1, py - fontSize - 5, 2, 2);
      }

      ctx.font = `900 ${fontSize}px "Malgun Gothic", sans-serif`;
      drawCrispOutlinedText(ctx, fl.displayText, px, py, fl.fillColor, fl.outlineColor);
      ctx.restore?.();
    }
  }

  function getStats() {
    let activeEffects = 0;
    let activeParticles = 0;
    let activeFxPrimitives = 0;
    let activeFloaters = 0;
    for (let i = 0; i < hitEffectPool.length; i += 1) {
      if (hitEffectPool[i].active) activeEffects += 1;
    }
    for (let i = 0; i < particlePool.length; i += 1) {
      if (particlePool[i].active) activeParticles += 1;
    }
    for (let i = 0; i < fxPrimitivePool.length; i += 1) {
      if (fxPrimitivePool[i].active) activeFxPrimitives += 1;
    }
    for (let i = 0; i < floaterPool.length; i += 1) {
      if (floaterPool[i].active) activeFloaters += 1;
    }
    return {
      activeEffects,
      activeParticles,
      activeFxPrimitives,
      activeFloaters,
      culledByAoiCount,
      skippedByPowerSaveCount,
      powerSaveActive,
      maxHitEffects,
      maxParticles,
      maxFxPrimitives,
      maxFloaters,
      effectPoolLength: hitEffectPool.length,
      particlePoolLength: particlePool.length,
      fxPrimitivePoolLength: fxPrimitivePool.length,
      floaterPoolLength: floaterPool.length
    };
  }

  function getActiveHitEffects() {
    return hitEffectPool.filter((s) => s.active);
  }

  function getActiveParticles() {
    return particlePool.filter((s) => s.active);
  }

  function getActiveFxPrimitives() {
    return fxPrimitivePool.filter((s) => s.active);
  }

  function getActiveFloaters() {
    return floaterPool.filter((s) => s.active);
  }

  return {
    setPowerSave,
    isPowerSave,
    setAoiOrigin,
    spawnHitEffect,
    spawnParticles,
    spawnFxPrimitive,
    spawnClassSignatureVfx,
    spawnTacticalFormVfx: (payload = {}) => {
      const wx = Number(payload.wx);
      const wy = Number(payload.wy);
      if (!Number.isFinite(wx) || !Number.isFinite(wy)) return 0;
      const formId = String(payload.formId || '');
      const isArchon = formId === 'form_valtra_archon' || formId === 'form_heroic_awakening';
      const isAbyss = formId === 'form_abyss_reaper';
      const primaryColor = isArchon
        ? VALTRA_PALETTE_BY_KEY.gold_legend
        : isAbyss
          ? VALTRA_PALETTE_BY_KEY.arcane_violet
          : VALTRA_PALETTE_BY_KEY.arcane_azure;
      const secondaryColor = VALTRA_PALETTE_BY_KEY.holy_ivory;
      let count = 0;
      if (
        spawnFxPrimitive({
          kind: 'shockwave_ring',
          layer: 'ground',
          wx,
          wy,
          radiusPx: 14,
          endRadiusPx: 54,
          duration: 0.42,
          primaryColor,
          secondaryColor
        })
      ) {
        count += 1;
      }
      if (
        spawnFxPrimitive({
          kind: 'crit_center_flash',
          layer: 'glow',
          wx,
          wy,
          offsetY: -34,
          radiusPx: 22,
          duration: 0.34,
          primaryColor: secondaryColor,
          secondaryColor: primaryColor
        })
      ) {
        count += 1;
      }
      count += spawnParticles({
        wx,
        wy,
        kind: isArchon ? 'crit' : 'skill',
        count: 10
      });
      return count;
    },
    spawnDeathBurst: (wx, wy, isBoss = false, aoiOpts = null) =>
      spawnParticles({ wx, wy, kind: 'death', count: isBoss ? 22 : 12, ...(aoiOpts || {}) }),
    ingestExternalParticle,
    spawnFloater,
    spawnMultiHitFloaters,
    update,
    clear,
    syncFromGameState,
    renderSignatureVfx,
    renderHitEffectsAndParticles,
    renderDamageFloaters,
    getStats,
    getActiveHitEffects,
    getActiveParticles,
    getActiveFxPrimitives,
    getActiveFloaters,
    pools: Object.freeze({
      hitEffects: hitEffectPool,
      particles: particlePool,
      fxPrimitives: fxPrimitivePool,
      floaters: floaterPool
    })
  };
}
