import { describe, it, expect } from 'vitest';
import {
  AOI_RADIUS_TILES,
  OPEN_FIELD_THROTTLE_TIERS,
  resolveOpenFieldThrottleProfile
} from '../../src/net/netConfig.js';
import {
  BOSS_SLOT_BASE,
  SNAPSHOT_KIND_DELTA,
  SNAPSHOT_KIND_FULL,
  encodeMonsterSnapshot,
  applyMonsterSnapshot,
  createEmptySnapshotState,
  snapshotStateToArrays
} from '../../src/net/monsterSnapshot.js';
import { createOpenFieldHostCoordinator } from '../../src/net/openFieldHost.js';
import {
  createMobHitBatcher,
  decodeMobHitBatchPacket
} from '../../src/net/openFieldCombat.js';
import {
  DEFAULT_LOAD_SEED,
  LOAD_SIM_THRESHOLDS,
  runLoadSimulation20p,
  runOpenField20pScenario
} from '../../scripts/sim-load-20p.mjs';

describe('[P-OpenField-3] Phase 4-3 오픈필드 적응형 델타/타격 배치 쓰로틀 · AOI 컬링 · 20인 부하 검증', () => {
  it('1) 접속 인원별 적응형 오픈필드 쓰로틀 구간(저/중/고밀집)과 호스트 코디네이터 방송 주기가 정확히 연동되어야 한다', () => {
    expect(OPEN_FIELD_THROTTLE_TIERS).toHaveLength(3);

    const low = resolveOpenFieldThrottleProfile(4);
    const med = resolveOpenFieldThrottleProfile(10);
    const high = resolveOpenFieldThrottleProfile(20);

    expect(low.id).toBe('low');
    expect(low.hostDeltaIntervalMs).toBeGreaterThanOrEqual(250);
    expect(low.hostDeltaIntervalMs).toBeLessThanOrEqual(300);
    expect(low.hitBatchIntervalMs).toBeGreaterThanOrEqual(250);
    expect(low.hitBatchIntervalMs).toBeLessThanOrEqual(300);
    expect(low.leadingEdgeHits).toBe(true);

    expect(med.id).toBe('medium');
    expect(med.hostDeltaIntervalMs).toBeGreaterThanOrEqual(400);
    expect(med.hostDeltaIntervalMs).toBeLessThanOrEqual(500);
    expect(med.hitBatchIntervalMs).toBeGreaterThanOrEqual(400);
    expect(med.hitBatchIntervalMs).toBeLessThanOrEqual(500);
    expect(med.leadingEdgeHits).toBe(false);

    expect(high.id).toBe('high');
    expect(high.hostDeltaIntervalMs).toBeGreaterThanOrEqual(650);
    expect(high.hostDeltaIntervalMs).toBeLessThanOrEqual(800);
    expect(high.hitBatchIntervalMs).toBeGreaterThanOrEqual(650);
    expect(high.hitBatchIntervalMs).toBeLessThanOrEqual(800);
    expect(high.leadingEdgeHits).toBe(false);
    expect(high.interpDurationSec).toBeGreaterThanOrEqual(0.75);

    // 20인 환경 호스트 코디네이터가 자동으로 고밀집(750ms) 방송 간격을 강제해야 함
    const coord = createOpenFieldHostCoordinator({ selfId: 'p_01', mapId: 'ash_forest' });
    coord.resetMapState({ id: 'ash_forest', isSafeZone: false, monsterSyncMode: 'shared' }, 'p_01', 1000);
    const peers19 = Array.from({ length: 19 }, (_, idx) => ({
      characterId: `p_${String(idx + 2).padStart(2, '0')}`,
      map: 'ash_forest',
      visibilityState: 'visible',
      powerSave: false,
      joinedAt: 1100 + idx * 10,
      lastSeenAt: 2000
    }));
    const verdict = coord.evaluate(peers19, 2000);
    expect(verdict.isHost).toBe(true);
    expect(verdict.throttleTier).toBe('high');
    expect(verdict.broadcastIntervalMs).toBe(high.hostDeltaIntervalMs);
    expect(verdict.hitBatchIntervalMs).toBe(high.hitBatchIntervalMs);
    expect(verdict.interpDurationSec).toBe(high.interpDurationSec);

    const world = {
      monsters: [{ slotId: 0, monsterId: 'orc_warrior', x: 15, y: 15, hp: 180, maxHp: 200, aiState: 'chase', provoked: true }]
    };
    const first = coord.buildBroadcastIfDue(world, 2000);
    expect(first).not.toBeNull();
    expect(first.isFull).toBe(true);

    // 750ms 미만(2500ms, 2700ms)에서는 쓰로틀 차단, 2750ms에서 델타 송신 허용
    world.monsters[0].hp = 150;
    expect(coord.buildBroadcastIfDue(world, 2500)).toBeNull();
    expect(coord.buildBroadcastIfDue(world, 2700)).toBeNull();
    const second = coord.buildBroadcastIfDue(world, 2750);
    expect(second).not.toBeNull();
    expect(second.isFull).toBe(false);
    expect(second.packet.k).toBe(SNAPSHOT_KIND_DELTA);
  });

  it('2) 델타 스냅샷 인코더는 모든 활성 플레이어의 12타일 AOI 바깥 비교전 배회 몬스터를 제외하고, 근접·교전·보스·키프레임 시 무손실 동기화해야 한다', () => {
    const activePlayers = [
      { x: 15.0, y: 15.0 },
      { x: 18.0, y: 16.0 }
    ];
    const baseMobs = [
      // 슬롯 0: 플레이어 근접 교전 몹 (AOI 내부)
      { slotId: 0, monsterId: 'orc_warrior', x: 16.0, y: 15.5, homeX: 16.0, homeY: 15.5, hp: 200, maxHp: 200, aiState: 'idle', provoked: false },
      // 슬롯 1: 플레이어 정지 몹 (변화 없음)
      { slotId: 1, monsterId: 'skeleton_archer', x: 17.0, y: 17.0, homeX: 17.0, homeY: 17.0, hp: 160, maxHp: 160, aiState: 'idle', provoked: false },
      // 슬롯 2: AOI(12타일) 바깥 비교전 배회 몹 -> 델타에서 제외되어야 함
      { slotId: 2, monsterId: 'wolf_kin', x: 42.0, y: 42.0, homeX: 42.0, homeY: 42.0, hp: 240, maxHp: 240, aiState: 'patrol', provoked: false },
      // 슬롯 1000: AOI 바깥이라도 보스 몬스터는 항상 동기화 유지
      { slotId: BOSS_SLOT_BASE, monsterId: 'ember_tomb_lord', x: 40.0, y: 40.0, homeX: 40.0, homeY: 40.0, hp: 4200, maxHp: 4200, aiState: 'patrol', isBoss: true, provoked: false }
    ];

    const fullRes = encodeMonsterSnapshot({
      monsters: baseMobs,
      mapId: 'ash_forest',
      hostId: 'p_01',
      epoch: 1,
      seq: 1,
      ts: 10_000,
      forceFull: true
    });
    expect(fullRes.packet.k).toBe(SNAPSHOT_KIND_FULL);
    expect(fullRes.packet.m).toHaveLength(4);

    // 틱 2: 슬롯 0 교전 피해, 슬롯 1 정지(무변화), 슬롯 2 외곽 배회 이동, 보스 이동
    const tick2Mobs = [
      { ...baseMobs[0], hp: 140, aiState: 'attack', provoked: true, targetActorId: 'p_01' },
      { ...baseMobs[1] },
      { ...baseMobs[2], x: 43.2, y: 42.6 },
      { ...baseMobs[3], x: 39.5, y: 39.8 }
    ];

    const delta1 = encodeMonsterSnapshot({
      monsters: tick2Mobs,
      mapId: 'ash_forest',
      hostId: 'p_01',
      epoch: 1,
      seq: 2,
      ts: 10_750,
      prevBaseline: fullRes.nextBaseline,
      activePlayerPositions: activePlayers,
      aoiRadiusTiles: AOI_RADIUS_TILES
    });

    expect(delta1.packet.k).toBe(SNAPSHOT_KIND_DELTA);
    expect(delta1.culledIdleOutOfAoiCount).toBe(1); // 슬롯 2만 AOI 외곽 비교전 배회로 생략
    const emittedSlots1 = delta1.packet.m.map((t) => t[0]);
    expect(emittedSlots1).toEqual([0, BOSS_SLOT_BASE]); // 슬롯 1(정지) & 슬롯 2(AOI 외곽 비교전) 제외!

    // 틱 3: 플레이어 한 명이 슬롯 2의 12타일 안쪽으로 진입 -> 기준선이 이전 좌표(42.0)로 유지됐으므로 즉시 델타에 포함되어야 함
    const playersApproached = [...activePlayers, { x: 38.0, y: 38.0 }];
    const delta2 = encodeMonsterSnapshot({
      monsters: tick2Mobs,
      mapId: 'ash_forest',
      hostId: 'p_01',
      epoch: 1,
      seq: 3,
      ts: 11_500,
      prevBaseline: delta1.nextBaseline,
      activePlayerPositions: playersApproached,
      aoiRadiusTiles: AOI_RADIUS_TILES
    });

    expect(delta2.culledIdleOutOfAoiCount).toBe(0);
    expect(delta2.packet.m.map((t) => t[0])).toEqual([2]);

    // 수신측 복원 정합성 검증
    let recv = createEmptySnapshotState('ash_forest');
    recv = applyMonsterSnapshot(recv, fullRes.packet).state;
    recv = applyMonsterSnapshot(recv, delta1.packet).state;
    recv = applyMonsterSnapshot(recv, delta2.packet).state;
    const restored = snapshotStateToArrays(recv);
    const restoredWolf = restored.monsters.find((m) => m.slotId === 2);
    expect(restoredWolf.x).toBeCloseTo(43.2, 2);
    expect(restoredWolf.y).toBeCloseTo(42.6, 2);
  });

  it('3) 비호스트 타격 배치기(createMobHitBatcher)는 고밀집에서 다단/광역 타격을 1패킷으로 병합하고, 막타 예측 즉시 플러시 및 맵 이동 잔류 폐기를 보장해야 한다', () => {
    const sent = [];
    let highMode = true;
    const batcher = createMobHitBatcher({
      getIntervalMs: () => (highMode ? 800 : 280),
      getLeadingEdge: () => !highMode,
      onFlush: (pkt) => sent.push(pkt)
    });

    // 고밀집(800ms 윈도우): 삼연사 3타 + 광역 타격이 모두 단일 배치 패킷 1개로 병합되어야 함
    batcher.enqueue({ map: 'ash_forest', attackerId: 'p_elf', slotId: 0, monsterId: 'orc_warrior', dmg: 45, skill: true, crit: false }, 1000);
    batcher.enqueue({ map: 'ash_forest', attackerId: 'p_elf', slotId: 0, monsterId: 'orc_warrior', dmg: 55, skill: true, crit: true, bindSec: 2.5, slowRatio: 0.35 }, 1100);
    batcher.enqueue({ map: 'ash_forest', attackerId: 'p_elf', slotId: 1, monsterId: 'skeleton_archer', dmg: 60, skill: true, stunSec: 2.0 }, 1150);
    expect(sent).toHaveLength(0);
    expect(batcher.flushDue(1700)).toBeNull();

    const flushed = batcher.flushDue(1800);
    expect(flushed).not.toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe('mob_hit_batch');

    const decoded = decodeMobHitBatchPacket(sent[0]);
    expect(decoded).toHaveLength(2);
    const slot0 = decoded.find((h) => h.slotId === 0);
    const slot1 = decoded.find((h) => h.slotId === 1);
    expect(slot0.dmg).toBe(100); // 45 + 55 합산
    expect(slot0.crit).toBe(true);
    expect(slot0.bindSec).toBeCloseTo(2.5, 1);
    expect(slot0.slowRatio).toBeCloseTo(0.35, 2);
    expect(slot1.dmg).toBe(60);
    expect(slot1.stunSec).toBeCloseTo(2.0, 1);

    // 예측 막타(flushImmediate: true)는 고밀집에서도 대기 없이 즉시 송신
    const lethalRes = batcher.enqueue(
      { map: 'ash_forest', attackerId: 'p_elf', slotId: 0, monsterId: 'orc_warrior', dmg: 80, flushImmediate: true },
      1950
    );
    expect(lethalRes.flushed).toBe(true);
    expect(sent).toHaveLength(2);

    // 맵 변경 시 이전 맵 잔류 타격은 자동 폐기되어 크로스맵 오타격이 발생하지 않아야 함
    batcher.enqueue({ map: 'ash_forest', attackerId: 'p_elf', slotId: 5, monsterId: 'orc_warrior', dmg: 30 }, 2100);
    expect(batcher.pendingSize()).toBe(1);
    batcher.enqueue({ map: 'dawn_meadow', attackerId: 'p_elf', slotId: 2, monsterId: 'meadow_hound', dmg: 25 }, 2200);
    const meadowPkt = batcher.flush(2250);
    expect(meadowPkt.map).toBe('dawn_meadow');
    expect(decodeMobHitBatchPacket(meadowPkt).map((h) => h.slotId)).toEqual([2]);
  });

  it('4) 단일 맵 20인 오픈필드 동시 사냥·호스트 중도 이탈 승계·맵 이동 반복 정리가 sim-load-20p 기준을 결정론적으로 통과해야 한다', async () => {
    const simA = await runOpenField20pScenario({ seed: DEFAULT_LOAD_SEED });
    const simB = await runOpenField20pScenario({ seed: DEFAULT_LOAD_SEED });
    expect(simA).toEqual(simB);

    expect(simA.fanoutPerSec).toBeLessThanOrEqual(LOAD_SIM_THRESHOLDS.openFieldMaxFanoutPerSec);
    expect(simA.hostSnapshotFanoutPerSec).toBeLessThanOrEqual(
      LOAD_SIM_THRESHOLDS.openFieldMaxHostSnapshotFanoutPerSec
    );
    expect(simA.openFieldRxReductionPct).toBeGreaterThanOrEqual(
      LOAD_SIM_THRESHOLDS.openFieldRxReductionMinPct
    );
    expect(simA.culledIdleOutOfAoiTuples).toBeGreaterThan(0);
    expect(simA.failoverCount).toBe(2);
    expect(simA.bossHpPreservedOnFailover).toBe(true);
    expect(simA.lostMonstersOnFailover).toBe(0);
    expect(simA.duplicateKills).toBe(0);
    expect(simA.totalRewardSettlements).toBe(simA.totalAuthoritativeKills);
    expect(simA.ghostMonstersAfterHops).toBe(0);
    expect(simA.ghostSubscriptionsAfterHops).toBe(0);
    expect(simA.leakedSubscriptionsAfterDisconnect).toBe(0);

    // 통합 20인 시뮬레이터(기존 6종 + 오픈필드 3종 = 9종) 전수 통과 확인
    const full = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });
    expect(full.allPassed).toBe(true);
    expect(full.checks.openFieldFanoutAndRxBudget.passed).toBe(true);
    expect(full.checks.openFieldFailoverIntegrity.passed).toBe(true);
    expect(full.checks.openFieldZeroGhostCleanup.passed).toBe(true);
  });
});
