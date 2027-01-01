/* ==========================================================================
   entities.js - 엔티티(플레이어·몬스터·NPC·투사체·바닥 드롭·이펙트) 및 충돌/이동 모듈
   - 맵 전환, 몬스터/보스 스폰·리스폰·AI 갱신, 구조물 충돌·끼임 탈출, 아이소메트릭 이동
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { SoundEngine } from '../audio/soundEngine.js';
import { StorageService } from '../net/storage.js';
import { SessionManager } from '../net/session.js';
import { AOI_RADIUS_TILES, isWithinAoiRadius } from '../net/netConfig.js';
import { BOSS_SLOT_BASE, SUMMON_SLOT_BASE } from '../net/monsterSnapshot.js';
import {
  MONSTER_INTERP_DEFAULT_SEC,
  clearMonsterThreat,
  selectAuthoritativeAggroTarget,
  beginMonsterPositionInterpolation,
  stepMonsterPositionInterpolation,
  evaluateCombatFloatingText
} from '../net/openFieldCombat.js';
import { createMonsterState, updateMonsterAI } from '../ai/monsterAI.js';
import {
  BOSS_PATTERN_STATES,
  TELEGRAPH_EVADE_ENTER_MARGIN,
  TELEGRAPH_EVADE_EXIT_MARGIN,
  cancelBossTelegraph,
  getTelegraphSignedDistance,
  isPointInTelegraphDanger,
  computeTelegraphEscapePlan
} from '../ai/bossPattern.js';
import { PowerSaveManager } from '../core/powerSave.js';
import { HuntingReportTracker } from '../core/huntingReport.js';
import { RemotePlayers } from './remotePlayers.js';
import {
  classifyMonsterTargetRelation,
  selectAutoTarget
} from '../core/autoPolicy.js';
import {
  HIT_REACTION_CONTRACT,
  triggerMotionAction,
  resolveEntityMotionPose,
  isValidTacticalFormId,
  resolveHasteTier
} from '../core/rules.js';
import {
  normalizeEquipAffixId,
  formatAffixedEquipName,
  formatEquipAffixBadgeText
} from '../core/equipAffixes.js';
import {
  calcEquipSellPrice,
  getEquipSellRarityLabel,
  shouldAutoSellDroppedEquip
} from '../core/equipAutoSell.js';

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
      castAnimTimer: 0,
      castLockTimer: 0,
      skillGcdTimer: 0,
      attackCooldown: 0,
      primarySkillCd: 0,
      secondarySkillCd: 0,
      skillCooldowns: {},
      potionCd: 0,
      leapScrollCd: 0,
      portalCd: 0,
      sanctuaryShackleTimer: 0,
      moveTarget: null,
      targetMonster: null,
      interactTarget: null,
      autoHunt: false,
      autoSafeStandby: false,
      lastEmergencyReturn: null,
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
      strikes: 0,
      detour: { sign: 0, prop: null, timer: 0, hitStreak: 0, lastTx: NaN, lastTy: NaN },
      initialized: false
    };
  } else if (!state.stuckWatchdog.detour) {
    state.stuckWatchdog.detour = { sign: 0, prop: null, timer: 0, hitStreak: 0, lastTx: NaN, lastTy: NaN };
  }
  const unreachableUntilByTarget = new WeakMap();
  if (!state.groundDropsByMap) state.groundDropsByMap = new Map();
  if (!state.monsters) state.monsters = [];
  if (!state.respawnQueue) state.respawnQueue = [];
  if (!state.projectiles) state.projectiles = [];
  if (!state.groundDrops) state.groundDrops = [];
  if (!state.floatingTexts) state.floatingTexts = [];
  if (!state.particles) state.particles = [];
  if (!state.groundEffects) state.groundEffects = [];
  if (!state.activeTelegraphs) state.activeTelegraphs = [];
  if (!state.evasionState) {
    state.evasionState = {
      active: false,
      telegraphId: null,
      chosenSide: 0
    };
  }
  if (state.forestBossKillGauge === undefined) state.forestBossKillGauge = 0;
  if (state.monsterSpawnSeq === undefined) state.monsterSpawnSeq = 0;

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
    if (map.isProofTower) return false;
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

  let lastShackleWarnAt = 0;

  function enterMap(mapId, spawnX, spawnY, silent = false) {
    const player = state.player;
    if (!player) return false;
    const prevMapId = player.mapId ? normalizeMapId(player.mapId) : '';
    const normId = normalizeMapId(mapId);
    const shackleRem = Number(state.actorState?.sanctuaryShackleTimer || 0);
    if (
      !silent &&
      prevMapId === 'whisper_isle' &&
      normId !== 'whisper_isle' &&
      shackleRem > 0
    ) {
      state.actorState.moveTarget = null;
      state.actorState.interactTarget = null;
      state.actorState.portalCd = Math.max(Number(state.actorState.portalCd || 0), 0.75);
      const nowWarn = Date.now();
      if (nowWarn - lastShackleWarnAt >= 1800) {
        lastShackleWarnAt = nowWarn;
        actions.log?.(
          `⛓ [성소 속박] 혼돈 사망 후송 제재로 ${Math.ceil(shackleRem)}초 동안 속삭임 섬 포탈 재진입이 제한됩니다.`,
          'warn'
        );
      }
      return false;
    }
    const map = GameData.MAPS[normId] || GameData.MAPS.whisper_isle;
    const enteringProofTower = Boolean(map.isProofTower);
    const leavingProofTower = prevMapId === 'proof_tower';
    if (prevMapId && prevMapId !== map.id && !enteringProofTower && !leavingProofTower) {
      actions.beforeOpenFieldMapLeave?.(prevMapId);
    }
    state.mapEnteredAt = Date.now();
    player.mapId = map.id;
    player.x = Number.isFinite(Number(spawnX)) ? Number(spawnX) : map.spawnX;
    player.y = Number.isFinite(Number(spawnY)) ? Number(spawnY) : map.spawnY;

    state.actorState.moveTarget = null;
    state.actorState.targetMonster = null;
    state.actorState.interactTarget = null;
    state.actorState.portalCd = 1.2;
    if (typeof actions.cancelPendingCombatActions === 'function') {
      actions.cancelPendingCombatActions({ resetMotion: true });
    } else {
      triggerMotionAction(state.actorState, 'reset');
    }
    actions.resetMovementInputs?.({ clearTargets: true });
    ensurePlayerUnstuck(map);
    state.stuckWatchdog.anchorX = player.x;
    state.stuckWatchdog.anchorY = player.y;
    state.stuckWatchdog.timer = 0;
    state.stuckWatchdog.collisionTicks = 0;
    state.stuckWatchdog.strikes = 0;
    if (state.stuckWatchdog.detour) {
      state.stuckWatchdog.detour.sign = 0;
      state.stuckWatchdog.detour.prop = null;
      state.stuckWatchdog.detour.timer = 0;
      state.stuckWatchdog.detour.hitStreak = 0;
    }
    state.stuckWatchdog.initialized = true;
    state.projectiles = [];
    state.groundDrops = getMapDrops(map.id);
    state.monsters = [];
    state.respawnQueue = [];
    state.groundEffects = [];
    state.activeTelegraphs = [];
    if (state.evasionState) {
      state.evasionState.active = false;
      state.evasionState.telegraphId = null;
      state.evasionState.chosenSide = 0;
    }

    if (enteringProofTower) {
      state.actorState.autoSafeStandby = false;
      state.forestBossKillGauge = 0;
    } else if (!map.isSafeZone) {
      state.actorState.autoSafeStandby = false;
      state.forestBossKillGauge = 0;
      initForestMonsters(map);
      if (!silent) {
        const mapHasBoss = Boolean(
          map.hasBoss !== false && map.bossMonsterId && Number(map.killsForBoss) > 0
        );
        if (mapHasBoss) {
          const bossTpl =
            GameData.MONSTERS[map.bossMonsterId] ||
            GameData.MONSTERS.ember_tomb_lord;
          actions.log?.(
            `[${map.name}] 전투 지역에 진입했습니다. 몬스터 처치 시 보스 '${bossTpl?.name || '잿불왕 무덤군주'}'가 출현합니다!`,
            'warn'
          );
        } else {
          const lvGuide = map.recommendedLevel ? `권장 ${map.recommendedLevel} · ` : '';
          actions.log?.(
            `[${map.name}] 안전 파밍 사냥터에 진입했습니다. (${lvGuide}보스 미출현 지역)`,
            'exp'
          );
        }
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
    if (enteringProofTower) {
      actions.refreshPartySynergy?.({ force: true });
      state.callbacks?.onHudUpdate?.();
      return true;
    }
    if (state.session) {
      SessionManager.recordPositionSnapshot(player, state.session.secretCode);
    }
    state.lastSnapshotX = player.x;
    state.lastSnapshotY = player.y;
    state.lastSnapshotMap = player.mapId;
    if (!leavingProofTower) {
      actions.onOpenFieldMapEntered?.(map, state.mapEnteredAt);
    }
    const nextProfile = buildPresenceProfile();
    if (state.activeCharacterId) {
      const rtCurrentMap = state.net?.RealtimeClient?.getCurrentMapId?.() || '';
      const shouldHandoff = leavingProofTower
        ? Boolean(rtCurrentMap && rtCurrentMap !== map.id)
        : Boolean((prevMapId && prevMapId !== map.id) || (rtCurrentMap && rtCurrentMap !== map.id));
      if (shouldHandoff && typeof actions.handoffMultiplayerMap === 'function') {
        actions.handoffMultiplayerMap(map.id, nextProfile, prevMapId).catch(() => {});
      } else {
        actions.prepareLocalMapScope?.(map.id, { sameMap: true });
        state.net?.PresenceManager?.updateState?.(nextProfile);
        actions.flushPriorityNetState?.('map_change', nextProfile);
      }
    } else {
      actions.prepareLocalMapScope?.(map.id, { sameMap: false });
    }
    // [G3-1] 맵 이동 즉시 파티 시너지 재계산 (타 맵 파티원은 활성 집계에서 제외)
    actions.refreshPartySynergy?.({ force: true });
    state.callbacks?.onHudUpdate?.();
  }

  function resolveZoneBySlotId(map, slotId) {
    const zones = map?.spawnZones || [];
    if (!Number.isInteger(slotId) || slotId < 0 || slotId >= BOSS_SLOT_BASE || zones.length === 0) {
      return { zone: null, zoneIdx: -1 };
    }
    let cursor = 0;
    for (let zIdx = 0; zIdx < zones.length; zIdx++) {
      const z = zones[zIdx];
      const count = Math.max(1, Math.floor(Number(z.count) || 1));
      if (slotId >= cursor && slotId < cursor + count) {
        return { zone: z, zoneIdx: zIdx };
      }
      cursor += count;
    }
    return { zone: zones[0], zoneIdx: 0 };
  }

  function allocateFreeRegularSlotId(map) {
    const used = new Set();
    for (const m of state.monsters) {
      if (Number.isInteger(m?.slotId)) used.add(m.slotId);
    }
    for (const r of state.respawnQueue) {
      if (Number.isInteger(r?.slotId)) used.add(r.slotId);
    }
    const totalRegular = (map?.spawnZones || []).reduce(
      (acc, z) => acc + Math.max(1, Math.floor(Number(z.count) || 1)),
      0
    );
    const upper = Math.max(totalRegular, used.size + 1);
    for (let s = 0; s < BOSS_SLOT_BASE && s <= upper + 16; s++) {
      if (!used.has(s)) return s;
    }
    return totalRegular;
  }

  function initForestMonsters(map) {
    let slotCursor = 0;
    (map.spawnZones || []).forEach((zone, zoneIdx) => {
      for (let i = 0; i < zone.count; i++) {
        const slotId = slotCursor++;
        spawnMonsterInZone(zone, `mob_${map.id}_${slotId + 1}`, map, {
          slotId,
          zoneIdx
        });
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

  function spawnMonsterInZone(zone, uid, targetMap = null, slotMeta = {}) {
    const map = targetMap || GameData.MAPS[state.player?.mapId] || GameData.MAPS.ash_forest;
    const tpl = GameData.MONSTERS[zone.monsterId];
    if (!tpl || !map) return null;
    const pos = findWalkablePointNear(map, zone.cx, zone.cy, zone.spread);
    const resolvedSlotId = Number.isInteger(slotMeta?.slotId)
      ? slotMeta.slotId
      : allocateFreeRegularSlotId(map);
    const resolvedZoneIdx = Number.isInteger(slotMeta?.zoneIdx)
      ? slotMeta.zoneIdx
      : Math.max(0, (map.spawnZones || []).indexOf(zone));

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
    mob.slotId = resolvedSlotId;
    mob.zoneIdx = resolvedZoneIdx;
    mob.spawnSeq = ++state.monsterSpawnSeq;
    mob.targetActorId = null;
    mob.firstAttackerId = null;
    mob.threatByActor = new Map();
    state.monsters.push(mob);
    return mob;
  }

  function spawnProofTowerMonster(mobSpec, { x, y, uid, isBoss = false, slotId = 0 } = {}) {
    const map = GameData.MAPS.proof_tower;
    const baseTpl =
      GameData.MONSTERS[mobSpec?.baseMonsterId] ||
      (isBoss ? GameData.MONSTERS.sanctuary_relic_warden : GameData.MONSTERS.orc_warrior);
    if (!baseTpl || !map || !mobSpec) return null;

    const pos = findWalkablePointNear(map, Number(x ?? 14.0), Number(y ?? 12.5), isBoss ? 0.6 : 1.6);
    const customTpl = {
      ...baseTpl,
      id: baseTpl.id,
      name: String(mobSpec.name || baseTpl.name),
      level: Math.max(1, Math.floor(Number(mobSpec.level || baseTpl.level || 20))),
      isBoss: Boolean(isBoss),
      hp: Math.max(1, Math.floor(Number(mobSpec.hp || 1000))),
      maxHp: Math.max(1, Math.floor(Number(mobSpec.hp || 1000))),
      atk: Math.max(1, Math.floor(Number(mobSpec.atk || 50))),
      def: Math.max(0, Math.floor(Number(mobSpec.def || 0))),
      exp: 0,
      lawGain: 0,
      goldMin: 0,
      goldMax: 0,
      drops: [],
      speed: Number(mobSpec.speed || baseTpl.speed || 2.5),
      moveSpeed: Number(mobSpec.speed || baseTpl.moveSpeed || 2.5),
      attackRange: Number(mobSpec.attackRange || baseTpl.attackRange || 1.8),
      attackInterval: Number(mobSpec.attackInterval || baseTpl.attackInterval || 1.0),
      aggroRange: 26,
      leashRange: 34,
      tags: Array.isArray(mobSpec.tags) ? [...mobSpec.tags] : ['construct'],
      size: mobSpec.size || (isBoss ? 'large' : baseTpl.size || 'normal'),
      patterns: Array.isArray(mobSpec.patterns) ? mobSpec.patterns : []
    };

    const mob = createMonsterState(
      customTpl,
      { x: pos.x, y: pos.y, homeX: 14.0, homeY: 12.5 },
      uid || `pt_mob_${++state.monsterSpawnSeq}`,
      {
        facing: -1,
        animTimer: 0,
        attackCd: isBoss ? 0.45 : 0.35,
        idleTimer: 0.2
      }
    );
    mob.slotId = Number.isInteger(slotId) ? slotId : 0;
    mob.zoneIdx = -1;
    mob.spawnSeq = ++state.monsterSpawnSeq;
    mob.isProofTowerMob = true;
    mob.isProofTowerBoss = Boolean(isBoss);
    mob.targetActorId = null;
    mob.firstAttackerId = null;
    mob.threatByActor = new Map();
    state.monsters.push(mob);
    return mob;
  }

  function spawnFieldBoss() {
    const player = state.player;
    const map = GameData.MAPS[player?.mapId];
    if (!map || map.isSafeZone) return;
    if (map.hasBoss === false || !map.bossMonsterId || !(Number(map.killsForBoss) > 0)) return;
    if (state.monsters.some((m) => m.tpl.isBoss)) return;

    const bossId = map.bossMonsterId;
    const tpl = GameData.MONSTERS[bossId];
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
    boss.slotId = BOSS_SLOT_BASE;
    boss.zoneIdx = -1;
    boss.spawnSeq = ++state.monsterSpawnSeq;
    boss.targetActorId = null;
    boss.firstAttackerId = null;
    boss.threatByActor = new Map();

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

  function calcTotalOverlapDepth(map, wx, wy, actorRadius = PLAYER_COLLISION_RADIUS) {
    const maxW = map.width || map.size;
    const maxH = map.height || map.size;
    const minB = 1.5;
    const maxBX = maxW - 1.5;
    const maxBY = maxH - 1.5;
    let count = 0;
    let totalDepth = 0;

    if (wx < minB) {
      count += 1;
      totalDepth += minB - wx;
    } else if (wx > maxBX) {
      count += 1;
      totalDepth += wx - maxBX;
    }
    if (wy < minB) {
      count += 1;
      totalDepth += minB - wy;
    } else if (wy > maxBY) {
      count += 1;
      totalDepth += wy - maxBY;
    }

    const props = map.props || [];
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      const r = (p.radius || 0.45) + actorRadius * 0.65;
      const dist = Math.hypot(wx - p.x, wy - p.y);
      if (dist < r) {
        count += 1;
        totalDepth += r - dist;
      }
    }
    return { count, totalDepth };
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
    if ((cx !== player.x || cy !== player.y) && !isBlockedByProp(map, cx, cy, PLAYER_COLLISION_RADIUS)) {
      player.x = cx;
      player.y = cy;
      return { unstuck: true, moved: true, method: 'bound_clamp', x: cx, y: cy };
    }

    for (let iter = 0; iter < 8; iter++) {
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
          const fallbackAng = iter * 1.0471975511965976;
          const nx = dist > 1e-4 ? dx / dist : Math.cos(fallbackAng);
          const ny = dist > 1e-4 ? dy / dist : Math.sin(fallbackAng);
          const push = r - dist + 0.015;
          sumX += nx * push;
          sumY += ny * push;
        }
      }
      if (!hit) {
        if (!isBlockedByProp(map, cx, cy, triggerRadius)) {
          player.x = cx;
          player.y = cy;
          return { unstuck: true, moved: true, method: 'mtv', x: cx, y: cy };
        }
        break;
      }
      cx = clampX(cx + sumX);
      cy = clampY(cy + sumY);
      if (!isBlockedByProp(map, cx, cy, PLAYER_COLLISION_RADIUS)) {
        player.x = cx;
        player.y = cy;
        return { unstuck: true, moved: true, method: 'mtv', x: cx, y: cy };
      }
    }

    if (!isBlockedByProp(map, cx, cy, triggerRadius)) {
      player.x = cx;
      player.y = cy;
      return { unstuck: true, moved: true, method: 'mtv_skin', x: cx, y: cy };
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

    const baseSpawnX = clampX(Number.isFinite(map.spawnX) ? map.spawnX : maxW * 0.5);
    const baseSpawnY = clampY(Number.isFinite(map.spawnY) ? map.spawnY : maxH * 0.5);
    if (!isBlockedByProp(map, baseSpawnX, baseSpawnY, triggerRadius)) {
      player.x = baseSpawnX;
      player.y = baseSpawnY;
      return { unstuck: true, moved: true, method: 'spawn_fallback', x: player.x, y: player.y };
    }
    for (let radius = 0.4; radius <= 4.0; radius += 0.4) {
      for (let s = 0; s < 16; s++) {
        const ang = (s / 16) * Math.PI * 2;
        const tx = clampX(baseSpawnX + Math.cos(ang) * radius);
        const ty = clampY(baseSpawnY + Math.sin(ang) * radius);
        if (!isBlockedByProp(map, tx, ty, triggerRadius)) {
          player.x = tx;
          player.y = ty;
          return { unstuck: true, moved: true, method: 'spawn_fallback', x: tx, y: ty };
        }
      }
    }
    player.x = baseSpawnX;
    player.y = baseSpawnY;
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
    const prefSign = state.stuckWatchdog?.detour?.sign || 1;
    const perpX = -uy * prefSign;
    const perpY = ux * prefSign;

    let best = null;
    let bestScore = -Infinity;
    for (let radius = 0.42; radius <= 2.2; radius += 0.32) {
      for (let s = 0; s < 16; s++) {
        const ang = (s / 16) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const tx = clampX(player.x + ca * radius);
        const ty = clampY(player.y + sa * radius);
        if (Math.hypot(tx - player.x, ty - player.y) < 0.25) continue;
        if (!isBlockedByProp(map, tx, ty, PLAYER_COLLISION_RADIUS + COLLISION_SKIN_EPS)) {
          const forwardAlign = dLen > 1e-4 ? ca * ux + sa * uy : 0;
          const tangentAlign = dLen > 1e-4 ? ca * perpX + sa * perpY : 0;
          const score = tangentAlign * 1.15 + forwardAlign * 0.65 - radius * 0.4;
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

  function hydrateWorldFromSharedSnapshot(targetMap, snapshotArrays, opts = {}) {
    const map = targetMap || GameData.MAPS[state.player?.mapId];
    if (!map || map.isSafeZone || !snapshotArrays) return false;

    const immediateSnap = Boolean(opts?.immediateSnap);
    const interpDurationSec = Number.isFinite(Number(opts?.interpDurationSec))
      ? Math.max(0, Number(opts.interpDurationSec))
      : MONSTER_INTERP_DEFAULT_SEC;

    const existingBySlot = new Map();
    for (const m of state.monsters || []) {
      if (m && Number.isInteger(m.slotId)) {
        existingBySlot.set(m.slotId, m);
      }
    }

    const nextMonsters = [];
    for (const rec of snapshotArrays.monsters || []) {
      if (!rec || !(rec.hp > 0)) continue;
      const tpl = GameData.MONSTERS[rec.monsterId];
      if (!tpl) continue;
      const { zone: mappedZone, zoneIdx: mappedZoneIdx } = resolveZoneBySlotId(map, rec.slotId);
      const prev = existingBySlot.get(rec.slotId);
      const isReused = Boolean(prev && prev.monsterId === rec.monsterId);
      let mob = isReused ? prev : null;

      if (!mob) {
        const uid =
          rec.isBoss || tpl.isBoss || (rec.slotId >= BOSS_SLOT_BASE && rec.slotId < SUMMON_SLOT_BASE)
            ? `boss_${map.id}_${rec.slotId}`
            : `mob_${map.id}_${rec.slotId + 1}`;
        mob = createMonsterState(
          tpl,
          { x: rec.x, y: rec.y, homeX: rec.homeX, homeY: rec.homeY },
          uid,
          {
            zoneRef: mappedZone,
            facing: rec.facing,
            isSummonedMinion: rec.isSummonedMinion
          }
        );
        mob.spawnSeq = ++state.monsterSpawnSeq;
      } else {
        beginMonsterPositionInterpolation(mob, rec.x, rec.y, {
          durationSec: interpDurationSec,
          immediateSnap
        });
      }

      mob.slotId = rec.slotId;
      mob.zoneIdx = mappedZoneIdx;
      mob.zoneRef = mappedZone;
      if (!isReused) {
        mob.x = rec.x;
        mob.y = rec.y;
      }
      const prevHp = isReused ? Number(prev?.hp || 0) : 0;
      const prevStun = isReused ? Number(prev?.stunTimer || 0) : 0;
      const prevBind = isReused ? Number(prev?.bindTimer || 0) : 0;
      mob.netTargetX = rec.x;
      mob.netTargetY = rec.y;
      mob.homeX = rec.homeX;
      mob.homeY = rec.homeY;
      mob.hp = rec.hp;
      mob.maxHp = rec.maxHp;
      mob.targetActorId = rec.targetActorId || null;
      mob.firstAttackerId = rec.firstAttackerId || null;

      // Phase C8: 무패킷 오픈필드 몬스터 HP 스냅샷 감소 감지 기반 원격 캐릭터 로컬 타격 VFX 합성
      if (
        isReused &&
        prevHp > rec.hp &&
        !state.powerSaveActive &&
        !PowerSaveManager.isPowerSaveActive() &&
        state.player &&
        isWithinAoiRadius(state.player, rec, AOI_RADIUS_TILES)
      ) {
        const selfId = String(state.activeCharacterId || state.player.id || '').trim();
        const candidateId = String(rec.targetActorId || rec.firstAttackerId || '').trim();
        let remoteAttacker =
          candidateId && candidateId !== selfId
            ? RemotePlayers.getPeerMetadata?.(candidateId)
            : null;
        if (!remoteAttacker) {
          const peersOnMap = RemotePlayers.getPeersOnMap?.(map.id) || [];
          let bestDist = 7.5;
          for (let pIdx = 0; pIdx < peersOnMap.length; pIdx += 1) {
            const p = peersOnMap[pIdx];
            if (!p || p.id === selfId) continue;
            const d = Math.hypot(Number(p.x) - rec.x, Number(p.y) - rec.y);
            if (d < bestDist) {
              bestDist = d;
              remoteAttacker = p;
            }
          }
        }
        if (remoteAttacker) {
          const dwx = rec.x - Number(remoteAttacker.x);
          const dwy = rec.y - Number(remoteAttacker.y);
          const sdx = (dwx - dwy) * 42;
          const sdy = (dwx + dwy) * 21;
          const sLen = Math.hypot(sdx, sdy);
          mob.hitFlashTimer = HIT_REACTION_CONTRACT.hitFlashMs / 1000;
          mob.lastHitAtMs = Math.max(0, (Number(state.worldTime) || 0) * 1000);
          mob.lastHitCrit = false;
          mob.lastHitStun = Boolean(rec.isStunned && prevStun <= 0);
          mob.hitScreenDirX = sLen > 1e-3 ? sdx / sLen : 1;
          mob.hitScreenDirY = sLen > 1e-3 ? sdy / sLen : 0;
          const inferredSkillId =
            rec.isStunned && prevStun <= 0
              ? 'shock_stun'
              : rec.isBound && prevBind <= 0
                ? 'bind_arrow'
                : '';
          actions.emitSignatureVfx?.({
            classId: remoteAttacker.classId || 'knight',
            skillId: inferredSkillId,
            fromWx: Number(remoteAttacker.x),
            fromWy: Number(remoteAttacker.y),
            wx: rec.x,
            wy: rec.y,
            stunDurationSec: rec.isStunned ? 1.4 : 0,
            lightweight: true
          });
        }
      }
      mob.aiState = rec.aiState || 'idle';
      mob.facing = rec.facing ?? -1;
      mob.provoked = Boolean(rec.provoked);
      mob.isFleeing = Boolean(rec.isFleeing);
      mob.isSummonedMinion = Boolean(rec.isSummonedMinion);
      mob.stunTimer = rec.isStunned ? Math.max(mob.stunTimer || 0, 0.28) : 0;
      if (rec.isBound) {
        mob.bindTimer = Math.max(mob.bindTimer || 0, 0.28);
      } else {
        mob.bindTimer = 0;
        mob.bindSlowRatio = 0;
      }
      mob.pose =
        mob.aiState === 'attack'
          ? 'attack'
          : mob.aiState === 'chase' || mob.aiState === 'patrol' || mob.aiState === 'return'
            ? 'walk'
            : 'idle';
      nextMonsters.push(mob);
    }

    state.monsters = nextMonsters;

    const zones = map.spawnZones || [];
    const nextRespawns = [];
    for (const r of snapshotArrays.respawnQueue || []) {
      if (!r || !(r.timer > 0)) continue;
      const mapped = resolveZoneBySlotId(map, r.slotId);
      const zoneIdx =
        Number.isInteger(r.zoneIdx) && r.zoneIdx >= 0 && r.zoneIdx < zones.length
          ? r.zoneIdx
          : mapped.zoneIdx >= 0
            ? mapped.zoneIdx
            : 0;
      const zone = zones[zoneIdx] || mapped.zone || null;
      if (!zone) continue;
      nextRespawns.push({
        slotId: r.slotId,
        zoneIdx,
        zone,
        timer: r.timer
      });
    }
    state.respawnQueue = nextRespawns;

    if (Number.isFinite(Number(snapshotArrays.bossKillGauge))) {
      state.forestBossKillGauge = Math.max(0, Math.floor(Number(snapshotArrays.bossKillGauge)));
    }

    if (
      state.actorState?.targetMonster &&
      (!state.monsters.includes(state.actorState.targetMonster) ||
        state.actorState.targetMonster.hp <= 0)
    ) {
      state.actorState.targetMonster = null;
    }

    syncActiveTelegraphs();
    return true;
  }

  function updateRespawnQueue(map, dt) {
    if (map && !map.isSafeZone) {
      const roleInfo = actions.resolveOpenFieldMonsterRole
        ? actions.resolveOpenFieldMonsterRole(map)
        : { shouldSimulateLocally: true };
      if (!roleInfo.shouldSimulateLocally) {
        for (let i = state.respawnQueue.length - 1; i >= 0; i--) {
          state.respawnQueue[i].timer = Math.max(0.05, state.respawnQueue[i].timer - dt);
        }
        return;
      }
      for (let i = state.respawnQueue.length - 1; i >= 0; i--) {
        state.respawnQueue[i].timer -= dt;
        if (state.respawnQueue[i].timer <= 0) {
          const entry = state.respawnQueue[i];
          spawnMonsterInZone(entry.zone, undefined, map, {
            slotId: entry.slotId,
            zoneIdx: entry.zoneIdx
          });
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

  function distPointToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-8) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function chooseDeterministicDetourSign(map, px, py, tx, ty, prop, slideRadius) {
    const effR = (prop.radius || 0.45) + slideRadius * 0.65 + 0.02;
    const baseAng = Math.atan2(py - prop.y, px - prop.x);
    const evalSide = (sgn) => {
      const angA = baseAng + sgn * 0.7;
      const angB = baseAng + sgn * 1.4;
      const ax = prop.x + Math.cos(angA) * effR;
      const ay = prop.y + Math.sin(angA) * effR;
      const bx = prop.x + Math.cos(angB) * effR;
      const by = prop.y + Math.sin(angB) * effR;
      const penalty =
        (isBlockedByProp(map, ax, ay, slideRadius) ? 45 : 0) +
        (isBlockedByProp(map, bx, by, slideRadius) ? 45 : 0);
      return Math.hypot(tx - bx, ty - by) + 0.35 * Math.hypot(tx - ax, ty - ay) + penalty;
    };
    const costPlus = evalSide(1);
    const costMinus = evalSide(-1);
    if (Math.abs(costPlus - costMinus) > 1e-5) {
      return costPlus < costMinus ? 1 : -1;
    }
    const midX = (map.width || map.size) * 0.5;
    const midY = (map.height || map.size) * 0.5;
    const angPlus = baseAng + 1.05;
    const angMinus = baseAng - 1.05;
    const centerPlus = Math.hypot(prop.x + Math.cos(angPlus) * effR - midX, prop.y + Math.sin(angPlus) * effR - midY);
    const centerMinus = Math.hypot(prop.x + Math.cos(angMinus) * effR - midX, prop.y + Math.sin(angMinus) * effR - midY);
    return centerPlus <= centerMinus ? 1 : -1;
  }

  function orbitStepAroundProp(map, p, speedLen, slideRadius, signOrder, canAcceptPos) {
    const player = state.player;
    const effR = (p.radius || 0.45) + slideRadius * 0.65;
    const rx = player.x - p.x;
    const ry = player.y - p.y;
    const rDist = Math.hypot(rx, ry);
    const onx = rDist > 1e-5 ? rx / rDist : 1;
    const ony = rDist > 1e-5 ? ry / rDist : 0;
    const orbitR = Math.max(rDist, effR + 0.004);
    const baseAng = Math.atan2(ony, onx);

    for (const sgn of signOrder) {
      for (const scale of [1.0, 0.7, 0.4]) {
        const dTheta = (speedLen * scale) / orbitR;
        const ang = baseAng + sgn * dTheta;
        const cx = p.x + Math.cos(ang) * orbitR;
        const cy = p.y + Math.sin(ang) * orbitR;
        if (canAcceptPos(cx, cy)) {
          player.x = cx;
          player.y = cy;
          return sgn;
        }
      }
    }
    return 0;
  }

  function moveToward(map, tx, ty, dt) {
    const player = state.player;
    facePoint(tx, ty);
    const dx = tx - player.x;
    const dy = ty - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.05) return false;
    const step = Math.min(dist, state.derivedStats.moveSpeed * dt);
    const ux = dx / dist;
    const uy = dy / dist;
    const slideRadius = Math.max(0.24, PLAYER_COLLISION_RADIUS - COLLISION_SKIN_EPS);

    const detour = state.stuckWatchdog.detour || (state.stuckWatchdog.detour = {
      sign: 0,
      prop: null,
      timer: 0,
      hitStreak: 0,
      lastTx: NaN,
      lastTy: NaN
    });
    if (Number.isFinite(detour.lastTx) && Math.hypot(tx - detour.lastTx, ty - detour.lastTy) > 2.5) {
      detour.sign = 0;
      detour.prop = null;
      detour.timer = 0;
      detour.hitStreak = 0;
    }
    detour.lastTx = tx;
    detour.lastTy = ty;

    const nextX = player.x + ux * step;
    const nextY = player.y + uy * step;
    const directHit = findPropOverlap(map, nextX, nextY, slideRadius);

    if (!directHit && detour.timer <= 0) {
      detour.hitStreak = 0;
      return stepMove(map, ux * step, uy * step, 0);
    }

    if (!directHit && detour.timer > 0) {
      const p = detour.prop;
      const effR = p ? (p.radius || 0.45) + slideRadius * 0.65 : 0;
      const targetInsideProp = p && Math.hypot(tx - p.x, ty - p.y) < effR;
      const lookEnd = Math.min(dist, Math.max(step * 3.0, (p ? effR * 1.35 : 0.6)));
      const segClearOfDetourProp =
        !p ||
        targetInsideProp ||
        distPointToSegment(p.x, p.y, player.x, player.y, player.x + ux * lookEnd, player.y + uy * lookEnd) >= effR;

      if (segClearOfDetourProp) {
        detour.sign = 0;
        detour.prop = null;
        detour.timer = 0;
        detour.hitStreak = 0;
        return stepMove(map, ux * step, uy * step, 0);
      }
      detour.timer = Math.max(0, detour.timer - dt);
      return stepMove(map, ux * step, uy * step, detour.sign || 1);
    }

    if (directHit && directHit.type === 'prop') {
      const p = directHit.prop;
      if (detour.prop === p) {
        detour.hitStreak = (detour.hitStreak || 0) + 1;
      } else {
        detour.prop = p;
        detour.hitStreak = 1;
        detour.sign = 0;
      }

      // 1회성 스침(hitStreak === 1)이고 단일 축 슬라이딩이 자연스럽게 통과하는 경우 평시 물리 유지,
      // 연속 접촉(hitStreak >= 2) 또는 정면/모서리 걸림 시 결정론적 우회 궤도(detour.sign) 고정
      if (detour.hitStreak >= 2 || detour.timer > 0) {
        if (detour.sign === 0) {
          detour.sign = chooseDeterministicDetourSign(map, player.x, player.y, tx, ty, p, slideRadius);
        }
        detour.timer = 0.75;
        return stepMove(map, ux * step, uy * step, detour.sign);
      }
    }

    return stepMove(map, ux * step, uy * step, 0);
  }

  function stepMove(map, vx, vy, detourSign = 0) {
    const player = state.player;
    const speedLen = Math.hypot(vx, vy);
    if (speedLen <= 1e-6) return false;

    const slideRadius = Math.max(0.24, PLAYER_COLLISION_RADIUS - COLLISION_SKIN_EPS);
    if (isBlockedByProp(map, player.x, player.y, slideRadius)) {
      ensurePlayerUnstuck(map);
    }

    const curOverlap = calcTotalOverlapDepth(map, player.x, player.y, slideRadius);
    const canAcceptPos = (tx, ty) => {
      const ov = calcTotalOverlapDepth(map, tx, ty, slideRadius);
      if (ov.count === 0) return true;
      if (curOverlap.count > 0 && ov.count <= curOverlap.count && ov.totalDepth < curOverlap.totalDepth - 1e-5) {
        return true;
      }
      return false;
    };

    const nx = player.x + vx;
    const ny = player.y + vy;
    if (detourSign === 0 && canAcceptPos(nx, ny)) {
      player.x = nx;
      player.y = ny;
      return true;
    }

    state.stuckWatchdog.hadCollisionThisTick = true;
    const hit = findPropOverlap(map, nx, ny, slideRadius);

    // 활성 우회 궤도(detourSign !== 0) 중에는 목표 구조물 외곽 원호를 따라 일관된 방향으로 회전
    if (detourSign !== 0) {
      const activeProp = (hit && hit.type === 'prop' ? hit.prop : null) || state.stuckWatchdog?.detour?.prop;
      if (activeProp) {
        const usedSign = orbitStepAroundProp(
          map,
          activeProp,
          speedLen,
          slideRadius,
          [detourSign, -detourSign],
          canAcceptPos
        );
        if (usedSign !== 0) {
          if (usedSign !== detourSign && state.stuckWatchdog?.detour) {
            state.stuckWatchdog.detour.sign = usedSign;
          }
          return true;
        }
      }
    }

    // 평시 단일 틱 벽면 접촉: X축 / Y축 분리 슬라이딩 우선 시도
    const canSlideX = Math.abs(vx) > 1e-5 && canAcceptPos(player.x + vx, player.y);
    const canSlideY = Math.abs(vy) > 1e-5 && canAcceptPos(player.x, player.y + vy);

    if (canSlideX && (!canSlideY || Math.abs(vx) >= Math.abs(vy))) {
      const fullX = player.x + Math.sign(vx) * speedLen;
      player.x = canAcceptPos(fullX, player.y) ? fullX : player.x + vx;
      return true;
    }
    if (canSlideY) {
      const fullY = player.y + Math.sign(vy) * speedLen;
      player.y = canAcceptPos(player.x, fullY) ? fullY : player.y + vy;
      return true;
    }
    if (canSlideX) {
      const fullX = player.x + Math.sign(vx) * speedLen;
      player.x = canAcceptPos(fullX, player.y) ? fullX : player.x + vx;
      return true;
    }

    // 두 축 분리 이동이 모두 막히는 원형 모서리 접촉: 현재 플레이어 위치 기준 실제 외향 법선으로 원호 슬라이딩
    if (hit && hit.type === 'prop') {
      const p = hit.prop;
      const rx = player.x - p.x;
      const ry = player.y - p.y;
      const rDist = Math.hypot(rx, ry);
      const onx = rDist > 1e-5 ? rx / rDist : hit.nx;
      const ony = rDist > 1e-5 ? ry / rDist : hit.ny;
      const dotCcw = -ony * vx + onx * vy;
      const dotCw = ony * vx - onx * vy;
      const signOrder = Math.abs(dotCcw - dotCw) > 1e-6 ? (dotCcw >= dotCw ? [1, -1] : [-1, 1]) : [1, -1];
      if (orbitStepAroundProp(map, p, speedLen, slideRadius, signOrder, canAcceptPos) !== 0) {
        return true;
      }
    }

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

    for (const scale of [1.0, 0.65, 0.35]) {
      for (const t of tangents) {
        const cx = player.x + t.tx * speedLen * scale;
        const cy = player.y + t.ty * speedLen * scale;
        if (canAcceptPos(cx, cy)) {
          player.x = cx;
          player.y = cy;
          return true;
        }
      }
    }
    return false;
  }

  function getLiveHazardTelegraphs(map) {
    if (!map || map.isSafeZone || map.safe) return [];
    const deadUids = new Set();
    const byId = new Map();

    for (const m of state.monsters || []) {
      if (!m) continue;
      if (m.hp <= 0) {
        if (m.uid) deadUids.add(m.uid);
        continue;
      }
      if (
        m.patternState?.state === BOSS_PATTERN_STATES.TELEGRAPH &&
        m.patternState.activeTelegraph
      ) {
        const tg = m.patternState.activeTelegraph;
        byId.set(tg.id || `${m.uid}_tg`, tg);
      }
    }

    for (const tg of state.activeTelegraphs || []) {
      if (!tg) continue;
      if (tg.bossUid && deadUids.has(tg.bossUid)) continue;
      const key = tg.id || `${tg.bossUid || 'boss'}_${tg.patternId || 'pat'}`;
      if (!byId.has(key)) {
        byId.set(key, tg);
      }
    }

    return Array.from(byId.values());
  }

  function collectCoPartyMemberIds() {
    const ids = new Set();
    const list = state.socialState?.partyMembers;
    if (Array.isArray(list)) {
      for (const m of list) {
        const cid = String(m?.character_id ?? m?.characterId ?? m?.id ?? '').trim();
        if (cid) ids.add(cid);
      }
    }
    if (Array.isArray(state.partyMemberIds)) {
      for (const id of state.partyMemberIds) {
        const cid = String(id || '').trim();
        if (cid) ids.add(cid);
      }
    }
    return ids;
  }

  function resolveAutoTargetOwnershipContext(map) {
    const roleInfo = actions.resolveOpenFieldMonsterRole?.(map);
    if (roleInfo?.mode !== 'shared') {
      return { selfActorId: '', partyMemberIds: null };
    }
    const selfActorId = String(state.activeCharacterId || state.player?.id || '').trim();
    return {
      selfActorId,
      partyMemberIds: collectCoPartyMemberIds()
    };
  }
  function resetEvasionState() {
    if (!state.evasionState) {
      state.evasionState = { active: false, telegraphId: null, chosenSide: 0 };
      return;
    }
    state.evasionState.active = false;
    state.evasionState.telegraphId = null;
    state.evasionState.chosenSide = 0;
  }

  function stepAutoHuntTelegraphEvasion(map, dt, liveTelegraphs, slideRadius) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;
    if (
      !actorState?.autoHunt ||
      !player ||
      !(player.hp > 0) ||
      !derivedStats ||
      !map ||
      map.isSafeZone ||
      map.safe ||
      !Array.isArray(liveTelegraphs) ||
      liveTelegraphs.length === 0
    ) {
      resetEvasionState();
      return { evading: false, moved: false, dirX: 0, dirY: 0 };
    }

    const evState =
      state.evasionState ||
      (state.evasionState = { active: false, telegraphId: null, chosenSide: 0 });

    const threats = [];
    for (const tg of liveTelegraphs) {
      const margin =
        evState.active && evState.telegraphId === tg.id
          ? TELEGRAPH_EVADE_EXIT_MARGIN
          : TELEGRAPH_EVADE_ENTER_MARGIN;
      if (isPointInTelegraphDanger(tg, player.x, player.y, margin)) {
        threats.push({
          tg,
          signedDist: getTelegraphSignedDistance(tg, player.x, player.y)
        });
      }
    }

    if (threats.length === 0) {
      resetEvasionState();
      return { evading: false, moved: false, dirX: 0, dirY: 0 };
    }

    threats.sort((a, b) => {
      const remA = Number.isFinite(Number(a.tg.remainSec)) ? Number(a.tg.remainSec) : Infinity;
      const remB = Number.isFinite(Number(b.tg.remainSec)) ? Number(b.tg.remainSec) : Infinity;
      if (Math.abs(remA - remB) > 1e-5) return remA - remB;
      if (Math.abs(a.signedDist - b.signedDist) > 1e-5) return a.signedDist - b.signedDist;
      return String(a.tg.id || '').localeCompare(String(b.tg.id || ''));
    });

    const targetTg = threats[0].tg;
    if (evState.telegraphId !== targetTg.id) {
      evState.telegraphId = targetTg.id;
      evState.chosenSide = 0;
    }
    evState.active = true;

    actorState.moveTarget = null;
    if (actorState.interactTarget?.kind === 'drop') {
      actorState.interactTarget = null;
    }
    if (state.stuckWatchdog?.detour) {
      state.stuckWatchdog.detour.sign = 0;
      state.stuckWatchdog.detour.prop = null;
      state.stuckWatchdog.detour.timer = 0;
      state.stuckWatchdog.detour.hitStreak = 0;
    }

    const bossMob =
      targetTg.bossUid && Array.isArray(state.monsters)
        ? state.monsters.find((m) => m && m.hp > 0 && m.uid === targetTg.bossUid)
        : null;
    const anchorX = Number.isFinite(Number(bossMob?.homeX))
      ? Number(bossMob.homeX)
      : (map.width || map.size) * 0.5;
    const anchorY = Number.isFinite(Number(bossMob?.homeY))
      ? Number(bossMob.homeY)
      : (map.height || map.size) * 0.5;
    let avoidFurtherFromAnchor = false;
    if (bossMob) {
      const leashRange = Math.max(4, Number(bossMob.tpl?.leashRange || 16));
      const keepRadius = Math.min(3.2, leashRange * 0.25);
      const bossHomeDist = Math.hypot(bossMob.x - anchorX, bossMob.y - anchorY);
      const radialOutwardDot =
        (player.x - targetTg.x) * (bossMob.x - anchorX) +
        (player.y - targetTg.y) * (bossMob.y - anchorY);
      if (bossHomeDist >= keepRadius && radialOutwardDot > 0) {
        avoidFurtherFromAnchor = true;
      }
    }

    const plan = computeTelegraphEscapePlan(targetTg, player.x, player.y, {
      safetyMargin: TELEGRAPH_EVADE_EXIT_MARGIN,
      preferredSide: evState.chosenSide,
      isBlocked: (wx, wy) => isBlockedByProp(map, wx, wy, slideRadius),
      otherTelegraphs: liveTelegraphs,
      mapWidth: map.width || map.size,
      mapHeight: map.height || map.size,
      anchorX,
      anchorY,
      avoidFurtherFromAnchor
    });

    const step = derivedStats.moveSpeed * dt;
    if (step <= 1e-6) {
      return {
        evading: true,
        moved: false,
        dirX: plan.primary.dirX,
        dirY: plan.primary.dirY
      };
    }

    const prevX = player.x;
    const prevY = player.y;
    const prevSigned = getTelegraphSignedDistance(targetTg, prevX, prevY);
    const candidates = [plan.primary, ...plan.fallbacks];

    for (const cand of candidates) {
      player.x = prevX;
      player.y = prevY;
      const ok = stepMove(map, cand.dirX * step, cand.dirY * step, 0);
      if (!ok) continue;
      const effDisp = (player.x - prevX) * cand.dirX + (player.y - prevY) * cand.dirY;
      const nextSigned = getTelegraphSignedDistance(targetTg, player.x, player.y);
      const signedGain = nextSigned - prevSigned;
      if (effDisp >= step * 0.25 || signedGain >= step * 0.2) {
        evState.chosenSide = cand.side || 1;
        facePoint(player.x + cand.dirX, player.y + cand.dirY);
        return {
          evading: true,
          moved: true,
          dirX: cand.dirX,
          dirY: cand.dirY
        };
      }
    }

    // 모든 직선/측면 후보가 막힌 극단적 협소 지형 폴백: [BUG-1] 끼임 탈출 보정 실행
    player.x = prevX;
    player.y = prevY;
    const nudged = nudgePlayerFromStuck(map, plan.primary.dirX, plan.primary.dirY);
    if (nudged) {
      facePoint(player.x + plan.primary.dirX, player.y + plan.primary.dirY);
    }
    return {
      evading: true,
      moved: nudged,
      dirX: plan.primary.dirX,
      dirY: plan.primary.dirY
    };
  }

  function wouldStepIntoActiveTelegraph(liveTelegraphs, tx, ty, dt) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    if (
      !player ||
      !derivedStats ||
      !Array.isArray(liveTelegraphs) ||
      liveTelegraphs.length === 0
    ) {
      return false;
    }
    const dx = tx - player.x;
    const dy = ty - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 1e-5) return false;
    const probeLen = Math.min(dist, Math.max(0.18, derivedStats.moveSpeed * dt * 1.15));
    const nx = player.x + (dx / dist) * probeLen;
    const ny = player.y + (dy / dist) * probeLen;
    const holdMargin = TELEGRAPH_EVADE_ENTER_MARGIN + 0.03;

    for (const tg of liveTelegraphs) {
      const curSd = getTelegraphSignedDistance(tg, player.x, player.y);
      const nextSd = getTelegraphSignedDistance(tg, nx, ny);
      if (nextSd < holdMargin && nextSd < curSd - 1e-5) {
        return true;
      }
    }
    return false;
  }

  function runAutoHuntBrain(map, dt, liveTelegraphs = []) {
    const player = state.player;
    const derivedStats = state.derivedStats;
    const actorState = state.actorState;

    if (map.isSafeZone || map.safe || map.id === 'whisper_isle') {
      if (actorState.autoSafeStandby || Number(actorState.sanctuaryShackleTimer || 0) > 0) {
        actorState.targetMonster = null;
        actorState.moveTarget = null;
        actorState.interactTarget = null;
        actorState.pose = 'idle';
        return;
      }
      const portal = map.portals?.[0];
      if (portal) {
        moveToward(map, portal.x, portal.y, dt);
        actorState.pose = 'walk';
      } else {
        actorState.pose = 'idle';
      }
      return;
    }

    const survivalSkillOn =
      typeof player.autoSettings?.autoSurvivalSkill === 'boolean'
        ? player.autoSettings.autoSurvivalSkill
        : player.autoSettings?.autoUseSkill !== false;
    if (
      survivalSkillOn &&
      (player.hp / derivedStats.maxHp) < 0.62 &&
      (actorState.skillGcdTimer || 0) <= 0 &&
      !((actorState.stunTimer || 0) > 0) &&
      actorState.cannotAct !== true
    ) {
      const cls = GameData.CLASSES[player.classId];
      if (
        Number(cls?.secondarySkill?.healBase) > 0 &&
        actorState.secondarySkillCd <= 0 &&
        player.mp >= cls.secondarySkill.mpCost
      ) {
        actions.useSecondarySkill?.();
      }
    }

    const simNow = state.worldTime || 0;
    const isTemporarilyExcluded = (obj) => (unreachableUntilByTarget.get(obj) || 0) > simNow;

    const MAX_EQUIP_BAG_SLOTS = 50;
    const isEquipBagFull = (player.bagEquips?.length || 0) >= MAX_EQUIP_BAG_SLOTS;

    if (player.autoSettings.autoLoot && state.groundDrops.length > 0) {
      let nearestDrop = null;
      let minDropDist = 5.2;
      state.groundDrops.forEach((d) => {
        if (isTemporarilyExcluded(d)) return;
        if (isEquipBagFull && d.kind === 'equip') {
          const tpl = GameData.EQUIP_TEMPLATES[d.templateId];
          const isLegendDrop = Boolean(tpl && (tpl.rarity === 'legend' || tpl.grade === 'legendary'));
          const hasWhSpace = (player.warehouse?.equips?.length || 0) < 100;
          const willAutoSell = shouldAutoSellDroppedEquip({
            tpl,
            affixId: d.affixId,
            settings: player.autoSettings,
            isBound: Boolean(GameData.isBoundItem?.(d.templateId))
          });
          if (!willAutoSell && (!isLegendDrop || !hasWhSpace)) return;
        }
        if (
          liveTelegraphs.length > 0 &&
          liveTelegraphs.some((tg) =>
            isPointInTelegraphDanger(tg, d.x, d.y, TELEGRAPH_EVADE_ENTER_MARGIN)
          )
        ) {
          return;
        }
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

    // 타겟 우선순위: 내 교전 적 > 같은 파티원 교전 협공 적 > 비선점 근거리 적 > (비파티 타 유저 선공 일반 몹 후순위 유예)
    const ownerCtx = resolveAutoTargetOwnershipContext(map);
    const picked = selectAutoTarget({
      player,
      monsters: state.monsters,
      isExcluded: isTemporarilyExcluded,
      selfActorId: ownerCtx.selfActorId,
      partyMemberIds: ownerCtx.partyMemberIds
    });
    if (picked.target) {
      actorState.targetMonster = picked.target;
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
    let autoCastCheckedThisTick = false;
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

    const slideRadius = Math.max(0.24, PLAYER_COLLISION_RADIUS - COLLISION_SKIN_EPS);
    const getPointSurfaceReach = (px, py, baseReach) => {
      const ov = findPropOverlap(map, px, py, slideRadius);
      if (ov?.type === 'prop') {
        const effR = (ov.prop.radius || 0.45) + slideRadius * 0.65;
        const insideDist = Math.hypot(px - ov.prop.x, py - ov.prop.y);
        return Math.max(baseReach, effR - insideDist + 0.22);
      }
      return baseReach;
    };

    for (let i = state.groundDrops.length - 1; i >= 0; i--) {
      const d = state.groundDrops[i];
      if (Math.hypot(player.x - d.x, player.y - d.y) <= getPointSurfaceReach(d.x, d.y, 1.35)) {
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

    const liveTelegraphs =
      actorState.autoHunt && player.hp > 0 ? getLiveHazardTelegraphs(map) : [];
    if (liveTelegraphs.length === 0 && state.evasionState?.active) {
      resetEvasionState();
    }

    if (screenDx !== 0 || screenDy !== 0) {
      resetEvasionState();
      const wxDir = screenDy + screenDx;
      const wyDir = screenDy - screenDx;
      const len = Math.hypot(wxDir, wyDir) || 1;
      hasMoveIntent = true;
      intentDx = wxDir / len;
      intentDy = wyDir / len;
      actorState.moveTarget = null;
      actorState.interactTarget = null;
      if (stuckWatchdog.detour) {
        stuckWatchdog.detour.sign = 0;
        stuckWatchdog.detour.prop = null;
        stuckWatchdog.detour.timer = 0;
      }
      if (screenDx !== 0) actorState.facing = screenDx > 0 ? 1 : -1;
      moved = stepMove(map, intentDx * derivedStats.moveSpeed * dt, intentDy * derivedStats.moveSpeed * dt);
    } else if (actorState.autoHunt && liveTelegraphs.length > 0) {
      const evadeRes = stepAutoHuntTelegraphEvasion(map, dt, liveTelegraphs, slideRadius);
      if (evadeRes.evading) {
        hasMoveIntent = true;
        intentDx = evadeRes.dirX;
        intentDy = evadeRes.dirY;
        moved = evadeRes.moved;
      } else if (actorState.interactTarget) {
        const { kind, ref } = actorState.interactTarget;
        const baseStop = kind === 'npc' ? 1.85 : 0.9;
        const stopDist = kind === 'drop' ? getPointSurfaceReach(ref.x, ref.y, baseStop) : baseStop;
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
        } else if (kind === 'drop' && wouldStepIntoActiveTelegraph(liveTelegraphs, ref.x, ref.y, dt)) {
          actorState.interactTarget = null;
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
            autoCastCheckedThisTick = true;
            actions.tryAutoCastSkills?.();
            if (actorState.attackCooldown <= 0) {
              actions.performNormalAttack?.(mob);
            }
          } else if (!wouldStepIntoActiveTelegraph(liveTelegraphs, mob.x, mob.y, dt)) {
            hasMoveIntent = true;
            intentDx = mob.x - player.x;
            intentDy = mob.y - player.y;
            moved = moveToward(map, mob.x, mob.y, dt);
          } else if (
            (typeof player.autoSettings?.autoSurvivalSkill === 'boolean'
              ? player.autoSettings.autoSurvivalSkill
              : player.autoSettings?.autoUseSkill !== false) &&
            player.hp / derivedStats.maxHp < 0.62 &&
            (actorState.skillGcdTimer || 0) <= 0 &&
            !((actorState.stunTimer || 0) > 0) &&
            actorState.cannotAct !== true
          ) {
            const cls = GameData.CLASSES[player.classId];
            if (
              Number(cls?.secondarySkill?.healBase) > 0 &&
              actorState.secondarySkillCd <= 0 &&
              player.mp >= cls.secondarySkill.mpCost
            ) {
              actions.useSecondarySkill?.();
            }
          }
        }
      } else {
        runAutoHuntBrain(map, dt, liveTelegraphs);
      }
    } else if (actorState.interactTarget) {
      const { kind, ref } = actorState.interactTarget;
      const baseStop = kind === 'npc' ? 1.85 : 0.9;
      const stopDist = kind === 'drop' ? getPointSurfaceReach(ref.x, ref.y, baseStop) : baseStop;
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
        if (actorState.autoHunt && dist > derivedStats.attackRange) {
          const ownerCtx = resolveAutoTargetOwnershipContext(map);
          if (
            ownerCtx.selfActorId &&
            classifyMonsterTargetRelation(mob, ownerCtx) === 'claimed_other' &&
            state.monsters.some(
              (m) => m && m.hp > 0 && classifyMonsterTargetRelation(m, ownerCtx) !== 'claimed_other'
            )
          ) {
            actorState.targetMonster = null;
            runAutoHuntBrain(map, dt);
            return;
          }
        }
        facePoint(mob.x, mob.y);

        if (dist <= derivedStats.attackRange) {
          if (actorState.autoHunt) {
            autoCastCheckedThisTick = true;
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
      const arriveDist = getPointSurfaceReach(actorState.moveTarget.x, actorState.moveTarget.y, 0.22);
      if (dist <= arriveDist) {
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

    if (
      actorState.autoHunt &&
      !autoCastCheckedThisTick &&
      (player.classId === 'elf' || player.classId === 'wizard') &&
      screenDx === 0 &&
      screenDy === 0 &&
      player.hp > 0
    ) {
      actions.tryAutoCastSkills?.();
    }

    if (hasMoveIntent) {
      const progressThreshold = Math.max(0.42, STUCK_MIN_DISP * 8.4);
      const disp = Math.hypot(player.x - stuckWatchdog.anchorX, player.y - stuckWatchdog.anchorY);
      if (disp >= progressThreshold) {
        stuckWatchdog.timer = 0;
        stuckWatchdog.collisionTicks = 0;
        stuckWatchdog.strikes = 0;
        stuckWatchdog.anchorX = player.x;
        stuckWatchdog.anchorY = player.y;
      } else {
        stuckWatchdog.timer += dt;
        if (!moved || stuckWatchdog.hadCollisionThisTick) {
          stuckWatchdog.collisionTicks += 1;
        }
        if (
          stuckWatchdog.timer >= STUCK_WATCHDOG_SEC &&
          stuckWatchdog.collisionTicks >= 3 &&
          stuckWatchdog.cooldown <= 0
        ) {
          if (stuckWatchdog.detour) {
            stuckWatchdog.detour.sign = -(stuckWatchdog.detour.sign || 1);
            stuckWatchdog.detour.timer = 0.9;
          }
          stuckWatchdog.strikes = (stuckWatchdog.strikes || 0) + 1;
          const nudged = nudgePlayerFromStuck(map, intentDx, intentDy);
          if (nudged) moved = true;
          if (stuckWatchdog.strikes >= 3) {
            stuckWatchdog.strikes = 0;
            const simNow = state.worldTime || 0;
            if (actorState.moveTarget) {
              actorState.moveTarget = null;
            } else if (actorState.autoHunt && actorState.interactTarget?.ref) {
              unreachableUntilByTarget.set(actorState.interactTarget.ref, simNow + 4.0);
              actorState.interactTarget = null;
            } else if (actorState.autoHunt && actorState.targetMonster) {
              unreachableUntilByTarget.set(actorState.targetMonster, simNow + 4.0);
              actorState.targetMonster = null;
            }
          }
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
      stuckWatchdog.strikes = 0;
      stuckWatchdog.anchorX = player.x;
      stuckWatchdog.anchorY = player.y;
    }

    if (!(state.powerSaveActive || PowerSaveManager.isPowerSaveActive())) {
      actorState.animTimer += dt;
    }
    resolveEntityMotionPose(actorState, {
      moved,
      forceMoveCancel: Boolean(state.evasionState?.active)
    });
  }

  function clearBossTelegraphs(bossUid = null) {
    if (!Array.isArray(state.activeTelegraphs)) {
      state.activeTelegraphs = [];
    }
    if (!bossUid) {
      state.activeTelegraphs = [];
      for (const m of state.monsters || []) {
        if (m?.patternState) cancelBossTelegraph(m.patternState);
      }
      return;
    }
    state.activeTelegraphs = state.activeTelegraphs.filter((t) => t.bossUid !== bossUid);
    for (const m of state.monsters || []) {
      if (m && m.uid === bossUid && m.patternState?.activeTelegraph) {
        cancelBossTelegraph(m.patternState);
      }
    }
  }

  function syncActiveTelegraphs() {
    const live = [];
    for (const m of state.monsters || []) {
      if (!m) continue;
      if (m.hp <= 0) {
        if (m.patternState?.activeTelegraph) cancelBossTelegraph(m.patternState);
        continue;
      }
      if (
        m.patternState?.state === BOSS_PATTERN_STATES.TELEGRAPH &&
        m.patternState.activeTelegraph
      ) {
        live.push(m.patternState.activeTelegraph);
      }
    }
    state.activeTelegraphs = live;
    return live;
  }

  function updateMonsters(dt) {
    const player = state.player;
    const map = GameData.MAPS[player?.mapId];
    if (!map || map.isSafeZone) {
      if (state.activeTelegraphs?.length) state.activeTelegraphs = [];
      return;
    }

    const roleInfo = actions.stepOpenFieldBeforeMonsterTick
      ? actions.stepOpenFieldBeforeMonsterTick(map, dt)
      : { shouldSimulateLocally: true, mode: 'local' };

    if (!roleInfo.shouldSimulateLocally) {
      for (const mob of state.monsters) {
        if (!mob || mob.hp <= 0) continue;
        stepMonsterPositionInterpolation(mob, dt);
        mob.animTimer = (mob.animTimer || 0) + dt;
        if (mob.hitFlashTimer > 0) mob.hitFlashTimer = Math.max(0, mob.hitFlashTimer - dt);
        if (mob.attackAnimTimer > 0) mob.attackAnimTimer = Math.max(0, mob.attackAnimTimer - dt);
        if (mob.stunTimer > 0) mob.stunTimer = Math.max(0, mob.stunTimer - dt);
        if ((mob.bindTimer || 0) > 0) {
          mob.bindTimer = Math.max(0, mob.bindTimer - dt);
          if (mob.bindTimer === 0) mob.bindSlowRatio = 0;
        }
      }
      syncActiveTelegraphs();
      return;
    }

    syncActiveTelegraphs();

    const targetInSafe = Boolean(
      map.isSafeZone || map.safe || isPointInSafePad(map, player.x, player.y)
    );

    const selfActorId = String(state.activeCharacterId || player?.id || player?.nickname || 'self');
    const selfFormId =
      (player?.buffs?.tacticalFormRemainSec || 0) > 0 &&
      isValidTacticalFormId(player?.buffs?.tacticalFormId)
        ? player.buffs.tacticalFormId
        : null;
    const mapWarZone = Boolean(map.warZone);
    const sharedCandidates = [];
    if (player && player.hp > 0) {
      sharedCandidates.push({
        actorId: selfActorId,
        x: player.x,
        y: player.y,
        hp: player.hp,
        level: player.level || 1,
        formId: selfFormId,
        mapWarZone,
        inSafe: targetInSafe,
        isRemote: false,
        entity: player
      });
    }
    if (roleInfo.mode === 'shared' && typeof actions.getSameMapRemotePeers === 'function') {
      const peers = actions.getSameMapRemotePeers(map.id) || [];
      for (const p of peers) {
        const pid = String(p?.id ?? p?.character_id ?? '').trim();
        if (!pid || pid === selfActorId) continue;
        if (!Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) continue;
        const peerFormId = isValidTacticalFormId(p.formId) ? p.formId : null;
        const peerLevel = Math.max(1, Math.floor(Number(p.level) || 1));
        sharedCandidates.push({
          actorId: pid,
          x: Number(p.x),
          y: Number(p.y),
          hp: 100,
          level: peerLevel,
          formId: peerFormId,
          mapWarZone,
          inSafe: isPointInSafePad(map, Number(p.x), Number(p.y)),
          isRemote: true,
          entity: {
            x: Number(p.x),
            y: Number(p.y),
            hp: 100,
            level: peerLevel,
            formId: peerFormId
          }
        });
      }
    }

    function selectMonsterTargetActor(mob) {
      return selectAuthoritativeAggroTarget(mob, sharedCandidates, {
        nowMs: state.lastWallTickAt || Date.now(),
        mapWarZone
      });
    }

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

    let activeTargetSelection = { actorId: selfActorId, entity: player, inSafe: targetInSafe, isRemote: false };

    const aiCtx = {
      target: player && player.hp > 0 ? player : null,
      targetFormId: selfFormId,
      targetLevel: player?.level || 1,
      mapWarZone,
      isTargetInSafeZone: targetInSafe,
      inSafeZone: Boolean(map.isSafeZone || map.safe),
      worldPhase: state.worldClock?.phaseId || 'day',
      isPointInSafePad: (nx, ny) => isPointInSafePad(map, nx, ny),
      canMoveTo: canMoveMonster,
      countActiveSummons: (summoner) =>
        state.monsters.filter((m) => m.hp > 0 && m.summonerUid === summoner.uid).length,
      onSummon: (summoner, info) => {
        const aliveTotal = state.monsters.filter((m) => m.hp > 0).length;
        if (aliveTotal >= 40) return;
        const subTpl = GameData.MONSTERS[info.monsterId];
        if (!subTpl) return;
        const usedSummonSlots = new Set(
          state.monsters
            .filter((m) => Number.isInteger(m?.slotId) && m.slotId >= SUMMON_SLOT_BASE)
            .map((m) => m.slotId)
        );
        let summonSlotId = SUMMON_SLOT_BASE;
        while (usedSummonSlots.has(summonSlotId)) summonSlotId += 1;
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
        minion.slotId = summonSlotId;
        minion.zoneIdx = -1;
        minion.spawnSeq = ++state.monsterSpawnSeq;
        minion.targetActorId = summoner.targetActorId || null;
        minion.firstAttackerId = summoner.firstAttackerId || null;
        minion.threatByActor = new Map();
        minion.provoked = true;
        state.monsters.push(minion);
        spawnBurstParticles(info.x, info.y, '#c084fc', 10);
        addFloatingText(info.x, info.y - 0.25, '하수인 소환!', 'crit');
      },
      onAttack: (attacker, atkInfo) => {
        if (activeTargetSelection.isRemote) return;
        actions.executeMonsterAttack?.(attacker, atkInfo);
      },
      onTelegraphStart: (boss, telegraph) => {
        state.activeTelegraphs = (state.activeTelegraphs || []).filter(
          (t) => t.bossUid !== boss.uid
        );
        state.activeTelegraphs.push(telegraph);
      },
      onTelegraphCancel: (boss) => {
        clearBossTelegraphs(boss?.uid);
      },
      onPatternExecute: (boss, pattern, telegraph) => {
        clearBossTelegraphs(boss?.uid);
        if (!activeTargetSelection.isRemote && actions.executeBossPattern) {
          return actions.executeBossPattern(boss, pattern, telegraph);
        }
        return { hit: false, dodged: false, damage: 0 };
      }
    };

    const snapshot = [...state.monsters];
    for (const mob of snapshot) {
      if (mob.hp <= 0) continue;
      activeTargetSelection = selectMonsterTargetActor(mob);
      aiCtx.target = activeTargetSelection.entity;
      aiCtx.targetFormId = activeTargetSelection.formId ?? null;
      aiCtx.targetLevel = activeTargetSelection.level ?? player?.level ?? 1;
      aiCtx.isTargetInSafeZone = activeTargetSelection.inSafe;
      const aiRes = updateMonsterAI(mob, aiCtx, dt);
      if (aiRes?.returnedHome) {
        clearMonsterThreat(mob);
      } else if (mob.aiState === 'chase' || mob.aiState === 'attack') {
        mob.targetActorId = activeTargetSelection.actorId || null;
      } else {
        mob.targetActorId = null;
      }
    }

    syncActiveTelegraphs();
  }

  function spawnGroundDrop(dropObj, targetMapId = state.player?.mapId) {
    const resolvedMapId = targetMapId || state.player?.mapId || 'whisper_isle';
    const bucket = getMapDrops(resolvedMapId);
    const ttl = Number(dropObj?.ttl ?? 60);
    const entry = {
      ...dropObj,
      uid: `drop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: Date.now(),
      age: 0,
      ttl,
      life: ttl
    };
    bucket.push(entry);

    const dropTier = String(dropObj?.rarity || dropObj?.grade || '').toLowerCase();
    const isPillarBurstTier =
      dropTier === 'legend' ||
      dropTier === 'legendary' ||
      dropTier === 'hero' ||
      dropTier === 'unique';
    if (
      isPillarBurstTier &&
      resolvedMapId === state.player?.mapId &&
      !isPowerSaveActive() &&
      Array.isArray(state.groundEffects) &&
      Number.isFinite(Number(dropObj?.x)) &&
      Number.isFinite(Number(dropObj?.y))
    ) {
      const burstDur = dropTier === 'legend' || dropTier === 'legendary' ? 1.55 : 1.15;
      state.groundEffects.push({
        type: 'loot_drop_pillar',
        rarity: dropTier === 'legend' || dropTier === 'legendary' ? 'legend' : 'hero',
        x: Number(dropObj.x),
        y: Number(dropObj.y),
        life: burstDur,
        maxLife: burstDur
      });
    }
  }

  function collectDrop(index) {
    const player = state.player;
    const d = state.groundDrops[index];
    if (!d || !player) return false;

    const MAX_EQUIP_BAG_SLOTS = 50;
    let autoSoldDrop = false;
    if (d.kind === 'equip') {
      const tpl = GameData.EQUIP_TEMPLATES[d.templateId];
      if (!tpl) {
        state.groundDrops.splice(index, 1);
        return false;
      }
      const isLegend = tpl.rarity === 'legend' || tpl.grade === 'legendary';
      autoSoldDrop =
        !isLegend &&
        shouldAutoSellDroppedEquip({
          tpl,
          affixId: d.affixId,
          settings: player.autoSettings,
          isBound: Boolean(GameData.isBoundItem?.(d.templateId))
        });
      const bagFull = (player.bagEquips?.length || 0) >= MAX_EQUIP_BAG_SLOTS;
      const whHasSpace = (player.warehouse?.equips?.length || 0) < 100;
      if (!autoSoldDrop && bagFull && (!isLegend || !whHasSpace)) {
        const nowMs = Date.now();
        if (!state.lastEquipBagFullLogAt || nowMs - state.lastEquipBagFullLogAt >= 10000) {
          state.lastEquipBagFullLogAt = nowMs;
          actions.log?.(
            `⚠ 장비 가방(${MAX_EQUIP_BAG_SLOTS}/${MAX_EQUIP_BAG_SLOTS}칸)이 가득 차 [${tpl.name}]을(를) 획득할 수 없습니다. 불필요한 장비를 판매하거나 등급별 자동 판매를 켜주세요.`,
            'warn'
          );
        }
        return false;
      }
    }

    state.groundDrops.splice(index, 1);

    if (d.kind === 'gold') {
      player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + d.amount));
      player.gold = player.cur;
      PowerSaveManager.recordGoldGain(d.amount);
      HuntingReportTracker.recordGoldLoot(d.amount);
      SoundEngine.playGoldDrop();
      actions.log?.(`💰 ${d.amount.toLocaleString()} 뎅을 획득했습니다.`, 'gold');
    } else if (d.kind === 'consumable' || d.kind === 'material') {
      const qty = Math.max(1, Math.floor(Number(d.amount ?? d.count ?? 1)));
      player.consumables[d.itemId] = Math.min(9999, (player.consumables[d.itemId] || 0) + qty);
      PowerSaveManager.recordItemGain(d.name || d.itemId, qty);
      HuntingReportTracker.recordMaterialGain(
        GameData.CONSUMABLES?.[d.itemId]?.name || d.name || d.itemId,
        qty
      );
      SoundEngine.playItemDrop(false);
      actions.log?.(`📦 [${d.name}] ${qty}개를 획득했습니다.`, 'drop');
    } else if (d.kind === 'equip') {
      const tpl = GameData.EQUIP_TEMPLATES[d.templateId];
      if (!tpl) return false;
      const isLegend = tpl.rarity === 'legend' || tpl.grade === 'legendary';
      if (isLegend) {
        actions.tryClaimLegendaryDrop?.(tpl, d.monsterId || null, d)?.catch?.(() => {});
        return true;
      }
      const affixId = normalizeEquipAffixId(d.affixId);
      const fullName = formatAffixedEquipName(tpl.name, affixId, 0);
      if (autoSoldDrop) {
        const sellVal = calcEquipSellPrice(
          { templateId: tpl.templateId, enchant: 0 },
          GameData.EQUIP_TEMPLATES
        );
        player.cur = Math.max(0, Math.floor((player.cur ?? player.gold ?? 0) + sellVal));
        player.gold = player.cur;
        PowerSaveManager.recordGoldGain(sellVal);
        HuntingReportTracker.recordAutoSell({
          rarity: tpl.rarity || tpl.grade || 'common',
          gold: sellVal,
          count: 1
        });
        SoundEngine.playGoldDrop();
        const rarityLabel = getEquipSellRarityLabel(tpl);
        actions.log?.(
          `💰 [자동 판매] [${fullName}] (${rarityLabel}) 즉시 매각 ➔ +${sellVal.toLocaleString()} 뎅`,
          'gold'
        );
        actions.flushPriorityNetState?.('pickup');
        state.callbacks?.onHudUpdate?.();
        return true;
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
        volatile: Boolean(tpl.volatile),
        safeEnhance: typeof tpl.safeEnhance === 'number' ? tpl.safeEnhance : undefined,
        requiredLevel: Number.isInteger(tpl.requiredLevel) ? tpl.requiredLevel : undefined,
        hitBonus: tpl.hitBonus ? Number(tpl.hitBonus) : undefined,
        affixId,
        enchant: 0
      };
      player.bagEquips.push(newEquip);
      state.saveGate?.markDirty?.('EQUIP_PICKUP');
      PowerSaveManager.recordItemGain(fullName, 1);
      HuntingReportTracker.recordEquipPickup({
        itemId: tpl.templateId,
        fullName,
        rarity: tpl.rarity || tpl.grade || 'common',
        affixId,
        affixSummary: affixId ? formatEquipAffixBadgeText(affixId) : '',
        mapName: GameData.MAPS?.[player.mapId]?.name || player.mapId || ''
      });
      SoundEngine.playItemDrop(Boolean(affixId));
      if (affixId) {
        actions.log?.(
          `✨ [감정 옵션 발현] 장비 [${fullName}] 획득! (${formatEquipAffixBadgeText(affixId)})`,
          'enchant-ok'
        );
      } else {
        actions.log?.(`⚔ 장비 [${tpl.name}]을(를) 획득했습니다!`, 'drop');
      }
      // 감정 옵션(흡혈의 등) 또는 영웅 이상 장비 획득 시 탭 즉시 종료에도 유실되지 않도록 즉시 비동기 저장
      const nowPickupMs = Date.now();
      if (
        affixId ||
        tpl.rarity === 'hero' ||
        !state.lastEquipPickupSaveAt ||
        nowPickupMs - state.lastEquipPickupSaveAt >= 5000
      ) {
        state.lastEquipPickupSaveAt = nowPickupMs;
        actions.saveCurrentCharacter?.(true);
      }
    }

    actions.flushPriorityNetState?.('pickup');
    state.callbacks?.onInventoryChanged?.();
    return true;
  }

  function spawnProjectile(p) {
    state.projectiles.push({ originX: p?.x, originY: p?.y, ...p, life: 2.2 });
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
            if (!isPowerSaveActive()) {
              if (p.kind === 'spirit_pierce_arrow') {
                state.groundEffects?.push({
                  type: 'skill_vfx',
                  skillId: 'spirit_pierce_arrow',
                  fromX: Number.isFinite(Number(p.originX)) ? Number(p.originX) : player.x,
                  fromY: Number.isFinite(Number(p.originY)) ? Number(p.originY) : player.y,
                  x: tx,
                  y: ty,
                  radius: 1.6,
                  life: 0.48,
                  maxLife: 0.48
                });
                actions.triggerMicroShake?.({ isUltimate: true });
              } else if (p.kind === 'bind_arrow') {
                state.groundEffects?.push({
                  type: 'skill_vfx',
                  skillId: 'bind_arrow',
                  x: tx,
                  y: ty,
                  radius: 1.35,
                  life: 0.54,
                  maxLife: 0.54
                });
              }
            }
            actions.resolvePlayerHitOnMonster?.(p.target, p.damageMult, {
              guaranteedHit: p.guaranteedHit,
              isSkill: Boolean(p.isSkill),
              skillId: p.skillId || (p.kind === 'triple_arrow' || p.kind === 'spirit_pierce_arrow' || p.kind === 'bind_arrow' || p.kind === 'mana_bolt' ? p.kind : ''),
              multiHitStepIndex: p.multiHitStepIndex,
              multiHitTotal: p.multiHitTotal,
              skipAutoSignatureVfx: true,
              skillVsTags: p.skillVsTags || null,
              bindDuration: p.bindDuration,
              slowRatio: p.slowRatio,
              silentSlash: p.kind === 'magic_bolt' || p.kind === 'mana_bolt'
            });
          }
        } else {
          actions.applyDamageToPlayer?.(p.atk, false, {
            attackKind: 'ranged',
            attacker: p.attacker || null
          });
        }
        state.projectiles.splice(i, 1);
      } else {
        p.x += (dx / dist) * p.speed * dt;
        p.y += (dy / dist) * p.speed * dt;
        p.angle = Math.atan2(dy, dx);
      }
    }
  }

  function addFloatingText(wx, wy, text, style = 'normal', fixedDriftX = null, meta = null) {
    if (state.powerSaveActive || PowerSaveManager.isPowerSaveActive()) {
      return false;
    }
    if (
      state.player &&
      Number.isFinite(Number(state.player.x)) &&
      Number.isFinite(Number(state.player.y)) &&
      !isWithinAoiRadius(state.player, { x: wx, y: wy }, AOI_RADIUS_TILES)
    ) {
      return false;
    }
    const source = meta?.source || 'self';
    const mapPlayerCount = Math.max(1, state.net?.PresenceManager?.getOnlineCount?.() || 1);
    const policy = evaluateCombatFloatingText({
      text,
      style,
      source,
      isSkill: Boolean(meta?.isSkill),
      isCrit: Boolean(meta?.isCrit || style === 'crit'),
      isStatus: Boolean(meta?.isStatus),
      mapPlayerCount,
      activeFloatingCount: state.floatingTexts.length
    });
    if (!policy.allow) {
      return false;
    }
    if (state.floatingTexts.length >= 48 && source !== 'remote') {
      const evictIdx = state.floatingTexts.findIndex((ft) => ft.source === 'remote' || !ft.emphasized);
      if (evictIdx >= 0) {
        state.floatingTexts.splice(evictIdx, 1);
      }
    }
    state.floatingTexts.push({
      wx,
      wy,
      text: policy.text,
      style: policy.style,
      source,
      emphasized: policy.emphasized,
      preserveRawText: Boolean(meta?.preserveRawText),
      headerLabel: meta?.headerLabel ? String(meta.headerLabel) : '',
      showCritHeader: Boolean(meta?.showCritHeader),
      delayMs: Math.max(0, Number(meta?.delayMs) || 0),
      stepIndex: Number.isFinite(Number(meta?.stepIndex)) ? Number(meta.stepIndex) : undefined,
      staggerX: Number.isFinite(Number(meta?.staggerX)) ? Number(meta.staggerX) : undefined,
      staggerY: Number.isFinite(Number(meta?.staggerY)) ? Number(meta.staggerY) : undefined,
      age: 0,
      life: policy.style === 'crit' ? 1.05 : 0.82,
      driftX: fixedDriftX !== null ? Number(fixedDriftX) : (Math.random() - 0.5) * 16
    });
    return true;
  }

  function spawnBurstParticles(wx, wy, color, count = 12) {
    if (isPowerSaveActive()) return false;
    if (
      state.player &&
      Number.isFinite(Number(state.player.x)) &&
      Number.isFinite(Number(state.player.y)) &&
      !isWithinAoiRadius(state.player, { x: wx, y: wy }, AOI_RADIUS_TILES)
    ) {
      return false;
    }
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
    return true;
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
      state.actorState.autoSafeStandby = false;
      state.actorState.lastEmergencyReturn = null;
      PowerSaveManager.clearEmergencyReturn?.();
      state.actorState.moveTarget = null;
      const retPct =
        player?.autoSettings?.autoReturnHpPct ?? player?.autoSettings?.autoReturnPct ?? 25;
      actions.log?.(
        `[AUTO] 자동사냥을 시작합니다. (자동 물약: ${player.autoSettings.autoPotionPct}%, 위기 귀환: ${retPct}%)`,
        'drop'
      );
    } else {
      resetEvasionState();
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
    spawnProofTowerMonster,
    spawnFieldBoss,
    hydrateWorldFromSharedSnapshot,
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
    clearBossTelegraphs,
    syncActiveTelegraphs,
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
