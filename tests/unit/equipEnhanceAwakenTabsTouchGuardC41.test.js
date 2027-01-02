import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createEmptyAncientRelicState } from '../../src/core/ancientRelicAwakening.js';
import {
  computeEquipmentDomSignature,
  tryPatchEquipmentLiveStatsOnly,
  createModalPointerGuard
} from '../../src/ui/inventoryScrollGuard.js';
import { createAncientRelicPanelController } from '../../src/ui/ancientRelicPanel.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createMockAncientRelicHost() {
  let html = '';
  let nodes = [];

  function parseAttributes(attrStr) {
    const attrs = {};
    const re = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
    let m;
    while ((m = re.exec(attrStr)) !== null) {
      if (!m[1]) continue;
      attrs[m[1]] = m[2] !== undefined ? m[2] : '';
    }
    return attrs;
  }

  function rebuildVirtualNodes(rawHtml) {
    nodes = [];
    const openTagRe = /<(button|strong|div|span)\b([^>]*)>/g;
    let m;
    while ((m = openTagRe.exec(rawHtml)) !== null) {
      const tag = m[1];
      const attrs = parseAttributes(m[2] || '');
      const afterOpenIdx = m.index + m[0].length;
      const closeIdx = rawHtml.indexOf(`</${tag}>`, afterOpenIdx);
      const innerSlice = closeIdx >= 0 ? rawHtml.slice(afterOpenIdx, closeIdx) : '';
      const listeners = {};
      const node = {
        tagName: tag.toUpperCase(),
        attrs,
        disabled: Object.prototype.hasOwnProperty.call(attrs, 'disabled'),
        textContent: String(innerSlice).replace(/<[^>]+>/g, '').trim(),
        style: {},
        classList: { toggle() {} },
        getAttribute(name) {
          return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
        },
        addEventListener(ev, fn) {
          listeners[ev] = listeners[ev] || [];
          listeners[ev].push(fn);
        },
        click() {
          if (node.disabled) return;
          for (const fn of listeners.click || []) fn();
        }
      };
      nodes.push(node);
    }
  }

  function matchesSelector(node, sel) {
    if (sel.startsWith('#')) {
      return node.attrs.id === sel.slice(1);
    }
    const attrValMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(sel);
    if (attrValMatch) {
      return node.attrs[attrValMatch[1]] === attrValMatch[2];
    }
    const attrOnlyMatch = /^\[([a-zA-Z0-9_-]+)\]$/.exec(sel);
    if (attrOnlyMatch) {
      return Object.prototype.hasOwnProperty.call(node.attrs, attrOnlyMatch[1]);
    }
    return false;
  }

  return {
    get innerHTML() {
      return html;
    },
    set innerHTML(next) {
      html = String(next || '');
      rebuildVirtualNodes(html);
    },
    querySelector(sel) {
      return nodes.find((n) => matchesSelector(n, sel)) || null;
    },
    querySelectorAll(sel) {
      return nodes.filter((n) => matchesSelector(n, sel));
    }
  };
}

function createDarkAssassinHarness() {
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

  const player = GameData.createNewCharacter('단검테스터', 'dark', '1234', '1111');
  player.level = 60;
  player.exp = 0;
  player.cur = 1640300;
  player.gold = 1640300;
  player.ancientRelic = {
    ...createEmptyAncientRelicState(),
    earnedExp: 5539111,
    spentExp: 0,
    availableExp: 5539111
  };
  const helm = GameData.instantiateEquip('craft_helm_ashguard', 25, 'arcane', { identified: true });
  helm.locked = true;
  helm.randomStats = { affix_tier: 5 };
  player.equipment.helm = helm;
  player.consumables.ancient_dragon_relic = 3673;
  player.consumables.black_wyrm_scale = 1226;
  player.consumables.bound_abyss_crystal = 8972;
  player.consumables.star_iron = 5929;
  player.consumables.hellfire_ember = 9999;
  player.consumables.abyssal_bone_shard = 2816;
  player.consumables.arcane_parchment_scrap = 3973;
  player.consumables.archwyrm_flame_heart = 176;

  state.player = player;
  combat.recalcStats();
  entities.enterMap('whisper_isle', 14, 14, true);
  state.monsters = [];
  return { state, combat, player };
}

describe('[Phase C41] 장비·모루 전용 강화·각성 상단 탭 · 10슬롯 빠른 선택 · 모바일 오토 중 터치 유실 방지', () => {
  it('1) createModalPointerGuard는 터치/포인터 입력~클릭 정착 구간 동안 배경 재렌더를 보류하고 해제 직후 플러시해야 한다', () => {
    vi.useFakeTimers();
    try {
      let now = 1000;
      const guard = createModalPointerGuard({
        holdAfterUpMs: 260,
        maxHoldMs: 1400,
        nowFn: () => now
      });
      const flushSpy = vi.fn();

      expect(guard.isInteracting()).toBe(false);

      // 손가락 터치 시작 (pointerdown)
      guard.onPointerDown(now);
      expect(guard.isInteracting()).toBe(true);

      // 자동사냥 드롭/골드 갱신 도착 -> 즉시 innerHTML 재구축 대신 보류
      guard.deferRender();
      expect(guard.hasDeferredRender()).toBe(true);

      // 90ms 뒤 손가락 뗌 (pointerup) -> click 이벤트 발화를 위해 260ms 동안 여전히 보호
      now = 1090;
      guard.onPointerUp(flushSpy, now);
      expect(guard.isInteracting()).toBe(true);
      expect(flushSpy).not.toHaveBeenCalled();

      // 정착 시간(260ms + 여유) 경과 후 보류된 배경 갱신이 정확히 1회 실행됨
      now = 1380;
      vi.advanceTimersByTime(300);
      expect(guard.isInteracting()).toBe(false);
      expect(flushSpy).toHaveBeenCalledTimes(1);
      expect(guard.hasDeferredRender()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('2) 자동사냥 중 성향·일시 스킬 버프 스탯·타 부위 드롭 변동 시 장비창 DOM 시그니처가 흔들리지 않고 스탯만 인플레이스 패치되어야 한다', () => {
    const { player } = createDarkAssassinHarness();
    const baseSig = computeEquipmentDomSignature(
      player,
      { atk: 240, def: 548, maxHp: 4925, maxMp: 897, crit: 0.34 },
      { selectedEquipSlot: 'helm', equipModeTab: 'paperdoll' }
    );

    // 사냥 중 몬스터 처치로 성향 상승 + 암살자 버프 발동으로 ATK/CRIT 일시 상승 + 타 부위(무기) 가방 드롭
    player.alignment = 1000;
    player.stats.kills = (player.stats.kills || 0) + 5;
    player.bagEquips.push(GameData.instantiateEquip('wp_dark_2', 0));

    const combatTickSig = computeEquipmentDomSignature(
      player,
      { atk: 288, def: 548, maxHp: 4925, maxMp: 897, crit: 0.49 },
      { selectedEquipSlot: 'helm', equipModeTab: 'paperdoll' }
    );
    expect(combatTickSig).toBe(baseSig);

    // DOM 파괴 없이 우측 능력치 숫자만 인플레이스 패치 확인
    const cells = {
      hpMp: { textContent: '4,925 / 897' },
      atk: { textContent: '240' },
      def: { textContent: '548' },
      crit: { textContent: '34%' },
      atkSpeed: { textContent: '1.45배' },
      moveSpeed: { textContent: '1.20배' },
      kills: { textContent: '100마리' },
      bossKills: { textContent: '3회' }
    };
    const mockBody = {
      querySelector(sel) {
        const m = /^\[data-eq-live-stat="([^"]+)"\]$/.exec(sel);
        return m ? cells[m[1]] || null : null;
      }
    };
    const patched = tryPatchEquipmentLiveStatsOnly(mockBody, player, {
      atk: 288,
      def: 560,
      maxHp: 5010,
      maxMp: 910,
      crit: 0.49,
      atkSpeedMult: 1.62,
      moveSpeedMult: 1.25
    });
    expect(patched).toBe(true);
    expect(cells.atk.textContent).toBe('288');
    expect(cells.crit.textContent).toBe('49%');
    expect(cells.kills.textContent).toBe('5마리');

    // 탭 전환(paperdoll -> enhance -> awakening) 시에는 시그니처가 즉시 변경되어야 한다
    const enhanceTabSig = computeEquipmentDomSignature(
      player,
      { atk: 288, def: 560, maxHp: 5010, maxMp: 910, crit: 0.49 },
      { selectedEquipSlot: 'helm', equipModeTab: 'enhance' }
    );
    expect(enhanceTabSig).not.toBe(baseSig);
  });

  it('3) 잠금(🔒) 상태의 +25 투구도 슬롯 각성 탭에서 즉시 ★1성 확정 각성이 눌리고, 재료 추가 드롭 시 DOM 재구축 없이 수량만 패치되어야 한다', async () => {
    const { state, combat, player } = createDarkAssassinHarness();
    let latestSig = '';
    let latestSlot = 'weapon';
    const progressionResults = [];

    const panel = createAncientRelicPanelController({
      getState: () => state,
      getLayoutState: () => ({ mode: 'landscape', isSplitModal: true }),
      getAncientRelicState: () => combat.getAncientRelicState(),
      imprintRelic: (id) => combat.imprintAncientRelic(id),
      awakenSlot: (sl) => combat.awakenEquipmentSlot(sl),
      onSignatureChange: (sig) => {
        latestSig = sig;
      },
      onSelectSlot: (sl) => {
        latestSlot = sl;
      },
      onProgressionResult: (payload) => {
        progressionResults.push(payload);
      }
    });

    const host = createMockAncientRelicHost();
    panel.openWithContext({ tab: 'awakening', slot: 'helm' });
    panel.render(host);

    expect(panel.getActiveTab()).toBe('awakening');
    expect(panel.getSelectedSlot()).toBe('helm');
    expect(latestSig).toBe(panel.getLiveSignature());

    const awakenBtnBeforeDrop = host.querySelector('#btnExecuteSlotAwaken');
    expect(awakenBtnBeforeDrop).not.toBeNull();
    expect(awakenBtnBeforeDrop.disabled).toBe(false);
    expect(awakenBtnBeforeDrop.textContent).toContain('[투구] ★1성 확정 각성');

    // 사냥 중 보스 재료(고룡의 잔해) 1개 추가 획득 -> 충분 상태가 동일하므로 시그니처 불변 & 버튼 DOM 보존!
    player.consumables.ancient_dragon_relic += 1;
    expect(panel.getLiveSignature()).toBe(latestSig);
    panel.patchLiveValues(host);
    expect(host.querySelector('#btnExecuteSlotAwaken')).toBe(awakenBtnBeforeDrop);
    expect(host.querySelector('[data-ar-mat-qty="ancient_dragon_relic"]').textContent).toContain('3,674 / 2');

    // 다른 슬롯(무기) 클릭 후 다시 투구 슬롯 클릭 시 onSelectSlot & onSignatureChange 즉시 동기화
    host.querySelector('[data-ar-select-slot="weapon"]').click();
    expect(latestSlot).toBe('weapon');
    expect(latestSig).toBe(panel.getLiveSignature());
    host.querySelector('[data-ar-select-slot="helm"]').click();
    expect(latestSlot).toBe('helm');

    // 잠금(🔒) 상태인 +25 잿빛 수호 투구 슬롯 ★1성 각성 실행!
    const defBefore = state.derivedStats.def;
    host.querySelector('#btnExecuteSlotAwaken').click();
    await new Promise((r) => setTimeout(r, 15));

    expect(player.ancientRelic.slotAwakenings.helm).toBe(1);
    expect(state.derivedStats.def).toBeGreaterThan(defBefore);
    expect(progressionResults).toHaveLength(1);
    expect(progressionResults[0].kind).toBe('slot_awaken');
    expect(progressionResults[0].result.ok).toBe(true);
    expect(progressionResults[0].result.newStar).toBe(1);
  });

  it('4) uiController에 장비창·철루 전용 [🔨 장비 강화] · [⚡ 장비 각성 · 유물] 상단 탭과 10-슬롯 빠른 선택 바가 연결되어야 한다', () => {
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    expect(uiSrc).toContain('renderEquipmentModeTabs(st)');
    expect(uiSrc).toContain('data-equip-mode="paperdoll"');
    expect(uiSrc).toContain('data-equip-mode="enhance"');
    expect(uiSrc).toContain('data-equip-mode="awakening"');
    expect(uiSrc).toContain('data-forge-mode="awakening"');
    expect(uiSrc).toContain('data-pd-open-enhance');
    expect(uiSrc).toContain('data-pd-open-awaken');
    expect(uiSrc).toContain('id="forgeEquippedQuickStrip"');
    expect(uiSrc).toContain('data-forge-quick-slot');
    expect(uiSrc).toContain('modalPointerGuard.onPointerDown()');
  });
});
