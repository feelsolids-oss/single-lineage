import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  tokenizeSqlStatements,
  extractProtectedTables,
  auditMigrationSql,
  simulateTwoPassExecution,
  runVerifySqlSettingsCli
} from '../../scripts/verify-sql-settings.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirnameFromPath(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');

function dirnameFromPath(p) {
  return path.dirname(p);
}

function withTempMigrationsDir(filesMap, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'valtra-sql-audit-'));
  try {
    for (const [name, content] of Object.entries(filesMap)) {
      fs.writeFileSync(path.join(tmpDir, name), content, 'utf8');
    }
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('[P73-1] SQL 설정 고정 — 0001~0012 무결성(5건) 및 합성 위반 탐지(3건)', () => {
  // 1) 실제 마이그레이션 검증 1: 토크나이저 줄 번호·달러 인용구 보존 및 0006 보호 테이블 8종 추출
  it('1) extractProtectedTables는 0006 머리말에서 타 앱 보호 테이블 8종을 추출하고 토크나이저는 달러 인용구와 줄 번호를 보존해야 한다', () => {
    const protectedTables = extractProtectedTables(MIGRATIONS_DIR);
    expect(Array.isArray(protectedTables)).toBe(true);
    expect(protectedTables).toHaveLength(8);
    expect(protectedTables).toEqual(
      expect.arrayContaining([
        'gowon_accounts',
        'gowon_rankings',
        'gowon_lounge_chats',
        'gowon_monthly_entries',
        'gowon_monthly_claims',
        'gowon_attendance_claims',
        'user_coupons',
        'eosa_players'
      ])
    );

    const sampleSql = [
      '-- 상단 주석 1줄',
      '/* 블록 주석',
      '   3번째 줄 */',
      'create table if not exists public.sample_box (id uuid primary key);',
      'create or replace function public.api_sample_ping()',
      'returns jsonb language plpgsql security definer set search_path = public, extensions as $fn$',
      'begin',
      "  perform '세미콜론;포함;문자열';",
      '  return jsonb_build_object(\'ok\', true);',
      'end;',
      '$fn$;'
    ].join('\n');

    const tokens = tokenizeSqlStatements(sampleSql);
    expect(tokens).toHaveLength(2);
    expect(tokens[0].line).toBe(4);
    expect(tokens[1].line).toBe(5);
    expect(tokens[1].sql).toContain('return jsonb_build_object');
  });

  // 2) 실제 마이그레이션 검증 2: 0001~20261221+ 전체 DDL 멱등성 정적 감사
  it('2) 실제 0001~20261221+ 마이그레이션 전체 파일은 비멱등 DDL이 0건이어야 한다', () => {
    const res = simulateTwoPassExecution(MIGRATIONS_DIR);
    expect(res.migrationCount).toBe(51);
    expect(res.nonIdempotentDdlCount).toBe(0);
    expect(res.nonIdempotentDdl).toEqual([]);
    expect(res.securityWarningCount).toBe(0);
  });

  // 3) 실제 마이그레이션 검증 3: 0001~0012 모든 SECURITY DEFINER 함수의 search_path 고정
  it('3) 실제 0001~0012 내 모든 SECURITY DEFINER 함수는 허용된 search_path를 고정해 누락이 0건이어야 한다', () => {
    const res = simulateTwoPassExecution(MIGRATIONS_DIR);
    expect(res.missingSearchPathCount).toBe(0);
    expect(res.missingSearchPath).toEqual([]);
  });

  // 4) 실제 마이그레이션 검증 4: 공유 프로젝트(GOWON) 타 앱 보호 테이블 8종 침범 0건
  it('4) 실제 0001~0012 전체 SQL(함수 본문 및 DO 블록 포함)에서 타 앱 보호 테이블 8종 침범은 0건이어야 한다', () => {
    const res = simulateTwoPassExecution(MIGRATIONS_DIR);
    expect(res.hasUntouchableHeaderIn0006).toBe(true);
    expect(res.protectedTableCount).toBe(8);
    expect(res.protectedViolationCount).toBe(0);
    expect(res.protectedViolations).toEqual([]);
  });

  // 5) 실제 마이그레이션 검증 5: 0001~Phase C19 2회 연속 카탈로그 실행(Pass 1 -> Pass 2) 및 테이블 16(고정) / RPC 51 집계
  it('5) 0001~Phase C19 2회 연속 실행 시뮬레이션 및 CLI --check --json이 테이블 16종·RPC 51종·오류 0건으로 통과해야 한다', () => {
    const sim = simulateTwoPassExecution(MIGRATIONS_DIR);
    expect(sim.ok).toBe(true);
    expect(sim.tableCount).toBe(16);
    expect(sim.rpcCount).toBe(66);
    expect(sim.pass1Errors).toBe(0);
    expect(sim.pass2Errors).toBe(0);

    const logs = [];
    const origLog = console.log;
    console.log = (msg) => logs.push(msg);
    try {
      const cli = runVerifySqlSettingsCli(['--check', '--json', '--dir', MIGRATIONS_DIR], {});
      expect(cli.exitCode).toBe(0);
    } finally {
      console.log = origLog;
    }

    const parsedJson = JSON.parse(logs.join('\n'));
    expect(parsedJson).toEqual({
      migrationCount: 51,
      tableCount: 16,
      rpcCount: 66,
      protectedTableCount: 8,
      hasUntouchableHeaderIn0006: true,
      nonIdempotentDdlCount: 0,
      missingSearchPathCount: 0,
      protectedViolationCount: 0,
      pass1Errors: 0,
      pass2Errors: 0
    });
  });

  // 6) 합성 위반 탐지 1: 비멱등 DDL 정적 탐지 및 2회차 실행 중복 충돌(pass2Errors) 감지
  it('6) IF NOT EXISTS·OR REPLACE·선행 DROP이 누락된 합성 비멱등 DDL은 정확한 줄 번호와 2회차 실행 오류로 검출되어야 한다', () => {
    const badHeader0006 = [
      '-- GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:',
      '-- gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries, gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players',
      'create table public.temp_non_idem (id uuid primary key);',
      'create index idx_temp_non_idem on public.temp_non_idem (id);',
      'alter table public.temp_non_idem add column score integer not null default 0;',
      'create policy pol_temp_read on public.temp_non_idem for select to authenticated using (true);',
      'create function public.helper_non_idem() returns integer language sql set search_path = public as $$ select 1; $$;'
    ].join('\n');

    withTempMigrationsDir({ '0006_bad_idempotency.sql': badHeader0006 }, (tmpDir) => {
      const sim = simulateTwoPassExecution(tmpDir);
      expect(sim.ok).toBe(false);
      expect(sim.nonIdempotentDdlCount).toBe(5);
      expect(sim.nonIdempotentDdl.map((v) => v.line)).toEqual([3, 4, 5, 6, 7]);
      expect(sim.pass1Errors).toBe(0);
      expect(sim.pass2Errors).toBe(5);
    });
  });

  // 7) 합성 위반 탐지 2: SECURITY DEFINER 함수의 search_path 누락 및 비허용 경로 검출
  it('7) SET search_path가 누락되었거나 허용되지 않은 SECURITY DEFINER 함수는 missingSearchPath에 기록되어야 한다', () => {
    const badSpSql = [
      'create or replace function public.api_unsafe_no_path()',
      'returns jsonb',
      'language plpgsql',
      'security definer',
      'as $$',
      'begin',
      "  return jsonb_build_object('ok', true);",
      'end;',
      '$$;',
      'create or replace function public.api_unsafe_custom_schema()',
      'returns jsonb',
      'language plpgsql',
      'security definer',
      'set search_path = untrusted_schema, public',
      'as $$',
      'begin',
      "  return jsonb_build_object('ok', true);",
      'end;',
      '$$;'
    ].join('\n');

    const audit = auditMigrationSql('0099_bad_search_path.sql', badSpSql, []);
    expect(audit.missingSearchPath).toEqual([
      { file: '0099_bad_search_path.sql', line: 1, functionName: 'api_unsafe_no_path' },
      { file: '0099_bad_search_path.sql', line: 10, functionName: 'api_unsafe_custom_schema' }
    ]);
  });

  // 8) 합성 위반 탐지 3: 타 앱 보호 테이블 8종 침범 탐지 및 운영 호스트 --psql-sandbox 실행 차단(exit code 2)
  it('8) 타 앱 보호 테이블 침범(최상위 및 함수 본문 내부)을 정확히 검출하고 운영 호스트 --psql-sandbox 호출은 exit code 2로 즉시 차단해야 한다', () => {
    const protectedTables = extractProtectedTables(MIGRATIONS_DIR);
    const violatingSql = [
      '-- 주석 내부의 gowon_rankings 언급은 무시되어야 함',
      'alter table public.gowon_rankings add column if not exists extra_flag boolean default false;',
      'revoke all on table public.user_coupons from anon;',
      'create or replace function public.api_touch_sibling()',
      'returns void language plpgsql security definer set search_path = public as $$',
      'begin',
      '  delete from public.eosa_players;',
      'end;',
      '$$;'
    ].join('\n');

    const audit = auditMigrationSql('0099_touch_protected.sql', violatingSql, protectedTables);
    expect(audit.protectedViolations).toHaveLength(3);
    expect(audit.protectedViolations.map((v) => ({ line: v.line, table: v.table }))).toEqual([
      { line: 2, table: 'gowon_rankings' },
      { line: 3, table: 'user_coupons' },
      { line: 7, table: 'eosa_players' }
    ]);

    const errs = [];
    const origErr = console.error;
    console.error = (msg) => errs.push(msg);
    try {
      const blocked = runVerifySqlSettingsCli(['--psql-sandbox'], {
        SUPABASE_URL: 'https://jlxsngavjjsflsmuzryk.supabase.co',
        TEST_DATABASE_URL: 'postgresql://postgres:placeholder@db.jlxsngavjjsflsmuzryk.supabase.co:5432/postgres'
      });
      expect(blocked.exitCode).toBe(2);
    } finally {
      console.error = origErr;
    }
  });

  // 9) 합성 위반 탐지 4: PostgreSQL FUNC_MAX_ARGS(100개) 초과 jsonb_build_object 검출
  it('9) jsonb_build_object 인자가 100개(50 key-value 쌍)를 초과하면 PG_FUNC_MAX_ARGS_100_EXCEEDED로 검출되어야 한다', () => {
    const pairs = Array.from({ length: 51 }, (_, idx) => `'k_${idx}', ${idx}`).join(', ');
    const overLimitSql = [
      'create or replace function public.api_too_many_json_args()',
      'returns jsonb language plpgsql security definer set search_path = public as $$',
      'begin',
      `  return jsonb_build_object(${pairs});`,
      'end;',
      '$$;'
    ].join('\n');

    const audit = auditMigrationSql('0099_over_100_args.sql', overLimitSql, []);
    expect(audit.securityWarnings).toHaveLength(1);
    expect(audit.securityWarnings[0].rule).toBe('PG_FUNC_MAX_ARGS_100_EXCEEDED');
  });
});
