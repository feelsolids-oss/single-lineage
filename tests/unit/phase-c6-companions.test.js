import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import {
  SOUL_BOND_STONE_ID,
  DEFAULT_COMPANION_SUMMON_SEC,
  COMPANION_IDS,
  COMPANION_UNLOCK_CODES,
  COMPANION_SELECT_CODES,
  COMPANION_SUMMON_CODES,
  sanitizeUnlockedCompanions,
  normalizeActiveCompanionId,
  resolvePresenceCompanionId,
  evaluateCompanionContractUnlock,
  evaluateSelectActiveCompanion,
  evaluateSoulBondSummon,
  tickCompanionSummonTimer,
  computeCompanionAuraModifiers,
  applyCompanionTelegraphReduction,
  computeCompanionAssistDamage,
  evaluateCompanionAssistStrike,
  evaluateAutoCompanionSummon
} from '../../src/core/companions.js';
import { decideAutoActions } from '../../src/core/autoPolicy.js';
import {
  sanitizeAutoSettings,
  serializeAutoSettings,
  deserializeAutoSettings,
  loadStoredAutoSettings,
  saveStoredAutoSettings
} from '../../src/core/autoSettingsStore.js';
import { calcShopSurchargedUnitPrice } from '../../src/core/rules.js';
import { computeShopPurchaseBounds } from '../../src/core/shopPurchase.js';
import { buildSaveSignature } from '../../src/core/saveGate.js';
import { VALTRA_PALETTE_32, isPaletteHex } from '../../src/ui/palette.js';
import {
  drawProceduralCompanion,
  drawCompanionAssistEffect
} from '../../src/ui/companionSprites.js';
import {
  resolveCompanionModalSplit
} from '../../src/ui/companionPanel.js';
import { buildAutoPolicyPanelHtml } from '../../src/ui/autoPolicyPanel.js';
import { createPresenceManager } from '../../src/net/presence.js';
import { createRemotePlayersTracker } from '../../src/game/remotePlayers.js';
import { StorageService } from '../../src/net/storage.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PALETTE_HEX_SET = new Set(VALTRA_PALETTE_32.map((h) => h.toLowerCase()));

function createPhaseC6Harness({
  classId = 'knight',
  level = 38,
  peerCount = 1,
  handoffState = 'IDLE'
} = {}) {
  if (!SoundEngine.isMuted?.()) SoundEngine.toggleMute?.();
  const txCounters = {
    move: 0,
    fx: 0,
    combat: 0,
    state: 0,
    presenceUpdate: 0,
    combatPackets: [],
    presencePayloads: []
  };

  const onlinePeers =
    peerCount > 1
      ? [
          {
            character_id: 'peer_host_1',
            name: '원격호스트',
            classId: 'elf',
            level: 40,
            map: 'ash_forest',
            x: 19,
            y: 19,
            joinedAt: 9500,
            lastSeenAt: 10000
          }
        ]
      : [];

  const state = {
    mapEnteredAt: 5000,
    net: {
      RealtimeClient: {
        on: () => () => {},
        connectRoom: async () => ({ ok: true }),
        disconnectRoom: async () => {},
        isConnected: () => peerCount > 1,
        getCurrentMapId: () => state.player?.mapId || 'ash_forest',
        getHandoffState: () => handoffState,
        sendMove: () => {
          txCounters.move += 1;
          return true;
        },
        flushPriorityEvent: () => {
          txCounters.move += 1;
          return true;
        },
        sendFx: () => {
          txCounters.fx += 1;
          return true;
        },
        sendCombat: (pkt) => {
          txCounters.combat += 1;
          txCounters.combatPackets.push(pkt);
          return true;
        },
        sendState: (pkt) => {
          txCounters.state += 1;
          txCounters.combatPackets.push(pkt);
          return true;
        },
        getMetrics: () => ({
          connected: peerCount > 1,
          status: peerCount > 1 ? 'ONLINE' : 'IDLE',
          txPerSec: 0,
          rxPerSec: 0,
          p50Ms: 0,
          p95Ms: 0
        })
      },
      PresenceManager: {
        attach: () => {},
        detach: () => {},
        updateState: (meta) => {
          txCounters.presenceUpdate += 1;
          txCounters.presencePayloads.push(meta);
          return true;
        },
        onChange: () => () => {},
        getOnlineList: () => onlinePeers,
        getOnlineCount: () => Math.max(1, peerCount)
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
  const loop = Object.assign(actions, createLoopDomain(ctx));

  const player = GameData.createNewCharacter('동행검증자', classId);
  player.id = 'char_self_c6';
  player.level = level;
  state.activeCharacterId = player.id;
  state.player = player;
  combat.recalcStats();
  player.hp = state.derivedStats.maxHp;
  player.mp = state.derivedStats.maxMp;

  return { state, actions, entities, combat, loop, player, txCounters };
}

describe('[Phase C6] 1인 1슬롯 사역마·원소 정령 동행 계약·소환·오토 유지·패킷 0건 통합 검증', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) 동행체 4종·계약석 4종·영혼 결속석 스키마, 해금·장착 검증, 600초 타이머 만료, 오라 및 보조 타격 수식 검증', () => {
    expect(GameData.COMPANIONS).toHaveLength(4);
    expect(COMPANION_IDS).toEqual([
      'ash_wolf_familiar',
      'abyss_bone_sentinel',
      'verdant_wind_spirit',
      'hellfire_ember_spirit'
    ]);

    // 영혼 결속석 도라 상점 카탈로그 등록 및 C5 혼돈 할증(+20% / +35%) 자동 호환 확인
    const stone = GameData.ITEMS[SOUL_BOND_STONE_ID];
    expect(stone).toBeTruthy();
    expect(stone.name).toBe('영혼 결속석');
    expect(stone.duration).toBe(600);
    expect(stone.bound).toBe(false);
    expect(GameData.SHOP_CATALOG.consumables).toContain(SOUL_BOND_STONE_ID);

    const chaosBounds = computeShopPurchaseBounds({
      item: stone,
      player: {
        classId: 'knight',
        alignment: 200, // 혼돈 (+20%)
        cur: 100_000,
        consumables: {},
        bagEquips: []
      }
    });
    expect(chaosBounds.unitPrice).toBe(calcShopSurchargedUnitPrice(stone.price, 200));
    expect(chaosBounds.surchargePct).toBe(20);

    // 계약석 4종은 습득 전 비귀속(bound: false)으로서 거래·우편·결의단 창고 이동 가능
    for (const comp of GameData.COMPANIONS) {
      const contract = GameData.ITEMS[comp.contractItemId];
      expect(contract).toBeTruthy();
      expect(contract.bound).toBe(false);
      expect(contract.companionId).toBe(comp.id);
    }

    // 해금 판정: 미보유 거부 -> 정상 가능 -> 기해금 거부(소모 방지) -> 무효 계약석 거부
    const player = {
      unlockedCompanions: [],
      activeCompanionId: null,
      companionSummonRemainingSec: 0,
      consumables: { contract_ash_wolf: 0, soul_bond_stone: 2 }
    };

    expect(
      evaluateCompanionContractUnlock({
        contractItemId: 'contract_ash_wolf',
        player,
        itemsById: GameData.ITEMS,
        companionsById: GameData.COMPANIONS_BY_ID
      })
    ).toMatchObject({ allowed: false, code: COMPANION_UNLOCK_CODES.CONTRACT_NOT_OWNED });

    player.consumables.contract_ash_wolf = 1;
    expect(
      evaluateCompanionContractUnlock({
        contractItemId: 'contract_ash_wolf',
        player,
        itemsById: GameData.ITEMS,
        companionsById: GameData.COMPANIONS_BY_ID
      })
    ).toMatchObject({
      allowed: true,
      code: COMPANION_UNLOCK_CODES.OK,
      companionId: 'ash_wolf_familiar'
    });

    player.unlockedCompanions = ['ash_wolf_familiar', 'verdant_wind_spirit'];
    expect(
      evaluateCompanionContractUnlock({
        contractItemId: 'contract_ash_wolf',
        player,
        itemsById: GameData.ITEMS,
        companionsById: GameData.COMPANIONS_BY_ID
      })
    ).toMatchObject({ allowed: false, code: COMPANION_UNLOCK_CODES.ALREADY_UNLOCKED });

    expect(
      evaluateCompanionContractUnlock({
        contractItemId: 'invalid_contract_xyz',
        player,
        itemsById: GameData.ITEMS,
        companionsById: GameData.COMPANIONS_BY_ID
      })
    ).toMatchObject({ allowed: false, code: COMPANION_UNLOCK_CODES.INVALID_CONTRACT });

    // 장착 판정: 미해금 동행 장착 차단, 해금 동행 장착 및 해제 허용
    expect(
      evaluateSelectActiveCompanion({
        companionId: 'hellfire_ember_spirit',
        unlockedCompanions: player.unlockedCompanions,
        companionsById: GameData.COMPANIONS_BY_ID
      })
    ).toMatchObject({ allowed: false, code: COMPANION_SELECT_CODES.NOT_UNLOCKED });

    const selOk = evaluateSelectActiveCompanion({
      companionId: 'ash_wolf_familiar',
      unlockedCompanions: player.unlockedCompanions,
      companionsById: GameData.COMPANIONS_BY_ID
    });
    expect(selOk).toMatchObject({
      allowed: true,
      code: COMPANION_SELECT_CODES.OK,
      activeCompanionId: 'ash_wolf_familiar'
    });
    player.activeCompanionId = selOk.activeCompanionId;

    // 미소환(remainSec=0) 상태에서는 오라 보정 및 Presence companionId 모두 비활성(0 / null)
    expect(resolvePresenceCompanionId(player, GameData.COMPANIONS_BY_ID)).toBeNull();
    expect(computeCompanionAuraModifiers(player, GameData.COMPANIONS_BY_ID).active).toBe(false);
    expect(computeCompanionAuraModifiers(player, GameData.COMPANIONS_BY_ID).moveSpeedBonus).toBe(0);

    // 영혼 결속석 소환 -> 600초 활성 + 오라 적용 + 타이머 차감 및 만료 시 오라 해제
    const sumEval = evaluateSoulBondSummon({
      player,
      companionsById: GameData.COMPANIONS_BY_ID,
      itemsById: GameData.ITEMS
    });
    expect(sumEval).toMatchObject({
      canSummon: true,
      code: COMPANION_SUMMON_CODES.OK,
      durationSec: DEFAULT_COMPANION_SUMMON_SEC,
      stoneStockAfter: 1
    });
    player.companionSummonRemainingSec = sumEval.nextRemainSec;
    player.consumables.soul_bond_stone = sumEval.stoneStockAfter;

    expect(resolvePresenceCompanionId(player, GameData.COMPANIONS_BY_ID)).toBe('ash_wolf_familiar');
    const wolfAura = computeCompanionAuraModifiers(player, GameData.COMPANIONS_BY_ID);
    expect(wolfAura.active).toBe(true);
    expect(wolfAura.moveSpeedBonus).toBeCloseTo(0.04, 5);
    expect(wolfAura.atkSpeedBonus).toBeCloseTo(0.03, 5);

    // 심연 해골 파수꾼 보스 장판 피해 감쇄(-8%) 검증
    const bonePlayer = {
      unlockedCompanions: ['abyss_bone_sentinel'],
      activeCompanionId: 'abyss_bone_sentinel',
      companionSummonRemainingSec: 300
    };
    const boneAura = computeCompanionAuraModifiers(bonePlayer, GameData.COMPANIONS_BY_ID);
    expect(boneAura.defBonus).toBe(4);
    expect(applyCompanionTelegraphReduction(200, boneAura)).toBe(184);

    // 보조 타격 주기 및 피해량 검증
    const rawAssist = computeCompanionAssistDamage({
      companion: GameData.COMPANIONS_BY_ID.ash_wolf_familiar,
      ownerAtk: 120,
      ownerLevel: 40,
      targetDef: 25
    });
    expect(rawAssist).toBeGreaterThan(10);
    expect(rawAssist).toBeLessThan(40); // 절제된 보조 기여폭 유지

    const strike1 = evaluateCompanionAssistStrike({
      player,
      companionsById: GameData.COMPANIONS_BY_ID,
      ownerAtk: 120,
      ownerLevel: 40,
      targetDef: 25,
      assistCooldownSec: 0
    });
    expect(strike1.triggered).toBe(true);
    expect(strike1.damage).toBe(rawAssist);
    expect(strike1.nextCooldownSec).toBeCloseTo(2.5, 5);

    // 쿨다운 미충족 시 미발동
    const strikeCooling = evaluateCompanionAssistStrike({
      player,
      companionsById: GameData.COMPANIONS_BY_ID,
      ownerAtk: 120,
      ownerLevel: 40,
      targetDef: 25,
      assistCooldownSec: 1.2
    });
    expect(strikeCooling.triggered).toBe(false);
    expect(strikeCooling.damage).toBe(0);

    // 타이머 차감 및 만료 시 오라/Presence 즉시 비활성화
    const midTick = tickCompanionSummonTimer({
      remainSec: player.companionSummonRemainingSec,
      dt: 250,
      activeCompanionId: player.activeCompanionId,
      unlockedCompanions: player.unlockedCompanions,
      companionsById: GameData.COMPANIONS_BY_ID
    });
    expect(midTick.remainSec).toBe(350);
    expect(midTick.expired).toBe(false);

    const endTick = tickCompanionSummonTimer({
      remainSec: midTick.remainSec,
      dt: 360,
      activeCompanionId: player.activeCompanionId,
      unlockedCompanions: player.unlockedCompanions,
      companionsById: GameData.COMPANIONS_BY_ID
    });
    expect(endTick.remainSec).toBe(0);
    expect(endTick.expired).toBe(true);
    player.companionSummonRemainingSec = endTick.remainSec;
    expect(resolvePresenceCompanionId(player, GameData.COMPANIONS_BY_ID)).toBeNull();
    expect(computeCompanionAuraModifiers(player, GameData.COMPANIONS_BY_ID).active).toBe(false);
  });

  it('2) autoPolicy 비안전지대 자동 재소환 · 속삭임 섬 안전지대 미발동 가드 · autoSettingsStore C2~C5 하위 호환 검증', () => {
    // 2-a) 순수 함수 레벨: 사냥터(inSafeZone: false) 만료 시 자동 소환 vs 속삭임 섬(inSafeZone: true) 0건
    const fieldVerdict = evaluateAutoCompanionSummon({
      autoHunt: true,
      inSafeZone: false,
      autoSummonCompanion: true,
      activeCompanionId: 'verdant_wind_spirit',
      unlockedCompanions: ['verdant_wind_spirit'],
      remainSec: 0,
      soulBondStoneStock: 3,
      companionsById: GameData.COMPANIONS_BY_ID
    });
    expect(fieldVerdict).toMatchObject({
      shouldSummon: true,
      itemId: SOUL_BOND_STONE_ID,
      companionId: 'verdant_wind_spirit'
    });

    const safeZoneVerdict = evaluateAutoCompanionSummon({
      autoHunt: true,
      inSafeZone: true,
      autoSummonCompanion: true,
      activeCompanionId: 'verdant_wind_spirit',
      unlockedCompanions: ['verdant_wind_spirit'],
      remainSec: 0,
      soulBondStoneStock: 3,
      companionsById: GameData.COMPANIONS_BY_ID
    });
    expect(safeZoneVerdict).toMatchObject({
      shouldSummon: false,
      reason: 'SAFE_ZONE_BLOCKED'
    });

    const planSafe = decideAutoActions({
      autoHunt: true,
      inSafeZone: true,
      hp: 300,
      maxHp: 300,
      mp: 100,
      maxMp: 100,
      settings: { autoSummonCompanion: true },
      stock: { soul_bond_stone: 5 },
      activeCompanionId: 'verdant_wind_spirit',
      unlockedCompanions: ['verdant_wind_spirit'],
      companionSummonRemainingSec: 0
    });
    expect(planSafe.consumables.map((c) => c.id)).not.toContain(SOUL_BOND_STONE_ID);

    const planField = decideAutoActions({
      autoHunt: true,
      inSafeZone: false,
      hp: 300,
      maxHp: 300,
      mp: 100,
      maxMp: 100,
      settings: { autoSummonCompanion: true },
      stock: { soul_bond_stone: 5 },
      activeCompanionId: 'verdant_wind_spirit',
      unlockedCompanions: ['verdant_wind_spirit'],
      companionSummonRemainingSec: 0
    });
    expect(planField.consumables.map((c) => c.id)).toContain(SOUL_BOND_STONE_ID);

    // 2-b) 실제 엔진 updateAutoBuffs: 속삭임 섬 소모 0건 -> 잿빛 숲 진입 즉시 1개 소모하여 600초 활성화
    const h = createPhaseC6Harness({ classId: 'elf', level: 35 });
    h.player.unlockedCompanions = ['verdant_wind_spirit'];
    h.player.activeCompanionId = 'verdant_wind_spirit';
    h.player.companionSummonRemainingSec = 0;
    h.player.consumables[SOUL_BOND_STONE_ID] = 4;
    h.player.autoSettings = { ...h.player.autoSettings, autoSummonCompanion: true };
    h.state.actorState.autoHunt = true;

    h.entities.enterMap('whisper_isle', 13, 15, true);
    h.combat.updateAutoBuffs();
    expect(h.player.consumables[SOUL_BOND_STONE_ID]).toBe(4);
    expect(h.player.companionSummonRemainingSec).toBe(0);

    h.entities.enterMap('ash_forest', 20, 20, true);
    h.combat.updateAutoBuffs();
    expect(h.player.consumables[SOUL_BOND_STONE_ID]).toBe(3);
    expect(h.player.companionSummonRemainingSec).toBe(600);
    expect(h.state.derivedStats.companionAura.mpRegenBonus).toBe(2);

    // 2-c) autoSettingsStore v1 하위 호환(C2~C5 필드 보존 + 레거시 JSON 로드 시 autoSummonCompanion 기본 true)
    const legacyV1Raw = JSON.stringify({
      v: 1,
      settings: {
        mpReservePct: 35,
        autoAttackSkill: true,
        autoSurvivalSkill: false,
        autoUseHolyWater: true,
        autoReturnEnabled: true,
        autoReturnHpPct: 20,
        autoLeapOnDanger: true,
        pvpDefensePolicy: 'self_defense'
      }
    });
    const restored = deserializeAutoSettings(legacyV1Raw);
    expect(restored.mpReservePct).toBe(35);
    expect(restored.autoSurvivalSkill).toBe(false);
    expect(restored.autoUseHolyWater).toBe(true);
    expect(restored.autoReturnEnabled).toBe(true);
    expect(restored.autoReturnHpPct).toBe(20);
    expect(restored.autoLeapOnDanger).toBe(true);
    expect(restored.pvpDefensePolicy).toBe('self_defense');
    expect(restored.autoSummonCompanion).toBe(true);

    const memStore = new Map();
    const fakeStorage = {
      getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
      setItem: (k, v) => memStore.set(k, String(v))
    };
    saveStoredAutoSettings({ ...restored, autoSummonCompanion: false }, fakeStorage);
    const roundTripped = loadStoredAutoSettings(fakeStorage);
    expect(roundTripped.autoSummonCompanion).toBe(false);
    expect(roundTripped.pvpDefensePolicy).toBe('self_defense');
    expect(roundTripped.autoUseHolyWater).toBe(true);

    const panelHtml = buildAutoPolicyPanelHtml(roundTripped);
    expect(panelHtml).toContain('chkAutoSummonCompanion');
    expect(panelHtml).not.toMatch(/style="[^"]*\d+px/);
  });

  it('3) 서버 권위 api_unlock_companion 더티 플러시 · 실패 시 무증상 로컬 폴백 금지 · C1~C5 SQL 무결성 보존 검증', async () => {
    const h = createPhaseC6Harness({ classId: 'knight', level: 40 });
    h.player.consumables.contract_ember_spirit = 1;
    h.state.saveGate.markDirty('PRE_CONTRACT_LOOT');

    let flushedBeforeRpc = false;
    h.actions.saveCurrentCharacter = vi.fn(async () => {
      flushedBeforeRpc = true;
      h.state.saveGate.markSaved({
        signature: 'flushed_sig',
        x: h.player.x,
        y: h.player.y,
        mapId: h.player.mapId,
        nowSec: 1
      });
      return { ok: true };
    });

    // 3-a) 네트워크/세션 실패 시 로컬 해금 상태나 계약석 수량을 임의로 성공 처리하지 않음
    const failSpy = vi.spyOn(StorageService, 'unlockCompanion').mockImplementationOnce(async () => {
      expect(flushedBeforeRpc).toBe(true);
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        error: '서버와 통신할 수 없어 동행 계약석 해금을 완료하지 못했습니다.'
      };
    });

    const failRes = await h.combat.unlockCompanionContract('contract_ember_spirit');
    expect(failSpy).toHaveBeenCalledWith('contract_ember_spirit');
    expect(failRes.ok).toBe(false);
    expect(failRes.code).toBe('NETWORK_ERROR');
    expect(h.player.unlockedCompanions).toEqual([]);
    expect(h.player.activeCompanionId).toBeNull();
    expect(h.player.consumables.contract_ember_spirit).toBe(1);

    // 3-b) 서버 권위 승인 시 해금 목록·대표 동행·아이템 차감이 정확히 반영됨
    vi.spyOn(StorageService, 'unlockCompanion').mockResolvedValueOnce({
      ok: true,
      contract_item_id: 'contract_ember_spirit',
      companion_id: 'hellfire_ember_spirit',
      unlocked_companions: ['hellfire_ember_spirit'],
      active_companion_id: 'hellfire_ember_spirit',
      cur: h.player.cur,
      items: [],
      warehouse: []
    });

    const okRes = await h.combat.unlockCompanionContract('contract_ember_spirit');
    expect(okRes.ok).toBe(true);
    expect(h.player.unlockedCompanions).toEqual(['hellfire_ember_spirit']);
    expect(h.player.activeCompanionId).toBe('hellfire_ember_spirit');
    expect(h.player.consumables.contract_ember_spirit || 0).toBe(0);

    // 3-c) SaveGate 서명: active_companion_id 변경은 감지하되 매 프레임 소환 잔여초 변동은 무시
    const baseSig = buildSaveSignature(StorageService.buildProgressPatch(h.player));
    h.player.companionSummonRemainingSec = 412;
    expect(buildSaveSignature(StorageService.buildProgressPatch(h.player))).toBe(baseSig);
    h.combat.setActiveCompanion(null);
    expect(buildSaveSignature(StorageService.buildProgressPatch(h.player))).not.toBe(baseSig);

    // 3-d) C6 SQL 마이그레이션 정적 계약 (신규 테이블 0건 + C1~C5 카탈로그·할증·서버 권위 컬럼 보호 보존)
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20261229110000_phase_c6_companions_summon_sync.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).not.toMatch(/create\s+table/i);
    expect(sql).toContain('api_unlock_companion');
    expect(sql).toContain('unlocked_companions');
    expect(sql).toContain('active_companion_id');
    expect(sql).toContain('soul_bond_stone');
    expect(sql).toContain('bound_abyss_crystal');
    expect(sql).toContain('whisper_return_scroll');
    expect(sql).toContain('holy_water');
    expect(sql).toContain('unlocked_skills');
    expect(sql).toContain('13500'); // 심연의 혼돈 +35%
    expect(sql).toContain('12000'); // 혼돈 +20%
  });

  it('4) VALTRA_PALETTE_32 32색 절차적 픽셀 렌더러 · AOI 12타일 컬링 · OLED 절전 생략 · 3모드 반응형 분할 검증', () => {
    // 4-a) 4종 동행체 2프레임 및 보조 타격 이펙트 모두 100% VALTRA_PALETTE_32 색상만 사용
    for (const compId of COMPANION_IDS) {
      for (const worldTime of [0, 0.45]) {
        const usedColors = [];
        const mockCtx = {
          _fill: '#090b08',
          globalAlpha: 1,
          save() {},
          restore() {},
          set fillStyle(v) {
            this._fill = String(v).toLowerCase();
            usedColors.push(this._fill);
          },
          get fillStyle() {
            return this._fill;
          },
          fillRect: vi.fn()
        };
        const res = drawProceduralCompanion(mockCtx, compId, 200, 200, {
          facing: 1,
          worldTime,
          attackAnimTimer: 0.14,
          scale: 2,
          powerSave: false
        });
        expect(res.drawn).toBe(true);
        expect(mockCtx.fillRect).toHaveBeenCalled();
        expect(usedColors.length).toBeGreaterThan(4);
        for (const col of usedColors) {
          expect(isPaletteHex(col)).toBe(true);
          expect(PALETTE_HEX_SET.has(col)).toBe(true);
        }

        // OLED 절전(powerSave: true) 시 드로우 0건
        const psCtx = { fillRect: vi.fn() };
        const psRes = drawProceduralCompanion(psCtx, compId, 200, 200, {
          facing: 1,
          worldTime,
          powerSave: true
        });
        expect(psRes.drawn).toBe(false);
        expect(psCtx.fillRect).not.toHaveBeenCalled();
      }
    }

    for (const element of ['physical', 'dark', 'wind', 'fire']) {
      const fxColors = [];
      const fxCtx = {
        _fill: '#090b08',
        globalAlpha: 1,
        save() {},
        restore() {},
        set fillStyle(v) {
          this._fill = String(v).toLowerCase();
          fxColors.push(this._fill);
        },
        get fillStyle() {
          return this._fill;
        },
        fillRect: vi.fn()
      };
      const fxDrawn = drawCompanionAssistEffect(
        fxCtx,
        { fromX: 10, fromY: 10, x: 12, y: 11, element, life: 0.12, maxLife: 0.24 },
        (wx, wy) => ({ sx: wx * 32, sy: wy * 32 }),
        { powerSave: false }
      );
      expect(fxDrawn).toBe(true);
      for (const col of fxColors) {
        expect(PALETTE_HEX_SET.has(col)).toBe(true);
      }
      expect(
        drawCompanionAssistEffect(
          fxCtx,
          { fromX: 10, fromY: 10, x: 12, y: 11, element, life: 0.12, maxLife: 0.24 },
          (wx, wy) => ({ sx: wx * 32, sy: wy * 32 }),
          { powerSave: true }
        )
      ).toBe(false);
    }

    // 4-b) AOI 12타일 밖 원격 유저 동행체 컬링 및 절전 모드 원격 컬링 검증
    const tracker = createRemotePlayersTracker({ aoiRadiusTiles: 12 });
    tracker.setActiveMap('ash_forest');
    tracker.setAoiOrigin({ x: 10, y: 10 }, 12, 1000);
    tracker.syncFromPresence(
      [
        {
          character_id: 'near_peer',
          name: '근접동료',
          classId: 'wizard',
          level: 42,
          align: 'OR',
          companionId: 'hellfire_ember_spirit',
          map: 'ash_forest',
          x: 13,
          y: 12
        },
        {
          character_id: 'far_peer',
          name: '원거리유저',
          classId: 'dark',
          level: 44,
          align: 'NE',
          companionId: 'ash_wolf_familiar',
          map: 'ash_forest',
          x: 34,
          y: 34
        }
      ],
      'self_id',
      1000
    );

    expect(tracker.getPeerMetadata('near_peer')?.companionId).toBe('hellfire_ember_spirit');
    expect(tracker.getPeerMetadata('near_peer')?.inAoi).toBe(true);
    expect(tracker.getPeerMetadata('far_peer')?.inAoi).toBe(false);

    const drawMockCtx = {
      canvas: { width: 1280, height: 720 },
      imageSmoothingEnabled: false,
      save() {},
      restore() {},
      beginPath() {},
      ellipse() {},
      fill() {},
      stroke() {},
      fillRect: vi.fn(),
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 48 })
    };
    const renderables = tracker.collectRenderables(
      'ash_forest',
      (wx, wy) => ({ sx: 400 + (wx - 10) * 32, sy: 300 + (wy - 10) * 16, iy: wx + wy }),
      drawMockCtx,
      1020,
      { origin: { x: 10, y: 10 }, radius: 12, powerSave: false }
    );
    expect(renderables).toHaveLength(1);
    expect(renderables[0].id).toBe('near_peer');
    renderables[0].draw();
    expect(drawMockCtx.fillRect).toHaveBeenCalled();

    const psRenderables = tracker.collectRenderables(
      'ash_forest',
      (wx, wy) => ({ sx: wx * 32, sy: wy * 16, iy: wx + wy }),
      drawMockCtx,
      1020,
      { origin: { x: 10, y: 10 }, radius: 12, powerSave: true }
    );
    expect(psRenderables).toHaveLength(0);

    // 4-c) 3모드 반응형 [동행] 모달 분할 판정 (portrait 스택 / square·landscape·저높이 2단 분할)
    expect(resolveCompanionModalSplit({ mode: 'portrait', width: 390, height: 844, isSplitModal: false })).toBe(false);
    expect(resolveCompanionModalSplit({ mode: 'square', width: 768, height: 820, isSplitModal: false })).toBe(true);
    expect(resolveCompanionModalSplit({ mode: 'landscape', width: 844, height: 390, isSplitModal: true })).toBe(true);
  });

  it('5) 무료 티어 Realtime 보호 — 동행 소환 전투·이동 시 추가 브로드캐스트 패킷 0건 및 Presence 5초 트레일링 쓰로틀 보존', async () => {
    // 5-a) 다인 오픈필드 팔로워 전투(mob_hit_batch) + 이동 시나리오: 미소환 vs 동행 소환 송신 패킷 수 비교
    const runOpenFieldScenario = (withCompanion) => {
      const h = createPhaseC6Harness({
        classId: 'knight',
        level: 42,
        peerCount: 2,
        handoffState: 'ACTIVE'
      });
      h.entities.enterMap('ash_forest', 20, 20, true);
      h.loop.onOpenFieldMapEntered(GameData.MAPS.ash_forest, 10_000);
      // 원격 호스트(joinedAt=9500 < 10000)가 선점하도록 오픈필드 선출 실행 -> 본인은 follower 역할
      const election = h.loop.stepOpenFieldBeforeMonsterTick(GameData.MAPS.ash_forest, 0.05, 10_100);
      expect(election.isHost).toBe(false);
      if (h.state.monsters.length === 0) {
        h.entities.initForestMonsters(GameData.MAPS.ash_forest);
      }

      if (withCompanion) {
        h.player.unlockedCompanions = ['ash_wolf_familiar'];
        h.player.activeCompanionId = 'ash_wolf_familiar';
        h.player.companionSummonRemainingSec = 600;
        h.combat.recalcStats();
      }

      // 초기 입장 시 발생한 카운터 리셋 후 동일 전투·이동 시퀀스 실행
      h.txCounters.move = 0;
      h.txCounters.fx = 0;
      h.txCounters.combat = 0;
      h.txCounters.state = 0;
      h.txCounters.combatPackets.length = 0;

      const mob = h.state.monsters[0];
      mob.hp = 50_000;
      mob.maxHp = 50_000;
      mob.slotId = 1;
      mob.x = h.player.x + 1.0;
      mob.y = h.player.y;

      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      h.combat.resolvePlayerHitOnMonster(mob, 1.0, { guaranteedHit: true });
      h.combat.flushPendingMobHits(20_000, { force: true });
      h.loop.stepTick(0.05, 20_500, 20_500);

      const batchPkt = h.txCounters.combatPackets.find((p) => p?.type === 'mob_hit_batch');
      const totalBatchDmg =
        batchPkt?.h?.reduce((s, row) => s + Number(Array.isArray(row) ? row[1] : row?.dmg || 0), 0) ||
        0;

      return {
        moveTx: h.txCounters.move,
        fxTx: h.txCounters.fx,
        combatTx: h.txCounters.combat,
        stateTx: h.txCounters.state,
        totalBatchDmg
      };
    };

    const baseline = runOpenFieldScenario(false);
    vi.restoreAllMocks();
    const summoned = runOpenFieldScenario(true);
    vi.restoreAllMocks();

    // 동행 소환 중에도 move / fx / combat / state 패킷 건수가 단 1건도 증가하지 않음 (추가 브로드캐스트 0건!)
    expect(summoned.moveTx).toBe(baseline.moveTx);
    expect(summoned.fxTx).toBe(baseline.fxTx);
    expect(summoned.combatTx).toBe(baseline.combatTx);
    expect(summoned.stateTx).toBe(baseline.stateTx);
    // 보조 타격 피해량은 별도 패킷 없이 기존 mob_hit_batch 누적 dmg에 합산됨
    expect(summoned.totalBatchDmg).toBeGreaterThan(baseline.totalBatchDmg);

    // 5-b) 솔로 맵(타 유저 0명) 무전송 게이트: 동행 소환·해제 시에도 브로드캐스트 및 Presence 갱신 0건 유지
    const solo = createPhaseC6Harness({
      classId: 'knight',
      level: 30,
      peerCount: 1,
      handoffState: 'ACTIVE'
    });
    solo.entities.enterMap('ash_forest', 20, 20, true);
    solo.player.unlockedCompanions = ['ash_wolf_familiar'];
    solo.player.activeCompanionId = 'ash_wolf_familiar';
    solo.player.consumables[SOUL_BOND_STONE_ID] = 2;
    solo.txCounters.move = 0;
    solo.txCounters.fx = 0;
    solo.txCounters.combat = 0;
    solo.txCounters.presenceUpdate = 0;

    const sumRes = solo.combat.summonActiveCompanion({ isAuto: false });
    expect(sumRes.ok).toBe(true);
    solo.loop.stepTick(0.05, 30_000, 30_000);
    expect(solo.txCounters.move).toBe(0);
    expect(solo.txCounters.fx).toBe(0);
    expect(solo.txCounters.combat).toBe(0);
    expect(solo.txCounters.presenceUpdate).toBe(0);

    // 5-c) PresenceManager: align 필드 보존 + companionId 병합 + 5초 트레일링 쓰로틀 유지
    vi.useFakeTimers();
    try {
      const tracked = [];
      const mockRt = {
        on: () => () => {},
        getCurrentMapId: () => 'ash_forest',
        getPresenceState: () => ({}),
        trackPresence: async (payload) => {
          tracked.push(payload);
          return true;
        },
        disconnectRoom: () => {}
      };
      const pm = createPresenceManager(mockRt);
      pm.attach({
        roomCode: '1234',
        mapId: 'ash_forest',
        characterId: 'hero_c6',
        initialProfile: { name: '검증자', align: 'OR', companionId: null, x: 10, y: 10 }
      });
      expect(tracked).toHaveLength(1);
      expect(tracked[0].align).toBe('OR');
      expect(tracked[0].companionId).toBeNull();

      // 1초 내 연속 동행 소환 및 성향 갱신 -> 즉시 추가 송신 없이 5초 윈도우 끝에 단일 페이로드로 병합 송신
      vi.advanceTimersByTime(1000);
      await pm.updateState({ companionId: 'ash_wolf_familiar' });
      await pm.updateState({ companionId: 'verdant_wind_spirit', align: 'DO' });
      expect(tracked).toHaveLength(1);

      vi.advanceTimersByTime(4100);
      expect(tracked).toHaveLength(2);
      expect(tracked[1].align).toBe('DO');
      expect(tracked[1].companionId).toBe('verdant_wind_spirit');

      // move 패킷(companionId 미포함) 수신 시 touchPeer 가 기존 companionId 를 유실하지 않고 보존
      pm.touchPeer('peer_2', { name: '동료2', map: 'ash_forest', align: 'NE', companionId: 'abyss_bone_sentinel', x: 12, y: 12 });
      pm.touchPeer('peer_2', { map: 'ash_forest', x: 13, y: 12 });
      const online = pm.getOnlineList();
      expect(online.find((p) => p.character_id === 'peer_2')?.companionId).toBe('abyss_bone_sentinel');
      pm.detach();
    } finally {
      vi.useRealTimers();
    }
  });
});
