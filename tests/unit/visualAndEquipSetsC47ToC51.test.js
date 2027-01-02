// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import {
  SET_ARMOR_SLOTS,
  EQUIP_SETS,
  EQUIP_SETS_BY_ID,
  computeEquippedSetModifiers,
  getItemSetDefinition
} from '../../src/core/equipSets.js';
import { COLLECTION_MILESTONES } from '../../src/core/equipCollection.js';
import { createEmptyEquipmentMap } from '../../src/core/equipmentSlots.js';
import { buildPaperDollModel } from '../../src/ui/paperDollView.js';
import {
  HERO_ATLAS_COMBO_KEYS,
  getAtlasManifestEntry,
  resolveVisualTier,
  resolveCharacterComboAtlasKey
} from '../../src/gfx/atlasManifest.js';
import {
  TERRAIN_TILES_SHEET_WIDTH,
  TERRAIN_TILES_SHEET_HEIGHT,
  ENV_PROPS_SHEET_WIDTH,
  ENV_PROPS_SHEET_HEIGHT
} from '../../src/gfx/worldTerrainAtlas.js';
import {
  resolvePresetSpec,
  sampleTimelineIndices,
  encodeRgbaPng,
  decodePngToRgba,
  bakeSpritesheet
} from '../../scripts/bake-video-spritesheet.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const C47_SQL_PATH = path.join(
  REPO_ROOT,
  'supabase/migrations/20270102180000_phase_c47_c51_sets_gear_visual_sync.sql'
);

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  // PNG signature + IHDR chunk width/height big-endian uint32 at byte 16..23
  expect(buf.slice(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    byteLength: buf.length
  };
}

describe('[Phase C47 ~ C51] 10슬롯 등급 공백 해방 · 4직업 5부위 세트 효과 · 상용 2.5D 아틀라스 & Google Flow 베이커 검증', () => {
  it('1) [Phase C47] 10슬롯 전 부위에 일반·희귀·영웅(unique)·전설(legendary) 등급이 공백 없이 완비되고 반지 2슬롯 영웅·전설 쌍착용이 가능해야 한다', () => {
    const equipList = Object.values(GameData.EQUIP_TEMPLATES);
    expect(equipList).toHaveLength(97);

    const slotBuckets = ['weapon', 'sub', 'helm', 'armor', 'cloak', 'gloves', 'boots', 'ring', 'necklace'];
    for (const sl of slotBuckets) {
      const inSlot = equipList.filter((e) => e.slot === sl);
      const grades = new Set(inSlot.map((e) => e.grade));
      expect(grades.has('common'), `${sl} common missing`).toBe(true);
      expect(grades.has('rare'), `${sl} rare missing`).toBe(true);
      expect(grades.has('unique'), `${sl} unique missing`).toBe(true);
      expect(grades.has('legendary'), `${sl} legendary missing`).toBe(true);
    }

    // 반지(ring)는 2슬롯 쌍착용을 위해 영웅 2종 이상 · 전설 2종 이상 보장
    const rings = equipList.filter((e) => e.slot === 'ring');
    expect(rings.filter((r) => r.grade === 'unique').length).toBeGreaterThanOrEqual(2);
    expect(rings.filter((r) => r.grade === 'legendary').length).toBeGreaterThanOrEqual(2);
  });

  it('2) [Phase C48] 4직업 전용 5부위(투구·갑옷·망토·장갑·부츠) 전설 세트(20종)가 무기·보조·장신구를 제외하고 2/4/5세트 효과·미감정 제외·페이퍼돌 뷰 모델과 정확히 연동되어야 한다', () => {
    expect(SET_ARMOR_SLOTS).toEqual(['helm', 'armor', 'cloak', 'gloves', 'boots']);
    expect(EQUIP_SETS).toHaveLength(4);

    for (const setDef of EQUIP_SETS) {
      expect(Object.keys(setDef.pieces).sort()).toEqual([...SET_ARMOR_SLOTS].sort());
      for (const [slot, itemId] of Object.entries(setDef.pieces)) {
        const tpl = GameData.EQUIP_TEMPLATES[itemId];
        expect(tpl, `Missing set piece ${itemId}`).toBeDefined();
        expect(tpl.slot).toBe(slot);
        expect(tpl.grade).toBe('legendary');
        expect(tpl.classes).toEqual([setDef.classId]);
        expect(getItemSetDefinition(tpl, GameData.EQUIP_TEMPLATES)?.id).toBe(setDef.id);

        // 천장 단조 레시피 존재 확인
        const rec = GameData.CRAFT_RECIPES_BY_ID[`craft_${itemId}`];
        expect(rec, `Missing craft recipe craft_${itemId}`).toBeDefined();
        expect(rec.resultItemId).toBe(itemId);
      }
    }

    // 철갑기사 성채수호자 세트 2 / 4 / 5세트 스탯 및 오라 단계별 활성화 검증
    const knight = GameData.createNewCharacter('성채시험기사', 'knight');
    knight.level = 60;
    knight.equipment = createEmptyEquipmentMap();
    const baseStats = GameData.calcPlayerStats(knight);

    knight.equipment.helm = GameData.instantiateEquip('set_knight_citadel_helm', 0);
    knight.equipment.armor = GameData.instantiateEquip('set_knight_citadel_armor', 0);
    const mod2 = computeEquippedSetModifiers(knight.equipment, GameData.EQUIP_TEMPLATES);
    expect(mod2.primarySetPieceCount).toBe(2);
    expect(mod2.def).toBe(18);
    expect(mod2.bonusHp).toBe(240);
    expect(mod2.activeAuraId).toBeNull();

    // 미감정(identified: false) 부위는 세트 카운트에 포함되지 않아야 함
    knight.equipment.cloak = GameData.instantiateEquip('set_knight_citadel_cloak', 0, null, {
      identified: false
    });
    expect(
      computeEquippedSetModifiers(knight.equipment, GameData.EQUIP_TEMPLATES).primarySetPieceCount
    ).toBe(2);

    // 4부위 감정 착용 -> 핵심 4세트 보너스 + 전설 외형 티어 승격 발현
    knight.equipment.cloak = GameData.instantiateEquip('set_knight_citadel_cloak', 0);
    knight.equipment.gloves = GameData.instantiateEquip('set_knight_citadel_gloves', 0);
    const mod4 = computeEquippedSetModifiers(knight.equipment, GameData.EQUIP_TEMPLATES);
    expect(mod4.primarySetPieceCount).toBe(4);
    expect(mod4.hasFourPieceVisualUpgrade).toBe(true);
    expect(mod4.bossDamageReduction).toBeCloseTo(0.07, 5);
    expect(mod4.counterDamageBonus).toBeCloseTo(0.25, 5);
    expect(mod4.shockStunSplashBonus).toBeCloseTo(0.20, 5);
    expect(
      resolveVisualTier({
        equipment: {
          helm: { templateId: 'set_knight_citadel_helm' },
          armor: { templateId: 'set_knight_citadel_armor' },
          cloak: { templateId: 'set_knight_citadel_cloak' },
          gloves: { templateId: 'set_knight_citadel_gloves' }
        }
      })
    ).toBe('legend');

    // 5부위 완성 -> 전용 발밑 오라 발현 + ATK +10, DEF +26(18+8), HP +240 반영
    knight.equipment.boots = GameData.instantiateEquip('set_knight_citadel_boots', 0);
    const fullStats = GameData.calcPlayerStats(knight);
    expect(fullStats.setModifiers.primarySetPieceCount).toBe(5);
    expect(fullStats.setModifiers.activeAuraId).toBe('aura_set_knight_citadel');
    const rawPiecesAtk = SET_ARMOR_SLOTS.reduce(
      (s, sl) => s + (GameData.EQUIP_TEMPLATES[knight.equipment[sl].templateId].atk || 0),
      0
    );
    expect(fullStats.atk).toBe(baseStats.atk + rawPiecesAtk + 10);

    const doll = buildPaperDollModel(knight, GameData.EQUIP_TEMPLATES, GameData.ENCHANT_RULES);
    expect(doll.setSummary.primarySetId).toBe('set_knight_citadel');
    expect(doll.setSummary.primarySetPieceCount).toBe(5);
    expect(doll.bySlot.armor.setShortName).toBe('성채수호자');
  });

  it('3) [Phase C47~C48 SQL] 서버 마이그레이션 11개 함수가 신규 32종 장비·20종 세트 단조·194인장 도감·2/5세트 고정 스탯과 1:1 일치해야 한다', () => {
    expect(fs.existsSync(C47_SQL_PATH)).toBe(true);
    const sql = fs.readFileSync(C47_SQL_PATH, 'utf8');

    expect(sql).toContain("'schema_version', '20270102180000_phase_c47_c51_sets_gear_visual_sync'");
    expect(sql).toContain("'equip_collection_max_seals', 194");
    expect(sql).toContain("'craft_recipe_count', 43");
    expect(sql).toContain("'equip_sets_enabled', true");

    for (const setDef of Object.values(EQUIP_SETS_BY_ID)) {
      for (const itemId of Object.values(setDef.pieces)) {
        expect(sql).toContain(`'${itemId}'`);
        expect(sql).toContain(`when 'craft_${itemId}' then`);
      }
    }
    expect(sql).toContain('v_set_knight_cnt >= 2');
    expect(sql).toContain('v_set_elf_cnt >= 2');
    expect(sql).toContain('v_set_wizard_cnt >= 2');
    expect(sql).toContain('v_set_dark_cnt >= 2');

    // 카본 재감사 회귀 검증: 43종 단조 레시피(비용·재료) 및 8개 도감 마일스톤(160/194 포함) JS ↔ SQL 1:1 일치
    const c51AuditSqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20270102190000_phase_c51_carbon_audit_sync.sql'
    );
    expect(fs.existsSync(c51AuditSqlPath)).toBe(true);
    const c51Sql = fs.readFileSync(c51AuditSqlPath, 'utf8');
    expect(c51Sql).toContain("'schema_version', '20270102190000_phase_c51_carbon_audit_sync'");

    for (const targetSql of [sql, c51Sql]) {
      const craftSection = targetSql
        .split('create or replace function public.api_craft_item')[1]
        .split('create or replace function')[0];
      for (const rec of GameData.CRAFT_RECIPES) {
        const re = new RegExp(`when '${rec.id}' then([\\s\\S]*?)(?=when '|else\\s+return)`);
        const m = craftSection.match(re);
        expect(m, `Missing recipe ${rec.id} in SQL`).not.toBeNull();
        const block = m[1];
        expect(block).toContain(`v_result_item_id := '${rec.resultItemId}';`);
        expect(block).toContain(`v_unit_cronia_cost := ${rec.croniaCost};`);
        const sqlMats = JSON.parse(block.match(/v_materials := '([^']+)'::jsonb;/)[1]);
        expect(sqlMats.map((x) => `${x.item_id}:${x.qty}`)).toEqual(
          rec.materials.map((x) => `${x.itemId}:${x.qty}`)
        );
      }

      const colSection = targetSql
        .split('-- 장비 수집 도감')[1]
        .split('-- Phase C34: 고대 유물')[0];
      for (const ms of COLLECTION_MILESTONES) {
        const msMatch = colSection.match(
          new RegExp(`if v_col_valid_cnt >= ${ms.requiredCount} then([\\s\\S]*?)end if;`)
        );
        expect(msMatch, `Missing collection milestone ${ms.requiredCount} in SQL`).not.toBeNull();
        const body = msMatch[1];
        const sAtk = Number(body.match(/v_atk := v_atk \+ (\d+);/)?.[1] || 0);
        const sDef = Number(body.match(/v_def := v_def \+ (\d+);/)?.[1] || 0);
        const sHp = Number(body.match(/v_max_hp := v_max_hp \+ (\d+);/)?.[1] || 0);
        expect({ atk: sAtk, def: sDef, bonusHp: sHp }).toEqual({
          atk: ms.atk,
          def: ms.def,
          bonusHp: ms.bonusHp
        });
      }
    }

    // snake_case item_id 세트 판별 및 ar_armor_hero / ar_sub_hero 비주얼 티어 일관성
    expect(
      resolveVisualTier({
        equipment: {
          helm: { item_id: 'set_knight_citadel_helm' },
          armor: { item_id: 'set_knight_citadel_armor' },
          cloak: { item_id: 'set_knight_citadel_cloak' },
          gloves: { item_id: 'set_knight_citadel_gloves' }
        }
      })
    ).toBe('legend');
    expect(resolveVisualTier({ equipment: { armor: { templateId: 'ar_armor_hero' } } })).toBe('hero');
    expect(resolveVisualTier({ equipment: { sub: { templateId: 'ar_sub_hero' } } })).toBe('hero');
  });

  it('4) [Phase C49 & C50] 리마스터 2.5D 지형/프롭 아틀라스 2종과 12종 HD 캐릭터 시트(768x512) PNG가 모두 실재하고 규격이 정확해야 한다', () => {
    const tilesPng = path.join(REPO_ROOT, 'public/sprites/terrain/world_terrain_tiles_atlas.png');
    const propsPng = path.join(REPO_ROOT, 'public/sprites/terrain/world_env_props_atlas.png');
    expect(readPngDimensions(tilesPng)).toMatchObject({
      width: TERRAIN_TILES_SHEET_WIDTH,
      height: TERRAIN_TILES_SHEET_HEIGHT
    });
    expect(readPngDimensions(propsPng)).toMatchObject({
      width: ENV_PROPS_SHEET_WIDTH,
      height: ENV_PROPS_SHEET_HEIGHT
    });

    expect(HERO_ATLAS_COMBO_KEYS).toHaveLength(12);
    for (const key of HERO_ATLAS_COMBO_KEYS) {
      const entry = getAtlasManifestEntry(key);
      const pngPath = path.join(REPO_ROOT, 'public', entry.relativePath);
      expect(fs.existsSync(pngPath), `Missing character sheet PNG: ${pngPath}`).toBe(true);
      const dims = readPngDimensions(pngPath);
      expect(dims.width).toBe(768);
      expect(dims.height).toBe(512);
      expect(dims.byteLength).toBeGreaterThan(20_000);
    }

    expect(
      resolveCharacterComboAtlasKey({
        classId: 'elf',
        equipment: {
          helm: { templateId: 'set_elf_windstalker_helm' },
          armor: { templateId: 'set_elf_windstalker_armor' },
          cloak: { templateId: 'set_elf_windstalker_cloak' },
          gloves: { templateId: 'set_elf_windstalker_gloves' }
        }
      })
    ).toBe('char_elf_legend');
  });

  it('5) [Phase C51] Google Flow / 프레임 시퀀스 자동 베이커(bake-video-spritesheet.mjs)가 #00FF00 배경은 투명화하고 외곽선 내부 초록 망토 픽셀은 구멍 없이 보존해야 한다', () => {
    expect(resolvePresetSpec('character')).toMatchObject({
      sheetWidth: 768,
      sheetHeight: 512,
      cellWidth: 128,
      cellHeight: 128,
      anchorX: 64,
      anchorY: 120
    });
    expect(sampleTimelineIndices(12, 4)).toEqual([0, 4, 7, 11]);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'valtra-baker-test-'));
    try {
      const framesDir = path.join(tmpDir, 'frames');
      fs.mkdirSync(framesDir, { recursive: true });
      // Create 6 synthetic #00FF00 chroma-key PNG frames in pure Node.js (zero Python/Pillow dependency for Linux CI)
      const fw = 160;
      const fh = 160;
      const fillRect = (rgba, x0, y0, x1, y1, r, g, b, a = 255) => {
        for (let y = y0; y <= y1; y += 1) {
          for (let x = x0; x <= x1; x += 1) {
            const p = (y * fw + x) * 4;
            rgba[p] = r;
            rgba[p + 1] = g;
            rgba[p + 2] = b;
            rgba[p + 3] = a;
          }
        }
      };

      for (let i = 0; i < 6; i += 1) {
        const buf = new Uint8Array(fw * fh * 4);
        fillRect(buf, 0, 0, fw - 1, fh - 1, 0, 255, 0, 255);
        // Dark outline silhouette + interior forest-green cloak (must NOT get punched out!)
        fillRect(buf, 48 + i, 24, 112 + i, 144, 22, 24, 28, 255);
        fillRect(buf, 54 + i, 32, 106 + i, 136, 64, 118, 58, 255);
        const pngBytes = encodeRgbaPng({ width: fw, height: fh, data: buf });
        fs.writeFileSync(path.join(framesDir, `f_0${i}.png`), pngBytes);
      }

      const outSheet = path.join(tmpDir, 'baked_char.png');
      const baked = bakeSpritesheet({
        input: framesDir,
        outputPath: outSheet,
        preset: 'character',
        padding: 4
      });
      expect(baked).toMatchObject({
        ok: true,
        width: 768,
        height: 512,
        placedFrames: 18
      });

      // Verify corner background is alpha=0 and center green cloak pixel is alpha=255
      const decoded = decodePngToRgba(outSheet);
      const cornerAlpha = decoded.data[3];
      const centerOff = (70 * decoded.width + 64) * 4;
      const centerR = decoded.data[centerOff];
      const centerG = decoded.data[centerOff + 1];
      const centerA = decoded.data[centerOff + 3];
      expect(cornerAlpha).toBe(0);
      expect(centerA).toBe(255);
      expect(centerG).toBeGreaterThan(centerR); // Still green cloak!
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('6) [Phase C52] api_session_heartbeat 및 api_get_character가 characters -> sessions 정규 잠금 순서를 준수하여 40P01 데드락을 원천 차단해야 한다', () => {
    const c52Path = path.join(
      REPO_ROOT,
      'supabase/migrations/20270102200000_phase_c52_heartbeat_deadlock_fix.sql'
    );
    expect(fs.existsSync(c52Path)).toBe(true);
    const c52Sql = fs.readFileSync(c52Path, 'utf8');

    const hbBlock = c52Sql
      .split('create or replace function public.api_session_heartbeat')[1]
      .split('create or replace function public.api_get_character')[0];
    const hbLockCharIdx = hbBlock.indexOf('from public.characters c');
    const hbUpdCharIdx = hbBlock.indexOf('update public.characters');
    const hbUpdSessIdx = hbBlock.indexOf('update public.sessions');
    expect(hbLockCharIdx).toBeGreaterThan(0);
    expect(hbUpdCharIdx).toBeGreaterThan(hbLockCharIdx);
    expect(hbUpdSessIdx).toBeGreaterThan(hbUpdCharIdx);

    const getCharBlock = c52Sql
      .split('create or replace function public.api_get_character')[1]
      .split('create or replace function public.api_health')[0];
    const gcUpdCharIdx = getCharBlock.indexOf('update public.characters');
    const gcUpdSessIdx = getCharBlock.indexOf('update public.sessions');
    expect(gcUpdCharIdx).toBeGreaterThan(0);
    expect(gcUpdSessIdx).toBeGreaterThan(gcUpdCharIdx);

    expect(c52Sql).toContain("'schema_version', '20270102200000_phase_c52_heartbeat_deadlock_fix'");
    expect(c52Sql).toContain("'heartbeat_deadlock_guard_enabled', true");
  });
});
