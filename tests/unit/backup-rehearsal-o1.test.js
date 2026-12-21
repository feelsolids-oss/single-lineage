import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  PROTECTED_TABLES,
  ALL_PROTECTED_TABLES,
  VALTRA_BASE_TABLES,
  DRYRUN_SCHEMA_RE,
  buildBackupTableSet,
  detectPoolerWarning,
  findPgBinary,
  isInsideGitTree,
  loadDbUrl,
  parseDumpRowCounts,
  scanDumpForLeaks,
  auditDumpForEscapes,
  buildDryRunSql,
  newDryRunSchemaName,
  compareRowCounts,
  parseRowCountOutput,
  redactUrl,
  sha256Buffer
} from '../../scripts/lib/dbops.mjs';
import { runVerifyRestore } from '../../scripts/verify-restore.mjs';
import { parseBackupArgs, runBackup } from '../../scripts/backup-db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');

const SAMPLE_DUMP = [
  'SET statement_timeout = 0;',
  "SELECT pg_catalog.set_config('search_path', '', false);",
  'CREATE TABLE public.accounts (id uuid PRIMARY KEY);',
  'CREATE TABLE public.characters (id uuid PRIMARY KEY, account_id uuid REFERENCES public.accounts(id));',
  'CREATE TABLE public.audit_log (id bigint NOT NULL);',
  'CREATE SEQUENCE public.audit_log_id_seq;',
  'COPY public.accounts (id) FROM stdin;',
  'a1',
  'a2',
  '\\.',
  'COPY public.characters (id, account_id) FROM stdin;',
  'c1\ta1',
  // 데이터 행 안의 위험 문자열은 구조 감사에서 무시되어야 함
  'COMMIT; player_saves DROP SCHEMA public',
  '\\.',
  'COPY public.audit_log (id) FROM stdin;',
  '\\.',
  "SELECT pg_catalog.setval('public.audit_log_id_seq', 1, false);",
  ''
].join('\n');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'valtra-bk-test-'));
}

describe('[P-O-BACKUP-REHEARSAL] 백업·복원 드라이런 로직 (DB 미접속)', () => {
  it('1) 테이블 집합: 기본 16종 + 마이그레이션 탐지분, 보호 8종은 절대 포함되지 않는다', () => {
    expect(PROTECTED_TABLES).toHaveLength(8);
    const { tables } = buildBackupTableSet(MIGRATIONS_DIR);
    for (const t of VALTRA_BASE_TABLES) expect(tables).toContain(t);
    for (const extra of ['legacy_key_map', 'legendary_drop_claims', 'guild_warehouse_items']) {
      expect(tables).toContain(extra);
    }
    for (const p of ALL_PROTECTED_TABLES) expect(tables).not.toContain(p);

    // 가상 마이그레이션에 보호 테이블이 섞여도 제외
    const d = tmpDir();
    fs.writeFileSync(
      path.join(d, '9999_x.sql'),
      'create table if not exists public.new_valtra_tbl (id int);\ncreate table public.player_saves (id int);\n'
    );
    const r = buildBackupTableSet(d);
    expect(r.tables).toContain('new_valtra_tbl');
    expect(r.tables).not.toContain('player_saves');
    expect(r.excludedProtected).toContain('player_saves');
    fs.rmSync(d, { recursive: true, force: true });
  });

  it('2) 보호 8종 누출 탐지: 구조 라인은 차단하고 COPY 데이터 본문은 오탐하지 않는다', () => {
    expect(scanDumpForLeaks(SAMPLE_DUMP)).toEqual([]);
    const leaked = `${SAMPLE_DUMP}\nCREATE TABLE public.marble_rooms (id int);\n`;
    const hits = scanDumpForLeaks(leaked);
    expect(hits.map((h) => h.table)).toEqual(['marble_rooms']);
    expect(scanDumpForLeaks('ALTER TABLE ONLY public.player_recovery_pins ADD x;').length).toBe(1);
    // 접두 일치(예: player_saves_backup 가 아닌 valtra 이름)는 단어 경계로 구분
    expect(scanDumpForLeaks('CREATE TABLE public.audit_log_player_saves_x (id int);')).toEqual([]);
  });

  it('3) 트랜잭션 탈출 구문 정적 감사', () => {
    expect(auditDumpForEscapes(SAMPLE_DUMP)).toEqual([]);
    const bad = ['COMMIT;', 'ROLLBACK;', 'END;', 'DROP SCHEMA public CASCADE;', '\\connect other', '\\! ls', 'BEGIN;'].join('\n');
    const rules = auditDumpForEscapes(bad).map((v) => v.rule);
    for (const r of ['COMMIT', 'ROLLBACK', 'END', 'DROP_SCHEMA', 'CONNECT', 'PSQL_SHELL', 'BEGIN']) {
      expect(rules).toContain(r);
    }
    expect(auditDumpForEscapes('\\restrict abc\n\\unrestrict abc')).toEqual([]);
  });

  it('4) 격리 스키마 치환 + BEGIN...ROLLBACK 드라이런 SQL 생성', () => {
    const counts = parseDumpRowCounts(SAMPLE_DUMP);
    expect(counts).toEqual({ accounts: 2, characters: 2, audit_log: 0 });

    const schema = newDryRunSchemaName();
    expect(DRYRUN_SCHEMA_RE.test(schema)).toBe(true);
    const tables = Object.keys(counts).sort();
    const sql = buildDryRunSql({ dumpText: SAMPLE_DUMP, tables, schema });

    expect(sql).toMatch(/^\\set ON_ERROR_STOP on\nBEGIN;/);
    expect(sql.trimEnd().endsWith('ROLLBACK;')).toBe(true);
    expect(sql).toContain(`CREATE SCHEMA ${schema};`);
    expect(sql).toContain(`CREATE TABLE ${schema}.accounts`);
    expect(sql).toContain(`REFERENCES ${schema}.accounts(id)`);
    expect(sql).toContain(`'${schema}.audit_log_id_seq'`);
    expect(sql).toContain(`COPY ${schema}.characters`);
    expect(sql).not.toMatch(/\bpublic\.(accounts|characters|audit_log)/);
    // 데이터 본문은 치환되지 않음
    expect(sql).toContain('COMMIT; player_saves DROP SCHEMA public');
    expect(sql).not.toMatch(/^COMMIT;?\s*$/m);
    expect(() => buildDryRunSql({ dumpText: 'x', tables: [], schema: 'public' })).toThrow(/INVALID_DRYRUN_SCHEMA/);

    const parsed = parseRowCountOutput('VALTRA_ROWCOUNT\taccounts\t2\nnoise\nVALTRA_ROWCOUNT\tcharacters\t2\nVALTRA_ROWCOUNT\taudit_log\t0');
    expect(compareRowCounts(counts, parsed).allMatch).toBe(true);
    expect(compareRowCounts(counts, { ...parsed, accounts: 3 }).allMatch).toBe(false);
  });

  it('5) 매니페스트 SHA-256 검증(게이트 1~2) 및 변조·누출 시 즉시 중단', () => {
    const d = tmpDir();
    const dump = path.join(d, 'valtra_t_1.sql');
    fs.writeFileSync(dump, SAMPLE_DUMP);
    const manifest = {
      dumpFile: 'valtra_t_1.sql',
      sha256: sha256Buffer(Buffer.from(SAMPLE_DUMP)),
      rowCounts: parseDumpRowCounts(SAMPLE_DUMP)
    };
    const mp = path.join(d, 'valtra_t_1.manifest.json');
    fs.writeFileSync(mp, JSON.stringify(manifest));
    fs.writeFileSync(path.join(d, 'latest.json'), JSON.stringify({ manifest: 'valtra_t_1.manifest.json' }));
    const quiet = { log: () => {}, err: () => {}, env: { VALTRA_BACKUP_DIR: d } };

    const ok = runVerifyRestore(['--manifest', mp, '--no-db'], quiet);
    expect([ok.gate1, ok.gate2, ok.gate3, ok.exitCode]).toEqual(['PASS', 'PASS', 'PENDING', 0]);
    // latest.json 기본 경로
    expect(runVerifyRestore(['--backup-dir', d, '--no-db'], quiet).gate1).toBe('PASS');

    fs.appendFileSync(dump, '-- tampered\n');
    const tampered = runVerifyRestore(['--manifest', mp, '--no-db'], quiet);
    expect(tampered.gate1).toBe('FAIL');
    expect(tampered.gate2).toBe('SKIP');
    expect(tampered.exitCode).toBe(1);

    const leakedText = `${SAMPLE_DUMP}\nCREATE TABLE public.cheer_messages (id int);\nCOMMIT;\n`;
    fs.writeFileSync(dump, leakedText);
    fs.writeFileSync(mp, JSON.stringify({ ...manifest, sha256: sha256Buffer(Buffer.from(leakedText)) }));
    const leak = runVerifyRestore(['--manifest', mp, '--no-db'], quiet);
    expect(leak.gate1).toBe('PASS');
    expect(leak.gate2).toBe('FAIL');
    expect(leak.exitCode).toBe(1);
    fs.rmSync(d, { recursive: true, force: true });
  });

  it('6) 환경 로딩·풀러 경고·pg 경로 탐색·Git 트리 내부 출력 거부', () => {
    const d = tmpDir();
    fs.writeFileSync(path.join(d, '.env'), 'DATABASE_URL=postgresql://u:pw@h:5432/postgres\n');
    fs.writeFileSync(path.join(d, '.env.local'), 'SUPABASE_DB_URL="postgresql://u:pw2@h:6543/postgres"\n');
    expect(loadDbUrl({ cwd: d, env: {} }).url).toContain(':6543');
    expect(loadDbUrl({ cwd: d, env: { SUPABASE_DB_URL: 'postgresql://e@h:5432/p' } }).source).toBe('env:SUPABASE_DB_URL');
    expect(detectPoolerWarning('postgresql://u:pw@h:6543/postgres')).toMatch(/:5432/);
    expect(detectPoolerWarning('postgresql://u:pw@h:5432/postgres')).toBeNull();
    expect(redactUrl('postgresql://u:secret@h:5432/p')).not.toContain('secret');

    const fake = { PG_BIN_DIR: '/x/bin', PATH: '' };
    const found = findPgBinary('pg_dump', { env: fake, platform: 'linux', exists: (p) => p === path.join('/x/bin', 'pg_dump') });
    expect(found).toBe(path.join('/x/bin', 'pg_dump'));
    expect(findPgBinary('psql', { env: { PATH: '' }, platform: 'linux', exists: () => false })).toBeNull();

    expect(isInsideGitTree(path.join(REPO_ROOT, 'backups'), { repoRoot: REPO_ROOT })).toBe(true);
    expect(isInsideGitTree(d)).toBe(false);
    fs.rmSync(d, { recursive: true, force: true });

    expect(parseBackupArgs(['--tag', 'post g3!', '--out-dir', 'x']).tag).toBe('post_g3_');
    const errs = [];
    const refused = runBackup(['--out-dir', path.join(REPO_ROOT, 'dumps')], { err: (m) => errs.push(m), log: () => {}, warn: () => {}, env: {} });
    expect(refused.exitCode).toBe(1);
    expect(errs.join('')).toContain('Git 작업 트리');
    expect(runBackup(['--list-tables'], { log: () => {}, env: {} }).tables).not.toContain('eosa_players');
  });
});
