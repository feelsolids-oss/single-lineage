import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { CANONICAL_SHOP_CATALOG_PRICES } from '../../src/core/shopPurchase.js';
import {
  IDENTIFY_SCROLL_ITEM_ID,
  IDENTIFY_SCROLL_SHOP_PRICE,
  REROLL_SUB_STATS_ENABLED,
  RANDOM_STAT_SPECS_BY_KEY,
  isEquipIdentified,
  shouldDropUnidentified,
  getRandomStatRange,
  sanitizeEquipRandomStats,
  rollIdentifyEquipResult,
  formatIdentifiedEquipDisplayName,
  aggregateEquippedRandomStats,
  evaluateEquipIdentify,
  buildIdentifyRangeCodexCatalog
} from '../../src/core/equipIdentify.js';
import {
  shouldAutoSellDroppedEquip,
  partitionBagEquipsForBatchSell
} from '../../src/core/equipAutoSell.js';
import { evaluateEquipReforge } from '../../src/core/equipLockAndReforge.js';
import { evaluateCollectionRegistration } from '../../src/core/equipCollection.js';
import { buildPaperDollModel, getCompatibleBagEquipsForSlot } from '../../src/ui/paperDollView.js';
import { buildEquipIdentifyRangeModalHtml } from '../../src/ui/equipIdentifyRangePanel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('[Phase C28] 영웅 이상 미감정 드롭 · 상점 전용 감정 주문서 · A안(접두 8종 + 부옵션 1~4줄) · 최소~최대 능력치 전용 창', () => {
  it('1) 미감정 드롭 대상은 영웅(unique/hero)·전설(legend/legendary) 등급만 해당하며 기존 세이브 장비는 감정 완료로 호환된다', () => {
    expect(shouldDropUnidentified({ rarity: 'common', grade: 'common' })).toBe(false);
    expect(shouldDropUnidentified({ rarity: 'rare', grade: 'rare' })).toBe(false);
    expect(shouldDropUnidentified({ rarity: 'hero', grade: 'unique' })).toBe(true);
    expect(shouldDropUnidentified({ rarity: 'unique', grade: 'unique' })).toBe(true);
    expect(shouldDropUnidentified({ rarity: 'legend', grade: 'legendary' })).toBe(true);

    // 기존 세이브 장비(identified 필드 없음)는 100% 감정 완료(true)로 호환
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
  });

  it('2) 감정 주문서(identify_scroll, 100 뎅)는 잡화 상점(32종)에만 등록되며 어떤 몬스터 드롭 테이블에도 포함되지 않는다', () => {
    const scrollItem = GameData.ITEMS[IDENTIFY_SCROLL_ITEM_ID];
    expect(scrollItem).toBeDefined();
    expect(scrollItem.name).toBe('감정 주문서');
    expect(scrollItem.price).toBe(IDENTIFY_SCROLL_SHOP_PRICE);
    expect(scrollItem.shopCategory).toBe('consumables');
    expect(scrollItem.stackable).toBe(true);
    expect(CANONICAL_SHOP_CATALOG_PRICES[IDENTIFY_SCROLL_ITEM_ID]).toBe(100);
    expect(GameData.SHOP_CATALOG.consumables).toContain(IDENTIFY_SCROLL_ITEM_ID);

    // 몬스터 드롭 테이블(data/drops.json) 전수 검사 — 상점 단독 판매 검증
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

  it('3) A안 감정 추첨은 기존 8종 접두와 부위·등급별 최소~최대 범위 내 중복 없는 1~4줄 상세 부옵션을 생성한다', () => {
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
          const keys = Object.keys(res.randomStats);
          if (rarity === 'hero') {
            expect(keys.length).toBeGreaterThanOrEqual(1);
            expect(keys.length).toBeLessThanOrEqual(4);
          } else {
            expect(keys.length).toBeGreaterThanOrEqual(2);
            expect(keys.length).toBeLessThanOrEqual(4);
          }
          expect(new Set(keys).size).toBe(keys.length);

          for (const k of keys) {
            const val = res.randomStats[k];
            const range = getRandomStatRange(k, slot, rarity);
            expect(range).not.toBeNull();
            expect(Number.isInteger(val)).toBe(true);
            expect(val).toBeGreaterThanOrEqual(range.min);
            expect(val).toBeLessThanOrEqual(range.max);
          }
        }
      }
    }

    // 비정상 입력 클램프 및 미감정 시 빈 객체 강제
    expect(
      sanitizeEquipRandomStats({ atk: 999, critPct: 99, hackKey: 50 }, { identified: true })
    ).toEqual({
      atk: RANDOM_STAT_SPECS_BY_KEY.atk.maxCap,
      critPct: RANDOM_STAT_SPECS_BY_KEY.critPct.maxCap
    });
    expect(
      sanitizeEquipRandomStats({ atk: 5 }, { identified: false })
    ).toEqual({});
  });

  it('4) 착용 장비의 상세 부옵션이 전투 파생 능력치(calcPlayerStats) 및 페이퍼돌 모델에 정확히 합산되며 미감정 장비는 적용되지 않는다', () => {
    const baseHero = {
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
          randomStats: { atk: 6, bonusHp: 70, critPct: 4, lifeOnHit: 3 }
        },
        armor: {
          uid: 'a1',
          templateId: 'armor_goldplate',
          slot: 'armor',
          rarity: 'legend',
          enchant: 0,
          identified: false, // 미감정 상태면 접두/부옵션이 합산되면 안 됨
          affixId: 'sturdy',
          randomStats: { def: 7, bonusHp: 100 }
        }
      }
    };

    const agg = aggregateEquippedRandomStats(baseHero.equipment);
    expect(agg.itemCount).toBe(1);
    expect(agg.lineCount).toBe(4);
    expect(agg.atk).toBe(6);
    expect(agg.def).toBe(0);
    expect(agg.bonusHp).toBe(70);
    expect(agg.critBonus).toBeCloseTo(0.04, 4);
    expect(agg.lifeOnHit).toBe(3);

    const withoutSubStats = {
      ...baseHero,
      equipment: {
        ...baseHero.equipment,
        weapon: { ...baseHero.equipment.weapon, randomStats: {} }
      }
    };
    const stWith = GameData.calcPlayerStats(baseHero);
    const stWithout = GameData.calcPlayerStats(withoutSubStats);
    expect(stWith.atk - stWithout.atk).toBe(6);
    expect(stWith.maxHp - stWithout.maxHp).toBe(70);
    expect(stWith.lifeOnHit - stWithout.lifeOnHit).toBe(3);

    const doll = buildPaperDollModel(baseHero, GameData.EQUIP_TEMPLATES, GameData.ENCHANT_RULES);
    expect(doll.randomStatsSummaryAll.itemCount).toBe(1);
    expect(doll.bySlot.weapon.randomStatLines).toHaveLength(4);
  });

  it('5) 미감정 장비 보호(자동판매·일괄판매·접두재연마·도감소모·착용 차단) 및 부옵션 리롤 유예 규칙을 검증한다', () => {
    expect(REROLL_SUB_STATS_ENABLED).toBe(false);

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

    // 1) 드롭 자동 판매 및 가방 +0 일괄 판매에서 미감정 영웅 장비 100% 보호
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
    expect(batch.keptItems).toHaveLength(1);

    // 2) 접두 재연마, 도감 등록, 페이퍼돌 장착 차단
    const player = {
      classId: 'knight',
      level: 55,
      cur: 100000,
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

    // 3) 감정 가능 여부 판정 및 이미 감정 완료된 장비의 재감정(리롤) 차단
    const canIdEval = evaluateEquipIdentify({ item: unidHeroSword, template: tpl, player });
    expect(canIdEval.canIdentify).toBe(true);
    expect(canIdEval.scrollOwned).toBe(2);

    const identifiedEval = evaluateEquipIdentify({
      item: { ...unidHeroSword, identified: true, randomStats: { atk: 3 } },
      template: tpl,
      player
    });
    expect(identifiedEval.canIdentify).toBe(false);
    expect(identifiedEval.code).toBe('ALREADY_IDENTIFIED');
  });

  it('6) 신설 [감정 능력치 최소~최대 수치표] 전용 창 뷰 모델·HTML 렌더링 및 Phase C28 SQL 마이그레이션 정합성을 검증한다', () => {
    const sampleIdentified = {
      uid: 'eq_max_test',
      templateId: 'sword_judgment',
      name: '심판의 성검',
      slot: 'weapon',
      rarity: 'legend',
      identified: true,
      affixId: 'keen',
      enchant: 7,
      randomStats: { atk: 7, critPct: 5 }
    };

    const catalog = buildIdentifyRangeCodexCatalog({
      slotGroupFilter: 'weapon',
      rarityFilter: 'all',
      inspectItem: sampleIdentified,
      inspectTemplate: GameData.EQUIP_TEMPLATES.sword_judgment
    });
    expect(catalog.sections).toHaveLength(1);
    expect(catalog.sections[0].groupId).toBe('weapon');
    expect(catalog.inspectContext.formattedLines[0].isMaxRoll).toBe(true);

    const html = buildEquipIdentifyRangeModalHtml({
      slotGroupFilter: 'all',
      rarityFilter: 'all',
      inspectItem: sampleIdentified,
      inspectTemplate: GameData.EQUIP_TEMPLATES.sword_judgment,
      player: { consumables: { identify_scroll: 5 } },
      isSafeZone: true
    });
    expect(html).toContain('data-identify-range-modal="true"');
    expect(html).toContain('도라의 잡화 상점 단독 판매 (100 뎅)');
    expect(html).toContain('★ MAX 최고옵');
    expect(html).toContain('추후 상위 엔드 콘텐츠');

    // SQL 마이그레이션 검증
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase',
      'migrations',
      '20270101214000_phase_c28_unidentified_hero_gear_and_identify_rpc.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sqlSrc = fs.readFileSync(sqlPath, 'utf8');
    expect(sqlSrc).toContain('create or replace function public.api_identify_equip(');
    expect(sqlSrc).toContain("'shop_catalog_count', 32");
    expect(sqlSrc).toContain("'identify_sub_stat_reroll_enabled', false");
    expect(sqlSrc).toContain("notify pgrst, 'reload schema'");

    // gameEngine.js 200줄 이하 파사드 계약 유지 검증
    const engineLines = fs
      .readFileSync(path.join(REPO_ROOT, 'src', 'core', 'gameEngine.js'), 'utf8')
      .split(/\r?\n/).length;
    expect(engineLines).toBeLessThanOrEqual(200);
  });
});
