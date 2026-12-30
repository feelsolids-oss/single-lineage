/* ==========================================================================
   titleGateScene.js - 클래식 다크 판타지 성문 타이틀 씬 · 검문장 엠블럼 · 횃불/불씨 애니메이터
   - 로그인 오버레이(#loginOverlay) 표시 중에만 동작하며, 월드 입장(.hidden) 또는
     백그라운드 탭 전환 시 requestAnimationFrame을 즉시 정지해 인게임 부하 0% 보장
   - 외부 일러스트(public/sprites/ui/title_citadel_cover.png, 640x360) 우선 렌더링 +
     미로드/오프라인/헤드리스(Vitest Node) 환경 무중단 절차적 성채 폴백 지원
   - 모든 픽셀 색상은 VALTRA_PALETTE_32 팔레트 규격을 준수
   ========================================================================== */

import { resolveAtlasAssetUrl } from '../gfx/atlasManifest.js';

export const TITLE_COVER_WIDTH = 640;
export const TITLE_COVER_HEIGHT = 360;
export const TITLE_COVER_RELATIVE_PATH = 'sprites/ui/title_citadel_cover.png';
export const TITLE_COVER_CACHE_VERSION = 'tb10';

// 640x360 원본 기준 좌/우 성문 벽면 화로 좌표
export const BRAZIER_ANCHORS = Object.freeze([
  Object.freeze({ x: 142, y: 192, phase: 0 }),
  Object.freeze({ x: 498, y: 192, phase: 1.9 })
]);

const PAL = Object.freeze({
  abyss_void: '#090b08',
  shadow_obsidian: '#141816',
  shadow_umbral: '#1f2428',
  shadow_crypt: '#2a1d24',
  earth_peat: '#241b14',
  earth_loam: '#3b2d20',
  stone_slate: '#353a3f',
  stone_ash: '#535b63',
  leather_dark: '#4a2c1d',
  steel_iron: '#6e7885',
  steel_blade: '#9aa6b5',
  steel_gleam: '#cfd8e3',
  cloth_indigo: '#2d3554',
  bone_parchment: '#e6dec8',
  blood_crimson: '#7a1c1c',
  blood_scarlet: '#c9302c',
  flame_ember: '#d95b16',
  flame_amber: '#f2992e',
  gold_antique: '#b8861b',
  gold_legend: '#f2c94c',
  holy_ivory: '#fff7d6'
});

const CLASS_WEAPON_EPITHETS = Object.freeze({
  knight: '중갑 판금 · 대검 & 방패 선봉',
  elf: '만곡 장궁 · 원거리 정령 사수',
  wizard: '비전 지팡이 · 광역 마도 & 치유',
  dark: '흑요 쌍검 · 초근접 치명 암습'
});

export function buildClassHeritageSummaryModel(cls = {}) {
  const id = String(cls.id || 'knight').trim().toLowerCase();
  return {
    id,
    name: String(cls.name || '철갑기사'),
    subTitle: String(cls.subTitle || '나이트'),
    weaponEpithet: CLASS_WEAPON_EPITHETS[id] || String(cls.roleSummary || ''),
    baseHp: Math.max(1, Number(cls.baseHp) || 200),
    baseMp: Math.max(1, Number(cls.baseMp) || 40),
    baseAtk: Math.max(1, Number(cls.baseAtk) || 15),
    baseDef: Math.max(0, Number(cls.baseDef) || 5),
    descHtml: String(cls.desc || '')
  };
}

export function computeCoverViewportTransform(
  viewW,
  viewH,
  srcW = TITLE_COVER_WIDTH,
  srcH = TITLE_COVER_HEIGHT
) {
  const safeViewW = Math.max(1, Number(viewW) || TITLE_COVER_WIDTH);
  const safeViewH = Math.max(1, Number(viewH) || TITLE_COVER_HEIGHT);
  const scale = Math.max(safeViewW / srcW, safeViewH / srcH);
  const drawW = Math.round(srcW * scale);
  const drawH = Math.round(srcH * scale);
  const offsetX = Math.round((safeViewW - drawW) * 0.5);
  const offsetY = Math.round((safeViewH - drawH) * 0.42);
  return { scale, drawW, drawH, offsetX, offsetY };
}

export function createDeterministicEmberPool(count = 26) {
  const n = Math.max(4, Math.min(64, Number(count) | 0));
  const list = [];
  let seed = 0x51f15e;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  for (let i = 0; i < n; i += 1) {
    const side = i % 2; // 0: left brazier, 1: right brazier, every 4th: drawbridge drift
    const fromBridge = i % 5 === 0;
    const baseAnchor = BRAZIER_ANCHORS[side];
    list.push({
      originX: fromBridge ? 170 + next() * 300 : baseAnchor.x + (next() - 0.5) * 18,
      originY: fromBridge ? 330 + next() * 24 : baseAnchor.y - 4,
      speedY: (fromBridge ? 14 : 22) + next() * 22,
      swayAmp: 4 + next() * 11,
      swayFreq: 1.1 + next() * 1.9,
      lifeSec: 2.2 + next() * 2.4,
      phaseOffset: next() * 10,
      sizePx: next() > 0.68 ? 2 : 1,
      colorKey: next() > 0.72 ? 'holy_ivory' : next() > 0.36 ? 'flame_amber' : 'flame_ember'
    });
  }
  return list;
}

export function createTitleCoverLoader(options = {}) {
  const baseUrl = options.baseUrl ?? null;
  const timeoutMs = Math.max(0, Number(options.timeoutMs ?? 5000));
  let state = 'UNLOADED'; // UNLOADED | LOADING | READY | FALLBACK
  let surface = null;
  let reason = null;
  let inFlight = null;

  function resolveLoader() {
    if (typeof options.loadImage === 'function') return options.loadImage;
    const Img =
      options.Image !== undefined ? options.Image : typeof Image === 'function' ? Image : null;
    if (!Img) return null;
    return (url) =>
      new Promise((resolve) => {
        let done = false;
        let timer = null;
        const finish = (res) => {
          if (done) return;
          done = true;
          if (timer) clearTimeout(timer);
          resolve(res);
        };
        try {
          const img = new Img();
          if ('decoding' in img) img.decoding = 'async';
          img.onload = () => finish({ ok: true, image: img });
          img.onerror = () => finish({ ok: false, reason: 'ASSET_MISSING_OR_ERROR' });
          if (timeoutMs > 0) {
            timer = setTimeout(() => finish({ ok: false, reason: 'LOAD_TIMEOUT' }), timeoutMs);
            if (timer && typeof timer.unref === 'function') timer.unref();
          }
          const sep = url.includes('?') ? '&' : '?';
          img.src = `${url}${sep}v=${TITLE_COVER_CACHE_VERSION}`;
        } catch (_) {
          finish({ ok: false, reason: 'ASSET_MISSING_OR_ERROR' });
        }
      });
  }

  function registerLoadedSurface(img) {
    const w = Number(img?.naturalWidth ?? img?.width ?? 0) || 0;
    const h = Number(img?.naturalHeight ?? img?.height ?? 0) || 0;
    if (w < TITLE_COVER_WIDTH || h < TITLE_COVER_HEIGHT) {
      state = 'FALLBACK';
      surface = null;
      reason = 'INVALID_DIMENSIONS';
      return false;
    }
    surface = img;
    state = 'READY';
    reason = null;
    return true;
  }

  function loadCover() {
    if (inFlight) return inFlight;
    if (state === 'READY' || state === 'FALLBACK') {
      return Promise.resolve({ ok: state === 'READY', state, surface, reason, fromCache: true });
    }
    const loaderFn = resolveLoader();
    if (!loaderFn) {
      state = 'FALLBACK';
      reason = 'HEADLESS_NO_IMAGE';
      return Promise.resolve({ ok: false, state, surface: null, reason, fromCache: false });
    }
    state = 'LOADING';
    const url = resolveAtlasAssetUrl(TITLE_COVER_RELATIVE_PATH, baseUrl);
    inFlight = Promise.resolve()
      .then(() => loaderFn(url))
      .then((res) => {
        inFlight = null;
        const img = res && typeof res === 'object' && 'ok' in res ? (res.ok ? res.image : null) : res;
        if (!img) {
          state = 'FALLBACK';
          reason = res?.reason || 'ASSET_MISSING_OR_ERROR';
          return { ok: false, state, surface: null, reason };
        }
        const ok = registerLoadedSurface(img);
        return { ok, state, surface: ok ? surface : null, reason };
      })
      .catch(() => {
        inFlight = null;
        state = 'FALLBACK';
        reason = 'ASSET_MISSING_OR_ERROR';
        return { ok: false, state, surface: null, reason };
      });
    return inFlight;
  }

  function clearCache() {
    state = 'UNLOADED';
    surface = null;
    reason = null;
    inFlight = null;
  }

  return {
    loadCover,
    registerLoadedSurface,
    getSurface: () => (state === 'READY' ? surface : null),
    getState: () => ({ state, ready: state === 'READY', reason }),
    clearCache
  };
}

export const TitleCoverLoader = createTitleCoverLoader();

/**
 * 상단 성문 타이틀 날개 대검 & 방패 문장 픽셀 아틀라스 렌더링 (#gateCrestCanvas, 기본 240x52)
 */
export function drawTitleSwordCrest(ctx, width = 240, height = 52, timeSec = 0) {
  if (!ctx || typeof ctx.fillRect !== 'function') return false;
  if (typeof ctx.clearRect === 'function') {
    ctx.clearRect(0, 0, width, height);
  }
  ctx.imageSmoothingEnabled = false;

  const p = 2; // 2px crisp pixel unit -> logical 120 x 26 grid
  const cx = Math.round(width * 0.5);
  const cy = Math.round(height * 0.5);
  const px = (gx, gy, gw, gh, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(cx + Math.round(gx * p), cy + Math.round(gy * p), Math.round(gw * p), Math.round(gh * p));
  };

  // 1) 좌·우 대칭 청동·강철 문장 날개 (Spread Heraldic Wings)
  const wingSpans = [
    { y: -4, inner: 10, outer: 46, col: PAL.gold_antique, hi: PAL.gold_legend },
    { y: -2, inner: 9, outer: 41, col: PAL.steel_iron, hi: PAL.steel_blade },
    { y: 0, inner: 8, outer: 35, col: PAL.stone_ash, hi: PAL.steel_iron },
    { y: 2, inner: 8, outer: 28, col: PAL.shadow_umbral, hi: PAL.stone_slate },
    { y: 4, inner: 7, outer: 20, col: PAL.gold_antique, hi: PAL.gold_legend }
  ];
  for (const w of wingSpans) {
    const len = w.outer - w.inner;
    // 외곽 1px 암흑 테두리
    px(-w.outer - 1, w.y - 1, len + 2, 3, PAL.abyss_void);
    px(w.inner - 1, w.y - 1, len + 2, 3, PAL.abyss_void);
    // 날개 본체 & 상단 하이라이트 깃
    px(-w.outer, w.y, len, 2, w.col);
    px(-w.outer + 1, w.y, Math.max(2, len - 3), 1, w.hi);
    px(w.inner, w.y, len, 2, w.col);
    px(w.inner + 2, w.y, Math.max(2, len - 3), 1, w.hi);
  }

  // 2) 중앙 흑요석·진홍 결의 방패 (Heater Shield)
  px(-10, -8, 20, 16, PAL.abyss_void);
  px(-9, -7, 18, 14, PAL.gold_antique);
  px(-8, -6, 16, 12, PAL.blood_crimson);
  px(-6, -5, 12, 9, PAL.shadow_obsidian);
  px(-7, 5, 14, 4, PAL.gold_antique);
  px(-5, 6, 10, 2, PAL.blood_crimson);
  px(-3, 8, 6, 3, PAL.gold_antique);

  // 3) 방패를 수직 관통하는 발트라 룬 대검 (Vertical Runic Broadsword)
  // 검자루 & 루비 폼멜
  px(-3, -12, 6, 3, PAL.abyss_void);
  px(-2, -11, 4, 2, PAL.gold_legend);
  px(-1, -11, 2, 1, PAL.blood_scarlet);
  px(-1, -9, 2, 3, PAL.leather_dark);
  // 황금 십자 코등이 (Crossguard)
  px(-12, -6, 24, 3, PAL.abyss_void);
  px(-11, -5, 22, 2, PAL.gold_antique);
  px(-9, -5, 18, 1, PAL.gold_legend);
  // 강철 검신 & 룬 홈
  px(-3, -3, 6, 14, PAL.abyss_void);
  px(-2, -3, 4, 13, PAL.steel_iron);
  px(-2, -3, 2, 12, PAL.steel_blade);
  px(-1, -2, 1, 9, PAL.steel_gleam);
  px(-1, 10, 2, 2, PAL.steel_gleam);

  // 4) 시간에 따라 검신과 황금 날개를 스쳐 지나가는 백금빛 금속 광택 (Blade Specular Sweep)
  const sweepCycle = (Number(timeSec) || 0) % 3.4;
  if (sweepCycle < 0.9) {
    const t = sweepCycle / 0.9; // 0..1
    const gx = Math.round(-36 + t * 72);
    const gy = Math.round(-5 + (t - 0.5) * 6);
    px(gx, gy, 3, 1, PAL.holy_ivory);
    px(0, Math.round(-3 + t * 11), 2, 2, PAL.holy_ivory);
  }

  return true;
}

function drawProceduralCitadelFallback(ctx, viewW, viewH) {
  ctx.fillStyle = PAL.abyss_void;
  ctx.fillRect(0, 0, viewW, viewH);

  // 밤하늘 어두운 인디고 밴드
  ctx.fillStyle = PAL.shadow_obsidian;
  ctx.fillRect(0, 0, viewW, Math.round(viewH * 0.72));
  ctx.fillStyle = PAL.cloth_indigo;
  ctx.fillRect(0, Math.round(viewH * 0.12), viewW, Math.round(viewH * 0.28));

  // 좌우 성탑 실루엣
  const pillarW = Math.max(54, Math.round(viewW * 0.18));
  ctx.fillStyle = PAL.shadow_umbral;
  ctx.fillRect(0, Math.round(viewH * 0.08), pillarW, viewH);
  ctx.fillRect(viewW - pillarW, Math.round(viewH * 0.08), pillarW, viewH);

  // 하단 성문 돌다리 바닥
  ctx.fillStyle = PAL.shadow_obsidian;
  ctx.fillRect(0, Math.round(viewH * 0.74), viewW, Math.round(viewH * 0.26));
}

/**
 * 풀스크린 성문 배경 캔버스 1프레임 렌더링 (640x360 일러스트 + 실시간 쌍횃불 화염·광륜·불씨·안개)
 */
export function renderTitleCitadelFrame(
  ctx,
  viewW,
  viewH,
  timeSec = 0,
  embers = [],
  coverSurface = null
) {
  if (!ctx || typeof ctx.fillRect !== 'function') return false;
  const W = Math.max(1, Math.round(Number(viewW) || TITLE_COVER_WIDTH));
  const H = Math.max(1, Math.round(Number(viewH) || TITLE_COVER_HEIGHT));
  ctx.imageSmoothingEnabled = false;

  const xform = computeCoverViewportTransform(W, H, TITLE_COVER_WIDTH, TITLE_COVER_HEIGHT);
  const toScreenX = (lx) => Math.round(xform.offsetX + lx * xform.scale);
  const toScreenY = (ly) => Math.round(xform.offsetY + ly * xform.scale);
  const pxUnit = Math.max(2, Math.round(xform.scale));

  // 1) 트랙 B 640x360 성채 일러스트 또는 트랙 A 절차적 성채 폴백
  if (coverSurface && typeof ctx.drawImage === 'function') {
    ctx.fillStyle = PAL.abyss_void;
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(
      coverSurface,
      0,
      0,
      TITLE_COVER_WIDTH,
      TITLE_COVER_HEIGHT,
      xform.offsetX,
      xform.offsetY,
      xform.drawW,
      xform.drawH
    );
  } else {
    drawProceduralCitadelFallback(ctx, W, H);
  }

  // 2) 성문 좌·우 벽면 화로 실시간 일렁이는 도트 불꽃 & 따뜻한 횃불 광륜
  for (let b = 0; b < BRAZIER_ANCHORS.length; b += 1) {
    const br = BRAZIER_ANCHORS[b];
    const sx = toScreenX(br.x);
    const sy = toScreenY(br.y);
    const flicker = Math.sin(timeSec * 8.5 + br.phase) * 0.5 + Math.cos(timeSec * 13.7 + br.phase) * 0.5;
    const swayPx = Math.round(flicker * pxUnit * 1.4);
    const stretchPx = Math.round(Math.sin(timeSec * 11.2 + br.phase) * pxUnit * 1.5);

    if (typeof ctx.createRadialGradient === 'function') {
      const haloR = Math.round((72 + flicker * 9) * xform.scale);
      const grad = ctx.createRadialGradient(sx, sy - pxUnit * 3, 2, sx, sy - pxUnit * 3, haloR);
      grad.addColorStop(0, 'rgba(242, 153, 46, 0.28)');
      grad.addColorStop(0.45, 'rgba(217, 91, 22, 0.11)');
      grad.addColorStop(1, 'rgba(9, 11, 8, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(sx - haloR, sy - haloR, haloR * 2, haloR * 2);
    }

    // 4단 픽셀 화염 혀 (crimson -> ember -> amber -> holy_ivory)
    ctx.fillStyle = PAL.blood_scarlet;
    ctx.fillRect(
      sx - pxUnit * 4 + Math.round(swayPx * 0.4),
      sy - pxUnit * 9 - stretchPx,
      pxUnit * 8,
      pxUnit * 8 + stretchPx
    );
    ctx.fillStyle = PAL.flame_ember;
    ctx.fillRect(
      sx - pxUnit * 3 + swayPx,
      sy - pxUnit * 11 - stretchPx,
      pxUnit * 6,
      pxUnit * 9 + stretchPx
    );
    ctx.fillStyle = PAL.flame_amber;
    ctx.fillRect(
      sx - pxUnit * 2 + swayPx,
      sy - pxUnit * 8 - Math.round(stretchPx * 0.5),
      pxUnit * 4,
      pxUnit * 6
    );
    ctx.fillStyle = PAL.holy_ivory;
    ctx.fillRect(sx - pxUnit, sy - pxUnit * 5, pxUnit * 2, pxUnit * 3);
  }

  // 3) 피어오르는 잿불 불씨 파티클 (결정론적 풀 순환 · GC 할당 0건)
  if (Array.isArray(embers) && embers.length > 0) {
    for (let i = 0; i < embers.length; i += 1) {
      const em = embers[i];
      const age = (timeSec + em.phaseOffset) % em.lifeSec;
      const progress = age / em.lifeSec;
      const lx =
        em.originX + Math.sin((timeSec + em.phaseOffset) * em.swayFreq) * em.swayAmp * progress;
      const ly = em.originY - age * em.speedY;
      const ex = toScreenX(lx);
      const ey = toScreenY(ly);
      if (ex < -8 || ex > W + 8 || ey < -8 || ey > H + 8) continue;
      const sz = em.sizePx * pxUnit;
      const alpha = progress < 0.15 ? progress / 0.15 : 1 - (progress - 0.15) / 0.85;
      if (typeof ctx.save === 'function' && typeof ctx.restore === 'function') {
        ctx.save();
        ctx.globalAlpha = Math.max(0.08, Math.min(0.95, alpha));
        ctx.fillStyle = PAL[em.colorKey] || PAL.flame_amber;
        ctx.fillRect(ex, ey, sz, sz);
        ctx.restore();
      } else {
        ctx.fillStyle = PAL[em.colorKey] || PAL.flame_amber;
        ctx.fillRect(ex, ey, sz, sz);
      }
    }
  }

  // 4) 하단 돌다리 지면 밤안개 밴드 & 중앙 석판 가독성 다크 비네팅
  if (typeof ctx.createLinearGradient === 'function') {
    const mistY = Math.round(H * 0.68);
    const mistShift = Math.sin(timeSec * 0.7) * 0.04;
    const mist = ctx.createLinearGradient(0, mistY, 0, H);
    mist.addColorStop(0, 'rgba(9, 11, 8, 0)');
    mist.addColorStop(0.55, `rgba(31, 36, 40, ${(0.18 + mistShift).toFixed(3)})`);
    mist.addColorStop(1, 'rgba(9, 11, 8, 0.72)');
    ctx.fillStyle = mist;
    ctx.fillRect(0, mistY, W, H - mistY);
  }

  return true;
}

/**
 * 로그인 성문 전용 경량 애니메이터
 * - #loginOverlay가 화면에 열려 있을 때만 동작하며, 월드 입장(.hidden) 즉시 완전 정지
 */
export function createTitleGateAnimator({
  overlayEl = null,
  backdropCanvas = null,
  crestCanvas = null,
  coverLoader = TitleCoverLoader,
  onFrameTick = null
} = {}) {
  const embers = createDeterministicEmberPool(28);
  let rafId = null;
  let running = false;
  let startMs = 0;
  let lastHeroTickMs = 0;

  function isOverlayVisible() {
    if (!overlayEl) return false;
    if (overlayEl.classList?.contains('hidden')) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    return true;
  }

  function syncBackdropSize() {
    if (!backdropCanvas || typeof window === 'undefined') return;
    const targetW = Math.max(320, Math.floor(window.innerWidth || 1280));
    const targetH = Math.max(240, Math.floor(window.innerHeight || 720));
    if (backdropCanvas.width !== targetW || backdropCanvas.height !== targetH) {
      backdropCanvas.width = targetW;
      backdropCanvas.height = targetH;
    }
  }

  function drawOnce(nowMs = 0) {
    const timeSec = Math.max(0, (nowMs - startMs) / 1000);
    if (backdropCanvas && typeof backdropCanvas.getContext === 'function') {
      syncBackdropSize();
      const bCtx = backdropCanvas.getContext('2d');
      if (bCtx) {
        renderTitleCitadelFrame(
          bCtx,
          backdropCanvas.width,
          backdropCanvas.height,
          timeSec,
          embers,
          coverLoader?.getSurface?.() || null
        );
      }
    }
    if (crestCanvas && typeof crestCanvas.getContext === 'function') {
      const cCtx = crestCanvas.getContext('2d');
      if (cCtx) {
        drawTitleSwordCrest(cCtx, crestCanvas.width, crestCanvas.height, timeSec);
      }
    }
    if (typeof onFrameTick === 'function' && nowMs - lastHeroTickMs >= 110) {
      lastHeroTickMs = nowMs;
      onFrameTick(timeSec);
    }
  }

  function step(nowMs) {
    if (!running || !isOverlayVisible()) {
      stop();
      return;
    }
    drawOnce(nowMs);
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(step);
    }
  }

  function start() {
    if (running) return;
    if (!isOverlayVisible()) return;
    running = true;
    startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    lastHeroTickMs = 0;
    coverLoader?.loadCover?.().then(() => {
      if (running && isOverlayVisible()) {
        drawOnce(typeof performance !== 'undefined' ? performance.now() : Date.now());
      }
    });
    drawOnce(startMs);
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(step);
    }
  }

  function stop() {
    running = false;
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  }

  return {
    start,
    stop,
    drawOnce,
    isRunning: () => running
  };
}
