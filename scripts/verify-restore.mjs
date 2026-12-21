#!/usr/bin/env node
/* ==========================================================================
   verify-restore.mjs - 백업 덤프 비파괴 복원 드라이런 검증기
   - 사용: node scripts/verify-restore.mjs [--manifest <경로>] [--backup-dir <경로>] [--no-db]
   - [게이트 1] 매니페스트 SHA-256 대조  [게이트 2] 타 앱/트랜잭션 탈출 정적 감사
   - [게이트 3] BEGIN ... ROLLBACK 내 일회용 스키마(_valtra_dryrun_*) 격리 복원 + 행 수 대조 + 잔류 검사
   - --no-db: 게이트 1~2만 수행 (DB 미접속 환경, 게이트 3 는 PENDING)
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  auditDumpForEscapes,
  buildDryRunSql,
  compareRowCounts,
  defaultBackupDir,
  detectPoolerWarning,
  findPgBinary,
  loadDbUrl,
  newDryRunSchemaName,
  parseRowCountOutput,
  scanDumpForLeaks,
  sha256File
} from './lib/dbops.mjs';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), '..');

export function parseVerifyArgs(argv) {
  const o = { manifest: null, backupDir: null, noDb: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--manifest') o.manifest = argv[++i] ? path.resolve(argv[i]) : null;
    else if (argv[i] === '--backup-dir') o.backupDir = argv[++i] ? path.resolve(argv[i]) : null;
    else if (argv[i] === '--no-db') o.noDb = true;
  }
  return o;
}

export function resolveManifestPath(opts, env = process.env) {
  if (opts.manifest) return opts.manifest;
  const dir = opts.backupDir || defaultBackupDir(env);
  const latest = path.join(dir, 'latest.json');
  if (!fs.existsSync(latest)) return null;
  const j = JSON.parse(fs.readFileSync(latest, 'utf8'));
  return path.join(dir, j.manifest);
}

export function runVerifyRestore(argv = process.argv.slice(2), io = {}) {
  const log = io.log || console.log;
  const err = io.err || console.error;
  const env = io.env || process.env;
  const opts = parseVerifyArgs(argv);
  const result = { gate1: 'SKIP', gate2: 'SKIP', gate3: 'SKIP', exitCode: 1 };

  const manifestPath = resolveManifestPath(opts, env);
  if (!manifestPath || !fs.existsSync(manifestPath)) {
    err('[RESTORE] 매니페스트를 찾을 수 없습니다 (--manifest 또는 latest.json 필요).');
    return result;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const dumpPath = path.join(path.dirname(manifestPath), manifest.dumpFile);
  result.manifestPath = manifestPath;
  if (!fs.existsSync(dumpPath)) {
    err(`[RESTORE] 덤프 파일 없음: ${dumpPath}`);
    return result;
  }

  // 게이트 1
  const actual = sha256File(dumpPath);
  if (actual !== manifest.sha256) {
    result.gate1 = 'FAIL';
    err(`[GATE1] FAIL SHA-256 불일치: manifest=${manifest.sha256} actual=${actual}`);
    return result;
  }
  result.gate1 = 'PASS';
  log(`[GATE1] PASS sha256=${actual}`);

  // 게이트 2
  const text = fs.readFileSync(dumpPath, 'utf8');
  const leaks = scanDumpForLeaks(text);
  const escapes = auditDumpForEscapes(text);
  if (leaks.length || escapes.length) {
    result.gate2 = 'FAIL';
    result.leaks = leaks;
    result.escapes = escapes;
    err(`[GATE2] FAIL 타 앱 참조 ${leaks.length}건, 트랜잭션 탈출 구문 ${escapes.length}건 ${JSON.stringify([...leaks, ...escapes].slice(0, 3))}`);
    return result;
  }
  result.gate2 = 'PASS';
  log('[GATE2] PASS 타 앱 보호 테이블 참조 0건 / 트랜잭션 탈출 구문 0건');

  if (opts.noDb) {
    result.gate3 = 'PENDING';
    result.exitCode = 0;
    log('[GATE3] PENDING (--no-db): 실제 DB 드라이런 미수행');
    return result;
  }

  // 게이트 3
  const { url } = loadDbUrl({ cwd: REPO_ROOT, env });
  const psql = findPgBinary('psql', { env });
  if (!url || !psql) {
    result.gate3 = 'FAIL';
    err(`[GATE3] FAIL DB URL(${url ? 'ok' : '없음'}) 또는 psql(${psql ? 'ok' : '없음'}) 미가용. DB 미접속 환경이면 --no-db 를 사용하세요.`);
    return result;
  }
  const warn = detectPoolerWarning(url);
  if (warn) log(`[GATE3][WARN] ${warn}`);

  const schema = newDryRunSchemaName();
  const tables = Object.keys(manifest.rowCounts || {}).sort();
  const sql = buildDryRunSql({ dumpText: text, tables, schema });
  const psqlArgs = [url, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'];
  const run = spawnSync(psql, psqlArgs, { input: sql, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (run.status !== 0) {
    result.gate3 = 'FAIL';
    err(`[GATE3] FAIL psql 실패(exit ${run.status}): ${String(run.stderr || '').trim().slice(0, 500)}`);
  } else {
    const restored = parseRowCountOutput(run.stdout);
    const cmp = compareRowCounts(manifest.rowCounts, restored);
    result.rowCompare = cmp.rows;
    const resid = spawnSync(
      psql,
      [url, '-X', '-q', '-At', '-c', `SELECT count(*) FROM pg_namespace WHERE nspname LIKE '\\_valtra\\_dryrun\\_%'`],
      { encoding: 'utf8' }
    );
    const residual = Number(String(resid.stdout || '').trim());
    result.residualSchemas = residual;
    result.gate3 = cmp.allMatch && residual === 0 ? 'PASS' : 'FAIL';
    log(`[GATE3] ${result.gate3} 스키마=${schema} 행수대조=${cmp.allMatch ? '일치' : '불일치'} 잔류 스키마=${residual}`);
    for (const r of cmp.rows) log(`  - ${r.table}: manifest=${r.expected} restored=${r.restored} ${r.match ? 'OK' : 'MISMATCH'}`);
  }
  result.exitCode = result.gate3 === 'PASS' ? 0 : 1;
  return result;
}

if (path.resolve(process.argv[1] || '') === SELF_PATH) {
  process.exit(runVerifyRestore().exitCode);
}
