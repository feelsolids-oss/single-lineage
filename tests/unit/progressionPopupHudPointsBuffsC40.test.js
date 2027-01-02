import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import {
  shouldShowTopLeftBuffBadge,
  resolveHudAvailablePointsModel,
  TOP_LEFT_SUPPRESSED_SKILL_BADGE_IDS
} from '../../src/core/hudModel.js';
import {
  shouldShowEnhanceResultPopup,
  buildEnhanceResultPopupModel,
  buildAwakeningResultPopupModel,
  buildProgressionResultPopupHtml
} from '../../src/ui/progressionResultPopup.js';
import {
  MOBILE_BACK_ACTIONS,
  resolveMobileBackAction
} from '../../src/ui/backExitGuard.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createHarness() {
  const noopClient = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => false,
    sendCombat: () => false,
    sendState: () => false,
    flushPriorityEvent: () => false,
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const noopPresence = {
    attach: () => {},
    detach: () => {},
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => [],
    getOnlineCount: () => 1
  };
  const state = {
    net: { RealtimeClient: noopClient, PresenceManager: noopPresence, ready: Promise.resolve() },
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
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, entities, combat, input, loop };
}

describe('[Phase C40] 안전강화 이후 강화 결과 팝업 · 유물/장비각성 결과 팝업 & 이펙트 · 좌상단 뎅 하단 가용 포인트 · 지속시간 스킬 버프창', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted?.()) SoundEngine.toggleMute?.();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'pushGlobalNotice').mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) 장비 강화 결과 팝업: 안전강화 구간(+0->+6 무기, +0->+4 방어구)은 생략하고, 안전강화를 지나서부터 성공·유지실패·증발실패 모두 정확한 단계와 상승 능력치를 팝업으로 표시한다', async () => {
    const h = createHarness();
    const hero = GameData.createNewCharacter('강화팝업기사', 'knight');
    hero.level = 60;
    hero.cur = 5000000;
    hero.gold = 5000000;
    hero.consumables.weapon_scroll = 30;
    hero.consumables.bound_abyss_crystal = 30;

    const sword = GameData.instantiateEquip('sword_oath', 5, 'fierce', {
      affixTier: 4,
      identified: true
    });
    hero.bagEquips = [sword];
    h.loop.startSession('1234', hero.nickname, '1111', hero);

    // A. +5 -> +6 (무기 안전강화 +6 이내): 팝업 미표시
    const safeRes = h.combat.performEnchant('weapon_scroll', sword.uid, () => 0.01);
    expect(safeRes.ok).toBe(true);
    expect(safeRes.oldEnchant).toBe(5);
    expect(safeRes.newEnchant).toBe(6);
    expect(shouldShowEnhanceResultPopup(safeRes)).toBe(false);

    // B. +6 -> +7 (안전강화 돌파 첫 성공!): 팝업 표시 + 정확한 단계 및 공격력/HP 상승치 포함
    const plus7Res = h.combat.performEnchant('weapon_scroll', sword.uid, () => 0.01);
    expect(plus7Res.ok).toBe(true);
    expect(plus7Res.result).toBe('success');
    expect(plus7Res.oldEnchant).toBe(6);
    expect(plus7Res.newEnchant).toBe(7);
    expect(shouldShowEnhanceResultPopup(plus7Res)).toBe(true);

    const vmSuccess = buildEnhanceResultPopupModel(plus7Res, {
      template: GameData.EQUIP_TEMPLATES.sword_oath
    });
    expect(vmSuccess.outcome).toBe('success');
    expect(vmSuccess.headline).toContain('+7강 강화 성공!');
    expect(vmSuccess.stageBeforeText).toBe('+6강');
    expect(vmSuccess.stageAfterText).toBe('+7강');
    expect(vmSuccess.statRows.some((r) => r.label === '장비 공격력' && r.isGain)).toBe(true);
    const htmlSuccess = buildProgressionResultPopupHtml(vmSuccess);
    expect(htmlSuccess).toContain('prog-fx-ring');
    expect(htmlSuccess).toContain('prog-fx-spark');
    expect(htmlSuccess).toContain('+7강 강화 성공!');

    // C. +10 질주 구간 실패(단계 유지): 팝업 표시 + 유지 단계 명시
    sword.enchant = 10;
    sword.enhance = 10;
    const keptRes = h.combat.performEnchant('weapon_scroll', sword.uid, () => 0.999);
    expect(keptRes.ok).toBe(true);
    expect(keptRes.result).toBe('kept');
    expect(shouldShowEnhanceResultPopup(keptRes)).toBe(true);
    const vmKept = buildEnhanceResultPopupModel(keptRes, {
      template: GameData.EQUIP_TEMPLATES.sword_oath
    });
    expect(vmKept.outcome).toBe('fail_kept');
    expect(vmKept.headline).toContain('+11강 강화 실패 (+10강 유지)');

    // D. +7 도박 구간 실패(장비 증발): 팝업 표시 + 소멸 안내 명시
    sword.enchant = 7;
    sword.enhance = 7;
    const vaporRes = h.combat.performEnchant('weapon_scroll', sword.uid, () => 0.999);
    expect(vaporRes.ok).toBe(true);
    expect(vaporRes.result).toBe('vaporized');
    expect(shouldShowEnhanceResultPopup(vaporRes)).toBe(true);
    const vmVapor = buildEnhanceResultPopupModel(vaporRes, {
      template: GameData.EQUIP_TEMPLATES.sword_oath
    });
    expect(vmVapor.outcome).toBe('fail_destroy');
    expect(vmVapor.headline).toContain('+8강 강화 실패 (장비 소멸)');

    await h.loop.disconnectMultiplayer();
  });

  it('2) Lv.60 초과 경험치 고대 유물 각인 & 10-슬롯 장비 각성 결과 팝업: 성공/실패 여부, 상승 스탯, 가용 포인트 차감 내역이 명확히 생성된다', async () => {
    const h = createHarness();
    const hero = GameData.createNewCharacter('각성팝업영웅', 'knight');
    hero.level = 60;
    hero.cur = 5000000;
    hero.gold = 5000000;
    hero.ancientRelic = {
      earned_exp: 1200000,
      spent_exp: 0,
      relics: {},
      slot_awakenings: {}
    };
    hero.consumables.hellfire_ember = 30;
    hero.consumables.star_iron = 30;
    hero.consumables.bound_abyss_crystal = 30;
    hero.equipment.weapon = GameData.instantiateEquip('sword_judgment', 9, 'fierce', {
      affixTier: 5,
      identified: true
    });
    h.loop.startSession('1234', hero.nickname, '1111', hero);

    // A. 고대 유물 각인 성공 (초과 경험치 소모)
    const relicRes = await h.combat.imprintAncientRelic('relic_crimson_blade');
    expect(relicRes.ok).toBe(true);
    expect(relicRes.prevRank).toBe(0);
    expect(relicRes.newRank).toBe(1);
    const relicVm = buildAwakeningResultPopupModel(relicRes, { kind: 'relic_imprint' });
    expect(relicVm.outcome).toBe('success');
    expect(relicVm.headline).toContain('1단계 유물 각인 성공!');
    expect(relicVm.pointsNotice).toContain('가용 포인트 소모');
    expect(relicVm.statRows.some((r) => r.label === '공격력' && r.isGain)).toBe(true);

    // B. 10-슬롯 장비 각성 성공 (★0성 -> ★1성)
    const awakenRes = await h.combat.awakenEquipmentSlot('weapon');
    expect(awakenRes.ok).toBe(true);
    expect(awakenRes.prevStar).toBe(0);
    expect(awakenRes.newStar).toBe(1);
    const awakenVm = buildAwakeningResultPopupModel(awakenRes, { kind: 'slot_awaken' });
    expect(awakenVm.outcome).toBe('success');
    expect(awakenVm.headline).toContain('★1성 각성 성공!');
    expect(awakenVm.starStripText).toBe('★ ☆ ☆ ☆ ☆');
    expect(awakenVm.statRows.some((r) => r.label === '공격력' && r.isGain)).toBe(true);
    expect(awakenVm.statRows.some((r) => r.label === '공명 전투력' && r.deltaText === '+60 상승')).toBe(true);

    // C. 조건 미충족 각성 실패 시에도 실패 사유 팝업 뷰모델 생성
    const failRes = await h.combat.awakenEquipmentSlot('helm');
    expect(failRes.ok).toBe(false);
    const failVm = buildAwakeningResultPopupModel(failRes, { kind: 'slot_awaken' });
    expect(failVm.outcome).toBe('fail_blocked');
    expect(failVm.subNotice.length).toBeGreaterThan(0);

    // 모바일 뒤로가기 시 열려 있는 강화/각성 결과 팝업을 최우선으로 닫음
    expect(
      resolveMobileBackAction({
        progressionPopupOpen: true,
        activeModalOpen: true
      })
    ).toBe(MOBILE_BACK_ACTIONS.CLOSE_PROGRESSION_POPUP);

    await h.loop.disconnectMultiplayer();
  });

  it('3) 메인화면 좌상단 뎅 하단 가용 포인트 바 & 지속시간 스킬 버프창 표시 규칙이 정확히 동작한다', () => {
    const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const goldPos = indexHtml.indexOf('id="hudGoldText"');
    const availPos = indexHtml.indexOf('id="hudAvailablePointsRow"');
    const buffPos = indexHtml.indexOf('id="topLeftBuffWindow"');
    expect(goldPos).toBeGreaterThan(0);
    expect(availPos).toBeGreaterThan(goldPos);
    expect(buffPos).toBeGreaterThan(availPos);

    // Lv.60 만렙 초과 경험치 가용 포인트 뷰모델
    const lv60Vm = resolveHudAvailablePointsModel({
      level: 60,
      maxLevel: 60,
      overflowAvailableExp: 845000,
      overflowEarnedExp: 1200000,
      talentAvailablePoints: 2
    });
    expect(lv60Vm.mode).toBe('overflow_exp');
    expect(lv60Vm.label).toBe('가용 포인트');
    expect(lv60Vm.valueText).toBe('845,000');
    expect(lv60Vm.unitText).toBe('EXP');
    expect(lv60Vm.hasPoints).toBe(true);
    expect(lv60Vm.targetModal).toBe('ancientrelic');
    expect(lv60Vm.hasTalentSubBadge).toBe(true);
    expect(lv60Vm.talentBadgeText).toBe('✦ 특성 +2');

    // 마법평타(마력 탄환)는 숨김 유지, 마력 보호막 등 지속시간 스킬 버프는 모두 노출
    expect(TOP_LEFT_SUPPRESSED_SKILL_BADGE_IDS).toEqual(['hudBasicReplaceBadge']);
    expect(shouldShowTopLeftBuffBadge('hudBasicReplaceBadge')).toBe(false);
    expect(shouldShowTopLeftBuffBadge('hudShieldBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudCounterBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudIronwallBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudEvasionBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudAbyssFangBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudGaleBadge')).toBe(true);
  });
});
