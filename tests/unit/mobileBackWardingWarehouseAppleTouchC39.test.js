import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import {
  getEquipAffix,
  aggregateEquippedAffixModifiers
} from '../../src/core/equipAffixes.js';
import { buildPaperDollModel } from '../../src/ui/paperDollView.js';
import {
  BACK_GUARD_STATE_KEY,
  MOBILE_BACK_ACTIONS,
  resolveMobileBackAction,
  armHistoryBackGuard
} from '../../src/ui/backExitGuard.js';
import {
  readLiveViewportMetrics,
  mapClientPointerToCanvas,
  bindUnifiedViewportResize
} from '../../src/game/viewportCamera.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain, computeViewportLayout } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createEngineHarness(customRealtimeHandlers = null) {
  const listeners = customRealtimeHandlers || {};
  const noopClient = {
    on: (channel, fn) => {
      listeners[channel] = fn;
      return () => {
        delete listeners[channel];
      };
    },
    connectRoom: async () => ({ ok: true }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => false,
    sendCombat: () => false,
    sendState: () => false,
    flushPriorityEvent: () => false,
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const noopPresence = {
    attach: () => {},
    detach: () => {},
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => [],
    getOnlineCount: () => 1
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
  const renderer = Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, renderer, entities, combat, input, loop, listeners };
}

describe('[Phase C39] 모바일 취소 종료 확인 · 결계의 1~5단계 보스 공방 · 개인 창고 복귀 방지 · Apple iOS 터치 정합 검증', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted?.()) SoundEngine.toggleMute?.();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) 모바일 취소(뒤로가기) 가드: 열린 서브 팝업/모달을 우선 닫고 기본 화면에서는 종료 확인 팝업을 호출한다', () => {
    expect(resolveMobileBackAction({ allowImmediateExit: true })).toBe(
      MOBILE_BACK_ACTIONS.BYPASS_EXIT
    );
    expect(
      resolveMobileBackAction({
        exitConfirmOpen: true,
        activeModalOpen: true
      })
    ).toBe(MOBILE_BACK_ACTIONS.CLOSE_EXIT_CONFIRM);
    expect(
      resolveMobileBackAction({
        identifyPopupOpen: true,
        activeModalOpen: true
      })
    ).toBe(MOBILE_BACK_ACTIONS.CLOSE_IDENTIFY_POPUP);
    expect(
      resolveMobileBackAction({
        settingsPopoverOpen: true,
        activeModalOpen: false
      })
    ).toBe(MOBILE_BACK_ACTIONS.CLOSE_SETTINGS_POPOVER);
    expect(
      resolveMobileBackAction({
        enchantPendingActive: true,
        activeModalOpen: true
      })
    ).toBe(MOBILE_BACK_ACTIONS.CANCEL_ENCHANT_PENDING);
    expect(
      resolveMobileBackAction({
        activeModalOpen: true
      })
    ).toBe(MOBILE_BACK_ACTIONS.CLOSE_ACTIVE_MODAL);
    expect(resolveMobileBackAction({})).toBe(MOBILE_BACK_ACTIONS.OPEN_EXIT_CONFIRM);

    // History 센티넬 중복 적재 방지 및 popstate 직후 forcePush 재장전 확인
    const stack = [{ page: 'root' }];
    const mockWin = {
      history: {
        get state() {
          return stack[stack.length - 1];
        },
        pushState(st) {
          stack.push(st);
        }
      }
    };
    const r1 = armHistoryBackGuard(mockWin);
    expect(r1).toEqual({ armed: true, pushed: true });
    expect(stack.length).toBe(2);
    expect(mockWin.history.state[BACK_GUARD_STATE_KEY]).toBe(true);

    // 이미 센티넬 상태일 때 중복 pushState 하지 않음
    const r2 = armHistoryBackGuard(mockWin);
    expect(r2).toEqual({ armed: true, pushed: false });
    expect(stack.length).toBe(2);

    // popstate 로 센티넬이 빠진 직후 forcePush 로 즉시 재적재
    stack.pop();
    const r3 = armHistoryBackGuard(mockWin, { forcePush: true });
    expect(r3).toEqual({ armed: true, pushed: true });
    expect(stack.length).toBe(2);

    const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toContain('id="exitConfirmBackdrop"');
    expect(indexHtml).toContain('정말 게임을 종료하시겠습니까?');
    expect(indexHtml).toContain('id="btnExitConfirmCancel"');
    expect(indexHtml).toContain('id="btnExitConfirmAccept"');
  });

  it('2) 결계의(warding) 1~5단계: 고정 방어력/보스장판 대신 보스 피해 1~5% 감소 및 보스 타격 1~5% 증가가 단계별로 정확히 적용된다', async () => {
    for (let tier = 1; tier <= 5; tier += 1) {
      const af = getEquipAffix('warding', tier);
      expect(af.prefix).toBe('결계의');
      expect(af.def).toBe(0);
      expect(af.bossTelegraphReduction).toBe(0);
      expect(af.bossDamageReduction).toBeCloseTo(tier * 0.01, 6);
      expect(af.bossDamageBonus).toBeCloseTo(tier * 0.01, 6);
      expect(af.summary).toBe(`보스 피해 -${tier}% · 보스 타격 +${tier}%`);
    }

    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    try {
      const h = createEngineHarness();
      const hero = GameData.createNewCharacter('결계검증기사', 'knight');
      hero.level = 45;
      hero.equipment.weapon = GameData.instantiateEquip('sword_oath', 9, null);
      // 기본 스탯 고정용 무접두 반지
      hero.equipment.ring1 = GameData.instantiateEquip('ring_iron_oath', 0, null);
      h.loop.startSession('1234', hero.nickname, '1111', hero);
      h.entities.enterMap('ash_forest', 20, 20, true);
      h.combat.recalcStats();

      const baseDef = h.state.derivedStats.def;

      const makeMob = (isBoss) => ({
        uid: isBoss ? 'boss_target' : 'normal_target',
        slotId: isBoss ? 99 : 12,
        spawnSeq: 1,
        monsterId: 'orc_chief',
        x: hero.x + 1,
        y: hero.y,
        hp: 50000,
        maxHp: 50000,
        def: 20,
        atk: 260,
        stunTimer: 0,
        tpl: {
          ...GameData.MONSTERS.orc_chief,
          isBoss,
          hp: 50000,
          def: 20,
          atk: 260
        }
      });

      // 무접두 기준 보스/일반몹 가하는 피해 및 받는 피해 측정
      const plainBoss = makeMob(true);
      const plainNormal = makeMob(false);
      h.state.monsters = [plainBoss, plainNormal];
      h.combat.resolvePlayerHitOnMonster(plainBoss, 1.0, { guaranteedHit: true });
      h.combat.resolvePlayerHitOnMonster(plainNormal, 1.0, { guaranteedHit: true });
      const baseOutBossDmg = 50000 - plainBoss.hp;
      const baseOutNormalDmg = 50000 - plainNormal.hp;
      expect(baseOutBossDmg).toBeGreaterThan(50);

      hero.hp = h.state.derivedStats.maxHp;
      const baseBossInHit = h.combat.applyDamageToPlayer(260, true, {
        attackKind: 'melee',
        attacker: plainBoss
      });
      hero.hp = h.state.derivedStats.maxHp;
      const baseNormalInHit = h.combat.applyDamageToPlayer(260, false, {
        attackKind: 'melee',
        attacker: plainNormal
      });

      // 1단계(1%) ~ 5단계(5%) 순차 장착 시 방어력은 변하지 않고 보스 타격 +1~+5%, 보스 피격 -1~-5% 정확 반영
      for (const tier of [1, 2, 3, 4, 5]) {
        hero.equipment.ring1 = GameData.instantiateEquip('ring_iron_oath', 0, 'warding', {
          affixTier: tier,
          identified: true
        });
        hero.equipment.ring1.randomStats = { affix_tier: tier };
        h.combat.recalcStats();

        expect(h.state.derivedStats.def).toBe(baseDef);
        expect(h.state.derivedStats.bossDamageReduction).toBeCloseTo(tier * 0.01, 6);
        expect(h.state.derivedStats.bossDamageBonus).toBeCloseTo(tier * 0.01, 6);

        const bossMob = makeMob(true);
        const normalMob = makeMob(false);
        h.state.monsters = [bossMob, normalMob];
        h.combat.resolvePlayerHitOnMonster(bossMob, 1.0, { guaranteedHit: true });
        h.combat.resolvePlayerHitOnMonster(normalMob, 1.0, { guaranteedHit: true });

        const dealtBoss = 50000 - bossMob.hp;
        const dealtNormal = 50000 - normalMob.hp;
        expect(dealtNormal).toBe(baseOutNormalDmg);
        expect(dealtBoss).toBe(Math.round(baseOutBossDmg * (1 + tier * 0.01)));

        hero.hp = h.state.derivedStats.maxHp;
        const takenBoss = h.combat.applyDamageToPlayer(260, true, {
          attackKind: 'melee',
          attacker: bossMob
        });
        hero.hp = h.state.derivedStats.maxHp;
        const takenNormal = h.combat.applyDamageToPlayer(260, false, {
          attackKind: 'melee',
          attacker: normalMob
        });

        expect(takenNormal.damage).toBe(baseNormalInHit.damage);
        expect(takenBoss.damage).toBe(Math.round(baseBossInHit.damage * (1 - tier * 0.01)));
      }

      // 페이퍼돌 뷰 모델 및 C39 SQL 마이그레이션 정합성 확인
      const doll = buildPaperDollModel(hero, GameData.EQUIP_TEMPLATES, GameData.ENCHANT_RULES);
      expect(doll.bySlot.ring1.bossDamageReduction).toBeCloseTo(0.05, 6);
      expect(doll.bySlot.ring1.bossDamageBonus).toBeCloseTo(0.05, 6);

      const agg = aggregateEquippedAffixModifiers(hero.equipment);
      expect(agg.def).toBe(0);
      expect(agg.bossDamageReduction).toBeCloseTo(0.05, 6);
      expect(agg.bossDamageBonus).toBeCloseTo(0.05, 6);

      const sqlC39 = fs.readFileSync(
        path.join(REPO_ROOT, 'supabase/migrations/20270102150000_phase_c39_warding_boss_affix_sync.sql'),
        'utf8'
      );
      expect(sqlC39).toContain('create or replace function public.calc_character_combat_stats');
      expect(sqlC39).not.toContain("when 'warding' then");
      expect(sqlC39).toContain("'schema_version', '20270102150000_phase_c39_warding_boss_affix_sync'");

      await h.loop.disconnectMultiplayer();
    } finally {
      randSpy.mockRestore();
    }
  });

  it('3) 창고 아이템 복귀 방지: 거래 요청 대기 중 강제 저장, 타인 social_sync 덮어쓰기 차단, 비동기 저장 완료 후 리로드 순서가 보장된다', async () => {
    const realtimeListeners = {};
    const h = createEngineHarness(realtimeListeners);
    const hero = GameData.createNewCharacter('창고보존영웅', 'knight');
    hero.id = '00000000-0000-0000-0000-000000000390';
    const depositedSword = GameData.instantiateEquip('sword_oath', 7, 'warding', {
      affixTier: 5,
      identified: true
    });
    depositedSword.rowId = 555;
    hero.bagEquips = [depositedSword];
    hero.warehouse = { cur: 0, gold: 0, equips: [] };

    // 서버 DB 모사 상태 (초기에는 가방 bag_slot=50 에 존재)
    let serverDbBagItems = [
      {
        id: 555,
        item_id: 'sword_oath',
        enhance: 7,
        qty: 1,
        bag_slot: 50,
        equip_slot: 'weapon',
        equipped: false,
        durability: 100,
        bound: false,
        affix_id: 'warding',
        identified: true,
        random_stats: { affix_tier: 5 },
        locked: false
      }
    ];
    let serverDbWarehouseItems = [];

    let releaseInFlightSave = null;
    const inFlightGate = new Promise((resolve) => {
      releaseInFlightSave = resolve;
    });

    vi.spyOn(SessionManager, 'getToken').mockReturnValue('tok_c39_wh');
    vi.spyOn(StorageService, 'getSession').mockReturnValue({
      roomCode: '1234',
      nickname: hero.nickname,
      token: 'tok_c39_wh',
      characterId: hero.id
    });

    const saveSpy = vi.spyOn(StorageService, 'saveGame').mockImplementation(async (_c, _n, _p, snap) => {
      await inFlightGate;
      const patch = StorageService.buildProgressPatch(snap);
      serverDbBagItems = (patch.items || [])
        .filter((r) => r.equipped || Number(r.bag_slot ?? 0) < 1000)
        .map((r, i) => ({ ...r, id: 800 + i }));
      serverDbWarehouseItems = (patch.items || [])
        .filter((r) => !r.equipped && Number(r.bag_slot ?? 0) >= 1000)
        .map((r, i) => ({ ...r, id: 1800 + i }));
      return {
        ok: true,
        remote: true,
        itemsSynced: true,
        accepted: ['items', 'cur', 'warehouse_cur'],
        rejected: []
      };
    });

    vi.spyOn(StorageService, 'waitForPendingSaves').mockImplementation(() => inFlightGate);

    const getCharSpy = vi.spyOn(SessionManager, 'callAuthedRpc').mockImplementation(async (rpcName) => {
      if (rpcName === 'api_get_character') {
        return {
          ok: true,
          server_time: '2027-01-02T06:20:00Z',
          character: {
            id: hero.id,
            room_code: '1234',
            name: hero.nickname,
            class_id: 'knight',
            level: hero.level,
            exp: hero.exp,
            cur: hero.cur,
            warehouse_cur: hero.warehouse.cur
          },
          items: serverDbBagItems,
          warehouse: serverDbWarehouseItems,
          alignment: 500
        };
      }
      return { ok: true };
    });

    h.loop.startSession('1234', hero.nickname, '1111', hero);
    // 미응답 1:1 거래 요청(status: 'requested')이 걸려 있는 상황 시뮬레이션
    h.state.socialState.trade = { id: 'tr_pending_1', status: 'requested' };

    // A. 창고 보관 시작 (네트워크 응답 지연 중)
    const transferPromise = h.combat.transferPersonalWarehouse({
      action: 'deposit_equip',
      uid: depositedSword.uid
    });
    expect(hero.bagEquips.length).toBe(0);
    expect(hero.warehouse.equips.length).toBe(1);
    expect(hero.warehouse.equips[0].bagSlot).toBe(1000);
    expect(hero.warehouse.equips[0].rowId).toBeNull();
    // 거래 요청 대기 중이어도 force:true 로 즉시 saveGame 이 호출되어야 함
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // B. 저장이 아직 진행 중일 때 방 내 타인의 결의단 공용 창고 브로드캐스트(targetId 없음, reloadChar: true) 수신
    await h.loop.connectMultiplayer();
    realtimeListeners.state?.({
      type: 'social_sync',
      domain: 'guild',
      targetId: null,
      reloadChar: true
    });
    // 타인의 방 전체 브로드캐스트는 내 api_get_character 리로드를 유발하지 않아야 함
    expect(getCharSpy).not.toHaveBeenCalledWith('api_get_character', expect.anything());
    expect(hero.bagEquips.length).toBe(0);
    expect(hero.warehouse.equips.length).toBe(1);

    // C. 수동 상점/자동보급 등으로 reloadAuthoritativeCharacter 가 호출되어도 진행 중 창고 저장 완료 후 최신 DB를 읽어야 함
    const reloadPromise = h.combat.reloadAuthoritativeCharacter({ preserveLocalPosition: true });
    releaseInFlightSave();
    await transferPromise;
    await reloadPromise;

    // 몇 분 뒤 리로드가 실행된 이후에도 아이템은 인벤토리로 되돌아오지 않고 창고(bag_slot >= 1000)에 그대로 유지됨
    expect(hero.bagEquips.length).toBe(0);
    expect(hero.warehouse.equips.length).toBe(1);
    expect(hero.warehouse.equips[0].templateId).toBe('sword_oath');

    // D. 개인 창고 100칸 상한 초과 입고 차단 검증
    hero.warehouse.equips = Array.from({ length: 100 }, (_, i) => {
      const eq = GameData.instantiateEquip('wp_knight_1', 0, null);
      eq.bagSlot = 1000 + i;
      return eq;
    });
    const extraEq = GameData.instantiateEquip('wp_knight_2', 0, null);
    hero.bagEquips = [extraEq];
    const fullRes = await h.combat.transferPersonalWarehouse({
      action: 'deposit_equip',
      uid: extraEq.uid
    });
    expect(fullRes.ok).toBe(false);
    expect(fullRes.code).toBe('WAREHOUSE_FULL');
    expect(hero.bagEquips.length).toBe(1);
    expect(hero.warehouse.equips.length).toBe(100);

    await h.loop.disconnectMultiplayer();
  });

  it('4) Apple iOS/iPadOS 터치 좌표 정합: visualViewport 최우선 반영, 회전 직후 구형 rect 축 왜곡 보정, 보조 손가락 오터치 차단이 동작한다', () => {
    // A. readLiveViewportMetrics 가 지연된 layout rect 대신 visualViewport 실측 크기를 우선 반환
    const iosWin = {
      innerWidth: 390,
      innerHeight: 844,
      devicePixelRatio: 3,
      visualViewport: {
        width: 390,
        height: 762,
        scale: 1,
        offsetLeft: 0,
        offsetTop: 0
      }
    };
    const staleCanvas = {
      style: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 })
    };
    const metrics = readLiveViewportMetrics(iosWin, staleCanvas);
    expect(metrics.cssWidth).toBe(390);
    expect(metrics.cssHeight).toBe(762);

    // B. iPhone 세로(390x844) -> 가로(844x390) 회전 직후 rect 가 아직 세로(390x844)를 반환하더라도
    //    visualViewport(844x390) 기준으로 터치 역투영이 왜곡 없이 정확한 월드 타일을 가리켜야 함
    const rotatedVv = { width: 844, height: 390, offsetLeft: 0, offsetTop: 0, scale: 1 };
    const stalePortraitRect = { left: 0, top: 0, width: 390, height: 844 };
    const landLayout = computeViewportLayout({ cssWidth: 844, cssHeight: 390, dpr: 3 });

    const pointerListeners = {};
    const mockCanvas = {
      width: landLayout.canvasWidth,
      height: landLayout.canvasHeight,
      style: {},
      ctx: {
        imageSmoothingEnabled: true,
        clearRect: () => {},
        save: () => {},
        restore: () => {}
      },
      getBoundingClientRect: () => stalePortraitRect,
      addEventListener: (ev, fn) => {
        pointerListeners[ev] = fn;
      },
      removeEventListener: () => {}
    };

    const hero = GameData.createNewCharacter('애플터치기사', 'knight');
    hero.mapId = 'ash_forest';
    hero.x = 20;
    hero.y = 20;

    const state = {
      canvas: mockCanvas,
      ctx: mockCanvas.ctx,
      player: hero,
      hudInsets: { top: 0, bottom: 0 },
      monsters: [],
      groundDrops: [],
      groundEffects: [],
      actorState: { moveTarget: null, targetMonster: null, interactTarget: null }
    };
    const actions = {};
    const renderer = Object.assign(actions, createRendererDomain({ state, actions }));
    const input = Object.assign(actions, createInputDomain({ state, actions }));
    const camIso = renderer.worldToIso(hero.x, hero.y);
    state.camera.isoX = camIso.ix;
    state.camera.isoY = camIso.iy;

    const rotatedWin = {
      innerWidth: 844,
      innerHeight: 390,
      devicePixelRatio: 3,
      visualViewport: rotatedVv,
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    const pipe = bindUnifiedViewportResize({
      win: rotatedWin,
      canvasEl: mockCanvas,
      onResize: (m) => renderer.applyViewportLayout(m)
    });
    actions.syncViewportNow = (r) => pipe.syncNow(r);
    pipe.syncNow('ios_rotate');

    expect(mockCanvas.style.width).toBe('844px');
    expect(mockCanvas.style.height).toBe('390px');

    // 원하는 목표 타일(우상단 23.5, 17.5)의 화면 좌표를 구해 mapClientPointerToCanvas 역투영 검증
    const desiredTile = { wx: 23.5, wy: 17.5 };
    const scr = renderer.worldToScreen(desiredTile.wx, desiredTile.wy);
    const clientX = scr.sx * (844 / mockCanvas.width);
    const clientY = scr.sy * (390 / mockCanvas.height);

    const mapped = mapClientPointerToCanvas(
      clientX,
      clientY,
      stalePortraitRect,
      mockCanvas.width,
      mockCanvas.height,
      rotatedVv
    );
    const worldBack = renderer.screenToWorld(mapped.sx, mapped.sy);
    expect(worldBack.wx).toBeCloseTo(desiredTile.wx, 5);
    expect(worldBack.wy).toBeCloseTo(desiredTile.wy, 5);

    // C. 보조 멀티터치 손가락(isPrimary: false) 터치는 이동 목표를 오염시키지 않아야 함
    input.bindInputEvents(mockCanvas);
    state.actorState.moveTarget = { x: 20, y: 20 };
    pointerListeners.pointerdown({
      clientX: 10,
      clientY: 10,
      isPrimary: false,
      pointerType: 'touch'
    });
    expect(state.actorState.moveTarget).toEqual({ x: 20, y: 20 });

    // CSS 에 iOS 16px 입력창 자동 줌 방지 규칙이 포함되어 있는지 검증
    const css = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/style.css'), 'utf8');
    expect(css).toContain('@supports (-webkit-touch-callout: none)');
    expect(css).toContain('font-size: 16px !important;');

    pipe.destroy();
    input.unbindInputEvents();
  });
});
