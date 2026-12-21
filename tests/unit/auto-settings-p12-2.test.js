import { describe, it, expect, vi, afterEach } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { createSeededRng } from '../../scripts/sim-balance.mjs';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { normalizeAutoSettings } from '../../src/core/rules.js';
import { decideAutoActions, resolveAutoAlerts } from '../../src/core/autoPolicy.js';
import {
  AUTO_SETTINGS_STORAGE_KEY,
  AUTO_SETTINGS_SCHEMA_VERSION,
  sanitizeAutoSettings,
  serializeAutoSettings,
  deserializeAutoSettings,
  loadStoredAutoSettings,
  saveStoredAutoSettings,
  applyStoredAutoSettings
} from '../../src/core/autoSettingsStore.js';
import { buildAutoPolicyPanelHtml } from '../../src/ui/autoPolicyPanel.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    dump: () => Object.fromEntries(map)
  };
}

function createHeadlessHarness() {
  const noopClient = {
    on: () => () => {}, connectRoom: async () => ({ ok: false }), disconnectRoom: async () => {},
    sendMove: () => false, sendFx: () => false, sendState: () => false,
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const noopPresence = {
    attach: () => {}, detach: () => {}, updateState: () => {},
    onChange: () => () => {}, getOnlineList: () => [], getOnlineCount: () => 0
  };
  const state = {
    net: { RealtimeClient: noopClient, PresenceManager: noopPresence, ready: Promise.resolve() },
    callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
  };
  const actions = {
    setCallbacks: (cb) => { state.callbacks = { ...state.callbacks, ...cb }; },
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  Object.assign(actions, createEntitiesDomain(ctx));
  Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, loop };
}

describe('[P12-2] 오토 설정 직렬화·폴백', () => {
  it('1) 직렬화/역직렬화 왕복과 버전 키 저장, 손상·범위 이탈·타입 오류 값은 기본값 폴백', () => {
    expect(AUTO_SETTINGS_STORAGE_KEY).toBe(`valtra.autoSettings.v${AUTO_SETTINGS_SCHEMA_VERSION}`);
    const custom = {
      autoPotionPct: 55, autoReturnPct: 15, mpReservePct: 35,
      autoAttackSkill: false, autoSurvivalSkill: true,
      autoGreenPotion: true, autoPolymorph: true, autoLoot: false
    };
    const back = deserializeAutoSettings(serializeAutoSettings(custom));
    expect(back).toMatchObject(custom);
    expect(back.autoUseSkill).toBe(true);

    const st = memoryStorage();
    expect(saveStoredAutoSettings(custom, st)).toBe(true);
    expect(JSON.parse(st.getItem(AUTO_SETTINGS_STORAGE_KEY)).v).toBe(AUTO_SETTINGS_SCHEMA_VERSION);
    expect(loadStoredAutoSettings(st)).toMatchObject(custom);

    const defaults = sanitizeAutoSettings(null);
    expect(defaults).toMatchObject({
      autoPotionPct: 70, autoReturnPct: 25, mpReservePct: 20,
      autoAttackSkill: true, autoSurvivalSkill: true, autoGreenPotion: false, autoPolymorph: false
    });

    // 범위 이탈·타입 오류 → 해당 필드만 기본값
    const bad = sanitizeAutoSettings({
      autoPotionPct: 999, autoReturnPct: -5, mpReservePct: 'abc',
      autoAttackSkill: 'yes', autoGreenPotion: 1, autoPolymorph: null
    });
    expect(bad).toMatchObject({
      autoPotionPct: 70, autoReturnPct: 25, mpReservePct: 20,
      autoAttackSkill: true, autoGreenPotion: false, autoPolymorph: false
    });
    // 손상 JSON / 버전 불일치 / 배열 → 전체 기본값
    expect(deserializeAutoSettings('{not json')).toEqual(defaults);
    expect(deserializeAutoSettings(JSON.stringify({ v: 99, settings: custom }))).toEqual(defaults);
    expect(sanitizeAutoSettings([1, 2, 3])).toEqual(defaults);
    // storage 없음/예외 → 무예외
    expect(loadStoredAutoSettings(null)).toBeNull();
    expect(saveStoredAutoSettings(custom, { setItem() { throw new Error('quota'); } })).toBe(false);
    expect(loadStoredAutoSettings({ getItem() { throw new Error('denied'); } })).toBeNull();
    expect(loadStoredAutoSettings(memoryStorage())).toBeNull();

    // 플레이어 적용: 기타 키(자동 변신 외형) 보존 + 저장 값 우선
    const player = { autoSettings: { autoPolymorphId: 'orc', autoPotionPct: 30 } };
    expect(applyStoredAutoSettings(player, st)).toBe(true);
    expect(player.autoSettings.autoPolymorphId).toBe('orc');
    expect(player.autoSettings.autoPotionPct).toBe(55);
    expect(applyStoredAutoSettings(player, memoryStorage())).toBe(false);
  });

  it('2) 설정이 의사결정에 반영된다: 보존 MP 비율·공격/생존 스킬 개별 OFF, 기존 기본값 객체는 불변', () => {
    expect(normalizeAutoSettings(null)).toEqual({
      autoPotionPct: 70, autoReturnPct: 25, autoUseSkill: true, autoLoot: true,
      autoGreenPotion: false, autoPolymorph: false
    });
    expect(normalizeAutoSettings({ mpReservePct: 999, autoAttackSkill: false })).toMatchObject({
      mpReservePct: 60, autoAttackSkill: false
    });

    const snap = (settings, over = {}) => ({
      hp: 100, maxHp: 100, mp: 40, maxMp: 100, settings,
      primary: { id: 'shock_stun', mpCost: 11 }, hasTarget: true, ...over
    });
    expect(decideAutoActions(snap({ mpReservePct: 20 })).skill?.slot).toBe('primary');
    expect(decideAutoActions(snap({ mpReservePct: 40 })).skill).toBeNull(); // 보존 40% → 평타
    expect(decideAutoActions(snap({ mpReservePct: 40 })).attackMode).toBe('normal');
    expect(decideAutoActions(snap({ autoAttackSkill: false })).skill).toBeNull();
    const heal = { id: 'mass_heal', mpCost: 28 };
    expect(decideAutoActions(snap({ autoSurvivalSkill: false }, { hp: 30, secondary: heal })).skill?.slot).not.toBe('secondary');
    expect(decideAutoActions(snap({ autoSurvivalSkill: true, autoAttackSkill: false }, { hp: 30, secondary: heal })).skill?.id).toBe('mass_heal');
    // 레거시 autoUseSkill=false 는 둘 다 끈다
    expect(decideAutoActions(snap({ autoUseSkill: false })).skill).toBeNull();

    const html = buildAutoPolicyPanelHtml({ mpReservePct: 35, autoAttackSkill: false });
    expect(html).toContain('value="35"');
    expect(html).toContain('auto-policy-panel');
    expect(html).not.toMatch(/style="[^"]*\d+px/); // 고정 픽셀 하드코딩 금지
  });
});

describe('[P12-2] OLED 절전 모드 + 오토 사냥', () => {
  afterEach(() => {
    PowerSaveManager.exitPowerSave();
    vi.restoreAllMocks();
  });

  it('3) 절전 활성 중에도 오토 틱·MP 회복·물약 자동 사용이 계속되고 월드 캔버스 드로우는 억제된다', async () => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({ ok: true, can_claim: true, claimed_today: false, remaining_seconds: 0 });
    vi.spyOn(Math, 'random').mockImplementation(createSeededRng(20261221));

    const h = createHeadlessHarness();
    const ch = Object.assign(GameData.createNewCharacter('절전기사', 'knight'), { level: 20, cur: 0, gold: 0 });
    ch.consumables.red_potion = 30;
    h.loop.startSession('1234', ch.nickname, '1111', ch);
    h.actions.recalcStats();
    h.actions.enterMap('ash_forest', 22, 22, true);
    h.actions.toggleAutoHunt();
    expect(h.state.actorState.autoHunt).toBe(true);

    const maxHp = h.state.derivedStats.maxHp;
    ch.hp = Math.floor(maxHp * 0.3);
    ch.mp = 0;
    const potionsBefore = ch.consumables.red_potion;

    PowerSaveManager.enterPowerSave(1_700_000_000_000);
    const renderSpy = vi.spyOn(h.actions, 'renderWorld');
    const minimapSpy = vi.spyOn(h.actions, 'renderMinimap');

    let simMs = 1_700_000_000_000;
    let maxMp = 0;
    for (let i = 0; i < 400; i += 1) {
      simMs += 50;
      h.loop.stepTick(0.05, simMs, simMs);
      maxMp = Math.max(maxMp, ch.mp);
    }

    expect(PowerSaveManager.isPowerSaveActive()).toBe(true);
    expect(h.state.actorState.autoHunt).toBe(true); // 오토 유지
    expect(renderSpy).not.toHaveBeenCalled(); // 월드 캔버스 드로우 억제
    expect(minimapSpy).not.toHaveBeenCalled();
    expect(maxMp).toBeGreaterThan(5); // MP 회복 루프 동작
    expect(ch.consumables.red_potion).toBeLessThan(potionsBefore); // 물약 자동 사용
    expect(ch.hp).toBeGreaterThan(0);
    await h.loop.disconnectMultiplayer();
  });

  it('4) 절전 화면 경고: 저체력·물약 부족·MP 회복 중을 최소 텍스트로 산출한다', () => {
    expect(resolveAutoAlerts({ hp: 20, maxHp: 100, mp: 50, maxMp: 100, redPotion: 5 }).map((a) => a.code)).toEqual(['LOW_HP']);
    expect(resolveAutoAlerts({ hp: 90, maxHp: 100, mp: 50, maxMp: 100, redPotion: 0, concPotion: 0 }).map((a) => a.code)).toEqual(['NO_POTION']);
    expect(resolveAutoAlerts({ hp: 90, maxHp: 100, mp: 5, maxMp: 100, redPotion: 1, autoHunt: true }).map((a) => a.code)).toEqual(['LOW_MP']);
    expect(resolveAutoAlerts({ hp: 90, maxHp: 100, mp: 50, maxMp: 100, redPotion: 1 })).toEqual([]);
  });
});
