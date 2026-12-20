import { describe, it, expect } from 'vitest';
import {
  DEFAULT_LOAD_SEED,
  LOAD_SIM_THRESHOLDS,
  runLoadSimulation20p,
  formatLoadReport,
  runLoadSimCli
} from '../../scripts/sim-load-20p.mjs';
import {
  WORLD_MAX_CAPACITY,
  ACTIVE_SESSION_TTL_SECONDS,
  RANKING_MAX_LIMIT,
  evaluateRoomEntryCapacity,
  clampRankingLimit
} from '../../src/core/rules.js';
import {
  AOI_RADIUS_TILES,
  isWithinAoiRadius,
  resolveAdaptiveThrottleProfile
} from '../../src/net/netConfig.js';

describe('Stage 9 — 20-player load simulation & integrated regression (P9-5)', () => {
  it('runs deterministically with the fixed seed and passes all Stage 9 checks', async () => {
    const runA = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });
    const runB = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });

    expect(runA).toEqual(runB);
    expect(runA.allPassed).toBe(true);
    expect(runA.seed).toBe(DEFAULT_LOAD_SEED);

    const reportText = formatLoadReport(runA, { checkMode: true });
    expect(reportText).toContain('20인 동시접속 부하 시뮬레이션 리포트');
    expect(reportText).toContain('capacity20AndRoomFull');
    expect(reportText).toContain('zeroHandoffLeaks');
  });

  it('enforces 20-player capacity, rejects 21st with ROOM_FULL, allows reconnect & 90s expiry re-entry, and clamps ranking to 20', async () => {
    const res = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });

    expect(res.capacity.passed).toBe(true);
    expect(res.capacity.maxCapacity).toBe(WORLD_MAX_CAPACITY);
    expect(res.capacity.admitted20).toBe(20);
    expect(res.capacity.reject21Code).toBe('ROOM_FULL');
    expect(res.capacity.reconnectAllowed).toBe(true);
    expect(res.capacity.admittedAfter90sExpiry).toBe(true);
    expect(res.capacity.rankingClampedLimit).toBe(RANKING_MAX_LIMIT);
    expect(res.capacity.rankingRowsReturned).toBe(20);
    expect(res.checks.capacity20AndRoomFull.passed).toBe(true);
  });

  it('achieves significant RX message and AOI render reduction across multi-map 20-player distribution', async () => {
    const res = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });

    expect(res.multiMap.playerCount).toBe(20);
    expect(res.multiMap.optimizedRxPerSec).toBeLessThan(res.multiMap.baselineRxPerSec);
    expect(res.multiMap.rxReductionPct).toBeGreaterThanOrEqual(
      LOAD_SIM_THRESHOLDS.multiMapRxReductionMinPct
    );
    expect(res.multiMap.avgRenderedPeers).toBeLessThan(res.multiMap.baselineRenderPeers);
    expect(res.multiMap.renderReductionPct).toBeGreaterThanOrEqual(
      LOAD_SIM_THRESHOLDS.multiMapRenderReductionMinPct
    );
    expect(res.checks.multiMapRxReduction.passed).toBe(true);
    expect(res.checks.multiMapRenderReduction.passed).toBe(true);
  });

  it('engages high-density adaptive throttle, priority bypass flush, and 12-tile AOI render/FX culling in a 20-player single map', async () => {
    const res = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });

    expect(res.denseSingleMap.playerCount).toBe(20);
    expect(res.denseSingleMap.denseAllHighTier).toBe(true);
    expect(res.denseSingleMap.tiersUsed).toContain('high');
    expect(res.denseSingleMap.interpDelaysUsed).toContain(320);
    expect(res.denseSingleMap.priorityEventsSent).toBeGreaterThan(0);
    expect(res.denseSingleMap.rxReductionPct).toBeGreaterThanOrEqual(
      LOAD_SIM_THRESHOLDS.denseSingleMapRxReductionMinPct
    );
    expect(res.denseSingleMap.renderReductionPct).toBeGreaterThanOrEqual(
      LOAD_SIM_THRESHOLDS.denseSingleMapRenderReductionMinPct
    );
    expect(res.denseSingleMap.fxCulledOutOfAoi).toBeGreaterThan(0);
    expect(res.checks.denseSingleMapRxReduction.passed).toBe(true);
    expect(res.checks.denseSingleMapRenderReduction.passed).toBe(true);
  });

  it('leaves zero ghost subscriptions, zero residual cross-map entities, zero ghost listeners, and zero disconnect leaks under rapid map handoff stress', async () => {
    const res = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });

    expect(res.handoffStress.totalMapTransitions).toBeGreaterThanOrEqual(80);
    expect(res.handoffStress.supersededTransitions).toBeGreaterThan(0);
    expect(res.handoffStress.actualActiveSubscriptions).toBe(
      res.handoffStress.expectedActiveSubscriptions
    );
    expect(res.handoffStress.ghostSubscriptions).toBe(0);
    expect(res.handoffStress.residualCrossMapEntities).toBe(0);
    expect(res.handoffStress.ghostListeners).toBe(0);
    expect(res.handoffStress.leakedAfterDisconnect).toBe(0);
    expect(res.checks.zeroHandoffLeaks.passed).toBe(true);
  });

  it('keeps P9-1..P9-4 core contracts aligned across capacity, AOI, ranking, and adaptive throttle tiers', () => {
    const now = 2_000_000;
    const active20 = Array.from({ length: 20 }, (_, i) => ({
      characterId: `p_${i + 1}`,
      lastSeenAt: now - 10_000,
      expiresAt: now + 3_600_000
    }));
    const fullCheck = evaluateRoomEntryCapacity({
      sessions: active20,
      candidateCharacterId: 'p_21',
      nowMs: now,
      maxCapacity: WORLD_MAX_CAPACITY,
      ttlSec: ACTIVE_SESSION_TTL_SECONDS
    });
    expect(fullCheck.allowed).toBe(false);
    expect(fullCheck.code).toBe('ROOM_FULL');

    expect(clampRankingLimit(99)).toBe(20);
    expect(AOI_RADIUS_TILES).toBe(12);
    expect(isWithinAoiRadius({ x: 10, y: 10 }, { x: 22, y: 10 }, AOI_RADIUS_TILES)).toBe(true);
    expect(isWithinAoiRadius({ x: 10, y: 10 }, { x: 23, y: 10 }, AOI_RADIUS_TILES)).toBe(false);

    const low = resolveAdaptiveThrottleProfile(4);
    const med = resolveAdaptiveThrottleProfile(10);
    const high = resolveAdaptiveThrottleProfile(20);
    expect(low.id).toBe('low');
    expect(med.id).toBe('medium');
    expect(high.id).toBe('high');
    expect(low.moveIntervalMs).toBeLessThan(med.moveIntervalMs);
    expect(med.moveIntervalMs).toBeLessThan(high.moveIntervalMs);
    expect(high.interpDelayMs).toBeGreaterThan(med.interpDelayMs);
  });

  it('executes CLI --check --json cleanly with exitCode 0 and valid JSON payload', async () => {
    const out = [];
    const err = [];
    const cliResult = await runLoadSimCli(['--check', '--json'], {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line)
    });

    expect(cliResult.exitCode).toBe(0);
    expect(err).toEqual([]);
    const parsed = JSON.parse(out.join('\n'));
    expect(parsed.allPassed).toBe(true);
    expect(parsed.capacity.reject21Code).toBe('ROOM_FULL');
    expect(parsed.handoffStress.ghostSubscriptions).toBe(0);
    expect(parsed.handoffStress.leakedAfterDisconnect).toBe(0);
  });
});
