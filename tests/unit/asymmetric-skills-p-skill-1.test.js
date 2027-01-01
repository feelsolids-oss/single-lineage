import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { getUiIcon } from '../../src/gfx/uiAtlas.js';
import { getMonsterMetrics } from '../../src/ai/behaviors/melee.js';
import { updateMonsterAI } from '../../src/ai/monsterAI.js';
import {
  BASE_LEVEL_CLASS_SKILL_COUNTS,
  TOME_CLASS_SKILL_COUNTS,
  ASYMMETRIC_CLASS_SKILL_COUNTS,
  CAST_REJECT_CODES,
  isTomeSkill,
  getSkillUnlockLevel,
  isSkillUnlocked,
  evaluateSkillUnlock,
  getClassSkillDefs,
  findClassSkill,
  getUnlockedClassSkills,
  evaluateSkillCast,
  resolveManaBoltBasicReplacement,
  normalizeAutoSettings,
  stepMotionTimers
} from '../../src/core/rules.js';
import {
  decideAutoActions,
  isSkillAutoEnabled,
  isBasicReplaceAutoEnabled,
  calcReserveMp
} from '../../src/core/autoPolicy.js';
import {
  serializeAutoSettings,
  deserializeAutoSettings
} from '../../src/core/autoSettingsStore.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';

function createSkillHarness({ onlinePeers = [] } = {}) {
  const priorityFlushes = [];
  const combatBroadcasts = [];
  const logs = [];
  let livePeers = [...onlinePeers];

  const client = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: () => true,
    sendCombat: (pkt) => {
      combatBroadcasts.push(pkt);
      return true;
    },
    sendState: () => true,
    flushPriorityEvent: (reason, payload, nowMs) => {
      priorityFlushes.push({ reason, payload, nowMs });
      return true;
    },
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };

  const presence = {
    attach: () => {},
    detach: () => {},
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => livePeers,
    getOnlineCount: () => livePeers.length + 1
  };

  const state = {
    net: { RealtimeClient: client, PresenceManager: presence, ready: Promise.resolve() },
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

  return {
    state,
    actions,
    entities,
    combat,
    input,
    loop,
    priorityFlushes,
    combatBroadcasts,
    logs
  };
}

function bootHero(classId, level = 25, onlinePeers = []) {
  const h = createSkillHarness({ onlinePeers });
  const hero = GameData.createNewCharacter(`ps1_${classId}`, classId);
  hero.id = `char_${classId}_ps1`;
  hero.level = level;
  h.loop.startSession('1234', hero.nickname, '1111', hero);
  h.loop.stopLoop();
  h.state.activeCharacterId = hero.id;
  h.combat.recalcStats();
  hero.hp = h.state.derivedStats.maxHp;
  hero.mp = h.state.derivedStats.maxMp;
  h.entities.enterMap('ash_forest', 20, 20, true);
  h.state.monsters.forEach((m) => {
    m.x = 38;
    m.y = 38;
  });
  h.priorityFlushes.length = 0;
  h.combatBroadcasts.length = 0;
  h.logs.length = 0;
  return { h, hero };
}

describe('[P-Skill-1] Phase 3-1 비대칭 스킬트리(2/4/2/6=14종)·법사 단일 평타 및 마력 탄환 평타 치환·스마트 오토 연동', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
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

  it('1) 기본 레벨 해금 14종(2/4/2/6) + 비전 각인서 해금 4종(1/1/1/1) = 총 18종(3/5/3/7) 비대칭 스킬 매핑·아이콘·단계별 해금 판정이 정확해야 한다', async () => {
    expect(BASE_LEVEL_CLASS_SKILL_COUNTS).toEqual({
      knight: 2,
      elf: 4,
      dark: 2,
      wizard: 6
    });
    expect(TOME_CLASS_SKILL_COUNTS).toEqual({
      knight: 1,
      elf: 1,
      dark: 1,
      wizard: 1
    });
    expect(ASYMMETRIC_CLASS_SKILL_COUNTS).toEqual({
      knight: 3,
      elf: 5,
      dark: 3,
      wizard: 7
    });

    const expectedLevelSkillsByClass = {
      knight: ['shock_stun', 'counter_stance'],
      elf: ['triple_arrow', 'gale_bow', 'soul_convert', 'bind_arrow'],
      dark: ['shadow_strike', 'shadow_evasion'],
      wizard: ['mana_bolt', 'single_heal', 'mana_shield', 'mana_drain', 'mass_heal', 'meteor_strike']
    };
    const expectedTomeSkillsByClass = {
      knight: ['ironwall_roar'],
      elf: ['spirit_pierce_arrow'],
      dark: ['abyss_fang'],
      wizard: ['holy_light_judgment']
    };

    const allIds = new Set();
    let totalBaseLevelCount = 0;
    let totalTomeCount = 0;

    for (const [cid, expectedBaseIds] of Object.entries(expectedLevelSkillsByClass)) {
      const expectedTomeIds = expectedTomeSkillsByClass[cid];
      const expectedTreeIds = [...expectedBaseIds, ...expectedTomeIds];
      const cls = GameData.CLASSES[cid];
      const defs = getClassSkillDefs(cls);
      const baseDefs = defs.filter((s) => !isTomeSkill(s));
      const tomeDefs = defs.filter((s) => isTomeSkill(s));

      expect(baseDefs).toHaveLength(BASE_LEVEL_CLASS_SKILL_COUNTS[cid]);
      expect(tomeDefs).toHaveLength(TOME_CLASS_SKILL_COUNTS[cid]);
      expect(defs).toHaveLength(ASYMMETRIC_CLASS_SKILL_COUNTS[cid]);
      expect(cls.skills).toHaveLength(ASYMMETRIC_CLASS_SKILL_COUNTS[cid]);
      expect(baseDefs.map((s) => s.id)).toEqual(expectedBaseIds);
      expect(tomeDefs.map((s) => s.id)).toEqual(expectedTomeIds);
      expect(defs.map((s) => s.id)).toEqual(expectedTreeIds);

      totalBaseLevelCount += baseDefs.length;
      totalTomeCount += tomeDefs.length;

      // 해금 레벨 오름차순 및 [1, 40] 범위·아이콘 검증
      let prevLv = 1;
      for (const sk of defs) {
        allIds.add(sk.id);
        const unlockLv = getSkillUnlockLevel(sk);
        expect(unlockLv).toBeGreaterThanOrEqual(prevLv);
        expect(unlockLv).toBeLessThanOrEqual(40);
        prevLv = unlockLv;

        const icon = getUiIcon(sk.icon);
        expect(icon.isFallback).toBe(false);
      }
    }
    expect(totalBaseLevelCount).toBe(14);
    expect(totalTomeCount).toBe(4);
    expect(allIds.size).toBe(18);
    expect(Object.keys(GameData.SKILLS)).toHaveLength(18);

    // 해금 레벨 판정 분리 확인: 법사 Lv.1 -> 1종(mana_bolt), Lv.10 -> 3종, Lv.18 -> 5종, Lv.22 -> 6종(기본), Lv.40 미각인 -> 여전히 6종, 각인 후 -> 7종
    const wizCls = GameData.CLASSES.wizard;
    expect(getUnlockedClassSkills(wizCls, 1).map((s) => s.id)).toEqual(['mana_bolt']);
    expect(getUnlockedClassSkills(wizCls, 10).map((s) => s.id)).toEqual([
      'mana_bolt',
      'single_heal',
      'mana_shield'
    ]);
    expect(getUnlockedClassSkills(wizCls, 18).map((s) => s.id)).toEqual([
      'mana_bolt',
      'single_heal',
      'mana_shield',
      'mana_drain',
      'mass_heal'
    ]);
    expect(getUnlockedClassSkills(wizCls, 22)).toHaveLength(6);
    expect(getUnlockedClassSkills(wizCls, 40)).toHaveLength(6);
    expect(
      getUnlockedClassSkills(wizCls, 40, { unlockedSkills: ['holy_light_judgment'] })
    ).toHaveLength(7);

    const meteorSk = findClassSkill(wizCls, 'meteor_strike');
    expect(evaluateSkillUnlock(meteorSk, 10)).toEqual({
      unlocked: false,
      requiredLevel: 22,
      currentLevel: 10,
      deficitLevels: 12
    });
    expect(isSkillUnlocked(meteorSk, 10, { bypassUnlock: true })).toBe(true);

    // 분리 호환: 기본 evaluateSkillCast(enforceUnlockLevel=false)는 통과하되, enforceUnlockLevel=true 및 useClassSkill은 SKILL_LOCKED 거부
    expect(
      evaluateSkillCast({
        skill: meteorSk,
        cls: wizCls,
        player: { level: 10, hp: 100, mp: 100, x: 0, y: 0 },
        target: { hp: 100, x: 2, y: 0 },
        enforceUnlockLevel: false
      }).allowed
    ).toBe(true);
    expect(
      evaluateSkillCast({
        skill: meteorSk,
        cls: wizCls,
        player: { level: 10, hp: 100, mp: 100, x: 0, y: 0 },
        target: { hp: 100, x: 2, y: 0 },
        enforceUnlockLevel: true
      })
    ).toMatchObject({
      allowed: false,
      code: CAST_REJECT_CODES.SKILL_LOCKED,
      requiredLevel: 22,
      currentLevel: 10
    });

    const { h } = bootHero('elf', 5);
    const lockedGale = h.combat.useClassSkill('gale_bow');
    expect(lockedGale).toMatchObject({
      ok: false,
      code: CAST_REJECT_CODES.SKILL_LOCKED,
      requiredLevel: 8
    });
    await h.loop.disconnectMultiplayer();
  });

  it('2) 법사 단일 평타 복귀 및 [마력 탄환(mana_bolt)] 평타 주기 치환(이중 타격 0건)·최소 보존 MP 이하 시 MP 0 단일 평타 자동 폴백 검증', async () => {
    const { h, hero } = bootHero('wizard', 15);
    vi.spyOn(Math, 'random').mockReturnValue(0.3); // 명중 보장, 비치명타 고정

    const primaryMob = Object.assign(h.state.monsters[0], {
      x: 22.0,
      y: 20.0,
      hp: 2000,
      def: 10
    });
    const adjacentMob = Object.assign(h.state.monsters[1], {
      x: 22.3, // 주 타겟으로부터 0.3타일 인접 (구 3x3 광역 범위 내)
      y: 20.1,
      hp: 2000,
      def: 10
    });

    // A. 기본 상태(basicReplaceEnabled OFF): MP 0 소모, 주 타겟 단일 피해만 발생하고 인접 몬스터 스플래시 0건
    const maxMp = h.state.derivedStats.maxMp;
    hero.mp = maxMp;
    const basicRes = h.combat.performNormalAttack(primaryMob);
    expect(basicRes).toMatchObject({
      ok: true,
      attackVariant: 'basic',
      replacedBySkill: null,
      mpSpent: 0
    });
    expect(hero.mp).toBe(maxMp);
    expect(h.state.projectiles).toHaveLength(1);
    expect(h.state.projectiles[0].kind).toBe('magic_bolt');

    // 투사체 적중 시까지 진행 -> 주 타겟만 피해 입고 인접 몹은 무피해(단일 평타 확정)
    for (let i = 0; i < 12; i += 1) h.entities.updateProjectiles(0.05);
    const basicSingleDmg = 2000 - primaryMob.hp;
    expect(basicSingleDmg).toBeGreaterThan(10);
    expect(adjacentMob.hp).toBe(2000);

    // B. 평타 대체(basicReplaceEnabled ON) + MP 충분: 동일 공격 주기 1회만 소비하여 마력 탄환으로 치환 (이중 타격·쿨다운 우회 없음)
    h.loop.updateTimersAndBuffs(h.state.derivedStats.attackInterval + 0.05);
    expect(h.combat.setBasicReplaceEnabled(true)).toEqual({ ok: true, basicReplaceEnabled: true });
    // 직접 useClassSkill('mana_bolt') 호출 시 별도 추가 타격이 발생하지 않아야 함
    expect(h.combat.useClassSkill('mana_bolt')).toMatchObject({
      ok: false,
      code: CAST_REJECT_CODES.BASIC_REPLACE_PASSIVE,
      basicReplaceEnabled: true
    });

    primaryMob.hp = 2000;
    const mpBeforeBolt = hero.mp;
    const boltRes = h.combat.performNormalAttack(primaryMob);
    expect(boltRes).toMatchObject({
      ok: true,
      attackVariant: 'mana_bolt',
      replacedBySkill: 'mana_bolt',
      mpSpent: 5,
      fallbackToBasic: false
    });
    expect(hero.mp).toBe(mpBeforeBolt - 5);
    // 정확히 투사체 1개만 생성되어야 하며(이중 타격 금지), 직후 재공격 시 ATTACK_COOLDOWN으로 차단되어야 함
    expect(h.state.projectiles).toHaveLength(1);
    expect(h.state.projectiles[0].kind).toBe('mana_bolt');
    expect(h.combat.performNormalAttack(primaryMob)).toMatchObject({
      ok: false,
      code: 'ATTACK_COOLDOWN'
    });

    for (let i = 0; i < 12; i += 1) h.entities.updateProjectiles(0.05);
    const boltSingleDmg = 2000 - primaryMob.hp;
    expect(boltSingleDmg).toBeGreaterThan(basicSingleDmg);
    expect(adjacentMob.hp).toBe(2000); // 마력 탄환 역시 단일 대상 공격

    // C. 현재 MP가 최소 보존 MP(20%) 이하이거나 시전 시 보존선을 침범할 때: 토글을 끄지 않아도 즉시 MP 0 일반 단일 평타로 자동 폴백
    const reserveMp = calcReserveMp(maxMp, 0.2);
    h.loop.updateTimersAndBuffs(h.state.derivedStats.attackInterval + 0.05);
    hero.mp = reserveMp; // 정확히 보존 MP 경계선 이하
    primaryMob.hp = 2000;

    const fallbackAtReserve = h.combat.performNormalAttack(primaryMob);
    expect(hero.autoSettings.basicReplaceEnabled).toBe(true); // 토글 상태 유지
    expect(fallbackAtReserve).toMatchObject({
      ok: true,
      attackVariant: 'basic',
      replacedBySkill: null,
      mpSpent: 0,
      fallbackToBasic: true,
      fallbackReason: 'BELOW_RESERVE_MP'
    });
    expect(hero.mp).toBe(reserveMp); // 비상 마나 100% 보존
    expect(h.state.projectiles).toHaveLength(1);
    expect(h.state.projectiles[0].kind).toBe('magic_bolt');
    for (let i = 0; i < 12; i += 1) h.entities.updateProjectiles(0.05);
    expect(2000 - primaryMob.hp).toBe(basicSingleDmg);

    // 보존선보다 약간 높지만 소모량(5) 차감 시 보존선 미만이 되는 경우(reserveMp + 3)에도 폴백
    expect(
      resolveManaBoltBasicReplacement({
        cls: GameData.CLASSES.wizard,
        level: 15,
        mp: reserveMp + 3,
        maxMp,
        settings: { basicReplaceEnabled: true, mpReservePct: 20 }
      })
    ).toMatchObject({
      replaceWithManaBolt: false,
      fallbackToBasic: true,
      reason: 'INSUFFICIENT_MP'
    });

    await h.loop.disconnectMultiplayer();
  });

  it('3) 신규 액티브 스킬 5종(질풍의 활·속박 화살·생명 치유·마력 보호막·마력 흡수) 전투 효과 정합성 검증', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.35);

    // A. 요정: 질풍의 활(공속·명중 상승 후 만료 복원) + 속박 화살(원거리 물리 피해 + 이동속도 60% 둔화)
    const { h: hElf, hero: elf } = bootHero('elf', 25);
    const baseInterval = hElf.state.derivedStats.attackInterval;
    const baseHitRate = hElf.state.derivedStats.hitRate;

    const galeRes = hElf.combat.useClassSkill('gale_bow');
    expect(galeRes).toMatchObject({ ok: true, buffDurationSec: 10 });
    expect(elf.buffs.galeBowRemainSec).toBe(10);
    expect(hElf.state.derivedStats.attackInterval).toBeLessThan(baseInterval);
    expect(hElf.state.derivedStats.hitRate).toBeGreaterThan(baseHitRate);

    stepMotionTimers(hElf.state.actorState, 0.35);
    const runnerMob = Object.assign(hElf.state.monsters[0], {
      x: 23.0,
      y: 20.0,
      hp: 1500,
      aiState: 'chase'
    });
    const normalMobSpeed = getMonsterMetrics(runnerMob).speed;
    hElf.state.actorState.targetMonster = runnerMob;

    const bindRes = hElf.combat.useClassSkill('bind_arrow');
    expect(bindRes.ok).toBe(true);
    for (let i = 0; i < 12; i += 1) hElf.entities.updateProjectiles(0.05);
    expect(runnerMob.hp).toBeLessThan(1500);
    expect(runnerMob.bindTimer).toBeCloseTo(2.5, 2);
    expect(getMonsterMetrics(runnerMob).speed).toBeCloseTo(normalMobSpeed * 0.4, 3);

    // 속박 지속시간 경과 후 원래 이동속도 복구 & 질풍의 활 만료 후 공속 복구
    updateMonsterAI(runnerMob, { target: elf }, 2.6);
    expect(runnerMob.bindTimer).toBe(0);
    expect(getMonsterMetrics(runnerMob).speed).toBeCloseTo(normalMobSpeed, 3);

    hElf.loop.updateTimersAndBuffs(10.2);
    expect(elf.buffs.galeBowRemainSec).toBe(0);
    expect(hElf.state.derivedStats.attackInterval).toBeCloseTo(baseInterval, 4);

    // B. 법사: 생명 치유(본인 및 근접 부상 아군 1인) + 마력 보호막(피해 22% 경감) + 마력 흡수(피해 + MP 회수)
    const injuredAlly = {
      id: 'peer_ally_1',
      character_id: 'peer_ally_1',
      name: '선봉동료',
      map: 'ash_forest',
      x: 22,
      y: 20,
      hp: 100,
      maxHp: 400
    };
    const { h: hWiz, hero: wiz } = bootHero('wizard', 20, [injuredAlly]);

    // 시전자 부상 시 본인 치유 (52 + 20*7 = 192)
    wiz.hp = 80;
    const selfHealRes = hWiz.combat.useClassSkill('single_heal');
    expect(selfHealRes).toMatchObject({ ok: true, isSelf: true, healAmt: 192 });
    expect(wiz.hp).toBe(272);

    // 시전자 만피 상태에서 주변 부상 아군 1인 자동 치유
    wiz.hp = hWiz.state.derivedStats.maxHp;
    hWiz.loop.updateTimersAndBuffs(5.0);
    const allyHealRes = hWiz.combat.useClassSkill('single_heal');
    expect(allyHealRes).toMatchObject({ ok: true, isSelf: false, targetId: 'peer_ally_1', healAmt: 192 });
    expect(injuredAlly.hp).toBe(292);

    // 마력 보호막: 비활성 대비 받는 피해 22% 경감
    stepMotionTimers(hWiz.state.actorState, 0.4);
    wiz.hp = hWiz.state.derivedStats.maxHp;
    hWiz.combat.applyDamageToPlayer(110, false, { attackKind: 'melee' });
    const unshieldedDmg = hWiz.state.derivedStats.maxHp - wiz.hp;

    wiz.hp = hWiz.state.derivedStats.maxHp;
    const shieldRes = hWiz.combat.useClassSkill('mana_shield');
    expect(shieldRes).toMatchObject({ ok: true, buffDurationSec: 10 });
    hWiz.combat.applyDamageToPlayer(110, false, { attackKind: 'melee' });
    const shieldedDmg = hWiz.state.derivedStats.maxHp - wiz.hp;
    expect(shieldedDmg).toBe(Math.max(1, Math.round(unshieldedDmg * 0.78)));

    // 마력 흡수: HP 32 소모(MP 소모 0 · 최소 생존 HP 45 가드) + 단일 마법 피해 + MP 회수(22 + 20*0.9 = +40) 및 11초 쿨다운
    stepMotionTimers(hWiz.state.actorState, 0.4);
    const drainTarget = Object.assign(hWiz.state.monsters[0], { x: 22, y: 20, hp: 1000 });
    hWiz.state.actorState.targetMonster = drainTarget;

    // 최소 생존 HP(45) 미만 시 자살 원천 차단(INSUFFICIENT_HP)
    wiz.hp = 44;
    wiz.mp = 0;
    const drainLowHpRej = hWiz.combat.useClassSkill('mana_drain');
    expect(drainLowHpRej).toMatchObject({ ok: false, code: CAST_REJECT_CODES.INSUFFICIENT_HP });
    expect(wiz.hp).toBe(44);
    expect(wiz.mp).toBe(0);

    // 정상 HP 및 MP 0(또는 저마나) 상태에서도 HP 32 소모로 즉시 발동해 MP +40 순회복
    wiz.hp = 200;
    wiz.mp = 30;
    const drainRes = hWiz.combat.useClassSkill('mana_drain');
    expect(drainRes).toMatchObject({ ok: true, hpSpent: 32, mpRecovered: 40 });
    expect(wiz.hp).toBe(168); // 200 - 32
    expect(wiz.mp).toBe(70); // 30 - 0 + 40
    expect(drainTarget.hp).toBeLessThan(1000);
    expect(hWiz.state.actorState.skillCooldowns.mana_drain).toBe(11);

    await hElf.loop.disconnectMultiplayer();
    await hWiz.loop.disconnectMultiplayer();
  });

  it('4) 스마트 오토 신규 스킬 우선순위(버프 선제 갱신·생명 치유 vs 광역 치유 구분·마력 흡수 순환·속박 견제) 및 개별 autoEnabled 연동', () => {
    const wizSkills = getClassSkillDefs(GameData.CLASSES.wizard);
    const elfSkills = getClassSkillDefs(GameData.CLASSES.elf);

    const mkWizSnap = (over = {}) => ({
      autoHunt: true,
      level: 25,
      hp: 400,
      maxHp: 400,
      mp: 300,
      maxMp: 300,
      settings: { autoUseSkill: true, basicReplaceEnabled: true, mpReservePct: 20 },
      cooldowns: {},
      buffs: { manaShieldRemainSec: 6 },
      primary: GameData.CLASSES.wizard.primarySkill,
      secondary: GameData.CLASSES.wizard.secondarySkill,
      skills: wizSkills,
      engagedCount: 1,
      injuredAllyCount: 0,
      hasTarget: true,
      ...over
    });

    // 1) 중경상(HP 65%, 아군 부상 0명) -> 저마나 생명 치유(single_heal) 선택
    expect(decideAutoActions(mkWizSnap({ hp: 260 })).skill).toMatchObject({
      id: 'single_heal',
      priority: 1,
      category: 'survival'
    });

    // 2) 위급(HP 42%) 또는 다수 아군 부상(injuredAllyCount >= 2) -> 광역 치유(mass_heal) 우선 선택
    expect(decideAutoActions(mkWizSnap({ hp: 168 })).skill).toMatchObject({
      id: 'mass_heal',
      priority: 1,
      category: 'survival'
    });
    expect(decideAutoActions(mkWizSnap({ hp: 360, injuredAllyCount: 2 })).skill).toMatchObject({
      id: 'mass_heal',
      priority: 1,
      category: 'survival'
    });
    // 위급이나 MP가 16뿐이어서 광역 치유(28) 불가 시 생명 치유(12)로 비상 폴백
    expect(decideAutoActions(mkWizSnap({ hp: 150, mp: 16 })).skill).toMatchObject({
      id: 'single_heal',
      priority: 1,
      category: 'survival'
    });

    // 3) 마력 보호막 미적용 시 교전 중 선제 갱신(priority 3), 적용 중이면 중복 시전하지 않음
    expect(
      decideAutoActions(mkWizSnap({ buffs: { manaShieldRemainSec: 0 } })).skill
    ).toMatchObject({
      id: 'mana_shield',
      priority: 3,
      category: 'buff'
    });

    // 4) MP가 낮아(예: 40% = 120/300 또는 완전 고갈 0/300) 순환이 필요할 때 HP 소모 마력 흡수(mana_drain, priority 2) 우선 발동
    expect(decideAutoActions(mkWizSnap({ mp: 120 })).skill).toMatchObject({
      id: 'mana_drain',
      priority: 2,
      category: 'mana_cycle'
    });
    expect(decideAutoActions(mkWizSnap({ mp: 0 })).skill).toMatchObject({
      id: 'mana_drain',
      priority: 2,
      category: 'mana_cycle'
    });
    // HP가 위험 구간(예: 40% = 160/400, MP 0이라 힐도 불가)이면 HP 소모 마력 흡수 자살 방지 억제
    expect(decideAutoActions(mkWizSnap({ hp: 160, mp: 0 })).skill).toBeNull();

    // 5) 마력 보호막 적용 중 + MP 충분(90%) -> 최상위 공격기 유성 낙하(meteor_strike) 발동, 쿨다운 중이면 마력 탄환 평타 치환 표시
    expect(decideAutoActions(mkWizSnap({ mp: 280 })).skill).toMatchObject({
      id: 'meteor_strike',
      priority: 4,
      category: 'attack'
    });
    const onMeteorCd = decideAutoActions(
      mkWizSnap({ mp: 280, cooldowns: { primary: 4.0, skills: { mana_drain: 5.0 } } })
    );
    expect(onMeteorCd.skill).toBeNull();
    expect(onMeteorCd.attackMode).toBe('normal');
    expect(onMeteorCd.basicAttackVariant).toBe('mana_bolt');

    // 6) 요정 오토 우선순위: 질풍의 활 미적용 시 선제 버프 -> 미속박 적에게 속박 화살 -> 속박 중이면 삼연사
    const mkElfSnap = (over = {}) => ({
      autoHunt: true,
      level: 26,
      hp: 350,
      maxHp: 350,
      mp: 180,
      maxMp: 200,
      settings: { autoUseSkill: true },
      cooldowns: {},
      buffs: { galeBowRemainSec: 0 },
      primary: GameData.CLASSES.elf.primarySkill,
      secondary: GameData.CLASSES.elf.secondarySkill,
      skills: elfSkills,
      engagedCount: 1,
      targetBindRemainSec: 0,
      hasTarget: true,
      ...over
    });

    expect(decideAutoActions(mkElfSnap()).skill).toMatchObject({
      id: 'gale_bow',
      priority: 3,
      category: 'buff'
    });
    expect(
      decideAutoActions(mkElfSnap({ buffs: { galeBowRemainSec: 8 }, targetBindRemainSec: 0 })).skill
    ).toMatchObject({
      id: 'bind_arrow',
      priority: 4,
      category: 'attack'
    });
    expect(
      decideAutoActions(mkElfSnap({ buffs: { galeBowRemainSec: 8 }, targetBindRemainSec: 1.8 })).skill
    ).toMatchObject({
      id: 'triple_arrow',
      priority: 4,
      category: 'attack'
    });

    // 7) 스킬별 개별 autoEnabled(skillAuto) 비활성화 및 설정 직렬화 왕복 보존
    const customSettings = {
      autoPotionPct: 65,
      autoReturnPct: 20,
      mpReservePct: 25,
      basicReplaceEnabled: true,
      skillAuto: { bind_arrow: false, gale_bow: true, single_heal: false }
    };
    expect(isSkillAutoEnabled('bind_arrow', 'attack', customSettings)).toBe(false);
    expect(isSkillAutoEnabled('gale_bow', 'attack', customSettings)).toBe(true);
    expect(isBasicReplaceAutoEnabled(customSettings)).toBe(true);

    expect(
      decideAutoActions(
        mkElfSnap({
          settings: customSettings,
          buffs: { galeBowRemainSec: 8 },
          targetBindRemainSec: 0
        })
      ).skill
    ).toMatchObject({ id: 'triple_arrow' }); // bind_arrow OFF -> 즉시 triple_arrow로 진행

    const roundTrip = deserializeAutoSettings(serializeAutoSettings(customSettings));
    expect(roundTrip.basicReplaceEnabled).toBe(true);
    expect(roundTrip.skillAuto).toEqual(customSettings.skillAuto);
    expect(normalizeAutoSettings(customSettings)).toMatchObject({
      basicReplaceEnabled: true,
      skillAuto: customSettings.skillAuto
    });
  });

  it('5) 실전 오토 루프 통합 검증: 요정 [영혼 전환] 이동/교전 중 자동 발동 및 법사 [마력 흡수] MP 0·공격스킬 OFF 상태 HP 소모 자동 발동', async () => {
    // 5-A) 요정: 타겟에게 이동 중(사거리 밖)이거나 최소 보존 MP 0% 설정이어도 MP 72% 이하 & HP 안전 시 영혼 전환이 자동 발동해야 함
    const { h: hElf, hero: elf } = bootHero('elf', 25);
    elf.autoSettings = {
      ...elf.autoSettings,
      autoUseSkill: true,
      autoAttackSkill: true,
      autoSurvivalSkill: false, // 생존 그룹을 꺼도 마나 순환(영혼 전환)은 정상 동작해야 함
      mpReservePct: 0
    };
    const farMob = Object.assign(hElf.state.monsters[0], { x: 32, y: 20, hp: 900 });
    hElf.state.actorState.autoHunt = true;
    hElf.state.actorState.targetMonster = farMob; // 거리 12 > 사거리 5.8 (이동 중)
    const elfStartHp = hElf.state.derivedStats.maxHp;
    elf.hp = elfStartHp;
    elf.mp = Math.floor(hElf.state.derivedStats.maxMp * 0.55);
    const elfMpBefore = elf.mp;

    hElf.state.worldTime = 10;
    hElf.entities.updatePlayerControlAndAI(0.05);
    expect(hElf.state.actorState.lastActionSkillId).toBe('soul_convert');
    expect(elf.hp).toBe(elfStartHp - 40);
    expect(elf.mp).toBeGreaterThan(elfMpBefore);
    expect(hElf.state.actorState.secondarySkillCd).toBe(9);

    // 5-B) 마법사: MP가 0으로 완전 고갈되고 공격 스킬 자동 사용을 끈 상태에서도 사거리 내 교전 시 HP 32 소모로 마력 흡수가 자동 발동해야 함
    const { h: hWiz, hero: wiz } = bootHero('wizard', 25);
    wiz.autoSettings = {
      ...wiz.autoSettings,
      autoUseSkill: true,
      autoAttackSkill: false, // 유성 낙하 등 공격기 OFF 상태에서도 마나 순환 유지
      autoSurvivalSkill: true
    };
    const nearMob = Object.assign(hWiz.state.monsters[0], { x: 23, y: 20, hp: 1200 });
    hWiz.state.actorState.autoHunt = true;
    hWiz.state.actorState.targetMonster = nearMob; // 거리 3.0 <= 사거리 5.3
    const wizStartHp = hWiz.state.derivedStats.maxHp;
    wiz.hp = wizStartHp;
    wiz.mp = 0;

    hWiz.state.worldTime = 20;
    hWiz.entities.updatePlayerControlAndAI(0.05);
    expect(hWiz.state.actorState.lastActionSkillId).toBe('mana_drain');
    expect(wiz.hp).toBe(wizStartHp - 32);
    expect(wiz.mp).toBeGreaterThan(0);
    expect(nearMob.hp).toBeLessThan(1200);
    expect(hWiz.state.actorState.skillCooldowns.mana_drain).toBe(11);

    await hElf.loop.disconnectMultiplayer();
    await hWiz.loop.disconnectMultiplayer();
  });
});
