/* ==========================================================================
   StorageService - 발트라 연대기 비공개 20인 v2 RPC 전용 클라이언트
   - 모든 서버 통신은 POST /rest/v1/rpc/<fn> 으로만 수행 (테이블 직접 조회 0건)
   - 무증상 localStorage 세이브 폴백 제거 + 직렬 저장 큐 + 실패/세션만료 배너 즉시 표시
   - Stage 3: Lv.40 확장 저장 정합성 및 전설 드롭 서버 권위 RPC 래퍼
   - Stage 9 (P9-1): 90초 활성 세션 기반 동시접속 20인 정원 및 랭킹 20위 확장
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import {
  EQUIPMENT_SLOT_ORDER,
  VALID_ITEM_EQUIP_SLOTS,
  createEmptyEquipmentMap,
  getCanonicalItemSlot,
  resolveTargetEquipSlot
} from '../core/equipmentSlots.js';
import { normalizeEquipAffixId } from '../core/equipAffixes.js';
import {
  isEquipIdentified,
  sanitizeEquipRandomStats,
  hasEquipRandomStats
} from '../core/equipIdentify.js';
import { sanitizeEquipCollection } from '../core/equipCollection.js';
import {
  sanitizeAncientRelicState,
  serializeAncientRelicState
} from '../core/ancientRelicAwakening.js';
import {
  PROOF_TOWER_MAP_ID,
  PROOF_TOWER_MAX_STAGE,
  PROOF_TOWER_MIN_VALID_CLEAR_MS,
  sanitizeProofTowerProgress
} from '../core/proofTower.js';
import {
  ABYSS_RIFT_MAP_ID,
  ABYSS_RIFT_MAX_TIER,
  ABYSS_RIFT_MIN_VALID_CLEAR_MS,
  sanitizeAbyssRiftProgress
} from '../core/abyssRiftRaid.js';
import {
  WORLD_BOSS_MIN_VALID_STRIKE_MS,
  WORLD_BOSS_MAX_VALID_STRIKE_MS,
  sanitizeWorldBossProgress
} from '../core/worldBoss.js';
import {
  SIEGE_DEFENSE_MIN_VALID_MS,
  SIEGE_DEFENSE_MAX_VALID_MS,
  SIEGE_UNDERCROFT_MIN_VALID_MS,
  SIEGE_UNDERCROFT_TIME_GRACE_MS,
  getUndercroftFloorSpec,
  sanitizeSanctuarySiegeProgress
} from '../core/sanctuaryDefense.js';

import {
  MAX_LEVEL,
  LEGENDARY_COOLDOWN_SECONDS,
  WORLD_MAX_CAPACITY,
  RANKING_DEFAULT_LIMIT,
  RANKING_MAX_LIMIT,
  isMaxLevel,
  calcExpNeeded,
  calcClassBaseStatsAtLevel,
  clampRankingLimit,
  normalizeAutoSettings,
  sanitizePlayerTalents,
  sanitizeUnlockedSkills,
  sanitizeUnlockedCompanions,
  normalizeActiveCompanionId,
  getPlayerSummonRemainingSec,
  normalizeActiveTempoBuffs,
  buildActiveTempoBuffsPayload,
  resolveCanonicalScrollId,
  consolidateLegacyScrollConsumables,
  isBoundItem
} from '../core/rules.js';

export const StorageService = (() => {
  const SUPABASE_URL = 'https://jlxsngavjjsflsmuzryk.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_ngK_Vk-kiXooV5eCx5HPwQ_0Ftj6UcK';

  const SESSION_STORAGE_KEY = 'valtra_session_v2';
  const LOCAL_LEGENDARY_CLAIM_KEY = 'valtra_legendary_claim_utc_v1';
  const MAX_CHARACTER_LEVEL = MAX_LEVEL;
  const MAX_EQUIP_ENHANCE = 30;
  const MAX_PLAYERS_PER_ROOM = WORLD_MAX_CAPACITY;
  const DEFAULT_SECRET_CODE = '1234';

  const CLASS_LABELS = {
    knight: '철갑기사',
    elf: '숲의 엘프',
    wizard: '흑마법사',
    dark: '그림자 암살자'
  };

  let currentSession = readSessionStorage();
  const roomCountCache = {};
  const roomActiveCountCache = {};
  const peekCache = {};
  let saveQueueChain = Promise.resolve();
  let pendingSaveCount = 0;

  function normalizeCode(code) {
    const cleaned = String(code || DEFAULT_SECRET_CODE).trim();
    return cleaned || DEFAULT_SECRET_CODE;
  }

  function readSessionStorage() {
    if (typeof sessionStorage === 'undefined') return null;
    try {
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.token === 'string' && parsed.token.length > 0) {
        return {
          roomCode: String(parsed.roomCode || ''),
          nickname: String(parsed.nickname || ''),
          token: parsed.token,
          characterId: parsed.characterId || null
        };
      }
    } catch (_) {}
    return null;
  }

  let lastSyncedItemsToken = '';
  let lastSyncedItemsSig = null;

  function invalidateSyncedItemsCache() {
    lastSyncedItemsToken = '';
    lastSyncedItemsSig = null;
  }

  function setSession(sess) {
    if (!sess || !sess.token) {
      clearSession();
      return;
    }
    const nextToken = String(sess.token);
    if (!currentSession || currentSession.token !== nextToken) {
      invalidateSyncedItemsCache();
    }
    currentSession = {
      roomCode: normalizeCode(sess.roomCode),
      nickname: String(sess.nickname || '').trim(),
      token: nextToken,
      characterId: sess.characterId || null
    };
    if (typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(currentSession));
      } catch (_) {}
    }
  }

  function getSession() {
    return currentSession ? { ...currentSession } : null;
  }

  function clearSession() {
    currentSession = null;
    invalidateSyncedItemsCache();
    if (typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
      } catch (_) {}
    }
  }

  function hasValidSessionFor(roomCode, nickname) {
    if (!currentSession || !currentSession.token) return false;
    return (
      currentSession.roomCode === normalizeCode(roomCode) &&
      currentSession.nickname.toLowerCase() === String(nickname || '').trim().toLowerCase()
    );
  }

  // ---- 상태 이벤트 및 최상단 저장 경고 배너 제어 ----
  function emitStorageStatus(detail) {
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('valtra-storage-status', { detail }));
    }
  }

  function ensureAlertBannerElement() {
    if (typeof document === 'undefined' || !document.body) return null;
    let banner = document.getElementById('saveAlertBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'saveAlertBanner';
      banner.className = 'save-alert-banner hidden';
      banner.setAttribute('role', 'alert');

      const msgSpan = document.createElement('span');
      msgSpan.className = 'save-alert-text';

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'banner-dismiss-btn';
      closeBtn.textContent = '닫기';
      closeBtn.addEventListener('click', () => {
        banner.classList.add('hidden');
      });

      banner.appendChild(msgSpan);
      banner.appendChild(closeBtn);
      document.body.appendChild(banner);
    }
    return banner;
  }

  function showSaveAlertBanner(code, rawMessage) {
    const isExpired = code === 'INVALID_SESSION';
    const finalMessage = isExpired
      ? '세션이 만료되었거나 다른 기기에서 갱신되었습니다. 새로고침 후 다시 입장해주세요.'
      : (rawMessage || '서버 저장에 실패했습니다. 네트워크 연결을 확인해주세요.');

    const banner = ensureAlertBannerElement();
    if (banner) {
      const textEl = banner.querySelector('.save-alert-text');
      if (textEl) textEl.textContent = `⚠ ${finalMessage}`;
      banner.classList.toggle('session-expired', isExpired);
      banner.classList.remove('hidden');
    }

    emitStorageStatus({ ok: false, code: code || 'SAVE_FAILED', message: finalMessage });
    return finalMessage;
  }

  function hideSaveAlertBanner() {
    if (typeof document !== 'undefined') {
      const banner = document.getElementById('saveAlertBanner');
      if (banner) banner.classList.add('hidden');
    }
    emitStorageStatus({ ok: true });
  }

  const RETRYABLE_RPC_NAMES = new Set([
    'api_save_progress',
    'api_get_character',
    'api_room_summary',
    'api_notice_list',
    'api_ranking_top'
  ]);
  const TRANSIENT_PG_CODES = new Set(['40P01', '57014']);
  const ITEM_MUTATING_RPC_NAMES = new Set([
    'api_get_character',
    'api_create_character',
    'api_shop_buy',
    'api_craft_item',
    'api_learn_skill_tome',
    'api_unlock_companion',
    'api_reforge_equip_affix',
    'api_identify_equip',
    'api_register_equip_collection',
    'api_imprint_ancient_relic',
    'api_awaken_equipment_slot',
    'api_market_register',
    'api_market_buy',
    'api_market_cancel',
    'api_proof_tower_complete',
    'api_proof_tower_claim_weekly',
    'api_abyss_rift_complete',
    'api_world_boss_strike',
    'api_world_boss_claim',
    'api_sanctuary_siege_strike',
    'api_sanctuary_siege_claim',
    'api_gm_action'
  ]);

  // ---- RPC 전용 HTTP 호출기 (일시 데드락/타임아웃 1회 자동 재시도) ----
  async function callRpc(fnName, payload = {}) {
    if (ITEM_MUTATING_RPC_NAMES.has(fnName)) {
      invalidateSyncedItemsCache();
    }
    const maxAttempts = RETRYABLE_RPC_NAMES.has(fnName) ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      const rawText = await response.text();
      let parsed = null;
      if (rawText) {
        try {
          parsed = JSON.parse(rawText);
        } catch (_) {
          parsed = null;
        }
      }

      if (response.ok) {
        return parsed;
      }

      const rawMsg = String(parsed?.message || parsed?.error || '');
      if (rawMsg.includes('GM_ISOLATION_FORBIDDEN')) {
        const cleanMsg = rawMsg.replace(/^GM_ISOLATION_FORBIDDEN:\s*/i, '').trim();
        return {
          ok: false,
          code: 'GM_ISOLATION_FORBIDDEN',
          error: cleanMsg || '운영자 테스트 캐릭터는 일반 유저 경제·소셜 시스템과 격리되어 있습니다.'
        };
      }

      const pgCode = String(parsed?.code || '').toUpperCase();
      if (attempt < maxAttempts && response.status >= 500 && TRANSIENT_PG_CODES.has(pgCode)) {
        const delayMs = 250 + Math.floor(Math.random() * 300);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      const err = new Error(parsed?.message || `RPC ${fnName} HTTP ${response.status}`);
      err.status = response.status;
      err.code = parsed?.code || `HTTP_${response.status}`;
      throw err;
    }
  }

  // ---- 캐릭터 직렬화 / 역직렬화 (Lv.40 및 Stage 3 수식 정합성) ----
  function clampInt(val, min, max) {
    const n = Math.round(Number(val) || 0);
    return Math.max(min, Math.min(max, n));
  }

  function getGameDataRef() {
    return typeof GameData !== 'undefined' ? GameData : null;
  }

  function fallbackExpNeeded(level) {
    const lv = clampInt(level || 1, 1, MAX_CHARACTER_LEVEL);
    return calcExpNeeded(lv);
  }

  function serializeCharacterItems(characterData) {
    const items = [];
    const gd = getGameDataRef();
    const itemsMap = gd?.ITEMS || null;
    const equipSlots = EQUIPMENT_SLOT_ORDER;
    const forceGmBound = Boolean(characterData?.isGm === true || characterData?.is_gm === true);

    // 1. 장착 장비 (equipped: true, bag_slot: null)
    equipSlots.forEach((slot) => {
      const eq = characterData.equipment?.[slot];
      const itemId = eq?.templateId || eq?.itemId;
      if (eq && itemId) {
        const identified = isEquipIdentified(eq);
        items.push({
          item_id: String(itemId),
          enhance: clampInt(eq.enchant ?? eq.enhance ?? 0, 0, MAX_EQUIP_ENHANCE),
          qty: 1,
          bag_slot: null,
          equip_slot: slot,
          equipped: true,
          durability: 100,
          bound: Boolean(forceGmBound || isBoundItem(eq, itemsMap) || isBoundItem(itemId, itemsMap)),
          affix_id: identified ? normalizeEquipAffixId(eq.affixId ?? eq.affix_id) : null,
          identified,
          random_stats: sanitizeEquipRandomStats(eq.randomStats ?? eq.random_stats, {
            slot,
            rarity: eq.rarity || eq.grade,
            identified
          }),
          locked: Boolean(eq.locked === true || eq.is_locked === true)
        });
      }
    });

    // 2. 인벤토리 소모품 (bag_slot: 0..49, 중복 구버전 주문서는 통합 표준 ID로 병합 직렬화)
    let consSlot = 0;
    const unifiedConsumables = consolidateLegacyScrollConsumables(characterData.consumables || {});
    Object.entries(unifiedConsumables).forEach(([itemId, count]) => {
      if (itemId === 'holy_water') return;
      const qty = Math.floor(Number(count) || 0);
      if (qty > 0 && consSlot <= 49) {
        items.push({
          item_id: String(itemId),
          enhance: 0,
          qty: Math.min(9999, qty),
          bag_slot: consSlot++,
          equip_slot: null,
          equipped: false,
          durability: 100,
          bound: Boolean(forceGmBound || isBoundItem(itemId, itemsMap)),
          affix_id: null,
          identified: true,
          random_stats: {},
          locked: false
        });
      }
    });

    // 3. 인벤토리 미장착 장비 (기본 150칸 bag_slot: 50..199 + 초과 줍기 영속 버퍼 200..999, 최대 950건)
    // 비정상 초과(950개 초과) 시 잠금·고강화·감정옵션/미감정·희귀 장비를 우선 보존
    let bagSlot = 50;
    const MAX_PERSISTED_BAG_EQUIPS = 950;
    const rawBagEquips = (characterData.bagEquips || []).filter(
      (eq) => eq && (eq.templateId || eq.itemId)
    );
    let bagEquipsToSave = rawBagEquips;
    if (rawBagEquips.length > MAX_PERSISTED_BAG_EQUIPS) {
      const rarityRank = { legend: 4, legendary: 4, hero: 3, rare: 2, uncommon: 1, common: 0 };
      const ranked = rawBagEquips.map((eq, idx) => {
        const isLocked = eq.locked === true || eq.is_locked === true ? 1 : 0;
        const enh = clampInt(eq.enchant ?? eq.enhance ?? 0, 0, MAX_EQUIP_ENHANCE);
        const hasAffix =
          normalizeEquipAffixId(eq.affixId ?? eq.affix_id) ||
          hasEquipRandomStats(eq.randomStats ?? eq.random_stats) ||
          !isEquipIdentified(eq)
            ? 1
            : 0;
        const rRank = rarityRank[String(eq.rarity || eq.grade || 'common').toLowerCase()] || 0;
        const score = isLocked * 50000 + enh * 1000 + hasAffix * 200 + rRank * 50;
        return { eq, idx, score };
      });
      ranked.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
      const keepIdx = new Set(ranked.slice(0, MAX_PERSISTED_BAG_EQUIPS).map((r) => r.idx));
      bagEquipsToSave = rawBagEquips.filter((_, idx) => keepIdx.has(idx));
    }
    bagEquipsToSave.forEach((eq) => {
      const itemId = eq?.templateId || eq?.itemId;
      if (eq && itemId && bagSlot <= 999) {
        const canonical = getCanonicalItemSlot(itemId, eq.slot);
        const slot = VALID_ITEM_EQUIP_SLOTS.includes(canonical) ? canonical : null;
        const identified = isEquipIdentified(eq);
        items.push({
          item_id: String(itemId),
          enhance: clampInt(eq.enchant ?? eq.enhance ?? 0, 0, MAX_EQUIP_ENHANCE),
          qty: 1,
          bag_slot: bagSlot++,
          equip_slot: slot,
          equipped: false,
          durability: 100,
          bound: Boolean(forceGmBound || isBoundItem(eq, itemsMap) || isBoundItem(itemId, itemsMap)),
          affix_id: identified ? normalizeEquipAffixId(eq.affixId ?? eq.affix_id) : null,
          identified,
          random_stats: sanitizeEquipRandomStats(eq.randomStats ?? eq.random_stats, {
            slot,
            rarity: eq.rarity || eq.grade,
            identified
          }),
          locked: Boolean(eq.locked === true || eq.is_locked === true)
        });
      }
    });

    // 4. 개인 창고 보관 장비 (bag_slot: 1000..1099, 최대 100칸 — 가방 초과 줍기 50..999와 완전 분리)
    let whSlot = 1000;
    (characterData.warehouse?.equips || []).forEach((eq) => {
      const itemId = eq?.templateId || eq?.itemId;
      if (eq && itemId && whSlot <= 1099) {
        const canonical = getCanonicalItemSlot(itemId, eq.slot);
        const slot = VALID_ITEM_EQUIP_SLOTS.includes(canonical) ? canonical : null;
        const identified = isEquipIdentified(eq);
        items.push({
          item_id: String(itemId),
          enhance: clampInt(eq.enchant ?? eq.enhance ?? 0, 0, MAX_EQUIP_ENHANCE),
          qty: 1,
          bag_slot: whSlot++,
          equip_slot: slot,
          equipped: false,
          durability: 100,
          bound: Boolean(forceGmBound || isBoundItem(eq, itemsMap) || isBoundItem(itemId, itemsMap)),
          affix_id: identified ? normalizeEquipAffixId(eq.affixId ?? eq.affix_id) : null,
          identified,
          random_stats: sanitizeEquipRandomStats(eq.randomStats ?? eq.random_stats, {
            slot,
            rarity: eq.rarity || eq.grade,
            identified
          }),
          locked: Boolean(eq.locked === true || eq.is_locked === true)
        });
      }
    });

    // 10 장착 + 50 소모품 + 950 가방장비(기본 150 + 초과 줍기 800) + 100 창고장비 = 최대 1,110건 수용
    return items.slice(0, 1150);
  }

  function buildProgressPatch(characterData) {
    const d = characterData || {};
    const cur = Math.max(0, Math.floor(Number(d.cur ?? d.gold ?? 0)));
    const warehouseCur = Math.max(0, Math.floor(Number(d.warehouse?.cur ?? d.warehouse?.gold ?? 0)));
    const clampedLevel = clampInt(d.level || 1, 1, MAX_CHARACTER_LEVEL);
    const clampedExp = isMaxLevel(clampedLevel) ? 0 : Math.max(0, Math.floor(Number(d.exp || 0)));

    const gd = getGameDataRef();
    const cleanUnlockedCompanions = sanitizeUnlockedCompanions(
      d.unlockedCompanions ?? d.unlocked_companions,
      gd?.COMPANIONS_BY_ID
    );
    const cleanActiveCompanionId = normalizeActiveCompanionId(
      d.activeCompanionId ?? d.active_companion_id ?? null,
      cleanUnlockedCompanions,
      gd?.COMPANIONS_BY_ID
    );

    const serverSyncedAt =
      typeof d.serverSyncedAt === 'string' && d.serverSyncedAt.trim().length > 0
        ? d.serverSyncedAt.trim()
        : null;

    const rawMapId = String(d.mapId || d.last_map || 'whisper_isle').slice(0, 32);
    const inVirtualRaid = rawMapId === PROOF_TOWER_MAP_ID || rawMapId === ABYSS_RIFT_MAP_ID;
    const safeLastMap = inVirtualRaid ? 'whisper_isle' : rawMapId;
    const safeX = inVirtualRaid ? 13 : d.x ?? d.last_x ?? 13;
    const safeY = inVirtualRaid ? 14.8 : d.y ?? d.last_y ?? 15;
    const cleanAncientRelic = sanitizeAncientRelicState(d.ancientRelic ?? d.ancient_relic);

    return {
      level: clampedLevel,
      exp: clampedExp,
      ...(isMaxLevel(clampedLevel) && cleanAncientRelic.earnedExp > 0
        ? { relic_earned_exp: cleanAncientRelic.earnedExp }
        : {}),
      cur,
      warehouse_cur: warehouseCur,
      stat_points: clampInt(d.statPoints ?? d.stat_points ?? 0, 0, 600),
      alignment: clampInt(d.alignment ?? 500, 0, 1000),
      last_map: safeLastMap,
      last_x: clampInt(safeX, 0, 200),
      last_y: clampInt(safeY, 0, 200),
      active_companion_id: cleanActiveCompanionId,
      active_tempo_buffs: buildActiveTempoBuffsPayload(d),
      ...(serverSyncedAt ? { last_synced_at: serverSyncedAt } : {}),
      client_prefs: {
        x: typeof safeX === 'number' ? Number(Number(safeX).toFixed(3)) : 13,
        y: typeof safeY === 'number' ? Number(Number(safeY).toFixed(3)) : 15,
        hp: typeof d.hp === 'number' ? Math.round(d.hp) : undefined,
        mp: typeof d.mp === 'number' ? Math.round(d.mp) : undefined,
        expPct: typeof d.expPct === 'number' ? d.expPct : 0,
        className: d.className || CLASS_LABELS[d.classId] || '철갑기사',
        autoSettings: normalizeAutoSettings(d.autoSettings),
        polymorph: d.polymorph || { activeId: null, remainSec: 0 },
        buffs: {
          hasteRemainSec: Math.max(0, Number(d.buffs?.hasteRemainSec) || 0),
          holyWaterRemainSec: 0,
          companionRemainSec: cleanActiveCompanionId
            ? Math.max(0, Math.round(getPlayerSummonRemainingSec(d)))
            : 0
        },
        stats: d.stats || { kills: 0, bossKills: 0, maxEnchantReached: 0 },
        talents: sanitizePlayerTalents(d, gd?.TALENT_TREES),
        equipCollection: sanitizeEquipCollection(d.equipCollection ?? d.equip_collection, gd?.ITEMS),
        ancientRelic: serializeAncientRelicState(cleanAncientRelic)
      },
      items: serializeCharacterItems(d)
    };
  }

  function hydrateEquipItem(row, seq) {
    const gd = getGameDataRef();
    const tpl = gd?.EQUIP_TEMPLATES?.[row.item_id] || null;
    const rawSlot = row.equipped && (row.equip_slot === 'ring1' || row.equip_slot === 'ring2')
      ? row.equip_slot
      : getCanonicalItemSlot(row.item_id, row.equip_slot || tpl?.slot || 'weapon');
    const slot = rawSlot;
    const equipCategory = tpl?.equipCategory || (slot === 'weapon' ? 'weapon' : 'armor');
    const enhanceVal = clampInt(row.enhance || 0, 0, MAX_EQUIP_ENHANCE);

    return {
      uid: `eq_v2_${row.id || seq}_${Math.random().toString(36).slice(2, 6)}`,
      rowId: row.id ?? null,
      bagSlot: row.bag_slot ?? null,
      templateId: row.item_id,
      itemId: row.item_id,
      name: tpl?.name || row.item_id,
      slot,
      equipCategory,
      iconType: tpl?.iconType || (slot === 'weapon' ? 'sword_iron' : 'armor_plate'),
      rarity: tpl?.rarity || 'common',
      grade: tpl?.grade || 'common',
      volatile: Boolean(tpl?.volatile),
      safeEnhance: typeof tpl?.safeEnhance === 'number' ? tpl.safeEnhance : undefined,
      requiredLevel: Number.isInteger(tpl?.requiredLevel) ? tpl.requiredLevel : undefined,
      hitBonus: tpl?.hitBonus ? Number(tpl.hitBonus) : undefined,
      vsTags: tpl?.vsTags ? { ...tpl.vsTags } : undefined,
      identified: isEquipIdentified(row),
      randomStats: sanitizeEquipRandomStats(row.random_stats ?? row.randomStats, {
        identified: isEquipIdentified(row)
      }),
      affixTier: sanitizeEquipRandomStats(row.random_stats ?? row.randomStats, {
        identified: isEquipIdentified(row)
      }).affix_tier,
      affixId: isEquipIdentified(row) ? normalizeEquipAffixId(row.affix_id ?? row.affixId) : null,
      bound: Boolean(row.bound === true),
      locked: Boolean(row.locked === true || row.is_locked === true),
      enchant: enhanceVal,
      enhance: enhanceVal
    };
  }

  function hydrateCharacter(rpcPayload) {
    const gd = getGameDataRef();
    const c = rpcPayload?.character || {};
    const prefs = c.client_prefs && typeof c.client_prefs === 'object' ? c.client_prefs : {};
    const classId = c.class_id || 'knight';
    const cls = gd?.CLASSES?.[classId] || null;
    const level = clampInt(c.level || 1, 1, MAX_CHARACTER_LEVEL);
    const exp = isMaxLevel(level) ? 0 : Math.max(0, Number(c.exp || 0));
    const curVal = Math.max(0, Number(c.cur ?? 5000));
    const whCurVal = Math.max(0, Number(c.warehouse_cur ?? 0));

    const equipment = createEmptyEquipmentMap();
    const consumables = {};
    const bagEquips = [];
    const warehouseEquips = [];

    (rpcPayload?.items || []).forEach((row, idx) => {
      if (!row || !row.item_id) return;
      if (row.equipped) {
        const inst = hydrateEquipItem(row, idx);
        const pref = row.equip_slot === 'ring1' || row.equip_slot === 'ring2' ? row.equip_slot : null;
        const targetSlot = resolveTargetEquipSlot(inst, equipment, pref);
        if (Object.prototype.hasOwnProperty.call(equipment, targetSlot) && !equipment[targetSlot]) {
          inst.slot = targetSlot;
          equipment[targetSlot] = inst;
        } else {
          inst.slot = getCanonicalItemSlot(row.item_id, inst.slot);
          bagEquips.push(inst);
        }
        return;
      }

      const isKnownConsumable = Boolean(gd?.CONSUMABLES?.[row.item_id] || gd?.MATERIALS?.[row.item_id]);
      const isKnownEquip = Boolean(gd?.EQUIP_TEMPLATES?.[row.item_id]);
      const looksLikeConsumable =
        isKnownConsumable ||
        (!isKnownEquip && !row.equip_slot && (row.bag_slot === null || Number(row.bag_slot) < 50));

      if (looksLikeConsumable) {
        if (row.item_id === 'holy_water') return;
        const canonicalConsId = resolveCanonicalScrollId(row.item_id);
        consumables[canonicalConsId] = Math.min(
          9999,
          (consumables[canonicalConsId] || 0) + Number(row.qty || 1)
        );
      } else {
        bagEquips.push(hydrateEquipItem(row, idx));
      }
    });

    (rpcPayload?.warehouse || []).forEach((row, idx) => {
      if (!row || !row.item_id) return;
      warehouseEquips.push(hydrateEquipItem(row, 1000 + idx));
    });

    const expNeeded = gd?.getExpNeeded ? gd.getExpNeeded(level) : fallbackExpNeeded(level);
    const computedExpPct = isMaxLevel(level)
      ? 100
      : Number(Math.min(100, (exp / Math.max(1, expNeeded)) * 100).toFixed(2));
    const baseStats = calcClassBaseStatsAtLevel(cls, level);
    const defaultHp = baseStats.maxHp + 40;
    const defaultMp = baseStats.maxMp + 20;

    const unlockedCompanions = sanitizeUnlockedCompanions(
      c.unlocked_companions,
      gd?.COMPANIONS_BY_ID
    );
    const activeCompanionId = normalizeActiveCompanionId(
      c.active_companion_id,
      unlockedCompanions,
      gd?.COMPANIONS_BY_ID
    );
    const companionSummonRemainingSec = activeCompanionId
      ? Math.max(0, Number(prefs.buffs?.companionRemainSec) || 0)
      : 0;
    const activeTempoBuffs = normalizeActiveTempoBuffs(c.active_tempo_buffs, {
      nowMs: Date.now(),
      classId
    });
    const hydratedAutoSettings = normalizeAutoSettings({
      ...(prefs.autoSettings && typeof prefs.autoSettings === 'object' ? prefs.autoSettings : {}),
      ...(c.active_tempo_buffs?.preferredFormId
        ? { preferredFormId: activeTempoBuffs.preferredFormId }
        : {})
    });

    return {
      id: c.id,
      isGm: Boolean(c.is_gm === true),
      nickname: c.name,
      name: c.name,
      classId,
      className: prefs.className || cls?.name || CLASS_LABELS[classId] || '철갑기사',
      level,
      exp,
      expPct: typeof prefs.expPct === 'number' ? prefs.expPct : computedExpPct,
      hp: typeof prefs.hp === 'number' ? prefs.hp : defaultHp,
      mp: typeof prefs.mp === 'number' ? prefs.mp : defaultMp,
      gold: curVal,
      cur: curVal,
      statPoints: Number(c.stat_points || 0),
      powerScore: Number(c.power_score || 120),
      alignment: Number(rpcPayload?.alignment ?? 500),
      mapId: c.last_map || 'whisper_isle',
      x: typeof prefs.x === 'number' ? prefs.x : Number(c.last_x ?? 13),
      y: typeof prefs.y === 'number' ? prefs.y : Number(c.last_y ?? 15),
      equipment,
      consumables,
      bagEquips,
      warehouse: {
        gold: whCurVal,
        cur: whCurVal,
        equips: warehouseEquips
      },
      autoSettings: hydratedAutoSettings,
      polymorph: prefs.polymorph || {
        activeId: null,
        remainSec: 0
      },
      buffs: {
        hasteRemainSec: Math.max(0, Number(prefs.buffs?.hasteRemainSec) || 0),
        holyWaterRemainSec: 0,
        companionRemainSec: companionSummonRemainingSec,
        hasteStage1RemainSec: activeTempoBuffs.stage1RemainSec,
        hasteStage2ItemId: activeTempoBuffs.stage2ItemId,
        hasteStage2RemainSec: activeTempoBuffs.stage2RemainSec,
        tacticalFormId: activeTempoBuffs.activeFormId,
        tacticalFormRemainSec: activeTempoBuffs.formRemainSec,
        counterStanceRemainSec: 0,
        shadowEvasionRemainSec: 0,
        galeBowRemainSec: 0,
        manaShieldRemainSec: 0,
        ironwallRoarRemainSec: 0,
        abyssFangRemainSec: 0
      },
      activeTempoBuffs,
      unlockedSkills: sanitizeUnlockedSkills(c.unlocked_skills),
      unlockedCompanions,
      activeCompanionId,
      companionSummonRemainingSec,
      equipCollection: sanitizeEquipCollection(
        c.equip_collection ?? prefs.equipCollection,
        gd?.ITEMS
      ),
      proofTower: sanitizeProofTowerProgress(c.proof_tower ?? prefs.proofTower),
      abyssRift: sanitizeAbyssRiftProgress(c.abyss_rift ?? prefs.abyssRift),
      ancientRelic: sanitizeAncientRelicState(c.ancient_relic ?? prefs.ancientRelic),
      stats: prefs.stats || {
        kills: 0,
        bossKills: 0,
        maxEnchantReached: 0
      },
      talents: sanitizePlayerTalents(
        { classId, level, talents: prefs.talents },
        gd?.TALENT_TREES
      ),
      guild: rpcPayload?.guild || null,
      isSanctuaryHolder: Boolean(rpcPayload?.guild?.is_sanctuary_holder),
      serverSyncedAt: rpcPayload?.server_time || c.updated_at || null
    };
  }

  // ---- 공개 API 1: 방 인원수(활성 동시접속 / 등록) 및 캐릭터 존재 확인 ----
  function getRegisteredCount(secretCode) {
    const code = normalizeCode(secretCode);
    return roomCountCache[code] ?? 0;
  }

  function getActiveCount(secretCode) {
    const code = normalizeCode(secretCode);
    return roomActiveCountCache[code] ?? 0;
  }

  async function getRoomCapacityAsync(secretCode) {
    const code = normalizeCode(secretCode);
    try {
      const res = await callRpc('api_room_summary', { p_room: code });
      if (res?.ok) {
        roomCountCache[code] = Number(res.registered_count || 0);
        roomActiveCountCache[code] = Number(res.active_count ?? 0);
        return {
          roomCode: code,
          activeCount: roomActiveCountCache[code],
          registeredCount: roomCountCache[code],
          maxPlayers: Number(res.max_players || MAX_PLAYERS_PER_ROOM)
        };
      }
    } catch (_) {}
    return {
      roomCode: code,
      activeCount: roomActiveCountCache[code] ?? 0,
      registeredCount: roomCountCache[code] ?? 0,
      maxPlayers: MAX_PLAYERS_PER_ROOM
    };
  }

  async function getRegisteredCountAsync(secretCode) {
    const info = await getRoomCapacityAsync(secretCode);
    return info.registeredCount;
  }

  function peekCharacter(secretCode, nickname) {
    const code = normalizeCode(secretCode);
    const name = String(nickname || '').trim().toLowerCase();
    if (!name) return null;
    return peekCache[`${code}:${name}`] || null;
  }

  async function peekCharacterAsync(secretCode, nickname) {
    const code = normalizeCode(secretCode);
    const name = String(nickname || '').trim();
    if (!name) return null;
    const cacheKey = `${code}:${name.toLowerCase()}`;

    try {
      const res = await callRpc('api_room_summary', { p_room: code, p_name: name });
      if (res?.ok) {
        roomCountCache[code] = Number(res.registered_count || 0);
        if (res.active_count !== undefined) {
          roomActiveCountCache[code] = Number(res.active_count || 0);
        }
        if (res.existing) {
          const info = {
            nickname: res.existing.name,
            name: res.existing.name,
            level: clampInt(res.existing.level || 1, 1, MAX_CHARACTER_LEVEL),
            classId: res.existing.class_id || 'knight'
          };
          peekCache[cacheKey] = info;
          return info;
        }
        peekCache[cacheKey] = null;
      }
    } catch (_) {}
    return null;
  }

  function buildRoomFullError(code, activeCount, maxPlayers) {
    const maxCap = Math.max(1, Number(maxPlayers || MAX_PLAYERS_PER_ROOM));
    const curActive = Math.max(maxCap, Number(activeCount || maxCap));
    return `비밀코드 [${code}] 월드 동시접속 정원(${curActive}/${maxCap}명)이 가득 찼습니다. 90초 비활성 세션 해제 후 다시 시도해주세요.`;
  }

  // ---- 공개 API 2: 인증 및 캐릭터 불러오기 ----
  async function loadGame(secretCode, nickname, pin) {
    const code = normalizeCode(secretCode);
    const name = String(nickname || '').trim();
    const cleanPin = String(pin || '').trim();

    if (code.length < 2 || code.length > 16) {
      return { ok: false, code: 'INVALID_ROOM', error: '비밀코드는 2~16자로 입력해주세요.' };
    }
    if (name.length < 2 || name.length > 10) {
      return { ok: false, code: 'INVALID_NAME', error: '닉네임은 2~10자로 입력해주세요.' };
    }
    if (!/^\d{4}$/.test(cleanPin)) {
      return { ok: false, code: 'INVALID_PIN', error: '4자리 숫자 PIN을 정확히 입력해주세요.' };
    }

    try {
      const authRes = await callRpc('api_auth_character', {
        p_room: code,
        p_name: name,
        p_pin: cleanPin
      });

      if (!authRes?.ok) {
        if (authRes?.code === 'ROOM_FULL') {
          const maxPlayers = Number(authRes.max_players || MAX_PLAYERS_PER_ROOM);
          const activeCount = Number(authRes.active_count ?? maxPlayers);
          roomActiveCountCache[code] = activeCount;
          return {
            ok: false,
            code: 'ROOM_FULL',
            activeCount,
            maxPlayers,
            error: buildRoomFullError(code, activeCount, maxPlayers)
          };
        }

        if (authRes?.code === 'BAD_PIN') {
          const attemptsLeft = Number(authRes.attempts_left ?? 0);
          return {
            ok: false,
            code: 'BAD_PIN',
            attemptsLeft,
            error: `4자리 PIN이 일치하지 않습니다. (남은 시도: ${attemptsLeft}회)`
          };
        }

        if (authRes?.code === 'LOCKED') {
          const retryAfterSec = Number(authRes.retry_after_sec ?? 60);
          return {
            ok: false,
            code: 'LOCKED',
            retryAfterSec,
            error: `PIN 5회 오류로 계정이 잠겼습니다. ${retryAfterSec}초 후 다시 시도해주세요.`
          };
        }

        if (authRes?.code === 'NO_CHARACTER') {
          const sumRes = await callRpc('api_room_summary', { p_room: code });
          const regCount = Number(sumRes?.registered_count || 0);
          const maxPlayers = Number(sumRes?.max_players || MAX_PLAYERS_PER_ROOM);
          const hasActiveMetric = sumRes && sumRes.active_count !== undefined && sumRes.active_count !== null;
          const activeCount = hasActiveMetric ? Number(sumRes.active_count || 0) : regCount;

          roomCountCache[code] = regCount;
          roomActiveCountCache[code] = activeCount;

          if (activeCount >= maxPlayers) {
            return {
              ok: false,
              code: 'ROOM_FULL',
              activeCount,
              maxPlayers,
              error: buildRoomFullError(code, activeCount, maxPlayers)
            };
          }

          clearSession();
          return { ok: true, isNew: true, data: null };
        }

        return {
          ok: false,
          code: authRes?.code || 'AUTH_ERROR',
          error: '인증 처리 중 오류가 발생했습니다.'
        };
      }

      if (authRes.active_count !== undefined) {
        roomActiveCountCache[code] = Number(authRes.active_count || 0);
      }

      // 인증 성공 -> 세션 저장 후 캐릭터 전체 상태 조회
      setSession({
        roomCode: code,
        nickname: authRes.character?.name || name,
        token: authRes.session_token,
        characterId: authRes.character?.id || null
      });

      const getRes = await callRpc('api_get_character', {
        p_token: authRes.session_token
      });

      if (!getRes?.ok) {
        if (getRes?.code === 'ROOM_FULL') {
          const maxPlayers = Number(getRes.max_players || MAX_PLAYERS_PER_ROOM);
          const activeCount = Number(getRes.active_count ?? maxPlayers);
          clearSession();
          return {
            ok: false,
            code: 'ROOM_FULL',
            activeCount,
            maxPlayers,
            error: buildRoomFullError(code, activeCount, maxPlayers)
          };
        }
        const msg = showSaveAlertBanner(getRes?.code || 'LOAD_FAILED', '캐릭터 데이터를 불러오지 못했습니다.');
        return { ok: false, code: getRes?.code || 'LOAD_FAILED', error: msg };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        isNew: false,
        data: hydrateCharacter(getRes)
      };
    } catch (_) {
      const msg = '서버 연결에 실패했습니다. 잠시 후 다시 시도해주세요.';
      showSaveAlertBanner('NETWORK_ERROR', msg);
      return { ok: false, code: 'NETWORK_ERROR', error: msg };
    }
  }

  // ---- 공개 API 3: 직렬화된 비동기 진행도 저장 ----
  async function executeSaveGame(secretCode, nickname, pin, snapshot, saveOpts = {}) {
    const code = normalizeCode(secretCode);
    const name = String(nickname || '').trim();
    const cleanPin = String(pin || '').trim();

    if (!name || !snapshot) {
      return { ok: false, remote: false, code: 'INVALID_ARGS', error: '저장할 캐릭터 정보가 없습니다.' };
    }

    try {
      // 신규 캐릭터 첫 저장 시 서버 생성 및 세션 토큰 먼저 발급
      if (!hasValidSessionFor(code, name)) {
        if (!/^\d{4}$/.test(cleanPin)) {
          const msg = showSaveAlertBanner('INVALID_SESSION', '');
          return { ok: false, remote: false, code: 'INVALID_SESSION', error: msg };
        }

        const createRes = await callRpc('api_create_character', {
          p_room: code,
          p_name: name,
          p_class: snapshot.classId || 'knight',
          p_pin: cleanPin
        });

        if (!createRes?.ok) {
          const errCode = createRes?.code || 'CREATE_FAILED';
          const maxPlayers = Number(createRes?.max_players || MAX_PLAYERS_PER_ROOM);
          const activeCount = Number(createRes?.active_count ?? maxPlayers);
          const errText =
            errCode === 'ROOM_FULL'
              ? buildRoomFullError(code, activeCount, maxPlayers)
              : errCode === 'NAME_TAKEN'
              ? '이미 등록된 닉네임입니다. 새로고침 후 다시 인증해주세요.'
              : '신규 캐릭터 서버 등록에 실패했습니다.';
          showSaveAlertBanner(errCode, errText);
          return {
            ok: false,
            remote: false,
            code: errCode,
            activeCount: errCode === 'ROOM_FULL' ? activeCount : undefined,
            maxPlayers: errCode === 'ROOM_FULL' ? maxPlayers : undefined,
            error: errText
          };
        }

        if (createRes.active_count !== undefined) {
          roomActiveCountCache[code] = Number(createRes.active_count || 0);
        }

        setSession({
          roomCode: code,
          nickname: name,
          token: createRes.session_token,
          characterId: createRes.character_id
        });
      }

      const patch = buildProgressPatch(snapshot);
      const currentItemsSig = JSON.stringify(patch.items || []);
      const canOmitUnchangedItems =
        Boolean(saveOpts?.allowOmitUnchangedItems) &&
        Boolean(currentSession?.token) &&
        lastSyncedItemsToken === currentSession.token &&
        lastSyncedItemsSig !== null &&
        lastSyncedItemsSig === currentItemsSig;
      if (canOmitUnchangedItems) {
        delete patch.items;
      }

      const saveRes = await callRpc('api_save_progress', {
        p_token: currentSession.token,
        p_patch: patch
      });

      if (!saveRes?.ok) {
        const errCode = saveRes?.code || 'SAVE_FAILED';
        if (errCode === 'TRADE_SETTLED_RELOAD_REQUIRED') {
          invalidateSyncedItemsCache();
          return {
            ok: false,
            remote: true,
            needsReload: true,
            code: errCode,
            error: saveRes?.error || '체결된 1:1 거래 내역을 먼저 동기화해야 합니다.'
          };
        }
        if (errCode === 'INVALID_SESSION') {
          clearSession();
        }
        const msg = showSaveAlertBanner(errCode, '서버에 진행도를 저장하지 못했습니다.');
        return { ok: false, remote: false, code: errCode, error: msg };
      }

      const rejectedFields = Array.isArray(saveRes.rejected) ? saveRes.rejected : [];
      if (rejectedFields.includes('items')) {
        invalidateSyncedItemsCache();
      } else if (!canOmitUnchangedItems && currentSession?.token) {
        lastSyncedItemsToken = currentSession.token;
        lastSyncedItemsSig = currentItemsSig;
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        remote: true,
        itemsOmitted: canOmitUnchangedItems,
        itemsSynced: !canOmitUnchangedItems && !rejectedFields.includes('items'),
        accepted: saveRes.accepted || [],
        rejected: rejectedFields,
        serverState: saveRes.server_state || null,
        syncedAt: saveRes.server_state?.synced_at || saveRes.server_time || null
      };
    } catch (err) {
      const isQuotaBlocked = Number(err?.status) === 402 || err?.code === 'HTTP_402';
      const msg = showSaveAlertBanner(
        isQuotaBlocked ? 'QUOTA_RESTRICTED' : 'NETWORK_ERROR',
        isQuotaBlocked
          ? '서버 무료 요금제 한도 초과(HTTP 402)로 저장이 일시 제한되었습니다. 잠시 후 다시 시도하거나 Supabase 사용량을 확인해주세요.'
          : '서버와 통신할 수 없어 진행도가 저장되지 않았습니다. 연결 상태를 확인해주세요.'
      );
      return {
        ok: false,
        remote: false,
        code: isQuotaBlocked ? 'QUOTA_RESTRICTED' : 'NETWORK_ERROR',
        status: err?.status,
        error: msg
      };
    }
  }

  function saveGame(secretCode, nickname, pin, characterData, saveOpts = {}) {
    const snapshot = characterData ? JSON.parse(JSON.stringify(characterData)) : null;
    pendingSaveCount += 1;
    const runTask = async () => {
      try {
        return await executeSaveGame(secretCode, nickname, pin, snapshot, saveOpts);
      } finally {
        pendingSaveCount = Math.max(0, pendingSaveCount - 1);
      }
    };
    const task = saveQueueChain.then(runTask, runTask);
    saveQueueChain = task.catch(() => {});
    return task;
  }

  function waitForPendingSaves() {
    return saveQueueChain.catch(() => {});
  }

  function hasPendingSaves() {
    return pendingSaveCount > 0;
  }

  // ---- 공개 API 4: 전광판 공지 및 랭킹 ----
  async function pushGlobalNotice(secretCode, message, tone = 'gold') {
    const cleanMsg = Array.from(String(message || '').trim()).slice(0, 60).join('');
    const safeTone = tone === 'red' ? 'red' : 'gold';
    if (!cleanMsg) {
      return { ok: false, code: 'INVALID_MESSAGE' };
    }

    const localEventEntry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      message: cleanMsg,
      tone: safeTone,
      createdAt: Date.now()
    };

    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('valtra-global-notice', { detail: localEventEntry }));
    }

    if (!currentSession?.token) {
      return { ok: false, code: 'NO_SESSION', ...localEventEntry };
    }

    try {
      const res = await callRpc('api_notice_post', {
        p_token: currentSession.token,
        p_message: cleanMsg,
        p_tone: safeTone
      });

      if (res?.ok) {
        return {
          ok: true,
          id: String(res.notice_id),
          message: cleanMsg,
          tone: safeTone,
          createdAt: localEventEntry.createdAt
        };
      }

      return {
        ok: false,
        code: res?.code || 'NOTICE_SKIPPED',
        retryAfterSec: res?.retry_after_sec || 0,
        message: cleanMsg,
        tone: safeTone
      };
    } catch (_) {
      return { ok: false, code: 'NETWORK_ERROR', message: cleanMsg, tone: safeTone };
    }
  }

  async function getGlobalNotices(secretCode) {
    const code = normalizeCode(secretCode);
    try {
      const res = await callRpc('api_notice_list', { p_room: code, p_limit: 20 });
      if (res?.ok && Array.isArray(res.notices)) {
        return res.notices.map((n) => ({
          id: String(n.id),
          name: n.name || '',
          tone: n.tone || 'gold',
          message: n.message || '',
          createdAt: n.created_at ? new Date(n.created_at).getTime() : Date.now()
        }));
      }
    } catch (_) {}
    return [];
  }

  async function getRankings(secretCode, limit = RANKING_DEFAULT_LIMIT) {
    const code = normalizeCode(secretCode);
    const safeLimit = clampRankingLimit(limit, RANKING_MAX_LIMIT);
    const gd = getGameDataRef();

    try {
      const res = await callRpc('api_ranking_top', {
        p_room: code,
        p_metric: 'power_score',
        p_limit: safeLimit
      });

      if (res?.ok && Array.isArray(res.rankings)) {
        return res.rankings.slice(0, safeLimit).map((r) => {
          const level = clampInt(r.level || 1, 1, MAX_CHARACTER_LEVEL);
          const exp = isMaxLevel(level) ? 0 : Math.max(0, Number(r.exp || 0));
          const expNeeded = gd?.getExpNeeded ? gd.getExpNeeded(level) : fallbackExpNeeded(level);
          const expPct = isMaxLevel(level)
            ? 100
            : Number(Math.min(100, (exp / Math.max(1, expNeeded)) * 100).toFixed(2));
          const classId = r.class_id || 'knight';
          const className = gd?.CLASSES?.[classId]?.name || CLASS_LABELS[classId] || '철갑기사';

          let weaponText = r.weapon_text || '맨손';
          if (r.weapon_item_id && gd?.EQUIP_TEMPLATES?.[r.weapon_item_id]) {
            const tplName = gd.EQUIP_TEMPLATES[r.weapon_item_id].name;
            const enh = Number(r.weapon_enhance || 0);
            weaponText = enh > 0 ? `+${enh} ${tplName}` : tplName;
          }

          const curVal = Number(r.cur || 0);

          return {
            nickname: r.name,
            name: r.name,
            classId,
            className,
            level,
            exp,
            expPct,
            alignment: Number(r.alignment ?? 500),
            gold: curVal,
            cur: curVal,
            weaponText,
            bossKills: 0,
            monstersKilled: 0,
            powerScore: Number(r.power_score || 0),
            ancientRelic: r.ancient_relic || r.ancientRelic || null,
            updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : 0
          };
        });
      }
    } catch (_) {}

    return [];
  }

  // ---- 공개 API 5: 전설 드롭 쿨다운 조회·획득 (서버 권위, 일시 10초 / 기존 UTC 1일 1회) ----
  function computeLegendaryWindow(nowMs = Date.now(), claimedAtMs = null) {
    const now = new Date(nowMs);
    const dayKey = now.toISOString().slice(0, 10);
    const cdMs = LEGENDARY_COOLDOWN_SECONDS * 1000;
    const baseMs = Number.isFinite(claimedAtMs) ? claimedAtMs : nowMs;
    const nextResetMs = baseMs + cdMs;
    const remainingSeconds = Math.max(
      0,
      Math.min(LEGENDARY_COOLDOWN_SECONDS, Math.ceil((nextResetMs - nowMs) / 1000))
    );
    return {
      dayKey,
      nowMs,
      nowIso: now.toISOString(),
      nextResetAt: new Date(nextResetMs).toISOString(),
      remainingSeconds
    };
  }

  function readLocalLegendaryClaim() {
    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(LOCAL_LEGENDARY_CLAIM_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function writeLocalLegendaryClaim(record) {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(LOCAL_LEGENDARY_CLAIM_KEY, JSON.stringify(record));
    } catch (_) {}
  }

  function normalizeCooldownPayload(raw, win, source = 'remote') {
    const claimedToday = Boolean(raw?.claimed_today);
    const canClaim =
      raw?.can_claim !== undefined ? Boolean(raw.can_claim) : !claimedToday;
    const nextResetAt = raw?.next_reset_at || win.nextResetAt;
    const remainingSeconds = claimedToday
      ? Math.max(1, Math.round(Number(raw?.remaining_seconds ?? win.remainingSeconds)))
      : 0;
    const lastItemId = raw?.last_item_id ?? null;
    const lastClaimedAt = raw?.last_claimed_at ?? null;

    return {
      ok: Boolean(raw?.ok ?? true),
      source,
      code: raw?.code || null,
      can_claim: canClaim,
      canClaim,
      claimed_today: claimedToday,
      claimedToday,
      last_item_id: lastItemId,
      lastItemId,
      last_claimed_at: lastClaimedAt,
      lastClaimedAt,
      next_reset_at: nextResetAt,
      nextResetAt,
      remaining_seconds: remainingSeconds,
      remainingSeconds
    };
  }

  async function getLegendaryCooldown() {
    readSessionStorage();
    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    const win = computeLegendaryWindow();

    if (activeToken) {
      try {
        const res = await callRpc('api_get_legendary_cooldown', {
          p_token: activeToken
        });
        if (res?.ok === false && res?.code === 'INVALID_SESSION') {
          clearSession();
        }
        return normalizeCooldownPayload(res, win, 'remote');
      } catch (err) {
        return {
          ok: false,
          source: 'remote',
          code: err?.code || 'NETWORK_ERROR',
          can_claim: false,
          canClaim: false,
          claimed_today: false,
          claimedToday: false,
          last_item_id: null,
          lastItemId: null,
          last_claimed_at: null,
          lastClaimedAt: null,
          next_reset_at: win.nextResetAt,
          nextResetAt: win.nextResetAt,
          remaining_seconds: 0,
          remainingSeconds: 0
        };
      }
    }

    // 오프라인/로컬 폴백 모드: LEGENDARY_COOLDOWN_SECONDS(10초) 슬라이딩 쿨다운 기준
    const localRec = readLocalLegendaryClaim();
    const lastMs = localRec?.claimedAt ? new Date(localRec.claimedAt).getTime() : NaN;
    const localWin = Number.isFinite(lastMs) ? computeLegendaryWindow(win.nowMs, lastMs) : null;
    const onCooldown = Boolean(localWin && localWin.remainingSeconds > 0);
    return normalizeCooldownPayload(
      {
        ok: true,
        can_claim: !onCooldown,
        claimed_today: onCooldown,
        last_item_id: onCooldown ? localRec.itemId || null : null,
        last_claimed_at: onCooldown ? localRec.claimedAt || null : null,
        next_reset_at: onCooldown ? localWin.nextResetAt : null,
        remaining_seconds: onCooldown ? localWin.remainingSeconds : 0
      },
      localWin || win,
      'local'
    );
  }

  async function claimLegendaryDrop(params = {}, maybeMonsterId = null) {
    const isStringArg = typeof params === 'string';
    const cleanItemId = String(
      isStringArg ? params : params?.itemId ?? params?.item_id ?? ''
    ).trim();
    const rawMonsterId = isStringArg
      ? maybeMonsterId
      : params?.monsterId ?? params?.monster_id ?? null;
    const cleanMonsterId =
      rawMonsterId && String(rawMonsterId).trim()
        ? String(rawMonsterId).trim()
        : null;

    const win = computeLegendaryWindow();
    if (!cleanItemId || !/^[a-z0-9_]+$/.test(cleanItemId)) {
      return {
        ok: false,
        source: 'validation',
        allowed: false,
        can_claim: false,
        canClaim: false,
        code: 'INVALID_ITEM_ID',
        reason: 'INVALID_ITEM_ID',
        next_reset_at: win.nextResetAt,
        nextResetAt: win.nextResetAt,
        remaining_seconds: 0,
        remainingSeconds: 0
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (activeToken) {
      try {
        const res = await callRpc('api_claim_legendary_drop', {
          p_item_id: cleanItemId,
          p_monster_id: cleanMonsterId,
          p_token: activeToken
        });
        if (res?.ok === false && res?.code === 'INVALID_SESSION') {
          clearSession();
        }
        const allowed = Boolean(res?.allowed);
        const remSec = Math.max(
          0,
          Math.round(Number(res?.remaining_seconds ?? win.remainingSeconds))
        );
        const nextResetAt = res?.next_reset_at || win.nextResetAt;
        return {
          ok: Boolean(res?.ok ?? false),
          source: 'remote',
          allowed,
          can_claim: Boolean(res?.can_claim ?? false),
          canClaim: Boolean(res?.can_claim ?? false),
          claimed_today: Boolean(res?.claimed_today ?? true),
          claimedToday: Boolean(res?.claimed_today ?? true),
          item_id: res?.item_id || (allowed ? cleanItemId : null),
          itemId: res?.item_id || (allowed ? cleanItemId : null),
          claimed_at: res?.claimed_at || null,
          claimedAt: res?.claimed_at || null,
          reason: res?.reason || res?.code || null,
          code: res?.code || null,
          last_item_id: res?.last_item_id || res?.item_id || null,
          lastItemId: res?.last_item_id || res?.item_id || null,
          last_claimed_at: res?.last_claimed_at || res?.claimed_at || null,
          lastClaimedAt: res?.last_claimed_at || res?.claimed_at || null,
          next_reset_at: nextResetAt,
          nextResetAt,
          remaining_seconds: remSec,
          remainingSeconds: remSec
        };
      } catch (err) {
        return {
          ok: false,
          source: 'remote',
          allowed: false,
          can_claim: false,
          canClaim: false,
          code: err?.code || 'NETWORK_ERROR',
          reason: 'NETWORK_ERROR',
          next_reset_at: win.nextResetAt,
          nextResetAt: win.nextResetAt,
          remaining_seconds: 0,
          remainingSeconds: 0
        };
      }
    }

    // 오프라인/로컬 폴백 모드에서만 로컬 LEGENDARY_COOLDOWN_SECONDS(10초) 제한 수행
    const localRec = readLocalLegendaryClaim();
    const lastMs = localRec?.claimedAt ? new Date(localRec.claimedAt).getTime() : NaN;
    const localWin = Number.isFinite(lastMs) ? computeLegendaryWindow(win.nowMs, lastMs) : null;
    if (localWin && localWin.remainingSeconds > 0) {
      return {
        ok: true,
        source: 'local',
        allowed: false,
        can_claim: false,
        canClaim: false,
        claimed_today: true,
        claimedToday: true,
        reason: 'DAILY_CAP_REACHED',
        last_item_id: localRec.itemId || null,
        lastItemId: localRec.itemId || null,
        last_claimed_at: localRec.claimedAt || null,
        lastClaimedAt: localRec.claimedAt || null,
        next_reset_at: localWin.nextResetAt,
        nextResetAt: localWin.nextResetAt,
        remaining_seconds: localWin.remainingSeconds,
        remainingSeconds: localWin.remainingSeconds
      };
    }

    writeLocalLegendaryClaim({
      dayKey: win.dayKey,
      itemId: cleanItemId,
      monsterId: cleanMonsterId,
      claimedAt: win.nowIso
    });

    return {
      ok: true,
      source: 'local',
      allowed: true,
      can_claim: false,
      canClaim: false,
      claimed_today: true,
      claimedToday: true,
      item_id: cleanItemId,
      itemId: cleanItemId,
      claimed_at: win.nowIso,
      claimedAt: win.nowIso,
      next_reset_at: win.nextResetAt,
      nextResetAt: win.nextResetAt,
      remaining_seconds: win.remainingSeconds,
      remainingSeconds: win.remainingSeconds
    };
  }

  // ---- 공개 API 6: 서버 권위 상점 대량 구매 (Phase 2: 1~999개) ----
  async function buyShopItem(itemId, qty = 1) {
    const cleanItemId = String(itemId || '').trim();
    const cleanQty = Math.floor(Number(qty));
    if (!cleanItemId || !/^[a-z0-9_]+$/.test(cleanItemId)) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_ITEM_ID',
        error: '유효하지 않은 상점 아이템입니다.'
      };
    }
    if (!Number.isInteger(cleanQty) || cleanQty < 1 || cleanQty > 999) {
      return {
        ok: false,
        source: 'validation',
        code: cleanQty > 999 ? 'QTY_LIMIT_EXCEEDED' : 'INVALID_QTY',
        error: '구매 수량은 1~999 사이의 정수여야 합니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: '서버 세션이 없습니다.'
      };
    }

    try {
      const res = await callRpc('api_shop_buy', {
        p_token: activeToken,
        p_item_id: cleanItemId,
        p_qty: cleanQty
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'SHOP_BUY_FAILED',
          error: res?.error || '상점 구매 처리에 실패했습니다.',
          cur: res?.cur,
          required_cur: res?.required_cur,
          max_qty: res?.max_qty,
          current_qty: res?.current_qty,
          max_stack: res?.max_stack,
          remaining_capacity: res?.remaining_capacity
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        item_id: res.item_id || cleanItemId,
        qty: Number(res.qty || cleanQty),
        base_unit_price: Number(res.base_unit_price ?? res.unit_price ?? 0),
        unit_price: Number(res.unit_price || 0),
        surcharge_bps: Number(res.surcharge_bps ?? 10000),
        surcharge_pct: Number(res.surcharge_pct ?? 0),
        surcharge_burned: Number(res.surcharge_burned ?? 0),
        alignment_score: res.alignment_score !== undefined ? Number(res.alignment_score) : undefined,
        alignment_grade: res.alignment_grade || undefined,
        total_cost: Number(res.total_cost || 0),
        before_cur: Number(res.before_cur ?? 0),
        cur: Number(res.cur ?? 0),
        stackable: Boolean(res.stackable),
        item_row_id: res.item_row_id ?? null,
        bag_slot: res.bag_slot ?? null,
        new_qty: Number(res.new_qty ?? cleanQty),
        max_stack: Number(res.max_stack ?? 9999)
      };
    } catch (err) {
      return {
        ok: false,
        source: 'remote',
        code: err?.code || 'NETWORK_ERROR',
        error: '서버 통신 오류로 상점 구매를 완료하지 못했습니다.'
      };
    }
  }

  // ---- 공개 API 7: 서버 권위 대장장이 철루 제작(api_craft_item) & 비전 각인서 습득(api_learn_skill_tome) ----
  async function craftItem(recipeId, qty = 1) {
    const cleanRecipeId = String(recipeId || '').trim();
    const cleanQty = Math.floor(Number(qty));
    if (!cleanRecipeId || !/^[a-z0-9_]+$/.test(cleanRecipeId)) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_RECIPE',
        error: '유효하지 않은 제작 레시피입니다.'
      };
    }
    if (!Number.isInteger(cleanQty) || cleanQty < 1 || cleanQty > 99) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_QTY',
        error: '제작 수량은 1~99 사이의 정수여야 합니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      showSaveAlertBanner('NO_SESSION', '서버 세션이 없어 제작을 진행할 수 없습니다. 다시 로그인해주세요.');
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: '서버 세션이 없어 제작을 진행할 수 없습니다.'
      };
    }

    try {
      const res = await callRpc('api_craft_item', {
        p_session_token: activeToken,
        p_recipe_id: cleanRecipeId,
        p_qty: cleanQty
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'CRAFT_FAILED',
          error: res?.error || '아이템 제작 처리에 실패했습니다.',
          cur: res?.cur,
          required_cur: res?.required_cur,
          missing_item_id: res?.missing_item_id,
          required_qty: res?.required_qty,
          owned_qty: res?.owned_qty
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        recipe_id: res.recipe_id || cleanRecipeId,
        qty: Number(res.qty || cleanQty),
        result_item_id: res.result_item_id,
        result_qty: Number(res.result_qty || cleanQty),
        stackable: Boolean(res.stackable),
        total_cost: Number(res.total_cost || 0),
        before_cur: Number(res.before_cur ?? 0),
        cur: Number(res.cur ?? 0),
        granted_row_id: res.granted_row_id ?? null,
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 제작 기능(api_craft_item)이 아직 배포되지 않았습니다. 운영자에게 최신 마이그레이션 적용을 요청해주세요.'
          : `서버와 통신할 수 없어 제작을 완료하지 못했습니다. 연결 상태를 확인해주세요.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  async function learnSkillTome(tomeItemId) {
    const cleanTomeId = String(tomeItemId || '').trim();
    if (!cleanTomeId || !/^[a-z0-9_]+$/.test(cleanTomeId)) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_TOME',
        error: '유효하지 않은 비전 각인서입니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      showSaveAlertBanner('NO_SESSION', '서버 세션이 없어 비전 각인서를 습득할 수 없습니다. 다시 로그인해주세요.');
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: '서버 세션이 없어 비전 각인서를 습득할 수 없습니다.'
      };
    }

    try {
      const res = await callRpc('api_learn_skill_tome', {
        p_session_token: activeToken,
        p_tome_item_id: cleanTomeId
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'LEARN_TOME_FAILED',
          error: res?.error || '비전 각인서 습득 처리에 실패했습니다.',
          skill_id: res?.skill_id || null,
          required_class: res?.required_class || null,
          required_level: res?.required_level || null,
          unlocked_skills: Array.isArray(res?.unlocked_skills)
            ? sanitizeUnlockedSkills(res.unlocked_skills)
            : null
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        tome_item_id: res.tome_item_id || cleanTomeId,
        skill_id: res.skill_id,
        unlocked_skills: sanitizeUnlockedSkills(res.unlocked_skills),
        cur: res.cur !== undefined ? Number(res.cur) : null,
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 비전 각인서 기능(api_learn_skill_tome)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
          : `서버와 통신할 수 없어 비전 각인서 습득을 완료하지 못했습니다. 연결 상태를 확인해주세요.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  // ---- 공개 API 8: 속삭임 섬 성소 속죄 기원(api_atone_alignment) 서버 권위 RPC (무증상 로컬 폴백 금지) ----
  async function atoneAlignment(steps = 1) {
    const cleanSteps = Math.floor(Number(steps));
    if (!Number.isInteger(cleanSteps) || cleanSteps < 1 || cleanSteps > 12) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_STEPS',
        error: '속죄 기원 단계는 1~12 사이의 정수여야 합니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      const msg = showSaveAlertBanner(
        'NO_SESSION',
        '서버 세션이 없어 속죄 기원을 진행할 수 없습니다. 다시 로그인해주세요.'
      );
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: msg
      };
    }

    try {
      const res = await callRpc('api_atone_alignment', {
        p_session_token: activeToken,
        p_steps: cleanSteps
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'ATONE_FAILED',
          error: res?.error || '속죄 기원 처리에 실패했습니다.',
          cur: res?.cur,
          required_cur: res?.required_cur,
          alignment_score: res?.alignment_score,
          grade: res?.grade
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        character_id: res.character_id || null,
        requested_steps: Number(res.requested_steps || cleanSteps),
        effective_steps: Number(res.effective_steps || cleanSteps),
        previous_score: Number(res.previous_score ?? 0),
        alignment_score: Number(res.alignment_score ?? 300),
        recovered_points: Number(res.recovered_points ?? 0),
        burned_cur: Number(res.burned_cur ?? 0),
        before_cur: Number(res.before_cur ?? 0),
        cur: Number(res.cur ?? 0),
        tier: res.tier || 'neutral',
        grade: res.grade || 'neutral',
        grade_label: res.grade_label || '중립',
        clears_chaos: Boolean(res.clears_chaos)
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 속죄 기원 기능(api_atone_alignment)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
          : `서버와 통신할 수 없어 속죄 기원을 완료하지 못했습니다. 연결 상태를 확인해주세요.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  // ---- 공개 API 9: 동행 계약석 4종 영구 해금(api_unlock_companion) 서버 권위 RPC (무증상 로컬 폴백 금지) ----
  async function unlockCompanion(contractItemId) {
    const cleanContractId = String(contractItemId || '').trim();
    if (!cleanContractId || !/^[a-z0-9_]+$/.test(cleanContractId)) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_CONTRACT',
        error: '유효하지 않은 동행 계약석입니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      const msg = showSaveAlertBanner(
        'NO_SESSION',
        '서버 세션이 없어 동행 계약석을 해금할 수 없습니다. 다시 로그인해주세요.'
      );
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: msg
      };
    }

    try {
      const res = await callRpc('api_unlock_companion', {
        p_session_token: activeToken,
        p_contract_item_id: cleanContractId
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      const gd = getGameDataRef();
      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'UNLOCK_COMPANION_FAILED',
          error: res?.error || '동행 계약석 해금 처리에 실패했습니다.',
          contract_item_id: res?.contract_item_id || cleanContractId,
          companion_id: res?.companion_id || null,
          unlocked_companions: Array.isArray(res?.unlocked_companions)
            ? sanitizeUnlockedCompanions(res.unlocked_companions, gd?.COMPANIONS_BY_ID)
            : null,
          active_companion_id: res?.active_companion_id ?? null
        };
      }

      hideSaveAlertBanner();
      const unlockedList = sanitizeUnlockedCompanions(res.unlocked_companions, gd?.COMPANIONS_BY_ID);
      return {
        ok: true,
        source: 'remote',
        contract_item_id: res.contract_item_id || cleanContractId,
        companion_id: res.companion_id,
        unlocked_companions: unlockedList,
        active_companion_id: normalizeActiveCompanionId(
          res.active_companion_id,
          unlockedList,
          gd?.COMPANIONS_BY_ID
        ),
        cur: res.cur !== undefined ? Number(res.cur) : null,
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 동행 해금 기능(api_unlock_companion)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
          : `서버와 통신할 수 없어 동행 계약석 해금을 완료하지 못했습니다. 연결 상태를 확인해주세요.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  // ---- 공개 API 10: 성소 각인전 20초 배치 점수 제출(api_submit_sanctuary_score) 및 성소 각인 확정(api_imprint_sanctuary) (무증상 로컬 폴백 금지) ----
  async function submitSanctuaryScore(cycleId, scoreDelta, batchKey) {
    const cleanCycleId = String(cycleId || '').trim();
    const cleanBatchKey = String(batchKey || '').trim();
    const cleanDelta = Math.floor(Number(scoreDelta) || 0);
    if (!/^sw_-?\d+$/.test(cleanCycleId)) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_CYCLE_ID',
        error: '유효하지 않은 성소 각인전 회차입니다.'
      };
    }
    if (cleanDelta <= 0) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SCORE_DELTA',
        error: '제출할 각인 점수가 없습니다.'
      };
    }
    if (cleanBatchKey.length < 3 || cleanBatchKey.length > 128) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_BATCH_KEY',
        error: '유효하지 않은 각인 배치 식별자입니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: '서버 세션이 없어 성소 각인 점수를 정산할 수 없습니다.'
      };
    }

    try {
      const res = await callRpc('api_submit_sanctuary_score', {
        p_session_token: activeToken,
        p_cycle_id: cleanCycleId,
        p_score_delta: cleanDelta,
        p_batch_key: cleanBatchKey
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'SANCTUARY_SCORE_FAILED',
          error: res?.error || '성소 각인 점수 정산에 실패했습니다.',
          server_cycle_id: res?.server_cycle_id || null,
          phase_id: res?.phase_id || null
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        duplicate_batch: Boolean(res.duplicate_batch),
        cycle_id: res.cycle_id || cleanCycleId,
        batch_key: res.batch_key || cleanBatchKey,
        guild_id: res.guild_id || null,
        guild_name: res.guild_name || '',
        applied_delta: Number(res.applied_delta ?? 0),
        capped: Boolean(res.capped),
        guild_score: Number(res.guild_score ?? 0),
        top_guilds: Array.isArray(res.top_guilds) ? res.top_guilds : []
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 성소 각인 점수 기능(api_submit_sanctuary_score)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
          : `서버와 통신할 수 없어 성소 각인 점수가 정산되지 않았습니다. 네트워크 상태를 확인해주세요.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  async function imprintSanctuary(cycleId) {
    const cleanCycleId = String(cycleId || '').trim();
    if (!/^sw_-?\d+$/.test(cleanCycleId)) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_CYCLE_ID',
        error: '유효하지 않은 성소 각인전 회차입니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      const msg = showSaveAlertBanner(
        'NO_SESSION',
        '서버 세션이 없어 성소 각인을 확정할 수 없습니다. 다시 로그인해주세요.'
      );
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: msg
      };
    }

    try {
      const res = await callRpc('api_imprint_sanctuary', {
        p_session_token: activeToken,
        p_cycle_id: cleanCycleId
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'IMPRINT_SANCTUARY_FAILED',
          error: res?.error || '성소 각인 확정에 실패했습니다.',
          guild_score: res?.guild_score,
          required_score: res?.required_score,
          distance: res?.distance
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        guild_id: res.guild_id || null,
        guild_name: res.guild_name || '',
        cycle_id: res.cycle_id || cleanCycleId,
        guild_score: Number(res.guild_score ?? 0),
        holder_until: res.holder_until || null,
        reward_granted: Boolean(res.reward_granted),
        reward_items: Array.isArray(res.reward_items) ? res.reward_items : [],
        notice_message: res.notice_message || ''
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 성소 각인 확정 기능(api_imprint_sanctuary)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
          : `서버와 통신할 수 없어 성소 각인 확정을 완료하지 못했습니다. 연결 상태를 확인해주세요.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  async function reforgeEquipAffix(targetPayload) {
    if (!targetPayload || typeof targetPayload !== 'object') {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_TARGET',
        error: '감정 재연마할 대상 장비 정보가 유효하지 않습니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      const msg = showSaveAlertBanner(
        'NO_SESSION',
        '서버 세션이 없어 감정 재연마를 진행할 수 없습니다. 다시 로그인해주세요.'
      );
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: msg
      };
    }

    try {
      const res = await callRpc('api_reforge_equip_affix', {
        p_session_token: activeToken,
        p_target: targetPayload
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'REFORGE_FAILED',
          error: res?.error || '장비 감정 재연마 처리에 실패했습니다.',
          required_cur: res?.required_cur,
          current_cur: res?.current_cur,
          material_id: res?.material_id,
          required_qty: res?.required_qty,
          owned_qty: res?.owned_qty
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        target_row_id: res.target_row_id ?? null,
        item_id: res.item_id || null,
        enhance: Number(res.enhance ?? 0),
        equipped: Boolean(res.equipped),
        equip_slot: res.equip_slot || null,
        bag_slot: res.bag_slot ?? null,
        rarity: res.rarity || 'common',
        previous_affix_id: normalizeEquipAffixId(res.previous_affix_id),
        previous_affix_tier: Number.isFinite(Number(res.previous_affix_tier))
          ? Number(res.previous_affix_tier)
          : null,
        new_affix_id: normalizeEquipAffixId(res.new_affix_id),
        new_affix_tier: Number.isFinite(Number(res.new_affix_tier))
          ? Number(res.new_affix_tier)
          : null,
        random_stats: sanitizeEquipRandomStats(res.random_stats, { identified: true }),
        cronia_cost: Number(res.cronia_cost ?? 0),
        materials: Array.isArray(res.materials) ? res.materials : [],
        before_cur: Number(res.before_cur ?? 0),
        cur: Number(res.cur ?? 0),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 감정 재연마 기능(api_reforge_equip_affix)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
          : `서버와 통신할 수 없어 감정 재연마를 완료하지 못했습니다. 연결 상태를 확인해주세요.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  // ---- 공개 API 13b: 서버 권위 미감정 영웅·전설 장비 감정 (Phase C28) ----
  async function identifyEquip(targetPayload) {
    if (!targetPayload || typeof targetPayload !== 'object') {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_TARGET',
        error: '감정할 대상 장비 정보가 유효하지 않습니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      const msg = showSaveAlertBanner(
        'NO_SESSION',
        '서버 세션이 없어 장비 감정을 진행할 수 없습니다. 다시 로그인해주세요.'
      );
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: msg
      };
    }

    try {
      const res = await callRpc('api_identify_equip', {
        p_session_token: activeToken,
        p_target: targetPayload
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'IDENTIFY_FAILED',
          error: res?.error || '장비 감정 처리에 실패했습니다.'
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        target_row_id: res.target_row_id ?? null,
        item_id: res.item_id || null,
        enhance: Number(res.enhance ?? 0),
        rarity: res.rarity || 'hero',
        identified: true,
        new_affix_id: normalizeEquipAffixId(res.new_affix_id),
        affix_tier: Number.isFinite(Number(res.affix_tier ?? res.random_stats?.affix_tier))
          ? Number(res.affix_tier ?? res.random_stats?.affix_tier)
          : 2,
        random_stats: sanitizeEquipRandomStats(
          res.random_stats ?? (res.affix_tier ? { affix_tier: res.affix_tier } : {}),
          { identified: true }
        ),
        scroll_remaining: Number(res.scroll_remaining ?? 0),
        cur: res.cur ?? null,
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 장비 감정 기능(api_identify_equip)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
          : `서버와 통신할 수 없어 장비 감정을 완료하지 못했습니다. 연결 상태를 확인해주세요.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  // ---- 공개 API 14: 서버 권위 장비 도감 영구 등록(소모) (Phase C20) ----
  async function registerEquipCollection(targetPayload = {}) {
    if (!targetPayload || typeof targetPayload !== 'object') {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_TARGET',
        error: '도감 등록 대상 정보가 유효하지 않습니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: '서버 세션이 없습니다.'
      };
    }

    try {
      const res = await callRpc('api_register_equip_collection', {
        p_session_token: activeToken,
        p_target: targetPayload
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'COLLECTION_REGISTER_FAILED',
          error: res?.error || '장비 도감 등록 처리에 실패했습니다.',
          required_enhance: res?.required_enhance,
          current_enhance: res?.current_enhance
        };
      }

      hideSaveAlertBanner();
      const gd = getGameDataRef();
      return {
        ok: true,
        source: 'remote',
        collection_key: res.collection_key || null,
        item_id: res.item_id || null,
        tier: res.tier || 'base',
        required_enhance: Number(res.required_enhance ?? 0),
        consumed_row_id: res.consumed_row_id ?? null,
        consumed_enhance: Number(res.consumed_enhance ?? 0),
        consumed_affix_id: normalizeEquipAffixId(res.consumed_affix_id),
        equip_collection: sanitizeEquipCollection(res.equip_collection, gd?.ITEMS),
        total_registered: Number(res.total_registered ?? 0),
        max_hp: Number(res.max_hp ?? 0),
        hp: Number(res.hp ?? 0),
        cur: Number(res.cur ?? 0),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 장비 수집 도감 기능(api_register_equip_collection)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
          : `서버와 통신할 수 없어 장비 도감 등록을 완료하지 못했습니다. 연결 상태를 확인해주세요.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  // ---- 공개 API 15: 서버 권위 무인 위탁 거래소 조회·등록·즉시구매·회수 (Phase C21) ----
  async function listMarketItems(limit = 80) {
    const cleanLim = Math.max(1, Math.min(120, Math.floor(Number(limit) || 80)));
    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: '서버 세션이 없습니다.'
      };
    }

    try {
      const res = await callRpc('api_market_list', {
        p_session_token: activeToken,
        p_limit: cleanLim
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'MARKET_LIST_FAILED',
          error: res?.error || '위탁 거래소 목록을 불러오지 못했습니다.'
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        character_id: res.character_id || null,
        room_code: res.room_code || 'main',
        listings: Array.isArray(res.listings) ? res.listings : [],
        my_listings: Array.isArray(res.my_listings) ? res.my_listings : [],
        active_listing_count: Number(res.active_listing_count ?? 0),
        max_active_listings: Number(res.max_active_listings ?? 8),
        fee_bps: Number(res.fee_bps ?? 500),
        is_sanctuary_holder: Boolean(res.is_sanctuary_holder),
        alignment_score: Number(res.alignment_score ?? 500),
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 위탁 거래소 기능(api_market_list)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
          : `서버와 통신할 수 없어 위탁 거래소 목록을 조회하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  async function registerMarketItem(itemPayload = {}, askPrice = 0) {
    const cleanPrice = Math.floor(Number(askPrice) || 0);
    if (!itemPayload || typeof itemPayload !== 'object' || !itemPayload.item_id) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_ITEM',
        error: '위탁 등록할 아이템 정보가 유효하지 않습니다.'
      };
    }
    if (cleanPrice < 10 || cleanPrice > 500000000) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_PRICE',
        error: '희망 판매가는 10 ~ 500,000,000 뎅 사이여야 합니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      const msg = showSaveAlertBanner(
        'NO_SESSION',
        '서버 세션이 없어 위탁 거래소에 물품을 등록할 수 없습니다.'
      );
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: msg
      };
    }

    try {
      const res = await callRpc('api_market_register', {
        p_session_token: activeToken,
        p_item: itemPayload,
        p_ask_price: cleanPrice
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'MARKET_REGISTER_FAILED',
          error: res?.error || '위탁 매물 등록에 실패했습니다.'
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        listing_id: res.listing_id || null,
        item_id: res.item_id || itemPayload.item_id,
        qty: Number(res.qty ?? 1),
        enhance: Number(res.enhance ?? 0),
        affix_id: normalizeEquipAffixId(res.affix_id),
        ask_price: Number(res.ask_price ?? cleanPrice),
        fee_bps: Number(res.fee_bps ?? 500),
        fee_cur: Number(res.fee_cur ?? 0),
        net_proceeds: Number(res.net_proceeds ?? cleanPrice),
        expires_at: res.expires_at || null,
        cur: Number(res.cur ?? 0),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 위탁 등록 기능(api_market_register)이 아직 배포되지 않았습니다.'
          : `서버와 통신할 수 없어 위탁 매물을 등록하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  async function buyMarketListing(listingId) {
    const cleanId = String(listingId || '').trim();
    if (!cleanId) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_LISTING',
        error: '유효하지 않은 매물 번호입니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      const msg = showSaveAlertBanner(
        'NO_SESSION',
        '서버 세션이 없어 위탁 매물을 구매할 수 없습니다.'
      );
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: msg
      };
    }

    try {
      const res = await callRpc('api_market_buy', {
        p_session_token: activeToken,
        p_listing_id: cleanId
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'MARKET_BUY_FAILED',
          error: res?.error || '위탁 매물 구매에 실패했습니다.',
          required_cur: res?.required_cur,
          current_cur: res?.current_cur
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        listing_id: res.listing_id || cleanId,
        seller_character_id: res.seller_character_id || null,
        seller_name: res.seller_name || '모험가',
        settlement_mail_id: res.settlement_mail_id || null,
        item_id: res.item_id || null,
        qty: Number(res.qty ?? 1),
        enhance: Number(res.enhance ?? 0),
        equip_slot: res.equip_slot || null,
        affix_id: normalizeEquipAffixId(res.affix_id),
        paid_cur: Number(res.paid_cur ?? 0),
        fee_burned: Number(res.fee_burned ?? 0),
        seller_net_proceeds: Number(res.seller_net_proceeds ?? 0),
        cur: Number(res.cur ?? 0),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 위탁 구매 기능(api_market_buy)이 아직 배포되지 않았습니다.'
          : `서버와 통신할 수 없어 위탁 매물 구매를 완료하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  async function cancelMarketListing(listingId) {
    const cleanId = String(listingId || '').trim();
    if (!cleanId) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_LISTING',
        error: '유효하지 않은 매물 번호입니다.'
      };
    }

    const activeToken = currentSession?.token || readSessionStorage()?.token || null;
    if (!activeToken) {
      const msg = showSaveAlertBanner(
        'NO_SESSION',
        '서버 세션이 없어 위탁 매물을 회수할 수 없습니다.'
      );
      return {
        ok: false,
        source: 'offline',
        code: 'NO_SESSION',
        error: msg
      };
    }

    try {
      const res = await callRpc('api_market_cancel', {
        p_session_token: activeToken,
        p_listing_id: cleanId
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'MARKET_CANCEL_FAILED',
          error: res?.error || '위탁 매물 회수에 실패했습니다.'
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        listing_id: res.listing_id || cleanId,
        status: res.status || 'cancelled',
        item_id: res.item_id || null,
        qty: Number(res.qty ?? 1),
        enhance: Number(res.enhance ?? 0),
        equip_slot: res.equip_slot || null,
        affix_id: normalizeEquipAffixId(res.affix_id),
        cur: Number(res.cur ?? 0),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const msg = showSaveAlertBanner(
        missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR',
        missingRpc
          ? '서버 DB에 위탁 회수 기능(api_market_cancel)이 아직 배포되지 않았습니다.'
          : `서버와 통신할 수 없어 위탁 매물을 회수하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`
      );
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: msg
      };
    }
  }

  // ---- 공개 API 16: 서버 권위 캐릭터 비밀번호(4자리 PIN) 변경 (Phase C22) ----
  async function changeCharacterPin({
    currentPin = '',
    newPin = '',
    confirmPin = '',
    roomCode = '',
    nickname = '',
    useSession = true
  } = {}) {
    const cleanCur = String(currentPin ?? '').trim();
    const cleanNew = String(newPin ?? '').trim();
    const cleanConfirm = confirmPin !== undefined ? String(confirmPin ?? '').trim() : cleanNew;
    const cleanRoom = roomCode ? normalizeCode(roomCode) : '';
    const cleanName = String(nickname ?? '').trim();
    const activeToken = useSession
      ? currentSession?.token || readSessionStorage()?.token || null
      : null;

    if (!activeToken) {
      if (useSession && !cleanRoom && !cleanName) {
        const msg = showSaveAlertBanner(
          'NO_SESSION',
          '서버 세션이 없어 비밀번호(PIN)를 변경할 수 없습니다. 다시 로그인해주세요.'
        );
        return {
          ok: false,
          source: 'offline',
          code: 'NO_SESSION',
          error: msg
        };
      }
      if (cleanRoom.length < 2 || cleanRoom.length > 16) {
        return {
          ok: false,
          source: 'validation',
          code: 'INVALID_ROOM',
          error: '월드 비밀코드를 2~16자로 입력해주세요.'
        };
      }
      if (cleanName.length < 2 || cleanName.length > 10) {
        return {
          ok: false,
          source: 'validation',
          code: 'INVALID_NAME',
          error: '비밀번호를 변경할 캐릭터 이름(2~10자)을 입력해주세요.'
        };
      }
    }

    if (!/^\d{4}$/.test(cleanCur)) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_CURRENT_PIN',
        error: '현재 비밀번호(숫자 4자리 PIN)를 정확히 입력해주세요.'
      };
    }
    if (!/^\d{4}$/.test(cleanNew)) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_NEW_PIN',
        error: '새 비밀번호는 숫자 4자리로 입력해주세요.'
      };
    }
    if (cleanNew !== cleanConfirm) {
      return {
        ok: false,
        source: 'validation',
        code: 'CONFIRM_MISMATCH',
        error: '새 비밀번호와 새 비밀번호 확인이 일치하지 않습니다.'
      };
    }
    if (cleanNew === cleanCur) {
      return {
        ok: false,
        source: 'validation',
        code: 'SAME_PIN',
        error: '새 비밀번호는 현재 비밀번호와 다른 4자리 숫자로 입력해주세요.'
      };
    }

    try {
      const res = await callRpc('api_change_character_pin', {
        p_current_pin: cleanCur,
        p_new_pin: cleanNew,
        p_session_token: activeToken || null,
        p_room: activeToken ? null : cleanRoom,
        p_name: activeToken ? null : cleanName
      });

      if (activeToken && res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'PIN_CHANGE_FAILED',
          attemptsLeft: res?.attempts_left,
          retryAfterSec: res?.retry_after_sec,
          error: res?.error || '비밀번호(PIN) 변경에 실패했습니다.'
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        character_id: res.character_id || null,
        character_name: res.character_name || cleanName || null,
        room_code: res.room_code || cleanRoom || null,
        mode: res.mode || (activeToken ? 'session' : 'login_gate'),
        changed_at: res.changed_at || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const errMsg = missingRpc
        ? '서버 DB에 비밀번호 변경 기능(api_change_character_pin)이 아직 배포되지 않았습니다. 최신 마이그레이션 적용 상태를 확인해주세요.'
        : `서버와 통신할 수 없어 비밀번호 변경을 완료하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`;
      if (activeToken) {
        showSaveAlertBanner(missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', errMsg);
      }
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: errMsg
      };
    }
  }

  // ---- 공개 API 16: 증명의 탑 단계 클리어·주간 정산·랭킹 서버 권위 RPC ----
  async function completeProofTowerStage({ stage, elapsedMs } = {}) {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      showSaveAlertBanner('INVALID_SESSION', '');
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '세션이 만료되었거나 로그인되어 있지 않습니다.'
      };
    }
    const cleanStage = Math.floor(Number(stage) || 0);
    if (cleanStage < 1 || cleanStage > PROOF_TOWER_MAX_STAGE) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_STAGE',
        error: `유효하지 않은 증명의 탑 단계(1~${PROOF_TOWER_MAX_STAGE}단계)입니다.`
      };
    }
    const cleanElapsed = Math.max(PROOF_TOWER_MIN_VALID_CLEAR_MS, Math.round(Number(elapsedMs) || 0));

    try {
      const res = await callRpc('api_proof_tower_complete', {
        p_session_token: token,
        p_stage: cleanStage,
        p_elapsed_ms: cleanElapsed
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'PROOF_TOWER_COMPLETE_FAILED',
          error: res?.error || '증명의 탑 클리어 보상 정산에 실패했습니다.'
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        stage: Number(res.stage || cleanStage),
        elapsed_ms: Number(res.elapsed_ms || cleanElapsed),
        best_ms: Number(res.best_ms || cleanElapsed),
        first_clear: Boolean(res.first_clear),
        season_gate_claimed: Boolean(res.season_gate_claimed),
        season_bonus_cur: Number(res.season_bonus_cur || 0),
        season_cycle_id: res.season_cycle_id || null,
        season_affix_id: res.season_affix_id || null,
        is_new_record: Boolean(res.is_new_record),
        is_new_season_record: Boolean(res.is_new_season_record),
        reward_cur: Number(res.reward_cur || 0),
        reward_items: Array.isArray(res.reward_items) ? res.reward_items : [],
        cur: Number(res.cur ?? 0),
        proof_tower: sanitizeProofTowerProgress(res.proof_tower),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        synced_at: res.synced_at || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const errMsg = missingRpc
        ? '서버 DB에 증명의 탑 정산 기능(api_proof_tower_complete)이 아직 배포되지 않았습니다.'
        : `서버와 통신할 수 없어 증명의 탑 클리어 정산을 완료하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`;
      showSaveAlertBanner(missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', errMsg);
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: errMsg
      };
    }
  }

  async function claimProofTowerWeekly() {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      showSaveAlertBanner('INVALID_SESSION', '');
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '세션이 만료되었거나 로그인되어 있지 않습니다.'
      };
    }

    try {
      const res = await callRpc('api_proof_tower_claim_weekly', {
        p_session_token: token
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'PROOF_TOWER_WEEKLY_FAILED',
          cycle_id: res?.cycle_id || null,
          error: res?.error || '증명의 탑 주간 도달 보상 수령에 실패했습니다.'
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        cycle_id: res.cycle_id || null,
        highest_stage: Number(res.highest_stage || 0),
        reward_cur: Number(res.reward_cur || 0),
        reward_items: Array.isArray(res.reward_items) ? res.reward_items : [],
        cur: Number(res.cur ?? 0),
        proof_tower: sanitizeProofTowerProgress(res.proof_tower),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        synced_at: res.synced_at || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const errMsg = missingRpc
        ? '서버 DB에 증명의 탑 주간 정산 기능(api_proof_tower_claim_weekly)이 아직 배포되지 않았습니다.'
        : `서버와 통신할 수 없어 주간 정산 보상을 수령하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`;
      showSaveAlertBanner(missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', errMsg);
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: errMsg
      };
    }
  }

  async function getProofTowerRankings(limit = 20) {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        rankings: [],
        error: '로그인이 필요합니다.'
      };
    }
    const cleanLimit = clampRankingLimit(limit, RANKING_MAX_LIMIT);

    try {
      const res = await callRpc('api_proof_tower_rankings', {
        p_session_token: token,
        p_limit: cleanLimit
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'PROOF_TOWER_RANKING_FAILED',
          rankings: [],
          error: res?.error || '증명의 탑 랭킹을 불러오지 못했습니다.'
        };
      }

      return {
        ok: true,
        source: 'remote',
        room_code: res.room_code || sess.roomCode || DEFAULT_SECRET_CODE,
        week_cycle_id: res.week_cycle_id || null,
        season_affix_id: res.season_affix_id || null,
        week_remaining_sec: Number(res.week_remaining_sec ?? 0),
        my_proof_tower: sanitizeProofTowerProgress(res.my_proof_tower),
        rankings: Array.isArray(res.rankings) ? res.rankings : [],
        season_rankings: Array.isArray(res.season_rankings) ? res.season_rankings : [],
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        rankings: [],
        error: missingRpc
          ? '서버 DB에 증명의 탑 랭킹 기능(api_proof_tower_rankings)이 아직 배포되지 않았습니다.'
          : '서버와 통신할 수 없어 증명의 탑 랭킹을 불러오지 못했습니다.'
      };
    }
  }

  async function executeGmAction(action, payload = {}) {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      return {
        ok: false,
        code: 'INVALID_SESSION',
        error: '활성 세션이 없습니다. 다시 로그인해주세요.'
      };
    }
    const cleanAction = String(action || '').trim().toLowerCase();
    if (!cleanAction) {
      return {
        ok: false,
        code: 'INVALID_ACTION',
        error: '실행할 운영자 명령이 지정되지 않았습니다.'
      };
    }
    try {
      const res = await callRpc('api_gm_action', {
        p_session_token: token,
        p_action: cleanAction,
        p_payload: payload && typeof payload === 'object' ? payload : {}
      });
      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }
      if (!res || res.ok !== true) {
        return {
          ok: false,
          code: res?.code || 'GM_ACTION_FAILED',
          error: res?.error || '운영자 명령 실행에 실패했습니다.'
        };
      }
      return res;
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      return {
        ok: false,
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: missingRpc
          ? '서버 DB에 운영자 전용 RPC(api_gm_action)가 아직 배포되지 않았습니다.'
          : (err?.message || '서버와 통신할 수 없어 운영자 명령을 실행하지 못했습니다.')
      };
    }
  }

  async function imprintAncientRelic(relicId, pendingEarnedExp = null) {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      showSaveAlertBanner('INVALID_SESSION', '');
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '세션이 만료되었거나 로그인되어 있지 않습니다.'
      };
    }
    const cleanRelicId = String(relicId || '').trim().toLowerCase();
    const cleanPending =
      pendingEarnedExp !== null && pendingEarnedExp !== undefined && Number.isFinite(Number(pendingEarnedExp))
        ? Math.max(0, Math.floor(Number(pendingEarnedExp)))
        : null;

    try {
      const res = await callRpc('api_imprint_ancient_relic', {
        p_session_token: token,
        p_relic_id: cleanRelicId,
        p_pending_earned_exp: cleanPending
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'RELIC_IMPRINT_FAILED',
          error: res?.error || '고대 유물 각인 처리에 실패했습니다.'
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        relic_id: res.relic_id || cleanRelicId,
        before_rank: Number(res.before_rank ?? 0),
        new_rank: Number(res.new_rank ?? 1),
        exp_cost: Number(res.exp_cost ?? 0),
        cronia_cost: Number(res.cronia_cost ?? 0),
        cur: Number(res.cur ?? 0),
        hp: Number(res.hp ?? 0),
        max_hp: Number(res.max_hp ?? 0),
        power_score: Number(res.power_score ?? 120),
        ancient_relic: sanitizeAncientRelicState(res.ancient_relic),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const errMsg = missingRpc
        ? '서버 DB에 고대 유물 각인 기능(api_imprint_ancient_relic)이 아직 배포되지 않았습니다.'
        : `서버와 통신할 수 없어 고대 유물 각인을 완료하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`;
      showSaveAlertBanner(missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', errMsg);
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: errMsg
      };
    }
  }

  async function awakenEquipmentSlot(slot) {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      showSaveAlertBanner('INVALID_SESSION', '');
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '세션이 만료되었거나 로그인되어 있지 않습니다.'
      };
    }
    const cleanSlot = String(slot || '').trim().toLowerCase();

    try {
      const res = await callRpc('api_awaken_equipment_slot', {
        p_session_token: token,
        p_slot: cleanSlot
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'SLOT_AWAKEN_FAILED',
          error: res?.error || '장비 슬롯 각성 처리에 실패했습니다.'
        };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        slot: res.slot || cleanSlot,
        before_star: Number(res.before_star ?? 0),
        new_star: Number(res.new_star ?? 1),
        cronia_cost: Number(res.cronia_cost ?? 0),
        cur: Number(res.cur ?? 0),
        hp: Number(res.hp ?? 0),
        max_hp: Number(res.max_hp ?? 0),
        power_score: Number(res.power_score ?? 120),
        ancient_relic: sanitizeAncientRelicState(res.ancient_relic),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const errMsg = missingRpc
        ? '서버 DB에 장비 각성 기능(api_awaken_equipment_slot)이 아직 배포되지 않았습니다.'
        : `서버와 통신할 수 없어 장비 각성을 완료하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`;
      showSaveAlertBanner(missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', errMsg);
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: errMsg
      };
    }
  }

  // ---- 공개 API 18: 심연의 균열 토벌전 클리어 정산 및 토벌 랭킹 서버 권위 RPC ----
  async function completeAbyssRiftRaid(tierOrOpts, clearMsArg = null) {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      showSaveAlertBanner('INVALID_SESSION', '');
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '세션이 만료되었거나 로그인되어 있지 않습니다.'
      };
    }
    const rawTier =
      typeof tierOrOpts === 'object' && tierOrOpts !== null ? tierOrOpts.tier : tierOrOpts;
    const rawClearMs =
      typeof tierOrOpts === 'object' && tierOrOpts !== null
        ? tierOrOpts.clearMs ?? tierOrOpts.elapsedMs
        : clearMsArg;

    const cleanTier = Math.floor(Number(rawTier) || 0);
    if (cleanTier < 1 || cleanTier > ABYSS_RIFT_MAX_TIER) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_TIER',
        error: '유효하지 않은 심연의 균열 티어(1~4티어)입니다.'
      };
    }
    const cleanMs = Math.max(
      ABYSS_RIFT_MIN_VALID_CLEAR_MS,
      Math.round(Number(rawClearMs) || 0)
    );

    try {
      const res = await callRpc('api_abyss_rift_complete', {
        p_session_token: token,
        p_tier: cleanTier,
        p_clear_ms: cleanMs
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'ABYSS_RIFT_COMPLETE_FAILED',
          error: res?.error || '심연의 균열 토벌 보상 정산에 실패했습니다.'
        };
      }

      invalidateSyncedItemsCache();
      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        tier: Number(res.tier || cleanTier),
        clear_ms: Number(res.clear_ms || cleanMs),
        best_ms: Number(res.best_ms || cleanMs),
        party_count: Math.max(1, Number(res.party_count || 1)),
        bonus_pct: Math.max(100, Number(res.bonus_pct || 100)),
        reward_type: String(res.reward_type || 'weekly_full'),
        first_clear: Boolean(res.first_clear),
        is_new_record: Boolean(res.is_new_record),
        reward_cur: Number(res.reward_cur || 0),
        reward_items: Array.isArray(res.reward_items) ? res.reward_items : [],
        weekly_epoch: res.weekly_epoch || null,
        weekly_clears: Number(res.weekly_clears ?? 0),
        weekly_remaining: Number(res.weekly_remaining ?? 0),
        cur: Number(res.cur ?? 0),
        abyss_rift: sanitizeAbyssRiftProgress(res.abyss_rift),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const errMsg = missingRpc
        ? '서버 DB에 심연의 균열 토벌 정산 기능(api_abyss_rift_complete)이 아직 배포되지 않았습니다.'
        : `서버와 통신할 수 없어 심연의 균열 토벌 정산을 완료하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`;
      showSaveAlertBanner(missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', errMsg);
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: errMsg
      };
    }
  }

  async function fetchAbyssRiftRankings(limit = 20) {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        rankings: [],
        error: '로그인이 필요합니다.'
      };
    }
    const cleanLimit = clampRankingLimit(limit, RANKING_MAX_LIMIT);

    try {
      const res = await callRpc('api_abyss_rift_rankings', {
        p_session_token: token,
        p_limit: cleanLimit
      });

      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }

      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'ABYSS_RIFT_RANKING_FAILED',
          rankings: [],
          error: res?.error || '심연의 균열 토벌 랭킹을 불러오지 못했습니다.'
        };
      }

      return {
        ok: true,
        source: 'remote',
        room_code: res.room_code || sess.roomCode || DEFAULT_SECRET_CODE,
        weekly_epoch: res.weekly_epoch || null,
        week_remaining_sec: Number(res.week_remaining_sec ?? 0),
        my_abyss_rift: sanitizeAbyssRiftProgress(res.my_abyss_rift),
        rankings: Array.isArray(res.rankings) ? res.rankings : [],
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        rankings: [],
        error: missingRpc
          ? '서버 DB에 심연의 균열 랭킹 기능(api_abyss_rift_rankings)이 아직 배포되지 않았습니다.'
          : '서버와 통신할 수 없어 심연의 균열 랭킹을 불러오지 못했습니다.'
      };
    }
  }

  // ---- 공개 API 19: 월드 보스 공허 침공 (상태 조회 · 강습 정산 · 종료 창 정산 수령) 서버 권위 RPC ----
  async function fetchWorldBossStatus() {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '로그인이 필요합니다.'
      };
    }
    try {
      const res = await callRpc('api_world_boss_status', { p_session_token: token });
      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }
      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'WORLD_BOSS_STATUS_FAILED',
          error: res?.error || '월드 보스 현황을 불러오지 못했습니다.'
        };
      }
      return {
        ok: true,
        source: 'remote',
        room_code: res.room_code || sess.roomCode || DEFAULT_SECRET_CODE,
        window: res.window && typeof res.window === 'object' ? res.window : null,
        rankings: Array.isArray(res.rankings) ? res.rankings : [],
        previous: res.previous && typeof res.previous === 'object' ? res.previous : null,
        world_boss: sanitizeWorldBossProgress(res.world_boss),
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: missingRpc
          ? '서버 DB에 월드 보스 기능(api_world_boss_status)이 아직 배포되지 않았습니다.'
          : '서버와 통신할 수 없어 월드 보스 현황을 불러오지 못했습니다.'
      };
    }
  }

  async function strikeWorldBoss(damageArg, elapsedMsArg) {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      showSaveAlertBanner('INVALID_SESSION', '');
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '세션이 만료되었거나 로그인되어 있지 않습니다.'
      };
    }
    const cleanElapsed = Math.min(
      WORLD_BOSS_MAX_VALID_STRIKE_MS,
      Math.max(WORLD_BOSS_MIN_VALID_STRIKE_MS, Math.round(Number(elapsedMsArg) || 0))
    );
    const cleanDamage = Math.max(0, Math.floor(Number(damageArg) || 0));
    try {
      const res = await callRpc('api_world_boss_strike', {
        p_session_token: token,
        p_damage: cleanDamage,
        p_elapsed_ms: cleanElapsed
      });
      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }
      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'WORLD_BOSS_STRIKE_FAILED',
          error: res?.error || '월드 보스 강습 정산에 실패했습니다.'
        };
      }
      invalidateSyncedItemsCache();
      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        window_idx: Number(res.window_idx ?? 0),
        boss_idx: Number(res.boss_idx ?? 0),
        boss_name: String(res.boss_name || ''),
        raw_damage: Number(res.raw_damage ?? cleanDamage),
        damage: Number(res.damage ?? 0),
        max_damage: Number(res.max_damage ?? 0),
        clamped: Boolean(res.clamped),
        elapsed_ms: Number(res.elapsed_ms ?? cleanElapsed),
        first_strike_of_window: Boolean(res.first_strike_of_window),
        my_damage: Number(res.my_damage ?? 0),
        my_strikes: Number(res.my_strikes ?? 0),
        strikes_left: Number(res.strikes_left ?? 0),
        best_strike: Number(res.best_strike ?? 0),
        pool_hp: Number(res.pool_hp ?? 0),
        pool_damage: Number(res.pool_damage ?? 0),
        defeated: Boolean(res.defeated),
        defeated_now: Boolean(res.defeated_now),
        reward_cur: Number(res.reward_cur || 0),
        reward_items: Array.isArray(res.reward_items) ? res.reward_items : [],
        items_skipped: Boolean(res.items_skipped),
        auto_settlement:
          res.auto_settlement && typeof res.auto_settlement === 'object' ? res.auto_settlement : null,
        cur: Number(res.cur ?? 0),
        world_boss: sanitizeWorldBossProgress(res.world_boss),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const errMsg = missingRpc
        ? '서버 DB에 월드 보스 강습 정산 기능(api_world_boss_strike)이 아직 배포되지 않았습니다.'
        : `서버와 통신할 수 없어 월드 보스 강습 정산을 완료하지 못했습니다.${err?.status ? ` (HTTP ${err.status})` : ''}`;
      showSaveAlertBanner(missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', errMsg);
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: errMsg
      };
    }
  }

  async function claimWorldBossSettlement() {
    const sess = getSession();
    const token = String(sess?.token || '').trim();
    if (!token) {
      showSaveAlertBanner('INVALID_SESSION', '');
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '세션이 만료되었거나 로그인되어 있지 않습니다.'
      };
    }
    try {
      const res = await callRpc('api_world_boss_claim', { p_session_token: token });
      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }
      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'WORLD_BOSS_CLAIM_FAILED',
          error: res?.error || '월드 보스 정산 수령에 실패했습니다.'
        };
      }
      invalidateSyncedItemsCache();
      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        window_idx: Number(res.window_idx ?? 0),
        boss_idx: Number(res.boss_idx ?? 0),
        boss_name: String(res.boss_name || ''),
        damage: Number(res.damage ?? 0),
        pool_hp: Number(res.pool_hp ?? 0),
        pool_damage: Number(res.pool_damage ?? 0),
        defeated: Boolean(res.defeated),
        eligible: Boolean(res.eligible),
        rank: Number(res.rank ?? 0),
        rank_tier: res.rank_tier || null,
        reward_cur: Number(res.reward_cur || 0),
        reward_items: Array.isArray(res.reward_items) ? res.reward_items : [],
        cur: Number(res.cur ?? 0),
        world_boss: sanitizeWorldBossProgress(res.world_boss),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
      const errMsg = missingRpc
        ? '서버 DB에 월드 보스 정산 기능(api_world_boss_claim)이 아직 배포되지 않았습니다.'
        : '서버와 통신할 수 없어 월드 보스 정산을 수령하지 못했습니다.';
      showSaveAlertBanner(missingRpc ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', errMsg);
      return {
        ok: false,
        source: 'remote',
        code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
        error: errMsg
      };
    }
  }

  // ---- 공개 API 20: 결의단 성소 방어전 & 성소 지하 비밀 던전 (상태 조회 · 출정 정산 · 창 정산 수령) 서버 권위 RPC ----
  function siegeSessionToken() {
    return String(getSession()?.token || '').trim();
  }

  function siegeRpcErrorResult(err, label) {
    const missingRpc = err?.status === 404 || err?.code === 'PGRST202';
    const errMsg = missingRpc
      ? `서버 DB에 ${label} 기능이 아직 배포되지 않았습니다.`
      : `서버와 통신할 수 없어 ${label} 요청을 처리하지 못했습니다.`;
    return {
      ok: false,
      source: 'remote',
      code: missingRpc ? 'RPC_NOT_DEPLOYED' : (err?.code || 'NETWORK_ERROR'),
      error: errMsg
    };
  }

  async function fetchSanctuarySiegeStatus() {
    const token = siegeSessionToken();
    if (!token) {
      return { ok: false, source: 'validation', code: 'INVALID_SESSION', error: '로그인이 필요합니다.' };
    }
    try {
      const res = await callRpc('api_sanctuary_siege_status', { p_session_token: token });
      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }
      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'SANCTUARY_SIEGE_STATUS_FAILED',
          error: res?.error || '성소 방어전 현황을 불러오지 못했습니다.'
        };
      }
      return {
        ok: true,
        source: 'remote',
        room_code: res.room_code || getSession()?.roomCode || DEFAULT_SECRET_CODE,
        guild: res.guild && typeof res.guild === 'object' ? res.guild : null,
        window: res.window && typeof res.window === 'object' ? res.window : null,
        rankings: Array.isArray(res.rankings) ? res.rankings : [],
        previous: res.previous && typeof res.previous === 'object' ? res.previous : null,
        undercroft: res.undercroft && typeof res.undercroft === 'object' ? res.undercroft : null,
        sanctuary_siege: sanitizeSanctuarySiegeProgress(res.sanctuary_siege),
        server_time: res.server_time || null
      };
    } catch (err) {
      return siegeRpcErrorResult(err, '성소 방어전(api_sanctuary_siege_status)');
    }
  }

  async function strikeSanctuarySiege(modeArg, floorArg, damageArg, elapsedMsArg) {
    const token = siegeSessionToken();
    if (!token) {
      showSaveAlertBanner('INVALID_SESSION', '');
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '세션이 만료되었거나 로그인되어 있지 않습니다.'
      };
    }
    const mode = modeArg === 'undercroft' ? 'undercroft' : 'defense';
    const floor = mode === 'undercroft' ? Math.max(1, Math.min(4, Math.floor(Number(floorArg) || 1))) : 0;
    const maxMs =
      mode === 'undercroft'
        ? (getUndercroftFloorSpec(floor)?.timeSec || 100) * 1000 + SIEGE_UNDERCROFT_TIME_GRACE_MS
        : SIEGE_DEFENSE_MAX_VALID_MS;
    const minMs = mode === 'undercroft' ? SIEGE_UNDERCROFT_MIN_VALID_MS : SIEGE_DEFENSE_MIN_VALID_MS;
    const cleanElapsed = Math.min(maxMs, Math.max(minMs, Math.round(Number(elapsedMsArg) || 0)));
    const cleanDamage = Math.max(0, Math.floor(Number(damageArg) || 0));
    try {
      const res = await callRpc('api_sanctuary_siege_strike', {
        p_session_token: token,
        p_mode: mode,
        p_floor: floor,
        p_damage: cleanDamage,
        p_elapsed_ms: cleanElapsed
      });
      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }
      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'SANCTUARY_SIEGE_STRIKE_FAILED',
          error: res?.error || '성소 출정 정산에 실패했습니다.'
        };
      }
      invalidateSyncedItemsCache();
      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        mode: String(res.mode || mode),
        window_idx: Number(res.window_idx ?? 0),
        raider_idx: Number(res.raider_idx ?? 0),
        raider_name: String(res.raider_name || ''),
        floor: Number(res.floor ?? floor),
        floor_name: String(res.floor_name || ''),
        cleared: Boolean(res.cleared),
        raw_damage: Number(res.raw_damage ?? cleanDamage),
        damage: Number(res.damage ?? 0),
        max_damage: Number(res.max_damage ?? 0),
        clamped: Boolean(res.clamped),
        elapsed_ms: Number(res.elapsed_ms ?? cleanElapsed),
        first_strike_of_window: Boolean(res.first_strike_of_window),
        my_damage: Number(res.my_damage ?? 0),
        my_strikes: Number(res.my_strikes ?? 0),
        strikes_left: Number(res.strikes_left ?? 0),
        best_strike: Number(res.best_strike ?? 0),
        pool_hp: Number(res.pool_hp ?? 0),
        pool_damage: Number(res.pool_damage ?? 0),
        success: Boolean(res.success),
        success_now: Boolean(res.success_now),
        keys: Number(res.keys ?? 0),
        uc_mask: Number(res.uc_mask ?? 0),
        reward_cur: Number(res.reward_cur || 0),
        reward_items: Array.isArray(res.reward_items) ? res.reward_items : [],
        items_skipped: Boolean(res.items_skipped),
        cur: Number(res.cur ?? 0),
        sanctuary_siege: sanitizeSanctuarySiegeProgress(res.sanctuary_siege),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const out = siegeRpcErrorResult(err, '성소 출정 정산(api_sanctuary_siege_strike)');
      showSaveAlertBanner(out.code === 'RPC_NOT_DEPLOYED' ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', out.error);
      return out;
    }
  }

  async function claimSanctuarySiegeSettlement() {
    const token = siegeSessionToken();
    if (!token) {
      showSaveAlertBanner('INVALID_SESSION', '');
      return {
        ok: false,
        source: 'validation',
        code: 'INVALID_SESSION',
        error: '세션이 만료되었거나 로그인되어 있지 않습니다.'
      };
    }
    try {
      const res = await callRpc('api_sanctuary_siege_claim', { p_session_token: token });
      if (res?.ok === false && res?.code === 'INVALID_SESSION') {
        clearSession();
        showSaveAlertBanner('INVALID_SESSION', '');
      }
      if (!res || res.ok !== true) {
        return {
          ok: false,
          source: 'remote',
          code: res?.code || 'SANCTUARY_SIEGE_CLAIM_FAILED',
          error: res?.error || '성소 방어전 정산 수령에 실패했습니다.'
        };
      }
      invalidateSyncedItemsCache();
      hideSaveAlertBanner();
      return {
        ok: true,
        source: 'remote',
        window_idx: Number(res.window_idx ?? 0),
        raider_idx: Number(res.raider_idx ?? 0),
        raider_name: String(res.raider_name || ''),
        damage: Number(res.damage ?? 0),
        pool_hp: Number(res.pool_hp ?? 0),
        pool_damage: Number(res.pool_damage ?? 0),
        success: Boolean(res.success),
        eligible: Boolean(res.eligible),
        rank: Number(res.rank ?? 0),
        rank_tier: res.rank_tier || null,
        reward_cur: Number(res.reward_cur || 0),
        reward_items: Array.isArray(res.reward_items) ? res.reward_items : [],
        reward_keys: Number(res.reward_keys || 0),
        keys: Number(res.keys ?? 0),
        cur: Number(res.cur ?? 0),
        sanctuary_siege: sanitizeSanctuarySiegeProgress(res.sanctuary_siege),
        items: Array.isArray(res.items) ? res.items : null,
        warehouse: Array.isArray(res.warehouse) ? res.warehouse : null,
        server_time: res.server_time || null
      };
    } catch (err) {
      const out = siegeRpcErrorResult(err, '성소 방어전 정산(api_sanctuary_siege_claim)');
      showSaveAlertBanner(out.code === 'RPC_NOT_DEPLOYED' ? 'RPC_NOT_DEPLOYED' : 'NETWORK_ERROR', out.error);
      return out;
    }
  }

  return {
    MAX_CHARACTER_LEVEL,
    MAX_PLAYERS_PER_ROOM,
    RANKING_MAX_LIMIT,
    DEFAULT_SECRET_CODE,
    getSession,
    setSession,
    clearSession,
    getActiveCount,
    getRoomCapacityAsync,
    getRegisteredCount,
    getRegisteredCountAsync,
    peekCharacter,
    peekCharacterAsync,
    loadGame,
    saveGame,
    waitForPendingSaves,
    hasPendingSaves,
    invalidateSyncedItemsCache,
    buildProgressPatch,
    hydrateCharacter,
    pushGlobalNotice,
    getGlobalNotices,
    getRankings,
    getLegendaryCooldown,
    claimLegendaryDrop,
    buyShopItem,
    craftItem,
    learnSkillTome,
    atoneAlignment,
    unlockCompanion,
    submitSanctuaryScore,
    imprintSanctuary,
    reforgeEquipAffix,
    identifyEquip,
    registerEquipCollection,
    listMarketItems,
    registerMarketItem,
    buyMarketListing,
    cancelMarketListing,
    changeCharacterPin,
    completeProofTowerStage,
    claimProofTowerWeekly,
    getProofTowerRankings,
    completeAbyssRiftRaid,
    fetchAbyssRiftRankings,
    fetchWorldBossStatus,
    strikeWorldBoss,
    claimWorldBossSettlement,
    fetchSanctuarySiegeStatus,
    strikeSanctuarySiege,
    claimSanctuarySiegeSettlement,
    executeGmAction,
    imprintAncientRelic,
    awakenEquipmentSlot
  };
})();

export const executeGmAction = StorageService.executeGmAction;
export const imprintAncientRelic = StorageService.imprintAncientRelic;
export const awakenEquipmentSlot = StorageService.awakenEquipmentSlot;
export const completeAbyssRiftRaid = StorageService.completeAbyssRiftRaid;
export const fetchAbyssRiftRankings = StorageService.fetchAbyssRiftRankings;
export const fetchWorldBossStatus = StorageService.fetchWorldBossStatus;
export const strikeWorldBoss = StorageService.strikeWorldBoss;
export const claimWorldBossSettlement = StorageService.claimWorldBossSettlement;
export const fetchSanctuarySiegeStatus = StorageService.fetchSanctuarySiegeStatus;
export const strikeSanctuarySiege = StorageService.strikeSanctuarySiege;
export const claimSanctuarySiegeSettlement = StorageService.claimSanctuarySiegeSettlement;

export const getLegendaryCooldown = StorageService.getLegendaryCooldown;
export const claimLegendaryDrop = StorageService.claimLegendaryDrop;
export const buyShopItem = StorageService.buyShopItem;
export const craftItem = StorageService.craftItem;
export const learnSkillTome = StorageService.learnSkillTome;
export const atoneAlignment = StorageService.atoneAlignment;
export const unlockCompanion = StorageService.unlockCompanion;
export const submitSanctuaryScore = StorageService.submitSanctuaryScore;
export const imprintSanctuary = StorageService.imprintSanctuary;
export const reforgeEquipAffix = StorageService.reforgeEquipAffix;
export const identifyEquip = StorageService.identifyEquip;
export const registerEquipCollection = StorageService.registerEquipCollection;
export const listMarketItems = StorageService.listMarketItems;
export const registerMarketItem = StorageService.registerMarketItem;
export const buyMarketListing = StorageService.buyMarketListing;
export const cancelMarketListing = StorageService.cancelMarketListing;
export const changeCharacterPin = StorageService.changeCharacterPin;
export const completeProofTowerStage = StorageService.completeProofTowerStage;
export const claimProofTowerWeekly = StorageService.claimProofTowerWeekly;
export const getProofTowerRankings = StorageService.getProofTowerRankings;
