import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { GameEngine } from '../../src/core/gameEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import {
  MARKET_MIN_PRICE,
  MARKET_MAX_PRICE,
  MARKET_MAX_ACTIVE_LISTINGS,
  MARKET_BASE_FEE_BPS,
  MARKET_SANCTUARY_FEE_BPS,
  resolveMarketCategory,
  computeMarketFee,
  suggestMarketAskPrice,
  collectMarketListableBagEntries,
  evaluateMarketListing,
  normalizeMarketListingRow,
  evaluateMarketPurchase,
  filterAndSortMarketListings
} from '../../src/core/consignmentMarket.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createHarness() {
  const sentStates = [];
  const noopClient = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => false,
    sendState: (pkt) => {
      sentStates.push(pkt);
      return true;
    },
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const noopPresence = {
    attach: () => {},
    detach: () => {},
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => [],
    getOnlineCount: () => 0
  };
  const state = {
    net: { RealtimeClient: noopClient, PresenceManager: noopPresence, ready: Promise.resolve() },
    callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
  };
  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, entities, combat, loop, sentStates };
}

describe('[Phase C21] 속삭임 섬 무인 위탁 거래소(장터 게시판) 규칙·엔진·SQL·UI 회귀 테스트', () => {
  afterEach(() => {
    SessionManager.clearSession();
    StorageService.clearSession();
    vi.restoreAllMocks();
  });

  it('1) 수수료 산식: 기본 5%(500 bps) 소각 및 비혼돈(성향 300+) 성소 수호 결의단원 3%(300 bps) 감면 검증', () => {
    const base = computeMarketFee({ askPrice: 100000, isSanctuaryHolder: false, alignmentScore: 500 });
    expect(base.feeBps).toBe(MARKET_BASE_FEE_BPS);
    expect(base.feeCur).toBe(5000);
    expect(base.netProceeds).toBe(95000);
    expect(base.hasSanctuaryDiscount).toBe(false);

    const holder = computeMarketFee({ askPrice: 100000, isSanctuaryHolder: true, alignmentScore: 650 });
    expect(holder.feeBps).toBe(MARKET_SANCTUARY_FEE_BPS);
    expect(holder.feeCur).toBe(3000);
    expect(holder.netProceeds).toBe(97000);
    expect(holder.hasSanctuaryDiscount).toBe(true);

    // 혼돈 성향(0..299)은 성소 수호 결의단이어도 감면 제외
    const chaoticHolder = computeMarketFee({ askPrice: 100000, isSanctuaryHolder: true, alignmentScore: 220 });
    expect(chaoticHolder.feeBps).toBe(MARKET_BASE_FEE_BPS);
    expect(chaoticHolder.feeCur).toBe(5000);
    expect(chaoticHolder.hasSanctuaryDiscount).toBe(false);
  });

  it('2) 위탁 등록 사전 검증: 안전지대(속삭임 섬) 강제, 잠금(🔒)·귀속·장착 장비 보호, 상한(8건) 및 가격 범위 검증', () => {
    const hero = GameData.createNewCharacter('장터상인', 'knight');
    hero.mapId = 'whisper_isle';

    const unlockedSword = GameData.instantiateEquip('wp_knight_2', 7, 'vampiric');
    const lockedSword = GameData.instantiateEquip('wp_knight_3', 9, 'fierce');
    lockedSword.locked = true;
    hero.bagEquips = [unlockedSword, lockedSword];
    hero.consumables.bound_abyss_crystal = 5;
    hero.consumables.star_iron = 12;

    const groups = collectMarketListableBagEntries(hero, GameData.ITEMS, GameData.EQUIP_TEMPLATES);
    expect(groups.listable.some((e) => e.uid === unlockedSword.uid && e.affixId === 'vampiric')).toBe(true);
    expect(groups.listable.some((e) => e.itemId === 'star_iron' && e.maxQty === 12)).toBe(true);
    expect(groups.locked.some((e) => e.uid === lockedSword.uid)).toBe(true);
    expect(groups.bound.some((e) => e.itemId === 'bound_abyss_crystal')).toBe(true);
    expect(groups.equipped.length).toBeGreaterThan(0);

    const swordEntry = groups.listable.find((e) => e.uid === unlockedSword.uid);
    const okEval = evaluateMarketListing({
      player: hero,
      itemEntry: swordEntry,
      qty: 1,
      askPrice: 40000,
      activeListingCount: 2,
      mapsById: GameData.MAPS,
      itemsById: GameData.ITEMS
    });
    expect(okEval.canList).toBe(true);
    expect(okEval.feeCur).toBe(2000);
    expect(okEval.netProceeds).toBe(38000);

    // 필드 사냥터에서는 등록 차단
    hero.mapId = 'ash_forest';
    const fieldEval = evaluateMarketListing({
      player: hero,
      itemEntry: swordEntry,
      qty: 1,
      askPrice: 40000,
      mapsById: GameData.MAPS,
      itemsById: GameData.ITEMS
    });
    expect(fieldEval.canList).toBe(false);
    expect(fieldEval.code).toBe('NOT_IN_SAFE_ZONE');

    // 잠금 장비·귀속 아이템·최대 건수 초과·가격 범위 이탈 차단
    hero.mapId = 'whisper_isle';
    expect(
      evaluateMarketListing({
        player: hero,
        itemEntry: { ...swordEntry, locked: true },
        qty: 1,
        askPrice: 40000,
        mapsById: GameData.MAPS
      }).code
    ).toBe('ITEM_LOCKED');

    expect(
      evaluateMarketListing({
        player: hero,
        itemEntry: { itemId: 'bound_abyss_crystal', isEquip: false, maxQty: 5, bound: true },
        qty: 1,
        askPrice: 5000,
        mapsById: GameData.MAPS
      }).code
    ).toBe('ITEM_BOUND');

    expect(
      evaluateMarketListing({
        player: hero,
        itemEntry: swordEntry,
        qty: 1,
        askPrice: 40000,
        activeListingCount: MARKET_MAX_ACTIVE_LISTINGS,
        mapsById: GameData.MAPS
      }).code
    ).toBe('MAX_LISTINGS_REACHED');

    expect(
      evaluateMarketListing({
        player: hero,
        itemEntry: swordEntry,
        qty: 1,
        askPrice: MARKET_MIN_PRICE - 1,
        mapsById: GameData.MAPS
      }).code
    ).toBe('INVALID_PRICE');

    expect(
      evaluateMarketListing({
        player: hero,
        itemEntry: swordEntry,
        qty: 1,
        askPrice: MARKET_MAX_PRICE + 100,
        mapsById: GameData.MAPS
      }).code
    ).toBe('INVALID_PRICE');
  });

  it('3) 매물 정규화·검색/정렬 및 즉시 구매 검증(본인 매물·잔액 부족·가방 50슬롯 포화 차단)', () => {
    const nowMs = Date.parse('2027-01-01T05:00:00Z');
    const rawRows = [
      {
        listing_id: 'lst_1',
        seller_character_id: 'char_seller_a',
        seller_name: '강철단장',
        item_id: 'wp_knight_3',
        qty: 1,
        enhance: 9,
        equip_slot: 'weapon',
        affix_id: 'vampiric',
        ask_price: 85000,
        fee_cur: 4250,
        status: 'listed',
        created_at: '2027-01-01T04:10:00Z',
        expires_at: '2027-01-04T04:10:00Z'
      },
      {
        listing_id: 'lst_2',
        seller_character_id: 'char_seller_b',
        seller_name: '숲사냥꾼',
        item_id: 'star_iron',
        qty: 10,
        enhance: 0,
        equip_slot: null,
        affix_id: null,
        ask_price: 30000,
        fee_cur: 1500,
        status: 'listed',
        created_at: '2027-01-01T04:30:00Z',
        expires_at: '2027-01-04T04:30:00Z'
      },
      {
        listing_id: 'lst_mine',
        seller_character_id: 'char_buyer',
        seller_name: '구매영웅',
        item_id: 'ash_iron_ore',
        qty: 20,
        enhance: 0,
        ask_price: 5000,
        fee_cur: 250,
        status: 'listed',
        created_at: '2027-01-01T04:50:00Z',
        expires_at: '2027-01-04T04:50:00Z'
      }
    ];

    const normalized = rawRows.map((r) =>
      normalizeMarketListingRow(r, {
        itemsById: GameData.ITEMS,
        equipTemplates: GameData.EQUIP_TEMPLATES,
        callerCharacterId: 'char_buyer',
        nowMs
      })
    );

    expect(normalized[0].fullName).toContain('흡혈의');
    expect(normalized[0].fullName).toContain('+9');
    expect(normalized[1].category).toBe('material');
    expect(normalized[1].unitPrice).toBe(3000);
    expect(normalized[2].isMine).toBe(true);

    // 감정 옵션 필터 + 검색어 필터
    const vampOnly = filterAndSortMarketListings(normalized, {
      affixId: 'vampiric',
      query: '+9'
    });
    expect(vampOnly).toHaveLength(1);
    expect(vampOnly[0].listingId).toBe('lst_1');

    // 내 크로니아 구매 가능만 + 내 매물 숨김
    const affordable = filterAndSortMarketListings(normalized, {
      onlyAffordable: true,
      hideMine: true,
      buyerCur: 50000
    });
    expect(affordable.map((r) => r.listingId)).toEqual(['lst_2']);

    // 본인 매물 구매 차단
    const buyer = GameData.createNewCharacter('구매영웅', 'elf');
    buyer.cur = 40000;
    expect(
      evaluateMarketPurchase({
        buyer,
        buyerCharacterId: 'char_buyer',
        listing: normalized[2],
        nowMs
      }).code
    ).toBe('SELF_PURCHASE_NOT_ALLOWED');

    // 잔액 부족 차단
    expect(
      evaluateMarketPurchase({
        buyer,
        buyerCharacterId: 'char_buyer',
        listing: normalized[0],
        nowMs
      }).code
    ).toBe('INSUFFICIENT_CRONIA');

    // 장비 가방 150칸 포화 차단
    buyer.cur = 200000;
    buyer.bagEquips = Array.from({ length: 150 }, (_, idx) => ({
      uid: `eq_${idx}`,
      templateId: 'wp_knight_1',
      enchant: 0
    }));
    expect(
      evaluateMarketPurchase({
        buyer,
        buyerCharacterId: 'char_buyer',
        listing: normalized[0],
        nowMs
      }).code
    ).toBe('BUYER_BAG_FULL');

    // 가방 여유 시 정상 통과
    buyer.bagEquips = [];
    const okBuy = evaluateMarketPurchase({
      buyer,
      buyerCharacterId: 'char_buyer',
      listing: normalized[0],
      nowMs
    });
    expect(okBuy.canBuy).toBe(true);
    expect(okBuy.remainingCurAfter).toBe(115000);
  });

  it('4) 원격 RPC 연동: 무증상 로컬 폴백 금지(불변식 ④), 감정 접두 보존 스냅샷 적용, 판매자 우편 social_sync 알림', async () => {
    const h = createHarness();
    const buyer = GameData.createNewCharacter('실전구매자', 'knight');
    buyer.cur = 100000;
    buyer.gold = 100000;
    h.loop.startSession('1234', buyer.nickname, '1111', buyer);

    SessionManager.saveSession({
      token: 'tok_c21_remote',
      characterId: 'uuid_buyer_1',
      roomCode: '1234',
      nickname: buyer.nickname
    });
    StorageService.setSession({
      token: 'tok_c21_remote',
      characterId: 'uuid_buyer_1',
      roomCode: '1234',
      nickname: buyer.nickname
    });

    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: true });

    // 원격 RPC 실패 시 로컬 재화를 임의로 차감하지 않고 에러를 그대로 반환해야 함
    const buySpy = vi
      .spyOn(StorageService, 'buyMarketListing')
      .mockResolvedValueOnce({
        ok: false,
        source: 'remote',
        code: 'LISTING_NOT_AVAILABLE',
        error: '이미 판매 완료된 매물입니다.'
      });
    vi.spyOn(StorageService, 'listMarketItems').mockResolvedValue({
      ok: true,
      character_id: 'uuid_buyer_1',
      listings: [],
      my_listings: [],
      active_listing_count: 0,
      max_active_listings: 8,
      fee_bps: 500
    });

    const failRes = await h.combat.buyMarketListing('uuid_lst_sold');
    expect(failRes.ok).toBe(false);
    expect(failRes.code).toBe('LISTING_NOT_AVAILABLE');
    expect(h.state.player.cur).toBe(100000);

    // 원격 구매 성공 시 서버 스냅샷(+8 흡혈의 장비) 반영 및 온라인 판매자에게 mail social_sync 1회 전송
    buySpy.mockResolvedValueOnce({
      ok: true,
      source: 'remote',
      listing_id: 'uuid_lst_ok',
      seller_character_id: 'uuid_seller_9',
      seller_name: '검성판매자',
      item_id: 'wp_knight_3',
      qty: 1,
      enhance: 8,
      equip_slot: 'weapon',
      affix_id: 'vampiric',
      paid_cur: 60000,
      fee_burned: 3000,
      seller_net_proceeds: 57000,
      cur: 40000,
      items: [
        {
          id: 901,
          item_id: 'wp_knight_3',
          enhance: 8,
          qty: 1,
          bag_slot: 50,
          equip_slot: 'weapon',
          equipped: false,
          durability: 100,
          bound: false,
          affix_id: 'vampiric',
          locked: false
        }
      ],
      warehouse: []
    });

    const okRes = await h.combat.buyMarketListing('uuid_lst_ok');
    expect(okRes.ok).toBe(true);
    expect(h.state.player.cur).toBe(40000);
    expect(h.state.player.bagEquips).toHaveLength(1);
    expect(h.state.player.bagEquips[0].templateId).toBe('wp_knight_3');
    expect(h.state.player.bagEquips[0].enchant).toBe(8);
    expect(h.state.player.bagEquips[0].affixId).toBe('vampiric');
    expect(
      h.sentStates.some(
        (pkt) =>
          pkt.type === 'social_sync' &&
          pkt.domain === 'mail' &&
          pkt.targetId === 'uuid_seller_9' &&
          pkt.reloadChar === false
      )
    ).toBe(true);
  });

  it('5) 아키텍처 불변식: gameEngine <= 200줄·32열거키 유지, SQL 에스크로 우편 정산 및 단축키(J)·HUD 버튼 계약 확인', () => {
    const engineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/core/gameEngine.js'), 'utf8');
    expect(engineSrc.split(/\r?\n/).length).toBeLessThanOrEqual(200);
    expect(Object.keys(GameEngine)).toHaveLength(32);
    expect(typeof GameEngine.getMarketBoardState).toBe('function');
    expect(typeof GameEngine.fetchMarketBoard).toBe('function');
    expect(typeof GameEngine.registerMarketListing).toBe('function');
    expect(typeof GameEngine.buyMarketListing).toBe('function');
    expect(typeof GameEngine.cancelMarketListing).toBe('function');

    const sqlSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'supabase/migrations/20270101060000_phase_c21_consignment_market.sql'),
      'utf8'
    );
    expect(sqlSrc).not.toMatch(/create\s+table\b/i);
    expect(sqlSrc).toContain('public.api_market_list');
    expect(sqlSrc).toContain('public.api_market_register');
    expect(sqlSrc).toContain('public.api_market_buy');
    expect(sqlSrc).toContain('public.api_market_cancel');
    expect(sqlSrc).toContain('속삭임 섬 위탁 거래소');

    const htmlSrc = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    expect(htmlSrc).toContain('data-modal="market"');

    const inputSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/game/input.js'), 'utf8');
    expect(inputSrc).toContain("onOpenModal?.('market')");

    expect(resolveMarketCategory('wp_knight_2', GameData.ITEMS)).toBe('weapon');
    expect(suggestMarketAskPrice({ itemId: 'wp_knight_2', enhance: 7, affixId: 'keen', itemsById: GameData.ITEMS })).toBeGreaterThan(1000);
  });
});
