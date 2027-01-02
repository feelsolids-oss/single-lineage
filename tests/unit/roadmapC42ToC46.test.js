import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  CRAFT_MAX_TOTAL_CHARACTER_ITEM_ROWS,
  evaluateCraftRecipe
} from '../../src/core/crafting.js';
import {
  PROTECT_GAMBLE_EXTRA_CATALYST_QTY,
  evaluateEnchantCatalyst,
  rollEnchantStep,
  calcExpNeeded,
  getClassSkillDefs
} from '../../src/core/rules.js';
import {
  ABYSS_RIFT_MAX_TIER,
  ABYSS_RIFT_TIERS,
  getAbyssRiftTierSpec
} from '../../src/core/abyssRiftRaid.js';
import { resolveTranscendenceRank } from '../../src/core/ancientRelicAwakening.js';
import { decideAutoActions } from '../../src/core/autoPolicy.js';
import { buildEnhanceAttemptViewModel } from '../../src/ui/enhanceView.js';
import { buildRankingRowsModel } from '../../src/ui/uiController.js';
import { GameData } from '../../src/data/gameData.js';
import { GameEngine } from '../../src/core/gameEngine.js';
import { run10SlotProgressionSimulation } from '../../scripts/sim-progression-10slot.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[Phase C42~C46] 로드맵 통합 회귀 검증 (제작 1150행 · 촉매 파괴 보호 · 2주 곡선 · 균열 6티어 · 초월 등급 · 10슬롯 시뮬레이터)', () => {
  it('1) [C42] 클라이언트 제작 공방 총 행 상한이 서버(1150행)와 일치하여 150행 초과 창고/소모품 보유 시에도 정상 제작되어야 한다', () => {
    expect(CRAFT_MAX_TOTAL_CHARACTER_ITEM_ROWS).toBe(1150);
    const recipe = GameData.CRAFT_RECIPES_BY_ID.recipe_craft_sword_ashforged;
    const evalRes = evaluateCraftRecipe({
      recipe,
      qty: 1,
      cur: 100000,
      stocks: { ash_iron_ore: 20, ancient_bone_shard: 10, hellfire_ember: 5 },
      bagEquipCount: 90,
      equippedCount: 10,
      warehouseCount: 80,
      usedStackSlots: 30,
      itemsById: GameData.ITEMS
    });
    expect(evalRes.canCraft).toBe(true);
    expect(evalRes.code).toBe('OK');
  });

  it('2) [C43] 만렙 2주 경험치 곡선(Lv.1~19 보존 · Lv.20~60 상향) 및 Lv.22+ 몬스터 10슬롯 보정 무결성 검증', () => {
    expect(calcExpNeeded(1)).toBe(110);
    expect(calcExpNeeded(19)).toBe(Math.floor(110 * Math.pow(19, 2.35)));
    expect(calcExpNeeded(40)).toBeGreaterThan(2900000);
    expect(calcExpNeeded(59)).toBeGreaterThan(8000000);
    expect(GameData.MONSTERS.abyss_iron_guard.atk).toBeGreaterThanOrEqual(400);
    expect(GameData.MONSTERS.meadow_hound.atk).toBe(5);
  });

  it('3) [C44] 결속 촉매 파괴 보호(방어구 +5~+9 / 무기 +7~+9, 추가 결정 +2개) 및 심판의 대검 기사 전용 · 충격 스턴 충격파 검증', () => {
    expect(PROTECT_GAMBLE_EXTRA_CATALYST_QTY).toBe(2);

    // 방어구 +4 -> +5 시도 시 기본(무보호)은 촉매 0개·실패 시 파괴
    const unprot = rollEnchantStep('armor', 4, false, () => 0.99, 30, { useCatalyst: true, catalystStock: 0 });
    expect(unprot.canAttempt).toBe(true);
    expect(unprot.destroyed).toBe(true);

    // 방어구 +4 -> +5 파괴 보호 체크 시 촉매 2개 요구, 부족하면 거부, 충분하면 실패 시 장비 보존!
    const blockedProt = evaluateEnchantCatalyst({
      currentEnchant: 4,
      useCatalyst: true,
      protectWithCatalyst: true,
      onFail: 'destroy',
      catalystStock: 1
    });
    expect(blockedProt.allowed).toBe(false);
    expect(blockedProt.requiredQty).toBe(2);

    const safeFail = rollEnchantStep('armor', 4, false, () => 0.99, 30, {
      useCatalyst: true,
      protectWithCatalyst: true,
      catalystStock: 2
    });
    expect(safeFail.canAttempt).toBe(true);
    expect(safeFail.success).toBe(false);
    expect(safeFail.destroyed).toBe(false);
    expect(safeFail.protectedByCatalyst).toBe(true);
    expect(safeFail.nextEnchant).toBe(4);
    expect(safeFail.catalystConsumed).toBe(2);

    // 무기 +6 -> +7 파괴 보호는 기본 1개 + 보호 2개 = 총 3개 소모
    const wpVm = buildEnhanceAttemptViewModel({
      item: { templateId: 'wp_knight_2', equipCategory: 'weapon', enchant: 6, rarity: 'rare' },
      template: GameData.EQUIP_TEMPLATES.wp_knight_2,
      scrollCount: 5,
      curBalance: 500000,
      catalystCount: 3,
      protectWithCatalyst: true
    });
    expect(wpVm.protectAvailable).toBe(true);
    expect(wpVm.protectWithCatalyst).toBe(true);
    expect(wpVm.requiredCatalystQty).toBe(3);
    expect(wpVm.canAttempt).toBe(true);

    // 런타임 performEnchant 파괴 보호 실전 검증
    const hero = GameData.createNewCharacter('보호강화기사', 'knight');
    hero.cur = 500000;
    hero.gold = 500000;
    hero.consumables.armor_scroll = 5;
    hero.consumables.bound_abyss_crystal = 4;
    GameEngine.startSession('1234', hero.nickname, '1111', hero);
    const st = GameEngine.getState();
    const ar = st.player.equipment.armor;
    ar.enchant = 4;
    ar.enhance = 4;
    const res = GameEngine.performEnchant('armor_scroll', ar.uid, () => 0.99, { protectWithCatalyst: true });
    expect(res.ok).toBe(true);
    expect(res.result).toBe('kept');
    expect(res.destroyed).toBe(false);
    expect(res.protectedByCatalyst).toBe(true);
    expect(ar.enchant).toBe(4);
    expect(st.player.consumables.bound_abyss_crystal).toBe(2);

    // 충격 스턴 충격파 메타 확인 (Lv.30+ 다수 파급)
    expect(GameData.CLASSES.knight.primarySkill.aoeRadius).toBe(2.1);
    expect(GameData.CLASSES.knight.primarySkill.aoeMaxTargets).toBe(3);
  });

  it('4) [C45] 심연의 균열 5~6티어 증설 · 초월 등급(★T1~★T40) 산출 · 통합 SQL 마이그레이션 정합성 검증', () => {
    expect(ABYSS_RIFT_MAX_TIER).toBe(6);
    expect(ABYSS_RIFT_TIERS).toHaveLength(6);
    expect(getAbyssRiftTierSpec(5).recommendedPowerScore).toBe(18800);
    expect(getAbyssRiftTierSpec(6).recommendedPowerScore).toBe(22200);

    expect(resolveTranscendenceRank(59, { relics: { relic_crimson_blade: 5 } }).active).toBe(false);
    const t24 = resolveTranscendenceRank(60, {
      relics: {
        relic_crimson_blade: 8,
        relic_iron_bastion: 6,
        relic_arcane_chalice: 5,
        relic_wyrm_sovereign: 5
      }
    });
    expect(t24.active).toBe(true);
    expect(t24.rank).toBe(24);
    expect(t24.badgeText).toBe('★T24');
    expect(t24.fullLabel).toBe('Lv.60 ★T24');

    const sql = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/migrations/20270102160000_phase_c42_c45_roadmap_sync.sql'),
      'utf8'
    );
    expect(sql).toContain("'ar_cloak_1',  0, 1, 'cloak'");
    expect(sql).toContain("'ar_boots_1',   0, 1, 'boots'");
    expect(sql).toContain("'abyss_rift_max_tier', 6");
    expect(sql).toContain("'crafting_max_total_rows', 1150");
  });

  it('5) [C46] 10-슬롯 실전 Lv.1 무일푼 -> Lv.60 시뮬레이터 게이트가 2주 밴드 및 10/10 슬롯을 통과해야 한다', () => {
    const sim10 = run10SlotProgressionSimulation({ seed: 20270102 });
    expect(sim10.allPassed).toBe(true);
    expect(sim10.metrics.minSlotsFilled).toBe(10);
    expect(sim10.metrics.classSpreadRatio).toBeLessThanOrEqual(1.38);
  });

  it('6) [C46 Carbon Audit] 방어구 +4->+5 파괴 보호 촉매 부족 안내 · 랭킹 ★T 초월 등급 · 법사 보스전 마력 보호막 우선 · GM/랭킹 6티어 동기화 검증', () => {
    // 1) 방어구 +4 -> +5 파괴 보호 시 촉매 부족 메시지가 +7 하드코딩 없이 정확히 안내되어야 함
    const arShortVm = buildEnhanceAttemptViewModel({
      item: { templateId: 'ar_chain_1', equipCategory: 'armor', enchant: 4, rarity: 'common' },
      template: GameData.EQUIP_TEMPLATES.ar_chain_1,
      scrollCount: 5,
      curBalance: 500000,
      catalystCount: 1,
      protectWithCatalyst: true
    });
    expect(arShortVm.canAttempt).toBe(false);
    expect(arShortVm.shortOfCatalyst).toBe(true);
    expect(arShortVm.disableReason).toContain('결속 파괴 보호 강화에는 귀속 촉매');
    expect(arShortVm.disableReason).not.toContain('+7 이상');

    // 2) 결의단 랭킹 행 모델에 만렙 유물 초월 등급(Lv.60 ★T24) 라벨 포함 및 하위 호환(level=60) 유지
    const rankRows = buildRankingRowsModel(
      [
        {
          nickname: '초월군주',
          className: '철갑기사',
          level: 60,
          weaponText: '+18 심판의 대검',
          bossKills: 12,
          powerScore: 19500,
          ancientRelic: {
            relics: {
              relic_crimson_blade: 7,
              relic_iron_bastion: 6,
              relic_arcane_chalice: 6,
              relic_wyrm_sovereign: 5
            }
          }
        }
      ],
      '초월군주'
    );
    expect(rankRows[0].level).toBe(60);
    expect(rankRows[0].transcendenceRank).toBe(24);
    expect(rankRows[0].levelLabel).toBe('Lv.60 ★T24');

    // 3) 흑마법사 보스 교전 시 보존 MP 근처(MP 24% -> mana_drain보다 앞서)에서도 마력 보호막 최우선(priority 1) 선제 가동
    const wizSkills = getClassSkillDefs(GameData.CLASSES.wizard);
    const bossDecision = decideAutoActions({
      autoHunt: true,
      classId: 'wizard',
      level: 45,
      hp: 900,
      maxHp: 900,
      mp: 72,
      maxMp: 300,
      inSafeZone: false,
      hasTarget: true,
      isBossTarget: true,
      engagedCount: 1,
      skills: wizSkills,
      primary: GameData.CLASSES.wizard.primarySkill,
      secondary: GameData.CLASSES.wizard.secondarySkill,
      buffs: { manaShieldRemainSec: 0 },
      cooldowns: {},
      stock: { conc_potion: 50 },
      settings: { autoUseSkill: true }
    });
    expect(bossDecision.skill).toMatchObject({
      id: 'mana_shield',
      priority: 1,
      category: 'survival'
    });

    // 4) UI / GM 콘솔 / index.html / 후속 SQL 마이그레이션의 1~6티어 정합성 확인
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    const gmSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/gmConsolePanel.js'), 'utf8');
    const htmlSrc = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const auditSql = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/migrations/20270102170000_phase_c46_carbon_audit_sync.sql'),
      'utf8'
    );
    expect(uiSrc).not.toContain('1~4티어');
    expect(gmSrc).not.toContain('1~4티어');
    expect(htmlSrc).not.toContain('1~4티어');
    expect(auditSql).toContain("'gm_abyss_rift_max_tier', 6");
    expect(auditSql).toContain("'ranking_transcendence_enabled', true");
  });
});
