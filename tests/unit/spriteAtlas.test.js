import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  TRANSPARENT_INDEX,
  VALTRA_PALETTE_32,
  VALTRA_PALETTE_BY_KEY,
  VALTRA_PALETTE_ENTRIES,
  VALTRA_PALETTE_GROUPS,
  VALTRA_PALETTE_INDEX,
  ANIMATION_STATES,
  SPRITE_STANDARDS,
  getPaletteColor,
  getPaletteIndex,
  isPaletteHex
} from '../../src/ui/palette.js';
import {
  SpriteAtlas,
  CHARACTER_SPRITE_IDS,
  CHARACTER_SPRITE_META,
  CLASS_SPRITE_DEFS,
  PILOT_DROP_SPRITE_DEFS,
  PILOT_DROP_SPRITE_IDS,
  PLAYER_CLASS_IDS,
  POLYMORPH_ARCHETYPE_ID,
  POLYMORPH_SPRITE_ID,
  createSpriteAtlasRegistry,
  registerClassSprites,
  resolveCharacterSheetId,
  resolveCharacterSpriteState,
  resolveDropAtlasSpriteId,
  validatePaletteCompliance
} from '../../src/ui/spriteAtlas.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { RemotePlayers } from '../../src/game/remotePlayers.js';
import { GameData } from '../../src/data/gameData.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';

function createMock2DCanvas(width = 32, height = 32) {
  const fillCalls = [];
  const drawCalls = [];
  const transforms = [];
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
      drawCalls.push({ args, smoothing: ctx.imageSmoothingEnabled });
    }),
    save: vi.fn(() => transforms.push('save')),
    restore: vi.fn(() => transforms.push('restore')),
    translate: vi.fn((x, y) => transforms.push(['translate', x, y])),
    scale: vi.fn((sx, sy) => transforms.push(['scale', sx, sy])),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
  };
  const canvas = {
    width,
    height,
    fillCalls,
    drawCalls,
    transforms,
    ctx,
    getContext: vi.fn((mode) => (mode === '2d' ? ctx : null))
  };
  ctx.canvas = canvas;
  return canvas;
}

describe('[P6-1] 16비트 다크 판타지 32색 고정 팔레트 및 픽셀 스프라이트 아틀라스 파이프라인', () => {
  afterEach(async () => {
    SpriteAtlas.clearBakedSurfaces();
    await PowerSaveManager.exitPowerSave();
    vi.restoreAllMocks();
  });

  it('1) VALTRA_PALETTE_32는 정확히 고유한 32개 유효 6자리 HEX 색상과 5대 톤 그룹·0~32 인덱스로 구성되어야 한다', () => {
    expect(TRANSPARENT_INDEX).toBe(0);
    expect(Object.isFrozen(VALTRA_PALETTE_32)).toBe(true);
    expect(VALTRA_PALETTE_32).toHaveLength(32);
    expect(VALTRA_PALETTE_ENTRIES).toHaveLength(32);
    expect(VALTRA_PALETTE_INDEX).toHaveLength(33);
    expect(VALTRA_PALETTE_INDEX[0]).toBeNull();

    const uniqueHex = new Set();
    for (let i = 0; i < VALTRA_PALETTE_32.length; i += 1) {
      const hex = VALTRA_PALETTE_32[i];
      expect(hex).toMatch(/^#[0-9a-f]{6}$/);
      uniqueHex.add(hex.toLowerCase());
      expect(VALTRA_PALETTE_INDEX[i + 1]).toBe(hex);
      expect(getPaletteColor(i + 1)).toBe(hex);
      expect(getPaletteIndex(hex.toUpperCase())).toBe(i + 1);
      expect(isPaletteHex(hex)).toBe(true);
    }
    expect(uniqueHex.size).toBe(32);
    expect(getPaletteColor(0)).toBeNull();
    expect(getPaletteIndex('transparent')).toBe(0);
    expect(getPaletteIndex('#ff00ff')).toBe(-1);
    expect(isPaletteHex('#ff00ff')).toBe(false);

    // 5대 톤 그룹 색상 수(4 + 8 + 6 + 4 + 10 = 32) 및 아트 디렉션 규격 검증
    const expectedCounts = {
      abyss_shadow: 4,
      nature_terrain: 8,
      metallic_leather: 6,
      skin_cloth: 4,
      arcane_highlight: 10
    };
    let sum = 0;
    for (const [groupId, count] of Object.entries(expectedCounts)) {
      expect(VALTRA_PALETTE_GROUPS[groupId].count).toBe(count);
      const actual = VALTRA_PALETTE_ENTRIES.filter((e) => e.group === groupId).length;
      expect(actual).toBe(count);
      sum += actual;
    }
    expect(sum).toBe(32);

    // 표준 애니메이션 상태 및 발밑 중앙 앵커 규격 확인
    expect(ANIMATION_STATES).toEqual(['idle', 'walk', 'attack', 'hurt', 'cast']);
    expect(SPRITE_STANDARDS.logicalTileGrid).toEqual({ width: 32, height: 32 });
    expect(SPRITE_STANDARDS.actorFrame.width).toBe(32);
    expect(SPRITE_STANDARDS.bossFrame).toMatchObject({ width: 64, height: 64 });
    expect(SPRITE_STANDARDS.anchorPolicy).toBe('bottom-center');
  });

  it('2) 스프라이트 시트 등록 후 상태(idle/walk/attack/hurt/cast)·프레임 인덱스·방향(좌우 반전 및 전용 행)·앵커 좌표를 O(1)로 정확히 조회해야 한다', () => {
    const registry = createSpriteAtlasRegistry();

    const makeSolidGrid = (w, h, paletteIdx) =>
      Array.from({ length: h }, () => Array.from({ length: w }, () => paletteIdx));

    const regInfo = registry.registerSpriteSheet('test_knight_32', {
      frameWidth: 32,
      frameHeight: 32,
      anchorX: 14, // 비대칭 앵커로 좌우 반전 시 32 - 14 = 18 미러링까지 정밀 검증
      anchorY: 32,
      scale: 2,
      states: {
        idle: [makeSolidGrid(32, 32, 1), makeSolidGrid(32, 32, 2)],
        walk: {
          right: [
            makeSolidGrid(32, 32, 16),
            makeSolidGrid(32, 32, 17),
            makeSolidGrid(32, 32, 18),
            makeSolidGrid(32, 32, 17)
          ],
          down: [
            makeSolidGrid(32, 32, 19),
            makeSolidGrid(32, 32, 20),
            makeSolidGrid(32, 32, 21),
            makeSolidGrid(32, 32, 20)
          ]
        },
        attack: [
          makeSolidGrid(32, 32, 24),
          makeSolidGrid(32, 32, 25),
          makeSolidGrid(32, 32, 26)
        ],
        hurt: [makeSolidGrid(32, 32, 23)],
        cast: [makeSolidGrid(32, 32, 30), makeSolidGrid(32, 32, 31)]
      }
    });

    // 6개 스트립(idle, walk.right, walk.down, attack, hurt, cast) * 32px = 192px 높이, 최대 4프레임 * 32px = 128px 너비
    expect(regInfo.sheetWidth).toBe(128);
    expect(regInfo.sheetHeight).toBe(192);

    const idleF1 = registry.getSpriteFrame('test_knight_32', 'idle', 1, 'right');
    expect(idleF1).toMatchObject({
      sx: 32,
      sy: 0,
      sw: 32,
      sh: 32,
      anchorX: 14,
      anchorY: 32,
      flipX: false,
      direction: 'right'
    });

    // walk 상태 우측 프레임 래핑(frameIndex 6 -> 6 % 4 = 2) 및 좌측(-1) 자동 플립 검증
    const walkRightWrap = registry.getSpriteFrame('test_knight_32', 'walk', 6, 1);
    expect(walkRightWrap).toMatchObject({
      sx: 64,
      sy: 32,
      sw: 32,
      sh: 32,
      frameIndex: 2,
      flipX: false,
      anchorX: 14
    });

    const walkLeftFlip = registry.getSpriteFrame('test_knight_32', 'walk', 2, -1);
    expect(walkLeftFlip).toMatchObject({
      sx: 64,
      sy: 32,
      sw: 32,
      sh: 32,
      direction: 'left',
      flipX: true,
      anchorX: 18 // 32 - 14
    });

    // 전용 방향 행(walk.down)은 별도 행(sy=64)에서 플립 없이 조회되어야 함
    const walkDown = registry.getSpriteFrame('test_knight_32', 'walk', 3, 'down');
    expect(walkDown).toMatchObject({
      sx: 96,
      sy: 64,
      sw: 32,
      sh: 32,
      direction: 'down',
      flipX: false,
      anchorX: 14
    });

    // attack, hurt, cast 행 좌표 및 미정의 상태 요청 시 idle 폴백 확인
    expect(registry.getSpriteFrame('test_knight_32', 'attack', 2, 'right')).toMatchObject({
      sx: 64,
      sy: 96
    });
    expect(registry.getSpriteFrame('test_knight_32', 'hurt', 0, 'right')).toMatchObject({
      sx: 0,
      sy: 128
    });
    expect(registry.getSpriteFrame('test_knight_32', 'cast', -1, 'right')).toMatchObject({
      sx: 32,
      sy: 160,
      frameIndex: 1
    });
    const unknownStateFallback = registry.getSpriteFrame('test_knight_32', 'dance', 0, 'right');
    expect(unknownStateFallback.state).toBe('idle');
    expect(unknownStateFallback.requestedState).toBe('dance');
  });

  it('3) validatePaletteCompliance는 비허용 팔레트 인덱스·임의 HEX·미매핑 글리프를 정확히 검출하고 등록을 차단해야 한다', () => {
    // 1) 범위 초과 숫자 인덱스(33, -1) 검출
    const badMatrix = [
      [0, 1, 28, 32],
      [2, 33, -1, 0]
    ];
    const matrixRes = validatePaletteCompliance(badMatrix);
    expect(matrixRes.valid).toBe(false);
    expect(matrixRes.violations).toHaveLength(2);
    expect(matrixRes.violations[0]).toMatchObject({ x: 1, y: 1, value: 33 });
    expect(matrixRes.violations[1]).toMatchObject({ x: 2, y: 1, value: -1 });

    // 2) VALTRA_PALETTE_32에 없는 임의 HEX 색상('#ff00ff') 검출
    const badHexGrid = [[VALTRA_PALETTE_BY_KEY.gold_legend, '#ff00ff']];
    const hexRes = validatePaletteCompliance(badHexGrid);
    expect(hexRes.valid).toBe(false);
    expect(hexRes.violations[0]).toMatchObject({ x: 1, y: 0, value: '#ff00ff' });

    // 3) 미정의 글리프('Z', '?') 검출
    const badGlyphRes = validatePaletteCompliance(['..1S..', '..Z?..']);
    expect(badGlyphRes.valid).toBe(false);
    expect(badGlyphRes.violations).toHaveLength(2);

    // 4) strictPalette 기본 활성화 시 비준수 시트 등록 즉시 차단
    const registry = createSpriteAtlasRegistry();
    expect(() =>
      registry.registerSpriteSheet('illegal_sheet', {
        frameWidth: 2,
        frameHeight: 2,
        states: {
          idle: [[[0, 99], [1, 2]]]
        }
      })
    ).toThrow(/Palette compliance failed/);
    expect(registry.hasSpriteSheet('illegal_sheet')).toBe(false);
  });

  it('4) 오프스크린 1회 프리베이킹 캐싱·픽셀 무보간·정수 스냅과 헤드리스/미등록 에셋/외부 이미지 로더 폴백이 안전하게 동작해야 한다', async () => {
    // A. 오프스크린 캔버스 베이킹 캐싱(부팅 1회) 및 서브픽셀 좌표 정수 스냅 검증
    const createdSurfaces = [];
    const bakedRegistry = createSpriteAtlasRegistry({
      createCanvas: (w, h) => {
        const c = createMock2DCanvas(w, h);
        createdSurfaces.push(c);
        return c;
      }
    });

    bakedRegistry.registerSpriteSheet('mini_gem', {
      frameWidth: 4,
      frameHeight: 4,
      anchorX: 2,
      anchorY: 4,
      scale: 2,
      glyphMap: { '.': 0, K: 'abyss_void', G: 'gold_legend' },
      states: {
        idle: [
          ['.KK.', 'KGGK', 'KGGK', '.KK.']
        ]
      }
    });

    const targetCanvas = createMock2DCanvas(320, 240);
    // 다중 프레임 연속 드로잉 시 오프스크린 베이킹은 최초 1회만 수행되어야 함
    expect(
      bakedRegistry.drawSpriteFrame(targetCanvas.ctx, 'mini_gem', 'idle', 0, 100.6, 150.4)
    ).toBe(true);
    expect(
      bakedRegistry.drawSpriteFrame(targetCanvas.ctx, 'mini_gem', 'idle', 0, 120.2, 160.8, {
        direction: 'left'
      })
    ).toBe(true);

    expect(createdSurfaces).toHaveLength(1);
    expect(bakedRegistry.getSheetStats('mini_gem').bakeCount).toBe(1);
    expect(targetCanvas.ctx.imageSmoothingEnabled).toBe(false);
    expect(targetCanvas.drawCalls).toHaveLength(2);
    // dx=100.6 -> snap 101, anchorX=2*2=4 -> destX = 97; dy=150.4 -> snap 150, anchorY=4*2=8 -> destY = 142; dw=8, dh=8
    expect(targetCanvas.drawCalls[0].args.slice(1)).toEqual([0, 0, 4, 4, 97, 142, 8, 8]);
    expect(targetCanvas.drawCalls[0].smoothing).toBe(false);

    // 미등록 에셋 조회·드로잉 시 예외 없이 null / false 반환
    expect(bakedRegistry.getSpriteFrame('missing_id', 'idle', 0)).toBeNull();
    expect(bakedRegistry.drawSpriteFrame(targetCanvas.ctx, 'missing_id', 'idle', 0, 10, 10)).toBe(false);

    // B. 캔버스 2D 컨텍스트가 없는 헤드리스 환경(getContext('2d') -> null) 안전 폴백 검증
    const headlessRegistry = createSpriteAtlasRegistry({
      createCanvas: () => ({ width: 16, height: 16, getContext: () => null })
    });
    headlessRegistry.registerSpriteSheet('headless_icon', PILOT_DROP_SPRITE_DEFS.drop_gold_pile);
    const frameInHeadless = headlessRegistry.getSpriteFrame('headless_icon', 'idle', 0);
    expect(frameInHeadless).toMatchObject({ sx: 0, sy: 0, sw: 16, sh: 16, baked: false });
    expect(
      headlessRegistry.drawSpriteFrame(targetCanvas.ctx, 'headless_icon', 'idle', 0, 50, 50)
    ).toBe(false);

    // C. 외부 이미지 아틀라스 로더 성공 및 로드 실패 폴백 검증
    class FakeImageSuccess {
      constructor() {
        this.width = 64;
        this.height = 32;
        this.complete = true;
      }
      set src(val) {
        this._src = val;
        if (this.onload) this.onload();
      }
    }
    class FakeImageFail {
      set src(_val) {
        if (this.onerror) this.onerror(new Error('404'));
      }
    }
    const okLoad = await bakedRegistry.loadExternalImageAtlas(
      'ext_tiles',
      '/sprites/tiles.png',
      { frameWidth: 32, frameHeight: 32, columns: 2, states: { idle: { row: 0, frames: 2 } } },
      { Image: FakeImageSuccess }
    );
    expect(okLoad.ok).toBe(true);
    expect(bakedRegistry.getSpriteFrame('ext_tiles', 'idle', 1)).toMatchObject({
      sx: 32,
      sy: 0,
      sw: 32,
      sh: 32,
      baked: true
    });

    const failLoad = await bakedRegistry.loadExternalImageAtlas(
      'broken_tiles',
      '/sprites/404.png',
      { frameWidth: 32, frameHeight: 32 },
      { Image: FakeImageFail }
    );
    expect(failLoad).toMatchObject({ ok: false, reason: 'IMAGE_LOAD_FAILED' });
    expect(bakedRegistry.drawSpriteFrame(targetCanvas.ctx, 'broken_tiles', 'idle', 0, 0, 0)).toBe(
      false
    );
  });

  it('5) 파일럿 드롭 아이템 픽셀 스프라이트 12종 전수가 VALTRA_PALETTE_32 규격을 준수하고 renderer.js 필드 드롭·폴백·절전모드와 정합해야 한다', async () => {
    expect(PILOT_DROP_SPRITE_IDS.length).toBeGreaterThanOrEqual(12);

    for (const spriteId of PILOT_DROP_SPRITE_IDS) {
      expect(SpriteAtlas.hasSpriteSheet(spriteId)).toBe(true);
      const report = SpriteAtlas.validatePaletteCompliance(spriteId);
      expect(report.valid).toBe(true);
      expect(report.violations).toHaveLength(0);
      expect(report.checkedPixels).toBe(16 * 16 * 2); // 16x16 x 2 idle shimmer frames
      expect(report.usedIndices.length).toBeGreaterThanOrEqual(3);
      for (const idx of report.usedIndices) {
        expect(idx).toBeGreaterThanOrEqual(1);
        expect(idx).toBeLessThanOrEqual(32);
      }
      const f0 = SpriteAtlas.getSpriteFrame(spriteId, 'idle', 0);
      const f1 = SpriteAtlas.getSpriteFrame(spriteId, 'idle', 1);
      expect(f0).toMatchObject({ sx: 0, sy: 0, sw: 16, sh: 16, anchorX: 8, anchorY: 14 });
      expect(f1).toMatchObject({ sx: 16, sy: 0, sw: 16, sh: 16, anchorX: 8, anchorY: 14 });
    }

    // 드롭 유형·등급별 아틀라스 ID 매핑 정합성 검증
    expect(resolveDropAtlasSpriteId({ kind: 'gold', iconType: 'gold', rarity: 'common' })).toBe('drop_gold_pile');
    expect(resolveDropAtlasSpriteId({ kind: 'consumable', iconType: 'potion_red', rarity: 'common' })).toBe('drop_potion_red');
    expect(resolveDropAtlasSpriteId({ kind: 'consumable', iconType: 'potion_orange', rarity: 'rare' })).toBe('drop_potion_orange');
    expect(resolveDropAtlasSpriteId({ kind: 'consumable', iconType: 'potion_green', rarity: 'common' })).toBe('drop_potion_green');
    expect(resolveDropAtlasSpriteId({ kind: 'consumable', iconType: 'scroll_return', rarity: 'common' })).toBe('drop_scroll_common');
    expect(resolveDropAtlasSpriteId({ kind: 'consumable', iconType: 'scroll_blessed', rarity: 'hero' })).toBe('drop_scroll_enchant');
    expect(resolveDropAtlasSpriteId({ kind: 'material', iconType: 'sword_blue', rarity: 'rare' })).toBe('drop_relic_bone');
    expect(resolveDropAtlasSpriteId({ kind: 'equip', iconType: 'sword_iron', rarity: 'common' })).toBe('drop_chest_common');
    expect(resolveDropAtlasSpriteId({ kind: 'equip', iconType: 'sword_iron', rarity: 'uncommon' })).toBe('drop_chest_uncommon');
    expect(resolveDropAtlasSpriteId({ kind: 'equip', iconType: 'sword_blue', rarity: 'rare' })).toBe('drop_chest_rare');
    expect(resolveDropAtlasSpriteId({ kind: 'equip', iconType: 'sword_gold', rarity: 'hero' })).toBe('drop_chest_hero');
    expect(resolveDropAtlasSpriteId({ kind: 'equip', iconType: 'sword_legend', rarity: 'legend' })).toBe('drop_chest_legend');
    expect(resolveDropAtlasSpriteId({ atlasSpriteId: 'unregistered_loot_id', kind: 'equip' })).toBeNull();

    // renderer.js 실제 월드 드롭 렌더링 연동 (오프스크린 아틀라스 경유 vs 미등록 폴백 vs 절전모드 스킵)
    const mainCanvas = createMock2DCanvas(800, 600);
    const hero = GameData.createNewCharacter('아틀라스검증', 'knight');
    hero.mapId = 'ash_forest';
    hero.x = 16;
    hero.y = 16;

    const state = {
      canvas: mainCanvas,
      ctx: mainCanvas.ctx,
      worldTime: 1.2,
      player: hero,
      derivedStats: { atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 0 },
      actorState: { pose: 'idle', animTimer: 0, facing: 1, hitFlashTimer: 0 },
      monsters: [],
      groundEffects: [],
      activeTelegraphs: [
        { shape: 'circle', x: 16.5, y: 16.5, radius: 2.2, progress: 0.85 }
      ],
      groundDrops: [
        { kind: 'gold', name: '250 크로니아', iconType: 'gold', rarity: 'common', x: 16.1, y: 16.0, age: 0.2 },
        { kind: 'equip', name: '심판의 대검', iconType: 'sword_legend', rarity: 'legend', x: 16.3, y: 16.2, age: 0.4 },
        { atlasSpriteId: 'unregistered_custom', kind: 'equip', name: '미등록 유물', iconType: 'sword_iron', rarity: 'rare', x: 15.8, y: 16.1, age: 0.1 }
      ]
    };
    const renderer = createRendererDomain({ state, actions: {} });
    const targetIso = renderer.worldToIso(hero.x, hero.y);
    state.camera = {
      isoX: targetIso.ix,
      isoY: targetIso.iy,
      shakeTime: 0,
      shakeDuration: 0,
      shakeIntensity: 0,
      offsetX: 0,
      offsetY: 0,
      centerOffsetY: 0,
      zoom: 1,
      flashColor: null,
      flashAlpha: 0
    };

    const prevDoc = globalThis.document;
    globalThis.document = {
      hidden: false,
      createElement: () => createMock2DCanvas(64, 64)
    };
    try {
      renderer.ensureDisplayReady();
      expect(SpriteAtlas.getSheetStats('drop_gold_pile').baked).toBe(true);
      expect(SpriteAtlas.getSheetStats('drop_chest_legend').baked).toBe(true);

      renderer.renderWorld();
      expect(mainCanvas.ctx.imageSmoothingEnabled).toBe(false);

      // 오프스크린 16x16 소스 프레임에서 32x32 정수 크기로 아틀라스 드로잉이 호출되었는지 확인
      const atlasDrawHits = mainCanvas.drawCalls.filter(
        (call) => call.args.length === 9 && call.args[3] === 16 && call.args[4] === 16
      );
      expect(atlasDrawHits).toHaveLength(2); // drop_gold_pile + drop_chest_legend
      for (const hit of atlasDrawHits) {
        expect(hit.smoothing).toBe(false);
        const [, , , , , dx, dy, dw, dh] = hit.args;
        expect(Number.isInteger(dx)).toBe(true);
        expect(Number.isInteger(dy)).toBe(true);
        expect(dw).toBe(32);
        expect(dh).toBe(32);
      }

      // 미등록 atlasSpriteId 항목은 26x26 SpriteBank 절차적 아이콘으로 안전 폴백되었는지 확인
      const fallbackHits = mainCanvas.drawCalls.filter(
        (call) => call.args.length === 5 && call.args[3] === 26 && call.args[4] === 26
      );
      expect(fallbackHits).toHaveLength(1);

      // 블랙 절전 모드 활성화 시 캔버스 렌더링 전체 생략 유지 검증
      const prevDrawCount = mainCanvas.drawCalls.length;
      await PowerSaveManager.enterPowerSave(1000);
      renderer.renderWorld();
      expect(mainCanvas.drawCalls.length).toBe(prevDrawCount);
    } finally {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    }

    // D. 완전 헤드리스(document 미정의) 상태에서도 drawAtlasSprite가 예외 없이 false를 반환하는지 검증
    await PowerSaveManager.exitPowerSave();
    expect(renderer.drawAtlasSprite('drop_gold_pile', 'idle', 0, 100, 100)).toBe(false);
  });
});

describe('[P6-2] 4직업 캐릭터 및 변신(심연의 집행자) 16비트 픽셀 스프라이트 아틀라스·애니메이션', () => {
  afterEach(async () => {
    SpriteAtlas.clearBakedSurfaces();
    RemotePlayers.clear();
    await PowerSaveManager.exitPowerSave();
    vi.restoreAllMocks();
  });

  it('1) 4직업(knight, elf, wizard, dark) 및 변신(polymorph) 시트가 레지스트리에 정상 등록되고 필수 애니메이션 프레임 규격을 충족해야 한다', () => {
    expect(PLAYER_CLASS_IDS).toEqual(['knight', 'elf', 'wizard', 'dark']);
    expect(POLYMORPH_SPRITE_ID).toBe('polymorph');
    expect(POLYMORPH_ARCHETYPE_ID).toBe('valtra_archon');
    expect(CHARACTER_SPRITE_IDS).toEqual(['knight', 'elf', 'wizard', 'dark', 'polymorph']);

    const isolatedRegistry = createSpriteAtlasRegistry();
    expect(registerClassSprites(isolatedRegistry)).toEqual(CHARACTER_SPRITE_IDS);

    for (const sheetId of CHARACTER_SPRITE_IDS) {
      expect(SpriteAtlas.hasSpriteSheet(sheetId)).toBe(true);
      expect(isolatedRegistry.hasSpriteSheet(sheetId)).toBe(true);

      const meta = CHARACTER_SPRITE_META[sheetId];
      const stats = SpriteAtlas.getSheetStats(sheetId);
      expect(stats.frameWidth).toBe(meta.frameWidth);
      expect(stats.frameHeight).toBe(meta.frameHeight);
      expect(stats.states).toEqual(expect.arrayContaining(['idle', 'walk', 'attack', 'hurt', 'cast']));

      const idleF0 = SpriteAtlas.getSpriteFrame(sheetId, 'idle', 0, 'right');
      const walkF0 = SpriteAtlas.getSpriteFrame(sheetId, 'walk', 0, 'right');
      const atkF0 = SpriteAtlas.getSpriteFrame(sheetId, 'attack', 0, 'right');
      const hurtF0 = SpriteAtlas.getSpriteFrame(sheetId, 'hurt', 0, 'right');
      const leftF0 = SpriteAtlas.getSpriteFrame(sheetId, 'attack', 1, 'left');

      expect(idleF0.frameCount).toBeGreaterThanOrEqual(2);
      expect(walkF0.frameCount).toBeGreaterThanOrEqual(4);
      expect(atkF0.frameCount).toBeGreaterThanOrEqual(3);
      expect(hurtF0.frameCount).toBeGreaterThanOrEqual(1);

      // 발밑 중앙 정렬 앵커 (anchorX = sw / 2, anchorY = sh) 및 좌측 수평 반전 확인
      expect(idleF0.anchorX).toBe(meta.frameWidth * 0.5);
      expect(idleF0.anchorY).toBe(meta.frameHeight);
      expect(idleF0.flipX).toBe(false);
      expect(leftF0.flipX).toBe(true);
      expect(leftF0.direction).toBe('left');
    }
  });

  it('2) 모든 직업·변신 스프라이트 프레임이 VALTRA_PALETTE_32 규격을 위반 없이 통과하고 머리 위 HUD 오프셋이 픽셀 상단과 겹치지 않아야 한다', () => {
    for (const sheetId of CHARACTER_SPRITE_IDS) {
      const def = CLASS_SPRITE_DEFS[sheetId];
      const meta = CHARACTER_SPRITE_META[sheetId];
      const report = SpriteAtlas.validatePaletteCompliance(sheetId);

      expect(report.valid).toBe(true);
      expect(report.ok).toBe(true);
      expect(report.violations).toHaveLength(0);
      expect(report.usedIndices.length).toBeGreaterThanOrEqual(8);
      for (const paletteIdx of report.usedIndices) {
        expect(paletteIdx).toBeGreaterThanOrEqual(1);
        expect(paletteIdx).toBeLessThanOrEqual(32);
      }

      // 각 상태 내 연속 프레임들이 실제로 서로 다른 픽셀 모션을 가지는지 및 상단 HUD 간섭이 없는지 검증
      let minIdleWalkTopRow = meta.frameHeight;
      let maxBootBottomRow = -1;
      for (const [stateName, frames] of Object.entries(def.states)) {
        if (frames.length >= 2) {
          expect(frames[0].join('\n')).not.toBe(frames[1].join('\n'));
        }
        for (const frameRows of frames) {
          frameRows.forEach((rowStr, y) => {
            if (/[^.]/.test(rowStr)) {
              if ((stateName === 'idle' || stateName === 'walk') && y < minIdleWalkTopRow) {
                minIdleWalkTopRow = y;
              }
              if (y > maxBootBottomRow) {
                maxBootBottomRow = y;
              }
            }
          });
        }
      }

      // 발밑 접지(최하단 행 anchorY - 1) 및 머리 위 체력바 하단(hudOffsetY - 5) 비간섭 확인
      expect(maxBootBottomRow).toBe(meta.anchorY - 1);
      const spriteTopScreenOffset = (meta.anchorY - minIdleWalkTopRow) * meta.scale;
      expect(meta.hudOffsetY - 5).toBeGreaterThanOrEqual(spriteTopScreenOffset);
    }
  });

  it('3) 플레이어 상태(대기·이동·공격·피격), 변신 버프 활성/비활성, 이동·타겟 상대 X좌표에 따른 좌·우 방향 및 프레임이 정확히 선택되어야 한다', () => {
    const wiz = GameData.createNewCharacter('별빛마도사', 'wizard');
    wiz.x = 10;
    wiz.y = 10;

    // A. 평시 대기 (idle, 우측 기본 방향)
    const idleVis = resolveCharacterSpriteState({
      player: wiz,
      actorState: { pose: 'idle', animTimer: 0.5, facing: 1, hitFlashTimer: 0 },
      registry: SpriteAtlas
    });
    expect(idleVis).toMatchObject({
      sheetId: 'wizard',
      state: 'idle',
      direction: 'right',
      facing: 1,
      flipX: false,
      frameIndex: 1,
      isPolymorphed: false
    });

    // B. 좌측 이동 변위 발생 시 walk + left 전환, 이후 정지 시 직전 left 방향 유지
    wiz.x = 8.8;
    const walkLeftVis = resolveCharacterSpriteState({
      player: wiz,
      actorState: { pose: 'idle', animTimer: 0.3, hitFlashTimer: 0 },
      prevPos: { x: 10, y: 10 },
      prevFacing: 'right',
      registry: SpriteAtlas
    });
    expect(walkLeftVis).toMatchObject({
      sheetId: 'wizard',
      state: 'walk',
      direction: 'left',
      facing: -1,
      flipX: true
    });

    const stopKeepLeft = resolveCharacterSpriteState({
      player: wiz,
      actorState: { pose: 'idle', animTimer: 0.0, hitFlashTimer: 0 },
      prevPos: { x: 8.8, y: 10 },
      prevFacing: walkLeftVis.direction,
      registry: SpriteAtlas
    });
    expect(stopKeepLeft).toMatchObject({
      sheetId: 'wizard',
      state: 'idle',
      direction: 'left',
      flipX: true
    });

    // C. 공격 타겟 상대 X좌표(target.x - player.x)에 따른 좌·우 조준 방향 전환
    const attackRightVis = resolveCharacterSpriteState({
      player: wiz,
      actorState: { pose: 'attack', animTimer: 0.1, attackAnimTimer: 0.2 },
      target: { x: 12.5, y: 10, hp: 50 },
      prevFacing: 'left',
      registry: SpriteAtlas
    });
    expect(attackRightVis).toMatchObject({
      sheetId: 'wizard',
      state: 'attack',
      direction: 'right',
      facing: 1,
      flipX: false,
      frameIndex: 1
    });

    const attackLeftVis = resolveCharacterSpriteState({
      player: wiz,
      actorState: { pose: 'attack', animTimer: 0.2, attackAnimTimer: 0.2 },
      target: { x: 5.0, y: 10, hp: 50 },
      prevFacing: 'right',
      registry: SpriteAtlas
    });
    expect(attackLeftVis).toMatchObject({
      sheetId: 'wizard',
      state: 'attack',
      direction: 'left',
      facing: -1,
      flipX: true,
      frameIndex: 2
    });

    // D. 피격 반동 (hitFlashTimer > 0 또는 pose === 'hurt') 최우선 전환
    const hurtVis = resolveCharacterSpriteState({
      player: wiz,
      actorState: { pose: 'walk', animTimer: 0.2, hitFlashTimer: 0.11, facing: -1 },
      registry: SpriteAtlas
    });
    expect(hurtVis).toMatchObject({
      sheetId: 'wizard',
      state: 'hurt',
      direction: 'left',
      hitFlashing: true,
      frameIndex: 0
    });

    // E. 변신 주문서 버프 활성화 중 polymorph 시트 대체 및 만료(remainSec=0) 시 본래 직업 복귀
    const darkHero = GameData.createNewCharacter('그림자칼날', 'dark');
    expect(resolveCharacterSheetId(darkHero, SpriteAtlas)).toBe('dark');

    darkHero.polymorph = { activeId: 'oblivion_knight', remainSec: 300 };
    const polyVis = resolveCharacterSpriteState({
      player: darkHero,
      actorState: { pose: 'attack', animTimer: 0.1 },
      derivedStats: { atkSpeedMult: 1.6, moveSpeedMult: 1.25 },
      registry: SpriteAtlas
    });
    expect(polyVis).toMatchObject({
      sheetId: 'polymorph',
      classId: 'dark',
      isPolymorphed: true,
      state: 'attack',
      hudOffsetY: CHARACTER_SPRITE_META.polymorph.hudOffsetY
    });

    darkHero.polymorph.remainSec = 0;
    const expiredPolyVis = resolveCharacterSpriteState({
      player: darkHero,
      actorState: { pose: 'idle', animTimer: 0 },
      registry: SpriteAtlas
    });
    expect(expiredPolyVis).toMatchObject({
      sheetId: 'dark',
      isPolymorphed: false,
      hudOffsetY: CHARACTER_SPRITE_META.dark.hudOffsetY
    });
  });

  it('4) 오프스크린 베이킹 환경(플레이어·변신·피격 플래시·원격 유저)과 헤드리스 환경 폴백이 모두 예외 없이 동작해야 한다', () => {
    const mainCanvas = createMock2DCanvas(800, 600);
    const elfHero = GameData.createNewCharacter('숲의추적자', 'elf');
    elfHero.mapId = 'whisper_isle';
    elfHero.x = 14;
    elfHero.y = 14;

    const state = {
      canvas: mainCanvas,
      ctx: mainCanvas.ctx,
      worldTime: 0.8,
      player: elfHero,
      derivedStats: { maxHp: 120, atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 8 },
      actorState: { pose: 'walk', animTimer: 0.25, facing: -1, hitFlashTimer: 0.12 },
      monsters: [],
      groundEffects: [],
      activeTelegraphs: [],
      groundDrops: []
    };
    const renderer = createRendererDomain({ state, actions: {} });
    const camIso = renderer.worldToIso(elfHero.x, elfHero.y);
    state.camera.isoX = camIso.ix;
    state.camera.isoY = camIso.iy;

    // A. 완전 헤드리스(document 미정의) 환경에서 캐릭터 렌더 헬퍼 및 원격 유저 렌더링 안전 폴백 검증
    const prevDoc = globalThis.document;
    delete globalThis.document;
    try {
      expect(() => renderer.drawPlayerEntity(400, 320)).not.toThrow();
      expect(renderer.drawPlayerEntity(400, 320)).toBe(false);

      const syncTs = Date.now();
      RemotePlayers.syncFromPresence(
        [
          {
            character_id: 'peer_knight',
            name: '원격기사',
            classId: 'knight',
            level: 12,
            map: 'whisper_isle',
            x: 14.5,
            y: 14.2,
            dir: -1,
            anim: 'walk'
          }
        ],
        'self_elf'
      );
      const headlessPeers = RemotePlayers.collectRenderables(
        'whisper_isle',
        renderer.worldToScreen,
        mainCanvas.ctx,
        syncTs + 200
      );
      expect(headlessPeers).toHaveLength(1);
      expect(() => headlessPeers[0].draw()).not.toThrow();
    } finally {
      if (prevDoc !== undefined) globalThis.document = prevDoc;
    }

    // B. 브라우저 오프스크린 캔버스 활성 환경: 4직업·피격 실루엣·변신·원격 플레이어 아틀라스 렌더링 검증
    const savedDoc = globalThis.document;
    globalThis.document = {
      hidden: false,
      createElement: (tag) => (tag === 'canvas' ? createMock2DCanvas(160, 240) : {})
    };
    try {
      renderer.ensureDisplayReady();
      for (const id of CHARACTER_SPRITE_IDS) {
        expect(SpriteAtlas.getSheetStats(id).baked).toBe(true);
      }

      mainCanvas.drawCalls.length = 0;
      // 1) 엘프 캐릭터 좌측 이동 중 피격(hitFlashTimer=0.12) -> 본체 72x44->144x88 + 피격 실루엣 72x44->144x88
      expect(renderer.drawPlayerEntity(400.4, 320.6)).toBe(true);
      const elfCalls = mainCanvas.drawCalls.filter(
        (c) => c.args.length === 9 && c.args[3] === 72 && c.args[4] === 44
      );
      expect(elfCalls).toHaveLength(2);
      expect(elfCalls[0].smoothing).toBe(false);
      expect(elfCalls[0].args.slice(7, 9)).toEqual([144, 88]);

      // 2) 변신 활성화 -> polymorph(72x48 -> 144x96) 아틀라스 드로잉 전환
      mainCanvas.drawCalls.length = 0;
      state.actorState.hitFlashTimer = 0;
      state.actorState.pose = 'attack';
      elfHero.polymorph = { activeId: 'red_knight', remainSec: 180 };
      expect(renderer.drawPlayerEntity(400, 320)).toBe(true);
      const polyCalls = mainCanvas.drawCalls.filter(
        (c) => c.args.length === 9 && c.args[3] === 72 && c.args[4] === 48
      );
      expect(polyCalls).toHaveLength(1);
      expect(polyCalls[0].args.slice(7, 9)).toEqual([144, 96]);

      // 3) 원격 유저(기본 직업 및 변신 유저) 아틀라스 렌더링 연동 확인
      RemotePlayers.clear();
      const baseTs = Date.now();
      RemotePlayers.syncFromPresence(
        [
          {
            character_id: 'peer_wiz',
            name: '원격법사',
            classId: 'wizard',
            polyId: null,
            level: 9,
            map: 'whisper_isle',
            x: 13.5,
            y: 14.0,
            dir: 1,
            anim: 'attack'
          },
          {
            character_id: 'peer_poly',
            name: '원격집행자',
            classId: 'knight',
            polyId: 'oblivion_knight',
            level: 18,
            map: 'whisper_isle',
            x: 14.8,
            y: 14.4,
            dir: -1,
            anim: 'walk'
          }
        ],
        'self_elf'
      );
      mainCanvas.drawCalls.length = 0;
      const peerRenderables = RemotePlayers.collectRenderables(
        'whisper_isle',
        renderer.worldToScreen,
        mainCanvas.ctx,
        baseTs + 200
      );
      expect(peerRenderables).toHaveLength(2);
      for (const item of peerRenderables) {
        expect(item.draw()).toBe(true);
      }
      expect(
        mainCanvas.drawCalls.some((c) => c.args.length === 9 && c.args[3] === 72 && c.args[4] === 44)
      ).toBe(true);
      expect(
        mainCanvas.drawCalls.some((c) => c.args.length === 9 && c.args[3] === 72 && c.args[4] === 48)
      ).toBe(true);
    } finally {
      if (savedDoc === undefined) delete globalThis.document;
      else globalThis.document = savedDoc;
    }
  });
});
