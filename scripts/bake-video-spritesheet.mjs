#!/usr/bin/env node
/* ==========================================================================
   bake-video-spritesheet.mjs - [Phase C51/C52] Google Flow 영상(.mp4/.webm) · 연번 PNG 프레임 -> 6x4 스프라이트 시트 자동 베이커
   - 외부 Python/Pillow 런타임 의존 0건 (Node 내장 node:zlib 순수 RGBA PNG 디코더·인코더 및 분리형 Lanczos-3 리샘플러 내장)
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
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeAscii, dataBuf) {
  const typeBuf = Buffer.from(typeAscii, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

export function encodeRgbaPng({ width, height, data }) {
  const w = Math.max(1, Math.floor(Number(width)));
  const h = Math.max(1, Math.floor(Number(height)));
  if (!data || data.length < w * h * 4) {
    throw new Error(`Invalid RGBA buffer length: expected ${w * h * 4}, got ${data?.length ?? 0}`);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth: 8
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = w * 4 + 1;
  const raw = Buffer.allocUnsafe(h * rowStride);
  for (let y = 0; y < h; y += 1) {
    const dstRow = y * rowStride;
    const srcRow = y * w * 4;
    raw[dstRow] = 0; // filter: None
    for (let i = 0; i < w * 4; i += 1) {
      raw[dstRow + 1 + i] = data[srcRow + i];
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePngToRgba(inputPathOrBuffer) {
  const buf = Buffer.isBuffer(inputPathOrBuffer)
    ? inputPathOrBuffer
    : fs.readFileSync(inputPathOrBuffer);

  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + len;
    if (chunkEnd + 4 > buf.length) break;
    const chunk = buf.subarray(chunkStart, chunkEnd);

    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === 'PLTE') {
      palette = chunk;
    } else if (type === 'tRNS') {
      trns = chunk;
    } else if (type === 'IDAT') {
      idatChunks.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
    offset = chunkEnd + 4;
  }

  if (width <= 0 || height <= 0) {
    throw new Error('PNG missing valid IHDR dimensions');
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`Unsupported PNG bitDepth=${bitDepth} interlace=${interlace} (requires 8-bit non-interlaced PNG)`);
  }

  const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByType[colorType];
  if (!channels) {
    throw new Error(`Unsupported PNG colorType=${colorType}`);
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = channels;
  const scanStride = width * bpp;
  if (inflated.length < height * (1 + scanStride)) {
    throw new Error('Truncated PNG IDAT stream');
  }

  const recon = new Uint8Array(height * scanStride);
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * (1 + scanStride)];
    const srcOff = y * (1 + scanStride) + 1;
    const dstOff = y * scanStride;
    const prevOff = (y - 1) * scanStride;

    for (let x = 0; x < scanStride; x += 1) {
      const rawByte = inflated[srcOff + x];
      const left = x >= bpp ? recon[dstOff + x - bpp] : 0;
      const up = y > 0 ? recon[prevOff + x] : 0;
      const upLeft = y > 0 && x >= bpp ? recon[prevOff + x - bpp] : 0;

      let val = rawByte;
      if (filter === 1) val = (rawByte + left) & 0xff;
      else if (filter === 2) val = (rawByte + up) & 0xff;
      else if (filter === 3) val = (rawByte + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (rawByte + paethPredictor(left, up, upLeft)) & 0xff;
      else if (filter !== 0) throw new Error(`Unsupported PNG row filter=${filter}`);

      recon[dstOff + x] = val;
    }
  }

  const out = new Uint8Array(width * height * 4);
  const pixelCount = width * height;
  if (colorType === 6) {
    out.set(recon);
  } else if (colorType === 2) {
    const hasRgbTrns = trns && trns.length >= 6;
    const tr = hasRgbTrns ? trns.readUInt16BE(0) & 0xff : -1;
    const tg = hasRgbTrns ? trns.readUInt16BE(2) & 0xff : -1;
    const tb = hasRgbTrns ? trns.readUInt16BE(4) & 0xff : -1;
    for (let i = 0; i < pixelCount; i += 1) {
      const r = recon[i * 3];
      const g = recon[i * 3 + 1];
      const b = recon[i * 3 + 2];
      out[i * 4] = r;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = b;
      out[i * 4 + 3] = r === tr && g === tg && b === tb ? 0 : 255;
    }
  } else if (colorType === 3) {
    if (!palette) throw new Error('Indexed PNG missing PLTE chunk');
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = recon[i];
      const pOff = idx * 3;
      out[i * 4] = palette[pOff] ?? 0;
      out[i * 4 + 1] = palette[pOff + 1] ?? 0;
      out[i * 4 + 2] = palette[pOff + 2] ?? 0;
      out[i * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  } else if (colorType === 0) {
    const tg = trns && trns.length >= 2 ? trns.readUInt16BE(0) & 0xff : -1;
    for (let i = 0; i < pixelCount; i += 1) {
      const g = recon[i];
      out[i * 4] = g;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = g;
      out[i * 4 + 3] = g === tg ? 0 : 255;
    }
  } else if (colorType === 4) {
    for (let i = 0; i < pixelCount; i += 1) {
      const g = recon[i * 2];
      out[i * 4] = g;
      out[i * 4 + 1] = g;
      out[i * 4 + 2] = g;
      out[i * 4 + 3] = recon[i * 2 + 1];
    }
  }

  return { width, height, data: out };
}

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
  const candidates = [process.env.FFMPEG_PATH, 'ffmpeg', 'ffmpeg.exe'].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ['-version'], { encoding: 'utf8', windowsHide: true });
    if (res.status === 0) return bin;
  }
  return null;
}

function convertNonPngWithFfmpegOrThrow(filePath, tempDirs) {
  const ffmpegBin = detectFfmpegBinary();
  if (!ffmpegBin) {
    throw new Error(
      `Non-PNG frame (${path.basename(filePath)}) requires PNG input or ffmpeg in PATH.`
    );
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'valtra-frame-png-'));
  tempDirs.push(tmpDir);
  const outPng = path.join(tmpDir, 'converted.png');
  const ff = spawnSync(ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y', '-i', filePath, outPng], {
    encoding: 'utf8',
    windowsHide: true
  });
  if (ff.status !== 0) {
    throw new Error(`Failed converting ${filePath} to PNG: ${ff.stderr || ff.stdout}`);
  }
  return decodePngToRgba(outPng);
}

function loadFrameRgba(filePath, tempDirs) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') {
    return decodePngToRgba(filePath);
  }
  return convertNonPngWithFfmpegOrThrow(filePath, tempDirs);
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

function flipHorizontalRgba(img) {
  const { width, height, data } = img;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const src = rowOff + x * 4;
      const dst = rowOff + (width - 1 - x) * 4;
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
    }
  }
  return { width, height, data: out };
}

function cropToOpaqueBbox(img) {
  const { width, height, data } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (data[rowOff + x * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { width, height, data: new Uint8Array(data) };
  }

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const cropped = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y += 1) {
    const srcStart = ((minY + y) * width + minX) * 4;
    const dstStart = y * cw * 4;
    cropped.set(data.subarray(srcStart, srcStart + cw * 4), dstStart);
  }
  return { width: cw, height: ch, data: cropped };
}

function isNeonSeed(r, g, b, a) {
  return a > 0 && g >= 180 && r <= 95 && b <= 95 && g - Math.max(r, b) >= 102;
}

function isBgGreen(r, g, b, a) {
  if (a === 0) return true;
  return g >= 108 && g - Math.max(r, b) >= 44 && g > Math.floor(r * 1.3) && g > Math.floor(b * 1.3);
}

function matteFrameRgba(sourceImg, { useChromaKey = true, flipX = false } = {}) {
  const base = flipX
    ? flipHorizontalRgba(sourceImg)
    : { width: sourceImg.width, height: sourceImg.height, data: new Uint8Array(sourceImg.data) };

  if (!useChromaKey) {
    return cropToOpaqueBbox(base);
  }

  const { width: w, height: h, data } = base;
  const total = w * h;
  const visited = new Uint8Array(total);
  const bg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let qHead = 0;
  let qTail = 0;

  for (let y = 0; y < h; y += 1) {
    const ro = y * w;
    const borderY = y === 0 || y === h - 1;
    for (let x = 0; x < w; x += 1) {
      const idx = ro + x;
      const p = idx * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const a = data[p + 3];
      if (
        a === 0 ||
        isNeonSeed(r, g, b, a) ||
        ((borderY || x === 0 || x === w - 1) && isBgGreen(r, g, b, a))
      ) {
        visited[idx] = 1;
        bg[idx] = 1;
        queue[qTail++] = idx;
      }
    }
  }

  while (qHead < qTail) {
    const curr = queue[qHead++];
    const cx = curr % w;
    const cy = (curr - cx) / w;

    if (cx > 0) {
      const ni = curr - 1;
      if (!visited[ni]) {
        visited[ni] = 1;
        const p = ni * 4;
        if (isBgGreen(data[p], data[p + 1], data[p + 2], data[p + 3])) {
          bg[ni] = 1;
          queue[qTail++] = ni;
        }
      }
    }
    if (cx + 1 < w) {
      const ni = curr + 1;
      if (!visited[ni]) {
        visited[ni] = 1;
        const p = ni * 4;
        if (isBgGreen(data[p], data[p + 1], data[p + 2], data[p + 3])) {
          bg[ni] = 1;
          queue[qTail++] = ni;
        }
      }
    }
    if (cy > 0) {
      const ni = curr - w;
      if (!visited[ni]) {
        visited[ni] = 1;
        const p = ni * 4;
        if (isBgGreen(data[p], data[p + 1], data[p + 2], data[p + 3])) {
          bg[ni] = 1;
          queue[qTail++] = ni;
        }
      }
    }
    if (cy + 1 < h) {
      const ni = curr + w;
      if (!visited[ni]) {
        visited[ni] = 1;
        const p = ni * 4;
        if (isBgGreen(data[p], data[p + 1], data[p + 2], data[p + 3])) {
          bg[ni] = 1;
          queue[qTail++] = ni;
        }
      }
    }
  }

  for (let y = 0; y < h; y += 1) {
    const ro = y * w;
    for (let x = 0; x < w; x += 1) {
      const idx = ro + x;
      const p = idx * 4;
      if (bg[idx]) {
        data[p] = 0;
        data[p + 1] = 0;
        data[p + 2] = 0;
        data[p + 3] = 0;
        continue;
      }

      let near = 0;
      for (let dy = -2; dy <= 2; dy += 1) {
        const ny = y + dy;
        if (ny >= 0 && ny < h) {
          const nro = ny * w;
          for (let dx = -2; dx <= 2; dx += 1) {
            const nx = x + dx;
            if (nx >= 0 && nx < w && bg[nro + nx]) {
              const score = 3 - Math.min(2, Math.abs(dx) + Math.abs(dy));
              if (score > near) near = score;
            }
          }
        }
      }

      if (near > 0) {
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        let a = data[p + 3];
        const mrb = Math.max(r, b);
        const ex = g - mrb;
        if (ex > 10) {
          const ng = mrb + Math.min(10, Math.floor(ex / 4));
          if (near >= 2 && ex > 36) {
            a = Math.round(a * Math.max(0, 1 - (ex - 36) / 75));
          }
          data[p + 1] = ng;
          data[p + 3] = a;
        }
      }
    }
  }

  return cropToOpaqueBbox(base);
}

function sinc(x) {
  if (x === 0) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function lanczosKernel(x, a = 3) {
  const ax = Math.abs(x);
  if (ax >= a) return 0;
  return sinc(x) * sinc(x / a);
}

function buildResampleContributors(srcSize, dstSize, a = 3) {
  const scale = dstSize / srcSize;
  const filterScale = scale < 1 ? scale : 1;
  const support = a / filterScale;
  const contributors = new Array(dstSize);

  for (let dst = 0; dst < dstSize; dst += 1) {
    const center = (dst + 0.5) / scale - 0.5;
    const left = Math.max(0, Math.floor(center - support));
    const right = Math.min(srcSize - 1, Math.ceil(center + support));
    const indices = [];
    const weights = [];
    let sum = 0;
    for (let src = left; src <= right; src += 1) {
      const w = lanczosKernel((src - center) * filterScale, a);
      if (w !== 0) {
        indices.push(src);
        weights.push(w);
        sum += w;
      }
    }
    if (sum !== 0) {
      for (let i = 0; i < weights.length; i += 1) {
        weights[i] /= sum;
      }
    } else {
      const fallback = Math.max(0, Math.min(srcSize - 1, Math.round(center)));
      indices.push(fallback);
      weights.push(1);
    }
    contributors[dst] = { indices, weights };
  }
  return contributors;
}

function resizeRgbaLanczos(img, targetW, targetH) {
  const sw = img.width;
  const sh = img.height;
  const dw = Math.max(1, Math.floor(targetW));
  const dh = Math.max(1, Math.floor(targetH));
  if (sw === dw && sh === dh) {
    return { width: sw, height: sh, data: new Uint8Array(img.data) };
  }

  // Premultiply alpha before Lanczos filtering so transparent borders never bleed dark fringes
  const horiz = new Float32Array(dw * sh * 4);
  const xContrib = buildResampleContributors(sw, dw, 3);
  for (let y = 0; y < sh; y += 1) {
    const srcRow = y * sw * 4;
    const dstRow = y * dw * 4;
    for (let x = 0; x < dw; x += 1) {
      const { indices, weights } = xContrib[x];
      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;
      for (let k = 0; k < indices.length; k += 1) {
        const p = srcRow + indices[k] * 4;
        const w = weights[k];
        const a = img.data[p + 3] / 255;
        pr += img.data[p] * a * w;
        pg += img.data[p + 1] * a * w;
        pb += img.data[p + 2] * a * w;
        pa += img.data[p + 3] * w;
      }
      const d = dstRow + x * 4;
      horiz[d] = pr;
      horiz[d + 1] = pg;
      horiz[d + 2] = pb;
      horiz[d + 3] = pa;
    }
  }

  const out = new Uint8Array(dw * dh * 4);
  const yContrib = buildResampleContributors(sh, dh, 3);
  for (let y = 0; y < dh; y += 1) {
    const { indices, weights } = yContrib[y];
    const dstRow = y * dw * 4;
    for (let x = 0; x < dw; x += 1) {
      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;
      for (let k = 0; k < indices.length; k += 1) {
        const p = (indices[k] * dw + x) * 4;
        const w = weights[k];
        pr += horiz[p] * w;
        pg += horiz[p + 1] * w;
        pb += horiz[p + 2] * w;
        pa += horiz[p + 3] * w;
      }
      const alphaByte = Math.max(0, Math.min(255, Math.round(pa)));
      const d = dstRow + x * 4;
      if (alphaByte === 0) {
        out[d] = 0;
        out[d + 1] = 0;
        out[d + 2] = 0;
        out[d + 3] = 0;
      } else {
        const invA = 255 / Math.max(1, pa);
        out[d] = Math.max(0, Math.min(255, Math.round(pr * invA)));
        out[d + 1] = Math.max(0, Math.min(255, Math.round(pg * invA)));
        out[d + 2] = Math.max(0, Math.min(255, Math.round(pb * invA)));
        out[d + 3] = alphaByte;
      }
    }
  }

  return { width: dw, height: dh, data: out };
}

function pasteAlphaOver(sheetData, sheetW, sheetH, sprite, dstX, dstY) {
  const { width: sw, height: sh, data: sData } = sprite;
  for (let y = 0; y < sh; y += 1) {
    const ty = dstY + y;
    if (ty < 0 || ty >= sheetH) continue;
    for (let x = 0; x < sw; x += 1) {
      const tx = dstX + x;
      if (tx < 0 || tx >= sheetW) continue;
      const sp = (y * sw + x) * 4;
      const sa = sData[sp + 3];
      if (sa === 0) continue;
      const dp = (ty * sheetW + tx) * 4;
      if (sa === 255 || sheetData[dp + 3] === 0) {
        sheetData[dp] = sData[sp];
        sheetData[dp + 1] = sData[sp + 1];
        sheetData[dp + 2] = sData[sp + 2];
        sheetData[dp + 3] = sa;
      } else {
        const sAf = sa / 255;
        const dAf = (sheetData[dp + 3] / 255) * (1 - sAf);
        const outA = sAf + dAf;
        sheetData[dp] = Math.round((sData[sp] * sAf + sheetData[dp] * dAf) / outA);
        sheetData[dp + 1] = Math.round((sData[sp + 1] * sAf + sheetData[dp + 1] * dAf) / outA);
        sheetData[dp + 2] = Math.round((sData[sp + 2] * sAf + sheetData[dp + 2] * dAf) / outA);
        sheetData[dp + 3] = Math.round(outA * 255);
      }
    }
  }
}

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
  flipX = false
} = {}) {
  if (!outputPath) {
    throw new Error('outputPath (--output) is required.');
  }
  const spec = resolvePresetSpec(preset);
  const pad = Math.max(1, Math.floor(Number(padding) || 4));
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

    const mattedCache = new Map();
    const getMattedFrame = (fp) => {
      const absFp = path.resolve(fp);
      if (!mattedCache.has(absFp)) {
        const raw = loadFrameRgba(absFp, tempDirs);
        mattedCache.set(
          absFp,
          matteFrameRgba(raw, {
            useChromaKey: Boolean(useChromaKey),
            flipX: Boolean(flipX)
          })
        );
      }
      return mattedCache.get(absFp);
    };

    const mattedRows = [];
    let maxIw = 1;
    let maxIh = 1;
    for (const rowSpec of ACTION_ROW_SPECS) {
      const files = getSourceFrames(actionSources[rowSpec.action]);
      const indices = sampleTimelineIndices(files.length, rowSpec.frames);
      const rowImgs = [];
      for (const idx of indices) {
        const matted = getMattedFrame(files[idx]);
        if (matted.width > maxIw) maxIw = matted.width;
        if (matted.height > maxIh) maxIh = matted.height;
        rowImgs.push(matted);
      }
      mattedRows.push(rowImgs);
    }

    const cw = spec.cellWidth;
    const ch = spec.cellHeight;
    const ax = spec.anchorX;
    const ay = spec.anchorY;
    const cols = spec.columns;
    const rows = spec.rows;

    const availW = Math.max(8, cw - pad * 2);
    const availH = Math.max(8, ay - pad + Math.min(4, ch - ay - 1));
    const scale = Math.min(availW / maxIw, availH / maxIh);

    const sheetWidth = cw * cols;
    const sheetHeight = ch * rows;
    const sheetData = new Uint8Array(sheetWidth * sheetHeight * 4);
    let placedFrames = 0;

    for (let rIdx = 0; rIdx < mattedRows.length && rIdx < rows; rIdx += 1) {
      const rowImgs = mattedRows[rIdx];
      for (let cIdx = 0; cIdx < rowImgs.length && cIdx < cols; cIdx += 1) {
        const m = rowImgs[cIdx];
        const nw = Math.max(1, Math.round(m.width * scale));
        const nh = Math.max(1, Math.round(m.height * scale));
        const resized = resizeRgbaLanczos(m, nw, nh);
        const dx = Math.max(pad, Math.min(cw - pad - nw, ax - Math.floor(nw / 2)));
        const dy = Math.max(pad, Math.min(ch - 1 - nh, ay - nh + 2));
        pasteAlphaOver(sheetData, sheetWidth, sheetHeight, resized, cIdx * cw + dx, rIdx * ch + dy);
        placedFrames += 1;
      }
    }

    const absOut = path.resolve(outputPath);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, encodeRgbaPng({ width: sheetWidth, height: sheetHeight, data: sheetData }));

    return {
      ok: true,
      outputPath: absOut,
      width: sheetWidth,
      height: sheetHeight,
      placedFrames
    };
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
