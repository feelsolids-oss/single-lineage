import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_ENHANCE_LEVEL,
  ENHANCE_TIERS,
  ENHANCE_RULES,
  DEFAULT_ENHANCE_CATALYST_OPTIONS,
  getEnchantTier,
  getEnchantTierMeta,
  getEnchantChance,
  getEnchantBonus,
  calcEnchantPowerScore,
  calcPowerScore,
  evaluateEnchantCatalyst,
  rollEnchantStep,
  calcExpectedEnchantCost,
  calcExpectedEnchantScrolls
} from '../../src/core/rules.js';
import {
  EXPECTED_MAX_ENHANCE,
  validateEnhanceRules,
  validateItemsDoc
} from '../../src/data/schema.js';
import { DEFAULT_CONTENT_DOCS, loadAllContent } from '../../src/data/loader.js';
import { GameData } from '../../src/data/gameData.js';
import { GameEngine } from '../../src/core/gameEngine.js';
import { validateContentDir } from '../../scripts/validate-content.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[P-G1-1] 강화 3구간(안전/도박/질주 +10~+30) 코어 개편 · 기대 주문서 · 귀속 촉매 옵션', () => {
  it('1) items.json 레지스트리 103개(장비 65종 + 스택형 소모품·재료·각인서·귀속 촉매·동행·가속/전술형상·골편/도약서/감정주문서 38종) 계약을 보존하고 장비 전수 maxEnhance === 30 및 3구간 스키마 검증을 통과해야 한다', () => {
    const content = loadAllContent(DEFAULT_CONTENT_DOCS, { logger: null });
    expect(content.errors).toEqual([]);
    expect(content.registry.count('items')).toBe(103);
    expect(MAX_ENHANCE_LEVEL).toBe(30);
    expect(EXPECTED_MAX_ENHANCE).toBe(30);

    const allItems = content.registry.getAll('items');
    const equipItems = allItems.filter((it) => it.stackable === false);
    const stackableItems = allItems.filter((it) => it.stackable === true);
    expect(equipItems).toHaveLength(65);
    expect(stackableItems).toHaveLength(38);

    for (const eq of equipItems) {
      expect(eq.maxEnhance).toBe(30);
    }
    for (const st of stackableItems) {
      expect(st.maxEnhance).toBeUndefined();
    }

    const cliCheck = validateContentDir(path.join(REPO_ROOT, 'data'));
    expect(cliCheck.ok).toBe(true);
    expect(cliCheck.counts.items).toBe(103);

    // 잘못된 확률 범위(p <= 0 또는 p > 1), 3구간 단절, 장비 maxEnhance !== 30 검출 확인
    const brokenProbRules = structuredClone(DEFAULT_CONTENT_DOCS.items.enhanceRules);
    brokenProbRules.rates.weapon['15'] = 0;
    brokenProbRules.rates.armor['20'] = 1.2;
    const probRes = validateEnhanceRules(brokenProbRules, { logger: null });
    expect(probRes.ok).toBe(false);
    expect(probRes.errors.map((e) => e.field)).toEqual(
      expect.arrayContaining(['rates.weapon.15', 'rates.armor.20'])
    );

    const brokenTierRules = structuredClone(DEFAULT_CONTENT_DOCS.items.enhanceRules);
    brokenTierRules.tiers.sprint.commonRange = [11, 30];
    const tierRes = validateEnhanceRules(brokenTierRules, { logger: null });
    expect(tierRes.ok).toBe(false);
    expect(tierRes.errors.some((e) => e.field === 'tiers.sprint.commonRange')).toBe(true);

    const brokenItemDoc = structuredClone(DEFAULT_CONTENT_DOCS.items);
    const targetWp = brokenItemDoc.items.find((it) => it.id === 'wp_knight_1');
    targetWp.maxEnhance = 12;
    const docRes = validateItemsDoc(brokenItemDoc, {
      logger: null,
      strict: true,
      requireEnhanceRules: true
    });
    expect(docRes.ok).toBe(false);
    expect(docRes.errors.some((e) => e.id === 'wp_knight_1' && e.field === 'maxEnhance')).toBe(true);
  });

  it('2) 3구간 결정론적 판정: 안전(100%) / 도박(+7~+9 무기·+5~+9 방어구 증발) / 질주(+10~+30 실패 시 장비·단계 보존)', () => {
    // 무기 구간 경계 확인: lv 0..5 -> safe(+1..+6), lv 6..8 -> gamble(+7..+9), lv 9..29 -> sprint(+10..+30), lv 30 -> max
    for (let lv = 0; lv <= 5; lv += 1) {
      expect(getEnchantTier('weapon', lv)).toBe(ENHANCE_TIERS.SAFE);
      const r = rollEnchantStep('weapon', lv, false, () => 0.9999);
      expect(r.success).toBe(true);
      expect(r.destroyed).toBe(false);
      expect(r.nextEnchant).toBe(lv + 1);
    }
    for (let lv = 6; lv <= 8; lv += 1) {
      const meta = getEnchantTierMeta('weapon', lv);
      expect(meta.tier).toBe(ENHANCE_TIERS.GAMBLE);
      expect(meta.onFail).toBe('destroy');
      const failRoll = rollEnchantStep('weapon', lv, false, () => 0.9999);
      expect(failRoll.success).toBe(false);
      expect(failRoll.destroyed).toBe(true);
      expect(failRoll.nextEnchant).toBe(0);
    }

    // 방어구 구간 경계 확인: lv 0..3 -> safe(+1..+4), lv 4..8 -> gamble(+5..+9)
    for (let lv = 0; lv <= 3; lv += 1) {
      expect(getEnchantTier('armor', lv)).toBe(ENHANCE_TIERS.SAFE);
    }
    for (let lv = 4; lv <= 8; lv += 1) {
      expect(getEnchantTier('armor', lv)).toBe(ENHANCE_TIERS.GAMBLE);
      const failRoll = rollEnchantStep('armor', lv, false, () => 0.9999);
      expect(failRoll.success).toBe(false);
      expect(failRoll.destroyed).toBe(true);
      expect(failRoll.nextEnchant).toBe(0);
    }

    // 질주 구간(sprint): 무기·방어구 공통 +10~+30 시도 (currentEnchant = 9..29) -> 실패 시 파괴/하락 없음!
    for (const cat of ['weapon', 'armor']) {
      for (let lv = 9; lv <= 29; lv += 1) {
        const meta = getEnchantTierMeta(cat, lv);
        expect(meta.tier).toBe(ENHANCE_TIERS.SPRINT);
        expect(meta.onFail).toBe('keep');

        const failRoll = rollEnchantStep(cat, lv, false, () => 0.9999);
        expect(failRoll.canAttempt).toBe(true);
        expect(failRoll.success).toBe(false);
        expect(failRoll.destroyed).toBe(false);
        expect(failRoll.step).toBe(0);
        expect(failRoll.nextEnchant).toBe(lv);

        const okRoll = rollEnchantStep(cat, lv, false, () => 0.0);
        expect(okRoll.success).toBe(true);
        expect(okRoll.destroyed).toBe(false);
        expect(okRoll.nextEnchant).toBe(lv + 1);
      }
      expect(getEnchantTier(cat, 30)).toBe(ENHANCE_TIERS.MAX);
    }
  });

  it('3) 런타임 performEnchant 실행 시 도박(+7~+9) 실패는 장비를 증발시키고 질주(+10~+30) 실패는 장비·강화 단계를 보존하고 주문서·수수료만 소모해야 한다', () => {
    const hero = GameData.createNewCharacter('질주검증기사', 'knight');
    hero.cur = 5000000;
    hero.gold = 5000000;
    hero.consumables.weapon_scroll = 50;
    GameEngine.startSession('1234', hero.nickname, '1111', hero);

    const st = GameEngine.getState();
    const bagWeapon = GameData.instantiateEquip('wp_knight_2', 7);
    st.player.bagEquips = [bagWeapon];

    // 1. 도박 구간(+7 -> +8 시도) 실패 시 장비 증발 (무촉매 옵션 인자 명시 호환 검증)
    const curBeforeGamble = st.player.cur;
    const scrollsBeforeGamble = st.player.consumables.weapon_scroll;
    const gambleFail = GameEngine.performEnchant('weapon_scroll', bagWeapon.uid, () => 0.99, {
      useCatalyst: false
    });
    expect(gambleFail.ok).toBe(true);
    expect(gambleFail.result).toBe('vaporized');
    expect(gambleFail.destroyed).toBe(true);
    expect(st.player.bagEquips.find((e) => e.uid === bagWeapon.uid)).toBeUndefined();
    expect(st.player.consumables.weapon_scroll).toBe(scrollsBeforeGamble - 1);
    expect(st.player.cur).toBe(curBeforeGamble - gambleFail.fee);

    // 2. 질주 구간(+9 -> +10 시도 및 +19 -> +20 시도) 실패 시 장비·강화 수치 그대로 보존
    const eqWeapon = st.player.equipment.weapon;
    eqWeapon.enchant = 9;
    eqWeapon.enhance = 9;

    const curBeforeSprint9 = st.player.cur;
    const scrollsBeforeSprint9 = st.player.consumables.weapon_scroll;
    const sprintFail9 = GameEngine.performEnchant('weapon_scroll', eqWeapon.uid, () => 0.99, {
      useCatalyst: false
    });
    expect(sprintFail9.ok).toBe(true);
    expect(sprintFail9.result).toBe('kept');
    expect(sprintFail9.tier).toBe('sprint');
    expect(sprintFail9.destroyed).toBe(false);
    expect(st.player.equipment.weapon).toBe(eqWeapon);
    expect(eqWeapon.enchant).toBe(9);
    expect(eqWeapon.enhance).toBe(9);
    expect(st.player.consumables.weapon_scroll).toBe(scrollsBeforeSprint9 - 1);
    expect(st.player.cur).toBe(curBeforeSprint9 - sprintFail9.fee);

    eqWeapon.enchant = 19;
    eqWeapon.enhance = 19;
    const sprintFail19 = GameEngine.performEnchant('weapon_scroll', eqWeapon.uid, () => 0.99, {
      useCatalyst: false
    });
    expect(sprintFail19.ok).toBe(true);
    expect(sprintFail19.result).toBe('kept');
    expect(eqWeapon.enchant).toBe(19);

    // 3. 질주 구간(+19 -> +20 시도) 성공 시 +20 상승, +30 도달 시 MAX_ENHANCE_REACHED 차단
    const sprintOk20 = GameEngine.performEnchant('weapon_scroll', eqWeapon.uid, () => 0.01, {
      useCatalyst: false
    });
    expect(sprintOk20.ok).toBe(true);
    expect(sprintOk20.result).toBe('success');
    expect(eqWeapon.enchant).toBe(20);

    eqWeapon.enchant = 30;
    eqWeapon.enhance = 30;
    const capBlocked = GameEngine.performEnchant('weapon_scroll', eqWeapon.uid, () => 0.0);
    expect(capBlocked.ok).toBe(false);
    expect(capBlocked.code).toBe('MAX_ENHANCE_REACHED');
    expect(capBlocked.maxEnhance).toBe(30);
  });

  it('4) 마르코프 누적 기대 강화 주문서 산출: 무기·방어구 모두 +20 도달 약 309장(±5%), +30 도달 약 883장(±5%) 계약을 충족해야 한다', () => {
    const target20 = 309;
    const target30 = 883;
    const min20 = target20 * 0.95; // 293.55
    const max20 = target20 * 1.05; // 324.45
    const min30 = target30 * 0.95; // 838.85
    const max30 = target30 * 1.05; // 927.15

    for (const cat of ['weapon', 'armor']) {
      const cost9 = calcExpectedEnchantCost(cat, 9, { useCatalyst: false });
      const cost15 = calcExpectedEnchantCost(cat, 15, { useCatalyst: false });
      const cost20 = calcExpectedEnchantCost(cat, 20, { useCatalyst: false });
      const cost30 = calcExpectedEnchantCost(cat, 30, { useCatalyst: false });

      expect(calcExpectedEnchantScrolls(cat, 20, { useCatalyst: false })).toBe(cost20.expectedScrolls);
      expect(calcExpectedEnchantScrolls(cat, 30, { useCatalyst: false })).toBe(cost30.expectedScrolls);

      expect(cost20.expectedScrolls).toBeGreaterThanOrEqual(min20);
      expect(cost20.expectedScrolls).toBeLessThanOrEqual(max20);
      expect(cost30.expectedScrolls).toBeGreaterThanOrEqual(min30);
      expect(cost30.expectedScrolls).toBeLessThanOrEqual(max30);

      // 누적 기대 주문서는 단조 증가하며, 질주 구간(+10~+30)에서는 추가 장비 파괴 기대값이 0이어야 함
      expect(cost9.expectedScrolls).toBeLessThan(cost15.expectedScrolls);
      expect(cost15.expectedScrolls).toBeLessThan(cost20.expectedScrolls);
      expect(cost20.expectedScrolls).toBeLessThan(cost30.expectedScrolls);
      expect(cost30.expectedDestroyedItems).toBeCloseTo(cost9.expectedDestroyedItems, 6);
      expect(cost30.expectedCatalysts).toBe(0);

      const defaultActiveCost30 = calcExpectedEnchantCost(cat, 30);
      expect(defaultActiveCost30.useCatalyst).toBe(true);
      expect(defaultActiveCost30.expectedScrolls).toBe(cost30.expectedScrolls);
      expect(defaultActiveCost30.expectedCatalysts).toBeGreaterThan(700);
    }
  });

  it('5) [Phase C1-B] 귀속 촉매 기본 활성화(enabled: true, bound_abyss_crystal, requireCatalystFrom: 7), 무촉매 옵션 호환 및 촉매 부족 시 강화 거부가 정확히 동작해야 한다', () => {
    // Phase C1-B 런타임 기본값은 enabled: true, 기준 단계 7, 아이템 bound_abyss_crystal
    expect(ENHANCE_RULES.catalyst.enabled).toBe(true);
    expect(ENHANCE_RULES.catalyst.requireCatalystFrom).toBe(7);
    expect(ENHANCE_RULES.catalyst.catalystItemId).toBe('bound_abyss_crystal');
    expect(DEFAULT_ENHANCE_CATALYST_OPTIONS.enabled).toBe(true);
    expect(DEFAULT_ENHANCE_CATALYST_OPTIONS.requireCatalystFrom).toBe(7);
    expect(DEFAULT_ENHANCE_CATALYST_OPTIONS.catalystItemId).toBe('bound_abyss_crystal');

    // 명시적 무촉매(useCatalyst: false) 호환성: +7 이상 시도도 촉매 재고 0개로 항상 허용
    expect(
      evaluateEnchantCatalyst({ currentEnchant: 6, useCatalyst: false, catalystStock: 0 })
    ).toMatchObject({
      allowed: true,
      enabled: false,
      catalystRequired: false,
      requiredQty: 0
    });
    expect(
      evaluateEnchantCatalyst({ currentEnchant: 29, useCatalyst: false, catalystStock: 0 })
    ).toMatchObject({
      allowed: true,
      enabled: false,
      catalystRequired: false,
      requiredQty: 0
    });

    // 기본 활성 상태(옵션 생략 -> enabled: true): +1~+6 시도(currentEnchant 0..5)는 촉매 불필요, +7 이상 시도(currentEnchant >= 6)는 결속의 심연 결정 1개 필수
    for (let lv = 0; lv <= 5; lv += 1) {
      const ev = evaluateEnchantCatalyst({
        currentEnchant: lv,
        catalystStock: 0
      });
      expect(ev.allowed).toBe(true);
      expect(ev.catalystRequired).toBe(false);
      expect(ev.requiredQty).toBe(0);
    }

    const blocked7 = evaluateEnchantCatalyst({
      currentEnchant: 6,
      catalystStock: 0
    });
    expect(blocked7).toMatchObject({
      allowed: false,
      code: 'MISSING_CATALYST',
      enabled: true,
      catalystRequired: true,
      targetEnchant: 7,
      requiredQty: 1,
      catalystItemId: 'bound_abyss_crystal'
    });

    // rollEnchantStep & 기본 performEnchant(옵션 인자 생략) 연동 검증
    const blockedRoll = rollEnchantStep('weapon', 6, false, () => 0.1, 30, {
      catalystStock: 0
    });
    expect(blockedRoll.canAttempt).toBe(false);
    expect(blockedRoll.reason).toBe('MISSING_CATALYST');
    expect(blockedRoll.catalystItemId).toBe('bound_abyss_crystal');

    const hero = GameData.createNewCharacter('촉매검증기사', 'knight');
    hero.cur = 2000000;
    hero.gold = 2000000;
    hero.consumables.weapon_scroll = 20;
    hero.consumables.bound_abyss_crystal = 0;
    GameEngine.startSession('1234', hero.nickname, '1111', hero);

    const st = GameEngine.getState();
    const wp = st.player.equipment.weapon;
    wp.enchant = 5;
    wp.enhance = 5;

    // 기본 활성 상태여도 +5 -> +6 시도(target +6)는 촉매 0개로 성공
    const safe6 = GameEngine.performEnchant('weapon_scroll', wp.uid, () => 0.5);
    expect(safe6.ok).toBe(true);
    expect(safe6.catalystUsed).toBe(0);
    expect(wp.enchant).toBe(6);

    // 기본 활성 상태에서 +6 -> +7 시도(target +7) 시 결속의 심연 결정 0개면 주문서/크로니아 차감 없이 거부
    const scrollsBefore = st.player.consumables.weapon_scroll;
    const curBefore = st.player.cur;
    const noCat = GameEngine.performEnchant('weapon_scroll', wp.uid, () => 0.01);
    expect(noCat.ok).toBe(false);
    expect(noCat.code).toBe('NO_CATALYST');
    expect(noCat.catalystItemId).toBe('bound_abyss_crystal');
    expect(st.player.consumables.weapon_scroll).toBe(scrollsBefore);
    expect(st.player.cur).toBe(curBefore);

    // 결속의 심연 결정 2개 지급 후 +7 성공 시 1개 소모, 이후 질주 구간(+12 -> +13) 실패 시에도 1개 소모·장비 유지
    st.player.consumables.bound_abyss_crystal = 2;
    const ok7 = GameEngine.performEnchant('weapon_scroll', wp.uid, () => 0.01);
    expect(ok7.ok).toBe(true);
    expect(ok7.catalystUsed).toBe(1);
    expect(wp.enchant).toBe(7);
    expect(st.player.consumables.bound_abyss_crystal).toBe(1);

    wp.enchant = 12;
    wp.enhance = 12;
    const sprintFailWithCat = GameEngine.performEnchant('weapon_scroll', wp.uid, () => 0.99);
    expect(sprintFailWithCat.ok).toBe(true);
    expect(sprintFailWithCat.result).toBe('kept');
    expect(sprintFailWithCat.catalystUsed).toBe(1);
    expect(wp.enchant).toBe(12);
    expect(st.player.consumables.bound_abyss_crystal).toBe(0);

    // 기대 비용 함수도 기본 호출 시 기대 촉매 소모량을 양수로 산출
    const catCost30 = calcExpectedEnchantCost('weapon', 30);
    expect(catCost30.expectedCatalysts).toBeGreaterThan(700);
  });

  it('6) +10~+30 스탯 성장치·전투력(power_score) 수식 및 0016 마이그레이션 +30 제약 정합성이 일치해야 한다', () => {
    for (let lv = 1; lv <= 30; lv += 1) {
      const prevW = getEnchantBonus({ equipCategory: 'weapon', enchant: lv - 1 });
      const curW = getEnchantBonus({ equipCategory: 'weapon', enchant: lv });
      expect(curW.atk).toBeGreaterThan(prevW.atk);

      const prevA = getEnchantBonus({ equipCategory: 'armor', enchant: lv - 1 });
      const curA = getEnchantBonus({ equipCategory: 'armor', enchant: lv });
      expect(curA.def).toBeGreaterThan(prevA.def);
      expect(curA.hp).toBeGreaterThan(prevA.hp);

      expect(calcEnchantPowerScore(lv)).toBe(lv * 45);
    }

    // 서버 V8 기준 전투력(Lv.40 + 장착 강화 합 38 -> 6510) 및 전 부위 +30(합 120 -> 10200) 정합
    expect(
      calcPowerScore({
        level: 40,
        equipment: {
          weapon: { enchant: 12 },
          helm: { enchant: 9 },
          armor: { enchant: 9 },
          sub: { enchant: 8 }
        }
      })
    ).toBe(6510);

    expect(
      calcPowerScore({
        level: 40,
        equipment: {
          weapon: { enchant: 30 },
          helm: { enchant: 30 },
          armor: { enchant: 30 },
          sub: { enchant: 30 }
        }
      })
    ).toBe(40 * 120 + 120 * 45);

    const sql0016 = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/migrations/0016_enhance_cap_30.sql'),
      'utf8'
    );
    expect(sql0016).toContain('check (enhance between 0 and 30)');
    expect(sql0016).toContain('v_item_enhance > 30');
    expect(sql0016).toContain("'schema_version', '0016_enhance_cap_30'");
  });
});
