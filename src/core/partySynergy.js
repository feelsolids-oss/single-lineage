/* ==========================================================================
   partySynergy.js - 발트라 연대기 이종 직업 파티 시너지·탱커 기여도 하한·파티 경험치 정산 SSOT 모듈 (G3-1 / G3-2)
   - DOM / Canvas / 네트워크 의존 0건 (순수 ES Module)
   - 클라이언트 전투 예측(combat.js), 로컬 정산(social.js), 시뮬레이터(sim-balance.mjs, sim-load-20p.mjs)가 동일 수식 공유
   - 4클래스 SSOT 식별자: knight(기사) / elf(요정) / wizard(마법사) / dark(암살자)
   ========================================================================== */

import { MAX_LEVEL, calcExpNeeded } from './levelCurve.js';

export const PARTY_SYNERGY_CLASS_IDS = Object.freeze(['knight', 'elf', 'wizard', 'dark']);

// 시너지는 유효(활성) 파티원이 2명 이상일 때만 발동한다. (1명 = 솔로와 동일하게 버프 없음)
export const PARTY_SYNERGY_MIN_ACTIVE_MEMBERS = 2;

// 유효 파티 공유 반경(타일). 같은 채널(맵) 안에서 이 거리 이내의 접속 파티원만 활성으로 집계한다.
export const PARTY_SYNERGY_SHARE_RADIUS_TILES = 20;

// 고유 직업 1종 추가당 공격력 +3% (1종 +0% / 2종 +3% / 3종 +6% / 4종 +9%)
export const PARTY_UNIQUE_CLASS_ATK_BONUS_PER_EXTRA = 0.03;
export const PARTY_UNIQUE_CLASS_ATK_BONUS_MAX = 0.09;

export const PARTY_CLASS_SYNERGY_EFFECTS = Object.freeze({
  knight: Object.freeze({
    id: 'knight_bulwark',
    label: '기사',
    chip: '기사 피해-8%',
    desc: '받는 피해 -8%',
    damageTakenReduction: 0.08
  }),
  elf: Object.freeze({
    id: 'elf_tailwind',
    label: '요정',
    chip: '요정 공속+6%',
    desc: '공격 속도 +6%',
    atkSpeedBonus: 0.06
  }),
  wizard: Object.freeze({
    id: 'wizard_arcane_surge',
    label: '마법사',
    chip: '마법사 광역+10%',
    desc: '광역(AoE) 피해 +10%',
    aoeDamageBonus: 0.1
  }),
  dark: Object.freeze({
    id: 'dark_lethal_focus',
    label: '암살자',
    chip: '암살자 치명+10%',
    desc: '치명타 확률 +10%p',
    critChanceBonus: 0.1
  })
});

// ---- 탱커 기여도 하한(Minimum Contribution Floor) ----
export const PARTY_TANK_CLASS_ID = 'knight';
// 교전에 유효 참여한 탱커의 최소 기여 지분(정규화 총합 대비). 파티 균등 몫(1/n)을 넘지 않도록 min(…, 1/n) 적용.
export const TANK_CONTRIBUTION_FLOOR_RATIO = 0.22;
// 기여도 3축 가중치: 딜량 / 피격 흡수량 / 어그로(도발) 유지량
export const PARTY_CONTRIBUTION_WEIGHTS = Object.freeze({
  dealt: 0.6,
  taken: 0.25,
  aggro: 0.15
});

// ---- 활성 파티 인원수별 총 경험치 배율 (G3-2: 1인 100% / 2인 130% / 3인 155% / 4인 180%) ----
export const PARTY_EXP_BONUS_PCT_BY_ACTIVE_COUNT = Object.freeze({
  1: 100,
  2: 130,
  3: 155,
  4: 180
});

export const PARTY_EXP_MULTIPLIER_BY_ACTIVE_COUNT = Object.freeze({
  1: 1.0,
  2: 1.3,
  3: 1.55,
  4: 1.8
});

export const MIN_PARTY_EXP_BONUS_PCT = 100;
export const MAX_PARTY_EXP_BONUS_PCT = 180;
export const MAX_PARTY_ACTIVE_MEMBERS = 4;
export const SINGLE_PARTY_BATCH_EXP_CAP = 100000;

function round4(v) {
  return Math.round(Number(v) * 1e4) / 1e4;
}

function round6(v) {
  return Math.round(Number(v) * 1e6) / 1e6;
}

function finiteOr(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizePartyClassId(raw) {
  const id = String(raw ?? '').trim().toLowerCase();
  return PARTY_SYNERGY_CLASS_IDS.includes(id) ? id : null;
}

export function calcUniqueClassAtkBonus(uniqueClassCount) {
  const n = Math.max(0, Math.min(PARTY_SYNERGY_CLASS_IDS.length, Math.floor(finiteOr(uniqueClassCount, 0))));
  if (n <= 1) return 0;
  return round4(
    Math.min(PARTY_UNIQUE_CLASS_ATK_BONUS_MAX, (n - 1) * PARTY_UNIQUE_CLASS_ATK_BONUS_PER_EXTRA)
  );
}

function buildEmptySynergy(activeMemberCount = 0, activeMemberIds = [], excluded = []) {
  return Object.freeze({
    active: false,
    activeMemberCount,
    activeMemberIds: Object.freeze([...activeMemberIds]),
    excluded: Object.freeze([...excluded]),
    uniqueClassCount: 0,
    uniqueClassIds: Object.freeze([]),
    atkBonus: 0,
    atkMult: 1,
    effects: Object.freeze({ knight: false, elf: false, wizard: false, dark: false }),
    damageTakenReduction: 0,
    damageTakenMult: 1,
    atkSpeedBonus: 0,
    aoeDamageBonus: 0,
    aoeDamageMult: 1,
    critChanceBonus: 0,
    signature: 'none',
    summaryText: '파티 시너지 없음'
  });
}

export const EMPTY_PARTY_SYNERGY = buildEmptySynergy();

/**
 * 활성 파티원 직업 목록(멤버 1명당 1개 classId)으로 시너지를 산출하는 순수 수식.
 * - 이종 직업 보너스: 고유 직업 수에 따라 공격력 +0% / +3% / +6% / +9%
 * - 직업 고유 효과: 해당 직업이 1명 이상이면 전원에게 1회만 적용(동일 직업 중복 편성은 미중첩)
 */
export function calcPartySynergy(activeClassIds, opts = {}) {
  const minActive = Math.max(
    2,
    Math.floor(finiteOr(opts.minActiveMembers, PARTY_SYNERGY_MIN_ACTIVE_MEMBERS))
  );
  const ids = (Array.isArray(activeClassIds) ? activeClassIds : [])
    .map(normalizePartyClassId)
    .filter(Boolean);

  const activeMemberIds = Array.isArray(opts.activeMemberIds) ? opts.activeMemberIds : [];
  const excluded = Array.isArray(opts.excluded) ? opts.excluded : [];

  if (ids.length < minActive) {
    return buildEmptySynergy(ids.length, activeMemberIds, excluded);
  }

  const uniqueClassIds = PARTY_SYNERGY_CLASS_IDS.filter((cid) => ids.includes(cid));
  const atkBonus = calcUniqueClassAtkBonus(uniqueClassIds.length);
  const effects = {
    knight: uniqueClassIds.includes('knight'),
    elf: uniqueClassIds.includes('elf'),
    wizard: uniqueClassIds.includes('wizard'),
    dark: uniqueClassIds.includes('dark')
  };

  const damageTakenReduction = effects.knight
    ? PARTY_CLASS_SYNERGY_EFFECTS.knight.damageTakenReduction
    : 0;
  const atkSpeedBonus = effects.elf ? PARTY_CLASS_SYNERGY_EFFECTS.elf.atkSpeedBonus : 0;
  const aoeDamageBonus = effects.wizard ? PARTY_CLASS_SYNERGY_EFFECTS.wizard.aoeDamageBonus : 0;
  const critChanceBonus = effects.dark ? PARTY_CLASS_SYNERGY_EFFECTS.dark.critChanceBonus : 0;

  const synergy = {
    active: true,
    activeMemberCount: ids.length,
    activeMemberIds: Object.freeze([...activeMemberIds]),
    excluded: Object.freeze([...excluded]),
    uniqueClassCount: uniqueClassIds.length,
    uniqueClassIds: Object.freeze([...uniqueClassIds]),
    atkBonus,
    atkMult: round4(1 + atkBonus),
    effects: Object.freeze(effects),
    damageTakenReduction,
    damageTakenMult: round4(1 - damageTakenReduction),
    atkSpeedBonus,
    aoeDamageBonus,
    aoeDamageMult: round4(1 + aoeDamageBonus),
    critChanceBonus,
    signature: `${uniqueClassIds.join(',')}|${ids.length}`,
    summaryText: ''
  };
  synergy.summaryText = formatPartySynergySummary(synergy).line;
  return Object.freeze(synergy);
}

/**
 * 접속·맵(채널)·공유 반경 조건을 만족하는 활성 파티원만 집계해 시너지를 산출한다.
 * - self: { characterId, classId, mapId, x, y }
 * - partyMembers: 서버 파티 멤버 행 [{ character_id, class_id, status }]
 * - presenceList: 현재 접속자 목록 [{ character_id, classId, map, x, y }]
 */
export function resolvePartySynergy({
  self = null,
  partyMembers = [],
  presenceList = [],
  radiusTiles = PARTY_SYNERGY_SHARE_RADIUS_TILES
} = {}) {
  if (!self || !Array.isArray(partyMembers)) return EMPTY_PARTY_SYNERGY;
  const selfId = String(self.characterId ?? self.character_id ?? '').trim();
  const joined = partyMembers.filter(
    (m) => m && (m.status === undefined || m.status === null || m.status === 'joined')
  );
  if (joined.length < PARTY_SYNERGY_MIN_ACTIVE_MEMBERS) return EMPTY_PARTY_SYNERGY;

  const presenceById = new Map();
  for (const p of Array.isArray(presenceList) ? presenceList : []) {
    const cid = String(p?.character_id ?? p?.id ?? '').trim();
    if (cid) presenceById.set(cid, p);
  }

  const radius = Math.max(1, finiteOr(radiusTiles, PARTY_SYNERGY_SHARE_RADIUS_TILES));
  const selfMap = String(self.mapId ?? self.map ?? '').trim();
  const selfX = Number(self.x);
  const selfY = Number(self.y);

  const activeIds = [];
  const activeClasses = [];
  const excluded = [];
  const seen = new Set();

  if (selfId) {
    activeIds.push(selfId);
    activeClasses.push(self.classId);
    seen.add(selfId);
  }

  for (const row of joined) {
    const cid = String(row.character_id ?? row.characterId ?? row.id ?? '').trim();
    if (!cid || seen.has(cid)) continue;
    seen.add(cid);

    const pres = presenceById.get(cid);
    if (!pres) {
      excluded.push({ characterId: cid, reason: 'OFFLINE' });
      continue;
    }
    const presMap = String(pres.map ?? pres.mapId ?? '').trim();
    if (selfMap && presMap !== selfMap) {
      excluded.push({ characterId: cid, reason: 'MAP_MISMATCH' });
      continue;
    }
    const px = Number(pres.x);
    const py = Number(pres.y);
    if (
      Number.isFinite(selfX) &&
      Number.isFinite(selfY) &&
      Number.isFinite(px) &&
      Number.isFinite(py) &&
      Math.hypot(px - selfX, py - selfY) > radius
    ) {
      excluded.push({ characterId: cid, reason: 'OUT_OF_RADIUS' });
      continue;
    }

    activeIds.push(cid);
    activeClasses.push(pres.classId ?? pres.class_id ?? row.class_id ?? row.classId);
  }

  return calcPartySynergy(activeClasses, { activeMemberIds: activeIds, excluded });
}

export function formatPartySynergySummary(synergy) {
  const s = synergy || EMPTY_PARTY_SYNERGY;
  const bonusPct = Math.round((Number(s.atkBonus) || 0) * 100);
  const bonusText = `+${bonusPct}%`;
  const chips = [];
  for (const cid of PARTY_SYNERGY_CLASS_IDS) {
    if (s.effects?.[cid]) chips.push(PARTY_CLASS_SYNERGY_EFFECTS[cid].chip);
  }
  const line = s.active
    ? `이종 공격력 ${bonusText} (${s.uniqueClassCount}종)${chips.length ? ' · ' + chips.join(' · ') : ''}`
    : '파티 시너지 없음';
  return { bonusText, bonusPct, chips, line };
}

export function applyPartySynergyToAtk(atk, synergy) {
  const base = Math.max(0, finiteOr(atk, 0));
  const mult = synergy && synergy.atkMult > 1 ? synergy.atkMult : 1;
  return mult > 1 ? Math.round(base * mult) : base;
}

export function applyPartySynergyDamageTaken(dmg, synergy) {
  const raw = Math.max(0, finiteOr(dmg, 0));
  const mult = synergy && synergy.damageTakenMult < 1 ? synergy.damageTakenMult : 1;
  if (raw <= 0 || mult >= 1) return raw;
  return Math.max(1, Math.round(raw * mult));
}

// ---------------------------------------------------------------------------
// 탱커 기여도 하한 정규화
// ---------------------------------------------------------------------------

function sanitizeContributionRecord(rec) {
  return {
    actorId: String(rec?.actorId ?? rec?.characterId ?? '').trim(),
    classId: normalizePartyClassId(rec?.classId),
    damageDealt: Math.max(0, finiteOr(rec?.damageDealt, 0)),
    damageTaken: Math.max(0, finiteOr(rec?.damageTaken, 0)),
    aggro: Math.max(0, finiteOr(rec?.aggro, 0)),
    meleeHits: Math.max(0, Math.floor(finiteOr(rec?.meleeHits, 0)))
  };
}

/**
 * 비전투 잠수 판정: 유효 타격·피격·어그로·근접 타격 기록이 모두 0이면 교전 미참여로 본다.
 */
export function isEngagedContributionRecord(rec) {
  const r = sanitizeContributionRecord(rec);
  return r.damageDealt > 0 || r.damageTaken > 0 || r.aggro > 0 || r.meleeHits > 0;
}

/**
 * 파티원별 기여도(지분 합 1.0)를 정규화하고, 교전에 유효 참여한 탱커(기사)에게 최소 하한을 보장한다.
 * - 3축(딜량 0.6 / 피격 0.25 / 어그로 0.15) 팀 합 대비 비율의 가중 평균 -> 원시 지분
 * - 탱커 하한: min(TANK_CONTRIBUTION_FLOOR_RATIO, 1/n). 잠수(기록 전무) 탱커에게는 발동하지 않는다.
 * - 아무도 교전 기록이 없으면 균등 분배(fallbackEqual)
 */
export function calcPartyContributionShares(records, opts = {}) {
  const list = (Array.isArray(records) ? records : [])
    .map(sanitizeContributionRecord)
    .filter((r) => r.actorId);
  const n = list.length;
  const floorRatio = Math.max(0, Math.min(0.5, finiteOr(opts.floorRatio, TANK_CONTRIBUTION_FLOOR_RATIO)));
  const tankClassId = opts.tankClassId || PARTY_TANK_CLASS_ID;
  const weights = opts.weights || PARTY_CONTRIBUTION_WEIGHTS;

  if (n === 0) {
    return { shares: {}, rawShares: {}, floorShare: 0, floorAppliedIds: [], idleIds: [], fallbackEqual: false };
  }

  const totals = {
    dealt: list.reduce((a, r) => a + r.damageDealt, 0),
    taken: list.reduce((a, r) => a + r.damageTaken, 0),
    aggro: list.reduce((a, r) => a + r.aggro, 0)
  };
  const activeDims = ['dealt', 'taken', 'aggro'].filter((d) => totals[d] > 0 && weights[d] > 0);
  const wSum = activeDims.reduce((a, d) => a + weights[d], 0);
  const engagedFlags = list.map((r) => isEngagedContributionRecord(r));
  const idleIds = list.filter((_, i) => !engagedFlags[i]).map((r) => r.actorId);

  const raw = list.map((r) => {
    if (wSum <= 0) return 0;
    let acc = 0;
    for (const d of activeDims) {
      const v = d === 'dealt' ? r.damageDealt : d === 'taken' ? r.damageTaken : r.aggro;
      acc += weights[d] * (v / totals[d]);
    }
    return acc / wSum;
  });
  const rawSum = raw.reduce((a, b) => a + b, 0);

  const rawShares = {};
  const shares = {};

  if (!engagedFlags.some(Boolean) || rawSum <= 0) {
    const eq = round6(1 / n);
    list.forEach((r) => {
      rawShares[r.actorId] = eq;
      shares[r.actorId] = eq;
    });
    return { shares, rawShares, floorShare: 0, floorAppliedIds: [], idleIds: [], fallbackEqual: true };
  }

  const norm = raw.map((v) => v / rawSum);
  list.forEach((r, i) => {
    rawShares[r.actorId] = round6(norm[i]);
  });

  const floorShare = Math.min(floorRatio, 1 / n);
  const eligibleIdx = [];
  list.forEach((r, i) => {
    if (r.classId === tankClassId && engagedFlags[i] && norm[i] < floorShare) {
      eligibleIdx.push(i);
    }
  });

  const final = [...norm];
  if (eligibleIdx.length > 0) {
    const floorTotal = Math.min(1, eligibleIdx.length * floorShare);
    const otherIdx = list.map((_, i) => i).filter((i) => !eligibleIdx.includes(i));
    const sumOthers = otherIdx.reduce((a, i) => a + norm[i], 0);
    eligibleIdx.forEach((i) => {
      final[i] = floorShare;
    });
    if (sumOthers > 0) {
      const scale = (1 - floorTotal) / sumOthers;
      otherIdx.forEach((i) => {
        final[i] = norm[i] * scale;
      });
    } else {
      eligibleIdx.forEach((i) => {
        final[i] = 1 / eligibleIdx.length;
      });
    }
  }

  const finalSum = final.reduce((a, b) => a + b, 0) || 1;
  list.forEach((r, i) => {
    shares[r.actorId] = round6(final[i] / finalSum);
  });

  return {
    shares,
    rawShares,
    floorShare: round6(floorShare),
    floorAppliedIds: eligibleIdx.map((i) => list[i].actorId),
    idleIds,
    fallbackEqual: false
  };
}

/**
 * 지분(shares)에 따라 정수 총량을 최대잉여법으로 분배한다.
 * - 각 인원 기본 몫은 floor로 절사하고 잔여량(t - sum(floor))만 양수 지분 인원에게 1씩 배분해
 *   정수 반올림으로 인한 총합 초과 지급(EXP 복사 취약점, sum > total)을 원천 차단한다.
 * - 동률 잔여값은 식별자 사전순으로 결정론 정렬해 클라이언트와 서버 RPC 결과를 일치시킨다.
 */
export function allocateTotalByShares(total, shares) {
  const t = Math.max(0, Math.floor(finiteOr(total, 0)));
  const entries = Object.entries(shares || {});
  const out = {};
  if (entries.length === 0) return out;
  const weights = entries.map(([id, v]) => [String(id), Math.max(0, finiteOr(v, 0))]);
  const sum = weights.reduce((a, [, w]) => a + w, 0);
  if (!(sum > 0) || t === 0) {
    for (const [id] of weights) out[id] = 0;
    return out;
  }

  let used = 0;
  const rems = [];
  for (const [id, w] of weights) {
    if (!(w > 0)) {
      out[id] = 0;
      continue;
    }
    const exact = (t * w) / sum;
    const fl = Math.floor(exact);
    out[id] = fl;
    used += fl;
    rems.push({ id, rem: exact - fl });
  }

  rems.sort((a, b) => {
    const diff = b.rem - a.rem;
    return Math.abs(diff) > 1e-12 ? diff : a.id.localeCompare(b.id);
  });

  const left = Math.max(0, Math.min(t - used, rems.length));
  for (let i = 0; i < left; i += 1) {
    out[rems[i].id] += 1;
  }
  return out;
}

export function clampActivePartyCount(activeMemberCount) {
  const raw = Math.floor(finiteOr(activeMemberCount, 1));
  return Math.max(1, Math.min(MAX_PARTY_ACTIVE_MEMBERS, raw));
}

export function getPartyExpBonusPct(activeMemberCount) {
  const n = clampActivePartyCount(activeMemberCount);
  return PARTY_EXP_BONUS_PCT_BY_ACTIVE_COUNT[n] || MIN_PARTY_EXP_BONUS_PCT;
}

export function getPartyExpMultiplier(activeMemberCount) {
  const n = clampActivePartyCount(activeMemberCount);
  return PARTY_EXP_MULTIPLIER_BY_ACTIVE_COUNT[n] || 1.0;
}

/**
 * 단일 캐릭터에 획득 경험치를 반영하고 MAX_LEVEL(Lv.60) 만렙 클램핑(exp=0 고정)을 수행한다.
 */
export function applyExpWithLevelCap({
  level = 1,
  exp = 0,
  addExp = 0,
  maxLevel = MAX_LEVEL,
  expNeededFn = calcExpNeeded
} = {}) {
  const capLv = Math.max(1, Math.floor(finiteOr(maxLevel, MAX_LEVEL)));
  const curLv = Math.max(1, Math.min(capLv, Math.floor(finiteOr(level, 1))));
  const curExp = curLv >= capLv ? 0 : Math.max(0, Math.floor(finiteOr(exp, 0)));
  const grant = Math.max(0, Math.floor(finiteOr(addExp, 0)));

  if (curLv >= capLv) {
    return {
      beforeLevel: capLv,
      beforeExp: 0,
      afterLevel: capLv,
      afterExp: 0,
      gainedExp: 0,
      maxLevelClamped: true
    };
  }

  let nextLevel = curLv;
  let pool = curExp + grant;
  let needToCapFromCurrent = -curExp;

  while (nextLevel < capLv) {
    const needed = Math.max(1, Math.floor(Number(expNeededFn(nextLevel)) || 1));
    needToCapFromCurrent += needed;
    if (pool < needed) break;
    pool -= needed;
    nextLevel += 1;
  }

  let maxLevelClamped = false;
  let gainedExp = grant;
  if (nextLevel >= capLv) {
    nextLevel = capLv;
    pool = 0;
    maxLevelClamped = true;
    gainedExp = Math.max(0, Math.min(grant, needToCapFromCurrent));
  }

  return {
    beforeLevel: curLv,
    beforeExp: curExp,
    afterLevel: nextLevel,
    afterExp: pool,
    gainedExp,
    maxLevelClamped
  };
}

/**
 * [G3-2] 파티 경험치 총량(100% / 130% / 155% / 180%) 산출, 탱커 기여도 하한 반영 분배,
 * 비정상 배율(>180%) 및 비소속 파티원 페이로드 차단, Lv.60 만렙 클램핑을 통합 검증·계산한다.
 */
export function calcPartyExpSettlement({
  baseExp,
  partyMembers = [],
  callerId = null,
  activeMemberIds = null,
  requestedBonusPct = null,
  contributions = null,
  maxLevel = MAX_LEVEL,
  expNeededFn = calcExpNeeded
} = {}) {
  const cleanBaseExp = Math.floor(Number(baseExp));
  if (!Number.isFinite(cleanBaseExp) || cleanBaseExp <= 0) {
    return { ok: false, code: 'INVALID_EXP', error: 'baseExp must be a positive integer' };
  }
  if (cleanBaseExp > SINGLE_PARTY_BATCH_EXP_CAP) {
    return {
      ok: false,
      code: 'EXP_CAP_EXCEEDED',
      error: `baseExp exceeds maximum cap (${SINGLE_PARTY_BATCH_EXP_CAP})`
    };
  }

  if (!Array.isArray(partyMembers)) {
    return { ok: false, code: 'INVALID_PARTY_SIZE', member_count: 0 };
  }

  const joined = [];
  const memberById = new Map();
  for (const raw of partyMembers) {
    if (!raw || (raw.status !== undefined && raw.status !== null && raw.status !== 'joined')) continue;
    const cid = String(raw.character_id ?? raw.characterId ?? raw.id ?? '').trim();
    if (!cid || memberById.has(cid)) continue;
    const entry = {
      characterId: cid,
      name: String(raw.name ?? raw.nickname ?? '모험가').trim() || '모험가',
      classId: normalizePartyClassId(raw.class_id ?? raw.classId) || 'knight',
      level: Math.max(1, Math.min(maxLevel, Math.floor(finiteOr(raw.level, 1)))),
      exp: Math.max(0, Math.floor(finiteOr(raw.exp, 0)))
    };
    if (entry.level >= maxLevel) entry.exp = 0;
    joined.push(entry);
    memberById.set(cid, entry);
  }

  joined.sort((a, b) => a.characterId.localeCompare(b.characterId));
  const memberCount = joined.length;
  if (memberCount < 1 || memberCount > MAX_PARTY_ACTIVE_MEMBERS) {
    return { ok: false, code: 'INVALID_PARTY_SIZE', member_count: memberCount };
  }

  const cleanCallerId = callerId != null && String(callerId).trim() !== '' ? String(callerId).trim() : null;
  if (cleanCallerId && !memberById.has(cleanCallerId)) {
    return { ok: false, code: 'NOT_IN_PARTY', error: 'Caller is not in partyMembers' };
  }

  let activeIdList = [];
  if (activeMemberIds !== null && activeMemberIds !== undefined) {
    if (!Array.isArray(activeMemberIds)) {
      return { ok: false, code: 'NON_PARTY_MEMBER_PAYLOAD', error: 'activeMemberIds must be an array' };
    }
    const seenActive = new Set();
    for (const rawId of activeMemberIds) {
      const id = String(rawId ?? '').trim();
      if (!id || !memberById.has(id)) {
        return {
          ok: false,
          code: 'NON_PARTY_MEMBER_PAYLOAD',
          error: 'activeMemberIds contains non-party character'
        };
      }
      if (!seenActive.has(id)) {
        seenActive.add(id);
        activeIdList.push(id);
      }
    }
    if (cleanCallerId && activeIdList.length > 0 && !seenActive.has(cleanCallerId)) {
      activeIdList.push(cleanCallerId);
    }
  }
  if (activeIdList.length === 0) {
    activeIdList = joined.map((m) => m.characterId);
  }
  activeIdList.sort((a, b) => a.localeCompare(b));
  const activeSet = new Set(activeIdList);

  const contribByActor = new Map();
  if (contributions !== null && contributions !== undefined) {
    if (!Array.isArray(contributions)) {
      return { ok: false, code: 'INVALID_CONTRIBUTIONS_PAYLOAD', error: 'contributions must be an array' };
    }
    for (const rec of contributions) {
      const id = String(rec?.actorId ?? rec?.actor_id ?? rec?.characterId ?? rec?.character_id ?? '').trim();
      if (!id || !memberById.has(id)) {
        return {
          ok: false,
          code: 'NON_PARTY_MEMBER_PAYLOAD',
          error: 'contributions contains non-party character'
        };
      }
      const prev = contribByActor.get(id) || { damageDealt: 0, damageTaken: 0, aggro: 0, meleeHits: 0 };
      contribByActor.set(id, {
        damageDealt: prev.damageDealt + Math.max(0, finiteOr(rec?.damageDealt ?? rec?.dealt, 0)),
        damageTaken: prev.damageTaken + Math.max(0, finiteOr(rec?.damageTaken ?? rec?.taken, 0)),
        aggro: prev.aggro + Math.max(0, finiteOr(rec?.aggro, 0)),
        meleeHits: prev.meleeHits + Math.max(0, Math.floor(finiteOr(rec?.meleeHits ?? rec?.melee_hits, 0)))
      });
    }
  }

  const activeCount = activeIdList.length;
  const bonusPct = getPartyExpBonusPct(activeCount);
  if (requestedBonusPct !== null && requestedBonusPct !== undefined) {
    const req = Number(requestedBonusPct);
    if (
      !Number.isFinite(req) ||
      Math.floor(req) !== req ||
      req < MIN_PARTY_EXP_BONUS_PCT ||
      req > MAX_PARTY_EXP_BONUS_PCT ||
      req > bonusPct
    ) {
      return {
        ok: false,
        code: 'PARTY_MULTIPLIER_EXCEEDED',
        error: 'Requested party EXP multiplier exceeds authoritative active cap',
        allowed_bonus_pct: bonusPct,
        requested_bonus_pct: req
      };
    }
  }

  const totalPartyExp = Math.floor((cleanBaseExp * bonusPct) / 100);
  const activeRecords = activeIdList.map((id) => {
    const mem = memberById.get(id);
    const c = contribByActor.get(id) || { damageDealt: 0, damageTaken: 0, aggro: 0, meleeHits: 0 };
    return {
      actorId: id,
      classId: mem.classId,
      damageDealt: c.damageDealt,
      damageTaken: c.damageTaken,
      aggro: c.aggro,
      meleeHits: c.meleeHits
    };
  });

  const contribution = calcPartyContributionShares(activeRecords);
  const allocatedByMember = allocateTotalByShares(totalPartyExp, contribution.shares);
  const totalDistributedExp = Object.values(allocatedByMember).reduce((a, b) => a + b, 0);

  const distributions = joined.map((mem) => {
    const isActive = activeSet.has(mem.characterId);
    const expShare = isActive ? Math.max(0, Number(allocatedByMember[mem.characterId] || 0)) : 0;
    const shareRatio = isActive ? Number(contribution.shares[mem.characterId] || 0) : 0;
    const step = applyExpWithLevelCap({
      level: mem.level,
      exp: mem.exp,
      addExp: expShare,
      maxLevel,
      expNeededFn
    });
    return {
      character_id: mem.characterId,
      name: mem.name,
      class_id: mem.classId,
      active: isActive,
      share_ratio: shareRatio,
      before_level: step.beforeLevel,
      before_exp: step.beforeExp,
      gained_exp: step.gainedExp,
      exp_share: expShare,
      after_level: step.afterLevel,
      after_exp: step.afterExp,
      max_level_clamped: step.maxLevelClamped
    };
  });

  const callerDist = cleanCallerId
    ? distributions.find((d) => d.character_id === cleanCallerId)
    : distributions.find((d) => d.active) || distributions[0];
  const expPerMember = callerDist ? callerDist.exp_share : Math.floor(totalPartyExp / Math.max(1, activeCount));

  return {
    ok: true,
    base_exp: cleanBaseExp,
    member_count: memberCount,
    active_member_count: activeCount,
    bonus_pct: bonusPct,
    multiplier: getPartyExpMultiplier(activeCount),
    total_party_exp: totalPartyExp,
    total_distributed_exp: totalDistributedExp,
    exp_per_member: expPerMember,
    contribution,
    distributions
  };
}

// ---------------------------------------------------------------------------
// 몬스터 교전 기록(딜/피격/어그로/근접 타격) 누적 및 기여도 레코드 빌더
// ---------------------------------------------------------------------------

export function recordMonsterEngagement(mob, actorId, { dealt = 0, taken = 0, aggro = 0, meleeHit = false } = {}) {
  if (!mob || typeof mob !== 'object') return null;
  const id = String(actorId ?? '').trim();
  if (!id) return null;
  if (!(mob.engagementByActor instanceof Map)) {
    mob.engagementByActor = new Map();
  }
  const prev = mob.engagementByActor.get(id) || { damageDealt: 0, damageTaken: 0, aggro: 0, meleeHits: 0 };
  const next = {
    damageDealt: prev.damageDealt + Math.max(0, finiteOr(dealt, 0)),
    damageTaken: prev.damageTaken + Math.max(0, finiteOr(taken, 0)),
    aggro: prev.aggro + Math.max(0, finiteOr(aggro, 0)),
    meleeHits: prev.meleeHits + (meleeHit ? 1 : 0)
  };
  mob.engagementByActor.set(id, next);
  return next;
}

/**
 * 처치된 몬스터의 교전 기록(engagementByActor)과 호스트 위협 기록(threatByActor)을
 * 파티원 기준 기여도 레코드로 변환한다. (어그로 = 누적 위협 중 순수 딜량을 초과한 도발·선공 보너스분)
 */
export function buildKillContributionRecords({ mob = null, members = [] } = {}) {
  const engage = mob?.engagementByActor instanceof Map ? mob.engagementByActor : new Map();
  const threat = mob?.threatByActor instanceof Map ? mob.threatByActor : new Map();
  return (Array.isArray(members) ? members : [])
    .map((m) => {
      const id = String(m?.characterId ?? m?.character_id ?? '').trim();
      if (!id) return null;
      const e = engage.get(id) || {};
      const t = threat.get(id) || {};
      const threatDealt = Math.max(0, finiteOr(t.totalDamage, 0));
      const threatAggro = Math.max(0, finiteOr(t.threat, 0) - threatDealt);
      return {
        actorId: id,
        classId: m.classId ?? m.class_id,
        damageDealt: Math.max(finiteOr(e.damageDealt, 0), threatDealt),
        damageTaken: finiteOr(e.damageTaken, 0),
        aggro: Math.max(finiteOr(e.aggro, 0), threatAggro),
        meleeHits: finiteOr(e.meleeHits, 0)
      };
    })
    .filter(Boolean);
}
