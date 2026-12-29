/* ==========================================================================
   companions.js - [Phase C6] 1인 1슬롯 사역마·원소 정령 동행 계약·소환·오라·보조 타격 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 순수 ES Module
   - 해금 판정, 대표 동행 장착/해제, 영혼 결속석 소환 잔여 타이머 차감·만료,
     소환 활성 중에만 적용되는 오라 보정, 주인 타격 적중 합산형 보조 피해량,
     비안전지대 전용 스마트 오토 자동 재소환 판단을 결정론적으로 산출한다.
   ========================================================================== */

export const SOUL_BOND_STONE_ID = 'soul_bond_stone';
export const DEFAULT_COMPANION_SUMMON_SEC = 600;

export const COMPANION_IDS = Object.freeze([
  'ash_wolf_familiar',
  'abyss_bone_sentinel',
  'verdant_wind_spirit',
  'hellfire_ember_spirit'
]);

const DEFAULT_COMPANION_ID_SET = new Set(COMPANION_IDS);

export const COMPANION_CONTRACT_TO_ID = Object.freeze({
  contract_ash_wolf: 'ash_wolf_familiar',
  contract_bone_sentinel: 'abyss_bone_sentinel',
  contract_wind_spirit: 'verdant_wind_spirit',
  contract_ember_spirit: 'hellfire_ember_spirit'
});

export const COMPANION_ID_TO_CONTRACT = Object.freeze({
  ash_wolf_familiar: 'contract_ash_wolf',
  abyss_bone_sentinel: 'contract_bone_sentinel',
  verdant_wind_spirit: 'contract_wind_spirit',
  hellfire_ember_spirit: 'contract_ember_spirit'
});

export const COMPANION_ARCHETYPE_LABELS = Object.freeze({
  familiar: '사역마',
  spirit: '원소 정령'
});

export const COMPANION_ELEMENT_LABELS = Object.freeze({
  physical: '근접 물리',
  dark: '암흑',
  wind: '바람',
  fire: '화염'
});

export const COMPANION_UNLOCK_CODES = Object.freeze({
  OK: 'OK',
  INVALID_CONTRACT: 'INVALID_CONTRACT',
  ALREADY_UNLOCKED: 'ALREADY_UNLOCKED',
  CONTRACT_NOT_OWNED: 'CONTRACT_NOT_OWNED'
});

export const COMPANION_SELECT_CODES = Object.freeze({
  OK: 'OK',
  INVALID_COMPANION: 'INVALID_COMPANION',
  NOT_UNLOCKED: 'NOT_UNLOCKED'
});

export const COMPANION_SUMMON_CODES = Object.freeze({
  OK: 'OK',
  PLAYER_DEAD: 'PLAYER_DEAD',
  NO_ACTIVE_COMPANION: 'NO_ACTIVE_COMPANION',
  COMPANION_NOT_UNLOCKED: 'COMPANION_NOT_UNLOCKED',
  NO_SOUL_BOND_STONE: 'NO_SOUL_BOND_STONE',
  ALREADY_FULL_DURATION: 'ALREADY_FULL_DURATION'
});

export const DEFAULT_COMPANION_SPECS = Object.freeze({
  ash_wolf_familiar: Object.freeze({
    id: 'ash_wolf_familiar',
    name: '잿빛 이리 사역마',
    shortName: '잿빛 이리',
    contractItemId: 'contract_ash_wolf',
    archetype: 'familiar',
    element: 'physical',
    attackStyle: 'melee',
    assistIntervalSec: 2.5,
    assistAtkRatio: 0.15,
    assistFlatPerLevel: 0.45,
    spriteKey: 'companion_ash_wolf',
    aura: Object.freeze({
      moveSpeedBonus: 0.04,
      atkSpeedBonus: 0.03,
      defBonus: 0,
      bossTelegraphReduction: 0,
      mpRegenBonus: 0,
      rangedHitBonus: 0,
      critBonus: 0
    })
  }),
  abyss_bone_sentinel: Object.freeze({
    id: 'abyss_bone_sentinel',
    name: '심연 해골 파수꾼',
    shortName: '해골 파수꾼',
    contractItemId: 'contract_bone_sentinel',
    archetype: 'familiar',
    element: 'dark',
    attackStyle: 'melee',
    assistIntervalSec: 2.8,
    assistAtkRatio: 0.14,
    assistFlatPerLevel: 0.4,
    spriteKey: 'companion_bone_sentinel',
    aura: Object.freeze({
      moveSpeedBonus: 0,
      atkSpeedBonus: 0,
      defBonus: 4,
      bossTelegraphReduction: 0.08,
      mpRegenBonus: 0,
      rangedHitBonus: 0,
      critBonus: 0
    })
  }),
  verdant_wind_spirit: Object.freeze({
    id: 'verdant_wind_spirit',
    name: '신록의 바람 정령',
    shortName: '바람 정령',
    contractItemId: 'contract_wind_spirit',
    archetype: 'spirit',
    element: 'wind',
    attackStyle: 'ranged',
    assistIntervalSec: 2.4,
    assistAtkRatio: 0.14,
    assistFlatPerLevel: 0.45,
    spriteKey: 'companion_wind_spirit',
    aura: Object.freeze({
      moveSpeedBonus: 0,
      atkSpeedBonus: 0,
      defBonus: 0,
      bossTelegraphReduction: 0,
      mpRegenBonus: 2,
      rangedHitBonus: 0.03,
      critBonus: 0
    })
  }),
  hellfire_ember_spirit: Object.freeze({
    id: 'hellfire_ember_spirit',
    name: '업화의 불꽃 정령',
    shortName: '불꽃 정령',
    contractItemId: 'contract_ember_spirit',
    archetype: 'spirit',
    element: 'fire',
    attackStyle: 'ranged',
    assistIntervalSec: 2.6,
    assistAtkRatio: 0.15,
    assistFlatPerLevel: 0.5,
    spriteKey: 'companion_ember_spirit',
    aura: Object.freeze({
      moveSpeedBonus: 0,
      atkSpeedBonus: 0,
      defBonus: 0,
      bossTelegraphReduction: 0,
      mpRegenBonus: 0,
      rangedHitBonus: 0,
      critBonus: 0.03
    })
  })
});

export const ZERO_COMPANION_AURA = Object.freeze({
  active: false,
  companionId: null,
  companionName: null,
  moveSpeedBonus: 0,
  atkSpeedBonus: 0,
  defBonus: 0,
  bossTelegraphReduction: 0,
  mpRegenBonus: 0,
  rangedHitBonus: 0,
  critBonus: 0
});

function resolveCompanionsMap(companionsById = null) {
  if (companionsById && typeof companionsById === 'object' && Object.keys(companionsById).length > 0) {
    return companionsById;
  }
  return DEFAULT_COMPANION_SPECS;
}

export function isValidCompanionId(companionId, companionsById = null) {
  if (typeof companionId !== 'string') return false;
  const clean = companionId.trim();
  if (!clean || !/^[a-z0-9_]+$/.test(clean)) return false;
  if (companionsById && typeof companionsById === 'object' && Object.keys(companionsById).length > 0) {
    return Boolean(companionsById[clean]);
  }
  return DEFAULT_COMPANION_ID_SET.has(clean);
}

export function sanitizeUnlockedCompanions(rawList, companionsById = null) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of rawList) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim();
    if (!clean || seen.has(clean)) continue;
    if (!isValidCompanionId(clean, companionsById)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function isCompanionUnlocked(unlockedList, companionId) {
  if (typeof companionId !== 'string') return false;
  const clean = companionId.trim();
  if (!clean || !Array.isArray(unlockedList)) return false;
  return unlockedList.some((id) => typeof id === 'string' && id.trim() === clean);
}

export function normalizeActiveCompanionId(rawActiveId, unlockedList, companionsById = null) {
  if (rawActiveId === null || rawActiveId === undefined || rawActiveId === '') return null;
  if (typeof rawActiveId !== 'string') return null;
  const clean = rawActiveId.trim();
  if (!clean) return null;
  const cleanUnlocked = sanitizeUnlockedCompanions(unlockedList, companionsById);
  return cleanUnlocked.includes(clean) ? clean : null;
}

export function getPlayerSummonRemainingSec(player) {
  if (!player || typeof player !== 'object') return 0;
  const direct = Number(player.companionSummonRemainingSec);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const buffRem = Number(player.buffs?.companionRemainSec);
  if (Number.isFinite(buffRem) && buffRem > 0) return buffRem;
  return 0;
}

export function resolveActiveSummonedCompanion(player, companionsById = null) {
  if (!player || typeof player !== 'object') return null;
  const map = resolveCompanionsMap(companionsById);
  const unlocked = sanitizeUnlockedCompanions(
    player.unlockedCompanions ?? player.unlocked_companions,
    map
  );
  const activeId = normalizeActiveCompanionId(
    player.activeCompanionId ?? player.active_companion_id,
    unlocked,
    map
  );
  if (!activeId) return null;
  const remainSec = getPlayerSummonRemainingSec(player);
  if (!(remainSec > 0)) return null;
  return map[activeId] || DEFAULT_COMPANION_SPECS[activeId] || null;
}

export function isCompanionSummonActive(player, companionsById = null) {
  return Boolean(resolveActiveSummonedCompanion(player, companionsById));
}

export function resolvePresenceCompanionId(player, companionsById = null) {
  const activeComp = resolveActiveSummonedCompanion(player, companionsById);
  return activeComp ? activeComp.id : null;
}

export function resolveCompanionForContract(
  contractItemId,
  { itemsById = null, companionsById = null } = {}
) {
  if (typeof contractItemId !== 'string') return null;
  const cleanId = contractItemId.trim();
  if (!cleanId) return null;
  const compMap = resolveCompanionsMap(companionsById);
  const item = itemsById && typeof itemsById === 'object' ? itemsById[cleanId] || null : null;

  let companionId = null;
  if (item && item.kind === 'companion_contract' && typeof item.companionId === 'string') {
    companionId = item.companionId.trim();
  } else if (COMPANION_CONTRACT_TO_ID[cleanId]) {
    companionId = COMPANION_CONTRACT_TO_ID[cleanId];
  }
  if (!companionId) return null;
  const companion = compMap[companionId] || DEFAULT_COMPANION_SPECS[companionId] || null;
  if (!companion) return null;
  return {
    contractItemId: cleanId,
    companionId: companion.id,
    companion,
    contractItem: item
  };
}

export function evaluateCompanionContractUnlock({
  contractItemId,
  player = null,
  unlockedCompanions = undefined,
  itemsById = null,
  companionsById = null
} = {}) {
  const resolved = resolveCompanionForContract(contractItemId, { itemsById, companionsById });
  if (!resolved) {
    return {
      allowed: false,
      code: COMPANION_UNLOCK_CODES.INVALID_CONTRACT,
      contractItemId: String(contractItemId || '').trim(),
      companionId: null,
      companionName: null,
      ownedQty: 0,
      unlockedCompanions: sanitizeUnlockedCompanions(
        unlockedCompanions ?? player?.unlockedCompanions ?? player?.unlocked_companions,
        companionsById
      )
    };
  }

  const currentUnlocked = sanitizeUnlockedCompanions(
    unlockedCompanions ?? player?.unlockedCompanions ?? player?.unlocked_companions,
    companionsById
  );

  if (currentUnlocked.includes(resolved.companionId)) {
    return {
      allowed: false,
      code: COMPANION_UNLOCK_CODES.ALREADY_UNLOCKED,
      contractItemId: resolved.contractItemId,
      companionId: resolved.companionId,
      companionName: resolved.companion.name,
      ownedQty: Math.max(0, Math.floor(Number(player?.consumables?.[resolved.contractItemId] || 0))),
      unlockedCompanions: currentUnlocked
    };
  }

  const ownedQty = Math.max(
    0,
    Math.floor(Number(player?.consumables?.[resolved.contractItemId] || 0))
  );
  if (ownedQty < 1) {
    return {
      allowed: false,
      code: COMPANION_UNLOCK_CODES.CONTRACT_NOT_OWNED,
      contractItemId: resolved.contractItemId,
      companionId: resolved.companionId,
      companionName: resolved.companion.name,
      ownedQty,
      unlockedCompanions: currentUnlocked
    };
  }

  return {
    allowed: true,
    code: COMPANION_UNLOCK_CODES.OK,
    contractItemId: resolved.contractItemId,
    companionId: resolved.companionId,
    companionName: resolved.companion.name,
    ownedQty,
    nextUnlockedCompanions: [...currentUnlocked, resolved.companionId],
    unlockedCompanions: currentUnlocked
  };
}

export function evaluateSelectActiveCompanion({
  companionId = null,
  unlockedCompanions = [],
  companionsById = null
} = {}) {
  const cleanUnlocked = sanitizeUnlockedCompanions(unlockedCompanions, companionsById);
  if (companionId === null || companionId === undefined || companionId === '') {
    return {
      allowed: true,
      code: COMPANION_SELECT_CODES.OK,
      activeCompanionId: null,
      unequipped: true
    };
  }
  if (typeof companionId !== 'string' || !isValidCompanionId(companionId, companionsById)) {
    return {
      allowed: false,
      code: COMPANION_SELECT_CODES.INVALID_COMPANION,
      activeCompanionId: null,
      unequipped: false
    };
  }
  const cleanId = companionId.trim();
  if (!cleanUnlocked.includes(cleanId)) {
    return {
      allowed: false,
      code: COMPANION_SELECT_CODES.NOT_UNLOCKED,
      activeCompanionId: null,
      unequipped: false
    };
  }
  return {
    allowed: true,
    code: COMPANION_SELECT_CODES.OK,
    activeCompanionId: cleanId,
    unequipped: false
  };
}

export function evaluateSoulBondSummon({
  player = null,
  companionsById = null,
  itemsById = null,
  allowRefresh = true
} = {}) {
  if (!player || typeof player !== 'object' || (player.hp !== undefined && !(Number(player.hp) > 0))) {
    return {
      canSummon: false,
      code: COMPANION_SUMMON_CODES.PLAYER_DEAD,
      reason: '전투 불능 상태에서는 동행체를 소환할 수 없습니다.',
      stoneItemId: SOUL_BOND_STONE_ID,
      companionId: null,
      companionName: null,
      durationSec: DEFAULT_COMPANION_SUMMON_SEC,
      nextRemainSec: 0
    };
  }

  const compMap = resolveCompanionsMap(companionsById);
  const unlocked = sanitizeUnlockedCompanions(
    player.unlockedCompanions ?? player.unlocked_companions,
    compMap
  );
  const rawActive = player.activeCompanionId ?? player.active_companion_id ?? null;
  if (!rawActive || typeof rawActive !== 'string' || !rawActive.trim()) {
    return {
      canSummon: false,
      code: COMPANION_SUMMON_CODES.NO_ACTIVE_COMPANION,
      reason: '먼저 [동행] 창에서 함께할 대표 동행체를 장착해주세요.',
      stoneItemId: SOUL_BOND_STONE_ID,
      companionId: null,
      companionName: null,
      durationSec: DEFAULT_COMPANION_SUMMON_SEC,
      nextRemainSec: getPlayerSummonRemainingSec(player)
    };
  }

  const cleanActive = rawActive.trim();
  if (!unlocked.includes(cleanActive)) {
    return {
      canSummon: false,
      code: COMPANION_SUMMON_CODES.COMPANION_NOT_UNLOCKED,
      reason: '아직 계약이 해금되지 않은 동행체입니다.',
      stoneItemId: SOUL_BOND_STONE_ID,
      companionId: cleanActive,
      companionName: compMap[cleanActive]?.name || cleanActive,
      durationSec: DEFAULT_COMPANION_SUMMON_SEC,
      nextRemainSec: 0
    };
  }

  const companion = compMap[cleanActive] || DEFAULT_COMPANION_SPECS[cleanActive];
  const stoneTpl = itemsById && typeof itemsById === 'object' ? itemsById[SOUL_BOND_STONE_ID] : null;
  const durationSec = Math.max(
    1,
    Number(stoneTpl?.duration) || DEFAULT_COMPANION_SUMMON_SEC
  );
  const currentRemainSec = getPlayerSummonRemainingSec(player);

  if (!allowRefresh && currentRemainSec > 0) {
    return {
      canSummon: false,
      code: COMPANION_SUMMON_CODES.ALREADY_FULL_DURATION,
      reason: '이미 동행체가 소환 활성 상태입니다.',
      stoneItemId: SOUL_BOND_STONE_ID,
      companionId: companion.id,
      companionName: companion.name,
      durationSec,
      nextRemainSec: currentRemainSec
    };
  }

  if (currentRemainSec >= durationSec - 1) {
    return {
      canSummon: false,
      code: COMPANION_SUMMON_CODES.ALREADY_FULL_DURATION,
      reason: '소환 유지 시간이 이미 최대치입니다.',
      stoneItemId: SOUL_BOND_STONE_ID,
      companionId: companion.id,
      companionName: companion.name,
      durationSec,
      nextRemainSec: currentRemainSec
    };
  }

  const stoneStock = Math.max(
    0,
    Math.floor(Number(player.consumables?.[SOUL_BOND_STONE_ID] || 0))
  );
  if (stoneStock < 1) {
    return {
      canSummon: false,
      code: COMPANION_SUMMON_CODES.NO_SOUL_BOND_STONE,
      reason: '영혼 결속석이 부족합니다. 속삭임 섬 잡화 상인 도라에게서 구매하거나 사냥터에서 획득할 수 있습니다.',
      stoneItemId: SOUL_BOND_STONE_ID,
      companionId: companion.id,
      companionName: companion.name,
      durationSec,
      nextRemainSec: currentRemainSec
    };
  }

  return {
    canSummon: true,
    code: COMPANION_SUMMON_CODES.OK,
    reason: null,
    stoneItemId: SOUL_BOND_STONE_ID,
    stoneStockBefore: stoneStock,
    stoneStockAfter: stoneStock - 1,
    companionId: companion.id,
    companionName: companion.name,
    durationSec,
    nextRemainSec: durationSec
  };
}

export function tickCompanionSummonTimer({
  remainSec = 0,
  dt = 0,
  activeCompanionId = null,
  unlockedCompanions = [],
  companionsById = null
} = {}) {
  const prev = Math.max(0, Number(remainSec) || 0);
  const delta = Math.max(0, Number(dt) || 0);
  const validActive = normalizeActiveCompanionId(
    activeCompanionId,
    unlockedCompanions,
    companionsById
  );

  if (!validActive || prev <= 0) {
    return {
      remainSec: 0,
      expired: prev > 0 && !validActive,
      active: false,
      activeCompanionId: validActive
    };
  }

  const next = Math.max(0, prev - delta);
  return {
    remainSec: next,
    expired: prev > 0 && next === 0,
    active: next > 0,
    activeCompanionId: validActive
  };
}

export function computeCompanionAuraModifiers(player, companionsById = null) {
  const activeComp = resolveActiveSummonedCompanion(player, companionsById);
  if (!activeComp || !activeComp.aura) {
    return ZERO_COMPANION_AURA;
  }
  const aura = activeComp.aura;
  return {
    active: true,
    companionId: activeComp.id,
    companionName: activeComp.name,
    moveSpeedBonus: Math.max(0, Number(aura.moveSpeedBonus) || 0),
    atkSpeedBonus: Math.max(0, Number(aura.atkSpeedBonus) || 0),
    defBonus: Math.max(0, Math.round(Number(aura.defBonus) || 0)),
    bossTelegraphReduction: Math.max(0, Math.min(0.35, Number(aura.bossTelegraphReduction) || 0)),
    mpRegenBonus: Math.max(0, Number(aura.mpRegenBonus) || 0),
    rangedHitBonus: Math.max(0, Number(aura.rangedHitBonus) || 0),
    critBonus: Math.max(0, Number(aura.critBonus) || 0)
  };
}

export function applyCompanionTelegraphReduction(rawDamage, auraOrPlayer, companionsById = null) {
  const base = Math.max(0, Math.round(Number(rawDamage) || 0));
  if (base <= 0) return 0;
  const aura =
    auraOrPlayer && typeof auraOrPlayer === 'object' && typeof auraOrPlayer.bossTelegraphReduction === 'number'
      ? auraOrPlayer
      : computeCompanionAuraModifiers(auraOrPlayer, companionsById);
  if (!aura?.active || !(aura.bossTelegraphReduction > 0)) {
    return base;
  }
  const rate = Math.max(0, Math.min(0.35, Number(aura.bossTelegraphReduction) || 0));
  return Math.max(1, Math.round(base * (1 - rate)));
}

export function computeCompanionAssistDamage({
  companion,
  ownerAtk = 0,
  ownerLevel = 1,
  targetDef = 0
} = {}) {
  if (!companion || typeof companion !== 'object') return 0;
  const atk = Math.max(0, Number(ownerAtk) || 0);
  const lv = Math.max(1, Math.floor(Number(ownerLevel) || 1));
  const def = Math.max(0, Number(targetDef) || 0);
  const ratio = Math.max(0, Math.min(0.35, Number(companion.assistAtkRatio) || 0.14));
  const flatPerLv = Math.max(0, Number(companion.assistFlatPerLevel) || 0);

  const rawPower = Math.max(2, atk * ratio + lv * flatPerLv);
  const floorDmg = Math.max(2, Math.floor(rawPower * 0.35));
  const mitigated = Math.floor(rawPower - def * 0.18);
  return Math.max(floorDmg, mitigated);
}

export function evaluateCompanionAssistStrike({
  player = null,
  companion = null,
  companionsById = null,
  ownerAtk = 0,
  ownerLevel = 1,
  targetDef = 0,
  assistCooldownSec = 0
} = {}) {
  const activeComp = companion || resolveActiveSummonedCompanion(player, companionsById);
  if (!activeComp) {
    return {
      triggered: false,
      damage: 0,
      companionId: null,
      companionName: null,
      element: null,
      attackStyle: null,
      nextCooldownSec: Math.max(0, Number(assistCooldownSec) || 0)
    };
  }

  const cdRem = Math.max(0, Number(assistCooldownSec) || 0);
  if (cdRem > 0) {
    return {
      triggered: false,
      damage: 0,
      companionId: activeComp.id,
      companionName: activeComp.name,
      element: activeComp.element,
      attackStyle: activeComp.attackStyle,
      nextCooldownSec: cdRem
    };
  }

  const intervalSec = Math.max(1.0, Number(activeComp.assistIntervalSec) || 2.5);
  const damage = computeCompanionAssistDamage({
    companion: activeComp,
    ownerAtk,
    ownerLevel,
    targetDef
  });

  return {
    triggered: damage > 0,
    damage,
    companionId: activeComp.id,
    companionName: activeComp.name,
    element: activeComp.element,
    attackStyle: activeComp.attackStyle,
    nextCooldownSec: intervalSec
  };
}

export function evaluateAutoCompanionSummon({
  autoSummonCompanion = true,
  inSafeZone = false,
  hp = 1,
  activeCompanionId = null,
  unlockedCompanions = [],
  summonRemainSec = 0,
  soulBondStoneStock = 0,
  companionsById = null
} = {}) {
  if (!autoSummonCompanion) {
    return { shouldSummon: false, reason: 'TOGGLE_OFF', waitingForStock: false };
  }
  if (inSafeZone) {
    return { shouldSummon: false, reason: 'SAFE_ZONE_BLOCKED', waitingForStock: false };
  }
  if (!(Number(hp) > 0)) {
    return { shouldSummon: false, reason: 'PLAYER_DEAD', waitingForStock: false };
  }
  const validActive = normalizeActiveCompanionId(
    activeCompanionId,
    unlockedCompanions,
    companionsById
  );
  if (!validActive) {
    return { shouldSummon: false, reason: 'NO_ACTIVE_COMPANION', waitingForStock: false };
  }
  if (Number(summonRemainSec) > 0) {
    return { shouldSummon: false, reason: 'SUMMON_ACTIVE', waitingForStock: false };
  }
  const stock = Math.max(0, Math.floor(Number(soulBondStoneStock) || 0));
  if (stock < 1) {
    return { shouldSummon: false, reason: 'OUT_OF_STOCK', waitingForStock: true };
  }
  return {
    shouldSummon: true,
    reason: 'READY',
    waitingForStock: false,
    itemId: SOUL_BOND_STONE_ID,
    companionId: validActive
  };
}
