/* ==========================================================================
   classSprites.js - 발트라 연대기 4대 직업 및 변신(심연의 집행자) 16비트 픽셀 스프라이트 시트
   - VALTRA_PALETTE_32 전용 팔레트 인덱스(0~32)만 사용하여 1px 다크 판타지 외곽선·명암 베이킹
   - knight(철갑기사), elf(숲의 엘프), wizard(흑마법사), dark(그림자 암살자), polymorph(심연의 집행자)
   - 각 시트별 idle(2f) / walk(4f) / attack(3f) / hurt(2f) / cast(2f) 및 상태·방향 매핑 헬퍼 제공
   ========================================================================== */

import {
  SPRITE_STANDARDS,
  VALTRA_PALETTE_ENTRIES,
  VALTRA_PALETTE_KEY_TO_INDEX
} from './palette.js';

export const PLAYER_CLASS_IDS = Object.freeze(['knight', 'elf', 'wizard', 'dark']);
export const POLYMORPH_SPRITE_ID = 'polymorph';
export const POLYMORPH_ARCHETYPE_ID = 'valtra_archon';

export const CHARACTER_SPRITE_IDS = Object.freeze([
  ...PLAYER_CLASS_IDS,
  POLYMORPH_SPRITE_ID
]);

export const CHARACTER_SPRITE_META = Object.freeze({
  knight: Object.freeze({
    id: 'knight',
    label: '철갑기사',
    frameWidth: SPRITE_STANDARDS.actorFrame.width,
    frameHeight: SPRITE_STANDARDS.actorFrame.height,
    anchorX: 16,
    anchorY: 32,
    scale: 2,
    hudOffsetY: 64,
    hpBarWidth: 40,
    shadowRx: 18,
    shadowRy: 8.5,
    weaponAuraOffsetX: 17,
    weaponAuraOffsetY: 34
  }),
  elf: Object.freeze({
    id: 'elf',
    label: '숲의 엘프',
    frameWidth: SPRITE_STANDARDS.actorFrame.width,
    frameHeight: SPRITE_STANDARDS.actorFrame.height,
    anchorX: 16,
    anchorY: 32,
    scale: 2,
    hudOffsetY: 64,
    hpBarWidth: 38,
    shadowRx: 17,
    shadowRy: 8,
    weaponAuraOffsetX: 17,
    weaponAuraOffsetY: 33
  }),
  wizard: Object.freeze({
    id: 'wizard',
    label: '흑마법사',
    frameWidth: SPRITE_STANDARDS.actorFrame.width,
    frameHeight: SPRITE_STANDARDS.actorFrame.height,
    anchorX: 16,
    anchorY: 32,
    scale: 2,
    hudOffsetY: 68,
    hpBarWidth: 38,
    shadowRx: 18,
    shadowRy: 8.5,
    weaponAuraOffsetX: 17,
    weaponAuraOffsetY: 38
  }),
  dark: Object.freeze({
    id: 'dark',
    label: '그림자 암살자',
    frameWidth: SPRITE_STANDARDS.actorFrame.width,
    frameHeight: SPRITE_STANDARDS.actorFrame.height,
    anchorX: 16,
    anchorY: 32,
    scale: 2,
    hudOffsetY: 62,
    hpBarWidth: 38,
    shadowRx: 17,
    shadowRy: 8,
    weaponAuraOffsetX: 16,
    weaponAuraOffsetY: 30
  }),
  polymorph: Object.freeze({
    id: 'polymorph',
    archetypeId: POLYMORPH_ARCHETYPE_ID,
    label: '심연의 집행자',
    frameWidth: SPRITE_STANDARDS.actorFrame.extendedWidth,
    frameHeight: SPRITE_STANDARDS.actorFrame.extendedHeight,
    anchorX: 20,
    anchorY: 44,
    scale: 2,
    hudOffsetY: 86,
    hpBarWidth: 46,
    shadowRx: 22,
    shadowRy: 10,
    weaponAuraOffsetX: 22,
    weaponAuraOffsetY: 44
  })
});

const P = VALTRA_PALETTE_KEY_TO_INDEX;

const INDEX_TO_GLYPH = (() => {
  const arr = new Array(33).fill('.');
  for (const entry of VALTRA_PALETTE_ENTRIES) {
    arr[entry.index] = entry.glyph;
  }
  return Object.freeze(arr);
})();

function createGrid(width, height) {
  return {
    width,
    height,
    rows: Array.from({ length: height }, () => new Uint8Array(width))
  };
}

function setPx(grid, x, y, paletteIdx) {
  const ix = Math.trunc(x);
  const iy = Math.trunc(y);
  if (ix < 0 || ix >= grid.width || iy < 0 || iy >= grid.height) return;
  grid.rows[iy][ix] = paletteIdx;
}

function rectPx(grid, x, y, w, h, paletteIdx) {
  const x0 = Math.trunc(x);
  const y0 = Math.trunc(y);
  const iw = Math.trunc(w);
  const ih = Math.trunc(h);
  for (let dy = 0; dy < ih; dy += 1) {
    for (let dx = 0; dx < iw; dx += 1) {
      setPx(grid, x0 + dx, y0 + dy, paletteIdx);
    }
  }
}

function linePx(grid, x0, y0, x1, y1, paletteIdx, thickness = 1) {
  let ax = Math.trunc(x0);
  let ay = Math.trunc(y0);
  const bx = Math.trunc(x1);
  const by = Math.trunc(y1);
  const dx = Math.abs(bx - ax);
  const sx = ax < bx ? 1 : -1;
  const dy = -Math.abs(by - ay);
  const sy = ay < by ? 1 : -1;
  let err = dx + dy;
  const half = Math.floor((thickness - 1) / 2);

  while (true) {
    rectPx(grid, ax - half, ay - half, thickness, thickness, paletteIdx);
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

function compositeOutlinedLayer(target, layer, outlineIdx = P.abyss_void) {
  const { width, height } = target;
  for (let y = 0; y < height; y += 1) {
    const row = layer.rows[y];
    for (let x = 0; x < width; x += 1) {
      const val = row[x];
      if (val === 0) continue;
      if (x > 0 && row[x - 1] === 0) target.rows[y][x - 1] = outlineIdx;
      if (x + 1 < width && row[x + 1] === 0) target.rows[y][x + 1] = outlineIdx;
      if (y > 0 && layer.rows[y - 1][x] === 0) target.rows[y - 1][x] = outlineIdx;
      if (y + 1 < height && layer.rows[y + 1][x] === 0) target.rows[y + 1][x] = outlineIdx;
    }
  }
  for (let y = 0; y < height; y += 1) {
    const row = layer.rows[y];
    for (let x = 0; x < width; x += 1) {
      if (row[x] !== 0) {
        target.rows[y][x] = row[x];
      }
    }
  }
}

function compositeDirectLayer(target, layer) {
  const { width, height } = target;
  for (let y = 0; y < height; y += 1) {
    const row = layer.rows[y];
    for (let x = 0; x < width; x += 1) {
      if (row[x] !== 0) {
        target.rows[y][x] = row[x];
      }
    }
  }
}

function encodeGridToGlyphRows(grid) {
  const lines = new Array(grid.height);
  for (let y = 0; y < grid.height; y += 1) {
    const row = grid.rows[y];
    let str = '';
    for (let x = 0; x < grid.width; x += 1) {
      str += INDEX_TO_GLYPH[row[x]] || '.';
    }
    lines[y] = str;
  }
  return Object.freeze(lines);
}

function computeGaitOffsets(pose, frameIndex) {
  if (pose === 'walk') {
    const cycle = [
      { legL: -2, legR: 2, bobY: -1, leanX: 1, capeSway: -2, armShift: 1 },
      { legL: -1, legR: 0, bobY: 0, leanX: 0, capeSway: -1, armShift: 0 },
      { legL: 2, legR: -2, bobY: -1, leanX: 1, capeSway: -3, armShift: -1 },
      { legL: 0, legR: -1, bobY: 0, leanX: 0, capeSway: -1, armShift: 0 }
    ];
    return cycle[frameIndex % 4];
  }
  if (pose === 'idle') {
    return frameIndex % 2 === 1
      ? { legL: 0, legR: 0, bobY: -1, leanX: 0, capeSway: -1, armShift: 0 }
      : { legL: 0, legR: 0, bobY: 0, leanX: 0, capeSway: 0, armShift: 0 };
  }
  if (pose === 'attack') {
    if (frameIndex === 0) {
      return { legL: -1, legR: 1, bobY: 0, leanX: -1, capeSway: -1, armShift: -1 };
    }
    if (frameIndex === 1) {
      return { legL: -2, legR: 2, bobY: 1, leanX: 2, capeSway: -3, armShift: 2 };
    }
    return { legL: -1, legR: 2, bobY: 0, leanX: 1, capeSway: -2, armShift: 1 };
  }
  if (pose === 'hurt') {
    return frameIndex === 0
      ? { legL: -1, legR: 1, bobY: 0, leanX: -2, capeSway: 1, armShift: -2 }
      : { legL: 0, legR: 1, bobY: 1, leanX: -1, capeSway: 0, armShift: -1 };
  }
  // cast
  return frameIndex % 2 === 1
    ? { legL: -1, legR: 1, bobY: -1, leanX: 0, capeSway: -2, armShift: 0 }
    : { legL: -1, legR: 1, bobY: 0, leanX: 0, capeSway: -1, armShift: 0 };
}

// ============================================================================
// 1. KNIGHT (철갑기사) - 32x32
// - 중갑 슬릿 투구, 청동 테두리 판금 견갑·흉갑, 진홍 망토, 금빛 문장 카이트 방패 & 강철 장검
// ============================================================================
function bakeKnightFrame(pose, frameIndex) {
  const W = 32;
  const H = 32;
  const out = createGrid(W, H);
  const g = computeGaitOffsets(pose, frameIndex);
  const cx = 14 + g.leanX;
  const footY = 30;
  const torsoY = 15 + g.bobY;
  const headY = 6 + g.bobY;

  // Layer 1: 등 뒤 진홍 망토
  const cape = createGrid(W, H);
  const capeX = cx - 6 + g.capeSway;
  rectPx(cape, capeX, torsoY + 1, 6, 12, P.blood_crimson);
  rectPx(cape, capeX + 1, torsoY + 2, 4, 9, P.blood_scarlet);
  rectPx(cape, capeX - 1, torsoY + 9, 3, 4, P.shadow_crypt);
  if (pose === 'walk' && frameIndex % 2 === 0) {
    rectPx(cape, capeX - 2, torsoY + 10, 2, 3, P.blood_crimson);
  }
  compositeOutlinedLayer(out, cape);

  // Layer 2: 판금 각반·사바톤 및 중갑 흉갑·진홍 태버드
  const body = createGrid(W, H);
  // 다리 & 강철 부츠 (y <= 30 -> 하단 외곽선 y=31)
  rectPx(body, cx - 3 + g.legL, footY - 6, 3, 4, P.stone_slate);
  rectPx(body, cx - 2 + g.legL, footY - 5, 2, 3, P.steel_iron);
  rectPx(body, cx - 3 + g.legL, footY - 2, 4, 3, P.steel_iron);
  setPx(body, cx - 1 + g.legL, footY - 2, P.steel_blade);

  rectPx(body, cx + 1 + g.legR, footY - 6, 3, 4, P.stone_slate);
  rectPx(body, cx + 2 + g.legR, footY - 5, 2, 3, P.steel_iron);
  rectPx(body, cx + 1 + g.legR, footY - 2, 4, 3, P.steel_iron);
  setPx(body, cx + 3 + g.legR, footY - 2, P.steel_blade);

  // 판금 흉갑 + 청동/황금 리벳 + 가죽 벨트 + 진홍 태버드 자락
  rectPx(body, cx - 4, torsoY, 9, 9, P.steel_iron);
  rectPx(body, cx - 3, torsoY + 1, 7, 6, P.steel_blade);
  rectPx(body, cx - 2, torsoY + 1, 4, 2, P.steel_gleam);
  // 견갑(Pauldrons) + 청동 테두리
  rectPx(body, cx - 6, torsoY, 3, 4, P.steel_blade);
  setPx(body, cx - 5, torsoY, P.steel_gleam);
  setPx(body, cx - 5, torsoY + 3, P.gold_antique);
  rectPx(body, cx + 4, torsoY, 3, 4, P.steel_blade);
  setPx(body, cx + 5, torsoY, P.steel_gleam);
  setPx(body, cx + 5, torsoY + 3, P.gold_antique);
  // 가죽 벨트 & 진홍 태버드
  rectPx(body, cx - 4, torsoY + 7, 9, 2, P.leather_dark);
  rectPx(body, cx - 1, torsoY + 7, 3, 2, P.gold_antique);
  rectPx(body, cx - 2, torsoY + 9, 5, 3, P.blood_crimson);
  rectPx(body, cx - 1, torsoY + 9, 3, 2, P.blood_scarlet);
  compositeOutlinedLayer(out, body);

  // Layer 3: 슬릿 바이저 중갑 투구
  const head = createGrid(W, H);
  rectPx(head, cx - 3, headY + 1, 7, 7, P.steel_iron);
  rectPx(head, cx - 2, headY + 1, 5, 6, P.steel_blade);
  rectPx(head, cx - 1, headY, 3, 2, P.steel_gleam);
  setPx(head, cx - 2, headY + 2, P.steel_gleam);
  // 바이저 어두운 숨구멍 슬릿 & 청동 관자놀이 장식
  rectPx(head, cx - 1, headY + 4, 5, 1, P.abyss_void);
  setPx(head, cx + 1, headY + 6, P.abyss_void);
  setPx(head, cx + 3, headY + 6, P.abyss_void);
  setPx(head, cx - 3, headY + 3, P.gold_antique);
  compositeOutlinedLayer(out, head);

  // Layer 4: 장검 & 금빛 사자 문장 카이트 방패
  const gear = createGrid(W, H);
  const fx = createGrid(W, H);

  if (pose === 'attack') {
    if (frameIndex === 0) {
      // 예비 동작: 방패를 당기고 장검을 머리 위로 치켜듦
      rectPx(gear, cx - 6, torsoY + 2, 5, 8, P.steel_blade);
      rectPx(gear, cx - 5, torsoY + 3, 3, 6, P.earth_loam);
      setPx(gear, cx - 4, torsoY + 5, P.gold_legend);

      rectPx(gear, cx + 2, headY - 1, 3, 2, P.gold_antique);
      linePx(gear, cx + 3, headY - 2, cx + 1, 1, P.steel_gleam, 2);
      setPx(fx, cx + 1, 1, P.holy_ivory);
    } else if (frameIndex === 1) {
      // 전방 참격: 수평 장검 베기 + 초승달 은백색 검기
      rectPx(gear, cx - 7, torsoY + 2, 5, 8, P.steel_iron);
      rectPx(gear, cx - 6, torsoY + 3, 3, 6, P.earth_loam);

      rectPx(gear, cx + 5, torsoY + 3, 2, 4, P.gold_antique);
      rectPx(gear, cx + 7, torsoY + 4, 11, 2, P.steel_gleam);
      rectPx(gear, cx + 7, torsoY + 6, 9, 1, P.steel_blade);

      // 검기 궤적 아크
      linePx(fx, cx + 11, torsoY - 5, cx + 16, torsoY + 1, P.holy_ivory, 1);
      linePx(fx, cx + 16, torsoY + 1, cx + 16, torsoY + 7, P.holy_ivory, 2);
      linePx(fx, cx + 15, torsoY + 7, cx + 10, torsoY + 11, P.steel_gleam, 1);
    } else {
      // 회수 동작: 하단 사선 마무리
      rectPx(gear, cx - 6, torsoY + 2, 5, 8, P.steel_blade);
      rectPx(gear, cx - 5, torsoY + 3, 3, 6, P.earth_loam);
      setPx(gear, cx - 4, torsoY + 5, P.gold_legend);

      rectPx(gear, cx + 5, torsoY + 5, 2, 3, P.gold_antique);
      linePx(gear, cx + 7, torsoY + 6, cx + 14, torsoY + 11, P.steel_blade, 2);
      linePx(fx, cx + 8, torsoY + 6, cx + 14, torsoY + 10, P.steel_gleam, 1);
    }
  } else if (pose === 'hurt') {
    // 피격 방어: 방패를 전면 얼굴 앞까지 들어 방어
    const shX = cx - 2;
    rectPx(gear, shX, torsoY - 1, 6, 9, P.steel_gleam);
    rectPx(gear, shX + 1, torsoY, 4, 7, P.earth_loam);
    rectPx(gear, shX + 2, torsoY + 2, 2, 3, P.gold_legend);
    linePx(gear, cx + 5, torsoY + 5, cx + 9, torsoY - 2, P.steel_blade, 2);
    if (frameIndex === 0) {
      setPx(fx, shX + 5, torsoY, P.holy_ivory);
      setPx(fx, shX + 6, torsoY - 1, P.gold_legend);
    }
  } else if (pose === 'cast') {
    // 성스러운 검기 영창
    rectPx(gear, cx - 6, torsoY + 2, 5, 8, P.steel_blade);
    rectPx(gear, cx - 5, torsoY + 3, 3, 6, P.earth_loam);
    setPx(gear, cx - 4, torsoY + 5, P.gold_legend);

    rectPx(gear, cx + 4, torsoY + 2, 4, 2, P.gold_legend);
    rectPx(gear, cx + 5, headY - 4, 2, 14, P.steel_gleam);
    setPx(fx, cx + 5, headY - 5, P.holy_ivory);
    if (frameIndex % 2 === 1) {
      setPx(fx, cx + 3, headY - 2, P.gold_legend);
      setPx(fx, cx + 8, headY, P.holy_ivory);
    }
  } else {
    // idle / walk 평시 무장
    const shX = cx - 6;
    const shY = torsoY + 1 + (g.armShift < 0 ? 1 : 0);
    rectPx(gear, shX, shY, 6, 9, P.steel_blade);
    rectPx(gear, shX + 1, shY + 1, 4, 7, P.earth_loam);
    setPx(gear, shX + 2, shY + 2, P.gold_legend);
    rectPx(gear, shX + 2, shY + 3, 2, 3, P.gold_antique);
    setPx(gear, shX + 3, shY + 3, P.gold_legend);

    const swY = torsoY + 4 + g.armShift;
    rectPx(gear, cx + 4, swY, 4, 2, P.gold_antique);
    linePx(gear, cx + 6, swY - 1, cx + 11, swY - 10, P.steel_blade, 2);
    linePx(fx, cx + 6, swY - 2, cx + 11, swY - 10, P.steel_gleam, 1);
    if (pose === 'idle' && frameIndex === 1) {
      setPx(fx, cx + 11, swY - 10, P.holy_ivory);
    }
  }

  compositeOutlinedLayer(out, gear);
  compositeDirectLayer(out, fx);
  return encodeGridToGlyphRows(out);
}

// ============================================================================
// 2. ELF (숲의 엘프) - 32x32
// - 금발 장발·뾰족 귀, 짙은 숲 녹색 후드 망토·튜닉, 가죽 경갑·화살통, 만곡 장궁 & 금빛 시위
// ============================================================================
function bakeElfFrame(pose, frameIndex) {
  const W = 32;
  const H = 32;
  const out = createGrid(W, H);
  const g = computeGaitOffsets(pose, frameIndex);
  const cx = 14 + g.leanX;
  const footY = 30;
  const torsoY = 15 + g.bobY;
  const headY = 6 + g.bobY;

  // Layer 1: 등 뒤 화살통 & 짙은 숲 녹색 망토
  const back = createGrid(W, H);
  const capeX = cx - 6 + g.capeSway;
  rectPx(back, capeX, torsoY + 1, 6, 11, P.flora_deep_moss);
  rectPx(back, capeX + 1, torsoY + 2, 4, 8, P.flora_pine);
  setPx(back, capeX + 2, torsoY + 4, P.flora_fern);
  // 어깨 너머 화살통 & 깃털
  rectPx(back, cx - 5, torsoY - 3, 3, 5, P.leather_dark);
  setPx(back, cx - 6, torsoY - 4, P.bone_parchment);
  setPx(back, cx - 4, torsoY - 4, P.bone_parchment);
  compositeOutlinedLayer(out, back);

  // Layer 2: 가죽 레인저 부츠·경갑 & 숲 녹색 튜닉
  const body = createGrid(W, H);
  rectPx(body, cx - 3 + g.legL, footY - 6, 2, 4, P.earth_loam);
  rectPx(body, cx - 3 + g.legL, footY - 3, 3, 4, P.leather_dark);
  setPx(body, cx - 2 + g.legL, footY - 2, P.leather_saddle);

  rectPx(body, cx + 1 + g.legR, footY - 6, 2, 4, P.earth_loam);
  rectPx(body, cx + 1 + g.legR, footY - 3, 3, 4, P.leather_dark);
  setPx(body, cx + 2 + g.legR, footY - 2, P.leather_saddle);

  // 숲 녹색 튜닉 스커트 + 가죽 흉갑
  rectPx(body, cx - 3, torsoY + 7, 7, 4, P.flora_pine);
  rectPx(body, cx - 2, torsoY + 8, 5, 2, P.flora_fern);
  rectPx(body, cx - 3, torsoY, 7, 7, P.leather_saddle);
  rectPx(body, cx - 2, torsoY + 1, 5, 5, P.leather_tan);
  // 녹색 어깨 망토 칼라 & 금장 벨트
  rectPx(body, cx - 4, torsoY, 9, 2, P.flora_pine);
  rectPx(body, cx - 3, torsoY, 7, 1, P.flora_fern);
  rectPx(body, cx - 3, torsoY + 6, 7, 1, P.leather_dark);
  setPx(body, cx, torsoY + 6, P.gold_legend);
  compositeOutlinedLayer(out, body);

  // Layer 3: 금발 머리카락·엘프 귀·얼굴
  const head = createGrid(W, H);
  // 뒤로 흐르는 금발
  rectPx(head, cx - 4, headY + 1, 4, 7, P.gold_antique);
  rectPx(head, cx - 3, headY, 6, 3, P.gold_legend);
  setPx(head, cx - 1, headY, P.holy_ivory);
  // 얼굴 & 뾰족 귀
  rectPx(head, cx - 1, headY + 2, 5, 5, P.skin_warm);
  rectPx(head, cx - 1, headY + 6, 4, 1, P.skin_dusk);
  setPx(head, cx - 2, headY + 4, P.skin_warm); // 엘프 귀
  setPx(head, cx + 2, headY + 4, P.abyss_void); // 눈
  // 공격 집중 시 녹색 후드 테두리 포인트
  rectPx(head, cx - 3, headY + 1, 3, 1, P.flora_fern);
  compositeOutlinedLayer(out, head);

  // Layer 4: 리커브 장궁 & 금빛 활시위·화살
  const gear = createGrid(W, H);
  const fx = createGrid(W, H);

  if (pose === 'attack') {
    if (frameIndex === 0) {
      // 시위 당김(예비)
      linePx(gear, cx + 6, torsoY - 5, cx + 8, torsoY + 1, P.leather_tan, 1);
      linePx(gear, cx + 8, torsoY + 1, cx + 6, torsoY + 8, P.leather_tan, 1);
      setPx(gear, cx + 5, torsoY - 6, P.gold_antique);
      setPx(gear, cx + 5, torsoY + 9, P.gold_antique);
      // 당겨진 금빛 활시위 + 메겨진 화살
      linePx(fx, cx + 5, torsoY - 5, cx + 1, torsoY + 2, P.gold_legend, 1);
      linePx(fx, cx + 1, torsoY + 2, cx + 5, torsoY + 8, P.gold_legend, 1);
      linePx(gear, cx + 1, torsoY + 2, cx + 10, torsoY + 2, P.earth_ochre, 1);
      rectPx(fx, cx + 10, torsoY + 1, 2, 3, P.steel_gleam);
    } else if (frameIndex === 1) {
      // 화살 발사 순간 + 금빛·취록 바람 궤적
      linePx(gear, cx + 6, torsoY - 5, cx + 9, torsoY + 1, P.leather_tan, 1);
      linePx(gear, cx + 9, torsoY + 1, cx + 6, torsoY + 8, P.leather_tan, 1);
      linePx(fx, cx + 6, torsoY - 4, cx + 6, torsoY + 7, P.holy_ivory, 1);
      // 발사 섬광 궤적
      linePx(fx, cx + 8, torsoY + 1, cx + 15, torsoY + 1, P.holy_ivory, 1);
      linePx(fx, cx + 9, torsoY + 2, cx + 14, torsoY + 2, P.venom_emerald, 1);
      setPx(fx, cx + 15, torsoY, P.gold_legend);
      setPx(fx, cx + 15, torsoY + 2, P.gold_legend);
    } else {
      // 사격 후 회수 자세
      linePx(gear, cx + 5, torsoY - 3, cx + 8, torsoY + 2, P.leather_saddle, 1);
      linePx(gear, cx + 8, torsoY + 2, cx + 5, torsoY + 9, P.leather_saddle, 1);
      linePx(fx, cx + 5, torsoY - 2, cx + 5, torsoY + 8, P.gold_antique, 1);
    }
  } else if (pose === 'hurt') {
    // 피격 반동: 활을 가슴 앞에 비스듬히 들어 방어
    linePx(gear, cx + 2, torsoY - 3, cx + 6, torsoY + 7, P.leather_tan, 2);
    if (frameIndex === 0) {
      setPx(fx, cx + 5, torsoY, P.holy_ivory);
    }
  } else if (pose === 'cast') {
    // 바람의 정령술·삼중 화살 영창
    linePx(gear, cx + 5, headY - 2, cx + 8, torsoY + 2, P.leather_tan, 1);
    linePx(gear, cx + 8, torsoY + 2, cx + 5, torsoY + 7, P.leather_tan, 1);
    linePx(fx, cx + 5, headY - 1, cx + 5, torsoY + 6, P.gold_legend, 1);
    setPx(fx, cx + 8, headY, P.venom_emerald);
    setPx(fx, cx + 9, torsoY - 1, P.holy_ivory);
    if (frameIndex % 2 === 1) {
      setPx(fx, cx + 7, headY - 3, P.holy_ivory);
    }
  } else {
    // idle / walk 평시 장궁 휴대
    const bowY = torsoY - 3 + g.armShift;
    linePx(gear, cx + 5, bowY, cx + 8, bowY + 5, P.leather_tan, 1);
    linePx(gear, cx + 8, bowY + 5, cx + 5, bowY + 11, P.leather_saddle, 1);
    setPx(gear, cx + 4, bowY - 1, P.gold_antique);
    setPx(gear, cx + 4, bowY + 11, P.gold_antique);
    linePx(fx, cx + 4, bowY, cx + 4, bowY + 10, P.gold_legend, 1);
    if (pose === 'idle' && frameIndex === 1) {
      setPx(fx, cx + 4, bowY + 5, P.holy_ivory);
    }
  }

  compositeOutlinedLayer(out, gear);
  compositeDirectLayer(out, fx);
  return encodeGridToGlyphRows(out);
}

// ============================================================================
// 3. WIZARD (흑마법사) - 32x32
// - 심연 감청·자색 후드 로브, 칠흑 그림자 얼굴과 비전 안광, 마도서 벨트, 보주 지팡이
// ============================================================================
function bakeWizardFrame(pose, frameIndex) {
  const W = 32;
  const H = 32;
  const out = createGrid(W, H);
  const g = computeGaitOffsets(pose, frameIndex);
  const cx = 14 + g.leanX;
  const footY = 30;
  const torsoY = 15 + g.bobY;
  const headY = 5 + g.bobY;

  // Layer 1: 등 뒤 찢어진 비전 로브 망토 자락
  const back = createGrid(W, H);
  const capeX = cx - 6 + g.capeSway;
  rectPx(back, capeX, torsoY + 1, 6, 13, P.shadow_crypt);
  rectPx(back, capeX + 1, torsoY + 2, 4, 10, P.cloth_indigo);
  setPx(back, capeX, torsoY + 13, P.arcane_violet);
  compositeOutlinedLayer(out, back);

  // Layer 2: 장식 비전 로브 & 허리 마도서(Grimoire)
  const body = createGrid(W, H);
  // 로브 하단 신발 끝
  rectPx(body, cx - 3 + g.legL, footY - 1, 3, 2, P.shadow_umbral);
  rectPx(body, cx + 1 + g.legR, footY - 1, 3, 2, P.shadow_umbral);

  // 층진 다크 로브 몸체
  rectPx(body, cx - 4, torsoY, 9, 14, P.shadow_crypt);
  rectPx(body, cx - 3, torsoY + 1, 7, 12, P.cloth_indigo);
  // 전면 비전 룬 스톨(자색 세로 띠) & 보주 브로치
  rectPx(body, cx - 1, torsoY + 1, 3, 12, P.shadow_crypt);
  linePx(body, cx, torsoY + 2, cx, torsoY + 12, P.arcane_violet, 1);
  // 벨트 & 허리 마도서
  rectPx(body, cx - 4, torsoY + 6, 9, 2, P.leather_dark);
  setPx(body, cx, torsoY + 6, P.gold_antique);
  rectPx(body, cx - 4, torsoY + 7, 3, 4, P.leather_saddle);
  rectPx(body, cx - 3, torsoY + 8, 2, 2, P.bone_parchment);
  compositeOutlinedLayer(out, body);

  // Layer 3: 뾰족한 심연 후드 & 칠흑 얼굴 + 발광하는 자색 안광
  const head = createGrid(W, H);
  rectPx(head, cx - 4, headY + 2, 8, 8, P.cloth_indigo);
  rectPx(head, cx - 3, headY, 5, 3, P.cloth_indigo);
  rectPx(head, cx - 4, headY - 1, 3, 2, P.shadow_crypt); // 뒤로 꺾인 고깔 끝
  rectPx(head, cx - 2, headY + 3, 5, 6, P.abyss_void); // 심연 얼굴 그림자
  linePx(head, cx - 3, headY + 2, cx + 3, headY + 2, P.arcane_violet, 1);
  compositeOutlinedLayer(out, head);

  // Layer 4: 고목 보주 지팡이 & 비전 마력 구체
  const gear = createGrid(W, H);
  const fx = createGrid(W, H);

  // 후드 속 비전 안광
  setPx(fx, cx, headY + 5, P.arcane_violet);
  setPx(fx, cx + 2, headY + 5, P.holy_ivory);
  setPx(fx, cx, torsoY + 1, P.arcane_violet); // 가슴 보주 브로치 광택

  if (pose === 'attack') {
    if (frameIndex === 0) {
      // 예비 영창: 지팡이를 당겨 보주에 마력 응축
      linePx(gear, cx + 5, headY + 1, cx + 4, footY - 1, P.earth_loam, 2);
      rectPx(gear, cx + 4, headY - 2, 4, 3, P.earth_ochre);
      rectPx(fx, cx + 5, headY - 2, 3, 3, P.arcane_violet);
      setPx(fx, cx + 6, headY - 1, P.holy_ivory);
    } else if (frameIndex === 1) {
      // 전방 시전 스윙: 지팡이와 왼손을 뻗어 비전·화염 마력구 방출
      rectPx(gear, cx + 4, torsoY + 2, 4, 2, P.cloth_indigo);
      linePx(gear, cx + 6, headY + 2, cx + 8, footY - 2, P.earth_ochre, 2);
      rectPx(fx, cx + 6, headY - 1, 3, 3, P.arcane_violet);
      setPx(fx, cx + 7, headY, P.holy_ivory);

      // 전방 비전 마력 구체 폭발
      rectPx(fx, cx + 11, torsoY, 5, 5, P.arcane_violet);
      rectPx(fx, cx + 12, torsoY + 1, 3, 3, P.holy_ivory);
      setPx(fx, cx + 10, torsoY - 2, P.flame_amber);
      setPx(fx, cx + 15, torsoY + 5, P.arcane_azure);
    } else {
      // 회수: 시전 잔광과 함께 지팡이 복귀
      linePx(gear, cx + 6, headY + 3, cx + 6, footY - 1, P.earth_loam, 2);
      rectPx(fx, cx + 5, headY, 3, 3, P.arcane_violet);
      setPx(fx, cx + 11, torsoY + 2, P.arcane_violet);
    }
  } else if (pose === 'hurt') {
    // 피격 반동: 지팡이를 사선으로 짚고 비전 보호막 스파크
    linePx(gear, cx + 4, headY + 2, cx + 7, footY - 1, P.earth_loam, 2);
    rectPx(fx, cx + 3, headY, 3, 2, P.arcane_violet);
    if (frameIndex === 0) {
      setPx(fx, cx + 2, headY + 5, P.flame_amber);
      setPx(fx, cx + 5, torsoY + 1, P.holy_ivory);
    }
  } else if (pose === 'cast') {
    // 대마법(유성/폭염) 고위 영창
    linePx(gear, cx + 6, headY - 2, cx + 6, footY - 2, P.earth_ochre, 2);
    rectPx(fx, cx + 5, headY - 4, 4, 4, P.arcane_violet);
    rectPx(fx, cx + 6, headY - 3, 2, 2, P.holy_ivory);
    setPx(fx, cx + 3, headY - 3, P.flame_amber);
    if (frameIndex % 2 === 1) {
      setPx(fx, cx + 10, headY - 2, P.holy_ivory);
      setPx(fx, cx + 4, headY - 5, P.arcane_azure);
    }
  } else {
    // idle / walk 평시 보주 지팡이
    const stX = cx + 6;
    const stLift = pose === 'idle' && frameIndex === 1 ? -1 : 0;
    linePx(gear, stX, headY + 2 + stLift, stX, footY - 1, P.earth_loam, 2);
    linePx(gear, stX, headY + 3 + stLift, stX, torsoY + 5, P.earth_ochre, 1);
    rectPx(gear, stX - 1, headY + stLift, 3, 2, P.earth_ochre);
    rectPx(fx, stX - 1, headY - 2 + stLift, 3, 3, P.arcane_violet);
    setPx(fx, stX, headY - 1 + stLift, P.holy_ivory);
    if (frameIndex % 2 === 0) {
      setPx(fx, stX - 2, headY - 3 + stLift, P.arcane_violet);
    } else {
      setPx(fx, stX + 2, headY - 2 + stLift, P.arcane_azure);
    }
  }

  compositeOutlinedLayer(out, gear);
  compositeDirectLayer(out, fx);
  return encodeGridToGlyphRows(out);
}

// ============================================================================
// 4. DARK (그림자 암살자) - 32x32
// - 칠흑·암적색 테두리 후드와 암행 복면, 은백색 앞머리, 단망토, 혈흔 서린 은빛 쌍단검
// ============================================================================
function bakeDarkFrame(pose, frameIndex) {
  const W = 32;
  const H = 32;
  const out = createGrid(W, H);
  const g = computeGaitOffsets(pose, frameIndex);
  const cx = 14 + g.leanX + (pose === 'walk' ? 1 : 0);
  const footY = 30;
  const torsoY = 16 + g.bobY;
  const headY = 7 + g.bobY;

  // Layer 1: 흩날리는 칠흑 단망토(머플러) & 왼손 역수 단검
  const back = createGrid(W, H);
  const scarfX = cx - 7 + g.capeSway;
  rectPx(back, scarfX, torsoY, 7, 4, P.shadow_obsidian);
  rectPx(back, scarfX - 1, torsoY + 2, 5, 3, P.stone_slate);
  setPx(back, scarfX, torsoY + 1, P.blood_crimson);
  if (pose !== 'attack' && pose !== 'hurt') {
    // 등 뒤 역수로 쥔 보조 곡검
    linePx(back, cx - 4, torsoY + 6, cx - 9, torsoY + 9, P.steel_blade, 1);
    setPx(back, cx - 9, torsoY + 9, P.steel_gleam);
  }
  compositeOutlinedLayer(out, back);

  // Layer 2: 암행 경갑·가죽 각반 & 암적색 X자 하네스
  const body = createGrid(W, H);
  rectPx(body, cx - 3 + g.legL, footY - 6, 2, 4, P.shadow_umbral);
  rectPx(body, cx - 3 + g.legL, footY - 2, 3, 3, P.shadow_obsidian);
  setPx(body, cx - 2 + g.legL, footY - 3, P.blood_crimson);

  rectPx(body, cx + 1 + g.legR, footY - 6, 2, 4, P.shadow_umbral);
  rectPx(body, cx + 1 + g.legR, footY - 2, 3, 3, P.shadow_obsidian);
  setPx(body, cx + 2 + g.legR, footY - 3, P.blood_crimson);

  // 흑요석 가죽 갑주 + 진홍 교차 벨트
  rectPx(body, cx - 3, torsoY, 7, 8, P.shadow_obsidian);
  rectPx(body, cx - 2, torsoY + 1, 5, 6, P.stone_slate);
  linePx(body, cx - 2, torsoY + 1, cx + 2, torsoY + 5, P.blood_crimson, 1);
  linePx(body, cx + 2, torsoY + 1, cx - 2, torsoY + 5, P.blood_scarlet, 1);
  rectPx(body, cx - 3, torsoY + 6, 7, 2, P.leather_dark);
  setPx(body, cx, torsoY + 6, P.steel_blade);
  compositeOutlinedLayer(out, body);

  // Layer 3: 암적색 라인 후드·복면 & 은백색 머리카락 한 줄기
  const head = createGrid(W, H);
  rectPx(head, cx - 3, headY, 7, 8, P.shadow_obsidian);
  rectPx(head, cx - 2, headY, 5, 3, P.stone_slate);
  linePx(head, cx - 2, headY, cx + 3, headY + 1, P.blood_crimson, 1); // 후드 붉은 테두리
  // 은백발 앞머리 & 암행 마스크
  linePx(head, cx + 1, headY + 2, cx + 3, headY + 4, P.steel_gleam, 1);
  setPx(head, cx, headY + 3, P.skin_warm);
  rectPx(head, cx - 1, headY + 5, 5, 3, P.abyss_void); // 검은 복면
  compositeOutlinedLayer(out, head);

  // Layer 4: 쌍수 곡형 은빛 단검 & 선홍 참격 궤적
  const gear = createGrid(W, H);
  const fx = createGrid(W, H);
  setPx(fx, cx + 2, headY + 4, P.blood_scarlet); // 예리한 암살자 눈빛

  if (pose === 'attack') {
    if (frameIndex === 0) {
      // 예비 도약: 쌍단검을 양옆 뒤로 교차 응축
      linePx(gear, cx - 2, torsoY + 3, cx - 8, torsoY - 1, P.steel_gleam, 1);
      linePx(gear, cx + 3, torsoY + 4, cx + 8, torsoY + 1, P.steel_gleam, 1);
      setPx(fx, cx + 8, torsoY + 1, P.blood_scarlet);
    } else if (frameIndex === 1) {
      // 쌍검 교차 베기 + 선홍·은빛 초승달 궤적!
      linePx(gear, cx + 4, torsoY + 2, cx + 12, torsoY - 1, P.steel_gleam, 2);
      linePx(gear, cx + 4, torsoY + 5, cx + 11, torsoY + 7, P.steel_blade, 2);

      // 선홍빛 + 백은색 초승달 크로스 궤적
      linePx(fx, cx + 9, torsoY - 5, cx + 15, torsoY + 1, P.blood_scarlet, 2);
      linePx(fx, cx + 15, torsoY + 1, cx + 10, torsoY + 9, P.blood_crimson, 2);
      linePx(fx, cx + 11, torsoY - 3, cx + 16, torsoY + 2, P.holy_ivory, 1);
      linePx(fx, cx + 15, torsoY + 2, cx + 11, torsoY + 7, P.steel_gleam, 1);
    } else {
      // 회수 동작
      linePx(gear, cx + 4, torsoY + 4, cx + 11, torsoY + 6, P.steel_gleam, 1);
      linePx(gear, cx - 3, torsoY + 4, cx - 8, torsoY + 7, P.steel_blade, 1);
      setPx(fx, cx + 11, torsoY + 6, P.blood_scarlet);
    }
  } else if (pose === 'hurt') {
    // 피격 반동: 쌍검 X자 교차 가드
    linePx(gear, cx + 2, torsoY - 1, cx + 7, torsoY + 6, P.steel_gleam, 1);
    linePx(gear, cx + 2, torsoY + 6, cx + 7, torsoY - 1, P.steel_blade, 1);
    if (frameIndex === 0) {
      setPx(fx, cx + 5, torsoY + 2, P.holy_ivory);
    }
  } else if (pose === 'cast') {
    // 그림자 송곳니 비술: 자색·선홍 오라를 두른 쌍검 교차
    linePx(gear, cx + 3, torsoY - 2, cx + 9, torsoY + 5, P.steel_gleam, 1);
    linePx(gear, cx + 3, torsoY + 5, cx + 9, torsoY - 2, P.steel_gleam, 1);
    setPx(fx, cx + 6, torsoY + 1, P.arcane_violet);
    setPx(fx, cx + 9, torsoY - 2, P.blood_scarlet);
    if (frameIndex % 2 === 1) {
      setPx(fx, cx + 6, torsoY - 3, P.holy_ivory);
    }
  } else {
    // idle / walk 평시 전방 곡검 + 혈흔 날 끝
    const dgY = torsoY + 4 + g.armShift;
    rectPx(gear, cx + 3, dgY, 2, 2, P.leather_tan);
    linePx(gear, cx + 5, dgY + 1, cx + 11, dgY - 2, P.steel_gleam, 1);
    linePx(gear, cx + 6, dgY + 2, cx + 10, dgY, P.steel_blade, 1);
    setPx(fx, cx + 9, dgY - 1, P.blood_scarlet);
    if (pose === 'idle' && frameIndex === 1) {
      setPx(fx, cx + 11, dgY - 2, P.holy_ivory);
    }
  }

  compositeOutlinedLayer(out, gear);
  compositeDirectLayer(out, fx);
  return encodeGridToGlyphRows(out);
}

// ============================================================================
// 5. POLYMORPH (심연의 집행자 valtra_archon) - 40x44 확장 정예 규격
// - 황금 뿔 왕관 흑철 대투구, 금빛·비전 안광, 룬 흉갑·거대 견갑, 집행자의 룬 대검 & 검기
// ============================================================================
function bakePolymorphFrame(pose, frameIndex) {
  const W = 40;
  const H = 44;
  const out = createGrid(W, H);
  const g = computeGaitOffsets(pose, frameIndex);
  const cx = 18 + g.leanX;
  const footY = 42;
  const torsoY = 20 + g.bobY;
  const headY = 10 + g.bobY;

  // Layer 1: 위압감 있는 심야 감청·심홍 이중 전투 망토
  const cape = createGrid(W, H);
  const capeX = cx - 9 + g.capeSway;
  rectPx(cape, capeX, torsoY + 1, 9, 17, P.shadow_crypt);
  rectPx(cape, capeX + 1, torsoY + 2, 7, 14, P.cloth_indigo);
  rectPx(cape, capeX + 2, torsoY + 13, 5, 4, P.blood_crimson);
  linePx(cape, capeX, torsoY + 17, capeX + 7, torsoY + 17, P.gold_antique, 1);
  compositeOutlinedLayer(out, cape);

  // Layer 2: 중장 흑철 각반·황금 무릎 보호대 & 비전 코어 판금 갑주
  const body = createGrid(W, H);
  rectPx(body, cx - 4 + g.legL, footY - 8, 4, 6, P.stone_slate);
  rectPx(body, cx - 4 + g.legL, footY - 3, 5, 4, P.shadow_obsidian);
  rectPx(body, cx - 3 + g.legL, footY - 8, 2, 2, P.gold_antique);

  rectPx(body, cx + 1 + g.legR, footY - 8, 4, 6, P.stone_slate);
  rectPx(body, cx + 1 + g.legR, footY - 3, 5, 4, P.shadow_obsidian);
  rectPx(body, cx + 2 + g.legR, footY - 8, 2, 2, P.gold_antique);

  // 거대 흑철 흉갑 + 황금 테두리 + 거대 가시 견갑
  rectPx(body, cx - 6, torsoY, 13, 12, P.shadow_obsidian);
  rectPx(body, cx - 5, torsoY + 1, 11, 9, P.stone_slate);
  rectPx(body, cx - 3, torsoY + 2, 7, 5, P.steel_iron);
  // 양쪽 거대 황금 가시 견갑
  rectPx(body, cx - 9, torsoY - 1, 4, 6, P.stone_slate);
  rectPx(body, cx - 8, torsoY - 1, 3, 2, P.steel_blade);
  linePx(body, cx - 9, torsoY + 4, cx - 6, torsoY + 4, P.gold_legend, 1);
  setPx(body, cx - 9, torsoY - 2, P.gold_legend);

  rectPx(body, cx + 6, torsoY - 1, 4, 6, P.stone_slate);
  rectPx(body, cx + 6, torsoY - 1, 3, 2, P.steel_blade);
  linePx(body, cx + 6, torsoY + 4, cx + 9, torsoY + 4, P.gold_legend, 1);
  setPx(body, cx + 9, torsoY - 2, P.gold_legend);

  // 황금 허리띠 & 전장 스커트
  rectPx(body, cx - 6, torsoY + 10, 13, 2, P.gold_antique);
  rectPx(body, cx - 2, torsoY + 10, 5, 2, P.gold_legend);
  rectPx(body, cx - 3, torsoY + 12, 7, 4, P.blood_crimson);
  compositeOutlinedLayer(out, body);

  // Layer 3: 황금 뿔 왕관 대투구 (Valtra Archon Greathelm)
  const head = createGrid(W, H);
  rectPx(head, cx - 4, headY + 1, 9, 9, P.shadow_obsidian);
  rectPx(head, cx - 3, headY + 2, 7, 7, P.abyss_void);
  // 황금 왕관 테두리 & 좌우 승천하는 뿔
  rectPx(head, cx - 5, headY, 11, 2, P.gold_antique);
  rectPx(head, cx - 3, headY, 7, 1, P.gold_legend);
  linePx(head, cx - 5, headY, cx - 7, headY - 3, P.gold_legend, 1);
  linePx(head, cx + 5, headY, cx + 7, headY - 3, P.gold_legend, 1);
  setPx(head, cx, headY - 2, P.gold_legend);
  setPx(head, cx, headY - 1, P.holy_ivory);
  compositeOutlinedLayer(out, head);

  // Layer 4: 집행자의 룬 대검 & 황금·비전 검기
  const gear = createGrid(W, H);
  const fx = createGrid(W, H);

  // 투구 속 금빛·비전 이중 안광 & 흉갑 코어
  setPx(fx, cx - 1, headY + 5, P.arcane_violet);
  setPx(fx, cx, headY + 5, P.gold_legend);
  setPx(fx, cx + 2, headY + 5, P.holy_ivory);
  setPx(fx, cx + 3, headY + 5, P.gold_legend);
  rectPx(fx, cx - 1, torsoY + 3, 3, 3, P.arcane_violet);
  setPx(fx, cx, torsoY + 4, P.holy_ivory);

  if (pose === 'attack') {
    if (frameIndex === 0) {
      // 예비 거상: 왕관 위로 솟구친 거대 룬 대검
      rectPx(gear, cx + 3, headY, 5, 2, P.gold_legend);
      rectPx(gear, cx + 4, 2, 3, headY - 2, P.steel_gleam);
      linePx(fx, cx + 5, 3, cx + 5, headY - 3, P.arcane_violet, 1);
      setPx(fx, cx + 5, 1, P.holy_ivory);
    } else if (frameIndex === 1) {
      // 집행의 일격: 전방 광폭 대검 참격 + 황금·비전 이중 검기 파동!
      rectPx(gear, cx + 6, torsoY + 3, 3, 6, P.gold_legend);
      rectPx(gear, cx + 9, torsoY + 4, 10, 4, P.steel_gleam);
      linePx(fx, cx + 10, torsoY + 5, cx + 18, torsoY + 5, P.gold_legend, 1);

      // 이중 초승달 검기 아크 (x <= 39)
      linePx(fx, cx + 12, torsoY - 8, cx + 17, torsoY - 1, P.arcane_violet, 2);
      linePx(fx, cx + 17, torsoY - 1, cx + 17, torsoY + 10, P.arcane_violet, 2);
      linePx(fx, cx + 16, torsoY + 10, cx + 11, torsoY + 16, P.arcane_violet, 2);

      linePx(fx, cx + 13, torsoY - 6, cx + 19, torsoY, P.gold_legend, 1);
      linePx(fx, cx + 19, torsoY, cx + 19, torsoY + 9, P.holy_ivory, 1);
      linePx(fx, cx + 18, torsoY + 9, cx + 12, torsoY + 14, P.gold_legend, 1);
    } else {
      // 회수: 대지를 가른 뒤의 묵직한 마무리
      rectPx(gear, cx + 6, torsoY + 6, 3, 4, P.gold_antique);
      linePx(gear, cx + 9, torsoY + 8, cx + 19, torsoY + 14, P.steel_blade, 3);
      linePx(fx, cx + 10, torsoY + 8, cx + 18, torsoY + 13, P.gold_legend, 1);
    }
  } else if (pose === 'hurt') {
    // 피격 방어: 룬 대검의 넓은 검신으로 전면 방어
    rectPx(gear, cx + 4, torsoY - 3, 3, 14, P.steel_gleam);
    rectPx(gear, cx + 3, torsoY + 9, 5, 2, P.gold_legend);
    if (frameIndex === 0) {
      setPx(fx, cx + 7, torsoY + 1, P.holy_ivory);
      setPx(fx, cx + 8, torsoY - 1, P.gold_legend);
    }
  } else if (pose === 'cast') {
    // 심연의 각성 영창: 대검을 수직으로 들어올려 비전·황금 번개 방출
    rectPx(gear, cx + 5, torsoY + 3, 5, 2, P.gold_legend);
    rectPx(gear, cx + 6, 3, 3, torsoY, P.steel_gleam);
    linePx(fx, cx + 7, 4, cx + 7, torsoY - 1, P.gold_legend, 1);
    setPx(fx, cx + 7, 2, P.holy_ivory);
    setPx(fx, cx + 4, 7, P.arcane_violet);
    if (frameIndex % 2 === 1) {
      setPx(fx, cx + 10, 6, P.holy_ivory);
      setPx(fx, cx + 4, 12, P.gold_legend);
    }
  } else {
    // idle / walk 평시 거대 룬 대검 휴대
    const swY = torsoY + 6 + g.armShift;
    rectPx(gear, cx + 6, swY, 5, 2, P.gold_legend);
    linePx(gear, cx + 8, swY - 1, cx + 15, swY - 15, P.steel_blade, 3);
    linePx(fx, cx + 8, swY - 2, cx + 15, swY - 15, P.steel_gleam, 1);
    linePx(fx, cx + 9, swY - 2, cx + 13, swY - 10, P.arcane_violet, 1);
    if (frameIndex % 2 === 1) {
      setPx(fx, cx + 15, swY - 15, P.holy_ivory);
      setPx(fx, cx + 11, swY - 6, P.gold_legend);
    }
  }

  compositeOutlinedLayer(out, gear);
  compositeDirectLayer(out, fx);
  return encodeGridToGlyphRows(out);
}

function buildCharacterSheetDefinition(meta, frameBuilder) {
  return Object.freeze({
    frameWidth: meta.frameWidth,
    frameHeight: meta.frameHeight,
    anchorX: meta.anchorX,
    anchorY: meta.anchorY,
    scale: meta.scale,
    mirrorLeft: true,
    states: Object.freeze({
      idle: Object.freeze([frameBuilder('idle', 0), frameBuilder('idle', 1)]),
      walk: Object.freeze([
        frameBuilder('walk', 0),
        frameBuilder('walk', 1),
        frameBuilder('walk', 2),
        frameBuilder('walk', 3)
      ]),
      attack: Object.freeze([
        frameBuilder('attack', 0),
        frameBuilder('attack', 1),
        frameBuilder('attack', 2)
      ]),
      hurt: Object.freeze([frameBuilder('hurt', 0), frameBuilder('hurt', 1)]),
      cast: Object.freeze([frameBuilder('cast', 0), frameBuilder('cast', 1)])
    })
  });
}

export const CLASS_SPRITE_DEFS = Object.freeze({
  knight: buildCharacterSheetDefinition(CHARACTER_SPRITE_META.knight, bakeKnightFrame),
  elf: buildCharacterSheetDefinition(CHARACTER_SPRITE_META.elf, bakeElfFrame),
  wizard: buildCharacterSheetDefinition(CHARACTER_SPRITE_META.wizard, bakeWizardFrame),
  dark: buildCharacterSheetDefinition(CHARACTER_SPRITE_META.dark, bakeDarkFrame),
  polymorph: buildCharacterSheetDefinition(CHARACTER_SPRITE_META.polymorph, bakePolymorphFrame)
});

export function registerClassSprites(registry) {
  for (const [spriteId, def] of Object.entries(CLASS_SPRITE_DEFS)) {
    registry.registerSpriteSheet(spriteId, def);
  }
  return CHARACTER_SPRITE_IDS;
}

export function isPolymorphBuffActive(player) {
  if (!player || typeof player !== 'object') return false;
  if (player.polymorph && typeof player.polymorph === 'object') {
    return Boolean(player.polymorph.activeId && Number(player.polymorph.remainSec) > 0);
  }
  return Boolean(player.polyId);
}

export function resolveCharacterSheetId(player, registry = null) {
  if (!player || typeof player !== 'object') return null;

  if (typeof player.atlasSpriteId === 'string' && player.atlasSpriteId.trim()) {
    const customId = player.atlasSpriteId.trim();
    return !registry || registry.hasSpriteSheet(customId) ? customId : null;
  }

  if (isPolymorphBuffActive(player)) {
    return !registry || registry.hasSpriteSheet(POLYMORPH_SPRITE_ID)
      ? POLYMORPH_SPRITE_ID
      : null;
  }

  const rawClass = String(player.classId || 'knight').trim().toLowerCase();
  const normalizedClass = PLAYER_CLASS_IDS.includes(rawClass) ? rawClass : 'knight';
  return !registry || registry.hasSpriteSheet(normalizedClass) ? normalizedClass : null;
}

function normalizeHorizontalDirection(dirInput, fallback = 'right') {
  if (typeof dirInput === 'number' && Number.isFinite(dirInput) && dirInput !== 0) {
    return dirInput < 0 ? 'left' : 'right';
  }
  if (typeof dirInput === 'string') {
    const d = dirInput.trim().toLowerCase();
    if (d === 'left' || d === '-1' || d === 'w' || d === 'west' || d === 'sw' || d === 'nw') {
      return 'left';
    }
    if (d === 'right' || d === '1' || d === 'e' || d === 'east' || d === 'se' || d === 'ne') {
      return 'right';
    }
  }
  return fallback === 'left' ? 'left' : 'right';
}

export function resolveCharacterSpriteState({
  player = null,
  actorState = null,
  derivedStats = null,
  target = null,
  prevPos = null,
  prevFacing = 'right',
  isoSpace = false,
  registry = null
} = {}) {
  const isPolymorphed = isPolymorphBuffActive(player);
  const polymorphId = isPolymorphed
    ? String(player?.polymorph?.activeId || player?.polyId || POLYMORPH_ARCHETYPE_ID)
    : null;
  const rawClass = String(player?.classId || 'knight').trim().toLowerCase();
  const classId = PLAYER_CLASS_IDS.includes(rawClass) ? rawClass : 'knight';
  const sheetId = resolveCharacterSheetId(player, registry);
  const meta =
    CHARACTER_SPRITE_META[sheetId] ||
    (isPolymorphed ? CHARACTER_SPRITE_META.polymorph : CHARACTER_SPRITE_META[classId]) ||
    CHARACTER_SPRITE_META.knight;

  // 1) 이동 변위 및 속도 검출
  const hasPrevCoords =
    prevPos &&
    Number.isFinite(Number(prevPos.x)) &&
    Number.isFinite(Number(player?.x));
  const moveDx = hasPrevCoords ? Number(player.x) - Number(prevPos.x) : 0;
  const moveDy =
    hasPrevCoords && Number.isFinite(Number(prevPos.y)) && Number.isFinite(Number(player?.y))
      ? Number(player.y) - Number(prevPos.y)
      : 0;
  const movedDist = Math.hypot(moveDx, moveDy);
  const vx = Number(actorState?.vx ?? player?.vx ?? 0) || 0;
  const vy = Number(actorState?.vy ?? player?.vy ?? 0) || 0;
  const speedMag = Math.hypot(vx, vy);

  // 2) 애니메이션 상태 우선순위 판별 (hurt -> cast -> attack -> walk -> idle)
  const rawPose = String(actorState?.pose || actorState?.anim || '').trim().toLowerCase();
  const hitFlashTimer = Number(actorState?.hitFlashTimer) || 0;
  const castAnimTimer = Number(actorState?.castAnimTimer) || 0;
  const attackAnimTimer = Number(actorState?.attackAnimTimer) || 0;

  let animState = 'idle';
  if (rawPose === 'hurt' || hitFlashTimer > 0) {
    animState = 'hurt';
  } else if (rawPose === 'cast' || castAnimTimer > 0) {
    animState = 'cast';
  } else if (rawPose === 'attack' || attackAnimTimer > 0) {
    animState = 'attack';
  } else if (rawPose === 'walk' || movedDist > 0.002 || speedMag > 0.01) {
    animState = 'walk';
  }

  // 3) 좌/우 바라보는 방향(facing) 판별: 공격 타겟 상대 X -> 이동 변위/속도 -> 직전 방향 유지
  const basePrevDir = normalizeHorizontalDirection(
    actorState?.facing !== undefined && actorState?.facing !== null
      ? actorState.facing
      : prevFacing,
    normalizeHorizontalDirection(prevFacing, 'right')
  );

  const liveTarget =
    target ||
    (actorState?.targetMonster &&
    (actorState.targetMonster.hp === undefined || actorState.targetMonster.hp > 0)
      ? actorState.targetMonster
      : null);

  let direction = basePrevDir;
  if (
    liveTarget &&
    Number.isFinite(Number(liveTarget.x)) &&
    Number.isFinite(Number(player?.x)) &&
    (animState === 'attack' || animState === 'cast' || target !== null)
  ) {
    const tDx = Number(liveTarget.x) - Number(player.x);
    const tDy =
      isoSpace &&
      Number.isFinite(Number(liveTarget.y)) &&
      Number.isFinite(Number(player?.y))
        ? Number(liveTarget.y) - Number(player.y)
        : 0;
    const projTargetDx = isoSpace ? tDx - tDy : tDx;
    if (Math.abs(projTargetDx) > 1e-4) {
      direction = projTargetDx < 0 ? 'left' : 'right';
    } else if (Math.abs(tDx) > 1e-4) {
      direction = tDx < 0 ? 'left' : 'right';
    }
  } else if (movedDist > 0.002) {
    const projMoveDx = isoSpace ? moveDx - moveDy : moveDx;
    if (Math.abs(projMoveDx) > 1e-4) {
      direction = projMoveDx < 0 ? 'left' : 'right';
    } else if (Math.abs(moveDx) > 1e-4) {
      direction = moveDx < 0 ? 'left' : 'right';
    }
  } else if (Math.abs(vx) > 1e-4) {
    const projVelDx = isoSpace && Number.isFinite(vy) ? vx - vy : vx;
    if (Math.abs(projVelDx) > 1e-4) {
      direction = projVelDx < 0 ? 'left' : 'right';
    } else {
      direction = vx < 0 ? 'left' : 'right';
    }
  }

  // 4) 상태·속도 배율 기반 프레임 인덱스 산출
  const animTimer = Math.max(0, Number(actorState?.animTimer) || 0);
  const atkSpeedMult = Math.max(0.4, Number(derivedStats?.atkSpeedMult) || 1);
  const moveSpeedMult = Math.max(0.4, Number(derivedStats?.moveSpeedMult) || 1);

  let rawFrameIndex = 0;
  if (Number.isInteger(actorState?.frameIndex) && actorState.frameIndex >= 0) {
    rawFrameIndex = actorState.frameIndex;
  } else if (animState === 'hurt') {
    rawFrameIndex = hitFlashTimer > 0 ? (hitFlashTimer > 0.06 ? 0 : 1) : Math.floor(animTimer * 8);
  } else if (animState === 'attack') {
    rawFrameIndex = Math.floor(animTimer * 11 * atkSpeedMult);
  } else if (animState === 'cast') {
    rawFrameIndex = Math.floor(animTimer * 6 * atkSpeedMult);
  } else if (animState === 'walk') {
    rawFrameIndex = Math.floor(animTimer * 8.5 * moveSpeedMult);
  } else {
    rawFrameIndex = Math.floor(animTimer * 2.5);
  }

  const frame =
    registry && sheetId
      ? registry.getSpriteFrame(sheetId, animState, rawFrameIndex, direction)
      : null;

  const frameCount = frame
    ? frame.frameCount
    : CLASS_SPRITE_DEFS[sheetId || classId]?.states?.[animState]?.length || 1;
  const resolvedFrameIndex = frame
    ? frame.frameIndex
    : ((rawFrameIndex % frameCount) + frameCount) % frameCount;

  return {
    sheetId,
    classId,
    isPolymorphed,
    polymorphId,
    state: frame ? frame.state : animState,
    direction,
    facing: direction === 'left' ? -1 : 1,
    flipX: frame ? frame.flipX : direction === 'left',
    frameIndex: resolvedFrameIndex,
    frameCount,
    hitFlashing: hitFlashTimer > 0,
    hudOffsetY: meta.hudOffsetY,
    hpBarWidth: meta.hpBarWidth,
    meta,
    frame
  };
}
