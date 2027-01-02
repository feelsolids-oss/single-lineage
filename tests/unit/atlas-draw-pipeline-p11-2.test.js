import { describe, it, expect, vi } from 'vitest';
import {
  ATLAS_DRAW_SKIP,
  resolveActorAtlasKey,
  createAtlasMotionTracker,
  buildFrameRequest,
  drawActorAtlasFrame
} from '../../src/gfx/atlasDrawPipeline.js';
import { createAtlasLoader } from '../../src/gfx/atlasLoader.js';
import { computeAtlasActionFrame } from '../../src/gfx/atlasManifest.js';

function mockCtx() {
  return { drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn() };
}

describe('[P11-2] 12조합 아틀라스 드로우 파이프라인', () => {
  it('1) 클래스·장비·변신 상태별 12조합 키를 결정론적으로 도출한다', () => {
    const expected = {
      knight: 'char_knight',
      elf: 'char_elf',
      wizard: 'char_wizard',
      dark: 'char_dark'
    };
    for (const [classId, prefix] of Object.entries(expected)) {
      expect(resolveActorAtlasKey({ classId, weaponEnchant: 0 })).toBe(`${prefix}_base`);
      expect(resolveActorAtlasKey({ classId, weaponEnchant: 7 })).toBe(`${prefix}_hero`);
      expect(resolveActorAtlasKey({ classId, weaponEnchant: 9 })).toBe(`${prefix}_legend`);
      expect(resolveActorAtlasKey({ classId, visualTier: 'legend' })).toBe(`${prefix}_legend`);
    }
    // 변신 우선
    expect(
      resolveActorAtlasKey({ classId: 'wizard', weaponEnchant: 9, polyId: 'orc' })
    ).toBe('poly_orc');
    expect(
      resolveActorAtlasKey({
        classId: 'knight',
        polymorph: { activeId: 'red_knight', remainSec: 30 }
      })
    ).toBe('poly_red_knight');
    // 알 수 없는 직업은 knight 로 안전 폴백, 동일 입력은 항상 동일 키
    expect(resolveActorAtlasKey({ classId: 'unknown' })).toBe('char_knight_base');
    expect(resolveActorAtlasKey({ classId: 'elf', weaponEnchant: 8 })).toBe(
      resolveActorAtlasKey({ classId: 'elf', weaponEnchant: 8 })
    );
  });

  it('2) 액션 전환 시 프레임이 0부터 재시작하고 방향 전환은 프레임을 유지하며 공속에 따라 진행이 스케일된다', () => {
    const tracker = createAtlasMotionTracker();
    const idleDesc = { actionKey: 'idle', progress: 0 };
    const moveDesc = { actionKey: 'move', progress: 0.3 };

    // idle 로 1.0초 경과
    buildFrameRequest({ motionDesc: idleDesc, tracker, entityId: 'a', nowSec: 10 });
    const idle1 = buildFrameRequest({ motionDesc: idleDesc, tracker, entityId: 'a', nowSec: 11 });
    expect(idle1.changed).toBe(false);
    expect(idle1.elapsedMs).toBeCloseTo(1000, 5);

    // move 전환 순간 elapsed 0 → 프레임 0
    const move0 = buildFrameRequest({ motionDesc: moveDesc, tracker, entityId: 'a', nowSec: 11.05 });
    expect(move0.changed).toBe(true);
    expect(move0.elapsedMs).toBe(0);
    const f0 = computeAtlasActionFrame({ atlasKey: 'char_knight_base', ...move0 });
    expect(f0.frameIndex).toBe(0);
    expect(f0.row).toBe(1);

    // 방향 전환은 액션 키가 같으므로 changed=false (프레임 유지)
    const move1 = buildFrameRequest({
      motionDesc: moveDesc,
      tracker,
      entityId: 'a',
      nowSec: 11.05 + 0.22,
      derived: { moveSpeedMult: 1 }
    });
    expect(move1.changed).toBe(false);
    const left = computeAtlasActionFrame({ atlasKey: 'char_knight_base', ...move1, direction: 'left' });
    const right = computeAtlasActionFrame({ atlasKey: 'char_knight_base', ...move1, direction: 'right' });
    expect(left.frameIndex).toBe(right.frameIndex);
    expect(left.flipX).toBe(true);
    expect(right.flipX).toBe(false);

    // 이동속도 2배면 같은 시간에 프레임이 2배 빠르게 진행
    const t2 = createAtlasMotionTracker();
    buildFrameRequest({ motionDesc: moveDesc, tracker: t2, entityId: 'b', nowSec: 0 });
    const slow = buildFrameRequest({
      motionDesc: moveDesc, tracker: t2, entityId: 'b', nowSec: 0.22, derived: { moveSpeedMult: 1 }
    });
    const fast = buildFrameRequest({
      motionDesc: moveDesc, tracker: t2, entityId: 'b', nowSec: 0.22, derived: { moveSpeedMult: 2 }
    });
    const fs = computeAtlasActionFrame({ atlasKey: 'char_elf_base', ...slow });
    const ff = computeAtlasActionFrame({ atlasKey: 'char_elf_base', ...fast });
    expect(fs.frameIndex).toBe(2);
    expect(ff.frameIndex).toBe(4);

    // attack/cast 는 10단계 진행도를 그대로 사용 (공속 자동 동기화): progress 0.55 → 키프레임 2
    const atk = buildFrameRequest({
      motionDesc: { actionKey: 'attack', progress: 0.55 },
      tracker: t2, entityId: 'b', nowSec: 1, derived: { atkSpeedMult: 1.5 }
    });
    expect(atk.progress).toBe(0.55);
    expect(computeAtlasActionFrame({ atlasKey: 'char_elf_base', ...atk }).isHitKeyframe).toBe(true);

    // 이전 전환의 잔상 방지: 다시 idle → 새 시작점
    const back = buildFrameRequest({ motionDesc: idleDesc, tracker: t2, entityId: 'b', nowSec: 1.1 });
    expect(back.changed).toBe(true);
    expect(back.elapsedMs).toBe(0);
    expect(back.progress).toBeNull();

    // forget / clear
    expect(t2.size()).toBe(1);
    t2.forget('b');
    expect(t2.size()).toBe(0);
  });

  it('3) 아틀라스 로드(Mock)·미로드(폴백) 양쪽 분기 및 컬링·절전 시 드로우/프레임 연산 생략', async () => {
    const loader = createAtlasLoader({
      loadImage: async () => ({ naturalWidth: 768, naturalHeight: 512 })
    });
    const ctx = mockCtx();
    const req = { action: 'attack', elapsedMs: 0, progress: 0.6, speedMult: 1 };
    const place = { direction: 'right', dx: 100, dy: 200 };

    // 미로드 → 폴백 신호, drawImage 0회
    const notReady = drawActorAtlasFrame(ctx, loader, 'char_knight_legend', req, place);
    expect(notReady).toEqual({ drawn: false, skipped: ATLAS_DRAW_SKIP.NOT_READY });
    expect(ctx.drawImage).not.toHaveBeenCalled();

    // 로드 완료 → 매니페스트 행/열 규격으로 슬라이싱 (attack row 2 = sy 256, frame 2 = sx 256)
    await loader.loadSheet('char_knight_legend');
    const ok = drawActorAtlasFrame(ctx, loader, 'char_knight_legend', req, place);
    expect(ok).toEqual({ drawn: true, skipped: ATLAS_DRAW_SKIP.NONE });
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    const args = ctx.drawImage.mock.calls[0];
    expect(args.slice(1, 5)).toEqual([256, 256, 128, 128]);

    // 컬링 / 절전 → 로더 호출 자체를 하지 않음
    const spy = vi.spyOn(loader, 'drawReadyEntityFrame');
    const culled = drawActorAtlasFrame(ctx, loader, 'char_knight_legend', req, place, { culled: true });
    const saved = drawActorAtlasFrame(ctx, loader, 'char_knight_legend', req, place, { powerSave: true });
    expect(culled.skipped).toBe(ATLAS_DRAW_SKIP.CULLED);
    expect(saved.skipped).toBe(ATLAS_DRAW_SKIP.POWER_SAVE);
    expect(spy).not.toHaveBeenCalled();
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  });
});
