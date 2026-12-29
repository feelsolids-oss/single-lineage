#!/usr/bin/env node
/* ==========================================================================
   validate-content.mjs - 발트라 연대기 콘텐츠 JSON 정적 검증 CLI (CI 게이트 공용)
   - data/*.json 5종의 파일 존재, JSON 문법, 스키마, 중복 ID, 교차참조, 포탈 경계 일괄 검증
   - 에러 1건이라도 발견 시 상세 위치 출력 후 종료 코드 1(exit 1)로 즉시 차단
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  VALID_MONSTER_TAGS,
  validateItemsDoc,
  validateClassesDoc,
  validateDropsDoc,
  validateMonstersDoc,
  validateMapsDoc,
  validateTalentsDoc
} from '../src/data/schema.js';
import { createContentRegistry } from '../src/data/registry.js';
import { auditAtlasManifestStatic, ATLAS_MANIFEST } from '../src/gfx/atlasManifest.js';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), '..');
const DEFAULT_DATA_DIR = path.join(REPO_ROOT, 'data');

const DOMAIN_SPECS = Object.freeze([
  { domain: 'items', fileName: 'items.json', validator: validateItemsDoc },
  { domain: 'classes', fileName: 'classes.json', validator: validateClassesDoc },
  { domain: 'drops', fileName: 'drops.json', validator: validateDropsDoc },
  { domain: 'monsters', fileName: 'monsters.json', validator: validateMonstersDoc },
  { domain: 'maps', fileName: 'maps.json', validator: validateMapsDoc },
  { domain: 'talents', fileName: 'talents.json', validator: validateTalentsDoc }
]);

export function validateContentDir(dataDir = DEFAULT_DATA_DIR) {
  const targetDir = path.resolve(dataDir);
  const allErrors = [];
  const validatedByDomain = {};

  // 1. 파일 존재·JSON 문법 파싱 및 2. 도메인별 스키마 검증
  for (const spec of DOMAIN_SPECS) {
    const fileLabel = `data/${spec.fileName}`;
    const absPath = path.join(targetDir, spec.fileName);

    if (!fs.existsSync(absPath)) {
      allErrors.push({
        category: 'file',
        file: fileLabel,
        id: '$file',
        field: '$missing',
        message: `Required content file not found: ${absPath}`
      });
      continue;
    }

    let parsedDoc;
    try {
      const raw = fs.readFileSync(absPath, 'utf8');
      parsedDoc = JSON.parse(raw);
    } catch (err) {
      allErrors.push({
        category: 'file',
        file: fileLabel,
        id: '$file',
        field: '$syntax',
        message: err.message
      });
      continue;
    }

    const res = spec.validator(parsedDoc, {
      file: fileLabel,
      logger: null,
      strict: true,
      requireEnhanceRules: spec.domain === 'items',
      requireCraftRecipes: spec.domain === 'items',
      requireCompanions: spec.domain === 'items',
      requireLevelGrowthRules: spec.domain === 'classes'
    });

    for (const err of res.errors) {
      allErrors.push({
        category: 'schema',
        file: err.file,
        id: err.id,
        field: err.field,
        message: err.message
      });
    }

    const validCount = Array.isArray(res.valid)
      ? res.valid.length
      : Object.keys(res.valid || {}).length;

    if (validCount === 0) {
      allErrors.push({
        category: 'empty',
        file: fileLabel,
        id: '$domain',
        field: spec.domain,
        message: `Domain "${spec.domain}" contains 0 valid entries.`
      });
    }

    validatedByDomain[spec.domain] = res.valid;
    if (spec.domain === 'items') {
      validatedByDomain.craftRecipes = Array.isArray(res.craftRecipes) ? res.craftRecipes : [];
      validatedByDomain.companions = Array.isArray(res.companions) ? res.companions : [];
    }
  }

  // 3. 레지스트리 적재, 중복 ID 및 도메인 간 교차 참조 무결성 검사
  const registry = createContentRegistry({ logger: null });
  for (const spec of DOMAIN_SPECS) {
    if (validatedByDomain[spec.domain] !== undefined) {
      registry.registerAll(spec.domain, validatedByDomain[spec.domain]);
    }
  }
  if (Array.isArray(validatedByDomain.companions) && validatedByDomain.companions.length > 0) {
    registry.registerCompanions(validatedByDomain.companions);
  }

  for (const dup of registry.getDuplicateErrors()) {
    allErrors.push({
      category: 'duplicate',
      file: `data/${dup.domain}.json`,
      id: dup.id,
      field: 'id',
      message: dup.message
    });
  }

  const crossRef = registry.validateCrossReferences();
  for (const xr of crossRef.errors) {
    allErrors.push({
      category: 'crossRef',
      file: `data/${xr.domain}.json`,
      id: xr.id,
      field: xr.field,
      message: xr.message
    });
  }

  // 4. 맵 포탈 출발·도착 좌표 경계 및 자기 루프 추가 검사
  for (const mapDef of registry.getAll('maps')) {
    const portals = Array.isArray(mapDef.portals) ? mapDef.portals : [];
    portals.forEach((p, idx) => {
      if (p.x < 0 || p.x >= mapDef.width || p.y < 0 || p.y >= mapDef.height) {
        allErrors.push({
          category: 'portal',
          file: 'data/maps.json',
          id: mapDef.id,
          field: `portals[${idx}].x/y`,
          message: `Portal origin (${p.x}, ${p.y}) is outside map "${mapDef.id}" bounds (${mapDef.width}x${mapDef.height}).`
        });
      }

      const targetMap = registry.get('maps', p.toMap);
      if (targetMap) {
        if (
          p.toX < 0 ||
          p.toX >= targetMap.width ||
          p.toY < 0 ||
          p.toY >= targetMap.height
        ) {
          allErrors.push({
            category: 'portal',
            file: 'data/maps.json',
            id: mapDef.id,
            field: `portals[${idx}].toX/toY`,
            message: `Portal destination (${p.toX}, ${p.toY}) is outside target map "${targetMap.id}" bounds (${targetMap.width}x${targetMap.height}).`
          });
        }

        if (
          p.toMap === mapDef.id &&
          Math.hypot(p.toX - p.x, p.toY - p.y) < 1.5
        ) {
          allErrors.push({
            category: 'portal',
            file: 'data/maps.json',
            id: mapDef.id,
            field: `portals[${idx}].toMap`,
            message: `Portal in "${mapDef.id}" points back within 1.5 tiles of itself (${p.toX}, ${p.toY}), causing an infinite loop.`
          });
        }
      }
    });
  }

  // 5. Phase C3: 몬스터 종족·원소 표준 태그 및 아이템/스킬 vsTags 무결성 정적 검증
  const validTagSet = new Set(VALID_MONSTER_TAGS);
  let taggedMonsters = 0;
  for (const mob of registry.getAll('monsters')) {
    const tags = Array.isArray(mob.tags) ? mob.tags : [];
    if (tags.length > 0) taggedMonsters += 1;
    for (const tag of tags) {
      if (!validTagSet.has(tag)) {
        allErrors.push({
          category: 'tags',
          file: 'data/monsters.json',
          id: mob.id,
          field: 'tags',
          message: `Unknown monster tag "${tag}". Allowed: [${VALID_MONSTER_TAGS.join(', ')}].`
        });
      }
    }
  }
  let vsTagItems = 0;
  for (const item of registry.getAll('items')) {
    if (item.vsTags && typeof item.vsTags === 'object') {
      vsTagItems += 1;
      for (const [tag, bonus] of Object.entries(item.vsTags)) {
        if (!validTagSet.has(tag) || typeof bonus !== 'number' || !(bonus > 0 && bonus <= 1)) {
          allErrors.push({
            category: 'vsTags',
            file: 'data/items.json',
            id: item.id,
            field: `vsTags.${tag}`,
            message: `Invalid item vsTags entry (${tag}: ${JSON.stringify(bonus)}).`
          });
        }
      }
    }
  }

  // P11-3: 아틀라스 매니페스트 정적 검증 (12조합 키·4액션·타일 유효성·경로 규칙)
  const atlasAudit = auditAtlasManifestStatic();
  for (const msg of atlasAudit.errors) {
    allErrors.push({ file: 'src/gfx/atlasManifest.js', id: 'atlas', field: 'manifest', message: msg });
  }

  const counts = {
    atlasSheets: Object.keys(ATLAS_MANIFEST.sheets).length,
    items: registry.count('items'),
    craftRecipes: Array.isArray(validatedByDomain.craftRecipes)
      ? validatedByDomain.craftRecipes.length
      : 0,
    companions: registry.getAllCompanions().length,
    classes: registry.count('classes'),
    drops: registry.count('drops'),
    monsters: registry.count('monsters'),
    maps: registry.count('maps'),
    talents: registry.count('talents'),
    taggedMonsters,
    vsTagItems
  };

  return {
    ok: allErrors.length === 0,
    counts,
    errors: allErrors
  };
}

function runCli() {
  const args = process.argv.slice(2);
  const dirFlagIdx = args.indexOf('--dir');
  const targetDir =
    dirFlagIdx !== -1 && args[dirFlagIdx + 1]
      ? path.resolve(args[dirFlagIdx + 1])
      : DEFAULT_DATA_DIR;

  const res = validateContentDir(targetDir);
  if (res.ok) {
    console.log(
      `PASSED: Validated content JSON (items=${res.counts.items}, companions=${res.counts.companions}, classes=${res.counts.classes}, drops=${res.counts.drops}, monsters=${res.counts.monsters}, maps=${res.counts.maps}, talents=${res.counts.talents}, atlasSheets=${res.counts.atlasSheets}, errors=0)`
    );
    process.exit(0);
  }

  for (const err of res.errors) {
    console.log(`[FAIL] ${err.file} (id=${err.id}, field=${err.field}): ${err.message}`);
  }
  console.log(`FAILED: ${res.errors.length} content validation error(s) found.`);
  process.exit(1);
}

if (path.resolve(process.argv[1] || '') === SELF_PATH) {
  runCli();
}
