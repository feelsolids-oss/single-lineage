import { describe, it, expect, afterEach, vi } from 'vitest';
import { VALTRA_PALETTE_32, VALTRA_PALETTE_BY_KEY, isPaletteHex } from '../../src/ui/palette.js';
import {
  DEFAULT_MAX_FLOATERS,
  DEFAULT_MAX_PARTICLES,
  FLOATER_STYLE_SPECS,
  HIT_EFFECT_SPECS,
  HIT_EFFECT_TYPES,
  PARTICLE_PALETTE_PRESETS,
  clearCombatFxAtlasCache,
  computeCritBounceScale,
  computeHitVisualOffset,
  createCombatFxAtlas,
  createCombatFxManager,
  getOrBakeCombatFxAtlas,
  resolvePaletteFxColor
} from '../../src/gfx/combatFx.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createMonsterState } from '../../src/ai/monsterAI.js';
import { GameData } from '../../src/data/gameData.js';

function createRecordingCanvas(width = 800, height = 600) {
  const fillCalls = [];
  const drawCalls = [];
  const textCalls = [];
  const ops = [];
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
      const entry = { type: 'fillRect', x, y, w, h, fillStyle: ctx.fillStyle, smoothing: ctx.imageSmoothingEnabled };
      fillCalls.push(entry);
      ops.push(entry);
    }),
    drawImage: vi.fn((...args) => {
      const entry = { type: 'drawImage', args, smoothing: ctx.imageSmoothingEnabled, alpha: ctx.globalAlpha };
      drawCalls.push(entry);
      ops.push(entry);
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
    ellipse: vi.fn((x, y, rx, ry) => {
      ops.push({ type: 'ellipse', x, y, rx, ry, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle });
    }),
    arc: vi.fn(),
    fill: vi.fn(() => {
      ops.push({ type: 'fill', fillStyle: ctx.fillStyle });
    }),
    stroke: vi.fn(() => {
      ops.push({ type: 'stroke', strokeStyle: ctx.strokeStyle });
    }),
    fillText: vi.fn((text, x, y) => {
      const entry = { type: 'fillText', text: String(text), x, y, fillStyle: ctx.fillStyle, font: ctx.font };
      textCalls.push(entry);
      ops.push(entry);
    }),
    strokeText: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
  };
  const canvas = {
    width,
    height,
    fillCalls,
    drawCalls,
    textCalls,
    ops,
    ctx,
    getContext: vi.fn((mode) => (mode === '2d' ? ctx : null))
  };
  ctx.canvas = canvas;
  return canvas;
}

describe('[P6-4] 32색 타격 이펙트 아틀라스, 픽셀 파티클 풀 및 고가시성 데미지 플로터', () => {
  afterEach(() => {
    clearCombatFxAtlasCache();
    vi.restoreAllMocks();
  });

  it('1) 헤드리스 환경 초기화·폴백 무결성 및 오프스크린 결정론적 베이킹 일관성을 보장해야 한다', () => {
    const prevDoc = globalThis.document;
    const prevOffscreen = globalThis.OffscreenCanvas;
    delete globalThis.document;
    delete globalThis.OffscreenCanvas;

    try {
      clearCombatFxAtlasCache();
      const headlessAtlas = getOrBakeCombatFxAtlas();

      for (const type of HIT_EFFECT_TYPES) {
        expect(headlessAtlas.isBaked(type)).toBe(false);
        const meta = headlessAtlas.getFrameMetadata(type, 1, 'left');
        expect(meta.effectType).toBe(type);
        expect(meta.frameCount).toBe(HIT_EFFECT_SPECS[type].frames);
        expect(meta.sw).toBe(HIT_EFFECT_SPECS[type].frameWidth);
        expect(meta.sh).toBe(HIT_EFFECT_SPECS[type].frameHeight);
        expect(meta.flipX).toBe(true);
      }

      const targetCanvas = createRecordingCanvas(320, 240);
      for (const type of HIT_EFFECT_TYPES) {
        const res = headlessAtlas.drawHitEffectFrame(targetCanvas.ctx, type, 1, 120.4, 90.6);
        expect(res).toEqual({ drawnByAtlas: false, fallbackUsed: true });
      }
      expect(targetCanvas.fillCalls.length).toBeGreaterThan(0);
      for (const call of targetCanvas.fillCalls) {
        expect(Number.isInteger(call.x)).toBe(true);
        expect(Number.isInteger(call.y)).toBe(true);
        expect(isPaletteHex(call.fillStyle)).toBe(true);
      }
    } finally {
      if (prevDoc !== undefined) globalThis.document = prevDoc;
      if (prevOffscreen !== undefined) globalThis.OffscreenCanvas = prevOffscreen;
    }

    // 동일 입력 오프스크린 베이킹 결정론 검증 (2회 독립 베이킹 시 픽셀 출력 완전 일치)
    const bakedRunA = [];
    const bakedRunB = [];
    const atlasA = createCombatFxAtlas({
      createCanvas: (w, h) => {
        const c = createRecordingCanvas(w, h);
        bakedRunA.push(c);
        return c;
      }
    });
    const atlasB = createCombatFxAtlas({
      createCanvas: (w, h) => {
        const c = createRecordingCanvas(w, h);
        bakedRunB.push(c);
        return c;
      }
    });

    atlasA.bakeAll();
    atlasB.bakeAll();
    expect(bakedRunA).toHaveLength(HIT_EFFECT_TYPES.length);
    expect(bakedRunB).toHaveLength(HIT_EFFECT_TYPES.length);

    for (let i = 0; i < HIT_EFFECT_TYPES.length; i += 1) {
      expect(atlasA.isBaked(HIT_EFFECT_TYPES[i])).toBe(true);
      expect(bakedRunA[i].ctx.imageSmoothingEnabled).toBe(false);
      expect(bakedRunA[i].fillCalls).toEqual(bakedRunB[i].fillCalls);
      expect(bakedRunA[i].fillCalls.length).toBeGreaterThan(30);
    }
  });

  it('2) 4종 타격 이펙트(slash, pierce, crit, skill) 생성, dt 경과 프레임 진행 및 수명 만료 제거가 정확히 동작해야 한다', () => {
    expect(HIT_EFFECT_TYPES).toEqual(['slash', 'pierce', 'crit', 'skill']);
    expect(HIT_EFFECT_SPECS.slash.frames).toBe(4);
    expect(HIT_EFFECT_SPECS.pierce.frames).toBe(4);
    expect(HIT_EFFECT_SPECS.crit.frames).toBe(5);
    expect(HIT_EFFECT_SPECS.skill.frames).toBe(5);

    for (const type of HIT_EFFECT_TYPES) {
      const fxMgr = createCombatFxManager();
      const spec = HIT_EFFECT_SPECS[type];
      const { slot } = fxMgr.spawnHitEffect({ type, wx: 14, wy: 15 });

      expect(slot.active).toBe(true);
      expect(slot.frameIndex).toBe(0);

      for (let expectedFrame = 1; expectedFrame < spec.frames; expectedFrame += 1) {
        fxMgr.update(spec.frameDuration);
        expect(slot.active).toBe(true);
        expect(slot.frameIndex).toBe(expectedFrame);
      }

      // 마지막 프레임 구간 경과 후 수명 만료 시 자동 비활성화
      fxMgr.update(spec.frameDuration + 0.005);
      expect(slot.active).toBe(false);
      expect(fxMgr.getActiveHitEffects()).toHaveLength(0);
    }
  });

  it('3) 파티클(상한 64) 및 데미지 플로터(상한 24) 풀 초과 시 가장 오래된 슬롯을 재활용하고 배열 크기를 고정 유지해야 한다', () => {
    const fxMgr = createCombatFxManager({
      maxParticles: DEFAULT_MAX_PARTICLES,
      maxFloaters: DEFAULT_MAX_FLOATERS
    });

    expect(fxMgr.pools.particles).toHaveLength(64);
    expect(fxMgr.pools.floaters).toHaveLength(24);

    // A. 파티클 100개 연속 스폰 -> 풀 배열 길이 64 불변, 최신 64개만 유지
    fxMgr.spawnParticles({ wx: 10, wy: 10, kind: 'hit', count: 40 });
    const firstBatchMinSeq = Math.min(...fxMgr.getActiveParticles().map((p) => p.seq));
    fxMgr.spawnParticles({ wx: 10, wy: 10, kind: 'crit', count: 60 });

    const statsAfterParticles = fxMgr.getStats();
    expect(statsAfterParticles.particlePoolLength).toBe(64);
    expect(statsAfterParticles.activeParticles).toBe(64);
    expect(fxMgr.pools.particles).toHaveLength(64);

    const activeParticleSeqs = fxMgr.getActiveParticles().map((p) => p.seq);
    expect(Math.min(...activeParticleSeqs)).toBeGreaterThanOrEqual(firstBatchMinSeq + 36);

    // B. 동일 타점 연타 데미지 플로터 30개 연속 생성 -> 상한 24개 유지 + 초기 6개 재활용 + 연타 스태거 분산
    for (let i = 1; i <= 30; i += 1) {
      fxMgr.spawnFloater({
        wx: 18,
        wy: 18,
        text: `${i * 10}`,
        style: i % 5 === 0 ? 'crit' : 'normal'
      });
    }

    const statsAfterFloaters = fxMgr.getStats();
    expect(statsAfterFloaters.floaterPoolLength).toBe(24);
    expect(statsAfterFloaters.activeFloaters).toBe(24);
    expect(fxMgr.pools.floaters).toHaveLength(24);

    const activeTexts = fxMgr.getActiveFloaters().map((f) => f.text);
    expect(activeTexts).not.toContain('10');
    expect(activeTexts).not.toContain('60');
    expect(activeTexts).toContain('70');
    expect(activeTexts).toContain('300');

    // 연타 발생 시 인접 플로터들이 서로 다른 수평·수직 스태거 오프셋을 부여받는지 확인
    const firstFourCombos = fxMgr.getActiveFloaters().slice(0, 4);
    const uniqueStaggerPairs = new Set(firstFourCombos.map((f) => `${f.staggerX},${f.staggerY}`));
    expect(uniqueStaggerPairs.size).toBe(4);

    // 치명타 초기 팝업 스케일 강조 확인
    expect(computeCritBounceScale(0.08)).toBeGreaterThan(1.25);
    expect(computeCritBounceScale(0.8)).toBe(1);

    // 충분한 시간 경과 시 전체 파티클·플로터 만료 해제 및 풀 길이 불변 확인
    fxMgr.update(2.0);
    expect(fxMgr.getStats().activeParticles).toBe(0);
    expect(fxMgr.getStats().activeFloaters).toBe(0);
    expect(fxMgr.pools.particles).toHaveLength(64);
    expect(fxMgr.pools.floaters).toHaveLength(24);
  });

  it('4) 아틀라스·파티클·데미지 플로터에 사용된 모든 색상이 32색 팔레트(VALTRA_PALETTE_32) 규격을 엄수해야 한다', () => {
    const atlas = createCombatFxAtlas({
      createCanvas: (w, h) => createRecordingCanvas(w, h)
    });
    const compliance = atlas.validateAllPaletteCompliance();
    expect(compliance.valid).toBe(true);
    expect(compliance.checkedPixels).toBeGreaterThan(4000);

    for (const hex of compliance.usedColors) {
      expect(isPaletteHex(hex)).toBe(true);
      expect(VALTRA_PALETTE_32).toContain(hex);
    }

    // 플로터 5종 스타일(normal, crit, player_hit, miss, heal) 색상 및 1px 아웃라인 팔레트 검증
    for (const styleKey of ['normal', 'crit', 'player_hit', 'miss', 'heal']) {
      const spec = FLOATER_STYLE_SPECS[styleKey];
      expect(isPaletteHex(spec.fillColor)).toBe(true);
      expect(isPaletteHex(spec.accentColor)).toBe(true);
      expect(spec.outlineColor).toBe(VALTRA_PALETTE_BY_KEY.abyss_void);
    }

    // 파티클 프리셋 전체 팔레트 검증 및 외부 임의 색상 리매핑 검증
    for (const presetColors of Object.values(PARTICLE_PALETTE_PRESETS)) {
      for (const col of presetColors) {
        expect(isPaletteHex(col)).toBe(true);
      }
    }
    for (const sample of ['#ffffff', '#fde047', '#ef4444', '#4ade80', '#9ca3af', '#123456']) {
      expect(isPaletteHex(resolvePaletteFxColor(sample))).toBe(true);
    }

    // 실제 캔버스 드로우 시 파티클·플로터 fillStyle 전수 검사 및 정수 좌표 스냅 확인
    const fxMgr = createCombatFxManager();
    fxMgr.spawnHitEffect({ type: 'crit', wx: 12, wy: 12 });
    fxMgr.spawnParticles({ wx: 12, wy: 12, kind: 'death', count: 14 });
    fxMgr.spawnFloater({ wx: 12, wy: 12, text: '148', style: 'normal' });
    fxMgr.spawnFloater({ wx: 12, wy: 12, text: '392!', style: 'crit' });
    fxMgr.spawnFloater({ wx: 12, wy: 12, text: '-45', style: 'player_hit' });
    fxMgr.spawnFloater({ wx: 12, wy: 12, text: 'MISS', style: 'miss' });
    fxMgr.spawnFloater({ wx: 12, wy: 12, text: '+85', style: 'heal' });

    const renderCanvas = createRecordingCanvas(640, 480);
    atlas.bakeAll();
    const project = (wx, wy) => ({ sx: wx * 24.3, sy: wy * 18.7 });
    fxMgr.renderHitEffectsAndParticles(renderCanvas.ctx, project, { atlas });
    fxMgr.renderDamageFloaters(renderCanvas.ctx, project);

    expect(renderCanvas.ctx.imageSmoothingEnabled).toBe(false);
    expect(renderCanvas.textCalls.length).toBe(5 * 9); // 각 플로터당 8방향 1px 아웃라인 + 본문 1회

    for (const fc of renderCanvas.fillCalls) {
      expect(isPaletteHex(fc.fillStyle)).toBe(true);
      expect(Number.isInteger(fc.x)).toBe(true);
      expect(Number.isInteger(fc.y)).toBe(true);
    }
    for (const tc of renderCanvas.textCalls) {
      expect(isPaletteHex(tc.fillStyle)).toBe(true);
      expect(Number.isInteger(tc.x)).toBe(true);
      expect(Number.isInteger(tc.y)).toBe(true);
    }
  });

  it('5) renderer.renderWorld 연동 시 논리 좌표 불변 히트 흔들림과 6단 레이어 순서 및 무보간 정수 스냅을 유지해야 한다', () => {
    const mainCanvas = createRecordingCanvas(800, 600);
    const hero = GameData.createNewCharacter('연출검증기사', 'knight');
    hero.mapId = 'ash_forest';
    hero.x = 16.25;
    hero.y = 16.75;

    const orcDef = GameData.MONSTERS.orc_warrior;
    const mob = createMonsterState(orcDef, { x: 17.1, y: 16.8 }, 'mob_fx_1');
    mob.hp = Math.max(1, mob.maxHp - 30);
    mob.hitFlashTimer = 0.1;

    const hitOffset = computeHitVisualOffset(0.1, { duration: 0.11, seed: 3 });
    expect(hitOffset.active).toBe(true);
    expect(Math.abs(hitOffset.offsetX)).toBeGreaterThan(0);
    expect(Number.isInteger(hitOffset.offsetX)).toBe(true);

    const state = {
      canvas: mainCanvas,
      ctx: mainCanvas.ctx,
      worldTime: 1.2,
      player: hero,
      derivedStats: { maxHp: 240, atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 0 },
      actorState: { pose: 'attack', animTimer: 0.1, facing: 1, hitFlashTimer: 0.09, targetMonster: mob },
      monsters: [mob],
      particles: [
        { wx: mob.x, wy: mob.y, ox: 3.4, oy: -22.6, vx: 12, vy: -18, color: '#fde047', size: 3, age: 0.05, life: 0.4 }
      ],
      floatingTexts: [
        { wx: mob.x, wy: mob.y, text: '215!', style: 'crit', age: 0.06, life: 1.05, driftX: 4 }
      ],
      groundEffects: [],
      activeTelegraphs: [],
      groundDrops: []
    };

    const savedDoc = globalThis.document;
    globalThis.document = {
      hidden: false,
      createElement: () => createRecordingCanvas(576, 1440)
    };

    try {
      const renderer = createRendererDomain({ state, actions: {} });
      const camIso = renderer.worldToIso(hero.x, hero.y);
      state.camera.isoX = camIso.ix;
      state.camera.isoY = camIso.iy;
      renderer.ensureDisplayReady();

      mainCanvas.ops.length = 0;
      renderer.renderWorld();

      // 피격 흔들림 적용 후에도 실제 논리 월드 좌표는 절대 변경되지 않아야 함
      expect(hero.x).toBe(16.25);
      expect(hero.y).toBe(16.75);
      expect(mob.x).toBe(17.1);
      expect(mob.y).toBe(16.8);
      expect(mainCanvas.ctx.imageSmoothingEnabled).toBe(false);

      // 레이어 순서 검증:
      // [1. 바닥 타일] -> [2. 엔티티 그림자] -> [3. 엔티티+히트플래시] -> [4. 타격 이펙트(40x40->80x80) & 파티클] -> [5. 데미지 플로터] -> [6. 상단 HUD 이름표]
      const tileIdx = mainCanvas.ops.findIndex(
        (op) => op.type === 'drawImage' && op.args.length === 5 && op.args[3] === 84 && op.args[4] === 42
      );
      const monsterSpriteIdx = mainCanvas.ops.findIndex(
        (op) => op.type === 'drawImage' && op.args.length === 9 && op.args[3] === 48 && op.args[4] === 64
      );
      let entityShadowIdx = -1;
      for (let i = monsterSpriteIdx - 1; i >= 0; i -= 1) {
        if (mainCanvas.ops[i].type === 'ellipse' && mainCanvas.ops[i].rx === 18) {
          entityShadowIdx = i;
          break;
        }
      }
      const critFxDrawIdx = mainCanvas.ops.findIndex(
        (op) =>
          op.type === 'drawImage' &&
          op.args.length === 9 &&
          op.args[3] === 40 &&
          op.args[4] === 40 &&
          op.args[7] === 80 &&
          op.args[8] === 80
      );
      const floaterTextIdx = mainCanvas.ops.findIndex(
        (op) => op.type === 'fillText' && op.text.includes('215!')
      );
      const hudNameIdx = mainCanvas.ops.findIndex(
        (op) => op.type === 'fillText' && op.text.includes('연출검증기사')
      );

      expect(tileIdx).toBeGreaterThanOrEqual(0);
      expect(entityShadowIdx).toBeGreaterThan(tileIdx);
      expect(monsterSpriteIdx).toBeGreaterThan(entityShadowIdx);
      expect(critFxDrawIdx).toBeGreaterThan(monsterSpriteIdx);
      expect(floaterTextIdx).toBeGreaterThan(critFxDrawIdx);
      expect(hudNameIdx).toBeGreaterThan(floaterTextIdx);
    } finally {
      if (savedDoc === undefined) delete globalThis.document;
      else globalThis.document = savedDoc;
    }
  });
});
