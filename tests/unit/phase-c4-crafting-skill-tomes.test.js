import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { getUiIcon } from '../../src/gfx/uiAtlas.js';
import {
  CRAFT_REJECT_CODES,
  TOME_LEARN_CODES,
  clampCraftQuantity,
  listCraftRecipes,
  calcMaxCraftableQuantity,
  evaluateCraftRecipe,
  evaluateSkillTomeLearn,
  sanitizeUnlockedSkills
} from '../../src/core/crafting.js';
import {
  SKILL_QUICKSLOT_CODES,
  getDefaultSkillQuickslots,
  sanitizeSkillQuickslots,
  reduceSkillQuickslots
} from '../../src/core/skillBook.js';
import { decideAutoActions, calcReserveMp } from '../../src/core/autoPolicy.js';
import {
  CAST_REJECT_CODES,
  isSkillUnlocked,
  evaluateSkillUnlock,
  evaluateSkillCast,
  findClassSkill
} from '../../src/core/rules.js';
import { resolveAdaptiveLayoutState } from '../../src/ui/layoutMode.js';
import { resolveCraftModalSplit } from '../../src/ui/craftingPanel.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';

function createC4Harness() {
  const logs = [];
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
    log: (msg, cat) => logs.push({ msg, cat })
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  const input = Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, actions, entities, combat, input, loop, logs };
}

function bootC4Hero(classId = 'knight', level = 35) {
  const h = createC4Harness();
  const hero = GameData.createNewCharacter(`c4_${classId}`, classId);
  hero.id = `char_c4_${classId}`;
  hero.level = level;
  h.loop.startSession('1234', hero.nickname, '1111', hero);
  h.loop.stopLoop();
  h.state.activeCharacterId = hero.id;
  h.combat.recalcStats();
  hero.hp = h.state.derivedStats.maxHp;
  hero.mp = h.state.derivedStats.maxMp;
  h.entities.enterMap('ash_forest', 20, 20, true);
  h.state.monsters.forEach((m) => {
    m.x = 37;
    m.y = 37;
  });
  h.logs.length = 0;
  return { h, hero };
}

describe('[Phase C4] 대장장이 철루 제작 공방(crafting.js · api_craft_item) 및 비전 각인서 상위 스킬(api_learn_skill_tome)', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) 재료 5종·비전 각인서 4종·레시피 13종 데이터 무결성 및 무기 DPS 위계(제작 영웅 < 공용 전설 < 시그니처 전설) 보존', () => {
    const expectedMaterials = [
      'ash_iron_ore',
      'mutated_beast_hide',
      'ancient_bone_shard',
      'hellfire_ember',
      'arcane_parchment_scrap'
    ];
    for (const matId of expectedMaterials) {
      const item = GameData.ITEMS[matId];
      expect(item).toBeTruthy();
      expect(item.stackable).toBe(true);
      expect(item.slot).toBe('material');
      expect(getUiIcon(item.sprite).isFallback).toBe(false);
    }

    const expectedTomes = [
      ['tome_ironwall_roar', 'knight', 32, 'ironwall_roar'],
      ['tome_spirit_pierce_arrow', 'elf', 32, 'spirit_pierce_arrow'],
      ['tome_holy_light_judgment', 'wizard', 34, 'holy_light_judgment'],
      ['tome_abyss_fang', 'dark', 32, 'abyss_fang']
    ];
    for (const [tomeId, reqCls, reqLv, skillId] of expectedTomes) {
      const tome = GameData.SKILL_TOMES[tomeId];
      expect(tome).toBeTruthy();
      expect(tome.kind).toBe('skill_tome');
      expect(tome.stackable).toBe(true);
      expect(tome.requiredClass).toBe(reqCls);
      expect(tome.requiredLevel).toBe(reqLv);
      expect(tome.skillId).toBe(skillId);
      expect(getUiIcon(tome.sprite).isFallback).toBe(false);

      const sk = GameData.SKILLS[skillId];
      expect(sk.unlockType).toBe('tome');
      expect(sk.requiredTomeId).toBe(tomeId);
    }

    expect(GameData.CRAFT_RECIPES).toHaveLength(43);
    expect(listCraftRecipes(GameData.CRAFT_RECIPES, { category: 'weapon' })).toHaveLength(8);
    expect(listCraftRecipes(GameData.CRAFT_RECIPES, { category: 'armor' })).toHaveLength(29);
    expect(listCraftRecipes(GameData.CRAFT_RECIPES, { category: 'arcane' })).toHaveLength(6);

    // 무기 공격력·DPS 위계 절대 보존: 제작 영웅 < 공용 교차 전설(업화의 마검 등) < 직업 시그니처 전설
    const weaponChecks = [
      { classId: 'knight', crafted: 'craft_sword_ashforged', crossLegend: 'sword_hellfire', sigLegend: 'sword_judgment' },
      { classId: 'elf', crafted: 'craft_bow_ironwood', crossLegend: 'sword_hellfire', sigLegend: 'bow_abyss' },
      { classId: 'wizard', crafted: 'craft_staff_ashbone', crossLegend: 'sword_hellfire', sigLegend: 'staff_ember' },
      { classId: 'dark', crafted: 'craft_dual_fangblade', crossLegend: 'dual_thunder', sigLegend: 'dual_thunder' }
    ];
    for (const wc of weaponChecks) {
      const cItem = GameData.ITEMS[wc.crafted];
      const sigItem = GameData.ITEMS[wc.sigLegend];
      expect(cItem.grade).toBe('unique');
      expect(cItem.atk).toBeLessThan(sigItem.atk);
      if (wc.classId !== 'dark') {
        const crossItem = GameData.ITEMS[wc.crossLegend];
        expect(cItem.atk).toBeLessThan(crossItem.atk);
      }
    }
  });

  it('2) crafting.js 순수 검증: 재료/크로니아 부족·충족·수량 경계값(1~99/장비 1 고정)·스택/가방 상한·예상 차감 결과 산출', () => {
    const itemsById = GameData.ITEMS;
    const weaponRecipe = GameData.CRAFT_RECIPES_BY_ID.recipe_craft_sword_ashforged;
    const stackRecipe = GameData.CRAFT_RECIPES_BY_ID.recipe_refine_star_iron;

    expect(clampCraftQuantity(15, { stackable: false })).toBe(1);
    expect(clampCraftQuantity(0, { stackable: true })).toBe(1);
    expect(clampCraftQuantity(150, { stackable: true })).toBe(99);

    // 1. 재료 부족 시 정확한 부족분 산출 (recipe_craft_sword_ashforged: ash_iron_ore 12, ancient_bone_shard 6, hellfire_ember 2, croniaCost 8500)
    const shortMat = evaluateCraftRecipe({
      recipe: weaponRecipe,
      qty: 1,
      cur: 20000,
      stocks: { ash_iron_ore: 10, ancient_bone_shard: 6, hellfire_ember: 1 },
      itemsById
    });
    expect(shortMat.canCraft).toBe(false);
    expect(shortMat.code).toBe(CRAFT_REJECT_CODES.INSUFFICIENT_MATERIALS);
    expect(shortMat.missingMaterials.map((m) => [m.itemId, m.deficitQty])).toEqual([
      ['ash_iron_ore', 2],
      ['hellfire_ember', 1]
    ]);

    // 2. 재료는 충분하나 크로니아 부족 시 부족 크로니아 산출
    const shortCronia = evaluateCraftRecipe({
      recipe: weaponRecipe,
      qty: 1,
      cur: 5000,
      stocks: { ash_iron_ore: 30, ancient_bone_shard: 20, hellfire_ember: 10 },
      itemsById
    });
    expect(shortCronia.canCraft).toBe(false);
    expect(shortCronia.code).toBe(CRAFT_REJECT_CODES.INSUFFICIENT_CRONIA);
    expect(shortCronia.deficitCronia).toBe(3500);

    // 3. 비스택 장비 2개 이상 요청 시 거부, 수량 경계값(0, 100, 소수) 거부
    expect(
      evaluateCraftRecipe({
        recipe: weaponRecipe,
        qty: 2,
        cur: 200000,
        stocks: { ash_iron_ore: 60, ancient_bone_shard: 40, hellfire_ember: 20 },
        itemsById
      }).code
    ).toBe(CRAFT_REJECT_CODES.NON_STACKABLE_MULTI_QTY);

    expect(
      evaluateCraftRecipe({
        recipe: stackRecipe,
        qty: 0,
        cur: 200000,
        stocks: { ash_iron_ore: 100, hellfire_ember: 100 },
        itemsById
      }).code
    ).toBe(CRAFT_REJECT_CODES.INVALID_QTY);

    expect(
      evaluateCraftRecipe({
        recipe: stackRecipe,
        qty: 100,
        cur: 5000000,
        stocks: { ash_iron_ore: 5000, hellfire_ember: 5000 },
        itemsById
      }).code
    ).toBe(CRAFT_REJECT_CODES.INVALID_QTY);

    // 4. 장비 가방 150칸 포화 및 스택 9,999 상한 거부
    expect(
      evaluateCraftRecipe({
        recipe: weaponRecipe,
        qty: 1,
        cur: 200000,
        stocks: { ash_iron_ore: 30, ancient_bone_shard: 20, hellfire_ember: 10 },
        bagEquipCount: 150,
        itemsById
      }).code
    ).toBe(CRAFT_REJECT_CODES.INVENTORY_FULL);

    expect(
      evaluateCraftRecipe({
        recipe: stackRecipe,
        qty: 5,
        cur: 200000,
        stocks: { ash_iron_ore: 100, hellfire_ember: 50, star_iron: 9997 },
        itemsById
      }).code
    ).toBe(CRAFT_REJECT_CODES.STACK_CAP_EXCEEDED);

    // 5. 조건 충족 시 예상 차감·지급(0개 도달 재료 키 제거 포함) 정확히 계산 (recipe_refine_star_iron: ash_iron_ore 6, hellfire_ember 1, croniaCost 1200)
    const okStack = evaluateCraftRecipe({
      recipe: stackRecipe,
      qty: 3,
      cur: 5000,
      stocks: { ash_iron_ore: 18, hellfire_ember: 5, star_iron: 2 },
      itemsById
    });
    expect(okStack.canCraft).toBe(true);
    expect(okStack.code).toBe(CRAFT_REJECT_CODES.OK);
    expect(okStack.expectedOutcome).toMatchObject({
      recipeId: 'recipe_refine_star_iron',
      craftQty: 3,
      resultItemId: 'star_iron',
      resultQty: 3,
      curBefore: 5000,
      curAfter: 1400,
      croniaSpent: 3600
    });
    expect(okStack.expectedOutcome.stocksAfter.ash_iron_ore).toBeUndefined();
    expect(okStack.expectedOutcome.stocksAfter.hellfire_ember).toBe(2);
    expect(okStack.expectedOutcome.stocksAfter.star_iron).toBe(5);

    expect(
      calcMaxCraftableQuantity({
        recipe: stackRecipe,
        resultItem: itemsById.star_iron,
        snapshot: {
          cur: 5000,
          stocks: { ash_iron_ore: 18, hellfire_ember: 5 },
          usedStackSlots: 2,
          bagEquipCount: 0,
          totalItemRows: 2,
          unlockedSkills: []
        }
      })
    ).toBe(3);

    // 6. 제작 공방 모달 3모드 분할 판정(portrait 단일 스택, square/landscape 2단 분할)
    expect(resolveCraftModalSplit(resolveAdaptiveLayoutState({ width: 390, height: 844 }))).toBe(false);
    expect(resolveCraftModalSplit(resolveAdaptiveLayoutState({ width: 844, height: 390 }))).toBe(true);
    expect(resolveCraftModalSplit(resolveAdaptiveLayoutState({ width: 800, height: 800 }))).toBe(true);
  });

  it('3) 비전 각인서 해금 자격·미습득 시 장착/시전/오토 원천 차단·직업 불일치/중복 습득 소모 방지 검증', () => {
    const knightCls = GameData.CLASSES.knight;
    const wizCls = GameData.CLASSES.wizard;
    const roarSk = findClassSkill(knightCls, 'ironwall_roar');
    const roarTome = GameData.SKILL_TOMES.tome_ironwall_roar;
    const holyTome = GameData.SKILL_TOMES.tome_holy_light_judgment;
    const holySk = findClassSkill(wizCls, 'holy_light_judgment');

    // 레벨 40이어도 각인서 미습득 시 해금 불가(LOCKED_TOME)
    expect(isSkillUnlocked(roarSk, 40, { unlockedSkills: [] })).toBe(false);
    expect(evaluateSkillUnlock(roarSk, 40, { unlockedSkills: [] })).toMatchObject({
      unlocked: false,
      unlockType: 'tome',
      requiredTomeId: 'tome_ironwall_roar',
      tomeLearned: false,
      lockReason: 'LOCKED_TOME'
    });

    // 각인서를 습득했더라도 요구 레벨 미만이면 해금 불가(LOCKED_LEVEL)
    expect(isSkillUnlocked(roarSk, 30, { unlockedSkills: ['ironwall_roar'] })).toBe(false);
    expect(isSkillUnlocked(roarSk, 32, { unlockedSkills: ['ironwall_roar'] })).toBe(true);

    // 퀵슬롯 배정 및 로컬 복원 정화 시 미습득 각인서 스킬 차단
    const baseSlots = getDefaultSkillQuickslots(knightCls, { level: 40, unlockedSkills: [] });
    expect(baseSlots).toEqual(['shock_stun', 'counter_stance', null]);
    expect(
      reduceSkillQuickslots(
        baseSlots,
        { type: 'ASSIGN', slotIndex: 2, skillId: 'ironwall_roar' },
        { cls: knightCls, level: 40, unlockedSkills: [] }
      )
    ).toMatchObject({
      ok: false,
      code: SKILL_QUICKSLOT_CODES.SKILL_LOCKED
    });
    expect(
      sanitizeSkillQuickslots(['shock_stun', 'counter_stance', 'ironwall_roar'], {
        cls: knightCls,
        level: 40,
        unlockedSkills: []
      })
    ).toEqual(['shock_stun', 'counter_stance', null]);

    // 시전 판정 차단
    expect(
      evaluateSkillCast({
        skill: roarSk,
        cls: knightCls,
        player: { level: 40, hp: 500, mp: 200, unlockedSkills: [] },
        enforceUnlockLevel: true
      })
    ).toMatchObject({
      allowed: false,
      code: CAST_REJECT_CODES.SKILL_LOCKED,
      lockReason: 'LOCKED_TOME'
    });

    // 스마트 오토: 미습득 시 발동 제외, 습득 후 발동하되 최소 보존 MP 20% 엄수
    const autoBaseInput = {
      autoHunt: true,
      inSafeZone: false,
      hp: 800,
      maxHp: 1000,
      mp: 100,
      maxMp: 200,
      classId: 'knight',
      level: 40,
      skills: knightCls.skillTree,
      cooldowns: { shock_stun: 9, counter_stance: 9, ironwall_roar: 0 },
      buffs: { counterStanceRemainSec: 5, ironwallRoarRemainSec: 0 },
      hasTarget: true,
      inCombat: true,
      settings: { mpReservePct: 20 }
    };
    expect(decideAutoActions({ ...autoBaseInput, unlockedSkills: [] }).skill).toBeNull();
    expect(
      decideAutoActions({ ...autoBaseInput, unlockedSkills: ['ironwall_roar'] }).skill?.id
    ).toBe('ironwall_roar');

    // MP가 보존선(200 * 20% = 40) + 스킬 비용(22) 미만(예: 55 -> 사용 시 33 < 40)이면 시전 보류
    expect(calcReserveMp(200, { mpReservePct: 20 })).toBe(40);
    expect(
      decideAutoActions({
        ...autoBaseInput,
        mp: 55,
        unlockedSkills: ['ironwall_roar']
      }).skill
    ).toBeNull();

    // evaluateSkillTomeLearn 경계 조건 4종: 직업 불일치, 레벨 부족, 미보유, 중복 습득(소모 0)
    expect(
      evaluateSkillTomeLearn({
        player: { classId: 'knight', level: 40, consumables: { tome_holy_light_judgment: 1 } },
        tomeItem: holyTome,
        skill: holySk
      })
    ).toMatchObject({ allowed: false, code: TOME_LEARN_CODES.CLASS_MISMATCH, stockAfter: 1 });

    expect(
      evaluateSkillTomeLearn({
        player: { classId: 'knight', level: 31, consumables: { tome_ironwall_roar: 1 } },
        tomeItem: roarTome,
        skill: roarSk
      })
    ).toMatchObject({ allowed: false, code: TOME_LEARN_CODES.LEVEL_TOO_LOW, deficitLevels: 1 });

    expect(
      evaluateSkillTomeLearn({
        player: { classId: 'knight', level: 35, consumables: {} },
        tomeItem: roarTome,
        skill: roarSk
      })
    ).toMatchObject({ allowed: false, code: TOME_LEARN_CODES.TOME_NOT_OWNED });

    expect(
      evaluateSkillTomeLearn({
        player: {
          classId: 'knight',
          level: 35,
          unlockedSkills: ['ironwall_roar'],
          consumables: { tome_ironwall_roar: 2 }
        },
        tomeItem: roarTome,
        skill: roarSk
      })
    ).toMatchObject({
      allowed: false,
      code: TOME_LEARN_CODES.ALREADY_LEARNED,
      stockAfter: 2
    });

    expect(sanitizeUnlockedSkills(['ironwall_roar', 'ironwall_roar', ' bad id ', 'abyss_fang'])).toEqual([
      'ironwall_roar',
      'abyss_fang'
    ]);
  });

  it('4) 서버 권위 RPC 연동: 미저장 saveGate 선플러시 보장, RPC 실패 시 무증상 로컬 폴백 0건, 습득 후 신규 스킬 4종 전투 동작 검증', async () => {
    vi.spyOn(SessionManager, 'getToken').mockReturnValue('sess_test_c4_token');
    const callOrder = [];
    const saveSpy = vi.spyOn(StorageService, 'saveGame').mockImplementation(async () => {
      callOrder.push('save_progress');
      return { ok: true, remote: true };
    });

    const { h, hero } = bootC4Hero('knight', 35);
    hero.cur = 150000;
    hero.gold = 150000;
    hero.consumables.ash_iron_ore = 30;
    hero.consumables.ancient_bone_shard = 20;
    hero.consumables.hellfire_ember = 10;
    hero.consumables.tome_ironwall_roar = 1;

    // dirty saveGate 상태 유발 후 RPC 실패 시 무증상 로컬 폴백 절대 금지 검증
    h.state.saveGate.markDirty();
    const craftFailSpy = vi.spyOn(StorageService, 'craftItem').mockImplementation(async () => {
      callOrder.push('craft_item_fail');
      return { ok: false, code: 'NETWORK_ERROR', error: '네트워크 오류' };
    });

    const failedCraft = await h.combat.craftItem('recipe_craft_sword_ashforged', 1);
    expect(failedCraft.ok).toBe(false);
    expect(callOrder).toEqual(['save_progress', 'craft_item_fail']);
    expect(hero.cur).toBe(150000);
    expect(hero.consumables.ash_iron_ore).toBe(30);
    expect(hero.bagEquips.some((e) => e.templateId === 'craft_sword_ashforged')).toBe(false);
    craftFailSpy.mockRestore();

    const learnFailSpy = vi.spyOn(StorageService, 'learnSkillTome').mockResolvedValue({
      ok: false,
      code: 'NETWORK_ERROR',
      error: '서버 응답 지연'
    });
    const failedLearn = await h.combat.learnSkillTome('tome_ironwall_roar');
    expect(failedLearn.ok).toBe(false);
    expect(hero.unlockedSkills).toEqual([]);
    expect(hero.consumables.tome_ironwall_roar).toBe(1);
    expect(h.combat.useClassSkill('ironwall_roar').ok).toBe(false);
    learnFailSpy.mockRestore();

    // 서버 권위 습득 성공 시 스킬 영구 해금 + 빈 3번 퀵슬롯 자동 장착 + 철벽의 포효(위협 집중 + 피해 감쇄 20%) 동작
    vi.spyOn(StorageService, 'learnSkillTome').mockResolvedValue({
      ok: true,
      tome_item_id: 'tome_ironwall_roar',
      skill_id: 'ironwall_roar',
      cur: 150000,
      unlocked_skills: ['ironwall_roar'],
      items: [],
      warehouse: []
    });
    const learnedRes = await h.combat.learnSkillTome('tome_ironwall_roar');
    expect(learnedRes).toMatchObject({
      ok: true,
      skillId: 'ironwall_roar',
      unlockedSkills: ['ironwall_roar'],
      autoAssignedSlot: 2
    });
    expect(hero.skillQuickslots).toEqual(['shock_stun', 'counter_stance', 'ironwall_roar']);

    const nearMob = Object.assign(h.state.monsters[0], {
      x: hero.x + 2.0,
      y: hero.y,
      hp: 900,
      provoked: false,
      aiState: 'idle'
    });
    const randFixed = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    hero.buffs.ironwallRoarRemainSec = 0;
    hero.hp = h.state.derivedStats.maxHp;
    const rawHitRes = h.combat.applyDamageToPlayer(120, '테스트 강타');
    expect(rawHitRes.evaded).toBe(false);
    expect(rawHitRes.damage).toBeGreaterThan(20);

    const roarCast = h.combat.useClassSkill('ironwall_roar');
    expect(roarCast.ok).toBe(true);
    expect(hero.buffs.ironwallRoarRemainSec).toBe(8);
    expect(nearMob.provoked).toBe(true);
    expect(nearMob.aiState).toBe('chase');

    hero.hp = h.state.derivedStats.maxHp;
    const reducedHitRes = h.combat.applyDamageToPlayer(120, '테스트 강타');
    expect(reducedHitRes.damage).toBe(Math.max(1, Math.round(rawHitRes.damage * 0.8))); // 20% 추가 피해 감쇄 확인
    randFixed.mockRestore();
    await h.loop.disconnectMultiplayer();

    // 숲의 엘프: 정령의 관통살 원거리 관통 사격 검증
    const { h: elfH, hero: elfHero } = bootC4Hero('elf', 35);
    elfHero.unlockedSkills = ['spirit_pierce_arrow'];
    const elfTarget = Object.assign(elfH.state.monsters[0], {
      x: elfHero.x + 3.0,
      y: elfHero.y,
      hp: 1500,
      def: 10
    });
    elfH.state.actorState.targetMonster = elfTarget;
    const pierceRes = elfH.combat.useClassSkill('spirit_pierce_arrow');
    expect(pierceRes.ok).toBe(true);
    expect(elfH.state.projectiles.some((p) => p.kind === 'spirit_pierce_arrow')).toBe(true);
    for (let i = 0; i < 12; i += 1) elfH.entities.updateProjectiles(0.05);
    expect(elfTarget.hp).toBeLessThan(1500);
    await elfH.loop.disconnectMultiplayer();

    // 흑마법사: 성광 심판 광역 폭발 + 언데드 태그 추가 특효 시너지 검증
    const { h: wizH, hero: wizHero } = bootC4Hero('wizard', 36);
    vi.useFakeTimers();
    try {
      vi.spyOn(Math, 'random').mockReturnValue(0.45);
      wizHero.unlockedSkills = ['holy_light_judgment'];
      const undeadMob = Object.assign(wizH.state.monsters[0], {
        x: wizHero.x + 2.5,
        y: wizHero.y,
        hp: 3000,
        maxHp: 3000,
        def: 12,
        tags: ['undead'],
        tpl: { ...wizH.state.monsters[0].tpl, def: 12, tags: ['undead'] }
      });
      const beastMob = Object.assign(wizH.state.monsters[1], {
        x: wizHero.x + 2.6,
        y: wizHero.y + 0.3,
        hp: 3000,
        maxHp: 3000,
        def: 12,
        tags: ['beast'],
        tpl: { ...wizH.state.monsters[1].tpl, def: 12, tags: ['beast'] }
      });
      wizH.state.actorState.targetMonster = undeadMob;
      const holyRes = wizH.combat.useClassSkill('holy_light_judgment');
      expect(holyRes.ok).toBe(true);
      vi.advanceTimersByTime(300);
      const undeadDmg = 3000 - undeadMob.hp;
      const beastDmg = 3000 - beastMob.hp;
      expect(beastDmg).toBeGreaterThan(50);
      expect(undeadDmg).toBeGreaterThan(Math.floor(beastDmg * 1.2));
    } finally {
      vi.useRealTimers();
    }
    await wizH.loop.disconnectMultiplayer();

    // 그림자 암살자: 심연 송곳니 버프 활성화 시 치명타 확률·치명타 위력·이중타격 상승 및 만료 복원 검증
    const { h: darkH, hero: darkHero } = bootC4Hero('dark', 35);
    darkHero.unlockedSkills = ['abyss_fang'];
    darkH.combat.recalcStats();
    const baseCrit = darkH.state.derivedStats.crit;
    const baseCritDmgBonus = darkH.state.derivedStats.critDamageBonus;
    const baseDouble = darkH.state.derivedStats.doubleHitChance;

    const fangRes = darkH.combat.useClassSkill('abyss_fang');
    expect(fangRes.ok).toBe(true);
    expect(darkHero.buffs.abyssFangRemainSec).toBe(9);
    expect(darkH.state.derivedStats.crit).toBeGreaterThan(baseCrit + 0.13);
    expect(darkH.state.derivedStats.critDamageBonus).toBeCloseTo(baseCritDmgBonus + 0.25, 4);
    expect(darkH.state.derivedStats.doubleHitChance).toBeGreaterThan(baseDouble + 0.15);

    darkH.loop.updateTimersAndBuffs(9.5);
    expect(darkHero.buffs.abyssFangRemainSec).toBe(0);
    expect(darkH.state.derivedStats.crit).toBeCloseTo(baseCrit, 4);
    expect(darkH.state.derivedStats.critDamageBonus).toBeCloseTo(baseCritDmgBonus, 4);
    expect(darkH.state.derivedStats.doubleHitChance).toBeCloseTo(baseDouble, 4);
    expect(saveSpy).toHaveBeenCalled();
    await darkH.loop.disconnectMultiplayer();
  });
});
