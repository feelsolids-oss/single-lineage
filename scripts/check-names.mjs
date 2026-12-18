#!/usr/bin/env node
/* ==========================================================================
   check-names.mjs - 발트라 연대기 금지어 정적 검사기 (순수 Node.js 내장 모듈)
   - 스캔 대상의 파일·디렉터리명 및 본문 전체를 금지어 정규식 배열과 대조
   - 위반 시 <파일:줄번호:매칭단어> 출력 후 exit 1, 0건 시 PASSED 출력 후 exit 0
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), '..');

const SCAN_ROOTS = ['index.html', 'css', 'js', 'src', 'data', 'docs', 'scripts'];
const TARGET_EXTENSIONS = new Set([
  '.html',
  '.css',
  '.js',
  '.mjs',
  '.json',
  '.md',
  '.sql',
  '.txt'
]);

export const FORBIDDEN_PATTERNS = [
  /리니지/i,
  /lineage/i,
  /아덴/i,
  /(?<![a-z])aden(?![a-z])/i,
  /아데나/i,
  /(?<![a-z])adena(?![a-z])/i,
  /혈맹/i,
  /(?<!무덤)군주/,
  /데스나이트/i,
  /death\s*knight/i,
  /진명황/i,
  /켄타우로스/i,
  /버그베어/i,
  /bugbear/i,
  /발라카스/i,
  /안타라스/i,
  /기란/i,
  /글루디오/i,
  /오렌(?!지)/i,
  /말하는\s*섬/i,
  /말하는\s*마을/i,
  /망자의\s*숲/i,
  /판도라/i,
  /(?<![a-z])pandora(?![a-z])/i,
  /싸울아비/i,
  /흑왕도/i,
  /포효의\s*이도류/i,
  /악마왕/i,
  /제로스/i,
  /무관의/i,
  /라우풀/i,
  /해골군주/i
];

function toPosixRelative(absPath) {
  return path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
}

export function findMatchesInLine(line) {
  const hits = [];
  for (const baseRegex of FORBIDDEN_PATTERNS) {
    const flags = baseRegex.flags.includes('g') ? baseRegex.flags : `${baseRegex.flags}g`;
    const globalRegex = new RegExp(baseRegex.source, flags);
    let m;
    while ((m = globalRegex.exec(line)) !== null) {
      hits.push(m[0]);
      if (m.index === globalRegex.lastIndex) {
        globalRegex.lastIndex += 1;
      }
    }
  }
  return hits;
}

export function scanContent(text, label = '<memory>') {
  const violations = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineHits = findMatchesInLine(lines[i]);
    for (const word of lineHits) {
      violations.push({ file: label, line: i + 1, word });
    }
  }
  return violations;
}

function walkEntry(absPath, collectedFiles, pathViolations) {
  const resolved = path.resolve(absPath);
  if (resolved === SELF_PATH || !fs.existsSync(resolved)) {
    return;
  }

  const relPath = toPosixRelative(resolved);
  const baseName = path.basename(resolved);
  for (const word of findMatchesInLine(baseName)) {
    pathViolations.push({ file: relPath, line: 0, word });
  }

  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    const entries = fs.readdirSync(resolved).sort();
    for (const entry of entries) {
      walkEntry(path.join(resolved, entry), collectedFiles, pathViolations);
    }
    return;
  }

  if (stat.isFile()) {
    const ext = path.extname(resolved).toLowerCase();
    if (TARGET_EXTENSIONS.has(ext)) {
      collectedFiles.push(resolved);
    }
  }
}

export function scanRepository() {
  const collectedFiles = [];
  const violations = [];

  for (const rootEntry of SCAN_ROOTS) {
    const targetPath = path.join(REPO_ROOT, rootEntry);
    if (!fs.existsSync(targetPath)) continue;
    walkEntry(targetPath, collectedFiles, violations);
  }

  for (const filePath of collectedFiles) {
    const relPath = toPosixRelative(filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    const fileViolations = scanContent(content, relPath);
    violations.push(...fileViolations);
  }

  return {
    scannedCount: collectedFiles.length,
    violations
  };
}

function runCli() {
  const args = process.argv.slice(2);
  const probeIdx = args.indexOf('--probe');
  if (probeIdx !== -1) {
    const sample = args[probeIdx + 1] ?? '';
    const probeHits = scanContent(sample, '<probe>');
    for (const v of probeHits) {
      console.log(`${v.file}:${v.line}:${v.word}`);
    }
    if (probeHits.length > 0) {
      console.log(`FAILED: ${probeHits.length} forbidden term(s) found across 1 file(s).`);
      process.exit(1);
    }
    console.log('PASSED: 0 forbidden terms found across 1 files.');
    process.exit(0);
  }

  const { scannedCount, violations } = scanRepository();
  if (violations.length > 0) {
    const affectedFiles = new Set();
    for (const v of violations) {
      affectedFiles.add(v.file);
      console.log(`${v.file}:${v.line}:${v.word}`);
    }
    console.log(
      `FAILED: ${violations.length} forbidden term(s) found across ${affectedFiles.size} file(s).`
    );
    process.exit(1);
  }

  console.log(`PASSED: 0 forbidden terms found across ${scannedCount} files.`);
}

if (path.resolve(process.argv[1] || '') === SELF_PATH) {
  runCli();
}
