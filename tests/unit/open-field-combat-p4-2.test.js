import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { SocialService } from '../../src/net/social.js';
import { createRealtimeClient } from '../../src/net/realtime.js';
import { createPresenceManager } from '../../src/net/presence.js';
import { RemotePlayers } from '../../src/game/remotePlayers.js';
import { createMonsterState } from '../../src/ai/monsterAI.js';
import { BOSS_SLOT_BASE } from '../../src/net/monsterSnapshot.js';
import {
  MIN_REGULAR_RESPAWN_SEC,
  resolvePopulationRespawnMultiplier,
  calcPopulationScaledRespawnSec,
  recordMonsterThreat,
  selectAuthoritativeAggroTarget,
  beginMonsterPositionInterpolation,
  stepMonsterPositionInterpolation,
  evaluateCombatFloatingText
} from '../../src/net/openFieldCombat.js';
import {
  classifyMonsterTargetRelation,
  selectAutoTarget
} from '../../src/core/autoPolicy.js';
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

function createCombatClient({
  broker,
  characterId,
  nickname,
  classId = 'knight',
  level = 24,
  mapId = 'ash_forest',
  x = 15,
  y = 15
}) {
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
    ...GameData.createNewCharacter(nickname, classId),
    id: characterId,
    level,
    mapId,
    x,
    y
  };

  return { rt, pr, state, actions, entities, combat, loop, charData };
}

describe('[P-OpenField-2] Phase 4-2 오픈필드 전투 연동: 공통 몹 어그로·4직업 협공·스틸 방지·인원 비례 리스폰', () => {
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
    SessionManager.clearSession?.();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('1) 4직업(기사·엘프·암살자·법사) 공통 보스/몬스터 동시 타격 시 공통 HP 차감·전열 스턴 어그로·치유 지원·동시 막타 단일 정산(중복 보상 0건, 타격당 DB RPC 0건)을 보장해야 한다', async () => {
    const rpcCalls = [];
    vi.stubGlobal('fetch', async (url) => {
      rpcCalls.push(String(url));
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
    });

    const broker = createInMemoryRealtimeBroker();
    const knightHost = createCombatClient({
      broker,
      characterId: 'p_knight',
      nickname: '전열기사',
      classId: 'knight',
      level: 28,
      mapId: 'ash_forest',
      x: 20.0,
      y: 20.0
    });
    const elfPeer = createCombatClient({
      broker,
      characterId: 'p_elf',
      nickname: '원거리엘프',
      classId: 'elf',
      level: 28,
      mapId: 'ash_forest',
      x: 23.2,
      y: 20.0
    });
    const darkPeer = createCombatClient({
      broker,
      characterId: 'p_dark',
      nickname: '일점사암살',
      classId: 'dark',
      level: 28,
      mapId: 'ash_forest',
      x: 20.7,
      y: 20.5
    });
    const wizPeer = createCombatClient({
      broker,
      characterId: 'p_wizard',
      nickname: '지원법사',
      classId: 'wizard',
      level: 28,
      mapId: 'ash_forest',
      x: 22.4,
      y: 21.0
    });

    const clients = [knightHost, elfPeer, darkPeer, wizPeer];
    for (const c of clients) {
      c.loop.startSession('9402', c.charData.nickname, '1234', c.charData);
      c.loop.stopLoop();
      c.combat.recalcStats();
      c.state.player.hp = c.state.derivedStats.maxHp;
      c.state.player.mp = c.state.derivedStats.maxMp;
      await new Promise((r) => setTimeout(r, 15));
    }

    expect(knightHost.loop.getOpenFieldHostState().isHost).toBe(true);
    expect(elfPeer.loop.getOpenFieldHostState().role).toBe('follower');
    expect(darkPeer.loop.getOpenFieldHostState().role).toBe('follower');
    expect(wizPeer.loop.getOpenFieldHostState().role).toBe('follower');

    // 호스트에 공유 보스(HP 3000) 스폰 및 전 클라이언트 동기화
    const bossTpl = GameData.MONSTERS.ember_tomb_lord;
    const boss = createMonsterState(
      bossTpl,
      { x: 20.8, y: 20.0, homeX: 20.8, homeY: 20.0 },
      'boss_ash_forest_1000'
    );
    boss.slotId = BOSS_SLOT_BASE;
    boss.hp = 3000;
    boss.maxHp = 3000;
    knightHost.state.monsters = [boss];

    const t0 = Date.now() + 300;
    knightHost.loop.broadcastOpenFieldSnapshotIfDue(t0, { force: true });
    await new Promise((r) => setTimeout(r, 15));

    for (const peer of [elfPeer, darkPeer, wizPeer]) {
      expect(peer.state.monsters.find((m) => m.slotId === BOSS_SLOT_BASE)?.hp).toBe(3000);
    }

    rpcCalls.length = 0;

    // 1-A: 요정(속박 화살) + 암살자(그림자 강타) + 법사(마력 흡수) 후열 일점사 + 기사(충격 스턴) 전열 도발!
    const elfBoss = elfPeer.state.monsters.find((m) => m.slotId === BOSS_SLOT_BASE);
    const darkBoss = darkPeer.state.monsters.find((m) => m.slotId === BOSS_SLOT_BASE);
    const wizBoss = wizPeer.state.monsters.find((m) => m.slotId === BOSS_SLOT_BASE);

    const elfDmg = elfPeer.combat.resolvePlayerHitOnMonster(elfBoss, 1.45, {
      isSkill: true,
      guaranteedHit: true,
      bindDuration: 3.0,
      slowRatio: 0.35
    });
    const darkDmg = darkPeer.combat.resolvePlayerHitOnMonster(darkBoss, 1.9, {
      isSkill: true,
      guaranteedHit: true,
      guaranteedCrit: true
    });
    wizPeer.state.actorState.targetMonster = wizBoss;
    const drainRes = wizPeer.combat.useClassSkill('mana_drain');
    expect(drainRes.ok).toBe(true);

    knightHost.state.actorState.targetMonster = boss;
    const stunRes = knightHost.combat.useClassSkill('shock_stun');
    expect(stunRes.ok).toBe(true);

    await new Promise((r) => setTimeout(r, 20));

    // 타격 중 DB RPC 호출 0건 검증
    expect(rpcCalls).toHaveLength(0);

    // 공통 보스 체력이 4인의 타격 합산만큼 정확히 차감되고 스턴·속박·기사 전열 어그로가 적용되어야 함
    expect(boss.hp).toBeLessThan(3000 - elfDmg - darkDmg);
    expect(boss.stunTimer).toBeGreaterThan(0);
    expect(boss.bindTimer).toBeGreaterThan(0);

    const activeCandidates = [
      { actorId: 'p_knight', x: 20.0, y: 20.0, hp: 500, inSafe: false, isRemote: false, entity: knightHost.state.player },
      { actorId: 'p_elf', x: 23.2, y: 20.0, hp: 400, inSafe: false, isRemote: true, entity: { x: 23.2, y: 20.0, hp: 400 } },
      { actorId: 'p_dark', x: 20.7, y: 20.5, hp: 420, inSafe: false, isRemote: true, entity: { x: 20.7, y: 20.5, hp: 420 } }
    ];
    const aggroChoice = selectAuthoritativeAggroTarget(boss, activeCandidates, { nowMs: Date.now() });
    expect(aggroChoice.actorId).toBe('p_knight'); // 기사의 스턴 도발이 후열 폭딜 어그로를 제압하고 전열 유지

    // 기사가 안전지대로 이탈/사망 시 차순위 누적 위협 딜러에게 어그로 자동 승계 검증
    const withoutKnight = activeCandidates.filter((c) => c.actorId !== 'p_knight');
    const fallbackAggro = selectAuthoritativeAggroTarget(boss, withoutKnight, { nowMs: Date.now() });
    expect(['p_dark', 'p_elf']).toContain(fallbackAggro.actorId);

    // 1-B: 전열 기사가 피해를 입었을 때 후열 법사의 생명 치유(single_heal) + 광역 치유(mass_heal) 지원 연동
    wizPeer.loop.updateTimersAndBuffs(0.4); // 이전 마력 흡수 GCD(0.28s) 해소
    knightHost.state.player.hp = Math.floor(knightHost.state.derivedStats.maxHp * 0.35);
    const hpBeforeHeal = knightHost.state.player.hp;
    const singleHealRes = wizPeer.combat.useClassSkill('single_heal', {
      candidates: [
        {
          id: 'p_knight',
          character_id: 'p_knight',
          name: '전열기사',
          map: 'ash_forest',
          x: knightHost.state.player.x,
          y: knightHost.state.player.y,
          hp: hpBeforeHeal,
          maxHp: knightHost.state.derivedStats.maxHp
        }
      ]
    });
    expect(singleHealRes.ok).toBe(true);
    expect(singleHealRes.targetId).toBe('p_knight');
    await new Promise((r) => setTimeout(r, 15));
    const hpAfterSingleHeal = knightHost.state.player.hp;
    expect(hpAfterSingleHeal).toBeGreaterThan(hpBeforeHeal);

    wizPeer.loop.updateTimersAndBuffs(0.4);
    const massHealRes = wizPeer.combat.useClassSkill('mass_heal');
    expect(massHealRes.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 15));
    expect(knightHost.state.player.hp).toBeGreaterThan(hpAfterSingleHeal);

    // 1-C: 동시 막타 경합 시 단일 처치 정산(중복 경험치 0건, 중복 드랍 0건) 검증
    boss.hp = 35;
    knightHost.loop.broadcastOpenFieldSnapshotIfDue(t0 + 400, { force: true });
    await new Promise((r) => setTimeout(r, 15));

    const preKillsSum = clients.reduce((acc, c) => acc + (c.state.player.stats.kills || 0), 0);
    const preBossKillsSum = clients.reduce((acc, c) => acc + (c.state.player.stats.bossKills || 0), 0);
    const preCurByClient = new Map(clients.map((c) => [c, c.state.player.cur || 0]));

    // 비호스트 3인이 동시에 막타 타격 패킷을 발사하고 호스트도 타격 시도!
    elfPeer.combat.resolvePlayerHitOnMonster(
      elfPeer.state.monsters.find((m) => m.slotId === BOSS_SLOT_BASE),
      2.5,
      { guaranteedHit: true }
    );
    darkPeer.combat.resolvePlayerHitOnMonster(
      darkPeer.state.monsters.find((m) => m.slotId === BOSS_SLOT_BASE),
      2.5,
      { guaranteedHit: true }
    );
    wizPeer.combat.resolvePlayerHitOnMonster(
      wizPeer.state.monsters.find((m) => m.slotId === BOSS_SLOT_BASE),
      2.5,
      { guaranteedHit: true }
    );
    knightHost.combat.resolvePlayerHitOnMonster(boss, 2.5, { guaranteedHit: true });

    await new Promise((r) => setTimeout(r, 25));

    // 전 클라이언트에서 보스가 제거되고, 처치 카운트와 보상은 정확히 단 1명에게 1회만 정산되어야 함
    for (const c of clients) {
      expect(c.state.monsters.some((m) => m.slotId === BOSS_SLOT_BASE)).toBe(false);
    }
    const postKillsSum = clients.reduce((acc, c) => acc + (c.state.player.stats.kills || 0), 0);
    const postBossKillsSum = clients.reduce((acc, c) => acc + (c.state.player.stats.bossKills || 0), 0);
    expect(postKillsSum - preKillsSum).toBe(1);
    expect(postBossKillsSum - preBossKillsSum).toBe(1);

    const rewardedClients = clients.filter(
      (c) => (c.state.player.cur || 0) > (preCurByClient.get(c) || 0) || c.state.groundDrops.length > 0
    );
    expect(rewardedClients).toHaveLength(1);
    for (const c of clients) {
      for (const gd of c.state.groundDrops) {
        expect(gd.kind).toBe('equip');
      }
    }

    for (const c of clients) {
      await c.loop.disconnectMultiplayer();
    }
  });

  it('2) 파티 협공 보상 연동: 동일 파티원이 함께 공유 몬스터 처치 시 파티 경험치 배치가 중복 없이 1회만 적재·분배되어야 한다', async () => {
    SessionManager.saveSession({
      token: 'tok_openfield_p4_2',
      roomCode: '9403',
      nickname: '파티장기사',
      characterId: 'pty_leader'
    });
    const distRpcCalls = [];
    vi.stubGlobal('fetch', async (url, init) => {
      const fn = String(url).split('/rpc/')[1] || String(url);
      const respond = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
      if (fn === 'api_party_distribute_exp') {
        distRpcCalls.push(init?.body ? JSON.parse(init.body) : {});
        return respond({
          ok: true,
          member_count: 2,
          bonus_pct: 110,
          exp_per_member: 145
        });
      }
      return respond({ ok: true });
    });

    const broker = createInMemoryRealtimeBroker();
    const leader = createCombatClient({
      broker,
      characterId: 'pty_leader',
      nickname: '파티장기사',
      classId: 'knight',
      level: 18,
      mapId: 'dawn_meadow',
      x: 13.5,
      y: 15.5
    });
    const member = createCombatClient({
      broker,
      characterId: 'pty_member',
      nickname: '파티원요정',
      classId: 'elf',
      level: 18,
      mapId: 'dawn_meadow',
      x: 14.5,
      y: 15.5
    });

    for (const c of [leader, member]) {
      c.loop.startSession('9403', c.charData.nickname, '1234', c.charData);
      c.loop.stopLoop();
      c.combat.recalcStats();
      c.state.socialState.party = { id: 'party_shared_01', member_count: 2 };
      c.state.socialState.partyMembers = [
        { character_id: 'pty_leader', nickname: '파티장기사' },
        { character_id: 'pty_member', nickname: '파티원요정' }
      ];
      await new Promise((r) => setTimeout(r, 15));
    }

    const hostMob = leader.state.monsters[0];
    hostMob.hp = 40;
    leader.loop.broadcastOpenFieldSnapshotIfDue(Date.now() + 250, { force: true });
    await new Promise((r) => setTimeout(r, 15));

    const leaderExpBefore = leader.state.player.exp;
    const memberExpBefore = member.state.player.exp;

    // 비호스트 파티원(member)과 호스트 파티장(leader)이 동시에 협공 막타
    const followerMob = member.state.monsters.find((m) => m.slotId === hostMob.slotId);
    member.combat.resolvePlayerHitOnMonster(followerMob, 2.0, { guaranteedHit: true });
    leader.combat.resolvePlayerHitOnMonster(hostMob, 2.0, { guaranteedHit: true });
    await new Promise((r) => setTimeout(r, 20));

    // 두 클라이언트 모두 배치 flush 호출 -> 막타 소유자 단 1명만 서버 RPC 1회 호출!
    await leader.combat.flushPartyExpBatchNow('TEST_COOP');
    await member.combat.flushPartyExpBatchNow('TEST_COOP');
    await new Promise((r) => setTimeout(r, 20));

    expect(distRpcCalls).toHaveLength(1);
    expect(leader.state.player.exp - leaderExpBefore).toBe(145);
    expect(member.state.player.exp - memberExpBefore).toBe(145);

    await leader.loop.disconnectMultiplayer();
    await member.loop.disconnectMultiplayer();
  });

  it('3) 스마트 오토 스틸 방지 및 파티 협공 타겟 선정: 파티원 교전 몹은 협공 우선(PARTY_COOP), 비파티 타 유저 선공 일반 몹은 후순위 유예(보스·나를 공격 중인 몹 예외)해야 한다', () => {
    const player = { x: 10, y: 10, level: 22 };
    const selfActorId = 'me_hero';
    const partyMemberIds = ['ally_mate'];

    const strangerMobNear = {
      uid: 'mob_stranger',
      x: 12, // 거리 2 (가장 가깝지만 비파티 타 유저가 선공해 교전 중)
      y: 10,
      hp: 120,
      aiState: 'chase',
      provoked: true,
      firstAttackerId: 'stranger_user',
      targetActorId: 'stranger_user',
      tpl: { isBoss: false }
    };
    const freeMobMid = {
      uid: 'mob_free',
      x: 17, // 거리 7 (비선점 자유 몬스터)
      y: 10,
      hp: 150,
      aiState: 'idle',
      firstAttackerId: null,
      targetActorId: null,
      tpl: { isBoss: false }
    };
    const partyMobMid = {
      uid: 'mob_party',
      x: 16, // 거리 6 (같은 파티원이 교전 중)
      y: 10,
      hp: 110,
      aiState: 'attack',
      provoked: true,
      firstAttackerId: 'ally_mate',
      targetActorId: 'ally_mate',
      tpl: { isBoss: false }
    };

    expect(classifyMonsterTargetRelation(strangerMobNear, { selfActorId, partyMemberIds })).toBe(
      'claimed_other'
    );
    expect(classifyMonsterTargetRelation(partyMobMid, { selfActorId, partyMemberIds })).toBe(
      'party_coop'
    );
    expect(classifyMonsterTargetRelation(freeMobMid, { selfActorId, partyMemberIds })).toBe(
      'unclaimed'
    );

    // 3-A: 비파티 타 유저가 잡는 근거리(2타일) 몹을 건너뛰고 비선점 자유 몬스터(7타일)를 선택해야 함
    const pickAvoidSteal = selectAutoTarget({
      player,
      monsters: [strangerMobNear, freeMobMid],
      selfActorId,
      partyMemberIds
    });
    expect(pickAvoidSteal.target.uid).toBe('mob_free');
    expect(pickAvoidSteal.reason).toBe('NEAREST_IN_RADIUS');

    // 3-B: 같은 파티원이 교전 중인 몬스터가 있으면 일반 비선점 몹(거리 4)보다 파티 협공을 우선해야 함
    const closerFree = { ...freeMobMid, uid: 'mob_free_closer', x: 14, y: 10 };
    const pickPartyCoop = selectAutoTarget({
      player,
      monsters: [strangerMobNear, closerFree, partyMobMid],
      selfActorId,
      partyMemberIds
    });
    expect(pickPartyCoop.target.uid).toBe('mob_party');
    expect(pickPartyCoop.reason).toBe('PARTY_COOP');

    // 3-C 예외 1: 비파티 유저가 선공했더라도 보스 몬스터는 공동 토벌 대상이므로 즉시 타겟 허용
    const sharedBoss = {
      uid: 'boss_shared',
      x: 15,
      y: 10,
      hp: 2500,
      aiState: 'attack',
      provoked: true,
      firstAttackerId: 'stranger_user',
      targetActorId: 'stranger_user',
      tpl: { isBoss: true }
    };
    const pickBoss = selectAutoTarget({
      player,
      monsters: [strangerMobNear, freeMobMid, sharedBoss],
      selfActorId,
      partyMemberIds
    });
    expect(pickBoss.target.uid).toBe('boss_shared');
    expect(pickBoss.reason).toBe('ENGAGED');

    // 3-D 예외 2: 타 유저가 선공했더라도 현재 나를 공격(targetActorId === selfActorId) 중인 몹은 즉시 방어
    const switchedOntoMe = {
      ...strangerMobNear,
      uid: 'mob_attacking_me',
      targetActorId: selfActorId
    };
    const pickSelfDefense = selectAutoTarget({
      player,
      monsters: [switchedOntoMe, freeMobMid],
      selfActorId,
      partyMemberIds
    });
    expect(pickSelfDefense.target.uid).toBe('mob_attacking_me');
    expect(pickSelfDefense.reason).toBe('ENGAGED');

    // 3-E 데드락 방지: 맵 내 유일한 생존 몹이 타 유저 교전 몹뿐이면 멈추지 않고 최후 순위로 선택
    const pickLastResort = selectAutoTarget({
      player,
      monsters: [strangerMobNear],
      selfActorId,
      partyMemberIds
    });
    expect(pickLastResort.target.uid).toBe('mob_stranger');
    expect(pickLastResort.reason).toBe('FALLBACK_CLAIMED_OTHER');
  });

  it('4) 접속 인원(1~20인) 비례 동적 리스폰 산출: 일반 몹은 인원 증가 시 단계적으로 단축되고 보스 고유 리스폰 주기는 불변이어야 한다', () => {
    const baseSec = 6.5;
    const r1 = calcPopulationScaledRespawnSec({ baseRespawnSec: baseSec, activePlayerCount: 1 });
    const r2 = calcPopulationScaledRespawnSec({ baseRespawnSec: baseSec, activePlayerCount: 2 });
    const r4 = calcPopulationScaledRespawnSec({ baseRespawnSec: baseSec, activePlayerCount: 4 });
    const r10 = calcPopulationScaledRespawnSec({ baseRespawnSec: baseSec, activePlayerCount: 10 });
    const r16 = calcPopulationScaledRespawnSec({ baseRespawnSec: baseSec, activePlayerCount: 16 });
    const r20 = calcPopulationScaledRespawnSec({ baseRespawnSec: baseSec, activePlayerCount: 20 });

    expect(r1).toBe(6.5);
    expect(r1).toBeGreaterThan(r2);
    expect(r2).toBeGreaterThan(r4);
    expect(r4).toBeGreaterThan(r10);
    expect(r10).toBeGreaterThan(r16);
    expect(r16).toBeGreaterThan(r20);
    expect(r20).toBeGreaterThanOrEqual(MIN_REGULAR_RESPAWN_SEC);

    // 1~20인 전 구간 단조 감소 확인
    let prevMult = Infinity;
    for (let p = 1; p <= 20; p += 1) {
      const m = resolvePopulationRespawnMultiplier(p, false);
      expect(m).toBeLessThanOrEqual(prevMult);
      prevMult = m;
    }

    // 보스 몬스터는 1인·10인·20인 모두 고유 주기 100% 유지
    const bossCycleSec = 350;
    expect(
      calcPopulationScaledRespawnSec({ baseRespawnSec: bossCycleSec, activePlayerCount: 1, isBoss: true })
    ).toBe(bossCycleSec);
    expect(
      calcPopulationScaledRespawnSec({ baseRespawnSec: bossCycleSec, activePlayerCount: 10, isBoss: true })
    ).toBe(bossCycleSec);
    expect(
      calcPopulationScaledRespawnSec({ baseRespawnSec: bossCycleSec, activePlayerCount: 20, isBoss: true })
    ).toBe(bossCycleSec);
  });

  it('5) 비호스트 몬스터 좌표 선형 보간 및 20인 보스 점사 플로팅 텍스트 축약/생략 보호 검증', () => {
    // 5-A: 팔로워 수신 좌표(10, 10) -> (12, 11) 200ms(0.05s × 4프레임) 부드러운 선형 보간
    const mob = { x: 10, y: 10 };
    beginMonsterPositionInterpolation(mob, 12, 11, { durationSec: 0.2 });
    expect(mob.x).toBeCloseTo(10, 3);

    stepMonsterPositionInterpolation(mob, 0.05);
    expect(mob.x).toBeCloseTo(10.5, 3);
    expect(mob.y).toBeCloseTo(10.25, 3);

    stepMonsterPositionInterpolation(mob, 0.05);
    expect(mob.x).toBeCloseTo(11.0, 3);
    expect(mob.y).toBeCloseTo(10.5, 3);

    stepMonsterPositionInterpolation(mob, 0.1);
    expect(mob.x).toBeCloseTo(12.0, 3);
    expect(mob.y).toBeCloseTo(11.0, 3);

    // 장거리(>= 6타일) 이동/리스폰은 슬라이딩 없이 즉시 스냅
    beginMonsterPositionInterpolation(mob, 25, 25, { durationSec: 0.2 });
    expect(mob.x).toBe(25);
    expect(mob.y).toBe(25);

    // 5-B: 20인 보스 점사 시 플로팅 텍스트 정책
    const myNormal = evaluateCombatFloatingText({
      text: '142',
      style: 'normal',
      source: 'self',
      mapPlayerCount: 20,
      activeFloatingCount: 18
    });
    expect(myNormal.allow).toBe(true);
    expect(myNormal.text).toBe('142');

    const remoteBasic = evaluateCombatFloatingText({
      text: '88',
      style: 'normal',
      source: 'remote',
      isSkill: false,
      isCrit: false,
      mapPlayerCount: 3,
      activeFloatingCount: 1
    });
    expect(remoteBasic.allow).toBe(false); // 원격 일반 평타는 항상 생략

    const remoteDenseCrit = evaluateCombatFloatingText({
      text: '310!',
      style: 'crit',
      source: 'remote',
      isSkill: true,
      isCrit: true,
      mapPlayerCount: 20,
      activeFloatingCount: 12
    });
    expect(remoteDenseCrit.allow).toBe(false); // 20인 점사 시 원격 스킬 숫자도 생략해 프레임 보호

    const remoteStunStatus = evaluateCombatFloatingText({
      text: '기절!',
      style: 'crit',
      source: 'remote',
      isStatus: true,
      mapPlayerCount: 20,
      activeFloatingCount: 12
    });
    expect(remoteStunStatus.allow).toBe(true); // 핵심 상태 텍스트는 20인 밀집에서도 유지·강조
    expect(remoteStunStatus.emphasized).toBe(true);
  });
});
