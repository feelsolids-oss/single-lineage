import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  MAX_LEVEL,
  LEVEL_GROWTH_RULES,
  clampCharacterLevel,
  isMaxLevel,
  getLevelGrowthTier,
  calcExpNeeded,
  calcEffectiveStatGrowthUnits,
  calcClassBaseStatsAtLevel,
  getEarnedTalentPoints
} from '../../src/core/rules.js';
import {
  EXPECTED_MAX_LEVEL,
  validateLevelGrowthRules,
  validateClassesDoc,
  validateMonstersDoc
} from '../../src/data/schema.js';
import { DEFAULT_CONTENT_DOCS, loadAllContent } from '../../src/data/loader.js';
import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { buildRankingRowsModel } from '../../src/ui/uiController.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function createLevelTestHarness(classId = 'knight', level = 1, unequipped = false) {
  if (!SoundEngine.isMuted?.()) {
    SoundEngine.toggleMute?.();
  }
  const state = {
    canvas: null,
    ctx: null,
    keysHeld: {},
    net: {
      RealtimeClient: {
        on: () => () => {},
        connectRoom: async () => ({ ok: false }),
        disconnectRoom: async () => {},
        sendMove: () => false,
        sendFx: () => false,
        sendState: () => false,
        getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
      },
      PresenceManager: {
        attach: () => {},
        detach: () => {},
        updateState: () => {},
        onChange: () => () => {},
        getOnlineList: () => [],
        getOnlineCount: () => 1
      },
      ready: Promise.resolve()
    },
    callbacks: {
      onLog: () => {},
      onHudUpdate: () => {},
      onOpenModal: () => {},
      onInventoryChanged: () => {}
    }
  };
  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: (msg, cat = 'info') => state.callbacks.onLog(msg, cat)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  Object.assign(actions, createLoopDomain(ctx));

  const player = GameData.createNewCharacter('성장시험자', classId);
  if (unequipped) {
    player.equipment = { weapon: null, helm: null, armor: null, sub: null };
  }
  player.level = level;
  player.exp = 0;
  state.player = player;
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;
  player.mp = state.derivedStats.maxMp;
  entities.enterMap('whisper_isle', 14.0, 14.0, true);
  state.monsters = [];
  state.respawnQueue = [];

  return { state, combat, player };
}

describe('[P-G2-1] 레벨 캡 Lv.60 확장 및 3구간 경험치·스탯 곡선 데이터화 검증', () => {
  it('1) MAX_LEVEL(60) 단일 진실 공급원(SSOT) 통합 및 레벨 클램프·만렙 판정 정합성 검증', () => {
    expect(MAX_LEVEL).toBe(60);
    expect(EXPECTED_MAX_LEVEL).toBe(60);
    expect(GameData.MAX_LEVEL).toBe(60);
    expect(GameData.RULES.MAX_LEVEL).toBe(60);
    expect(LEVEL_GROWTH_RULES.maxLevel).toBe(60);
    expect(DEFAULT_CONTENT_DOCS.classes.levelGrowthRules.maxLevel).toBe(60);

    const loaded = loadAllContent();
    expect(loaded.LEVEL_GROWTH_RULES.maxLevel).toBe(60);
    expect(loaded.LEVEL_GROWTH_RULES.tiers).toHaveLength(3);

    expect(clampCharacterLevel(0)).toBe(1);
    expect(clampCharacterLevel(1)).toBe(1);
    expect(clampCharacterLevel(40)).toBe(40);
    expect(clampCharacterLevel(60)).toBe(60);
    expect(clampCharacterLevel(61)).toBe(60);
    expect(clampCharacterLevel(999)).toBe(60);

    expect(isMaxLevel(39)).toBe(false);
    expect(isMaxLevel(40)).toBe(false);
    expect(isMaxLevel(41)).toBe(false);
    expect(isMaxLevel(50)).toBe(false);
    expect(isMaxLevel(59)).toBe(false);
    expect(isMaxLevel(60)).toBe(true);
    expect(isMaxLevel(61)).toBe(true);

    // 특성 포인트 상한(15pt)은 Lv.32~60 전 구간에서 15로 고정 유지
    expect(getEarnedTalentPoints(40)).toBe(15);
    expect(getEarnedTalentPoints(50)).toBe(15);
    expect(getEarnedTalentPoints(60)).toBe(15);
  });

  it('2) 구간 1(Lv.1~19 동결 · Lv.20~40 slope 0.18) 및 구간 2(Lv.41~50 +4%) · 구간 3(Lv.51~60 +9%) 요구 경험치 정밀 검증', () => {
    // 구간 1(Lv.1~40): Lv.1~19 동결 + Lv.20~40 lateSlope 0.18 확인
    for (let lv = 1; lv <= 40; lv += 1) {
      const legacyMult = lv >= 20 ? 1 + (lv - 19) * 0.18 : 1;
      const expectedLegacy = Math.floor(110 * Math.pow(lv, 2.35) * legacyMult);
      expect(calcExpNeeded(lv)).toBe(expectedLegacy);
      expect(GameData.getExpNeeded(lv)).toBe(expectedLegacy);
      expect(getLevelGrowthTier(lv).statGrowthMult).toBe(1.0);
    }

    const expected40 = Math.floor(110 * Math.pow(40, 2.35) * (1 + 21 * 0.18));
    expect(calcExpNeeded(40)).toBe(expected40);

    // 구간 2(Lv.41~50): Lv.40 기준점 대비 레벨당 +4% 복리
    const expected50 = Math.floor(expected40 * Math.pow(1.04, 10));
    expect(calcExpNeeded(41)).toBe(Math.floor(expected40 * 1.04));
    expect(calcExpNeeded(50)).toBe(expected50);
    for (let lv = 41; lv <= 50; lv += 1) {
      expect(calcExpNeeded(lv)).toBe(Math.floor(expected40 * Math.pow(1.04, lv - 40)));
      expect(getLevelGrowthTier(lv).statGrowthMult).toBe(1.6);
    }

    // 구간 3(Lv.51~60): Lv.50 기준점 대비 레벨당 +9% 복리
    expect(calcExpNeeded(51)).toBe(Math.floor(expected50 * 1.09));
    expect(calcExpNeeded(59)).toBe(Math.floor(expected50 * Math.pow(1.09, 9)));
    expect(calcExpNeeded(60)).toBe(Math.floor(expected50 * Math.pow(1.09, 10)));
    for (let lv = 51; lv <= 60; lv += 1) {
      expect(calcExpNeeded(lv)).toBe(Math.floor(expected50 * Math.pow(1.09, lv - 50)));
      expect(getLevelGrowthTier(lv).statGrowthMult).toBe(1.4);
    }
  });

  it('3) 구간 경계 전이(39->40, 40->41, 50->51, 59->60) 및 Lv.60 만렙 EXP=0 클램핑 검증', () => {
    const h = createLevelTestHarness('knight', 39, false);
    const { player, combat } = h;

    // 39 -> 40 전이 (이제 만렙이 아니므로 잔여 EXP 보존)
    player.level = 39;
    player.exp = calcExpNeeded(39) - 5; // 1,326,830
    combat.grantExp(15, '화염사냥꾼');
    expect(player.level).toBe(40);
    expect(player.exp).toBe(10);
    expect(player.expPct).toBeLessThan(100);

    // 40 -> 41 전이 (구간 1 -> 구간 2 진입)
    player.exp = calcExpNeeded(40) - 8; // 1,446,570
    combat.grantExp(28, '화염사냥꾼');
    expect(player.level).toBe(41);
    expect(player.exp).toBe(20);

    // 50 -> 51 전이 (구간 2 -> 구간 3 진입)
    player.level = 50;
    player.exp = calcExpNeeded(50) - 22; // 1,597,900
    combat.grantExp(52, '심연수호병');
    expect(player.level).toBe(51);
    expect(player.exp).toBe(30);

    // 59 -> 60 전이 (만렙 도달 시 잔여 EXP=0 및 expPct=100 고정)
    player.level = 59;
    player.exp = calcExpNeeded(59) - 14; // 2,937,700
    combat.grantExp(50000, '잿불왕 무덤군주');
    expect(player.level).toBe(60);
    expect(player.exp).toBe(0);
    expect(player.expPct).toBe(100);

    // Lv.60 상태에서 추가 대량 경험치 획득 시 레벨 61 전이 및 오버플로우 차단
    combat.grantExp(9999999, '잿불왕 무덤군주');
    expect(player.level).toBe(60);
    expect(player.exp).toBe(0);
    expect(player.expPct).toBe(100);

    // StorageService 저장 패치에서도 Lv.60 도달 및 초과 입력 시 level=60, exp=0 클램핑 보장
    const patch60 = StorageService.buildProgressPatch({
      ...player,
      level: 60,
      exp: 777777
    });
    expect(patch60.level).toBe(60);
    expect(patch60.exp).toBe(0);

    const patchOver = StorageService.buildProgressPatch({
      ...player,
      level: 85,
      exp: 123456
    });
    expect(patchOver.level).toBe(60);
    expect(patchOver.exp).toBe(0);
  });

  it('4) 4클래스(knight, elf, wizard, dark) 구간별 스탯 배율(1.0x / 1.6x / 1.4x) 및 HP·MP 산출 일관성 검증', () => {
    expect(calcEffectiveStatGrowthUnits(1)).toBeCloseTo(0, 6);
    expect(calcEffectiveStatGrowthUnits(40)).toBeCloseTo(39.0, 6);
    expect(calcEffectiveStatGrowthUnits(41)).toBeCloseTo(40.6, 6);
    expect(calcEffectiveStatGrowthUnits(50)).toBeCloseTo(55.0, 6);
    expect(calcEffectiveStatGrowthUnits(51)).toBeCloseTo(56.4, 6);
    expect(calcEffectiveStatGrowthUnits(60)).toBeCloseTo(69.0, 6);

    const expectedTable = {
      knight: {
        40: { maxHp: 1410, maxMp: 233, atk: 142, def: 49 },
        41: { maxHp: 1458, maxMp: 241, atk: 147, def: 51 },
        50: { maxHp: 1890, maxMp: 313, atk: 194, def: 67 },
        51: { maxHp: 1932, maxMp: 320, atk: 198, def: 69 },
        60: { maxHp: 2310, maxMp: 383, atk: 238, def: 82 }
      },
      elf: {
        40: { maxHp: 958, maxMp: 419, atk: 124, def: 35 },
        41: { maxHp: 990, maxMp: 433, atk: 128, def: 36 },
        50: { maxHp: 1278, maxMp: 563, atk: 169, def: 48 },
        51: { maxHp: 1306, maxMp: 575, atk: 172, def: 49 },
        60: { maxHp: 1558, maxMp: 689, atk: 208, def: 59 }
      },
      wizard: {
        40: { maxHp: 780, maxMp: 788, atk: 156, def: 28 },
        41: { maxHp: 805, maxMp: 815, atk: 162, def: 29 },
        50: { maxHp: 1036, maxMp: 1060, atk: 212, def: 38 },
        51: { maxHp: 1058, maxMp: 1083, atk: 217, def: 39 },
        60: { maxHp: 1260, maxMp: 1298, atk: 261, def: 47 }
      },
      dark: {
        40: { maxHp: 1091, maxMp: 327, atk: 136, def: 38 },
        41: { maxHp: 1127, maxMp: 338, atk: 141, def: 39 },
        50: { maxHp: 1459, maxMp: 439, atk: 186, def: 51 },
        51: { maxHp: 1491, maxMp: 448, atk: 190, def: 52 },
        60: { maxHp: 1781, maxMp: 537, atk: 229, def: 63 }
      }
    };

    for (const classId of ['knight', 'elf', 'wizard', 'dark']) {
      const cls = GameData.CLASSES[classId];
      expect(cls).toBeDefined();

      // Lv.1~40 구간 기본 스탯 동결 검증
      for (let lv = 1; lv <= 40; lv += 1) {
        const st = calcClassBaseStatsAtLevel(cls, lv);
        expect(st.maxHp).toBe(Math.floor(cls.baseHp + (lv - 1) * cls.growth.hpPerLevel));
        expect(st.maxMp).toBe(Math.floor(cls.baseMp + (lv - 1) * cls.growth.mpPerLevel));
        expect(st.atk).toBe(Math.floor(cls.baseAtk + (lv - 1) * cls.growth.atkPerLevel));
        expect(st.def).toBe(Math.floor(cls.baseDef + (lv - 1) * cls.growth.defPerLevel));
      }

      // 대표 레벨(40, 41, 50, 51, 60)에서 calcClassBaseStatsAtLevel · GameData.calcPlayerStats · combat.recalcStats 3자 일치 검증
      for (const [lvStr, expStats] of Object.entries(expectedTable[classId])) {
        const lv = Number(lvStr);
        const baseCalc = calcClassBaseStatsAtLevel(cls, lv);
        expect(baseCalc).toMatchObject(expStats);

        const h = createLevelTestHarness(classId, lv, true);
        expect(h.state.derivedStats.maxHp).toBe(expStats.maxHp);
        expect(h.state.derivedStats.maxMp).toBe(expStats.maxMp);
        expect(h.state.derivedStats.atk).toBe(expStats.atk);
        expect(h.state.derivedStats.def).toBe(expStats.def);
      }
    }
  });

  it('5) 콘텐츠 스키마 검증기(1..60)·랭킹 UI 모델·신규 SQL 마이그레이션(20261221074500_level_cap_60.sql) 정합성 검증', () => {
    const rawClassesDoc = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data', 'classes.json'), 'utf8')
    );
    const validRuleRes = validateLevelGrowthRules(rawClassesDoc.levelGrowthRules, { logger: null });
    expect(validRuleRes.ok).toBe(true);

    const badRuleRes = validateLevelGrowthRules(
      { ...rawClassesDoc.levelGrowthRules, maxLevel: 40 },
      { logger: null }
    );
    expect(badRuleRes.ok).toBe(false);

    // 스킬 해금 레벨 Lv.55 / Lv.60 허용, Lv.61 차단 검증
    const cloneWithUnlock = (unlockLv) => {
      const copy = structuredClone(rawClassesDoc);
      copy.classes[0].skillTree[0].unlockLevel = unlockLv;
      return copy;
    };
    expect(validateClassesDoc(cloneWithUnlock(55), { logger: null, strict: true }).ok).toBe(true);
    expect(validateClassesDoc(cloneWithUnlock(60), { logger: null, strict: true }).ok).toBe(true);
    expect(validateClassesDoc(cloneWithUnlock(61), { logger: null, strict: true }).ok).toBe(false);

    // 몬스터 레벨 Lv.60 허용, Lv.61 차단 검증
    const rawMonstersDoc = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data', 'monsters.json'), 'utf8')
    );
    const mobDoc60 = structuredClone(rawMonstersDoc);
    mobDoc60.monsters[0].level = 60;
    expect(validateMonstersDoc(mobDoc60, { logger: null, strict: true }).ok).toBe(true);

    const mobDoc61 = structuredClone(rawMonstersDoc);
    mobDoc61.monsters[0].level = 61;
    expect(validateMonstersDoc(mobDoc61, { logger: null, strict: true }).ok).toBe(false);

    // 랭킹 UI 행 모델 Lv.60 보존 및 초과 레벨 클램핑 확인
    const rankingRows = buildRankingRowsModel(
      [
        { nickname: '만렙수호자', className: '철갑기사', level: 60, weaponText: '+30 심판의 대검', bossKills: 42, powerScore: 11475 },
        { nickname: '초과테스트', className: '흑마법사', level: 99, weaponText: '+15 잿불 지팡이', bossKills: 10, powerScore: 9200 }
      ],
      '만렙수호자'
    );
    expect(rankingRows[0].level).toBe(60);
    expect(rankingRows[1].level).toBe(60);

    // 신규 SQL 마이그레이션 파일 내 제약조건·3구간 수식·만렙 클램핑 존재 확인
    const sqlPath = path.join(REPO_ROOT, 'supabase', 'migrations', '20261221074500_level_cap_60.sql');
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sqlText = fs.readFileSync(sqlPath, 'utf8');
    expect(sqlText).toContain('check (level between 1 and 60)');
    expect(sqlText).toContain("'max_level', 60");
    expect(sqlText).toContain('power(1.01::numeric, v_lv - 40)');
    expect(sqlText).toContain('power(1.07::numeric, v_lv - 50)');
    expect(sqlText).toContain('v_tier2_steps::numeric * 1.6');
    expect(sqlText).toContain('v_tier3_steps::numeric * 1.4');
    expect(sqlText).toContain('if v_new_level >= 60 then');
  });
});
