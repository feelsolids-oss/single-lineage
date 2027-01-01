import { describe, it, expect } from 'vitest';
import {
  MANA_POLICY,
  AUTO_POLICY,
  AUTO_HALT_REASONS,
  calcMpRegenPerSec,
  applyMpRegen,
  calcReserveMp,
  canSpendAttackMp,
  decideAutoActions,
  selectAutoTarget,
  createAutoTickGate
} from '../../src/core/autoPolicy.js';

const PRIMARY = { id: 'shock_stun', mpCost: 11 };
const baseSnap = (over = {}) => ({
  autoHunt: true,
  hp: 100,
  maxHp: 100,
  mp: 100,
  maxMp: 100,
  level: 20,
  settings: { autoUseSkill: true, autoPotionPct: 70, autoGreenPotion: false, autoPolymorph: false },
  cooldowns: {},
  stock: {},
  buffs: {},
  primary: PRIMARY,
  secondary: null,
  hasTarget: true,
  ...over
});

describe('[P12-1] 마나 순환 계약', () => {
  it('1) 안전지대·전투·비전투별 클래스 회복량 계약과 상한 클램프', () => {
    expect(calcMpRegenPerSec({ classId: 'knight', maxMp: 100, inSafeZone: true })).toBeCloseTo(14, 5);
    expect(calcMpRegenPerSec({ classId: 'knight', inCombat: true })).toBe(1.4);
    expect(calcMpRegenPerSec({ classId: 'wizard', inCombat: true })).toBe(3.2);
    expect(calcMpRegenPerSec({ classId: 'wizard', inCombat: false })).toBeCloseTo(3.2 * MANA_POLICY.fieldIdleRegenMult, 5);
    expect(applyMpRegen(95, 100, 14, 1)).toBe(100);
    expect(applyMpRegen(10, 100, -5, 1)).toBe(10);
  });

  it('2) 최소 보존 MP 20%: 기준선 이하이면 공격 스킬을 억제하고 평타로 폴백한다', () => {
    expect(MANA_POLICY.reserveRatio).toBe(0.2);
    expect(calcReserveMp(100)).toBe(20);
    expect(canSpendAttackMp({ mp: 31, maxMp: 100, mpCost: 11 }).allowed).toBe(true);
    expect(canSpendAttackMp({ mp: 30, maxMp: 100, mpCost: 11 }).allowed).toBe(false);
    expect(canSpendAttackMp({ mp: 20, maxMp: 100, mpCost: 1 }).belowReserve).toBe(true);

    const rich = decideAutoActions(baseSnap({ mp: 80 }));
    expect(rich.skill).toMatchObject({ slot: 'primary', id: 'shock_stun', priority: 4 });
    expect(rich.attackMode).toBe('skill');

    const poor = decideAutoActions(baseSnap({ mp: 25 }));
    expect(poor.skill).toBeNull();
    expect(poor.attackMode).toBe('normal');
    expect(poor.reserve.belowReserve).toBe(false);
    expect(decideAutoActions(baseSnap({ mp: 0 })).attackMode).toBe('normal');
  });
});

describe('[P12-1] 오토 의사결정 우선순위', () => {
  it('3) 생존·회복이 공격보다 우선하며 생존기는 보존 MP와 무관하게 허용된다', () => {
    const wiz = {
      id: 'mass_heal', mpCost: 28
    };
    const heal = decideAutoActions(
      baseSnap({ hp: 40, mp: 30, primary: { id: 'meteor_strike', mpCost: 24 }, secondary: wiz })
    );
    expect(heal.skill).toMatchObject({ id: 'mass_heal', priority: 1, category: 'survival' });

    // HP 안전하면 치유하지 않음
    expect(
      decideAutoActions(baseSnap({ hp: 90, mp: 30, primary: { id: 'meteor_strike', mpCost: 24 }, secondary: wiz })).skill
    ).toBeNull();

    // 물약: 임계치 이하 + 쿨다운 완료 → red 우선, 없으면 conc
    const potion = decideAutoActions(baseSnap({ hp: 50, stock: { red_potion: 3, conc_potion: 2 } }));
    expect(potion.consumables[0]).toMatchObject({ id: 'red_potion', priority: 1 });
    expect(
      decideAutoActions(baseSnap({ hp: 50, stock: { conc_potion: 1 } })).consumables[0].id
    ).toBe('conc_potion');
    expect(
      decideAutoActions(baseSnap({ hp: 50, stock: { red_potion: 3 }, cooldowns: { potion: 0.3 } })).consumables
    ).toHaveLength(0);

    // 기사/다크엘프 태세: 교전 중 + HP 70% 이하 + 버프 비활성일 때만
    const stance = { id: 'counter_stance', mpCost: 16 };
    expect(decideAutoActions(baseSnap({ hp: 65, secondary: stance, engagedCount: 2 })).skill?.id).toBe('counter_stance');
    expect(decideAutoActions(baseSnap({ hp: 65, secondary: stance, engagedCount: 0 })).skill?.slot).not.toBe('secondary');
    expect(
      decideAutoActions(baseSnap({ hp: 65, secondary: stance, engagedCount: 2, buffs: { secondaryActive: true } })).skill?.slot
    ).not.toBe('secondary');
    const evade = { id: 'shadow_evasion', mpCost: 15 };
    expect(decideAutoActions(baseSnap({ hp: 60, secondary: evade, engagedCount: 1 })).skill?.id).toBe('shadow_evasion');
  });

  it('4) 영혼 전환은 HP 안전 임계 이상·최소 생존 HP 가드·MP 부족일 때만 발동한다', () => {
    const soul = { id: 'soul_convert', mpCost: 0, hpCost: 40, minSurviveHp: 50 };
    const elfPrimary = { id: 'triple_arrow', mpCost: 13 };
    const mk = (over) => baseSnap({ secondary: soul, primary: elfPrimary, maxHp: 200, hp: 160, maxMp: 100, mp: 22, ...over });

    expect(decideAutoActions(mk({})).skill).toMatchObject({ id: 'soul_convert', priority: 2, category: 'mana_cycle' });
    // 최소 보존 MP를 0%로 낮춰도 MP가 72% 이하(예: 60%)로 감소하면 선제 순환 발동
    expect(
      decideAutoActions(mk({ mp: 60, settings: { autoUseSkill: true, mpReservePct: 0 } })).skill
    ).toMatchObject({ id: 'soul_convert', priority: 2, category: 'mana_cycle' });
    // MP 충분하면 발동하지 않음
    expect(decideAutoActions(mk({ mp: 90 })).skill?.id).toBe('triple_arrow');
    // HP 안전 비율(60%) 미만이면 금지
    expect(decideAutoActions(mk({ hp: 110 })).skill?.id).not.toBe('soul_convert');
    // 최소 생존 HP 가드: hp - cost < minSurvive
    expect(decideAutoActions(mk({ maxHp: 100, hp: 85 })).skill?.id).not.toBe('soul_convert');
    expect(decideAutoActions(mk({ maxHp: 100, hp: 90 })).skill?.id).toBe('soul_convert');
    // 쿨다운 중이면 금지
    expect(decideAutoActions(mk({ cooldowns: { secondary: 3 } })).skill?.id).not.toBe('soul_convert');
  });

  it('5) 가속 물약·변신 주문서는 만료+재고+토글 ON일 때만 1회 갱신하고 중복 소모하지 않는다', () => {
    const on = { autoUseSkill: true, autoPotionPct: 70, autoGreenPotion: true, autoPolymorph: true };
    const ids = (s) => s.consumables.map((c) => c.id);
    expect(ids(decideAutoActions(baseSnap({ settings: on, stock: { haste_potion: 2, poly_scroll: 1 } })))).toEqual([
      'haste_potion',
      'poly_scroll'
    ]);
    expect(
      ids(decideAutoActions(baseSnap({ settings: on, stock: { haste_potion: 2 }, buffs: { hasteRemainSec: 12 } })))
    ).toEqual([]);
    expect(ids(decideAutoActions(baseSnap({ settings: on, stock: { haste_potion: 0, poly_scroll: 0 } })))).toEqual([]);
    expect(
      ids(decideAutoActions(baseSnap({ settings: { ...on, autoGreenPotion: false }, stock: { haste_potion: 5 } })))
    ).toEqual([]);
    expect(
      ids(decideAutoActions(baseSnap({ settings: on, stock: { poly_scroll: 3 }, buffs: { polymorphRemainSec: 30 } })))
    ).toEqual([]);
  });

  it('6) 사망·안전지대·귀환·오토 OFF 에서는 오토 교전이 중단되고 타겟 선정은 교전 적 우선·반경·폴백 순이다', () => {
    expect(decideAutoActions(baseSnap({ hp: 0 })).haltReason).toBe(AUTO_HALT_REASONS.PLAYER_DEAD);
    expect(decideAutoActions(baseSnap({ inSafeZone: true })).haltReason).toBe(AUTO_HALT_REASONS.SAFE_ZONE);
    expect(decideAutoActions(baseSnap({ returning: true })).haltReason).toBe(AUTO_HALT_REASONS.RETURNING);
    expect(decideAutoActions(baseSnap({ autoHunt: false })).haltReason).toBe(AUTO_HALT_REASONS.AUTO_OFF);
    expect(decideAutoActions(baseSnap({ inSafeZone: true })).skill).toBeNull();

    const player = { x: 0, y: 0, level: 20 };
    const near = { uid: 'a', x: 2, y: 0, hp: 10, aiState: 'idle' };
    const engagedFar = { uid: 'b', x: 7, y: 0, hp: 10, aiState: 'chase' };
    const farOut = { uid: 'c', x: 30, y: 0, hp: 10, aiState: 'idle' };
    expect(selectAutoTarget({ player, monsters: [near, engagedFar, farOut] })).toMatchObject({
      target: engagedFar,
      reason: 'ENGAGED'
    });
    expect(selectAutoTarget({ player, monsters: [near, farOut] }).reason).toBe('NEAREST_IN_RADIUS');
    // 반경 밖뿐이어도 정지하지 않고 폴백
    expect(selectAutoTarget({ player, monsters: [farOut] })).toMatchObject({ target: farOut, reason: 'FALLBACK_NEAREST' });
    // 제외 대상만 남아도 폴백
    expect(selectAutoTarget({ player, monsters: [near], isExcluded: () => true }).reason).toBe('FALLBACK_EXCLUDED');
    expect(selectAutoTarget({ player, monsters: [] }).target).toBeNull();
    // 동일 거리 결정론적 타이브레이크
    const t1 = { uid: 'z', x: 3, y: 0, hp: 1, aiState: 'idle' };
    const t2 = { uid: 'y', x: 0, y: 3, hp: 1, aiState: 'idle' };
    expect(selectAutoTarget({ player, monsters: [t1, t2] }).target.uid).toBe('y');
  });

  it('7) 틱 게이트는 프레임당 중복 평가를 막고, 장기 오토 루프(30분)에서 MP 고갈에도 데드락 없이 평타가 계속된다', () => {
    const gate = createAutoTickGate();
    let runs = 0;
    for (let f = 0; f < 600; f += 1) if (gate.shouldRun(f / 60)) runs += 1; // 10초 @60fps
    expect(runs).toBe(Math.ceil(10 / AUTO_POLICY.tickIntervalSec));

    const loopGate = createAutoTickGate();
    const maxMp = 60;
    const maxHp = 300;
    let mp = 60;
    let primaryCd = 0;
    let atkCd = 0;
    let skillCasts = 0;
    let normalAttacks = 0;
    let minMpAfterAttackSkill = Infinity;
    const windowActions = new Array(180).fill(0); // 10초 창 × 180 = 1800초
    const dt = 1 / 60;
    for (let step = 0; step < 1800 * 60; step += 1) {
      const t = step * dt;
      primaryCd = Math.max(0, primaryCd - dt);
      atkCd = Math.max(0, atkCd - dt);
      mp = applyMpRegen(mp, maxMp, calcMpRegenPerSec({ classId: 'knight', maxMp, inCombat: true }), dt);
      if (loopGate.shouldRun(t)) {
        const plan = decideAutoActions(
          baseSnap({ hp: maxHp, maxHp, mp, maxMp, cooldowns: { primary: primaryCd }, primary: { id: 'shock_stun', mpCost: 11 } })
        );
        if (plan.skill?.slot === 'primary') {
          mp -= 11;
          primaryCd = 6;
          skillCasts += 1;
          windowActions[Math.floor(t / 10)] += 1;
          minMpAfterAttackSkill = Math.min(minMpAfterAttackSkill, mp);
        }
      }
      if (atkCd <= 0) {
        normalAttacks += 1; // 평타는 MP와 무관하게 항상 가능
        atkCd = 1.2;
        windowActions[Math.floor(t / 10)] += 1;
      }
      expect(mp).toBeGreaterThanOrEqual(0);
    }
    expect(normalAttacks).toBeGreaterThan(1400);
    expect(skillCasts).toBeGreaterThan(0);
    expect(windowActions.every((n) => n > 0)).toBe(true);
    expect(minMpAfterAttackSkill).toBeGreaterThanOrEqual(calcReserveMp(maxMp));
  });
});
