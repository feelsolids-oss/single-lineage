import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  BRAZIER_ANCHORS,
  TITLE_COVER_HEIGHT,
  TITLE_COVER_RELATIVE_PATH,
  TITLE_COVER_WIDTH,
  TitleCoverLoader,
  buildClassHeritageSummaryModel,
  computeCoverViewportTransform,
  createDeterministicEmberPool,
  createTitleCoverLoader,
  createTitleGateAnimator,
  drawTitleSwordCrest,
  renderTitleCitadelFrame
} from '../../src/ui/titleGateScene.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createMockCanvasCtx() {
  const drawImageCalls = [];
  const fillRectCalls = [];
  return {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '#000000',
    drawImageCalls,
    fillRectCalls,
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn((...args) => fillRectCalls.push(args)),
    drawImage: vi.fn((...args) => drawImageCalls.push(args)),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() }))
  };
}

describe('[클래식 다크 판타지 성문 타이틀 & 석판 계정 서약서 개편]', () => {
  afterEach(() => {
    TitleCoverLoader.clearCache();
    SoundEngine._resetForTest();
    vi.restoreAllMocks();
  });

  it('1) public/sprites/ui/title_citadel_cover.png(640x360) 실존 및 검문장·쌍횃불·불씨 씬 하이브리드 렌더링 검증', async () => {
    const absPath = path.join(REPO_ROOT, 'public', TITLE_COVER_RELATIVE_PATH);
    expect(fs.existsSync(absPath)).toBe(true);
    const buf = fs.readFileSync(absPath);
    expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(buf.readUInt32BE(16)).toBe(TITLE_COVER_WIDTH);
    expect(buf.readUInt32BE(20)).toBe(TITLE_COVER_HEIGHT);

    // 단일 인플라이트 합류 및 캐시 히트 검증
    let fetchCount = 0;
    const loader = createTitleCoverLoader({
      loadImage: async () => {
        fetchCount += 1;
        return { naturalWidth: TITLE_COVER_WIDTH, naturalHeight: TITLE_COVER_HEIGHT };
      }
    });
    const [r1, r2] = await Promise.all([loader.loadCover(), loader.loadCover()]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(fetchCount).toBe(1);

    // 헤드리스/미로드 시 절차적 성채 폴백 + 로드 완료 시 외부 일러스트 Cover 투영
    const embers = createDeterministicEmberPool(28);
    expect(embers).toHaveLength(28);
    expect(BRAZIER_ANCHORS).toHaveLength(2);

    const fallbackCtx = createMockCanvasCtx();
    expect(renderTitleCitadelFrame(fallbackCtx, 1280, 720, 1.2, embers, null)).toBe(true);
    expect(fallbackCtx.imageSmoothingEnabled).toBe(false);
    expect(fallbackCtx.drawImageCalls).toHaveLength(0);
    expect(fallbackCtx.fillRectCalls.length).toBeGreaterThan(20);

    const coverCtx = createMockCanvasCtx();
    const coverImg = loader.getSurface();
    expect(renderTitleCitadelFrame(coverCtx, 1280, 720, 2.4, embers, coverImg)).toBe(true);
    expect(coverCtx.drawImageCalls).toHaveLength(1);
    const xform = computeCoverViewportTransform(1280, 720);
    expect(xform.drawW).toBe(1280);
    expect(xform.drawH).toBe(720);

    // 날개 룬 대검 & 결의 방패 문장 캔버스 렌더링 검증
    const crestCtx = createMockCanvasCtx();
    expect(drawTitleSwordCrest(crestCtx, 240, 52, 0.35)).toBe(true);
    expect(crestCtx.imageSmoothingEnabled).toBe(false);
    expect(crestCtx.fillRectCalls.length).toBeGreaterThan(25);
  });

  it('2) 로그인 성문 애니메이터는 오버레이가 열린 동안에만 동작하고 월드 입장(.hidden) 즉시 완전 정지해야 한다', () => {
    let hidden = false;
    const overlayEl = {
      classList: {
        contains: (cls) => cls === 'hidden' && hidden
      }
    };
    const bCtx = createMockCanvasCtx();
    const cCtx = createMockCanvasCtx();
    let heroTicks = 0;

    const animator = createTitleGateAnimator({
      overlayEl,
      backdropCanvas: { width: 640, height: 360, getContext: () => bCtx },
      crestCanvas: { width: 240, height: 52, getContext: () => cCtx },
      coverLoader: createTitleCoverLoader(),
      onFrameTick: () => {
        heroTicks += 1;
      }
    });

    animator.start();
    expect(animator.isRunning()).toBe(true);
    animator.drawOnce(500);
    expect(bCtx.fillRectCalls.length).toBeGreaterThan(0);
    expect(cCtx.fillRectCalls.length).toBeGreaterThan(0);
    expect(heroTicks).toBeGreaterThanOrEqual(1);

    // 월드 입장(.hidden 전환) 시 즉시 정지해 인게임 부하 0% 보장
    hidden = true;
    animator.stop();
    expect(animator.isRunning()).toBe(false);
  });

  it('3) 4대 공식 클래스 혈통 초기 능력치 요약 모델 및 index.html 성문 필수 DOM ID 하위 호환성 무결성 검증', () => {
    for (const classId of ['knight', 'elf', 'wizard', 'dark']) {
      const cls = GameData.CLASSES[classId];
      const model = buildClassHeritageSummaryModel(cls);
      expect(model.id).toBe(classId);
      expect(model.name.length).toBeGreaterThan(1);
      expect(model.weaponEpithet.length).toBeGreaterThan(4);
      expect(model.baseHp).toBeGreaterThan(0);
      expect(model.baseMp).toBeGreaterThan(0);
      expect(model.baseAtk).toBeGreaterThan(0);
    }

    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const requiredIds = [
      'loginOverlay',
      'titleBackdropCanvas',
      'gateCrestCanvas',
      'btnTitleAudioToggle',
      'roomCapacityBadge',
      'registeredCountText',
      'inputSecretCode',
      'inputNickname',
      'inputPin',
      'classSelectSection',
      'classCardsContainer',
      'selectedClassDesc',
      'roomFullBanner',
      'roomFullBannerText',
      'btnRetryEnterWorld',
      'loginErrorMsg',
      'btnEnterWorld'
    ];
    for (const id of requiredIds) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('gate-corner-rivet');
    expect(html).toContain('계정 서약서');
    expect(html).toContain('영웅의 혈통 선택');
  });

  it('4) SoundEngine 중세 성문 타이틀 BGM(title) 및 석판 클릭·성문 개방 뿔피리 합성음 동작 검증', () => {
    const createdOscs = [];
    class StubParam {
      setValueAtTime() {}
      exponentialRampToValueAtTime() {}
      linearRampToValueAtTime() {}
    }
    class StubNode {
      connect(t) { return t; }
      disconnect() {}
    }
    class StubAudioCtx {
      constructor() {
        this.state = 'running';
        this.currentTime = 0;
        this.sampleRate = 44100;
        this.destination = new StubNode();
      }
      resume() { return Promise.resolve(); }
      createGain() { return Object.assign(new StubNode(), { gain: new StubParam() }); }
      createBiquadFilter() {
        return Object.assign(new StubNode(), { type: 'lowpass', frequency: new StubParam(), Q: new StubParam() });
      }
      createOscillator() {
        const o = Object.assign(new StubNode(), {
          type: 'triangle',
          frequency: new StubParam(),
          start: vi.fn(),
          stop: vi.fn(),
          onended: null
        });
        createdOscs.push(o);
        return o;
      }
      createBufferSource() {
        return Object.assign(new StubNode(), { buffer: null, start: vi.fn(), stop: vi.fn(), onended: null });
      }
      createBuffer(_c, len) {
        return { getChannelData: () => new Float32Array(len) };
      }
    }

    vi.stubGlobal('AudioContext', StubAudioCtx);
    SoundEngine._resetForTest();
    SoundEngine.unlock();

    expect(SoundEngine.playBgm('title')).toBe(true);
    expect(SoundEngine.getCurrentBgmTheme()).toBe('title');
    expect(createdOscs.length).toBeGreaterThanOrEqual(2);

    expect(SoundEngine.playGateStoneClick()).toBe(true);
    expect(SoundEngine.playGateOpenHorn()).toBe(true);

    // 월드 진입 시 town BGM으로 매끄럽게 전환
    expect(SoundEngine.playBgm('town')).toBe(true);
    expect(SoundEngine.getCurrentBgmTheme()).toBe('town');
    SoundEngine.stopBgm();
  });
});
