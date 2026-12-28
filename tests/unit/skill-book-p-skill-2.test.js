import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { shouldBlockInGameHotkey } from '../../src/core/shopPurchase.js';
import {
  SKILL_BOOK_SCHEMA_VERSION,
  SKILL_BOOK_STORAGE_PREFIX,
  SKILL_QUICKSLOT_COUNT,
  SKILL_QUICKSLOT_CODES,
  buildSkillBookStorageKey,
  getDefaultSkillQuickslots,
  sanitizeSkillQuickslots,
  reduceSkillQuickslots,
  createDefaultSkillBookState,
  serializeSkillBookState,
  deserializeSkillBookState,
  loadStoredSkillBook,
  saveStoredSkillBook,
  applyStoredSkillBookToPlayer,
  resolveSkillModalSplit,
  resolveBasicReplaceHudStatus
} from '../../src/core/skillBook.js';
import { resolveAdaptiveLayoutState } from '../../src/ui/layoutMode.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    keys: () => Array.from(map.keys())
  };
}

function createHarness() {
  const noopClient = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => true,
    sendCombat: () => true,
    sendState: () => true,
    flushPriorityEvent: () => true,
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
    log: () => {}
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, entities, combat, input, loop };
}

describe('[P-Skill-2] 전용 스킬창(마법서) 3칸 퀵슬롯·미해금 가드·로컬 영속화·단축키 차단·3모드 적응형 레이아웃', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) 클래스별 3칸 고정 기본 퀵슬롯 배치·중복 해제 리듀서·스왑·초기화가 결정론적으로 동작해야 한다', () => {
    expect(SKILL_QUICKSLOT_COUNT).toBe(3);

    expect(getDefaultSkillQuickslots(GameData.CLASSES.knight, { level: 25 })).toEqual([
      'shock_stun',
      'counter_stance',
      null
    ]);
    expect(getDefaultSkillQuickslots(GameData.CLASSES.dark, { level: 25 })).toEqual([
      'shadow_strike',
      'shadow_evasion',
      null
    ]);
    expect(getDefaultSkillQuickslots(GameData.CLASSES.elf, { level: 25 })).toEqual([
      'triple_arrow',
      'soul_convert',
      'gale_bow'
    ]);
    // 법사는 6종 중 평타 대체 패시브(mana_bolt)를 제외한 핵심 액티브 3종만 3칸에 기본 배정
    expect(getDefaultSkillQuickslots(GameData.CLASSES.wizard, { level: 25 })).toEqual([
      'meteor_strike',
      'mass_heal',
      'single_heal'
    ]);

    // 중복 해제 리듀서: 슬롯 0에 있는 meteor_strike를 슬롯 2로 배정하면 슬롯 0은 null로 해제되고 중복 0건
    const wizCls = GameData.CLASSES.wizard;
    let slots = ['meteor_strike', 'mass_heal', 'single_heal'];
    const moved = reduceSkillQuickslots(
      slots,
      { type: 'ASSIGN', slotIndex: 2, skillId: 'meteor_strike' },
      { cls: wizCls, level: 25 }
    );
    expect(moved).toMatchObject({
      ok: true,
      code: SKILL_QUICKSLOT_CODES.OK,
      changed: true,
      movedFromIndex: 0,
      slots: [null, 'mass_heal', 'meteor_strike']
    });
    slots = moved.slots;

    // 빈 슬롯 0에 mana_shield 배정 후 슬롯 0↔1 스왑 및 슬롯 해제
    const assigned = reduceSkillQuickslots(
      slots,
      { type: 'ASSIGN', slotIndex: 0, skillId: 'mana_shield' },
      { cls: wizCls, level: 25 }
    );
    expect(assigned.slots).toEqual(['mana_shield', 'mass_heal', 'meteor_strike']);

    const swapped = reduceSkillQuickslots(
      assigned.slots,
      { type: 'SWAP', fromIndex: 0, toIndex: 1 },
      { cls: wizCls, level: 25 }
    );
    expect(swapped.slots).toEqual(['mass_heal', 'mana_shield', 'meteor_strike']);

    const cleared = reduceSkillQuickslots(
      swapped.slots,
      { type: 'CLEAR', slotIndex: 1 },
      { cls: wizCls, level: 25 }
    );
    expect(cleared.slots).toEqual(['mass_heal', null, 'meteor_strike']);

    const reset = reduceSkillQuickslots(
      cleared.slots,
      { type: 'RESET_DEFAULT' },
      { cls: wizCls, level: 25 }
    );
    expect(reset.slots).toEqual(['meteor_strike', 'mass_heal', 'single_heal']);

    // 중복·타직업·평타대체 혼합 배열 정화
    expect(
      sanitizeSkillQuickslots(['mana_bolt', 'single_heal', 'single_heal'], { cls: wizCls, level: 25 })
    ).toEqual([null, 'single_heal', null]);
  });

  it('2) 미해금 스킬 등록/시전 가드, 평타 대체 패시브 슬롯 차단 및 마력 탄환 HUD 상태 배지(활성/폴백/OFF) 검증', async () => {
    const wizCls = GameData.CLASSES.wizard;
    const elfCls = GameData.CLASSES.elf;

    // Lv.10 법사: meteor_strike(Lv.22), mass_heal(Lv.18)는 미해금 → 등록 거부(SKILL_LOCKED)
    const lv10Defaults = getDefaultSkillQuickslots(wizCls, { level: 10 });
    expect(lv10Defaults).toEqual(['single_heal', 'mana_shield', null]);

    const lockedAssign = reduceSkillQuickslots(
      lv10Defaults,
      { type: 'ASSIGN', slotIndex: 2, skillId: 'meteor_strike' },
      { cls: wizCls, level: 10 }
    );
    expect(lockedAssign).toMatchObject({
      ok: false,
      code: SKILL_QUICKSLOT_CODES.SKILL_LOCKED,
      requiredLevel: 22,
      currentLevel: 10,
      slots: lv10Defaults
    });

    // 평타 대체 패시브(mana_bolt)는 액티브 퀵슬롯 등록 거부
    const passiveAssign = reduceSkillQuickslots(
      lv10Defaults,
      { type: 'ASSIGN', slotIndex: 2, skillId: 'mana_bolt' },
      { cls: wizCls, level: 10 }
    );
    expect(passiveAssign).toMatchObject({
      ok: false,
      code: SKILL_QUICKSLOT_CODES.BASIC_REPLACE_NOT_SLOTTABLE
    });

    // 타 클래스 스킬 등록 거부
    const wrongClass = reduceSkillQuickslots(
      lv10Defaults,
      { type: 'ASSIGN', slotIndex: 2, skillId: 'shock_stun' },
      { cls: wizCls, level: 25 }
    );
    expect(wrongClass).toMatchObject({ ok: false, code: SKILL_QUICKSLOT_CODES.INVALID_SKILL });

    // 런타임 미해금 스킬 시전 가드 (Lv.5 요정 -> gale_bow(Lv.8) / bind_arrow(Lv.24) 시전 및 등록 차단)
    const h = createHarness();
    const saveSpy = vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
    const elfHero = GameData.createNewCharacter('ps2_elf', 'elf');
    elfHero.level = 5;
    h.loop.startSession('1234', elfHero.nickname, '1111', elfHero);
    h.loop.stopLoop();
    h.entities.enterMap('ash_forest', 20, 20, true);

    expect(h.combat.assignSkillQuickslot(1, 'gale_bow')).toMatchObject({
      ok: false,
      code: SKILL_QUICKSLOT_CODES.SKILL_LOCKED,
      requiredLevel: 8
    });
    expect(h.combat.useClassSkill('bind_arrow')).toMatchObject({
      ok: false,
      code: 'SKILL_LOCKED',
      requiredLevel: 24
    });

    // 법사 마력 탄환 HUD 배지: OFF / 활성(MP 충분) / 보존 MP 이하 폴백
    const wizPlayer = {
      classId: 'wizard',
      level: 10,
      mp: 100,
      maxMp: 200,
      autoSettings: { basicReplaceEnabled: false, mpReservePct: 20 }
    };
    expect(
      resolveBasicReplaceHudStatus({ cls: wizCls, player: wizPlayer, derivedStats: { maxMp: 200 } })
    ).toMatchObject({ visible: true, mode: 'off' });

    wizPlayer.autoSettings.basicReplaceEnabled = true;
    expect(
      resolveBasicReplaceHudStatus({ cls: wizCls, player: wizPlayer, derivedStats: { maxMp: 200 } })
    ).toMatchObject({ visible: true, mode: 'active' });

    wizPlayer.mp = 40; // maxMp 200의 20% = 40 (보존 MP 경계선 이하)
    expect(
      resolveBasicReplaceHudStatus({ cls: wizCls, player: wizPlayer, derivedStats: { maxMp: 200 } })
    ).toMatchObject({ visible: true, mode: 'fallback' });

    // 비법사는 평타 대체 배지 미노출
    expect(
      resolveBasicReplaceHudStatus({ cls: elfCls, player: elfHero, derivedStats: { maxMp: 100 } })
    ).toBeNull();

    // 퀵슬롯/오토/평타대체 조작은 서버 DB 저장 RPC를 전혀 호출하지 않아야 함 (0014 무부하 계약)
    saveSpy.mockClear();
    h.combat.setSkillAutoEnabled('triple_arrow', false);
    h.combat.assignSkillQuickslot(2, 'triple_arrow');
    h.combat.clearSkillQuickslot(2);
    h.combat.resetSkillQuickslots();
    expect(saveSpy).not.toHaveBeenCalled();

    await h.loop.disconnectMultiplayer();
  });

  it('3) 로컬 설정 저장소: 캐릭터·클래스별 키 분리, 왕복 복원, 손상·버전 불일치·타클래스 데이터 기본 폴백', () => {
    const wizCls = GameData.CLASSES.wizard;
    const elfCls = GameData.CLASSES.elf;
    const storage = createMemoryStorage();

    const keyWizA = buildSkillBookStorageKey({ characterId: 'char_A', classId: 'wizard' });
    const keyWizB = buildSkillBookStorageKey({ characterId: 'char_B', classId: 'wizard' });
    const keyElfA = buildSkillBookStorageKey({ characterId: 'char_A', classId: 'elf' });
    expect(keyWizA).toBe(`${SKILL_BOOK_STORAGE_PREFIX}.char_a.wizard`);
    expect(keyWizA).not.toBe(keyWizB);
    expect(keyWizA).not.toBe(keyElfA);

    const customWiz = {
      classId: 'wizard',
      quickslots: ['single_heal', 'mana_shield', 'mana_drain'],
      skillAuto: {
        single_heal: true,
        mana_shield: false,
        mana_drain: true,
        mass_heal: false,
        meteor_strike: true,
        holy_light_judgment: true
      },
      basicReplaceEnabled: true
    };
    expect(saveStoredSkillBook({ id: 'char_A', classId: 'wizard' }, customWiz, { cls: wizCls, level: 25, storage })).toBe(
      true
    );

    const loaded = loadStoredSkillBook({ id: 'char_A', classId: 'wizard' }, { cls: wizCls, level: 25, storage });
    expect(loaded).toEqual(customWiz);
    // 다른 캐릭터·다른 클래스에는 간섭하지 않음
    expect(loadStoredSkillBook({ id: 'char_B', classId: 'wizard' }, { cls: wizCls, level: 25, storage })).toBeNull();
    expect(loadStoredSkillBook({ id: 'char_A', classId: 'elf' }, { cls: elfCls, level: 25, storage })).toBeNull();

    // 손상 JSON · 버전 불일치 · 타 클래스 페이로드 -> 예외 없이 기본값 폴백
    const defWiz = createDefaultSkillBookState({ cls: wizCls, level: 25 });
    expect(deserializeSkillBookState('{corrupt json', { cls: wizCls, level: 25 })).toEqual(defWiz);
    expect(
      deserializeSkillBookState(JSON.stringify({ v: SKILL_BOOK_SCHEMA_VERSION + 9, classId: 'wizard', state: customWiz }), {
        cls: wizCls,
        level: 25
      })
    ).toEqual(defWiz);
    expect(
      deserializeSkillBookState(serializeSkillBookState(customWiz, { cls: wizCls, level: 25 }), {
        cls: elfCls,
        level: 25
      })
    ).toEqual(createDefaultSkillBookState({ cls: elfCls, level: 25 }));

    // 플레이어 복원 적용 확인
    const player = { id: 'char_A', classId: 'wizard', level: 25, autoSettings: {} };
    const applied = applyStoredSkillBookToPlayer(player, { cls: wizCls, storage });
    expect(applied.loadedFromStorage).toBe(true);
    expect(player.skillQuickslots).toEqual(['single_heal', 'mana_shield', 'mana_drain']);
    expect(player.autoSettings.basicReplaceEnabled).toBe(true);
    expect(player.autoSettings.skillAuto.mana_shield).toBe(false);
  });

  it('4) shouldBlockInGameHotkey 스킬창 차단 · K 단축키 열기 · 0번 3번째 스킬 슬롯 · 3모드 적응형 분기 및 CSS 계약 검증', () => {
    expect(shouldBlockInGameHotkey({ skillBookOpen: true })).toBe(true);
    expect(shouldBlockInGameHotkey({ activeModalType: 'skills' })).toBe(true);
    expect(shouldBlockInGameHotkey({ modalOpen: false, activeModalType: null, skillBookOpen: false })).toBe(false);

    // 3모드 분할 판별: landscape(360~480px 저높이 포함) & square -> 2단 분할 / portrait -> 단일 스택
    expect(resolveSkillModalSplit(resolveAdaptiveLayoutState({ width: 844, height: 390 }))).toBe(true);
    expect(resolveSkillModalSplit(resolveAdaptiveLayoutState({ width: 667, height: 360 }))).toBe(true);
    expect(resolveSkillModalSplit(resolveAdaptiveLayoutState({ width: 1280, height: 720 }))).toBe(true);
    expect(resolveSkillModalSplit(resolveAdaptiveLayoutState({ width: 768, height: 820 }))).toBe(true);
    expect(resolveSkillModalSplit(resolveAdaptiveLayoutState({ width: 390, height: 844 }))).toBe(false);

    // 실제 createInputDomain 통합 검증: 스킬창 활성 시 모든 인게임 단축키 차단, 닫힘 시 K·0·8·9 정상 동작
    const winHandlers = new Map();
    const origWindow = globalThis.window;
    const origDocument = globalThis.document;
    let backdropHidden = true;

    const fakeBackdrop = {
      classList: { contains: (cls) => cls === 'hidden' && backdropHidden }
    };
    globalThis.window = {
      addEventListener: (ev, fn) => {
        if (!winHandlers.has(ev)) winHandlers.set(ev, []);
        winHandlers.get(ev).push(fn);
      },
      removeEventListener: (ev, fn) => {
        const list = winHandlers.get(ev) || [];
        winHandlers.set(ev, list.filter((f) => f !== fn));
      }
    };
    globalThis.document = {
      activeElement: { tagName: 'BODY' },
      getElementById: (id) => (id === 'modalBackdrop' ? fakeBackdrop : null),
      addEventListener: () => {},
      removeEventListener: () => {}
    };

    try {
      const useQuickslot = vi.fn();
      const useSecondarySkill = vi.fn();
      const pickupNearestOrInteract = vi.fn();
      const toggleAutoHunt = vi.fn();
      const onOpenModal = vi.fn();
      const state = {
        player: { classId: 'wizard', level: 25 },
        keysHeld: {},
        uiModalOpen: true,
        activeModalType: 'skills',
        powerSaveActive: false,
        callbacks: { onOpenModal }
      };
      const input = createInputDomain({
        state,
        actions: { useQuickslot, useSecondarySkill, pickupNearestOrInteract, toggleAutoHunt }
      });
      input.bindInputEvents(null);

      const fireKey = (key) => {
        const ev = { key, repeat: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault: vi.fn() };
        for (const fn of winHandlers.get('keydown') || []) fn(ev);
        return ev;
      };

      // 스킬창 활성(activeModalType === 'skills'): 모든 인게임 전투/이동/물약/스킬 키 차단
      for (const k of ['1', '8', '9', '0', 'q', 'f', ' ', 'w', 'a', 's', 'd', 'k', 'i']) {
        fireKey(k);
      }
      expect(useQuickslot).not.toHaveBeenCalled();
      expect(useSecondarySkill).not.toHaveBeenCalled();
      expect(pickupNearestOrInteract).not.toHaveBeenCalled();
      expect(toggleAutoHunt).not.toHaveBeenCalled();
      expect(onOpenModal).not.toHaveBeenCalled();

      // 스킬창 닫힘: K -> openModal('skills'), 0 -> useQuickslot(10), 8 -> useQuickslot(8)
      state.uiModalOpen = false;
      state.activeModalType = null;
      backdropHidden = true;
      fireKey('k');
      fireKey('0');
      fireKey('8');
      expect(onOpenModal).toHaveBeenCalledWith('skills');
      expect(useQuickslot).toHaveBeenCalledWith(10);
      expect(useQuickslot).toHaveBeenCalledWith(8);

      input.unbindInputEvents();
    } finally {
      globalThis.window = origWindow;
      globalThis.document = origDocument;
    }

    // CSS 정적 계약 검증: 2단 분할 스킬창 · max-height: 86dvh · 저높이/세로 분기 존재
    const cssText = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/style.css'), 'utf8');
    expect(cssText).toContain('.classic-modal.has-split-layout.is-skill-split');
    expect(cssText).toContain('.modal-split-layout.skillbook-split-layout.is-split');
    expect(cssText).toContain('html[data-layout-mode="portrait"] .skillbook-split-layout.is-stacked .sb-skill-list');
    expect(cssText).toContain('html[data-low-height="true"] .sb-detail-panel');
  });
});
