# 발트라 연대기 — SQL 마이그레이션 설정 표준 (P73-1)

본 문서는 공유 Supabase 프로젝트(`GOWON`) 위에서 운영되는 **발트라 연대기**의 현행 마이그레이션(`0001_schema_v2.sql` ~ `0015_shop_bulk_purchase.sql`, 총 15개)과 향후 추가될 `0016+` 마이그레이션이 반드시 준수해야 할 **타 앱 테이블 8종 불가침**, **멱등(Idempotent) DDL 8대 규칙**, **`SECURITY DEFINER` 함수 `search_path` 고정**, **권위·저장·전설 쿨다운·20인 정원 불변 계약**, **사전 `pg_dump` 의무 기록 절차**를 고정한다.

모든 규칙은 `scripts/verify-sql-settings.mjs` 정적 감사 및 2회 연속 카탈로그 실행 시뮬레이터로 자동 강제된다.

---

## 1. 공유 Supabase(`GOWON`) 타 앱 보호 테이블 8종 불가침 및 머리말 표준

### 1-1. 타 앱 보호 테이블 8종 (절대 침범 금지)

공유 프로젝트 `GOWON`의 `public` 스키마에는 타 서비스가 운영 중인 아래 **8개 보호 테이블**이 공존한다. 발트라 연대기의 모든 마이그레이션·함수 본문·`DO $$` 블록·운영 스크립트는 아래 8개 테이블에 대해 `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `ALTER TABLE`, `DROP TABLE`, `TRUNCATE`, `REVOKE`, `GRANT`, `CREATE/DROP POLICY`, `CREATE/DROP TRIGGER`를 **단 1건도 실행해서는 안 된다**.

1. `public.gowon_accounts`
2. `public.gowon_rankings`
3. `public.gowon_lounge_chats`
4. `public.gowon_monthly_entries`
5. `public.gowon_monthly_claims`
6. `public.gowon_attendance_claims`
7. `public.user_coupons`
8. `public.eosa_players`

### 1-2. 발트라 연대기 전용 스키마 경계 (`16` 코어 테이블 + `3` 보조 테이블 / `44` 공개 RPC)

- **코어 v2 정규화 테이블 (16종, `0001_schema_v2.sql`)**:
  `accounts`, `characters`, `character_items`, `sessions`, `chat_logs`, `notices`, `guilds`, `guild_members`, `parties`, `party_members`, `trades`, `trade_items`, `mails`, `mail_items`, `alignments`, `audit_log`
- **확장·보조 물리 테이블 (3종, `0004`·`0006`·`0007`)**:
  `legacy_key_map`(식별자 매핑), `legendary_drop_claims`(전설 드롭 쿨다운 이력), `guild_warehouse_items`(결의단 공용 창고 슬롯)
  *(물리 백업 `ops/backup.md` 실행 시에는 총 19개 테이블을 `-t`로 개별 열거한다.)*
- **공개 `api_` RPC 함수 (44종, `0002`~`0015`)**:
  코어 6종(`api_health`, `api_room_summary`, `api_create_character`, `api_get_character`, `api_save_progress`, `api_ranking_top`), 인증·공지 3종(`api_auth_character`, `api_notice_post`, `api_notice_list`), 채팅 2종(`api_chat_post`, `api_chat_list`), 전설 쿨다운 2종(`api_get_legendary_cooldown`, `api_claim_legendary_drop`), 파티 6종(`api_party_*`), 거래 6종(`api_trade_*`), 우편 5종(`api_mail_*`), 결의단·공용 창고 8종(`api_guild_*`), 성향·PvP 3종(`api_alignment_get`, `api_alignment_recover`, `api_pvp_attack`), 20인 무료 티어 부하 완화 2종(`api_session_heartbeat`, `api_social_snapshot`), Phase 2 상점 대량 구매 1종(`api_shop_buy`).

### 1-3. 신규 마이그레이션(`0013+`) 상단 머리말 주석 표준 템플릿

`0006_economy_and_legendary_cap.sql`의 불가침 선언 원칙을 계승하여, 향후 작성하는 모든 `0013_*.sql` 이상의 마이그레이션 파일 최상단에는 반드시 아래 머리말 주석 블록을 그대로 기재해야 한다.

```sql
-- ============================================================================
-- 0013_<feature_slug>.sql
-- 발트라 연대기: <변경 요약>
-- - 재실행 가능한 100% 멱등(Idempotent) SQL (2회 연속 실행 시 오류 0건)
-- - 모든 SECURITY DEFINER 함수는 SET search_path = public, extensions 고정
-- - GOWON 공유 프로젝트 내 타 앱 보호 테이블(8종)은 절대 건드리지 않음:
--   gowon_accounts, gowon_rankings, gowon_lounge_chats, gowon_monthly_entries,
--   gowon_monthly_claims, gowon_attendance_claims, user_coupons, eosa_players
-- - 사전 백업 파일: valtra_full_<YYYYMMDD_HHMMSS>.sql / valtra_data_only_<YYYYMMDD_HHMMSS>.sql
-- ============================================================================
```

---

## 2. 멱등(Idempotent) DDL 8대 필수 규칙

모든 마이그레이션 파일은 동일한 데이터베이스에 **2회 연속 실행해도 충돌 오류(`pass1Errors = 0`, `pass2Errors = 0`)가 전혀 발생하지 않도록** 아래 8가지 멱등 패턴만 허용한다.

| 번호 | DDL 구분 | 금지 패턴 (비멱등) | 표준 허용 패턴 (멱등) |
| :---: | :--- | :--- | :--- |
| **1** | 확장 설치 | `CREATE EXTENSION pgcrypto;` | `CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;` |
| **2** | 테이블 생성 | `CREATE TABLE public.characters (...);` | `CREATE TABLE IF NOT EXISTS public.characters (...);` |
| **3** | 컬럼 추가 | `ALTER TABLE public.parties ADD COLUMN status text;` | `ALTER TABLE public.parties ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';` |
| **4** | 인덱스 생성 | `CREATE INDEX idx_name ON public.characters (...);` | `CREATE [UNIQUE] INDEX IF NOT EXISTS idx_name ON public.characters (...);` |
| **5** | 제약조건 추가·교체 | 단독 `ALTER TABLE ... ADD CONSTRAINT con_name ...;` | 동일 파일 내 선행 `ALTER TABLE public.<tbl> DROP CONSTRAINT IF EXISTS con_name;` 직후 `ADD CONSTRAINT con_name ...;` |
| **6** | 함수 및 뷰 정의 | `CREATE FUNCTION ...` / `CREATE VIEW ...` | `CREATE OR REPLACE FUNCTION ...` / `CREATE OR REPLACE VIEW ...` |
| **7** | RLS 정책 정의 | 단독 `CREATE POLICY pol_name ON public.<tbl> ...;` | 동일 파일 내 선행 `DROP POLICY IF EXISTS pol_name ON public.<tbl>;` 직후 `CREATE POLICY pol_name ON public.<tbl> ...;` |
| **8** | 트리거 및 복합 변환 | 단독 `CREATE TRIGGER trg_name ...;` 또는 무가드 `DO $$` | 선행 `DROP TRIGGER IF EXISTS trg_name ON public.<tbl>;` 직후 `CREATE TRIGGER ...;` / 복합 타입 변환은 `DO $$ BEGIN IF EXISTS (...) THEN ... END IF; END $$;` 가드 필수 |

---

## 3. `SECURITY DEFINER` 함수 `search_path` 고정 및 권한 규칙

### 3-1. `SET search_path` 강제 규칙
- 발트라 연대기는 모든 전용 테이블에 `REVOKE ALL` 및 `ENABLE ROW LEVEL SECURITY`(클라이언트 직접 쓰기 정책 0개)를 적용하므로, 클라이언트가 호출하는 공개 `public.api_*` RPC는 모두 `SECURITY DEFINER`로 동작한다.
- 스키마 하이재킹 차단과 `extensions` 스키마에 설치된 `pgcrypto`(`crypt`, `gen_salt`, `digest`, `gen_random_bytes`)의 안정적 해석을 위해, 모든 `SECURITY DEFINER` 함수는 본문(`AS $$`) 진입 전 선언 헤더에 반드시 아래 허용 목록 중 하나로 `search_path`를 고정해야 한다.
  - **권장 표준**: `SET search_path = public, extensions` (또는 `SET search_path = public, extensions, pg_temp`)
  - **명시적 스키마 수식(`extensions.digest(...)`) 사용 함수 허용**: `SET search_path = public` (또는 `SET search_path = public, pg_temp`)
  - **절대 금지**: `SET search_path` 생략, 빈 문자열(`SET search_path = ''`), 또는 허용 목록 외 임의 스키마 포함.

### 3-2. 최소 권한 `REVOKE` / `GRANT` 표준 패턴
- `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public` 같은 와일드카드 권한 부여는 공유 프로젝트 타 앱 비공개 함수를 노출하므로 절대 금지한다.
- 반드시 대상 함수의 정확한 인자 타입 시그니처를 명시하여 `PUBLIC`에서 회수한 뒤 `anon, authenticated`에만 부여한다.

```sql
CREATE OR REPLACE FUNCTION public.api_example_action(
  p_token text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  -- 세션 해시 검증 및 서버 권위 트랜잭션 처리
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.api_example_action(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.api_example_action(text) TO anon, authenticated;
```

- 내부 전용 보조·트리거·정리 함수(`migrate_legacy_keys()`, `trg_sync_alignments_score()`, `calc_level_exp_needed(integer)`, `get_alignment_tier(integer)`, `is_safe_zone_id(text)`, `calc_character_combat_stats(uuid)`, `maint_purge_stale_game_data(interval, interval, interval, interval, integer)`)는 외부 RPC 노출을 막기 위해 `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;` 상태를 유지한다.

---

## 4. 권위 분리 · 저장 화이트리스트 · 전설 10초 쿨다운 불변 계약

1. **권위 경계 및 실시간 위치 비저장 원칙 (R3·R4)**:
   - **서버 RPC 권위**: 캐릭터 생성·인증(PIN 해시 및 5회 오류 60초 잠금), 경제(크로니아 증감·창고), 성장·전투력 재계산, 4인 파티 경험치 분배, 1:1 거래 행 잠금 정산, 에스크로 우편, 결의단 직책(단주·간부·단원) 공용 창고, 성향치(0~1000) 및 PvP 사망 패널티, 전설 드롭 쿨다운 승인.
   - **클라이언트 권위**: 실시간 전투 판정·투사체·스킬 틱(기절 스턴은 철갑기사 전용 유지), 아이소메트릭 이동 보간, 일반 필드 드롭 연출.
   - **위치 DB 미저장**: 접속자의 실시간 이동 좌표는 Supabase Realtime(`6Hz` / 최소 변위 `2.0px`, 정지 시 `0패킷`)으로만 중계하며 매 이동 틱마다 DB 쓰기를 수행하지 않는다. DB 위치(`last_map`, `last_x`, `last_y`)는 명시적 진행도 저장 및 탭 종료(`pagehide` keepalive 플러시) 시에만 기록한다.
2. **진행도 저장 화이트리스트 및 상한 계약 (R7)**:
   - `api_save_progress` 코어 저장 화이트리스트 11키: `level`, `exp`, `cur`, `warehouse_cur`, `last_map`, `last_x`, `last_y`, `stat_points`, `alignment`, `items`, `client_prefs` (Stage 4 PvP 정합 보조 필드 `zone_id`, `hp`, `max_hp` 연동 포함; `power_score` 등 비인가 키는 무조건 `rejected` 배열로 거부 후 서버가 `level * 120 + 장착 강화합 * 45`로 재계산).
   - 초기 코어 저장 상한 기준선(`0002_rpc_core.sql`: 1회 저장당 `level +1`, `exp +14,400`, `cur +160,000`) 및 Stage 3 Lv.40 확장 경제 상한(`0006`·`0011`: 레벨 `1..40` 단조 비감소, 누적 `exp <= 50,000,000`, `enhance 0..15`, 아이템 최대 `150`행)을 임의로 해제하거나 약화하지 않는다.
   - 저장 실패 시 무증상 `localStorage` 자동 폴백은 금지하며 상단 경고 배너(`#saveAlertBanner`)로 즉시 알린다.
3. **전설 드롭 10초 슬라이딩 쿨다운 및 Stage 9 20인 정원·랭킹 20위 계약 (`0012`·`0013`)**:
   - `0012_legendary_cooldown_10s.sql`에 정의된 **`interval '10 seconds'` 슬라이딩 쿨다운 + `pg_advisory_xact_lock` 원자성 보장**을 유지한다.
   - `0013_capacity_20_and_ranking.sql`, `0014_db_load_relief.sql`, `0015_shop_bulk_purchase.sql`에 정의된 **월드 동시접속 정원 20인 상한(`last_seen_at >= now() - interval '90 seconds'`, 21번째 신규 진입 시 `ROOM_FULL`, 기존 활성 세션 재접속 허용)**, **랭킹 조회 `api_ranking_top` 기본·최대 20위 클램프(`1..20`)**, **25초 경량 하트비트(`api_session_heartbeat`) 및 소셜 5종 통합 조회(`api_social_snapshot`)**, **서버 권위 상점 대량 구매(`api_shop_buy`: 중첩 소모품 `1~999개`/스택 상한 `9999`, 비중첩 장비 `1개` 고정, `FOR UPDATE` 행 잠금)**, 그리고 `api_health()`의 `schema_version = '0015_shop_bulk_purchase'` (`max_players = 20`, `active_session_ttl_sec = 90`, `heartbeat_interval_sec = 25`, `shop_max_bulk_qty = 999`)를 현행 운영 표준으로 유지한다.
   - 기존 UTC 1일 1회 상한 복구 SQL이나 20인 비공개 서버 정책에서 폐기된 강제 시즌 초기화 SQL은 추가하지 않는다.

---

## 5. 사전 `pg_dump` 의무 기록 절차 (`ops/backup.md` 연계) 및 검증 게이트

### 5-1. 원격 마이그레이션 반영 전 필수 백업 규칙
공유 프로젝트(`GOWON`) 원격 DB에 신규 마이그레이션(`0013+`)이나 권한 복구 SQL을 실행하기 직전(15분 이내)에는 **예외 없이 `ops/backup.md` 2절의 열거형 `pg_dump`를 먼저 실행**해야 한다.

1. `ops/backup.md`의 `-t` 열거 명령으로 스키마+데이터 본(`valtra_full_<YYYYMMDD_HHMMSS>.sql`)과 데이터 전용 본(`valtra_data_only_<YYYYMMDD_HHMMSS>.sql`) 2종을 추출한다.
2. `sha256sum`으로 체크섬 파일을 생성하고 0바이트 여부를 확인한다.
3. **마이그레이션 PR 및 완료 검증 리포트에 실행한 백업 파일명, 파일 크기(bytes), SHA-256 해시를 의무적으로 기재**한다. 백업 기록이 없는 원격 DDL 실행은 금지한다.
4. `--psql-sandbox`로 실제 Postgres 엔진 대상 2회 실행 테스트를 수행할 때는 반드시 운영 `SUPABASE_URL`과 완전히 분리된 로컬·임시 샌드박스 `TEST_DATABASE_URL`만 사용한다(`scripts/verify-sql-settings.mjs`는 운영 호스트 감지 시 `exit code 2`로 즉시 차단함).

### 5-2. SQL·백엔드·Stage 9 변경 시 표준 검증 게이트 실행 순서

커밋 및 배포 전 반드시 아래 8단계 순서대로 실행해 모든 수치가 통과 기준을 만족하는지 확인한다.

```bash
# 1) SQL 설정 정적 감사 및 0001~0015 2회 연속 실행 시뮬레이션 게이트
node scripts/verify-sql-settings.mjs --check --json

# 2) 금지어 정적 게이트 (위반 0건)
npm run check:names

# 3) 콘텐츠 JSON 스키마·교차참조 게이트 (errors=0)
node scripts/validate-content.mjs

# 4) 전체 Vitest 단위 테스트 게이트 (sql-settings·Stage 9 통합 포함)
npx vitest run

# 5) 결정론적 성장·보스·크로니아 소각 밸런스 시뮬레이션 게이트 (4/4 PASS)
node scripts/sim-balance.mjs --check

# 6) Stage 9 20인 동시접속 부하 시뮬레이션 게이트 (정원·RX/렌더 절감·누수 0건)
node scripts/sim-load-20p.mjs --check

# 7) 원격 백엔드 보안·잠금·원자성·정원·상점 대량 구매 계약 검증 (V1~V14 14/14 PASS)
npm run verify:backend

# 8) 프로덕션 번들 빌드 게이트 (에러 0건, 총 번들 6MB 이하)
npm run build
```
