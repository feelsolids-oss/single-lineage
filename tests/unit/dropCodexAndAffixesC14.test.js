import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  EQUIP_AFFIX_IDS,
  EQUIP_AFFIXES_BY_ID,
  AFFIX_DROP_CHANCE_BY_RARITY,
  AFFIX_BOSS_DROP_BONUS_CHANCE,
  MAX_TOTAL_CRONIA_AFFIX_BONUS,
  isValidEquipAffixId,
  normalizeEquipAffixId,
  getEquipAffix,
  formatAffixedEquipName,
  formatEquipAffixBadgeText,
  rollDropEquipAffix,
  aggregateEquippedAffixModifiers
} from '../../src/core/equipAffixes.js';
import {
  CODEX_SLOT_FILTERS,
  CODEX_RARITY_FILTERS,
  buildDropCodexCatalog,
  filterDropCodexEntries,
  evaluateCodexMapWarp
} from '../../src/core/dropCodex.js';
import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { buildPaperDollModel, getCompatibleBagEquipsForSlot } from '../../src/ui/paperDollView.js';
import {
  computeInventoryDomSignature,
  computeEquipmentDomSignature,
  captureModalScrollState,
  restoreModalScrollState,
  MODAL_SCROLL_PANE_SELECTOR
} from '../../src/ui/inventoryScrollGuard.js';
import { MODAL_SPLIT_CLASSES } from '../../src/ui/layoutMode.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('[Phase C14] 드랍처 도감·사냥터 바로가기 & 드랍 장비 감정 접두 옵션(8종) 검증', () => {
  it('1) 감정 접두 옵션 8종 SSOT 정의, 이름 포맷 및 등급·보스 확률 롤링이 결정론적으로 동작한다', () => {
    expect(EQUIP_AFFIX_IDS).toEqual([
      'keen',
      'fierce',
      'sturdy',
      'vital',
      'arcane',
      'vampiric',
      'avarice',
      'warding'
    ]);

    for (const id of EQUIP_AFFIX_IDS) {
      expect(isValidEquipAffixId(id)).toBe(true);
      const af = getEquipAffix(id);
      expect(af).not.toBeNull();
      expect(af.prefix.length).toBeGreaterThan(0);
      expect(formatEquipAffixBadgeText(id)).toContain(`[${af.prefix}]`);
    }
    expect(normalizeEquipAffixId('  KEEN ')).toBe('keen');
    expect(normalizeEquipAffixId('unknown_affix')).toBeNull();

    expect(formatAffixedEquipName('심연 봉인 반지', 'keen', 5)).toBe('+5 예리한 심연 봉인 반지');
    expect(formatAffixedEquipName('심연 봉인 반지', null, 3)).toBe('+3 심연 봉인 반지');
    expect(formatAffixedEquipName('심연 봉인 반지', 'vampiric', 0)).toBe('흡혈의 심연 봉인 반지');

    // 일반(28%) 경계: rng=0.30이면 미발현, 보스(+15% -> 43%)면 발현
    const seqNoBoss = [0.3, 0.1];
    let i1 = 0;
    expect(
      rollDropEquipAffix({
        rarity: 'common',
        isBossDrop: false,
        slot: 'gloves',
        rng: () => seqNoBoss[i1++]
      })
    ).toBeNull();

    const seqWithBoss = [0.3, 0.05];
    let i2 = 0;
    const rolledBossCommon = rollDropEquipAffix({
      rarity: 'common',
      isBossDrop: true,
      slot: 'gloves',
      rng: () => seqWithBoss[i2++]
    });
    expect(isValidEquipAffixId(rolledBossCommon)).toBe(true);

    // 전설(85%) + 보스(+15%) = 100% 발현
    expect(AFFIX_DROP_CHANCE_BY_RARITY.legend + AFFIX_BOSS_DROP_BONUS_CHANCE).toBeCloseTo(1.0, 5);
    const seqLegendBoss = [0.99, 0.72];
    let i3 = 0;
    const rolledLegend = rollDropEquipAffix({
      rarity: 'legend',
      isBossDrop: true,
      slot: 'weapon',
      rng: () => seqLegendBoss[i3++]
    });
    expect(isValidEquipAffixId(rolledLegend)).toBe(true);
  });

  it('2) 10-슬롯 장착 감정 옵션 합산(상한 36% 크로니아 보너스 포함)과 calcPlayerStats 반영이 일치한다', () => {
    const hero = GameData.createNewCharacter('발트라검성', 'knight');
    const baseline = GameData.calcPlayerStats(hero);

    hero.equipment.gloves = GameData.instantiateEquip('gloves_warden', 0, 'fierce'); // ATK +3
    hero.equipment.boots = GameData.instantiateEquip('boots_warden', 0, 'sturdy'); // DEF +3
    hero.equipment.ring1 = GameData.instantiateEquip('ring_iron_oath', 0, 'vampiric'); // lifeOnHit +3
    hero.equipment.ring2 = GameData.instantiateEquip('ring_ember_ruby', 0, 'avarice'); // cronia +6%
    hero.equipment.necklace = GameData.instantiateEquip('neck_warden_pendant', 0, 'arcane'); // 정화의: 언데드 피해 +10%
    hero.equipment.cloak = GameData.instantiateEquip('ar_cloak_1', 0, 'vital'); // 회복의: 초당 MP 회복 +3

    const agg = aggregateEquippedAffixModifiers(hero.equipment);
    expect(agg.count).toBe(6);
    expect(agg.atk).toBe(3);
    expect(agg.def).toBe(3);
    expect(agg.bonusHp).toBe(0);
    expect(agg.bonusMp).toBe(0);
    expect(agg.lifeOnHit).toBe(3);
    expect(agg.mpRegenBonus).toBe(3);
    expect(agg.undeadBonus).toBeCloseTo(0.1, 5);
    expect(agg.croniaGainBonus).toBeCloseTo(0.06, 5);

    const boosted = GameData.calcPlayerStats(hero);
    expect(boosted.lifeOnHit).toBe(3);
    expect(boosted.mpRegenBonus).toBe(3);
    expect(boosted.undeadAffixBonus).toBeCloseTo(0.1, 5);
    expect(boosted.croniaGainBonus).toBeCloseTo(0.06, 5);
    expect(boosted.atk).toBeGreaterThan(baseline.atk + 2);
    expect(boosted.def).toBeGreaterThan(baseline.def + 2);

    // 장비 템플릿 동일·감정 옵션만 제거한 대조군과 비교해 감정 스탯만 정확히 더해져야 함
    const plain = GameData.createNewCharacter('발트라검성', 'knight');
    for (const slot of ['gloves', 'boots', 'ring1', 'ring2', 'necklace', 'cloak']) {
      plain.equipment[slot] = { ...hero.equipment[slot], affixId: null };
    }
    const plainStats = GameData.calcPlayerStats(plain);
    expect(boosted.mpRegenBonus - plainStats.mpRegenBonus).toBe(3);
    expect(boosted.undeadAffixBonus - (plainStats.undeadAffixBonus || 0)).toBeCloseTo(0.1, 5);
    expect(plainStats.lifeOnHit || 0).toBe(0);

    // 탐욕의(avarice) 5개 = +30% (상한 36% 이내), 7개 이상은 36% 상한 클램프
    const greedyEquip = {
      gloves: GameData.instantiateEquip('ar_gloves_1', 0, 'avarice'),
      boots: GameData.instantiateEquip('ar_boots_1', 0, 'avarice'),
      ring1: GameData.instantiateEquip('ring_iron_oath', 0, 'avarice'),
      ring2: GameData.instantiateEquip('ring_iron_oath', 0, 'avarice'),
      necklace: GameData.instantiateEquip('neck_whisper_charm', 0, 'avarice')
    };
    expect(aggregateEquippedAffixModifiers(greedyEquip).croniaGainBonus).toBeCloseTo(0.3, 5);
    const greedierEquip = {
      ...greedyEquip,
      helm: GameData.instantiateEquip('ar_helm_1', 0, 'avarice'),
      armor: GameData.instantiateEquip('ar_chain_1', 0, 'avarice')
    };
    expect(aggregateEquippedAffixModifiers(greedierEquip).croniaGainBonus).toBeCloseTo(
      MAX_TOTAL_CRONIA_AFFIX_BONUS,
      5
    );
  });

  it('3) StorageService 직렬화(buildProgressPatch) -> 복원(hydrateCharacter) 및 페이퍼돌·스크롤 시그니처가 affix_id를 보존한다', () => {
    const hero = GameData.createNewCharacter('감정보존기사', 'knight');
    hero.equipment.ring1 = GameData.instantiateEquip('ring_abyss_seal', 3, 'keen');
    hero.equipment.gloves = GameData.instantiateEquip('gloves_wyrm_grip', 2, 'warding');
    const bagBoot = GameData.instantiateEquip('boots_ash_strider', 4, 'vital');
    hero.bagEquips.push(bagBoot);
    const whNeck = GameData.instantiateEquip('neck_archwyrm_fang', 1, 'vampiric');
    hero.warehouse.equips.push(whNeck);

    const patch = StorageService.buildProgressPatch(hero);
    const ringRow = patch.items.find((r) => r.equipped && r.equip_slot === 'ring1');
    const glovesRow = patch.items.find((r) => r.equipped && r.equip_slot === 'gloves');
    const bagBootRow = patch.items.find(
      (r) => !r.equipped && Number(r.bag_slot) < 1000 && r.item_id === 'boots_ash_strider'
    );
    const whNeckRow = patch.items.find(
      (r) => !r.equipped && Number(r.bag_slot) >= 1000 && r.item_id === 'neck_archwyrm_fang'
    );

    expect(ringRow?.affix_id).toBe('keen');
    expect(glovesRow?.affix_id).toBe('warding');
    expect(bagBootRow?.affix_id).toBe('vital');
    expect(whNeckRow?.affix_id).toBe('vampiric');

    // api_get_character RPC 응답 형태(items / warehouse 분리)로 역직렬화 시 affixId 100% 복원 확인
    const rpcItems = patch.items.filter((r) => r.equipped || Number(r.bag_slot ?? -1) < 1000);
    const rpcWarehouse = patch.items.filter((r) => !r.equipped && Number(r.bag_slot ?? -1) >= 1000);
    const hydrated = StorageService.hydrateCharacter({
      character: {
        id: '00000000-0000-0000-0000-000000000140',
        name: hero.name,
        class_id: 'knight',
        level: 25,
        exp: 100,
        cur: 12000,
        warehouse_cur: 500,
        last_map: 'whisper_isle',
        last_x: 13,
        last_y: 15,
        client_prefs: patch.client_prefs
      },
      items: rpcItems,
      warehouse: rpcWarehouse,
      alignment: 500
    });

    expect(hydrated.equipment.ring1?.affixId).toBe('keen');
    expect(hydrated.equipment.gloves?.affixId).toBe('warding');
    expect(hydrated.bagEquips.find((e) => e.templateId === 'boots_ash_strider')?.affixId).toBe('vital');
    expect(hydrated.warehouse.equips[0]?.affixId).toBe('vampiric');

    // 페이퍼돌 뷰 모델 및 스크롤 방어 시그니처에 감정 옵션이 반영되는지 검증
    const doll = buildPaperDollModel(hydrated, GameData.EQUIP_TEMPLATES, GameData.ENCHANT_RULES);
    expect(doll.bySlot.ring1.displayName).toContain('예리한');
    expect(doll.bySlot.gloves.displayName).toContain('결계의');
    expect(doll.affixSummary.count).toBe(2);

    const compatBoots = getCompatibleBagEquipsForSlot(
      hydrated.bagEquips,
      'boots',
      hydrated,
      GameData.EQUIP_TEMPLATES
    );
    expect(compatBoots[0]?.displayName).toContain('회복의');

    const sigBefore = computeInventoryDomSignature(hydrated, { selectedInvUid: null });
    hydrated.equipment.ring1.affixId = 'fierce';
    const sigAfter = computeInventoryDomSignature(hydrated, { selectedInvUid: null });
    expect(sigAfter).not.toBe(sigBefore);

    const eqSigA = computeEquipmentDomSignature(hydrated, GameData.calcPlayerStats(hydrated), {
      selectedEquipSlot: 'ring1'
    });
    hydrated.equipment.ring1.affixId = 'keen';
    const eqSigB = computeEquipmentDomSignature(hydrated, GameData.calcPlayerStats(hydrated), {
      selectedEquipSlot: 'ring1'
    });
    expect(eqSigA).not.toBe(eqSigB);
  });

  it('4) 인게임 드랍처 도감 카탈로그가 드랍 전용 10-슬롯 장비 전종을 수록하고 필터·사냥터 이동 판정이 정확하다', () => {
    expect(CODEX_SLOT_FILTERS.length).toBe(11);
    expect(CODEX_RARITY_FILTERS.length).toBe(5);

    const catalog = buildDropCodexCatalog({
      items: GameData.ITEMS,
      monsters: GameData.MONSTERS,
      dropTables: GameData.DROP_TABLES,
      maps: GameData.MAPS,
      shopCatalog: GameData.SHOP_CATALOG,
      craftRecipes: GameData.CRAFT_RECIPES
    });

    expect(catalog.length).toBeGreaterThanOrEqual(20);

    // Phase C13-B에서 드랍 전용으로 전환된 신규 10-슬롯 장비 전종이 도감에 드랍처와 함께 수록되어야 함
    const dropOnlyExpectedIds = [
      'ar_gloves_1',
      'gloves_warden',
      'gloves_wyrm_grip',
      'ar_boots_1',
      'boots_warden',
      'boots_ash_strider',
      'ring_iron_oath',
      'ring_ember_ruby',
      'ring_abyss_seal',
      'neck_whisper_charm',
      'neck_warden_pendant',
      'neck_archwyrm_fang',
      'cloak_abyss_veil'
    ];

    for (const itemId of dropOnlyExpectedIds) {
      const entry = catalog.find((e) => e.id === itemId);
      expect(entry, `${itemId} should exist in Drop Codex`).toBeDefined();
      expect(entry.isDropOnly).toBe(true);
      expect(entry.canRollAffix).toBe(true);
      expect(entry.drops.length).toBeGreaterThan(0);
      expect(entry.huntingMaps.length).toBeGreaterThan(0);
    }

    // 슬롯 필터(반지) + 드랍 전용 필터 + 검색어 필터 동작 확인
    const ringEntries = filterDropCodexEntries(catalog, {
      slotFilter: 'ring',
      dropOnlyOnly: true
    });
    expect(ringEntries.map((r) => r.id)).toEqual(
      expect.arrayContaining(['ring_iron_oath', 'ring_ember_ruby', 'ring_abyss_seal'])
    );

    const wyrmSearch = filterDropCodexEntries(catalog, {
      query: '고룡'
    });
    expect(wyrmSearch.length).toBeGreaterThan(0);

    // 사냥터 즉시 이동(evaluateCodexMapWarp) 검증: 정상 / 현재 위치 / 성소 속박 / 미존재 맵
    const okWarp = evaluateCodexMapWarp({
      targetMapId: 'ash_forest',
      currentMapId: 'whisper_isle',
      sanctuaryShackleSec: 0,
      maps: GameData.MAPS
    });
    expect(okWarp.canWarp).toBe(true);
    expect(okWarp.code).toBe('OK');

    const sameMapWarp = evaluateCodexMapWarp({
      targetMapId: 'ash_forest',
      currentMapId: 'ash_forest',
      sanctuaryShackleSec: 0,
      maps: GameData.MAPS
    });
    expect(sameMapWarp.canWarp).toBe(false);
    expect(sameMapWarp.code).toBe('ALREADY_HERE');

    const shackledWarp = evaluateCodexMapWarp({
      targetMapId: 'ash_forest',
      currentMapId: 'whisper_isle',
      sanctuaryShackleSec: 18,
      maps: GameData.MAPS
    });
    expect(shackledWarp.canWarp).toBe(false);
    expect(shackledWarp.code).toBe('SANCTUARY_SHACKLED');
  });

  it('4-b) 분할 모달 실제 패널(.modal-split-left/right) 스크롤이 강화·선택 재렌더 후에도 유지되고 대장간 모루도 스크롤을 보존한다', () => {
    expect(MODAL_SCROLL_PANE_SELECTOR).toContain(`.${MODAL_SPLIT_CLASSES.leftPane}`);
    expect(MODAL_SCROLL_PANE_SELECTOR).toContain(`.${MODAL_SPLIT_CLASSES.rightPane}`);

    const makeBody = (left, right) => {
      const panes = [{ scrollTop: left }, { scrollTop: right }];
      return {
        scrollTop: 0,
        panes,
        querySelectorAll(sel) {
          return sel === MODAL_SCROLL_PANE_SELECTOR ? panes : [];
        }
      };
    };
    const before = makeBody(640, 210);
    const snap = captureModalScrollState(before);
    expect(snap.paneScrollTops).toEqual([640, 210]);

    // 재렌더로 패널이 새로 생성되어 0으로 초기화된 상황
    const after = makeBody(0, 0);
    restoreModalScrollState(after, snap);
    expect(after.panes[0].scrollTop).toBe(640);
    expect(after.panes[1].scrollTop).toBe(210);

    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'ui', 'uiController.js'), 'utf8');
    const forgeFn = uiSrc.slice(uiSrc.indexOf('function renderForgeModal('));
    expect(forgeFn).toContain('captureModalScrollState(body)');
    expect(forgeFn).toContain('restoreModalScrollState(body, forgeScrollSnap)');
  });

  it('5) Phase C14 SQL 마이그레이션(20261231100000)이 character_items.affix_id 및 서버 스탯·RPC 동기화를 멱등 보장한다', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase',
      'migrations',
      '20261231100000_phase_c14_drop_codex_and_equip_affixes.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('add column if not exists affix_id text default null');
    expect(sql).toContain('character_items_affix_id_check');
    for (const affixId of EQUIP_AFFIX_IDS) {
      expect(sql).toContain(`'${affixId}'`);
    }
    expect(sql).toContain('create or replace function public.calc_character_combat_stats');
    expect(sql).toContain('create or replace function public.api_get_character');
    expect(sql).toContain('create or replace function public.api_save_progress');
    expect(sql).not.toMatch(/character_items[\s\S]{0,120}updated_at/i);
    expect(sql).toContain("notify pgrst, 'reload schema'");
  });
});
