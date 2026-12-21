import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { getUiIcon } from '../../src/gfx/uiAtlas.js';
import {
  CAST_REJECT_CODES,
  MOTION_STATES,
  resolveSkillCastSpec,
  evaluateSkillCast,
  resolveCounterStanceHit,
  resolveSoulConvertEffect,
  resolveMassHealTargets,
  resolvePlayerEvasionChance,
  stepMotionTimers
} from '../../src/core/rules.js';
import { runBalanceSimulation } from '../../scripts/sim-balance.mjs';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';

function createSkillTestHarness({ onlinePeers = [] } = {}) {
  const priorityFlushes = [];
  const combatBroadcasts = [];
  const stateBroadcasts = [];
  const fxBroadcasts = [];
  const logs = [];
  let liveOnline = [...onlinePeers];

  const client = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: (pkt) => {
      fxBroadcasts.push(pkt);
      return true;
    },
    sendCombat: (pkt) => {
      combatBroadcasts.push(pkt);
      return true;
    },
    sendState: (pkt) => {
      stateBroadcasts.push(pkt);
      return true;
    },
    flushPriorityEvent: (reason, payload, nowMs) => {
      priorityFlushes.push({ reason, payload, nowMs });
      return true;
    },
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };

  const presence = {
    attach: () => {},
    detach: () => {},
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => liveOnline,
    getOnlineCount: () => liveOnline.length + 1
  };

  const state = {
    net: { RealtimeClient: client, PresenceManager: presence, ready: Promise.resolve() },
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
    log: (msg, cat) => logs.push({ msg, cat })
  };

  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));

  return {
    state,
    actions,
    entities,
    combat,
    input,
    loop,
    priorityFlushes,
    combatBroadcasts,
    stateBroadcasts,
    fxBroadcasts,
    logs,
    setOnlinePeers: (next) => {
      liveOnline = [...next];
    }
  };
}

function bootTestHero(classId, level = 25, onlinePeers = []) {
  const h = createSkillTestHarness({ onlinePeers });
  const hero = GameData.createNewCharacter(`p105_${classId}`, classId);
  hero.id = `char_${classId}_self`;
  hero.level = level;
  h.loop.startSession('1234', hero.nickname, '1111', hero);
  h.loop.stopLoop();
  h.state.activeCharacterId = hero.id;
  h.combat.recalcStats();
  hero.hp = h.state.derivedStats.maxHp;
  hero.mp = h.state.derivedStats.maxMp;
  h.entities.enterMap('ash_forest', 20, 20, true);
  h.state.monsters.forEach((m) => {
    m.x = 38;
    m.y = 38;
  });
  h.priorityFlushes.length = 0;
  h.combatBroadcasts.length = 0;
  h.stateBroadcasts.length = 0;
  h.fxBroadcasts.length = 0;
  h.logs.length = 0;
  return { h, hero };
}

describe('[P10-5] 4클래스 2번째 고유스킬(반격 태세·영혼 전환·광역 치유·그림자 회피) 및 밸런스 연동', () => {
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
    vi.restoreAllMocks();
  });

  it('1) 4클래스 1·2번 고유스킬 스키마·아이콘·시전 계약·퀵슬롯(8/9)·cast 모션 전이가 모두 정합해야 한다', async () => {
    const expectedPairs = {
      knight: { primary: 'shock_stun', secondary: 'counter_stance', icon: 'skill_counter_stance' },
      elf: { primary: 'triple_arrow', secondary: 'soul_convert', icon: 'skill_soul_convert' },
      wizard: { primary: 'meteor_strike', secondary: 'mass_heal', icon: 'skill_mass_heal' },
      dark: { primary: 'shadow_strike', secondary: 'shadow_evasion', icon: 'skill_shadow_evasion' }
    };

    for (const [cid, expInfo] of Object.entries(expectedPairs)) {
      const cls = GameData.CLASSES[cid];
      expect(cls.primarySkill.id).toBe(expInfo.primary);
      expect(cls.secondarySkill.id).toBe(expInfo.secondary);
      expect(cls.skills.slice(0, 2)).toEqual([expInfo.primary, expInfo.secondary]);

      const icon = getUiIcon(expInfo.icon);
      expect(icon.isFallback).toBe(false);
      expect(icon.sw).toBe(16);
      expect(icon.sh).toBe(16);

      const spec = resolveSkillCastSpec(cls.secondarySkill, cls);
      expect(spec.motionFamily).toBe(MOTION_STATES.CAST);
      expect(spec.allowInSafeZone).toBe(true);

      const { h, hero } = bootTestHero(cid, 25);
      hero.hp = Math.floor(h.state.derivedStats.maxHp * 0.8);
      hero.mp = Math.floor(h.state.derivedStats.maxMp * 0.6);

      const res = h.combat.useQuickslot(9);
      expect(res.ok).toBe(true);
      expect(h.state.actorState.pose).toBe('cast');
      expect(h.state.actorState.castAnimTimer).toBeGreaterThan(0);
      expect(h.state.actorState.secondarySkillCd).toBe(cls.secondarySkill.cooldown);
      expect(h.priorityFlushes.at(-1)).toMatchObject({
        reason: 'cast',
        payload: { anim: 'cast' }
      });
      await h.loop.disconnectMultiplayer();
    }
  });

  it('2) 철갑기사 [반격 태세(counter_stance)]: 근접 피해 25% 경감 및 45% 근접 반격 피해·처치가 동작하고 원거리 투사체에는 반격하지 않아야 한다', async () => {
    const { h, hero } = bootTestHero('knight', 25);
    // 회피 변수 제거 및 고정 분산/반격 확률 제어를 위해 Math.random 시퀀스 제어
    const randSpy = vi.spyOn(Math, 'random');

    // 비활성 상태 기준 근접 피격 데미지 측정 (random=0.5 -> 회피 미발동, variance=1.0)
    randSpy.mockReturnValue(0.5);
    const meleeMob = Object.assign(h.state.monsters[0], {
      x: 20.8,
      y: 20,
      hp: 500,
      def: 15
    });
    const hpBeforeRaw = hero.hp;
    const baseHit = h.combat.applyDamageToPlayer(95, false, {
      attackKind: 'melee',
      attacker: meleeMob
    });
    const rawDamageTaken = hpBeforeRaw - hero.hp;
    expect(rawDamageTaken).toBeGreaterThan(10);
    expect(baseHit.countered).toBe(false);
    expect(meleeMob.hp).toBe(500);

    // 반격 태세 시전 (MP 16 소모, 8초 지속, 14초 쿨타임)
    hero.hp = h.state.derivedStats.maxHp;
    const mpBefore = hero.mp;
    const castRes = h.combat.useSecondarySkill();
    expect(castRes).toMatchObject({
      ok: true,
      code: CAST_REJECT_CODES.OK,
      pose: 'cast',
      buffDurationSec: 8
    });
    expect(mpBefore - hero.mp).toBe(16);
    expect(hero.buffs.counterStanceRemainSec).toBe(8);

    // 근접 피격 시: 1) 회피 체크(0.5 >= 0.08), 2) 분산(0.5 -> variance=1.0), 3) 반격 롤(0.20 < 0.45 -> 반격 발동!)
    let callIdx = 0;
    const seq = [0.5, 0.5, 0.2, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    randSpy.mockImplementation(() => seq[callIdx++] ?? 0.5);

    const hpBeforeStanceHit = hero.hp;
    const stanceHit = h.combat.applyDamageToPlayer(95, false, {
      attackKind: 'melee',
      attacker: meleeMob
    });
    const mitigatedTaken = hpBeforeStanceHit - hero.hp;
    expect(mitigatedTaken).toBe(Math.max(1, Math.round(rawDamageTaken * 0.75)));
    expect(stanceHit.countered).toBe(true);
    expect(stanceHit.counterDamage).toBeGreaterThan(0);
    expect(meleeMob.hp).toBe(500 - stanceHit.counterDamage);

    // 원거리(ranged) 투사체 피격 시에는 근접 피해 경감 및 반격이 적용되지 않아야 함
    randSpy.mockReturnValue(0.2); // 0.2 >= 0.08 회피 실패, 만약 반격 롤이 돌면 < 0.45 이지만 ranged이므로 미발동
    const rangedAttacker = Object.assign(h.state.monsters[1], { x: 24, y: 20, hp: 400, def: 10 });
    const hpBeforeRanged = hero.hp;
    const rangedHit = h.combat.applyDamageToPlayer(95, false, {
      attackKind: 'ranged',
      attacker: rangedAttacker
    });
    expect(rangedHit.countered).toBe(false);
    expect(rangedAttacker.hp).toBe(400);
    expect(hpBeforeRanged - hero.hp).toBeGreaterThan(mitigatedTaken);

    // 반격 피해로 빈사 근접 몬스터 처치 가능 확인
    meleeMob.hp = 5;
    callIdx = 0;
    randSpy.mockImplementation(() => [0.5, 0.5, 0.1][callIdx++] ?? 0.5);
    const killsBefore = hero.stats.kills;
    h.combat.applyDamageToPlayer(60, false, { attackKind: 'melee', attacker: meleeMob });
    expect(meleeMob.hp).toBe(0);
    expect(hero.stats.kills).toBe(killsBefore + 1);

    // 8초 경과 시 버프 자동 만료 확인
    h.loop.updateTimersAndBuffs(8.5);
    expect(hero.buffs.counterStanceRemainSec).toBe(0);
    await h.loop.disconnectMultiplayer();
  });

  it('3) 숲의 엘프 [영혼 전환(soul_convert)]: 최소 생존 HP 임계치(소모량 이하·50 미만)에서 자살을 원천 차단하고 정상 시전 시 HP→MP 전환이 정확해야 한다', async () => {
    const { h, hero } = bootTestHero('elf', 20);
    const elfCls = GameData.CLASSES.elf;
    const sk = elfCls.secondarySkill;
    expect(sk).toMatchObject({
      id: 'soul_convert',
      mpCost: 0,
      hpCost: 40,
      minSurviveHp: 50,
      cooldown: 9
    });

    // 경계값 A: 현재 HP === 소모량(40) -> 시전 거부(INSUFFICIENT_HP), 자살/상태변경/패킷 0건
    hero.hp = 40;
    hero.mp = 10;
    const rejAt40 = h.combat.useSecondarySkill();
    expect(rejAt40).toMatchObject({
      ok: false,
      code: CAST_REJECT_CODES.INSUFFICIENT_HP
    });
    expect(hero.hp).toBe(40);
    expect(hero.mp).toBe(10);
    expect(h.state.actorState.secondarySkillCd).toBe(0);
    expect(h.priorityFlushes).toHaveLength(0);

    // 경계값 B: 현재 HP === 49 (소모량 40보다 크지만 최소 생존 임계치 50 미만) -> 거부
    hero.hp = 49;
    const rejAt49 = h.combat.useSecondarySkill();
    expect(rejAt49).toMatchObject({
      ok: false,
      code: CAST_REJECT_CODES.INSUFFICIENT_HP
    });
    expect(hero.hp).toBe(49);
    expect(hero.mp).toBe(10);
    expect(h.priorityFlushes).toHaveLength(0);

    // 경계값 C: 현재 HP === 50 (최소 생존 임계치 도달) -> 정상 발동, 잔여 HP 10 생존 보장 + MP 회복(26 + 20*1 = +46)
    hero.hp = 50;
    hero.mp = 10;
    const okAt50 = h.combat.useSecondarySkill();
    expect(okAt50).toMatchObject({
      ok: true,
      code: CAST_REJECT_CODES.OK,
      pose: 'cast',
      hpSpent: 40,
      mpGained: 46
    });
    expect(hero.hp).toBe(10);
    expect(hero.mp).toBe(56);
    expect(h.state.actorState.secondarySkillCd).toBe(9);
    expect(h.priorityFlushes).toHaveLength(1);

    // maxMp 상한 클램프 검증 (순수 함수)
    const clamped = resolveSoulConvertEffect({
      currentHp: 120,
      maxHp: 200,
      currentMp: 90,
      maxMp: 100,
      level: 20,
      hpCost: 40,
      minSurviveHp: 50,
      mpRecoverBase: 26,
      mpRecoverPerLv: 1
    });
    expect(clamped).toMatchObject({
      ok: true,
      hpAfter: 80,
      mpAfter: 100,
      mpGained: 10
    });

    await h.loop.disconnectMultiplayer();
  });

  it('4) 흑마법사 [광역 치유(mass_heal)]: 반경 7타일 내 동일 맵 아군 다중 회복·몬스터/타맵/반경외 제외 및 단일 이벤트 1회 브로드캐스트 계약을 만족해야 한다', async () => {
    const allyNearA = {
      id: 'ally_knight_a',
      character_id: 'ally_knight_a',
      name: '동료기사A',
      classId: 'knight',
      map: 'ash_forest',
      x: 23, // 거리 3.0 <= 7.0 (치유 대상)
      y: 20,
      hp: 100,
      maxHp: 500
    };
    const allyNearB = {
      id: 'ally_elf_b',
      character_id: 'ally_elf_b',
      name: '동료엘프B',
      classId: 'elf',
      map: 'ash_forest',
      x: 20,
      y: 27, // 거리 정확히 7.0 <= 7.0 (치유 대상)
      hp: 250,
      maxHp: 420
    };
    const allyOutOfRange = {
      id: 'ally_dark_far',
      character_id: 'ally_dark_far',
      name: '원거리암살자',
      classId: 'dark',
      map: 'ash_forest',
      x: 28, // 거리 8.0 > 7.0 (제외)
      y: 20,
      hp: 120,
      maxHp: 450
    };
    const allyOtherMap = {
      id: 'ally_other_map',
      character_id: 'ally_other_map',
      name: '타맵동료',
      classId: 'knight',
      map: 'whisper_isle', // 타 맵 (제외)
      x: 21,
      y: 20,
      hp: 90,
      maxHp: 500
    };
    const nearbyMonster = {
      uid: 'mob_near_1',
      aiState: 'chase',
      tpl: { id: 'orc_warrior', dropTable: 'drops_orc_warrior' },
      map: 'ash_forest',
      x: 21, // 거리 1.0 이지만 몬스터이므로 절대 치유 금지!
      y: 20,
      hp: 40,
      maxHp: 200
    };

    const { h, hero } = bootTestHero('wizard', 20, [
      allyNearA,
      allyNearB,
      allyOutOfRange,
      allyOtherMap
    ]);
    h.state.allyPeers = [nearbyMonster];

    // Lv.20 광역 치유량 = 95 + 20 * 14 = 375
    hero.hp = 100;
    const expectedSelfHp = Math.min(h.state.derivedStats.maxHp, 100 + 375);
    const mpBefore = hero.mp;

    const healRes = h.combat.useSecondarySkill();
    expect(healRes.ok).toBe(true);
    expect(healRes.healAmt).toBe(375);
    expect(healRes.allyCount).toBe(2);
    expect(mpBefore - hero.mp).toBe(28);
    expect(h.state.actorState.secondarySkillCd).toBe(10);
    expect(h.state.actorState.pose).toBe('cast');

    // 본인 + 반경 7타일 이내 동일 맵 아군 2명 회복, 반경 밖/타 맵/몬스터 회복 0건 확인
    expect(hero.hp).toBe(expectedSelfHp);
    expect(allyNearA.hp).toBe(475);
    expect(allyNearB.hp).toBe(420); // maxHp 클램프
    expect(allyOutOfRange.hp).toBe(120);
    expect(allyOtherMap.hp).toBe(90);
    expect(nearbyMonster.hp).toBe(40);

    // 핵심 네트워크 계약: 아군이 여러 명이어도 광역 치유 브로드캐스트는 정확히 단 1회만 전송되어야 함 (대상별 N회 전송 금지)
    expect(h.combatBroadcasts).toHaveLength(1);
    expect(h.stateBroadcasts).toHaveLength(0);
    expect(h.fxBroadcasts).toHaveLength(0);
    const singlePkt = h.combatBroadcasts[0];
    expect(singlePkt).toMatchObject({
      type: 'mass_heal',
      skillId: 'mass_heal',
      casterId: hero.id,
      map: 'ash_forest',
      x: 20,
      y: 20,
      radius: 7,
      healAmount: 375,
      allyCount: 2
    });
    expect(singlePkt.targetIds).toEqual([hero.id, 'ally_knight_a', 'ally_elf_b']);

    // 수신 측 클라이언트 검증: 동일 단일 패킷을 반경 내 아군과 반경 밖 아군이 수신했을 때 반경 내 아군만 회복
    const { h: hRecvIn, hero: recvInHero } = bootTestHero('knight', 20);
    recvInHero.x = 24;
    recvInHero.y = 22; // dist = sqrt(16+4) = 4.47 <= 7
    recvInHero.hp = 200;
    const recvInRes = hRecvIn.loop.applyIncomingMassHealPacket(singlePkt);
    expect(recvInRes.applied).toBe(true);
    expect(recvInHero.hp).toBe(575);

    const { h: hRecvOut, hero: recvOutHero } = bootTestHero('dark', 20);
    recvOutHero.x = 30;
    recvOutHero.y = 20; // dist = 10 > 7
    recvOutHero.hp = 200;
    const recvOutRes = hRecvOut.loop.applyIncomingMassHealPacket(singlePkt);
    expect(recvOutRes).toMatchObject({ applied: false, reason: 'OUT_OF_RADIUS' });
    expect(recvOutHero.hp).toBe(200);

    // 솔플(주변 아군 0명) 시에도 본인 즉시 회복 정상 동작
    h.setOnlinePeers([]);
    h.state.allyPeers = [];
    stepMotionTimers(h.state.actorState, 0.5);
    h.state.actorState.secondarySkillCd = 0;
    hero.hp = 90;
    const soloRes = h.combat.useSecondarySkill();
    expect(soloRes.ok).toBe(true);
    expect(soloRes.allyCount).toBe(0);
    expect(hero.hp).toBe(Math.min(h.state.derivedStats.maxHp, 90 + 375));
    expect(h.combatBroadcasts).toHaveLength(2); // 누적 2회(호출당 정확히 1회)

    await h.loop.disconnectMultiplayer();
    await hRecvIn.loop.disconnectMultiplayer();
    await hRecvOut.loop.disconnectMultiplayer();
  });

  it('5) 그림자 암살자 [그림자 회피(shadow_evasion)] 및 밸런스 시뮬레이션 정합: 근·원거리 회피율 +28% 상승 및 4대 밸런스 밴드 통과', async () => {
    const { h, hero } = bootTestHero('dark', 25);
    const randSpy = vi.spyOn(Math, 'random');

    // 기본 상태 회피율 8%: random=0.22 이면 근접·원거리 모두 피격됨
    expect(
      resolvePlayerEvasionChance({ shadowEvasionActive: false, attackKind: 'melee' })
    ).toBeCloseTo(0.08, 4);
    expect(
      resolvePlayerEvasionChance({ shadowEvasionActive: false, attackKind: 'ranged' })
    ).toBeCloseTo(0.08, 4);

    randSpy.mockReturnValue(0.22);
    const hp0 = hero.hp;
    h.combat.applyDamageToPlayer(80, false, { attackKind: 'melee' });
    expect(hero.hp).toBeLessThan(hp0);

    // 그림자 회피 시전 (MP 15, 지속 7초, 쿨다운 14초 -> 회피율 0.08 + 0.28 = 0.36)
    hero.hp = h.state.derivedStats.maxHp;
    const mpBefore = hero.mp;
    const castRes = h.combat.useSecondarySkill();
    expect(castRes).toMatchObject({
      ok: true,
      code: CAST_REJECT_CODES.OK,
      pose: 'cast',
      buffDurationSec: 7
    });
    expect(mpBefore - hero.mp).toBe(15);
    expect(hero.buffs.shadowEvasionRemainSec).toBe(7);

    // 동일한 random=0.22 (< 0.36)에서 근접 공격과 원거리 투사체 공격 모두 회피(피해 0)!
    randSpy.mockReturnValue(0.22);
    const meleeEvade = h.combat.applyDamageToPlayer(120, false, { attackKind: 'melee' });
    expect(meleeEvade).toMatchObject({ evaded: true, damage: 0 });
    expect(hero.hp).toBe(h.state.derivedStats.maxHp);

    // 적 원거리 투사체가 플레이어에 도달할 때도 그림자 회피로 회피되어야 함
    h.entities.spawnProjectile({
      fromPlayer: false,
      kind: 'bone_arrow',
      x: hero.x + 0.1,
      y: hero.y,
      speed: 10,
      atk: 120
    });
    h.entities.updateProjectiles(0.05);
    expect(hero.hp).toBe(h.state.derivedStats.maxHp);

    // 7초 경과로 버프 만료 후 동일 random=0.22에서는 다시 피격
    h.loop.updateTimersAndBuffs(7.2);
    expect(hero.buffs.shadowEvasionRemainSec).toBe(0);
    h.combat.applyDamageToPlayer(120, false, { attackKind: 'ranged' });
    expect(hero.hp).toBeLessThan(h.state.derivedStats.maxHp);

    // 밸런스 시뮬레이션 4대 핵심 밴드 전수 통과 확인
    const bal = runBalanceSimulation({ seed: 20260301 });
    expect(bal.allPassed).toBe(true);

    await h.loop.disconnectMultiplayer();
  });
});
