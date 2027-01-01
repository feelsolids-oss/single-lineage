/* ==========================================================================
   uiAtlas.js - 발트라 연대기 32색 다크 판타지 9-Slice UI 스킨 & 16x16 픽셀 아이콘 아틀라스
   - VALTRA_PALETTE_32 단일 팔레트 참조 (임의 HEX/RGB 하드코딩 제로)
   - 모달·컴팩트 HUD·등급별 아이템 슬롯·버튼 4상태 9-Slice 오프스크린 베이커
   - HP / MP / EXP 16비트 단차 세그먼트 픽셀 게이지 및 WCAG 4.5:1+ 명암비 검증 헬퍼
   - 무기·방어구·장신구·물약·두루마리·HUD/탭/자동버프 인디케이터 16x16 아이콘 & 안전 폴백
   ========================================================================== */

import {
  DEFAULT_GLYPH_TO_INDEX,
  VALTRA_PALETTE_32,
  VALTRA_PALETTE_BY_KEY,
  VALTRA_PALETTE_INDEX,
  VALTRA_PALETTE_KEY_TO_INDEX,
  isPaletteHex
} from '../ui/palette.js';
import {
  createSpriteAtlasRegistry,
  validatePaletteCompliance
} from '../ui/spriteAtlas.js';
import {
  ITEM_ICON_CELL_SIZE,
  ItemIconAtlas
} from './itemIconAtlas.js';

export const UI_ICON_SIZE = 16;
export const UI_FALLBACK_ICON_KEY = 'ui_fallback';

const P = VALTRA_PALETTE_KEY_TO_INDEX;

/* ==========================================================================
   1. 명암 대비(WCAG Contrast Ratio >= 4.5:1) 계산 유틸리티 (팔레트 색상 기반)
   ========================================================================== */

function srgbChannelToLinear(channel8Bit) {
  const c = channel8Bit / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function calcRelativeLuminance(hexColor) {
  if (typeof hexColor !== 'string' || !isPaletteHex(hexColor)) {
    throw new Error(`calcRelativeLuminance requires a valid VALTRA_PALETTE_32 color, received "${String(hexColor)}"`);
  }
  const clean = hexColor.trim().slice(1);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

export function calcContrastRatio(hexA, hexB) {
  const lumA = calcRelativeLuminance(hexA);
  const lumB = calcRelativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

/* ==========================================================================
   2. 9-Slice 패널·슬롯·버튼 프레임 & 16비트 세그먼트 게이지 매트릭스 정의
   ========================================================================== */

function createIndexGrid(width, height, fillIdx = 0) {
  const rows = new Array(height);
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(width);
    if (fillIdx > 0) row.fill(fillIdx);
    rows[y] = row;
  }
  return rows;
}

function fillRectIdx(grid, x, y, w, h, idx) {
  const gh = grid.length;
  const gw = grid[0].length;
  const x0 = Math.max(0, x | 0);
  const y0 = Math.max(0, y | 0);
  const x1 = Math.min(gw, (x + w) | 0);
  const y1 = Math.min(gh, (y + h) | 0);
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      grid[py][px] = idx;
    }
  }
}

function strokeRectIdx(grid, x, y, w, h, idx) {
  fillRectIdx(grid, x, y, w, 1, idx);
  fillRectIdx(grid, x, y + h - 1, w, 1, idx);
  fillRectIdx(grid, x, y, 1, h, idx);
  fillRectIdx(grid, x + w - 1, y, 1, h, idx);
}

function stampCornerBrackets(grid, outerIdx, innerIdx, rivetIdx) {
  const h = grid.length;
  const w = grid[0].length;
  const corners = [
    [1, 1, 1, 1],
    [w - 2, 1, -1, 1],
    [1, h - 2, 1, -1],
    [w - 2, h - 2, -1, -1]
  ];
  for (let i = 0; i < corners.length; i += 1) {
    const [cx, cy, dx, dy] = corners[i];
    for (let s = 0; s < 5; s += 1) {
      grid[cy][cx + dx * s] = outerIdx;
      grid[cy + dy * s][cx] = outerIdx;
    }
    grid[cy + dy][cx + dx] = rivetIdx;
    grid[cy + dy * 2][cx + dx] = innerIdx;
    grid[cy + dy][cx + dx * 2] = innerIdx;
  }
}

function buildPanelNineSlice({
  bgIdx,
  recessIdx,
  outerRimIdx,
  bevelLightIdx,
  bevelDarkIdx,
  innerRimIdx,
  cornerOuterIdx,
  cornerInnerIdx,
  rivetIdx
}) {
  const g = createIndexGrid(24, 24, bgIdx);
  strokeRectIdx(g, 0, 0, 24, 24, outerRimIdx);
  // 상·좌 하이라이트 베젤 & 하·우 암부 베젤
  fillRectIdx(g, 1, 1, 22, 1, bevelLightIdx);
  fillRectIdx(g, 1, 1, 1, 22, bevelLightIdx);
  fillRectIdx(g, 1, 22, 22, 1, bevelDarkIdx);
  fillRectIdx(g, 22, 1, 1, 22, bevelDarkIdx);
  // 이중 금속/석재 내부 단차 프레임
  strokeRectIdx(g, 2, 2, 20, 20, innerRimIdx);
  strokeRectIdx(g, 3, 3, 18, 18, recessIdx);
  // 내부 상단 음영 단차
  fillRectIdx(g, 4, 4, 16, 1, recessIdx);
  stampCornerBrackets(g, cornerOuterIdx, cornerInnerIdx, rivetIdx);
  return g;
}

function buildSlotNineSlice({
  pocketIdx,
  pocketShadowIdx,
  outerBevelLight,
  outerBevelDark,
  accentIdx,
  cornerGemIdx
}) {
  const g = createIndexGrid(24, 24, pocketIdx);
  strokeRectIdx(g, 0, 0, 24, 24, P.abyss_void);
  fillRectIdx(g, 1, 1, 22, 1, outerBevelLight);
  fillRectIdx(g, 1, 1, 1, 22, outerBevelLight);
  fillRectIdx(g, 1, 22, 22, 1, outerBevelDark);
  fillRectIdx(g, 22, 1, 1, 22, outerBevelDark);
  strokeRectIdx(g, 2, 2, 20, 20, accentIdx);
  strokeRectIdx(g, 3, 3, 18, 18, P.abyss_void);
  // 오목한 슬롯 내부 상·좌 그림자 단차
  fillRectIdx(g, 4, 4, 16, 1, pocketShadowIdx);
  fillRectIdx(g, 4, 4, 1, 16, pocketShadowIdx);
  // 4모서리 등급 리벳 포인트
  g[2][2] = cornerGemIdx;
  g[2][21] = cornerGemIdx;
  g[21][2] = cornerGemIdx;
  g[21][21] = cornerGemIdx;
  return g;
}

function buildButtonNineSlice({
  topHighlightIdx,
  upperBodyIdx,
  lowerBodyIdx,
  bottomShadowIdx,
  borderIdx,
  rivetIdx
}) {
  const g = createIndexGrid(24, 24, lowerBodyIdx);
  fillRectIdx(g, 2, 2, 20, 10, upperBodyIdx);
  strokeRectIdx(g, 0, 0, 24, 24, P.abyss_void);
  strokeRectIdx(g, 1, 1, 22, 22, borderIdx);
  fillRectIdx(g, 2, 2, 20, 1, topHighlightIdx);
  fillRectIdx(g, 2, 2, 1, 19, topHighlightIdx);
  fillRectIdx(g, 2, 21, 20, 1, bottomShadowIdx);
  fillRectIdx(g, 21, 3, 1, 19, bottomShadowIdx);
  g[2][2] = rivetIdx;
  g[2][21] = rivetIdx;
  return g;
}

function buildSegmentedGaugeStrip({
  width = 16,
  height = 12,
  specularIdx,
  highlightIdx,
  bodyIdx,
  deepIdx,
  notchDarkIdx = P.abyss_void
}) {
  const g = createIndexGrid(width, height, bodyIdx);
  // 상단 16비트 광택 릿지 & 하단 암부 단차
  fillRectIdx(g, 0, 0, width, 1, highlightIdx);
  if (height >= 10) {
    fillRectIdx(g, 0, 1, width, 1, specularIdx);
    fillRectIdx(g, 0, 2, width, 2, highlightIdx);
    fillRectIdx(g, 0, height - 2, width, 2, deepIdx);
  } else {
    fillRectIdx(g, 0, 1, width, 1, specularIdx);
    fillRectIdx(g, 0, height - 1, width, 1, deepIdx);
  }
  // 세그먼트 구분 홈 (우측 경계 1px 음각 + 좌측 경계 1px 양각)
  fillRectIdx(g, width - 1, 0, 1, height, notchDarkIdx);
  fillRectIdx(g, 0, 1, 1, height - 2, highlightIdx);
  return g;
}

export const UI_NINESLICE_SPECS = Object.freeze({
  modal_panel: Object.freeze({
    id: 'modal_panel',
    sheetId: 'ui_9s_modal_panel',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 8, right: 8, bottom: 8, left: 8 }),
    matrix: buildPanelNineSlice({
      bgIdx: P.shadow_obsidian,
      recessIdx: P.abyss_void,
      outerRimIdx: P.abyss_void,
      bevelLightIdx: P.gold_antique,
      bevelDarkIdx: P.leather_dark,
      innerRimIdx: P.stone_slate,
      cornerOuterIdx: P.gold_legend,
      cornerInnerIdx: P.leather_tan,
      rivetIdx: P.holy_ivory
    })
  }),
  hud_bar: Object.freeze({
    id: 'hud_bar',
    sheetId: 'ui_9s_hud_bar',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 7, right: 7, bottom: 7, left: 7 }),
    matrix: buildPanelNineSlice({
      bgIdx: P.shadow_obsidian,
      recessIdx: P.shadow_umbral,
      outerRimIdx: P.abyss_void,
      bevelLightIdx: P.stone_ash,
      bevelDarkIdx: P.shadow_umbral,
      innerRimIdx: P.leather_saddle,
      cornerOuterIdx: P.gold_antique,
      cornerInnerIdx: P.steel_iron,
      rivetIdx: P.steel_gleam
    })
  }),
  slot_common: Object.freeze({
    id: 'slot_common',
    sheetId: 'ui_9s_slot_common',
    rarity: 'common',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 6, right: 6, bottom: 6, left: 6 }),
    matrix: buildSlotNineSlice({
      pocketIdx: P.shadow_obsidian,
      pocketShadowIdx: P.abyss_void,
      outerBevelLight: P.leather_saddle,
      outerBevelDark: P.earth_peat,
      accentIdx: P.stone_ash,
      cornerGemIdx: P.leather_tan
    })
  }),
  slot_uncommon: Object.freeze({
    id: 'slot_uncommon',
    sheetId: 'ui_9s_slot_uncommon',
    rarity: 'uncommon',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 6, right: 6, bottom: 6, left: 6 }),
    matrix: buildSlotNineSlice({
      pocketIdx: P.shadow_obsidian,
      pocketShadowIdx: P.flora_deep_moss,
      outerBevelLight: P.venom_emerald,
      outerBevelDark: P.flora_pine,
      accentIdx: P.flora_fern,
      cornerGemIdx: P.holy_ivory
    })
  }),
  slot_rare: Object.freeze({
    id: 'slot_rare',
    sheetId: 'ui_9s_slot_rare',
    rarity: 'rare',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 6, right: 6, bottom: 6, left: 6 }),
    matrix: buildSlotNineSlice({
      pocketIdx: P.shadow_obsidian,
      pocketShadowIdx: P.shadow_umbral,
      outerBevelLight: P.arcane_azure,
      outerBevelDark: P.cloth_indigo,
      accentIdx: P.steel_blade,
      cornerGemIdx: P.steel_gleam
    })
  }),
  slot_hero: Object.freeze({
    id: 'slot_hero',
    sheetId: 'ui_9s_slot_hero',
    rarity: 'hero',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 6, right: 6, bottom: 6, left: 6 }),
    matrix: buildSlotNineSlice({
      pocketIdx: P.shadow_obsidian,
      pocketShadowIdx: P.shadow_crypt,
      outerBevelLight: P.arcane_violet,
      outerBevelDark: P.shadow_crypt,
      accentIdx: P.gold_antique,
      cornerGemIdx: P.gold_legend
    })
  }),
  slot_legend: Object.freeze({
    id: 'slot_legend',
    sheetId: 'ui_9s_slot_legend',
    rarity: 'legend',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 6, right: 6, bottom: 6, left: 6 }),
    matrix: buildSlotNineSlice({
      pocketIdx: P.earth_peat,
      pocketShadowIdx: P.abyss_void,
      outerBevelLight: P.gold_legend,
      outerBevelDark: P.leather_dark,
      accentIdx: P.flame_amber,
      cornerGemIdx: P.holy_ivory
    })
  }),
  button_default: Object.freeze({
    id: 'button_default',
    sheetId: 'ui_9s_button_default',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 6, right: 6, bottom: 6, left: 6 }),
    matrix: buildButtonNineSlice({
      topHighlightIdx: P.leather_tan,
      upperBodyIdx: P.leather_saddle,
      lowerBodyIdx: P.earth_loam,
      bottomShadowIdx: P.earth_peat,
      borderIdx: P.gold_antique,
      rivetIdx: P.bone_parchment
    })
  }),
  button_active: Object.freeze({
    id: 'button_active',
    sheetId: 'ui_9s_button_active',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 6, right: 6, bottom: 6, left: 6 }),
    matrix: buildButtonNineSlice({
      topHighlightIdx: P.holy_ivory,
      upperBodyIdx: P.gold_antique,
      lowerBodyIdx: P.leather_saddle,
      bottomShadowIdx: P.leather_dark,
      borderIdx: P.gold_legend,
      rivetIdx: P.holy_ivory
    })
  }),
  button_danger: Object.freeze({
    id: 'button_danger',
    sheetId: 'ui_9s_button_danger',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 6, right: 6, bottom: 6, left: 6 }),
    matrix: buildButtonNineSlice({
      topHighlightIdx: P.flame_ember,
      upperBodyIdx: P.blood_scarlet,
      lowerBodyIdx: P.blood_crimson,
      bottomShadowIdx: P.shadow_crypt,
      borderIdx: P.flame_amber,
      rivetIdx: P.holy_ivory
    })
  }),
  button_disabled: Object.freeze({
    id: 'button_disabled',
    sheetId: 'ui_9s_button_disabled',
    width: 24,
    height: 24,
    slice: Object.freeze({ top: 6, right: 6, bottom: 6, left: 6 }),
    matrix: buildButtonNineSlice({
      topHighlightIdx: P.stone_ash,
      upperBodyIdx: P.stone_slate,
      lowerBodyIdx: P.shadow_umbral,
      bottomShadowIdx: P.abyss_void,
      borderIdx: P.stone_slate,
      rivetIdx: P.stone_ash
    })
  }),
  gauge_track: Object.freeze({
    id: 'gauge_track',
    sheetId: 'ui_9s_gauge_track',
    width: 24,
    height: 12,
    slice: Object.freeze({ top: 4, right: 4, bottom: 4, left: 4 }),
    matrix: (() => {
      const g = createIndexGrid(24, 12, P.abyss_void);
      strokeRectIdx(g, 0, 0, 24, 12, P.abyss_void);
      fillRectIdx(g, 1, 1, 22, 1, P.stone_slate);
      fillRectIdx(g, 1, 10, 22, 1, P.leather_saddle);
      fillRectIdx(g, 1, 1, 1, 10, P.stone_slate);
      fillRectIdx(g, 22, 1, 1, 10, P.leather_saddle);
      fillRectIdx(g, 2, 2, 20, 8, P.abyss_void);
      fillRectIdx(g, 2, 2, 20, 1, P.shadow_obsidian);
      return g;
    })()
  })
});

export const UI_GAUGE_SPECS = Object.freeze({
  hp: Object.freeze({
    id: 'hp',
    sheetId: 'ui_gauge_hp',
    width: 16,
    height: 12,
    highlightColor: VALTRA_PALETTE_BY_KEY.blood_scarlet,
    bodyColor: VALTRA_PALETTE_BY_KEY.blood_crimson,
    shadowColor: VALTRA_PALETTE_BY_KEY.shadow_crypt,
    textColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    textOutlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    matrix: buildSegmentedGaugeStrip({
      width: 16,
      height: 12,
      specularIdx: P.flame_amber,
      highlightIdx: P.blood_scarlet,
      bodyIdx: P.blood_crimson,
      deepIdx: P.shadow_crypt
    })
  }),
  mp: Object.freeze({
    id: 'mp',
    sheetId: 'ui_gauge_mp',
    width: 16,
    height: 12,
    highlightColor: VALTRA_PALETTE_BY_KEY.arcane_azure,
    bodyColor: VALTRA_PALETTE_BY_KEY.cloth_indigo,
    shadowColor: VALTRA_PALETTE_BY_KEY.shadow_umbral,
    textColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    textOutlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    matrix: buildSegmentedGaugeStrip({
      width: 16,
      height: 12,
      specularIdx: P.steel_gleam,
      highlightIdx: P.arcane_azure,
      bodyIdx: P.cloth_indigo,
      deepIdx: P.shadow_umbral
    })
  }),
  exp: Object.freeze({
    id: 'exp',
    sheetId: 'ui_gauge_exp',
    width: 20,
    height: 8,
    highlightColor: VALTRA_PALETTE_BY_KEY.gold_legend,
    bodyColor: VALTRA_PALETTE_BY_KEY.earth_loam,
    shadowColor: VALTRA_PALETTE_BY_KEY.earth_peat,
    textColor: VALTRA_PALETTE_BY_KEY.holy_ivory,
    textOutlineColor: VALTRA_PALETTE_BY_KEY.abyss_void,
    matrix: buildSegmentedGaugeStrip({
      width: 20,
      height: 8,
      specularIdx: P.holy_ivory,
      highlightIdx: P.gold_legend,
      bodyIdx: P.earth_loam,
      deepIdx: P.earth_peat
    })
  })
});

/* ==========================================================================
   3. 16x16 픽셀 아이콘 아틀라스 (무기·방어구·장신구·소모품·주문서·HUD/탭/상태)
   - 글리프 문자: '.'=투명, '1'~'9' 및 'A'~'W' = VALTRA_PALETTE_ENTRIES 1..32
   ========================================================================== */

function recolorGlyphGrid(baseRows, replacements) {
  return Object.freeze(
    baseRows.map((row) => {
      let out = '';
      for (let i = 0; i < row.length; i += 1) {
        const ch = row[i];
        out += replacements[ch] || ch;
      }
      return out;
    })
  );
}

const BASE_SWORD_16 = Object.freeze([
  '............111.',
  '...........1ITI1',
  '..........1IHI1.',
  '.........1IHG1..',
  '........1IHG1...',
  '.......1IHG1....',
  '...11.1IHG1.....',
  '..1FS1IHG1......',
  '...1FSHG1.......',
  '....1RSF1.......',
  '...1ED1FS1......',
  '..1ED1..11......',
  '.1SR1...........',
  '.1S1............',
  '..1.............',
  '................'
]);

const BASE_DAGGER_16 = Object.freeze([
  '................',
  '...........111..',
  '..........1ITI1.',
  '.........1IHI1..',
  '........1IHG1...',
  '.......1IHG1....',
  '....11.1HG1.....',
  '...1FS1HG1......',
  '....1RSF1.......',
  '...1ED1S1.......',
  '..1ON1.1........',
  '..11............',
  '................',
  '................',
  '................',
  '................'
]);

const BASE_DUAL_16 = Object.freeze([
  '.........111.111',
  '........1IHI1ITI',
  '.......1IHG1IHI1',
  '......1IHG1IHG1.',
  '..11.1IHG1IHG1..',
  '.1FS1HG11IHG1...',
  '..1RS1.1FS1G1...',
  '.1ED1...1RS1....',
  '.11....1ED1S1...',
  '.......11..1....',
  '................',
  '................',
  '................',
  '................',
  '................',
  '................'
]);

const BASE_BOW_16 = Object.freeze([
  '....11111.......',
  '...1FEEEF11.....',
  '..1M1...1EF1....',
  '..1.M....1EF1...',
  '....1M..1ITF1...',
  '....1.M1ITS1....',
  '...1..1IT1.1EF1.',
  '..1..1IT1...1EF1',
  '..1.1FE1....1EF1',
  '...1FE1..M..1EF1',
  '..1SR1....M.1DF1',
  '..11.......M1D1.',
  '..........1FD1..',
  '.........1DD1...',
  '.........111....',
  '................'
]);

const BASE_STAFF_16 = Object.freeze([
  '.........1111...',
  '........1UTTU1..',
  '.......1UTTTVU1.',
  '.......1UUVVUU1.',
  '........1SRRS1..',
  '.......1FE11SR1.',
  '......1FE1..11..',
  '.....1FE1.......',
  '....1FE1........',
  '...1ED1.........',
  '..1ED1..........',
  '.1ED1...........',
  '.1D1............',
  '..1.............',
  '................',
  '................'
]);

const BASE_HELM_16 = Object.freeze([
  '..11........11..',
  '.1ML1..11..1LM1.',
  '.1MK111II111KM1.',
  '..111IHHHHHI111.',
  '...1IHGGGGGGHI1.',
  '..1IHGGGGGGGGHI1',
  '..1IHG111111GHI1',
  '..1IH11222211HI1',
  '..1IGG11SS11GGI1',
  '..1IGG1.11.1GGI1',
  '...1GG1....1GG1.',
  '...1BB1....1BB1.',
  '....11......11..',
  '................',
  '................',
  '................'
]);

const BASE_ARMOR_16 = Object.freeze([
  '....111..111....',
  '..11IHI11IHI11..',
  '.1IHGGG11GGGHI1.',
  '.1IGG1SSSS1GGI1.',
  '.1BB11IHHHI11BB1',
  '..11.1IHHHI1.11.',
  '.....1IGGGI1....',
  '.....1GHHHG1....',
  '....1RRRRRRR1...',
  '....1IHH1HHI1...',
  '...1IGG1.1GGI1..',
  '...1BB1...1BB1..',
  '....11.....11...',
  '................',
  '................',
  '................'
]);

const BASE_SHIELD_16 = Object.freeze([
  '...1111111111...',
  '..1IIIIIIIIII1..',
  '..1IHGGGGGGHI1..',
  '..1IGEEESEEGI1..',
  '..1IGEESSSGGI1..',
  '..1IGESTTSGGI1..',
  '..1IGEESSSGGI1..',
  '..1IGEEESEEGI1..',
  '...1IGEEEGGI1...',
  '...1IGGGGGGI1...',
  '....1IGGGGI1....',
  '.....1IGGI1.....',
  '......1II1......',
  '.......11.......',
  '................',
  '................'
]);

const BASE_CLOAK_16 = Object.freeze([
  '.....111111.....',
  '....19AAAA91....',
  '...19A1SS1A91...',
  '...191SRRS191...',
  '..199AAAAAAA91..',
  '..19AAAAAAAA91..',
  '.199AAA99AAA991.',
  '.19AAA9889AAA91.',
  '.19AAA9889AAA91.',
  '.199AA9889AA991.',
  '..19AA8118AA91..',
  '..18998..89981..',
  '...111....111...',
  '................',
  '................',
  '................'
]);

const BASE_SCROLL_16 = Object.freeze([
  '...1111111111...',
  '..1FEEEEEEEEF1..',
  '...1MMMMMMMM1...',
  '...1MLLLLLLM1...',
  '...1MLVVVVLM1...',
  '...1MLVTTVLM1...',
  '...1MLVTTVLM1...',
  '...1MLVVVVLM1...',
  '...1MLLLLLLM1...',
  '...1MMKKKKMM1...',
  '..1FEEEEEEEEF1..',
  '...1111111111...',
  '................',
  '................',
  '................',
  '................'
]);

export const UI_ICON_DEFS = Object.freeze({
  // 1) 무기 (검 · 단검/쌍검 · 활 · 지팡이)
  sword: BASE_SWORD_16,
  sword_iron: BASE_SWORD_16,
  sword_blue: recolorGlyphGrid(BASE_SWORD_16, { H: 'V', G: 'J', F: 'I' }),
  sword_gold: recolorGlyphGrid(BASE_SWORD_16, { I: 'T', H: 'S', G: 'R' }),
  sword_legend: Object.freeze([
    '...........T111.',
    '..........T1STS1',
    '.........11STTS1',
    '.........1STQS1.',
    '........1STQS1..',
    '.......1STQS1...',
    '..111.1STQS1....',
    '.1SRS1STQS1.....',
    '..1SSTSQS1......',
    '...1RSSR1.......',
    '..1NO11SR1......',
    '.1NO1..1S1......',
    '1TS1....1.......',
    '1S1.............',
    '.1..............',
    '................'
  ]),
  sword_flame: recolorGlyphGrid(BASE_SWORD_16, { I: 'T', H: 'Q', G: 'P', S: 'O', F: 'R' }),
  sword_bonecarved: Object.freeze([
    '...........1111.',
    '..........1MTMT1',
    '.........1MTTLM1',
    '........1MTTLM1.',
    '.......1MTULM1..',
    '......1MTTLM1...',
    '..111.1MTLM1....',
    '.1BGB1MTLM1.....',
    '..13OO3LM1......',
    '...1BB31........',
    '..1G311B1.......',
    '.1ML1..131......',
    '1TM1....1.......',
    '1M1.............',
    '.1..............',
    '................'
  ]),

  dagger: BASE_DAGGER_16,
  dual_dark: recolorGlyphGrid(BASE_DUAL_16, { I: 'H', H: 'G', G: '3' }),
  dual_red: recolorGlyphGrid(BASE_DUAL_16, { I: 'T', H: 'O', G: 'N' }),
  dual_purple: recolorGlyphGrid(BASE_DUAL_16, { I: 'T', H: 'U', G: '4' }),
  dual_legend: recolorGlyphGrid(BASE_DUAL_16, { I: 'T', H: 'S', G: 'V' }),
  dual_shadowbone: Object.freeze([
    '.........111.111',
    '........1MTM1TM1',
    '.......1MTL1MTL1',
    '......1MU31MU31.',
    '..11.1M3B1M3B1..',
    '.13O13B11M3B1...',
    '..1NO1.13O1B1...',
    '.1321...1NO1....',
    '.11....1321O1...',
    '.......11..1....',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),

  bow: BASE_BOW_16,
  bow_wood: BASE_BOW_16,
  bow_fire: recolorGlyphGrid(BASE_BOW_16, { F: 'Q', E: 'P', D: 'N', I: 'T' }),
  bow_moon: recolorGlyphGrid(BASE_BOW_16, { F: 'I', E: 'V', D: 'J', S: 'T' }),
  bow_legend: recolorGlyphGrid(BASE_BOW_16, { F: 'S', E: 'O', D: 'U', I: 'T' }),
  bow_bonecarved: Object.freeze([
    '....11111.......',
    '...1MTTTM11.....',
    '..1U1...1ML1....',
    '..1.U....1ML1...',
    '....1U..1TML1...',
    '....1.U1TSO1....',
    '...1..1GH1.1ML1.',
    '..1..1GH1...1ML1',
    '..1.13B1....1ML1',
    '...13B1..U..1ML1',
    '..1ON1....U.13L1',
    '..11.......U131.',
    '..........1M31..',
    '.........1331...',
    '.........111....',
    '................'
  ]),

  staff: BASE_STAFF_16,
  staff_dark: BASE_STAFF_16,
  staff_blue: recolorGlyphGrid(BASE_STAFF_16, { U: 'V', V: 'I' }),
  staff_purple: recolorGlyphGrid(BASE_STAFF_16, { V: 'U', F: 'S', E: 'R' }),
  staff_legend: recolorGlyphGrid(BASE_STAFF_16, { U: 'S', V: 'Q', F: 'S', E: 'R', D: 'N' }),
  staff_wraithbone: Object.freeze([
    '........11111...',
    '.......1MTTTM1..',
    '......1MTUOOTM1.',
    '......1MU4UU4M1.',
    '.......1ML11LM1.',
    '......13B11MM1..',
    '.....1ML1..11...',
    '....1ML1........',
    '...13B1.........',
    '..1ML1..........',
    '.13B1...........',
    '.121............',
    '..1.............',
    '................',
    '................',
    '................'
  ]),

  // 2) 방어구 & 장신구 (투구 · 갑옷 · 방패 · 망토 · 부츠 · 반지 · 목걸이)
  helm: BASE_HELM_16,
  helm_iron: BASE_HELM_16,
  helm_leather: recolorGlyphGrid(BASE_HELM_16, { I: 'F', H: 'E', G: '9', B: 'D' }),
  helm_hood: Object.freeze([
    '.....111111.....',
    '....1JJJJJJ1....',
    '...1JUUUUUUJ1...',
    '..1JUUUUUUUUJ1..',
    '..1JU111111UJ1..',
    '.1JJU122221UJJ1.',
    '.1JJU1V22V1UJJ1.',
    '.1JJU122221UJJ1.',
    '..1JJ112211JJ1..',
    '..14JJ1111JJ41..',
    '.144JJJSSJJJ441.',
    '.11111111111111.',
    '................',
    '................',
    '................',
    '................'
  ]),
  helm_gold: recolorGlyphGrid(BASE_HELM_16, { I: 'T', H: 'S', G: 'R', B: 'E' }),
  helm_crown: Object.freeze([
    '..11...11...11..',
    '.1TS1.1TS1.1ST1.',
    '.1SS11STTS11SS1.',
    '.1SSSTTTTSTTSS1.',
    '.1SRSOSSQSSORS1.',
    '.1SRSSSSSSSSRS1.',
    '..1RRRRRRRRRR1..',
    '..1SSTTTTTTSS1..',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  helm_ancient_skull: Object.freeze([
    '..11........11..',
    '.1TM1..11..1MT1.',
    '.1ML111TT111LM1.',
    '..111MTTTTTM111.',
    '...1MTMMMMMMTM1.',
    '..1B3MLLLLLLM3B1',
    '..1B31OO11OO13B1',
    '..1BG11211211GB1',
    '..1BMM112211MMB1',
    '..13MM1M11M1MM31',
    '...13B1....1B31.',
    '....11......11..',
    '................',
    '................',
    '................',
    '................'
  ]),

  armor: BASE_ARMOR_16,
  armor_plate: BASE_ARMOR_16,
  armor_leather: recolorGlyphGrid(BASE_ARMOR_16, { I: 'F', H: 'E', G: '9', B: 'D', S: 'A' }),
  armor_robe: recolorGlyphGrid(BASE_ARMOR_16, { I: 'U', H: 'J', G: '4', B: '3' }),
  armor_gold: recolorGlyphGrid(BASE_ARMOR_16, { I: 'T', H: 'S', G: 'R', B: 'E' }),
  armor_hero: recolorGlyphGrid(BASE_ARMOR_16, { I: 'T', H: 'U', G: 'J', R: 'S' }),
  armor_legend: recolorGlyphGrid(BASE_ARMOR_16, { I: 'T', H: 'S', G: 'Q', B: 'R', R: 'O' }),
  armor_ancient_bone: Object.freeze([
    '....111..111....',
    '..11MTM11MTM11..',
    '.1TM3BB11BB3MT1.',
    '.1MB31OUUO13BM1.',
    '.13211MTTTM11231',
    '..11.1M3T3M1.11.',
    '.....1MLLLM1....',
    '.....1B3T3B1....',
    '....13OOOOO31...',
    '....1MB313BM1...',
    '...1B321.123B1..',
    '...1221...1221..',
    '....11.....11...',
    '................',
    '................',
    '................'
  ]),

  shield: BASE_SHIELD_16,
  shield_iron: BASE_SHIELD_16,
  shield_gold: recolorGlyphGrid(BASE_SHIELD_16, { H: 'S', G: 'R', E: 'V' }),

  cloak: BASE_CLOAK_16,
  cloak_green: BASE_CLOAK_16,
  cloak_purple: recolorGlyphGrid(BASE_CLOAK_16, { A: 'U', '9': 'J', '8': '4' }),
  cloak_red: recolorGlyphGrid(BASE_CLOAK_16, { A: 'O', '9': 'N', '8': '4' }),

  boots: Object.freeze([
    '.....111111.....',
    '....1IHHHHI1....',
    '....1IGGGGI1....',
    '....1ISSSSI1....',
    '....1IGGGGI1....',
    '....1IGGGGI1....',
    '....1IGGGGI1....',
    '...11IHHHHI1....',
    '..1IIGGGGGI1....',
    '.1IHHHHHHHH111..',
    '.1IGGGGGGGGGHI1.',
    '.1DDDDDDDDDDDD1.',
    '..111111111111..',
    '................',
    '................',
    '................'
  ]),
  boots_dark: Object.freeze([
    '.....111111.....',
    '....1G3333G1....',
    '....1B2222B1....',
    '....1BSSSSB1....',
    '....1B2222B1....',
    '....1B2222B1....',
    '....1B2222B1....',
    '...11G3333G1....',
    '..1GG33333G1....',
    '.1G33333333111..',
    '.1B2222222223G1.',
    '.11111111111111.',
    '................',
    '................',
    '................',
    '................'
  ]),

  ring: Object.freeze([
    '.....111111.....',
    '....1MTTTTM1....',
    '...1MT1MM1TM1...',
    '...1MMMM1MMM1...',
    '....11M11M11....',
    '...1SS1111SS1...',
    '..1SRR1..1RRS1..',
    '..1SR1....1RS1..',
    '..1SR1....1RS1..',
    '..1SRR1..1RRS1..',
    '...1SSRRRRSS1...',
    '....1SSSSSS1....',
    '.....111111.....',
    '................',
    '................',
    '................'
  ]),

  necklace: Object.freeze([
    '...11......11...',
    '..1SR1....1RS1..',
    '..1R1......1R1..',
    '...1S1....1S1...',
    '....1S1..1S1....',
    '.....1S11S1.....',
    '.....1SRRS1.....',
    '....1SOTTO11....',
    '...1SOTOOOO11...',
    '...1SOOOOOON1...',
    '...1SNOOOONN1...',
    '....1SNNNNN1....',
    '.....11SS11.....',
    '.......11.......',
    '................',
    '................'
  ]),

  // 3) 핵심 소모품 · 두루마리 · 재료 (items.json 전체 매핑)
  potion_red: Object.freeze([
    '......1111......',
    '.....1FEED1.....',
    '.....1IIII1.....',
    '......1HH1......',
    '.....1IHHI1.....',
    '....1IOOOOI1....',
    '...1ITTOOOON1...',
    '...1ITOOOOON1...',
    '...1IOOOOOON1...',
    '...1NNOOOONN1...',
    '....1NNNNNN1....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),
  potion_orange: Object.freeze([
    '......1111......',
    '.....1SRRS1.....',
    '.....1IIII111...',
    '......1HH1MM1...',
    '.....1IHHI11....',
    '....1IQQQQI1....',
    '...1ITTQQQQP1...',
    '...1ITQQQQQP1...',
    '...1PQQQQQQP1...',
    '...1PPQQQQPP1...',
    '....1PPPPPP1....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),
  potion_green: Object.freeze([
    '.......1111.....',
    '......1FEED1....',
    '......1IIII11...',
    '......1HH1MM1...',
    '.....1IHHI11....',
    '....1IWWWWI1....',
    '...1ITTWWWWA1...',
    '...1ITWWWWWA1...',
    '...19WWWWWWA1...',
    '...199WWWW991...',
    '....19999991....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),
  potion_blue: Object.freeze([
    '.......1111.....',
    '......1FEED1....',
    '......1IIII1....',
    '.......1HH1.....',
    '......1IHHI1....',
    '.....1IVVVVI1...',
    '....1ITTVVVVJ1..',
    '....1ITVVVVVJ1..',
    '....1JVVVVVVJ1..',
    '....1JJVVVVJJ1..',
    '.....1JJJJJJ1...',
    '......111111....',
    '................',
    '................',
    '................',
    '................'
  ]),
  potion_holy: Object.freeze([
    '......1111......',
    '.....1STTS1.....',
    '.....1IIII1.....',
    '......1SS1......',
    '.....1ITTI1.....',
    '....1ISTTSI1....',
    '...1ISTTTTSR1...',
    '...1ITTVTTTS1...',
    '...1ISTTTTSR1...',
    '...1RRSSTTRR1...',
    '....1RRRRRR1....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),
  potion_swift_elixir: Object.freeze([
    '......1111......',
    '.....1FEED1.....',
    '.....1IIII111...',
    '......1HH1WT1...',
    '.....1IHHI1W1...',
    '....1IVWWWI1....',
    '...1ITTVWWWA1...',
    '...1ITWVWWWA1...',
    '...19WWVWWWA1...',
    '...199WWWW991...',
    '....19999991....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),
  potion_valor_draught: Object.freeze([
    '......1111......',
    '.....1STTS1.....',
    '.....1SSSS1.....',
    '......1RR1......',
    '.....1ISSI1.....',
    '....1IOOOOI1....',
    '...1ISTQOOON1...',
    '...1ISTOQOON1...',
    '...1NOOOOOON1...',
    '...1NNOOOONN1...',
    '....1SRRRRS1....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),
  potion_gale_essence: Object.freeze([
    '......1111......',
    '.....1STTS111...',
    '.....1IIII1WT1..',
    '......1SS1WT1...',
    '.....1ITTI11....',
    '....1IWWWWI1....',
    '...1ISTTWWWA1...',
    '...1ITWTWWWA1...',
    '...1AWWWWWWA1...',
    '...199WWWW991...',
    '....1SRRRRS1....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),
  potion_arcane_tonic: Object.freeze([
    '......1111......',
    '.....1STTS1.....',
    '.....1IIII1.....',
    '......1UU1......',
    '.....1IVVI1.....',
    '....1IUVVUI1....',
    '...1ITTVUVU41...',
    '...1ITUVTVU41...',
    '...14UUVVUU41...',
    '...144UUUU441...',
    '....1SRRRRS1....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),

  scroll_blue: BASE_SCROLL_16,
  scroll_return: recolorGlyphGrid(BASE_SCROLL_16, { V: 'W' }),
  scroll_whisper_return: Object.freeze([
    '...1111111111...',
    '..1SRRRRRRRRS1..',
    '...1MMMMMMMM1...',
    '...1MLLSSLLM1...',
    '...1MLSWWSLM1...',
    '...1MSWTTSWM1...',
    '...1MSWTTWSM1...',
    '...1MLSWWSLM1...',
    '...1MLLSSLLM1...',
    '...1MMKKKKMM1...',
    '..1SRRRRRRRRS1..',
    '...1111111111...',
    '................',
    '................',
    '................',
    '................'
  ]),
  scroll_random_leap: Object.freeze([
    '...1111111111...',
    '..1JUUUUUUUUJ1..',
    '...1MMMMMMMM1...',
    '...1MLLUVLLM1...',
    '...1MLUVTVLM1...',
    '...1MVTTUTVM1...',
    '...1MVTUTTVM1...',
    '...1MLVTVULM1...',
    '...1MLLVULLM1...',
    '...1MMKKKKMM1...',
    '..1JUUUUUUUUJ1..',
    '...1111111111...',
    '................',
    '................',
    '................',
    '................'
  ]),
  scroll_weapon: recolorGlyphGrid(BASE_SCROLL_16, { F: 'S', E: 'R', V: 'O' }),
  scroll_armor: recolorGlyphGrid(BASE_SCROLL_16, { F: 'I', E: 'G', V: 'V' }),
  scroll_blessed: Object.freeze([
    '...1111111111...',
    '..1STTTTTTTTS1..',
    '...1MMMMMMMM1...',
    '...1MLLTSLLM1...',
    '...1MLSTTSLM1...',
    '...1MSTTTTSM1...',
    '...1MLSTTSLM1...',
    '...1MLLTSLLM1...',
    '...1MLLSSLLM1...',
    '...1MMKKKKMM1...',
    '..1STTTTTTTTS1..',
    '...1111111111...',
    '................',
    '................',
    '................',
    '................'
  ]),
  scroll_poly: recolorGlyphGrid(BASE_SCROLL_16, { F: 'U', E: '4', V: 'U' }),
  scroll_form_imprint: Object.freeze([
    '...1111111111...',
    '..1STTTTTTTTS1..',
    '...1MMMMMMMM1...',
    '...1M1S11S1M1...',
    '...1M1SUUS1M1...',
    '...1MSTTTTSM1...',
    '...1MSUVVUSM1...',
    '...1ML1SS1LM1...',
    '...1MLLSSLLM1...',
    '...1MMKKKKMM1...',
    '..1SRRRRRRRRS1..',
    '...1111111111...',
    '................',
    '................',
    '................',
    '................'
  ]),
  scroll_arcane_leap: Object.freeze([
    '...1111111111...',
    '..1STTTTTTTTS1..',
    '...1MMMMMMMM1...',
    '...1MLLSTLLM1...',
    '...1MLSTTSLM1...',
    '...1MSUTTUSM1...',
    '...1MLSTTSLM1...',
    '...1MSUTTUSM1...',
    '...1MLLSSLLM1...',
    '...1MMRRRRMM1...',
    '..1STTTTTTTTS1..',
    '...1111111111...',
    '................',
    '................',
    '................',
    '................'
  ]),

  relic_bone: Object.freeze([
    '..11........11..',
    '.1ML1......1LM1.',
    '..1ML111111LM1..',
    '...1TTTTTTTT1...',
    '..1TMMMMMMMMT1..',
    '..1TM1U11U1MT1..',
    '..1TM11MM11MT1..',
    '...1MLLLLLLM1...',
    '....1M1M1M1M1...',
    '.....1111111....',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  star_iron: Object.freeze([
    '.......11.......',
    '......1TT1......',
    '....11ITTI11....',
    '...1IIVVVVII1...',
    '..1ITVVTTVVHI1..',
    '..1IVVTTTTVGHI1.',
    '..1IGHVVVVGGHI1.',
    '...1GGHHHHGG11..',
    '....11GGGG11....',
    '......1111......',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  mat_ash_ore: Object.freeze([
    '......1111......',
    '....11IHHI11....',
    '...1IHHHHGGI1...',
    '..1IHTHHGGGGI1..',
    '..1IHGGGG33GI1..',
    '..1IGGG3333BB1..',
    '...1GGBBBBB31...',
    '....11BBBB11....',
    '......1111......',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  mat_beast_hide: Object.freeze([
    '...11......11...',
    '..1FE111111EF1..',
    '.1FEEEEEEEEEEF1.',
    '..1EEDDDDDDEE1..',
    '...1EEDDDDEE1...',
    '..1FEEDDDDDEEF1.',
    '.1FEEEDDDDEEEEF1',
    '..11ED1111DE11..',
    '....11....11....',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  mat_bone_shard: Object.freeze([
    '........111.....',
    '.......1MTM1....',
    '......1MTTLM1...',
    '.....1MTTLLM1...',
    '....1MTTLLKM1...',
    '...1MTTLLK11....',
    '..1MTTLLK1......',
    '..1MTLLK1.......',
    '...1MLK1........',
    '....111.........',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  mat_hellfire_ember: Object.freeze([
    '.......11.......',
    '......1QT1......',
    '.....1QTTT1.....',
    '....1PQTTQP1....',
    '...1OPQTTQPO1...',
    '..1NOPQTTQPON1..',
    '..1NOOPQQPOON1..',
    '...1NNOOOONN1...',
    '....11NNNN11....',
    '......1111......',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  mat_parchment_scrap: Object.freeze([
    '...111111111....',
    '..1MMMMMMMMM1...',
    '..1MLLUUULLM1...',
    '..1MLUUTUULM1...',
    '..1MLLLUULLM1...',
    '..1MLUUUUULM1...',
    '..1MLLLLLLKM1...',
    '...1MMKKKK11....',
    '....111111......',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  mat_abyss_crystal: Object.freeze([
    '.......11.......',
    '......1VT1......',
    '.....1UVTU1.....',
    '....1UUVTUU1....',
    '...14UVTTVU41...',
    '..14UUVTTVUU41..',
    '..14UUUVVUUU41..',
    '...144UUUU441...',
    '....11444411....',
    '......1111......',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  mat_abyssal_bone_shard: Object.freeze([
    '.......1111.....',
    '......1UTTM1....',
    '.....1UTTTLM1...',
    '....1U4MTTLLM1..',
    '...1U4MTUTLLK1..',
    '..14UMTTUULK11..',
    '..14MTTLL4U1....',
    '..1MTLKK411.....',
    '...1MLK11.......',
    '....111.........',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  mat_black_wyrm_scale: Object.freeze([
    '......1111......',
    '....113BB311....',
    '...13B2222B31...',
    '..13223BB32231..',
    '..1223BPPB3221..',
    '..123BPOOPB321..',
    '..123BNOONB321..',
    '...123BNNB321...',
    '...1223BB3221...',
    '....12233221....',
    '.....122221.....',
    '......1221......',
    '.......11.......',
    '................',
    '................',
    '................'
  ]),
  mat_archwyrm_flame_heart: Object.freeze([
    '....11....11....',
    '...12N1..1N21...',
    '..12NPO11OPN21..',
    '..12PQSTTSQP21..',
    '..12PQTTTTQP21..',
    '..12POQTTQOP21..',
    '...12OPQQPO21...',
    '...12NOOOPN21...',
    '....12NOON21....',
    '.....12NN21.....',
    '......1221......',
    '.......11.......',
    '................',
    '................',
    '................',
    '................'
  ]),
  helm_wyrmscale: Object.freeze([
    '..11........11..',
    '..1R1......1R1..',
    '..1RS111111SR1..',
    '...123BBBB321...',
    '..123BCGGCB321..',
    '..123B2222B321..',
    '..123BOPPB3221..',
    '..123B1QQ1B321..',
    '..123B1111B321..',
    '...123BNNB321...',
    '....12233221....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),
  armor_wyrmscale: Object.freeze([
    '...111....111...',
    '..1RS211112SR1..',
    '.123BBBBBBBB321.',
    '.123BCG22GCB321.',
    '..123B2PP2B321..',
    '..123BPQQPB321..',
    '..123BNOONB321..',
    '..123B2NN2B321..',
    '..1223BBBB3221..',
    '..122322223221..',
    '...123B33B321...',
    '...1122112211...',
    '.....11..11.....',
    '................',
    '................',
    '................'
  ]),
  sub_archwyrm_aegis: Object.freeze([
    '....11111111....',
    '...1SRBBBB2S1...',
    '..1R23BNNB32R1..',
    '..1R2BNPPNB2R1..',
    '..1R2BPQQPB2R1..',
    '..1R2BQTQPB2R1..',
    '..1R2BPQQPB2R1..',
    '...1R2BNNB2R1...',
    '...12R2BB2R21...',
    '....12R22R21....',
    '.....12RR21.....',
    '......1221......',
    '.......11.......',
    '................',
    '................',
    '................'
  ]),
  tome_knight: Object.freeze([
    '...1111111111...',
    '..1SRRRRRRRRS1..',
    '..1S1OOOOOO1S1..',
    '..1SOOSTTSOOS1..',
    '..1SOSTTTTSOS1..',
    '..1SOOSTTSOOS1..',
    '..1SOOOSSOOOS1..',
    '..1S1OOOOOO1S1..',
    '..1SMMMMMMMMS1..',
    '...1111111111...',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  tome_elf: Object.freeze([
    '...1111111111...',
    '..1SRRRRRRRRS1..',
    '..1S1AAAAAA1S1..',
    '..1SAAWTTWAAS1..',
    '..1SAWTTTTWAS1..',
    '..1SAAWTTWAAS1..',
    '..1SAAAWWAAAS1..',
    '..1S1AAAAAA1S1..',
    '..1SMMMMMMMMS1..',
    '...1111111111...',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  tome_wizard: Object.freeze([
    '...1111111111...',
    '..1STTTTTTTTS1..',
    '..1S1VVVVVV1S1..',
    '..1SVVSTTSVVS1..',
    '..1SVSTTTTSVS1..',
    '..1SVVSTTSVVS1..',
    '..1SVVVSSVVVS1..',
    '..1S1VVVVVV1S1..',
    '..1SMMMMMMMMS1..',
    '...1111111111...',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  tome_dark: Object.freeze([
    '...1111111111...',
    '..1SRRRRRRRRS1..',
    '..1S1UUUUUU1S1..',
    '..1SUU4TT4UUS1..',
    '..1SU4TTTT4US1..',
    '..1SUU4TT4UUS1..',
    '..1SUUU44UUUS1..',
    '..1S1UUUUUU1S1..',
    '..1SMMMMMMMMS1..',
    '...1111111111...',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  gold: Object.freeze([
    '................',
    '......1111......',
    '.....1STTS1.....',
    '....1SRRRRS1....',
    '...11SSSSSS11...',
    '..1STTS11STTS1..',
    '.1SRRRSTTSRRRS1.',
    '.1SSSSRRRRSSSS1.',
    '.1RRRRSSSSRRRR1.',
    '..111RRRRRR111..',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),

  // 4) 스킬 아이콘 (4직업 주스킬 + 보조 회복 + 공통)
  skill_knight: Object.freeze([
    '..111111111111..',
    '.1SRRRRRRRRRRS1.',
    '.1R222STTS222R1.',
    '.1R22STTTTS22R1.',
    '.1R2STTTTTTS2R1.',
    '.1R22SQQQQS22R1.',
    '.1R222STTS222R1.',
    '.1R2221TT1222R1.',
    '.1R221STTS122R1.',
    '.1R2221SS1222R1.',
    '.1SRRRRRRRRRRS1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_elf: Object.freeze([
    '..111111111111..',
    '.19AAAAAAAAAA91.',
    '.1A888WT11888A1.',
    '.1A88WWT1WT88A1.',
    '.1A811W11WWT8A1.',
    '.1A8WT1W11W18A1.',
    '.1A8WWT1W1188A1.',
    '.1A81W111W188A1.',
    '.1A881W181188A1.',
    '.1A8881188888A1.',
    '.19AAAAAAAAAA91.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_wizard: Object.freeze([
    '..111111111111..',
    '.1NOOOOOOOOOON1.',
    '.1O44444PQQT4O1.',
    '.1O4444PQQTT4O1.',
    '.1O444PQQQQT4O1.',
    '.1O44OQQTTQP4O1.',
    '.1O4OOQTTTQP4O1.',
    '.1O4OOQQQQPP4O1.',
    '.1O44OOPPPP44O1.',
    '.1O4444444444O1.',
    '.1NOOOOOOOOOON1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_dark: Object.freeze([
    '..111111111111..',
    '.14UUUUUUUUUU41.',
    '.1U22T4444T22U1.',
    '.1U2UTU44UTU2U1.',
    '.1U24UTUUTU42U1.',
    '.1U244UTTU442U1.',
    '.1U244UTTU442U1.',
    '.1U24UTUUTU42U1.',
    '.1U2UTU44UTU2U1.',
    '.1U22T4444T22U1.',
    '.14UUUUUUUUUU41.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_heal: Object.freeze([
    '.....111111.....',
    '....1WWWWWW1....',
    '...1WWTTTTWW1...',
    '..1WWWTWWTWWW1..',
    '.1WWTTTWWTTTWW1.',
    '.1WWTWWWWWWTTW1.',
    '.1WWTTTWWTTTWW1.',
    '..1WWWTWWTWWW1..',
    '...1WWTTTTWW1...',
    '....1WWWWWW1....',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_counter_stance: Object.freeze([
    '..111111111111..',
    '.1SRRRRRRRRRRS1.',
    '.1R221IIII122R1.',
    '.1R21IHHHHI12R1.',
    '.1R21IHSTHI12R1.',
    '.1R21ISTTSI12R1.',
    '.1R21IHSTHI12R1.',
    '.1R221IHHI122R1.',
    '.1R2221II1222R1.',
    '.1R2222112222R1.',
    '.1SRRRRRRRRRRS1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_soul_convert: Object.freeze([
    '..111111111111..',
    '.19AAAAAAAAAA91.',
    '.1A22PP11WW88A1.',
    '.1A2PPQ11TWW8A1.',
    '.1A2PQQ11TTW8A1.',
    '.1A22PPTTWW88A1.',
    '.1A88WWTTPP22A1.',
    '.1A8WTT11QQP2A1.',
    '.1A8WWT11QPP2A1.',
    '.1A88WW11PP22A1.',
    '.19AAAAAAAAAA91.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_mass_heal: Object.freeze([
    '..111111111111..',
    '.19WWWWWWWWWW91.',
    '.1W8881TT1888W1.',
    '.1W881STTS188W1.',
    '.1W81WSTTSW18W1.',
    '.1W1STTTTTTS1W1.',
    '.1W1STTTTTTS1W1.',
    '.1W81WSTTSW18W1.',
    '.1W881STTS188W1.',
    '.1W8881TT1888W1.',
    '.19WWWWWWWWWW91.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_shadow_evasion: Object.freeze([
    '..111111111111..',
    '.14UUUUUUUUUU41.',
    '.1U441VVVV144U1.',
    '.1U41VTTTTV14U1.',
    '.1U41VT44TV14U1.',
    '.1U21VT44TV12U1.',
    '.1U241VTTV142U1.',
    '.1U2241VV1422U1.',
    '.1U22UV44VU22U1.',
    '.1U2UVV44VVU2U1.',
    '.14UUUUUUUUUU41.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_gale_bow: Object.freeze([
    '..111111111111..',
    '.19WWWWWWWWWW91.',
    '.1W881TTWW188W1.',
    '.1W81TT88WT18W1.',
    '.1W81T8STTW18W1.',
    '.1W1TTSTTTTW1W1.',
    '.1W81T8STTW18W1.',
    '.1W81TT88WT18W1.',
    '.1W881TTWW188W1.',
    '.1W8881111888W1.',
    '.19WWWWWWWWWW91.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_bind_arrow: Object.freeze([
    '..111111111111..',
    '.19WWWWWWWWWW91.',
    '.1W8811WW1188W1.',
    '.1W81WWTTWW18W1.',
    '.1W1W81TT18W1W1.',
    '.1W1WTSTTSTW1W1.',
    '.1W1W81TT18W1W1.',
    '.1W81WWTTWW18W1.',
    '.1W8811WW1188W1.',
    '.1W88W1111W88W1.',
    '.19WWWWWWWWWW91.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_mana_bolt: Object.freeze([
    '..111111111111..',
    '.19AAAAAAAAAA91.',
    '.1A9991AA1999A1.',
    '.1A991ATTA199A1.',
    '.1A91ATSTTA19A1.',
    '.1A1ATTTTTTA1A1.',
    '.1A91ATSTTA19A1.',
    '.1A991ATTA199A1.',
    '.1A9991AA1999A1.',
    '.1A9999119999A1.',
    '.19AAAAAAAAAA91.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_single_heal: Object.freeze([
    '..111111111111..',
    '.19WWWWWWWWWW91.',
    '.1W8888118888W1.',
    '.1W8881TT1888W1.',
    '.1W881STTS188W1.',
    '.1W81STTTTS18W1.',
    '.1W881STTS188W1.',
    '.1W8881TT1888W1.',
    '.1W8888118888W1.',
    '.1W8888888888W1.',
    '.19WWWWWWWWWW91.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_mana_shield: Object.freeze([
    '..111111111111..',
    '.19AAAAAAAAAA91.',
    '.1A991AAAA199A1.',
    '.1A91ATWWTA19A1.',
    '.1A91AWTTWA19A1.',
    '.1A91AWTTWA19A1.',
    '.1A91ATWWTA19A1.',
    '.1A991ATTA199A1.',
    '.1A9991AA1999A1.',
    '.1A9999119999A1.',
    '.19AAAAAAAAAA91.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_mana_drain: Object.freeze([
    '..111111111111..',
    '.14UUUUUUUUUU41.',
    '.1U441AAAA144U1.',
    '.1U41ATVVTA14U1.',
    '.1U41AVTTVA14U1.',
    '.1U41VTTTTV14U1.',
    '.1U41AVTTVA14U1.',
    '.1U41ATVVTA14U1.',
    '.1U441AAAA144U1.',
    '.1U4441111444U1.',
    '.14UUUUUUUUUU41.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_ironwall_roar: Object.freeze([
    '..111111111111..',
    '.1STTTTTTTTTTS1.',
    '.1TOOO1SS1OOOT1.',
    '.1TOO1STTS1OOT1.',
    '.1TO1STTTTS1OT1.',
    '.1TO1STQQTS1OT1.',
    '.1TO1STTTTS1OT1.',
    '.1TOO1STTS1OOT1.',
    '.1TOOO1SS1OOOT1.',
    '.1TOOOO11OOOOT1.',
    '.1STTTTTTTTTTS1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_spirit_pierce: Object.freeze([
    '..111111111111..',
    '.19WWWWWWWWWW91.',
    '.1W888881TTTW1..'.padEnd(16, '.'),
    '.1W88881TTTTTW1.',
    '.1W8881VWTTTW1..'.padEnd(16, '.'),
    '.1W881VVWTT18W1.',
    '.1W81VVW11188W1.',
    '.1W1VV1888888W1.',
    '.1W1V18888888W1.',
    '.1W8118888888W1.',
    '.19WWWWWWWWWW91.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_holy_judgment: Object.freeze([
    '..111111111111..',
    '.1STTTTTTTTTTS1.',
    '.1TRRR1TT1RRRT1.',
    '.1TRR1STTS1RRT1.',
    '.1TR1STTTTS1RT1.',
    '.1T1TTTTTTTT1T1.',
    '.1TR1STTTTS1RT1.',
    '.1TRR1STTS1RRT1.',
    '.1TRRR1TT1RRRT1.',
    '.1TRRRR11RRRRT1.',
    '.1STTTTTTTTTTS1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),
  skill_abyss_fang: Object.freeze([
    '..111111111111..',
    '.14UUUUUUUUUU41.',
    '.1U21OT11TO12U1.',
    '.1U21OTTTO122U1.',
    '.1U241OTTO142U1.',
    '.1U241UTTU142U1.',
    '.1U2441TT1442U1.',
    '.1U2241OO1422U1.',
    '.1U2221OO1222U1.',
    '.1U2222112222U1.',
    '.14UUUUUUUUUU41.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................'
  ]),

  // 5) HUD · 탭 · 상태 인디케이터 아이콘
  ui_attack: Object.freeze([
    '.111........111.',
    '1ITI1......1ITI1',
    '.1IHI1....1IHI1.',
    '..1IHG1..1GHI1..',
    '...1IHG11GHI1...',
    '....1IHHHHHI1...',
    '....11IHHHI11...',
    '...1FS1IHI1SF1..',
    '..1RS11IHG11SR1.',
    '.1ED1.11.11.1DE1',
    '.1S1.........1S1',
    '..1...........1.',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_skill: Object.freeze([
    '.......11.......',
    '......1TT1......',
    '.....1UTTU1.....',
    '...11UUTTUU11...',
    '..1UVVVTTVVVU1..',
    '.1UTTTTTTTTTTU1.',
    '..1UVVVTTVVVU1..',
    '...11UUTTUU11...',
    '.....1UTTU1.....',
    '......1TT1......',
    '.......11.......',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_auto_hunt: Object.freeze([
    '....11111111....',
    '..11SSSSSSSS11..',
    '.1SS11111111SS1.',
    '.1S1..1TT1..1S1.',
    '1SS1.1ITTI1..11.',
    '1S1..1IHH1...11.',
    '1S1...1FS1..1SS1',
    '1SS1.1ED1...1SS1',
    '.1S1..11....1S1.',
    '.1SS11111111SS1.',
    '..11SSSSSSSS11..',
    '....11111111....',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_auto_green_on: Object.freeze([
    '.....1111..111..',
    '....1FEED11STS1.',
    '....1IIII1STTS1.',
    '.....1HH1.1STS1.',
    '....1IHHI1.111..',
    '...1ITWWWI1.....',
    '..1ITTWWWWA1....',
    '..1ITWWWWWA1....',
    '..19WWWWWWA1....',
    '..199WWWW991....',
    '...19999991.....',
    '....111111......',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_auto_green_off: Object.freeze([
    '.....1111.......',
    '....13BB31......',
    '....1CCCC1......',
    '.....1BB1.......',
    '....1CBBC1......',
    '...1CBBBB31.....',
    '..1CCBBBB331....',
    '..1CBBBBB331....',
    '..13BBBBB331....',
    '..133BBBB331....',
    '...13333331.....',
    '....111111......',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_auto_poly_on: Object.freeze([
    '..11......1111..',
    '.1US111111STTS1.',
    '..1UUUUUUUSTTS1.',
    '..1UTTTTTU1SS1..',
    '.1UT1S11S1TU1...',
    '.1UT11TT11TU1...',
    '..1UTTTTTTU1....',
    '...1U1T1TU1.....',
    '....111111......',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_auto_poly_off: Object.freeze([
    '..11........11..',
    '.1CB11111111BC1.',
    '..1BBBBBBBBBB1..',
    '..1BCCCCCCCB1...',
    '.1BC131131CB1...',
    '.1BC11CC11CB1...',
    '..1BCCCCCCB1....',
    '...1B1C1CB1.....',
    '....111111......',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_inventory: Object.freeze([
    '.....111111.....',
    '....1FEEEEF1....',
    '...1F111111F1...',
    '..11EEEEEEEE11..',
    '.1FEFFFFFFFFEF1.',
    '.1FEESS11SSEEF1.',
    '.1FEEDDSSDDDEF1.',
    '.1FEEEEEEEEEFF1.',
    '.1FEEDDDDDDEEF1.',
    '.1DDDDDDDDDDDD1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_equipment: BASE_SHIELD_16,
  ui_stats: Object.freeze([
    '..111111111111..',
    '.1SRRRRRRRRRRS1.',
    '.1RMMMMMMMMMMR1.',
    '.1RM11111111MR1.',
    '.1RMLLLLLLLLMR1.',
    '.1RM111111LLMR1.',
    '.1RMLLLLLLLLMR1.',
    '.1RM11111111MR1.',
    '.1RMMMMMMMMMMR1.',
    '.1SRRRRRRRRRRS1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_talent: Object.freeze([
    '.......11.......',
    '......1TS1......',
    '.....1STTS1.....',
    '..111STTTTS111..',
    '.1STTTTTTTTTTS1.',
    '..1SSSTTTTSSS1..',
    '....1SRTTTS1....',
    '...1SR1111RS1...',
    '..1S1......1S1..',
    '..11........11..',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_shop: Object.freeze([
    '.......11.......',
    '......1TS1......',
    '..1111STTS1111..',
    '.1SRRRSRRSrrRS1.'.replace(/r/g, 'R'),
    '..1S1..1S1..1S1.',
    '.1S1S1.1S1.1S1S1',
    '1SSSTS11S11STSS1',
    '.1RRR1.1S1.1RRR1',
    '......1SRS1.....',
    '.....1SRRRRS1...',
    '.....11111111...',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_worldmap: Object.freeze([
    '....11111111....',
    '..11VVVVVVVV11..',
    '.1VVIIIIIIIIVV1.',
    '.1VIJJVVVVJJIV1.',
    '1VIJVVTTTTVVJIV1',
    '1VIVTTVVVVTTVIV1',
    '1VIVTTVVVVTTVIV1',
    '1VIJVVTTTTVVJIV1',
    '.1VIJJVVVVJJIV1.',
    '.1VVIIIIIIIIVV1.',
    '..11VVVVVVVV11..',
    '....11111111....',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_currency: Object.freeze([
    '................',
    '......1111......',
    '.....1STTS1.....',
    '....1SRRRRS1....',
    '...11SSSSSS11...',
    '..1STTS11STTS1..',
    '.1SRRRSTTSRRRS1.',
    '.1SSSSRRRRSSSS1.',
    '.1RRRRSSSSRRRR1.',
    '..111RRRRRR111..',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_polymorph: Object.freeze([
    '..11........11..',
    '.1US1......1SU1.',
    '..1US111111SU1..',
    '...1TTTTTTTT1...',
    '..1TMMMMMMMMT1..',
    '..1TM1O11O1MT1..',
    '..1TM11MM11MT1..',
    '...1MLLLLLLM1...',
    '....1M1M1M1M1...',
    '.....1111111....',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_ranking: Object.freeze([
    '..111111111111..',
    '.1STTTTTTTTTTS1.',
    '.1S1STTTTTTS1S1.',
    '.1SS1STTTTS1SS1.',
    '..11.1SRRS1.11..',
    '......1SS1......',
    '......1RR1......',
    '.....1SRRS1.....',
    '....1STTTTS1....',
    '....1RRRRRR1....',
    '....11111111....',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_settings: Object.freeze([
    '......1111......',
    '.....1IHHI1.....',
    '..11.1IGGI1.11..',
    '.1IHI1GGGG1IHI1.',
    '..1IHGG11GGHI1..',
    '.11IGG1221GGI11.',
    '1IHGGG1221GGGHI1',
    '.11IGG1111GGI11.',
    '..1IHGGGGGGHI1..',
    '.1IHI1GGGG1IHI1.',
    '..11.1IGGI1.11..',
    '.....111111.....',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_forge: Object.freeze([
    '......11111.....',
    '.....1IHHHI1....',
    '......1FE111....',
    '.....1FE1.......',
    '.11111111111111.',
    '1IIIIIIIIIIIIII1',
    '.111GGGGGGGG111.',
    '....1GGGGGG1....',
    '...1IGGGGGGI1...',
    '..1BBBBBBBBBB1..',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_warehouse: Object.freeze([
    '...1111111111...',
    '..1SRRRRRRRRS1..',
    '.1SFFFFFFFFFFS1.',
    '.1EEEEEEEEEEEE1.',
    '.1SSSSSSSSSSSS1.',
    '.1EEE1STTS1EEE1.',
    '.1EEE1S11S1EEE1.',
    '.1EEE1SRRS1EEE1.',
    '.1DDDDDDDDDDDD1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_save: Object.freeze([
    '..11111111111...',
    '.1JVVVVV1MM1V1..',
    '.1JV1MMMMMM1VJ1.',
    '.1JV11111111VJ1.',
    '.1JVVVVVVVVVVJ1.',
    '.1JV1SSSSSS1VJ1.',
    '.1JV1SRRRRS1VJ1.',
    '.1JV1SSSSSS1VJ1.',
    '.1JJ11111111JJ1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_sound_on: Object.freeze([
    '.......11..11...',
    '......1SI1..1S1.',
    '.....1SSI111.1S1',
    '..111SSSI1.1S.11',
    '.1SRSSSSI1.1S.1S',
    '.1SRSSSSI1.1S.1S',
    '..111SSSI1.1S.11',
    '.....1SSI111.1S1',
    '......1SI1..1S1.',
    '.......11..11...',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_sound_off: Object.freeze([
    '.......11.......',
    '......1CI1.1..1.',
    '.....1CCI11O11O1',
    '..111CCCI1.1OO1.',
    '.1BBCCCCI1..1O1.',
    '.1BBCCCCI1.1OO1.',
    '..111CCCI11O11O1',
    '.....1CCI1.1..1.',
    '......1CI1......',
    '.......11.......',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_party: Object.freeze([
    '...1111..1111...',
    '..1IHHI11STTS1..',
    '..1I11I11S11S1..',
    '...1GG1..1RR1...',
    '.11IGGI11SRRS11.',
    '1IHHHHISSSTTTSS1',
    '1IGGGGG1SRRRRRS1',
    '.111111..111111.',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_trade: Object.freeze([
    '.....11.........',
    '....1TS111111...',
    '...1STTTTTTTS1..',
    '....1TS111111...',
    '.....11..11.....',
    '.........1VW1...',
    '..1111111VWWW1..',
    '.1WWWWWWWWWW1...',
    '..1111111VW1....',
    '.........11.....',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_mail: Object.freeze([
    '..111111111111..',
    '.1MMMMMMMMMMMM1.',
    '.1M1LLLLLLLL1M1.',
    '.1ML1MMMMMM1LM1.',
    '.1MLL11OO11LLM1.',
    '.1MLLLOOOLLLLM1.',
    '.1ML1L1OO1L1LM1.',
    '.1M1LLLLLLLL1M1.',
    '.1KKKKKKKKKKKK1.',
    '..111111111111..',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_guild: Object.freeze([
    '..11............',
    '..1S1111111111..',
    '..1SNOOOOOOOOS1.',
    '..1SOOOSTSOOOS1.',
    '..1SOOSTTTSOO1..',
    '..1SOOOSTSOOOS1.',
    '..1SNOOOOOOOOS1.',
    '..1S1111111111..',
    '..1R1...........',
    '..1R1...........',
    '..11............',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_powersave: Object.freeze([
    '......11111.....',
    '....11STTTTS1...',
    '...1SSTT1111....',
    '..1SSTT1...1T1..',
    '..1STT1.....1...',
    '..1STT1.........',
    '..1SSTT1........',
    '...1SSTT1111....',
    '....11STTTTS1...',
    '......11111.....',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_pickup: Object.freeze([
    '....11.11.11....',
    '...1IH1IH1IH11..',
    '...1IH1IH1IH1I1.',
    '.111IHHHHHHHHHI1',
    '1IHIIGGGGGGGGGI1',
    '1IHHGGGGGGGGGGI1',
    '.1IGGGGGGGGGGI1.',
    '..1ISSSSSSSSI1..',
    '...1BBBBBBBB1...',
    '....11111111....',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_notice: Object.freeze([
    '..........111...',
    '........11STS1..',
    '......11SRRTS1..',
    '..1111SSRRRTS1..',
    '.1ITTSSRRRRTS1..',
    '.1ITTSSRRRRTS1..',
    '..1111SSRRRTS1..',
    '....1FE11RRTS1..',
    '....1ED1..1STS1.',
    '.....11....111..',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_close: Object.freeze([
    '..111......111..',
    '.1OTO1....1OTO1.',
    '.1TOOO1..1OOOT1.',
    '..1OOOO11OOOO1..',
    '...1OOOOOOOO1...',
    '....1OOOOOO1....',
    '...1OOOOOOOO1...',
    '..1OOOO11OOOO1..',
    '.1TOOO1..1OOOT1.',
    '.1OTO1....1OTO1.',
    '..111......111..',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  stone_soul_bond: Object.freeze([
    '......1111......',
    '.....1SVVS1.....',
    '....1SVTTVS1....',
    '...1SVTCCVVS1...',
    '..1SVTCBBCVVS1..',
    '..1VTCBTTBCVV1..',
    '..1VTCBTTBCVV1..',
    '..1SVTCBBCVVS1..',
    '...1SVTCCVVS1...',
    '....1SVVVVS1....',
    '.....1SRRS1.....',
    '......1SS1......',
    '.......11.......',
    '................',
    '................',
    '................'
  ]),
  contract_ash_wolf: Object.freeze([
    '...1111111111...',
    '..1SRRRRRRRRS1..',
    '..1R1I1..1I1R1..',
    '..1R1II11II1R1..',
    '..1R1IHTTHI1R1..',
    '..1R1IHGGHI1R1..',
    '..1R1ITGGTI1R1..',
    '..1R11IHHII1R1..',
    '..1R..1III1.R1..',
    '..1R...1I1..R1..',
    '..1RSSS11SSSR1..',
    '..1SRRRRRRRRS1..',
    '...1111111111...',
    '................',
    '................',
    '................'
  ]),
  contract_bone_sentinel: Object.freeze([
    '...1111111111...',
    '..1SUUUUUUUUS1..',
    '..1U11TTTT11U1..',
    '..1U1TMMMMT1U1..',
    '..1U1TMLLMT1U1..',
    '..1U1T1MM1T1U1..',
    '..1U11MMMM11U1..',
    '..1U.1M11M1.U1..',
    '..1U.11UU11.U1..',
    '..1U..1UU1..U1..',
    '..1USSSUUSSSU1..',
    '..1SUUUUUUUUS1..',
    '...1111111111...',
    '................',
    '................',
    '................'
  ]),
  contract_wind_spirit: Object.freeze([
    '...1111111111...',
    '..1SCCCCCCCCS1..',
    '..1C11CCCC11C1..',
    '..1C1CTTTTCC11..',
    '..1C1CTBBCVC1...',
    '..1C11CBTTVC11..',
    '..1C..1CBTBCC1..',
    '..1C.1CCBBCC1...',
    '..1C1CTTTT11C1..',
    '..1C11CCCC11C1..',
    '..1CSSSCCSSSC1..',
    '..1SCCCCCCCCS1..',
    '...1111111111...',
    '................',
    '................',
    '................'
  ]),
  contract_ember_spirit: Object.freeze([
    '...1111111111...',
    '..1SQQQQQQQQS1..',
    '..1Q111QT111Q1..',
    '..1Q11QTQ11Q11..',
    '..1Q1QTTPQ1Q1...',
    '..1Q1QTTPQQQ11..',
    '..1Q1QPTPPQOQ1..',
    '..1Q1QPPPPOOQ1..',
    '..1Q.1QOOOOQ1...',
    '..1Q..11OO11Q1..',
    '..1QSSSOOSSSQ1..',
    '..1SQQQQQQQQS1..',
    '...1111111111...',
    '................',
    '................',
    '................'
  ]),
  ui_companion: Object.freeze([
    '................',
    '..111......111..',
    '.1STS1....1STS1.',
    '.1SITS1111STIS1.',
    '..1SIITTTTIIIS1.',
    '..1SIIVTTVIIS1..',
    '..1SIIHHHHII1...',
    '...1SIHTTHIS1...',
    '...11IHHHHI11...',
    '....1SIIIIS1....',
    '.....1SRRS1.....',
    '......1SS1......',
    '.......11.......',
    '................',
    '................',
    '................'
  ]),
  ui_tactical_form: Object.freeze([
    '..11........11..',
    '.1ST1..11..1TS1.',
    '.1SR111SS111RS1.',
    '..111IHHHHHI111.',
    '...1IH2222GHI1..',
    '..1IH2VTTV2GHI1.',
    '..1IH22UU22GHI1.',
    '..1IGG1SS11GGI1.',
    '...1SGGGGGGGS1..',
    '....1SRRRRRS1...',
    '.....11SSS11....',
    '.......111......',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_haste_s1: Object.freeze([
    '................',
    '.....111..111...',
    '....1WT1.1WT1...',
    '...1WWT11WWT1...',
    '..1WWWT1WWWT1...',
    '...1WWT11WWT1...',
    '....1WT1.1WT1...',
    '.....1W1..1W1...',
    '......11...11...',
    '..11111111111...',
    '.1WWWWTTTTWWW1..',
    '..11111111111...',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_haste_s2: Object.freeze([
    '................',
    '..111..111..111.',
    '.1ST1.1QT1.1OT1.',
    '1SST11QQT11OOT1.',
    '1SSST1QQQT1OOOT1',
    '1SST11QQT11OOT1.',
    '.1ST1.1QT1.1OT1.',
    '..1S1..1Q1..1O1.',
    '...11...11...11.',
    '.11111111111111.',
    '1SSSTTTTTTQQQOO1',
    '.11111111111111.',
    '................',
    '................',
    '................',
    '................'
  ]),
  ui_fallback: Object.freeze([
    '.....111111.....',
    '....1SRRRRS1....',
    '...1SUUUUUUS1...',
    '..1SUUTTTTUU11..',
    '..1SUTTTTTTUS1..',
    '..1SUUUUUUUUS1..',
    '...1SUUUUUUS1...',
    '....1SRRRRS1....',
    '.....11SS11.....',
    '.......11.......',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................'
  ]),
  gloves: Object.freeze([
    '................',
    '....111..111....',
    '...1IHI11IHI1...',
    '...1HGH11HGH1...',
    '..11HGG11GGH11..',
    '.1IHGGGGGGGGHI1.',
    '.1HGGGGGGGGGGH1.',
    '.1G3HGGGGGGH3G1.',
    '..13GGGGGGGG31..',
    '..1SRRRRRRRRS1..',
    '..133GGGGGG331..',
    '..1333GGGG3331..',
    '...1333333331...',
    '....11111111....',
    '................',
    '................'
  ]),
  gloves_leather: Object.freeze([
    '................',
    '....111..111....',
    '...1FEF11FEF1...',
    '...1EDE11EDE1...',
    '..11EDD11DDE11..',
    '.1FEDDDDDDDDEF1.',
    '.1EDDDDDDDDDDE1.',
    '.1D2EDDDDDDE2D1.',
    '..12DDDDDDDD21..',
    '..1RFFFFFFFFR1..',
    '..122DDDDDD221..',
    '..1222DDDD2221..',
    '...1222222221...',
    '....11111111....',
    '................',
    '................'
  ]),
  gloves_gold: Object.freeze([
    '................',
    '....111..111....',
    '...1TST11TST1...',
    '...1SRS11SRS1...',
    '..11SRR11RRS11..',
    '.1TSRRRRRRRRST1.',
    '.1SRRRRRRRRRRS1.',
    '.1R4SRRRRRRS4R1.',
    '..14RRRRRRRR41..',
    '..1TOOOOOOOOT1..',
    '..144RRRRRR441..',
    '..1444RRRR4441..',
    '...1444444441...',
    '....11111111....',
    '................',
    '................'
  ]),
  boots_gold: Object.freeze([
    '................',
    '.....111111.....',
    '....1STTTTS1....',
    '....1SRRRRS1....',
    '....1SRRRRS1....',
    '....1SRRRRS1....',
    '....1SOOOOS1....',
    '...1SRRRRRRS1...',
    '..1STSRRRRRRS1..',
    '.1STSRRRRRRRRS1.',
    '.1SRRRRRRRRRR41.',
    '.144RRRRRRRR441.',
    '.11111111111111.',
    '................',
    '................',
    '................'
  ]),
  ring_ruby: Object.freeze([
    '.....111111.....',
    '....1OTTTTO1....',
    '...1OTOOOOO1....',
    '...1NOOOOOON1...',
    '....11N11N11....',
    '...1SS1111SS1...',
    '..1SRR1..1RRS1..',
    '..1SR1....1RS1..',
    '..1SR1....1RS1..',
    '..1SRR1..1RRS1..',
    '...1SSRRRRSS1...',
    '....1SSSSSS1....',
    '.....111111.....',
    '................',
    '................',
    '................'
  ]),
  ring_azure: Object.freeze([
    '.....111111.....',
    '....1VTTTTV1....',
    '...1VTVVVVV1....',
    '...1JVVVVVVJ1...',
    '....11J11J11....',
    '...1II1111II1...',
    '..1IHH1..1HHI1..',
    '..1IH1....1HI1..',
    '..1IH1....1HI1..',
    '..1IHH1..1HHI1..',
    '...1IIHHHHII1...',
    '....1IIIIII1....',
    '.....111111.....',
    '................',
    '................',
    '................'
  ]),
  necklace_gold: Object.freeze([
    '...11......11...',
    '..1ST1....1TS1..',
    '..1S1......1S1..',
    '...1S1....1S1...',
    '....1S1..1S1....',
    '.....1S11S1.....',
    '.....1STTS1.....',
    '....1SQTTQS1....',
    '...1SQQTTQQS1...',
    '...1SPQQQQPS1...',
    '...1SNPPPPNS1...',
    '....1SNNNNS1....',
    '.....11SS11.....',
    '.......11.......',
    '................',
    '................'
  ])
});

// ui_mail 15줄 보정 방지: 모든 아이콘 행이 정확히 16x16인지 정규화
function normalize16x16Rows(rows) {
  const out = [];
  for (let y = 0; y < UI_ICON_SIZE; y += 1) {
    const raw = typeof rows[y] === 'string' ? rows[y] : '';
    if (raw.length === UI_ICON_SIZE) {
      out.push(raw);
    } else if (raw.length > UI_ICON_SIZE) {
      out.push(raw.slice(0, UI_ICON_SIZE));
    } else {
      out.push(raw.padEnd(UI_ICON_SIZE, '.'));
    }
  }
  return Object.freeze(out);
}

export const NORMALIZED_UI_ICON_MATRICES = Object.freeze(
  Object.fromEntries(
    Object.entries(UI_ICON_DEFS).map(([key, rows]) => [key, normalize16x16Rows(rows)])
  )
);

export const UI_ICON_KEYS = Object.freeze(Object.keys(NORMALIZED_UI_ICON_MATRICES));

export const UI_ICON_ALIASES = Object.freeze({
  // 아이템 ID -> 아이콘 키 매핑
  red_potion: 'potion_red',
  conc_potion: 'potion_orange',
  haste_potion: 'potion_green',
  green_potion: 'potion_green',
  mana_potion: 'potion_blue',
  holy_water: 'potion_holy',
  teleport_scroll: 'scroll_blue',
  return_scroll: 'scroll_return',
  whisper_return_scroll: 'scroll_whisper_return',
  random_leap_scroll: 'scroll_random_leap',
  weapon_scroll: 'scroll_weapon',
  armor_scroll: 'scroll_armor',
  blessed_scroll: 'scroll_blessed',
  enchant_scroll: 'scroll_weapon',
  poly_scroll: 'scroll_poly',
  polymorph_scroll: 'scroll_poly',
  ancient_dragon_relic: 'relic_bone',
  ash_iron_ore: 'mat_ash_ore',
  mutated_beast_hide: 'mat_beast_hide',
  ancient_bone_shard: 'mat_bone_shard',
  hellfire_ember: 'mat_hellfire_ember',
  arcane_parchment_scrap: 'mat_parchment_scrap',
  bound_abyss_crystal: 'mat_abyss_crystal',
  black_wyrm_scale: 'mat_black_wyrm_scale',
  archwyrm_flame_heart: 'mat_archwyrm_flame_heart',
  wyrmscale_crest_helm: 'helm_wyrmscale',
  wyrmscale_plate_armor: 'armor_wyrmscale',
  archwyrm_heart_aegis: 'sub_archwyrm_aegis',
  tome_ironwall_roar: 'tome_knight',
  tome_spirit_pierce_arrow: 'tome_elf',
  tome_holy_light_judgment: 'tome_wizard',
  tome_abyss_fang: 'tome_dark',
  soul_bond_stone: 'stone_soul_bond',
  swift_elixir: 'potion_swift_elixir',
  valor_draught: 'potion_valor_draught',
  gale_essence: 'potion_gale_essence',
  arcane_focus_tonic: 'potion_arcane_tonic',
  form_imprint_scroll: 'scroll_form_imprint',
  identify_scroll: 'scroll_blue',
  scroll_identify: 'scroll_blue',
  tactical_form: 'ui_tactical_form',
  tacticalform: 'ui_tactical_form',
  haste_stage1: 'ui_haste_s1',
  haste_stage2: 'ui_haste_s2',
  form_vanguard_recruit: 'ui_tactical_form',
  form_iron_hound: 'ui_tactical_form',
  form_ashen_stalker: 'ui_tactical_form',
  form_crimson_warden: 'ui_tactical_form',
  form_abyss_reaper: 'ui_tactical_form',
  form_valtra_archon: 'ui_tactical_form',
  form_heroic_awakening: 'ui_tactical_form',
  companion: 'ui_companion',
  ash_wolf_familiar: 'contract_ash_wolf',
  abyss_bone_sentinel: 'contract_bone_sentinel',
  verdant_wind_spirit: 'contract_wind_spirit',
  hellfire_ember_spirit: 'contract_ember_spirit',
  companion_ash_wolf: 'contract_ash_wolf',
  companion_bone_sentinel: 'contract_bone_sentinel',
  companion_wind_spirit: 'contract_wind_spirit',
  companion_ember_spirit: 'contract_ember_spirit',
  cronia: 'ui_currency',
  currency: 'ui_currency',
  coin: 'gold',

  // 장비 카테고리 별칭
  dagger_dark: 'dagger',
  amulet: 'necklace',
  pendant: 'necklace',
  ring_skull: 'ring',
  ring_gold: 'ring',

  // HUD / 모달 탭 시맨틱 별칭
  attack: 'ui_attack',
  skill: 'ui_skill',
  auto: 'ui_auto_hunt',
  auto_hunt: 'ui_auto_hunt',
  auto_green_on: 'ui_auto_green_on',
  auto_green_off: 'ui_auto_green_off',
  auto_poly_on: 'ui_auto_poly_on',
  auto_poly_off: 'ui_auto_poly_off',
  inventory: 'ui_inventory',
  bag: 'ui_inventory',
  equipment: 'ui_equipment',
  stats: 'ui_stats',
  char_stats: 'ui_stats',
  talent: 'ui_talent',
  shop: 'ui_shop',
  worldmap: 'ui_worldmap',
  travel: 'ui_worldmap',
  polymorph: 'ui_polymorph',
  ranking: 'ui_ranking',
  autosetting: 'ui_settings',
  settings: 'ui_settings',
  forge: 'ui_forge',
  warehouse: 'ui_warehouse',
  save: 'ui_save',
  sound_on: 'ui_sound_on',
  sound_off: 'ui_sound_off',
  party: 'ui_party',
  trade: 'ui_trade',
  mail: 'ui_mail',
  guild: 'ui_guild',
  powersave: 'ui_powersave',
  pickup: 'ui_pickup',
  notice: 'ui_notice',
  close: 'ui_close'
});

export function resolveUiIconKey(rawKey) {
  if (typeof rawKey !== 'string') {
    return { resolvedKey: UI_FALLBACK_ICON_KEY, isFallback: true };
  }
  const clean = rawKey.trim();
  if (!clean) {
    return { resolvedKey: UI_FALLBACK_ICON_KEY, isFallback: true };
  }
  if (clean in NORMALIZED_UI_ICON_MATRICES) {
    return { resolvedKey: clean, isFallback: false };
  }
  const lower = clean.toLowerCase();
  if (lower in NORMALIZED_UI_ICON_MATRICES) {
    return { resolvedKey: lower, isFallback: false };
  }
  if (lower in UI_ICON_ALIASES) {
    return { resolvedKey: UI_ICON_ALIASES[lower], isFallback: false };
  }
  return { resolvedKey: UI_FALLBACK_ICON_KEY, isFallback: true };
}

ItemIconAtlas.configureIconCatalog(UI_ICON_KEYS, resolveUiIconKey);

export function resolveRaritySlotFrameId(rarityOrGrade) {
  const key = typeof rarityOrGrade === 'string' ? rarityOrGrade.trim().toLowerCase() : '';
  if (key === 'legend' || key === 'legendary') return 'slot_legend';
  if (key === 'hero' || key === 'unique' || key === 'epic') return 'slot_hero';
  if (key === 'rare') return 'slot_rare';
  if (key === 'uncommon' || key === 'advanced' || key === 'magic') return 'slot_uncommon';
  return 'slot_common';
}

/* ==========================================================================
   4. 오프스크린 캔버스 베이킹, 9-Slice 드로우 & CSS 스킨 바인딩
   ========================================================================== */

function defaultMakeCanvas(width, height) {
  try {
    if (typeof document !== 'undefined' && typeof document?.createElement === 'function') {
      const c = document.createElement('canvas');
      if (c) {
        c.width = width | 0;
        c.height = height | 0;
        const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
        if (ctx && typeof ctx.fillRect === 'function') {
          ctx.imageSmoothingEnabled = false;
          return { surface: c, ctx };
        }
      }
    }
    if (typeof OffscreenCanvas === 'function') {
      const oc = new OffscreenCanvas(width | 0, height | 0);
      const ctx = oc.getContext('2d');
      if (ctx && typeof ctx.fillRect === 'function') {
        ctx.imageSmoothingEnabled = false;
        return { surface: oc, ctx };
      }
    }
  } catch (_) {
    return null;
  }
  return null;
}

function paintIndexMatrixToCtx(ctx, matrix, ox = 0, oy = 0, scale = 1) {
  const h = matrix.length;
  const w = matrix[0].length;
  const s = Math.max(1, Math.round(scale));
  const baseX = ox | 0;
  const baseY = oy | 0;
  ctx.imageSmoothingEnabled = false;

  for (let y = 0; y < h; y += 1) {
    const row = matrix[y];
    let x = 0;
    while (x < w) {
      const cell = typeof row === 'string' ? (DEFAULT_GLYPH_TO_INDEX[row[x]] || 0) : row[x];
      if (cell === 0) {
        x += 1;
        continue;
      }
      let runEnd = x + 1;
      while (runEnd < w) {
        const nextCell =
          typeof row === 'string' ? (DEFAULT_GLYPH_TO_INDEX[row[runEnd]] || 0) : row[runEnd];
        if (nextCell !== cell) break;
        runEnd += 1;
      }
      ctx.fillStyle = VALTRA_PALETTE_INDEX[cell];
      ctx.fillRect(baseX + x * s, baseY + y * s, (runEnd - x) * s, s);
      x = runEnd;
    }
  }
}

export function createUiAtlas(options = {}) {
  const registry = createSpriteAtlasRegistry(options);
  const externalIconsAllowed =
    options.useExternalIcons !== false && typeof options.createCanvas !== 'function';
  const activeItemAtlas = options.itemIconAtlas || (externalIconsAllowed ? ItemIconAtlas : null);
  const makeCanvasFn =
    typeof options.createCanvas === 'function'
      ? (w, h) => {
          const created = options.createCanvas(w, h);
          if (!created) return null;
          if (created.surface && created.ctx) return created;
          const ctx = typeof created.getContext === 'function' ? created.getContext('2d') : null;
          if (!ctx) return null;
          created.width = w | 0;
          created.height = h | 0;
          ctx.imageSmoothingEnabled = false;
          return { surface: created, ctx };
        }
      : defaultMakeCanvas;

  // 1) 9-Slice 시트 등록
  for (const spec of Object.values(UI_NINESLICE_SPECS)) {
    registry.registerSpriteSheet(
      spec.sheetId,
      {
        frameWidth: spec.width,
        frameHeight: spec.height,
        anchorX: 0,
        anchorY: 0,
        scale: 1,
        mirrorLeft: false,
        states: { idle: [spec.matrix] }
      },
      { strictPalette: true, eagerBake: options.eagerBake === true }
    );
  }

  // 2) 16비트 픽셀 게이지 시트 등록
  for (const gSpec of Object.values(UI_GAUGE_SPECS)) {
    registry.registerSpriteSheet(
      gSpec.sheetId,
      {
        frameWidth: gSpec.width,
        frameHeight: gSpec.height,
        anchorX: 0,
        anchorY: 0,
        scale: 1,
        mirrorLeft: false,
        states: { idle: [gSpec.matrix] }
      },
      { strictPalette: true, eagerBake: options.eagerBake === true }
    );
  }

  // 3) 16x16 아이콘 시트 등록 (단일 통합 스트립 + 개별 빠른 조회 메타)
  const iconFramesList = UI_ICON_KEYS.map((k) => NORMALIZED_UI_ICON_MATRICES[k]);
  const ICON_ATLAS_SHEET_ID = 'ui_icons_16';
  registry.registerSpriteSheet(
    ICON_ATLAS_SHEET_ID,
    {
      frameWidth: UI_ICON_SIZE,
      frameHeight: UI_ICON_SIZE,
      anchorX: 0,
      anchorY: 0,
      scale: 1,
      mirrorLeft: false,
      states: { idle: iconFramesList }
    },
    { strictPalette: true, eagerBake: options.eagerBake === true }
  );

  const iconIndexByKey = new Map(UI_ICON_KEYS.map((k, idx) => [k, idx]));
  const singleSurfaceCache = new Map();
  const dataUrlCache = new Map();

  function bakeAll() {
    return registry.prebakeAll();
  }

  function validateAllPaletteCompliance() {
    const violations = [];
    const usedColors = new Set();
    let checkedPixels = 0;

    for (const spec of Object.values(UI_NINESLICE_SPECS)) {
      const rep = validatePaletteCompliance(spec.matrix, {
        expectedWidth: spec.width,
        expectedHeight: spec.height
      });
      checkedPixels += rep.checkedPixels;
      rep.usedColors.forEach((c) => usedColors.add(c));
      if (!rep.valid) violations.push(...rep.violations);
    }

    for (const gSpec of Object.values(UI_GAUGE_SPECS)) {
      const rep = validatePaletteCompliance(gSpec.matrix, {
        expectedWidth: gSpec.width,
        expectedHeight: gSpec.height
      });
      checkedPixels += rep.checkedPixels;
      rep.usedColors.forEach((c) => usedColors.add(c));
      if (!rep.valid) violations.push(...rep.violations);
    }

    for (const key of UI_ICON_KEYS) {
      const rep = validatePaletteCompliance(NORMALIZED_UI_ICON_MATRICES[key], {
        expectedWidth: UI_ICON_SIZE,
        expectedHeight: UI_ICON_SIZE
      });
      checkedPixels += rep.checkedPixels;
      rep.usedColors.forEach((c) => usedColors.add(c));
      if (!rep.valid) violations.push(...rep.violations);
    }

    return {
      valid: violations.length === 0,
      checkedPixels,
      usedColors: Array.from(usedColors),
      violations
    };
  }

  function getNineSliceMeta(frameId = 'modal_panel') {
    const spec = UI_NINESLICE_SPECS[frameId] || UI_NINESLICE_SPECS.modal_panel;
    const { top, right, bottom, left } = spec.slice;
    const centerW = spec.width - left - right;
    const centerH = spec.height - top - bottom;
    return {
      id: spec.id,
      sheetId: spec.sheetId,
      width: spec.width,
      height: spec.height,
      slice: spec.slice,
      centerWidth: centerW,
      centerHeight: centerH,
      valid:
        top > 0 &&
        right > 0 &&
        bottom > 0 &&
        left > 0 &&
        centerW > 0 &&
        centerH > 0
    };
  }

  function getBakedMatrixSurface(cacheKey, matrix, width, height) {
    if (singleSurfaceCache.has(cacheKey)) {
      return singleSurfaceCache.get(cacheKey);
    }
    const target = makeCanvasFn(width, height);
    if (!target) return null;
    paintIndexMatrixToCtx(target.ctx, matrix, 0, 0, 1);
    singleSurfaceCache.set(cacheKey, target.surface);
    return target.surface;
  }

  function drawNineSlice(ctx, frameId, dx, dy, dw, dh) {
    if (!ctx) return false;
    const spec = UI_NINESLICE_SPECS[frameId] || UI_NINESLICE_SPECS.modal_panel;
    const x = Math.round(Number(dx) || 0);
    const y = Math.round(Number(dy) || 0);
    const { top, right, bottom, left } = spec.slice;
    const w = Math.max(left + right + 2, Math.round(Number(dw) || spec.width));
    const h = Math.max(top + bottom + 2, Math.round(Number(dh) || spec.height));
    const srcCenterW = spec.width - left - right;
    const srcCenterH = spec.height - top - bottom;
    const dstCenterW = w - left - right;
    const dstCenterH = h - top - bottom;

    ctx.imageSmoothingEnabled = false;
    const surface = getBakedMatrixSurface(`9s:${spec.id}`, spec.matrix, spec.width, spec.height);

    if (surface && typeof ctx.drawImage === 'function') {
      // 4 코너 (1:1 비왜곡 고정 픽셀)
      ctx.drawImage(surface, 0, 0, left, top, x, y, left, top);
      ctx.drawImage(surface, spec.width - right, 0, right, top, x + w - right, y, right, top);
      ctx.drawImage(surface, 0, spec.height - bottom, left, bottom, x, y + h - bottom, left, bottom);
      ctx.drawImage(
        surface,
        spec.width - right,
        spec.height - bottom,
        right,
        bottom,
        x + w - right,
        y + h - bottom,
        right,
        bottom
      );

      // 4 엣지
      ctx.drawImage(surface, left, 0, srcCenterW, top, x + left, y, dstCenterW, top);
      ctx.drawImage(
        surface,
        left,
        spec.height - bottom,
        srcCenterW,
        bottom,
        x + left,
        y + h - bottom,
        dstCenterW,
        bottom
      );
      ctx.drawImage(surface, 0, top, left, srcCenterH, x, y + top, left, dstCenterH);
      ctx.drawImage(
        surface,
        spec.width - right,
        top,
        right,
        srcCenterH,
        x + w - right,
        y + top,
        right,
        dstCenterH
      );

      // 중앙 영역
      ctx.drawImage(surface, left, top, srcCenterW, srcCenterH, x + left, y + top, dstCenterW, dstCenterH);
      return true;
    }

    // 헤드리스 폴백 (fillRect만 지원되는 환경)
    if (typeof ctx.fillRect === 'function') {
      const centerIdx = spec.matrix[top][left];
      const borderIdx = spec.matrix[1][1];
      ctx.fillStyle = VALTRA_PALETTE_BY_KEY.abyss_void;
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = VALTRA_PALETTE_INDEX[borderIdx] || VALTRA_PALETTE_BY_KEY.gold_antique;
      ctx.fillRect(x + 1, y + 1, w - 2, h - 2);
      ctx.fillStyle = VALTRA_PALETTE_INDEX[centerIdx] || VALTRA_PALETTE_BY_KEY.shadow_obsidian;
      ctx.fillRect(x + 3, y + 3, w - 6, h - 6);
      return true;
    }
    return false;
  }

  function drawPixelGauge(ctx, gaugeKind, dx, dy, dw, dh, ratio = 1) {
    if (!ctx) return false;
    const gSpec = UI_GAUGE_SPECS[gaugeKind] || UI_GAUGE_SPECS.hp;
    const x = Math.round(Number(dx) || 0);
    const y = Math.round(Number(dy) || 0);
    const w = Math.max(12, Math.round(Number(dw) || 120));
    const h = Math.max(6, Math.round(Number(dh) || gSpec.height));
    const clampedRatio = Math.max(0, Math.min(1, Number(ratio) || 0));

    ctx.imageSmoothingEnabled = false;
    drawNineSlice(ctx, 'gauge_track', x, y, w, h);

    const innerW = Math.max(0, w - 4);
    const fillW = Math.round(innerW * clampedRatio);
    const innerH = Math.max(2, h - 4);
    if (fillW <= 0) return true;

    const stripSurface = getBakedMatrixSurface(
      `gauge:${gSpec.id}`,
      gSpec.matrix,
      gSpec.width,
      gSpec.height
    );

    if (stripSurface && typeof ctx.drawImage === 'function') {
      let drawn = 0;
      while (drawn < fillW) {
        const segW = Math.min(gSpec.width, fillW - drawn);
        ctx.drawImage(stripSurface, 0, 0, segW, gSpec.height, x + 2 + drawn, y + 2, segW, innerH);
        drawn += segW;
      }
      return true;
    }

    if (typeof ctx.fillRect === 'function') {
      ctx.fillStyle = gSpec.bodyColor;
      ctx.fillRect(x + 2, y + 2, fillW, innerH);
      ctx.fillStyle = gSpec.highlightColor;
      ctx.fillRect(x + 2, y + 2, fillW, 1);
      return true;
    }
    return false;
  }

  function getUiIcon(rawKey) {
    const { resolvedKey, isFallback } = resolveUiIconKey(rawKey);
    const frameIndex = iconIndexByKey.get(resolvedKey) ?? iconIndexByKey.get(UI_FALLBACK_ICON_KEY) ?? 0;
    const matrix = NORMALIZED_UI_ICON_MATRICES[resolvedKey];
    const frameDesc = registry.getSpriteFrame(ICON_ATLAS_SHEET_ID, 'idle', frameIndex, 'right');

    function draw(ctx, dx = 0, dy = 0, destSize = UI_ICON_SIZE) {
      if (!ctx) return false;
      const snapX = Math.round(Number(dx) || 0);
      const snapY = Math.round(Number(dy) || 0);
      const size = Math.max(UI_ICON_SIZE, Math.round(Number(destSize) || UI_ICON_SIZE));
      ctx.imageSmoothingEnabled = false;

      if (activeItemAtlas && activeItemAtlas.drawReadyIcon(ctx, resolvedKey, snapX, snapY, size, size)) {
        return true;
      }

      const drawn = registry.drawSpriteFrame(
        ctx,
        ICON_ATLAS_SHEET_ID,
        'idle',
        frameIndex,
        snapX,
        snapY,
        { destWidth: size, destHeight: size }
      );
      if (drawn) return true;

      if (typeof ctx.fillRect === 'function') {
        const scale = Math.max(1, Math.floor(size / UI_ICON_SIZE));
        paintIndexMatrixToCtx(ctx, matrix, snapX, snapY, scale);
        return true;
      }
      return false;
    }

    return {
      requestedKey: rawKey,
      key: resolvedKey,
      resolvedKey,
      isFallback,
      sheetId: ICON_ATLAS_SHEET_ID,
      frameIndex,
      sx: frameDesc ? frameDesc.sx : frameIndex * UI_ICON_SIZE,
      sy: frameDesc ? frameDesc.sy : 0,
      sw: UI_ICON_SIZE,
      sh: UI_ICON_SIZE,
      matrix,
      draw
    };
  }

  function drawUiIconToCanvas(canvasEl, iconKey) {
    if (!canvasEl || typeof canvasEl.getContext !== 'function') return false;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return false;
    const w = Math.max(UI_ICON_SIZE, Math.round(Number(canvasEl.width) || UI_ICON_SIZE));
    const h = Math.max(UI_ICON_SIZE, Math.round(Number(canvasEl.height) || UI_ICON_SIZE));
    ctx.imageSmoothingEnabled = false;
    if (typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, w, h);
    }

    const icon = getUiIcon(iconKey);
    const size = Math.min(w, h);
    const ox = Math.round((w - size) * 0.5);
    const oy = Math.round((h - size) * 0.5);
    if (activeItemAtlas && !activeItemAtlas.isReady()) {
      activeItemAtlas.trackLiveCanvas(canvasEl, () => drawUiIconToCanvas(canvasEl, iconKey));
    }
    return icon.draw(ctx, ox, oy, size);
  }

  function exportSkinDataUrls() {
    const out = {};
    for (const spec of Object.values(UI_NINESLICE_SPECS)) {
      const cacheKey = `url:9s:${spec.id}`;
      if (dataUrlCache.has(cacheKey)) {
        out[spec.id] = dataUrlCache.get(cacheKey);
        continue;
      }
      const surf = getBakedMatrixSurface(`9s:${spec.id}`, spec.matrix, spec.width, spec.height);
      if (surf && typeof surf.toDataURL === 'function') {
        const url = surf.toDataURL('image/png');
        dataUrlCache.set(cacheKey, url);
        out[spec.id] = url;
      }
    }
    for (const gSpec of Object.values(UI_GAUGE_SPECS)) {
      const cacheKey = `url:gauge:${gSpec.id}`;
      if (dataUrlCache.has(cacheKey)) {
        out[`gauge_${gSpec.id}`] = dataUrlCache.get(cacheKey);
        continue;
      }
      const surf = getBakedMatrixSurface(`gauge:${gSpec.id}`, gSpec.matrix, gSpec.width, gSpec.height);
      if (surf && typeof surf.toDataURL === 'function') {
        const url = surf.toDataURL('image/png');
        dataUrlCache.set(cacheKey, url);
        out[`gauge_${gSpec.id}`] = url;
      }
    }
    return out;
  }

  function applyUiSkinCssVariables(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc?.documentElement?.style) return false;
    bakeAll();
    const urls = exportSkinDataUrls();
    const rootStyle = doc.documentElement.style;
    const varMap = {
      modal_panel: '--ui-9s-modal',
      hud_bar: '--ui-9s-hud',
      slot_common: '--ui-9s-slot-common',
      slot_uncommon: '--ui-9s-slot-uncommon',
      slot_rare: '--ui-9s-slot-rare',
      slot_hero: '--ui-9s-slot-hero',
      slot_legend: '--ui-9s-slot-legend',
      button_default: '--ui-9s-btn',
      button_active: '--ui-9s-btn-active',
      button_danger: '--ui-9s-btn-danger',
      button_disabled: '--ui-9s-btn-disabled',
      gauge_track: '--ui-9s-gauge-track',
      gauge_hp: '--ui-gauge-hp',
      gauge_mp: '--ui-gauge-mp',
      gauge_exp: '--ui-gauge-exp'
    };

    let appliedCount = 0;
    for (const [key, cssVar] of Object.entries(varMap)) {
      if (urls[key]) {
        rootStyle.setProperty(cssVar, `url("${urls[key]}")`);
        appliedCount += 1;
      }
    }
    return appliedCount > 0;
  }

  function clearCache() {
    singleSurfaceCache.clear();
    dataUrlCache.clear();
    registry.clearBakedSurfaces();
  }

  return {
    registry,
    bakeAll,
    validateAllPaletteCompliance,
    getNineSliceMeta,
    drawNineSlice,
    drawPixelGauge,
    getUiIcon,
    drawUiIconToCanvas,
    exportSkinDataUrls,
    applyUiSkinCssVariables,
    clearCache
  };
}

let sharedUiAtlas = null;

export function getOrBakeUiAtlas(options = {}) {
  if (typeof options.createCanvas === 'function') {
    const custom = createUiAtlas(options);
    custom.bakeAll();
    return custom;
  }
  if (!sharedUiAtlas) {
    sharedUiAtlas = createUiAtlas();
  }
  sharedUiAtlas.bakeAll();
  return sharedUiAtlas;
}

export function getUiIcon(key) {
  return getOrBakeUiAtlas().getUiIcon(key);
}

export function drawUiIconToCanvas(canvasEl, iconKey) {
  return getOrBakeUiAtlas().drawUiIconToCanvas(canvasEl, iconKey);
}

export function mountPixelIconInElement(containerEl, iconKey, displayPx = 14) {
  if (!containerEl || typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  let cvs = containerEl.querySelector?.('canvas.ui-px-icon') || null;
  if (!cvs) {
    containerEl.textContent = '';
    cvs = document.createElement('canvas');
    cvs.className = 'ui-px-icon';
    cvs.width = ITEM_ICON_CELL_SIZE;
    cvs.height = ITEM_ICON_CELL_SIZE;
    cvs.setAttribute('aria-hidden', 'true');
    containerEl.appendChild(cvs);
  }
  const pxSize = Math.max(10, Math.round(Number(displayPx) || 14));
  cvs.style.width = `${pxSize}px`;
  cvs.style.height = `${pxSize}px`;
  drawUiIconToCanvas(cvs, iconKey);
  return cvs;
}

export function clearUiAtlasCache() {
  if (sharedUiAtlas) {
    sharedUiAtlas.clearCache();
  }
  sharedUiAtlas = null;
}

export { VALTRA_PALETTE_32 };
