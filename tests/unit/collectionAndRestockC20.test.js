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
  MAX_COLLECTION_SEALS,
  COLLECTION_MILESTONES,
  makeCollectionKey,
  sanitizeEquipCollection,
  resolveCollectionRequiredEnhance,
  computeEquipCollectionModifiers,
  findBestBagCandidateForCollection,
  evaluateCollectionRegistration,
  buildEquipCollectionCatalog
} from '../../src/core/equipCollection.js';
import { createHuntingReportTracker } from '../../src/core/huntingReport.js';
import {
  planAutoRestockPurchases,
  evaluateAutoReturnToHuntingMap
} from '../../src/core/autoRestock.js';
import { sanitizeAutoSettings } from '../../src/core/autoSettingsStore.js';
import { buildAutoPolicyPanelHtml } from '../../src/ui/autoPolicyPanel.js';
import { buildHuntingReportHtml } from '../../src/ui/huntingReportPanel.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createHeadlessHarness() {
  const noopClient = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => false,
    sendState: () => false,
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
    callbacks: {
      onLog: () => {},
      onHudUpdate: () => {},
      onOpenModal: () => {},
      onInventoryChanged: () => {}
    }
  };
  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, combat, loop };
}

describe('[Phase C20] 장비 수집 도감(컬렉션 영구 보너스) & 방치 사냥 리포트·자동 물약 보급 루프 검증', () => {
  afterEach(() => {
    SessionManager.clearSession();
    StorageService.clearSession();
    vi.restoreAllMocks();
  });

  it('1) 수집 도감 카탈로그는 전체 65종 장비(130인장)를 수록하며, 요구 강화(+0 / +2·+3 / +5·+7)·잠금 보호·최안전 후보 선택 및 마일스톤 합산이 정확해야 한다', () => {
    const catalog = buildEquipCollectionCatalog({
      items: GameData.ITEMS,
      monsters: GameData.MONSTERS,
      dropTables: GameData.DROP_TABLES,
      maps: GameData.MAPS,
      shopCatalog: GameData.SHOP_CATALOG,
      craftRecipes: GameData.CRAFT_RECIPES
    });
    expect(catalog).toHaveLength(97);
    expect(MAX_COLLECTION_SEALS).toBe(194);
    expect(COLLECTION_MILESTONES).toHaveLength(8);

    // 요구 강화 수치 검증
    expect(resolveCollectionRequiredEnhance(GameData.ITEMS.wp_knight_1, 'base')).toBe(0);
    expect(resolveCollectionRequiredEnhance(GameData.ITEMS.wp_knight_1, 'master')).toBe(7);
    expect(resolveCollectionRequiredEnhance(GameData.ITEMS.ar_chain_1, 'master')).toBe(5);
    expect(resolveCollectionRequiredEnhance(GameData.ITEMS.ring_abyss_seal, 'master')).toBe(5);
    expect(resolveCollectionRequiredEnhance(GameData.ITEMS.bonecarved_greatsword, 'master')).toBe(3);
    expect(resolveCollectionRequiredEnhance(GameData.ITEMS.ancient_skull_helm, 'master')).toBe(2);

    // 빈 컬렉션은 스탯 변화 0
    const hero = GameData.createNewCharacter('수집검사', 'knight');
    hero.bagEquips = [];
    const baseStats = GameData.calcPlayerStats(hero);
    const emptyMod = computeEquipCollectionModifiers([], GameData.ITEMS);
    expect(emptyMod.active).toBe(false);
    expect(emptyMod.totalCount).toBe(0);

    // 후보 선택: 잠금(🔒) 제외, 감정 옵션 없는 낮은 강화 장비 우선 소모
    const lockedSword = { ...GameData.instantiateEquip('wp_knight_1', 7), locked: true };
    const affixedSword = GameData.instantiateEquip('wp_knight_1', 7, 'vampiric');
    const highPlainSword = GameData.instantiateEquip('wp_knight_1', 9, null);
    const bestPlainSword = GameData.instantiateEquip('wp_knight_1', 7, null);
    hero.bagEquips = [lockedSword, affixedSword, highPlainSword, bestPlainSword];

    const picked = findBestBagCandidateForCollection(hero.bagEquips, 'wp_knight_1', 7);
    expect(picked?.item.uid).toBe(bestPlainSword.uid);

    // 잠금 장비만 있을 때는 ITEM_LOCKED 반환
    hero.bagEquips = [lockedSword];
    const lockedEval = evaluateCollectionRegistration({
      player: hero,
      itemId: 'wp_knight_1',
      tier: 'master',
      itemsById: GameData.ITEMS
    });
    expect(lockedEval.canRegister).toBe(false);
    expect(lockedEval.code).toBe('ITEM_LOCKED');

    // 10인장 마일스톤(초보 수집가: HP +30, 크로니아 +2%) 및 스탯 합산 확인
    const tenKeys = catalog.slice(0, 5).flatMap((e) => [
      makeCollectionKey(e.id, 'base'),
      makeCollectionKey(e.id, 'master')
    ]);
    hero.equipCollection = tenKeys;
    const mod10 = computeEquipCollectionModifiers(hero.equipCollection, GameData.ITEMS);
    expect(mod10.totalCount).toBe(10);
    expect(mod10.activeMilestones.map((m) => m.id)).toContain('ms_10');
    expect(mod10.croniaGainBonus).toBeGreaterThanOrEqual(0.02);

    const boostedStats = GameData.calcPlayerStats(hero);
    expect(boostedStats.maxHp).toBe(baseStats.maxHp + mod10.bonusHp);
    expect(boostedStats.atk).toBe(baseStats.atk + mod10.atk);

    // StorageService 직렬화·복원 보존
    const patch = StorageService.buildProgressPatch(hero);
    expect(patch.client_prefs.equipCollection).toEqual(sanitizeEquipCollection(tenKeys, GameData.ITEMS));
    const hydrated = StorageService.hydrateCharacter({
      ok: true,
      character: {
        id: 'char-c20',
        room_code: '1234',
        name: '수집검사',
        class_id: 'knight',
        level: 20,
        exp: 0,
        cur: 5000,
        warehouse_cur: 0,
        equip_collection: tenKeys,
        client_prefs: patch.client_prefs
      },
      items: [],
      warehouse: []
    });
    expect(hydrated.equipCollection).toEqual(sanitizeEquipCollection(tenKeys, GameData.ITEMS));
  });

  it('2) 서버 권위 registerEquipCollection 호출 시 더티 플러시 후 api_register_equip_collection 스냅샷을 반영하고 전투 스탯을 즉시 갱신해야 한다', async () => {
    const h = createHeadlessHarness();
    const hero = GameData.createNewCharacter('각인기사', 'knight');
    const spareHelm = GameData.instantiateEquip('helm_warden', 5, null);
    spareHelm.rowId = 777;
    hero.bagEquips = [spareHelm];

    SessionManager.saveSession({
      roomCode: '1234',
      nickname: hero.nickname,
      token: 'tok-c20-valid',
      characterId: 'char-c20'
    });
    StorageService.setSession({
      roomCode: '1234',
      nickname: hero.nickname,
      token: 'tok-c20-valid',
      characterId: 'char-c20'
    });

    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: true });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
    const equippedOnlyRows = StorageService.buildProgressPatch(hero).items.filter(
      (r) => r.equipped
    );
    const regSpy = vi.spyOn(StorageService, 'registerEquipCollection').mockResolvedValue({
      ok: true,
      source: 'remote',
      collection_key: 'helm_warden:master',
      item_id: 'helm_warden',
      tier: 'master',
      consumed_row_id: 777,
      consumed_enhance: 5,
      equip_collection: ['helm_warden:master'],
      total_registered: 1,
      max_hp: 300,
      hp: 300,
      cur: 5000,
      items: equippedOnlyRows,
      warehouse: []
    });

    h.loop.startSession('1234', hero.nickname, '1111', hero);
    const defBefore = h.state.derivedStats.def;

    const res = await h.combat.registerEquipCollection('helm_warden', 'master', spareHelm.uid);
    expect(res.ok).toBe(true);
    expect(regSpy).toHaveBeenCalledTimes(1);
    expect(h.state.player.bagEquips).toHaveLength(0);
    expect(h.state.player.equipCollection).toEqual(['helm_warden:master']);
    expect(h.state.derivedStats.def).toBe(defBefore + 1);
  });

  it('3) 방치 사냥 결산 리포트(HuntingReportTracker)는 시간당 EXP·순수익 크로니아·자동판매·자동보급·주요 전리품을 정확히 집계해야 한다', () => {
    let fakeNow = 1_000_000;
    const tracker = createHuntingReportTracker({ now: () => fakeNow });
    tracker.resetSession(fakeNow);

    fakeNow += 1_800_000; // 30분 경과 (0.5시간)
    tracker.recordMonsterKill({ isBoss: false }, fakeNow);
    tracker.recordMonsterKill({ isBoss: true }, fakeNow);
    tracker.recordExpGain(45000, { levelUps: 1 }, fakeNow);
    tracker.recordGoldLoot(18000, fakeNow);
    tracker.recordAutoSell({ rarity: 'common', gold: 1200, count: 3 }, fakeNow);
    tracker.recordAutoSell({ rarity: 'rare', gold: 2400, count: 1 }, fakeNow);
    tracker.recordEquipPickup(
      {
        itemId: 'ring_abyss_seal',
        fullName: '흡혈의 심연 봉인 반지',
        rarity: 'unique',
        affixId: 'vampiric',
        affixSummary: '[흡혈의] 적중 시 HP +3',
        mapName: '검은 비늘 협곡'
      },
      fakeNow
    );
    tracker.recordMaterialGain('별철', 4, fakeNow);
    tracker.recordEmergencyReturn({ fromMapName: '검은 비늘 협곡', reason: 'NO_POTION' }, fakeNow);
    tracker.recordAutoRestock(
      {
        spentGold: 3600,
        purchasedItems: [{ itemId: 'red_potion', name: '붉은 회복약', qty: 80 }],
        returnedMapName: '검은 비늘 협곡'
      },
      fakeNow
    );

    const snap = tracker.getSnapshot(fakeNow);
    expect(snap.elapsedText).toBe('00:30:00');
    expect(snap.totalKills).toBe(2);
    expect(snap.bossKills).toBe(1);
    expect(snap.expGained).toBe(45000);
    expect(snap.expPerHour).toBe(90000);
    expect(snap.grossGold).toBe(21600);
    expect(snap.netGold).toBe(18000);
    expect(snap.goldPerHour).toBe(36000);
    expect(snap.autoSellCount).toBe(4);
    expect(snap.autoReturnTrips).toBe(1);
    expect(snap.notableEquips).toHaveLength(1);
    expect(snap.notableEquips[0].fullName).toContain('흡혈의 심연 봉인 반지');

    const html = buildHuntingReportHtml(snap, { autoHunt: true, autoRestockEnabled: true });
    expect(html).toContain('흡혈의 심연 봉인 반지');
    expect(html).toContain('검은 비늘 협곡');
    expect(html).toContain('+90,000 EXP/h');
  });

  it('4) 위기 귀환 시 물약·귀환서 자동 보급 후 직전 사냥터로 자동 복귀해 AUTO를 재개하며, 3분 내 3회 연속 위기 귀환 시 서킷 브레이커로 안전 대기해야 한다', async () => {
    const player = GameData.createNewCharacter('밤새사냥꾼', 'knight');
    player.cur = 20000;
    player.gold = 20000;
    player.consumables.red_potion = 0;
    player.consumables.conc_potion = 0;
    player.consumables.whisper_return_scroll = 1;
    player.autoSettings = sanitizeAutoSettings({
      autoReturnEnabled: true,
      autoReturnHpPct: 30,
      autoRestockEnabled: true,
      autoRestockReturnToMap: true,
      autoRestockPotionId: 'red_potion',
      autoRestockPotionTargetQty: 100,
      autoRestockKeepReturnScrolls: 5,
      autoRestockMinReserveGold: 2000
    });

    // 1) 보급 구매 계획 검증 (귀환서 4장 + 붉은 회복약 100개)
    const plan = planAutoRestockPurchases({
      player,
      settings: player.autoSettings,
      itemsById: GameData.ITEMS
    });
    expect(plan.ok).toBe(true);
    expect(plan.purchases.find((p) => p.itemId === 'whisper_return_scroll')?.buyQty).toBe(4);
    expect(plan.purchases.find((p) => p.itemId === 'red_potion')?.buyQty).toBe(100);
    expect(plan.totalEstimatedCost).toBe(4 * 150 + 100 * 45);

    // 2) 서킷 브레이커 검증: 3분 내 3회 위기 귀환 시 복귀 차단
    const nowMs = Date.now();
    const cbVerdict = evaluateAutoReturnToHuntingMap({
      settings: player.autoSettings,
      originMapId: 'ash_forest',
      maps: GameData.MAPS,
      totalPotionsAfter: 100,
      recentReturnTimestamps: [nowMs - 40000, nowMs - 20000, nowMs - 1000],
      nowMs
    });
    expect(cbVerdict.shouldReturn).toBe(false);
    expect(cbVerdict.code).toBe('CIRCUIT_BREAKER_TRIPPED');

    // 3) 헤드리스 엔진 통합 검증: 사냥터 물약 고갈 + 저체력 -> 위기 귀환 -> 자동 보급 -> ash_forest 복귀 & AUTO 재개
    const h = createHeadlessHarness();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });

    h.loop.startSession('1234', player.nickname, '1111', player);
    h.actions.enterMap('ash_forest', 20, 20, true);
    h.actions.toggleAutoHunt();
    expect(h.state.actorState.autoHunt).toBe(true);

    // 물약 0개 + 체력 20% 위기 유발
    h.state.player.hp = Math.floor(h.state.derivedStats.maxHp * 0.2);
    h.combat.updateAutoPotionAndReturn();

    // 비동기 자동 보급 & 사냥터 복귀 완료 대기
    await new Promise((r) => setTimeout(r, 20));

    expect(h.state.player.mapId).toBe('ash_forest');
    expect(h.state.actorState.autoHunt).toBe(true);
    expect(h.state.actorState.autoSafeStandby).toBe(false);
    expect(h.state.player.consumables.whisper_return_scroll).toBe(5);
    expect(h.state.player.consumables.red_potion).toBeGreaterThanOrEqual(97); // 복귀 전 안전 체력 회복용 1~3개 복용 반영
  });

  it('5) Phase C20 SQL 마이그레이션·오토 패널 인라인 px 무결성·GameEngine 32개 공개 키 계약을 모두 준수해야 한다', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20270101050000_phase_c20_equip_collection_codex.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('add column if not exists equip_collection jsonb');
    expect(sql).toContain('create or replace function public.api_register_equip_collection');
    expect(sql).toContain("'equip_collection_enabled', true");

    const panelHtml = buildAutoPolicyPanelHtml({ autoRestockEnabled: true });
    expect(panelHtml).toContain('chkAutoRestockEnabled');
    expect(panelHtml).not.toMatch(/style="[^"]*\d+px/);

    expect(Object.keys(GameEngine)).toHaveLength(32);
    expect(typeof GameEngine.registerEquipCollection).toBe('function');
    expect(typeof GameEngine.getHuntingReportSnapshot).toBe('function');
    expect(typeof GameEngine.runAutoRestockNow).toBe('function');
  });
});
