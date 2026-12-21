import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  VALID_MONSTER_SYNC_MODES,
  validateMapsDoc
} from '../../src/data/schema.js';
import { DEFAULT_CONTENT_DOCS } from '../../src/data/loader.js';
import { GameData } from '../../src/data/gameData.js';
import {
  buildMapFromDefinition,
  resolveMapMonsterSyncMode
} from '../../src/world/mapGen.js';
import {
  SNAPSHOT_KIND_FULL,
  SNAPSHOT_KIND_DELTA,
  BOSS_SLOT_BASE,
  packMonsterStateFlags,
  unpackMonsterStateFlags,
  decodeMonsterTuple,
  encodeMonsterSnapshot,
  applyMonsterSnapshot,
  createEmptySnapshotState,
  snapshotStateToArrays
} from '../../src/net/monsterSnapshot.js';
import {
  HOST_HEARTBEAT_TIMEOUT_MS,
  HOST_NORMAL_BROADCAST_INTERVAL_MS,
  HOST_RELAXED_BROADCAST_INTERVAL_MS,
  resolveEffectiveMonsterSyncMode,
  electMapMonsterHost,
  createOpenFieldHostCoordinator
} from '../../src/net/openFieldHost.js';
import { createRealtimeClient } from '../../src/net/realtime.js';
import { createPresenceManager } from '../../src/net/presence.js';
import { RemotePlayers } from '../../src/game/remotePlayers.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { createMonsterState } from '../../src/ai/monsterAI.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

function createInMemoryRealtimeBroker() {
  const topics = new Map();

  function ensureTopic(topicName) {
    if (!topics.has(topicName)) {
      topics.set(topicName, {
        subscribers: new Set(),
        presenceByKey: new Map()
      });
    }
    return topics.get(topicName);
  }

  function clonePresence(presenceByKey) {
    const out = {};
    for (const [k, metas] of presenceByKey.entries()) {
      if (Array.isArray(metas) && metas.length > 0) {
        out[k] = metas.map((m) => ({ ...m }));
      }
    }
    return out;
  }

  function createClientFn() {
    const owned = new Set();

    function channel(topicName, opts = {}) {
      const presenceKey = String(opts?.config?.presence?.key ?? 'anon');
      const broadcastHandlers = new Map();
      const presenceHandlers = new Map();
      let subscribeCb = null;
      let subscribed = false;
      let removed = false;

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
          if (!subscribed || removed) return;
          for (const fn of broadcastHandlers.get(event) || []) {
            fn({ type: 'broadcast', event, payload: structuredClone(payload) });
          }
        },
        _deliverPresence(event, payload) {
          if (!subscribed || removed) return;
          for (const fn of presenceHandlers.get(event) || []) {
            fn(payload);
          }
        },
        subscribe(cb) {
          subscribeCb = cb;
          queueMicrotask(() => {
            if (removed) return;
            subscribed = true;
            ensureTopic(topicName).subscribers.add(ch);
            subscribeCb?.('SUBSCRIBED');
            ch._deliverPresence('sync', {});
          });
          return ch;
        },
        async send({ type, event, payload } = {}) {
          if (!subscribed || removed) return 'error';
          if (type === 'broadcast') {
            const room = ensureTopic(topicName);
            for (const peerCh of Array.from(room.subscribers)) {
              if (peerCh !== ch) {
                peerCh._deliverBroadcast(event, payload);
              }
            }
          }
          return 'ok';
        },
        async track(meta = {}) {
          if (!subscribed || removed) return 'error';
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
          if (room.presenceByKey.delete(presenceKey)) {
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
          return room ? clonePresence(room.presenceByKey) : {};
        },
        async unsubscribe() {
          subscribed = false;
          removed = true;
          owned.delete(ch);
          const room = topics.get(topicName);
          if (room) {
            room.subscribers.delete(ch);
            room.presenceByKey.delete(presenceKey);
            for (const peerCh of Array.from(room.subscribers)) {
              peerCh._deliverPresence('sync', {});
            }
          }
          subscribeCb?.('CLOSED');
          return 'ok';
        }
      };

      owned.add(ch);
      return ch;
    }

    return {
      channel,
      removeChannel: async (ch) => (ch ? ch.unsubscribe() : 'ok'),
      removeAllChannels: async () => {
        const list = Array.from(owned);
        owned.clear();
        await Promise.all(list.map((c) => c.unsubscribe()));
        return [];
      }
    };
  }

  return { createClientFn, topics };
}

function createMultiplayerClientHarness({ broker, characterId, nickname, mapId = 'ash_forest', x = 10, y = 10 }) {
  if (!SoundEngine.isMuted?.()) SoundEngine.toggleMute?.();
  const rt = createRealtimeClient({ createClientFn: broker.createClientFn });
  const pr = createPresenceManager(rt);

  const state = {
    net: {
      RealtimeClient: rt,
      PresenceManager: pr,
      ready: Promise.resolve()
    },
    callbacks: {
      onLog: () => {},
      onHudUpdate: () => {},
      onOpenModal: () => {},
      onInventoryChanged: () => {}
    }
  };
  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: () => {}
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));

  const charData = {
    ...GameData.createNewCharacter(nickname, 'knight'),
    id: characterId,
    mapId,
    x,
    y
  };

  return {
    rt,
    pr,
    state,
    entities,
    combat,
    loop,
    charData
  };
}

describe('[P-OpenField-1] Phase 4-1 오픈필드 기반: monsterSyncMode 스키마·호스트 선출·무손실 승계·델타 스냅샷', () => {
  beforeEach(() => {
    RemotePlayers.clear();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
  });

  afterEach(() => {
    RemotePlayers.clear();
    vi.restoreAllMocks();
  });

  it('1) 맵 스키마 검증: 모든 맵(별칭 포함 8개 조회 키)에 monsterSyncMode가 정의되고 사냥터/던전 기본값은 shared, 안전지대는 비전투 보호를 유지해야 한다', () => {
    expect(VALID_MONSTER_SYNC_MODES).toEqual(['shared', 'local']);

    const combatMapKeys = [
      'ash_forest',
      'waveend_isle',
      'scale_valley',
      'hellfire_plain',
      'dawn_meadow',
      'forest'
    ];
    for (const key of combatMapKeys) {
      const map = GameData.MAPS[key];
      expect(map).toBeDefined();
      expect(map.isSafeZone).toBe(false);
      expect(map.monsterSyncMode).toBe('shared');
      expect(resolveEffectiveMonsterSyncMode(map)).toBe('shared');
    }

    for (const safeKey of ['whisper_isle', 'village']) {
      const safeMap = GameData.MAPS[safeKey];
      expect(safeMap).toBeDefined();
      expect(safeMap.isSafeZone).toBe(true);
      expect(safeMap.monsterSyncMode).toBe('local');
      expect(resolveEffectiveMonsterSyncMode(safeMap)).toBe('safe');
    }

    // monsterSyncMode 생략된 신규 필드/던전 정의 시 기본값 'shared', 안전지대는 'local'
    const builtDungeon = buildMapFromDefinition({
      id: 'abyss_crypt',
      name: '심연 지하묘지',
      type: 'dungeon',
      tileset: 'valley_ruins',
      width: 30,
      height: 30,
      safe: false,
      spawns: [],
      portals: []
    });
    expect(builtDungeon.monsterSyncMode).toBe('shared');
    expect(resolveMapMonsterSyncMode({ type: 'field', safe: false })).toBe('shared');
    expect(resolveMapMonsterSyncMode({ type: 'field', safe: false, monsterSyncMode: 'local' })).toBe('local');

    // 잘못된 monsterSyncMode 입력은 스키마 검증기에서 즉시 검출
    const invalidDoc = {
      schemaVersion: 1,
      maps: [
        {
          ...DEFAULT_CONTENT_DOCS.maps.maps[1],
          id: 'bad_sync_map',
          monsterSyncMode: 'invalid_p2p'
        }
      ]
    };
    const res = validateMapsDoc(invalidDoc, { logger: null, strict: true });
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toMatchObject({
      id: 'bad_sync_map',
      field: 'monsterSyncMode'
    });
  });

  it('2) 20인 결정론적 호스트 선출 및 승계: 활성 탭 우선 -> 진입 시각 -> ID 순서를 보장하고 백그라운드 전환·퇴장·하트비트 지연(>1.8초)·전원 절전 저주기 폴백을 처리해야 한다', () => {
    const baseNow = 500_000;
    const twentyPeers = Array.from({ length: 20 }, (_, i) => ({
      characterId: `char_${String(i + 1).padStart(2, '0')}`,
      map: 'ash_forest',
      visibilityState: i < 3 ? 'hidden' : 'visible', // 01~03은 백그라운드 탭, 04~20은 활성 탭
      powerSave: i === 3, // 04는 OLED 절전 중 -> 첫 순수 활성 탭은 char_05
      joinedAt: baseNow + i * 100,
      lastSeenAt: baseNow + 2000
    }));

    const forwardElection = electMapMonsterHost(twentyPeers, {
      mapId: 'ash_forest',
      nowMs: baseNow + 2500
    });
    const reversedElection = electMapMonsterHost([...twentyPeers].reverse(), {
      mapId: 'ash_forest',
      nowMs: baseNow + 2500
    });

    // 배열 순서와 무관하게 100% 동일한 결정론적 호스트 선출 (char_01~04를 건너뛰고 활성 탭 최선참 char_05 선출)
    expect(forwardElection.hostId).toBe('char_05');
    expect(reversedElection.hostId).toBe('char_05');
    expect(forwardElection.orderedCandidateIds).toEqual(reversedElection.orderedCandidateIds);
    expect(forwardElection.cadenceMode).toBe('normal');
    expect(forwardElection.broadcastIntervalMs).toBe(HOST_NORMAL_BROADCAST_INTERVAL_MS);

    // 동시 진입(동일 joinedAt) 시 characterId 사전순 타이브레이커 검증
    const tieElection = electMapMonsterHost(
      [
        { characterId: 'hero_zeta', map: 'ash_forest', visibilityState: 'visible', joinedAt: 1000 },
        { characterId: 'hero_alpha', map: 'ash_forest', visibilityState: 'visible', joinedAt: 1000 }
      ],
      { mapId: 'ash_forest', nowMs: 1200 }
    );
    expect(tieElection.hostId).toBe('hero_alpha');

    // char_05가 하트비트 임계시간(1800ms) 초과 스냅샷 지연 시 즉시 다음 활성 탭(char_06) 승계
    const timeoutFailover = electMapMonsterHost(twentyPeers, {
      mapId: 'ash_forest',
      nowMs: baseNow + 5000,
      currentHostId: 'char_05',
      lastHostBroadcastAt: baseNow + 5000 - (HOST_HEARTBEAT_TIMEOUT_MS + 50)
    });
    expect(timeoutFailover.previousHostTimedOut).toBe(true);
    expect(timeoutFailover.failoverOccurred).toBe(true);
    expect(timeoutFailover.hostId).toBe('char_06');

    // 맵 내 접속자 전원이 백그라운드 또는 OLED 절전 상태일 때 최우선 생존 클라이언트가 저주기(relaxed, 1000ms)로 루프 유지
    const allDormantPeers = [
      { characterId: 'char_b', map: 'ash_forest', visibilityState: 'hidden', powerSave: false, joinedAt: 2000 },
      { characterId: 'char_a', map: 'ash_forest', visibilityState: 'visible', powerSave: true, joinedAt: 1000 },
      { characterId: 'char_c', map: 'ash_forest', visibilityState: 'hidden', powerSave: true, joinedAt: 3000 }
    ];
    const dormantVerdict = electMapMonsterHost(allDormantPeers, {
      mapId: 'ash_forest',
      nowMs: 4000
    });
    expect(dormantVerdict.hostId).toBe('char_a');
    expect(dormantVerdict.isAllDormant).toBe(true);
    expect(dormantVerdict.cadenceMode).toBe('relaxed');
    expect(dormantVerdict.broadcastIntervalMs).toBe(HOST_RELAXED_BROADCAST_INTERVAL_MS);
  });

  it('3) 경량 숫자 배열 튜플 및 Delta 스냅샷 직렬화/역직렬화: 모든 튜플 원소가 순수 숫자이며 미변경 몬스터 생략·사망 슬롯(rm)·리스폰 타이머를 무손실 복원해야 한다', () => {
    const spawnZones = GameData.MAPS.ash_forest.spawnZones;
    const monsters = [
      {
        slotId: 0,
        monsterId: 'orc_warrior',
        x: 13.45,
        y: 12.8,
        homeX: 13.5,
        homeY: 13.0,
        hp: 140,
        maxHp: 210,
        targetActorId: 'char_01',
        aiState: 'chase',
        facing: 1,
        provoked: true
      },
      {
        slotId: 1,
        monsterId: 'skeleton_archer',
        x: 21.5,
        y: 14.0,
        homeX: 21.5,
        homeY: 14.0,
        hp: 165,
        maxHp: 165,
        targetActorId: null,
        aiState: 'idle',
        facing: -1
      },
      {
        slotId: BOSS_SLOT_BASE,
        monsterId: 'ember_tomb_lord',
        isBoss: true,
        x: 33.25,
        y: 34.1,
        homeX: 34.0,
        homeY: 34.0,
        hp: 1850,
        maxHp: 4200,
        targetActorId: 'char_02',
        aiState: 'attack',
        facing: -1,
        provoked: true
      }
    ];
    const respawnQueue = [{ slotId: 2, zoneIdx: 0, zone: spawnZones[0], timer: 5.25 }];

    // 1. Full 스냅샷 인코딩 검증
    const fullEncoded = encodeMonsterSnapshot({
      monsters,
      respawnQueue,
      spawnZones,
      bossKillGauge: 11,
      mapId: 'ash_forest',
      hostId: 'char_01',
      epoch: 1,
      seq: 1,
      ts: 10_000
    });

    expect(fullEncoded.packet.k).toBe(SNAPSHOT_KIND_FULL);
    expect(fullEncoded.packet.m).toHaveLength(3);
    // 모든 몬스터 튜플과 리스폰 튜플의 원소가 100% 숫자(number)인지 검증
    for (const tuple of fullEncoded.packet.m) {
      expect(Array.isArray(tuple)).toBe(true);
      expect(tuple.every((v) => typeof v === 'number')).toBe(true);
    }
    for (const rTuple of fullEncoded.packet.rq) {
      expect(rTuple.every((v) => typeof v === 'number')).toBe(true);
    }

    // 장황한 객체 JSON 대비 컴팩트 패킷 크기 절감 확인
    const verboseJsonBytes = JSON.stringify({ monsters, respawnQueue }).length;
    const compactFullBytes = JSON.stringify(fullEncoded.packet).length;
    expect(compactFullBytes).toBeLessThan(verboseJsonBytes * 0.65);

    // 2. Delta 스냅샷: slot 1(해골 궁수)은 미변경, slot 0 사망(리스폰 추가), 보스 HP 감소(1850 -> 1320)
    const nextMonsters = [
      { ...monsters[1] }, // 변경 없음 -> Delta 튜플에서 생략되어야 함
      {
        ...monsters[2],
        x: 32.9,
        y: 33.85,
        hp: 1320,
        targetActorId: 'char_03'
      }
    ];
    const nextRespawns = [
      { slotId: 2, zoneIdx: 0, zone: spawnZones[0], timer: 5.05 },
      { slotId: 0, zoneIdx: 0, zone: spawnZones[0], timer: 6.0 }
    ];

    const deltaEncoded = encodeMonsterSnapshot({
      monsters: nextMonsters,
      respawnQueue: nextRespawns,
      spawnZones,
      bossKillGauge: 12,
      mapId: 'ash_forest',
      hostId: 'char_01',
      epoch: 1,
      seq: 2,
      ts: 10_200,
      prevBaseline: fullEncoded.nextBaseline
    });

    expect(deltaEncoded.packet.k).toBe(SNAPSHOT_KIND_DELTA);
    expect(deltaEncoded.packet.m).toHaveLength(1); // 오직 변경된 보스 1개 슬롯만 전송
    expect(deltaEncoded.packet.m[0][0]).toBe(BOSS_SLOT_BASE);
    expect(deltaEncoded.packet.rm).toEqual([0]); // 사망한 slot 0 제거 목록
    expect(deltaEncoded.packet.bg).toBe(12);

    // 3. 수신측 역직렬화 및 상태 병합 무결성 확인
    const s0 = createEmptySnapshotState('ash_forest');
    const r1 = applyMonsterSnapshot(s0, fullEncoded.packet);
    expect(r1.applied).toBe(true);
    expect(r1.needsKeyframe).toBe(false);

    const r2 = applyMonsterSnapshot(r1.state, deltaEncoded.packet);
    expect(r2.applied).toBe(true);
    expect(r2.needsKeyframe).toBe(false);

    const restored = snapshotStateToArrays(r2.state);
    expect(restored.bossKillGauge).toBe(12);
    expect(restored.monsters.map((m) => m.slotId)).toEqual([1, BOSS_SLOT_BASE]);

    const restoredArcher = restored.monsters.find((m) => m.slotId === 1);
    expect(restoredArcher.hp).toBe(165);
    expect(restoredArcher.x).toBeCloseTo(21.5, 2);

    const restoredBoss = restored.monsters.find((m) => m.slotId === BOSS_SLOT_BASE);
    expect(restoredBoss.monsterId).toBe('ember_tomb_lord');
    expect(restoredBoss.hp).toBe(1320);
    expect(restoredBoss.maxHp).toBe(4200);
    expect(restoredBoss.x).toBeCloseTo(32.9, 2);
    expect(restoredBoss.y).toBeCloseTo(33.85, 2);
    expect(restoredBoss.homeX).toBeCloseTo(34.0, 2);
    expect(restoredBoss.targetActorId).toBe('char_03');
    expect(restoredBoss.aiState).toBe('attack');
    expect(restoredBoss.isBoss).toBe(true);

    expect(restored.respawnQueue.map((r) => r.slotId)).toEqual([0, 2]);
    expect(restored.respawnQueue.find((r) => r.slotId === 0).timer).toBeCloseTo(6.0, 2);
    expect(restored.respawnQueue.find((r) => r.slotId === 2).timer).toBeCloseTo(5.05, 2);

    // 플래그 비트패킹 및 8-원소 외부 튜플 하위 호환 확인
    const flags = packMonsterStateFlags({
      aiState: 'return',
      facing: 1,
      isBoss: false,
      provoked: false,
      isFleeing: true,
      stunTimer: 0.8,
      bindTimer: 1.2,
      isSummonedMinion: true
    });
    expect(unpackMonsterStateFlags(flags)).toEqual({
      aiState: 'return',
      facing: 1,
      isBoss: false,
      provoked: false,
      isFleeing: true,
      isStunned: true,
      isBound: true,
      isSummonedMinion: true
    });
    const decoded8 = decodeMonsterTuple([7, 'orc_warrior', 15.25, 18.5, 95, 200, 'hero_7', flags]);
    expect(decoded8.slotId).toBe(7);
    expect(decoded8.monsterId).toBe('orc_warrior');
    expect(decoded8.x).toBeCloseTo(15.25, 2);
    expect(decoded8.targetActorId).toBe('hero_7');
  });

  it('4) 교전 중 호스트 이탈(백그라운드 전환 및 포탈 퇴장/타임아웃) 시 보스 남은 HP·좌표·어그로 타겟·리스폰 타이머를 초기화 없이 그대로 승계해야 한다', async () => {
    const broker = createInMemoryRealtimeBroker();
    const clientA = createMultiplayerClientHarness({
      broker,
      characterId: 'char_host_A',
      nickname: '선발대장',
      mapId: 'ash_forest',
      x: 20,
      y: 20
    });
    const clientB = createMultiplayerClientHarness({
      broker,
      characterId: 'char_peer_B',
      nickname: '후발용사',
      mapId: 'ash_forest',
      x: 21,
      y: 20
    });

    clientA.loop.startSession('8801', '선발대장', '1111', clientA.charData);
    clientA.loop.stopLoop();
    await new Promise((r) => setTimeout(r, 20));

    clientB.loop.startSession('8801', '후발용사', '2222', clientB.charData);
    clientB.loop.stopLoop();
    await new Promise((r) => setTimeout(r, 20));

    // A가 먼저 진입했으므로 A가 호스트, B가 팔로워여야 함
    clientA.loop.stepTick(0.05, Date.now(), Date.now());
    await new Promise((r) => setTimeout(r, 10));
    clientB.loop.stepTick(0.05, Date.now(), Date.now());

    expect(clientA.loop.getOpenFieldHostState().isHost).toBe(true);
    expect(clientA.loop.getOpenFieldHostState().currentHostId).toBe('char_host_A');
    expect(clientB.loop.getOpenFieldHostState().isHost).toBe(false);
    expect(clientB.loop.getOpenFieldHostState().currentHostId).toBe('char_host_A');

    // 호스트 A에서 일반 몬스터 1마리 처치(리스폰 대기 4.4초) + 보스 강림 후 교전 중 체력 1540/4200 상태로 세팅
    const deadSlotMob = clientA.state.monsters.find((m) => m.slotId === 0);
    const deadZone = deadSlotMob.zoneRef;
    clientA.state.monsters = clientA.state.monsters.filter((m) => m.slotId !== 0);
    clientA.state.respawnQueue.push({
      slotId: 0,
      zoneIdx: 0,
      zone: deadZone,
      timer: 4.4
    });

    const bossTpl = GameData.MONSTERS.ember_tomb_lord;
    const liveBoss = createMonsterState(
      bossTpl,
      { x: 23.2, y: 20.4, homeX: 23.5, homeY: 20.5 },
      'boss_ash_forest_1000'
    );
    liveBoss.slotId = BOSS_SLOT_BASE;
    liveBoss.hp = 1540;
    liveBoss.maxHp = bossTpl.maxHp;
    liveBoss.aiState = 'attack';
    liveBoss.targetActorId = 'char_peer_B';
    liveBoss.provoked = true;
    clientA.state.monsters.push(liveBoss);
    clientA.state.forestBossKillGauge = 7;

    // 승계 후 교전 지속 중 보스 강타에 사망 귀환하지 않도록 고레벨 체력 부여
    clientB.state.player.level = 35;
    clientB.combat.recalcStats();
    clientB.state.player.hp = clientB.state.derivedStats.maxHp;

    // 호스트 A가 스냅샷 송신 -> 팔로워 B에 보스(HP 1540) 및 리스폰 큐가 동기화됨
    const syncTs = Date.now() + 300;
    clientA.loop.broadcastOpenFieldSnapshotIfDue(syncTs, { force: true });
    await new Promise((r) => setTimeout(r, 15));

    const bBossBeforeFailover = clientB.state.monsters.find((m) => m.slotId === BOSS_SLOT_BASE);
    expect(bBossBeforeFailover).toBeDefined();
    expect(bBossBeforeFailover.hp).toBe(1540);
    expect(bBossBeforeFailover.targetActorId).toBe('char_peer_B');
    expect(clientB.state.respawnQueue.some((r) => r.slotId === 0)).toBe(true);

    // 호스트 A가 마을(whisper_isle)로 포탈 이탈!
    clientA.entities.enterMap('whisper_isle', 13, 15);
    await new Promise((r) => setTimeout(r, 20));

    // B가 즉시 호스트를 승계하고, 교전 중이던 보스 HP·좌표·어그로·리스폰 타이머가 초기화되지 않아야 함
    clientB.loop.stepTick(0.05, syncTs + 100, syncTs + 100);
    const bHostAfter = clientB.loop.getOpenFieldHostState();
    expect(bHostAfter.isHost).toBe(true);
    expect(bHostAfter.currentHostId).toBe('char_peer_B');
    expect(bHostAfter.epoch).toBeGreaterThanOrEqual(2);

    const inheritedBoss = clientB.state.monsters.find((m) => m.slotId === BOSS_SLOT_BASE);
    expect(inheritedBoss).toBeDefined();
    expect(inheritedBoss.hp).toBe(1540); // 체력 100% 초기화 절대 금지
    expect(Math.hypot(inheritedBoss.x - 23.2, inheritedBoss.y - 20.4)).toBeLessThan(0.5);
    expect(inheritedBoss.targetActorId).toBe('char_peer_B');
    expect(clientB.state.forestBossKillGauge).toBe(7);

    const inheritedRespawn = clientB.state.respawnQueue.find((r) => r.slotId === 0);
    expect(inheritedRespawn).toBeDefined();
    expect(inheritedRespawn.timer).toBeGreaterThan(3.5);
    expect(inheritedRespawn.timer).toBeLessThanOrEqual(4.4);

    // 새 호스트 B에서 남은 리스폰 시간만큼 틱을 진행하면 slotId 0 몬스터가 정상 리스폰되어야 함
    for (let i = 0; i < 95; i += 1) {
      const t = syncTs + 200 + i * 50;
      clientB.loop.stepTick(0.05, t, t);
    }
    expect(clientB.state.monsters.some((m) => m.slotId === 0 && m.hp > 0)).toBe(true);

    await clientA.loop.disconnectMultiplayer();
    await clientB.loop.disconnectMultiplayer();
  });

  it('5) 백그라운드 전환 및 하트비트 타임아웃 시 순수 코디네이터 상태 승계 + 운영 중 local 모드 즉시 폴백 검증', async () => {
    // 5-A: 코디네이터 3인(A -> B -> C) 백그라운드 전환 및 하트비트 타임아웃 연속 승계
    const coordA = createOpenFieldHostCoordinator();
    const coordB = createOpenFieldHostCoordinator();
    const coordC = createOpenFieldHostCoordinator();

    const mapObj = GameData.MAPS.scale_valley;
    coordA.resetMapState(mapObj, 'p1', 1000);
    coordB.resetMapState(mapObj, 'p2', 1100);
    coordC.resetMapState(mapObj, 'p3', 1200);

    const peersFor = (selfId, visP1 = 'visible') =>
      [
        { characterId: 'p1', map: 'scale_valley', visibilityState: visP1, joinedAt: 1000 },
        { characterId: 'p2', map: 'scale_valley', visibilityState: 'visible', joinedAt: 1100 },
        { characterId: 'p3', map: 'scale_valley', visibilityState: 'visible', joinedAt: 1200 }
      ].filter((p) => p.characterId !== selfId);

    expect(coordA.evaluate(peersFor('p1'), 1300).isHost).toBe(true);
    expect(coordB.evaluate(peersFor('p2'), 1300).hostId).toBe('p1');
    expect(coordC.evaluate(peersFor('p3'), 1300).hostId).toBe('p1');

    // p1이 교전 스냅샷 방송 후 백그라운드 탭으로 전환 -> p2가 즉시 호스트 승계
    const snap1 = coordA.buildBroadcastIfDue(
      {
        monsters: [
          {
            slotId: 0,
            monsterId: 'wolf_kin',
            x: 14.2,
            y: 25.8,
            homeX: 13.0,
            homeY: 26.5,
            hp: 95,
            maxHp: 320,
            targetActorId: 'p2',
            aiState: 'chase'
          }
        ],
        respawnQueue: [{ slotId: 1, zoneIdx: 0, timer: 3.8 }],
        bossKillGauge: 4
      },
      1400,
      { force: true }
    );
    coordB.receiveSnapshot(snap1.packet, 1400);
    coordC.receiveSnapshot(snap1.packet, 1400);

    coordA.setSelfActivity({ visibilityState: 'hidden' }, 1500);
    const hostStatePkt = coordA.buildHostStatePacket(1500, 'visibilitychange');
    coordB.onPeerHostState(hostStatePkt, 1500);
    coordC.onPeerHostState(hostStatePkt, 1500);

    const vB = coordB.evaluate(peersFor('p2', 'hidden'), 1500);
    expect(vB.isHost).toBe(true);
    expect(vB.promotedToHost).toBe(true);
    expect(vB.inheritedSnapshot.monsters[0].hp).toBe(95);
    expect(vB.inheritedSnapshot.monsters[0].targetActorId).toBe('p2');
    // t=1400(3.8s) -> t=1500(100ms 경과) 반영되어 정확히 3.7s 잔여 타이머 승계
    expect(vB.inheritedSnapshot.respawnQueue[0].timer).toBeCloseTo(3.7, 2);

    // 이제 새 호스트 p2가 1.8초 초과(2,050ms) 동안 스냅샷 무응답 -> p3가 타임아웃 감지 후 즉시 호스트 승계!
    const snap2 = coordB.buildBroadcastIfDue(
      {
        monsters: vB.inheritedSnapshot.monsters,
        respawnQueue: vB.inheritedSnapshot.respawnQueue,
        bossKillGauge: 4
      },
      1550,
      { force: true }
    );
    coordC.receiveSnapshot(snap2.packet, 1550);

    const vCTimeout = coordC.evaluate(peersFor('p3', 'hidden'), 1550 + HOST_HEARTBEAT_TIMEOUT_MS + 250);
    expect(vCTimeout.isHost).toBe(true);
    expect(vCTimeout.previousHostTimedOut).toBe(true);
    expect(vCTimeout.inheritedSnapshot.monsters[0].hp).toBe(95);
    expect(vCTimeout.inheritedSnapshot.respawnQueue[0].timer).toBeCloseTo(
      3.7 - (HOST_HEARTBEAT_TIMEOUT_MS + 250) / 1000,
      2
    );

    // 5-B: 운영 중 특정 맵(dawn_meadow)의 monsterSyncMode를 'shared' -> 'local'로 즉시 전환 시 개인 스폰 폴백 검증
    const broker = createInMemoryRealtimeBroker();
    const c1 = createMultiplayerClientHarness({
      broker,
      characterId: 'local_fb_1',
      nickname: '로컬폴백A',
      mapId: 'dawn_meadow',
      x: 10,
      y: 15
    });
    const c2 = createMultiplayerClientHarness({
      broker,
      characterId: 'local_fb_2',
      nickname: '로컬폴백B',
      mapId: 'dawn_meadow',
      x: 12,
      y: 15
    });

    const originalMode = GameData.MAPS.dawn_meadow.monsterSyncMode;
    try {
      c1.loop.startSession('8802', '로컬폴백A', '1111', c1.charData);
      c1.loop.stopLoop();
      await new Promise((r) => setTimeout(r, 15));

      c2.loop.startSession('8802', '로컬폴백B', '2222', c2.charData);
      c2.loop.stopLoop();
      await new Promise((r) => setTimeout(r, 15));

      expect(c2.loop.getOpenFieldHostState().mode).toBe('shared');
      expect(c2.loop.getOpenFieldHostState().role).toBe('follower');

      // 운영 중 dawn_meadow를 'local' 모드로 전환
      GameData.MAPS.dawn_meadow.monsterSyncMode = 'local';
      c1.loop.stepTick(0.05, Date.now(), Date.now());
      c2.loop.stepTick(0.05, Date.now(), Date.now());

      expect(c1.loop.getOpenFieldHostState().mode).toBe('local');
      expect(c2.loop.getOpenFieldHostState().mode).toBe('local');
      expect(c2.state.monsters).toHaveLength(15); // dawn_meadow 전체 개인 스폰(6+5+4=15) 즉시 복원

      // c1의 몬스터를 전멸시키고 강제 스냅샷을 보내도 c2의 개인 스폰 몬스터는 전혀 영향받지 않아야 함
      c1.state.monsters = [];
      c1.rt.sendCombat({
        type: 'monster_snapshot',
        v: 1,
        k: SNAPSHOT_KIND_FULL,
        map: 'dawn_meadow',
        host: 'local_fb_1',
        ep: 99,
        seq: 1,
        ts: Date.now(),
        m: []
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(c2.state.monsters).toHaveLength(15);
    } finally {
      GameData.MAPS.dawn_meadow.monsterSyncMode = originalMode;
      await c1.loop.disconnectMultiplayer();
      await c2.loop.disconnectMultiplayer();
    }
  });
});
