#!/usr/bin/env node
/* ==========================================================================
   sim-load-20p.mjs - 발트라 연대기 Stage 9 (20인 동시접속) 결정론적 부하 시뮬레이터 CLI
   - 외부 의존성 0건 (순수 Node.js + Mulberry32 고정 시드 PRNG + 실코드 모듈 직접 검증)
   - 검증 범위:
     1) 20인 정원 상한 · 21번째 ROOM_FULL 거부 · 90초 만료 재진입 · 랭킹 20위 클램프 (P9-1)
     2) 다중 맵 분산(6개 맵) 20인 이동·전투 시 N×N 대비 초당 수신 메시지·렌더 대상 절감 (P9-2/3/4)
     3) 단일 맵 20인 밀집(ash_forest) 고밀집 적응형 스로틀(350ms)·320ms 보간창·AOI 컬링 검증 (P9-3/4)
     4) 20인 빠른 연속 맵 전환(120회, 경합 포함) 후 고스트 구독·잔류 엔티티·종료 누수 0건 검증 (P9-2)
   - 기본 모드: 기준선 리포트 출력 후 exit 0 / --check 모드: 기준 미달 시 exit 1
   ========================================================================== */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  WORLD_MAX_CAPACITY,
  ACTIVE_SESSION_TTL_SECONDS,
  ACTIVE_SESSION_TTL_MS,
  RANKING_MAX_LIMIT,
  evaluateRoomEntryCapacity,
  clampRankingLimit,
  sliceTopRankings
} from '../src/core/rules.js';
import {
  AOI_RADIUS_TILES,
  NET_CONFIG,
  isWithinAoiRadius,
  resolveAdaptiveThrottleProfile
} from '../src/net/netConfig.js';
import { createRealtimeClient } from '../src/net/realtime.js';
import { createPresenceManager } from '../src/net/presence.js';
import { createRemotePlayersTracker } from '../src/game/remotePlayers.js';
import { createCombatFxManager } from '../src/gfx/combatFx.js';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));

export const DEFAULT_LOAD_SEED = 20260920;

export const MAP_POOL = Object.freeze([
  'whisper_isle',
  'dawn_meadow',
  'ash_forest',
  'waveend_isle',
  'scale_valley',
  'hellfire_plain'
]);

export const LOAD_SIM_THRESHOLDS = Object.freeze({
  multiMapRxReductionMinPct: 75.0,
  multiMapRenderReductionMinPct: 70.0,
  denseSingleMapRxReductionMinPct: 45.0,
  denseSingleMapRenderReductionMinPct: 25.0,
  maxGhostSubscriptions: 0,
  maxResidualCrossMapEntities: 0,
  maxLeakedAfterDisconnect: 0
});

export function createSeededRng(seed = DEFAULT_LOAD_SEED) {
  let state = (Number(seed) >>> 0) || DEFAULT_LOAD_SEED;
  return function nextRand() {
    state = (state + 0x6d2b79f5) >>> 0;
    let r = Math.imul(state ^ (state >>> 15), 1 | state);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function createHeadlessRealtimeBroker() {
  const topics = new Map();
  let totalBroadcastTx = 0;
  let totalBroadcastRx = 0;
  let moveBroadcastTx = 0;
  let moveBroadcastRx = 0;
  let fxBroadcastTx = 0;
  let fxBroadcastRx = 0;

  function ensureTopic(topicName) {
    if (!topics.has(topicName)) {
      topics.set(topicName, {
        subscribers: new Set(),
        presenceByKey: new Map()
      });
    }
    return topics.get(topicName);
  }

  function clonePresenceState(presenceByKey) {
    const out = {};
    for (const [key, metas] of presenceByKey.entries()) {
      if (Array.isArray(metas) && metas.length > 0) {
        out[key] = metas.map((m) => ({ ...m }));
      }
    }
    return out;
  }

  function resetCounters() {
    totalBroadcastTx = 0;
    totalBroadcastRx = 0;
    moveBroadcastTx = 0;
    moveBroadcastRx = 0;
    fxBroadcastTx = 0;
    fxBroadcastRx = 0;
  }

  function getCounters() {
    return {
      totalBroadcastTx,
      totalBroadcastRx,
      moveBroadcastTx,
      moveBroadcastRx,
      fxBroadcastTx,
      fxBroadcastRx
    };
  }

  function getTotalActiveSubscriptions() {
    let count = 0;
    for (const room of topics.values()) {
      count += room.subscribers.size;
    }
    return count;
  }

  function getActiveTopicBreakdown() {
    const list = [];
    for (const [topic, room] of topics.entries()) {
      if (room.subscribers.size > 0) {
        list.push({ topic, subscribers: room.subscribers.size });
      }
    }
    return list;
  }

  function createClientFn() {
    const ownedChannels = new Set();

    function channel(topicName, opts = {}) {
      const presenceKey = String(opts?.config?.presence?.key ?? 'anon');
      const broadcastHandlers = new Map();
      const presenceHandlers = new Map();
      let subscribeCb = null;
      let isSubscribed = false;
      let isRemoved = false;

      const ch = {
        topic: topicName,
        subTopic: topicName,
        on(type, filter, handler) {
          const ev = String(filter?.event || '*');
          if (type === 'broadcast') {
            if (!broadcastHandlers.has(ev)) broadcastHandlers.set(ev, []);
            broadcastHandlers.get(ev).push(handler);
          } else if (type === 'presence') {
            if (!presenceHandlers.has(ev)) presenceHandlers.set(ev, []);
            presenceHandlers.get(ev).push(handler);
          }
          return ch;
        },
        _deliverBroadcast(event, payload) {
          if (!isSubscribed || isRemoved) return;
          const fns = broadcastHandlers.get(event) || [];
          for (let i = 0; i < fns.length; i += 1) {
            fns[i]({ type: 'broadcast', event, payload: { ...payload } });
          }
        },
        _deliverPresence(event, payload) {
          if (!isSubscribed || isRemoved) return;
          const fns = presenceHandlers.get(event) || [];
          for (let i = 0; i < fns.length; i += 1) {
            fns[i](payload);
          }
        },
        subscribe(cb) {
          subscribeCb = cb;
          queueMicrotask(() => {
            if (isRemoved) return;
            isSubscribed = true;
            ensureTopic(topicName).subscribers.add(ch);
            if (typeof subscribeCb === 'function') subscribeCb('SUBSCRIBED');
            ch._deliverPresence('sync', {});
          });
          return ch;
        },
        async send({ type, event, payload } = {}) {
          if (!isSubscribed || isRemoved) return 'error';
          if (type === 'broadcast') {
            totalBroadcastTx += 1;
            if (event === 'move') moveBroadcastTx += 1;
            if (event === 'fx') fxBroadcastTx += 1;

            const room = ensureTopic(topicName);
            for (const peerCh of Array.from(room.subscribers)) {
              if (peerCh !== ch) {
                totalBroadcastRx += 1;
                if (event === 'move') moveBroadcastRx += 1;
                if (event === 'fx') fxBroadcastRx += 1;
                peerCh._deliverBroadcast(event, payload);
              }
            }
          }
          return 'ok';
        },
        async track(meta = {}) {
          if (!isSubscribed || isRemoved) return 'error';
          const room = ensureTopic(topicName);
          room.presenceByKey.set(presenceKey, [{ ...meta }]);
          for (const peerCh of Array.from(room.subscribers)) {
            peerCh._deliverPresence('join', { key: presenceKey, newPresences: [{ ...meta }] });
            peerCh._deliverPresence('sync', {});
          }
          return 'ok';
        },
        async untrack() {
          const room = ensureTopic(topicName);
          const existed = room.presenceByKey.delete(presenceKey);
          if (existed) {
            for (const peerCh of Array.from(room.subscribers)) {
              if (peerCh !== ch) {
                peerCh._deliverPresence('leave', { key: presenceKey, leftPresences: [] });
                peerCh._deliverPresence('sync', {});
              }
            }
          }
          return 'ok';
        },
        presenceState() {
          const room = topics.get(topicName);
          return room ? clonePresenceState(room.presenceByKey) : {};
        },
        async unsubscribe() {
          isSubscribed = false;
          isRemoved = true;
          ownedChannels.delete(ch);
          const room = topics.get(topicName);
          if (room) {
            room.subscribers.delete(ch);
            room.presenceByKey.delete(presenceKey);
            for (const peerCh of Array.from(room.subscribers)) {
              peerCh._deliverPresence('sync', {});
            }
          }
          if (typeof subscribeCb === 'function') subscribeCb('CLOSED');
          return 'ok';
        },
        teardown() {
          isSubscribed = false;
          isRemoved = true;
        }
      };

      ownedChannels.add(ch);
      return ch;
    }

    async function removeChannel(ch) {
      if (!ch) return 'ok';
      return ch.unsubscribe();
    }

    async function removeAllChannels() {
      const list = Array.from(ownedChannels);
      ownedChannels.clear();
      await Promise.all(list.map((ch) => ch.unsubscribe()));
      return [];
    }

    return { channel, removeChannel, removeAllChannels };
  }

  return {
    createClientFn,
    resetCounters,
    getCounters,
    getTotalActiveSubscriptions,
    getActiveTopicBreakdown
  };
}

function runCapacityScenario() {
  const baseNow = 1_000_000;
  const sessions = [];
  let admitted20 = 0;

  for (let i = 1; i <= WORLD_MAX_CAPACITY; i += 1) {
    const cid = `sim_char_${String(i).padStart(2, '0')}`;
    const gate = evaluateRoomEntryCapacity({
      sessions,
      candidateCharacterId: cid,
      nowMs: baseNow,
      maxCapacity: WORLD_MAX_CAPACITY,
      ttlSec: ACTIVE_SESSION_TTL_SECONDS
    });
    if (gate.allowed) {
      admitted20 += 1;
      sessions.push({
        characterId: cid,
        lastSeenAt: baseNow,
        expiresAt: baseNow + 86_400_000
      });
    }
  }

  const reject21 = evaluateRoomEntryCapacity({
    sessions,
    candidateCharacterId: 'sim_char_21',
    nowMs: baseNow + 500,
    maxCapacity: WORLD_MAX_CAPACITY,
    ttlSec: ACTIVE_SESSION_TTL_SECONDS
  });

  const reconnect01 = evaluateRoomEntryCapacity({
    sessions,
    candidateCharacterId: 'sim_char_01',
    nowMs: baseNow + 1000,
    maxCapacity: WORLD_MAX_CAPACITY,
    ttlSec: ACTIVE_SESSION_TTL_SECONDS
  });

  // 20번 세션이 90초 초과 비활성 상태가 된 직후 21번 신규 진입 허용 검증
  sessions[19].lastSeenAt = baseNow - ACTIVE_SESSION_TTL_MS - 1;
  const admitAfterExpiry = evaluateRoomEntryCapacity({
    sessions,
    candidateCharacterId: 'sim_char_21',
    nowMs: baseNow,
    maxCapacity: WORLD_MAX_CAPACITY,
    ttlSec: ACTIVE_SESSION_TTL_SECONDS
  });

  const mockRankingSource = Array.from({ length: 26 }, (_, idx) => ({
    name: `용사${idx + 1}`,
    level: 40 - (idx % 20),
    power_score: 6500 - idx * 120
  }));
  const clampedLimit = clampRankingLimit(50);
  const topRankings = sliceTopRankings(mockRankingSource, 50);

  const passed =
    admitted20 === WORLD_MAX_CAPACITY &&
    reject21.allowed === false &&
    reject21.code === 'ROOM_FULL' &&
    reconnect01.allowed === true &&
    reconnect01.isReconnect === true &&
    admitAfterExpiry.allowed === true &&
    admitAfterExpiry.activeBefore === WORLD_MAX_CAPACITY - 1 &&
    admitAfterExpiry.activeCount === WORLD_MAX_CAPACITY &&
    clampedLimit === RANKING_MAX_LIMIT &&
    topRankings.length === RANKING_MAX_LIMIT;

  return {
    passed,
    maxCapacity: WORLD_MAX_CAPACITY,
    admitted20,
    reject21Code: reject21.code,
    reconnectAllowed: reconnect01.allowed && reconnect01.isReconnect,
    admittedAfter90sExpiry: admitAfterExpiry.allowed,
    rankingClampedLimit: clampedLimit,
    rankingRowsReturned: topRankings.length
  };
}

function createVirtualAgent(index, broker, roomCode, initialMap, x, y, isIdle) {
  const id = `sim_p${String(index + 1).padStart(2, '0')}`;
  const rt = createRealtimeClient({ createClientFn: broker.createClientFn });
  const pr = createPresenceManager(rt);
  const tracker = createRemotePlayersTracker();
  const fxMgr = createCombatFxManager({ aoiRadiusTiles: AOI_RADIUS_TILES });

  const agent = {
    id,
    name: `모험가${index + 1}`,
    classId: ['knight', 'elf', 'wizard', 'dark'][index % 4],
    level: 15 + (index % 25),
    map: initialMap,
    x,
    y,
    dir: 1,
    anim: isIdle ? 'idle' : 'walk',
    isIdle,
    vx: 0,
    vy: 0,
    rt,
    pr,
    tracker,
    fxMgr,
    fxReceivedInAoi: 0,
    fxCulledOutOfAoi: 0,
    ghostMapEvents: 0
  };

  rt.on('move', (pkt) => {
    if (!pkt) return;
    if (pkt.map && pkt.map !== agent.map) {
      agent.ghostMapEvents += 1;
      return;
    }
    tracker.onMovePacket(pkt, agent.id, Number(pkt.ts || 0));
  });

  rt.on('fx', (pkt) => {
    if (!pkt || String(pkt.id || '') === agent.id) return;
    if (pkt.map && pkt.map !== agent.map) {
      agent.ghostMapEvents += 1;
      return;
    }
    if (isWithinAoiRadius(agent, { x: Number(pkt.x), y: Number(pkt.y) }, AOI_RADIUS_TILES)) {
      agent.fxReceivedInAoi += 1;
      fxMgr.spawnHitEffect({ type: 'skill', wx: Number(pkt.x), wy: Number(pkt.y), aoiOrigin: agent });
    } else {
      agent.fxCulledOutOfAoi += 1;
    }
  });

  pr.onChange((list) => {
    tracker.syncFromPresence(list, agent.id);
  });

  return agent;
}

const IDENTITY_PROJECTOR = (x, y) => ({ sx: 500 + x * 4, sy: 500 + y * 4, ix: x, iy: y });
const DUMMY_CTX = { canvas: { width: 2400, height: 1600 } };

async function runTickWindowScenario({
  agents,
  broker,
  rng,
  durationSec = 10,
  stepMs = 100,
  startNowMs = 100_000
}) {
  broker.resetCounters();
  for (const a of agents) {
    a.fxReceivedInAoi = 0;
    a.fxCulledOutOfAoi = 0;
    a.tracker.setAoiOrigin(a, AOI_RADIUS_TILES, startNowMs);
    a.fxMgr.setAoiOrigin(a, AOI_RADIUS_TILES);
  }

  const totalTicks = Math.round((durationSec * 1000) / stepMs);
  let fxEventsGenerated = 0;
  let priorityEventsSent = 0;
  let attackPrioritySent = 0;
  let castPrioritySent = 0;
  let totalRenderedPeersSamples = 0;
  let renderSampleCount = 0;
  const observedActionFamilies = { idle: 0, move: 0, attack: 0, cast: 0 };

  // 각 에이전트별 앵커 초기화 + 현재 맵 밀집도 반영
  const mapCounts = new Map();
  for (const a of agents) {
    mapCounts.set(a.map, (mapCounts.get(a.map) || 0) + 1);
  }
  for (const a of agents) {
    const density = mapCounts.get(a.map) || 1;
    a.rt.setDensity(density);
    a.tracker.setDensity(density);
    a.rt.sendMove(
      {
        name: a.name,
        classId: a.classId,
        level: a.level,
        map: a.map,
        x: a.x,
        y: a.y,
        dir: a.dir,
        anim: a.anim
      },
      startNowMs
    );
  }

  for (let tick = 1; tick <= totalTicks; tick += 1) {
    const nowMs = startNowMs + tick * stepMs;

    for (let i = 0; i < agents.length; i += 1) {
      const a = agents[i];

      if (!a.isIdle) {
        // 60% 구간 이동, 40% 구간 정지 휴식(실제 플레이 사냥·채팅 정지 패턴 반영)
        const cyclePos = (tick + i * 7) % 25;
        if (cyclePos < 15) {
          const ang = ((tick * 0.27 + i * 1.13) % (Math.PI * 2));
          const stepDist = 0.22 + rng() * 0.14;
          const nextX = Math.max(2, Math.min(34, a.x + Math.cos(ang) * stepDist));
          const nextY = Math.max(2, Math.min(34, a.y + Math.sin(ang) * stepDist));
          a.dir = nextX >= a.x ? 1 : -1;
          a.x = Number(nextX.toFixed(2));
          a.y = Number(nextY.toFixed(2));
          a.anim = 'walk';
        } else {
          a.anim = 'idle';
        }
      } else {
        a.anim = 'idle';
      }

      a.rt.sendMove(
        {
          name: a.name,
          classId: a.classId,
          level: a.level,
          map: a.map,
          x: a.x,
          y: a.y,
          dir: a.dir,
          anim: a.anim
        },
        nowMs
      );

      // 주기적 물리공격(attack) · 마법시전(cast) 혼합 핵심 이벤트(Priority Bypass + FX) 발생 (약 2.5초마다 1회)
      if (!a.isIdle && (tick + i * 3) % 25 === 5) {
        const isCastAction = a.classId === 'wizard' || (a.classId === 'elf' && tick % 2 === 1);
        const eventReason = isCastAction ? 'cast' : 'attack';
        const eventAnim = isCastAction ? 'cast' : 'attack';
        const flushed = a.rt.flushPriorityEvent(
          eventReason,
          {
            name: a.name,
            classId: a.classId,
            level: a.level,
            map: a.map,
            x: a.x,
            y: a.y,
            dir: a.dir,
            anim: eventAnim
          },
          nowMs + 5
        );
        if (flushed) {
          priorityEventsSent += 1;
          if (isCastAction) castPrioritySent += 1;
          else attackPrioritySent += 1;
        }

        const sentFx = a.rt.sendFx({
          id: a.id,
          type: 'burst',
          map: a.map,
          x: a.x,
          y: a.y,
          color: isCastAction ? '#fb923c' : '#fde047'
        });
        if (sentFx) fxEventsGenerated += 1;
      }
    }

    // 5틱(0.5초)마다 전 에이전트의 AOI 렌더 컬링 대상 수 및 3계열 액션 분포 계측
    if (tick % 5 === 0) {
      for (let i = 0; i < agents.length; i += 1) {
        const a = agents[i];
        a.tracker.update(stepMs / 1000, nowMs, { origin: a, radius: AOI_RADIUS_TILES });
        const renderables = a.tracker.collectRenderables(
          a.map,
          IDENTITY_PROJECTOR,
          DUMMY_CTX,
          nowMs,
          { origin: a, radius: AOI_RADIUS_TILES }
        );
        for (let rIdx = 0; rIdx < renderables.length; rIdx += 1) {
          const ak = renderables[rIdx].actionKey || 'idle';
          if (ak in observedActionFamilies) observedActionFamilies[ak] += 1;
        }
        totalRenderedPeersSamples += renderables.length;
        renderSampleCount += 1;
      }
    }
  }

  const counters = broker.getCounters();
  const n = agents.length;
  // 무최적화 단순 N×N 기준선: 20인 전원 단일 전역 채널에서 6Hz 고정 이동 브로드캐스트 + 동일 스킬 FX 전파
  const baselineMoveTxPerSec = n * NET_CONFIG.MOVE_HZ;
  const fxTxPerSec = fxEventsGenerated / durationSec;
  const baselineRxPerSec = (baselineMoveTxPerSec + fxTxPerSec) * (n - 1);
  const optimizedRxPerSec = (counters.moveBroadcastRx + counters.fxBroadcastRx) / durationSec;
  const rxReductionPct =
    baselineRxPerSec > 0
      ? Number((((baselineRxPerSec - optimizedRxPerSec) / baselineRxPerSec) * 100).toFixed(2))
      : 0;

  const baselineRenderPeers = n - 1;
  const avgRenderedPeers =
    renderSampleCount > 0 ? totalRenderedPeersSamples / renderSampleCount : 0;
  const renderReductionPct = Number(
    (((baselineRenderPeers - avgRenderedPeers) / baselineRenderPeers) * 100).toFixed(2)
  );

  const totalFxInAoi = agents.reduce((acc, a) => acc + a.fxReceivedInAoi, 0);
  const totalFxCulled = agents.reduce((acc, a) => acc + a.fxCulledOutOfAoi, 0);
  const fxTotalSeen = totalFxInAoi + totalFxCulled;
  const fxCulledPct = fxTotalSeen > 0 ? Number(((totalFxCulled / fxTotalSeen) * 100).toFixed(2)) : 0;

  const tiersUsed = Array.from(new Set(agents.map((a) => a.rt.getThrottleState().tier))).sort();
  const interpDelaysUsed = Array.from(
    new Set(agents.map((a) => a.tracker.getInterpWindow().interpDelayMs))
  ).sort((a, b) => a - b);

  return {
    durationSec,
    playerCount: n,
    baselineRxPerSec: Number(baselineRxPerSec.toFixed(2)),
    optimizedRxPerSec: Number(optimizedRxPerSec.toFixed(2)),
    rxReductionPct,
    baselineRenderPeers,
    avgRenderedPeers: Number(avgRenderedPeers.toFixed(2)),
    renderReductionPct,
    priorityEventsSent,
    attackPrioritySent,
    castPrioritySent,
    observedActionFamilies,
    fxEventsGenerated,
    fxInAoi: totalFxInAoi,
    fxCulledOutOfAoi: totalFxCulled,
    fxCulledPct,
    tiersUsed,
    interpDelaysUsed
  };
}

export async function runLoadSimulation20p({
  seed = DEFAULT_LOAD_SEED,
  durationSec = 10
} = {}) {
  const rng = createSeededRng(seed);
  const roomCode = 'sim20p';

  // 1) 정원 상한(20인) · ROOM_FULL · 90초 만료 재진입 · 랭킹 20위 클램프 검증
  const capacity = runCapacityScenario();

  // 2) 다중 맵 분산 (6개 맵에 20인 배치) 시뮬레이션
  const broker = createHeadlessRealtimeBroker();
  const agents = [];
  for (let i = 0; i < WORLD_MAX_CAPACITY; i += 1) {
    const mapId = MAP_POOL[i % MAP_POOL.length];
    const x = Number((6 + (i % 5) * 6 + rng() * 1.5).toFixed(2));
    const y = Number((6 + Math.floor(i / 5) * 6 + rng() * 1.5).toFixed(2));
    const isIdle = i % 3 === 0; // 약 33% 정지 대기(마을 정비/채팅)
    agents.push(createVirtualAgent(i, broker, roomCode, mapId, x, y, isIdle));
  }

  await Promise.all(
    agents.map(async (a) => {
      const profile = {
        name: a.name,
        classId: a.classId,
        level: a.level,
        map: a.map,
        x: a.x,
        y: a.y,
        dir: a.dir,
        anim: a.anim
      };
      await a.rt.connectRoom({ roomCode, mapId: a.map, characterId: a.id, profile });
      a.tracker.handoffToMap(a.map);
      a.pr.attach({ roomCode, mapId: a.map, characterId: a.id, initialProfile: profile });
    })
  );

  const multiMap = await runTickWindowScenario({
    agents,
    broker,
    rng,
    durationSec,
    stepMs: 100,
    startNowMs: 100_000
  });

  // 3) 단일 맵 20인 밀집 (전원 ash_forest 진입: 서쪽/동쪽 사냥터 2클러스터 분산, 거리 > 12타일)
  await Promise.all(
    agents.map(async (a, idx) => {
      const inWestCluster = idx < 10;
      const targetX = inWestCluster ? 6 + (idx % 4) * 1.8 : 26 + ((idx - 10) % 4) * 1.8;
      const targetY = inWestCluster ? 8 + Math.floor(idx / 4) * 1.8 : 24 + Math.floor((idx - 10) / 4) * 1.8;
      a.map = 'ash_forest';
      a.x = Number(targetX.toFixed(2));
      a.y = Number(targetY.toFixed(2));
      a.tracker.handoffToMap('ash_forest');
      const profile = {
        name: a.name,
        classId: a.classId,
        level: a.level,
        map: 'ash_forest',
        x: a.x,
        y: a.y,
        dir: a.dir,
        anim: a.anim
      };
      await a.rt.switchMap('ash_forest', profile);
    })
  );

  const denseSingleMap = await runTickWindowScenario({
    agents,
    broker,
    rng,
    durationSec,
    stepMs: 100,
    startNowMs: 200_000
  });

  const highProfile = resolveAdaptiveThrottleProfile(20);
  const denseAllHighTier = agents.every(
    (a) =>
      a.rt.getThrottleState().tier === 'high' &&
      a.rt.getThrottleState().moveIntervalMs === highProfile.moveIntervalMs &&
      a.tracker.getInterpWindow().interpDelayMs === highProfile.interpDelayMs
  );

  // 4) 연속 맵 전환 스트레스 (20인 × 4회 = 80회 전환, 빠른 연속 이중 점프 경합 포함)
  let totalMapTransitions = 0;
  let supersededTransitions = 0;
  for (let round = 0; round < 3; round += 1) {
    const hopPromises = agents.map(async (a, idx) => {
      const intermediateMap = MAP_POOL[(idx + round * 2 + 1) % MAP_POOL.length];
      const finalMap = MAP_POOL[(idx + round * 2 + 2) % MAP_POOL.length];
      a.map = finalMap;
      a.tracker.handoffToMap(intermediateMap);
      const pIntermediate = a.rt.switchMap(intermediateMap, {
        name: a.name,
        map: intermediateMap,
        x: 10,
        y: 10
      });
      a.tracker.handoffToMap(finalMap);
      const pFinal = a.rt.switchMap(finalMap, {
        name: a.name,
        map: finalMap,
        x: 14,
        y: 14
      });
      totalMapTransitions += 2;
      const [r1, r2] = await Promise.all([pIntermediate, pFinal]);
      if (r1?.code === 'SUPERSEDED') supersededTransitions += 1;
      return r2;
    });
    await Promise.all(hopPromises);
  }

  // 최종 안정 상태에서 구독 수 및 잔류 엔티티 감사
  // 기대 구독: 에이전트 20명 × (룸 전역 2채널 + 현재 맵 4채널) = 120
  const expectedActiveSubscriptions = WORLD_MAX_CAPACITY * 6;
  const actualActiveSubscriptions = broker.getTotalActiveSubscriptions();
  const ghostSubscriptions = Math.max(0, actualActiveSubscriptions - expectedActiveSubscriptions);

  let residualCrossMapEntities = 0;
  let ghostListeners = 0;
  for (const a of agents) {
    ghostListeners += a.ghostMapEvents;
    const online = a.pr.getOnlineList();
    for (const p of online) {
      if (p.map !== a.map) residualCrossMapEntities += 1;
    }
    if (a.tracker.getActiveMap() !== a.map) {
      residualCrossMapEntities += 1;
    }
    if (a.rt.getCurrentMapId() !== a.map) {
      ghostListeners += 1;
    }
  }

  // 전원 연결 해제 후 누수 검사
  await Promise.all(
    agents.map(async (a) => {
      a.pr.detach();
      a.tracker.clear();
      await a.rt.disconnectRoom();
    })
  );
  const leakedAfterDisconnect = broker.getTotalActiveSubscriptions();

  const handoffStress = {
    totalMapTransitions,
    supersededTransitions,
    expectedActiveSubscriptions,
    actualActiveSubscriptions,
    ghostSubscriptions,
    residualCrossMapEntities,
    ghostListeners,
    leakedAfterDisconnect
  };

  // 자동 판정표 구성
  const checks = {
    capacity20AndRoomFull: {
      passed: capacity.passed,
      detail: `admitted=${capacity.admitted20}/20, 21st=${capacity.reject21Code}, after90s=${capacity.admittedAfter90sExpiry}, rankLimit=${capacity.rankingClampedLimit}`
    },
    multiMapRxReduction: {
      passed: multiMap.rxReductionPct >= LOAD_SIM_THRESHOLDS.multiMapRxReductionMinPct,
      value: multiMap.rxReductionPct,
      min: LOAD_SIM_THRESHOLDS.multiMapRxReductionMinPct,
      detail: `${multiMap.baselineRxPerSec} -> ${multiMap.optimizedRxPerSec} msg/s (-${multiMap.rxReductionPct}%)`
    },
    multiMapRenderReduction: {
      passed: multiMap.renderReductionPct >= LOAD_SIM_THRESHOLDS.multiMapRenderReductionMinPct,
      value: multiMap.renderReductionPct,
      min: LOAD_SIM_THRESHOLDS.multiMapRenderReductionMinPct,
      detail: `${multiMap.baselineRenderPeers} -> ${multiMap.avgRenderedPeers} peers (-${multiMap.renderReductionPct}%)`
    },
    denseSingleMapRxReduction: {
      passed:
        denseSingleMap.rxReductionPct >= LOAD_SIM_THRESHOLDS.denseSingleMapRxReductionMinPct &&
        denseAllHighTier &&
        denseSingleMap.priorityEventsSent > 0,
      value: denseSingleMap.rxReductionPct,
      min: LOAD_SIM_THRESHOLDS.denseSingleMapRxReductionMinPct,
      detail: `${denseSingleMap.baselineRxPerSec} -> ${denseSingleMap.optimizedRxPerSec} msg/s (-${denseSingleMap.rxReductionPct}%), highTier=${denseAllHighTier}, priorityFlushes=${denseSingleMap.priorityEventsSent}`
    },
    denseSingleMapRenderReduction: {
      passed:
        denseSingleMap.renderReductionPct >=
        LOAD_SIM_THRESHOLDS.denseSingleMapRenderReductionMinPct,
      value: denseSingleMap.renderReductionPct,
      min: LOAD_SIM_THRESHOLDS.denseSingleMapRenderReductionMinPct,
      detail: `${denseSingleMap.baselineRenderPeers} -> ${denseSingleMap.avgRenderedPeers} peers (-${denseSingleMap.renderReductionPct}%), fxCulled=${denseSingleMap.fxCulledPct}%`
    },
    zeroHandoffLeaks: {
      passed:
        ghostSubscriptions === LOAD_SIM_THRESHOLDS.maxGhostSubscriptions &&
        residualCrossMapEntities === LOAD_SIM_THRESHOLDS.maxResidualCrossMapEntities &&
        ghostListeners === 0 &&
        leakedAfterDisconnect === LOAD_SIM_THRESHOLDS.maxLeakedAfterDisconnect,
      detail: `ghostSubs=${ghostSubscriptions}, residualEntities=${residualCrossMapEntities}, ghostListeners=${ghostListeners}, postDisconnectLeaks=${leakedAfterDisconnect}`
    }
  };

  const allPassed = Object.values(checks).every((c) => c.passed);

  return {
    seed,
    allPassed,
    capacity,
    multiMap,
    denseSingleMap: {
      ...denseSingleMap,
      denseAllHighTier
    },
    handoffStress,
    checks
  };
}

export function formatLoadReport(result, checkMode = false) {
  const lines = [];
  lines.push(
    `=== 발트라 연대기 20인 동시접속 부하 시뮬레이션 리포트 (seed=${result.seed}, mode=${checkMode ? 'CHECK' : 'BASELINE'}) ===`
  );
  lines.push('[1. 정원 20인 상한 · ROOM_FULL · 랭킹 20위 검증]');
  lines.push(
    `  - 동시 진입=${result.capacity.admitted20}/${result.capacity.maxCapacity} | 21번째 응답=${result.capacity.reject21Code} | 기존 재접속=${result.capacity.reconnectAllowed} | 90초 만료 후 진입=${result.capacity.admittedAfter90sExpiry} | 랭킹 상한=${result.capacity.rankingClampedLimit}위(${result.capacity.rankingRowsReturned}건)`
  );
  lines.push('[2. 다중 맵 분산(6개 맵 · 20인) 트래픽·렌더 절감]');
  lines.push(
    `  - 초당 수신 메시지(RX): 무최적화 N×N=${result.multiMap.baselineRxPerSec} msg/s -> 최적화=${result.multiMap.optimizedRxPerSec} msg/s (절감률 -${result.multiMap.rxReductionPct}%)`
  );
  lines.push(
    `  - 평균 렌더 대상 원격 유저: ${result.multiMap.baselineRenderPeers}명 -> ${result.multiMap.avgRenderedPeers}명 (절감률 -${result.multiMap.renderReductionPct}%) | 스로틀 구간=${result.multiMap.tiersUsed.join(',')}`
  );
  lines.push('[3. 단일 맵 20인 밀집(ash_forest) 적응형 스로틀·AOI 컬링]');
  lines.push(
    `  - 초당 수신 메시지(RX): 무최적화=${result.denseSingleMap.baselineRxPerSec} msg/s -> 최적화=${result.denseSingleMap.optimizedRxPerSec} msg/s (절감률 -${result.denseSingleMap.rxReductionPct}%)`
  );
  lines.push(
    `  - 평균 렌더 대상 원격 유저: ${result.denseSingleMap.baselineRenderPeers}명 -> ${result.denseSingleMap.avgRenderedPeers}명 (절감률 -${result.denseSingleMap.renderReductionPct}%) | 원격 FX 컬링=${result.denseSingleMap.fxCulledPct}% (${result.denseSingleMap.fxCulledOutOfAoi}건 생략)`
  );
  lines.push(
    `  - 고밀집 적응형 전환=${result.denseSingleMap.denseAllHighTier} (tiers=${result.denseSingleMap.tiersUsed.join(',')}, interpDelayMs=${result.denseSingleMap.interpDelaysUsed.join(',')}) | 우선순위 즉시 송신=${result.denseSingleMap.priorityEventsSent}건 (attack=${result.denseSingleMap.attackPrioritySent}, cast=${result.denseSingleMap.castPrioritySent})`
  );
  lines.push('[4. 20인 연속 맵 전환 스트레스 및 누수 검사]');
  lines.push(
    `  - 총 전환=${result.handoffStress.totalMapTransitions}회 (경합 차단 SUPERSEDED=${result.handoffStress.supersededTransitions}회) | 활성 구독=${result.handoffStress.actualActiveSubscriptions}/${result.handoffStress.expectedActiveSubscriptions}`
  );
  lines.push(
    `  - 고스트 구독=${result.handoffStress.ghostSubscriptions}건 | 타 맵 잔류 엔티티=${result.handoffStress.residualCrossMapEntities}건 | 고스트 리스너=${result.handoffStress.ghostListeners}건 | 종료 후 누수=${result.handoffStress.leakedAfterDisconnect}건`
  );
  lines.push('[Stage 9 핵심 게이트 판정]');
  for (const [key, info] of Object.entries(result.checks)) {
    lines.push(`  * ${key.padEnd(30, ' ')}: ${info.passed ? 'PASS' : 'FAIL'} (${info.detail})`);
  }
  return lines.join('\n');
}

export async function runLoadSimCli(argv = process.argv.slice(2), io = {}) {
  const logOut = typeof io?.stdout === 'function' ? io.stdout : console.log;
  const logErr = typeof io?.stderr === 'function' ? io.stderr : console.error;
  const checkMode = argv.includes('--check');
  const jsonMode = argv.includes('--json');
  const seedIdx = argv.indexOf('--seed');
  const seed =
    seedIdx !== -1 && argv[seedIdx + 1] ? Number(argv[seedIdx + 1]) : DEFAULT_LOAD_SEED;

  const result = await runLoadSimulation20p({ seed });

  if (jsonMode) {
    logOut(JSON.stringify(result, null, 2));
  } else {
    logOut(formatLoadReport(result, checkMode));
  }

  if (checkMode && !result.allPassed) {
    logErr('LOAD_SIM_CHECK_FAILED: One or more Stage 9 20-player load checks failed.');
    return { exitCode: 1, result };
  }
  return { exitCode: 0, result };
}

if (path.resolve(process.argv[1] || '') === SELF_PATH) {
  runLoadSimCli(process.argv.slice(2))
    .then(({ exitCode }) => process.exit(exitCode))
    .catch((err) => {
      console.error('LOAD_SIM_ERROR:', err?.message || err);
      process.exit(1);
    });
}
