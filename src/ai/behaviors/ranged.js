/* ==========================================================================
   ranged.js - 발트라 연대기 원거리 사격 및 근접 카이팅(후진 거리 유지) AI 행동
   - DOM·Canvas·싱글톤 의존이 전혀 없는 순수 ES Module
   ========================================================================== */

import {
  isValidTarget,
  faceIsoPoint,
  getMonsterMetrics,
  tryMoveDirection
} from './melee.js';

export function stepRangedBehavior(mob, ctx = {}, dt = 0.016) {
  const target = ctx.target;
  if (!mob || !isValidTarget(target)) {
    return { state: 'chase', moved: false, attacked: false, fleeing: false };
  }

  const { speed, attackRange, attackInterval, leashRange, atk } = getMonsterMetrics(mob, ctx);
  const minRange = Number(mob.tpl?.minRange ?? Math.min(2.1, attackRange * 0.42));
  const dist = ctx.distToTarget ?? Math.hypot(target.x - mob.x, target.y - mob.y);

  mob.isFleeing = false;

  // 1. 사거리 밖 추격
  if (dist > attackRange) {
    faceIsoPoint(mob, target.x, target.y);
    const moved = tryMoveDirection(mob, target.x - mob.x, target.y - mob.y, speed, dt, ctx);
    mob.aiState = 'chase';
    mob.pose = moved ? 'walk' : 'idle';
    return { state: 'chase', moved, attacked: false, fleeing: false };
  }

  // 2. 공격 쿨타임 중 근접 타겟 거리 벌리기 카이팅
  if (dist < minRange && (mob.attackCd ?? 0) > 0.25) {
    const awayX = dist < 0.001 ? 1 : mob.x - target.x;
    const awayY = dist < 0.001 ? 0 : mob.y - target.y;
    const awayLen = Math.hypot(awayX, awayY) || 1;
    const kiteSpeed = speed * 0.85;
    const homeX = mob.homeX ?? mob.x;
    const homeY = mob.homeY ?? mob.y;
    const predX = mob.x + (awayX / awayLen) * kiteSpeed * dt;
    const predY = mob.y + (awayY / awayLen) * kiteSpeed * dt;

    if (Math.hypot(predX - homeX, predY - homeY) <= leashRange * 0.88) {
      const moved = tryMoveDirection(mob, awayX, awayY, kiteSpeed, dt, ctx);
      if (moved) {
        faceIsoPoint(mob, target.x, target.y);
        mob.aiState = 'chase';
        mob.pose = 'walk';
        return { state: 'chase', moved: true, attacked: false, fleeing: false };
      }
    }
  }

  // 3. 사거리 내 투사체 사격
  faceIsoPoint(mob, target.x, target.y);
  mob.aiState = 'attack';
  if ((mob.attackCd ?? 0) <= 0) {
    mob.attackCd = attackInterval;
    mob.attackAnimTimer = 0.3;
    mob.pose = 'attack';
    ctx.onAttack?.(mob, {
      kind: 'projectile',
      attackType: mob.tpl?.attackType || 'bow',
      target,
      damage: atk,
      isBoss: Boolean(mob.tpl?.isBoss)
    });
    return { state: 'attack', moved: false, attacked: true, fleeing: false };
  }

  mob.pose = (mob.attackAnimTimer ?? 0) > 0 ? 'attack' : 'idle';
  return { state: 'attack', moved: false, attacked: false, fleeing: false };
}
