/* ==========================================================================
   StorageService - 비공개 10인 서버 저장 / 불러오기 / 전광판 알림 / 랭킹 모듈
   - Supabase (PostgreSQL REST API) 실시간 연동 + localStorage 로컬 캐시/오프라인 폴백
   ========================================================================== */

const StorageService = (() => {
  const SUPABASE_URL = 'https://jetqghsrndiwfblbjmpn.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_pfPeazAYnxEbq-mHGhzKmw_6UKKQk4K';

  const STORAGE_PREFIX = 'single_lineage_classic_v1';
  const MAX_PLAYERS_PER_ROOM = 10;
  const DEFAULT_SECRET_CODE = '1234';

  function normalizeCode(code) {
    const cleaned = String(code || DEFAULT_SECRET_CODE).trim();
    return cleaned || DEFAULT_SECRET_CODE;
  }

  function roomKey(secretCode) {
    return `${STORAGE_PREFIX}_room_${normalizeCode(secretCode)}`;
  }

  function noticeKey(secretCode) {
    return `${STORAGE_PREFIX}_notices_${normalizeCode(secretCode)}`;
  }

  function sbHeaders(extra = {}) {
    return {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      ...extra
    };
  }

  async function sbFetch(path, options = {}) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      ...options,
      headers: sbHeaders(options.headers || {})
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Supabase HTTP ${res.status}: ${txt}`);
    }
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  // ---- localStorage 보조 캐시 ----
  function readRoomMapLocal(secretCode) {
    try {
      const raw = localStorage.getItem(roomKey(secretCode));
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeRoomMapLocal(secretCode, mapObj) {
    try {
      localStorage.setItem(roomKey(secretCode), JSON.stringify(mapObj));
    } catch (_) {}
  }

  function computeCharacterSummary(characterData) {
    const d = characterData || {};
    const weapon = d.equipment?.weapon;
    const weaponText = weapon
      ? `${weapon.enchant > 0 ? '+' + weapon.enchant + ' ' : ''}${weapon.name}`
      : '맨손';

    let totalEnchant = 0;
    if (d.equipment) {
      Object.values(d.equipment).forEach((eq) => {
        if (eq && eq.enchant) totalEnchant += eq.enchant;
      });
    }

    const level = d.level || 1;
    const bossKills = d.stats?.bossKills || 0;
    const monstersKilled = d.stats?.kills || 0;
    const powerScore = level * 120 + totalEnchant * 45 + bossKills * 150;

    return {
      classId: d.classId || 'knight',
      className: d.className || '철갑기사',
      level,
      expPct: Number(d.expPct || 0),
      alignment: d.alignment ?? 500,
      gold: Math.floor(d.gold || 0),
      weaponText,
      bossKills,
      monstersKilled,
      powerScore
    };
  }

  /**
   * 현재 비밀코드 방의 등록된 캐릭터 수 조회 (비동기 Supabase 우선 + 로컬 폴백)
   */
  async function getRegisteredCountAsync(secretCode) {
    const code = normalizeCode(secretCode);
    try {
      const rows = await sbFetch(
        `lineage_characters?room_code=eq.${encodeURIComponent(code)}&select=nickname`
      );
      if (Array.isArray(rows)) return rows.length;
    } catch (_) {}
    return Object.keys(readRoomMapLocal(code)).length;
  }

  function getRegisteredCount(secretCode) {
    return Object.keys(readRoomMapLocal(secretCode)).length;
  }

  /**
   * 로그인 입력 중 기존 캐릭터 존재 여부 미리 확인
   */
  async function peekCharacterAsync(secretCode, nickname) {
    const code = normalizeCode(secretCode);
    const name = String(nickname || '').trim();
    if (!name) return null;

    try {
      const rows = await sbFetch(
        `lineage_characters?room_code=eq.${encodeURIComponent(code)}&nickname=eq.${encodeURIComponent(name)}&select=nickname,level,class_id`
      );
      if (Array.isArray(rows) && rows.length > 0) {
        return {
          nickname: rows[0].nickname,
          level: rows[0].level || 1,
          classId: rows[0].class_id || 'knight'
        };
      }
      return null;
    } catch (_) {
      const local = readRoomMapLocal(code)[name];
      if (!local) return null;
      return {
        nickname: local.nickname,
        level: local.data?.level || 1,
        classId: local.data?.classId || 'knight'
      };
    }
  }

  function peekCharacter(secretCode, nickname) {
    const name = String(nickname || '').trim();
    if (!name) return null;
    const record = readRoomMapLocal(secretCode)[name];
    if (!record) return null;
    return {
      nickname: record.nickname,
      level: record.data?.level || 1,
      classId: record.data?.classId || 'knight'
    };
  }

  /**
   * 게임 불러오기 / 비공개 10인 입장 검증 (Supabase 우선 + localStorage 폴백)
   */
  async function loadGame(secretCode, nickname, pin) {
    const code = normalizeCode(secretCode);
    const name = String(nickname || '').trim();
    const cleanPin = String(pin || '').trim();

    if (code.length < 2) {
      return { ok: false, error: '비밀코드를 2자 이상 입력해주세요.' };
    }
    if (name.length < 2 || name.length > 10) {
      return { ok: false, error: '닉네임은 2~10자로 입력해주세요.' };
    }
    if (!/^\d{4}$/.test(cleanPin)) {
      return { ok: false, error: '4자리 숫자 PIN을 정확히 입력해주세요.' };
    }

    try {
      const rows = await sbFetch(
        `lineage_characters?room_code=eq.${encodeURIComponent(code)}&select=nickname,pin,payload`
      );

      if (Array.isArray(rows)) {
        const existing = rows.find((r) => r.nickname === name);
        if (existing) {
          if (existing.pin !== cleanPin) {
            return { ok: false, error: '이미 등록된 닉네임입니다. 4자리 PIN이 일치하지 않습니다.' };
          }
          // 로컬 캐시 동기화
          const localMap = readRoomMapLocal(code);
          localMap[name] = { nickname: name, pin: cleanPin, updatedAt: Date.now(), data: existing.payload };
          writeRoomMapLocal(code, localMap);

          return {
            ok: true,
            isNew: false,
            data: JSON.parse(JSON.stringify(existing.payload))
          };
        }

        if (rows.length >= MAX_PLAYERS_PER_ROOM) {
          return {
            ok: false,
            error: `비밀코드 [${code}] 서버의 최대 인원(${MAX_PLAYERS_PER_ROOM}명)이 가득 찼습니다.`
          };
        }

        return { ok: true, isNew: true, data: null };
      }
    } catch (err) {
      console.warn('Supabase loadGame fallback to localStorage:', err);
    }

    // 오프라인 폴백: localStorage
    const room = readRoomMapLocal(code);
    const existing = room[name];
    if (existing) {
      if (existing.pin !== cleanPin) {
        return { ok: false, error: '이미 등록된 닉네임입니다. 4자리 PIN이 일치하지 않습니다.' };
      }
      return { ok: true, isNew: false, data: JSON.parse(JSON.stringify(existing.data)) };
    }
    if (Object.keys(room).length >= MAX_PLAYERS_PER_ROOM) {
      return {
        ok: false,
        error: `비밀코드 [${code}] 서버의 최대 인원(${MAX_PLAYERS_PER_ROOM}명)이 가득 찼습니다.`
      };
    }
    return { ok: true, isNew: true, data: null };
  }

  /**
   * 캐릭터 데이터 저장 (Supabase Upsert + localStorage 동기화)
   */
  async function saveGame(secretCode, nickname, pin, characterData) {
    const code = normalizeCode(secretCode);
    const name = String(nickname || '').trim();
    const cleanPin = String(pin || '').trim();
    if (!name || !characterData) return { ok: false };

    const cloned = JSON.parse(JSON.stringify(characterData));
    const summary = computeCharacterSummary(cloned);

    // 1. 로컬 즉시 캐시
    const localRoom = readRoomMapLocal(code);
    localRoom[name] = {
      nickname: name,
      pin: cleanPin || localRoom[name]?.pin || '0000',
      updatedAt: Date.now(),
      data: cloned
    };
    writeRoomMapLocal(code, localRoom);

    // 2. Supabase Upsert
    try {
      await sbFetch('lineage_characters?on_conflict=room_code,nickname', {
        method: 'POST',
        headers: {
          Prefer: 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          room_code: code,
          nickname: name,
          pin: cleanPin || '0000',
          class_id: summary.classId,
          class_name: summary.className,
          level: summary.level,
          exp_pct: summary.expPct,
          alignment: summary.alignment,
          gold: summary.gold,
          weapon_text: summary.weaponText,
          boss_kills: summary.bossKills,
          monsters_killed: summary.monstersKilled,
          power_score: summary.powerScore,
          payload: cloned,
          updated_at: new Date().toISOString()
        })
      });
      return { ok: true, remote: true };
    } catch (err) {
      console.warn('Supabase saveGame fallback (saved locally):', err);
      return { ok: true, remote: false };
    }
  }

  /**
   * 서버 전광판 전체 알림 발송 (Supabase Insert + 즉시 이벤트 발행)
   */
  async function pushGlobalNotice(secretCode, message, tone = 'gold') {
    const code = normalizeCode(secretCode);
    const entry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      message,
      tone,
      createdAt: Date.now()
    };

    // 로컬 반영
    try {
      let list = JSON.parse(localStorage.getItem(noticeKey(code)) || '[]');
      list.unshift(entry);
      if (list.length > 25) list = list.slice(0, 25);
      localStorage.setItem(noticeKey(code), JSON.stringify(list));
    } catch (_) {}

    window.dispatchEvent(new CustomEvent('aden-global-notice', { detail: entry }));

    // Supabase 저장 (다른 친구들의 전광판에 실시간 표시)
    try {
      await sbFetch('lineage_global_notices', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          room_code: code,
          tone,
          message
        })
      });
    } catch (err) {
      console.warn('Supabase pushGlobalNotice warning:', err);
    }

    return entry;
  }

  /**
   * 최근 서버 전광판 알림 목록 조회 (Supabase 우선)
   */
  async function getGlobalNotices(secretCode) {
    const code = normalizeCode(secretCode);
    try {
      const rows = await sbFetch(
        `lineage_global_notices?room_code=eq.${encodeURIComponent(code)}&select=id,tone,message,created_at&order=id.desc&limit=20`
      );
      if (Array.isArray(rows)) {
        return rows.map((r) => ({
          id: String(r.id),
          tone: r.tone || 'gold',
          message: r.message,
          createdAt: new Date(r.created_at).getTime()
        }));
      }
    } catch (_) {}

    try {
      return JSON.parse(localStorage.getItem(noticeKey(code)) || '[]');
    } catch (_) {
      return [];
    }
  }

  /**
   * 비밀코드 서버 내 최대 10인 랭킹 조회 (Supabase 우선)
   */
  async function getRankings(secretCode) {
    const code = normalizeCode(secretCode);
    try {
      const rows = await sbFetch(
        `lineage_characters?room_code=eq.${encodeURIComponent(code)}&select=nickname,class_id,class_name,level,exp_pct,alignment,gold,weapon_text,boss_kills,monsters_killed,power_score,updated_at&order=level.desc,power_score.desc,exp_pct.desc&limit=10`
      );
      if (Array.isArray(rows)) {
        return rows.map((r) => ({
          nickname: r.nickname,
          classId: r.class_id || 'knight',
          className: r.class_name || '철갑기사',
          level: r.level || 1,
          expPct: Number(r.exp_pct || 0),
          alignment: r.alignment ?? 500,
          gold: Number(r.gold || 0),
          weaponText: r.weapon_text || '맨손',
          bossKills: r.boss_kills || 0,
          monstersKilled: r.monsters_killed || 0,
          powerScore: r.power_score || 0,
          updatedAt: new Date(r.updated_at).getTime()
        }));
      }
    } catch (err) {
      console.warn('Supabase getRankings fallback to localStorage:', err);
    }

    // 로컬 폴백
    const room = readRoomMapLocal(code);
    const rankings = Object.values(room).map((entry) => {
      const s = computeCharacterSummary(entry.data);
      return {
        nickname: entry.nickname,
        ...s,
        updatedAt: entry.updatedAt || 0
      };
    });

    rankings.sort((a, b) => {
      if (b.level !== a.level) return b.level - a.level;
      if (b.powerScore !== a.powerScore) return b.powerScore - a.powerScore;
      return b.expPct - a.expPct;
    });
    return rankings;
  }

  return {
    MAX_PLAYERS_PER_ROOM,
    DEFAULT_SECRET_CODE,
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
