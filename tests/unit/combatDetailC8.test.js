// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import {
  ATTACK_MOTION_PHASES,
  CLASS_SWING_ARCHETYPES,
  DEFAULT_SINGLE_HIT_STAGGER_MS,
  SKILL_MULTI_HIT_PROFILES,
  HIT_REACTION_CONTRACT,
  resolveClassSwingArchetype,
  resolveMultiHitStaggerOffsets,
  resolveCombatPresentationProfile,
  resolveAttackMotionTiming,
  resolveAttackMotionPhase,
  computeMultiHitFloaterLayout,
  computeVisualHitReaction,
  resolveMicroShakeSpec
} from '../../src/core/combatContract.js';
import {
  MAX_FX_PRIMITIVES,
  MAX_COMBAT_FLOATERS,
  computeCritBounceScale,
  createCombatFxManager
} from '../../src/gfx/combatFx.js';
import {
  createCameraMicroShakeState,
  triggerCameraMicroShake,
  stepCameraMicroShake
} from '../../src/game/viewportCamera.js';
import { createRemotePlayersTracker } from '../../src/game/remotePlayers.js';

describe('[Phase C8] 절차적 타격·스킬·피격 디테일 고도화 단위 및 회귀 검증 (Node 무의존 환경)', () => {
  it('0) Node 순수 런타임(typeof window === "undefined")에서 코어 전투 계약 및 combatFx 매니저가 DOM 의존 없이 동작한다', () => {
    expect(typeof window).toBe('undefined');
    expect(ATTACK_MOTION_PHASES).toMatchObject({
      WINDUP: 'windup',
      STRIKE: 'strike',
      RECOVERY: 'recovery'
    });
    expect(MAX_FX_PRIMITIVES).toBe(120);
    expect(MAX_COMBAT_FLOATERS).toBe(48);

    const fx = createCombatFxManager();
    expect(fx.getStats().maxFxPrimitives).toBe(120);
    expect(fx.getStats().maxFloaters).toBe(48);
  });

  it('1) 3단계 공격 모션(windup -> strike -> recovery) 전이 및 speedMultiplier(1.0 vs 1.25) 비례 단축 정합성', () => {
    // 클래스별 무기 스윙 아키타입 매핑 검증
    expect(resolveClassSwingArchetype('knight')).toBe(CLASS_SWING_ARCHETYPES.knight);
    expect(resolveClassSwingArchetype('knight')).toBe('heavy_slash');
    expect(resolveClassSwingArchetype('elf')).toBe('bow_shot');
    expect(resolveClassSwingArchetype('wizard')).toBe('staff_cast');
    expect(resolveClassSwingArchetype('dark')).toBe('dual_slash');

    const baseDurationMs = 800;
    const timingBase = resolveAttackMotionTiming({
      swingArchetype: 'heavy_slash',
      baseDurationMs,
      speedMultiplier: 1.0
    });
    // 기본값(1.0) 호출 시 기존 공격 주기와 1ms도 어긋나지 않아야 함
    expect(timingBase.totalDurationMs).toBe(800);
    expect(timingBase.windupRatio + timingBase.strikeRatio + timingBase.recoveryRatio).toBeCloseTo(1.0, 6);

    const timingFast = resolveAttackMotionTiming({
      swingArchetype: 'heavy_slash',
      baseDurationMs,
      speedMultiplier: 1.25
    });
    expect(timingFast.totalDurationMs).toBeCloseTo(800 / 1.25, 4);
    expect(timingFast.strikeStartMs).toBeCloseTo(timingBase.strikeStartMs / 1.25, 4);
    expect(timingFast.recoveryStartMs).toBeCloseTo(timingBase.recoveryStartMs / 1.25, 4);

    // speedMultiplier 클램프(0.5 ~ 2.0) 검증
    expect(
      resolveAttackMotionTiming({ baseDurationMs: 600, speedMultiplier: 9.0 }).speedMultiplier
    ).toBe(2.0);
    expect(
      resolveAttackMotionTiming({ baseDurationMs: 600, speedMultiplier: 0.1 }).speedMultiplier
    ).toBe(0.5);

    // windup(-1.5px 후진) -> strike(+3.5px 전진 + 히트 판정 구간) -> recovery(원위치 복귀)
    const windupState = resolveAttackMotionPhase({
      elapsedMs: timingBase.strikeStartMs * 0.95,
      baseDurationMs,
      swingArchetype: 'heavy_slash',
      dirX: 1,
      dirY: 0
    });
    expect(windupState.phase).toBe('windup');
    expect(windupState.isHitWindow).toBe(false);
    expect(windupState.lungePx).toBeLessThan(0);
    expect(windupState.lungePx).toBeGreaterThanOrEqual(-1.5);

    const strikeState = resolveAttackMotionPhase({
      elapsedMs: timingBase.strikeStartMs + (timingBase.recoveryStartMs - timingBase.strikeStartMs) * 0.35,
      baseDurationMs,
      swingArchetype: 'heavy_slash',
      dirX: 0.6,
      dirY: 0.8
    });
    expect(strikeState.phase).toBe('strike');
    expect(strikeState.isHitWindow).toBe(true);
    expect(strikeState.lungePx).toBeGreaterThan(2.5);
    expect(strikeState.lungePx).toBeLessThanOrEqual(3.5);
    expect(strikeState.lungeOffsetX).toBeCloseTo(strikeState.lungePx * 0.6, 2);
    expect(strikeState.lungeOffsetY).toBeCloseTo(strikeState.lungePx * 0.8, 2);

    const recoveryEndState = resolveAttackMotionPhase({
      elapsedMs: baseDurationMs,
      baseDurationMs,
      swingArchetype: 'heavy_slash',
      dirX: 1,
      dirY: 0
    });
    expect(recoveryEndState.phase).toBe('recovery');
    expect(recoveryEndState.isHitWindow).toBe(false);
    expect(Math.abs(recoveryEndState.lungePx)).toBeLessThan(0.01);
  });

  it('2) 다단 히트 스태거 오프셋([0, 75, 150] / [0, 65]) 및 플로팅 텍스트 계단식 비겹침 좌표·계층 스타일 검증', () => {
    expect(DEFAULT_SINGLE_HIT_STAGGER_MS).toEqual([0]);
    expect(resolveMultiHitStaggerOffsets(null)).toEqual([0]);
    expect(resolveMultiHitStaggerOffsets('triple_arrow')).toEqual([0, 75, 150]);
    expect(resolveMultiHitStaggerOffsets('spirit_pierce_arrow')).toEqual([0, 75, 150]);
    expect(resolveMultiHitStaggerOffsets('shadow_strike')).toEqual([0, 65]);
    expect(resolveMultiHitStaggerOffsets('abyss_fang')).toEqual([0, 65]);
    expect(SKILL_MULTI_HIT_PROFILES.triple_arrow.hitCount).toBe(3);
    expect(SKILL_MULTI_HIT_PROFILES.shadow_strike.hitCount).toBe(2);

    const elfProfile = resolveCombatPresentationProfile({
      classId: 'elf',
      skillId: 'triple_arrow'
    });
    expect(elfProfile.swingArchetype).toBe('bow_shot');
    expect(elfProfile.isMultiHit).toBe(true);
    expect(elfProfile.staggerOffsetsMs).toEqual([0, 75, 150]);

    const tripleLayout = computeMultiHitFloaterLayout({ skillId: 'triple_arrow' });
    expect(tripleLayout).toHaveLength(3);
    expect(tripleLayout.map((e) => e.delayMs)).toEqual([0, 75, 150]);
    // Y축 단차(12~14px) 및 미세 X축 오프셋으로 모든 스텝 좌표가 서로 겹치지 않아야 함
    expect(Math.abs(tripleLayout[1].offsetY - tripleLayout[0].offsetY)).toBeGreaterThanOrEqual(12);
    expect(Math.abs(tripleLayout[1].offsetY - tripleLayout[0].offsetY)).toBeLessThanOrEqual(14);
    expect(Math.abs(tripleLayout[2].offsetY - tripleLayout[1].offsetY)).toBeGreaterThanOrEqual(12);
    const coordKeys = new Set(tripleLayout.map((e) => `${e.offsetX},${e.offsetY}`));
    expect(coordKeys.size).toBe(3);

    const fx = createCombatFxManager();
    const multiRes = fx.spawnMultiHitFloaters({
      wx: 12,
      wy: 14,
      damages: [78, 82, 85],
      skillId: 'triple_arrow',
      isCrit: true
    });
    expect(multiRes.spawned).toBe(3);
    expect(multiRes.entries[0].slot.headerLabel).toBe('CRITICAL');
    expect(multiRes.entries[0].slot.displayText).toBe('-78');
    expect(multiRes.entries[1].slot.delaySec).toBeCloseTo(0.075, 4);
    expect(multiRes.entries[2].slot.delaySec).toBeCloseTo(0.15, 4);

    // 치명타 초기 1.28x -> 1.0x 탄성 스케일 팝업 및 상태이상·회피·치유 라벨 구분
    expect(computeCritBounceScale(0)).toBeCloseTo(1.28, 2);
    expect(computeCritBounceScale(0.08)).toBeGreaterThan(1.28);
    expect(computeCritBounceScale(0.9)).toBe(1);

    const stunFl = fx.spawnFloater({ wx: 12, wy: 14, text: '-142 STUN!', style: 'stun', preserveRawText: true });
    const bindFl = fx.spawnFloater({ wx: 12, wy: 14, text: 'BIND!', style: 'bind', preserveRawText: true });
    const missFl = fx.spawnFloater({ wx: 12, wy: 14, text: 'MISS', style: 'miss' });
    const healFl = fx.spawnFloater({ wx: 12, wy: 14, text: '+65', style: 'heal', preserveRawText: true });
    expect(stunFl.slot.displayText).toBe('-142 STUN!');
    expect(bindFl.slot.displayText).toBe('BIND!');
    expect(missFl.slot.displayText).toBe('MISS');
    expect(healFl.slot.displayText).toBe('+65');
  });

  it('3) 피격 시각 리액션(85ms 플래시 / 140ms 넉백 감쇠) 시 엔티티 논리 좌표(x, y) 불변성 및 카메라 마이크로 쉐이크 검증', () => {
    expect(HIT_REACTION_CONTRACT.hitFlashMs).toBe(85);
    expect(HIT_REACTION_CONTRACT.knockbackPx.normal).toBe(3.5);
    expect(HIT_REACTION_CONTRACT.knockbackPx.critOrStun).toBe(6.5);
    expect(HIT_REACTION_CONTRACT.knockbackDecayMs).toBe(140);
    expect(HIT_REACTION_CONTRACT.microShake.crit).toEqual({ ampPx: 2.5, durationMs: 100 });
    expect(HIT_REACTION_CONTRACT.microShake.stun).toEqual({ ampPx: 4.0, durationMs: 150 });
    expect(HIT_REACTION_CONTRACT.microShake.bossTelegraph).toEqual({ ampPx: 4.0, durationMs: 150 });

    // Object.freeze로 논리 좌표를 잠근 엔티티에 대해서도 어떠한 좌표 변이도 발생하지 않아야 함
    const entity = Object.freeze({ x: 24.5, y: 18.25, slotId: 3 });

    const hitStart = computeVisualHitReaction({
      elapsedMs: 0,
      dirX: 1,
      dirY: 0,
      isCrit: false,
      isStun: false,
      entity
    });
    expect(hitStart.flashActive).toBe(true);
    expect(hitStart.knockbackActive).toBe(true);
    expect(hitStart.visualOffsetX).toBeCloseTo(3.5, 4);
    expect(hitStart.logicalPositionImmutable).toBe(true);
    expect(entity.x).toBe(24.5);
    expect(entity.y).toBe(18.25);

    const critHitStart = computeVisualHitReaction({
      elapsedMs: 0,
      dirX: 0,
      dirY: -1,
      isCrit: true,
      entity
    });
    expect(critHitStart.visualOffsetY).toBeCloseTo(-6.5, 4);

    const afterFlash = computeVisualHitReaction({
      elapsedMs: 95,
      dirX: 1,
      dirY: 0,
      isCrit: true,
      entity
    });
    expect(afterFlash.flashActive).toBe(false);
    expect(afterFlash.flashAlpha).toBe(0);
    expect(afterFlash.knockbackActive).toBe(true);
    expect(afterFlash.visualOffsetX).toBeGreaterThan(0);
    expect(afterFlash.visualOffsetX).toBeLessThan(6.5);

    const fullyDecayed = computeVisualHitReaction({
      elapsedMs: 140,
      dirX: 1,
      dirY: 0,
      isCrit: true,
      entity
    });
    expect(fullyDecayed.flashActive).toBe(false);
    expect(fullyDecayed.knockbackActive).toBe(false);
    expect(fullyDecayed.visualOffsetX).toBe(0);
    expect(fullyDecayed.visualOffsetY).toBe(0);
    expect(entity.x).toBe(24.5);
    expect(entity.y).toBe(18.25);

    // 카메라 마이크로 쉐이크 및 powerSave 0 고정 검증
    expect(resolveMicroShakeSpec({ isCrit: true })).toMatchObject({ ampPx: 2.5, durationMs: 100, active: true });
    expect(resolveMicroShakeSpec({ isBossTelegraph: true })).toMatchObject({ ampPx: 4.0, durationMs: 150, active: true });

    const shakeState = createCameraMicroShakeState();
    triggerCameraMicroShake(shakeState, { isStun: true, powerSave: false });
    const midStep = stepCameraMicroShake(shakeState, 0.04, { powerSave: false });
    expect(midStep.active).toBe(true);
    expect(Math.hypot(midStep.offsetX, midStep.offsetY)).toBeGreaterThan(0);
    expect(Math.abs(midStep.offsetX)).toBeLessThanOrEqual(4.0);

    const psStep = stepCameraMicroShake(shakeState, 0.02, { powerSave: true });
    expect(psStep).toEqual({ offsetX: 0, offsetY: 0, active: false });
  });

  it('4) combatFx 고정 풀 상한(FX 120 / 텍스트 48) 재활용, 12타일 밖 컬링, powerSave 생성 0건 스킵 및 무패킷 원격 VFX 합성 검증', () => {
    const fx = createCombatFxManager();
    fx.setAoiOrigin({ x: 20, y: 20 }, 12);

    // (a) 4클래스 시그니처 VFX 생성 및 FX 프리미티브 120개 초과 시 오래된 슬롯 재활용 검증
    const classes = [
      { classId: 'knight', skillId: 'shock_stun' },
      { classId: 'elf', skillId: 'triple_arrow' },
      { classId: 'wizard', skillId: 'meteor_strike' },
      { classId: 'wizard', skillId: 'single_heal' },
      { classId: 'dark', skillId: 'shadow_strike' }
    ];
    for (let i = 0; i < 40; i += 1) {
      const pick = classes[i % classes.length];
      fx.spawnClassSignatureVfx({
        classId: pick.classId,
        skillId: pick.skillId,
        fromWx: 20,
        fromWy: 20,
        wx: 22,
        wy: 21,
        isCrit: i % 2 === 0
      });
    }
    const statsAfterBurst = fx.getStats();
    expect(statsAfterBurst.fxPrimitivePoolLength).toBe(120);
    expect(statsAfterBurst.activeFxPrimitives).toBe(120);

    // 플로팅 텍스트 48개 초과 시 오래된 항목 재활용 및 배열 길이 불변
    let recycledFloaterCount = 0;
    for (let i = 0; i < 65; i += 1) {
      const r = fx.spawnFloater({ wx: 21, wy: 21, text: `-${100 + i}`, style: 'damage' });
      if (r.recycled) recycledFloaterCount += 1;
    }
    expect(recycledFloaterCount).toBe(65 - 48);
    expect(fx.getStats().floaterPoolLength).toBe(48);
    expect(fx.getStats().activeFloaters).toBe(48);

    // 'lighter' 발광 합성 레이어 및 1.2초 바닥 그을음 드로우 검증
    const compositeOps = [];
    const mockCtx = {
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      save: vi.fn(),
      restore: vi.fn(() => {
        mockCtx.globalCompositeOperation = 'source-over';
      }),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      ellipse: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(() => {
        compositeOps.push(mockCtx.globalCompositeOperation);
      }),
      fillRect: vi.fn(() => {
        compositeOps.push(mockCtx.globalCompositeOperation);
      })
    };
    fx.update(0.25);
    const drawnPrimCount = fx.renderSignatureVfx(mockCtx, (wx, wy) => ({ sx: wx * 32, sy: wy * 16 }));
    expect(drawnPrimCount).toBeGreaterThan(0);
    expect(compositeOps).toContain('lighter');

    // (b) 12타일 가시 반경 밖 이벤트 즉시 컬링 검증
    fx.clear();
    const outOfAoiVfx = fx.spawnClassSignatureVfx({
      classId: 'knight',
      skillId: '',
      fromWx: 40,
      fromWy: 40,
      wx: 41,
      wy: 41
    });
    const outOfAoiFloater = fx.spawnFloater({ wx: 40, wy: 40, text: '-99', style: 'damage' });
    expect(outOfAoiVfx.culledByAoi).toBe(true);
    expect(outOfAoiVfx.spawned).toBe(0);
    expect(outOfAoiFloater.culledByAoi).toBe(true);
    expect(fx.getStats().activeFxPrimitives).toBe(0);
    expect(fx.getStats().activeFloaters).toBe(0);

    // (c) OLED 절전 모드(powerSave) 활성 시 신규 생성 0건 스킵 검증
    fx.setPowerSave(true);
    const psVfx = fx.spawnClassSignatureVfx({
      classId: 'dark',
      skillId: 'shadow_strike',
      fromWx: 20,
      fromWy: 20,
      wx: 21,
      wy: 20
    });
    const psFloater = fx.spawnFloater({ wx: 21, wy: 20, text: '-250', style: 'crit' });
    const psParticles = fx.spawnParticles({ wx: 21, wy: 20, count: 10 });
    expect(psVfx.skippedByPowerSave).toBe(true);
    expect(psVfx.spawned).toBe(0);
    expect(psFloater.skippedByPowerSave).toBe(true);
    expect(psParticles.skippedByPowerSave).toBe(true);
    expect(fx.getStats().activeFxPrimitives).toBe(0);
    expect(fx.getStats().activeFloaters).toBe(0);
    expect(fx.getStats().activeParticles).toBe(0);

    // (d) 무패킷 원격 캐릭터 12타일 AOI 내 공격 전이 감지 로컬 이펙트 합성 검증
    const synthesizedRemoteEvents = [];
    const remoteTracker = createRemotePlayersTracker({
      aoiRadiusTiles: 12,
      onRemoteActionFx: (ev) => synthesizedRemoteEvents.push(ev)
    });
    remoteTracker.setActiveMap('ash_forest');
    remoteTracker.setAoiOrigin({ x: 20, y: 20 }, 12, 1000);

    // AOI 내 원격 숲의 엘프(거리 3타일) vs AOI 밖 원격 철갑기사(거리 20타일)
    remoteTracker.onMovePacket(
      { id: 'peer_elf', map: 'ash_forest', classId: 'elf', x: 23, y: 20, anim: 'idle', dir: 1 },
      'self_hero',
      1000
    );
    remoteTracker.onMovePacket(
      { id: 'peer_far', map: 'ash_forest', classId: 'knight', x: 40, y: 20, anim: 'idle', dir: 1 },
      'self_hero',
      1000
    );
    remoteTracker.onMovePacket(
      { id: 'peer_elf', map: 'ash_forest', classId: 'elf', x: 23, y: 20, anim: 'attack', dir: 1 },
      'self_hero',
      1400
    );
    remoteTracker.onMovePacket(
      { id: 'peer_far', map: 'ash_forest', classId: 'knight', x: 40, y: 20, anim: 'attack', dir: 1 },
      'self_hero',
      1400
    );
    remoteTracker.update(0.05, 1450, { origin: { x: 20, y: 20 }, radius: 12, powerSave: false });

    expect(synthesizedRemoteEvents).toHaveLength(1);
    expect(synthesizedRemoteEvents[0]).toMatchObject({
      peerId: 'peer_elf',
      classId: 'elf',
      actionKey: 'attack'
    });
  });
});
