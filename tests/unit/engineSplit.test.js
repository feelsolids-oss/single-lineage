import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import {
  calcExpNeeded,
  salvageDuplicateLegendary,
  LEGENDARY_COOLDOWN_SECONDS
} from '../../src/core/rules.js';
import { createSeededRng, runBalanceSimulation } from '../../scripts/sim-balance.mjs';
import { GameEngine } from '../../src/core/gameEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createHeadlessHarness() {
  const noopClient = {
    on: () => () => {}, connectRoom: async () => ({ ok: false }), disconnectRoom: async () => {},
    sendMove: () => false, sendFx: () => false, sendState: () => false,
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const noopPresence = {
    attach: () => {}, detach: () => {}, updateState: () => {},
    onChange: () => () => {}, getOnlineList: () => [], getOnlineCount: () => 0
  };
  const state = {
    net: { RealtimeClient: noopClient, PresenceManager: noopPresence, ready: Promise.resolve() },
    callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
  };
  const actions = {
    setCallbacks: (cb) => { state.callbacks = { ...state.callbacks, ...cb }; },
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  const renderer = Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, renderer, entities, combat, input, loop };
}

function calcCumulativeExp(level, exp) {
  let sum = Math.max(0, Math.floor(Number(exp) || 0));
  for (let lv = 1; lv < level; lv += 1) sum += calcExpNeeded(lv);
  return sum;
}

describe('[PH-2] gameEngine.js 5모듈 분할 및 런타임 동등성 검증', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true, can_claim: true, claimed_today: false, remaining_seconds: 0
    });
    vi.spyOn(StorageService, 'pushGlobalNotice').mockResolvedValue({ ok: true });
  });

  afterEach(async () => {
    await GameEngine.disconnectMultiplayer();
    vi.restoreAllMocks();
  });

  it('1) 모듈 경계·라인 수: gameEngine.js <= 200줄 및 src/game 5개 도메인 개별 로드·비순환 확인', () => {
    const engineLines = fs.readFileSync(path.join(REPO_ROOT, 'src/core/gameEngine.js'), 'utf8').split(/\r?\n/);
    expect(engineLines.length).toBeLessThanOrEqual(200);
    expect(Math.max(...engineLines.map((l) => l.length))).toBeLessThanOrEqual(120);

    const domainFiles = ['combat.js', 'entities.js', 'renderer.js', 'input.js', 'loop.js'];
    for (const file of domainFiles) {
      const src = fs.readFileSync(path.join(REPO_ROOT, 'src/game', file), 'utf8');
      expect(src).not.toMatch(/from\s+['"]\.\.\/core\/gameEngine\.js['"]/);
      for (const peer of domainFiles) if (peer !== file) expect(src).not.toContain(`./${peer}`);
    }
    for (const fn of [createCombatDomain, createEntitiesDomain, createRendererDomain, createInputDomain, createLoopDomain]) {
      expect(typeof fn()).toBe('object');
    }
  });

  it('2) 공개 API 시그니처 불변성: export 키 및 32개 메서드 이름·인자 길이 보존 확인', async () => {
    const mod = await import('../../src/core/gameEngine.js');
    expect(Object.keys(mod)).toEqual(['GameEngine']);
    const expectedArity = {
      setCallbacks: 1, startSession: 4, disconnectMultiplayer: 0, getNetMetrics: 0,
      getGroundDropCount: 0, getLegendaryCooldownState: 0, refreshLegendaryCooldown: 0,
      tryClaimLegendaryDrop: 1, getSocialState: 0, refreshSocialState: 0,
      reloadAuthoritativeCharacter: 0, runSocialAssetMutation: 1, getOnlinePeers: 0,
      attackPlayerTarget: 1, applyDamageToPlayer: 1, recalcStats: 0, getState: 0,
      useQuickslot: 1, useConsumableItem: 1, usePrimarySkill: 0, useSecondarySkill: 0,
      performEnchant: 2, equipItemFromBag: 1, unequipSlot: 1, applyPolymorph: 1,
      pickupNearestOrInteract: 0, toggleAutoHunt: 0, saveCurrentCharacter: 0,
      enterMap: 3, ensurePlayerUnstuck: 0, resetMovementInputs: 0, log: 1
    };
    expect(Object.keys(GameEngine).sort()).toEqual(Object.keys(expectedArity).sort());
    for (const [fnName, arity] of Object.entries(expectedArity)) {
      expect(typeof GameEngine[fnName]).toBe('function');
      expect(GameEngine[fnName].length).toBe(arity);
    }
  });

  it('3-A) 스모크 3종: 초기화·스폰, 이동·전투 틱, 아이템 획득/중복 전설 분해/직렬화 연동', async () => {
    const hero = GameData.createNewCharacter('스모크기사', 'knight');
    GameEngine.startSession('1234', hero.nickname, '1111', hero);
    GameEngine.enterMap('ash_forest');
    const st1 = GameEngine.getState();
    expect(st1.player.mapId).toBe('ash_forest');
    expect(st1.monsters).toHaveLength(GameData.MAPS.ash_forest.spawnZones.reduce((s, z) => s + z.count, 0));

    const h = createHeadlessHarness();
    const runner = GameData.createNewCharacter('틱검증', 'knight');
    h.loop.startSession('1234', runner.nickname, '1111', runner);
    h.entities.enterMap('ash_forest', 12, 12, true);
    const [sx, sy] = [h.state.player.x, h.state.player.y];
    h.state.keysHeld.d = true;
    h.loop.stepTick(0.05, 1000, 1000);
    h.input.resetMovementInputs({ clearTargets: true });
    expect(Math.hypot(h.state.player.x - sx, h.state.player.y - sy)).toBeGreaterThan(0.05);

    const prevCur = h.state.player.cur;
    const targetMob = Object.assign(h.state.monsters[0], { x: h.state.player.x + 0.8, y: h.state.player.y, hp: 1 });
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    h.combat.performNormalAttack(targetMob);
    expect(h.state.player.stats.kills).toBe(1);
    // 비장비(뎅·소모품·재료)는 처치 즉시 인벤토리/보유 뎅으로 직행하고, 장비만 땅에 드랍됨
    expect(h.state.player.cur).toBeGreaterThan(prevCur);
    for (const d of h.state.groundDrops) {
      expect(d.kind).toBe('equip');
      Object.assign(d, { x: h.state.player.x, y: h.state.player.y });
    }
    h.entities.spawnGroundDrop(
      {
        kind: 'equip',
        templateId: 'wp_knight_1',
        name: GameData.EQUIP_TEMPLATES.wp_knight_1.name,
        iconType: GameData.EQUIP_TEMPLATES.wp_knight_1.iconType,
        rarity: 'common',
        x: h.state.player.x,
        y: h.state.player.y
      },
      'ash_forest'
    );
    expect(h.entities.getGroundDropCount('ash_forest')).toBeGreaterThan(0);
    while (h.state.groundDrops.length > 0) h.entities.pickupNearestOrInteract();
    expect(h.entities.getGroundDropCount('ash_forest')).toBe(0);

    const [leg1, leg2] = [GameData.instantiateEquip('sword_judgment', 3), GameData.instantiateEquip('sword_judgment', 0)];
    h.state.player.bagEquips.push(leg1, leg2);
    expect(h.combat.equipItemFromBag(leg1.uid).ok).toBe(true);
    const salv = salvageDuplicateLegendary(
      h.state.player,
      h.state.player.bagEquips.findIndex((e) => e.uid === leg2.uid),
      { ...GameData.CONSUMABLES, ...GameData.EQUIP_TEMPLATES }
    );
    expect(salv).toMatchObject({ ok: true, materialId: 'star_iron', addedQty: 2 });

    let saved = null;
    StorageService.saveGame.mockImplementationOnce(async (_c, _n, _p, snap) => { saved = JSON.parse(JSON.stringify(snap)); return { ok: true }; });
    await h.loop.saveCurrentCharacter(true);
    expect(saved.equipment.weapon.templateId).toBe('sword_judgment');
    expect(saved.consumables.star_iron).toBe(2);
    await h.loop.disconnectMultiplayer();
  });

  it('3-B) 10분(600초) 사냥 시뮬레이션 결정론 일치 및 기준선 대비 오차 ±2% 이내 동등성', async () => {
    // [P5-2] ember_tomb_lord 고유 패턴 2종 주입 및 자동사냥 장판 회피 AI 반영 신규 스냅샷 기준선
    // (이전 BASELINE_P3_2: { kills: 46, totalExp: 18342, totalGold: 19810 } -> 보스 토벌 포함 kills=46 유지, 패턴 회피 24회/피격 0회/사망 0회 검증 완료)
    // [P12-1] 최소 보존 MP 20% 가드·0.25초 오토 틱 게이트·생존기(반격 태세) 자동 발동 반영 신규 스냅샷 기준선
    // (이전 BASELINE_P5_2: { kills: 46, totalExp: 17466, totalGold: 16702 } -> 의도된 정책 변경으로 재기준화, 동일 시드 결정론은 runA === runB 로 계속 검증)
    // [Phase C2] 이동 주문서 2종 드롭 테이블 배분 및 물약 소진 시 스마트 위기 자동 귀환(속삭임 귀환 서) 반영 재기준화
    // (이전 BASELINE_P12_1: { kills: 47, totalExp: 9928, totalGold: 14548 } -> 보스 토벌 후 물약 소진 시 사망 0회 안전 귀환 검증)
    // [Phase C3] 언데드 태그 약점(서약의 장검·충격 스턴 vsTags) 및 정화의 성수 드롭·스마트 자동 복용 반영 재기준화
    // (이전 BASELINE_C2: { kills: 39, totalExp: 9652, totalGold: 11692 } -> 언데드 특효 반영 및 사망 0회 안전 귀환 검증)
    // [Phase C4] 제작 재료 5종 및 비전 각인서 보조 드롭 테이블 배분(PRNG 스트림 갱신) 반영 재기준화
    // (이전 BASELINE_C3: { kills: 43, totalExp: 10112, totalGold: 17615 } -> 사망 0회 및 밸런스 밴드 전수 유지 검증)
    // [Phase C1-B] 잿불왕 무덤군주 귀속 촉매(결속의 심연 결정) 입문 드롭 연결(PRNG 스트림 갱신) 반영 재기준화
    // (이전 BASELINE_C4: { kills: 41, totalExp: 9786, totalGold: 11310 } -> runA === runB 결정론 및 밸런스 밴드 전수 유지 검증)
    // [Phase C5] 5단계 성향 질서(+4%)/고결한 질서(+8%) 물약 회복 효율 보너스 반영 재기준화
    // (이전 BASELINE_C1B: { kills: 56, totalExp: 14202, totalGold: 14103 } -> 물약 회복 보너스로 10분 완주, runA === runB 결정론·사망 0회·밸런스 밴드 전수 유지 검증)
    // [Phase C6] 잿불왕 무덤군주 영혼 결속석·동행 계약석 보조 드롭 테이블 연결(PRNG 스트림 갱신) 반영 재기준화
    // (이전 BASELINE_C5: { kills: 111, totalExp: 17368, totalGold: 17369 } -> runA === runB 결정론·사망 0회 안전 귀환·밸런스 밴드 전수 유지 검증)
    // [Phase C11] 잿빛 강령술사·잿불왕 무덤군주 심연 골편·비전 도약 강화 서 드롭 테이블 확장(PRNG 스트림 갱신) 반영 재기준화
    // (이전 BASELINE_C6: { kills: 47, totalExp: 9900, totalGold: 11361 } -> runA === runB 결정론·사망 0회·밸런스 밴드 전수 유지 검증)
    // [Phase C13-B] 10-슬롯 신규 장비(장갑·부츠·반지·목걸이) 드랍 전용 전환에 따른 초·중반 드롭 테이블 확장(PRNG 스트림 갱신) 반영 재기준화
    // (이전 BASELINE_C11: { kills: 41, totalExp: 9506, totalGold: 11137 } -> runA === runB 결정론·밸런스 밴드 전수 유지 검증)
    // [Phase C24] 장비 제외 모든 재화(뎅)·소모품·재료 처치 즉시 인벤토리 획득 전환(바닥 좌표 PRNG 생략 및 무손실 직획득) 반영 재기준화
    // (이전 BASELINE_C13B: { kills: 34, totalExp: 7128, totalGold: 4418 } -> runA === runB 결정론·밸런스 밴드 전수 유지 검증)
    // [Phase C26] 보스 광역 공격 추가·보스 패턴 자동회피 삭제·중복 주문서 드롭 테이블 단일화 반영 재기준화
    // (이전 BASELINE_C24: { kills: 50, totalExp: 9768, totalGold: 17013 } -> runA === runB 결정론·밸런스 밴드 전수 유지 검증)
    // [Phase C27] 보스 출현 조건 잡몹 500마리당 1회 전환 및 정화의 성수 제거 반영 재기준화
    // (이전 BASELINE_C26: { kills: 46, totalExp: 9464, totalGold: 12022 } -> 10분 솔로 사냥 중 일반몹 연속 파밍으로 kills=93, runA === runB 결정론·밸런스 밴드 전수 유지 검증)
    // [Phase C31] 철갑기사 반격 태세 쿨타임 8초(지속 8초) 상시 유지 및 가방 150칸+초과 줍기 정책 반영 재기준화
    // (이전 BASELINE_C27: { kills: 93, totalExp: 22750, totalGold: 12642 } -> 반격 태세 상시 유지 반영, runA === runB 결정론·밸런스 밴드 전수 유지 검증)
    const BASELINE_P5_2 = { kills: 86, totalExp: 23244, totalGold: 12701 };
    const runTenMinHunt = async (seed) => {
      const randSpy = vi.spyOn(Math, 'random').mockImplementation(createSeededRng(seed));
      let simClockMs = 1_700_000_000_000;
      let nextLegendAvailMs = 0;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => simClockMs);
      vi.spyOn(StorageService, 'claimLegendaryDrop').mockImplementation(async ({ itemId }) => {
        if (simClockMs < nextLegendAvailMs) return { ok: true, allowed: false, reason: 'DAILY_CAP_REACHED', remaining_seconds: 5 };
        nextLegendAvailMs = simClockMs + LEGENDARY_COOLDOWN_SECONDS * 1000;
        return { ok: true, allowed: true, item_id: itemId, next_reset_at: new Date(nextLegendAvailMs).toISOString(), remaining_seconds: LEGENDARY_COOLDOWN_SECONDS };
      });
      const h = createHeadlessHarness();
      const ch = Object.assign(GameData.createNewCharacter('시뮬기사', 'knight'), { level: 26, cur: 0, gold: 0 });
      ch.equipment.weapon = GameData.instantiateEquip('sword_oath', 6);
      ch.equipment.armor = GameData.instantiateEquip('armor_warden', 4);
      ch.consumables.conc_potion = 200;
      h.loop.startSession('1234', ch.nickname, '1111', ch);
      h.combat.recalcStats();
      Object.assign(ch, { hp: h.state.derivedStats.maxHp, mp: h.state.derivedStats.maxMp });
      h.entities.enterMap('ash_forest', 22, 22, true);
      h.entities.toggleAutoHunt();
      for (let tick = 0; tick < 12000; tick += 1) { simClockMs += 50; h.loop.stepTick(0.05, simClockMs, simClockMs); }
      for (let i = h.state.groundDrops.length - 1; i >= 0; i -= 1) h.entities.collectDrop(i);
      const summary = {
        kills: ch.stats.kills,
        totalExp: calcCumulativeExp(ch.level, ch.exp) - calcCumulativeExp(26, 0),
        totalGold: ch.cur
      };
      await h.loop.disconnectMultiplayer();
      nowSpy.mockRestore();
      randSpy.mockRestore();
      return summary;
    };

    const [runA, runB] = [await runTenMinHunt(20260301), await runTenMinHunt(20260301)];
    expect(runA).toEqual(runB);
    for (const k of ['kills', 'totalExp', 'totalGold']) {
      expect(Math.abs(runA[k] - BASELINE_P5_2[k]) / BASELINE_P5_2[k]).toBeLessThanOrEqual(0.02);
    }
    const bal = runBalanceSimulation({ seed: 20260301 });
    expect(bal.allPassed).toBe(true);
    expect(Math.abs(bal.legendarySupply.legendariesPerHour - 0.43) / 0.43).toBeLessThanOrEqual(0.02);
  });
});
