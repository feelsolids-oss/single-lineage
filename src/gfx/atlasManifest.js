/* ==========================================================================
   atlasManifest.js - Stage 11 (P11-1) 외부 PNG 아틀라스 매니페스트 단일 규격 계약
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 12조합 캐릭터(4직업 × 3무장 등급 base/hero/legend) + 변신 3종 + 몬스터/보스 11종 + NPC 3종
   - Stage 10 확정 4대 액션 상태(idle, move, attack, cast)별 셀 크기, 행/열, 프레임 수,
     재생 주기(ms), 타격(hitKeyframe)·시전(castKeyframe) 키프레임 및 무코드 PNG 경로 규칙 고정
   ========================================================================== */

import { computeEquippedSetModifiers } from '../core/equipSets.js';

export const ATLAS_MANIFEST_SCHEMA_VERSION = 1;

// public/ 기준 정적 스프라이트 루트 디렉터리 (추후 PNG 파일 투입 시 코드 수정 0줄로 즉시 매핑)
export const ATLAS_SPRITE_ROOT_DIR = 'sprites';

export const ATLAS_CATEGORIES = Object.freeze({
  CHARACTER: 'characters',
  POLYMORPH: 'polymorphs',
  MONSTER: 'monsters',
  NPC: 'npcs',
  COMPANION: 'companions',
  STRUCTURE: 'structures'
});

export const ATLAS_CLASS_IDS = Object.freeze(['knight', 'elf', 'wizard', 'dark']);

export const ATLAS_VISUAL_TIERS = Object.freeze(['base', 'hero', 'legend']);

export const ATLAS_ACTION_ORDER = Object.freeze(['idle', 'move', 'attack', 'cast']);

export const STANDARD_SHEET_COLUMNS = 6;
export const STANDARD_SHEET_ROWS = 4;

// Stage 10 (P10-1~P10-5) 모션 타이밍(attack 0.36s, cast 0.40s)과 1:1 정합하는 표준 행 규격
export const STANDARD_ACTION_FRAME_SPECS = Object.freeze({
  idle: Object.freeze({
    action: 'idle',
    row: 0,
    startCol: 0,
    frames: 4,
    frameDurationMs: 320,
    cycleDurationMs: 1280,
    loop: true,
    hitKeyframe: null,
    castKeyframe: null,
    proceduralCharacterState: 'idle',
    proceduralMonsterState: 'idle'
  }),
  move: Object.freeze({
    action: 'move',
    row: 1,
    startCol: 0,
    frames: 6,
    frameDurationMs: 110,
    cycleDurationMs: 660,
    loop: true,
    hitKeyframe: null,
    castKeyframe: null,
    footstepKeyframes: Object.freeze([1, 4]),
    proceduralCharacterState: 'walk',
    proceduralMonsterState: 'move'
  }),
  attack: Object.freeze({
    action: 'attack',
    row: 2,
    startCol: 0,
    frames: 4,
    frameDurationMs: 90,
    cycleDurationMs: 360,
    loop: false,
    hitKeyframe: 2,
    castKeyframe: null,
    proceduralCharacterState: 'attack',
    proceduralMonsterState: 'attack'
  }),
  cast: Object.freeze({
    action: 'cast',
    row: 3,
    startCol: 0,
    frames: 4,
    frameDurationMs: 100,
    cycleDurationMs: 400,
    loop: false,
    hitKeyframe: null,
    castKeyframe: 2,
    proceduralCharacterState: 'cast',
    proceduralMonsterState: 'attack'
  })
});

export const ATLAS_CELL_PRESETS = Object.freeze({
  character: Object.freeze({
    cellWidth: 128,
    cellHeight: 128,
    anchorX: 64,
    anchorY: 120,
    renderScale: 1,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 128 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 128 * STANDARD_SHEET_ROWS,
    mirrorLeft: true
  }),
  polymorph: Object.freeze({
    cellWidth: 72,
    cellHeight: 48,
    anchorX: 36,
    anchorY: 48,
    renderScale: 2,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 72 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 48 * STANDARD_SHEET_ROWS,
    mirrorLeft: true
  }),
  tacticalForm: Object.freeze({
    cellWidth: 128,
    cellHeight: 128,
    anchorX: 64,
    anchorY: 120,
    renderScale: 1,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 128 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 128 * STANDARD_SHEET_ROWS,
    mirrorLeft: true
  }),
  normalEntity: Object.freeze({
    cellWidth: 48,
    cellHeight: 64,
    anchorX: 24,
    anchorY: 64,
    renderScale: 2,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 48 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 64 * STANDARD_SHEET_ROWS,
    mirrorLeft: true
  }),
  normalMonster: Object.freeze({
    cellWidth: 112,
    cellHeight: 112,
    anchorX: 56,
    anchorY: 102,
    renderScale: 1,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 112 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 112 * STANDARD_SHEET_ROWS,
    mirrorLeft: true
  }),
  npcEntity: Object.freeze({
    cellWidth: 112,
    cellHeight: 112,
    anchorX: 56,
    anchorY: 102,
    renderScale: 1,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 112 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 112 * STANDARD_SHEET_ROWS,
    mirrorLeft: true
  }),
  companionEntity: Object.freeze({
    cellWidth: 80,
    cellHeight: 80,
    anchorX: 40,
    anchorY: 72,
    renderScale: 1,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 80 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 80 * STANDARD_SHEET_ROWS,
    mirrorLeft: true
  }),
  portalStructure: Object.freeze({
    cellWidth: 128,
    cellHeight: 144,
    anchorX: 64,
    anchorY: 126,
    renderScale: 1,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 128 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 144 * STANDARD_SHEET_ROWS,
    mirrorLeft: false
  }),
  altarStructure: Object.freeze({
    cellWidth: 160,
    cellHeight: 160,
    anchorX: 80,
    anchorY: 128,
    renderScale: 1,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 160 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 160 * STANDARD_SHEET_ROWS,
    mirrorLeft: false
  }),
  bossEntity: Object.freeze({
    cellWidth: 160,
    cellHeight: 160,
    anchorX: 80,
    anchorY: 146,
    renderScale: 1,
    columns: STANDARD_SHEET_COLUMNS,
    rows: STANDARD_SHEET_ROWS,
    sheetWidth: 160 * STANDARD_SHEET_COLUMNS,
    sheetHeight: 160 * STANDARD_SHEET_ROWS,
    mirrorLeft: true
  })
});

export const CONTACT_SHADOW_PRESETS = Object.freeze({
  companion: Object.freeze({ tier: 'companion', rx: 10, ry: 4.5, alpha: 0.44 }),
  small: Object.freeze({ tier: 'small', rx: 15, ry: 7, alpha: 0.48 }),
  standard: Object.freeze({ tier: 'standard', rx: 19, ry: 9, alpha: 0.52 }),
  large: Object.freeze({ tier: 'large', rx: 23, ry: 10.5, alpha: 0.55 }),
  boss: Object.freeze({ tier: 'boss', rx: 33, ry: 15.5, alpha: 0.62 })
});

export function resolveEntityContactShadowSpec(entityOrKey) {
  const key =
    typeof entityOrKey === 'string'
      ? entityOrKey.trim()
      : resolveEntityAtlasKey(entityOrKey);
  const entry = getAtlasManifestEntry(key);
  if (
    entry?.isBoss ||
    (typeof entityOrKey === 'object' && (entityOrKey?.isBoss || entityOrKey?.tpl?.isBoss))
  ) {
    return CONTACT_SHADOW_PRESETS.boss;
  }
  if (entry?.entityKind === 'polymorph') {
    return CONTACT_SHADOW_PRESETS.large;
  }
  if (entry?.entityKind === 'tactical_form') {
    if (
      key === 'form_crimson_warden' ||
      key === 'form_abyss_reaper' ||
      key === 'form_valtra_archon'
    ) {
      return CONTACT_SHADOW_PRESETS.large;
    }
    return CONTACT_SHADOW_PRESETS.standard;
  }
  if (
    key.includes('golem') ||
    key.includes('bear') ||
    key.includes('hoof') ||
    key.includes('executor') ||
    key.includes('sentinel') ||
    key.includes('guard') ||
    key.includes('crusher') ||
    key.includes('wyrm')
  ) {
    return CONTACT_SHADOW_PRESETS.large;
  }
  if (key.includes('hound') || key.includes('imp') || key.includes('boar')) {
    return CONTACT_SHADOW_PRESETS.small;
  }
  return CONTACT_SHADOW_PRESETS.standard;
}

const CLASS_LABELS = Object.freeze({
  knight: '철갑기사',
  elf: '숲의 엘프',
  wizard: '흑마법사',
  dark: '그림자 암살자'
});

const TIER_LABELS = Object.freeze({
  base: '기본 무장',
  hero: '영웅 무장',
  legend: '전설 무장'
});

const LEGENDARY_TEMPLATE_IDS = new Set([
  'sword_judgment',
  'sword_hellfire',
  'bow_abyss',
  'staff_ember',
  'dual_thunder',
  'armor_goldplate',
  'helm_tomblord',
  'wp_leg_knight',
  'wp_leg_death',
  'wp_leg_elf',
  'wp_leg_wiz',
  'wp_leg_dark',
  'ar_helm_leg',
  'ar_armor_leg',
  'wyrmscale_crest_helm',
  'wyrmscale_plate_armor',
  'archwyrm_heart_aegis',
  'neck_archwyrm_fang',
  'sub_eclipse_grimoire',
  'neck_void_sovereign',
  'ring_archwyrm_ember',
  'ring_void_bastion',
  'set_knight_citadel_helm',
  'set_knight_citadel_armor',
  'set_knight_citadel_cloak',
  'set_knight_citadel_gloves',
  'set_knight_citadel_boots',
  'set_elf_windstalker_helm',
  'set_elf_windstalker_armor',
  'set_elf_windstalker_cloak',
  'set_elf_windstalker_gloves',
  'set_elf_windstalker_boots',
  'set_wizard_nebula_helm',
  'set_wizard_nebula_armor',
  'set_wizard_nebula_cloak',
  'set_wizard_nebula_gloves',
  'set_wizard_nebula_boots',
  'set_dark_phantom_helm',
  'set_dark_phantom_armor',
  'set_dark_phantom_cloak',
  'set_dark_phantom_gloves',
  'set_dark_phantom_boots'
]);

const HERO_TEMPLATE_IDS = new Set([
  'sword_oath',
  'wp_elf_3',
  'wp_wiz_3',
  'dual_obsidian',
  'armor_warden',
  'helm_warden',
  'cloak_ward',
  'craft_sword_ashforged',
  'craft_bow_ironwood',
  'craft_staff_ashbone',
  'craft_dual_fangblade',
  'craft_helm_ashguard',
  'craft_armor_hellforged',
  'craft_sub_boneward',
  'craft_sub_ember_talisman',
  'bonecarved_greatsword',
  'bonecarved_longbow',
  'wraithbone_staff',
  'shadowbone_twinblade',
  'ancient_skull_helm',
  'ancient_bone_armor',
  'wp_knight_3',
  'wp_dark_3',
  'ar_helm_rare',
  'ar_plate_rare',
  'ar_sub_rare',
  'ar_armor_hero',
  'ar_sub_hero',
  'cloak_abyss_veil',
  'gloves_wyrm_grip',
  'boots_ash_strider',
  'ring_abyss_seal',
  'neck_bone_talisman',
  'neck_starlight_medallion',
  'ring_blood_oath',
  'cloak_wyrmwing_shroud',
  'gloves_shadow_gauntlet',
  'boots_wyrmscale_greaves'
]);

export function buildAtlasRelativePath(category, atlasKey) {
  const cleanCat = String(category || ATLAS_CATEGORIES.CHARACTER).trim();
  const cleanKey = String(atlasKey || '').trim();
  return `${ATLAS_SPRITE_ROOT_DIR}/${cleanCat}/${cleanKey}.png`;
}

export function resolveAtlasAssetUrl(atlasKeyOrRelPath, baseUrl = null) {
  const entry = ATLAS_MANIFEST.sheets[atlasKeyOrRelPath];
  const relPath = entry
    ? entry.relativePath
    : String(atlasKeyOrRelPath || '').replace(/^\/+/, '');
  const envBase =
    baseUrl !== null && baseUrl !== undefined && String(baseUrl).trim() !== ''
      ? String(baseUrl).trim()
      : (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || './';
  const normalizedBase = envBase.endsWith('/') ? envBase : `${envBase}/`;
  return `${normalizedBase}${relPath}`;
}

function createSheetManifestEntry({
  atlasKey,
  category,
  entityKind,
  label,
  preset,
  classId = null,
  visualTier = null,
  polymorphId = null,
  monsterId = null,
  npcId = null,
  companionId = null,
  structureId = null,
  isBoss = false,
  fallback
}) {
  const relativePath = buildAtlasRelativePath(category, atlasKey);
  return Object.freeze({
    atlasKey,
    category,
    entityKind,
    label,
    classId,
    visualTier,
    polymorphId,
    monsterId,
    npcId,
    companionId,
    structureId,
    isBoss: Boolean(isBoss),
    relativePath,
    cellWidth: preset.cellWidth,
    cellHeight: preset.cellHeight,
    anchorX: preset.anchorX,
    anchorY: preset.anchorY,
    renderScale: preset.renderScale,
    columns: preset.columns,
    rows: preset.rows,
    sheetWidth: preset.sheetWidth,
    sheetHeight: preset.sheetHeight,
    mirrorLeft: preset.mirrorLeft,
    actions: STANDARD_ACTION_FRAME_SPECS,
    fallback: Object.freeze({ ...fallback })
  });
}

function buildAllManifestSheets() {
  const map = {};

  // 1) 12조합 플레이어 캐릭터 시트 (4클래스 × 3무장 티어: base / hero / legend)
  for (const classId of ATLAS_CLASS_IDS) {
    for (const visualTier of ATLAS_VISUAL_TIERS) {
      const atlasKey = `char_${classId}_${visualTier}`;
      map[atlasKey] = createSheetManifestEntry({
        atlasKey,
        category: ATLAS_CATEGORIES.CHARACTER,
        entityKind: 'character',
        label: `${CLASS_LABELS[classId]} (${TIER_LABELS[visualTier]})`,
        preset: ATLAS_CELL_PRESETS.character,
        classId,
        visualTier,
        fallback: {
          renderer: 'procedural_character_atlas',
          spriteAtlasId: classId,
          spriteBankId: classId
        }
      });
    }
  }

  // 2) 변신 외형 시트 3종 (오크 전사 / 붉은 기사 / 망각의 기사)
  const polymorphSpecs = [
    { polymorphId: 'orc', label: '변신 · 오크 전사' },
    { polymorphId: 'red_knight', label: '변신 · 붉은 기사' },
    { polymorphId: 'oblivion_knight', label: '변신 · 망각의 기사' }
  ];
  for (const p of polymorphSpecs) {
    const atlasKey = `poly_${p.polymorphId}`;
    map[atlasKey] = createSheetManifestEntry({
      atlasKey,
      category: ATLAS_CATEGORIES.POLYMORPH,
      entityKind: 'polymorph',
      label: p.label,
      preset: ATLAS_CELL_PRESETS.polymorph,
      polymorphId: p.polymorphId,
      fallback: {
        renderer: 'procedural_character_atlas',
        spriteAtlasId: 'polymorph',
        spriteBankId: `poly_${p.polymorphId}`
      }
    });
  }

  // 2-B) 6단계 레벨별 전술 형상 고디테일 아틀라스 시트 (Phase C10 · 트랙 B 외부 PNG)
  const tacticalFormSpecs = [
    { formId: 'form_vanguard_recruit', label: '전술 형상 · 수련 파수병' },
    { formId: 'form_iron_hound', label: '전술 형상 · 강철 사냥개' },
    { formId: 'form_ashen_stalker', label: '전술 형상 · 잿빛 망령 추적자' },
    { formId: 'form_crimson_warden', label: '전술 형상 · 진홍 수호전사' },
    { formId: 'form_abyss_reaper', label: '전술 형상 · 심연 사신기사' },
    { formId: 'form_valtra_archon', label: '전술 형상 · 발트라 집행관 화신' }
  ];
  for (const tf of tacticalFormSpecs) {
    map[tf.formId] = createSheetManifestEntry({
      atlasKey: tf.formId,
      category: ATLAS_CATEGORIES.POLYMORPH,
      entityKind: 'tactical_form',
      label: tf.label,
      preset: ATLAS_CELL_PRESETS.tacticalForm,
      polymorphId: tf.formId,
      fallback: {
        renderer: 'procedural_tactical_form',
        tacticalFormId: tf.formId,
        spriteBankId: tf.formId
      }
    });
  }

  // 3) 몬스터 18종 + 필드/미궁/성소 보스 4종 (data/monsters.json 22종 전수 매핑)
  const monsterSpecs = [
    { monsterId: 'meadow_hound', archetypeId: 'beast_hound', label: '들판 들개', spriteBankId: 'wolf_kin', isBoss: false },
    { monsterId: 'reed_boar', archetypeId: 'beast_boar', label: '갈대밭 멧돼지', spriteBankId: 'bear_kin', isBoss: false },
    { monsterId: 'orc_warrior', archetypeId: 'humanoid_orc', label: '오크 전사', spriteBankId: 'orc_warrior', isBoss: false },
    { monsterId: 'skeleton_archer', archetypeId: 'undead_skeleton', label: '해골 병사 궁수', spriteBankId: 'skeleton_archer', isBoss: false },
    { monsterId: 'wolf_kin', archetypeId: 'beast_dire_wolf', label: '이리수인', spriteBankId: 'wolf_kin', isBoss: false },
    { monsterId: 'bear_kin', archetypeId: 'brute_brawler', label: '곰수인', spriteBankId: 'bear_kin', isBoss: false },
    { monsterId: 'hoof_archer', archetypeId: 'humanoid_centaur', label: '반마족 궁수', spriteBankId: 'hoof_archer', isBoss: false },
    { monsterId: 'stone_golem', archetypeId: 'construct_golem', label: '돌 골렘', spriteBankId: 'stone_golem', isBoss: false },
    { monsterId: 'flame_imp', archetypeId: 'fiend_imp', label: '불꽃 임프', spriteBankId: 'flame_imp', isBoss: false },
    { monsterId: 'ash_necromancer', archetypeId: 'undead_necromancer', label: '잿빛 강령술사', spriteBankId: 'ash_necromancer', isBoss: false },
    { monsterId: 'ember_tomb_lord', archetypeId: 'boss_tomb_lord', label: '잿불왕 무덤군주', spriteBankId: 'ember_tomb_lord', isBoss: true },
    { monsterId: 'crypt_pike_skeleton', archetypeId: 'undead_skeleton', label: '무덤 해골 창병', spriteBankId: 'skeleton_archer', isBoss: false },
    { monsterId: 'decayed_arbalist', archetypeId: 'undead_skeleton', label: '부패한 석궁병', spriteBankId: 'skeleton_archer', isBoss: false },
    { monsterId: 'abyss_grave_robber', archetypeId: 'fiend_imp', label: '심연 도굴꾼', spriteBankId: 'flame_imp', isBoss: false },
    { monsterId: 'bloodstone_executor', archetypeId: 'brute_brawler', label: '혈석 집행자', spriteBankId: 'bear_kin', isBoss: false },
    { monsterId: 'ossuary_warden_morga', archetypeId: 'boss_tomb_lord', label: '납골당 수문장 모르가', spriteBankId: 'ember_tomb_lord', isBoss: true },
    { monsterId: 'void_necromancer', archetypeId: 'undead_necromancer', label: '공허의 강령 사제', spriteBankId: 'ash_necromancer', isBoss: false },
    { monsterId: 'abyss_iron_guard', archetypeId: 'construct_golem', label: '심연 철갑 수호병', spriteBankId: 'stone_golem', isBoss: false },
    { monsterId: 'abyss_lord_valkar', archetypeId: 'boss_tomb_lord', label: '심연의 패왕 발카르', spriteBankId: 'ember_tomb_lord', isBoss: true },
    { monsterId: 'sanctuary_sentinel', archetypeId: 'construct_golem', label: '성소 철갑 파수병', spriteBankId: 'stone_golem', isBoss: false },
    { monsterId: 'sanctuary_arc_priest', archetypeId: 'undead_necromancer', label: '성소 비전 사제', spriteBankId: 'ash_necromancer', isBoss: false },
    { monsterId: 'sanctuary_relic_warden', archetypeId: 'boss_tomb_lord', label: '성물 수호자 아르콘', spriteBankId: 'ember_tomb_lord', isBoss: true },
    { monsterId: 'canyon_ossified_lancer', archetypeId: 'undead_skeleton', label: '협곡 골각 창기병', spriteBankId: 'canyon_ossified_lancer', isBoss: false },
    { monsterId: 'crag_horn_crusher', archetypeId: 'brute_brawler', label: '암벽 거각 분쇄자', spriteBankId: 'crag_horn_crusher', isBoss: false },
    { monsterId: 'canyon_storm_sorcerer', archetypeId: 'undead_necromancer', label: '협곡 흑뢰 마도사', spriteBankId: 'canyon_storm_sorcerer', isBoss: false },
    { monsterId: 'canyon_ember_wing', archetypeId: 'fiend_imp', label: '협곡 화염 비수', spriteBankId: 'canyon_ember_wing', isBoss: false },
    { monsterId: 'black_scale_overlord', archetypeId: 'boss_tomb_lord', label: '검은 비늘 패주 카르곤', spriteBankId: 'black_scale_overlord', isBoss: true },
    { monsterId: 'ashen_archwyrm_velkor', archetypeId: 'boss_tomb_lord', label: '잿빛 고룡 벨코르', spriteBankId: 'ashen_archwyrm_velkor', isBoss: true }
  ];
  for (const m of monsterSpecs) {
    const atlasKey = m.isBoss ? `boss_${m.monsterId}` : `mob_${m.monsterId}`;
    map[atlasKey] = createSheetManifestEntry({
      atlasKey,
      category: ATLAS_CATEGORIES.MONSTER,
      entityKind: m.isBoss ? 'boss' : 'monster',
      label: m.label,
      preset: m.isBoss ? ATLAS_CELL_PRESETS.bossEntity : ATLAS_CELL_PRESETS.normalMonster,
      monsterId: m.monsterId,
      isBoss: m.isBoss,
      fallback: {
        renderer: 'procedural_monster_atlas',
        monsterArchetypeId: m.archetypeId,
        spriteBankId: m.spriteBankId
      }
    });
  }

  // 4) 거점 마을 NPC 3종 (data/maps.json 3종 전수 매핑 · 트랙 B 112x112 고디테일 시트)
  const npcSpecs = [
    { npcId: 'npc_dora', label: '잡화상인 도라' },
    { npcId: 'npc_blacksmith', label: '대장장이 철루' },
    { npcId: 'npc_warehouse', label: '창고지기 도린' }
  ];
  for (const n of npcSpecs) {
    map[n.npcId] = createSheetManifestEntry({
      atlasKey: n.npcId,
      category: ATLAS_CATEGORIES.NPC,
      entityKind: 'npc',
      label: n.label,
      preset: ATLAS_CELL_PRESETS.npcEntity,
      npcId: n.npcId,
      fallback: {
        renderer: 'procedural_sprite_bank',
        spriteBankId: n.npcId
      }
    });
  }

  // 5) 동행 4종 (사역마 2종 · 원소 정령 2종 · 트랙 B 80x80 고디테일 시트)
  const companionSpecs = [
    { atlasKey: 'companion_ash_wolf', companionId: 'ash_wolf_familiar', label: '동행 · 잿빛 이리 사역마' },
    { atlasKey: 'companion_bone_sentinel', companionId: 'abyss_bone_sentinel', label: '동행 · 심연 해골 파수꾼' },
    { atlasKey: 'companion_wind_spirit', companionId: 'verdant_wind_spirit', label: '동행 · 신록의 바람 정령' },
    { atlasKey: 'companion_ember_spirit', companionId: 'hellfire_ember_spirit', label: '동행 · 업화의 불꽃 정령' }
  ];
  for (const c of companionSpecs) {
    map[c.atlasKey] = createSheetManifestEntry({
      atlasKey: c.atlasKey,
      category: ATLAS_CATEGORIES.COMPANION,
      entityKind: 'companion',
      label: c.label,
      preset: ATLAS_CELL_PRESETS.companionEntity,
      companionId: c.companionId,
      fallback: {
        renderer: 'procedural_companion',
        companionId: c.companionId
      }
    });
  }

  // 6) 핵심 월드 성물·차원문 구조물 2종 (포탈 기둥 & 결의의 성소 각인의 제단)
  const structureSpecs = [
    {
      atlasKey: 'structure_portal_gate',
      structureId: 'portal_gate',
      label: '차원 비전 포탈 기둥',
      preset: ATLAS_CELL_PRESETS.portalStructure
    },
    {
      atlasKey: 'structure_sanctuary_altar',
      structureId: 'sanctuary_altar',
      label: '결의의 성소 각인의 제단',
      preset: ATLAS_CELL_PRESETS.altarStructure
    }
  ];
  for (const st of structureSpecs) {
    map[st.atlasKey] = createSheetManifestEntry({
      atlasKey: st.atlasKey,
      category: ATLAS_CATEGORIES.STRUCTURE,
      entityKind: 'structure',
      label: st.label,
      preset: st.preset,
      structureId: st.structureId,
      fallback: {
        renderer: 'procedural_structure',
        structureId: st.structureId
      }
    });
  }

  return Object.freeze(map);
}

const ALL_SHEETS = buildAllManifestSheets();

export const HERO_ATLAS_COMBO_KEYS = Object.freeze(
  Object.keys(ALL_SHEETS).filter((k) => ALL_SHEETS[k].entityKind === 'character')
);

export const POLYMORPH_ATLAS_KEYS = Object.freeze(
  Object.keys(ALL_SHEETS).filter((k) => ALL_SHEETS[k].entityKind === 'polymorph')
);

export const TACTICAL_FORM_ATLAS_KEYS = Object.freeze(
  Object.keys(ALL_SHEETS).filter((k) => ALL_SHEETS[k].entityKind === 'tactical_form')
);

export const MONSTER_ATLAS_KEYS = Object.freeze(
  Object.keys(ALL_SHEETS).filter(
    (k) => ALL_SHEETS[k].entityKind === 'monster' || ALL_SHEETS[k].entityKind === 'boss'
  )
);

export const BOSS_ATLAS_KEYS = Object.freeze(
  Object.keys(ALL_SHEETS).filter((k) => ALL_SHEETS[k].entityKind === 'boss')
);

export const NORMAL_MONSTER_ATLAS_KEYS = Object.freeze(
  Object.keys(ALL_SHEETS).filter((k) => ALL_SHEETS[k].entityKind === 'monster')
);

export const NPC_ATLAS_KEYS = Object.freeze(
  Object.keys(ALL_SHEETS).filter((k) => ALL_SHEETS[k].entityKind === 'npc')
);

export const COMPANION_ATLAS_KEYS = Object.freeze(
  Object.keys(ALL_SHEETS).filter((k) => ALL_SHEETS[k].entityKind === 'companion')
);

export const STRUCTURE_ATLAS_KEYS = Object.freeze(
  Object.keys(ALL_SHEETS).filter((k) => ALL_SHEETS[k].entityKind === 'structure')
);

export const ALL_ATLAS_KEYS = Object.freeze(Object.keys(ALL_SHEETS));

export const MONSTER_ID_TO_ATLAS_KEY = Object.freeze(
  Object.fromEntries(
    MONSTER_ATLAS_KEYS.map((k) => [ALL_SHEETS[k].monsterId, k])
  )
);

export const COMPANION_ID_TO_ATLAS_KEY = Object.freeze(
  Object.fromEntries(
    COMPANION_ATLAS_KEYS.map((k) => [ALL_SHEETS[k].companionId, k])
  )
);

export const ATLAS_MANIFEST = Object.freeze({
  schemaVersion: ATLAS_MANIFEST_SCHEMA_VERSION,
  spriteRootDir: ATLAS_SPRITE_ROOT_DIR,
  actionOrder: ATLAS_ACTION_ORDER,
  classIds: ATLAS_CLASS_IDS,
  visualTiers: ATLAS_VISUAL_TIERS,
  heroComboKeys: HERO_ATLAS_COMBO_KEYS,
  polymorphKeys: POLYMORPH_ATLAS_KEYS,
  tacticalFormKeys: TACTICAL_FORM_ATLAS_KEYS,
  monsterKeys: MONSTER_ATLAS_KEYS,
  bossKeys: BOSS_ATLAS_KEYS,
  npcKeys: NPC_ATLAS_KEYS,
  companionKeys: COMPANION_ATLAS_KEYS,
  structureKeys: STRUCTURE_ATLAS_KEYS,
  allKeys: ALL_ATLAS_KEYS,
  sheets: ALL_SHEETS
});

export function getAtlasManifestEntry(atlasKey) {
  if (typeof atlasKey !== 'string') return null;
  return ALL_SHEETS[atlasKey.trim()] || null;
}

export function normalizeAtlasActionState(rawAction) {
  const act = String(rawAction || '').trim().toLowerCase();
  if (act === 'move' || act === 'walk' || act === 'run') return 'move';
  if (act === 'cast' || act === 'spell' || act === 'magic') return 'cast';
  if (act === 'attack' || act === 'swing' || act === 'skill' || act === 'telegraph') return 'attack';
  return 'idle';
}

function classifySingleItemTier(item) {
  if (!item) return 0;
  if (typeof item === 'string') {
    const clean = item.trim().toLowerCase();
    if (clean === 'legend' || clean === 'legendary' || LEGENDARY_TEMPLATE_IDS.has(clean)) return 2;
    if (clean === 'hero' || clean === 'unique' || clean === 'epic' || HERO_TEMPLATE_IDS.has(clean)) return 1;
    return 0;
  }
  if (typeof item !== 'object') return 0;

  const grade = String(item.grade || item.rarity || '').trim().toLowerCase();
  const tplId = String(item.templateId || item.itemId || item.id || '').trim().toLowerCase();
  const ench = Math.max(0, Math.floor(Number(item.enchant ?? item.enhance ?? 0) || 0));

  if (
    grade === 'legendary' ||
    grade === 'legend' ||
    LEGENDARY_TEMPLATE_IDS.has(tplId) ||
    (item.slot === 'weapon' && ench >= 9)
  ) {
    return 2;
  }
  if (
    grade === 'unique' ||
    grade === 'hero' ||
    grade === 'epic' ||
    HERO_TEMPLATE_IDS.has(tplId) ||
    (item.slot === 'weapon' && ench >= 7)
  ) {
    return 1;
  }
  return 0;
}

export function resolveVisualTier(input = null) {
  if (input === null || input === undefined) return 'base';
  if (typeof input === 'string' || typeof input === 'number') {
    const raw = String(input).trim().toLowerCase();
    if (raw === 'legend' || raw === 'legendary' || raw === 'mythic' || raw === '3' || raw === 't3') {
      return 'legend';
    }
    if (raw === 'hero' || raw === 'unique' || raw === 'epic' || raw === 'elite' || raw === '2' || raw === 't2') {
      return 'hero';
    }
    return 'base';
  }
  if (typeof input !== 'object') return 'base';

  const explicit = input.visualTier ?? input.equipTier ?? input.tier ?? null;
  if (explicit !== null && explicit !== undefined && String(explicit).trim() !== '') {
    return resolveVisualTier(explicit);
  }

  let rank = 0;
  const weaponEnchant = Math.max(
    0,
    Math.floor(
      Number(
        input.weaponEnchant ??
          input.equipment?.weapon?.enchant ??
          input.equipment?.weapon?.enhance ??
          0
      ) || 0
    )
  );
  if (weaponEnchant >= 9) rank = Math.max(rank, 2);
  else if (weaponEnchant >= 7) rank = Math.max(rank, 1);

  for (const gradeHint of [input.weaponGrade, input.armorGrade, input.grade, input.rarity]) {
    if (gradeHint) {
      rank = Math.max(rank, classifySingleItemTier(String(gradeHint)));
    }
  }

  if (input.weapon) {
    rank = Math.max(rank, classifySingleItemTier(input.weapon));
  }
  if (input.armor) {
    rank = Math.max(rank, classifySingleItemTier(input.armor));
  }
  if (input.equipment && typeof input.equipment === 'object') {
    for (const eq of Object.values(input.equipment)) {
      rank = Math.max(rank, classifySingleItemTier(eq));
    }
    if (computeEquippedSetModifiers(input.equipment).hasFourPieceVisualUpgrade) {
      rank = Math.max(rank, 2);
    }
  }

  if (rank >= 2) return 'legend';
  if (rank === 1) return 'hero';
  return 'base';
}

export function resolveCharacterComboAtlasKey(input = {}) {
  const rawClass =
    typeof input === 'string'
      ? input
      : String(input?.classId || input?.class_id || 'knight');
  const normClass = ATLAS_CLASS_IDS.includes(rawClass.trim().toLowerCase())
    ? rawClass.trim().toLowerCase()
    : 'knight';
  const tier = typeof input === 'object' && input !== null ? resolveVisualTier(input) : 'base';
  return `char_${normClass}_${tier}`;
}

export function resolvePolymorphAtlasKey(polyInput) {
  const raw =
    typeof polyInput === 'string'
      ? polyInput
      : String(polyInput?.polymorph?.activeId || polyInput?.polyId || '');
  const clean = raw.trim().toLowerCase().replace(/^poly_/, '');
  if (!clean) return null;
  if (clean === 'orc') return 'poly_orc';
  if (clean === 'red_knight') return 'poly_red_knight';
  return 'poly_oblivion_knight';
}

export function resolveMonsterAtlasKey(mobInput) {
  if (!mobInput) return 'mob_orc_warrior';
  const tpl = typeof mobInput === 'object' ? mobInput.tpl || mobInput : null;
  const rawId =
    typeof mobInput === 'string'
      ? mobInput
      : String(mobInput.monsterId || tpl?.id || mobInput.id || tpl?.sprite || '');
  const cleanId = rawId.trim().toLowerCase();
  if (MONSTER_ID_TO_ATLAS_KEY[cleanId]) return MONSTER_ID_TO_ATLAS_KEY[cleanId];
  const isBoss = Boolean(
    (typeof mobInput === 'object' && (mobInput.isBoss || tpl?.isBoss)) ||
      cleanId === 'ember_tomb_lord' ||
      cleanId === 'hell_skeleton_lord'
  );
  if (isBoss) return 'boss_ember_tomb_lord';

  const hint = `${cleanId} ${String(tpl?.sprite || '').toLowerCase()}`;
  if (hint.includes('hoof') || hint.includes('centaur')) return 'mob_hoof_archer';
  if (hint.includes('archer') || hint.includes('bow') || hint.includes('skeleton')) {
    return 'mob_skeleton_archer';
  }
  if (hint.includes('necro')) return 'mob_ash_necromancer';
  if (hint.includes('imp') || hint.includes('wiz') || hint.includes('mage')) return 'mob_flame_imp';
  if (hint.includes('golem') || hint.includes('giant')) return 'mob_stone_golem';
  if (hint.includes('hound')) return 'mob_meadow_hound';
  if (hint.includes('boar')) return 'mob_reed_boar';
  if (hint.includes('wolf')) return 'mob_wolf_kin';
  if (hint.includes('bear') || hint.includes('beast')) return 'mob_bear_kin';
  return 'mob_orc_warrior';
}

export function resolveNpcAtlasKey(npcInput) {
  const raw =
    typeof npcInput === 'string'
      ? npcInput
      : String(npcInput?.spriteId || npcInput?.npcId || npcInput?.id || '');
  const clean = raw.trim().toLowerCase();
  if (clean === 'npc_blacksmith' || clean.includes('blacksmith') || clean.includes('forge')) {
    return 'npc_blacksmith';
  }
  if (clean === 'npc_warehouse' || clean.includes('warehouse')) {
    return 'npc_warehouse';
  }
  return 'npc_dora';
}

export function resolveTacticalFormAtlasKey(input) {
  if (!input) return null;
  const raw =
    typeof input === 'string'
      ? input
      : String(input.tacticalFormId || input.formId || input.activeFormId || '');
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;
  return ALL_SHEETS[clean]?.entityKind === 'tactical_form' ? clean : null;
}

export function resolveCompanionAtlasKey(input) {
  if (!input) return null;
  const raw =
    typeof input === 'string'
      ? input
      : String(input.companionId || input.spriteKey || input.id || '');
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;
  if (ALL_SHEETS[clean]?.entityKind === 'companion') return clean;
  if (COMPANION_ID_TO_ATLAS_KEY[clean]) return COMPANION_ID_TO_ATLAS_KEY[clean];
  return null;
}

export function resolveStructureAtlasKey(input) {
  if (!input) return null;
  const raw =
    typeof input === 'string'
      ? input
      : String(input.structureId || input.atlasKey || input.id || '');
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;
  if (ALL_SHEETS[clean]?.entityKind === 'structure') return clean;
  if (clean.includes('portal')) return 'structure_portal_gate';
  if (clean.includes('altar')) return 'structure_sanctuary_altar';
  return null;
}

export function resolveEntityAtlasKey(entity, options = {}) {
  if (!entity) return 'char_knight_base';
  if (typeof entity === 'string') {
    const trimmed = entity.trim();
    if (ALL_SHEETS[trimmed]) return trimmed;
    if (COMPANION_ID_TO_ATLAS_KEY[trimmed]) return COMPANION_ID_TO_ATLAS_KEY[trimmed];
    if (trimmed.startsWith('companion_')) {
      const ck = resolveCompanionAtlasKey(trimmed);
      if (ck) return ck;
    }
    if (trimmed.startsWith('structure_')) {
      const sk = resolveStructureAtlasKey(trimmed);
      if (sk) return sk;
    }
    if (trimmed.startsWith('npc_')) return resolveNpcAtlasKey(trimmed);
    if (trimmed.startsWith('form_')) {
      const tfKey = resolveTacticalFormAtlasKey(trimmed);
      if (tfKey) return tfKey;
    }
    if (trimmed.startsWith('poly_')) return resolvePolymorphAtlasKey(trimmed);
    if (MONSTER_ID_TO_ATLAS_KEY[trimmed]) return MONSTER_ID_TO_ATLAS_KEY[trimmed];
    return resolveCharacterComboAtlasKey(trimmed);
  }

  if (typeof entity.atlasKey === 'string' && ALL_SHEETS[entity.atlasKey.trim()]) {
    return entity.atlasKey.trim();
  }

  const kind = String(entity.entityKind || entity.kind || '').trim().toLowerCase();
  if (kind === 'companion' || (entity.companionId && !entity.classId && !entity.monsterId)) {
    const ck = resolveCompanionAtlasKey(entity);
    if (ck) return ck;
  }
  if (kind === 'structure' || entity.structureId) {
    const sk = resolveStructureAtlasKey(entity);
    if (sk) return sk;
  }
  if (
    kind === 'npc' ||
    String(entity.spriteId || '').trim().toLowerCase().startsWith('npc_') ||
    String(entity.id || '').trim().toLowerCase().startsWith('npc_')
  ) {
    return resolveNpcAtlasKey(entity);
  }

  if (
    kind === 'monster' ||
    kind === 'boss' ||
    entity.isMonster === true ||
    entity.aiState !== undefined ||
    Boolean(entity.monsterId) ||
    Boolean(entity.tpl?.dropTable)
  ) {
    return resolveMonsterAtlasKey(entity);
  }

  if (!options.ignoreTacticalForm) {
    const tfKey = resolveTacticalFormAtlasKey(entity);
    if (tfKey) return tfKey;
  }

  if (!options.ignorePolymorph) {
    const polyActive =
      (entity.polymorph?.activeId && Number(entity.polymorph.remainSec) > 0) ||
      Boolean(entity.polyId);
    if (polyActive) {
      const polyKey = resolvePolymorphAtlasKey(entity);
      if (polyKey) return polyKey;
    }
  }

  return resolveCharacterComboAtlasKey(entity);
}

function isLeftLikeDirection(direction) {
  if (typeof direction === 'number') return direction < 0;
  const d = String(direction || '').trim().toLowerCase();
  return d === '-1' || d === 'left' || d === 'w' || d === 'west' || d === 'sw' || d === 'nw';
}

export function computeAtlasActionFrame({
  atlasKey = 'char_knight_base',
  action = 'idle',
  elapsedMs = 0,
  progress = null,
  speedMult = 1,
  direction = 'right'
} = {}) {
  const entry = getAtlasManifestEntry(atlasKey);
  if (!entry) return null;

  const actionKey = normalizeAtlasActionState(action);
  const spec = entry.actions[actionKey] || entry.actions.idle;
  const frameCount = spec.frames;

  let frameIndex = 0;
  if (progress !== null && progress !== undefined && Number.isFinite(Number(progress))) {
    const clampedP = Math.max(0, Math.min(0.999999, Number(progress)));
    frameIndex = Math.min(frameCount - 1, Math.floor(clampedP * frameCount));
  } else {
    const safeElapsed = Math.max(0, Number(elapsedMs) || 0);
    const mult = Math.max(0.25, Number(speedMult) || 1);
    const effFrameMs = Math.max(16, spec.frameDurationMs / mult);
    const rawStep = Math.floor(safeElapsed / effFrameMs);
    if (spec.loop) {
      frameIndex = ((rawStep % frameCount) + frameCount) % frameCount;
    } else {
      frameIndex = Math.max(0, Math.min(frameCount - 1, rawStep));
    }
  }

  const col = spec.startCol + frameIndex;
  const row = spec.row;
  const flipX = Boolean(entry.mirrorLeft && isLeftLikeDirection(direction));
  const motionPhase =
    actionKey === 'attack' || actionKey === 'cast'
      ? frameIndex === 0
        ? 'windup'
        : frameIndex <= 2
          ? 'strike'
          : 'recovery'
      : null;

  return {
    atlasKey: entry.atlasKey,
    action: actionKey,
    motionPhase,
    row,
    col,
    frameIndex,
    frameCount,
    loop: spec.loop,
    frameDurationMs: spec.frameDurationMs,
    cycleDurationMs: spec.cycleDurationMs,
    sx: col * entry.cellWidth,
    sy: row * entry.cellHeight,
    sw: entry.cellWidth,
    sh: entry.cellHeight,
    anchorX: flipX ? entry.cellWidth - entry.anchorX : entry.anchorX,
    rawAnchorX: entry.anchorX,
    anchorY: entry.anchorY,
    renderScale: entry.renderScale,
    flipX,
    direction: flipX ? 'left' : 'right',
    hitKeyframe: spec.hitKeyframe,
    castKeyframe: spec.castKeyframe,
    isHitKeyframe: spec.hitKeyframe !== null && frameIndex === spec.hitKeyframe,
    isCastKeyframe: spec.castKeyframe !== null && frameIndex === spec.castKeyframe,
    passedHitKeyframe: spec.hitKeyframe !== null && frameIndex >= spec.hitKeyframe,
    passedCastKeyframe: spec.castKeyframe !== null && frameIndex >= spec.castKeyframe
  };
}

export function buildSpriteAtlasImageLayout(atlasKey) {
  const entry = getAtlasManifestEntry(atlasKey);
  if (!entry) return null;
  const states = {};
  for (const act of ATLAS_ACTION_ORDER) {
    const s = entry.actions[act];
    states[act] = {
      row: s.row,
      startCol: s.startCol,
      frames: s.frames
    };
  }
  // SpriteAtlas('walk') 하위 호환 별칭 행 매핑
  states.walk = {
    row: entry.actions.move.row,
    startCol: entry.actions.move.startCol,
    frames: entry.actions.move.frames
  };
  return {
    frameWidth: entry.cellWidth,
    frameHeight: entry.cellHeight,
    anchorX: entry.anchorX,
    anchorY: entry.anchorY,
    scale: entry.renderScale,
    columns: entry.columns,
    mirrorLeft: entry.mirrorLeft,
    states
  };
}

export function validateAtlasManifest(manifest = ATLAS_MANIFEST) {
  const errors = [];
  if (!manifest || manifest.schemaVersion !== ATLAS_MANIFEST_SCHEMA_VERSION) {
    errors.push('Invalid schemaVersion');
    return { ok: false, errors };
  }

  if (manifest.heroComboKeys.length !== 12) {
    errors.push(`Expected 12 hero combo keys, got ${manifest.heroComboKeys.length}`);
  }

  const seenPaths = new Set();
  for (const [key, entry] of Object.entries(manifest.sheets || {})) {
    if (entry.atlasKey !== key) {
      errors.push(`Key mismatch: ${key} !== ${entry.atlasKey}`);
    }
    if (!entry.relativePath || !entry.relativePath.endsWith(`${key}.png`)) {
      errors.push(`Invalid relativePath for ${key}: ${entry.relativePath}`);
    }
    if (seenPaths.has(entry.relativePath)) {
      errors.push(`Duplicate relativePath: ${entry.relativePath}`);
    }
    seenPaths.add(entry.relativePath);

    if (!(entry.cellWidth > 0) || !(entry.cellHeight > 0)) {
      errors.push(`Invalid cell dimensions on ${key}`);
    }
    for (const act of ATLAS_ACTION_ORDER) {
      const spec = entry.actions?.[act];
      if (!spec) {
        errors.push(`Missing action "${act}" on ${key}`);
        continue;
      }
      if (!(spec.frames >= 1) || spec.startCol + spec.frames > entry.columns) {
        errors.push(`Action "${act}" exceeds column budget on ${key}`);
      }
      if (spec.row < 0 || spec.row >= entry.rows) {
        errors.push(`Action "${act}" row out of bounds on ${key}`);
      }
      if (!(spec.frameDurationMs > 0)) {
        errors.push(`Action "${act}" invalid frameDurationMs on ${key}`);
      }
    }
    if (!entry.fallback || !entry.fallback.renderer) {
      errors.push(`Missing fallback contract on ${key}`);
    }
  }

  return {
    ok: errors.length === 0,
    sheetCount: Object.keys(manifest.sheets || {}).length,
    heroComboCount: manifest.heroComboKeys.length,
    errors
  };
}

const ATLAS_PATH_RULE = /^sprites\/(characters|polymorphs|monsters|npcs|companions|structures)\/[a-z0-9_]+\.png$/;

/**
 * P11-3 정적 감사: 12조합 키 누락, 4액션 프레임/타일 유효성(0 이하·음수 좌표), 경로 규칙, 시트 픽셀 크기 정합.
 * 반환: { ok, errors: string[] }
 */
export function auditAtlasManifestStatic(manifest = ATLAS_MANIFEST) {
  const base = validateAtlasManifest(manifest);
  const errors = [...base.errors];
  const expectedCombos = [];
  for (const c of ATLAS_CLASS_IDS) for (const t of ATLAS_VISUAL_TIERS) expectedCombos.push(`char_${c}_${t}`);
  for (const key of expectedCombos) {
    if (!manifest.sheets?.[key]) errors.push(`Missing 12-combo key: ${key}`);
  }
  for (const [key, e] of Object.entries(manifest.sheets || {})) {
    if (!ATLAS_PATH_RULE.test(e.relativePath || '')) errors.push(`Path rule violation: ${key} -> ${e.relativePath}`);
    for (const f of ['cellWidth', 'cellHeight', 'columns', 'rows', 'renderScale']) {
      if (!Number.isInteger(e[f]) || e[f] <= 0) errors.push(`Non-positive ${f} on ${key}`);
    }
    if (e.anchorX < 0 || e.anchorY < 0 || e.anchorX > e.cellWidth || e.anchorY > e.cellHeight) {
      errors.push(`Anchor out of cell on ${key}`);
    }
    if (e.sheetWidth !== e.cellWidth * e.columns || e.sheetHeight !== e.cellHeight * e.rows) {
      errors.push(`Sheet pixel size mismatch on ${key}`);
    }
    for (const act of ATLAS_ACTION_ORDER) {
      const s = e.actions?.[act];
      if (!s) continue;
      if (!Number.isInteger(s.frames) || s.frames <= 0) errors.push(`Non-positive frames ${act} on ${key}`);
      if (s.row < 0 || s.startCol < 0) errors.push(`Negative coordinate ${act} on ${key}`);
      for (const kf of [s.hitKeyframe, s.castKeyframe]) {
        if (kf !== null && kf !== undefined && (kf < 0 || kf >= s.frames)) {
          errors.push(`Keyframe out of range ${act} on ${key}`);
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}
