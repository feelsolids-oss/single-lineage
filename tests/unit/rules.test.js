import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';
import {
  MAX_LEVEL,
  DEFENSE_CONSTANT,
  LEGENDARY_COOLDOWN_SECONDS,
  LEGENDARY_COOLDOWN_MS,
  SALVAGE_STAR_IRON_YIELD,
  DEFAULT_AUTO_SETTINGS,
  WIZARD_BASIC_SPLASH_HALF_TILES,
  WIZARD_BASIC_PRIMARY_MULT,
  WIZARD_BASIC_SPLASH_MULT,
  WIZARD_BASIC_MAX_TARGETS,
  isMaxLevel,
  calcExpNeeded,
  calcArmorMitigation,
  calcMeleeDamage,
  selectWizardSplashTargets,
  calcWizardSplashDamage,
  canSalvageDuplicateLegendary,
  salvageDuplicateLegendary,
  normalizeAutoSettings,
  evaluateAutoBuffTrigger,
  getEnchantChance,
  getEnchantBonus,
  rollEnchantStep,
  calcEnchantFee,
  rollDrops,
  rollCurrencyDrop
} from '../../src/core/rules.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { StorageService } from '../../src/net/storage.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

describe('MAX_LEVEL & calcExpNeeded (Lv.1~40 성장 곡선)', () => {
  it('MAX_LEVEL은 40이며 isMaxLevel이 경계값을 정확히 판정해야 한다', () => {
    expect(MAX_LEVEL).toBe(40);
    expect(isMaxLevel(1)).toBe(false);
    expect(isMaxLevel(39)).toBe(false);
    expect(isMaxLevel(40)).toBe(true);
    expect(isMaxLevel(45)).toBe(true);
  });

  it('1레벨 필요 경험치는 정확히 110이어야 한다', () => {
    expect(calcExpNeeded(1)).toBe(110);
    expect(GameData.getExpNeeded(1)).toBe(110);
    expect(GameData.RULES.calcExpNeeded(1)).toBe(110);
  });

  it('Lv.19와 후반 가중치(lateMult)가 시작되는 Lv.20, 만렙 Lv.40 수식이 정확해야 한다', () => {
    const expected19 = Math.floor(110 * Math.pow(19, 2.35));
    const expected20 = Math.floor(110 * Math.pow(20, 2.35) * 1.06);
    const expected40 = Math.floor(110 * Math.pow(40, 2.35) * (1 + 21 * 0.06));
    expect(calcExpNeeded(19)).toBe(expected19);
    expect(calcExpNeeded(20)).toBe(expected20);
    expect(calcExpNeeded(40)).toBe(expected40);
  });

  it('Lv.1부터 Lv.40까지 모든 구간에서 엄격하게 단조 증가해야 한다', () => {
    for (let lv = 1; lv < MAX_LEVEL; lv += 1) {
      expect(calcExpNeeded(lv + 1)).toBeGreaterThan(calcExpNeeded(lv));
    }
  });

  it('0 이하, 만렙 초과(45), null/NaN 입력에서도 0이나 NaN 없이 양의 유한 정수를 반환해야 한다', () => {
    expect(calcExpNeeded(0)).toBe(110);
    expect(calcExpNeeded(-5)).toBe(110);
    expect(calcExpNeeded(null)).toBe(110);
    expect(calcExpNeeded(NaN)).toBe(110);
    const atCap = calcExpNeeded(40);
    expect(Number.isInteger(atCap)).toBe(true);
    expect(atCap).toBeGreaterThan(0);
    expect(calcExpNeeded(45)).toBe(atCap);
    expect(calcExpNeeded(999)).toBe(atCap);
  });
});

describe('calcArmorMitigation & calcMeleeDamage (쌍곡선 비율 방어 및 타격 피해량)', () => {
  it('방어 상수(DEFENSE_CONSTANT=65) 기준 def=0은 1.0, def=65는 0.5, def=130은 1/3이어야 한다', () => {
    expect(DEFENSE_CONSTANT).toBe(65);
    expect(calcArmorMitigation(0)).toBe(1.0);
    expect(calcArmorMitigation(65)).toBeCloseTo(0.5, 6);
    expect(calcArmorMitigation(130)).toBeCloseTo(1 / 3, 6);
  });

  it('음수 방어력(방어 약화 디버프 등)일 때 분모 0 오류 없이 완만하게 증폭(def=-65 -> 1.5)되어야 한다', () => {
    expect(calcArmorMitigation(-65)).toBeCloseTo(1.5, 6);
    expect(calcArmorMitigation(-10000)).toBeLessThan(2.0);
    expect(calcArmorMitigation(-10000)).toBeGreaterThan(1.5);
  });

  it('비율 방어 감산이 평타 및 스킬 배율(damageMult)·편차(variance)에 정확히 곱연산되어야 한다', () => {
    // atk=100, def=65 -> mitigation=0.5 -> 50
    expect(calcMeleeDamage({ atk: 100, targetDef: 65 })).toBe(50);
    // atk=80, def=65, damageMult=2.25, variance=1.0 -> 80 * 2.25 * 0.5 = 90
    expect(calcMeleeDamage({ atk: 80, targetDef: 65, damageMult: 2.25, variance: 1.0 })).toBe(90);
  });

  it('초고방어(def=9999)나 공격력 0 이하 입력에서도 최소 피해량 1을 항상 보장해야 한다', () => {
    expect(calcMeleeDamage({ atk: 10, targetDef: 9999 })).toBe(1);
    expect(calcMeleeDamage({ atk: 1, targetDef: 9999 })).toBe(1);
    expect(calcMeleeDamage({ atk: 0, targetDef: 500 })).toBe(1);
  });

  it('치명타(1.60x) 및 이중타격(1.75x) 배율이 단독 및 복합 적용되어야 한다', () => {
    expect(calcMeleeDamage({ atk: 50, targetDef: 0, isCrit: true })).toBe(80);
    expect(calcMeleeDamage({ atk: 40, targetDef: 0, isDouble: true })).toBe(70);
    expect(calcMeleeDamage({ atk: 50, targetDef: 0, isCrit: true, isDouble: true })).toBe(140);
  });

  it('음수 방어력 대상 타격 시 피해량이 정상적으로 1.5배 증폭되어야 한다', () => {
    expect(calcMeleeDamage({ atk: 40, targetDef: -65 })).toBe(60);
  });
});

describe('getEnchantChance & getEnchantBonus (강화 확률 상한 및 추가 능력치)', () => {
  it('무기 안전구간(+0~+5) 및 방어구 안전구간(+0~+3)은 100%(1.0) 성공이어야 한다', () => {
    for (let lv = 0; lv <= 5; lv += 1) {
      expect(getEnchantChance('weapon', lv, false)).toBe(1.0);
      expect(getEnchantChance('weapon', lv, true)).toBe(1.0);
    }
    for (let lv = 0; lv <= 3; lv += 1) {
      expect(getEnchantChance('armor', lv, false)).toBe(1.0);
      expect(getEnchantChance('armor', lv, true)).toBe(1.0);
    }
  });

  it('초과 구간 확률 테이블과 축복 +0.10 보정이 정확히 동작해야 한다', () => {
    expect(getEnchantChance('weapon', 6, false)).toBe(0.48);
    expect(getEnchantChance('weapon', 6, true)).toBe(0.58);
    expect(getEnchantChance('weapon', 7, false)).toBe(0.35);
    expect(getEnchantChance('weapon', 8, false)).toBe(0.24);
    expect(getEnchantChance('weapon', 9, false)).toBe(0.15);
    expect(getEnchantChance('weapon', 10, false)).toBe(0.10);
    expect(getEnchantChance('weapon', 11, false)).toBe(0.07);
    expect(getEnchantChance('weapon', 11, true)).toBe(0.17);
    expect(getEnchantChance('armor', 4, false)).toBe(0.48);
    expect(getEnchantChance('armor', 9, false)).toBe(0.07);
  });

  it('최대 강화 상한(무기 12, 방어구 10) 도달 시 getEnchantChance는 0을 반환해야 한다', () => {
    expect(getEnchantChance('weapon', 12, false)).toBe(0);
    expect(getEnchantChance('weapon', 12, true)).toBe(0);
    expect(getEnchantChance('armor', 10, false)).toBe(0);
    expect(getEnchantChance('armor', 10, true)).toBe(0);
  });

  it('무기·방어구 강화 보너스 및 고강화 공명 보너스가 기존과 동일해야 한다', () => {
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
    expect(getEnchantBonus({ equipCategory: 'armor', enchant: 5 })).toEqual({
      atk: 0,
      def: 12,
      hp: 70
    });
    expect(getEnchantBonus(null)).toEqual({ atk: 0, def: 0, hp: 0 });
  });
});

describe('rollEnchantStep & calcEnchantFee (축복 +1~+3 도약·상한 클램프·크로니아 수수료)', () => {
  it('maxEnhance 상한 도달 장비는 canAttempt=false 및 destroyed=false를 반환해야 한다', () => {
    const atWeaponCap = rollEnchantStep('weapon', 12, true, () => 0.01);
    expect(atWeaponCap).toEqual({
      canAttempt: false,
      success: false,
      step: 0,
      nextEnchant: 12,
      destroyed: false,
      chance: 0
    });

    const atArmorCap = rollEnchantStep('armor', 10, false, () => 0.01);
    expect(atArmorCap.canAttempt).toBe(false);
    expect(atArmorCap.nextEnchant).toBe(10);
  });

  it('일반 강화 성공 시에는 어떤 구간에서도 항상 step === 1만 상승해야 한다', () => {
    const safeRes = rollEnchantStep('weapon', 3, false, () => 0.99);
    expect(safeRes.success).toBe(true);
    expect(safeRes.step).toBe(1);
    expect(safeRes.nextEnchant).toBe(4);

    const riskRes = rollEnchantStep('weapon', 6, false, () => 0.10);
    expect(riskRes.success).toBe(true);
    expect(riskRes.step).toBe(1);
    expect(riskRes.nextEnchant).toBe(7);
  });

  it('축복 강화 안전구간에서 결정론적 RNG(0.1, 0.65, 0.95) 주입 시 각각 +1, +2, +3 도약해야 한다', () => {
    const jump1 = rollEnchantStep('weapon', 3, true, () => 0.10);
    const jump2 = rollEnchantStep('weapon', 3, true, () => 0.65);
    const jump3 = rollEnchantStep('weapon', 3, true, () => 0.95);

    expect(jump1.step).toBe(1);
    expect(jump1.nextEnchant).toBe(4);
    expect(jump2.step).toBe(2);
    expect(jump2.nextEnchant).toBe(5);
    expect(jump3.step).toBe(3);
    expect(jump3.nextEnchant).toBe(6);
  });

  it('축복 강화 위험 중반 구간(lv <= safe+2)에서도 RNG(0.1, 0.75, 0.95)에 따라 +1, +2, +3 도약해야 한다', () => {
    const makeSeq = (arr) => {
      let i = 0;
      return () => arr[i++];
    };
    const r1 = rollEnchantStep('weapon', 6, true, makeSeq([0.05, 0.10]));
    const r2 = rollEnchantStep('weapon', 6, true, makeSeq([0.05, 0.75]));
    const r3 = rollEnchantStep('weapon', 6, true, makeSeq([0.05, 0.95]));

    expect(r1.step).toBe(1);
    expect(r2.step).toBe(2);
    expect(r3.step).toBe(3);
  });

  it('고강화 상한 직전(lv=11 무기, cap=12 및 커스텀 cap 클램프) 다단 도약 시 cap을 넘지 않도록 클램프해야 한다', () => {
    // lv=11 무기(cap=12)에서 성공(0.05 < 0.17) 후 최대 도약(0.95) 당첨 -> nextEnchant=12, step=1
    let idx = 0;
    const seq11 = [0.05, 0.95];
    const clamped11 = rollEnchantStep('weapon', 11, true, () => seq11[idx++], 12);
    expect(clamped11.success).toBe(true);
    expect(clamped11.nextEnchant).toBe(12);
    expect(clamped11.step).toBe(1);

    // +3 당첨(0.95)이더라도 maxEnhance=6 상한이면 lv=5 -> nextEnchant=6 (step=1)로 클램프
    const clampedCustom = rollEnchantStep('weapon', 5, true, () => 0.95, 6);
    expect(clampedCustom.success).toBe(true);
    expect(clampedCustom.nextEnchant).toBe(6);
    expect(clampedCustom.step).toBe(1);
  });

  it('안전 초과 구간에서 확률 판정에 실패하면 destroyed=true 및 nextEnchant=0을 반환해야 한다', () => {
    const failed = rollEnchantStep('weapon', 6, false, () => 0.90);
    expect(failed).toEqual({
      canAttempt: true,
      success: false,
      step: 0,
      nextEnchant: 0,
      destroyed: true,
      chance: 0.48
    });
  });

  it('calcEnchantFee는 등급(grade/rarity)·강화 단계·축복(1.5x)에 비례해 10크로니아 단위로 반올림해야 한다', () => {
    expect(calcEnchantFee(null)).toBe(0);
    expect(calcEnchantFee({ grade: 'common', enchant: 0 }, false)).toBe(150);
    expect(calcEnchantFee({ grade: 'rare', enchant: 2 }, false)).toBe(760);
    // unique +6 blessed: 1100 * (1 + 6 * 0.45) * 1.5 = 1100 * 3.7 * 1.5 = 6105 -> 6110
    expect(calcEnchantFee({ grade: 'unique', enchant: 6 }, true)).toBe(6110);
    expect(calcEnchantFee({ rarity: 'hero', enchant: 6 }, true)).toBe(6110);
    expect(calcEnchantFee({ rarity: 'legend', enchant: 0 }, false)).toBe(2800);
    expect(calcEnchantFee({ grade: 'legendary', enchant: 4 }, false)).toBe(7840);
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

  it('유효하지 않은 chance 필드를 가진 드롭 엔트리는 안전하게 건너뛰어야 한다', () => {
    const rolled = rollDrops([null, { itemId: 'red_potion' }, { itemId: 'star_iron', chance: 0.5 }], () => 0.2);
    expect(rolled).toHaveLength(1);
    expect(rolled[0].itemId).toBe('star_iron');
  });

  it('rollCurrencyDrop은 RNG 경계값(0, 0.999999)에서 [min, max] 양 끝값을 정확히 반환해야 한다', () => {
    expect(rollCurrencyDrop(45, 95, () => 0)).toBe(45);
    expect(rollCurrencyDrop(45, 95, () => 0.999999)).toBe(95);
    expect(rollCurrencyDrop(120, 80, () => 0)).toBe(120);
  });
});

describe('Hotfix 3: 전설 드랍 10초 쿨다운 & 마법사 3x3 미니 파이어볼 기본공격', () => {
  it('전설 드랍 쿨다운 상수가 일시 10초(10000ms)로 설정되어야 한다', () => {
    expect(LEGENDARY_COOLDOWN_SECONDS).toBe(10);
    expect(LEGENDARY_COOLDOWN_MS).toBe(10000);
  });

  it('마법사(wizard) 기본공격 주기가 약 12~14% 늘어난 1.06초이며 가속 배율이 정상 반영되어야 한다', () => {
    expect(GameData.CLASSES.wizard.attackInterval).toBeCloseTo(1.06, 4);
    // 타 클래스 기본 주기는 무변경 유지
    expect(GameData.CLASSES.knight.attackInterval).toBeCloseTo(0.86, 4);
    expect(GameData.CLASSES.elf.attackInterval).toBeCloseTo(0.78, 4);
    expect(GameData.CLASSES.dark.attackInterval).toBeCloseTo(0.68, 4);

    const wizBase = GameData.createNewCharacter('마도검증', 'wizard');
    const stNormal = GameData.calcPlayerStats(wizBase);
    wizBase.buffs.hasteRemainSec = 60;
    const stHaste = GameData.calcPlayerStats(wizBase);
    expect(stNormal.attackInterval).toBeCloseTo(1.06, 4);
    expect(stHaste.attackInterval).toBeCloseTo(1.06 / 1.2, 4);
  });

  it('selectWizardSplashTargets는 주 타겟 중심 3x3 범위 내 생존 적 중 가장 가까운 최대 4체(주1+주변3)만 선택해야 한다', () => {
    expect(WIZARD_BASIC_SPLASH_HALF_TILES).toBe(1.5);
    expect(WIZARD_BASIC_MAX_TARGETS).toBe(4);

    const primary = { id: 'p', x: 10, y: 10, hp: 100 };
    const candidates = [
      primary,
      { id: 'near1', x: 10.6, y: 10.2, hp: 50 }, // dist ~0.63 (IN)
      { id: 'near2', x: 11.0, y: 10.0, hp: 50 }, // dist 1.00 (IN)
      { id: 'near3', x: 11.0, y: 11.0, hp: 50 }, // dist 1.41 (IN)
      { id: 'near4', x: 11.4, y: 11.3, hp: 50 }, // dist 1.91 (IN 3x3, but 4th splash -> capped!)
      { id: 'dead', x: 10.1, y: 10.0, hp: 0 },   // dead -> excluded
      { id: 'outX', x: 12.0, y: 10.0, hp: 50 },  // |dx|=2.0 > 1.5 -> OUT
      { id: 'outY', x: 10.0, y: 8.4, hp: 50 }    // |dy|=1.6 > 1.5 -> OUT
    ];

    const picked = selectWizardSplashTargets(primary, candidates);
    expect(picked.map((m) => m.id)).toEqual(['p', 'near1', 'near2', 'near3']);
  });

  it('calcWizardSplashDamage는 주 타겟 100%, 주변 스플래시 45%(반올림 후 최소 1)를 정확히 계산해야 한다', () => {
    expect(WIZARD_BASIC_PRIMARY_MULT).toBe(1.0);
    expect(WIZARD_BASIC_SPLASH_MULT).toBe(0.45);

    // atk=100, def=0 -> 주 100, 스플래시 45
    expect(calcWizardSplashDamage({ atk: 100, targetDef: 0, isPrimary: true })).toBe(100);
    expect(calcWizardSplashDamage({ atk: 100, targetDef: 0, isPrimary: false })).toBe(45);
    // atk=100, def=65 (mitigation=0.5) -> 주 50, 스플래시 round(22.5)=23
    expect(calcWizardSplashDamage({ atk: 100, targetDef: 65, isPrimary: true })).toBe(50);
    expect(calcWizardSplashDamage({ atk: 100, targetDef: 65, isPrimary: false })).toBe(23);
    // 초고방어에서도 최소 피해 1 보장
    expect(calcWizardSplashDamage({ atk: 5, targetDef: 9999, isPrimary: false })).toBe(1);
  });
});

describe('PH-1: 전설 10초 쿨다운 유지 및 중복 전설 별철(+2) 분해 순환', () => {
  const allItemsById = { ...GameData.CONSUMABLES, ...GameData.EQUIP_TEMPLATES };

  it('전설 드랍 쿨다운은 10초로 고정되고 분해 보상은 별철 2개여야 한다', () => {
    expect(LEGENDARY_COOLDOWN_SECONDS).toBe(10);
    expect(SALVAGE_STAR_IRON_YIELD).toBe(2);
    expect(allItemsById.star_iron?.name).toBe('별철');
  });

  it('동일 전설을 2개 이상 보유(장착+가방 또는 가방 2개) 시 미장착 1개 분해로 별철 +2를 지급해야 한다', () => {
    const ch = GameData.createNewCharacter('분해검증', 'knight');
    const eq1 = GameData.instantiateEquip('sword_judgment', 7);
    const eq2 = GameData.instantiateEquip('sword_judgment', 0);
    ch.equipment.weapon = eq1;
    ch.bagEquips = [eq2];
    ch.consumables.star_iron = 3;

    const check = canSalvageDuplicateLegendary(ch, 0, allItemsById);
    expect(check.ok).toBe(true);
    expect(check.materialId).toBe('star_iron');
    expect(check.addedQty).toBe(2);

    const res = salvageDuplicateLegendary(ch, 0, allItemsById);
    expect(res).toMatchObject({
      ok: true,
      itemId: 'sword_judgment',
      materialId: 'star_iron',
      addedQty: 2,
      remainingOwned: 1,
      newMaterialQty: 5
    });
    expect(ch.bagEquips).toHaveLength(0);
    expect(ch.equipment.weapon).toBe(eq1);
    expect(ch.consumables.star_iron).toBe(5);
  });

  it('동일 전설을 1개만 단일 보유한 경우 NOT_DUPLICATE로 분해를 거부하고 상태를 변경하지 않아야 한다', () => {
    const ch = GameData.createNewCharacter('단일전설', 'knight');
    const onlyLegend = GameData.instantiateEquip('sword_hellfire', 0);
    ch.bagEquips = [onlyLegend];
    ch.consumables.star_iron = 1;

    const check = canSalvageDuplicateLegendary(ch, 0, allItemsById);
    expect(check.ok).toBe(false);
    expect(check.code).toBe('NOT_DUPLICATE');

    const res = salvageDuplicateLegendary(ch, 0, allItemsById);
    expect(res.ok).toBe(false);
    expect(res.code).toBe('NOT_DUPLICATE');
    expect(ch.bagEquips).toHaveLength(1);
    expect(ch.consumables.star_iron).toBe(1);
  });

  it('장착 중인 전설과 일반/희귀/영웅(비전설) 중복 장비는 분해를 거부해야 한다', () => {
    const ch = GameData.createNewCharacter('거부검증', 'knight');
    const equippedLeg = GameData.instantiateEquip('helm_tomblord', 5);
    const nonLeg1 = GameData.instantiateEquip('sword_oath', 0); // unique(hero)
    const nonLeg2 = GameData.instantiateEquip('sword_oath', 0);
    const common1 = GameData.instantiateEquip('wp_knight_1', 0);
    const common2 = GameData.instantiateEquip('wp_knight_1', 0);

    ch.equipment.helm = equippedLeg;
    ch.bagEquips = [equippedLeg, nonLeg1, nonLeg2, common1, common2];
    ch.consumables.star_iron = 0;

    // 장착 중 전설 참조 거부
    const eqRes = salvageDuplicateLegendary(ch, 0, allItemsById);
    expect(eqRes.ok).toBe(false);
    expect(eqRes.code).toBe('ITEM_EQUIPPED');

    // 영웅 등급(unique) 중복 거부
    const heroRes = salvageDuplicateLegendary(ch, 1, allItemsById);
    expect(heroRes.ok).toBe(false);
    expect(heroRes.code).toBe('NOT_LEGENDARY');

    // 일반 등급(common) 중복 거부
    const comRes = salvageDuplicateLegendary(ch, 3, allItemsById);
    expect(comRes.ok).toBe(false);
    expect(comRes.code).toBe('NOT_LEGENDARY');

    expect(ch.bagEquips).toHaveLength(5);
    expect(ch.consumables.star_iron).toBe(0);
  });
});

describe('[FEAT-1] 초록물약·변신주문서 자동사용(Auto-Buff) 결정론적 틱 처리 및 세이브 호환성', () => {
  function createAutoBuffHarness(classId = 'knight') {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    const logs = [];
    const state = {
      net: {
        RealtimeClient: {
          on: () => () => {},
          connectRoom: async () => ({ ok: false }),
          disconnectRoom: async () => {},
          sendMove: () => false,
          sendFx: () => false,
          sendState: () => false,
          getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
        },
        PresenceManager: {
          attach: () => {},
          detach: () => {},
          updateState: () => {},
          onChange: () => () => {},
          getOnlineList: () => [],
          getOnlineCount: () => 1
        },
        ready: Promise.resolve()
      },
      callbacks: {
        onLog: (msg, cat) => logs.push({ msg, cat }),
        onHudUpdate: () => {},
        onOpenModal: () => {},
        onInventoryChanged: () => {}
      }
    };
    const actions = {
      setCallbacks: (cb) => {
        state.callbacks = { ...state.callbacks, ...cb };
      },
      log: (msg, cat = 'info') => state.callbacks.onLog(msg, cat)
    };
    const ctx = { state, actions };
    const renderer = Object.assign(actions, createRendererDomain(ctx));
    const entities = Object.assign(actions, createEntitiesDomain(ctx));
    const combat = Object.assign(actions, createCombatDomain(ctx));
    const input = Object.assign(actions, createInputDomain(ctx));
    const loop = Object.assign(actions, createLoopDomain(ctx));

    const player = GameData.createNewCharacter('오토버프검증', classId);
    state.player = player;
    combat.recalcStats();
    player.hp = state.derivedStats.maxHp;
    player.mp = state.derivedStats.maxMp;
    entities.enterMap('ash_forest', 20, 20, true);
    state.monsters = [];
    logs.length = 0;

    return { state, actions, renderer, entities, combat, input, loop, player, logs };
  }

  it('1) 토글 ON + 자동사냥(또는 실제 교전/블랙 절전모드) + 버프 만료(0) + 수량 보유 시 각각 정확히 1개 소모 및 버프가 적용되어야 한다', async () => {
    const h = createAutoBuffHarness('knight');
    const { player, state, loop, combat } = h;
    const baseAtkSpeed = state.derivedStats.atkSpeedMult;
    const baseMoveSpeed = state.derivedStats.moveSpeedMult;

    player.consumables.haste_potion = 3;
    player.consumables.poly_scroll = 4;
    player.buffs.hasteRemainSec = 0;
    player.polymorph = { activeId: null, remainSec: 0 };

    // (a) 초록물약만 ON + 자동사냥 활성
    player.autoSettings.autoGreenPotion = true;
    player.autoSettings.autoPolymorph = false;
    state.actorState.autoHunt = true;

    const randSpy = vi.spyOn(Math, 'random');
    loop.stepTick(0.05, 1000, 1000);
    expect(randSpy).not.toHaveBeenCalled();
    expect(player.consumables.haste_potion).toBe(2);
    expect(player.buffs.hasteRemainSec).toBe(GameData.CONSUMABLES.haste_potion.duration);
    expect(state.derivedStats.atkSpeedMult).toBeCloseTo(baseAtkSpeed * 1.2, 5);
    expect(state.derivedStats.moveSpeedMult).toBeCloseTo(baseMoveSpeed * 1.15, 5);
    expect(player.consumables.poly_scroll).toBe(4);
    expect(player.polymorph.activeId).toBeNull();

    // (b) 자동사냥 OFF여도 실제 교전 중(targetMonster 지정)이면 변신주문서 ON 시 1개 소비 발동
    state.actorState.autoHunt = false;
    player.autoSettings.autoPolymorph = true;
    player.autoSettings.autoPolymorphId = 'red_knight';
    const dummyTarget = { uid: 'mob_1', tpl: GameData.MONSTERS.orc_warrior, x: 25, y: 20, hp: 200, maxHp: 200 };
    state.monsters.push(dummyTarget);
    state.actorState.targetMonster = dummyTarget;

    combat.updateAutoBuffs();
    expect(randSpy).not.toHaveBeenCalled();
    expect(player.consumables.poly_scroll).toBe(3);
    expect(player.polymorph.activeId).toBe('red_knight');
    expect(player.polymorph.remainSec).toBe(600);
    expect(state.derivedStats.activePoly?.id).toBe('red_knight');

    // (c) 블랙 절전 모드 활성 중 버프 만료 시에도 끊김 없이 즉시 재갱신되어야 한다
    state.monsters = [];
    state.actorState.targetMonster = null;
    state.actorState.autoHunt = true;
    player.buffs.hasteRemainSec = 0.02;
    player.polymorph.remainSec = 0.02;

    await PowerSaveManager.enterPowerSave(2000);
    try {
      loop.stepTick(0.05, 2050, 2050);
      expect(player.consumables.haste_potion).toBe(1);
      expect(player.consumables.poly_scroll).toBe(2);
      expect(player.buffs.hasteRemainSec).toBe(300);
      expect(player.polymorph.activeId).toBe('red_knight');
      expect(player.polymorph.remainSec).toBe(600);
    } finally {
      await PowerSaveManager.exitPowerSave();
      randSpy.mockRestore();
    }
  });

  it('2) 버프 지속시간이 남아 있을 때(> 0) 연속 틱이 진행되어도 중복 소모하지 않아야 한다', () => {
    const h = createAutoBuffHarness('elf');
    const { player, state, loop } = h;

    player.consumables.haste_potion = 5;
    player.consumables.poly_scroll = 5;
    player.autoSettings.autoGreenPotion = true;
    player.autoSettings.autoPolymorph = true;
    state.actorState.autoHunt = true;

    // 첫 틱: 만료(0) 상태이므로 각각 1개씩 소모 (5 -> 4)
    loop.stepTick(0.05, 1000, 1000);
    expect(player.consumables.haste_potion).toBe(4);
    expect(player.consumables.poly_scroll).toBe(4);
    expect(player.buffs.hasteRemainSec).toBe(300);
    expect(player.polymorph.remainSec).toBe(600);

    // 이후 40틱(2초) 연속 실행 중에는 버프가 남아 있으므로 추가 소모 0회
    for (let i = 1; i <= 40; i += 1) {
      loop.stepTick(0.05, 1000 + i * 50, 1000 + i * 50);
    }
    expect(player.consumables.haste_potion).toBe(4);
    expect(player.consumables.poly_scroll).toBe(4);
    expect(player.buffs.hasteRemainSec).toBeCloseTo(298.0, 4);
    expect(player.polymorph.remainSec).toBeCloseTo(598.0, 4);
  });

  it('3) 토글 OFF, 비전투 잠수 대기(자동사냥 OFF & 비교전), 또는 사망(hp <= 0) 상태에서는 소모하지 않아야 한다', () => {
    const h = createAutoBuffHarness('wizard');
    const { player, state, entities, combat, loop } = h;

    player.consumables.haste_potion = 3;
    player.consumables.poly_scroll = 3;

    // (a) 토글 OFF + 자동사냥 ON -> 소모 안 함
    player.autoSettings.autoGreenPotion = false;
    player.autoSettings.autoPolymorph = false;
    state.actorState.autoHunt = true;
    loop.stepTick(0.05, 1000, 1000);
    expect(player.consumables.haste_potion).toBe(3);
    expect(player.consumables.poly_scroll).toBe(3);

    // (b) 토글 ON + 자동사냥 OFF + 사냥터(ash_forest) 내 비전투 잠수 대기 -> 소모 안 함
    player.autoSettings.autoGreenPotion = true;
    player.autoSettings.autoPolymorph = true;
    state.actorState.autoHunt = false;
    state.actorState.targetMonster = null;
    state.monsters = [
      { uid: 'idle_mob', tpl: GameData.MONSTERS.orc_warrior, x: 32, y: 32, hp: 150, maxHp: 150, aiState: 'idle', provoked: false }
    ];
    loop.stepTick(0.05, 1050, 1050);
    expect(player.consumables.haste_potion).toBe(3);
    expect(player.consumables.poly_scroll).toBe(3);

    // (c) 토글 ON + 자동사냥 OFF + 마을(whisper_isle) 대기 -> 소모 안 함
    entities.enterMap('whisper_isle', undefined, undefined, true);
    loop.stepTick(0.05, 1100, 1100);
    expect(player.consumables.haste_potion).toBe(3);
    expect(player.consumables.poly_scroll).toBe(3);

    // (d) 토글 ON + 자동사냥 ON + 사망 상태(hp <= 0) -> 소모 안 함
    entities.enterMap('ash_forest', 20, 20, true);
    state.monsters = [];
    state.actorState.autoHunt = true;
    player.hp = 0;
    combat.updateAutoPotionAndReturn();
    combat.updateAutoBuffs();
    expect(player.consumables.haste_potion).toBe(3);
    expect(player.consumables.poly_scroll).toBe(3);
    expect(
      evaluateAutoBuffTrigger({
        toggleOn: true,
        hp: 0,
        remainSec: 0,
        stock: 3,
        autoHunt: true,
        inCombat: true
      }).reason
    ).toBe('PLAYER_DEAD');
  });

  it('4) 수량 0개일 때 크래시·로그 도배 없이 토글 ON을 유지하며 대기하다가 재보충 시 즉시 자동 발동해야 한다', () => {
    const h = createAutoBuffHarness('dark');
    const { player, state, entities, loop, logs } = h;

    player.consumables.haste_potion = 0;
    player.consumables.poly_scroll = 0;
    player.autoSettings.autoGreenPotion = true;
    player.autoSettings.autoPolymorph = true;
    state.actorState.autoHunt = true;

    // 50틱 동안 수량 0 상태 유지 -> 크래시 없음, 토글 ON 유지, 안내 로그 각 최대 1회(도배 없음)
    for (let i = 0; i < 50; i += 1) {
      loop.stepTick(0.05, 1000 + i * 50, 1000 + i * 50);
    }
    expect(player.autoSettings.autoGreenPotion).toBe(true);
    expect(player.autoSettings.autoPolymorph).toBe(true);
    const waitLogs = logs.filter((l) => l.msg.includes('소진되어 재보충 시까지 대기'));
    expect(waitLogs.length).toBe(2); // 초록물약 1회 + 변신서 1회만 기록

    // 상점 구매로 초록물약 2개 보충 + 바닥 드롭으로 변신 두루마리 1장 획득 시 즉시 자동 재개
    player.consumables.haste_potion = 2;
    entities.spawnGroundDrop(
      {
        kind: 'consumable',
        itemId: 'poly_scroll',
        amount: 1,
        count: 1,
        name: '변신 두루마리',
        iconType: 'scroll_poly',
        rarity: 'rare',
        x: player.x,
        y: player.y
      },
      player.mapId
    );

    loop.stepTick(0.05, 4000, 4000);
    expect(player.consumables.haste_potion).toBe(1);
    expect(player.buffs.hasteRemainSec).toBe(300);
    expect(player.consumables.poly_scroll).toBe(0);
    expect(player.polymorph.remainSec).toBe(600);
    expect(player.polymorph.activeId).toBe('oblivion_knight');
  });

  it('5) 세이브/로드 직렬화 시 토글 상태가 보존되고, 구버전 세이브는 에러 없이 기본값(false)으로 폴백되어야 한다', () => {
    // 신규 캐릭터 기본값 확인
    const fresh = GameData.createNewCharacter('신규기본값', 'knight');
    expect(fresh.autoSettings).toEqual(DEFAULT_AUTO_SETTINGS);
    expect(fresh.autoSettings.autoGreenPotion).toBe(false);
    expect(fresh.autoSettings.autoPolymorph).toBe(false);

    // 토글 ON 및 선호 변신 ID 직렬화 -> 역직렬화 왕복 보존 확인
    fresh.autoSettings.autoGreenPotion = true;
    fresh.autoSettings.autoPolymorph = true;
    fresh.autoSettings.autoPolymorphId = 'orc';
    const patch = StorageService.buildProgressPatch(fresh);
    expect(patch.client_prefs.autoSettings).toMatchObject({
      autoGreenPotion: true,
      autoPolymorph: true,
      autoPolymorphId: 'orc'
    });

    const hydrated = StorageService.hydrateCharacter({
      character: {
        id: 'char_v2_1',
        name: '신규기본값',
        class_id: 'knight',
        level: 12,
        exp: 450,
        cur: 5000,
        last_map: 'ash_forest',
        client_prefs: patch.client_prefs
      },
      items: []
    });
    expect(hydrated.autoSettings).toMatchObject({
      autoPotionPct: 70,
      autoReturnPct: 25,
      autoUseSkill: true,
      autoLoot: true,
      autoGreenPotion: true,
      autoPolymorph: true,
      autoPolymorphId: 'orc'
    });

    // 구버전 세이브(autoGreenPotion, autoPolymorph 키 누락 또는 client_prefs 누락) 하위 호환 폴백 확인
    const legacyHydrated = StorageService.hydrateCharacter({
      character: {
        id: 'char_legacy_1',
        name: '구버전영웅',
        class_id: 'elf',
        level: 18,
        exp: 1200,
        cur: 9000,
        client_prefs: {
          autoSettings: {
            autoPotionPct: 60,
            autoReturnPct: 20,
            autoUseSkill: false,
            autoLoot: true
          }
        }
      },
      items: []
    });
    expect(legacyHydrated.autoSettings).toEqual({
      autoPotionPct: 60,
      autoReturnPct: 20,
      autoUseSkill: false,
      autoLoot: true,
      autoGreenPotion: false,
      autoPolymorph: false
    });

    expect(normalizeAutoSettings(null)).toEqual(DEFAULT_AUTO_SETTINGS);
    expect(normalizeAutoSettings(undefined)).toEqual(DEFAULT_AUTO_SETTINGS);

    // startSession에 구버전 부분 객체가 전달되어도 안전하게 false 기본값이 채워져야 함
    const h = createAutoBuffHarness('knight');
    const legacyChar = {
      ...GameData.createNewCharacter('세션폴백', 'knight'),
      autoSettings: { autoPotionPct: 55, autoReturnPct: 15 }
    };
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
    h.loop.startSession('1234', legacyChar.nickname, '1111', legacyChar);
    h.loop.stopLoop();
    expect(h.state.player.autoSettings).toEqual({
      autoPotionPct: 55,
      autoReturnPct: 15,
      autoUseSkill: true,
      autoLoot: true,
      autoGreenPotion: false,
      autoPolymorph: false
    });
    vi.restoreAllMocks();
  });

  it('6) 컴팩트 HUD UI 통합: 기존 전투 시야·셀렉터를 보존하고 여백 포인터 통과(pointer-events: none)를 유지해야 한다', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const html = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(repoRoot, 'src/ui/style.css'), 'utf8');

    // 신규 개별 AUTO 토글 2종 존재 및 aria-pressed 기본값 false 확인
    expect(html).toContain('id="btnAutoGreenToggle"');
    expect(html).toContain('id="btnAutoPolyToggle"');
    expect(html).toContain('aria-pressed="false"');

    // 기존 UI/절전모드 셀렉터 보존 확인
    for (const sel of [
      'id="btnAutoToggle"',
      'id="autoStateLabel"',
      'id="btnPowerSaveMode"',
      'id="btnPickupAction"',
      'id="quickslotsBar"',
      'id="powerSaveOverlay"',
      'class="bottom-classic-hud"',
      'class="top-left-profile stone-panel"'
    ]) {
      expect(html).toContain(sel);
    }

    // 래퍼 컨테이너(.auto-buff-strip, .action-circle-row)는 pointer-events: none으로 바닥 클릭 이동과 간섭하지 않아야 함
    expect(css).toMatch(/\.auto-buff-strip\s*\{[^}]*pointer-events:\s*none/s);
    expect(css).toMatch(/\.action-circle-row\s*\{[^}]*pointer-events:\s*none/s);
    expect(css).toMatch(/\.qs-auto-badge\s*\{[^}]*pointer-events:\s*none/s);
  });
});
