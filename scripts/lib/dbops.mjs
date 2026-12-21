/* ==========================================================================
   dbops.mjs - 발트라 연대기 DB 백업·복원 리허설 공용 순수 로직 (외부 의존성 0건)
   - 테이블 집합 산출(발트라 16종 + 마이그레이션 탐지분 - 타 앱 보호 8종)
   - 덤프 정적 감사(타 앱 누출 / 트랜잭션 탈출), COPY 행 수 계수, SHA-256
   - 격리 스키마(_valtra_dryrun_*) 치환 + BEGIN...ROLLBACK 드라이런 SQL 생성
   ========================================================================== */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// 공유 프로젝트 타 앱 보호 테이블 8종 (요구 사양) + 기존 0006 헤더 기준 8종 (둘 다 절대 제외)
export const PROTECTED_TABLES = Object.freeze([
  'player_saves',
  'player_profiles',
  'score_submissions',
  'player_recovery_pins',
  'cheer_messages',
  'marble_rooms',
  'coffeebrew_rooms',
  'eosa_players'
]);

export const LEGACY_PROTECTED_TABLES = Object.freeze([
  'gowon_accounts',
  'gowon_rankings',
  'gowon_lounge_chats',
  'gowon_monthly_entries',
  'gowon_monthly_claims',
  'gowon_attendance_claims',
  'user_coupons',
  'eosa_players'
]);

export const ALL_PROTECTED_TABLES = Object.freeze(
  Array.from(new Set([...PROTECTED_TABLES, ...LEGACY_PROTECTED_TABLES]))
);

export const VALTRA_BASE_TABLES = Object.freeze([
  'accounts',
  'characters',
  'character_items',
  'sessions',
  'chat_logs',
  'notices',
  'guilds',
  'guild_members',
  'parties',
  'party_members',
  'trades',
  'trade_items',
  'mails',
  'mail_items',
  'alignments',
  'audit_log'
]);

export const DRYRUN_SCHEMA_PREFIX = '_valtra_dryrun_';
export const DRYRUN_SCHEMA_RE = /^_valtra_dryrun_[a-f0-9]{8,32}$/;

const IDENT_RE = /^[a-z_][a-z0-9_]*$/;

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256File(filePath) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

export function sanitizeTag(raw) {
  const t = String(raw ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48);
  return t || 'manual';
}

export function timestampCompact(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

// ---------------------------------------------------------------------------
// 테이블 집합
// ---------------------------------------------------------------------------
export function discoverMigrationTables(migrationsDir) {
  const found = new Set();
  if (!fs.existsSync(migrationsDir)) return [];
  const files = fs.readdirSync(migrationsDir).filter((f) => f.toLowerCase().endsWith('.sql')).sort();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8').replace(/--[^\n]*/g, '');
    const re = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi;
    let m;
    while ((m = re.exec(sql))) found.add(m[1].toLowerCase());
  }
  return Array.from(found);
}

export function buildBackupTableSet(migrationsDir) {
  const protectedSet = new Set(ALL_PROTECTED_TABLES);
  const union = new Set([...VALTRA_BASE_TABLES, ...discoverMigrationTables(migrationsDir)]);
  const tables = Array.from(union)
    .filter((t) => IDENT_RE.test(t) && !protectedSet.has(t))
    .sort();
  const excluded = Array.from(union).filter((t) => protectedSet.has(t));
  return { tables, excludedProtected: excluded };
}

// ---------------------------------------------------------------------------
// 환경 / 도구 탐색
// ---------------------------------------------------------------------------
export function parseEnvText(text) {
  const out = {};
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

export function loadDbUrl({ cwd = process.cwd(), env = process.env } = {}) {
  const keys = ['SUPABASE_DB_URL', 'DATABASE_URL'];
  const files = ['.env.local', '.env'].map((f) => path.join(cwd, f));
  const fileVars = {};
  for (const f of files.reverse()) {
    if (fs.existsSync(f)) Object.assign(fileVars, parseEnvText(fs.readFileSync(f, 'utf8')));
  }
  for (const k of keys) {
    const v = (env[k] || fileVars[k] || '').trim();
    if (v) return { url: v, source: env[k] ? `env:${k}` : `file:${k}` };
  }
  return { url: '', source: null };
}

export function redactUrl(url) {
  return String(url ?? '').replace(/(\/\/[^:/@\s]+:)[^@\s]*@/, '$1***@');
}

export function detectPoolerWarning(url) {
  try {
    const u = new URL(url);
    if (u.port === '6543') {
      return '트랜잭션 풀러(:6543) 감지: pg_dump/psql 은 세션 풀러(:5432) 또는 직접 접속(:5432) 사용을 권장합니다.';
    }
  } catch (_) {
    if (/:6543(\/|$)/.test(String(url))) return '트랜잭션 풀러(:6543) 감지: :5432 세션 풀러를 사용하세요.';
  }
  return null;
}

export function findPgBinary(name, { env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  const exe = platform === 'win32' ? `${name}.exe` : name;
  const candidates = [];
  if (env.PG_BIN_DIR) candidates.push(path.join(env.PG_BIN_DIR, exe));
  if (platform === 'win32') {
    const root = 'C:\\Program Files\\PostgreSQL';
    try {
      const vers = fs.existsSync(root) ? fs.readdirSync(root) : [];
      vers.sort((a, b) => Number(b) - Number(a)).forEach((v) => candidates.push(path.join(root, v, 'bin', exe)));
    } catch (_) {}
  } else {
    ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/opt/homebrew/opt/libpq/bin', '/usr/lib/postgresql'].forEach((d) =>
      candidates.push(path.join(d, exe))
    );
    try {
      const pgRoot = '/usr/lib/postgresql';
      if (fs.existsSync(pgRoot)) {
        fs.readdirSync(pgRoot).sort((a, b) => Number(b) - Number(a)).forEach((v) => candidates.push(path.join(pgRoot, v, 'bin', exe)));
      }
    } catch (_) {}
  }
  for (const c of candidates) if (exists(c)) return c;
  const sep = platform === 'win32' ? ';' : ':';
  for (const dir of String(env.PATH || env.Path || '').split(sep)) {
    if (dir && exists(path.join(dir, exe))) return path.join(dir, exe);
  }
  return null;
}

// ---------------------------------------------------------------------------
// 경로 안전성: 덤프는 Git 작업 트리 밖에만 저장
// ---------------------------------------------------------------------------
export function defaultBackupDir(env = process.env) {
  return env.VALTRA_BACKUP_DIR ? path.resolve(env.VALTRA_BACKUP_DIR) : path.join(os.homedir(), '.valtra-backups');
}

export function isInsideGitTree(targetDir, { repoRoot = null } = {}) {
  const resolved = path.resolve(targetDir);
  if (repoRoot) {
    const rel = path.relative(path.resolve(repoRoot), resolved);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
  }
  let cur = resolved;
  for (;;) {
    if (fs.existsSync(path.join(cur, '.git'))) return true;
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

// ---------------------------------------------------------------------------
// 덤프 분석
// ---------------------------------------------------------------------------
const COPY_START_RE = /^COPY\s+(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?\s*(?:\([^)]*\))?\s+FROM\s+stdin;?\s*$/i;

/** 구조(비데이터) 라인만 순회: COPY 데이터 블록 내부는 건너뛴다. */
export function* iterStructuralLines(text) {
  const lines = String(text).split(/\r?\n/);
  let inCopy = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (inCopy) {
      if (line === '\\.') inCopy = false;
      continue;
    }
    if (COPY_START_RE.test(line)) {
      inCopy = true;
      yield { lineNo: i + 1, line };
      continue;
    }
    yield { lineNo: i + 1, line };
  }
}

export function parseDumpRowCounts(text) {
  const counts = {};
  const lines = String(text).split(/\r?\n/);
  let cur = null;
  for (const line of lines) {
    if (cur) {
      if (line === '\\.') {
        cur = null;
      } else {
        counts[cur] += 1;
      }
      continue;
    }
    const m = line.match(COPY_START_RE);
    if (m) {
      cur = m[1].toLowerCase();
      counts[cur] = counts[cur] || 0;
    }
  }
  return counts;
}

function protectedRegex(name) {
  return new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`, 'i');
}

export function scanDumpForLeaks(text, protectedList = ALL_PROTECTED_TABLES) {
  const hits = [];
  const regs = protectedList.map((t) => [t, protectedRegex(t)]);
  for (const { lineNo, line } of iterStructuralLines(text)) {
    let scan = line;
    if (/^INSERT\s+INTO/i.test(line)) {
      const idx = line.search(/\sVALUES\s/i);
      if (idx >= 0) scan = line.slice(0, idx);
    }
    for (const [t, re] of regs) if (re.test(scan)) hits.push({ table: t, line: lineNo });
  }
  return hits;
}

const ESCAPE_RULES = [
  ['COMMIT', /^\s*COMMIT\b/i],
  ['ROLLBACK', /^\s*ROLLBACK\b/i],
  ['END', /^\s*END\s*;/i],
  ['ABORT', /^\s*ABORT\b/i],
  ['PREPARE_TRANSACTION', /^\s*PREPARE\s+TRANSACTION\b/i],
  ['BEGIN', /^\s*(BEGIN|START\s+TRANSACTION)\b/i],
  ['DROP_SCHEMA', /\bDROP\s+SCHEMA\b/i],
  ['DROP_DATABASE', /\bDROP\s+DATABASE\b/i],
  ['CREATE_DATABASE', /^\s*CREATE\s+DATABASE\b/i],
  ['CONNECT', /^\s*\\(connect|c)\b/i],
  ['PSQL_SHELL', /^\s*\\(?:!|(?:i|ir|o|out|copy|g|gexec|gset|setenv|cd|write|w)\b)/i],
  ['SET_SESSION_AUTH', /^\s*SET\s+SESSION\s+AUTHORIZATION\b/i],
  ['TRUNCATE', /^\s*TRUNCATE\b/i]
];

export function auditDumpForEscapes(text) {
  const violations = [];
  for (const { lineNo, line } of iterStructuralLines(text)) {
    if (/^\s*\\(restrict|unrestrict)\b/.test(line)) continue;
    for (const [rule, re] of ESCAPE_RULES) {
      if (re.test(line)) violations.push({ rule, line: lineNo, text: line.trim().slice(0, 120) });
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// 드라이런 SQL (격리 스키마 + BEGIN ... ROLLBACK)
// ---------------------------------------------------------------------------
export function newDryRunSchemaName() {
  return `${DRYRUN_SCHEMA_PREFIX}${crypto.randomBytes(6).toString('hex')}`;
}

export function rewriteDumpForSchema(text, tables, schema) {
  if (!DRYRUN_SCHEMA_RE.test(schema)) throw new Error(`INVALID_DRYRUN_SCHEMA: ${schema}`);
  const names = tables.filter((t) => IDENT_RE.test(t)).join('|');
  const tableRe = names ? new RegExp(`(?<![A-Za-z0-9_])public\\.(${names})(?![A-Za-z0-9_])`, 'g') : null;
  const seqRe = /(?<![A-Za-z0-9_])public\.([a-z_][a-z0-9_]*_seq)(?![A-Za-z0-9_])/g;
  const lines = String(text).split(/\r?\n/);
  const out = [];
  let inCopy = false;
  for (const line of lines) {
    if (inCopy) {
      if (line === '\\.') inCopy = false;
      out.push(line);
      continue;
    }
    let l = line;
    if (tableRe) l = l.replace(tableRe, `${schema}.$1`);
    l = l.replace(seqRe, `${schema}.$1`);
    if (COPY_START_RE.test(line)) inCopy = true;
    out.push(l);
  }
  return out.join('\n');
}

export function buildDryRunSql({ dumpText, tables, schema }) {
  if (!DRYRUN_SCHEMA_RE.test(schema)) throw new Error(`INVALID_DRYRUN_SCHEMA: ${schema}`);
  const restored = rewriteDumpForSchema(dumpText, tables, schema);
  const counts = tables
    .filter((t) => IDENT_RE.test(t))
    .map((t) => `SELECT 'VALTRA_ROWCOUNT' || E'\\t' || '${t}' || E'\\t' || count(*) FROM ${schema}.${t};`);
  return [
    '\\set ON_ERROR_STOP on',
    'BEGIN;',
    "SET LOCAL lock_timeout = '5s';",
    "SET LOCAL statement_timeout = '10min';",
    `CREATE SCHEMA ${schema};`,
    restored,
    ...counts,
    'ROLLBACK;',
    ''
  ].join('\n');
}

export function parseRowCountOutput(stdout) {
  const out = {};
  for (const line of String(stdout).split(/\r?\n/)) {
    const m = line.match(/^VALTRA_ROWCOUNT\t([a-z_][a-z0-9_]*)\t(\d+)$/);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

export function compareRowCounts(expected, actual) {
  const rows = [];
  const names = Array.from(new Set([...Object.keys(expected || {}), ...Object.keys(actual || {})])).sort();
  for (const t of names) {
    const e = expected?.[t];
    const a = actual?.[t];
    rows.push({ table: t, expected: e ?? null, restored: a ?? null, match: e !== undefined && e === a });
  }
  return { rows, allMatch: rows.length > 0 && rows.every((r) => r.match) };
}
