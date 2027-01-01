/**
 * @fileoverview SoundEngine — 100% Procedural Web Audio API Synthesizer
 *
 * License & Asset Integrity Notice:
 * - All BGM loops (town, field, boss) and SFX presets (4 class attacks, boss alert,
 *   combat, potion, enchant, loot, level-up) in this module are 100% procedurally
 *   synthesized at runtime using the standard browser Web Audio API.
 * - Zero external binary audio assets (.mp3, .wav, .ogg) or third-party audio
 *   libraries are bundled or referenced.
 * - Original procedural synthesis code authored for this project.
 */

const STORAGE_MUTE_KEY = 'valtra_sound_muted';
const MAX_MASTER_GAIN = 0.8;
const DEFAULT_MASTER_GAIN = 0.72;
const MAX_ACTIVE_SFX = 8;
const SFX_THROTTLE_MS = 50;

const VALID_BGM_THEMES = new Set(['title', 'town', 'field', 'boss']);
const VALID_CLASSES = new Set(['knight', 'elf', 'wizard', 'dark']);

const BGM_PATTERNS = {
  title: {
    stepMs: 520,
    wave: 'triangle',
    bassWave: 'triangle',
    gain: 0.052,
    bassGain: 0.055,
    melody: [
      293.66, 220.0, 349.23, 329.63, 293.66, 261.63, 233.08, 220.0,
      196.0, 233.08, 293.66, 349.23, 329.63, 293.66, 277.18, 220.0
    ],
    bass: [
      73.42, 73.42, 73.42, 73.42, 116.54, 116.54, 110.0, 110.0,
      98.0, 98.0, 116.54, 116.54, 110.0, 110.0, 110.0, 73.42
    ]
  },
  town: {
    stepMs: 620,
    wave: 'triangle',
    bassWave: 'sine',
    gain: 0.055,
    bassGain: 0.045,
    melody: [261.63, 329.63, 392.0, 329.63, 293.66, 349.23, 440.0, 392.0],
    bass: [130.81, 130.81, 146.83, 146.83, 110.0, 110.0, 98.0, 98.0]
  },
  field: {
    stepMs: 420,
    wave: 'sawtooth',
    bassWave: 'triangle',
    gain: 0.045,
    bassGain: 0.06,
    melody: [220.0, 261.63, 246.94, 196.0, 220.0, 293.66, 261.63, 246.94],
    bass: [110.0, 110.0, 98.0, 98.0, 87.31, 87.31, 82.41, 98.0]
  },
  boss: {
    stepMs: 240,
    wave: 'sawtooth',
    bassWave: 'sawtooth',
    gain: 0.055,
    bassGain: 0.08,
    melody: [146.83, 174.61, 164.81, 146.83, 196.0, 174.61, 164.81, 138.59],
    bass: [73.42, 73.42, 87.31, 73.42, 65.41, 65.41, 82.41, 73.42]
  }
};

function readStoredMute() {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(STORAGE_MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStoredMute(value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_MUTE_KEY, value ? '1' : '0');
  } catch {
    // Ignore storage errors in restricted/headless environments
  }
}

function getAudioContextCtor() {
  if (typeof globalThis === 'undefined') return null;
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

export const SoundEngine = (() => {
  let ctx = null;
  let masterGain = null;
  let noiseBuffer = null;

  let userMuted = readStoredMute();
  let powerSaveMuted = false;
  let backgroundMuted = false;
  let masterVolume = DEFAULT_MASTER_GAIN;
  let activeClassId = 'knight';

  let activeSfxCount = 0;
  const lastPlayedAt = new Map();

  let currentBgmTheme = null;
  let bgmTimer = null;
  let bgmStep = 0;
  const activeBgmNodes = new Set();
  let gestureUnlocked = typeof document === 'undefined';

  function isEffectivelyMuted() {
    return userMuted || powerSaveMuted || backgroundMuted;
  }

  function applyMasterGain() {
    if (!masterGain || !ctx) return;
    const target = isEffectivelyMuted() ? 0 : Math.min(MAX_MASTER_GAIN, Math.max(0, masterVolume));
    try {
      if (typeof masterGain.gain.setValueAtTime === 'function') {
        masterGain.gain.setValueAtTime(target, ctx.currentTime || 0);
      } else {
        masterGain.gain.value = target;
      }
    } catch {
      masterGain.gain.value = target;
    }
  }

  function ensureContext(allowWhenMuted = false, fromGesture = false) {
    if (!allowWhenMuted && isEffectivelyMuted()) return null;
    if (!ctx) {
      if (!gestureUnlocked && !fromGesture) return null;
      const AudioCtx = getAudioContextCtor();
      if (!AudioCtx) return null;
      try {
        ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (!masterGain && ctx) {
      masterGain = ctx.createGain();
      masterGain.connect(ctx.destination);
      applyMasterGain();
    }
    if (fromGesture && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try {
        const res = ctx.resume();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {
        // Autoplay policy guard
      }
    }
    if (!noiseBuffer && ctx && typeof ctx.createBuffer === 'function') {
      const sampleRate = ctx.sampleRate || 44100;
      const length = Math.max(1, Math.floor(sampleRate * 1.2));
      noiseBuffer = ctx.createBuffer(1, length, sampleRate);
      const output = noiseBuffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        output[i] = Math.random() * 2 - 1;
      }
    }
    return ctx;
  }

  function safeDisconnect(node) {
    if (!node || typeof node.disconnect !== 'function') return;
    try {
      node.disconnect();
    } catch {
      // Already disconnected
    }
  }

  function canPlaySfx(key, nowMs = Date.now()) {
    if (isEffectivelyMuted()) return false;
    if (activeSfxCount >= MAX_ACTIVE_SFX) return false;
    if (key) {
      const prev = lastPlayedAt.get(key);
      if (prev !== undefined && nowMs - prev < SFX_THROTTLE_MS) {
        return false;
      }
      lastPlayedAt.set(key, nowMs);
    }
    return true;
  }

  function trackSfxNode(sourceNode, extraNodes = []) {
    activeSfxCount += 1;
    let released = false;
    const cleanup = () => {
      if (released) return;
      released = true;
      activeSfxCount = Math.max(0, activeSfxCount - 1);
      safeDisconnect(sourceNode);
      for (let i = 0; i < extraNodes.length; i++) {
        safeDisconnect(extraNodes[i]);
      }
    };
    sourceNode.onended = cleanup;
    return cleanup;
  }

  function unlock() {
    gestureUnlocked = true;
    ensureContext(true, true);
    if (currentBgmTheme && !isEffectivelyMuted()) {
      if (!bgmTimer) {
        startBgmLoop(currentBgmTheme);
      } else {
        scheduleBgmStep(currentBgmTheme);
      }
    }
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const onFirstGesture = () => {
      unlock();
      window.removeEventListener('pointerdown', onFirstGesture, true);
      window.removeEventListener('touchstart', onFirstGesture, true);
      window.removeEventListener('keydown', onFirstGesture, true);
    };
    window.addEventListener('pointerdown', onFirstGesture, { capture: true, passive: true });
    window.addEventListener('touchstart', onFirstGesture, { capture: true, passive: true });
    window.addEventListener('keydown', onFirstGesture, { capture: true, passive: true });
  }

  function setMasterVolume(vol) {
    const num = Number(vol);
    if (!Number.isFinite(num)) return masterVolume;
    masterVolume = Math.min(MAX_MASTER_GAIN, Math.max(0, num));
    applyMasterGain();
    return masterVolume;
  }

  function toggleMute() {
    userMuted = !userMuted;
    writeStoredMute(userMuted);
    applyMasterGain();
    return userMuted;
  }

  function setMuted(value) {
    userMuted = Boolean(value);
    writeStoredMute(userMuted);
    applyMasterGain();
    return userMuted;
  }

  function isMuted() {
    return userMuted;
  }

  function setPowerSaveMute(isMutedFlag) {
    powerSaveMuted = Boolean(isMutedFlag);
    applyMasterGain();
    return isEffectivelyMuted();
  }

  function setBackgroundMute(isHiddenFlag) {
    backgroundMuted = Boolean(isHiddenFlag);
    applyMasterGain();
    return isEffectivelyMuted();
  }

  function setPlayerClass(classId) {
    if (VALID_CLASSES.has(classId)) {
      activeClassId = classId;
    }
    return activeClassId;
  }

  function createNoise(ac, duration, filterType, freq, q, gainVal, startOffset = 0, trackChannel = false) {
    if (!noiseBuffer || !masterGain) return null;
    const now = (ac.currentTime || 0) + startOffset;
    const src = ac.createBufferSource();
    src.buffer = noiseBuffer;

    const filter = ac.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, now);
    filter.Q.setValueAtTime(q, now);

    const gain = ac.createGain();
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(masterGain);

    if (trackChannel) {
      trackSfxNode(src, [filter, gain]);
    } else {
      src.onended = () => {
        safeDisconnect(src);
        safeDisconnect(filter);
        safeDisconnect(gain);
      };
    }

    src.start(now);
    src.stop(now + duration + 0.02);
    return { src, filter, gain };
  }

  function playTone(ac, { type = 'sine', freq, endFreq = null, startOffset = 0, duration = 0.15, gainVal = 0.15, trackChannel = false, filterType = null, filterFreq = null }) {
    if (!masterGain) return null;
    const now = (ac.currentTime || 0) + startOffset;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, endFreq), now + duration);
    }

    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    const extraNodes = [gain];
    if (filterType && filterFreq) {
      const filter = ac.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.setValueAtTime(filterFreq, now);
      osc.connect(filter);
      filter.connect(gain);
      extraNodes.push(filter);
    } else {
      osc.connect(gain);
    }
    gain.connect(masterGain);

    if (trackChannel) {
      trackSfxNode(osc, extraNodes);
    } else {
      osc.onended = () => {
        safeDisconnect(osc);
        for (let i = 0; i < extraNodes.length; i++) safeDisconnect(extraNodes[i]);
      };
    }

    osc.start(now);
    osc.stop(now + duration + 0.02);
    return { osc, gain };
  }

  // 치명타(CRITICAL) 적중 전용 어택 크런치 레이어 (단일 대표 채널에 무부하 중첩)
  function playCritCrunchLayer(ac, startOffset = 0) {
    createNoise(ac, 0.048, 'bandpass', 2650, 2.5, 0.17, startOffset, false);
    playTone(ac, {
      type: 'square',
      freq: 790,
      endFreq: 155,
      startOffset,
      duration: 0.055,
      gainVal: 0.12,
      filterType: 'bandpass',
      filterFreq: 1150
    });
  }

  // 4대 직업별 공격 사운드 프리셋
  function playClassAttack(classId = activeClassId, isCritical = false) {
    const resolved = VALID_CLASSES.has(classId) ? classId : 'default';
    const key = `attack_${resolved}`;
    if (!canPlaySfx(key)) return false;
    const ac = ensureContext();
    if (!ac) return false;
    const now = ac.currentTime || 0;

    if (resolved === 'knight') {
      // 철갑기사: 묵직한 중저음 금속 타격음 + 고역 스파크 배음
      playTone(ac, {
        type: isCritical ? 'sawtooth' : 'triangle',
        freq: isCritical ? 420 : 310,
        endFreq: 82,
        duration: isCritical ? 0.18 : 0.14,
        gainVal: isCritical ? 0.24 : 0.19,
        trackChannel: true
      });
      playTone(ac, {
        type: 'square',
        freq: isCritical ? 1480 : 1180,
        endFreq: 520,
        duration: 0.072,
        gainVal: 0.085,
        filterType: 'bandpass',
        filterFreq: 1260
      });
      playTone(ac, {
        type: 'sine',
        freq: isCritical ? 2360 : 1920,
        endFreq: 980,
        startOffset: 0.012,
        duration: 0.055,
        gainVal: 0.06
      });
      createNoise(ac, 0.11, 'bandpass', 1240, 2.3, isCritical ? 0.2 : 0.14);
      if (isCritical) playCritCrunchLayer(ac, 0.008);
      return true;
    }

    if (resolved === 'elf') {
      // 숲의 엘프: 팽팽한 활시위 탄성음 + 짧은 바람 가르는 화살 비행음
      playTone(ac, {
        type: 'triangle',
        freq: isCritical ? 365 : 305,
        endFreq: 118,
        duration: 0.11,
        gainVal: 0.17,
        trackChannel: true
      });
      playTone(ac, {
        type: 'sine',
        freq: isCritical ? 730 : 610,
        endFreq: 235,
        duration: 0.065,
        gainVal: 0.075
      });
      const n = createNoise(ac, 0.115, 'highpass', isCritical ? 3900 : 3300, 2.9, isCritical ? 0.18 : 0.13, 0.012);
      if (n) {
        n.filter.frequency.exponentialRampToValueAtTime(1550, now + 0.115);
      }
      if (isCritical) playCritCrunchLayer(ac, 0.018);
      return true;
    }

    if (resolved === 'wizard') {
      // 흑마법사: 저주파 공명 + 화염·비전 노이즈 버스트
      playTone(ac, {
        type: 'sawtooth',
        freq: isCritical ? 188 : 154,
        endFreq: 45,
        duration: isCritical ? 0.24 : 0.19,
        gainVal: isCritical ? 0.22 : 0.16,
        filterType: 'lowpass',
        filterFreq: 690,
        trackChannel: true
      });
      const n = createNoise(ac, isCritical ? 0.22 : 0.17, 'lowpass', 1420, 1.15, isCritical ? 0.24 : 0.18);
      if (n) {
        n.filter.frequency.exponentialRampToValueAtTime(230, now + 0.18);
      }
      if (isCritical) playCritCrunchLayer(ac, 0.01);
      return true;
    }

    if (resolved === 'dark') {
      // 그림자 암살자: 날카롭고 빠른 이중 칼날 교차음 (0ms + 50ms 교차 슬래시)
      const n1 = createNoise(ac, 0.062, 'highpass', 3700, 2.5, isCritical ? 0.22 : 0.16, 0, true);
      if (n1) {
        n1.filter.frequency.exponentialRampToValueAtTime(1450, now + 0.06);
      }
      playTone(ac, {
        type: 'sawtooth',
        freq: isCritical ? 1540 : 1280,
        endFreq: 390,
        duration: 0.058,
        gainVal: 0.125,
        filterType: 'highpass',
        filterFreq: 940
      });
      const n2 = createNoise(ac, 0.056, 'highpass', 4280, 2.7, isCritical ? 0.19 : 0.13, 0.05);
      if (n2) {
        n2.filter.frequency.exponentialRampToValueAtTime(1720, now + 0.105);
      }
      playTone(ac, {
        type: 'sawtooth',
        freq: isCritical ? 1760 : 1490,
        endFreq: 480,
        startOffset: 0.05,
        duration: 0.052,
        gainVal: 0.1,
        filterType: 'highpass',
        filterFreq: 1080
      });
      if (isCritical) playCritCrunchLayer(ac, 0.025);
      return true;
    }

    // 기본 타격음 폴백
    const n = createNoise(ac, isCritical ? 0.19 : 0.13, 'bandpass', isCritical ? 1900 : 1450, 1.8, isCritical ? 0.25 : 0.17, 0, true);
    if (n) {
      n.filter.frequency.exponentialRampToValueAtTime(420, now + 0.13);
    }
    playTone(ac, {
      type: isCritical ? 'sawtooth' : 'triangle',
      freq: isCritical ? 960 : 680,
      endFreq: 140,
      duration: isCritical ? 0.17 : 0.11,
      gainVal: isCritical ? 0.2 : 0.13
    });
    if (isCritical) playCritCrunchLayer(ac, 0.01);
    return true;
  }

  // 1. 검 베는 소리 (하위 호환 + 직업 ID 선택 인자 지원)
  function playSwordSlash(isCritical = false, classId = activeClassId) {
    return playClassAttack(classId, isCritical);
  }

  // 충격 스턴 / 강타 타격음 (둔중한 금속 종소리 임팩트 배음 레이어링)
  function playStunSlam() {
    if (!canPlaySfx('stun_slam')) return false;
    const ac = ensureContext();
    if (!ac) return false;

    createNoise(ac, 0.28, 'lowpass', 920, 1.2, 0.3, 0, true);
    [145, 440, 660, 990].forEach((freq, idx) => {
      playTone(ac, {
        type: idx === 0 ? 'sawtooth' : idx === 1 ? 'triangle' : 'sine',
        freq,
        endFreq: idx === 0 ? 46 : freq * 0.84,
        duration: idx === 0 ? 0.3 : 0.38,
        gainVal: idx === 0 ? 0.24 : idx === 1 ? 0.12 : 0.08
      });
    });
    return true;
  }

  // 2. 활 시위 소리 및 삼연사 3연속 어택 엔벨로프
  function playBowShoot() {
    return playClassAttack('elf', false);
  }

  function playTripleArrow() {
    if (!canPlaySfx('triple_arrow')) return false;
    const ac = ensureContext();
    if (!ac) return false;
    const now = ac.currentTime || 0;

    [0, 0.075, 0.15].forEach((offset, idx) => {
      playTone(ac, {
        type: 'triangle',
        freq: 300 + idx * 24,
        endFreq: 122 + idx * 10,
        startOffset: offset,
        duration: 0.085,
        gainVal: 0.145,
        trackChannel: idx === 0
      });
      const n = createNoise(ac, 0.085, 'highpass', 3350 + idx * 220, 2.8, 0.12, offset + 0.008);
      if (n) {
        n.filter.frequency.exponentialRampToValueAtTime(1600, now + offset + 0.09);
      }
    });
    return true;
  }

  // 일반 마법 탄환 발사음
  function playMagicBolt() {
    return playClassAttack('wizard', false);
  }

  // 3. 마법 폭발음 (유성 낙하 화염 폭발 저역 노이즈 버스트)
  function playMagicExplosion() {
    if (!canPlaySfx('magic_explosion')) return false;
    const ac = ensureContext();
    if (!ac) return false;
    const now = ac.currentTime || 0;

    playTone(ac, {
      type: 'sawtooth',
      freq: 138,
      endFreq: 26,
      duration: 0.54,
      gainVal: 0.3,
      trackChannel: true
    });
    const n = createNoise(ac, 0.5, 'lowpass', 1480, 0.95, 0.33);
    if (n) {
      n.filter.frequency.exponentialRampToValueAtTime(165, now + 0.5);
    }
    createNoise(ac, 0.24, 'bandpass', 640, 1.4, 0.16, 0.02);
    return true;
  }

  // 4. 물약 마시는 소리
  function playPotionDrink() {
    if (!canPlaySfx('potion_drink')) return false;
    const ac = ensureContext();
    if (!ac) return false;

    [0, 0.08].forEach((offset, idx) => {
      playTone(ac, {
        type: 'sine',
        freq: 280 + idx * 60,
        endFreq: 580 + idx * 80,
        startOffset: offset,
        duration: 0.065,
        gainVal: 0.15,
        trackChannel: idx === 0
      });
    });
    playTone(ac, {
      type: 'triangle',
      freq: 880,
      endFreq: 1320,
      startOffset: 0.14,
      duration: 0.16,
      gainVal: 0.11
    });
    return true;
  }

  // 치유 마법 효과음 (맑은 화음 차임 + 옥타브 하모닉 쉬머)
  function playHeal() {
    if (!canPlaySfx('heal')) return false;
    const ac = ensureContext();
    if (!ac) return false;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      playTone(ac, {
        type: 'sine',
        freq,
        startOffset: i * 0.055,
        duration: 0.34,
        gainVal: 0.12,
        trackChannel: i === 0
      });
      playTone(ac, {
        type: 'triangle',
        freq: freq * 2,
        startOffset: i * 0.055 + 0.012,
        duration: 0.22,
        gainVal: 0.045
      });
    });
    return true;
  }

  // 순간이동 / 귀환 번개 워프음
  function playTeleport() {
    if (!canPlaySfx('teleport')) return false;
    const ac = ensureContext();
    if (!ac) return false;

    createNoise(ac, 0.26, 'bandpass', 2200, 1.5, 0.22, 0, true);
    playTone(ac, {
      type: 'sawtooth',
      freq: 1400,
      endFreq: 220,
      duration: 0.24,
      gainVal: 0.17
    });
    return true;
  }

  // 비전 공간 도약(무작위 도약 서) 효과음
  function playArcaneLeap() {
    if (!canPlaySfx('arcane_leap')) return false;
    const ac = ensureContext();
    if (!ac) return false;

    createNoise(ac, 0.18, 'bandpass', 2800, 1.8, 0.18, 0, true);
    playTone(ac, {
      type: 'triangle',
      freq: 520,
      endFreq: 1240,
      duration: 0.14,
      gainVal: 0.15
    });
    playTone(ac, {
      type: 'sine',
      freq: 1046.5,
      endFreq: 660,
      startOffset: 0.08,
      duration: 0.16,
      gainVal: 0.12
    });
    return true;
  }

  // 5. 강화 성공 팡파레
  function playEnchantSuccess(enchantLevel = 1) {
    if (!canPlaySfx('enchant_success')) return false;
    const ac = ensureContext();
    if (!ac) return false;
    const isHigh = enchantLevel >= 7;
    const melody = isHigh
      ? [523.25, 659.25, 783.99, 1046.5, 1318.5]
      : [440, 554.37, 659.25, 880];

    melody.forEach((freq, idx) => {
      const offset = idx * (isHigh ? 0.08 : 0.065);
      const dur = idx === melody.length - 1 ? (isHigh ? 0.68 : 0.38) : 0.22;
      playTone(ac, {
        type: 'triangle',
        freq,
        startOffset: offset,
        duration: dur,
        gainVal: isHigh ? 0.17 : 0.13,
        trackChannel: idx === 0
      });
      playTone(ac, {
        type: isHigh ? 'sawtooth' : 'sine',
        freq: freq * 1.5,
        startOffset: offset,
        duration: dur,
        gainVal: isHigh ? 0.1 : 0.08
      });
    });
    return true;
  }

  // [Phase C11] +2 비전 도약 강화 성공 황금 상승 화음 차임
  function playLeapEnchantSuccess(enchantLevel = 2) {
    if (!canPlaySfx('leap_enchant_success')) return false;
    const ac = ensureContext();
    if (!ac) return false;
    const isHigh = enchantLevel >= 7;
    const chordSeq = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98];

    createNoise(ac, 0.2, 'bandpass', 3200, 2.0, 0.14, 0, true);
    chordSeq.forEach((freq, idx) => {
      const offset = idx * 0.055;
      const dur = idx >= chordSeq.length - 2 ? (isHigh ? 0.65 : 0.46) : 0.24;
      playTone(ac, {
        type: 'triangle',
        freq,
        startOffset: offset,
        duration: dur,
        gainVal: isHigh ? 0.18 : 0.15
      });
      playTone(ac, {
        type: 'sine',
        freq: freq * 2,
        startOffset: offset + 0.012,
        duration: dur * 0.8,
        gainVal: 0.065
      });
    });
    return true;
  }

  // [Phase C11] 불안정 고대 무구 소멸 둔중한 골각·강철 파쇄음
  function playVolatileShatter() {
    if (!canPlaySfx('volatile_shatter')) return false;
    const ac = ensureContext();
    if (!ac) return false;

    createNoise(ac, 0.34, 'lowpass', 960, 1.1, 0.32, 0, true);
    createNoise(ac, 0.22, 'bandpass', 2450, 1.7, 0.24, 0.015);
    playTone(ac, {
      type: 'sawtooth',
      freq: 210,
      endFreq: 44,
      duration: 0.48,
      gainVal: 0.26
    });
    [1620, 1280, 1940, 980, 740].forEach((freq, idx) => {
      playTone(ac, {
        type: idx % 2 === 0 ? 'square' : 'triangle',
        freq,
        endFreq: freq * 0.45,
        startOffset: 0.02 + idx * 0.036,
        duration: 0.11,
        gainVal: 0.11
      });
    });
    return true;
  }

  // 6. 강화 실패 (증발)
  function playEnchantVaporize() {
    if (!canPlaySfx('enchant_vaporize')) return false;
    const ac = ensureContext();
    if (!ac) return false;

    createNoise(ac, 0.22, 'highpass', 3400, 1.4, 0.3, 0, true);
    const shards = [2950, 2420, 3680, 1980, 3120, 1640];
    shards.forEach((freq, i) => {
      playTone(ac, {
        type: 'square',
        freq,
        endFreq: freq * 0.65,
        startOffset: i * 0.032,
        duration: 0.09,
        gainVal: 0.1
      });
    });
    playTone(ac, {
      type: 'sine',
      freq: 360,
      endFreq: 62,
      startOffset: 0.08,
      duration: 0.58,
      gainVal: 0.22
    });
    return true;
  }

  // 7. 화폐 & 아이템 드롭/획득음
  function playGoldDrop() {
    if (!canPlaySfx('gold_drop')) return false;
    const ac = ensureContext();
    if (!ac) return false;

    [1380, 1960].forEach((freq, i) => {
      playTone(ac, {
        type: 'sine',
        freq,
        startOffset: i * 0.055,
        duration: 0.15,
        gainVal: 0.14,
        trackChannel: i === 0
      });
    });
    return true;
  }

  function playItemDrop(isLegendary = false) {
    if (!canPlaySfx(isLegendary ? 'item_drop_legend' : 'item_drop')) return false;
    const ac = ensureContext();
    if (!ac) return false;

    const seq = isLegendary
      ? [659.25, 880, 1174.66, 1567.98]
      : [587.33, 880, 1174.66];

    seq.forEach((freq, i) => {
      playTone(ac, {
        type: 'triangle',
        freq,
        startOffset: i * 0.06,
        duration: isLegendary ? 0.42 : 0.22,
        gainVal: isLegendary ? 0.18 : 0.13,
        trackChannel: i === 0
      });
    });
    return true;
  }

  // 보스 출현 전용 2단 경보음
  function playBossAlert() {
    if (!canPlaySfx('boss_alert')) return false;
    const ac = ensureContext();
    if (!ac) return false;

    // 1단 저음 경보 호른 + 2단 상승 경고 펄스
    [0, 0.34].forEach((offset, stage) => {
      const baseFreq = stage === 0 ? 110 : 146.83;
      playTone(ac, {
        type: 'sawtooth',
        freq: baseFreq,
        endFreq: baseFreq * 0.88,
        startOffset: offset,
        duration: 0.28,
        gainVal: 0.22,
        filterType: 'lowpass',
        filterFreq: 760,
        trackChannel: stage === 0
      });
      playTone(ac, {
        type: 'square',
        freq: stage === 0 ? 220 : 293.66,
        endFreq: stage === 0 ? 196 : 261.63,
        startOffset: offset,
        duration: 0.26,
        gainVal: 0.1
      });
    });
    return true;
  }

  // 보스 출현 공포 호른 (하위 호환: 경보음 + 보스 BGM 전환)
  function playBossSpawn() {
    const played = playBossAlert();
    playBgm('boss');
    return played;
  }

  // 레벨업 팡파레
  function playLevelUp() {
    if (!canPlaySfx('level_up')) return false;
    const ac = ensureContext();
    if (!ac) return false;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      playTone(ac, {
        type: 'triangle',
        freq,
        startOffset: i * 0.09,
        duration: 0.36,
        gainVal: 0.16,
        trackChannel: i === 0
      });
    });
    return true;
  }

  // Phase C10: 전술 형상 각인 변신 중후한 공명 효과음
  function playTacticalFormTransform(formId = '') {
    if (!canPlaySfx('tactical_form_transform')) return false;
    const ac = ensureContext();
    if (!ac) return false;
    const now = ac.currentTime || 0;
    const isArchon = formId === 'form_valtra_archon' || formId === 'form_heroic_awakening';
    const isAbyss = formId === 'form_abyss_reaper';

    // 1) 중저역 성광/심연 공명 화음
    const n = createNoise(ac, 0.38, 'bandpass', isAbyss ? 680 : 1120, 1.5, 0.22, 0, true);
    if (n) {
      n.filter.frequency.exponentialRampToValueAtTime(isArchon ? 2400 : 1680, now + 0.36);
    }
    playTone(ac, {
      type: 'sawtooth',
      freq: isAbyss ? 98 : 110,
      endFreq: isAbyss ? 65.4 : 146.83,
      duration: 0.46,
      gainVal: 0.22,
      filterType: 'lowpass',
      filterFreq: 540
    });
    playTone(ac, {
      type: 'triangle',
      freq: isArchon ? 293.66 : 220,
      endFreq: isArchon ? 587.33 : 329.63,
      startOffset: 0.04,
      duration: 0.42,
      gainVal: 0.16
    });
    // 2) 갑주 결속 금속 공명 차임
    [587.33, isArchon ? 1174.66 : 880].forEach((freq, idx) => {
      playTone(ac, {
        type: 'sine',
        freq,
        endFreq: freq * 1.02,
        startOffset: 0.08 + idx * 0.06,
        duration: 0.34,
        gainVal: idx === 0 ? 0.14 : 0.1
      });
    });
    return true;
  }

  // [Phase C12] 고룡 포효 및 업화 브레스·화산 분화 절차적 합성음 (중저음 sawtooth 포효 + 대역 화염 분사 노이즈)
  function playWyrmBreathRoar(mode = 'breath') {
    if (!canPlaySfx(`wyrm_${mode}`)) return false;
    const ac = ensureContext();
    if (!ac || !masterGain) return false;

    const isEruption = mode === 'eruption';
    // 1) 중저음 고룡 성대 포효 (sawtooth 저역 하강)
    playTone(ac, {
      type: 'sawtooth',
      freq: isEruption ? 108 : 132,
      endFreq: isEruption ? 44 : 52,
      startOffset: 0,
      duration: isEruption ? 0.56 : 0.64,
      gainVal: 0.24,
      trackChannel: true,
      filterType: 'lowpass',
      filterFreq: isEruption ? 420 : 520
    });
    // 2) 공명 하모닉 레이어 (triangle 저음 보강)
    playTone(ac, {
      type: 'triangle',
      freq: isEruption ? 68 : 84,
      endFreq: 38,
      startOffset: 0.04,
      duration: 0.48,
      gainVal: 0.18,
      trackChannel: false,
      filterType: 'lowpass',
      filterFreq: 320
    });
    // 3) 업화 화염 분사 / 마그마 폭발 노이즈 스윕
    const flameNoise = createNoise(
      ac,
      isEruption ? 0.52 : 0.62,
      'bandpass',
      isEruption ? 520 : 780,
      1.3,
      0.22,
      0.03,
      true
    );
    if (flameNoise?.filter && typeof flameNoise.filter.frequency?.exponentialRampToValueAtTime === 'function') {
      const now = (ac.currentTime || 0) + 0.03;
      flameNoise.filter.frequency.exponentialRampToValueAtTime(
        isEruption ? 190 : 310,
        now + (isEruption ? 0.48 : 0.58)
      );
    }
    return true;
  }

  // 비전 각인서 궁극기 4종 전용 다크 판타지 합성 효과음 (외부 음원 0건, 8채널 예산 엄수)
  function playUltimateSkill(skillId = '') {
    const clean = String(skillId || '').trim().toLowerCase();
    if (!canPlaySfx(`ult_${clean || 'skill'}`)) return false;
    const ac = ensureContext();
    if (!ac || !masterGain) return false;
    const now = ac.currentTime || 0;

    if (clean === 'ironwall_roar') {
      // 철벽의 포효: 전장 호른 저음 포효 + 성채 방패 금속 공명
      playTone(ac, {
        type: 'sawtooth',
        freq: 146.83,
        endFreq: 73.42,
        duration: 0.52,
        gainVal: 0.24,
        trackChannel: true,
        filterType: 'lowpass',
        filterFreq: 680
      });
      playTone(ac, {
        type: 'triangle',
        freq: 293.66,
        endFreq: 220,
        startOffset: 0.03,
        duration: 0.42,
        gainVal: 0.17
      });
      createNoise(ac, 0.26, 'bandpass', 1180, 2.0, 0.18, 0.01);
      playTone(ac, {
        type: 'sine',
        freq: 880,
        endFreq: 587.33,
        startOffset: 0.06,
        duration: 0.28,
        gainVal: 0.11
      });
      return true;
    }

    if (clean === 'spirit_pierce_arrow') {
      // 정령의 관통살: 고장력 정령 시위 공명 + 초음속 바람 소닉붐 스윕
      playTone(ac, {
        type: 'triangle',
        freq: 523.25,
        endFreq: 1046.5,
        duration: 0.22,
        gainVal: 0.19,
        trackChannel: true
      });
      playTone(ac, {
        type: 'sine',
        freq: 1318.5,
        endFreq: 659.25,
        startOffset: 0.04,
        duration: 0.24,
        gainVal: 0.13
      });
      const wind = createNoise(ac, 0.28, 'bandpass', 2850, 2.6, 0.2, 0.015);
      if (wind?.filter?.frequency?.exponentialRampToValueAtTime) {
        wind.filter.frequency.exponentialRampToValueAtTime(1120, now + 0.28);
      }
      return true;
    }

    if (clean === 'holy_light_judgment') {
      // 성광 심판: 성당 파이프 차임 화음 + 천상 성광 폭발
      [587.33, 880, 1174.66].forEach((freq, idx) => {
        playTone(ac, {
          type: idx === 0 ? 'triangle' : 'sine',
          freq,
          endFreq: freq * 0.99,
          startOffset: idx * 0.025,
          duration: 0.46,
          gainVal: idx === 0 ? 0.19 : 0.12,
          trackChannel: idx === 0
        });
      });
      playTone(ac, {
        type: 'sawtooth',
        freq: 146.83,
        endFreq: 48,
        startOffset: 0.04,
        duration: 0.44,
        gainVal: 0.21,
        filterType: 'lowpass',
        filterFreq: 620
      });
      createNoise(ac, 0.34, 'bandpass', 1650, 1.6, 0.2, 0.03);
      return true;
    }

    // abyss_fang (심연 송곳니): 심연 저역 맥동 + 쌍검 발도 예리한 파열음
    playTone(ac, {
      type: 'sawtooth',
      freq: 110,
      endFreq: 55,
      duration: 0.4,
      gainVal: 0.22,
      trackChannel: true,
      filterType: 'lowpass',
      filterFreq: 540
    });
    [1760, 2349.32].forEach((freq, idx) => {
      playTone(ac, {
        type: 'square',
        freq,
        endFreq: freq * 0.42,
        startOffset: 0.02 + idx * 0.045,
        duration: 0.12,
        gainVal: 0.11,
        filterType: 'bandpass',
        filterFreq: 1850
      });
    });
    createNoise(ac, 0.18, 'highpass', 2800, 2.2, 0.18, 0.02);
    return true;
  }

  // 성문 석판 버튼·영웅 혈통 석실 선택 클릭음 (묵직한 석재 걸쇠 찰칵음)
  function playGateStoneClick() {
    if (!canPlaySfx('gate_stone_click')) return false;
    const ac = ensureContext();
    if (!ac) return false;
    playTone(ac, {
      type: 'triangle',
      freq: 175,
      endFreq: 82,
      duration: 0.075,
      gainVal: 0.16,
      trackChannel: true,
      filterType: 'lowpass',
      filterFreq: 680
    });
    createNoise(ac, 0.045, 'bandpass', 1250, 2.2, 0.11, 0);
    return true;
  }

  // 성문 개방·월드 입장 중저음 석문 울림 & 엄숙한 5도 뿔피리 화음
  function playGateOpenHorn() {
    if (!canPlaySfx('gate_open_horn')) return false;
    const ac = ensureContext();
    if (!ac) return false;
    playTone(ac, {
      type: 'sawtooth',
      freq: 146.83,
      endFreq: 146.83,
      startOffset: 0.02,
      duration: 0.52,
      gainVal: 0.17,
      trackChannel: true,
      filterType: 'lowpass',
      filterFreq: 640
    });
    playTone(ac, {
      type: 'triangle',
      freq: 220.0,
      endFreq: 220.0,
      startOffset: 0.05,
      duration: 0.48,
      gainVal: 0.14,
      filterType: 'lowpass',
      filterFreq: 880
    });
    createNoise(ac, 0.32, 'lowpass', 320, 1.2, 0.2, 0);
    return true;
  }

  // BGM 절차적 합성 루프
  function stopActiveBgmNodes() {
    activeBgmNodes.forEach((node) => {
      try {
        if (typeof node.stop === 'function') node.stop();
      } catch {
        // Already stopped
      }
      safeDisconnect(node);
    });
    activeBgmNodes.clear();
  }

  function stopBgm() {
    if (bgmTimer !== null) {
      clearInterval(bgmTimer);
      bgmTimer = null;
    }
    stopActiveBgmNodes();
    currentBgmTheme = null;
    bgmStep = 0;
  }

  function scheduleBgmStep(theme) {
    if (isEffectivelyMuted()) return;
    const ac = ensureContext();
    if (!ac || !masterGain || ac.state === 'suspended') return;
    const pat = BGM_PATTERNS[theme];
    if (!pat) return;

    const idx = bgmStep % pat.melody.length;
    bgmStep += 1;
    const now = ac.currentTime || 0;
    const dur = (pat.stepMs / 1000) * 0.86;

    // Lead voice
    const leadOsc = ac.createOscillator();
    const leadFilter = ac.createBiquadFilter();
    const leadGain = ac.createGain();
    leadOsc.type = pat.wave;
    leadOsc.frequency.setValueAtTime(pat.melody[idx], now);
    leadFilter.type = 'lowpass';
    leadFilter.frequency.setValueAtTime(
      theme === 'town' ? 1200 : theme === 'title' ? 1040 : theme === 'boss' ? 950 : 820,
      now
    );
    leadGain.gain.setValueAtTime(pat.gain, now);
    leadGain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    leadOsc.connect(leadFilter);
    leadFilter.connect(leadGain);
    leadGain.connect(masterGain);

    activeBgmNodes.add(leadOsc);
    leadOsc.onended = () => {
      activeBgmNodes.delete(leadOsc);
      safeDisconnect(leadOsc);
      safeDisconnect(leadFilter);
      safeDisconnect(leadGain);
    };
    leadOsc.start(now);
    leadOsc.stop(now + dur + 0.02);

    // Bass voice
    const bassOsc = ac.createOscillator();
    const bassGain = ac.createGain();
    bassOsc.type = pat.bassWave;
    bassOsc.frequency.setValueAtTime(pat.bass[idx], now);
    bassGain.gain.setValueAtTime(pat.bassGain, now);
    bassGain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    bassOsc.connect(bassGain);
    bassGain.connect(masterGain);

    activeBgmNodes.add(bassOsc);
    bassOsc.onended = () => {
      activeBgmNodes.delete(bassOsc);
      safeDisconnect(bassOsc);
      safeDisconnect(bassGain);
    };
    bassOsc.start(now);
    bassOsc.stop(now + dur + 0.02);
  }

  function startBgmLoop(theme) {
    const pat = BGM_PATTERNS[theme];
    if (!pat) return;
    if (bgmTimer !== null) {
      clearInterval(bgmTimer);
      bgmTimer = null;
    }
    bgmStep = 0;
    scheduleBgmStep(theme);
    bgmTimer = setInterval(() => {
      if (currentBgmTheme === theme) {
        scheduleBgmStep(theme);
      }
    }, pat.stepMs);
  }

  function playBgm(theme = 'field') {
    if (!VALID_BGM_THEMES.has(theme)) return false;
    if (currentBgmTheme === theme && bgmTimer !== null) {
      return true;
    }
    stopBgm();
    currentBgmTheme = theme;
    startBgmLoop(theme);
    return true;
  }

  function getCurrentBgmTheme() {
    return currentBgmTheme;
  }

  function getState() {
    return {
      userMuted,
      powerSaveMuted,
      backgroundMuted,
      effectivelyMuted: isEffectivelyMuted(),
      masterVolume,
      effectiveGain: isEffectivelyMuted() ? 0 : Math.min(MAX_MASTER_GAIN, masterVolume),
      activeSfxCount,
      maxActiveSfx: MAX_ACTIVE_SFX,
      throttleMs: SFX_THROTTLE_MS,
      currentBgmTheme,
      hasBgmTimer: bgmTimer !== null,
      activeClassId
    };
  }

  function _resetForTest() {
    stopBgm();
    ctx = null;
    masterGain = null;
    noiseBuffer = null;
    userMuted = false;
    powerSaveMuted = false;
    backgroundMuted = false;
    masterVolume = DEFAULT_MASTER_GAIN;
    activeClassId = 'knight';
    activeSfxCount = 0;
    lastPlayedAt.clear();
    gestureUnlocked = true;
  }

  return {
    unlock,
    setMasterVolume,
    toggleMute,
    setMuted,
    isMuted,
    setPowerSaveMute,
    setBackgroundMute,
    setPlayerClass,
    playClassAttack,
    playSwordSlash,
    playStunSlam,
    playBowShoot,
    playTripleArrow,
    playMagicBolt,
    playMagicExplosion,
    playPotionDrink,
    playHeal,
    playTeleport,
    playArcaneLeap,
    playEnchantSuccess,
    playLeapEnchantSuccess,
    playVolatileShatter,
    playEnchantVaporize,
    playGoldDrop,
    playItemDrop,
    playBossAlert,
    playBossSpawn,
    playWyrmBreathRoar,
    playUltimateSkill,
    playLevelUp,
    playTacticalFormTransform,
    playGateStoneClick,
    playGateOpenHorn,
    playBgm,
    stopBgm,
    getCurrentBgmTheme,
    getState,
    _resetForTest
  };
})();
