/* ==========================================================================
   itemSources.js - 아이템 획득처(몬스터 드랍 · 상점 · 제작) 조회 순수 규칙 (DOM/네트워크 의존 0건)
   - 제작 재료 클릭 시 '어디서 얻는지' 안내 문구 생성에 사용
   ========================================================================== */

const SHOP_CONSUMABLE_PRICE_FALLBACK = Object.freeze({
  red_potion: 45,
  conc_potion: 140,
  teleport_scroll: 105,
  return_scroll: 145,
  whisper_return_scroll: 150,
  random_leap_scroll: 115,
  weapon_scroll: 2600,
  armor_scroll: 2000,
  haste_potion: 320,
  holy_water: 260,
  blessed_scroll: 13500,
  poly_scroll: 540,
  soul_bond_stone: 320,
  swift_elixir: 180,
  valor_draught: 340,
  gale_essence: 340,
  arcane_focus_tonic: 340,
  form_imprint_scroll: 420
});

function pct(chance) {
  const v = Number(chance) || 0;
  const p = v * 100;
  return p >= 10 ? `${Math.round(p)}%` : `${Number(p.toFixed(p < 1 ? 2 : 1))}%`;
}

/**
 * @returns {{ drops: Array, shop: boolean, shopPrice: number|null, crafts: Array }}
 *  drops: [{ monsterId, monsterName, level, isBoss, chance, maps: [{id,name}] }] (확률 높은 순)
 */
export function resolveItemSources(
  itemId,
  { monsters = {}, dropTables = {}, maps = {}, items = {}, shopCatalog = null, craftRecipes = [] } = {}
) {
  const id = String(itemId || '').trim();
  const out = { drops: [], shop: false, shopPrice: null, crafts: [] };
  if (!id) return out;

  // 몬스터 -> 출현 맵 역색인
  const mapsByMonster = new Map();
  for (const m of Object.values(maps || {})) {
    if (!m) continue;
    const ids = new Set();
    (m.spawnZones || m.spawns || []).forEach((s) => s?.monsterId && ids.add(s.monsterId));
    if (m.hasBoss !== false && m.bossMonsterId) ids.add(m.bossMonsterId);
    for (const mid of ids) {
      if (!mapsByMonster.has(mid)) mapsByMonster.set(mid, []);
      mapsByMonster.get(mid).push({ id: m.id, name: m.name || m.id });
    }
  }

  for (const mob of Object.values(monsters || {})) {
    if (!mob || !mob.dropTable) continue;
    const table = dropTables[mob.dropTable];
    if (!Array.isArray(table)) continue;
    const row = table.find((e) => e && e.itemId === id);
    if (!row) continue;
    out.drops.push({
      monsterId: mob.id,
      monsterName: mob.name || mob.id,
      level: Number(mob.level) || 1,
      isBoss: Boolean(mob.isBoss),
      chance: Number(row.chance) || 0,
      maps: mapsByMonster.get(mob.id) || []
    });
  }
  out.drops.sort((a, b) => b.chance - a.chance || a.level - b.level);

  const itemDef = items[id] || null;
  const cons = shopCatalog?.consumables || [];
  const equips = shopCatalog?.equipment || [];
  const inExplicitCatalog = cons.includes(id) || equips.includes(id);
  const inImplicitShop =
    !shopCatalog &&
    (itemDef?.shopCategory === 'consumables' ||
      itemDef?.shopCategory === 'equipment' ||
      Object.prototype.hasOwnProperty.call(SHOP_CONSUMABLE_PRICE_FALLBACK, id));
  if (inExplicitCatalog || inImplicitShop) {
    out.shop = true;
    out.shopPrice = Number(itemDef?.price ?? SHOP_CONSUMABLE_PRICE_FALLBACK[id]) || null;
  }

  for (const r of craftRecipes || []) {
    if (r && r.resultItemId === id) {
      out.crafts.push({ recipeId: r.id, name: items[id]?.name || id });
    }
  }
  return out;
}

/** UI 표시용 텍스트 줄 목록 (최대 maxDrops개 몬스터) */
export function formatItemSourceLines(sources, { maxDrops = 4 } = {}) {
  const lines = [];
  if (!sources) return lines;
  if (sources.shop) {
    lines.push(
      `🏪 속삭임 섬 잡화 상점 판매${sources.shopPrice ? ` (${sources.shopPrice.toLocaleString()} 크로니아)` : ''}`
    );
  }
  if (sources.crafts.length > 0) {
    lines.push('⚒ 대장장이 철루 [제작 공방] 탭에서 제작');
  }
  const shown = sources.drops.slice(0, Math.max(1, maxDrops));
  for (const d of shown) {
    const where = d.maps.length > 0 ? d.maps.map((m) => m.name).join(', ') : '출현지 정보 없음';
    lines.push(
      `${d.isBoss ? '☠' : '⚔'} ${d.monsterName} (Lv.${d.level}${d.isBoss ? ' 보스' : ''}) · ${pct(d.chance)} · ${where}`
    );
  }
  if (sources.drops.length > shown.length) {
    lines.push(`… 외 ${sources.drops.length - shown.length}종 몬스터`);
  }
  if (lines.length === 0) {
    lines.push('획득처 정보가 없습니다. (이벤트·거래·우편 등)');
  }
  return lines;
}
