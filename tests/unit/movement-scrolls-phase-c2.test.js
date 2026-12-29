import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { isPaletteHex } from '../../src/ui/palette.js';
import { getUiIcon } from '../../src/gfx/uiAtlas.js';
import {
  WHISPER_RETURN_SCROLL_ID,
  RANDOM_LEAP_SCROLL_ID,
  RANDOM_LEAP_COOLDOWN_SEC,
  RANDOM_LEAP_MIN_SAFE_DIST_TILES,
  MOVEMENT_SCROLL_REJECT_CODES,
  isLeapTileWalkable,
  findRandomLeapDestination,
  evaluateWhisperReturnScroll,
  evaluateRandomLeapScroll
} from '../../src/core/rules.js';
import {
  decideAutoActions,
  evaluateAutoCrisisEscape,
  resolveAutoAlerts
} from '../../src/core/autoPolicy.js';
import {
  AUTO_SETTINGS_STORAGE_KEY,
  AUTO_SETTINGS_SCHEMA_VERSION,
  sanitizeAutoSettings,
  deserializeAutoSettings,
  loadStoredAutoSettings
} from '../../src/core/autoSettingsStore.js';
import {
  computeShopPurchaseBounds,
  computeShopPurchaseSummary
} from '../../src/core/shopPurchase.js';
import {
  buildAutoPolicyPanelHtml,
  bindAutoPolicyPanel
} from '../../src/ui/autoPolicyPanel.js';
import { createInterpBuffer } from '../../src/net/interp.js';
import { createRemotePlayersTracker } from '../../src/game/remotePlayers.js';
import { createRealtimeClient } from '../../src/net/realtime.js';
import { createPresenceManager } from '../../src/net/presence.js';
import { createSaveGate } from '../../src/core/saveGate.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createSeededRng } from '../../scripts/sim-balance.mjs';

function createFakeRealtimeHub() {
  const topics = new Map();
  const clients = [];

  function getTopicRecord(topic) {
    if (!topics.has(topic)) {
      topics.set(topic, { members: new Set(), presenceByKey: new Map() });
    }
    return topics.get(topic);
  }

  function emitPresenceSync(topic) {
    const rec = getTopicRecord(topic);
    for (const ch of Array.from(rec.members)) {
      ch._emitPresence('sync', {});
    }
  }

  function createFakeSupabaseClient(label = 'client') {
    const liveChannels = new Set();
    const client = {
      label,
      liveChannels,
      channel(topic, opts = {}) {
        const presenceKey = String(opts?.config?.presence?.key || `${label}_anon`);
        const broadcastListeners = new Map();
        const presenceListeners = new Map();
        let subscribed = false;

        const ch = {
          topic,
          presenceKey,
          on(type, filter, cb) {
            if (type === 'broadcast') {
              const ev = filter?.event || '*';
              if (!broadcastListeners.has(ev)) broadcastListeners.set(ev, []);
              broadcastListeners.get(ev).push(cb);
            } else if (type === 'presence') {
              const ev = filter?.event || 'sync';
              if (!presenceListeners.has(ev)) presenceListeners.set(ev, []);
              presenceListeners.get(ev).push(cb);
            }
            return ch;
          },
          subscribe(cb) {
            subscribed = true;
            liveChannels.add(ch);
            getTopicRecord(topic).members.add(ch);
            queueMicrotask(() => {
              if (!subscribed) return;
              cb?.('SUBSCRIBED');
              if (topic.endsWith(':presence')) emitPresenceSync(topic);
            });
            return ch;
          },
          async send(msg) {
            if (!subscribed) return 'error';
            const rec = getTopicRecord(topic);
            if (msg?.type === 'broadcast') {
              const ev = msg.event || '*';
              for (const peerCh of Array.from(rec.members)) {
                if (peerCh === ch) continue;
                peerCh._emitBroadcast(ev, msg.payload);
              }
            }
            return 'ok';
          },
          async track(meta) {
            if (!subscribed) return 'error';
            const rec = getTopicRecord(topic);
            const entry = { ...(meta || {}), presence_ref: `ref_${presenceKey}` };
            rec.presenceByKey.set(presenceKey, [entry]);
            for (const peerCh of Array.from(rec.members)) {
              peerCh._emitPresence('join', { key: presenceKey, newPresences: [entry] });
            }
            emitPresenceSync(topic);
            return 'ok';
          },
          async untrack() {
            const rec = getTopicRecord(topic);
            const prev = rec.presenceByKey.get(presenceKey) || [];
            rec.presenceByKey.delete(presenceKey);
            for (const peerCh of Array.from(rec.members)) {
              peerCh._emitPresence('leave', { key: presenceKey, leftPresences: prev });
            }
            emitPresenceSync(topic);
            return 'ok';
          },
          presenceState() {
            const rec = getTopicRecord(topic);
            const out = {};
            for (const [k, arr] of rec.presenceByKey.entries()) {
              out[k] = arr.map((x) => ({ ...x }));
            }
            return out;
          },
          async unsubscribe() {
            subscribed = false;
            const rec = getTopicRecord(topic);
            rec.members.delete(ch);
            if (rec.presenceByKey.has(presenceKey)) {
              rec.presenceByKey.delete(presenceKey);
              emitPresenceSync(topic);
            }
            liveChannels.delete(ch);
            return 'ok';
          },
          _emitBroadcast(ev, payload) {
            const list = broadcastListeners.get(ev) || [];
            for (const fn of list) fn({ type: 'broadcast', event: ev, payload });
          },
          _emitPresence(ev, payload) {
            const list = presenceListeners.get(ev) || [];
            for (const fn of list) fn(payload);
          }
        };
        return ch;
      },
      async removeChannel(ch) {
        if (!ch) return 'ok';
        await ch.unsubscribe();
        liveChannels.delete(ch);
        return 'ok';
      }
    };
    clients.push(client);
    return client;
  }

  return { createFakeSupabaseClient, clients };
}

function createPhaseC2Harness(realtimeOverrides = null) {
  const flushes = [];
  const fxSent = [];
  const logs = [];
  const rt =
    realtimeOverrides?.RealtimeClient ||
    {
      on: () => () => {},
      connectRoom: async () => ({ ok: false }),
      disconnectRoom: async () => {},
      switchMap: async (nextMap) => ({ ok: true, mapId: nextMap }),
      getCurrentMapId: () => '',
      isConnected: () => false,
      setDensity: () => {},
      sendMove: () => false,
      sendFx: (payload) => {
        fxSent.push(payload);
        return true;
      },
      sendState: () => false,
      sendCombat: () => true,
      flushPriorityEvent: (reason, payload, nowMs) => {
        flushes.push({ reason, payload, nowMs });
        return true;
      },
      getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
    };
  const pr =
    realtimeOverrides?.PresenceManager ||
    {
      attach: () => {},
      detach: () => {},
      beginMapHandoff: () => {},
      completeMapHandoff: () => {},
      updateState: () => {},
      onChange: () => () => {},
      getOnlineList: () => [],
      getOnlineCount: () => 1
    };

  const state = {
    saveGate: createSaveGate(),
    net: { RealtimeClient: rt, PresenceManager: pr, ready: Promise.resolve() },
    callbacks: {
      onLog: (m, c) => logs.push({ m, c }),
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
  Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, loop, flushes, fxSent, logs };
}

describe('[Phase C2] 소모성 이동 주문서(속삭임 귀환 서 · 무작위 도약 서) 및 스마트 오토 위기 탈출', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: true });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    SessionManager.clearSession?.();
    StorageService.clearSession?.();
    PowerSaveManager.setAutoHuntActive(false);
    if (PowerSaveManager.isPowerSaveActive()) PowerSaveManager.exitPowerSave();
  });

  it('1) 무작위 도약 서(random_leap_scroll): 유효 타일 탐색(경계·장애물·포탈 회피, 최소 5타일 거리, 협소 지형 폴백) 및 1.5초 쿨다운 검증', () => {
    const rng = createSeededRng(20261228);
    const customMap = {
      id: 'ash_forest',
      size: 32,
      portals: [{ x: 16, y: 4, radius: 1.4, targetMap: 'whisper_isle' }],
      props: [
        { x: 10, y: 10, collRadius: 1.2 },
        { x: 22, y: 20, collRadius: 1.5 }
      ],
      blockedTiles: new Set(['14,14', '15,15'])
    };

    for (let i = 0; i < 40; i += 1) {
      const dest = findRandomLeapDestination({
        map: customMap,
        fromX: 16,
        fromY: 16,
        rng
      });
      expect(dest.ok).toBe(true);
      expect(dest.usedFallback).toBe(false);
      expect(dest.distance).toBeGreaterThanOrEqual(RANDOM_LEAP_MIN_SAFE_DIST_TILES);
      expect(dest.x).toBeGreaterThanOrEqual(1.8);
      expect(dest.x).toBeLessThanOrEqual(32 - 1.8);
      expect(dest.y).toBeGreaterThanOrEqual(1.8);
      expect(dest.y).toBeLessThanOrEqual(32 - 1.8);
      // 포탈 즉시 재진입 반경 회피 확인
      expect(Math.hypot(dest.x - 16, dest.y - 4)).toBeGreaterThan(1.8);
      // 장애물 충돌 회피 확인
      expect(isLeapTileWalkable({ map: customMap, x: dest.x, y: dest.y })).toBe(true);
    }

    // 지하 미궁 3개 층(forgotten_crypt_b1, forgotten_crypt_b2, abyss_altar_b3) 실맵 도약 유효성 검증
    for (const dungeonMapId of ['forgotten_crypt_b1', 'forgotten_crypt_b2', 'abyss_altar_b3']) {
      const dMap = GameData.MAPS[dungeonMapId];
      expect(dMap).toBeDefined();
      const dDest = findRandomLeapDestination({
        map: dMap,
        fromX: dMap.spawnX,
        fromY: dMap.spawnY,
        rng: createSeededRng(4242)
      });
      expect(dDest.ok).toBe(true);
      expect(dDest.distance).toBeGreaterThanOrEqual(RANDOM_LEAP_MIN_SAFE_DIST_TILES);
      expect(isLeapTileWalkable({ map: dMap, x: dDest.x, y: dDest.y })).toBe(true);
      for (const portal of dMap.portals || []) {
        const minPortalClearance = Math.max(1.0, Number(portal.radius) || 1.2) + 1.0;
        expect(Math.hypot(dDest.x - portal.x, dDest.y - portal.y)).toBeGreaterThanOrEqual(
          minPortalClearance - 1e-6
        );
      }
    }

    // 최소 안전 거리(5타일) 확보가 불가능한 협소 맵에서는 유효 보행 타일로 폴백해야 함
    const crampedMap = {
      id: 'cramped_cave',
      width: 8,
      height: 8,
      portals: [],
      props: []
    };
    const fallbackDest = findRandomLeapDestination({
      map: crampedMap,
      fromX: 4,
      fromY: 4,
      rng: createSeededRng(77),
      minSafeDistTiles: 5.0
    });
    expect(fallbackDest.ok).toBe(true);
    expect(fallbackDest.usedFallback).toBe(true);
    expect(fallbackDest.distance).toBeGreaterThan(0.35);

    // 1.5초 재사용 대기시간 검증
    const firstUse = evaluateRandomLeapScroll({
      map: customMap,
      fromX: 16,
      fromY: 16,
      stock: 3,
      cooldownRemainSec: 0,
      rng: createSeededRng(99)
    });
    expect(firstUse.ok).toBe(true);
    expect(firstUse.consume).toBe(true);
    expect(firstUse.nextStock).toBe(2);
    expect(firstUse.cooldownSec).toBe(RANDOM_LEAP_COOLDOWN_SEC);

    const blockedOnCd = evaluateRandomLeapScroll({
      map: customMap,
      fromX: firstUse.toX,
      fromY: firstUse.toY,
      stock: firstUse.nextStock,
      cooldownRemainSec: 1.1,
      rng: createSeededRng(99)
    });
    expect(blockedOnCd.ok).toBe(false);
    expect(blockedOnCd.code).toBe(MOVEMENT_SCROLL_REJECT_CODES.COOLDOWN_ACTIVE);
    expect(blockedOnCd.consume).toBe(false);
    expect(blockedOnCd.nextStock).toBe(2);
  });

  it('2) 속삭임 귀환 서(whisper_return_scroll): 안전지대 중복 소비 방지 가드 및 도라 상점 1~999 대량 구매·32색 아이콘 정합성', () => {
    const whisperIsle = GameData.MAPS.whisper_isle;
    const ashForest = GameData.MAPS.ash_forest;

    // 도라 상점 카탈로그 및 1~999 대량 구매 호환 검증
    expect(GameData.SHOP_CATALOG.consumables).toContain(WHISPER_RETURN_SCROLL_ID);
    expect(GameData.SHOP_CATALOG.consumables).toContain(RANDOM_LEAP_SCROLL_ID);
    const whisperTpl = GameData.CONSUMABLES[WHISPER_RETURN_SCROLL_ID];
    const leapTpl = GameData.CONSUMABLES[RANDOM_LEAP_SCROLL_ID];
    expect(whisperTpl.name).toBe('속삭임 귀환 서');
    expect(leapTpl.name).toBe('무작위 도약 서');
    expect(whisperTpl.bound).toBe(false);
    expect(leapTpl.bound).toBe(false);

    const shopBuyer = { cur: 200000, consumables: {}, equipment: {}, bagEquips: [] };
    const bounds = computeShopPurchaseBounds({
      item: whisperTpl,
      player: shopBuyer
    });
    expect(bounds.hardCap).toBe(999);
    expect(bounds.maxAffordableQty).toBe(999);
    const leapBounds = computeShopPurchaseBounds({
      item: leapTpl,
      player: shopBuyer
    });
    const summary999 = computeShopPurchaseSummary({ qty: 999, isFresh: false }, leapBounds);
    expect(summary999.canBuy).toBe(true);
    expect(summary999.totalCost).toBe(leapTpl.price * 999);

    expect(getUiIcon(whisperTpl.sprite).isFallback).toBe(false);
    expect(getUiIcon(leapTpl.sprite).isFallback).toBe(false);

    // 지상 및 지하 미궁 전 비안전지대 사냥터 일반 몬스터 보급 드롭 동적 검증 (맵 ID 하드코딩 없음)
    const huntingMaps = Object.values(GameData.MAPS).filter((m) => m && !m.safe && !m.isSafeZone);
    expect(huntingMaps.length).toBeGreaterThanOrEqual(8);
    for (const hMap of huntingMaps) {
      const normalMobIds = new Set();
      for (const zone of hMap.spawns || hMap.spawnZones || []) {
        const candIds = Array.isArray(zone.monsters)
          ? zone.monsters
          : zone.monsterId
            ? [zone.monsterId]
            : [];
        for (const mId of candIds) {
          if (GameData.MONSTERS[mId] && !GameData.MONSTERS[mId].isBoss) normalMobIds.add(mId);
        }
      }
      let hasReturnDrop = false;
      let hasLeapDrop = false;
      for (const mId of normalMobIds) {
        const entries = GameData.MONSTERS[mId]?.drops || [];
        if (entries.some((e) => (e.itemId || e.id) === WHISPER_RETURN_SCROLL_ID && e.chance > 0)) {
          hasReturnDrop = true;
        }
        if (entries.some((e) => (e.itemId || e.id) === RANDOM_LEAP_SCROLL_ID && e.chance > 0)) {
          hasLeapDrop = true;
        }
      }
      expect(hasReturnDrop).toBe(true);
      expect(hasLeapDrop).toBe(true);
    }

    // 순수 함수 안전지대 가드
    const safeEval = evaluateWhisperReturnScroll({
      currentMap: whisperIsle,
      targetMap: whisperIsle,
      stock: 4,
      isDead: false
    });
    expect(safeEval.ok).toBe(false);
    expect(safeEval.code).toBe(MOVEMENT_SCROLL_REJECT_CODES.ALREADY_IN_SAFE_ZONE);
    expect(safeEval.consume).toBe(false);
    expect(safeEval.nextStock).toBe(4);

    // 런타임 useConsumableItem: 속삭임 섬 내부에서 사용 시 수량 차감 0건 + 안내 로그 출력
    const h = createPhaseC2Harness();
    const hero = GameData.createNewCharacter('귀환가드기사', 'knight');
    hero.consumables[WHISPER_RETURN_SCROLL_ID] = 4;
    h.loop.startSession('1234', hero.nickname, '1111', hero);
    h.actions.enterMap('whisper_isle', whisperIsle.spawnX, whisperIsle.spawnY, true);

    const usedInSafe = h.actions.useConsumableItem(WHISPER_RETURN_SCROLL_ID, false);
    expect(usedInSafe).toBe(false);
    expect(hero.consumables[WHISPER_RETURN_SCROLL_ID]).toBe(4);
    expect(h.logs.some((l) => l.m.includes('이미 안전지대'))).toBe(true);

    // 비안전지대 사냥터 및 지하 미궁 심층(abyss_altar_b3 등)에서 사용 시 1개 차감 후 속삭임 섬 성소 스폰 좌표로 즉시 귀환
    hero.consumables[WHISPER_RETURN_SCROLL_ID] = 5;
    for (const fieldMapId of ['ash_forest', 'forgotten_crypt_b1', 'forgotten_crypt_b2', 'abyss_altar_b3']) {
      const fMap = GameData.MAPS[fieldMapId];
      expect(fMap).toBeDefined();
      const stockBefore = hero.consumables[WHISPER_RETURN_SCROLL_ID];
      h.actions.enterMap(fieldMapId, fMap.spawnX + 2, fMap.spawnY + 2, true);
      const usedInField = h.actions.useConsumableItem(WHISPER_RETURN_SCROLL_ID, false);
      expect(usedInField).toBe(true);
      expect(hero.consumables[WHISPER_RETURN_SCROLL_ID]).toBe(stockBefore - 1);
      expect(hero.mapId).toBe('whisper_isle');
      expect(Math.hypot(hero.x - whisperIsle.spawnX, hero.y - whisperIsle.spawnY)).toBeLessThanOrEqual(2.5);
    }
  });

  it('3) autoSettingsStore v1 하위 호환 병합·autoPolicy 위기 자동 귀환 우선순위(물약 유무·치명적 저체력 <= 15%·안전지대 미발동) 및 패널 UI 바인딩', () => {
    // 기존 로컬 저장(v1, 신규 필드 누락) 유저 데이터 하위 호환 병합 검증
    const legacyStoredJson = JSON.stringify({
      v: AUTO_SETTINGS_SCHEMA_VERSION,
      settings: {
        autoPotionPct: 65,
        autoReturnPct: 30,
        mpReservePct: 25,
        autoAttackSkill: true,
        autoSurvivalSkill: true,
        autoLoot: true,
        autoGreenPotion: true,
        autoPolymorph: false
      }
    });
    const fakeStorage = {
      getItem: (k) => (k === AUTO_SETTINGS_STORAGE_KEY ? legacyStoredJson : null)
    };
    const loaded = loadStoredAutoSettings(fakeStorage);
    expect(loaded.autoReturnEnabled).toBe(true);
    expect(loaded.autoReturnHpPct).toBe(30); // 레거시 30% 승계 (15~45% 범위 내)
    expect(loaded.autoReturnRequireNoPotion).toBe(true);
    expect(loaded.autoLeapOnDanger).toBe(false);

    // 비율(0.15~0.45) 및 범위 이탈 값 폴백 검증
    expect(sanitizeAutoSettings({ autoReturnHpPct: 0.35 }).autoReturnHpPct).toBe(35);
    expect(sanitizeAutoSettings({ autoReturnHpPct: 10 }).autoReturnHpPct).toBe(25);
    expect(sanitizeAutoSettings({ autoReturnHpPct: 80 }).autoReturnHpPct).toBe(25);
    expect(deserializeAutoSettings('{broken')).toEqual(sanitizeAutoSettings(null));

    // A. 안전지대에서는 HP 5%·물약 0개여도 자동 귀환/자동 도약 절대 미발동
    const safePlan = decideAutoActions({
      autoHunt: true,
      hp: 5,
      maxHp: 100,
      mp: 0,
      maxMp: 100,
      inSafeZone: true,
      settings: sanitizeAutoSettings({ autoLeapOnDanger: true }),
      stock: { whisper_return_scroll: 3, random_leap_scroll: 3 }
    });
    expect(safePlan.halted).toBe(true);
    expect(safePlan.consumables).toHaveLength(0);
    expect(safePlan.escapeAction).toBeNull();

    // B. 물약 보유 중 + HP 22%(<= 25%, > 15%): 귀환 서 낭비 없이 회복 물약 우선 사용
    const potionFirstPlan = decideAutoActions({
      autoHunt: true,
      hp: 22,
      maxHp: 100,
      mp: 30,
      maxMp: 100,
      inSafeZone: false,
      settings: sanitizeAutoSettings({ autoReturnHpPct: 25 }),
      stock: { red_potion: 5, whisper_return_scroll: 3 },
      hasTarget: true
    });
    expect(potionFirstPlan.escapeAction).toBeNull();
    expect(potionFirstPlan.consumables.map((c) => c.id)).toEqual(['red_potion']);

    // C. 물약 0개 + 자체 치유 스킬 없음(또는 MP 부족) + HP 24%(<= 25%): 속삭임 귀환 서 최우선 발동
    const noPotionReturnPlan = decideAutoActions({
      autoHunt: true,
      hp: 24,
      maxHp: 100,
      mp: 5,
      maxMp: 100,
      inSafeZone: false,
      settings: sanitizeAutoSettings({ autoReturnHpPct: 25 }),
      stock: { red_potion: 0, conc_potion: 0, whisper_return_scroll: 2 },
      skills: [{ id: 'single_heal', mpCost: 18, cooldown: 5, unlockLevel: 1 }],
      hasTarget: true
    });
    expect(noPotionReturnPlan.escapeAction).toEqual({
      type: 'return',
      itemId: WHISPER_RETURN_SCROLL_ID,
      reason: 'NO_POTION_LOW_HP'
    });
    expect(noPotionReturnPlan.consumables[0].id).toBe(WHISPER_RETURN_SCROLL_ID);
    expect(noPotionReturnPlan.attackMode).toBe('none');

    // D. 물약이 남아 있어도(쿨타임 중 등) 치명적 위기(HP <= 15%) 시 생존을 위해 즉시 긴급 귀환 발동
    const criticalReturnPlan = decideAutoActions({
      autoHunt: true,
      hp: 14,
      maxHp: 100,
      mp: 50,
      maxMp: 100,
      inSafeZone: false,
      settings: sanitizeAutoSettings({ autoReturnHpPct: 25 }),
      cooldowns: { potion: 0.4 },
      stock: { red_potion: 12, whisper_return_scroll: 2 },
      hasTarget: true
    });
    expect(criticalReturnPlan.escapeAction).toEqual({
      type: 'return',
      itemId: WHISPER_RETURN_SCROLL_ID,
      reason: 'CRITICAL_HP'
    });

    // E. 위기 무작위 도약(autoLeapOnDanger = true): 귀환 미발동 위기 구간에서 도약 서 발동 (쿨타임 중에는 억제)
    const leapPlan = decideAutoActions({
      autoHunt: true,
      hp: 22,
      maxHp: 100,
      mp: 40,
      maxMp: 100,
      inSafeZone: false,
      settings: sanitizeAutoSettings({ autoReturnHpPct: 25, autoLeapOnDanger: true }),
      cooldowns: { leap: 0 },
      stock: { red_potion: 5, whisper_return_scroll: 2, random_leap_scroll: 3 },
      hasTarget: true
    });
    expect(leapPlan.escapeAction?.type).toBe('leap');
    expect(leapPlan.consumables.some((c) => c.id === RANDOM_LEAP_SCROLL_ID)).toBe(true);

    const leapCdBlocked = evaluateAutoCrisisEscape({
      hp: 22,
      maxHp: 100,
      inSafeZone: false,
      settings: sanitizeAutoSettings({ autoReturnEnabled: false, autoLeapOnDanger: true }),
      cooldowns: { leap: 1.2 },
      stock: { random_leap_scroll: 3 }
    });
    expect(leapCdBlocked.shouldLeap).toBe(false);

    // F. autoPolicyPanel 마크업 및 이벤트 바인딩 검증 (고정 px 인라인 스타일 0건)
    const panelHtml = buildAutoPolicyPanelHtml({
      autoReturnEnabled: true,
      autoReturnHpPct: 35,
      autoLeapOnDanger: false
    });
    expect(panelHtml).toContain('chkAutoReturnEnabled');
    expect(panelHtml).toContain('rngAutoReturnHpPct');
    expect(panelHtml).toContain('value="35"');
    expect(panelHtml).toContain('chkAutoLeapOnDanger');
    expect(panelHtml).not.toMatch(/style="[^"]*\d+px/);

    const controls = {
      '#chkAutoReturnEnabled': {},
      '#rngAutoReturnHpPct': { value: '40' },
      '#lblAutoReturnHpPct': { textContent: '35%' },
      '#chkAutoLeapOnDanger': {}
    };
    const patches = [];
    bindAutoPolicyPanel(
      { querySelector: (sel) => controls[sel] || null },
      (patch) => patches.push(patch)
    );
    controls['#chkAutoReturnEnabled'].onchange({ target: { checked: false } });
    controls['#rngAutoReturnHpPct'].oninput();
    controls['#chkAutoLeapOnDanger'].onchange({ target: { checked: true } });
    expect(patches).toEqual([
      { autoReturnEnabled: false },
      { autoReturnHpPct: 40, autoReturnPct: 40 },
      { autoLeapOnDanger: true }
    ]);
    expect(controls['#lblAutoReturnHpPct'].textContent).toBe('40%');
  });

  it('4) 도약/귀환 시 모션 FSM 초기화·보간 즉시 스냅·OLED 절전 안전 대기·Realtime 6채널 및 오픈필드 호스트 자동 승계 회귀 검증', async () => {
    // A. 원격 플레이어 보간(interp.js & remotePlayers.js): 동일 맵 5.2타일(< 6.0) 비전 도약 시 슬라이딩 없이 즉시 스냅
    const interp = createInterpBuffer({ interpDelayMs: 120, snapDistanceTiles: 6.0 });
    interp.pushSnapshot('peer_1', { x: 10, y: 10, map: 'ash_forest', anim: 'walk' }, 1000);
    interp.pushSnapshot('peer_1', { x: 10.4, y: 10, map: 'ash_forest', anim: 'walk' }, 1167);
    // 5.2타일 도약 (< SNAP_DISTANCE_TILES=6.0 이지만 snap:true / reason:'leap' 플래그로 즉시 스냅)
    interp.pushSnapshot(
      'peer_1',
      { x: 15.6, y: 10, map: 'ash_forest', anim: 'idle', reason: 'leap', snap: true },
      1250
    );
    const sampledAfterLeap = interp.sample('peer_1', 1260);
    expect(sampledAfterLeap.x).toBe(15.6);
    expect(sampledAfterLeap.y).toBe(10);
    expect(sampledAfterLeap.snapped).toBe(true);

    const remoteReg = createRemotePlayersTracker({ aoiRadiusTiles: 12 });
    remoteReg.setActiveMap('ash_forest');
    remoteReg.setAoiOrigin({ x: 14, y: 10 }, 12, 1000);
    remoteReg.onMovePacket({ id: 'peer_2', map: 'ash_forest', x: 10, y: 10, anim: 'walk' }, 'self', 1000);
    remoteReg.onMovePacket(
      { id: 'peer_2', map: 'ash_forest', x: 15.2, y: 10, anim: 'idle', reason: 'leap', snap: true },
      'self',
      1100
    );
    const peerSample = remoteReg.getInterpSample('peer_2', 1120);
    expect(peerSample).not.toBeNull();
    expect(peerSample.x).toBe(15.2);
    expect(peerSample.snapped).toBe(true);

    // B. 지연 시전(유성 낙하 cast) 및 이동 중 무작위 도약 서 사용 -> 모션 FSM·타겟·경로 즉시 초기화 & 32색 팔레트 준수
    const hLeap = createPhaseC2Harness();
    const wiz = GameData.createNewCharacter('도약마법사', 'wizard');
    wiz.level = 24;
    wiz.consumables[RANDOM_LEAP_SCROLL_ID] = 3;
    hLeap.loop.startSession('1234', wiz.nickname, '1111', wiz);
    hLeap.state.activeCharacterId = 'char_leap_wiz';
    hLeap.actions.recalcStats();
    wiz.hp = hLeap.state.derivedStats.maxHp;
    wiz.mp = hLeap.state.derivedStats.maxMp;
    hLeap.actions.enterMap('ash_forest', 20, 20, true);

    const targetMob = Object.assign(hLeap.state.monsters[0], { x: 22, y: 20, hp: 2000 });
    hLeap.state.actorState.targetMonster = targetMob;
    hLeap.state.actorState.moveTarget = { x: 25, y: 25 };
    expect(hLeap.actions.usePrimarySkill().ok).toBe(true);
    expect(hLeap.state.actorState.pose).toBe('cast');
    expect(hLeap.state.pendingSkillTimers.size).toBe(1);

    const startX = wiz.x;
    const startY = wiz.y;
    const fxCountBeforeLeap = hLeap.fxSent.length;
    const leapOk = hLeap.actions.useConsumableItem(RANDOM_LEAP_SCROLL_ID, false, {
      rng: createSeededRng(2026)
    });
    expect(leapOk).toBe(true);
    expect(Math.hypot(wiz.x - startX, wiz.y - startY)).toBeGreaterThanOrEqual(5.0);
    expect(hLeap.state.actorState.leapScrollCd).toBe(RANDOM_LEAP_COOLDOWN_SEC);
    expect(hLeap.state.actorState.pose).toBe('idle');
    expect(hLeap.state.actorState.castAnimTimer).toBe(0);
    expect(hLeap.state.actorState.castLockTimer).toBe(0);
    expect(hLeap.state.actorState.attackAnimTimer).toBe(0);
    expect(hLeap.state.actorState.moveTarget).toBeNull();
    expect(hLeap.state.actorState.targetMonster).toBeNull();
    expect(hLeap.state.pendingSkillTimers.size).toBe(0);
    expect(hLeap.state.saveGate.isDirty()).toBe(true);
    expect(hLeap.flushes.some((f) => f.reason === 'leap' && f.payload?.snap === true)).toBe(true);
    const leapFx = hLeap.fxSent.slice(fxCountBeforeLeap);
    expect(leapFx.length).toBeGreaterThanOrEqual(1);
    expect(leapFx.every((fx) => isPaletteHex(fx.color))).toBe(true);

    const leapRings = hLeap.state.groundEffects.filter((ef) => ef.type === 'arcane_leap_ring');
    expect(leapRings.length).toBe(2);
    for (const ring of leapRings) {
      expect(isPaletteHex(ring.outerColor)).toBe(true);
      expect(isPaletteHex(ring.innerColor)).toBe(true);
    }

    // 쿨다운(1.5초) 경과 전 연타 차단 -> 1.5초 경과 후 재사용 성공
    expect(hLeap.actions.useConsumableItem(RANDOM_LEAP_SCROLL_ID, false)).toBe(false);
    expect(wiz.consumables[RANDOM_LEAP_SCROLL_ID]).toBe(2);
    for (let i = 0; i < 32; i += 1) {
      hLeap.loop.stepTick(0.05, 1_700_000_000_000 + i * 50, 1_700_000_000_000 + i * 50);
    }
    expect(hLeap.state.actorState.leapScrollCd).toBe(0);
    expect(
      hLeap.actions.useConsumableItem(RANDOM_LEAP_SCROLL_ID, false, { rng: createSeededRng(3030) })
    ).toBe(true);
    expect(wiz.consumables[RANDOM_LEAP_SCROLL_ID]).toBe(1);

    // C. 지하 심층(abyss_altar_b3) OLED 절전 사냥 중 속삭임 귀환 서 긴급 발동 -> 마을 안전 대기 전환(허공 공격·재출격 0건) 및 절전 요약 텍스트 표시
    PowerSaveManager.enterPowerSave(1_700_000_100_000);
    const hOled = createPhaseC2Harness();
    const knight = GameData.createNewCharacter('절전귀환기사', 'knight');
    knight.level = 52;
    knight.consumables = {
      ...knight.consumables,
      red_potion: 0,
      conc_potion: 0,
      whisper_return_scroll: 2
    };
    knight.autoSettings = sanitizeAutoSettings({ autoReturnEnabled: true, autoReturnHpPct: 25 });
    hOled.loop.startSession('1234', knight.nickname, '1111', knight);
    hOled.actions.recalcStats();
    hOled.actions.enterMap('abyss_altar_b3', 20, 20, true);
    hOled.actions.toggleAutoHunt();
    expect(hOled.state.actorState.autoHunt).toBe(true);

    knight.hp = Math.floor(hOled.state.derivedStats.maxHp * 0.22);
    hOled.loop.stepTick(0.05, 1_700_000_100_100, 1_700_000_100_100);

    expect(knight.mapId).toBe('whisper_isle');
    expect(knight.consumables[WHISPER_RETURN_SCROLL_ID]).toBe(1);
    expect(hOled.state.actorState.autoHunt).toBe(false);
    expect(hOled.state.actorState.autoSafeStandby).toBe(true);
    const spawnAfterReturnX = knight.x;
    const spawnAfterReturnY = knight.y;

    // 귀환 후 40틱 동안 마을 내 허공 공격·포탈 이동·추가 귀환서 소비 0건 확인
    for (let t = 1; t <= 40; t += 1) {
      hOled.loop.stepTick(0.05, 1_700_000_100_100 + t * 50, 1_700_000_100_100 + t * 50);
    }
    expect(knight.mapId).toBe('whisper_isle');
    expect(knight.x).toBe(spawnAfterReturnX);
    expect(knight.y).toBe(spawnAfterReturnY);
    expect(knight.consumables[WHISPER_RETURN_SCROLL_ID]).toBe(1);
    expect(hOled.state.actorState.pose).toBe('idle');

    const psSnap = PowerSaveManager.getSnapshot(1_700_000_105_000);
    expect(psSnap.emergencyReturn).not.toBeNull();
    expect(psSnap.emergencyReturn.fromMapId).toBe('abyss_altar_b3');
    expect(psSnap.emergencyReturn.toMapId).toBe('whisper_isle');
    const oledAlerts = resolveAutoAlerts({
      hp: knight.hp,
      maxHp: hOled.state.derivedStats.maxHp,
      mp: knight.mp,
      maxMp: hOled.state.derivedStats.maxMp,
      redPotion: 0,
      concPotion: 0,
      autoHunt: false,
      emergencyReturn: psSnap.emergencyReturn,
      autoSafeStandby: true,
      inSafeZone: true
    });
    expect(oledAlerts[0].code).toBe('EMERGENCY_RETURN');
    expect(oledAlerts[0].text).toContain('[긴급 귀환 완료 — 속삭임 섬 대기 중]');

    // D. 오픈필드 호스트가 속삭임 귀환 서 사용 시 6채널 유지 + 남은 동료 epoch + 1 호스트 승계 & 보스 HP 보존
    const hub = createFakeRealtimeHub();
    let supaHost = null;
    let supaPeer = null;
    const rtHost = createRealtimeClient({
      createClientFn: () => {
        supaHost = hub.createFakeSupabaseClient('host');
        return supaHost;
      }
    });
    const prHost = createPresenceManager(rtHost);
    const rtPeer = createRealtimeClient({
      createClientFn: () => {
        supaPeer = hub.createFakeSupabaseClient('peer');
        return supaPeer;
      }
    });
    const prPeer = createPresenceManager(rtPeer);

    const hostGame = createPhaseC2Harness({ RealtimeClient: rtHost, PresenceManager: prHost });
    const peerGame = createPhaseC2Harness({ RealtimeClient: rtPeer, PresenceManager: prPeer });

    const hostChar = Object.assign(GameData.createNewCharacter('호스트기사', 'knight'), {
      id: 'char_01_host',
      level: 25
    });
    hostChar.consumables[WHISPER_RETURN_SCROLL_ID] = 2;
    const peerChar = Object.assign(GameData.createNewCharacter('승계요정', 'elf'), {
      id: 'char_02_peer',
      level: 25
    });

    hostGame.loop.startSession('1234', hostChar.nickname, '1111', hostChar);
    peerGame.loop.startSession('1234', peerChar.nickname, '1111', peerChar);
    await new Promise((r) => setTimeout(r, 30));

    hostGame.actions.enterMap('ash_forest', 20, 20, true);
    peerGame.actions.enterMap('ash_forest', 21, 20, true);
    await new Promise((r) => setTimeout(r, 40));

    expect(supaHost.liveChannels.size).toBe(6);
    expect(supaPeer.liveChannels.size).toBe(6);

    // 보스 스폰 및 HP 58%로 피해 반영 후 스냅샷 동기화
    hostGame.actions.spawnFieldBoss();
    const hostBoss = hostGame.state.monsters.find((m) => m.tpl.isBoss);
    expect(hostBoss).toBeDefined();
    const expectedBossHp = Math.floor(hostBoss.maxHp * 0.58);
    hostBoss.hp = expectedBossHp;

    const baseNow = Date.now();
    hostGame.loop.stepTick(0.05, baseNow + 300, baseNow + 300);
    peerGame.loop.stepTick(0.05, baseNow + 320, baseNow + 320);
    await new Promise((r) => setTimeout(r, 20));

    expect(hostGame.loop.getOpenFieldHostState().isHost).toBe(true);
    const epochBefore = hostGame.loop.getOpenFieldHostState().epoch;

    // 호스트가 속삭임 귀환 서 사용 -> 속삭임 섬 6채널 전환 + 동료가 epoch + 1 호스트 자동 승계 및 보스 HP 보존
    expect(hostGame.actions.useConsumableItem(WHISPER_RETURN_SCROLL_ID, false)).toBe(true);
    await new Promise((r) => setTimeout(r, 45));
    peerGame.loop.stepTick(0.05, baseNow + 2500, baseNow + 2500);

    expect(hostChar.mapId).toBe('whisper_isle');
    expect(supaHost.liveChannels.size).toBe(6);
    expect(supaPeer.liveChannels.size).toBe(6);
    expect(hostGame.loop.getOpenFieldHostState().mode).toBe('safe');
    expect(peerGame.loop.getOpenFieldHostState().isHost).toBe(true);
    expect(peerGame.loop.getOpenFieldHostState().epoch).toBeGreaterThanOrEqual(epochBefore + 1);

    const inheritedBoss = peerGame.state.monsters.find((m) => m.tpl.isBoss);
    expect(inheritedBoss).toBeDefined();
    expect(inheritedBoss.hp).toBe(expectedBossHp);

    await hostGame.loop.disconnectMultiplayer();
    await peerGame.loop.disconnectMultiplayer();
  });

  it('5) 솔로 무전송 게이트 회귀 검증: 동일 맵 타 유저 0명 시 무작위 도약 서 move/fx 브로드캐스트 0건, 타 유저 1명 이상 시 즉시 snap 송신', async () => {
    const broadcastLog = [];
    const hub = createFakeRealtimeHub();
    const wrapWithBroadcastTap = (label) => {
      const base = hub.createFakeSupabaseClient(label);
      const origChannel = base.channel.bind(base);
      base.channel = (topic, opts) => {
        const ch = origChannel(topic, opts);
        const origSend = ch.send.bind(ch);
        ch.send = async (msg) => {
          if (msg?.type === 'broadcast') {
            broadcastLog.push({ label, topic, event: msg.event, payload: msg.payload });
          }
          return origSend(msg);
        };
        return ch;
      };
      return base;
    };

    let supaSolo = null;
    const rtSolo = createRealtimeClient({
      createClientFn: () => {
        supaSolo = wrapWithBroadcastTap('solo');
        return supaSolo;
      }
    });
    const prSolo = createPresenceManager(rtSolo);
    const soloGame = createPhaseC2Harness({ RealtimeClient: rtSolo, PresenceManager: prSolo });
    const soloChar = Object.assign(GameData.createNewCharacter('솔로도약자', 'elf'), {
      id: 'char_solo_leap',
      level: 44
    });
    soloChar.consumables[RANDOM_LEAP_SCROLL_ID] = 4;

    soloGame.loop.startSession('1234', soloChar.nickname, '1111', soloChar);
    await new Promise((r) => setTimeout(r, 30));
    soloGame.actions.enterMap('forgotten_crypt_b2', 20, 20, true);
    await new Promise((r) => setTimeout(r, 45));

    expect(supaSolo.liveChannels.size).toBe(6);
    expect(rtSolo.getHandoffState()).toBe('ACTIVE');

    // 솔로 상태에서 브로드캐스트 로그 비운 뒤 무작위 도약 서 사용 -> 로컬 좌표 이동 성공 + 브로드캐스트 0건
    broadcastLog.length = 0;
    const beforeSoloX = soloChar.x;
    const beforeSoloY = soloChar.y;
    const soloLeapOk = soloGame.actions.useConsumableItem(RANDOM_LEAP_SCROLL_ID, false, {
      rng: createSeededRng(8080)
    });
    expect(soloLeapOk).toBe(true);
    expect(Math.hypot(soloChar.x - beforeSoloX, soloChar.y - beforeSoloY)).toBeGreaterThanOrEqual(
      RANDOM_LEAP_MIN_SAFE_DIST_TILES
    );
    expect(broadcastLog.filter((b) => b.label === 'solo')).toHaveLength(0);

    // 동료 1명이 동일 맵(forgotten_crypt_b2)에 진입하고 1.5초 쿨다운이 경과한 뒤 도약 시 snap:true 브로드캐스트 송신
    let supaWatcher = null;
    const rtWatcher = createRealtimeClient({
      createClientFn: () => {
        supaWatcher = wrapWithBroadcastTap('watcher');
        return supaWatcher;
      }
    });
    const prWatcher = createPresenceManager(rtWatcher);
    const watcherGame = createPhaseC2Harness({ RealtimeClient: rtWatcher, PresenceManager: prWatcher });
    const watcherChar = Object.assign(GameData.createNewCharacter('관측마법사', 'wizard'), {
      id: 'char_watcher_leap',
      level: 44
    });
    watcherGame.loop.startSession('1234', watcherChar.nickname, '1111', watcherChar);
    await new Promise((r) => setTimeout(r, 30));
    watcherGame.actions.enterMap('forgotten_crypt_b2', 22, 22, true);
    await new Promise((r) => setTimeout(r, 45));

    expect(supaSolo.liveChannels.size).toBe(6);
    expect(supaWatcher.liveChannels.size).toBe(6);

    for (let i = 0; i < 34; i += 1) {
      soloGame.loop.stepTick(0.05, 1_700_000_200_000 + i * 50, 1_700_000_200_000 + i * 50);
    }
    expect(soloGame.state.actorState.leapScrollCd).toBe(0);

    broadcastLog.length = 0;
    const multiLeapOk = soloGame.actions.useConsumableItem(RANDOM_LEAP_SCROLL_ID, false, {
      rng: createSeededRng(9090)
    });
    expect(multiLeapOk).toBe(true);
    const soloSentInMulti = broadcastLog.filter((b) => b.label === 'solo');
    expect(
      soloSentInMulti.some(
        (b) =>
          b.topic.endsWith(':move') &&
          b.payload?.snap === true &&
          b.payload?.reason === 'leap' &&
          b.payload?.anim === 'idle'
      )
    ).toBe(true);
    expect(soloSentInMulti.some((b) => b.topic.endsWith(':fx'))).toBe(true);

    await soloGame.loop.disconnectMultiplayer();
    await watcherGame.loop.disconnectMultiplayer();
  });
});
