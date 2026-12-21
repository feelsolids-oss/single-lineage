#!/usr/bin/env node
/* ==========================================================================
   backup-db.mjs - 발트라 연대기 전용 테이블 pg_dump 백업 (plain, 열거형 -t)
   - 사용: node scripts/backup-db.mjs [--tag <이름>] [--out-dir <경로>] [--list-tables]
   - 출력(기본 ~/.valtra-backups, VALTRA_BACKUP_DIR 로 변경): 덤프 .sql + .manifest.json + latest.json
   - 덤프/매니페스트는 Git 작업 트리 내부 저장 거부, 타 앱 보호 테이블 누출 시 파일 폐기 후 exit 1
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ALL_PROTECTED_TABLES,
  buildBackupTableSet,
  defaultBackupDir,
  detectPoolerWarning,
  findPgBinary,
  isInsideGitTree,
  loadDbUrl,
  parseDumpRowCounts,
  redactUrl,
  scanDumpForLeaks,
  sanitizeTag,
  sha256File,
  timestampCompact
} from './lib/dbops.mjs';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), '..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');

export function parseBackupArgs(argv) {
  const opts = { tag: 'manual', outDir: null, listTables: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--tag') opts.tag = sanitizeTag(argv[++i]);
    else if (a === '--out-dir') opts.outDir = argv[++i] ? path.resolve(argv[i]) : null;
    else if (a === '--list-tables') opts.listTables = true;
  }
  return opts;
}

function gitCommit() {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : 'unknown';
}

export function runBackup(argv = process.argv.slice(2), io = {}) {
  const log = io.log || console.log;
  const warn = io.warn || console.warn;
  const err = io.err || console.error;
  const env = io.env || process.env;
  const opts = parseBackupArgs(argv);
  const { tables, excludedProtected } = buildBackupTableSet(MIGRATIONS_DIR);

  if (opts.listTables) {
    log(`[BACKUP] 대상 테이블 ${tables.length}종: ${tables.join(', ')}`);
    log(`[BACKUP] 보호 8종 제외 확인: 보호 식별자 ${ALL_PROTECTED_TABLES.length}개(요구 8종 + 기존 0006 8종 합집합) 하드코딩 제외, 탐지 후 제외=${excludedProtected.length}건`);
    return { exitCode: 0, tables };
  }

  const outDir = opts.outDir || defaultBackupDir(env);
  if (isInsideGitTree(outDir, { repoRoot: REPO_ROOT })) {
    err(`[BACKUP] 거부: 출력 경로가 Git 작업 트리 내부입니다 (${outDir}). 홈 디렉터리 등 외부 경로를 사용하세요.`);
    return { exitCode: 1 };
  }

  const { url, source } = loadDbUrl({ cwd: REPO_ROOT, env });
  if (!url) {
    err('[BACKUP] SUPABASE_DB_URL 또는 DATABASE_URL 이 .env.local/.env/환경변수에 없습니다.');
    return { exitCode: 2 };
  }
  const poolerWarn = detectPoolerWarning(url);
  if (poolerWarn) warn(`[BACKUP][WARN] ${poolerWarn}`);

  const pgDump = findPgBinary('pg_dump', { env });
  const psql = findPgBinary('psql', { env });
  if (!pgDump) {
    err('[BACKUP] pg_dump 를 찾을 수 없습니다. PG_BIN_DIR 을 지정하거나 PostgreSQL 클라이언트를 설치하세요.');
    return { exitCode: 2 };
  }

  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const stamp = timestampCompact();
  const base = `valtra_${opts.tag}_${stamp}`;
  const dumpPath = path.join(outDir, `${base}.sql`);
  const partial = `${dumpPath}.partial`;

  log(`[BACKUP] 접속 대상(${source}): ${redactUrl(url)} | 테이블 ${tables.length}종 | pg_dump=${pgDump}`);
  const args = [
    '--dbname', url,
    '--format=plain',
    '--encoding=UTF8',
    '--no-owner',
    '--no-privileges',
    '--file', partial,
    ...tables.flatMap((t) => ['-t', `public.${t}`])
  ];
  const dump = spawnSync(pgDump, args, { encoding: 'utf8' });
  if (dump.status !== 0) {
    fs.rmSync(partial, { force: true });
    err(`[BACKUP] pg_dump 실패(exit ${dump.status}): ${String(dump.stderr || '').trim().slice(0, 500)}`);
    return { exitCode: 1 };
  }

  const text = fs.readFileSync(partial, 'utf8');
  const leaks = scanDumpForLeaks(text);
  if (leaks.length > 0) {
    fs.rmSync(partial, { force: true });
    err(`[BACKUP] 중단: 덤프에서 타 앱 보호 테이블 참조 ${leaks.length}건 감지 -> 파일 폐기 (${leaks.slice(0, 3).map((l) => `${l.table}@${l.line}`).join(', ')})`);
    return { exitCode: 1 };
  }

  fs.renameSync(partial, dumpPath);
  try { fs.chmodSync(dumpPath, 0o600); } catch (_) {}

  const rowCounts = parseDumpRowCounts(text);
  const dumpedTables = Object.keys(rowCounts).sort();
  const manifest = {
    manifestVersion: 1,
    createdAt: new Date().toISOString(),
    tag: opts.tag,
    commit: gitCommit(),
    dumpFile: path.basename(dumpPath),
    sha256: sha256File(dumpPath),
    bytes: fs.statSync(dumpPath).size,
    requestedTables: tables,
    tables: dumpedTables,
    rowCounts,
    protectedExcluded: ALL_PROTECTED_TABLES.length,
    protectedLeakCount: 0,
    pgDump: path.basename(pgDump),
    psqlAvailable: Boolean(psql),
    poolerWarning: Boolean(poolerWarn)
  };
  const manifestPath = path.join(outDir, `${base}.manifest.json`);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  fs.writeFileSync(
    path.join(outDir, 'latest.json'),
    `${JSON.stringify({ manifest: path.basename(manifestPath), dumpFile: manifest.dumpFile, createdAt: manifest.createdAt }, null, 2)}\n`,
    { mode: 0o600 }
  );

  log(`[BACKUP] 완료: ${dumpPath} (${manifest.bytes} bytes, sha256=${manifest.sha256})`);
  log(`[BACKUP] 매니페스트: ${manifestPath} | 덤프 테이블 ${dumpedTables.length}종 | 총 행 ${Object.values(rowCounts).reduce((a, b) => a + b, 0)}`);
  return { exitCode: 0, manifest, manifestPath, dumpPath };
}

if (path.resolve(process.argv[1] || '') === SELF_PATH) {
  process.exit(runBackup().exitCode);
}
