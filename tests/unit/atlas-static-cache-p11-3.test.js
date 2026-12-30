import { describe, it, expect } from 'vitest';
import {
  ATLAS_MANIFEST,
  HERO_ATLAS_COMBO_KEYS,
  auditAtlasManifestStatic
} from '../../src/gfx/atlasManifest.js';
import { createAtlasLoader } from '../../src/gfx/atlasLoader.js';
import { createAtlasMotionTracker, resolveActorAtlasKey } from '../../src/gfx/atlasDrawPipeline.js';
import { validateContentDir } from '../../scripts/validate-content.mjs';

describe('[P11-3] 아틀라스 정적 검증 및 20인 캐시 회귀', () => {
  it('1) 실제 매니페스트는 정적 감사 오류 0건이며 validate-content 게이트에 연동되어 있다', () => {
    const audit = auditAtlasManifestStatic();
    expect(audit.errors).toEqual([]);
    expect(audit.ok).toBe(true);
    const res = validateContentDir();
    expect(res.errors).toEqual([]);
    expect(res.counts.atlasSheets).toBe(46);
  });

  it('2) 합성 위반(12조합 누락·0 이하 프레임·음수 좌표·경로 규칙·시트 크기 불일치)을 모두 탐지한다', () => {
    const clone = (mutate) => {
      const sheets = { ...ATLAS_MANIFEST.sheets };
      mutate(sheets);
      return { ...ATLAS_MANIFEST, sheets, heroComboKeys: HERO_ATLAS_COMBO_KEYS };
    };
    const missing = auditAtlasManifestStatic(clone((s) => { delete s.char_elf_hero; }));
    expect(missing.errors.some((m) => m.includes('char_elf_hero'))).toBe(true);

    const badFrames = auditAtlasManifestStatic(
      clone((s) => {
        s.char_dark_base = {
          ...s.char_dark_base,
          actions: { ...s.char_dark_base.actions, cast: { ...s.char_dark_base.actions.cast, frames: 0 } }
        };
      })
    );
    expect(badFrames.ok).toBe(false);

    const negative = auditAtlasManifestStatic(
      clone((s) => {
        s.char_dark_base = {
          ...s.char_dark_base,
          actions: { ...s.char_dark_base.actions, move: { ...s.char_dark_base.actions.move, row: -1 } }
        };
      })
    );
    expect(negative.errors.some((m) => m.includes('Negative coordinate'))).toBe(true);

    const badPath = auditAtlasManifestStatic(
      clone((s) => { s.npc_dora = { ...s.npc_dora, relativePath: 'img/npc_dora.png' }; })
    );
    expect(badPath.errors.some((m) => m.includes('Path rule'))).toBe(true);

    const badSize = auditAtlasManifestStatic(
      clone((s) => { s.mob_reed_boar = { ...s.mob_reed_boar, cellWidth: 0 }; })
    );
    expect(badSize.errors.some((m) => m.includes('Non-positive cellWidth'))).toBe(true);
  });

  it('3) 20인이 동일·상이 조합 키로 진입·맵 이동을 반복해도 로더 요청은 고유 키당 1회이며 캐시·추적기가 누수되지 않는다', async () => {
    const fetched = new Map();
    const loader = createAtlasLoader({
      loadImage: async (url) => {
        fetched.set(url, (fetched.get(url) || 0) + 1);
        return { naturalWidth: 432, naturalHeight: 176 };
      }
    });
    const tracker = createAtlasMotionTracker();
    const classes = ['knight', 'elf', 'wizard', 'dark'];
    const enchants = [0, 7, 9];
    const players = Array.from({ length: 20 }, (_, i) => ({
      id: `p${i}`,
      classId: classes[i % 4],
      weaponEnchant: enchants[i % 3]
    }));
    const uniqueKeys = new Set(players.map((p) => resolveActorAtlasKey(p)));

    for (let round = 0; round < 30; round += 1) {
      const loads = [];
      for (const p of players) {
        tracker.advance(p.id, round % 2 ? 'move' : 'idle', round);
        loads.push(loader.loadSheet(resolveActorAtlasKey(p)));
      }
      await Promise.all(loads);
      // 맵 이동: 절반 퇴장 후 재진입
      if (round % 5 === 0) {
        for (const p of players.slice(0, 10)) tracker.forget(p.id);
        expect(tracker.size()).toBe(10);
      }
    }

    const stats = loader.getCacheStats();
    expect(fetched.size).toBe(uniqueKeys.size);
    for (const n of fetched.values()) expect(n).toBe(1);
    expect(stats.networkFetchCount).toBe(uniqueKeys.size);
    expect(stats.cachedEntries).toBe(uniqueKeys.size);
    expect(stats.inFlightCount).toBe(0);
    expect(stats.cacheHits).toBe(30 * 20 - uniqueKeys.size);

    // 전원 퇴장 후 추적기 잔류 0
    for (const p of players) tracker.forget(p.id);
    expect(tracker.size()).toBe(0);
  });
});

