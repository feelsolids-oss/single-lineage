# 발트라 연대기 — 전용 테이블 열거형 백업 및 단계별 복구 절차서

> **공유 Supabase 프로젝트(`GOWON`) 절대 보호 경고**
> - 현재 백엔드 데이터베이스(`GOWON`)는 다른 애플리케이션 테이블들과 `public` 스키마를 공유하고 있습니다.
> - **절대 금지 행위**: 프로젝트 전체 덮어쓰기, 대시보드 전체 `Restore` 버튼 즉시 실행, `DROP SCHEMA public CASCADE`, 와일드카드 `TRUNCATE`, `REVOKE ALL ON ALL TABLES IN SCHEMA public`, 또는 `-t` 옵션 없이 추출한 전체 덤프의 `--clean` 복원을 **절대 금지**합니다.
> - 모든 백업과 복구는 반드시 아래에 명시된 **발트라 연대기 전용 19개 테이블만 `-t` 옵션으로 개별 열거**하여 수행해야 합니다.

---

## 1. 백업 대상 전용 테이블 및 소유 시퀀스 목록

`supabase/migrations/0001_schema_v2.sql` ~ `0012_legendary_cooldown_10s.sql`에 정의된 발트라 연대기 전용 테이블은 총 **19개**입니다.

| 복구 계층 | 테이블명 (`public.*`) | 기본키 / 소유 시퀀스 | 외래키(FK) 상위 참조 | 비고 |
| :---: | :--- | :--- | :--- | :--- |
| **Tier 1** | `legacy_key_map` | `(domain, old_key)` | 없음 | 식별자 치환 매핑 정적 기준표 (17행) |
| **Tier 1** | `accounts` | `id (uuid)` | 없음 | 익명 계정 루트 엔티티 |
| **Tier 2** | `characters` | `id (uuid)` | `accounts(id)` | 캐릭터 본체·크로니아(`cur`)·위치·전투력 |
| **Tier 3** | `alignments` | `character_id (uuid)` | `characters(id)` (`CASCADE`) | 성향치(0~1000)·PK/심판 통계 |
| **Tier 3** | `character_items` | `id (bigserial)` / `character_items_id_seq` | `characters(id)` (`CASCADE`) | 장착 장비·인벤토리(`0..99`)·개인 창고(`100..199`) |
| **Tier 3** | `sessions` | `token_hash (text)` | `characters(id)` (`CASCADE`) | SHA-256 세션 해시 및 만료 시각(`expires_at`) |
| **Tier 3** | `guilds` | `id (uuid)` | `characters(id)` (`SET NULL`) | 결의단 메타·단주 참조·공용 창고 크로니아 |
| **Tier 3** | `parties` | `id (uuid)` | `characters(id)` (`SET NULL`) | 4인 파티 메타 및 파티장 참조 |
| **Tier 3** | `trades` | `id (uuid)` | `characters(id)` (`CASCADE`) | 1:1 거래 세션 및 양측 확정 버전 |
| **Tier 3** | `mails` | `id (uuid)` | `characters(id)` (`CASCADE` / `SET NULL`) | 에스크로 우편 본문·첨부 크로니아·수령 시각 |
| **Tier 3** | `legendary_drop_claims` | `id (bigserial)` / `legendary_drop_claims_id_seq` | `accounts(id)` (`CASCADE`), `characters(id)` (`SET NULL`) | 전설 드롭 서버 권위 쿨다운 이력 |
| **Tier 4** | `guild_members` | `(guild_id, character_id)` | `guilds(id)`, `characters(id)` (`CASCADE`) | 결의단 소속 단원 및 직책(`leader`/`officer`/`member`) |
| **Tier 4** | `guild_warehouse_items` | `id (uuid)` | `guilds(id)` (`CASCADE`), `characters(id)` (`SET NULL`) | 결의단 공용 창고 보관 아이템 (`0010`에서 `uuid` 전환) |
| **Tier 4** | `party_members` | `(party_id, character_id)` | `parties(id)`, `characters(id)` (`CASCADE`) | 파티원 가입/초대 상태 |
| **Tier 4** | `trade_items` | `id (bigserial)` / `trade_items_id_seq` | `trades(id)`, `characters(id)`, `character_items(id)` | 거래 등록 아이템 슬롯 |
| **Tier 4** | `mail_items` | `id (bigserial)` / `mail_items_id_seq` | `mails(id)` (`CASCADE`), `character_items(id)` (`SET NULL`) | 에스크로 우편 첨부 아이템 |
| **Tier 4** | `notices` | `id (bigserial)` / `notices_id_seq` | `characters(id)` (`SET NULL`) | 서버 전광판 공지 로그 |
| **Tier 4** | `chat_logs` | `id (bigserial)` / `chat_logs_id_seq` | `characters(id)` (`SET NULL`) | 방/전체 실시간 채팅 영속 로그 |
| **Tier 4** | `audit_log` | `id (bigserial)` / `audit_log_id_seq` | 논리 참조(`actor_character_id`) | 주요 RPC 상태 변경 및 거부 키 감사 로그 |

> 참고: PostgreSQL `pg_dump`에서 `-t public.<table_name>`으로 테이블을 지정하면 해당 테이블의 `bigserial` 소유 시퀀스 7종(`character_items_id_seq`, `legendary_drop_claims_id_seq`, `trade_items_id_seq`, `mail_items_id_seq`, `notices_id_seq`, `chat_logs_id_seq`, `audit_log_id_seq`)이 함께 추출됩니다.

---

## 2. 열거형 `pg_dump` 백업 명령어

> 보안 원칙: 접속 문자열의 비밀번호나 비밀 키를 스크립트·문서·저장소에 평문으로 기록하지 마십시오. 실행 시 환경변수(`PGPASSWORD` 또는 `VALTRA_DB_URL`)로만 주입합니다.

### 2-1. 스키마 + 데이터 통합 본 (재해 복구·스테이징 검증용)

```bash
# 연결 대상: postgresql://<DB_USER>@<DB_HOST>:5432/postgres?sslmode=require
# 주의: --clean 옵션을 넣지 않아야 복원 실수 시에도 공유 테이블은 물론 기존 객체 파괴를 방지할 수 있음
pg_dump "$VALTRA_DB_URL" \
  --format=plain \
  --encoding=UTF8 \
  --no-owner \
  --no-privileges \
  -t public.legacy_key_map \
  -t public.accounts \
  -t public.characters \
  -t public.alignments \
  -t public.character_items \
  -t public.sessions \
  -t public.guilds \
  -t public.parties \
  -t public.trades \
  -t public.mails \
  -t public.legendary_drop_claims \
  -t public.guild_members \
  -t public.guild_warehouse_items \
  -t public.party_members \
  -t public.trade_items \
  -t public.mail_items \
  -t public.notices \
  -t public.chat_logs \
  -t public.audit_log \
  --file="valtra_full_$(date +%Y%m%d_%H%M%S).sql"
```

### 2-2. 데이터 전용 본 (동일 마이그레이션 버전 내 롤백·데이터 복원용)

외래키 의존 순서(Tier 1 → Tier 4)에 맞춰 `-t`를 배열하고 `--data-only --column-inserts`를 사용합니다.

```bash
pg_dump "$VALTRA_DB_URL" \
  --format=plain \
  --encoding=UTF8 \
  --data-only \
  --column-inserts \
  --no-owner \
  --no-privileges \
  -t public.legacy_key_map \
  -t public.accounts \
  -t public.characters \
  -t public.alignments \
  -t public.character_items \
  -t public.sessions \
  -t public.guilds \
  -t public.parties \
  -t public.trades \
  -t public.mails \
  -t public.legendary_drop_claims \
  -t public.guild_members \
  -t public.guild_warehouse_items \
  -t public.party_members \
  -t public.trade_items \
  -t public.mail_items \
  -t public.notices \
  -t public.chat_logs \
  -t public.audit_log \
  --file="valtra_data_only_$(date +%Y%m%d_%H%M%S).sql"
```

덤프 직후 반드시 파일 크기(0바이트 여부)와 SHA-256 해시를 함께 기록합니다.

```bash
sha256sum valtra_full_*.sql valtra_data_only_*.sql > valtra_backup.sha256
```

---

## 3. Supabase 대시보드 백업 확인 경로 및 수동 스냅샷 수칙

### 3-1. 대시보드 백업 상태 확인 경로
1. `Supabase Dashboard` 접속 → 조직 내 **`GOWON` 프로젝트** 선택
2. 좌측 메뉴 **`Database` → `Backups`** 이동
3. **`Scheduled backups`** 탭에서 최근 일일 물리 스냅샷 생성 시각 및 상태(`Completed`) 확인
4. **`Point in Time Recovery (PITR)`** 사용 플랜인 경우 WAL 마지막 아카이브 시각 확인

> **대시보드 복원 주의사항**: 대시보드의 `Restore` 버튼은 프로젝트 전체 디스크를 특정 시점으로 되돌리므로 타 공유 앱 데이터까지 함께 롤백됩니다. 대시보드 백업본에서 발트라 연대기 데이터만 복구해야 할 때는 반드시 **`Restore to new project`(임시 격리 프로젝트로 복제 복원)** 기능을 사용해 복제한 뒤, 임시 프로젝트에서 위 **2-2절 데이터 전용 `pg_dump`** 로 19개 테이블만 추출하여 반영합니다.

### 3-2. 변경 작업 직전 수동 스냅샷 수칙
아래 3가지 작업 직전에는 작업 시작 전 15분 이내에 반드시 수동 백업(`valtra_full_*.sql` + `valtra_data_only_*.sql` 또는 주요 방 캐릭터 RPC JSON 스냅샷)을 생성하고 체크섬을 검증해야 합니다.
1. **신규 SQL 마이그레이션(`supabase/migrations/00XX_*.sql`) 원격 반영 직전**
2. **밸런스·경제·아이템 스키마 연계 패치 배포 직전**
3. **시즌 전환 및 시즌 정산 작업 직전**

---

## 4. 보관 주기 및 로그 보존 정책 연계

| 백업 / 로그 구분 | 생성 시점 | 최소 보관 주기 | 정리 및 연계 정책 |
| :--- | :--- | :---: | :--- |
| **일일 정기 백업** | 매일 04:00 KST (대시보드 일일 백업 + 열거형 덤프) | **14일** | 15일 경과 본 순차 로테이션 삭제 |
| **패치·마이그레이션 직전 스냅샷** | 마이그레이션·배포 직전 수동 실행 | **30일** | 차기 패치 안정화 확인 후 아카이브 정리 |
| **시즌 전환 직전 마스터 스냅샷** | 시즌 마감 직전 수동 실행 (전체+데이터 전용 2종) | **90일 이상** | 시즌 영구 기록용 콜드 스토리지 별도 보관 |
| **`public.audit_log` (감사 로그)** | 중요 RPC(`api_save_progress`, 거래, 우편, 결의단 등) 호출 시 | **30일** | 일일 백업 완료 후 `created_at < now() - interval '30 days'` 행 정리 |
| **`public.chat_logs` (채팅 로그)** | `api_chat_post` 호출 시 실시간 적재 | **7일** (방별 최신 200건) | 런타임에서 방별 200건 초과분 자동 정리 + 비활성 방 `7일` 경과 행 주기 정리 |
| **`public.sessions` (만료 세션)** | 로그인 시 30일 만료(`expires_at`)로 발급 | 만료 즉시 폐기 대상 | `expires_at <= now()` 만료 행 주기적 `DELETE` 정리 |

운영 중 로그 보관 주기 정리 SQL(발트라 전용 테이블 한정, 트랜잭션 실행):

```sql
BEGIN;

DELETE FROM public.audit_log
 WHERE created_at < now() - interval '30 days';

DELETE FROM public.chat_logs
 WHERE created_at < now() - interval '7 days';

DELETE FROM public.sessions
 WHERE expires_at <= now();

COMMIT;
```

---

## 5. 외래키 순서를 준수하는 단계별 트랜잭션 복구 절차

복구 작업은 반드시 **단일 트랜잭션(`BEGIN ... COMMIT`, 이상 징후 시 `ROLLBACK`)** 안에서 실행하여, 도중 외래키 위반이나 건수 불일치가 발생하면 원격 DB에 단 1행의 반쪽짜리 변경도 남지 않도록 보장합니다.

### 5-1. 사전 점검
1. 점검 공지 송출 및 복구 대상 백업 파일의 SHA-256 해시 일치 확인 (`sha256sum -c valtra_backup.sha256`)
2. 백업 SQL 파일 내부에 `DROP SCHEMA`, 타 앱 테이블명, 또는 비인가 권한 구문이 없는지 `grep -E "^(DROP|TRUNCATE|ALTER|COPY|INSERT)"`로 사전 검수

### 5-2. 트랜잭션 기반 복원 실행 (Tier 4→1 역순 정리 후 Tier 1→4 정순 적재)

```sql
-- psql "$VALTRA_DB_URL" -v ON_ERROR_STOP=1
BEGIN;

-- 1) 동시 쓰기 경합 방지를 위해 발트라 전용 테이블만 트랜잭션 배타 잠금
LOCK TABLE
  public.legacy_key_map,
  public.accounts,
  public.characters,
  public.alignments,
  public.character_items,
  public.sessions,
  public.guilds,
  public.parties,
  public.trades,
  public.mails,
  public.legendary_drop_claims,
  public.guild_members,
  public.guild_warehouse_items,
  public.party_members,
  public.trade_items,
  public.mail_items,
  public.notices,
  public.chat_logs,
  public.audit_log
IN EXCLUSIVE MODE;

-- 2) 외래키 하위(Tier 4) -> 상위(Tier 1) 역순 기존 데이터 비우기 (TRUNCATE 대신 명시적 DELETE 사용 가능)
DELETE FROM public.audit_log;
DELETE FROM public.chat_logs;
DELETE FROM public.notices;
DELETE FROM public.mail_items;
DELETE FROM public.trade_items;
DELETE FROM public.party_members;
DELETE FROM public.guild_warehouse_items;
DELETE FROM public.guild_members;

DELETE FROM public.legendary_drop_claims;
DELETE FROM public.mails;
DELETE FROM public.trades;
DELETE FROM public.parties;
DELETE FROM public.guilds;
DELETE FROM public.sessions;
DELETE FROM public.character_items;
DELETE FROM public.alignments;

DELETE FROM public.characters;
DELETE FROM public.accounts;
DELETE FROM public.legacy_key_map;

-- 3) 외래키 상위(Tier 1 -> Tier 2 -> Tier 3 -> Tier 4) 순서로 생성된 데이터 전용 덤프 적재
\i valtra_data_only_<TIMESTAMP>.sql

-- 4) bigserial 시퀀스 7종 현재 최댓값 동기화 (이후 신규 INSERT 시 PK 충돌 방지)
SELECT setval('public.character_items_id_seq',       COALESCE((SELECT MAX(id) FROM public.character_items), 1),       (SELECT COUNT(*) > 0 FROM public.character_items));
SELECT setval('public.legendary_drop_claims_id_seq', COALESCE((SELECT MAX(id) FROM public.legendary_drop_claims), 1), (SELECT COUNT(*) > 0 FROM public.legendary_drop_claims));
SELECT setval('public.trade_items_id_seq',           COALESCE((SELECT MAX(id) FROM public.trade_items), 1),           (SELECT COUNT(*) > 0 FROM public.trade_items));
SELECT setval('public.mail_items_id_seq',            COALESCE((SELECT MAX(id) FROM public.mail_items), 1),            (SELECT COUNT(*) > 0 FROM public.mail_items));
SELECT setval('public.notices_id_seq',               COALESCE((SELECT MAX(id) FROM public.notices), 1),               (SELECT COUNT(*) > 0 FROM public.notices));
SELECT setval('public.chat_logs_id_seq',             COALESCE((SELECT MAX(id) FROM public.chat_logs), 1),             (SELECT COUNT(*) > 0 FROM public.chat_logs));
SELECT setval('public.audit_log_id_seq',             COALESCE((SELECT MAX(id) FROM public.audit_log), 1),             (SELECT COUNT(*) > 0 FROM public.audit_log));

-- 5) 커밋 전 트랜잭션 내부 행 수 및 핵심 합계 교차 검증
SELECT
  (SELECT COUNT(*) FROM public.accounts) AS accounts_cnt,
  (SELECT COUNT(*) FROM public.characters WHERE deleted_at IS NULL) AS active_chars_cnt,
  (SELECT COALESCE(SUM(cur + warehouse_cur), 0) FROM public.characters WHERE deleted_at IS NULL) AS total_cronia,
  (SELECT COUNT(*) FROM public.character_items) AS items_cnt,
  (SELECT COUNT(*) FROM public.guilds WHERE status = 'active') AS active_guilds_cnt;

-- 위 수치가 백업 시점 메타데이터와 100% 일치할 때만 COMMIT 실행 (1건이라도 다르면 즉시 ROLLBACK;)
COMMIT;
-- 오류 또는 수치 불일치 시: ROLLBACK;
```

### 5-3. 특정 방(`room_code`) 또는 단일 캐릭터 핀포인트 복구
전체 19개 테이블을 되돌릴 필요 없이 특정 방이나 단일 캐릭터만 복원해야 할 때는 아래와 같이 운영합니다.
- **DB SQL 부분 복원**: `BEGIN;` 후 대상 `character_id`에 대해서만 `characters`, `alignments`, `character_items` 행을 `FOR UPDATE`로 잠그고 백업본 값으로 `UPDATE` / 재적재한 뒤 `COMMIT;`.
- **RPC 기반 무중단 캐릭터 스냅샷 복원**: 직접 DB 슈퍼유저 접속이 없는 운영 단말에서는 대상 캐릭터의 세션 토큰과 백업 JSON 스냅샷을 사용해 `api_save_progress`로 `level`, `exp`, `cur`, `warehouse_cur`, `stat_points`, `alignment`, `last_map`, `last_x`, `last_y`, `client_prefs`, `items`(인벤토리 `0..99` + 개인 창고 `100..199`)를 원자적으로 복원하고 `api_get_character`로 SHA-256 해시 일치를 검증합니다(실측 절차는 `ops/restore-rehearsal.md` 참조).

---

## 6. 복구 직후 필수 검증 체크리스트

1. **헬스체크 및 스키마 버전 확인**:
   ```bash
   curl -s -X POST "https://<PROJECT_REF>.supabase.co/rest/v1/rpc/api_health" \
     -H "apikey: <SUPABASE_PUBLISHABLE_KEY>" \
     -H "Authorization: Bearer <SUPABASE_PUBLISHABLE_KEY>" \
     -H "Content-Type: application/json" \
     -d '{}'
   ```
   - 기대 응답: `HTTP 200`, `{"ok": true, "schema_version": "0012_legendary_cooldown_10s", ...}`
2. **캐릭터 샘플 및 방 요약 조회**:
   - `api_room_summary`로 주요 운영 방의 `registered_count` 및 대표 캐릭터 `level`, `class_id` 일치 확인
   - 테스트 캐릭터로 `api_auth_character` → `api_get_character` 호출 후 보유 크로니아(`cur`), 창고 크로니아(`warehouse_cur`), 장착 장비 4부위 강화 수치, 서버 재계산 전투력(`power_score`) 일치 확인
3. **백엔드 통합 보안·원자성 스크립트 실행**:
   ```bash
   npm run verify:backend
   ```
   - 기대 결과: `V1_HEALTH` ~ `V13_ALIGNMENT_PVP_GUARDS_RACE_AND_CHAOTIC_DROP_CONSERVATION` 전 항목 **`13 passed / 0 failed`**

---

## 7. 자동화 백업·복원 드라이런 (P-O-BACKUP-REHEARSAL)

- **백업**: `npm run db:backup -- --tag <이름> [--out-dir <경로>]` — `.env.local`/`.env` 의 `SUPABASE_DB_URL` 또는 `DATABASE_URL` 사용. 기본 출력 `~/.valtra-backups`(`VALTRA_BACKUP_DIR` 로 변경), Git 작업 트리 내부 경로는 거부됩니다. plain 포맷 + `--no-owner --no-privileges --encoding=UTF8`, 매니페스트(`rowCounts`·커밋·SHA-256)와 `latest.json` 생성. 대상은 발트라 16종 + 마이그레이션 탐지 테이블이며 타 앱 보호 8종은 제외, 덤프에 누출되면 파일 폐기 후 `exit 1`.
- **복원 드라이런**: `npm run db:verify-restore [-- --manifest <경로> | --backup-dir <경로>] [--no-db]` — 게이트1 SHA-256, 게이트2 정적 감사(타 앱 참조·`COMMIT`/`ROLLBACK`/`DROP SCHEMA`/`\connect`), 게이트3 `BEGIN … ROLLBACK` 내 `_valtra_dryrun_*` 스키마 격리 복원·행 수 대조·잔류 검사. `--no-db` 는 게이트 1~2만 수행.
- **세션 풀러 주의**: `:6543` 트랜잭션 풀러는 `pg_dump`/`psql` 에 부적합합니다(경고 출력). `:5432` 세션 풀러 또는 직접 접속을 사용하세요. `pg_dump`/`psql` 은 `PG_BIN_DIR` 또는 `C:\Program Files\PostgreSQL\*\bin` 에서 자동 탐색됩니다.
- **리허설 기록 규칙**: 마이그레이션 반영 전·시즌 전환 전·분기 1회 실행 후 `ops/restore-rehearsal.md` 0절에 일시·커밋·매니페스트·SHA-256·게이트 결과·행 수 대조표를 갱신합니다.
- **장애 복구 순서**: (1) 게이트 1~3 통과한 최신 백업 선정 → (2) 점검 공지 → (3) 본 문서 5절 단일 트랜잭션 복원(이상 시 `ROLLBACK`) → (4) `api_health` / `npm run verify:backend` 확인. 대시보드 전체 `Restore` 는 금지.
