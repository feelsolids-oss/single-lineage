# 발트라 연대기 — 16비트 다크 판타지 아트 디렉션 및 픽셀 아틀라스 규격

본 문서는 `발트라 연대기` 6단계(P6) 비주얼 고도화 전반에 적용되는 **32색 고정 다크 판타지 팔레트(`VALTRA_PALETTE_32`)**, **스프라이트·타일 논리 해상도**, **애니메이션 상태**, **발밑 중앙 정렬 앵커(Anchor)**, 그리고 **오프스크린 픽셀 아틀라스 렌더링 표준**을 정의합니다.

---

## 1. 핵심 비주얼 원칙

1. **절제된 16비트 다크 판타지 명암 대비**:
   - 월드 배경과 지형·구조물은 저채도·중저명도의 심연/자연/석재 톤(1~12번)을 사용해 눈의 피로를 줄이고 밤 사냥터의 무게감을 유지합니다.
   - 플레이어 장비, 드롭 전리품, 보스 예고 장판(`[P5-1]`), 타격 이펙트에만 고명도 메탈릭·비전·화염·전설 황금 하이라이트(17~18번, 24~32번)를 집중 배치해 전장 가독성을 극대화합니다.
2. **단일 32색 팔레트 강제(`VALTRA_PALETTE_32`)**:
   - 모든 픽셀 아트 스프라이트 시트는 `0`번 투명(`null`) 인덱스와 `1~32`번 팔레트 색상만 사용할 수 있으며, 등록 시 `validatePaletteCompliance()` 정적·런타임 검증을 통과해야 합니다.
3. **무보간 정수 픽셀 스냅(`Pixel-Perfect Rendering`)**:
   - 모든 캔버스 컨텍스트(오프스크린 아틀라스 및 메인 월드 캔버스)는 `ctx.imageSmoothingEnabled = false`를 강제하고, 목적지 좌표(`dx, dy`)와 출력 크기(`dw, dh`)를 정수 픽셀(`Math.round`)로 스냅하여 서브픽셀 블러를 원천 차단합니다.

---

## 2. 32색 고정 팔레트 (`VALTRA_PALETTE_32`)

코드 기준 단일 진실 공급원(SSOT)은 `src/ui/palette.js`입니다. `0`번 인덱스는 완전 투명(`transparent` / 기본 글리프 `'.'`)이며, `1~32`번 인덱스는 5개 톤 그룹으로 구성됩니다.

### 2.1 심연·그림자 톤 (4색: Index `1~4`)

| Index | 기본 글리프 | 시맨틱 키 | HEX | 용도 |
| :---: | :---: | --- | :---: | --- |
| `1` | `1` | `abyss_void` | `#090b08` | 월드 칠흑 배경 및 스프라이트 최외곽 실루엣 윤곽선 |
| `2` | `2` | `shadow_obsidian` | `#141816` | 흑요석 암부, 내부 파츠 경계선, 깊은 접지 그늘 |
| `3` | `3` | `shadow_umbral` | `#1f2428` | 석재·무쇠 장비의 심부 그림자 |
| `4` | `4` | `shadow_crypt` | `#2a1d24` | 지하 묘소·고대 제단의 자색 그림자 |

### 2.2 석재·지형·수목 자연 톤 (8색: Index `5~12`)

| Index | 기본 글리프 | 시맨틱 키 | HEX | 용도 |
| :---: | :---: | --- | :---: | --- |
| `5` | `5` | `earth_peat` | `#241b14` | 습지 토탄, 짙은 토양·목재 암부 |
| `6` | `6` | `earth_loam` | `#3b2d20` | 황무지 흙길, 목조 기둥·상자 몸체 중간톤 |
| `7` | `7` | `earth_ochre` | `#5c4632` | 건조 황토, 고목 줄기·목판 상자 명부 |
| `8` | `8` | `flora_deep_moss` | `#182615` | 잿빛 숲 심층 이끼, 어두운 잔디 바닥 |
| `9` | `9` | `flora_pine` | `#283f22` | 침엽 암록색, 수목·숲 의복 중간톤 |
| `10` | `A` | `flora_fern` | `#446838` | 양치 녹색, 수풀·약초 하이라이트 |
| `11` | `B` | `stone_slate` | `#353a3f` | 고대 점판암, 거점 광장 석판·성벽 중간톤 |
| `12` | `C` | `stone_ash` | `#535b63` | 풍화된 잿빛 석재, 비석·기둥 모서리 명부 |

### 2.3 강철·가죽·갑주 메탈릭 톤 (6색: Index `13~18`)

| Index | 기본 글리프 | 시맨틱 키 | HEX | 용도 |
| :---: | :---: | --- | :---: | --- |
| `13` | `D` | `leather_dark` | `#4a2c1d` | 암갈색 무두 가죽, 칼집·부츠·벨트 암부 |
| `14` | `E` | `leather_saddle` | `#78492e` | 안장 가죽, 장궁 활대·물약 코르크 마개 |
| `15` | `F` | `leather_tan` | `#a66d46` | 건조 가죽 명부, 목재 테두리 하이라이트 |
| `16` | `G` | `steel_iron` | `#6e7885` | 단조 무쇠, 사슬 갑옷·상자 철제 테두리 중간톤 |
| `17` | `H` | `steel_blade` | `#9aa6b5` | 연마된 강철, 대검 검신·판금 갑주 명부 |
| `18` | `I` | `steel_gleam` | `#cfd8e3` | 백은색 칼날 스페큘러, 유리병 목·금속 반사광 |

### 2.4 피부·직물·백골 톤 (4색: Index `19~22`)

| Index | 기본 글리프 | 시맨틱 키 | HEX | 용도 |
| :---: | :---: | --- | :---: | --- |
| `19` | `J` | `cloth_indigo` | `#2d3554` | 심야 감청 직물, 마도사 로브·성물함 내피 |
| `20` | `K` | `skin_dusk` | `#9e7458` | 황혼 피부 음영, 황동 장식 중간톤 |
| `21` | `L` | `skin_warm` | `#d6ab88` | 온기 있는 피부 전면 명부 |
| `22` | `M` | `bone_parchment` | `#e6dec8` | 고대 양피지 두루마리, 해골·백골 유물 |

### 2.5 비전 마법·화염·혈흔·신성·전설 골드 하이라이트 톤 (10색: Index `23~32`)

| Index | 기본 글리프 | 시맨틱 키 | HEX | 용도 |
| :---: | :---: | --- | :---: | --- |
| `23` | `N` | `blood_crimson` | `#7a1c1c` | 응고된 심홍 혈흔, 붉은 회복약·봉인 인장 암부 |
| `24` | `O` | `blood_scarlet` | `#c9302c` | 선홍색 생명력, 붉은 회복약 액체·적대 표식 |
| `25` | `P` | `flame_ember` | `#d95b16` | 타오르는 잿불, 화염 코어·농축 회복약 암부 |
| `26` | `Q` | `flame_amber` | `#f2992e` | 호박색 불꽃, 횃불 광원·농축 회복약 명부 |
| `27` | `R` | `gold_antique` | `#b8861b` | 고대 황금 암부, 크로니아 동전 테두리·성궤 음영 |
| `28` | `S` | `gold_legend` | `#f2c94c` | 전설 황금 명부, 크로니아 금화·무덤군주 왕관 |
| `29` | `T` | `holy_ivory` | `#fff7d6` | 신성 백금광, 축복 인장·보석 및 금화 최상위 광택 |
| `30` | `U` | `arcane_violet` | `#7c3aed` | 심연 비전 자색, 영웅 등급 전리품·변신 비술 |
| `31` | `V` | `arcane_azure` | `#3b82f6` | 룬 청색 마력, 희귀 등급 전리품·포탈·마정석 |
| `32` | `W` | `venom_emerald` | `#22c55e` | 생명·신속 취록광, 속도 향상 물약·고급 보석 |

---

## 3. 스프라이트·타일 해상도 및 앵커 표준

| 에셋 분류 | 논리 그리드 (`sw × sh`) | 화면 출력 기준 | 기준 앵커 (`anchorX, anchorY`) | 비고 |
| --- | :---: | :---: | :---: | --- |
| **기본 논리 타일** | `32 × 32` (아이소메트릭 다이아몬드 베이크 `64 × 32`) | `84 × 42` (`TILE_W × TILE_H`, 2:1 투영) | 타일 중심 `(32, 16)` | 2:1 아이소메트릭 바닥 그리드 |
| **드롭 전리품·아이콘** | `16 × 16` | `32 × 32` (정수 `2×` 배율) | 발밑 중앙 `(8, 14)` | 상단 2px 여백 확보로 이름표 간섭 방지 |
| **일반 캐릭터·몬스터·NPC** | `32 × 32` (장병기 확장 시 최대 `40 × 44`) | 정수/고정 배율 스냅 | 발밑 중앙 `(sw / 2, sh)` (`(0.5, 1.0)`) | `[BUG-1]` 물리 충돌 원(`r = 0.34` 타일) 중심과 일치 |
| **대형 필드 보스** | `64 × 64` | 정수/고정 배율 스냅 | 발밑 중앙 `(32, 64)` (`(0.5, 1.0)`) | `잿불왕 무덤군주` 등 대형 우두머리 규격 |

### 3.1 표준 애니메이션 상태 키 (`ANIMATION_STATES`)
모든 액터/스프라이트 시트는 아래 5개 표준 상태 키를 사용합니다.
- `idle`: 대기 호흡·광택 루프 (기본 2프레임, 미정의 상태 요청 시 기본 폴백 상태)
- `walk`: 이동 보행 사이클 (기본 4프레임)
- `attack`: 주무기 타격·사격 모션 (기본 3~4프레임)
- `hurt`: 피격 경직 프레임 (1~2프레임)
- `cast`: 스킬 영창 및 보스 예고 패턴(`[P5-1]`) 시전 모션 (2~4프레임)

### 3.2 방향(`direction`) 및 좌우 대칭 플립 규칙
- 기본 측면·쿼터뷰 스프라이트는 **우측(`right`, `facing >= 0`)** 기준으로 작화합니다.
- `getSpriteFrame(id, state, frameIndex, direction)` 조회 시:
  - 시트에 해당 방향 전용 행(`left`, `up`, `down`, `se`, `sw` 등)이 정의되어 있으면 해당 행의 `sx, sy`를 반환(`flipX: false`)합니다.
  - 좌측(`left` 또는 `direction < 0`) 요청 시 전용 `left` 행이 없으면 우측 행 좌표를 `O(1)`로 반환하고 `flipX: true` 플래그를 설정하여, 렌더러가 발밑 중앙 앵커(`anchorX`) 축을 기준으로 흔들림 없이 수평 반전 드로잉합니다.

### 3.3 발밑 중앙 정렬 앵커와 `[BUG-1]` 물리 충돌 일치 기준
- 엔티티의 월드 좌표 `(wx, wy)`를 `worldToScreen(wx, wy)`로 투영한 화면 좌표 `(sx, sy)`는 **발밑 접지점(그림자 타원 중심 및 물리 충돌 반경 `PLAYER_COLLISION_RADIUS = 0.34`의 중심)**입니다.
- 따라서 모든 월드 배치형 스프라이트는 발밑 중앙을 `(anchorX, anchorY)`로 지정하여, `drawSpriteFrame` 호출 시 `(Math.round(sx) - scaledAnchorX, Math.round(sy) - scaledAnchorY)`에 정확히 안착하고 Y-깊이 정렬(`depthY = pos.iy`) 시 구조물·몬스터·플레이어 간 앞뒤 가림 오차가 발생하지 않도록 합니다.

---

## 4. 아틀라스 베이킹 파이프라인 및 헤드리스 폴백 아키텍처

1. **선언적 픽셀 그리드 → 부팅 1회 오프스크린 베이킹 (`src/ui/spriteAtlas.js`)**:
   - 각 스프라이트 시트는 숫자 인덱스 행렬(`0~32`) 또는 글리프 압축 문자열 배열로 등록됩니다.
   - 등록 시점에 `validatePaletteCompliance`로 32색 팔레트 무결성을 검증하고 상태·방향·프레임별 아틀라스 소스 영역(`sx, sy, sw, sh, anchorX, anchorY`)을 `O(1)` 해시 테이블에 사전 계산합니다.
   - 브라우저 런타임에서는 오프스크린 캔버스에 수평 런렝스(`fillRect` RLE) 방식으로 시트당 단 1회만 베이킹하여 캐싱하고, 매 프레임 `ctx.drawImage` 단일 호출로 렌더링합니다.
2. **외부 이미지 아틀라스 통합 인터페이스**:
   - 추후 정적 PNG 스프라이트 시트가 추가되더라도 동일한 `getSpriteFrame` / `drawSpriteFrame` 인터페이스로 소비할 수 있도록 `registerImageAtlas` / `loadExternalImageAtlas` 로더를 함께 제공합니다.
3. **헤드리스(Vitest Node/jsdom) 및 미등록 에셋 안전 폴백**:
   - `HTMLCanvasElement.getContext('2d')`가 없거나 제한된 테스트 환경에서도 시트 등록·팔레트 검증·프레임 좌표 조회(`getSpriteFrame`)는 DOM 의존성 없이 100% 동작합니다.
   - 드로잉 시점(`drawSpriteFrame`)에 2D 서피스를 생성할 수 없거나 미등록 스프라이트 ID가 전달되면 에러 없이 `false`를 반환하며, `renderer.js`는 즉시 기존 `SpriteBank` 절차적 도트 렌더링으로 폴백합니다.

---

## 5. 4대 직업 및 변신(심연의 집행자) 스프라이트 시트 규격 (`[P6-2]`)

코드 기준 단일 진실 공급원(SSOT)은 `src/ui/classSprites.js`이며 `SpriteAtlas` 부팅 시 자동 등록됩니다.

| 시트 ID | 명칭 | 프레임 해상도 (`sw × sh`) | 출력 배율 / 크기 | 기준 앵커 (`anchorX, anchorY`) | 머리 위 HUD 오프셋 (`hudOffsetY`) | 핵심 시각 포인트 (`VALTRA_PALETTE_32`) |
| :---: | --- | :---: | :---: | :---: | :---: | --- |
| `knight` | 철갑기사 | `72 × 44` | `2×` (`144 × 88`) | `(36, 44)` | `82px` | 돔형 슬릿 중갑 투구, 다층 판금 견갑·흉갑, 진홍 망토, 강철 대검 참격 |
| `elf` | 숲의 엘프 | `72 × 44` | `2×` (`144 × 88`) | `(36, 44)` | `82px` | 금발 장발·뾰족 귀, 사격 시 녹색 레인저 후드, 가죽 경갑·화살통, 만곡 장궁 사격 |
| `wizard` | 흑마법사 | `72 × 44` | `2×` (`144 × 88`) | `(36, 44)` | `84px` | 심야 감청·자색 고깔 후드 플레어 로브, 비전 안광, 수정 보주 지팡이 & 비전 구체 영창 |
| `dark` | 그림자 암살자 | `72 × 44` | `2×` (`144 × 88`) | `(36, 44)` | `80px` | 흑요석 후드·붉은 안광 복면, 암행 가죽 갑주·단망토, 곡형 은빛 단검 & 선홍 초승달 참격 |
| `polymorph` | 심연의 집행자 (`valtra_archon`) | `72 × 48` | `2×` (`144 × 96`) | `(36, 48)` | `86px` | 황금 날개 뿔 왕관 대투구, 금빛·비전 이중 안광, 룬 대검 & 이중 비전 검기 |

- **애니메이션 상태 프레임 수**: 전 시트 공통 `idle` (2프레임), `walk` (4프레임), `attack` (3프레임), `hurt` (2프레임), `cast` (2프레임) — 총 13프레임/시트.
- **피격 실루엣 플래시**: `hitFlashTimer > 0` 구간에는 `hurt` 반동 프레임으로 전환됨과 동시에 `holy_ivory`(`#fff7d6`) 단색 실루엣 서피스가 1회 캐싱·오버레이되어 16비트 타격감을 표현합니다.

---

## 6. Stage 11 (`[P11-1]`) — 외부 PNG 아틀라스 매니페스트(12조합 + 주요 엔티티) 및 폴백 로더 규격

전체 프레임워크 마감 후 실제 외부 PNG 스프라이트 시트를 지정 경로에 넣기만 하면 **코드 수정 0줄**로 즉시 매핑되도록 `src/gfx/atlasManifest.js`와 `src/gfx/atlasLoader.js`에 단일 계약을 고정했습니다.

### 6.1 정적 PNG 드롭인 경로 규약 (Zero-Code Drop-in Path)
- 정적 파일 배치 루트: `public/sprites/<category>/<atlasKey>.png`
- 런타임 해석 URL: `${BASE_URL}sprites/<category>/<atlasKey>.png` (`resolveAtlasAssetUrl`)
- 카테고리(`ATLAS_CATEGORIES`):
  - `characters`: 12조합 플레이어 캐릭터 (`4클래스 × 3무장 티어: base / hero / legend`)
  - `polymorphs`: 변신 외형 3종 (`poly_orc`, `poly_red_knight`, `poly_oblivion_knight`)
  - `monsters`: 필드 몬스터 10종 (`mob_<monsterId>`) + 필드 보스 1종 (`boss_ember_tomb_lord`)
  - `npcs`: 거점 마을 NPC 3종 (`npc_dora`, `npc_blacksmith`, `npc_warehouse`)

### 6.2 액션 상태별 표준 프레임 규격 (`STANDARD_ACTION_FRAME_SPECS` · 4행 × 6열)
Stage 10에서 확정한 모션 상태(`idle`, `move`, `attack`, `cast`) 및 타격·시전 타이밍(`0.36s` / `0.40s`)과 1:1 정합합니다.

| 액션 키 (`action`) | 행 인덱스 (`row`) | 시작 열 (`startCol`) | 프레임 수 (`frames`) | 프레임 주기 (`frameDurationMs`) | 1사이클 시간 (`cycleDurationMs`) | 루프 (`loop`) | 핵심 키프레임 (`0-based`) |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| `idle` | `0` | `0` | `4` | `320 ms` | `1280 ms` | `true` | 호흡·무기 광택 루프 |
| `move` (`walk` 호환) | `1` | `0` | `6` | `110 ms` | `660 ms` | `true` | 발소음 키프레임 `[1, 4]` |
| `attack` | `2` | `0` | `4` | `90 ms` | `360 ms` | `false` | **`hitKeyframe = 2`** (`180 ms` 타격 판정점) |
| `cast` | `3` | `0` | `4` | `100 ms` | `400 ms` | `false` | **`castKeyframe = 2`** (`200 ms` 마법 발현점) |

### 6.3 확정 아틀라스 조합 키 전체 목록 (총 29종: 12조합 캐릭터 + 주요 엔티티 17종)

| 구분 | 아틀라스 키 (`atlasKey`) | 정적 파일 경로 (`public/` 하위) | 셀 크기 (`sw × sh`) | 전체 시트 크기 (`6열 × 4행`) | 발밑 앵커 (`anchorX, anchorY`) | 미로드 시 폴백 렌더러 |
| :---: | --- | --- | :---: | :---: | :---: | --- |
| 캐릭터 12조합 | `char_knight_base` / `char_knight_hero` / `char_knight_legend` | `sprites/characters/char_knight_<tier>.png` | `72 × 44` | `432 × 176` | `(36, 44)` | `SpriteAtlas('knight')` |
| 캐릭터 12조합 | `char_elf_base` / `char_elf_hero` / `char_elf_legend` | `sprites/characters/char_elf_<tier>.png` | `72 × 44` | `432 × 176` | `(36, 44)` | `SpriteAtlas('elf')` |
| 캐릭터 12조합 | `char_wizard_base` / `char_wizard_hero` / `char_wizard_legend` | `sprites/characters/char_wizard_<tier>.png` | `72 × 44` | `432 × 176` | `(36, 44)` | `SpriteAtlas('wizard')` |
| 캐릭터 12조합 | `char_dark_base` / `char_dark_hero` / `char_dark_legend` | `sprites/characters/char_dark_<tier>.png` | `72 × 44` | `432 × 176` | `(36, 44)` | `SpriteAtlas('dark')` |
| 변신 3종 | `poly_orc` / `poly_red_knight` / `poly_oblivion_knight` | `sprites/polymorphs/poly_<id>.png` | `72 × 48` | `432 × 192` | `(36, 48)` | `SpriteAtlas('polymorph')` |
| 일반 몬스터 10종 | `mob_meadow_hound`, `mob_reed_boar`, `mob_orc_warrior`, `mob_skeleton_archer`, `mob_wolf_kin`, `mob_bear_kin`, `mob_hoof_archer`, `mob_stone_golem`, `mob_flame_imp`, `mob_ash_necromancer` | `sprites/monsters/mob_<monsterId>.png` | `48 × 64` | `288 × 256` | `(24, 64)` | `drawMonsterSprite` |
| 필드 보스 1종 | `boss_ember_tomb_lord` | `sprites/monsters/boss_ember_tomb_lord.png` | `64 × 80` | `384 × 320` | `(32, 80)` | `drawMonsterSprite('boss_tomb_lord')` |
| 마을 NPC 3종 | `npc_dora`, `npc_blacksmith`, `npc_warehouse` | `sprites/npcs/<npcId>.png` | `48 × 64` | `288 × 256` | `(24, 64)` | `SpriteBank` / 헤드리스 폴백 |

### 6.4 비동기 캐시 로더 및 무결성 폴백 계약 (`src/gfx/atlasLoader.js`)
- **중복 로드 방지**: 동일 `atlasKey` 동시 요청 시 인플라이트 `Promise`를 단일 합류하고, 완료(`READY`) 및 실패(`FALLBACK`) 결과를 메모리 캐시에 고정하여 404 재요청 폭주를 원천 차단합니다.
- **무결성 폴백(Graceful Fallback)**: 외부 PNG 미투입 상태이거나 이미지 로드 실패·규격 미달·타임아웃·Node/Vitest(`Image` 미존재) 환경에서도 콘솔 에러 출력 `0건`, 렌더링 중단 `0건`으로 기존 절차적 플레이스홀더 렌더러가 즉시 동작합니다.

### 6.5 PNG 제작·투입 체크리스트 (`[P11-3]` 마감)

- **행별 모션 배치 (모든 시트 공통, 위→아래)**: `row 0 = idle (4f)` → `row 1 = move (6f)` → `row 2 = attack (4f, 타격 프레임 2)` → `row 3 = cast (4f, 시전 프레임 2)`. 프레임은 왼쪽 열부터 채우고 남는 열은 투명으로 둡니다.
- **전체 시트 픽셀 크기**: 캐릭터·변신 `432×176` / `432×192`, 일반 몬스터·NPC `288×256`, 보스 `384×320`. 크기가 규격보다 작으면 로더가 자동으로 절차적 폴백을 유지합니다.
- **투입 절차**: PNG를 `public/sprites/<category>/<atlasKey>.png`에 넣기만 하면 되며 코드 수정은 필요 없습니다. 한 장씩 투입해도 나머지는 기존 절차적 렌더링으로 유지됩니다.
- **자동 점검**: `node scripts/validate-content.mjs`가 12조합 키 누락, 프레임 수·타일 크기 0 이하, 음수 좌표, 경로 규칙, 시트 픽셀 크기 불일치를 매 실행마다 검사합니다(`atlasSheets=29`).
