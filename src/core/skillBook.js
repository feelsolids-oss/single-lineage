/* ==========================================================================
   skillBook.js - [P-Skill-2] Phase 3-2 전용 스킬창(마법서) 순수 도메인·로컬 영속화 모듈
   - DOM / 네트워크 / Supabase RPC 의존 0건 (Vitest · UI 컨트롤러 · 전투 도메인 공용)
   - 메인 HUD 컴팩트 스킬 퀵슬롯 3칸 고정 배정/중복 해제/미해금 가드 리듀서
   - 캐릭터·클래스별 버전 키 로컬 설정 저장소(0014 DB 폴링 무부하 계약 준수)
   - 법사 마력 탄환(mana_bolt) 평타 대체 활성 / 최소 보존 MP 폴백 상태 산출
   ========================================================================== */

import { MAX_LEVEL } from './levelCurve.js';
import {
  getClassSkillDefs,
  findClassSkill,
  isTomeSkill,
  isSkillUnlocked,
  evaluateSkillUnlock,
  getSkillUnlockLevel,
  resolveManaBoltBasicReplacement
} from './combatContract.js';

export const SKILL_BOOK_SCHEMA_VERSION = 1;
export const SKILL_BOOK_STORAGE_PREFIX = `valtra.skillBook.v${SKILL_BOOK_SCHEMA_VERSION}`;
export const SKILL_QUICKSLOT_COUNT = 3;

export const SKILL_QUICKSLOT_HOTKEYS = Object.freeze([
  Object.freeze({ index: 0, slotNum: 8, keyBadge: '8', label: '슬롯 1 (8)' }),
  Object.freeze({ index: 1, slotNum: 9, keyBadge: 'Q', label: '슬롯 2 (Q·9)' }),
  Object.freeze({ index: 2, slotNum: 10, keyBadge: '0', label: '슬롯 3 (0)' })
]);

const CLASS_DEFAULT_QUICKSLOT_PRIORITY = Object.freeze({
  knight: Object.freeze(['shock_stun', 'counter_stance']),
  elf: Object.freeze(['triple_arrow', 'soul_convert', 'gale_bow', 'bind_arrow']),
  dark: Object.freeze(['shadow_strike', 'shadow_evasion']),
  wizard: Object.freeze(['meteor_strike', 'mass_heal', 'single_heal', 'mana_shield', 'mana_drain'])
});

export const SKILL_QUICKSLOT_CODES = Object.freeze({
  OK: 'OK',
  INVALID_SLOT: 'INVALID_SLOT',
  INVALID_SKILL: 'INVALID_SKILL',
  SKILL_LOCKED: 'SKILL_LOCKED',
  BASIC_REPLACE_NOT_SLOTTABLE: 'BASIC_REPLACE_NOT_SLOTTABLE',
  UNCHANGED: 'UNCHANGED'
});

function sanitizeScopeToken(raw, fallback = 'default') {
  const clean = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_:-]/g, '_')
    .slice(0, 48);
  return clean || fallback;
}

export function buildSkillBookStorageKey({ characterId = '', nickname = '', classId = 'knight' } = {}) {
  const scope = sanitizeScopeToken(characterId || nickname, 'default');
  const clsKey = sanitizeScopeToken(classId, 'knight');
  return `${SKILL_BOOK_STORAGE_PREFIX}.${scope}.${clsKey}`;
}

/**
 * 클래스별 기본 3칸 스킬 퀵슬롯 산출
 * - 평타 대체 패시브형(mana_bolt)은 액티브 퀵슬롯에 배정하지 않는다.
 * - level 지정 시 해금된 핵심 스킬 우선 배정(미해금 스킬은 자동 등록 차단).
 */
export function getDefaultSkillQuickslots(cls, { level = null, unlockedSkills = null } = {}) {
  const out = new Array(SKILL_QUICKSLOT_COUNT).fill(null);
  if (!cls || typeof cls !== 'object') return out;

  const defs = getClassSkillDefs(cls).filter((sk) => sk && !sk.isBasicReplace);
  const byId = new Map(defs.map((s) => [s.id, s]));
  const preferredOrder = CLASS_DEFAULT_QUICKSLOT_PRIORITY[cls.id] || defs.map((s) => s.id);
  const orderedDefs = [];
  const seen = new Set();

  for (const id of preferredOrder) {
    if (byId.has(id) && !seen.has(id)) {
      orderedDefs.push(byId.get(id));
      seen.add(id);
    }
  }
  for (const sk of defs) {
    if (!seen.has(sk.id)) {
      orderedDefs.push(sk);
      seen.add(sk.id);
    }
  }

  const filterByLevel = level !== null && level !== undefined;
  const effLv = filterByLevel ? Math.max(1, Math.floor(Number(level) || 1)) : MAX_LEVEL;

  let cursor = 0;
  for (const sk of orderedDefs) {
    if (cursor >= SKILL_QUICKSLOT_COUNT) break;
    // 비전 각인서(unlockType='tome') 스킬은 습득(unlockedSkills)하지 않은 경우 기본 퀵슬롯 자동 배정에서 항상 제외
    if (filterByLevel) {
      if (!isSkillUnlocked(sk, effLv, { unlockedSkills })) continue;
    } else if (isTomeSkill(sk) && !isSkillUnlocked(sk, effLv, { unlockedSkills })) {
      continue;
    }
    out[cursor] = sk.id;
    cursor += 1;
  }
  return out;
}

/**
 * 3칸 퀵슬롯 배열 정화: 길이 3 고정, 타 직업/미존재/평타대체/중복/미해금(옵션) 제거
 */
export function sanitizeSkillQuickslots(
  rawSlots,
  { cls = null, level = null, unlockedSkills = null, fallbackToDefault = true } = {}
) {
  if (!Array.isArray(rawSlots)) {
    return fallbackToDefault
      ? getDefaultSkillQuickslots(cls, { level, unlockedSkills })
      : new Array(SKILL_QUICKSLOT_COUNT).fill(null);
  }
  const enforceLevel = level !== null && level !== undefined;
  const hasExplicitUnlockedSkills = unlockedSkills !== null && unlockedSkills !== undefined;
  const effLv = enforceLevel ? Math.max(1, Math.floor(Number(level) || 1)) : MAX_LEVEL;
  const seen = new Set();
  const out = new Array(SKILL_QUICKSLOT_COUNT).fill(null);

  for (let i = 0; i < SKILL_QUICKSLOT_COUNT; i += 1) {
    const rawId = rawSlots[i];
    if (typeof rawId !== 'string' || !rawId.trim()) continue;
    const sk = findClassSkill(cls, rawId.trim());
    if (!sk || sk.isBasicReplace) continue;
    if (enforceLevel && !isSkillUnlocked(sk, effLv, { unlockedSkills })) continue;
    if (!enforceLevel && hasExplicitUnlockedSkills && isTomeSkill(sk) && !isSkillUnlocked(sk, effLv, { unlockedSkills })) {
      continue;
    }
    if (seen.has(sk.id)) continue;
    seen.add(sk.id);
    out[i] = sk.id;
  }
  return out;
}

/**
 * 3칸 스킬 퀵슬롯 배정 / 중복 해제 / 스왑 / 초기화 순수 리듀서
 * action:
 * - { type: 'ASSIGN', slotIndex: 0|1|2, skillId: string }
 * - { type: 'CLEAR', slotIndex: 0|1|2 }
 * - { type: 'REMOVE_SKILL', skillId: string }
 * - { type: 'SWAP', fromIndex: 0|1|2, toIndex: 0|1|2 }
 * - { type: 'RESET_DEFAULT' }
 */
export function reduceSkillQuickslots(
  currentSlots,
  action,
  { cls = null, level = 1, unlockedSkills = null } = {}
) {
  const prev = sanitizeSkillQuickslots(currentSlots, {
    cls,
    level: null,
    unlockedSkills,
    fallbackToDefault: true
  });
  if (!action || typeof action !== 'object') {
    return { ok: false, code: SKILL_QUICKSLOT_CODES.UNCHANGED, slots: prev, changed: false };
  }

  switch (action.type) {
    case 'ASSIGN': {
      const idx = Number(action.slotIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= SKILL_QUICKSLOT_COUNT) {
        return { ok: false, code: SKILL_QUICKSLOT_CODES.INVALID_SLOT, slots: prev, changed: false };
      }
      const sk = findClassSkill(cls, action.skillId);
      if (!sk) {
        return { ok: false, code: SKILL_QUICKSLOT_CODES.INVALID_SKILL, slots: prev, changed: false };
      }
      if (sk.isBasicReplace) {
        return {
          ok: false,
          code: SKILL_QUICKSLOT_CODES.BASIC_REPLACE_NOT_SLOTTABLE,
          slots: prev,
          changed: false,
          skillId: sk.id
        };
      }
      const unlockEval = evaluateSkillUnlock(sk, level, { unlockedSkills });
      if (!unlockEval.unlocked) {
        return {
          ok: false,
          code: SKILL_QUICKSLOT_CODES.SKILL_LOCKED,
          slots: prev,
          changed: false,
          skillId: sk.id,
          requiredLevel: getSkillUnlockLevel(sk),
          currentLevel: Math.max(1, Math.floor(Number(level) || 1)),
          unlockType: unlockEval.unlockType || 'level',
          requiredTomeId: unlockEval.requiredTomeId || null,
          tomeLearned: unlockEval.tomeLearned ?? true,
          lockReason: unlockEval.lockReason || 'LOCKED_LEVEL'
        };
      }

      const next = [...prev];
      const existingIdx = next.indexOf(sk.id);
      if (existingIdx === idx) {
        return { ok: true, code: SKILL_QUICKSLOT_CODES.UNCHANGED, slots: prev, changed: false };
      }
      // 중복 배정 방지: 기존 슬롯에서 먼저 해제 후 대상 슬롯에 배치
      if (existingIdx >= 0) {
        next[existingIdx] = null;
      }
      next[idx] = sk.id;
      return {
        ok: true,
        code: SKILL_QUICKSLOT_CODES.OK,
        slots: next,
        changed: true,
        movedFromIndex: existingIdx >= 0 ? existingIdx : null
      };
    }

    case 'CLEAR': {
      const idx = Number(action.slotIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= SKILL_QUICKSLOT_COUNT) {
        return { ok: false, code: SKILL_QUICKSLOT_CODES.INVALID_SLOT, slots: prev, changed: false };
      }
      if (prev[idx] === null) {
        return { ok: true, code: SKILL_QUICKSLOT_CODES.UNCHANGED, slots: prev, changed: false };
      }
      const next = [...prev];
      next[idx] = null;
      return { ok: true, code: SKILL_QUICKSLOT_CODES.OK, slots: next, changed: true };
    }

    case 'REMOVE_SKILL': {
      const cleanId = String(action.skillId || '').trim();
      const idx = prev.indexOf(cleanId);
      if (idx < 0) {
        return { ok: true, code: SKILL_QUICKSLOT_CODES.UNCHANGED, slots: prev, changed: false };
      }
      const next = [...prev];
      next[idx] = null;
      return { ok: true, code: SKILL_QUICKSLOT_CODES.OK, slots: next, changed: true };
    }

    case 'SWAP': {
      const a = Number(action.fromIndex);
      const b = Number(action.toIndex);
      if (
        !Number.isInteger(a) ||
        !Number.isInteger(b) ||
        a < 0 ||
        a >= SKILL_QUICKSLOT_COUNT ||
        b < 0 ||
        b >= SKILL_QUICKSLOT_COUNT
      ) {
        return { ok: false, code: SKILL_QUICKSLOT_CODES.INVALID_SLOT, slots: prev, changed: false };
      }
      if (a === b) {
        return { ok: true, code: SKILL_QUICKSLOT_CODES.UNCHANGED, slots: prev, changed: false };
      }
      const next = [...prev];
      const tmp = next[a];
      next[a] = next[b];
      next[b] = tmp;
      return { ok: true, code: SKILL_QUICKSLOT_CODES.OK, slots: next, changed: true };
    }

    case 'RESET_DEFAULT': {
      const defaults = getDefaultSkillQuickslots(cls, { level, unlockedSkills });
      const changed = defaults.some((id, i) => id !== prev[i]);
      return {
        ok: true,
        code: changed ? SKILL_QUICKSLOT_CODES.OK : SKILL_QUICKSLOT_CODES.UNCHANGED,
        slots: defaults,
        changed
      };
    }

    default:
      return { ok: false, code: SKILL_QUICKSLOT_CODES.UNCHANGED, slots: prev, changed: false };
  }
}

export function createDefaultSkillBookState({ cls = null, level = null, unlockedSkills = null } = {}) {
  const defs = getClassSkillDefs(cls);
  const skillAuto = {};
  let hasBasicReplace = false;
  for (const sk of defs) {
    if (!sk?.id) continue;
    if (sk.isBasicReplace) {
      hasBasicReplace = true;
    } else {
      skillAuto[sk.id] = true;
    }
  }
  return {
    classId: cls?.id || 'knight',
    quickslots: getDefaultSkillQuickslots(cls, { level, unlockedSkills }),
    skillAuto,
    basicReplaceEnabled: hasBasicReplace ? false : false
  };
}

/** 손상·버전 불일치·타 클래스·범위 오류 입력을 항상 유효한 스킬북 상태로 정화 */
export function sanitizeSkillBookState(raw, { cls = null, level = null, unlockedSkills = null } = {}) {
  const defaults = createDefaultSkillBookState({ cls, level, unlockedSkills });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  if (cls?.id && raw.classId && raw.classId !== cls.id) {
    return defaults;
  }

  const quickslots = Array.isArray(raw.quickslots)
    ? sanitizeSkillQuickslots(raw.quickslots, { cls, level, unlockedSkills, fallbackToDefault: false })
    : defaults.quickslots;

  const skillAuto = { ...defaults.skillAuto };
  if (raw.skillAuto && typeof raw.skillAuto === 'object' && !Array.isArray(raw.skillAuto)) {
    for (const [skId, flag] of Object.entries(raw.skillAuto)) {
      if (Object.prototype.hasOwnProperty.call(skillAuto, skId) && typeof flag === 'boolean') {
        skillAuto[skId] = flag;
      }
    }
  }

  const hasBasicReplace = getClassSkillDefs(cls).some((sk) => Boolean(sk?.isBasicReplace));
  const basicReplaceEnabled =
    hasBasicReplace && typeof raw.basicReplaceEnabled === 'boolean'
      ? raw.basicReplaceEnabled
      : false;

  return {
    classId: cls?.id || defaults.classId,
    quickslots,
    skillAuto,
    basicReplaceEnabled
  };
}

export function serializeSkillBookState(state, { cls = null, level = null, unlockedSkills = null } = {}) {
  const clean = sanitizeSkillBookState(state, { cls, level, unlockedSkills });
  return JSON.stringify({
    v: SKILL_BOOK_SCHEMA_VERSION,
    classId: clean.classId,
    state: clean
  });
}

export function deserializeSkillBookState(text, { cls = null, level = null, unlockedSkills = null } = {}) {
  try {
    const parsed = JSON.parse(String(text));
    if (!parsed || typeof parsed !== 'object' || parsed.v !== SKILL_BOOK_SCHEMA_VERSION) {
      return createDefaultSkillBookState({ cls, level, unlockedSkills });
    }
    if (cls?.id && parsed.classId && parsed.classId !== cls.id) {
      return createDefaultSkillBookState({ cls, level, unlockedSkills });
    }
    return sanitizeSkillBookState(parsed.state, { cls, level, unlockedSkills });
  } catch (_) {
    return createDefaultSkillBookState({ cls, level, unlockedSkills });
  }
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (_) {
    return null;
  }
}

export function loadStoredSkillBook(
  identity,
  { cls = null, level = null, unlockedSkills = null, storage } = {}
) {
  const st = resolveStorage(storage);
  if (!st) return null;
  const key = buildSkillBookStorageKey({
    characterId: identity?.id || identity?.characterId || '',
    nickname: identity?.nickname || '',
    classId: identity?.classId || cls?.id || 'knight'
  });
  try {
    const text = st.getItem(key);
    if (text === null || text === undefined) return null;
    return deserializeSkillBookState(text, { cls, level, unlockedSkills });
  } catch (_) {
    return null;
  }
}

export function saveStoredSkillBook(
  identity,
  state,
  { cls = null, level = null, unlockedSkills = null, storage } = {}
) {
  const st = resolveStorage(storage);
  if (!st) return false;
  const key = buildSkillBookStorageKey({
    characterId: identity?.id || identity?.characterId || '',
    nickname: identity?.nickname || '',
    classId: identity?.classId || cls?.id || 'knight'
  });
  try {
    st.setItem(key, serializeSkillBookState(state, { cls, level, unlockedSkills }));
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 플레이어 런타임 객체에 로컬 저장 스킬북 상태(퀵슬롯·오토 토글·평타 대체)를 무부하 적용
 */
export function applyStoredSkillBookToPlayer(player, { cls = null, storage } = {}) {
  if (!player || typeof player !== 'object' || !cls) return null;
  const unlockedSkills = player.unlockedSkills ?? player.unlocked_skills ?? [];
  const stored = loadStoredSkillBook(player, {
    cls,
    level: player.level,
    unlockedSkills,
    storage
  });
  const resolved =
    stored || createDefaultSkillBookState({ cls, level: player.level, unlockedSkills });

  player.skillQuickslots = [...resolved.quickslots];
  if (!player.autoSettings || typeof player.autoSettings !== 'object') {
    player.autoSettings = {};
  }
  if (stored) {
    player.autoSettings.skillAuto = {
      ...(player.autoSettings.skillAuto || {}),
      ...resolved.skillAuto
    };
    const hasBasicReplace = getClassSkillDefs(cls).some((sk) => Boolean(sk?.isBasicReplace));
    if (hasBasicReplace) {
      player.autoSettings.basicReplaceEnabled = Boolean(resolved.basicReplaceEnabled);
    }
  }
  return {
    loadedFromStorage: Boolean(stored),
    state: resolved
  };
}

/**
 * 전용 스킬창 모달 2단 분할 여부 판별 (landscape · square 2단 분할, portrait 세로 스택)
 */
export function resolveSkillModalSplit(layoutState, { minSplitWidthPx = 560 } = {}) {
  if (!layoutState || typeof layoutState !== 'object') return false;
  const mode = String(layoutState.mode || '').toLowerCase();
  const width = Number(layoutState.width) || 0;
  if (layoutState.isSplitModal === true) return true;
  if (mode === 'square' && width >= minSplitWidthPx) return true;
  if (mode === 'landscape' && width >= minSplitWidthPx) return true;
  return false;
}

/**
 * 법사 마력 탄환(mana_bolt) 평타 대체 HUD 상태 배지 계산 (활성 / 보존 MP 폴백 / OFF)
 */
export function resolveBasicReplaceHudStatus({ cls = null, player = null, derivedStats = null } = {}) {
  const manaBolt = findClassSkill(cls, 'mana_bolt');
  if (!manaBolt || !manaBolt.isBasicReplace || !player) {
    return null;
  }
  const settings = player.autoSettings || {};
  const toggleOn = Boolean(settings.basicReplaceEnabled === true);
  const maxMp = Math.max(0, Number(derivedStats?.maxMp ?? player.maxMp ?? 0));
  const curMp = Math.max(0, Number(player.mp ?? 0));
  const reservePct = Number.isFinite(Number(settings.mpReservePct))
    ? Number(settings.mpReservePct)
    : 20;

  if (!toggleOn) {
    return {
      visible: true,
      mode: 'off',
      skillId: manaBolt.id,
      skillName: manaBolt.name,
      shortLabel: '평타 MP0',
      detailText: '일반 단일 평타 (MP 0) · 마력 탄환 평타 대체 OFF',
      reservePct,
      reserveMp: Math.ceil(maxMp * (reservePct / 100))
    };
  }

  const rep = resolveManaBoltBasicReplacement({
    cls,
    skill: manaBolt,
    level: player.level ?? 1,
    mp: curMp,
    maxMp,
    settings,
    enforceUnlockLevel: true
  });

  if (rep.replaceWithManaBolt) {
    return {
      visible: true,
      mode: 'active',
      skillId: manaBolt.id,
      skillName: manaBolt.name,
      shortLabel: `마력탄 MP${manaBolt.mpCost}`,
      detailText: `마력 탄환 평타 대체 활성 (MP ${manaBolt.mpCost} · 보존선 ${reservePct}% 이상)`,
      reservePct,
      reserveMp: rep.reserveMp
    };
  }

  return {
    visible: true,
    mode: 'fallback',
    skillId: manaBolt.id,
    skillName: manaBolt.name,
    shortLabel: 'MP폴백→평타',
    detailText: `보존 MP(${reservePct}% · ${rep.reserveMp}) 이하 → MP 0 단일 평타 자동 폴백 중`,
    reservePct,
    reserveMp: rep.reserveMp,
    fallbackReason: rep.reason
  };
}
