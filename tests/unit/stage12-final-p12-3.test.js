import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { calcReserveMp, AUTO_POLICY } from '../../src/core/autoPolicy.js';
import { POLL_POLICY, estimateRpcPerMinute } from '../../src/core/pollPolicy.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createSeededRng } from '../../scripts/sim-balance.mjs';
import { DEFAULT_LOAD_SEED, runLoadSimulation20p } from '../../scripts/sim-load-20p.mjs';

function createFinalHarness() {
  const flushes = [];
  const logs = [];
  const client = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => true,
    sendState: () => false,
    sendCombat: () => true,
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
  return { state, actions, loop, flushes, logs };
}

function setupAutoHero(classId, { level = 22, mapId = 'ash_forest', x = 18, y = 18 } = {}) {
  const h = createFinalHarness();
  const ch = GameData.createNewCharacter(`p123_${classId}`, classId);
  ch.level = level;
  ch.consumables = {
    ...(ch.consumables || {}),
    red_potion: 80,
    conc_potion: 20,
    haste_potion: 10,
    poly_scroll: 10,
    return_scroll: 5
  };
  ch.autoSettings = {
    autoPotionPct: 70,
    autoReturnPct: 25,
    mpReservePct: 20,
    autoAttackSkill: true,
    autoSurvivalSkill: true,
    autoUseSkill: true,
    autoGreenPotion: true,
    autoPolymorph: true,
    autoLoot: true
  };
  h.loop.startSession('1234', ch.nickname, '1111', ch);
  h.state.running = true;
  h.state.activeCharacterId = `char_${classId}_p123`;
  h.actions.recalcStats();
  ch.hp = h.state.derivedStats.maxHp;
  ch.mp = h.state.derivedStats.maxMp;
  h.actions.enterMap(mapId, x, y, true);
  return { h, ch };
}

describe('[P12-3] 12단계 최종 마감: 장기 오토·0014 폴링 절감·엣지 케이스 정합성', () => {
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

  it('1) 4개 클래스 장기 연속 오토 사냥(OLED 절전·전 정책 ON): 마나 고갈 멈춤·시전 실패 무한 재시도·모션 고착 0건', async () => {
    const classes = ['knight', 'elf', 'wizard', 'dark'];
    const validPoses = new Set(['idle', 'walk', 'attack', 'cast']);

    for (let idx = 0; idx < classes.length; idx += 1) {
      const classId = classes[idx];
      vi.spyOn(Math, 'random').mockImplementation(createSeededRng(20261221 + idx * 97));
      const { h, ch } = setupAutoHero(classId, { level: 22, mapId: 'ash_forest', x: 18, y: 18 });

      const renderWorldSpy = vi.spyOn(h.actions, 'renderWorld');
      const renderMinimapSpy = vi.spyOn(h.actions, 'renderMinimap');

      let primaryCastSuccess = 0;
      let secondaryCastSuccess = 0;
      let normalAttackSuccess = 0;
      let minMpAfterPrimaryCast = Infinity;

      const origNormal = h.actions.performNormalAttack;
      h.actions.performNormalAttack = (...args) => {
        const res = origNormal(...args);
        if (res?.ok) normalAttackSuccess += 1;
        return res;
      };

      // 가속 물약·변신 주문서 갱신 검증을 위해 초반 짧은 잔여시간 부여 후 만료->1회 자동 갱신 유도
      ch.buffs.hasteRemainSec = 2;
      ch.polymorph = { activeId: 'orc', remainSec: 2, lastId: 'orc' };
      const redBefore = ch.consumables.red_potion;

      // 생존기/마나순환 발동 조건을 자연스럽게 통과하도록 초기 HP/MP 살짝 낮춤
      ch.hp = Math.floor(h.state.derivedStats.maxHp * 0.62);
      ch.mp = Math.floor(h.state.derivedStats.maxMp * 0.4);
      h.state.monsters[0].x = ch.x + 1.1;
      h.state.monsters[0].y = ch.y;
      h.state.monsters[0].aiState = 'chase';

      h.actions.toggleAutoHunt();
      PowerSaveManager.enterPowerSave(1_700_000_000_000);
      h.logs.length = 0;

      let simMs = 1_700_000_000_000;
      let overlapCount = 0;
      let invalidPoseCount = 0;
      let maxContinuousCastOrAttackTicks = 0;
      let currentActionStreak = 0;
      const seenPoses = new Set();

      // 180초(3,600틱 @ 50ms) 연속 오토 교전 시뮬레이션
      for (let tick = 0; tick < 3600; tick += 1) {
        simMs += 50;
        // 주기적으로 플레이어에게 경미한 교전 피해 부여 (HP 물약·생존기 발동 유도, 사망/귀환선 이상 유지)
        if (tick > 0 && tick % 240 === 0 && ch.hp > h.state.derivedStats.maxHp * 0.45) {
          ch.hp = Math.max(Math.floor(h.state.derivedStats.maxHp * 0.48), ch.hp - Math.floor(h.state.derivedStats.maxHp * 0.28));
        }
        // 마나 고갈 내성 검증: 중간 구간 1회 MP 강제 0 설정 후에도 평타 교전 및 재생 지속 확인
        if (tick === 1200) {
          ch.mp = 0;
        }

        const prevPrimaryCd = h.state.actorState.primarySkillCd || 0;
        const prevSecondaryCd = h.state.actorState.secondarySkillCd || 0;
        const prevSingleHealCd = h.state.actorState.skillCooldowns?.single_heal || 0;
        h.loop.stepTick(0.05, simMs, simMs);

        const as = h.state.actorState;
        if (prevPrimaryCd <= 0 && (as.primarySkillCd || 0) > 0) {
          primaryCastSuccess += 1;
          minMpAfterPrimaryCast = Math.min(minMpAfterPrimaryCast, ch.mp);
        }
        if (
          (prevSecondaryCd <= 0 && (as.secondarySkillCd || 0) > 0) ||
          (prevSingleHealCd <= 0 && (as.skillCooldowns?.single_heal || 0) > 0)
        ) {
          secondaryCastSuccess += 1;
        }
        expect(ch.mp).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(ch.hp)).toBe(true);
        expect(Number.isFinite(as.attackAnimTimer)).toBe(true);
        expect(Number.isFinite(as.castAnimTimer)).toBe(true);
        if (as.attackAnimTimer > 0 && as.castAnimTimer > 0) overlapCount += 1;
        if (!validPoses.has(as.pose)) invalidPoseCount += 1;
        seenPoses.add(as.pose);

        if (as.pose === 'attack' || as.pose === 'cast') {
          currentActionStreak += 1;
          maxContinuousCastOrAttackTicks = Math.max(maxContinuousCastOrAttackTicks, currentActionStreak);
        } else {
          currentActionStreak = 0;
        }
      }

      const castRejectLogs = h.logs.filter((l) =>
        /(MP가 부족하여|재사용 대기시간이|직전 시전 동작이|대상이 사거리 밖에|행동 불능|최소 생존 임계치|공격할 대상 몬스터가 없습니다)/.test(
          String(l.m)
        )
      );

      // 1) 마나 고갈 멈춤 없음 + 보존 MP 20% 가드 준수
      expect(normalAttackSuccess).toBeGreaterThan(20);
      expect(primaryCastSuccess).toBeGreaterThan(0);
      expect(minMpAfterPrimaryCast).toBeGreaterThanOrEqual(calcReserveMp(h.state.derivedStats.maxMp, 0.2));

      // 2) 시전 실패 무한 재시도 0건
      expect(castRejectLogs).toHaveLength(0);

      // 3) 모션 상태 중첩·고착 0건
      expect(overlapCount).toBe(0);
      expect(invalidPoseCount).toBe(0);
      // 단발 모션(<=0.4s)이 비정상 고착되지 않음 (연속 2초 이상 동일 공격/시전 포즈 고착 금지)
      expect(maxContinuousCastOrAttackTicks).toBeLessThan(40);
      expect(seenPoses.size).toBeGreaterThanOrEqual(2);

      // 4) 가속 물약·변신 주문서 만료 시 자동 갱신(중복 폭주 없음) + 회복 물약/생존기 동작
      const hasteRenewLogs = h.logs.filter((l) =>
        String(l.m).includes('속도 향상 물약을 자동 사용하여')
      );
      const polyRenewLogs = h.logs.filter((l) =>
        String(l.m).includes('변신을 자동 갱신했습니다')
      );
      expect(hasteRenewLogs.length).toBeGreaterThanOrEqual(1);
      expect(hasteRenewLogs.length).toBeLessThanOrEqual(3);
      expect(polyRenewLogs.length).toBe(1);
      expect(ch.buffs.hasteRemainSec).toBeGreaterThan(0);
      expect(ch.polymorph.remainSec).toBeGreaterThan(0);
      expect(ch.consumables.red_potion).toBeLessThan(redBefore);
      expect(secondaryCastSuccess).toBeGreaterThanOrEqual(1);

      // 5) OLED 절전 캔버스 드로우 생략 유지
      expect(renderWorldSpy).not.toHaveBeenCalled();
      expect(renderMinimapSpy).not.toHaveBeenCalled();

      // 6) 오토 해제 + 이동 정지 후 idle 정상 복귀
      h.actions.toggleAutoHunt();
      h.state.actorState.targetMonster = null;
      h.state.actorState.moveTarget = null;
      for (let settle = 0; settle < 20; settle += 1) {
        simMs += 50;
        h.loop.stepTick(0.05, simMs, simMs);
      }
      expect(h.state.actorState.pose).toBe('idle');

      PowerSaveManager.exitPowerSave();
      await h.loop.disconnectMultiplayer();
    }
  });

  it('2) 0014 폴링·자동저장 dirty 게이트: 단순 오토 틱·쿨다운·HP/MP 재생에는 저장 RPC 를 생략하고 의미 있는 변경에만 지터 주기로 저장한다', async () => {
    const saveSpy = StorageService.saveGame;
    saveSpy.mockClear();

    const { h, ch } = setupAutoHero('knight', { level: 15, mapId: 'ash_forest', x: 18, y: 18 });
    // 비전투(킬/아이템 변동 없음) 상태로 고정하여 순수 프레임·쿨다운·버프·재생 틱만 발생시킴
    h.state.monsters = [];
    h.state.groundDrops = [];
    ch.autoSettings.autoGreenPotion = false;
    ch.autoSettings.autoPolymorph = false;
    ch.buffs.hasteRemainSec = 90;
    ch.polymorph = { activeId: 'orc', remainSec: 200, lastId: 'orc' };
    ch.hp = Math.floor(h.state.derivedStats.maxHp * 0.8);
    ch.mp = 10;

    // 1회차 기준선 저장 확정
    await h.loop.saveCurrentCharacter(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // 자동저장 주기(24~36초)의 3배(100초 = 2,000틱) 동안 매 프레임 쿨다운·버프·HP/MP 재생 + 0.5타일 미만 미세 진동만 발생
    let simMs = 1_700_000_000_000;
    const baseX = ch.x;
    for (let tick = 0; tick < 2000; tick += 1) {
      simMs += 50;
      h.state.actorState.attackCooldown = Math.max(0, (tick % 10) * 0.05);
      ch.x = baseX + ((tick % 2 === 0 ? 1 : -1) * 0.1);
      h.loop.stepTick(0.05, simMs, simMs);
    }
    await new Promise((r) => setTimeout(r, 0));

    // 단순 틱 경과·휘발성 값 변화만으로는 저장 RPC가 단 1건도 추가 호출되지 않아야 함
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(h.state.saveGate.getStats().skipped).toBeGreaterThanOrEqual(2);

    // 의미 있는 상태 변경(경험치 획득) 발생 후 지터 주기 1회 경과 시 정확히 1회 저장
    ch.exp += 120;
    const ticksForOneCycle = Math.ceil((h.state.autoSaveIntervalSec + 1) / 0.05);
    for (let tick = 0; tick < ticksForOneCycle; tick += 1) {
      simMs += 50;
      h.loop.stepTick(0.05, simMs, simMs);
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(saveSpy).toHaveBeenCalledTimes(2);

    // 저장 직후 다시 무변경 1주기 경과 → 재생략 확인
    for (let tick = 0; tick < ticksForOneCycle; tick += 1) {
      simMs += 50;
      h.loop.stepTick(0.05, simMs, simMs);
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(saveSpy).toHaveBeenCalledTimes(2);

    // 0014 20인 폴링 절감률 계약 확인 (포그라운드 -80% 이상, 절전 모드 추가 완화)
    const fg = estimateRpcPerMinute({ mode: 'foreground' });
    const ps = estimateRpcPerMinute({ mode: 'powerSave' });
    expect(1 - fg.nextTotal / fg.legacyTotal).toBeGreaterThan(0.8);
    expect(ps.nextTotal).toBeLessThan(fg.nextTotal);
    expect(POLL_POLICY.autosaveSec).toBe(30);
    expect(AUTO_POLICY.tickIntervalSec).toBe(0.25);

    await h.loop.disconnectMultiplayer();
  });

  it('3) 오토 사냥 중 사망·안전지대 귀환(자동/수동)·포탈 이동 시 타겟·시전·모션 상태가 즉시 초기화되고 잔류 효과가 0건이다', async () => {
    vi.useFakeTimers();

    // A. 오토 사냥 + 유성 낙하 지연 시전 중 사망 -> 타겟/시전/오토/모션 즉시 초기화
    const { h: hDeath, ch: deadWiz } = setupAutoHero('wizard');
    const deathMob = Object.assign(hDeath.state.monsters[0], { x: 20, y: 18, hp: 2000 });
    hDeath.state.actorState.autoHunt = true;
    PowerSaveManager.setAutoHuntActive(true);
    hDeath.state.actorState.targetMonster = deathMob;
    expect(hDeath.actions.usePrimarySkill().ok).toBe(true);
    expect(hDeath.state.actorState.pose).toBe('cast');
    expect(hDeath.state.pendingSkillTimers.size).toBe(1);

    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    deadWiz.hp = 1;
    hDeath.actions.applyDamageToPlayer(9999, true);

    expect(deadWiz.mapId).toBe('whisper_isle');
    expect(hDeath.state.actorState.autoHunt).toBe(false);
    expect(hDeath.state.actorState.targetMonster).toBeNull();
    expect(hDeath.state.actorState.moveTarget).toBeNull();
    expect(hDeath.state.actorState.interactTarget).toBeNull();
    expect(hDeath.state.actorState.pose).toBe('idle');
    expect(hDeath.state.actorState.castAnimTimer).toBe(0);
    expect(hDeath.state.actorState.castLockTimer).toBe(0);
    expect(hDeath.state.actorState.attackAnimTimer).toBe(0);
    expect(hDeath.state.actorState.skillGcdTimer).toBe(0);
    expect(hDeath.state.pendingSkillTimers.size).toBe(0);
    hDeath.state.groundEffects.length = 0;
    vi.advanceTimersByTime(500);
    expect(hDeath.state.groundEffects).toHaveLength(0);
    expect(deathMob.hp).toBe(2000);

    // B. 오토 사냥 + 유성 낙하 지연 시전 중 저체력 자동 귀환(return_scroll) -> 즉시 초기화 및 안전지대 유지
    const { h: hAutoRet, ch: retWiz } = setupAutoHero('wizard');
    const retMob = Object.assign(hAutoRet.state.monsters[0], { x: 20, y: 18, hp: 2000 });
    hAutoRet.state.actorState.autoHunt = true;
    PowerSaveManager.setAutoHuntActive(true);
    hAutoRet.state.actorState.targetMonster = retMob;
    expect(hAutoRet.actions.usePrimarySkill().ok).toBe(true);
    expect(hAutoRet.state.pendingSkillTimers.size).toBe(1);

    retWiz.hp = Math.max(1, Math.floor(hAutoRet.state.derivedStats.maxHp * 0.15)); // <= autoReturnPct(25%)
    hAutoRet.actions.updateAutoPotionAndReturn();

    expect(retWiz.mapId).toBe('whisper_isle');
    expect(hAutoRet.state.actorState.autoHunt).toBe(false);
    expect(hAutoRet.state.actorState.targetMonster).toBeNull();
    expect(hAutoRet.state.actorState.moveTarget).toBeNull();
    expect(hAutoRet.state.actorState.interactTarget).toBeNull();
    expect(hAutoRet.state.actorState.pose).toBe('idle');
    expect(hAutoRet.state.actorState.castAnimTimer).toBe(0);
    expect(hAutoRet.state.pendingSkillTimers.size).toBe(0);
    hAutoRet.state.groundEffects.length = 0;
    vi.advanceTimersByTime(500);
    expect(hAutoRet.state.groundEffects).toHaveLength(0);
    expect(retMob.hp).toBe(2000);

    // C. 오토 사냥 + 수동 귀환 두루마리 사용 시에도 오토/타겟/시전 즉시 초기화(다음 틱 재출격 없음)
    const { h: hManRet, ch: manElf } = setupAutoHero('elf');
    const manMob = Object.assign(hManRet.state.monsters[0], { x: 20, y: 18, hp: 2000 });
    hManRet.state.actorState.autoHunt = true;
    hManRet.state.actorState.targetMonster = manMob;
    expect(hManRet.actions.usePrimarySkill().ok).toBe(true);
    expect(hManRet.state.pendingSkillTimers.size).toBe(3);

    expect(hManRet.actions.useConsumableItem('return_scroll', false)).toBe(true);
    expect(manElf.mapId).toBe('whisper_isle');
    expect(hManRet.state.actorState.autoHunt).toBe(false);
    expect(hManRet.state.actorState.targetMonster).toBeNull();
    expect(hManRet.state.actorState.pose).toBe('idle');
    expect(hManRet.state.pendingSkillTimers.size).toBe(0);
    vi.advanceTimersByTime(400);
    expect(hManRet.state.projectiles).toHaveLength(0);
    expect(manMob.hp).toBe(2000);

    // D. 오토 사냥 + 지연 시전 중 포탈 접촉 이동 -> 이전 타겟·지연 시전·모션 즉시 초기화
    const { h: hPortal, ch: portalWiz } = setupAutoHero('wizard');
    const forestMap = GameData.MAPS.ash_forest;
    const portal = forestMap.portals[0];
    const portalMob = Object.assign(hPortal.state.monsters[0], {
      x: portal.x + 2,
      y: portal.y,
      hp: 2000
    });
    portalWiz.x = portal.x;
    portalWiz.y = portal.y;
    hPortal.state.actorState.portalCd = 0;
    hPortal.state.actorState.autoHunt = true;
    hPortal.state.actorState.targetMonster = portalMob;
    expect(hPortal.actions.usePrimarySkill().ok).toBe(true);
    expect(hPortal.state.actorState.pose).toBe('cast');
    expect(hPortal.state.pendingSkillTimers.size).toBe(1);

    hPortal.actions.updatePlayerControlAndAI(0.05);

    expect(portalWiz.mapId).toBe(portal.targetMap);
    expect(hPortal.state.actorState.targetMonster).toBeNull();
    expect(hPortal.state.actorState.moveTarget).toBeNull();
    expect(hPortal.state.actorState.interactTarget).toBeNull();
    expect(hPortal.state.actorState.pose).toBe('idle');
    expect(hPortal.state.actorState.castAnimTimer).toBe(0);
    expect(hPortal.state.actorState.castLockTimer).toBe(0);
    expect(hPortal.state.actorState.attackAnimTimer).toBe(0);
    expect(hPortal.state.pendingSkillTimers.size).toBe(0);
    hPortal.state.groundEffects.length = 0;
    vi.advanceTimersByTime(500);
    expect(hPortal.state.groundEffects).toHaveLength(0);
    expect(portalMob.hp).toBe(2000);

    await hDeath.loop.disconnectMultiplayer();
    await hAutoRet.loop.disconnectMultiplayer();
    await hManRet.loop.disconnectMultiplayer();
    await hPortal.loop.disconnectMultiplayer();
  });

  it('4) 20인 동시접속 오토 혼합 전투 회귀: ROOM_FULL·12타일 컬링 절감률·맵 이동 후 고스트/잔류 0건 계약 유지', async () => {
    const load = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });
    expect(load.allPassed).toBe(true);
    expect(load.capacity.reject21Code).toBe('ROOM_FULL');
    expect(load.multiMap.rxReductionPct).toBeGreaterThanOrEqual(75);
    expect(load.denseSingleMap.rxReductionPct).toBeGreaterThanOrEqual(45);
    expect(load.denseSingleMap.fxCulledPct).toBeGreaterThan(40);
    expect(load.denseSingleMap.attackPrioritySent).toBeGreaterThan(0);
    expect(load.denseSingleMap.castPrioritySent).toBeGreaterThan(0);
    expect(load.handoffStress.ghostSubscriptions).toBe(0);
    expect(load.handoffStress.residualCrossMapEntities).toBe(0);
    expect(load.handoffStress.ghostListeners).toBe(0);
    expect(load.handoffStress.leakedAfterDisconnect).toBe(0);
  });

  it('5) 오토 정책 세부 가드: 생존 스킬 OFF 시 광역 치유 억제 및 스턴 중 시전 실패 재시도 0건', async () => {
    const { h, ch } = setupAutoHero('wizard', { level: 22, mapId: 'ash_forest', x: 18, y: 18 });
    ch.autoSettings.autoAttackSkill = true;
    ch.autoSettings.autoSurvivalSkill = false;
    ch.autoSettings.autoUseSkill = true;
    ch.autoSettings.autoPotionPct = 20; // 물약 간섭 차단
    ch.hp = Math.floor(h.state.derivedStats.maxHp * 0.45);
    ch.mp = h.state.derivedStats.maxMp;
    h.state.monsters = [];
    h.actions.toggleAutoHunt();
    h.logs.length = 0;

    let simMs = 1_700_000_000_000;
    for (let i = 0; i < 40; i += 1) {
      simMs += 50;
      h.loop.stepTick(0.05, simMs, simMs);
    }
    expect(h.state.actorState.secondarySkillCd).toBe(0);

    // 스턴 상태에서 몬스터가 사거리 안에 있어도 오토 시전 실패 로그 폭주가 없어야 함
    h.actions.enterMap('ash_forest', 18, 18, true);
    const mob = Object.assign(h.state.monsters[0], { x: 19, y: 18, hp: 1000 });
    h.state.actorState.targetMonster = mob;
    h.state.actorState.autoHunt = true;
    h.state.actorState.stunTimer = 2.0;
    h.logs.length = 0;
    for (let i = 0; i < 30; i += 1) {
      simMs += 50;
      h.loop.stepTick(0.05, simMs, simMs);
    }
    const stunFailLogs = h.logs.filter((l) => String(l.m).includes('행동 불능'));
    expect(stunFailLogs).toHaveLength(0);

    await h.loop.disconnectMultiplayer();
  });
});
