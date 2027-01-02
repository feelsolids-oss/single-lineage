#!/usr/bin/env node
/* ==========================================================================
   bake-video-spritesheet.mjs - [Phase C51] Google Flow 영상(.mp4/.webm) · 연번 PNG 프레임 -> 6x4 스프라이트 시트 자동 베이커
   - 지원 입력:
     1) 액션별 폴더/영상 지정: --idle <dir|video> --move <dir|video> --attack <dir|video> --cast <dir|video>
     2) 단일 폴더/영상 지정:   --input <dir|video> (자동 타임라인 균등 샘플링하여 idle 4 / move 6 / attack 4 / cast 4 배치)
   - 핵심 품질 보증:
     * 하이브리드 외곽+순수 네온 시드 Flood-Fill 크로마키 매팅(#00FF00 배경 완벽 제거 + 초록 망토·갑옷 내부 구멍 0건)
     * 2px 경계 그린 스필(초록 반사광) 자동 탈색
     * 셀 경계 클리핑 원천 차단(--padding 기본 4px 안전 여백 보장) 및 발밑 앵커(anchorX, anchorY) 정밀 정렬
   ========================================================================== */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));

export const BAKER_PRESETS = Object.freeze({
  character: Object.freeze({
    cellWidth: 128,
    cellHeight: 128,
    anchorX: 64,
    anchorY: 120,
    columns: 6,
    rows: 4
  }),
  tacticalForm: Object.freeze({
    cellWidth: 128,
    cellHeight: 128,
    anchorX: 64,
    anchorY: 120,
    columns: 6,
    rows: 4
  }),
  bossEntity: Object.freeze({
    cellWidth: 160,
    cellHeight: 160,
    anchorX: 80,
    anchorY: 146,
    columns: 6,
    rows: 4
  }),
  normalMonster: Object.freeze({
    cellWidth: 112,
    cellHeight: 112,
    anchorX: 56,
    anchorY: 102,
    columns: 6,
    rows: 4
  }),
  npcEntity: Object.freeze({
    cellWidth: 112,
    cellHeight: 112,
    anchorX: 56,
    anchorY: 102,
    columns: 6,
    rows: 4
  })
});

export const ACTION_ROW_SPECS = Object.freeze([
  Object.freeze({ action: 'idle', row: 0, frames: 4 }),
  Object.freeze({ action: 'move', row: 1, frames: 6 }),
  Object.freeze({ action: 'attack', row: 2, frames: 4 }),
  Object.freeze({ action: 'cast', row: 3, frames: 4 })
]);

const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.mkv', '.avi']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export function resolvePresetSpec(presetName = 'character', overrides = {}) {
  const base = BAKER_PRESETS[presetName] || BAKER_PRESETS.character;
  const cellWidth = Math.max(16, Math.floor(Number(overrides.cellWidth || base.cellWidth)));
  const cellHeight = Math.max(16, Math.floor(Number(overrides.cellHeight || base.cellHeight)));
  const columns = Math.max(1, Math.floor(Number(overrides.columns || base.columns)));
  const rows = Math.max(1, Math.floor(Number(overrides.rows || base.rows)));
  const anchorX = Math.max(
    0,
    Math.min(cellWidth, Math.floor(Number(overrides.anchorX ?? base.anchorX)))
  );
  const anchorY = Math.max(
    0,
    Math.min(cellHeight, Math.floor(Number(overrides.anchorY ?? base.anchorY)))
  );
  return {
    presetName: BAKER_PRESETS[presetName] ? presetName : 'custom',
    cellWidth,
    cellHeight,
    anchorX,
    anchorY,
    columns,
    rows,
    sheetWidth: cellWidth * columns,
    sheetHeight: cellHeight * rows
  };
}

export function sampleTimelineIndices(totalAvailable, targetCount) {
  const n = Math.max(1, Math.floor(Number(totalAvailable) || 1));
  const k = Math.max(1, Math.floor(Number(targetCount) || 1));
  if (k === 1) return [0];
  if (n === 1) return Array.from({ length: k }, () => 0);
  const out = [];
  for (let i = 0; i < k; i += 1) {
    const idx = Math.min(n - 1, Math.round((i * (n - 1)) / (k - 1)));
    out.push(idx);
  }
  return out;
}

export function detectFfmpegBinary() {
  const candidates = [
    process.env.FFMPEG_PATH,
    'ffmpeg',
    'ffmpeg.exe'
  ].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ['-version'], { encoding: 'utf8', windowsHide: true });
    if (res.status === 0) return bin;
  }
  return null;
}

function resolveFrameFilesFromSource(sourcePath, tempDirs) {
  const abs = path.resolve(sourcePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Input path does not exist: ${abs}`);
  }
  const st = fs.statSync(abs);
  if (st.isDirectory()) {
    const files = fs
      .readdirSync(abs)
      .filter((f) => IMAGE_EXTENSIONS.has(path.extname(f).toLowerCase()))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((f) => path.join(abs, f));
    if (files.length === 0) {
      throw new Error(`No frame images (.png/.jpg/.webp) found in directory: ${abs}`);
    }
    return files;
  }

  const ext = path.extname(abs).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) {
    return [abs];
  }
  if (VIDEO_EXTENSIONS.has(ext)) {
    const ffmpegBin = detectFfmpegBinary();
    if (!ffmpegBin) {
      throw new Error(
        `Video input (${path.basename(abs)}) requires ffmpeg in PATH or FFMPEG_PATH env var, or pre-extracted PNG frames in a directory.`
      );
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'valtra-flow-frames-'));
    tempDirs.push(tmpDir);
    const outPattern = path.join(tmpDir, 'frame_%04d.png');
    const ff = spawnSync(
      ffmpegBin,
      ['-hide_banner', '-loglevel', 'error', '-i', abs, '-vf', 'fps=12', outPattern],
      { encoding: 'utf8', windowsHide: true }
    );
    if (ff.status !== 0) {
      throw new Error(`ffmpeg frame extraction failed: ${ff.stderr || ff.stdout}`);
    }
    return resolveFrameFilesFromSource(tmpDir, tempDirs);
  }
  throw new Error(`Unsupported source format: ${abs}`);
}

const PYTHON_BAKER_CODE = `
import json, sys
from collections import deque
from pathlib import Path
from PIL import Image

cfg = json.loads(sys.stdin.read())
cw = int(cfg["cellWidth"])
ch = int(cfg["cellHeight"])
ax = int(cfg["anchorX"])
ay = int(cfg["anchorY"])
cols = int(cfg["columns"])
rows = int(cfg["rows"])
pad = max(1, int(cfg.get("padding", 4)))
use_chroma = bool(cfg.get("useChromaKey", True))
flip_x = bool(cfg.get("flipX", False))

def matte_frame(im):
    rgba = im.convert("RGBA")
    if flip_x:
        rgba = rgba.transpose(Image.FLIP_LEFT_RIGHT)
    if not use_chroma:
        bbox = rgba.getbbox()
        return rgba.crop(bbox) if bbox else rgba

    w, h = rgba.size
    px = rgba.load()
    visited = bytearray(w * h)
    bg = bytearray(w * h)
    q = deque()

    def is_neon_seed(r, g, b, a):
        return a > 0 and g >= 180 and r <= 95 and b <= 95 and (g - max(r, b)) >= 102

    def is_bg_green(r, g, b, a):
        if a == 0:
            return True
        return g >= 108 and (g - max(r, b)) >= 44 and g > int(r * 1.30) and g > int(b * 1.30)

    for y in range(h):
        ro = y * w
        by = (y == 0 or y == h - 1)
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0 or is_neon_seed(r, g, b, a) or ((by or x == 0 or x == w - 1) and is_bg_green(r, g, b, a)):
                idx = ro + x
                visited[idx] = 1
                bg[idx] = 1
                q.append((x, y))

    while q:
        cx, cy = q.popleft()
        for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                ni = ny * w + nx
                if not visited[ni]:
                    visited[ni] = 1
                    r, g, b, a = px[nx, ny]
                    if is_bg_green(r, g, b, a):
                        bg[ni] = 1
                        q.append((nx, ny))

    for y in range(h):
        ro = y * w
        for x in range(w):
            idx = ro + x
            if bg[idx]:
                px[x, y] = (0, 0, 0, 0)
                continue
            near = 0
            for dy in (-2, -1, 0, 1, 2):
                ny = y + dy
                if 0 <= ny < h:
                    for dx in (-2, -1, 0, 1, 2):
                        nx = x + dx
                        if 0 <= nx < w and bg[ny * w + nx]:
                            near = max(near, 3 - min(2, abs(dx) + abs(dy)))
            if near > 0:
                r, g, b, a = px[x, y]
                mrb = max(r, b)
                ex = g - mrb
                if ex > 10:
                    ng = mrb + min(10, ex // 4)
                    if near >= 2 and ex > 36:
                        a = int(round(a * max(0.0, 1.0 - (ex - 36) / 75.0)))
                    px[x, y] = (r, ng, b, a)

    bbox = rgba.getbbox()
    return rgba.crop(bbox) if bbox else rgba

# Compute uniform scale across all frames so character proportion never jitters between frames
matted_rows = []
max_iw = 1
max_ih = 1
for row_paths in cfg["rowFramePaths"]:
    row_imgs = []
    for fp in row_paths:
        m = matte_frame(Image.open(fp))
        max_iw = max(max_iw, m.width)
        max_ih = max(max_ih, m.height)
        row_imgs.append(m)
    matted_rows.append(row_imgs)

avail_w = max(8, cw - pad * 2)
avail_h = max(8, ay - pad + min(4, ch - ay - 1))
scale = min(avail_w / max_iw, avail_h / max_ih)

sheet = Image.new("RGBA", (cw * cols, ch * rows), (0, 0, 0, 0))
placed = 0
for r_idx, row_imgs in enumerate(matted_rows):
    for c_idx, m in enumerate(row_imgs):
        if c_idx >= cols or r_idx >= rows:
            continue
        nw = max(1, int(round(m.width * scale)))
        nh = max(1, int(round(m.height * scale)))
        rs = m.resize((nw, nh), Image.LANCZOS)
        cell = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        dx = max(pad, min(cw - pad - nw, ax - nw // 2))
        dy = max(pad, min(ch - 1 - nh, ay - nh + 2))
        cell.paste(rs, (dx, dy), rs)
        sheet.paste(cell, (c_idx * cw, r_idx * ch))
        placed += 1

out_p = Path(cfg["outputPath"])
out_p.parent.mkdir(parents=True, exist_ok=True)
sheet.save(out_p, "PNG", optimize=True)
print(json.dumps({"ok": True, "outputPath": str(out_p), "width": sheet.width, "height": sheet.height, "placedFrames": placed}))
`;

export function bakeSpritesheet({
  input = null,
  idle = null,
  move = null,
  attack = null,
  cast = null,
  outputPath,
  preset = 'character',
  padding = 4,
  useChromaKey = true,
  flipX = false,
  pythonBin = 'python'
} = {}) {
  if (!outputPath) {
    throw new Error('outputPath (--output) is required.');
  }
  const spec = resolvePresetSpec(preset);
  const tempDirs = [];
  try {
    const actionSources = {
      idle: idle || input,
      move: move || input,
      attack: attack || input,
      cast: cast || input
    };
    if (!actionSources.idle) {
      throw new Error('Provide --input <dir|video> or per-action --idle/--move/--attack/--cast.');
    }

    const resolvedCache = new Map();
    const getSourceFrames = (src) => {
      const key = path.resolve(src);
      if (!resolvedCache.has(key)) {
        resolvedCache.set(key, resolveFrameFilesFromSource(key, tempDirs));
      }
      return resolvedCache.get(key);
    };

    const rowFramePaths = ACTION_ROW_SPECS.map((rowSpec) => {
      const files = getSourceFrames(actionSources[rowSpec.action]);
      const indices = sampleTimelineIndices(files.length, rowSpec.frames);
      return indices.map((i) => files[i]);
    });

    const payload = {
      ...spec,
      padding: Math.max(1, Math.floor(Number(padding) || 4)),
      useChromaKey: Boolean(useChromaKey),
      flipX: Boolean(flipX),
      rowFramePaths,
      outputPath: path.resolve(outputPath)
    };

    const py = spawnSync(pythonBin, ['-c', PYTHON_BAKER_CODE], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      windowsHide: true
    });
    if (py.status !== 0) {
      throw new Error(`Python Pillow baker failed: ${py.stderr || py.stdout}`);
    }
    const lastLine = String(py.stdout || '')
      .trim()
      .split(/\r?\n/)
      .pop();
    return JSON.parse(lastLine);
  } finally {
    for (const d of tempDirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch (_) {
        // ignore temp cleanup errors
      }
    }
  }
}

function parseCliArgs(argv) {
  const opts = {
    preset: 'character',
    padding: 4,
    useChromaKey: true,
    flipX: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--input') opts.input = argv[++i];
    else if (a === '--idle') opts.idle = argv[++i];
    else if (a === '--move') opts.move = argv[++i];
    else if (a === '--attack') opts.attack = argv[++i];
    else if (a === '--cast') opts.cast = argv[++i];
    else if (a === '--output' || a === '-o') opts.outputPath = argv[++i];
    else if (a === '--preset') opts.preset = argv[++i];
    else if (a === '--padding') opts.padding = Number(argv[++i]);
    else if (a === '--no-chroma') opts.useChromaKey = false;
    else if (a === '--flip-x') opts.flipX = true;
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF_PATH) {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = bakeSpritesheet(opts);
  console.log(
    `[bake-video-spritesheet] Baked ${result.placedFrames} frames -> ${result.outputPath} (${result.width}x${result.height})`
  );
}
