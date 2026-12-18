#!/usr/bin/env node
/* ==========================================================================
   verify-backend.mjs - 발트라 연대기 v2 백엔드 보안·잠금·전설상한·Lv.40 왕복 실측 스크립트
   - 외부 의존성 없이 Node.js 내장 fetch 만으로 V1~V8 검증 수행
   ========================================================================== */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function loadSupabaseConfig() {
  let url = process.env.SUPABASE_URL || '';
  let anonKey = process.env.SUPABASE_ANON_KEY || '';

  if (!url || !anonKey) {
    const candidatePaths = [
      resolve(__dirname, '../src/net/storage.js'),
      resolve(__dirname, '../js/storage.js')
    ];
    const storagePath = candidatePaths.find((p) => existsSync(p));
    if (storagePath) {
      const src = readFileSync(storagePath, 'utf8');
      const urlMatch = src.match(/SUPABASE_URL\s*=\s*['"]([^'"]+)['"]/);
      const keyMatch = src.match(/SUPABASE_KEY\s*=\s*['"]([^'"]+)['"]/);
      if (!url && urlMatch) url = urlMatch[1];
      if (!anonKey && keyMatch) anonKey = keyMatch[1];
    }
  }

  if (!url || !anonKey) {
    throw new Error('SUPABASE_URL 또는 publishable SUPABASE_KEY를 찾을 수 없습니다.');
  }
  if (anonKey.startsWith('sb_secret_') || anonKey.includes('service_role')) {
    throw new Error('보안 위반: 검증 스크립트에 관리자 비밀 키를 사용할 수 없습니다.');
  }

  return { url: url.replace(/\/+$/, ''), anonKey };
}

const { url: SUPABASE_URL, anonKey: SUPABASE_KEY } = loadSupabaseConfig();

async function requestJson(method, path, body) {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json'
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch (_) {
      json = null;
    }
  }
  return { status: res.status, text, json };
}

function countForbiddenKeys(obj, forbiddenSet) {
  if (!obj || typeof obj !== 'object') return 0;
  let hits = 0;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      hits += countForbiddenKeys(item, forbiddenSet);
    }
    return hits;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (forbiddenSet.has(k)) hits += 1;
    hits += countForbiddenKeys(v, forbiddenSet);
  }
  return hits;
}

async function main() {
  const randSuffix = Math.random().toString(36).slice(2, 5);
  const roomCode = `vfy_${String(Date.now()).slice(-6)}_${randSuffix}`;
  const heroName = '검증수호자';
  const heroPin = '5824';

  let passed = 0;
  let failed = 0;
  let sessionToken = '';

  async function runCheck(name, fn) {
    try {
      const detail = await fn();
      passed += 1;
      console.log(`[PASS] ${name} -> ${detail}`);
    } catch (err) {
      failed += 1;
      console.error(`[FAIL] ${name} -> ${err.message}`);
    }
  }

  console.log(`=== 발트라 연대기 백엔드 검증 시작 (임시 방: ${roomCode}) ===`);

  // 1) V1_HEALTH
  await runCheck('V1_HEALTH', async () => {
    const { status, json } = await requestJson('POST', '/rest/v1/rpc/api_health', {});
    if (status !== 200 || json?.ok !== true) {
      throw new Error(`예상 HTTP 200 & ok=true, 실제 HTTP ${status}, 응답=${JSON.stringify(json)}`);
    }
    return `HTTP=${status}, ok=${json.ok}, schema_version=${json.schema_version}`;
  });

  // 2) V2_ANON_TABLE_BLOCKED (T0-1)
  await runCheck('V2_ANON_TABLE_BLOCKED', async () => {
    const { status, json } = await requestJson('GET', '/rest/v1/characters?select=*');
    const exposedRows = Array.isArray(json) ? json.length : 0;
    if ((status !== 401 && status !== 403) || exposedRows !== 0) {
      throw new Error(`예상 HTTP 401/403 및 노출 0행, 실제 HTTP=${status}, 노출=${exposedRows}행`);
    }
    const legTable = await requestJson('GET', '/rest/v1/legendary_drop_claims?select=*');
    const legRows = Array.isArray(legTable.json) ? legTable.json.length : 0;
    if ((legTable.status !== 401 && legTable.status !== 403) || legRows !== 0) {
      throw new Error(`legendary_drop_claims 직접 조회 미차단: HTTP=${legTable.status}`);
    }
    return `HTTP=${status}, code=${json?.code || 'BLOCKED'}, exposed_rows=${exposedRows}`;
  });

  // 3) V3_CREATE_AND_PIN_HIDDEN (T0-2)
  await runCheck('V3_CREATE_AND_PIN_HIDDEN', async () => {
    const createRes = await requestJson('POST', '/rest/v1/rpc/api_create_character', {
      p_room: roomCode,
      p_name: heroName,
      p_class: 'knight',
      p_pin: heroPin
    });
    if (createRes.status !== 200 || createRes.json?.ok !== true) {
      throw new Error(`캐릭터 생성 실패: ${createRes.text}`);
    }

    sessionToken = createRes.json.session_token || '';
    if (sessionToken.length !== 48) {
      throw new Error(`예상 토큰 길이 48자, 실제=${sessionToken.length}자`);
    }

    const getRes = await requestJson('POST', '/rest/v1/rpc/api_get_character', {
      p_token: sessionToken
    });
    const sumRes = await requestJson('POST', '/rest/v1/rpc/api_room_summary', {
      p_room: roomCode,
      p_name: heroName
    });

    if (getRes.status !== 200 || !getRes.json?.ok || sumRes.status !== 200 || !sumRes.json?.ok) {
      throw new Error('캐릭터 조회 또는 방 요약 조회 실패');
    }

    const sensitiveKeys = new Set(['pin', 'pin_hash', 'failed_attempts', 'locked_until']);
    const keyHits =
      countForbiddenKeys(getRes.json, sensitiveKeys) +
      countForbiddenKeys(sumRes.json, sensitiveKeys);
    const rawPinLeak =
      (getRes.text.includes(heroPin) ? 1 : 0) +
      (sumRes.text.includes(heroPin) ? 1 : 0);
    const totalPinExposure = keyHits + rawPinLeak;

    const equippedItems = (getRes.json.items || []).filter((it) => it.equipped === true);
    if (totalPinExposure !== 0) {
      throw new Error(`민감 PIN 필드 노출 감지: ${totalPinExposure}건`);
    }
    if (equippedItems.length !== 4) {
      throw new Error(`초기 장착 장비 예상 4개, 실제=${equippedItems.length}개`);
    }

    return `token_len=${sessionToken.length}, pin_exposure=${totalPinExposure}, starter_equipped=${equippedItems.length}`;
  });

  // 4) V4_SAVE_ROUNDTRIP_AND_WHITELIST (T0-4)
  await runCheck('V4_SAVE_ROUNDTRIP_AND_WHITELIST', async () => {
    const patchItems = [
      { item_id: 'wp_knight_1', enhance: 2, qty: 1, bag_slot: null, equip_slot: 'weapon', equipped: true },
      { item_id: 'ar_helm_1',   enhance: 0, qty: 1, bag_slot: null, equip_slot: 'helm',   equipped: true },
      { item_id: 'ar_chain_1',  enhance: 0, qty: 1, bag_slot: null, equip_slot: 'armor',  equipped: true },
      { item_id: 'ar_shield_1', enhance: 0, qty: 1, bag_slot: null, equip_slot: 'sub',    equipped: true },
      { item_id: 'red_potion',  enhance: 0, qty: 20, bag_slot: 0,   equip_slot: null,     equipped: false }
    ];

    const saveRes = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
      p_token: sessionToken,
      p_patch: {
        level: 2,
        exp: 60,
        cur: 5500,
        warehouse_cur: 300,
        power_score: 999999,
        items: patchItems
      }
    });

    if (saveRes.status !== 200 || saveRes.json?.ok !== true) {
      throw new Error(`진행도 저장 실패: ${saveRes.text}`);
    }

    const rejected = saveRes.json.rejected || [];
    if (rejected.length !== 1 || rejected[0] !== 'power_score') {
      throw new Error(`위조 키 거부 불일치: rejected=${JSON.stringify(rejected)}`);
    }

    const getRes = await requestJson('POST', '/rest/v1/rpc/api_get_character', {
      p_token: sessionToken
    });
    const c = getRes.json?.character || {};
    const totalItemRows = (getRes.json?.items?.length || 0) + (getRes.json?.warehouse?.length || 0);

    if (
      c.level !== 2 ||
      Number(c.cur) !== 5500 ||
      Number(c.warehouse_cur) !== 300 ||
      totalItemRows !== 5 ||
      c.power_score !== 330
    ) {
      throw new Error(
        `왕복 불일치: level=${c.level}, cur=${c.cur}, warehouse_cur=${c.warehouse_cur}, items=${totalItemRows}, power_score=${c.power_score}`
      );
    }

    return `level=${c.level}, cur=${c.cur}, warehouse_cur=${c.warehouse_cur}, items=${totalItemRows}, power_score=${c.power_score}, rejected=${rejected.length}`;
  });

  // 5) V5_PIN_LOCKOUT_60S (T0-3)
  await runCheck('V5_PIN_LOCKOUT_60S', async () => {
    let fifthResp = null;
    for (let i = 1; i <= 5; i += 1) {
      const { status, json } = await requestJson('POST', '/rest/v1/rpc/api_auth_character', {
        p_room: roomCode,
        p_name: heroName,
        p_pin: '0000'
      });
      if (status !== 200) {
        throw new Error(`${i}회차 인증 HTTP 오류: ${status}`);
      }
      if (i < 5) {
        const expectedLeft = 5 - i;
        if (json?.code !== 'BAD_PIN' || json?.attempts_left !== expectedLeft) {
          throw new Error(`${i}회차 예상 BAD_PIN(left=${expectedLeft}), 실제=${JSON.stringify(json)}`);
        }
      } else {
        fifthResp = json;
      }
    }

    const lockSec = Number(fifthResp?.retry_after_sec || 0);
    if (fifthResp?.code !== 'LOCKED' || lockSec < 50 || lockSec > 60) {
      throw new Error(`5회차 잠금 불일치: ${JSON.stringify(fifthResp)}`);
    }

    // 잠금 직후 올바른 PIN을 입력해도 LOCKED 상태가 유지되어야 함
    const validTry = await requestJson('POST', '/rest/v1/rpc/api_auth_character', {
      p_room: roomCode,
      p_name: heroName,
      p_pin: heroPin
    });
    const blockedValidPin = validTry.json?.ok === false && validTry.json?.code === 'LOCKED';
    if (!blockedValidPin) {
      throw new Error(`잠금 중 정입력 차단 실패: ${validTry.text}`);
    }

    return `5th_code=${fifthResp.code}, retry_after_sec=${lockSec}, valid_pin_blocked=${blockedValidPin}`;
  });

  // 6) V6_NOTICE_RATE_LIMIT
  await runCheck('V6_NOTICE_RATE_LIMIT', async () => {
    const first = await requestJson('POST', '/rest/v1/rpc/api_notice_post', {
      p_token: sessionToken,
      p_message: '[검증] +7 대검 강화에 성공했습니다!',
      p_tone: 'gold'
    });
    if (first.status !== 200 || first.json?.ok !== true) {
      throw new Error(`1회차 공지 등록 실패: ${first.text}`);
    }

    const second = await requestJson('POST', '/rest/v1/rpc/api_notice_post', {
      p_token: sessionToken,
      p_message: '[검증] 연속 공지 속도 제한 확인',
      p_tone: 'gold'
    });
    if (second.status !== 200 || second.json?.ok !== false || second.json?.code !== 'RATE_LIMITED') {
      throw new Error(`2회차 RATE_LIMITED 미작동: ${second.text}`);
    }

    return `1st_ok=${first.json.ok}, 2nd_code=${second.json.code}, retry_after_sec=${second.json.retry_after_sec}`;
  });

  // 7) V7_LEGENDARY_DAILY_CAP_ATOMIC (T3-3)
  await runCheck('V7_LEGENDARY_DAILY_CAP_ATOMIC', async () => {
    // 미인증 호출 차단 확인
    const unauth = await requestJson('POST', '/rest/v1/rpc/api_get_legendary_cooldown', {});
    if (unauth.status !== 200 || unauth.json?.ok !== false) {
      throw new Error(`미인증 쿨다운 조회가 차단되지 않음: ${unauth.text}`);
    }

    // 초기 상태: can_claim === true
    const initCd = await requestJson('POST', '/rest/v1/rpc/api_get_legendary_cooldown', {
      p_token: sessionToken
    });
    if (
      initCd.status !== 200 ||
      initCd.json?.ok !== true ||
      initCd.json?.can_claim !== true ||
      initCd.json?.claimed_today !== false
    ) {
      throw new Error(`초기 전설 쿨다운 상태 불일치: ${initCd.text}`);
    }

    // 1차 전설 획득 요청 -> allowed === true 승인
    const claim1 = await requestJson('POST', '/rest/v1/rpc/api_claim_legendary_drop', {
      p_item_id: 'sword_judgment',
      p_monster_id: 'ember_tomb_lord',
      p_token: sessionToken
    });
    if (
      claim1.status !== 200 ||
      claim1.json?.allowed !== true ||
      claim1.json?.can_claim !== false ||
      claim1.json?.item_id !== 'sword_judgment' ||
      !(Number(claim1.json?.remaining_seconds) > 0)
    ) {
      throw new Error(`1차 전설 드롭 승인 실패: ${claim1.text}`);
    }

    // 직후 2차 연속 요청 -> allowed === false & DAILY_CAP_REACHED 차단
    const claim2 = await requestJson('POST', '/rest/v1/rpc/api_claim_legendary_drop', {
      p_item_id: 'bow_abyss',
      p_monster_id: 'ember_tomb_lord',
      p_token: sessionToken
    });
    const remSec = Number(claim2.json?.remaining_seconds || 0);
    if (
      claim2.status !== 200 ||
      claim2.json?.allowed !== false ||
      claim2.json?.can_claim !== false ||
      claim2.json?.reason !== 'DAILY_CAP_REACHED' ||
      claim2.json?.last_item_id !== 'sword_judgment' ||
      !(remSec > 0)
    ) {
      throw new Error(`2차 전설 드롭 일일 상한 차단 실패: ${claim2.text}`);
    }

    // 쿨다운 재조회 일관성 확인
    const afterCd = await requestJson('POST', '/rest/v1/rpc/api_get_legendary_cooldown', {
      p_token: sessionToken
    });
    if (
      afterCd.json?.can_claim !== false ||
      afterCd.json?.claimed_today !== true ||
      afterCd.json?.last_item_id !== 'sword_judgment' ||
      !(Number(afterCd.json?.remaining_seconds) > 0)
    ) {
      throw new Error(`획득 후 쿨다운 재조회 불일치: ${afterCd.text}`);
    }

    return `init_can_claim=${initCd.json.can_claim}, 1st_allowed=${claim1.json.allowed}(${claim1.json.item_id}), 2nd_allowed=${claim2.json.allowed}(${claim2.json.reason}), remaining_sec=${remSec}`;
  });

  // 8) V8_LV40_SAVE_ROUNDTRIP
  await runCheck('V8_LV40_SAVE_ROUNDTRIP', async () => {
    const lv40Items = [
      { item_id: 'sword_judgment',  enhance: 12, qty: 1,   bag_slot: null, equip_slot: 'weapon', equipped: true },
      { item_id: 'helm_tomblord',   enhance: 9,  qty: 1,   bag_slot: null, equip_slot: 'helm',   equipped: true },
      { item_id: 'armor_goldplate', enhance: 9,  qty: 1,   bag_slot: null, equip_slot: 'armor',  equipped: true },
      { item_id: 'ar_sub_hero',     enhance: 8,  qty: 1,   bag_slot: null, equip_slot: 'sub',    equipped: true },
      { item_id: 'conc_potion',     enhance: 0,  qty: 150, bag_slot: 0,    equip_slot: null,     equipped: false }
    ];

    const save40 = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
      p_token: sessionToken,
      p_patch: {
        level: 40,
        exp: 1446578,
        cur: 1250000,
        warehouse_cur: 450000,
        stat_points: 117,
        alignment: 920,
        last_map: 'hellfire_plain',
        last_x: 21,
        last_y: 19,
        items: lv40Items
      }
    });

    if (save40.status !== 200 || save40.json?.ok !== true) {
      throw new Error(`Lv.40 저장 실패: ${save40.text}`);
    }
    const rejected40 = save40.json.rejected || [];
    if (rejected40.length !== 0) {
      throw new Error(`Lv.40 저장 필드 거부 발생: rejected=${JSON.stringify(rejected40)}`);
    }

    const get40 = await requestJson('POST', '/rest/v1/rpc/api_get_character', {
      p_token: sessionToken
    });
    const c = get40.json?.character || {};
    const weaponRow = (get40.json?.items || []).find(
      (it) => it.equipped === true && it.equip_slot === 'weapon'
    );
    const expectedPower = 40 * 120 + (12 + 9 + 9 + 8) * 45; // 6510

    if (
      c.level !== 40 ||
      Number(c.exp) !== 1446578 ||
      Number(c.cur) !== 1250000 ||
      Number(c.warehouse_cur) !== 450000 ||
      c.last_map !== 'hellfire_plain' ||
      c.power_score !== expectedPower ||
      weaponRow?.item_id !== 'sword_judgment' ||
      weaponRow?.enhance !== 12
    ) {
      throw new Error(
        `Lv.40 복원 불일치: level=${c.level}, exp=${c.exp}, cur=${c.cur}, wh=${c.warehouse_cur}, power=${c.power_score}, weapon=${JSON.stringify(weaponRow)}`
      );
    }

    return `level=${c.level}, exp=${c.exp}, cur=${c.cur}, warehouse_cur=${c.warehouse_cur}, weapon=${weaponRow.item_id}+${weaponRow.enhance}, power_score=${c.power_score}`;
  });

  console.log(`=== 검증 요약: ${passed} passed / ${failed} failed ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('치명적 검증 오류:', err);
  process.exit(1);
});
