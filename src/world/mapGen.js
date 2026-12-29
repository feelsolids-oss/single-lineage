/* ==========================================================================
   mapGen.js - 발트라 연대기 JSON 맵 정의 기반 지형·포탈·스폰·오브젝트 빌더
   - 결정론적 시드 기반 타일(0..3) 및 오브젝트 배치, 스폰·포탈·도로 동선 보호
   ========================================================================== */

const PROP_PALETTES = Object.freeze({
  ash_woods: ['tree_dead', 'tree_oak', 'rock', 'tombstone'],
  valley_ruins: ['rock', 'ruin_pillar', 'tree_dead'],
  hellfire_waste: ['rock', 'ruin_pillar', 'tombstone', 'torch'],
  wave_coast: ['tree_oak', 'rock', 'ruin_pillar'],
  default: ['tree_oak', 'rock']
});

const PROP_DEFAULT_RADIUS = Object.freeze({
  building_shop: 1.45,
  building_forge: 1.45,
  building_vault: 1.35,
  monument: 0.9,
  ruin_pillar: 0.6,
  tree_oak: 0.55,
  tree_dead: 0.55,
  rock: 0.55,
  tombstone: 0.4,
  torch: 0.35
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

  const isHellfire = tileset === 'hellfire_waste';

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
    : Math.max(1, Number(mapDef.killsForBoss ?? 18));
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

  return {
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
}
