import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  CLIFF_BITMASK,
  DECOR_PROP_THEMES,
  buildMapFromDefinition,
  computeCliffAutotileLayer,
  computeDeterministicTileHash,
  generateDeterministicDecorProps,
  isMapTileWalkable
} from '../../src/world/mapGen.js';
import { DEFAULT_CONTENT_DOCS } from '../../src/data/loader.js';
import { GameData } from '../../src/data/gameData.js';
import {
  COMBAT_LOG_MAX_LINES,
  OFFICIAL_CLASS_NAMES,
  buildPartyHudMembersModel,
  classifyUnifiedLogEntry,
  computeOrbVitalMetrics,
  createBoundedLogQueue,
  formatMinimapLocationLabel
} from '../../src/core/hudModel.js';
import {
  MINIMAP_THROTTLE_MS,
  createRendererDomain,
  normalizeMinimapCoord,
  resolveWorldAmbientLightingSpec
} from '../../src/game/renderer.js';
import {
  LAYOUT_MODES,
  applyLayoutModeToRoot,
  cycleUiScalePreset,
  resolveAdaptiveLayoutState,
  resolveEffectiveUiClusterScale,
  resolveModalSplitContract
} from '../../src/ui/layoutMode.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { createFixedWorldClock } from '../../src/core/worldClock.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createStyledRootMock() {
  const attrs = new Map();
  const styles = new Map();
  return {
    setAttribute(k, v) {
      attrs.set(String(k), String(v));
    },
    getAttribute(k) {
      return attrs.has(String(k)) ? attrs.get(String(k)) : null;
    },
    style: {
      setProperty(k, v) {
        styles.set(String(k), String(v));
      },
      getPropertyValue(k) {
        return styles.get(String(k)) || '';
      }
    }
  };
}

describe('[Phase C9] 다크 판타지 오브(Orb) HUD · 원형 미니맵 · 컬러 전투로그 & 2.5D 절벽·유적 지형', () => {
  afterEach(() => {
    PowerSaveManager.exitPowerSave();
    vi.restoreAllMocks();
  });

  it('1) 결정론적 2.5D 절벽 비트마스크·환경 프롭 재현성 및 10개 전 맵 포탈·스폰·성소 제단 이동 가능(walkable) 무결성 검증', () => {
    const rawMaps = DEFAULT_CONTENT_DOCS.maps.maps;
    expect(rawMaps.length).toBe(10);

    for (const mapDef of rawMaps) {
      const builtA = buildMapFromDefinition(mapDef);
      const builtB = buildMapFromDefinition(mapDef);

      // 동일 mapId·시드 호출 시 절벽 비트마스크와 데코 프롭 배치 100% 일치
      expect(builtA.cliffMaskGrid).toEqual(builtB.cliffMaskGrid);
      expect(builtA.cliffKindGrid).toEqual(builtB.cliffKindGrid);
      expect(builtA.cliffTiles).toEqual(builtB.cliffTiles);
      expect(builtA.decorProps).toEqual(builtB.decorProps);

      // 전면 절벽(cliff_front), 능선(cliff_ridge), 측면(cliff_edge) 존재 확인
      const hasFront = builtA.cliffTiles.some((t) => (t.mask & CLIFF_BITMASK.FRONT) !== 0 && t.kind === 'cliff_front');
      const hasRidge = builtA.cliffTiles.some((t) => (t.mask & CLIFF_BITMASK.RIDGE) !== 0);
      const hasEdge = builtA.cliffTiles.some(
        (t) => (t.mask & (CLIFF_BITMASK.EDGE_W | CLIFF_BITMASK.EDGE_E)) !== 0
      );
      expect(hasFront).toBe(true);
      expect(hasRidge).toBe(true);
      expect(hasEdge).toBe(true);

      // 기존 충돌/이동 가능 행렬이 2.5D 메타 산출 전후 단 1타일도 변하지 않음을 검증
      const bareMap = {
        width: builtA.width,
        height: builtA.height,
        size: builtA.size,
        tiles: builtA.tiles,
        props: builtA.props
      };
      let walkableCount = 0;
      for (let ty = 0; ty < builtA.height; ty += 1) {
        for (let tx = 0; tx < builtA.width; tx += 1) {
          const beforeWalk = isMapTileWalkable(bareMap, tx, ty);
          const afterWalk = builtA.isWalkable(tx, ty);
          expect(afterWalk).toBe(beforeWalk);
          if (afterWalk) walkableCount += 1;
        }
      }

      // 비충돌 환경 프롭 밀도(4~7%) 및 비충돌 플래그, 테마 팔레트, 금지 반경(포탈 2.5t / 성소 제단 4t) 준수
      expect(builtA.decorProps.length).toBeGreaterThan(0);
      const density = builtA.decorProps.length / walkableCount;
      expect(density).toBeGreaterThanOrEqual(0.04);
      expect(density).toBeLessThanOrEqual(0.07);

      for (const dp of builtA.decorProps) {
        expect(dp.collidable).toBe(false);
        expect(dp.radius).toBe(0);
        expect(DECOR_PROP_THEMES[dp.theme]).toContain(dp.type);
        for (const pt of builtA.portals) {
          expect(Math.hypot(dp.x - pt.x, dp.y - pt.y)).toBeGreaterThan(2.3);
        }
        if (builtA.altar) {
          expect(Math.hypot(dp.x - builtA.altar.x, dp.y - builtA.altar.y)).toBeGreaterThan(3.8);
        }
      }

      // 스폰 좌표 및 모든 포탈 좌표가 이동 가능(walkable) 상태인지 전수 확인
      expect(builtA.isWalkable(Math.floor(builtA.spawnX), Math.floor(builtA.spawnY))).toBe(true);
      for (const pt of builtA.portals) {
        expect(builtA.isWalkable(Math.floor(pt.x), Math.floor(pt.y))).toBe(true);
      }

      // 몬스터 스폰 영역 중심부 보행 가능 확인
      for (const sz of builtA.spawnZones) {
        const cx = Math.floor(sz.cx);
        const cy = Math.floor(sz.cy);
        const nearWalkable =
          builtA.isWalkable(cx, cy) ||
          builtA.isWalkable(cx + 1, cy) ||
          builtA.isWalkable(cx - 1, cy) ||
          builtA.isWalkable(cx, cy + 1) ||
          builtA.isWalkable(cx, cy - 1);
        expect(nearWalkable).toBe(true);
      }

      // 결의의 성소 중앙 각인의 제단(반경 3.5타일) 내부 이동 가능 무결성 검증
      if (builtA.altar) {
        const ax = Math.floor(builtA.altar.x);
        const ay = Math.floor(builtA.altar.y);
        expect(builtA.isWalkable(ax, ay)).toBe(true);
        let walkableAltarTiles = 0;
        let totalAltarTiles = 0;
        for (let ty = ay - 3; ty <= ay + 3; ty += 1) {
          for (let tx = ax - 3; tx <= ax + 3; tx += 1) {
            if (Math.hypot(tx + 0.5 - builtA.altar.x, ty + 0.5 - builtA.altar.y) <= builtA.altar.radius) {
              totalAltarTiles += 1;
              if (builtA.isWalkable(tx, ty)) walkableAltarTiles += 1;
            }
          }
        }
        expect(totalAltarTiles).toBeGreaterThan(20);
        expect(walkableAltarTiles).toBe(totalAltarTiles);
      }
    }

    // 타일 시드 해시 순수 재현성 확인
    expect(computeDeterministicTileHash('scale_valley', 24, 18, 17)).toBe(
      computeDeterministicTileHash('scale_valley', 24, 18, 17)
    );
    expect(computeCliffAutotileLayer(GameData.MAPS.scale_valley).tiles.length).toBeGreaterThan(0);
    expect(generateDeterministicDecorProps(GameData.MAPS.forgotten_crypt_b1).length).toBeGreaterThan(0);
  });

  it('2) 오브 수위 클램프·위기 맥동, 원형 미니맵 정규화 좌표, 4클래스 파티 카드 및 70줄 FIFO 컬러 로그 순수 헬퍼 검증', () => {
    // 2-A. HP/MP 유리 오브 수위 계산 (0% / 25% 위기 / 50% / 100% / 음수·초과값·0분모 클램프)
    expect(computeOrbVitalMetrics({ cur: 0, max: 200 })).toMatchObject({
      pct: 0,
      heightCss: '0%',
      isCrisis: false,
      isEmpty: true
    });
    expect(computeOrbVitalMetrics({ cur: 40, max: 200 })).toMatchObject({
      pct: 20,
      heightCss: '20%',
      isCrisis: true
    });
    expect(computeOrbVitalMetrics({ cur: 100, max: 200 })).toMatchObject({
      pct: 50,
      heightCss: '50%',
      isCrisis: false
    });
    expect(computeOrbVitalMetrics({ cur: 200, max: 200 })).toMatchObject({
      pct: 100,
      heightCss: '100%',
      isFull: true,
      isCrisis: false
    });
    expect(computeOrbVitalMetrics({ cur: 999, max: 200 }).pct).toBe(100);
    expect(computeOrbVitalMetrics({ cur: -45, max: 200 }).pct).toBe(0);
    expect(computeOrbVitalMetrics({ cur: 50, max: 0 }).pct).toBe(0);

    // 2-B. 원형 미니맵 정규화 좌표 변환 및 하단 공식 지역명·타일 좌표 포맷
    const centerPt = normalizeMinimapCoord({
      wx: 19,
      wy: 19,
      mapWidth: 38,
      mapHeight: 38,
      canvasSize: 124,
      padding: 7
    });
    expect(centerPt.nx).toBeCloseTo(0.5, 3);
    expect(centerPt.ny).toBeCloseTo(0.5, 3);
    expect(centerPt.x).toBeCloseTo(62, 1);
    expect(centerPt.y).toBeCloseTo(62, 1);
    expect(centerPt.clamped).toBe(false);

    // 사각 코너 극단 좌표 입력 시 원형 링 반경 안쪽으로 안전 클램프
    const cornerPt = normalizeMinimapCoord({
      wx: 38,
      wy: 38,
      mapWidth: 38,
      mapHeight: 38,
      canvasSize: 124,
      padding: 7
    });
    expect(cornerPt.clamped).toBe(true);
    expect(Math.hypot(cornerPt.x - 62, cornerPt.y - 62)).toBeLessThanOrEqual(cornerPt.radiusLimit + 0.05);

    const loc = formatMinimapLocationLabel({ mapName: '비늘 골짜기', x: 24.8, y: 18.3 });
    expect(loc).toEqual({
      mapName: '비늘 골짜기',
      tx: 24,
      ty: 18,
      coordText: '24, 18',
      combinedText: '비늘 골짜기 (24, 18)'
    });

    // 2-C. 좌상단 4인 파티 프레임 뷰모델 (4클래스 공식 명칭 및 수호 휘장)
    const partyCards = buildPartyHudMembersModel({
      player: { id: 'c1', nickname: '선봉장', classId: 'knight', level: 52, hp: 900, mp: 180, mapId: 'scale_valley' },
      derivedStats: { maxHp: 1200, maxMp: 240 },
      social: {
        isSanctuaryHolder: true,
        party: { id: 'p1', leader_character_id: 'c1' },
        partyMembers: [
          { character_id: 'c1', name: '선봉장', class_id: 'knight', level: 52, is_leader: true },
          { character_id: 'c2', name: '바람궁수', class_id: 'elf', level: 50 },
          { character_id: 'c3', name: '심연마도', class_id: 'wizard', level: 54 },
          { character_id: 'c4', name: '야간단검', class_id: 'dark', level: 51 },
          { character_id: 'c5', name: '초과인원', class_id: 'knight', level: 40 }
        ]
      },
      onlinePeers: [
        { character_id: 'c2', name: '바람궁수', classId: 'elf', level: 50, hp: 400, maxHp: 800, map: 'scale_valley' },
        { character_id: 'c3', name: '심연마도', classId: 'wizard', level: 54, hp: 600, maxHp: 600, map: 'whisper_isle', isSanctuaryHolder: true }
      ]
    });
    expect(partyCards).toHaveLength(4);
    expect(partyCards.map((c) => c.className)).toEqual([
      OFFICIAL_CLASS_NAMES.knight,
      OFFICIAL_CLASS_NAMES.elf,
      OFFICIAL_CLASS_NAMES.wizard,
      OFFICIAL_CLASS_NAMES.dark
    ]);
    expect(partyCards[0]).toMatchObject({ isSelf: true, isLeader: true, hpPct: 75, isSanctuaryHolder: true });
    expect(partyCards[1]).toMatchObject({ hpPct: 50, sameMap: true });
    expect(partyCards[2]).toMatchObject({ sameMap: false, isSanctuaryHolder: true });

    // 2-D. 카테고리 컬러 로그 분류 및 70줄 상한 FIFO 큐 검증
    const combatEntry = classifyUnifiedLogEntry('치명타! 돌 골렘에게 412 피해 (기절 2.0초)', 'combat');
    expect(combatEntry.prefix).toBe('[전투]');
    expect(combatEntry.segments.some((s) => s.highlightClass === 'log-hl-crit')).toBe(true);
    expect(combatEntry.segments.some((s) => s.highlightClass === 'log-hl-dmg')).toBe(true);

    const lootEntry = classifyUnifiedLogEntry('+1,250 크로니아 및 [별철 원석] 획득!', 'gold');
    expect(lootEntry.prefix).toBe('[획득]');
    expect(lootEntry.segments.some((s) => s.highlightClass === 'log-hl-gold')).toBe(true);

    expect(classifyUnifiedLogEntry('파티 협동 경험치 +30% 적용', 'party').prefix).toBe('[파티]');
    expect(classifyUnifiedLogEntry('결의단 공용 창고에 보급품 입고', 'info').prefix).toBe('[결의단]');
    expect(classifyUnifiedLogEntry('결의의 성소 각인의 제단 점유 시작', 'warn').prefix).toBe('[성소]');

    expect(COMBAT_LOG_MAX_LINES).toBe(70);
    const queue = createBoundedLogQueue();
    for (let i = 1; i <= 85; i += 1) {
      queue.push(`타격 기록 #${i} - 120 피해`, 'combat');
    }
    expect(queue.size()).toBe(70);
    const entries = queue.getEntries();
    expect(entries[0].bodyText).toContain('#16');
    expect(entries[69].bodyText).toContain('#85');
  });

  it('3) 3모드(portrait / square / landscape) 스케일 토큰, 시간대·던전 조명 및 OLED 절전 스킵·10Hz 미니맵 스로틀 검증', () => {
    // 3-A. 3모드 + 저높이 HUD 스케일 토큰(--orb-size, --minimap-size, --hud-scale) 동기화 검증
    const root = createStyledRootMock();

    const land = resolveAdaptiveLayoutState({ width: 1280, height: 720 });
    applyLayoutModeToRoot(root, land);
    expect(land.mode).toBe(LAYOUT_MODES.LANDSCAPE);
    expect(root.getAttribute('data-layout-mode')).toBe('landscape');
    expect(root.style.getPropertyValue('--orb-size')).toBe('72px');
    expect(root.style.getPropertyValue('--minimap-size')).toBe('116px');
    expect(root.style.getPropertyValue('--hud-scale')).toBe('1');

    const square = resolveAdaptiveLayoutState({ width: 800, height: 800 });
    applyLayoutModeToRoot(root, square);
    expect(square.mode).toBe(LAYOUT_MODES.SQUARE);
    expect(root.style.getPropertyValue('--orb-size')).toBe('60px');
    expect(root.style.getPropertyValue('--minimap-size')).toBe('102px');
    expect(Number(root.style.getPropertyValue('--hud-scale'))).toBeCloseTo(0.94, 2);

    const portrait = resolveAdaptiveLayoutState({ width: 390, height: 844 });
    applyLayoutModeToRoot(root, portrait);
    expect(portrait.mode).toBe(LAYOUT_MODES.PORTRAIT);
    expect(root.style.getPropertyValue('--orb-size')).toBe('48px');
    expect(root.style.getPropertyValue('--minimap-size')).toBe('88px');
    expect(root.style.getPropertyValue('--log-visible-lines')).toBe('3');

    const lowLand = resolveAdaptiveLayoutState({ width: 844, height: 390 });
    applyLayoutModeToRoot(root, lowLand);
    expect(lowLand.lowHeight).toBe(true);
    expect(resolveModalSplitContract({ width: 844, height: 390 }).isSplit).toBe(true);
    expect(root.style.getPropertyValue('--orb-size')).toBe('54px');
    expect(root.style.getPropertyValue('--log-visible-lines')).toBe('3');
    expect(Number(root.style.getPropertyValue('--ui-cluster-scale'))).toBeCloseTo(0.72, 2);

    expect(resolveEffectiveUiClusterScale({ layoutState: land, presetId: 'auto' })).toBe(1);
    expect(resolveEffectiveUiClusterScale({ layoutState: portrait, presetId: 'auto' })).toBeCloseTo(0.8, 2);
    expect(resolveEffectiveUiClusterScale({ layoutState: lowLand, presetId: 'xs' })).toBeCloseTo(0.64, 2);
    expect(cycleUiScalePreset('auto')).toBe('xs');
    applyLayoutModeToRoot(root, lowLand, { uiScalePreset: 'xs' });
    expect(Number(root.style.getPropertyValue('--ui-cluster-scale'))).toBeCloseTo(0.64, 2);

    // 3-B. worldClock 연동 다크 판타지 조명 프리셋 검증 (day 0.14 / dusk 0.22 / night·dungeon 0.32 + Halo)
    const daySpec = resolveWorldAmbientLightingSpec('day', 'field', false);
    const duskSpec = resolveWorldAmbientLightingSpec('dusk', 'field', false);
    const nightSpec = resolveWorldAmbientLightingSpec('night', 'field', false);
    const dungeonDaySpec = resolveWorldAmbientLightingSpec('day', 'dungeon', false);

    expect(daySpec.vignetteAlpha).toBe(0.14);
    expect(daySpec.needsWarmHalo).toBe(false);
    expect(duskSpec.vignetteAlpha).toBe(0.22);
    expect(duskSpec.needsWarmHalo).toBe(true);
    expect(nightSpec.vignetteAlpha).toBe(0.32);
    expect(nightSpec.needsWarmHalo).toBe(true);
    expect(dungeonDaySpec.vignetteAlpha).toBe(0.32);
    expect(dungeonDaySpec.needsWarmHalo).toBe(true);

    // 3-C. OLED 절전 모드(powerSave) 활성 시 미니맵·조명 연산 즉시 스킵 & 10Hz(100ms) 미니맵 스로틀 검증
    const worldFillSpy = vi.fn();
    const miniFillSpy = vi.fn();
    const mockWorldCtx = {
      imageSmoothingEnabled: true,
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: worldFillSpy,
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
    };
    const mockMiniCtx = {
      imageSmoothingEnabled: true,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      save: vi.fn(),
      restore: vi.fn(),
      clearRect: vi.fn(),
      fillRect: miniFillSpy,
      beginPath: vi.fn(),
      arc: vi.fn(),
      clip: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn()
    };

    const state = {
      canvas: { width: 800, height: 480 },
      ctx: mockWorldCtx,
      minimapCanvas: { width: 124, height: 124 },
      minimapCtx: mockMiniCtx,
      worldClock: createFixedWorldClock('night', 0.5),
      player: { id: 'p1', mapId: 'scale_valley', x: 18.4, y: 20.2, buffs: {} },
      monsters: []
    };
    const renderer = createRendererDomain({ state, actions: {} });

    PowerSaveManager.enterPowerSave(10_000);
    expect(renderer.renderTorchLightingAndVignette(GameData.MAPS.scale_valley)).toBe(false);
    expect(renderer.renderMinimap(10_000)).toBe(false);
    expect(worldFillSpy).not.toHaveBeenCalled();
    expect(miniFillSpy).not.toHaveBeenCalled();

    PowerSaveManager.exitPowerSave();
    expect(renderer.renderTorchLightingAndVignette(GameData.MAPS.scale_valley)).toBe(true);
    expect(worldFillSpy).toHaveBeenCalled();

    expect(MINIMAP_THROTTLE_MS).toBe(100);
    expect(renderer.renderMinimap(20_000)).toBe(true);
    const firstMiniCalls = miniFillSpy.mock.calls.length;
    expect(firstMiniCalls).toBeGreaterThan(0);

    // 100ms 미만(40ms 경과) 재호출 시 스로틀 스킵
    expect(renderer.renderMinimap(20_040)).toBe(false);
    expect(miniFillSpy.mock.calls.length).toBe(firstMiniCalls);

    // 100ms 이상(20_105ms) 경과 시 정상 갱신
    expect(renderer.renderMinimap(20_105)).toBe(true);
    expect(miniFillSpy.mock.calls.length).toBeGreaterThan(firstMiniCalls);

    // 3-D. DOM / CSS 하위 호환 및 무바이너리 계약 확인
    const htmlSrc = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/style.css'), 'utf8');
    for (const requiredId of [
      'id="orbHpVessel"',
      'id="orbHpFill"',
      'id="orbMpVessel"',
      'id="orbMpFill"',
      'id="orbHeroIdentity"',
      'id="hudHpBarText"',
      'id="hudMpBarText"',
      'id="hudExpFill"',
      'id="hudExpText"',
      'id="quickslotsBar"',
      'id="hudPartyFrames"',
      'id="minimapCanvas"',
      'id="minimapZoneName"',
      'id="minimapCoordText"',
      'id="systemLogBox"',
      'id="systemLogList"',
      'id="btnToggleLog"'
    ]) {
      expect(htmlSrc).toContain(requiredId);
    }
    expect(cssSrc).toContain('rgba(14, 13, 12, 0.76)');
    expect(cssSrc).toContain('--orb-size');
    expect(cssSrc).toContain('--minimap-size');
    expect(cssSrc).toContain('--hud-scale');
  });
});
