/* ==========================================================================
   summoner.js - 발트라 연대기 소환형 몬스터 AI 행동 모듈
   - 주기적 하수인 소환(동시 소환 상한·쿨다운 적용) 및 하수인의 연쇄 소환 원천 차단
   ========================================================================== */

import {
  isValidTarget,
  faceIsoPoint,
  getMonsterMetrics,
  stepMeleeBehavior
} from './melee.js';
import { stepRangedBehavior } from './ranged.js';

export function stepSummonerBehavior(mob, ctx = {}, dt = 0.016) {
  const target = ctx.target;
  if (!mob || !isValidTarget(target)) {
    return {
      state: 'chase',
      moved: false,
      attacked: false,
      fleeing: false,
      summoned: false
    };
  }

  const { attackRange, aggroRange, actorRadius } = getMonsterMetrics(mob, ctx);
  const dist = ctx.distToTarget ?? Math.hypot(target.x - mob.x, target.y - mob.y);

  const summonMonsterId = mob.tpl?.summonMonsterId || 'skeleton_archer';
  const summonInterval = Math.max(2.0, Number(mob.tpl?.summonInterval ?? 9.0));
  const maxSummons = mob.isSummonedMinion
    ? 0
    : Math.max(0, Math.floor(Number(mob.tpl?.maxSummons ?? 2)));
  const activeSummons =
    typeof ctx.countActiveSummons === 'function'
      ? ctx.countActiveSummons(mob)
      : Number(mob.activeSummonCount) || 0;
  const summonRange = Math.max(
    attackRange + 1.5,
    Number(aggroRange ?? mob.tpl?.aggroRange ?? 6.0)
  );

  if (
    !mob.isSummonedMinion &&
    maxSummons > 0 &&
    summonMonsterId &&
    (mob.summonCd ?? 0) <= 0 &&
    activeSummons < maxSummons &&
    dist <= summonRange
  ) {
    faceIsoPoint(mob, target.x, target.y);
    mob.summonCd = summonInterval;
    mob.attackCd = Math.max(mob.attackCd ?? 0, 0.65);
    mob.attackAnimTimer = 0.35;
    mob.pose = 'attack';
    mob.aiState = 'attack';
    mob.isFleeing = false;

    const angle = ((activeSummons % 2 === 0 ? 1 : -1) * Math.PI) / 3;
    let candX = mob.x + Math.cos(angle) * 1.15;
    let candY = mob.y + Math.sin(angle) * 1.15;

    if (typeof ctx.canMoveTo === 'function' && !ctx.canMoveTo(candX, candY, actorRadius)) {
      candX = mob.x;
      candY = mob.y;
    }

    if (typeof ctx.countActiveSummons !== 'function') {
      mob.activeSummonCount = activeSummons + 1;
    }

    ctx.onSummon?.(mob, {
      monsterId: summonMonsterId,
      x: candX,
      y: candY,
      summonerUid: mob.uid,
      isSummonedMinion: true
    });

    return {
      state: 'attack',
      moved: false,
      attacked: false,
      fleeing: false,
      summoned: true
    };
  }

  const isRangedArchetype =
    attackRange >= 2.2 ||
    mob.tpl?.attackType === 'magic' ||
    mob.tpl?.attackType === 'bow';
  const res = isRangedArchetype
    ? stepRangedBehavior(mob, ctx, dt)
    : stepMeleeBehavior(mob, ctx, dt);

  return {
    ...res,
    summoned: false
  };
}
