// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { VALTRA_PALETTE_BY_KEY } from '../../src/ui/palette.js';
import {
  ALL_18_SKILL_IDS,
  ULTIMATE_SKILL_IDS,
  SKILL_VFX_PROFILES,
  BOSS_TELEGRAPH_THEMES,
  isUltimateSkillId,
  resolveSkillVfxProfile,
  resolveBossTelegraphTheme,
  drawBossTelegraphDarkFantasy,
  drawBossPatternBurstDarkFantasy,
  drawSkillGroundAndPillarEffect,
  drawMeteorFallDarkFantasy,
  drawSkillProjectileDarkFantasy,
  resolveActiveSkillBuffVisualList,
  drawActiveSkillBuffAuras
} from '../../src/gfx/skillAndBossVfx.js';
import { createCombatFxManager } from '../../src/gfx/combatFx.js';
import { SoundEngine } from '../../src/audio/soundEngine.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createRecordingCtx() {
  const ops = [];
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    save: vi.fn(() => ops.push('save')),
    restore: vi.fn(() => ops.push('restore')),
    translate: vi.fn(() => ops.push('translate')),
    rotate: vi.fn(() => ops.push('rotate')),
    beginPath: vi.fn(() => ops.push('beginPath')),
    closePath: vi.fn(() => ops.push('closePath')),
    moveTo: vi.fn(() => ops.push('moveTo')),
    lineTo: vi.fn(() => ops.push('lineTo')),
    quadraticCurveTo: vi.fn(() => ops.push('quadraticCurveTo')),
    ellipse: vi.fn(() => ops.push('ellipse')),
    arc: vi.fn(() => ops.push('arc')),
    fill: vi.fn(() => ops.push('fill')),
    stroke: vi.fn(() => ops.push('stroke')),
    fillRect: vi.fn(() => ops.push('fillRect')),
    createLinearGradient: vi.fn(() => ({
      addColorStop: vi.fn()
    }))
  };
  return { ctx, ops };
}

function createIsoHelpers() {
  const worldToScreen = (wx, wy) => ({
    sx: 640 + (wx - wy) * 42,
    sy: 360 + (wx + wy) * 21
  });
  const traceWorldPolygon = (ctx, pts) => {
    ctx.beginPath();
    pts.forEach((pt, idx) => {
      const scr = worldToScreen(pt.x, pt.y);
      if (idx === 0) ctx.moveTo(scr.sx, scr.sy);
      else ctx.lineTo(scr.sx, scr.sy);
    });
    ctx.closePath();
  };
  const buildLinePolygon = (ox, oy, ux, uy, halfW, reach) => {
    const px = -uy;
    const py = ux;
    return [
      { x: ox + px * halfW, y: oy + py * halfW },
      { x: ox + ux * reach + px * halfW, y: oy + uy * reach + py * halfW },
      { x: ox + ux * reach - px * halfW, y: oy + uy * reach - py * halfW },
      { x: ox - px * halfW, y: oy - py * halfW }
    ];
  };
  const buildConePolygon = (ox, oy, baseAng, halfRad, reach, segments = 12) => {
    const pts = [{ x: ox, y: oy }];
    for (let s = 0; s <= segments; s += 1) {
      const a = baseAng - halfRad + (2 * halfRad * s) / segments;
      pts.push({ x: ox + Math.cos(a) * reach, y: oy + Math.sin(a) * reach });
    }
    return pts;
  };
  return {
    worldToScreen,
    traceWorldPolygon,
    buildLinePolygon,
    buildConePolygon,
    tileW: 84,
    tileH: 42
  };
}

describe('[3순위] 궁극기·스킬 18종 & 6보스 예고 장판 다크 판타지 VFX 고도화 검증', () => {
  afterEach(() => {
    SoundEngine._resetForTest?.();
    vi.restoreAllMocks();
  });

  it('1) data/classes.json 4직업 18종 스킬 및 비전 각인서 궁극기 4종이 SKILL_VFX_PROFILES와 1:1 정합하고 VALTRA_PALETTE_32만 참조해야 한다', () => {
    const classesDoc = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/classes.json'), 'utf8')
    );
    const jsonSkillIds = [];
    const jsonTomeUltimates = [];

    for (const cls of classesDoc.classes) {
      for (const sk of cls.skillTree) {
        jsonSkillIds.push(sk.id);
        if (sk.unlockType === 'tome') {
          jsonTomeUltimates.push(sk.id);
        }
        const prof = resolveSkillVfxProfile(sk.id);
        expect(prof).not.toBeNull();
        expect(prof.classId).toBe(cls.id);
        expect(prof.isUltimate).toBe(sk.unlockType === 'tome');
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(prof.primaryKey);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(prof.secondaryKey);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(prof.coreKey);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(prof.accentKey);
      }
    }

    expect(jsonSkillIds).toHaveLength(18);
    expect(ALL_18_SKILL_IDS).toHaveLength(18);
    expect(new Set(ALL_18_SKILL_IDS)).toEqual(new Set(jsonSkillIds));
    expect(ULTIMATE_SKILL_IDS).toEqual([
      'ironwall_roar',
      'spirit_pierce_arrow',
      'holy_light_judgment',
      'abyss_fang'
    ]);
    expect(new Set(jsonTomeUltimates)).toEqual(new Set(ULTIMATE_SKILL_IDS));
    for (const ultId of ULTIMATE_SKILL_IDS) {
      expect(isUltimateSkillId(ultId)).toBe(true);
    }
  });

  it('2) data/monsters.json 6종 보스의 12개 특수 패턴이 모두 전용 다크 판타지 테마(VALTRA_PALETTE_32)로 매핑되어야 한다', () => {
    const monstersDoc = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/monsters.json'), 'utf8')
    );
    const bosses = monstersDoc.monsters.filter((m) => m.isBoss);
    expect(bosses).toHaveLength(6);

    const expectedBossThemeById = {
      ember_tomb_lord: 'ember_crypt',
      ossuary_warden_morga: 'ossuary_bone',
      abyss_lord_valkar: 'abyssal_void',
      sanctuary_relic_warden: 'sanctuary_archon',
      black_scale_overlord: 'draconic_flame',
      ashen_archwyrm_velkor: 'archwyrm_volcanic'
    };

    let totalPatterns = 0;
    for (const boss of bosses) {
      const expectedThemeId = expectedBossThemeById[boss.id];
      expect(expectedThemeId).toBeDefined();
      for (const pat of boss.patterns || []) {
        totalPatterns += 1;
        const theme = resolveBossTelegraphTheme({ patternId: pat.id, fxStyle: pat.fxStyle, width: pat.width });
        expect(theme.themeId).toBe(expectedThemeId);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(theme.fillKey);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(theme.chargeKey);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(theme.borderKey);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(theme.imminentKey);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(theme.runeKey);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(theme.crackKey);
        expect(VALTRA_PALETTE_BY_KEY).toHaveProperty(theme.coreKey);
      }
    }
    expect(totalPatterns).toBe(12);
    expect(Object.keys(BOSS_TELEGRAPH_THEMES).length).toBeGreaterThanOrEqual(7);
  });

  it('3) 보스 예고 장판(circle/line/cone·3분화구) 및 폭발 연출이 정확히 드로우되고 OLED 절전(powerSave) 시 드로우 0건으로 생략되어야 한다', () => {
    const helpers = createIsoHelpers();
    const { ctx, ops } = createRecordingCtx();

    // 벨코르 3분화구 연쇄 화산 폭발 예고 (progress = 0.90 -> imminent = true)
    const velkorCircleRes = drawBossTelegraphDarkFantasy(
      ctx,
      {
        patternId: 'velkor_volcanic_eruption',
        shape: 'circle',
        x: 20,
        y: 20,
        radius: 2.35,
        progress: 0.9,
        fxStyle: 'volcanic_eruption',
        zones: [
          { x: 20, y: 20, radius: 2.35 },
          { x: 22.8, y: 21.1, radius: 2.15 },
          { x: 17.6, y: 21.4, radius: 2.15 }
        ]
      },
      helpers,
      { worldTime: 1.5, powerSave: false }
    );
    expect(velkorCircleRes).toEqual({
      drawn: true,
      themeId: 'archwyrm_volcanic',
      imminent: true
    });
    expect(ops).toContain('ellipse');
    expect(ops).toContain('lineTo');
    expect(ops).toContain('fillRect');

    // 직선 브레스(line) 및 부채꼴(cone) 예고 및 발동 폭발(burst)
    ops.length = 0;
    const breathTgRes = drawBossTelegraphDarkFantasy(
      ctx,
      {
        patternId: 'kargon_flame_breath',
        shape: 'line',
        x: 15,
        y: 15,
        dirX: 1,
        dirY: 0,
        width: 2.2,
        length: 6.6,
        progress: 0.65,
        fxStyle: 'flame_breath'
      },
      helpers,
      { worldTime: 2.1, powerSave: false }
    );
    expect(breathTgRes.drawn).toBe(true);
    expect(breathTgRes.themeId).toBe('draconic_flame');

    const burstRes = drawBossPatternBurstDarkFantasy(
      ctx,
      {
        patternId: 'valkar_abyssal_nova',
        shape: 'circle',
        x: 18,
        y: 18,
        radius: 3.0,
        life: 0.3,
        maxLife: 0.44
      },
      helpers,
      { worldTime: 2.4, powerSave: false }
    );
    expect(burstRes).toEqual({ drawn: true, themeId: 'abyssal_void' });

    const coneBurstRes = drawBossPatternBurstDarkFantasy(
      ctx,
      {
        shape: 'cone',
        x: 18,
        y: 18,
        dirX: 1,
        dirY: 0,
        angleRad: 0,
        radius: 4.0,
        angleDeg: 75,
        life: 0.25,
        maxLife: 0.44
      },
      helpers,
      { worldTime: 2.4, powerSave: false }
    );
    expect(coneBurstRes.drawn).toBe(true);

    // powerSave 활성 시 드로우 연산 0건 보장
    ops.length = 0;
    const psTg = drawBossTelegraphDarkFantasy(
      ctx,
      { patternId: 'archon_sanctuary_pulse', shape: 'circle', x: 19, y: 19, radius: 3.1, progress: 0.5 },
      helpers,
      { powerSave: true }
    );
    const psBurst = drawBossPatternBurstDarkFantasy(
      ctx,
      { patternId: 'archon_relic_lance', shape: 'line', x: 19, y: 19, width: 2, length: 6.2, life: 0.2, maxLife: 0.4 },
      helpers,
      { powerSave: true }
    );
    expect(psTg.skippedByPowerSave).toBe(true);
    expect(psBurst.skippedByPowerSave).toBe(true);
    expect(ops).toHaveLength(0);
  });

  it('4) 궁극기 4종·전 직업 스킬 지상/기둥 VFX, 투사체 5종, 지속 스킬 버프 6종 오라가 정상 렌더링되고 절전 모드를 준수해야 한다', () => {
    const { worldToScreen } = createIsoHelpers();
    const { ctx, ops } = createRecordingCtx();

    for (const skillId of ALL_18_SKILL_IDS) {
      ops.length = 0;
      const res = drawSkillGroundAndPillarEffect(
        ctx,
        {
          type: 'skill_vfx',
          skillId,
          fromX: 10,
          fromY: 10,
          x: 12,
          y: 11,
          radius: 2.4,
          life: 0.35,
          maxLife: 0.7
        },
        worldToScreen,
        { tileW: 84, powerSave: false }
      );
      expect(res.drawn).toBe(true);
      expect(res.isUltimate).toBe(isUltimateSkillId(skillId));
      expect(ops.length).toBeGreaterThan(0);
    }

    // 유성 낙하 소환진 + 다층 운석 강하
    ops.length = 0;
    expect(
      drawMeteorFallDarkFantasy(
        ctx,
        { type: 'meteor_fall', x: 15, y: 15, radius: 2.85, life: 0.18, maxLife: 0.35 },
        worldToScreen,
        { tileW: 84, powerSave: false }
      )
    ).toBe(true);
    expect(ops).toContain('arc');

    // 투사체 고밀도 렌더링
    for (const kind of ['spirit_pierce_arrow', 'triple_arrow', 'bind_arrow', 'arrow', 'mana_bolt']) {
      ops.length = 0;
      const drawn = drawSkillProjectileDarkFantasy(ctx, { kind }, 320, 240, 420, 210, {
        worldTime: 1.2,
        powerSave: false
      });
      expect(drawn).toBe(true);
      expect(ops.length).toBeGreaterThan(0);
    }

    // 지속 스킬 버프 6종 오라 동시 활성 및 절전 스킵
    const allBuffs = {
      ironwallRoarRemainSec: 6,
      counterStanceRemainSec: 5,
      galeBowRemainSec: 8,
      manaShieldRemainSec: 7,
      shadowEvasionRemainSec: 4,
      abyssFangRemainSec: 6
    };
    expect(resolveActiveSkillBuffVisualList(allBuffs)).toEqual([
      'ironwall_roar',
      'counter_stance',
      'gale_bow',
      'mana_shield',
      'shadow_evasion',
      'abyss_fang'
    ]);

    ops.length = 0;
    const auraRes = drawActiveSkillBuffAuras(ctx, allBuffs, 640, 360, {
      worldTime: 3.2,
      powerSave: false
    });
    expect(auraRes.drawnCount).toBe(6);
    expect(ops.length).toBeGreaterThan(10);

    ops.length = 0;
    const psAura = drawActiveSkillBuffAuras(ctx, allBuffs, 640, 360, { powerSave: true });
    expect(psAura.skippedByPowerSave).toBe(true);
    expect(ops).toHaveLength(0);
  });

  it('5) combatFx 매니저의 skill_vfx 타격 시퀀스 연동 및 SoundEngine.playUltimateSkill 4종 헤드리스 안전성을 보장해야 한다', () => {
    const fx = createCombatFxManager();
    fx.setAoiOrigin({ x: 10, y: 10 }, 12);

    const state = {
      worldTime: 1.0,
      powerSaveActive: false,
      player: { mapId: 'black_scale_canyon', classId: 'wizard', x: 10, y: 10 },
      groundEffects: [
        { type: 'skill_vfx', skillId: 'holy_light_judgment', x: 12, y: 11, life: 0.7, maxLife: 0.76 },
        { type: 'skill_vfx', skillId: 'abyss_fang', x: 10, y: 10, life: 0.6, maxLife: 0.7 },
        { type: 'skill_vfx', skillId: 'spirit_pierce_arrow', x: 13, y: 11, life: 0.4, maxLife: 0.48 }
      ]
    };
    fx.syncFromGameState(state);
    const activeTypes = fx.getActiveHitEffects().map((e) => e.type);
    expect(activeTypes).toEqual(['skill', 'crit', 'pierce']);

    // Node 헤드리스 환경(Web Audio 미존재)에서 궁극기 4종 효과음 호출 시 예외 없이 안전 반환
    for (const ultId of ULTIMATE_SKILL_IDS) {
      expect(() => SoundEngine.playUltimateSkill(ultId)).not.toThrow();
    }
  });
});
