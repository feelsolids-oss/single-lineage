import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ATLAS_MANIFEST,
  ATLAS_CLASS_IDS,
  ATLAS_VISUAL_TIERS,
  ATLAS_ACTION_ORDER,
  HERO_ATLAS_COMBO_KEYS,
  POLYMORPH_ATLAS_KEYS,
  MONSTER_ATLAS_KEYS,
  NPC_ATLAS_KEYS,
  ALL_ATLAS_KEYS,
  getAtlasManifestEntry,
  resolveAtlasAssetUrl,
  resolveVisualTier,
  resolveCharacterComboAtlasKey,
  resolveEntityAtlasKey,
  computeAtlasActionFrame,
  validateAtlasManifest
} from '../../src/gfx/atlasManifest.js';
import {
  ATLAS_LOAD_STATES,
  ATLAS_FALLBACK_REASONS,
  createAtlasLoader,
  AtlasLoader
} from '../../src/gfx/atlasLoader.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createRemotePlayersTracker } from '../../src/game/remotePlayers.js';

function createMockCanvasContext() {
  const drawImageCalls = [];
  const fillRectCalls = [];
  return {
    canvas: { width: 1280, height: 720 },
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    drawImageCalls,
    fillRectCalls,
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: vi.fn((text) => ({ width: String(text || '').length * 7 })),
    fillRect: vi.fn((...args) => {
      fillRectCalls.push(args);
    }),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn((...args) => {
      drawImageCalls.push(args);
    })
  };
}

afterEach(() => {
  AtlasLoader.clearCache();
});

describe('[P11-1] Stage 11 아틀라스 매니페스트 규격 및 무결성 폴백 로더 계약', () => {
  it('1) 12조합 캐릭터 키(4직업 × 3티어)와 몬스터·보스·변신·NPC 매니페스트 및 PNG 경로 규칙이 1:1 무결해야 한다', () => {
    const validation = validateAtlasManifest();
    expect(validation.ok).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.heroComboCount).toBe(12);
    expect(validation.sheetCount).toBe(58);

    expect(HERO_ATLAS_COMBO_KEYS).toHaveLength(12);
    for (const classId of ATLAS_CLASS_IDS) {
      for (const tier of ATLAS_VISUAL_TIERS) {
        const key = resolveCharacterComboAtlasKey({ classId, visualTier: tier });
        expect(key).toBe(`char_${classId}_${tier}`);
        expect(HERO_ATLAS_COMBO_KEYS).toContain(key);

        const entry = getAtlasManifestEntry(key);
        expect(entry).not.toBeNull();
        expect(entry.relativePath).toBe(`sprites/characters/char_${classId}_${tier}.png`);
        expect(resolveAtlasAssetUrl(key, '/game-root/')).toBe(
          `/game-root/sprites/characters/char_${classId}_${tier}.png`
        );
        expect(entry.cellWidth).toBe(128);
        expect(entry.cellHeight).toBe(128);
        expect(entry.sheetWidth).toBe(768);
        expect(entry.sheetHeight).toBe(512);
        expect(entry.anchorX).toBe(64);
        expect(entry.anchorY).toBe(120);
      }
    }

    // 장비 등급/강화 수치 기반 자동 티어 판별 검증
    expect(resolveVisualTier({ equipment: { weapon: { id: 'wp_knight_1', grade: 'common', enchant: 3 } } })).toBe('base');
    expect(resolveVisualTier({ equipment: { weapon: { id: 'sword_oath', grade: 'unique', enchant: 5 } } })).toBe('hero');
    expect(resolveVisualTier({ weaponEnchant: 7 })).toBe('hero');
    expect(resolveVisualTier({ weaponEnchant: 9 })).toBe('legend');
    expect(resolveVisualTier({ equipment: { weapon: { id: 'sword_hellfire', grade: 'legendary' } } })).toBe('legend');

    // data/monsters.json 11종 및 data/maps.json NPC 3종 전수 매핑 확인
    const monstersJson = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/monsters.json'), 'utf8')
    );
    const mapsJson = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/maps.json'), 'utf8')
    );

    const monstersList = monstersJson.monsters || [];
    const mapsList = mapsJson.maps || [];

    expect(POLYMORPH_ATLAS_KEYS).toEqual(['poly_orc', 'poly_red_knight', 'poly_oblivion_knight']);
    expect(MONSTER_ATLAS_KEYS).toHaveLength(monstersList.length);
    for (const mob of monstersList) {
      const resolvedKey = resolveEntityAtlasKey({ monsterId: mob.id, isBoss: mob.isBoss });
      expect(ALL_ATLAS_KEYS).toContain(resolvedKey);
      const entry = getAtlasManifestEntry(resolvedKey);
      expect(entry.relativePath).toBe(`sprites/monsters/${resolvedKey}.png`);
    }

    const mapNpcSpriteIds = new Set();
    for (const m of mapsList) {
      for (const npc of m.npcs || []) {
        mapNpcSpriteIds.add(npc.spriteId || npc.id);
      }
    }
    expect(NPC_ATLAS_KEYS).toHaveLength(mapNpcSpriteIds.size);
    for (const npcSpriteId of mapNpcSpriteIds) {
      const resolvedKey = resolveEntityAtlasKey({ kind: 'npc', spriteId: npcSpriteId });
      expect(NPC_ATLAS_KEYS).toContain(resolvedKey);
      expect(getAtlasManifestEntry(resolvedKey).relativePath).toBe(`sprites/npcs/${resolvedKey}.png`);
    }

    // 변신 활성 시 캐릭터 티어보다 변신 시트 우선 매핑
    expect(
      resolveEntityAtlasKey({
        classId: 'knight',
        weaponEnchant: 10,
        polymorph: { activeId: 'red_knight', remainSec: 120 }
      })
    ).toBe('poly_red_knight');
  });

  it('2) 액션 상태(idle·move·attack·cast)별 프레임 행/열·루프·클램프·키프레임 및 좌우 반전이 정확히 계산되어야 한다', () => {
    expect(ATLAS_ACTION_ORDER).toEqual(['idle', 'move', 'attack', 'cast']);

    // idle: row 0, 4프레임, 320ms 루프
    const idleFrame3 = computeAtlasActionFrame({
      atlasKey: 'char_elf_hero',
      action: 'idle',
      elapsedMs: 320 * 3 + 10
    });
    const idleWrapped = computeAtlasActionFrame({
      atlasKey: 'char_elf_hero',
      action: 'idle',
      elapsedMs: 320 * 4 + 10
    });
    expect(idleFrame3).toMatchObject({ row: 0, col: 3, frameIndex: 3, sx: 384, sy: 0, sw: 128, sh: 128, loop: true });
    expect(idleWrapped.frameIndex).toBe(0);

    // move ('walk' 별칭 호환): row 1, 6프레임, 110ms 루프
    const moveFrame5 = computeAtlasActionFrame({
      atlasKey: 'char_dark_legend',
      action: 'walk',
      elapsedMs: 110 * 5 + 5,
      direction: 'left'
    });
    expect(moveFrame5).toMatchObject({
      action: 'move',
      row: 1,
      col: 5,
      frameIndex: 5,
      sx: 640,
      sy: 128,
      flipX: true,
      direction: 'left',
      anchorX: 64
    });

    // attack: row 2, 4프레임, 비루프(원샷 클램프), hitKeyframe = 2
    const atkHit = computeAtlasActionFrame({
      atlasKey: 'char_knight_legend',
      action: 'attack',
      elapsedMs: 90 * 2 + 5
    });
    const atkClamped = computeAtlasActionFrame({
      atlasKey: 'char_knight_legend',
      action: 'attack',
      elapsedMs: 9999
    });
    expect(atkHit).toMatchObject({
      row: 2,
      col: 2,
      frameIndex: 2,
      sy: 256,
      loop: false,
      hitKeyframe: 2,
      isHitKeyframe: true,
      passedHitKeyframe: true
    });
    expect(atkClamped.frameIndex).toBe(3);
    expect(atkClamped.isHitKeyframe).toBe(false);
    expect(atkClamped.passedHitKeyframe).toBe(true);

    // cast: row 3, 4프레임, progress(0..1) 기반 매핑 및 castKeyframe = 2
    const castPeak = computeAtlasActionFrame({
      atlasKey: 'char_wizard_hero',
      action: 'cast',
      progress: 0.55
    });
    expect(castPeak).toMatchObject({
      row: 3,
      col: 2,
      frameIndex: 2,
      sy: 384,
      loop: false,
      castKeyframe: 2,
      isCastKeyframe: true,
      passedCastKeyframe: true
    });

    // 보스 셀 규격 (Track B 고디테일 160x160, 960x640 시트)
    const bossFrame = computeAtlasActionFrame({
      atlasKey: 'boss_ember_tomb_lord',
      action: 'attack',
      elapsedMs: 180
    });
    expect(bossFrame).toMatchObject({
      sw: 160,
      sh: 160,
      sx: 320,
      sy: 320,
      isHitKeyframe: true
    });
  });

  it('3) PNG 미존재·크기 불량·Node 헤드리스 환경에서 콘솔 에러 0건으로 즉시 절차적 렌더러로 폴백하고 로드 완료 시 외부 시트로 전환되어야 한다', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      // (A) 브라우저 Image 미존재(Node/Vitest) 환경 결정론적 폴백
      const headlessLoader = createAtlasLoader({ Image: null });
      const headlessRes = await headlessLoader.loadSheet('char_knight_base');
      expect(headlessRes.ok).toBe(false);
      expect(headlessRes.mode).toBe('fallback');
      expect(headlessRes.state).toBe(ATLAS_LOAD_STATES.FALLBACK);
      expect(headlessRes.reason).toBe(ATLAS_FALLBACK_REASONS.HEADLESS_NO_IMAGE);
      expect(headlessRes.fallback.spriteAtlasId).toBe('knight');
      expect(headlessLoader.getCacheStats().networkFetchCount).toBe(0);

      // (B) 404 에셋 미존재 및 규격 미달 이미지 폴백
      const missingLoader = createAtlasLoader({
        loadImage: async (url) => {
          if (url.includes('corrupt')) {
            return { naturalWidth: 16, naturalHeight: 16 };
          }
          throw new Error('HTTP 404 Not Found');
        }
      });
      const res404 = await missingLoader.loadSheet('char_wizard_legend');
      expect(res404.ok).toBe(false);
      expect(res404.reason).toBe(ATLAS_FALLBACK_REASONS.ASSET_MISSING_OR_ERROR);
      expect(missingLoader.resolveRenderSource({ classId: 'wizard', weaponEnchant: 9 }).mode).toBe('fallback');

      const corruptManifest = {
        ...ATLAS_MANIFEST,
        sheets: {
          ...ATLAS_MANIFEST.sheets,
          corrupt_test: {
            ...ATLAS_MANIFEST.sheets.char_knight_base,
            atlasKey: 'corrupt_test',
            relativePath: 'sprites/characters/corrupt_test.png'
          }
        }
      };
      const corruptLoader = createAtlasLoader({
        manifest: corruptManifest,
        loadImage: async () => ({ naturalWidth: 12, naturalHeight: 12 })
      });
      const resCorrupt = await corruptLoader.loadSheet('corrupt_test');
      expect(resCorrupt.ok).toBe(false);
      expect(resCorrupt.reason).toBe(ATLAS_FALLBACK_REASONS.INVALID_DIMENSIONS);

      // (C) 실제 렌더러 & 원격 플레이어 통합: 외부 시트 미로드 시 중단 없이 폴백 드로잉, 등록 즉시 외부 시트 drawImage 전환
      const ctx = createMockCanvasContext();
      const state = {
        ctx,
        canvas: ctx.canvas,
        worldTime: 1.2,
        currentMap: {
          id: 'whisper_isle',
          name: '속삭임 섬',
          width: 24,
          height: 24,
          safeZone: true,
          npcs: [{ id: 'npc_dora', spriteId: 'npc_dora', name: '도라', roleTitle: '잡화상인', x: 10, y: 10 }],
          portals: []
        },
        tileGrid: Array.from({ length: 24 }, () => Array(24).fill(0)),
        propsList: [],
        monsters: [
          {
            uid: 'm1',
            monsterId: 'orc_warrior',
            x: 11,
            y: 10,
            hp: 80,
            maxHp: 100,
            pose: 'attack',
            animTimer: 0.2,
            facing: 1,
            tpl: { id: 'orc_warrior', name: '오크 전사', level: 5, hp: 100 }
          }
        ],
        groundDrops: [],
        dyingMonsters: [],
        projectiles: [],
        floatTexts: [],
        slashEffects: [],
        player: {
          id: 'p1',
          name: '발트라수호자',
          classId: 'knight',
          level: 25,
          mapId: 'whisper_isle',
          x: 10,
          y: 11,
          hp: 300
        },
        derivedStats: { atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 9, maxHp: 300 },
        actorState: {
          pose: 'attack',
          animTimer: 0.2,
          attackAnimTimer: 0.18,
          castAnimTimer: 0,
          facing: 1,
          hitFlashTimer: 0
        }
      };

      const renderer = createRendererDomain({ state });
      renderer.updateCamera(0.016);
      expect(() => renderer.renderWorld()).not.toThrow();
      expect(ctx.drawImageCalls).toHaveLength(0);
      expect(ctx.fillRectCalls.length).toBeGreaterThan(0);

      // 원격 플레이어 폴백 확인 후 외부 PNG 서피스 핫등록 시 즉시 외부 drawImage 호출 확인
      const remoteTracker = createRemotePlayersTracker();
      remoteTracker.setAoiOrigin({ x: 10, y: 11, mapId: 'whisper_isle' });
      remoteTracker.onMovePacket(
        {
          character_id: 'peer_elf_1',
          name: '은빛궁수',
          class_id: 'elf',
          level: 22,
          map: 'whisper_isle',
          x: 12,
          y: 11,
          dir: 'left',
          anim: 'cast'
        },
        1000
      );

      const fallbackRenderables = remoteTracker.collectRenderables(
        'whisper_isle',
        renderer.worldToScreen,
        ctx,
        1050
      );
      expect(fallbackRenderables).toHaveLength(1);
      expect(() => fallbackRenderables[0].draw()).not.toThrow();
      expect(ctx.drawImageCalls).toHaveLength(0);

      // 이제 char_knight_legend 와 char_elf_base 외부 시트 서피스를 주입하면 코드 변경 없이 즉시 drawImage 렌더링
      const fakeKnightPng = { id: 'png_knight_legend', naturalWidth: 768, naturalHeight: 512 };
      const fakeElfPng = { id: 'png_elf_base', naturalWidth: 768, naturalHeight: 512 };
      expect(AtlasLoader.registerLoadedSurface('char_knight_legend', fakeKnightPng)).toBe(true);
      expect(AtlasLoader.registerLoadedSurface('char_elf_base', fakeElfPng)).toBe(true);

      renderer.renderWorld();
      const readyRenderables = remoteTracker.collectRenderables(
        'whisper_isle',
        renderer.worldToScreen,
        ctx,
        1060
      );
      readyRenderables[0].draw();

      const drawnImages = ctx.drawImageCalls.map((args) => args[0]);
      expect(drawnImages).toContain(fakeKnightPng);
      expect(drawnImages).toContain(fakeElfPng);

      expect(errSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('4) 동일 시트 동시/반복 요청 시 인플라이트 합류 및 메모리 캐시로 실제 로드는 정확히 1회만 수행되어야 한다', async () => {
    let rawFetchCalls = 0;
    const loader = createAtlasLoader({
      loadImage: async (url) => {
        rawFetchCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        if (url.includes('char_dark_hero')) {
          return null; // 404 시뮬레이션
        }
        return { url, naturalWidth: 768, naturalHeight: 512 };
      }
    });

    // 10개 동시 호출 -> 인플라이트 Promise 단일 합류
    const concurrentResults = await Promise.all(
      Array.from({ length: 10 }, () => loader.loadSheet('char_knight_legend'))
    );
    expect(rawFetchCalls).toBe(1);
    for (const r of concurrentResults) {
      expect(r.ok).toBe(true);
      expect(r.state).toBe(ATLAS_LOAD_STATES.READY);
    }

    // 완료 후 재호출 -> 메모리 캐시 즉시 히트 (추가 fetch 0회)
    const cachedRes = await loader.loadSheet('char_knight_legend');
    expect(cachedRes.ok).toBe(true);
    expect(cachedRes.fromCache).toBe(true);
    expect(rawFetchCalls).toBe(1);

    // 실패(404) 시트도 부정 캐시(Negative Cache)되어 반복 404 요청 폭주가 발생하지 않아야 함
    const failBatch = await Promise.all([
      loader.loadSheet('char_dark_hero'),
      loader.loadSheet('char_dark_hero'),
      loader.loadSheet('char_dark_hero')
    ]);
    expect(failBatch[0].ok).toBe(false);
    expect(rawFetchCalls).toBe(2);

    const failCached = await loader.loadSheet('char_dark_hero');
    expect(failCached.ok).toBe(false);
    expect(failCached.fromCache).toBe(true);
    expect(rawFetchCalls).toBe(2);

    const stats = loader.getCacheStats();
    expect(stats.networkFetchCount).toBe(2);
    expect(stats.readySheets).toBe(1);
    expect(stats.fallbackSheets).toBe(1);
    expect(stats.cacheHits).toBeGreaterThanOrEqual(12);

    // invalidateSheet 호출 시에만 명시적으로 핫스왑 재로드 허용
    expect(loader.invalidateSheet('char_knight_legend')).toBe(true);
    await loader.loadSheet('char_knight_legend');
    expect(rawFetchCalls).toBe(3);
  });
});

