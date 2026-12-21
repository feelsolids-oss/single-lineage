# 발트라 연대기 — 백업·복구 왕복 리허설 실측 기록 (P7-2 / P-O-BACKUP-REHEARSAL)

## 0. [P-O-BACKUP-REHEARSAL] `pg_dump` 백업 + 비파괴 복원 드라이런 리허설 기록

### 0-1. 실행 상태: **DB 직접 접속 리허설 대기 (PENDING)**

| 항목 | 기록 |
| :--- | :--- |
| **점검 일시 (KST)** | `2026-12-21 20:01` |
| **기준 커밋** | `023e68a` (G3-2 마감) 위에서 도구 구현 |
| **대상 태그** | `post-g3` (예정) |
| **미실행 사유** | 로컬 환경에 `pg_dump` / `psql` 미설치(`Get-Command` 실패, `C:\Program Files\PostgreSQL` 없음)이며 `SUPABASE_DB_URL` / `DATABASE_URL` 이 `.env.local` / `.env` / 환경변수 어디에도 없음. `node scripts/backup-db.mjs --tag post-g3` 는 `exit 2`(URL 없음)로 즉시 중단됨. 비밀 키·접속 문자열은 임의로 생성/사용하지 않음 |
| **대상 테이블 수** | 마이그레이션 합집합 **19종** (`node scripts/backup-db.mjs --list-tables`: 기본 16종 + `legacy_key_map`, `legendary_drop_claims`, `guild_warehouse_items`) |
| **보호 8종 미침범** | 하드코딩 제외(`player_saves`, `player_profiles`, `score_submissions`, `player_recovery_pins`, `cheer_messages`, `marble_rooms`, `coffeebrew_rooms`, `eosa_players`) + 기존 0006 헤더 8종 합집합 제외. 대상 목록에 0건 포함됨(단위 테스트로 검증). 덤프 본문 누출 검사·게이트 2 로직은 단위 테스트로 검증 완료, **실제 덤프 대상 확인은 대기** |
| **매니페스트 / SHA-256** | 미생성 (대기) |
| **게이트 1 (SHA-256)** | 로직 단위 테스트 통과 / 실덤프 대기 |
| **게이트 2 (정적 감사)** | 로직 단위 테스트 통과 / 실덤프 대기 |
| **게이트 3 (BEGIN…ROLLBACK 격리 복원)** | SQL 생성 로직 단위 테스트 통과 / 실DB 실행 대기 |

### 0-2. 리허설 수행 절차 (접속 가능 단말에서 실행 후 아래 표 갱신)

```bash
# .env.local 에 SUPABASE_DB_URL=postgresql://<user>:<pw>@<host>:5432/postgres?sslmode=require  (세션 풀러 :5432)
npm run db:backup -- --tag post-g3        # 기본 출력: ~/.valtra-backups (VALTRA_BACKUP_DIR 로 변경)
npm run db:verify-restore                 # latest.json 기준, 게이트 1~3
```

기록 규칙: 실행 일시, 커밋 해시, 매니페스트 파일명, SHA-256, 대상 테이블 수, 보호 8종 미침범 여부, 게이트 1~3 결과, 아래 행 수 대조표를 채운다. **덤프·매니페스트·접속 문자열은 저장소에 커밋하지 않는다.**

### 0-3. 테이블별 행 수 대조표 (실행 후 기입)

| 테이블 | manifest 행 수 | 격리 복원 행 수 | 일치 |
| :--- | :---: | :---: | :---: |
| (대기) | - | - | - |

### 0-4. 장애 시 롤백 체크리스트

1. 게이트 1 실패 → 덤프 변조/손상: 해당 백업 폐기, 직전 정상 백업으로 재시도, 원인 조사 전 복원 금지
2. 게이트 2 실패 → 타 앱 참조·`COMMIT`/`DROP SCHEMA` 등 감지: 파일 격리 보관 후 즉시 사용 중단, 덤프 명령(`-t` 목록) 점검
3. 게이트 3 실패 → 드라이런은 `ROLLBACK` 되어 운영 데이터 무변경. `_valtra_dryrun_*` 잔류 스키마가 있으면 소유자 확인 후 해당 스키마만 `DROP SCHEMA <이름>`(공유 `public` 절대 금지)
4. 실복원이 필요한 경우 `ops/backup.md` 5절(단일 트랜잭션, 이상 시 `ROLLBACK`)만 사용하고 대시보드 전체 `Restore` 금지
5. 복원 후 `api_health`·`npm run verify:backend` 로 스키마 버전과 14개 검증 항목 확인

---

## 1. 리허설 환경 판별 및 수행 방식 (P7-2 RPC 왕복 리허설)

- **실행 일시 (KST)**: `2026-12-20 22:26:45 KST` (`2026-12-20T13:26:45.036Z`)
- **환경 진단 결과**:
  - 현재 로컬 워크스페이스 환경에는 직접 Postgres 접속용 `DATABASE_URL` 및 로컬 `pg_dump` / `psql` 클라이언트가 구성되어 있지 않으며(`hasDatabaseUrl: false`), `src/net/netConfig.js` 및 `src/net/storage.js`에 설정된 **`SUPABASE_URL`과 공개 키(`SUPABASE_ANON_KEY`, `sb_publishable_...`)만 존재**합니다.
  - 보안 제약에 따라 `service_role` 비밀 키는 일절 사용하지 않았으며, 실제 유저 플레이 방을 오염시키지 않도록 **전용 격리 방(`rehearsal72`)** 에서 **RPC 기반 비파괴 스냅샷 백업 → 자산 손실 시뮬레이션 → 스냅샷 복원 왕복 리허설**을 실측 수행했습니다.
  - 직접 Postgres 세션이 주어지는 운영 단말에서의 `pg_dump` + `BEGIN ... ROLLBACK` 트랜잭션 리허설 절차 및 대시보드 백업 대조 항목도 본 문서 5절에 함께 대조 기록했습니다.

---

## 2. 리허설 실행 요약 지표

| 측정 항목 | 실측 결과 |
| :--- | :--- |
| **실행 일시 (KST)** | `2026-12-20 22:26:45 KST` |
| **수행 방식** | `RPC 스냅샷 비파괴 왕복 복원` (`api_create_character` → `api_get_character` → SHA-256 스냅샷 추출 → 손실 변조 → `api_save_progress` 복원 → `api_get_character` 전수 검증) + `pg_dump`/대시보드 절차 대조 |
| **격리 방 / 대상 캐릭터** | `room_code = "rehearsal72"` / `복구검증기사` (`knight`, ID `c4b542a7-<REDACTED>`, PIN `<REDACTED_PIN>`, 토큰 `<REDACTED_TOKEN>`) |
| **원격 스키마 버전 (`api_health`)** | `0012_legendary_cooldown_10s` (`ok: true`) |
| **백업 스냅샷 파일 크기** | **`3,115 bytes`** (UTF-8 정형 JSON) |
| **백업 대상 논리 행 수** | 총 **`12행`** (`characters` 1행 + `alignments` 1행 + `character_items` 10행: 장착 4 · 가방 4 · 개인 창고 2, 총 아이템 수량 **`84개`**) |
| **백업 파일 SHA-256** | `18825bbcb65ebcb283f027505f02262e8167b1754365c6e5b577098a1898051c` |
| **백업 추출 소요 시간** | **`131.58 ms`** (`0.132 초`) |
| **손실 변조 시뮬레이션 소요 시간** | **`168.18 ms`** (`0.168 초`) |
| **복원 반영 및 재검증 소요 시간** | **`141.30 ms`** (`0.141 초`) |
| **코어 백업→변조→복원 합계 시간** | **`441.06 ms`** (`0.441 초`) |
| **캐릭터 준비·시드 포함 총 소요 시간** | **`994.93 ms`** (`0.995 초`) |
| **복원 전/후 상태 SHA-256 일치** | **`true`** (`289aac32da4d39a558d066273ffc1d8208a4c80cc5602182e5266d7edb475703`) |
| **필드 불일치 / 데이터 손실 건수** | **불일치 `0건` / 데이터 손실 `0건`** |

---

## 3. 단계별 리허설 수행 내역

### 단계 A — 리허설 격리 캐릭터 준비 및 중반 성장 상태 구성
1. 격리 방 `rehearsal72`에 리허설 전용 캐릭터 `복구검증기사`(`knight`)를 생성·인증하고, 실제 중반 플레이어와 동일한 다계층 자산 상태를 세팅했습니다.
   - 캐릭터 수치: `Lv.18`, `EXP 64,250`, 보유 크로니아 `184,500`, 개인 창고 크로니아 `75,000`, 스탯 포인트 `51`, 성향치 `680`(로우풀), 위치 `비늘 골짜기(scale_valley, 24, 31)`
   - 장착 장비 4종(강화 합계 `+20` → 서버 권위 전투력 `18 * 120 + 20 * 45 = 3,060`):
     - 무기: `+7 서약의 대검 (sword_oath)` (`equip_slot: "weapon"`, `equipped: true`)
     - 투구: `+4 수호자의 투구 (helm_warden)` (`equip_slot: "helm"`, `equipped: true`)
     - 갑옷: `+5 수호자의 갑주 (armor_warden)` (`equip_slot: "armor"`, `equipped: true`)
     - 보조: `+4 강철 방패 (ar_shield_1)` (`equip_slot: "sub"`, `equipped: true`)
   - 인벤토리 가방 4슬롯(`bag_slot 0..50`): `red_potion` 45개, `conc_potion` 20개, `star_iron` 12개, 미장착 장비 `+5 wp_knight_2` 1개
   - 개인 창고 2슬롯(`bag_slot 100..101`): `+6 심연의 장궁 (bow_abyss)` 1개, `+3 수호 망토 (cloak_ward)` 1개

### 단계 B — 백업 스냅샷 JSON 추출 및 무결성 해시 봉인 (`131.58 ms`)
1. `POST /rest/v1/rpc/api_get_character`로 서버 권위 상태를 조회해 정규화 스냅샷 JSON(`3,115 bytes`)으로 직렬화했습니다.
2. 정규화 페이로드의 상태 해시(`state_sha256 = 289aac32da4d39a558d066273ffc1d8208a4c80cc5602182e5266d7edb475703`)와 스냅샷 파일 전체 해시(`18825bbc...8051c`)를 계산해 봉인했습니다.

### 단계 C — 사고(자산 유실 및 상태 오염) 시뮬레이션 (`168.18 ms`)
1. 장애 또는 오조작으로 인해 고강화 장비·가방 소모품·개인 창고 장비·창고 크로니아가 유실된 상황을 모의 적용했습니다.
   - 보유 크로니아 `184,500 → 12,000` (`-172,500` 감소), 창고 크로니아 `75,000 → 0` (`-75,000` 감소)
   - 아이템 행 `10행(총 84개) → 기본 +0 장비 4행(총 4개)`으로 축소, 전투력 `3,060 → 2,160` 하락, 성향치 `680 → 310`, 맵 `ash_forest (11, 14)`로 변경
2. 재조회 결과 상태 해시가 `e0473ed8f0e20a325f28ebe79ada0657c44922f8abdc461051a8bf56dcc89d06`으로 변경되어 실제 서버 상태가 변조되었음을 확인했습니다.

### 단계 D — 백업 스냅샷 무결성 검증 및 복원·왕복 대조 (`141.30 ms`)
1. 복원 실행 전 백업 파일의 SHA-256 체크섬과 내부 `state_sha256`이 추출 시점과 일치하는지 먼저 검증했습니다.
2. 스냅샷의 `items`(장착+가방 8행)와 `warehouse`(창고 `bag_slot 100..101` 2행)를 병합한 복원 패치를 구성해 `POST /rest/v1/rpc/api_save_progress`를 호출했고, `ok: true`, `rejected: []`(거부 0건)으로 원자적 복원이 완료되었습니다.
3. 즉시 `POST /rest/v1/rpc/api_get_character`를 재호출하여 모든 수치와 슬롯, 강화 단계, 수량, 정규화 SHA-256 해시를 전수 대조했습니다.

---

## 4. 복원 전 · 손실 모의 직후 · 복원 후 실측 대조표

| 검증 필드 | 백업 스냅샷 (복원 전) | 손실 시뮬레이션 직후 | 스냅샷 복원 후 | 전/후 차이 (손실) |
| :--- | :---: | :---: | :---: | :---: |
| **`level` (레벨)** | `18` | `18` | `18` | **`0` (일치)** |
| **`exp` (경험치)** | `64,250` | `65,100` | `64,250` | **`0` (일치)** |
| **`cur` (보유 크로니아)** | `184,500` | `12,000` | `184,500` | **`0` (일치)** |
| **`warehouse_cur` (창고 크로니아)** | `75,000` | `0` | `75,000` | **`0` (일치)** |
| **`stat_points` (스탯 포인트)** | `51` | `10` | `51` | **`0` (일치)** |
| **`power_score` (서버 전투력)** | `3,060` | `2,160` | `3,060` | **`0` (일치)** |
| **`alignment` (성향치)** | `680` | `310` | `680` | **`0` (일치)** |
| **`last_map` (`last_x`, `last_y`)** | `scale_valley (24, 31)` | `ash_forest (11, 14)` | `scale_valley (24, 31)` | **`0` (일치)** |
| **장착 장비 행 수 (`equipped = true`)** | `4행` (`+7/+4/+5/+4`) | `4행` (`+0/+0/+0/+0`) | `4행` (`+7/+4/+5/+4`) | **`0` (일치)** |
| **인벤토리 가방 행 수 (`bag_slot 0..99`)** | `4행` (`78개`) | `0행` (`0개`) | `4행` (`78개`) | **`0` (일치)** |
| **개인 창고 행 수 (`bag_slot 100..199`)** | `2행` (`+6/+3`, `2개`) | `0행` (`0개`) | `2행` (`+6/+3`, `2개`) | **`0` (일치)** |
| **아이템 총 행 수 / 총 수량(`qty` 합)** | **`10행` / `84개`** | `4행` / `4개` | **`10행` / `84개`** | **`0행 / 0개 손실`** |
| **정규화 상태 SHA-256 앞·뒤 10자리** | `289aac32da...edb475703` | `e0473ed8f0...dcc89d06` | `289aac32da...edb475703` | **해시 100% 일치** |

- **최종 판정**: 복원 전/후 데이터 불일치 **`0건`**, 데이터 손실 **`0건`** (`PASS`).
- **사후 격리 확인**: 리허설에 사용된 모든 데이터는 전용 격리 방 `rehearsal72` 내부에만 존재하며, 기본 운영 방(`1234`) 및 일반 플레이어 방에는 영향을 주지 않았습니다.

---

## 5. 직접 DB 접속(`DATABASE_URL`) 및 대시보드 백업 절차 대조

운영 관리자 단말에서 `VALTRA_DB_URL`(`postgresql://<DB_USER>@<DB_HOST>:5432/postgres?sslmode=require`)을 사용할 때는 `ops/backup.md` 5절의 절차를 **`COMMIT` 대신 `ROLLBACK`으로 마감하는 비파괴 트랜잭션 리허설**로 검증합니다.

```sql
-- 직접 DB 접속 환경 비파괴 복구 리허설 템플릿 (운영 데이터 변경 0건 보장)
BEGIN;

-- 1) 복원 전 기준 건수 및 총 크로니아 스냅샷을 임시 테이블에 기록
CREATE TEMP TABLE _rehearsal_baseline ON COMMIT DROP AS
SELECT
  (SELECT COUNT(*) FROM public.accounts) AS accounts_cnt,
  (SELECT COUNT(*) FROM public.characters WHERE deleted_at IS NULL) AS chars_cnt,
  (SELECT COALESCE(SUM(cur + warehouse_cur), 0) FROM public.characters WHERE deleted_at IS NULL) AS total_cronia,
  (SELECT COUNT(*) FROM public.character_items) AS items_cnt;

-- 2) Tier 4 -> Tier 1 역순 DELETE 후 valtra_data_only_<TIMESTAMP>.sql 적재 및 setval() 실행
-- (\i valtra_data_only_<TIMESTAMP>.sql)

-- 3) 복원 직후 수치와 _rehearsal_baseline 대조 (차이가 0이어야 함)
SELECT
  b.chars_cnt - (SELECT COUNT(*) FROM public.characters WHERE deleted_at IS NULL) AS diff_chars,
  b.total_cronia - (SELECT COALESCE(SUM(cur + warehouse_cur), 0) FROM public.characters WHERE deleted_at IS NULL) AS diff_cronia,
  b.items_cnt - (SELECT COUNT(*) FROM public.character_items) AS diff_items
FROM _rehearsal_baseline b;

-- 4) 리허설이므로 반드시 ROLLBACK 하여 공유 프로젝트(GOWON) 실데이터 무변경 보장
ROLLBACK;
```

| 대조 구분 | RPC 스냅샷 왕복 리허설 (본 환경 실측 완료) | 열거형 `pg_dump` + 트랜잭션 리허설 (`ops/backup.md` 규격) |
| :--- | :--- | :--- |
| **필요 권한** | 공개 `SUPABASE_ANON_KEY` + 대상 캐릭터 세션 토큰 | DB 직접 접속 계정(`VALTRA_DB_URL`, `pg_dump`/`psql`) |
| **복구 단위** | 단일 캐릭터·인벤토리·개인 창고·성향치 핀포인트 복구 | 발트라 연대기 전용 19개 테이블·7개 시퀀스 일괄 복구 |
| **공유 프로젝트 보호** | 발트라 공식 `api_save_progress` RPC만 호출 (타 테이블 접근 0건) | `-t public.<전용테이블>` 19종만 명시 열거 (타 앱 테이블 접근 0건) |
| **비파괴 검증 방식** | 격리 방(`rehearsal72`) 생성 → 변조 → 복원 → SHA-256 일치 검증 | `BEGIN` → 복원 적재 → 건수·크로니아 합계 대조 → `ROLLBACK` |
