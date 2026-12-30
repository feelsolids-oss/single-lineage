import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  SHOP_MAX_BULK_QTY,
  SHOP_CONSUMABLE_MAX_STACK,
  SHOP_EQUIP_BAG_SLOTS,
  SHOP_CONSUMABLE_SLOTS,
  computeShopInventoryCapacity,
  computeShopPurchaseBounds,
  createShopKeypadState,
  reduceShopKeypadState,
  computeShopPurchaseSummary,
  mapShopKeyboardEventToAction,
  shouldBlockInGameHotkey,
  resolveShopModalSplit
} from '../../src/core/shopPurchase.js';
import { resolveAdaptiveLayoutState } from '../../src/ui/layoutMode.js';
import { createInputDomain } from '../../src/game/input.js';
import { GameData } from '../../src/data/gameData.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function makePlayer(overrides = {}) {
  return {
    classId: 'knight',
    cur: 5000,
    gold: 5000,
    equipment: { weapon: null, helm: null, armor: null, sub: null },
    consumables: { red_potion: 35 },
    bagEquips: [],
    warehouse: { cur: 0, gold: 0, equips: [] },
    ...overrides
  };
}

describe('[P-Shop] Phase 2 상점 대량 구매 · 터치 숫자 키패드 · 단축키 차단 · 카탈로그 정합성', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) MAX 구매 가능 수량 산출: 골드 한도·인벤토리 한도·999 상한·비중첩 1개 제한·0골드 엣지 케이스', () => {
    const redPotion = GameData.CONSUMABLES.red_potion; // price 45, stackable true
    const knightSword = GameData.EQUIP_TEMPLATES.wp_knight_1; // price 650, stackable false

    // 1-a) 골드 한도: floor(1000 / 45) = 22
    const bGold = computeShopPurchaseBounds({
      item: redPotion,
      player: makePlayer({ cur: 1000, gold: 1000 })
    });
    expect(bGold.isStackable).toBe(true);
    expect(bGold.maxByGold).toBe(22);
    expect(bGold.maxAffordableQty).toBe(22);
    expect(bGold.canBuy).toBe(true);

    // 1-b) 1회 999 상한 클램프: 골드/인벤토리 충분해도 999 초과 불가
    const bCap = computeShopPurchaseBounds({
      item: redPotion,
      player: makePlayer({ cur: 10_000_000, gold: 10_000_000, consumables: { red_potion: 10 } })
    });
    expect(bCap.maxByGold).toBeGreaterThan(SHOP_MAX_BULK_QTY);
    expect(bCap.maxAffordableQty).toBe(999);
    expect(bCap.canBuy).toBe(true);

    // 1-c) 인벤토리 스택 잔여 한도: 9999 - 9950 = 49
    const bStack = computeShopPurchaseBounds({
      item: redPotion,
      player: makePlayer({ cur: 1_000_000, gold: 1_000_000, consumables: { red_potion: 9950 } })
    });
    expect(bStack.maxByInventory).toBe(49);
    expect(bStack.maxAffordableQty).toBe(49);
    expect(bStack.canBuy).toBe(true);

    // 1-d) 스택 가득 참(9999): 0개 및 사유 반환
    const bStackFull = computeShopPurchaseBounds({
      item: redPotion,
      player: makePlayer({
        cur: 1_000_000,
        gold: 1_000_000,
        consumables: { red_potion: SHOP_CONSUMABLE_MAX_STACK }
      })
    });
    expect(bStackFull.maxAffordableQty).toBe(0);
    expect(bStackFull.canBuy).toBe(false);
    expect(bStackFull.disabledCode).toBe('STACK_LIMIT_EXCEEDED');

    // 1-e) 미보유 신규 소모품 구매 시 소모품 슬롯 50칸 가득 참 -> 0개 (INVENTORY_FULL)
    const fullConsumables = {};
    for (let i = 0; i < SHOP_CONSUMABLE_SLOTS; i += 1) {
      fullConsumables[`mock_cons_${i}`] = 5;
    }
    const bConsSlotsFull = computeShopPurchaseBounds({
      item: redPotion,
      player: makePlayer({ cur: 50_000, gold: 50_000, consumables: fullConsumables })
    });
    expect(bConsSlotsFull.maxAffordableQty).toBe(0);
    expect(bConsSlotsFull.canBuy).toBe(false);
    expect(bConsSlotsFull.disabledCode).toBe('INVENTORY_FULL');

    // 1-f) 비중첩 장비는 골드와 슬롯이 넉넉해도 1회 1개 고정
    const bEquip = computeShopPurchaseBounds({
      item: knightSword,
      player: makePlayer({ cur: 1_000_000, gold: 1_000_000 })
    });
    expect(bEquip.isStackable).toBe(false);
    expect(bEquip.hardCap).toBe(1);
    expect(bEquip.maxAffordableQty).toBe(1);
    expect(bEquip.canBuy).toBe(true);

    // 1-g) 비중첩 장비 가방 50칸 가득 참 -> 0개
    const fullBag = Array.from({ length: SHOP_EQUIP_BAG_SLOTS }, (_, i) => ({
      uid: `eq_${i}`,
      templateId: 'wp_knight_1'
    }));
    const bEquipFull = computeShopPurchaseBounds({
      item: knightSword,
      player: makePlayer({ cur: 1_000_000, gold: 1_000_000, bagEquips: fullBag })
    });
    expect(bEquipFull.maxAffordableQty).toBe(0);
    expect(bEquipFull.canBuy).toBe(false);
    expect(bEquipFull.disabledCode).toBe('INVENTORY_FULL');

    // 1-h) 0 골드 엣지 케이스
    const bZeroGold = computeShopPurchaseBounds({
      item: redPotion,
      player: makePlayer({ cur: 0, gold: 0 })
    });
    expect(bZeroGold.maxAffordableQty).toBe(0);
    expect(bZeroGold.canBuy).toBe(false);
    expect(bZeroGold.disabledCode).toBe('INSUFFICIENT_CUR');
    expect(bZeroGold.disabledReason).toContain('45');

    // 1-i) 인벤토리 수용량 단독 헬퍼 검증
    const capInfo = computeShopInventoryCapacity({
      item: redPotion,
      player: makePlayer({ consumables: { red_potion: 9900 } })
    });
    expect(capInfo.capacity).toBe(99);
  });

  it('2) 키패드 상태 리듀서: 첫 숫자 치환·다자리 입력·지우기·C초기화·빠른 증감·MAX·클램프·장비 고정', () => {
    const redPotion = GameData.CONSUMABLES.red_potion; // 45 크로니아
    const bounds = computeShopPurchaseBounds({
      item: redPotion,
      player: makePlayer({ cur: 6000, gold: 6000 }) // floor(6000 / 45) = 133
    });
    expect(bounds.maxAffordableQty).toBe(133);

    // 초기 상태: qty=1, isFresh=true
    let st = createShopKeypadState(bounds);
    expect(st).toEqual({ qty: 1, isFresh: true, clamped: false });

    // fresh 상태에서 0 입력은 0이 되지 않고 1(fresh) 유지
    st = reduceShopKeypadState(st, { type: 'DIGIT', digit: 0 }, bounds);
    expect(st.qty).toBe(1);
    expect(st.isFresh).toBe(true);

    // 첫 숫자 5 입력 -> 15가 아니라 5로 치환
    st = reduceShopKeypadState(st, { type: 'DIGIT', digit: 5 }, bounds);
    expect(st.qty).toBe(5);
    expect(st.isFresh).toBe(false);

    // 이어서 2 입력 -> 52
    st = reduceShopKeypadState(st, { type: 'DIGIT', digit: 2 }, bounds);
    expect(st.qty).toBe(52);

    // 이어서 9 입력 -> 529는 상한 133으로 즉시 클램프
    st = reduceShopKeypadState(st, { type: 'DIGIT', digit: 9 }, bounds);
    expect(st.qty).toBe(133);
    expect(st.clamped).toBe(true);

    // Backspace: 133 -> 13 -> 1(fresh)
    st = reduceShopKeypadState(st, { type: 'BACKSPACE' }, bounds);
    expect(st.qty).toBe(13);
    st = reduceShopKeypadState(st, { type: 'BACKSPACE' }, bounds);
    expect(st.qty).toBe(1);
    expect(st.isFresh).toBe(false);
    st = reduceShopKeypadState(st, { type: 'BACKSPACE' }, bounds);
    expect(st.qty).toBe(1);
    expect(st.isFresh).toBe(true);

    // 빠른 증감 +10 -> 11, +50 -> 61, +100 -> 133 클램프
    st = reduceShopKeypadState(st, { type: 'ADD', delta: 10 }, bounds);
    expect(st.qty).toBe(11);
    st = reduceShopKeypadState(st, { type: 'ADD', delta: 50 }, bounds);
    expect(st.qty).toBe(61);
    st = reduceShopKeypadState(st, { type: 'ADD', delta: 100 }, bounds);
    expect(st.qty).toBe(133);
    expect(st.clamped).toBe(true);

    // 초기화 C -> 기본값 1 (isFresh=true)
    st = reduceShopKeypadState(st, { type: 'CLEAR' }, bounds);
    expect(st).toEqual({ qty: 1, isFresh: true, clamped: false });

    // MAX -> 133 즉시 반영 + 실시간 총액/잔여 골드 요약 검증
    st = reduceShopKeypadState(st, { type: 'MAX' }, bounds);
    expect(st.qty).toBe(133);
    const summary = computeShopPurchaseSummary(st, bounds);
    expect(summary.totalCost).toBe(133 * 45); // 5985
    expect(summary.remainingGold).toBe(15); // 6000 - 5985
    expect(summary.canBuy).toBe(true);

    // 비중첩 장비는 어떤 키패드 입력에도 수량 1 고정
    const equipBounds = computeShopPurchaseBounds({
      item: GameData.EQUIP_TEMPLATES.wp_knight_1,
      player: makePlayer({ cur: 50_000, gold: 50_000 })
    });
    let eqSt = createShopKeypadState(equipBounds);
    expect(eqSt.qty).toBe(1);
    eqSt = reduceShopKeypadState(eqSt, { type: 'DIGIT', digit: 9 }, equipBounds);
    expect(eqSt.qty).toBe(1);
    eqSt = reduceShopKeypadState(eqSt, { type: 'ADD', delta: 50 }, equipBounds);
    expect(eqSt.qty).toBe(1);
    eqSt = reduceShopKeypadState(eqSt, { type: 'MAX' }, equipBounds);
    expect(eqSt.qty).toBe(1);

    // 0골드 상태 요약: qty=0, canBuy=false, disabledReason 존재
    const zeroBounds = computeShopPurchaseBounds({
      item: redPotion,
      player: makePlayer({ cur: 0, gold: 0 })
    });
    const zeroSt = createShopKeypadState(zeroBounds);
    const zeroSummary = computeShopPurchaseSummary(zeroSt, zeroBounds);
    expect(zeroSummary.qty).toBe(0);
    expect(zeroSummary.totalCost).toBe(0);
    expect(zeroSummary.canBuy).toBe(false);
    expect(zeroSummary.disabledReason).toBeTruthy();
  });

  it('3) 모달 활성 중 인게임 전투·스킬·물약 단축키 전파 차단 및 PC 키보드 매핑 검증', () => {
    // 순수 가드 테스트
    expect(shouldBlockInGameHotkey({ modalOpen: true })).toBe(true);
    expect(shouldBlockInGameHotkey({ activeModalType: 'shop' })).toBe(true);
    expect(shouldBlockInGameHotkey({ powerSaveActive: true })).toBe(true);
    expect(shouldBlockInGameHotkey({ activeTag: 'input' })).toBe(true);
    expect(shouldBlockInGameHotkey({ modalOpen: false, activeModalType: null, activeTag: 'BUTTON' })).toBe(false);

    // PC 키보드 -> 상점 키패드 액션 매핑
    expect(mapShopKeyboardEventToAction('0')).toEqual({ type: 'DIGIT', digit: 0 });
    expect(mapShopKeyboardEventToAction('9')).toEqual({ type: 'DIGIT', digit: 9 });
    expect(mapShopKeyboardEventToAction('Backspace')).toEqual({ type: 'BACKSPACE' });
    expect(mapShopKeyboardEventToAction('c')).toEqual({ type: 'CLEAR' });
    expect(mapShopKeyboardEventToAction('Enter')).toEqual({ type: 'CONFIRM' });
    expect(mapShopKeyboardEventToAction('Escape')).toEqual({ type: 'CLOSE' });
    expect(mapShopKeyboardEventToAction('q')).toBeNull();

    // 실제 createInputDomain 통합 검증: 모달 열림 시 1~9, q, f, space, w, b 등이 인게임 액션을 절대 발동하지 않음
    const winHandlers = new Map();
    const origWindow = globalThis.window;
    const origDocument = globalThis.document;
    let backdropHidden = false;

    const fakeBackdrop = {
      classList: {
        contains: (cls) => cls === 'hidden' && backdropHidden
      }
    };
    globalThis.window = {
      addEventListener: (ev, fn) => {
        if (!winHandlers.has(ev)) winHandlers.set(ev, []);
        winHandlers.get(ev).push(fn);
      },
      removeEventListener: (ev, fn) => {
        const list = winHandlers.get(ev) || [];
        winHandlers.set(ev, list.filter((f) => f !== fn));
      }
    };
    globalThis.document = {
      activeElement: { tagName: 'BODY' },
      getElementById: (id) => (id === 'modalBackdrop' ? fakeBackdrop : null),
      addEventListener: () => {},
      removeEventListener: () => {}
    };

    try {
      const useQuickslot = vi.fn();
      const useSecondarySkill = vi.fn();
      const pickupNearestOrInteract = vi.fn();
      const toggleAutoHunt = vi.fn();
      const onOpenModal = vi.fn();
      const state = {
        player: makePlayer(),
        keysHeld: {},
        powerSaveActive: false,
        callbacks: { onOpenModal }
      };
      const input = createInputDomain({
        state,
        actions: { useQuickslot, useSecondarySkill, pickupNearestOrInteract, toggleAutoHunt }
      });
      input.bindInputEvents(null);

      const fireKey = (key) => {
        const ev = { key, repeat: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault: vi.fn() };
        for (const fn of winHandlers.get('keydown') || []) fn(ev);
        return ev;
      };

      // 모달 열림(backdropHidden=false): 숫자키 1~9, q, f, Space, w, i 모두 차단
      for (const k of ['1', '5', '8', '9', 'q', 'f', ' ', 'w', 'i', 'b']) {
        fireKey(k);
      }
      expect(useQuickslot).not.toHaveBeenCalled();
      expect(useSecondarySkill).not.toHaveBeenCalled();
      expect(pickupNearestOrInteract).not.toHaveBeenCalled();
      expect(toggleAutoHunt).not.toHaveBeenCalled();
      expect(onOpenModal).not.toHaveBeenCalled();
      expect(state.keysHeld['1']).toBeUndefined();
      expect(state.keysHeld.w).toBeUndefined();

      // 모달 닫힘(backdropHidden=true): 정상 발동 복원 확인
      backdropHidden = true;
      fireKey('1');
      fireKey('q');
      fireKey(' ');
      expect(useQuickslot).toHaveBeenCalledWith(1);
      expect(useSecondarySkill).toHaveBeenCalledTimes(1);
      expect(toggleAutoHunt).toHaveBeenCalledTimes(1);

      input.unbindInputEvents();
    } finally {
      globalThis.window = origWindow;
      globalThis.document = origDocument;
    }
  });

  it('4) 적응형 모달 분기(landscape·square 2단 분할 / portrait 세로 스택), OS 키보드 미사용 및 0015 SQL 카탈로그 1:1 정합', () => {
    // 가로 저높이(360~480px) & 와이드 -> 2단 분할
    expect(resolveShopModalSplit(resolveAdaptiveLayoutState({ width: 844, height: 390 }))).toBe(true);
    expect(resolveShopModalSplit(resolveAdaptiveLayoutState({ width: 667, height: 360 }))).toBe(true);
    expect(resolveShopModalSplit(resolveAdaptiveLayoutState({ width: 1280, height: 720 }))).toBe(true);
    // 정방형(폴더블 펼침) -> 2단 분할
    expect(resolveShopModalSplit(resolveAdaptiveLayoutState({ width: 768, height: 820 }))).toBe(true);
    expect(resolveShopModalSplit(resolveAdaptiveLayoutState({ width: 800, height: 800 }))).toBe(true);
    // 세로(스마트폰) -> 단일 스택
    expect(resolveShopModalSplit(resolveAdaptiveLayoutState({ width: 390, height: 844 }))).toBe(false);

    // renderShopDetailPanel 내 브라우저 기본 <input> 미사용 정적 확인 (OS 가상 키보드 팝업 원천 차단)
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    const detailStart = uiSrc.indexOf('function renderShopDetailPanel');
    const detailEnd = uiSrc.indexOf('function renderShopModal');
    expect(detailStart).toBeGreaterThan(-1);
    expect(detailEnd).toBeGreaterThan(detailStart);
    const shopDetailSlice = uiSrc.slice(detailStart, detailEnd);
    expect(shopDetailSlice).not.toMatch(/<input\b/i);
    expect(shopDetailSlice).toContain('data-shop-digit');
    expect(shopDetailSlice).toContain('data-shop-add');
    expect(shopDetailSlice).toContain('data-shop-action="MAX"');
    expect(shopDetailSlice).toContain('data-shop-action="CLEAR"');
    expect(shopDetailSlice).toContain('data-shop-action="BACKSPACE"');

    // 최신 api_shop_buy 마이그레이션 서버 단가표와 data/items.json SHOP_CATALOG 1:1 정합성 검증 (0015 원본 보존 포함)
    const migrationsDir = path.join(REPO_ROOT, 'supabase/migrations');
    expect(fs.existsSync(path.join(migrationsDir, '0015_shop_bulk_purchase.sql'))).toBe(true);
    const shopMigrations = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8'))
      .filter((txt) => /create\s+or\s+replace\s+function\s+public\.api_shop_buy\b/i.test(txt));
    expect(shopMigrations.length).toBeGreaterThanOrEqual(1);
    const latestShopSql = shopMigrations[shopMigrations.length - 1];
    const catalogRowRx = /\('([a-z0-9_]+)',\s*(\d+)::bigint,\s*(true|false),\s*(null|'weapon'|'sub'|'helm'|'armor'|'cloak'|'gloves'|'boots'|'ring'|'ring1'|'ring2'|'necklace')::text\)/g;
    const sqlCatalog = new Map();
    let m;
    while ((m = catalogRowRx.exec(latestShopSql)) !== null) {
      sqlCatalog.set(m[1], {
        price: Number(m[2]),
        stackable: m[3] === 'true',
        equipSlot: m[4] === 'null' ? null : m[4].replace(/'/g, '')
      });
    }

    const expectedConsumables = GameData.SHOP_CATALOG.consumables;
    const expectedEquipment = GameData.SHOP_CATALOG.equipment;
    expect(sqlCatalog.size).toBe(expectedConsumables.length + expectedEquipment.length);

    for (const id of expectedConsumables) {
      const tpl = GameData.CONSUMABLES[id];
      const row = sqlCatalog.get(id);
      expect(row, `SQL missing consumable ${id}`).toBeDefined();
      expect(row.price).toBe(tpl.price);
      expect(row.stackable).toBe(true);
      expect(row.equipSlot).toBeNull();
    }

    for (const id of expectedEquipment) {
      const tpl = GameData.EQUIP_TEMPLATES[id];
      const row = sqlCatalog.get(id);
      expect(row, `SQL missing equipment ${id}`).toBeDefined();
      expect(row.price).toBe(tpl.price);
      expect(row.stackable).toBe(false);
      expect(row.equipSlot).toBe(tpl.slot);
    }
  });
});
