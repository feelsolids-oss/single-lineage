/* ==========================================================================
   equipmentSlots.js - 10슬롯 클래식 장비 체계 단일 진실 공급원 (SSOT)
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 장착 슬롯 10종:
     weapon(무기), sub(보조/방패), helm(투구), armor(갑옷), cloak(망토),
     gloves(장갑), boots(부츠), ring1(반지 1), ring2(반지 2), necklace(목걸이)
   - 반지(item.slot === 'ring')는 ring1 / ring2 양쪽 장착 가능
   - 기존 세이브 하위 호환: ar_cloak_1 / ar_mcloak_1 / cloak_ward -> cloak,
     ar_boots_1 -> boots 자동 정규화
   ========================================================================== */

export const EQUIPMENT_SLOT_ORDER = Object.freeze([
  'weapon',
  'sub',
  'helm',
  'armor',
  'cloak',
  'gloves',
  'boots',
  'ring1',
  'ring2',
  'necklace'
]);

export const EQUIPMENT_SLOT_SET = Object.freeze(new Set(EQUIPMENT_SLOT_ORDER));

// data/items.json의 item.slot / item.equipSlot으로 허용되는 장비 부위 키
export const VALID_ITEM_EQUIP_SLOTS = Object.freeze([
  'weapon',
  'sub',
  'helm',
  'armor',
  'cloak',
  'gloves',
  'boots',
  'ring',
  'ring1',
  'ring2',
  'necklace'
]);

export const EQUIPMENT_SLOT_META = Object.freeze({
  helm: Object.freeze({
    slot: 'helm',
    label: '투구',
    shortLabel: '투구',
    defaultIcon: 'helm',
    side: 'left',
    row: 0,
    anchorPart: 'head'
  }),
  necklace: Object.freeze({
    slot: 'necklace',
    label: '목걸이',
    shortLabel: '목걸이',
    defaultIcon: 'necklace',
    side: 'left',
    row: 1,
    anchorPart: 'neck'
  }),
  weapon: Object.freeze({
    slot: 'weapon',
    label: '무기',
    shortLabel: '무기',
    defaultIcon: 'sword',
    side: 'left',
    row: 2,
    anchorPart: 'mainhand'
  }),
  gloves: Object.freeze({
    slot: 'gloves',
    label: '장갑',
    shortLabel: '장갑',
    defaultIcon: 'gloves',
    side: 'left',
    row: 3,
    anchorPart: 'hands'
  }),
  ring1: Object.freeze({
    slot: 'ring1',
    label: '반지 1',
    shortLabel: '반지1',
    defaultIcon: 'ring',
    side: 'left',
    row: 4,
    anchorPart: 'finger_l'
  }),
  cloak: Object.freeze({
    slot: 'cloak',
    label: '망토',
    shortLabel: '망토',
    defaultIcon: 'cloak',
    side: 'right',
    row: 0,
    anchorPart: 'shoulders'
  }),
  armor: Object.freeze({
    slot: 'armor',
    label: '갑옷',
    shortLabel: '갑옷',
    defaultIcon: 'armor',
    side: 'right',
    row: 1,
    anchorPart: 'chest'
  }),
  sub: Object.freeze({
    slot: 'sub',
    label: '보조/방패',
    shortLabel: '보조',
    defaultIcon: 'shield',
    side: 'right',
    row: 2,
    anchorPart: 'offhand'
  }),
  boots: Object.freeze({
    slot: 'boots',
    label: '부츠',
    shortLabel: '부츠',
    defaultIcon: 'boots',
    side: 'right',
    row: 3,
    anchorPart: 'feet'
  }),
  ring2: Object.freeze({
    slot: 'ring2',
    label: '반지 2',
    shortLabel: '반지2',
    defaultIcon: 'ring',
    side: 'right',
    row: 4,
    anchorPart: 'finger_r'
  })
});

export const PAPERDOLL_LEFT_SLOTS = Object.freeze(['helm', 'necklace', 'weapon', 'gloves', 'ring1']);
export const PAPERDOLL_RIGHT_SLOTS = Object.freeze(['cloak', 'armor', 'sub', 'boots', 'ring2']);

// 기존 4슬롯 시절 sub에 저장되었던 망토/부츠 아이템의 정식 슬롯 매핑 (세이브 하위 호환)
export const LEGACY_ITEM_SLOT_MIGRATION_MAP = Object.freeze({
  ar_cloak_1: 'cloak',
  ar_mcloak_1: 'cloak',
  cloak_ward: 'cloak',
  ar_boots_1: 'boots'
});

export function createEmptyEquipmentMap() {
  return {
    weapon: null,
    sub: null,
    helm: null,
    armor: null,
    cloak: null,
    gloves: null,
    boots: null,
    ring1: null,
    ring2: null,
    necklace: null
  };
}

export function normalizeEquipmentMap(raw = null) {
  const out = createEmptyEquipmentMap();
  if (!raw || typeof raw !== 'object') return out;
  for (const slot of EQUIPMENT_SLOT_ORDER) {
    const val = raw[slot];
    if (!val || typeof val !== 'object') continue;
    const itemId = String(val.templateId || val.itemId || val.id || '').trim().toLowerCase();
    const migratedSlot = LEGACY_ITEM_SLOT_MIGRATION_MAP[itemId];
    if (migratedSlot && migratedSlot !== slot && !out[migratedSlot] && !raw[migratedSlot]) {
      out[migratedSlot] = { ...val, slot: migratedSlot };
    } else {
      out[slot] = val;
    }
  }
  return out;
}

export function isRingSlot(slot) {
  return slot === 'ring' || slot === 'ring1' || slot === 'ring2';
}

export function getCanonicalItemSlot(itemId = '', rawSlot = '', { equipped = false } = {}) {
  const cleanId = String(itemId || '').trim().toLowerCase();
  if (LEGACY_ITEM_SLOT_MIGRATION_MAP[cleanId]) {
    return LEGACY_ITEM_SLOT_MIGRATION_MAP[cleanId];
  }
  const cleanSlot = String(rawSlot || '').trim().toLowerCase();
  if (!equipped && (cleanSlot === 'ring1' || cleanSlot === 'ring2')) {
    return 'ring';
  }
  if (VALID_ITEM_EQUIP_SLOTS.includes(cleanSlot)) {
    return cleanSlot;
  }
  return 'weapon';
}

export function canItemFitEquipSlot(itemOrSlot, targetSlot) {
  const tSlot = String(targetSlot || '').trim().toLowerCase();
  if (!EQUIPMENT_SLOT_SET.has(tSlot)) return false;
  const itemSlot =
    typeof itemOrSlot === 'string'
      ? itemOrSlot.trim().toLowerCase()
      : getCanonicalItemSlot(
          itemOrSlot?.templateId || itemOrSlot?.itemId || itemOrSlot?.id,
          itemOrSlot?.equipSlot || itemOrSlot?.slot
        );
  if (isRingSlot(itemSlot)) {
    return tSlot === 'ring1' || tSlot === 'ring2';
  }
  return itemSlot === tSlot;
}

/**
 * 가방 장비 착용 시 실제 장착할 슬롯 결정
 * - 반지('ring'): preferredSlot이 ring1/ring2면 우선 사용, 아니면 빈 슬롯(ring1 -> ring2), 둘 다 차면 ring1 교체
 */
export function resolveTargetEquipSlot(item, equipment = {}, preferredSlot = null) {
  const canonical = getCanonicalItemSlot(
    item?.templateId || item?.itemId || item?.id,
    item?.equipSlot || item?.slot
  );
  const pref = preferredSlot ? String(preferredSlot).trim().toLowerCase() : null;

  if (isRingSlot(canonical)) {
    if (pref === 'ring1' || pref === 'ring2') return pref;
    if (!equipment?.ring1) return 'ring1';
    if (!equipment?.ring2) return 'ring2';
    return 'ring1';
  }
  if (EQUIPMENT_SLOT_SET.has(canonical)) {
    return canonical;
  }
  return 'weapon';
}

export function getEquipmentSlotLabel(slot) {
  const clean = String(slot || '').trim().toLowerCase();
  if (clean === 'ring') return '반지';
  return EQUIPMENT_SLOT_META[clean]?.label || clean || '장비';
}
