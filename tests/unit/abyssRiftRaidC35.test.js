import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  ABYSS_RIFT_MAP_ID,
  ABYSS_RIFT_NAME,
  ABYSS_RIFT_MIN_TIER,
  ABYSS_RIFT_MAX_TIER,
  ABYSS_RIFT_TOTAL_WAVES,
  ABYSS_RIFT_MIN_LEVEL,
  ABYSS_RIFT_WEEK_MS,
  ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP,
  ABYSS_RIFT_MIN_VALID_CLEAR_MS,
  ABYSS_RIFT_TIERS,
  getAbyssRiftTierSpec,
  resolveAbyssRiftWeekClock,
  resolveAbyssRiftPartyScaling,
  resolveAbyssRiftInstanceTopic,
  sanitizeAbyssRiftProgress,
  isAbyssRiftTierUnlocked,
  isAbyssRiftSafeEntryMap,
  evaluateAbyssRiftEntry,
  scaleAbyssRiftItemQty,
  computeAbyssRiftClearReward,
  buildAbyssRiftWaveEntitiesSpec,
  evaluateAbyssRiftReadiness,
  formatAbyssRiftDuration,
  createAbyssRiftMapDefinition
} from '../../src/core/abyssRiftRaid.js';
import { GameData } from '../../src/data/gameData.js';
import { GameEngine } from '../../src/core/gameEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createAbyssRiftPanelController } from '../../src/ui/abyssRiftPanel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function createAbyssRiftHarness(classId = 'knight', level = 60) {
  if (!SoundEngine.isMuted?.()) {
    SoundEngine.toggleMute?.();
  }
  const logs = [];
  const openedModals = [];
  const switchedMaps = [];
  const state = {
    canvas: null,
    ctx: null,
    keysHeld: {},
    net: {
      RealtimeClient: {
        on: () => () => {},
        connectRoom: async () => ({ ok: false }),
        switchMap: async (topic, profile) => {
          switchedMaps.push({ topic, profile });
          return { ok: true };
        },
        disconnectRoom: async () => {},
        sendMove: () => false,
        sendFx: () => false,
        sendCombat: () => false,
        sendState: () => false,
        getCurrentMapId: () => switchedMaps[switchedMaps.length - 1]?.topic || 'whisper_isle',
        getHandoffState: () => 'IDLE',
        getActiveChannelTopics: () => [],
        getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
      },
      PresenceManager: {
        attach: () => {},
        detach: () => {},
        beginMapHandoff: () => true,
        completeMapHandoff: () => true,
        updateState: () => {},
        onChange: () => () => {},
        getOnlineList: () => [],
        getOnlineCount: () => 1
      },
      ready: Promise.resolve()
    },
    callbacks: {
      onLog: (msg, cat) => logs.push({ msg, cat }),
      onHudUpdate: () => {},
      onOpenModal: (type) => openedModals.push(type),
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
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));

  StorageService.clearSession?.();

  const player = GameData.createNewCharacter('균열원정장', classId);
  player.level = level;
  player.exp = level >= 60 ? 0 : 12500;
  player.alignment = 620;
  state.player = player;
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;
  player.mp = state.derivedStats.maxMp;
  entities.enterMap('whisper_isle', 13.0, 14.8, true);

  return { state, actions, entities, combat, input, loop, player, logs, openedModals, switchedMaps };
}

describe('[Phase C35] 1번 엔드컨텐츠 — 심연의 균열 토벌전 (4인 파티 협동 웨이브 · 보스 레이드)', () => {
  it('1) 1~4티어 카탈로그 스펙(레벨·권장 전투력·제한시간·레이드 대보스·실존 몬스터/아이템 ID) 무결성 검증', () => {
    expect(ABYSS_RIFT_MAP_ID).toBe('abyss_rift');
    expect(ABYSS_RIFT_NAME).toBe('심연의 균열 토벌전');
    expect(ABYSS_RIFT_MIN_TIER).toBe(1);
    expect(ABYSS_RIFT_MAX_TIER).toBe(6);
    expect(ABYSS_RIFT_TOTAL_WAVES).toBe(3);
    expect(ABYSS_RIFT_MIN_LEVEL).toBe(45);
    expect(ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP).toBe(3);
    expect(ABYSS_RIFT_MIN_VALID_CLEAR_MS).toBe(3500);
    expect(ABYSS_RIFT_TIERS).toHaveLength(6);

    const expected = [
      { tier: 1, minLevel: 45, power: 5800, limit: 150, boss: '균열 감시자 바르곤' },
      { tier: 2, minLevel: 52, power: 7600, limit: 165, boss: '혈석 파멸주 카르낙' },
      { tier: 3, minLevel: 57, power: 12800, limit: 180, boss: '잿빛 균열 폭군 모르드라크' },
      { tier: 4, minLevel: 60, power: 15800, limit: 195, boss: '공허의 대균열주 아자르콘' },
      { tier: 5, minLevel: 60, power: 18800, limit: 210, boss: '고룡 균열왕 카이르곤' },
      { tier: 6, minLevel: 60, power: 22200, limit: 225, boss: '종언의 공허황제 아자르벨' }
    ];

    for (const exp of expected) {
      const spec = getAbyssRiftTierSpec(exp.tier);
      expect(spec).not.toBeNull();
      expect(spec.minLevel).toBe(exp.minLevel);
      expect(spec.recommendedPowerScore).toBe(exp.power);
      expect(spec.timeLimitSec).toBe(exp.limit);
      expect(spec.wave3.boss.name).toBe(exp.boss);
      expect(spec.wave3.boss.patterns.length).toBeGreaterThanOrEqual(2);

      for (const m of [...spec.wave1, spec.wave2.warden, ...spec.wave2.adds, spec.wave3.boss, ...spec.wave3.escorts]) {
        expect(GameData.MONSTERS[m.baseMonsterId]).toBeDefined();
      }
      for (const it of [...spec.firstClearReward.items, ...spec.weeklyFullReward.items]) {
        expect(GameData.ITEMS[it.itemId]).toBeDefined();
      }
    }
    expect(getAbyssRiftTierSpec(0)).toBeNull();
    expect(getAbyssRiftTierSpec(7)).toBeNull();
  });

  it('2) 1~4인 파티 협동 체력 스케일링(1.00/1.55/2.05/2.50x) 및 보상 배율(100/120/135/155%) 검증', () => {
    const s1 = resolveAbyssRiftPartyScaling(1);
    const s2 = resolveAbyssRiftPartyScaling(2);
    const s3 = resolveAbyssRiftPartyScaling(3);
    const s4 = resolveAbyssRiftPartyScaling(4);

    expect(s1.enemyHpMultiplier).toBe(1.0);
    expect(s1.rewardBonusPct).toBe(100);
    expect(s1.isPartyCoop).toBe(false);

    expect(s2.enemyHpMultiplier).toBe(1.55);
    expect(s2.rewardBonusPct).toBe(120);
    expect(s2.perMemberEffectiveHpLoad).toBe(0.78);

    expect(s3.enemyHpMultiplier).toBe(2.05);
    expect(s3.rewardBonusPct).toBe(135);
    expect(s3.perMemberEffectiveHpLoad).toBe(0.68);

    expect(s4.enemyHpMultiplier).toBe(2.5);
    expect(s4.rewardBonusPct).toBe(155);
    expect(s4.perMemberEffectiveHpLoad).toBe(0.63);

    expect(resolveAbyssRiftPartyScaling(-2).partyCount).toBe(1);
    expect(resolveAbyssRiftPartyScaling(9).partyCount).toBe(4);
  });

  it('3) 이종 직업 시너지(partySynergy.js) 및 철갑기사 탱커 기여도 하한 연동 검증', () => {
    const full4 = resolveAbyssRiftPartyScaling(4, ['knight', 'elf', 'wizard', 'dark']);
    expect(full4.synergy.active).toBe(true);
    expect(full4.synergy.uniqueClassCount).toBe(4);
    expect(full4.synergy.atkBonus).toBe(0.09);
    expect(full4.synergy.damageTakenReduction).toBe(0.08);
    expect(full4.synergy.atkSpeedBonus).toBe(0.06);
    expect(full4.synergy.aoeDamageBonus).toBe(0.1);
    expect(full4.synergy.critChanceBonus).toBe(0.1);
    expect(full4.tankFloorRatio).toBe(0.22);
    expect(full4.synergyLine).toContain('+9%');
  });

  it('4) 파티 인스턴스 Realtime 토픽 격리(resolveAbyssRiftInstanceTopic) 및 GM 격리 검증', () => {
    const topicA = resolveAbyssRiftInstanceTopic('12345678-9abc-def0-1122-334455667788', false);
    const topicB = resolveAbyssRiftInstanceTopic('aaaabbbb-cccc-dddd-eeee-ffff00001111', false);
    expect(topicA).toBe('abyss_rift_p_123456789abc');
    expect(topicB).toBe('abyss_rift_p_aaaabbbbcccc');
    expect(topicA).not.toBe(topicB);
    expect(topicA.length).toBeLessThanOrEqual(32);
    expect(resolveAbyssRiftInstanceTopic(null, false)).toBe('abyss_rift');
    expect(resolveAbyssRiftInstanceTopic('12345678-9abc', true)).toBe('abyss_rift');
  });

  it('5) 7일 UTC 결정론 에포크(arr_<idx>) 시계 및 경계 전환 검증', () => {
    const baseMs = ABYSS_RIFT_WEEK_MS * 2970 + 15000;
    const c1 = resolveAbyssRiftWeekClock(baseMs);
    expect(c1.weekIndex).toBe(2970);
    expect(c1.epochId).toBe('arr_2970');
    expect(c1.remainingSec).toBe(Math.ceil((ABYSS_RIFT_WEEK_MS - 15000) / 1000));

    const c2 = resolveAbyssRiftWeekClock(baseMs + ABYSS_RIFT_WEEK_MS);
    expect(c2.weekIndex).toBe(2971);
    expect(c2.epochId).toBe('arr_2971');
  });

  it('6) sanitizeAbyssRiftProgress 범위 클램핑·비정상 값 정화·주간 에포크 자동 리셋 검증', () => {
    const nowMs = ABYSS_RIFT_WEEK_MS * 3000 + 5000;
    const clean = sanitizeAbyssRiftProgress(
      {
        highest_tier: 1,
        claimed_tiers: [3, 1, 9, -2],
        best_clear_ms: { '1': 42000, '3': 88000, '4': 55000, '2': 100 },
        weekly_epoch: 'arr_2999',
        weekly_clears: 3,
        total_clears: 12
      },
      nowMs
    );
    expect(clean.highestTier).toBe(3);
    expect(clean.claimedTiers).toEqual([1, 3]);
    expect(clean.bestClearMs).toEqual({ '1': 42000, '3': 88000 });
    expect(clean.bestHighestMs).toBe(88000);
    expect(clean.weeklyEpoch).toBe('arr_3000');
    expect(clean.weeklyClears).toBe(0);
    expect(clean.weeklyRemainingFullRewards).toBe(3);
    expect(clean.totalClears).toBe(12);
  });

  it('7) evaluateAbyssRiftEntry 레벨·안전지대·성소 속박·순차 해금·중복 레이드 가드 검증', () => {
    const player = GameData.createNewCharacter('입장검증자', 'elf');
    player.level = 44;
    player.hp = 500;
    player.mapId = 'whisper_isle';

    expect(evaluateAbyssRiftEntry({ tier: 0, player }).code).toBe('INVALID_TIER');
    expect(evaluateAbyssRiftEntry({ tier: 1, player, mapsById: GameData.MAPS }).code).toBe('LEVEL_TOO_LOW');

    player.level = 55;
    expect(
      evaluateAbyssRiftEntry({
        tier: 1,
        player,
        actorState: { sanctuaryShackleTimer: 18 },
        mapsById: GameData.MAPS
      }).code
    ).toBe('SANCTUARY_SHACKLED');

    player.mapId = 'ash_forest';
    expect(evaluateAbyssRiftEntry({ tier: 1, player, mapsById: GameData.MAPS }).code).toBe('NOT_IN_SAFE_TOWN');

    player.mapId = 'whisper_isle';
    expect(evaluateAbyssRiftEntry({ tier: 2, player, mapsById: GameData.MAPS }).code).toBe('TIER_LOCKED');
    expect(
      evaluateAbyssRiftEntry({
        tier: 1,
        player,
        mapsById: GameData.MAPS,
        activeProofTowerRun: { active: true }
      }).code
    ).toBe('IN_PROOF_TOWER');

    const okRes = evaluateAbyssRiftEntry({ tier: 1, player, mapsById: GameData.MAPS });
    expect(okRes.ok).toBe(true);
    expect(okRes.code).toBe('READY');
    expect(isAbyssRiftTierUnlocked(2, 1)).toBe(true);
    expect(isAbyssRiftSafeEntryMap('whisper_isle', GameData.MAPS)).toBe(true);
    expect(isAbyssRiftSafeEntryMap('abyss_rift', GameData.MAPS)).toBe(false);
  });

  it('8) computeAbyssRiftClearReward — 최초 토벌(first_clear) 정산 및 주간 횟수 미차감 검증', () => {
    const nowMs = ABYSS_RIFT_WEEK_MS * 3000 + 10000;
    const r = computeAbyssRiftClearReward({
      tier: 4,
      progress: { highest_tier: 3, claimed_tiers: [1, 2, 3], weekly_epoch: 'arr_3000', weekly_clears: 1 },
      partyCount: 4,
      nowMs
    });
    expect(r.rewardType).toBe('first_clear');
    expect(r.firstClear).toBe(true);
    expect(r.rewardCur).toBe(500000);
    expect(r.weeklyClearsBefore).toBe(1);
    expect(r.weeklyClearsAfter).toBe(1);
    expect(r.rewardItems.find((i) => i.itemId === 'archwyrm_flame_heart')?.qty).toBe(2);
    expect(r.rewardItems.find((i) => i.itemId === 'bound_abyss_crystal')?.bound).toBe(true);
  });

  it('9) computeAbyssRiftClearReward — 주간 정규 3회 풀보상(weekly_full) 파티 배율 가산 및 GM 귀속 강제 검증', () => {
    const nowMs = ABYSS_RIFT_WEEK_MS * 3000 + 10000;
    const prog = { highest_tier: 4, claimed_tiers: [1, 2, 3, 4], weekly_epoch: 'arr_3000', weekly_clears: 2 };
    const r4p = computeAbyssRiftClearReward({
      tier: 4,
      progress: prog,
      partyCount: 4,
      nowMs
    });
    expect(r4p.rewardType).toBe('weekly_full');
    expect(r4p.rewardBonusPct).toBe(155);
    expect(r4p.rewardCur).toBe(Math.floor((180000 * 155) / 100)); // 279,000 뎅
    expect(r4p.rewardItems.find((i) => i.itemId === 'archwyrm_flame_heart')?.qty).toBe(
      scaleAbyssRiftItemQty(1, 155) // 2개!
    );
    expect(r4p.rewardItems.find((i) => i.itemId === 'black_wyrm_scale')?.qty).toBe(
      scaleAbyssRiftItemQty(4, 155) // 6개!
    );
    expect(r4p.weeklyClearsAfter).toBe(3);
    expect(r4p.weeklyRemainingAfter).toBe(0);

    const gmRes = computeAbyssRiftClearReward({
      tier: 4,
      progress: prog,
      partyCount: 4,
      nowMs,
      isGm: true
    });
    expect(gmRes.partyCount).toBe(1);
    expect(gmRes.rewardBonusPct).toBe(100);
    expect(gmRes.rewardItems.every((i) => i.bound === true)).toBe(true);
  });

  it('10) computeAbyssRiftClearReward — 주간 3회 소진 후 반복 협동 보상(repeat) 및 다음 주 에포크 리셋 검증', () => {
    const nowMs = ABYSS_RIFT_WEEK_MS * 3000 + 10000;
    const exhaustedProg = {
      highest_tier: 4,
      claimed_tiers: [1, 2, 3, 4],
      weekly_epoch: 'arr_3000',
      weekly_clears: 3
    };
    const rep = computeAbyssRiftClearReward({
      tier: 4,
      progress: exhaustedProg,
      partyCount: 4,
      nowMs
    });
    expect(rep.rewardType).toBe('repeat');
    expect(rep.rewardCur).toBe(Math.floor((28000 * 155) / 100)); // 43,400 뎅
    expect(rep.rewardItems).toEqual([]);
    expect(rep.weeklyClearsAfter).toBe(3);

    // 7일 경과 후 새 주간 에포크 진입 시 자동 0/3 초기화 및 풀보상 복원
    const nextWeekRes = computeAbyssRiftClearReward({
      tier: 4,
      progress: exhaustedProg,
      partyCount: 2,
      nowMs: nowMs + ABYSS_RIFT_WEEK_MS
    });
    expect(nextWeekRes.rewardType).toBe('weekly_full');
    expect(nextWeekRes.weeklyEpoch).toBe('arr_3001');
    expect(nextWeekRes.weeklyClearsBefore).toBe(0);
    expect(nextWeekRes.weeklyClearsAfter).toBe(1);
  });

  it('11) buildAbyssRiftWaveEntitiesSpec 웨이브 1~3 스폰 구성 및 파티 체력 스케일링 검증', () => {
    const w1Solo = buildAbyssRiftWaveEntitiesSpec({ tier: 1, wave: 1, partyCount: 1 });
    const w2Duo = buildAbyssRiftWaveEntitiesSpec({ tier: 2, wave: 2, partyCount: 2 });
    const w3Quad = buildAbyssRiftWaveEntitiesSpec({ tier: 4, wave: 3, partyCount: 4 });

    expect(w1Solo).toHaveLength(6);
    expect(w2Duo.some((m) => m.isMidBoss && m.isBoss)).toBe(true);
    expect(w2Duo.find((m) => m.isMidBoss)?.hp).toBe(Math.round(23000 * 1.55));

    const azarkon = w3Quad.find((m) => m.isRaidBoss);
    expect(azarkon).toBeDefined();
    expect(azarkon.name).toBe('공허의 대균열주 아자르콘');
    expect(azarkon.hp).toBe(Math.round(108000 * 2.5)); // 270,000 HP
  });

  it('12) evaluateAbyssRiftReadiness 실전 토벌 진단 및 시간 포맷 유틸 검증', () => {
    const mockDerived = {
      atk: 520,
      def: 460,
      maxHp: 4600,
      attacksPerSec: 2.35,
      crit: 0.34,
      critDamageBonus: 0.25,
      doubleHitChance: 0.2,
      swingPowerMult: 1.05,
      bossTelegraphReduction: 0.12
    };
    const soloDiag = evaluateAbyssRiftReadiness(4, mockDerived, { classId: 'knight' }, { partyCount: 1 });
    const partyDiag = evaluateAbyssRiftReadiness(
      4,
      mockDerived,
      { classId: 'knight' },
      { partyCount: 4, activeClassIds: ['knight', 'elf', 'wizard', 'dark'] }
    );
    expect(partyDiag.estimatedClearSec).toBeLessThan(soloDiag.estimatedClearSec);
    expect(partyDiag.rewardBonusPct).toBe(155);
    expect(formatAbyssRiftDuration(54320)).toBe('54.32초');
    expect(formatAbyssRiftDuration(0)).toBe('-');
  });

  it('13) GameData.MAPS 비열거형(non-enumerable) 가상 레이드 전장 격리 검증 (기존 12개 오픈필드 불변)', () => {
    const mapDef = createAbyssRiftMapDefinition();
    expect(mapDef.width).toBe(34);
    expect(mapDef.height).toBe(34);
    expect(mapDef.tileset).toBe('volcanic_lair');

    const enumerableKeys = Object.keys(GameData.MAPS);
    expect(enumerableKeys).toHaveLength(12);
    expect(enumerableKeys).not.toContain('abyss_rift');
    expect(enumerableKeys).not.toContain('proof_tower');

    const runtimeMap = GameData.MAPS.abyss_rift;
    expect(runtimeMap).toBeDefined();
    expect(runtimeMap.isAbyssRift).toBe(true);
    expect(runtimeMap.monsterSyncMode).toBe('local');
    expect(runtimeMap.width).toBe(34);
    expect(runtimeMap.height).toBe(34);
  });

  it('14) StorageService.buildProgressPatch 및 hydrateCharacter 의 abyss_rift 안전 귀환·복원 검증', () => {
    const p = GameData.createNewCharacter('세이브검증', 'wizard');
    p.level = 58;
    p.mapId = 'abyss_rift';
    p.x = 17;
    p.y = 15;
    const patch = StorageService.buildProgressPatch(p);
    expect(patch.last_map).toBe('whisper_isle');
    expect(patch.last_x).toBe(13);
    expect(patch.last_y).toBe(15);

    const hydrated = StorageService.hydrateCharacter({
      character: {
        id: '00000000-0000-0000-0000-000000000035',
        name: '세이브검증',
        class_id: 'wizard',
        level: 58,
        exp: 0,
        cur: 250000,
        last_map: 'whisper_isle',
        abyss_rift: {
          highest_tier: 3,
          claimed_tiers: [1, 2, 3],
          best_clear_ms: { '3': 91200 },
          weekly_epoch: 'arr_3000',
          weekly_clears: 2,
          total_clears: 5
        }
      },
      items: []
    });
    expect(hydrated.abyssRift.highestTier).toBe(3);
    expect(hydrated.abyssRift.bestHighestMs).toBe(91200);
    expect(hydrated.abyssRift.weeklyClears).toBe(2);
  });

  it('15) src/core/gameEngine.js 200줄 이하 계약 및 심연의 균열 공개 메서드 4종 노출 검증', () => {
    const engineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'core', 'gameEngine.js'), 'utf8');
    const lineCount = engineSrc.split(/\r?\n/).length;
    expect(lineCount).toBeLessThanOrEqual(200);

    expect(typeof GameEngine.getAbyssRiftState).toBe('function');
    expect(typeof GameEngine.startAbyssRiftRaid).toBe('function');
    expect(typeof GameEngine.forfeitAbyssRiftRaid).toBe('function');
    expect(typeof GameEngine.fetchAbyssRiftRankings).toBe('function');
  });

  it('16) 런타임 3웨이브 전투 진행 (웨이브 1 -> 웨이브 2 수호장 -> 웨이브 3 대보스 격파 -> 정산 및 안전 귀환) 검증', async () => {
    const h = createAbyssRiftHarness('knight', 60);
    const startCur = h.player.cur;

    const enterRes = h.combat.startAbyssRiftRaid(1);
    expect(enterRes.ok).toBe(true);
    expect(h.player.mapId).toBe(ABYSS_RIFT_MAP_ID);
    expect(h.state.abyssRiftRun.wave).toBe(1);
    expect(h.state.monsters.length).toBe(6);

    h.combat.tickAbyssRiftRaid(12.5);

    // Wave 1 전멸 -> Wave 2 자동 진입
    for (const mob of [...h.state.monsters]) {
      h.combat.handleMonsterDeath(mob);
    }
    expect(h.state.abyssRiftRun.wave).toBe(2);
    expect(h.state.monsters.some((m) => m.isAbyssRiftMidBoss)).toBe(true);

    h.combat.tickAbyssRiftRaid(18.0);

    // Wave 2 전멸 -> Wave 3 대보스(균열 감시자 바르곤) 강림
    for (const mob of [...h.state.monsters]) {
      h.combat.handleMonsterDeath(mob);
    }
    expect(h.state.abyssRiftRun.wave).toBe(3);
    const raidBoss = h.state.monsters.find((m) => m.isAbyssRiftBoss);
    expect(raidBoss).toBeDefined();
    expect(raidBoss.tpl.name).toBe('균열 감시자 바르곤');

    h.combat.tickAbyssRiftRaid(24.0);

    // Wave 3 전멸 -> 토벌 완료 정산 및 속삭임 섬 복귀
    for (const mob of [...h.state.monsters]) {
      h.combat.handleMonsterDeath(mob);
    }
    await new Promise((r) => setTimeout(r, 15));

    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.state.abyssRiftRun).toBeNull();
    expect(h.player.abyssRift.highestTier).toBe(1);
    expect(h.player.abyssRift.claimedTiers).toContain(1);
    expect(h.player.cur).toBe(startCur + 120000);
    expect(h.player.consumables.bound_abyss_crystal).toBeGreaterThanOrEqual(6);
    expect(h.openedModals).toContain('abyssrift');
  });

  it('17) 런타임 4인 파티 협동 출정 시 보스 체력 2.50x 스케일링·주간 보상 155% 가산·격리 토픽 핸드오프 검증', async () => {
    const h = createAbyssRiftHarness('wizard', 60);
    h.state.activeCharacterId = 'char-self-1';
    h.state.socialState = {
      ...(h.state.socialState || {}),
      party: { id: 'party-abcd-1234-ef56', member_count: 4 },
      partyMembers: [
        { character_id: 'char-self-1', class_id: 'wizard', status: 'joined' },
        { character_id: 'char-2', class_id: 'knight', status: 'joined' },
        { character_id: 'char-3', class_id: 'elf', status: 'joined' },
        { character_id: 'char-4', class_id: 'dark', status: 'joined' }
      ]
    };
    // 1티어 최초 보상은 이미 수령한 상태로 주간 정규 풀보상(155% 배율) 검증
    h.player.abyssRift = sanitizeAbyssRiftProgress({
      highest_tier: 1,
      claimed_tiers: [1],
      weekly_clears: 0
    });
    const beforeCur = h.player.cur;

    const startRes = h.combat.startAbyssRiftRaid(1);
    expect(startRes.ok).toBe(true);
    expect(startRes.partyCount).toBe(4);
    expect(startRes.rewardBonusPct).toBe(155);
    expect(h.switchedMaps.some((s) => s.topic.startsWith('abyss_rift_p_'))).toBe(true);

    h.combat.tickAbyssRiftRaid(10);
    for (const m of [...h.state.monsters]) h.combat.handleMonsterDeath(m);
    for (const m of [...h.state.monsters]) h.combat.handleMonsterDeath(m);

    const boss = h.state.monsters.find((m) => m.isAbyssRiftBoss);
    expect(boss.maxHp).toBe(Math.round(38000 * 2.5)); // 95,000 HP

    for (const m of [...h.state.monsters]) h.combat.handleMonsterDeath(m);
    await new Promise((r) => setTimeout(r, 15));

    expect(h.player.cur).toBe(beforeCur + Math.floor((55000 * 155) / 100));
    expect(h.player.abyssRift.weeklyClears).toBe(1);
  });

  it('18) 런타임 전투 불능(사망) 시 경험치·성향·성소 속박 페널티 0% 및 속삭임 섬 완전 회복 귀환 검증', () => {
    const h = createAbyssRiftHarness('dark', 50);
    h.player.exp = 44000;
    h.player.alignment = 120; // 혼돈 성향 상태에서도 성소 속박이 걸리지 않아야 함

    const startRes = h.combat.startAbyssRiftRaid(1);
    expect(startRes.ok).toBe(true);
    h.combat.tickAbyssRiftRaid(20);

    h.player.hp = 0;
    h.combat.handlePlayerDeath();

    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.player.exp).toBe(44000);
    expect(h.player.alignment).toBe(120);
    expect(Number(h.state.actorState.sanctuaryShackleTimer || 0)).toBe(0);
    expect(h.player.hp).toBe(h.state.derivedStats.maxHp);
    expect(h.state.abyssRiftBoard.lastResult.outcome).toBe('defeat');
    expect(h.state.abyssRiftBoard.lastResult.reasonCode).toBe('DEFEAT_DEATH');
  });

  it('19) 런타임 제한시간 만료(TIMEOUT) 및 자진 포기(forfeitAbyssRiftRaid) 안전 귀환 검증', () => {
    const h = createAbyssRiftHarness('elf', 60);
    h.combat.startAbyssRiftRaid(1);
    h.combat.tickAbyssRiftRaid(151);

    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.state.abyssRiftRun).toBeNull();
    expect(h.state.abyssRiftBoard.lastResult.reasonCode).toBe('TIMEOUT');

    h.combat.startAbyssRiftRaid(1);
    const forfeitRes = h.combat.forfeitAbyssRiftRaid();
    expect(forfeitRes.ok).toBe(true);
    expect(forfeitRes.reasonCode).toBe('FORFEIT');
    expect(h.player.mapId).toBe('whisper_isle');
  });

  it('20) 심연의 균열 내부에서 속삭임 귀환 서 사용 시 안전한 포기 귀환 처리 검증', () => {
    const h = createAbyssRiftHarness('knight', 60);
    h.player.consumables.whisper_return_scroll = 3;
    h.combat.startAbyssRiftRaid(1);

    const used = h.combat.useConsumableItem('whisper_return_scroll', false);
    expect(used).toBe(true);
    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.state.abyssRiftRun).toBeNull();
    expect(h.player.consumables.whisper_return_scroll).toBe(2);
  });

  it('21) 로컬 오프라인 fetchAbyssRiftRankings 조회 및 GM 랭킹 자동 제외 검증', async () => {
    const h = createAbyssRiftHarness('knight', 60);
    h.player.abyssRift = sanitizeAbyssRiftProgress({
      highest_tier: 4,
      claimed_tiers: [1, 2, 3, 4],
      best_clear_ms: { '4': 112500 },
      total_clears: 7
    });

    const rankRes = await h.combat.fetchAbyssRiftRankings(20);
    expect(rankRes.ok).toBe(true);
    expect(rankRes.rankings).toHaveLength(1);
    expect(rankRes.rankings[0].highest_tier).toBe(4);
    expect(rankRes.rankings[0].best_clear_ms).toBe(112500);

    h.player.isGm = true;
    const gmRankRes = await h.combat.fetchAbyssRiftRankings(20);
    expect(gmRankRes.rankings).toHaveLength(0);
  });

  it('22) input.js 단축키 L 모달 오픈 및 입력창 포커스/모달 활성 시 가드 검증', () => {
    const inputSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'game', 'input.js'), 'utf8');
    expect(inputSrc).toContain("k === 'l'");
    expect(inputSrc).toContain("onOpenModal?.('abyssrift')");
  });

  it('23) index.html HUD(#abyssRiftHudBar · 메뉴 팝오버 · 소셜 칩 · 금속 도크) 및 abyssRiftPanel 컨트롤러 검증', () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    expect(html).toContain('id="abyssRiftHudBar"');
    expect(html).toContain('id="abyssRiftHudText"');
    expect(html).toContain('id="abyssRiftTimerText"');
    expect(html).toContain('id="btnForfeitAbyssRift"');
    const modalMatches = html.match(/data-modal="abyssrift"/g) || [];
    expect(modalMatches.length).toBeGreaterThanOrEqual(3);

    const h = createAbyssRiftHarness('knight', 60);
    const panel = createAbyssRiftPanelController({
      getState: () => h.loop.getState(),
      getLayoutState: () => ({ mode: 'landscape', width: 1280 }),
      getAbyssRiftState: () => h.combat.getAbyssRiftState(),
      startRaid: (t) => h.combat.startAbyssRiftRaid(t),
      fetchRankings: (lim) => h.combat.fetchAbyssRiftRankings(lim)
    });
    panel.openWithContext(4);
    const sig1 = panel.getLiveSignature();
    expect(sig1).toContain('|4|60|');
  });

  it('24) SQL 마이그레이션(20270102110000_phase_c35_abyss_rift_party_raid.sql) RPC 시그니처 및 C34 보존 검증', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase',
      'migrations',
      '20270102110000_phase_c35_abyss_rift_party_raid.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('add column if not exists abyss_rift jsonb');
    expect(sql).toContain('create or replace function public.sanitize_abyss_rift_progress');
    expect(sql).toContain('create or replace function public.api_abyss_rift_complete');
    expect(sql).toContain('create or replace function public.api_abyss_rift_rankings');
    expect(sql).toContain('from public.party_members');
    expect(sql).toContain("coalesce(c.is_gm, false) = false");
    expect(sql).toContain('insert into public.notices');
    // C34 핵심 로직 보존 확인
    expect(sql).toContain('public.sanitize_ancient_relic');
    expect(sql).toContain('relic_earned_exp');
    expect(sql).toContain('form_heroic_awakening');
    expect(sql).toContain("'save_items_delta_omission_enabled', true");
    expect(sql).toContain("'abyss_rift_raid_enabled', true");
    expect(sql).toContain("'abyss_rift_max_tier', 4");
    expect(sql).toContain("'abyss_rift_weekly_cap', 3");
    expect(sql).toContain("unlock_abyss_rift");
  });
});
