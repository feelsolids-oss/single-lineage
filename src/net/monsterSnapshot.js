/* ==========================================================================
   monsterSnapshot.js - 오픈필드 공유 몬스터 경량 숫자 배열/튜플 및 델타(Delta) 직렬화 모듈
   - 패킷 크기를 최소화하기 위해 몬스터·리스폰 상태를 순수 숫자 배열 튜플로 인코딩
   - 몬스터 튜플: [slotId, monsterCode, x100, y100, hp, maxHp, targetIdx, stateFlags, homeX100, homeY100]
   - 리스폰 튜플: [slotId, remainMs, zoneIdx]
   - Full 스냅샷(키프레임) 및 변경분(Delta: 변경/추가 슬롯 + 제거 슬롯 rm) 무손실 직렬화/역직렬화
   ========================================================================== */

export const MONSTER_SNAPSHOT_VERSION = 1;

export const SNAPSHOT_KIND_FULL = 0;
export const SNAPSHOT_KIND_DELTA = 1;

export const BOSS_SLOT_BASE = 1000;
export const SUMMON_SLOT_BASE = 2000;

export const DEFAULT_MONSTER_CATALOG = Object.freeze([
  'meadow_hound',
  'reed_boar',
  'orc_warrior',
  'skeleton_archer',
  'wolf_kin',
  'bear_kin',
  'hoof_archer',
  'stone_golem',
  'flame_imp',
  'ash_necromancer',
  'ember_tomb_lord'
]);

const CATALOG_INDEX_BY_ID = new Map(
  DEFAULT_MONSTER_CATALOG.map((id, idx) => [id, idx])
);

const AI_STATE_TO_CODE = Object.freeze({
  idle: 0,
  patrol: 1,
  chase: 2,
  attack: 3,
  return: 4
});

const CODE_TO_AI_STATE = Object.freeze([
  'idle',
  'patrol',
  'chase',
  'attack',
  'return'
]);

export const MONSTER_STATE_FLAGS = Object.freeze({
  AI_MASK: 0x07,
  FACING_POS: 1 << 3,
  IS_BOSS: 1 << 4,
  PROVOKED: 1 << 5,
  FLEEING: 1 << 6,
  STUNNED: 1 << 7,
  BOUND: 1 << 8,
  SUMMONED: 1 << 9
});

export function quantizeCoord(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export function dequantizeCoord(quantized) {
  const num = Number(quantized);
  if (!Number.isFinite(num)) return 0;
  return num / 100;
}

export function quantizeTimerMs(seconds) {
  const sec = Number(seconds);
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.max(0, Math.round(sec * 1000));
}

export function dequantizeTimerSec(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return num / 1000;
}

export function packMonsterStateFlags(mob = {}) {
  const aiCode = AI_STATE_TO_CODE[mob.aiState] ?? 0;
  let flags = aiCode & MONSTER_STATE_FLAGS.AI_MASK;
  if ((mob.facing ?? -1) >= 0) flags |= MONSTER_STATE_FLAGS.FACING_POS;
  if (mob.isBoss || mob.tpl?.isBoss) flags |= MONSTER_STATE_FLAGS.IS_BOSS;
  if (mob.provoked) flags |= MONSTER_STATE_FLAGS.PROVOKED;
  if (mob.isFleeing) flags |= MONSTER_STATE_FLAGS.FLEEING;
  if ((mob.stunTimer || 0) > 0 || mob.isStunned) flags |= MONSTER_STATE_FLAGS.STUNNED;
  if ((mob.bindTimer || 0) > 0 || mob.isBound) flags |= MONSTER_STATE_FLAGS.BOUND;
  if (mob.isSummonedMinion) flags |= MONSTER_STATE_FLAGS.SUMMONED;
  return flags >>> 0;
}

export function unpackMonsterStateFlags(rawFlags = 0) {
  const flags = Number(rawFlags) >>> 0;
  const aiCode = flags & MONSTER_STATE_FLAGS.AI_MASK;
  return {
    aiState: CODE_TO_AI_STATE[aiCode] || 'idle',
    facing: (flags & MONSTER_STATE_FLAGS.FACING_POS) !== 0 ? 1 : -1,
    isBoss: (flags & MONSTER_STATE_FLAGS.IS_BOSS) !== 0,
    provoked: (flags & MONSTER_STATE_FLAGS.PROVOKED) !== 0,
    isFleeing: (flags & MONSTER_STATE_FLAGS.FLEEING) !== 0,
    isStunned: (flags & MONSTER_STATE_FLAGS.STUNNED) !== 0,
    isBound: (flags & MONSTER_STATE_FLAGS.BOUND) !== 0,
    isSummonedMinion: (flags & MONSTER_STATE_FLAGS.SUMMONED) !== 0
  };
}

function resolveMonsterSlotId(mob, fallbackIndex = 0) {
  if (Number.isInteger(mob?.slotId) && mob.slotId >= 0) {
    return mob.slotId;
  }
  const uid = String(mob?.uid ?? '');
  const tailMatch = uid.match(/_(\d+)$/);
  if (mob?.tpl?.isBoss || mob?.isBoss || uid.startsWith('boss_')) {
    return BOSS_SLOT_BASE;
  }
  if (mob?.isSummonedMinion) {
    return SUMMON_SLOT_BASE + fallbackIndex;
  }
  if (tailMatch) {
    const parsed = Number(tailMatch[1]);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed < BOSS_SLOT_BASE) {
      return parsed - 1;
    }
  }
  return Math.max(0, Math.floor(Number(fallbackIndex) || 0));
}

function normalizeCanonicalRecord(mob, fallbackIndex = 0) {
  const slotId = resolveMonsterSlotId(mob, fallbackIndex);
  const monsterId = String(mob?.monsterId || mob?.tpl?.id || 'orc_warrior').trim() || 'orc_warrior';
  const rawHp = Number(mob?.hp ?? 0);
  const hp = rawHp <= 0 ? 0 : Math.max(1, Math.ceil(rawHp));
  const maxHp = Math.max(1, hp, Math.round(Number(mob?.maxHp ?? mob?.tpl?.maxHp ?? mob?.tpl?.hp ?? 100)));
  const x100 = quantizeCoord(mob?.x ?? 0);
  const y100 = quantizeCoord(mob?.y ?? 0);
  const homeX100 = quantizeCoord(mob?.homeX ?? mob?.x ?? 0);
  const homeY100 = quantizeCoord(mob?.homeY ?? mob?.y ?? 0);
  const targetActorId =
    typeof mob?.targetActorId === 'string' && mob.targetActorId.trim().length > 0
      ? mob.targetActorId.trim()
      : null;
  const firstAttackerId =
    typeof mob?.firstAttackerId === 'string' && mob.firstAttackerId.trim().length > 0
      ? mob.firstAttackerId.trim()
      : null;
  const stateFlags =
    typeof mob?.stateFlags === 'number' && Number.isInteger(mob.stateFlags) && mob.aiState === undefined
      ? mob.stateFlags >>> 0
      : packMonsterStateFlags(mob);

  return {
    slotId,
    monsterId,
    x100,
    y100,
    hp,
    maxHp,
    targetActorId,
    firstAttackerId,
    stateFlags,
    homeX100,
    homeY100
  };
}

function isSameMonsterRecord(a, b) {
  if (!a || !b) return false;
  return (
    a.slotId === b.slotId &&
    a.monsterId === b.monsterId &&
    a.x100 === b.x100 &&
    a.y100 === b.y100 &&
    a.hp === b.hp &&
    a.maxHp === b.maxHp &&
    a.targetActorId === b.targetActorId &&
    a.firstAttackerId === b.firstAttackerId &&
    a.stateFlags === b.stateFlags &&
    a.homeX100 === b.homeX100 &&
    a.homeY100 === b.homeY100
  );
}

function normalizeRespawnEntries(respawnQueue = [], spawnZones = []) {
  const bySlot = new Map();
  if (!Array.isArray(respawnQueue)) return bySlot;

  respawnQueue.forEach((entry, idx) => {
    if (!entry) return;
    const remainMs =
      entry.remainMs !== undefined
        ? Math.max(0, Math.round(Number(entry.remainMs) || 0))
        : quantizeTimerMs(entry.timer ?? entry.remainSec ?? 0);
    if (remainMs <= 0) return;

    let zoneIdx = Number.isInteger(entry.zoneIdx) ? entry.zoneIdx : -1;
    if (zoneIdx < 0 && entry.zone && Array.isArray(spawnZones) && spawnZones.length > 0) {
      zoneIdx = spawnZones.indexOf(entry.zone);
      if (zoneIdx < 0) {
        zoneIdx = spawnZones.findIndex(
          (z) =>
            z.monsterId === entry.zone.monsterId &&
            Math.abs(Number(z.cx) - Number(entry.zone.cx)) < 0.01 &&
            Math.abs(Number(z.cy) - Number(entry.zone.cy)) < 0.01
        );
      }
    }
    if (zoneIdx < 0) zoneIdx = 0;

    const slotId =
      Number.isInteger(entry.slotId) && entry.slotId >= 0 ? entry.slotId : idx;
    bySlot.set(slotId, {
      slotId,
      remainMs,
      zoneIdx
    });
  });

  return bySlot;
}

function shouldSendRespawnDelta(prevRespawnBySlot, nextRespawnBySlot, elapsedMs) {
  if (!prevRespawnBySlot) return nextRespawnBySlot.size > 0;
  if (prevRespawnBySlot.size !== nextRespawnBySlot.size) return true;
  const dtMs = Math.max(0, Number(elapsedMs) || 0);
  for (const [slotId, nextEntry] of nextRespawnBySlot.entries()) {
    const prevEntry = prevRespawnBySlot.get(slotId);
    if (!prevEntry) return true;
    if (prevEntry.zoneIdx !== nextEntry.zoneIdx) return true;
    const expectedRemain = Math.max(0, prevEntry.remainMs - dtMs);
    if (Math.abs(expectedRemain - nextEntry.remainMs) > 250) {
      return true;
    }
  }
  return false;
}

function encodeRecordToNumericTuple(rec, actorIndexById, actorList, customMonsterIndexById, customMonsterList) {
  let monsterCode = CATALOG_INDEX_BY_ID.get(rec.monsterId);
  if (monsterCode === undefined) {
    let customIdx = customMonsterIndexById.get(rec.monsterId);
    if (customIdx === undefined) {
      customIdx = customMonsterList.length;
      customMonsterList.push(rec.monsterId);
      customMonsterIndexById.set(rec.monsterId, customIdx);
    }
    monsterCode = -(customIdx + 1);
  }

  let targetIdx = -1;
  if (rec.targetActorId) {
    let existingIdx = actorIndexById.get(rec.targetActorId);
    if (existingIdx === undefined) {
      existingIdx = actorList.length;
      actorList.push(rec.targetActorId);
      actorIndexById.set(rec.targetActorId, existingIdx);
    }
    targetIdx = existingIdx;
  }

  let firstAttackerIdx = -1;
  if (rec.firstAttackerId) {
    let existingFirstIdx = actorIndexById.get(rec.firstAttackerId);
    if (existingFirstIdx === undefined) {
      existingFirstIdx = actorList.length;
      actorList.push(rec.firstAttackerId);
      actorIndexById.set(rec.firstAttackerId, existingFirstIdx);
    }
    firstAttackerIdx = existingFirstIdx;
  }

  return [
    rec.slotId,
    monsterCode,
    rec.x100,
    rec.y100,
    rec.hp,
    rec.maxHp,
    targetIdx,
    rec.stateFlags,
    rec.homeX100,
    rec.homeY100,
    firstAttackerIdx
  ];
}

export function decodeMonsterTuple(tuple, actors = [], customMonsters = []) {
  if (!Array.isArray(tuple) || tuple.length < 8) return null;
  const slotId = Math.max(0, Math.floor(Number(tuple[0]) || 0));
  const rawMonsterRef = tuple[1];
  let monsterId = 'orc_warrior';
  if (typeof rawMonsterRef === 'string' && rawMonsterRef.trim()) {
    monsterId = rawMonsterRef.trim();
  } else if (typeof rawMonsterRef === 'number' && Number.isInteger(rawMonsterRef)) {
    if (rawMonsterRef >= 0 && rawMonsterRef < DEFAULT_MONSTER_CATALOG.length) {
      monsterId = DEFAULT_MONSTER_CATALOG[rawMonsterRef];
    } else if (rawMonsterRef < 0) {
      const customIdx = -rawMonsterRef - 1;
      if (customIdx >= 0 && customIdx < customMonsters.length) {
        monsterId = String(customMonsters[customIdx]);
      }
    }
  }

  // 10-원소 정밀 튜플(센티타일 정수)과 8-원소 외부 직접 입력 튜플 모두 호환 지원
  const isQuantized10 = tuple.length >= 10;
  const x100 = isQuantized10 ? Math.round(Number(tuple[2]) || 0) : quantizeCoord(tuple[2]);
  const y100 = isQuantized10 ? Math.round(Number(tuple[3]) || 0) : quantizeCoord(tuple[3]);
  const hp = Math.max(0, Math.floor(Number(tuple[4]) || 0));
  const maxHp = Math.max(1, hp, Math.floor(Number(tuple[5]) || 1));

  const rawTargetRef = tuple[6];
  let targetActorId = null;
  if (typeof rawTargetRef === 'string' && rawTargetRef.trim()) {
    targetActorId = rawTargetRef.trim();
  } else if (
    typeof rawTargetRef === 'number' &&
    Number.isInteger(rawTargetRef) &&
    rawTargetRef >= 0 &&
    rawTargetRef < actors.length
  ) {
    targetActorId = String(actors[rawTargetRef]);
  }

  const stateFlags = Number(tuple[7] || 0) >>> 0;
  const homeX100 = isQuantized10 ? Math.round(Number(tuple[8]) || 0) : x100;
  const homeY100 = isQuantized10 ? Math.round(Number(tuple[9]) || 0) : y100;
  let firstAttackerId = null;
  if (tuple.length >= 11) {
    const rawFirstRef = tuple[10];
    if (typeof rawFirstRef === 'string' && rawFirstRef.trim()) {
      firstAttackerId = rawFirstRef.trim();
    } else if (
      typeof rawFirstRef === 'number' &&
      Number.isInteger(rawFirstRef) &&
      rawFirstRef >= 0 &&
      rawFirstRef < actors.length
    ) {
      firstAttackerId = String(actors[rawFirstRef]);
    }
  }
  const unpacked = unpackMonsterStateFlags(stateFlags);

  return {
    slotId,
    monsterId,
    x: dequantizeCoord(x100),
    y: dequantizeCoord(y100),
    x100,
    y100,
    hp,
    maxHp,
    targetActorId,
    firstAttackerId,
    stateFlags,
    homeX: dequantizeCoord(homeX100),
    homeY: dequantizeCoord(homeY100),
    homeX100,
    homeY100,
    ...unpacked
  };
}

function isNonCombatIdleMonsterRecord(rec) {
  if (!rec) return false;
  const flags = rec.stateFlags >>> 0;
  const aiCode = flags & MONSTER_STATE_FLAGS.AI_MASK;
  if (aiCode !== 0 && aiCode !== 1) return false; // idle(0) 또는 patrol(1)만 비교전 정적/배회 대상
  if ((flags & MONSTER_STATE_FLAGS.IS_BOSS) !== 0) return false;
  if ((flags & MONSTER_STATE_FLAGS.PROVOKED) !== 0) return false;
  if ((flags & MONSTER_STATE_FLAGS.STUNNED) !== 0) return false;
  if ((flags & MONSTER_STATE_FLAGS.BOUND) !== 0) return false;
  if (rec.targetActorId || rec.firstAttackerId) return false;
  return rec.hp >= rec.maxHp;
}

function isMonsterRecordWithinAnyPlayerAoi(rec, activePlayerPositions, aoiRadiusTiles = 12) {
  if (!Array.isArray(activePlayerPositions) || activePlayerPositions.length === 0) return true;
  const limit = Number(aoiRadiusTiles);
  if (!Number.isFinite(limit) || limit < 0) return true;
  const limitSq = limit * limit + 1e-9;
  const mx = rec.x100 / 100;
  const my = rec.y100 / 100;
  for (let i = 0; i < activePlayerPositions.length; i += 1) {
    const p = activePlayerPositions[i];
    if (!p) continue;
    const px = Number(p.x ?? p.wx);
    const py = Number(p.y ?? p.wy);
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    const dx = mx - px;
    const dy = my - py;
    if (dx * dx + dy * dy <= limitSq) {
      return true;
    }
  }
  return false;
}

/**
 * 월드 몬스터/리스폰 상태를 경량 숫자 튜플 Full 또는 Delta 스냅샷 패킷으로 인코딩한다.
 * - Delta 모드에서 activePlayerPositions가 주어지면 모든 활성 플레이어의 12타일 AOI 바깥 비교전(idle/patrol, 풀피) 몬스터는 델타에서 제외한다.
 */
export function encodeMonsterSnapshot({
  monsters = [],
  respawnQueue = [],
  spawnZones = [],
  bossKillGauge = 0,
  mapId = '',
  hostId = '',
  epoch = 1,
  seq = 1,
  ts = Date.now(),
  prevBaseline = null,
  forceFull = false,
  activePlayerPositions = null,
  aoiRadiusTiles = 12
} = {}) {
  const currentBySlot = new Map();
  if (Array.isArray(monsters)) {
    let idx = 0;
    for (const mob of monsters) {
      if (!mob || !(Number(mob.hp) > 0)) continue;
      const rec = normalizeCanonicalRecord(mob, idx);
      let finalSlot = rec.slotId;
      while (currentBySlot.has(finalSlot)) {
        finalSlot += 1;
      }
      rec.slotId = finalSlot;
      currentBySlot.set(finalSlot, rec);
      idx += 1;
    }
  }

  const nextRespawnBySlot = normalizeRespawnEntries(respawnQueue, spawnZones);
  const cleanGauge = Math.max(0, Math.floor(Number(bossKillGauge) || 0));
  const cleanEpoch = Math.max(1, Math.floor(Number(epoch) || 1));
  const cleanSeq = Math.max(1, Math.floor(Number(seq) || 1));
  const cleanTs = Math.floor(Number(ts) || 0);

  const canBuildDelta =
    !forceFull &&
    prevBaseline &&
    prevBaseline.mapId === mapId &&
    prevBaseline.epoch === cleanEpoch &&
    prevBaseline.monstersBySlot instanceof Map;

  const actorIndexById = new Map();
  const actorList = [];
  const customMonsterIndexById = new Map();
  const customMonsterList = [];

  const tuples = [];
  const removedSlots = [];

  if (!canBuildDelta) {
    const sortedSlots = Array.from(currentBySlot.keys()).sort((a, b) => a - b);
    for (const slotId of sortedSlots) {
      tuples.push(
        encodeRecordToNumericTuple(
          currentBySlot.get(slotId),
          actorIndexById,
          actorList,
          customMonsterIndexById,
          customMonsterList
        )
      );
    }

    const rqTuples = Array.from(nextRespawnBySlot.values())
      .sort((a, b) => a.slotId - b.slotId)
      .map((r) => [r.slotId, r.remainMs, r.zoneIdx]);

    const packet = {
      type: 'monster_snapshot',
      v: MONSTER_SNAPSHOT_VERSION,
      k: SNAPSHOT_KIND_FULL,
      map: String(mapId || ''),
      host: String(hostId || ''),
      ep: cleanEpoch,
      seq: cleanSeq,
      base: 0,
      ts: cleanTs,
      bg: cleanGauge,
      m: tuples
    };
    if (actorList.length > 0) packet.a = actorList;
    if (customMonsterList.length > 0) packet.cm = customMonsterList;
    if (rqTuples.length > 0) packet.rq = rqTuples;

    const nextBaseline = {
      mapId: String(mapId || ''),
      epoch: cleanEpoch,
      seq: cleanSeq,
      ts: cleanTs,
      bossKillGauge: cleanGauge,
      monstersBySlot: currentBySlot,
      respawnBySlot: nextRespawnBySlot
    };

    return {
      packet,
      nextBaseline,
      isFull: true,
      hasChanges: true,
      changedSlotCount: tuples.length,
      removedSlotCount: 0,
      culledIdleOutOfAoiCount: 0
    };
  }

  // Delta 인코딩: 직전 기준선 대비 변경·신규 스폰된 슬롯만 추출 + 사망/소멸 슬롯은 rm 배열에 기록
  // 활성 플레이어들의 AOI(기본 12타일) 바깥에 있는 비교전(idle/patrol, 풀피) 몬스터는 델타에서 생략하고 저주기 키프레임으로 보정
  const prevBySlot = prevBaseline.monstersBySlot;
  const hasAoiFilter = Array.isArray(activePlayerPositions) && activePlayerPositions.length > 0;
  const nextBaselineMonstersBySlot = new Map();
  let culledIdleOutOfAoiCount = 0;

  const sortedCurrentSlots = Array.from(currentBySlot.keys()).sort((a, b) => a - b);
  for (const slotId of sortedCurrentSlots) {
    const curRec = currentBySlot.get(slotId);
    const prevRec = prevBySlot.get(slotId);
    if (isSameMonsterRecord(prevRec, curRec)) {
      nextBaselineMonstersBySlot.set(slotId, curRec);
      continue;
    }
    if (
      hasAoiFilter &&
      prevRec &&
      isNonCombatIdleMonsterRecord(curRec) &&
      isNonCombatIdleMonsterRecord(prevRec) &&
      !isMonsterRecordWithinAnyPlayerAoi(curRec, activePlayerPositions, aoiRadiusTiles)
    ) {
      culledIdleOutOfAoiCount += 1;
      // 수신측이 보유한 prevRec를 기준선으로 유지해, 추후 플레이어가 12타일 이내로 접근하거나 교전하면 즉시 델타 전송되도록 보장
      nextBaselineMonstersBySlot.set(slotId, prevRec);
      continue;
    }
    tuples.push(
      encodeRecordToNumericTuple(
        curRec,
        actorIndexById,
        actorList,
        customMonsterIndexById,
        customMonsterList
      )
    );
    nextBaselineMonstersBySlot.set(slotId, curRec);
  }

  for (const prevSlotId of prevBySlot.keys()) {
    if (!currentBySlot.has(prevSlotId)) {
      removedSlots.push(prevSlotId);
    }
  }
  removedSlots.sort((a, b) => a - b);

  const elapsedMs = Math.max(0, cleanTs - Number(prevBaseline.ts || cleanTs));
  const includeRespawns = shouldSendRespawnDelta(
    prevBaseline.respawnBySlot,
    nextRespawnBySlot,
    elapsedMs
  );
  const gaugeChanged = prevBaseline.bossKillGauge !== cleanGauge;

  const packet = {
    type: 'monster_snapshot',
    v: MONSTER_SNAPSHOT_VERSION,
    k: SNAPSHOT_KIND_DELTA,
    map: String(mapId || ''),
    host: String(hostId || ''),
    ep: cleanEpoch,
    seq: cleanSeq,
    base: prevBaseline.seq,
    ts: cleanTs,
    m: tuples
  };
  if (actorList.length > 0) packet.a = actorList;
  if (customMonsterList.length > 0) packet.cm = customMonsterList;
  if (removedSlots.length > 0) packet.rm = removedSlots;
  if (gaugeChanged) packet.bg = cleanGauge;
  if (includeRespawns) {
    packet.rq = Array.from(nextRespawnBySlot.values())
      .sort((a, b) => a.slotId - b.slotId)
      .map((r) => [r.slotId, r.remainMs, r.zoneIdx]);
  }

  const hasChanges =
    tuples.length > 0 || removedSlots.length > 0 || gaugeChanged || includeRespawns;

  // rq를 생략한 틱에서는 수신측과 동일한 경과 시간 감산을 기준선에 반영해 누적 드리프트를 방지
  let baselineRespawn = nextRespawnBySlot;
  if (!includeRespawns && prevBaseline.respawnBySlot) {
    baselineRespawn = new Map();
    for (const [slotId, prevEntry] of prevBaseline.respawnBySlot.entries()) {
      const remainMs = Math.max(0, prevEntry.remainMs - elapsedMs);
      if (remainMs > 0) {
        baselineRespawn.set(slotId, {
          slotId,
          remainMs,
          zoneIdx: prevEntry.zoneIdx
        });
      }
    }
  }

  const nextBaseline = {
    mapId: String(mapId || ''),
    epoch: cleanEpoch,
    seq: cleanSeq,
    ts: cleanTs,
    bossKillGauge: cleanGauge,
    monstersBySlot: nextBaselineMonstersBySlot,
    respawnBySlot: baselineRespawn
  };

  return {
    packet,
    nextBaseline,
    isFull: false,
    hasChanges,
    changedSlotCount: tuples.length,
    removedSlotCount: removedSlots.length,
    culledIdleOutOfAoiCount
  };
}

export function createEmptySnapshotState(mapId = '') {
  return {
    mapId: String(mapId || ''),
    hostId: '',
    epoch: 0,
    seq: 0,
    ts: 0,
    bossKillGauge: 0,
    hasFullSync: false,
    monstersBySlot: new Map(),
    respawnBySlot: new Map()
  };
}

/**
 * 수신된 Full 또는 Delta 스냅샷 패킷을 이전 스냅샷 상태에 적용해 최신 월드 스냅샷을 복원한다.
 */
export function applyMonsterSnapshot(prevState, packet) {
  const base =
    prevState && prevState.monstersBySlot instanceof Map
      ? prevState
      : createEmptySnapshotState(packet?.map || '');

  if (!packet || typeof packet !== 'object' || !Array.isArray(packet.m)) {
    return { applied: false, reason: 'INVALID_PACKET', state: base, needsKeyframe: false };
  }

  const pktVersion = Number(packet.v ?? MONSTER_SNAPSHOT_VERSION);
  if (pktVersion !== MONSTER_SNAPSHOT_VERSION) {
    return { applied: false, reason: 'UNSUPPORTED_VERSION', state: base, needsKeyframe: false };
  }

  const isFull = packet.k === SNAPSHOT_KIND_FULL || packet.k === 'full';
  const pktEpoch = Math.max(1, Math.floor(Number(packet.ep) || 1));
  const pktSeq = Math.max(1, Math.floor(Number(packet.seq) || 1));
  const pktTs = Math.floor(Number(packet.ts) || 0);
  const pktMap = String(packet.map || base.mapId || '');

  if (base.mapId && pktMap && base.mapId !== pktMap) {
    return { applied: false, reason: 'MAP_MISMATCH', state: base, needsKeyframe: false };
  }

  if (base.epoch > 0 && pktEpoch < base.epoch) {
    return { applied: false, reason: 'STALE_EPOCH', state: base, needsKeyframe: false };
  }

  if (base.epoch === pktEpoch && pktSeq <= base.seq && base.hasFullSync) {
    return { applied: false, reason: 'DUPLICATE_OR_OLD_SEQ', state: base, needsKeyframe: false };
  }

  const actors = Array.isArray(packet.a) ? packet.a : [];
  const customMonsters = Array.isArray(packet.cm) ? packet.cm : [];

  const nextMonsters = isFull ? new Map() : new Map(base.monstersBySlot);
  if (!isFull && Array.isArray(packet.rm)) {
    for (const rawSlot of packet.rm) {
      const slotId = Math.floor(Number(rawSlot));
      if (Number.isInteger(slotId)) {
        nextMonsters.delete(slotId);
      }
    }
  }

  for (const tuple of packet.m) {
    const decoded = decodeMonsterTuple(tuple, actors, customMonsters);
    if (!decoded) continue;
    if (decoded.hp <= 0) {
      nextMonsters.delete(decoded.slotId);
    } else {
      nextMonsters.set(decoded.slotId, decoded);
    }
  }

  let nextRespawns;
  if (Array.isArray(packet.rq)) {
    nextRespawns = new Map();
    for (const rTuple of packet.rq) {
      if (!Array.isArray(rTuple) || rTuple.length < 2) continue;
      const slotId = Math.max(0, Math.floor(Number(rTuple[0]) || 0));
      const remainMs = Math.max(0, Math.round(Number(rTuple[1]) || 0));
      const zoneIdx = Math.max(0, Math.floor(Number(rTuple[2]) || 0));
      if (remainMs > 0) {
        nextRespawns.set(slotId, {
          slotId,
          remainMs,
          remainSec: dequantizeTimerSec(remainMs),
          zoneIdx
        });
      }
    }
  } else if (isFull) {
    nextRespawns = new Map();
  } else {
    nextRespawns = new Map();
    const elapsedMs = base.ts > 0 && pktTs > base.ts ? pktTs - base.ts : 0;
    for (const [slotId, entry] of base.respawnBySlot.entries()) {
      if (nextMonsters.has(slotId)) continue;
      const remainMs = Math.max(0, entry.remainMs - elapsedMs);
      if (remainMs > 0) {
        nextRespawns.set(slotId, {
          slotId,
          remainMs,
          remainSec: dequantizeTimerSec(remainMs),
          zoneIdx: entry.zoneIdx
        });
      }
    }
  }

  const seqGapDetected =
    !isFull && (!base.hasFullSync || (Number(packet.base) > 0 && Number(packet.base) !== base.seq));

  const nextState = {
    mapId: pktMap,
    hostId: String(packet.host || base.hostId || ''),
    epoch: pktEpoch,
    seq: pktSeq,
    ts: pktTs,
    bossKillGauge:
      packet.bg !== undefined
        ? Math.max(0, Math.floor(Number(packet.bg) || 0))
        : isFull
          ? 0
          : base.bossKillGauge,
    hasFullSync: isFull ? true : base.hasFullSync && !seqGapDetected,
    monstersBySlot: nextMonsters,
    respawnBySlot: nextRespawns
  };

  return {
    applied: true,
    isFull,
    needsKeyframe: seqGapDetected,
    state: nextState
  };
}

/**
 * 스냅샷 상태를 정렬된 몬스터 배열 및 리스폰 큐 배열로 직관적 변환한다.
 */
export function snapshotStateToArrays(snapshotState, nowMs = null) {
  if (!snapshotState || !(snapshotState.monstersBySlot instanceof Map)) {
    return { monsters: [], respawnQueue: [], bossKillGauge: 0 };
  }
  const elapsedMs =
    nowMs !== null &&
    Number.isFinite(Number(nowMs)) &&
    snapshotState.ts > 0 &&
    Number(nowMs) > snapshotState.ts
      ? Number(nowMs) - snapshotState.ts
      : 0;
  const monsters = Array.from(snapshotState.monstersBySlot.values())
    .sort((a, b) => a.slotId - b.slotId)
    .map((m) => ({ ...m }));
  const respawnQueue = Array.from(snapshotState.respawnBySlot.values())
    .sort((a, b) => a.slotId - b.slotId)
    .map((r) => {
      const adjustedMs =
        elapsedMs > 0 ? Math.max(50, r.remainMs - elapsedMs) : r.remainMs;
      return {
        slotId: r.slotId,
        remainMs: adjustedMs,
        timer: dequantizeTimerSec(adjustedMs),
        zoneIdx: r.zoneIdx
      };
    });
  return {
    monsters,
    respawnQueue,
    bossKillGauge: snapshotState.bossKillGauge || 0
  };
}
