/* ==========================================================================
   equipIdentify.js - [Phase C28] 영웅 이상 미감정 드롭 · 상점 전용 감정 주문서 · A안(접두 8종 유지 + 상세 부옵션 1~4줄) · 최소~최대 능력치 범위 도감 SSOT
   - DOM / Canvas / 네트워크 / Supabase RPC 의존 0건 (브라우저 · Node · Vitest 공용)
   - 핵심 불변식:
     1) 미감정 드롭 대상: 영웅(unique/hero) 및 전설(legend/legendary) 몬스터·보스 드롭 장비만 미감정(identified: false) 상태로 획득된다.
        일반(common)·희귀(rare) 드롭, 상점 구매, 기본 지급, 제작 장비는 기존과 동일하게 즉시 감정 완료(identified: true) 상태다.
     2) 감정 주문서(identify_scroll, 100 뎅): 도라의 잡화 상점에서만 판매한다(몬스터 드롭 테이블 미배치).
     3) A안 감정 방식: 감정 주문서 1장 소모 시 서버 권위(api_identify_equip)로
        ① 기존 8종 감정 접두(affix_id) 추첨 + ② 부위 그룹(무기/방어구·보조/장신구) 및 등급(영웅/전설)별 최소~최대 범위 내
           중복 없는 상세 부옵션 1~4줄(random_stats JSONB)을 즉시 확정 저장한다(새로고침 리세마라 원천 차단).
     4) 상세 부옵션 재감정(리롤)은 현재 비활성(REROLL_SUB_STATS_ENABLED = false)이며 추후 엔드 콘텐츠에서 해금된다.
   ========================================================================== */

import {
  EQUIP_AFFIX_LIST,
  MAX_TOTAL_CRONIA_AFFIX_BONUS,
  normalizeEquipAffixId,
  formatAffixedEquipName,
  rollDropEquipAffix
} from './equipAffixes.js';

export const IDENTIFY_SCROLL_ITEM_ID = 'identify_scroll';
export const IDENTIFY_SCROLL_SHOP_PRICE = 100;
export const IDENTIFY_SCROLL_SELL_PRICE = 20;

export const REROLL_SUB_STATS_ENABLED = false;
export const SUB_STAT_REROLL_FUTURE_NOTICE =
  '상세 부옵션(1~4줄)은 최초 감정 시 1회 확정되며, 부옵션 재감정(리롤)은 추후 상위 엔드 콘텐츠에서 해금됩니다.';

export const IDENTIFIABLE_RARITIES = Object.freeze(['hero', 'legend']);
export const IDENTIFIABLE_RARITY_SET = Object.freeze(new Set(IDENTIFIABLE_RARITIES));

export const IDENTIFY_RARITY_LABELS = Object.freeze({
  common: '일반',
  rare: '희귀',
  hero: '영웅',
  legend: '전설'
});

export const IDENTIFY_SLOT_GROUPS = Object.freeze(['weapon', 'armor', 'accessory']);

export const IDENTIFY_SLOT_GROUP_META = Object.freeze({
  weapon: Object.freeze({
    id: 'weapon',
    label: '무기',
    slotsLabel: '무기 (대검 · 장궁 · 지팡이 · 쌍검)',
    slots: Object.freeze(['weapon'])
  }),
  armor: Object.freeze({
    id: 'armor',
    label: '방어구 · 보조',
    slotsLabel: '투구 · 갑옷 · 보조/방패 · 망토 · 장갑 · 부츠',
    slots: Object.freeze(['sub', 'helm', 'armor', 'cloak', 'gloves', 'boots'])
  }),
  accessory: Object.freeze({
    id: 'accessory',
    label: '장신구',
    slotsLabel: '반지 1 · 반지 2 · 목걸이',
    slots: Object.freeze(['ring', 'ring1', 'ring2', 'necklace'])
  })
});

/**
 * 등급별 상세 부옵션 줄 수(1~4줄) 가중치 테이블 (합계 100%)
 * - 영웅(hero): 1~4줄 (1줄 30% · 2줄 45% · 3줄 20% · 4줄 5%)
 * - 전설(legend): 2~4줄 최소 2줄 보장 (2줄 35% · 3줄 45% · 4줄 20%)
 */
export const IDENTIFY_LINE_WEIGHTS_BY_RARITY = Object.freeze({
  hero: Object.freeze([
    Object.freeze({ lines: 1, weight: 30 }),
    Object.freeze({ lines: 2, weight: 45 }),
    Object.freeze({ lines: 3, weight: 20 }),
    Object.freeze({ lines: 4, weight: 5 })
  ]),
  legend: Object.freeze([
    Object.freeze({ lines: 2, weight: 35 }),
    Object.freeze({ lines: 3, weight: 45 }),
    Object.freeze({ lines: 4, weight: 20 })
  ])
});

export const RANDOM_STAT_KEYS = Object.freeze([
  'atk',
  'def',
  'bonusHp',
  'bonusMp',
  'critPct',
  'hitPct',
  'lifeOnHit',
  'mpRegen',
  'undeadPct',
  'dengPct',
  'telegraphPct'
]);

export const RANDOM_STAT_KEY_SET = Object.freeze(new Set(RANDOM_STAT_KEYS));

/**
 * 부위 그룹(weapon / armor / accessory) 및 등급(hero / legend)별 상세 부옵션 최소~최대 범위 SSOT
 * - 모든 수치는 정수(int) 단위로 저장하여 JSONB 부동소수점 오차를 원천 배제한다.
 * - SQL public.api_identify_equip 및 public.calc_character_combat_stats 와 1:1 일치한다.
 */
export const RANDOM_STAT_SPECS_BY_KEY = Object.freeze({
  atk: Object.freeze({
    key: 'atk',
    label: '공격력',
    shortLabel: '공격',
    sign: '+',
    unit: '',
    color: '#fb923c',
    desc: '기본 물리·마법 공격력이 영구 추가됩니다.',
    maxCap: 7,
    ranges: Object.freeze({
      weapon: Object.freeze({ hero: Object.freeze([1, 4]), legend: Object.freeze([2, 7]) }),
      armor: Object.freeze({ hero: Object.freeze([1, 2]), legend: Object.freeze([1, 4]) }),
      accessory: Object.freeze({ hero: Object.freeze([1, 3]), legend: Object.freeze([2, 5]) })
    })
  }),
  def: Object.freeze({
    key: 'def',
    label: '방어력',
    shortLabel: '방어',
    sign: '+',
    unit: '',
    color: '#93c5fd',
    desc: '착용 중 물리·원거리 피격 방어력이 증가합니다.',
    maxCap: 7,
    ranges: Object.freeze({
      weapon: Object.freeze({ hero: Object.freeze([1, 2]), legend: Object.freeze([1, 4]) }),
      armor: Object.freeze({ hero: Object.freeze([1, 4]), legend: Object.freeze([2, 7]) }),
      accessory: Object.freeze({ hero: Object.freeze([1, 3]), legend: Object.freeze([2, 5]) })
    })
  }),
  bonusHp: Object.freeze({
    key: 'bonusHp',
    label: '최대 HP',
    shortLabel: 'HP',
    sign: '+',
    unit: '',
    color: '#86efac',
    desc: '최대 생명력이 영구 증가합니다.',
    maxCap: 110,
    ranges: Object.freeze({
      weapon: Object.freeze({ hero: Object.freeze([15, 45]), legend: Object.freeze([30, 80]) }),
      armor: Object.freeze({ hero: Object.freeze([20, 65]), legend: Object.freeze([40, 110]) }),
      accessory: Object.freeze({ hero: Object.freeze([15, 50]), legend: Object.freeze([30, 90]) })
    })
  }),
  bonusMp: Object.freeze({
    key: 'bonusMp',
    label: '최대 MP',
    shortLabel: 'MP',
    sign: '+',
    unit: '',
    color: '#7dd3fc',
    desc: '최대 마력이 증가하여 스킬 유지력이 향상됩니다.',
    maxCap: 75,
    ranges: Object.freeze({
      weapon: Object.freeze({ hero: Object.freeze([10, 30]), legend: Object.freeze([20, 50]) }),
      armor: Object.freeze({ hero: Object.freeze([10, 35]), legend: Object.freeze([20, 60]) }),
      accessory: Object.freeze({ hero: Object.freeze([15, 45]), legend: Object.freeze([25, 75]) })
    })
  }),
  critPct: Object.freeze({
    key: 'critPct',
    label: '치명타 확률',
    shortLabel: '치명',
    sign: '+',
    unit: '%',
    color: '#facc15',
    desc: '공격 적중 시 치명타 발동 확률이 추가됩니다.',
    maxCap: 5,
    ranges: Object.freeze({
      weapon: Object.freeze({ hero: Object.freeze([1, 3]), legend: Object.freeze([2, 5]) }),
      accessory: Object.freeze({ hero: Object.freeze([1, 2]), legend: Object.freeze([1, 4]) })
    })
  }),
  hitPct: Object.freeze({
    key: 'hitPct',
    label: '명중률',
    shortLabel: '명중',
    sign: '+',
    unit: '%',
    color: '#fcd34d',
    desc: '상위 몬스터 및 보스 대상 공격 명중률이 상승합니다.',
    maxCap: 4,
    ranges: Object.freeze({
      weapon: Object.freeze({ hero: Object.freeze([1, 2]), legend: Object.freeze([1, 4]) }),
      accessory: Object.freeze({ hero: Object.freeze([1, 2]), legend: Object.freeze([1, 3]) })
    })
  }),
  lifeOnHit: Object.freeze({
    key: 'lifeOnHit',
    label: '적중 시 HP 회복',
    shortLabel: '흡혈',
    sign: '+',
    unit: '',
    color: '#f87171',
    desc: '공격 적중 시마다 생명력을 즉시 흡수 회복합니다.',
    maxCap: 5,
    ranges: Object.freeze({
      weapon: Object.freeze({ hero: Object.freeze([1, 3]), legend: Object.freeze([2, 5]) }),
      accessory: Object.freeze({ hero: Object.freeze([1, 2]), legend: Object.freeze([1, 3]) })
    })
  }),
  mpRegen: Object.freeze({
    key: 'mpRegen',
    label: '초당 MP 회복',
    shortLabel: 'MP회복',
    sign: '+',
    unit: '',
    color: '#38bdf8',
    desc: '초당 자연 마력 회복량이 증가합니다.',
    maxCap: 5,
    ranges: Object.freeze({
      armor: Object.freeze({ hero: Object.freeze([1, 2]), legend: Object.freeze([1, 4]) }),
      accessory: Object.freeze({ hero: Object.freeze([1, 3]), legend: Object.freeze([2, 5]) })
    })
  }),
  undeadPct: Object.freeze({
    key: 'undeadPct',
    label: '언데드 추가 피해',
    shortLabel: '언데드',
    sign: '+',
    unit: '%',
    color: '#fde68a',
    desc: '언데드 계열 몬스터·보스 타격 시 추가 피해를 입힙니다.',
    maxCap: 14,
    ranges: Object.freeze({
      weapon: Object.freeze({ hero: Object.freeze([3, 8]), legend: Object.freeze([5, 14]) }),
      accessory: Object.freeze({ hero: Object.freeze([2, 6]), legend: Object.freeze([4, 10]) })
    })
  }),
  dengPct: Object.freeze({
    key: 'dengPct',
    label: '뎅 획득량',
    shortLabel: '뎅획득',
    sign: '+',
    unit: '%',
    color: '#fde047',
    desc: '몬스터 처치 시 획득하는 뎅 보상이 증가합니다.',
    maxCap: 8,
    ranges: Object.freeze({
      armor: Object.freeze({ hero: Object.freeze([2, 4]), legend: Object.freeze([3, 6]) }),
      accessory: Object.freeze({ hero: Object.freeze([2, 5]), legend: Object.freeze([3, 8]) })
    })
  }),
  telegraphPct: Object.freeze({
    key: 'telegraphPct',
    label: '보스 장판 피해 감소',
    shortLabel: '장판감소',
    sign: '-',
    unit: '%',
    color: '#67e8f9',
    desc: '보스의 광역 예고 장판 피격 피해를 감쇄합니다.',
    maxCap: 5,
    ranges: Object.freeze({
      armor: Object.freeze({ hero: Object.freeze([1, 3]), legend: Object.freeze([2, 5]) })
    })
  })
});

export const MAX_RANDOM_STAT_LINES = 4;

/**
 * 장비 또는 템플릿의 희귀도를 4단 정규 키(common | rare | hero | legend)로 정규화한다.
 */
export function normalizeIdentifyRarity(itemOrTpl, fallbackTpl = null) {
  const raw =
    typeof itemOrTpl === 'string'
      ? itemOrTpl.trim().toLowerCase()
      : String(
          itemOrTpl?.rarity ||
            fallbackTpl?.rarity ||
            itemOrTpl?.grade ||
            fallbackTpl?.grade ||
            'common'
        )
          .trim()
          .toLowerCase();

  if (raw === 'legend' || raw === 'legendary') return 'legend';
  if (raw === 'hero' || raw === 'unique' || raw === 'epic') return 'hero';
  if (raw === 'rare') return 'rare';
  return 'common';
}

export function getIdentifyRarityLabel(itemOrRarity, fallbackTpl = null) {
  const key = normalizeIdentifyRarity(itemOrRarity, fallbackTpl);
  return IDENTIFY_RARITY_LABELS[key] || '일반';
}

/**
 * 영웅 이상(영웅 / 전설) 등급 장비 여부 판정
 */
export function isHeroOrAboveEquipment(itemOrTpl, fallbackTpl = null) {
  const rarity = normalizeIdentifyRarity(itemOrTpl, fallbackTpl);
  return IDENTIFIABLE_RARITY_SET.has(rarity);
}

/**
 * 몬스터/보스 드롭 장비가 미감정(identified: false) 상태로 떨어져야 하는지 판정한다.
 * - 사용자 확정 규칙: 영웅 이상(영웅·전설)만 미감정 드롭, 일반·희귀는 즉시 감정 상태로 드롭
 */
export function shouldDropUnidentified(itemOrTpl, fallbackTpl = null) {
  return isHeroOrAboveEquipment(itemOrTpl, fallbackTpl);
}

/**
 * 장비 인스턴스의 감정 완료 여부를 판정한다.
 * - 기존 세이브·상점·제작 장비는 identified 필드가 생략(undefined/null)되어 있을 수 있으므로
 *   명시적 false일 때만 미감정(false)으로 판정한다.
 */
export function isEquipIdentified(item) {
  if (!item || typeof item !== 'object') return true;
  if (item.identified === false || item.is_identified === false) return false;
  return true;
}

/**
 * 10개 장비 슬롯을 3대 부위 그룹(weapon | armor | accessory)으로 분류한다.
 */
export function resolveIdentifySlotGroup(rawSlot = '') {
  const s = String(rawSlot || '').trim().toLowerCase();
  if (s === 'weapon') return 'weapon';
  if (s === 'ring' || s === 'ring1' || s === 'ring2' || s === 'necklace') {
    return 'accessory';
  }
  return 'armor';
}

export function getIdentifySlotGroupLabel(rawSlotOrGroup = '') {
  const clean = String(rawSlotOrGroup || '').trim().toLowerCase();
  if (IDENTIFY_SLOT_GROUP_META[clean]) return IDENTIFY_SLOT_GROUP_META[clean].label;
  const grp = resolveIdentifySlotGroup(clean);
  return IDENTIFY_SLOT_GROUP_META[grp]?.label || '방어구 · 보조';
}

/**
 * 특정 옵션 키·부위·등급의 [min, max] 범위를 조회한다. 해당 부위에 등장하지 않는 옵션이면 null을 반환한다.
 */
export function getRandomStatRange(statKey, slotOrGroup = 'armor', rarityOrItem = 'hero') {
  const spec = RANDOM_STAT_SPECS_BY_KEY[statKey];
  if (!spec) return null;
  const group = IDENTIFY_SLOT_GROUP_META[slotOrGroup]
    ? slotOrGroup
    : resolveIdentifySlotGroup(slotOrGroup);
  const rarity = normalizeIdentifyRarity(rarityOrItem) === 'legend' ? 'legend' : 'hero';
  const groupRanges = spec.ranges[group];
  if (!groupRanges || !groupRanges[rarity]) return null;
  const [min, max] = groupRanges[rarity];
  return { min, max, group, rarity };
}

/**
 * 해당 부위 그룹에서 등장 가능한 부옵션 스펙 목록을 반환한다.
 */
export function getCandidateStatSpecsForSlot(slotOrGroup = 'armor', rarityOrItem = 'hero') {
  const group = IDENTIFY_SLOT_GROUP_META[slotOrGroup]
    ? slotOrGroup
    : resolveIdentifySlotGroup(slotOrGroup);
  const rarity = normalizeIdentifyRarity(rarityOrItem) === 'legend' ? 'legend' : 'hero';
  const out = [];
  for (const key of RANDOM_STAT_KEYS) {
    const spec = RANDOM_STAT_SPECS_BY_KEY[key];
    const range = spec?.ranges?.[group]?.[rarity];
    if (range) {
      out.push({
        ...spec,
        slotGroup: group,
        rarity,
        min: range[0],
        max: range[1]
      });
    }
  }
  return out;
}

/**
 * 외부 입력/DB JSONB에서 읽은 random_stats 객체를 정규화·클램프한다.
 * - 허용된 11종 키 중 양의 정수만 유지하며 최대 4줄 및 각 키의 절대 상한(maxCap)으로 클램프한다.
 */
export function sanitizeEquipRandomStats(
  rawStats,
  { slot = null, rarity = null, identified = true } = {}
) {
  if (!identified) return {};
  if (!rawStats || typeof rawStats !== 'object' || Array.isArray(rawStats)) {
    return {};
  }
  const clean = {};
  let count = 0;
  for (const key of RANDOM_STAT_KEYS) {
    if (count >= MAX_RANDOM_STAT_LINES) break;
    if (!Object.prototype.hasOwnProperty.call(rawStats, key)) continue;
    const rawVal = Number(rawStats[key]);
    if (!Number.isFinite(rawVal)) continue;
    const intVal = Math.floor(rawVal);
    if (intVal <= 0) continue;

    const spec = RANDOM_STAT_SPECS_BY_KEY[key];
    let cap = spec.maxCap;
    if (slot && rarity) {
      const range = getRandomStatRange(key, slot, rarity);
      if (range) {
        cap = Math.max(range.max, cap);
      }
    }
    clean[key] = Math.min(cap, intVal);
    count += 1;
  }
  return clean;
}

export function hasEquipRandomStats(rawStats) {
  if (!rawStats || typeof rawStats !== 'object' || Array.isArray(rawStats)) return false;
  return Object.keys(sanitizeEquipRandomStats(rawStats)).length > 0;
}

function nextIdentifyUnitFloat(rng = null, salt = 0) {
  if (typeof rng === 'function') {
    const v = Number(rng());
    return Number.isFinite(v) ? Math.max(0, Math.min(0.999999, v)) : 0;
  }
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return buf[0] / 4294967296;
  }
  const str = `${Date.now()}:identify:${salt}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

/**
 * 등급별 가중치에 따라 부여할 상세 부옵션 줄 수(1~4줄)를 추첨한다.
 */
export function rollIdentifyLineCount(rarityOrItem = 'hero', rng = null) {
  const rarity = normalizeIdentifyRarity(rarityOrItem) === 'legend' ? 'legend' : 'hero';
  const table = IDENTIFY_LINE_WEIGHTS_BY_RARITY[rarity];
  const totalWeight = table.reduce((acc, row) => acc + row.weight, 0);
  let cursor = nextIdentifyUnitFloat(rng, 10) * totalWeight;
  for (const row of table) {
    if (cursor < row.weight) return row.lines;
    cursor -= row.weight;
  }
  return table[0].lines;
}

/**
 * 부위 그룹·등급에 맞춰 중복 없는 1~4줄의 상세 부옵션(randomStats)을 추첨한다.
 */
export function rollIdentifyRandomStats({
  rarity = 'hero',
  slot = 'armor',
  lineCount = null,
  rng = null
} = {}) {
  const normRarity = normalizeIdentifyRarity(rarity) === 'legend' ? 'legend' : 'hero';
  const pool = [...getCandidateStatSpecsForSlot(slot, normRarity)];
  if (pool.length === 0) return {};

  const targetLines = Math.max(
    1,
    Math.min(
      MAX_RANDOM_STAT_LINES,
      pool.length,
      Number.isInteger(lineCount) && lineCount > 0
        ? lineCount
        : rollIdentifyLineCount(normRarity, rng)
    )
  );

  const picked = {};
  for (let i = 0; i < targetLines && pool.length > 0; i += 1) {
    const pickIdx = Math.min(
      pool.length - 1,
      Math.floor(nextIdentifyUnitFloat(rng, 20 + i) * pool.length)
    );
    const [chosen] = pool.splice(pickIdx, 1);
    const span = Math.max(0, chosen.max - chosen.min);
    const rolledVal =
      chosen.min + Math.min(span, Math.floor(nextIdentifyUnitFloat(rng, 40 + i) * (span + 1)));
    picked[chosen.key] = rolledVal;
  }

  // RANDOM_STAT_KEYS 정본 순서로 재정렬하여 직렬화 결정론 보장
  return sanitizeEquipRandomStats(picked, { slot, rarity: normRarity, identified: true });
}

/**
 * A안 전체 감정 결과(기존 8종 접두 affixId + 상세 부옵션 1~4줄 randomStats)를 추첨한다.
 */
export function rollIdentifyEquipResult({
  rarity = 'hero',
  slot = 'armor',
  currentAffixId = null,
  isBossDrop = false,
  rng = null
} = {}) {
  const normRarity = normalizeIdentifyRarity(rarity) === 'legend' ? 'legend' : 'hero';
  const existingAffix = normalizeEquipAffixId(currentAffixId);
  const affixId =
    existingAffix ||
    rollDropEquipAffix({
      rarity: normRarity === 'legend' ? 'legend' : 'unique',
      isBossDrop,
      slot,
      rng
    });
  const randomStats = rollIdentifyRandomStats({
    rarity: normRarity,
    slot,
    rng
  });
  return {
    identified: true,
    affixId,
    randomStats,
    lineCount: Object.keys(randomStats).length
  };
}

/**
 * 단일 부옵션 줄을 UI 표시용 메타(수치·최소~최대 범위·MAX 달성 여부)로 포맷팅한다.
 */
export function formatRandomStatLine(
  statKey,
  rawValue,
  { slot = null, rarity = null } = {}
) {
  const spec = RANDOM_STAT_SPECS_BY_KEY[statKey];
  const val = Math.max(0, Math.floor(Number(rawValue) || 0));
  if (!spec || val <= 0) return null;

  const range = slot ? getRandomStatRange(statKey, slot, rarity || 'hero') : null;
  const formattedValue = `${spec.sign}${val}${spec.unit}`;
  const isMaxRoll = Boolean(range && val >= range.max);
  const isMinRoll = Boolean(range && val <= range.min);
  const pctOfRange = range
    ? range.max > range.min
      ? Math.max(0, Math.min(100, Math.round(((val - range.min) / (range.max - range.min)) * 100)))
      : 100
    : null;

  return {
    key: spec.key,
    label: spec.label,
    shortLabel: spec.shortLabel,
    value: val,
    formattedValue,
    text: `${spec.label} ${formattedValue}`,
    shortText: `${spec.shortLabel} ${formattedValue}`,
    rangeText: range ? `${spec.sign}${range.min}${spec.unit} ~ ${spec.sign}${range.max}${spec.unit}` : '',
    min: range ? range.min : null,
    max: range ? range.max : null,
    isMaxRoll,
    isMinRoll,
    pctOfRange,
    color: spec.color
  };
}

/**
 * 장비의 random_stats 전체 줄 배열을 정본 순서로 포맷팅한다.
 */
export function formatEquipRandomStatLines(
  rawStats,
  { slot = null, rarity = null } = {}
) {
  const clean = sanitizeEquipRandomStats(rawStats, { slot, rarity, identified: true });
  const lines = [];
  for (const key of RANDOM_STAT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(clean, key)) continue;
    const formatted = formatRandomStatLine(key, clean[key], { slot, rarity });
    if (formatted) lines.push(formatted);
  }
  return lines;
}

export function formatEquipRandomStatsInlineSummary(rawStats, { maxItems = 4 } = {}) {
  const lines = formatEquipRandomStatLines(rawStats);
  if (lines.length === 0) return '';
  return lines
    .slice(0, Math.max(1, maxItems))
    .map((l) => l.shortText)
    .join(' · ');
}

/**
 * 미감정/감정 상태를 반영한 장비 전체 표시 이름을 생성한다.
 */
export function formatIdentifiedEquipDisplayName(
  baseName,
  { affixId = null, enchant = 0, identified = true } = {}
) {
  const safeName = String(baseName || '장비');
  if (!identified) {
    const enh = Math.max(0, Math.floor(Number(enchant || 0)));
    const enhPrefix = enh > 0 ? `+${enh} ` : '';
    return `[미감정] ${enhPrefix}${safeName}`;
  }
  return formatAffixedEquipName(safeName, affixId, enchant);
}

/**
 * 착용 중인 10-슬롯 장비들의 상세 부옵션(random_stats) 합계를 집계한다.
 * - 미감정(identified === false) 장비는 능력치가 절대 적용되지 않는다.
 */
export function aggregateEquippedRandomStats(equipment = null) {
  const totals = {
    itemCount: 0,
    lineCount: 0,
    atk: 0,
    def: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    lifeOnHit: 0,
    mpRegenBonus: 0,
    undeadBonus: 0,
    croniaGainBonus: 0,
    bossTelegraphReduction: 0,
    entries: []
  };
  if (!equipment || typeof equipment !== 'object') return totals;

  for (const [slot, inst] of Object.entries(equipment)) {
    if (!inst || !isEquipIdentified(inst)) continue;
    const rawStats = inst.randomStats ?? inst.random_stats;
    const clean = sanitizeEquipRandomStats(rawStats, {
      slot: inst.slot || slot,
      rarity: inst.rarity || inst.grade,
      identified: true
    });
    const keys = Object.keys(clean);
    if (keys.length === 0) continue;

    totals.itemCount += 1;
    totals.lineCount += keys.length;
    totals.atk += Number(clean.atk || 0);
    totals.def += Number(clean.def || 0);
    totals.bonusHp += Number(clean.bonusHp || 0);
    totals.bonusMp += Number(clean.bonusMp || 0);
    totals.critBonus = Number((totals.critBonus + Number(clean.critPct || 0) * 0.01).toFixed(4));
    totals.hitBonus = Number((totals.hitBonus + Number(clean.hitPct || 0) * 0.01).toFixed(4));
    totals.lifeOnHit += Number(clean.lifeOnHit || 0);
    totals.mpRegenBonus += Number(clean.mpRegen || 0);
    totals.undeadBonus = Number((totals.undeadBonus + Number(clean.undeadPct || 0) * 0.01).toFixed(4));
    totals.croniaGainBonus = Number(
      (totals.croniaGainBonus + Number(clean.dengPct || 0) * 0.01).toFixed(4)
    );
    totals.bossTelegraphReduction = Number(
      (totals.bossTelegraphReduction + Number(clean.telegraphPct || 0) * 0.01).toFixed(4)
    );

    totals.entries.push({
      slot,
      itemName: inst.name || inst.templateId || slot,
      randomStats: clean,
      summary: formatEquipRandomStatsInlineSummary(clean)
    });
  }

  totals.croniaGainBonus = Math.min(MAX_TOTAL_CRONIA_AFFIX_BONUS, totals.croniaGainBonus);
  return totals;
}

/**
 * 선택한 장비에 감정 주문서(identify_scroll)를 사용할 수 있는지 평가한다.
 */
export function evaluateEquipIdentify({
  item = null,
  template = null,
  player = null
} = {}) {
  const scrollOwned = Math.max(
    0,
    Math.floor(Number(player?.consumables?.[IDENTIFY_SCROLL_ITEM_ID] || 0))
  );

  if (!item || typeof item !== 'object') {
    return {
      canIdentify: false,
      code: 'NO_TARGET',
      reason: '감정할 미감정 영웅·전설 장비를 선택하세요.',
      isIdentified: true,
      isHeroOrAbove: false,
      rarity: 'common',
      rarityLabel: '일반',
      slotGroup: 'armor',
      slotGroupLabel: '방어구 · 보조',
      scrollOwned,
      scrollRequired: 1
    };
  }

  const rarity = normalizeIdentifyRarity(item, template);
  const rarityLabel = IDENTIFY_RARITY_LABELS[rarity] || '일반';
  const heroOrAbove = IDENTIFIABLE_RARITY_SET.has(rarity);
  const identified = isEquipIdentified(item);
  const slotGroup = resolveIdentifySlotGroup(item.slot || template?.slot || 'armor');
  const slotGroupLabel = IDENTIFY_SLOT_GROUP_META[slotGroup]?.label || '방어구 · 보조';

  if (identified) {
    return {
      canIdentify: false,
      code: 'ALREADY_IDENTIFIED',
      reason: '이미 감정이 완료된 장비입니다. (상세 부옵션 리롤은 추후 엔드 콘텐츠에서 제공)',
      isIdentified: true,
      isHeroOrAbove: heroOrAbove,
      rarity,
      rarityLabel,
      slotGroup,
      slotGroupLabel,
      scrollOwned,
      scrollRequired: 1
    };
  }

  if (!heroOrAbove) {
    return {
      canIdentify: false,
      code: 'RARITY_NOT_ELIGIBLE',
      reason: '영웅 이상(영웅·전설) 등급 미감정 장비만 감정할 수 있습니다.',
      isIdentified: false,
      isHeroOrAbove: false,
      rarity,
      rarityLabel,
      slotGroup,
      slotGroupLabel,
      scrollOwned,
      scrollRequired: 1
    };
  }

  if (scrollOwned < 1) {
    return {
      canIdentify: false,
      code: 'NO_IDENTIFY_SCROLL',
      reason: `가방에 [감정 주문서]가 부족합니다. 도라의 잡화 상점에서 구매하세요. (보유 ${scrollOwned}/1장)`,
      isIdentified: false,
      isHeroOrAbove: true,
      rarity,
      rarityLabel,
      slotGroup,
      slotGroupLabel,
      scrollOwned,
      scrollRequired: 1
    };
  }

  return {
    canIdentify: true,
    code: 'OK',
    reason: '',
    isIdentified: false,
    isHeroOrAbove: true,
    rarity,
    rarityLabel,
    slotGroup,
    slotGroupLabel,
    scrollOwned,
    scrollRequired: 1
  };
}

/**
 * [A안 전용] 신설 '감정 능력치 최소~최대 도감 창' 뷰 모델 생성기
 * - 부위 그룹 필터('all' | 'weapon' | 'armor' | 'accessory') 및 등급 필터('all' | 'hero' | 'legend') 지원
 * - 특정 장비(inspectItem)가 전달되면 해당 장비에 실제 붙은 수치와 최소~최대 위치(%)까지 하이라이트한다.
 */
export function buildIdentifyRangeCodexCatalog({
  slotGroupFilter = 'all',
  rarityFilter = 'all',
  inspectItem = null,
  inspectTemplate = null
} = {}) {
  const cleanGroupFilter = IDENTIFY_SLOT_GROUPS.includes(slotGroupFilter)
    ? slotGroupFilter
    : 'all';
  const cleanRarityFilter =
    rarityFilter === 'hero' || rarityFilter === 'legend' ? rarityFilter : 'all';

  const activeGroups =
    cleanGroupFilter === 'all' ? [...IDENTIFY_SLOT_GROUPS] : [cleanGroupFilter];

  let inspectContext = null;
  if (inspectItem && typeof inspectItem === 'object') {
    const iRarity = normalizeIdentifyRarity(inspectItem, inspectTemplate);
    const iSlot = inspectItem.slot || inspectTemplate?.slot || 'armor';
    const iGroup = resolveIdentifySlotGroup(iSlot);
    const iIdentified = isEquipIdentified(inspectItem);
    const iRandomStats = sanitizeEquipRandomStats(
      inspectItem.randomStats ?? inspectItem.random_stats,
      { slot: iSlot, rarity: iRarity, identified: iIdentified }
    );
    const baseName = inspectItem.name || inspectTemplate?.name || inspectItem.templateId || '장비';
    inspectContext = {
      uid: inspectItem.uid || null,
      itemId: inspectItem.templateId || inspectItem.itemId || '',
      baseName,
      displayName: formatIdentifiedEquipDisplayName(baseName, {
        affixId: inspectItem.affixId ?? inspectItem.affix_id,
        enchant: inspectItem.enchant ?? inspectItem.enhance ?? 0,
        identified: iIdentified
      }),
      identified: iIdentified,
      rarity: iRarity === 'legend' ? 'legend' : 'hero',
      rarityLabel: IDENTIFY_RARITY_LABELS[iRarity] || '영웅',
      slot: iSlot,
      slotGroup: iGroup,
      slotGroupLabel: IDENTIFY_SLOT_GROUP_META[iGroup]?.label || '장비',
      affixId: normalizeEquipAffixId(inspectItem.affixId ?? inspectItem.affix_id),
      randomStats: iRandomStats,
      formattedLines: formatEquipRandomStatLines(iRandomStats, {
        slot: iSlot,
        rarity: iRarity
      })
    };
  }

  const sections = activeGroups.map((groupId) => {
    const meta = IDENTIFY_SLOT_GROUP_META[groupId];
    const rows = [];
    for (const key of RANDOM_STAT_KEYS) {
      const spec = RANDOM_STAT_SPECS_BY_KEY[key];
      const rangePair = spec.ranges[groupId];
      if (!rangePair) continue;
      const heroRange = rangePair.hero;
      const legendRange = rangePair.legend;
      const currentVal =
        inspectContext &&
        inspectContext.slotGroup === groupId &&
        Object.prototype.hasOwnProperty.call(inspectContext.randomStats, key)
          ? inspectContext.randomStats[key]
          : null;
      const inspectBounds =
        inspectContext && inspectContext.slotGroup === groupId
          ? inspectContext.rarity === 'legend'
            ? legendRange
            : heroRange
          : null;

      rows.push({
        key: spec.key,
        label: spec.label,
        shortLabel: spec.shortLabel,
        sign: spec.sign,
        unit: spec.unit,
        color: spec.color,
        desc: spec.desc,
        heroMin: heroRange[0],
        heroMax: heroRange[1],
        heroRangeText: `${spec.sign}${heroRange[0]}${spec.unit} ~ ${spec.sign}${heroRange[1]}${spec.unit}`,
        legendMin: legendRange[0],
        legendMax: legendRange[1],
        legendRangeText: `${spec.sign}${legendRange[0]}${spec.unit} ~ ${spec.sign}${legendRange[1]}${spec.unit}`,
        currentValue: currentVal,
        currentFormatted:
          currentVal !== null ? `${spec.sign}${currentVal}${spec.unit}` : null,
        isCurrentMax:
          currentVal !== null && inspectBounds ? currentVal >= inspectBounds[1] : false
      });
    }
    return {
      groupId,
      label: meta.label,
      slotsLabel: meta.slotsLabel,
      optionCount: rows.length,
      rows
    };
  });

  return {
    slotGroupFilter: cleanGroupFilter,
    rarityFilter: cleanRarityFilter,
    scrollItemId: IDENTIFY_SCROLL_ITEM_ID,
    scrollPrice: IDENTIFY_SCROLL_SHOP_PRICE,
    rerollEnabled: REROLL_SUB_STATS_ENABLED,
    rerollNotice: SUB_STAT_REROLL_FUTURE_NOTICE,
    lineProbabilities: {
      hero: IDENTIFY_LINE_WEIGHTS_BY_RARITY.hero,
      legend: IDENTIFY_LINE_WEIGHTS_BY_RARITY.legend
    },
    prefixCatalog: EQUIP_AFFIX_LIST.map((af) => ({
      id: af.id,
      prefix: af.prefix,
      color: af.color,
      summary: af.summary,
      desc: af.desc
    })),
    inspectContext,
    sections
  };
}
