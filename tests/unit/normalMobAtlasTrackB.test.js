import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  ATLAS_CELL_PRESETS,
  NORMAL_MONSTER_ATLAS_KEYS,
  getAtlasManifestEntry,
  resolveEntityAtlasKey
} from '../../src/gfx/atlasManifest.js';
import { AtlasLoader } from '../../src/gfx/atlasLoader.js';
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

describe('[Track B] 일반 몬스터 22종 고디테일 외부 PNG 아틀라스 시트(672x448) 전수 검증', () => {
  afterEach(() => {
    AtlasLoader.clearCache();
    vi.restoreAllMocks();
  });

  it('1) data/monsters.json 일반 몬스터 22종 전수가 112x112 셀(672x448 PNG)로 public/sprites/monsters/mob_*.png에 존재해야 한다', () => {
    const monstersDoc = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/monsters.json'), 'utf8')
    );
    const normalMobs = (monstersDoc.monsters || []).filter((m) => !m.isBoss);
    expect(normalMobs).toHaveLength(22);
    expect(NORMAL_MONSTER_ATLAS_KEYS).toHaveLength(22);
    expect(ATLAS_CELL_PRESETS.normalMonster).toMatchObject({
      cellWidth: 112,
      cellHeight: 112,
      anchorX: 56,
      anchorY: 102,
      renderScale: 1,
      sheetWidth: 672,
      sheetHeight: 448
    });

    for (const mob of normalMobs) {
      const atlasKey = resolveEntityAtlasKey({ monsterId: mob.id, isBoss: false });
      expect(atlasKey).toBe(`mob_${mob.id}`);
      const entry = getAtlasManifestEntry(atlasKey);
      expect(entry).not.toBeNull();
      expect(entry.entityKind).toBe('monster');
      expect(entry.relativePath).toBe(`sprites/monsters/${atlasKey}.png`);

      const absPath = path.join(REPO_ROOT, 'public', entry.relativePath);
      expect(fs.existsSync(absPath)).toBe(true);
      expect(readPngDimensions(absPath)).toEqual({ width: 672, height: 448 });
    }
  });

  it('2) 일반 몬스터 외부 시트 로드 시 renderer가 112x112 셀의 move 및 attack 키프레임을 정상 슬라이싱해야 한다', () => {
    const fakeOrcPng = { id: 'png_orc', naturalWidth: 672, naturalHeight: 448 };
    expect(AtlasLoader.registerLoadedSurface('mob_orc_warrior', fakeOrcPng)).toBe(true);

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

    const orcMob = {
      uid: 'm_orc_1',
      monsterId: 'orc_warrior',
      x: 11,
      y: 10,
      hp: 120,
      maxHp: 145,
      pose: 'walk',
      animTimer: 45.0,
      attackAnimTimer: 0,
      facing: 1,
      tpl: { id: 'orc_warrior', name: '오크 전사', level: 2, hp: 145, isBoss: false }
    };

    const state = {
      ctx,
      canvas: ctx.canvas,
      worldTime: 5.0,
      currentMap: { id: 'dawn_meadow', name: '새벽 수련 평원', width: 24, height: 24, safeZone: false, npcs: [], portals: [] },
      tileGrid: Array.from({ length: 24 }, () => Array(24).fill(0)),
      propsList: [],
      monsters: [orcMob],
      groundDrops: [],
      dyingMonsters: [],
      projectiles: [],
      floatTexts: [],
      slashEffects: [],
      player: { id: 'p1', name: '수련기사', classId: 'knight', level: 10, mapId: 'dawn_meadow', x: 10, y: 10, hp: 220 },
      derivedStats: { atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 3, maxHp: 220 },
      actorState: { pose: 'idle', animTimer: 0.1, attackAnimTimer: 0, castAnimTimer: 0, facing: 1, hitFlashTimer: 0 }
    };

    const renderer = createRendererDomain({ state });
    renderer.updateCamera(0.016);

    renderer.renderWorld();
    const moveCall = drawImageCalls.find((c) => c[0] === fakeOrcPng);
    expect(moveCall).toBeDefined();
    expect(moveCall.slice(1, 5)).toEqual([0, 112, 112, 112]);

    drawImageCalls.length = 0;
    state.worldTime = 5.2;
    orcMob.pose = 'attack';
    orcMob.attackAnimTimer = 0.14;
    renderer.renderWorld();
    const atkCall = drawImageCalls.find((c) => c[0] === fakeOrcPng);
    expect(atkCall.slice(1, 5)).toEqual([224, 224, 112, 112]);
  });
});
