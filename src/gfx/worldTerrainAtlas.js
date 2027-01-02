/* ==========================================================================
   worldTerrainAtlas.js - 트랙 B 월드 지형·바이옴 타일(10테마) & 2.5D 절벽 & 환경 프롭 아틀라스
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest Node 공용 순수 ESM)
   - 12개 전 맵을 10개 고유 다크 판타지 바이옴 행으로 세분화:
     isle_plaza, dawn_meadow, wave_coast, ash_woods, valley_ruins,
     forgotten_crypt, sanctuary_citadel, hellfire_waste, basalt_canyon, volcanic_lair
   - 시트 1: public/sprites/terrain/world_terrain_tiles_atlas.png (1344x1140)
     * 상단(y=0..419): 10바이옴 × 16열(code 0~3 × 4변형) 네이티브 84x42 아이소메트릭 바닥 타일
     * 하단(y=420..1139): 10바이옴 × 12열(cliff_front 4, cliff_ridge 2, cliff_edge_w 2, cliff_edge_e 2, step_lip 2) 84x72 2.5D 절벽·단차
   - 시트 2: public/sprites/terrain/world_env_props_atlas.png (960x640)
     * 월드 충돌 오브젝트 11종(건물 3·수목 2·기념비 1·바이옴별 석주 3·고룡 화석 1·바이옴별 암석 3·묘비 2·4프레임 횃불)
     * 비충돌 지면 환경 프롭(DECOR_PROP_THEMES 13종 × 2변형 = 26셀, 네이티브 72x48)
   - 미로드·오프라인·헤드리스(Vitest Node) 환경에서는 콘솔 에러 0건으로 즉시 false를 반환해
     기존 SpriteBank 절차적 타일·절벽·프롭 스탬프로 무중단 폴백(Track A 보호)
   ========================================================================== */

import { resolveAtlasAssetUrl } from './atlasManifest.js';

export const WORLD_TERRAIN_CACHE_VERSION = 'tb12';

export const TERRAIN_TILE_W = 84;
export const TERRAIN_TILE_H = 42;
export const TERRAIN_CLIFF_W = 84;
export const TERRAIN_CLIFF_H = 72;

export const TERRAIN_FLOOR_COLS = 16; // code 0..3 × variant 0..3
export const TERRAIN_CLIFF_COLS = 12; // front 0..3, ridge 4..5, edge_w 6..7, edge_e 8..9, step_lip 10..11

export const WORLD_TERRAIN_BIOMES = Object.freeze([
  'isle_plaza',
  'dawn_meadow',
  'wave_coast',
  'ash_woods',
  'valley_ruins',
  'forgotten_crypt',
  'sanctuary_citadel',
  'hellfire_waste',
  'basalt_canyon',
  'volcanic_lair'
]);

const BIOME_ROW_INDEX = Object.freeze(
  Object.fromEntries(WORLD_TERRAIN_BIOMES.map((id, idx) => [id, idx]))
);

export const TERRAIN_TILES_SHEET_WIDTH = TERRAIN_FLOOR_COLS * TERRAIN_TILE_W; // 1344
export const TERRAIN_FLOOR_SECTION_HEIGHT = WORLD_TERRAIN_BIOMES.length * TERRAIN_TILE_H; // 420
export const TERRAIN_CLIFF_SECTION_Y = TERRAIN_FLOOR_SECTION_HEIGHT; // 420
export const TERRAIN_CLIFF_SECTION_HEIGHT = WORLD_TERRAIN_BIOMES.length * TERRAIN_CLIFF_H; // 720
export const TERRAIN_TILES_SHEET_HEIGHT =
  TERRAIN_FLOOR_SECTION_HEIGHT + TERRAIN_CLIFF_SECTION_HEIGHT; // 1140

export const TERRAIN_TILES_RELATIVE_PATH = 'sprites/terrain/world_terrain_tiles_atlas.png';

export const ENV_PROPS_SHEET_WIDTH = 960;
export const ENV_PROPS_SHEET_HEIGHT = 640;
export const ENV_PROPS_RELATIVE_PATH = 'sprites/terrain/world_env_props_atlas.png';

export const DECOR_CELL_W = 72;
export const DECOR_CELL_H = 48;
export const DECOR_BAND_Y = 320;
export const DECOR_COLS = 13; // col = propIndex(0..12), row = variant(0..1) -> y = 320, 368

export const WORLD_DECOR_PROP_ORDER = Object.freeze([
  'ruin_pillar',
  'beast_skull',
  'bone_scatter',
  'cracked_slab',
  'dry_shrub',
  'extinguished_brazier',
  'paved_emblem',
  'rune_boundary_stone',
  'wyrm_fossil_rib',
  'basalt_cracked_slab',
  'canyon_stone_step',
  'ember_fissure',
  'charred_pillar_ruin'
]);

const DECOR_INDEX_BY_TYPE = Object.freeze(
  Object.fromEntries(WORLD_DECOR_PROP_ORDER.map((k, idx) => [k, idx]))
);

const DECOR_ANCHOR_Y_BY_TYPE = Object.freeze({
  ruin_pillar: 36,
  beast_skull: 35,
  bone_scatter: 32,
  cracked_slab: 31,
  dry_shrub: 35,
  extinguished_brazier: 36,
  paved_emblem: 26,
  rune_boundary_stone: 39,
  wyrm_fossil_rib: 38,
  basalt_cracked_slab: 31,
  canyon_stone_step: 34,
  ember_fissure: 27,
  charred_pillar_ruin: 36
});

// 월드 충돌 오브젝트(map.props) 셀 좌표 매니페스트 (충돌 반경·발밑 앵커 1:1 정합)
export const WORLD_SOLID_PROP_SPECS = Object.freeze({
  building_shop: Object.freeze({
    key: 'building_shop',
    sx: 0,
    sy: 0,
    sw: 192,
    sh: 176,
    anchorX: 96,
    anchorY: 158
  }),
  building_forge: Object.freeze({
    key: 'building_forge',
    sx: 192,
    sy: 0,
    sw: 192,
    sh: 176,
    anchorX: 96,
    anchorY: 158
  }),
  building_vault: Object.freeze({
    key: 'building_vault',
    sx: 384,
    sy: 0,
    sw: 192,
    sh: 176,
    anchorX: 96,
    anchorY: 158
  }),
  tree_oak: Object.freeze({
    key: 'tree_oak',
    sx: 576,
    sy: 0,
    sw: 128,
    sh: 176,
    anchorX: 64,
    anchorY: 162
  }),
  tree_dead: Object.freeze({
    key: 'tree_dead',
    sx: 704,
    sy: 0,
    sw: 104,
    sh: 152,
    anchorX: 52,
    anchorY: 138
  }),
  monument: Object.freeze({
    key: 'monument',
    sx: 808,
    sy: 0,
    sw: 96,
    sh: 128,
    anchorX: 48,
    anchorY: 112
  }),
  ruin_pillar_field: Object.freeze({
    key: 'ruin_pillar_field',
    sx: 0,
    sy: 184,
    sw: 72,
    sh: 116,
    anchorX: 36,
    anchorY: 104
  }),
  ruin_pillar_crypt: Object.freeze({
    key: 'ruin_pillar_crypt',
    sx: 72,
    sy: 184,
    sw: 72,
    sh: 116,
    anchorX: 36,
    anchorY: 104
  }),
  ruin_pillar_volcanic: Object.freeze({
    key: 'ruin_pillar_volcanic',
    sx: 144,
    sy: 184,
    sw: 72,
    sh: 116,
    anchorX: 36,
    anchorY: 104
  }),
  wyrm_rib_fossil: Object.freeze({
    key: 'wyrm_rib_fossil',
    sx: 216,
    sy: 184,
    sw: 112,
    sh: 92,
    anchorX: 56,
    anchorY: 78
  }),
  rock_field: Object.freeze({
    key: 'rock_field',
    sx: 328,
    sy: 184,
    sw: 72,
    sh: 60,
    anchorX: 36,
    anchorY: 48
  }),
  rock_crypt: Object.freeze({
    key: 'rock_crypt',
    sx: 400,
    sy: 184,
    sw: 72,
    sh: 60,
    anchorX: 36,
    anchorY: 48
  }),
  rock_volcanic: Object.freeze({
    key: 'rock_volcanic',
    sx: 472,
    sy: 184,
    sw: 72,
    sh: 60,
    anchorX: 36,
    anchorY: 48
  }),
  tombstone_0: Object.freeze({
    key: 'tombstone_0',
    sx: 544,
    sy: 184,
    sw: 52,
    sh: 60,
    anchorX: 26,
    anchorY: 50
  }),
  tombstone_1: Object.freeze({
    key: 'tombstone_1',
    sx: 596,
    sy: 184,
    sw: 52,
    sh: 60,
    anchorX: 26,
    anchorY: 50
  }),
  torch_0: Object.freeze({
    key: 'torch_0',
    sx: 648,
    sy: 184,
    sw: 40,
    sh: 72,
    anchorX: 20,
    anchorY: 64
  }),
  torch_1: Object.freeze({
    key: 'torch_1',
    sx: 688,
    sy: 184,
    sw: 40,
    sh: 72,
    anchorX: 20,
    anchorY: 64
  }),
  torch_2: Object.freeze({
    key: 'torch_2',
    sx: 728,
    sy: 184,
    sw: 40,
    sh: 72,
    anchorX: 20,
    anchorY: 64
  }),
  torch_3: Object.freeze({
    key: 'torch_3',
    sx: 768,
    sy: 184,
    sw: 40,
    sh: 72,
    anchorX: 20,
    anchorY: 64
  })
});

export const TORCH_FRAME_KEYS = Object.freeze(['torch_0', 'torch_1', 'torch_2', 'torch_3']);

/**
 * 12개 맵(또는 tileset 문자열)을 10종 고유 다크 판타지 바이옴 테마로 결정론적 매핑.
 */
export function resolveMapBiomeId(mapOrTileset = null) {
  if (!mapOrTileset) return 'ash_woods';
  if (typeof mapOrTileset === 'string') {
    const clean = mapOrTileset.trim().toLowerCase();
    if (BIOME_ROW_INDEX[clean] !== undefined) return clean;
    if (clean === 'whisper_isle') return 'isle_plaza';
    if (clean === 'waveend_isle') return 'wave_coast';
    if (clean === 'ash_forest') return 'ash_woods';
    if (clean === 'scale_valley') return 'valley_ruins';
    if (clean.startsWith('forgotten_crypt')) return 'forgotten_crypt';
    if (clean === 'hellfire_plain' || clean === 'abyss_altar_b3') return 'hellfire_waste';
    if (clean === 'black_scale_canyon') return 'basalt_canyon';
    if (clean === 'ashen_wyrm_lair') return 'volcanic_lair';
    return 'ash_woods';
  }

  const mapId = String(mapOrTileset.id || '').trim().toLowerCase();
  const tileset = String(mapOrTileset.tileset || '').trim().toLowerCase();
  const mapType = String(mapOrTileset.type || '').trim().toLowerCase();

  if (mapId === 'whisper_isle' || tileset === 'isle_plaza' || mapOrTileset.safe || mapType === 'town') {
    return 'isle_plaza';
  }
  if (mapId === 'dawn_meadow' || tileset === 'dawn_meadow') {
    return 'dawn_meadow';
  }
  if (mapId === 'sanctuary_citadel' || tileset === 'sanctuary_citadel' || mapOrTileset.warZone) {
    return 'sanctuary_citadel';
  }
  if (mapId === 'ashen_wyrm_lair' || tileset === 'volcanic_lair') {
    return 'volcanic_lair';
  }
  if (mapId === 'black_scale_canyon' || tileset === 'basalt_canyon') {
    return 'basalt_canyon';
  }
  if (mapId.startsWith('forgotten_crypt') || tileset === 'forgotten_crypt') {
    return 'forgotten_crypt';
  }
  if (mapId === 'hellfire_plain' || mapId === 'abyss_altar_b3' || tileset === 'hellfire_waste') {
    return 'hellfire_waste';
  }
  if (mapId === 'scale_valley' || (tileset === 'valley_ruins' && mapType !== 'dungeon')) {
    return 'valley_ruins';
  }
  if (mapType === 'dungeon') {
    return 'forgotten_crypt';
  }
  if (mapId === 'waveend_isle' || tileset === 'wave_coast') {
    return 'wave_coast';
  }
  if (mapId === 'ash_forest' || tileset === 'ash_woods') {
    return 'ash_woods';
  }
  return 'ash_woods';
}

export function computeTileVariantIndex(tx = 0, ty = 0) {
  const h = (((tx | 0) * 73856093) ^ ((ty | 0) * 19349663)) >>> 0;
  return h & 3;
}

export function getFloorTileCellRect(tileCode = 0, tx = 0, ty = 0, mapOrTileset = null) {
  const biomeId = resolveMapBiomeId(mapOrTileset);
  const biomeRow = BIOME_ROW_INDEX[biomeId] ?? BIOME_ROW_INDEX.ash_woods;
  const clampedCode = Math.max(0, Math.min(3, Number(tileCode) | 0));
  const variant = computeTileVariantIndex(tx, ty);
  const col = clampedCode * 4 + variant;
  return {
    biomeId,
    biomeRow,
    tileCode: clampedCode,
    variant,
    col,
    sx: col * TERRAIN_TILE_W,
    sy: biomeRow * TERRAIN_TILE_H,
    sw: TERRAIN_TILE_W,
    sh: TERRAIN_TILE_H
  };
}

export function getCliffCellRect(
  kind = 'cliff_front',
  mask = 1,
  variant = 0,
  mapOrTileset = null
) {
  const biomeId = resolveMapBiomeId(mapOrTileset);
  const biomeRow = BIOME_ROW_INDEX[biomeId] ?? BIOME_ROW_INDEX.ash_woods;
  const v4 = Math.abs(Number(variant) | 0) % 4;
  const v2 = v4 & 1;

  let col = 0;
  let resolvedKind = 'cliff_front';
  if (kind === 'cliff_front') {
    col = v4; // 0..3
    resolvedKind = 'cliff_front';
  } else if (kind === 'cliff_edge') {
    const isWest = (Number(mask) & 4) !== 0;
    col = (isWest ? 6 : 8) + v2; // 6..7 west, 8..9 east
    resolvedKind = isWest ? 'cliff_edge_w' : 'cliff_edge_e';
  } else if (kind === 'step_lip') {
    col = 10 + v2; // 10..11
    resolvedKind = 'step_lip';
  } else {
    col = 4 + v2; // 4..5 cliff_ridge
    resolvedKind = 'cliff_ridge';
  }

  return {
    biomeId,
    biomeRow,
    kind: resolvedKind,
    variant: resolvedKind === 'cliff_front' ? v4 : v2,
    col,
    sx: col * TERRAIN_CLIFF_W,
    sy: TERRAIN_CLIFF_SECTION_Y + biomeRow * TERRAIN_CLIFF_H,
    sw: TERRAIN_CLIFF_W,
    sh: TERRAIN_CLIFF_H
  };
}

export function getDecorPropCellRect(propType = 'ruin_pillar', variant = 0) {
  const clean = String(propType || '').trim();
  const propIdx = DECOR_INDEX_BY_TYPE[clean];
  if (propIdx === undefined) return null;
  const v = Math.abs(Number(variant) | 0) & 1;
  return {
    propType: clean,
    variant: v,
    col: propIdx,
    row: v,
    sx: propIdx * DECOR_CELL_W,
    sy: DECOR_BAND_Y + v * DECOR_CELL_H,
    sw: DECOR_CELL_W,
    sh: DECOR_CELL_H,
    anchorX: Math.round(DECOR_CELL_W * 0.5),
    anchorY: DECOR_ANCHOR_Y_BY_TYPE[clean] ?? 34
  };
}

export function resolveSolidPropVariantKey(
  propType = '',
  mapOrTileset = null,
  idx = 0,
  worldTime = 0
) {
  const clean = String(propType || '').trim();
  if (!clean) return null;
  if (clean === 'torch') {
    const fIdx = Math.abs(Math.floor((Number(worldTime) || 0) * 9 + (Number(idx) || 0))) % 4;
    return TORCH_FRAME_KEYS[fIdx];
  }
  if (WORLD_SOLID_PROP_SPECS[clean]) {
    return clean;
  }
  const biomeId = resolveMapBiomeId(mapOrTileset);
  if (clean === 'ruin_pillar') {
    if (biomeId === 'hellfire_waste' || biomeId === 'basalt_canyon' || biomeId === 'volcanic_lair') {
      return 'ruin_pillar_volcanic';
    }
    if (biomeId === 'forgotten_crypt' || biomeId === 'sanctuary_citadel' || biomeId === 'isle_plaza') {
      return 'ruin_pillar_crypt';
    }
    return 'ruin_pillar_field';
  }
  if (clean === 'rock') {
    if (biomeId === 'hellfire_waste' || biomeId === 'basalt_canyon' || biomeId === 'volcanic_lair') {
      return 'rock_volcanic';
    }
    if (biomeId === 'forgotten_crypt' || biomeId === 'sanctuary_citadel' || biomeId === 'valley_ruins') {
      return 'rock_crypt';
    }
    return 'rock_field';
  }
  if (clean === 'tombstone') {
    return (Math.abs(Number(idx) | 0) & 1) === 1 ? 'tombstone_1' : 'tombstone_0';
  }
  return null;
}

export function getSolidPropCellRect(
  propType = '',
  mapOrTileset = null,
  idx = 0,
  worldTime = 0
) {
  const key = resolveSolidPropVariantKey(propType, mapOrTileset, idx, worldTime);
  if (!key) return null;
  return WORLD_SOLID_PROP_SPECS[key] || null;
}

function readSurfaceDimensions(img) {
  if (!img || (typeof img !== 'object' && typeof img !== 'function')) {
    return { width: 0, height: 0 };
  }
  const width = Number(img.naturalWidth ?? img.width ?? 0) || 0;
  const height = Number(img.naturalHeight ?? img.height ?? 0) || 0;
  return { width, height };
}

function appendCacheVersion(url) {
  const raw = String(url || '');
  if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
  return raw.includes('?')
    ? `${raw}&v=${WORLD_TERRAIN_CACHE_VERSION}`
    : `${raw}?v=${WORLD_TERRAIN_CACHE_VERSION}`;
}

export function createWorldTerrainAtlas(options = {}) {
  const baseUrl = options.baseUrl ?? null;
  const timeoutMs = Math.max(0, Number(options.timeoutMs ?? 6000));
  let externalEnabled = options.externalEnabled !== false;

  let tilesState = 'UNLOADED'; // UNLOADED | LOADING | READY | FALLBACK
  let propsState = 'UNLOADED';
  let tilesSurface = null;
  let propsSurface = null;
  let tilesReason = null;
  let propsReason = null;
  let inFlightPromise = null;
  let loadAttempts = 0;

  function resolveDomImageLoader() {
    if (typeof options.loadImage === 'function') {
      return options.loadImage;
    }
    const ImageCtor =
      options.Image !== undefined
        ? options.Image
        : typeof Image === 'function'
          ? Image
          : null;
    if (!ImageCtor) return null;

    return (url) =>
      new Promise((resolve) => {
        let settled = false;
        let timer = null;
        const finish = (res) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve(res);
        };
        try {
          const img = new ImageCtor();
          if ('decoding' in img) img.decoding = 'async';
          img.onload = () => finish({ ok: true, image: img });
          img.onerror = () => finish({ ok: false, reason: 'ASSET_MISSING_OR_ERROR' });
          if (timeoutMs > 0) {
            timer = setTimeout(() => finish({ ok: false, reason: 'LOAD_TIMEOUT' }), timeoutMs);
            if (timer && typeof timer.unref === 'function') timer.unref();
          }
          img.src = appendCacheVersion(url);
        } catch (_) {
          finish({ ok: false, reason: 'ASSET_MISSING_OR_ERROR' });
        }
      });
  }

  function registerTilesSurface(imgSurface) {
    const dims = readSurfaceDimensions(imgSurface);
    if (dims.width < TERRAIN_TILES_SHEET_WIDTH || dims.height < TERRAIN_TILES_SHEET_HEIGHT) {
      tilesState = 'FALLBACK';
      tilesSurface = null;
      tilesReason = 'INVALID_DIMENSIONS';
      return false;
    }
    tilesSurface = imgSurface;
    tilesState = 'READY';
    tilesReason = null;
    return true;
  }

  function registerPropsSurface(imgSurface) {
    const dims = readSurfaceDimensions(imgSurface);
    if (dims.width < ENV_PROPS_SHEET_WIDTH || dims.height < ENV_PROPS_SHEET_HEIGHT) {
      propsState = 'FALLBACK';
      propsSurface = null;
      propsReason = 'INVALID_DIMENSIONS';
      return false;
    }
    propsSurface = imgSurface;
    propsState = 'READY';
    propsReason = null;
    return true;
  }

  function registerLoadedSheets({ tiles = null, props = null } = {}) {
    const tilesOk = tiles ? registerTilesSurface(tiles) : tilesState === 'READY';
    const propsOk = props ? registerPropsSurface(props) : propsState === 'READY';
    inFlightPromise = null;
    return { tilesOk, propsOk };
  }

  function loadSheets(loadOpts = {}) {
    const forceReload = Boolean(loadOpts?.forceReload);
    if (!forceReload) {
      if (inFlightPromise) return inFlightPromise;
      const tilesSettled = tilesState === 'READY' || tilesState === 'FALLBACK';
      const propsSettled = propsState === 'READY' || propsState === 'FALLBACK';
      if (tilesSettled && propsSettled) {
        return Promise.resolve({
          ok: tilesState === 'READY' && propsState === 'READY',
          tilesOk: tilesState === 'READY',
          propsOk: propsState === 'READY',
          tilesState,
          propsState,
          tilesReason,
          propsReason,
          fromCache: true
        });
      }
    }

    if (!externalEnabled) {
      tilesState = 'FALLBACK';
      propsState = 'FALLBACK';
      tilesSurface = null;
      propsSurface = null;
      tilesReason = 'EXTERNAL_DISABLED';
      propsReason = 'EXTERNAL_DISABLED';
      return Promise.resolve({
        ok: false,
        tilesOk: false,
        propsOk: false,
        tilesState,
        propsState,
        tilesReason,
        propsReason,
        fromCache: false
      });
    }

    const loaderFn = resolveDomImageLoader();
    if (!loaderFn) {
      tilesState = 'FALLBACK';
      propsState = 'FALLBACK';
      tilesSurface = null;
      propsSurface = null;
      tilesReason = 'HEADLESS_NO_IMAGE';
      propsReason = 'HEADLESS_NO_IMAGE';
      return Promise.resolve({
        ok: false,
        tilesOk: false,
        propsOk: false,
        tilesState,
        propsState,
        tilesReason,
        propsReason,
        fromCache: false
      });
    }

    tilesState = 'LOADING';
    propsState = 'LOADING';
    loadAttempts += 1;

    const effectiveBase = loadOpts?.baseUrl ?? baseUrl;
    const tilesUrl = resolveAtlasAssetUrl(TERRAIN_TILES_RELATIVE_PATH, effectiveBase);
    const propsUrl = resolveAtlasAssetUrl(ENV_PROPS_RELATIVE_PATH, effectiveBase);

    const loadOne = (url) =>
      Promise.resolve()
        .then(() => loaderFn(url))
        .then((res) => {
          const img =
            res && typeof res === 'object' && 'ok' in res ? (res.ok ? res.image : null) : res;
          if (!img) {
            return { ok: false, image: null, reason: (res && res.reason) || 'ASSET_MISSING_OR_ERROR' };
          }
          return { ok: true, image: img, reason: null };
        })
        .catch(() => ({ ok: false, image: null, reason: 'ASSET_MISSING_OR_ERROR' }));

    const p = Promise.all([loadOne(tilesUrl), loadOne(propsUrl)]).then(([tRes, pRes]) => {
      inFlightPromise = null;
      const tilesOk = tRes.ok ? registerTilesSurface(tRes.image) : false;
      if (!tRes.ok) {
        tilesState = 'FALLBACK';
        tilesSurface = null;
        tilesReason = tRes.reason;
      }
      const propsOk = pRes.ok ? registerPropsSurface(pRes.image) : false;
      if (!pRes.ok) {
        propsState = 'FALLBACK';
        propsSurface = null;
        propsReason = pRes.reason;
      }
      return {
        ok: tilesOk && propsOk,
        tilesOk,
        propsOk,
        tilesState,
        propsState,
        tilesReason,
        propsReason,
        fromCache: false
      };
    });

    inFlightPromise = p;
    return p;
  }

  function ensureLoaded() {
    if (tilesState === 'UNLOADED' && propsState === 'UNLOADED' && !inFlightPromise) {
      void loadSheets();
    }
    return tilesState === 'READY' || propsState === 'READY';
  }

  function drawFloorTile(ctx, tileCode, tx, ty, mapOrTileset, dx, dy, dw = TERRAIN_TILE_W, dh = TERRAIN_TILE_H) {
    if (tilesState !== 'READY' || !tilesSurface || !ctx || typeof ctx.drawImage !== 'function') {
      return false;
    }
    const rect = getFloorTileCellRect(tileCode, tx, ty, mapOrTileset);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      tilesSurface,
      rect.sx,
      rect.sy,
      rect.sw,
      rect.sh,
      Math.round(dx),
      Math.round(dy),
      Math.round(dw),
      Math.round(dh)
    );
    return true;
  }

  function drawCliffStamp(
    ctx,
    kind,
    mask,
    variant,
    mapOrTileset,
    sxCenter,
    syCenter,
    tileW = TERRAIN_TILE_W,
    tileH = TERRAIN_TILE_H,
    alpha = 1
  ) {
    if (tilesState !== 'READY' || !tilesSurface || !ctx || typeof ctx.drawImage !== 'function') {
      return false;
    }
    const rect = getCliffCellRect(kind, mask, variant, mapOrTileset);
    const drawW = Math.round(tileW);
    const drawH = Math.round((rect.sh / rect.sw) * drawW);
    const offsetY =
      kind === 'cliff_front'
        ? Math.round(tileH * 0.62)
        : kind === 'step_lip'
          ? Math.round(tileH * 0.5)
          : Math.round(tileH * 0.5);

    ctx.imageSmoothingEnabled = false;
    if (alpha < 0.999 && typeof ctx.save === 'function' && typeof ctx.restore === 'function') {
      ctx.save();
      ctx.globalAlpha = (Number(ctx.globalAlpha) || 1) * alpha;
      ctx.drawImage(
        tilesSurface,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        Math.round(sxCenter - drawW * 0.5),
        Math.round(syCenter - offsetY),
        drawW,
        drawH
      );
      ctx.restore();
    } else {
      ctx.drawImage(
        tilesSurface,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        Math.round(sxCenter - drawW * 0.5),
        Math.round(syCenter - offsetY),
        drawW,
        drawH
      );
    }
    return true;
  }

  function drawDecorProp(ctx, propType, variant, sxCenter, syCenter) {
    if (propsState !== 'READY' || !propsSurface || !ctx || typeof ctx.drawImage !== 'function') {
      return false;
    }
    const rect = getDecorPropCellRect(propType, variant);
    if (!rect) return false;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      propsSurface,
      rect.sx,
      rect.sy,
      rect.sw,
      rect.sh,
      Math.round(sxCenter - rect.anchorX),
      Math.round(syCenter - rect.anchorY),
      rect.sw,
      rect.sh
    );
    return true;
  }

  function drawSolidProp(
    ctx,
    propType,
    mapOrTileset,
    sxCenter,
    syCenter,
    optionsArg = {}
  ) {
    if (propsState !== 'READY' || !propsSurface || !ctx || typeof ctx.drawImage !== 'function') {
      return null;
    }
    const rect = getSolidPropCellRect(
      propType,
      mapOrTileset,
      optionsArg.idx ?? 0,
      optionsArg.worldTime ?? 0
    );
    if (!rect) return null;
    const alpha = optionsArg.alpha !== undefined ? Number(optionsArg.alpha) : 1;
    const dx = Math.round(sxCenter - rect.anchorX);
    const dy = Math.round(syCenter - rect.anchorY);

    ctx.imageSmoothingEnabled = false;
    if (alpha < 0.999 && typeof ctx.save === 'function' && typeof ctx.restore === 'function') {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.drawImage(propsSurface, rect.sx, rect.sy, rect.sw, rect.sh, dx, dy, rect.sw, rect.sh);
      ctx.restore();
    } else {
      ctx.drawImage(propsSurface, rect.sx, rect.sy, rect.sw, rect.sh, dx, dy, rect.sw, rect.sh);
    }
    return {
      drawn: true,
      key: rect.key,
      width: rect.sw,
      height: rect.sh,
      anchorY: rect.anchorY
    };
  }

  function clearCache() {
    tilesState = 'UNLOADED';
    propsState = 'UNLOADED';
    tilesSurface = null;
    propsSurface = null;
    tilesReason = null;
    propsReason = null;
    inFlightPromise = null;
    loadAttempts = 0;
  }

  function setExternalEnabled(flag) {
    externalEnabled = Boolean(flag);
  }

  function getStats() {
    return {
      tilesState,
      propsState,
      tilesReady: tilesState === 'READY',
      propsReady: propsState === 'READY',
      tilesReason,
      propsReason,
      loadAttempts,
      externalEnabled
    };
  }

  return {
    loadSheets,
    ensureLoaded,
    registerLoadedSheets,
    isTilesReady: () => tilesState === 'READY',
    isPropsReady: () => propsState === 'READY',
    isReady: () => tilesState === 'READY' && propsState === 'READY',
    getFloorTileCellRect,
    getCliffCellRect,
    getDecorPropCellRect,
    getSolidPropCellRect,
    drawFloorTile,
    drawCliffStamp,
    drawDecorProp,
    drawSolidProp,
    clearCache,
    setExternalEnabled,
    getStats
  };
}

export const WorldTerrainAtlas = createWorldTerrainAtlas();
