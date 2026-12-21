# 발트라 연대기 — 핵심 장애 3종 운영 런북 (P7-2)

본 런북은 발트라 연대기 운영 중 발생할 수 있는 핵심 장애 3종(**① 서버 저장 실패**, **② Realtime 연결 끊김 및 유령 캐릭터·채팅 정지**, **③ 백엔드 권한 및 `pgcrypto` 경로 오류**)의 즉시 판별과 비파괴 복구 절차를 정의합니다.

> **공유 프로젝트(`GOWON`) 운영 안전 원칙**
> - 모든 진단·복구 작업에서 `service_role` 비밀 키를 클라이언트나 프론트엔드 스크립트에 노출하는 것을 금지합니다.
> - DB 권한 복구 SQL을 실행할 때는 공유 프로젝트(`GOWON`) 내 타 앱 테이블·함수를 건드리지 않도록 반드시 **발트라 연대기 전용 객체만 개별 이름으로 열거**합니다.

---

## 장애 1 — 서버 저장 실패 (`api_save_progress` 오류 / 상한 검증 거부 / 세션 만료)

### 1. 증상
- 플레이 도중 화면 최상단에 고정 경고 배너(`#saveAlertBanner`, 클래스 `.save-alert-banner`)가 즉시 표시됩니다.
  - 세션 만료/타 기기 갱신 시: `.session-expired` 스타일과 함께 `"⚠ 세션이 만료되었거나 다른 기기에서 갱신되었습니다. 새로고침 후 다시 입장해주세요."` 문구 노출
  - 네트워크/서버 오류 시: `"⚠ 서버와 통신할 수 없어 진행도가 저장되지 않았습니다. 연결 상태를 확인해주세요."` 또는 `"⚠ 서버에 진행도를 저장하지 못했습니다."` 문구 노출
- 시스템 로그 패널(`#systemLogList`)에 저장 실패 또는 세션 만료 경고 로그가 기록되며, 새로고침 시 직전 전투·상점 변경분이 반영되지 않거나 특정 비정상 필드가 서버에서 거부(`rejected`)됩니다.

### 2. 감지 지표
- **프론트엔드 이벤트**: `window`의 `valtra-storage-status` 커스텀 이벤트에서 `detail.ok === false` 발생 (`detail.code`: `INVALID_SESSION`, `INVALID_PATCH`, `NETWORK_ERROR`, `SAVE_FAILED`, `ROOM_FULL`, `NAME_TAKEN`)
- **RPC 부분 거부 지표**: `api_save_progress` 응답은 `ok: true`이나 `rejected` 배열 길이가 `1` 이상인 경우(위조 키 또는 1회 저장 증분 상한 초과)
- **감사 로그(`public.audit_log`) 지표**:
  - 네트워크 차단 또는 `INVALID_SESSION`으로 함수 초반에 반환된 경우 해당 캐릭터의 `rpc_name = 'api_save_progress'` 감사 로그에 시간 공백 발생
  - 상한 초과·비인가 키 유입 시 `audit_log.payload->'rejected'` 배열에 거부된 필드명이 기록됨

### 3. 원인 진단 명령

1) **백엔드 응답성 및 스키마 버전 확인**
```bash
curl -s -X POST "https://<PROJECT_REF>.supabase.co/rest/v1/rpc/api_health" \
  -H "apikey: <SUPABASE_PUBLISHABLE_KEY>" \
  -H "Authorization: Bearer <SUPABASE_PUBLISHABLE_KEY>" \
  -H "Content-Type: application/json" \
  -d '{}'
```

2) **세션 토큰 유효성 확인 (`INVALID_SESSION` 판별)**
```bash
curl -s -X POST "https://<PROJECT_REF>.supabase.co/rest/v1/rpc/api_get_character" \
  -H "apikey: <SUPABASE_PUBLISHABLE_KEY>" \
  -H "Authorization: Bearer <SUPABASE_PUBLISHABLE_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"p_token":"<REDACTED_TOKEN>"}'
```
- `{"ok":false,"code":"INVALID_SESSION"}` 반환 시 `public.sessions`의 `expires_at`(발급 후 30일)이 만료되었거나 토큰이 유실된 상태입니다.

3) **서버 화이트리스트 및 상한 검증 규칙 대조 (`0011_alignment_and_pvp_rpcs.sql` 기준)**
- 허용 화이트리스트 키(14종): `level`, `exp`, `cur`, `warehouse_cur`, `last_map`, `zone_id`, `last_x`, `last_y`, `stat_points`, `hp`, `max_hp`, `alignment`, `items`, `client_prefs` (`power_score` 등 그 외 모든 키는 무조건 `rejected` 처리 후 서버가 `level * 120 + 장착 강화합 * 45`로 재계산)
- 주요 수치 상한:
  - `level`: `1..40` 정수 및 현재 서버 레벨 이상(단조 비감소, 레벨 하락 패치 거부)
  - `exp`: `0..50,000,000` 및 1회 저장 증분 `(새 exp - 기존 exp) <= 20,000,000`
  - `cur` / `warehouse_cur`: 각각 `0..999,999,999` 및 합산 1회 증분 `<= 20,000,000`
  - `stat_points`: `0..400`, `alignment`: `0..1000`, `last_x` / `last_y`: `0..200`, `hp`: `0..50,000`, `max_hp`: `1..50,000`
  - `items`: 배열 길이 `<= 150`, 개별 `enhance` `0..15`, `qty` `1..9999`, `bag_slot` `0..199`, 장착 슬롯(`weapon`, `helm`, `armor`, `sub`) 중복 불가
  - `client_prefs`: JSON 객체 크기 `<= 8,192 bytes`

4) **관리자 SQL 에디터 감사 로그·만료 세션 점검**
```sql
-- 최근 1시간 내 거부(rejected) 필드가 발생한 저장 요청 조회
SELECT id, actor_character_id, payload->'accepted' AS accepted, payload->'rejected' AS rejected, created_at
  FROM public.audit_log
 WHERE rpc_name = 'api_save_progress'
   AND jsonb_array_length(COALESCE(payload->'rejected', '[]'::jsonb)) > 0
 ORDER BY id DESC
 LIMIT 20;

-- 특정 캐릭터의 활성/만료 세션 상태 확인
SELECT c.room_code, c.name, s.issued_at, s.expires_at, (s.expires_at > now()) AS is_valid
  FROM public.characters c
  LEFT JOIN public.sessions s ON s.character_id = c.id
 WHERE c.room_code = '<ROOM_CODE>' AND lower(c.name) = lower('<CHARACTER_NAME>')
 ORDER BY s.issued_at DESC
 LIMIT 5;
```

### 4. 단계별 복구 조치
1. **무증상 `localStorage` 자동 폴백 절대 금지 원칙 확인**:
   - `StorageService`(`src/net/storage.js`)는 서버 저장이 실패했을 때 조용히 `localStorage`에 덮어쓰고 성공처럼 위장하는 자동 폴백을 수행하지 않습니다. (자동 폴백이 허용되면 기기 간 데이터 불일치와 무증상 유실이 발생합니다.)
   - 로컬 스토리지는 사운드 음소거·HUD 패널 접힘 같은 UI 환경설정이나 사용자가 오프라인/단독 모드를 명시적으로 인지·선택한 임시 상태에만 제한되며, 온라인 캐릭터 진행도는 반드시 서버 RPC 성공(`ok: true, remote: true`)으로만 확정합니다.
2. **세션 만료(`INVALID_SESSION`) 복구 흐름**:
   - 클라이언트가 자동으로 `sessionStorage`의 `valtra_session_v2`를 정리(`clearSession()`)하고 상단 `.session-expired` 배너를 띄웁니다.
   - 플레이어에게 페이지를 새로고침한 뒤 동일 접속 코드·닉네임·4자리 PIN으로 재입장(`api_auth_character`)하도록 안내합니다. 인증 즉시 새 48자 세션 토큰(만료 30일)이 발급되고 `api_get_character`로 마지막 정상 저장 상태가 복원됩니다.
3. **일시적 네트워크 장애(`NETWORK_ERROR`) 복구**:
   - 플레이어에게 탭을 닫지 말고 네트워크 연결을 복구한 뒤 인벤토리 변경·상점 이용·맵 이동 등 저장 트리거를 1회 수행하도록 안내합니다.
   - `StorageService.saveGame`의 직렬화 Promise 체인(`saveQueueChain`)이 순차 재저장을 수행하며, 성공 즉시 `hideSaveAlertBanner()`가 호출되어 경고 배너가 해제됩니다.
4. **상한 검증 거부(`rejected` 발생) 복구**:
   - 클라이언트 메모리 상태가 비정상 값으로 오염된 경우 `GameEngine.reloadAuthoritativeCharacter()`(내부 `api_get_character` 호출) 또는 페이지 새로고침(`SessionManager.restoreCharacterSession()`)을 통해 서버 권위 수치(`server_state`)로 즉시 되돌립니다.

### 5. 모의 재현 결과 (`2026-12-20 KST` 실측)
- **모의 1-A (무효/만료 세션 토큰 저장 호출)**: 48자 무효 토큰으로 `api_save_progress` 호출 시 조용히 삼키지 않고 `HTTP 200` (`77.29 ms`), `{"ok":false,"code":"INVALID_SESSION"}`을 명시적으로 반환함을 확인했습니다.
- **모의 1-B (비정형 패치 호출)**: JSON 객체가 아닌 배열 패치 전송 시 `HTTP 200` (`99.61 ms`), `{"ok":false,"code":"INVALID_PATCH"}` 명시적 거부 응답을 확인했습니다.
- **모의 1-C (상한 초과 및 위조 키 동시 주입)**: 유효 세션에서 `{"level":99,"exp":99999999,"cur":99999999,"power_score":999999,"forged_admin":true}` 호출 시 `HTTP 200` (`89.66 ms`), `accepted: []`, `rejected: ["power_score","forged_admin","level","exp","cur"]` 5건 전량 거부되었고, 직후 `api_get_character` 재조회 결과 기존 서버 상태(`level=18`, `cur=184,500`, `power_score=3,060`, SHA-256 해시 일치 `true`)가 단 1바이트도 오염되지 않음을 증명했습니다.

---

## 장애 2 — Realtime 연결 끊김 및 유령 캐릭터·채팅 정지

### 1. 증상
- 동일 방에 접속한 다른 플레이어 캐릭터가 이동을 멈춘 채 고정되거나, 이미 접속을 종료한 캐릭터가 맵과 접속자 수 배지에 계속 남아 있는 **유령 캐릭터** 현상이 발생합니다.
- 실시간 채팅창, 파티/거래/우편/결의단 변경 알림, 전광판 공지가 즉시 표시되지 않거나 지연됩니다.

### 2. 감지 지표
- **채널 상태 오류**: 방별 멀티플렉싱 5채널(`room:{code}:presence`, `room:{code}:move`, `room:{code}:fx`, `room:{code}:chat`, `room:{code}:state`) 및 전광판 공지 알림 스트림(`valtra-global-notice` / `global:notice` 논리 이벤트 및 `api_notice_list` 동기화 루프)에서 `CHANNEL_ERROR`, `TIMED_OUT`, `CLOSED`, 또는 초기 구독 타임아웃(`SUBSCRIBE_TIMEOUT`, `8,000ms`) 발생
- **네트워크 계측 지표 (`RealtimeClient.getMetrics()`)**:
  - `connected === false` 및 `reconnectAttempts >= 1`
  - 다인 접속 중임에도 `rxPerSec === 0`이 30초 이상 지속되거나 이동 패킷 지연 `p95Ms`가 급증

### 3. 원인 진단 명령

1) **클라이언트 런타임 네트워크 지표 및 접속자 목록 점검 (브라우저 콘솔)**
```javascript
// 현재 세션, 플레이어 맵/좌표 및 실시간 상태 점검
window.GameEngine?.getState?.();
```

2) **재연결 백오프·유령 제거·송신 쓰로틀 규격 점검 (`src/net/netConfig.js`, `realtime.js`, `presence.js`)**
- **지수 백오프 재연결 (`calcReconnectDelayMs`)**:
  - `RECONNECT_BASE_MS = 1000`, `RECONNECT_MAX_MS = 16000`
  - 재시도 간격: `1s → 2s → 4s → 8s → 16s(상한)` + `0~250ms` 무작위 지터(동시 재접속 스파이크 방지)
- **유령 캐릭터 타임아웃 (`PRESENCE_STALE_MS = 30000`)**:
  - `PresenceManager`가 15초마다 하트비트(`updateState`)를 갱신하고 5초마다 `pruneStale()`을 실행해 **30초(`30,000ms`) 초과 무응답 원격 엔티티**를 `PresenceManager`와 보간 버퍼(`InterpBuffer`)에서 즉시 제거
  - 정상 탭 종료(`pagehide`) 시에는 `player_leave` 브로드캐스트 + `untrack()`으로 3초 이내 즉시 제거
- **이동 메시지 한도 게이트 (`createMoveThrottle`)**:
  - 송신 주기 상한 `MOVE_HZ = 6` (최소 간격 `MOVE_INTERVAL_MS = 167ms`)
  - 아이소메트릭 화면 변위 `MIN_MOVE_PX = 2.0px` 이상 이동 시에만 송신
  - 정지 상태에서는 송신 **`0건/초`** 유지(`walk → idle` 정지 전환 시 정착 좌표 1패킷만 허용)

3) **단위 테스트 및 실서버 채널 구독 점검**
```bash
npx vitest run tests/unit/net.test.js
```

### 4. 단계별 복구 조치
1. **오프라인 패킷 큐 미사용 확인**:
   - 단절 구간 동안 누적된 과거 이동·이펙트 패킷을 재연결 직후 한꺼번에 밀어 넣으면 메시지 쿼터 초과와 순간이동 왜곡을 유발하므로, `RealtimeClient`는 연결이 끊긴 동안의 브로드캐스트 송신을 즉시 폐기(`return false`)합니다.
2. **자동 재연결(`reconnect` 이벤트) 및 유령 엔티티 정리**:
   - 지수 백오프 타이머가 5개 채널 모두 `SUBSCRIBED`에 도달하면 `reconnectAttempts`를 `0`으로 초기화하고 `reconnect` 이벤트를 발행합니다.
   - `PresenceManager`가 자동으로 `trackPresence()`를 재호출하여 내 캐릭터 상태를 재등록하고, 30초 이상 갱신되지 않은 유령 캐릭터를 목록과 렌더러(`RemotePlayers`)에서 정리합니다.
3. **브로드캐스트 유실분 서버 권위 RPC 재조회 확정 (필수 원칙)**:
   - Realtime Broadcast는 영속 큐가 없으므로 단절 중 누락된 상태 변경(파티 보스 경험치 분배, 거래 체결/취소, 우편 도착, PvP 피격, 채팅, 공지)은 **절대로 클라이언트 추정치로 보정하지 않고 반드시 서버 RPC 재조회로 확정**합니다.
   - 캐릭터 본체·인벤토리·창고·성향 확정: `reloadAuthoritativeCharacter()` → `POST /rest/v1/rpc/api_get_character`
   - 소셜 5대 도메인 확정(10초 주기 폴링 및 재연결 시 즉시 실행): `refreshSocialState()` → `api_party_get_state`, `api_trade_get_state`, `api_mail_list`, `api_guild_get_state`, `api_alignment_get`
   - 채팅 최근 50건 복구(`rtClient.on('reconnect')` 자동 연동): `ChatService.loadRecent('all')` / `loadRecent('room')` → `POST /rest/v1/rpc/api_chat_list` (중복 ID 제거 후 시간순 병합)
   - 전광판 공지 최신 20건 복구: `StorageService.getGlobalNotices(roomCode)` → `POST /rest/v1/rpc/api_notice_list`
4. **소켓 장기 교착 시 수동 복구**:
   - 모바일 백그라운드 장기 절전 복귀 등으로 WebSocket이 교착된 경우 페이지를 새로고침하면 `SessionManager.restoreCharacterSession()`(`SESSION_RESTORE_TIMEOUT_MS = 2800ms`)이 재로그인 없이 `api_get_character`로 캐릭터 상태를 복원하고 멀티플레이 5채널을 새로 연결합니다.

### 5. 모의 재현 결과 (`2026-12-20 KST` 실측)
- **실서버 5채널 구독·퇴장 실측**: 격리 방 `room:rehearsal72:{presence,move,fx,chat,state}` 5채널 동시 WebSocket 구독 성공(`ok: true`, `SUBSCRIBED`, 소요 시간 **`340.30 ms`**) 및 `disconnectRoom()` 정상 해제 완료.
- **지수 백오프·쓰로틀·유령 정리 실측**:
  - 백오프 기본 시퀀스 `attempt 0..5` → `[1000, 2000, 4000, 8000, 16000, 16000] ms` 일치 확인.
  - 3초 정지 상태 이동 패킷 **`0건`**, 60fps 연속 이동 1초간 이동 패킷 **`6건`**(상한 `6Hz` 준수) 확인.
  - `31,500ms` 경과 시점 `pruneStale()` 호출 시 `30,000ms` 초과 무응답 원격 캐릭터(`ghost_peer_1`)가 `PresenceManager`와 `InterpBuffer` 양쪽에서 즉시 제거(`onlineBeforePrune: 3 → onlineAfterPrune: 2`)됨을 확인.
  - `tests/unit/net.test.js` 단위 테스트 **`12 passed / 0 failed`** 통과.
- **브로드캐스트 누락 시 RPC 재동기화 실측**: Realtime 연결 해제 상태에서 서버에 등록된 채팅을 `api_chat_list`(`190.00 ms`)로 유실 0건 복구하고, `api_get_character`(`228.46 ms`) 및 `api_notice_list`(`81.53 ms`) 재조회로 캐릭터 상태 SHA-256 해시가 `100%` 일치(`true`)함을 확인했습니다.

---

## 장애 3 — 백엔드 권한 오류 (`HTTP 401` / Postgres `42501` / `pgcrypto` 경로 오류)

### 1. 증상 (정상 설계와 실제 장애의 구분)

> **가장 먼저 구분할 사항 — 테이블 직접 조회 차단은 정상 설계입니다**
> - 공개 키(`anon`) 또는 일반 인증 역할로 `/rest/v1/characters`, `/rest/v1/sessions`, `/rest/v1/character_items`, `/rest/v1/audit_log` 등 **게임 테이블 REST 엔드포인트를 직접 `SELECT` / `INSERT` / `UPDATE` / `DELETE` 할 때 반환되는 `HTTP 401`(또는 `403`) 및 Postgres `42501` (`permission denied for table ...`)은 장애가 아닙니다.**
> - 발트라 연대기는 평문 PIN 유출과 수치 위조를 원천 차단하기 위해 19개 전용 테이블 모두 `REVOKE ALL` + `ENABLE ROW LEVEL SECURITY`(클라이언트 쓰기 정책 0개)로 잠그고, 오직 `POST /rest/v1/rpc/api_*` 보안 함수로만 통신하도록 설계되어 있습니다.

**실제 장애에 해당하는 증상**:
1. **RPC 실행 권한 누락 (`HTTP 401 / 403` + `42501`)**: 로그인, 캐릭터 조회, 저장 등 정식 `POST /rest/v1/rpc/api_*` 호출 자체가 `permission denied for function api_...` (`42501`)로 실패하는 경우 (마이그레이션에서 함수 재생성 후 `GRANT EXECUTE ... TO anon, authenticated` 누락).
2. **`pgcrypto` 경로 미해석 (`HTTP 400 / 500` + `42883`)**: `api_create_character`, `api_auth_character`, `api_get_character`, `api_save_progress` 등 토큰·PIN 해시를 사용하는 RPC 호출 시 `function crypt(text, text) does not exist`, `function digest(bytea, unknown) does not exist`, `function gen_random_bytes(integer) does not exist` 오류가 발생하는 경우 (`SECURITY DEFINER` 함수에 `SET search_path = public, extensions`가 빠졌거나 `extensions` 스키마에 `pgcrypto`가 없는 경우).
3. **PostgREST 스키마 캐시 미갱신 (`HTTP 404` + `PGRST202`)**: 마이그레이션 직후 신규/변경 RPC가 `schema cache`에서 조회되지 않는 경우.

### 2. 감지 지표
- `POST /rest/v1/rpc/api_health` 응답이 `HTTP 200` / `ok: true`가 아님
- 로그인 화면에서 올바른 PIN을 입력해도 `"서버 연결에 실패했습니다"`(`NETWORK_ERROR` / `HTTP_401` / `HTTP_400`)가 전 유저에게 동시 발생
- `npm run verify:backend` (`node scripts/verify-backend.mjs`) 실행 시 `V1_HEALTH`(권한 누락) 또는 `V3_CREATE_AND_PIN_HIDDEN`(`pgcrypto` 미해석) 단계에서 즉시 `[FAIL]` 발생

### 3. 원인 진단 명령

1) **즉시 판별 스크립트 실행 (권장 1순위)**
```bash
npm run verify:backend
```
- `V1_HEALTH` 실패(`HTTP 401/403`) → `api_*` 함수 `GRANT EXECUTE` 누락
- `V1_HEALTH` 성공 + `V2_ANON_TABLE_BLOCKED` 성공 + `V3_CREATE_AND_PIN_HIDDEN` 실패(`42883`) → `pgcrypto` 확장 또는 `search_path = public, extensions` 누락

2) **관리자 SQL 에디터 정밀 진단 쿼리**
```sql
-- 1. pgcrypto 확장 설치 여부 및 소속 스키마 확인 (기대값: extnamespace = 'extensions')
SELECT e.extname, n.nspname AS ext_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
 WHERE e.extname = 'pgcrypto';

-- 2. 발트라 공개 RPC(api_*) 전체의 SECURITY DEFINER, search_path, anon 실행 권한 일괄 감사
SELECT
  p.proname AS rpc_name,
  pg_get_function_identity_arguments(p.oid) AS args,
  p.prosecdef AS is_security_definer,
  p.proconfig AS search_path_config,
  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_execute,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_can_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname LIKE 'api_%'
ORDER BY p.proname;
```
- 위 쿼리 결과에서 `is_security_definer = false`, `anon_can_execute = false`, 또는 `search_path_config`가 `NULL`인 행이 있으면 해당 함수가 장애 원인입니다.

### 4. 단계별 복구 조치 (공유 프로젝트 비침습 RPC 전용 권한 복구 SQL)

> **주의**: `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon;` 같은 스키마 전체 권한 부여는 공유 프로젝트(`GOWON`) 내 타 앱 비공개 함수까지 외부에 노출시키므로 **절대 사용 금지**입니다. 아래 점검표처럼 발트라 연대기 공개 RPC **41종 시그니처만 정확히 열거**해 복구합니다.

```sql
BEGIN;

-- 1) pgcrypto 확장 보장 (extensions 스키마)
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 2) pgcrypto 직접 호출 코어·인증·채팅·전설 RPC의 search_path = public, extensions 강제 복구
ALTER FUNCTION public.api_health()                                    SET search_path = public, extensions;
ALTER FUNCTION public.api_room_summary(text, text)                    SET search_path = public, extensions;
ALTER FUNCTION public.api_create_character(text, text, text, text)    SET search_path = public, extensions;
ALTER FUNCTION public.api_get_character(text)                         SET search_path = public, extensions;
ALTER FUNCTION public.api_save_progress(text, jsonb)                  SET search_path = public, extensions;
ALTER FUNCTION public.api_ranking_top(text, text, int)                SET search_path = public, extensions;
ALTER FUNCTION public.api_auth_character(text, text, text)            SET search_path = public, extensions;
ALTER FUNCTION public.api_notice_post(text, text, text)               SET search_path = public, extensions;
ALTER FUNCTION public.api_notice_list(text, int)                      SET search_path = public, extensions;
ALTER FUNCTION public.api_chat_post(text, text, text)                 SET search_path = public, extensions;
ALTER FUNCTION public.api_chat_list(text, text, int)                  SET search_path = public, extensions;
ALTER FUNCTION public.api_get_legendary_cooldown(text)                SET search_path = public, extensions;
ALTER FUNCTION public.api_claim_legendary_drop(text, text, text)      SET search_path = public, extensions;

-- 소셜·결의단·성향·PvP RPC(내부에서 extensions.digest 명시 호출)도 동일하게 search_path 고정
ALTER FUNCTION public.api_party_get_state(text)                                           SET search_path = public, extensions;
ALTER FUNCTION public.api_party_create(text, text)                                        SET search_path = public, extensions;
ALTER FUNCTION public.api_party_invite(text, uuid)                                        SET search_path = public, extensions;
ALTER FUNCTION public.api_party_accept(text, uuid)                                        SET search_path = public, extensions;
ALTER FUNCTION public.api_party_leave(text)                                               SET search_path = public, extensions;
ALTER FUNCTION public.api_party_distribute_exp(text, integer, text)                       SET search_path = public, extensions;
ALTER FUNCTION public.api_trade_get_state(text, uuid)                                     SET search_path = public, extensions;
ALTER FUNCTION public.api_trade_request(text, uuid)                                       SET search_path = public, extensions;
ALTER FUNCTION public.api_trade_respond(text, uuid, boolean)                              SET search_path = public, extensions;
ALTER FUNCTION public.api_trade_set_offer(text, uuid, bigint, jsonb)                      SET search_path = public, extensions;
ALTER FUNCTION public.api_trade_confirm(text, uuid, integer)                              SET search_path = public, extensions;
ALTER FUNCTION public.api_trade_cancel(text, uuid)                                        SET search_path = public, extensions;
ALTER FUNCTION public.api_mail_send(text, uuid, text, text, text, bigint, jsonb)          SET search_path = public, extensions;
ALTER FUNCTION public.api_mail_list(text, text, integer)                                  SET search_path = public, extensions;
ALTER FUNCTION public.api_mail_read(text, uuid)                                           SET search_path = public, extensions;
ALTER FUNCTION public.api_mail_claim(text, uuid)                                          SET search_path = public, extensions;
ALTER FUNCTION public.api_mail_delete(text, uuid)                                         SET search_path = public, extensions;
ALTER FUNCTION public.api_guild_get_state(text, uuid)                                     SET search_path = public, extensions;
ALTER FUNCTION public.api_guild_create(text, text, text)                                  SET search_path = public, extensions;
ALTER FUNCTION public.api_guild_join(text, uuid)                                          SET search_path = public, extensions;
ALTER FUNCTION public.api_guild_set_role(text, uuid, text)                                SET search_path = public, extensions;
ALTER FUNCTION public.api_guild_leave(text)                                               SET search_path = public, extensions;
ALTER FUNCTION public.api_guild_warehouse_list(text, uuid)                                SET search_path = public, extensions;
ALTER FUNCTION public.api_guild_warehouse_deposit(text, bigint, jsonb)                    SET search_path = public, extensions;
ALTER FUNCTION public.api_guild_warehouse_withdraw(text, bigint, jsonb)                   SET search_path = public, extensions;
ALTER FUNCTION public.api_alignment_get(text, uuid)                                       SET search_path = public, extensions;
ALTER FUNCTION public.api_alignment_recover(text, text, integer, boolean)                 SET search_path = public, extensions;
ALTER FUNCTION public.api_pvp_attack(text, uuid, text, text)                              SET search_path = public, extensions;

-- 3) 발트라 공개 RPC 41종에만 PUBLIC 회수 후 anon, authenticated 실행 권한 재부여
REVOKE ALL ON FUNCTION
  public.api_health(),
  public.api_room_summary(text, text),
  public.api_create_character(text, text, text, text),
  public.api_get_character(text),
  public.api_save_progress(text, jsonb),
  public.api_ranking_top(text, text, int),
  public.api_auth_character(text, text, text),
  public.api_notice_post(text, text, text),
  public.api_notice_list(text, int),
  public.api_chat_post(text, text, text),
  public.api_chat_list(text, text, int),
  public.api_get_legendary_cooldown(text),
  public.api_claim_legendary_drop(text, text, text),
  public.api_party_get_state(text),
  public.api_party_create(text, text),
  public.api_party_invite(text, uuid),
  public.api_party_accept(text, uuid),
  public.api_party_leave(text),
  public.api_party_distribute_exp(text, integer, text),
  public.api_trade_get_state(text, uuid),
  public.api_trade_request(text, uuid),
  public.api_trade_respond(text, uuid, boolean),
  public.api_trade_set_offer(text, uuid, bigint, jsonb),
  public.api_trade_confirm(text, uuid, integer),
  public.api_trade_cancel(text, uuid),
  public.api_mail_send(text, uuid, text, text, text, bigint, jsonb),
  public.api_mail_list(text, text, integer),
  public.api_mail_read(text, uuid),
  public.api_mail_claim(text, uuid),
  public.api_mail_delete(text, uuid),
  public.api_guild_get_state(text, uuid),
  public.api_guild_create(text, text, text),
  public.api_guild_join(text, uuid),
  public.api_guild_set_role(text, uuid, text),
  public.api_guild_leave(text),
  public.api_guild_warehouse_list(text, uuid),
  public.api_guild_warehouse_deposit(text, bigint, jsonb),
  public.api_guild_warehouse_withdraw(text, bigint, jsonb),
  public.api_alignment_get(text, uuid),
  public.api_alignment_recover(text, text, integer, boolean),
  public.api_pvp_attack(text, uuid, text, text)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  public.api_health(),
  public.api_room_summary(text, text),
  public.api_create_character(text, text, text, text),
  public.api_get_character(text),
  public.api_save_progress(text, jsonb),
  public.api_ranking_top(text, text, int),
  public.api_auth_character(text, text, text),
  public.api_notice_post(text, text, text),
  public.api_notice_list(text, int),
  public.api_chat_post(text, text, text),
  public.api_chat_list(text, text, int),
  public.api_get_legendary_cooldown(text),
  public.api_claim_legendary_drop(text, text, text),
  public.api_party_get_state(text),
  public.api_party_create(text, text),
  public.api_party_invite(text, uuid),
  public.api_party_accept(text, uuid),
  public.api_party_leave(text),
  public.api_party_distribute_exp(text, integer, text),
  public.api_trade_get_state(text, uuid),
  public.api_trade_request(text, uuid),
  public.api_trade_respond(text, uuid, boolean),
  public.api_trade_set_offer(text, uuid, bigint, jsonb),
  public.api_trade_confirm(text, uuid, integer),
  public.api_trade_cancel(text, uuid),
  public.api_mail_send(text, uuid, text, text, text, bigint, jsonb),
  public.api_mail_list(text, text, integer),
  public.api_mail_read(text, uuid),
  public.api_mail_claim(text, uuid),
  public.api_mail_delete(text, uuid),
  public.api_guild_get_state(text, uuid),
  public.api_guild_create(text, text, text),
  public.api_guild_join(text, uuid),
  public.api_guild_set_role(text, uuid, text),
  public.api_guild_leave(text),
  public.api_guild_warehouse_list(text, uuid),
  public.api_guild_warehouse_deposit(text, bigint, jsonb),
  public.api_guild_warehouse_withdraw(text, bigint, jsonb),
  public.api_alignment_get(text, uuid),
  public.api_alignment_recover(text, text, integer, boolean),
  public.api_pvp_attack(text, uuid, text, text)
TO anon, authenticated;

-- 4) PostgREST 스키마 캐시 즉시 리로드
NOTIFY pgrst, 'reload schema';

COMMIT;
```

복구 SQL 실행 직후 `npm run verify:backend`를 실행해 `13 passed / 0 failed`를 최종 확인합니다.

### 5. 모의 재현 결과 (`2026-12-20 KST` 실측)
- **직접 테이블 접근 차단 확인 (정상 보안 경계)**:
  - `GET /rest/v1/characters?select=*` (`anon` 키) → **`HTTP 401`**, Postgres **`42501`** (`permission denied for table characters`, 노출 행 **`0건`**, `112.00 ms`)
  - `POST /rest/v1/characters` (`anon` 키 임의 행 삽입 시도) → **`HTTP 401`**, Postgres **`42501`** (`275.25 ms`)
  - `GET /rest/v1/sessions?select=*` 및 `GET /rest/v1/audit_log?select=*` → 모두 **`HTTP 401`**, Postgres **`42501`** 차단 (`229.09 ms`, `79.17 ms`)
  - `node scripts/verify-backend.mjs`의 `V2_ANON_TABLE_BLOCKED`에서 `legendary_drop_claims` 및 소셜 10개 테이블(`parties`, `party_members`, `guilds`, `guild_members`, `guild_warehouse_items`, `trades`, `trade_items`, `mails`, `mail_items`, `alignments`)까지 전수 차단(`exposed_rows=0`) 통과.
- **정식 `SECURITY DEFINER` RPC 및 `pgcrypto` 정상 동작 확인**:
  - `POST /rest/v1/rpc/api_health` → **`HTTP 200`**, `{"ok":true,"schema_version":"0012_legendary_cooldown_10s"}` (`70.18 ms`, Stage 9 `0013` 반영 후 현행 `schema_version = "0013_capacity_20_and_ranking"`)
  - `POST /rest/v1/rpc/api_auth_character` (`crypt` PIN 해시 대조 + `digest` SHA-256 세션 토큰 발급) → **`HTTP 200`**, `ok: true`, 토큰 길이 `48자` 정상 발급 (`69.51 ms`)
  - `node scripts/verify-backend.mjs` 전체 통합 검증 **`13 passed / 0 failed`** 통과.

---

## Stage 9 — 20인 동시접속 수용 운영 기준 및 부하 검증 (P9-1 ~ P9-5 완료)

Stage 9에서는 20인 동시접속 환경의 서버 정원·실시간 채널·렌더링·브로드캐스트 부하를 아래 5단계로 마감하고 결정론적 부하 시뮬레이션 게이트를 도입했습니다.

| 단계 | 핵심 구현 내용 | 주요 모듈 / 산출물 |
| :--- | :--- | :--- |
| **P9-1** | 월드 동시접속 정원 **20인** 상한(`last_seen_at >= now() - interval '90 seconds'`, 21번째 신규 진입 시 `ROOM_FULL`, 기존 활성 세션 재접속 허용) 및 랭킹 **20위** 확장(`1..20` 클램프) | `supabase/migrations/0013_capacity_20_and_ranking.sql`, `src/core/rules.js`, `src/ui/uiController.js`, `tests/unit/capacity-limit.test.js` |
| **P9-2** | 맵 단위 실시간 채널 분할(`room:{code}:map:{mapId}:{presence,move,fx,combat}` + 룸 전역 `chat`, `state`) 및 세대(generation) 가드 기반 맵 전환 핸드오프 | `src/net/netConfig.js`, `src/net/realtime.js`, `src/net/presence.js`, `tests/unit/map-channel-handoff.test.js` |
| **P9-3** | 로컬 플레이어 기준 **12타일 반경 AOI** 원격 캐릭터·이펙트·플로팅 데미지 렌더링 컬링 및 AOI 재진입 시 원거리 슬라이딩 없는 즉시 스냅 복원 | `src/game/remotePlayers.js`, `src/gfx/renderer.js`, `src/gfx/combatFx.js`, `tests/unit/aoi-culling.test.js` |
| **P9-4** | 맵 채널 인원 밀집도 3단계 적응형 브로드캐스트 스로틀(`low` 1~6인 `167ms`/`120ms`, `medium` 7~12인 `250ms`/`200ms`, `high` 13~20인 `350ms`/`320ms`), 정지 패킷 억제, 전투·맵이동·정지 스냅 즉시 송신(Priority Bypass) | `src/net/netConfig.js`, `src/net/realtime.js`, `src/net/interp.js`, `tests/unit/adaptive-throttle.test.js` |
| **P9-5** | 고정 시드(`seed=20260920`) 20인 동시접속 부하 시뮬레이션 CLI 및 Stage 9 통합 회귀 테스트 마감 | `scripts/sim-load-20p.mjs`, `tests/unit/load-sim-20p.test.js` |

### 20인 부하 시뮬레이션 실행 명령 및 기준선 수치

```bash
# 기준선 리포트 및 자동 합격 판정 (--check: 미달 시 non-zero 종료)
node scripts/sim-load-20p.mjs --check

# CI/자동화용 JSON 요약 출력
node scripts/sim-load-20p.mjs --check --json
```

- **정원·랭킹 계약**: 동시 진입 `20/20`, 21번째 `ROOM_FULL`, 기존 재접속 `true`, 90초 만료 후 진입 `true`, 랭킹 `20위` 클램프.
- **다중 맵(6개 맵 · 20인) 절감**: 무최적화 N×N 대비 초당 수신 메시지(RX) `2378.8 -> 127.0 msg/s` (**`-94.66%`**), 평균 렌더 대상 원격 유저 `19 -> 0.98명` (**`-94.84%`**).
- **단일 맵 20인 밀집(`ash_forest`) 절감**: 고밀집 적응형 전환(`high`, `350ms` 송신 / `320ms` 보간창) + 12타일 AOI 컬링 적용으로 RX `2378.8 -> 668.8 msg/s` (**`-71.88%`**), 평균 렌더 대상 `19 -> 8.71명` (**`-54.18%`**), 원격 FX 컬링 **`55.06%`**, 우선순위 즉시 송신 **`52건`**.
- **연속 맵 전환 스트레스(120회 · 경합 `SUPERSEDED` 56회)**: 고스트 구독 **`0건`**, 타 맵 잔류 엔티티 **`0건`**, 고스트 리스너 **`0건`**, 전원 종료 후 누수 **`0건`**.

---

## Stage 10 — 전투 심화 및 2번째 고유스킬 확장 마감 (`P10-1 ~ P10-5` 완료)

- **공속 DPS 재배분 · 시전 계약 · 3계열 모션 분리 (`P10-1 ~ P10-4`)**: `src/core/combatContract.js`, `src/game/combat.js`, `src/gfx/motionRenderer.js`로 통합 마감되었으며, 포탈·사망·귀환·순간이동 시 진행 중 지연 시전(`meteor_strike`, `triple_arrow`) 및 모션 상태가 즉시 초기화됩니다.
- **4클래스 2번째 고유스킬 확장 (`P10-5`)**: 기사 `반격 태세`(`counter_stance`), 요정 `영혼 전환`(`soul_convert`, 최소 생존 HP 가드), 법사 `광역 치유`(`mass_heal`, 7타일 아군 회복 + 단일 브로드캐스트 1회), 암살자 `그림자 회피`(`shadow_evasion`)를 추가하고 9슬롯 HUD 및 밸런스 시뮬레이터(`scripts/sim-balance.mjs --check`) 정합성을 검증했습니다.
- **20인 혼합 전투 부하 검증**: `node scripts/sim-load-20p.mjs --check`에서 이동(`walk`) + 물리공격(`attack`) + 마법시전(`cast`) 혼합 발생 시에도 기존 9단계 절감률(다중 맵 RX `-94.66%`, 단일 맵 20인 RX `-71.88%`) 및 누수 **`0건`**을 그대로 유지합니다.

---

## Stage 11 — 시각 파이프라인 아틀라스 로더 (`P11-1 ~ P11-3` 완료)

- **`P11-2` 드로우 파이프라인 (`src/gfx/atlasDrawPipeline.js`)**: 로컬·원격 플레이어의 클래스·장비 티어·변신 상태에서 12조합 키를 도출(`resolveActorAtlasKey`)하고, 액션 전환 추적기(`createAtlasMotionTracker`)로 `idle`/`move`/`attack`/`cast` 전환 시 프레임을 0부터 재생하며, 12타일 컬링·절전 모드에서는 프레임 연산과 드로우를 생략합니다. 시트 미로드 시 기존 절차적 렌더러로 자동 폴백합니다.

- **매니페스트 단일 계약 고정 (`src/gfx/atlasManifest.js`)**:
  - 12조합 캐릭터(`char_<knight|elf|wizard|dark>_<base|hero|legend>`) + 변신 3종(`poly_*`) + 몬스터/보스 11종(`mob_*`, `boss_ember_tomb_lord`) + 마을 NPC 3종(`npc_*`) 총 **29종** 시트 키와 무코드 드롭인 경로(`public/sprites/<category>/<atlasKey>.png`)를 고정했습니다.
  - Stage 10의 4대 액션(`idle` row 0 / 4f / 320ms, `move` row 1 / 6f / 110ms, `attack` row 2 / 4f / 90ms / `hitKeyframe=2`, `cast` row 3 / 4f / 100ms / `castKeyframe=2`) 프레임 규격 및 `computeAtlasActionFrame` 계산기를 확정했습니다.
- **비동기 메모리 캐시 로더 및 무결성 폴백 (`src/gfx/atlasLoader.js`, `src/game/renderer.js`, `src/game/remotePlayers.js`)**:
  - 인플라이트 `Promise` 합류 + 완료/부정(Negative) 캐시로 중복 네트워크 요청과 404 재시도 폭주를 차단했습니다.
  - 외부 PNG 파일이 아직 없는 현 단계 및 Node/Vitest 헤드리스 환경에서도 콘솔 에러 `0건`, 프레임 드롭 `0건`으로 기존 절차적 도트 렌더러로 즉시 폴백되며, 추후 지정 경로에 PNG 투입 시 코드 수정 없이 즉시 외부 시트 렌더링으로 전환됩니다.



### Stage 11 마감 (`P11-3` 완료)

- 아틀라스 매니페스트 정적 감사(`auditAtlasManifestStatic`)를 `scripts/validate-content.mjs` 게이트에 연동했습니다.
- 20인이 동일·상이 외형 키로 진입·맵 이동을 반복해도 로더 요청이 고유 키당 1회이며 캐시·모션 추적기 잔류가 없음을 `tests/unit/atlas-static-cache-p11-3.test.js`로 고정했습니다.
- PNG 제작용 에셋 규격표는 `docs/art-direction.md` 6.3 ~ 6.5절을 따릅니다.
- **다음 단계**: Stage 12(마나·오토 정책) 진입 준비 완료.

---

## Stage 12 — 마나·오토 정책 및 본체 프레임워크 최종 마감 (`P12-1 ~ P12-3` 완료)

- **모듈**: `src/core/autoPolicy.js` (순수 모듈) — 마나 순환 계약, 스마트 오토 의사결정 엔진, 타겟 선정, 틱 게이트.
- **마나 순환**: 안전지대 초당 최대 MP 14%, 필드 전투 중 기사·요정·암살자 `1.4/s`·법사 `3.2/s`, 필드 비전투 `×1.5`. 최소 보존 MP 기본 `20%` — 시전 후 MP가 기준선 미만이 되는 공격 스킬은 자동 발동을 억제하고 평타로 폴백합니다(생존기는 허용).
- **오토 우선순위**: ① 생존(회복 물약, `광역 치유` HP<60%, `반격 태세`·`그림자 회피` 교전 중 HP≤70%) → ② 마나 순환(`영혼 전환`: HP≥60%·최소 생존 HP 가드·주력기 MP 부족일 때만) → ③ 지속 버프(가속 물약·변신 주문서: 토글 ON·재고·만료 시에만) → ④ 주력 공격기(보존 MP 이상·쿨다운 완료) → 평타 폴백.
- **타겟 선정**: 교전 중인 적(반경 8) → 탐색 반경 14 내 최단거리 → 반경 밖/제외 대상 폴백(데드락 방지). 사망·안전지대·귀환 중에는 오토 교전을 중단합니다.
- **부하 보호**: 오토 스킬 의사결정은 `0.25초` 틱 게이트로 제한되어 프레임당 중복 시전·RPC·브로드캐스트가 발생하지 않습니다.

### Stage 12 UX 연동 (`P12-2` 완료)

- **설정 상태 모듈 분리**: `src/core/autoSettingsStore.js`(상태·직렬화·검증, DOM 비의존)와 `src/ui/autoPolicyPanel.js`(마크업·바인딩, flex/rem 기반 `.auto-policy-panel` 컨테이너)로 분리해 이후 가로·세로 적응형 레이아웃과 전용 스킬창에서 재사용할 수 있습니다.
- **오토 세부 설정 기본값**: HP 물약 임계 `70%`(20~90), 귀환 임계 `25%`(0~50), 최소 보존 MP `20%`(0~60), 공격 스킬 자동 `ON`, 생존·회복 스킬 자동 `ON`, 가속 물약 자동 `OFF`, 변신 주문서 자동 `OFF`, 줍기 `ON`.
- **영속화**: 키 `valtra.autoSettings.v1`(버전 `v:1`)로 로컬 스토리지에 저장하고 세션 시작 시 복원합니다. 손상 JSON·버전 불일치·범위 이탈·타입 오류 값은 해당 필드 또는 전체를 기본값으로 폴백합니다.
- **OLED 절전 사냥**: 절전 중에도 `stepTick`의 오토 사냥·MP 회복·물약/버프 갱신은 계속 동작하고 월드·미니맵 캔버스 드로우만 생략합니다. 절전 화면은 HP/MP 비율, AUTO 상태, `저체력`·`물약 부족` 경고, 해제 안내만 `500ms` 주기로 텍스트 갱신합니다.

### 20인 무료 티어 DB 부하 완화 패치 (`P12-3` / `0014_db_load_relief.sql` 완료)

- **클라이언트 폴링 절감 (`src/core/pollPolicy.js`, `src/core/saveGate.js`, `src/core/expBatcher.js`)**:
  - 자동저장 dirty 게이트: 좌표·HP/MP·버프 잔여시간 등 휘발성 값만 바뀐 무변경 주기에는 `api_save_progress`를 생략하고, 기본 주기를 `30초 ± 20%` 결정론 지터로 분산했습니다.
  - 소셜 5종 개별 폴링(`10초 × 5건 = 30건/분`)을 `api_social_snapshot` **1회 통합 조회**(`45초`, 백그라운드·절전 중 `120초`, 소셜 모달 활성 시 `6초`)로 교체하고, 90초 정원 슬롯은 초경량 `api_session_heartbeat`(`25초`, 20초 이내 중복 쓰기 생략)로 유지합니다.
  - 공지·정원 안전망 폴링을 `60초`(백그라운드·절전 중 `180초`)로 완화해 포그라운드 분당 RPC를 `45건/분 -> 약 7.73건/분`(`-82.8%`)으로 절감했습니다.
  - 파티 경험치 분배(`api_party_distribute_exp`)를 킬 단위 호출 대신 `20초` 창(최대 `8킬` / `60,000 EXP`) 배치 합산 전송으로 전환했습니다.
- **0014 SQL (`supabase/migrations/0014_db_load_relief.sql`)**:
  - 미커버 외래키 6종(`guilds`, `party_members`, `trade_items` 2종, `trades` 2종) 및 만료·보관 범위 인덱스 3종(`sessions.expires_at`, `audit_log.created_at` 2종)을 `IF NOT EXISTS`로 추가하고 대상 테이블 `ANALYZE`를 반영했습니다.
  - `characters` 등 유저 성장·아이템 데이터는 절대 삭제하지 않으며, 만료·장기 유휴 `sessions`와 보관 주기를 넘긴 `audit_log`만 비공개 정리 함수(`maint_purge_stale_game_data`, advisory lock 보호)로 배치 정리합니다.

### Stage 12 최종 통합 검증 및 본체 프레임워크 로드맵 완료 (`P12-3` 마감)

- **4클래스 장기 오토 안정성 (`tests/unit/stage12-final-p12-3.test.js`)**: 철갑기사·숲의 엘프·흑마법사·그림자 암살자 전 클래스가 전체 오토 정책(최소 보존 MP 20%, 물약·생존기 우선, 가속·변신 자동 갱신) 및 OLED 절전 모드를 켠 상태로 연속 교전할 때 마나 고갈 멈춤 `0건`, 시전 실패 무한 재시도 `0건`, 모션(`idle/walk/attack/cast`) 중첩·고착 `0건`을 고정했습니다.
- **엣지 케이스 및 가드 보강 (`src/game/combat.js`, `src/game/entities.js`)**: 오토 사냥 중 사망·자동/수동 안전지대 귀환(`return_scroll`)·포탈 이동 시 타겟·지연 시전 타이머·모션 상태를 즉시 초기화하고, `autoSurvivalSkill` 개별 OFF 및 행동 불능(스턴) 구간에서의 불필요한 자동 시전 재시도를 차단했습니다.
- **자동저장 `dirty` 게이트 · 20인 혼합 부하 · 밸런스 정합성**: 단순 틱·쿨다운·HP/MP 재생 구간에서는 저장 RPC가 생략되고 의미 있는 진행도 변경 시에만 지터 주기로 저장됨을 검증했으며, `sim-balance.mjs --check`(4/4 PASS) 및 `sim-load-20p.mjs --check`(정원 20인 `ROOM_FULL`, 12타일 컬링, 누수 `0건`) 전수 통과를 확인했습니다.
- **본체 로드맵 완료 상태**: **Stage 1 ~ Stage 12 (본체 프레임워크 전 단계) 최종 완료**.

---

## Phase 1 — 적응형 뷰포트·카메라 시야 확장 및 3모드 가로·세로 UI 마감 (`P-Layout-1 ~ P-Layout-2` 완료)

- **`P-Layout-1` 적응형 뷰포트·카메라·가독성 기반 (`src/game/viewportCamera.js`, `src/game/renderer.js`, `src/game/input.js`)**:
  - `ResizeObserver` + `window.resize` + `orientationchange` + `visualViewport(resize/scroll)`을 단일 리사이즈 파이프라인(`bindUnifiedViewportResize`)으로 통합하고 `devicePixelRatio` 상한을 최대 `2`로 클램프했습니다.
  - 뷰포트 짧은 축(`min(width, height)`) 기준으로 기본 월드 스케일을 산출해 세로·정방형·가로 모두 넓은 사냥터 시야(`넓은 시야(기본)` / `표준 시야` 전환 가능)를 확보하고, 12타일 AOI 및 확장 코너 여유 마진(`>= 1.25`타일)을 정합해 화면 안쪽 엔티티 팝인(pop-in)을 차단했습니다.
  - 화면 픽셀 기준 최소 가독성 하한선(이름표 `>= 11 CSS px` + 반투명 다크 필 배경, HP 바 `>= 32×4 CSS px`, 데미지 플로터 `>= 13/18 CSS px`, 타겟 링 `>= 18 CSS px`)과 정수 픽셀 스냅, 밀집 엔티티 HUD 수직 스태거 분산을 적용했습니다.
- **`P-Layout-2` 3모드 적응형 컴팩트 HUD 및 저높이 가로 2단 공통 모달 (`src/ui/layoutMode.js`, `src/ui/style.css`, `src/ui/uiController.js`, `src/ui/chatPanel.js`)**:
  - 뷰포트 비율 기반으로 `portrait`(aspect `< 0.85`), `square`(`0.85..1.22`), `landscape`(`> 1.22`) 3모드와 저높이(`<= 500px`) 상태를 결정론적으로 산출해 루트 속성(`data-layout-mode`, `data-low-height`, `data-modal-layout`)을 리로드 없이 즉시 동기화합니다.
  - `env(safe-area-inset-top/right/bottom/left)` 4방위 안전영역, 빈 HUD 래퍼 `pointer-events: none` 터치 투과, 주요 조작 버튼 최소 `44px × 44px` 터치 영역을 적용했습니다.
  - 공통 모달 `max-height: 86dvh` + 고정 헤더/닫기 + 재사용 가능한 2단 가로 분할 규격(`.modal-split-layout` / `.modal-split-left` / `.modal-split-right`)을 인벤토리·상점·오토 설정 모달에 적용했으며, 저높이 가로 회전 시에도 OLED 블랙 절전 오버레이(2단 컴팩트 카드 전환)·Wake Lock·오토 사냥 상태가 끊김 없이 보존됩니다.
- **회귀 테스트**: `tests/unit/adaptive-viewport-p-layout-1.test.js`, `tests/unit/adaptive-layout-ui-p-layout-2.test.js`.


---

## Phase 2 — 상점 대량 구매 개편 (`P-Shop` 완료)

- **서버 권위 대량 구매 RPC (`supabase/migrations/0015_shop_bulk_purchase.sql`, `src/net/storage.js`)**:
  - 기존 1회 `10개` 단위 제한을 해제하고 `api_shop_buy(p_token, p_item_id, p_qty)` RPC를 신설했습니다(`SECURITY DEFINER`, `SET search_path = public, extensions`, `characters`→`character_items` `FOR UPDATE` 행 잠금, `bigint` 단가 × 수량 오버플로우 방지).
  - 중첩 가능 소모품(9종)은 단일 트랜잭션으로 `1~999개`(스택 상한 `9,999`, `bag_slot 0..49`)까지 일괄 구매하며, 비중첩 장비(18종)는 인벤토리 슬롯 폭주 방지를 위해 1회 `1개` 고정(`bag_slot 50..99`)으로 제한합니다.
  - 서버 권위 단가표(`data/items.json` `SHOP_CATALOG` 1:1 정합)로 비상점 아이템·단가 위변조를 차단하며, 클라이언트는 구매 직전 미저장 진행도를 먼저 플러시한 뒤 `api_shop_buy` 결과를 반영하고 권위 캐릭터 상태를 동기화합니다.
- **인게임 터치 숫자 키패드 · 3모드 적응형 모달 · 단축키 간섭 차단 (`src/core/shopPurchase.js`, `src/ui/uiController.js`, `src/ui/style.css`, `src/game/input.js`)**:
  - 브라우저 `<input>`에 의존하지 않는 전용 터치 숫자 키패드(`0~9`, `⌫`, `C`→`1`, `+10`, `+50`, `+100`, `최대(MAX)`)를 구현해 모바일/폴더블에서 OS 가상 키보드 팝업으로 캔버스가 밀리는 현상을 원천 차단했습니다.
  - `MAX` 및 실시간 클램프는 `min(999, floor(보유 크로니아 / 단가), 인벤토리 잔여 수용 가능 수량)`으로 결정론 산출되며, 총 구매 가격·구매 후 예상 잔여 크로니아·구매 불가 사유를 실시간 표시합니다. 비중첩 장비 선택 시 키패드를 비활성화하고 수량을 `1`로 고정합니다.
  - `landscape`(360~480px 저높이 포함) 및 `square` 모드에서는 2단 가로 분할 모달(`max-height: 86dvh`, 좌측 상품 목록 / 우측 요약·키패드·구매 버튼)로, `portrait` 모드에서는 상단 스크롤 목록 + 하단 엄지 조작 키패드로 배치했습니다.
  - 상점 모달 활성 중 PC 물리 키보드(`0~9`, `Backspace`, `Delete`/`C`, `Enter`, `Escape`)를 전용 처리하고 인게임 전투·스킬·물약 퀵슬롯 단축키 전파를 차단합니다.
- **회귀·백엔드 검증**: `tests/unit/shop-bulk-purchase-p-shop.test.js`, `scripts/verify-backend.mjs` (`V14_SHOP_BULK_PURCHASE`).

---

## Phase 3 — 비대칭 고유 스킬트리 확장 및 전용 스킬창(마법서) UI 마감 (`P-Skill-1 ~ P-Skill-2` 완료)

- **`P-Skill-1` 4클래스 비대칭 고유 스킬트리(`2 / 4 / 2 / 6`, 총 14종) · 법사 단일 평타 복귀 · 스마트 오토 연동 (`data/classes.json`, `src/core/combatContract.js`, `src/core/autoPolicy.js`, `src/game/combat.js`, `src/ai/monsterAI.js`, `scripts/sim-balance.mjs`)**:
  - 기존 10단계 8종 스킬 ID(`shock_stun`, `counter_stance`, `triple_arrow`, `soul_convert`, `shadow_strike`, `shadow_evasion`, `meteor_strike`, `mass_heal`)의 하위 호환을 유지한 채 신규 6종(`질풍의 활(gale_bow)`, `속박 화살(bind_arrow)`, `마력 탄환(mana_bolt)`, `생명 치유(single_heal)`, `마력 보호막(mana_shield)`, `마력 흡수(mana_drain)`)과 Lv.1~40 기준 단계별 해금 레벨(`unlockLevel`) 메타데이터·분리 판정 함수(`getSkillUnlockLevel`, `isSkillUnlocked`, `evaluateSkillUnlock`)를 추가했습니다.
  - 법사 기본 공격을 MP 0 단일 대상 마법 투사체로 복귀시키고, `마력 탄환(mana_bolt)`의 `평타 대체(basicReplaceEnabled)` 토글이 켜져 있을 때 기본 공격 주기(`attackInterval`)를 1회 소비해 치환(이중 타격·공속 우회 차단)하며, 현재 MP가 최소 보존 MP(기본 20%) 이하이거나 시전 후 보존선 미만일 때 토글을 끄지 않아도 즉시 MP 0 단일 평타로 자동 폴백되도록 고정했습니다.
  - 스마트 오토 의사결정 엔진(`decideAutoActions`)이 스킬별 개별 `autoEnabled`(`skillAuto`) 및 `basicReplaceEnabled`를 읽도록 확장하고, 중경상 `생명 치유` vs 위급/다수 부상 `광역 치유` 분기, 미적용 자가 버프(`질풍의 활`/`마력 보호막`) 선제 갱신, `마력 흡수`/`영혼 전환` 마나 순환, `속박 화살` 거리 유지 견제 우선순위를 연결했습니다.
- **`P-Skill-2` 메인 HUD 컴팩트 3칸 스킬 퀵슬롯 분리 · 3모드 적응형 전용 스킬창 · 무부하 로컬 저장 (`src/core/skillBook.js`, `src/ui/skillBookPanel.js`, `src/ui/uiController.js`, `src/ui/style.css`, `src/game/input.js`, `index.html`)**:
  - 메인 전투 HUD의 액티브 스킬 퀵슬롯을 **3칸 고정(`8` / `Q·9` / `0`)** 구조로 유지해 사냥터 시야 가림을 차단하고, 법사 `마력 탄환`은 좌상단 기본 공격 상태 배지(`마력탄 MP5` / `MP폴백→평타` / `평타 MP0`)로 활성·폴백 상태를 즉시 확인할 수 있게 분리했습니다.
  - 메인 HUD `스킬` 버튼 및 PC 단축키 `K`로 여닫는 전용 스킬창(마법서) 모달을 구현하고 `shouldBlockInGameHotkey` 통합 가드(`skillBookOpen`, `activeModalType: 'skills'`)로 모달 활성 중 인게임 전투·이동·물약·스킬 단축키 오발동을 차단했습니다.
  - `landscape`(360~480px 저높이 포함) 및 `square` 모드에서는 2단 가로 분할(`max-height: 86dvh`, 좌측 전체 스킬 목록 스크롤 / 우측 상세 수치·3칸 퀵슬롯 배정·오토 ON/OFF·평타 대체 ON/OFF)을, `portrait` 모드에서는 상단 컴팩트 스크롤 목록 + 하단 한 손 엄지 조작 패널을 적용했습니다.
  - 퀵슬롯 배정·오토·평타 대체 설정 변경 시 서버 DB RPC를 호출하지 않고 버전 키가 포함된 캐릭터·클래스별 로컬 저장소(`valtra.skillBook.v1.<scope>.<classId>`)에 즉시 보관·손상 폴백하여 `0014` 폴링 절감 계약을 유지했습니다.
- **회귀·검증**: `tests/unit/asymmetric-skills-p-skill-1.test.js`, `tests/unit/skill-book-p-skill-2.test.js`, `scripts/sim-balance.mjs --check`, `scripts/sim-load-20p.mjs --check`, `scripts/verify-backend.mjs` (14/14 PASS).

---

## Phase 4 — 오픈필드 공유 몬스터 시스템 (`P-OpenField-1 ~ P-OpenField-3` 완료)

### 1. 아키텍처 요약 (무 DB 스키마 · Realtime Broadcast 메모리 동기화)
- **채널 수 불변 계약**: DB 마이그레이션이나 추가 테이블 없이 기존 맵 단위 격리 채널(`room:<code>:map:<mapId>:combat`, 클라당 총 6채널 = 전역 2 + 맵 4)에 오픈필드 메시지(`monster_snapshot`, `monster_sync_req`, `monster_host_state`, `mob_hit`, `mob_hit_batch`, `mob_kill`, `single_heal`, `mass_heal`)를 다중화해 무료 티어 채널·연결 한도를 보존합니다.
- **결정론적 맵 호스트(Host) 선출 및 활성 탭 우선 자동 승계 (`src/net/openFieldHost.js`)**:
  - 선출 우선순위: `정상 응답 생존` → `활성 탭(visibilityState === 'visible' && !powerSave)` → `맵 진입 시각(joinedAt 오름차순)` → `characterId 사전순`.
  - 현재 호스트가 백그라운드 탭 전환·OLED 절전 진입·포탈 이탈하거나 하트비트 임계시간(`1.8~2.0초`) 초과 지연 시 차순위 활성 클라이언트가 `epoch + 1`로 즉시 승계하며, 직전 수신된 공유 스냅샷(몬스터 남은 HP·좌표·어그로 타겟·선공자·보스 게이지·리스폰 타이머)을 그대로 이어받아 보스 체력 초기화나 위치 튐을 방지합니다.
  - 맵 내 접속자 전원이 백그라운드/OLED 절전 상태일 때만 최우선 생존 클라이언트가 완화된 저주기(`1000ms` / 1Hz)로 루프를 유지해 오토 사냥이 중단되지 않습니다.
- **경량 숫자 배열 튜플 · 델타 · AOI 외곽 비교전 컬링 (`src/net/monsterSnapshot.js`)**:
  - 몬스터 상태를 11원소 숫자 튜플 `[slotId, monsterCode, x100, y100, hp, maxHp, targetIdx, stateFlags, homeX100, homeY100, firstAttackerIdx]`와 리스폰 튜플 `[slotId, remainMs, zoneIdx]`로 직렬화합니다.
  - 델타(`k=1`) 인코딩 시 변화 없는 정지 슬롯뿐 아니라 **활성 플레이어 전원 기준 12타일 AOI 바깥의 비교전(`idle`/`patrol`, 풀HP, 비보스) 몬스터**를 델타 패킷에서 제외(수신측 기준선 유지 후 12타일 진입·교전 시 즉시 재전송 및 저주기 풀 키프레임 보정)해 페이로드를 최소화합니다.
- **공통 몬스터 전투 · 어그로 · 스틸 방지 · 인원 비례 리스폰 (`src/net/openFieldCombat.js`, `src/core/autoPolicy.js`, `src/game/combat.js`, `src/game/entities.js`)**:
  - 전투 중 타격마다 DB RPC를 호출하지 않으며, 비호스트 타격은 `createMobHitBatcher`가 `mob_hit_batch`로 병합 전송하고 호스트가 선공자(`firstAttackerId`)·누적 위협(Threat)·기사 전열 스턴 도발(이탈/사망 시 차순위 자동 승계)·공통 HP·단일 처치 정산(`createKillSettlementGuard`, `mob_kill`)을 권위 있게 처리합니다. 처치 후 파티 경험치·저장은 기존 `0014` 배치/dirty 주기를 따릅니다.
  - 스마트 오토 타겟 선정(`selectAutoTarget`)은 같은 파티원이 교전 중인 몬스터의 협공을 허용하되, **비파티 타 유저가 이미 선공해 교전 중인 일반 몬스터**는 최후순위로 밀어(보스 및 나를 공격 중인 몹 제외) 20인 오토 사냥 시 자리 분쟁과 스틸을 완화합니다.
  - 일반 몬스터 리스폰 대기시간은 동일 맵 활성 접속자 수(1~20인)에 비례해 단계적으로 단축(`1.00×` → 최대 `0.375×`, 하한 `1.6초`)되며, 보스 몬스터 고유 주기는 기존 밸런스 규칙을 유지합니다.
  - 비호스트 몬스터 좌표는 밀집도별 적응형 보간(`0.26s` / `0.46s` / `0.76s`)으로 선형 보간되며, 20인 보스 점사 시 내 데미지와 핵심 상태 텍스트(`기절!`, `속박!`)만 강조하고 원격 유저 평타 플로팅 숫자는 생략해 모바일 프레임을 보호합니다.

### 2. 접속 인원별 적응형 쓰로틀 프로파일 (`src/net/netConfig.js`)
| 밀집 구간 | 동시 접속자 수 | 호스트 델타 주기 | 비호스트 타격 배치 주기 | 선행 즉시 송신(리딩 엣지) | 팔로워 보간 시간 | 호스트 타임아웃 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| 저밀집 (`low`) | 1 ~ 6인 | `250ms` | `280ms` | 활성 (첫 타격 0ms) | `0.26s` | `1800ms` |
| 중밀집 (`medium`) | 7 ~ 14인 | `450ms` | `500ms` | 비활성 (윈도우 병합, 막타 예측 즉시) | `0.46s` | `1800ms` |
| 고밀집 (`high`) | 15 ~ 20인 | `750ms` | `800ms` | 비활성 (윈도우 병합, 막타 예측 즉시) | `0.76s` | `2000ms` |

### 3. 운영 가이드: 맵별 `shared` / `local` 몬스터 동기화 모드 전환
- **맵별 설정 스키마 (`data/maps.json`, `src/world/mapGen.js`)**:
  - 8개 맵(정규 6개 + 별칭 2개)은 `monsterSyncMode: 'shared' | 'local'` 속성을 보유하며, 모든 전투 사냥터/던전 기본값은 `'shared'`입니다.
  - 안전지대(`isSafeZone: true`, 예: `whisper_isle`/`village`)는 `resolveEffectiveMonsterSyncMode`가 항상 `'safe'`로 고정해 비전투 보호 규칙을 유지합니다.
- **배포/설정 기반 전환 (권장)**:
  - 특정 사냥터(예: `scale_valley`)만 개인 스폰으로 전환하려면 `data/maps.json`의 해당 맵 항목에서 `"monsterSyncMode": "local"`로 변경 후 `node scripts/validate-content.mjs` 및 `npm run build`로 재배포합니다.
- **런타임 즉시 폴백 (긴급 운영 대응)**:
  - 클라이언트 런타임에서 `GameData.MAPS[mapId].monsterSyncMode = 'local'`로 전환되면 다음 `evaluateOpenFieldElectionNow` 틱에서 `syncMapMode`가 변경을 감지해 공유 호스트 역할을 즉시 해제하고 해당 맵의 개인 스폰(`initForestMonsters`)으로 무중단 폴백합니다.

### 4. 단일 맵 20인 오픈필드 부하 시뮬레이션 기준 (`node scripts/sim-load-20p.mjs --check`)
- **시나리오**: `ash_forest` 단일 맵 20인 동시 사냥(보스 1 + 사냥 구역 12 + AOI 외곽 배회 6) + 교전 중 호스트 포탈 이탈(`t=4.0s`) 및 백그라운드 전환(`t=7.0s`) 2연속 자동 승계 + 맵 이동 반복 후 정리.
- **검증 지표 (seed `20260920`)**:
  - 초당 오픈필드 총 팬아웃(`TX + RX`): `365.5 msg/s` (상한 `<= 400 msg/s`), 호스트 스냅샷 팬아웃 `27.1 msg/s` (상한 `<= 40 msg/s`).
  - 초당 오픈필드 RX: 무최적화 `728.18 msg/s` → 최적화 `346.5 msg/s` (**절감률 `-52.42%`**, 원시 타격 `335회` → 배치 `158패킷`, AOI 외곽 비교전 몹 델타 `72튜플` 제외).
  - 교전 중 호스트 2회 자동 승계(`of_p01 -> of_p02 -> of_p03`) 시 보스 HP 무손실 보존(`16081->16081`, `14453->14453`), 몬스터 유실 `0건`, 중복 처치 `0건`, 맵 이동 반복 후 고스트 몬스터·고스트 구독·종료 누수 `0건`.
- **회귀 테스트**: `tests/unit/open-field-host-p4-1.test.js`, `tests/unit/open-field-combat-p4-2.test.js`, `tests/unit/open-field-throttle-p4-3.test.js`, `tests/unit/load-sim-20p.test.js`.

---

## Phase G1 — 강화 3구간(`안전 / 도박 / 질주 +10~+30`) 개편 및 촉매 기대 비용 비교 (`P-G1-1 ~ P-G1-2` 완료)

### 1. 강화 3구간 구조 · UI 피드백 · 서버 `+30` 계약
- **정적 데이터화 및 상한 확장 (`data/items.json`, `src/core/rules.js`, `supabase/migrations/0016_enhance_cap_30.sql`)**:
  - `data/items.json` 루트 `enhanceRules`로 3구간 확률표·성장치·촉매 옵션을 분리하고(`items` 47개 레지스트리 불변), 강화 가능 장비 36종 전수의 `maxEnhance`를 `30`으로 상향했습니다.
  - 서버 DB 4개 보관 테이블(`character_items`, `trade_items`, `mail_items`, `guild_warehouse_items`) `CHECK` 제약과 `api_save_progress` / `calc_character_combat_stats` 상한을 `+30`으로 확장해 실서버에 반영했습니다.
- **3구간 결정론적 판정 및 UI 상태 표기 (`src/ui/enhanceView.js`, `src/ui/uiController.js`, `src/ui/style.css`)**:
  - **안전 구간 (`safe`)**: 무기 `+1 ~ +6`, 방어구 `+1 ~ +4` — 성공률 `100%`, UI 배지 `안전 강화 (실패 없음)`.
  - **도박 구간 (`gamble`)**: 무기 `+7 ~ +9` (`48% / 35% / 24%`), 방어구 `+5 ~ +9` (`68% / 59% / 50% / 44% / 38%`) — 실패 시 장비 증발, UI 배지 `도박 구간 (실패 시 장비 증발)` 경고 강조.
  - **질주 구간 (`sprint`)**: 무기·방어구 공통 `+10 ~ +30` (`22% → 1.0%`) — 실패 시 장비 파괴·단계 하락 없음(주문서와 수수료만 소모), UI 배지 `질주 구간 (실패 시 장비·강화 유지, 주문서만 소모)`.
  - **상한 및 성장치 안내**: 강화 대상 선택 시 데이터 테이블 기반 실제 성공 확률(`%`)과 성공 시 공격력/방어력·HP·전투력 상승치를 표시하며, `+30` 도달 장비는 `최대 강화 도달(+30)` 배지와 함께 강화 버튼을 비활성화합니다.
- **귀속 촉매 옵션 (`requireCatalystFrom: 7`)**:
  - 차주 수급 던전 도입 시 선택할 수 있도록 `+7` 이상 시도 시 귀속 촉매 1개 병행 소모 옵션을 순수 규칙 및 `performEnchant`에 지원하되, 런타임 기본값은 `enabled: false`로 고정해 현재는 주문서만으로 `+30`까지 강화 가능합니다.

### 2. [안 A: 무촉매] vs [안 B: +7 귀속 촉매] 기대 비용 및 파밍 시간 비교표
- 산출 기준: `calcExpectedEnchantCost()` (`src/core/rules.js`) 및 `buildEnhanceCatalystComparisonReport()` (`scripts/sim-balance.mjs`), `+0` 출발 마르코프 기대값(도박 구간 증발 시 `+0` 재강화 포함, 질주 구간 실패 시 단계 유지).
- **[안 A: 촉매 없음 (주문서 단독 소모 — 현재 기본값)]** vs **[안 B: +7 이상 시도 시 던전 전용 귀속 촉매 1개 동시 소모]**

#### 무기 (`+1~+6` 안전 / `+7~+9` 도박 / `+10~+30` 질주)
| 목표 단계 | 기대 주문서 소모량 (안 A / 안 B 공통) | 기대 장비 증발 개수 (안 A / 안 B 공통) | 기대 귀속 촉매 — 안 A (무촉매) | 기대 귀속 촉매 — 안 B (`+7+` 촉매) | 예상 파밍 시간 (현재 필드 `11장/시`) | 예상 파밍 시간 (차주 던전 `30장/시`) | 비고 (안 B 촉매 `30개/시` 기준) |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`+9`** | `189.68장` | `23.80개` | `0개` | `40.87개` | `17.24시간` | `6.32시간` | 촉매 `1.36시간` |
| **`+15`** | `229.45장` | `23.80개` | `0개` | `80.64개` | `20.86시간` | `7.65시간` | 촉매 `2.69시간` |
| **`+20`** | `308.95장` | `23.80개` | `0개` | `160.14개` | `28.09시간` | `10.30시간` | 촉매 `5.34시간` |
| **`+30`** | `882.25장` | `23.80개` | `0개` | `733.44개` | `80.20시간` | `29.41시간` | 촉매 `24.45시간` |

#### 방어구 (`+1~+4` 안전 / `+5~+9` 도박 / `+10~+30` 질주)
| 목표 단계 | 기대 주문서 소모량 (안 A / 안 B 공통) | 기대 장비 증발 개수 (안 A / 안 B 공통) | 기대 귀속 촉매 — 안 A (무촉매) | 기대 귀속 촉매 — 안 B (`+7+` 촉매) | 예상 파밍 시간 (현재 필드 `11장/시`) | 예상 파밍 시간 (차주 던전 `30장/시`) | 비고 (안 B 촉매 `30개/시` 기준) |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`+9`** | `189.92장` | `28.81개` | `0개` | `20.57개` | `17.27시간` | `6.33시간` | 촉매 `0.69시간` |
| **`+15`** | `229.69장` | `28.81개` | `0개` | `60.34개` | `20.88시간` | `7.66시간` | 촉매 `2.01시간` |
| **`+20`** | `309.19장` | `28.81개` | `0개` | `139.84개` | `28.11시간` | `10.31시간` | 촉매 `4.66시간` |
| **`+30`** | `882.49장` | `28.81개` | `0개` | `713.14개` | `80.23시간` | `29.42시간` | 촉매 `23.77시간` |

- **의사결정 요약**:
  - **안 A (무촉매)**: 현재 필드(`11장/시`) 기준 무기 1자루 `+20` 약 `28.1시간`, `+30` 약 `80.2시간`이 소요되며, 차주 수급 던전(`30장/시`) 개방 시 `+20` 약 `10.3시간`, `+30` 약 `29.4시간`으로 약 `2.73배` 단축됩니다.
  - **안 B (`+7` 이상 던전 귀속 촉매 1개 병행)**: 주문서·증발 기대치는 동일하되 무기 `+30` 기준 `733.44개`(방어구 `713.14개`)의 귀속 촉매가 추가 필요하므로, 필드 골드 사재기만으로 `+30`을 우회하는 것을 차단하고 던전 플레이 동기를 자연스럽게 고정할 수 있습니다(촉매 `30개/시` 병행 드롭 시 주문서 파밍 `29.4시간` 이내에 촉매 `24.5시간`이 함께 충족).
- **회귀 테스트**: `tests/unit/enhance-3tier-g1-1.test.js`, `tests/unit/enhance-ui-g1-2.test.js`, `tests/unit/rules.test.js`, `tests/unit/sql-settings.test.js`.
