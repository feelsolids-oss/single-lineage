import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { COMPANION_IDS } from '../../src/core/companions.js';
import {
  ATLAS_CELL_PRESETS,
  COMPANION_ATLAS_KEYS,
  NPC_ATLAS_KEYS,
  STRUCTURE_ATLAS_KEYS,
  getAtlasManifestEntry,
  resolveCompanionAtlasKey,
  resolveEntityAtlasKey,
  resolveStructureAtlasKey
} from '../../src/gfx/atlasManifest.js';
import { AtlasLoader } from '../../src/gfx/atlasLoader.js';
import {
  drawCompanionPortraitSmart,
  drawCompanionSmart
} from '../../src/ui/companionSprites.js';
import { createRendererDomain } from '../../src/game/renderer.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

describe('[Track B] 동행 4종 · 마을 NPC 3종 · 포탈 기둥 · 성소 각인의 제단 고디테일 외부 PNG 연동 검증', () => {
  afterEach(() => {
    AtlasLoader.clearCache();
    vi.restoreAllMocks();
  });

  it('1) 동행 4종(480x320), NPC 3종(672x448), 포탈(768x576), 성소 제단(960x640) PNG 파일이 실존하고 매니페스트와 정합해야 한다', () => {
    expect(COMPANION_ATLAS_KEYS).toHaveLength(4);
    expect(NPC_ATLAS_KEYS).toEqual(['npc_dora', 'npc_blacksmith', 'npc_warehouse']);
    expect(STRUCTURE_ATLAS_KEYS).toEqual(['structure_portal_gate', 'structure_sanctuary_altar']);

    expect(ATLAS_CELL_PRESETS.companionEntity).toMatchObject({
      cellWidth: 80,
      cellHeight: 80,
      sheetWidth: 480,
      sheetHeight: 320
    });
    expect(ATLAS_CELL_PRESETS.npcEntity).toMatchObject({
      cellWidth: 112,
      cellHeight: 112,
      sheetWidth: 672,
      sheetHeight: 448
    });

    for (const compId of COMPANION_IDS) {
      const key = resolveCompanionAtlasKey(compId);
      expect(key).not.toBeNull();
      expect(resolveEntityAtlasKey({ kind: 'companion', companionId: compId })).toBe(key);
      const entry = getAtlasManifestEntry(key);
      expect(entry.relativePath).toBe(`sprites/companions/${key}.png`);
      const absPath = path.join(REPO_ROOT, 'public', entry.relativePath);
      expect(fs.existsSync(absPath)).toBe(true);
      expect(readPngDimensions(absPath)).toEqual({ width: 480, height: 320 });
    }

    for (const npcKey of NPC_ATLAS_KEYS) {
      const entry = getAtlasManifestEntry(npcKey);
      expect(entry.relativePath).toBe(`sprites/npcs/${npcKey}.png`);
      const absPath = path.join(REPO_ROOT, 'public', entry.relativePath);
      expect(fs.existsSync(absPath)).toBe(true);
      expect(readPngDimensions(absPath)).toEqual({ width: 672, height: 448 });
    }

    const portalEntry = getAtlasManifestEntry(resolveStructureAtlasKey('portal_gate'));
    expect(portalEntry.relativePath).toBe('sprites/structures/structure_portal_gate.png');
    expect(readPngDimensions(path.join(REPO_ROOT, 'public', portalEntry.relativePath))).toEqual({
      width: 768,
      height: 576
    });

    const altarEntry = getAtlasManifestEntry(resolveStructureAtlasKey('sanctuary_altar'));
    expect(altarEntry.relativePath).toBe('sprites/structures/structure_sanctuary_altar.png');
    expect(readPngDimensions(path.join(REPO_ROOT, 'public', altarEntry.relativePath))).toEqual({
      width: 960,
      height: 640
    });
  });

  it('2) drawCompanionSmart 및 drawCompanionPortraitSmart는 외부 PNG 로드 시 80x80 시트를 사용하고 미로드/절전 시 안전하게 폴백·생략해야 한다', () => {
    const drawImageCalls = [];
    const ctx = {
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      clearRect: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      drawImage: vi.fn((...args) => drawImageCalls.push(args))
    };

    // 미로드 상태 -> 32색 절차적 폴백
    const fb = drawCompanionSmart(ctx, 'ash_wolf_familiar', 300, 220, {
      atlasLoader: AtlasLoader,
      facing: 1,
      ownerMoving: true,
      worldTime: 1.2
    });
    expect(fb).toMatchObject({ drawn: true, mode: 'procedural' });
    expect(drawImageCalls).toHaveLength(0);

    // 외부 PNG 등록 -> external 80x80 슬라이싱 (move row=1 -> sy=80)
    const fakeWolfPng = { id: 'png_comp_wolf', naturalWidth: 480, naturalHeight: 320 };
    expect(AtlasLoader.registerLoadedSurface('companion_ash_wolf', fakeWolfPng)).toBe(true);

    const extMove = drawCompanionSmart(ctx, 'ash_wolf_familiar', 300, 220, {
      atlasLoader: AtlasLoader,
      facing: -1,
      ownerMoving: true,
      worldTime: 0
    });
    expect(extMove).toMatchObject({ drawn: true, mode: 'external' });
    expect(drawImageCalls).toHaveLength(1);
    expect(drawImageCalls[0][0]).toBe(fakeWolfPng);
    expect(drawImageCalls[0].slice(1, 5)).toEqual([0, 80, 80, 80]);

    // 협동 공격 타이머 활성 시 attack row=2 (sy=160) 전환
    drawImageCalls.length = 0;
    const extAtk = drawCompanionSmart(ctx, 'ash_wolf_familiar', 300, 220, {
      atlasLoader: AtlasLoader,
      facing: 1,
      ownerMoving: false,
      attackAnimTimer: 0.14,
      worldTime: 0.5
    });
    expect(extAtk).toMatchObject({ drawn: true, mode: 'external' });
    expect(drawImageCalls[0].slice(1, 5)).toEqual([160, 160, 80, 80]);

    // 절전 모드 생략
    expect(
      drawCompanionSmart(ctx, 'ash_wolf_familiar', 300, 220, {
        atlasLoader: AtlasLoader,
        powerSave: true
      })
    ).toEqual({ drawn: false, mode: 'skipped' });

    // 동행 패널 스마트 초상화 렌더링
    drawImageCalls.length = 0;
    const portraitCanvas = {
      width: 68,
      height: 68,
      getContext: () => ctx
    };
    expect(
      drawCompanionPortraitSmart(portraitCanvas, 'ash_wolf_familiar', {
        atlasLoader: AtlasLoader
      })
    ).toBe(true);
    expect(drawImageCalls[0]).toEqual([fakeWolfPng, 4, 4, 72, 72, 2, 2, 64, 64]);
  });

  it('3) renderer.renderWorld에서 마을 NPC·포탈(근접 시 cast 공명)·성소 제단이 외부 PNG 시트로 정상 렌더링되어야 한다', () => {
    const fakeDora = { id: 'png_dora', naturalWidth: 672, naturalHeight: 448 };
    const fakePortal = { id: 'png_portal', naturalWidth: 768, naturalHeight: 576 };
    const fakeAltar = { id: 'png_altar', naturalWidth: 960, naturalHeight: 640 };

    expect(AtlasLoader.registerLoadedSurface('npc_dora', fakeDora)).toBe(true);
    expect(AtlasLoader.registerLoadedSurface('structure_portal_gate', fakePortal)).toBe(true);
    expect(AtlasLoader.registerLoadedSurface('structure_sanctuary_altar', fakeAltar)).toBe(true);

    const drawImageCalls = [];
    const ctx = {
      canvas: { width: 1280, height: 720 },
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      font: '12px sans-serif',
      textAlign: 'left',
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      setLineDash: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      fillText: vi.fn(),
      strokeText: vi.fn(),
      measureText: vi.fn(() => ({ width: 32 })),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      clearRect: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      drawImage: vi.fn((...args) => drawImageCalls.push(args))
    };

    const state = {
      ctx,
      canvas: ctx.canvas,
      worldTime: 0,
      lastWallTickAt: 1000,
      tileGrid: Array.from({ length: 38 }, () => Array(38).fill(0)),
      propsList: [],
      monsters: [],
      groundDrops: [],
      dyingMonsters: [],
      projectiles: [],
      floatTexts: [],
      slashEffects: [],
      player: { id: 'p1', name: '성소기사', classId: 'knight', level: 55, mapId: 'whisper_isle', x: 19.2, y: 13.0, hp: 900 },
      derivedStats: { atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 8, maxHp: 900 },
      actorState: { pose: 'idle', animTimer: 0, attackAnimTimer: 0, castAnimTimer: 0, facing: 1, hitFlashTimer: 0 }
    };

    const renderer = createRendererDomain({ state });
    renderer.updateCamera(0.016);
    renderer.renderWorld();

    const doraCall = drawImageCalls.find((c) => c[0] === fakeDora);
    const portalCalls = drawImageCalls.filter((c) => c[0] === fakePortal);

    expect(doraCall).toBeDefined();
    expect(doraCall.slice(1, 5)).toEqual([0, 0, 112, 112]);

    // 원거리 포탈은 idle 행(sy=0), 플레이어 근접 포탈(19.6, 13.0)은 cast 공명 행(sy=432)으로 동시 렌더링
    expect(portalCalls.length).toBeGreaterThanOrEqual(2);
    expect(portalCalls.some((c) => c[1] === 0 && c[2] === 0 && c[3] === 128 && c[4] === 144)).toBe(true);
    expect(portalCalls.some((c) => c[1] === 0 && c[2] === 432 && c[3] === 128 && c[4] === 144)).toBe(true);

    // 결의의 성소 전환 시 중앙 각인의 제단(160x160) 외부 시트 렌더링 검증
    drawImageCalls.length = 0;
    state.player.mapId = 'sanctuary_citadel';
    state.player.x = 19;
    state.player.y = 19;
    renderer.updateCamera(0.016);
    renderer.renderWorld();

    const altarCall = drawImageCalls.find((c) => c[0] === fakeAltar);
    expect(altarCall).toBeDefined();
    expect(altarCall.slice(3, 5)).toEqual([160, 160]);
  });
});
