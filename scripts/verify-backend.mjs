#!/usr/bin/env node
/* ==========================================================================
   verify-backend.mjs - 발트라 연대기 v2 백엔드 보안·잠금·전설·파티·거래·우편·결의단·성향/PvP 실측 스크립트
   - 외부 의존성 없이 Node.js 내장 fetch 만으로 V1~V13 검증 수행
   ========================================================================== */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  LEGENDARY_COOLDOWN_SECONDS,
  clampAlignment,
  getAlignmentTier,
  canEngagePvp,
  calcPvpDamage,
  calcPvpAlignmentDelta,
  calcPvpDeathPenalty
} from '../src/core/rules.js';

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
    if (status !== 200 || json?.ok !== true || Number(json?.max_level) !== 60) {
      throw new Error(`예상 HTTP 200 & ok=true & max_level=60, 실제 HTTP ${status}, 응답=${JSON.stringify(json)}`);
    }
    return `HTTP=${status}, ok=${json.ok}, max_level=${json.max_level}, schema_version=${json.schema_version}`;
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
    for (const socialTbl of [
      'parties',
      'party_members',
      'guilds',
      'guild_members',
      'guild_warehouse_items',
      'trades',
      'trade_items',
      'mails',
      'mail_items',
      'alignments'
    ]) {
      const socRes = await requestJson('GET', `/rest/v1/${socialTbl}?select=*`);
      const socRows = Array.isArray(socRes.json) ? socRes.json.length : 0;
      if ((socRes.status !== 401 && socRes.status !== 403) || socRows !== 0) {
        throw new Error(`${socialTbl} 직접 조회 미차단: HTTP=${socRes.status}`);
      }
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

    // 1차 동시(3중 병렬) 전설 획득 요청 -> 원자적으로 정확히 1건만 allowed === true 승인, 나머지 차단
    const raceClaims = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_claim_legendary_drop', {
        p_item_id: 'sword_judgment',
        p_monster_id: 'ember_tomb_lord',
        p_token: sessionToken
      }),
      requestJson('POST', '/rest/v1/rpc/api_claim_legendary_drop', {
        p_item_id: 'bow_abyss',
        p_monster_id: 'ember_tomb_lord',
        p_token: sessionToken
      }),
      requestJson('POST', '/rest/v1/rpc/api_claim_legendary_drop', {
        p_item_id: 'staff_eclipse',
        p_monster_id: 'ember_tomb_lord',
        p_token: sessionToken
      })
    ]);
    const allowedClaims = raceClaims.filter((r) => r.status === 200 && r.json?.allowed === true);
    const blockedClaims = raceClaims.filter(
      (r) => r.status === 200 && r.json?.allowed === false && r.json?.reason === 'DAILY_CAP_REACHED'
    );
    if (allowedClaims.length !== 1 || blockedClaims.length !== 2) {
      throw new Error(
        `동시 전설 클레임 원자성 위반: allowed=${allowedClaims.length}, blocked=${blockedClaims.length}, raw=${JSON.stringify(raceClaims.map((r) => r.json))}`
      );
    }
    const claim1 = allowedClaims[0];
    const claim1Rem = Number(claim1.json?.remaining_seconds || 0);
    if (
      claim1.json?.can_claim !== false ||
      !(claim1Rem > 0 && claim1Rem <= LEGENDARY_COOLDOWN_SECONDS)
    ) {
      throw new Error(`1차 전설 드롭 승인 또는 10초 쿨다운 범위 불일치: ${claim1.text}`);
    }

    // 직후 추가 연속 요청 -> allowed === false & DAILY_CAP_REACHED 및 0 < remaining <= 10 검증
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
      claim2.json?.last_item_id !== claim1.json.item_id ||
      !(remSec > 0 && remSec <= LEGENDARY_COOLDOWN_SECONDS)
    ) {
      throw new Error(`2차 전설 드롭 10초 쿨다운 차단 실패: ${claim2.text}`);
    }

    // 쿨다운 재조회 일관성 확인 (0 < remaining <= 10)
    const afterCd = await requestJson('POST', '/rest/v1/rpc/api_get_legendary_cooldown', {
      p_token: sessionToken
    });
    const afterRem = Number(afterCd.json?.remaining_seconds || 0);
    if (
      afterCd.json?.can_claim !== false ||
      afterCd.json?.claimed_today !== true ||
      afterCd.json?.last_item_id !== claim1.json.item_id ||
      !(afterRem > 0 && afterRem <= LEGENDARY_COOLDOWN_SECONDS)
    ) {
      throw new Error(`획득 후 10초 쿨다운 재조회 불일치: ${afterCd.text}`);
    }

    return `init_can_claim=${initCd.json.can_claim}, race_allowed=${allowedClaims.length}/3(${claim1.json.item_id}), 2nd_allowed=${claim2.json.allowed}(${claim2.json.reason}), remaining_sec=${remSec}/${LEGENDARY_COOLDOWN_SECONDS}`;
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

    // [G1-1] +30 최대 강화 저장·복원 및 +31 초과 거부 검증
    const lv40MaxItems = [
      { item_id: 'sword_judgment',  enhance: 30, qty: 1,   bag_slot: null, equip_slot: 'weapon', equipped: true },
      { item_id: 'helm_tomblord',   enhance: 30, qty: 1,   bag_slot: null, equip_slot: 'helm',   equipped: true },
      { item_id: 'armor_goldplate', enhance: 20, qty: 1,   bag_slot: null, equip_slot: 'armor',  equipped: true },
      { item_id: 'ar_sub_hero',     enhance: 15, qty: 1,   bag_slot: null, equip_slot: 'sub',    equipped: true },
      { item_id: 'conc_potion',     enhance: 0,  qty: 150, bag_slot: 0,    equip_slot: null,     equipped: false }
    ];
    const save30 = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
      p_token: sessionToken,
      p_patch: { items: lv40MaxItems }
    });
    if (save30.status !== 200 || save30.json?.ok !== true || (save30.json.rejected || []).length !== 0) {
      throw new Error(`+30 강화 저장 실패: ${save30.text}`);
    }

    const reject31 = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
      p_token: sessionToken,
      p_patch: {
        items: [
          { item_id: 'sword_judgment', enhance: 31, qty: 1, bag_slot: null, equip_slot: 'weapon', equipped: true }
        ]
      }
    });
    if (reject31.status !== 200 || !(reject31.json?.rejected || []).includes('items')) {
      throw new Error(`+31 강화 상한 초과 거부 실패: ${reject31.text}`);
    }

    const get30 = await requestJson('POST', '/rest/v1/rpc/api_get_character', {
      p_token: sessionToken
    });
    const c30 = get30.json?.character || {};
    const weapon30 = (get30.json?.items || []).find(
      (it) => it.equipped === true && it.equip_slot === 'weapon'
    );
    const expectedPower30 = 40 * 120 + (30 + 30 + 20 + 15) * 45; // 9075
    if (c30.power_score !== expectedPower30 || weapon30?.enhance !== 30) {
      throw new Error(
        `+30 복원·전투력 불일치: power=${c30.power_score}(expected=${expectedPower30}), weapon=${JSON.stringify(weapon30)}`
      );
    }

    // [G2-1] Lv.60 만렙 저장·EXP=0 클램핑·3구간 서버 스탯 정합 및 Lv.61 상한 초과 거부 검증
    const save60 = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
      p_token: sessionToken,
      p_patch: {
        level: 60,
        exp: 999999,
        stat_points: 177
      }
    });
    if (save60.status !== 200 || save60.json?.ok !== true || (save60.json.rejected || []).length !== 0) {
      throw new Error(`Lv.60 저장 실패: ${save60.text}`);
    }

    const reject61 = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
      p_token: sessionToken,
      p_patch: { level: 61 }
    });
    if (reject61.status !== 200 || !(reject61.json?.rejected || []).includes('level')) {
      throw new Error(`Lv.61 상한 초과 거부 실패: ${reject61.text}`);
    }

    const get60 = await requestJson('POST', '/rest/v1/rpc/api_get_character', {
      p_token: sessionToken
    });
    const c60 = get60.json?.character || {};
    const expectedPower60 = 60 * 120 + (30 + 30 + 20 + 15) * 45; // 11475
    const expectedMaxHp60 = 4716; // knight Lv.60(2310) + 장착 +30/+30/+20/+15 보너스(2406)
    if (
      c60.level !== 60 ||
      Number(c60.exp) !== 0 ||
      Number(c60.stat_points) !== 177 ||
      c60.power_score !== expectedPower60 ||
      Number(c60.max_hp) !== expectedMaxHp60
    ) {
      throw new Error(
        `Lv.60 복원 불일치: level=${c60.level}, exp=${c60.exp}, stat_points=${c60.stat_points}, max_hp=${c60.max_hp}(expected=${expectedMaxHp60}), power=${c60.power_score}(expected=${expectedPower60})`
      );
    }

    return `lv40_power=${c30.power_score}, lv60=(exp=${c60.exp}, max_hp=${c60.max_hp}, power=${c60.power_score}), weapon=${weapon30.item_id}+${weapon30.enhance}, reject31=items, reject61=level`;
  });

  // 9) V9_PARTY_4P_LIFECYCLE_CAP_EXP_AND_DELEGATION (Stage 4 / P4-1)
  await runCheck('V9_PARTY_4P_LIFECYCLE_CAP_EXP_AND_DELEGATION', async () => {
    const specs = [
      { name: '파티선봉1', cls: 'knight' },
      { name: '파티동료2', cls: 'elf' },
      { name: '파티동료3', cls: 'wizard' },
      { name: '파티동료4', cls: 'dark' },
      { name: '파티후보5', cls: 'knight' }
    ];
    const roster = [];

    try {
      // 1. 테스트 캐릭터 5명(4인 파티 + 5번째 초과 검증용 1명) 생성 및 초기 EXP=0 확인
      for (const sp of specs) {
        const cr = await requestJson('POST', '/rest/v1/rpc/api_create_character', {
          p_room: roomCode,
          p_name: sp.name,
          p_class: sp.cls,
          p_pin: '4141'
        });
        if (cr.status !== 200 || cr.json?.ok !== true || !cr.json?.character_id) {
          throw new Error(`파티 검증 캐릭터(${sp.name}) 생성 실패: ${cr.text}`);
        }
        roster.push({
          name: sp.name,
          cls: sp.cls,
          id: cr.json.character_id,
          token: cr.json.session_token
        });
      }

      const [c1, c2, c3, c4, c5] = roster;

      // 파티장(c1) 파티 생성 및 중복 생성 차단 확인
      const createPartyRes = await requestJson('POST', '/rest/v1/rpc/api_party_create', {
        p_session_token: c1.token,
        p_room_id: roomCode
      });
      if (
        createPartyRes.status !== 200 ||
        createPartyRes.json?.ok !== true ||
        createPartyRes.json?.party?.leader_character_id !== c1.id ||
        createPartyRes.json?.party?.max_members !== 4 ||
        createPartyRes.json?.members?.length !== 1
      ) {
        throw new Error(`파티 생성 실패: ${createPartyRes.text}`);
      }
      const partyId = createPartyRes.json.party.id;

      const dupCreate = await requestJson('POST', '/rest/v1/rpc/api_party_create', {
        p_session_token: c1.token,
        p_room_id: roomCode
      });
      if (dupCreate.json?.ok !== false || dupCreate.json?.code !== 'ALREADY_IN_PARTY') {
        throw new Error(`중복 파티 생성 미차단: ${dupCreate.text}`);
      }

      // 정원 미만 상태에서 c2, c3, c4, c5 초대 발행 (동시 수락 경쟁 시 5번째 수락 차단까지 함께 검증)
      for (const target of [c2, c3, c4, c5]) {
        const invRes = await requestJson('POST', '/rest/v1/rpc/api_party_invite', {
          p_session_token: c1.token,
          p_target_character_id: target.id
        });
        if (invRes.status !== 200 || invRes.json?.ok !== true || invRes.json?.status !== 'invited') {
          throw new Error(`${target.name} 초대 실패: ${invRes.text}`);
        }
      }

      // c2 초대 목록 조회 확인
      const c2PreState = await requestJson('POST', '/rest/v1/rpc/api_party_get_state', {
        p_session_token: c2.token
      });
      if (!Array.isArray(c2PreState.json?.invites) || c2PreState.json.invites.length !== 1) {
        throw new Error(`초대 목록 조회 불일치: ${c2PreState.text}`);
      }

      // c2 -> c3 -> c4 순서대로 수락하여 4인 파티 완성
      for (const member of [c2, c3, c4]) {
        const accRes = await requestJson('POST', '/rest/v1/rpc/api_party_accept', {
          p_session_token: member.token,
          p_party_id: partyId
        });
        if (accRes.status !== 200 || accRes.json?.ok !== true) {
          throw new Error(`${member.name} 파티 수락 실패: ${accRes.text}`);
        }
      }

      const fullState = await requestJson('POST', '/rest/v1/rpc/api_party_get_state', {
        p_session_token: c1.token
      });
      if (
        fullState.json?.ok !== true ||
        fullState.json?.party?.member_count !== 4 ||
        fullState.json?.members?.length !== 4
      ) {
        throw new Error(`4인 파티 구성 상태 불일치: ${fullState.text}`);
      }

      // 2. 제5의 캐릭터(c5) 수락 시도 및 추가 초대 시도 모두 PARTY_FULL 차단 확인
      const fifthAccept = await requestJson('POST', '/rest/v1/rpc/api_party_accept', {
        p_session_token: c5.token,
        p_party_id: partyId
      });
      if (fifthAccept.json?.ok !== false || fifthAccept.json?.code !== 'PARTY_FULL') {
        throw new Error(`5인째 수락 PARTY_FULL 미차단: ${fifthAccept.text}`);
      }

      const fifthInvite = await requestJson('POST', '/rest/v1/rpc/api_party_invite', {
        p_session_token: c1.token,
        p_target_character_id: c5.id
      });
      if (fifthInvite.json?.ok !== false || fifthInvite.json?.code !== 'PARTY_FULL') {
        throw new Error(`4인 만원 상태 추가 초대 PARTY_FULL 미차단: ${fifthInvite.text}`);
      }

      // 과다 EXP 입력 상한 가드 확인
      const overCapExp = await requestJson('POST', '/rest/v1/rpc/api_party_distribute_exp', {
        p_session_token: c1.token,
        p_base_exp: 500000,
        p_monster_id: 'ember_tomb_lord'
      });
      if (overCapExp.json?.ok !== false || overCapExp.json?.code !== 'EXP_CAP_EXCEEDED') {
        throw new Error(`비정상 과다 EXP 상한 가드 미작동: ${overCapExp.text}`);
      }

      // 3. [G3-2] 4인 파티 보스(ember_tomb_lord, base_exp=7800) 처치 EXP 전원 분배 및 DB 재조회 검증
      //    4인 협동 보너스 180%: total = floor(7800 * 1.80) = 14040, 균등 몫 = 3510 EXP/인
      //    Lv.1->2(110) + Lv.2->3(560) + Lv.3->4(1454) = 2124 소모 -> 전원 Lv.4, 잔여 EXP 1386
      const distRes = await requestJson('POST', '/rest/v1/rpc/api_party_distribute_exp', {
        p_session_token: c1.token,
        p_base_exp: 7800,
        p_monster_id: 'ember_tomb_lord'
      });
      if (
        distRes.status !== 200 ||
        distRes.json?.ok !== true ||
        distRes.json?.member_count !== 4 ||
        distRes.json?.active_member_count !== 4 ||
        distRes.json?.bonus_pct !== 180 ||
        Number(distRes.json?.total_party_exp) !== 14040 ||
        Number(distRes.json?.total_distributed_exp) !== 14040 ||
        Number(distRes.json?.exp_per_member) !== 3510 ||
        distRes.json?.distributions?.length !== 4
      ) {
        throw new Error(`4인 보스 EXP(180%) 분배 응답 불일치: ${distRes.text}`);
      }

      for (const member of [c1, c2, c3, c4]) {
        const reload = await requestJson('POST', '/rest/v1/rpc/api_get_character', {
          p_token: member.token
        });
        const ch = reload.json?.character || {};
        if (ch.level !== 4 || Number(ch.exp) !== 1386) {
          throw new Error(
            `${member.name} DB EXP 반영 불일치: 예상 Lv.4/EXP=1386(총 +3510), 실제 Lv.${ch.level}/EXP=${ch.exp}`
          );
        }
      }

      // 3-B. [G3-2 방어 가드] 부풀려진 파티 배율(>180% 또는 활성 인원 허용치 초과) 및 비소속 캐릭터 페이로드 차단 검증
      const overMultRes = await requestJson('POST', '/rest/v1/rpc/api_party_distribute_exp', {
        p_session_token: c1.token,
        p_base_exp: 500,
        p_monster_id: 'orc_warrior',
        p_bonus_pct: 220
      });
      if (overMultRes.json?.ok !== false || overMultRes.json?.code !== 'PARTY_MULTIPLIER_EXCEEDED') {
        throw new Error(`비정상 파티 배율(>180%) 가드 미작동: ${overMultRes.text}`);
      }

      const activeOverMultRes = await requestJson('POST', '/rest/v1/rpc/api_party_distribute_exp', {
        p_session_token: c1.token,
        p_base_exp: 500,
        p_monster_id: 'orc_warrior',
        p_active_member_ids: [c1.id, c2.id],
        p_bonus_pct: 155
      });
      if (activeOverMultRes.json?.ok !== false || activeOverMultRes.json?.code !== 'PARTY_MULTIPLIER_EXCEEDED') {
        throw new Error(`활성 2인(130%) 초과 배율(155%) 가드 미작동: ${activeOverMultRes.text}`);
      }

      const outsiderActiveRes = await requestJson('POST', '/rest/v1/rpc/api_party_distribute_exp', {
        p_session_token: c1.token,
        p_base_exp: 500,
        p_monster_id: 'orc_warrior',
        p_active_member_ids: [c1.id, c5.id]
      });
      if (outsiderActiveRes.json?.ok !== false || outsiderActiveRes.json?.code !== 'NON_PARTY_MEMBER_PAYLOAD') {
        throw new Error(`비소속 활성 파티원 ID 페이로드 미차단: ${outsiderActiveRes.text}`);
      }

      const outsiderContribRes = await requestJson('POST', '/rest/v1/rpc/api_party_distribute_exp', {
        p_session_token: c1.token,
        p_base_exp: 500,
        p_monster_id: 'orc_warrior',
        p_contributions: [{ actorId: c5.id, damageDealt: 900 }]
      });
      if (outsiderContribRes.json?.ok !== false || outsiderContribRes.json?.code !== 'NON_PARTY_MEMBER_PAYLOAD') {
        throw new Error(`비소속 기여도 페이로드 미차단: ${outsiderContribRes.text}`);
      }

      // 3-C. [G3-2 만렙 혼합 + 3인 활성(155%) + 탱커 하한(0.22) + 배치 멱등 키 중복 방지]
      //      c4를 Lv.60 만렙으로 승격한 뒤 활성 3인(c1 기사, c2 엘프, c4 만렙 암살자) 배치 정산 실행
      const saveMaxC4 = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: c4.token,
        p_patch: { level: 60, exp: 0 }
      });
      if (saveMaxC4.json?.ok !== true || saveMaxC4.json?.server_state?.level !== 60) {
        throw new Error(`c4 Lv.60 테스트 상태 저장 실패: ${saveMaxC4.text}`);
      }

      const batchKey = `v9_g3_2_batch_${Date.now()}`;
      const mixedPayload = {
        p_session_token: c1.token,
        p_base_exp: 1000,
        p_monster_id: 'stone_golem',
        p_batch_key: batchKey,
        p_batch_seq: 1,
        p_active_member_ids: [c1.id, c2.id, c4.id],
        p_contributions: [
          { actorId: c1.id, damageDealt: 15, damageTaken: 40, aggro: 20, meleeHits: 2 },
          { actorId: c2.id, damageDealt: 900, damageTaken: 200, aggro: 0, meleeHits: 0 },
          { actorId: c4.id, damageDealt: 900, damageTaken: 200, aggro: 0, meleeHits: 4 }
        ]
      };
      const mixedRes = await requestJson('POST', '/rest/v1/rpc/api_party_distribute_exp', mixedPayload);
      const distByCid = Object.fromEntries(
        (mixedRes.json?.distributions || []).map((d) => [d.character_id, d])
      );
      if (
        mixedRes.json?.ok !== true ||
        mixedRes.json?.duplicate_batch !== false ||
        mixedRes.json?.active_member_count !== 3 ||
        mixedRes.json?.bonus_pct !== 155 ||
        Number(mixedRes.json?.total_party_exp) !== 1550 ||
        Number(mixedRes.json?.total_distributed_exp) > Number(mixedRes.json?.total_party_exp) ||
        Number(distByCid[c1.id]?.exp_share) < 341 ||
        distByCid[c3.id]?.active !== false ||
        Number(distByCid[c3.id]?.gained_exp) !== 0 ||
        distByCid[c4.id]?.after_level !== 60 ||
        Number(distByCid[c4.id]?.after_exp) !== 0 ||
        Number(distByCid[c4.id]?.gained_exp) !== 0 ||
        distByCid[c4.id]?.max_level_clamped !== true
      ) {
        throw new Error(`3인 활성(155%)·탱커하한·만렙 클램핑 정산 불일치: ${mixedRes.text}`);
      }

      const c1AfterFirst = await requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: c1.token });
      const dupBatchRes = await requestJson('POST', '/rest/v1/rpc/api_party_distribute_exp', mixedPayload);
      const c1AfterDup = await requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: c1.token });
      if (
        dupBatchRes.json?.ok !== true ||
        dupBatchRes.json?.duplicate_batch !== true ||
        c1AfterDup.json?.character?.level !== c1AfterFirst.json?.character?.level ||
        Number(c1AfterDup.json?.character?.exp) !== Number(c1AfterFirst.json?.character?.exp)
      ) {
        throw new Error(`배치 멱등 키 중복 정산 차단 실패: ${dupBatchRes.text}`);
      }

      // 미가입 5번째 캐릭터는 Lv.1 / EXP 0 유지 확인
      const c5Reload = await requestJson('POST', '/rest/v1/rpc/api_get_character', {
        p_token: c5.token
      });
      if (c5Reload.json?.character?.level !== 1 || Number(c5Reload.json?.character?.exp) !== 0) {
        throw new Error(`비파티원(c5)에게 EXP가 잘못 지급됨: ${c5Reload.text}`);
      }

      // 4. 파티장(c1) 탈퇴 시 최초 합류 파티원(c2)에게 파티장 자동 위임 확인
      const leaveLeader = await requestJson('POST', '/rest/v1/rpc/api_party_leave', {
        p_session_token: c1.token
      });
      if (
        leaveLeader.status !== 200 ||
        leaveLeader.json?.ok !== true ||
        leaveLeader.json?.disbanded !== false ||
        leaveLeader.json?.remaining_count !== 3 ||
        leaveLeader.json?.new_leader_character_id !== c2.id
      ) {
        throw new Error(`파티장 자동 위임 실패: ${leaveLeader.text}`);
      }

      const afterLeaveState = await requestJson('POST', '/rest/v1/rpc/api_party_get_state', {
        p_session_token: c2.token
      });
      const c2Row = (afterLeaveState.json?.members || []).find((m) => m.character_id === c2.id);
      if (
        afterLeaveState.json?.party?.leader_character_id !== c2.id ||
        afterLeaveState.json?.members?.length !== 3 ||
        c2Row?.is_leader !== true
      ) {
        throw new Error(`위임 후 파티 상태 재조회 불일치: ${afterLeaveState.text}`);
      }

      return `members=4/4, 5th_accept=${fifthAccept.json.code}, 5th_invite=${fifthInvite.json.code}, boss_exp_180pct_each=+${distRes.json.exp_per_member}(Lv.4/1386), mixed3p_155pct_tankFloor=+${distByCid[c1.id].exp_share}/lv60Clamped=true/idemDup=true, delegated_leader=${c2.name}`;
    } finally {
      // 남은 파티원 전원 탈퇴(해산) 정리
      for (const m of roster) {
        if (m?.token) {
          await requestJson('POST', '/rest/v1/rpc/api_party_leave', {
            p_session_token: m.token
          }).catch(() => {});
        }
      }
    }
  });

  // 10) V10_TRADE_ROW_LOCK_RESET_RACE_AND_CONSERVATION (Stage 4 / P4-2)
  await runCheck('V10_TRADE_ROW_LOCK_RESET_RACE_AND_CONSERVATION', async () => {
    let tradeId = null;
    let tokenA = '';
    let tokenB = '';

    try {
      // 1. 테스트 캐릭터 A, B 생성 및 초기 자산(A: +7 무기 & 12,000 크로니아 / B: 별철 6개·농축약 20개 & 8,000 크로니아) 세팅
      const crA = await requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: roomCode,
        p_name: '거래기사A',
        p_class: 'knight',
        p_pin: '4242'
      });
      const crB = await requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: roomCode,
        p_name: '거래상인B',
        p_class: 'elf',
        p_pin: '4242'
      });
      if (!crA.json?.ok || !crB.json?.ok) {
        throw new Error(`거래 검증 캐릭터 생성 실패: A=${crA.text}, B=${crB.text}`);
      }

      const idA = crA.json.character_id;
      const idB = crB.json.character_id;
      tokenA = crA.json.session_token;
      tokenB = crB.json.session_token;

      const initCurA = 12000;
      const initCurB = 8000;
      const totalCurBefore = initCurA + initCurB; // 20,000

      const setupA = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenA,
        p_patch: {
          cur: initCurA,
          items: [
            { item_id: 'wp_knight_1', enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'weapon', equipped: true },
            { item_id: 'ar_helm_1',   enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'helm',   equipped: true },
            { item_id: 'ar_chain_1',  enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'armor',  equipped: true },
            { item_id: 'ar_shield_1', enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'sub',    equipped: true },
            { item_id: 'wp_knight_2', enhance: 7, qty: 1,  bag_slot: 50,   equip_slot: 'weapon', equipped: false },
            { item_id: 'red_potion',  enhance: 0, qty: 10, bag_slot: 0,    equip_slot: null,     equipped: false }
          ]
        }
      });
      const setupB = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenB,
        p_patch: {
          cur: initCurB,
          items: [
            { item_id: 'wp_elf_1',    enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'weapon', equipped: true },
            { item_id: 'ar_elfcap_1', enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'helm',   equipped: true },
            { item_id: 'ar_tunic_1',  enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'armor',  equipped: true },
            { item_id: 'ar_cloak_1',  enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'sub',    equipped: true },
            { item_id: 'star_iron',   enhance: 0, qty: 6,  bag_slot: 0,    equip_slot: null,     equipped: false },
            { item_id: 'conc_potion', enhance: 0, qty: 20, bag_slot: 1,    equip_slot: null,     equipped: false }
          ]
        }
      });
      if (!setupA.json?.ok || !setupB.json?.ok) {
        throw new Error(`초기 자산 저장 실패: A=${setupA.text}, B=${setupB.text}`);
      }

      const preA = await requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA });
      const equippedWeaponA = (preA.json?.items || []).find(
        (it) => it.equipped === true && it.equip_slot === 'weapon'
      );
      const plus7BagWeaponA = (preA.json?.items || []).find(
        (it) => it.equipped === false && it.item_id === 'wp_knight_2' && it.enhance === 7
      );
      if (!equippedWeaponA || !plus7BagWeaponA) {
        throw new Error(`A 인벤토리 사전 조회 실패: ${preA.text}`);
      }

      // 자기 자신 거래 요청 차단 확인
      const selfReq = await requestJson('POST', '/rest/v1/rpc/api_trade_request', {
        p_session_token: tokenA,
        p_target_character_id: idA
      });
      if (selfReq.json?.ok !== false || selfReq.json?.code !== 'SELF_TRADE_NOT_ALLOWED') {
        throw new Error(`자기 자신 거래 미차단: ${selfReq.text}`);
      }

      // 거래 요청 (A -> B) 및 다중 거래 차단 확인
      const reqTrade = await requestJson('POST', '/rest/v1/rpc/api_trade_request', {
        p_session_token: tokenA,
        p_target_character_id: idB
      });
      if (reqTrade.status !== 200 || reqTrade.json?.ok !== true || reqTrade.json?.status !== 'requested') {
        throw new Error(`거래 요청 생성 실패: ${reqTrade.text}`);
      }
      tradeId = reqTrade.json.trade_id;

      const dupTrade = await requestJson('POST', '/rest/v1/rpc/api_trade_request', {
        p_session_token: tokenB,
        p_target_character_id: idA
      });
      if (dupTrade.json?.ok !== false || dupTrade.json?.code !== 'CHARACTER_IN_ACTIVE_TRADE') {
        throw new Error(`다중 활성 거래 미차단: ${dupTrade.text}`);
      }

      // B 수락 -> active 전환
      const acceptTrade = await requestJson('POST', '/rest/v1/rpc/api_trade_respond', {
        p_session_token: tokenB,
        p_trade_id: tradeId,
        p_accept: true
      });
      if (acceptTrade.status !== 200 || acceptTrade.json?.ok !== true || acceptTrade.json?.status !== 'active') {
        throw new Error(`거래 수락 실패: ${acceptTrade.text}`);
      }

      // 장착 중인 무기 등록 시도 -> ITEM_EQUIPPED 차단 확인
      const eqBlocked = await requestJson('POST', '/rest/v1/rpc/api_trade_set_offer', {
        p_session_token: tokenA,
        p_trade_id: tradeId,
        p_cur: 0,
        p_items: [{ character_item_id: equippedWeaponA.id, qty: 1 }]
      });
      if (eqBlocked.json?.ok !== false || eqBlocked.json?.code !== 'ITEM_EQUIPPED') {
        throw new Error(`장착 아이템 등록 ITEM_EQUIPPED 미차단: ${eqBlocked.text}`);
      }

      // 2. 양측 오퍼 등록 후 A 선확정 -> B 오퍼 수정 시 A 확정 자동 리셋 및 offer_version 증가 검증
      const offerA = await requestJson('POST', '/rest/v1/rpc/api_trade_set_offer', {
        p_session_token: tokenA,
        p_trade_id: tradeId,
        p_cur: 2500,
        p_items: [{ character_item_id: plus7BagWeaponA.id, qty: 1 }]
      });
      if (!offerA.json?.ok || offerA.json?.offer_version !== 1) {
        throw new Error(`A 오퍼 등록 실패: ${offerA.text}`);
      }

      const offerB1 = await requestJson('POST', '/rest/v1/rpc/api_trade_set_offer', {
        p_session_token: tokenB,
        p_trade_id: tradeId,
        p_cur: 500,
        p_items: [{ item_id: 'star_iron', qty: 2 }]
      });
      if (!offerB1.json?.ok || offerB1.json?.offer_version !== 2) {
        throw new Error(`B 1차 오퍼 등록 실패: ${offerB1.text}`);
      }

      // A가 version=2 기준으로 먼저 확정
      const preConfirmA = await requestJson('POST', '/rest/v1/rpc/api_trade_confirm', {
        p_session_token: tokenA,
        p_trade_id: tradeId,
        p_expected_version: 2
      });
      if (
        !preConfirmA.json?.ok ||
        preConfirmA.json?.status !== 'waiting_partner' ||
        preConfirmA.json?.initiator_confirmed !== true
      ) {
        throw new Error(`A 선확정 상태 불일치: ${preConfirmA.text}`);
      }

      // B가 오퍼를 변경(900 크로니아 + 별철 4개 + 농축 회복약 10개) -> A 확정 즉시 false 리셋 & version=3
      const offerB2 = await requestJson('POST', '/rest/v1/rpc/api_trade_set_offer', {
        p_session_token: tokenB,
        p_trade_id: tradeId,
        p_cur: 900,
        p_items: [
          { item_id: 'star_iron', qty: 4 },
          { item_id: 'conc_potion', qty: 10 }
        ]
      });
      if (
        !offerB2.json?.ok ||
        offerB2.json?.offer_version !== 3 ||
        offerB2.json?.trade?.initiator_confirmed !== false ||
        offerB2.json?.trade?.partner_confirmed !== false
      ) {
        throw new Error(`오퍼 수정 후 확정 리셋/버전 증가 실패: ${offerB2.text}`);
      }

      // 구버전(expected_version=2)으로 확정 시도 -> OFFER_VERSION_MISMATCH 거부 확인
      const staleConfirm = await requestJson('POST', '/rest/v1/rpc/api_trade_confirm', {
        p_session_token: tokenB,
        p_trade_id: tradeId,
        p_expected_version: 2
      });
      if (staleConfirm.json?.ok !== false || staleConfirm.json?.code !== 'OFFER_VERSION_MISMATCH') {
        throw new Error(`구버전 오퍼 확정 미차단: ${staleConfirm.text}`);
      }

      // 3. 동시성 경쟁(Promise.all): A·B 동시 확정 및 더블클릭 병렬 4건 전송 -> settled === true 정확히 1건 검증
      const raceCalls = await Promise.all([
        requestJson('POST', '/rest/v1/rpc/api_trade_confirm', {
          p_session_token: tokenA,
          p_trade_id: tradeId,
          p_expected_version: 3
        }),
        requestJson('POST', '/rest/v1/rpc/api_trade_confirm', {
          p_session_token: tokenB,
          p_trade_id: tradeId,
          p_expected_version: 3
        }),
        requestJson('POST', '/rest/v1/rpc/api_trade_confirm', {
          p_session_token: tokenA,
          p_trade_id: tradeId,
          p_expected_version: 3
        }),
        requestJson('POST', '/rest/v1/rpc/api_trade_confirm', {
          p_session_token: tokenB,
          p_trade_id: tradeId,
          p_expected_version: 3
        })
      ]);

      for (const rc of raceCalls) {
        if (rc.status !== 200 || rc.json?.ok !== true) {
          throw new Error(`동시 확정 경쟁 중 오류 응답 발생: HTTP=${rc.status}, body=${rc.text}`);
        }
      }

      const settledHits = raceCalls.filter((r) => r.json?.settled === true);
      const nonSettledHits = raceCalls.filter(
        (r) =>
          r.json?.settled === false &&
          (r.json?.status === 'waiting_partner' || r.json?.already_completed === true)
      );
      if (settledHits.length !== 1 || nonSettledHits.length !== 3) {
        throw new Error(
          `동시 확정 정산 횟수 불일치: settled=${settledHits.length}건, raw=${JSON.stringify(raceCalls.map((r) => r.json))}`
        );
      }

      // 정산 완료된 거래 취소 시도 차단 확인
      const cancelCompleted = await requestJson('POST', '/rest/v1/rpc/api_trade_cancel', {
        p_session_token: tokenA,
        p_trade_id: tradeId
      });
      if (cancelCompleted.json?.ok !== false || cancelCompleted.json?.code !== 'TRADE_ALREADY_COMPLETED') {
        throw new Error(`완료된 거래 취소 차단 실패: ${cancelCompleted.text}`);
      }

      // 4. DB 재조회로 크로니아 총량 보존 및 +7 무기·재료·소모품 무손실/무복사 이전 검증
      const [postA, postB] = await Promise.all([
        requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA }),
        requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenB })
      ]);

      const curAfterA = Number(postA.json?.character?.cur ?? -1);
      const curAfterB = Number(postB.json?.character?.cur ?? -1);
      const expectedCurA = initCurA - 2500 + 900; // 10,400
      const expectedCurB = initCurB - 900 + 2500; // 9,600
      const totalCurAfter = curAfterA + curAfterB;

      if (curAfterA !== expectedCurA || curAfterB !== expectedCurB || totalCurAfter !== totalCurBefore) {
        throw new Error(
          `크로니아 보존 불일치: 전=${totalCurBefore}(12000+8000), 후=${totalCurAfter}(A=${curAfterA}, B=${curAfterB})`
        );
      }

      const itemsA = postA.json?.items || [];
      const itemsB = postB.json?.items || [];

      const aPlus7Count = itemsA.filter((it) => it.item_id === 'wp_knight_2').length;
      const bPlus7Weapons = itemsB.filter(
        (it) => it.item_id === 'wp_knight_2' && it.equipped === false && it.enhance === 7 && it.qty === 1
      );
      const aStarIron = itemsA
        .filter((it) => it.item_id === 'star_iron')
        .reduce((acc, it) => acc + Number(it.qty || 0), 0);
      const bStarIron = itemsB
        .filter((it) => it.item_id === 'star_iron')
        .reduce((acc, it) => acc + Number(it.qty || 0), 0);
      const aConcPot = itemsA
        .filter((it) => it.item_id === 'conc_potion')
        .reduce((acc, it) => acc + Number(it.qty || 0), 0);
      const bConcPot = itemsB
        .filter((it) => it.item_id === 'conc_potion')
        .reduce((acc, it) => acc + Number(it.qty || 0), 0);

      if (
        aPlus7Count !== 0 ||
        bPlus7Weapons.length !== 1 ||
        aStarIron !== 4 ||
        bStarIron !== 2 ||
        aStarIron + bStarIron !== 6 ||
        aConcPot !== 10 ||
        bConcPot !== 10 ||
        aConcPot + bConcPot !== 20
      ) {
        throw new Error(
          `아이템 이전/보존 불일치: A_wp2=${aPlus7Count}, B_wp2(+7)=${bPlus7Weapons.length}, star_iron=(${aStarIron}+${bStarIron}), conc_potion=(${aConcPot}+${bConcPot})`
        );
      }

      tradeId = null;
      return `equipped_block=${eqBlocked.json.code}, reset_ver=2->${offerB2.json.offer_version}(A_conf=false), race_settled=${settledHits.length}/4, cur_conserved=${totalCurBefore}->${totalCurAfter}(A=${curAfterA},B=${curAfterB}), wp_knight_2+7->B(${bPlus7Weapons.length}개), star_iron=4+2/6`;
    } finally {
      if (tradeId && tokenA) {
        await requestJson('POST', '/rest/v1/rpc/api_trade_cancel', {
          p_session_token: tokenA,
          p_trade_id: tradeId
        }).catch(() => {});
      }
    }
  });

  // 11) V11_MAIL_ESCROW_GUARD_RACE_AND_CONSERVATION (Stage 4 / P4-3)
  await runCheck('V11_MAIL_ESCROW_GUARD_RACE_AND_CONSERVATION', async () => {
    const mailRoomCode = `vfy_m_${String(Date.now()).slice(-5)}_${randSuffix}`;

    // 1. 발신자 A, 수신자 B, 제3자 C 생성 및 초기 자산 부여
    const [crA, crB, crC] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: mailRoomCode,
        p_name: '우편발신A',
        p_class: 'knight',
        p_pin: '4343'
      }),
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: mailRoomCode,
        p_name: '우편수신B',
        p_class: 'elf',
        p_pin: '4343'
      }),
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: mailRoomCode,
        p_name: '우편제3자C',
        p_class: 'wizard',
        p_pin: '4343'
      })
    ]);

    if (!crA.json?.ok || !crB.json?.ok || !crC.json?.ok) {
      throw new Error(`우편 검증 캐릭터 생성 실패: A=${crA.text}, B=${crB.text}, C=${crC.text}`);
    }

    const tokenA = crA.json.session_token;
    const tokenB = crB.json.session_token;
    const tokenC = crC.json.session_token;

    const initCurA = 15000;
    const initCurB = 4000;
    const totalCurBefore = initCurA + initCurB; // 19,000
    const attachedCur = 3500;

    const [saveInitA, saveInitB] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenA,
        p_patch: {
          cur: initCurA,
          items: [
            { item_id: 'wp_knight_1', enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'weapon', equipped: true },
            { item_id: 'ar_helm_1',   enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'helm',   equipped: true },
            { item_id: 'ar_chain_1',  enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'armor',  equipped: true },
            { item_id: 'ar_shield_1', enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'sub',    equipped: true },
            { item_id: 'wp_knight_2', enhance: 5, qty: 1,  bag_slot: 50,   equip_slot: 'weapon', equipped: false },
            { item_id: 'star_iron',   enhance: 0, qty: 10, bag_slot: 0,    equip_slot: null,     equipped: false },
            { item_id: 'conc_potion', enhance: 0, qty: 25, bag_slot: 1,    equip_slot: null,     equipped: false }
          ]
        }
      }),
      requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenB,
        p_patch: {
          cur: initCurB,
          items: [
            { item_id: 'wp_elf_1',    enhance: 0, qty: 1, bag_slot: null, equip_slot: 'weapon', equipped: true },
            { item_id: 'ar_elfcap_1', enhance: 0, qty: 1, bag_slot: null, equip_slot: 'helm',   equipped: true },
            { item_id: 'ar_tunic_1',  enhance: 0, qty: 1, bag_slot: null, equip_slot: 'armor',  equipped: true },
            { item_id: 'ar_cloak_1',  enhance: 0, qty: 1, bag_slot: null, equip_slot: 'sub',    equipped: true },
            { item_id: 'star_iron',   enhance: 0, qty: 3, bag_slot: 0,    equip_slot: null,     equipped: false }
          ]
        }
      })
    ]);

    if (!saveInitA.json?.ok || !saveInitB.json?.ok) {
      throw new Error(`우편 초기 자산 세팅 실패: A=${saveInitA.text}, B=${saveInitB.text}`);
    }

    const preA = await requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA });
    const equippedWeaponA = (preA.json?.items || []).find(
      (it) => it.equipped === true && it.equip_slot === 'weapon'
    );
    const plus5BagWeaponA = (preA.json?.items || []).find(
      (it) => it.equipped === false && it.item_id === 'wp_knight_2' && it.enhance === 5
    );
    if (!equippedWeaponA || !plus5BagWeaponA) {
      throw new Error(`A 인벤토리 사전 조회 실패: ${preA.text}`);
    }

    // 2. 가드 검증: 자기 자신 발송, 장착 아이템 첨부, 보유량 초과 크로니아 첨부 차단
    const selfSend = await requestJson('POST', '/rest/v1/rpc/api_mail_send', {
      p_session_token: tokenA,
      p_recipient_name: '우편발신A',
      p_title: '자가 발송 시도',
      p_cur: 100
    });
    if (selfSend.json?.ok !== false || selfSend.json?.code !== 'SELF_MAIL_NOT_ALLOWED') {
      throw new Error(`자기 자신 우편 발송 미차단: ${selfSend.text}`);
    }

    const equipSend = await requestJson('POST', '/rest/v1/rpc/api_mail_send', {
      p_session_token: tokenA,
      p_recipient_name: '우편수신B',
      p_title: '장착 장비 첨부 시도',
      p_cur: 0,
      p_items: [{ character_item_id: equippedWeaponA.id, qty: 1 }]
    });
    if (equipSend.json?.ok !== false || equipSend.json?.code !== 'ITEM_EQUIPPED') {
      throw new Error(`장착 장비 우편 첨부 미차단: ${equipSend.text}`);
    }

    const overCurSend = await requestJson('POST', '/rest/v1/rpc/api_mail_send', {
      p_session_token: tokenA,
      p_recipient_name: '우편수신B',
      p_title: '초과 화폐 첨부 시도',
      p_cur: 99999
    });
    if (overCurSend.json?.ok !== false || overCurSend.json?.code !== 'INSUFFICIENT_CURRENCY') {
      throw new Error(`보유량 초과 크로니아 첨부 미차단: ${overCurSend.text}`);
    }

    // 3. 발송 에스크로 실측: 닉네임 지정으로 B에게 3,500 크로니아 + +5 무기 + 별철 4개 + 농축약 10개 발송
    const sendRes = await requestJson('POST', '/rest/v1/rpc/api_mail_send', {
      p_session_token: tokenA,
      p_recipient_name: '  우편수신B  ',
      p_title: '전선 지원 보급품',
      p_body: '+5 강화 무기와 별철·농축 회복약을 보냅니다.',
      p_cur: attachedCur,
      p_items: [
        { character_item_id: plus5BagWeaponA.id, qty: 1 },
        { item_id: 'star_iron', qty: 4 },
        { item_id: 'conc_potion', qty: 10 }
      ]
    });
    if (sendRes.status !== 200 || sendRes.json?.ok !== true || !sendRes.json?.mail_id) {
      throw new Error(`우편 발송 실패: ${sendRes.text}`);
    }
    const mailId = sendRes.json.mail_id;

    // B 수령 전 DB 재조회 -> A 자산 즉시 차감 & B 자산 아직 미지급(에스크로 보관) 확인
    const [escrowA, escrowB] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA }),
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenB })
    ]);
    const escrowCurA = Number(escrowA.json?.character?.cur ?? -1);
    const escrowCurB = Number(escrowB.json?.character?.cur ?? -1);
    const escrowItemsA = escrowA.json?.items || [];
    const escrowItemsB = escrowB.json?.items || [];
    const escrowWpA = escrowItemsA.filter((it) => it.item_id === 'wp_knight_2').length;
    const escrowWpB = escrowItemsB.filter((it) => it.item_id === 'wp_knight_2').length;
    const escrowStarA = escrowItemsA
      .filter((it) => it.item_id === 'star_iron')
      .reduce((acc, it) => acc + Number(it.qty || 0), 0);
    const escrowStarB = escrowItemsB
      .filter((it) => it.item_id === 'star_iron')
      .reduce((acc, it) => acc + Number(it.qty || 0), 0);

    if (
      escrowCurA !== 11500 ||
      escrowCurB !== 4000 ||
      escrowWpA !== 0 ||
      escrowWpB !== 0 ||
      escrowStarA !== 6 ||
      escrowStarB !== 3
    ) {
      throw new Error(
        `발송 직후 에스크로 상태 불일치: A_cur=${escrowCurA}(예상11500), B_cur=${escrowCurB}(예상4000), wp=(${escrowWpA},${escrowWpB}), star=(${escrowStarA},${escrowStarB})`
      );
    }

    // 4. 권한 및 미수령 첨부 삭제 보호 검증
    const thirdRead = await requestJson('POST', '/rest/v1/rpc/api_mail_read', {
      p_session_token: tokenC,
      p_mail_id: mailId
    });
    if (thirdRead.json?.ok !== false || thirdRead.json?.code !== 'FORBIDDEN') {
      throw new Error(`제3자 우편 열람 미차단: ${thirdRead.text}`);
    }

    const thirdClaim = await requestJson('POST', '/rest/v1/rpc/api_mail_claim', {
      p_session_token: tokenC,
      p_mail_id: mailId
    });
    if (thirdClaim.json?.ok !== false || thirdClaim.json?.code !== 'FORBIDDEN_NOT_RECIPIENT') {
      throw new Error(`제3자 우편 수령 FORBIDDEN_NOT_RECIPIENT 미차단: ${thirdClaim.text}`);
    }

    const prematureDelete = await requestJson('POST', '/rest/v1/rpc/api_mail_delete', {
      p_session_token: tokenB,
      p_mail_id: mailId
    });
    if (prematureDelete.json?.ok !== false || prematureDelete.json?.code !== 'UNCLAIMED_ATTACHMENTS') {
      throw new Error(`미수령 첨부 우편 삭제 UNCLAIMED_ATTACHMENTS 미차단: ${prematureDelete.text}`);
    }

    // 수신자 B 열람 시 is_read=true 전환 확인
    const readByB = await requestJson('POST', '/rest/v1/rpc/api_mail_read', {
      p_session_token: tokenB,
      p_mail_id: mailId
    });
    if (!readByB.json?.ok || readByB.json?.mail?.is_read !== true || readByB.json?.mail?.can_claim !== true) {
      throw new Error(`수신자 우편 열람 상태 불일치: ${readByB.text}`);
    }

    // 5. Promise.all 5중 병렬 수령 경쟁 -> claimed === true 정확히 1건(1/5), 나머지 4건 MAIL_ALREADY_CLAIMED 검증
    const claimRace = await Promise.all(
      Array.from({ length: 5 }, () =>
        requestJson('POST', '/rest/v1/rpc/api_mail_claim', {
          p_session_token: tokenB,
          p_mail_id: mailId
        })
      )
    );

    for (const cr of claimRace) {
      if (cr.status !== 200) {
        throw new Error(`동시 수령 경쟁 중 HTTP 오류 발생: HTTP=${cr.status}, body=${cr.text}`);
      }
    }

    const claimedOnce = claimRace.filter((r) => r.json?.ok === true && r.json?.claimed === true);
    const blockedFour = claimRace.filter(
      (r) =>
        r.json?.ok === false &&
        r.json?.claimed === false &&
        r.json?.already_claimed === true &&
        r.json?.error === 'MAIL_ALREADY_CLAIMED'
    );

    if (claimedOnce.length !== 1 || blockedFour.length !== 4) {
      throw new Error(
        `5중 동시 수령 단일성 위반: claimed=${claimedOnce.length}/5, already=${blockedFour.length}/5, raw=${JSON.stringify(claimRace.map((r) => r.json))}`
      );
    }

    // 6. 수령 후 DB 재조회로 자산 총량 보존, +5 강화 수치 보존 및 삭제 후 inbox 미노출 검증
    const [postA, postB] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA }),
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenB })
    ]);

    const postCurA = Number(postA.json?.character?.cur ?? -1);
    const postCurB = Number(postB.json?.character?.cur ?? -1);
    const totalCurAfter = postCurA + postCurB;

    if (postCurA !== 11500 || postCurB !== 7500 || totalCurAfter !== totalCurBefore) {
      throw new Error(
        `수령 후 크로니아 보존 불일치: 전=${totalCurBefore}(15000+4000), 후=${totalCurAfter}(A=${postCurA}, B=${postCurB})`
      );
    }

    const itemsA = postA.json?.items || [];
    const itemsB = postB.json?.items || [];

    const postWpA = itemsA.filter((it) => it.item_id === 'wp_knight_2').length;
    const postWpB = itemsB.filter(
      (it) => it.item_id === 'wp_knight_2' && it.equipped === false && it.enhance === 5 && it.qty === 1
    );
    const postStarA = itemsA
      .filter((it) => it.item_id === 'star_iron')
      .reduce((acc, it) => acc + Number(it.qty || 0), 0);
    const postStarB = itemsB
      .filter((it) => it.item_id === 'star_iron')
      .reduce((acc, it) => acc + Number(it.qty || 0), 0);
    const postPotA = itemsA
      .filter((it) => it.item_id === 'conc_potion')
      .reduce((acc, it) => acc + Number(it.qty || 0), 0);
    const postPotB = itemsB
      .filter((it) => it.item_id === 'conc_potion')
      .reduce((acc, it) => acc + Number(it.qty || 0), 0);

    if (
      postWpA !== 0 ||
      postWpB.length !== 1 ||
      postStarA !== 6 ||
      postStarB !== 7 ||
      postStarA + postStarB !== 13 ||
      postPotA !== 15 ||
      postPotB !== 10 ||
      postPotA + postPotB !== 25
    ) {
      throw new Error(
        `수령 후 아이템 보존 불일치: A_wp=${postWpA}, B_wp(+5)=${postWpB.length}, star=(${postStarA}+${postStarB}/13), pot=(${postPotA}+${postPotB}/25)`
      );
    }

    const delAfterClaim = await requestJson('POST', '/rest/v1/rpc/api_mail_delete', {
      p_session_token: tokenB,
      p_mail_id: mailId
    });
    if (!delAfterClaim.json?.ok || delAfterClaim.json?.deleted !== true) {
      throw new Error(`수령 완료 우편 삭제 실패: ${delAfterClaim.text}`);
    }

    const inboxAfterDel = await requestJson('POST', '/rest/v1/rpc/api_mail_list', {
      p_session_token: tokenB,
      p_box: 'inbox',
      p_limit: 50
    });
    const stillInInbox = (inboxAfterDel.json?.mails || []).some((m) => m.id === mailId);
    if (!inboxAfterDel.json?.ok || stillInInbox) {
      throw new Error(`삭제된 우편이 수신함에 잔존함: ${inboxAfterDel.text}`);
    }

    return `escrow=(A:15000->${escrowCurA},B:${escrowCurB}), 3rd_block=${thirdClaim.json.code}, pre_del=${prematureDelete.json.code}, race_claimed=${claimedOnce.length}/5, cur_conserved=${totalCurBefore}->${totalCurAfter}(A=${postCurA},B=${postCurB}), wp_knight_2+5->B(${postWpB.length}개), inbox_after_del=0`;
  });

  // 12) V12_GUILD_ROLE_403_CONCURRENT_WAREHOUSE_AND_CONSERVATION (Stage 4 / P4-4)
  await runCheck('V12_GUILD_ROLE_403_CONCURRENT_WAREHOUSE_AND_CONSERVATION', async () => {
    const guildRoomCode = `vfy_g_${String(Date.now()).slice(-5)}_${randSuffix}`;

    // 1. 단장 A, 간부 승급 대상 B, 일반 단원 C, 외부인 D 생성 및 초기 자산 부여
    const [crA, crB, crC, crD] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: guildRoomCode,
        p_name: '결의단장A',
        p_class: 'knight',
        p_pin: '4444'
      }),
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: guildRoomCode,
        p_name: '결의간부B',
        p_class: 'elf',
        p_pin: '4444'
      }),
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: guildRoomCode,
        p_name: '결의단원C',
        p_class: 'wizard',
        p_pin: '4444'
      }),
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: guildRoomCode,
        p_name: '외부용병D',
        p_class: 'dark',
        p_pin: '4444'
      })
    ]);

    if (!crA.json?.ok || !crB.json?.ok || !crC.json?.ok || !crD.json?.ok) {
      throw new Error('결의단 검증 캐릭터 4명 생성 실패');
    }

    const idA = crA.json.character_id;
    const idB = crB.json.character_id;
    const tokenA = crA.json.session_token;
    const tokenB = crB.json.session_token;
    const tokenC = crC.json.session_token;
    const tokenD = crD.json.session_token;

    const initCurA = 12000;
    const initCurB = 7000;
    const initCurC = 6000;

    const [saveA, saveB, saveC] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenA,
        p_patch: {
          cur: initCurA,
          items: [
            { item_id: 'wp_knight_1', enhance: 0, qty: 1, bag_slot: null, equip_slot: 'weapon', equipped: true },
            { item_id: 'ar_helm_1',   enhance: 0, qty: 1, bag_slot: null, equip_slot: 'helm',   equipped: true },
            { item_id: 'ar_chain_1',  enhance: 0, qty: 1, bag_slot: null, equip_slot: 'armor',  equipped: true },
            { item_id: 'ar_shield_1', enhance: 0, qty: 1, bag_slot: null, equip_slot: 'sub',    equipped: true },
            { item_id: 'wp_knight_2', enhance: 6, qty: 1, bag_slot: 50,   equip_slot: 'weapon', equipped: false }
          ]
        }
      }),
      requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenB,
        p_patch: { cur: initCurB }
      }),
      requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenC,
        p_patch: {
          cur: initCurC,
          items: [
            { item_id: 'wp_wiz_1',    enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'weapon', equipped: true },
            { item_id: 'ar_hood_1',   enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'helm',   equipped: true },
            { item_id: 'ar_robe_1',   enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'armor',  equipped: true },
            { item_id: 'ar_mcloak_1', enhance: 0, qty: 1,  bag_slot: null, equip_slot: 'sub',    equipped: true },
            { item_id: 'star_iron',   enhance: 0, qty: 12, bag_slot: 0,    equip_slot: null,     equipped: false }
          ]
        }
      })
    ]);

    if (!saveA.json?.ok || !saveB.json?.ok || !saveC.json?.ok) {
      throw new Error('결의단 초기 자산 세팅 실패');
    }

    // 2. 결의단 창설(창설비 1,000 크로니아 차감) 및 중복 창설·재가입·직책 변경 403 가드 확인
    const createGuildRes = await requestJson('POST', '/rest/v1/rpc/api_guild_create', {
      p_session_token: tokenA,
      p_name: '  잿빛결의수호단  ',
      p_notice: '발트라 대륙 정예 결의단'
    });
    if (
      createGuildRes.status !== 200 ||
      createGuildRes.json?.ok !== true ||
      Number(createGuildRes.json?.creation_fee) !== 1000 ||
      Number(createGuildRes.json?.character_cur_after) !== 11000
    ) {
      throw new Error(`결의단 창설 또는 창설비(-1,000) 차감 실패: ${createGuildRes.text}`);
    }
    const guildId = createGuildRes.json.guild_id;

    // 창설 직후 단원 총 크로니아 기준선: A(11,000) + B(7,000) + C(6,000) + 창고(0) = 24,000
    const conservedPoolCur = 11000 + initCurB + initCurC; // 24,000

    const dupNameRes = await requestJson('POST', '/rest/v1/rpc/api_guild_create', {
      p_session_token: tokenD,
      p_name: '잿빛결의수호단',
      p_notice: '중복 이름 시도'
    });
    if (dupNameRes.json?.ok !== false || dupNameRes.json?.code !== 'GUILD_NAME_TAKEN') {
      throw new Error(`결의단 이름 중복 GUILD_NAME_TAKEN 미차단: ${dupNameRes.text}`);
    }

    const rejoinRes = await requestJson('POST', '/rest/v1/rpc/api_guild_join', {
      p_session_token: tokenA,
      p_guild_id: guildId
    });
    if (rejoinRes.json?.ok !== false || rejoinRes.json?.code !== 'ALREADY_IN_GUILD') {
      throw new Error(`이미 소속된 캐릭터 재가입 ALREADY_IN_GUILD 미차단: ${rejoinRes.text}`);
    }

    // B, C 가입 후 일반 단원 C의 직책 변경 시도(403 차단) 및 단장 A의 B 간부('officer') 임명
    const joinB = await requestJson('POST', '/rest/v1/rpc/api_guild_join', {
      p_session_token: tokenB,
      p_guild_id: guildId
    });
    const joinC = await requestJson('POST', '/rest/v1/rpc/api_guild_join', {
      p_session_token: tokenC,
      p_guild_id: guildId
    });
    if (!joinB.json?.ok || !joinC.json?.ok) {
      throw new Error(`결의단 가입 실패: B=${joinB.text}, C=${joinC.text}`);
    }

    const memberSetRole = await requestJson('POST', '/rest/v1/rpc/api_guild_set_role', {
      p_session_token: tokenC,
      p_target_character_id: idB,
      p_role: 'officer'
    });
    if (
      memberSetRole.json?.ok !== false ||
      memberSetRole.json?.status_code !== 403 ||
      memberSetRole.json?.error !== 'FORBIDDEN_INSUFFICIENT_ROLE'
    ) {
      throw new Error(`일반 단원 직책 변경 403 차단 실패: ${memberSetRole.text}`);
    }

    const promoteB = await requestJson('POST', '/rest/v1/rpc/api_guild_set_role', {
      p_session_token: tokenA,
      p_target_character_id: idB,
      p_role: 'officer'
    });
    if (!promoteB.json?.ok || promoteB.json?.new_role !== 'officer') {
      throw new Error(`간부 임명 실패: ${promoteB.text}`);
    }

    // 3. 공용 창고 403 무권한 차단 실측 (외부인 D 3종 전면 403 차단 + 일반 단원 C 출고만 403 차단)
    const [dList, dDep, dWd] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_list', {
        p_session_token: tokenD,
        p_guild_id: guildId
      }),
      requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_deposit', {
        p_session_token: tokenD,
        p_cur: 100
      }),
      requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_withdraw', {
        p_session_token: tokenD,
        p_cur: 100
      })
    ]);

    for (const [label, resp] of [
      ['list', dList],
      ['deposit', dDep],
      ['withdraw', dWd]
    ]) {
      if (
        resp.json?.ok !== false ||
        resp.json?.status_code !== 403 ||
        resp.json?.error !== 'FORBIDDEN_NOT_GUILD_MEMBER'
      ) {
        throw new Error(`외부인 D 공용 창고 ${label} 403 미차단: ${resp.text}`);
      }
    }

    // 장착 장비 입고 차단(ITEM_EQUIPPED) 확인
    const preC = await requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenC });
    const equippedStaffC = (preC.json?.items || []).find(
      (it) => it.equipped === true && it.equip_slot === 'weapon'
    );
    const eqDepTry = await requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_deposit', {
      p_session_token: tokenC,
      p_cur: 0,
      p_items: [{ character_item_id: equippedStaffC.id, qty: 1 }]
    });
    if (eqDepTry.json?.ok !== false || eqDepTry.json?.code !== 'ITEM_EQUIPPED') {
      throw new Error(`공용 창고 장착 장비 입고 ITEM_EQUIPPED 미차단: ${eqDepTry.text}`);
    }

    // 일반 단원 C: 입고(2,500 크로니아 + 별철 8개) 및 조회는 허용, 출고는 403(FORBIDDEN_WAREHOUSE_ROLE) 차단
    const cDeposit = await requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_deposit', {
      p_session_token: tokenC,
      p_cur: 2500,
      p_items: [{ item_id: 'star_iron', qty: 8 }]
    });
    const cList = await requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_list', {
      p_session_token: tokenC
    });
    const cWithdraw = await requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_withdraw', {
      p_session_token: tokenC,
      p_cur: 500
    });

    if (!cDeposit.json?.ok || !cList.json?.ok || Number(cList.json?.warehouse_cur) !== 2500) {
      throw new Error(`일반 단원 입고/조회 실패: dep=${cDeposit.text}, list=${cList.text}`);
    }
    if (
      cWithdraw.json?.ok !== false ||
      cWithdraw.json?.status_code !== 403 ||
      cWithdraw.json?.error !== 'FORBIDDEN_WAREHOUSE_ROLE'
    ) {
      throw new Error(`일반 단원 C 공용 창고 출고 403 미차단: ${cWithdraw.text}`);
    }

    // 4. 단장 A 추가 입고(1,500 크로니아 + +6 강화 무기) 후 A·B Promise.all 동시 출고 경쟁 및 총량 보존 검증
    const preA = await requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA });
    const plus6WeaponA = (preA.json?.items || []).find(
      (it) => it.equipped === false && it.item_id === 'wp_knight_2' && it.enhance === 6
    );
    const aDeposit = await requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_deposit', {
      p_session_token: tokenA,
      p_cur: 1500,
      p_items: [{ character_item_id: plus6WeaponA.id, qty: 1 }]
    });
    if (!aDeposit.json?.ok || Number(aDeposit.json?.warehouse_cur) !== 4000) {
      throw new Error(`단장 A 공용 창고 입고 실패: ${aDeposit.text}`);
    }

    const whBeforeRace = await requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_list', {
      p_session_token: tokenA
    });
    const whPlus6Row = (whBeforeRace.json?.items || []).find(
      (it) => it.item_id === 'wp_knight_2' && it.enhance === 6
    );
    if (!whPlus6Row?.id) {
      throw new Error(`창고 내 +6 무기 조회 실패: ${whBeforeRace.text}`);
    }

    // 경쟁 1: 단일 +6 무기를 A(단장)와 B(간부)가 동시에 출고 요청 -> 정확히 1명 성공, 1명 INSUFFICIENT_WAREHOUSE_ITEM
    const itemRace = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_withdraw', {
        p_session_token: tokenA,
        p_cur: 0,
        p_items: [{ warehouse_item_id: whPlus6Row.id, qty: 1 }]
      }),
      requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_withdraw', {
        p_session_token: tokenB,
        p_cur: 0,
        p_items: [{ warehouse_item_id: whPlus6Row.id, qty: 1 }]
      })
    ]);
    const itemWinners = itemRace.filter((r) => r.status === 200 && r.json?.ok === true);
    const itemLosers = itemRace.filter(
      (r) => r.status === 200 && r.json?.ok === false && r.json?.code === 'INSUFFICIENT_WAREHOUSE_ITEM'
    );
    if (itemWinners.length !== 1 || itemLosers.length !== 1) {
      throw new Error(
        `+6 무기 동시 출고 단일성 위반: winners=${itemWinners.length}, raw=${JSON.stringify(itemRace.map((r) => r.json))}`
      );
    }

    // 경쟁 2: 창고 잔액(4,000 크로니아)에 대해 A와 B가 동시에 각 2,600 크로니아 + 별철 5개 출고 요청
    //         -> 정확히 1명만 성공(창고 잔액 1,400 + 별철 3개 잔류), 1명 INSUFFICIENT_WAREHOUSE_CURRENCY
    const curRace = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_withdraw', {
        p_session_token: tokenA,
        p_cur: 2600,
        p_items: [{ item_id: 'star_iron', qty: 5 }]
      }),
      requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_withdraw', {
        p_session_token: tokenB,
        p_cur: 2600,
        p_items: [{ item_id: 'star_iron', qty: 5 }]
      })
    ]);
    const curWinners = curRace.filter((r) => r.status === 200 && r.json?.ok === true);
    const curLosers = curRace.filter(
      (r) => r.status === 200 && r.json?.ok === false && r.json?.code === 'INSUFFICIENT_WAREHOUSE_CURRENCY'
    );
    if (curWinners.length !== 1 || curLosers.length !== 1) {
      throw new Error(
        `크로니아 동시 출고 단일성 위반: winners=${curWinners.length}, raw=${JSON.stringify(curRace.map((r) => r.json))}`
      );
    }

    // DB 재조회로 (A + B + C 크로니아 + 공용 창고 크로니아) 및 (+6 무기 1개, 별철 12개) 총량 보존 검증
    const [midA, midB, midC, midWh] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA }),
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenB }),
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenC }),
      requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_list', { p_session_token: tokenA })
    ]);

    const curSumMid =
      Number(midA.json?.character?.cur || 0) +
      Number(midB.json?.character?.cur || 0) +
      Number(midC.json?.character?.cur || 0) +
      Number(midWh.json?.warehouse_cur || 0);

    const allCharItems = [
      ...(midA.json?.items || []),
      ...(midB.json?.items || []),
      ...(midC.json?.items || [])
    ];
    const whItemsMid = midWh.json?.items || [];

    const totalPlus6Mid =
      allCharItems.filter((it) => it.item_id === 'wp_knight_2' && it.enhance === 6 && !it.equipped).length +
      whItemsMid.filter((it) => it.item_id === 'wp_knight_2' && it.enhance === 6).length;

    const totalStarMid =
      allCharItems
        .filter((it) => it.item_id === 'star_iron')
        .reduce((acc, it) => acc + Number(it.qty || 0), 0) +
      whItemsMid
        .filter((it) => it.item_id === 'star_iron')
        .reduce((acc, it) => acc + Number(it.qty || 0), 0);

    if (
      curSumMid !== conservedPoolCur ||
      Number(midWh.json?.warehouse_cur) !== 1400 ||
      totalPlus6Mid !== 1 ||
      totalStarMid !== 12
    ) {
      throw new Error(
        `공용 창고 총량 보존 위반: curSum=${curSumMid}(예상${conservedPoolCur}), whCur=${midWh.json?.warehouse_cur}, wp+6=${totalPlus6Mid}, star=${totalStarMid}`
      );
    }

    // 5. 단장 A 탈퇴 시 간부 B로 자동 위임 -> 최후 1인(B) 창고 잔여 자산 존재 시 WAREHOUSE_NOT_EMPTY 보호 -> 전량 출고 후 disbanded
    const leaveA = await requestJson('POST', '/rest/v1/rpc/api_guild_leave', {
      p_session_token: tokenA
    });
    if (
      !leaveA.json?.ok ||
      leaveA.json?.disbanded !== false ||
      leaveA.json?.new_leader_character_id !== idB
    ) {
      throw new Error(`단장 탈퇴 시 간부 B 자동 위임 실패: ${leaveA.text}`);
    }

    const leaveC = await requestJson('POST', '/rest/v1/rpc/api_guild_leave', {
      p_session_token: tokenC
    });
    if (!leaveC.json?.ok || leaveC.json?.remaining_count !== 1) {
      throw new Error(`일반 단원 C 탈퇴 실패: ${leaveC.text}`);
    }

    // B 단독 잔류 상태에서 창고에 1,400 크로니아 + 별철 3개가 남아 있으므로 해산 거부되어야 함
    const blockedDisband = await requestJson('POST', '/rest/v1/rpc/api_guild_leave', {
      p_session_token: tokenB
    });
    if (blockedDisband.json?.ok !== false || blockedDisband.json?.code !== 'WAREHOUSE_NOT_EMPTY') {
      throw new Error(`비어 있지 않은 창고 해산 보호 WAREHOUSE_NOT_EMPTY 미작동: ${blockedDisband.text}`);
    }

    // 새 단장 B가 잔여 크로니아(1,400) + 별철(3개) 전량 출고 후 탈퇴 -> 정상 disbanded
    const drainWh = await requestJson('POST', '/rest/v1/rpc/api_guild_warehouse_withdraw', {
      p_session_token: tokenB,
      p_cur: 1400,
      p_items: [{ item_id: 'star_iron', qty: 3 }]
    });
    if (!drainWh.json?.ok || Number(drainWh.json?.warehouse_cur) !== 0) {
      throw new Error(`잔여 창고 전량 출고 실패: ${drainWh.text}`);
    }

    const finalDisband = await requestJson('POST', '/rest/v1/rpc/api_guild_leave', {
      p_session_token: tokenB
    });
    if (!finalDisband.json?.ok || finalDisband.json?.disbanded !== true || finalDisband.json?.remaining_count !== 0) {
      throw new Error(`창고 비운 뒤 최후 1인 해산 실패: ${finalDisband.text}`);
    }

    const [endA, endB, endC] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA }),
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenB }),
      requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenC })
    ]);
    const finalCurSum =
      Number(endA.json?.character?.cur || 0) +
      Number(endB.json?.character?.cur || 0) +
      Number(endC.json?.character?.cur || 0);
    if (finalCurSum !== conservedPoolCur) {
      throw new Error(`해산 후 최종 크로니아 보존 불일치: ${finalCurSum} !== ${conservedPoolCur}`);
    }

    return `fee=-1000(A:12000->11000), outsider_403=3/3, member_wd_403=${cWithdraw.json.status_code}(${cWithdraw.json.error}), race_item=${itemWinners.length}/2, race_cur=${curWinners.length}/2, cur_conserved=${conservedPoolCur}->${finalCurSum}, wp+6=${totalPlus6Mid}개, star=${totalStarMid}개, delegated=결의간부B, guard=${blockedDisband.json.code}->disbanded=${finalDisband.json.disbanded}`;
  });

  // 13) V13_ALIGNMENT_PVP_GUARDS_RACE_AND_CHAOTIC_DROP_CONSERVATION (Stage 4 / P4-5)
  await runCheck('V13_ALIGNMENT_PVP_GUARDS_RACE_AND_CHAOTIC_DROP_CONSERVATION', async () => {
    // 1. 순수 규칙 모듈(rules.js) 성향치 경계값·가드·비율 방어 PvP 피해·성향 변동·사망 페널티 검증
    const tierExpectations = [
      [-150, 0, 'chaotic'],
      [0, 0, 'chaotic'],
      [299, 299, 'chaotic'],
      [300, 300, 'neutral'],
      [500, 500, 'neutral'],
      [699, 699, 'neutral'],
      [700, 700, 'lawful'],
      [1000, 1000, 'lawful'],
      [1450, 1000, 'lawful']
    ];
    for (const [rawVal, expClamp, expTier] of tierExpectations) {
      if (clampAlignment(rawVal) !== expClamp || getAlignmentTier(rawVal) !== expTier) {
        throw new Error(
          `rules.js 성향 경계값 불일치: input=${rawVal}, clamp=${clampAlignment(rawVal)}, tier=${getAlignmentTier(rawVal)}`
        );
      }
    }
    if (clampAlignment(null) !== 500 || clampAlignment(undefined) !== 500) {
      throw new Error('rules.js 기본 성향치(500) 폴백 불일치');
    }

    const pA = { id: 'pA', level: 14, hp: 300, alignment: 200 };
    const pB = { id: 'pB', level: 12, hp: 260, alignment: 500 };
    const pNewbie = { id: 'pN', level: 3, hp: 180, alignment: 500 };
    if (canEngagePvp({ attacker: pA, target: pA, attackerZone: 'ash_forest', targetZone: 'ash_forest' }).reason !== 'SELF_ATTACK_NOT_ALLOWED') {
      throw new Error('rules.js 자기 자신 공격 차단 실패');
    }
    if (
      canEngagePvp({ attacker: pA, target: pB, attackerZone: 'whisper_isle', targetZone: 'whisper_isle' }).reason !== 'SAFE_ZONE_PROTECTED' ||
      canEngagePvp({ attacker: pA, target: pB, attackerZone: 'town', targetZone: 'ash_forest' }).reason !== 'SAFE_ZONE_PROTECTED' ||
      canEngagePvp({ attacker: pA, target: pB, attackerZone: 'ash_forest', targetZone: 'safe' }).reason !== 'SAFE_ZONE_PROTECTED'
    ) {
      throw new Error('rules.js 마을 안전지대 보호 실패');
    }
    if (canEngagePvp({ attacker: pA, target: pNewbie, attackerZone: 'ash_forest', targetZone: 'ash_forest' }).reason !== 'PVP_BEGINNER_PROTECTED') {
      throw new Error('rules.js 초보자 보호 실패');
    }
    if (
      canEngagePvp({ attacker: pA, target: pB, attackerZone: 'ash_forest', targetZone: 'ash_forest', sameParty: true }).reason !== 'FRIENDLY_FIRE_BLOCKED' ||
      canEngagePvp({ attacker: pA, target: pB, attackerZone: 'ash_forest', targetZone: 'ash_forest', sameGuild: true }).reason !== 'FRIENDLY_FIRE_BLOCKED'
    ) {
      throw new Error('rules.js 파티/결의단 아군 오사 차단 실패');
    }
    if (
      canEngagePvp({ attacker: pA, target: { ...pB, hp: 0 }, attackerZone: 'ash_forest', targetZone: 'ash_forest' }).reason !== 'TARGET_ALREADY_DEAD' ||
      canEngagePvp({ attacker: pA, target: pB, attackerZone: 'ash_forest', targetZone: 'ash_forest' }).allowed !== true
    ) {
      throw new Error('rules.js 사망 타겟 차단 또는 필드 교전 허용 판정 실패');
    }

    if (
      calcPvpDamage({ atk: 100, def: 65 }) !== 35 ||
      calcPvpDamage({ atk: 100, def: 65, isCrit: true }) !== 56 ||
      calcPvpDamage({ atk: 1, def: 9999 }) !== 1
    ) {
      throw new Error('rules.js 비율 방어 PvP 피해량 수식 불일치');
    }

    const dNeutral = calcPvpAlignmentDelta({ killerScore: 500, victimScore: 500 });
    const dLawful = calcPvpAlignmentDelta({ killerScore: 500, victimScore: 750 });
    const dFloor = calcPvpAlignmentDelta({ killerScore: 100, victimScore: 800 });
    const dChaotic = calcPvpAlignmentDelta({ killerScore: 500, victimScore: 250 });
    const dCeil = calcPvpAlignmentDelta({ killerScore: 980, victimScore: 120 });
    if (
      dNeutral.nextScore !== 250 ||
      dLawful.nextScore !== 200 ||
      dFloor.nextScore !== 0 ||
      dChaotic.nextScore !== 550 ||
      dCeil.nextScore !== 1000
    ) {
      throw new Error('rules.js PvP 성향 변동 및 [0, 1000] 클램프 불일치');
    }

    const penLawful = calcPvpDeathPenalty({ level: 15, currentExp: 5000, levelFloorExp: 0, alignmentScore: 750 });
    const penNeutral = calcPvpDeathPenalty({ level: 15, currentExp: 5000, levelFloorExp: 4960, alignmentScore: 500 });
    const penChaotic = calcPvpDeathPenalty({ level: 15, currentExp: 10000, levelFloorExp: 0, alignmentScore: 250 });
    if (
      penLawful.expLost !== 0 ||
      penLawful.canDropItem !== false ||
      penNeutral.nextExp !== 4960 ||
      penNeutral.canDropItem !== false ||
      penChaotic.expLost <= 0 ||
      penChaotic.canDropItem !== true
    ) {
      throw new Error('rules.js 성향별 사망 페널티·레벨 하한 보호 불일치');
    }

    // 2. 원격 캐릭터 5명 생성 (A: 공격자/카오틱 전환, B: 중립 대상, C: 초보자/아군, D·E: 합동 심판자)
    const pvpRoomCode = `vfy_p_${String(Date.now()).slice(-5)}_${randSuffix}`;
    const [crA, crB, crC, crD, crE] = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: pvpRoomCode,
        p_name: '투기장검사A',
        p_class: 'knight',
        p_pin: '4545'
      }),
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: pvpRoomCode,
        p_name: '필드정찰B',
        p_class: 'elf',
        p_pin: '4545'
      }),
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: pvpRoomCode,
        p_name: '초보동료C',
        p_class: 'wizard',
        p_pin: '4545'
      }),
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: pvpRoomCode,
        p_name: '심판집행D',
        p_class: 'knight',
        p_pin: '4545'
      }),
      requestJson('POST', '/rest/v1/rpc/api_create_character', {
        p_room: pvpRoomCode,
        p_name: '합동심판E',
        p_class: 'dark',
        p_pin: '4545'
      })
    ]);

    if (!crA.json?.ok || !crB.json?.ok || !crC.json?.ok || !crD.json?.ok || !crE.json?.ok) {
      throw new Error('PvP 검증 캐릭터 생성 실패');
    }

    const idA = crA.json.character_id;
    const idB = crB.json.character_id;
    const idC = crC.json.character_id;
    const idD = crD.json.character_id;
    const tokenA = crA.json.session_token;
    const tokenB = crB.json.session_token;
    const tokenC = crC.json.session_token;
    const tokenD = crD.json.session_token;
    const tokenE = crE.json.session_token;

    try {
      // 초기 성향치 500(neutral) 확인
      const initAlignA = await requestJson('POST', '/rest/v1/rpc/api_alignment_get', {
        p_session_token: tokenA
      });
      if (
        !initAlignA.json?.ok ||
        initAlignA.json?.alignment_score !== 500 ||
        initAlignA.json?.tier !== 'neutral' ||
        initAlignA.json?.pk_count !== 0 ||
        initAlignA.json?.lawful_kills !== 0
      ) {
        throw new Error(`초기 성향 조회 불일치: ${initAlignA.text}`);
      }

      // 마을('whisper_isle') 내 레벨 세팅 후 자기 자신 공격 및 안전지대 공격(존 위조 포함) 차단 확인
      await Promise.all([
        requestJson('POST', '/rest/v1/rpc/api_save_progress', {
          p_token: tokenA,
          p_patch: { level: 14, cur: 7000, last_map: 'whisper_isle' }
        }),
        requestJson('POST', '/rest/v1/rpc/api_save_progress', {
          p_token: tokenB,
          p_patch: { level: 12, cur: 4500, last_map: 'whisper_isle' }
        }),
        requestJson('POST', '/rest/v1/rpc/api_save_progress', {
          p_token: tokenC,
          p_patch: { level: 3, cur: 3000, last_map: 'ash_forest' }
        }),
        requestJson('POST', '/rest/v1/rpc/api_save_progress', {
          p_token: tokenD,
          p_patch: { level: 18, cur: 5000, last_map: 'ash_forest' }
        }),
        requestJson('POST', '/rest/v1/rpc/api_save_progress', {
          p_token: tokenE,
          p_patch: { level: 18, cur: 5000, last_map: 'ash_forest' }
        })
      ]);

      const selfAtk = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: tokenA,
        p_target_character_id: idA
      });
      if (selfAtk.json?.ok !== false || selfAtk.json?.code !== 'SELF_ATTACK_NOT_ALLOWED') {
        throw new Error(`자기 자신 공격 SELF_ATTACK_NOT_ALLOWED 미차단: ${selfAtk.text}`);
      }

      const townAtk = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: tokenA,
        p_target_character_id: idB,
        p_attacker_zone: 'ash_forest',
        p_target_zone: 'ash_forest'
      });
      if (townAtk.json?.ok !== false || townAtk.json?.code !== 'SAFE_ZONE_PROTECTED') {
        throw new Error(`마을 안전지대 공격 SAFE_ZONE_PROTECTED 미차단: ${townAtk.text}`);
      }

      // A, B 필드('ash_forest') 이동 후 Lv.3 초보자 C 공격 차단 -> Lv.12 성장 후 파티/결의단 아군 오사 차단 확인
      await Promise.all([
        requestJson('POST', '/rest/v1/rpc/api_save_progress', {
          p_token: tokenA,
          p_patch: { last_map: 'ash_forest' }
        }),
        requestJson('POST', '/rest/v1/rpc/api_save_progress', {
          p_token: tokenB,
          p_patch: {
            last_map: 'ash_forest',
            exp: 6000,
            hp: 140,
            items: [
              { item_id: 'wp_elf_1',    enhance: 0, qty: 1, bag_slot: null, equip_slot: 'weapon', equipped: true },
              { item_id: 'ar_elfcap_1', enhance: 0, qty: 1, bag_slot: null, equip_slot: 'helm',   equipped: true },
              { item_id: 'ar_tunic_1',  enhance: 0, qty: 1, bag_slot: null, equip_slot: 'armor',  equipped: true },
              { item_id: 'ar_cloak_1',  enhance: 0, qty: 1, bag_slot: null, equip_slot: 'sub',    equipped: true },
              { item_id: 'star_iron',   enhance: 0, qty: 5, bag_slot: 0,    equip_slot: null,     equipped: false }
            ]
          }
        })
      ]);

      const newbieAtk = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: tokenA,
        p_target_character_id: idC,
        p_attacker_zone: 'ash_forest',
        p_target_zone: 'ash_forest'
      });
      if (newbieAtk.json?.ok !== false || newbieAtk.json?.code !== 'PVP_BEGINNER_PROTECTED') {
        throw new Error(`Lv.3 초보자 보호 PVP_BEGINNER_PROTECTED 미차단: ${newbieAtk.text}`);
      }

      await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenC,
        p_patch: { level: 12, last_map: 'ash_forest' }
      });

      // 동일 파티 오사 방지 실측
      const pCreate = await requestJson('POST', '/rest/v1/rpc/api_party_create', {
        p_session_token: tokenA,
        p_room_id: pvpRoomCode
      });
      const partyId = pCreate.json?.party?.id;
      await requestJson('POST', '/rest/v1/rpc/api_party_invite', {
        p_session_token: tokenA,
        p_target_character_id: idC
      });
      await requestJson('POST', '/rest/v1/rpc/api_party_accept', {
        p_session_token: tokenC,
        p_party_id: partyId
      });

      const partyFf = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: tokenA,
        p_target_character_id: idC,
        p_attacker_zone: 'ash_forest',
        p_target_zone: 'ash_forest'
      });
      if (partyFf.json?.ok !== false || partyFf.json?.code !== 'FRIENDLY_FIRE_BLOCKED') {
        throw new Error(`동일 파티원 공격 FRIENDLY_FIRE_BLOCKED 미차단: ${partyFf.text}`);
      }
      await requestJson('POST', '/rest/v1/rpc/api_party_leave', { p_session_token: tokenC });
      await requestJson('POST', '/rest/v1/rpc/api_party_leave', { p_session_token: tokenA });

      // 동일 결의단 오사 방지 실측 (창설비 1,000 차감: A 7,000 -> 6,000)
      const gCreate = await requestJson('POST', '/rest/v1/rpc/api_guild_create', {
        p_session_token: tokenA,
        p_name: '잿빛심판맹약',
        p_notice: '아군 보호 검증'
      });
      const guildId = gCreate.json?.guild?.id;
      await requestJson('POST', '/rest/v1/rpc/api_guild_join', {
        p_session_token: tokenC,
        p_guild_id: guildId
      });

      const guildFf = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: tokenA,
        p_target_character_id: idC,
        p_attacker_zone: 'ash_forest',
        p_target_zone: 'ash_forest'
      });
      if (guildFf.json?.ok !== false || guildFf.json?.code !== 'FRIENDLY_FIRE_BLOCKED') {
        throw new Error(`동일 결의단원 공격 FRIENDLY_FIRE_BLOCKED 미차단: ${guildFf.text}`);
      }
      await requestJson('POST', '/rest/v1/rpc/api_guild_leave', { p_session_token: tokenC });
      await requestJson('POST', '/rest/v1/rpc/api_guild_leave', { p_session_token: tokenA });

      // 3. 필드('ash_forest') 비치명타 타격 후 비카오틱 B 처치 -> A 성향치 500->250(chaotic, pk_count=1) 하락,
      //    비카오틱 B 아이템 드롭 0건 및 마을 귀환 확인, 이어서 카오틱 A의 마을 공격 SAFE_ZONE_PROTECTED 검증
      const hit1 = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: tokenA,
        p_target_character_id: idB,
        p_attacker_zone: 'ash_forest',
        p_target_zone: 'ash_forest'
      });
      if (!hit1.json?.ok || hit1.json?.killed !== false || !(Number(hit1.json?.damage) > 0)) {
        throw new Error(`필드 비치명타 타격 실패: ${hit1.text}`);
      }

      await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenB,
        p_patch: { hp: 20, last_map: 'ash_forest' }
      });

      const pkKill = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: tokenA,
        p_target_character_id: idB,
        p_attacker_zone: 'ash_forest',
        p_target_zone: 'ash_forest'
      });
      if (
        !pkKill.json?.ok ||
        pkKill.json?.killed !== true ||
        pkKill.json?.attacker_alignment !== 250 ||
        pkKill.json?.attacker_tier !== 'chaotic' ||
        pkKill.json?.pk_count !== 1 ||
        pkKill.json?.loot?.dropped !== false
      ) {
        throw new Error(`비카오틱 PK 처치 및 성향 하락(500->250) 불일치: ${pkKill.text}`);
      }

      const [alignAfterPkA, postPkB] = await Promise.all([
        requestJson('POST', '/rest/v1/rpc/api_alignment_get', { p_session_token: tokenA }),
        requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenB })
      ]);
      const bStarAfterPk = (postPkB.json?.items || [])
        .filter((it) => it.item_id === 'star_iron')
        .reduce((acc, it) => acc + Number(it.qty || 0), 0);
      if (
        alignAfterPkA.json?.alignment_score !== 250 ||
        alignAfterPkA.json?.tier !== 'chaotic' ||
        alignAfterPkA.json?.pk_count !== 1 ||
        postPkB.json?.character?.last_map !== 'whisper_isle' ||
        Number(postPkB.json?.character?.cur) !== 4500 ||
        bStarAfterPk !== 5
      ) {
        throw new Error(`비카오틱 피격자 B 무드롭/마을 귀환 불일치: A=${alignAfterPkA.text}, B=${postPkB.text}`);
      }

      // 카오틱 상태(250)가 된 A가 마을 안전지대에서 공격을 시도할 때 SAFE_ZONE_PROTECTED 차단 검증
      await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenA,
        p_patch: { last_map: 'whisper_isle' }
      });
      const chaoticTownAtk = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: tokenA,
        p_target_character_id: idB,
        p_attacker_zone: 'whisper_isle',
        p_target_zone: 'whisper_isle'
      });
      const chaoticTownSpoofAtk = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: tokenA,
        p_target_character_id: idD,
        p_attacker_zone: 'ash_forest',
        p_target_zone: 'ash_forest'
      });
      if (
        chaoticTownAtk.json?.ok !== false ||
        chaoticTownAtk.json?.code !== 'SAFE_ZONE_PROTECTED' ||
        chaoticTownSpoofAtk.json?.ok !== false ||
        chaoticTownSpoofAtk.json?.code !== 'SAFE_ZONE_PROTECTED'
      ) {
        throw new Error(
          `카오틱 캐릭터 마을 공격 차단 실패: direct=${chaoticTownAtk.text}, spoof=${chaoticTownSpoofAtk.text}`
        );
      }

      // 4. 카오틱 동시 처치(Promise.all) 단일 드롭(+4 강화 장비) 및 자산 총량 보존 검증
      const conservedCurPool = 6000 + 5000 + 5000; // A(6000) + D(5000) + E(5000) = 16000
      const setupChaoticA = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenA,
        p_patch: {
          cur: 6000,
          exp: 10000,
          last_map: 'ash_forest',
          hp: 20,
          items: [
            { item_id: 'wp_knight_1', enhance: 0, qty: 1, bag_slot: null, equip_slot: 'weapon', equipped: true },
            { item_id: 'ar_helm_1',   enhance: 0, qty: 1, bag_slot: null, equip_slot: 'helm',   equipped: true },
            { item_id: 'ar_chain_1',  enhance: 0, qty: 1, bag_slot: null, equip_slot: 'armor',  equipped: true },
            { item_id: 'ar_shield_1', enhance: 0, qty: 1, bag_slot: null, equip_slot: 'sub',    equipped: true },
            { item_id: 'wp_knight_2', enhance: 4, qty: 1, bag_slot: 50,   equip_slot: 'weapon', equipped: false }
          ]
        }
      });
      if (!setupChaoticA.json?.ok) {
        throw new Error(`카오틱 A 전투 세팅 실패: ${setupChaoticA.text}`);
      }

      // 심판자 D와 제3 공격자 E가 동시에 치명타 api_pvp_attack 4건을 병렬 호출(Promise.all)
      const lethalRace = await Promise.all([
        requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
          p_session_token: tokenD,
          p_target_character_id: idA,
          p_attacker_zone: 'ash_forest',
          p_target_zone: 'ash_forest'
        }),
        requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
          p_session_token: tokenE,
          p_target_character_id: idA,
          p_attacker_zone: 'ash_forest',
          p_target_zone: 'ash_forest'
        }),
        requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
          p_session_token: tokenD,
          p_target_character_id: idA,
          p_attacker_zone: 'ash_forest',
          p_target_zone: 'ash_forest'
        }),
        requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
          p_session_token: tokenE,
          p_target_character_id: idA,
          p_attacker_zone: 'ash_forest',
          p_target_zone: 'ash_forest'
        })
      ]);

      for (const lr of lethalRace) {
        if (lr.status !== 200) {
          throw new Error(`카오틱 동시 처치 중 HTTP 예외/데드락 발생: HTTP=${lr.status}, body=${lr.text}`);
        }
      }

      const killedHits = lethalRace.filter((r) => r.json?.ok === true && r.json?.killed === true);
      const safeBlockedHits = lethalRace.filter(
        (r) => r.json?.ok === false && r.json?.code === 'SAFE_ZONE_PROTECTED'
      );
      if (killedHits.length !== 1 || safeBlockedHits.length !== 3) {
        throw new Error(
          `카오틱 동시 처치 단일성 위반: killed=${killedHits.length}, blocked=${safeBlockedHits.length}, raw=${JSON.stringify(lethalRace.map((r) => r.json))}`
        );
      }

      const winKill = killedHits[0].json;
      const winnerIsD = winKill.attacker_id === idD;
      const winnerToken = winnerIsD ? tokenD : tokenE;
      const secondJudgerToken = winnerIsD ? tokenE : tokenD;

      const [winAlign, loseAlign, raceA, raceD, raceE] = await Promise.all([
        requestJson('POST', '/rest/v1/rpc/api_alignment_get', { p_session_token: winnerToken }),
        requestJson('POST', '/rest/v1/rpc/api_alignment_get', { p_session_token: secondJudgerToken }),
        requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA }),
        requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenD }),
        requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenE })
      ]);

      const winnerItems = (winnerIsD ? raceD : raceE).json?.items || [];
      const allRaceItems = [
        ...(raceA.json?.items || []),
        ...(raceD.json?.items || []),
        ...(raceE.json?.items || [])
      ];
      const totalPlus4Count = allRaceItems.filter(
        (it) => it.item_id === 'wp_knight_2' && it.enhance === 4 && it.equipped === false
      ).length;
      const winnerPlus4Count = winnerItems.filter(
        (it) => it.item_id === 'wp_knight_2' && it.enhance === 4 && it.equipped === false
      ).length;
      const aPlus4Count = (raceA.json?.items || []).filter((it) => it.item_id === 'wp_knight_2').length;

      const curSumAfterItemRace =
        Number(raceA.json?.character?.cur || 0) +
        Number(raceD.json?.character?.cur || 0) +
        Number(raceE.json?.character?.cur || 0);

      if (
        winAlign.json?.alignment_score !== 550 ||
        winAlign.json?.lawful_kills !== 1 ||
        loseAlign.json?.alignment_score !== 500 ||
        loseAlign.json?.lawful_kills !== 0 ||
        raceA.json?.character?.last_map !== 'whisper_isle' ||
        aPlus4Count !== 0 ||
        winnerPlus4Count !== 1 ||
        totalPlus4Count !== 1 ||
        curSumAfterItemRace !== conservedCurPool
      ) {
        throw new Error(
          `카오틱 처치 후 성향/장비/크로니아 보존 불일치: winAlign=${winAlign.text}, wp+4=(total=${totalPlus4Count}, win=${winnerPlus4Count}, A=${aPlus4Count}), curSum=${curSumAfterItemRace}`
        );
      }

      // 미장착 아이템이 없는 카오틱 A 재출전 시 대체 크로니아 10%(600) 원자 이전 및 두 심판자 모두 500->550 확인
      await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenA,
        p_patch: { last_map: 'ash_forest', hp: 20 }
      });
      const curFallbackKill = await requestJson('POST', '/rest/v1/rpc/api_pvp_attack', {
        p_session_token: secondJudgerToken,
        p_target_character_id: idA,
        p_attacker_zone: 'ash_forest',
        p_target_zone: 'ash_forest'
      });
      if (
        !curFallbackKill.json?.ok ||
        curFallbackKill.json?.killed !== true ||
        curFallbackKill.json?.loot?.kind !== 'currency' ||
        Number(curFallbackKill.json?.loot?.cur_amount) !== 600
      ) {
        throw new Error(`카오틱 미장착 아이템 부재 시 10% 크로니아 대체 이전 실패: ${curFallbackKill.text}`);
      }

      const [alignDCheck, finalA, finalD, finalE] = await Promise.all([
        requestJson('POST', '/rest/v1/rpc/api_alignment_get', { p_session_token: tokenD }),
        requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenA }),
        requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenD }),
        requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: tokenE })
      ]);
      const finalCurPool =
        Number(finalA.json?.character?.cur || 0) +
        Number(finalD.json?.character?.cur || 0) +
        Number(finalE.json?.character?.cur || 0);
      if (
        alignDCheck.json?.alignment_score !== 550 ||
        alignDCheck.json?.lawful_kills !== 1 ||
        Number(finalA.json?.character?.cur) !== 5400 ||
        finalCurPool !== conservedCurPool
      ) {
        throw new Error(
          `심판자 D 성향(550) 또는 최종 크로니아 보존 불일치: D=${alignDCheck.text}, curPool=${finalCurPool}`
        );
      }

      // 5. 몬스터·보스 처치 성향 회복(api_alignment_recover) 및 1000 상한 클램프 확인
      const recMob = await requestJson('POST', '/rest/v1/rpc/api_alignment_recover', {
        p_session_token: tokenA,
        p_monster_id: 'orc_warrior',
        p_monster_level: 14,
        p_is_boss: false
      });
      const recBoss = await requestJson('POST', '/rest/v1/rpc/api_alignment_recover', {
        p_session_token: tokenA,
        p_monster_id: 'ember_tomb_lord',
        p_monster_level: 30,
        p_is_boss: true
      });
      if (
        !recMob.json?.ok ||
        recMob.json?.alignment_score !== 257 ||
        !recBoss.json?.ok ||
        recBoss.json?.alignment_score !== 287
      ) {
        throw new Error(`몬스터/보스 성향 회복 불일치: mob=${recMob.text}, boss=${recBoss.text}`);
      }

      await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
        p_token: tokenD,
        p_patch: { alignment: 990 }
      });
      const recCap = await requestJson('POST', '/rest/v1/rpc/api_alignment_recover', {
        p_session_token: tokenD,
        p_monster_id: 'ember_tomb_lord',
        p_monster_level: 30,
        p_is_boss: true
      });
      if (!recCap.json?.ok || recCap.json?.alignment_score !== 1000 || recCap.json?.tier !== 'lawful') {
        throw new Error(`성향 회복 1000 상한 클램프 실패: ${recCap.text}`);
      }

      return `guards=(SAFE_ZONE_PROTECTED/PVP_BEGINNER_PROTECTED/FRIENDLY_FIRE_BLOCKED), pk=500->250(chaotic,chaotic_town=SAFE_ZONE_PROTECTED), race_killed=${killedHits.length}/4(blocked=${safeBlockedHits.length}), D_align=500->550(lawful_kills=1), wp+4=${totalPlus4Count}개(enhance=4), cur_conserved=${conservedCurPool}->${finalCurPool}, recover=250->287 & 990->1000(clamp)`;
    } finally {
      for (const tok of [tokenC, tokenA]) {
        await requestJson('POST', '/rest/v1/rpc/api_party_leave', { p_session_token: tok }).catch(() => {});
        await requestJson('POST', '/rest/v1/rpc/api_guild_leave', { p_session_token: tok }).catch(() => {});
      }
    }
  });

  // 14) V14_SHOP_BULK_PURCHASE (Phase 2 P-Shop: 1~999 대량 구매, 장비 1개 제한, 행 잠금 동시성, 단가 권위)
  await runCheck('V14_SHOP_BULK_PURCHASE', async () => {
    const shopHeroRes = await requestJson('POST', '/rest/v1/rpc/api_create_character', {
      p_room: roomCode,
      p_name: '상점검증기사',
      p_class: 'knight',
      p_pin: '4321'
    });
    if (shopHeroRes.status !== 200 || !shopHeroRes.json?.ok) {
      throw new Error(`상점 검증 캐릭터 생성 실패: ${shopHeroRes.text}`);
    }
    const shopTok = shopHeroRes.json.session_token;

    // 1. 미인증 호출 차단
    const unauthBuy = await requestJson('POST', '/rest/v1/rpc/api_shop_buy', {
      p_token: '',
      p_item_id: 'red_potion',
      p_qty: 1
    });
    if (unauthBuy.status !== 200 || unauthBuy.json?.ok !== false || unauthBuy.json?.code !== 'INVALID_SESSION') {
      throw new Error(`미인증 상점 구매 미차단: ${unauthBuy.text}`);
    }

    // 2. 비상점 아이템(전설 장비) 및 잘못된 수량(0, 1000) 차단
    const nonShop = await requestJson('POST', '/rest/v1/rpc/api_shop_buy', {
      p_token: shopTok,
      p_item_id: 'sword_judgment',
      p_qty: 1
    });
    const zeroQty = await requestJson('POST', '/rest/v1/rpc/api_shop_buy', {
      p_token: shopTok,
      p_item_id: 'red_potion',
      p_qty: 0
    });
    const overQty = await requestJson('POST', '/rest/v1/rpc/api_shop_buy', {
      p_token: shopTok,
      p_item_id: 'red_potion',
      p_qty: 1000
    });
    if (
      nonShop.json?.code !== 'ITEM_NOT_IN_SHOP' ||
      zeroQty.json?.code !== 'INVALID_QTY' ||
      overQty.json?.code !== 'QTY_LIMIT_EXCEEDED'
    ) {
      throw new Error(
        `상점 입력 경계 차단 불일치: nonShop=${nonShop.text}, zero=${zeroQty.text}, over=${overQty.text}`
      );
    }

    // 3. 보유 크로니아 세팅(60,000) 후 단일 트랜잭션 대량 구매 (red_potion × 999 = 44,955 크로니아)
    const prepSave = await requestJson('POST', '/rest/v1/rpc/api_save_progress', {
      p_token: shopTok,
      p_patch: {
        cur: 60000,
        items: [
          { item_id: 'wp_knight_1', enhance: 0, qty: 1, bag_slot: null, equip_slot: 'weapon', equipped: true },
          { item_id: 'ar_helm_1',   enhance: 0, qty: 1, bag_slot: null, equip_slot: 'helm',   equipped: true },
          { item_id: 'ar_chain_1',  enhance: 0, qty: 1, bag_slot: null, equip_slot: 'armor',  equipped: true },
          { item_id: 'ar_shield_1', enhance: 0, qty: 1, bag_slot: null, equip_slot: 'sub',    equipped: true },
          { item_id: 'red_potion',  enhance: 0, qty: 10, bag_slot: 0,   equip_slot: null,     equipped: false }
        ]
      }
    });
    if (!prepSave.json?.ok) {
      throw new Error(`상점 검증 골드 세팅 실패: ${prepSave.text}`);
    }

    const bulk999 = await requestJson('POST', '/rest/v1/rpc/api_shop_buy', {
      p_token: shopTok,
      p_item_id: 'red_potion',
      p_qty: 999
    });
    if (
      bulk999.status !== 200 ||
      bulk999.json?.ok !== true ||
      Number(bulk999.json?.qty) !== 999 ||
      Number(bulk999.json?.total_cost) !== 44955 ||
      Number(bulk999.json?.cur) !== 15045 ||
      Number(bulk999.json?.new_qty) !== 1009
    ) {
      throw new Error(`999개 대량 구매 결과 불일치: ${bulk999.text}`);
    }

    // 4. 골드 부족 차단 (blessed_scroll 13,500 × 2 = 27,000 > 15,045)
    const tooExpensive = await requestJson('POST', '/rest/v1/rpc/api_shop_buy', {
      p_token: shopTok,
      p_item_id: 'blessed_scroll',
      p_qty: 2
    });
    if (tooExpensive.json?.ok !== false || tooExpensive.json?.code !== 'INSUFFICIENT_CUR') {
      throw new Error(`크로니아 부족 미차단: ${tooExpensive.text}`);
    }

    // 5. 비중첩 장비 2개 구매 차단 + 1개 구매 허용 (wp_knight_1 단가 650 -> 잔여 14,395)
    const equipTwo = await requestJson('POST', '/rest/v1/rpc/api_shop_buy', {
      p_token: shopTok,
      p_item_id: 'wp_knight_1',
      p_qty: 2
    });
    if (equipTwo.json?.ok !== false || equipTwo.json?.code !== 'NON_STACKABLE_QTY_LIMIT') {
      throw new Error(`비중첩 장비 2개 구매 미차단: ${equipTwo.text}`);
    }
    const equipOne = await requestJson('POST', '/rest/v1/rpc/api_shop_buy', {
      p_token: shopTok,
      p_item_id: 'wp_knight_1',
      p_qty: 1
    });
    if (
      equipOne.json?.ok !== true ||
      Number(equipOne.json?.cur) !== 14395 ||
      Number(equipOne.json?.bag_slot) < 50 ||
      Number(equipOne.json?.bag_slot) > 99
    ) {
      throw new Error(`비중첩 장비 1개 구매 불일치: ${equipOne.text}`);
    }

    // 6. 동시성 FOR UPDATE 행 잠금 경합 검증: 잔여 14,395로 blessed_scroll(13,500) 3건 동시 요청 -> 정확히 1건만 성공, 음수 방지
    const raceBuys = await Promise.all([
      requestJson('POST', '/rest/v1/rpc/api_shop_buy', { p_token: shopTok, p_item_id: 'blessed_scroll', p_qty: 1 }),
      requestJson('POST', '/rest/v1/rpc/api_shop_buy', { p_token: shopTok, p_item_id: 'blessed_scroll', p_qty: 1 }),
      requestJson('POST', '/rest/v1/rpc/api_shop_buy', { p_token: shopTok, p_item_id: 'blessed_scroll', p_qty: 1 })
    ]);
    const okBuys = raceBuys.filter((r) => r.json?.ok === true);
    const insBuys = raceBuys.filter((r) => r.json?.ok === false && r.json?.code === 'INSUFFICIENT_CUR');
    if (okBuys.length !== 1 || insBuys.length !== 2) {
      throw new Error(
        `동시 구매 행 잠금 정합 실패: ok=${okBuys.length}, ins=${insBuys.length}, raw=${JSON.stringify(raceBuys.map((r) => r.json))}`
      );
    }

    // 최종 DB 상태 교차 검증 (잔여 14,395 - 13,500 = 895, red_potion=1009, blessed_scroll=1, 가방 wp_knight_1=1)
    const finalChar = await requestJson('POST', '/rest/v1/rpc/api_get_character', { p_token: shopTok });
    const finalCur = Number(finalChar.json?.character?.cur ?? -1);
    const items = finalChar.json?.items || [];
    const redQty = items
      .filter((it) => !it.equipped && it.item_id === 'red_potion')
      .reduce((s, it) => s + Number(it.qty || 0), 0);
    const blessedQty = items
      .filter((it) => !it.equipped && it.item_id === 'blessed_scroll')
      .reduce((s, it) => s + Number(it.qty || 0), 0);
    const bagSwords = items.filter((it) => !it.equipped && it.item_id === 'wp_knight_1').length;

    if (finalCur !== 895 || redQty !== 1009 || blessedQty !== 1 || bagSwords !== 1) {
      throw new Error(
        `상점 구매 후 최종 DB 불일치: cur=${finalCur}, red=${redQty}, blessed=${blessedQty}, bagSwords=${bagSwords}`
      );
    }

    return `bulk999=10->1009(cost=44955), equip_qty2=BLOCKED, equip_qty1=OK(slot=${equipOne.json.bag_slot}), race3=1ok/2ins, final_cur=${finalCur}`;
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
