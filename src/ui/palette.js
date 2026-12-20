/* ==========================================================================
   palette.js - 발트라 연대기 16비트 다크 판타지 32색 고정 팔레트 및 스프라이트 규격
   - 0번 투명(null) 인덱스 + 1~32번 고정 HEX 색상 상수 및 시맨틱 키 매핑
   - 타일·캐릭터·대형 보스·드롭 아이콘 프레임 해상도, 애니메이션 상태, 발밑 앵커 표준
   ========================================================================== */

export const TRANSPARENT_INDEX = 0;

export const VALTRA_PALETTE_GROUPS = Object.freeze({
  abyss_shadow: Object.freeze({
    id: 'abyss_shadow',
    label: '심연·그림자 톤',
    startIndex: 1,
    endIndex: 4,
    count: 4
  }),
  nature_terrain: Object.freeze({
    id: 'nature_terrain',
    label: '석재·지형·수목 자연 톤',
    startIndex: 5,
    endIndex: 12,
    count: 8
  }),
  metallic_leather: Object.freeze({
    id: 'metallic_leather',
    label: '강철·가죽·갑주 메탈릭 톤',
    startIndex: 13,
    endIndex: 18,
    count: 6
  }),
  skin_cloth: Object.freeze({
    id: 'skin_cloth',
    label: '피부·직물·백골 톤',
    startIndex: 19,
    endIndex: 22,
    count: 4
  }),
  arcane_highlight: Object.freeze({
    id: 'arcane_highlight',
    label: '비전 마법·화염·혈흔·신성·전설 골드 하이라이트 톤',
    startIndex: 23,
    endIndex: 32,
    count: 10
  })
});

const RAW_ENTRIES = [
  // 1~4: 심연/그림자 톤 (4색)
  { index: 1, key: 'abyss_void', hex: '#090b08', group: 'abyss_shadow', glyph: '1', label: '심연 칠흑 (외곽선·배경 기준)' },
  { index: 2, key: 'shadow_obsidian', hex: '#141816', group: 'abyss_shadow', glyph: '2', label: '흑요석 암부 (내부 윤곽·깊은 그늘)' },
  { index: 3, key: 'shadow_umbral', hex: '#1f2428', group: 'abyss_shadow', glyph: '3', label: '암회색 그림자 (석재·철제 심부 암부)' },
  { index: 4, key: 'shadow_crypt', hex: '#2a1d24', group: 'abyss_shadow', glyph: '4', label: '지하 묘소 자색 그늘 (제단·비전 암부)' },

  // 5~12: 석재·지형·수목 자연 톤 (8색)
  { index: 5, key: 'earth_peat', hex: '#241b14', group: 'nature_terrain', glyph: '5', label: '습지 토탄 (짙은 토양 암부)' },
  { index: 6, key: 'earth_loam', hex: '#3b2d20', group: 'nature_terrain', glyph: '6', label: '황무지 양토 (흙길·목재 기둥 중간톤)' },
  { index: 7, key: 'earth_ochre', hex: '#5c4632', group: 'nature_terrain', glyph: '7', label: '건조 황토 (고목·상자 목판 명부)' },
  { index: 8, key: 'flora_deep_moss', hex: '#182615', group: 'nature_terrain', glyph: '8', label: '심층 이끼 (잿빛 숲 바닥 암부)' },
  { index: 9, key: 'flora_pine', hex: '#283f22', group: 'nature_terrain', glyph: '9', label: '침엽 암록 (수목·수풀 중간톤)' },
  { index: 10, key: 'flora_fern', hex: '#446838', group: 'nature_terrain', glyph: 'A', label: '양치 녹색 (수풀·약초 하이라이트)' },
  { index: 11, key: 'stone_slate', hex: '#353a3f', group: 'nature_terrain', glyph: 'B', label: '고대 점판암 (성채 석판 중간톤)' },
  { index: 12, key: 'stone_ash', hex: '#535b63', group: 'nature_terrain', glyph: 'C', label: '풍화 잿빛 석재 (성벽·비석 명부)' },

  // 13~18: 강철·가죽·갑주 메탈릭 톤 (6색)
  { index: 13, key: 'leather_dark', hex: '#4a2c1d', group: 'metallic_leather', glyph: 'D', label: '암갈색 무두 가죽 (벨트·칼집 암부)' },
  { index: 14, key: 'leather_saddle', hex: '#78492e', group: 'metallic_leather', glyph: 'E', label: '안장 가죽 (활대·코르크 중간톤)' },
  { index: 15, key: 'leather_tan', hex: '#a66d46', group: 'metallic_leather', glyph: 'F', label: '건조 가죽 명부 (가죽·목재 테두리 광택)' },
  { index: 16, key: 'steel_iron', hex: '#6e7885', group: 'metallic_leather', glyph: 'G', label: '단조 무쇠 (사슬·방패 중간톤)' },
  { index: 17, key: 'steel_blade', hex: '#9aa6b5', group: 'metallic_leather', glyph: 'H', label: '연마 강철 (검신·판금 갑주 명부)' },
  { index: 18, key: 'steel_gleam', hex: '#cfd8e3', group: 'metallic_leather', glyph: 'I', label: '백은색 칼날 광택 (금속·유리 반사광)' },

  // 19~22: 피부·직물 톤 (4색)
  { index: 19, key: 'cloth_indigo', hex: '#2d3554', group: 'skin_cloth', glyph: 'J', label: '심야 감청 직물 (로브·망토 중간톤)' },
  { index: 20, key: 'skin_dusk', hex: '#9e7458', group: 'skin_cloth', glyph: 'K', label: '황혼 피부 음영 (피부 암부·황동 중간톤)' },
  { index: 21, key: 'skin_warm', hex: '#d6ab88', group: 'skin_cloth', glyph: 'L', label: '온기 피부 명부 (인물 전면 하이라이트)' },
  { index: 22, key: 'bone_parchment', hex: '#e6dec8', group: 'skin_cloth', glyph: 'M', label: '고대 양피지·백골 상아 (두루마리·해골)' },

  // 23~32: 비전 마법·화염·혈흔·신성·전설 골드 하이라이트 톤 (10색)
  { index: 23, key: 'blood_crimson', hex: '#7a1c1c', group: 'arcane_highlight', glyph: 'N', label: '응고된 심홍 혈흔 (전장 암적색)' },
  { index: 24, key: 'blood_scarlet', hex: '#c9302c', group: 'arcane_highlight', glyph: 'O', label: '선홍 생명력 (붉은 회복약·적대 표식)' },
  { index: 25, key: 'flame_ember', hex: '#d95b16', group: 'arcane_highlight', glyph: 'P', label: '타오르는 잿불 (화염 코어·농축 약액)' },
  { index: 26, key: 'flame_amber', hex: '#f2992e', group: 'arcane_highlight', glyph: 'Q', label: '호박색 불꽃 (횃불 광원·화염 하이라이트)' },
  { index: 27, key: 'gold_antique', hex: '#b8861b', group: 'arcane_highlight', glyph: 'R', label: '고대 황금 암부 (금화 음영·성궤 장식)' },
  { index: 28, key: 'gold_legend', hex: '#f2c94c', group: 'arcane_highlight', glyph: 'S', label: '전설 황금 명부 (크로니아 금화·왕관)' },
  { index: 29, key: 'holy_ivory', hex: '#fff7d6', group: 'arcane_highlight', glyph: 'T', label: '신성 백금광 (축복 인장·최상위 스페큘러)' },
  { index: 30, key: 'arcane_violet', hex: '#7c3aed', group: 'arcane_highlight', glyph: 'U', label: '심연 비전 자색 (영웅 등급·비술 마력)' },
  { index: 31, key: 'arcane_azure', hex: '#3b82f6', group: 'arcane_highlight', glyph: 'V', label: '룬 청색 마력 (희귀 등급·포탈·마정석)' },
  { index: 32, key: 'venom_emerald', hex: '#22c55e', group: 'arcane_highlight', glyph: 'W', label: '생명·신속 취록광 (가속 물약·치유 인장)' }
];

export const VALTRA_PALETTE_ENTRIES = Object.freeze(
  RAW_ENTRIES.map((entry) => Object.freeze({ ...entry }))
);

// 정확히 32개의 고유 HEX 색상 배열 (index 0..31 -> 팔레트 번호 1..32에 대응)
export const VALTRA_PALETTE_32 = Object.freeze(
  VALTRA_PALETTE_ENTRIES.map((entry) => entry.hex)
);

// 시맨틱 키 -> HEX 색상 상수 매핑
export const VALTRA_PALETTE_BY_KEY = Object.freeze(
  Object.fromEntries(VALTRA_PALETTE_ENTRIES.map((entry) => [entry.key, entry.hex]))
);

// 0번 투명(null) + 1~32번 HEX 인덱스 테이블 (길이 33)
export const VALTRA_PALETTE_INDEX = Object.freeze([
  null,
  ...VALTRA_PALETTE_32
]);

// 시맨틱 키 -> 팔레트 인덱스(1~32) 매핑
export const VALTRA_PALETTE_KEY_TO_INDEX = Object.freeze({
  transparent: 0,
  ...Object.fromEntries(VALTRA_PALETTE_ENTRIES.map((entry) => [entry.key, entry.index]))
});

// 정규화 소문자 HEX -> 팔레트 인덱스(1~32) 매핑
const HEX_TO_INDEX_MAP = new Map(
  VALTRA_PALETTE_ENTRIES.map((entry) => [entry.hex.toLowerCase(), entry.index])
);

// 기본 1문자 글리프 -> 팔레트 인덱스(0~32) 매핑 (압축 문자열 그리드용)
export const DEFAULT_GLYPH_TO_INDEX = Object.freeze({
  '.': 0,
  ' ': 0,
  '0': 0,
  ...Object.fromEntries(VALTRA_PALETTE_ENTRIES.map((entry) => [entry.glyph, entry.index]))
});

export const ANIMATION_STATES = Object.freeze(['idle', 'walk', 'attack', 'hurt', 'cast']);

export const SPRITE_DIRECTIONS = Object.freeze([
  'down',
  'up',
  'left',
  'right',
  'se',
  'sw',
  'ne',
  'nw'
]);

export const SPRITE_STANDARDS = Object.freeze({
  logicalTileGrid: Object.freeze({ width: 32, height: 32 }),
  isoDiamondTile: Object.freeze({
    bakeWidth: 64,
    bakeHeight: 32,
    renderWidth: 84,
    renderHeight: 42
  }),
  dropIconFrame: Object.freeze({
    width: 16,
    height: 16,
    anchorX: 8,
    anchorY: 14,
    defaultScale: 2
  }),
  actorFrame: Object.freeze({
    width: 32,
    height: 32,
    extendedWidth: 40,
    extendedHeight: 44,
    anchorNormX: 0.5,
    anchorNormY: 1.0,
    collisionRadiusTiles: 0.34
  }),
  bossFrame: Object.freeze({
    width: 64,
    height: 64,
    anchorNormX: 0.5,
    anchorNormY: 1.0
  }),
  animationStates: ANIMATION_STATES,
  anchorPolicy: 'bottom-center'
});

export function normalizeHexColor(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  return null;
}

export function isPaletteHex(hex) {
  const norm = normalizeHexColor(hex);
  return norm !== null && HEX_TO_INDEX_MAP.has(norm);
}

export function getPaletteIndex(token) {
  if (token === 0 || token === null || token === 'transparent') return 0;
  if (typeof token === 'number') {
    return Number.isInteger(token) && token >= 0 && token <= 32 ? token : -1;
  }
  if (typeof token === 'string') {
    const trimmed = token.trim();
    if (trimmed in VALTRA_PALETTE_KEY_TO_INDEX) {
      return VALTRA_PALETTE_KEY_TO_INDEX[trimmed];
    }
    const normHex = normalizeHexColor(trimmed);
    if (normHex && HEX_TO_INDEX_MAP.has(normHex)) {
      return HEX_TO_INDEX_MAP.get(normHex);
    }
  }
  return -1;
}

export function getPaletteColor(indexOrKey) {
  const idx = getPaletteIndex(indexOrKey);
  if (idx === 0) return null;
  if (idx >= 1 && idx <= 32) return VALTRA_PALETTE_INDEX[idx];
  return undefined;
}
