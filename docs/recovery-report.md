# 발트라 연대기 — 0단계(기반 복구·보안 격리·세계관 전환) 완료 리포트

## 1. 장애 및 보안 부채 원인 진단 (기준선 `f1efe43`)
초기 프로토타입(`f1efe43`)은 클라이언트에서 원격 테이블을 직접 REST 호출하도록 설계되어 아래 6종의 치명적 장애 및 보안 부채를 안고 있었다.

- **B1 (무증상 서버 저장 실패)**: 구 v1 캐릭터·공지 테이블에 공개 역할(`anon`) 권한이 없어 원격 요청이 `HTTP 401 / 42501`로 거부되었으나, 클라이언트가 이를 조용히 `localStorage` 폴백으로 덮어써 기기 간 연동이 작동하지 않으면서도 성공으로 오인되었다.
- **B2 (평문 PIN 및 방 전체 노출 위험)**: 테이블 직접 조회 구조로 인해 권한 개방 시 동일 방 참가자의 평문 PIN과 민감 상태가 응답에 그대로 노출될 구조였다.
- **B3 (클라이언트 권위 수치 위조)**: 레벨·화폐·전투력(`power_score`)·강화 수치를 클라이언트가 임의로 덮어쓸 수 있는 무검증 패치 구조였다.
- **B4 (PIN 무차별 대입 무방비)**: 4자리 숫자 PIN 인증에 실패 횟수 누적 및 계정 잠금 장치가 없었다.
- **B6 (상점·창고 매매 지연 유실)**: 상점 구매·판매 및 창고 입출금이 15초 주기 자동 저장에만 의존해 거래 직후 새로고침 시 재화와 아이템이 유실되었다.
- **B7 (다중 비동기 저장 역전)**: 연속 이벤트 발생 시 다중 비동기 저장 요청의 응답 순서가 뒤집혀 이전 스냅샷이 최신 상태를 덮어쓸 위험이 있었다.

---

## 2. 복구 아키텍처 및 조치 내역

1. **DB 계층 (`P0-1`)**
   - `extensions.pgcrypto` 기반 v2 정규화 테이블 16종(`accounts`, `characters`, `character_items`, `sessions`, `chat_logs`, `notices`, `guilds`, `guild_members`, `parties`, `party_members`, `trades`, `trade_items`, `mails`, `mail_items`, `alignments`, `audit_log`)을 구축했다.
   - 공유 Supabase 프로젝트(`GOWON`) 내 타 앱 테이블 8종과 구 v1 캐릭터·공지 테이블 2종(총 10개 기존 테이블)을 완벽히 보존하기 위해, 신규 테이블과 시퀀스만 명시적으로 열거해 `REVOKE ALL` 및 `ENABLE ROW LEVEL SECURITY`(정책 0개)를 적용했다.
   - 모든 외부 통신을 `security definer`(`search_path = public, extensions`) RPC 9종(`api_health`, `api_room_summary`, `api_create_character`, `api_get_character`, `api_save_progress`, `api_ranking_top`, `api_auth_character`, `api_notice_post`, `api_notice_list`)으로 단일화하고, `bcrypt` PIN 해시·`sha256` 세션 토큰·화이트리스트 상한 검증·서버 측 `power_score` 재계산을 강제했다.
2. **클라이언트 저장소 (`P0-2`)**
   - `js/storage.js`에서 테이블 직접 조회와 무증상 `localStorage` 폴백을 완전히 제거하고 v2 RPC 전용 클라이언트로 재작성했다.
   - 내부 Promise 체인 기반 직렬화 저장 큐(B7 해소), PIN 5회 오류 시 60초 계정 잠금(`LOCKED`) 처리(B4 해소), 저장 실패 및 세션 만료 시 최상단 고정 경고 배너(`#saveAlertBanner`) 즉시 노출(B1 해소)을 구축했다.
3. **세계관·식별자 전면 전환 및 즉시 저장 (`P0-3` ~ `P0-5`)**
   - `legacy_key_map`(17행, RLS 잠금) 및 `migrate_legacy_keys()`로 기존 맵·장비 키를 치환하고, 프론트엔드 전 계층을 **발트라 연대기** 고유 세계관(`속삭임 섬`, `잿빛 숲`, `결의단`, `크로니아`, `잡화 상인 도라`, `곰수인`, `잿불왕 무덤군주`, `망각의 기사`, `로우풀/뉴트럴/카오틱`)으로 전환했다.
   - 상점 구매·판매 3종과 창고 크로니아 입출금 시 즉시 서버 저장을 호출하여 거래 유실(B6)을 해소하고, `scripts/check-names.mjs` 정적 검사기로 금지어 재유입을 차단했다.

---

## 3. 0단계 완료 판정 실측 요약표

| 검증 ID | 검증 항목 | 실측 결과 | 판정 |
| :--- | :--- | :--- | :---: |
| **T0-1** | 공개 키 테이블 직접 조회 차단 (`GET /rest/v1/characters`) | `HTTP 401` (`42501`), 노출 `0`행 | PASS |
| **T0-2** | 생성·조회·방 요약 응답 내 PIN 관련 민감 키 노출 검사 | `pin` / `pin_hash` 노출 `0`건, 초기 장착 장비 `4`개 | PASS |
| **T0-3** | PIN 5회 연속 오입력 잠금 및 잠금 중 정입력 차단 | 5회차 `LOCKED` (`60`초), 직후 정입력 차단 `true` | PASS |
| **T0-4** | 진행도 저장→재조회 왕복 및 위조 `power_score` 차단 | `level=2`, `cur=5500`, `warehouse_cur=300`, `items=5`, 서버 재계산 `power_score=330`, `rejected=1`건 | PASS |
| **T0-5** | 상점 물약 구매 즉시 새 브라우저 컨텍스트 복원 일치 | 대기 없이 즉시 복원 시 `cur=4960`, 붉은 회복약 `36`개 일치 | PASS |
| **T0-6** | 네트워크 차단 조건 저장 실패 시 상단 경고 배너 노출 | `48ms` 내 `#saveAlertBanner` 노출 `1`개 및 시스템 경고 로그 출력 | PASS |
| **T0-7** | 금지어 정적 검사기 (`node scripts/check-names.mjs`) | 스캔 파일 `10`개, 금지어 검출 `0`건 (종료 코드 `0`) | PASS |
| **T0-8** | 공유 프로젝트 기존 테이블 보존 및 로컬·배포 무결성 | 기존 공유 테이블 `10`개 보존, 로컬·GitHub Pages 라이브 배포 환경(루트 경로) `HTTP 200`, `404` `0`건, 콘솔 에러 `0`건 | PASS |

---

## 4. 0단계 커밋 목록

| 단계 | 커밋 SHA | 커밋 요약 |
| :---: | :---: | :--- |
| **P0-1** | `a669044` | `feat: add v2 schema and 9 security-definer RPCs with table-scoped RLS` |
| **P0-2** | `f6749c2` | `feat: switch StorageService to v2 RPCs with save alert banner and backend verifier` |
| **P0-3** | `d377331` | `refactor: rename world, item, monster, and sprite identifiers to Valtra lore` |
| **P0-4** | `467f5cb` | `feat: complete Valtra UI/engine renaming, cur sync, and immediate shop saves` |
| **P0-5** | `HEAD` (`v0.1.0-stage0`) | `chore: clean audio comments, add forbidden-name checker, and document Stage 0 recovery` |

---

## 5. 되돌림 기준선 (Rollback Anchor)
- **Git 기준선**: 0단계 착수 전 초기 커밋은 `f1efe43`이며, 0단계 완료 기준선 태그는 `v0.1.0-stage0`이다. 단일 커밋 복구 시 `git revert <sha>`를 사용한다.
- **DB 롤백 원칙**: 공유 프로젝트(`GOWON`) 보호를 위해 스키마 전체 초기화는 절대 금지하며, 롤백이 필요한 경우에만 0단계에서 신설한 함수(`api_*` 9종, `migrate_legacy_keys`)와 v2 신규 테이블 17종(`legacy_key_map` 포함)만 명시적으로 열거하여 정리한다.
