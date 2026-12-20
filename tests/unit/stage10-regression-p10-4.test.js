import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { runBalanceSimulation } from '../../scripts/sim-balance.mjs';
import { DEFAULT_LOAD_SEED, runLoadSimulation20p } from '../../scripts/sim-load-20p.mjs';

function createStage10Harness() {
  const flushes = [];
  const client = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => true,
    sendState: () => false,
    flushPriorityEvent: (reason, payload, nowMs) => {
      flushes.push({ reason, payload, nowMs });
      return true;
    },
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const presence = {
    attach: () => {},
    detach: () => {},
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => [],
    getOnlineCount: () => 0
  };
  const state = {
    net: { RealtimeClient: client, PresenceManager: presence, ready: Promise.resolve() },
    callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
  };
  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: () => {}
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, entities, combat, loop, flushes };
}

function setupActiveHero(classId, level = 22) {
  const h = createStage10Harness();
  const hero = GameData.createNewCharacter(`p104_${classId}`, classId);
  hero.level = level;
  h.loop.startSession('1234', hero.nickname, '1111', hero);
  h.state.running = true; // 지연 스킬 타이머가 실제 실행될 수 있는 활성 상태 유지
  h.state.activeCharacterId = `char_${classId}_p104`;
  h.combat.recalcStats();
  hero.hp = h.state.derivedStats.maxHp;
  hero.mp = h.state.derivedStats.maxMp;
  h.entities.enterMap('ash_forest', 15, 15, true);
  return { h, hero };
}

describe('[P10-4] 10단계 마감: 포탈·사망·귀환 시전 취소 회귀 및 20인 혼합 전투 부하 검증', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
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
  });

  it('1) 맵 포탈 이동 직전 스킬 시전(유성 낙하·삼연사): 맵 전환 즉시 시전/공격 모션과 지연 타이머가 취소되어 도착 맵에 잔류 피해·투사체가 발생하지 않아야 한다', async () => {
    vi.useFakeTimers();

    // A. 흑마법사 유성 낙하(280ms 선딜레이) 시전 직후 포탈 이동
    const { h: hWiz } = setupActiveHero('wizard');
    const wizMob = Object.assign(hWiz.state.monsters[0], { x: 18, y: 15, hp: 1000 });
    hWiz.state.actorState.targetMonster = wizMob;

    expect(hWiz.combat.usePrimarySkill().ok).toBe(true);
    expect(hWiz.state.actorState.pose).toBe('cast');
    expect(hWiz.state.actorState.castAnimTimer).toBeGreaterThan(0);
    expect(hWiz.state.pendingSkillTimers.size).toBe(1);

    // 280ms 도래 전 다른 맵(속삭임 섬)으로 포탈 이동
    hWiz.entities.enterMap('whisper_isle', undefined, undefined, true);
    expect(hWiz.state.actorState.pose).toBe('idle');
    expect(hWiz.state.actorState.castAnimTimer).toBe(0);
    expect(hWiz.state.actorState.castLockTimer).toBe(0);
    expect(hWiz.state.actorState.attackAnimTimer).toBe(0);
    expect(hWiz.state.actorState.skillGcdTimer).toBe(0);
    expect(hWiz.state.pendingSkillTimers.size).toBe(0);
    hWiz.state.groundEffects.length = 0;

    // 400ms 경과 후에도 도착 맵에 유성 폭발·장판·피해가 전혀 발생하지 않아야 함
    vi.advanceTimersByTime(400);
    expect(hWiz.state.groundEffects).toHaveLength(0);
    expect(wizMob.hp).toBe(1000);

    // B. 숲의 엘프 삼연사(0/95/190ms 연사) 시전 직후 포탈 이동
    const { h: hElf } = setupActiveHero('elf');
    const elfMob = Object.assign(hElf.state.monsters[0], { x: 18, y: 15, hp: 1000 });
    hElf.state.actorState.targetMonster = elfMob;

    expect(hElf.combat.usePrimarySkill().ok).toBe(true);
    expect(hElf.state.actorState.pose).toBe('attack');
    expect(hElf.state.pendingSkillTimers.size).toBe(3);

    hElf.entities.enterMap('dawn_meadow', undefined, undefined, true);
    expect(hElf.state.actorState.pose).toBe('idle');
    expect(hElf.state.pendingSkillTimers.size).toBe(0);
    expect(hElf.state.projectiles).toHaveLength(0);

    vi.advanceTimersByTime(350);
    expect(hElf.state.projectiles).toHaveLength(0);

    await hWiz.loop.disconnectMultiplayer();
    await hElf.loop.disconnectMultiplayer();
  });

  it('2) 사망·귀환·순간이동 시 진행 중인 시전·공격 상태와 지연 이펙트가 즉시 초기화되어야 한다', async () => {
    vi.useFakeTimers();

    // A. 유성 낙하 시전 중 치명타 피격으로 사망 -> 즉시 모션 리셋, death 패킷 anim='idle', 지연 폭발 0건
    const { h: hDeath, hero: deadWiz } = setupActiveHero('wizard');
    const mob = Object.assign(hDeath.state.monsters[0], { x: 18, y: 15, hp: 1000 });
    hDeath.state.actorState.targetMonster = mob;
    expect(hDeath.combat.usePrimarySkill().ok).toBe(true);
    expect(hDeath.state.actorState.pose).toBe('cast');

    hDeath.flushes.length = 0;
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // 회피 미발동 고정
    deadWiz.hp = 1;
    hDeath.combat.applyDamageToPlayer(9999, true);

    expect(hDeath.state.player.mapId).toBe('whisper_isle');
    expect(hDeath.state.actorState.pose).toBe('idle');
    expect(hDeath.state.actorState.castAnimTimer).toBe(0);
    expect(hDeath.state.actorState.attackAnimTimer).toBe(0);
    expect(hDeath.state.actorState.castLockTimer).toBe(0);
    expect(hDeath.state.actorState.attackCooldown).toBe(0);
    expect(hDeath.state.pendingSkillTimers.size).toBe(0);
    const deathFlush = hDeath.flushes.find((f) => f.reason === 'death');
    expect(deathFlush?.payload?.anim).toBe('idle');

    hDeath.state.groundEffects.length = 0;
    vi.advanceTimersByTime(400);
    expect(hDeath.state.groundEffects).toHaveLength(0);
    expect(mob.hp).toBe(1000);

    // B. 귀환 두루마리 사용 시 진행 중 유성 낙하 취소 및 안전지대 오염 0건
    const { h: hRet } = setupActiveHero('wizard');
    const retMob = Object.assign(hRet.state.monsters[0], { x: 18, y: 15, hp: 1000 });
    hRet.state.actorState.targetMonster = retMob;
    expect(hRet.combat.usePrimarySkill().ok).toBe(true);
    expect(hRet.combat.useConsumableItem('return_scroll', false)).toBe(true);
    expect(hRet.state.player.mapId).toBe('whisper_isle');
    expect(hRet.state.actorState.pose).toBe('idle');
    expect(hRet.state.pendingSkillTimers.size).toBe(0);
    hRet.state.groundEffects.length = 0;
    vi.advanceTimersByTime(400);
    expect(hRet.state.groundEffects).toHaveLength(0);
    expect(retMob.hp).toBe(1000);

    // C. 순간이동 두루마리 사용 시 진행 중 공격 모션 즉시 초기화 및 anim='idle' 동기화
    const { h: hTp } = setupActiveHero('knight');
    const tpMob = Object.assign(hTp.state.monsters[0], { x: 15.8, y: 15, hp: 1000 });
    hTp.combat.performNormalAttack(tpMob);
    expect(hTp.state.actorState.pose).toBe('attack');
    hTp.flushes.length = 0;

    expect(hTp.combat.useConsumableItem('teleport_scroll', false)).toBe(true);
    expect(hTp.state.actorState.pose).toBe('idle');
    expect(hTp.state.actorState.attackAnimTimer).toBe(0);
    expect(hTp.state.actorState.castAnimTimer).toBe(0);
    const tpFlush = hTp.flushes.find((f) => f.reason === 'map_change');
    expect(tpFlush?.payload?.anim).toBe('idle');

    await hDeath.loop.disconnectMultiplayer();
    await hRet.loop.disconnectMultiplayer();
    await hTp.loop.disconnectMultiplayer();
  });

  it('3) 밸런스(4대 밴드) 및 20인 혼합 전투(이동·공격·시전) 부하 시뮬레이션 통합 회귀 통과', async () => {
    const bal = runBalanceSimulation({ seed: 20260301 });
    expect(bal.allPassed).toBe(true);
    expect(bal.checks.avgHoursToLv20.status).toBe('PASS');
    expect(bal.checks.avgHoursToLv40.status).toBe('PASS');
    expect(bal.checks.boss4pTtkSec.status).toBe('PASS');
    expect(bal.checks.avgCroniaSinkRatio.status).toBe('PASS');

    const load = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });
    expect(load.allPassed).toBe(true);
    // 20인 혼합 전투에서 물리공격(attack)과 마법시전(cast)이 모두 실제 혼합 발생했는지 확인
    expect(load.multiMap.attackPrioritySent).toBeGreaterThan(0);
    expect(load.multiMap.castPrioritySent).toBeGreaterThan(0);
    expect(load.denseSingleMap.attackPrioritySent).toBeGreaterThan(0);
    expect(load.denseSingleMap.castPrioritySent).toBeGreaterThan(0);
    expect(load.denseSingleMap.attackPrioritySent + load.denseSingleMap.castPrioritySent).toBe(
      load.denseSingleMap.priorityEventsSent
    );
    // 대역폭 급증 없음 & 누수 0건 불변 확인
    expect(load.multiMap.rxReductionPct).toBeGreaterThanOrEqual(75);
    expect(load.denseSingleMap.rxReductionPct).toBeGreaterThanOrEqual(45);
    expect(load.handoffStress.ghostSubscriptions).toBe(0);
    expect(load.handoffStress.residualCrossMapEntities).toBe(0);
    expect(load.handoffStress.ghostListeners).toBe(0);
    expect(load.handoffStress.leakedAfterDisconnect).toBe(0);
  });
});
