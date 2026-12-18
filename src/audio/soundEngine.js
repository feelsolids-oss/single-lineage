/* ==========================================================================
   SoundEngine - 외부 파일 없는 순수 Web Audio API 프로시저럴 사운드 엔진
   ========================================================================== */

export const SoundEngine = (() => {
  let ctx = null;
  let muted = false;
  let noiseBuffer = null;

  function ensureContext() {
    if (muted) return null;
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      ctx = new AudioCtx();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (!noiseBuffer && ctx) {
      const length = ctx.sampleRate * 1.2;
      noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const output = noiseBuffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        output[i] = Math.random() * 2 - 1;
      }
    }
    return ctx;
  }

  function unlock() {
    ensureContext();
  }

  function toggleMute() {
    muted = !muted;
    return muted;
  }

  function isMuted() {
    return muted;
  }

  function createNoise(ac, duration, filterType, freq, q, gainVal, startOffset = 0) {
    if (!noiseBuffer) return;
    const now = ac.currentTime + startOffset;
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
    gain.connect(ac.destination);

    src.start(now);
    src.stop(now + duration + 0.02);
    return { filter, gain };
  }

  // 1. 검 베는 소리 (날카로운 쇠 마찰 + 허공 가르는 풍압)
  function playSwordSlash(isCritical = false) {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    // 허공 풍압 노이즈
    const n = createNoise(ac, isCritical ? 0.19 : 0.13, 'bandpass', isCritical ? 1900 : 1450, 1.8, isCritical ? 0.28 : 0.18);
    if (n) {
      n.filter.frequency.exponentialRampToValueAtTime(420, now + 0.13);
    }

    // 금속 칼날 고음 스윕
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = isCritical ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(isCritical ? 960 : 680, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + (isCritical ? 0.17 : 0.11));

    gain.gain.setValueAtTime(isCritical ? 0.22 : 0.13, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isCritical ? 0.17 : 0.11));

    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  // 충격 스턴 / 강타 타격음
  function playStunSlam() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    createNoise(ac, 0.28, 'lowpass', 920, 1.2, 0.34);

    // 묵직한 모루 충격음 + 금속 공명
    [150, 620, 930].forEach((freq, idx) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = idx === 0 ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(idx === 0 ? 48 : freq * 0.78, now + 0.32);

      gain.gain.setValueAtTime(idx === 0 ? 0.26 : 0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.36);
    });
  }

  // 2. 활 시위 소리 (팽팽한 현 튕김 + 화살 비행음)
  function playBowShoot() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    // 활시위 탄성 진동
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(270, now);
    osc.frequency.exponentialRampToValueAtTime(105, now + 0.12);

    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.14);

    // 화살 바람 가르는 고음 노이즈
    const n = createNoise(ac, 0.1, 'bandpass', 3200, 3.2, 0.12, 0.015);
    if (n) {
      n.filter.frequency.exponentialRampToValueAtTime(1500, now + 0.11);
    }
  }

  // 일반 마법 탄환 발사음
  function playMagicBolt() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.08);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.18);

    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);

    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  // 3. 마법 폭발음 (유성 낙하 광역 폭발 - 묵직한 저음 폭발 + 화염 파열)
  function playMagicExplosion() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    // 저역 폭발 붐
    const sub = ac.createOscillator();
    const subGain = ac.createGain();
    sub.type = 'sawtooth';
    sub.frequency.setValueAtTime(135, now);
    sub.frequency.exponentialRampToValueAtTime(28, now + 0.52);

    subGain.gain.setValueAtTime(0.35, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);

    sub.connect(subGain);
    subGain.connect(ac.destination);
    sub.start(now);
    sub.stop(now + 0.56);

    // 화염 파열 노이즈
    const n = createNoise(ac, 0.48, 'lowpass', 1400, 0.9, 0.36);
    if (n) {
      n.filter.frequency.exponentialRampToValueAtTime(180, now + 0.48);
    }
  }

  // 4. 물약 마시는 소리 (꿀꺽 기포음 + 청량한 회복 벨)
  function playPotionDrink() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    // 두 번의 짧은 물방울 기포음
    [0, 0.08].forEach((offset, idx) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(280 + idx * 60, now + offset);
      osc.frequency.exponentialRampToValueAtTime(580 + idx * 80, now + offset + 0.065);

      gain.gain.setValueAtTime(0.16, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.07);

      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.08);
    });

    // 회복 반짝임 차임
    const chime = ac.createOscillator();
    const cGain = ac.createGain();
    chime.type = 'triangle';
    chime.frequency.setValueAtTime(880, now + 0.14);
    chime.frequency.exponentialRampToValueAtTime(1320, now + 0.28);

    cGain.gain.setValueAtTime(0.11, now + 0.14);
    cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);

    chime.connect(cGain);
    cGain.connect(ac.destination);
    chime.start(now + 0.14);
    chime.stop(now + 0.31);
  }

  // 치유 마법 효과음
  function playHeal() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.055);
      gain.gain.setValueAtTime(0.13, now + i * 0.055);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 0.32);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now + i * 0.055);
      osc.stop(now + i * 0.055 + 0.34);
    });
  }

  // 순간이동 / 귀환 번개 워프음
  function playTeleport() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    createNoise(ac, 0.26, 'bandpass', 2200, 1.5, 0.24);

    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(1400, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.24);

    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  // 5. 강화 성공 팡파레 (+7 이상일 때 더욱 웅장한 황금 브라스 화음)
  function playEnchantSuccess(enchantLevel = 1) {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;
    const isHigh = enchantLevel >= 7;

    const melody = isHigh
      ? [523.25, 659.25, 783.99, 1046.5, 1318.5]
      : [440, 554.37, 659.25, 880];

    melody.forEach((freq, idx) => {
      const t = now + idx * (isHigh ? 0.08 : 0.065);
      const dur = idx === melody.length - 1 ? (isHigh ? 0.68 : 0.38) : 0.22;

      const osc = ac.createOscillator();
      const osc2 = ac.createOscillator();
      const gain = ac.createGain();

      osc.type = 'triangle';
      osc2.type = isHigh ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(freq, t);
      osc2.frequency.setValueAtTime(freq * 1.5, t);

      gain.gain.setValueAtTime(isHigh ? 0.19 : 0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

      osc.connect(gain);
      osc2.connect(gain);
      gain.connect(ac.destination);

      osc.start(t);
      osc2.start(t);
      osc.stop(t + dur + 0.02);
      osc2.stop(t + dur + 0.02);
    });
  }

  // 6. 강화 실패 (유리 깨지는 듯한 날카로운 파열음 + 허무하게 흩어지는 증발음)
  function playEnchantVaporize() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    // 쨍그랑 유리 파열 고역 노이즈
    createNoise(ac, 0.22, 'highpass', 3400, 1.4, 0.34);

    // 흩어지는 유리 파편 고음 다중 펄스
    const shards = [2950, 2420, 3680, 1980, 3120, 1640];
    shards.forEach((freq, i) => {
      const t = now + i * 0.032;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.65, t + 0.09);

      gain.gain.setValueAtTime(0.11, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.095);

      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.1);
    });

    // 푸른 빛을 내며 증발하는 공허한 저음 하강
    const vapor = ac.createOscillator();
    const vGain = ac.createGain();
    vapor.type = 'sine';
    vapor.frequency.setValueAtTime(360, now + 0.08);
    vapor.frequency.exponentialRampToValueAtTime(62, now + 0.65);

    vGain.gain.setValueAtTime(0.24, now + 0.08);
    vGain.gain.exponentialRampToValueAtTime(0.001, now + 0.66);

    vapor.connect(vGain);
    vGain.connect(ac.destination);
    vapor.start(now + 0.08);
    vapor.stop(now + 0.68);
  }

  // 7. 화폐(크로니아) & 아이템 드롭/획득음
  function playGoldDrop() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    [1380, 1960].forEach((freq, i) => {
      const t = now + i * 0.055;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);

      gain.gain.setValueAtTime(0.15, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.15);

      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.16);
    });
  }

  function playItemDrop(isLegendary = false) {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    const seq = isLegendary
      ? [659.25, 880, 1174.66, 1567.98]
      : [587.33, 880, 1174.66];

    seq.forEach((freq, i) => {
      const t = now + i * 0.06;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);

      gain.gain.setValueAtTime(isLegendary ? 0.2 : 0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + (isLegendary ? 0.42 : 0.22));

      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  }

  // 보스 '잿불왕 무덤군주' 출현 공포 호른
  function playBossSpawn() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;

    [98, 146.83].forEach((freq) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.linearRampToValueAtTime(freq * 0.92, now + 0.85);

      gain.gain.setValueAtTime(0.01, now);
      gain.gain.linearRampToValueAtTime(0.22, now + 0.18);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);

      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.98);
    });
  }

  // 레벨업 팡파레
  function playLevelUp() {
    const ac = ensureContext();
    if (!ac) return;
    const now = ac.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      const t = now + i * 0.09;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.18, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.38);
    });
  }

  return {
    unlock,
    toggleMute,
    isMuted,
    playSwordSlash,
    playStunSlam,
    playBowShoot,
    playMagicBolt,
    playMagicExplosion,
    playPotionDrink,
    playHeal,
    playTeleport,
    playEnchantSuccess,
    playEnchantVaporize,
    playGoldDrop,
    playItemDrop,
    playBossSpawn,
    playLevelUp
  };
})();
