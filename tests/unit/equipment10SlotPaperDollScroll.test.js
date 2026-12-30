import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EQUIPMENT_SLOT_ORDER,
  PAPERDOLL_LEFT_SLOTS,
  PAPERDOLL_RIGHT_SLOTS,
  createEmptyEquipmentMap,
  normalizeEquipmentMap,
  getCanonicalItemSlot,
  canItemFitEquipSlot,
  resolveTargetEquipSlot,
  getEquipmentSlotLabel
} from '../../src/core/equipmentSlots.js';
import { GameData } from '../../src/data/gameData.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { StorageService } from '../../src/net/storage.js';
import { UI_ICON_KEYS } from '../../src/gfx/uiAtlas.js';
import {
  captureModalScrollState,
  restoreModalScrollState,
  resetModalScrollToTop,
  computeInventoryDomSignature,
  tryPatchInventoryCurrencyOnly,
  computeEquipmentDomSignature
} from '../../src/ui/inventoryScrollGuard.js';
import {
  PAPERDOLL_CONNECTOR_LINES,
  buildPaperDollModel,
  getCompatibleBagEquipsForSlot
} from '../../src/ui/paperDollView.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[Phase C13] 10-슬롯 장비 확장 · 인벤토리 스크롤 고정 가드 · 캐릭터 페이퍼돌 장비창', () => {
  it('1) 10-슬롯 SSOT(무기·보조·투구·갑옷·망토·장갑·부츠·반지1·반지2·목걸이)와 스마트 반지 슬롯 배정이 정확히 동작해야 한다', () => {
    expect(EQUIPMENT_SLOT_ORDER).toEqual([
      'weapon',
      'sub',
      'helm',
      'armor',
      'cloak',
      'gloves',
      'boots',
      'ring1',
      'ring2',
      'necklace'
    ]);
    expect(PAPERDOLL_LEFT_SLOTS).toHaveLength(5);
    expect(PAPERDOLL_RIGHT_SLOTS).toHaveLength(5);
    expect(new Set([...PAPERDOLL_LEFT_SLOTS, ...PAPERDOLL_RIGHT_SLOTS]).size).toBe(10);

    const eqMap = createEmptyEquipmentMap();
    expect(Object.keys(eqMap)).toEqual(EQUIPMENT_SLOT_ORDER);

    // 반지 2슬롯 스마트 배정: 빈 상태 -> ring1, ring1 점유 -> ring2, 선호 슬롯 지정 시 우선
    const ringItem = { templateId: 'ring_iron_oath', slot: 'ring' };
    expect(canItemFitEquipSlot(ringItem, 'ring1')).toBe(true);
    expect(canItemFitEquipSlot(ringItem, 'ring2')).toBe(true);
    expect(canItemFitEquipSlot(ringItem, 'necklace')).toBe(false);

    expect(resolveTargetEquipSlot(ringItem, eqMap)).toBe('ring1');
    eqMap.ring1 = { uid: 'r1', templateId: 'ring_iron_oath', slot: 'ring1' };
    expect(resolveTargetEquipSlot(ringItem, eqMap)).toBe('ring2');
    expect(resolveTargetEquipSlot(ringItem, eqMap, 'ring1')).toBe('ring1');

    // 레거시 망토/부츠 슬롯 이관 검증
    expect(getCanonicalItemSlot('ar_cloak_1', 'sub', { equipped: true })).toBe('cloak');
    expect(getCanonicalItemSlot('ar_mcloak_1', 'sub', { equipped: true })).toBe('cloak');
    expect(getCanonicalItemSlot('cloak_ward', 'sub', { equipped: false })).toBe('cloak');
    expect(getCanonicalItemSlot('ar_boots_1', 'sub', { equipped: true })).toBe('boots');
    expect(getEquipmentSlotLabel('ring1')).toBe('반지 1');
    expect(getEquipmentSlotLabel('ring2')).toBe('반지 2');
    expect(getEquipmentSlotLabel('necklace')).toBe('목걸이');
  });

  it('2) 신규 12종 장비가 모든 10개 슬롯과 아틀라스 아이콘 키(155개)에 완전 정합하고 실제 장착·교체·해제 및 스탯 합산이 동작해야 한다', () => {
    const iconSet = new Set(UI_ICON_KEYS);
    for (const tpl of Object.values(GameData.EQUIP_TEMPLATES)) {
      const iconKey = tpl.iconType || tpl.sprite;
      expect(iconSet.has(iconKey), `Missing icon key ${iconKey} for ${tpl.id}`).toBe(true);
    }

    const ch = GameData.createNewCharacter('테스터기사', 'knight', '1234', '1111');
    ch.level = 60;
    expect(Object.keys(ch.equipment)).toEqual(EQUIPMENT_SLOT_ORDER);

    // 신규 6부위(망토·장갑·부츠·반지1·반지2·목걸이) 아이템을 가방에 넣고 모두 장착
    const testIds = [
      'cloak_abyss_veil',
      'gloves_wyrm_grip',
      'boots_ash_strider',
      'ring_ember_ruby',
      'ring_abyss_seal',
      'neck_archwyrm_fang'
    ];
    for (const id of testIds) {
      ch.bagEquips.push(GameData.instantiateEquip(id, 4));
    }

    // serialize/hydrate 왕복 무결성 + 레거시 sub->cloak 이관 검증
    const legacyEquip = normalizeEquipmentMap({
      weapon: ch.equipment.weapon,
      sub: GameData.instantiateEquip('ar_cloak_1', 2)
    });
    expect(legacyEquip.cloak?.templateId).toBe('ar_cloak_1');
    expect(legacyEquip.sub).toBeNull();

    const patch = StorageService.buildProgressPatch(ch);
    const serialized = patch.items;
    expect(Array.isArray(serialized)).toBe(true);
    expect(serialized.some((row) => row.item_id === 'ring_abyss_seal' && row.equip_slot === 'ring')).toBe(true);

    // combat 도메인 실전 장착·스탯 반영 테스트 (equipItemFromBag / unequipSlot)
    const state = {
      player: ch,
      derivedStats: GameData.calcPlayerStats(ch),
      callbacks: { onInventoryChanged: () => {}, onHudUpdate: () => {} },
      activeSecretCode: '1234',
      activePin: '1111'
    };
    const actions = { log: () => {}, saveCurrentCharacter: () => {} };
    const combat = createCombatDomain({ state, actions });
    combat.recalcStats();

    const baseAtk = state.derivedStats.atk;
    const baseDef = state.derivedStats.def;
    const baseMaxHp = state.derivedStats.maxHp;

    const bagUids = state.player.bagEquips.map((e) => e.uid);
    for (const uid of bagUids) {
      const r = combat.equipItemFromBag(uid);
      expect(r.ok).toBe(true);
    }

    expect(state.player.equipment.cloak?.templateId).toBe('cloak_abyss_veil');
    expect(state.player.equipment.gloves?.templateId).toBe('gloves_wyrm_grip');
    expect(state.player.equipment.boots?.templateId).toBe('boots_ash_strider');
    expect(state.player.equipment.ring1?.templateId).toBe('ring_ember_ruby');
    expect(state.player.equipment.ring2?.templateId).toBe('ring_abyss_seal');
    expect(state.player.equipment.necklace?.templateId).toBe('neck_archwyrm_fang');
    expect(state.derivedStats.atk).toBeGreaterThan(baseAtk);
    expect(state.derivedStats.def).toBeGreaterThan(baseDef);
    expect(state.derivedStats.maxHp).toBeGreaterThan(baseMaxHp);

    // 반지 2 해제 시 가방으로 canonical 'ring' 슬롯으로 복귀해야 한다
    combat.unequipSlot('ring2');
    expect(state.player.equipment.ring2).toBeNull();
    const returnedRing = state.player.bagEquips.find((e) => e.templateId === 'ring_abyss_seal');
    expect(returnedRing).toBeDefined();
    expect(returnedRing.slot).toBe('ring');

    // 특정 슬롯(ring2) 지정 재장착 가능
    const reEquip = combat.equipItemFromBag(returnedRing.uid, 'ring2');
    expect(reEquip.ok).toBe(true);
    expect(state.player.equipment.ring2?.templateId).toBe('ring_abyss_seal');
  });

  it('3) 인벤토리 스크롤 가드: 크로니아만 변동할 때 DOM 시그니처가 불변이어서 스크롤이 리셋되지 않고, 재렌더 시에도 scrollTop이 복원되어야 한다', () => {
    const player = GameData.createNewCharacter('스크롤테스터', 'elf', '1234', '1111');
    player.cur = 1000;
    player.gold = 1000;

    const sig1 = computeInventoryDomSignature(player, {
      selectedInvUid: null,
      enchantPendingScrollId: null,
      feedbackText: '',
      isSplitModal: true
    });

    // 1~2초마다 발생하는 자동사냥 크로니아/경험치 획득 시뮬레이션
    player.cur = 1480;
    player.gold = 1480;
    player.exp += 250;
    player.hp = Math.max(1, player.hp - 12);

    const sig2 = computeInventoryDomSignature(player, {
      selectedInvUid: null,
      enchantPendingScrollId: null,
      feedbackText: '',
      isSplitModal: true
    });
    expect(sig2).toBe(sig1);

    // 모의 DOM에서 인플레이스 크로니아 패치 검증
    const curStrong = { textContent: '1,000 크로니아' };
    const paneLeft = { scrollTop: 340 };
    const paneRight = { scrollTop: 120 };
    const mockBody = {
      scrollTop: 260,
      querySelector(sel) {
        if (sel === '[data-inv-cur-display]') return curStrong;
        return null;
      },
      querySelectorAll() {
        return [paneLeft, paneRight];
      }
    };

    expect(tryPatchInventoryCurrencyOnly(mockBody, 1480)).toBe(true);
    expect(curStrong.textContent).toBe('1,480 크로니아');
    expect(mockBody.scrollTop).toBe(260);
    expect(paneLeft.scrollTop).toBe(340);

    // 소모품 수량 변경 시에는 시그니처가 변경되고, 캡처->초기화->복원으로 스크롤 위치가 유지되어야 한다
    player.consumables.red_potion = (player.consumables.red_potion || 0) + 1;
    const sig3 = computeInventoryDomSignature(player, {
      selectedInvUid: null,
      enchantPendingScrollId: null,
      feedbackText: '',
      isSplitModal: true
    });
    expect(sig3).not.toBe(sig1);

    const snap = captureModalScrollState(mockBody);
    expect(snap).toEqual({ bodyScrollTop: 260, paneScrollTops: [340, 120] });

    // innerHTML='' 직후 브라우저가 0으로 초기화한 상황 시뮬레이션
    resetModalScrollToTop(mockBody);
    expect(mockBody.scrollTop).toBe(0);
    expect(paneLeft.scrollTop).toBe(0);

    restoreModalScrollState(mockBody, snap);
    expect(mockBody.scrollTop).toBe(260);
    expect(paneLeft.scrollTop).toBe(340);
    expect(paneRight.scrollTop).toBe(120);

    // 장비창 시그니처는 선택 슬롯 변경에 반응
    const eqSigA = computeEquipmentDomSignature(player, { atk: 30, def: 10, maxHp: 200, maxMp: 80, crit: 0.1 }, { selectedEquipSlot: 'weapon' });
    const eqSigB = computeEquipmentDomSignature(player, { atk: 30, def: 10, maxHp: 200, maxMp: 80, crit: 0.1 }, { selectedEquipSlot: 'ring2' });
    expect(eqSigA).not.toBe(eqSigB);
  });

  it('4) 페이퍼돌 뷰 모델: 좌5·우5 총 10부위 연결선·장착 개수·가방 호환 필터(반지 공용 포함)가 정확해야 한다', () => {
    const p = GameData.createNewCharacter('페이퍼돌테스터', 'wizard', '1234', '1111');
    p.level = 55;
    p.bagEquips.push(GameData.instantiateEquip('ring_iron_oath', 0));
    p.bagEquips.push(GameData.instantiateEquip('ring_abyss_seal', 5));
    p.bagEquips.push(GameData.instantiateEquip('neck_archwyrm_fang', 3));
    p.bagEquips.push(GameData.instantiateEquip('ar_gloves_1', 2));

    const model = buildPaperDollModel(p, GameData.EQUIP_TEMPLATES, GameData.ENCHANT_RULES);
    expect(model.leftSlots.map((s) => s.slot)).toEqual(['helm', 'necklace', 'weapon', 'gloves', 'ring1']);
    expect(model.rightSlots.map((s) => s.slot)).toEqual(['cloak', 'armor', 'sub', 'boots', 'ring2']);
    expect(model.totalSlotCount).toBe(10);
    expect(model.equippedCount).toBe(4); // 초기 마법사 4종(무기/투구/갑옷/망토)
    expect(PAPERDOLL_CONNECTOR_LINES).toHaveLength(10);

    // 반지 2개는 ring1, ring2 양쪽 가방 필터에 모두 노출되어야 한다
    const ring1Cand = getCompatibleBagEquipsForSlot(p.bagEquips, 'ring1', p, GameData.EQUIP_TEMPLATES);
    const ring2Cand = getCompatibleBagEquipsForSlot(p.bagEquips, 'ring2', p, GameData.EQUIP_TEMPLATES);
    expect(ring1Cand.map((c) => c.item.templateId)).toEqual(['ring_iron_oath', 'ring_abyss_seal']);
    expect(ring2Cand.map((c) => c.item.templateId)).toEqual(['ring_iron_oath', 'ring_abyss_seal']);
    expect(ring1Cand.every((c) => c.canEquipNow)).toBe(true);

    // 저레벨 캐릭터는 Lv.54 목걸이 장착 불가 사유가 표시되어야 한다
    const lowLvPlayer = { classId: 'wizard', level: 20 };
    const neckCand = getCompatibleBagEquipsForSlot(p.bagEquips, 'necklace', lowLvPlayer, GameData.EQUIP_TEMPLATES);
    expect(neckCand).toHaveLength(1);
    expect(neckCand[0].canEquipNow).toBe(false);
    expect(neckCand[0].blockReason).toContain('Lv.54');
  });

  it('5) Phase C13/C13-B SQL 마이그레이션 및 드랍 전용 10-슬롯 신규 장비(상점 미판매·몬스터 드롭 테이블 배치)가 완전 정합해야 한다', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20261230180000_phase_c13_10slot_equipment_paperdoll.sql'
    );
    const sqlBPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20261231090000_phase_c13b_drop_only_10slot_gear.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    expect(fs.existsSync(sqlBPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const sqlB = fs.readFileSync(sqlBPath, 'utf8');

    expect(sql).toMatch(/drop constraint if exists character_items_equip_slot_check/i);
    expect(sql).toMatch(/add constraint character_items_equip_slot_check/i);
    expect(sql).toMatch(/drop constraint if exists guild_warehouse_items_equip_slot_check/i);
    expect(sql).toMatch(/add constraint guild_warehouse_items_equip_slot_check/i);
    expect(sql).toContain("'cloak', 'gloves', 'boots'");
    expect(sql).toContain("'ring', 'ring1', 'ring2', 'necklace'");
    expect(sql).toContain("v_item_equip_slot = 'ring'");

    // Phase C13-B: 신규 장갑·부츠·반지·목걸이·영웅망토 전수 드랍 전용(상점 미판매) 검증
    expect(sqlB).toContain("'equip_slot_count', 10");
    expect(sqlB).toContain("'shop_catalog_count', 36");
    expect(sqlB).toMatch(/notify pgrst,\s*'reload schema'/i);

    const dropOnlyIds = [
      'cloak_abyss_veil',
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
      'neck_archwyrm_fang'
    ];
    const shopEquipSet = new Set(GameData.SHOP_CATALOG.equipment);
    const allDroppedIds = new Set(
      Object.values(GameData.DROP_TABLES)
        .flat()
        .map((e) => e.itemId)
    );
    for (const id of dropOnlyIds) {
      expect(shopEquipSet.has(id), `${id} should be drop-only, not in shop`).toBe(false);
      expect(allDroppedIds.has(id), `${id} must exist in at least one drop table`).toBe(true);
    }
  });
});
