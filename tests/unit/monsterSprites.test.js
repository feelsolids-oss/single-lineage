import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { VALTRA_PALETTE_32, isPaletteHex } from '../../src/ui/palette.js';
import {
  MONSTER_ARCHETYPE_CATALOG,
  MONSTER_ARCHETYPE_ORDER,
  MONSTER_CELL_SPECS,
  MONSTER_STATE_SPECS,
  clearExternalMonsterSheets,
  clearMonsterAtlasCache,
  drawMonsterSprite,
  getMonsterSpriteFrame,
  getOrBakeMonsterAtlas,
  loadExternalMonsterSheet,
  registerExternalMonsterSheet,
  resolveMonsterArchetype
} from '../../src/ui/monsterSprites.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createMonsterState } from '../../src/ai/monsterAI.js';
import { GameData } from '../../src/data/gameData.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MONSTERS_JSON_PATH = path.join(REPO_ROOT, 'data/monsters.json');

function loadMonstersJson() {
  const raw = fs.readFileSync(MONSTERS_JSON_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed.monsters) ? parsed.monsters : [];
}

function createRecordingCanvas(width = 800, height = 600) {
  const fillCalls = [];
  const drawCalls = [];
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
      fillCalls.push({ x, y, w, h, fillStyle: ctx.fillStyle });
      ops.push({ type: 'fillRect', x, y, w, h, fillStyle: ctx.fillStyle });
    }),
    drawImage: vi.fn((...args) => {
      drawCalls.push({ args, smoothing: ctx.imageSmoothingEnabled, alpha: ctx.globalAlpha });
      ops.push({ type: 'drawImage', args, smoothing: ctx.imageSmoothingEnabled });
    }),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    ellipse: vi.fn((x, y, rx, ry) => {
      ops.push({
        type: 'ellipse',
        x,
        y,
        rx,
        ry,
        fillStyle: ctx.fillStyle,
        strokeStyle: ctx.strokeStyle
      });
    }),
    arc: vi.fn(),
    fill: vi.fn(() => {
      ops.push({ type: 'fill', fillStyle: ctx.fillStyle });
    }),
    stroke: vi.fn(() => {
      ops.push({ type: 'stroke', strokeStyle: ctx.strokeStyle });
    }),
    fillText: vi.fn((text, x, y) => {
      ops.push({ type: 'fillText', text, x, y, fillStyle: ctx.fillStyle });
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
    ops,
    ctx,
    getContext: vi.fn((mode) => (mode === '2d' ? ctx : null))
  };
  ctx.canvas = canvas;
  return canvas;
}

describe('[P6-3] 몬스터·보스 32색 픽셀 스프라이트 아틀라스 및 상태 애니메이션', () => {
  afterEach(() => {
    clearMonsterAtlasCache();
    clearExternalMonsterSheets();
    vi.restoreAllMocks();
  });

  it('1) data/monsters.json 전체 몬스터가 누락 없이 유효 아키타입 및 셀 규격(일반 48x64, 보스 64x80)으로 매핑되어야 한다', () => {
    const monsters = loadMonstersJson();
    expect(monsters.length).toBeGreaterThanOrEqual(11);

    const allowedCategories = new Set([
      'small_beast',
      'humanoid_warrior',
      'undead_fiend',
      'elite_boss'
    ]);

    let normalCount = 0;
    let bossCount = 0;

    for (const mDef of monsters) {
      const resolved = resolveMonsterArchetype(mDef);
      expect(resolved).toBeTruthy();
      expect(MONSTER_ARCHETYPE_CATALOG[resolved.archetypeId]).toBeDefined();
      expect(allowedCategories.has(resolved.category)).toBe(true);

      if (mDef.isBoss) {
        bossCount += 1;
        expect(resolved).toMatchObject({
          isBoss: true,
          width: MONSTER_CELL_SPECS.boss.width,
          height: MONSTER_CELL_SPECS.boss.height,
          anchorX: 32,
          anchorY: 80
        });
        expect(resolved.width).toBe(64);
        expect(resolved.height).toBe(80);
      } else {
        normalCount += 1;
        expect(resolved).toMatchObject({
          isBoss: false,
          width: MONSTER_CELL_SPECS.normal.width,
          height: MONSTER_CELL_SPECS.normal.height,
          anchorX: 24,
          anchorY: 64
        });
        expect(resolved.width).toBe(48);
        expect(resolved.height).toBe(64);
      }

      // 런타임 몬스터 엔티티(createMonsterState) 형태로 전달해도 동일한 아키타입이 반환되어야 함
      const liveEntity = createMonsterState(mDef, { x: 10, y: 10 }, `test_${mDef.id}`);
      expect(resolveMonsterArchetype(liveEntity)).toEqual(resolved);
    }

    expect(normalCount).toBeGreaterThanOrEqual(10);
    expect(bossCount).toBeGreaterThanOrEqual(1);
  });

  it('2) getOrBakeMonsterAtlas는 VALTRA_PALETTE_32 색상만 사용하여 1회 오프스크린 베이킹 후 캐시를 재사용해야 한다', () => {
    const createdCanvases = [];
    const atlas = getOrBakeMonsterAtlas(VALTRA_PALETTE_32, {
      createCanvas: (w, h) => {
        const c = createRecordingCanvas(w, h);
        createdCanvases.push(c);
        return c;
      }
    });

    expect(atlas.baked).toBe(true);
    expect(atlas.width).toBe(576);
    expect(atlas.height).toBe(1440);
    expect(createdCanvases).toHaveLength(2); // main palette atlas + hit white-flash silhouette

    const mainCanvas = createdCanvases[0];
    expect(mainCanvas.ctx.imageSmoothingEnabled).toBe(false);
    expect(mainCanvas.fillCalls.length).toBeGreaterThan(500);

    // 메인 아틀라스의 모든 fillRect 색상이 정확히 VALTRA_PALETTE_32 내 색상인지 전수 확인
    const nonPaletteCalls = mainCanvas.fillCalls.filter((call) => !isPaletteHex(call.fillStyle));
    expect(nonPaletteCalls).toHaveLength(0);

    // 인덱스 버퍼(829,440 셀)의 모든 픽셀 인덱스가 0..32 범위 내에 있는지 전수 확인
    let outOfRangePixels = 0;
    let nonZeroPixels = 0;
    for (let i = 0; i < atlas.indexBuffer.length; i += 1) {
      const idx = atlas.indexBuffer[i];
      if (idx < 0 || idx > 32) outOfRangePixels += 1;
      else if (idx > 0) nonZeroPixels += 1;
    }
    expect(outOfRangePixels).toBe(0);
    expect(nonZeroPixels).toBeGreaterThan(20000);

    // 기본 캐시 1회 베이킹 재사용 확인
    const savedDoc = globalThis.document;
    let domBakeCount = 0;
    globalThis.document = {
      createElement: () => {
        domBakeCount += 1;
        return createRecordingCanvas(576, 1440);
      }
    };
    try {
      clearMonsterAtlasCache();
      const cachedA = getOrBakeMonsterAtlas(VALTRA_PALETTE_32);
      const cachedB = getOrBakeMonsterAtlas(VALTRA_PALETTE_32);
      expect(cachedA).toBe(cachedB);
      expect(cachedA.bakeCount).toBe(1);
      expect(domBakeCount).toBe(2); // 최초 1회(본체 1 + 화이트 마스크 1) 생성 후 추가 생성 0회
    } finally {
      if (savedDoc === undefined) delete globalThis.document;
      else globalThis.document = savedDoc;
    }

    // 비규격 팔레트 전달 시 예외 차단 확인
    expect(() => getOrBakeMonsterAtlas(['#000000'])).toThrow(/32-color palette/);
  });

  it('3) 상태(idle 2f / move 4f / attack 2f / hit 1f)·방향(left/right)·경과시간 경계값과 아틀라스 내 비어있지 않은 픽셀 영역을 검증해야 한다', () => {
    const monsters = loadMonstersJson();
    const atlas = getOrBakeMonsterAtlas(VALTRA_PALETTE_32);

    expect(MONSTER_STATE_SPECS.idle.frames).toBe(2);
    expect(MONSTER_STATE_SPECS.move.frames).toBe(4);
    expect(MONSTER_STATE_SPECS.attack.frames).toBe(2);
    expect(MONSTER_STATE_SPECS.hit.frames).toBe(1);

    for (const mDef of monsters) {
      const expectedW = mDef.isBoss ? 64 : 48;
      const expectedH = mDef.isBoss ? 80 : 64;

      for (const st of ['idle', 'move', 'attack', 'hit']) {
        const spec = MONSTER_STATE_SPECS[st];
        for (let f = 0; f < spec.frames; f += 1) {
          const tMs = f * spec.frameDurationMs + 5;
          const frRight = getMonsterSpriteFrame(mDef, st, 'right', tMs);
          const frLeft = getMonsterSpriteFrame(mDef, st, 'left', tMs);

          expect(frRight.sw).toBe(expectedW);
          expect(frRight.sh).toBe(expectedH);
          expect(frRight.frameIndex).toBe(f);
          expect(frRight.sx).toBeGreaterThanOrEqual(0);
          expect(frRight.sy).toBeGreaterThanOrEqual(0);
          expect(frRight.sx + frRight.sw).toBeLessThanOrEqual(atlas.width);
          expect(frRight.sy + frRight.sh).toBeLessThanOrEqual(atlas.height);

          // 좌/우 방향 행 분리 및 경계 확인
          expect(frLeft.sx).toBe(frRight.sx);
          expect(frLeft.sy).toBe(frRight.sy + expectedH);
          expect(frLeft.sy + frLeft.sh).toBeLessThanOrEqual(atlas.height);

          // 해당 셀 영역 내에 실제 불투명 픽셀(>0)이 존재하는지 버퍼에서 검증
          let opaquePixels = 0;
          for (let y = 0; y < frRight.sh; y += 1) {
            const rowOff = (frRight.sy + y) * atlas.width + frRight.sx;
            for (let x = 0; x < frRight.sw; x += 1) {
              if (atlas.indexBuffer[rowOff + x] > 0) opaquePixels += 1;
            }
          }
          expect(opaquePixels).toBeGreaterThan(80);
        }
      }
    }

    // move 4프레임 순환 및 walk 별칭, 음수/NaN elapsedMs 안전 처리, hit 플래시 감쇠 검증
    const orc = monsters.find((m) => m.id === 'orc_warrior');
    expect(getMonsterSpriteFrame(orc, 'walk', -1, 0)).toMatchObject({
      state: 'move',
      dir: 'left',
      frameIndex: 0,
      flashAlpha: 0
    });
    expect(getMonsterSpriteFrame(orc, 'move', 1, 140 * 3 + 10).frameIndex).toBe(3);
    expect(getMonsterSpriteFrame(orc, 'move', 1, 140 * 4 + 10).frameIndex).toBe(0);
    expect(getMonsterSpriteFrame(orc, 'move', 1, -500).frameIndex).toBe(0);
    expect(getMonsterSpriteFrame(orc, 'unknown_pose', 1, NaN)).toMatchObject({
      state: 'idle',
      frameIndex: 0
    });

    const hitStart = getMonsterSpriteFrame(orc, 'hit', 'left', 10);
    const hitDone = getMonsterSpriteFrame(orc, 'hit', 'left', 250);
    expect(hitStart.flashAlpha).toBeGreaterThan(0);
    expect(hitDone.flashAlpha).toBe(0);

    const deadHalf = getMonsterSpriteFrame(orc, 'dead', 'right', 140);
    expect(deadHalf.fadeAlpha).toBeCloseTo(0.5, 1);
  });

  it('4) Node/오프라인 폴백, 외부 시트 오버라이드 실패 폴백, 그리고 보스 텔레그래프 레이어 가시성 순서를 보장해야 한다', async () => {
    const bossTpl = GameData.MONSTERS.ember_tomb_lord;
    const bossEntity = createMonsterState(bossTpl, { x: 16.4, y: 16.2 }, 'boss_test_1');
    bossEntity.hitFlashTimer = 0.12;

    const mainCanvas = createRecordingCanvas(800, 600);
    const hero = GameData.createNewCharacter('레이어검증', 'knight');
    hero.mapId = 'ash_forest';
    hero.x = 16;
    hero.y = 16;

    const state = {
      canvas: mainCanvas,
      ctx: mainCanvas.ctx,
      worldTime: 1.0,
      player: hero,
      derivedStats: { maxHp: 200, atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 0 },
      actorState: { pose: 'idle', animTimer: 0, facing: 1, hitFlashTimer: 0, targetMonster: bossEntity },
      monsters: [bossEntity],
      groundEffects: [],
      activeTelegraphs: [
        {
          bossUid: bossEntity.uid,
          name: '잿불 무덤 파동',
          shape: 'circle',
          x: bossEntity.x,
          y: bossEntity.y,
          radius: 2.5,
          progress: 0.75
        }
      ],
      groundDrops: []
    };

    const renderer = createRendererDomain({ state, actions: {} });
    const camIso = renderer.worldToIso(hero.x, hero.y);
    state.camera.isoX = camIso.ix;
    state.camera.isoY = camIso.iy;

    // A. 완전 헤드리스(document 미정의) 상태에서도 아틀라스 메타 조회 및 몬스터 폴백 드로잉이 크래시 없이 동작해야 함
    const prevDoc = globalThis.document;
    delete globalThis.document;
    try {
      clearMonsterAtlasCache();
      const headlessAtlas = getOrBakeMonsterAtlas();
      expect(headlessAtlas.baked).toBe(false);
      expect(headlessAtlas.isHeadless).toBe(true);
      expect(drawMonsterSprite(mainCanvas.ctx, bossEntity, 'idle', 'left', 0, 400, 300)).toBe(false);
      expect(() => renderer.drawMonsterEntity(bossEntity, 400, 300)).not.toThrow();
      expect(renderer.drawMonsterEntity(bossEntity, 400, 300)).toBe(false);
    } finally {
      if (prevDoc !== undefined) globalThis.document = prevDoc;
    }

    // B. 외부 정적 시트 오버라이드 성공 및 로드 실패(404) 시 오프스크린 베이킹 아틀라스 자동 폴백 검증
    class BrokenImage {
      set src(_u) {
        if (this.onerror) this.onerror(new Error('404'));
      }
    }
    const failExt = await loadExternalMonsterSheet(
      'orc_warrior',
      '/nonexistent/orc.png',
      { cellWidth: 48, cellHeight: 64 },
      { Image: BrokenImage }
    );
    expect(failExt).toMatchObject({ ok: false, fallback: 'baked-atlas' });
    expect(getMonsterSpriteFrame('orc_warrior', 'idle', 'right', 0).isExternal).toBe(false);

    const fakeExtSurface = { width: 432, height: 128, naturalWidth: 432, complete: true };
    expect(
      registerExternalMonsterSheet('orc_warrior', fakeExtSurface, { cellWidth: 48, cellHeight: 64 }).ok
    ).toBe(true);
    expect(getMonsterSpriteFrame('orc_warrior', 'attack', 'left', 0)).toMatchObject({
      isExternal: true,
      sx: 6 * 48,
      sy: 64,
      sw: 48,
      sh: 64
    });
    clearExternalMonsterSheets();

    // C. 월드 렌더 레이어 순서 검증:
    // [바닥 타일 -> 보스 바닥 텔레그래프/타겟 링 -> 발밑 그림자 -> 보스 64x80 픽셀 스프라이트(->128x160) -> HP 바 및 이름표]
    const savedDoc = globalThis.document;
    globalThis.document = {
      hidden: false,
      createElement: () => createRecordingCanvas(576, 1440)
    };
    try {
      clearMonsterAtlasCache();
      renderer.ensureDisplayReady();
      mainCanvas.ops.length = 0;
      mainCanvas.drawCalls.length = 0;

      renderer.renderWorld();
      expect(mainCanvas.ctx.imageSmoothingEnabled).toBe(false);

      // 1) 바닥 타일 drawImage (84x42)
      const firstTileIdx = mainCanvas.ops.findIndex(
        (op) => op.type === 'drawImage' && op.args.length === 5 && op.args[3] === 84 && op.args[4] === 42
      );
      // 2) 보스 예고 장판(VALTRA_PALETTE_32 blood_crimson / blood_scarlet / flame_ember) 및 타겟 링(#facc15)
      const telegraphFillIdx = mainCanvas.ops.findIndex(
        (op) =>
          op.type === 'fill' &&
          (String(op.fillStyle).includes('122, 28, 28') ||
            String(op.fillStyle).includes('201, 48, 44') ||
            String(op.fillStyle).includes('217, 91, 22'))
      );
      const targetRingIdx = mainCanvas.ops.findIndex(
        (op) => op.type === 'stroke' && String(op.strokeStyle).toLowerCase() === '#facc15'
      );
      // 3) 보스 64x80 아틀라스 스프라이트 drawImage (dest 128x160, 무보간)
      const bossSpriteIdx = mainCanvas.ops.findIndex(
        (op) =>
          op.type === 'drawImage' &&
          op.args.length === 9 &&
          op.args[3] === 64 &&
          op.args[4] === 80 &&
          op.args[7] === 128 &&
          op.args[8] === 160
      );
      // 3-0) 보스 스프라이트 직전 발밑 그림자 ellipse
      let bossShadowIdx = -1;
      for (let i = bossSpriteIdx - 1; i >= 0; i -= 1) {
        if (mainCanvas.ops[i].type === 'ellipse' && mainCanvas.ops[i].rx >= 28) {
          bossShadowIdx = i;
          break;
        }
      }
      // 4) 보스 머리 위 HP 바(width 74 border) 및 보스 이름표
      const bossHpBarIdx = mainCanvas.ops.findIndex(
        (op, idx) => idx > bossSpriteIdx && op.type === 'fillRect' && op.w === 74 && op.h === 6
      );
      const bossNameIdx = mainCanvas.ops.findIndex(
        (op, idx) => idx > bossSpriteIdx && op.type === 'fillText' && String(op.text).includes('잿불왕 무덤군주')
      );

      expect(firstTileIdx).toBeGreaterThanOrEqual(0);
      expect(telegraphFillIdx).toBeGreaterThan(firstTileIdx);
      expect(targetRingIdx).toBeGreaterThan(telegraphFillIdx);
      expect(bossShadowIdx).toBeGreaterThan(targetRingIdx);
      expect(bossSpriteIdx).toBeGreaterThan(bossShadowIdx);
      expect(mainCanvas.ops[bossSpriteIdx].smoothing).toBe(false);
      expect(bossHpBarIdx).toBeGreaterThan(bossSpriteIdx);
      expect(bossNameIdx).toBeGreaterThan(bossHpBarIdx);
    } finally {
      if (savedDoc === undefined) delete globalThis.document;
      else globalThis.document = savedDoc;
    }

    expect(MONSTER_ARCHETYPE_ORDER).toHaveLength(11);
  });
});
