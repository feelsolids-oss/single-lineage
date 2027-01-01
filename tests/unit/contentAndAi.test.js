import { describe, it, expect, vi } from 'vitest';
import {
  validateItemsDoc,
  validateMonstersDoc
} from '../../src/data/schema.js';
import { createContentRegistry } from '../../src/data/registry.js';
import {
  DEFAULT_CONTENT_DOCS,
  loadAllContent
} from '../../src/data/loader.js';
import {
  MONSTER_STATES,
  createMonsterState,
  updateMonsterAI
} from '../../src/ai/monsterAI.js';
import {
  BOSS_PATTERN_STATES,
  isPointInTelegraph,
  calcBossPatternDamage
} from '../../src/ai/bossPattern.js';
import { PowerSaveManager } from '../../src/core/powerSave.js';
import { stepMeleeBehavior } from '../../src/ai/behaviors/melee.js';
import { stepRangedBehavior } from '../../src/ai/behaviors/ranged.js';
import { stepFleeBehavior } from '../../src/ai/behaviors/flee.js';
import { stepSummonerBehavior } from '../../src/ai/behaviors/summoner.js';
import { GameData } from '../../src/data/gameData.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';
import { createEntitiesDomain, PLAYER_COLLISION_RADIUS } from '../../src/game/entities.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { createRendererDomain } from '../../src/game/renderer.js';
import { createInputDomain } from '../../src/game/input.js';
import { createSeededRng } from '../../scripts/sim-balance.mjs';

describe('schema.js & registry.js — 콘텐츠 JSON 검증, 중복 차단, 교차참조 무결성', () => {
  it('T2-2: 필수 필드 누락 항목이 있어도 크래시 없이 파일·ID·필드명을 경고하고 정상 항목만 반환해야 한다', () => {
    const warnSpy = vi.fn();
    const doc = {
      schemaVersion: 1,
      monsters: [
        ...DEFAULT_CONTENT_DOCS.monsters.monsters,
        {
          id: 'broken_no_hp',
          name: '체력누락몹',
          level: 3,
          atk: 10,
          def: 2,
          exp: 18,
          speed: 2.0,
          aggroRange: 4.5,
          leashRange: 10.0,
          attackInterval: 1.4,
          ai: 'melee',
          dropTable: 'drops_orc_warrior',
          sprite: 'orc_warrior'
        }
      ]
    };

    const res = validateMonstersDoc(doc, {
      file: 'data/monsters.json',
      logger: warnSpy
    });

    expect(res.valid.length).toBe(DEFAULT_CONTENT_DOCS.monsters.monsters.length);
    expect(res.errors.length).toBe(1);
    expect(res.errors[0]).toMatchObject({
      file: 'data/monsters.json',
      id: 'broken_no_hp',
      field: 'hp'
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const loggedText = warnSpy.mock.calls[0][0];
    expect(loggedText).toContain('data/monsters.json');
    expect(loggedText).toContain('broken_no_hp');
    expect(loggedText).toContain('hp');
  });

  it('잘못된 schemaVersion 입력 시 예외 없이 빈 유효 목록과 $root 에러를 반환해야 한다', () => {
    const res = validateItemsDoc(
      { schemaVersion: 99, items: DEFAULT_CONTENT_DOCS.items.items },
      { file: 'data/items.json', logger: null }
    );
    expect(res.ok).toBe(false);
    expect(res.valid).toEqual([]);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toMatchObject({
      file: 'data/items.json',
      id: '$root',
      field: 'schemaVersion'
    });
  });

  it('동일 도메인 중복 ID 등록 시 첫 항목을 보존하고 getDuplicateErrors에 기록해야 한다', () => {
    const warnSpy = vi.fn();
    const reg = createContentRegistry({ logger: warnSpy });
    const firstOk = reg.register('items', 'test_potion', { id: 'test_potion', name: '원본물약' });
    const secondOk = reg.register('items', 'test_potion', { id: 'test_potion', name: '중복물약' });

    expect(firstOk).toBe(true);
    expect(secondOk).toBe(false);
    expect(reg.get('items', 'test_potion').name).toBe('원본물약');
    expect(reg.getDuplicateErrors()).toHaveLength(1);
    expect(reg.getDuplicateErrors()[0]).toMatchObject({
      domain: 'items',
      id: 'test_potion'
    });
  });

  it('존재하지 않는 dropTable, summonMonsterId, spawns[].monsterId, portals[].toMap 참조를 모두 검출해야 한다', () => {
    const reg = createContentRegistry({ logger: null });
    reg.register('items', 'red_potion', { id: 'red_potion' });
    reg.register('drops', 'drops_ok', [{ itemId: 'red_potion', min: 1, max: 1, chance: 0.5 }]);
    reg.register('monsters', 'bad_refs_mob', {
      id: 'bad_refs_mob',
      dropTable: 'drops_missing',
      summonMonsterId: 'ghost_minion'
    });
    reg.register('maps', 'broken_map', {
      id: 'broken_map',
      spawns: [{ monsterId: 'missing_spawn_mob', count: 2 }],
      portals: [{ x: 5, y: 5, toMap: 'nowhere_zone', toX: 6, toY: 6 }]
    });

    const xref = reg.validateCrossReferences();
    expect(xref.ok).toBe(false);
    const fields = xref.errors.map((e) => `${e.domain}:${e.field}`).sort();
    expect(fields).toEqual([
      'maps:portals[0].toMap',
      'maps:spawns[0].monsterId',
      'monsters:dropTable',
      'monsters:summonMonsterId'
    ]);
  });
});

describe('loader.js & mapGen.js — 실제 데이터 5종 적재 및 무코드(0줄 변경) 확장', () => {
  it('현재 저장소의 data/*.json 5종 로드 시 에러 0건으로 맵 9종·몬스터 19종·드롭 19종·직업 4종·전체 아이템이 적재되어야 한다', () => {
    const content = loadAllContent(DEFAULT_CONTENT_DOCS, { logger: null });
    expect(content.errors).toEqual([]);
    expect(content.registry.count('maps')).toBe(12);
    expect(content.registry.count('monsters')).toBe(28);
    expect(content.registry.count('drops')).toBe(28);
    expect(content.registry.count('classes')).toBe(4);
    expect(content.registry.count('items')).toBe(DEFAULT_CONTENT_DOCS.items.items.length);
    expect(Object.keys(content.MAPS)).toEqual([
      'whisper_isle',
      'ash_forest',
      'waveend_isle',
      'scale_valley',
      'hellfire_plain',
      'dawn_meadow',
      'forgotten_crypt_b1',
      'forgotten_crypt_b2',
      'abyss_altar_b3',
      'sanctuary_citadel',
      'black_scale_canyon',
      'ashen_wyrm_lair'
    ]);
  });

  it('T2-3: 코드 수정 0줄로 JSON에 신규 몬스터(moss_guardian)와 신규 맵(mist_hollow) 추가 시 즉시 빌드되어야 한다', () => {
    const customDocs = {
      ...DEFAULT_CONTENT_DOCS,
      drops: {
        schemaVersion: 1,
        tables: {
          ...DEFAULT_CONTENT_DOCS.drops.tables,
          drops_moss_guardian: [
            { itemId: 'cur', min: 150, max: 260, chance: 1.0 },
            { itemId: 'star_iron', min: 1, max: 1, chance: 0.15 }
          ]
        }
      },
      monsters: {
        schemaVersion: 1,
        monsters: [
          ...DEFAULT_CONTENT_DOCS.monsters.monsters,
          {
            id: 'moss_guardian',
            name: '이끼 수호병',
            level: 8,
            isBoss: false,
            ai: 'melee',
            attackType: 'melee',
            hp: 280,
            atk: 24,
            def: 7,
            exp: 105,
            lawGain: 32,
            speed: 1.9,
            attackRange: 1.5,
            attackInterval: 1.4,
            aggroRange: 5.0,
            leashRange: 11.0,
            dropTable: 'drops_moss_guardian',
            sprite: 'moss_golem_custom',
            size: 'large'
          }
        ]
      },
      maps: {
        schemaVersion: 1,
        maps: [
          ...DEFAULT_CONTENT_DOCS.maps.maps.map((m) =>
            m.id === 'ash_forest'
              ? {
                  ...m,
                  portals: [
                    ...m.portals,
                    {
                      id: 'portal_ash_to_mist',
                      name: '안개 분지 입구',
                      x: 38.0,
                      y: 22.0,
                      toMap: 'mist_hollow',
                      toX: 6.5,
                      toY: 6.5
                    }
                  ]
                }
              : m
          ),
          {
            id: 'mist_hollow',
            name: '안개 분지',
            type: 'field',
            tileset: 'ash_woods',
            width: 28,
            height: 28,
            safe: false,
            spawnX: 6.5,
            spawnY: 6.5,
            spawns: [
              {
                monsterId: 'moss_guardian',
                count: 5,
                area: { cx: 15.0, cy: 15.0, spread: 4.5 }
              }
            ],
            portals: [
              {
                id: 'portal_mist_to_ash',
                name: '잿빛 숲 복귀진',
                x: 5.0,
                y: 5.0,
                toMap: 'ash_forest',
                toX: 36.0,
                toY: 22.0
              }
            ]
          }
        ]
      }
    };

    const expanded = loadAllContent(customDocs, { logger: null });
    expect(expanded.errors).toEqual([]);
    expect(expanded.registry.count('maps')).toBe(DEFAULT_CONTENT_DOCS.maps.maps.length + 1);
    expect(expanded.registry.count('monsters')).toBe(DEFAULT_CONTENT_DOCS.monsters.monsters.length + 1);
    expect(expanded.MAPS.mist_hollow.tiles).toHaveLength(28);
    expect(expanded.MAPS.mist_hollow.spawnZones[0].monsterId).toBe('moss_guardian');
    expect(expanded.MONSTERS.moss_guardian.goldMin).toBe(150);
    expect(expanded.MONSTERS.moss_guardian.drops[0].id).toBe('star_iron');
  });
});

describe('monsterAI.js & behaviors — 5상태 전이, 리쉬 회복, 4종 전투 행동', () => {
  const mobMap = Object.fromEntries(
    DEFAULT_CONTENT_DOCS.monsters.monsters.map((m) => [m.id, m])
  );

  it('idle 상태에서 대기 타이머 만료 후 patrol 상태로 전이하여 본진 반경 내 배회해야 한다', () => {
    const mob = createMonsterState(mobMap.orc_warrior, { x: 15, y: 15 }, 'm_patrol');
    expect(mob.aiState).toBe(MONSTER_STATES.IDLE);

    updateMonsterAI(mob, { rng: () => 0.2 }, 1.5);
    expect(mob.aiState).toBe(MONSTER_STATES.PATROL);

    const stepRes = updateMonsterAI(mob, { rng: () => 0.2 }, 0.2);
    expect(stepRes.state).toBe(MONSTER_STATES.PATROL);
    expect(stepRes.moved).toBe(true);
    expect(Math.hypot(mob.x - mob.homeX, mob.y - mob.homeY)).toBeLessThanOrEqual(4.5);
  });

  it('평화 상태에서 타겟이 aggroRange에 진입하면 chase로, attackRange에 진입하면 attack으로 전이해야 한다', () => {
    const mob = createMonsterState(mobMap.orc_warrior, { x: 10, y: 10 }, 'm_aggro');
    const chaseRes = updateMonsterAI(
      mob,
      { target: { x: 13.5, y: 10, hp: 200 } },
      0.1
    );
    expect(chaseRes.state).toBe(MONSTER_STATES.CHASE);
    expect(chaseRes.moved).toBe(true);

    const atkRes = updateMonsterAI(
      mob,
      { target: { x: mob.x + 0.9, y: mob.y, hp: 200 } },
      0.1
    );
    expect(atkRes.state).toBe(MONSTER_STATES.ATTACK);
  });

  it('T2-5: 리쉬 반경(leashRange) 초과 시 return으로 전이하여 본진으로 복귀하고 도착 시 HP가 100% 회복되어야 한다', () => {
    const mob = createMonsterState(mobMap.orc_warrior, { x: 12, y: 12 }, 'm_leash');
    mob.aiState = MONSTER_STATES.CHASE;
    mob.hp = 25;
    mob.x = mob.homeX + mobMap.orc_warrior.leashRange + 1.5;

    const nearbyTarget = { x: mob.x + 0.4, y: mob.y, hp: 200 };
    const firstTick = updateMonsterAI(mob, { target: nearbyTarget }, 0.1);
    expect(firstTick.state).toBe(MONSTER_STATES.RETURN);

    let returned = false;
    for (let i = 0; i < 80; i += 1) {
      const r = updateMonsterAI(mob, { target: nearbyTarget }, 0.15);
      if (r.returnedHome) {
        returned = true;
        break;
      }
    }
    expect(returned).toBe(true);
    expect(mob.aiState).toBe(MONSTER_STATES.IDLE);
    expect(mob.hp).toBe(mob.maxHp);
  });

  it('melee.js: 사거리 밖에서는 추격 이동하고 사거리 내에서는 attackInterval 쿨타임에 맞춰 근접 타격해야 한다', () => {
    const mob = createMonsterState(mobMap.wolf_kin, { x: 10, y: 10 }, 'm_melee', {
      attackCd: 0
    });
    const hits = [];
    const target = { x: 14, y: 10, hp: 200 };

    const chase = stepMeleeBehavior(mob, { target, onAttack: (_, p) => hits.push(p) }, 0.1);
    expect(chase.state).toBe('chase');
    expect(chase.moved).toBe(true);
    expect(hits).toHaveLength(0);

    mob.x = 13.0;
    const hit1 = stepMeleeBehavior(mob, { target, onAttack: (_, p) => hits.push(p) }, 0.1);
    expect(hit1.attacked).toBe(true);
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('melee');

    const cooldownTick = stepMeleeBehavior(
      mob,
      { target, onAttack: (_, p) => hits.push(p) },
      0.1
    );
    expect(cooldownTick.attacked).toBe(false);
    expect(hits).toHaveLength(1);
  });

  it('ranged.js: 사거리 내 투사체 발사 후 쿨다운 중 타겟이 근접하면 후진 카이팅으로 거리를 벌려야 한다', () => {
    const mob = createMonsterState(mobMap.hoof_archer, { x: 10, y: 10 }, 'm_ranged', {
      attackCd: 0
    });
    const shots = [];
    const shotRes = stepRangedBehavior(
      mob,
      { target: { x: 13.5, y: 10, hp: 200 }, onAttack: (_, p) => shots.push(p) },
      0.1
    );
    expect(shotRes.attacked).toBe(true);
    expect(shots[0].kind).toBe('projectile');

    const closeTarget = { x: 10.9, y: 10, hp: 200 };
    const beforeDist = Math.hypot(closeTarget.x - mob.x, closeTarget.y - mob.y);
    const kiteRes = stepRangedBehavior(mob, { target: closeTarget }, 0.1);
    const afterDist = Math.hypot(closeTarget.x - mob.x, closeTarget.y - mob.y);
    expect(kiteRes.moved).toBe(true);
    expect(afterDist).toBeGreaterThan(beforeDist);
  });

  it('flee.js: 체력이 임계값 초과면 정상 공격하고, 이하로 떨어지면 리쉬 보호 반경 내에서 가속 도주해야 한다', () => {
    const mob = createMonsterState(mobMap.flame_imp, { x: 20, y: 20 }, 'm_flee', {
      attackCd: 0
    });
    mob.hp = 220;
    const normalRes = stepFleeBehavior(mob, { target: { x: 23, y: 20, hp: 200 } }, 0.1);
    expect(normalRes.fleeing).toBe(false);
    expect(normalRes.attacked).toBe(true);

    mob.hp = 60;
    const chaser = { x: 18, y: 20, hp: 200 };
    for (let i = 0; i < 90; i += 1) {
      const fleeRes = stepFleeBehavior(mob, { target: chaser }, 0.15);
      expect(fleeRes.fleeing).toBe(true);
    }
    const homeDist = Math.hypot(mob.x - mob.homeX, mob.y - mob.homeY);
    expect(homeDist).toBeLessThanOrEqual(mobMap.flame_imp.leashRange * 0.88 + 1e-6);
  });

  it('flee.js: 정면 도주 경로가 장애물로 막혀 있을 때 측면 조향 각도로 우회 탈출해야 한다', () => {
    const mob = createMonsterState(mobMap.flame_imp, { x: 20, y: 20 }, 'm_flee_obs');
    mob.hp = 50;
    const chaser = { x: 18, y: 20, hp: 200 };
    const blockEast = (nx, ny) => !(nx > 20.02 && Math.abs(ny - 20) < 0.85);

    for (let i = 0; i < 8; i += 1) {
      stepFleeBehavior(mob, { target: chaser, canMoveTo: blockEast }, 0.1);
    }
    expect(Math.abs(mob.y - 20)).toBeGreaterThan(0.25);
    expect(Math.hypot(mob.x - chaser.x, mob.y - chaser.y)).toBeGreaterThan(2.05);
  });

  it('summoner.js: maxSummons(2마리) 상한까지만 하수인을 소환하고 상한 도달 시 추가 소환을 멈춰야 한다', () => {
    const necro = createMonsterState(mobMap.ash_necromancer, { x: 15, y: 15 }, 'm_necro');
    const minions = [];
    const ctx = {
      target: { x: 18, y: 15, hp: 200 },
      countActiveSummons: () => minions.length,
      onSummon: (_, info) => minions.push(info)
    };

    const s1 = stepSummonerBehavior(necro, ctx, 0.1);
    necro.summonCd = 0;
    const s2 = stepSummonerBehavior(necro, ctx, 0.1);
    necro.summonCd = 0;
    const s3 = stepSummonerBehavior(necro, ctx, 0.1);

    expect(s1.summoned).toBe(true);
    expect(s2.summoned).toBe(true);
    expect(s3.summoned).toBe(false);
    expect(minions).toHaveLength(2);
  });

  it('summoner.js: 소환된 하수인(isSummonedMinion: true)은 연쇄 소환을 절대 수행하지 않아야 한다', () => {
    const minion = createMonsterState(
      mobMap.ash_necromancer,
      { x: 15, y: 15 },
      'm_minion',
      { isSummonedMinion: true, summonerUid: 'm_necro' }
    );
    const onSummon = vi.fn();
    const res = stepSummonerBehavior(
      minion,
      { target: { x: 18, y: 15, hp: 200 }, onSummon },
      0.1
    );
    expect(res.summoned).toBe(false);
    expect(onSummon).not.toHaveBeenCalled();
  });

  it('stunTimer > 0 기절 상태에서는 이동과 공격이 모두 잠기고 타이머만 차감되어야 한다', () => {
    const mob = createMonsterState(mobMap.orc_warrior, { x: 10, y: 10 }, 'm_stun', {
      attackCd: 0
    });
    mob.aiState = MONSTER_STATES.ATTACK;
    mob.stunTimer = 1.5;

    const onAttack = vi.fn();
    const res = updateMonsterAI(
      mob,
      { target: { x: 10.6, y: 10, hp: 200 }, onAttack },
      0.5
    );
    expect(res.stunned).toBe(true);
    expect(res.moved).toBe(false);
    expect(res.attacked).toBe(false);
    expect(onAttack).not.toHaveBeenCalled();
    expect(mob.stunTimer).toBeCloseTo(1.0, 5);
  });
});

describe('[BUG-1] 맵 구조물 충돌 슬라이딩·겹침 탈출·자동사냥 우회 회귀 검증', () => {
  function createMovementHarness(classId = 'knight') {
    if (!SoundEngine.isMuted?.()) {
      SoundEngine.toggleMute?.();
    }
    const state = {
      worldTime: 0,
      keysHeld: {},
      callbacks: {
        onLog: () => {},
        onHudUpdate: () => {},
        onOpenModal: () => {},
        onInventoryChanged: () => {}
      }
    };
    const actions = { log: () => {} };
    const ctx = { state, actions };
    const entities = createEntitiesDomain(ctx);
    Object.assign(actions, entities);
    const combat = createCombatDomain(ctx);
    Object.assign(actions, combat);

    const player = GameData.createNewCharacter('충돌검증', classId);
    state.player = player;
    combat.recalcStats();
    player.hp = state.derivedStats.maxHp;
    player.mp = state.derivedStats.maxMp;
    return { state, entities, combat, player };
  }

  it('a) 구조물 대각선·원형 모서리(30° 현 침투 각도 및 WASD 대각 입력) 접촉 시 정지하지 않고 외곽을 따라 슬라이딩해야 한다', () => {
    const { state, entities, player } = createMovementHarness('knight');
    const map = GameData.MAPS.whisper_isle;
    const shop = map.props.find((p) => p.type === 'building_shop');
    const slideRadius = Math.max(0.24, PLAYER_COLLISION_RADIUS - 0.025);
    const effR = shop.radius + slideRadius * 0.65;

    // 기존 엔진에서 X/Y 단일 축과 내향 접선이 모두 막혀 false를 반환하던 30° 경사 진입 케이스
    const ang30 = Math.PI / 6;
    player.mapId = map.id;
    player.x = shop.x + Math.cos(ang30) * (effR + 0.0005);
    player.y = shop.y + Math.sin(ang30) * (effR + 0.0005);

    const startX = player.x;
    const startY = player.y;
    const moved1 = entities.stepMove(map, -0.1699, -0.0057);
    expect(moved1).toBe(true);
    expect(Math.hypot(player.x - startX, player.y - startY)).toBeGreaterThan(0.1);
    expect(entities.isBlockedByProp(map, player.x, player.y, slideRadius)).toBe(false);

    // 수동 WASD(아이소메트릭 상단 W -> 월드 대각선 -X, -Y) 연속 입력 시 벽면 슬라이딩 지속 확인
    player.x = shop.x + 0.35;
    player.y = shop.y + effR + 0.25;
    state.keysHeld.w = true;
    for (let t = 0; t < 25; t += 1) {
      const prevX = player.x;
      const prevY = player.y;
      entities.updatePlayerControlAndAI(0.05);
      expect(Math.hypot(player.x - prevX, player.y - prevY)).toBeGreaterThan(0.05);
      expect(entities.isBlockedByProp(map, player.x, player.y, slideRadius)).toBe(false);
    }
    expect(player.y).toBeLessThan(shop.y);
  });

  it('b) 구조물 충돌 반경 내부 또는 맵 경계에 겹친(overlap) 상태에서 하드락 및 Math.random 호출 없이 결정론적으로 외부 탈출해야 한다', () => {
    const runOverlapEscape = (spy) => {
      const { entities, player } = createMovementHarness('knight');
      const map = GameData.MAPS.whisper_isle;
      const shop = map.props.find((p) => p.type === 'building_shop');
      const slideRadius = Math.max(0.24, PLAYER_COLLISION_RADIUS - 0.025);
      spy.mockClear();

      // 1) 구조물 반경 내부 겹침 상태 진입 후 이동 시도
      player.mapId = map.id;
      player.x = shop.x + shop.radius * 0.4;
      player.y = shop.y - shop.radius * 0.3;
      expect(entities.isBlockedByProp(map, player.x, player.y, slideRadius)).toBe(true);

      const moved = entities.stepMove(map, 0.15, 0);
      expect(moved).toBe(true);
      expect(entities.isBlockedByProp(map, player.x, player.y, slideRadius)).toBe(false);
      const afterProp = { x: player.x, y: player.y };

      // 2) 맵 외곽 경계(< 1.5) 침투 상태 즉시 복구 확인
      player.x = 1.15;
      player.y = 14.0;
      const resBound = entities.ensurePlayerUnstuck(map);
      expect(resBound.unstuck).toBe(true);
      expect(resBound.moved).toBe(true);
      expect(entities.isBlockedByProp(map, player.x, player.y, PLAYER_COLLISION_RADIUS)).toBe(false);

      return { afterProp, afterBound: { x: player.x, y: player.y } };
    };

    const randSpy = vi.spyOn(Math, 'random');
    const r1 = runOverlapEscape(randSpy);
    expect(randSpy).not.toHaveBeenCalled();
    const r2 = runOverlapEscape(randSpy);
    expect(randSpy).not.toHaveBeenCalled();
    expect(r1).toEqual(r2);
    randSpy.mockRestore();
  });

  it('c-1) 자동 사냥(Auto-Hunt) 중 플레이어와 몬스터 사이에 구조물이 일직선으로 가로막아도 무한 왕복 진동 없이 결정론적으로 우회해 타격해야 한다', () => {
    const runDetourAutoHunt = () => {
      const { state, entities, player } = createMovementHarness('knight');
      const map = GameData.MAPS.ash_forest;
      const rock = map.props.find((p) => p.x > 8 && p.x < map.width - 8 && p.y > 8 && p.y < map.height - 8);
      expect(rock).toBeTruthy();

      player.mapId = map.id;
      player.x = rock.x - (rock.radius + 1.5);
      player.y = rock.y;
      state.monsters = [];

      const dummyMob = createMonsterState(
        GameData.MONSTERS.orc_warrior,
        { x: rock.x + (rock.radius + 2.1), y: rock.y, homeX: rock.x + 2.5, homeY: rock.y },
        'mob_behind_prop'
      );
      dummyMob.hp = 9999;
      dummyMob.maxHp = 9999;
      state.monsters.push(dummyMob);
      state.actorState.autoHunt = true;

      const trail = [];
      let reachedAttackRange = false;
      for (let tick = 0; tick < 120; tick += 1) {
        state.worldTime += 0.05;
        entities.updatePlayerControlAndAI(0.05);
        trail.push(`${player.x.toFixed(4)},${player.y.toFixed(4)}`);
        if (Math.hypot(dummyMob.x - player.x, dummyMob.y - player.y) <= state.derivedStats.attackRange) {
          reachedAttackRange = true;
          break;
        }
      }
      return { reachedAttackRange, ticks: trail.length, endX: player.x, endY: player.y, trail };
    };

    const runA = runDetourAutoHunt();
    const runB = runDetourAutoHunt();
    expect(runA.reachedAttackRange).toBe(true);
    expect(runA.ticks).toBeLessThan(120);
    expect(runA).toEqual(runB);
  });

  it('c-2) 구조물 충돌 반경 내부로 바닥 클릭 이동하거나 드롭이 생성되어도 외곽 도달 시 무한 정체 없이 즉시 완료·수집되어야 한다', () => {
    const { state, entities, player } = createMovementHarness('knight');
    const map = GameData.MAPS.whisper_isle;
    const shop = map.props.find((p) => p.type === 'building_shop');

    player.mapId = map.id;
    player.x = shop.x - (shop.radius + 1.8);
    player.y = shop.y;
    state.actorState.moveTarget = { x: shop.x, y: shop.y };

    for (let tick = 0; tick < 60; tick += 1) {
      state.worldTime += 0.05;
      entities.updatePlayerControlAndAI(0.05);
      if (!state.actorState.moveTarget) break;
    }
    expect(state.actorState.moveTarget).toBeNull();

    // 대형 구조물 내부 좌표에 떨어진 드롭도 외곽 접촉 시 정체 없이 자동 수집되어야 함
    const startCur = player.cur;
    state.groundDrops = entities.getMapDrops(map.id);
    state.groundDrops.length = 0;
    entities.spawnGroundDrop({
      kind: 'gold',
      amount: 100,
      name: '100 크로니아',
      iconType: 'gold',
      rarity: 'common',
      x: shop.x,
      y: shop.y
    }, map.id);
    state.actorState.interactTarget = { kind: 'drop', ref: state.groundDrops[0] };

    for (let tick = 0; tick < 40; tick += 1) {
      state.worldTime += 0.05;
      entities.updatePlayerControlAndAI(0.05);
      if (!state.actorState.interactTarget) break;
    }
    expect(state.actorState.interactTarget).toBeNull();
    expect(player.cur).toBe(startCur + 100);
  });
});

describe('[FEAT-2] 보스 없는 초보 안전 파밍 사냥터(dawn_meadow) 로드·보스 미출현·Lv.1 흑자 생존 검증', () => {
  function createStarterZoneHarness(classId = 'knight') {
    if (!SoundEngine.isMuted?.()) {
      SoundEngine.toggleMute?.();
    }
    const logs = [];
    const state = {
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
      log: (msg, cat = 'info') => state.callbacks.onLog(msg, cat)
    };
    const ctx = { state, actions };
    const renderer = Object.assign(actions, createRendererDomain(ctx));
    const entities = Object.assign(actions, createEntitiesDomain(ctx));
    const combat = Object.assign(actions, createCombatDomain(ctx));
    const input = Object.assign(actions, createInputDomain(ctx));
    const loop = Object.assign(actions, createLoopDomain(ctx));

    const player = GameData.createNewCharacter('초원수련생', classId);
    state.player = player;
    combat.recalcStats();
    player.hp = state.derivedStats.maxHp;
    player.mp = state.derivedStats.maxMp;

    return { state, actions, renderer, entities, combat, input, loop, player, logs };
  }

  it('1) 신규 초보 사냥터(dawn_meadow) 로드·낮은 장애물 밀도·마을 1번 포탈 연결·이동 및 로그 안전성이 정상 작동해야 한다', () => {
    const meadow = GameData.MAPS.dawn_meadow;
    expect(meadow).toBeDefined();
    expect(meadow.name).toBe('새벽 수련 평원');
    expect(meadow.isSafeZone).toBe(false);
    expect(meadow.hasBoss).toBe(false);
    expect(meadow.bossMonsterId).toBeNull();
    expect(meadow.killsForBoss).toBe(0);
    expect(meadow.recommendedLevel).toBe('Lv.1~8');
    // 쾌적한 초반 동선을 위한 낮은 장애물 밀도 확인 (기본 필드 46개 대비 14개 이하)
    expect(meadow.props.length).toBeLessThanOrEqual(16);

    // 마을(whisper_isle) 첫 번째 포탈이 초보 안전 파밍터(dawn_meadow)로 연결되어 있는지 확인
    const town = GameData.MAPS.whisper_isle;
    expect(town.portals[0].toMap).toBe('dawn_meadow');
    expect(meadow.portals.map((p) => p.toMap)).toEqual(['whisper_isle', 'ash_forest']);

    // 등장 몬스터 3종 모두 비보스이며 전설 등급 아이템이 드롭 테이블에 없어야 함
    const totalConfigured = meadow.spawnZones.reduce((acc, z) => acc + z.count, 0);
    expect(meadow.spawnZones.map((z) => z.monsterId)).toEqual([
      'meadow_hound',
      'reed_boar',
      'orc_warrior'
    ]);
    expect(totalConfigured).toBe(15);
    for (const sz of meadow.spawnZones) {
      const mobTpl = GameData.MONSTERS[sz.monsterId];
      expect(mobTpl).toBeDefined();
      expect(mobTpl.isBoss).toBe(false);
      for (const drop of mobTpl.drops) {
        const eq = GameData.EQUIP_TEMPLATES[drop.id];
        expect(eq?.grade).not.toBe('legendary');
      }
    }

    // 실제 맵 진입 시 몬스터 스폰 및 undefined 없는 안내 로그 출력 확인
    const h = createStarterZoneHarness('knight');
    h.entities.enterMap('dawn_meadow', undefined, undefined, false);
    expect(h.player.mapId).toBe('dawn_meadow');
    expect(h.state.monsters).toHaveLength(15);
    expect(h.logs.length).toBeGreaterThan(0);
    expect(h.logs.every((l) => !String(l.msg).includes('undefined'))).toBe(true);
    expect(h.logs.some((l) => l.msg.includes('보스 미출현'))).toBe(true);
  });

  it('2) 보스 출현 기준(기존 18처치)의 2.5배 이상(45처치+) 전투·리스폰 틱을 진행해도 보스가 절대 스폰되지 않고 에러가 없어야 한다', () => {
    const randSpy = vi.spyOn(Math, 'random').mockImplementation(createSeededRng(20261220));
    try {
      const h = createStarterZoneHarness('knight');
      const { state, entities, combat, loop, player } = h;
      entities.enterMap('dawn_meadow', 13.5, 15.5, true);

      // 강제로 spawnFieldBoss()를 직접 호출해도 보스가 스폰되지 않아야 함
      entities.spawnFieldBoss();
      expect(state.monsters.some((m) => m.tpl.isBoss)).toBe(false);

      // 48마리 연속 처치 및 리스폰 틱 진행 (기존 18마리 보스 주기의 2.6배 초과)
      // 비장비(뎅·소모품·재료)는 땅드랍 없이 즉시 인벤토리로 들어오고, 장비만 땅에 드랍된다.
      const startCur = player.cur;
      for (let killIdx = 0; killIdx < 48; killIdx += 1) {
        if (state.monsters.length === 0) {
          for (let t = 0; t < 160; t += 1) {
            loop.stepTick(0.05, 1000 + t * 50, 1000 + t * 50);
          }
        }
        const victim = state.monsters[0];
        expect(victim).toBeDefined();
        expect(victim.tpl.isBoss).toBe(false);
        victim.x = player.x + 0.8;
        victim.y = player.y;
        victim.hp = 1;
        const curBeforeKill = player.cur;
        combat.resolvePlayerHitOnMonster(victim, 2.0, { guaranteedHit: true });
        expect(player.cur).toBeGreaterThan(curBeforeKill);
        for (const gd of state.groundDrops) {
          expect(gd.kind).toBe('equip');
        }
        loop.stepTick(0.05, 10000 + killIdx * 50, 10000 + killIdx * 50);

        expect(state.forestBossKillGauge).toBe(0);
        expect(state.monsters.some((m) => m.tpl.isBoss)).toBe(false);
      }

      expect(player.stats.kills).toBe(48);
      expect(player.stats.bossKills).toBe(0);
      expect(player.cur).toBeGreaterThan(startCur);
      expect(loop.getState().bossAlive).toBe(false);
    } finally {
      randSpy.mockRestore();
    }
  });

  it('3) Lv.1 노강 기본 캐릭터가 새벽 수련 평원에서 3분(3,600틱) 자동사냥 시 사망 0회·레벨업·물약값 대비 확실한 흑자를 기록하고 결정론(runA === runB)을 유지해야 한다', () => {
    const runLv1StarterFarming = (seed) => {
      const randSpy = vi.spyOn(Math, 'random').mockImplementation(createSeededRng(seed));
      let simNow = 1_700_500_000_000;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => simNow);
      try {
        const h = createStarterZoneHarness('knight');
        const { state, entities, loop, player } = h;
        let deathCount = 0;
        const origLog = state.callbacks.onLog;
        state.callbacks.onLog = (msg, cat) => {
          if (String(msg).includes('쓰러져')) deathCount += 1;
          origLog(msg, cat);
        };

        const initialCur = player.cur;
        const initialRedPotions = player.consumables.red_potion || 0;
        const initialConcPotions = player.consumables.conc_potion || 0;
        const redPrice = GameData.CONSUMABLES.red_potion.price;
        const concPrice = GameData.CONSUMABLES.conc_potion.price;

        entities.enterMap('dawn_meadow', undefined, undefined, true);
        entities.toggleAutoHunt();

        // 3분(180초 = 3,600틱 × 0.05s) 연속 자동사냥 진행
        for (let tick = 0; tick < 3600; tick += 1) {
          simNow += 50;
          loop.stepTick(0.05, simNow, simNow);
        }
        // 주변 잔여 드롭 회수
        for (let i = state.groundDrops.length - 1; i >= 0; i -= 1) {
          entities.collectDrop(i);
        }

        const earnedCur = player.cur - initialCur;
        const redDelta = (player.consumables.red_potion || 0) - initialRedPotions;
        const concDelta = (player.consumables.conc_potion || 0) - initialConcPotions;
        const netPotionCost =
          Math.max(0, -redDelta) * redPrice + Math.max(0, -concDelta) * concPrice;
        const netProfit = earnedCur + redDelta * redPrice + concDelta * concPrice;

        return {
          deathCount,
          stillInMeadow: player.mapId === 'dawn_meadow',
          alive: player.hp > 0,
          bossSpawned: state.monsters.some((m) => m.tpl.isBoss),
          finalLevel: player.level,
          finalExp: player.exp,
          kills: player.stats.kills,
          earnedCur,
          redDelta,
          netPotionCost,
          netProfit
        };
      } finally {
        nowSpy.mockRestore();
        randSpy.mockRestore();
      }
    };

    const runA = runLv1StarterFarming(20260301);
    const runB = runLv1StarterFarming(20260301);

    expect(runA).toEqual(runB);
    expect(runA.deathCount).toBe(0);
    expect(runA.stillInMeadow).toBe(true);
    expect(runA.alive).toBe(true);
    expect(runA.bossSpawned).toBe(false);
    expect(runA.kills).toBeGreaterThanOrEqual(15);
    expect(runA.finalLevel).toBeGreaterThanOrEqual(2);
    // 순수 획득 크로니아만으로도 소비한 물약 상점가를 상회하며 총 순이익이 확실한 흑자여야 함
    expect(runA.earnedCur).toBeGreaterThan(runA.netPotionCost);
    expect(runA.netProfit).toBeGreaterThan(250);
  });
});

describe('[P5-1] 결정론적 보스 패턴 상태머신(idle -> telegraph -> execute -> cooldown) 및 바닥 텔레그래프 검증', () => {
  function createBossPatternHarness(classId = 'knight') {
    if (!SoundEngine.isMuted?.()) {
      SoundEngine.toggleMute?.();
    }
    const drawOps = [];
    const fakeCtx = new Proxy(
      {
        canvas: { width: 960, height: 640 },
        ellipse: (...args) => drawOps.push({ op: 'ellipse', args }),
        moveTo: (...args) => drawOps.push({ op: 'moveTo', args }),
        lineTo: (...args) => drawOps.push({ op: 'lineTo', args }),
        fill: () => drawOps.push({ op: 'fill' }),
        stroke: () => drawOps.push({ op: 'stroke' }),
        fillText: (...args) => drawOps.push({ op: 'fillText', args }),
        fillRect: (...args) => drawOps.push({ op: 'fillRect', args }),
        drawImage: () => {}
      },
      {
        get: (target, key) =>
          key in target ? target[key] : () => ({ addColorStop: () => {} })
      }
    );

    const state = {
      canvas: { width: 960, height: 640 },
      ctx: fakeCtx,
      minimapCanvas: { width: 156, height: 114 },
      minimapCtx: fakeCtx,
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
    const renderer = Object.assign(actions, createRendererDomain(ctx));
    const entities = Object.assign(actions, createEntitiesDomain(ctx));
    const combat = Object.assign(actions, createCombatDomain(ctx));
    const input = Object.assign(actions, createInputDomain(ctx));
    const loop = Object.assign(actions, createLoopDomain(ctx));

    const player = GameData.createNewCharacter('패턴검증기사', classId);
    player.level = 25;
    player.autoSettings.autoPotionPct = 0;
    player.autoSettings.autoReturnPct = 0;
    state.player = player;
    combat.recalcStats();
    player.hp = state.derivedStats.maxHp;
    player.mp = state.derivedStats.maxMp;

    entities.enterMap('ash_forest', 20.0, 20.0, true);
    state.monsters = [];
    state.respawnQueue = [];
    state.activeTelegraphs = [];

    return { state, actions, renderer, entities, combat, input, loop, player, drawOps };
  }

  function makeTestBossTemplate(patterns) {
    return {
      ...GameData.MONSTERS.ember_tomb_lord,
      id: 'test_pattern_boss',
      name: '잿불 시험체 무덤군주',
      isBoss: true,
      hp: 15000,
      maxHp: 15000,
      atk: 100,
      def: 80,
      speed: 2.5,
      attackRange: 1.95,
      attackInterval: 1.2,
      aggroRange: 9.0,
      leashRange: 18.0,
      patterns
    };
  }

  it('1) telegraph 진입 시 고정 장판이 생성되고 예고 틱 동안 보스 이동·평타가 정지하며 데미지가 발생하지 않아야 한다', () => {
    // 기존 patterns 미정의 보스는 patternState가 null로 기존 평타 행동을 그대로 유지
    const legacyBoss = createMonsterState(
      { ...GameData.MONSTERS.ember_tomb_lord, patterns: undefined },
      { x: 20, y: 20 },
      'legacy_boss'
    );
    expect(legacyBoss.patternState).toBeNull();

    const h = createBossPatternHarness('knight');
    const { state, entities, player } = h;
    const bossTpl = makeTestBossTemplate([
      {
        id: 'ember_nova',
        name: '잿불 파동',
        shape: 'circle',
        anchor: 'self',
        radius: 3.0,
        windupTicks: 4,
        cooldownTicks: 6,
        damageMultiplier: 2.0
      }
    ]);

    const boss = createMonsterState(
      bossTpl,
      { x: 21.4, y: 20.0, homeX: 21.4, homeY: 20.0 },
      'boss_p5_1',
      { attackCd: 0 }
    );
    state.monsters.push(boss);

    const startBossX = boss.x;
    const startBossY = boss.y;
    const startHp = player.hp;
    expect(boss.patternState.state).toBe(BOSS_PATTERN_STATES.IDLE);

    // Tick 1: 어그로 포착과 동시에 idle -> telegraph 진입 및 장판 고정
    entities.updateMonsters(0.05);
    expect(boss.patternState.state).toBe(BOSS_PATTERN_STATES.TELEGRAPH);
    expect(state.activeTelegraphs).toHaveLength(1);
    const lockedTg = state.activeTelegraphs[0];
    expect(lockedTg).toMatchObject({
      bossUid: 'boss_p5_1',
      patternId: 'ember_nova',
      shape: 'circle',
      x: startBossX,
      y: startBossY,
      radius: 3.0,
      remainTicks: 4,
      progress: 0
    });
    expect(player.hp).toBe(startHp);

    // 예고 중 플레이어가 이동하더라도 고정된 장판 좌표와 보스 위치는 변하지 않고 데미지도 0이어야 함
    player.x = 20.3;
    player.y = 20.2;
    for (let step = 1; step <= 3; step += 1) {
      entities.updateMonsters(0.05);
      expect(boss.patternState.state).toBe(BOSS_PATTERN_STATES.TELEGRAPH);
      expect(state.activeTelegraphs).toHaveLength(1);
      expect(state.activeTelegraphs[0].x).toBe(startBossX);
      expect(state.activeTelegraphs[0].y).toBe(startBossY);
      expect(state.activeTelegraphs[0].progress).toBeCloseTo(step / 4, 5);
      expect(boss.x).toBe(startBossX);
      expect(boss.y).toBe(startBossY);
      expect(player.hp).toBe(startHp);
    }
  });

  it('2) execute 시점에 장판 내부면 방어 공식 연동 데미지를 입고, 예고 중 반경·직선·부채꼴 외부로 이동하면 데미지 0(회피) 처리되어야 한다', () => {
    // A. 원형(circle) 장판 내부 피격 및 execute -> cooldown -> idle 상태 전이 확인
    const hHit = createBossPatternHarness('knight');
    const bossCircle = createMonsterState(
      makeTestBossTemplate([
        {
          id: 'circle_slam',
          name: '대지 분쇄',
          shape: 'circle',
          anchor: 'self',
          radius: 2.6,
          windupTicks: 3,
          cooldownTicks: 2,
          damageMultiplier: 1.8
        }
      ]),
      { x: 21.2, y: 20.0, homeX: 21.2, homeY: 20.0 },
      'boss_hit'
    );
    hHit.state.monsters.push(bossCircle);
    const hpBeforeHit = hHit.player.hp;
    const expectedDmg = calcBossPatternDamage({
      bossAtk: 100,
      targetDef: hHit.state.derivedStats.def,
      damageMultiplier: 1.8
    });

    hHit.entities.updateMonsters(0.05); // idle -> telegraph (remain 3)
    hHit.entities.updateMonsters(0.05); // remain 2
    hHit.entities.updateMonsters(0.05); // remain 1
    expect(hHit.player.hp).toBe(hpBeforeHit);

    hHit.entities.updateMonsters(0.05); // remain 0 -> execute!
    expect(bossCircle.patternState.state).toBe(BOSS_PATTERN_STATES.EXECUTE);
    expect(bossCircle.patternState.lastExecution).toMatchObject({
      patternId: 'circle_slam',
      hit: true,
      dodged: false,
      damage: expectedDmg
    });
    expect(hHit.player.hp).toBe(hpBeforeHit - expectedDmg);
    expect(hHit.state.activeTelegraphs).toHaveLength(0);

    // 다음 틱 execute -> cooldown -> 쿨다운 소진 후 idle 복귀 확인
    hHit.entities.updateMonsters(0.05); // execute -> cooldown (remain 1)
    expect(bossCircle.patternState.state).toBe(BOSS_PATTERN_STATES.COOLDOWN);
    hHit.entities.updateMonsters(0.05); // cooldown remain 0 -> idle
    expect(bossCircle.patternState.state).toBe(BOSS_PATTERN_STATES.IDLE);

    // B. 직선(line) 장판 예고 도중 측면 이탈 회피(데미지 0) 및 부채꼴(cone) 기하 판정 확인
    const hDodge = createBossPatternHarness('knight');
    const bossLine = createMonsterState(
      makeTestBossTemplate([
        {
          id: 'flame_lance',
          name: '화염 관통창',
          shape: 'line',
          width: 1.6,
          length: 5.5,
          windupTicks: 3,
          cooldownTicks: 4,
          fixedDamage: 95
        }
      ]),
      { x: 20.0, y: 20.0, homeX: 20.0, homeY: 20.0 },
      'boss_line'
    );
    hDodge.player.x = 23.0;
    hDodge.player.y = 20.0; // +X 방향 직선 위
    hDodge.state.monsters.push(bossLine);
    const hpBeforeDodge = hDodge.player.hp;

    hDodge.entities.updateMonsters(0.05); // telegraph 고정 (+X 방향, width 1.6 -> |y - 20| <= 0.8)
    expect(hDodge.state.activeTelegraphs).toHaveLength(1);
    expect(isPointInTelegraph(hDodge.state.activeTelegraphs[0], 23.0, 20.0)).toBe(true);

    // 예고 도중 직선 폭 밖(y = 21.5, 측면 거리 1.5 > 0.8)으로 수동 회피
    hDodge.player.y = 21.5;
    expect(isPointInTelegraph(hDodge.state.activeTelegraphs[0], hDodge.player.x, hDodge.player.y)).toBe(false);

    hDodge.entities.updateMonsters(0.05); // remain 2
    hDodge.entities.updateMonsters(0.05); // remain 1
    hDodge.entities.updateMonsters(0.05); // remain 0 -> execute (회피 성공!)
    expect(bossLine.patternState.lastExecution).toMatchObject({
      patternId: 'flame_lance',
      hit: false,
      dodged: true,
      damage: 0
    });
    expect(hDodge.player.hp).toBe(hpBeforeDodge);

    // 부채꼴(cone, 60도, 반경 4.0, +X 방향) 기하 경계 정밀 검증
    const coneTg = {
      shape: 'cone',
      x: 10,
      y: 10,
      dirX: 1,
      dirY: 0,
      radius: 4.0,
      angleDeg: 60
    };
    expect(isPointInTelegraph(coneTg, 13.0, 10.5)).toBe(true); // 정면 부채꼴 내부
    expect(isPointInTelegraph(coneTg, 12.0, 13.0)).toBe(false); // 각도(> 30도) 외부
    expect(isPointInTelegraph(coneTg, 14.5, 10.0)).toBe(false); // 사거리(> 4.0) 외부
  });

  it('3) 예고 도중 보스 사망 또는 맵 이동 시 잔여 텔레그래프가 즉시 제거되어 후속 틱 지연 피격이 절대 발생하지 않아야 한다', () => {
    // 케이스 1: 예고 도중 보스 처치
    const hKill = createBossPatternHarness('knight');
    const bossA = createMonsterState(
      makeTestBossTemplate([
        {
          id: 'doom_blast',
          name: '파멸 폭발',
          shape: 'circle',
          radius: 4.0,
          windupTicks: 3,
          cooldownTicks: 5,
          fixedDamage: 250
        }
      ]),
      { x: 20.8, y: 20.0, homeX: 20.8, homeY: 20.0 },
      'boss_die_mid_cast'
    );
    bossA.hp = 10;
    hKill.state.monsters.push(bossA);

    hKill.entities.updateMonsters(0.05); // telegraph 시작
    expect(hKill.state.activeTelegraphs).toHaveLength(1);
    const hpAtKill = hKill.player.hp;

    hKill.combat.resolvePlayerHitOnMonster(bossA, 5.0, { guaranteedHit: true });
    expect(bossA.hp).toBe(0);
    expect(hKill.state.activeTelegraphs).toHaveLength(0);

    // 원래 execute가 터졌어야 할 후속 10틱을 더 진행해도 피해가 0이어야 함
    for (let i = 0; i < 10; i += 1) {
      hKill.entities.updateMonsters(0.05);
    }
    expect(hKill.state.activeTelegraphs).toHaveLength(0);
    expect(hKill.player.hp).toBe(hpAtKill);

    // 케이스 2: 예고 도중 다른 맵으로 이동(enterMap)
    const hMove = createBossPatternHarness('knight');
    const bossB = createMonsterState(
      makeTestBossTemplate([
        {
          id: 'map_blast',
          name: '균열 붕괴',
          shape: 'circle',
          anchor: 'target',
          radius: 3.5,
          windupTicks: 2,
          cooldownTicks: 5,
          fixedDamage: 250
        }
      ]),
      { x: 22.0, y: 20.0, homeX: 22.0, homeY: 20.0 },
      'boss_map_leave'
    );
    hMove.state.monsters.push(bossB);
    hMove.entities.updateMonsters(0.05);
    expect(hMove.state.activeTelegraphs).toHaveLength(1);

    const hpBeforeTeleport = hMove.player.hp;
    hMove.entities.enterMap('dawn_meadow', undefined, undefined, true);
    expect(hMove.state.activeTelegraphs).toHaveLength(0);

    for (let i = 0; i < 10; i += 1) {
      hMove.entities.updateMonsters(0.05);
    }
    expect(hMove.state.activeTelegraphs).toHaveLength(0);
    expect(hMove.player.hp).toBe(hpBeforeTeleport);
  });

  it('4) 동일 시드·동일 입력 2회 실행 시 패턴 예고·발동 틱 시퀀스와 누적 피해량이 완벽히 일치(결정론)해야 한다', () => {
    const runDeterministicBossBout = (seed) => {
      const randSpy = vi.spyOn(Math, 'random').mockImplementation(createSeededRng(seed));
      try {
        const h = createBossPatternHarness('knight');
        h.player.hp = 9999;
        h.state.derivedStats.maxHp = 9999;
        h.player.x = 21.3;
        h.player.y = 20.0;

        const boss = createMonsterState(
          makeTestBossTemplate([
            {
              id: 'pat_circle',
              name: '화염 고리',
              shape: 'circle',
              anchor: 'self',
              radius: 3.0,
              windupTicks: 3,
              cooldownTicks: 5,
              damageMultiplier: 1.5
            },
            {
              id: 'pat_cone',
              name: '잿불 숨결',
              shape: 'cone',
              radius: 4.2,
              angleDeg: 80,
              windupTicks: 4,
              cooldownTicks: 6,
              damageMultiplier: 1.75
            }
          ]),
          { x: 20.0, y: 20.0, homeX: 20.0, homeY: 20.0 },
          'boss_det_1',
          { attackCd: 999 } // 평타 개입 분리 후 순수 패턴 스케줄러·피해 결정론 측정
        );
        h.state.monsters.push(boss);

        const events = [];
        let cumulativeDamage = 0;
        let telegraphSeenCount = 0;
        for (let tick = 1; tick <= 60; tick += 1) {
          const prevHp = h.player.hp;
          h.entities.updateMonsters(0.05);
          // 두 번째 패턴 예고(telegraph)가 고정된 직후 장판 밖으로 결정론적 회피 이동
          if (
            boss.patternState.state === BOSS_PATTERN_STATES.TELEGRAPH &&
            boss.patternState.activeTelegraph?.remainTicks ===
              boss.patternState.activeTelegraph?.totalTicks
          ) {
            telegraphSeenCount += 1;
            if (telegraphSeenCount === 2) {
              h.player.x = 16.0;
              h.player.y = 20.0; // 전방 부채꼴(+X) 후방으로 회피
            } else {
              h.player.x = 21.3;
              h.player.y = 20.0;
            }
          }
          const dmg = prevHp - h.player.hp;
          cumulativeDamage += dmg;
          if (boss.patternState.state === BOSS_PATTERN_STATES.EXECUTE) {
            events.push({
              tick,
              patternId: boss.patternState.lastExecution.patternId,
              hit: boss.patternState.lastExecution.hit,
              dodged: boss.patternState.lastExecution.dodged,
              damage: dmg
            });
            // 회피 성공 후 다음 패턴 교전을 위해 다시 사거리 내 복귀
            h.player.x = 21.3;
            h.player.y = 20.0;
          }
        }

        return { events, cumulativeDamage, finalHp: h.player.hp };
      } finally {
        randSpy.mockRestore();
      }
    };

    const runA = runDeterministicBossBout(20261220);
    const runB = runDeterministicBossBout(20261220);
    expect(runA.events.length).toBeGreaterThanOrEqual(4);
    expect(runA.events.some((e) => e.hit)).toBe(true);
    expect(runA.events.some((e) => e.dodged)).toBe(true);
    expect(runA).toEqual(runB);
  });

  it('5) 무보스 사냥터(dawn_meadow)·절전 모드 렌더 스킵 호환성 및 스키마 선택적 patterns 검증이 정상 동작해야 한다', async () => {
    // 1) 무보스 사냥터(dawn_meadow) 및 마을(whisper_isle) 루프·렌더 안전성 (헤드리스 Node 환경)
    const h = createBossPatternHarness('knight');
    h.state.canvas = null;
    h.entities.enterMap('dawn_meadow', undefined, undefined, true);
    for (let t = 0; t < 20; t += 1) {
      expect(() => h.loop.stepTick(0.05, 1000 + t * 50, 1000 + t * 50)).not.toThrow();
      expect(() => h.renderer.renderBossTelegraphs()).not.toThrow();
    }
    expect(h.loop.getState().activeTelegraphs).toEqual([]);

    // 2) 활성 텔레그래프 3종(circle/line/cone) 캔버스 렌더링 및 블랙 절전 모드 스킵 검증
    const hRender = createBossPatternHarness('knight');
    const boss = createMonsterState(
      makeTestBossTemplate([
        {
          id: 'render_slam',
          name: '심연 파장',
          shape: 'circle',
          radius: 2.8,
          windupTicks: 3,
          cooldownTicks: 4,
          fixedDamage: 60
        }
      ]),
      { x: 21.0, y: 20.0, homeX: 21.0, homeY: 20.0 },
      'boss_render'
    );
    hRender.state.monsters.push(boss);
    hRender.entities.updateMonsters(0.05); // telegraph 생성
    expect(hRender.state.activeTelegraphs).toHaveLength(1);

    hRender.drawOps.length = 0;
    hRender.renderer.renderBossTelegraphs();
    expect(hRender.drawOps.some((d) => d.op === 'ellipse')).toBe(true);
    expect(hRender.drawOps.some((d) => d.op === 'stroke')).toBe(true);

    // line / cone 형태도 예외 없이 폴리곤 드로잉 수행 확인
    hRender.state.activeTelegraphs = [
      { shape: 'line', x: 20, y: 20, dirX: 1, dirY: 0, width: 1.6, length: 4.5, progress: 0.5 },
      { shape: 'cone', x: 20, y: 20, dirX: 1, dirY: 0, angleRad: 0, radius: 4.0, angleDeg: 70, progress: 0.6 }
    ];
    hRender.drawOps.length = 0;
    hRender.renderer.renderBossTelegraphs();
    expect(hRender.drawOps.filter((d) => d.op === 'lineTo').length).toBeGreaterThan(10);

    // 블랙 절전 모드 활성화 중에는 캔버스 드로잉 0건 + 백그라운드 패턴 발동 정상 진행
    hRender.state.activeTelegraphs = [boss.patternState.activeTelegraph];
    const hpBeforePowerSave = hRender.player.hp;
    await PowerSaveManager.enterPowerSave(5000);
    try {
      hRender.drawOps.length = 0;
      for (let i = 0; i < 3; i += 1) {
        hRender.loop.stepTick(0.05, 5050 + i * 50, 5050 + i * 50);
      }
      expect(hRender.drawOps).toHaveLength(0); // 절전 중 드로잉 완전 생략
      expect(hRender.player.hp).toBeLessThan(hpBeforePowerSave); // 패턴 execute 피해 정상 반영
    } finally {
      await PowerSaveManager.exitPowerSave();
    }

    // 3) schema.js 선택적 patterns 필드 유효/무효 검증
    const validRes = validateMonstersDoc(
      {
        schemaVersion: 1,
        monsters: [
          {
            ...DEFAULT_CONTENT_DOCS.monsters.monsters[0],
            id: 'schema_boss_ok',
            patterns: [
              {
                id: 'cone_breath',
                name: '화염 숨결',
                shape: 'cone',
                radius: 4.0,
                angleDeg: 75,
                windupMs: 1200,
                cooldownMs: 5000,
                damageMultiplier: 1.7
              }
            ]
          },
          {
            ...DEFAULT_CONTENT_DOCS.monsters.monsters[0],
            id: 'schema_boss_bad_shape',
            patterns: [
              {
                id: 'bad_pat',
                name: '잘못된장판',
                shape: 'hexagon',
                radius: 3.0,
                windupTicks: 10,
                cooldownTicks: 20,
                damageMultiplier: 1.5
              }
            ]
          }
        ]
      },
      { logger: null }
    );
    expect(validRes.valid.map((m) => m.id)).toEqual(['schema_boss_ok']);
    expect(validRes.errors).toHaveLength(1);
    expect(validRes.errors[0].field).toBe('patterns[0].shape');
  });
});

describe('[P5-2] 보스 고유 패턴 JSON 주입 검증 및 결정론적 자동사냥 장판 회피(Telegraph Evasion) AI 검증', () => {
  function createEvasionHarness(classId = 'knight') {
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
    const renderer = Object.assign(actions, createRendererDomain(ctx));
    const entities = Object.assign(actions, createEntitiesDomain(ctx));
    const combat = Object.assign(actions, createCombatDomain(ctx));
    const input = Object.assign(actions, createInputDomain(ctx));
    const loop = Object.assign(actions, createLoopDomain(ctx));

    const player = GameData.createNewCharacter('회피검증기사', classId);
    player.level = 28;
    player.autoSettings.autoPotionPct = 0;
    player.autoSettings.autoReturnPct = 0;
    player.autoSettings.autoUseSkill = false; // 스턴 등으로 보스 시전이 끊기지 않도록 순수 회피 기동 검증
    state.player = player;
    combat.recalcStats();
    player.hp = state.derivedStats.maxHp;
    player.mp = state.derivedStats.maxMp;

    entities.enterMap('ash_forest', 20.0, 20.0, true);
    state.monsters = [];
    state.respawnQueue = [];
    state.groundDrops.length = 0;
    state.activeTelegraphs = [];

    return { state, actions, renderer, entities, combat, input, loop, player };
  }

  it('1) data/monsters.json의 모든 보스 몬스터에 유효한 고유 patterns가 정의되어 스키마를 통과하고, 비보스 및 초보 사냥터(dawn_meadow)는 변경되지 않아야 한다', () => {
    const strictValidation = validateMonstersDoc(DEFAULT_CONTENT_DOCS.monsters, {
      file: 'data/monsters.json',
      logger: null,
      strict: true
    });
    expect(strictValidation.ok).toBe(true);
    expect(strictValidation.errors).toEqual([]);

    const bosses = DEFAULT_CONTENT_DOCS.monsters.monsters.filter((m) => m.isBoss);
    const normalMobs = DEFAULT_CONTENT_DOCS.monsters.monsters.filter((m) => !m.isBoss);
    expect(bosses.length).toBeGreaterThanOrEqual(1);

    for (const bossDef of bosses) {
      expect(Array.isArray(bossDef.patterns)).toBe(true);
      expect(bossDef.patterns.length).toBeGreaterThanOrEqual(2);
      const shapes = new Set(bossDef.patterns.map((p) => p.shape));
      expect(shapes.has('circle')).toBe(true);
      expect(shapes.has('line') || shapes.has('cone')).toBe(true);

      const runtimeBoss = createMonsterState(GameData.MONSTERS[bossDef.id], { x: 20, y: 20 }, `chk_${bossDef.id}`);
      expect(runtimeBoss.patternState).not.toBeNull();
      expect(runtimeBoss.patternState.patterns.length).toBe(bossDef.patterns.length);
    }

    for (const mobDef of normalMobs) {
      expect(mobDef.patterns).toBeUndefined();
    }

    expect(GameData.MAPS.dawn_meadow.hasBoss).toBe(false);
    expect(GameData.MAPS.dawn_meadow.bossMonsterId).toBeNull();
    expect(GameData.MAPS.dawn_meadow.killsForBoss).toBe(0);
  });

  it('2) Auto-Hunt ON 상태에서 circle(중심 겹침 포함)·line·cone 예고 장판 시전 시 execute 전 안전 영역으로 결정론적 이탈(피격 0) 후 즉시 교전에 복귀해야 한다', async () => {
    const runEvasionScenario = (shape, overlapCenter = false) => {
      const randSpy = vi.spyOn(Math, 'random').mockImplementation(createSeededRng(20261220));
      try {
        const h = createEvasionHarness('knight');
        const { state, loop, player } = h;
        // 주변 맵 오브젝트 간섭을 배제한 개활지 좌표 설정 (순수 스티어링 방향 검증)
        const savedProps = GameData.MAPS.ash_forest.props;
        GameData.MAPS.ash_forest.props = [];
        try {
          const pat =
            shape === 'circle'
              ? {
                  id: 'evade_circle',
                  name: '잿불 원형진',
                  shape: 'circle',
                  anchor: 'self',
                  radius: 2.5,
                  triggerRange: 3.0,
                  windupSec: 1.2,
                  cooldownSec: 10.0,
                  fixedDamage: 300
                }
              : shape === 'line'
                ? {
                    id: 'evade_line',
                    name: '업화 직선창',
                    shape: 'line',
                    width: 1.8,
                    length: 5.8,
                    triggerRange: 5.0,
                    windupSec: 1.1,
                    cooldownSec: 10.0,
                    fixedDamage: 300
                  }
                : {
                    id: 'evade_cone',
                    name: '잿불 숨결',
                    shape: 'cone',
                    radius: 4.4,
                    angleDeg: 72,
                    triggerRange: 4.0,
                    windupSec: 1.15,
                    cooldownSec: 10.0,
                    fixedDamage: 300
                  };

          const boss = createMonsterState(
            {
              ...GameData.MONSTERS.ember_tomb_lord,
              hp: 20000,
              maxHp: 20000,
              patterns: [pat]
            },
            { x: 20.0, y: 20.0, homeX: 20.0, homeY: 20.0 },
            `boss_ev_${shape}`,
            { attackCd: 999 } // 평타 분리 후 패턴 피격 0 여부를 정밀 검증
          );
          state.monsters.push(boss);

          player.x = overlapCenter ? 20.0 : 21.3;
          player.y = 20.0;
          state.actorState.autoHunt = true;
          state.actorState.targetMonster = boss;

          const startHp = player.hp;
          const bossHpAtStart = boss.hp;
          let executed = null;
          let posAtExecute = null;
          let bossHpAtExecute = boss.hp;
          let maxForwardPushX = player.x;

          for (let tick = 1; tick <= 60; tick += 1) {
            loop.stepTick(0.05, 1000 + tick * 50, 1000 + tick * 50);
            if (player.x > maxForwardPushX) maxForwardPushX = player.x;
            if (!executed && boss.patternState.lastExecution) {
              executed = { ...boss.patternState.lastExecution };
              posAtExecute = {
                x: Number(player.x.toFixed(4)),
                y: Number(player.y.toFixed(4))
              };
              bossHpAtExecute = boss.hp;
            }
          }

          return {
            executed,
            posAtExecute,
            hpLost: startHp - player.hp,
            maxForwardPushX: Number(maxForwardPushX.toFixed(4)),
            bossDamagedBeforeOrAfter: boss.hp < bossHpAtStart,
            bossDamagedAfterExecute: boss.hp < bossHpAtExecute
          };
        } finally {
          GameData.MAPS.ash_forest.props = savedProps;
        }
      } finally {
        randSpy.mockRestore();
      }
    };

    // A. circle 일반 근접 및 중심 완전 겹침(d === 0) 방사형 이탈 검증 + 결정론(runA === runB)
    const circleA = runEvasionScenario('circle', false);
    const circleB = runEvasionScenario('circle', false);
    expect(circleA).toEqual(circleB);
    expect(circleA.executed).toMatchObject({ hit: false, dodged: true, damage: 0 });
    expect(circleA.hpLost).toBe(0);
    expect(circleA.bossDamagedAfterExecute).toBe(true);

    const circleOverlap = runEvasionScenario('circle', true);
    expect(circleOverlap.executed).toMatchObject({ hit: false, dodged: true, damage: 0 });
    expect(circleOverlap.hpLost).toBe(0);
    expect(circleOverlap.bossDamagedAfterExecute).toBe(true);

    // B. line 장판: 직선 끝(20 + 5.8 = 25.8)까지 밀려나지 않고 수직 측면(|y - 20| > 0.9)으로 횡이동 회피 후 교전 복귀
    const lineA = runEvasionScenario('line', false);
    const lineB = runEvasionScenario('line', false);
    expect(lineA).toEqual(lineB);
    expect(lineA.executed).toMatchObject({ hit: false, dodged: true, damage: 0 });
    expect(lineA.hpLost).toBe(0);
    expect(Math.abs(lineA.posAtExecute.y - 20.0)).toBeGreaterThan(0.95);
    expect(lineA.maxForwardPushX).toBeLessThan(23.0);
    expect(lineA.bossDamagedAfterExecute).toBe(true);

    // C. cone 장판 및 블랙 절전 모드(PowerSave) 백그라운드 틱 회피 정상 동작 검증
    await PowerSaveManager.enterPowerSave(1000);
    try {
      const coneA = runEvasionScenario('cone', false);
      const coneB = runEvasionScenario('cone', false);
      expect(coneA).toEqual(coneB);
      expect(coneA.executed).toMatchObject({ hit: false, dodged: true, damage: 0 });
      expect(coneA.hpLost).toBe(0);
      expect(Math.abs(coneA.posAtExecute.y - 20.0)).toBeGreaterThan(0.9);
      expect(coneA.bossDamagedAfterExecute).toBe(true);
    } finally {
      await PowerSaveManager.exitPowerSave();
    }

    // D. 원거리 직업(elf, 사거리 5.8)이 직선 장판을 횡이동 이탈한 직후 예고(windup) 종료 전부터 즉시 교전을 재개하는지 검증
    const hElf = createEvasionHarness('elf');
    const savedProps = GameData.MAPS.ash_forest.props;
    GameData.MAPS.ash_forest.props = [];
    const randSpy = vi.spyOn(Math, 'random').mockImplementation(createSeededRng(20261222));
    try {
      const bossElf = createMonsterState(
        {
          ...GameData.MONSTERS.ember_tomb_lord,
          hp: 20000,
          maxHp: 20000,
          patterns: [
            {
              id: 'elf_sidestep_line',
              name: '원거리 관통창',
              shape: 'line',
              width: 1.6,
              length: 6.0,
              triggerRange: 5.5,
              windupSec: 1.4,
              cooldownSec: 10.0,
              fixedDamage: 280
            }
          ]
        },
        { x: 20.0, y: 20.0, homeX: 20.0, homeY: 20.0 },
        'boss_elf_line',
        { attackCd: 999 }
      );
      hElf.state.monsters.push(bossElf);
      hElf.player.x = 24.2;
      hElf.player.y = 20.0;
      hElf.state.actorState.autoHunt = true;
      hElf.state.actorState.targetMonster = bossElf;

      let firedDuringWindup = false;
      for (let tick = 1; tick <= 32; tick += 1) {
        hElf.loop.stepTick(0.05, 8000 + tick * 50, 8000 + tick * 50);
        if (
          bossElf.patternState.state === BOSS_PATTERN_STATES.TELEGRAPH &&
          hElf.state.projectiles.some((p) => p.fromPlayer)
        ) {
          firedDuringWindup = true;
        }
      }
      expect(firedDuringWindup).toBe(true);
      expect(bossElf.patternState.lastExecution).toMatchObject({
        hit: false,
        dodged: true,
        damage: 0
      });
    } finally {
      GameData.MAPS.ash_forest.props = savedProps;
      randSpy.mockRestore();
    }
  });

  it('3) 1순위 회피 경로가 구조물(prop) 또는 맵 외벽(bound)에 가로막혀 있어도 벽에 비비지 않고 반대쪽 측면/접선으로 우회 회피한 뒤 복귀해야 한다', () => {
    const randSpy = vi.spyOn(Math, 'random').mockImplementation(createSeededRng(20261221));
    const savedProps = GameData.MAPS.ash_forest.props;
    try {
      // 케이스 A: +X 직선 장판에서 플레이어가 +Y 측면(y=20.22)에 더 가깝지만 +Y 바로 옆을 거대 기둥들이 봉쇄한 상황 -> -Y 측면으로 결정론적 우회 탈출
      const hProp = createEvasionHarness('knight');
      GameData.MAPS.ash_forest.props = [
        { type: 'ruin_pillar', x: 21.0, y: 21.15, radius: 0.75 },
        { type: 'ruin_pillar', x: 22.0, y: 21.15, radius: 0.75 },
        { type: 'ruin_pillar', x: 23.0, y: 21.15, radius: 0.75 }
      ];
      const bossLine = createMonsterState(
        {
          ...GameData.MONSTERS.ember_tomb_lord,
          hp: 20000,
          maxHp: 20000,
          patterns: [
            {
              id: 'blocked_side_line',
              name: '협곡 관통창',
              shape: 'line',
              width: 1.8,
              length: 5.6,
              triggerRange: 5.0,
              windupSec: 1.15,
              cooldownSec: 10.0,
              fixedDamage: 320
            }
          ]
        },
        { x: 20.0, y: 20.0, homeX: 20.0, homeY: 20.0 },
        'boss_prop_block',
        { attackCd: 999 }
      );
      hProp.state.monsters.push(bossLine);
      hProp.player.x = 21.8;
      hProp.player.y = 20.22; // +Y 가장자리가 더 가깝지만 기둥 벽에 막혀 있음
      hProp.state.actorState.autoHunt = true;
      hProp.state.actorState.targetMonster = bossLine;

      const hpBeforeProp = hProp.player.hp;
      let propExec = null;
      let propExecY = hProp.player.y;
      for (let tick = 1; tick <= 55; tick += 1) {
        hProp.loop.stepTick(0.05, 2000 + tick * 50, 2000 + tick * 50);
        if (!propExec && bossLine.patternState.lastExecution) {
          propExec = { ...bossLine.patternState.lastExecution };
          propExecY = hProp.player.y;
        }
      }
      expect(propExec).toMatchObject({ hit: false, dodged: true, damage: 0 });
      expect(propExecY).toBeLessThan(19.05); // 막힌 +Y 대신 열린 -Y 측면으로 우회 완료
      expect(hProp.player.hp).toBe(hpBeforeProp);
      expect(bossLine.hp).toBeLessThan(20000); // 회피 후 교전 복귀 확인

      // 케이스 B: 맵 서쪽 외벽(x = 1.5) 바로 앞(x = 1.68)에서 보스(x = 3.0)가 원형 장판 시전 -> 외벽에 비비지 않고 접선/측면으로 탈출
      const hWall = createEvasionHarness('knight');
      GameData.MAPS.ash_forest.props = [];
      const bossWall = createMonsterState(
        {
          ...GameData.MONSTERS.ember_tomb_lord,
          hp: 20000,
          maxHp: 20000,
          patterns: [
            {
              id: 'wall_pin_circle',
              name: '외벽 붕괴진',
              shape: 'circle',
              anchor: 'self',
              radius: 2.4,
              triggerRange: 3.0,
              windupSec: 1.25,
              cooldownSec: 10.0,
              fixedDamage: 320
            }
          ]
        },
        { x: 3.0, y: 20.0, homeX: 3.0, homeY: 20.0 },
        'boss_wall_pin',
        { attackCd: 999 }
      );
      hWall.state.monsters.push(bossWall);
      hWall.player.x = 1.68;
      hWall.player.y = 20.0; // 외곽 방사 방향(-X)이 맵 경계(1.5)에 가로막힘
      hWall.state.actorState.autoHunt = true;
      hWall.state.actorState.targetMonster = bossWall;

      const hpBeforeWall = hWall.player.hp;
      let wallExec = null;
      for (let tick = 1; tick <= 60; tick += 1) {
        hWall.loop.stepTick(0.05, 5000 + tick * 50, 5000 + tick * 50);
        if (!wallExec && bossWall.patternState.lastExecution) {
          wallExec = { ...bossWall.patternState.lastExecution };
        }
      }
      expect(wallExec).toMatchObject({ hit: false, dodged: true, damage: 0 });
      expect(hWall.player.hp).toBe(hpBeforeWall);
      expect(bossWall.hp).toBeLessThan(20000);
    } finally {
      GameData.MAPS.ash_forest.props = savedProps;
      randSpy.mockRestore();
    }
  });

  it('4) Auto-Hunt OFF 수동 조작 상태에서는 보스 예고 장판이 깔려도 회피 AI가 개입하여 플레이어 좌표를 강제 이동시키지 않아야 한다', () => {
    const h = createEvasionHarness('knight');
    const { state, loop, player } = h;
    const boss = createMonsterState(
      {
        ...GameData.MONSTERS.ember_tomb_lord,
        hp: 20000,
        maxHp: 20000,
        patterns: [
          {
            id: 'manual_respect_circle',
            name: '수동 판정 파동',
            shape: 'circle',
            anchor: 'self',
            radius: 2.6,
            triggerRange: 3.0,
            windupSec: 0.5,
            cooldownSec: 8.0,
            fixedDamage: 120
          }
        ]
      },
      { x: 20.0, y: 20.0, homeX: 20.0, homeY: 20.0 },
      'boss_manual_off',
      { attackCd: 999 }
    );
    state.monsters.push(boss);

    player.x = 21.1;
    player.y = 20.0;
    state.actorState.autoHunt = false; // 수동 조작 모드
    state.actorState.targetMonster = boss; // 사거리(1.55) 내 수동 타겟 지정 상태

    const fixedX = player.x;
    const fixedY = player.y;
    const startHp = player.hp;

    // 1틱 진행 -> 보스 telegraph 시전 시작
    loop.stepTick(0.05, 1050, 1050);
    expect(state.activeTelegraphs).toHaveLength(1);
    expect(player.x).toBe(fixedX);
    expect(player.y).toBe(fixedY);

    // execute 발동 시점까지 추가 진행해도 수동 모드에서는 좌표가 단 1픽셀도 강제 이동되지 않고 그대로 피격됨
    for (let tick = 2; tick <= 12; tick += 1) {
      loop.stepTick(0.05, 1000 + tick * 50, 1000 + tick * 50);
      expect(player.x).toBe(fixedX);
      expect(player.y).toBe(fixedY);
    }

    expect(boss.patternState.lastExecution).toMatchObject({
      patternId: 'manual_respect_circle',
      hit: true,
      dodged: false,
      damage: 120
    });
    expect(player.hp).toBeLessThan(startHp);
  });
});


