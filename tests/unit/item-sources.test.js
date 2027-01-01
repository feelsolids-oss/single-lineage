import { describe, it, expect } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { resolveItemSources, formatItemSourceLines } from '../../src/core/itemSources.js';

describe('아이템 획득처 조회', () => {
  const ctx = () => ({
    monsters: GameData.MONSTERS, dropTables: GameData.DROP_TABLES, maps: GameData.MAPS,
    items: GameData.ITEMS, shopCatalog: GameData.SHOP_CATALOG, craftRecipes: GameData.CRAFT_RECIPES
  });
  it('모든 제작 재료는 최소 1개 이상의 획득처(드랍/상점/제작)가 표시된다', () => {
    for (const r of GameData.CRAFT_RECIPES) {
      for (const m of r.materials) {
        const s = resolveItemSources(m.itemId, ctx());
        expect(s.drops.length + (s.shop ? 1 : 0) + s.crafts.length, m.itemId).toBeGreaterThan(0);
      }
    }
  });
  it('드랍 몬스터는 출현 맵과 함께 문자열로 포맷된다', () => {
    const lines = formatItemSourceLines(resolveItemSources('bound_abyss_crystal', ctx()));
    expect(lines[0]).toContain('Lv.');
    expect(lines.join('\n')).toMatch(/%/);
  });
  it('상점 판매 품목은 상점 안내가 포함된다', () => {
    expect(formatItemSourceLines(resolveItemSources('haste_potion', ctx())).join('\n')).toContain('상점');
    expect(resolveItemSources('holy_water', ctx()).shop).toBe(false);
    expect(resolveItemSources('holy_water', ctx()).drops).toHaveLength(0);
  });
});
