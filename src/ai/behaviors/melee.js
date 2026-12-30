/* ==========================================================================
   melee.js - 발트라 연대기 근접 추격·타격 AI 행동 및 공통 이동·방향 헬퍼
   - DOM·Canvas·싱글톤 의존이 전혀 없는 순수 ES Module
   ========================================================================== */

import { computeNightUndeadFrenzy } from '../../core/rules.js';

export function isValidTarget(target) {
  return Boolean(
    target &&
      Number.isFinite(target.x) &&
      Number.isFinite(target.y) &&
      (target.hp === undefined || target.hp > 0)
  );
}

export function faceIsoPoint(mob, tx, ty) {
  if (!mob || !Number.isFinite(tx) || !Number.isFinite(ty)) return;
  const mobIsoX = mob.x - mob.y;
  const targetIsoX = tx - ty;
  if (Math.abs(targetIsoX - mobIsoX) > 0.04) {
    mob.facing = targetIsoX >= mobIsoX ? 1 : -1;
  }
}

export function getMonsterMetrics(mob, ctx = null) {
  const tpl = mob?.tpl || {};
  const rawSpeed = Math.max(0.1, Number(tpl.speed ?? tpl.moveSpeed ?? 2.0));
  const slowMult =
    (mob?.bindTimer || 0) > 0
      ? Math.max(0.15, 1 - Math.min(0.85, Math.max(0, Number(mob?.bindSlowRatio) || 0.6)))
      : 1.0;
  const maxHp = Math.max(1, Number(mob?.maxHp ?? tpl.hp ?? tpl.maxHp ?? 100));
  const attackRange = Math.max(0.5, Number(tpl.attackRange ?? 1.45));
  const baseAttackInterval = Math.max(0.25, Number(tpl.attackInterval ?? 1.4));
  const leashRange = Math.max(3.0, Number(tpl.leashRange ?? 11.0));
  const baseAtk = Math.max(0, Number(tpl.atk ?? 10));
  const baseAggroRange = Math.max(0, Number(tpl.aggroRange ?? 4.8));
  const frenzy = computeNightUndeadFrenzy({
    monster: mob,
    worldPhase: ctx?.worldPhase || 'day',
    inSafeZone: Boolean(ctx?.inSafeZone)
  });
  const speed = Math.max(0.1, Number((rawSpeed * slowMult * frenzy.speedMult).toFixed(4)));
  const attackInterval = Math.max(
    0.2,
    Number((baseAttackInterval / Math.max(0.1, frenzy.attackSpeedMult)).toFixed(4))
  );
  const aggroRange = Number((baseAggroRange + frenzy.aggroRangeBonusTiles).toFixed(4));
  const atk = baseAtk > 0 ? Math.max(1, Math.round(baseAtk * frenzy.atkMult)) : 0;
  const actorRadius =
    tpl.size === 'large' ? 0.45 : tpl.size === 'small' ? 0.28 : 0.35;

  return {
    speed,
    maxHp,
    attackRange,
    attackInterval,
    aggroRange,
    leashRange,
    atk,
    nightAwakened: frenzy.isFrenzied,
    nightFrenzied: frenzy.isFrenzied,
    frenzy,
    actorRadius
  };
}

export function tryMoveDirection(mob, dirX, dirY, speed, dt, ctx = {}) {
  if (!mob || !(dt > 0) || !(speed > 0)) return false;
  const len = Math.hypot(dirX, dirY);
  if (len <= 0.0001) return false;

  const ux = dirX / len;
  const uy = dirY / len;

  if (typeof ctx.moveActor === 'function') {
    return Boolean(ctx.moveActor(mob, ux, uy, speed, dt));
  }

  const step = speed * dt;
  const canMove = typeof ctx.canMoveTo === 'function' ? ctx.canMoveTo : () => true;
  const { actorRadius } = getMonsterMetrics(mob);

  const nx = mob.x + ux * step;
  const ny = mob.y + uy * step;
  if (canMove(nx, ny, actorRadius)) {
    mob.x = nx;
    mob.y = ny;
    return true;
  }

  if (Math.abs(ux) > 0.0001) {
    const slideX = mob.x + ux * step;
    if (canMove(slideX, mob.y, actorRadius)) {
      mob.x = slideX;
      return true;
    }
  }

  if (Math.abs(uy) > 0.0001) {
    const slideY = mob.y + uy * step;
    if (canMove(mob.x, slideY, actorRadius)) {
      mob.y = slideY;
      return true;
    }
  }

  return false;
}

export function stepMeleeBehavior(mob, ctx = {}, dt = 0.016) {
  const target = ctx.target;
  if (!mob || !isValidTarget(target)) {
    return { state: 'chase', moved: false, attacked: false, fleeing: false };
  }

  const { speed, attackRange, attackInterval, atk } = getMonsterMetrics(mob, ctx);
  const dist = ctx.distToTarget ?? Math.hypot(target.x - mob.x, target.y - mob.y);

  faceIsoPoint(mob, target.x, target.y);
  mob.isFleeing = false;

  if (dist <= attackRange) {
    mob.aiState = 'attack';
    if ((mob.attackCd ?? 0) <= 0) {
      mob.attackCd = attackInterval;
      mob.attackAnimTimer = 0.3;
      mob.pose = 'attack';
      ctx.onAttack?.(mob, {
        kind: 'melee',
        attackType: mob.tpl?.attackType || 'melee',
        target,
        damage: atk,
        isBoss: Boolean(mob.tpl?.isBoss)
      });
      return { state: 'attack', moved: false, attacked: true, fleeing: false };
    }

    mob.pose = (mob.attackAnimTimer ?? 0) > 0 ? 'attack' : 'idle';
    return { state: 'attack', moved: false, attacked: false, fleeing: false };
  }

  const moved = tryMoveDirection(mob, target.x - mob.x, target.y - mob.y, speed, dt, ctx);
  mob.aiState = 'chase';
  mob.pose = moved ? 'walk' : 'idle';
  return { state: 'chase', moved, attacked: false, fleeing: false };
}
