# 발트라 연대기 (Valtra Chronicle) — 제미나이(Gemini) 학습용 마스터 지식베이스 (Phase C52 완결 · 운영 GOWON 동기화 기준)

> **제미나이(Gemini Gems / Projects / NotebookLM / 채팅) 업로드 안내**
> 이 문서를 제미나이에 업로드(또는 Gem 지침·지식 파일로 등록)한 뒤 **"이 지식베이스의 핵심 불변식 6원칙과 7대 검증 게이트를 준수해서 신규 기획 / 구현 프롬프트 / 밸런스 조정 / 버그 수정안을 작성해 줘"**라고 지시하면 프로젝트 전체 맥락과 운영 DB 제약을 정확히 이해하고 답변합니다.

---

## 0. 제미나이(AI 아키텍트·구현 보조) 필수 행동 지침 & 핵심 불변식 6원칙

### 0.1 필수 아키텍처·작업 수칙 (2항)

1. **기술 스택 · 무바이너리 고정**:
   - **Vite 6 + 순수 ES Modules(Vanilla JS) + HTML5 Canvas 2D + Vitest 3 + 공유 Supabase(`@supabase/supabase-js`, Postgres RPC & Realtime)** 기반 모바일/데스크톱 반응형 PWA다.
   - React / Vue / TypeScript / Tailwind 등 프레임워크 도입 제안 금지, 신규 npm 런타임 의존성 추가 금지.
   - **하이브리드 그래픽 규격 (트랙 B 점진 확장 + 트랙 A 무중단 폴백)**: 기본 UI 9-Slice·Web Audio BGM/SFX는 Canvas 2D / Web Audio API 절차적 생성을 유지하며, 고디테일 캐릭터·전술 형상·몬스터·동행·NPC·성물 구조물 스프라이트, 통합 아이템 아이콘, 월드 바이옴 지형·절벽·환경 프롭은 `atlasManifest.js` + `atlasLoader.js` 규격(`public/sprites/*/*.png`, 6열×4행), `itemIconAtlas.js`(`public/sprites/items/item_icons_atlas.png`, `512×320` 16열×10행 `32×32` 셀 155종 아이콘), `worldTerrainAtlas.js`(`public/sprites/terrain/world_terrain_tiles_atlas.png` `1344×1140` 10바이옴 160바닥·120절벽 셀 + `world_env_props_atlas.png` `960×640` 건물·수목·석주·화석·횃불·데코 45셀) 외부 PNG 시트로 우선 렌더링하고 미로드·오프라인 환경에서는 기존 절차적 아틀라스로 즉시 폴백한다. (현재 **6단계 전술 형상 6종** `form_*.png` 768×512, **보스 몬스터 6종** `boss_*.png` 960×640, **일반 몬스터 22종** `mob_*.png` 672×448, **동행 4종** `companion_*.png` 480×320, **마을 NPC 3종** `npc_*.png` 672×448, **포탈 기둥 & 성소 각인의 제단 2종** `structure_*.png`, **통합 아이템·스킬·UI 아이콘 1종(155셀)** `item_icons_atlas.png` 512×320, **월드 바이옴 지형·2.5D 절벽 & 환경 프롭 2종(325셀)** `world_terrain_tiles_atlas.png` · `world_env_props_atlas.png`, **고전 성채 타이틀 표지 1종** `title_citadel_cover.png` 640×360 등 총 **47종 실전 PNG 시트** + 영웅/전설 드롭 빛기둥·마법진 & +7~+30 5단계 직업별 무기 검기 오라 + **18종 전 직업 스킬·비전 각인서 궁극기 4종 & 6보스 12패턴 테마별 예고 장판·폭발 다크 판타지 VFX** 적용 완료)
2. **대용량 파일 증분 수정 원칙**:
   - `uiController.js`, `combat.js`, `renderer.js`, `storage.js`, `style.css`, 최신 SQL 마이그레이션 등 대용량 파일은 전체 재작성을 금하고 **변경할 함수·블록만 정확한 증분(diff)으로 지시/수정**한다.
   - `src/core/gameEngine.js`는 **200줄 이하 파사드** 계약을 유지한다.

### 0.2 핵심 불변식 6원칙 (① ~ ⑥)

1. **불변식 ① — 세계관·명칭 독립성 (`npm run check:names` 위반 0건)**:
   - 코드, 주석, 데이터 JSON, UI 텍스트, SQL 마이그레이션, 커밋 메시지 어디에도 **타사 MMORPG 고유명사·상표·지명·몬스터명·재화명·은어**를 절대 사용하지 않는다. (유일한 예외: 배포 경로 호환용 저장소 폴더명 `single-lineage` 및 GitHub Pages URL)
   - 공식 용어만 사용한다: **철갑기사**, **숲의 엘프**, **흑마법사**, **그림자 암살자**, **뎅**(화폐, 구 크로니아), **결의단**(길드), **속삭임 섬**(안전지대 마을), **결의의 성소**(각인전 전장), **성소 각인전**, **성소 수호 결의단**, **성물 수호자 아르콘**, **각인의 제단**, **성소 수호의 축복**, **비전 각인서**, **영혼 결속석**, **동행 계약석**, **결속의 심연 결정**.
2. **불변식 ② — 순수 규칙 SSOT (`src/core/*` & `data/*.json`)**:
   - 전투·모션 타이밍·강화·레벨 곡선·파티 시너지·상점 단가·성향 5단계·제작·동행·월드 시계·성소 각인전 주기/기여도 등 모든 게임 규칙은 **DOM / Canvas / 네트워크 의존이 0건인 `src/core/*` 순수 모듈**과 `data/*.json`을 단일 진실 공급원(SSOT)으로 삼는다.
   - Vitest는 `environment: 'node'`에서 실행되므로 브라우저 API 접근 코드는 반드시 `typeof window !== 'undefined'` 가드를 둔다.
3. **불변식 ③ — 서버(`SECURITY DEFINER` RPC) vs 클라이언트 권위 분리 & 하위 호환**:
   - 재화 차감/지급, 상점 구매(`api_shop_buy`), 아이템 제작(`api_craft_item`), 비전 각인서 습득(`api_learn_skill_tome`), 동행 계약 해금(`api_unlock_companion`), 성향 속죄(`api_atone_alignment`), PvP/현상금(`api_pvp_attack`), 성소 각인 점수/확정(`api_submit_sanctuary_score`, `api_imprint_sanctuary`), 전설 드롭 쿨다운, 거래·우편·결의단 창고 입출고는 모두 **서버 `SECURITY DEFINER` RPC (`FOR UPDATE` 행 잠금)** 권위를 가진다.
   - **귀속 규칙 보호(`C1-B`)**: `bound: true` 아이템(특히 `bound_abyss_crystal`)은 개인 거래(`trade_items`), 우편(`mail_items`), 결의단 공용 창고(`guild_warehouse_items`) 입고가 DB CHECK 제약조건으로 차단된다. 결의단 창고 보급품은 반드시 **비귀속(`bound: false`) 아이템**만 지급한다.
   - **기존 ID 및 컬럼 보존**: 이미 배포된 `items / monsters / maps / classes / companions / recipes`의 `id`는 절대 변경하지 않는다. `api_save_progress`, `api_shop_buy`, `api_craft_item`, `api_social_snapshot`, `api_get_character` 수정 시 반드시 **최신 마이그레이션(`20261231100000_phase_c14_drop_codex_and_equip_affixes.sql` / `20261231090000_phase_c13b_drop_only_10slot_gear.sql`)** 본문을 기반으로 증분 확장하여 `C1~C14` 품목·제작·스킬·동행·성향·수호 결의단·가속/전술 형상·불안정 무구·고룡 레어·10슬롯 장비·감정 접두 옵션(`affix_id`) 로직이 유실되지 않게 한다.
4. **불변식 ④ — 무증상 `localStorage` 폴백 금지**:
   - 서버 권위 RPC 실패 시 로컬 상태만 임의로 성공 처리하거나 덮어쓰지 않으며, 반드시 `showSaveAlertBanner` 경고 배너 및 명시적 에러 피드백(`RPC_NOT_DEPLOYED`, `NETWORK_ERROR`, `INVALID_SESSION` 등)을 반환한다.
5. **불변식 ⑤ — 공유 Supabase(`GOWON`) 불가침 및 테이블 상한 고정**:
   - 운영 백엔드는 공유 Supabase 프로젝트 **`GOWON`(`jlxsngavjjsflsmuzryk`)** 이다. (별도 프로젝트인 **`GOWON사천성`(`jetqghsrndiwfblbjmpn`)** 은 완전히 분리된 다른 DB이며 절대 건드리지 않는다.)
   - `GOWON` 내 타 앱 보호 테이블 8종(`gowon_accounts`, `gowon_rankings`, `gowon_lounge_chats`, `gowon_monthly_entries`, `gowon_monthly_claims`, `gowon_attendance_claims`, `user_coupons`, `eosa_players`)은 조회·수정·권한 변경을 절대 금지한다.
   - 발트라 연대기 전용 **활성 코어 테이블 18개(레거시 매핑 포함 물리 19개 상한 고정)** 외에 **신규 테이블을 추가 생성하지 않는다**(필요 시 기존 테이블에 `ADD COLUMN IF NOT EXISTS`로 멱등 확장).
   - 모든 SQL 마이그레이션은 `docs/sql-settings.md` 8대 멱등 규칙과 `SET search_path = public, extensions`, 명시적 `REVOKE ALL ... FROM PUBLIC; GRANT EXECUTE ... TO anon, authenticated; NOTIFY pgrst, 'reload schema';`를 준수한다.
6. **불변식 ⑥ — 무료 티어 부하 예산 & Realtime 절감 패치(`5e9bfd5`) 보호**:
   - 어떤 신규 맵/전장을 추가하더라도 클라이언트당 Realtime 채널은 **총 6채널(전역 2 + 현재 맵 4)** 을 초과하지 않는다.
   - 백그라운드 추가 주기 폴링 `0건`: 전역 상태 요약은 기존 `0014`의 `api_social_snapshot`(기본 45초 주기) 응답 필드에 편승하고, 자동 저장은 `saveGate.js` dirty 게이트로만 호출한다.
   - 솔로 무전송 게이트(주변 원격 유저 0명 시 이동·전투 브로드캐스트 생략), 평타 `sendFx` 무전송(원격 공격 모션·타격 이펙트는 12타일 가시 반경 내 로컬 합성), `trackPresence` 5초 트레일링 쓰로틀, 12타일 가시 반경 컬링, OLED 절전 시 캔버스 드로우·파티클·카메라 쉐이크·Web Audio 연산 생략을 훼손하지 않는다.

---

## 1. 프로젝트 개요 및 핵심 스펙

| 항목 | 현재 운영 스펙 (Phase C51 완결 기준) |
| --- | --- |
| 정식 명칭 | **발트라 연대기 (Valtra Chronicle)** |
| 배포 URL | `https://feelsolids-oss.github.io/single-lineage/` (`main` 브랜치 푸시 시 GitHub Actions 자동 배포) |
| 운영 Supabase | 프로젝트 **`GOWON`** (`https://jlxsngavjjsflsmuzryk.supabase.co`, 클라이언트에는 공개 `anon` 키만 사용) |
| 동시접속 정원 | 월드(방 코드)당 **최대 20인** (`0013_capacity_20_and_ranking`, 활성 세션 TTL 90초 / 하트비트 25초) |
| 인증 방식 | 비밀코드 + 닉네임(2~10자) + 4자리 PIN (서버 SHA-256 해시 검증, 5회 실패 시 60초 잠금) |
| 레벨 / 강화 상한 | 캐릭터 **Lv.60** (`levelCurve.js` 3구간 곡선) / 장비 강화 **최대 +30** (일반 무기 +6·방어구 +4 안전, 불안정 고대 무구 +1/+0 안전, +7부터 `결속의 심연 결정` 촉매 및 `+2 도약` `비전 도약 강화 서` 지원) |
| 그래픽 규격 (트랙 B 하이브리드) | **고전 성채 타이틀 표지(`640×360` + 실시간 쌍횃불·불씨·검문장) + 엔티티 아틀라스 58종 중 43종 + 통합 아이템 아이콘 155종(`512×320`) + 10바이옴 월드 지형·2.5D 절벽(`1344×1140`) & 환경 프롭(`960×640`) 고디테일 PNG 완비**(전술 형상 6종 `768×512` 전 단계 2관절 교차 보행 리깅 + 보스 6종 `960×640` + 일반 몬스터 22종 `672×448` + 동행 4종 `480×320` + 마을 NPC 3종 `672×448` + 포탈·성소 제단 2종 + `item_icons_atlas.png` + `world_terrain_tiles_atlas.png` + `world_env_props_atlas.png` + `title_citadel_cover.png`, 미로드/오프라인 시 절차적 폴백) · **영웅/전설 드롭 다층 빛기둥 & +7~+30 5단계 직업별 무기 검기 오라** · **궁극기 4종·18종 스킬 & 6보스 예고 장판/폭발 다크 판타지 VFX** · **`VALTRA_PALETTE_32` 다크 판타지 톤** · 석판·청동 리벳 로그인 성문·10슬롯 캐릭터 페이퍼돌 장비창·9-Slice UI·오브 HUD |
| 반응형 뷰포트 | `layoutMode.js` 3모드(`portrait` 세로 / `square` 정사각·폴더블 / `landscape` 가로) + 저높이(`<= 500px`) 2단 분할 성문·모달 |
| 사운드 규격 | `soundEngine.js` 100% Web Audio 절차적 합성 (BGM `title/town/field/boss` 4테마, 성문 석판 걸쇠·석문 개방 뿔피리·4직업 공격/스킬/궁극기 4종/치명타·도약 강화·고룡 포효/화염 브레스 합성음, 동시 8채널·50ms 스로틀·3계층 음소거) |
| 콘텐츠 볼륨 | **4개 클래스(총 18개 스킬)** · **10개 장비 슬롯(무기·보조·투구·갑옷·망토·장갑·부츠·반지1·반지2·목걸이)** · **8종 감정 접두 각인 × 5단계 티어 단일화(예리한·맹공의·견고한·회복의·정화의·흡혈의·탐욕의·결계의 1~5단계, 중복 부옵션 제거) + 영웅 이상 미감정 드롭(`identify_scroll` 상점 전용 100 뎅 · 감정 완료 전용 결과 팝업 · 8×5 최소~최대 수치표) + 엔드 감정 재연마(영웅 10만 / 전설 50만 뎅)** · **인게임 드랍처 도감 & 사냥터 바로가기(`G`)** · **12개 맵(보스 출현 잡몹 500마리당 1회)** · **28종 몬스터(보스 6종 · 전 보스 18패턴 광역 공격 & 카이팅 방지 충격파)** · **103종 아이템(상점 32종 · 감정 주문서 100 뎅 상점 단독 판매 · 정화의 성수 제거 · 축복의 강화 서 및 신규 장갑/부츠/반지/목걸이 드랍/보상 전용)** · **23개 제작 레시피** · **4종 동행** · **6단계 전술 형상** · **좌상단 통합 버프창 & 전투 화면 집중(전체 UI 숨김/펼치기) 토글** |
| 검증 현황 | SQL 마이그레이션 **56개**(**활성 코어 테이블 18개(레거시 매핑 포함 물리 19개 상한 고정)** / RPC **72개**), Vitest 단위 테스트 **92개 파일 · 549개 케이스** 전원 PASS |

---

## 2. 디렉터리 및 모듈 아키텍처 맵

```text
single-lineage/
├─ index.html                     # 로그인 오버레이 + 반응형 HUD + 모달 컨테이너 + 구버전 번들 404 자가복구 가드
├─ vite.config.js / vitest.config.js
├─ public/                        # sw.js (문서 no-cache 재검증), manifest.webmanifest, icons/
├─ data/                          # 무코드 확장 월드 데이터 (schemaVersion: 1)
│  ├─ classes.json                # 4직업 초기 스탯·성장치·시작 장비·스킬 목록
│  ├─ items.json                  # 103종 아이템(10슬롯 장비 65종 + 스택형 38종) + enhanceRules + craftRecipes(23종) + companions 메타
│  ├─ monsters.json               # 28종 몬스터 (보스 6종, 종족·원소 tags, AI 아키타입, 복합 보스 패턴)
│  ├─ drops.json                  # 28개 드롭 테이블 (drops_<monster_id>)
│  ├─ maps.json                   # 12개 맵 (크기, 포탈, 스폰존, warZone, 성소 제단, 협곡·고룡 둥지)
│  └─ talents.json                # 직업별 3티어 6노드 특성 트리 (최대 15포인트)
├─ src/
│  ├─ main.js                     # 앱 부트스트랩, SW 업데이트 감지, preloadError 복구
│  ├─ core/                       # [순수 규칙 SSOT — DOM/Canvas/네트워크 의존 0건]
│  │  ├─ gameEngine.js            # <= 200줄 엔진 조립 파사드 (window.GameEngine 노출, 시그니처 불변)
│  │  ├─ equipmentSlots.js        # 10-슬롯 장비 SSOT(무기·보조·투구·갑옷·망토·장갑·부츠·반지1/2·목걸이) & 레거시 이관
│  │  ├─ equipAffixes.js          # 드랍 장비 감정 접두 옵션 8종(예리/맹공/견고/회복/정화/흡혈/탐욕/결계) 롤링·스탯 합산 SSOT
│  │  ├─ dropCodex.js             # 인게임 드랍처 도감 카탈로그·부위/등급/드랍전용 필터·사냥터 원클릭 이동 검증 SSOT
│  │  ├─ ancientRelicAwakening.js # Lv.60 만렙 초과 경험치 4대 고대 유물 각인(40단계) & 10-슬롯 장비 각성(50성) 순수 규칙 SSOT
│  │  ├─ rules.js                 # 전투 데미지·명중·회피·강화·종족/원소 상성·수호 결의단 오라 통합 수식
│  │  ├─ levelCurve.js            # Lv.1~60 3구간 필요 경험치 및 고레벨 스탯 스케일링
│  │  ├─ combatContract.js        # 공격 모션 FSM(windup/strike/recovery)·다단 히트·피격 리액션 계약
│  │  ├─ talents.js               # 특성 포인트 계산 및 스탯 보너스 집계
│  │  ├─ skillBook.js             # 18종 스킬 카탈로그, 슬롯 매핑, 비전 각인서 해금 검증
│  │  ├─ partySynergy.js          # 혼합 클래스 시너지(+3~9% ATK) 및 철갑기사 탱커 기여도 하한
│  │  ├─ expBatcher.js            # 파티 경험치(100/130/155/180%) 배치 누적 및 정산 큐
│  │  ├─ shopPurchase.js          # 상점 대량 구매(1~999) + 혼돈 할증(+20/+35%) + 수호 결의단 감면(-5%)
│  │  ├─ crafting.js              # 대장장이 철루 제작 레시피 평가·최대 제작 가능 수량·비전 각인서 검증
│  │  ├─ itemSources.js           # 아이템별 몬스터 드롭/상점/제작/성소 보급 획득처 역추적 SSOT
│  │  ├─ movementScrolls.js       # 속삭임 귀환 서·무작위 도약 서 판정 및 안전 타일 탐색
│  │  ├─ worldClock.js            # 패킷 0건 UTC 결정론적 day/dusk/night(및 dawn) 시간대 위상 산출 SSOT
│  │  ├─ alignment.js             # 성향 5단계·PvP 변동치·혼돈 현상금(20% 소각)·성소 속박·속죄 비용·각인전 면책
│  │  ├─ companions.js            # 사역마·원소 정령 4종 오라·협동 타격·600초 소환 타이머·자동 재소환 규칙
│  │  ├─ tacticalForms.js         # 1·2단 가속 도핑 및 레벨별 6단계 전술 형상 변신·비선공 경계·장판 감쇄 SSOT
│  │  ├─ sanctuaryWar.js          # 패킷 0건 4시간 주기 성소 각인전 위상(standby/active/cooldown) 및 기여도 산식
│  │  ├─ autoPolicy.js            # 스마트 오토 우선순위(위기 귀환 > 회복 > 버프/동행 > 스킬 > 타깃 탐색)
│  │  ├─ autoSettingsStore.js     # 오토 세부 정책 로컬 저장·하위 호환 마이그레이션
│  │  ├─ pollPolicy.js            # 탭 가시성·절전·활동 상태 기반 적응형 폴링 주기 계산
│  │  ├─ saveGate.js              # 의미 있는 변경(dirty) 발생 시에만 지터 주기로 저장 허용
│  │  └─ powerSave.js             # OLED 절전 오버레이 상태 및 누적 세션 보상 집계
│  ├─ game/                       # [런타임 게임 도메인 — 공용 ctx = { state, actions } 공유]
│  │  ├─ renderer.js              # 타일맵·제단 문양·접지 그림자·몬스터·원격 유저·동행·휘장·장판·VFX 렌더링
│  │  ├─ entities.js              # 플레이어·몬스터 엔티티 생성·스탯 재계산·리스폰·Presence 프로필
│  │  ├─ combat.js                # 근접/원거리/스킬/동행 협동 타격·보스 장판·드롭·각인전 기여도 적립
│  │  ├─ input.js                 # 터치 조이스틱·키보드·캔버스 클릭 타깃팅·포탈 진입
│  │  ├─ loop.js                  # 고정 델타 메인 루프·월드 시계·동행/각인전 20초 배치 플러시·Presence 메타
│  │  ├─ remotePlayers.js         # 원격 캐릭터 보간·12타일 컬링·무패킷 공격 이펙트 로컬 합성·휘장 동기화
│  │  └─ viewportCamera.js        # 3모드 카메라 추적·줌/클램프·마이크로 쉐이크 오프셋
│  ├─ ai/                         # monsterAI.js, bossPattern.js(원형·직선 예고 장판), behaviors/{melee,ranged,flee,summoner}.js
│  ├─ data/                       # loader.js, registry.js, schema.js, gameData.js
│  ├─ net/                        # [네트워크 & 공유 오픈필드 동기화]
│  │  ├─ netConfig.js             # SUPABASE_URL (jlxsngavjjsflsmuzryk) + 공개 ANON KEY
│  │  ├─ storage.js               # 모든 서버 권위 RPC 래퍼 + 세션 복구 + 경고 배너 (무증상 로컬 폴백 금지)
│  │  ├─ realtime.js              # 6채널 관리(전역 2 + 현재 맵 4) + 솔로 무전송 게이트 + 브로드캐스트 쓰로틀
│  │  ├─ presence.js              # 맵별 접속자 추적 + 5초 트레일링 쓰로틀 + 성향/동행/수호 휘장 경량 메타
│  │  ├─ openFieldHost.js         # 맵 내 최저 characterId 기반 결정론적 호스트 선출 및 무중단 자동 승계
│  │  ├─ openFieldCombat.js       # 공통 몬스터 HP·어그로·4직업 협공·막타 단일 보상 정산·원격 타격 메타
│  │  ├─ monsterSnapshot.js       # 오픈필드 몬스터 상태 스냅샷 직렬화/보간
│  │  ├─ social.js                # 파티·거래·우편·결의단·공용 창고·성소 각인전 스냅샷(0014 45s) 연동
│  │  ├─ chat.js / session.js / interp.js
│  ├─ gfx/                        # atlasManifest.js(58종 시트), itemIconAtlas.js(148종 32x32 통합 아이콘), worldTerrainAtlas.js(10바이옴 지형·2.5D 절벽·환경 프롭), lootAndAuraFx.js(빛기둥·검기), skillAndBossVfx.js(18스킬·6보스 장판 VFX), combatFx.js, motionRenderer.js, uiAtlas.js
│  ├─ render/                     # spriteBank.js (정적 오프스크린 파츠·2.5D 절벽·협곡/화산 타일·고룡 대형 실루엣·접지 그림자 베이킹 캐시)
│  ├─ audio/                      # soundEngine.js
│  ├─ ui/                         # uiController.js, titleGateScene.js(고전 성채 오프닝 표지·쌍횃불/불씨·검문장), paperDollView.js,
│  │                              # dropCodexPanel.js(인게임 드랍 도감 & 사냥터 즉시 이동), inventoryScrollGuard.js, craftingPanel.js,
│  │                              # companionPanel.js, skillBookPanel.js, talentPanel.js, enhanceView.js, autoPolicyPanel.js,
│  │                              # chatPanel.js, layoutMode.js, palette.js(VALTRA_PALETTE_32), *Sprites.js, style.css
│  └─ world/                      # mapGen.js (절차적 지형·충돌 타일·2.5D 절벽 비트마스크·테마 데코 프롭·제단 영역 생성)
├─ scripts/                       # 7대 검증 및 운영 백업 스크립트 (하단 6장 참조)
├─ supabase/migrations/           # 0001 ~ 20261231100000 총 31개 멱등 SQL 마이그레이션
└─ tests/unit/                    # Vitest 단위·회귀 테스트 스위트
```

---

## 3. 월드 & 콘텐츠 마스터 카탈로그 (`data/*.json`)

### 3.1 4개 클래스 및 비전 각인서 해금 스킬 (`data/classes.json`, `src/core/skillBook.js`)

| 클래스 (`id`) | 역할 / 무기 | 기본·성장 스킬 | 비전 각인서 해금 궁극 스킬 (`C4`) |
| --- | --- | --- | --- |
| **철갑기사** (`knight`) | 전열 탱커 / 대검·방패 | `shock_stun`(충격 스턴), `counter_stance`(반격 태세) | **`ironwall_roar` (철벽의 포효)** ← `tome_ironwall_roar` |
| **숲의 엘프** (`elf`) | 원거리 명사수 / 장궁 | `triple_arrow`(삼연사), `soul_convert`, `gale_bow`, `bind_arrow` | **`spirit_pierce_arrow` (정령의 관통살)** ← `tome_spirit_pierce_arrow` |
| **흑마법사** (`wizard`) | 광역 마도·치유 / 지팡이 | `meteor_strike`(유성 낙하), `mass_heal`, `mana_bolt`, `single_heal`, `mana_shield`, `mana_drain` | **`holy_light_judgment` (성광 심판)** ← `tome_holy_light_judgment` |
| **그림자 암살자** (`dark`) | 초근접 폭딜 / 쌍검 | `shadow_strike`(그림자 강타), `shadow_evasion`(그림자 회피) | **`abyss_fang` (심연 송곳니)** ← `tome_abyss_fang` |

### 3.2 전체 맵 12종 및 포탈 연결망 (`data/maps.json`)

| 맵 ID | 공식 명칭 | 유형 | 크기 | 권장 레벨 / 특징 | 연결 포탈 |
| --- | --- | --- | --- | --- | --- |
| `whisper_isle` | **속삭임 섬** | `town` | 26×26 | 안전지대 마을 (상점·철루 제작/강화·개인/결의단 창고·성소 속죄 제단) | `dawn_meadow`, `ash_forest`, `waveend_isle`, `sanctuary_citadel` |
| `dawn_meadow` | **새벽 수련 평원** | `field` | 32×32 | Lv.1~8 초보자 안전 파밍 (보스 없음) | `whisper_isle`, `ash_forest` |
| `ash_forest` | **잿빛 숲** | `field` | 44×44 | 초중반 수인·언데드 사냥터 (필드 보스 강림) | `whisper_isle`, `scale_valley` |
| `waveend_isle` | **파도끝 섬** | `field` | 34×34 | 해안 중급 사냥터 | `whisper_isle`, `ash_forest` |
| `scale_valley` | **비늘 골짜기** | `field` | 38×38 | 중고급 골렘·반마족 협곡 | `ash_forest`, `hellfire_plain`, `black_scale_canyon` |
| `hellfire_plain` | **업화 벌판** | `field` | 40×40 | 상급 화염·강령 사냥터 (지하 던전·협곡 입구 보유) | `scale_valley`, `whisper_isle`, `forgotten_crypt_b1`, `black_scale_canyon` |
| `forgotten_crypt_b1` | **망각의 지하 묘지 1층** | `dungeon` | 36×36 | Lv.37~44 언데드·도굴꾼 던전 (`C1-Lite`) | `hellfire_plain`, `forgotten_crypt_b2` |
| `forgotten_crypt_b2` | **망각의 지하 묘지 2층** | `dungeon` | 40×40 | Lv.45~52 중층 던전 · 보스 **납골당 수문장 모르가(Lv.49)** | `forgotten_crypt_b1`, `abyss_altar_b3` |
| `abyss_altar_b3` | **심연의 제단 3층** | `dungeon` | 42×42 | Lv.53~60 심층 엔드 던전 · 보스 **심연의 패왕 발카르(Lv.60)** | `forgotten_crypt_b2` |
| `sanctuary_citadel` | **결의의 성소** | `field` (`warZone: true`) | 38×38 | Lv.48~60 결의단 각인전 전장 · 중앙 **각인의 제단(반경 3.5타일)** · 보스 **성물 수호자 아르콘(Lv.58)** | `whisper_isle` |
| `black_scale_canyon` | **검은 비늘 협곡** | `field` (`warZone: false`) | 46×46 | Lv.52~58 최상위 현무암 야외 오픈필드 (`C12`) · 야외 보스 **검은 비늘 패주 카르곤(Lv.58)** | `scale_valley`, `hellfire_plain`, `ashen_wyrm_lair` |
| `ashen_wyrm_lair` | **잿빛 고룡의 둥지** | `dungeon` (`warZone: false`) | 40×40 | Lv.58~60 최심층 화산 고룡 보스 레어 (`C12`) · 최종 보스 **잿빛 고룡 벨코르(Lv.60)** | `black_scale_canyon` |

### 3.3 몬스터 28종(보스 6종) 및 종족·원소 태그 (`data/monsters.json`)

- **일반 필드 (11종)**:
  - `meadow_hound`(들판 들개, Lv.1, `beast`), `reed_boar`(갈대밭 멧돼지, Lv.2, `beast`), `orc_warrior`(오크 전사, Lv.2, `humanoid`), `skeleton_archer`(해골 병사 궁수, Lv.5, `undead`), `wolf_kin`(이리수인, Lv.9, `beast`), `bear_kin`(곰수인, Lv.13, `beast`), `hoof_archer`(반마족 궁수, Lv.17, `demon`), `stone_golem`(돌 골렘, Lv.22, `construct`), `flame_imp`(불꽃 임프, Lv.27, `fire`), `ash_necromancer`(잿빛 강령술사, Lv.36, `undead`)
  - **[필드 보스]** `ember_tomb_lord` (**잿불왕 무덤군주**, Lv.35, HP 27,500, `undead`+`fire`)
- **지하 미궁 3개 층 (`C1-Lite`, 8종)**:
  - 1층: `crypt_pike_skeleton`(무덤 해골 창병, Lv.39, `undead`), `decayed_arbalist`(부패한 석궁병, Lv.43, `undead`), `abyss_grave_robber`(심연 도굴꾼, Lv.46, `humanoid`)
  - 2층: `bloodstone_executor`(혈석 집행자, Lv.50, `demon`), **[2층 보스]** `ossuary_warden_morga` (**납골당 수문장 모르가**, Lv.49, HP 58,000, `undead`+`construct`)
  - 3층: `void_necromancer`(공허의 강령 사제, Lv.54, `undead`), `abyss_iron_guard`(심연 철갑 수호병, Lv.58, `construct`), **[3층 최종 보스]** `abyss_lord_valkar` (**심연의 패왕 발카르**, Lv.60, HP 96,000, `demon`+`undead`)
- **결의의 성소 전장 (`C7`, 3종)**:
  - `sanctuary_sentinel`(성소 철갑 파수병, Lv.52, `melee`, `construct`), `sanctuary_arc_priest`(성소 비전 사제, Lv.55, `ranged`, `humanoid`)
  - **[성소 중심 보스]** `sanctuary_relic_warden` (**성물 수호자 아르콘**, Lv.58, HP 88,000, 원형+직선 2종 예고 장판, `construct`)
- **검은 비늘 협곡 & 잿빛 고룡의 둥지 (`C12`, 6종)**:
  - 협곡 일반 4종: `canyon_ossified_lancer`(협곡 골각 창기병, Lv.53, `melee`, `undead` — Lv.52 전술 형상 비선공 경계·야간 폭주 대상), `crag_horn_crusher`(암벽 거각 분쇄자, Lv.55, `melee`, `beast`), `canyon_storm_sorcerer`(협곡 흑뢰 마도사, Lv.56, `ranged`, `humanoid`+`undead` — 야간 폭주 대상), `canyon_ember_wing`(협곡 화염 비수, Lv.57, `ranged`, `fire`+`beast`)
  - **[협곡 야외 보스]** `black_scale_overlord` (**검은 비늘 패주 카르곤**, Lv.58, HP 78,000, 직선 화염 브레스+근접 충격파 원형 장판, `fire`+`beast`)
  - **[둥지 최종 보스]** `ashen_archwyrm_velkor` (**잿빛 고룡 벨코르**, Lv.60, HP 128,000, 광폭 직선 업화 브레스+3분화구 다중 화산 폭발 예고 장판, `fire`+`demon` — `정화의 성수` 대 `demon` 상성 유효)

---

## 4. 클래식 업데이트 핵심 시스템 명세 (`#0` & `Phase C1 ~ C12`)

### 4.1 성장 · 강화(+30) · 귀속 촉매 (`P-G2`, `0016`, `Phase C1-B`)
- **레벨 곡선 (`levelCurve.js`)**: Lv.1~40 완만 성장, Lv.41~52 중반 정체 완화, Lv.53~60 엔드게임 3구간 곡선. Lv.60 도달 시 필요 경험치 0 고정.
- **강화 & 귀속 촉매**: 무기 +6 / 방어구 +4 안전 강화, 최대 **+30**. +7 이상 고강화 구간에서 귀속 재료 **`bound_abyss_crystal` (결속의 심연 결정, `bound: true`)** 을 촉매로 투입해 성공률을 보정할 수 있다.
- **귀속 아이템 격리**: `bound_abyss_crystal` 및 `bound: true` 아이템은 개인 창고 보관은 가능하나 **1:1 거래, 우편 첨부, 결의단 공용 창고 입고가 클라이언트와 DB 양쪽에서 엄격히 차단**된다.

### 4.2 파티 시너지 · 배치 경험치 · 오픈필드 협공 (`P-G3`, `#0`)
- **혼합 클래스 시너지 (`partySynergy.js`)**: 서로 다른 직업이 파티를 구성할수록 공격력 **+3% ~ +9%** 및 직업별 고유 파티 오라 발동. 전열에서 피격·어그로를 전담하는 `철갑기사`(`knight`)를 위해 기여도 하한 보장 수식이 내장되어 있다.
- **파티 경험치 배율 (`expBatcher.js`)**: 1인 `100%` / 2인 `130%` / 3인 `155%` / 4인 풀파티 **`180%`** 총량 보너스(만렙 혼합 파티 정산 가드 포함, 배치 RPC로 DB 부하 최소화).
- **오픈필드 공유 전투 (`openFieldHost.js`, `openFieldCombat.js`)**: 같은 맵 접속자 중 결정론적 선출 호스트가 공통 몬스터 AI·HP를 조율하고 이탈 시 즉시 무중단 승계된다. 타격마다 DB RPC를 호출하지 않고 막타 단일 정산으로 스틸 및 중복 보상을 차단한다.

### 4.3 이동 주문서 & 스마트 오토 위기 탈출 (`Phase C2`)
- 신규 상점·드롭 주문서 2종 (`movementScrolls.js`):
  - `whisper_return_scroll` (**속삭임 귀환 서**, 150 크로니아): 즉시 `속삭임 섬` 안전 좌표로 귀환(모션 FSM 초기화·보간 즉시 스냅).
  - `random_leap_scroll` (**무작위 도약 서**, 115 크로니아): 현재 맵 내 비충돌 안전 타일로 즉시 도약(솔로 무전송 게이트 우회 방지 적용).
- **스마트 오토 위기 귀환 (`autoPolicy.js`)**: HP 임계치 위기 또는 회복약 고갈 시 자동 귀환 정책이 최우선 발동해 캐릭터 사망을 방지한다(성소 속박 상태에서는 귀환/도약 차단).

### 4.4 종족·원소 상성 & 정화의 성수 & 결정론적 시계 (`Phase C3`)
- **종족·원소 태그**: 무기·스킬·버프의 대 언데드/마족/구조체/인간형 추가 피해 태그가 `rules.js` 데미지 공식에 반영된다.
- **`holy_water` (정화의 성수, 260 크로니아)**: 일정 시간 언데드(`undead`) 및 마족(`demon`) 대상 추가 성속성 피해를 부여하는 소모품(상점 판매 + 오토 자동 유지 지원).
- **결정론적 월드 시계 (`worldClock.js`)**: 서버 패킷 0건으로 UTC 타임스탬프(`nowMs`) 모듈러 연산만 이용해 전 클라이언트가 동일한 **`day / dusk / night`**(새벽 `dawn` 전이 포함) 시간대 위상을 산출하는 SSOT다. 화면 색온도·등불 조명 계수(`ambientDarkness`, `lanternIntensity`) 및 야간 언데드 각성·향후 야간 몬스터 기믹 확장의 단일 기준점으로 사용한다(인자 생략 시 테스트 결정론 보호를 위해 기본값 `'day'` 반환).

### 4.5 대장장이 철루 제작 공방 & 비전 각인서 & 재료 획득처 (`Phase C4`)
- **제작 공방 (`crafting.js`, `craftingPanel.js`, `api_craft_item`)**:
  - 총 **13개 레시피** (`weapon` 영웅 무기 4종 `craft_sword_ashforged / craft_bow_ironwood / craft_staff_ashbone / craft_dual_fangblade`, `armor` 영웅 방어구·보조장비 4종 `craft_helm_ashguard / craft_armor_hellforged / craft_sub_boneward / craft_sub_ember_talisman`, `arcane` 비전 각인서 4종 합성 + `별철 고순도 정련`).
  - **재료 획득처 역추적 (`itemSources.js`)**: 제작 공방 UI에서 투입 재료 행을 클릭하면 `▼ 획득처` 패널이 펼쳐지며 해당 재료를 드롭하는 몬스터(레벨·확률 순), 출현 사냥터, 상점/제작 경로를 즉시 안내한다.
- **비전 각인서 영구 습득 (`api_learn_skill_tome`)**: 클래스·최소 레벨 검증 후 `characters.unlocked_skills`(JSONB 배열)에 서버 권위로 영구 기록되며, `api_save_progress`는 이 컬럼을 절대 덮어쓰지 않고 보존한다.

### 4.6 성향 5단계 · 상점 혼돈 할증 · 혼돈 현상금 · 성소 속죄 (`Phase C5`)
- **성향치(`0 ~ 1000`) 5단계 (`alignment.js`)**:
  1. `deep_chaos` (**심연의 혼돈**, `0 ~ 149`): PvP 대인 피해 `+10%`, 상점 구매 **`+35%` 할증**, 사망 경험치 손실 `8.0%`, 사망 시 **성소 속박 `25초`**
  2. `chaos` (**혼돈**, `150 ~ 299`): PvP 대인 피해 `+6%`, 상점 구매 **`+20%` 할증**, 사망 경험치 손실 `6.5%`, 사망 시 **성소 속박 `15초`**
  3. `neutral` (**중립**, `300 ~ 699`): 기본 단가(`1.00x`), 사망 경험치 손실 `5.0%`
  4. `order` (**질서**, `700 ~ 849`): 방어/생존 보너스, 사망 경험치 손실 `3.5%`
  5. `deep_order` (**고결한 질서**, `850 ~ 1000`): 상위 방어 보너스, 사망 경험치 손실 `2.0%`
  *(Lv.1~10 초보자 및 Lv.60 만렙은 사망 경험치 손실 0%)*
- **무인플레이션 혼돈 현상금 (`api_pvp_attack`)**: 혼돈/심연의 혼돈 캐릭터 처치 시 피해자 보유 크로니아의 `3%(상한 3,000)` / `5%(상한 6,000)`를 징수해 **20%는 세금으로 영구 소각**하고 **80%만 처치자에게 지급**한다(동일 대상 10분 내 반복 처치 어뷰징 차단).
- **성소 속죄 기원 (`api_atone_alignment`)**: `속삭임 섬`에서 크로니아를 소각해 혼돈 성향을 중립 하한(`300점`)까지만 단계별(`1~12단계`)로 회복할 수 있다.

### 4.7 사역마 · 원소 정령 동행 시스템 (`Phase C6`)
- **동행 4종 (`companions.js`, `companionPanel.js`, `api_unlock_companion`)**:
  1. `ash_wolf_familiar` (**잿빛 이리 사역마**, 물리 근접, `contract_ash_wolf`): 이속 `+4%`, 공속 `+3%`, 2.5초 주기 협동 타격
  2. `abyss_bone_sentinel` (**심연 해골 파수꾼**, 암흑 근접, `contract_bone_sentinel`): 방어력 `+4`, 보스 예고 장판 피해 `-8%`, 2.8초 주기 협동 타격
  3. `verdant_wind_spirit` (**신록의 바람 정령**, 바람 원거리, `contract_wind_spirit`): MP 회복 `+2`, 원거리 명중 `+3%p`, 2.4초 주기 협동 타격
  4. `hellfire_ember_spirit` (**업화의 불꽃 정령**, 화염 원거리, `contract_ember_spirit`): 치명타 확률 `+3%p`, 2.6초 주기 협동 타격
- **소환 및 동기화**: 동행 계약석으로 `characters.unlocked_companions`에 영구 해금 후, 상점 소모품 **`soul_bond_stone` (영혼 결속석, 320 크로니아)** 1개를 소모해 **600초(10분)** 동안 소환한다(오토 자동 재소환 지원). 현재 소환된 동행 ID는 `presence.js` 경량 메타데이터에 포함되어 타 유저 화면에서도 캐릭터 곁을 따라다니며 렌더링된다.

### 4.8 결의단 성소 각인전 (`Phase C7` 엔드 콘텐츠)
- **패킷 0건 결정론적 스케줄러 (`sanctuaryWar.js`, DB `get_sanctuary_war_state`)**:
  - **4시간(`14,400초`) 주기**로 회차(`cycle_id`: `sw_<index>`)가 자동 전환된다.
  - 매 주기 첫 **20분(`1,200초`) `active`(각인전 진행)** → 직후 **10분(`600초`) `cooldown`(정산 직후)** → 나머지 **3시간 30분 `standby`(대기)**.
- **기여도 산식 & 20초 배치 정산 (`computeSanctuaryContribution`, `api_submit_sanctuary_score`)**:
  - `active` 위상 중 결의단 소속 캐릭터가 `결의의 성소`(`sanctuary_citadel`)에서 ① 성소 몬스터·`성물 수호자 아르콘` 타격/처치, ② 중앙 `각인의 제단`(반경 `3.5`타일) 점유 유지, ③ 타 결의단원 제압, ④ `철갑기사` 전열 피격/방어 기여 시 점수를 획득한다.
  - 타격마다 RPC를 호출하지 않고 **20초 주기 배치**(또는 보스 처치/각인 확정 직전)로만 제출하며, 서버는 단일 배치 상한(`600점`) 캡과 `p_batch_key` 중복 방지(`audit_log` 검증) 후 `guilds.sanctuary_score`에 원자 누적한다.
- **성소 각인 확정 & 비귀속 공용 창고 보급 (`api_imprint_sanctuary`)**:
  - 최소 요구 점수(`150점`) 이상을 달성한 현재 회차 **1위 결의단의 결의단장(`leader`) 또는 부단장(`officer`)** 이 중앙 `각인의 제단`(반경 3.5타일 이내)에서 호출한다.
  - 승리 결의단의 `sanctuary_holder_until`을 다음 각인전 종료 시점까지 갱신하고, 회차당 1회(`sanctuary_reward_cycle`) **`guild_warehouse_items`에 100% 비귀속(`bound: false`) 보급품 패키지**(축복의 강화 서, 영혼 결속석, 정화의 성수, 속삭임 귀환 서, 농축 회복약)를 멱등 입고하며 전역 공지(`notices`)를 발행한다.
- **공식 교전 성향 면책**: `sanctuary_citadel` 내부에서 각인전 `active` 위상 중 **서로 다른 결의단 소속 캐릭터 간 발생한 PvP 처치**는 공식 성소 교전으로 판정하여 **혼돈 성향 하락 페널티(`0`), 현상금 징수(`0`), 사망 성소 속박(`0초`)을 모두 면제**한다.
- **성소 수호 결의단 혜택 (`성소 수호의 축복`)**:
  1. **상점 5% 감면 (`0.95x`, `9500 bps`)**: 수호 결의단원이 **비혼돈(`중립 / 질서 / 고결한 질서`)** 성향일 때 상점 전 품목(31종, 1~999개 대량 구매 포함) 단가 `5%` 감면 및 `[성소 수호 감면 -5%]` 배지 표시. *(주의: `혼돈 / 심연의 혼돈` 성향일 때는 감면 없이 기존 `+20% / +35%` 혼돈 할증이 우선 적용됨!)*
  2. **전투 수호 오라**: 수호 결의단원에게 **최대 HP `+3%`** 및 **보스·예고 장판 피해 `-4%`** 부여(`sim-balance.mjs` 기본 캐릭터는 `isSanctuaryHolder = false`이므로 기존 밸런스 밴드 무결성 유지).
  3. **황금 성소 휘장**: `presence` 경량 `isSanctuaryHolder` 플래그를 통해 수호 결의단원 이름표 옆에 32색 팔레트 내 황금빛 픽셀 성소 휘장을 렌더링한다(OLED 절전 시 생략).

### 4.9 절차적 타격·피격 디테일 고도화 (`Phase C8`)
- `combatContract.js`, `combatFx.js`, `renderer.js`를 확장해 외부 바이너리 0건으로 4클래스 무기 궤적, 치명타/약점 타격 플래시·히트스톱·마이크로 넉백·파티클 스파크, 피격 방향별 리액션을 통합 구현했다(OLED 절전 및 12타일 AOI 밖에서는 자동 생략).

### 4.10 다크 판타지 오브 HUD · 원형 미니맵 · 2.5D 지형 (`Phase C9`)
- **다크 판타지 오브 HUD**: 좌·우측 HP/MP 액체 수위 오브(위기 시 맥동), 10Hz 스로틀 원형 미니맵, 70줄 FIFO 컬러 전투로그, 4클래스 초상화 파티 카드를 3모드 반응형 뷰포트(`portrait/square/landscape`)로 정돈했다.
- **2.5D 절벽·유적·화산 바이옴 지형 (`mapGen.js`, `worldTerrainAtlas.js`, `spriteBank.js`)**: 결정론적 4방향 비트마스크(`cliff_front`, `cliff_ridge`, `cliff_edge`)와 테마별 비충돌 환경 데코 프롭(밀도 4~7%, 포탈/제단 금지 반경 보호) 위에 12개 맵을 10종 고유 다크 판타지 바이옴(`isle_plaza`, `dawn_meadow`, `wave_coast`, `ash_woods`, `valley_ruins`, `forgotten_crypt`, `sanctuary_citadel`, `hellfire_waste`, `basalt_canyon`, `volcanic_lair`) 고디테일 네이티브 `84×42` 바닥 타일·`84×72` 2.5D 절벽·45종 환경 오브젝트 PNG 시트로 우선 렌더링하고 미로드 시 오프스크린 절차적 스탬프로 폴백해 기존 `walkable` 충돌 격자를 단 1타일도 해치지 않으면서 입체감을 강화했다.

### 4.11 2단 가속 도핑 & 6단계 전술 형상 변신 (`Phase C10`)
- **1·2단 가속 도핑 (`tacticalForms.js`, 상점 36종 확장)**: 전 직업 공용 1단 가속 `swift_elixir`(신속의 비약)와 직업 전용 2단 가속 `valor_draught`(기사/암살자), `gale_essence`(엘프), `arcane_focus_tonic`(흑마법사)를 도입했다.
- **6단계 전술 형상 변신 & Lv.60 본연의 영웅 각성 (`form_imprint_scroll`)**: Lv.1 `선봉 신병` → Lv.15 `강철 들개` → Lv.30 `잿빛 추적자` → Lv.45 `붉은 파수기사` → Lv.52 `심연 사신기사`(비선공 상한 Lv.53) → Lv.60 `발트라 집행관 화신`(비선공 상한 Lv.58) 및 Lv.60 `본연의 영웅 각성`(`form_heroic_awakening` — 집행관 화신과 100% 동일 능력치 + 기본 캐릭터 외형 유지 + 일반 몬스터 선공 허용)까지 공속·이속·장판 감쇄 및 비선공/선공 선택 규칙을 부여한다(보스·전쟁구역·선타 교전 대상은 항상 선공). 상태는 `characters.active_tempo_buffs` JSONB 컬럼에 서버 검증 후 영속화한다.

### 4.12 패킷 0건 야간 언데드 폭주 & 불안정 고대 무구 · +2 도약 강화 (`Phase C11`)
- **야간 언데드 폭주 (`rules.js`, `worldClock.js`)**: 서버 패킷 0건으로 `worldClock === 'night'` 구간에 `undead` 몬스터가 차등 폭주(일반/보스 공·방·이속 증가, 2px 진홍 안광 + 검붉은 아지랑이, 처치 보상 +15%)하며, `정화의 성수` 활성 시 야간 추가 피해 `+6%` 및 피격 `-10%` 카운터 시너지를 발동한다.
- **불안정 고대 골각 무구 6종 & 비전 도약 강화 서(`arcane_leap_scroll`)**: `abyssal_bone_shard`(심연 골편)로 제작하는 저안전(무기 +1 / 방어구 +0)·고성능 무구 6종(실패 소멸 시 골편 환원·착용 중 파괴 Null-Safe 해제)과 강화 성공 시 `+2` 단계 즉시 도약(최대 `+30` 클램프)하는 `arcane_leap_scroll`을 추가했다(제작 레시피 20종 확장).

### 4.13 검은 비늘 협곡 & 잿빛 고룡의 둥지 (`Phase C12` 최상위 엔드 확장)
- **신규 최상위 지역 2종**: 현무암 절벽·고룡 화석 야외 오픈필드 `black_scale_canyon`(검은 비늘 협곡, 46×46, Lv.52~58, `비늘 골짜기`·`업화 벌판` 양방향 포탈 연결)과 화산 보스 레어 `ashen_wyrm_lair`(잿빛 고룡의 둥지, 40×40, Lv.58~60, 흑요석·용암 실금·따뜻한 바닥 반사광)를 추가해 총 12개 맵으로 확장했다.
- **신규 몬스터 6종 & 고룡 복합 예고 장판**: 일반 협곡 4종(Lv.53 `협곡 골각 창기병`~Lv.57 `협곡 화염 비수`), 야외 보스 `검은 비늘 패주 카르곤`(Lv.58, 직선 화염 브레스+충격파), 최종 보스 `잿빛 고룡 벨코르`(Lv.60, HP 128,000, 대형 고룡 실루엣 베이킹 + 포효/화염 분사 합성음, 광폭 직선 업화 브레스 + 3분화구 다중 화산 폭발 예고 장판, `정화의 성수` 대 `demon` +15% 상성 유효)를 구현했다.
- **고룡 재료·최상위 제작 방어구/수호부 5종 (`items` 91종 / 제작 23종)**: 비귀속·비상점 재료 `black_wyrm_scale`, `archwyrm_flame_heart`와 철루 제작 전설 방어구·수호부 3종(`wyrmscale_crest_helm` Lv.55+, `wyrmscale_plate_armor` Lv.56+ 보스 장판 피해 `-6%`, `archwyrm_heart_aegis` Lv.57+)을 추가하고 `api_craft_item`(23종)·`api_save_progress`(12개 맵 화이트리스트)를 멱등 동기화했다.

### 4.14 10-슬롯 장비 확장 · 인벤토리 스크롤 고정 · 캐릭터 페이퍼돌 장비창 (`Phase C13`)
- **10-슬롯 장비 체계 (`equipmentSlots.js`, `items.json` 103종 / 상점 36종 유지 · 신규 부위 드랍 전용)**: 기존 4슬롯에서 **무기·보조·투구·갑옷·망토·장갑·부츠·반지1·반지2·목걸이** 10슬롯으로 확장하고 기존 망토(`ar_cloak_1`, `ar_mcloak_1`, `cloak_ward` → `cloak`) 및 부츠(`ar_boots_1` → `boots`)를 멱등 이관했다. 신규 장비 12종과 기존 부츠(`ar_boots_1`)는 모두 상점 미판매·몬스터/보스 드랍 전용(초반 일반~중반 파수꾼/잿불~최상위 영웅/전설 전 구간 사냥터 배치)으로 설계하고 32×32 신규 아이콘 7종(아틀라스 총 155셀)을 추가했다. 반지(`slot: 'ring'`)는 `ring1`/`ring2` 스마트 자동 배정 및 지정 교체를 지원한다.
- **인벤토리 1~2초 스크롤 리셋 수정 (`inventoryScrollGuard.js`, `uiController.js`)**: 자동사냥 중 크로니아 획득·전투 틱으로 `onInventoryChanged`가 발화할 때 구조 시그니처(`computeInventoryDomSignature`)가 불변이면 보유 크로니아 텍스트만 인플레이스 패치(`tryPatchInventoryCurrencyOnly`)해 DOM 재구축을 원천 차단하고, 실제 아이템 증감·선택 재렌더 시에도 `#modalBodyContent` 및 `.modal-split-pane`의 `scrollTop`을 캡처·복원해 스크롤 위치를 고정한다.
- **캐릭터 모형(페이퍼돌) 장비창 (`paperDollView.js`, `style.css`)**: 중앙 석실 아치 대좌 위의 영웅 픽셀 모형(`128×168` 2x 정수 배율 + 장비 합산 공명 오라) 좌·우에 10개 리벳 사각 슬롯(좌: 투구·목걸이·무기·장갑·반지1 / 우: 망토·갑옷·보조·부츠·반지2)과 SVG 신체 부위 연결선, 선택 부위 인스펙터 및 가방 1클릭 장착·교체 패널을 배치했다.

### 4.15 인게임 드랍처 도감 · 사냥터 바로가기 & 드랍 장비 감정 접두 옵션 8종 (`Phase C14`)
- **인게임 드랍처 도감 & 사냥터 원클릭 이동 (`dropCodex.js`, `dropCodexPanel.js`, 단축키 `G`)**: 드랍 전용 10-슬롯 장비(장갑·부츠·반지·목걸이·영웅 망토)와 무기·방어구·제작 재료·비전 각인서·동행 계약석의 몬스터별 드랍 확률(`%`), 보스 여부, 출현 사냥터를 11개 부위 탭·5개 등급 탭·`드랍 전용만` 필터·실시간 검색(포커스/한글 IME 보존 인플레이스 갱신)으로 조회하고, 현재 위치·성소 속박 여부를 검증해 `[🌀 사냥터 이동]` 버튼 1클릭으로 목표 파밍 사냥터에 즉시 진입할 수 있다(메뉴 팝오버, 인벤토리 상단/아이템 상세 `[획득처 도감]`, 페이퍼돌 장비창 부위별 `[드랍 사냥터 찾기]` 양방향 연동).
- **드랍 장비 감정(랜덤 추가 접두 옵션 8종) (`equipAffixes.js`, `character_items.affix_id`)**: 몬스터·보스가 드랍하는 장비에 등급 비례 확률(일반 `28%`, 희귀 `45%`, 영웅 `65%`, 전설 `85%`, 보스 처치 시 `+15%p` 가산 — Web Crypto CSPRNG 사용으로 `Math.random` 시뮬레이션 시드 무교란)로 8종의 다크 판타지 접두사(`예리한` `keen` 치명+2%·명중+1%, `맹공의` `fierce` 공격+3, `견고한` `sturdy` 방어+3, `회복의` `vital` 초당 MP 회복+3, `정화의` `arcane` 언데드 추가 타격치+10%, `흡혈의` `vampiric` 적중 시 HP+3 회복, `탐욕의` `avarice` 처치 뎅+6%[합산 상한 +36%], `결계의` `warding` 1~5단계 보스 피해 -1%~-5% 감소 · 보스 타격 +1%~+5% 증가[표준 2단계 -2%/+2%])가 부여된다. 신규 테이블 추가 없이 `public.character_items.affix_id` 컬럼과 `CHECK` 제약, `calc_character_combat_stats`, `api_get_character`, `api_save_progress`에 100% 멱등 동기화했다.

### 4.16 증명의 탑 1~20단계 · 최초 돌파/주간 정산 · 단계 랭킹 (`Phase C23`)
- **증명의 탑 (`proofTower.js`, `proofTowerPanel.js`, 단축키 `U`)**: `속삭임 섬`에서 입장하는 1~20단계 솔로 결투 성단(`proof_tower`, 비열거형 인스턴스 맵으로 기존 12개 오픈필드 불변 및 Realtime 패킷 0건). 매 단계는 제한시간(`75~105초`) 내에 **[웨이브 1: 전위 결사대]** 섬멸 후 **[웨이브 2: 단계 수문장(+정예 호위)]** 을 격파하는 실전 타임어택으로 진행되며, 실패·전투 불능 시 경험치·성향·성소 속박 페널티가 0건이고 즉시 `속삭임 섬`으로 안전 복귀한다. 20단계 최종 수문장 `영겁의 증명자 아페이론`은 10슬롯 전 부위 고강화·전투 감정 접두·장비 수집 도감(130인장) 완성을 요구하는 최종 엔드 목표로 설계되었다.
- **서버 권위 정산 & 랭킹 (`characters.proof_tower`, `api_proof_tower_complete`, `api_proof_tower_claim_weekly`, `api_proof_tower_rankings`)**: 신규 테이블 추가 없이 단계별 최초 돌파 확정 보상(뎅·`결속의 심연 결정`·`별철`·`영혼 결속석`·`축복의 강화 서`·`비전 도약 강화 서`·`고룡의 업화 심장`), 7일 에포크(`ptw_<idx>`) 주간 도달 정산 보상, 무잠금 최고 단계·최단 기록 랭킹(최대 20위)을 제공한다.

### 4.17 좌상단 통합 버프창(평타 토글 비노출 · 지속시간 스킬 표시) · 공식 재화 '뎅' 전환 · 비장비 즉시 인벤토리 획득 (`Phase C24 / C40`)
- **좌상단 프로필 버프창 규칙 (`hudModel.js`, `uiController.js`)**: 흑마법사 `마력 탄환` 평타 대체 토글(`hudBasicReplaceBadge`)은 상시 점멸 방지를 위해 좌상단 통합 버프창(`shouldShowTopLeftBuffBadge`)에서 숨기고, 명확한 지속시간(초)이 있는 액티브 버프 스킬 6종(`마력 보호막`, `반격 태세`, `철벽의 포효`, `질풍의 활`, `그림자 회피`, `심연의 송곳니`)은 장기 버프와 함께 좌상단 버프창에 남은 시간을 실시간 표시한다.
- **공식 재화 명칭 `'뎅'` 전환 & 비장비 즉시 획득 (`combat.js`, `20270101180000_phase_c24_currency_deng_sync.sql`)**: 인게임 전 UI·로그·위탁 정산 우편의 재화 표기를 **`뎅`** 으로 통일하고, 몬스터 처치 시 **장비 아이템(`equip`)만 바닥에 드랍**되며 `뎅` 및 소모품·주문서·비전 각인서·동행 계약석·제작 재료 등 모든 비장비 전리품은 땅드랍 없이 즉시 인벤토리로 획득된다.

### 4.18 전술 형상·변신 탭 통합(변신 탭 삭제) & 형상 탭 깜빡임 제거 (`Phase C25`)
- **전술 형상·변신 단일화 (`index.html`, `uiController.js`, `input.js`, `combat.js`, `autoPolicy.js`)**: 메뉴에서 중복되던 `변신` 탭(`polymorph`)을 삭제하고 `전술 형상`(`tacticalform`, 단축키 `V` / `P` 통합) 탭으로 일원화했다. 기존 보유·드랍 `변신 두루마리`(`poly_scroll`)는 `형상 각인 서`(`form_imprint_scroll`)와 통합 호환되어 수동/자동 전술 형상 각인에 소모되며, 우하단 자동 형상 토글(`#btnAutoPolyToggle`) 및 형상 탭 내 `[형상 해제]` 버튼으로 직결된다.
- **형상 탭 레이아웃 플리커·리렌더 깜빡임 근절 (`tacticalFormPanel.js`, `uiController.js`, `style.css`)**: 폴더블·정방형 `square` 뷰포트(`1080×1258` 등)에서 `syncAdaptiveLayoutMode()`가 `tacticalform`의 2단 분할(`is-split`)을 `is-stacked`로 되돌리던 레이아웃 충돌을 수정하고, 1초 버프 카운트다운 및 전리품 획득(`onInventoryChanged`) 시 `innerHTML`·캔버스 7종을 파괴하지 않고 `patchLiveValues()`로 시간(`MM:SS`)·수량 텍스트만 인플레이스 패치하도록 고정했다.

### 4.19 보스 광역 공격 추가 · 보스 패턴 자동회피 삭제 · 중복 주문서 단일화 · 축복의 강화 서 상점 판매 삭제 (`Phase C26`)
- **보스 광역 공격 및 카이팅/지형 끼임 차단 (`data/monsters.json`, `melee.js`, `combat.js`, `skillAndBossVfx.js`)**: 6종 전 보스에 반경 `10.5~11.5`타일 광역 원형 패턴(총 18개 보스 패턴)을 추가하고, 보스가 근접 사거리 밖에서 추격이 지연(`0.65초` 이상)되거나 장애물·지형에 가로막힐(`0.35초` 이상) 경우 접선 우회 기동과 함께 회피 불가 광역 충격파(`boss_aoe`, `cannotEvade: true`, 반경 `12+`타일)를 방출하여 저레벨 캐릭터의 원거리 걸어치기·지형 버그 사냥을 원천 차단했다.
- **보스 예고 장판 자동회피 삭제 (`entities.js`)**: 자동사냥(`autoHunt = true`) 중 보스 예고 장판을 자동으로 이탈하던 AI 기동을 제거하여 보스 패턴 회피는 오직 플레이어의 수동 이동 조작으로만 수행되도록 변경했다.
- **중복 주문서 단일 통합 & 축복의 강화 서 상점 제외 (`movementScrolls.js`, `storage.js`, `shopPurchase.js`, `data/items.json`, `data/drops.json`, `20270101193000_phase_c26_boss_aoe_scroll_unify_shop_sync.sql`)**: 기존 배포 아이템 ID는 보존하면서 `귀환 주문서`(`return_scroll`) → `속삭임 귀환서`(`whisper_return_scroll`), `순간이동 주문서`(`teleport_scroll`) → `무작위 도약서`(`random_leap_scroll`), `변신 두루마리`(`poly_scroll`) → `형상 각인 서`(`form_imprint_scroll`)로 클라이언트·드랍·DB(`character_items`, `guild_warehouse_items`) 수량을 100% 멱등 병합하고, `축복의 강화 서`(`blessed_scroll`)를 상점 판매 목록에서 제외(보스 드랍 및 증명의 탑 보상 전용화)했다.

### 4.20 감정 접두 개편(정화의·회복의) · 보스 500킬 강림 · 정화의 성수 제거 · 좌상단 통합 버프창 & 전투 화면 집중 토글 (`Phase C27`)
- **감정 접두 옵션 개편 (`equipAffixes.js`, `combat.js`, `gameData.js`, `paperDollView.js`)**: 기존 DB `affix_id` 식별자(`arcane`, `vital`)를 보존하여 기배포 아이템 유실 없이 `비전의`(`arcane`)를 **`정화의` (`언데드 추가 타격치 +10%`)** 로, `생명의`(`vital`)를 **`회복의` (`초당 MP 회복 +3`)** 로 개편했다.
- **보스 강림 기준 500킬 전환 (`data/maps.json`, `mapGen.js`, `sim-balance.mjs`)**: 보스가 존재하는 전 사냥터·던전(9개 지역)의 보스 등장 조건(`killsForBoss`)을 일반 몬스터 **500마리 처치당 1회 등장**으로 변경했다.
- **정화의 성수(`holy_water`) 완전 제거 (`data/items.json` 102종, `data/drops.json`, `shopPurchase.js` 상점 31종, `sanctuaryWar.js`, `autoPolicyPanel.js`, `storage.js`, `20270101203000_phase_c27_affix_purify_recovery_holy_water_remove.sql`)**: 상점·드랍·성소 승리 보급·오토 설정·세이브 직렬화에서 `정화의 성수`를 전면 제거하고, 기존 캐릭터 보유분은 DB 마이그레이션 시 상점 원가(`260 뎅/개`)로 100% 자동 환급 정리했다.
- **좌상단 통합 버프창 & 전투 화면 집중 토글 (`index.html`, `hudModel.js`, `uiController.js`, `style.css`)**: 하단 오브 액션바 위에 분산되어 있던 1·2단 가속 배지를 포함한 전 활성 버프를 좌상단 프로필 하단 **`#topLeftBuffWindow`** 로 통합하고, 클릭 한 번으로 복원 버튼(`#btnHudRestoreFloating`, `👁 UI 펼치기`)을 제외한 모든 HUD·채팅창을 숨겨 온전히 전투 화면에만 집중했다가 다시 펼칠 수 있는 토글 버튼(`#btnHudVisibilityToggle`, `👁 UI 숨김`)을 추가했다.

### 4.21 영웅 이상 미감정 드롭 · 상점 전용 감정 주문서 · 접두 8종 × 5단계 티어 단일화 · 감정 결과 팝업 & 엔드 재연마 (`Phase C28 ~ C29`)
- **영웅 이상 미감정 드롭 (`equipIdentify.js`, `combat.js`, `entities.js`)**: 몬스터·보스 드롭 장비 중 **영웅(`unique`/`hero`) 및 전설(`legend`/`legendary`) 등급만 미감정(`identified: false`, `affixId: null`, `randomStats: {}`)** 상태로 획득되며, 일반·희귀 드롭과 상점 구매·기본 지급·제작 장비는 즉시 감정 완료(`identified: true`) 상태를 유지한다. 미감정 장비는 감정 전까지 착용·강화·재연마·도감 등록·자동판매·일괄판매가 100% 보호 차단된다.
- **상점 전용 감정 주문서 (`identify_scroll`, `100 뎅`, 상점 32종)**: 도라의 잡화 상점에서만 판매하며(몬스터 드롭 테이블 미배치), 가방의 미감정 영웅·전설 장비에 1장을 소모해 서버 권위 RPC(`api_identify_equip`)로 감정을 수행한다.
- **접두 8종 × 5단계 티어 단일화 (`equipAffixes.js`, `20270101233500_phase_c29_tiered_affix_identify_and_endgame_reforge.sql`)**: 접두와 중복되던 별도 1~4줄 부옵션을 전면 제거하고(HP/MP 접두 미추가), 기존 **8종 접두 각인(`예리한`·`맹공의`·`견고한`·`회복의`·`정화의`·`흡혈의`·`탐욕의`·`결계의`) × 5단계(`1단계[최소] ~ 5단계[최대 MAX]`, 기존 무티어 장비는 표준 `2단계` 호환)** 단일 체계로 통합했다. 감정 시 100% 확률로 유효 8종 접두 중 1종과 등급별 1~5단계(`영웅 20/30/26/16/8%`, `전설 10/20/32/24/14%`)가 CSPRNG로 확정되어 `random_stats = {"affix_tier": 1..5}`에 저장된다.
- **감정 완료 전용 결과 팝업 & 고가독성 8×5 수치표 (`equipIdentifyRangePanel.js`, `uiController.js`, `style.css`)**: 감정 완료 직후 화면 중앙에 **전용 감정 결과 팝업**을 띄워 발현된 접두명·단계·확정 능력치와 함께 **`최소 수치(1단계) ~ 최대 수치(5단계)`** 및 5단계 전체 구간표를 큼직한 타이포그래피로 즉시 보여주며, 별도 수치표 모달(`identifyrange`)도 단일 `8종 × 5단계` 고가독성 표 한 장으로 정돈했다.
- **엔드 콘텐츠 감정 재연마 (`equipLockAndReforge.js`, `api_reforge_equip_affix`)**: Lv.60 경제 시뮬레이션(만렙 순여유 자금 `~870만 뎅`, 시간당 순수익 `~12.4~15.4만 뎅`, 소각률 `54% -> ~74%` 목표 밴드 안착)에 맞춰 재연마 비용을 **영웅 `100,000 뎅` / 전설 `500,000 뎅`**(일반 `1,200` / 희귀 `3,800 뎅` 유지 + 사냥 재료)으로 개편하고, 재연마 시 기존 접두를 제외한 새 접두와 1~5단계 티어를 동시에 새로 추첨한다.

### 4.22 테스트 운영자(`is_gm`) 전용 통합 콘솔 & 9중 물리 경제·소셜·랭킹 격리 (`Phase C30`)
- **서버 권위 운영자 콘솔 (`gmConsole.js`, `gmConsolePanel.js`, `api_gm_action`, `20270102004500_phase_c30_gm_operator_console_and_isolation.sql`)**: 신규 테이블 추가 없이 `public.characters.is_gm` 플래그가 활성화된 캐릭터 로그인 시에만 HUD `[👑 GM 콘솔]`(`F9`)을 노출한다. 레벨(`Lv.1~60`)·직업 즉시 변경, 무적 모드·공격력 배율(`1x/5x/20x/100x`)·완전 회복, 뎅/성향치 조절, 비전 각인서 4종·동행 4종·수집 도감 130인장·1·2단 가속·6단계 전술 형상 즉시 해금/적용, 전 아이템 강화(`+0~+30`)·미감정/감정 접두(`8종 × 1~5단계`) 지정 지급 및 보급 세트 지급, 12맵 텔레포트, 6대 보스 로컬 격리 즉시 소환, 시간대 프리뷰 전환, 증명의 탑 단계 점프, 전역 공지 발송을 지원한다.
- **9중 물리 격리 불변식**: 운영자 보유·획득·생성 전 아이템은 DB 트리거(`trg_gm_force_bound_character_items`)로 `bound = true`가 강제되며, 1:1 거래(`trades`/`trade_items`), 무인 위탁 거래소(등록·구매 양방향), 우편(`mails`), 결의단·공용 창고(`guilds`/`guild_members`/`guild_warehouse_items`), 파티(`parties`/`party_members`), PvP·혼돈 현상금(`api_pvp_attack`), 전투력·증명의 탑 랭킹(`api_ranking_top`, `api_proof_tower_rankings`), 오픈필드 몬스터 호스트/스냅샷 및 자동 전광판 알림에서 일반 유저와 100% 물리 분리된다.

### 4.23 장비 가방 150칸 확장 · 150칸 초과 줍기 영속 지원 & 구매 잠금 · 철갑기사 반격 태세 상시 유지 (`Phase C31`)
- **가방 150칸 확장 및 초과 줍기 영속 분리 (`shopPurchase.js`, `consignmentMarket.js`, `crafting.js`, `storage.js`, `entities.js`, `20270102020000_phase_c31_bag_150_overflow_pickup_and_counter_stance.sql`)**: 미장착 장비 가방 기본 용량을 기존 50칸에서 **150칸**(`bag_slot` `50..199`)으로 3배 확장하고, 장시간 사냥 중 150칸을 넘더라도 땅에 드랍된 장비 줍기(수동·자동 루팅)가 계속 활성화되도록 영속 초과 버퍼(`bag_slot` `200..999`, 최대 950개 장비 보존)를 지원한다. 개인 창고 슬롯은 `bag_slot` `1000..1099`(100칸)로 분리해 기존 창고 보관품을 최초 1회 `+900` 멱등 이관했다.
- **가방 미비움(`>= 150칸`) 시 신규 아이템 구매 차단**: 가방 장비가 150칸에 도달했거나 초과 줍기로 150칸을 넘은 상태에서는 판매·일괄 판매·창고 보관 등으로 `149칸` 이하로 비우기 전까지 도라의 잡화 상점(`api_shop_buy`)과 무인 위탁 거래소(`api_market_buy`)에서 소모품·장비를 포함한 모든 신규 아이템 구매가 클라이언트와 서버 양쪽에서 차단된다.
- **철갑기사 반격 태세 지속 유지 (`data/classes.json`, `autoPolicy.js`)**: `반격 태세`(`counter_stance`)의 재사용 대기시간을 `14초 → 8초`(지속시간 `8초`와 1:1 일치)로 조정하고, 자동사냥 교전 중(`engagedCount >= 1`) 보존 MP 이상일 때 버프 만료 즉시 자동 갱신되도록 개선해 공백 없는 상시 운용을 지원한다.

### 4.24 Lv.60 본연의 영웅 각성 — 기본 캐릭터 외형 유지 · 선공 허용 전술 변신 선택지 (`Phase C32`)
- **Lv.60 선공 허용 기본 외형 각성 (`tacticalForms.js`, `renderer.js`, `remotePlayers.js`, `tacticalFormPanel.js`, `autoPolicyPanel.js`, `20270102030000_phase_c32_lv60_base_appearance_aggro_form.sql`)**: 철갑기사 `반격 태세` 반격 사냥 및 흑마법사 몰이 광역 사냥을 위해 Lv.60부터 `발트라 집행관 화신`과 **100% 동일한 전투 능력치**(공속 `+32%`, 이속 `+14%`, 치명타 확률 `+4%p`, 보스 예고 장판 피해 `-5%`)를 부여하면서도 **기본 캐릭터 외형과 장착 무기 검기 체급을 그대로 유지**하고 일반 몬스터의 **선공을 허용**(`nonAggroMaxLevel: 0`, 솔로 및 오픈필드 다인 어그로 공통 반영)하는 **`본연의 영웅 각성`(`form_heroic_awakening`)** 선택지를 추가했다. `최상위 자동`(`auto_highest`) 기본값은 기존 비선공 `발트라 집행관 화신`을 그대로 보존하여 하위 호환성을 유지한다.

### 4.25 무료 플랜 DB 디스크(`audit_log`) 다이어트 & 자동저장 트래픽·페이로드 절감 (`Phase C33`)
- **인벤토리 무변경 `items` 델타 생략 & 과다 저장 쓰로틀 (`quotaBudget.js`, `storage.js`, `social.js`, `loop.js`, `entities.js`, `combat.js`)**: 초저전송 쿼터 프로필(`ultra_low`)의 정기 자동저장 주기를 포그라운드 `~75초`(절전·백그라운드 `~120초`, 탭 이탈·모달·이동·강제 저장은 즉시 유지)로 완화하고, 백그라운드 자동저장 시 직전 서버 확인 저장 대비 인벤토리(`items`) 서명이 동일하면 `p_patch.items` 전송을 생략하여 회당 페이로드를 `90%+` 압축하고 DB `character_items` 재적재 부하를 제거했다(상점·제작·감정·재연마·거래·우편·창고·GM RPC 호출 시 캐시 자동 무효화). 또한 일반 무옵션 드롭의 5초 강제 저장과 처치당 성향 회복 중복 RPC를 제거(등급 경계 전환·보스 처치 시에만 즉시 RPC 호출)했다.
- **`public.audit_log` 폭증 차단 및 자동 순환 (`20270102090000_phase_c33_db_storage_and_save_traffic_diet.sql`)**: `api_save_progress`의 단순 반복 자동저장 `audit_log` 적재를 중단하고 위조 거부(`rejected` 발생)·레벨업·`500,000 뎅` 이상 대규모 재화 변동만 기록하도록 전환했으며, `maint_purge_stale_game_data` 보관 주기를 일상 로그 `12시간` / 감사 로그 `7일`로 단축하고 누적 단순 자동저장 로그를 정리했다.

### 4.26 고대 유물 각인(Lv.60 만렙 초과 경험치) & 10-슬롯 장비 각성(잉여 보스 재료 소각) (`Phase C34`)
- **Lv.60 레벨 상한 유지 & 만렙 초과 경험치 단조 적립 (`ancientRelicAwakening.js`, `combat.js`, `storage.js`, `saveGate.js`)**: 캐릭터 최대 레벨(`Lv.60`)과 기존 성장·밸런스 밴드를 100% 유지하면서, Lv.60 달성(Lv.59→60 레벨업 잔여 초과분, 솔로 사냥, 만렙 혼합·전원 만렙 파티 사냥 포함) 이후 획득하는 사냥 경험치를 버리지 않고 `earned_exp`(단조 비감소 누적치)로 적립한다(`available_exp = earned_exp - spent_exp` 구조로 자동저장 레이스 컨디션 원천 차단, 기존 만렙 계약 `player.exp = 0` · `expPct = 100%` 100% 보존).
- **4대 고대 유물 각인 (`api_imprint_ancient_relic`, 단축키 `N`, `ancientRelicPanel.js`)**: 만렙 초과 경험치 + 잉여 보스 재료 + 뎅을 소각하여 **업화의 투신 성물**(`relic_crimson_blade`, 공격·치명), **불멸의 성채 성물**(`relic_iron_bastion`, 방어·HP), **심연의 비전 성배**(`relic_arcane_chalice`, MP·명중·언데드 피해·MP회복), **고룡의 제왕 인장**(`relic_wyrm_sovereign`, 공·방·HP·보스 예고 장판 감쇄) 각 `1~10단계`(총 `40단계`, 총 `6,560만 EXP`)를 영구 각인하며, 합산 `10 / 20 / 30 / 40단계` 달성 시 4단계 유물 공명 마일스톤(처치 뎅 `+4%`·보스 장판 `-3%` 등)이 추가 해금된다.
- **10-슬롯 장비 부위 각성 (`api_awaken_equipment_slot`, `paperDollView.js`)**: 신규 테이블이나 `character_items.random_stats` 스키마 변경 없이 10개 장비 부위(`weapon`, `sub`, `helm`, `armor`, `cloak`, `gloves`, `boots`, `ring1`, `ring2`, `necklace`)별로 감정 완료된 일정 강화 이상(일반 무기 `+7/+9/+12/+15/+18`, 불안정 무구 `+3/+5/+8/+11/+14`, 방어구·장신구 `+5/+7/+10/+12/+15`)의 영웅·전설 장비 착용 상태에서 잉여 보스 재료 7종과 뎅을 소각해 `★1성~★5성`(총 `50성`)을 영구 개방한다. 슬롯 성급은 장비를 교체해도 영구 유지되며 해당 슬롯에 감정 완료된 영웅·전설 장비가 실제 착용 중일 때 공명 능력치와 페이퍼돌 `★1~★5` 배지 및 전투력 보너스(`유물 단계 × 35 + 활성 각성 성급 × 60`)가 발동한다.

### 4.27 1번 엔드컨텐츠: 심연의 균열 토벌전 — 4인 파티 협동 웨이브 · 보스 레이드 (`Phase C35`)
- **심연의 균열 토벌전 (`abyssRiftRaid.js`, `abyssRiftPanel.js`, 단축키 `L`)**: `속삭임 섬` 안전지대에서 출정하는 34×34 다크 판타지 현무암·화산 균열 아레나(`abyss_rift`, 비열거형 인스턴스 맵으로 기존 12개 오픈필드·밸런스·20인 부하 시뮬레이터 불변). **1티어(`균열 전초`, Lv.45+, `균열 감시자 바르곤`)** → **2티어(`심연 회랑`, Lv.52+, `혈석 파멸주 카르낙`)** → **3티어(`잿빛 파멸핵`, Lv.57+, `잿빛 균열 폭군 모르드라크`)** → **4티어(`공허 대균열`, Lv.60, `공허의 대균열주 아자르콘`)** 순차 해금 4단계로 구성되며, 각 티어는 제한시간(`150~195초`) 내 **[웨이브 1: 선봉 쇄도] → [웨이브 2: 결계 수호장 + 원거리 사제] → [웨이브 3: 레이드 대보스 + 복합 예고 장판]** 으로 진행된다. 실패·전투 불능·포기 귀환 시 경험치·성향·성소 속박 페널티가 0%이며 즉시 `속삭임 섬`으로 안전 복귀한다.
- **1~4인 파티 협동 스케일링 & 격리 채널 (`resolveAbyssRiftPartyScaling`, `resolveAbyssRiftInstanceTopic`)**: 솔로(1인) 도전은 물론 2~4인 파티 편성 시 적 체력(`1.00x / 1.55x / 2.05x / 2.50x`, 인당 요구 화력 부담 완화)과 **협동 토벌 보상 배율(`100% / 120% / 135% / 155%`)**, 이종 직업 시너지(`partySynergy.js`), 파티 격리 맵 토픽(`abyss_rift_p_<partyHex>`, 총 Realtime 채널 6개 상한 및 솔로 무전송 게이트 유지)이 자동 연동된다.
- **서버 권위 주간 토벌 정산 & 토벌 랭킹 (`characters.abyss_rift`, `api_abyss_rift_complete`, `api_abyss_rift_rankings`)**: 신규 테이블 추가 없이 서버에서 직접 `public.party_members`를 조회해 실제 파티 인원(`1..4`, GM 격리)을 권위 산출한다. 티어별 **최초 토벌 보상**(영구 1회 확정 대량 뎅 + `결속의 심연 결정`·`축복의 강화 서`·`비전 도약 강화 서`·`검은 비늘`·`고룡의 업화 심장`, 주간 횟수 미차감), 7일 UTC 에포크(`arr_<idx>`) **주간 정규 풀보상(주 3회 × 파티 배율)**, 3회 소진 후 파티 도우미를 위한 **반복 협동 보상(`repeatCronia` × 파티 배율)** 을 원자 지급하며, 4티어 최초 토벌 시 전광판 축하 공지와 무잠금 토벌 랭킹(최대 20위, GM 제외)을 제공한다.

### 4.28 3번 엔드컨텐츠: 증명의 탑 심층(21~40단계) & 주간 변칙 어픽스 시즌제 (`Phase C36`)
- **심층 21~40단계 개방 (`proofTower.js`, `proofTowerPanel.js`, 단축키 `U`)**: 기존 1~20단계(표층~초월 증명)의 결정론적 제원·보상·무변칙 규칙을 100% 보존한 채, `Lv.60` 만렙 및 `20단계` 돌파를 완료한 영웅만 진입할 수 있는 **심층 I `칠흑 성단`(21~25단계) → 심층 II `혈염 성단`(26~30단계) → 심층 III `공허 성단`(31~35단계) → 심층 IV `신화 심연`(36~40단계, 최종 심층 수문장 `심연의 종언자 카오스아페이론`)** 총 40단계 체계를 완성했다. 심층 난이도는 `C34` 고대 유물 각인(40단계) 및 10-슬롯 장비 각성(★50성) 성장 곡선에 맞춰 단조 상승하며, 내부 사망·시간초과·포기 시 경험치·성향·성소 속박 페널티가 0%로 보호된다.
- **패킷 0건 6종 주간 변칙 어픽스 시즌제 (`PROOF_TOWER_WEEKLY_AFFIX_SEASONS`, `resolveProofTowerWeeklyAffixSeason`)**: 서버 패킷·추가 폴링 0건으로 7일 UTC 주간 에포크(`ptw_<idx>`, `weekIndex % 6`)마다 심층(21~40단계) 전장에 **① `선혈의 개기식`(적 공+10%·이속+8% / 영웅 적중 흡혈+14·치명피해+15%p) → ② `강철 성벽의 시련`(적 방+14% / 영웅 스킬피해+22%·MP회복+4) → ③ `대재앙의 낙인`(장판피해+22%·주기-12% / 영웅 공격피해+14%·이속+8%) → ④ `공허의 갈증`(물약회복-25% / 스킬 쿨타임-20%·일반피격-10%) → ⑤ `잿빛 광란의 밤`(적 체력+12%·공속+10% / 치명확률+10%p·대수문장+12%) → ⑥ `집행관의 모래시계`(제한시간-10%·적이속+6% / 공격피해+18%·40% 이하 처형+20%)** 가 자동 순환 적용되어 매주 공략 세팅과 전술이 변화한다.
- **시즌 관문 보너스 · 심층 주간 정산 · 시즌 랭킹 (`20270102120000_phase_c36_proof_tower_deep_40_and_weekly_affix_season.sql`)**: 신규 테이블·신규 공개 RPC 추가 없이 기존 `characters.proof_tower` JSONB와 `api_proof_tower_complete`, `api_proof_tower_claim_weekly`, `api_proof_tower_rankings`를 증분 확장했다. 21~40단계 영구 최초 돌파 확정 보상(`31만~135만 뎅` + 고룡·심연·도약 재료), 심층 반복 돌파 `+25%` 시즌 수당, **매주 새 시즌마다 초기화되는 4대 심층 시즌 관문(`25 / 30 / 35 / 40단계`) 주간 초회 정복 보너스**, 21~40단계 주간 도달 정산 확장, 역대 등반 랭킹(1~40층) 및 이번 주 심층 시즌 랭킹(21~40층, GM 9중 격리)을 제공한다.

### 4.29 4번 엔드컨텐츠: 월드 보스 '공허 침공' — 서버 전체 공유 체력풀 · 2시간 강림 · 120초 강습 (`Phase C37`)
- **2시간 결정론 강림 창 & 4종 월드 보스 순환 (`worldBoss.js`, `worldBossPanel.js`, 단축키 `Z`)**: UTC 2시간(`7,200초`) 창마다 `windowIdx % 4` 규칙으로 **① 잿불의 재앙룡 벨카르 → ② 공허 사령술사 네크로스 → ③ 흑린 군단장 오브람 → ④ 백골 성채 집정관 모르가스** 가 순환 강림한다. 서버 패킷·추가 폴링 0건으로 클라이언트가 현재 보스·남은 시간을 동일하게 산출하며, 보스마다 직선 광폭 브레스/광선·다중 분화구·부채꼴 충격파 3종 예고 장판 패턴이 다르다.
- **120초 강습 & 서버 공유 체력풀 (`startWorldBossStrike`, `finishWorldBossStrike`, `api_world_boss_strike`)**: `Lv.50+` 영웅이 `속삭임 섬` 안전지대에서 출정하면 기존 비열거형 인스턴스 아레나(`abyss_rift`, 파티 격리 채널 핸드오프 제외)에서 체력바 `400,000` 강습 보스와 `120초` 자동 전투를 벌이고, 누적 피해량을 서버에 정산한다(창당 3회 · 사망·귀환 서 중단·시간 종료 모두 누적 피해 정산 및 경험치·성향·성소 속박 페널티 0% · 피해 0이면 횟수 미차감). 서버는 전투력 기반 초당 피해 상한(`전투력 × 0.3 DPS`, 최저 `1,500 DPS`, 체력바 상한)으로 피해량을 정수 산술 보정해 위조를 차단하고, 같은 월드(`room_code`) 영웅들의 창별 누적 피해 합계가 보스별 풀 체력(`120만 / 130만 / 140만 / 150만`)에 도달하면 **전 서버 격파**로 처리하며 격파 순간 전광판 공지를 남긴다.
- **즉시 참여 보상 & 종료 후 정산 (`api_world_boss_strike`, `api_world_boss_claim`)**: 강습 1회마다 피해량 `12%` 뎅(`2,500 ~ 60,000`) · 창 첫 강습 귀속 `결속의 심연 결정 ×2` · 체력바 50% 이상 강타 `심연 뼈 파편 ×1` 을 원자 지급한다. 창 종료 후 `2시간` 이내에는 **격파 시 기여도 1% 이상 전원 `12만 뎅` + 보스별 전리품(`축복의 강화 서`·`고룡의 업화 심장`/`심연 뼈 파편`/`검은 비늘`/`별철`) + 피해 순위 보너스(1위 `30만 뎅` · 2~3위 `15만 뎅` · 4~10위 `6만 뎅`)**, 미격파 시 순위 뎅 보너스의 `50%` 를 1회 수령하며, 다음 창 강습 시 직전 창 정산은 자동 수령(가방 50칸 부족 시 수동 수령 대기)된다.
- **신규 테이블 0건 · GM 9중 격리 (`characters.world_boss`, `20270102130000_phase_c37_world_boss_void_invasion.sql`)**: 별도 전역 보스 테이블 없이 캐릭터 JSONB 현재/직전 2개 창 슬롯(`window_idx`·`damage`·`strikes`·`settled`·`prev_*`)의 합계로 공유 체력풀·순위를 권위 산출하며, 운영자(`is_gm`) 캐릭터는 합계·순위·정산·공지에서 전부 제외된다. 기존 `api_get_character`·`api_save_progress` 본문은 건드리지 않고 `api_world_boss_status` 로 현황(현재 창 풀 체력·내 기여·상위 10위·직전 창 정산 미리보기)을 무잠금 조회한다.

### 4.30 5번 엔드컨텐츠: 결의단 성소 방어전 & 성소 지하 비밀 던전 — 점령 결의단 전용 수호·심층 보스 (`Phase C38`)
- **점령 결의단 전용 성소 방어전 (`sanctuaryDefense.js`, `sanctuarySiegePanel.js`, 단축키 `X`)**: `결의의 성소`를 점령 중인 **성소 수호 결의단(`guilds.sanctuary_holder_until > now()`, `Lv.48+`)** 단원 전용 협동 방어 콘텐츠다. UTC 1시간(`3,600초`) 습격 창마다 `windowIdx % 3` 규칙으로 **① 타락한 성물 수호자 아르콘(방벽 풀 `40만`) → ② 공허 심문관 네카르(방벽 풀 `45만`) → ③ 흑린 선봉장 그라브(방벽 풀 `50만`)** 가 순환 침공하며, `속삭임 섬` 안전지대에서 창당 2회 `90초` 강습(체력바 `150,000`, 전투 불능·중단 시에도 경험치·성향·성소 속박 페널티 0% 및 누적 피해 정산)을 수행해 같은 결의단원들의 누적 피해 합계가 풀 체력에 도달하면 방어에 성공하고 전광판 공지가 발행된다.
- **방어전 참여·정산 보상 및 지하 묘실 열쇠 (`api_sanctuary_siege_strike`, `api_sanctuary_siege_claim`)**: 방어전 출정 1회마다 피해량 `10%` 뎅(`2,000 ~ 15,000`)과 창 첫 출정 귀속 `결속의 심연 결정 ×1` 을 즉시 지급한다. 습격 창 종료 후 `1시간` 이내에는 방벽 기여도 `5%` 이상 단원에게 **방어 성공 시 `5만 뎅` + 습격대장 전리품(`축복의 강화 서` + `별철`/`심연 뼈 파편`/`검은 비늘`) + 결의단 내 피해 순위 보너스(1위 MVP `+4만 뎅`·`비전 도약의 강화 서 ×1`, 2~3위 `+1.5만 뎅`) + `지하 묘실 열쇠 +1`(최대 `3개` 보유)** 을 지급하며, 방어 실패 시에는 위로금 `1만 뎅`만 지급한다.
- **성소 지하 비밀 던전 1~4층 (`SIEGE_UNDERCROFT_FLOORS`, `evaluateUndercroftClear`)**: 성소 수호 결의단원이 UTC 일 단위로 순차 돌파하는 **1층 `철갑 묘지기`(HP `8만`, `3만 뎅`+`별철 ×2`) → 2층 `납골 주술사`(HP `12만`, `5만 뎅`+`심연 뼈 파편 ×2`) → 3층 `모르가의 잔영`(HP `17만`, `8만 뎅`+`검은 비늘 ×2`+`축복의 강화 서 ×1`)** 일일 1회 코스와, 당일 1~3층 완파 후 `지하 묘실 열쇠` 1개를 소모해 횟수 제한 없이 도전하는 **4층 `심층 통치자 · 원초 아르콘`(HP `23만`, `12만 뎅`+`고룡의 업화 심장 ×1`+`비전 도약의 강화 서 ×1`)** 으로 구성된다. 격파 실패·포기 시 일일 횟수와 열쇠는 차감되지 않으며, 서버는 전투력 × 제한시간 기반 피해 상한으로 층 격파 위조를 차단한다.
- **신규 테이블 0건 · 결의단 슬롯 분리 · GM 9중 격리 (`characters.sanctuary_siege`, `20270102140000_phase_c38_sanctuary_defense_undercroft.sql`)**: 신규 테이블 없이 `characters.sanctuary_siege` JSONB 단일 컬럼(`def_*` 현재 창 슬롯·`prev_*` 직전 창 슬롯·`uc_day`/`uc_mask` 일일 지하 격파 마스크·`keys` 지하 묘실 열쇠)과 공개 RPC 3종(`api_sanctuary_siege_status`, `api_sanctuary_siege_strike`, `api_sanctuary_siege_claim`)만으로 구현했으며, 슬롯에 결의단 UUID를 함께 기록해 결의단 이적 시 타 결의단 방벽 집계가 섞이지 않고 운영자(`is_gm`)는 점령 자격·방벽 합계·순위·정산에서 전면 격리된다.

### 4.31 모바일 뒤로가기 종료 확인 · `결계의` 1~5단계 보스 공방 개편 · 개인 창고 복귀 버그 수정 · Apple 기기 터치 정합 (`Phase C39`)
- **모바일 취소(뒤로가기) 즉시 종료 방지 (`backExitGuard.js`, `index.html`, `uiController.js`, `style.css`)**: History 센티넬(`__valtraBackGuard`)과 `popstate` 우선순위 가드를 도입해 열린 서브 팝업(감정 결과·설정 팝오버·강화 커서·인게임 모달)이 있으면 최상단 UI 레이어를 먼저 닫고, 기본 월드 HUD·절전 오버레이·성문 대기 화면에서는 **`#exitConfirmBackdrop`(`정말 게임을 종료하시겠습니까?`)** 확인 다이얼로그를 띄운다. 종료 확정 시에만 서버 강제 저장(`saveCurrentCharacter(true, { force: true })`) 완료 후 종료한다.
- **`결계의`(`warding`) 1~5단계 보스 공방 옵션 개편 (`equipAffixes.js`, `combat.js`, `gameData.js`, `proofTower.js`, `abyssRiftRaid.js`, `paperDollView.js`, `20270102150000_phase_c39_warding_boss_affix_sync.sql`)**: 기존 `결계의`(`보스장판 감쇄 + 고정 방어력`)를 **보스에게 받는 모든 피해(평타·원거리·광역·예고 장판) `1%~5%` 감소(`bossDamageReduction`, 1단계 `1%` ~ 5단계 `5%`) + 보스에게 가하는 피해 `1%~5%` 증가(`bossDamageBonus`, 1단계 `1%` ~ 5단계 `5%`)** 로 개편하고 서버 `calc_character_combat_stats(uuid)`에서 `warding` 고정 `DEF` 가산을 제거해 1:1 동기화했다.
- **개인 창고 보관 장비 인벤토리 복귀 버그 수정 (`storage.js`, `loop.js`, `combat.js`, `uiController.js`)**: ① 개인 창고 입출고 전담 `transferPersonalWarehouse`(100칸 상한 검증·`bagSlot` 재정렬·구 `rowId` 초기화·`{ force: true }` 강제 즉시 저장으로 `TRADE_IN_PROGRESS` 저장 스킵 차단), ② `StorageService.waitForPendingSaves()` 도입으로 `reloadAuthoritativeCharacter` 및 권위 RPC 호출 전 비동기 세이브 큐 완료 보장, ③ 방 전체 `social_sync` 브로드캐스트 수신 시 `targetId`가 본인일 때만 캐릭터 DB 리로드를 수행하도록 격리, ④ 저장 중 추가 변이 발생 시 `saveGate` dirty 보존 및 권위 스냅샷 적용 시 `invalidateSyncedItemsCache()` 호출로 수 분 뒤 구버전 DB 스냅샷이 창고 보관 아이템을 가방으로 되돌리던 레이스 컨디션을 원천 해결했다.
- **Apple iOS/iPadOS 터치 좌표 오차 보정 (`viewportCamera.js`, `renderer.js`, `input.js`, `style.css`, `uiController.js`)**: `@supports (-webkit-touch-callout: none)` 규칙으로 iOS 입력창 `16px` 미만 포커스 강제 자동 줌(`visualViewport` 배율·오프셋 틀어짐)을 원천 차단하고, `html, body` 고정 뷰포트 잠금·`readLiveViewportMetrics`의 `visualViewport` 최우선 실측·DOM 캔버스 CSS 박스 1:1 동기화·회전 애니메이션(`120ms`/`360ms`) 다단계 재동기화 및 축 불일치 역투영 보정·멀티터치 보조 손가락(`isPrimary: false`) 및 핀치 제스처(`gesturestart`) 차단을 적용했다.

### 4.32 안전강화 이후 강화 팝업 · 유물/장비각성 팝업 & 이펙트 · 좌상단 가용 포인트 및 지속시간 스킬 버프창 (`Phase C40`)
- **안전강화 이후 장비 강화 & 고대 유물 각인 / 장비 각성 결과 팝업 및 방사형 이펙트 (`progressionResultPopup.js`, `combat.js`, `ancientRelicPanel.js`, `uiController.js`, `backExitGuard.js`, `style.css`)**: 모달(`#modalBackdrop`) 뒤편 캔버스 파티클이 가려지던 문제를 해결하기 위해 `z-index: 10500` 최상단 결과 팝업 레이어(`.progression-result-popup-backdrop`)와 방사형 충격파(`progShockwave`)·12방 스파크(`progSparkBurst`) 이펙트를 추가했다. 장비 강화는 안전강화 구간을 지나 시도할 때(`oldEnchant >= effectiveSafeEnhance` 또는 도약·축복으로 안전강화 초과 진입 시, 그리고 유지·소멸을 포함한 모든 실패 시) 몇 강 성공/실패인지(`+6강 ➔ +7강 강화 성공!`, `+11강 강화 실패 (+10강 유지)`, `+8강 강화 실패 (장비 소멸)`)와 전후 스탯 상승량을 팝업으로 명시하며, 고대 유물 각인(Lv.60 초과 경험치 `1~10단계`)과 10-슬롯 장비 각성(`★1~★5성`) 역시 성공·차단·실패 모든 시도에 단계/성급 변화·상승 스탯·소모 및 잔여 가용 포인트를 즉시 팝업으로 표시한다.
- **메인 HUD 좌상단 `뎅` 하단 가용 포인트 실시간 표시 (`hudModel.js`, `index.html`, `uiController.js`, `style.css`)**: 좌상단 프로필의 `💰 뎅` 행 바로 아래에 `#hudAvailablePointsRow`(`resolveHudAvailablePointsModel`)를 배치해 Lv.60 달성 또는 만렙 초과 경험치 보유 시 실시간 **가용 포인트(초과 EXP)** 를 천 단위 구분 기호로 상시 표시(클릭 시 `고대 유물 · 장비 각성` 모달 즉시 오픈, 미배분 특성 포인트가 있으면 우측 `✦ 특성 +N` 보조 배지 병기)하고, `10-슬롯 장비 각성` 탭 상단에도 초과 EXP 사용처(`[🏺 고대 유물 각인]` 탭 전환 버튼) 안내 배너를 추가했다.
- **좌상단 통합 버프창 지속시간형 액티브 스킬 표시 및 토글형 평타 대체 숨김 유지 (`hudModel.js`, `index.html`, `uiController.js`, `style.css`)**: `마력 탄환`(`hudBasicReplaceBadge`)처럼 온/오프 토글되는 지속형 평타 대체 스킬은 기존대로 버프창에서 제외하고, 남은 지속시간이 존재하는 액티브 버프 스킬 6종(`마력 보호막` `hudShieldBadge`, `반격 태세` `hudCounterBadge`, `철벽의 포효` `hudIronwallBadge`, `질풍의 활` `hudGaleBadge`, `그림자 회피` `hudEvasionBadge`, `심연의 송곳니` `hudAbyssFangBadge`)은 `#topLeftBuffWindow`에 실시간 잔여 초(`s`)와 함께 통합 표시한다.

### 4.33 장비창·철루 전용 `[🔨 장비 강화]` · `[⚡ 장비 각성 · 유물]` 상단 탭 및 `getAncientRelicState` 크래시 · 오토 터치 유실 수정 (`Phase C41`)
- **`getAncientRelicState()` `EQUIPMENT_SLOT_ORDER` 미임포트 런타임 예외 수정 및 모바일 오토 터치 보호 (`combat.js`, `inventoryScrollGuard.js`, `ancientRelicPanel.js`, `uiController.js`)**: `combat.js`의 `getAncientRelicState()`가 `EQUIPMENT_SLOT_ORDER` 임포트 누락으로 `ReferenceError`를 발생시켜 장비창 `[⚡ 각성]` 및 `유물·각성` 진입이 차단되던 버그를 해결했다. 아울러 `classicModalBox` 캡처 단계의 `createModalPointerGuard`(`pointerdown`/`touchstart` ~ `pointerup` 후 `260ms` 클릭 정착 보호), `computeEquipmentDomSignature` 전투 노이즈 분리(`tryPatchEquipmentLiveStatsOnly`), `ancientRelicPanel` 충분도 시그니처 및 `onSignatureChange` 즉시 동기화로 자동사냥 중에도 모든 각성·강화 버튼이 100% 즉시 반응한다.
- **장비창(`🛡 장비`) 및 철루 공방(`제작·강화`) 전용 상단 탭 & 10-슬롯 빠른 선택 (`uiController.js`, `style.css`)**: 장비창 상단(`#modalTabsSlot`)에 **`[🛡 장착 · 능력치]` · `[🔨 장비 강화]` · `[⚡ 장비 각성 · 유물]`** 3분할 고정 탭을, 철루 공방 상단에 **`[🔨 장비 강화]` · `[⚡ 장비 각성 · 유물]` · `[⚒ 제작 공방]`** 3분할 고정 탭을 배치했다. 페이퍼돌 선택 부위 인스펙터의 `[🔨 강화]`·`[⚡ 각성]` 버튼은 해당 부위를 자동 선택한 채 즉시 강화/각성 탭으로 전환하며, 강화 탭 상단의 **착용 10부위 빠른 선택 바(`#forgeEquippedQuickStrip`)** 로 스크롤 없이 모든 착용 장비를 1탭으로 모루에 올리고 잠금 해제·강화할 수 있다.

### 4.34 만렙 2주 · 엔드 3개월 로드맵 완결 (`Phase C42 ~ C46`)
- **제작 행 상한 동기화 & 신규 생성 10-슬롯 정합 (`crafting.js`, `20270102160000_phase_c42_c45_roadmap_sync.sql`)**: 클라이언트 제작 행 상한(`CRAFT_MAX_TOTAL_CHARACTER_ITEM_ROWS`)을 서버(`1,150`)와 일치시키고, `api_create_character`의 엘프·법사 초기 망토(`'cloak'`) 및 암살자 초기 부츠(`'boots'`) 슬롯을 10-슬롯 정규 체계로 정합화했다.
- **만렙 2주 3구간 경험치 곡선 & 10-슬롯 사냥터 리밸런싱 (`data/classes.json`, `levelCurve.js`, `data/monsters.json`, `loop.js`)**: `Lv.1~19` 초반 쾌적 구간은 100% 보존하고 `Lv.20~40`(`lateSlope: 0.18`), `Lv.41~50`(`+4%`), `Lv.51~60`(`+9%`) 곡선과 `Lv.22~58` 일반 몬스터 공·체 및 전투 중 필드 HP 자연회복(`0.2%/s`, 비전투 `0.8%/s`, 마을 `10%/s`)을 10-슬롯 기준으로 재보정하여 24시간 풀오토 기준 **만렙 12~14일(약 2주)** 및 물약 소각 경제(`45~54%`)를 복원했다.
- **결속 촉매 파괴 보호(`+2개`) & 4클래스 균형 (`rules.js`, `enhanceView.js`, `combat.js`, `uiController.js`)**: 도박 구간(방어구 `+5~+9` · 무기 `+7~+9`) 시도 시 선택 옵션 **`🛡 결속 파괴 보호`(`protectWithCatalyst: true`)** 로 귀속 촉매 `결속의 심연 결정`을 `+2개` 추가 투입해 실패 시 장비·강화 단계를 보존할 수 있게 했다. 아울러 철갑기사 `충격 스턴`에 `Lv.30+` 반경 `2.1`타일 최대 3체(`65%` 파급) 충격파를 추가해 중후반 솔로 파밍 균형을 보강했다.
- **심연의 균열 5~6티어 증설 & `★T1~T40` 초월 등급 시각화 (`abyssRiftRaid.js`, `abyssRiftPanel.js`, `ancientRelicAwakening.js`, `renderer.js`, `uiController.js`)**: 심연의 균열 토벌전을 **1~6티어**(3~4티어 `12,800/15,800` 보정 + 신규 5티어 `고룡 균열 핵 18,800` · 6티어 `종언의 공허 심장 22,200`)로 확장하고, `Lv.60` 고대 유물 각인 총합(`1~40`)을 HUD·네임플레이트에 **`★T1~★T40`** 초월 등급으로 표시한다.
- **10-슬롯 실전 검증 게이트 & 번들 코드 분할 (`scripts/sim-progression-10slot.mjs`, `vite.config.js`)**: 10-슬롯 무일푼 진행 시뮬레이터 CLI를 정식 편입하고 `vite.config.js`에 `vendor-supabase` / `gfx` / `endgame-panels` / `ui-panels` 청크 분할을 적용했다.

---

## 5. 공유 Supabase (`GOWON`) 데이터베이스 & RPC 레퍼런스

### 5.1 프로젝트 분리 및 타 앱 보호 테이블 (절대 불가침)
- **발트라 연대기 연결 프로젝트**: `GOWON` (`project_id: jlxsngavjjsflsmuzryk`)
- **별도 격리 프로젝트**: `GOWON사천성` (`project_id: jetqghsrndiwfblbjmpn` — 완결된 별도 게임 프로젝트이므로 절대 접근·변경 금지)
- **`GOWON` 내부 타 앱 보호 테이블 8종 (`scripts/verify-sql-settings.mjs` 자동 감사)**:
  `gowon_accounts`, `gowon_rankings`, `gowon_lounge_chats`, `gowon_monthly_entries`, `gowon_monthly_claims`, `gowon_attendance_claims`, `user_coupons`, `eosa_players`

### 5.2 발트라 연대기 전용 코어 테이블 — 활성 코어 테이블 18개(레거시 매핑 포함 물리 19개 상한 고정)
> **신규 테이블 추가 생성 금지**: 활성 코어 테이블 **18개**(`accounts`, `sessions`, `characters`, `character_items`, `alignments`, `chat_logs`, `notices`, `legendary_drop_claims`, `audit_log`, `parties`, `party_members`, `trades`, `trade_items`, `mails`, `mail_items`, `guilds`, `guild_members`, `guild_warehouse_items`)와 레거시 매핑 테이블 1개를 합산한 **물리 19개 상한 고정** 원칙을 엄수한다.

- **`public.characters` 주요 확장 컬럼**:
  - `unlocked_skills jsonb NOT NULL DEFAULT '[]'::jsonb` (`C4`, 서버 전용 권위)
  - `unlocked_companions jsonb NOT NULL DEFAULT '[]'::jsonb` (`C6`, 서버 전용 권위)
  - `active_companion_id text DEFAULT NULL` (`C6`, 해금 목록 포함 여부 검증)
  - `active_tempo_buffs jsonb NOT NULL DEFAULT '{}'::jsonb` (`C10`, 1·2단 가속 및 6단계 전술 형상 만료 시각·선호 형상 검증)
  - `equip_collection jsonb NOT NULL DEFAULT '[]'::jsonb` (`C20/C48`, 장비 수집 도감 194인장 영구 보너스)
  - `proof_tower jsonb NOT NULL DEFAULT '{}'::jsonb` (`C23/C36`, 증명의 탑 1~40단계 최고 단계·최단 기록·수령 단계·주간 정산 회차 및 주간 변칙 시즌 심층 기록 `season_cycle_id`/`season_highest_stage`/`season_claimed_tiers`)
  - `is_gm boolean NOT NULL DEFAULT false` (`C30`, 서버 권위 테스트 운영자 식별 및 경제·소셜·랭킹 격리 플래그)
  - `ancient_relic jsonb NOT NULL DEFAULT '{}'::jsonb` (`C34`, Lv.60 만렙 초과 경험치 `earned_exp`/`spent_exp`, 4대 고대 유물 단계 `relics`, 10-슬롯 장비 각성 성급 `slot_awakenings`)
  - `abyss_rift jsonb NOT NULL DEFAULT '{}'::jsonb` (`C35`, 심연의 균열 토벌전 최고 티어 `1..4`, 티어별 최단 기록, 최초 수령 티어, 주간 에포크 `arr_<idx>` 및 주간 토벌 횟수 `0..3+`)
  - `world_boss jsonb NOT NULL DEFAULT '{}'::jsonb` (`C37`, 월드 보스 현재 창 슬롯 `window_idx`/`damage`/`strikes`/`settled`, 직전 창 슬롯 `prev_window_idx`/`prev_damage`/`prev_settled`, 최고 단일 강습 `best_strike`, 통산 `total_strikes`/`lifetime_damage`/`kills`/`top_ranks`)
  - `sanctuary_siege jsonb NOT NULL DEFAULT '{}'::jsonb` (`C38`, 성소 방어전 현재·직전 창 슬롯 `def_*`/`prev_*`, 지하 비밀 던전 일일 격파 마스크 `uc_day`/`uc_mask`, 지하 묘실 열쇠 `keys`, 통산 `defenses_won`/`mvps`/`clears`/`deep_clears`)
- **`public.character_items` (및 `guild_warehouse_items`, `mail_items`, `trade_items`) 주요 확장 컬럼**:
  - `affix_id text DEFAULT NULL` (`C14/C18`, 8종 감정 접두 옵션 `keen/fierce/sturdy/vital/arcane/vampiric/avarice/warding` `CHECK` 제약 및 비장비 아이템 부여 차단)
  - `locked boolean NOT NULL DEFAULT false` (`C19`, `character_items` 장비 잠금 보호)
  - `identified boolean NOT NULL DEFAULT true` (`C28`, 영웅·전설 드롭 미감정 봉인 상태 영속 보존)
  - `random_stats jsonb NOT NULL DEFAULT '{}'::jsonb` (`C28~C29`, `{"affix_tier": 1..5}` 접두 5단계 단일 메타 저장 및 `api_save_progress` 서버 멀티셋 위조 차단)
- **`public.guilds` 주요 확장 컬럼**:
  - `sanctuary_cycle_id text DEFAULT NULL`, `sanctuary_score bigint NOT NULL DEFAULT 0`, `sanctuary_holder_until timestamptz DEFAULT NULL`, `sanctuary_reward_cycle text DEFAULT NULL` (`C7`)

### 5.3 핵심 서버 권위 RPC 목록 (총 72개 RPC 중 주요 엔드포인트)

| 분류 | RPC 함수명 | 핵심 역할 및 잠금/검증 규칙 |
| --- | --- | --- |
| 헬스/인증 | `api_health()`, `api_auth_character(p_room, p_name, p_pin)` | 스키마 버전(`20270102200000_phase_c52_heartbeat_deadlock_fix`), `heartbeat_deadlock_guard_enabled = true`, `equip_sets_enabled = true`, `equip_set_count = 4`, `equip_template_count = 97`, `equip_collection_max_seals = 194`, `craft_recipe_count = 43`, `character_atlas_hd_enabled = true`, `abyss_rift_max_tier = 6`, `crafting_max_total_rows = 1150`, `catalyst_gamble_protect_enabled = true`, `transcendence_rank_enabled = true`, `warding_boss_affix_rework_enabled = true`, `sanctuary_siege_enabled = true`, `world_boss_enabled = true`, `proof_tower_max_stage = 40`, `ancient_relic_imprint_enabled = true`, `equip_slot_awakening_enabled = true`, `gm_console_enabled = true`, `equip_slot_count = 10`, `shop_catalog_count = 32`, `boss_kills_threshold = 500`, 20인 정원 및 PIN 잠금 검증 |
| 심연의 균열 | `api_abyss_rift_complete(p_session_token, p_tier, p_clear_ms)`, `api_abyss_rift_rankings(p_session_token, p_limit)` | `characters FOR UPDATE` 잠금, 레벨(`45/52/57/60`)·순차 티어 해금·유효 시간(`>= 3500ms`) 검증 후 `party_members` 권위 파티 인원(`1..4`) 기반 협동 배율(`100/120/135/155%`)로 최초/주간(3회)/반복 보상을 원자 지급하고 4티어 최초 토벌 전광판 공지 및 무잠금 20위 랭킹(GM 제외) 제공 |
| 월드 보스 | `api_world_boss_status(p_session_token)`, `api_world_boss_strike(p_session_token, p_damage, p_elapsed_ms)`, `api_world_boss_claim(p_session_token)` | 현황은 무잠금 읽기(현재 창 풀 체력·내 기여·상위 10위·직전 창 정산 미리보기, GM 제외), 강습은 `characters FOR UPDATE` 잠금·`Lv.50+`·창당 3회·유효 시간(`3~128초`) 검증 후 전투력 기반 피해 상한 보정·즉시 참여 보상·창 전환 자동 정산·격파 전광판 공지를 원자 처리하고, 정산은 종료 후 2시간 이내 1회 한정(격파 12만 뎅 + 보스 전리품 + 피해 1위 30만 / 2~3위 15만 / 4~10위 6만, 미격파 순위 보너스 50%) |
| 성소 방어/지하 던전 | `api_sanctuary_siege_status(p_session_token)`, `api_sanctuary_siege_strike(p_session_token, p_mode, p_floor, p_damage, p_elapsed_ms)`, `api_sanctuary_siege_claim(p_session_token)` | 점령 결의단(`guilds.sanctuary_holder_until > now()`, `Lv.48+`, GM 제외) 검증 후 방어전(`defense`, 창당 2회 90초 강습·결의단 공유 방벽 40만/45만/50만·전투력 기반 피해 보정·즉시 보상) 및 지하 비밀 던전(`undercroft`, 일일 1~3층 순차 격파 + 열쇠 소모형 4층 심층 통치자)을 원자 정산하고, 창 종료 후 1시간 내 방어 성공 보너스(`5만 뎅` + 습격대장 전리품 + MVP 보너스 + `지하 묘실 열쇠 +1`) 또는 위로금을 지급 |
| 유물 각인/장비 각성 | `api_imprint_ancient_relic(p_session_token, p_relic_id, p_client_earned_exp)`, `api_awaken_equipment_slot(p_session_token, p_slot)` | `characters FOR UPDATE` 잠금 및 `level >= 60` 서버 검증 후 만렙 초과 경험치(`spent_exp`)·보스 재료·뎅을 원자 차감하여 4대 고대 유물(1~10단계) 및 10-슬롯 장비 각성(★1~★5)을 확정 저장하고 `calc_character_combat_stats`·`power_score`를 즉시 재산출 |
| 운영자 콘솔 | `api_gm_action(p_session_token, p_action, p_payload)` | `characters FOR UPDATE` 잠금 및 `is_gm = true` 서버 재검증, 전 지급 아이템 `bound = true` 강제 및 `audit_log` 기록 |
| 장비 감정/재연마 | `api_identify_equip(p_session_token, p_target)`, `api_reforge_equip_affix(p_session_token, p_target)` | 상점 전용 `identify_scroll` 1장 원자 차감 후 미감정 영웅·전설 장비에 8종 접두 + 1~5단계(`affix_tier`) CSPRNG 확정 저장(리세마라 차단); 재연마는 영웅 10만 / 전설 50만 뎅을 차감해 새 접두 + 1~5단계를 동시 재추첨 |
| 로드/저장 | `api_get_character(p_token)`, `api_save_progress(p_token, p_patch)` | 12개 정규 맵 화이트리스트, 10-슬롯 `equip_slot` 검증(장착 시 `ring1`/`ring2` 분리 강제), `affix_id` 8종 화이트리스트 검증 및 서버 `calc_character_combat_stats` 스탯 동기화, `bound_abyss_crystal` 귀속 강제, `unlocked_skills`/`unlocked_companions` 덮어쓰기 차단, `active_tempo_buffs`·고룡/고대/10슬롯 장비 요구 레벨 검증, 수호 결의단 HP `+3%` 반영 |
| 상점/제작 | `api_shop_buy(p_token, p_item_id, p_qty)`, `api_craft_item(p_session_token, p_recipe_id, p_qty)` | 상점 32종 1:1 카탈로그(`정화의 성수` 제거, `축복의 강화 서` 및 신규 장갑/부츠/반지/목걸이/세트 방어구 드랍·보상·단조 전용, 중복 주문서 통합), 혼돈 할증(`+20/+35%`) 우선 및 비혼돈 수호 결의단 `-5%` 감면, 43종 제작(4직업 5부위 전설 세트 천장 단조 20종 포함) 원자 차감/지급 |
| 스킬/동행 | `api_learn_skill_tome(p_session_token, p_tome_item_id)`, `api_unlock_companion(p_session_token, p_contract_item_id)` | 비전 각인서 4종 / 동행 계약석 4종 소모 및 영구 해금 |
| 성향/PvP | `api_alignment_get`, `api_alignment_recover`, `api_atone_alignment`, `api_pvp_attack` | `character_id` 오름차순 교착 방지 잠금, 20% 소각 현상금, 성소 속박, 각인전 `active` 결의단 교전 면책 |
| 소셜/스냅샷 | `api_social_snapshot(p_session_token, p_mail_limit)` | 45초 단일 폴링으로 성향·파티·거래·우편·결의단·`sanctuary_war`(수호 결의단 & 상위 점수) 일괄 반환 |
| 성소 각인전 | `api_submit_sanctuary_score`, `api_imprint_sanctuary`, `get_sanctuary_war_state` | 20초 배치 점수 누적(배치 캡 600, `p_batch_key` 멱등), 제단 반경 3.5타일 검증 및 비귀속 창고 보급 입고 |
| 증명의 탑 | `api_proof_tower_complete`, `api_proof_tower_claim_weekly`, `api_proof_tower_rankings` | 1~40단계 순차 돌파(21~40 심층 Lv.60 필수)·최초/시즌 반복(+25%)/주간 심층 관문(25·30·35·40층) 보상·7일 에포크 주간 도달 정산·역대 등반 & 이번 주 심층 시즌 랭킹(GM 제외) |
| 파티/경제 | `api_party_*`, `api_trade_*`, `api_mail_*`, `api_guild_*`, `api_claim_legendary_drop` | 귀속 아이템(`bound = true`) 거래·우편·결의단 창고 입고 차단, 전설 드롭 쿨다운 원자 보장 |

---

## 6. 7대 필수 검증 게이트 (코드/데이터/SQL 변경 시 순서대로 실행)

모든 작업 완료 시 아래 **7대 검증 명령어**가 단 1건의 실패도 없이 모두 `PASS` 해야만 커밋·배포할 수 있다.

```bash
# 1) 타 IP 고유명사·금지어 정적 검사 (위반 0건)
npm run check:names

# 2) data/*.json 스키마·중복 ID·교차 참조·포탈 좌표 무결성 검증
node scripts/validate-content.mjs

# 3) SQL 마이그레이션 8대 멱등 규칙·search_path·타 앱 8개 보호 테이블 불가침 감사
node scripts/verify-sql-settings.mjs --check --json

# 4) 전체 Vitest 단위·통합·회귀 테스트
npm run test

# 5) Lv.60 4클래스 밸런스 밴드 & 결정론적 전투/경제 시뮬레이션 게이트
node scripts/sim-balance.mjs --check

# 6) 20인 동시접속(5x4 풀파티·12타일 컬링·Realtime 예산) 부하 시뮬레이션 게이트
node scripts/sim-load-20p.mjs --check

# 7) 프로덕션 번들 빌드 검증
npm run build
```

---

## 7. 제미나이(Gemini) 실전 프롬프트 요청 템플릿

제미나이에 작업을 지시할 때 아래 템플릿을 복사해 붙여넣으면 가장 정교한 설계안이나 구현 프롬프트를 얻을 수 있습니다.

### 템플릿 A — 코딩 에이전트(Antigravity) 전달용 구현 프롬프트 작성 요청
> 업로드한 `발트라 연대기 마스터 지식베이스(Phase C12 기준)`의 **핵심 불변식 6원칙**을 100% 준수하여, `[원하는 신규 기능/개선 주제]`를 구현하기 위한 **코딩 에이전트 지시용 마스터 프롬프트**를 작성해 줘.
> - Step 0(사전 스캔 파일 목록) → Step 1~4(데이터·순수 규칙 `src/core/*`·서버 `SECURITY DEFINER` RPC·32색 팔레트 UI 증분 설계) → Step 5(신규 Vitest 테스트 항목 및 7대 검증 게이트) 구조로 작성할 것.
> - 20번째 신규 DB 테이블 생성 금지, 추가 백그라운드 폴링 금지, Realtime 6채널 및 솔로 무전송 게이트 유지, 귀속 아이템 창고 차단(`C1-B`) 및 `C1~C12` 기존 RPC 호환성 보호 조건을 반드시 명시해 줘.

### 템플릿 B — 무코드 콘텐츠(신규 사냥터 / 몬스터 / 제작 레시피) 확장 기획
> 이 지식베이스 3장·4장 규격에 맞춰 `data/monsters.json`, `data/drops.json`, `data/items.json`(필요 시 `data/maps.json`, `src/gfx/atlasManifest.js`)만 증분 확장하는 기획안과 JSON 패치를 작성해 줘.
> - 기존 ID는 절대 변경하지 말고 `/^[a-z0-9_]+$/` 규칙을 지킬 것.
> - 타사 게임 고유명사가 0건인지 자체 점검하고, `sim-balance.mjs --check`의 기존 밸런스 밴드를 깨뜨리지 않는 수치 근거를 표로 함께 제시해 줘.

### 템플릿 C — Supabase(`GOWON`) 멱등 SQL 마이그레이션 작성
> 이 지식베이스 5장과 `20261229160000_phase_c12_canyon_and_archwyrm_lair.sql` 최신 스키마를 기준으로 `[원하는 DB 변경]`용 100% 멱등 SQL 마이그레이션을 작성해 줘.
> - 신규 테이블 생성 금지(**활성 코어 테이블 18개(레거시 매핑 포함 물리 19개 상한 고정)** 내 `ADD COLUMN IF NOT EXISTS`만 허용), 타 앱 보호 테이블 8종 접근 금지.
> - 모든 함수에 `SECURITY DEFINER`와 `SET search_path = public, extensions`를 명시하고, `character_id` 오름차순 `FOR UPDATE` 잠금, 파일 말미 `REVOKE ALL ... FROM PUBLIC; GRANT EXECUTE ... TO anon, authenticated; NOTIFY pgrst, 'reload schema';`를 빠짐없이 포함해 줘.

### 템플릿 D — 버그 원인 분석 및 최소 범위 수정안 도출
> 현재 발트라 연대기에서 `[증상 설명]` 문제가 발생했어. 지식베이스의 모듈 아키텍처(2장)와 서버/클라이언트 권위 분리 원칙(0장)을 바탕으로:
> 1) 유력한 원인 가설 2~3가지(클라이언트 상태/UI vs 네트워크/RPC vs DB 제약조건),
> 2) 확인해야 할 파일과 함수명,
> 3) 기존 기능을 깨뜨리지 않는 최소 증분(diff) 수정안과 회귀 테스트 케이스를 제시해 줘.
