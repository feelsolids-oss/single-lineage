import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  PARTY_SYNERGY_CLASS_IDS,
  PARTY_SYNERGY_SHARE_RADIUS_TILES,
  PARTY_UNIQUE_CLASS_ATK_BONUS_MAX,
  TANK_CONTRIBUTION_FLOOR_RATIO,
  EMPTY_PARTY_SYNERGY,
  calcUniqueClassAtkBonus,
  calcPartySynergy,
  resolvePartySynergy,
  formatPartySynergySummary,
  applyPartySynergyToAtk,
  applyPartySynergyDamageTaken,
  calcPartyContributionShares,
  allocateTotalByShares,
  recordMonsterEngagement,
  calcMeleeDamage
} from '../../src/core/rules.js';
import { createMonsterState } from '../../src/ai/monsterAI.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { runBalanceSimulation, TARGET_BANDS } from '../../scripts/sim-balance.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SELF_ID = 'hero_self';

function createPartyHarness(classId = 'knight', level = 30) {
  if (!SoundEngine.isMuted?.()) {
    SoundEngine.toggleMute?.();
  }
  const presence = { list: [] };
  const state = {
    canvas: null,
    ctx: null,
    keysHeld: {},
    net: {
      RealtimeClient: {
        on: () => () => {},
        connectRoom: async () => ({ ok: false }),
        disconnectRoom: async () => {},
        sendMove: () => false,
        sendFx: () => false,
        sendState: () => false,
        getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
      },
      PresenceManager: {
        attach: () => {},
        detach: () => {},
        updateState: () => {},
        onChange: () => () => {},
        getOnlineList: () => presence.list,
        getOnlineCount: () => Math.max(1, presence.list.length)
      },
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
    log: (msg, cat = 'info') => state.callbacks.onLog(msg, cat)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  Object.assign(actions, createLoopDomain(ctx));

  const player = GameData.createNewCharacter('시너지시험자', classId);
  player.id = SELF_ID;
  player.level = level;
  state.activeCharacterId = SELF_ID;
  state.player = player;
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;
  player.mp = state.derivedStats.maxMp;
  entities.enterMap('ash_forest', 14.0, 14.0, true);
  state.monsters = [];
  state.respawnQueue = [];
  // 필드(비안전지대) 파티 시험: 맵 진입 직후 기준 스탯 확정
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;

  const setParty = (rows, presenceRows) => {
    state.socialState.party = rows.length >= 2 ? { id: 'party_g3_1', member_count: rows.length } : null;
    state.socialState.partyMembers = rows;
    presence.list = presenceRows;
    return combat.refreshPartySynergy({ force: true });
  };

  return { state, combat, entities, player, presence, setParty };
}

function peer(id, classId, map = 'ash_forest', x = 15, y = 14) {
  return { character_id: id, classId, map, x, y };
}

function memberRow(id, classId) {
  return { character_id: id, class_id: classId, status: 'joined' };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('[P-G3-1] 이종 직업 파티 시너지 및 탱커 기여도 하한 규칙', () => {
  it('1) 동종 직업 4인 파티는 공격력 +0%이며 해당 직업 고유 효과가 1회만 적용(미중첩)되어야 한다', () => {
    expect(PARTY_SYNERGY_CLASS_IDS).toEqual(['knight', 'elf', 'wizard', 'dark']);

    const fourKnights = calcPartySynergy(['knight', 'knight', 'knight', 'knight']);
    expect(fourKnights.active).toBe(true);
    expect(fourKnights.uniqueClassCount).toBe(1);
    expect(fourKnights.atkBonus).toBe(0);
    expect(fourKnights.atkMult).toBe(1);
    expect(fourKnights.effects).toEqual({ knight: true, elf: false, wizard: false, dark: false });
    expect(fourKnights.damageTakenMult).toBeCloseTo(0.92, 6); // 0.92^4가 아니라 1회만
    expect(fourKnights.atkSpeedBonus).toBe(0);
    expect(fourKnights.aoeDamageBonus).toBe(0);
    expect(fourKnights.critChanceBonus).toBe(0);

    const fourElves = calcPartySynergy(['elf', 'elf', 'elf', 'elf']);
    expect(fourElves.atkBonus).toBe(0);
    expect(fourElves.atkSpeedBonus).toBeCloseTo(0.06, 6);
    expect(fourElves.damageTakenMult).toBe(1);

    const fourWizards = calcPartySynergy(['wizard', 'wizard', 'wizard', 'wizard']);
    expect(fourWizards.aoeDamageMult).toBeCloseTo(1.1, 6);
    expect(fourWizards.atkBonus).toBe(0);

    const fourDarks = calcPartySynergy(['dark', 'dark', 'dark', 'dark']);
    expect(fourDarks.critChanceBonus).toBeCloseTo(0.1, 6);
    expect(fourDarks.atkBonus).toBe(0);

    // 솔로 및 활성 1인은 시너지 없음
    expect(calcPartySynergy(['knight']).active).toBe(false);
    expect(calcPartySynergy([]).active).toBe(false);

    // 전투 엔진 통합: 동종 4기사 파티 -> 공격력 불변, 피해 감소 1회(-8%)만 적용
    const h = createPartyHarness('knight');
    const baseAtk = h.state.derivedStats.atk;
    h.setParty(
      [memberRow(SELF_ID, 'knight'), memberRow('k2', 'knight'), memberRow('k3', 'knight'), memberRow('k4', 'knight')],
      [peer('k2', 'knight'), peer('k3', 'knight'), peer('k4', 'knight')]
    );
    expect(h.state.derivedStats.atk).toBe(baseAtk);
    expect(h.state.derivedStats.partySynergy.damageTakenMult).toBeCloseTo(0.92, 6);

    vi.spyOn(Math, 'random').mockReturnValue(0.97);
    h.player.hp = h.state.derivedStats.maxHp;
    h.combat.applyDamageToPlayer(100, false, { attackKind: 'melee' });
    const lostWith = h.state.derivedStats.maxHp - h.player.hp;
    const rawDmg = calcMeleeDamage({
      atk: 100,
      targetDef: h.state.derivedStats.def,
      damageMult: 1,
      variance: 0.9 + 0.97 * 0.2,
      isCrit: false,
      isDouble: false
    });
    expect(lostWith).toBe(Math.max(1, Math.round(rawDmg * 0.92)));
  });

  it('2) 2종/3종/4종 혼합 파티는 +3% / +6% / +9% 공격력과 4직업 고유 효과가 동시에 적용되어야 한다', () => {
    expect(calcUniqueClassAtkBonus(1)).toBe(0);
    expect(calcUniqueClassAtkBonus(2)).toBe(0.03);
    expect(calcUniqueClassAtkBonus(3)).toBe(0.06);
    expect(calcUniqueClassAtkBonus(4)).toBe(0.09);
    expect(calcUniqueClassAtkBonus(9)).toBe(PARTY_UNIQUE_CLASS_ATK_BONUS_MAX);

    const two = calcPartySynergy(['knight', 'elf']);
    const three = calcPartySynergy(['knight', 'elf', 'wizard']);
    const four = calcPartySynergy(['knight', 'elf', 'wizard', 'dark']);
    expect([two.atkBonus, three.atkBonus, four.atkBonus]).toEqual([0.03, 0.06, 0.09]);
    expect([two.uniqueClassCount, three.uniqueClassCount, four.uniqueClassCount]).toEqual([2, 3, 4]);

    // 4종 풀조합: 4직업 고유 효과 동시 적용
    expect(four.damageTakenMult).toBeCloseTo(0.92, 6);
    expect(four.atkSpeedBonus).toBeCloseTo(0.06, 6);
    expect(four.aoeDamageMult).toBeCloseTo(1.1, 6);
    expect(four.critChanceBonus).toBeCloseTo(0.1, 6);
    // 2종(기사+요정): 기사·요정 효과만
    expect(two.effects).toEqual({ knight: true, elf: true, wizard: false, dark: false });
    expect(two.aoeDamageBonus).toBe(0);
    expect(two.critChanceBonus).toBe(0);
    // 중복 편성(기사2+요정+법사)도 고유 직업 3종으로만 계산
    expect(calcPartySynergy(['knight', 'knight', 'elf', 'wizard']).atkBonus).toBe(0.06);

    expect(applyPartySynergyToAtk(200, four)).toBe(218);
    expect(applyPartySynergyToAtk(200, EMPTY_PARTY_SYNERGY)).toBe(200);
    expect(applyPartySynergyDamageTaken(100, four)).toBe(92);
    expect(applyPartySynergyDamageTaken(1, four)).toBe(1);
    expect(formatPartySynergySummary(four).bonusText).toBe('+9%');
    expect(formatPartySynergySummary(four).chips).toHaveLength(4);

    // 전투 엔진 통합: 4종 풀조합 -> ATK*1.09 · 치명 +10%p · 피해 -8%
    const h = createPartyHarness('knight');
    const base = { ...h.state.derivedStats };
    h.setParty(
      [memberRow(SELF_ID, 'knight'), memberRow('e1', 'elf'), memberRow('w1', 'wizard'), memberRow('d1', 'dark')],
      [peer('e1', 'elf'), peer('w1', 'wizard'), peer('d1', 'dark')]
    );
    const full = h.state.derivedStats;
    expect(full.partySynergy.atkBonus).toBe(0.09);
    expect(full.atk).toBe(Math.round(base.atk * 1.09));
    expect(full.crit).toBeCloseTo(Math.min(0.78, base.crit + 0.1), 5);
    expect(full.atkSpeedMult / base.atkSpeedMult).toBeCloseTo(1.06, 5);
    expect(full.attackInterval).toBeLessThan(base.attackInterval);

    // 3종(기사+요정+법사): +6%, 암살자 치명 효과 없음
    h.setParty(
      [memberRow(SELF_ID, 'knight'), memberRow('e1', 'elf'), memberRow('w1', 'wizard')],
      [peer('e1', 'elf'), peer('w1', 'wizard')]
    );
    expect(h.state.derivedStats.atk).toBe(Math.round(base.atk * 1.06));
    expect(h.state.derivedStats.crit).toBeCloseTo(base.crit, 5);

    // 2종: +3%
    h.setParty([memberRow(SELF_ID, 'knight'), memberRow('e1', 'elf')], [peer('e1', 'elf')]);
    expect(h.state.derivedStats.atk).toBe(Math.round(base.atk * 1.03));
  });

  it('3) 마법사 광역(AoE) 피해 +10%는 시너지 활성 시 AoE 타격에만 1회 적용되어야 한다', () => {
    const h = createPartyHarness('wizard', 40);
    const mkMob = () => {
      const mob = createMonsterState(
        GameData.MONSTERS.stone_golem,
        { x: h.player.x + 1.2, y: h.player.y },
        `aoe_${Math.random()}`
      );
      mob.hp = 5_000_000;
      mob.maxHp = 5_000_000;
      return mob;
    };
    vi.spyOn(Math, 'random').mockReturnValue(0.97);

    const solo = { plain: 0, aoe: 0 };
    solo.plain = h.combat.resolvePlayerHitOnMonster(mkMob(), 1.0, { guaranteedHit: true, silentSlash: true });
    solo.aoe = h.combat.resolvePlayerHitOnMonster(mkMob(), 1.0, { guaranteedHit: true, silentSlash: true, isAoe: true });
    expect(solo.aoe).toBe(solo.plain); // 파티 없음 -> 시너지 없음

    h.setParty([memberRow(SELF_ID, 'wizard'), memberRow('k1', 'knight')], [peer('k1', 'knight')]);
    // 기사 편성은 이종 +3%만 적용(법사 단독 보유 -> 광역 효과 보유)
    expect(h.state.derivedStats.partySynergy.aoeDamageMult).toBeCloseTo(1.1, 6);
    const party = { plain: 0, aoe: 0 };
    party.plain = h.combat.resolvePlayerHitOnMonster(mkMob(), 1.0, { guaranteedHit: true, silentSlash: true });
    party.aoe = h.combat.resolvePlayerHitOnMonster(mkMob(), 1.0, { guaranteedHit: true, silentSlash: true, isAoe: true });
    expect(party.aoe).toBeGreaterThan(party.plain);
    expect(party.aoe / party.plain).toBeGreaterThan(1.07);
    expect(party.aoe / party.plain).toBeLessThan(1.13);
  });

  it('4) 맵/유효 반경 이탈·오프라인·파티 탈퇴 시 시너지가 즉시 재계산·해제되어야 한다', () => {
    const rows = [memberRow(SELF_ID, 'knight'), memberRow('e1', 'elf'), memberRow('w1', 'wizard')];
    const self = { characterId: SELF_ID, classId: 'knight', mapId: 'ash_forest', x: 14, y: 14 };

    const ok = resolvePartySynergy({
      self,
      partyMembers: rows,
      presenceList: [peer('e1', 'elf'), peer('w1', 'wizard')]
    });
    expect(ok.atkBonus).toBe(0.06);
    expect(ok.activeMemberCount).toBe(3);

    // 요정: 다른 채널(맵) / 법사: 반경 이탈 -> 활성 집계 즉시 제외 -> 1인만 남아 시너지 해제
    const away = resolvePartySynergy({
      self,
      partyMembers: rows,
      presenceList: [
        peer('e1', 'elf', 'hellfire_plain'),
        peer('w1', 'wizard', 'ash_forest', 14 + PARTY_SYNERGY_SHARE_RADIUS_TILES + 1, 14)
      ]
    });
    expect(away.active).toBe(false);
    expect(away.atkBonus).toBe(0);
    expect(away.excluded.map((e) => e.reason).sort()).toEqual(['MAP_MISMATCH', 'OUT_OF_RADIUS']);

    // 오프라인(접속 목록에 없음)
    const offline = resolvePartySynergy({ self, partyMembers: rows, presenceList: [peer('e1', 'elf')] });
    expect(offline.excluded).toEqual([{ characterId: 'w1', reason: 'OFFLINE' }]);
    expect(offline.uniqueClassCount).toBe(2);
    expect(offline.atkBonus).toBe(0.03);

    // 반경 경계(정확히 반경 이내)는 포함
    const edge = resolvePartySynergy({
      self,
      partyMembers: rows,
      presenceList: [peer('e1', 'elf', 'ash_forest', 14 + PARTY_SYNERGY_SHARE_RADIUS_TILES, 14), peer('w1', 'wizard')]
    });
    expect(edge.atkBonus).toBe(0.06);

    // 솔로(파티 없음)
    expect(resolvePartySynergy({ self, partyMembers: [], presenceList: [] })).toBe(EMPTY_PARTY_SYNERGY);

    // 전투 엔진 통합: 이탈 -> 해제, 복귀 -> 재활성, 탈퇴 -> 잔여 버프 0
    const h = createPartyHarness('knight');
    const baseAtk = h.state.derivedStats.atk;
    const baseTaken = h.state.derivedStats.partySynergy.damageTakenMult;
    expect(baseTaken).toBe(1);

    h.setParty(rows, [peer('e1', 'elf'), peer('w1', 'wizard')]);
    expect(h.state.derivedStats.atk).toBe(Math.round(baseAtk * 1.06));
    expect(h.combat.getPartySynergyState().active).toBe(true);

    h.presence.list = [peer('e1', 'elf', 'hellfire_plain'), peer('w1', 'wizard', 'hellfire_plain')];
    h.combat.refreshPartySynergy({ force: true });
    expect(h.state.derivedStats.atk).toBe(baseAtk);
    expect(h.combat.getPartySynergyState().active).toBe(false);

    h.presence.list = [peer('e1', 'elf'), peer('w1', 'wizard')];
    h.combat.refreshPartySynergy({ force: true });
    expect(h.state.derivedStats.atk).toBe(Math.round(baseAtk * 1.06));

    // 자신이 다른 맵으로 이동 시(enterMap) 즉시 재계산
    h.entities.enterMap('hellfire_plain', 12, 12, true);
    expect(h.combat.getPartySynergyState().active).toBe(false);
    expect(h.state.derivedStats.atk).toBe(baseAtk);
    h.entities.enterMap('ash_forest', 14, 14, true);
    expect(h.combat.getPartySynergyState().active).toBe(true);

    // 파티 탈퇴(멤버 목록 비움) -> 잔여 버프 즉시 해제
    h.state.socialState.party = null;
    h.state.socialState.partyMembers = [];
    h.combat.refreshPartySynergy({ force: true });
    expect(h.state.derivedStats.atk).toBe(baseAtk);
    expect(h.state.derivedStats.partySynergy.active).toBe(false);
    expect(h.state.derivedStats.partySynergy.damageTakenMult).toBe(1);
    expect(h.state.derivedStats.crit).toBeCloseTo(h.state.derivedStats.crit, 6);
  });

  it('5) 탱커 유효 교전 시 기여도 하한이 보장되고 잠수(기여 0)에는 하한이 적용되지 않아야 한다', () => {
    expect(TANK_CONTRIBUTION_FLOOR_RATIO).toBe(0.22);

    const dealers = [
      { actorId: 'w', classId: 'wizard', damageDealt: 9000, damageTaken: 300, aggro: 0, meleeHits: 0 },
      { actorId: 'd', classId: 'dark', damageDealt: 8000, damageTaken: 300, aggro: 0, meleeHits: 40 },
      { actorId: 'e', classId: 'elf', damageDealt: 7000, damageTaken: 300, aggro: 0, meleeHits: 0 }
    ];

    // (a) 딜 비중 3% 수준이지만 피격을 흡수하며 교전에 참여한 탱커 -> 하한 22% 보장
    const weakButEngaged = calcPartyContributionShares([
      { actorId: 'k', classId: 'knight', damageDealt: 700, damageTaken: 20, aggro: 0, meleeHits: 3 },
      ...dealers
    ]);
    expect(weakButEngaged.rawShares.k).toBeLessThan(TANK_CONTRIBUTION_FLOOR_RATIO);
    expect(weakButEngaged.shares.k).toBeCloseTo(TANK_CONTRIBUTION_FLOOR_RATIO, 6);
    expect(weakButEngaged.floorAppliedIds).toEqual(['k']);
    expect(Object.values(weakButEngaged.shares).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    // 딜러 지분은 비례 축소되며 순서(딜량 순위)는 유지
    expect(weakButEngaged.shares.w).toBeGreaterThan(weakButEngaged.shares.d);
    expect(weakButEngaged.shares.d).toBeGreaterThan(weakButEngaged.shares.e);
    expect(weakButEngaged.shares.w).toBeLessThan(weakButEngaged.rawShares.w);

    // (b) 피격·어그로만 있고 딜이 0인 전열 탱커도 유효 교전으로 인정
    const aggroOnly = calcPartyContributionShares([
      { actorId: 'k', classId: 'knight', damageDealt: 0, damageTaken: 40, aggro: 10, meleeHits: 0 },
      ...dealers
    ]);
    expect(aggroOnly.floorAppliedIds).toEqual(['k']);
    expect(aggroOnly.shares.k).toBeCloseTo(TANK_CONTRIBUTION_FLOOR_RATIO, 6);

    // (c) 잠수 탱커(타격·피격·어그로 기록 전무) -> 하한 미적용, 지분 0
    const idle = calcPartyContributionShares([
      { actorId: 'k', classId: 'knight', damageDealt: 0, damageTaken: 0, aggro: 0, meleeHits: 0 },
      ...dealers
    ]);
    expect(idle.floorAppliedIds).toEqual([]);
    expect(idle.idleIds).toEqual(['k']);
    expect(idle.shares.k).toBe(0);
    expect(Object.values(idle.shares).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);

    // (d) 이미 하한 이상인 탱커는 보정 없이 원시 지분 유지 / 비탱커(요정)는 하한 대상이 아님
    const strongTank = calcPartyContributionShares([
      { actorId: 'k', classId: 'knight', damageDealt: 4000, damageTaken: 900, aggro: 600, meleeHits: 20 },
      ...dealers
    ]);
    expect(strongTank.floorAppliedIds).toEqual([]);
    expect(strongTank.shares.k).toBeGreaterThan(TANK_CONTRIBUTION_FLOOR_RATIO);
    const weakElf = calcPartyContributionShares([
      { actorId: 'k', classId: 'knight', damageDealt: 5000, damageTaken: 500, aggro: 300, meleeHits: 10 },
      { actorId: 'x', classId: 'elf', damageDealt: 10, damageTaken: 0, aggro: 0, meleeHits: 0 },
      ...dealers
    ]);
    expect(weakElf.floorAppliedIds).toEqual([]);

    // (e) 전원 비전투면 균등 분배 폴백, 정수 총량 분배는 합계 보존
    const allIdle = calcPartyContributionShares([
      { actorId: 'k', classId: 'knight' },
      { actorId: 'w', classId: 'wizard' }
    ]);
    expect(allIdle.fallbackEqual).toBe(true);
    expect(allIdle.shares.k).toBeCloseTo(0.5, 6);

    const alloc = allocateTotalByShares(1001, weakButEngaged.shares);
    expect(Object.values(alloc).reduce((a, b) => a + b, 0)).toBe(1001);
    expect(alloc.k).toBeGreaterThanOrEqual(Math.floor(1001 * TANK_CONTRIBUTION_FLOOR_RATIO) - 1);

    // (f) 2인 파티: 하한은 균등 몫(1/n)을 넘지 않는다
    const duo = calcPartyContributionShares([
      { actorId: 'k', classId: 'knight', damageDealt: 1, damageTaken: 1, aggro: 0, meleeHits: 1 },
      { actorId: 'w', classId: 'wizard', damageDealt: 9999, damageTaken: 99999, aggro: 99999, meleeHits: 0 }
    ]);
    expect(duo.floorShare).toBeLessThanOrEqual(0.5);
    expect(duo.shares.k).toBeGreaterThanOrEqual(0.22 - 1e-6);
  });

  it('6) 전투 엔진 처치 정산: 교전 기록으로 기여도 스냅샷을 산출하고 저기여 탱커에게 하한을 적용해야 한다', () => {
    const h = createPartyHarness('wizard', 40);
    h.setParty(
      [memberRow(SELF_ID, 'wizard'), memberRow('ally_knight', 'knight')],
      [peer('ally_knight', 'knight')]
    );

    const mob = createMonsterState(
      GameData.MONSTERS.stone_golem,
      { x: h.player.x + 1.2, y: h.player.y },
      'contrib_mob'
    );
    mob.hp = 1;
    mob.maxHp = 100;
    h.state.monsters.push(mob);
    // 아군 기사: 거의 기여가 없는 최소 교전(딜 1·피격 10) / 나(법사): 대량 피격·딜 기록
    recordMonsterEngagement(mob, 'ally_knight', { dealt: 1, taken: 10, meleeHit: true });
    recordMonsterEngagement(mob, SELF_ID, { taken: 1000 });

    vi.spyOn(Math, 'random').mockReturnValue(0.97);
    h.combat.resolvePlayerHitOnMonster(mob, 3.0, { guaranteedHit: true, silentSlash: true });

    const snap = h.state.socialState.lastKillContribution;
    expect(snap).toBeTruthy();
    expect(snap.floorAppliedIds).toEqual(['ally_knight']);
    expect(snap.shares.ally_knight).toBeCloseTo(TANK_CONTRIBUTION_FLOOR_RATIO, 6);
    expect(snap.shares[SELF_ID] + snap.shares.ally_knight).toBeCloseTo(1, 5);
    expect(snap.idleIds).toEqual([]);

    // 잠수 아군 기사(기록 없음)는 하한 미적용
    const mob2 = createMonsterState(
      GameData.MONSTERS.stone_golem,
      { x: h.player.x + 1.2, y: h.player.y },
      'contrib_mob2'
    );
    mob2.hp = 1;
    mob2.maxHp = 100;
    h.state.monsters.push(mob2);
    h.combat.resolvePlayerHitOnMonster(mob2, 3.0, { guaranteedHit: true, silentSlash: true });
    const snap2 = h.state.socialState.lastKillContribution;
    expect(snap2.floorAppliedIds).toEqual([]);
    expect(snap2.idleIds).toEqual(['ally_knight']);
    expect(snap2.shares.ally_knight).toBe(0);
    expect(snap2.shares[SELF_ID]).toBeCloseTo(1, 5);
  });

  it('7) HUD 배지·파티 패널 시너지 표기와 시뮬레이터 밴드가 공용 수식과 일치해야 한다', () => {
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    const htmlSrc = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/style.css'), 'utf8');
    expect(htmlSrc).toContain('id="hudPartySynergyBadge"');
    expect(uiSrc).toContain('hudPartySynergyBadge');
    expect(uiSrc).toContain('buildPartySynergyPanelHtml');
    expect(uiSrc).toContain('formatPartySynergySummary');
    expect(cssSrc).toContain('.buff-pill.party-synergy');
    expect(cssSrc).toContain('.synergy-chip.on');
    expect(cssSrc).toMatch(/\.synergy-chip\s*\{[^}]*white-space:\s*nowrap/s);

    const none = formatPartySynergySummary(EMPTY_PARTY_SYNERGY);
    expect(none.bonusText).toBe('+0%');
    expect(none.chips).toEqual([]);
    const full = formatPartySynergySummary(calcPartySynergy(PARTY_SYNERGY_CLASS_IDS));
    expect(full.line).toContain('+9%');
    expect(full.line).toContain('기사 피해-8%');

    const sim = runBalanceSimulation({ seed: 20260301 });
    expect(sim.allPassed).toBe(true);
    expect(sim.metrics.partySynergyDpsGainRatioLv60).toBeGreaterThan(1.09);
    expect(sim.metrics.partySynergyBoss4pTtkLv60Sec).toBeLessThan(sim.metrics.endgameBoss4pTtkLv60Sec);
    expect(sim.metrics.partySynergyBoss4pTtkLv25Sec).toBeLessThan(sim.metrics.boss4pTtkSec);
    expect(sim.metrics.tankLowEngagementShare).toBeGreaterThanOrEqual(TARGET_BANDS.tankLowEngagementShare.min - 1e-6);
    expect(sim.metrics.idleTankContributionShare).toBe(0);
    expect(sim.partySynergy.tankContribution.idleFloorApplied).toEqual([]);
    expect(sim.partySynergy.tankContribution.lowEngagementFloorApplied).toEqual(['knight']);
  });
});
