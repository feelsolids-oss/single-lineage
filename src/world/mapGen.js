/* ==========================================================================
   mapGen.js - 발트라 연대기 JSON 맵 정의 기반 지형·포탈·스폰·오브젝트 빌더
   - 결정론적 시드 기반 타일(0..3) 및 오브젝트 배치, 스폰·포탈·도로 동선 보호
   ========================================================================== */

const PROP_PALETTES = Object.freeze({
  ash_woods: ['tree_dead', 'tree_oak', 'rock', 'tombstone'],
  valley_ruins: ['rock', 'ruin_pillar', 'tree_dead'],
  hellfire_waste: ['rock', 'ruin_pillar', 'tombstone', 'torch'],
  basalt_canyon: ['rock', 'wyrm_rib_fossil', 'ruin_pillar'],
  volcanic_lair: ['rock', 'ruin_pillar', 'torch'],
  wave_coast: ['tree_oak', 'rock', 'ruin_pillar'],
  default: ['tree_oak', 'rock']
});

const PROP_DEFAULT_RADIUS = Object.freeze({
  building_shop: 1.45,
  building_forge: 1.45,
  building_vault: 1.35,
  monument: 0.9,
  wyrm_rib_fossil: 0.7,
  ruin_pillar: 0.6,
  tree_oak: 0.55,
  tree_dead: 0.55,
  rock: 0.55,
  tombstone: 0.4,
  torch: 0.35
});

export const CLIFF_BITMASK = Object.freeze({
  NONE: 0,
  FRONT: 1, // 남쪽(ty + 1)이 바닥 타일인 전면 절벽 암벽 (cliff_front)
  RIDGE: 2, // 상단(북쪽) 절벽 능선 하이라이트 (cliff_ridge)
  EDGE_W: 4, // 서쪽(tx - 1) 바닥 경계 측면 암벽 음영 (cliff_edge)
  EDGE_E: 8 // 동쪽(tx + 1) 바닥 경계 측면 암벽 음영 (cliff_edge)
});

export const DECOR_PROP_THEMES = Object.freeze({
  field: Object.freeze([
    'ruin_pillar',
    'beast_skull',
    'bone_scatter',
    'cracked_slab',
    'dry_shrub'
  ]),
  dungeon: Object.freeze([
    'cracked_slab',
    'bone_scatter',
    'ruin_pillar',
    'extinguished_brazier'
  ]),
  canyon: Object.freeze([
    'wyrm_fossil_rib',
    'basalt_cracked_slab',
    'canyon_stone_step',
    'beast_skull',
    'bone_scatter'
  ]),
  volcanic_lair: Object.freeze([
    'ember_fissure',
    'charred_pillar_ruin',
    'cracked_slab',
    'extinguished_brazier'
  ]),
  sanctuary: Object.freeze(['paved_emblem', 'rune_boundary_stone'])
});

export function hashMapSeed(str = '') {
  const input = String(str || 'valtra_map');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 918273;
}

export function computeDeterministicTileHash(mapId = 'valtra_map', tx = 0, ty = 0, salt = 0) {
  let h = hashMapSeed(mapId) >>> 0;
  h ^= Math.imul((tx | 0) + 0x9e3779b9, 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 3266489917) >>> 0;
  h ^= Math.imul((ty | 0) + 0x85ebca6b, 668265263) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 374761393) >>> 0;
  h ^= Math.imul((salt | 0) + 0xc2b2ae35, 2654435761) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export function isMapTileWalkable(map, tx, ty, actorRadius = 0.34) {
  if (!map || typeof map !== 'object') return false;
  const width = Math.max(1, Math.floor(Number(map.width ?? map.size ?? 0)));
  const height = Math.max(1, Math.floor(Number(map.height ?? map.size ?? 0)));
  const ix = Math.floor(Number(tx));
  const iy = Math.floor(Number(ty));
  if (!Number.isFinite(ix) || !Number.isFinite(iy)) return false;
  if (ix < 0 || iy < 0 || ix >= width || iy >= height) return false;

  const wx = ix + 0.5;
  const wy = iy + 0.5;
  if (wx < 1.5 || wx > width - 1.5 || wy < 1.5 || wy > height - 1.5) {
    return false;
  }

  if (
    Array.isArray(map.collisionGrid) &&
    Array.isArray(map.collisionGrid[iy]) &&
    Boolean(map.collisionGrid[iy][ix])
  ) {
    return false;
  }

  const tileCode = map.tiles?.[iy]?.[ix];
  if (typeof tileCode === 'number' && (tileCode < 0 || tileCode >= 8)) {
    return false;
  }

  const props = Array.isArray(map.props) ? map.props : [];
  const safeActorR = Math.max(0, Number(actorRadius) || 0);
  for (let i = 0; i < props.length; i += 1) {
    const p = props[i];
    if (!p) continue;
    const r = (Number(p.radius) || 0.45) + safeActorR * 0.65;
    if (Math.hypot(wx - Number(p.x), wy - Number(p.y)) < r) {
      return false;
    }
  }
  return true;
}

export function resolveCliffPrimaryKind(mask = 0) {
  const m = Number(mask) | 0;
  if (m & CLIFF_BITMASK.FRONT) return 'cliff_front';
  if (m & (CLIFF_BITMASK.EDGE_W | CLIFF_BITMASK.EDGE_E)) return 'cliff_edge';
  if (m & CLIFF_BITMASK.RIDGE) return 'cliff_ridge';
  return null;
}

export function computeCliffAutotileLayer(map) {
  const width = Math.max(1, Math.floor(Number(map?.width ?? map?.size ?? 0)));
  const height = Math.max(1, Math.floor(Number(map?.height ?? map?.size ?? 0)));
  const walkableGrid = Array.from({ length: height }, (_, ty) =>
    Array.from({ length: width }, (__, tx) => isMapTileWalkable(map, tx, ty))
  );
  const isFloor = (x, y) =>
    x >= 0 && y >= 0 && x < width && y < height && walkableGrid[y][x] === true;
  const isWall = (x, y) =>
    x >= 0 && y >= 0 && x < width && y < height && walkableGrid[y][x] === false;

  const maskGrid = Array.from({ length: height }, () => Array(width).fill(0));
  const kindGrid = Array.from({ length: height }, () => Array(width).fill(null));
  const tiles = [];

  for (let ty = 0; ty < height; ty += 1) {
    for (let tx = 0; tx < width; tx += 1) {
      if (!isWall(tx, ty)) continue;
      let mask = CLIFF_BITMASK.NONE;
      if (isFloor(tx, ty + 1)) {
        mask |= CLIFF_BITMASK.FRONT;
      }
      if (ty === 0 || isFloor(tx, ty - 1)) {
        mask |= CLIFF_BITMASK.RIDGE;
      }
      if (isFloor(tx - 1, ty)) {
        mask |= CLIFF_BITMASK.EDGE_W;
      }
      if (isFloor(tx + 1, ty)) {
        mask |= CLIFF_BITMASK.EDGE_E;
      }
      if (mask === CLIFF_BITMASK.NONE) continue;
      const kind = resolveCliffPrimaryKind(mask);
      const variant = computeDeterministicTileHash(map?.id || 'valtra_map', tx, ty, 17) % 4;
      maskGrid[ty][tx] = mask;
      kindGrid[ty][tx] = kind;
      tiles.push({
        tx,
        ty,
        mask,
        kind,
        variant,
        hasFrontShadow: Boolean(mask & CLIFF_BITMASK.FRONT)
      });
    }
  }

  return {
    maskGrid,
    kindGrid,
    tiles
  };
}

export function resolveDecorThemeKey(map = {}) {
  const id = String(map?.id || '').trim().toLowerCase();
  const type = String(map?.type || '').trim().toLowerCase();
  const tileset = String(map?.tileset || '').trim().toLowerCase();
  if (map?.safe || map?.isSafeZone || type === 'town' || map?.warZone || id === 'sanctuary_citadel') {
    return 'sanctuary';
  }
  if (tileset === 'volcanic_lair' || id === 'ashen_wyrm_lair') {
    return 'volcanic_lair';
  }
  if (tileset === 'basalt_canyon' || id === 'black_scale_canyon') {
    return 'canyon';
  }
  if (type === 'dungeon' || id.includes('crypt') || id.includes('abyss_altar')) {
    return 'dungeon';
  }
  return 'field';
}

export function generateDeterministicDecorProps(map = {}) {
  const width = Math.max(1, Math.floor(Number(map.width ?? map.size ?? 0)));
  const height = Math.max(1, Math.floor(Number(map.height ?? map.size ?? 0)));
  const mapId = String(map.id || 'valtra_map');
  const themeKey = resolveDecorThemeKey(map);
  const palette = DECOR_PROP_THEMES[themeKey] || DECOR_PROP_THEMES.field;
  const portals = Array.isArray(map.portals) ? map.portals : [];
  const npcs = Array.isArray(map.npcs) ? map.npcs : [];
  const solidProps = Array.isArray(map.props) ? map.props : [];
  const spawnX = Number(map.spawnX ?? width * 0.5);
  const spawnY = Number(map.spawnY ?? height * 0.5);
  const altar = map.altar && typeof map.altar === 'object' ? map.altar : null;

  const candidates = [];
  let totalWalkableTiles = 0;

  for (let ty = 1; ty < height - 1; ty += 1) {
    for (let tx = 1; tx < width - 1; tx += 1) {
      if (!isMapTileWalkable(map, tx, ty)) continue;
      totalWalkableTiles += 1;
      const wx = tx + 0.5;
      const wy = ty + 0.5;

      // 포탈 반경 2.5타일 이내 제외
      if (portals.some((pt) => Math.hypot(wx - Number(pt.x), wy - Number(pt.y)) <= 2.5)) {
        continue;
      }
      // 스폰 지점 직근 보호
      if (Math.hypot(wx - spawnX, wy - spawnY) <= 2.2) {
        continue;
      }
      // 결의의 성소 중앙 각인의 제단 반경 4.0타일 이내 제외
      if (
        altar &&
        Math.hypot(wx - Number(altar.x), wy - Number(altar.y)) <=
          Math.max(4.0, (Number(altar.radius) || 3.5) + 0.5)
      ) {
        continue;
      }
      // 마을 상점·대장간·창고·기념비·NPC 중심부 제외
      if (npcs.some((n) => Math.hypot(wx - Number(n.x), wy - Number(n.y)) <= 2.6)) {
        continue;
      }
      if (
        (map.safe || map.isSafeZone) &&
        Math.hypot(wx - width * 0.5, wy - height * 0.5) <= 3.2
      ) {
        continue;
      }
      // 기존 충돌 오브젝트와 시각 겹침 방지
      if (
        solidProps.some(
          (p) => Math.hypot(wx - Number(p.x), wy - Number(p.y)) <= (Number(p.radius) || 0.5) + 0.75
        )
      ) {
        continue;
      }

      const h = computeDeterministicTileHash(mapId, tx, ty, 53);
      candidates.push({ tx, ty, wx, wy, h });
    }
  }

  if (totalWalkableTiles === 0 || candidates.length === 0) {
    return [];
  }

  // 맵별 시드로 4.6% ~ 6.4% 목표 밀도(4~7% 규격 내) 결정론적 산출
  const densitySeed = hashMapSeed(`${mapId}:decor_density`);
  const targetRatio = 0.048 + ((densitySeed % 15) / 1000); // 0.048 ~ 0.062
  const targetCount = Math.max(
    1,
    Math.min(candidates.length, Math.round(totalWalkableTiles * targetRatio))
  );

  // 해시 상위 후보 선택 후 인접 1타일 과밀 방지 필터 + 부족분 보충으로 정확한 밀도 보장
  const sorted = [...candidates].sort((a, b) => a.h - b.h || a.ty - b.ty || a.tx - b.tx);
  const selected = [];
  const occupiedKey = new Set();

  for (let i = 0; i < sorted.length && selected.length < targetCount; i += 1) {
    const c = sorted[i];
    let hasNeighbor = false;
    for (let dy = -1; dy <= 1 && !hasNeighbor; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (occupiedKey.has(`${c.tx + dx},${c.ty + dy}`)) {
          hasNeighbor = true;
          break;
        }
      }
    }
    if (hasNeighbor) continue;
    occupiedKey.add(`${c.tx},${c.ty}`);
    selected.push(c);
  }

  for (let i = 0; i < sorted.length && selected.length < targetCount; i += 1) {
    const c = sorted[i];
    if (occupiedKey.has(`${c.tx},${c.ty}`)) continue;
    occupiedKey.add(`${c.tx},${c.ty}`);
    selected.push(c);
  }

  selected.sort((a, b) => a.ty - b.ty || a.tx - b.tx);

  return selected.map((c) => {
    const typeHash = computeDeterministicTileHash(mapId, c.tx, c.ty, 97);
    const offsetHash = computeDeterministicTileHash(mapId, c.tx, c.ty, 131);
    const propType = palette[typeHash % palette.length];
    const jitterX = (((offsetHash & 0xff) / 255) - 0.5) * 0.24;
    const jitterY = ((((offsetHash >>> 8) & 0xff) / 255) - 0.5) * 0.24;
    return Object.freeze({
      type: propType,
      theme: themeKey,
      tx: c.tx,
      ty: c.ty,
      x: Number((c.wx + jitterX).toFixed(2)),
      y: Number((c.wy + jitterY).toFixed(2)),
      variant: (typeHash >>> 8) % 4,
      collidable: false,
      radius: 0
    });
  });
}

function createSeededRng(seedValue) {
  let seed = (Number(seedValue) >>> 0) || 918273;
  return function nextRand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.0001) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function generateProceduralTiles({
  width,
  height,
  safe,
  tileset,
  spawnX,
  spawnY,
  bossSpawnX,
  bossSpawnY,
  portals,
  spawnZones,
  plazaBounds
}) {
  const tiles = Array.from({ length: height }, () => Array(width).fill(0));

  if (safe) {
    const minX = Math.floor(Number(plazaBounds?.minX ?? width * 0.3));
    const maxX = Math.ceil(Number(plazaBounds?.maxX ?? width * 0.7));
    const minY = Math.floor(Number(plazaBounds?.minY ?? height * 0.3));
    const maxY = Math.ceil(Number(plazaBounds?.maxY ?? height * 0.7));
    const midX = Math.round((minX + maxX) * 0.5);
    const midY = Math.round((minY + maxY) * 0.5);

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
          tiles[y][x] = 1;
        } else if (
          (Math.abs(x - midX) <= 1 && y >= 3 && y <= height - 4) ||
          (Math.abs(y - midY) <= 1 && x >= 3 && x <= width - 4)
        ) {
          tiles[y][x] = 2;
        } else if (
          portals.some((pt) => distToSegment(x, y, midX, midY, pt.x, pt.y) <= 1.25)
        ) {
          tiles[y][x] = 2;
        }
      }
    }
    return tiles;
  }

  // 필드 / 던전형 타일 생성
  const roadSegments = [];
  let prevPoint = { x: spawnX, y: spawnY };
  for (const pt of portals) {
    roadSegments.push([spawnX, spawnY, pt.x, pt.y]);
  }
  for (const sz of spawnZones) {
    roadSegments.push([prevPoint.x, prevPoint.y, sz.cx, sz.cy]);
    prevPoint = { x: sz.cx, y: sz.cy };
  }
  if (bossSpawnX !== null && bossSpawnY !== null) {
    roadSegments.push([prevPoint.x, prevPoint.y, bossSpawnX, bossSpawnY]);
  }

  const isHellfire = tileset === 'hellfire_waste' || tileset === 'volcanic_lair';

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const nearSpawn = Math.hypot(x - spawnX, y - spawnY) < 3.4;
      const nearPortal = portals.some((pt) => Math.hypot(x - pt.x, y - pt.y) < 3.4);
      const nearBoss =
        bossSpawnX !== null &&
        bossSpawnY !== null &&
        Math.hypot(x - bossSpawnX, y - bossSpawnY) < 4.5;

      if (nearSpawn || nearPortal) {
        tiles[y][x] = 1;
      } else if (nearBoss) {
        tiles[y][x] = 3;
      } else if (
        roadSegments.some(([x1, y1, x2, y2]) => distToSegment(x, y, x1, y1, x2, y2) <= 1.2)
      ) {
        tiles[y][x] = 2;
      } else if (
        isHellfire &&
        spawnZones.some((sz) => Math.hypot(x - sz.cx, y - sz.cy) < 2.6)
      ) {
        tiles[y][x] = 3;
      } else {
        tiles[y][x] = 0;
      }
    }
  }

  return tiles;
}

export function resolveMapMonsterSyncMode(mapDef = {}) {
  const safe = Boolean(mapDef?.safe ?? mapDef?.isSafeZone ?? mapDef?.type === 'town');
  if (safe) return 'local';
  if (mapDef?.monsterSyncMode === 'local') return 'local';
  return 'shared';
}

export function buildMapFromDefinition(mapDef = {}) {
  const width = Math.max(10, Math.floor(Number(mapDef.width ?? mapDef.size ?? 32)));
  const height = Math.max(10, Math.floor(Number(mapDef.height ?? mapDef.size ?? width)));
  const size = Math.max(width, height);
  const safe = Boolean(mapDef.safe ?? mapDef.isSafeZone ?? mapDef.type === 'town');
  const spawnX = Number(mapDef.spawnX ?? width * 0.5);
  const spawnY = Number(mapDef.spawnY ?? height * 0.5);
  const bossSpawnX =
    mapDef.bossSpawnX !== undefined && mapDef.bossSpawnX !== null
      ? Number(mapDef.bossSpawnX)
      : null;
  const bossSpawnY =
    mapDef.bossSpawnY !== undefined && mapDef.bossSpawnY !== null
      ? Number(mapDef.bossSpawnY)
      : null;
  const tileset = mapDef.tileset || 'default';

  const portals = Array.isArray(mapDef.portals)
    ? mapDef.portals.map((p) => {
        const destMap = p.toMap || p.targetMap || 'whisper_isle';
        const destX = Number(p.toX ?? p.targetX ?? 10);
        const destY = Number(p.toY ?? p.targetY ?? 10);
        return {
          id: p.id || `portal_to_${destMap}`,
          name: p.name || '이동 포탈',
          subLabel: p.subLabel || '[지역 이동]',
          x: Number(p.x),
          y: Number(p.y),
          toMap: destMap,
          toX: destX,
          toY: destY,
          targetMap: destMap,
          targetX: destX,
          targetY: destY
        };
      })
    : [];

  const rawSpawns = Array.isArray(mapDef.spawns)
    ? mapDef.spawns
    : Array.isArray(mapDef.spawnZones)
      ? mapDef.spawnZones
      : [];

  const spawnZones = rawSpawns.map((s) => ({
    monsterId: s.monsterId,
    count: Math.max(1, Math.floor(Number(s.count) || 1)),
    respawnSec: Number(s.respawnSec ?? 6.5),
    cx: Number(s.area?.cx ?? s.cx ?? width * 0.5),
    cy: Number(s.area?.cy ?? s.cy ?? height * 0.5),
    spread: Number(s.area?.spread ?? s.spread ?? 5.5)
  }));

  const hasExplicitTiles =
    Array.isArray(mapDef.tiles) &&
    mapDef.tiles.length === height &&
    mapDef.tiles.every((row) => Array.isArray(row) && row.length === width);

  const tiles = hasExplicitTiles
    ? mapDef.tiles.map((row) => [...row])
    : generateProceduralTiles({
        width,
        height,
        safe,
        tileset,
        spawnX,
        spawnY,
        bossSpawnX,
        bossSpawnY,
        portals,
        spawnZones,
        plazaBounds: mapDef.plazaBounds
      });

  const npcs = Array.isArray(mapDef.npcs)
    ? mapDef.npcs.map((n) => ({ ...n }))
    : [];

  const props = Array.isArray(mapDef.props)
    ? mapDef.props.map((p) => ({
        ...p,
        radius: Number(p.radius ?? PROP_DEFAULT_RADIUS[p.type] ?? 0.55)
      }))
    : [];

  const propCount = Math.max(
    0,
    Math.floor(
      Number(mapDef.propCount ?? (safe ? 0 : Math.floor((width * height) / 22)))
    )
  );

  if (propCount > 0) {
    const seedVal = mapDef.seed ?? hashMapSeed(mapDef.id);
    const rand = createSeededRng(seedVal);
    const palette = PROP_PALETTES[tileset] || PROP_PALETTES.default;
    const maxAttempts = propCount * 6;
    let placed = 0;

    for (let i = 0; i < maxAttempts && placed < propCount; i += 1) {
      const px = 3 + rand() * Math.max(4, width - 6);
      const py = 3 + rand() * Math.max(4, height - 6);
      const tx = Math.floor(px);
      const ty = Math.floor(py);

      const tileCode = tiles[ty]?.[tx];
      if (tileCode === 1 || tileCode === 2) continue;

      if (Math.hypot(px - spawnX, py - spawnY) < 4.8) continue;
      if (portals.some((pt) => Math.hypot(px - pt.x, py - pt.y) < 4.8)) continue;
      if (
        bossSpawnX !== null &&
        bossSpawnY !== null &&
        Math.hypot(px - bossSpawnX, py - bossSpawnY) < 5.0
      ) {
        continue;
      }

      if (props.some((p) => Math.hypot(p.x - px, p.y - py) < 2.2)) continue;
      if (npcs.some((n) => Math.hypot(n.x - px, n.y - py) < 2.2)) continue;

      const chosenType = palette[Math.floor(rand() * palette.length)];
      props.push({
        type: chosenType,
        x: Number(px.toFixed(2)),
        y: Number(py.toFixed(2)),
        radius: PROP_DEFAULT_RADIUS[chosenType] ?? 0.55
      });
      placed += 1;
    }
  }

  const explicitNoBoss =
    safe ||
    mapDef.hasBoss === false ||
    mapDef.bossMonsterId === null ||
    mapDef.bossMonsterId === '' ||
    (mapDef.killsForBoss !== undefined &&
      (mapDef.killsForBoss === null || Number(mapDef.killsForBoss) <= 0));
  const resolvedBossId = explicitNoBoss ? null : (mapDef.bossMonsterId ?? 'ember_tomb_lord');
  const resolvedKillsForBoss = explicitNoBoss
    ? 0
    : Math.max(1, Number(mapDef.killsForBoss ?? 500));
  const hasBoss = Boolean(!safe && resolvedBossId && resolvedKillsForBoss > 0);

  const monsterSyncMode = resolveMapMonsterSyncMode({ ...mapDef, safe });
  const rawAltar = mapDef.altar && typeof mapDef.altar === 'object' ? mapDef.altar : null;
  const altar = rawAltar
    ? {
        id: String(rawAltar.id || 'altar_of_imprint'),
        name: String(rawAltar.name || '각인의 제단'),
        x: Number.isFinite(Number(rawAltar.x)) ? Number(rawAltar.x) : width * 0.5,
        y: Number.isFinite(Number(rawAltar.y)) ? Number(rawAltar.y) : height * 0.5,
        radius: Math.max(1.0, Number(rawAltar.radius ?? 3.5) || 3.5)
      }
    : null;

  const builtMap = {
    id: mapDef.id,
    name: mapDef.name,
    type: mapDef.type || (safe ? 'town' : 'field'),
    tileset,
    safe,
    isSafeZone: safe,
    warZone: Boolean(mapDef.warZone),
    altar,
    monsterSyncMode,
    width,
    height,
    size,
    spawnX,
    spawnY,
    hasBoss,
    bossSpawnX: hasBoss ? bossSpawnX : null,
    bossSpawnY: hasBoss ? bossSpawnY : null,
    bossMonsterId: resolvedBossId,
    killsForBoss: resolvedKillsForBoss,
    recommendedLevel: mapDef.recommendedLevel || null,
    zoneTag: mapDef.zoneTag || null,
    sortOrder: Number.isFinite(Number(mapDef.sortOrder)) ? Number(mapDef.sortOrder) : null,
    bgm: mapDef.bgm || null,
    ambient: mapDef.ambient || null,
    tiles,
    props,
    npcs,
    portals,
    spawns: Array.isArray(mapDef.spawns) ? mapDef.spawns.map((s) => ({ ...s })) : [],
    spawnZones
  };

  const cliffLayer = computeCliffAutotileLayer(builtMap);
  const decorProps = generateDeterministicDecorProps(builtMap);
  builtMap.cliffMaskGrid = cliffLayer.maskGrid;
  builtMap.cliffKindGrid = cliffLayer.kindGrid;
  builtMap.cliffTiles = cliffLayer.tiles;
  builtMap.decorProps = decorProps;
  builtMap.isWalkable = (tx, ty) => isMapTileWalkable(builtMap, tx, ty);

  return builtMap;
}
