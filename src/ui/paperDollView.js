/* ==========================================================================
   paperDollView.js - 클래식 다크 판타지 10-슬롯 캐릭터 모형(페이퍼돌) 장비창 뷰 모델
   - 중앙 석실 대좌 위의 캐릭터 스프라이트 주변 10개 부위(투구/목걸이/무기/장갑/반지1,
     망토/갑옷/보조/부츠/반지2)에 실제 착용 장비 아이콘과 강화 배지를 시각화
   - 순수 데이터 모델 빌더(buildPaperDollModel, getCompatibleBagEquipsForSlot)와
     캔버스 렌더링 헬퍼(drawPaperDollHeroCanvas) 분리로 Node Vitest 테스트 완전 지원
   ========================================================================== */

import {
  EQUIPMENT_SLOT_ORDER,
  EQUIPMENT_SLOT_META,
  PAPERDOLL_LEFT_SLOTS,
  PAPERDOLL_RIGHT_SLOTS,
  canItemFitEquipSlot,
  getEquipmentSlotLabel
} from '../core/equipmentSlots.js';
import {
  getEquipAffix,
  formatAffixedEquipName,
  formatEquipAffixBadgeText,
  aggregateEquippedAffixModifiers
} from '../core/equipAffixes.js';
import {
  isEquipIdentified,
  sanitizeEquipRandomStats
} from '../core/equipIdentify.js';
import {
  sanitizeAncientRelicState,
  isHeroOrLegendEquipForAwakening,
  resolveSlotAwakeningBonus
} from '../core/ancientRelicAwakening.js';
import {
  getItemSetDefinition,
  computeEquippedSetModifiers
} from '../core/equipSets.js';
import { resolveCharacterComboAtlasKey } from '../gfx/atlasManifest.js';
import { AtlasLoader } from '../gfx/atlasLoader.js';

/**
 * 10개 슬롯과 중앙 캐릭터 모형 부위를 잇는 SVG 연결선 좌표(viewBox 0 0 320 340 기준)
 */
export const PAPERDOLL_CONNECTOR_LINES = Object.freeze([
  // 좌측 5슬롯 (x=66 -> 캐릭터 신체 부위)
  { slot: 'helm',     x1: 68,  y1: 34,  x2: 146, y2: 72  },
  { slot: 'necklace', x1: 68,  y1: 98,  x2: 150, y2: 108 },
  { slot: 'weapon',   x1: 68,  y1: 162, x2: 132, y2: 158 },
  { slot: 'gloves',   x1: 68,  y1: 226, x2: 134, y2: 184 },
  { slot: 'ring1',    x1: 68,  y1: 290, x2: 138, y2: 204 },
  // 우측 5슬롯 (x=254 -> 캐릭터 신체 부위)
  { slot: 'cloak',    x1: 252, y1: 34,  x2: 176, y2: 112 },
  { slot: 'armor',    x1: 252, y1: 98,  x2: 172, y2: 142 },
  { slot: 'sub',      x1: 252, y1: 162, x2: 188, y2: 162 },
  { slot: 'boots',    x1: 252, y1: 226, x2: 170, y2: 244 },
  { slot: 'ring2',    x1: 252, y1: 290, x2: 182, y2: 204 }
]);

function buildSingleSlotEntry(
  slot,
  side,
  item,
  equipTemplates,
  enchantRules,
  slotAwakenings = null
) {
  const meta = EQUIPMENT_SLOT_META[slot] || {
    slot,
    label: getEquipmentSlotLabel(slot),
    shortLabel: getEquipmentSlotLabel(slot),
    defaultIcon: 'ui_equipment',
    anchorPart: slot
  };
  const emptyIcon = meta.defaultIcon || meta.emptyIcon || 'ui_equipment';
  const bodyRegion = meta.anchorPart || meta.bodyRegion || slot;
  const awakenStar = Math.max(0, Math.min(5, Math.floor(Number(slotAwakenings?.[slot] || 0))));

  if (!item) {
    return {
      slot,
      side,
      label: meta.label,
      shortLabel: meta.shortLabel,
      bodyRegion,
      emptyIcon,
      equipped: false,
      item: null,
      template: null,
      iconKey: emptyIcon,
      rarity: 'empty',
      enchant: 0,
      locked: false,
      identified: true,
      randomStats: {},
      affix: null,
      affixBadgeText: '',
      setDef: null,
      setId: null,
      setShortName: '',
      awakenStar,
      awakenResonant: false,
      displayName: '미장착',
      totalAtk: 0,
      totalDef: 0,
      totalHp: 0,
      totalMp: 0,
      critBonus: 0,
      hitBonus: 0,
      mpRegenBonus: 0,
      undeadBonus: 0,
      bossTelegraphReduction: 0,
      bossDamageReduction: 0,
      bossDamageBonus: 0
    };
  }

  const tpl = equipTemplates?.[item.templateId] || equipTemplates?.[item.itemId] || null;
  const enchant = Math.max(0, Math.floor(Number(item.enchant ?? item.enhance ?? 0)));
  const identified = isEquipIdentified(item);
  const affix = identified ? getEquipAffix(item.affixId ?? item.affix_id, item) : null;
  const setDef = identified ? getItemSetDefinition(item, equipTemplates) : null;
  const rarity = item.rarity || tpl?.rarity || 'common';
  const randomStats = sanitizeEquipRandomStats(item.randomStats ?? item.random_stats, {
    identified
  });
  const bonus =
    typeof enchantRules?.getBonusStats === 'function'
      ? enchantRules.getBonusStats({ ...item, enchant })
      : { atk: 0, def: 0, hp: 0 };
  const awakenResonant =
    awakenStar > 0 && isHeroOrLegendEquipForAwakening(item, equipTemplates);
  const awakenBonus = awakenResonant
    ? resolveSlotAwakeningBonus(slot, awakenStar)
    : { atk: 0, def: 0, bonusHp: 0, bonusMp: 0, critBonus: 0, hitBonus: 0 };

  const totalAtk = Math.floor(
    Number(tpl?.atk || 0) +
      Number(bonus.atk || 0) +
      Number(affix?.atk || 0) +
      Number(awakenBonus.atk || 0)
  );
  const totalDef = Math.floor(
    Number(tpl?.def || 0) +
      Number(bonus.def || 0) +
      Number(affix?.def || 0) +
      Number(awakenBonus.def || 0)
  );
  const totalHp = Math.floor(
    Number(tpl?.bonusHp || 0) +
      Number(bonus.hp || 0) +
      Number(affix?.bonusHp || 0) +
      Number(awakenBonus.bonusHp || 0)
  );
  const totalMp = Math.floor(
    Number(tpl?.bonusMp || 0) +
      Number(affix?.bonusMp || 0) +
      Number(awakenBonus.bonusMp || 0)
  );
  const critBonus =
    Number(tpl?.critBonus || 0) +
    Number(affix?.critBonus || 0) +
    Number(awakenBonus.critBonus || 0);
  const hitBonus =
    Number(tpl?.hitBonus || item.hitBonus || 0) +
    Number(affix?.hitBonus || 0) +
    Number(awakenBonus.hitBonus || 0);
  const mpRegenBonus = Number(affix?.mpRegenBonus || 0);
  const undeadBonus = Number(affix?.undeadBonus || 0);
  const bossTelegraphReduction =
    Number(tpl?.bossTelegraphReduction || 0) + Number(affix?.bossTelegraphReduction || 0);
  const bossDamageReduction = Number(affix?.bossDamageReduction || 0);
  const bossDamageBonus = Number(affix?.bossDamageBonus || 0);
  const baseName = item.name || tpl?.name || item.templateId || slot;

  return {
    slot,
    side,
    label: meta.label,
    shortLabel: meta.shortLabel,
    bodyRegion,
    emptyIcon,
    equipped: true,
    item,
    template: tpl,
    iconKey: item.iconType || tpl?.iconType || tpl?.sprite || emptyIcon,
    rarity,
    enchant,
    locked: Boolean(item.locked === true || item.is_locked === true),
    identified,
    randomStats,
    affix,
    affixBadgeText: affix ? formatEquipAffixBadgeText(affix.id, item) : '',
    setDef,
    setId: setDef?.id || null,
    setShortName: setDef?.shortName || '',
    awakenStar,
    awakenResonant,
    displayName: formatAffixedEquipName(baseName, affix?.id, enchant, { identified }),
    totalAtk,
    totalDef,
    totalHp,
    totalMp,
    critBonus,
    hitBonus,
    mpRegenBonus,
    undeadBonus,
    bossTelegraphReduction,
    bossDamageReduction,
    bossDamageBonus
  };
}

/**
 * 플레이어의 현재 10-슬롯 장비 상태를 페이퍼돌 UI용 순수 뷰 모델로 변환한다.
 */
export function buildPaperDollModel(player, equipTemplates = {}, enchantRules = null) {
  const equipment = player?.equipment || {};
  const relicState = sanitizeAncientRelicState(player?.ancientRelic ?? player?.ancient_relic);
  const leftSlots = PAPERDOLL_LEFT_SLOTS.map((slot) =>
    buildSingleSlotEntry(
      slot,
      'left',
      equipment[slot] || null,
      equipTemplates,
      enchantRules,
      relicState.slotAwakenings
    )
  );
  const rightSlots = PAPERDOLL_RIGHT_SLOTS.map((slot) =>
    buildSingleSlotEntry(
      slot,
      'right',
      equipment[slot] || null,
      equipTemplates,
      enchantRules,
      relicState.slotAwakenings
    )
  );

  const bySlot = {};
  for (const s of [...leftSlots, ...rightSlots]) {
    bySlot[s.slot] = s;
  }

  const allSlots = EQUIPMENT_SLOT_ORDER.map((slot) => bySlot[slot]);
  const equippedCount = allSlots.filter((s) => s.equipped).length;
  const totalEnhance = allSlots.reduce((acc, s) => acc + (s.equipped ? s.enchant : 0), 0);
  const affixSummary = aggregateEquippedAffixModifiers(equipment);
  const setSummary = computeEquippedSetModifiers(equipment, equipTemplates);

  return {
    leftSlots,
    rightSlots,
    allSlots,
    bySlot,
    equippedCount,
    totalSlotCount: EQUIPMENT_SLOT_ORDER.length,
    totalEnhance,
    affixSummary,
    setSummary,
    classId: player?.classId || 'knight',
    className: player?.className || '모험가',
    heroName: player?.name || '영웅',
    level: Math.max(1, Math.floor(Number(player?.level || 1)))
  };
}

/**
 * 가방(bagEquips) 중 지정한 장비 슬롯(예: cloak, gloves, boots, ring1, ring2, necklace)에
 * 장착 가능한 장비 목록과 착용 가능 여부(직업/요구레벨)를 반환한다.
 */
export function getCompatibleBagEquipsForSlot(
  bagEquips,
  targetSlot,
  player = null,
  equipTemplates = {}
) {
  if (!Array.isArray(bagEquips) || !targetSlot) return [];
  const classId = player?.classId || null;
  const level = Math.max(1, Math.floor(Number(player?.level || 1)));

  const results = [];
  for (const item of bagEquips) {
    if (!item) continue;
    const tpl = equipTemplates?.[item.templateId] || equipTemplates?.[item.itemId] || null;
    if (!canItemFitEquipSlot(item, targetSlot)) continue;

    let canEquipNow = true;
    let blockReason = '';
    const identified = isEquipIdentified(item);

    if (!identified) {
      canEquipNow = false;
      blockReason = '🔍 미감정 (가방에서 감정 필요)';
    } else if (classId && Array.isArray(tpl?.classes) && tpl.classes.length > 0 && !tpl.classes.includes(classId)) {
      canEquipNow = false;
      blockReason = '타 직업 전용';
    } else if (Number.isInteger(tpl?.requiredLevel) && level < tpl.requiredLevel) {
      canEquipNow = false;
      blockReason = `Lv.${tpl.requiredLevel}+ 필요`;
    }

    const enchant = Math.max(0, Math.floor(Number(item.enchant ?? item.enhance ?? 0)));
    const affix = identified ? getEquipAffix(item.affixId ?? item.affix_id, item) : null;
    const setDef = identified ? getItemSetDefinition(item, equipTemplates) : null;
    const rarity = item.rarity || tpl?.rarity || 'common';
    const randomStats = sanitizeEquipRandomStats(item.randomStats ?? item.random_stats, {
      identified
    });
    const baseName = item.name || tpl?.name || item.templateId;
    results.push({
      item,
      template: tpl,
      iconKey: item.iconType || tpl?.iconType || tpl?.sprite || 'ui_equipment',
      rarity,
      enchant,
      locked: Boolean(item.locked === true || item.is_locked === true),
      identified,
      randomStats,
      affix,
      affixBadgeText: affix ? formatEquipAffixBadgeText(affix.id, item) : '',
      setDef,
      setId: setDef?.id || null,
      setShortName: setDef?.shortName || '',
      displayName: formatAffixedEquipName(baseName, affix?.id, enchant, { identified }),
      canEquipNow,
      blockReason
    });
  }

  return results;
}

/**
 * 중앙 석실 대좌 위에 영웅 캐릭터 픽셀 모형과 장비 공명 오라를 그린다.
 */
export function drawPaperDollHeroCanvas(canvasEl, player, SpriteAtlas, SpriteBank) {
  const ctx = canvasEl?.getContext?.('2d');
  if (!ctx || !player) return false;

  const w = canvasEl.width || 128;
  const h = canvasEl.height || 168;
  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = false;

  const cx = Math.round(w * 0.5);
  const pedestalY = h - 22;

  // 1) 고딕 석실 아치 빛기둥 & 은은한 마법진 글로우 (세트 오라 공명 반영)
  const eqList = Object.values(player.equipment || {}).filter(Boolean);
  const setMod = computeEquippedSetModifiers(player.equipment || {});
  const totalEnh = eqList.reduce((acc, eq) => acc + Math.max(0, Math.floor(Number(eq.enchant || 0))), 0);
  const weaponEnh = Math.max(0, Math.floor(Number(player.equipment?.weapon?.enchant || 0)));
  const auraColor = setMod.activeAuraColor
    ? `${setMod.activeAuraColor}44`
    : weaponEnh >= 9 || totalEnh >= 30 || setMod.hasFourPieceVisualUpgrade
      ? 'rgba(251, 191, 36, 0.24)'
      : weaponEnh >= 7 || totalEnh >= 15
        ? 'rgba(96, 165, 250, 0.20)'
        : 'rgba(207, 168, 99, 0.14)';

  const radial = ctx.createRadialGradient(cx, pedestalY - 46, 8, cx, pedestalY - 46, 56);
  radial.addColorStop(0, auraColor);
  radial.addColorStop(1, 'rgba(12, 10, 8, 0)');
  ctx.fillStyle = radial;
  ctx.fillRect(0, 0, w, h);

  // 2) 하단 조각 석재 대좌(Pedestal)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
  ctx.beginPath();
  ctx.ellipse(cx, pedestalY + 4, 42, 11, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#2b241d';
  ctx.strokeStyle = '#6c5637';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.ellipse(cx, pedestalY, 38, 9, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // 대좌 내부 문양 링
  ctx.strokeStyle = 'rgba(218, 178, 96, 0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(cx, pedestalY, 27, 6, 0, 0, Math.PI * 2);
  ctx.stroke();

  // 발밑 접지 그림자
  ctx.fillStyle = 'rgba(8, 7, 6, 0.72)';
  ctx.beginPath();
  ctx.ellipse(cx, pedestalY - 1, 20, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // 3) 캐릭터 스프라이트 본체 (Phase C50 128x128 외부 아틀라스 우선 -> 절차적 시트 폴백)
  const charComboKey = resolveCharacterComboAtlasKey(player);
  AtlasLoader?.ensureLoaded?.(charComboKey);
  if (AtlasLoader?.drawReadyEntityFrame?.(ctx, charComboKey, {
    action: 'idle',
    elapsedMs: 0,
    direction: 'right',
    dx: cx,
    dy: pedestalY + 4
  })) {
    return true;
  }

  const sheetId = player.classId || 'knight';
  if (SpriteAtlas?.hasSpriteSheet?.(sheetId)) {
    const entryMeta = SpriteAtlas.getManifestEntry?.(sheetId);
    const heroScale = (entryMeta?.cellHeight || 44) >= 96 ? 1 : 2;
    const ok = SpriteAtlas.drawSpriteFrame(ctx, sheetId, 'idle', 0, cx, pedestalY - 2, {
      scale: heroScale
    });
    if (ok) return true;
  }

  if (typeof SpriteBank?.drawActorPortrait === 'function') {
    SpriteBank.drawActorPortrait(canvasEl, sheetId);
    return true;
  }

  return false;
}
