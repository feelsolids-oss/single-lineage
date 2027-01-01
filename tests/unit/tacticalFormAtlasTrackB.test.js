import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  BASE_APPEARANCE_AGGRO_FORM_ID,
  MORPHED_TACTICAL_FORM_IDS
} from '../../src/core/tacticalForms.js';
import {
  ATLAS_CELL_PRESETS,
  ATLAS_MANIFEST,
  TACTICAL_FORM_ATLAS_KEYS,
  computeAtlasActionFrame,
  getAtlasManifestEntry,
  resolveEntityAtlasKey,
  resolveTacticalFormAtlasKey,
  resolveEntityContactShadowSpec
} from '../../src/gfx/atlasManifest.js';
import { createAtlasLoader, AtlasLoader } from '../../src/gfx/atlasLoader.js';
import {
  ATLAS_DRAW_SKIP,
  drawActorAtlasFrame,
  resolveActorAtlasKey
} from '../../src/gfx/atlasDrawPipeline.js';
import { drawTacticalFormPortraitSmart } from '../../src/ui/tacticalFormPanel.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A, followed by IHDR chunk (width at 16..19, height at 20..23)
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

describe('[Track B] 6단계 전술 형상 고디테일 외부 PNG 아틀라스 시트 및 렌더링 연동', () => {
  afterEach(() => {
    AtlasLoader.clearCache();
    vi.restoreAllMocks();
  });

  it('1) 6단계 외형 변환 전술 형상 ID가 아틀라스 매니페스트 및 public/sprites/polymorphs/*.png(768x512)와 1:1 정합하고, Lv.60 본연의 영웅 각성은 기본 캐릭터 아틀라스로 해석되어야 한다', () => {
    expect(TACTICAL_FORM_ATLAS_KEYS).toEqual(MORPHED_TACTICAL_FORM_IDS);
    expect(ATLAS_MANIFEST.tacticalFormKeys).toEqual(MORPHED_TACTICAL_FORM_IDS);
    expect(ATLAS_CELL_PRESETS.tacticalForm).toMatchObject({
      cellWidth: 128,
      cellHeight: 128,
      anchorX: 64,
      anchorY: 120,
      renderScale: 1,
      sheetWidth: 768,
      sheetHeight: 512
    });

    for (const formId of MORPHED_TACTICAL_FORM_IDS) {
      const entry = getAtlasManifestEntry(formId);
      expect(entry).not.toBeNull();
      expect(entry.entityKind).toBe('tactical_form');
      expect(entry.relativePath).toBe(`sprites/polymorphs/${formId}.png`);
      expect(entry.sheetWidth).toBe(768);
      expect(entry.sheetHeight).toBe(512);

      const absPngPath = path.join(REPO_ROOT, 'public', entry.relativePath);
      expect(fs.existsSync(absPngPath)).toBe(true);
      const dims = readPngDimensions(absPngPath);
      expect(dims).toEqual({ width: 768, height: 512 });

      expect(resolveTacticalFormAtlasKey(formId)).toBe(formId);
      expect(resolveEntityAtlasKey({ classId: 'knight', tacticalFormId: formId })).toBe(formId);
      expect(resolveActorAtlasKey({ classId: 'elf', formId })).toBe(formId);
    }

    // Lv.60 본연의 영웅 각성(기본 외형 유지)은 외부 변신 시트 대신 직업별 기본 캐릭터 아틀라스로 해석됨
    expect(resolveTacticalFormAtlasKey(BASE_APPEARANCE_AGGRO_FORM_ID)).toBeNull();
    expect(
      resolveEntityAtlasKey({ classId: 'knight', tacticalFormId: BASE_APPEARANCE_AGGRO_FORM_ID })
    ).toBe('char_knight_base');
    expect(
      resolveActorAtlasKey({ classId: 'wizard', formId: BASE_APPEARANCE_AGGRO_FORM_ID })
    ).toBe('char_wizard_base');

    // 체급별 접지 그림자 프리셋 검증
    expect(resolveEntityContactShadowSpec('form_vanguard_recruit').tier).toBe('standard');
    expect(resolveEntityContactShadowSpec('form_abyss_reaper').tier).toBe('large');
    expect(resolveEntityContactShadowSpec('form_valtra_archon').tier).toBe('large');
  });

  it('2) 외부 PNG 로드 완료 시 128x128 셀 슬라이싱·좌우 반전·절전 가드 및 도감 초상화 스마트 렌더링이 동작해야 한다', async () => {
    const loader = createAtlasLoader({
      loadImage: async () => ({ naturalWidth: 768, naturalHeight: 512 })
    });

    const ctx = {
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn()
    };

    const attackReq = { action: 'attack', elapsedMs: 0, progress: 0.6, speedMult: 1 };
    const place = { direction: 'left', dx: 320, dy: 240 };

    // 미로드 시 NOT_READY 폴백 신호
    expect(drawActorAtlasFrame(ctx, loader, 'form_valtra_archon', attackReq, place)).toEqual({
      drawn: false,
      skipped: ATLAS_DRAW_SKIP.NOT_READY
    });

    // 로드 후 attack row=2(sy=256), hitKeyframe col=2(sx=256), 128x128 슬라이싱 + 좌측 미러링
    await loader.loadSheet('form_valtra_archon');
    expect(drawActorAtlasFrame(ctx, loader, 'form_valtra_archon', attackReq, place)).toEqual({
      drawn: true,
      skipped: ATLAS_DRAW_SKIP.NONE
    });
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage.mock.calls[0].slice(1, 5)).toEqual([256, 256, 128, 128]);
    expect(ctx.scale).toHaveBeenCalledWith(-1, 1);

    // OLED 절전 시 드로우 생략
    expect(
      drawActorAtlasFrame(ctx, loader, 'form_valtra_archon', attackReq, place, { powerSave: true })
    ).toEqual({
      drawn: false,
      skipped: ATLAS_DRAW_SKIP.POWER_SAVE
    });

    // cast 키프레임 좌표 검증 (row=3 -> sy=384, col=2 -> sx=256)
    const castFrame = computeAtlasActionFrame({
      atlasKey: 'form_abyss_reaper',
      action: 'cast',
      progress: 0.6
    });
    expect(castFrame).toMatchObject({
      row: 3,
      col: 2,
      sx: 256,
      sy: 384,
      sw: 128,
      sh: 128,
      isCastKeyframe: true
    });

    // 도감 초상화 스마트 렌더링: AtlasLoader READY 등록 시 외부 PNG 128x128 idle[0] 사용
    const mockSurface = { naturalWidth: 768, naturalHeight: 512 };
    expect(AtlasLoader.registerLoadedSurface('form_crimson_warden', mockSurface)).toBe(true);
    const pCtx = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      drawImage: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
    };
    const mockPortraitCanvas = {
      width: 72,
      height: 72,
      getContext: () => pCtx
    };
    expect(drawTacticalFormPortraitSmart(mockPortraitCanvas, 'form_crimson_warden')).toBe(true);
    expect(pCtx.drawImage).toHaveBeenCalledWith(mockSurface, 6, 4, 116, 120, 2, 2, 68, 68);
  });
});
