// @vitest-environment node
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_WORLD_PHASE_ID,
  NIGHT_UNDEAD_FRENZY_ANNOUNCEMENT,
  computeNightUndeadFrenzy,
  formatWorldClockHudBadge,
  createFixedWorldClock
} from '../../src/core/worldClock.js';
import {
  HOLY_WATER_UNDEAD_BONUS,
  HOLY_WATER_NIGHT_FRENZY_BONUS,
  HOLY_WATER_NIGHT_FRENZY_DAMAGE_REDUCTION,
  ABYSSAL_BONE_SHARD_ID,
  ARCANE_LEAP_SCROLL_ID,
  computeTagAffinityMultiplier,
  calcCombatDamageWithAffinity,
  resolveHolyWaterNightFrenzyMitigation,
  applyHolyWaterNightFrenzyMitigation,
  applyNightFrenzyKillRewards,
  resolveEffectiveSafeEnhance,
  getEnchantTier,
  getEnchantChance,
  rollEnchantStep,
  ENHANCE_TIERS
} from '../../src/core/rules.js';
import { listCraftRecipes, evaluateCraftRecipe } from '../../src/core/crafting.js';
import { resolveItemSources } from '../../src/core/itemSources.js';
import { getMonsterMetrics } from '../../src/ai/behaviors/melee.js';
import { createMonsterState, updateMonsterAI, MONSTER_STATES } from '../../src/ai/monsterAI.js';
import {
  buildEnhanceAttemptViewModel,
  formatVolatileWarningBadgeText,
  formatLeapScrollToggleLabel
} from '../../src/ui/enhanceView.js';
import { getUiIcon } from '../../src/gfx/uiAtlas.js';
import { GameData } from '../../src/data/gameData.js';
import { GameEngine } from '../../src/core/gameEngine.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function parseSqlCraftRecipes(sqlText) {
  const fnStart = sqlText.indexOf('create or replace function public.api_craft_item');
  expect(fnStart).toBeGreaterThanOrEqual(0);
  const fnBody = sqlText.slice(fnStart, sqlText.indexOf('$$;', fnStart));
  const caseStart = fnBody.indexOf('case v_recipe_id');
  const caseEnd = fnBody.indexOf('end case;', caseStart);
  const caseBlock = fnBody.slice(caseStart, caseEnd);

  const branchRegex =
    /when\s+'([a-z0-9_]+)'\s+then\s+v_result_item_id\s*:=\s*'([a-z0-9_]+)';\s+v_unit_result_qty\s*:=\s*(\d+);\s+v_unit_cronia_cost\s*:=\s*(\d+);\s+v_stackable\s*:=\s*(true|false);\s+v_equip_slot\s*:=\s*(null|'[a-z0-9_]+');\s+v_materials\s*:=\s*'([^']+)'::jsonb;/g;

  const parsed = new Map();
  let match;
  while ((match = branchRegex.exec(caseBlock)) !== null) {
    const [, recipeId, resultItemId, resultQtyStr, croniaCostStr, stackableStr, , materialsJson] =
      match;
    const rawMats = JSON.parse(materialsJson);
    parsed.set(recipeId, {
      id: recipeId,
      resultItemId,
      resultQty: Number(resultQtyStr),
      croniaCost: Number(croniaCostStr),
      stackable: stackableStr === 'true',
      materials: rawMats.map((m) => ({
        itemId: m.item_id,
        qty: Number(m.qty)
      }))
    });
  }
  return parsed;
}

describe('[Phase C11] 패킷 0건 야간 언데드 폭주 · 불안정 고대 골각 무구 6종 · 비전 도약 강화 서(+2)', () => {
  it('1) 시뮬레이터 기본값 보호(day) & 야간 언데드 폭주: worldPhase 생략 시 변화 0%, night 시 undead만 일반/보스 차등 폭주 및 처치 보상 +15% 적용', async () => {
    expect(DEFAULT_WORLD_PHASE_ID).toBe('day');
    expect(formatWorldClockHudBadge('day')).toBe('낮');
    expect(formatWorldClockHudBadge('dusk')).toBe('황혼');
    expect(formatWorldClockHudBadge('night')).toBe('밤 · 폭주');
    expect(formatWorldClockHudBadge('dawn')).toBe('새벽');

    const regularUndead = GameData.MONSTERS.crypt_pike_skeleton;
    const bossUndead = GameData.MONSTERS.ossuary_warden_morga;
    const beastMob = GameData.MONSTERS.wolf_kin;
    const constructMob = GameData.MONSTERS.stone_golem;

    // 1. worldPhase 미지정('day') -> 스탯·보상 변화 0% (sim-balance.mjs 시간 독립성 보장)
    const defaultFrenzy = computeNightUndeadFrenzy({ monster: regularUndead });
    expect(defaultFrenzy).toMatchObject({
      isFrenzied: false,
      aggroRangeBonusTiles: 0,
      speedMult: 1.0,
      attackSpeedMult: 1.0,
      atkMult: 1.0,
      expMult: 1.0,
      curMult: 1.0,
      dropWeightMult: 1.0
    });
    const dayReward = applyNightFrenzyKillRewards({
      exp: regularUndead.exp,
      cur: 400,
      monster: regularUndead
    });
    expect(dayReward).toMatchObject({
      isFrenzied: false,
      exp: regularUndead.exp,
      cur: 400,
      expMult: 1,
      curMult: 1
    });

    // 2. 밤(night) 일반 언데드: 선공 반경 +1.8, 이속 1.12x, 공속 1.10x, 공격력 1.08x, 보상 +15%(1.15x), 드롭 1.20x
    const nightReg = computeNightUndeadFrenzy({
      monster: regularUndead,
      worldPhase: 'night'
    });
    expect(nightReg).toEqual({
      isFrenzied: true,
      isBoss: false,
      aggroRangeBonusTiles: 1.8,
      speedMult: 1.12,
      attackSpeedMult: 1.10,
      atkMult: 1.08,
      expMult: 1.15,
      curMult: 1.15,
      dropWeightMult: 1.20
    });

    const mobInst = createMonsterState(regularUndead, { x: 10, y: 10 }, 'c11_pike');
    const dayMetrics = getMonsterMetrics(mobInst);
    const nightMetrics = getMonsterMetrics(mobInst, { worldPhase: 'night', inSafeZone: false });
    expect(nightMetrics.aggroRange).toBeCloseTo(dayMetrics.aggroRange + 1.8, 4);
    expect(nightMetrics.speed).toBeCloseTo(dayMetrics.speed * 1.12, 3);
    expect(nightMetrics.attackInterval).toBeCloseTo(dayMetrics.attackInterval / 1.1, 3);
    expect(nightMetrics.atk).toBe(Math.round(regularUndead.atk * 1.08));

    // 선공 반경 +1.8 타일 실전 AI 전이 확인
    const probeDist = dayMetrics.aggroRange + 1.4;
    const mobAtDay = createMonsterState(regularUndead, { x: 10, y: 10 }, 'c11_day');
    updateMonsterAI(mobAtDay, { target: { x: 10 + probeDist, y: 10, hp: 500 } }, 0.1);
    expect(mobAtDay.aiState).toBe(MONSTER_STATES.IDLE);

    const mobAtNight = createMonsterState(regularUndead, { x: 10, y: 10 }, 'c11_night');
    updateMonsterAI(
      mobAtNight,
      { target: { x: 10 + probeDist, y: 10, hp: 500 }, worldPhase: 'night', inSafeZone: false },
      0.1
    );
    expect(mobAtNight.aiState).toBe(MONSTER_STATES.CHASE);

    // 3. 밤(night) 보스 언데드: 장판 공정성 유지(이속·공속 1.0x, 어그로 +0), 공격력 1.04x, 보상 +15%(1.15x)
    const nightBoss = computeNightUndeadFrenzy({
      monster: bossUndead,
      worldPhase: 'night'
    });
    expect(nightBoss).toEqual({
      isFrenzied: true,
      isBoss: true,
      aggroRangeBonusTiles: 0,
      speedMult: 1.0,
      attackSpeedMult: 1.0,
      atkMult: 1.04,
      expMult: 1.15,
      curMult: 1.15,
      dropWeightMult: 1.0
    });
    const bossReward = applyNightFrenzyKillRewards({
      exp: bossUndead.exp,
      cur: 20000,
      monster: bossUndead,
      worldPhase: 'night'
    });
    expect(bossReward.exp).toBe(Math.round(bossUndead.exp * 1.15));
    expect(bossReward.cur).toBe(Math.round(20000 * 1.15));

    // 4. 비언데드(야수·구조체) 및 안전지대는 밤에도 변화 0%
    for (const nonUndead of [beastMob, constructMob]) {
      const res = computeNightUndeadFrenzy({ monster: nonUndead, worldPhase: 'night' });
      expect(res.isFrenzied).toBe(false);
      expect(res.atkMult).toBe(1.0);
      expect(res.expMult).toBe(1.0);
    }
    expect(
      computeNightUndeadFrenzy({
        monster: regularUndead,
        worldPhase: 'night',
        inSafeZone: true
      }).isFrenzied
    ).toBe(false);

    // 5. 밤 진입 순간 통합 월드 알림 1회 출력 확인
    const logs = [];
    GameEngine.setCallbacks({
      onLog: (msg, cat) => logs.push({ msg, cat })
    });
    GameEngine.setWorldClockOverride(createFixedWorldClock('dusk', 0.9));
    const hero = GameData.createNewCharacter('야간폭주검증', 'knight');
    GameEngine.startSession('1234', hero.nickname, '1111', hero);
    logs.length = 0;

    GameEngine.setWorldClockOverride(createFixedWorldClock('night', 0.1));
    GameEngine.setWorldClockOverride(createFixedWorldClock('night', 0.5));
    const frenzyLogs = logs.filter((l) => l.msg === NIGHT_UNDEAD_FRENZY_ANNOUNCEMENT);
    expect(frenzyLogs).toHaveLength(1);
    await GameEngine.disconnectMultiplayer();
  });

  it('2) 정화의 성수(holy_water) 야간 카운터 시너지: 폭주 undead 대상 야간 추가 피해 +6% 가산 및 피격 피해 -10% 감면', () => {
    expect(HOLY_WATER_UNDEAD_BONUS).toBe(0.18);
    expect(HOLY_WATER_NIGHT_FRENZY_BONUS).toBe(0.06);
    expect(HOLY_WATER_NIGHT_FRENZY_DAMAGE_REDUCTION).toBe(0.10);

    // 1. 낮 성수(+18%) vs 밤 폭주 언데드 성수(+18% + +6% = +24%)
    const dayHoly = computeTagAffinityMultiplier({
      targetTags: ['undead'],
      holyWaterActive: true,
      worldPhase: 'day'
    });
    expect(dayHoly.bonus).toBeCloseTo(0.18, 4);
    expect(dayHoly.nightPurifyBonusApplied ?? 0).toBe(0);

    const nightHoly = computeTagAffinityMultiplier({
      targetTags: ['undead'],
      holyWaterActive: true,
      worldPhase: 'night'
    });
    expect(nightHoly.bonus).toBeCloseTo(0.24, 4);
    expect(nightHoly.multiplier).toBeCloseTo(1.24, 4);
    expect(nightHoly.nightPurifyBonusApplied).toBeCloseTo(0.06, 4);

    // 성수 미활성 시 밤이라도 정화 보너스 0%
    const nightNoHoly = computeTagAffinityMultiplier({
      targetTags: ['undead'],
      holyWaterActive: false,
      worldPhase: 'night'
    });
    expect(nightNoHoly.bonus).toBe(0);

    // 비언데드(beast) 대상 성수 활성 + 밤이라도 보너스 0%
    const nightBeastHoly = computeTagAffinityMultiplier({
      targetTags: ['beast'],
      holyWaterActive: true,
      worldPhase: 'night'
    });
    expect(nightBeastHoly.bonus).toBe(0);

    // 실전 피해량 수식 검증 (성수 OFF vs 낮 성수 ON vs 밤 성수 ON)
    const baseHit = calcCombatDamageWithAffinity({
      atk: 200,
      targetDef: 0,
      targetTags: ['undead'],
      holyWaterActive: false,
      worldPhase: 'night'
    });
    const dayHolyHit = calcCombatDamageWithAffinity({
      atk: 200,
      targetDef: 0,
      targetTags: ['undead'],
      holyWaterActive: true,
      worldPhase: 'day'
    });
    const nightHolyHit = calcCombatDamageWithAffinity({
      atk: 200,
      targetDef: 0,
      targetTags: ['undead'],
      holyWaterActive: true,
      worldPhase: 'night'
    });
    expect(baseHit.damage).toBe(200);
    expect(dayHolyHit.damage).toBe(236); // 200 * 1.18
    expect(nightHolyHit.damage).toBe(248); // 200 * 1.24 (+6%p 추가 가산)

    // 2. 폭주 언데드로부터 받는 피격 피해 -10% 감면 검증
    const undeadMob = GameData.MONSTERS.ash_necromancer;
    const beastMob = GameData.MONSTERS.wolf_kin;

    expect(
      resolveHolyWaterNightFrenzyMitigation({
        incomingDamage: 100,
        holyWaterActive: true,
        monster: undeadMob,
        worldPhase: 'night'
      })
    ).toMatchObject({
      active: true,
      reductionRatio: 0.1,
      multiplier: 0.9,
      finalDamage: 90
    });

    // 낮 / 성수 미복용 / 비언데드 공격자는 감면 없음(100 그대로)
    expect(
      applyHolyWaterNightFrenzyMitigation(100, {
        holyWaterActive: true,
        monster: undeadMob,
        worldPhase: 'day'
      })
    ).toBe(100);
    expect(
      applyHolyWaterNightFrenzyMitigation(100, {
        holyWaterActive: false,
        monster: undeadMob,
        worldPhase: 'night'
      })
    ).toBe(100);
    expect(
      applyHolyWaterNightFrenzyMitigation(100, {
        holyWaterActive: true,
        monster: beastMob,
        worldPhase: 'night'
      })
    ).toBe(100);
  });

  it('3) 불안정 무구 저안전 강화 & Null-Safe 장착 소멸: 일반 무기 +6 안전 보존, 고대 골각 대검(안전+1) 실패 소멸·골편 환원, 착용 중 고대 골갑(안전+0) 소멸 시 자동 해제 및 스탯 재계산', async () => {
    // 1. 기존 일반 장비 안전 구간 100% 보존 확인
    for (let lv = 0; lv <= 5; lv += 1) {
      expect(getEnchantTier('weapon', lv)).toBe(ENHANCE_TIERS.SAFE);
      expect(getEnchantChance('weapon', lv)).toBe(1.0);
    }
    for (let lv = 0; lv <= 3; lv += 1) {
      expect(getEnchantTier('armor', lv)).toBe(ENHANCE_TIERS.SAFE);
      expect(getEnchantChance('armor', lv)).toBe(1.0);
    }

    // 2. 신규 불안정 무구 6종 기본 스탯(+12~15% 우위) 및 safeEnhance 확인
    const gsTpl = GameData.ITEMS.bonecarved_greatsword;
    const ashSword = GameData.ITEMS.craft_sword_ashforged;
    expect(gsTpl.volatile).toBe(true);
    expect(gsTpl.safeEnhance).toBe(1);
    expect(gsTpl.bound).toBe(false);
    expect(gsTpl.shopCategory).toBeUndefined();
    expect(gsTpl.atk / ashSword.atk).toBeGreaterThanOrEqual(1.12);
    expect(gsTpl.atk / ashSword.atk).toBeLessThanOrEqual(1.15);

    const armorTpl = GameData.ITEMS.ancient_bone_armor;
    expect(armorTpl.volatile).toBe(true);
    expect(armorTpl.safeEnhance).toBe(0);
    expect(resolveEffectiveSafeEnhance(gsTpl, 'weapon')).toBe(1);
    expect(resolveEffectiveSafeEnhance(armorTpl, 'armor')).toBe(0);

    // UI 경고 배지 포맷 검증
    const gsVm = buildEnhanceAttemptViewModel({
      item: GameData.instantiateEquip('bonecarved_greatsword', 1),
      template: gsTpl,
      scrollCount: 3,
      curBalance: 50000
    });
    expect(gsVm.isVolatile).toBe(true);
    expect(gsVm.effectiveSafeEnhance).toBe(1);
    expect(gsVm.volatileWarningBadgeText).toBe(
      formatVolatileWarningBadgeText(1)
    );
    expect(gsVm.volatileWarningBadgeText).toBe(
      '[불안정 고대 무구 · 안전 +1 · 실패 시 장비 소멸(골편 1개 환원)]'
    );

    // 3. 고대 골각 대검(safeEnhance: 1): +0->+1은 100% 안전 성공, +1->+2 실패 시 소멸 + 심연 골편 1개 환원
    const hero = GameData.createNewCharacter('불안정강화기사', 'knight');
    hero.level = 50;
    hero.cur = 500000;
    hero.gold = 500000;
    hero.consumables.weapon_scroll = 10;
    hero.consumables.armor_scroll = 10;
    hero.consumables[ABYSSAL_BONE_SHARD_ID] = 0;
    GameEngine.startSession('1234', hero.nickname, '1111', hero);

    const st = GameEngine.getState();
    const bagGreatsword = GameData.instantiateEquip('bonecarved_greatsword', 0);
    st.player.bagEquips = [bagGreatsword];

    const safeStep = GameEngine.performEnchant('weapon_scroll', bagGreatsword.uid, () => 0.9999);
    expect(safeStep.ok).toBe(true);
    expect(safeStep.result).toBe('success');
    expect(bagGreatsword.enchant).toBe(1);

    const shatterStep = GameEngine.performEnchant('weapon_scroll', bagGreatsword.uid, () => 0.99);
    expect(shatterStep.ok).toBe(true);
    expect(shatterStep.destroyed).toBe(true);
    expect(shatterStep.volatileDestroyed).toBe(true);
    expect(shatterStep.salvageItemId).toBe(ABYSSAL_BONE_SHARD_ID);
    expect(shatterStep.salvageQty).toBe(1);
    expect(st.player.bagEquips.find((e) => e.uid === bagGreatsword.uid)).toBeUndefined();
    expect(st.player.consumables[ABYSSAL_BONE_SHARD_ID]).toBe(1);

    // 4. 착용 중인 고대 골갑(safeEnhance: 0): +0->+1 실패 시 장착 슬롯 null 해제 + 스탯 즉시 재계산 + 에러 0건
    st.player.equipment.armor = null;
    GameEngine.recalcStats();
    const unarmoredDef = GameEngine.getState().derivedStats.def;
    const unarmoredHp = GameEngine.getState().derivedStats.maxHp;

    const boneArmor = GameData.instantiateEquip('ancient_bone_armor', 0);
    st.player.bagEquips.push(boneArmor);
    const eqRes = GameEngine.equipItemFromBag(boneArmor.uid);
    expect(eqRes.ok).toBe(true);
    expect(st.player.equipment.armor).toBe(boneArmor);
    expect(GameEngine.getState().derivedStats.def).toBe(unarmoredDef + armorTpl.def);
    expect(GameEngine.getState().derivedStats.maxHp).toBe(unarmoredHp + armorTpl.bonusHp);

    const armorShatter = GameEngine.performEnchant('armor_scroll', boneArmor.uid, () => 0.99);
    expect(armorShatter.ok).toBe(true);
    expect(armorShatter.destroyed).toBe(true);
    expect(armorShatter.volatileDestroyed).toBe(true);
    expect(armorShatter.unequippedSlot).toBe('armor');
    expect(st.player.equipment.armor).toBeNull();
    expect(GameEngine.getState().derivedStats.def).toBe(unarmoredDef);
    expect(GameEngine.getState().derivedStats.maxHp).toBe(unarmoredHp);
    expect(st.player.consumables[ABYSSAL_BONE_SHARD_ID]).toBe(2);

    await GameEngine.disconnectMultiplayer();
  });

  it('4) 비전 도약 강화 서(+2 점프): +0 -> +2, +5 -> +7 안전 도약, +29 -> +30 상한 클램프 및 주문서 1개 차감 검증', async () => {
    // 1. 순수 rollEnchantStep 도약 수식 검증
    const leap0 = rollEnchantStep('weapon', 0, false, () => 0.9999, 30, {
      volatile: true,
      safeEnhance: 1,
      useLeapScroll: true,
      leapScrollStock: 2
    });
    expect(leap0.success).toBe(true);
    expect(leap0.step).toBe(2);
    expect(leap0.nextEnchant).toBe(2);
    expect(leap0.leapScrollConsumed).toBe(1);

    const leap29 = rollEnchantStep('weapon', 29, false, () => 0.0, 30, {
      useLeapScroll: true,
      leapScrollStock: 1,
      useCatalyst: false
    });
    expect(leap29.success).toBe(true);
    expect(leap29.step).toBe(1);
    expect(leap29.nextEnchant).toBe(30);

    const noStockRoll = rollEnchantStep('weapon', 0, false, () => 0.0, 30, {
      useLeapScroll: true,
      leapScrollStock: 0
    });
    expect(noStockRoll.canAttempt).toBe(false);
    expect(noStockRoll.reason).toBe('MISSING_LEAP_SCROLL');

    // 2. 런타임 performEnchant + UI 미리보기 검증
    const hero = GameData.createNewCharacter('도약강화엘프', 'elf');
    hero.level = 50;
    hero.cur = 1000000;
    hero.gold = 1000000;
    hero.consumables.weapon_scroll = 10;
    hero.consumables[ARCANE_LEAP_SCROLL_ID] = 3;
    hero.consumables.bound_abyss_crystal = 5;
    GameEngine.startSession('1234', hero.nickname, '1111', hero);

    const st = GameEngine.getState();
    const volatileBow = GameData.instantiateEquip('bonecarved_longbow', 0);
    const normalBow = GameData.instantiateEquip('wp_elf_3', 5);
    const nearCapBow = GameData.instantiateEquip('wp_elf_2', 29);
    st.player.bagEquips = [volatileBow, normalBow, nearCapBow];

    // 불안정 무기(safeEnhance: 1) +0에서 도약 강화 -> 100% 안전 판정으로 즉시 +2 달성!
    const r0to2 = GameEngine.performEnchant('weapon_scroll', volatileBow.uid, () => 0.9999, {
      useLeapScroll: true
    });
    expect(r0to2.ok).toBe(true);
    expect(r0to2.oldEnchant).toBe(0);
    expect(r0to2.newEnchant).toBe(2);
    expect(r0to2.stepGain).toBe(2);
    expect(st.player.consumables[ARCANE_LEAP_SCROLL_ID]).toBe(2);

    // 일반 무기(safeEnhance: 6) +5에서 도약 강화 -> 100% 안전 판정으로 촉매 소모 없이 즉시 +7 달성!
    const catBefore = st.player.consumables.bound_abyss_crystal;
    const r5to7 = GameEngine.performEnchant('weapon_scroll', normalBow.uid, () => 0.9999, {
      useLeapScroll: true
    });
    expect(r5to7.ok).toBe(true);
    expect(r5to7.oldEnchant).toBe(5);
    expect(r5to7.newEnchant).toBe(7);
    expect(r5to7.stepGain).toBe(2);
    expect(st.player.consumables.bound_abyss_crystal).toBe(catBefore);
    expect(st.player.consumables[ARCANE_LEAP_SCROLL_ID]).toBe(1);

    // +29에서 도약 강화 성공 -> +30 상한 클램프 및 마지막 도약 서 1개 차감
    const vm29 = buildEnhanceAttemptViewModel({
      item: nearCapBow,
      template: GameData.ITEMS.wp_elf_2,
      useLeapScroll: true,
      leapScrollCount: st.player.consumables[ARCANE_LEAP_SCROLL_ID],
      scrollCount: st.player.consumables.weapon_scroll,
      curBalance: st.player.cur,
      catalystCount: st.player.consumables.bound_abyss_crystal
    });
    expect(vm29.leapToggleLabel).toBe(formatLeapScrollToggleLabel(1));
    expect(vm29.leapTargetPreview).toBe('+29 → +30');

    const r29to30 = GameEngine.performEnchant('weapon_scroll', nearCapBow.uid, () => 0.0, {
      useLeapScroll: true
    });
    expect(r29to30.ok).toBe(true);
    expect(r29to30.oldEnchant).toBe(29);
    expect(r29to30.newEnchant).toBe(30);
    expect(r29to30.stepGain).toBe(1);
    expect(st.player.consumables[ARCANE_LEAP_SCROLL_ID]).toBe(0);

    // 도약 서 0개 상태에서 useLeapScroll: true 시도 시 NO_LEAP_SCROLL 차단 (주문서·수수료 미차감)
    const wsBefore = st.player.consumables.weapon_scroll;
    const noLeapRes = GameEngine.performEnchant('weapon_scroll', normalBow.uid, () => 0.0, {
      useLeapScroll: true
    });
    expect(noLeapRes.ok).toBe(false);
    expect(noLeapRes.code).toBe('NO_LEAP_SCROLL');
    expect(st.player.consumables.weapon_scroll).toBe(wsBefore);

    await GameEngine.disconnectMultiplayer();
  });

  it('5) 철루 제작 20종 & C11 SQL api_craft_item 1:1 정합 · itemSources 역추적 · 신규 아이콘 8종 절차적 폴백 0건 검증', () => {
    const recipes = listCraftRecipes(GameData.CRAFT_RECIPES);
    expect(recipes).toHaveLength(43);

    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20261229150000_phase_c11_night_frenzy_and_volatile_gear.sql'
    );
    const sqlText = fs.readFileSync(sqlPath, 'utf8');
    const sqlRecipes = parseSqlCraftRecipes(sqlText);
    expect(sqlRecipes.size).toBe(20);

    for (const [recipeId, sqlRec] of sqlRecipes.entries()) {
      const r = GameData.CRAFT_RECIPES_BY_ID[recipeId];
      expect(r, `Client CRAFT_RECIPES missing C11 recipe ${recipeId}`).toBeDefined();
      expect(sqlRec.resultItemId).toBe(r.resultItemId);
      expect(sqlRec.resultQty).toBe(r.resultQty);
      expect(sqlRec.croniaCost).toBe(r.croniaCost);
      expect(sqlRec.stackable).toBe(Boolean(GameData.ITEMS[r.resultItemId]?.stackable));
      expect(sqlRec.materials).toEqual(r.materials);
    }

    // craft_arcane_leap_scroll 평가 검증
    const leapRecipe = GameData.CRAFT_RECIPES_BY_ID.craft_arcane_leap_scroll;
    expect(leapRecipe).toBeDefined();
    expect(leapRecipe.category).toBe('arcane');
    const evalOk = evaluateCraftRecipe({
      recipe: leapRecipe,
      qty: 2,
      cur: 30000,
      stocks: {
        abyssal_bone_shard: 6,
        arcane_parchment_scrap: 12,
        star_iron: 2,
        hellfire_ember: 2
      },
      itemsById: GameData.ITEMS
    });
    expect(evalOk.canCraft).toBe(true);
    expect(evalOk.totalOutputQty).toBe(2);

    // itemSources.js 역추적: 심연 골편 7종 언데드 드롭처 & 비전 도약 강화 서 드롭+철루 제작 노출 확인
    const shardSources = resolveItemSources(ABYSSAL_BONE_SHARD_ID, {
      monsters: GameData.MONSTERS,
      dropTables: GameData.DROP_TABLES,
      maps: GameData.MAPS,
      items: GameData.ITEMS,
      shopCatalog: GameData.SHOP_CATALOG,
      craftRecipes: GameData.CRAFT_RECIPES
    });
    expect(shardSources.shop).toBe(false);
    expect(shardSources.drops.map((d) => d.monsterId).sort()).toEqual(
      [
        'abyss_lord_valkar',
        'ash_necromancer',
        'canyon_ossified_lancer',
        'canyon_storm_sorcerer',
        'crypt_pike_skeleton',
        'decayed_arbalist',
        'ember_tomb_lord',
        'ossuary_warden_morga',
        'void_necromancer'
      ].sort()
    );

    const leapSources = resolveItemSources(ARCANE_LEAP_SCROLL_ID, {
      monsters: GameData.MONSTERS,
      dropTables: GameData.DROP_TABLES,
      maps: GameData.MAPS,
      items: GameData.ITEMS,
      shopCatalog: GameData.SHOP_CATALOG,
      craftRecipes: GameData.CRAFT_RECIPES
    });
    expect(leapSources.shop).toBe(false);
    expect(leapSources.crafts.map((c) => c.recipeId)).toContain('craft_arcane_leap_scroll');
    expect(leapSources.drops.map((d) => d.monsterId).sort()).toEqual(
      [
        'abyss_lord_valkar',
        'ashen_archwyrm_velkor',
        'black_scale_overlord',
        'ember_tomb_lord',
        'ossuary_warden_morga',
        'void_necromancer'
      ].sort()
    );

    // 신규 아이템 8종 전부 비귀속·상점 미판매·16x16 절차적 아틀라스 폴백 0건 확인
    const newC11ItemIds = [
      'abyssal_bone_shard',
      'arcane_leap_scroll',
      'bonecarved_greatsword',
      'bonecarved_longbow',
      'wraithbone_staff',
      'shadowbone_twinblade',
      'ancient_skull_helm',
      'ancient_bone_armor'
    ];
    for (const id of newC11ItemIds) {
      const it = GameData.ITEMS[id];
      expect(it, `Missing item ${id}`).toBeDefined();
      expect(it.bound).toBe(false);
      expect(it.shopCategory).toBeUndefined();
      expect(GameData.SHOP_CATALOG.consumables).not.toContain(id);
      expect(GameData.SHOP_CATALOG.equipment).not.toContain(id);
      const icon = getUiIcon(it.sprite);
      expect(icon.isFallback, `Icon ${it.sprite} fell back`).toBe(false);
    }
  });
});
