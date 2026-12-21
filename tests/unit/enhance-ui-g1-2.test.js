import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_ENHANCE_LEVEL,
  ENHANCE_TIERS,
  getEnchantChance,
  getEnchantBonus
} from '../../src/core/rules.js';
import {
  ENHANCE_TIER_LABELS,
  formatEnhanceChancePct,
  getEnhanceTierBadgeInfo,
  calcEnhanceNextStatDelta,
  buildEnhanceAttemptViewModel
} from '../../src/ui/enhanceView.js';
import { GameData } from '../../src/data/gameData.js';
import { GameEngine } from '../../src/core/gameEngine.js';
import {
  runBalanceSimulation,
  buildEnhanceCatalystComparisonReport
} from '../../scripts/sim-balance.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[P-G1-2] 강화 UI 3구간 안내·확률·성장치 포맷터, +30 차단 및 촉매 비교 정합성', () => {
  it('1) 안전/도박/질주 3구간별 정확한 UI 배지 문구·클래스 및 데이터 테이블 확률(%)을 반환해야 한다', () => {
    expect(ENHANCE_TIER_LABELS[ENHANCE_TIERS.SAFE]).toBe('안전 강화 (실패 없음)');
    expect(ENHANCE_TIER_LABELS[ENHANCE_TIERS.GAMBLE]).toBe('도박 구간 (실패 시 장비 증발)');
    expect(ENHANCE_TIER_LABELS[ENHANCE_TIERS.SPRINT]).toBe(
      '질주 구간 (실패 시 장비·강화 유지, 주문서만 소모)'
    );

    const wpTpl = GameData.EQUIP_TEMPLATES.wp_knight_2;
    const arTpl = GameData.EQUIP_TEMPLATES.armor_warden;

    // 무기 안전 구간(+0~+5 -> 다음 +1~+6)
    const wpSafe = buildEnhanceAttemptViewModel({
      item: { ...wpTpl, enchant: 5 },
      template: wpTpl,
      scrollCount: 10,
      curBalance: 500000
    });
    expect(wpSafe.tier).toBe('safe');
    expect(wpSafe.badgeClass).toBe('safe');
    expect(wpSafe.tierLabel).toBe('안전 강화 (실패 없음)');
    expect(wpSafe.chancePctText).toBe('100%');
    expect(wpSafe.canAttempt).toBe(true);

    // 무기 도박 구간(+6~+8 -> 다음 +7~+9)
    const wpGamble = buildEnhanceAttemptViewModel({
      item: { ...wpTpl, enchant: 6 },
      template: wpTpl,
      scrollCount: 10,
      curBalance: 500000
    });
    expect(wpGamble.tier).toBe('gamble');
    expect(wpGamble.badgeClass).toBe('danger');
    expect(wpGamble.tierLabel).toBe('도박 구간 (실패 시 장비 증발)');
    expect(wpGamble.chance).toBe(getEnchantChance('weapon', 6, false, 30));
    expect(wpGamble.chancePctText).toBe('48%');
    expect(wpGamble.badgeText).toContain('도박 구간 (실패 시 장비 증발)');
    expect(wpGamble.badgeText).toContain('48%');

    // 방어구 도박 구간(+4~+8 -> 다음 +5~+9)
    const arGamble = buildEnhanceAttemptViewModel({
      item: { ...arTpl, enchant: 4 },
      template: arTpl,
      scrollCount: 10,
      curBalance: 500000
    });
    expect(arGamble.tier).toBe('gamble');
    expect(arGamble.badgeClass).toBe('danger');
    expect(arGamble.chancePctText).toBe('68%');

    // 무기·방어구 공통 질주 구간(+9~+29 -> 다음 +10~+30)
    const wpSprint14 = buildEnhanceAttemptViewModel({
      item: { ...wpTpl, enchant: 13 },
      template: wpTpl,
      scrollCount: 10,
      curBalance: 500000
    });
    expect(wpSprint14.tier).toBe('sprint');
    expect(wpSprint14.badgeClass).toBe('sprint');
    expect(wpSprint14.tierLabel).toBe('질주 구간 (실패 시 장비·강화 유지, 주문서만 소모)');
    expect(wpSprint14.chancePctText).toBe('12.5%');

    const arSprint28 = buildEnhanceAttemptViewModel({
      item: { ...arTpl, enchant: 27 },
      template: arTpl,
      scrollCount: 10,
      curBalance: 500000
    });
    expect(arSprint28.tier).toBe('sprint');
    expect(arSprint28.badgeClass).toBe('sprint');
    expect(arSprint28.chancePctText).toBe('1.25%');

    const wpSprint30 = buildEnhanceAttemptViewModel({
      item: { ...wpTpl, enchant: 29 },
      template: wpTpl,
      scrollCount: 10,
      curBalance: 500000
    });
    expect(wpSprint30.tier).toBe('sprint');
    expect(wpSprint30.chancePctText).toBe('1%');

    // 퍼센트 포맷터 엣지 케이스
    expect(formatEnhanceChancePct(1.0)).toBe('100%');
    expect(formatEnhanceChancePct(0.0125)).toBe('1.25%');
    expect(formatEnhanceChancePct(0.01)).toBe('1%');
    expect(formatEnhanceChancePct(0)).toBe('0%');
    expect(getEnhanceTierBadgeInfo('max', 30).label).toBe('최대 강화 도달(+30)');
  });

  it('2) 성공 시 상승할 공격력/방어력·HP·전투력 수치를 일반(+1) 및 축복(+1~+3) 기준으로 정확히 산출해야 한다', () => {
    // 무기 +9 -> +10 (질주 구간 진입: ATK +8, HP +24, 전투력 +45)
    const wDelta = calcEnhanceNextStatDelta({
      equipCategory: 'weapon',
      currentEnchant: 9,
      isBlessed: false
    });
    const w9 = getEnchantBonus({ equipCategory: 'weapon', enchant: 9 });
    const w10 = getEnchantBonus({ equipCategory: 'weapon', enchant: 10 });
    expect(wDelta.atkDeltaMin).toBe(w10.atk - w9.atk);
    expect(wDelta.atkDeltaMin).toBe(8);
    expect(wDelta.hpDeltaMin).toBe(24);
    expect(wDelta.primaryStatText).toBe('공격력 +8');
    expect(wDelta.previewLine).toContain('공격력 +8');
    expect(wDelta.previewLine).toContain('HP +24');
    expect(wDelta.previewLine).toContain('전투력 +45');

    // 방어구 +9 -> +10 (질주 구간 진입: DEF +5, HP +18, 전투력 +45)
    const aDelta = calcEnhanceNextStatDelta({
      equipCategory: 'armor',
      currentEnchant: 9,
      isBlessed: false
    });
    expect(aDelta.defDeltaMin).toBe(5);
    expect(aDelta.hpDeltaMin).toBe(18);
    expect(aDelta.primaryStatText).toBe('방어력 +5');
    expect(aDelta.previewLine).toContain('방어력 +5');

    // 축복 강화(+6 -> +7~+9 도약: ATK +7~+21, HP +20~+60)
    const blessedDelta = calcEnhanceNextStatDelta({
      equipCategory: 'weapon',
      currentEnchant: 6,
      isBlessed: true
    });
    expect(blessedDelta.atkDeltaMin).toBe(7);
    expect(blessedDelta.atkDeltaMax).toBe(21);
    expect(blessedDelta.primaryStatText).toBe('공격력 +7~+21');

    // +29 축복 강화는 +30 상한으로 클램프(+1 상승분만 표기)
    const clamped29 = calcEnhanceNextStatDelta({
      equipCategory: 'weapon',
      currentEnchant: 29,
      isBlessed: true
    });
    expect(clamped29.minTarget).toBe(30);
    expect(clamped29.maxTarget).toBe(30);
    expect(clamped29.primaryStatText).toBe('공격력 +8');
  });

  it('3) +30 최대 강화 도달 장비는 UI에서 최대 강화 도달(+30) 표시·버튼 비활성화 및 런타임 강화 시도를 차단해야 한다', () => {
    const wpTpl = GameData.EQUIP_TEMPLATES.sword_judgment;
    const maxVm = buildEnhanceAttemptViewModel({
      item: { ...wpTpl, enchant: MAX_ENHANCE_LEVEL },
      template: wpTpl,
      isBlessed: false,
      scrollCount: 99,
      curBalance: 9999999
    });
    expect(maxVm.atCap).toBe(true);
    expect(maxVm.tier).toBe('max');
    expect(maxVm.badgeClass).toBe('max');
    expect(maxVm.tierLabel).toBe('최대 강화 도달(+30)');
    expect(maxVm.buttonLabel).toBe('최대 강화 도달(+30)');
    expect(maxVm.canAttempt).toBe(false);
    expect(maxVm.chance).toBe(0);
    expect(maxVm.chancePctText).toBe('0%');
    expect(maxVm.disableReason).toContain('최대 강화 도달(+30)');

    // 런타임 performEnchant도 +30 장비에 대해 주문서·크로니아 소모 없이 차단
    const hero = GameData.createNewCharacter('상한차단기사', 'knight');
    hero.cur = 1000000;
    hero.gold = 1000000;
    hero.consumables.weapon_scroll = 10;
    GameEngine.startSession('1234', hero.nickname, '1111', hero);
    const st = GameEngine.getState();
    const eq = st.player.equipment.weapon;
    eq.enchant = 30;
    eq.enhance = 30;

    const blocked = GameEngine.performEnchant('weapon_scroll', eq.uid, () => 0.0);
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('MAX_ENHANCE_REACHED');
    expect(st.player.consumables.weapon_scroll).toBe(10);
    expect(st.player.cur).toBe(1000000);

    // uiController.js 및 style.css가 enhanceView 및 sprint/max 배지 스타일과 연동되어 있는지 정적 확인
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/style.css'), 'utf8');
    expect(uiSrc).toContain('buildEnhanceAttemptViewModel');
    expect(cssSrc).toContain('.forge-rate-badge.sprint');
    expect(cssSrc).toContain('.forge-rate-badge.max');
    expect(cssSrc).toContain('.forge-stat-preview');
  });

  it('4) 밸런스 시뮬레이터 4/4 밴드 통과 및 [안 A: 무촉매] vs [안 B: +7 귀속 촉매] 비교표와 runbook.md 기록이 일치해야 한다', () => {
    const sim = runBalanceSimulation();
    expect(sim.allPassed).toBe(true);
    for (const check of Object.values(sim.checks)) {
      expect(check.status).toBe('PASS');
    }

    const cmp = buildEnhanceCatalystComparisonReport();
    expect(cmp.fieldScrollsPerHour).toBe(11);
    expect(cmp.dungeonScrollsPerHour).toBe(30);
    expect(cmp.requireCatalystFrom).toBe(7);
    expect(cmp.weapon.map((r) => r.targetEnchant)).toEqual([9, 15, 20, 30]);
    expect(cmp.armor.map((r) => r.targetEnchant)).toEqual([9, 15, 20, 30]);

    const w20 = cmp.weapon.find((r) => r.targetEnchant === 20);
    const w30 = cmp.weapon.find((r) => r.targetEnchant === 30);
    expect(w20.expectedScrolls).toBeCloseTo(308.95, 1);
    expect(w30.expectedScrolls).toBeCloseTo(882.25, 1);
    expect(w30.planACatalysts).toBe(0);
    expect(w30.planBCatalysts).toBeCloseTo(733.44, 1);
    expect(w30.fieldHoursAt11PerHour).toBeCloseTo(80.2, 1);
    expect(w30.dungeonHoursAt30PerHour).toBeCloseTo(29.41, 1);

    const runbook = fs.readFileSync(path.join(REPO_ROOT, 'docs/runbook.md'), 'utf8');
    expect(runbook).toContain('Phase G1');
    expect(runbook).toContain('308.95장');
    expect(runbook).toContain('882.25장');
    expect(runbook).toContain('733.44개');
    expect(runbook).toContain('11장/시');
    expect(runbook).toContain('30장/시');
  });
});
