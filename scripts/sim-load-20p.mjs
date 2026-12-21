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
  MAX_LEVEL,
  evaluateRoomEntryCapacity,
  clampRankingLimit,
  sliceTopRankings,
  PARTY_SYNERGY_SHARE_RADIUS_TILES,
  resolvePartySynergy,
  recordMonsterEngagement,
  buildKillContributionRecords,
  calcPartyExpSettlement
} from '../src/core/rules.js';
import { createPartyExpBatcher } from '../src/core/expBatcher.js';
import {
  AOI_RADIUS_TILES,
  NET_CONFIG,
  isWithinAoiRadius,
  resolveAdaptiveThrottleProfile,
  resolveOpenFieldThrottleProfile
} from '../src/net/netConfig.js';
import { createRealtimeClient } from '../src/net/realtime.js';
import { createPresenceManager } from '../src/net/presence.js';
import { createRemotePlayersTracker } from '../src/game/remotePlayers.js';
import { createCombatFxManager } from '../src/gfx/combatFx.js';
import { BOSS_SLOT_BASE } from '../src/net/monsterSnapshot.js';
import { createOpenFieldHostCoordinator } from '../src/net/openFieldHost.js';
import {
  calcPopulationScaledRespawnSec,
  createKillSettlementGuard,
  createMobHitBatcher,
  decodeMobHitBatchPacket
} from '../src/net/openFieldCombat.js';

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
  maxLeakedAfterDisconnect: 0,
  openFieldMaxFanoutPerSec: 400.0,
  openFieldMaxHostSnapshotFanoutPerSec: 40.0,
  openFieldRxReductionMinPct: 45.0,
  maxOpenFieldLostMonsters: 0,
  maxOpenFieldDuplicateKills: 0,
  maxOpenFieldGhostMonsters: 0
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
  let combatBroadcastTx = 0;
  let combatBroadcastRx = 0;
  let snapshotBroadcastTx = 0;
  let snapshotBroadcastRx = 0;
  let hitBatchBroadcastTx = 0;
  let hitBatchBroadcastRx = 0;
  let killBroadcastTx = 0;
  let killBroadcastRx = 0;
  let partySyncBroadcastTx = 0;
  let partySyncBroadcastRx = 0;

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
    combatBroadcastTx = 0;
    combatBroadcastRx = 0;
    snapshotBroadcastTx = 0;
    snapshotBroadcastRx = 0;
    hitBatchBroadcastTx = 0;
    hitBatchBroadcastRx = 0;
    killBroadcastTx = 0;
    killBroadcastRx = 0;
    partySyncBroadcastTx = 0;
    partySyncBroadcastRx = 0;
  }

  function getCounters() {
    return {
      totalBroadcastTx,
      totalBroadcastRx,
      moveBroadcastTx,
      moveBroadcastRx,
      fxBroadcastTx,
      fxBroadcastRx,
      combatBroadcastTx,
      combatBroadcastRx,
      snapshotBroadcastTx,
      snapshotBroadcastRx,
      hitBatchBroadcastTx,
      hitBatchBroadcastRx,
      killBroadcastTx,
      killBroadcastRx,
      partySyncBroadcastTx,
      partySyncBroadcastRx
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
            const isCombatTopic = topicName.endsWith(':combat');
            const pktType = payload?.type || '';
            const isPartyExpSync = pktType === 'social_sync' && payload?.domain === 'party_exp';
            if (isPartyExpSync) {
              partySyncBroadcastTx += 1;
            }
            if (isCombatTopic) {
              combatBroadcastTx += 1;
              if (pktType === 'monster_snapshot') snapshotBroadcastTx += 1;
              if (pktType === 'mob_hit' || pktType === 'mob_hit_batch') hitBatchBroadcastTx += 1;
              if (pktType === 'mob_kill') killBroadcastTx += 1;
            }

            const room = ensureTopic(topicName);
            for (const peerCh of Array.from(room.subscribers)) {
              if (peerCh !== ch) {
                totalBroadcastRx += 1;
                if (event === 'move') moveBroadcastRx += 1;
                if (event === 'fx') fxBroadcastRx += 1;
                if (isPartyExpSync) partySyncBroadcastRx += 1;
                if (isCombatTopic) {
                  combatBroadcastRx += 1;
                  if (pktType === 'monster_snapshot') snapshotBroadcastRx += 1;
                  if (pktType === 'mob_hit' || pktType === 'mob_hit_batch') hitBatchBroadcastRx += 1;
                  if (pktType === 'mob_kill') killBroadcastRx += 1;
                }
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

export async function runOpenField20pScenario({
  seed = DEFAULT_LOAD_SEED,
  durationSec = 10
} = {}) {
  const rng = createSeededRng((Number(seed) ^ 0x4f50454e) >>> 0);
  const broker = createHeadlessRealtimeBroker();
  const roomCode = 'sim20pof';
  const targetMapId = 'ash_forest';
  const startNowMs = 300_000;
  const stepMs = 100;
  const totalTicks = Math.round((durationSec * 1000) / stepMs);
  const sharedMapDef = { id: targetMapId, isSafeZone: false, monsterSyncMode: 'shared' };
  const safeMapDef = { id: 'whisper_isle', isSafeZone: true, monsterSyncMode: 'local' };

  const spawnZones = [
    { monsterId: 'orc_warrior', cx: 14, cy: 14, respawnSec: 6.5 },
    { monsterId: 'skeleton_archer', cx: 21, cy: 14, respawnSec: 6.5 },
    { monsterId: 'wolf_kin', cx: 46, cy: 46, respawnSec: 6.5 }
  ];

  // 초기 공유 월드 상태: 필드 보스 1기 + 활성 사냥 구역 몬스터 12기 + AOI(12타일) 외곽 비교전 배회 몬스터 6기
  function buildInitialWorld() {
    const monsters = new Map();
    monsters.set(BOSS_SLOT_BASE, {
      slotId: BOSS_SLOT_BASE,
      monsterId: 'ember_tomb_lord',
      x: 18.0,
      y: 18.0,
      homeX: 18.0,
      homeY: 18.0,
      hp: 18000,
      maxHp: 18000,
      targetActorId: null,
      firstAttackerId: null,
      aiState: 'idle',
      facing: -1,
      isBoss: true,
      provoked: false,
      spawnSeq: 1
    });

    for (let s = 0; s < 12; s += 1) {
      const mx = Number((12 + (s % 4) * 3.1).toFixed(2));
      const my = Number((12 + Math.floor(s / 4) * 3.1).toFixed(2));
      const isArcher = s % 2 === 1;
      monsters.set(s, {
        slotId: s,
        monsterId: isArcher ? 'skeleton_archer' : 'orc_warrior',
        x: mx,
        y: my,
        homeX: mx,
        homeY: my,
        hp: isArcher ? 420 : 520,
        maxHp: isArcher ? 420 : 520,
        targetActorId: null,
        firstAttackerId: null,
        aiState: 'idle',
        facing: -1,
        isBoss: false,
        provoked: false,
        zoneIdx: isArcher ? 1 : 0,
        spawnSeq: 1
      });
    }

    // 모든 플레이어(x,y in 10..23)로부터 12타일 이상 떨어진 외곽 비교전 배회 몬스터 6기
    for (let s = 12; s < 18; s += 1) {
      const idx = s - 12;
      const mx = Number((44 + (idx % 3) * 2.5).toFixed(2));
      const my = Number((44 + Math.floor(idx / 3) * 2.5).toFixed(2));
      monsters.set(s, {
        slotId: s,
        monsterId: 'wolf_kin',
        x: mx,
        y: my,
        homeX: mx,
        homeY: my,
        hp: 280,
        maxHp: 280,
        targetActorId: null,
        firstAttackerId: null,
        aiState: 'patrol',
        facing: 1,
        isBoss: false,
        provoked: false,
        zoneIdx: 2,
        spawnSeq: 1
      });
    }

    return { monsters, respawnQueue: [], bossKillGauge: 0 };
  }

  let currentNowMs = startNowMs;
  let totalAuthoritativeKills = 0;
  let totalRewardSettlements = 0;
  let duplicateKills = 0;
  let rawHitsGenerated = 0;
  let totalHitsAppliedOnHost = 0;
  let culledIdleOutOfAoiTuples = 0;
  let totalDeltaPacketsSent = 0;
  let totalFullPacketsSent = 0;
  let globalKillRewardSet = new Set();

  // [G3-2] 20인 오픈필드 = 5개 × 4인 이종 풀파티(knight, elf, dark, wizard) 동시 교전·시너지 오라·배치 정산 계측
  const MONSTER_BASE_EXP = Object.freeze({
    orc_warrior: 85,
    skeleton_archer: 95,
    wolf_kin: 65,
    ember_tomb_lord: 7800
  });
  let partySynergyEvaluations = 0;
  let full4pSynergyEvaluations = 0;
  let dynamic3pSynergyAfterPortal = 0;
  let partyBatchFlushes = 0;
  let partyKillsBatched = 0;
  let partyRpcSavedKills = 0;
  let partyDuplicateBatchSettlements = 0;
  let partyExpOverflowViolations = 0;
  let maxLevelClampedSettlements = 0;
  const observedPartyBonusPcts = new Set();
  const serverSettledBatchKeys = new Set();
  const scheduledBatchTimers = new Map();
  let nextFakeTimerId = 1;

  function scheduleSimTimer(fn, delayMs) {
    const id = nextFakeTimerId++;
    scheduledBatchTimers.set(id, { dueMs: currentNowMs + delayMs, fn });
    return id;
  }

  function clearSimTimer(id) {
    scheduledBatchTimers.delete(id);
  }

  function drainDueSimTimers(nowMs) {
    for (const [id, entry] of Array.from(scheduledBatchTimers.entries())) {
      if (entry.dueMs <= nowMs) {
        scheduledBatchTimers.delete(id);
        entry.fn();
      }
    }
  }

  const partiesById = new Map();
  const clients = [];
  for (let i = 0; i < WORLD_MAX_CAPACITY; i += 1) {
    const id = `of_p${String(i + 1).padStart(2, '0')}`;
    const partyIdx = Math.floor(i / 4) + 1;
    const partyId = `of_party_${partyIdx}`;
    const classId = ['knight', 'elf', 'dark', 'wizard'][i % 4];
    // 각 파티의 4번째 멤버 중 1명(of_p04)은 만렙(Lv.60)으로 배치해 혼합 파티 만렙 EXP 클램핑까지 동시 검증
    const initialLevel = i === 3 ? MAX_LEVEL : 42 + (i % 10);
    const rt = createRealtimeClient({ createClientFn: broker.createClientFn });
    const pr = createPresenceManager(rt);
    const coord = createOpenFieldHostCoordinator({ selfId: id, mapId: targetMapId });
    const killGuard = createKillSettlementGuard(512);
    const hitDedupGuard = createKillSettlementGuard(1024);

    // 20인을 중앙 보스 및 인접 사냥터(x:11..23, y:11..23)에 배치 (동일 파티원은 공유 반경 20타일 이내)
    const px = Number((11.5 + (i % 5) * 2.6).toFixed(2));
    const py = Number((11.5 + Math.floor(i / 5) * 2.6).toFixed(2));

    const client = {
      id,
      index: i,
      partyId,
      classId,
      level: initialLevel,
      exp: 0,
      map: targetMapId,
      x: px,
      y: py,
      joinedAt: startNowMs + i * 25,
      visibilityState: 'visible',
      powerSave: false,
      attackCooldownMs: Math.floor(rng() * 800),
      skillCooldownMs: 1200 + Math.floor(rng() * 2500),
      rt,
      pr,
      coord,
      killGuard,
      hitDedupGuard,
      monstersBySlot: new Map(),
      respawnQueue: [],
      bossKillGauge: 0,
      spawnSeqBySlot: new Map(),
      hitBatcher: null,
      partySynergy: null,
      partyExpBatcher: null,
      partyExpPeerReceipts: 0
    };

    if (!partiesById.has(partyId)) {
      partiesById.set(partyId, []);
    }
    partiesById.get(partyId).push(client);

    client.hitBatcher = createMobHitBatcher({
      getIntervalMs: () => {
        const activeOnMap = clients.filter((c) => c.map === client.map).length;
        return resolveOpenFieldThrottleProfile(activeOnMap).hitBatchIntervalMs;
      },
      getLeadingEdge: () => {
        const activeOnMap = clients.filter((c) => c.map === client.map).length;
        return resolveOpenFieldThrottleProfile(activeOnMap).leadingEdgeHits;
      },
      onFlush: (packet) => {
        client.rt.sendCombat(packet);
      }
    });

    client.partyExpBatcher = createPartyExpBatcher({
      windowMs: 20000,
      maxKills: 4,
      maxBaseExp: 60000,
      keyPrefix: `pexp_${client.id}_s${seed}`,
      setTimer: scheduleSimTimer,
      clearTimer: clearSimTimer,
      flushFn: (batch) => {
        if (serverSettledBatchKeys.has(batch.batchKey)) {
          partyDuplicateBatchSettlements += 1;
          return null;
        }
        serverSettledBatchKeys.add(batch.batchKey);
        partyBatchFlushes += 1;
        partyKillsBatched += batch.kills;
        partyRpcSavedKills += Math.max(0, batch.kills - 1);

        const partyRoster = (partiesById.get(batch.partyId || client.partyId) || []).map((m) => ({
          character_id: m.id,
          name: m.id,
          class_id: m.classId,
          level: m.level,
          exp: m.exp,
          status: 'joined'
        }));

        const settled = calcPartyExpSettlement({
          baseExp: batch.baseExp,
          partyMembers: partyRoster,
          callerId: client.id,
          activeMemberIds: batch.activeMemberIds,
          contributions: batch.contributions
        });
        if (!settled.ok) return settled;

        observedPartyBonusPcts.add(settled.bonus_pct);
        if (settled.total_distributed_exp > settled.total_party_exp) {
          partyExpOverflowViolations += 1;
        }
        for (const d of settled.distributions) {
          if (d.max_level_clamped) maxLevelClampedSettlements += 1;
          const targetMember = clients.find((m) => m.id === d.character_id);
          if (targetMember && d.character_id === client.id) {
            targetMember.level = d.after_level;
            targetMember.exp = d.after_exp;
          }
        }

        client.rt.sendState({
          type: 'social_sync',
          domain: 'party_exp',
          fromId: client.id,
          partyId: batch.partyId || client.partyId,
          batchId: batch.batchKey,
          distributions: settled.distributions,
          ts: currentNowMs
        });
        return settled;
      }
    });

    clients.push(client);
  }

  function evaluatePartySynergyForClient(client) {
    const members = (partiesById.get(client.partyId) || []).map((m) => ({
      character_id: m.id,
      class_id: m.classId,
      status: 'joined'
    }));
    const presenceList = clients.map((m) => ({
      character_id: m.id,
      classId: m.classId,
      map: m.map,
      x: m.x,
      y: m.y
    }));
    const syn = resolvePartySynergy({
      self: {
        characterId: client.id,
        classId: client.classId,
        mapId: client.map,
        x: client.x,
        y: client.y
      },
      partyMembers: members,
      presenceList,
      radiusTiles: PARTY_SYNERGY_SHARE_RADIUS_TILES
    });
    client.partySynergy = syn;
    partySynergyEvaluations += 1;
    if (syn.active && syn.activeMemberCount === 4 && syn.uniqueClassCount === 4) {
      full4pSynergyEvaluations += 1;
    } else if (syn.active && syn.activeMemberCount === 3 && syn.uniqueClassCount === 3) {
      dynamic3pSynergyAfterPortal += 1;
    }
    return syn;
  }

  function enqueuePartyKillForClient(killerClient, monsterId, mobObj = null) {
    const baseExp = MONSTER_BASE_EXP[monsterId] || 85;
    const syn = evaluatePartySynergyForClient(killerClient);
    const activeIds =
      Array.isArray(syn.activeMemberIds) && syn.activeMemberIds.length > 0
        ? [...syn.activeMemberIds]
        : [killerClient.id];
    const activeMemberDefs = (partiesById.get(killerClient.partyId) || [])
      .filter((m) => activeIds.includes(m.id))
      .map((m) => ({ characterId: m.id, classId: m.classId }));
    const contributions = mobObj
      ? buildKillContributionRecords({ mob: mobObj, members: activeMemberDefs })
      : null;
    killerClient.partyExpBatcher.add({
      baseExp,
      monsterId,
      name: monsterId,
      partyId: killerClient.partyId,
      activeMemberIds: activeIds,
      contributions
    });
  }

  function applyDamageAuthoritativeOnHost(hostClient, slotId, dmg, attackerId, nowMs) {
    const mob = hostClient.monstersBySlot.get(slotId);
    if (!mob || !(mob.hp > 0)) return false;
    totalHitsAppliedOnHost += 1;
    recordMonsterEngagement(mob, attackerId, {
      dealt: Math.max(1, Math.floor(dmg)),
      taken: attackerId.endsWith('1') || attackerId.endsWith('5') || attackerId.endsWith('9') ? 18 : 4,
      aggro: attackerId.endsWith('1') || attackerId.endsWith('5') || attackerId.endsWith('9') ? 12 : 0,
      meleeHit: true
    });
    mob.hp = Math.max(0, mob.hp - Math.max(1, Math.floor(dmg)));
    mob.provoked = true;
    mob.aiState = 'attack';
    if (!mob.firstAttackerId) mob.firstAttackerId = attackerId;
    mob.targetActorId = attackerId;

    if (mob.hp <= 0) {
      const ep = hostClient.coord.getStatus().epoch || 1;
      const gen = mob.spawnSeq || hostClient.spawnSeqBySlot.get(slotId) || 1;
      const killId = `${hostClient.map}:ep${ep}:s${slotId}:g${gen}`;
      if (!hostClient.killGuard.tryClaim(`host_kill:${killId}`)) {
        return true;
      }
      hostClient.monstersBySlot.delete(slotId);
      totalAuthoritativeKills += 1;

      if (!mob.isBoss) {
        const activeOnMap = clients.filter((c) => c.map === hostClient.map).length;
        const scaledRespawnSec = calcPopulationScaledRespawnSec({
          baseRespawnSec: 6.5,
          activePlayerCount: activeOnMap,
          isBoss: false,
          applyJitter: false
        });
        hostClient.respawnQueue.push({
          slotId,
          zoneIdx: mob.zoneIdx ?? 0,
          timer: scaledRespawnSec
        });
      }

      const killPkt = {
        type: 'mob_kill',
        killId,
        map: hostClient.map,
        slotId,
        monsterId: mob.monsterId,
        killerId: attackerId,
        x: mob.x,
        y: mob.y,
        isBoss: Boolean(mob.isBoss),
        ts: nowMs
      };
      hostClient.rt.sendCombat(killPkt);

      if (attackerId === hostClient.id) {
        if (globalKillRewardSet.has(killId)) {
          duplicateKills += 1;
        } else {
          globalKillRewardSet.add(killId);
          totalRewardSettlements += 1;
          enqueuePartyKillForClient(hostClient, mob.monsterId, mob);
        }
      }
    }
    return true;
  }

  function hydrateClientFromSnapshot(client, snapshot) {
    const nextMap = new Map();
    for (const m of snapshot.monsters || []) {
      nextMap.set(m.slotId, {
        ...m,
        spawnSeq: client.spawnSeqBySlot.get(m.slotId) || 1
      });
    }
    client.monstersBySlot = nextMap;
    client.respawnQueue = (snapshot.respawnQueue || []).map((r) => ({ ...r }));
    client.bossKillGauge = snapshot.bossKillGauge || 0;
  }

  // 각 클라이언트의 맵 전투 채널 수신 리스너 연결
  for (const c of clients) {
    c.rt.on('state', (pkt) => {
      if (!pkt || typeof pkt !== 'object') return;
      if (pkt.type === 'social_sync' && pkt.domain === 'party_exp') {
        if (pkt.partyId !== c.partyId || pkt.fromId === c.id) return;
        const dedupKey = `pexp:${pkt.batchId}`;
        if (!c.killGuard.tryClaim(dedupKey)) {
          partyDuplicateBatchSettlements += 1;
          return;
        }
        const mine = Array.isArray(pkt.distributions)
          ? pkt.distributions.find((d) => d.character_id === c.id)
          : null;
        if (mine && mine.active) {
          c.level = mine.after_level;
          c.exp = mine.after_exp;
          c.partyExpPeerReceipts += 1;
        }
        return;
      }

      if (pkt.map && pkt.map !== c.map) return;

      if (pkt.type === 'monster_snapshot') {
        const res = c.coord.receiveSnapshot(pkt, currentNowMs);
        if (res.accepted && res.snapshot) {
          hydrateClientFromSnapshot(c, res.snapshot);
        }
        return;
      }

      if (pkt.type === 'mob_hit_batch') {
        if (!c.coord.getStatus().isHost) return;
        const entries = decodeMobHitBatchPacket(pkt);
        for (const entry of entries) {
          if (entry.attackerId === c.id) continue;
          if (!c.hitDedupGuard.tryClaim(entry.hitId)) continue;
          applyDamageAuthoritativeOnHost(c, entry.slotId, entry.dmg, entry.attackerId, currentNowMs);
        }
        return;
      }

      if (pkt.type === 'mob_kill') {
        const localMob = c.monstersBySlot.get(Number(pkt.slotId)) || null;
        c.monstersBySlot.delete(Number(pkt.slotId));
        if (pkt.killerId === c.id && c.killGuard.tryClaim(`reward:${pkt.killId}`)) {
          if (globalKillRewardSet.has(pkt.killId)) {
            duplicateKills += 1;
          } else {
            globalKillRewardSet.add(pkt.killId);
            totalRewardSettlements += 1;
            enqueuePartyKillForClient(c, pkt.monsterId, localMob);
          }
        }
        return;
      }

      if (pkt.type === 'monster_host_state') {
        c.coord.onPeerHostState(pkt, currentNowMs);
      }
    });
  }

  // 20인 전원 ash_forest 진입 및 초기 호스트(of_p01) 선출
  await Promise.all(
    clients.map(async (c) => {
      const profile = {
        name: c.id,
        classId: ['knight', 'elf', 'dark', 'wizard'][c.index % 4],
        level: 28,
        map: targetMapId,
        x: c.x,
        y: c.y,
        dir: 1,
        anim: 'idle',
        visibilityState: c.visibilityState,
        powerSave: c.powerSave,
        joinedAt: c.joinedAt
      };
      await c.rt.connectRoom({ roomCode, mapId: targetMapId, characterId: c.id, profile });
      c.pr.attach({ roomCode, mapId: targetMapId, characterId: c.id, initialProfile: profile });
      c.coord.setSelfActivity({ visibilityState: c.visibilityState, powerSave: c.powerSave }, c.joinedAt);
      c.coord.resetMapState(sharedMapDef, c.id, c.joinedAt);
    })
  );

  function buildPeerListForMap(mapId, excludeId, nowMs) {
    const out = [];
    for (const c of clients) {
      if (c.map !== mapId || c.id === excludeId) continue;
      out.push({
        characterId: c.id,
        map: c.map,
        x: c.x,
        y: c.y,
        visibilityState: c.visibilityState,
        powerSave: c.powerSave,
        joinedAt: c.joinedAt,
        lastSeenAt: nowMs
      });
    }
    return out;
  }

  function evaluateAllOnMap(mapId, nowMs) {
    let activeHost = null;
    for (const c of clients) {
      if (c.map !== mapId) continue;
      const peers = buildPeerListForMap(mapId, c.id, nowMs);
      const verdict = c.coord.evaluate(peers, nowMs);
      if (verdict.promotedToHost && verdict.hasInheritedSnapshot && verdict.inheritedSnapshot) {
        hydrateClientFromSnapshot(c, verdict.inheritedSnapshot);
      }
      if (verdict.isHost) {
        activeHost = c;
      }
    }
    return activeHost;
  }

  const initialHost = evaluateAllOnMap(targetMapId, startNowMs);
  const initialWorld = buildInitialWorld();
  initialHost.monstersBySlot = initialWorld.monsters;
  initialHost.respawnQueue = initialWorld.respawnQueue;

  function broadcastHostSnapshot(hostClient, nowMs, force = false) {
    if (!hostClient || !hostClient.coord.getStatus().isHost) return null;
    const sameMapClients = clients.filter((c) => c.map === hostClient.map);
    const activePlayerPositions = sameMapClients.map((c) => ({ x: c.x, y: c.y }));
    const encoded = hostClient.coord.buildBroadcastIfDue(
      {
        monsters: Array.from(hostClient.monstersBySlot.values()),
        respawnQueue: hostClient.respawnQueue,
        spawnZones,
        bossKillGauge: hostClient.bossKillGauge
      },
      nowMs,
      {
        force,
        cadenceMode: 'normal',
        playerCount: sameMapClients.length,
        activePlayerPositions,
        aoiRadiusTiles: AOI_RADIUS_TILES
      }
    );
    if (!encoded) return null;
    if (encoded.isFull) totalFullPacketsSent += 1;
    else totalDeltaPacketsSent += 1;
    culledIdleOutOfAoiTuples += encoded.culledIdleOutOfAoiCount || 0;
    hostClient.rt.sendCombat(encoded.packet);
    return encoded;
  }

  // 초기 풀 스냅샷을 1회 전파한 뒤 계측 카운터 초기화
  broadcastHostSnapshot(initialHost, startNowMs, true);
  broker.resetCounters();

  let failoverCount = 0;
  let portalFailoverBossHpBefore = 0;
  let portalFailoverBossHpAfter = 0;
  let bgFailoverBossHpBefore = 0;
  let bgFailoverBossHpAfter = 0;
  let lostMonstersOnFailover = 0;
  let firstHostId = initialHost.id;
  let secondHostId = '';
  let thirdHostId = '';
  const observedOpenFieldTiers = new Set();

  for (let tick = 1; tick <= totalTicks; tick += 1) {
    currentNowMs = startNowMs + tick * stepMs;
    drainDueSimTimers(currentNowMs);

    // 0.5초(5틱)마다 20인(5개 4인 풀파티) 시너지 오라 판정 갱신 (실제 combat.js 400ms 스로틀 대응)
    if (tick % 5 === 1) {
      for (const c of clients) {
        if (c.map === targetMapId) {
          evaluatePartySynergyForClient(c);
        }
      }
    }

    // [교전 중 호스트 이탈 #1] t = 4.0초: 호스트(of_p01)가 마을(whisper_isle)로 포탈 이탈 -> 차순위(of_p02) 무손실 승계
    if (tick === 40) {
      const prevHost = clients.find((c) => c.map === targetMapId && c.coord.getStatus().isHost);
      if (prevHost) {
        await prevHost.partyExpBatcher.flush('PORTAL_LEAVE');
        portalFailoverBossHpBefore = prevHost.monstersBySlot.get(BOSS_SLOT_BASE)?.hp || 0;
        const prevSlotCount = prevHost.monstersBySlot.size;
        broadcastHostSnapshot(prevHost, currentNowMs, true);
        prevHost.hitBatcher.flush(currentNowMs);
        prevHost.map = 'whisper_isle';
        prevHost.monstersBySlot.clear();
        prevHost.respawnQueue = [];
        prevHost.coord.resetMapState(safeMapDef, prevHost.id, currentNowMs);
        await prevHost.rt.switchMap('whisper_isle', {
          name: prevHost.id,
          map: 'whisper_isle',
          x: 13,
          y: 15
        });

        const nextHost = evaluateAllOnMap(targetMapId, currentNowMs);
        if (nextHost && nextHost.id !== prevHost.id) {
          failoverCount += 1;
          secondHostId = nextHost.id;
          portalFailoverBossHpAfter = nextHost.monstersBySlot.get(BOSS_SLOT_BASE)?.hp || 0;
          lostMonstersOnFailover += Math.max(0, prevSlotCount - nextHost.monstersBySlot.size);
          broadcastHostSnapshot(nextHost, currentNowMs, true);
        }
      }
    }

    // [교전 중 호스트 이탈 #2] t = 7.0초: 2대 호스트(of_p02)가 백그라운드 탭 전환 -> 차순위 활성 탭(of_p03) 무손실 승계
    if (tick === 70) {
      const prevHost = clients.find((c) => c.map === targetMapId && c.coord.getStatus().isHost);
      if (prevHost) {
        bgFailoverBossHpBefore = prevHost.monstersBySlot.get(BOSS_SLOT_BASE)?.hp || 0;
        const prevSlotCount = prevHost.monstersBySlot.size;
        broadcastHostSnapshot(prevHost, currentNowMs, true);
        prevHost.visibilityState = 'hidden';
        prevHost.coord.setSelfActivity({ visibilityState: 'hidden', powerSave: false }, currentNowMs);
        prevHost.rt.sendCombat(prevHost.coord.buildHostStatePacket(currentNowMs, 'visibilitychange'));

        const nextHost = evaluateAllOnMap(targetMapId, currentNowMs);
        if (nextHost && nextHost.id !== prevHost.id) {
          failoverCount += 1;
          thirdHostId = nextHost.id;
          bgFailoverBossHpAfter = nextHost.monstersBySlot.get(BOSS_SLOT_BASE)?.hp || 0;
          lostMonstersOnFailover += Math.max(0, prevSlotCount - nextHost.monstersBySlot.size);
          broadcastHostSnapshot(nextHost, currentNowMs, true);
        }
      }
    }

    const host = clients.find((c) => c.map === targetMapId && c.coord.getStatus().isHost);
    if (!host) continue;

    observedOpenFieldTiers.add(host.coord.getStatus().throttleTier);

    // 1) 호스트 몬스터 AI/배회/리스폰 시뮬레이션
    for (const mob of host.monstersBySlot.values()) {
      if (mob.slotId >= 12 && mob.slotId < 18) {
        // 외곽 비교전 배회 몬스터: 매 틱 약간씩 이동 (AOI 컬링이 없으면 매 델타마다 전송되었을 대상)
        mob.x = Number((mob.homeX + Math.sin(tick * 0.2 + mob.slotId) * 1.2).toFixed(2));
        mob.y = Number((mob.homeY + Math.cos(tick * 0.2 + mob.slotId) * 1.2).toFixed(2));
      } else if (!mob.isBoss && mob.provoked) {
        mob.x = Number((mob.homeX + Math.sin(tick * 0.15 + mob.slotId) * 0.4).toFixed(2));
      }
    }

    for (let rIdx = host.respawnQueue.length - 1; rIdx >= 0; rIdx -= 1) {
      const rq = host.respawnQueue[rIdx];
      rq.timer -= stepMs / 1000;
      if (rq.timer <= 0) {
        host.respawnQueue.splice(rIdx, 1);
        const prevSeq = host.spawnSeqBySlot.get(rq.slotId) || 1;
        const nextSeq = prevSeq + 1;
        host.spawnSeqBySlot.set(rq.slotId, nextSeq);
        const zone = spawnZones[rq.zoneIdx] || spawnZones[0];
        const mx = Number((12 + (rq.slotId % 4) * 3.1).toFixed(2));
        const my = Number((12 + Math.floor(rq.slotId / 4) * 3.1).toFixed(2));
        host.monstersBySlot.set(rq.slotId, {
          slotId: rq.slotId,
          monsterId: zone.monsterId,
          x: mx,
          y: my,
          homeX: mx,
          homeY: my,
          hp: zone.monsterId === 'skeleton_archer' ? 420 : 520,
          maxHp: zone.monsterId === 'skeleton_archer' ? 420 : 520,
          targetActorId: null,
          firstAttackerId: null,
          aiState: 'idle',
          facing: -1,
          isBoss: false,
          provoked: false,
          zoneIdx: rq.zoneIdx,
          spawnSeq: nextSeq
        });
      }
    }

    // 2) ash_forest 체류 중인 플레이어들의 동시 사냥(평타 + 삼연사/메테오 다단 스킬)
    for (const c of clients) {
      if (c.map !== targetMapId) continue;
      c.attackCooldownMs -= stepMs;
      c.skillCooldownMs -= stepMs;

      const targetPool = Array.from(c.monstersBySlot.values()).filter(
        (m) => m.hp > 0 && (m.slotId === BOSS_SLOT_BASE || m.slotId < 12)
      );
      if (targetPool.length === 0) {
        c.hitBatcher.flushDue(currentNowMs);
        continue;
      }

      // 4직업 현실 교전 패턴: 약 20% 시간은 다음 몹 이동·버프/치유·정비 상태
      const isMovingOrSupport = (tick + c.index * 7) % 25 < 5;
      if (isMovingOrSupport) {
        if (c.id !== host.id) {
          c.hitBatcher.flushDue(currentNowMs);
        }
        continue;
      }

      // 기본 공격(~0.85s~1.15s 주기)
      if (c.attackCooldownMs <= 0) {
        c.attackCooldownMs = 850 + Math.floor(rng() * 300);
        // 55%는 보스 일점사, 45%는 주변 일반 몬스터 사냥
        const boss = c.monstersBySlot.get(BOSS_SLOT_BASE);
        const target =
          boss && boss.hp > 0 && rng() < 0.55
            ? boss
            : targetPool[Math.floor(rng() * targetPool.length)];
        const dmg = 34 + Math.floor(rng() * 22);
        rawHitsGenerated += 1;

        if (c.id === host.id) {
          applyDamageAuthoritativeOnHost(host, target.slotId, dmg, c.id, currentNowMs);
        } else {
          const predictedKill = target.hp <= dmg;
          target.hp = Math.max(1, target.hp - dmg);
          c.hitBatcher.enqueue(
            {
              map: targetMapId,
              attackerId: c.id,
              slotId: target.slotId,
              monsterId: target.monsterId,
              dmg,
              skill: false,
              crit: rng() < 0.15,
              flushImmediate: predictedKill
            },
            currentNowMs
          );
        }
      }

      // 다단/광역 스킬(~2.8s 주기: 삼연사 3타 또는 메테오 3대상 -> 800ms 배치기로 1패킷 병합!)
      if (c.skillCooldownMs <= 0) {
        c.skillCooldownMs = 2600 + Math.floor(rng() * 1100);
        const multiCount = 3;
        for (let h = 0; h < multiCount; h += 1) {
          const target = targetPool[(c.index + h) % targetPool.length];
          if (!target) continue;
          const dmg = 42 + Math.floor(rng() * 26);
          rawHitsGenerated += 1;
          if (c.id === host.id) {
            applyDamageAuthoritativeOnHost(host, target.slotId, dmg, c.id, currentNowMs);
          } else {
            const predictedKill = target.hp <= dmg;
            target.hp = Math.max(1, target.hp - dmg);
            c.hitBatcher.enqueue(
              {
                map: targetMapId,
                attackerId: c.id,
                slotId: target.slotId,
                monsterId: target.monsterId,
                dmg,
                skill: true,
                crit: h === 0,
                stunSec: c.index % 4 === 0 ? 2.0 : 0,
                flushImmediate: predictedKill
              },
              currentNowMs
            );
          }
        }
      }

      if (c.id !== host.id) {
        c.hitBatcher.flushDue(currentNowMs);
      }
    }

    // 3) 호스트 적응형 델타 스냅샷 방송(15~20인 구간 750ms + AOI 12타일 외곽 비교전 몹 컬링)
    broadcastHostSnapshot(host, currentNowMs, false);
  }

  // 잔류 배치 플러시 후 카운터 집계
  for (const c of clients) {
    if (c.map === targetMapId && !c.coord.getStatus().isHost) {
      c.hitBatcher.flush(currentNowMs + 100);
    }
    await c.partyExpBatcher.flush('SIM_WINDOW_END');
  }

  const counters = broker.getCounters();
  const fanoutPerSec = Number(
    ((counters.combatBroadcastTx + counters.combatBroadcastRx) / durationSec).toFixed(2)
  );
  const totalOpenFieldWithPartyFanoutPerSec = Number(
    (
      (counters.combatBroadcastTx +
        counters.combatBroadcastRx +
        counters.partySyncBroadcastTx +
        counters.partySyncBroadcastRx) /
      durationSec
    ).toFixed(2)
  );
  const hostSnapshotFanoutPerSec = Number(
    ((counters.snapshotBroadcastTx + counters.snapshotBroadcastRx) / durationSec).toFixed(2)
  );
  const optimizedOpenFieldRxPerSec = Number((counters.combatBroadcastRx / durationSec).toFixed(2));

  // 무최적화 기준선: 호스트 5Hz(200ms) 풀 스냅샷 + 비호스트 개별 타격 즉시 송신(배치 없음) + 처치 알림
  const unoptimizedHostTxPerSec = 5.0;
  const unoptimizedFollowerHitTxPerSec = (rawHitsGenerated * (19 / 20)) / durationSec;
  const killTxPerSec = totalAuthoritativeKills / durationSec;
  const baselineOpenFieldRxPerSec = Number(
    ((unoptimizedHostTxPerSec + unoptimizedFollowerHitTxPerSec + killTxPerSec) * 19).toFixed(2)
  );
  const openFieldRxReductionPct =
    baselineOpenFieldRxPerSec > 0
      ? Number(
          (
            ((baselineOpenFieldRxPerSec - optimizedOpenFieldRxPerSec) /
              baselineOpenFieldRxPerSec) *
            100
          ).toFixed(2)
        )
      : 0;

  // 4) 맵 이동 반복 후 고스트 몬스터/구독 잔류 0건 검증
  for (const hopMapId of ['dawn_meadow', 'whisper_isle']) {
    const hopMapDef =
      hopMapId === 'whisper_isle'
        ? safeMapDef
        : { id: hopMapId, isSafeZone: false, monsterSyncMode: 'shared' };
    await Promise.all(
      clients.map(async (c) => {
        c.hitBatcher.reset();
        c.map = hopMapId;
        c.monstersBySlot.clear();
        c.respawnQueue = [];
        c.coord.resetMapState(hopMapDef, c.id, currentNowMs + 500);
        await c.rt.switchMap(hopMapId, {
          name: c.id,
          map: hopMapId,
          x: 13,
          y: 15
        });
      })
    );
  }

  let ghostMonstersAfterHops = 0;
  for (const c of clients) {
    if (c.map === 'whisper_isle' && c.monstersBySlot.size > 0) {
      ghostMonstersAfterHops += c.monstersBySlot.size;
    }
    if (c.hitBatcher.pendingSize() > 0) {
      ghostMonstersAfterHops += c.hitBatcher.pendingSize();
    }
  }

  const expectedSubsAfterHops = WORLD_MAX_CAPACITY * 6;
  const actualSubsAfterHops = broker.getTotalActiveSubscriptions();
  const ghostSubscriptionsAfterHops = Math.max(0, actualSubsAfterHops - expectedSubsAfterHops);

  await Promise.all(
    clients.map(async (c) => {
      c.pr.detach();
      c.hitBatcher.reset();
      c.partyExpBatcher.dispose();
      await c.rt.disconnectRoom();
    })
  );
  const leakedSubscriptionsAfterDisconnect = broker.getTotalActiveSubscriptions();
  const maxLevelClient = clients.find((c) => c.id === 'of_p04');
  const maxLevelClampedIntact = Boolean(
    maxLevelClient && maxLevelClient.level === MAX_LEVEL && maxLevelClient.exp === 0
  );

  const highProfile = resolveOpenFieldThrottleProfile(20);
  const bossHpPreservedOnFailover =
    portalFailoverBossHpBefore > 0 &&
    portalFailoverBossHpAfter === portalFailoverBossHpBefore &&
    bgFailoverBossHpBefore > 0 &&
    bgFailoverBossHpAfter === bgFailoverBossHpBefore;

  return {
    durationSec,
    playerCount: WORLD_MAX_CAPACITY,
    throttleProfile: highProfile,
    tiersUsed: Array.from(observedOpenFieldTiers).sort(),
    baselineOpenFieldRxPerSec,
    optimizedOpenFieldRxPerSec,
    openFieldRxReductionPct,
    fanoutPerSec,
    totalOpenFieldWithPartyFanoutPerSec,
    hostSnapshotFanoutPerSec,
    combatBroadcastTx: counters.combatBroadcastTx,
    combatBroadcastRx: counters.combatBroadcastRx,
    partySyncBroadcastTx: counters.partySyncBroadcastTx,
    partySyncBroadcastRx: counters.partySyncBroadcastRx,
    snapshotPacketsSent: totalFullPacketsSent + totalDeltaPacketsSent,
    deltaPacketsSent: totalDeltaPacketsSent,
    fullPacketsSent: totalFullPacketsSent,
    culledIdleOutOfAoiTuples,
    rawHitsGenerated,
    hitBatchPacketsSent: counters.hitBatchBroadcastTx,
    totalHitsAppliedOnHost,
    totalAuthoritativeKills,
    totalRewardSettlements,
    duplicateKills,
    partyCount: partiesById.size,
    partySynergyEvaluations,
    full4pSynergyEvaluations,
    dynamic3pSynergyAfterPortal,
    partyBatchFlushes,
    partyKillsBatched,
    partyRpcSavedKills,
    partyDuplicateBatchSettlements,
    partyExpOverflowViolations,
    maxLevelClampedSettlements,
    maxLevelClampedIntact,
    observedPartyBonusPcts: Array.from(observedPartyBonusPcts).sort((a, b) => a - b),
    failoverCount,
    hostChain: [firstHostId, secondHostId, thirdHostId].filter(Boolean),
    portalFailoverBossHpBefore,
    portalFailoverBossHpAfter,
    bgFailoverBossHpBefore,
    bgFailoverBossHpAfter,
    bossHpPreservedOnFailover,
    lostMonstersOnFailover,
    ghostMonstersAfterHops,
    ghostSubscriptionsAfterHops,
    leakedSubscriptionsAfterDisconnect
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

  // 5) 단일 맵 20인 오픈필드 공유 몬스터 동시 사냥 + 교전 중 호스트 이탈 승계 검증 (Phase 4-3)
  const openField20p = await runOpenField20pScenario({ seed, durationSec });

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
    },
    openFieldFanoutAndRxBudget: {
      passed:
        openField20p.fanoutPerSec <= LOAD_SIM_THRESHOLDS.openFieldMaxFanoutPerSec &&
        openField20p.hostSnapshotFanoutPerSec <=
          LOAD_SIM_THRESHOLDS.openFieldMaxHostSnapshotFanoutPerSec &&
        openField20p.openFieldRxReductionPct >= LOAD_SIM_THRESHOLDS.openFieldRxReductionMinPct &&
        openField20p.culledIdleOutOfAoiTuples > 0 &&
        openField20p.tiersUsed.includes('high'),
      value: openField20p.fanoutPerSec,
      max: LOAD_SIM_THRESHOLDS.openFieldMaxFanoutPerSec,
      detail: `fanout=${openField20p.fanoutPerSec} msg/s (<= ${LOAD_SIM_THRESHOLDS.openFieldMaxFanoutPerSec}), hostSnapFanout=${openField20p.hostSnapshotFanoutPerSec} msg/s, RX=${openField20p.baselineOpenFieldRxPerSec} -> ${openField20p.optimizedOpenFieldRxPerSec} (-${openField20p.openFieldRxReductionPct}%), aoiCulledTuples=${openField20p.culledIdleOutOfAoiTuples}`
    },
    openFieldFailoverIntegrity: {
      passed:
        openField20p.failoverCount === 2 &&
        openField20p.bossHpPreservedOnFailover &&
        openField20p.lostMonstersOnFailover <= LOAD_SIM_THRESHOLDS.maxOpenFieldLostMonsters &&
        openField20p.duplicateKills <= LOAD_SIM_THRESHOLDS.maxOpenFieldDuplicateKills &&
        openField20p.totalAuthoritativeKills > 0 &&
        openField20p.totalRewardSettlements === openField20p.totalAuthoritativeKills,
      detail: `failovers=${openField20p.failoverCount} (${openField20p.hostChain.join('->')}), bossHp=${openField20p.portalFailoverBossHpBefore}/${openField20p.bgFailoverBossHpBefore}, lostMobs=${openField20p.lostMonstersOnFailover}, kills=${openField20p.totalAuthoritativeKills}, dupKills=${openField20p.duplicateKills}`
    },
    openFieldZeroGhostCleanup: {
      passed:
        openField20p.ghostMonstersAfterHops <= LOAD_SIM_THRESHOLDS.maxOpenFieldGhostMonsters &&
        openField20p.ghostSubscriptionsAfterHops === 0 &&
        openField20p.leakedSubscriptionsAfterDisconnect === 0,
      detail: `ghostMobs=${openField20p.ghostMonstersAfterHops}, ghostSubs=${openField20p.ghostSubscriptionsAfterHops}, postDisconnectLeaks=${openField20p.leakedSubscriptionsAfterDisconnect}`
    },
    openField5x4PartySynergyAndBatch: {
      passed:
        openField20p.partyCount === 5 &&
        openField20p.totalOpenFieldWithPartyFanoutPerSec <=
          LOAD_SIM_THRESHOLDS.openFieldMaxFanoutPerSec &&
        openField20p.full4pSynergyEvaluations > 0 &&
        openField20p.dynamic3pSynergyAfterPortal > 0 &&
        openField20p.partyKillsBatched === openField20p.totalRewardSettlements &&
        openField20p.partyBatchFlushes > 0 &&
        openField20p.partyDuplicateBatchSettlements === 0 &&
        openField20p.partyExpOverflowViolations === 0 &&
        openField20p.maxLevelClampedIntact,
      detail: `parties=${openField20p.partyCount}x4p, fanoutWithPartySync=${openField20p.totalOpenFieldWithPartyFanoutPerSec} msg/s, syn4p=${openField20p.full4pSynergyEvaluations}/syn3p=${openField20p.dynamic3pSynergyAfterPortal}, batchedKills=${openField20p.partyKillsBatched}->flushes=${openField20p.partyBatchFlushes}(saved=${openField20p.partyRpcSavedKills}), bonusPcts=[${openField20p.observedPartyBonusPcts.join(',')}], dupBatches=${openField20p.partyDuplicateBatchSettlements}, overflow=${openField20p.partyExpOverflowViolations}, lv60Clamp=${openField20p.maxLevelClampedIntact}`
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
    openField20p,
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
  if (result.openField20p) {
    const of = result.openField20p;
    lines.push('[5. 단일 맵 20인 오픈필드 공유 몬스터 동시 사냥 · 호스트 승계 (Phase 4-3)]');
    lines.push(
      `  - 초당 오픈필드 총 팬아웃(TX+RX)=${of.fanoutPerSec} msg/s (호스트 스냅샷 팬아웃=${of.hostSnapshotFanoutPerSec} msg/s) | 초당 RX: 무최적화=${of.baselineOpenFieldRxPerSec} -> 최적화=${of.optimizedOpenFieldRxPerSec} msg/s (절감률 -${of.openFieldRxReductionPct}%)`
    );
    lines.push(
      `  - 적응형 스로틀 구간=${of.tiersUsed.join(',')} (호스트 ${of.throttleProfile.hostDeltaIntervalMs}ms / 타격 배치 ${of.throttleProfile.hitBatchIntervalMs}ms / 보간 ${of.throttleProfile.interpDurationSec}s) | 원시 타격 ${of.rawHitsGenerated}회 -> 배치 패킷 ${of.hitBatchPacketsSent}건 | AOI 외곽 비교전 몹 델타 제외=${of.culledIdleOutOfAoiTuples}튜플`
    );
    lines.push(
      `  - 교전 중 호스트 자동 승계=${of.failoverCount}회 (${of.hostChain.join(' -> ')}) | 보스 HP 무손실 보존=${of.bossHpPreservedOnFailover} (포탈 ${of.portalFailoverBossHpBefore}->${of.portalFailoverBossHpAfter}, 백그라운드 ${of.bgFailoverBossHpBefore}->${of.bgFailoverBossHpAfter}) | 몬스터 유실=${of.lostMonstersOnFailover}건 | 처치=${of.totalAuthoritativeKills}건(중복=${of.duplicateKills}건)`
    );
    lines.push(
      `  - 맵 이동 반복 후 고스트 몬스터=${of.ghostMonstersAfterHops}건 | 고스트 구독=${of.ghostSubscriptionsAfterHops}건 | 종료 후 누수=${of.leakedSubscriptionsAfterDisconnect}건`
    );
    lines.push(
      `  - [G3-2 5개×4인 풀파티 동시 교전·배치 정산] 시너지 판정=${of.partySynergyEvaluations}회(4인풀=${of.full4pSynergyEvaluations}, 포탈후3인=${of.dynamic3pSynergyAfterPortal}) | 배치 정산=${of.partyKillsBatched}킬->${of.partyBatchFlushes}회(RPC 절감 ${of.partyRpcSavedKills}회, 적용배율 ${of.observedPartyBonusPcts.join('/')}%) | 파티포함 총팬아웃=${of.totalOpenFieldWithPartyFanoutPerSec} msg/s | 중복정산=${of.partyDuplicateBatchSettlements}건 | 초과지급=${of.partyExpOverflowViolations}건 | Lv.60 클램핑=${of.maxLevelClampedIntact}`
    );
  }
  lines.push('[Stage 9 + Phase 4 핵심 게이트 판정]');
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
