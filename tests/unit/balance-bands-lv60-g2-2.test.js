import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  DEFAULT_SEED,
  TARGET_BANDS,
  getTierPolicy,
  evaluateBalanceBands,
  runBalanceSimulation,
  runSimBalanceCli
} from '../../scripts/sim-balance.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SIM_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'sim-balance.mjs');

function withMutatedDataDir(mutatorFn, testFn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'valtra-sim-g2-2-'));
  try {
    for (const fileName of [
      'items.json',
      'classes.json',
      'drops.json',
      'monsters.json',
      'maps.json',
      'talents.json'
    ]) {
      const srcPath = path.join(REPO_ROOT, 'data', fileName);
      if (fs.existsSync(srcPath)) {
        fs.copyFileSync(srcPath, path.join(tmpDir, fileName));
      }
    }
    mutatorFn(tmpDir);
    return testFn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('[P-G2-2] Lv.60 밸런스 밴드 재설정 · 4클래스 엔드 구간 DPS/TTK 편차 · --check 차단 검증', () => {
  it('1) 고정 시드 결정론(runA === runB) 및 G1 고강화(+9~+18·별철 촉매) 봇 성장 루틴·전설 시그니처 무기 장착 검증', () => {
    const runA = runBalanceSimulation({ seed: DEFAULT_SEED });
    const runB = runBalanceSimulation({ seed: DEFAULT_SEED });
    expect(runA).toEqual(runB);

    // Lv.1~39 기존 티어(0~4) 동결 및 Lv.40~60 G1 질주 구간(+10~+30)·별철 촉매(useCatalyst) 단계 확장 확인
    expect(getTierPolicy(1)).toMatchObject({ tier: 0, weaponEnchant: 0, armorEnchant: 0, useCatalyst: false });
    expect(getTierPolicy(35)).toMatchObject({ tier: 4, weaponEnchant: 7, armorEnchant: 5, useCatalyst: false });
    expect(getTierPolicy(40)).toMatchObject({ tier: 5, weaponEnchant: 9, armorEnchant: 7, useCatalyst: true });
    expect(getTierPolicy(46)).toMatchObject({ tier: 6, weaponEnchant: 12, armorEnchant: 9, useCatalyst: true });
    expect(getTierPolicy(52)).toMatchObject({ tier: 7, weaponEnchant: 15, armorEnchant: 12, useCatalyst: true });
    expect(getTierPolicy(58)).toMatchObject({ tier: 8, weaponEnchant: 18, armorEnchant: 14, useCatalyst: true });

    const byClass = Object.fromEntries(runA.classReports.map((r) => [r.classId, r]));
    expect(byClass.knight.endgameWeaponId).toBe('sword_judgment');
    expect(byClass.elf.endgameWeaponId).toBe('bow_abyss');
    expect(byClass.wizard.endgameWeaponId).toBe('staff_ember');
    expect(byClass.dark.endgameWeaponId).toBe('dual_thunder');
    for (const r of runA.classReports) {
      expect(r.endgameWeaponEnchant).toBe(18);
      expect(r.endgameArmorEnchant).toBe(14);
    }
  });

  it('2) Lv.60 기준 4대 밸런스 밴드(페이싱·일반몹/보스 TTK·크로니아 소각률·전설 드롭) 전수 통과 검증', () => {
    const sim = runBalanceSimulation({ seed: DEFAULT_SEED });
    expect(sim.allPassed).toBe(true);

    for (const [key, band] of Object.entries(TARGET_BANDS)) {
      const check = sim.checks[key];
      expect(check, `Missing check for "${key}"`).toBeDefined();
      expect(check.status, `${key}=${check.value} outside [${band.min}, ${band.max}]`).toBe('PASS');
    }

    // Lv.41~50 쾌속 돌파 구간이 Lv.51~60 엔드 성장 구간보다 빠르게 주파되어야 함
    expect(sim.metrics.avgHoursLv41To50).toBeLessThan(sim.metrics.avgHoursLv51To60);

    // 4클래스 개별 Lv.60 크로니아 누적 소각률도 파산(>85%)이나 과잉 인플레이션(<45%) 없이 건전 범위 유지
    for (const r of sim.classReports) {
      expect(r.croniaBurnRateLv60).toBeGreaterThanOrEqual(0.45);
      expect(r.croniaBurnRateLv60).toBeLessThanOrEqual(0.82);
      expect(r.totalEarnedLv60).toBeGreaterThan(r.totalSpentLv60);
    }
  });

  it('3) 4클래스 엔드 구간(Lv.50, Lv.60) DPS·TTK 단조 성장 및 클래스 간 편차 한계치(<= 1.65x) 회귀 검증', () => {
    const sim = runBalanceSimulation({ seed: DEFAULT_SEED });

    for (const r of sim.classReports) {
      // Lv.50 -> Lv.60 성장 시 유효 사냥 DPS 상승 및 평균 일반몹 TTK 단축 확인 (원콤 < 3s 없음)
      expect(r.effectiveFieldDpsLv60).toBeGreaterThan(r.effectiveFieldDpsLv50);
      expect(r.avgFieldTtkLv51To60Sec).toBeLessThan(r.avgFieldTtkLv41To50Sec);
      expect(r.avgFieldTtkLv51To60Sec).toBeGreaterThanOrEqual(3.5);
      expect(r.avgFieldTtkLv41To50Sec).toBeLessThanOrEqual(13.0);

      // 보스 DPS도 Lv.50 -> Lv.60 단조 상승 확인
      const b50 = sim.bossSummary.perClassBossDpsLv50[r.classId];
      const b60 = sim.bossSummary.perClassBossDpsLv60[r.classId];
      expect(b60).toBeGreaterThan(b50);
    }

    // 클래스 간 Lv.60 성장 속도 편차(<= 1.38x) 및 엔드 구간(Lv.50, Lv.60) DPS/TTK 편차(<= 1.65x) 수렴 확인
    expect(sim.metrics.classPacingSpreadRatioLv60).toBeLessThanOrEqual(
      TARGET_BANDS.classPacingSpreadRatioLv60.max
    );
    expect(sim.metrics.endgameFieldTtkSpreadRatio).toBeLessThanOrEqual(
      TARGET_BANDS.endgameFieldTtkSpreadRatio.max
    );
    expect(sim.metrics.endgameDpsSpreadRatioLv50).toBeLessThanOrEqual(1.65);
    expect(sim.metrics.endgameDpsSpreadRatioLv60).toBeLessThanOrEqual(
      TARGET_BANDS.endgameDpsSpreadRatioLv60.max
    );

    const bossDps60Values = Object.values(sim.bossSummary.perClassBossDpsLv60);
    const bossDps60Spread = Math.max(...bossDps60Values) / Math.min(...bossDps60Values);
    expect(bossDps60Spread).toBeLessThanOrEqual(1.75);
  });

  it('4) --check 게이트 차단 검증: 4대 지표 또는 클래스 편차 중 1건이라도 밴드 이탈 시 OUT_OF_BAND 및 exit 1 반환', () => {
    const baseline = runBalanceSimulation({ seed: DEFAULT_SEED });
    expect(baseline.allPassed).toBe(true);

    // A. evaluateBalanceBands 단위 검증: 4대 지표 및 클래스 편차 각각의 하한/상한 이탈 시 즉시 실패
    const breachCases = [
      ['avgHoursLv41To50', TARGET_BANDS.avgHoursLv41To50.max + 5],
      ['avgHoursLv51To60', TARGET_BANDS.avgHoursLv51To60.min - 5],
      ['classPacingSpreadRatioLv60', TARGET_BANDS.classPacingSpreadRatioLv60.max + 0.12],
      ['avgFieldTtkLv51To60Sec', 1.2], // 원콤 붕괴
      ['endgameBoss4pTtkLv60Sec', TARGET_BANDS.endgameBoss4pTtkLv60Sec.max + 20], // 보스 정체
      ['endgameDpsSpreadRatioLv60', TARGET_BANDS.endgameDpsSpreadRatioLv60.max + 0.25], // 클래스 DPS 편차 초과
      ['avgCroniaBurnRateLv60', 0.94], // 과소각·파산 위험
      ['endgameLegendariesPerHour', 0.05] // 전설 공급 고갈
    ];

    for (const [metricKey, badVal] of breachCases) {
      const mutatedMetrics = { ...baseline.metrics, [metricKey]: badVal };
      const verdict = evaluateBalanceBands(mutatedMetrics, TARGET_BANDS);
      expect(verdict.allPassed, `Expected "${metricKey}"=${badVal} to fail`).toBe(false);
      expect(verdict.checks[metricKey].status).toBe('OUT_OF_BAND');
    }

    // B. 실제 데이터 변조 디렉터리 대상 CLI --check 실행 시 exitCode === 1 및 프로세스 종료 코드 1 실측
    withMutatedDataDir(
      (tmpDir) => {
        const dropsPath = path.join(tmpDir, 'drops.json');
        const dropsDoc = JSON.parse(fs.readFileSync(dropsPath, 'utf8'));
        // 보스 전설 드롭 확률을 극단적으로 낮춰 endgameLegendariesPerHour 밴드 이탈 유도
        for (const entry of dropsDoc.tables.drops_ember_tomb_lord) {
          if (!['cur', 'blessed_scroll', 'weapon_scroll', 'armor_scroll'].includes(entry.itemId)) {
            entry.chance = 0.001;
          }
        }
        fs.writeFileSync(dropsPath, JSON.stringify(dropsDoc, null, 2), 'utf8');
      },
      (tmpDir) => {
        const logs = [];
        const cliRes = runSimBalanceCli(['--check', '--dir', tmpDir], {
          log: (msg) => logs.push(msg)
        });
        expect(cliRes.exitCode).toBe(1);
        expect(cliRes.result.allPassed).toBe(false);
        expect(cliRes.result.checks.endgameLegendariesPerHour.status).toBe('OUT_OF_BAND');
        expect(logs.join('\n')).toContain('SIM_CHECK_FAILED');

        const proc = spawnSync(
          process.execPath,
          [SIM_SCRIPT_PATH, '--check', '--dir', tmpDir],
          { encoding: 'utf8' }
        );
        expect(proc.status).toBe(1);
        expect(proc.stdout).toContain('SIM_CHECK_FAILED');
      }
    );
  });
});
