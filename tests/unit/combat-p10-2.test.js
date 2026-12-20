import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { StorageService } from '../../src/net/storage.js';
import { CAST_REJECT_CODES } from '../../src/core/rules.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';

function createHarness() {
  const flushes = [];
  const fxSends = [];
  const logs = [];
  const client = {
    on: () => () => {},
    connectRoom: async () => ({ ok: false }),
    disconnectRoom: async () => {},
    sendMove: () => false,
    sendFx: (pkt) => {
      fxSends.push(pkt);
      return true;
    },
    sendState: () => false,
    flushPriorityEvent: (reason, payload, nowMs) => {
      flushes.push({ reason, payload, nowMs });
      return true;
    },
    getMetrics: () => ({ status: 'IDLE', txPerSec: 0, rxPerSec: 0, p50Ms: 0, p95Ms: 0 })
  };
  const presence = {
    attach: () => {},
    detach: () => {},
    updateState: () => {},
    onChange: () => () => {},
    getOnlineList: () => [],
    getOnlineCount: () => 0
  };
  const state = {
    net: { RealtimeClient: client, PresenceManager: presence, ready: Promise.resolve() },
    callbacks: { onLog: () => {}, onHudUpdate: () => {}, onOpenModal: () => {}, onInventoryChanged: () => {} }
  };
  const actions = {
    setCallbacks: (cb) => {
      state.callbacks = { ...state.callbacks, ...cb };
    },
    log: (msg) => logs.push(msg)
  };
  const ctx = { state, actions };
  Object.assign(actions, createRendererDomain(ctx));
  const entities = Object.assign(actions, createEntitiesDomain(ctx));
  const combat = Object.assign(actions, createCombatDomain(ctx));
  Object.assign(actions, createInputDomain(ctx));
  const loop = Object.assign(actions, createLoopDomain(ctx));
  return { state, entities, combat, loop, flushes, fxSends, logs };
}

function setupHero(classId, level = 25) {
  const h = createHarness();
  const hero = GameData.createNewCharacter(`p102_${classId}`, classId);
  hero.level = level;
  h.loop.startSession('1234', hero.nickname, '1111', hero);
  h.loop.stopLoop();
  h.state.activeCharacterId = `char_${classId}_p102`;
  h.combat.recalcStats();
  hero.hp = h.state.derivedStats.maxHp;
  hero.mp = h.state.derivedStats.maxMp;
  h.entities.enterMap('ash_forest', 15, 15, true);
  h.state.monsters.forEach((m) => {
    m.x = 40;
    m.y = 40;
  });
  return { h, hero };
}

function snapshotCombatState(h) {
  const a = h.state.actorState;
  return JSON.stringify({
    mp: h.state.player.mp,
    primarySkillCd: a.primarySkillCd,
    secondarySkillCd: a.secondarySkillCd,
    attackCooldown: a.attackCooldown,
    skillGcdTimer: a.skillGcdTimer,
    castAnimTimer: a.castAnimTimer,
    castLockTimer: a.castLockTimer,
    attackAnimTimer: a.attackAnimTimer,
    pose: a.pose,
    target: a.targetMonster ? a.targetMonster.uid : null
  });
}

describe('[P10-2] attack-speed DPS and casting contract wired into the in-game combat loop', () => {
  beforeEach(() => {
    if (!SoundEngine.isMuted()) SoundEngine.toggleMute();
    vi.spyOn(StorageService, 'saveGame').mockResolvedValue({ ok: true, remote: false });
    vi.spyOn(StorageService, 'getLegendaryCooldown').mockResolvedValue({
      ok: true,
      can_claim: true,
      claimed_today: false,
      remaining_seconds: 0
    });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1) basic attack cannot bypass the attack interval via spam or move-then-attack input', async () => {
    for (const classId of ['knight', 'dark']) {
      const { h } = setupHero(classId);
      const mob = h.state.monsters[0];
      Object.assign(mob, { x: h.state.player.x + 0.8, y: h.state.player.y, hp: 9_000_000 });
      const interval = h.state.derivedStats.attackInterval;
      expect(interval).toBeGreaterThan(0.24);

      h.flushes.length = 0;
      let accepted = 0;
      const dt = 0.01;
      const totalSec = 3.0;
      for (let t = 0; t < totalSec; t += dt) {
        h.state.actorState.pose = Math.floor(t * 10) % 2 ? 'walk' : 'idle';
        const res = h.combat.performNormalAttack(mob);
        if (res.ok) accepted += 1;
        else expect(res.code).toBe('ATTACK_COOLDOWN');
        h.loop.updateTimersAndBuffs(dt);
      }

      const maxAllowed = Math.floor(totalSec / interval) + 1;
      expect(accepted).toBeGreaterThanOrEqual(Math.floor(totalSec / interval) - 1);
      expect(accepted).toBeLessThanOrEqual(maxAllowed);
      expect(h.flushes.filter((f) => f.reason === 'attack')).toHaveLength(accepted);
      await h.loop.disconnectMultiplayer();
    }

    const { h, hero } = setupHero('knight');
    const deadMob = Object.assign(h.state.monsters[0], { hp: 0 });
    const before = snapshotCombatState(h);
    h.flushes.length = 0;
    expect(h.combat.performNormalAttack(deadMob)).toMatchObject({ ok: false, code: 'NO_TARGET' });
    hero.hp = 0;
    const liveMob = Object.assign(h.state.monsters[1], { hp: 500 });
    expect(h.combat.performNormalAttack(liveMob)).toMatchObject({ ok: false, code: 'CASTER_DEAD' });
    expect(snapshotCombatState(h)).toBe(before);
    expect(h.flushes).toHaveLength(0);
    await h.loop.disconnectMultiplayer();
  });

  it('2) skill spam: MP, cooldown, and network send happen exactly once; later spam changes nothing', async () => {
    const { h, hero } = setupHero('wizard');
    const mob = Object.assign(h.state.monsters[0], { x: 18, y: 15, hp: 9_000_000 });
    h.state.actorState.targetMonster = mob;
    const mpStart = hero.mp;
    h.flushes.length = 0;
    h.fxSends.length = 0;

    const first = h.combat.usePrimarySkill();
    expect(first.ok).toBe(true);
    expect(hero.mp).toBe(mpStart - 24);
    expect(h.state.actorState.primarySkillCd).toBe(6.5);
    expect(h.state.actorState.skillGcdTimer).toBeCloseTo(0.3, 5);
    expect(h.state.actorState.pose).toBe('cast');
    expect(h.flushes.filter((f) => f.reason === 'cast')).toHaveLength(1);
    expect(h.fxSends).toHaveLength(1);

    expect(h.combat.performNormalAttack(mob)).toMatchObject({ ok: false });

    const afterFirst = snapshotCombatState(h);
    const flushCount = h.flushes.length;
    h.logs.length = 0;
    for (let i = 0; i < 10; i += 1) {
      const res = h.combat.usePrimarySkill();
      expect(res.ok).toBe(false);
      expect(res.code).toBe(CAST_REJECT_CODES.GCD_ACTIVE);
    }
    expect(snapshotCombatState(h)).toBe(afterFirst);
    expect(h.flushes).toHaveLength(flushCount);
    expect(h.fxSends).toHaveLength(1);
    expect(h.logs).toHaveLength(1);

    h.state.actorState.skillGcdTimer = 0;
    h.state.actorState.castLockTimer = 0;
    expect(h.combat.usePrimarySkill()).toMatchObject({ ok: false, code: CAST_REJECT_CODES.COOLDOWN_ACTIVE });
    expect(hero.mp).toBe(mpStart - 24);

    h.state.actorState.primarySkillCd = 0;
    const mpBeforeSecond = hero.mp;
    expect(h.combat.usePrimarySkill().ok).toBe(true);
    expect(mpBeforeSecond - hero.mp).toBe(24);
    expect(h.state.actorState.primarySkillCd).toBe(6.5);
    await h.loop.disconnectMultiplayer();
  });

  it('3) cast failures (out of range, low MP, safe zone) leave state and network untouched with brief feedback', async () => {
    const { h, hero } = setupHero('wizard');
    const mob = Object.assign(h.state.monsters[0], { x: 22.5, y: 15, hp: 9_000_000 });

    h.state.actorState.targetMonster = null;
    let before = snapshotCombatState(h);
    h.flushes.length = 0;
    h.fxSends.length = 0;
    h.logs.length = 0;
    expect(h.combat.usePrimarySkill()).toMatchObject({ ok: false, code: CAST_REJECT_CODES.OUT_OF_RANGE });
    expect(snapshotCombatState(h)).toBe(before);
    expect(h.state.actorState.targetMonster).toBeNull();
    expect(h.flushes).toHaveLength(0);
    expect(h.fxSends).toHaveLength(0);
    expect(h.logs).toHaveLength(1);

    mob.x = 18;
    hero.mp = 10;
    h.state.actorState.targetMonster = mob;
    before = snapshotCombatState(h);
    expect(h.combat.usePrimarySkill()).toMatchObject({
      ok: false,
      code: CAST_REJECT_CODES.INSUFFICIENT_MP
    });
    expect(h.combat.useSecondarySkill()).toMatchObject({
      ok: false,
      code: CAST_REJECT_CODES.INSUFFICIENT_MP
    });
    expect(snapshotCombatState(h)).toBe(before);
    expect(h.flushes).toHaveLength(0);
    expect(h.fxSends).toHaveLength(0);

    h.entities.enterMap('whisper_isle', undefined, undefined, true);
    hero.mp = h.state.derivedStats.maxMp;
    h.flushes.length = 0;
    before = snapshotCombatState(h);
    expect(h.combat.usePrimarySkill()).toMatchObject({
      ok: false,
      code: CAST_REJECT_CODES.SAFE_ZONE_BLOCKED
    });
    expect(snapshotCombatState(h)).toBe(before);
    expect(h.flushes).toHaveLength(0);
    await h.loop.disconnectMultiplayer();
  });
});
