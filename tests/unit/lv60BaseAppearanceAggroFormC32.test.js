import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';

import {
  BASE_APPEARANCE_AGGRO_FORM_ID,
  PREFERRED_FORM_AUTO_HIGHEST,
  TACTICAL_FORMS_BY_ID,
  applyTacticalFormTelegraphReduction,
  buildActiveTempoBuffsPayload,
  computeTempoModifiers,
  isBaseAppearanceTacticalForm,
  normalizeActiveTempoBuffs,
  resolveTacticalForm,
  resolveVisualTacticalFormId,
  shouldMonsterIgnoreAggro
} from '../../src/core/tacticalForms.js';
import { evaluateAutoTempoBuffs } from '../../src/core/autoPolicy.js';
import { GameData } from '../../src/data/gameData.js';
import {
  MONSTER_STATES,
  createMonsterState,
  updateMonsterAI
} from '../../src/ai/monsterAI.js';
import { selectAuthoritativeAggroTarget } from '../../src/net/openFieldCombat.js';
import { resolveWeaponBladeAuraSpec } from '../../src/gfx/lootAndAuraFx.js';
import { buildAutoPolicyPanelHtml } from '../../src/ui/autoPolicyPanel.js';
import { drawTacticalFormPortraitSmart } from '../../src/ui/tacticalFormPanel.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[Phase C32] Lv.60 본연의 영웅 각성 (기본 캐릭터 외형 유지 · 집행관 화신 동일 능력치 · 몬스터 선공 허용)', () => {
  it('1) Lv.60 발트라 집행관 화신과 전투 능력치(공속 +32% · 이속 +14% · 치명타 +4%p · 장판 감쇄 -5%)가 100% 동일해야 한다', () => {
    const archon = TACTICAL_FORMS_BY_ID.form_valtra_archon;
    const awakening = TACTICAL_FORMS_BY_ID[BASE_APPEARANCE_AGGRO_FORM_ID];

    expect(awakening).toBeTruthy();
    expect(awakening.unlockLevel).toBe(60);
    expect(awakening.atkSpeedBonus).toBe(archon.atkSpeedBonus);
    expect(awakening.moveSpeedBonus).toBe(archon.moveSpeedBonus);
    expect(awakening.evasionBonus).toBe(archon.evasionBonus);
    expect(awakening.critBonus).toBe(archon.critBonus);
    expect(awakening.bossTelegraphReduction).toBe(archon.bossTelegraphReduction);
    expect(awakening.preservesBaseAppearance).toBe(true);
    expect(awakening.allowMonsterAggro).toBe(true);
    expect(awakening.nonAggroMaxLevel).toBe(0);

    for (const classId of ['knight', 'wizard', 'elf', 'dark']) {
      const archonTempo = computeTempoModifiers({
        classId,
        level: 60,
        stage1Active: true,
        activeFormId: 'form_valtra_archon',
        formActive: true
      });
      const awakeningTempo = computeTempoModifiers({
        classId,
        level: 60,
        stage1Active: true,
        activeFormId: BASE_APPEARANCE_AGGRO_FORM_ID,
        formActive: true
      });

      expect(awakeningTempo.speedMultiplier).toBe(archonTempo.speedMultiplier);
      expect(awakeningTempo.moveSpeedMultiplier).toBe(archonTempo.moveSpeedMultiplier);
      expect(awakeningTempo.critBonus).toBe(archonTempo.critBonus);
      expect(awakeningTempo.evasionBonus).toBe(archonTempo.evasionBonus);
      expect(awakeningTempo.bossTelegraphReduction).toBe(archonTempo.bossTelegraphReduction);
      expect(awakeningTempo.nonAggroMaxLevel).toBe(0);
    }

    expect(applyTacticalFormTelegraphReduction(1000, BASE_APPEARANCE_AGGRO_FORM_ID)).toBe(
      applyTacticalFormTelegraphReduction(1000, 'form_valtra_archon')
    );

    // 실제 캐릭터 파생 스탯(calcPlayerStats) 동등성 검증
    const knightArchon = GameData.createNewCharacter('기사화신', 'knight');
    knightArchon.level = 60;
    knightArchon.buffs.tacticalFormId = 'form_valtra_archon';
    knightArchon.buffs.tacticalFormRemainSec = 600;

    const knightBaseForm = GameData.createNewCharacter('기사본연', 'knight');
    knightBaseForm.level = 60;
    knightBaseForm.buffs.tacticalFormId = BASE_APPEARANCE_AGGRO_FORM_ID;
    knightBaseForm.buffs.tacticalFormRemainSec = 600;

    const sArchon = GameData.calcPlayerStats(knightArchon);
    const sBaseForm = GameData.calcPlayerStats(knightBaseForm);
    expect(sBaseForm.atk).toBe(sArchon.atk);
    expect(sBaseForm.def).toBe(sArchon.def);
    expect(sBaseForm.crit).toBeCloseTo(sArchon.crit, 6);
    expect(sBaseForm.evasionBonus).toBeCloseTo(sArchon.evasionBonus, 6);
    expect(sBaseForm.atkSpeedMult).toBeCloseTo(sArchon.atkSpeedMult, 6);
    expect(sBaseForm.moveSpeedMult).toBeCloseTo(sArchon.moveSpeedMult, 6);
    expect(sBaseForm.attackInterval).toBeCloseTo(sArchon.attackInterval, 6);
    expect(sBaseForm.bossTelegraphReduction).toBeCloseTo(sArchon.bossTelegraphReduction, 6);
  });

  it('2) 기사 반격 사냥·법사 몰이 광역 사냥을 위해 솔로 및 오픈필드 일반 몬스터(Lv.1~60)가 정상 선공해야 한다', () => {
    for (const mobLv of [1, 15, 36, 53, 57, 58, 60]) {
      // 집행관 화신은 Lv.58 이하 일반 몬스터 비선공
      expect(
        shouldMonsterIgnoreAggro({
          monster: { level: mobLv, aggro: true, isBoss: false },
          playerLevel: 60,
          activeFormId: 'form_valtra_archon',
          mapWarZone: false,
          isProvoked: false
        })
      ).toBe(mobLv <= 58);

      // 본연의 영웅 각성은 전 레벨 일반 몬스터 선공 허용(ignoreAggro === false)
      expect(
        shouldMonsterIgnoreAggro({
          monster: { level: mobLv, aggro: true, isBoss: false },
          playerLevel: 60,
          activeFormId: BASE_APPEARANCE_AGGRO_FORM_ID,
          mapWarZone: false,
          isProvoked: false
        })
      ).toBe(false);
    }

    // 실제 monsterAI: Lv.53 협곡 창기병이 집행관 화신은 무시하지만, 본연의 영웅 각성 기사/법사에게는 즉시 선공(CHASE) 진입
    const mobTpl = {
      id: 'canyon_ossified_lancer',
      name: '협곡 골각 창기병',
      level: 53,
      hp: 1200,
      aggro: true,
      aggroRange: 6.5,
      leashRange: 14,
      isBoss: false,
      speed: 2.3,
      attackRange: 1.4
    };
    const mobVsArchon = createMonsterState(mobTpl, { x: 20, y: 20 });
    const mobVsAwakening = createMonsterState(mobTpl, { x: 20, y: 20 });
    const targetHero = { id: 'wiz_60', x: 22, y: 20, hp: 900, level: 60 };

    const resArchon = updateMonsterAI(
      mobVsArchon,
      { target: targetHero, targetLevel: 60, targetFormId: 'form_valtra_archon', mapWarZone: false },
      0.1
    );
    expect(resArchon.state).not.toBe(MONSTER_STATES.CHASE);

    const resAwakening = updateMonsterAI(
      mobVsAwakening,
      {
        target: targetHero,
        targetLevel: 60,
        targetFormId: BASE_APPEARANCE_AGGRO_FORM_ID,
        mapWarZone: false
      },
      0.1
    );
    expect([MONSTER_STATES.CHASE, MONSTER_STATES.ATTACK]).toContain(resAwakening.state);

    // 오픈필드 다인 어그로 타깃 선정: 집행관 화신(비선공) 옆의 본연의 영웅 각성 캐릭터에게 몬스터가 선공 타깃을 잡음
    const sharedMob = { x: 15, y: 15, level: 55, isBoss: false, provoked: false };
    const picked = selectAuthoritativeAggroTarget(
      sharedMob,
      [
        {
          actorId: 'archon_peer',
          x: 15.5,
          y: 15,
          hp: 900,
          level: 60,
          formId: 'form_valtra_archon',
          inSafe: false,
          isRemote: true,
          entity: { x: 15.5, y: 15, hp: 900, level: 60 }
        },
        {
          actorId: 'awakened_knight',
          x: 17,
          y: 15,
          hp: 1200,
          level: 60,
          formId: BASE_APPEARANCE_AGGRO_FORM_ID,
          inSafe: false,
          isRemote: false,
          entity: { x: 17, y: 15, hp: 1200, level: 60 }
        }
      ],
      { mapWarZone: false }
    );
    expect(picked.actorId).toBe('awakened_knight');
    expect(picked.inSafe).toBe(false);
  });

  it('3) 외형 오버라이드 억제(기본 캐릭터 외형 유지), 검기 오라 기본 체급 정렬, 선호 형상·오토 재변신·DB 직렬화 및 C32 SQL 정합성을 검증한다', () => {
    expect(isBaseAppearanceTacticalForm(BASE_APPEARANCE_AGGRO_FORM_ID)).toBe(true);
    expect(isBaseAppearanceTacticalForm('form_valtra_archon')).toBe(false);
    expect(resolveVisualTacticalFormId(BASE_APPEARANCE_AGGRO_FORM_ID)).toBeNull();
    expect(resolveVisualTacticalFormId('form_valtra_archon')).toBe('form_valtra_archon');

    // 무기 검기 오라는 기본 캐릭터 체급(1.0x)과 일치해야 함
    const baseBlade = resolveWeaponBladeAuraSpec({ weaponEnchant: 10, classId: 'knight', tacticalFormId: null });
    const awakenedBlade = resolveWeaponBladeAuraSpec({
      weaponEnchant: 10,
      classId: 'knight',
      tacticalFormId: BASE_APPEARANCE_AGGRO_FORM_ID
    });
    const morphedBlade = resolveWeaponBladeAuraSpec({
      weaponEnchant: 10,
      classId: 'knight',
      tacticalFormId: 'form_valtra_archon'
    });
    expect(awakenedBlade.bladeLengthPx).toBe(baseBlade.bladeLengthPx);
    expect(morphedBlade.bladeLengthPx).toBeGreaterThan(awakenedBlade.bladeLengthPx);

    // Lv.59 이하에서는 선호 지정되어 있어도 달성 레벨 최상위 형상(심연 사신기사)으로 안전 폴백, Lv.60 달성 즉시 본연의 영웅 각성 발동
    expect(resolveTacticalForm(59, BASE_APPEARANCE_AGGRO_FORM_ID).id).toBe('form_abyss_reaper');
    expect(resolveTacticalForm(60, BASE_APPEARANCE_AGGRO_FORM_ID).id).toBe(BASE_APPEARANCE_AGGRO_FORM_ID);
    expect(resolveTacticalForm(60, PREFERRED_FORM_AUTO_HIGHEST).id).toBe('form_valtra_archon');

    const autoEval = evaluateAutoTempoBuffs({
      settings: {
        autoTacticalForm: true,
        preferredFormId: BASE_APPEARANCE_AGGRO_FORM_ID
      },
      classId: 'wizard',
      level: 60,
      hp: 800,
      inSafeZone: false,
      buffs: { tacticalFormRemainSec: 0 },
      stock: { form_imprint_scroll: 2 }
    });
    expect(autoEval.tacticalForm.shouldConsume).toBe(true);
    expect(autoEval.tacticalForm.targetFormId).toBe(BASE_APPEARANCE_AGGRO_FORM_ID);

    // active_tempo_buffs 직렬화·복원 및 오토 정책 드롭다운·초상화 렌더링 검증
    const nowMs = 1_710_000_000_000;
    const payload = buildActiveTempoBuffsPayload(
      {
        classId: 'wizard',
        autoSettings: { preferredFormId: BASE_APPEARANCE_AGGRO_FORM_ID },
        buffs: {
          tacticalFormId: BASE_APPEARANCE_AGGRO_FORM_ID,
          tacticalFormRemainSec: 540
        }
      },
      nowMs
    );
    expect(payload.activeFormId).toBe(BASE_APPEARANCE_AGGRO_FORM_ID);
    expect(payload.preferredFormId).toBe(BASE_APPEARANCE_AGGRO_FORM_ID);
    const norm = normalizeActiveTempoBuffs(payload, { classId: 'wizard', nowMs: nowMs + 40_000 });
    expect(norm.activeFormId).toBe(BASE_APPEARANCE_AGGRO_FORM_ID);
    expect(norm.preferredFormId).toBe(BASE_APPEARANCE_AGGRO_FORM_ID);
    expect(norm.formRemainSec).toBe(500);

    const autoHtml = buildAutoPolicyPanelHtml({ preferredFormId: BASE_APPEARANCE_AGGRO_FORM_ID });
    expect(autoHtml).toContain(`value="${BASE_APPEARANCE_AGGRO_FORM_ID}" selected`);
    expect(autoHtml).toContain('기본 외형 · 선공 허용');

    const mockCanvas = {
      width: 72,
      height: 72,
      getContext: () => ({
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        strokeRect: vi.fn(),
        createLinearGradient: () => ({ addColorStop: vi.fn() })
      })
    };
    expect(
      drawTacticalFormPortraitSmart(mockCanvas, BASE_APPEARANCE_AGGRO_FORM_ID, { classId: 'knight' })
    ).toBe(true);

    // C32 SQL 마이그레이션에 form_heroic_awakening 화이트리스트 반영 확인
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20270102030000_phase_c32_lv60_base_appearance_aggro_form.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sqlSrc = fs.readFileSync(sqlPath, 'utf8');
    expect(sqlSrc).toContain("when 'form_heroic_awakening' then 60");
    expect(sqlSrc).toContain("'form_heroic_awakening'");
    expect(sqlSrc).toMatch(/notify pgrst,\s*'reload schema'/i);
  });
});
