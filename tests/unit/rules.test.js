import { describe, it, expect } from 'vitest';
import {
  calcExpNeeded,
  getEnchantChance,
  getEnchantBonus,
  calcMeleeDamage,
  rollDrops,
  rollCurrencyDrop
} from '../../src/core/rules.js';
import { GameData } from '../../src/data/gameData.js';

describe('calcExpNeeded (EXP 성장 곡선)', () => {
  it('1레벨 필요 경험치는 정확히 90이어야 한다', () => {
    expect(calcExpNeeded(1)).toBe(90);
    expect(GameData.getExpNeeded(1)).toBe(90);
  });

  it('10레벨 필요 경험치는 floor(90 * 10^1.55) === 3193이어야 한다', () => {
    expect(calcExpNeeded(10)).toBe(3193);
    expect(GameData.RULES.calcExpNeeded(10)).toBe(3193);
  });

  it('레벨이 오를수록 필요 경험치가 단조 증가해야 한다', () => {
    for (let lv = 1; lv < 40; lv += 1) {
      expect(calcExpNeeded(lv + 1)).toBeGreaterThan(calcExpNeeded(lv));
    }
  });

  it('0 이하 또는 비정상 입력은 1레벨(90)로 안전하게 보정해야 한다', () => {
    expect(calcExpNeeded(0)).toBe(90);
    expect(calcExpNeeded(-5)).toBe(90);
    expect(calcExpNeeded(null)).toBe(90);
    expect(calcExpNeeded(undefined)).toBe(90);
  });
});

describe('getEnchantChance (무기/방어구 안전구간 및 초과 확률)', () => {
  it('무기 +0 ~ +5 구간(+6까지 도전)은 100%(1.0) 안전 성공이어야 한다', () => {
    for (let lv = 0; lv <= 5; lv += 1) {
      expect(getEnchantChance('weapon', lv, false)).toBe(1.0);
      expect(getEnchantChance('weapon', lv, true)).toBe(1.0);
    }
  });

  it('무기 위험 첫 구간(+6 -> +7 도전)은 일반 0.48, 축복 0.58이어야 한다', () => {
    expect(getEnchantChance('weapon', 6, false)).toBe(0.48);
    expect(getEnchantChance('weapon', 6, true)).toBe(0.58);
    expect(GameData.ENCHANT_RULES.getSuccessChance('weapon', 6, true)).toBe(0.58);
  });

  it('방어구 +0 ~ +3 구간(+4까지 도전)은 100%(1.0) 안전 성공이어야 한다', () => {
    for (let lv = 0; lv <= 3; lv += 1) {
      expect(getEnchantChance('armor', lv, false)).toBe(1.0);
      expect(getEnchantChance('armor', lv, true)).toBe(1.0);
    }
  });

  it('방어구 위험 첫 구간(+4 -> +5 도전)은 일반 0.48, 축복 0.58이어야 한다', () => {
    expect(getEnchantChance('armor', 4, false)).toBe(0.48);
    expect(getEnchantChance('armor', 4, true)).toBe(0.58);
  });

  it('단계별 초과 구간(+7->+8, +8->+9, +9->+10, +10->+11) 확률 테이블을 정확히 따른다', () => {
    expect(getEnchantChance('weapon', 7, false)).toBe(0.35);
    expect(getEnchantChance('weapon', 8, false)).toBe(0.24);
    expect(getEnchantChance('weapon', 9, false)).toBe(0.15);
    expect(getEnchantChance('weapon', 10, false)).toBe(0.10);
  });

  it('고강화 하한 구간(+15 이상)에서 일반 0.07, 축복 0.17을 유지해야 한다', () => {
    expect(getEnchantChance('weapon', 15, false)).toBe(0.07);
    expect(getEnchantChance('weapon', 15, true)).toBe(0.17);
    expect(getEnchantChance('armor', 20, false)).toBe(0.07);
    expect(getEnchantChance('armor', 20, true)).toBe(0.17);
  });
});

describe('getEnchantBonus (강화 추가 능력치 및 고강화 공명 보너스)', () => {
  it('무기 +6은 공격 +18 / HP +0, +7은 공명 보너스 포함 공격 +25 / HP +20이어야 한다', () => {
    expect(getEnchantBonus({ equipCategory: 'weapon', enchant: 6 })).toEqual({
      atk: 18,
      def: 0,
      hp: 0
    });
    expect(getEnchantBonus({ equipCategory: 'weapon', enchant: 7 })).toEqual({
      atk: 25,
      def: 0,
      hp: 20
    });
  });

  it('방어구 +4는 방어 +8 / HP +56, +5는 고강화 보너스 포함 방어 +12 / HP +70이어야 한다', () => {
    expect(getEnchantBonus({ equipCategory: 'armor', enchant: 4 })).toEqual({
      atk: 0,
      def: 8,
      hp: 56
    });
    expect(getEnchantBonus({ equipCategory: 'armor', enchant: 5 })).toEqual({
      atk: 0,
      def: 12,
      hp: 70
    });
    expect(GameData.ENCHANT_RULES.getBonusStats({ equipCategory: 'armor', enchant: 5 })).toEqual({
      atk: 0,
      def: 12,
      hp: 70
    });
  });

  it('null/undefined 또는 미강화 장비 입력 시 모든 보너스가 0이어야 한다', () => {
    expect(getEnchantBonus(null)).toEqual({ atk: 0, def: 0, hp: 0 });
    expect(getEnchantBonus(undefined)).toEqual({ atk: 0, def: 0, hp: 0 });
    expect(getEnchantBonus({ equipCategory: 'weapon', enchant: 0 })).toEqual({
      atk: 0,
      def: 0,
      hp: 0
    });
  });
});

describe('calcMeleeDamage (물리/스킬 피해량 및 최소 데미지·배율)', () => {
  it('기본 평타 피해량은 round(atk * mult * variance - targetDef * 0.55)를 산출해야 한다', () => {
    // 30 * 1.0 * 1.0 - 10 * 0.55 = 24.5 -> round = 25
    expect(calcMeleeDamage({ atk: 30, targetDef: 10 })).toBe(25);
  });

  it('대상의 방어력이 매우 높아도 최소 피해량 4를 보장해야 한다', () => {
    expect(calcMeleeDamage({ atk: 10, targetDef: 200 })).toBe(4);
    expect(calcMeleeDamage({ atk: 1, targetDef: 999 })).toBe(4);
  });

  it('치명타(1.65배) 및 이중타격(1.85배) 배율이 정확히 반영되어야 한다', () => {
    // base raw = 40 - 0 = 40
    expect(calcMeleeDamage({ atk: 40, targetDef: 0, isCrit: true })).toBe(Math.round(40 * 1.65));
    expect(calcMeleeDamage({ atk: 40, targetDef: 0, isDouble: true })).toBe(Math.round(40 * 1.85));
    expect(calcMeleeDamage({ atk: 40, targetDef: 0, isCrit: true, isDouble: true })).toBe(
      Math.round(40 * 1.65 * 1.85)
    );
  });

  it('스킬 배율(damageMult)과 랜덤 편차(variance)가 곱연산으로 적용되어야 한다', () => {
    // 25 * 2.25 * 1.0 - 10 * 0.55 = 56.25 - 5.5 = 50.75 -> 51
    expect(calcMeleeDamage({ atk: 25, targetDef: 10, damageMult: 2.25, variance: 1.0 })).toBe(51);
  });
});

describe('rollDrops & rollCurrencyDrop (결정론적 RNG 드롭 판정)', () => {
  it('주입된 결정론적 RNG 값이 chance 이하인 항목만 사본으로 반환해야 한다', () => {
    const dropTable = [
      { itemId: 'red_potion', chance: 0.35 },
      { itemId: 'weapon_scroll', chance: 0.10 },
      { equipId: 'sword_oath', chance: 0.05 }
    ];
    const seq = [0.35, 0.25, 0.04];
    let idx = 0;
    const mockRng = () => seq[idx++];

    const rolled = rollDrops(dropTable, mockRng);
    expect(rolled).toHaveLength(2);
    expect(rolled[0].itemId).toBe('red_potion');
    expect(rolled[1].equipId).toBe('sword_oath');
    expect(rolled[0]).not.toBe(dropTable[0]);
  });

  it('비정상 드롭 테이블 입력 시 빈 배열을 반환해야 한다', () => {
    expect(rollDrops(null)).toEqual([]);
    expect(rollDrops(undefined)).toEqual([]);
  });

  it('rollCurrencyDrop은 RNG 경계값(0, 0.999999)에서 [min, max] 양 끝값을 정확히 반환해야 한다', () => {
    expect(rollCurrencyDrop(45, 95, () => 0)).toBe(45);
    expect(rollCurrencyDrop(45, 95, () => 0.999999)).toBe(95);
    expect(rollCurrencyDrop(120, 80, () => 0)).toBe(120);
  });
});
