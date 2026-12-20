import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { VALTRA_PALETTE_32, isPaletteHex } from '../../src/ui/palette.js';
import {
  UI_FALLBACK_ICON_KEY,
  UI_GAUGE_SPECS,
  UI_ICON_KEYS,
  UI_ICON_SIZE,
  UI_NINESLICE_SPECS,
  calcContrastRatio,
  clearUiAtlasCache,
  createUiAtlas,
  drawUiIconToCanvas,
  getOrBakeUiAtlas,
  getUiIcon,
  mountPixelIconInElement,
  resolveRaritySlotFrameId
} from '../../src/gfx/uiAtlas.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createMockCanvas(width = 64, height = 64) {
  const fillCalls = [];
  const drawCalls = [];
  const ctx = {
    canvas: null,
    imageSmoothingEnabled: true,
    fillStyle: '',
    clearRect: vi.fn(),
    fillRect: vi.fn((x, y, w, h) => {
      fillCalls.push({
        x,
        y,
        w,
        h,
        fillStyle: ctx.fillStyle,
        smoothing: ctx.imageSmoothingEnabled
      });
    }),
    drawImage: vi.fn((...args) => {
      drawCalls.push({ args, smoothing: ctx.imageSmoothingEnabled });
    }),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn()
  };
  const canvas = {
    width,
    height,
    style: {},
    fillCalls,
    drawCalls,
    ctx,
    getContext: vi.fn((mode) => (mode === '2d' ? ctx : null)),
    toDataURL: vi.fn(() => `data:image/png;base64,MOCK_${width}x${height}`)
  };
  ctx.canvas = canvas;
  return canvas;
}

describe('[P6-5] 32색 다크 판타지 9-Slice 컴팩트 UI 스킨 및 16x16 픽셀 아이콘 아틀라스', () => {
  afterEach(() => {
    clearUiAtlasCache();
    vi.restoreAllMocks();
  });

  it('1) 32색 팔레트 무결성: 임의 HEX/RGB 하드코딩이 없어야 하며 모든 UI 텍스처·아이콘이 VALTRA_PALETTE_32만 사용해야 한다', () => {
    const uiAtlasSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/gfx/uiAtlas.js'), 'utf8');
    expect(uiAtlasSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(uiAtlasSrc).not.toMatch(/\brgba?\s*\(/i);

    const bakedSurfaces = [];
    const atlas = createUiAtlas({
      createCanvas: (w, h) => {
        const c = createMockCanvas(w, h);
        bakedSurfaces.push(c);
        return c;
      }
    });

    const compliance = atlas.validateAllPaletteCompliance();
    expect(compliance.valid).toBe(true);
    expect(compliance.violations).toHaveLength(0);
    expect(compliance.checkedPixels).toBeGreaterThan(15000);

    for (const color of compliance.usedColors) {
      expect(isPaletteHex(color)).toBe(true);
      expect(VALTRA_PALETTE_32).toContain(color);
    }

    const bakeStats = atlas.bakeAll();
    expect(bakeStats.bakedSheets).toBe(bakeStats.totalSheets);
    expect(bakedSurfaces.length).toBeGreaterThanOrEqual(15);

    for (const surface of bakedSurfaces) {
      expect(surface.ctx.imageSmoothingEnabled).toBe(false);
      for (const fc of surface.fillCalls) {
        expect(isPaletteHex(fc.fillStyle)).toBe(true);
        expect(Number.isInteger(fc.x)).toBe(true);
        expect(Number.isInteger(fc.y)).toBe(true);
      }
    }
  });

  it('2) 16x16 아이콘 아틀라스: 장비 11종·items.json 전 품목·HUD/탭/자동버프 아이콘이 등록되고 미등록 키는 안전 폴백되어야 한다', () => {
    expect(UI_ICON_SIZE).toBe(16);
    expect(UI_ICON_KEYS.length).toBeGreaterThanOrEqual(55);

    // A. 필수 무기/방어구/장신구 11종 아키타입 확인
    const requiredEquipIcons = [
      'sword',
      'dagger',
      'bow',
      'staff',
      'helm',
      'armor',
      'shield',
      'cloak',
      'boots',
      'ring',
      'necklace'
    ];
    for (const key of requiredEquipIcons) {
      const icon = getUiIcon(key);
      expect(icon.isFallback).toBe(false);
      expect(icon.sw).toBe(16);
      expect(icon.sh).toBe(16);
      expect(icon.matrix).toHaveLength(16);
    }

    // B. data/items.json 전 아이템(소모품·두루마리·재료·무기·방어구) 매핑 확인
    const itemsJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/items.json'), 'utf8'));
    expect(itemsJson.items.length).toBeGreaterThanOrEqual(45);
    for (const item of itemsJson.items) {
      const bySprite = getUiIcon(item.sprite);
      expect(bySprite.isFallback).toBe(false);
      expect(bySprite.sw).toBe(16);
      expect(bySprite.sh).toBe(16);

      let opaquePixels = 0;
      for (const row of bySprite.matrix) {
        expect(row).toHaveLength(16);
        for (const ch of row) {
          if (ch !== '.') opaquePixels += 1;
        }
      }
      expect(opaquePixels).toBeGreaterThanOrEqual(24);
    }

    // C. 핵심 소모품 ID 별칭 및 HUD·탭·자동버프 ON/OFF 인디케이터 아이콘 확인
    const requiredHudAndConsumableKeys = [
      'red_potion',
      'haste_potion',
      'poly_scroll',
      'return_scroll',
      'weapon_scroll',
      'armor_scroll',
      'blessed_scroll',
      'ui_attack',
      'ui_skill',
      'ui_auto_hunt',
      'ui_auto_green_on',
      'ui_auto_green_off',
      'ui_auto_poly_on',
      'ui_auto_poly_off',
      'ui_inventory',
      'ui_shop',
      'ui_stats',
      'ui_worldmap',
      'ui_currency'
    ];
    for (const key of requiredHudAndConsumableKeys) {
      const icon = getUiIcon(key);
      expect(icon.isFallback).toBe(false);
      expect(icon.sw).toBe(16);
      expect(icon.sh).toBe(16);
    }
    expect(getUiIcon('ui_auto_green_on').matrix).not.toEqual(getUiIcon('ui_auto_green_off').matrix);
    expect(getUiIcon('ui_auto_poly_on').matrix).not.toEqual(getUiIcon('ui_auto_poly_off').matrix);

    // D. 미등록/비정상 키 입력 시 런타임 예외 없이 기본 픽셀 폴백 프레임 반환 및 캔버스 드로우 동작 확인
    for (const badKey of ['unknown_custom_key_999', '', '   ', null, undefined, 42, {}]) {
      const fb = getUiIcon(badKey);
      expect(fb.isFallback).toBe(true);
      expect(fb.resolvedKey).toBe(UI_FALLBACK_ICON_KEY);
      expect(fb.sw).toBe(16);
      expect(fb.sh).toBe(16);

      const targetCvs = createMockCanvas(32, 32);
      expect(() => drawUiIconToCanvas(targetCvs, badKey)).not.toThrow();
      expect(drawUiIconToCanvas(targetCvs, badKey)).toBe(true);
      expect(targetCvs.ctx.imageSmoothingEnabled).toBe(false);
    }
  });

  it('3) 9-Slice 프레임 메타데이터, 모서리 비왜곡 정수 스냅 드로잉 및 등급별 슬롯 매핑이 유효해야 한다', () => {
    const atlas = getOrBakeUiAtlas({
      createCanvas: (w, h) => createMockCanvas(w, h)
    });

    const requiredFrames = [
      'modal_panel',
      'hud_bar',
      'slot_common',
      'slot_uncommon',
      'slot_rare',
      'slot_hero',
      'slot_legend',
      'button_default',
      'button_active',
      'button_danger',
      'button_disabled',
      'gauge_track'
    ];

    for (const frameId of requiredFrames) {
      expect(UI_NINESLICE_SPECS[frameId]).toBeDefined();
      const meta = atlas.getNineSliceMeta(frameId);
      expect(meta.valid).toBe(true);
      expect(meta.centerWidth).toBeGreaterThan(0);
      expect(meta.centerHeight).toBeGreaterThan(0);
    }

    expect(resolveRaritySlotFrameId('common')).toBe('slot_common');
    expect(resolveRaritySlotFrameId('uncommon')).toBe('slot_uncommon');
    expect(resolveRaritySlotFrameId('rare')).toBe('slot_rare');
    expect(resolveRaritySlotFrameId('unique')).toBe('slot_hero');
    expect(resolveRaritySlotFrameId('hero')).toBe('slot_hero');
    expect(resolveRaritySlotFrameId('legendary')).toBe('slot_legend');
    expect(resolveRaritySlotFrameId('legend')).toBe('slot_legend');

    // 모바일(슬림 폴드 280x420) 및 데스크톱(640x480) 크기 모두에서 4코너(8x8) 원본 비율 왜곡 없음 검증
    const dstCanvas = createMockCanvas(800, 600);
    expect(atlas.drawNineSlice(dstCanvas.ctx, 'modal_panel', 12.4, 18.6, 280.3, 420.7)).toBe(true);
    expect(dstCanvas.ctx.imageSmoothingEnabled).toBe(false);
    expect(dstCanvas.drawCalls).toHaveLength(9);

    // 첫 4개 drawImage 호출은 4개 모서리이며 소스(sw,sh)와 대상(dw,dh) 모두 정확히 8x8 정수여야 함
    for (let i = 0; i < 4; i += 1) {
      const [, , , sw, sh, dx, dy, dw, dh] = dstCanvas.drawCalls[i].args;
      expect([sw, sh]).toEqual([8, 8]);
      expect([dw, dh]).toEqual([8, 8]);
      expect(Number.isInteger(dx)).toBe(true);
      expect(Number.isInteger(dy)).toBe(true);
    }
    for (const call of dstCanvas.drawCalls) {
      for (let a = 1; a <= 8; a += 1) {
        expect(Number.isInteger(call.args[a])).toBe(true);
      }
    }
  });

  it('4) HP / MP / EXP 16비트 세그먼트 게이지 명암비(>= 4.5:1), CSS 스킨 변수 바인딩 및 컴팩트 뷰포트 무결성을 보장해야 한다', () => {
    for (const kind of ['hp', 'mp', 'exp']) {
      const spec = UI_GAUGE_SPECS[kind];
      const bodyContrast = calcContrastRatio(spec.textColor, spec.bodyColor);
      const outlineContrast = calcContrastRatio(spec.textColor, spec.textOutlineColor);
      expect(bodyContrast).toBeGreaterThanOrEqual(4.5);
      expect(outlineContrast).toBeGreaterThanOrEqual(15);
    }

    const atlas = getOrBakeUiAtlas({
      createCanvas: (w, h) => createMockCanvas(w, h)
    });
    const gaugeCanvas = createMockCanvas(240, 40);
    expect(atlas.drawPixelGauge(gaugeCanvas.ctx, 'hp', 4.2, 6.8, 160.4, 14.2, 0.65)).toBe(true);
    expect(gaugeCanvas.ctx.imageSmoothingEnabled).toBe(false);

    // CSS 변수 바인딩 및 DOM 픽셀 아이콘 마운트 검증
    const cssProps = new Map();
    const fakeDoc = {
      documentElement: {
        style: {
          setProperty: (k, v) => cssProps.set(k, v)
        }
      }
    };
    expect(atlas.applyUiSkinCssVariables(fakeDoc)).toBe(true);
    expect(cssProps.get('--ui-9s-modal')).toContain('data:image/png');
    expect(cssProps.get('--ui-9s-hud')).toContain('data:image/png');
    expect(cssProps.get('--ui-9s-slot-legend')).toContain('data:image/png');
    expect(cssProps.get('--ui-gauge-hp')).toContain('data:image/png');
    expect(cssProps.get('--ui-gauge-mp')).toContain('data:image/png');
    expect(cssProps.get('--ui-gauge-exp')).toContain('data:image/png');

    // mountPixelIconInElement 재호출 시 자식 캔버스 중복 생성 없이 아이콘만 갱신되는지 확인
    const savedDoc = globalThis.document;
    globalThis.document = {
      createElement: (tag) =>
        tag === 'canvas'
          ? Object.assign(createMockCanvas(16, 16), { setAttribute: vi.fn(), className: '' })
          : {}
    };
    try {
      const holder = {
        textContent: '🧪',
        children: [],
        querySelector(sel) {
          return sel === 'canvas.ui-px-icon'
            ? this.children.find((c) => c.className === 'ui-px-icon') || null
            : null;
        },
        appendChild(el) {
          this.children.push(el);
        }
      };
      const firstCvs = mountPixelIconInElement(holder, 'ui_auto_green_off', 12);
      const secondCvs = mountPixelIconInElement(holder, 'ui_auto_green_on', 12);
      expect(firstCvs).toBe(secondCvs);
      expect(holder.children).toHaveLength(1);
      expect(firstCvs.style.width).toBe('12px');
    } finally {
      if (savedDoc === undefined) delete globalThis.document;
      else globalThis.document = savedDoc;
    }

    // 컴팩트 HUD 높이 변수 및 포인터 통과 스타일 무결성 재확인
    const cssText = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/style.css'), 'utf8');
    expect(cssText).toContain('--hud-top-safe: 76px;');
    expect(cssText).toContain('--hud-bottom-h: 64px;');
    expect(cssText).toContain('image-rendering: pixelated;');
  });
});
