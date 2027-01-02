/* ==========================================================================
   equipSets.js - [Phase C48] 4직업 전용 5부위(투구·갑옷·망토·장갑·부츠) 전설 세트 효과 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node·시뮬레이터 공용 순수 ESM)
   - 무기·보조·장신구(반지1·2, 목걸이)를 제외한 순수 방어구 5부위 착용 개수 집계:
     * 2세트: 직업별 기초 생존·화력·자원 순환 보너스
     * 4세트: 직업 고유 메커니즘(반격/충격파 · 공속/관통 스킬 · 마력 보호막/광역 스킬 · 이중타격/치명피해) 핵심 증폭
       -> 5부위 중 4부위만 착용해도 핵심 4세트 효과가 완성되어 코어 단품 1부위 혼합 빌드 허용
     * 5세트: 명예 완성 스탯 + 직업 전용 발밑 세트 오라(VFX) & 전설 세트 아틀라스 외형 확정 발현
   - 서버 calc_character_combat_stats(uuid)와 고정 스탯(ATK / DEF / MaxHP) 1:1 정수 일치
   ========================================================================== */

import { isEquipIdentified } from './equipIdentify.js';

export const SET_ARMOR_SLOTS = Object.freeze(['helm', 'armor', 'cloak', 'gloves', 'boots']);

export const SET_TIER_THRESHOLDS = Object.freeze([2, 4, 5]);

export const EQUIP_SETS = Object.freeze([
  Object.freeze({
    id: 'set_knight_citadel',
    name: '발트라 성채수호자 세트',
    shortName: '성채수호자',
    classId: 'knight',
    className: '철갑기사',
    auraId: 'aura_set_knight_citadel',
    auraColor: '#ffd166',
    auraSecondaryColor: '#e85d04',
    pieces: Object.freeze({
      helm: 'set_knight_citadel_helm',
      armor: 'set_knight_citadel_armor',
      cloak: 'set_knight_citadel_cloak',
      gloves: 'set_knight_citadel_gloves',
      boots: 'set_knight_citadel_boots'
    }),
    bonuses: Object.freeze([
      Object.freeze({
        requiredPieces: 2,
        label: '2세트',
        def: 18,
        bonusHp: 240,
        summary: '방어력 +18 · 최대 HP +240'
      }),
      Object.freeze({
        requiredPieces: 4,
        label: '4세트',
        bossDamageReduction: 0.07,
        bossTelegraphReduction: 0.07,
        counterDamageBonus: 0.25,
        shockStunSplashBonus: 0.20,
        summary: '보스 피해 -7% · 보스 예고 장판 -7% · 반격 태세 반격 피해 +25% · 충격 스턴 충격파 +20%'
      }),
      Object.freeze({
        requiredPieces: 5,
        label: '5세트',
        atk: 10,
        def: 8,
        auraId: 'aura_set_knight_citadel',
        summary: '공격력 +10 · 방어력 +8 · [황금 성채 문장] 전용 발밑 오라 발현'
      })
    ])
  }),
  Object.freeze({
    id: 'set_elf_windstalker',
    name: '신록의 바람추적자 세트',
    shortName: '바람추적자',
    classId: 'elf',
    className: '숲의 엘프',
    auraId: 'aura_set_elf_windstalker',
    auraColor: '#4ade80',
    auraSecondaryColor: '#facc15',
    pieces: Object.freeze({
      helm: 'set_elf_windstalker_helm',
      armor: 'set_elf_windstalker_armor',
      cloak: 'set_elf_windstalker_cloak',
      gloves: 'set_elf_windstalker_gloves',
      boots: 'set_elf_windstalker_boots'
    }),
    bonuses: Object.freeze([
      Object.freeze({
        requiredPieces: 2,
        label: '2세트',
        atk: 12,
        hitBonus: 0.03,
        moveSpeedBonus: 0.04,
        summary: '공격력 +12 · 명중 +3% · 이동속도 +4%'
      }),
      Object.freeze({
        requiredPieces: 4,
        label: '4세트',
        atkSpeedBonus: 0.08,
        doubleHitBonus: 0.05,
        skillDamageBonus: 0.15,
        summary: '공격속도 +8% · 더블히트 확률 +5% · 삼연사·정령의 관통살 등 스킬 피해 +15%'
      }),
      Object.freeze({
        requiredPieces: 5,
        label: '5세트',
        critBonus: 0.04,
        bonusHp: 120,
        auraId: 'aura_set_elf_windstalker',
        summary: '치명타 확률 +4% · 최대 HP +120 · [비취 질풍 정령] 전용 발밑 오라 발현'
      })
    ])
  }),
  Object.freeze({
    id: 'set_wizard_nebula',
    name: '심연의 성운현자 세트',
    shortName: '성운현자',
    classId: 'wizard',
    className: '흑마법사',
    auraId: 'aura_set_wizard_nebula',
    auraColor: '#c084fc',
    auraSecondaryColor: '#38bdf8',
    pieces: Object.freeze({
      helm: 'set_wizard_nebula_helm',
      armor: 'set_wizard_nebula_armor',
      cloak: 'set_wizard_nebula_cloak',
      gloves: 'set_wizard_nebula_gloves',
      boots: 'set_wizard_nebula_boots'
    }),
    bonuses: Object.freeze([
      Object.freeze({
        requiredPieces: 2,
        label: '2세트',
        atk: 13,
        bonusMp: 180,
        mpRegenBonus: 1.8,
        summary: '공격력 +13 · 최대 MP +180 · 초당 MP 자연회복 +1.8'
      }),
      Object.freeze({
        requiredPieces: 4,
        label: '4세트',
        manaShieldExtraReduction: 0.07,
        skillDamageBonus: 0.15,
        summary: '마력 보호막 피해 감면율 +7%p 추가 강화 · 유성 낙하·성광 심판 등 스킬 피해 +15%'
      }),
      Object.freeze({
        requiredPieces: 5,
        label: '5세트',
        bossTelegraphReduction: 0.05,
        bonusHp: 140,
        auraId: 'aura_set_wizard_nebula',
        summary: '보스 예고 장판 -5% · 최대 HP +140 · [자수정 비전 마법진] 전용 발밑 오라 발현'
      })
    ])
  }),
  Object.freeze({
    id: 'set_dark_phantom',
    name: '칠흑의 환영집행자 세트',
    shortName: '환영집행자',
    classId: 'dark',
    className: '그림자 암살자',
    auraId: 'aura_set_dark_phantom',
    auraColor: '#f43f5e',
    auraSecondaryColor: '#94a3b8',
    pieces: Object.freeze({
      helm: 'set_dark_phantom_helm',
      armor: 'set_dark_phantom_armor',
      cloak: 'set_dark_phantom_cloak',
      gloves: 'set_dark_phantom_gloves',
      boots: 'set_dark_phantom_boots'
    }),
    bonuses: Object.freeze([
      Object.freeze({
        requiredPieces: 2,
        label: '2세트',
        atk: 13,
        critBonus: 0.05,
        lifeOnHit: 4,
        summary: '공격력 +13 · 치명타 확률 +5% · 적중 시 생명력 흡수 +4'
      }),
      Object.freeze({
        requiredPieces: 4,
        label: '4세트',
        doubleHitBonus: 0.08,
        atkSpeedBonus: 0.06,
        critDamageBonus: 0.18,
        summary: '더블히트 확률 +8% · 공격속도 +6% · 그림자 습격·심연의 송곳니 치명타 피해 +18%'
      }),
      Object.freeze({
        requiredPieces: 5,
        label: '5세트',
        atk: 9,
        evasionBonus: 0.04,
        auraId: 'aura_set_dark_phantom',
        summary: '공격력 +9 · 회피율 +4% · [칠흑 잔영 안개] 전용 발밑 오라 발현'
      })
    ])
  })
]);

export const EQUIP_SETS_BY_ID = Object.freeze(
  Object.fromEntries(EQUIP_SETS.map((s) => [s.id, s]))
);

export const ITEM_ID_TO_SET_ID = Object.freeze(
  Object.fromEntries(
    EQUIP_SETS.flatMap((s) => Object.values(s.pieces).map((itemId) => [itemId, s.id]))
  )
);

export const CLASS_TO_SIGNATURE_SET_ID = Object.freeze(
  Object.fromEntries(EQUIP_SETS.map((s) => [s.classId, s.id]))
);

export function resolveItemSetId(itemOrId, equipTemplates = null) {
  if (!itemOrId) return null;
  if (typeof itemOrId === 'string') {
    const clean = itemOrId.trim();
    if (ITEM_ID_TO_SET_ID[clean]) return ITEM_ID_TO_SET_ID[clean];
    const tpl = equipTemplates?.[clean];
    return tpl?.setId && EQUIP_SETS_BY_ID[tpl.setId] ? tpl.setId : null;
  }
  if (typeof itemOrId === 'object') {
    if (typeof itemOrId.setId === 'string' && EQUIP_SETS_BY_ID[itemOrId.setId]) {
      return itemOrId.setId;
    }
    const tplId = String(
      itemOrId.templateId || itemOrId.itemId || itemOrId.item_id || itemOrId.id || ''
    ).trim();
    if (tplId && ITEM_ID_TO_SET_ID[tplId]) return ITEM_ID_TO_SET_ID[tplId];
    const tpl = tplId ? equipTemplates?.[tplId] : null;
    if (tpl?.setId && EQUIP_SETS_BY_ID[tpl.setId]) return tpl.setId;
  }
  return null;
}

export function getItemSetDefinition(itemOrId, equipTemplates = null) {
  const setId = resolveItemSetId(itemOrId, equipTemplates);
  return setId ? EQUIP_SETS_BY_ID[setId] || null : null;
}

export function createZeroSetModifiers() {
  return {
    active: false,
    primarySetId: null,
    primarySetName: null,
    primarySetShortName: null,
    primarySetPieceCount: 0,
    maxEquippedSetPieces: 0,
    hasFourPieceVisualUpgrade: false,
    activeAuraId: null,
    activeAuraColor: null,
    activeAuraSecondaryColor: null,
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    critDamageBonus: 0,
    hitBonus: 0,
    doubleHitBonus: 0,
    atkSpeedBonus: 0,
    moveSpeedBonus: 0,
    evasionBonus: 0,
    mpRegenBonus: 0,
    lifeOnHit: 0,
    skillDamageBonus: 0,
    bossDamageReduction: 0,
    bossTelegraphReduction: 0,
    counterDamageBonus: 0,
    shockStunSplashBonus: 0,
    manaShieldExtraReduction: 0,
    activeSets: []
  };
}

/**
 * 현재 착용 장비(player.equipment)에서 5부위(helm/armor/cloak/gloves/boots) 세트 효과를 합산한다.
 * - 미감정(identified === false) 상태의 장비는 감정 완료 전까지 세트 카운트에서 제외한다.
 * - 동일 아이템 ID 중복 카운트를 방지하며 정확히 SET_ARMOR_SLOTS 5부위만 인정한다.
 */
export function computeEquippedSetModifiers(equipment = null, equipTemplates = null) {
  const out = createZeroSetModifiers();
  if (!equipment || typeof equipment !== 'object') return out;

  const equippedBySet = new Map(); // setId -> { slots: Set<string>, itemIds: Set<string> }

  for (const slot of SET_ARMOR_SLOTS) {
    const inst = equipment[slot];
    if (!inst || !isEquipIdentified(inst)) continue;
    const setId = resolveItemSetId(inst, equipTemplates);
    if (!setId) continue;
    const setDef = EQUIP_SETS_BY_ID[setId];
    if (!setDef) continue;
    const expectedPieceId = setDef.pieces[slot];
    const actualTplId = String(
      inst.templateId || inst.itemId || inst.item_id || inst.id || ''
    ).trim();
    if (expectedPieceId && actualTplId && expectedPieceId !== actualTplId) continue;

    if (!equippedBySet.has(setId)) {
      equippedBySet.set(setId, { slots: new Set(), itemIds: new Set() });
    }
    const bucket = equippedBySet.get(setId);
    bucket.slots.add(slot);
    if (actualTplId) bucket.itemIds.add(actualTplId);
  }

  if (equippedBySet.size === 0) return out;

  const activeSets = [];
  for (const [setId, bucket] of equippedBySet.entries()) {
    const setDef = EQUIP_SETS_BY_ID[setId];
    if (!setDef) continue;
    const pieceCount = bucket.slots.size;
    if (pieceCount <= 0) continue;

    const unlockedTiers = [];
    for (const tier of setDef.bonuses) {
      const unlocked = pieceCount >= tier.requiredPieces;
      if (unlocked) {
        unlockedTiers.push(tier);
        out.active = true;
        out.atk += Number(tier.atk || 0);
        out.def += Number(tier.def || 0);
        out.bonusHp += Number(tier.bonusHp || 0);
        out.bonusMp += Number(tier.bonusMp || 0);
        out.critBonus += Number(tier.critBonus || 0);
        out.critDamageBonus += Number(tier.critDamageBonus || 0);
        out.hitBonus += Number(tier.hitBonus || 0);
        out.doubleHitBonus += Number(tier.doubleHitBonus || 0);
        out.atkSpeedBonus += Number(tier.atkSpeedBonus || 0);
        out.moveSpeedBonus += Number(tier.moveSpeedBonus || 0);
        out.evasionBonus += Number(tier.evasionBonus || 0);
        out.mpRegenBonus += Number(tier.mpRegenBonus || 0);
        out.lifeOnHit += Number(tier.lifeOnHit || 0);
        out.skillDamageBonus += Number(tier.skillDamageBonus || 0);
        out.bossDamageReduction += Number(tier.bossDamageReduction || 0);
        out.bossTelegraphReduction += Number(tier.bossTelegraphReduction || 0);
        out.counterDamageBonus += Number(tier.counterDamageBonus || 0);
        out.shockStunSplashBonus += Number(tier.shockStunSplashBonus || 0);
        out.manaShieldExtraReduction += Number(tier.manaShieldExtraReduction || 0);
        if (tier.auraId) {
          out.activeAuraId = tier.auraId;
          out.activeAuraColor = setDef.auraColor;
          out.activeAuraSecondaryColor = setDef.auraSecondaryColor;
        }
      }
    }

    activeSets.push({
      setId: setDef.id,
      name: setDef.name,
      shortName: setDef.shortName,
      classId: setDef.classId,
      className: setDef.className,
      auraColor: setDef.auraColor,
      auraSecondaryColor: setDef.auraSecondaryColor,
      pieceCount,
      totalPieces: SET_ARMOR_SLOTS.length,
      equippedSlots: Array.from(bucket.slots),
      unlockedTierCount: unlockedTiers.length,
      tiers: setDef.bonuses.map((t) => ({
        requiredPieces: t.requiredPieces,
        label: t.label,
        summary: t.summary,
        unlocked: pieceCount >= t.requiredPieces
      }))
    });
  }

  activeSets.sort((a, b) => b.pieceCount - a.pieceCount || a.setId.localeCompare(b.setId));
  out.activeSets = activeSets;
  if (activeSets.length > 0) {
    const primary = activeSets[0];
    out.primarySetId = primary.setId;
    out.primarySetName = primary.name;
    out.primarySetShortName = primary.shortName;
    out.primarySetPieceCount = primary.pieceCount;
    out.maxEquippedSetPieces = primary.pieceCount;
    out.hasFourPieceVisualUpgrade = primary.pieceCount >= 4;
  }

  return out;
}
