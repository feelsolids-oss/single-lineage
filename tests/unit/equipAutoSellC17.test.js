import { describe, it, expect, vi, afterEach } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import {
  normalizeEquipSellRarity,
  calcEquipSellPrice,
  resolveEnabledAutoSellRarities,
  shouldAutoSellDroppedEquip,
  partitionBagEquipsForBatchSell
} from '../../src/core/equipAutoSell.js';
import {
  sanitizeAutoSettings,
  serializeAutoSettings,
  deserializeAutoSettings
} from '../../src/core/autoSettingsStore.js';
import { normalizeAutoSettings } from '../../src/core/rules.js';
import { buildAutoPolicyPanelHtml } from '../../src/ui/autoPolicyPanel.js';
import { computeInventoryDomSignature } from '../../src/ui/inventoryScrollGuard.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';

describe('[Phase C17] 등급별 드롭 장비 자동 판매 & 가방 미강화(+0) 일괄 판매', () => {
  afterEach(() => {
    PowerSaveManager.exitPowerSave();
    vi.restoreAllMocks();
  });

  it('1) 등급 정규화·매입가 산출·전설/귀속/감정옵션 보호 불변식이 정확히 동작해야 한다', () => {
    expect(normalizeEquipSellRarity({ rarity: 'common' })).toBe('common');
    expect(normalizeEquipSellRarity({ rarity: 'rare' })).toBe('rare');
    expect(normalizeEquipSellRarity({ grade: 'unique' })).toBe('hero');
    expect(normalizeEquipSellRarity({ rarity: 'hero' })).toBe('hero');
    expect(normalizeEquipSellRarity({ grade: 'legendary' })).toBe('legend');
    expect(normalizeEquipSellRarity({ rarity: 'legend' })).toBe('legend');

    const bootsTpl = GameData.EQUIP_TEMPLATES.ar_boots_1;
    expect(
      calcEquipSellPrice({ templateId: 'ar_boots_1', enchant: 4 }, GameData.EQUIP_TEMPLATES)
    ).toBe((bootsTpl.sellPrice || 100) + 4 * 250);

    const allOn = {
      autoSellCommon: true,
      autoSellRare: true,
      autoSellHero: true,
      autoSellProtectAffixed: true
    };
    expect(resolveEnabledAutoSellRarities(allOn)).toEqual(['common', 'rare', 'hero']);

    // 일반·희귀·영웅 무옵션 드롭은 자동 판매
    expect(shouldAutoSellDroppedEquip({ tpl: GameData.EQUIP_TEMPLATES.ar_boots_1, settings: allOn })).toBe(true);
    expect(shouldAutoSellDroppedEquip({ tpl: GameData.EQUIP_TEMPLATES.boots_warden, settings: allOn })).toBe(true);
    expect(shouldAutoSellDroppedEquip({ tpl: GameData.EQUIP_TEMPLATES.gloves_wyrm_grip, settings: allOn })).toBe(true);

    // 전설 등급은 전 옵션 ON 이어도 절대 자동 판매 금지
    expect(
      shouldAutoSellDroppedEquip({
        tpl: GameData.EQUIP_TEMPLATES.neck_archwyrm_fang,
        settings: { ...allOn, autoSellProtectAffixed: false }
      })
    ).toBe(false);

    // 귀속 장비는 절대 자동 판매 금지
    expect(
      shouldAutoSellDroppedEquip({
        tpl: GameData.EQUIP_TEMPLATES.ar_boots_1,
        settings: allOn,
        isBound: true
      })
    ).toBe(false);

    // 감정 옵션 보호 ON(기본) 시 감정 장비 보호, OFF 시 자동 판매 허용
    expect(
      shouldAutoSellDroppedEquip({
        tpl: GameData.EQUIP_TEMPLATES.gloves_wyrm_grip,
        affixId: 'fierce',
        settings: allOn
      })
    ).toBe(false);
    expect(
      shouldAutoSellDroppedEquip({
        tpl: GameData.EQUIP_TEMPLATES.gloves_wyrm_grip,
        affixId: 'fierce',
        settings: { ...allOn, autoSellProtectAffixed: false }
      })
    ).toBe(true);
  });

  it('2) 밤새 자동사냥 시뮬레이션: 가방이 50/50 꽉 찬 상태에서도 220개 드롭 장비가 막힘 없이 즉시 크로니아로 자동 환전되어야 한다', () => {
    const player = GameData.createNewCharacter('밤샘파밍러', 'dark', '1234', '1111');
    player.level = 60;
    player.cur = 1000;
    player.gold = 1000;
    player.autoSettings = sanitizeAutoSettings({
      autoLoot: true,
      autoSellCommon: true,
      autoSellRare: true,
      autoSellHero: true,
      autoSellProtectAffixed: true
    });

    // 가방 50칸이 이미 꽉 찬 상태
    player.bagEquips = Array.from({ length: 50 }, (_, i) => ({
      ...GameData.instantiateEquip('ar_boots_1', 0),
      uid: `existing_${i}`
    }));

    const groundDrops = [];
    const dropPool = ['ar_boots_1', 'boots_warden', 'gloves_wyrm_grip'];
    let expectedGain = 0;
    for (let i = 0; i < 220; i += 1) {
      const templateId = dropPool[i % dropPool.length];
      expectedGain += calcEquipSellPrice({ templateId, enchant: 0 }, GameData.EQUIP_TEMPLATES);
      groundDrops.push({
        kind: 'equip',
        templateId,
        name: GameData.EQUIP_TEMPLATES[templateId].name,
        affixId: null,
        x: player.x,
        y: player.y
      });
    }

    const state = {
      player,
      groundDrops,
      groundDropsByMap: new Map(),
      callbacks: { onInventoryChanged: vi.fn(), onHudUpdate: vi.fn() }
    };
    const actions = { log: vi.fn() };
    const entities = createEntitiesDomain({ state, actions });

    while (state.groundDrops.length > 0) {
      const ok = entities.collectDrop(0);
      expect(ok).toBe(true);
    }

    expect(state.groundDrops).toHaveLength(0);
    expect(player.bagEquips).toHaveLength(50); // 가방 50칸 초과 0건
    expect(player.cur).toBe(1000 + expectedGain);
    expect(player.gold).toBe(player.cur);
  });

  it('3) 가방 일괄 판매(batchSellBagEquips)는 +1 이상 강화 장비·전설·귀속·감정 보호 장비를 완벽히 보존하고 +0 대상만 매각해야 한다', () => {
    const player = GameData.createNewCharacter('일괄정리러', 'knight', '1234', '1111');
    player.cur = 0;
    player.gold = 0;
    player.autoSettings = sanitizeAutoSettings({
      autoSellCommon: true,
      autoSellRare: true,
      autoSellHero: false,
      autoSellProtectAffixed: true
    });

    const common0 = { ...GameData.instantiateEquip('ar_boots_1', 0), uid: 'c0' };
    const rare0 = { ...GameData.instantiateEquip('boots_warden', 0), uid: 'r0' };
    const rareEnhanced = { ...GameData.instantiateEquip('boots_warden', 7), uid: 'r7' };
    const rareAffixed = { ...GameData.instantiateEquip('boots_warden', 0), uid: 'r_aff', affixId: 'vital' };
    const hero0 = { ...GameData.instantiateEquip('gloves_wyrm_grip', 0), uid: 'h0' };
    const legend0 = { ...GameData.instantiateEquip('neck_archwyrm_fang', 0), uid: 'l0' };

    player.bagEquips = [common0, rare0, rareEnhanced, rareAffixed, hero0, legend0];

    const saveSpy = vi.fn();
    const state = {
      player,
      derivedStats: GameData.calcPlayerStats(player),
      callbacks: { onInventoryChanged: vi.fn(), onHudUpdate: vi.fn() }
    };
    const combat = createCombatDomain({
      state,
      actions: { log: vi.fn(), saveCurrentCharacter: saveSpy }
    });

    const res = combat.batchSellBagEquips();
    expect(res.ok).toBe(true);
    expect(res.soldCount).toBe(2); // common0 + rare0 만 판매
    expect(res.byRarityCounts).toEqual({ common: 1, rare: 1, hero: 0 });

    const expectedGold =
      calcEquipSellPrice(common0, GameData.EQUIP_TEMPLATES) +
      calcEquipSellPrice(rare0, GameData.EQUIP_TEMPLATES);
    expect(player.cur).toBe(expectedGold);
    expect(player.bagEquips.map((e) => e.uid)).toEqual(['r7', 'r_aff', 'h0', 'l0']);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // 전설을 강제로 rarities에 넣어도 절대 팔리지 않아야 함
    const partLegendAttempt = partitionBagEquipsForBatchSell(player.bagEquips, {
      rarities: ['common', 'rare', 'hero', 'legend'],
      protectAffixed: false,
      maxEnhance: 0,
      equipTemplates: GameData.EQUIP_TEMPLATES
    });
    expect(partLegendAttempt.keptItems.map((e) => e.uid)).toEqual(['r7', 'l0']);
  });

  it('4) 오토 설정 저장소·패널 마크업(고정 px 0건)·인벤토리 스크롤 시그니처와 완벽히 정합해야 한다', () => {
    const custom = {
      autoSellCommon: true,
      autoSellRare: true,
      autoSellHero: false,
      autoSellProtectAffixed: false
    };
    const roundTrip = deserializeAutoSettings(serializeAutoSettings(custom));
    expect(roundTrip).toMatchObject(custom);
    expect(normalizeAutoSettings(custom)).toMatchObject(custom);

    const html = buildAutoPolicyPanelHtml(roundTrip);
    expect(html).toContain('chkAutoSellCommon');
    expect(html).toContain('chkAutoSellRare');
    expect(html).toContain('chkAutoSellHero');
    expect(html).toContain('chkAutoSellProtectAffixed');
    expect(html).toContain('btnAutoSellBagNow');
    expect(html).not.toMatch(/style="[^"]*\d+px/);

    const p = GameData.createNewCharacter('시그니처러', 'elf', '1234', '1111');
    const sigBefore = computeInventoryDomSignature(p);
    p.autoSettings.autoSellCommon = true;
    const sigAfter = computeInventoryDomSignature(p);
    expect(sigAfter).not.toBe(sigBefore);
  });
});
