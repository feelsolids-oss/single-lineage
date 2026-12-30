# 발트라 연대기 (Valtra Chronicle) — 작업 완료 자동 마무리 규칙

## 1. 기본 환경 경로
- **저장소 루트**: `C:\Users\feels\.gemini\antigravity\scratch\little-cafe-sichuan\single-lineage`
- **포터블 Node.js**: `C:\Users\feels\.gemini\antigravity\scratch\tools\node-v26.15.1-win-x64` (`PATH` 선두 추가, PowerShell에서는 `npm.cmd` 또는 `node` 사용)
- **운영 Supabase 프로젝트**: `GOWON` (`project_id: jlxsngavjjsflsmuzryk`) — 별도 프로젝트 `GOWON사천성` 및 `GOWON` 내 타 앱 보호 테이블 8종은 절대 조회·수정·권한 변경 금지.

## 2. 에러 0건 시 자동 커밋 · 푸시 · DB 동기화 마무리 수칙
발트라 연대기 구현·수정 요청을 수행하고 **7대 필수 검증 게이트**(`check:names`, `validate-content`, `verify-sql-settings --check --json`, `test`, `sim-balance --check`, `sim-load-20p --check`, `build`)가 **에러 0건(전원 PASS)**으로 통과하면, 사용자의 추가 지시를 기다리지 않고 아래 마무리 절차까지 한 번에 완료한다.

1. **Git 커밋 및 원격 푸시**:
   - `git status`로 불필요한 파일이나 금지어 위반 커밋 메시지가 없는지 확인한다.
   - 변경사항을 스테이징·커밋한 뒤 `git push origin main`까지 완료한다.
2. **운영 Supabase(`GOWON`) SQL 동기화**:
   - 신규/수정된 멱등 SQL 마이그레이션이 있고 `verify-sql-settings.mjs --check --json`이 오류 0건(보호 테이블 침범 0건, 비멱등 0건, `search_path` 누락 0건)으로 통과한 경우, `supabase_mcp`의 `list_migrations` 확인 후 `apply_migration`(`project_id: "jlxsngavjjsflsmuzryk"`)으로 즉시 운영 DB에 반영한다.
   - 반영 직후 `select public.api_health();`로 최신 `schema_version`과 메타 수치가 정상 응답되는지 확인하고 결과 보고에 함께 기재한다.
3. **오류 발생 시 중단**:
   - 7대 검증 게이트 중 1건이라도 실패하거나 SQL 감사 위반이 있으면 푸시·DB 동기화를 수행하지 않고 원인을 먼저 해결하거나 보고한다.
