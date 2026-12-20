/* ==========================================================================
   entities.js - 엔티티(플레이어·몬스터·NPC·투사체·바닥 드롭·이펙트) 및 충돌/이동 모듈
   - 맵 전환, 몬스터/보스 스폰·리스폰·AI 갱신, 구조물 충돌·끼임 탈출, 아이소메트릭 이동
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { SoundEngine } from '../audio/soundEngine.js';
import { StorageService } from '../net/storage.js';
import { SessionManager } from '../net/session.js';
import { createMonsterState, updateMonsterAI } from '../ai/monsterAI.js';
import { PowerSaveManager } from '../core/powerSave.js';

export const PLAYER_COLLISION_RADIUS = 0.34;
const COLLISION_SKIN_EPS = 0.025;
const STUCK_WATCHDOG_SEC = 0.6;
const STUCK_MIN_DISP = 0.05;

export function createEntitiesDomain(ctx = {}) {
  const state = ctx.state || {};
  const actions = ctx.actions || {};

  if (state.player === undefined) state.player = null;
  if (state.derivedStats === undefined) state.derivedStats = null;
  if (!state.actorState) {
    state.actorState = {
      facing: 1,
      pose: 'idle',
      animTimer: 0,
      attackAnimTimer: 0,
      attackCooldown: 0,
      primarySkillCd: 0,
      secondarySkillCd: 0,
      potionCd: 0,
      portalCd: 0,
      moveTarget: null,
      targetMonster: null,
      interactTarget: null,
      autoHunt: false,
      hitFlashTimer: 0
    };
  }
  if (!state.stuckWatchdog) {
    state.stuckWatchdog = {
      timer: 0,
      anchorX: 0,
      anchorY: 0,
      collisionTicks: 0,
      hadCollisionThisTick: false,
      cooldown: 0,
      initialized: false
    };
  }
  if (!state.groundDropsByMap) state.groundDropsByMap = new Map();
  if (!state.monsters) state.monsters = [];
  if (!state.respawnQueue) state.respawnQueue = [];
  if (!state.projectiles) state.projectiles = [];
  if (!state.groundDrops) state.groundDrops = [];
  if (!state.floatingTexts) state.floatingTexts = [];
  if (!state.particles) state.particles = [];
  if (!state.groundEffects) state.groundEffects = [];
  if (state.forestBossKillGauge === undefined) state.forestBossKillGauge = 0;

  function toIso(wx, wy) {
    if (actions.worldToIso) return actions.worldToIso(wx, wy);
    return { ix: (wx - wy) * 42, iy: (wx + wy) * 21 };
  }

  function normalizeMapId(mapId) {
    if (mapId === 'village') return 'whisper_isle';
    if (mapId === 'forest') return 'ash_forest';
    return mapId || 'whisper_isle';
  }

  function getMapDrops(mapId) {
    const normId = normalizeMapId(mapId);
    if (!state.groundDropsByMap.has(normId)) {
      state.groundDropsByMap.set(normId, []);
    }
    return state.groundDropsByMap.get(normId);
  }

  function getGroundDropCount(mapId = state.player?.mapId) {
    if (!mapId) return 0;
    const normId = normalizeMapId(mapId);
    const list = state.groundDropsByMap.get(normId);
    return Array.isArray(list) ? list.length : 0;
  }

  function isPointInSafePad(map, wx, wy) {
    if (!map) return false;
    if (map.isSafeZone || map.safe) return true;
    if (
      Number.isFinite(map.spawnX) &&
      Number.isFinite(map.spawnY) &&
      Math.hypot(wx - map.spawnX, wy - map.spawnY) < 3.5
    ) {
      return true;
    }
    if (Array.isArray(map.portals)) {
      for (let i = 0; i < map.portals.length; i++) {
        const pt = map.portals[i];
        if (Math.hypot(wx - pt.x, wy - pt.y) < 3.5) {
          return true;
        }
      }
    }
    return false;
  }

  function buildPresenceProfile() {
    const player = state.player;
    if (!player) return null;
    const polyActive =
      player.polymorph?.activeId && player.polymorph.remainSec > 0
        ? player.polymorph.activeId
        : null;
    return {
      name: player.nickname,
      classId: player.classId,
      polyId: polyActive,
      level: player.level,
      map: player.mapId,
      x: Number(player.x.toFixed(2)),
      y: Number(player.y.toFixed(2)),
      dir: state.actorState.facing,
      anim: state.actorState.pose
    };
  }

  function enterMap(mapId, spawnX, spawnY, silent = false) {
    const player = state.player;
    if (!player) return;
    const normId = normalizeMapId(mapId);
    const map = GameData.MAPS[normId] || GameData.MAPS.whisper_isle;
    player.mapId = map.id;
    player.x = Number.isFinite(Number(spawnX)) ? Number(spawnX) : map.spawnX;
    player.y = Number.isFinite(Number(spawnY)) ? Number(spawnY) : map.spawnY;

    state.actorState.moveTarget = null;
    state.actorState.targetMonster = null;
    state.actorState.interactTarget = null;
    state.actorState.portalCd = 1.2;
    actions.resetMovementInputs?.({ clearTargets: true });
    ensurePlayerUnstuck(map);
    state.stuckWatchdog.anchorX = player.x;
    state.stuckWatchdog.anchorY = player.y;
    state.stuckWatchdog.initialized = true;
    state.projectiles = [];
    state.groundDrops = getMapDrops(map.id);
    state.monsters = [];
    state.respawnQueue = [];
    state.groundEffects = [];

    if (!map.isSafeZone) {
      state.forestBossKillGauge = 0;
      initForestMonsters(map);
      if (!silent) {
        const bossTpl =
          GameData.MONSTERS[map.bossMonsterId || 'ember_tomb_lord'] ||
          GameData.MONSTERS.ember_tomb_lord;
        actions.log?.(
          `[${map.name}] 전투 지역에 진입했습니다. 몬스터 처치 시 보스 '${bossTpl?.name || '잿불왕 무덤군주'}'가 출현합니다!`,
          'warn'
        );
      }
    } else if (!silent) {
      actions.log?.(`[${map.name}] 안전지대에 도착했습니다. 체력과 마나가 빠르게 회복됩니다.`, 'exp');
    }

    if (state.camera) {
      const { ix, iy } = toIso(player.x, player.y);
      state.camera.isoX = ix;
      state.camera.isoY = iy;
    }

    spawnBurstParticles(player.x, player.y, '#60a5fa', 18);
    if (state.session) {
      SessionManager.recordPositionSnapshot(player, state.session.secretCode);
    }
    state.lastSnapshotX = player.x;
    state.lastSnapshotY = player.y;
    state.lastSnapshotMap = player.mapId;
    if (state.activeCharacterId) {
      state.net?.PresenceManager?.updateState(buildPresenceProfile());
    }
    state.callbacks?.onHudUpdate?.();
  }

  function initForestMonsters(map) {
    let uid = 1;
    (map.spawnZones || []).forEach((zone) => {
      for (let i = 0; i < zone.count; i++) {
        spawnMonsterInZone(zone, `mob_${map.id}_${uid++}`, map);
      }
    });
  }

  function findWalkablePointNear(map, cx, cy, spread) {
    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    for (let attempt = 0; attempt < 18; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.random() * spread;
      const wx = Math.max(2.5, Math.min(maxW - 2.5, cx + Math.cos(ang) * dist));
      const wy = Math.max(2.5, Math.min(maxH - 2.5, cy + Math.sin(ang) * dist));
      if (!map.isSafeZone && isPointInSafePad(map, wx, wy)) continue;
      if (!isBlockedByProp(map, wx, wy, 0.45)) {
        return { x: wx, y: wy };
      }
    }
    return { x: cx, y: cy };
  }

  function spawnMonsterInZone(zone, uid, targetMap = null) {
    const map = targetMap || GameData.MAPS[state.player?.mapId] || GameData.MAPS.ash_forest;
    const tpl = GameData.MONSTERS[zone.monsterId];
    if (!tpl || !map) return null;
    const pos = findWalkablePointNear(map, zone.cx, zone.cy, zone.spread);

    const mob = createMonsterState(
      tpl,
      { x: pos.x, y: pos.y, homeX: zone.cx, homeY: zone.cy },
      uid,
      {
        zoneRef: zone,
        facing: Math.random() < 0.5 ? -1 : 1,
        animTimer: Math.random() * 2,
        attackCd: 0.35 + Math.random() * 0.45,
        idleTimer: 1.0 + Math.random() * 2.2
      }
    );
    state.monsters.push(mob);
    return mob;
  }

  function spawnFieldBoss() {
    const player = state.player;
    const map = GameData.MAPS[player?.mapId];
    if (!map || map.isSafeZone) return;
    if (state.monsters.some((m) => m.tpl.isBoss)) return;

    const bossId = map.bossMonsterId || 'ember_tomb_lord';
    const tpl = GameData.MONSTERS[bossId] || GameData.MONSTERS.ember_tomb_lord;
    if (!tpl) return;

    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const altarX = Number(map.bossSpawnX ?? maxW * 0.72);
    const altarY = Number(map.bossSpawnY ?? maxH * 0.72);
    const distToAltar = Math.hypot(player.x - altarX, player.y - altarY);
    let bx = altarX;
    let by = altarY;
    if (distToAltar > 16) {
      const pos = findWalkablePointNear(
        map,
        Math.min(maxW - 4, player.x + 5.5),
        Math.min(maxH - 4, player.y + 5.5),
        3.0
      );
      bx = pos.x;
      by = pos.y;
    }

    const boss = createMonsterState(
      tpl,
      { x: bx, y: by, homeX: bx, homeY: by },
      `boss_${Date.now()}`,
      {
        facing: -1,
        attackCd: 0.5,
        idleTimer: 1.5
      }
    );

    state.monsters.push(boss);
    SoundEngine.playBossSpawn();
    actions.triggerShake?.(11, 0.45);
    actions.triggerScreenFlash?.('rgba(220, 38, 38, 1)', 0.35);
    spawnBurstParticles(bx, by, '#ef4444', 36);
    state.groundEffects.push({
      type: 'meteor_ring',
      x: bx,
      y: by,
      radius: 3.2,
      life: 0.8,
      maxLife: 0.8,
      color: '#ef4444'
    });

    const msg = `☠ [필드 보스 출현] ${map.name}에 '${tpl.name}'가 강림했습니다! 미니맵의 노란 해골 표식을 확인하세요!`;
    actions.log?.(msg, 'warn');
    if (state.session) {
      StorageService.pushGlobalNotice(state.session.secretCode, msg, 'red');
    }
  }

  function findPropOverlap(map, wx, wy, actorRadius = PLAYER_COLLISION_RADIUS) {
    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const minB = 1.5;
    const maxBX = maxW - 1.5;
    const maxBY = maxH - 1.5;
    let deepest = null;

    if (wx < minB) {
      deepest = { type: 'bound', pushX: minB - wx, pushY: 0, depth: minB - wx, nx: 1, ny: 0 };
    } else if (wx > maxBX) {
      deepest = { type: 'bound', pushX: maxBX - wx, pushY: 0, depth: wx - maxBX, nx: -1, ny: 0 };
    }
    if (wy < minB) {
      const d = minB - wy;
      if (!deepest || d > deepest.depth) deepest = { type: 'bound', pushX: 0, pushY: d, depth: d, nx: 0, ny: 1 };
    } else if (wy > maxBY) {
      const d = wy - maxBY;
      if (!deepest || d > deepest.depth) deepest = { type: 'bound', pushX: 0, pushY: -d, depth: d, nx: 0, ny: -1 };
    }

    const props = map.props || [];
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      const r = (p.radius || 0.45) + actorRadius * 0.65;
      const dx = wx - p.x;
      const dy = wy - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist < r) {
        const depth = r - dist;
        const nx = dist > 1e-4 ? dx / dist : 1;
        const ny = dist > 1e-4 ? dy / dist : 0;
        if (!deepest || depth > deepest.depth) {
          deepest = { type: 'prop', prop: p, pushX: nx * depth, pushY: ny * depth, depth, nx, ny };
        }
      }
    }
    return deepest;
  }

  function isBlockedByProp(map, wx, wy, actorRadius = 0.4) {
    return findPropOverlap(map, wx, wy, actorRadius) !== null;
  }

  function ensurePlayerUnstuck(targetMap = null) {
    const player = state.player;
    if (!player) return { unstuck: false, moved: false };
    const map = targetMap || GameData.MAPS[player.mapId];
    if (!map) return { unstuck: false, moved: false };
    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const clampX = (v) => Math.max(1.55, Math.min(maxW - 1.55, v));
    const clampY = (v) => Math.max(1.55, Math.min(maxH - 1.55, v));

    if (!Number.isFinite(player.x) || !Number.isFinite(player.y)) {
      player.x = map.spawnX;
      player.y = map.spawnY;
    }

    const triggerRadius = Math.max(0.24, PLAYER_COLLISION_RADIUS - COLLISION_SKIN_EPS);
    const initialOverlap = findPropOverlap(map, player.x, player.y, triggerRadius);
    if (!initialOverlap) {
      return { unstuck: false, moved: false, x: player.x, y: player.y };
    }

    let cx = clampX(player.x);
    let cy = clampY(player.y);
    for (let iter = 0; iter < 6; iter++) {
      let sumX = 0;
      let sumY = 0;
      let hit = false;
      const props = map.props || [];
      for (let i = 0; i < props.length; i++) {
        const p = props[i];
        const r = (p.radius || 0.45) + PLAYER_COLLISION_RADIUS * 0.65 + COLLISION_SKIN_EPS;
        const dx = cx - p.x;
        const dy = cy - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist < r) {
          hit = true;
          const nx = dist > 1e-4 ? dx / dist : Math.cos(iter * 1.1);
          const ny = dist > 1e-4 ? dy / dist : Math.sin(iter * 1.1);
          const push = r - dist + 0.015;
          sumX += nx * push;
          sumY += ny * push;
        }
      }
      if (!hit) break;
      cx = clampX(cx + sumX);
      cy = clampY(cy + sumY);
      if (!isBlockedByProp(map, cx, cy, PLAYER_COLLISION_RADIUS)) {
        player.x = cx;
        player.y = cy;
        return { unstuck: true, moved: true, method: 'mtv', x: cx, y: cy };
      }
    }

    const origX = clampX(player.x);
    const origY = clampY(player.y);
    for (let radius = 0.25; radius <= 8.0; radius += 0.25) {
      const samples = radius < 2.0 ? 16 : 24;
      let best = null;
      let bestDist = Infinity;
      for (let s = 0; s < samples; s++) {
        const ang = (s / samples) * Math.PI * 2;
        const tx = clampX(origX + Math.cos(ang) * radius);
        const ty = clampY(origY + Math.sin(ang) * radius);
        if (!isBlockedByProp(map, tx, ty, PLAYER_COLLISION_RADIUS + COLLISION_SKIN_EPS)) {
          const d = Math.hypot(tx - origX, ty - origY);
          if (d < bestDist) {
            bestDist = d;
            best = { x: tx, y: ty };
          }
        }
      }
      if (best) {
        player.x = best.x;
        player.y = best.y;
        return { unstuck: true, moved: true, method: 'spiral', x: best.x, y: best.y };
      }
    }

    const safePt = findWalkablePointNear(map, map.spawnX, map.spawnY, 3.0);
    player.x = safePt.x;
    player.y = safePt.y;
    return { unstuck: true, moved: true, method: 'spawn_fallback', x: player.x, y: player.y };
  }

  function nudgePlayerFromStuck(map, dirX = 0, dirY = 0) {
    const player = state.player;
    const actorState = state.actorState;
    if (!player || !map) return false;
    const escaped = ensurePlayerUnstuck(map);
    if (escaped.moved) return true;

    if (
      actorState.moveTarget &&
      isBlockedByProp(map, actorState.moveTarget.x, actorState.moveTarget.y, PLAYER_COLLISION_RADIUS) &&
      Math.hypot(actorState.moveTarget.x - player.x, actorState.moveTarget.y - player.y) <= 2.4
    ) {
      actorState.moveTarget = null;
      return false;
    }

    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const clampX = (v) => Math.max(1.55, Math.min(maxW - 1.55, v));
    const clampY = (v) => Math.max(1.55, Math.min(maxH - 1.55, v));
    const dLen = Math.hypot(dirX, dirY);
    const ux = dLen > 1e-4 ? dirX / dLen : 0;
    const uy = dLen > 1e-4 ? dirY / dLen : 0;

    let best = null;
    let bestScore = -Infinity;
    for (let radius = 0.42; radius <= 2.2; radius += 0.32) {
      for (let s = 0; s < 16; s++) {
        const ang = (s / 16) * Math.PI * 2;
        const tx = clampX(player.x + Math.cos(ang) * radius);
        const ty = clampY(player.y + Math.sin(ang) * radius);
        if (Math.hypot(tx - player.x, ty - player.y) < 0.25) continue;
        if (!isBlockedByProp(map, tx, ty, PLAYER_COLLISION_RADIUS + COLLISION_SKIN_EPS)) {
          const align = dLen > 1e-4 ? Math.cos(ang) * ux + Math.sin(ang) * uy : 0;
          const score = align * 1.4 - radius * 0.45;
          if (score > bestScore) {
            bestScore = score;
            best = { x: tx, y: ty };
          }
        }
      }
      if (best) break;
    }

    if (best) {
      player.x = best.x;
      player.y = best.y;
      return true;
    }
    return false;
  }

  function updateRespawnQueue(map, dt) {
    if (map && !map.isSafeZone) {
      for (let i = state.respawnQueue.length - 1; i >= 0; i--) {
        state.respawnQueue[i].timer -= dt;
        if (state.respawnQueue[i].timer <= 0) {
          spawnMonsterInZone(state.respawnQueue[i].zone, undefined, map);
          state.respawnQueue.splice(i, 1);
        }
      }
    }
  }

  function facePoint(tx, ty) {
    const player = state.player;
    if (!player) return;
    const pScreen = toIso(player.x, player.y);
    const tScreen = toIso(tx, ty);
    if (Math.abs(tScreen.ix - pScreen.ix) > 2) {
      state.actorState.facing = tScreen.ix >= pScreen.ix ? 1 : -1;
    }
  }

  function moveToward(map, tx, ty, dt) {
    const player = state.player;
    facePoint(tx, ty);
    const dx = tx - player.x;
    const dy = ty - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.05) return false;
    const step = Math.min(dist, state.derivedStats.moveSpeed * dt);
    return stepMove(map, (dx / dist) * step, (dy / dist) * step);
  }

  function stepMove(map, vx, vy) {
    const player = state.player;
    const speedLen = Math.hypot(vx, vy);
    if (speedLen <= 1e-6) return false;

    const slideRadius = Math.max(0.24, PLAYER_COLLISION_RADIUS - COLLISION_SKIN_EPS);
    if (isBlockedByProp(map, player.x, player.y, slideRadius)) {
      ensurePlayerUnstuck(map);
    }

    const nx = player.x + vx;
    const ny = player.y + vy;
    if (!isBlockedByProp(map, nx, ny, slideRadius)) {
      player.x = nx;
      player.y = ny;
      return true;
    }

    state.stuckWatchdog.hadCollisionThisTick = true;

    const canSlideX = Math.abs(vx) > 1e-5 && !isBlockedByProp(map, player.x + vx, player.y, slideRadius);
    const canSlideY = Math.abs(vy) > 1e-5 && !isBlockedByProp(map, player.x, player.y + vy, slideRadius);

    if (canSlideX && (!canSlideY || Math.abs(vx) >= Math.abs(vy))) {
      const fullX = player.x + Math.sign(vx) * speedLen;
      player.x = !isBlockedByProp(map, fullX, player.y, slideRadius) ? fullX : player.x + vx;
      return true;
    }
    if (canSlideY) {
      const fullY = player.y + Math.sign(vy) * speedLen;
      player.y = !isBlockedByProp(map, player.x, fullY, slideRadius) ? fullY : player.y + vy;
      return true;
    }
    if (canSlideX) {
      const fullX = player.x + Math.sign(vx) * speedLen;
      player.x = !isBlockedByProp(map, fullX, player.y, slideRadius) ? fullX : player.x + vx;
      return true;
    }

    const hit = findPropOverlap(map, nx, ny, slideRadius);
    const tangents = hit
      ? [
          { tx: -hit.ny, ty: hit.nx },
          { tx: hit.ny, ty: -hit.nx }
        ]
      : [
          { tx: -vy / speedLen, ty: vx / speedLen },
          { tx: vy / speedLen, ty: -vx / speedLen }
        ];
    tangents.sort((a, b) => (b.tx * vx + b.ty * vy) - (a.tx * vx + a.ty * vy));

    for (const scale of [1.0, 0.65]) {
      for (const t of tangents) {
        const cx = player.x + t.tx * speedLen * scale;
        const cy = player.y + t.ty * speedLen * scale;
        if (!isBlockedByProp(map, cx, cy, slideRadius)) {
          player.x = cx;
          player.y = cy;
          return true;
        }
      }
    }
    return false;
  }

  function runAutoHuntBrain(map, dt) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;

    if (map.id === 'whisper_isle') {
      const portal = map.portals[0];
      if (portal) {
        moveToward(map, portal.x, portal.y, dt);
        actorState.pose = 'walk';
      }
      return;
    }

    if (player.autoSettings.autoUseSkill && (player.hp / derivedStats.maxHp) < 0.62) {
      const cls = GameData.CLASSES[player.classId];
      if (cls.secondarySkill && actorState.secondarySkillCd <= 0 && player.mp >= cls.secondarySkill.mpCost) {
        actions.useSecondarySkill?.();
      }
    }

    if (player.autoSettings.autoLoot && state.groundDrops.length > 0) {
      let nearestDrop = null;
      let minDropDist = 5.2;
      state.groundDrops.forEach((d) => {
        const dist = Math.hypot(d.x - player.x, d.y - player.y);
        if (dist < minDropDist) {
          minDropDist = dist;
          nearestDrop = d;
        }
      });
      if (nearestDrop) {
        actorState.interactTarget = { kind: 'drop', ref: nearestDrop };
        return;
      }
    }

    let bestMob = null;
    let bestScore = Infinity;
    for (const mob of state.monsters) {
      if (mob.hp <= 0) continue;
      const dist = Math.hypot(mob.x - player.x, mob.y - player.y);
      let score = dist;
      if (mob.tpl.isBoss && player.level < 4 && dist > 4.5) {
        score += 25;
      }
      if (score < bestScore) {
        bestScore = score;
        bestMob = mob;
      }
    }

    if (bestMob) {
      actorState.targetMonster = bestMob;
    }
  }

  function updatePlayerControlAndAI(dt) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    const stuckWatchdog = state.stuckWatchdog;
    const keysHeld = state.keysHeld || {};
    const map = GameData.MAPS[player.mapId];

    let moved = false;
    let hasMoveIntent = false;
    let intentDx = 0;
    let intentDy = 0;
    stuckWatchdog.hadCollisionThisTick = false;
    if (stuckWatchdog.cooldown > 0) {
      stuckWatchdog.cooldown = Math.max(0, stuckWatchdog.cooldown - dt);
    }

    ensurePlayerUnstuck(map);
    if (!stuckWatchdog.initialized) {
      stuckWatchdog.anchorX = player.x;
      stuckWatchdog.anchorY = player.y;
      stuckWatchdog.initialized = true;
    }

    for (let i = state.groundDrops.length - 1; i >= 0; i--) {
      const d = state.groundDrops[i];
      if (Math.hypot(player.x - d.x, player.y - d.y) <= 1.35) {
        collectDrop(i);
      }
    }

    if (actorState.portalCd <= 0) {
      for (const portal of map.portals) {
        if (Math.hypot(player.x - portal.x, player.y - portal.y) <= 1.1) {
          SoundEngine.playTeleport();
          enterMap(portal.targetMap, portal.targetX, portal.targetY);
          return;
        }
      }
    }

    let screenDx = 0;
    let screenDy = 0;
    if (keysHeld['arrowup'] || (keysHeld['w'] && !actorState.typing)) screenDy -= 1;
    if (keysHeld['arrowdown'] || keysHeld['s']) screenDy += 1;
    if (keysHeld['arrowleft'] || keysHeld['a']) screenDx -= 1;
    if (keysHeld['arrowright'] || keysHeld['d']) screenDx += 1;

    if (screenDx !== 0 || screenDy !== 0) {
      const wxDir = screenDy + screenDx;
      const wyDir = screenDy - screenDx;
      const len = Math.hypot(wxDir, wyDir) || 1;
      hasMoveIntent = true;
      intentDx = wxDir / len;
      intentDy = wyDir / len;
      actorState.moveTarget = null;
      actorState.interactTarget = null;
      if (screenDx !== 0) actorState.facing = screenDx > 0 ? 1 : -1;
      moved = stepMove(map, intentDx * derivedStats.moveSpeed * dt, intentDy * derivedStats.moveSpeed * dt);
    } else if (actorState.interactTarget) {
      const { kind, ref } = actorState.interactTarget;
      const stopDist = kind === 'npc' ? 1.85 : 0.9;
      const dist = Math.hypot(ref.x - player.x, ref.y - player.y);
      if (dist <= stopDist) {
        if (kind === 'npc') {
          state.callbacks?.onOpenModal?.(ref.modal);
          actorState.interactTarget = null;
        } else if (kind === 'portal') {
          SoundEngine.playTeleport();
          enterMap(ref.targetMap, ref.targetX, ref.targetY);
          return;
        } else if (kind === 'drop') {
          const idx = state.groundDrops.indexOf(ref);
          if (idx >= 0) collectDrop(idx);
          actorState.interactTarget = null;
        }
      } else {
        hasMoveIntent = true;
        intentDx = ref.x - player.x;
        intentDy = ref.y - player.y;
        moved = moveToward(map, ref.x, ref.y, dt);
      }
    } else if (actorState.targetMonster) {
      const mob = actorState.targetMonster;
      if (!state.monsters.includes(mob) || mob.hp <= 0) {
        actorState.targetMonster = null;
      } else {
        const dist = Math.hypot(mob.x - player.x, mob.y - player.y);
        facePoint(mob.x, mob.y);

        if (dist <= derivedStats.attackRange) {
          if (actorState.autoHunt && player.autoSettings.autoUseSkill) {
            actions.tryAutoCastSkills?.();
          }
          if (actorState.attackCooldown <= 0) {
            actions.performNormalAttack?.(mob);
          }
        } else {
          hasMoveIntent = true;
          intentDx = mob.x - player.x;
          intentDy = mob.y - player.y;
          moved = moveToward(map, mob.x, mob.y, dt);
        }
      }
    } else if (actorState.moveTarget) {
      const dist = Math.hypot(actorState.moveTarget.x - player.x, actorState.moveTarget.y - player.y);
      if (dist <= 0.22) {
        actorState.moveTarget = null;
      } else {
        hasMoveIntent = true;
        intentDx = actorState.moveTarget.x - player.x;
        intentDy = actorState.moveTarget.y - player.y;
        moved = moveToward(map, actorState.moveTarget.x, actorState.moveTarget.y, dt);
      }
    } else if (actorState.autoHunt) {
      runAutoHuntBrain(map, dt);
    }

    if (hasMoveIntent) {
      const disp = Math.hypot(player.x - stuckWatchdog.anchorX, player.y - stuckWatchdog.anchorY);
      if (disp >= STUCK_MIN_DISP * 2.4) {
        stuckWatchdog.timer = 0;
        stuckWatchdog.collisionTicks = 0;
        stuckWatchdog.anchorX = player.x;
        stuckWatchdog.anchorY = player.y;
      } else if (!moved || stuckWatchdog.hadCollisionThisTick) {
        stuckWatchdog.timer += dt;
        stuckWatchdog.collisionTicks += 1;
        if (
          stuckWatchdog.timer >= STUCK_WATCHDOG_SEC &&
          stuckWatchdog.collisionTicks >= 3 &&
          stuckWatchdog.cooldown <= 0
        ) {
          const nudged = nudgePlayerFromStuck(map, intentDx, intentDy);
          if (nudged) moved = true;
          stuckWatchdog.timer = 0;
          stuckWatchdog.collisionTicks = 0;
          stuckWatchdog.cooldown = 0.45;
          stuckWatchdog.anchorX = player.x;
          stuckWatchdog.anchorY = player.y;
        }
      }
    } else {
      stuckWatchdog.timer = 0;
      stuckWatchdog.collisionTicks = 0;
      stuckWatchdog.anchorX = player.x;
      stuckWatchdog.anchorY = player.y;
    }

    actorState.animTimer += dt;
    if (actorState.attackAnimTimer > 0) {
      actorState.pose = 'attack';
    } else if (moved) {
      actorState.pose = 'walk';
    } else {
      actorState.pose = 'idle';
    }
  }

  function updateMonsters(dt) {
    const player = state.player;
    const map = GameData.MAPS[player?.mapId];
    if (!map || map.isSafeZone) return;

    const targetInSafe = Boolean(
      map.isSafeZone || map.safe || isPointInSafePad(map, player.x, player.y)
    );

    const canMoveMonster = (nx, ny, radius = 0.35) => {
      if (isPointInSafePad(map, nx, ny)) return false;
      if (isBlockedByProp(map, nx, ny, radius)) return false;
      for (let i = 0; i < map.npcs.length; i++) {
        if (Math.hypot(nx - map.npcs[i].x, ny - map.npcs[i].y) < 1.1) {
          return false;
        }
      }
      return true;
    };

    const aiCtx = {
      target: player && player.hp > 0 ? player : null,
      isTargetInSafeZone: targetInSafe,
      isPointInSafePad: (nx, ny) => isPointInSafePad(map, nx, ny),
      canMoveTo: canMoveMonster,
      countActiveSummons: (summoner) =>
        state.monsters.filter((m) => m.hp > 0 && m.summonerUid === summoner.uid).length,
      onSummon: (summoner, info) => {
        const aliveTotal = state.monsters.filter((m) => m.hp > 0).length;
        if (aliveTotal >= 40) return;
        const subTpl = GameData.MONSTERS[info.monsterId];
        if (!subTpl) return;
        const minion = createMonsterState(
          subTpl,
          {
            x: info.x,
            y: info.y,
            homeX: summoner.homeX ?? summoner.x,
            homeY: summoner.homeY ?? summoner.y
          },
          undefined,
          {
            isSummonedMinion: true,
            summonerUid: summoner.uid
          }
        );
        minion.provoked = true;
        state.monsters.push(minion);
        spawnBurstParticles(info.x, info.y, '#c084fc', 10);
        addFloatingText(info.x, info.y - 0.25, '하수인 소환!', 'crit');
      },
      onAttack: (attacker, atkInfo) => {
        actions.executeMonsterAttack?.(attacker, atkInfo);
      }
    };

    const snapshot = [...state.monsters];
    for (const mob of snapshot) {
      if (mob.hp <= 0) continue;
      updateMonsterAI(mob, aiCtx, dt);
    }
  }

  function spawnGroundDrop(dropObj, targetMapId = state.player?.mapId) {
    const bucket = getMapDrops(targetMapId || state.player?.mapId || 'whisper_isle');
    const ttl = Number(dropObj?.ttl ?? 60);
    bucket.push({
      ...dropObj,
      uid: `drop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
      age: 0,
      ttl,
      life: ttl
    });
  }

  function collectDrop(index) {
    const player = state.player;
    const d = state.groundDrops[index];
    if (!d || !player) return;
    state.groundDrops.splice(index, 1);

    if (d.kind === 'gold') {
      player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + d.amount));
      player.gold = player.cur;
      PowerSaveManager.recordGoldGain(d.amount);
      SoundEngine.playGoldDrop();
      actions.log?.(`💰 ${d.amount.toLocaleString()} 크로니아를 획득했습니다.`, 'gold');
    } else if (d.kind === 'consumable' || d.kind === 'material') {
      const qty = Math.max(1, Math.floor(Number(d.amount ?? d.count ?? 1)));
      player.consumables[d.itemId] = (player.consumables[d.itemId] || 0) + qty;
      PowerSaveManager.recordItemGain(d.name || d.itemId, qty);
      SoundEngine.playItemDrop(false);
      actions.log?.(`📦 [${d.name}] ${qty}개를 획득했습니다.`, 'drop');
    } else if (d.kind === 'equip') {
      const tpl = GameData.EQUIP_TEMPLATES[d.templateId];
      if (!tpl) return;
      const isLegend = tpl.rarity === 'legend' || tpl.grade === 'legendary';
      if (isLegend) {
        actions.tryClaimLegendaryDrop?.(tpl, d.monsterId || null)?.catch?.(() => {});
        return;
      }
      const newEquip = {
        uid: `eq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        templateId: tpl.templateId,
        itemId: tpl.templateId,
        name: tpl.name,
        slot: tpl.slot,
        equipCategory: tpl.equipCategory,
        iconType: tpl.iconType,
        rarity: tpl.rarity,
        grade: tpl.grade || 'common',
        enchant: 0
      };
      player.bagEquips.push(newEquip);
      PowerSaveManager.recordItemGain(tpl.name, 1);
      SoundEngine.playItemDrop(false);
      actions.log?.(`⚔ 장비 [${tpl.name}]을(를) 획득했습니다!`, 'drop');
    }

    state.callbacks?.onInventoryChanged?.();
  }

  function spawnProjectile(p) {
    state.projectiles.push({ ...p, life: 2.2 });
  }

  function isPowerSaveActive() {
    if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) return true;
    if (typeof document !== 'undefined' && document.hidden) return true;
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return true;
    }
    return false;
  }

  function updateProjectiles(dt) {
    const player = state.player;
    for (let i = state.projectiles.length - 1; i >= 0; i--) {
      const p = state.projectiles[i];
      p.life -= dt;
      if (p.life <= 0) {
        state.projectiles.splice(i, 1);
        continue;
      }

      const isMiniFireball = p.kind === 'mini_fireball';
      if (p.fromPlayer && p.target && p.target.hp > 0) {
        p.targetX = p.target.x;
        p.targetY = p.target.y;
      }

      if (p.fromPlayer && !isMiniFireball && (!p.target || p.target.hp <= 0)) {
        state.projectiles.splice(i, 1);
        continue;
      }

      const tx = p.fromPlayer
        ? (p.target && p.target.hp > 0 ? p.target.x : (p.targetX ?? p.x))
        : player.x;
      const ty = p.fromPlayer
        ? (p.target && p.target.hp > 0 ? p.target.y : (p.targetY ?? p.y))
        : player.y;

      const dx = tx - p.x;
      const dy = ty - p.y;
      const dist = Math.hypot(dx, dy);

      if (dist <= 0.42) {
        if (p.fromPlayer) {
          if (isMiniFireball) {
            actions.resolveMiniFireballImpact?.(p, tx, ty);
          } else {
            actions.resolvePlayerHitOnMonster?.(p.target, p.damageMult, {
              guaranteedHit: p.guaranteedHit,
              silentSlash: p.kind === 'magic_bolt'
            });
          }
        } else {
          actions.applyDamageToPlayer?.(p.atk, false);
        }
        state.projectiles.splice(i, 1);
      } else {
        p.x += (dx / dist) * p.speed * dt;
        p.y += (dy / dist) * p.speed * dt;
        p.angle = Math.atan2(dy, dx);
      }
    }
  }

  function addFloatingText(wx, wy, text, style = 'normal') {
    state.floatingTexts.push({
      wx,
      wy,
      text,
      style,
      age: 0,
      life: style === 'crit' ? 1.05 : 0.82,
      driftX: (Math.random() - 0.5) * 16
    });
  }

  function spawnBurstParticles(wx, wy, color, count = 12) {
    if (isPowerSaveActive()) return;
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 25 + Math.random() * 75;
      state.particles.push({
        wx,
        wy,
        ox: 0,
        oy: -18 - Math.random() * 14,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 35,
        color,
        size: 2 + Math.floor(Math.random() * 3),
        age: 0,
        life: 0.35 + Math.random() * 0.35
      });
    }
  }

  function updateDropsAndParticles(dt) {
    for (const dropList of state.groundDropsByMap.values()) {
      for (let i = dropList.length - 1; i >= 0; i--) {
        dropList[i].age += dt;
        dropList[i].ttl = (dropList[i].ttl ?? dropList[i].life ?? 60) - dt;
        dropList[i].life = dropList[i].ttl;
        if (dropList[i].ttl <= 0) {
          dropList.splice(i, 1);
        }
      }
    }

    for (let i = state.floatingTexts.length - 1; i >= 0; i--) {
      state.floatingTexts[i].age += dt;
      if (state.floatingTexts[i].age >= state.floatingTexts[i].life) state.floatingTexts.splice(i, 1);
    }

    for (let i = state.particles.length - 1; i >= 0; i--) {
      const pt = state.particles[i];
      pt.age += dt;
      pt.ox += pt.vx * dt;
      pt.oy += pt.vy * dt;
      pt.vy += 130 * dt;
      if (pt.age >= pt.life) state.particles.splice(i, 1);
    }

    for (let i = state.groundEffects.length - 1; i >= 0; i--) {
      state.groundEffects[i].life -= dt;
      if (state.groundEffects[i].life <= 0) state.groundEffects.splice(i, 1);
    }
  }

  function pickupNearestOrInteract() {
    const player = state.player;
    if (!player) return;
    if (state.groundDrops.length > 0) {
      let bestIdx = -1;
      let bestDist = 3.5;
      state.groundDrops.forEach((d, idx) => {
        const dist = Math.hypot(d.x - player.x, d.y - player.y);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      });
      if (bestIdx >= 0) {
        if (bestDist <= 1.6) {
          collectDrop(bestIdx);
        } else {
          state.actorState.interactTarget = { kind: 'drop', ref: state.groundDrops[bestIdx] };
        }
        return;
      }
    }

    const map = GameData.MAPS[player.mapId];
    for (const npc of map.npcs) {
      if (Math.hypot(npc.x - player.x, npc.y - player.y) <= 2.6) {
        state.callbacks?.onOpenModal?.(npc.modal);
        return;
      }
    }
    for (const portal of map.portals) {
      if (Math.hypot(portal.x - player.x, portal.y - player.y) <= 2.2) {
        SoundEngine.playTeleport();
        enterMap(portal.targetMap, portal.targetX, portal.targetY);
        return;
      }
    }
  }

  function toggleAutoHunt() {
    const player = state.player;
    state.actorState.autoHunt = !state.actorState.autoHunt;
    PowerSaveManager.setAutoHuntActive(state.actorState.autoHunt);
    if (state.actorState.autoHunt) {
      state.actorState.moveTarget = null;
      actions.log?.(
        `[AUTO] 자동사냥을 시작합니다. (자동 물약: ${player.autoSettings.autoPotionPct}%, 자동 귀환: ${player.autoSettings.autoReturnPct}%)`,
        'drop'
      );
    } else {
      state.actorState.targetMonster = null;
      actions.log?.('[AUTO] 자동사냥을 종료했습니다.', 'info');
    }
    state.callbacks?.onHudUpdate?.();
    return state.actorState.autoHunt;
  }

  return {
    normalizeMapId,
    getMapDrops,
    getGroundDropCount,
    isPointInSafePad,
    buildPresenceProfile,
    enterMap,
    initForestMonsters,
    findWalkablePointNear,
    spawnMonsterInZone,
    spawnFieldBoss,
    findPropOverlap,
    isBlockedByProp,
    ensurePlayerUnstuck,
    nudgePlayerFromStuck,
    updateRespawnQueue,
    facePoint,
    moveToward,
    stepMove,
    runAutoHuntBrain,
    updatePlayerControlAndAI,
    updateMonsters,
    spawnGroundDrop,
    collectDrop,
    spawnProjectile,
    isPowerSaveActive,
    updateProjectiles,
    addFloatingText,
    spawnBurstParticles,
    updateDropsAndParticles,
    pickupNearestOrInteract,
    toggleAutoHunt
  };
}
