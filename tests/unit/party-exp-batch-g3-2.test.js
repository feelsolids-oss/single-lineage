import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  MAX_LEVEL,
  PARTY_EXP_BONUS_PCT_BY_ACTIVE_COUNT,
  PARTY_EXP_MULTIPLIER_BY_ACTIVE_COUNT,
  MAX_PARTY_EXP_BONUS_PCT,
  SINGLE_PARTY_BATCH_EXP_CAP,
  TANK_CONTRIBUTION_FLOOR_RATIO,
  calcExpNeeded,
  getPartyExpBonusPct,
  getPartyExpMultiplier,
  applyExpWithLevelCap,
  calcPartyExpSettlement
} from '../../src/core/rules.js';
import { createPartyExpBatcher } from '../../src/core/expBatcher.js';
import { SocialService } from '../../src/net/social.js';
import { SessionManager } from '../../src/net/session.js';
import { runBalanceSimulation, TARGET_BANDS } from '../../scripts/sim-balance.mjs';
import { DEFAULT_LOAD_SEED, runLoadSimulation20p } from '../../scripts/sim-load-20p.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makePartyRoster(count = 4, levelOverrides = {}) {
  const specs = [
    { character_id: '00000000-0000-0000-0000-000000000001', name: '전열기사', class_id: 'knight', level: 45, exp: 0 },
    { character_id: '00000000-0000-0000-0000-000000000002', name: '원거리요정', class_id: 'elf', level: 45, exp: 0 },
    { character_id: '00000000-0000-0000-0000-000000000003', name: '광역법사', class_id: 'wizard', level: 45, exp: 0 },
    { character_id: '00000000-0000-0000-0000-000000000004', name: '치명암살자', class_id: 'dark', level: 45, exp: 0 }
  ];
  return specs.slice(0, count).map((m, idx) => ({
    ...m,
    ...(levelOverrides[idx] || {})
  }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('[P-G3-2] 파티 경험치 배율 확장(130%/155%/180%), 만렙 혼합 정산 및 배치 RPC 검증', () => {
  it('1) 활성 파티 인원수별 총 경험치 배율(100% / 130% / 155% / 180%) 및 반올림 초과 지급 방지(sum <= total) 검증', () => {
    expect(PARTY_EXP_BONUS_PCT_BY_ACTIVE_COUNT).toEqual({ 1: 100, 2: 130, 3: 155, 4: 180 });
    expect(PARTY_EXP_MULTIPLIER_BY_ACTIVE_COUNT).toEqual({ 1: 1.0, 2: 1.3, 3: 1.55, 4: 1.8 });
    expect(MAX_PARTY_EXP_BONUS_PCT).toBe(180);

    expect([1, 2, 3, 4].map((n) => getPartyExpBonusPct(n))).toEqual([100, 130, 155, 180]);
    expect([1, 2, 3, 4].map((n) => getPartyExpMultiplier(n))).toEqual([1.0, 1.3, 1.55, 1.8]);
    // 범위 외 입력 안전 클램핑 (0명 이하 -> 100%, 5명 이상 -> 180%)
    expect(getPartyExpBonusPct(0)).toBe(100);
    expect(getPartyExpBonusPct(9)).toBe(180);

    // 1인(100%), 2인(130%), 3인(155%), 4인(180%) 균등 분배 및 총량 검증 (baseExp=1000)
    const s1 = calcPartyExpSettlement({ baseExp: 1000, partyMembers: makePartyRoster(1) });
    const s2 = calcPartyExpSettlement({ baseExp: 1000, partyMembers: makePartyRoster(2) });
    const s3 = calcPartyExpSettlement({ baseExp: 1000, partyMembers: makePartyRoster(3) });
    const s4 = calcPartyExpSettlement({ baseExp: 1000, partyMembers: makePartyRoster(4) });

    expect(s1.total_party_exp).toBe(1000);
    expect(s1.distributions.map((d) => d.exp_share)).toEqual([1000]);

    expect(s2.bonus_pct).toBe(130);
    expect(s2.total_party_exp).toBe(1300);
    expect(s2.distributions.map((d) => d.exp_share)).toEqual([650, 650]);

    expect(s3.bonus_pct).toBe(155);
    expect(s3.total_party_exp).toBe(1550);
    // 1550 / 3 = 516.666... -> [517, 517, 516], 총합 정확히 1550 (반올림 517*3=1551 초과 지급 없음!)
    expect(s3.total_distributed_exp).toBe(1550);
    expect(s3.distributions.map((d) => d.exp_share)).toEqual([517, 517, 516]);

    expect(s4.bonus_pct).toBe(180);
    expect(s4.total_party_exp).toBe(1800);
    expect(s4.distributions.map((d) => d.exp_share)).toEqual([450, 450, 450, 450]);

    // 소수·극소 기본 EXP(1 ~ 37) 및 비대칭 기여도에서도 총 분배 합계가 절대 total_party_exp를 초과하지 않음을 전수 확인
    const roster4 = makePartyRoster(4);
    for (const baseExp of [1, 2, 3, 7, 11, 19, 37, 101, 999]) {
      const res = calcPartyExpSettlement({
        baseExp,
        partyMembers: roster4,
        contributions: [
          { actorId: roster4[0].character_id, damageDealt: 10, damageTaken: 35, aggro: 15, meleeHits: 2 },
          { actorId: roster4[1].character_id, damageDealt: 610, damageTaken: 50, aggro: 0, meleeHits: 0 },
          { actorId: roster4[2].character_id, damageDealt: 730, damageTaken: 40, aggro: 0, meleeHits: 0 },
          { actorId: roster4[3].character_id, damageDealt: 890, damageTaken: 60, aggro: 0, meleeHits: 5 }
        ]
      });
      expect(res.ok).toBe(true);
      const sumShares = res.distributions.reduce((acc, d) => acc + d.exp_share, 0);
      const sumGained = res.distributions.reduce((acc, d) => acc + d.gained_exp, 0);
      expect(sumShares).toBeLessThanOrEqual(res.total_party_exp);
      expect(sumGained).toBeLessThanOrEqual(res.total_party_exp);
    }

    // 4인 파티 소속이지만 공유 반경 내 활성 인원이 본인 1명뿐인 경우 -> 솔로와 동일하게 100% 정산 및 비활성 인원 0 지급
    const soloInRadius = calcPartyExpSettlement({
      baseExp: 1000,
      partyMembers: roster4,
      callerId: roster4[0].character_id,
      activeMemberIds: [roster4[0].character_id]
    });
    expect(soloInRadius.active_member_count).toBe(1);
    expect(soloInRadius.bonus_pct).toBe(100);
    expect(soloInRadius.total_party_exp).toBe(1000);
    expect(soloInRadius.distributions.map((d) => d.gained_exp)).toEqual([1000, 0, 0, 0]);
  });

  it('2) 탱커 기여도 하한(0.22) 연동 및 만렙(Lv.60) 도달자 포함 혼합 파티 EXP 클램핑·분배 정합성 검증', () => {
    const lv59Need = calcExpNeeded(59);
    // 멤버 구성: 0번 기사(Lv.45, 저딜 전방 탱킹), 1번 요정(Lv.60 만렙), 2번 법사(Lv.59 만렙 직전), 3번 암살자(Lv.45)
    const mixedRoster = makePartyRoster(4, {
      1: { level: MAX_LEVEL, exp: 99999 }, // 입력에 잔여 exp가 있어도 0으로 클램핑되어야 함
      2: { level: 59, exp: lv59Need - 200 } // 200 EXP만 더 얻으면 Lv.60 도달
    });

    const settled = calcPartyExpSettlement({
      baseExp: 2000,
      partyMembers: mixedRoster,
      callerId: mixedRoster[0].character_id,
      contributions: [
        { actorId: mixedRoster[0].character_id, damageDealt: 30, damageTaken: 80, aggro: 50, meleeHits: 3 },
        { actorId: mixedRoster[1].character_id, damageDealt: 3000, damageTaken: 200, aggro: 0, meleeHits: 0 },
        { actorId: mixedRoster[2].character_id, damageDealt: 3200, damageTaken: 200, aggro: 0, meleeHits: 0 },
        { actorId: mixedRoster[3].character_id, damageDealt: 2800, damageTaken: 200, aggro: 0, meleeHits: 8 }
      ]
    });

    expect(settled.ok).toBe(true);
    expect(settled.bonus_pct).toBe(180);
    expect(settled.total_party_exp).toBe(3600);
    expect(settled.total_distributed_exp).toBe(3600);

    const [dKnight, dMaxElf, dNearMaxWiz, dDark] = settled.distributions;
    // 1) 전열 기사: 딜량이 극소여도 탱커 기여도 하한(22% = 792 EXP) 보장
    expect(dKnight.exp_share).toBeGreaterThanOrEqual(Math.floor(3600 * TANK_CONTRIBUTION_FLOOR_RATIO));
    expect(dKnight.gained_exp).toBe(dKnight.exp_share);
    expect(dKnight.after_exp).toBe(dKnight.exp_share);

    // 2) 이미 Lv.60 만렙인 요정: 레벨 60·EXP 0 고정(추가 레벨업/오버플로우 없음)
    expect(dMaxElf.before_level).toBe(60);
    expect(dMaxElf.after_level).toBe(60);
    expect(dMaxElf.after_exp).toBe(0);
    expect(dMaxElf.gained_exp).toBe(0);
    expect(dMaxElf.max_level_clamped).toBe(true);

    // 3) Lv.59(잔여 200)였던 법사: 지분(>900) 수령 후 Lv.60 도달 즉시 after_exp=0 클램핑 및 실제 적용치 200 기록
    expect(dNearMaxWiz.exp_share).toBeGreaterThan(200);
    expect(dNearMaxWiz.after_level).toBe(60);
    expect(dNearMaxWiz.after_exp).toBe(0);
    expect(dNearMaxWiz.gained_exp).toBe(200);
    expect(dNearMaxWiz.max_level_clamped).toBe(true);

    // 4) 성장 중인 암살자: 만렙 파티원 존재와 무관하게 4인 180% 풀 기준 본인 지분 정상 획득
    expect(dDark.exp_share).toBeGreaterThan(800);
    expect(dDark.gained_exp).toBe(dDark.exp_share);
    expect(dDark.after_exp).toBe(dDark.exp_share);

    // 잠수(타격·피격·어그로 모두 0) 기사는 하한 미발동 -> 0 EXP
    const idleTankRes = calcPartyExpSettlement({
      baseExp: 1000,
      partyMembers: mixedRoster,
      contributions: [
        { actorId: mixedRoster[0].character_id, damageDealt: 0, damageTaken: 0, aggro: 0, meleeHits: 0 },
        { actorId: mixedRoster[1].character_id, damageDealt: 1000, damageTaken: 100, aggro: 0, meleeHits: 0 },
        { actorId: mixedRoster[2].character_id, damageDealt: 1000, damageTaken: 100, aggro: 0, meleeHits: 0 },
        { actorId: mixedRoster[3].character_id, damageDealt: 1000, damageTaken: 100, aggro: 0, meleeHits: 2 }
      ]
    });
    expect(idleTankRes.distributions[0].exp_share).toBe(0);
    expect(idleTankRes.distributions[0].gained_exp).toBe(0);

    // 단독 만렙 캡 헬퍼 검증
    expect(applyExpWithLevelCap({ level: 60, exp: 500, addExp: 9999 })).toEqual({
      beforeLevel: 60,
      beforeExp: 0,
      afterLevel: 60,
      afterExp: 0,
      gainedExp: 0,
      maxLevelClamped: true
    });
  });

  it('3) 배치 정산 RPC 페이로드 방어(>180% 과장 배율, 비소속 파티원 ID, EXP 상한 초과) 및 배치 키 멱등성·파티 상태 분리 검증', async () => {
    const roster3 = makePartyRoster(3);
    const outsiderId = '00000000-0000-0000-0000-000000000099';

    // (a) >180% 부풀려진 배율 차단
    const over180 = calcPartyExpSettlement({
      baseExp: 500,
      partyMembers: makePartyRoster(4),
      requestedBonusPct: 185
    });
    expect(over180).toMatchObject({ ok: false, code: 'PARTY_MULTIPLIER_EXCEEDED' });

    // (b) 활성 인원(2인=130%)보다 높은 배율(155%) 요청 차단
    const overActiveCap = calcPartyExpSettlement({
      baseExp: 500,
      partyMembers: roster3,
      callerId: roster3[0].character_id,
      activeMemberIds: [roster3[0].character_id, roster3[1].character_id],
      requestedBonusPct: 155
    });
    expect(overActiveCap).toMatchObject({
      ok: false,
      code: 'PARTY_MULTIPLIER_EXCEEDED',
      allowed_bonus_pct: 130
    });

    // (c) 비소속 파티원 ID 유입 차단 (activeMemberIds 및 contributions)
    expect(
      calcPartyExpSettlement({
        baseExp: 500,
        partyMembers: roster3,
        activeMemberIds: [roster3[0].character_id, outsiderId]
      })
    ).toMatchObject({ ok: false, code: 'NON_PARTY_MEMBER_PAYLOAD' });

    expect(
      calcPartyExpSettlement({
        baseExp: 500,
        partyMembers: roster3,
        contributions: [{ actorId: outsiderId, damageDealt: 9999 }]
      })
    ).toMatchObject({ ok: false, code: 'NON_PARTY_MEMBER_PAYLOAD' });

    // (d) 단일 배치 EXP 상한(100,000) 초과 및 0 이하 입력 차단
    expect(
      calcPartyExpSettlement({ baseExp: SINGLE_PARTY_BATCH_EXP_CAP + 1, partyMembers: roster3 })
    ).toMatchObject({ ok: false, code: 'EXP_CAP_EXCEEDED' });
    expect(calcPartyExpSettlement({ baseExp: 0, partyMembers: roster3 })).toMatchObject({
      ok: false,
      code: 'INVALID_EXP'
    });

    // (e) createPartyExpBatcher: 단조 시퀀스·고유 batchKey 발급 및 파티 활성 인원 변경 시 자동 분리(PARTY_STATE_CHANGE)
    const flushed = [];
    const batcher = createPartyExpBatcher({
      windowMs: 20000,
      maxKills: 8,
      keyPrefix: 'pexp_unit_hero',
      flushFn: async (b) => {
        flushed.push(b);
      }
    });

    batcher.add({
      baseExp: 100,
      monsterId: 'orc_warrior',
      name: '오크 전사',
      partyId: 'pty_1',
      activeMemberIds: ['p1', 'p2'],
      contributions: [{ actorId: 'p1', classId: 'knight', damageDealt: 40, damageTaken: 20 }]
    });
    batcher.add({
      baseExp: 120,
      monsterId: 'orc_warrior',
      name: '오크 전사',
      partyId: 'pty_1',
      activeMemberIds: ['p2', 'p1'], // 순서만 다른 동일 활성 파티원 -> 같은 배치로 병합
      contributions: [{ actorId: 'p1', classId: 'knight', damageDealt: 60, damageTaken: 30 }]
    });
    expect(batcher.pendingKills()).toBe(2);

    // 3번째 파티원(p3)이 반경 내 합류 -> 기존 2인(130%) 배치를 즉시 분리 플러시 후 새 3인(155%) 배치 시작!
    batcher.add({
      baseExp: 200,
      monsterId: 'stone_golem',
      name: '돌 골렘',
      partyId: 'pty_1',
      activeMemberIds: ['p1', 'p2', 'p3']
    });
    await batcher.flush('FINAL');
    await batcher.whenIdle();

    expect(flushed).toHaveLength(2);
    expect(flushed[0]).toMatchObject({
      seq: 1,
      batchKey: 'pexp_unit_hero_s1',
      reason: 'PARTY_STATE_CHANGE',
      baseExp: 220,
      kills: 2,
      activeMemberIds: ['p1', 'p2']
    });
    expect(flushed[0].contributions[0]).toMatchObject({
      actorId: 'p1',
      damageDealt: 100,
      damageTaken: 50
    });
    expect(flushed[1]).toMatchObject({
      seq: 2,
      batchKey: 'pexp_unit_hero_s2',
      reason: 'FINAL',
      baseExp: 200,
      kills: 1,
      activeMemberIds: ['p1', 'p2', 'p3']
    });
    expect(batcher.getStats().partyStateSplits).toBe(1);
    expect(batcher.hasSettledKey('pexp_unit_hero_s1')).toBe(true);
    batcher.dispose();

    // (f) SocialService.distributePartyExp: RPC 페이로드 전달 및 오프라인 폴백 멱등성·가드 검증
    SessionManager.saveSession({
      token: 'tok_g3_2_rpc',
      roomCode: '1234',
      nickname: '검증기사',
      characterId: roster3[0].character_id
    });
    const rpcBodies = [];
    vi.stubGlobal('fetch', async (_url, init) => {
      const body = JSON.parse(init.body);
      rpcBodies.push(body);
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            batch_key: body.p_batch_key,
            duplicate_batch: false,
            member_count: 3,
            active_member_count: 3,
            bonus_pct: 155,
            total_party_exp: 1550,
            total_distributed_exp: 1550,
            exp_per_member: 517
          })
      };
    });

    const rpcRes = await SocialService.distributePartyExp({
      baseExp: 1000,
      monsterId: 'stone_golem',
      batchKey: 'batch_rpc_01',
      batchSeq: 7,
      activeMemberIds: roster3.map((m) => m.character_id),
      bonusPct: 155,
      contributions: [{ actorId: roster3[0].character_id, damageDealt: 500 }]
    });
    expect(rpcRes.ok).toBe(true);
    expect(rpcBodies).toHaveLength(1);
    expect(rpcBodies[0]).toMatchObject({
      p_session_token: 'tok_g3_2_rpc',
      p_base_exp: 1000,
      p_monster_id: 'stone_golem',
      p_batch_key: 'batch_rpc_01',
      p_batch_seq: 7,
      p_bonus_pct: 155
    });

    // 오프라인 모드에서 동일 batchKey 재전송 시 duplicate_batch=true 및 이중 지급 차단 확인
    const offActor = { id: 'off_hero_1', name: '오프기사', classId: 'knight', level: 10, exp: 0 };
    SocialService.registerLocalCharacter(offActor);
    const off1 = await SocialService.distributePartyExp(
      { baseExp: 50, monsterId: 'orc_warrior', batchKey: 'off_idem_key_1' },
      { forceOffline: true, actor: offActor }
    );
    const off2 = await SocialService.distributePartyExp(
      { baseExp: 50, monsterId: 'orc_warrior', batchKey: 'off_idem_key_1' },
      { forceOffline: true, actor: offActor }
    );
    expect(off1.ok).toBe(true);
    expect(off1.duplicate_batch).toBe(false);
    expect(off2.ok).toBe(true);
    expect(off2.duplicate_batch).toBe(true);

    const offOverMult = await SocialService.distributePartyExp(
      { baseExp: 50, monsterId: 'orc_warrior', bonusPct: 200 },
      { forceOffline: true, actor: offActor }
    );
    expect(offOverMult).toMatchObject({ ok: false, code: 'PARTY_MULTIPLIER_EXCEEDED' });
  });

  it('4) SQL 마이그레이션 계약, sim-balance 협동 우위(2인<3인<4인 EXP/h), sim-load-20p 5x4 풀파티 회귀 검증', async () => {
    const migPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20261221103000_party_exp_180_batch_settlement.sql'
    );
    const migSql = fs.readFileSync(migPath, 'utf8');
    expect(migSql).toContain('when 2 then 130');
    expect(migSql).toContain('when 3 then 155');
    expect(migSql).toContain('when 4 then 180');
    expect(migSql).toContain('PARTY_MULTIPLIER_EXCEEDED');
    expect(migSql).toContain('NON_PARTY_MEMBER_PAYLOAD');
    expect(migSql).toContain('duplicate_batch');

    const bal = runBalanceSimulation();
    expect(bal.allPassed).toBe(true);
    const rows = bal.partyCoopComparison.rows;
    expect(rows.map((r) => r.bonusPct)).toEqual([100, 130, 155, 180]);
    // 인당 시간당 경험치(EXP/h): 1인 솔로 < 2인(130%) < 3인(155%) < 4인 풀시너지(180%) 단조 우위
    expect(rows[1].perMemberExpPerHour).toBeGreaterThan(rows[0].perMemberExpPerHour);
    expect(rows[2].perMemberExpPerHour).toBeGreaterThan(rows[1].perMemberExpPerHour);
    expect(rows[3].perMemberExpPerHour).toBeGreaterThan(rows[2].perMemberExpPerHour);
    // TTK 및 인당 분당 피격량도 인원 증가에 따라 단조 개선
    expect(rows[3].fieldTtkSec).toBeLessThan(rows[2].fieldTtkSec);
    expect(rows[2].fieldTtkSec).toBeLessThan(rows[1].fieldTtkSec);
    expect(rows[1].fieldTtkSec).toBeLessThan(rows[0].fieldTtkSec);
    expect(rows[3].perMemberDmgTakenPerMin).toBeLessThan(rows[0].perMemberDmgTakenPerMin);
    expect(bal.metrics.party4pExpPerHourGainRatio).toBeGreaterThanOrEqual(
      TARGET_BANDS.party4pExpPerHourGainRatio.min
    );

    const load = await runLoadSimulation20p({ seed: DEFAULT_LOAD_SEED });
    expect(load.allPassed).toBe(true);
    expect(load.checks.openField5x4PartySynergyAndBatch.passed).toBe(true);
    expect(load.openField20p.partyDuplicateBatchSettlements).toBe(0);
    expect(load.openField20p.partyExpOverflowViolations).toBe(0);
    expect(load.openField20p.maxLevelClampedIntact).toBe(true);
  });
});
