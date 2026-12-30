import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  ATLAS_CELL_PRESETS,
  ATLAS_MANIFEST,
  BOSS_ATLAS_KEYS,
  getAtlasManifestEntry,
  resolveEntityAtlasKey
} from '../../src/gfx/atlasManifest.js';
import { AtlasLoader } from '../../src/gfx/atlasLoader.js';
import { createRendererDomain } from '../../src/game/renderer.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const EXPECTED_BOSS_IDS = [
  'ember_tomb_lord',
  'ossuary_warden_morga',
  'abyss_lord_valkar',
  'sanctuary_relic_warden',
  'black_scale_overlord',
  'ashen_archwyrm_velkor'
];

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

function createMockCtx() {
  const drawImageCalls = [];
  return {
    canvas: { width: 1280, height: 720 },
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    drawImageCalls,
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
    measureText: vi.fn(() => ({ width: 42 })),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    drawImage: vi.fn((...args) => drawImageCalls.push(args))
  };
}

describe('[Track B] 보스 몬스터 6종 고디테일 외부 PNG 아틀라스 시트(960x640) 및 모션 연동', () => {
  afterEach(() => {
    AtlasLoader.clearCache();
    vi.restoreAllMocks();
  });

  it('1) 보스 6종 전수가 160x160 셀(960x640 시트)로 매니페스트와 public/sprites/monsters/boss_*.png에 1:1 정합해야 한다', () => {
    expect(BOSS_ATLAS_KEYS).toEqual(EXPECTED_BOSS_IDS.map((id) => `boss_${id}`));
    expect(ATLAS_MANIFEST.bossKeys).toEqual(BOSS_ATLAS_KEYS);
    expect(ATLAS_CELL_PRESETS.bossEntity).toMatchObject({
      cellWidth: 160,
      cellHeight: 160,
      anchorX: 80,
      anchorY: 146,
      renderScale: 1,
      sheetWidth: 960,
      sheetHeight: 640
    });

    for (const monsterId of EXPECTED_BOSS_IDS) {
      const atlasKey = resolveEntityAtlasKey({ monsterId, isBoss: true });
      expect(atlasKey).toBe(`boss_${monsterId}`);
      const entry = getAtlasManifestEntry(atlasKey);
      expect(entry).not.toBeNull();
      expect(entry.entityKind).toBe('boss');
      expect(entry.isBoss).toBe(true);
      expect(entry.relativePath).toBe(`sprites/monsters/${atlasKey}.png`);

      const absPath = path.join(REPO_ROOT, 'public', entry.relativePath);
      expect(fs.existsSync(absPath)).toBe(true);
      expect(readPngDimensions(absPath)).toEqual({ width: 960, height: 640 });
    }
  });

  it('2) 보스 시트 로드 시 renderer가 walk(move), attack(windup->strike 진행도 동기화), telegraph(cast) 행을 정확히 슬라이싱해야 한다', () => {
    const fakeBossPng = { id: 'png_velkor', naturalWidth: 960, naturalHeight: 640 };
    expect(AtlasLoader.registerLoadedSurface('boss_ashen_archwyrm_velkor', fakeBossPng)).toBe(true);

    const ctx = createMockCtx();
    const bossEntity = {
      uid: 'b_velkor_1',
      monsterId: 'ashen_archwyrm_velkor',
      isBoss: true,
      x: 11,
      y: 11,
      hp: 120000,
      maxHp: 128000,
      pose: 'walk',
      animTimer: 999.0, // 장기 생존 보스(animTimer 거대값)에서도 프레임 고정 버그가 없어야 함
      attackAnimTimer: 0,
      facing: 1,
      tpl: { id: 'ashen_archwyrm_velkor', name: '잿빛 고룡 벨코르', level: 60, hp: 128000, isBoss: true }
    };

    const state = {
      ctx,
      canvas: ctx.canvas,
      worldTime: 10.0,
      currentMap: {
        id: 'ashen_wyrm_lair',
        name: '잿빛 고룡의 둥지',
        width: 24,
        height: 24,
        safeZone: false,
        npcs: [],
        portals: []
      },
      tileGrid: Array.from({ length: 24 }, () => Array(24).fill(0)),
      propsList: [],
      monsters: [bossEntity],
      groundDrops: [],
      dyingMonsters: [],
      projectiles: [],
      floatTexts: [],
      slashEffects: [],
      player: { id: 'p1', name: '용사냥꾼', classId: 'knight', level: 60, mapId: 'ashen_wyrm_lair', x: 10, y: 11, hp: 900 },
      derivedStats: { atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 9, maxHp: 900 },
      actorState: { pose: 'idle', animTimer: 0.1, attackAnimTimer: 0, castAnimTimer: 0, facing: 1, hitFlashTimer: 0 }
    };

    const renderer = createRendererDomain({ state });
    renderer.updateCamera(0.016);

    // A) walk(move) 상태: row 1 (sy = 160), 전환 직후 col 0 (sx = 0)
    renderer.renderWorld();
    const moveCall = ctx.drawImageCalls.find((c) => c[0] === fakeBossPng);
    expect(moveCall).toBeDefined();
    expect(moveCall.slice(1, 5)).toEqual([0, 160, 160, 160]);

    // B) attack 시작(windup, attackAnimTimer = 0.31s / 0.34s -> progress ~ 0.088 -> col 0, sy = 320)
    ctx.drawImageCalls.length = 0;
    state.worldTime = 10.2;
    bossEntity.pose = 'attack';
    bossEntity.attackAnimTimer = 0.31;
    renderer.renderWorld();
    const windupCall = ctx.drawImageCalls.find((c) => c[0] === fakeBossPng);
    expect(windupCall.slice(1, 5)).toEqual([0, 320, 160, 160]);

    // C) attack 타격 키프레임(attackAnimTimer = 0.14s / 0.34s -> progress ~ 0.588 -> col 2, sx = 320, sy = 320)
    ctx.drawImageCalls.length = 0;
    state.worldTime = 10.37;
    bossEntity.attackAnimTimer = 0.14;
    renderer.renderWorld();
    const strikeCall = ctx.drawImageCalls.find((c) => c[0] === fakeBossPng);
    expect(strikeCall.slice(1, 5)).toEqual([320, 320, 160, 160]);

    // D) 보스 장판 예고(telegraph -> Row 3 cast, sy = 480, windup 절반 경과 시 col 2 sx = 320)
    ctx.drawImageCalls.length = 0;
    state.worldTime = 11.0;
    bossEntity.pose = 'idle';
    bossEntity.attackAnimTimer = 0;
    bossEntity.patternState = { state: 'telegraph', windupSec: 1.2, windupRemaining: 0.48 };
    renderer.renderWorld();
    const castCall = ctx.drawImageCalls.find((c) => c[0] === fakeBossPng);
    expect(castCall.slice(1, 5)).toEqual([320, 480, 160, 160]);
  });
});
