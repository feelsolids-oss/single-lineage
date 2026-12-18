/* ==========================================================================
   StorageService - 발트라 연대기 비공개 10인 v2 RPC 전용 클라이언트
   - 모든 서버 통신은 POST /rest/v1/rpc/<fn> 으로만 수행 (테이블 직접 조회 0건)
   - 무증상 localStorage 폴백 완전 제거 + 직렬 저장 큐 + 실패/세션만료 배너 즉시 표시
   ========================================================================== */

import { GameData } from '../data/gameData.js';

export const StorageService = (() => {
  const SUPABASE_URL = 'https://jlxsngavjjsflsmuzryk.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_ngK_Vk-kiXooV5eCx5HPwQ_0Ftj6UcK';

  const SESSION_STORAGE_KEY = 'valtra_session_v2';
  const MAX_PLAYERS_PER_ROOM = 10;
  const DEFAULT_SECRET_CODE = '1234';

  const CLASS_LABELS = {
    knight: '철갑기사',
    elf: '숲의 엘프',
    wizard: '흑마법사',
    dark: '그림자 암살자'
  };

  let currentSession = readSessionStorage();
  const roomCountCache = {};
  const peekCache = {};
  let saveQueueChain = Promise.resolve();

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

  function setSession(sess) {
    if (!sess || !sess.token) {
      clearSession();
      return;
    }
    currentSession = {
      roomCode: normalizeCode(sess.roomCode),
      nickname: String(sess.nickname || '').trim(),
      token: String(sess.token),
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

  // ---- RPC 전용 HTTP 호출기 ----
  async function callRpc(fnName, payload = {}) {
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

    if (!response.ok) {
      const err = new Error(parsed?.message || `RPC ${fnName} HTTP ${response.status}`);
      err.status = response.status;
      err.code = parsed?.code || `HTTP_${response.status}`;
      throw err;
    }

    return parsed;
  }

  // ---- 캐릭터 직렬화 / 역직렬화 (P0-2 기존 구조 및 P0-3~4 구조 양방향 호환) ----
  function clampInt(val, min, max) {
    const n = Math.round(Number(val) || 0);
    return Math.max(min, Math.min(max, n));
  }

  function getGameDataRef() {
    return typeof GameData !== 'undefined' ? GameData : null;
  }

  function serializeCharacterItems(characterData) {
    const items = [];
    const equipSlots = ['weapon', 'helm', 'armor', 'sub'];

    // 1. 장착 장비 (equipped: true, bag_slot: null)
    equipSlots.forEach((slot) => {
      const eq = characterData.equipment?.[slot];
      const itemId = eq?.templateId || eq?.itemId;
      if (eq && itemId) {
        items.push({
          item_id: String(itemId),
          enhance: clampInt(eq.enchant ?? eq.enhance ?? 0, 0, 12),
          qty: 1,
          bag_slot: null,
          equip_slot: slot,
          equipped: true,
          durability: 100,
          bound: false
        });
      }
    });

    // 2. 인벤토리 소모품 (bag_slot: 0..49)
    let consSlot = 0;
    Object.entries(characterData.consumables || {}).forEach(([itemId, count]) => {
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
          bound: false
        });
      }
    });

    // 3. 인벤토리 미장착 장비 (bag_slot: 50..99)
    let bagSlot = 50;
    (characterData.bagEquips || []).forEach((eq) => {
      const itemId = eq?.templateId || eq?.itemId;
      if (eq && itemId && bagSlot <= 99) {
        const slot = ['weapon', 'helm', 'armor', 'sub'].includes(eq.slot) ? eq.slot : null;
        items.push({
          item_id: String(itemId),
          enhance: clampInt(eq.enchant ?? eq.enhance ?? 0, 0, 12),
          qty: 1,
          bag_slot: bagSlot++,
          equip_slot: slot,
          equipped: false,
          durability: 100,
          bound: false
        });
      }
    });

    // 4. 개인 창고 보관 장비 (bag_slot: 100..199)
    let whSlot = 100;
    (characterData.warehouse?.equips || []).forEach((eq) => {
      const itemId = eq?.templateId || eq?.itemId;
      if (eq && itemId && whSlot <= 199) {
        const slot = ['weapon', 'helm', 'armor', 'sub'].includes(eq.slot) ? eq.slot : null;
        items.push({
          item_id: String(itemId),
          enhance: clampInt(eq.enchant ?? eq.enhance ?? 0, 0, 12),
          qty: 1,
          bag_slot: whSlot++,
          equip_slot: slot,
          equipped: false,
          durability: 100,
          bound: false
        });
      }
    });

    return items.slice(0, 150);
  }

  function buildProgressPatch(characterData) {
    const d = characterData || {};
    const cur = Math.max(0, Math.floor(Number(d.cur ?? d.gold ?? 0)));
    const warehouseCur = Math.max(0, Math.floor(Number(d.warehouse?.cur ?? d.warehouse?.gold ?? 0)));

    return {
      level: clampInt(d.level || 1, 1, 40),
      exp: Math.max(0, Math.floor(Number(d.exp || 0))),
      cur,
      warehouse_cur: warehouseCur,
      stat_points: clampInt(d.statPoints ?? d.stat_points ?? 0, 0, 400),
      alignment: clampInt(d.alignment ?? 500, 0, 1000),
      last_map: String(d.mapId || d.last_map || 'village').slice(0, 32),
      last_x: clampInt(d.x ?? d.last_x ?? 13, 0, 200),
      last_y: clampInt(d.y ?? d.last_y ?? 15, 0, 200),
      client_prefs: {
        x: typeof d.x === 'number' ? Number(d.x.toFixed(3)) : 13,
        y: typeof d.y === 'number' ? Number(d.y.toFixed(3)) : 15,
        hp: typeof d.hp === 'number' ? Math.round(d.hp) : undefined,
        mp: typeof d.mp === 'number' ? Math.round(d.mp) : undefined,
        expPct: typeof d.expPct === 'number' ? d.expPct : 0,
        className: d.className || CLASS_LABELS[d.classId] || '철갑기사',
        autoSettings: d.autoSettings || {
          autoPotionPct: 70,
          autoReturnPct: 25,
          autoUseSkill: true,
          autoLoot: true
        },
        polymorph: d.polymorph || { activeId: null, remainSec: 0 },
        buffs: d.buffs || { hasteRemainSec: 0 },
        stats: d.stats || { kills: 0, bossKills: 0, maxEnchantReached: 0 }
      },
      items: serializeCharacterItems(d)
    };
  }

  function hydrateEquipItem(row, seq) {
    const gd = getGameDataRef();
    const tpl = gd?.EQUIP_TEMPLATES?.[row.item_id] || null;
    const slot = row.equip_slot || tpl?.slot || 'weapon';
    const equipCategory = tpl?.equipCategory || (slot === 'weapon' ? 'weapon' : 'armor');
    const enhanceVal = Number(row.enhance || 0);

    return {
      uid: `eq_v2_${row.id || seq}_${Math.random().toString(36).slice(2, 6)}`,
      templateId: row.item_id,
      itemId: row.item_id,
      name: tpl?.name || row.item_id,
      slot,
      equipCategory,
      iconType: tpl?.iconType || (slot === 'weapon' ? 'sword_iron' : 'armor_plate'),
      rarity: tpl?.rarity || 'common',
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
    const level = Number(c.level || 1);
    const exp = Number(c.exp || 0);
    const curVal = Number(c.cur ?? 5000);
    const whCurVal = Number(c.warehouse_cur ?? 0);

    const equipment = {
      weapon: null,
      helm: null,
      armor: null,
      sub: null
    };
    const consumables = {};
    const bagEquips = [];
    const warehouseEquips = [];

    (rpcPayload?.items || []).forEach((row, idx) => {
      if (!row || !row.item_id) return;
      if (row.equipped) {
        const inst = hydrateEquipItem(row, idx);
        if (Object.prototype.hasOwnProperty.call(equipment, inst.slot)) {
          equipment[inst.slot] = inst;
        }
        return;
      }

      const isKnownConsumable = Boolean(gd?.CONSUMABLES?.[row.item_id]);
      const isKnownEquip = Boolean(gd?.EQUIP_TEMPLATES?.[row.item_id]);
      const looksLikeConsumable =
        isKnownConsumable ||
        (!isKnownEquip && !row.equip_slot && (row.bag_slot === null || Number(row.bag_slot) < 50));

      if (looksLikeConsumable) {
        consumables[row.item_id] = (consumables[row.item_id] || 0) + Number(row.qty || 1);
      } else {
        bagEquips.push(hydrateEquipItem(row, idx));
      }
    });

    (rpcPayload?.warehouse || []).forEach((row, idx) => {
      if (!row || !row.item_id) return;
      warehouseEquips.push(hydrateEquipItem(row, 1000 + idx));
    });

    const expNeeded = gd?.getExpNeeded ? gd.getExpNeeded(level) : Math.floor(90 * Math.pow(level, 1.55));
    const computedExpPct = Number(((exp / Math.max(1, expNeeded)) * 100).toFixed(2));
    const defaultHp = (cls?.baseHp || 200) + (level - 1) * (cls?.hpPerLv || 20) + 40;
    const defaultMp = (cls?.baseMp || 50) + (level - 1) * (cls?.mpPerLv || 6) + 20;

    return {
      id: c.id,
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
      mapId: c.last_map || 'village',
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
      autoSettings: prefs.autoSettings || {
        autoPotionPct: 70,
        autoReturnPct: 25,
        autoUseSkill: true,
        autoLoot: true
      },
      polymorph: prefs.polymorph || {
        activeId: null,
        remainSec: 0
      },
      buffs: prefs.buffs || {
        hasteRemainSec: 0
      },
      stats: prefs.stats || {
        kills: 0,
        bossKills: 0,
        maxEnchantReached: 0
      },
      guild: rpcPayload?.guild || null
    };
  }

  // ---- 공개 API 1: 방 인원수 및 캐릭터 존재 확인 ----
  function getRegisteredCount(secretCode) {
    const code = normalizeCode(secretCode);
    return roomCountCache[code] ?? 0;
  }

  async function getRegisteredCountAsync(secretCode) {
    const code = normalizeCode(secretCode);
    try {
      const res = await callRpc('api_room_summary', { p_room: code });
      if (res?.ok) {
        roomCountCache[code] = Number(res.registered_count || 0);
        return roomCountCache[code];
      }
    } catch (_) {}
    return roomCountCache[code] ?? 0;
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
        if (res.existing) {
          const info = {
            nickname: res.existing.name,
            name: res.existing.name,
            level: Number(res.existing.level || 1),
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
          const count = Number(sumRes?.registered_count || 0);
          const maxPlayers = Number(sumRes?.max_players || MAX_PLAYERS_PER_ROOM);
          roomCountCache[code] = count;

          if (count >= maxPlayers) {
            return {
              ok: false,
              code: 'ROOM_FULL',
              error: `비밀코드 [${code}] 서버의 최대 인원(${maxPlayers}명)이 가득 찼습니다.`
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
  async function executeSaveGame(secretCode, nickname, pin, snapshot) {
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
          const errText =
            errCode === 'ROOM_FULL'
              ? `비밀코드 [${code}] 서버 정원(10명)이 가득 차 저장할 수 없습니다.`
              : errCode === 'NAME_TAKEN'
              ? '이미 등록된 닉네임입니다. 새로고침 후 다시 인증해주세요.'
              : '신규 캐릭터 서버 등록에 실패했습니다.';
          showSaveAlertBanner(errCode, errText);
          return { ok: false, remote: false, code: errCode, error: errText };
        }

        setSession({
          roomCode: code,
          nickname: name,
          token: createRes.session_token,
          characterId: createRes.character_id
        });
      }

      const patch = buildProgressPatch(snapshot);
      const saveRes = await callRpc('api_save_progress', {
        p_token: currentSession.token,
        p_patch: patch
      });

      if (!saveRes?.ok) {
        const errCode = saveRes?.code || 'SAVE_FAILED';
        if (errCode === 'INVALID_SESSION') {
          clearSession();
        }
        const msg = showSaveAlertBanner(errCode, '서버에 진행도를 저장하지 못했습니다.');
        return { ok: false, remote: false, code: errCode, error: msg };
      }

      hideSaveAlertBanner();
      return {
        ok: true,
        remote: true,
        accepted: saveRes.accepted || [],
        rejected: saveRes.rejected || [],
        serverState: saveRes.server_state || null
      };
    } catch (_) {
      const msg = showSaveAlertBanner(
        'NETWORK_ERROR',
        '서버와 통신할 수 없어 진행도가 저장되지 않았습니다. 연결 상태를 확인해주세요.'
      );
      return { ok: false, remote: false, code: 'NETWORK_ERROR', error: msg };
    }
  }

  function saveGame(secretCode, nickname, pin, characterData) {
    const snapshot = characterData ? JSON.parse(JSON.stringify(characterData)) : null;
    const task = saveQueueChain.then(
      () => executeSaveGame(secretCode, nickname, pin, snapshot),
      () => executeSaveGame(secretCode, nickname, pin, snapshot)
    );
    saveQueueChain = task.catch(() => {});
    return task;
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

  async function getRankings(secretCode) {
    const code = normalizeCode(secretCode);
    const gd = getGameDataRef();

    try {
      const res = await callRpc('api_ranking_top', {
        p_room: code,
        p_metric: 'power_score',
        p_limit: 10
      });

      if (res?.ok && Array.isArray(res.rankings)) {
        return res.rankings.map((r) => {
          const level = Number(r.level || 1);
          const exp = Number(r.exp || 0);
          const expNeeded = gd?.getExpNeeded ? gd.getExpNeeded(level) : Math.floor(90 * Math.pow(level, 1.55));
          const expPct = Number(((exp / Math.max(1, expNeeded)) * 100).toFixed(2));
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
            updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : 0
          };
        });
      }
    } catch (_) {}

    return [];
  }

  return {
    MAX_PLAYERS_PER_ROOM,
    DEFAULT_SECRET_CODE,
    getSession,
    clearSession,
    getRegisteredCount,
    getRegisteredCountAsync,
    peekCharacter,
    peekCharacterAsync,
    loadGame,
    saveGame,
    pushGlobalNotice,
    getGlobalNotices,
    getRankings
  };
})();
