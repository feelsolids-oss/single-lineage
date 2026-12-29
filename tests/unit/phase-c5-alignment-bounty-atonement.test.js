import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  ALIGNMENT_DEFAULT,
  ATONEMENT_NEUTRAL_CAP_SCORE,
  ATONEMENT_POINTS_PER_STEP,
  ATONEMENT_CRONIA_PER_POINT,
  CHAOS_BOUNTY_REPEAT_WINDOW_MS,
  clampAlignment,
  getAlignmentGrade5,
  getAlignmentLabel,
  encodeAlignmentPresenceCode,
  decodeAlignmentPresenceGrade,
  getAlignmentDeathExpLossRate,
  getAlignmentPotionHealBonusRate,
  getAlignmentPvpDamageMultiplier,
  getAlignmentPveDamageMultiplier,
  getAlignmentShopSurchargeMultiplier,
  calcShopSurchargedUnitPrice,
  calcShopSurchargedTotalCost,
  getSanctuaryShackleSeconds,
  calcAlignmentDeathPenalty,
  calcExpNeeded,
  calcPotionHealAmount,
  calcPvpDamage,
  computeChaosBountySettlement,
  calcMonsterAlignmentRecovery,
  evaluateAlignmentAtonement
} from '../../src/core/rules.js';
import {
  computeShopPurchaseBounds,
  createShopKeypadState,
  reduceShopKeypadState,
  computeShopPurchaseSummary
} from '../../src/core/shopPurchase.js';
import {
  PVP_DEFENSE_POLICIES,
  DEFAULT_PVP_DEFENSE_POLICY,
  sanitizeAutoSettings,
  serializeAutoSettings,
  deserializeAutoSettings
} from '../../src/core/autoSettingsStore.js';
import {
  evaluateAutoPvpFirstStrikeGuard,
  selectAutoTarget,
  evaluateAutoPvpDefenseResponse
} from '../../src/core/autoPolicy.js';
import { VALTRA_PALETTE_32 } from '../../src/ui/palette.js';

const PALETTE_32_HEX_SET = new Set(VALTRA_PALETTE_32.map((h) => h.toLowerCase()));
import {
  resolveAlignmentNameplatePalette,
  drawChaosBountyPixelEmblem
} from '../../src/game/remotePlayers.js';
import { createPresenceManager } from '../../src/net/presence.js';
import { SocialService } from '../../src/net/social.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createPhaseC5EngineHarness(classId = 'knight', level = 20) {
  if (!SoundEngine.isMuted?.()) SoundEngine.toggleMute?.();
  const logs = [];
  const state = {
    net: {
      RealtimeClient: {
        on: () => () => {},
        connectRoom: async () => ({ ok: false }),
        disconnectRoom: async () => {},
        sendMove: () => false,
        sendFx: () => false,
        sendCombat: () => false,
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
      onLog: (msg, cat) => logs.push({ msg, cat }),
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
  const loop = Object.assign(actions, createLoopDomain(ctx));

  const player = GameData.createNewCharacter('성향검증자', classId);
  player.id = 'char_self_c5';
  player.level = level;
  player.exp = Math.floor(calcExpNeeded(level) * 0.5);
  state.activeCharacterId = player.id;
  state.player = player;
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;
  player.mp = state.derivedStats.maxMp;
  entities.enterMap('ash_forest', 20, 20, true);
  state.monsters = [];
  logs.length = 0;

  return { state, actions, entities, combat, loop, player, logs };
}

describe('[Phase C5] 5단계 성향 실효 보정 · 도라 상점 할증 · 무인플레이션 현상금 · 성소 속죄 · 스마트 오토 정당방위', () => {
  afterEach(() => {
    SocialService.resetLocalSocialFallback();
    StorageService.clearSession?.();
    vi.restoreAllMocks();
  });

  it('1) 5단계 성향 경계값(0~1000), Lv.1~10 초보자 보호(0%) 및 Lv.11+ 사망 페널티(2.0%~8.0%), 성소 속박(15s/25s)을 정확히 산출해야 한다', () => {
    expect(clampAlignment(-100)).toBe(0);
    expect(clampAlignment(1500)).toBe(1000);
    expect(clampAlignment(null)).toBe(ALIGNMENT_DEFAULT);

    // 5단계 정확한 경계 판정
    expect(getAlignmentGrade5(0)).toBe('deep_chaos');
    expect(getAlignmentGrade5(149)).toBe('deep_chaos');
    expect(getAlignmentLabel(149)).toBe('심연의 혼돈');

    expect(getAlignmentGrade5(150)).toBe('chaos');
    expect(getAlignmentGrade5(299)).toBe('chaos');
    expect(getAlignmentLabel(220)).toBe('혼돈');

    expect(getAlignmentGrade5(300)).toBe('neutral');
    expect(getAlignmentGrade5(500)).toBe('neutral');
    expect(getAlignmentGrade5(699)).toBe('neutral');
    expect(getAlignmentLabel(500)).toBe('중립');

    expect(getAlignmentGrade5(700)).toBe('order');
    expect(getAlignmentGrade5(849)).toBe('order');
    expect(getAlignmentLabel(750)).toBe('질서');

    expect(getAlignmentGrade5(850)).toBe('deep_order');
    expect(getAlignmentGrade5(1000)).toBe('deep_order');
    expect(getAlignmentLabel(920)).toBe('고결한 질서');

    // Lv.1~10 초보자 보호: 모든 성향에서 사망 경험치 페널티 0% 및 레벨 다운 없음
    for (const sc of [50, 200, 500, 760, 950]) {
      expect(getAlignmentDeathExpLossRate(sc, 10)).toBe(0);
      const p10 = calcAlignmentDeathPenalty({
        level: 10,
        currentExp: 4000,
        alignmentScore: sc
      });
      expect(p10.newbieProtected).toBe(true);
      expect(p10.lostExp).toBe(0);
      expect(p10.remainExp).toBe(4000);
      expect(p10.canDropItem).toBe(false);
    }

    // Lv.11+ 등급별 사망 경험치 차감률 (2.0% / 3.5% / 5.0% / 6.5% / 8.0%) 및 성소 속박 (0 / 15 / 25s)
    const lv = 25;
    const needed25 = calcExpNeeded(lv);
    const curExp = Math.floor(needed25 * 0.5);

    const cases = [
      { score: 900, grade: 'deep_order', rate: 0.02, bps: 200, shackle: 0 },
      { score: 750, grade: 'order', rate: 0.035, bps: 350, shackle: 0 },
      { score: 500, grade: 'neutral', rate: 0.05, bps: 500, shackle: 0 },
      { score: 200, grade: 'chaos', rate: 0.065, bps: 650, shackle: 15 },
      { score: 50, grade: 'deep_chaos', rate: 0.08, bps: 800, shackle: 25 }
    ];

    for (const c of cases) {
      const pen = calcAlignmentDeathPenalty({
        level: lv,
        currentExp: curExp,
        alignmentScore: c.score
      });
      expect(pen.grade).toBe(c.grade);
      expect(pen.penaltyRate).toBe(c.rate);
      expect(pen.lostExp).toBe(Math.floor((needed25 * c.bps) / 10000));
      expect(pen.remainExp).toBe(curExp - pen.lostExp);
      expect(pen.sanctuaryShackleSec).toBe(c.shackle);
      expect(getSanctuaryShackleSeconds(c.score)).toBe(c.shackle);
      expect(pen.canDropItem).toBe(false);
    }

    // 경험치 0 하한 보호(레벨 다운 없음) 및 혼돈 사망 시 속삭임 섬 포탈 재진입 차단 확인
    const h = createPhaseC5EngineHarness('knight', 22);
    h.player.alignment = 80; // 심연의 혼돈 -> 성소 속박 25초
    h.player.exp = 10;
    h.combat.handlePlayerDeath();
    expect(h.player.level).toBe(22);
    expect(h.player.exp).toBe(0);
    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.state.actorState.sanctuaryShackleTimer).toBe(25);

    // 성소 속박 타이머 잔여 중 사냥터 포탈 진입 차단
    const blockedEnter = h.entities.enterMap('ash_forest');
    expect(blockedEnter).toBe(false);
    expect(h.player.mapId).toBe('whisper_isle');

    // 타이머 만료 후 정상 진입 허용
    h.loop.updateTimersAndBuffs(25.5);
    expect(h.state.actorState.sanctuaryShackleTimer).toBe(0);
    h.entities.enterMap('ash_forest');
    expect(h.player.mapId).toBe('ash_forest');
  });

  it('2) 물약 회복 보정(질서 +4% / 고결한 질서 +8%) 및 대인(PvP) 한정 피해 보정(혼돈 +6% / 심연의 혼돈 +10%, PvE 1.0x)이 정확해야 한다', () => {
    // 물약 효율
    expect(getAlignmentPotionHealBonusRate(900)).toBe(0.08);
    expect(getAlignmentPotionHealBonusRate(750)).toBe(0.04);
    expect(getAlignmentPotionHealBonusRate(500)).toBe(0);
    expect(getAlignmentPotionHealBonusRate(200)).toBe(0);
    expect(getAlignmentPotionHealBonusRate(50)).toBe(0);

    expect(calcPotionHealAmount(100, null, 500)).toBe(100);
    expect(calcPotionHealAmount(100, null, 750)).toBe(104);
    expect(calcPotionHealAmount(100, null, 900)).toBe(108);
    expect(calcPotionHealAmount(100, null, 100)).toBe(100);

    // PvE 배율은 전 등급 1.0 고정 (sim-balance 밴드 보호)
    for (const sc of [0, 200, 500, 750, 950]) {
      expect(getAlignmentPveDamageMultiplier(sc)).toBe(1.0);
    }

    // PvP 플레이어 대상 타격 시에만 혼돈 +6% / 심연의 혼돈 +10% 적용
    expect(getAlignmentPvpDamageMultiplier(500)).toBe(1.0);
    expect(getAlignmentPvpDamageMultiplier(750)).toBe(1.0);
    expect(getAlignmentPvpDamageMultiplier(950)).toBe(1.0);
    expect(getAlignmentPvpDamageMultiplier(200)).toBe(1.06);
    expect(getAlignmentPvpDamageMultiplier(50)).toBe(1.1);

    const basePvpDmg = calcPvpDamage({ atk: 200, def: 65, attackerAlignment: 500 }); // 200 * 0.5 * 0.7 = 70
    const chaosPvpDmg = calcPvpDamage({ atk: 200, def: 65, attackerAlignment: 200 }); // 70 * 1.06 = 74.2 -> 74
    const deepChaosPvpDmg = calcPvpDamage({ atk: 200, def: 65, attackerAlignment: 50 }); // 70 * 1.10 = 77
    expect(basePvpDmg).toBe(70);
    expect(chaosPvpDmg).toBe(74);
    expect(deepChaosPvpDmg).toBe(77);
  });

  it('3) 도라 상점 할증(1.00x / 1.20x / 1.35x) 단가·수량(1~999) 총액이 클라이언트 shopPurchase.js 와 SQL 정수 수식에서 1:1 일치해야 한다', () => {
    expect(getAlignmentShopSurchargeMultiplier(950)).toBe(1.0);
    expect(getAlignmentShopSurchargeMultiplier(750)).toBe(1.0);
    expect(getAlignmentShopSurchargeMultiplier(500)).toBe(1.0);
    expect(getAlignmentShopSurchargeMultiplier(220)).toBe(1.2);
    expect(getAlignmentShopSurchargeMultiplier(60)).toBe(1.35);

    const sqlUnitPrice = (basePrice, score) => {
      const bps = score <= 149 ? 13500n : score <= 299 ? 12000n : 10000n;
      const b = BigInt(basePrice);
      return Number(bps === 10000n ? b : (b * bps + 5000n) / 10000n);
    };

    const allShopItems = [
      ...GameData.SHOP_CATALOG.consumables.map((id) => GameData.CONSUMABLES[id]),
      ...GameData.SHOP_CATALOG.equipment.map((id) => GameData.EQUIP_TEMPLATES[id])
    ];

    for (const item of allShopItems) {
      for (const score of [900, 750, 500, 220, 60]) {
        const expectedUnit = sqlUnitPrice(item.price, score);
        expect(calcShopSurchargedUnitPrice(item.price, score)).toBe(expectedUnit);

        for (const qty of item.stackable ? [1, 7, 35, 199, 999] : [1]) {
          const bounds = computeShopPurchaseBounds({
            item,
            player: {
              classId: 'knight',
              alignment: score,
              cur: 50_000_000,
              gold: 50_000_000,
              equipment: { weapon: null, helm: null, armor: null, sub: null },
              consumables: {},
              bagEquips: []
            }
          });
          expect(bounds.unitPrice).toBe(expectedUnit);
          expect(bounds.isSurcharged).toBe(score < 300);

          let kp = createShopKeypadState(bounds, { initialQty: qty });
          if (item.stackable && qty > 1) {
            kp = reduceShopKeypadState({ qty, isFresh: false, clamped: false }, { type: 'SYNC_BOUNDS' }, bounds);
          }
          const summary = computeShopPurchaseSummary(kp, bounds);
          expect(summary.qty).toBe(qty);
          expect(summary.totalCost).toBe(expectedUnit * qty);
          expect(summary.totalCost).toBe(calcShopSurchargedTotalCost(item.price, qty, score));
        }
      }
    }

    // 보유 크로니아 구매 상한도 할증 단가 기준으로 정확히 제한되어야 함 (red_potion 45 -> 심연의 혼돈 61, 1000 크로니아 -> 16개)
    const deepChaosBounds = computeShopPurchaseBounds({
      item: GameData.CONSUMABLES.red_potion,
      player: {
        classId: 'knight',
        alignment: 50,
        cur: 1000,
        gold: 1000,
        consumables: {},
        bagEquips: []
      }
    });
    expect(deepChaosBounds.baseUnitPrice).toBe(45);
    expect(deepChaosBounds.unitPrice).toBe(61);
    expect(deepChaosBounds.surchargePct).toBe(35);
    expect(deepChaosBounds.maxAffordableQty).toBe(16);
  });

  it('4) 혼돈 현상금 정산: 0 크로니아 무발행, 징수 상한(3,000/6,000), 20% 세금 영구 소각 + 80% 지급(자전거래 순손실), 10분 반복 처치 차단, 정당 집행 무페널티 검증', async () => {
    // 4-a) 보유 크로니아 0인 심연의 혼돈 처치 -> 징수 0, 지급 0, 소각 0 (무인플레이션)
    const zeroCurRes = computeChaosBountySettlement({
      killerAlignment: 500,
      victimAlignment: 40,
      victimLevel: 30,
      victimCur: 0
    });
    expect(zeroCurRes.isJustExecution).toBe(true);
    expect(zeroCurRes.collectedCronia).toBe(0);
    expect(zeroCurRes.killerPayout).toBe(0);
    expect(zeroCurRes.taxBurned).toBe(0);
    expect(zeroCurRes.alignmentDelta).toBe(65); // 정당 집행: 하락 페널티 0, 소폭 질서 회복

    // 4-b) 혼돈(3%, 상한 3,000) 및 심연의 혼돈(5%, 상한 6,000) 상한 캡 및 80% 지급 + 20% 소각
    const chaosCapRes = computeChaosBountySettlement({
      killerAlignment: 680,
      victimAlignment: 200,
      victimLevel: 35,
      victimCur: 500_000
    });
    expect(chaosCapRes.collectedCronia).toBe(3000);
    expect(chaosCapRes.killerPayout).toBe(2400);
    expect(chaosCapRes.taxBurned).toBe(600);
    expect(chaosCapRes.netCurrencyDelta).toBe(-600);
    expect(chaosCapRes.killerNextAlignment).toBe(730); // 중립 -> 질서 회복

    const deepChaosCapRes = computeChaosBountySettlement({
      killerAlignment: 500,
      victimAlignment: 20,
      victimLevel: 45,
      victimCur: 500_000
    });
    expect(deepChaosCapRes.collectedCronia).toBe(6000);
    expect(deepChaosCapRes.killerPayout).toBe(4800);
    expect(deepChaosCapRes.taxBurned).toBe(1200);
    expect(deepChaosCapRes.netCurrencyDelta).toBe(-1200);

    // 소액 징수에서도 항상 세금 >= 1 소각되어 부캐 자전거래는 반드시 순손실(< 0)
    const tinyRes = computeChaosBountySettlement({
      killerAlignment: 500,
      victimAlignment: 50,
      victimLevel: 15,
      victimCur: 40 // 5% = 2 -> payout 1, tax 1
    });
    expect(tinyRes.collectedCronia).toBe(2);
    expect(tinyRes.killerPayout).toBe(1);
    expect(tinyRes.taxBurned).toBe(1);
    expect(tinyRes.killerPayout).toBeLessThan(tinyRes.collectedCronia);

    // 4-c) 비적대(중립/질서/고결한 질서) 부당 PK 시 현상금 0 + 큰 폭 혼돈 하락
    const unjustOrderPk = computeChaosBountySettlement({
      killerAlignment: 500,
      victimAlignment: 780,
      victimLevel: 25,
      victimCur: 100_000
    });
    expect(unjustOrderPk.isJustExecution).toBe(false);
    expect(unjustOrderPk.collectedCronia).toBe(0);
    expect(unjustOrderPk.killerPayout).toBe(0);
    expect(unjustOrderPk.alignmentDelta).toBe(-300);
    expect(unjustOrderPk.killerNextAlignment).toBe(200); // 중립(500) -> 혼돈(200)

    // 4-d) 동일 공격자-피격자 10분 이내 반복 처치 시 현상금 및 성향 보상 모두 0 차단
    SocialService.registerLocalCharacter({
      id: 'killer_1',
      name: '집행관',
      room_code: '1234',
      zone_id: 'ash_forest',
      level: 30,
      hp: 500,
      max_hp: 500,
      atk: 400,
      def: 40,
      cur: 1000,
      alignment_score: 500
    });
    SocialService.registerLocalCharacter({
      id: 'bandit_1',
      name: '무법자',
      room_code: '1234',
      zone_id: 'ash_forest',
      level: 28,
      hp: 30,
      max_hp: 300,
      atk: 80,
      def: 10,
      cur: 100_000,
      alignment_score: 100 // 심연의 혼돈 (5% -> 5,000 징수: 4,000 지급 + 1,000 소각)
    });

    const t0 = 1_700_000_000_000;
    const kill1 = await SocialService.attackPlayer(
      { targetCharacterId: 'bandit_1', attackerZone: 'ash_forest', targetZone: 'ash_forest' },
      { offline: true, actorId: 'killer_1', nowMs: t0 }
    );
    expect(kill1.ok).toBe(true);
    expect(kill1.killed).toBe(true);
    expect(kill1.is_just_execution).toBe(true);
    expect(kill1.repeat_kill_blocked).toBe(false);
    expect(kill1.bounty_collected).toBe(5000);
    expect(kill1.bounty_payout).toBe(4000);
    expect(kill1.bounty_tax_burned).toBe(1000);
    expect(kill1.attacker_alignment).toBe(565);

    // 피격자가 다시 사냥터로 나와 5분(< 10분) 만에 동일 공격자에게 재처치됨 -> 현상금 0, 성향 보상 0
    SocialService.registerLocalCharacter({
      id: 'bandit_1',
      name: '무법자',
      room_code: '1234',
      zone_id: 'ash_forest',
      level: 28,
      hp: 20,
      max_hp: 300,
      atk: 80,
      def: 10,
      cur: 95_000,
      alignment_score: 100
    });
    const kill2 = await SocialService.attackPlayer(
      { targetCharacterId: 'bandit_1', attackerZone: 'ash_forest', targetZone: 'ash_forest' },
      { offline: true, actorId: 'killer_1', nowMs: t0 + 5 * 60 * 1000 }
    );
    expect(kill2.ok).toBe(true);
    expect(kill2.killed).toBe(true);
    expect(kill2.repeat_kill_blocked).toBe(true);
    expect(kill2.bounty_collected).toBe(0);
    expect(kill2.bounty_payout).toBe(0);
    expect(kill2.attacker_alignment_delta).toBe(0);
    expect(kill2.attacker_alignment).toBe(565);

    // 10분 경과 후에는 정상 정산 재개
    SocialService.registerLocalCharacter({
      id: 'bandit_1',
      name: '무법자',
      room_code: '1234',
      zone_id: 'ash_forest',
      level: 28,
      hp: 20,
      max_hp: 300,
      atk: 80,
      def: 10,
      cur: 80_000,
      alignment_score: 100
    });
    const kill3 = await SocialService.attackPlayer(
      { targetCharacterId: 'bandit_1', attackerZone: 'ash_forest', targetZone: 'ash_forest' },
      { offline: true, actorId: 'killer_1', nowMs: t0 + 5 * 60 * 1000 + CHAOS_BOUNTY_REPEAT_WINDOW_MS + 1000 }
    );
    expect(kill3.repeat_kill_blocked).toBe(false);
    expect(kill3.bounty_collected).toBe(4000);
    expect(kill3.bounty_payout).toBe(3200);
    expect(kill3.bounty_tax_burned).toBe(800);

    // 몬스터 레벨 비례 자연 회복도 단조 증가
    const rLow = calcMonsterAlignmentRecovery({ currentScore: 200, monsterLevel: 3, isBoss: false });
    const rHigh = calcMonsterAlignmentRecovery({ currentScore: 200, monsterLevel: 45, isBoss: false });
    const rBoss = calcMonsterAlignmentRecovery({ currentScore: 200, monsterLevel: 45, isBoss: true });
    expect(rHigh.gain).toBeGreaterThan(rLow.gain);
    expect(rBoss.gain).toBeGreaterThan(rHigh.gain);
  });

  it('5) 속삭임 섬 [속죄 기원]: 사냥터 차단, 중립(300점) 상한 클램프, 중립 이상 질서 매수 차단 및 RPC 실패 시 무증상 로컬 폴백 금지를 지켜야 한다', async () => {
    // 5-a) 사냥터(ash_forest)에서는 거부
    const outOfSanctuary = evaluateAlignmentAtonement({
      alignmentScore: 180,
      steps: 2,
      currentCur: 50_000,
      mapId: 'ash_forest'
    });
    expect(outOfSanctuary.canAtone).toBe(false);
    expect(outOfSanctuary.code).toBe('NOT_IN_SANCTUARY');

    // 5-b) 중립(300, 500) 및 질서(750, 900) 상태에서는 돈으로 질서 성향 매수 불가
    for (const sc of [300, 500, 750, 900]) {
      const blocked = evaluateAlignmentAtonement({
        alignmentScore: sc,
        steps: 1,
        currentCur: 100_000,
        mapId: 'whisper_isle'
      });
      expect(blocked.canAtone).toBe(false);
      expect(blocked.code).toBe('ALREADY_NEUTRAL_OR_ABOVE');
    }

    // 5-c) 혼돈(290점) 상태에서 10단계를 요청해도 정확히 중립 경계(300점, +10점)까지만 클램프·과금
    const clampedAtone = evaluateAlignmentAtonement({
      alignmentScore: 290,
      steps: 10,
      currentCur: 10_000,
      mapId: 'whisper_isle'
    });
    expect(clampedAtone.canAtone).toBe(true);
    expect(clampedAtone.effectiveSteps).toBe(1);
    expect(clampedAtone.recoveredPoints).toBe(10);
    expect(clampedAtone.nextScore).toBe(ATONEMENT_NEUTRAL_CAP_SCORE);
    expect(clampedAtone.croniaCost).toBe(10 * ATONEMENT_CRONIA_PER_POINT);
    expect(clampedAtone.clearsChaos).toBe(true);

    // 5-d) combat.atoneAlignment: dirty 진행도 선플러시 후 RPC 실패 시 로컬 상태 무증상 덮어쓰기 금지
    const h = createPhaseC5EngineHarness('knight', 24);
    h.entities.enterMap('whisper_isle', undefined, undefined, true);
    h.player.alignment = 200;
    h.player.cur = 20_000;
    h.player.gold = 20_000;
    h.state.actorState.sanctuaryShackleTimer = 15;

    vi.spyOn(SessionManager, 'getToken').mockReturnValue('tok_test_c5');
    const saveSpy = vi.spyOn(h.actions, 'saveCurrentCharacter').mockResolvedValue({ ok: true });
    const atoneRpcSpy = vi
      .spyOn(StorageService, 'atoneAlignment')
      .mockResolvedValueOnce({ ok: false, code: 'NETWORK_ERROR', error: '서버 통신 실패' });

    const failRes = await h.combat.atoneAlignment(2);
    expect(failRes.ok).toBe(false);
    expect(h.player.alignment).toBe(200); // 무증상 로컬 덮어쓰기 금지!
    expect(h.player.cur).toBe(20_000);
    expect(h.state.actorState.sanctuaryShackleTimer).toBe(15);

    // 서버 권위 RPC 성공 시에만 중립(300) 반영 및 성소 속박 해제
    atoneRpcSpy.mockResolvedValueOnce({
      ok: true,
      effective_steps: 4,
      previous_score: 200,
      alignment_score: 300,
      recovered_points: 100,
      burned_cur: 100 * ATONEMENT_CRONIA_PER_POINT,
      cur: 20_000 - 100 * ATONEMENT_CRONIA_PER_POINT,
      tier: 'neutral',
      grade: 'neutral',
      grade_label: '중립',
      clears_chaos: true
    });
    vi.spyOn(SessionManager, 'callAuthedRpc').mockResolvedValue({
      ok: true,
      character: {
        id: h.player.id,
        level: 24,
        exp: h.player.exp,
        cur: 15_000,
        warehouse_cur: 0,
        stat_points: 0,
        power_score: 500,
        last_map: 'whisper_isle',
        zone_id: 'whisper_isle',
        unlocked_skills: []
      },
      alignment: 300,
      items: [],
      warehouse: []
    });

    const okRes = await h.combat.atoneAlignment(4);
    expect(saveSpy).toHaveBeenCalled();
    expect(okRes.ok).toBe(true);
    expect(h.player.alignment).toBe(300);
    expect(h.player.cur).toBe(15_000);
    expect(h.state.actorState.sanctuaryShackleTimer).toBe(0);
  });

  it('6) 오토 비선공 가드, autoSettingsStore.v1 하위 호환 및 피습 시 movementScrolls.js 속삭임 귀환 서 긴급 귀환·폴백 연동 검증', () => {
    // 6-a) 비선공 가드: 질서/중립/혼돈 플레이어가 후보 배열에 섞여 있어도 오토는 절대 선공하지 않고 몬스터만 선택
    const orderPeer = { character_id: 'peer_order', name: '성기사', classId: 'knight', alignment: 860, x: 10.5, y: 10.5, hp: 500 };
    const neutralPeer = { character_id: 'peer_neutral', name: '방랑자', classId: 'elf', alignment: 500, x: 10.2, y: 10.2, hp: 400 };
    const mob = { uid: 'mob_orc_1', tpl: GameData.MONSTERS.orc_warrior, x: 14, y: 14, hp: 180 };

    expect(evaluateAutoPvpFirstStrikeGuard(orderPeer)).toMatchObject({
      allowed: false,
      isPlayer: true,
      isNonHostilePlayer: true,
      reason: 'NON_HOSTILE_PLAYER_PROTECTED'
    });
    expect(evaluateAutoPvpFirstStrikeGuard(neutralPeer)).toMatchObject({
      allowed: false,
      isPlayer: true,
      isNonHostilePlayer: true
    });

    const picked = selectAutoTarget({
      player: { x: 10, y: 10, level: 20 },
      monsters: [neutralPeer, orderPeer, mob]
    });
    expect(picked.target).toBe(mob);

    const onlyPlayersPicked = selectAutoTarget({
      player: { x: 10, y: 10, level: 20 },
      monsters: [neutralPeer, orderPeer]
    });
    expect(onlyPlayersPicked.target).toBeNull();

    // 6-b) autoSettingsStore (valtra.autoSettings.v1) 하위 호환 및 pvpDefensePolicy 직렬화 왕복
    expect(PVP_DEFENSE_POLICIES).toEqual(['emergency_return', 'self_defense', 'ignore']);
    expect(sanitizeAutoSettings(null).pvpDefensePolicy).toBe(DEFAULT_PVP_DEFENSE_POLICY);
    expect(sanitizeAutoSettings({ pvpDefensePolicy: 'invalid_mode' }).pvpDefensePolicy).toBe('emergency_return');

    const rawSaved = serializeAutoSettings({ pvpDefensePolicy: 'self_defense', autoPotionPct: 65 });
    const restored = deserializeAutoSettings(rawSaved);
    expect(restored.pvpDefensePolicy).toBe('self_defense');
    expect(restored.autoPotionPct).toBe(65);

    // 6-c) 피습 대응 의사결정 + 실제 엔진 틱에서 movementScrolls.js 속삭임 귀환 서 즉시 귀환 검증
    const h = createPhaseC5EngineHarness('elf', 22);
    h.entities.enterMap('ash_forest', 22, 22, true);
    h.state.actorState.autoHunt = true;
    h.player.autoSettings.pvpDefensePolicy = 'emergency_return';
    h.player.consumables.whisper_return_scroll = 2;
    h.player.consumables.random_leap_scroll = 1;

    const reactReturn = h.loop.handleAutoPvpDefenseReaction({
      attackerId: 'pk_attacker_1',
      attackerName: '약탈자',
      killed: false
    });
    expect(reactReturn.action).toBe('emergency_return');
    expect(reactReturn.scrollItemId).toBe('whisper_return_scroll');
    expect(h.player.mapId).toBe('whisper_isle');
    expect(h.player.consumables.whisper_return_scroll).toBe(1);

    // 귀환 서 미보유 시: 무작위 도약 서 이탈 -> 도약 서도 없으면 정당방위 반격 폴백
    const fallbackLeap = evaluateAutoPvpDefenseResponse({
      autoHunt: true,
      hp: 200,
      mapId: 'ash_forest',
      attackerId: 'pk_attacker_1',
      selfId: 'char_self_c5',
      settings: { pvpDefensePolicy: 'emergency_return' },
      consumables: { whisper_return_scroll: 0, return_scroll: 0, random_leap_scroll: 2 },
      cooldowns: { leapScrollCd: 0 }
    });
    expect(fallbackLeap.action).toBe('evade_leap');
    expect(fallbackLeap.scrollItemId).toBe('random_leap_scroll');

    const fallbackCounter = evaluateAutoPvpDefenseResponse({
      autoHunt: true,
      hp: 200,
      mapId: 'ash_forest',
      attackerId: 'pk_attacker_1',
      selfId: 'char_self_c5',
      settings: { pvpDefensePolicy: 'emergency_return' },
      consumables: { whisper_return_scroll: 0, return_scroll: 0, random_leap_scroll: 0 }
    });
    expect(fallbackCounter.action).toBe('counter_attack');
    expect(fallbackCounter.targetAttackerId).toBe('pk_attacker_1');

    // ignore 모드는 스크롤 소비·반격 모두 0건
    const ignoreRes = evaluateAutoPvpDefenseResponse({
      autoHunt: true,
      hp: 200,
      mapId: 'ash_forest',
      attackerId: 'pk_attacker_1',
      selfId: 'char_self_c5',
      settings: { pvpDefensePolicy: 'ignore' },
      consumables: { whisper_return_scroll: 5 }
    });
    expect(ignoreRes.action).toBe('ignore');
    expect(ignoreRes.scrollItemId).toBeNull();
  });

  it('7) 32색 고정 팔레트(VALTRA_PALETTE_32) 이름표·현상금 인장 준수 및 Presence 5초 트레일링 쓰로틀 보존 검증', async () => {
    vi.useFakeTimers();
    try {
      for (const code of ['DO', 'OR', 'NE', 'CH', 'DC']) {
        const grade = decodeAlignmentPresenceGrade(code);
        expect(encodeAlignmentPresenceCode(grade)).toBe(code);
        const pal = resolveAlignmentNameplatePalette(code);
        expect(PALETTE_32_HEX_SET.has(pal.textColor.toLowerCase())).toBe(true);
        expect(PALETTE_32_HEX_SET.has(pal.subColor.toLowerCase())).toBe(true);
        expect(PALETTE_32_HEX_SET.has(pal.pillBgColor.toLowerCase())).toBe(true);
        expect(PALETTE_32_HEX_SET.has(pal.bountyOuterColor.toLowerCase())).toBe(true);
        expect(PALETTE_32_HEX_SET.has(pal.bountyCoreColor.toLowerCase())).toBe(true);
        expect(pal.hasBountyMark).toBe(code === 'CH' || code === 'DC');

        // 현상금 픽셀 인장 드로우 시 사용되는 모든 fillStyle 이 VALTRA_PALETTE_32 에 속하는지 검증
        const usedColors = [];
        const mockCtx = {
          _fill: '#000000',
          set fillStyle(v) {
            this._fill = String(v).toLowerCase();
            usedColors.push(this._fill);
          },
          get fillStyle() {
            return this._fill;
          },
          fillRect: () => {}
        };
        drawChaosBountyPixelEmblem(mockCtx, 10, 10, pal);
        if (pal.hasBountyMark) {
          expect(usedColors.length).toBeGreaterThan(0);
          for (const c of usedColors) {
            expect(PALETTE_32_HEX_SET.has(c)).toBe(true);
          }
        } else {
          expect(usedColors).toHaveLength(0);
        }
      }

      // PresenceManager 5초 트레일링 쓰로틀 보존 + 경량 align 코드 편승 확인
      const trackedPayloads = [];
      const mockRt = {
        on: () => () => {},
        getCurrentMapId: () => 'ash_forest',
        getPresenceState: () => ({}),
        trackPresence: async (p) => {
          trackedPayloads.push(p);
          return true;
        },
        disconnectRoom: () => {}
      };
      const pm = createPresenceManager(mockRt);
      pm.attach({
        roomCode: '1234',
        mapId: 'ash_forest',
        characterId: 'hero_1',
        initialProfile: { name: '검증자', align: 'NE', x: 10, y: 10 }
      });
      expect(trackedPayloads).toHaveLength(1);
      expect(trackedPayloads[0].align).toBe('NE');

      // 1초 뒤 성향 변동(NE -> CH) 연속 호출 -> 즉시 중복 송신하지 않고 5초 윈도우 끝에 1회만 트레일링 송신
      vi.advanceTimersByTime(1000);
      await pm.updateState({ align: 'CH', x: 11, y: 10 });
      await pm.updateState({ align: 'DC', x: 12, y: 10 });
      expect(trackedPayloads).toHaveLength(1);

      vi.advanceTimersByTime(4100);
      expect(trackedPayloads).toHaveLength(2);
      expect(trackedPayloads[1].align).toBe('DC');
      pm.detach();
    } finally {
      vi.useRealTimers();
    }

    // 최신 마이그레이션 SQL에 C2/C3/C5 필수 요소가 모두 보존되어 있는지 정적 확인
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20261229093000_phase_c5_alignment_bounty_atonement.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('whisper_return_scroll');
    expect(sql).toContain('random_leap_scroll');
    expect(sql).toContain('holy_water');
    expect(sql).toContain('api_atone_alignment');
    expect(sql).toContain("interval '10 minutes'");
  });
});
