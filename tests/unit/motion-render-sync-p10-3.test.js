import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ACTION_RENDER_KEYS,
  ACTION_TO_SPRITE_STATE,
  toActionRenderKey,
  resolveMotionRenderDescriptor,
  drawMotionCueOverlay
} from '../../src/gfx/motionRenderer.js';
import { createRemotePlayersTracker, RemotePlayers } from '../../src/game/remotePlayers.js';
import { AOI_RADIUS_TILES } from '../../src/net/netConfig.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { GameData } from '../../src/data/gameData.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';

function createMockCtx() {
  const ops = [];
  const ctx = {
    canvas: { width: 1280, height: 720 },
    imageSmoothingEnabled: true,
    fillStyle: '#000',
    strokeStyle: '#000',
    globalAlpha: 1,
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    ellipse: vi.fn((...a) => ops.push({ op: 'ellipse', a })),
    arc: vi.fn((...a) => ops.push({ op: 'arc', a })),
    stroke: vi.fn(() => ops.push({ op: 'stroke', strokeStyle: ctx.strokeStyle })),
    fill: vi.fn(() => ops.push({ op: 'fill' })),
    fillRect: vi.fn((...a) => ops.push({ op: 'fillRect', a, fillStyle: ctx.fillStyle })),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    drawImage: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
  };
  return { ctx, ops };
}

describe('[P10-3] 3계열 모션(이동·공격·시전) 렌더 분기 및 12타일 컬링·절전 동기화', () => {
  beforeEach(() => {
    RemotePlayers.clear();
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
  });

  afterEach(async () => {
    await PowerSaveManager.exitPowerSave();
    await PowerSaveManager.setAutoHuntActive(false);
    RemotePlayers.clear();
    vi.restoreAllMocks();
  });

  it('1) 3계열 모션 렌더 분기 인터페이스: idle/move/attack/cast를 상호 배타 분기로 해석하고 교체 가능한 핸들러 계약을 유지해야 한다', () => {
    expect(ACTION_TO_SPRITE_STATE).toEqual({
      idle: 'idle',
      move: 'walk',
      attack: 'attack',
      cast: 'cast'
    });
    expect(toActionRenderKey('walk')).toBe(ACTION_RENDER_KEYS.MOVE);
    expect(toActionRenderKey('move')).toBe(ACTION_RENDER_KEYS.MOVE);
    expect(toActionRenderKey('attack')).toBe(ACTION_RENDER_KEYS.ATTACK);
    expect(toActionRenderKey('cast')).toBe(ACTION_RENDER_KEYS.CAST);
    expect(toActionRenderKey('idle')).toBe(ACTION_RENDER_KEYS.IDLE);

    const idleDesc = resolveMotionRenderDescriptor({ pose: 'idle', animTimer: 0.4 });
    const moveDesc = resolveMotionRenderDescriptor({ pose: 'walk', animTimer: 0.25, facing: 1 });
    const atkDesc = resolveMotionRenderDescriptor({
      pose: 'attack',
      attackAnimTimer: 0.18,
      attackDurationSec: 0.36,
      facing: 1,
      classId: 'knight'
    });
    const castDesc = resolveMotionRenderDescriptor({
      pose: 'cast',
      castAnimTimer: 0.2,
      castDurationSec: 0.4,
      facing: -1,
      classId: 'wizard'
    });

    expect(idleDesc).toMatchObject({ actionKey: 'idle', spriteState: 'idle', overlayKind: 'none', offsetX: 0, offsetY: 0 });
    expect(moveDesc).toMatchObject({ actionKey: 'move', spriteState: 'walk', overlayKind: 'move_dust' });
    expect(atkDesc).toMatchObject({ actionKey: 'attack', spriteState: 'attack', overlayKind: 'attack_arc', progress: 0.5 });
    expect(atkDesc.offsetX).toBeGreaterThan(0);
    expect(castDesc).toMatchObject({ actionKey: 'cast', spriteState: 'cast', overlayKind: 'cast_ring', progress: 0.5 });
    expect(castDesc.offsetX).toBe(0);

    // attackAnimTimer와 castAnimTimer 동시 입력 시에도 cast 단일 분기만 선택(중첩 렌더링 0건)
    const overlapGuard = resolveMotionRenderDescriptor({
      pose: 'attack',
      attackAnimTimer: 0.2,
      castAnimTimer: 0.2
    });
    expect(overlapGuard.actionKey).toBe('cast');
    expect(overlapGuard.overlayKind).toBe('cast_ring');

    // 기본 도형 플레이스홀더 분기 렌더링 실행 확인 (신규 이미지/외부 에셋 0건)
    const { ctx, ops } = createMockCtx();
    expect(drawMotionCueOverlay(ctx, idleDesc, 200, 200)).toBe('idle');
    expect(ops).toHaveLength(0);

    expect(drawMotionCueOverlay(ctx, moveDesc, 200, 200)).toBe('move');
    expect(ops.some((o) => o.op === 'fillRect')).toBe(true);

    ops.length = 0;
    expect(drawMotionCueOverlay(ctx, atkDesc, 200, 200)).toBe('attack');
    expect(ops.some((o) => o.op === 'arc')).toBe(true);
    expect(ops.some((o) => o.op === 'ellipse')).toBe(false);

    ops.length = 0;
    expect(drawMotionCueOverlay(ctx, castDesc, 200, 200)).toBe('cast');
    expect(ops.some((o) => o.op === 'ellipse')).toBe(true);
    expect(ops.some((o) => o.op === 'arc')).toBe(false);

    // 추후 스프라이트 시트/커스텀 핸들러 교체 인터페이스 검증
    const customCast = vi.fn(() => 'custom_cast');
    expect(drawMotionCueOverlay(ctx, castDesc, 200, 200, null, { cast: customCast })).toBe('custom_cast');
    expect(customCast).toHaveBeenCalledTimes(1);
  });

  it('2) 원격 엔티티 액션 상태 수신·전환·대기 자동 복귀: 공격 중 이동 전환 및 시전 완료 후 idle 복귀가 고착 없이 동작해야 한다', () => {
    const tracker = createRemotePlayersTracker({ interpDelayMs: 120, idleDecayMs: 450 });
    const { ctx } = createMockCtx();
    const projector = (x, y) => ({ sx: 300 + x * 12, sy: 240 + y * 12, ix: x, iy: y });
    const localOrigin = { x: 15, y: 15 };

    tracker.setActiveMap('ash_forest');
    tracker.setAoiOrigin(localOrigin, AOI_RADIUS_TILES, 1000);

    // 1) 시전 패킷 수신 -> cast 상태 진입 및 기본 룬링 분기 드로우
    tracker.onMovePacket(
      { id: 'peer_wiz', name: '원격마도', classId: 'wizard', map: 'ash_forest', x: 18, y: 15, dir: 1, anim: 'cast' },
      'self',
      1000
    );
    tracker.update(0.1, 1100, { origin: localOrigin, radius: AOI_RADIUS_TILES });
    expect(tracker.getPeerMetadata('peer_wiz')).toMatchObject({
      actionKey: 'cast',
      inAoi: true
    });
    const rCast = tracker.collectRenderables('ash_forest', projector, ctx, 1100);
    expect(rCast).toHaveLength(1);
    expect(rCast[0].actionKey).toBe('cast');
    rCast[0].draw();

    // 2) 추가 리셋 패킷 없이 idleDecayMs(450ms) 경과 -> 원격 모션이 cast에 고착되지 않고 자동 idle 복귀
    tracker.update(0.1, 1520, { origin: localOrigin, radius: AOI_RADIUS_TILES });
    expect(tracker.getPeerMetadata('peer_wiz')).toMatchObject({
      actionKey: 'idle',
      anim: 'idle',
      actionElapsedSec: 0
    });

    // 3) 공격 패킷 수신 후 즉시 이동 패킷 수신 -> 공격 모션 고착 없이 move(walk)로 깔끔하게 전환
    tracker.onMovePacket(
      { id: 'peer_wiz', name: '원격마도', classId: 'wizard', map: 'ash_forest', x: 18, y: 15, dir: 1, anim: 'attack' },
      'self',
      1600
    );
    tracker.update(0.05, 1750, { origin: localOrigin, radius: AOI_RADIUS_TILES });
    expect(tracker.getPeerMetadata('peer_wiz').actionKey).toBe('attack');

    tracker.onMovePacket(
      { id: 'peer_wiz', name: '원격마도', classId: 'wizard', map: 'ash_forest', x: 19, y: 15, dir: 1, anim: 'walk' },
      'self',
      1800
    );
    tracker.update(0.05, 1950, { origin: localOrigin, radius: AOI_RADIUS_TILES });
    expect(tracker.getPeerMetadata('peer_wiz').actionKey).toBe('move');
  });

  it('3) 12타일 컬링 범위 밖 및 OLED 절전 모드 활성 시 모션 프레임/원격 FX 갱신이 완전히 스킵되어야 한다', async () => {
    const tracker = createRemotePlayersTracker({ interpDelayMs: 120, idleDecayMs: 450 });
    const { ctx } = createMockCtx();
    const projector = (x, y) => ({ sx: 300 + x * 10, sy: 240 + y * 10, ix: x, iy: y });
    const localOrigin = { x: 15, y: 15 };

    tracker.setActiveMap('ash_forest');
    tracker.setAoiOrigin(localOrigin, AOI_RADIUS_TILES, 1000);

    // 반경 12타일 이내 근접(거리 12.0) vs 반경 밖 원거리(거리 13.0)
    tracker.onMovePacket(
      { id: 'peer_in', name: '근접유저', classId: 'knight', map: 'ash_forest', x: 27, y: 15, anim: 'attack' },
      'self',
      1000
    );
    tracker.onMovePacket(
      { id: 'peer_out', name: '원거리유저', classId: 'wizard', map: 'ash_forest', x: 28, y: 15, anim: 'cast' },
      'self',
      1000
    );

    // 정상 모드 4틱 진행: 12타일 이내는 모션 갱신 4회, 13타일 이상은 갱신 0회 / 스킵 4회
    for (let i = 1; i <= 4; i += 1) {
      tracker.update(0.05, 1000 + i * 50, { origin: localOrigin, radius: AOI_RADIUS_TILES, powerSave: false });
    }
    expect(tracker.getPeerMetadata('peer_in')).toMatchObject({
      inAoi: true,
      motionUpdatesApplied: 4,
      motionUpdatesSkipped: 0
    });
    expect(tracker.getPeerMetadata('peer_in').animTimer).toBeCloseTo(0.2, 5);

    expect(tracker.getPeerMetadata('peer_out')).toMatchObject({
      inAoi: false,
      animTimer: 0,
      actionElapsedSec: 0,
      motionUpdatesApplied: 0,
      motionUpdatesSkipped: 4
    });

    // OLED 절전 모드 ON: 근접 유저마저 모션 프레임 갱신 및 렌더러 수집 완전 스킵
    const timerBeforePowerSave = tracker.getPeerMetadata('peer_in').animTimer;
    for (let i = 5; i <= 8; i += 1) {
      tracker.update(0.05, 1000 + i * 50, { origin: localOrigin, radius: AOI_RADIUS_TILES, powerSave: true });
    }
    expect(tracker.getPeerMetadata('peer_in').animTimer).toBeCloseTo(timerBeforePowerSave, 5);
    expect(tracker.getPeerMetadata('peer_in').motionUpdatesApplied).toBe(4);
    expect(tracker.getPeerMetadata('peer_in').motionUpdatesSkipped).toBe(4);
    expect(
      tracker.collectRenderables('ash_forest', projector, ctx, 1400, {
        origin: localOrigin,
        radius: AOI_RADIUS_TILES,
        powerSave: true
      })
    ).toHaveLength(0);

    // 인게임 루프 + 원격 FX 통합 절전 검증
    let fxListener = null;
    const mockRt = {
      on: (ev, fn) => {
        if (ev === 'fx') fxListener = fn;
        return () => {};
      },
      connectRoom: async () => ({ ok: true }),
      disconnectRoom: async () => {},
      sendMove: () => false,
      getMetrics: () => ({ connected: true })
    };
    const mockPr = {
      attach: () => {},
      detach: () => {},
      updateState: () => {},
      onChange: () => () => {},
      getOnlineList: () => [],
      getOnlineCount: () => 1
    };
    const state = {
      canvas: { width: 800, height: 600 },
      ctx,
      minimapCanvas: { width: 156, height: 114 },
      minimapCtx: ctx,
      net: { RealtimeClient: mockRt, PresenceManager: mockPr, ready: Promise.resolve() },
      callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
    };
    const actions = { log: () => {} };
    const domainCtx = { state, actions };
    Object.assign(actions, createRendererDomain(domainCtx));
    const entities = Object.assign(actions, createEntitiesDomain(domainCtx));
    const combat = Object.assign(actions, createCombatDomain(domainCtx));
    const loop = Object.assign(actions, createLoopDomain(domainCtx));

    const hero = GameData.createNewCharacter('절전모션검사', 'wizard');
    state.player = hero;
    combat.recalcStats();
    entities.enterMap('ash_forest', 15, 15, true);
    await loop.connectMultiplayer();

    // 절전모드 ON -> 로컬 animTimer 정지 & 근접 원격 FX 파티클 생성 스킵
    await PowerSaveManager.enterPowerSave(2000);
    const localTimerBefore = state.actorState.animTimer;
    loop.stepTick(0.05, 2050, 2050);
    expect(state.actorState.animTimer).toBe(localTimerBefore);

    state.particles.length = 0;
    fxListener({ id: 'remote_near', map: 'ash_forest', x: 16, y: 15, color: '#fb923c' });
    expect(state.particles).toHaveLength(0);

    // 절전모드 OFF -> 근접 원격 FX 정상 생성 및 로컬 animTimer 정상 진행 복귀
    await PowerSaveManager.exitPowerSave();
    fxListener({ id: 'remote_near', map: 'ash_forest', x: 16, y: 15, color: '#fb923c' });
    expect(state.particles).toHaveLength(12);

    await loop.disconnectMultiplayer();
  });
});
