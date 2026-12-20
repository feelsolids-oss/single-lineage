import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { PRIORITY_BYPASS_EVENTS } from '../../src/net/netConfig.js';
import { createInterpBuffer } from '../../src/net/interp.js';
import {
  COMBAT_FRAME_HZ,
  MIN_ATTACK_INTERVAL_SEC,
  MIN_ATTACK_FRAMES,
  WEAPON_FAMILIES,
  CLASS_COMBAT_BASELINES,
  POLYMORPH_SPEED_BASELINES,
  CAST_REJECT_CODES,
  MOTION_STATES,
  calcMeleeDamage,
  getEnchantBonus,
  resolveWeaponFamily,
  resolveAttackSpeedProfile,
  calcExpectedBasicDps,
  calcExpectedCombatDps,
  resolveSkillCastSpec,
  evaluateSkillCast,
  normalizeMotionPose,
  createMotionState,
  stepMotionTimers,
  triggerMotionAction,
  resolveEntityMotionPose,
  buildClassWeaponDpsMatrix
} from '../../src/core/rules.js';
import { runBalanceSimulation } from '../../scripts/sim-balance.mjs';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';

function createP10Harness() {
  const priorityFlushes = [];
  const noopClient = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => false,
    sendState: () => false,
    flushPriorityEvent: (reason, payload, nowMs) => {
      priorityFlushes.push({ reason, payload, nowMs });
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
    log: () => {}
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, entities, combat, input, loop, priorityFlushes };
}

describe('[P10-1] 10단계 전투 심화: 공속·DPS 재배분 · 마법 시전 규칙 · 3계열 모션 분리', () => {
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

  it('1) 공속 프레임(60Hz) 및 시그니처·교차 무기·변신 DPS 재배분: 시그니처 전설 1위 위계와 공속 단조 DPS 증가를 보장해야 한다', () => {
    expect(COMBAT_FRAME_HZ).toBe(60);
    expect(MIN_ATTACK_INTERVAL_SEC).toBe(0.24);
    expect(MIN_ATTACK_FRAMES).toBe(15);
    expect(Object.keys(WEAPON_FAMILIES).sort()).toEqual([
      'bow',
      'dual_blades',
      'greatsword',
      'staff',
      'unarmed'
    ]);

    expect(resolveWeaponFamily(GameData.EQUIP_TEMPLATES.sword_oath)).toBe('greatsword');
    expect(resolveWeaponFamily(GameData.EQUIP_TEMPLATES.bow_abyss)).toBe('bow');
    expect(resolveWeaponFamily(GameData.EQUIP_TEMPLATES.staff_ember)).toBe('staff');
    expect(resolveWeaponFamily(GameData.EQUIP_TEMPLATES.dual_thunder)).toBe('dual_blades');
    expect(resolveWeaponFamily(null)).toBe('unarmed');

    // 시그니처 무기 장착 시 기존 클래스 기본 주기 및 배율 1.00 정확 보존
    for (const [cid, base] of Object.entries(CLASS_COMBAT_BASELINES)) {
      const cls = GameData.CLASSES[cid];
      const starterWeapon = GameData.EQUIP_TEMPLATES[cls.starterEquip[0]];
      const prof = resolveAttackSpeedProfile({
        classId: cid,
        classBaseInterval: cls.attackInterval,
        classAttackRange: cls.attackRange,
        classAttackType: cls.attackType,
        weapon: starterWeapon
      });
      expect(prof.isSignatureWeapon).toBe(true);
      expect(prof.attackInterval).toBeCloseTo(base.baseIntervalSec, 5);
      expect(prof.swingPowerMult).toBe(1.0);
    }

    // 교차 무기 장착(암살자 + 심판의 대검 vs 뇌명의 쌍검): 대검 무게감으로 스윙 주기가 길어지고 시그니처 전설 쌍검이 DPS 우위를 유지
    const matrixBase = buildClassWeaponDpsMatrix({
      classesById: GameData.CLASSES,
      itemsList: GameData.EQUIP_TEMPLATES,
      level: 25,
      targetDef: 84,
      hasteActive: true,
      calcDamageFn: calcMeleeDamage,
      getEnchantBonusFn: getEnchantBonus
    });
    const findRow = (rows, cid, wid) =>
      rows.find((r) => r.classId === cid && r.weaponId === wid);

    const darkDualLeg = findRow(matrixBase, 'dark', 'dual_thunder');
    const darkSwordLeg = findRow(matrixBase, 'dark', 'sword_judgment');
    const darkHero = findRow(matrixBase, 'dark', 'dual_obsidian');
    expect(darkSwordLeg.isSignatureWeapon).toBe(false);
    expect(darkSwordLeg.attackFrames).toBeGreaterThan(darkDualLeg.attackFrames);
    expect(darkDualLeg.combatDps).toBeGreaterThan(darkSwordLeg.combatDps);
    expect(darkSwordLeg.combatDps).toBeGreaterThan(darkHero.combatDps);

    const elfBowLeg = findRow(matrixBase, 'elf', 'bow_abyss');
    const elfSwordLeg = findRow(matrixBase, 'elf', 'sword_hellfire');
    const elfHero = findRow(matrixBase, 'elf', 'wp_elf_3');
    expect(elfBowLeg.combatDps).toBeGreaterThan(elfSwordLeg.combatDps);
    expect(elfSwordLeg.combatDps).toBeGreaterThan(elfHero.combatDps);

    const wizStaffLeg = findRow(matrixBase, 'wizard', 'staff_ember');
    const wizSwordLeg = findRow(matrixBase, 'wizard', 'sword_hellfire');
    const wizHero = findRow(matrixBase, 'wizard', 'wp_wiz_3');
    expect(wizStaffLeg.combatDps).toBeGreaterThan(wizSwordLeg.combatDps);
    expect(wizSwordLeg.combatDps).toBeGreaterThan(wizHero.combatDps);

    // 변신 단계(none -> orc -> red_knight -> oblivion_knight) 공속 상승 시 4직업 모두 기대 DPS 단조 증가 확인
    const polyOrder = [null, 'orc', 'red_knight', 'oblivion_knight'];
    const signatureLegByClass = {
      knight: 'sword_judgment',
      elf: 'bow_abyss',
      wizard: 'staff_ember',
      dark: 'dual_thunder'
    };
    for (const [cid, wid] of Object.entries(signatureLegByClass)) {
      let prevDps = 0;
      for (const polyId of polyOrder) {
        const rows = buildClassWeaponDpsMatrix({
          classesById: GameData.CLASSES,
          itemsList: GameData.EQUIP_TEMPLATES,
          level: 25,
          targetDef: 84,
          hasteActive: true,
          polymorphId: polyId,
          calcDamageFn: calcMeleeDamage,
          getEnchantBonusFn: getEnchantBonus
        });
        const row = findRow(rows, cid, wid);
        expect(row.combatDps).toBeGreaterThan(prevDps);
        prevDps = row.combatDps;
      }
    }

    // 0.24s(15f) 공속 하한 도달 시에도 초과 공속 보정으로 DPS가 손실 없이 단조 증가해야 함
    const subCap = resolveAttackSpeedProfile({
      classId: 'dark',
      weapon: GameData.EQUIP_TEMPLATES.dual_thunder,
      hasteActive: true,
      polymorphMult: 2.2
    });
    const overCap = resolveAttackSpeedProfile({
      classId: 'dark',
      weapon: GameData.EQUIP_TEMPLATES.dual_thunder,
      hasteActive: true,
      polymorphMult: 3.0
    });
    expect(overCap.clampedByFloor).toBe(true);
    expect(overCap.attackInterval).toBe(MIN_ATTACK_INTERVAL_SEC);
    expect(overCap.attackFrames).toBe(MIN_ATTACK_FRAMES);
    const dpsSub = calcExpectedBasicDps({
      atk: 150,
      targetDef: 80,
      attackInterval: subCap.attackInterval,
      swingPowerMult: subCap.swingPowerMult
    });
    const dpsOver = calcExpectedBasicDps({
      atk: 150,
      targetDef: 80,
      attackInterval: overCap.attackInterval,
      swingPowerMult: overCap.swingPowerMult
    });
    expect(dpsOver).toBeGreaterThan(dpsSub);

    // sim-balance.mjs 기준선 4대 지표 정합 유지 확인
    const simRes = runBalanceSimulation({ seed: 20260301 });
    expect(simRes.allPassed).toBe(true);
    expect(POLYMORPH_SPEED_BASELINES.oblivion_knight.atkSpeedMult).toBe(1.6);
  });

  it('2) 마법·스킬 시전 계약(Casting Contract): 사거리·MP·선딜레이·GCD·쿨다운·안전지대 거부/허용 규칙을 순수 판정해야 한다', () => {
    const wizCls = GameData.CLASSES.wizard;
    const knightCls = GameData.CLASSES.knight;
    const darkCls = GameData.CLASSES.dark;

    const meteorSpec = resolveSkillCastSpec(wizCls.primarySkill, wizCls, { attackRange: 5.3 });
    expect(meteorSpec).toMatchObject({
      skillId: 'meteor_strike',
      category: 'magic_spell',
      motionFamily: 'cast',
      targetType: 'enemy',
      allowInSafeZone: false,
      mpCost: 24,
      cooldownSec: 6.5,
      castRangeTiles: 6.2,
      castLeadSec: 0.28
    });

    const healSpec = resolveSkillCastSpec(wizCls.secondarySkill, wizCls, { attackRange: 5.3 });
    expect(healSpec).toMatchObject({
      skillId: 'mass_heal',
      category: 'magic_spell',
      motionFamily: 'cast',
      targetType: 'aoe_ally',
      allowInSafeZone: true,
      mpCost: 28,
      cooldownSec: 10,
      aoeRadiusTiles: 7,
      castRangeTiles: 0,
      castLeadSec: 0.14
    });

    const legacyHealSpec = resolveSkillCastSpec(
      { id: 'greater_heal', name: '상급 회복', mpCost: 18, cooldown: 4.5, healBase: 105, healPerLv: 16 },
      wizCls,
      { attackRange: 5.3 }
    );
    expect(legacyHealSpec).toMatchObject({
      skillId: 'greater_heal',
      category: 'magic_spell',
      motionFamily: 'cast',
      targetType: 'self',
      allowInSafeZone: true,
      mpCost: 18,
      cooldownSec: 4.5,
      castRangeTiles: 0,
      castLeadSec: 0.12
    });

    const stunSpec = resolveSkillCastSpec(knightCls.primarySkill, knightCls, { attackRange: 1.55 });
    expect(stunSpec).toMatchObject({
      skillId: 'shock_stun',
      category: 'physical_skill',
      motionFamily: 'attack',
      targetType: 'enemy',
      castLeadSec: 0,
      castRangeTiles: 2.45
    });

    const shadowSpec = resolveSkillCastSpec(darkCls.primarySkill, darkCls, { attackRange: 1.42 });
    expect(shadowSpec.castRangeTiles).toBe(4.2);

    const baseCaster = { hp: 150, mp: 100, x: 10, y: 10 };
    const nearMob = { hp: 200, x: 14, y: 10 }; // dist = 4.0 <= 6.2
    const farMob = { hp: 200, x: 17, y: 10 };  // dist = 7.0 > 6.2

    // 정상 시전 허용
    expect(
      evaluateSkillCast({
        skill: wizCls.primarySkill,
        cls: wizCls,
        player: baseCaster,
        target: nearMob
      })
    ).toMatchObject({ allowed: true, code: CAST_REJECT_CODES.OK, mpAfter: 76 });

    // 안전지대: 공격 마법 차단 vs 자가 회복 마법 허용
    expect(
      evaluateSkillCast({
        skill: wizCls.primarySkill,
        cls: wizCls,
        player: baseCaster,
        target: nearMob,
        inSafeZone: true
      })
    ).toMatchObject({ allowed: false, code: CAST_REJECT_CODES.SAFE_ZONE_BLOCKED });

    expect(
      evaluateSkillCast({
        skill: wizCls.secondarySkill,
        cls: wizCls,
        player: baseCaster,
        inSafeZone: true
      })
    ).toMatchObject({ allowed: true, code: CAST_REJECT_CODES.OK, mpAfter: 72 });

    // 글로벌 쿨다운(GCD) 중 거부
    expect(
      evaluateSkillCast({
        skill: wizCls.primarySkill,
        cls: wizCls,
        player: baseCaster,
        actorState: { skillGcdTimer: 0.18 },
        target: nearMob
      })
    ).toMatchObject({ allowed: false, code: CAST_REJECT_CODES.GCD_ACTIVE, remainingSec: 0.18 });

    // 재사용 대기시간 중 거부
    expect(
      evaluateSkillCast({
        skill: wizCls.primarySkill,
        cls: wizCls,
        player: baseCaster,
        cooldownRemaining: 3.4,
        target: nearMob
      })
    ).toMatchObject({ allowed: false, code: CAST_REJECT_CODES.COOLDOWN_ACTIVE, remainingSec: 3.4 });

    // MP 부족 거부
    expect(
      evaluateSkillCast({
        skill: wizCls.primarySkill,
        cls: wizCls,
        player: { ...baseCaster, mp: 10 },
        target: nearMob
      })
    ).toMatchObject({
      allowed: false,
      code: CAST_REJECT_CODES.INSUFFICIENT_MP,
      requiredMp: 24,
      currentMp: 10,
      deficitMp: 14
    });

    // 타겟 없음 / 사망 타겟 거부
    expect(
      evaluateSkillCast({
        skill: wizCls.primarySkill,
        cls: wizCls,
        player: baseCaster,
        target: { hp: 0, x: 11, y: 10 }
      })
    ).toMatchObject({ allowed: false, code: CAST_REJECT_CODES.NO_TARGET });

    // 사거리 이탈 거부
    expect(
      evaluateSkillCast({
        skill: wizCls.primarySkill,
        cls: wizCls,
        player: baseCaster,
        target: farMob
      })
    ).toMatchObject({
      allowed: false,
      code: CAST_REJECT_CODES.OUT_OF_RANGE,
      distanceTiles: 7,
      maxRangeTiles: 6.2
    });

    // 시전자 기절/사망 거부
    expect(
      evaluateSkillCast({
        skill: wizCls.primarySkill,
        cls: wizCls,
        player: baseCaster,
        actorState: { stunTimer: 1.2 },
        target: nearMob
      })
    ).toMatchObject({ allowed: false, code: CAST_REJECT_CODES.CASTER_STUNNED });

    expect(
      evaluateSkillCast({
        skill: wizCls.primarySkill,
        cls: wizCls,
        player: { ...baseCaster, hp: 0 },
        target: nearMob
      })
    ).toMatchObject({ allowed: false, code: CAST_REJECT_CODES.CASTER_DEAD });
  });

  it('3) 3계열 모션 상태 전이(이동 walk / 공격 attack / 시전 cast / 대기 idle): 중첩·문워크를 차단하고 경량 패킷을 유지해야 한다', () => {
    expect(normalizeMotionPose('move')).toBe('walk');
    expect(normalizeMotionPose('walk')).toBe('walk');
    expect(normalizeMotionPose('attack')).toBe('attack');
    expect(normalizeMotionPose('cast')).toBe('cast');
    expect(normalizeMotionPose('unknown')).toBe('idle');
    expect(PRIORITY_BYPASS_EVENTS.has('cast')).toBe(true);

    const st = createMotionState();
    expect(st).toEqual({
      pose: 'idle',
      attackAnimTimer: 0,
      castAnimTimer: 0,
      castLockTimer: 0,
      skillGcdTimer: 0
    });

    // 물리 공격 중 마법 시전 진입 시 잔여 attackAnimTimer 즉시 해제 (동시 활성 중첩 0건)
    triggerMotionAction(st, MOTION_STATES.ATTACK, { durationSec: 0.3 });
    expect(st.pose).toBe('attack');
    expect(st.attackAnimTimer).toBeCloseTo(0.3, 5);

    triggerMotionAction(st, MOTION_STATES.CAST, {
      durationSec: 0.4,
      lockSec: 0.16,
      gcdSec: 0.3
    });
    expect(st.pose).toBe('cast');
    expect(st.castAnimTimer).toBeCloseTo(0.4, 5);
    expect(st.attackAnimTimer).toBe(0);
    expect(st.skillGcdTimer).toBeCloseTo(0.3, 5);

    // 시전 선딜레이(castLockTimer > 0) 중에는 일반 평타 모션이나 일반 이동이 cast 모션을 깨지 않음
    expect(triggerMotionAction(st, MOTION_STATES.ATTACK, { durationSec: 0.25 })).toBe('cast');
    expect(st.attackAnimTimer).toBe(0);
    expect(resolveEntityMotionPose(st, { moved: true, forceMoveCancel: false })).toBe('cast');

    // 선딜레이 해제(0.20s 경과 -> castLockTimer=0, castAnimTimer=0.20) 후 실제 타일 이동 시 후딜레이 즉시 캔슬 -> walk 전환
    stepMotionTimers(st, 0.2);
    expect(st.castLockTimer).toBe(0);
    expect(st.castAnimTimer).toBeCloseTo(0.2, 5);
    expect(resolveEntityMotionPose(st, { moved: true, forceMoveCancel: false })).toBe('walk');
    expect(st.castAnimTimer).toBe(0);
    expect(st.attackAnimTimer).toBe(0);

    // 보스 예고 장판 긴급 회피(forceMoveCancel=true) 시에는 선딜레이 중이라도 즉시 이동(walk)으로 캔슬 허용
    triggerMotionAction(st, MOTION_STATES.CAST, { durationSec: 0.4, lockSec: 0.16 });
    expect(resolveEntityMotionPose(st, { moved: true, forceMoveCancel: true })).toBe('walk');
    expect(st.castAnimTimer).toBe(0);
    expect(st.castLockTimer).toBe(0);

    // 타이머 만료 및 정지 시 idle 복귀
    triggerMotionAction(st, MOTION_STATES.ATTACK, { durationSec: 0.2 });
    stepMotionTimers(st, 0.25);
    expect(resolveEntityMotionPose(st, { moved: false })).toBe('idle');

    // 원격 보간 버퍼(createInterpBuffer): 단발 'cast' / 'attack' 수신 후 추가 리셋 패킷(0바이트 추가) 없이 idleDecayMs 경과 시 자동 idle 복귀
    const interp = createInterpBuffer({ interpDelayMs: 120, idleDecayMs: 450 });
    interp.pushSnapshot('peer_wiz', { x: 10, y: 10, map: 'ash_forest', anim: 'cast' }, 1000);
    expect(interp.sample('peer_wiz', 1200).anim).toBe('cast');
    expect(interp.sample('peer_wiz', 1500).anim).toBe('idle');
  });

  it('4) 인게임 도메인 통합: 마법사(유성 낙하·상급 회복)는 cast 모션·우선순위 패킷으로, 기사(충격 스턴)는 attack 모션으로 분리 동작해야 한다', async () => {
    // A. 흑마법사 시전 검증
    const hWiz = createP10Harness();
    const wiz = GameData.createNewCharacter('비전마도', 'wizard');
    wiz.level = 20;
    hWiz.loop.startSession('1234', wiz.nickname, '1111', wiz);
    hWiz.loop.stopLoop();
    hWiz.state.activeCharacterId = 'char_wiz_10';
    hWiz.combat.recalcStats();
    wiz.hp = Math.floor(hWiz.state.derivedStats.maxHp * 0.5);
    wiz.mp = hWiz.state.derivedStats.maxMp;
    hWiz.entities.enterMap('ash_forest', 15, 15, true);

    // 경량 Presence/Move 페이로드 9개 필드 불변 확인 (비대화 0건)
    const profileBefore = hWiz.entities.buildPresenceProfile();
    expect(Object.keys(profileBefore).sort()).toEqual([
      'anim',
      'classId',
      'dir',
      'level',
      'map',
      'name',
      'polyId',
      'x',
      'y'
    ]);

    const dummyMob = Object.assign(hWiz.state.monsters[0], {
      x: 18,
      y: 15,
      hp: 800
    });
    hWiz.state.actorState.targetMonster = dummyMob;
    hWiz.priorityFlushes.length = 0;

    const meteorRes = hWiz.combat.usePrimarySkill();
    expect(meteorRes.ok).toBe(true);
    expect(hWiz.state.actorState.pose).toBe('cast');
    expect(hWiz.state.actorState.castAnimTimer).toBeGreaterThan(0);
    expect(hWiz.state.actorState.attackAnimTimer).toBe(0);
    expect(hWiz.priorityFlushes.at(-1)).toMatchObject({
      reason: 'cast',
      payload: { anim: 'cast' }
    });

    // GCD 진행 중(0.30s) 즉시 보조 회복 주문 연타 시 GCD_ACTIVE로 중첩 차단
    const blockedByGcd = hWiz.combat.useSecondarySkill();
    expect(blockedByGcd).toMatchObject({
      ok: false,
      code: CAST_REJECT_CODES.GCD_ACTIVE
    });

    // GCD 해제 후 보조 회복 주문(상급 회복) 시전 -> cast 모션 정상 발동
    stepMotionTimers(hWiz.state.actorState, 0.35);
    const healRes = hWiz.combat.useSecondarySkill();
    expect(healRes.ok).toBe(true);
    expect(hWiz.state.actorState.pose).toBe('cast');
    expect(healRes.healAmt).toBeGreaterThan(0);

    // B. 철갑기사 물리 스킬(충격 스턴) -> attack 모션 분리 확인
    const hKnight = createP10Harness();
    const knight = GameData.createNewCharacter('선봉기사', 'knight');
    knight.level = 20;
    hKnight.loop.startSession('1234', knight.nickname, '1111', knight);
    hKnight.loop.stopLoop();
    hKnight.state.activeCharacterId = 'char_kni_10';
    hKnight.combat.recalcStats();
    knight.mp = hKnight.state.derivedStats.maxMp;
    hKnight.entities.enterMap('ash_forest', 15, 15, true);

    const nearKnightMob = Object.assign(hKnight.state.monsters[0], {
      x: 16.0,
      y: 15.0,
      hp: 800
    });
    hKnight.state.actorState.targetMonster = nearKnightMob;
    hKnight.priorityFlushes.length = 0;

    const stunRes = hKnight.combat.usePrimarySkill();
    expect(stunRes.ok).toBe(true);
    expect(hKnight.state.actorState.pose).toBe('attack');
    expect(hKnight.state.actorState.attackAnimTimer).toBeGreaterThan(0);
    expect(hKnight.state.actorState.castAnimTimer).toBe(0);
    expect(hKnight.priorityFlushes.at(-1)).toMatchObject({
      reason: 'skill',
      payload: { anim: 'attack' }
    });

    await hWiz.loop.disconnectMultiplayer();
    await hKnight.loop.disconnectMultiplayer();
  });
});
