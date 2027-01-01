import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import {
  getEquipAffix,
  normalizeEquipAffixId,
  formatAffixedEquipName,
  aggregateEquippedAffixModifiers
} from '../../src/core/equipAffixes.js';
import { SANCTUARY_VICTORY_SUPPLY_PACKAGE } from '../../src/core/sanctuaryWar.js';
import {
  TOP_LEFT_CONSOLIDATED_BUFF_BADGE_IDS,
  resolveHudVisibilityState
} from '../../src/core/hudModel.js';
import { buildAutoPolicyPanelHtml } from '../../src/ui/autoPolicyPanel.js';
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
    getOnlineCount: () => 0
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

describe('[Phase C27] 감정 접두(정화의·회복의) 개편 · 보스 500킬 출현 · 정화의 성수 제거 · 좌상단 통합 버프창 & 전투 집중 UI 토글', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted?.()) SoundEngine.toggleMute?.();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'pushGlobalNotice').mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) 감정 접두 개편: 정화의(arcane)는 언데드 추가 타격치 +10%를 적용하고, 회복의(vital)는 초당 MP 회복 +3을 적용한다', async () => {
    const purifying = getEquipAffix('arcane');
    const recovery = getEquipAffix('vital');

    expect(purifying?.prefix).toBe('정화의');
    expect(purifying?.undeadBonus).toBeCloseTo(0.1, 5);
    expect(purifying?.atk).toBe(0);
    expect(purifying?.bonusMp).toBe(0);
    expect(normalizeEquipAffixId('purifying')).toBe('arcane');
    expect(formatAffixedEquipName('서약의 반지', 'arcane', 3)).toBe('+3 정화의 서약의 반지');

    expect(recovery?.prefix).toBe('회복의');
    expect(recovery?.mpRegenBonus).toBe(3);
    expect(recovery?.bonusHp).toBe(0);
    expect(normalizeEquipAffixId('recovery')).toBe('vital');
    expect(formatAffixedEquipName('철갑 투구', 'vital', 2)).toBe('+2 회복의 철갑 투구');

    // A. 실전 전투 타격 시 정화의 2부위(+20%)가 언데드 대상 피해는 1.20x 증가시키고 비언데드(야수)에는 미적용됨
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5); // variance = 1.0, 치명 미발생 고정
    try {
      const h = createHarness();
      const hero = GameData.createNewCharacter('정화회복검증', 'knight');
      hero.level = 30;
      hero.equipment.weapon = GameData.instantiateEquip('wp_knight_2', 6, null);
      h.loop.startSession('1234', hero.nickname, '1111', hero);
      h.entities.enterMap('ash_forest', 20, 20, true);

      const makeTarget = (tags) => ({
        uid: `target_${tags.join('_')}`,
        slotId: 77,
        spawnSeq: 1,
        monsterId: 'skeleton_archer',
        x: hero.x + 1,
        y: hero.y,
        hp: 5000,
        maxHp: 5000,
        def: 20,
        stunTimer: 0,
        tpl: {
          ...GameData.MONSTERS.skeleton_archer,
          hp: 5000,
          def: 20,
          tags
        }
      });

      h.combat.recalcStats();
      const undeadNoAffix = makeTarget(['undead']);
      h.state.monsters = [undeadNoAffix];
      h.combat.resolvePlayerHitOnMonster(undeadNoAffix, 1.0, { guaranteedHit: true });
      const baseUndeadDmg = 5000 - undeadNoAffix.hp;

      // 정화의 2부위(+20%) 장착
      hero.equipment.ring1 = GameData.instantiateEquip('ring_iron_oath', 0, 'arcane');
      hero.equipment.ring2 = GameData.instantiateEquip('ring_iron_oath', 0, 'arcane');
      // ring_iron_oath 자체 ATK 보너스(+2*2)와 정화의 배율(+20%) 분리를 위해 무접두 반지 대조군 측정
      const plainHeroRings = {
        ring1: GameData.instantiateEquip('ring_iron_oath', 0, null),
        ring2: GameData.instantiateEquip('ring_iron_oath', 0, null)
      };
      hero.equipment.ring1 = plainHeroRings.ring1;
      hero.equipment.ring2 = plainHeroRings.ring2;
      h.combat.recalcStats();
      const undeadPlainRings = makeTarget(['undead']);
      h.state.monsters = [undeadPlainRings];
      h.combat.resolvePlayerHitOnMonster(undeadPlainRings, 1.0, { guaranteedHit: true });
      const plainRingsUndeadDmg = 5000 - undeadPlainRings.hp;
      expect(plainRingsUndeadDmg).toBeGreaterThanOrEqual(baseUndeadDmg);

      hero.equipment.ring1.affixId = 'arcane';
      hero.equipment.ring2.affixId = 'arcane';
      h.combat.recalcStats();
      expect(aggregateEquippedAffixModifiers(hero.equipment).undeadBonus).toBeCloseTo(0.2, 5);

      const undeadPurify = makeTarget(['undead']);
      const beastPurify = makeTarget(['beast']);
      h.state.monsters = [undeadPurify, beastPurify];
      h.combat.resolvePlayerHitOnMonster(undeadPurify, 1.0, { guaranteedHit: true });
      h.combat.resolvePlayerHitOnMonster(beastPurify, 1.0, { guaranteedHit: true });
      const purifyUndeadDmg = 5000 - undeadPurify.hp;
      const purifyBeastDmg = 5000 - beastPurify.hp;

      expect(purifyBeastDmg).toBe(plainRingsUndeadDmg);
      expect(purifyUndeadDmg).toBe(Math.round(plainRingsUndeadDmg * 1.2));

      // B. 회복의 2부위(+6/s) 장착 시 1초(20 × 0.05s 고정 델타 루프 틱) 동안 정확히 +6 MP가 추가 회복됨
      h.state.monsters = [];
      hero.equipment.helm = GameData.instantiateEquip('ar_helm_1', 0, null);
      hero.equipment.cloak = GameData.instantiateEquip('ar_cloak_1', 0, null);
      h.combat.recalcStats();
      hero.mp = 10;
      for (let t = 1; t <= 20; t += 1) {
        h.loop.stepTick(0.05, 1000 + t * 50, 1000 + t * 50);
      }
      const mpGainWithoutRecovery = hero.mp - 10;

      hero.equipment.helm.affixId = 'vital';
      hero.equipment.cloak.affixId = 'vital';
      h.combat.recalcStats();
      expect(h.state.derivedStats.mpRegenBonus).toBe(6);
      hero.mp = 10;
      for (let t = 1; t <= 20; t += 1) {
        h.loop.stepTick(0.05, 3000 + t * 50, 3000 + t * 50);
      }
      const mpGainWithRecovery = hero.mp - 10;
      expect(mpGainWithRecovery - mpGainWithoutRecovery).toBeCloseTo(6, 4);

      await h.loop.disconnectMultiplayer();
    } finally {
      randSpy.mockRestore();
    }
  });

  it('2) 모든 보스 출현 사냥터·던전의 보스 등장 조건이 잡몹 500마리 처치당 1회로 고정되고 499킬까지는 스폰되지 않는다', async () => {
    const bossMaps = Object.values(GameData.MAPS).filter((m) => !m.isSafeZone && m.hasBoss);
    expect(bossMaps.length).toBe(9);
    for (const m of bossMaps) {
      expect(m.killsForBoss, `${m.id} killsForBoss`).toBe(500);
    }

    const h = createHarness();
    const hero = GameData.createNewCharacter('보스오백킬', 'knight');
    hero.level = 40;
    h.loop.startSession('1234', hero.nickname, '1111', hero);
    h.entities.enterMap('ash_forest', 20, 20, true);

    const killDummyMob = (idx) => {
      const mob = {
        uid: `dummy_${idx}`,
        slotId: 1,
        spawnSeq: idx + 1,
        monsterId: 'orc_warrior',
        x: hero.x + 1,
        y: hero.y,
        hp: 1,
        maxHp: 30,
        stunTimer: 0,
        tpl: { ...GameData.MONSTERS.orc_warrior, isBoss: false, drops: [] }
      };
      h.state.monsters = [mob];
      h.combat.resolvePlayerHitOnMonster(mob, 2.0, { guaranteedHit: true });
    };

    // 기존 18킬에서 절대 스폰되지 않고 게이지가 누적됨
    for (let i = 0; i < 18; i += 1) killDummyMob(i);
    expect(h.state.forestBossKillGauge).toBe(18);
    expect(h.state.monsters.some((m) => m.tpl?.isBoss)).toBe(false);

    // 499킬 시점에도 미출현, 500번째 처치 즉시 보스 강림 및 게이지 0 초기화
    h.state.forestBossKillGauge = 498;
    killDummyMob(499);
    expect(h.state.forestBossKillGauge).toBe(499);
    expect(h.state.monsters.some((m) => m.tpl?.isBoss)).toBe(false);

    killDummyMob(500);
    expect(h.state.forestBossKillGauge).toBe(0);
    expect(h.state.monsters.some((m) => m.tpl?.isBoss)).toBe(true);

    await h.loop.disconnectMultiplayer();
  });

  it('3) 정화의 성수(holy_water)가 아이템·상점·드랍·성소 보급·오토 설정·세이브 역직렬화에서 완전히 제거된다', () => {
    expect(GameData.ITEMS.holy_water).toBeUndefined();
    expect(GameData.CONSUMABLES.holy_water).toBeUndefined();
    expect(GameData.SHOP_CATALOG.consumables).not.toContain('holy_water');
    expect(SANCTUARY_VICTORY_SUPPLY_PACKAGE.some((p) => p.itemId === 'holy_water')).toBe(false);

    for (const [tableId, entries] of Object.entries(GameData.DROP_TABLES)) {
      expect(
        entries.some((e) => e.itemId === 'holy_water'),
        `${tableId} holy_water 잔존 금지`
      ).toBe(false);
    }

    const autoHtml = buildAutoPolicyPanelHtml({});
    expect(autoHtml).not.toContain('chkAutoUseHolyWater');
    expect(autoHtml).not.toContain('정화의 성수');

    const hydrated = StorageService.hydrateCharacter({
      character: {
        id: '00000000-0000-0000-0000-000000000270',
        name: '성수제거검증',
        class_id: 'knight',
        level: 30,
        exp: 0,
        cur: 5000,
        warehouse_cur: 0,
        last_map: 'whisper_isle',
        last_x: 13,
        last_y: 15,
        client_prefs: {
          buffs: { hasteRemainSec: 60, holyWaterRemainSec: 180 }
        }
      },
      items: [
        { item_id: 'holy_water', qty: 12, equipped: false, bag_slot: 0 },
        { item_id: 'red_potion', qty: 25, equipped: false, bag_slot: 1 }
      ],
      warehouse: [],
      alignment: 500
    });

    expect(hydrated.consumables.holy_water).toBeUndefined();
    expect(hydrated.consumables.red_potion).toBe(25);
    expect(hydrated.buffs.holyWaterRemainSec).toBe(0);

    hydrated.consumables.holy_water = 9;
    hydrated.buffs.holyWaterRemainSec = 99;
    const patch = StorageService.buildProgressPatch(hydrated);
    expect(patch.items.some((r) => r.item_id === 'holy_water')).toBe(false);
    expect(patch.client_prefs.buffs.holyWaterRemainSec).toBe(0);
  });

  it('4) 좌상단 통합 버프창(#topLeftBuffWindow)에 모든 활성 버프가 모이고 전체 인터페이스 숨김/펼치기 토글이 완비된다', () => {
    const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const styleCss = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/style.css'), 'utf8');

    // 하단 오브 액션바 상단 버프 도크(#orbTempoBuffDock) 제거 및 좌상단 버프창(#topLeftBuffWindow) 집결 확인
    expect(indexHtml).not.toContain('id="orbTempoBuffDock"');
    expect(indexHtml).not.toContain('id="hudHolyWaterBadge"');
    expect(indexHtml).toContain('id="topLeftBuffWindow"');
    expect(indexHtml).toContain('id="topLeftBuffList"');
    expect(indexHtml).toContain('0 / 500 처치');

    // 좌상단 프로필 내부에 통합 버프창이 위치하며 8종 통합 버프 배지를 모두 수용하는지 확인
    const profileStart = indexHtml.indexOf('class="top-left-profile stone-panel"');
    const topRightStart = indexHtml.indexOf('class="top-right-cluster"');
    const topLeftSection = indexHtml.slice(profileStart, topRightStart);
    expect(topLeftSection).toContain('id="topLeftBuffWindow"');
    expect(topLeftSection).toContain('id="btnHudVisibilityToggle"');
    for (const badgeId of TOP_LEFT_CONSOLIDATED_BUFF_BADGE_IDS) {
      expect(topLeftSection).toContain(`id="${badgeId}"`);
    }

    // 전체 인터페이스 숨김/복원 버튼 및 CSS 전투 집중 규칙 검증
    expect(indexHtml).toContain('id="btnHudRestoreFloating"');
    expect(indexHtml).toContain('id="btnPopoverHudHideToggle"');
    expect(styleCss).toContain('.hud-layer.is-hud-hidden > :not(#btnHudRestoreFloating)');

    expect(resolveHudVisibilityState(false)).toEqual({
      hidden: false,
      inlineButtonLabel: '👁 UI 숨김',
      floatingRestoreLabel: '👁 UI 펼치기',
      popoverButtonLabel: '전체 UI 숨기기 (전투 집중)',
      ariaPressed: 'false',
      cameraInsets: null
    });
    expect(resolveHudVisibilityState(true)).toEqual({
      hidden: true,
      inlineButtonLabel: '👁 UI 숨김',
      floatingRestoreLabel: '👁 UI 펼치기',
      popoverButtonLabel: '전체 UI 펼치기',
      ariaPressed: 'true',
      cameraInsets: { top: 0, bottom: 0 }
    });
  });
});
