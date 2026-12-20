/* ==========================================================================
   spriteAtlas.js - 결정론적 16비트 픽셀 아틀라스 베이커 & O(1) 프레임 레지스트리
   - 팔레트 인덱스 행렬 / 글리프 문자열 그리드 -> 오프스크린 캔버스 1회 프리베이킹
   - 외부 이미지 아틀라스 로더 통합, VALTRA_PALETTE_32 무결성 검증, 헤드리스 안전 폴백
   ========================================================================== */

import {
  DEFAULT_GLYPH_TO_INDEX,
  SPRITE_STANDARDS,
  VALTRA_PALETTE_INDEX,
  getPaletteIndex
} from './palette.js';
import {
  CHARACTER_SPRITE_IDS,
  CHARACTER_SPRITE_META,
  CLASS_SPRITE_DEFS,
  PLAYER_CLASS_IDS,
  POLYMORPH_ARCHETYPE_ID,
  POLYMORPH_SPRITE_ID,
  isPolymorphBuffActive,
  registerClassSprites,
  resolveCharacterSheetId,
  resolveCharacterSpriteState
} from './classSprites.js';

const LEFT_LIKE_DIRS = new Set(['left', 'sw', 'nw']);
const ALL_NORMALIZED_DIRS = Object.freeze([
  'right',
  'left',
  'down',
  'up',
  'se',
  'sw',
  'ne',
  'nw'
]);

export function normalizeSpriteDirection(direction) {
  if (typeof direction === 'number') {
    return direction < 0 ? 'left' : 'right';
  }
  if (typeof direction === 'string') {
    const d = direction.trim().toLowerCase();
    if (d === '-1' || d === 'left' || d === 'w' || d === 'west') return 'left';
    if (d === '1' || d === 'right' || d === 'e' || d === 'east') return 'right';
    if (d === 'down' || d === 's' || d === 'south' || d === 'front') return 'down';
    if (d === 'up' || d === 'n' || d === 'north' || d === 'back') return 'up';
    if (d === 'se' || d === 'sw' || d === 'ne' || d === 'nw') return d;
  }
  return 'right';
}

function buildResolvedGlyphTable(glyphMap) {
  const table = new Map(Object.entries(DEFAULT_GLYPH_TO_INDEX));
  const violations = [];

  if (glyphMap && typeof glyphMap === 'object') {
    for (const [glyph, token] of Object.entries(glyphMap)) {
      if (typeof glyph !== 'string' || glyph.length !== 1) {
        violations.push({
          x: -1,
          y: -1,
          value: glyph,
          reason: `Glyph key must be a single character, received "${String(glyph)}"`
        });
        continue;
      }
      const idx = getPaletteIndex(token);
      if (idx < 0 || idx > 32) {
        violations.push({
          x: -1,
          y: -1,
          value: token,
          reason: `Glyph "${glyph}" maps to non-palette token "${String(token)}"`
        });
        continue;
      }
      table.set(glyph, idx);
    }
  }

  return { table, violations };
}

function parseSingleFrameMatrix(frameInput, options = {}) {
  const {
    glyphTable = new Map(Object.entries(DEFAULT_GLYPH_TO_INDEX)),
    expectedWidth = null,
    expectedHeight = null,
    contextMeta = {}
  } = options;

  const violations = [];
  const usedIndices = new Set();
  let checkedPixels = 0;

  if (!Array.isArray(frameInput) || frameInput.length === 0) {
    violations.push({
      ...contextMeta,
      x: 0,
      y: 0,
      value: frameInput,
      reason: 'Frame pixel grid must be a non-empty array of rows'
    });
    return { matrix: [], width: 0, height: 0, checkedPixels, usedIndices, violations };
  }

  const height = frameInput.length;
  if (expectedHeight !== null && height !== expectedHeight) {
    violations.push({
      ...contextMeta,
      x: 0,
      y: height,
      value: height,
      reason: `Frame height mismatch: expected ${expectedHeight}, received ${height}`
    });
  }

  let inferredWidth = expectedWidth;
  const matrix = new Array(height);

  for (let y = 0; y < height; y += 1) {
    const row = frameInput[y];
    if (typeof row === 'string') {
      const rowLen = row.length;
      if (inferredWidth === null) inferredWidth = rowLen;
      if (rowLen === 0 || rowLen !== inferredWidth) {
        violations.push({
          ...contextMeta,
          x: rowLen,
          y,
          value: row,
          reason: `Row ${y} width mismatch: expected ${inferredWidth}, received ${rowLen}`
        });
      }
      const outRow = new Uint8Array(rowLen);
      for (let x = 0; x < rowLen; x += 1) {
        const ch = row[x];
        checkedPixels += 1;
        if (!glyphTable.has(ch)) {
          violations.push({
            ...contextMeta,
            x,
            y,
            value: ch,
            reason: `Unmapped palette glyph "${ch}" at (${x}, ${y})`
          });
          outRow[x] = 0;
        } else {
          const idx = glyphTable.get(ch);
          outRow[x] = idx;
          if (idx > 0) usedIndices.add(idx);
        }
      }
      matrix[y] = outRow;
    } else if (Array.isArray(row) || ArrayBuffer.isView(row)) {
      const rowLen = row.length;
      if (inferredWidth === null) inferredWidth = rowLen;
      if (rowLen === 0 || rowLen !== inferredWidth) {
        violations.push({
          ...contextMeta,
          x: rowLen,
          y,
          value: rowLen,
          reason: `Row ${y} width mismatch: expected ${inferredWidth}, received ${rowLen}`
        });
      }
      const outRow = new Uint8Array(rowLen);
      for (let x = 0; x < rowLen; x += 1) {
        const cell = row[x];
        checkedPixels += 1;
        const idx = getPaletteIndex(cell);
        if (idx < 0 || idx > 32) {
          violations.push({
            ...contextMeta,
            x,
            y,
            value: cell,
            reason: `Out-of-palette token "${String(cell)}" at (${x}, ${y}); allowed indices are 0..32`
          });
          outRow[x] = 0;
        } else {
          outRow[x] = idx;
          if (idx > 0) usedIndices.add(idx);
        }
      }
      matrix[y] = outRow;
    } else {
      violations.push({
        ...contextMeta,
        x: 0,
        y,
        value: row,
        reason: `Row ${y} must be a string or array of palette indices`
      });
      matrix[y] = new Uint8Array(0);
    }
  }

  return {
    matrix,
    width: inferredWidth || 0,
    height,
    checkedPixels,
    usedIndices,
    violations
  };
}

export function validatePaletteCompliance(target, options = {}, registryRef = null) {
  if (typeof target === 'string' && registryRef && typeof registryRef.getSheetDefinition === 'function') {
    const def = registryRef.getSheetDefinition(target);
    if (!def) {
      return {
        valid: false,
        ok: false,
        checkedPixels: 0,
        usedIndices: [],
        usedColors: [],
        violations: [{ x: -1, y: -1, value: target, reason: `Sprite sheet "${target}" is not registered` }]
      };
    }
    return validatePaletteCompliance(def, options);
  }

  // 전체 스프라이트 시트 정의 객체인 경우
  if (target && typeof target === 'object' && !Array.isArray(target) && target.states) {
    const { table: glyphTable, violations: glyphViolations } = buildResolvedGlyphTable(
      target.glyphMap || options.glyphMap
    );
    const allViolations = [...glyphViolations];
    const usedSet = new Set();
    let totalChecked = 0;
    const fw = Number(target.frameWidth) || null;
    const fh = Number(target.frameHeight) || null;

    const stateEntries = Object.entries(target.states || {});
    if (stateEntries.length === 0) {
      allViolations.push({
        x: 0,
        y: 0,
        value: target.states,
        reason: 'Sprite sheet definition must contain at least one animation state'
      });
    }

    for (const [stateName, stateDef] of stateEntries) {
      if (Array.isArray(stateDef)) {
        if (stateDef.length === 0) {
          allViolations.push({
            state: stateName,
            x: 0,
            y: 0,
            value: stateDef,
            reason: `State "${stateName}" must have at least 1 frame`
          });
        }
        for (let f = 0; f < stateDef.length; f += 1) {
          const parsed = parseSingleFrameMatrix(stateDef[f], {
            glyphTable,
            expectedWidth: fw,
            expectedHeight: fh,
            contextMeta: { state: stateName, direction: 'right', frameIndex: f }
          });
          totalChecked += parsed.checkedPixels;
          for (const idx of parsed.usedIndices) usedSet.add(idx);
          allViolations.push(...parsed.violations);
        }
      } else if (stateDef && typeof stateDef === 'object') {
        const dirEntries = Object.entries(stateDef);
        if (dirEntries.length === 0) {
          allViolations.push({
            state: stateName,
            x: 0,
            y: 0,
            value: stateDef,
            reason: `Directional state "${stateName}" must define at least 1 direction`
          });
        }
        for (const [dirKey, frames] of dirEntries) {
          if (!Array.isArray(frames) || frames.length === 0) {
            allViolations.push({
              state: stateName,
              direction: dirKey,
              x: 0,
              y: 0,
              value: frames,
              reason: `State "${stateName}.${dirKey}" must be a non-empty frame array`
            });
            continue;
          }
          for (let f = 0; f < frames.length; f += 1) {
            const parsed = parseSingleFrameMatrix(frames[f], {
              glyphTable,
              expectedWidth: fw,
              expectedHeight: fh,
              contextMeta: { state: stateName, direction: dirKey, frameIndex: f }
            });
            totalChecked += parsed.checkedPixels;
            for (const idx of parsed.usedIndices) usedSet.add(idx);
            allViolations.push(...parsed.violations);
          }
        }
      } else {
        allViolations.push({
          state: stateName,
          x: 0,
          y: 0,
          value: stateDef,
          reason: `Invalid frame definition for state "${stateName}"`
        });
      }
    }

    const sortedIndices = Array.from(usedSet).sort((a, b) => a - b);
    return {
      valid: allViolations.length === 0,
      ok: allViolations.length === 0,
      checkedPixels: totalChecked,
      usedIndices: sortedIndices,
      usedColors: sortedIndices.map((idx) => VALTRA_PALETTE_INDEX[idx]),
      violations: allViolations
    };
  }

  // 단일 프레임 그리드(숫자 2D 행렬 또는 글리프 문자열 배열)인 경우
  const { table: glyphTable, violations: glyphViolations } = buildResolvedGlyphTable(options.glyphMap);
  const parsed = parseSingleFrameMatrix(target, {
    glyphTable,
    expectedWidth: options.expectedWidth ?? null,
    expectedHeight: options.expectedHeight ?? null
  });
  const violations = [...glyphViolations, ...parsed.violations];
  const sortedIndices = Array.from(parsed.usedIndices).sort((a, b) => a - b);

  return {
    valid: violations.length === 0,
    ok: violations.length === 0,
    checkedPixels: parsed.checkedPixels,
    usedIndices: sortedIndices,
    usedColors: sortedIndices.map((idx) => VALTRA_PALETTE_INDEX[idx]),
    violations
  };
}

function defaultCreateCanvas(width, height) {
  try {
    if (typeof document !== 'undefined' && typeof document?.createElement === 'function') {
      const canvas = document.createElement('canvas');
      if (canvas) {
        canvas.width = width;
        canvas.height = height;
        const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
        if (ctx && typeof ctx.fillRect === 'function') {
          ctx.imageSmoothingEnabled = false;
          return { surface: canvas, ctx };
        }
      }
    }
    if (typeof OffscreenCanvas === 'function') {
      const offscreen = new OffscreenCanvas(width, height);
      const ctx = offscreen.getContext('2d');
      if (ctx && typeof ctx.fillRect === 'function') {
        ctx.imageSmoothingEnabled = false;
        return { surface: offscreen, ctx };
      }
    }
  } catch (_) {
    return null;
  }
  return null;
}

function bakeStripsOntoContext(ctx, strips, frameWidth, frameHeight, overrideColor = null) {
  ctx.imageSmoothingEnabled = false;
  if (typeof ctx.clearRect === 'function') {
    ctx.clearRect(0, 0, ctx.canvas?.width || 0, ctx.canvas?.height || 0);
  }
  for (let rowIdx = 0; rowIdx < strips.length; rowIdx += 1) {
    const strip = strips[rowIdx];
    const oy = rowIdx * frameHeight;
    for (let f = 0; f < strip.matrices.length; f += 1) {
      const ox = f * frameWidth;
      const matrix = strip.matrices[f];
      for (let y = 0; y < frameHeight; y += 1) {
        const row = matrix[y];
        let x = 0;
        while (x < frameWidth) {
          const paletteIdx = row[x];
          if (paletteIdx === 0) {
            x += 1;
            continue;
          }
          let runEnd = x + 1;
          while (runEnd < frameWidth && (overrideColor ? row[runEnd] !== 0 : row[runEnd] === paletteIdx)) {
            runEnd += 1;
          }
          ctx.fillStyle = overrideColor || VALTRA_PALETTE_INDEX[paletteIdx];
          ctx.fillRect(ox + x, oy + y, runEnd - x, 1);
          x = runEnd;
        }
      }
    }
  }
}

function makeDescriptorList(baseFrames, flipX, direction, frameWidth) {
  return Object.freeze(
    baseFrames.map((bf) =>
      Object.freeze({
        sheetId: bf.sheetId,
        state: bf.state,
        frameIndex: bf.frameIndex,
        frameCount: baseFrames.length,
        direction,
        flipX,
        sx: bf.sx,
        sy: bf.sy,
        sw: bf.sw,
        sh: bf.sh,
        anchorX: flipX ? frameWidth - bf.rawAnchorX : bf.rawAnchorX,
        rawAnchorX: bf.rawAnchorX,
        anchorY: bf.anchorY,
        scale: bf.scale
      })
    )
  );
}

export function createSpriteAtlasRegistry(options = {}) {
  const createCanvasFn =
    typeof options.createCanvas === 'function'
      ? (w, h) => {
          try {
            const created = options.createCanvas(w, h);
            if (!created) return null;
            if (created.surface && created.ctx) return created;
            const ctx = typeof created.getContext === 'function' ? created.getContext('2d') : null;
            if (!ctx || typeof ctx.fillRect !== 'function') return null;
            created.width = w;
            created.height = h;
            ctx.imageSmoothingEnabled = false;
            return { surface: created, ctx };
          } catch (_) {
            return null;
          }
        }
      : defaultCreateCanvas;

  const sheets = new Map();

  function registerSpriteSheet(id, definition, regOptions = {}) {
    const sheetId = typeof id === 'string' ? id.trim() : '';
    if (!sheetId) {
      throw new Error('registerSpriteSheet requires a non-empty string id');
    }
    if (!definition || typeof definition !== 'object') {
      throw new Error(`Invalid sprite sheet definition for "${sheetId}"`);
    }

    const frameWidth = Math.trunc(Number(definition.frameWidth));
    const frameHeight = Math.trunc(Number(definition.frameHeight));
    if (!(frameWidth > 0) || !(frameHeight > 0)) {
      throw new Error(`Sprite sheet "${sheetId}" requires positive integer frameWidth and frameHeight`);
    }

    const compliance = validatePaletteCompliance(definition);
    const strictPalette = regOptions.strictPalette !== false;
    if (!compliance.valid && strictPalette) {
      const first = compliance.violations[0];
      throw new Error(
        `Palette compliance failed for "${sheetId}": ${first ? first.reason : 'unknown violation'}`
      );
    }

    const rawAnchorX = Number.isFinite(Number(definition.anchorX))
      ? Number(definition.anchorX)
      : Math.floor(frameWidth * 0.5);
    const anchorY = Number.isFinite(Number(definition.anchorY))
      ? Number(definition.anchorY)
      : frameHeight;
    const scale = Number(definition.scale) > 0 ? Number(definition.scale) : 1;
    const mirrorLeft = definition.mirrorLeft !== false;
    const { table: glyphTable } = buildResolvedGlyphTable(definition.glyphMap);

    const strips = [];
    const stateTable = {};
    let maxColumns = 1;
    const stateNames = Object.keys(definition.states || {});
    const defaultState = stateNames.includes('idle') ? 'idle' : stateNames[0];

    for (const stateName of stateNames) {
      const stateDef = definition.states[stateName];
      if (Array.isArray(stateDef)) {
        const rowIdx = strips.length;
        const matrices = stateDef.map(
          (frameGrid) =>
            parseSingleFrameMatrix(frameGrid, {
              glyphTable,
              expectedWidth: frameWidth,
              expectedHeight: frameHeight
            }).matrix
        );
        maxColumns = Math.max(maxColumns, matrices.length);
        strips.push({ stateName, dirKey: 'right', matrices });

        const baseFrames = matrices.map((_, fIdx) => ({
          sheetId,
          state: stateName,
          frameIndex: fIdx,
          sx: fIdx * frameWidth,
          sy: rowIdx * frameHeight,
          sw: frameWidth,
          sh: frameHeight,
          rawAnchorX,
          anchorY,
          scale
        }));

        const dirMap = {};
        for (const normDir of ALL_NORMALIZED_DIRS) {
          const shouldFlip = mirrorLeft && LEFT_LIKE_DIRS.has(normDir);
          dirMap[normDir] = makeDescriptorList(baseFrames, shouldFlip, normDir, frameWidth);
        }
        stateTable[stateName] = Object.freeze(dirMap);
      } else if (stateDef && typeof stateDef === 'object') {
        const rawDirFrames = {};
        for (const [rawDir, frames] of Object.entries(stateDef)) {
          const normDir = normalizeSpriteDirection(rawDir);
          const rowIdx = strips.length;
          const matrices = frames.map(
            (frameGrid) =>
              parseSingleFrameMatrix(frameGrid, {
                glyphTable,
                expectedWidth: frameWidth,
                expectedHeight: frameHeight
              }).matrix
          );
          maxColumns = Math.max(maxColumns, matrices.length);
          strips.push({ stateName, dirKey: normDir, matrices });

          rawDirFrames[normDir] = matrices.map((_, fIdx) => ({
            sheetId,
            state: stateName,
            frameIndex: fIdx,
            sx: fIdx * frameWidth,
            sy: rowIdx * frameHeight,
            sw: frameWidth,
            sh: frameHeight,
            rawAnchorX,
            anchorY,
            scale
          }));
        }

        const primaryFallback =
          rawDirFrames.right ||
          rawDirFrames.down ||
          rawDirFrames[Object.keys(rawDirFrames)[0]];

        const dirMap = {};
        for (const normDir of ALL_NORMALIZED_DIRS) {
          if (rawDirFrames[normDir]) {
            dirMap[normDir] = makeDescriptorList(rawDirFrames[normDir], false, normDir, frameWidth);
          } else if (normDir === 'left' && rawDirFrames.right) {
            dirMap[normDir] = makeDescriptorList(rawDirFrames.right, mirrorLeft, normDir, frameWidth);
          } else if (normDir === 'sw' && (rawDirFrames.se || rawDirFrames.right)) {
            dirMap[normDir] = makeDescriptorList(
              rawDirFrames.se || rawDirFrames.right,
              mirrorLeft,
              normDir,
              frameWidth
            );
          } else if (normDir === 'nw' && (rawDirFrames.ne || rawDirFrames.right)) {
            dirMap[normDir] = makeDescriptorList(
              rawDirFrames.ne || rawDirFrames.right,
              mirrorLeft,
              normDir,
              frameWidth
            );
          } else {
            const shouldFlip = mirrorLeft && LEFT_LIKE_DIRS.has(normDir);
            dirMap[normDir] = makeDescriptorList(primaryFallback, shouldFlip, normDir, frameWidth);
          }
        }
        stateTable[stateName] = Object.freeze(dirMap);
      }
    }

    const sheetWidth = maxColumns * frameWidth;
    const sheetHeight = Math.max(1, strips.length) * frameHeight;

    const entry = {
      id: sheetId,
      kind: 'pixel-matrix',
      definition,
      compliance,
      frameWidth,
      frameHeight,
      rawAnchorX,
      anchorY,
      scale,
      sheetWidth,
      sheetHeight,
      defaultState,
      stateNames: Object.freeze([...stateNames]),
      stateTable: Object.freeze(stateTable),
      strips,
      surface: null,
      silhouetteSurfaces: new Map(),
      baked: false,
      bakeCount: 0
    };

    if (regOptions.eagerBake === true) {
      bakeSheetEntry(entry);
    }

    sheets.set(sheetId, entry);
    return {
      id: sheetId,
      sheetWidth,
      sheetHeight,
      states: entry.stateNames,
      baked: entry.baked,
      compliance
    };
  }

  function registerImageAtlas(id, imageSource, layout = {}) {
    const sheetId = typeof id === 'string' ? id.trim() : '';
    if (!sheetId) {
      throw new Error('registerImageAtlas requires a non-empty string id');
    }
    const frameWidth = Math.trunc(Number(layout.frameWidth));
    const frameHeight = Math.trunc(Number(layout.frameHeight));
    if (!(frameWidth > 0) || !(frameHeight > 0)) {
      throw new Error(`Image atlas "${sheetId}" requires positive integer frameWidth and frameHeight`);
    }

    const rawAnchorX = Number.isFinite(Number(layout.anchorX))
      ? Number(layout.anchorX)
      : Math.floor(frameWidth * 0.5);
    const anchorY = Number.isFinite(Number(layout.anchorY))
      ? Number(layout.anchorY)
      : frameHeight;
    const scale = Number(layout.scale) > 0 ? Number(layout.scale) : 1;
    const mirrorLeft = layout.mirrorLeft !== false;
    const columns = Math.max(1, Math.trunc(Number(layout.columns) || 8));

    const statesSpec = layout.states || { idle: { row: 0, frames: 1 } };
    const stateNames = Object.keys(statesSpec);
    const defaultState = stateNames.includes('idle') ? 'idle' : stateNames[0];
    const stateTable = {};

    const buildBaseFromSpec = (stateName, spec, fallbackRow = 0) => {
      if (Array.isArray(spec)) {
        return spec.map((cell, fIdx) => ({
          sheetId,
          state: stateName,
          frameIndex: fIdx,
          sx: Number.isFinite(cell.sx) ? cell.sx : (Number(cell.col) || fIdx) * frameWidth,
          sy: Number.isFinite(cell.sy) ? cell.sy : (Number(cell.row) || fallbackRow) * frameHeight,
          sw: Number(cell.sw) || frameWidth,
          sh: Number(cell.sh) || frameHeight,
          rawAnchorX: Number.isFinite(cell.anchorX) ? cell.anchorX : rawAnchorX,
          anchorY: Number.isFinite(cell.anchorY) ? cell.anchorY : anchorY,
          scale
        }));
      }
      const count = Math.max(1, Math.trunc(Number(spec?.frames ?? spec?.count ?? 1)));
      const startCol = Math.max(0, Math.trunc(Number(spec?.startCol ?? 0)));
      const baseRow = Math.max(0, Math.trunc(Number(spec?.row ?? fallbackRow)));
      const list = [];
      for (let f = 0; f < count; f += 1) {
        const linearCol = startCol + f;
        const col = linearCol % columns;
        const row = baseRow + Math.floor(linearCol / columns);
        list.push({
          sheetId,
          state: stateName,
          frameIndex: f,
          sx: col * frameWidth,
          sy: row * frameHeight,
          sw: frameWidth,
          sh: frameHeight,
          rawAnchorX,
          anchorY,
          scale
        });
      }
      return list;
    };

    let autoRow = 0;
    for (const stateName of stateNames) {
      const spec = statesSpec[stateName];
      const baseFrames = buildBaseFromSpec(stateName, spec, autoRow);
      autoRow += 1;
      const dirMap = {};
      for (const normDir of ALL_NORMALIZED_DIRS) {
        const shouldFlip = mirrorLeft && LEFT_LIKE_DIRS.has(normDir);
        dirMap[normDir] = makeDescriptorList(baseFrames, shouldFlip, normDir, frameWidth);
      }
      stateTable[stateName] = Object.freeze(dirMap);
    }

    const ready = Boolean(
      imageSource &&
        (typeof imageSource === 'object' || typeof imageSource === 'function') &&
        (imageSource.complete !== false)
    );

    const entry = {
      id: sheetId,
      kind: 'external-image',
      definition: layout,
      compliance: null,
      frameWidth,
      frameHeight,
      rawAnchorX,
      anchorY,
      scale,
      sheetWidth: Number(imageSource?.width) || columns * frameWidth,
      sheetHeight: Number(imageSource?.height) || Math.max(1, stateNames.length) * frameHeight,
      defaultState,
      stateNames: Object.freeze([...stateNames]),
      stateTable: Object.freeze(stateTable),
      strips: null,
      surface: ready ? imageSource : null,
      silhouetteSurfaces: null,
      baked: ready,
      bakeCount: ready ? 1 : 0
    };

    sheets.set(sheetId, entry);
    return {
      id: sheetId,
      sheetWidth: entry.sheetWidth,
      sheetHeight: entry.sheetHeight,
      states: entry.stateNames,
      baked: entry.baked
    };
  }

  function loadExternalImageAtlas(id, url, layout = {}, loaderOptions = {}) {
    registerImageAtlas(id, null, layout);
    const ImageCtor = loaderOptions.Image || (typeof Image === 'function' ? Image : null);
    if (!ImageCtor || typeof url !== 'string' || !url.trim()) {
      return Promise.resolve({ ok: false, id, reason: 'IMAGE_LOADER_UNAVAILABLE' });
    }
    return new Promise((resolve) => {
      try {
        const img = new ImageCtor();
        img.onload = () => {
          registerImageAtlas(id, img, layout);
          resolve({ ok: true, id, surface: img });
        };
        img.onerror = () => {
          resolve({ ok: false, id, reason: 'IMAGE_LOAD_FAILED' });
        };
        img.src = url;
      } catch (_) {
        resolve({ ok: false, id, reason: 'IMAGE_LOADER_ERROR' });
      }
    });
  }

  const usesDefaultCanvas = typeof options.createCanvas !== 'function';

  function bakeSheetEntry(entry) {
    if (!entry) return null;
    if (entry.kind === 'external-image') return entry.surface;
    if (
      usesDefaultCanvas &&
      typeof document === 'undefined' &&
      typeof OffscreenCanvas === 'undefined'
    ) {
      entry.surface = null;
      entry.baked = false;
      return null;
    }
    if (entry.baked && entry.surface) return entry.surface;

    const target = createCanvasFn(entry.sheetWidth, entry.sheetHeight);
    if (!target || !target.surface || !target.ctx) {
      return null;
    }
    bakeStripsOntoContext(target.ctx, entry.strips, entry.frameWidth, entry.frameHeight);
    entry.surface = target.surface;
    entry.baked = true;
    entry.bakeCount += 1;
    return entry.surface;
  }

  function ensureSheetBaked(id) {
    const entry = sheets.get(id);
    if (!entry) return null;
    return bakeSheetEntry(entry);
  }

  function prebakeAll() {
    let bakedSheets = 0;
    for (const entry of sheets.values()) {
      if (bakeSheetEntry(entry)) {
        bakedSheets += 1;
      }
    }
    return { totalSheets: sheets.size, bakedSheets };
  }

  function bakeSilhouetteEntry(entry, silhouetteColor) {
    if (!entry || entry.kind !== 'pixel-matrix' || typeof silhouetteColor !== 'string') {
      return null;
    }
    const colorKey = silhouetteColor.trim().toLowerCase();
    if (!colorKey) return null;
    if (
      usesDefaultCanvas &&
      typeof document === 'undefined' &&
      typeof OffscreenCanvas === 'undefined'
    ) {
      return null;
    }
    if (entry.silhouetteSurfaces?.has(colorKey)) {
      return entry.silhouetteSurfaces.get(colorKey);
    }
    const target = createCanvasFn(entry.sheetWidth, entry.sheetHeight);
    if (!target || !target.surface || !target.ctx) {
      return null;
    }
    bakeStripsOntoContext(target.ctx, entry.strips, entry.frameWidth, entry.frameHeight, colorKey);
    entry.silhouetteSurfaces?.set(colorKey, target.surface);
    return target.surface;
  }

  function clearBakedSurfaces() {
    for (const entry of sheets.values()) {
      if (entry.kind === 'pixel-matrix') {
        entry.surface = null;
        entry.silhouetteSurfaces?.clear();
        entry.baked = false;
      }
    }
  }

  function hasSpriteSheet(id) {
    return sheets.has(id);
  }

  function hasSpriteState(id, stateName) {
    const entry = sheets.get(id);
    return Boolean(entry && entry.stateTable[stateName]);
  }

  function getSheetDefinition(id) {
    return sheets.get(id)?.definition || null;
  }

  function getSheetStats(id) {
    const entry = sheets.get(id);
    if (!entry) return null;
    return {
      id: entry.id,
      kind: entry.kind,
      sheetWidth: entry.sheetWidth,
      sheetHeight: entry.sheetHeight,
      frameWidth: entry.frameWidth,
      frameHeight: entry.frameHeight,
      baked: entry.baked,
      bakeCount: entry.bakeCount,
      states: entry.stateNames
    };
  }

  function listSpriteSheets() {
    return Array.from(sheets.keys());
  }

  function getSpriteFrame(id, state = 'idle', frameIndex = 0, direction = 'right') {
    const entry = sheets.get(id);
    if (!entry) return null;

    const requestedState = typeof state === 'string' && state ? state : entry.defaultState;
    const resolvedState = entry.stateTable[requestedState] ? requestedState : entry.defaultState;
    const dirMap = entry.stateTable[resolvedState];
    if (!dirMap) return null;

    const normDir = normalizeSpriteDirection(direction);
    const frameList = dirMap[normDir] || dirMap.right;
    if (!frameList || frameList.length === 0) return null;

    const count = frameList.length;
    const rawIdx = Math.trunc(Number(frameIndex) || 0);
    const resolvedIndex = ((rawIdx % count) + count) % count;
    const desc = frameList[resolvedIndex];

    return {
      sheetId: desc.sheetId,
      state: desc.state,
      requestedState,
      frameIndex: desc.frameIndex,
      frameCount: desc.frameCount,
      direction: desc.direction,
      flipX: desc.flipX,
      sx: desc.sx,
      sy: desc.sy,
      sw: desc.sw,
      sh: desc.sh,
      anchorX: desc.anchorX,
      anchorY: desc.anchorY,
      scale: desc.scale,
      baked: entry.baked,
      surface: entry.surface
    };
  }

  function drawSpriteFrame(ctx, id, state = 'idle', frameIndex = 0, dx = 0, dy = 0, drawOptions = {}) {
    if (!ctx || typeof ctx.drawImage !== 'function') return false;
    const entry = sheets.get(id);
    if (!entry) return false;

    const surface = drawOptions.silhouetteColor
      ? bakeSilhouetteEntry(entry, drawOptions.silhouetteColor)
      : bakeSheetEntry(entry);
    if (!surface) return false;

    const frame = getSpriteFrame(id, state, frameIndex, drawOptions.direction);
    if (!frame) return false;

    ctx.imageSmoothingEnabled = false;

    const scale = Number(drawOptions.scale) > 0 ? Number(drawOptions.scale) : frame.scale;
    const dw = Math.max(1, Math.round(Number(drawOptions.destWidth) || frame.sw * scale));
    const dh = Math.max(1, Math.round(Number(drawOptions.destHeight) || frame.sh * scale));
    const anchorPxX = Math.round((frame.rawAnchorX !== undefined ? frame.rawAnchorX : frame.anchorX) / frame.sw * dw);
    const rawAx = entry.rawAnchorX;
    const ax = Math.round((rawAx / frame.sw) * dw);
    const ay = Math.round((frame.anchorY / frame.sh) * dh);
    const snapX = Math.round(Number(dx) || 0);
    const snapY = Math.round(Number(dy) || 0);
    const customAlpha =
      Number.isFinite(Number(drawOptions.alpha)) && Number(drawOptions.alpha) < 1
        ? Math.max(0, Number(drawOptions.alpha))
        : null;

    if (frame.flipX) {
      if (typeof ctx.save === 'function' && typeof ctx.translate === 'function' && typeof ctx.scale === 'function') {
        ctx.save();
        if (customAlpha !== null) ctx.globalAlpha = customAlpha;
        ctx.imageSmoothingEnabled = false;
        ctx.translate(snapX, snapY);
        ctx.scale(-1, 1);
        ctx.drawImage(surface, frame.sx, frame.sy, frame.sw, frame.sh, -ax, -ay, dw, dh);
        ctx.restore();
      } else {
        ctx.drawImage(surface, frame.sx, frame.sy, frame.sw, frame.sh, snapX - anchorPxX, snapY - ay, dw, dh);
      }
    } else if (customAlpha !== null && typeof ctx.save === 'function' && typeof ctx.restore === 'function') {
      ctx.save();
      ctx.globalAlpha = customAlpha;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(surface, frame.sx, frame.sy, frame.sw, frame.sh, snapX - ax, snapY - ay, dw, dh);
      ctx.restore();
    } else {
      ctx.drawImage(surface, frame.sx, frame.sy, frame.sw, frame.sh, snapX - ax, snapY - ay, dw, dh);
    }

    return true;
  }

  return {
    registerSpriteSheet,
    registerImageAtlas,
    loadExternalImageAtlas,
    getSpriteFrame,
    drawSpriteFrame,
    ensureSheetBaked,
    prebakeAll,
    clearBakedSurfaces,
    hasSpriteSheet,
    hasSpriteState,
    getSheetDefinition,
    getSheetStats,
    listSpriteSheets,
    validatePaletteCompliance: (target, opts) => validatePaletteCompliance(target, opts, { getSheetDefinition })
  };
}

// ============================================================================
// 파일럿 에셋: VALTRA_PALETTE_32 기반 필드 드롭 아이템 16x16 픽셀 스프라이트 12종
// - 일반/고급/희귀/영웅/전설 전리품 상자, 크로니아 금화, 회복/가속 물약, 두루마리, 유물 주머니
// ============================================================================
const DROP_FRAME_SPEC = {
  frameWidth: SPRITE_STANDARDS.dropIconFrame.width,
  frameHeight: SPRITE_STANDARDS.dropIconFrame.height,
  anchorX: SPRITE_STANDARDS.dropIconFrame.anchorX,
  anchorY: SPRITE_STANDARDS.dropIconFrame.anchorY,
  scale: SPRITE_STANDARDS.dropIconFrame.defaultScale
};

export const PILOT_DROP_SPRITE_DEFS = Object.freeze({
  drop_gold_pile: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '.......11.......',
          '......1TT1......',
          '.....1TSST1.....',
          '....11SRRS11....',
          '...1TSSRRSST1...',
          '..1SSRR11RRSS1..',
          '..1RRSSTTSSRR1..',
          '.11SSRRRRRRSS11.',
          '.1TSSRRSSTSSRT1.',
          '.1SSRRRRRRRRSS1.',
          '.1RRRR5555RRRR1.',
          '..111111111111..',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '.......T........',
          '......T11T......',
          '......1SS1......',
          '.....1STTS1.....',
          '....11SRRS11....',
          '...1SSSRRSSS1...',
          '..1TSRR11RRST1..',
          '..1RRSSTTSSRR1..',
          '.11SSRRRRRRSS11.',
          '.1SSSRRTTSSSRS1.',
          '.1SSRRRRRRRRSS1.',
          '.1RRRR5555RRRR1.',
          '..111111111111..',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_potion_red: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '......1111......',
          '.....1FEED1.....',
          '.....1IIII1.....',
          '......1HH1......',
          '.....1IHHI1.....',
          '....1IOOOOI1....',
          '...1ITOOOOON1...',
          '...1IOOOOOON1...',
          '...1NOOOOOON1...',
          '...1NNOOOONN1...',
          '....1NNNNNN1....',
          '.....111111.....',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '......1111......',
          '.....1FEED1.....',
          '.....1IIII1.....',
          '......1HH1......',
          '.....1IHHI1.....',
          '....1ITOOOI1....',
          '...1ITTOOOON1...',
          '...1IOOOOOON1...',
          '...1NOOOTOON1...',
          '...1NNOOOONN1...',
          '....1NNNNNN1....',
          '.....111111.....',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_potion_orange: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '......1111......',
          '.....1SRRS1.....',
          '.....1IIII1.....',
          '......1HH1......',
          '.....1IHHI1.....',
          '....1IQQQQI1....',
          '...1ITQQQQQP1...',
          '...1IQQQQQQP1...',
          '...1PQQQQQQP1...',
          '...1PPQQQQPP1...',
          '....1PPPPPP1....',
          '.....111111.....',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '......1111......',
          '.....1STTS1.....',
          '.....1IIII1.....',
          '......1HH1......',
          '.....1IHHI1.....',
          '....1ITQQQI1....',
          '...1ITTQQQQP1...',
          '...1IQQQTQQP1...',
          '...1PQQQQQQP1...',
          '...1PPQQQQPP1...',
          '....1PPPPPP1....',
          '.....111111.....',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_potion_green: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '......1111......',
          '.....1FEED1.....',
          '.....1IIII1.....',
          '......1HH1......',
          '.....1IHHI1.....',
          '....1IWWWWI1....',
          '...1ITWWWWWA1...',
          '...1IWWWWWWA1...',
          '...19WWWWWWA1...',
          '...199WWWW991...',
          '....19999991....',
          '.....111111.....',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '......1111......',
          '.....1FEED1.....',
          '.....1IIII1.....',
          '......1HH1......',
          '.....1IHHI1.....',
          '....1ITWWWI1....',
          '...1ITTWWWWA1...',
          '...1IWWWTWWA1...',
          '...19WWWWWWA1...',
          '...199WWWW991...',
          '....19999991....',
          '.....111111.....',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_scroll_common: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '...1111111111...',
          '..1FEEEEEEEEF1..',
          '...1MMMMMMMM1...',
          '...1MLLLLLLM1...',
          '...1MLVVVVLM1...',
          '...1MLVTTVLM1...',
          '...1MLVVVVLM1...',
          '...1MLLLLLLM1...',
          '...1MMKKKKMM1...',
          '..1FEEEEEEEEF1..',
          '...1111111111...',
          '................',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '...1111111111...',
          '..1FEEEEEEEEF1..',
          '...1MMMMMMMM1...',
          '...1MLLLLLLM1...',
          '...1MLVTTVLM1...',
          '...1MLTTTTLM1...',
          '...1MLVVVVLM1...',
          '...1MLLLLLLM1...',
          '...1MMKKKKMM1...',
          '..1FEEEEEEEEF1..',
          '...1111111111...',
          '................',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_scroll_enchant: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '...1111111111...',
          '..1SRRRRRRRRS1..',
          '...1MMMMMMMM1...',
          '...1MLLLLLLM1...',
          '...1MLOOOOOM1...',
          '...1MLOTTTOM1...',
          '...1MLOOOOOM1...',
          '...1MLLSSLLM1...',
          '...1MMKKKKMM1...',
          '..1SRRRRRRRRS1..',
          '...1111111111...',
          '................',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '...1111111111...',
          '..1STTTTTTTTS1..',
          '...1MMMMMMMM1...',
          '...1MLLLLLLM1...',
          '...1MLOTTTOM1...',
          '...1MLTTTTTM1...',
          '...1MLOOOOOM1...',
          '...1MLLSSLLM1...',
          '...1MMKKKKMM1...',
          '..1SRRRRRRRRS1..',
          '...1111111111...',
          '................',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_relic_bone: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '.....111111.....',
          '....1SRRRRS1....',
          '.....1DDDD1.....',
          '....1DEEEED1....',
          '...1DEFMMFED1...',
          '..1DEFMVVMFED1..',
          '..1DEFVTTVFED1..',
          '..1DEEEEEEEED1..',
          '..1DDDDDDDDDD1..',
          '...1DDDDDDDD1...',
          '....11111111....',
          '................',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '.....111111.....',
          '....1STTTTS1....',
          '.....1DDDD1.....',
          '....1DEEEED1....',
          '...1DEFMMFED1...',
          '..1DEFVTTVFED1..',
          '..1DEFTTTTFED1..',
          '..1DEEEEEEEED1..',
          '..1DDDDDDDDDD1..',
          '...1DDDDDDDD1...',
          '....11111111....',
          '................',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_chest_common: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '................',
          '...1111111111...',
          '..1G777GG777G1..',
          '.1GH777GG777HG1.',
          '.1G6666GG6666G1.',
          '.111111II111111.',
          '.1G7776HI6777G1.',
          '.1G6666GG6666G1.',
          '.1G6666GG6666G1.',
          '.1G5555GG5555G1.',
          '.1GGGGGGGGGGGG1.',
          '..111111111111..',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '................',
          '...1111111111...',
          '..1H777HH777H1..',
          '.1HI777GH777IH1.',
          '.1G6666GG6666G1.',
          '.111111II111111.',
          '.1G7776II6777G1.',
          '.1G6666GG6666G1.',
          '.1G6666GG6666G1.',
          '.1G5555GG5555G1.',
          '.1GGGGGGGGGGGG1.',
          '..111111111111..',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_chest_uncommon: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '................',
          '...1111111111...',
          '..1HFFFHHFFFH1..',
          '.1HI777HH777IH1.',
          '.1H9999HH9999H1.',
          '.111111WW111111.',
          '.1H7779TW9777H1.',
          '.1H6669AA9666H1.',
          '.1H6666HH6666H1.',
          '.1G5555GG5555G1.',
          '.1HHHHHHHHHHHH1.',
          '..111111111111..',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '................',
          '...1111111111...',
          '..1IFFFIIFFFI1..',
          '.1HI777HH777IH1.',
          '.1H9999HH9999H1.',
          '.111111TT111111.',
          '.1H7779TT9777H1.',
          '.1H6669WW9666H1.',
          '.1H6666HH6666H1.',
          '.1G5555GG5555G1.',
          '.1HHHHHHHHHHHH1.',
          '..111111111111..',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_chest_rare: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '................',
          '...1111111111...',
          '..1HCCCIIICCH1..',
          '.1HIJJJHHJJJIH1.',
          '.1HBBBBHHBBBBH1.',
          '.11111VVVV11111.',
          '.1HBBBVTTVBBBH1.',
          '.1HJJJVVVVJJJH1.',
          '.1HBBBBHHBBBBH1.',
          '.1G3333GG3333G1.',
          '.1IHHHHHHHHHHI1.',
          '..111111111111..',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '................',
          '...1111111111...',
          '..1ICCCIIICCI1..',
          '.1HIJJJIIJJJIH1.',
          '.1HBBBBHHBBBBH1.',
          '.11111VTTV11111.',
          '.1HBBBTTTTBBBH1.',
          '.1HJJJVVVVJJJH1.',
          '.1HBBBBHHBBBBH1.',
          '.1G3333GG3333G1.',
          '.1IHHHHHHHHHHI1.',
          '..111111111111..',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_chest_hero: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '................',
          '.....111111.....',
          '...11SRRRRS11...',
          '..1SJJJSSJJJS1..',
          '.1SR444SS444RS1.',
          '.1RJJJJSSJJJJR1.',
          '.11111UUUU11111.',
          '.1RJJJUTTUJJJR1.',
          '.1R444UUUU444R1.',
          '.1RJJJJSSJJJJR1.',
          '.1R2222RR2222R1.',
          '.1SRRRRRRRRRRS1.',
          '..111111111111..',
          '................',
          '................'
        ]),
        Object.freeze([
          '................',
          '................',
          '.....111111.....',
          '...11STTTTS11...',
          '..1SJJJSSJJJS1..',
          '.1ST444SS444TS1.',
          '.1RJJJJSSJJJJR1.',
          '.11111UTTU11111.',
          '.1RJJJTTTTJJJR1.',
          '.1R444UUUU444R1.',
          '.1RJJJJSSJJJJR1.',
          '.1R2222RR2222R1.',
          '.1SRRRRRRRRRRS1.',
          '..111111111111..',
          '................',
          '................'
        ])
      ])
    })
  }),

  drop_chest_legend: Object.freeze({
    ...DROP_FRAME_SPEC,
    states: Object.freeze({
      idle: Object.freeze([
        Object.freeze([
          '................',
          '.......11.......',
          '.....11TT11.....',
          '...11SSTTSS11...',
          '..1TSOOOOOOST1..',
          '.1SSNNNTSNNNSS1.',
          '.1ROOOOSSOOOOR1.',
          '.11111STTS11111.',
          '.1ROOOSTTSOOOR1.',
          '.1RNNNSSSSNNNR1.',
          '.1RSSSSSSSSSSR1.',
          '.1RRRRRRRRRRRR1.',
          '.1TSSRRRRRRSST1.',
          '..111111111111..',
          '................',
          '................'
        ]),
        Object.freeze([
          '.......TT.......',
          '......T11T......',
          '.....11TT11.....',
          '...11TTSSST11...',
          '..1TSOOOOOOST1..',
          '.1STNNNTSNNNTS1.',
          '.1ROOOOSSOOOOR1.',
          '.11111TTTT11111.',
          '.1ROOOTTTTOOOR1.',
          '.1RNNNSSSSNNNR1.',
          '.1RSSTTTTTTSSR1.',
          '.1RRRRRRRRRRRR1.',
          '.1TSSRRRRRRSST1.',
          '..111111111111..',
          '................',
          '................'
        ])
      ])
    })
  })
});

export const PILOT_DROP_SPRITE_IDS = Object.freeze(Object.keys(PILOT_DROP_SPRITE_DEFS));

export function registerPilotDropSprites(registry) {
  for (const [spriteId, def] of Object.entries(PILOT_DROP_SPRITE_DEFS)) {
    registry.registerSpriteSheet(spriteId, def);
  }
  return PILOT_DROP_SPRITE_IDS;
}

export function resolveDropAtlasSpriteId(drop, registry = SpriteAtlas) {
  if (!drop || typeof drop !== 'object') return null;

  if (typeof drop.atlasSpriteId === 'string' && drop.atlasSpriteId.trim()) {
    const customId = drop.atlasSpriteId.trim();
    return registry.hasSpriteSheet(customId) ? customId : null;
  }

  const kind = String(drop.kind || '').toLowerCase();
  const iconType = String(drop.iconType || '').trim().toLowerCase();
  const rarity = String(drop.rarity || drop.grade || 'common').toLowerCase();

  if (kind === 'gold' || (iconType === 'gold' && kind !== 'material')) {
    return 'drop_gold_pile';
  }
  if (iconType === 'potion_red') return 'drop_potion_red';
  if (iconType === 'potion_orange') return 'drop_potion_orange';
  if (iconType === 'potion_green') return 'drop_potion_green';

  if (iconType.startsWith('scroll_')) {
    if (
      iconType === 'scroll_weapon' ||
      iconType === 'scroll_armor' ||
      iconType === 'scroll_blessed' ||
      iconType === 'scroll_poly'
    ) {
      return 'drop_scroll_enchant';
    }
    return 'drop_scroll_common';
  }

  if (kind === 'material') {
    return 'drop_relic_bone';
  }

  if (rarity === 'legend' || rarity === 'legendary') return 'drop_chest_legend';
  if (rarity === 'hero' || rarity === 'unique' || rarity === 'epic') return 'drop_chest_hero';
  if (rarity === 'rare') return 'drop_chest_rare';
  if (rarity === 'uncommon' || rarity === 'magic' || rarity === 'advanced') {
    return 'drop_chest_uncommon';
  }
  return 'drop_chest_common';
}

export const SpriteAtlas = (() => {
  const registry = createSpriteAtlasRegistry();
  registerPilotDropSprites(registry);
  registerClassSprites(registry);
  return registry;
})();

export {
  CHARACTER_SPRITE_IDS,
  CHARACTER_SPRITE_META,
  CLASS_SPRITE_DEFS,
  PLAYER_CLASS_IDS,
  POLYMORPH_ARCHETYPE_ID,
  POLYMORPH_SPRITE_ID,
  isPolymorphBuffActive,
  registerClassSprites,
  resolveCharacterSheetId,
  resolveCharacterSpriteState
};

export const registerSpriteSheet = (id, def, opts) =>
  SpriteAtlas.registerSpriteSheet(id, def, opts);
export const registerImageAtlas = (id, img, layout) =>
  SpriteAtlas.registerImageAtlas(id, img, layout);
export const loadExternalImageAtlas = (id, url, layout, opts) =>
  SpriteAtlas.loadExternalImageAtlas(id, url, layout, opts);
export const getSpriteFrame = (id, state, frameIndex, direction) =>
  SpriteAtlas.getSpriteFrame(id, state, frameIndex, direction);
export const drawSpriteFrame = (ctx, id, state, frameIndex, dx, dy, opts) =>
  SpriteAtlas.drawSpriteFrame(ctx, id, state, frameIndex, dx, dy, opts);
export const prebakeAllSpriteSheets = () => SpriteAtlas.prebakeAll();
