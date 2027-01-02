import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import {
  ANCIENT_RELIC_UNLOCK_LEVEL,
  MAX_RELIC_RANK,
  MAX_SLOT_AWAKEN_STAR,
  MAX_RELIC_SAVE_EXP_DELTA,
  ANCIENT_RELIC_IDS,
  ANCIENT_RELIC_CATALOG,
  ANCIENT_RELIC_MILESTONES,
  RELIC_EXP_COST_BY_RANK,
  RELIC_CRONIA_COST_BY_RANK,
  RELIC_POWER_SCORE_PER_RANK,
  AWAKEN_POWER_SCORE_PER_ACTIVE_STAR,
  createEmptyAncientRelicState,
  sanitizeAncientRelicState,
  serializeAncientRelicState,
  mergeAuthoritativeAncientRelicState,
  addAncientRelicOverflowExp,
  resolveSingleRelicBonus,
  getRelicImprintCost,
  classifyAwakeningSlotRole,
  isHeroOrLegendEquipForAwakening,
  resolveAwakeningRequiredEnhance,
  resolveSlotAwakeningBonus,
  getSlotAwakeningCost,
  computeAncientRelicAndAwakeningModifiers,
  evaluateRelicImprint,
  evaluateSlotAwakening
} from '../../src/core/ancientRelicAwakening.js';
import { calcExpNeeded } from '../../src/core/rules.js';
import { buildSaveSignature } from '../../src/core/saveGate.js';
import { EQUIPMENT_SLOT_ORDER } from '../../src/core/equipmentSlots.js';
import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { buildPaperDollModel } from '../../src/ui/paperDollView.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function createRelicCombatHarness(classId = 'knight', level = 60) {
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

  const player = GameData.createNewCharacter('유물시험자', classId);
  player.level = level;
  player.exp = 0;
  player.ancientRelic = createEmptyAncientRelicState();
  state.player = player;
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;
  player.mp = state.derivedStats.maxMp;
  entities.enterMap('whisper_isle', 14.0, 14.0, true);
  state.monsters = [];
  state.respawnQueue = [];

  return { state, combat, player };
}

describe('[Phase C34] 고대 유물 각인(Lv.60 초과 경험치) & 10-슬롯 장비 각성(보스 재료 소각)', () => {
  it('1) 상태 정화(sanitize), 단조 비감소 누적치 병합(merge), 만렙 초과 경험치 적립 규칙 검증', () => {
    expect(ANCIENT_RELIC_UNLOCK_LEVEL).toBe(60);
    expect(ANCIENT_RELIC_CATALOG).toHaveLength(4);
    expect(EQUIPMENT_SLOT_ORDER).toHaveLength(10);

    const sanitized = sanitizeAncientRelicState({
      earned_exp: 1000000,
      spent_exp: 1500000, // spent > earned 인 비정상 입력도 earned 이하로 클램프
      relics: { relic_crimson_blade: 14, relic_iron_bastion: -3, unknown_relic: 9 },
      slot_awakenings: { weapon: 8, ring1: 3, invalid_slot: 5 }
    });
    expect(sanitized.earnedExp).toBe(1000000);
    expect(sanitized.spentExp).toBe(1000000);
    expect(sanitized.availableExp).toBe(0);
    expect(sanitized.relics.relic_crimson_blade).toBe(MAX_RELIC_RANK);
    expect(sanitized.relics.relic_iron_bastion).toBe(0);
    expect(sanitized.relics.unknown_relic).toBeUndefined();
    expect(sanitized.slotAwakenings.weapon).toBe(MAX_SLOT_AWAKEN_STAR);
    expect(sanitized.slotAwakenings.ring1).toBe(3);
    expect(sanitized.slotAwakenings.invalid_slot).toBeUndefined();

    // Lv.59 이하에서는 만렙 초과 경험치가 적립되지 않음
    const belowCap = addAncientRelicOverflowExp(createEmptyAncientRelicState(), 50000, 59);
    expect(belowCap.addedExp).toBe(0);
    expect(belowCap.state.earnedExp).toBe(0);

    // Lv.60에서는 초과 경험치가 정상 적립됨
    const atCap = addAncientRelicOverflowExp(createEmptyAncientRelicState(), 320000, 60);
    expect(atCap.addedExp).toBe(320000);
    expect(atCap.state.earnedExp).toBe(320000);
    expect(atCap.state.availableExp).toBe(320000);

    // 서버 스냅샷 병합 시 로컬 추가 사냥분(정상 델타 내)은 보존하되 spent/relics/slotAwakenings는 서버 권위 유지
    const merged = mergeAuthoritativeAncientRelicState(
      { earnedExp: 600000, spentExp: 0, relics: { relic_crimson_blade: 0 } },
      { earned_exp: 500000, spent_exp: 250000, relics: { relic_crimson_blade: 1 } }
    );
    expect(merged.earnedExp).toBe(600000);
    expect(merged.spentExp).toBe(250000);
    expect(merged.availableExp).toBe(350000);
    expect(merged.relics.relic_crimson_blade).toBe(1);

    // 비정상 폭증 델타(> MAX_RELIC_SAVE_EXP_DELTA) 또는 강제 리셋 시 서버값 그대로 적용
    const abnormalMerged = mergeAuthoritativeAncientRelicState(
      { earnedExp: 500000 + MAX_RELIC_SAVE_EXP_DELTA + 10 },
      { earned_exp: 500000, spent_exp: 250000 }
    );
    expect(abnormalMerged.earnedExp).toBe(500000);

    const forceResetMerged = mergeAuthoritativeAncientRelicState(
      { earnedExp: 900000 },
      { earned_exp: 0, spent_exp: 0 },
      { preserveHigherLocalEarnedExp: false }
    );
    expect(forceResetMerged.earnedExp).toBe(0);
  });

  it('2) 4대 고대 유물 단계별 비용·스탯·4단계 공명 마일스톤(10/20/30/40) 계산 정합성 검증', () => {
    const singleRelicTotalExp = RELIC_EXP_COST_BY_RANK.reduce((acc, v) => acc + v, 0);
    expect(singleRelicTotalExp).toBe(16400000);
    const singleRelicTotalCronia = RELIC_CRONIA_COST_BY_RANK.reduce((acc, v) => acc + v, 0);
    expect(singleRelicTotalCronia).toBe(1640000);

    const r1Cost = getRelicImprintCost('relic_crimson_blade', 1);
    expect(r1Cost.expCost).toBe(250000);
    expect(r1Cost.croniaCost).toBe(35000);
    expect(r1Cost.materials).toEqual([
      { itemId: 'hellfire_ember', qty: 2 },
      { itemId: 'star_iron', qty: 1 }
    ]);

    const r10Wyrm = getRelicImprintCost('relic_wyrm_sovereign', 10);
    expect(r10Wyrm.expCost).toBe(4000000);
    expect(r10Wyrm.materials).toEqual([
      { itemId: 'black_wyrm_scale', qty: 15 },
      { itemId: 'ancient_dragon_relic', qty: 8 },
      { itemId: 'bound_abyss_crystal', qty: 6 },
      { itemId: 'archwyrm_flame_heart', qty: 2 }
    ]);

    // 4대 유물 전부 10단계(총 40단계) 완성 시 마일스톤 4종 전부 발동 확인
    const allMaxRelicState = {
      earnedExp: 70000000,
      spentExp: 65600000,
      relics: {
        relic_crimson_blade: 10,
        relic_iron_bastion: 10,
        relic_arcane_chalice: 10,
        relic_wyrm_sovereign: 10
      },
      slotAwakenings: {}
    };
    const mod = computeAncientRelicAndAwakeningModifiers(allMaxRelicState, {}, GameData.ITEMS);
    expect(mod.active).toBe(true);
    expect(mod.totalRelicRank).toBe(40);
    expect(mod.unlockedMilestones).toHaveLength(4);
    expect(mod.nextMilestone).toBeNull();
    // 유물 기본(20 + 10 = 30) + 마일스톤(3 + 4 + 5 + 8 = 20) = 공격력 +50
    expect(mod.atk).toBe(50);
    // 유물 기본(20 + 10 = 30) + 마일스톤(3 + 4 + 5 + 8 = 20) = 방어력 +50
    expect(mod.def).toBe(50);
    // 유물 기본(450 + 250 = 700) + 마일스톤(80 + 120 + 180 + 260 = 640) = HP +1340
    expect(mod.bonusHp).toBe(1340);
    expect(mod.bonusMp).toBe(220);
    expect(mod.mpRegenBonus).toBe(2);
    expect(mod.critBonus).toBeCloseTo(0.07, 6); // 0.04 + 0.01 + 0.02
    expect(mod.hitBonus).toBeCloseTo(0.03, 6);
    expect(mod.undeadBonus).toBeCloseTo(0.08, 6);
    expect(mod.croniaGainBonus).toBeCloseTo(0.04, 6);
    expect(mod.bossTelegraphReduction).toBeCloseTo(0.08, 6); // 0.05 + 0.03
    expect(mod.powerScoreBonus).toBe(40 * RELIC_POWER_SCORE_PER_RANK);
  });

  it('3) 10-슬롯 장비 각성 역할군·강화 허들(일반/불안정)·감정 영웅/전설 공명 토글 검증', () => {
    expect(classifyAwakeningSlotRole('weapon')).toBe('weapon');
    expect(classifyAwakeningSlotRole('armor')).toBe('armor_core');
    expect(classifyAwakeningSlotRole('sub')).toBe('armor_core');
    expect(classifyAwakeningSlotRole('boots')).toBe('armor_aux');
    expect(classifyAwakeningSlotRole('ring1')).toBe('accessory');
    expect(classifyAwakeningSlotRole('necklace')).toBe('accessory');

    // 일반 무기(+7/+9/+12/+15/+18) vs 불안정 무기(+3/+5/+8/+11/+14) vs 방어구·장신구(+5/+7/+10/+12/+15)
    const normalHeroWeapon = { templateId: ' crimson_blade', rarity: 'unique', identified: true, enchant: 7 };
    const volatileHeroWeapon = { templateId: 'volatile_test', rarity: 'legendary', identified: true, volatile: true, enchant: 3 };
    expect([1, 2, 3, 4, 5].map((s) => resolveAwakeningRequiredEnhance('weapon', s, normalHeroWeapon))).toEqual([7, 9, 12, 15, 18]);
    expect([1, 2, 3, 4, 5].map((s) => resolveAwakeningRequiredEnhance('weapon', s, volatileHeroWeapon))).toEqual([3, 5, 8, 11, 14]);
    expect([1, 2, 3, 4, 5].map((s) => resolveAwakeningRequiredEnhance('ring1', s, normalHeroWeapon))).toEqual([5, 7, 10, 12, 15]);

    // 미감정 영웅 장비나 일반/희귀 장비는 각성 및 공명 대상에서 제외됨
    expect(isHeroOrLegendEquipForAwakening({ rarity: 'unique', identified: false })).toBe(false);
    expect(isHeroOrLegendEquipForAwakening({ rarity: 'rare', identified: true })).toBe(false);
    expect(isHeroOrLegendEquipForAwakening({ rarity: 'unique', identified: true })).toBe(true);
    expect(isHeroOrLegendEquipForAwakening({ rarity: 'legendary', identified: true })).toBe(true);

    const awakenedState = {
      earnedExp: 0,
      spentExp: 0,
      relics: {},
      slotAwakenings: { weapon: 3, armor: 2 }
    };

    // 미착용 또는 희귀 장비 착용 시 슬롯 성급(totalAwakenedStars=5)은 영구 보존되나 활성 공명(activeAwakenedStars)은 0
    const dormantMod = computeAncientRelicAndAwakeningModifiers(
      awakenedState,
      { weapon: { rarity: 'rare', identified: true }, armor: null },
      GameData.ITEMS
    );
    expect(dormantMod.totalAwakenedStars).toBe(5);
    expect(dormantMod.activeAwakenedStars).toBe(0);
    expect(dormantMod.atk).toBe(0);
    expect(dormantMod.powerScoreBonus).toBe(0);

    // 감정 완료된 영웅·전설 착용 즉시 공명 발동
    const resonantMod = computeAncientRelicAndAwakeningModifiers(
      awakenedState,
      {
        weapon: { rarity: 'unique', identified: true, enchant: 12 },
        armor: { rarity: 'legendary', identified: true, enchant: 8 }
      },
      GameData.ITEMS
    );
    expect(resonantMod.activeAwakenedStars).toBe(5);
    expect(resonantMod.atk).toBe(15 + 2); // weapon ★3(15) + armor_core ★2(2)
    expect(resonantMod.def).toBe(6); // armor_core ★2(6)
    expect(resonantMod.bonusHp).toBe(90 + 85);
    expect(resonantMod.powerScoreBonus).toBe(5 * AWAKEN_POWER_SCORE_PER_ACTIVE_STAR);
  });

  it('4) StorageService 패치·복원 라운드트립 및 SaveGate 서명(relic_earned_exp) 정합성 검증', () => {
    const lv60Hero = GameData.createNewCharacter('만렙보존자', 'knight');
    lv60Hero.level = 60;
    lv60Hero.exp = 99999; // 만렙에서는 기존 계약대로 patch.exp === 0 유지

    // 초과 경험치가 0일 때는 patch.relic_earned_exp 생략 (기존 Lv.60 저장 페이로드 100% 호환)
    const zeroPatch = StorageService.buildProgressPatch(lv60Hero);
    expect(zeroPatch.level).toBe(60);
    expect(zeroPatch.exp).toBe(0);
    expect(zeroPatch.relic_earned_exp).toBeUndefined();

    // 초과 경험치가 적립되면 patch.exp === 0 을 유지한 채 patch.relic_earned_exp 가 단조 전송됨
    lv60Hero.ancientRelic = sanitizeAncientRelicState({
      earnedExp: 480000,
      spentExp: 250000,
      relics: { relic_crimson_blade: 1 },
      slotAwakenings: { weapon: 2 }
    });
    const activePatch = StorageService.buildProgressPatch(lv60Hero);
    expect(activePatch.exp).toBe(0);
    expect(activePatch.relic_earned_exp).toBe(480000);
    expect(buildSaveSignature(activePatch)).not.toBe(buildSaveSignature(zeroPatch));

    // 서버 응답 hydrateCharacter 복원 확인
    const hydrated = StorageService.hydrateCharacter({
      character: {
        name: '만렙보존자',
        class_id: 'knight',
        level: 60,
        exp: 0,
        cur: 500000,
        hp: 1500,
        mp: 400,
        last_map: 'whisper_isle',
        last_x: 14,
        last_y: 14,
        ancient_relic: serializeAncientRelicState(lv60Hero.ancientRelic)
      },
      items: []
    });
    expect(hydrated.level).toBe(60);
    expect(hydrated.exp).toBe(0);
    expect(hydrated.ancientRelic.earnedExp).toBe(480000);
    expect(hydrated.ancientRelic.spentExp).toBe(250000);
    expect(hydrated.ancientRelic.availableExp).toBe(230000);
    expect(hydrated.ancientRelic.relics.relic_crimson_blade).toBe(1);
    expect(hydrated.ancientRelic.slotAwakenings.weapon).toBe(2);
  });

  it('5) 전투 도메인(grantExp Lv.59→60 이월, 유물 각인·슬롯 각성 실행, 페이퍼돌 배지 연동) E2E 검증', async () => {
    const { state, combat, player } = createRelicCombatHarness('knight', 59);
    const expNeed59 = calcExpNeeded(59);

    // Lv.59 → Lv.60 레벨업 시 남은 초과 경험치(120,000)가 유실되지 않고 유물 경험치로 이월됨
    combat.grantExp(expNeed59 + 120000, '심연 고룡');
    expect(player.level).toBe(60);
    expect(player.exp).toBe(0);
    expect(player.expPct).toBe(100);
    expect(player.ancientRelic.earnedExp).toBe(120000);

    // Lv.60 상태에서 추가 사냥 경험치 적립
    combat.grantExp(200000, '업화 수호자');
    expect(player.exp).toBe(0);
    expect(player.ancientRelic.earnedExp).toBe(320000);
    expect(player.ancientRelic.availableExp).toBe(320000);

    // 재료 및 뎅 지급 후 [업화의 투신 성물] 1단계 각인 실행
    player.cur = 500000;
    player.gold = 500000;
    player.consumables.hellfire_ember = 10;
    player.consumables.star_iron = 10;
    player.consumables.bound_abyss_crystal = 10;

    const baseAtk = state.derivedStats.atk;
    const imprintRes = await combat.imprintAncientRelic('relic_crimson_blade');
    expect(imprintRes.ok).toBe(true);
    expect(imprintRes.newRank).toBe(1);
    expect(player.ancientRelic.relics.relic_crimson_blade).toBe(1);
    expect(player.ancientRelic.spentExp).toBe(250000);
    expect(player.ancientRelic.availableExp).toBe(70000);
    expect(player.consumables.hellfire_ember).toBe(8);
    expect(player.consumables.star_iron).toBe(9);
    expect(player.cur).toBe(500000 - 35000);
    expect(state.derivedStats.atk).toBe(baseAtk + 2);

    // 무기 슬롯에 +7 감정 완료 영웅 무기 장착 후 ★1 각성 실행
    const heroWeaponId =
      Object.values(GameData.EQUIP_TEMPLATES).find(
        (t) => t.slot === 'weapon' && !t.volatile
      )?.id || Object.keys(GameData.EQUIP_TEMPLATES)[0];
    const heroWeapon = GameData.instantiateEquip(heroWeaponId, 7, null, { identified: true });
    heroWeapon.rarity = 'unique';
    heroWeapon.identified = true;
    player.equipment.weapon = heroWeapon;
    combat.recalcStats();

    const atkBeforeAwaken = state.derivedStats.atk;
    const awakenRes = await combat.awakenEquipmentSlot('weapon');
    expect(awakenRes.ok).toBe(true);
    expect(awakenRes.newStar).toBe(1);
    expect(player.ancientRelic.slotAwakenings.weapon).toBe(1);
    expect(state.derivedStats.atk).toBe(atkBeforeAwaken + 4);

    // 페이퍼돌 뷰 모델에서 ★1 공명 배지 확인
    const pdActive = buildPaperDollModel(player, GameData.EQUIP_TEMPLATES, GameData.RULES?.ENCHANT);
    expect(pdActive.bySlot.weapon.awakenStar).toBe(1);
    expect(pdActive.bySlot.weapon.awakenResonant).toBe(true);

    // 무기 해제 시 슬롯 성급(★1)은 유지되고 공명만 비활성(휴면) 전환됨
    player.equipment.weapon = null;
    combat.recalcStats();
    const pdDormant = buildPaperDollModel(player, GameData.EQUIP_TEMPLATES, GameData.RULES?.ENCHANT);
    expect(pdDormant.bySlot.weapon.awakenStar).toBe(1);
    expect(pdDormant.bySlot.weapon.awakenResonant).toBe(false);
  });

  it('6) SQL 마이그레이션(Phase C34) 멱등 스키마 및 서버 권위 RPC 계약 일치 검증', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase',
      'migrations',
      '20270102100000_phase_c34_ancient_relic_imprint_and_equip_awakening.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const sqlLower = sql.toLowerCase();

    expect(sqlLower).toContain('add column if not exists ancient_relic jsonb');
    expect(sqlLower).toContain('create or replace function public.sanitize_ancient_relic(');
    expect(sqlLower).toContain('create or replace function public.calc_ancient_relic_power_bonus(');
    expect(sqlLower).toContain('create or replace function public.api_imprint_ancient_relic(');
    expect(sqlLower).toContain('create or replace function public.api_awaken_equipment_slot(');
    expect(sql).toContain('relic_earned_exp');
    expect(sql).toContain('overflow_exp_gained');
    expect(sql).toContain('(v_total_relic_rank * 35) + (v_active_stars * 60)');
    for (const relicId of ANCIENT_RELIC_IDS) {
      expect(sql).toContain(relicId);
    }
    const latestAwakenSqlPath = path.join(
      REPO_ROOT,
      'supabase',
      'migrations',
      '20270102180000_phase_c47_c51_sets_gear_visual_sync.sql'
    );
    const combinedSql = fs.existsSync(latestAwakenSqlPath)
      ? `${sql}\n${fs.readFileSync(latestAwakenSqlPath, 'utf8')}`
      : sql;
    const heroOrLegendEquips = Object.values(GameData.EQUIP_TEMPLATES).filter((t) => {
      const r = String(t.rarity || '').toLowerCase();
      return r === 'unique' || r === 'hero' || r === 'legend' || r === 'legendary';
    });
    expect(heroOrLegendEquips.length).toBeGreaterThan(0);
    for (const tpl of heroOrLegendEquips) {
      expect(combinedSql).toContain(`'${tpl.id}'`);
    }
  });
});
