/* ==========================================================================
   monsterAI.js - 발트라 연대기 5상태 몬스터 AI 상태머신
   - 상태 5종: idle / patrol / chase / attack / return
   - 어그로 감지, 리쉬 반경 이탈 시 추격 포기·본진 귀환·체력 100% 회복, 4종 행동 디스패치
   ========================================================================== */

import {
  faceIsoPoint,
  getMonsterMetrics,
  tryMoveDirection,
  stepMeleeBehavior
} from './behaviors/melee.js';
import { stepRangedBehavior } from './behaviors/ranged.js';
import { stepFleeBehavior } from './behaviors/flee.js';
import { stepSummonerBehavior } from './behaviors/summoner.js';
import {
  BOSS_PATTERN_STATES,
  hasBossPatterns,
  createBossPatternState,
  cancelBossTelegraph,
  tickBossPatternCooldowns,
  stepBossPatternState
} from './bossPattern.js';
import { shouldMonsterIgnoreAggro } from '../core/tacticalForms.js';

export const MONSTER_STATES = Object.freeze({
  IDLE: 'idle',
  PATROL: 'patrol',
  CHASE: 'chase',
  ATTACK: 'attack',
  RETURN: 'return'
});

export function createMonsterState(tpl, spawnPos = {}, uid = null, extra = {}) {
  const maxHp = Math.max(1, Number(tpl?.hp ?? tpl?.maxHp ?? 100));
  const x = Number(spawnPos.x ?? 10);
  const y = Number(spawnPos.y ?? 10);
  const homeX = Number(spawnPos.homeX ?? x);
  const homeY = Number(spawnPos.homeY ?? y);

  return {
    uid: uid || `mob_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    monsterId: tpl?.id || 'unknown',
    tpl,
    x,
    y,
    homeX,
    homeY,
    zoneRef: extra.zoneRef || null,
    hp: maxHp,
    maxHp,
    facing: extra.facing ?? -1,
    pose: 'idle',
    aiState: MONSTER_STATES.IDLE,
    animTimer: Number(extra.animTimer ?? 0),
    attackAnimTimer: 0,
    attackCd: Number(extra.attackCd ?? 0.3),
    summonCd: Number(extra.summonCd ?? 0),
    idleTimer: Number(extra.idleTimer ?? 1.4),
    patrolDir: null,
    patrolRemain: 0,
    returnStuckTimer: 0,
    stunTimer: 0,
    bindTimer: 0,
    bindSlowRatio: 0,
    hitFlashTimer: 0,
    isFleeing: false,
    provoked: false,
    isSummonedMinion: Boolean(extra.isSummonedMinion),
    summonerUid: extra.summonerUid || null,
    activeSummonCount: 0,
    patternState: createBossPatternState(tpl)
  };
}

export function updateMonsterAI(mob, ctx = {}, dt = 0.016) {
  if (!mob || mob.hp <= 0) {
    if (mob?.patternState?.activeTelegraph) {
      const cancelled = cancelBossTelegraph(mob.patternState);
      if (cancelled) ctx.onTelegraphCancel?.(mob, cancelled);
    }
    return {
      state: mob?.aiState || MONSTER_STATES.IDLE,
      moved: false,
      attacked: false,
      summoned: false,
      fleeing: false,
      returnedHome: false
    };
  }

  // 공통 타이머 차감
  mob.animTimer = (mob.animTimer || 0) + dt;
  if (mob.hitFlashTimer > 0) mob.hitFlashTimer = Math.max(0, mob.hitFlashTimer - dt);
  if (mob.attackAnimTimer > 0) mob.attackAnimTimer = Math.max(0, mob.attackAnimTimer - dt);
  if (mob.attackCd > 0) mob.attackCd = Math.max(0, mob.attackCd - dt);
  if (mob.summonCd > 0) mob.summonCd = Math.max(0, mob.summonCd - dt);
  if ((mob.bindTimer || 0) > 0) {
    mob.bindTimer = Math.max(0, mob.bindTimer - dt);
    if (mob.bindTimer === 0) mob.bindSlowRatio = 0;
  }

  // 스턴(기절) 중에는 행동 불가
  if (mob.stunTimer > 0) {
    mob.stunTimer = Math.max(0, mob.stunTimer - dt);
    mob.pose = 'idle';
    return {
      state: mob.aiState || MONSTER_STATES.IDLE,
      moved: false,
      attacked: false,
      summoned: false,
      fleeing: false,
      stunned: true,
      returnedHome: false
    };
  }

  const { speed, maxHp, aggroRange, leashRange } = getMonsterMetrics(mob, ctx);
  if (!mob.maxHp || mob.maxHp < 1) mob.maxHp = maxHp;
  const homeX = mob.homeX ?? mob.x;
  const homeY = mob.homeY ?? mob.y;
  const distFromHome = Math.hypot(mob.x - homeX, mob.y - homeY);

  const target = ctx.target;
  const targetValid = Boolean(
    target &&
      Number.isFinite(target.x) &&
      Number.isFinite(target.y) &&
      (target.hp === undefined || target.hp > 0) &&
      !ctx.isTargetInSafeZone
  );
  const distToTarget = targetValid
    ? Math.hypot(target.x - mob.x, target.y - mob.y)
    : Infinity;

  // 1. 교전 중 타겟 무효화 또는 리쉬 반경 초과 시 본진 귀환 전이
  if (
    (mob.aiState === MONSTER_STATES.CHASE || mob.aiState === MONSTER_STATES.ATTACK) &&
    (!targetValid || distFromHome > leashRange)
  ) {
    if (mob.patternState?.activeTelegraph) {
      const cancelled = cancelBossTelegraph(mob.patternState);
      if (cancelled) ctx.onTelegraphCancel?.(mob, cancelled);
    }
    mob.aiState = MONSTER_STATES.RETURN;
    mob.provoked = false;
    mob.isFleeing = false;
    mob.returnStuckTimer = 0;
  }

  // 2. 본진 귀환(return) 및 체력 회복 처리
  if (mob.aiState === MONSTER_STATES.RETURN) {
    if (mob.patternState) {
      if (mob.patternState.activeTelegraph) {
        const cancelled = cancelBossTelegraph(mob.patternState);
        if (cancelled) ctx.onTelegraphCancel?.(mob, cancelled);
      }
      tickBossPatternCooldowns(mob.patternState, dt);
    }
    mob.hp = Math.min(mob.maxHp, mob.hp + mob.maxHp * 0.35 * dt);

    let moved = false;
    if (distFromHome > 0.35) {
      faceIsoPoint(mob, homeX, homeY);
      moved = tryMoveDirection(mob, homeX - mob.x, homeY - mob.y, speed * 1.25, dt, ctx);
      mob.returnStuckTimer = moved ? 0 : (mob.returnStuckTimer || 0) + dt;
    }

    const postHomeDist = Math.hypot(mob.x - homeX, mob.y - homeY);
    if (postHomeDist <= 0.35 || (mob.returnStuckTimer || 0) >= 2.0) {
      mob.x = homeX;
      mob.y = homeY;
      mob.hp = mob.maxHp;
      mob.aiState = MONSTER_STATES.IDLE;
      mob.pose = 'idle';
      mob.idleTimer = 1.2;
      mob.returnStuckTimer = 0;
      return {
        state: MONSTER_STATES.IDLE,
        moved: true,
        attacked: false,
        summoned: false,
        fleeing: false,
        returnedHome: true
      };
    }

    mob.pose = 'walk';
    return {
      state: MONSTER_STATES.RETURN,
      moved,
      attacked: false,
      summoned: false,
      fleeing: false,
      returnedHome: false
    };
  }

  // 3. 평화 상태에서 어그로 포착 시 chase 전이 (Phase C10: 전술 형상 하위 일반 몬스터 비선공 판정 연동)
  const resolvedFormId =
    ctx.targetFormId !== undefined
      ? ctx.targetFormId
      : (target?.buffs?.tacticalFormRemainSec || 0) > 0
        ? target?.buffs?.tacticalFormId || null
        : target?.formId || null;
  const ignoreAggro =
    !mob.provoked &&
    Boolean(resolvedFormId) &&
    shouldMonsterIgnoreAggro({
      monster: mob,
      playerLevel: ctx.targetLevel ?? target?.level,
      activeFormId: resolvedFormId,
      mapWarZone: Boolean(ctx.mapWarZone),
      isProvoked: Boolean(mob.provoked || ctx.isProvoked)
    });

  if (
    mob.aiState !== MONSTER_STATES.CHASE &&
    mob.aiState !== MONSTER_STATES.ATTACK &&
    targetValid &&
    ((!ignoreAggro && distToTarget <= aggroRange) ||
      (mob.provoked && distFromHome <= leashRange * 0.9))
  ) {
    mob.aiState = MONSTER_STATES.CHASE;
    mob.patrolDir = null;
  }

  // 4. 교전 상태(chase / attack) 시 보스 특수 패턴 우선 판정 후 4종 AI 행동 모듈 디스패치
  if (mob.aiState === MONSTER_STATES.CHASE || mob.aiState === MONSTER_STATES.ATTACK) {
    if (mob.patternState || hasBossPatterns(mob.tpl)) {
      const patStep = stepBossPatternState(mob, {
        target,
        targetValid,
        distToTarget,
        dt,
        onTelegraphStart: ctx.onTelegraphStart,
        onTelegraphUpdate: ctx.onTelegraphUpdate,
        onPatternExecute: ctx.onPatternExecute,
        onTelegraphCancel: ctx.onTelegraphCancel
      });

      if (patStep.blocking) {
        mob.aiState = MONSTER_STATES.ATTACK;
        mob.isFleeing = false;
        if (patStep.phase === BOSS_PATTERN_STATES.EXECUTE) {
          mob.pose = 'attack';
          mob.attackAnimTimer = 0.36;
          const baseInterval = Math.max(0.4, Number(mob.tpl?.attackInterval ?? 1.2));
          mob.attackCd = Math.max(mob.attackCd || 0, Math.min(0.65, baseInterval * 0.5));
          return {
            state: mob.aiState,
            patternPhase: patStep.phase,
            executedPattern: patStep.pattern,
            executionResult: patStep.executionResult,
            moved: false,
            attacked: true,
            summoned: false,
            fleeing: false,
            returnedHome: false
          };
        }

        mob.pose = 'idle';
        return {
          state: mob.aiState,
          patternPhase: patStep.phase,
          telegraph: patStep.telegraph,
          moved: false,
          attacked: false,
          summoned: false,
          fleeing: false,
          returnedHome: false
        };
      }
    }

    const aiType =
      mob.tpl?.ai || (mob.tpl?.attackType === 'bow' ? 'ranged' : 'melee');
    const bCtx = { ...ctx, distToTarget };

    let res;
    if (aiType === 'summoner') {
      res = stepSummonerBehavior(mob, bCtx, dt);
    } else if (aiType === 'flee') {
      res = stepFleeBehavior(mob, bCtx, dt);
    } else if (aiType === 'ranged') {
      res = stepRangedBehavior(mob, bCtx, dt);
    } else {
      res = stepMeleeBehavior(mob, bCtx, dt);
    }

    return {
      summoned: false,
      returnedHome: false,
      ...(mob.patternState ? { patternPhase: mob.patternState.state } : {}),
      ...res,
      state: mob.aiState
    };
  }

  // 5. 평화 상태 (idle <-> patrol)
  if (mob.patternState) {
    if (mob.patternState.activeTelegraph) {
      const cancelled = cancelBossTelegraph(mob.patternState);
      if (cancelled) ctx.onTelegraphCancel?.(mob, cancelled);
    }
    tickBossPatternCooldowns(mob.patternState, dt);
  }
  const rng = typeof ctx.rng === 'function' ? ctx.rng : Math.random;
  const patrolRadius = Number(mob.tpl?.patrolRadius ?? 4.5);

  if (mob.aiState === MONSTER_STATES.PATROL) {
    mob.patrolRemain = (mob.patrolRemain || 0) - dt;
    if (!mob.patrolDir || mob.patrolRemain <= 0) {
      mob.aiState = MONSTER_STATES.IDLE;
      mob.pose = 'idle';
      mob.patrolDir = null;
      mob.idleTimer = 1.2 + rng() * 1.8;
      return {
        state: MONSTER_STATES.IDLE,
        moved: false,
        attacked: false,
        summoned: false,
        fleeing: false,
        returnedHome: false
      };
    }

    const patrolSpeed = speed * 0.45;
    const nx = mob.x + mob.patrolDir.x * patrolSpeed * dt;
    const ny = mob.y + mob.patrolDir.y * patrolSpeed * dt;
    const withinPatrol = Math.hypot(nx - homeX, ny - homeY) <= patrolRadius;
    const inSafePad = Boolean(ctx.isPointInSafePad?.(nx, ny));

    if (withinPatrol && !inSafePad) {
      faceIsoPoint(mob, nx, ny);
      const moved = tryMoveDirection(
        mob,
        mob.patrolDir.x,
        mob.patrolDir.y,
        patrolSpeed,
        dt,
        ctx
      );
      if (moved) {
        mob.pose = 'walk';
        return {
          state: MONSTER_STATES.PATROL,
          moved: true,
          attacked: false,
          summoned: false,
          fleeing: false,
          returnedHome: false
        };
      }
    }

    mob.aiState = MONSTER_STATES.IDLE;
    mob.pose = 'idle';
    mob.patrolDir = null;
    mob.idleTimer = 1.0;
    return {
      state: MONSTER_STATES.IDLE,
      moved: false,
      attacked: false,
      summoned: false,
      fleeing: false,
      returnedHome: false
    };
  }

  // 기본 idle 상태
  mob.aiState = MONSTER_STATES.IDLE;
  mob.pose = 'idle';
  mob.idleTimer = (mob.idleTimer ?? 1.4) - dt;
  if (mob.idleTimer <= 0) {
    const ang = rng() * Math.PI * 2;
    mob.aiState = MONSTER_STATES.PATROL;
    mob.patrolDir = { x: Math.cos(ang), y: Math.sin(ang) };
    mob.patrolRemain = 1.0 + rng() * 1.2;
  }

  return {
    state: mob.aiState,
    moved: false,
    attacked: false,
    summoned: false,
    fleeing: false,
    returnedHome: false
  };
}
