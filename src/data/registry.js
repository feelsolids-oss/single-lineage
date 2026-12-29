/* ==========================================================================
   registry.js - 발트라 연대기 중앙 콘텐츠 레지스트리
   - 5대 도메인(items, classes, drops, monsters, maps) 등록·조회 및 중복 ID 차단
   - 도메인 간 참조 무결성 검사(validateCrossReferences) 제공 (순수 ES Module)
   ========================================================================== */

export const CONTENT_DOMAINS = Object.freeze([
  'items',
  'classes',
  'drops',
  'monsters',
  'maps',
  'talents'
]);

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function createContentRegistry({ logger = console.warn } = {}) {
  const emit = typeof logger === 'function' ? logger : null;
  const buckets = new Map(CONTENT_DOMAINS.map((domain) => [domain, new Map()]));
  const companionsBucket = new Map();
  const duplicateErrors = [];

  function registerCompanion(comp) {
    const id = comp?.id;
    if (!isNonEmptyString(id)) {
      if (emit) {
        emit('[ContentRegistry] Missing or empty id in companions metadata.');
      }
      return false;
    }
    if (companionsBucket.has(id)) {
      const message = `Duplicate id "${id}" in domain "companions"`;
      duplicateErrors.push({ domain: 'items', id, message });
      if (emit) {
        emit(`[ContentRegistry] ${message}`);
      }
      return false;
    }
    companionsBucket.set(id, comp);
    return true;
  }

  function registerCompanions(entries) {
    let registeredCount = 0;
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (registerCompanion(entry)) registeredCount += 1;
      }
    }
    return registeredCount;
  }

  function getCompanion(id) {
    return companionsBucket.has(id) ? companionsBucket.get(id) : null;
  }

  function getAllCompanions() {
    return Array.from(companionsBucket.values());
  }

  function register(domain, id, value) {
    if (!buckets.has(domain)) {
      if (emit) {
        emit(`[ContentRegistry] Unknown domain "${String(domain)}".`);
      }
      return false;
    }

    if (!isNonEmptyString(id)) {
      if (emit) {
        emit(`[ContentRegistry] Missing or empty id in domain "${domain}".`);
      }
      return false;
    }

    const bucket = buckets.get(domain);
    if (bucket.has(id)) {
      const message = `Duplicate id "${id}" in domain "${domain}"`;
      duplicateErrors.push({ domain, id, message });
      if (emit) {
        emit(`[ContentRegistry] ${message}`);
      }
      return false;
    }

    bucket.set(id, value);
    return true;
  }

  function registerAll(domain, entries, idKey = 'id') {
    let registeredCount = 0;
    const beforeDuplicates = duplicateErrors.length;

    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (register(domain, entry?.[idKey], entry)) {
          registeredCount += 1;
        }
      }
    } else if (entries !== null && typeof entries === 'object') {
      for (const [key, val] of Object.entries(entries)) {
        if (register(domain, key, val)) {
          registeredCount += 1;
        }
      }
    }

    return {
      registeredCount,
      duplicateCount: duplicateErrors.length - beforeDuplicates
    };
  }

  function get(domain, id) {
    const bucket = buckets.get(domain);
    if (!bucket || !bucket.has(id)) return null;
    return bucket.get(id);
  }

  function has(domain, id) {
    const bucket = buckets.get(domain);
    return bucket ? bucket.has(id) : false;
  }

  function getAll(domain) {
    const bucket = buckets.get(domain);
    return bucket ? Array.from(bucket.values()) : [];
  }

  function getMap(domain) {
    const bucket = buckets.get(domain);
    return bucket ? Object.fromEntries(bucket.entries()) : {};
  }

  function count(domain) {
    const bucket = buckets.get(domain);
    return bucket ? bucket.size : 0;
  }

  function getDuplicateErrors() {
    return [...duplicateErrors];
  }

  function clear() {
    for (const bucket of buckets.values()) {
      bucket.clear();
    }
    companionsBucket.clear();
    duplicateErrors.length = 0;
  }

  function validateCrossReferences() {
    const errors = [];
    const itemsLoaded = count('items') > 0;
    const mapsLoaded = count('maps') > 0;
    const classesLoaded = count('classes') > 0;
    const talentsLoaded = count('talents') > 0;

    const pushRefError = (domain, id, field, refDomain, refId, message) => {
      errors.push({ domain, id, field, refDomain, refId, message });
    };

    // 1. classes -> starterEquip[] in items & tome skills <-> skill_tome items
    if (itemsLoaded) {
      for (const [classId, cls] of buckets.get('classes').entries()) {
        if (Array.isArray(cls?.starterEquip)) {
          cls.starterEquip.forEach((itemId, idx) => {
            if (!has('items', itemId)) {
              pushRefError(
                'classes',
                classId,
                `starterEquip[${idx}]`,
                'items',
                String(itemId ?? ''),
                `Class "${classId}" starterEquip[${idx}] references missing item "${String(itemId ?? '')}".`
              );
            }
          });
        }

        if (Array.isArray(cls?.skillTree)) {
          cls.skillTree.forEach((sk, sIdx) => {
            if (sk?.unlockType !== 'tome') return;
            const tomeId = String(sk?.requiredTomeId ?? '');
            const tomeItem = get('items', tomeId);
            if (!tomeItem) {
              pushRefError(
                'classes',
                classId,
                `skillTree[${sIdx}].requiredTomeId`,
                'items',
                tomeId,
                `Class "${classId}" skill "${sk?.id}" references missing requiredTomeId "${tomeId}".`
              );
              return;
            }
            if (tomeItem.kind !== 'skill_tome') {
              pushRefError(
                'classes',
                classId,
                `skillTree[${sIdx}].requiredTomeId`,
                'items',
                tomeId,
                `Item "${tomeId}" referenced by skill "${sk?.id}" must have kind="skill_tome".`
              );
            }
            if (tomeItem.skillId !== sk.id || tomeItem.requiredClass !== classId) {
              pushRefError(
                'classes',
                classId,
                `skillTree[${sIdx}].requiredTomeId`,
                'items',
                tomeId,
                `Skill tome "${tomeId}" (class="${tomeItem.requiredClass}", skillId="${tomeItem.skillId}") does not match (${classId}, ${sk.id}).`
              );
            }
            if (Number(tomeItem.requiredLevel) !== Number(sk.unlockLevel)) {
              pushRefError(
                'classes',
                classId,
                `skillTree[${sIdx}].unlockLevel`,
                'items',
                tomeId,
                `Skill tome "${tomeId}" requiredLevel (${tomeItem.requiredLevel}) must match skill "${sk.id}" unlockLevel (${sk.unlockLevel}).`
              );
            }
          });
        }
      }

      if (classesLoaded) {
        for (const [itemId, item] of buckets.get('items').entries()) {
          if (item?.kind !== 'skill_tome') continue;
          const targetCls = get('classes', item.requiredClass);
          if (!targetCls) {
            pushRefError(
              'items',
              itemId,
              'requiredClass',
              'classes',
              String(item.requiredClass ?? ''),
              `Skill tome "${itemId}" references missing requiredClass "${String(item.requiredClass ?? '')}".`
            );
            continue;
          }
          const matchedSkill = Array.isArray(targetCls.skillTree)
            ? targetCls.skillTree.find((sk) => sk?.id === item.skillId)
            : null;
          if (!matchedSkill || matchedSkill.unlockType !== 'tome' || matchedSkill.requiredTomeId !== itemId) {
            pushRefError(
              'items',
              itemId,
              'skillId',
              'classes',
              item.requiredClass,
              `Skill tome "${itemId}" does not match a tome-unlocked skill "${item.skillId}" in class "${item.requiredClass}".`
            );
          }
        }
      }
    }

    // 2. drops -> entries[].itemId === 'cur' or exists in items
    if (itemsLoaded) {
      for (const [tableId, entries] of buckets.get('drops').entries()) {
        if (!Array.isArray(entries)) continue;
        entries.forEach((entry, idx) => {
          const itemId = entry?.itemId;
          if (itemId !== 'cur' && !has('items', itemId)) {
            pushRefError(
              'drops',
              tableId,
              `[${idx}].itemId`,
              'items',
              String(itemId ?? ''),
              `Drop table "${tableId}" entry[${idx}] references missing item "${String(itemId ?? '')}".`
            );
          }
        });
      }
    }

    // 3. monsters -> dropTable in drops, summonMonsterId (when specified) in monsters
    for (const [mobId, mob] of buckets.get('monsters').entries()) {
      const dropTableId = mob?.dropTable;
      if (!has('drops', dropTableId)) {
        pushRefError(
          'monsters',
          mobId,
          'dropTable',
          'drops',
          String(dropTableId ?? ''),
          `Monster "${mobId}" references missing dropTable "${String(dropTableId ?? '')}".`
        );
      }

      if (
        mob?.summonMonsterId !== undefined &&
        mob?.summonMonsterId !== null &&
        mob?.summonMonsterId !== ''
      ) {
        if (!has('monsters', mob.summonMonsterId)) {
          pushRefError(
            'monsters',
            mobId,
            'summonMonsterId',
            'monsters',
            String(mob.summonMonsterId),
            `Monster "${mobId}" references missing summonMonsterId "${String(mob.summonMonsterId)}".`
          );
        }
      }
    }

    // 4. maps -> spawns[].monsterId in monsters, portals[].toMap in maps (only when maps loaded)
    if (mapsLoaded) {
      for (const [mapId, mapDef] of buckets.get('maps').entries()) {
        if (Array.isArray(mapDef?.spawns)) {
          mapDef.spawns.forEach((sp, idx) => {
            if (!has('monsters', sp?.monsterId)) {
              pushRefError(
                'maps',
                mapId,
                `spawns[${idx}].monsterId`,
                'monsters',
                String(sp?.monsterId ?? ''),
                `Map "${mapId}" spawns[${idx}] references missing monster "${String(sp?.monsterId ?? '')}".`
              );
            }
          });
        }

        if (
          count('monsters') > 0 &&
          mapDef?.bossMonsterId !== undefined &&
          mapDef?.bossMonsterId !== null &&
          mapDef?.bossMonsterId !== '' &&
          !has('monsters', mapDef.bossMonsterId)
        ) {
          pushRefError(
            'maps',
            mapId,
            'bossMonsterId',
            'monsters',
            String(mapDef.bossMonsterId),
            `Map "${mapId}" bossMonsterId references missing monster "${String(mapDef.bossMonsterId)}".`
          );
        }

        if (Array.isArray(mapDef?.portals)) {
          mapDef.portals.forEach((pt, idx) => {
            if (!has('maps', pt?.toMap)) {
              pushRefError(
                'maps',
                mapId,
                `portals[${idx}].toMap`,
                'maps',
                String(pt?.toMap ?? ''),
                `Map "${mapId}" portals[${idx}] references missing target map "${String(pt?.toMap ?? '')}".`
              );
            }
          });
        }
      }
    }

    // 5. talents <-> classes 교차 참조 (양쪽 도메인이 모두 로드된 경우에만 수행)
    if (talentsLoaded && classesLoaded) {
      for (const [treeClassId] of buckets.get('talents').entries()) {
        if (!has('classes', treeClassId)) {
          pushRefError(
            'talents',
            treeClassId,
            'classId',
            'classes',
            treeClassId,
            `Talent tree references unknown classId "${treeClassId}".`
          );
        }
      }
      for (const [classId] of buckets.get('classes').entries()) {
        if (!has('talents', classId)) {
          pushRefError(
            'classes',
            classId,
            'talentTree',
            'talents',
            classId,
            `Playable class "${classId}" is missing a talent tree in talents.json.`
          );
        }
      }
    }

    // 6. 동행 계약석(companion_contract) <-> 동행체(companions) 양방향 교차 참조
    if (itemsLoaded && companionsBucket.size > 0) {
      for (const [compId, comp] of companionsBucket.entries()) {
        const contractId = String(comp?.contractItemId ?? '');
        const contractItem = get('items', contractId);
        if (!contractItem) {
          pushRefError(
            'items',
            compId,
            'contractItemId',
            'items',
            contractId,
            `Companion "${compId}" references missing contractItemId "${contractId}".`
          );
          continue;
        }
        if (contractItem.kind !== 'companion_contract') {
          pushRefError(
            'items',
            compId,
            'contractItemId',
            'items',
            contractId,
            `Contract item "${contractId}" referenced by companion "${compId}" must have kind="companion_contract".`
          );
        }
        if (contractItem.companionId !== compId) {
          pushRefError(
            'items',
            compId,
            'contractItemId',
            'items',
            contractId,
            `Contract item "${contractId}" companionId ("${contractItem.companionId}") does not match companion "${compId}".`
          );
        }
      }

      for (const [itemId, item] of buckets.get('items').entries()) {
        if (item?.kind !== 'companion_contract') continue;
        const targetCompId = String(item?.companionId ?? '');
        const targetComp = getCompanion(targetCompId);
        if (!targetComp) {
          pushRefError(
            'items',
            itemId,
            'companionId',
            'items',
            targetCompId,
            `Companion contract "${itemId}" references missing companionId "${targetCompId}".`
          );
        } else if (targetComp.contractItemId !== itemId) {
          pushRefError(
            'items',
            itemId,
            'companionId',
            'items',
            targetCompId,
            `Companion contract "${itemId}" points to companion "${targetCompId}" whose contractItemId is "${targetComp.contractItemId}".`
          );
        }
      }
    }

    return {
      ok: errors.length === 0,
      errors
    };
  }

  return {
    register,
    registerAll,
    registerCompanion,
    registerCompanions,
    getCompanion,
    getAllCompanions,
    get,
    has,
    getAll,
    getMap,
    count,
    getDuplicateErrors,
    clear,
    validateCrossReferences
  };
}

export const ContentRegistry = createContentRegistry();
