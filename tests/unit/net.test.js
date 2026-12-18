import { describe, it, expect } from 'vitest';
import {
  NET_CONFIG,
  sanitizeRoomCode,
  getRoomChannelNames,
  calcIsoMovePx,
  createMoveThrottle
} from '../../src/net/netConfig.js';
import { createInterpBuffer } from '../../src/net/interp.js';

describe('netConfig — 방 코드 정제, 채널명, 아이소메트릭 거리 변환', () => {
  it('sanitizeRoomCode는 콜론·공백·특수문자를 제거하고 최대 12자로 제한해야 한다', () => {
    expect(sanitizeRoomCode('room:alpha / 99!')).toBe('roomalpha99');
    expect(sanitizeRoomCode('ABCDEFGHIJKLMN123')).toBe('ABCDEFGHIJKL');
  });

  it('sanitizeRoomCode는 빈 문자열이나 2자 미만 입력 시 기본값 1234를 반환해야 한다', () => {
    expect(sanitizeRoomCode('')).toBe('1234');
    expect(sanitizeRoomCode('!')).toBe('1234');
    expect(sanitizeRoomCode('a')).toBe('1234');
    expect(sanitizeRoomCode(null)).toBe('1234');
  });

  it('getRoomChannelNames는 5종 멀티플렉싱 채널명을 정확히 생성해야 한다', () => {
    const names = getRoomChannelNames('val:77');
    expect(names).toEqual({
      roomCode: 'val77',
      presence: 'room:val77:presence',
      move: 'room:val77:move',
      fx: 'room:val77:fx',
      chat: 'room:val77:chat',
      state: 'room:val77:state'
    });
  });

  it('calcIsoMovePx는 타일 변위를 아이소메트릭 화면 픽셀 거리로 정확히 환산해야 한다', () => {
    expect(calcIsoMovePx(0, 0)).toBe(0);
    expect(calcIsoMovePx(1, 0)).toBeCloseTo(Math.hypot(42, 21), 5);
    expect(calcIsoMovePx(0, 1)).toBeCloseTo(Math.hypot(-42, 21), 5);
  });
});

describe('createMoveThrottle — 6Hz(167ms) 주기 제한 및 정지 시 0패킷', () => {
  it('연속 이동 중에도 167ms 미만 간격에서는 전송을 차단하고 167ms 도래 시 허용해야 한다', () => {
    const throttle = createMoveThrottle();
    const s0 = { map: 'whisper_isle', x: 10, y: 10, anim: 'walk' };
    expect(throttle.shouldSend(s0, 0)).toBe(false);

    const s1 = { map: 'whisper_isle', x: 10.5, y: 10, anim: 'walk' };
    expect(throttle.shouldSend(s1, 50)).toBe(true);
    throttle.markSent(s1, 50);

    const s2 = { map: 'whisper_isle', x: 11.2, y: 10, anim: 'walk' };
    expect(throttle.shouldSend(s2, 150)).toBe(false);
    expect(throttle.shouldSend(s2, 216)).toBe(false);
    expect(throttle.shouldSend(s2, 217)).toBe(true);
  });

  it('1초(1000ms) 동안 60fps 이동 입력이 들어와도 전송 횟수가 6Hz 상한(6건 이하)을 넘지 않아야 한다', () => {
    const throttle = createMoveThrottle();
    let sentCount = 0;
    for (let i = 0; i < 60; i += 1) {
      const now = i * 16.67;
      const sample = { map: 'whisper_isle', x: 10 + i * 0.1, y: 10, anim: 'walk' };
      if (throttle.shouldSend(sample, now)) {
        throttle.markSent(sample, now);
        sentCount += 1;
      }
    }
    expect(sentCount).toBeGreaterThanOrEqual(5);
    expect(sentCount).toBeLessThanOrEqual(NET_CONFIG.MOVE_HZ);
  });

  it('정지 상태 및 2.0px 미만 미세 떨림에서는 0패킷을 유지하고 walk->idle 전환 시에만 1패킷을 허용해야 한다', () => {
    const throttle = createMoveThrottle();
    let stationarySent = 0;
    for (let t = 0; t <= 3000; t += 50) {
      const idleSample = { map: 'whisper_isle', x: 13, y: 15, anim: 'idle' };
      if (throttle.shouldSend(idleSample, t)) {
        throttle.markSent(idleSample, t);
        stationarySent += 1;
      }
    }
    expect(stationarySent).toBe(0);

    // 2.0px 미만 미세 떨림 (0.01타일 ~ 0.47px < 2.0px)
    expect(
      throttle.shouldSend({ map: 'whisper_isle', x: 13.01, y: 15, anim: 'idle' }, 3500)
    ).toBe(false);

    // 이동 발생 후 walk -> idle 전환
    const moving = { map: 'whisper_isle', x: 14, y: 15, anim: 'walk' };
    expect(throttle.shouldSend(moving, 3600)).toBe(true);
    throttle.markSent(moving, 3600);

    const stopped = { map: 'whisper_isle', x: 14.01, y: 15, anim: 'idle' };
    expect(throttle.shouldSend(stopped, 3800)).toBe(true);
    throttle.markSent(stopped, 3800);

    // 정착 패킷 이후 계속 정지 시 0패킷 유지
    expect(throttle.shouldSend(stopped, 4200)).toBe(false);
    expect(throttle.shouldSend(stopped, 5000)).toBe(false);
  });
});

describe('createInterpBuffer — 120ms 선형 보간, 스냅, 오버슈트 방지, 유령 정리', () => {
  it('120ms 지연 시점(nowMs - 120)을 기준으로 두 스냅샷 사이 좌표를 정확히 선형 보간해야 한다', () => {
    const defaultBuf = createInterpBuffer();
    defaultBuf.pushSnapshot('hero_default', { x: 10, y: 20, map: 'whisper_isle', anim: 'walk' }, 1000);
    defaultBuf.pushSnapshot('hero_default', { x: 14, y: 22, map: 'whisper_isle', anim: 'walk' }, 1200);
    const defaultSampled = defaultBuf.sample('hero_default', 1220);
    expect(defaultSampled.x).toBeCloseTo(12, 5);
    expect(defaultSampled.y).toBeCloseTo(21, 5);
    expect(defaultSampled.snapped).toBe(false);

    const wideBuf = createInterpBuffer({ snapDistanceTiles: 12 });
    wideBuf.pushSnapshot('hero_1', { x: 10, y: 20, map: 'whisper_isle', anim: 'walk' }, 1000);
    wideBuf.pushSnapshot('hero_1', { x: 18, y: 24, map: 'whisper_isle', anim: 'walk' }, 1200);

    // nowMs=1220 -> targetT=1100 (정확히 50% 지점)
    const sampled = wideBuf.sample('hero_1', 1220);
    expect(sampled.x).toBeCloseTo(14, 5);
    expect(sampled.y).toBeCloseTo(22, 5);
    expect(sampled.snapped).toBe(false);
  });

  it('6.0타일 이상 장거리 점프 시 중간 슬라이딩 없이 즉시 새 좌표로 스냅해야 한다', () => {
    const buf = createInterpBuffer();
    buf.pushSnapshot('hero_1', { x: 10, y: 10, map: 'whisper_isle' }, 1000);
    buf.pushSnapshot('hero_1', { x: 11, y: 10, map: 'whisper_isle' }, 1150);
    buf.pushSnapshot('hero_1', { x: 25, y: 25, map: 'whisper_isle' }, 1300);

    const sampled = buf.sample('hero_1', 1320);
    expect(sampled.x).toBe(25);
    expect(sampled.y).toBe(25);
    expect(sampled.snapped).toBe(true);
  });

  it('맵이 전환되면 거리와 무관하게 즉시 새 맵 좌표로 스냅해야 한다', () => {
    const buf = createInterpBuffer();
    buf.pushSnapshot('hero_1', { x: 12, y: 12, map: 'whisper_isle' }, 1000);
    buf.pushSnapshot('hero_1', { x: 13, y: 12, map: 'ash_forest' }, 1150);

    const sampled = buf.sample('hero_1', 1180);
    expect(sampled.map).toBe('ash_forest');
    expect(sampled.x).toBe(13);
    expect(sampled.snapped).toBe(true);
  });

  it('패킷 지연 시 마지막 좌표를 넘어 오버슈트하지 않고 450ms 경과 후 walk를 idle로 전환해야 한다', () => {
    const buf = createInterpBuffer();
    buf.pushSnapshot('hero_1', { x: 10, y: 10, map: 'whisper_isle', anim: 'walk' }, 1000);
    buf.pushSnapshot('hero_1', { x: 12, y: 10, map: 'whisper_isle', anim: 'walk' }, 1200);

    const clamped = buf.sample('hero_1', 1450);
    expect(clamped.x).toBe(12);
    expect(clamped.anim).toBe('walk');

    const decayed = buf.sample('hero_1', 1700);
    expect(decayed.x).toBe(12);
    expect(decayed.anim).toBe('idle');
  });

  it('pruneStale은 30,000ms 초과 미수신 엔티티만 제거하고 활성 엔티티는 유지해야 한다', () => {
    const buf = createInterpBuffer();
    buf.pushSnapshot('stale_peer', { x: 5, y: 5, map: 'whisper_isle' }, 1000);
    buf.pushSnapshot('fresh_peer', { x: 8, y: 8, map: 'whisper_isle' }, 25000);

    const removed = buf.pruneStale(32000);
    expect(removed).toEqual(['stale_peer']);
    expect(buf.sample('stale_peer', 32000)).toBeNull();
    expect(buf.sample('fresh_peer', 32000)).not.toBeNull();
    expect(buf.size()).toBe(1);
  });
});
