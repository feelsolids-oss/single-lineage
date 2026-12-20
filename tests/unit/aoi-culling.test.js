import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  AOI_RADIUS_TILES,
  NET_CONFIG,
  calcTileDistance,
  isWithinAoiRadius
} from '../../src/net/netConfig.js';
import { RemotePlayers, createRemotePlayersTracker } from '../../src/game/remotePlayers.js';
import { createCombatFxManager } from '../../src/gfx/combatFx.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { GameData } from '../../src/data/gameData.js';

function createMockCanvas(width = 1920, height = 1080) {
  const textCalls = [];
  const drawCalls = [];
  const fillCalls = [];
  const ctx = {
    canvas: null,
    imageSmoothingEnabled: true,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    clearRect: vi.fn(),
    fillRect: vi.fn((x, y, w, h) => {
      fillCalls.push({ x, y, w, h, fillStyle: ctx.fillStyle });
    }),
    drawImage: vi.fn((...args) => {
      drawCalls.push({ args });
    }),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn((text, x, y) => {
      textCalls.push({ text: String(text), x, y });
    }),
    strokeText: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
  };
  const canvas = {
    width,
    height,
    textCalls,
    drawCalls,
    fillCalls,
    ctx,
    getContext: vi.fn((mode) => (mode === '2d' ? ctx : null))
  };
  ctx.canvas = canvas;
  return canvas;
}

describe('[P9-3] 12타일 반경 AOI(관심 영역) 엔티티 및 렌더링·연출 컬링', () => {
  beforeEach(() => {
    RemotePlayers.clear();
  });

  afterEach(() => {
    RemotePlayers.clear();
    vi.restoreAllMocks();
  });

  it('1) 12타일 AOI 거리 판정 경계값: 12타일 이하는 활성, 12타일 초과(13타일 등)는 컬링 판정해야 한다', () => {
    expect(AOI_RADIUS_TILES).toBe(12);
    expect(NET_CONFIG.AOI_RADIUS_TILES).toBe(12);

    const origin = { x: 10, y: 10 };

    // 12타일 이하 활성 (0, 11.99, 정확히 12.0 축·대각선)
    expect(calcTileDistance(10, 10, 10, 10)).toBe(0);
    expect(isWithinAoiRadius(origin, { x: 10, y: 10 })).toBe(true);
    expect(isWithinAoiRadius(origin, { x: 21.99, y: 10 })).toBe(true);
    expect(calcTileDistance(10, 10, 22, 10)).toBe(12);
    expect(isWithinAoiRadius(origin, { x: 22, y: 10 })).toBe(true);
    // 7.2^2 + 9.6^2 = 51.84 + 92.16 = 144 => 정확히 12.0타일 대각선
    expect(calcTileDistance(10, 10, 17.2, 19.6)).toBeCloseTo(12, 6);
    expect(isWithinAoiRadius(origin, { x: 17.2, y: 19.6 })).toBe(true);

    // 12타일 초과 컬링 (12.01, 13.0, 대각선 12.04)
    expect(isWithinAoiRadius(origin, { x: 22.01, y: 10 })).toBe(false);
    expect(calcTileDistance(10, 10, 23, 10)).toBe(13);
    expect(isWithinAoiRadius(origin, { x: 23, y: 10 })).toBe(false);
    expect(calcTileDistance(10, 10, 19, 18)).toBeGreaterThan(12);
    expect(isWithinAoiRadius(origin, { x: 19, y: 18 })).toBe(false);

    // 잘못된 좌표 안전 차단
    expect(isWithinAoiRadius(origin, { x: NaN, y: 10 })).toBe(false);
    expect(isWithinAoiRadius(null, { x: 10, y: 10 })).toBe(false);
  });

  it('2) 20인 밀집 렌더링 컬링: 12타일 이내 10명만 스프라이트·이름표·체력바·애니메이션 갱신되고 13타일 이상 10명은 생략되며 로컬 플레이어·지형은 유지되어야 한다', () => {
    const canvas = createMockCanvas(2400, 1600);
    const hero = GameData.createNewCharacter('로컬기사', 'knight');
    hero.mapId = 'ash_forest';
    hero.x = 20;
    hero.y = 20;

    const state = {
      canvas,
      ctx: canvas.ctx,
      worldTime: 1.0,
      player: hero,
      derivedStats: { maxHp: 300, atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 0 },
      actorState: { pose: 'idle', animTimer: 0, facing: 1, hitFlashTimer: 0, targetMonster: null },
      monsters: [],
      particles: [],
      floatingTexts: [],
      groundEffects: [],
      activeTelegraphs: [],
      groundDrops: []
    };

    const renderer = createRendererDomain({ state, actions: {} });
    const camIso = renderer.worldToIso(hero.x, hero.y);
    state.camera.isoX = camIso.ix;
    state.camera.isoY = camIso.iy;

    RemotePlayers.setActiveMap('ash_forest');
    RemotePlayers.setAoiOrigin(hero, AOI_RADIUS_TILES, 1000);

    // 반경 12타일 이내 10명 (거리 1 ~ 12타일) + 반경 13타일 이상 10명 (거리 13 ~ 22타일)
    for (let i = 1; i <= 10; i += 1) {
      const dist = i === 10 ? 12 : i; // 마지막 1명은 정확히 경계값 12타일
      RemotePlayers.onMovePacket(
        {
          id: `near_${i}`,
          name: `근접동료${i}`,
          classId: 'knight',
          level: 15,
          map: 'ash_forest',
          x: hero.x + dist,
          y: hero.y,
          hp: 180,
          maxHp: 240,
          anim: 'walk'
        },
        'self_hero',
        1000
      );
    }
    for (let i = 1; i <= 10; i += 1) {
      const dist = 12 + i; // 13 ~ 22타일
      RemotePlayers.onMovePacket(
        {
          id: `far_${i}`,
          name: `원거리유저${i}`,
          classId: 'elf',
          level: 20,
          map: 'ash_forest',
          x: hero.x + dist,
          y: hero.y,
          hp: 200,
          maxHp: 200,
          anim: 'walk'
        },
        'self_hero',
        1000
      );
    }

    // 애니메이션 타이머 갱신: 12타일 이내 10명만 진행, 13타일 이상 10명은 스킵
    RemotePlayers.update(0.25, 1250, { origin: hero, radius: AOI_RADIUS_TILES });
    for (let i = 1; i <= 10; i += 1) {
      expect(RemotePlayers.getPeerMetadata(`near_${i}`).inAoi).toBe(true);
      expect(RemotePlayers.getPeerMetadata(`near_${i}`).animTimer).toBeCloseTo(0.25, 5);
      expect(RemotePlayers.getPeerMetadata(`far_${i}`).inAoi).toBe(false);
      expect(RemotePlayers.getPeerMetadata(`far_${i}`).animTimer).toBe(0);
    }

    const aoiStats = RemotePlayers.getAoiStats('ash_forest', hero, AOI_RADIUS_TILES);
    expect(aoiStats).toEqual({ active: 10, culled: 10, total: 20, radius: 12 });

    // 화면 밖 뷰포트 제한에 걸리지 않는 순수 프로젝터로 AOI 컬링 대상 수 검증
    const identityProjector = (x, y) => ({ sx: 500 + x * 4, sy: 500 + y * 4, ix: x, iy: y });
    const renderables = RemotePlayers.collectRenderables(
      'ash_forest',
      identityProjector,
      canvas.ctx,
      1250,
      { origin: hero, radius: AOI_RADIUS_TILES }
    );
    expect(renderables).toHaveLength(10);
    expect(renderables.map((r) => r.id).every((id) => id.startsWith('near_'))).toBe(true);

    // 실제 renderWorld 호출: 근접 유저 이름표와 로컬 플레이어·지형은 렌더링되고 원거리 유저 이름표는 0건
    const savedDoc = globalThis.document;
    globalThis.document = {
      hidden: false,
      createElement: () => createMockCanvas(576, 1440)
    };
    try {
      canvas.textCalls.length = 0;
      canvas.drawCalls.length = 0;
      renderer.renderWorld();

      const drawnTexts = canvas.textCalls.map((c) => c.text);
      expect(drawnTexts.some((t) => t.includes('로컬기사'))).toBe(true); // 로컬 플레이어 UI 유지
      expect(drawnTexts.some((t) => t.includes('근접동료1'))).toBe(true);
      expect(drawnTexts.some((t) => t.includes('원거리유저'))).toBe(false); // 13타일 이상 이름표·체력바 완전 생략
      expect(canvas.drawCalls.length).toBeGreaterThan(0); // 맵 지형·타일 정상 렌더링
    } finally {
      if (savedDoc === undefined) delete globalThis.document;
      else globalThis.document = savedDoc;
    }
  });

  it('3) 경계 이탈·재진입 동기화: 반경 밖 이탈 시 보간 정리·메타데이터 유지, 재진입 시 원거리 슬라이딩 없이 최신 타일 좌표로 즉시 스냅해야 한다', () => {
    const tracker = createRemotePlayersTracker();
    const canvas = createMockCanvas(1920, 1080);
    const projector = (x, y) => ({ sx: 400 + x * 10, sy: 300 + y * 10, ix: x, iy: y });
    const localOrigin = { x: 10, y: 10 };

    tracker.setActiveMap('ash_forest');
    tracker.setAoiOrigin(localOrigin, 12, 1000);

    // A. 반경 내(거리 8)에서 정상 이동·보간 중
    tracker.onMovePacket(
      { id: 'peer_1', name: '순찰자', map: 'ash_forest', x: 18, y: 10, anim: 'walk' },
      'self',
      1000
    );
    tracker.onMovePacket(
      { id: 'peer_1', name: '순찰자', map: 'ash_forest', x: 19, y: 10, anim: 'walk' },
      'self',
      1200
    );
    expect(tracker.getPeerMetadata('peer_1').inAoi).toBe(true);
    expect(tracker.collectRenderables('ash_forest', projector, canvas.ctx, 1220)).toHaveLength(1);

    // B. 12타일 밖(거리 13)으로 이탈 -> 즉시 렌더 숨김·보간 버퍼 삭제, 경량 논리 좌표만 유지
    tracker.onMovePacket(
      { id: 'peer_1', name: '순찰자', map: 'ash_forest', x: 23, y: 10, anim: 'walk' },
      'self',
      1400
    );
    expect(tracker.getPeerMetadata('peer_1')).toMatchObject({ x: 23, y: 10, inAoi: false });
    expect(tracker.getInterpSample('peer_1', 1420)).toBeNull();
    expect(tracker.collectRenderables('ash_forest', projector, canvas.ctx, 1420)).toHaveLength(0);

    // 반경 밖에서 여러 번 이동해도 보간 버퍼는 비어 있고 최신 논리 좌표만 갱신
    tracker.onMovePacket(
      { id: 'peer_1', name: '순찰자', map: 'ash_forest', x: 26, y: 14, anim: 'walk' },
      'self',
      1600
    );
    tracker.onMovePacket(
      { id: 'peer_1', name: '순찰자', map: 'ash_forest', x: 23, y: 12, anim: 'walk' },
      'self',
      1800
    );
    expect(tracker.getPeerMetadata('peer_1')).toMatchObject({ x: 23, y: 12, inAoi: false });
    expect(tracker.getInterpSample('peer_1', 1820)).toBeNull();

    // C. 12타일 안(21, 10 -> 거리 11)으로 재진입 -> 과거 (19, 10)이나 (23, 12)에서 슬라이딩하지 않고 즉시 (21, 10) 스냅!
    tracker.onMovePacket(
      { id: 'peer_1', name: '순찰자', map: 'ash_forest', x: 21, y: 10, anim: 'walk' },
      'self',
      2000
    );
    const snappedSample = tracker.getInterpSample('peer_1', 2000);
    expect(snappedSample).not.toBeNull();
    expect(snappedSample.x).toBe(21);
    expect(snappedSample.y).toBe(10);
    expect(snappedSample.snapped).toBe(true);

    const reenteredRenderables = tracker.collectRenderables('ash_forest', projector, canvas.ctx, 2000);
    expect(reenteredRenderables).toHaveLength(1);
    expect(reenteredRenderables[0].x).toBe(21);
    expect(reenteredRenderables[0].y).toBe(10);
    expect(reenteredRenderables[0].snapped).toBe(true);

    // 재진입 이후 반경 내 후속 이동은 다시 부드러운 선형 보간(snapped: false)으로 이어져야 함
    tracker.onMovePacket(
      { id: 'peer_1', name: '순찰자', map: 'ash_forest', x: 20, y: 10, anim: 'walk' },
      'self',
      2200
    );
    const smoothSample = tracker.getInterpSample('peer_1', 2220); // targetT=2100 -> 50% 지점 (20.5, 10)
    expect(smoothSample.x).toBeCloseTo(20.5, 5);
    expect(smoothSample.snapped).toBe(false);

    // D. 정지 중인 원격 유저(28, 10) 쪽으로 로컬 플레이어가 (10, 10) -> (17, 10)(거리 11) 접근 시 즉시 스냅 복원
    tracker.onMovePacket(
      { id: 'peer_static', name: '경계초병', map: 'ash_forest', x: 28, y: 10, anim: 'idle' },
      'self',
      2300
    );
    expect(tracker.getPeerMetadata('peer_static').inAoi).toBe(false);
    expect(tracker.getInterpSample('peer_static', 2300)).toBeNull();

    tracker.update(0.016, 2400, { origin: { x: 17, y: 10 }, radius: 12 });
    const staticReentry = tracker.getInterpSample('peer_static', 2400);
    expect(staticReentry).not.toBeNull();
    expect(staticReentry.x).toBe(28);
    expect(staticReentry.y).toBe(10);
    expect(staticReentry.snapped).toBe(true);

    // E. 채널 퇴장(removePeer) 시 논리 메타데이터 및 보간·렌더 객체 즉시 정리
    expect(tracker.removePeer('peer_1')).toBe(true);
    expect(tracker.getPeerMetadata('peer_1')).toBeNull();
    expect(tracker.getInterpSample('peer_1', 2450)).toBeNull();
  });

  it('4) 반경 외부 이펙트·플로팅 데미지 스킵: 12타일 밖 타격/스킬 이펙트·파티클·데미지 플로터 및 원격 FX 수신은 생성을 생략해야 한다', async () => {
    const origin = { x: 15, y: 15 };

    // A. combatFx 매니저 AOI 컬링 검증
    const fxMgr = createCombatFxManager({ aoiRadiusTiles: 12 });
    fxMgr.setAoiOrigin(origin, 12);

    // 13타일 밖 -> 생성 스킵(풀 슬롯 미소비)
    const farHit = fxMgr.spawnHitEffect({ type: 'skill', wx: 28, wy: 15 });
    const farParticles = fxMgr.spawnParticles({ wx: 28, wy: 15, kind: 'crit', count: 16 });
    const farFloater = fxMgr.spawnFloater({ wx: 28, wy: 15, text: '999!', style: 'crit' });

    expect(farHit.skipped).toBe(true);
    expect(farHit.culledByAoi).toBe(true);
    expect(farHit.slot).toBeNull();
    expect(farParticles.skipped).toBe(true);
    expect(farParticles.spawned).toBe(0);
    expect(farFloater.skipped).toBe(true);
    expect(farFloater.slot).toBeNull();
    expect(fxMgr.getStats().activeEffects).toBe(0);
    expect(fxMgr.getStats().activeParticles).toBe(0);
    expect(fxMgr.getStats().activeFloaters).toBe(0);
    expect(fxMgr.getStats().culledByAoiCount).toBe(3);

    // 정확히 12타일 경계 -> 정상 생성
    const edgeHit = fxMgr.spawnHitEffect({ type: 'crit', wx: 27, wy: 15 });
    const edgeParticles = fxMgr.spawnParticles({ wx: 27, wy: 15, kind: 'hit', count: 8 });
    const edgeFloater = fxMgr.spawnFloater({ wx: 27, wy: 15, text: '320!', style: 'crit' });

    expect(edgeHit.slot).not.toBeNull();
    expect(edgeParticles.spawned).toBe(8);
    expect(edgeFloater.slot).not.toBeNull();
    expect(fxMgr.getStats().activeEffects).toBe(1);
    expect(fxMgr.getStats().activeParticles).toBe(8);
    expect(fxMgr.getStats().activeFloaters).toBe(1);

    // 이미 생성된 이펙트라도 로컬 플레이어가 13타일 밖으로 이탈하면 렌더 드로우 생략
    const canvas = createMockCanvas(800, 600);
    const project = (wx, wy) => ({ sx: wx * 10, sy: wy * 10 });
    fxMgr.renderHitEffectsAndParticles(canvas.ctx, project, { aoiOrigin: { x: 0, y: 0 }, aoiRadius: 12 });
    fxMgr.renderDamageFloaters(canvas.ctx, project, { aoiOrigin: { x: 0, y: 0 }, aoiRadius: 12 });
    expect(canvas.fillCalls).toHaveLength(0);
    expect(canvas.textCalls).toHaveLength(0);

    // B. entities + loop 원격 FX 브로드캐스트 수신 시 12타일 AOI 컬링 검증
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
      player: { id: 'local_1', nickname: '로컬영웅', classId: 'knight', mapId: 'ash_forest', x: 15, y: 15 },
      session: { secretCode: '1234', nickname: '로컬영웅', pin: '1234' },
      net: { RealtimeClient: mockRt, PresenceManager: mockPr, ready: Promise.resolve() },
      callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
    };
    const actions = { log: () => {} };
    const ctx = { state, actions };
    const entities = Object.assign(actions, createEntitiesDomain(ctx));
    const loop = Object.assign(actions, createLoopDomain(ctx));

    await loop.connectMultiplayer();
    expect(typeof fxListener).toBe('function');

    // 직접 호출: 13타일 밖 플로팅 데미지 & 파티클 생성 스킵
    expect(entities.addFloatingText(28, 15, '-120', 'crit')).toBe(false);
    expect(entities.spawnBurstParticles(28, 15, '#fde047', 12)).toBe(false);
    expect(state.floatingTexts).toHaveLength(0);
    expect(state.particles).toHaveLength(0);

    // 원격 FX 브로드캐스트: 13타일 밖 스킵, 12타일 이내 정상 생성
    fxListener({ id: 'remote_far', map: 'ash_forest', x: 28, y: 15, color: '#fde047' });
    expect(state.particles).toHaveLength(0);

    fxListener({ id: 'remote_edge', map: 'ash_forest', x: 27, y: 15, color: '#fde047' });
    expect(state.particles).toHaveLength(12);

    // 로컬 플레이어 위치(거리 0) 플로팅 데미지 정상 생성
    expect(entities.addFloatingText(15, 15, '+150', 'heal')).toBe(true);
    expect(state.floatingTexts).toHaveLength(1);

    await loop.disconnectMultiplayer();
  });
});
