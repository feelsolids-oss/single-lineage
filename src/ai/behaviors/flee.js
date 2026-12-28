/* ==========================================================================
   flee.js - 발트라 연대기 저체력 도주·장애물 우회·리쉬 반경 접선 회피 AI 행동
   - 평시에는 사거리 기반 교전, 체력 비율 <= fleeHpRatio 시 타겟 반대 방향 가속 도주
   ========================================================================== */

import {
  isValidTarget,
  faceIsoPoint,
  getMonsterMetrics,
  tryMoveDirection,
  stepMeleeBehavior
} from './melee.js';
import { stepRangedBehavior } from './ranged.js';

const STEER_OFFSETS = Object.freeze([
  0,
  Math.PI / 4,
  -Math.PI / 4,
  Math.PI / 2,
  -Math.PI / 2,
  (3 * Math.PI) / 4,
  -(3 * Math.PI) / 4
]);

const PERIMETER_ORBIT_OFFSETS = Object.freeze([
  Math.PI / 2,
  -Math.PI / 2,
  (3 * Math.PI) / 4,
  -(3 * Math.PI) / 4
]);

export function stepFleeBehavior(mob, ctx = {}, dt = 0.016) {
  const target = ctx.target;
  if (!mob || !isValidTarget(target)) {
    return { state: 'chase', moved: false, attacked: false, fleeing: false };
  }

  const { speed, maxHp, attackRange, attackInterval, leashRange, atk } = getMonsterMetrics(mob, ctx);
  const fleeHpRatio = Math.max(
    0.05,
    Math.min(0.9, Number(mob.tpl?.fleeHpRatio ?? 0.35))
  );
  const hpRatio = Math.max(0, Number(mob.hp ?? maxHp)) / maxHp;

  // 1. 평시 교전 구간 (hpRatio > fleeHpRatio)
  if (hpRatio > fleeHpRatio) {
    mob.isFleeing = false;
    const isRangedArchetype =
      attackRange >= 2.2 ||
      mob.tpl?.attackType === 'bow' ||
      mob.tpl?.attackType === 'magic';
    return isRangedArchetype
      ? stepRangedBehavior(mob, ctx, dt)
      : stepMeleeBehavior(mob, ctx, dt);
  }

  // 2. 저체력 도주 구간 (hpRatio <= fleeHpRatio)
  mob.isFleeing = true;

  const currTargetDist = Math.hypot(mob.x - target.x, mob.y - target.y);
  const baseAng =
    currTargetDist < 0.001 ? 0 : Math.atan2(mob.y - target.y, mob.x - target.x);

  const fleeSpeed = speed * 1.12;
  const stepDist = fleeSpeed * dt;
  const homeX = mob.homeX ?? mob.x;
  const homeY = mob.homeY ?? mob.y;
  const maxHomeRadius = leashRange * 0.88;
  const currHomeDist = Math.hypot(mob.x - homeX, mob.y - homeY);
  const baseCanMove = typeof ctx.canMoveTo === 'function' ? ctx.canMoveTo : () => true;

  // 슬라이딩 이동 중에도 리쉬 보호 반경(maxHomeRadius) 밖으로 이탈하지 않도록 보장
  const fleeCtx = {
    ...ctx,
    canMoveTo(nx, ny, radius) {
      const nh = Math.hypot(nx - homeX, ny - homeY);
      if (nh > maxHomeRadius && nh >= currHomeDist) {
        return false;
      }
      return baseCanMove(nx, ny, radius);
    }
  };

  let moved = false;
  const prevX = mob.x;
  const prevY = mob.y;

  // 1차 우선 조향: 리쉬 반경 내 유지(또는 본진 복귀) + 타겟과의 거리 비감소 방향
  for (const offset of STEER_OFFSETS) {
    const ang = baseAng + offset;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const candX = mob.x + dx * stepDist;
    const candY = mob.y + dy * stepDist;
    const nextHomeDist = Math.hypot(candX - homeX, candY - homeY);
    const nextTargetDist = Math.hypot(candX - target.x, candY - target.y);

    const withinHomeGuard =
      nextHomeDist <= maxHomeRadius || nextHomeDist < currHomeDist;
    const keepsTargetDistance = nextTargetDist >= currTargetDist - 1e-6;

    if (withinHomeGuard && keepsTargetDistance) {
      if (tryMoveDirection(mob, dx, dy, fleeSpeed, dt, fleeCtx)) {
        moved = true;
        break;
      }
    }
  }

  // 2차 접선 회피: 이미 리쉬 보호 경계 끝에 도달한 경우 경계 안쪽 접선으로 선회
  if (!moved && currHomeDist >= maxHomeRadius - stepDist * 2.0) {
    for (const offset of PERIMETER_ORBIT_OFFSETS) {
      const ang = baseAng + offset;
      const dx = Math.cos(ang);
      const dy = Math.sin(ang);
      const candX = mob.x + dx * stepDist;
      const candY = mob.y + dy * stepDist;
      const nextHomeDist = Math.hypot(candX - homeX, candY - homeY);
      const nextTargetDist = Math.hypot(candX - target.x, candY - target.y);

      const withinHomeGuard =
        nextHomeDist <= maxHomeRadius || nextHomeDist < currHomeDist;
      if (withinHomeGuard && nextTargetDist >= Math.min(currTargetDist * 0.9, 2.5)) {
        if (tryMoveDirection(mob, dx, dy, fleeSpeed, dt, fleeCtx)) {
          moved = true;
          break;
        }
      }
    }
  }

  if (moved) {
    const moveDx = mob.x - prevX;
    const moveDy = mob.y - prevY;
    faceIsoPoint(mob, mob.x + moveDx * 10, mob.y + moveDy * 10);
    mob.aiState = 'chase';
    mob.pose = 'walk';
    return { state: 'chase', moved: true, attacked: false, fleeing: true };
  }

  // 사방이 막혀 이동 실패 시 코너 저항 판정
  const dist = ctx.distToTarget ?? currTargetDist;
  if (dist <= attackRange && (mob.attackCd ?? 0) <= 0) {
    faceIsoPoint(mob, target.x, target.y);
    mob.aiState = 'attack';
    mob.attackCd = attackInterval;
    mob.attackAnimTimer = 0.3;
    mob.pose = 'attack';
    const isProjectile =
      attackRange >= 2.2 ||
      mob.tpl?.attackType === 'bow' ||
      mob.tpl?.attackType === 'magic';
    ctx.onAttack?.(mob, {
      kind: isProjectile ? 'projectile' : 'melee',
      attackType: mob.tpl?.attackType || (isProjectile ? 'magic' : 'melee'),
      target,
      damage: atk,
      isBoss: Boolean(mob.tpl?.isBoss)
    });
    return { state: 'attack', moved: false, attacked: true, fleeing: true };
  }

  mob.aiState = 'chase';
  mob.pose = 'idle';
  return { state: 'chase', moved: false, attacked: false, fleeing: true };
}
