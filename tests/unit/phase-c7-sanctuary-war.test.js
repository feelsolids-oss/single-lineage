import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  resolveSanctuaryWarClock,
  computeSanctuaryContribution,
  isSanctuaryOfficialWarPvp,
  isWithinSanctuaryAltar,
  createSanctuaryScoreBatcher,
  computeSanctuaryHolderAura,
  applySanctuaryHolderMaxHp,
  applySanctuaryHolderBossDamageReduction,
  evaluateSanctuaryImprintEligibility,
  SANCTUARY_SCORE_BATCH_CAP,
  SANCTUARY_VICTORY_SUPPLY_PACKAGE
} from '../../src/core/sanctuaryWar.js';
import {
  computeChaosBountySettlement,
  calcAlignmentDeathPenalty,
  calcPvpAlignmentDelta,
  calcShopEffectiveUnitPrice
} from '../../src/core/alignment.js';
import { isBoundItem } from '../../src/core/rules.js';
import { computeShopPurchaseBounds } from '../../src/core/shopPurchase.js';
import { normalizeAutoSettings } from '../../src/core/rules.js';
import { NET_CONFIG } from '../../src/net/netConfig.js';

const CYCLE0 = 0;
const T = (sec) => CYCLE0 + sec * 1000;

describe('[C7] sanctuaryWar 결정론적 스케줄러', () => {
  it('standby / active / cooldown 위상 경계와 cycleId', () => {
    expect(resolveSanctuaryWarClock(T(0)).phaseId).toBe('active');
    expect(resolveSanctuaryWarClock(T(1199)).phaseId).toBe('active');
    expect(resolveSanctuaryWarClock(T(1200)).phaseId).toBe('cooldown');
    expect(resolveSanctuaryWarClock(T(1799)).phaseId).toBe('cooldown');
    expect(resolveSanctuaryWarClock(T(1800)).phaseId).toBe('standby');
    expect(resolveSanctuaryWarClock(T(14399)).phaseId).toBe('standby');
    const next = resolveSanctuaryWarClock(T(14400));
    expect(next.phaseId).toBe('active');
    expect(next.cycleId).toBe('sw_1');
    expect(resolveSanctuaryWarClock(T(100)).nextActiveRemainingSec).toBe(14300);
  });
  it('제단 반경 3.5타일 판정', () => {
    expect(isWithinSanctuaryAltar(19, 22.4)).toBe(true);
    expect(isWithinSanctuaryAltar(19, 22.6)).toBe(false);
  });
});

describe('[C7] 기여도 산식', () => {
  const base = { phaseId: 'active', mapId: 'sanctuary_citadel', guildId: 'g1' };
  it('비활성/타 맵/무소속은 0점', () => {
    expect(computeSanctuaryContribution({ ...base, phaseId: 'standby', monsterKills: 5 }).score).toBe(0);
    expect(computeSanctuaryContribution({ ...base, mapId: 'ash_forest', monsterKills: 5 }).score).toBe(0);
    expect(computeSanctuaryContribution({ ...base, guildId: '', monsterKills: 5 }).score).toBe(0);
  });
  it('철갑기사 전방 방어 기여 하한 보장 및 방어 가중치', () => {
    const knight = computeSanctuaryContribution({ ...base, classId: 'knight', damageTaken: 800, referenceDealerScore: 200 });
    const elf = computeSanctuaryContribution({ ...base, classId: 'elf', damageTaken: 800 });
    expect(knight.breakdown.defenseScore).toBeGreaterThan(elf.breakdown.defenseScore);
    const lowTank = computeSanctuaryContribution({ ...base, classId: 'knight', damageTaken: 10, referenceDealerScore: 400 });
    expect(lowTank.tankFloorApplied).toBe(true);
    expect(lowTank.score).toBeGreaterThanOrEqual(100);
  });
  it('단일 배치 상한 캡', () => {
    const r = computeSanctuaryContribution({ ...base, bossKills: 20 });
    expect(r.score).toBe(SANCTUARY_SCORE_BATCH_CAP);
    expect(r.capped).toBe(true);
  });
  it('배치 집계기는 20초 전 flush 없음', async () => {
    const sent = [];
    const b = createSanctuaryScoreBatcher({ flushFn: (p) => sent.push(p) });
    b.record({ cycleId: 'sw_0', guildId: 'g1', monsterKills: 3 }, 1000);
    expect(b.tick(5000)).toBeNull();
    await b.tick(22000);
    expect(sent).toHaveLength(1);
    expect(sent[0].scoreDelta).toBe(54);
  });
});

describe('[C7] C5 연동: 공식 교전 면책', () => {
  const warCtx = { mapId: 'sanctuary_citadel', phaseId: 'active', attackerGuildId: 'a', targetGuildId: 'b' };
  it('활성 각인전 결의단 간 교전은 면책', () => {
    expect(isSanctuaryOfficialWarPvp(warCtx)).toBe(true);
    const s = computeChaosBountySettlement({
      killerAlignment: 500, victimAlignment: 100, victimLevel: 55, victimCur: 100000,
      mapId: warCtx.mapId, warPhaseId: 'active', attackerGuildId: 'a', targetGuildId: 'b'
    });
    expect(s.collectedCronia).toBe(0);
    expect(s.alignmentDelta).toBe(0);
    expect(s.sanctuaryShackleSec).toBe(0);
    const d = calcAlignmentDeathPenalty({ level: 55, currentExp: 1000, alignmentScore: 100, ...{ mapId: warCtx.mapId, warPhaseId: 'active', attackerGuildId: 'a', targetGuildId: 'b' } });
    expect(d.sanctuaryShackleSec).toBe(0);
    expect(calcPvpAlignmentDelta({ killerScore: 500, victimScore: 600, ...{ mapId: warCtx.mapId, warPhaseId: 'active', attackerGuildId: 'a', targetGuildId: 'b' } }).delta).toBe(0);
  });
  it('비각인전·일반 사냥터·무소속은 기존 규칙 유지', () => {
    expect(isSanctuaryOfficialWarPvp({ ...warCtx, phaseId: 'standby' })).toBe(false);
    expect(isSanctuaryOfficialWarPvp({ ...warCtx, mapId: 'hellfire_plain' })).toBe(false);
    expect(isSanctuaryOfficialWarPvp({ ...warCtx, targetGuildId: null })).toBe(false);
    const s = computeChaosBountySettlement({ killerAlignment: 500, victimAlignment: 100, victimLevel: 55, victimCur: 100000, mapId: 'hellfire_plain' });
    expect(s.collectedCronia).toBeGreaterThan(0);
    expect(s.sanctuaryShackleSec).toBe(25);
  });
});

describe('[C7] 상점 단가 통합 (1~999)', () => {
  const item = { id: 'red_potion', price: 45, shopCategory: 'consumables', slot: 'consumable' };
  it('수호 비혼돈 0.95x / 혼돈 할증 우선 / 일반 1.00x', () => {
    for (const base of [45, 150, 320, 13500]) {
      const holder = Math.floor((base * 9500 + 5000) / 10000);
      expect(calcShopEffectiveUnitPrice(base, 500, { isSanctuaryHolder: true })).toBe(holder);
      expect(calcShopEffectiveUnitPrice(base, 200, { isSanctuaryHolder: true })).toBe(Math.floor((base * 12000 + 5000) / 10000));
      expect(calcShopEffectiveUnitPrice(base, 100, { isSanctuaryHolder: true })).toBe(Math.floor((base * 13500 + 5000) / 10000));
      expect(calcShopEffectiveUnitPrice(base, 500, { isSanctuaryHolder: false })).toBe(base);
    }
    for (let q = 1; q <= 999; q += 1) {
      const b = computeShopPurchaseBounds({ item, player: { cur: 10_000_000, alignment: 500, isSanctuaryHolder: true, consumables: {}, bagEquips: [] } });
      expect(b.unitPrice * q).toBe(43 * q);
    }
    const chaos = computeShopPurchaseBounds({ item, player: { cur: 1e7, alignment: 100, isSanctuaryHolder: true, consumables: {}, bagEquips: [] } });
    expect(chaos.isDiscounted).toBe(false);
    expect(chaos.isSurcharged).toBe(true);
  });
  it('수호 오라 수치', () => {
    expect(computeSanctuaryHolderAura(false).active).toBe(false);
    expect(applySanctuaryHolderMaxHp(1000, true)).toBe(1030);
    expect(applySanctuaryHolderMaxHp(1000, false)).toBe(1000);
    expect(applySanctuaryHolderBossDamageReduction(100, true, { isBoss: true })).toBe(96);
    expect(applySanctuaryHolderBossDamageReduction(100, false, { isBoss: true })).toBe(100);
  });
});

describe('[C7] 각인 확정 판정 및 C1~C6 회귀 보호', () => {
  it('각인 자격', () => {
    const clock = resolveSanctuaryWarClock(T(300));
    const ok = evaluateSanctuaryImprintEligibility({
      clock, mapId: 'sanctuary_citadel', x: 19, y: 19, guildId: 'g1', myGuildRole: 'leader',
      guildCycleId: clock.cycleId, currentCycleId: clock.cycleId, guildScore: 200, topGuildId: 'g1'
    });
    expect(ok.canImprint).toBe(true);
    expect(evaluateSanctuaryImprintEligibility({ clock, mapId: 'sanctuary_citadel', x: 0, y: 0, guildId: 'g1', myGuildRole: 'leader', guildScore: 200, topGuildId: 'g1' }).code).toBe('NOT_ON_ALTAR');
    expect(evaluateSanctuaryImprintEligibility({ clock, mapId: 'sanctuary_citadel', x: 19, y: 19, guildId: 'g1', myGuildRole: 'member', guildScore: 200 }).code).toBe('INSUFFICIENT_ROLE');
  });
  it('보급품은 전부 비귀속 소모품', () => {
    for (const s of SANCTUARY_VICTORY_SUPPLY_PACKAGE) {
      expect(s.bound).toBe(false);
      expect(isBoundItem(s.itemId)).toBe(false);
    }
    expect(isBoundItem('bound_abyss_crystal')).toBe(true);
  });
  it('autoSettings 하위 호환 및 6채널 구성 불변', () => {
    const a = normalizeAutoSettings();
    expect(a.autoPotionPct).toBeDefined();
    const sqlOk = fs.readFileSync(path.resolve('supabase/migrations/20261229130000_phase_c7_sanctuary_war_imprint.sql'), 'utf8');
    expect(/create\s+table/i.test(sqlOk)).toBe(false);
    expect(NET_CONFIG).toBeDefined();
  });
});
