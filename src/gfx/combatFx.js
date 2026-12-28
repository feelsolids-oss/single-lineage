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

export const DEFAULT_MAX_PARTICLES = 64;
export const DEFAULT_MAX_FLOATERS = 24;
export const DEFAULT_MAX_HIT_EFFECTS = 24;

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
  if (t < 0.1) {
    return 1 + (t / 0.1) * 0.42; // 1.00 -> 1.42 팝업 확대
  }
  if (t < 0.22) {
    const u = (t - 0.1) / 0.12;
    return 1.42 - u * 0.44; // 1.42 -> 0.98 탄성 수축
  }
  if (t < 0.32) {
    const u = (t - 0.22) / 0.1;
    return 0.98 + Math.sin(u * Math.PI) * 0.08; // 미세 리바운스
  }
  return 1;
}

export function drawCrispOutlinedText(ctx, text, sx, sy, fillColor, outlineColor = VALTRA_PALETTE_BY_KEY.abyss_void) {
  if (!ctx || typeof ctx.fillText !== 'function') return;
  const rx = Math.round(Number(sx) || 0);
  const ry = Math.round(Number(sy) || 0);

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
  const maxFloaters = Math.max(4, Math.trunc(Number(options.maxFloaters) || DEFAULT_MAX_FLOATERS));
  const maxHitEffects = Math.max(4, Math.trunc(Number(options.maxHitEffects) || DEFAULT_MAX_HIT_EFFECTS));
  const nextRand = createDeterministicPrng(options.seed ?? 0x56414c54);

  let seqCounter = 1;
  let elapsedClock = 0;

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

  const floaterPool = Array.from({ length: maxFloaters }, () => ({
    active: false,
    seq: 0,
    wx: 0,
    wy: 0,
    text: '',
    displayText: '',
    style: 'normal',
    fillColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    accentColor: VALTRA_PALETTE_BY_KEY.bone_parchment,
    outlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    baseFontSize: 15,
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
  let lastSyncedMapId = '';
  let lastSyncedWorldTime = null;
  let defaultAoiOrigin = null;
  let defaultAoiRadius = Number.isFinite(Number(options.aoiRadiusTiles))
    ? Number(options.aoiRadiusTiles)
    : AOI_RADIUS_TILES;
  let culledByAoiCount = 0;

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

  function ingestExternalParticle(pt, aoiOpts = null) {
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

  function formatFloaterDisplayText(rawText, normStyle) {
    const str = String(rawText ?? '');
    if (normStyle === 'crit') {
      const suffixed = str.endsWith('!') ? str : `${str}!`;
      return `✦ ${suffixed}`;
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
    return str;
  }

  function spawnFloater(params = {}) {
    const wx = Number(params.wx) || 0;
    const wy = Number(params.wy) || 0;
    if (isCulledOutsideAoi(wx, wy, params)) {
      return { slot: null, recycled: false, stagger: null, skipped: true, culledByAoi: true };
    }
    const rawStyle = typeof params.style === 'string' ? params.style.trim().toLowerCase() : 'normal';
    const normStyle = rawStyle in FLOATER_STYLE_SPECS ? rawStyle : 'normal';
    const spec = FLOATER_STYLE_SPECS[normStyle];
    const stagger = computeComboStagger(wx, wy);
    const { slot, recycled } = acquireSlot(floaterPool);

    slot.active = true;
    slot.seq = seqCounter++;
    slot.wx = wx;
    slot.wy = wy;
    slot.text = String(params.text ?? '');
    slot.displayText = formatFloaterDisplayText(slot.text, normStyle);
    slot.style = normStyle;
    slot.fillColor = spec.fillColor;
    slot.accentColor = spec.accentColor;
    slot.outlineColor = spec.outlineColor;
    slot.baseFontSize = spec.baseFontSize;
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

  function resolveAttackEffectType(state, floaterStyle) {
    if (floaterStyle === 'crit') return 'crit';
    const classId = state?.player?.classId || 'knight';
    if (classId === 'elf') return 'pierce';
    if (classId === 'wizard') return 'skill';
    return 'slash';
  }

  function update(dtRaw = 0) {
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

    for (let i = 0; i < floaterPool.length; i += 1) {
      const fl = floaterPool[i];
      if (!fl.active) continue;
      if (fl.sourceRef) {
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
    for (let i = 0; i < floaterPool.length; i += 1) {
      floaterPool[i].active = false;
      floaterPool[i].sourceRef = null;
    }
  }

  function syncFromGameState(state) {
    if (!state) return;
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

    const groundEffects = state.groundEffects;
    if (Array.isArray(groundEffects)) {
      for (let i = 0; i < groundEffects.length; i += 1) {
        const ef = groundEffects[i];
        if (!ef || ingestedGroundEffects.has(ef)) continue;
        ingestedGroundEffects.add(ef);
        if (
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
          age: ft.age,
          life: ft.life,
          driftX: ft.driftX,
          sourceRef: ft,
          ...(aoiOpts || {})
        });
        if (!res.slot) continue;

        const txt = String(ft.text || '');
        if (
          (res.slot.style === 'normal' || res.slot.style === 'crit' || res.slot.style === 'weakness') &&
          !txt.includes('소환') &&
          !txt.includes('기절') &&
          !txt.includes('축성')
        ) {
          const fxType =
            res.slot.style === 'weakness'
              ? 'skill'
              : resolveAttackEffectType(state, res.slot.style);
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

  function renderHitEffectsAndParticles(ctx, worldToScreen, renderOpts = {}) {
    if (!ctx || typeof worldToScreen !== 'function') return;
    const atlas = renderOpts.atlas || getOrBakeCombatFxAtlas();
    const aoiOrigin = renderOpts.aoiOrigin ?? defaultAoiOrigin;
    const aoiRadius = Number.isFinite(Number(renderOpts.aoiRadius))
      ? Number(renderOpts.aoiRadius)
      : defaultAoiRadius;
    ctx.imageSmoothingEnabled = false;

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
  }

  function renderDamageFloaters(ctx, worldToScreen, renderOpts = {}) {
    if (!ctx || typeof worldToScreen !== 'function') return;
    const aoiOrigin = renderOpts.aoiOrigin ?? defaultAoiOrigin;
    const aoiRadius = Number.isFinite(Number(renderOpts.aoiRadius))
      ? Number(renderOpts.aoiRadius)
      : defaultAoiRadius;
    const zoom = Math.max(0.25, Number(renderOpts.zoom) || 1);
    ctx.imageSmoothingEnabled = false;

    for (let i = 0; i < floaterPool.length; i += 1) {
      const fl = floaterPool[i];
      if (!fl.active) continue;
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
      ctx.font = `900 ${fontSize}px "Malgun Gothic", sans-serif`;

      if ((fl.style === 'crit' || fl.style === 'weakness') && typeof ctx.fillRect === 'function') {
        // 치명타·약점 적중 픽셀 인장 강조 아이콘 (1px 심연 테두리 + 32색 성광/비전 코어)
        ctx.fillStyle = fl.outlineColor;
        ctx.fillRect(px - 3, py - fontSize - 7, 6, 6);
        ctx.fillStyle = fl.accentColor;
        ctx.fillRect(px - 2, py - fontSize - 6, 4, 4);
        ctx.fillStyle = VALTRA_PALETTE_BY_KEY.holy_ivory;
        ctx.fillRect(px - 1, py - fontSize - 5, 2, 2);
      }

      drawCrispOutlinedText(ctx, fl.displayText, px, py, fl.fillColor, fl.outlineColor);
      ctx.restore?.();
    }
  }

  function getStats() {
    let activeEffects = 0;
    let activeParticles = 0;
    let activeFloaters = 0;
    for (let i = 0; i < hitEffectPool.length; i += 1) {
      if (hitEffectPool[i].active) activeEffects += 1;
    }
    for (let i = 0; i < particlePool.length; i += 1) {
      if (particlePool[i].active) activeParticles += 1;
    }
    for (let i = 0; i < floaterPool.length; i += 1) {
      if (floaterPool[i].active) activeFloaters += 1;
    }
    return {
      activeEffects,
      activeParticles,
      activeFloaters,
      culledByAoiCount,
      maxHitEffects,
      maxParticles,
      maxFloaters,
      effectPoolLength: hitEffectPool.length,
      particlePoolLength: particlePool.length,
      floaterPoolLength: floaterPool.length
    };
  }

  function getActiveHitEffects() {
    return hitEffectPool.filter((s) => s.active);
  }

  function getActiveParticles() {
    return particlePool.filter((s) => s.active);
  }

  function getActiveFloaters() {
    return floaterPool.filter((s) => s.active);
  }

  return {
    setAoiOrigin,
    spawnHitEffect,
    spawnParticles,
    spawnDeathBurst: (wx, wy, isBoss = false, aoiOpts = null) =>
      spawnParticles({ wx, wy, kind: 'death', count: isBoss ? 22 : 12, ...(aoiOpts || {}) }),
    ingestExternalParticle,
    spawnFloater,
    update,
    clear,
    syncFromGameState,
    renderHitEffectsAndParticles,
    renderDamageFloaters,
    getStats,
    getActiveHitEffects,
    getActiveParticles,
    getActiveFloaters,
    pools: Object.freeze({
      hitEffects: hitEffectPool,
      particles: particlePool,
      floaters: floaterPool
    })
  };
}
