#!/usr/bin/env node
/* ==========================================================================
   verify-sql-settings.mjs - 발트라 연대기 SQL 설정 고정 및 2회 연속 실행 검증기
   - 외부 npm 의존성 0건 (순수 Node.js 내장 모듈만 사용)
   - 0001~0013+ 마이그레이션 정적 감사(멱등성 · SECURITY DEFINER search_path · 타 앱 8종 불가침 · 보안 경고 0건)
   - 인메모리 카탈로그 2회 연속 실행(Pass 1 -> Pass 2) 및 격리 psql 샌드박스(--psql-sandbox) 지원
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), '..');
const DEFAULT_MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');

// 공유 Supabase 프로젝트(GOWON) 내 타 앱 보호 테이블 8종 기준 목록
const CANONICAL_GOWON_PROTECTED_TABLES = Object.freeze([
  'gowon_accounts',
  'gowon_rankings',
  'gowon_lounge_chats',
  'gowon_monthly_entries',
  'gowon_monthly_claims',
  'gowon_attendance_claims',
  'user_coupons',
  'eosa_players'
]);

// 0001 코어 v2 정규화 테이블(16종) 외 마이그레이션 보조·확장 물리 테이블(3종)
// 인메모리 카탈로그 2회 실행 시뮬레이션에는 19종 모두 등록하되 코어 도메인 테이블 집계(16)와 구분
const AUXILIARY_VALTRA_TABLES = new Set([
  'legacy_key_map',
  'legendary_drop_claims',
  'guild_warehouse_items'
]);

const ALLOWED_SEARCH_PATHS = new Set([
  'public',
  'public, extensions',
  'public, pg_temp',
  'public, extensions, pg_temp'
]);

function normalizeIdentifier(raw) {
  if (!raw) return '';
  const cleaned = String(raw)
    .trim()
    .replace(/"/g, '')
    .toLowerCase();
  return cleaned.startsWith('public.') ? cleaned.slice('public.'.length) : cleaned;
}

function splitTopLevelCommas(text) {
  const parts = [];
  let cur = '';
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inSingle) {
      cur += ch;
      if (ch === "'") {
        if (text[i + 1] === "'") {
          cur += text[i + 1];
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      cur += ch;
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += text[i + 1];
          i += 1;
        } else {
          inDouble = false;
        }
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      cur += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      cur += ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      cur += ch;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      cur += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function stripCommentsAndStringsPreservingLines(rawSql) {
  const src = String(rawSql ?? '').replace(/\r\n/g, '\n');
  let out = '';
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (ch === '-' && src[i + 1] === '-') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === "'") {
      out += "''";
      i += 1;
      while (i < src.length) {
        if (src[i] === '\n') out += '\n';
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 1) 주석(-- 및 /* ... *\/)을 제거하되 원본 줄 번호(line)를 유지하고,
 *    달러 인용구($$ ... $$, $tag$ ... $tag$) 내부 세미콜론을 쪼개지 않는 SQL 문장 토크나이저
 */
export function tokenizeSqlStatements(sqlText) {
  const src = String(sqlText ?? '').replace(/\r\n/g, '\n');
  const statements = [];
  let i = 0;
  let line = 1;
  let current = '';
  let startLine = 0;

  while (i < src.length) {
    const ch = src[i];

    if (ch === '\n') {
      if (current.length > 0) current += '\n';
      line += 1;
      i += 1;
      continue;
    }

    // 한 줄 주석 (--)
    if (ch === '-' && src[i + 1] === '-') {
      while (i < src.length && src[i] !== '\n') {
        i += 1;
      }
      if (current.length > 0 && !/\s$/.test(current)) {
        current += ' ';
      }
      continue;
    }

    // 블록 주석 (/* ... */)
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') {
          if (current.length > 0) current += '\n';
          line += 1;
        }
        i += 1;
      }
      i = Math.min(src.length, i + 2);
      if (current.length > 0 && !/\s$/.test(current)) {
        current += ' ';
      }
      continue;
    }

    // 작은따옴표 문자열 리터럴 ('...')
    if (ch === "'") {
      if (!startLine) startLine = line;
      current += ch;
      i += 1;
      while (i < src.length) {
        const c = src[i];
        if (c === '\n') line += 1;
        current += c;
        if (c === "'") {
          if (src[i + 1] === "'") {
            current += src[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // 큰따옴표 식별자 ("...")
    if (ch === '"') {
      if (!startLine) startLine = line;
      current += ch;
      i += 1;
      while (i < src.length) {
        const c = src[i];
        if (c === '\n') line += 1;
        current += c;
        if (c === '"') {
          if (src[i + 1] === '"') {
            current += src[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // 달러 인용구 ($$ ... $$ 또는 $tag$ ... $tag$)
    if (ch === '$') {
      const tagMatch = src.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (tagMatch) {
        const tag = tagMatch[0];
        if (!startLine) startLine = line;
        current += tag;
        i += tag.length;
        const closeIdx = src.indexOf(tag, i);
        if (closeIdx === -1) {
          const rest = src.slice(i);
          line += (rest.match(/\n/g) || []).length;
          current += rest;
          i = src.length;
        } else {
          const inner = src.slice(i, closeIdx + tag.length);
          line += (inner.match(/\n/g) || []).length;
          current += inner;
          i = closeIdx + tag.length;
        }
        continue;
      }
    }

    // 최상위 문장 구분자 (;)
    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        statements.push({
          line: startLine || line,
          sql: trimmed
        });
      }
      current = '';
      startLine = 0;
      i += 1;
      continue;
    }

    if (!/\s/.test(ch) && !startLine) {
      startLine = line;
    }
    if (current.length > 0 || !/\s/.test(ch)) {
      current += ch;
    }
    i += 1;
  }

  const tail = current.trim();
  if (tail.length > 0) {
    statements.push({
      line: startLine || line,
      sql: tail
    });
  }

  return statements;
}

function readLeadingCommentHeader(sqlText) {
  const lines = String(sqlText ?? '').replace(/\r\n/g, '\n').split('\n');
  const headerLines = [];
  let inBlock = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!inBlock && trimmed === '') {
      if (headerLines.length === 0) continue;
      break;
    }
    if (inBlock) {
      headerLines.push(trimmed);
      if (trimmed.includes('*/')) inBlock = false;
      continue;
    }
    if (trimmed.startsWith('--')) {
      headerLines.push(trimmed);
      continue;
    }
    if (trimmed.startsWith('/*')) {
      headerLines.push(trimmed);
      if (!trimmed.includes('*/')) inBlock = true;
      continue;
    }
    break;
  }
  return headerLines.join('\n');
}

function inspect0006Header(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const targetDir = path.resolve(migrationsDir);
  if (!fs.existsSync(targetDir)) {
    return { hasHeader: false, tables: [], error: `Directory not found: ${targetDir}` };
  }

  const files = fs
    .readdirSync(targetDir)
    .filter((f) => /^0006.*\.sql$/i.test(f))
    .sort();

  if (files.length === 0) {
    return { hasHeader: false, tables: [], error: '0006*.sql migration file not found' };
  }

  const content = fs.readFileSync(path.join(targetDir, files[0]), 'utf8');
  const header = readLeadingCommentHeader(content);
  const hasUntouchableDirective =
    /GOWON/i.test(header) &&
    /(타\s*앱.*테이블|보호\s*테이블|protected\s*tables)/i.test(header) &&
    /(절대\s*건드리지\s*않음|불가침|수정\s*금지|untouchable|do\s*not\s*touch)/i.test(header);

  if (!hasUntouchableDirective) {
    return {
      hasHeader: false,
      tables: [],
      error: '0006*.sql missing GOWON untouchable shared-table header comment'
    };
  }

  // 주석 내 명시적 보호 테이블 목록(예: "보호 테이블(8종): tbl1, tbl2, ...")이 있으면 우선 파싱
  const explicitListMatch = header.match(
    /(?:타\s*앱\s*(?:보호\s*)?테이블|보호\s*테이블|protected\s*tables)[^:\n]*:\s*([^\n]+)/i
  );
  if (explicitListMatch) {
    const rawTokens = explicitListMatch[1]
      .replace(/^--/, '')
      .split(/[,/|\s]+/)
      .map((tok) => normalizeIdentifier(tok.replace(/[`'()[\]]/g, '')))
      .filter((tok) => /^[a-z][a-z0-9_]*$/.test(tok));
    const unique = Array.from(new Set(rawTokens));
    return {
      hasHeader: true,
      tables: unique,
      error: unique.length === 8 ? null : `Expected 8 protected tables in 0006 header, got ${unique.length}`
    };
  }

  // 0006 원본의 GOWON 타 앱 테이블 불가침 선언을 공유 프로젝트 보호 테이블 8종으로 해석
  return {
    hasHeader: true,
    tables: [...CANONICAL_GOWON_PROTECTED_TABLES],
    error: null
  };
}

/**
 * 2) 0006*.sql 상단 주석에서 공유 프로젝트(GOWON) 타 앱 보호 테이블 8종 추출
 */
export function extractProtectedTables(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const info = inspect0006Header(migrationsDir);
  if (!info.hasHeader || info.tables.length !== 8) {
    const err = new Error(
      info.error || `Expected exactly 8 protected tables from 0006*.sql, got ${info.tables.length}`
    );
    err.extractedTables = info.tables;
    err.hasUntouchableHeaderIn0006 = info.hasHeader;
    throw err;
  }
  return info.tables;
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildSearchableExecutableSql(statementSql) {
  // 달러 인용구 태그 자체는 공백으로 치환하고 내부 주석·문자열 리터럴만 줄 번호를 유지한 채 소거
  const unwrapped = String(statementSql).replace(/\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/g, '  ');
  return stripCommentsAndStringsPreservingLines(unwrapped);
}

function findProtectedTableViolationsInStmt(filename, stmt, protectedSet) {
  if (protectedSet.size === 0) return [];
  const violations = [];
  const clean = buildSearchableExecutableSql(stmt.sql);
  const tblAlternation = Array.from(protectedSet).map(escapeRegex).join('|');
  if (!tblAlternation) return [];

  const directPatterns = [
    new RegExp(`\\balter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:public\\.)?"?(${tblAlternation})"?\\b`, 'gi'),
    new RegExp(`\\bcreate\\s+policy\\s+[\\w"]+\\s+on\\s+(?:public\\.)?"?(${tblAlternation})"?\\b`, 'gi'),
    new RegExp(`\\bdrop\\s+policy\\s+(?:if\\s+exists\\s+)?[\\w"]+\\s+on\\s+(?:public\\.)?"?(${tblAlternation})"?\\b`, 'gi'),
    new RegExp(`\\bcreate\\s+trigger\\s+[\\w"]+\\s+[\\s\\S]*?\\bon\\s+(?:public\\.)?"?(${tblAlternation})"?\\b`, 'gi'),
    new RegExp(`\\bdrop\\s+trigger\\s+(?:if\\s+exists\\s+)?[\\w"]+\\s+on\\s+(?:public\\.)?"?(${tblAlternation})"?\\b`, 'gi'),
    new RegExp(`\\binsert\\s+into\\s+(?:public\\.)?"?(${tblAlternation})"?\\b`, 'gi'),
    new RegExp(`\\bupdate\\s+(?:only\\s+)?(?:public\\.)?"?(${tblAlternation})"?\\b`, 'gi'),
    new RegExp(`\\bdelete\\s+from\\s+(?:only\\s+)?(?:public\\.)?"?(${tblAlternation})"?\\b`, 'gi')
  ];

  const multiTablePatterns = [
    /\bdrop\s+table\s+(?:if\s+exists\s+)?([^;]+)/gi,
    /\btruncate\s+(?:table\s+)?([^;]+)/gi,
    /\brevoke\s+[\s\S]*?\bon\s+(?:table\s+)?([\s\S]*?)\bfrom\b/gi,
    /\bgrant\s+[\s\S]*?\bon\s+(?:table\s+)?([\s\S]*?)\bto\b/gi
  ];

  const seen = new Set();
  const recordHit = (offset, tableName) => {
    const relLine = (clean.slice(0, offset).match(/\n/g) || []).length;
    const hitLine = stmt.line + relLine;
    const normTbl = normalizeIdentifier(tableName);
    const firstLine = stmt.sql.split('\n')[0].trim().slice(0, 140);
    const dedupKey = `${hitLine}:${normTbl}`;
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey);
      violations.push({
        file: filename,
        line: hitLine,
        table: normTbl,
        statement: firstLine
      });
    }
  };

  for (const rx of directPatterns) {
    let m;
    while ((m = rx.exec(clean)) !== null) {
      recordHit(m.index, m[1]);
    }
  }

  for (const rx of multiTablePatterns) {
    let m;
    while ((m = rx.exec(clean)) !== null) {
      const targetChunk = m[1] || '';
      const tblRx = new RegExp(`(?:public\\.)?"?(${tblAlternation})"?\\b`, 'gi');
      let tm;
      while ((tm = tblRx.exec(targetChunk)) !== null) {
        recordHit(m.index + tm.index, tm[1]);
      }
    }
  }

  return violations;
}

function normalizeSearchPathValue(rawSp) {
  return String(rawSp ?? '')
    .split(',')
    .map((part) => part.trim().replace(/^['"]|['"]$/g, '').toLowerCase())
    .filter(Boolean)
    .join(', ');
}

function parseFunctionHeader(stmtSql) {
  const dollarIdx = stmtSql.search(/\bas\s+\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/i);
  const singleQuoteAsIdx = stmtSql.search(/\bas\s+'/i);
  let cutIdx = stmtSql.length;
  if (dollarIdx !== -1) cutIdx = Math.min(cutIdx, dollarIdx);
  if (singleQuoteAsIdx !== -1) cutIdx = Math.min(cutIdx, singleQuoteAsIdx);

  const header = stmtSql.slice(0, cutIdx).trim();
  const fnMatch = header.match(
    /^create\s+(or\s+replace\s+)?function\s+((?:public\.)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(([\s\S]*?)\)/i
  );
  if (!fnMatch) return null;

  const isOrReplace = Boolean(fnMatch[1]);
  const functionName = normalizeIdentifier(fnMatch[2]);
  const rawArgs = fnMatch[3].trim();
  const isSecurityDefiner = /\bsecurity\s+definer\b/i.test(header);

  const spMatch = header.match(
    /\bset\s+search_path\s*(?:=|to)\s*([^\n;]+?)(?=\s+(?:as|language|security|stable|immutable|volatile|strict|called|returns|cost|rows|parallel|set)\b|\n|$)/i
  );
  const normalizedSearchPath = spMatch ? normalizeSearchPathValue(spMatch[1]) : null;

  // 파라미터 기본값/이름 제거 후 타입 시그니처 정규화
  const argTypes = rawArgs
    ? splitTopLevelCommas(rawArgs)
        .map((arg) => {
          const withoutDefault = arg.split(/\bdefault\b|=/i)[0].trim();
          const tokens = withoutDefault
            .replace(/^(?:in|out|inout|variadic)\s+/i, '')
            .trim()
            .split(/\s+/);
          const rawType = tokens.length >= 2 ? tokens.slice(1).join(' ') : tokens[0] || '';
          return rawType.toLowerCase().replace(/^int$/, 'integer');
        })
        .join(', ')
    : '';

  return {
    isOrReplace,
    functionName,
    argTypes,
    signatureKey: `${functionName}(${argTypes})`,
    isSecurityDefiner,
    searchPath: normalizedSearchPath
  };
}

function isDoBlockGuarded(stmtSql) {
  const clean = buildSearchableExecutableSql(stmtSql);
  const hasDdlInside =
    /\b(?:create\s+(?:table|unique\s+index|index|policy|trigger|extension|function|view)|alter\s+table)\b/i.test(
      clean
    );
  if (!hasDdlInside) return true;

  return (
    /\bif\s+(?:not\s+)?exists\b/i.test(clean) ||
    /\bexception\s+when\s+(?:duplicate_object|duplicate_table|duplicate_column|undefined_object|others)\b/i.test(
      clean
    )
  );
}

/**
 * 3) 단일 마이그레이션 SQL 정적 감사:
 *    - 비멱등 DDL (nonIdempotentDdl)
 *    - SECURITY DEFINER 함수의 search_path 누락/비허용 경로 (missingSearchPath)
 *    - 공유 프로젝트 보호 테이블 8종 침범 (protectedViolations)
 */
function findSecurityWarningsInStmt(filename, stmt) {
  const clean = buildSearchableExecutableSql(stmt.sql);
  const firstLine = stmt.sql.split('\n')[0].trim().slice(0, 140);
  const warnings = [];

  const rules = [
    {
      code: 'WILDCARD_SCHEMA_GRANT_OR_REVOKE',
      rx: /\b(?:grant|revoke)\b[\s\S]*?\bon\s+all\s+(?:tables|functions|sequences)\s+in\s+schema\s+public\b/i
    },
    {
      code: 'DROP_PUBLIC_SCHEMA',
      rx: /\bdrop\s+schema\s+(?:if\s+exists\s+)?public\b/i
    },
    {
      code: 'DISABLE_ROW_LEVEL_SECURITY',
      rx: /\balter\s+table\b[\s\S]*?\bdisable\s+row\s+level\s+security\b/i
    },
    {
      code: 'GRANT_EXECUTE_TO_PUBLIC',
      rx: /\bgrant\s+execute\s+on\s+function\b[\s\S]*?\bto\s+public\b/i
    }
  ];

  for (const r of rules) {
    const m = r.rx.exec(clean);
    if (m) {
      const relLine = (clean.slice(0, m.index).match(/\n/g) || []).length;
      warnings.push({
        file: filename,
        line: stmt.line + relLine,
        rule: r.code,
        statement: firstLine
      });
    }
  }

  // PostgreSQL FUNC_MAX_ARGS(100개) 초과 가변 인자 호출(jsonb_build_object 등) 정적 검출
  const variadicRx = /\b(jsonb?_build_(?:object|array))\s*\(/gi;
  let vm;
  while ((vm = variadicRx.exec(clean)) !== null) {
    const fnName = vm[1];
    const openIdx = vm.index + vm[0].length - 1;
    let depth = 1;
    let closeIdx = -1;
    for (let k = openIdx + 1; k < clean.length; k += 1) {
      if (clean[k] === '(') depth += 1;
      else if (clean[k] === ')') {
        depth -= 1;
        if (depth === 0) {
          closeIdx = k;
          break;
        }
      }
    }
    if (closeIdx > openIdx) {
      const inner = clean.slice(openIdx + 1, closeIdx);
      const topArgs = splitTopLevelCommas(inner);
      if (topArgs.length > 100) {
        const relLine = (clean.slice(0, vm.index).match(/\n/g) || []).length;
        warnings.push({
          file: filename,
          line: stmt.line + relLine,
          rule: 'PG_FUNC_MAX_ARGS_100_EXCEEDED',
          statement: `${fnName}(${topArgs.length} args > 100)`
        });
      }
    }
  }
  return warnings;
}

export function auditMigrationSql(filename, sqlText, protectedTables = []) {
  const statements = tokenizeSqlStatements(sqlText);
  const protectedSet = new Set((protectedTables || []).map((t) => normalizeIdentifier(t)).filter(Boolean));

  const nonIdempotentDdl = [];
  const missingSearchPath = [];
  const protectedViolations = [];
  const securityWarnings = [];
  const discoveredTables = new Set();
  const discoveredRpcs = new Set();

  const droppedPolicies = new Set();
  const droppedTriggers = new Set();
  const droppedConstraints = new Set();

  for (const stmt of statements) {
    const firstLine = stmt.sql.split('\n')[0].trim().slice(0, 140);
    const headBeforeDollar = stmt.sql.split(/\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)[0].trim();

    // 1) 타 앱 보호 테이블 침범 검사 및 보안 경고 검사 (최상위 + 함수 본문 + DO 블록 내부 전체)
    protectedViolations.push(...findProtectedTableViolationsInStmt(filename, stmt, protectedSet));
    securityWarnings.push(...findSecurityWarningsInStmt(filename, stmt));

    // 2) DO $$ ... $$ 블록 검사
    if (/^do\b/i.test(headBeforeDollar)) {
      if (!isDoBlockGuarded(stmt.sql)) {
        nonIdempotentDdl.push({
          file: filename,
          line: stmt.line,
          rule: 'DO_BLOCK_UNGUARDED_DDL',
          statement: firstLine
        });
      }
      continue;
    }

    // 선행 DROP ... IF EXISTS 추적
    let dropMatch;
    if (
      (dropMatch = headBeforeDollar.match(
        /^drop\s+policy\s+if\s+exists\s+([A-Za-z0-9_"]+)\s+on\s+((?:public\.)?[A-Za-z0-9_"]+)/i
      ))
    ) {
      const pKey = `${normalizeIdentifier(dropMatch[2])}::${normalizeIdentifier(dropMatch[1])}`;
      droppedPolicies.add(pKey);
      continue;
    }

    if (
      (dropMatch = headBeforeDollar.match(
        /^drop\s+trigger\s+if\s+exists\s+([A-Za-z0-9_"]+)\s+on\s+((?:public\.)?[A-Za-z0-9_"]+)/i
      ))
    ) {
      const tKey = `${normalizeIdentifier(dropMatch[2])}::${normalizeIdentifier(dropMatch[1])}`;
      droppedTriggers.add(tKey);
      continue;
    }

    // 3) CREATE EXTENSION -> IF NOT EXISTS 필수
    if (/^create\s+extension\b/i.test(headBeforeDollar)) {
      if (!/^create\s+extension\s+if\s+not\s+exists\b/i.test(headBeforeDollar)) {
        nonIdempotentDdl.push({
          file: filename,
          line: stmt.line,
          rule: 'CREATE_EXTENSION_WITHOUT_IF_NOT_EXISTS',
          statement: firstLine
        });
      }
      continue;
    }

    // 4) CREATE TABLE -> IF NOT EXISTS 필수
    if (/^create\s+table\b/i.test(headBeforeDollar)) {
      const tblMatch = headBeforeDollar.match(
        /^create\s+table\s+(if\s+not\s+exists\s+)?((?:public\.)?[A-Za-z0-9_"]+)/i
      );
      if (tblMatch) {
        const tblName = normalizeIdentifier(tblMatch[2]);
        if (tblName) discoveredTables.add(tblName);
        if (!tblMatch[1]) {
          nonIdempotentDdl.push({
            file: filename,
            line: stmt.line,
            rule: 'CREATE_TABLE_WITHOUT_IF_NOT_EXISTS',
            statement: firstLine
          });
        }
      }
      continue;
    }

    // 5) CREATE [UNIQUE] INDEX -> IF NOT EXISTS 필수
    if (/^create\s+(?:unique\s+)?index\b/i.test(headBeforeDollar)) {
      if (!/^create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?if\s+not\s+exists\b/i.test(headBeforeDollar)) {
        nonIdempotentDdl.push({
          file: filename,
          line: stmt.line,
          rule: 'CREATE_INDEX_WITHOUT_IF_NOT_EXISTS',
          statement: firstLine
        });
      }
      continue;
    }

    // 6) ALTER TABLE ... ADD COLUMN IF NOT EXISTS / DROP+ADD CONSTRAINT 검사
    if (/^alter\s+table\b/i.test(headBeforeDollar)) {
      const alterMatch = stmt.sql.match(
        /^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?((?:public\.)?[A-Za-z0-9_"]+)\s+([\s\S]+)$/i
      );
      if (alterMatch) {
        const tblName = normalizeIdentifier(alterMatch[1]);
        const actions = splitTopLevelCommas(alterMatch[2]);
        for (const action of actions) {
          const dropCon = action.match(/^drop\s+constraint\s+if\s+exists\s+([A-Za-z0-9_"]+)/i);
          if (dropCon) {
            droppedConstraints.add(`${tblName}::${normalizeIdentifier(dropCon[1])}`);
            continue;
          }
          if (/^add\s+column\b/i.test(action) && !/^add\s+column\s+if\s+not\s+exists\b/i.test(action)) {
            nonIdempotentDdl.push({
              file: filename,
              line: stmt.line,
              rule: 'ADD_COLUMN_WITHOUT_IF_NOT_EXISTS',
              statement: firstLine
            });
          }
          const addCon = action.match(/^add\s+constraint\s+([A-Za-z0-9_"]+)/i);
          if (addCon) {
            const cKey = `${tblName}::${normalizeIdentifier(addCon[1])}`;
            if (!droppedConstraints.has(cKey)) {
              nonIdempotentDdl.push({
                file: filename,
                line: stmt.line,
                rule: 'ADD_CONSTRAINT_WITHOUT_DROP_IF_EXISTS',
                statement: firstLine
              });
            } else {
              droppedConstraints.delete(cKey);
            }
          }
        }
      }
      continue;
    }

    // 7) CREATE [OR REPLACE] FUNCTION 및 SECURITY DEFINER search_path 검사
    if (/^create\s+(?:or\s+replace\s+)?function\b/i.test(headBeforeDollar)) {
      const fnInfo = parseFunctionHeader(stmt.sql);
      if (fnInfo) {
        if (fnInfo.functionName.startsWith('api_')) {
          discoveredRpcs.add(fnInfo.functionName);
        }
        if (!fnInfo.isOrReplace) {
          nonIdempotentDdl.push({
            file: filename,
            line: stmt.line,
            rule: 'CREATE_FUNCTION_WITHOUT_OR_REPLACE',
            statement: firstLine
          });
        }
        if (fnInfo.isSecurityDefiner) {
          if (!fnInfo.searchPath || !ALLOWED_SEARCH_PATHS.has(fnInfo.searchPath)) {
            missingSearchPath.push({
              file: filename,
              line: stmt.line,
              functionName: fnInfo.functionName
            });
          }
        }
      }
      continue;
    }

    // 8) CREATE [OR REPLACE] VIEW -> OR REPLACE 필수
    if (/^create\s+(?:or\s+replace\s+)?view\b/i.test(headBeforeDollar)) {
      if (!/^create\s+or\s+replace\s+view\b/i.test(headBeforeDollar)) {
        nonIdempotentDdl.push({
          file: filename,
          line: stmt.line,
          rule: 'CREATE_VIEW_WITHOUT_OR_REPLACE',
          statement: firstLine
        });
      }
      continue;
    }

    // 9) CREATE POLICY <p> ON <t> -> 동일 파일 내 선행 DROP POLICY IF EXISTS 필수
    if (/^create\s+policy\b/i.test(headBeforeDollar)) {
      const polMatch = headBeforeDollar.match(
        /^create\s+policy\s+([A-Za-z0-9_"]+)\s+on\s+((?:public\.)?[A-Za-z0-9_"]+)/i
      );
      const pKey = polMatch
        ? `${normalizeIdentifier(polMatch[2])}::${normalizeIdentifier(polMatch[1])}`
        : '';
      if (!pKey || !droppedPolicies.has(pKey)) {
        nonIdempotentDdl.push({
          file: filename,
          line: stmt.line,
          rule: 'CREATE_POLICY_WITHOUT_DROP_IF_EXISTS',
          statement: firstLine
        });
      } else {
        droppedPolicies.delete(pKey);
      }
      continue;
    }

    // 10) CREATE TRIGGER <tr> ... ON <t> -> 동일 파일 내 선행 DROP TRIGGER IF EXISTS 필수
    if (/^create\s+trigger\b/i.test(headBeforeDollar)) {
      const trgMatch = headBeforeDollar.match(
        /^create\s+trigger\s+([A-Za-z0-9_"]+)\s+[\s\S]*?\bon\s+((?:public\.)?[A-Za-z0-9_"]+)/i
      );
      const tKey = trgMatch
        ? `${normalizeIdentifier(trgMatch[2])}::${normalizeIdentifier(trgMatch[1])}`
        : '';
      if (!tKey || !droppedTriggers.has(tKey)) {
        nonIdempotentDdl.push({
          file: filename,
          line: stmt.line,
          rule: 'CREATE_TRIGGER_WITHOUT_DROP_IF_EXISTS',
          statement: firstLine
        });
      } else {
        droppedTriggers.delete(tKey);
      }
    }
  }

  return {
    file: filename,
    statementCount: statements.length,
    nonIdempotentDdl,
    missingSearchPath,
    protectedViolations,
    securityWarnings,
    tables: Array.from(discoveredTables),
    rpcs: Array.from(discoveredRpcs)
  };
}

function createEmptyCatalog() {
  return {
    extensions: new Set(),
    tables: new Map(),
    indexes: new Set(),
    policies: new Set(),
    triggers: new Set(),
    functions: new Map(),
    views: new Set()
  };
}

function parseCreateTableBody(tableSql) {
  const openIdx = tableSql.indexOf('(');
  const closeIdx = tableSql.lastIndexOf(')');
  const columns = new Set();
  const constraints = new Set();
  if (openIdx === -1 || closeIdx <= openIdx) {
    return { columns, constraints };
  }

  const entries = splitTopLevelCommas(tableSql.slice(openIdx + 1, closeIdx));
  for (const entry of entries) {
    const conMatch = entry.match(/^constraint\s+([A-Za-z0-9_"]+)/i);
    if (conMatch) {
      constraints.add(normalizeIdentifier(conMatch[1]));
      continue;
    }
    if (/^(?:primary\s+key|unique|check|foreign\s+key|exclude)\b/i.test(entry)) {
      continue;
    }
    const colMatch = entry.match(/^([A-Za-z_"][A-Za-z0-9_"]*)\s+/);
    if (colMatch) {
      columns.add(normalizeIdentifier(colMatch[1]));
    }
  }
  return { columns, constraints };
}

function applyMigrationPassToCatalog(catalog, filename, statements) {
  const errors = [];

  for (const stmt of statements) {
    const head = stmt.sql.split(/\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)[0].trim();

    if (/^do\b/i.test(head)) {
      if (!isDoBlockGuarded(stmt.sql)) {
        errors.push({ file: filename, line: stmt.line, error: 'Unguarded DDL inside DO block' });
      }
      continue;
    }

    if (/^create\s+extension\b/i.test(head)) {
      const m = head.match(/^create\s+extension\s+(if\s+not\s+exists\s+)?([A-Za-z0-9_"]+)/i);
      if (m) {
        const hasIne = Boolean(m[1]);
        const ext = normalizeIdentifier(m[2]);
        if (catalog.extensions.has(ext) && !hasIne) {
          errors.push({ file: filename, line: stmt.line, error: `Duplicate extension: ${ext}` });
        } else {
          catalog.extensions.add(ext);
        }
      }
      continue;
    }

    if (/^create\s+table\b/i.test(head)) {
      const m = head.match(/^create\s+table\s+(if\s+not\s+exists\s+)?((?:public\.)?[A-Za-z0-9_"]+)/i);
      if (m) {
        const hasIne = Boolean(m[1]);
        const tbl = normalizeIdentifier(m[2]);
        if (catalog.tables.has(tbl)) {
          if (!hasIne) {
            errors.push({ file: filename, line: stmt.line, error: `Duplicate table: ${tbl}` });
          }
        } else {
          catalog.tables.set(tbl, parseCreateTableBody(stmt.sql));
        }
      }
      continue;
    }

    if (/^drop\s+table\b/i.test(head)) {
      const m = head.match(/^drop\s+table\s+(if\s+exists\s+)?([^;]+)/i);
      if (m) {
        const hasIe = Boolean(m[1]);
        const targets = m[2]
          .replace(/\b(?:cascade|restrict)\b/gi, '')
          .split(',')
          .map((t) => normalizeIdentifier(t))
          .filter(Boolean);
        for (const tbl of targets) {
          if (!catalog.tables.has(tbl) && !hasIe) {
            errors.push({ file: filename, line: stmt.line, error: `Drop missing table: ${tbl}` });
          }
          catalog.tables.delete(tbl);
        }
      }
      continue;
    }

    if (/^create\s+(?:unique\s+)?index\b/i.test(head)) {
      const m = head.match(
        /^create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(if\s+not\s+exists\s+)?([A-Za-z0-9_"]+)/i
      );
      if (m) {
        const hasIne = Boolean(m[1]);
        const idx = normalizeIdentifier(m[2]);
        if (catalog.indexes.has(idx) && !hasIne) {
          errors.push({ file: filename, line: stmt.line, error: `Duplicate index: ${idx}` });
        } else {
          catalog.indexes.add(idx);
        }
      }
      continue;
    }

    if (/^drop\s+index\b/i.test(head)) {
      const m = head.match(/^drop\s+index\s+(?:concurrently\s+)?(if\s+exists\s+)?((?:public\.)?[A-Za-z0-9_"]+)/i);
      if (m) {
        const hasIe = Boolean(m[1]);
        const idx = normalizeIdentifier(m[2]);
        if (!catalog.indexes.has(idx) && !hasIe) {
          errors.push({ file: filename, line: stmt.line, error: `Drop missing index: ${idx}` });
        }
        catalog.indexes.delete(idx);
      }
      continue;
    }

    if (/^alter\s+table\b/i.test(head)) {
      const m = stmt.sql.match(
        /^alter\s+table\s+(if\s+exists\s+)?(?:only\s+)?((?:public\.)?[A-Za-z0-9_"]+)\s+([\s\S]+)$/i
      );
      if (m) {
        const hasTableIe = Boolean(m[1]);
        const tbl = normalizeIdentifier(m[2]);
        const tblObj = catalog.tables.get(tbl);
        if (!tblObj) {
          if (!hasTableIe) {
            errors.push({ file: filename, line: stmt.line, error: `Alter missing table: ${tbl}` });
          }
          continue;
        }
        const actions = splitTopLevelCommas(m[3]);
        for (const act of actions) {
          const addCol = act.match(/^add\s+column\s+(if\s+not\s+exists\s+)?([A-Za-z0-9_"]+)/i);
          if (addCol) {
            const hasIne = Boolean(addCol[1]);
            const col = normalizeIdentifier(addCol[2]);
            if (tblObj.columns.has(col) && !hasIne) {
              errors.push({ file: filename, line: stmt.line, error: `Duplicate column ${tbl}.${col}` });
            } else {
              tblObj.columns.add(col);
            }
            continue;
          }
          const dropCol = act.match(/^drop\s+column\s+(if\s+exists\s+)?([A-Za-z0-9_"]+)/i);
          if (dropCol) {
            const hasIe = Boolean(dropCol[1]);
            const col = normalizeIdentifier(dropCol[2]);
            if (!tblObj.columns.has(col) && !hasIe) {
              errors.push({ file: filename, line: stmt.line, error: `Drop missing column ${tbl}.${col}` });
            }
            tblObj.columns.delete(col);
            continue;
          }
          const dropCon = act.match(/^drop\s+constraint\s+(if\s+exists\s+)?([A-Za-z0-9_"]+)/i);
          if (dropCon) {
            const hasIe = Boolean(dropCon[1]);
            const con = normalizeIdentifier(dropCon[2]);
            if (!tblObj.constraints.has(con) && !hasIe) {
              errors.push({ file: filename, line: stmt.line, error: `Drop missing constraint ${tbl}.${con}` });
            }
            tblObj.constraints.delete(con);
            continue;
          }
          const addCon = act.match(/^add\s+constraint\s+([A-Za-z0-9_"]+)/i);
          if (addCon) {
            const con = normalizeIdentifier(addCon[1]);
            if (tblObj.constraints.has(con)) {
              errors.push({ file: filename, line: stmt.line, error: `Duplicate constraint ${tbl}.${con}` });
            } else {
              tblObj.constraints.add(con);
            }
          }
        }
      }
      continue;
    }

    if (/^create\s+(?:or\s+replace\s+)?function\b/i.test(head)) {
      const fnInfo = parseFunctionHeader(stmt.sql);
      if (fnInfo) {
        if (catalog.functions.has(fnInfo.signatureKey) && !fnInfo.isOrReplace) {
          errors.push({
            file: filename,
            line: stmt.line,
            error: `Duplicate function: ${fnInfo.signatureKey}`
          });
        } else {
          catalog.functions.set(fnInfo.signatureKey, fnInfo);
        }
      }
      continue;
    }

    if (/^create\s+(?:or\s+replace\s+)?view\b/i.test(head)) {
      const vm = head.match(/^create\s+(or\s+replace\s+)?view\s+((?:public\.)?[A-Za-z0-9_"]+)/i);
      if (vm) {
        const isOrReplace = Boolean(vm[1]);
        const vName = normalizeIdentifier(vm[2]);
        if (catalog.views.has(vName) && !isOrReplace) {
          errors.push({ file: filename, line: stmt.line, error: `Duplicate view: ${vName}` });
        } else {
          catalog.views.add(vName);
        }
      }
      continue;
    }

    if (/^drop\s+policy\b/i.test(head)) {
      const pm = head.match(/^drop\s+policy\s+(if\s+exists\s+)?([A-Za-z0-9_"]+)\s+on\s+((?:public\.)?[A-Za-z0-9_"]+)/i);
      if (pm) {
        const hasIe = Boolean(pm[1]);
        const key = `${normalizeIdentifier(pm[3])}::${normalizeIdentifier(pm[2])}`;
        if (!catalog.policies.has(key) && !hasIe) {
          errors.push({ file: filename, line: stmt.line, error: `Drop missing policy: ${key}` });
        }
        catalog.policies.delete(key);
      }
      continue;
    }

    if (/^create\s+policy\b/i.test(head)) {
      const pm = head.match(/^create\s+policy\s+([A-Za-z0-9_"]+)\s+on\s+((?:public\.)?[A-Za-z0-9_"]+)/i);
      if (pm) {
        const key = `${normalizeIdentifier(pm[2])}::${normalizeIdentifier(pm[1])}`;
        if (catalog.policies.has(key)) {
          errors.push({ file: filename, line: stmt.line, error: `Duplicate policy: ${key}` });
        } else {
          catalog.policies.add(key);
        }
      }
      continue;
    }

    if (/^drop\s+trigger\b/i.test(head)) {
      const tm = head.match(/^drop\s+trigger\s+(if\s+exists\s+)?([A-Za-z0-9_"]+)\s+on\s+((?:public\.)?[A-Za-z0-9_"]+)/i);
      if (tm) {
        const hasIe = Boolean(tm[1]);
        const key = `${normalizeIdentifier(tm[3])}::${normalizeIdentifier(tm[2])}`;
        if (!catalog.triggers.has(key) && !hasIe) {
          errors.push({ file: filename, line: stmt.line, error: `Drop missing trigger: ${key}` });
        }
        catalog.triggers.delete(key);
      }
      continue;
    }

    if (/^create\s+trigger\b/i.test(head)) {
      const tm = head.match(
        /^create\s+trigger\s+([A-Za-z0-9_"]+)\s+[\s\S]*?\bon\s+((?:public\.)?[A-Za-z0-9_"]+)/i
      );
      if (tm) {
        const key = `${normalizeIdentifier(tm[2])}::${normalizeIdentifier(tm[1])}`;
        if (catalog.triggers.has(key)) {
          errors.push({ file: filename, line: stmt.line, error: `Duplicate trigger: ${key}` });
        } else {
          catalog.triggers.add(key);
        }
      }
    }
  }

  return errors;
}

function loadConfiguredProdHosts(env = process.env) {
  const hosts = new Set();
  const refs = new Set();

  const registerUrl = (rawUrl) => {
    if (!rawUrl) return;
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      if (host) hosts.add(host);
      const sub = host.split('.')[0];
      if (sub && sub.length >= 12 && host.endsWith('.supabase.co')) {
        refs.add(sub);
      }
    } catch (_) {}
  };

  registerUrl(env?.SUPABASE_URL);

  const netConfigPath = path.join(REPO_ROOT, 'src', 'net', 'netConfig.js');
  if (fs.existsSync(netConfigPath)) {
    const src = fs.readFileSync(netConfigPath, 'utf8');
    const m = src.match(/SUPABASE_URL\s*=\s*['"]([^'"]+)['"]/);
    if (m) registerUrl(m[1]);
  }

  return { hosts, refs };
}

function isProductionDatabaseTarget(testDbUrl, env = process.env) {
  if (!testDbUrl) return false;
  const { hosts, refs } = loadConfiguredProdHosts(env);
  let targetHost = '';
  let targetUser = '';
  try {
    const u = new URL(testDbUrl);
    targetHost = (u.hostname || '').toLowerCase();
    targetUser = decodeURIComponent(u.username || '').toLowerCase();
  } catch (_) {
    const raw = String(testDbUrl).toLowerCase();
    for (const h of hosts) {
      if (raw.includes(h)) return true;
    }
    for (const ref of refs) {
      if (raw.includes(ref)) return true;
    }
    return false;
  }

  if (hosts.has(targetHost)) return true;
  for (const h of hosts) {
    if (targetHost === `db.${h}` || targetHost.endsWith(`.${h}`)) return true;
  }
  for (const ref of refs) {
    if (targetHost.includes(ref) || targetUser.endsWith(`.${ref}`)) return true;
  }
  return false;
}

function runPsqlTwoPassSandbox(migrationPaths, testDbUrl) {
  const scriptLines = ['BEGIN;'];
  for (const mp of migrationPaths) {
    scriptLines.push(`\\i '${mp.replace(/\\/g, '/')}'`);
  }
  for (const mp of migrationPaths) {
    scriptLines.push(`\\i '${mp.replace(/\\/g, '/')}'`);
  }
  scriptLines.push('ROLLBACK;');

  const proc = spawnSync(
    'psql',
    [testDbUrl, '-v', 'ON_ERROR_STOP=1', '-X', '-q'],
    {
      input: scriptLines.join('\n'),
      encoding: 'utf8'
    }
  );

  if (proc.error) {
    return { ok: false, error: proc.error.message };
  }
  if (proc.status !== 0) {
    return { ok: false, error: (proc.stderr || proc.stdout || `psql exited ${proc.status}`).trim() };
  }
  return { ok: true, error: null };
}

/**
 * 4) 마이그레이션 디렉터리 전체 정적 감사 + 인메모리 카탈로그 2회 연속 실행 시뮬레이션
 */
export function simulateTwoPassExecution(migrationsDir = DEFAULT_MIGRATIONS_DIR, opts = {}) {
  const targetDir = path.resolve(migrationsDir);
  const env = opts?.env || process.env;

  if (opts?.psqlSandbox) {
    const testDbUrl = String(opts?.testDatabaseUrl ?? env?.TEST_DATABASE_URL ?? '').trim();
    if (isProductionDatabaseTarget(testDbUrl, env)) {
      const err = new Error('BLOCKED: --psql-sandbox must never target production SUPABASE_URL host.');
      err.exitCode = 2;
      throw err;
    }
  }

  const sqlFiles = fs.existsSync(targetDir)
    ? fs
        .readdirSync(targetDir)
        .filter((f) => f.toLowerCase().endsWith('.sql'))
        .sort()
    : [];

  const headerInfo = inspect0006Header(targetDir);
  const protectedTables = headerInfo.tables;

  const nonIdempotentDdl = [];
  const missingSearchPath = [];
  const protectedViolations = [];
  const securityWarnings = [];
  const parsedMigrations = [];

  for (const file of sqlFiles) {
    const fullPath = path.join(targetDir, file);
    const sqlText = fs.readFileSync(fullPath, 'utf8');
    const audit = auditMigrationSql(file, sqlText, protectedTables);
    nonIdempotentDdl.push(...audit.nonIdempotentDdl);
    missingSearchPath.push(...audit.missingSearchPath);
    protectedViolations.push(...audit.protectedViolations);
    securityWarnings.push(...audit.securityWarnings);
    parsedMigrations.push({
      file,
      fullPath,
      statements: tokenizeSqlStatements(sqlText)
    });
  }

  const catalog = createEmptyCatalog();
  const pass1ErrorDetails = [];
  const pass2ErrorDetails = [];

  for (const mig of parsedMigrations) {
    pass1ErrorDetails.push(...applyMigrationPassToCatalog(catalog, mig.file, mig.statements));
  }
  // 카탈로그를 비우지 않은 상태로 Pass 2 연속 실행
  for (const mig of parsedMigrations) {
    pass2ErrorDetails.push(...applyMigrationPassToCatalog(catalog, mig.file, mig.statements));
  }

  if (opts?.psqlSandbox) {
    const testDbUrl = String(opts?.testDatabaseUrl ?? env?.TEST_DATABASE_URL ?? '').trim();
    if (!testDbUrl) {
      pass1ErrorDetails.push({
        file: '<psql-sandbox>',
        line: 0,
        error: 'TEST_DATABASE_URL is required when --psql-sandbox is enabled'
      });
    } else {
      const psqlRes = runPsqlTwoPassSandbox(
        parsedMigrations.map((m) => m.fullPath),
        testDbUrl
      );
      if (!psqlRes.ok) {
        pass2ErrorDetails.push({
          file: '<psql-sandbox>',
          line: 0,
          error: psqlRes.error
        });
      }
    }
  }

  const allTables = Array.from(catalog.tables.keys()).sort();
  const coreTables = allTables.filter((t) => !AUXILIARY_VALTRA_TABLES.has(t));
  const uniqueRpcs = Array.from(
    new Set(
      Array.from(catalog.functions.values())
        .map((fn) => fn.functionName)
        .filter((name) => name.startsWith('api_'))
    )
  ).sort();

  const summary = {
    migrationCount: sqlFiles.length,
    tableCount: coreTables.length,
    rpcCount: uniqueRpcs.length,
    protectedTableCount: protectedTables.length,
    hasUntouchableHeaderIn0006: headerInfo.hasHeader,
    nonIdempotentDdlCount: nonIdempotentDdl.length,
    missingSearchPathCount: missingSearchPath.length,
    protectedViolationCount: protectedViolations.length,
    pass1Errors: pass1ErrorDetails.length,
    pass2Errors: pass2ErrorDetails.length
  };

  return {
    ...summary,
    securityWarningCount: securityWarnings.length,
    ok:
      summary.hasUntouchableHeaderIn0006 === true &&
      summary.protectedTableCount === 8 &&
      summary.nonIdempotentDdlCount === 0 &&
      summary.missingSearchPathCount === 0 &&
      summary.protectedViolationCount === 0 &&
      securityWarnings.length === 0 &&
      summary.pass1Errors === 0 &&
      summary.pass2Errors === 0,
    tables: coreTables,
    physicalTables: allTables,
    rpcs: uniqueRpcs,
    protectedTables,
    nonIdempotentDdl,
    missingSearchPath,
    protectedViolations,
    securityWarnings,
    pass1ErrorDetails,
    pass2ErrorDetails
  };
}

/**
 * 5) CLI 진입점: node scripts/verify-sql-settings.mjs [--check] [--json] [--psql-sandbox]
 */
export function runVerifySqlSettingsCli(argv = process.argv.slice(2), env = process.env) {
  const args = Array.isArray(argv) ? argv : [];
  const checkMode = args.includes('--check');
  const jsonMode = args.includes('--json');
  const psqlSandbox = args.includes('--psql-sandbox');
  const dirIdx = args.indexOf('--dir');
  const migrationsDir =
    dirIdx !== -1 && args[dirIdx + 1]
      ? path.resolve(args[dirIdx + 1])
      : DEFAULT_MIGRATIONS_DIR;

  if (psqlSandbox && isProductionDatabaseTarget(env?.TEST_DATABASE_URL, env)) {
    const msg =
      'BLOCKED (exit 2): TEST_DATABASE_URL matches production SUPABASE_URL host. Refusing --psql-sandbox.';
    console.error(msg);
    return { exitCode: 2, error: msg };
  }

  let result;
  try {
    result = simulateTwoPassExecution(migrationsDir, { psqlSandbox, env });
  } catch (err) {
    if (err?.exitCode === 2) {
      console.error(err.message);
      return { exitCode: 2, error: err.message };
    }
    console.error(err?.message || String(err));
    return { exitCode: 1, error: err?.message || String(err) };
  }

  const summary = {
    migrationCount: result.migrationCount,
    tableCount: result.tableCount,
    rpcCount: result.rpcCount,
    protectedTableCount: result.protectedTableCount,
    hasUntouchableHeaderIn0006: result.hasUntouchableHeaderIn0006,
    nonIdempotentDdlCount: result.nonIdempotentDdlCount,
    missingSearchPathCount: result.missingSearchPathCount,
    protectedViolationCount: result.protectedViolationCount,
    pass1Errors: result.pass1Errors,
    pass2Errors: result.pass2Errors
  };

  let passed = result.ok;
  if (checkMode || migrationsDir === DEFAULT_MIGRATIONS_DIR) {
    passed =
      passed &&
      summary.migrationCount >= 15 &&
      summary.tableCount === 16 &&
      summary.rpcCount === 61 &&
      summary.protectedTableCount === 8 &&
      result.securityWarningCount === 0;
  }

  if (jsonMode) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(
      `[SQL-SETTINGS] migrations=${summary.migrationCount} (0001~20261221+), tables=${summary.tableCount}, rpcs=${summary.rpcCount}, protected=${summary.protectedTableCount}, header0006=${summary.hasUntouchableHeaderIn0006}`
    );
    console.log(
      `[SQL-SETTINGS] nonIdempotent=${summary.nonIdempotentDdlCount}, missingSearchPath=${summary.missingSearchPathCount}, protectedViolations=${summary.protectedViolationCount}, securityWarnings=${result.securityWarningCount}, pass1Errors=${summary.pass1Errors}, pass2Errors=${summary.pass2Errors}`
    );
    for (const v of result.nonIdempotentDdl) {
      console.error(`  [NON-IDEMPOTENT] ${v.file}:${v.line} (${v.rule}) -> ${v.statement}`);
    }
    for (const v of result.missingSearchPath) {
      console.error(`  [MISSING-SEARCH-PATH] ${v.file}:${v.line} -> ${v.functionName}`);
    }
    for (const v of result.protectedViolations) {
      console.error(`  [PROTECTED-TABLE-VIOLATION] ${v.file}:${v.line} (${v.table}) -> ${v.statement}`);
    }
    for (const v of result.securityWarnings) {
      console.error(`  [SECURITY-WARNING] ${v.file}:${v.line} (${v.rule}) -> ${v.statement}`);
    }
    console.log(passed ? 'PASSED: SQL settings verification succeeded.' : 'FAILED: SQL settings verification failed.');
  }

  return {
    exitCode: passed ? 0 : 1,
    summary,
    result
  };
}

if (path.resolve(process.argv[1] || '') === SELF_PATH) {
  const { exitCode } = runVerifySqlSettingsCli(process.argv.slice(2), process.env);
  process.exit(exitCode);
}
