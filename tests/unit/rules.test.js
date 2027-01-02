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
  rollCurrencyDrop,
  MAX_TALENT_POINTS,
  TALENT_UNLOCK_START_LEVEL,
  TALENT_LEVEL_STEP,
  TIER2_REQUIRED_POINTS,
  TIER3_REQUIRED_POINTS,
  ZERO_TALENT_MODIFIERS,
  getEarnedTalentPoints,
  getAllocatedTalentPoints,
  getAvailableTalentPoints,
  sanitizePlayerTalents,
  computeTalentModifiers,
  calcPotionHealAmount,
  applyTalentDamageReduction,
  canAllocateTalent,
  allocateTalent,
  calcTalentRespecCost,
  resetTalents,
  getTalentTreeState
} from '../../src/core/rules.js';
import { validateTalentsDoc } from '../../src/data/schema.js';
import { DEFAULT_CONTENT_DOCS } from '../../src/data/loader.js';
import { createMonsterState } from '../../src/ai/monsterAI.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { StorageService } from '../../src/net/storage.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

describe('MAX_LEVEL & calcExpNeeded (Lv.1~60 3구간 성장 곡선)', () => {
  it('MAX_LEVEL은 60이며 isMaxLevel이 경계값을 정확히 판정해야 한다', () => {
    expect(MAX_LEVEL).toBe(60);
    expect(isMaxLevel(1)).toBe(false);
    expect(isMaxLevel(39)).toBe(false);
    expect(isMaxLevel(40)).toBe(false);
    expect(isMaxLevel(59)).toBe(false);
    expect(isMaxLevel(60)).toBe(true);
    expect(isMaxLevel(65)).toBe(true);
  });

  it('1레벨 필요 경험치는 정확히 110이어야 한다', () => {
    expect(calcExpNeeded(1)).toBe(110);
    expect(GameData.getExpNeeded(1)).toBe(110);
    expect(GameData.RULES.calcExpNeeded(1)).toBe(110);
  });

  it('구간 1(Lv.1~19 동결 · Lv.20~40 slope 0.18) 및 구간 2(Lv.41~50 +4%) · 구간 3(Lv.51~60 +9%) 수식이 정확해야 한다', () => {
    const expected19 = Math.floor(110 * Math.pow(19, 2.35));
    const expected20 = Math.floor(110 * Math.pow(20, 2.35) * 1.18);
    const expected40 = Math.floor(110 * Math.pow(40, 2.35) * (1 + 21 * 0.18));
    const expected41 = Math.floor(expected40 * 1.04);
    const expected50 = Math.floor(expected40 * Math.pow(1.04, 10));
    const expected51 = Math.floor(expected50 * 1.09);
    const expected60 = Math.floor(expected50 * Math.pow(1.09, 10));
    expect(calcExpNeeded(19)).toBe(expected19);
    expect(calcExpNeeded(20)).toBe(expected20);
    expect(calcExpNeeded(40)).toBe(expected40);
    expect(calcExpNeeded(41)).toBe(expected41);
    expect(calcExpNeeded(50)).toBe(expected50);
    expect(calcExpNeeded(51)).toBe(expected51);
    expect(calcExpNeeded(60)).toBe(expected60);
  });

  it('Lv.1부터 Lv.60까지 모든 구간에서 엄격하게 단조 증가해야 한다', () => {
    for (let lv = 1; lv < MAX_LEVEL; lv += 1) {
      expect(calcExpNeeded(lv + 1)).toBeGreaterThan(calcExpNeeded(lv));
    }
  });

  it('0 이하, 만렙 초과(65), null/NaN 입력에서도 0이나 NaN 없이 양의 유한 정수를 반환해야 한다', () => {
    expect(calcExpNeeded(0)).toBe(110);
    expect(calcExpNeeded(-5)).toBe(110);
    expect(calcExpNeeded(null)).toBe(110);
    expect(calcExpNeeded(NaN)).toBe(110);
    const atCap = calcExpNeeded(60);
    expect(Number.isInteger(atCap)).toBe(true);
    expect(atCap).toBeGreaterThan(0);
    expect(calcExpNeeded(65)).toBe(atCap);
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

  it('도박·질주 구간 확률 테이블과 축복 보정이 정확히 동작해야 한다', () => {
    expect(getEnchantChance('weapon', 6, false)).toBe(0.48);
    expect(getEnchantChance('weapon', 6, true)).toBe(0.58);
    expect(getEnchantChance('weapon', 7, false)).toBe(0.35);
    expect(getEnchantChance('weapon', 8, false)).toBe(0.24);
    expect(getEnchantChance('weapon', 9, false)).toBe(0.22);
    expect(getEnchantChance('weapon', 14, false)).toBe(0.10);
    expect(getEnchantChance('weapon', 14, true)).toBe(0.15);
    expect(getEnchantChance('weapon', 29, false)).toBe(0.01);
    expect(getEnchantChance('weapon', 29, true)).toBe(0.015);
    expect(getEnchantChance('armor', 4, false)).toBe(0.68);
    expect(getEnchantChance('armor', 8, false)).toBe(0.38);
    expect(getEnchantChance('armor', 9, false)).toBe(0.22);
    expect(getEnchantChance('armor', 29, false)).toBe(0.01);
  });

  it('최대 강화 상한(무기·방어구 공통 30) 도달 시 getEnchantChance는 0을 반환해야 한다', () => {
    expect(getEnchantChance('weapon', 30, false)).toBe(0);
    expect(getEnchantChance('weapon', 30, true)).toBe(0);
    expect(getEnchantChance('armor', 30, false)).toBe(0);
    expect(getEnchantChance('armor', 30, true)).toBe(0);
  });

  it('무기·방어구 강화 보너스 및 +10~+30 질주 구간 성장치가 일관되게 계산되어야 한다', () => {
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
    expect(getEnchantBonus({ equipCategory: 'weapon', enchant: 20 })).toEqual({
      atk: 127,
      def: 0,
      hp: 324
    });
    expect(getEnchantBonus({ equipCategory: 'weapon', enchant: 30 })).toEqual({
      atk: 207,
      def: 0,
      hp: 564
    });
    expect(getEnchantBonus({ equipCategory: 'armor', enchant: 5 })).toEqual({
      atk: 0,
      def: 12,
      hp: 70
    });
    expect(getEnchantBonus({ equipCategory: 'armor', enchant: 30 })).toEqual({
      atk: 0,
      def: 133,
      hp: 504
    });
    expect(getEnchantBonus(null)).toEqual({ atk: 0, def: 0, hp: 0 });
  });
});

describe('rollEnchantStep & calcEnchantFee (축복 +1~+3 도약·상한 클램프·크로니아 수수료)', () => {
  it('maxEnhance(30) 상한 도달 장비는 canAttempt=false 및 destroyed=false를 반환해야 한다', () => {
    const atWeaponCap = rollEnchantStep('weapon', 30, true, () => 0.01);
    expect(atWeaponCap).toEqual({
      canAttempt: false,
      success: false,
      tier: 'max',
      step: 0,
      nextEnchant: 30,
      destroyed: false,
      chance: 0
    });

    const atArmorCap = rollEnchantStep('armor', 30, false, () => 0.01);
    expect(atArmorCap.canAttempt).toBe(false);
    expect(atArmorCap.nextEnchant).toBe(30);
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

  it('고강화 상한 직전(lv=29 무기, 기본 cap=30 및 커스텀 cap 클램프) 다단 도약 시 cap을 넘지 않도록 클램프해야 한다', () => {
    // lv=29 무기(cap=30)에서 성공(0.005 < 0.015) 후 최대 도약(0.95) 당첨 -> nextEnchant=30, step=1
    let idx = 0;
    const seq29 = [0.005, 0.95];
    const clamped29 = rollEnchantStep('weapon', 29, true, () => seq29[idx++], 30);
    expect(clamped29.success).toBe(true);
    expect(clamped29.nextEnchant).toBe(30);
    expect(clamped29.step).toBe(1);

    // +3 당첨(0.95)이더라도 maxEnhance=6 상한이면 lv=5 -> nextEnchant=6 (step=1)로 클램프
    const clampedCustom = rollEnchantStep('weapon', 5, true, () => 0.95, 6);
    expect(clampedCustom.success).toBe(true);
    expect(clampedCustom.nextEnchant).toBe(6);
    expect(clampedCustom.step).toBe(1);
  });

  it('도박 구간(+7~+9)에서 확률 판정에 실패하면 destroyed=true 및 nextEnchant=0을 반환해야 한다', () => {
    const failed = rollEnchantStep('weapon', 6, false, () => 0.90);
    expect(failed).toEqual({
      canAttempt: true,
      success: false,
      tier: 'gamble',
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

describe('[P5-3] 포인트 상한제 기반 직업별 3티어 특성 트리(Talent Tree) 코어 규칙·전투·초기화·세이브 호환성 검증', () => {
  function createTalentCombatHarness(classId = 'knight', level = 32) {
    if (!SoundEngine.isMuted?.()) {
      SoundEngine.toggleMute?.();
    }
    const state = {
      canvas: null,
      ctx: null,
      keysHeld: {},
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
        onLog: () => {},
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

    const player = GameData.createNewCharacter('특성시험자', classId);
    player.level = level;
    player.cur = 25000;
    player.gold = 25000;
    state.player = player;
    combat.recalcStats();
    player.hp = state.derivedStats.maxHp;
    player.mp = state.derivedStats.maxMp;
    entities.enterMap('ash_forest', 20.0, 20.0, true);
    state.monsters = [];
    state.respawnQueue = [];

    return { state, actions, renderer, entities, combat, input, loop, player };
  }

  it('1) 레벨별 획득 포인트 곡선·MAX_TALENT_POINTS(15) 상한 강제 및 4직업 전수 3티어 대칭 트리 스키마 검증', () => {
    expect(MAX_TALENT_POINTS).toBe(15);
    expect(TALENT_UNLOCK_START_LEVEL).toBe(4);
    expect(TALENT_LEVEL_STEP).toBe(2);
    expect(TIER2_REQUIRED_POINTS).toBe(4);
    expect(TIER3_REQUIRED_POINTS).toBe(8);

    // Lv.1~3: 0pt, Lv.4: 1pt, Lv.10: 4pt(Tier2), Lv.18: 8pt(Tier3), Lv.32~40+: 15pt 상한 고정
    expect(getEarnedTalentPoints(1)).toBe(0);
    expect(getEarnedTalentPoints(3)).toBe(0);
    expect(getEarnedTalentPoints(4)).toBe(1);
    expect(getEarnedTalentPoints(5)).toBe(1);
    expect(getEarnedTalentPoints(10)).toBe(4);
    expect(getEarnedTalentPoints(18)).toBe(8);
    expect(getEarnedTalentPoints(30)).toBe(14);
    expect(getEarnedTalentPoints(32)).toBe(15);
    expect(getEarnedTalentPoints(40)).toBe(15);
    expect(getEarnedTalentPoints(99)).toBe(15);
    expect(getEarnedTalentPoints(0)).toBe(0);
    expect(getEarnedTalentPoints(NaN)).toBe(0);

    // data/talents.json 엄격 스키마 통과 및 모든 플레이어 직업(4종) 대칭 3티어 트리 구성 확인
    const schemaRes = validateTalentsDoc(DEFAULT_CONTENT_DOCS.talents, {
      file: 'data/talents.json',
      logger: null,
      strict: true
    });
    expect(schemaRes.ok).toBe(true);
    expect(schemaRes.errors).toEqual([]);

    const classIds = Object.keys(GameData.CLASSES);
    expect(classIds).toEqual(['knight', 'elf', 'wizard', 'dark']);
    for (const cid of classIds) {
      const tree = GameData.TALENT_TREES[cid];
      expect(tree).toBeDefined();
      expect(tree.nodes.length).toBeGreaterThanOrEqual(6);
      const sumMaxRank = tree.nodes.reduce((acc, n) => acc + n.maxRank, 0);
      expect(sumMaxRank).toBe(24);
      expect(sumMaxRank).toBeGreaterThan(MAX_TALENT_POINTS);
      expect(tree.nodes.filter((n) => n.tier === 1).every((n) => n.requiredTreePoints === 0)).toBe(true);
      expect(tree.nodes.filter((n) => n.tier === 2).every((n) => n.requiredTreePoints === 4)).toBe(true);
      expect(
        tree.nodes
          .filter((n) => n.tier === 3)
          .every((n) => n.requiredTreePoints === 8 && Boolean(n.requiresTalentId))
      ).toBe(true);
    }
  });

  it('2) 특성 투자 규칙 검증: 타 직업 차단, 포인트 부족 차단, maxRank 초과 차단, Tier 2·Tier 3 선행 해금 및 15포인트 하드 캡 차단', () => {
    const knight = GameData.createNewCharacter('규칙기사', 'knight');

    // Lv.1 (획득 0pt) -> Tier 1 특성도 포인트 부족으로 차단
    expect(allocateTalent(knight, 'knight_heavy_edge')).toMatchObject({
      ok: false,
      code: 'NO_TALENT_POINTS'
    });

    // 미존재 특성 및 타 직업(wizard, elf, dark) 특성 투자 차단
    knight.level = 36; // 획득 15pt (상한)
    expect(allocateTalent(knight, 'non_existent_talent')).toMatchObject({
      ok: false,
      code: 'UNKNOWN_TALENT'
    });
    expect(allocateTalent(knight, 'wizard_ember_focus')).toMatchObject({
      ok: false,
      code: 'CLASS_MISMATCH'
    });
    expect(allocateTalent(knight, 'elf_wind_archery')).toMatchObject({
      ok: false,
      code: 'CLASS_MISMATCH'
    });

    // 0pt 상태에서 Tier 2(4pt 필요) 및 Tier 3(8pt 필요) 해금 차단
    expect(allocateTalent(knight, 'knight_crushing_impact')).toMatchObject({
      ok: false,
      code: 'TIER_LOCKED_POINTS',
      requiredTreePoints: 4
    });
    expect(allocateTalent(knight, 'knight_oath_vanguard')).toMatchObject({
      ok: false,
      code: 'TIER_LOCKED_POINTS',
      requiredTreePoints: 8
    });

    // Tier 1(중검 단련, maxRank=5)에 5회 정상 투자 후 6번째 maxRank 초과 차단 확인
    for (let r = 1; r <= 5; r += 1) {
      const res = allocateTalent(knight, 'knight_heavy_edge');
      expect(res).toMatchObject({ ok: true, newRank: r, allocatedPoints: r });
    }
    expect(allocateTalent(knight, 'knight_heavy_edge')).toMatchObject({
      ok: false,
      code: 'MAX_RANK_REACHED',
      currentRank: 5,
      maxRank: 5
    });

    // 총 5pt(>= 4pt) 달성으로 Tier 2 해금 -> 강철 방벽(Tier 1) 3pt 추가해 총 8pt를 맞춰도, 선행 노드(파쇄 강타 >= 2랭크) 미충족 시 Tier 3 차단
    for (let i = 0; i < 3; i += 1) {
      expect(allocateTalent(knight, 'knight_iron_bulwark').ok).toBe(true);
    }
    expect(getAllocatedTalentPoints(knight)).toBe(8);
    expect(allocateTalent(knight, 'knight_oath_vanguard')).toMatchObject({
      ok: false,
      code: 'PREREQ_TALENT_LOCKED',
      requiresTalentId: 'knight_crushing_impact',
      requiresTalentRank: 2
    });

    // 선행 노드(파쇄 강타) 2랭크 투자 시 Tier 3 핵심 특성(맹세의 선봉장) 해금 및 3랭크 투자 성공 (총 13pt)
    expect(allocateTalent(knight, 'knight_crushing_impact').ok).toBe(true);
    expect(allocateTalent(knight, 'knight_crushing_impact').ok).toBe(true);
    for (let r = 1; r <= 3; r += 1) {
      expect(allocateTalent(knight, 'knight_oath_vanguard')).toMatchObject({
        ok: true,
        newRank: r
      });
    }
    expect(getAllocatedTalentPoints(knight)).toBe(13);
    expect(getAvailableTalentPoints(knight)).toBe(2);

    // 남은 2pt 투자로 MAX_TALENT_POINTS(15) 도달 후 Lv.40이어도 16번째 포인트 투자 차단
    knight.level = 40;
    expect(allocateTalent(knight, 'knight_field_ration').ok).toBe(true);
    expect(allocateTalent(knight, 'knight_field_ration').ok).toBe(true);
    expect(getAllocatedTalentPoints(knight)).toBe(15);
    expect(getAvailableTalentPoints(knight)).toBe(0);
    expect(allocateTalent(knight, 'knight_field_ration')).toMatchObject({
      ok: false,
      code: 'NO_TALENT_POINTS',
      allocatedPoints: 15,
      availablePoints: 0
    });
  });

  it('3) 미투자(0pt) 스탯 항등원 보장 및 투자 후 파생 스탯·스킬 데미지·보스/장판 피해 감소·물약 회복량 결정론적 반영 검증', () => {
    // A. 미투자(0pt) 상태에서 4직업 모두 ZERO_TALENT_MODIFIERS 항등원 유지 확인
    for (const cid of ['knight', 'elf', 'wizard', 'dark']) {
      const ch = GameData.createNewCharacter(`무특성_${cid}`, cid);
      ch.level = 25;
      expect(computeTalentModifiers(ch)).toEqual(ZERO_TALENT_MODIFIERS);
      const stEmpty = GameData.calcPlayerStats(ch);
      delete ch.talents;
      const stUndefined = GameData.calcPlayerStats(ch);
      expect(stEmpty).toEqual(stUndefined);
    }

    // B. 특성 투자 전·후 실제 전투 엔진(평타·주력 스킬·물약 회복·보스 평타 및 보스 예고 장판 피해 감소) 비교
    const hBase = createTalentCombatHarness('knight', 34);
    const baseStats = { ...hBase.state.derivedStats };

    const hTal = createTalentCombatHarness('knight', 34);
    // 생존·보스 대응 트리 + 공격 트리 복합 투자 (총 15pt):
    // 강철 방벽 4pt(DEF +8, HP +88) -> 전장 응급술 4pt(물약 +20%, 이속 +6%) -> 불굴의 수호결의 3pt(보스피해 -12%, 장판 -15%, HP +105)
    // + 중검 단련 2pt(ATK +4, 명중 +1.2%p) + 파쇄 강타 2pt(스킬 +8%, 치명 +2%p)
    for (let i = 0; i < 4; i += 1) expect(hTal.combat.allocateTalent('knight_iron_bulwark').ok).toBe(true);
    for (let i = 0; i < 4; i += 1) expect(hTal.combat.allocateTalent('knight_field_ration').ok).toBe(true);
    for (let i = 0; i < 3; i += 1) expect(hTal.combat.allocateTalent('knight_aegis_resolve').ok).toBe(true);
    for (let i = 0; i < 2; i += 1) expect(hTal.combat.allocateTalent('knight_heavy_edge').ok).toBe(true);
    for (let i = 0; i < 2; i += 1) expect(hTal.combat.allocateTalent('knight_crushing_impact').ok).toBe(true);

    const talStats = hTal.state.derivedStats;
    expect(talStats.atk).toBe(baseStats.atk + 4);
    expect(talStats.def).toBe(baseStats.def + 8);
    expect(talStats.maxHp).toBe(baseStats.maxHp + 88 + 105);
    expect(talStats.crit).toBeCloseTo(baseStats.crit + 0.02, 5);
    expect(talStats.hitRate).toBeCloseTo(baseStats.hitRate + 0.012, 5);
    expect(talStats.moveSpeed).toBeCloseTo(baseStats.moveSpeed * 1.06, 5);

    // 1) 물약 회복량 증가 (+20%: 농축 물약 기본 healHp 180 -> 216 회복) 검증
    const baseConcHeal = GameData.CONSUMABLES.conc_potion.healHp;
    hBase.player.hp = 100;
    hTal.player.hp = 100;
    expect(hBase.combat.useConsumableItem('conc_potion', false)).toBe(true);
    expect(hTal.combat.useConsumableItem('conc_potion', false)).toBe(true);
    expect(hBase.player.hp - 100).toBe(baseConcHeal);
    expect(hTal.player.hp - 100).toBe(Math.round(baseConcHeal * 1.2));
    expect(calcPotionHealAmount(60, talStats.talentModifiers)).toBe(72);

    // 2) 주력 스킬(충격 스턴) 데미지 증가 검증 (고정 난수로 분산 통제)
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      const dummyBase = createMonsterState(GameData.MONSTERS.stone_golem, { x: 20.8, y: 20.0 }, 'golem_base');
      const dummyTal = createMonsterState(GameData.MONSTERS.stone_golem, { x: 20.8, y: 20.0 }, 'golem_tal');
      dummyBase.hp = 5000;
      dummyTal.hp = 5000;
      hBase.state.monsters.push(dummyBase);
      hTal.state.monsters.push(dummyTal);
      hBase.state.actorState.targetMonster = dummyBase;
      hTal.state.actorState.targetMonster = dummyTal;

      hBase.combat.usePrimarySkill();
      hTal.combat.usePrimarySkill();
      const skillDmgBase = 5000 - dummyBase.hp;
      const skillDmgTal = 5000 - dummyTal.hp;
      expect(skillDmgTal).toBeGreaterThan(skillDmgBase);

      // 3) 보스 평타 피격 감소(bossDamageReduction 12% + DEF +8) 및 보스 예고 장판 고정 피해 감소(12% + 15% = 27% 감소) 검증
      hBase.player.hp = hBase.state.derivedStats.maxHp;
      hTal.player.hp = hTal.state.derivedStats.maxHp;
      hBase.combat.applyDamageToPlayer(138, true);
      hTal.combat.applyDamageToPlayer(138, true);
      const bossMeleeLossBase = hBase.state.derivedStats.maxHp - hBase.player.hp;
      const bossMeleeLossTal = hTal.state.derivedStats.maxHp - hTal.player.hp;
      expect(bossMeleeLossTal).toBeLessThan(bossMeleeLossBase);

      const bossEntity = createMonsterState(GameData.MONSTERS.ember_tomb_lord, { x: 20.0, y: 20.0 }, 'boss_pat_dmg');
      const tgCircle = { shape: 'circle', x: 20.0, y: 20.0, radius: 3.0 };
      const patFixed = { id: 'fixed_slam', fixedDamage: 200 };
      const outBase = hBase.combat.executeBossPattern(bossEntity, patFixed, tgCircle);
      const outTal = hTal.combat.executeBossPattern(bossEntity, patFixed, tgCircle);
      expect(outBase).toMatchObject({ hit: true, damage: 200 });
      // 200 * (1 - (0.12 + 0.15)) = 200 * 0.73 = 146
      expect(outTal).toMatchObject({ hit: true, damage: 146 });
      expect(
        applyTalentDamageReduction(200, talStats.talentModifiers, { isBoss: true, isTelegraph: true })
      ).toBe(146);
    } finally {
      randSpy.mockRestore();
    }
  });

  it('4) resetTalents 실행 시 크로니아 차감·포인트 전액 환급·미투자/재화 부족 거절 및 최대 HP 감소 시 현재 HP 안전 클램핑 검증', () => {
    const h = createTalentCombatHarness('knight', 20); // Lv.20 -> earnedPoints = 9
    const { player, combat } = h;

    // 1) 미투자 상태에서 초기화 호출 시 재화 차감 없이 NO_TALENTS_ALLOCATED 거절
    const beforeCur = player.cur;
    expect(combat.resetTalents()).toMatchObject({
      ok: false,
      code: 'NO_TALENTS_ALLOCATED',
      cost: 0
    });
    expect(player.cur).toBe(beforeCur);

    // 2) 강철 방벽 5랭크(최대 HP +110, DEF +10) 투자 후 풀피 채움
    for (let i = 0; i < 5; i += 1) {
      expect(combat.allocateTalent('knight_iron_bulwark').ok).toBe(true);
    }
    const boostedMaxHp = h.state.derivedStats.maxHp;
    player.hp = boostedMaxHp;
    const expectedCost = calcTalentRespecCost(player);
    // 300 + 5 * 250 + 20 * 40 = 300 + 1250 + 800 = 2350
    expect(expectedCost).toBe(2350);

    // 3) 보유 크로니아가 비용보다 부족할 때 상태 변경 없이 INSUFFICIENT_CURRENCY 반환
    player.cur = expectedCost - 10;
    player.gold = player.cur;
    expect(combat.resetTalents()).toMatchObject({
      ok: false,
      code: 'INSUFFICIENT_CURRENCY',
      cost: expectedCost,
      balance: expectedCost - 10
    });
    expect(getAllocatedTalentPoints(player)).toBe(5);
    expect(player.hp).toBe(boostedMaxHp);

    // 4) 충분한 재화 보유 시 정상 차감, 특성 비움, 포인트 전액(9pt) 환급 및 현재 HP가 줄어든 newMaxHp로 안전 클램핑
    player.cur = 10000;
    player.gold = 10000;
    const resetRes = combat.resetTalents();
    expect(resetRes).toMatchObject({
      ok: true,
      code: 'OK',
      cost: 2350,
      remainingCurrency: 7650,
      refundedPoints: 5,
      allocatedPoints: 0,
      availablePoints: 9
    });
    expect(player.cur).toBe(7650);
    expect(player.gold).toBe(7650);
    expect(player.talents).toEqual({});
    expect(h.state.derivedStats.maxHp).toBe(boostedMaxHp - 110);
    expect(player.hp).toBe(boostedMaxHp - 110);
    expect(player.hp).toBeGreaterThanOrEqual(1);

    // 단독 순수 함수 resetTalents(mockPlayer) 호출 시에도 생존 캐릭터 최소 HP 1 및 사망(hp=0) 유지 확인
    const lowHpMock = {
      classId: 'knight',
      level: 10,
      hp: 5,
      maxHp: 350,
      cur: 5000,
      talents: { knight_iron_bulwark: 4 }
    };
    const lowRes = resetTalents(lowHpMock);
    expect(lowRes.ok).toBe(true);
    expect(lowHpMock.hp).toBe(5);
    expect(lowHpMock.hp).toBeGreaterThanOrEqual(1);

    const deadMock = {
      classId: 'knight',
      level: 10,
      hp: 0,
      maxHp: 350,
      cur: 5000,
      talents: { knight_iron_bulwark: 4 }
    };
    expect(resetTalents(deadMock).ok).toBe(true);
    expect(deadMock.hp).toBe(0);
  });

  it('5) 세이브/로드 직렬화 호환성(client_prefs.talents 왕복·구버전 세이브 폴백) 및 비정상/변조 특성 데이터 결정론적 정화 검증', () => {
    // 1) 정상 특성 투자 캐릭터의 StorageService 직렬화 -> 역직렬화 왕복 보존 확인
    const wiz = GameData.createNewCharacter('비전도사', 'wizard');
    wiz.level = 22; // earned = 10pt
    expect(allocateTalent(wiz, 'wizard_ember_focus').ok).toBe(true);
    expect(allocateTalent(wiz, 'wizard_ember_focus').ok).toBe(true);
    expect(allocateTalent(wiz, 'wizard_mana_ward').ok).toBe(true);
    expect(allocateTalent(wiz, 'wizard_mana_ward').ok).toBe(true);
    expect(allocateTalent(wiz, 'wizard_astral_surge').ok).toBe(true);
    expect(allocateTalent(wiz, 'wizard_astral_surge').ok).toBe(true);
    expect(allocateTalent(wiz, 'wizard_alchemical_distill').ok).toBe(true);
    expect(allocateTalent(wiz, 'wizard_alchemical_distill').ok).toBe(true);
    expect(allocateTalent(wiz, 'wizard_cataclysm_core').ok).toBe(true);

    const patch = StorageService.buildProgressPatch(wiz);
    // 서버 화이트리스트 최상위 키에 비인가 키(talents 등)가 노출되지 않고 client_prefs 내부에만 직렬화되어야 함
    expect(patch.talents).toBeUndefined();
    expect(patch.client_prefs.talents).toEqual({
      wizard_ember_focus: 2,
      wizard_mana_ward: 2,
      wizard_astral_surge: 2,
      wizard_alchemical_distill: 2,
      wizard_cataclysm_core: 1
    });

    const hydrated = StorageService.hydrateCharacter({
      character: {
        id: 'char_wiz_1',
        name: '비전도사',
        class_id: 'wizard',
        level: 22,
        exp: 800,
        cur: 12000,
        last_map: 'whisper_isle',
        client_prefs: patch.client_prefs
      },
      items: []
    });
    expect(hydrated.talents).toEqual(patch.client_prefs.talents);

    // 2) 구버전 세이브(client_prefs에 talents 필드가 아예 없는 세이브) 로드 시 빈 객체 {}로 안전 폴백
    const legacyHydrated = StorageService.hydrateCharacter({
      character: {
        id: 'char_old_1',
        name: '구버전전사',
        class_id: 'knight',
        level: 15,
        exp: 300,
        cur: 4000,
        client_prefs: {}
      },
      items: []
    });
    expect(legacyHydrated.talents).toEqual({});

    // 3) 비정상/변조 세이브 데이터(타 직업 ID, 미존재 ID, 음수/NaN, maxRank 초과, 레벨 획득 상한 초과, 선행 조건 미충족 Tier 3) 정화 확인
    const corrupted = {
      classId: 'dark',
      level: 10, // earned = 4pt
      talents: {
        ghost_unknown_node: 5, // 미존재 ID -> 제거
        knight_heavy_edge: 3, // 타 직업 ID -> 제거
        dark_eclipse_execution: 3, // 선행 미충족 Tier 3 -> 제거
        dark_twin_fang: 99, // maxRank=5 이지만 Lv.10 획득 상한이 4pt이므로 4로 클램프
        dark_shadow_skin: 3, // 남은 포인트 0pt -> 제거
        dark_night_reflex: -2 // 음수 -> 제거
      }
    };
    const sanitizedA = sanitizePlayerTalents(corrupted);
    const sanitizedB = sanitizePlayerTalents(corrupted);
    expect(sanitizedA).toEqual(sanitizedB);
    expect(sanitizedA).toEqual({ dark_twin_fang: 4 });

    // startSession 진입 시에도 오염된 특성 데이터가 즉시 정화되어 크래시 없이 스탯이 계산되어야 함
    const h = createTalentCombatHarness('dark', 10);
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
    const dirtyChar = {
      ...GameData.createNewCharacter('정화암살자', 'dark'),
      level: 10,
      talents: corrupted.talents
    };
    h.loop.startSession('1234', dirtyChar.nickname, '1111', dirtyChar);
    h.loop.stopLoop();
    expect(h.state.player.talents).toEqual({ dark_twin_fang: 4 });
    expect(h.loop.getState().talents).toMatchObject({
      classId: 'dark',
      earnedPoints: 4,
      allocatedPoints: 4,
      availablePoints: 0
    });
    vi.restoreAllMocks();
  });

  it('6) 결정론(runA === runB) 및 validateTalentsDoc 불량 스키마(상한 미달·알 수 없는 효과 키·선행 티어 역전) 검출 검증', () => {
    const runBuildSequence = () => {
      const elf = GameData.createNewCharacter('결정론엘프', 'elf');
      elf.level = 36;
      elf.cur = 20000;
      elf.gold = 20000;
      const steps = [
        'elf_wind_archery',
        'elf_wind_archery',
        'elf_forest_vitality',
        'elf_forest_vitality',
        'elf_rapid_volley',
        'elf_rapid_volley',
        'elf_sylvan_stride',
        'elf_sylvan_stride',
        'elf_starlight_piercer',
        'elf_mist_ward'
      ];
      const trace = steps.map((id) => {
        const r = allocateTalent(elf, id);
        return { ok: r.ok, id, rank: r.newRank, avail: r.availablePoints };
      });
      const statsSnap = GameData.calcPlayerStats(elf);
      const treeView = getTalentTreeState(elf);
      const resetSnap = resetTalents(elf);
      return { trace, statsSnap, treeView, resetSnap, finalCur: elf.cur };
    };

    expect(runBuildSequence()).toEqual(runBuildSequence());

    // 불량 특성 JSON 문서 검증 시 크래시 없이 정확한 에러 리포트 반환 확인
    const badDoc = {
      schemaVersion: 1,
      maxTalentPoints: 15,
      trees: [
        {
          classId: 'knight',
          name: '불량 트리',
          nodes: [
            {
              id: 'bad_t1',
              name: '부족한노드1',
              tier: 1,
              branch: 'offense',
              maxRank: 2,
              requiredTreePoints: 0,
              effectsPerRank: { invalidStatKey: 5 },
              desc: '잘못된 키'
            },
            {
              id: 'bad_t2',
              name: '역전선행',
              tier: 2,
              branch: 'survival',
              maxRank: 2,
              requiredTreePoints: 2,
              requiresTalentId: 'bad_t3',
              effectsPerRank: { bonusHp: 10 },
              desc: '상위 티어를 선행으로 참조'
            },
            {
              id: 'bad_t3',
              name: '부족한노드3',
              tier: 3,
              branch: 'offense',
              maxRank: 2,
              requiredTreePoints: 4,
              effectsPerRank: { bonusAtk: 3 },
              desc: '총 maxRank 합계 부족'
            },
            {
              id: 'bad_t4',
              name: '노드4',
              tier: 1,
              branch: 'survival',
              maxRank: 2,
              requiredTreePoints: 0,
              effectsPerRank: { bonusDef: 1 },
              desc: '보조 노드 4'
            },
            {
              id: 'bad_t5',
              name: '노드5',
              tier: 2,
              branch: 'offense',
              maxRank: 2,
              requiredTreePoints: 2,
              effectsPerRank: { bonusAtk: 1 },
              desc: '보조 노드 5'
            },
            {
              id: 'bad_t6',
              name: '노드6',
              tier: 3,
              branch: 'survival',
              maxRank: 2,
              requiredTreePoints: 4,
              effectsPerRank: { bonusHp: 10 },
              desc: '보조 노드 6 (총합 12 <= 15)'
            }
          ]
        }
      ]
    };
    const badRes = validateTalentsDoc(badDoc, { logger: null, strict: true });
    expect(badRes.ok).toBe(false);
    expect(badRes.valid).toEqual([]);
    expect(badRes.errors.length).toBeGreaterThanOrEqual(3);
  });
});
