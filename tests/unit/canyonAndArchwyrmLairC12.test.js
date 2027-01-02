// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import {
  buildMapFromDefinition,
  isMapTileWalkable,
  resolveDecorThemeKey,
  computeCliffAutotileLayer,
  generateDeterministicDecorProps
} from '../../src/world/mapGen.js';
import {
  shouldMonsterIgnoreAggro,
  TACTICAL_FORMS_BY_ID
} from '../../src/core/tacticalForms.js';
import {
  HOLY_WATER_DEMON_BONUS,
  computeTagAffinityMultiplier,
  calcCombatDamageWithAffinity,
  computeNightUndeadFrenzy,
  applyTacticalFormTelegraphReduction
} from '../../src/core/rules.js';
import {
  createBossPatternState,
  buildLockedTelegraph,
  isPointInTelegraph,
  getTelegraphSignedDistance,
  computeTelegraphEscapePlan
} from '../../src/ai/bossPattern.js';
import { resolveItemSources } from '../../src/core/itemSources.js';
import { getUiIcon } from '../../src/gfx/uiAtlas.js';

const REPO_ROOT = process.cwd();
const C12_SQL_PATH = resolve(
  REPO_ROOT,
  'supabase/migrations/20261229160000_phase_c12_canyon_and_archwyrm_lair.sql'
);

function parseApiCraftRecipesFromSql(sqlText) {
  const fnMatch = sqlText.match(
    /create or replace function public\.api_craft_item\([\s\S]*?\$\$;[\r\n]/i
  );
  if (!fnMatch) return new Map();
  const body = fnMatch[0];
  const map = new Map();
  const whenRegex =
    /when\s+'([a-z0-9_]+)'\s+then\s+v_result_item_id\s*:=\s*'([a-z0-9_]+)';\s*v_unit_result_qty\s*:=\s*(\d+);\s*v_unit_cronia_cost\s*:=\s*(\d+);/g;
  let m;
  while ((m = whenRegex.exec(body)) !== null) {
    map.set(m[1], {
      resultItemId: m[2],
      resultQty: Number(m[3]),
      croniaCost: Number(m[4])
    });
  }
  return map;
}

describe('[Phase C12] 최상위 야외 오픈필드(검은 비늘 협곡) & 심층 보스 레어(잿빛 고룡의 둥지)', () => {
  it('1) 12개 맵과 양방향 포탈(비늘 골짜기↔검은 비늘 협곡↔업화 벌판, 검은 비늘 협곡↔잿빛 고룡의 둥지) 좌표가 모두 이동 가능(walkable) 타일이어야 한다', () => {
    const rawMaps = JSON.parse(readFileSync(resolve(REPO_ROOT, 'data/maps.json'), 'utf8')).maps;
    expect(rawMaps).toHaveLength(12);

    const builtById = new Map();
    for (const def of rawMaps) {
      builtById.set(def.id, buildMapFromDefinition(def));
    }

    const canyon = builtById.get('black_scale_canyon');
    const lair = builtById.get('ashen_wyrm_lair');
    expect(canyon).toBeDefined();
    expect(canyon.type).toBe('field');
    expect(canyon.warZone).toBe(false);
    expect(canyon.width).toBe(46);
    expect(canyon.height).toBe(46);
    expect(resolveDecorThemeKey(canyon)).toBe('canyon');

    expect(lair).toBeDefined();
    expect(lair.type).toBe('dungeon');
    expect(lair.warZone).toBe(false);
    expect(lair.width).toBe(40);
    expect(lair.height).toBe(40);
    expect(resolveDecorThemeKey(lair)).toBe('volcanic_lair');

    // 절벽 오토타일 및 결정론적 데코 프롭 생성 검증
    const canyonCliffs = computeCliffAutotileLayer(canyon);
    const lairCliffs = computeCliffAutotileLayer(lair);
    expect(canyonCliffs.tiles.length).toBeGreaterThan(0);
    expect(lairCliffs.tiles.length).toBeGreaterThan(0);
    expect(generateDeterministicDecorProps(canyon).length).toBeGreaterThan(10);
    expect(generateDeterministicDecorProps(lair).length).toBeGreaterThan(10);

    // 필수 양방향 포탈 쌍 검증
    const requiredPairs = [
      ['scale_valley', 'black_scale_canyon'],
      ['black_scale_canyon', 'scale_valley'],
      ['hellfire_plain', 'black_scale_canyon'],
      ['black_scale_canyon', 'hellfire_plain'],
      ['black_scale_canyon', 'ashen_wyrm_lair'],
      ['ashen_wyrm_lair', 'black_scale_canyon']
    ];

    for (const [fromId, toId] of requiredPairs) {
      const srcMap = builtById.get(fromId);
      const dstMap = builtById.get(toId);
      expect(srcMap).toBeDefined();
      expect(dstMap).toBeDefined();

      const portal = (srcMap.portals || []).find((p) => p.toMap === toId);
      expect(portal, `${fromId} -> ${toId} 포탈 누락`).toBeDefined();

      // 출발 좌표 및 도착 좌표가 모두 맵 내부 이동 가능 타일인지 확인
      expect(
        isMapTileWalkable(srcMap, Math.floor(portal.x), Math.floor(portal.y)),
        `${fromId} 출발 포탈(${portal.x}, ${portal.y}) 이동 불가`
      ).toBe(true);
      expect(
        isMapTileWalkable(dstMap, Math.floor(portal.toX), Math.floor(portal.toY)),
        `${toId} 도착 좌표(${portal.toX}, ${portal.toY}) 이동 불가`
      ).toBe(true);
    }
  });

  it('2) 전술 형상 비선공 경계: Lv.53 골각 창기병은 심연 사신기사(Lv.52) 변신 시 비선공, Lv.55~57은 발트라 집행관 화신(Lv.60) 전 선공, 보스 2종은 항상 선공이어야 한다', () => {
    const reaperForm = TACTICAL_FORMS_BY_ID.form_abyss_reaper; // nonAggroMaxLevel: 53
    const archonForm = TACTICAL_FORMS_BY_ID.form_valtra_archon; // nonAggroMaxLevel: 58
    const wardenForm = TACTICAL_FORMS_BY_ID.form_crimson_warden; // nonAggroMaxLevel: 46

    expect(reaperForm.nonAggroMaxLevel).toBe(53);
    expect(archonForm.nonAggroMaxLevel).toBe(58);

    const lancer = GameData.MONSTERS.canyon_ossified_lancer;
    const crusher = GameData.MONSTERS.crag_horn_crusher;
    const sorcerer = GameData.MONSTERS.canyon_storm_sorcerer;
    const emberWing = GameData.MONSTERS.canyon_ember_wing;
    const kargon = GameData.MONSTERS.black_scale_overlord;
    const velkor = GameData.MONSTERS.ashen_archwyrm_velkor;

    expect(lancer.level).toBe(53);
    expect(crusher.level).toBe(55);
    expect(sorcerer.level).toBe(56);
    expect(emberWing.level).toBe(57);
    expect(kargon.level).toBe(58);
    expect(kargon.isBoss).toBe(true);
    expect(velkor.level).toBe(60);
    expect(velkor.isBoss).toBe(true);

    // Lv.53 경계: 심연 사신기사(Lv.52)에서 비선공, 붉은 파수기사(Lv.45)에서는 선공
    expect(
      shouldMonsterIgnoreAggro({ monster: lancer, activeFormId: reaperForm.id, playerLevel: 52 })
    ).toBe(true);
    expect(
      shouldMonsterIgnoreAggro({ monster: lancer, activeFormId: wardenForm.id, playerLevel: 52 })
    ).toBe(false);

    // Lv.55~57: 심연 사신기사에서는 선공, Lv.60 발트라 집행관 화신에서는 비선공
    for (const mob of [crusher, sorcerer, emberWing]) {
      expect(
        shouldMonsterIgnoreAggro({ monster: mob, activeFormId: reaperForm.id, playerLevel: 58 })
      ).toBe(false);
      expect(
        shouldMonsterIgnoreAggro({ monster: mob, activeFormId: archonForm.id, playerLevel: 60 })
      ).toBe(true);
    }

    // 야외 보스 카르곤 & 최종 보스 잿빛 고룡 벨코르는 어떤 변신 상태에서도 항상 선공
    for (const boss of [kargon, velkor]) {
      expect(
        shouldMonsterIgnoreAggro({ monster: boss, activeFormId: reaperForm.id, playerLevel: 60 })
      ).toBe(false);
      expect(
        shouldMonsterIgnoreAggro({ monster: boss, activeFormId: archonForm.id, playerLevel: 60 })
      ).toBe(false);
    }
  });

  it('3) 잿빛 고룡 벨코르의 광폭 직선 업화 브레스·다중 화산 분화 장판 기하 판정, 정화의 성수 대 마족 상성, 야간 언데드 폭주가 정확히 동작해야 한다', () => {
    const velkor = GameData.MONSTERS.ashen_archwyrm_velkor;
    const kargon = GameData.MONSTERS.black_scale_overlord;
    const velkorState = createBossPatternState(velkor);
    const kargonState = createBossPatternState(kargon);

    expect(velkorState.patterns).toHaveLength(3);
    expect(kargonState.patterns).toHaveLength(3);

    const bossPos = { uid: 'boss_velkor_1', x: 27, y: 13, facing: 1 };
    const targetPos = { x: 31, y: 13 };

    // ① 광폭 직선 업화 브레스 (line)
    const breathPat = velkorState.patterns.find((p) => p.id === 'velkor_inferno_breath');
    expect(breathPat.shape).toBe('line');
    expect(breathPat.fxStyle).toBe('flame_breath');
    const breathTg = buildLockedTelegraph(bossPos, breathPat, targetPos, 1);
    expect(isPointInTelegraph(breathTg, 30, 13)).toBe(true);
    expect(isPointInTelegraph(breathTg, 30, 13 + breathPat.width * 0.45)).toBe(true);
    expect(isPointInTelegraph(breathTg, 30, 13 + breathPat.width)).toBe(false);

    // ② 다중 화산 분화구 (circle, multiCount = 3)
    const eruptionPat = velkorState.patterns.find((p) => p.id === 'velkor_volcanic_eruption');
    expect(eruptionPat.shape).toBe('circle');
    expect(eruptionPat.multiCount).toBe(3);
    expect(eruptionPat.fxStyle).toBe('volcanic_eruption');

    const eruptTg = buildLockedTelegraph(bossPos, eruptionPat, targetPos, 2);
    const eruptTgRepeat = buildLockedTelegraph(bossPos, eruptionPat, targetPos, 2);
    expect(eruptTg.zones).toHaveLength(3);
    // 100% 결정론적 좌표 동일성 확인
    expect(eruptTg.zones).toEqual(eruptTgRepeat.zones);

    // 3개 분화구 중심 모두 피격 판정 true, 외곽 안전 지점은 false
    for (const z of eruptTg.zones) {
      expect(isPointInTelegraph(eruptTg, z.x, z.y)).toBe(true);
      expect(getTelegraphSignedDistance(eruptTg, z.x, z.y)).toBeLessThan(0);
    }
    expect(isPointInTelegraph(eruptTg, 10, 10)).toBe(false);

    // 위성 분화구 내부에서도 유효 회피 경로 계산 확인
    const satZone = eruptTg.zones[1];
    const escapePlan = computeTelegraphEscapePlan(eruptTg, satZone.x, satZone.y, {
      mapWidth: 40,
      mapHeight: 40
    });
    expect(escapePlan.primary.canEscape).toBe(true);

    // 고룡 비늘 갑주 보스 예고 장판 피해 6% 감면
    const wyrmArmor = GameData.ITEMS.wyrmscale_plate_armor;
    expect(wyrmArmor.bossTelegraphReduction).toBe(0.06);
    expect(applyTacticalFormTelegraphReduction(1000, wyrmArmor.bossTelegraphReduction)).toBe(940);

    // 정화의 성수 대 마족(demon) 상성: 잿빛 고룡 벨코르(tags: ['fire', 'demon'])에 +15% 적용
    const affinityOff = computeTagAffinityMultiplier({
      targetTags: velkor.tags,
      holyWaterActive: false
    });
    const affinityOn = computeTagAffinityMultiplier({
      targetTags: velkor.tags,
      holyWaterActive: true
    });
    expect(affinityOff.multiplier).toBe(1);
    expect(affinityOn.multiplier).toBeCloseTo(1 + HOLY_WATER_DEMON_BONUS, 5);
    expect(affinityOn.matchedTags).toContain('demon');

    const dmgNoHoly = calcCombatDamageWithAffinity({
      atk: 260,
      targetDef: velkor.def,
      targetTags: velkor.tags,
      holyWaterActive: false
    });
    const dmgWithHoly = calcCombatDamageWithAffinity({
      atk: 260,
      targetDef: velkor.def,
      targetTags: velkor.tags,
      holyWaterActive: true
    });
    expect(dmgWithHoly.damage).toBeGreaterThan(dmgNoHoly.damage);
    expect(dmgWithHoly.isWeaknessHit).toBe(true);

    // 야간 언데드 폭주 연동: 언데드 2종은 night에 폭주, 비언데드 4종은 미폭주
    const nightLancer = computeNightUndeadFrenzy({
      monster: GameData.MONSTERS.canyon_ossified_lancer,
      worldPhase: 'night'
    });
    const nightSorcerer = computeNightUndeadFrenzy({
      monster: GameData.MONSTERS.canyon_storm_sorcerer,
      worldPhase: 'night'
    });
    const nightCrusher = computeNightUndeadFrenzy({
      monster: GameData.MONSTERS.crag_horn_crusher,
      worldPhase: 'night'
    });
    const nightVelkor = computeNightUndeadFrenzy({
      monster: velkor,
      worldPhase: 'night'
    });
    expect(nightLancer.isFrenzied).toBe(true);
    expect(nightSorcerer.isFrenzied).toBe(true);
    expect(nightCrusher.isFrenzied).toBe(false);
    expect(nightVelkor.isFrenzied).toBe(false);
  });

  it('4) Phase C12 SQL 마이그레이션의 12개 맵 화이트리스트·23종 제작 레시피·신규 5종 아이콘·획득처 역추적이 클라이언트 데이터와 1:1 일치해야 한다', () => {
    const sqlText = readFileSync(C12_SQL_PATH, 'utf8');

    // api_health 메타 검증
    expect(sqlText).toContain("'20261229160000_phase_c12_canyon_and_archwyrm_lair'");
    expect(sqlText).toContain("'map_count', 12");
    expect(sqlText).toContain("'craft_recipe_count', 23");
    expect(sqlText).toContain("'shop_catalog_count', 36");

    // 12개 정규 맵 화이트리스트 검증 (last_map 및 zone_id 양쪽 모두)
    const rawMaps = JSON.parse(readFileSync(resolve(REPO_ROOT, 'data/maps.json'), 'utf8')).maps;
    const saveFnMatch = sqlText.match(
      /create or replace function public\.api_save_progress\([\s\S]*?\$\$;[\r\n]/i
    );
    expect(saveFnMatch).not.toBeNull();
    const saveBody = saveFnMatch[0];
    for (const m of rawMaps) {
      const occurrences = saveBody.split(`'${m.id}'`).length - 1;
      expect(occurrences, `api_save_progress 내 맵 '${m.id}' 화이트리스트 누락`).toBeGreaterThanOrEqual(2);
    }

    // 고룡 방어구 요구 레벨(55/56/57) 및 비장착 재료 검증
    expect(saveBody).toContain("when 'wyrmscale_crest_helm' then 55");
    expect(saveBody).toContain("when 'wyrmscale_plate_armor' then 56");
    expect(saveBody).toContain("when 'archwyrm_heart_aegis' then 57");
    expect(saveBody).toContain("'black_wyrm_scale'");
    expect(saveBody).toContain("'archwyrm_flame_heart'");
    expect(saveBody).toContain("v_item_id = 'bound_abyss_crystal'");

    // api_craft_item C12 당시 23종 레시피 보존 및 총 43종(C48 세트 단조 +20) 확장 검증
    const sqlRecipes = parseApiCraftRecipesFromSql(sqlText);
    expect(GameData.CRAFT_RECIPES).toHaveLength(43);
    expect(sqlRecipes.size).toBe(23);
    for (const [recipeId, sqlEntry] of sqlRecipes.entries()) {
      const recipe = GameData.CRAFT_RECIPES_BY_ID[recipeId];
      expect(recipe, `Client CRAFT_RECIPES 누락 레시피: ${recipeId}`).toBeDefined();
      expect(sqlEntry.resultItemId).toBe(recipe.resultItemId);
      expect(sqlEntry.resultQty).toBe(recipe.resultQty);
      expect(sqlEntry.croniaCost).toBe(recipe.croniaCost);
    }

    // 신규 5종 아이템 비귀속·비상점·전용 아이콘(폴백 아님) 및 획득처 역추적 검증
    const newItemIds = [
      'black_wyrm_scale',
      'archwyrm_flame_heart',
      'wyrmscale_crest_helm',
      'wyrmscale_plate_armor',
      'archwyrm_heart_aegis'
    ];
    for (const id of newItemIds) {
      const item = GameData.ITEMS[id];
      expect(item).toBeDefined();
      expect(item.bound).toBe(false);
      expect(item.shopCategory).toBeUndefined();
      const icon = getUiIcon(item.sprite);
      expect(icon.isFallback, `${id} 아이콘 폴백 불가`).toBe(false);
    }

    const sourceCtx = {
      monsters: GameData.MONSTERS,
      dropTables: GameData.DROP_TABLES,
      maps: GameData.MAPS,
      items: GameData.ITEMS,
      shopCatalog: GameData.SHOP_CATALOG,
      craftRecipes: GameData.CRAFT_RECIPES
    };
    const scaleSrc = resolveItemSources('black_wyrm_scale', sourceCtx);
    expect(scaleSrc.drops.map((d) => d.monsterId)).toEqual(
      expect.arrayContaining(['canyon_ember_wing', 'black_scale_overlord', 'ashen_archwyrm_velkor'])
    );
    const heartSrc = resolveItemSources('archwyrm_flame_heart', sourceCtx);
    expect(heartSrc.drops.map((d) => d.monsterId)).toEqual(
      expect.arrayContaining(['black_scale_overlord', 'ashen_archwyrm_velkor'])
    );
    const armorSrc = resolveItemSources('wyrmscale_plate_armor', sourceCtx);
    expect(armorSrc.crafts.map((r) => r.recipeId)).toContain('craft_wyrmscale_plate_armor');
  });
});
