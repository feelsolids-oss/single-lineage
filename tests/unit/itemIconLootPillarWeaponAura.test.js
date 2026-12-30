import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  ITEM_ICON_CELL_SIZE,
  ITEM_ICON_COLUMNS,
  ITEM_ICON_RELATIVE_PATH,
  ITEM_ICON_SHEET_HEIGHT,
  ITEM_ICON_SHEET_WIDTH,
  ItemIconAtlas,
  createItemIconAtlas
} from '../../src/gfx/itemIconAtlas.js';
import {
  UI_ICON_KEYS,
  clearUiAtlasCache,
  drawUiIconToCanvas,
  resolveUiIconKey
} from '../../src/gfx/uiAtlas.js';
import {
  drawLootPillarEffect,
  drawWeaponBladeAura,
  resolveLootPillarVisualSpec,
  resolveWeaponBladeAuraSpec
} from '../../src/gfx/lootAndAuraFx.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRemotePlayersTracker } from '../../src/game/remotePlayers.js';
import { createPresenceManager } from '../../src/net/presence.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

function createMockCtx() {
  const drawImageCalls = [];
  const fillRectCalls = [];
  const strokeCalls = [];
  const fillTextCalls = [];
  return {
    canvas: { width: 1280, height: 720 },
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    font: '12px sans-serif',
    textAlign: 'left',
    drawImageCalls,
    fillRectCalls,
    strokeCalls,
    fillTextCalls,
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(() => strokeCalls.push({ strokeStyle: '#stroke' })),
    setLineDash: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillText: vi.fn((text, x, y) => fillTextCalls.push({ text: String(text), x, y })),
    strokeText: vi.fn(),
    measureText: vi.fn((text) => ({ width: String(text || '').length * 7 })),
    fillRect: vi.fn((...args) => fillRectCalls.push(args)),
    strokeRect: vi.fn(),
    clearRect: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    drawImage: vi.fn((...args) => drawImageCalls.push(args))
  };
}

describe('[Track B 2순위] 고디테일 32x32 아이템 아이콘 통합 아틀라스 · 영웅/전설 드롭 빛기둥 · 고강화 무기 검기 오라', () => {
  afterEach(() => {
    ItemIconAtlas.clearCache();
    clearUiAtlasCache();
    vi.restoreAllMocks();
  });

  it('1) public/sprites/items/item_icons_atlas.png(512x320)가 실존하고 148종 아이콘 및 data/items.json 91종이 중복 없는 32x32 셀로 매핑되어야 한다', () => {
    const absPath = path.join(REPO_ROOT, 'public', ITEM_ICON_RELATIVE_PATH);
    expect(fs.existsSync(absPath)).toBe(true);
    expect(readPngDimensions(absPath)).toEqual({
      width: ITEM_ICON_SHEET_WIDTH,
      height: ITEM_ICON_SHEET_HEIGHT
    });
    expect(ITEM_ICON_CELL_SIZE).toBe(32);
    expect(ITEM_ICON_COLUMNS).toBe(16);

    const seenCoords = new Set();
    for (const key of UI_ICON_KEYS) {
      const rect = ItemIconAtlas.getCellRect(key);
      expect(rect).not.toBeNull();
      expect(rect.isFallback).toBe(false);
      expect(rect.sw).toBe(32);
      expect(rect.sh).toBe(32);
      expect(rect.sx + rect.sw).toBeLessThanOrEqual(ITEM_ICON_SHEET_WIDTH);
      expect(rect.sy + rect.sh).toBeLessThanOrEqual(ITEM_ICON_SHEET_HEIGHT);
      const coordId = `${rect.sx},${rect.sy}`;
      expect(seenCoords.has(coordId)).toBe(false);
      seenCoords.add(coordId);
    }

    const itemsJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/items.json'), 'utf8'));
    expect(itemsJson.items.length).toBeGreaterThanOrEqual(91);
    for (const item of itemsJson.items) {
      const rect = ItemIconAtlas.getCellRect(item.sprite || item.id);
      expect(rect).not.toBeNull();
      expect(rect.isFallback).toBe(false);
    }
  });

  it('2) 비동기 아이콘 시트 로더는 중복 요청을 합류시키고, 로드 전 16x16 절차적 폴백 -> 로드 완료 즉시 라이브 DOM 캔버스를 32x32 고디테일로 자동 갱신해야 한다', async () => {
    let fetchCount = 0;
    const fakeSheet = { id: 'png_items_512x320', naturalWidth: 512, naturalHeight: 320 };
    const customLoader = createItemIconAtlas({
      iconKeys: UI_ICON_KEYS,
      resolveKey: resolveUiIconKey,
      loadImage: async () => {
        fetchCount += 1;
        return { ok: true, image: fakeSheet };
      }
    });

    const [r1, r2, r3] = await Promise.all([
      customLoader.loadSheet(),
      customLoader.loadSheet(),
      customLoader.loadSheet()
    ]);
    expect(fetchCount).toBe(1);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);

    // 전역 공유 ItemIconAtlas: 미로드 상태에서 DOM 캔버스 드로우 시 절차적 폴백 실행 -> 서피스 등록 즉시 32x32 재렌더링
    const domCtx = createMockCtx();
    const domCvs = {
      width: 32,
      height: 32,
      isConnected: true,
      getContext: (mode) => (mode === '2d' ? domCtx : null)
    };

    expect(drawUiIconToCanvas(domCvs, 'sword_flame')).toBe(true);
    expect(domCtx.drawImageCalls.some((c) => c[0] === fakeSheet)).toBe(false);
    expect(domCtx.fillRectCalls.length).toBeGreaterThan(0);

    // 외부 512x320 PNG 로드 완료 시 자동 재렌더링 발동 확인
    expect(ItemIconAtlas.registerLoadedSurface(fakeSheet)).toBe(true);
    const swordFlameRect = ItemIconAtlas.getCellRect('sword_flame');
    const upgradedCall = domCtx.drawImageCalls.find((c) => c[0] === fakeSheet);
    expect(upgradedCall).toBeDefined();
    expect(upgradedCall).toEqual([
      fakeSheet,
      swordFlameRect.sx,
      swordFlameRect.sy,
      32,
      32,
      0,
      0,
      32,
      32
    ]);
    expect(domCtx.imageSmoothingEnabled).toBe(false);

    // 잘못된 해상도 서피스는 거부하고 안전하게 폴백 상태로 전환
    expect(customLoader.registerLoadedSurface({ naturalWidth: 64, naturalHeight: 64 })).toBe(false);
    expect(customLoader.isReady()).toBe(false);
  });

  it('3) 영웅/전설 드롭 빛기둥 규격 및 필드 드롭 고디테일 아이콘·초기 충격파·절전 생략이 정확히 동작해야 한다', () => {
    const commonSpec = resolveLootPillarVisualSpec({ rarity: 'common', age: 0.1 }, 1.0);
    const rareSpec = resolveLootPillarVisualSpec({ rarity: 'rare', age: 0.1 }, 1.0);
    const heroSpec = resolveLootPillarVisualSpec({ rarity: 'hero', age: 0.1 }, 1.0);
    const legendSpec = resolveLootPillarVisualSpec({ rarity: 'legend', age: 0.1 }, 1.0);

    expect(commonSpec.active).toBe(false);
    expect(rareSpec.active).toBe(true);
    expect(heroSpec.active).toBe(true);
    expect(legendSpec.active).toBe(true);
    expect(legendSpec.beamHeight).toBeGreaterThan(heroSpec.beamHeight);
    expect(heroSpec.beamHeight).toBeGreaterThan(rareSpec.beamHeight);
    expect(legendSpec.moteCount).toBeGreaterThan(heroSpec.moteCount);
    expect(legendSpec.surgeRatio).toBeGreaterThan(0);

    const psCtx = createMockCtx();
    expect(
      drawLootPillarEffect(psCtx, { rarity: 'legend', age: 0.1 }, 400, 300, { powerSave: true })
    ).toMatchObject({ drawn: false, skippedByPowerSave: true });
    expect(psCtx.fillRectCalls).toHaveLength(0);

    // entities.spawnGroundDrop 호출 시 영웅/전설 드롭은 로컬 loot_drop_pillar 버스트를 생성
    const entityState = {
      player: { id: 'p1', mapId: 'black_scale_canyon', x: 18, y: 18 },
      groundDrops: [],
      groundEffects: [],
      mapDropsByMap: {},
      actorState: { facing: 1, pose: 'idle' }
    };
    const entities = createEntitiesDomain({ state: entityState, actions: {} });
    entities.spawnGroundDrop({
      kind: 'material',
      itemId: 'archwyrm_flame_heart',
      iconType: 'mat_archwyrm_flame_heart',
      name: '고룡의 업화 심장',
      rarity: 'legend',
      x: 18.4,
      y: 18.2
    });
    expect(entityState.groundEffects).toHaveLength(1);
    expect(entityState.groundEffects[0]).toMatchObject({
      type: 'loot_drop_pillar',
      rarity: 'legend'
    });

    // renderer.renderWorld에서 바닥 전설 드롭이 외부 32x32 아이콘 + 빛기둥으로 렌더링되는지 확인
    const fakeSheet = { id: 'png_items_world', naturalWidth: 512, naturalHeight: 320 };
    ItemIconAtlas.registerLoadedSurface(fakeSheet);
    const worldCtx = createMockCtx();
    const renderState = {
      ctx: worldCtx,
      canvas: worldCtx.canvas,
      worldTime: 0.5,
      lastWallTickAt: 1000,
      monsters: [],
      groundDrops: entityState.groundDropsByMap.get('black_scale_canyon'),
      groundEffects: entityState.groundEffects,
      projectiles: [],
      floatTexts: [],
      slashEffects: [],
      player: {
        id: 'p1',
        nickname: '발트라용사',
        classId: 'knight',
        level: 58,
        mapId: 'black_scale_canyon',
        x: 18,
        y: 18,
        hp: 1200
      },
      derivedStats: { atkSpeedMult: 1, moveSpeedMult: 1, weaponEnchant: 15, maxHp: 1200 },
      actorState: { pose: 'idle', animTimer: 0, attackAnimTimer: 0, castAnimTimer: 0, facing: 1, hitFlashTimer: 0 }
    };

    const renderer = createRendererDomain({ state: renderState });
    renderer.updateCamera(0.016);
    renderer.renderWorld();

    const heartRect = ItemIconAtlas.getCellRect('mat_archwyrm_flame_heart');
    const dropIconCall = worldCtx.drawImageCalls.find(
      (c) => c[0] === fakeSheet && c[1] === heartRect.sx && c[2] === heartRect.sy
    );
    expect(dropIconCall).toBeDefined();
    expect(dropIconCall.slice(7, 9)).toEqual([28, 28]);
  });

  it('4) 고강화(+7~+30) 무기 검기 오라 5단계 진화·4직업 형상·원격 Presence 동기화 및 12타일 AOI 컬링이 정상 동작해야 한다', () => {
    expect(resolveWeaponBladeAuraSpec({ weaponEnchant: 6 }).active).toBe(false);
    expect(resolveWeaponBladeAuraSpec({ weaponEnchant: 7, classId: 'knight' })).toMatchObject({
      active: true,
      tier: 'azure_frost',
      weaponArchetype: 'greatsword',
      hasTipCrossFlare: false
    });
    expect(resolveWeaponBladeAuraSpec({ weaponEnchant: 8, classId: 'elf' })).toMatchObject({
      active: true,
      tier: 'crimson_ember',
      weaponArchetype: 'longbow'
    });
    expect(resolveWeaponBladeAuraSpec({ weaponEnchant: 9, classId: 'wizard' })).toMatchObject({
      active: true,
      tier: 'golden_radiance',
      weaponArchetype: 'staff',
      hasTipCrossFlare: true
    });
    expect(resolveWeaponBladeAuraSpec({ weaponEnchant: 12, classId: 'dark' })).toMatchObject({
      active: true,
      tier: 'arcane_phantom',
      weaponArchetype: 'twinblade',
      hasDualWave: true
    });
    expect(resolveWeaponBladeAuraSpec({ weaponEnchant: 18, classId: 'knight' })).toMatchObject({
      active: true,
      tier: 'mythic_archon',
      hasTipCrossFlare: true,
      hasFootResonance: true,
      hasDualWave: true
    });

    const auraCtx = createMockCtx();
    const resDual = drawWeaponBladeAura(auraCtx, {
      weaponEnchant: 16,
      classId: 'dark',
      drawX: 420,
      drawY: 340,
      facing: 1,
      worldTime: 1.2,
      actionKey: 'attack',
      attackProgress: 0.5,
      powerSave: false
    });
    expect(resDual).toMatchObject({
      drawn: true,
      tier: 'mythic_archon',
      weaponArchetype: 'twinblade'
    });
    expect(auraCtx.strokeCalls.length).toBeGreaterThanOrEqual(6);

    // PresenceManager -> RemotePlayers 경량 weaponEnchant 메타 동기화 및 원격 검기/이름표 배지 검증
    let presenceState = {};
    const fakeRt = {
      on: () => () => {},
      getCurrentMapId: () => 'sanctuary_citadel',
      getPresenceState: () => presenceState,
      trackPresence: vi.fn(async () => true),
      untrackPresence: vi.fn(async () => true)
    };
    const pm = createPresenceManager(fakeRt);
    pm.attach({
      roomCode: '1234',
      mapId: 'sanctuary_citadel',
      characterId: 'self_1',
      initialProfile: { name: '나', classId: 'knight', level: 60, weaponEnchant: 10 }
    });

    presenceState = {
      peer_near: [
        {
          character_id: 'peer_near',
          name: '심연검성',
          classId: 'dark',
          level: 59,
          map: 'sanctuary_citadel',
          x: 20,
          y: 20,
          weaponEnchant: 15,
          ts: 2000
        }
      ],
      peer_far: [
        {
          character_id: 'peer_far',
          name: '원거리궁수',
          classId: 'elf',
          level: 55,
          map: 'sanctuary_citadel',
          x: 36,
          y: 36,
          weaponEnchant: 12,
          ts: 2000
        }
      ]
    };

    pm.touchPeer('peer_near', presenceState.peer_near[0], 2000);
    pm.touchPeer('peer_far', presenceState.peer_far[0], 2000);
    const online = pm.getOnlineList(2000);
    expect(online.find((p) => p.character_id === 'peer_near')?.weaponEnchant).toBe(15);

    const remoteTracker = createRemotePlayersTracker();
    remoteTracker.setActiveMap('sanctuary_citadel');
    remoteTracker.setAoiOrigin({ x: 19, y: 19 }, 12, 2000);
    remoteTracker.syncFromPresence(online, 'self_1', 2000);

    expect(remoteTracker.getPeerMetadata('peer_near')?.weaponEnchant).toBe(15);
    expect(remoteTracker.getPeerMetadata('peer_near')?.inAoi).toBe(true);
    expect(remoteTracker.getPeerMetadata('peer_far')?.inAoi).toBe(false);

    const rCtx = createMockCtx();
    const renderables = remoteTracker.collectRenderables(
      'sanctuary_citadel',
      (wx, wy) => ({ sx: 500 + (wx - 19) * 40, sy: 360 + (wy - 19) * 20, iy: wx + wy }),
      rCtx,
      2150,
      { origin: { x: 19, y: 19 }, radius: 12, zoom: 1 }
    );
    expect(renderables).toHaveLength(1);
    renderables[0].draw();
    expect(rCtx.fillTextCalls.some((c) => c.text.includes('[+15] Lv.59 심연검성'))).toBe(true);
    expect(rCtx.strokeCalls.length).toBeGreaterThanOrEqual(4);

    pm.detach();
  });
});
