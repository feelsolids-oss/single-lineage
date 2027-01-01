import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { CANONICAL_SHOP_CATALOG_PRICES } from '../../src/core/shopPurchase.js';
import {
  EQUIP_AFFIX_IDS,
  MIN_EQUIP_AFFIX_TIER,
  MAX_EQUIP_AFFIX_TIER,
  DEFAULT_EQUIP_AFFIX_TIER,
  getEquipAffix,
  getEquipAffixTierTable,
  aggregateEquippedAffixModifiers
} from '../../src/core/equipAffixes.js';
import {
  IDENTIFY_SCROLL_ITEM_ID,
  IDENTIFY_SCROLL_SHOP_PRICE,
  isEquipIdentified,
  shouldDropUnidentified,
  sanitizeEquipRandomStats,
  rollIdentifyEquipResult,
  formatIdentifiedEquipDisplayName,
  evaluateEquipIdentify,
  buildIdentifyResultPopupModel,
  buildIdentifyRangeCodexCatalog
} from '../../src/core/equipIdentify.js';
import {
  shouldAutoSellDroppedEquip,
  partitionBagEquipsForBatchSell
} from '../../src/core/equipAutoSell.js';
import {
  HERO_REFORGE_CRONIA_COST,
  LEGEND_REFORGE_CRONIA_COST,
  REFORGE_COST_BY_RARITY,
  rollReforgedEquipAffixWithTier,
  evaluateEquipReforge
} from '../../src/core/equipLockAndReforge.js';
import { evaluateCollectionRegistration } from '../../src/core/equipCollection.js';
import { buildPaperDollModel, getCompatibleBagEquipsForSlot } from '../../src/ui/paperDollView.js';
import {
  buildIdentifyResultPopupHtml,
  buildEquipIdentifyRangeModalHtml
} from '../../src/ui/equipIdentifyRangePanel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('[Phase C28~C29] 접두 8종 × 5단계 티어 단일화 감정 · 감정 결과 전용 팝업 · 고가독성 수치표 · 엔드 재연마(영웅 10만/전설 50만)', () => {
  it('1) 미감정 드롭 대상은 영웅(unique/hero)·전설(legend/legendary) 등급만 해당하며 기존 무티어 세이브 장비는 표준 2단계로 100% 호환된다', () => {
    expect(shouldDropUnidentified({ rarity: 'common', grade: 'common' })).toBe(false);
    expect(shouldDropUnidentified({ rarity: 'rare', grade: 'rare' })).toBe(false);
    expect(shouldDropUnidentified({ rarity: 'hero', grade: 'unique' })).toBe(true);
    expect(shouldDropUnidentified({ rarity: 'unique', grade: 'unique' })).toBe(true);
    expect(shouldDropUnidentified({ rarity: 'legend', grade: 'legendary' })).toBe(true);

    expect(isEquipIdentified({ templateId: 'sword_oath', enchant: 5 })).toBe(true);
    expect(isEquipIdentified({ templateId: 'sword_oath', identified: true })).toBe(true);
    expect(isEquipIdentified({ templateId: 'sword_oath', identified: false })).toBe(false);

    expect(
      formatIdentifiedEquipDisplayName('맹세의 대검', {
        affixId: 'fierce',
        enchant: 0,
        identified: false
      })
    ).toBe('[미감정] 맹세의 대검');
    expect(
      formatIdentifiedEquipDisplayName('맹세의 대검', {
        affixId: 'fierce',
        enchant: 3,
        identified: true
      })
    ).toBe('+3 맹공의 맹세의 대검');

    // HP/MP 신규 접두어는 추가하지 않고 기존 8종만 유지하며, 각 접두어는 1~5단계가 단조 증가해야 함
    expect(EQUIP_AFFIX_IDS).toHaveLength(8);
    expect(DEFAULT_EQUIP_AFFIX_TIER).toBe(2);
    for (const id of EQUIP_AFFIX_IDS) {
      const table = getEquipAffixTierTable(id);
      expect(table).toHaveLength(5);
      expect(table[0].bonusHp).toBe(0);
      expect(table[0].bonusMp).toBe(0);
      expect(table[0].summary).not.toBe(table[4].summary);
    }
    // 기존 무티어 장비는 기본 2단계 수치(맹공의 공격 +3)와 동일
    expect(getEquipAffix('fierce').atk).toBe(3);
    expect(getEquipAffix('fierce', 1).atk).toBe(2);
    expect(getEquipAffix('fierce', 5).atk).toBe(9);
  });

  it('2) 감정 주문서(identify_scroll, 100 뎅)는 잡화 상점(32종)에만 등록되며 어떤 몬스터 드롭 테이블에도 포함되지 않는다', () => {
    const scrollItem = GameData.ITEMS[IDENTIFY_SCROLL_ITEM_ID];
    expect(scrollItem).toBeDefined();
    expect(scrollItem.name).toBe('감정 주문서');
    expect(scrollItem.price).toBe(IDENTIFY_SCROLL_SHOP_PRICE);
    expect(scrollItem.shopCategory).toBe('consumables');
    expect(CANONICAL_SHOP_CATALOG_PRICES[IDENTIFY_SCROLL_ITEM_ID]).toBe(100);
    expect(GameData.SHOP_CATALOG.consumables).toContain(IDENTIFY_SCROLL_ITEM_ID);

    const dropsRaw = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data', 'drops.json'), 'utf8')
    );
    const tables = dropsRaw.dropTables || dropsRaw.tables || dropsRaw;
    for (const entry of Object.values(tables)) {
      const list = Array.isArray(entry) ? entry : entry?.drops || entry?.entries || [];
      for (const row of list) {
        const dropItemId = row?.itemId || row?.id || row?.equipId || '';
        expect(dropItemId).not.toBe(IDENTIFY_SCROLL_ITEM_ID);
      }
    }
  });

  it('3) 감정 추첨은 중복 부옵션 없이 100% 유효 8종 접두 중 1종과 1~5단계(affix_tier)만 생성하며 구 부옵션 키는 정규화 시 제거된다', () => {
    let seed = 1234567;
    const nextRng = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (const slot of ['weapon', 'armor', 'ring1', 'necklace']) {
      for (const rarity of ['hero', 'legend']) {
        for (let i = 0; i < 40; i += 1) {
          const res = rollIdentifyEquipResult({
            rarity,
            slot,
            rng: nextRng
          });
          expect(res.identified).toBe(true);
          expect(EQUIP_AFFIX_IDS).toContain(res.affixId);
          expect(res.affixTier).toBeGreaterThanOrEqual(MIN_EQUIP_AFFIX_TIER);
          expect(res.affixTier).toBeLessThanOrEqual(MAX_EQUIP_AFFIX_TIER);
          expect(res.randomStats).toEqual({ affix_tier: res.affixTier });
        }
      }
    }

    // 구 부옵션 키(atk, bonusHp 등)는 전면 제거되고 affix_tier 1..5만 클램프 유지됨
    expect(
      sanitizeEquipRandomStats({ affix_tier: 99, atk: 7, bonusHp: 80 }, { identified: true })
    ).toEqual({ affix_tier: 5 });
    expect(
      sanitizeEquipRandomStats({ atk: 7, critPct: 4 }, { identified: true })
    ).toEqual({});
    expect(
      sanitizeEquipRandomStats({ affix_tier: 4 }, { identified: false })
    ).toEqual({});
  });

  it('4) 착용 장비의 접두 1~5단계 수치가 전투 능력치(calcPlayerStats)와 페이퍼돌에 정확히 단일 합산되며 미감정 장비는 제외된다', () => {
    const heroWithTier5 = {
      classId: 'knight',
      level: 50,
      equipment: {
        weapon: {
          uid: 'w1',
          templateId: 'sword_judgment',
          slot: 'weapon',
          rarity: 'legend',
          enchant: 0,
          identified: true,
          affixId: 'fierce',
          randomStats: { affix_tier: 5 } // 5단계 맹공의 = 공격 +9
        },
        armor: {
          uid: 'a1',
          templateId: 'armor_goldplate',
          slot: 'armor',
          rarity: 'legend',
          enchant: 0,
          identified: false, // 미감정이면 5단계 견고한(방어 +9)이 적용되지 않아야 함
          affixId: 'sturdy',
          randomStats: { affix_tier: 5 }
        }
      }
    };

    const agg = aggregateEquippedAffixModifiers(heroWithTier5.equipment);
    expect(agg.count).toBe(1);
    expect(agg.atk).toBe(9);
    expect(agg.def).toBe(0);

    const heroWithTier1 = {
      ...heroWithTier5,
      equipment: {
        ...heroWithTier5.equipment,
        weapon: { ...heroWithTier5.equipment.weapon, randomStats: { affix_tier: 1 } } // 1단계 맹공의 = 공격 +2
      }
    };

    const st5 = GameData.calcPlayerStats(heroWithTier5);
    const st1 = GameData.calcPlayerStats(heroWithTier1);
    expect(st5.atk - st1.atk).toBe(7); // +9 vs +2

    const doll = buildPaperDollModel(heroWithTier5, GameData.EQUIP_TEMPLATES, GameData.ENCHANT_RULES);
    expect(doll.bySlot.weapon.affix.tier).toBe(5);
    expect(doll.bySlot.weapon.affixBadgeText).toContain('5단계');
  });

  it('5) 미감정 장비 보호 규칙 및 엔드 콘텐츠 재연마 비용(영웅 10만 뎅 / 전설 50만 뎅)·티어 동시 리롤을 검증한다', () => {
    expect(HERO_REFORGE_CRONIA_COST).toBe(100000);
    expect(LEGEND_REFORGE_CRONIA_COST).toBe(500000);
    expect(REFORGE_COST_BY_RARITY.hero.croniaCost).toBe(100000);
    expect(REFORGE_COST_BY_RARITY.legend.croniaCost).toBe(500000);

    const reforged = rollReforgedEquipAffixWithTier({
      slot: 'weapon',
      rarity: 'legend',
      currentAffixId: 'fierce',
      rng: () => 0.88
    });
    expect(reforged.affixId).not.toBe('fierce');
    expect(reforged.affixTier).toBeGreaterThanOrEqual(1);
    expect(reforged.affixTier).toBeLessThanOrEqual(5);

    const unidHeroSword = {
      uid: 'u_hero_1',
      templateId: 'sword_oath',
      itemId: 'sword_oath',
      name: '맹세의 대검',
      slot: 'weapon',
      rarity: 'hero',
      grade: 'unique',
      identified: false,
      enchant: 0
    };
    const tpl = GameData.EQUIP_TEMPLATES.sword_oath;

    expect(
      shouldAutoSellDroppedEquip({
        tpl,
        identified: false,
        settings: { autoSellHero: true, autoSellProtectAffixed: false }
      })
    ).toBe(false);
    const batch = partitionBagEquipsForBatchSell([unidHeroSword], {
      rarities: ['hero'],
      protectAffixed: false,
      equipTemplates: GameData.EQUIP_TEMPLATES,
      itemsById: GameData.ITEMS
    });
    expect(batch.soldCount).toBe(0);

    const player = {
      classId: 'knight',
      level: 55,
      cur: 200000,
      consumables: { star_iron: 10, arcane_parchment_scrap: 10, identify_scroll: 2 },
      bagEquips: [unidHeroSword],
      equipCollection: []
    };
    expect(evaluateEquipReforge({ item: unidHeroSword, template: tpl, player }).code).toBe(
      'UNIDENTIFIED_EQUIP'
    );
    expect(
      evaluateCollectionRegistration({
        player,
        itemId: 'sword_oath',
        tier: 'base',
        targetUid: 'u_hero_1',
        itemsById: GameData.ITEMS
      }).code
    ).toBe('UNIDENTIFIED_EQUIP');

    const swapList = getCompatibleBagEquipsForSlot(
      player.bagEquips,
      'weapon',
      player,
      GameData.EQUIP_TEMPLATES
    );
    expect(swapList[0].canEquipNow).toBe(false);
    expect(swapList[0].blockReason).toContain('미감정');
    expect(evaluateEquipIdentify({ item: unidHeroSword, template: tpl, player }).canIdentify).toBe(
      true
    );
  });

  it('6) 감정 완료 직후 [전용 결과 팝업(최소~최대 수치 포함)] 및 [8종×5단계 수치표] HTML 렌더링과 Phase C29 SQL 정합성을 검증한다', () => {
    const popupModel = buildIdentifyResultPopupModel({
      uid: 'eq_pop_1',
      baseName: '심판의 대검',
      affixId: 'fierce',
      affixTier: 4,
      rarity: 'legend',
      enhance: 0,
      scrollRemaining: 7
    });
    expect(popupModel.minSummary).toBe('공격 +2');
    expect(popupModel.currentSummary).toBe('공격 +7');
    expect(popupModel.maxSummary).toBe('공격 +9');
    expect(popupModel.steps).toHaveLength(5);

    const popupHtml = buildIdentifyResultPopupHtml(popupModel);
    expect(popupHtml).toContain('data-identify-result-popup="true"');
    expect(popupHtml).toContain('최소 수치 (1단계)');
    expect(popupHtml).toContain('공격 +2');
    expect(popupHtml).toContain('공격 +7');
    expect(popupHtml).toContain('최대 수치 (5단계)');
    expect(popupHtml).toContain('공격 +9');

    const sampleIdentified = {
      uid: 'eq_max_test',
      templateId: 'sword_judgment',
      name: '심판의 대검',
      slot: 'weapon',
      rarity: 'legend',
      identified: true,
      affixId: 'fierce',
      enchant: 7,
      randomStats: { affix_tier: 5 }
    };
    const catalog = buildIdentifyRangeCodexCatalog({
      inspectItem: sampleIdentified,
      inspectTemplate: GameData.EQUIP_TEMPLATES.sword_judgment
    });
    expect(catalog.rows).toHaveLength(8);
    expect(catalog.inspectContext.affixTier).toBe(5);

    const tableHtml = buildEquipIdentifyRangeModalHtml({
      inspectItem: sampleIdentified,
      inspectTemplate: GameData.EQUIP_TEMPLATES.sword_judgment,
      player: { consumables: { identify_scroll: 5 } },
      isSafeZone: true
    });
    expect(tableHtml).toContain('data-identify-range-modal="true"');
    expect(tableHtml).toContain('1단계 (최소)');
    expect(tableHtml).toContain('5단계 (최대 MAX)');
    expect(tableHtml).toContain('100,000 뎅');
    expect(tableHtml).toContain('500,000 뎅');
    expect(tableHtml).toContain('★ 내 장비');

    const sqlPath = path.join(
      REPO_ROOT,
      'supabase',
      'migrations',
      '20270101233500_phase_c29_tiered_affix_identify_and_endgame_reforge.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sqlSrc = fs.readFileSync(sqlPath, 'utf8');
    expect(sqlSrc).toContain('create or replace function public.api_identify_equip(');
    expect(sqlSrc).toContain('create or replace function public.api_reforge_equip_affix(');
    expect(sqlSrc).toContain('v_cronia_cost := 500000;');
    expect(sqlSrc).toContain('v_cronia_cost := 100000;');
    expect(sqlSrc).toContain("'hero_reforge_cronia_cost', 100000");
    expect(sqlSrc).toContain("'legend_reforge_cronia_cost', 500000");
    expect(sqlSrc).toContain("notify pgrst, 'reload schema'");

    const engineLines = fs
      .readFileSync(path.join(REPO_ROOT, 'src', 'core', 'gameEngine.js'), 'utf8')
      .split(/\r?\n/).length;
    expect(engineLines).toBeLessThanOrEqual(200);
  });
});
