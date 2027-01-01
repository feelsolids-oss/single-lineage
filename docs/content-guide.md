# 발트라 연대기 — 무코드(0줄 코드 변경) 콘텐츠 확장 가이드

본 문서는 `src/` 하위의 엔진·UI·렌더러 코드를 단 한 줄도 수정하지 않고 `data/*.json` 편집만으로 신규 아이템, 드롭 테이블, 몬스터(4종 AI 지원), 사냥터 맵을 추가하는 표준 절차와 검증 규칙을 안내합니다.

---

## 1. 콘텐츠 파이프라인 개요

발트라 연대기의 모든 월드 데이터는 루트의 `data/` 디렉터리에 있는 5개 JSON 파일로 분리되어 있습니다.

| 파일 경로 | 도메인 | 역할 |
| --- | --- | --- |
| `data/items.json` | `items` | 소비 아이템, 재료, 무기·방어구 템플릿 및 상점 노출 카테고리 정의 |
| `data/classes.json` | `classes` | 4종 기본 직업 스탯, 레벨당 성장치(`growth`), 스킬, 초기 지급 장비 정의 |
| `data/drops.json` | `drops` | 몬스터 처치 시 화폐(`cur`) 및 아이템 확률·수량(`min`..`max`) 테이블 정의 |
| `data/monsters.json` | `monsters` | 일반 몬스터 및 필드 보스(`잿불왕 무덤군주` 등)의 스탯·AI·드롭 연결 정의 |
| `data/maps.json` | `maps` | 안전지대 및 사냥터의 크기, 타일셋, 오브젝트, NPC, 스폰존, 양방향 포탈 정의 |

- **공통 루트 버전**: 모든 JSON 파일 최상단에는 `"schemaVersion": 1`이 반드시 포함되어야 합니다.
- **이중 안전망 구조**:
  1. **런타임 관용적 스킵 (`src/data/loader.js`)**: 브라우저 실행 중 일부 항목에 필드 누락이 발생하더라도 게임을 중단(`throw`)하지 않고 콘솔에 `[ContentSchema]` 경고를 남긴 뒤 해당 항목만 건너뛰고 정상 항목들로 월드를 구동합니다.
  2. **CLI/CI 엄격 차단 (`scripts/validate-content.mjs`)**: 로컬 검증 및 GitHub Actions 배포 파이프라인에서는 문법 오류·필수 필드 누락·중복 ID·교차 참조 불일치·포탈 좌표 이탈이 **1건이라도 발견되면 즉시 종료 코드 `1`로 빌드를 차단**합니다.

---

## 2. 도메인별 필수 스키마 및 단위 규격

### 2.1 아이템 (`data/items.json`)
- **식별자(`id`)**: 소문자 영문, 숫자, 밑줄만 허용(`/^[a-z0-9_]+$/`). 원격 DB에 저장된 기존 캐릭터 아이템과의 호환을 위해 이미 배포된 `id`는 절대 변경하지 않습니다.
- **슬롯(`slot`)**: `weapon`, `armor`, `helm`, `sub`, `boots`, `ring`, `consumable`, `material`, `quest`
- **등급(`grade`)**: `common`(일반), `rare`(희귀), `unique`(영웅), `legendary`(전설)
- **필수 필드**: `id`, `name`, `slot`, `grade`, `price`(0 이상 숫자), `stackable`(불리언), `sprite`(아이콘 식별자)

### 2.2 드롭 테이블 (`data/drops.json`)
- `tables` 객체 아래에 테이블 ID(`drops_<몬스터명>`)를 키로 두고 배열을 정의합니다.
- **화폐 드롭**: 첫 원소로 `{ "itemId": "cur", "min": 150, "max": 260, "chance": 1.0 }` 형식을 사용합니다.
- **아이템 드롭**: `itemId`는 반드시 `data/items.json`에 등록된 정규 `id`여야 하며, `min`/`max`는 0 이상의 정수(`max >= min`), `chance`는 `0 < chance <= 1` 범위의 실수입니다.

### 2.3 몬스터 및 AI 4종 (`data/monsters.json`)
- 모든 거리·사거리·속도 수치는 **아이소메트릭 월드 타일(`tiles`, `tiles/sec`)** 기준입니다.
- **필수 필드**: `id`, `name`, `level`, `hp`, `atk`, `def`, `exp`, `speed`, `aggroRange`, `leashRange`, `attackInterval`, `ai`, `dropTable`, `sprite`
- **AI 행동 아키타입 4종(`ai`)**:
  - `"melee"`: 사거리 밖 추격 및 근접 물리 타격 (`attackRange` 권장 `1.35 ~ 1.95`)
  - `"ranged"`: 사거리 내 원거리 투사체 공격 및 쿨타임 중 근접 타겟으로부터 후진 카이팅 (`attackRange` 권장 `4.5 ~ 5.2`)
  - `"flee"`: 평시 교전하다가 체력 비율이 `fleeHpRatio`(기본 `0.35`) 이하로 떨어지면 장애물을 우회하며 리쉬 보호 반경 내에서 가속 도주
  - `"summoner"`: 교전 중 `summonInterval`(초)마다 `summonMonsterId` 하수인을 최대 `maxSummons`마리까지 소환 (소환된 하수인은 처치 시 경험치·재화·전리품을 드롭하지 않으며 연쇄 소환도 차단됨)
- **스프라이트 키 및 자동 폴백**:
  - 기본 내장 스프라이트: `orc_warrior`, `wolf_kin`, `skeleton_archer`, `hoof_archer`, `flame_imp`, `ash_necromancer`, `bear_kin`, `stone_golem`, `ember_tomb_lord`
  - 미등록 커스텀 `sprite` 이름을 입력해도 크래시하지 않으며, 키 이름 힌트(`archer`/`bow` → 궁수형, `wiz`/`mage`/`necro`/`imp` → 술사형, `golem`/`giant` → 거인형, `bear`/`wolf`/`beast` → 야수형, 그 외 → 전사형)에 따라 자동으로 도트 스프라이트가 매핑됩니다.

---

## 3. 실전 예제 — 코드 변경 0줄로 신규 몬스터 1종(`moss_guardian`) 추가하기

### 3.1 `data/drops.json`의 `"tables"`에 드롭 테이블 추가
```json
"drops_moss_guardian": [
  { "itemId": "cur", "min": 160, "max": 290, "chance": 1.0 },
  { "itemId": "conc_potion", "min": 1, "max": 1, "chance": 0.32 },
  { "itemId": "star_iron", "min": 1, "max": 1, "chance": 0.14 },
  { "itemId": "armor_scroll", "min": 1, "max": 1, "chance": 0.12 }
]
```

### 3.2 `data/monsters.json`의 `"monsters"` 배열에 몬스터 추가
```json
{
  "id": "moss_guardian",
  "name": "이끼 수호병",
  "level": 8,
  "isBoss": false,
  "ai": "melee",
  "attackType": "melee",
  "hp": 280,
  "atk": 24,
  "def": 8,
  "exp": 108,
  "lawGain": 34,
  "speed": 1.85,
  "attackRange": 1.55,
  "attackInterval": 1.45,
  "aggroRange": 5.0,
  "leashRange": 11.0,
  "dropTable": "drops_moss_guardian",
  "sprite": "moss_golem_guardian",
  "size": "large"
}
```

---

## 4. 실전 예제 — 코드 변경 0줄로 신규 사냥터 맵 1종(`mist_hollow`) 추가하기

포탈을 연결할 때는 도착 좌표(`toX`, `toY`)를 상대 맵 포탈 중심으로부터 **1.8 ~ 2.2타일 옆**(안전 석판 반경 `3.4`타일 안쪽이면서 포탈 즉시 발동 반경 `1.1`타일 바깥)으로 지정하여 진입 직후 역귀환 루프를 방지합니다.

### 4.1 `data/maps.json`의 `ash_forest.portals` 배열에 진입 포탈 추가
```json
{
  "id": "portal_ash_to_mist_hollow",
  "name": "안개 분지 오솔길",
  "subLabel": "[신규 습지 사냥터]",
  "x": 38.0,
  "y": 22.0,
  "toMap": "mist_hollow",
  "toX": 6.8,
  "toY": 6.8
}
```

### 4.2 `data/maps.json`의 `"maps"` 배열에 `mist_hollow` 추가
```json
{
  "id": "mist_hollow",
  "name": "안개 분지",
  "type": "field",
  "tileset": "ash_woods",
  "width": 32,
  "height": 32,
  "safe": false,
  "spawnX": 6.8,
  "spawnY": 6.8,
  "bossSpawnX": 24.5,
  "bossSpawnY": 24.5,
  "bossMonsterId": "ember_tomb_lord",
  "killsForBoss": 500,
  "seed": 604812,
  "bgm": "field_mist",
  "ambient": "forest_wind",
  "props": [
    { "type": "torch", "x": 8.6, "y": 5.4, "radius": 0.35 },
    { "type": "ruin_pillar", "x": 22.0, "y": 24.5, "radius": 0.6 }
  ],
  "npcs": [],
  "spawns": [
    {
      "monsterId": "moss_guardian",
      "count": 6,
      "respawnSec": 6.5,
      "area": { "cx": 15.5, "cy": 15.5, "spread": 4.8 }
    },
    {
      "monsterId": "wolf_kin",
      "count": 4,
      "respawnSec": 6.5,
      "area": { "cx": 20.5, "cy": 14.0, "spread": 4.5 }
    }
  ],
  "portals": [
    {
      "id": "portal_mist_to_ash_forest",
      "name": "잿빛 숲 복귀진",
      "subLabel": "[잿빛 숲 이동]",
      "x": 5.0,
      "y": 5.0,
      "toMap": "ash_forest",
      "toX": 36.0,
      "toY": 22.0
    }
  ]
}
```

---

## 5. 제출 전 로컬 검증 체크리스트

JSON 파일을 수정하거나 추가한 뒤 커밋하기 전에 반드시 아래 4개 명령을 순서대로 실행하여 모두 통과하는지 확인합니다.

```bash
# 1. 5대 콘텐츠 JSON 문법·스키마·중복 ID·교차 참조·포탈 경계 정적 검증 (종료 코드 0 필수)
node scripts/validate-content.mjs

# 2. 발트라 세계관 명칭 규칙 및 금지어 정적 검사 (검출 0건 필수)
npm run check:names

# 3. 전투·네트워크·콘텐츠·몬스터 AI 단위 테스트 전체 실행
npm run test

# 4. 프로덕션 번들 빌드 확인
npm run build
```
