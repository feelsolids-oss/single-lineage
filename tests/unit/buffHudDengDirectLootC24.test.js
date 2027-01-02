import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import {
  CURRENCY_LABEL,
  TOP_LEFT_SUPPRESSED_SKILL_BADGE_IDS,
  shouldShowTopLeftBuffBadge,
  normalizeCurrencyText,
  classifyUnifiedLogEntry
} from '../../src/core/hudModel.js';
import { tryPatchInventoryCurrencyOnly } from '../../src/ui/inventoryScrollGuard.js';
import { getEquipAffix } from '../../src/core/equipAffixes.js';
import { computeShopPurchaseBounds } from '../../src/core/shopPurchase.js';
import { evaluateAlignmentAtonement } from '../../src/core/alignment.js';
import { evaluateMarketListing, evaluateMarketPurchase } from '../../src/core/consignmentMarket.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createLoopDomain } from '../../src/game/loop.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createHeadlessHarness() {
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
  const logs = [];
  const state = {
    net: { RealtimeClient: noopClient, PresenceManager: noopPresence, ready: Promise.resolve() },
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
    log: (m, c = 'info') => state.callbacks.onLog(m, c)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, entities, combat, input, loop, logs };
}

describe('[Phase C24] 좌상단 버프창 단기 스킬 비노출 · 재화 명칭(뎅) 전환 · 비장비 즉시 인벤토리 획득', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
    vi.spyOn(StorageService, 'pushGlobalNotice').mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) 좌상단 버프창에서 마법사 마력탄환(토글형 평타 대체)은 숨겨지고 마력보호막 등 지속시간 스킬 및 장기 버프는 함께 표시되어야 한다', () => {
    expect(TOP_LEFT_SUPPRESSED_SKILL_BADGE_IDS).toEqual(['hudBasicReplaceBadge']);

    for (const suppressedId of TOP_LEFT_SUPPRESSED_SKILL_BADGE_IDS) {
      expect(shouldShowTopLeftBuffBadge(suppressedId)).toBe(false);
    }

    // 지속시간(초)이 있는 액티브 버프 스킬 6종은 좌상단 통합 버프창에 함께 표시
    expect(shouldShowTopLeftBuffBadge('hudShieldBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudCounterBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudIronwallBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudEvasionBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudAbyssFangBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudGaleBadge')).toBe(true);

    // 장기 아이템/시스템 상태 배지는 좌상단 노출 유지 (정화의 성수 배지는 C27에서 제거)
    expect(shouldShowTopLeftBuffBadge('hudPolyBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudHasteBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudHolyWaterBadge')).toBe(false);
    expect(shouldShowTopLeftBuffBadge('orbBuffStage1Badge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('orbBuffStage2Badge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudTacticalFormBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudCompanionBadge')).toBe(true);
    expect(shouldShowTopLeftBuffBadge('hudPartySynergyBadge')).toBe(true);

    // uiController.js가 좌상단 스킬 배지에 shouldShowTopLeftBuffBadge 가드를 적용하는지 정적 검증
    const uiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/uiController.js'), 'utf8');
    expect(uiSrc).toContain("shouldShowTopLeftBuffBadge('hudBasicReplaceBadge')");
    expect(uiSrc).toContain("shouldShowTopLeftBuffBadge('hudShieldBadge')");
    expect(uiSrc).toContain("shouldShowTopLeftBuffBadge('hudCounterBadge')");
    expect(uiSrc).toContain("shouldShowTopLeftBuffBadge('hudIronwallBadge')");
    expect(uiSrc).toContain("shouldShowTopLeftBuffBadge('hudEvasionBadge')");
    expect(uiSrc).toContain("shouldShowTopLeftBuffBadge('hudAbyssFangBadge')");
    expect(uiSrc).toContain("shouldShowTopLeftBuffBadge('hudGaleBadge')");
  });

  it('2) 게임 재화 명칭이 전 UI·로그·코어 규칙에서 "뎅"으로 표시되고 레거시 치환기도 조사까지 자연스럽게 변환해야 한다', () => {
    expect(CURRENCY_LABEL).toBe('뎅');

    const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toContain('<strong id="hudGoldText">5,000</strong> 뎅');
    expect(indexHtml).toContain('<span class="ps-stat-k">누적 뎅</span>');
    expect(indexHtml).not.toContain('크로니아');

    expect(GameData.MAPS.whisper_isle.npcs.find((n) => n.id === 'npc_warehouse')?.roleTitle).toBe(
      '<아이템·뎅 보관>'
    );
    expect(getEquipAffix('avarice')?.summary).toBe('뎅 획득 +6%');

    const shopBounds = computeShopPurchaseBounds({
      item: GameData.CONSUMABLES.red_potion,
      player: { cur: 0, gold: 0, consumables: {}, bagEquips: [], alignment: 500 }
    });
    expect(shopBounds.disabledReason).toContain('뎅 부족');

    const atoneEval = evaluateAlignmentAtonement({
      alignmentScore: 200,
      steps: 2,
      currentCur: 100,
      mapId: 'whisper_isle'
    });
    expect(atoneEval.reason).toContain('뎅이 부족합니다');

    const mktListEval = evaluateMarketListing({
      player: { mapId: 'whisper_isle', alignment: 500, consumables: { red_potion: 5 } },
      itemEntry: { itemId: 'red_potion', isEquip: false, maxQty: 5, bound: false, locked: false },
      qty: 1,
      askPrice: 5,
      activeListingCount: 0,
      mapsById: GameData.MAPS,
      itemsById: GameData.ITEMS
    });
    expect(mktListEval.reason).toContain('뎅 사이여야 합니다');

    const mktBuyEval = evaluateMarketPurchase({
      buyer: { id: 'b1', cur: 50, consumables: {}, bagEquips: [] },
      buyerCharacterId: 'b1',
      listing: {
        listingId: 'L1',
        itemId: 'red_potion',
        status: 'listed',
        askPrice: 500,
        qty: 1,
        isEquip: false,
        sellerId: 's1',
        isMine: false
      }
    });
    expect(mktBuyEval.reason).toContain('뎅이 부족합니다');

    // 로그 분류기 및 토큰 하이라이터가 '+1,250 뎅'을 loot/gold로 정확히 인식
    const parsedLog = classifyUnifiedLogEntry('+1,250 뎅 및 [별철] 1개를 획득했습니다.', 'info');
    expect(parsedLog.categoryKey).toBe('loot');
    expect(
      parsedLog.segments.some((s) => s.text.includes('1,250 뎅') && s.highlightClass === 'log-hl-gold')
    ).toBe(true);

    // 과거 우편 본문 치환기 조사 보정 확인
    expect(
      normalizeCurrencyText('보유 크로니아가 부족하며 500 크로니아를 차감해 크로니아로 정산합니다.')
    ).toBe('보유 뎅이 부족하며 500 뎅을 차감해 뎅으로 정산합니다.');

    const curEl = { textContent: '0' };
    expect(
      tryPatchInventoryCurrencyOnly(
        { querySelector: (sel) => (sel === '[data-inv-cur-display]' ? curEl : null) },
        9870
      )
    ).toBe(true);
    expect(curEl.textContent).toBe('9,870 뎅');
  });

  it('3) 몬스터 처치 시 장비 아이템만 땅에 드랍되고, 뎅·소모품·재료 등 비장비는 즉시 인벤토리로 획득되어야 한다', async () => {
    const h = createHeadlessHarness();
    const hero = GameData.createNewCharacter('직획득검증', 'knight');
    hero.level = 35;
    hero.cur = 1000;
    hero.gold = 1000;
    hero.consumables = {};
    hero.bagEquips = [];
    h.loop.startSession('1234', hero.nickname, '1111', hero);
    h.combat.recalcStats();
    h.entities.enterMap('ash_forest', 20, 20, true);
    h.state.groundDrops.length = 0;

    // 장비 1종(wp_knight_1) + 소모품 1종(red_potion) + 재료 1종(ash_iron_ore)을 100% 드랍하는 합성 몬스터 처치
    const testMob = {
      uid: 'mob_direct_loot_test',
      slotId: 91,
      spawnSeq: 1,
      monsterId: 'orc_warrior',
      x: hero.x + 1.0,
      y: hero.y,
      hp: 1,
      maxHp: 50,
      stunTimer: 0,
      tpl: {
        ...GameData.MONSTERS.orc_warrior,
        isBoss: false,
        goldMin: 250,
        goldMax: 250,
        drops: [
          { itemId: 'wp_knight_1', chance: 1.0, min: 1, max: 1 },
          { itemId: 'red_potion', chance: 1.0, min: 2, max: 2 },
          { itemId: 'ash_iron_ore', chance: 1.0, min: 3, max: 3 }
        ]
      }
    };
    h.state.monsters.push(testMob);

    h.combat.resolvePlayerHitOnMonster(testMob, 3.0, { guaranteedHit: true });

    // 1) 재화(250 뎅) 및 비장비(붉은 회복약 2개, 잿빛 철광석 3개)는 땅에 떨어지지 않고 즉시 보유량에 반영
    expect(hero.cur).toBe(1250);
    expect(hero.consumables.red_potion).toBe(2);
    expect(hero.consumables.ash_iron_ore).toBe(3);

    // 2) 바닥 드랍(groundDrops)에는 오직 장비 아이템(wp_knight_1) 1개만 존재해야 함
    expect(h.state.groundDrops).toHaveLength(1);
    expect(h.state.groundDrops[0].kind).toBe('equip');
    expect(h.state.groundDrops[0].templateId).toBe('wp_knight_1');

    // 3) 로그에도 '250 뎅' 및 비장비 즉시 획득 메시지가 기록됨
    expect(h.logs.some((l) => l.msg.includes('250 뎅을 획득했습니다.'))).toBe(true);
    expect(h.logs.some((l) => l.msg.includes(`[${GameData.CONSUMABLES.red_potion.name}] 2개를 획득했습니다.`))).toBe(
      true
    );
    expect(
      h.logs.some((l) => l.msg.includes(`[${GameData.ITEMS.ash_iron_ore.name}] 3개를 획득했습니다.`))
    ).toBe(true);

    // 4) 바닥에 남은 장비 아이템은 기존대로 줍기 동작 시 장비 가방(bagEquips)으로 정상 획득됨
    expect(h.entities.collectDrop(0)).toBe(true);
    expect(h.state.groundDrops).toHaveLength(0);
    expect(hero.bagEquips).toHaveLength(1);
    expect(hero.bagEquips[0].templateId).toBe('wp_knight_1');

    await h.loop.disconnectMultiplayer();
  });
});
