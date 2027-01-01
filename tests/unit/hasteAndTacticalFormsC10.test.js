import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';

import {
  FORM_IMPRINT_SCROLL_ID,
  HASTE_STAGE1_ITEM_ID,
  HASTE_STAGE2_SPECS,
  MAX_TEMPO_SPEED_MULTIPLIER,
  MAX_TOTAL_MOVE_SPEED_MULTIPLIER,
  MIN_TEMPO_SPEED_MULTIPLIER,
  PREFERRED_FORM_AUTO_HIGHEST,
  TACTICAL_FORMS,
  TACTICAL_FORMS_BY_ID,
  applyTacticalFormTelegraphReduction,
  buildActiveTempoBuffsPayload,
  canUseHasteItem,
  computeTempoModifiers,
  evaluateHasteItemUse,
  normalizeActiveTempoBuffs,
  resolveTacticalForm,
  shouldMonsterIgnoreAggro
} from '../../src/core/tacticalForms.js';
import {
  resolveAttackMotionTiming,
  resolveAttackSpeedProfile
} from '../../src/core/combatContract.js';
import {
  CANONICAL_SHOP_CATALOG_PRICES,
  resolveShopCatalogUnitPrice
} from '../../src/core/shopPurchase.js';
import {
  decideAutoActions,
  evaluateAutoTempoBuffs
} from '../../src/core/autoPolicy.js';
import {
  AUTO_SETTING_BOOL_DEFAULTS,
  sanitizeAutoSettings
} from '../../src/core/autoSettingsStore.js';
import { GameData } from '../../src/data/gameData.js';
import {
  MONSTER_STATES,
  createMonsterState,
  updateMonsterAI
} from '../../src/ai/monsterAI.js';
import {
  PRESENCE_TRACK_MIN_INTERVAL_MS,
  createPresenceManager
} from '../../src/net/presence.js';
import { createRemotePlayersTracker } from '../../src/game/remotePlayers.js';
import { SpriteBank } from '../../src/render/spriteBank.js';
import { getOrBakeUiAtlas } from '../../src/gfx/uiAtlas.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[Phase C10] 1·2단 가속 소모품 도핑 & 6단계 레벨별 전술 형상(변신 · 공속 압축 · 비선공)', () => {
  it('1) 가속·형상 속도 배율 합산, [1.0, 1.65] 공속 및 1.38x 이속 소프트캡 클램프, 모션 프레임 단축 및 기본 밸런스 무변화를 검증한다', () => {
    // 버프 미적용 기본 상태: speedMultiplier === 1.0, moveSpeedMultiplier === 1.0
    const baseTempo = computeTempoModifiers({ classId: 'knight' });
    expect(baseTempo.speedMultiplier).toBe(1.0);
    expect(baseTempo.tempoMoveSpeedMultiplier).toBe(1.0);
    expect(baseTempo.moveSpeedMultiplier).toBe(1.0);
    expect(baseTempo.hasteTier).toBe(0);
    expect(baseTempo.bonusAtk).toBe(0);
    expect(baseTempo.hitBonus).toBe(0);
    expect(baseTempo.mpRegenBonus).toBe(0);
    expect(baseTempo.critBonus).toBe(0);

    // 1단(+0.12) + 투지의 영약 2단(+0.15) + Lv.52 심연 사신기사(+0.26) = 1.53x
    const lv52Tempo = computeTempoModifiers({
      classId: 'knight',
      stage1Active: true,
      stage2ItemId: 'valor_draught',
      stage2Active: true,
      activeFormId: 'form_abyss_reaper',
      formActive: true
    });
    expect(lv52Tempo.speedMultiplier).toBeCloseTo(1.53, 4);
    expect(lv52Tempo.tempoMoveSpeedMultiplier).toBeCloseTo(1.3, 4); // 1 + 0.10 + 0.08 + 0.12
    expect(lv52Tempo.moveSpeedMultiplier).toBeCloseTo(1.3, 4);
    expect(lv52Tempo.bonusAtk).toBe(3);
    expect(lv52Tempo.critBonus).toBeCloseTo(0.03, 4);
    expect(lv52Tempo.hasteTier).toBe(2);

    // 1단(+0.12) + 질풍의 정령수 2단(+0.15) + Lv.60 발트라 집행관 화신(+0.32) = 1.59x,
    // 추가 공속 보너스 합산 시 1.65 클램프 & 동행 오라 포함 총 이속 1.42x -> 1.38x 클램프
    const lv60ElfTempo = computeTempoModifiers({
      classId: 'elf',
      stage1Active: true,
      stage2ItemId: 'gale_essence',
      stage2Active: true,
      activeFormId: 'form_valtra_archon',
      formActive: true,
      extraAtkSpeedBonus: 0.2,
      companionMoveBonus: 0.08
    });
    expect(lv60ElfTempo.speedMultiplier).toBe(MAX_TEMPO_SPEED_MULTIPLIER);
    expect(lv60ElfTempo.speedMultiplier).toBe(1.65);
    expect(lv60ElfTempo.moveSpeedMultiplier).toBe(MAX_TOTAL_MOVE_SPEED_MULTIPLIER);
    expect(lv60ElfTempo.moveSpeedMultiplier).toBe(1.38);
    expect(lv60ElfTempo.hitBonus).toBeCloseTo(0.02, 4);
    expect(lv60ElfTempo.critBonus).toBeCloseTo(0.04, 4);
    expect(lv60ElfTempo.bossTelegraphReduction).toBeCloseTo(0.05, 4);
    expect(MIN_TEMPO_SPEED_MULTIPLIER).toBe(1.0);

    // combatContract 3단계 모션(windup / strike / recovery) 및 기본 공격 주기 압축 검증
    const baseProfile = resolveAttackSpeedProfile({ classId: 'knight', tempoSpeedMult: 1.0 });
    const fastProfile = resolveAttackSpeedProfile({
      classId: 'knight',
      tempoSpeedMult: lv52Tempo.speedMultiplier
    });
    expect(fastProfile.attackInterval).toBeLessThan(baseProfile.attackInterval);

    const baseMotion = resolveAttackMotionTiming({
      swingArchetype: 'heavy_slash',
      baseDurationMs: 360,
      speedMultiplier: 1.0
    });
    const fastMotion = resolveAttackMotionTiming({
      swingArchetype: 'heavy_slash',
      baseDurationMs: 360,
      speedMultiplier: lv52Tempo.speedMultiplier
    });
    expect(fastMotion.totalDurationMs).toBeLessThan(baseMotion.totalDurationMs);
    expect(fastMotion.windupMs).toBeLessThan(baseMotion.windupMs);

    // rules.js 스탯 재계산 통합 검증 (기본 무버프 캐릭터 vs 2단 가속 + 전술 형상 적용)
    const wizBase = GameData.createNewCharacter('비전검증', 'wizard');
    wizBase.level = 60;
    const unbuffedStats = GameData.calcPlayerStats(wizBase);
    wizBase.buffs.hasteStage1RemainSec = 300;
    wizBase.buffs.hasteStage2ItemId = 'arcane_focus_tonic';
    wizBase.buffs.hasteStage2RemainSec = 300;
    wizBase.buffs.tacticalFormId = 'form_valtra_archon';
    wizBase.buffs.tacticalFormRemainSec = 600;
    const buffedStats = GameData.calcPlayerStats(wizBase);
    expect(buffedStats.mpRegenBonus).toBe(3);
    expect(buffedStats.crit).toBeCloseTo(unbuffedStats.crit + 0.04, 4);
    expect(buffedStats.attackInterval).toBeLessThan(unbuffedStats.attackInterval);
    expect(applyTacticalFormTelegraphReduction(200, 'form_valtra_archon')).toBe(190);
  });

  it('2) 클래스별 2단 가속 영약 사용 제한 및 레벨별 전술 형상 해금·선호 외형 해석을 검증한다', () => {
    // 1단 신속의 비약은 전 클래스 허용
    for (const cls of ['knight', 'dark', 'elf', 'wizard']) {
      expect(canUseHasteItem(cls, HASTE_STAGE1_ITEM_ID)).toBe(true);
    }

    // 철갑기사(knight)는 투지의 영약만 허용, 질풍의 정령수 / 비전 각성수는 거부
    expect(canUseHasteItem('knight', 'valor_draught')).toBe(true);
    expect(canUseHasteItem('dark', 'valor_draught')).toBe(true);
    expect(canUseHasteItem('knight', 'gale_essence')).toBe(false);
    expect(canUseHasteItem('knight', 'arcane_focus_tonic')).toBe(false);
    expect(
      evaluateHasteItemUse({ classId: 'knight', itemId: 'gale_essence', stock: 3 })
    ).toMatchObject({
      ok: false,
      code: 'CLASS_MISMATCH'
    });
    expect(
      evaluateHasteItemUse({ classId: 'knight', itemId: 'arcane_focus_tonic', stock: 3 })
    ).toMatchObject({
      ok: false,
      code: 'CLASS_MISMATCH'
    });

    // 엘프 / 마법사 전용 2단 가속 검증
    expect(canUseHasteItem('elf', 'gale_essence')).toBe(true);
    expect(canUseHasteItem('elf', 'valor_draught')).toBe(false);
    expect(canUseHasteItem('wizard', 'arcane_focus_tonic')).toBe(true);
    expect(canUseHasteItem('wizard', 'valor_draught')).toBe(false);
    expect(Object.keys(HASTE_STAGE2_SPECS)).toEqual([
      'valor_draught',
      'gale_essence',
      'arcane_focus_tonic'
    ]);

    // 레벨별 최상위 및 하위 해금 선호 형상 선택 검증 (Lv.60 본연의 영웅 각성 포함 총 7종, auto_highest는 비선공 집행관 화신 유지)
    expect(TACTICAL_FORMS).toHaveLength(7);
    expect(resolveTacticalForm(1, PREFERRED_FORM_AUTO_HIGHEST).id).toBe('form_vanguard_recruit');
    expect(resolveTacticalForm(52, PREFERRED_FORM_AUTO_HIGHEST).id).toBe('form_abyss_reaper');
    expect(resolveTacticalForm(60, PREFERRED_FORM_AUTO_HIGHEST).id).toBe('form_valtra_archon');
    expect(resolveTacticalForm(60, 'form_heroic_awakening').id).toBe('form_heroic_awakening');
    expect(resolveTacticalForm(52, 'form_heroic_awakening').id).toBe('form_abyss_reaper');
    expect(resolveTacticalForm(52, 'form_ashen_stalker').id).toBe('form_ashen_stalker');
    expect(resolveTacticalForm(52, 'form_valtra_archon').id).toBe('form_abyss_reaper');
  });

  it('3) Lv.52 심연 사신기사(nonAggroMaxLevel: 53) 비선공 경계값 및 3대 예외(보스 · 결의의 성소 · 선제 타격)와 AI 연동을 검증한다', () => {
    expect(TACTICAL_FORMS_BY_ID.form_abyss_reaper.nonAggroMaxLevel).toBe(53);

    // Lv.53 이하 일반 몬스터 -> 비선공(true)
    expect(
      shouldMonsterIgnoreAggro({
        monster: { level: 53, aggro: true, isBoss: false, tags: ['undead'] },
        playerLevel: 52,
        activeFormId: 'form_abyss_reaper',
        mapWarZone: false,
        isProvoked: false
      })
    ).toBe(true);

    // Lv.54 일반 몬스터 -> 정상 선공(false)
    expect(
      shouldMonsterIgnoreAggro({
        monster: { level: 54, aggro: true, isBoss: false, tags: ['demon'] },
        playerLevel: 52,
        activeFormId: 'form_abyss_reaper',
        mapWarZone: false,
        isProvoked: false
      })
    ).toBe(false);

    // 예외 1: 보스 몬스터(isBoss 또는 boss 태그) -> 정상 선공(false)
    expect(
      shouldMonsterIgnoreAggro({
        monster: { level: 30, aggro: true, isBoss: true },
        playerLevel: 52,
        activeFormId: 'form_abyss_reaper',
        mapWarZone: false,
        isProvoked: false
      })
    ).toBe(false);
    expect(
      shouldMonsterIgnoreAggro({
        monster: { level: 30, aggro: true, tags: ['boss'] },
        playerLevel: 52,
        activeFormId: 'form_abyss_reaper',
        mapWarZone: false,
        isProvoked: false
      })
    ).toBe(false);

    // 예외 2: 결의의 성소(mapWarZone: true) 내 모든 몬스터 -> 정상 선공(false)
    expect(
      shouldMonsterIgnoreAggro({
        monster: { level: 48, aggro: true, isBoss: false },
        playerLevel: 60,
        activeFormId: 'form_valtra_archon',
        mapWarZone: true,
        isProvoked: false
      })
    ).toBe(false);

    // 예외 3: 플레이어/동행이 먼저 타격해 교전 상태(isProvoked: true) -> 정상 선공(false)
    expect(
      shouldMonsterIgnoreAggro({
        monster: { level: 20, aggro: true, isBoss: false },
        playerLevel: 52,
        activeFormId: 'form_abyss_reaper',
        mapWarZone: false,
        isProvoked: true
      })
    ).toBe(false);

    // 실제 monsterAI 루프 검증: Lv.52 심연 사신기사 앞의 Lv.40 선공 몹은 추격하지 않으나, 피격(provoked) 즉시 추격 전이
    const mob = createMonsterState(
      {
        id: 'test_fiend',
        name: '시험 마물',
        level: 40,
        hp: 500,
        aggro: true,
        aggroRange: 6,
        leashRange: 14,
        isBoss: false,
        speed: 2.2,
        attackRange: 1.4
      },
      { x: 18, y: 18 }
    );
    const player = {
      id: 'p1',
      x: 19.2,
      y: 18,
      hp: 800,
      level: 52,
      buffs: {
        tacticalFormId: 'form_abyss_reaper',
        tacticalFormRemainSec: 300
      }
    };
    const idleStep = updateMonsterAI(
      mob,
      {
        target: player,
        targetLevel: 52,
        targetFormId: 'form_abyss_reaper',
        mapWarZone: false
      },
      0.1
    );
    expect(idleStep.state).not.toBe(MONSTER_STATES.CHASE);
    expect(idleStep.state).not.toBe(MONSTER_STATES.ATTACK);

    mob.provoked = true;
    const provokedStep = updateMonsterAI(
      mob,
      {
        target: player,
        targetLevel: 52,
        targetFormId: 'form_abyss_reaper',
        mapWarZone: false
      },
      0.1
    );
    expect([MONSTER_STATES.CHASE, MONSTER_STATES.ATTACK]).toContain(provokedStep.state);
  });

  it('4) 신규 5종 상점 단가(일반 · 혼돈 +20/+35% 우선 · 비혼돈 성소 수호 결의단 -5%)와 C10 SQL 마이그레이션 36종 카탈로그 1:1 정합성을 검증한다', () => {
    const expectedNewItems = [
      { id: 'swift_elixir', price: 180 },
      { id: 'valor_draught', price: 340 },
      { id: 'gale_essence', price: 340 },
      { id: 'arcane_focus_tonic', price: 340 },
      { id: FORM_IMPRINT_SCROLL_ID, price: 420 }
    ];

    expect(Object.keys(CANONICAL_SHOP_CATALOG_PRICES)).toHaveLength(32);
    for (const spec of expectedNewItems) {
      const itemDef = GameData.ITEMS[spec.id];
      expect(itemDef).toBeTruthy();
      expect(itemDef.bound).toBe(false);
      expect(itemDef.price).toBe(spec.price);
      expect(CANONICAL_SHOP_CATALOG_PRICES[spec.id]).toBe(spec.price);

      // 중립 일반가 / 비혼돈 성소 수호 결의단 -5%(9500 bps) / 혼돈(+20%, 200점) / 심연의 혼돈(+35%, 100점 — 성소 보유여도 할증 우선)
      expect(resolveShopCatalogUnitPrice(spec.id, { alignmentScore: 500, isSanctuaryHolder: false })).toBe(
        spec.price
      );
      expect(resolveShopCatalogUnitPrice(spec.id, { alignmentScore: 500, isSanctuaryHolder: true })).toBe(
        Math.max(1, Math.floor((spec.price * 9500) / 10000))
      );
      expect(resolveShopCatalogUnitPrice(spec.id, { alignmentScore: 200, isSanctuaryHolder: true })).toBe(
        Math.floor((spec.price * 120 + 99) / 100)
      );
      expect(resolveShopCatalogUnitPrice(spec.id, { alignmentScore: 100, isSanctuaryHolder: true })).toBe(
        Math.floor((spec.price * 135 + 99) / 100)
      );
    }

    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20261229140000_phase_c10_haste_and_tactical_forms.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sqlSrc = fs.readFileSync(sqlPath, 'utf8');

    expect(sqlSrc).toMatch(/add column if not exists active_tempo_buffs jsonb/i);
    expect(sqlSrc).toContain('bound_abyss_crystal');
    expect(sqlSrc).toContain('unlocked_skills');
    expect(sqlSrc).toContain('unlocked_companions');
    expect(sqlSrc).toMatch(/notify pgrst,\s*'reload schema'/i);

    const tupleRe = /\('([a-z0-9_]+)',\s*(\d+)::bigint,\s*(true|false),\s*(null|'weapon'|'helm'|'armor'|'sub')::text\)/g;
    const sqlPrices = {};
    let match;
    while ((match = tupleRe.exec(sqlSrc)) !== null) {
      sqlPrices[match[1]] = Number(match[2]);
    }
    expect(Object.keys(sqlPrices)).toHaveLength(36);
    const retiredShopIds = new Set(['teleport_scroll', 'return_scroll', 'poly_scroll', 'blessed_scroll', 'holy_water']);
    const activeC10Prices = Object.fromEntries(
      Object.entries(sqlPrices).filter(([itemId]) => !retiredShopIds.has(itemId))
    );
    expect(Object.keys(activeC10Prices)).toHaveLength(31);
    const { identify_scroll: _addedInC28, ...preC28ShopPrices } = CANONICAL_SHOP_CATALOG_PRICES;
    expect(preC28ShopPrices).toEqual(activeC10Prices);
  });

  it('5) 스마트 오토 우선순위(위기 귀환 · HP 회복 > 가속·전술 형상), 기본값 하위 호환, Presence 경량 동기화 및 절전 스킵·엔진 파사드 200줄 계약을 검증한다', () => {
    // 하위 호환: 기본값은 모두 false + preferredFormId === 'auto_highest'
    expect(AUTO_SETTING_BOOL_DEFAULTS).toMatchObject({
      autoHasteStage1: false,
      autoHasteStage2: false,
      autoTacticalForm: false
    });
    expect(sanitizeAutoSettings({})).toMatchObject({
      autoHasteStage1: false,
      autoHasteStage2: false,
      autoTacticalForm: false,
      preferredFormId: 'auto_highest'
    });

    // 기본값(false)에서는 기존 오토 의사결정에 가속/변신 소비 액션이 절대 끼어들지 않음
    const defaultPlan = decideAutoActions({
      autoHunt: true,
      classId: 'knight',
      level: 52,
      hp: 190,
      maxHp: 200,
      mp: 80,
      maxMp: 100,
      inSafeZone: false,
      settings: sanitizeAutoSettings({}),
      stock: {
        red_potion: 5,
        swift_elixir: 5,
        valor_draught: 5,
        form_imprint_scroll: 5
      },
      buffs: {}
    });
    expect(defaultPlan.consumables).toEqual([]);

    const dopeSettings = {
      ...sanitizeAutoSettings({}),
      autoHasteStage1: true,
      autoHasteStage2: true,
      autoTacticalForm: true,
      preferredFormId: 'form_abyss_reaper'
    };

    // 1순위: 위기 귀환(HP 20% 이하 & 물약 소진)이 자동 가속/변신보다 항상 먼저 발동되어 단독 반환됨
    const crisisPlan = decideAutoActions({
      autoHunt: true,
      classId: 'knight',
      level: 52,
      hp: 30,
      maxHp: 200,
      mp: 80,
      maxMp: 100,
      inSafeZone: false,
      settings: dopeSettings,
      stock: {
        return_scroll: 2,
        red_potion: 0,
        conc_potion: 0,
        swift_elixir: 5,
        valor_draught: 5,
        form_imprint_scroll: 5
      },
      buffs: {}
    });
    expect(crisisPlan.escapeAction?.type).toBe('return');
    expect(crisisPlan.consumables).toHaveLength(1);
    expect(crisisPlan.consumables[0].category).toBe('crisis_return');

    // 2순위: HP 회복 물약(priority 1)이 자동 가속/변신(priority 3)보다 항상 높은 우선순위로 먼저 배치됨
    const healAndDopePlan = decideAutoActions({
      autoHunt: true,
      classId: 'knight',
      level: 52,
      hp: 100,
      maxHp: 200,
      mp: 80,
      maxMp: 100,
      inSafeZone: false,
      settings: dopeSettings,
      stock: {
        return_scroll: 2,
        red_potion: 5,
        swift_elixir: 3,
        valor_draught: 3,
        form_imprint_scroll: 2
      },
      buffs: {}
    });
    expect(healAndDopePlan.consumables[0]).toMatchObject({ id: 'red_potion', priority: 1 });
    expect(healAndDopePlan.consumables[1]).toMatchObject({
      id: 'swift_elixir',
      priority: 3,
      category: 'haste_stage1'
    });
    expect(healAndDopePlan.consumables[0].priority).toBeLessThan(
      healAndDopePlan.consumables[1].priority
    );

    // 3순위: evaluateAutoTempoBuffs 개별 검증 (1단·2단 활성 중 전술 형상 만료 시 최상위 해금 형상 자동 재변신)
    const formCheck = evaluateAutoTempoBuffs({
      settings: {
        autoHasteStage1: true,
        autoHasteStage2: true,
        autoTacticalForm: true,
        preferredFormId: 'auto_highest'
      },
      classId: 'knight',
      level: 52,
      hp: 190,
      inSafeZone: false,
      buffs: {
        hasteStage1RemainSec: 250,
        hasteStage2RemainSec: 240,
        tacticalFormRemainSec: 0
      },
      stock: {
        swift_elixir: 3,
        valor_draught: 3,
        form_imprint_scroll: 2
      }
    });
    expect(formCheck.actions).toEqual([
      {
        id: 'form_imprint_scroll',
        priority: 3,
        category: 'tactical_form',
        formId: 'form_abyss_reaper',
        preferredFormId: 'auto_highest'
      }
    ]);

    // active_tempo_buffs 직렬화·복원 검증
    const nowMs = 1_700_000_000_000;
    const savedPayload = buildActiveTempoBuffsPayload(
      {
        classId: 'knight',
        autoSettings: { preferredFormId: 'form_abyss_reaper' },
        buffs: {
          hasteStage1RemainSec: 120,
          hasteStage2ItemId: 'valor_draught',
          hasteStage2RemainSec: 180,
          tacticalFormId: 'form_abyss_reaper',
          tacticalFormRemainSec: 420
        }
      },
      nowMs
    );
    const restored = normalizeActiveTempoBuffs(savedPayload, {
      classId: 'knight',
      nowMs: nowMs + 20_000
    });
    expect(restored.stage1RemainSec).toBe(100);
    expect(restored.stage2ItemId).toBe('valor_draught');
    expect(restored.stage2RemainSec).toBe(160);
    expect(restored.activeFormId).toBe('form_abyss_reaper');
    expect(restored.formRemainSec).toBe(400);

    // Presence 5초 쓰로틀 유지 및 formId / hasteTier 경량 메타 동기화
    expect(PRESENCE_TRACK_MIN_INTERVAL_MS).toBe(5000);
    const presence = createPresenceManager({
      on: () => () => {},
      trackPresence: () => true,
      getPresenceState: () => ({}),
      getCurrentMapId: () => 'scale_valley'
    });
    presence.attach({
      roomCode: '1234',
      characterId: 'self_1',
      mapId: 'scale_valley',
      profile: { name: '자신', classId: 'elf', level: 50, map: 'scale_valley', x: 14, y: 14 }
    });
    const remote = createRemotePlayersTracker();
    remote.setActiveMap('scale_valley');
    presence.touchPeer(
      'peer_1',
      {
        character_id: 'peer_1',
        name: '선봉검사',
        classId: 'knight',
        level: 52,
        map: 'scale_valley',
        x: 15,
        y: 16,
        formId: 'form_abyss_reaper',
        hasteTier: 2
      },
      nowMs
    );
    remote.syncFromPresence(presence.getOnlineList(nowMs), 'self_1', nowMs);
    expect(remote.getPeerMetadata('peer_1')).toMatchObject({
      formId: 'form_abyss_reaper',
      hasteTier: 2
    });
    presence.detach();

    // powerSave 활성 시 잔상·오라 드로우 생략 및 VALTRA_PALETTE_32 아이콘 무결성 확인
    const fillSpy = vi.fn();
    const mockCtx = {
      imageSmoothingEnabled: true,
      globalAlpha: 1,
      fillStyle: '',
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: fillSpy
    };
    expect(
      SpriteBank.drawHasteVisualEffects(mockCtx, {
        drawX: 100,
        drawY: 100,
        hasteTier: 2,
        isMoving: true,
        powerSave: true
      })
    ).toBe(false);
    expect(fillSpy).not.toHaveBeenCalled();

    expect(
      SpriteBank.drawTacticalFormActor(mockCtx, 'form_valtra_archon', 'idle', 0, 100, 100, {
        powerSave: true
      })
    ).toBe(true);
    expect(getOrBakeUiAtlas().validateAllPaletteCompliance().valid).toBe(true);

    // gameEngine.js 200줄 이하 파사드 계약 및 src/core/tacticalForms.js 순수 모듈 검증
    const engineLines = fs
      .readFileSync(path.join(REPO_ROOT, 'src/core/gameEngine.js'), 'utf8')
      .split(/\r?\n/).length;
    expect(engineLines).toBeLessThanOrEqual(200);
    const tfCoreSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/core/tacticalForms.js'), 'utf8');
    expect(tfCoreSrc).not.toMatch(/\b(document|window|HTMLCanvasElement|fetch|supabase)\b/);
  });
});
