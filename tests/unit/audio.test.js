import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SoundEngine } from '../../src/audio/soundEngine.js';

function createMockAudioContext() {
  const createdOscillators = [];
  const createdBufferSources = [];
  const createdGains = [];
  const createdFilters = [];

  class MockAudioParam {
    constructor(initial = 0) {
      this.value = initial;
      this.calls = [];
    }
    setValueAtTime(val, time) {
      this.value = val;
      this.calls.push({ fn: 'setValueAtTime', val, time });
    }
    exponentialRampToValueAtTime(val, time) {
      this.calls.push({ fn: 'exponentialRampToValueAtTime', val, time });
    }
    linearRampToValueAtTime(val, time) {
      this.calls.push({ fn: 'linearRampToValueAtTime', val, time });
    }
  }

  class MockNode {
    constructor(kind) {
      this.kind = kind;
      this.connected = [];
      this.disconnected = false;
    }
    connect(target) {
      this.connected.push(target);
      return target;
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  class MockGainNode extends MockNode {
    constructor() {
      super('gain');
      this.gain = new MockAudioParam(1);
    }
  }

  class MockFilterNode extends MockNode {
    constructor() {
      super('filter');
      this.type = 'lowpass';
      this.frequency = new MockAudioParam(1000);
      this.Q = new MockAudioParam(1);
    }
  }

  class MockOscillatorNode extends MockNode {
    constructor() {
      super('oscillator');
      this.type = 'sine';
      this.frequency = new MockAudioParam(440);
      this.started = false;
      this.stopped = false;
      this.onended = null;
    }
    start() {
      this.started = true;
    }
    stop() {
      this.stopped = true;
    }
    triggerEnded() {
      if (typeof this.onended === 'function') this.onended();
    }
  }

  class MockBufferSourceNode extends MockNode {
    constructor() {
      super('bufferSource');
      this.buffer = null;
      this.started = false;
      this.stopped = false;
      this.onended = null;
    }
    start() {
      this.started = true;
    }
    stop() {
      this.stopped = true;
    }
    triggerEnded() {
      if (typeof this.onended === 'function') this.onended();
    }
  }

  class MockAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 0;
      this.sampleRate = 44100;
      this.destination = new MockNode('destination');
      this.resumeCount = 0;
    }
    resume() {
      this.resumeCount += 1;
      this.state = 'running';
      return Promise.resolve();
    }
    createGain() {
      const g = new MockGainNode();
      createdGains.push(g);
      return g;
    }
    createBiquadFilter() {
      const f = new MockFilterNode();
      createdFilters.push(f);
      return f;
    }
    createOscillator() {
      const o = new MockOscillatorNode();
      createdOscillators.push(o);
      return o;
    }
    createBufferSource() {
      const b = new MockBufferSourceNode();
      createdBufferSources.push(b);
      return b;
    }
    createBuffer(channels, length) {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        getChannelData: () => data
      };
    }
  }

  return {
    MockAudioContext,
    createdOscillators,
    createdBufferSources,
    createdGains,
    createdFilters
  };
}

describe('[P6-6] SoundEngine 절차적 오디오 엔진 단위 테스트', () => {
  let mock;
  let originalAudioContext;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    originalAudioContext = globalThis.AudioContext;
    mock = createMockAudioContext();
    globalThis.AudioContext = mock.MockAudioContext;
    SoundEngine._resetForTest();
  });

  afterEach(() => {
    SoundEngine._resetForTest();
    globalThis.AudioContext = originalAudioContext;
    vi.useRealTimers();
  });

  it('1) 4대 직업(knight, elf, wizard, dark) 공격 SFX와 보스 경보음(playBossAlert)이 예외 없이 정상 분기 실행되고 onended 시 disconnect된다', () => {
    const classes = ['knight', 'elf', 'wizard', 'dark'];
    for (const cls of classes) {
      const played = SoundEngine.playClassAttack(cls, false);
      expect(played).toBe(true);
      vi.advanceTimersByTime(60);
    }

    const alertPlayed = SoundEngine.playBossAlert();
    expect(alertPlayed).toBe(true);

    // 4대 직업 + 보스 경보음이 각각 오실레이터/노이즈 노드를 생성했는지 확인
    expect(mock.createdOscillators.length).toBeGreaterThanOrEqual(6);
    expect(mock.createdBufferSources.length).toBeGreaterThanOrEqual(4);

    // onended 콜백 실행 시 모든 노드가 disconnect되고 activeSfxCount가 0으로 복귀해야 함
    mock.createdOscillators.forEach((o) => o.triggerEnded());
    mock.createdBufferSources.forEach((b) => b.triggerEnded());
    expect(mock.createdOscillators.every((o) => o.disconnected)).toBe(true);
    expect(mock.createdBufferSources.every((b) => b.disconnected)).toBe(true);
    expect(SoundEngine.getState().activeSfxCount).toBe(0);
  });

  it('2) 동일 SFX 50ms 이내 중복 호출 스로틀링, 동시 발음 상한 8채널, 마스터 게인 0.8 상한을 준수한다', () => {
    // 마스터 게인 상한 검증 (<= 0.8)
    SoundEngine.unlock();
    expect(SoundEngine.setMasterVolume(1.5)).toBe(0.8);
    expect(SoundEngine.getState().effectiveGain).toBeLessThanOrEqual(0.8);

    // 50ms 이내 동일 키 스로틀링
    expect(SoundEngine.playClassAttack('knight', false)).toBe(true);
    vi.advanceTimersByTime(20);
    expect(SoundEngine.playClassAttack('knight', false)).toBe(false);
    vi.advanceTimersByTime(35);
    expect(SoundEngine.playClassAttack('knight', false)).toBe(true);

    // onended 호출 전 누적 채널을 8개까지 채우면 9번째는 드롭되어야 함
    const distinctCalls = [
      () => SoundEngine.playClassAttack('elf'),
      () => SoundEngine.playClassAttack('wizard'),
      () => SoundEngine.playClassAttack('dark'),
      () => SoundEngine.playStunSlam(),
      () => SoundEngine.playPotionDrink(),
      () => SoundEngine.playHeal(),
      () => SoundEngine.playTeleport(),
      () => SoundEngine.playGoldDrop()
    ];

    for (const fn of distinctCalls) {
      fn();
    }
    expect(SoundEngine.getState().activeSfxCount).toBe(8);
    expect(SoundEngine.playLevelUp()).toBe(false);
  });

  it('3) 사용자 음소거 상태를 보존하면서 절전 모드/백그라운드 탭 전환 시 게인 0 음소거 및 원상 복구된다', () => {
    SoundEngine.unlock();
    const masterGainNode = mock.createdGains[0];
    expect(masterGainNode).toBeDefined();
    expect(SoundEngine.isMuted()).toBe(false);
    expect(masterGainNode.gain.value).toBeGreaterThan(0);

    // 절전 모드 진입 -> 게인 0, 단 사용자 mute 설정은 false 유지
    SoundEngine.setPowerSaveMute(true);
    expect(SoundEngine.isMuted()).toBe(false);
    expect(masterGainNode.gain.value).toBe(0);

    // 백그라운드 탭 전환까지 겹친 상태에서 절전 해제해도 백그라운드이므로 0 유지
    SoundEngine.setBackgroundMute(true);
    SoundEngine.setPowerSaveMute(false);
    expect(masterGainNode.gain.value).toBe(0);

    // 백그라운드 복귀 -> 기존 마스터 볼륨으로 원상 복구
    SoundEngine.setBackgroundMute(false);
    expect(masterGainNode.gain.value).toBeGreaterThan(0);
    expect(masterGainNode.gain.value).toBeLessThanOrEqual(0.8);

    // 사용자 수동 음소거 토글 ON -> 절전 진입/해제 후에도 음소거 유지
    expect(SoundEngine.toggleMute()).toBe(true);
    expect(masterGainNode.gain.value).toBe(0);
    SoundEngine.setPowerSaveMute(true);
    SoundEngine.setPowerSaveMute(false);
    expect(SoundEngine.isMuted()).toBe(true);
    expect(masterGainNode.gain.value).toBe(0);
  });

  it('4) BGM 테마(town -> field -> boss -> town) 연속 전환 시 중복 루프 없이 단일 테마만 유지된다', () => {
    expect(SoundEngine.playBgm('town')).toBe(true);
    expect(SoundEngine.getCurrentBgmTheme()).toBe('town');
    expect(SoundEngine.getState().hasBgmTimer).toBe(true);

    const oscCountAfterTown = mock.createdOscillators.length;
    // 동일 테마 재호출은 무시(중복 타이머 생성 방지)
    expect(SoundEngine.playBgm('town')).toBe(true);
    expect(mock.createdOscillators.length).toBe(oscCountAfterTown);

    // field -> boss 전환 시 기존 BGM 노드가 stop & disconnect됨
    expect(SoundEngine.playBgm('field')).toBe(true);
    expect(SoundEngine.getCurrentBgmTheme()).toBe('field');
    expect(mock.createdOscillators[0].stopped).toBe(true);
    expect(mock.createdOscillators[0].disconnected).toBe(true);

    expect(SoundEngine.playBgm('boss')).toBe(true);
    expect(SoundEngine.getCurrentBgmTheme()).toBe('boss');

    SoundEngine.stopBgm();
    expect(SoundEngine.getCurrentBgmTheme()).toBeNull();
    expect(SoundEngine.getState().hasBgmTimer).toBe(false);
  });
});
