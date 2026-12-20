import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, afterEach, vi } from 'vitest';

import {
  WORLD_MAX_CAPACITY,
  ACTIVE_SESSION_TTL_SECONDS,
  ACTIVE_SESSION_TTL_MS,
  RANKING_DEFAULT_LIMIT,
  RANKING_MAX_LIMIT,
  isSessionActiveAt,
  evaluateRoomEntryCapacity,
  clampRankingLimit,
  sliceTopRankings
} from '../../src/core/rules.js';
import { StorageService } from '../../src/net/storage.js';
import {
  formatRoomFullBannerMessage,
  buildRankingRowsModel
} from '../../src/ui/uiController.js';
import { auditMigrationSql, extractProtectedTables } from '../../scripts/verify-sql-settings.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function buildActiveSessions(count, baseNowMs, offsetMs = 10_000) {
  return Array.from({ length: count }, (_, idx) => ({
    characterId: `hero_${idx + 1}`,
    lastSeenAt: baseNowMs - offsetMs,
    expiresAt: baseNowMs + 86_400_000
  }));
}

describe('[P9-1] 월드 동시접속 20인 정원 제한 · 90초 활성 세션 · 랭킹 20위 확장', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    StorageService.clearSession();
  });

  it('1) 90초 이내 활성 세션이 19명일 때 20번째 신규 진입은 정상 허용되어야 한다', () => {
    const nowMs = 1_700_000_000_000;
    const sessions = buildActiveSessions(19, nowMs, 15_000);

    expect(WORLD_MAX_CAPACITY).toBe(20);
    expect(ACTIVE_SESSION_TTL_SECONDS).toBe(90);
    expect(StorageService.MAX_PLAYERS_PER_ROOM).toBe(20);

    const res = evaluateRoomEntryCapacity({
      sessions,
      candidateCharacterId: 'hero_20',
      nowMs
    });

    expect(res.allowed).toBe(true);
    expect(res.code).toBe('OK');
    expect(res.isReconnect).toBe(false);
    expect(res.activeBefore).toBe(19);
    expect(res.activeCount).toBe(20);
    expect(res.maxPlayers).toBe(20);
  });

  it('2) 90초 이내 활성 세션이 20명일 때 기존 활성 세션이 아닌 21번째 신규 진입은 ROOM_FULL로 거부되어야 한다', () => {
    const nowMs = 1_700_000_000_000;
    const sessions = buildActiveSessions(20, nowMs, 30_000);

    const newCharAttempt = evaluateRoomEntryCapacity({
      sessions,
      candidateCharacterId: null,
      nowMs
    });
    expect(newCharAttempt.allowed).toBe(false);
    expect(newCharAttempt.code).toBe('ROOM_FULL');
    expect(newCharAttempt.activeCount).toBe(20);
    expect(newCharAttempt.maxPlayers).toBe(20);

    const dormantExistingAttempt = evaluateRoomEntryCapacity({
      sessions,
      candidateCharacterId: 'hero_21_dormant',
      nowMs
    });
    expect(dormantExistingAttempt.allowed).toBe(false);
    expect(dormantExistingAttempt.code).toBe('ROOM_FULL');
  });

  it('3) 활성 접속자 20명 만원 상태에서도 기존 활성 세션을 보유한 캐릭터의 재접속은 허용되어야 한다', () => {
    const nowMs = 1_700_000_000_000;
    const sessions = buildActiveSessions(20, nowMs, 20_000);

    const reconnectRes = evaluateRoomEntryCapacity({
      sessions,
      candidateCharacterId: 'hero_14',
      nowMs
    });

    expect(reconnectRes.allowed).toBe(true);
    expect(reconnectRes.isReconnect).toBe(true);
    expect(reconnectRes.code).toBe('OK_RECONNECT');
    expect(reconnectRes.activeCount).toBe(20);
    expect(reconnectRes.maxPlayers).toBe(20);
  });

  it('4) 90초(90,000ms) 경과 비활성 세션은 집계에서 제외되어 대기 중이던 21번째 진입자가 입장 가능해야 한다', () => {
    const nowMs = 1_700_000_000_000;

    // 정확히 90,000ms 전(>= now - 90s)까지는 활성 세션 유지 -> 21번째 거부
    expect(isSessionActiveAt(nowMs - ACTIVE_SESSION_TTL_MS, nowMs)).toBe(true);
    expect(isSessionActiveAt(nowMs - ACTIVE_SESSION_TTL_MS - 1, nowMs)).toBe(false);

    const atExact90s = [
      ...buildActiveSessions(19, nowMs, 10_000),
      {
        characterId: 'hero_20',
        lastSeenAt: nowMs - ACTIVE_SESSION_TTL_MS,
        expiresAt: nowMs + 86_400_000
      }
    ];
    expect(
      evaluateRoomEntryCapacity({
        sessions: atExact90s,
        candidateCharacterId: 'hero_21',
        nowMs
      }).code
    ).toBe('ROOM_FULL');

    // 90초를 1ms 초과(90,001ms 경과)한 비활성 세션 1건 발생 시 활성 19명으로 감소 -> 즉시 진입 허용
    const after90s = [
      ...buildActiveSessions(19, nowMs, 10_000),
      {
        characterId: 'hero_20',
        lastSeenAt: nowMs - ACTIVE_SESSION_TTL_MS - 1,
        expiresAt: nowMs + 86_400_000
      }
    ];
    const allowedAfterExpiry = evaluateRoomEntryCapacity({
      sessions: after90s,
      candidateCharacterId: 'hero_21',
      nowMs
    });
    expect(allowedAfterExpiry.allowed).toBe(true);
    expect(allowedAfterExpiry.code).toBe('OK');
    expect(allowedAfterExpiry.activeBefore).toBe(19);
    expect(allowedAfterExpiry.activeCount).toBe(20);
  });

  it('5) 랭킹 상한은 기본 20위 및 1~20위 범위로 클램프되며 UI 렌더링 모델이 20위까지 생성되어야 한다', () => {
    expect(RANKING_DEFAULT_LIMIT).toBe(20);
    expect(RANKING_MAX_LIMIT).toBe(20);

    expect(clampRankingLimit()).toBe(20);
    expect(clampRankingLimit(null)).toBe(20);
    expect(clampRankingLimit(20)).toBe(20);
    expect(clampRankingLimit(50)).toBe(20);
    expect(clampRankingLimit(999)).toBe(20);
    expect(clampRankingLimit(1)).toBe(1);
    expect(clampRankingLimit(0)).toBe(1);
    expect(clampRankingLimit(-10)).toBe(1);

    const sample25 = Array.from({ length: 25 }, (_, i) => ({
      nickname: `영웅_${i + 1}`,
      className: '철갑기사',
      level: 40 - Math.floor(i / 2),
      exp: 1000 - i,
      weaponText: '+7 서약의 장검',
      bossKills: i,
      powerScore: 5000 - i * 50
    }));

    const topDefault = sliceTopRankings(sample25);
    expect(topDefault).toHaveLength(20);
    expect(topDefault[0].nickname).toBe('영웅_1');
    expect(topDefault[19].nickname).toBe('영웅_20');

    const topClamped = sliceTopRankings(sample25, 100);
    expect(topClamped).toHaveLength(20);

    const uiRows = buildRankingRowsModel(sample25, '영웅_20', 20);
    expect(uiRows).toHaveLength(20);
    expect(uiRows[0].medal).toBe('👑 1위');
    expect(uiRows[19].rank).toBe(20);
    expect(uiRows[19].medal).toBe('20위');
    expect(uiRows[19].isMe).toBe(true);
  });

  it('6) StorageService 및 UI 배너가 ROOM_FULL(20/20)과 랭킹 20위 RPC 계약을 정확히 처리하고 0013 SQL 표준을 만족해야 한다', async () => {
    const bannerMsg = formatRoomFullBannerMessage('valtra20', 20, 20);
    expect(bannerMsg).toContain('20/20명');
    expect(bannerMsg).toContain('다시 시도');

    const rpcCalls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const fn = String(url).split('/rpc/')[1];
      const body = init?.body ? JSON.parse(init.body) : {};
      rpcCalls.push({ fn, body });

      if (fn === 'api_auth_character') {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ok: false,
              code: 'ROOM_FULL',
              active_count: 20,
              max_players: 20
            })
        };
      }

      if (fn === 'api_ranking_top') {
        const count = Math.min(20, Number(body.p_limit || 20));
        const rankings = Array.from({ length: count }, (_, idx) => ({
          name: `랭커${idx + 1}`,
          class_id: 'knight',
          level: 30,
          exp: 500,
          cur: 10000,
          power_score: 4000 - idx * 10
        }));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, rankings })
        };
      }

      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true })
      };
    });

    const fullRes = await StorageService.loadGame('valtra20', '신규도전자', '1234');
    expect(fullRes.ok).toBe(false);
    expect(fullRes.code).toBe('ROOM_FULL');
    expect(fullRes.activeCount).toBe(20);
    expect(fullRes.maxPlayers).toBe(20);
    expect(fullRes.error).toContain('20/20명');

    const rankRows = await StorageService.getRankings('valtra20');
    expect(rankRows).toHaveLength(20);
    const rankCall = rpcCalls.find((c) => c.fn === 'api_ranking_top');
    expect(rankCall?.body?.p_limit).toBe(20);

    // 0013 마이그레이션 파일 정적 계약 대조
    const migPath = path.join(REPO_ROOT, 'supabase', 'migrations', '0013_capacity_20_and_ranking.sql');
    const sql0013 = fs.readFileSync(migPath, 'utf8');
    const protectedTables = extractProtectedTables(path.join(REPO_ROOT, 'supabase', 'migrations'));
    const audit = auditMigrationSql('0013_capacity_20_and_ranking.sql', sql0013, protectedTables);

    expect(audit.nonIdempotentDdl).toEqual([]);
    expect(audit.missingSearchPath).toEqual([]);
    expect(audit.protectedViolations).toEqual([]);
    expect(audit.securityWarnings).toEqual([]);
    expect(sql0013).toMatch(/interval\s+'90 seconds'/i);
    expect(sql0013).toMatch(/create\s+index\s+if\s+not\s+exists\s+idx_sessions_last_seen_at/i);
    expect(sql0013).toMatch(/'ROOM_FULL'/);
    expect(sql0013).toMatch(/least\(greatest\(coalesce\(p_limit,\s*20\),\s*1\),\s*20\)/i);
  });
});
