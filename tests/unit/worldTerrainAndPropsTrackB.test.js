import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  DECOR_CELL_H,
  DECOR_CELL_W,
  ENV_PROPS_RELATIVE_PATH,
  ENV_PROPS_SHEET_HEIGHT,
  ENV_PROPS_SHEET_WIDTH,
  TERRAIN_CLIFF_H,
  TERRAIN_CLIFF_W,
  TERRAIN_TILES_RELATIVE_PATH,
  TERRAIN_TILES_SHEET_HEIGHT,
  TERRAIN_TILES_SHEET_WIDTH,
  TERRAIN_TILE_H,
  TERRAIN_TILE_W,
  TORCH_FRAME_KEYS,
  WORLD_DECOR_PROP_ORDER,
  WORLD_SOLID_PROP_SPECS,
  WORLD_TERRAIN_BIOMES,
  WorldTerrainAtlas,
  createWorldTerrainAtlas,
  getCliffCellRect,
  getDecorPropCellRect,
  getFloorTileCellRect,
  getSolidPropCellRect,
  resolveMapBiomeId
} from '../../src/gfx/worldTerrainAtlas.js';
import { DECOR_PROP_THEMES, buildMapFromDefinition, isMapTileWalkable } from '../../src/world/mapGen.js';
import { DEFAULT_CONTENT_DOCS } from '../../src/data/loader.js';
import { GameData } from '../../src/data/gameData.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function decodePngRgba(filePath) {
  const buf = fs.readFileSync(filePath);
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  expect(bitDepth).toBe(8);
  expect(colorType).toBe(6);

  const idatChunks = [];
  let offset = 8;
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IDAT') idatChunks.push(data);
    if (type === 'IEND') break;
    offset += 12 + length;
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * 4;
  const pixels = new Uint8Array(width * height * 4);

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let i = 0; i < stride; i += 1) {
      const xByte = raw[rowIn + i];
      const left = i >= 4 ? pixels[rowOut + i - 4] : 0;
      const up = y > 0 ? pixels[rowOut - stride + i] : 0;
      const upLeft = y > 0 && i >= 4 ? pixels[rowOut - stride + i - 4] : 0;
      let val = xByte;
      if (filter === 1) val = (xByte + left) & 0xff;
      else if (filter === 2) val = (xByte + up) & 0xff;
      else if (filter === 3) val = (xByte + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (xByte + paeth(left, up, upLeft)) & 0xff;
      pixels[rowOut + i] = val;
    }
  }

  return { width, height, pixels };
}

function countNonEmptyPixels(decoded, sx, sy, sw, sh) {
  let count = 0;
  for (let y = sy; y < sy + sh; y += 1) {
    for (let x = sx; x < sx + sw; x += 1) {
      const alpha = decoded.pixels[(y * decoded.width + x) * 4 + 3];
      if (alpha >= 40) count += 1;
    }
  }
  return count;
}

function createMockCtx() {
  const drawImageCalls = [];
  const alphaHistory = [];
  const ctx = {
    canvas: { width: 1280, height: 720 },
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    font: '12px sans-serif',
    textAlign: 'left',
    drawImageCalls,
    alphaHistory,
    save: vi.fn(),
    restore: vi.fn(() => {
      ctx.globalAlpha = 1;
    }),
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
    measureText: vi.fn((t) => ({ width: String(t || '').length * 7 })),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    drawImage: vi.fn((...args) => {
      drawImageCalls.push(args);
      alphaHistory.push(ctx.globalAlpha);
    })
  };
  return ctx;
}

describe('[Track B 월드 지형·바이옴 타일 & 환경 프롭 고도화] 10종 바이옴 타일·2.5D 절벽·37종 환경 오브젝트', () => {
  afterEach(() => {
    WorldTerrainAtlas.clearCache();
    PowerSaveManager.exitPowerSave();
    vi.restoreAllMocks();
  });

  it('1) 타일·2.5D 절벽 PNG(1344x1140)와 환경 프롭 PNG(960x640)가 실존하고 총 325개 전 셀이 비어 있지 않은 도트 데이터를 보유해야 한다', () => {
    const tilesPath = path.join(REPO_ROOT, 'public', TERRAIN_TILES_RELATIVE_PATH);
    const propsPath = path.join(REPO_ROOT, 'public', ENV_PROPS_RELATIVE_PATH);
    expect(fs.existsSync(tilesPath)).toBe(true);
    expect(fs.existsSync(propsPath)).toBe(true);

    const decodedTiles = decodePngRgba(tilesPath);
    expect(decodedTiles.width).toBe(TERRAIN_TILES_SHEET_WIDTH);
    expect(decodedTiles.height).toBe(TERRAIN_TILES_SHEET_HEIGHT);

    // 10개 바이옴 × 16개 바닥 타일 셀(84x42) = 160셀 전수 비공백 & 중심 픽셀 불투명 검증
    for (const biomeId of WORLD_TERRAIN_BIOMES) {
      for (let code = 0; code <= 3; code += 1) {
        for (let v = 0; v < 4; v += 1) {
          const rect = {
            sx: (code * 4 + v) * TERRAIN_TILE_W,
            sy: WORLD_TERRAIN_BIOMES.indexOf(biomeId) * TERRAIN_TILE_H,
            sw: TERRAIN_TILE_W,
            sh: TERRAIN_TILE_H
          };
          expect(countNonEmptyPixels(decodedTiles, rect.sx, rect.sy, rect.sw, rect.sh)).toBeGreaterThan(
            1400
          );
          const centerAlpha =
            decodedTiles.pixels[((rect.sy + 21) * decodedTiles.width + (rect.sx + 42)) * 4 + 3];
          expect(centerAlpha).toBe(255);
        }
      }

      // 10개 바이옴 × 12개 2.5D 절벽·단차 셀(84x72) = 120셀 전수 비공백 검증
      for (let v = 0; v < 4; v += 1) {
        const front = getCliffCellRect('cliff_front', 1, v, biomeId);
        expect(countNonEmptyPixels(decodedTiles, front.sx, front.sy, front.sw, front.sh)).toBeGreaterThan(
          1200
        );
      }
      for (let v = 0; v < 2; v += 1) {
        const ridge = getCliffCellRect('cliff_ridge', 2, v, biomeId);
        const edgeW = getCliffCellRect('cliff_edge', 4, v, biomeId);
        const edgeE = getCliffCellRect('cliff_edge', 8, v, biomeId);
        const lip = getCliffCellRect('step_lip', 2, v, biomeId);
        expect(countNonEmptyPixels(decodedTiles, ridge.sx, ridge.sy, ridge.sw, ridge.sh)).toBeGreaterThan(150);
        expect(countNonEmptyPixels(decodedTiles, edgeW.sx, edgeW.sy, edgeW.sw, edgeW.sh)).toBeGreaterThan(400);
        expect(countNonEmptyPixels(decodedTiles, edgeE.sx, edgeE.sy, edgeE.sw, edgeE.sh)).toBeGreaterThan(400);
        expect(countNonEmptyPixels(decodedTiles, lip.sx, lip.sy, lip.sw, lip.sh)).toBeGreaterThan(120);
      }
    }

    const decodedProps = decodePngRgba(propsPath);
    expect(decodedProps.width).toBe(ENV_PROPS_SHEET_WIDTH);
    expect(decodedProps.height).toBe(ENV_PROPS_SHEET_HEIGHT);

    // 월드 충돌 프롭 19셀(건물 3·수목 2·기념비 1·석주 3·고룡 화석 1·암석 3·묘비 2·4프레임 횃불) 전수 비공백 검증
    const solidSpecs = Object.values(WORLD_SOLID_PROP_SPECS);
    expect(solidSpecs).toHaveLength(19);
    for (const sp of solidSpecs) {
      expect(sp.sx + sp.sw).toBeLessThanOrEqual(ENV_PROPS_SHEET_WIDTH);
      expect(sp.sy + sp.sh).toBeLessThanOrEqual(ENV_PROPS_SHEET_HEIGHT);
      expect(countNonEmptyPixels(decodedProps, sp.sx, sp.sy, sp.sw, sp.sh)).toBeGreaterThan(250);
    }

    // 비충돌 지면 데코 프롭 13종 × 2변형 = 26셀(72x48) 전수 비공백 검증
    expect(WORLD_DECOR_PROP_ORDER).toHaveLength(13);
    for (const propType of WORLD_DECOR_PROP_ORDER) {
      for (let v = 0; v < 2; v += 1) {
        const rect = getDecorPropCellRect(propType, v);
        expect(rect).not.toBeNull();
        expect(rect.sw).toBe(DECOR_CELL_W);
        expect(rect.sh).toBe(DECOR_CELL_H);
        expect(rect.sx + rect.sw).toBeLessThanOrEqual(ENV_PROPS_SHEET_WIDTH);
        expect(rect.sy + rect.sh).toBeLessThanOrEqual(ENV_PROPS_SHEET_HEIGHT);
        expect(countNonEmptyPixels(decodedProps, rect.sx, rect.sy, rect.sw, rect.sh)).toBeGreaterThan(
          180
        );
      }
    }
  });

  it('2) data/maps.json 12개 전 맵이 10종 고유 다크 판타지 바이옴으로 매핑되고 모든 프롭·데코가 누락 없이 해석되며 walkable 격자는 불변이어야 한다', () => {
    const rawMaps = DEFAULT_CONTENT_DOCS.maps.maps;
    expect(rawMaps).toHaveLength(12);

    const expectedBiomes = {
      whisper_isle: 'isle_plaza',
      dawn_meadow: 'dawn_meadow',
      waveend_isle: 'wave_coast',
      ash_forest: 'ash_woods',
      scale_valley: 'valley_ruins',
      forgotten_crypt_b1: 'forgotten_crypt',
      forgotten_crypt_b2: 'forgotten_crypt',
      abyss_altar_b3: 'hellfire_waste',
      hellfire_plain: 'hellfire_waste',
      sanctuary_citadel: 'sanctuary_citadel',
      black_scale_canyon: 'basalt_canyon',
      ashen_wyrm_lair: 'volcanic_lair'
    };

    const coveredBiomes = new Set();
    for (const mapDef of rawMaps) {
      const biomeId = resolveMapBiomeId(mapDef);
      expect(biomeId).toBe(expectedBiomes[mapDef.id]);
      coveredBiomes.add(biomeId);

      const tileRect = getFloorTileCellRect(0, 5, 7, mapDef);
      expect(tileRect.biomeId).toBe(biomeId);
      expect(tileRect.sw).toBe(84);
      expect(tileRect.sh).toBe(42);

      for (const p of mapDef.props || []) {
        const solidRect = getSolidPropCellRect(p.type, mapDef, 0, 1.5);
        expect(solidRect).not.toBeNull();
      }

      // walkable 충돌 격자 불변 검증
      const built = buildMapFromDefinition(mapDef);
      for (let ty = 0; ty < built.height; ty += 1) {
        for (let tx = 0; tx < built.width; tx += 1) {
          expect(built.isWalkable(tx, ty)).toBe(
            isMapTileWalkable(
              {
                width: built.width,
                height: built.height,
                tiles: built.tiles,
                props: built.props
              },
              tx,
              ty
            )
          );
        }
      }
    }
    expect(coveredBiomes.size).toBe(10);

    // 모든 DECOR_PROP_THEMES 항목이 매니페스트에 100% 등록되어 있어야 함
    for (const list of Object.values(DECOR_PROP_THEMES)) {
      for (const decorKey of list) {
        expect(getDecorPropCellRect(decorKey, 0)).not.toBeNull();
        expect(getDecorPropCellRect(decorKey, 1)).not.toBeNull();
      }
    }

    // 횃불 4프레임 애니메이션 순환 확인
    const seenTorchKeys = new Set();
    for (let f = 0; f < 4; f += 1) {
      const rect = getSolidPropCellRect('torch', 'isle_plaza', f, 0);
      seenTorchKeys.add(rect.key);
    }
    expect(Array.from(seenTorchKeys).sort()).toEqual([...TORCH_FRAME_KEYS].sort());
  });

  it('3) 중복 로드 합류(inFlight), 규격 미달·오프라인·헤드리스 무중단 폴백 및 renderer.js 하이브리드 드로잉·절전 스킵이 정상 동작해야 한다', async () => {
    const fetchedUrls = [];
    const loader = createWorldTerrainAtlas({
      baseUrl: '/valtra/',
      loadImage: async (url) => {
        fetchedUrls.push(url);
        if (url.includes('world_terrain_tiles_atlas')) {
          return { naturalWidth: TERRAIN_TILES_SHEET_WIDTH, naturalHeight: TERRAIN_TILES_SHEET_HEIGHT };
        }
        return { naturalWidth: ENV_PROPS_SHEET_WIDTH, naturalHeight: ENV_PROPS_SHEET_HEIGHT };
      }
    });

    const [r1, r2, r3] = await Promise.all([
      loader.loadSheets(),
      loader.loadSheets(),
      loader.loadSheets()
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);
    expect(fetchedUrls).toHaveLength(2);
    expect(loader.isReady()).toBe(true);

    // 규격 미달 이미지 주입 시 즉시 FALLBACK 전환
    const badLoader = createWorldTerrainAtlas({
      loadImage: async () => ({ naturalWidth: 64, naturalHeight: 64 })
    });
    const badRes = await badLoader.loadSheets();
    expect(badRes.ok).toBe(false);
    expect(badLoader.getStats().tilesReason).toBe('INVALID_DIMENSIONS');
    expect(badLoader.getStats().propsReason).toBe('INVALID_DIMENSIONS');

    // renderer.js 실제 월드 드로잉 연동 검증 (속삭임 섬: 건물·나무·횃불·석판·절벽·데코 모두 포함)
    const tilesMockSurface = {
      id: 'track_b_tiles',
      naturalWidth: TERRAIN_TILES_SHEET_WIDTH,
      naturalHeight: TERRAIN_TILES_SHEET_HEIGHT
    };
    const propsMockSurface = {
      id: 'track_b_props',
      naturalWidth: ENV_PROPS_SHEET_WIDTH,
      naturalHeight: ENV_PROPS_SHEET_HEIGHT
    };
    WorldTerrainAtlas.registerLoadedSheets({
      tiles: tilesMockSurface,
      props: propsMockSurface
    });
    expect(WorldTerrainAtlas.isReady()).toBe(true);

    const mockCtx = createMockCtx();
    const whisperMap = GameData.MAPS.whisper_isle;
    // 도라의 잡화점(9.2, 7.2) 뒤편(8.6, 6.6)에 플레이어를 배치해 건물 반투명(0.84) 가림 처리까지 동시 검증
    const state = {
      canvas: mockCtx.canvas,
      ctx: mockCtx,
      worldTime: 1.25,
      powerSaveActive: false,
      camera: { isoX: 0, isoY: 0, offsetX: 0, offsetY: 0, flashAlpha: 0 },
      player: {
        id: 'p1',
        name: '발트라수호자',
        classId: 'knight',
        mapId: 'whisper_isle',
        x: 8.6,
        y: 6.6,
        hp: 500,
        maxHp: 500,
        facing: 1
      },
      monsters: [],
      groundDrops: [],
      effects: [],
      floaters: []
    };

    const renderer = createRendererDomain({ state, actions: {} });
    const camIso = renderer.worldToIso(state.player.x, state.player.y);
    state.camera.isoX = camIso.ix;
    state.camera.isoY = camIso.iy;

    renderer.renderWorld();

    expect(mockCtx.imageSmoothingEnabled).toBe(false);
    const tileDraws = mockCtx.drawImageCalls.filter((args) => args[0] === tilesMockSurface);
    const propDraws = mockCtx.drawImageCalls.filter((args) => args[0] === propsMockSurface);
    expect(tileDraws.length).toBeGreaterThan(40);
    expect(propDraws.length).toBeGreaterThan(5);
    expect(whisperMap.props.length).toBeGreaterThan(0);

    // 모든 목적지 좌표·크기가 정수 스냅(Math.round)인지 확인
    for (const call of [...tileDraws, ...propDraws]) {
      const [, , , , , dx, dy, dw, dh] = call;
      expect(Number.isInteger(dx)).toBe(true);
      expect(Number.isInteger(dy)).toBe(true);
      expect(Number.isInteger(dw)).toBe(true);
      expect(Number.isInteger(dh)).toBe(true);
    }

    // 건물 뒤 캐릭터 반투명(0.84) 가림 처리 동작 확인
    expect(mockCtx.alphaHistory.some((a) => Math.abs(a - 0.84) < 0.001)).toBe(true);

    // OLED 절전 모드 활성 시 캔버스 드로우 0건 확인
    mockCtx.drawImageCalls.length = 0;
    PowerSaveManager.enterPowerSave();
    renderer.renderWorld();
    expect(mockCtx.drawImageCalls).toHaveLength(0);
  });
});
