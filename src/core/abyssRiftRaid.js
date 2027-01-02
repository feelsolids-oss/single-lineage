/* ==========================================================================
   abyssRiftRaid.js - [Phase C35] 1번 엔드컨텐츠: 심연의 균열 토벌전 (4인 파티 협동 웨이브 · 보스 레이드) 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM, typeof window 가드 준수)
   - 속삭임 섬 안전지대에서 입장하는 34×34 다크 판타지 현무암·화산 균열 아레나 (비열거형 가상 맵)
   - 4단계 균열 난이도 티어 (Tier 1 ~ Tier 4), 각 티어 3웨이브 구성:
     * Wave 1: 균열 선봉 쇄도 (다수 정예 몬스터 군단)
     * Wave 2: 심연 결계 수호장 (중형 수호 대장 + 원거리 사제 + 예고 장판)
     * Wave 3: 심연 지배자 레이드 (대형 레이드 보스 + 정예 호위 + 원형·직선·다중 분화구 복합 예고 장판)
   - 1~4인 파티 협동 스케일링 & 이종 직업 시너지 연동:
     * 적 체력 배율: 1인 1.00x / 2인 1.55x / 3인 2.05x / 4인 2.50x (인당 요구 화력 부담 대폭 절감)
     * 협동 토벌 보상 배율: 1인 100% / 2인 120% / 3인 135% / 4인 155% (뎅 및 주간 핵심 재료 가산)
   - 주간 토벌 정산 (7일 UTC 결정론 에포크 arr_<idx>, 주간 풀보상 상한 3회):
     * 최초 토벌 보상 (first_clear): 티어별 영구 1회 확정 대량 뎅 + 핵심 강화·고룡 재료 (주간 횟수 미차감)
     * 주간 정규 토벌 보상 (weekly_full, 주 3회): 높은 뎅 + 핵심 보스·강화 재료 × 파티 협동 배율
     * 반복 협동 토벌 보상 (repeat, 주 3회 소진 후): 반복 뎅 × 파티 협동 배율 (파티 도우미 보상 보장)
   ========================================================================== */

import { DEFENSE_CONSTANT, calcArmorMitigation } from './rules.js';
import {
  MAX_PARTY_ACTIVE_MEMBERS,
  TANK_CONTRIBUTION_FLOOR_RATIO,
  calcPartySynergy,
  formatPartySynergySummary
} from './partySynergy.js';

export const ABYSS_RIFT_MAP_ID = 'abyss_rift';
export const ABYSS_RIFT_NAME = '심연의 균열 토벌전';
export const ABYSS_RIFT_MIN_TIER = 1;
export const ABYSS_RIFT_MAX_TIER = 6;
export const ABYSS_RIFT_TOTAL_WAVES = 3;
export const ABYSS_RIFT_MIN_LEVEL = 45;
export const ABYSS_RIFT_WEEK_SEC = 7 * 86400; // 604,800s (UTC 7일 결정론 에포크)
export const ABYSS_RIFT_WEEK_MS = ABYSS_RIFT_WEEK_SEC * 1000;
export const ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP = 3;
export const ABYSS_RIFT_MIN_VALID_CLEAR_MS = 3500;

export const ABYSS_RIFT_ENTRY_SAFE_MAPS = Object.freeze(
  new Set(['whisper_isle', 'village'])
);

export const ABYSS_RIFT_PARTY_HP_MULTIPLIERS = Object.freeze({
  1: 1.0,
  2: 1.55,
  3: 2.05,
  4: 2.5
});

export const ABYSS_RIFT_PARTY_REWARD_PCT = Object.freeze({
  1: 100,
  2: 120,
  3: 135,
  4: 155
});

function freezeRewardItems(items = []) {
  return Object.freeze(
    (Array.isArray(items) ? items : []).map((it) => {
      const itemId = String(it?.itemId ?? it?.item_id ?? '').trim();
      return Object.freeze({
        itemId,
        qty: Math.max(1, Math.floor(Number(it?.qty) || 1)),
        bound: itemId === 'bound_abyss_crystal' || Boolean(it?.bound)
      });
    })
  );
}

function freezeRewardBundle(cronia, items = []) {
  return Object.freeze({
    cronia: Math.max(0, Math.floor(Number(cronia) || 0)),
    items: freezeRewardItems(items)
  });
}

function freezePattern(pat) {
  return Object.freeze({ ...pat });
}

function freezeMobSpec(spec) {
  return Object.freeze({
    ...spec,
    count: Math.max(1, Math.floor(Number(spec.count) || 1)),
    tags: Object.freeze([...(spec.tags || ['demon'])]),
    patterns: Array.isArray(spec.patterns)
      ? Object.freeze(spec.patterns.map(freezePattern))
      : Object.freeze([])
  });
}

/**
 * 1~6티어 결정론적 카탈로그 (보상 수치는 SQL api_abyss_rift_complete 와 1:1 정수 일치)
 */
export const ABYSS_RIFT_TIERS = Object.freeze([
  // ---------------- 1티어 (Lv.45+, 권장 전투력 5,800, 제한 150초) ----------------
  Object.freeze({
    tier: 1,
    code: 'rift_t1',
    badge: '1티어',
    color: '#60a5fa',
    title: '균열 전초 — 파열된 경계',
    subtitle: '속삭임 섬 외곽 심연 단층에서 분출하는 1차 마기 파동',
    minLevel: 45,
    recommendedPowerScore: 5800,
    timeLimitSec: 150,
    waveTitles: Object.freeze({
      1: '웨이브 1 — 균열 선봉 쇄도',
      2: '웨이브 2 — 심연 결계 수호장',
      3: '웨이브 3 — 심연 지배자 강림'
    }),
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'bloodstone_executor',
        name: '균열 혈석 선봉병',
        count: 4,
        level: 45,
        hp: 4600,
        atk: 210,
        def: 115,
        speed: 2.55,
        attackRange: 1.7,
        attackInterval: 1.12,
        tags: ['demon']
      }),
      freezeMobSpec({
        baseMonsterId: 'crypt_pike_skeleton',
        name: '균열 중창 돌격병',
        count: 2,
        level: 46,
        hp: 4200,
        atk: 195,
        def: 110,
        speed: 2.5,
        attackRange: 1.75,
        attackInterval: 1.15,
        tags: ['undead']
      })
    ]),
    wave2: Object.freeze({
      warden: freezeMobSpec({
        baseMonsterId: 'sanctuary_sentinel',
        name: '심연 결계 수호장 벨로크',
        count: 1,
        level: 47,
        hp: 16500,
        atk: 265,
        def: 138,
        speed: 2.55,
        attackRange: 2.0,
        attackInterval: 1.08,
        tags: ['construct', 'demon'],
        size: 'large',
        isMidBoss: true,
        patterns: [
          {
            id: 'arr_t1_w2_slam',
            name: '결계 파쇄 진동',
            shape: 'circle',
            anchor: 'self',
            radius: 2.8,
            windupSec: 1.25,
            cooldownSec: 10.5,
            damageMultiplier: 1.65
          }
        ]
      }),
      adds: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'void_necromancer',
          name: '균열 공허 사제',
          count: 2,
          level: 46,
          hp: 4900,
          atk: 235,
          def: 118,
          speed: 2.45,
          attackRange: 4.5,
          attackInterval: 1.18,
          tags: ['undead']
        })
      ])
    }),
    wave3: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ossuary_warden_morga',
        name: '균열 감시자 바르곤',
        count: 1,
        level: 48,
        hp: 38000,
        atk: 295,
        def: 155,
        speed: 2.6,
        attackRange: 2.15,
        attackInterval: 1.04,
        tags: ['demon', 'construct'],
        size: 'large',
        patterns: [
          {
            id: 'vargon_rift_slam',
            name: '균열 붕괴 충격파',
            shape: 'circle',
            anchor: 'self',
            radius: 3.1,
            windupSec: 1.2,
            cooldownSec: 9.5,
            damageMultiplier: 1.78
          },
          {
            id: 'vargon_abyss_ray',
            name: '감시자의 파멸 광선',
            shape: 'line',
            anchor: 'self',
            width: 2.4,
            length: 7.0,
            windupSec: 1.18,
            cooldownSec: 10.5,
            damageMultiplier: 1.82,
            fxStyle: 'flame_breath'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'abyss_iron_guard',
          name: '바르곤의 철갑 파수병',
          count: 2,
          level: 47,
          hp: 4800,
          atk: 215,
          def: 125,
          speed: 2.55,
          attackRange: 1.8,
          attackInterval: 1.12,
          tags: ['construct']
        })
      ])
    }),
    firstClearReward: freezeRewardBundle(120000, [
      { itemId: 'bound_abyss_crystal', qty: 6, bound: true },
      { itemId: 'blessed_scroll', qty: 2 },
      { itemId: 'star_iron', qty: 4 }
    ]),
    weeklyFullReward: freezeRewardBundle(55000, [
      { itemId: 'bound_abyss_crystal', qty: 3, bound: true },
      { itemId: 'star_iron', qty: 3 },
      { itemId: 'abyssal_bone_shard', qty: 2 }
    ]),
    repeatCronia: 9000
  }),

  // ---------------- 2티어 (Lv.52+, 권장 전투력 7,600, 제한 165초) ----------------
  Object.freeze({
    tier: 2,
    code: 'rift_t2',
    badge: '2티어',
    color: '#c084fc',
    title: '심연 회랑 — 혈석의 소용돌이',
    subtitle: '붉은 혈석 단층이 공명하며 심연 마수 군단이 집결하는 회랑',
    minLevel: 52,
    recommendedPowerScore: 7600,
    timeLimitSec: 165,
    waveTitles: Object.freeze({
      1: '웨이브 1 — 혈석 선봉 쇄도',
      2: '웨이브 2 — 혈석 결계 수호장',
      3: '웨이브 3 — 혈석 파멸주 강림'
    }),
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '혈석 중갑 파쇄병',
        count: 4,
        level: 52,
        hp: 6200,
        atk: 340,
        def: 168,
        speed: 2.6,
        attackRange: 1.8,
        attackInterval: 1.08,
        tags: ['construct', 'demon']
      }),
      freezeMobSpec({
        baseMonsterId: 'void_necromancer',
        name: '혈석 암흑 주술사',
        count: 2,
        level: 52,
        hp: 5600,
        atk: 365,
        def: 152,
        speed: 2.52,
        attackRange: 4.6,
        attackInterval: 1.12,
        tags: ['undead']
      })
    ]),
    wave2: Object.freeze({
      warden: freezeMobSpec({
        baseMonsterId: 'sanctuary_sentinel',
        name: '혈석 결계 수호장 다르칸',
        count: 1,
        level: 53,
        hp: 23000,
        atk: 430,
        def: 188,
        speed: 2.62,
        attackRange: 2.05,
        attackInterval: 1.04,
        tags: ['demon', 'construct'],
        size: 'large',
        isMidBoss: true,
        patterns: [
          {
            id: 'arr_t2_w2_charge',
            name: '혈석 단층 돌격파',
            shape: 'line',
            anchor: 'self',
            width: 2.5,
            length: 7.0,
            windupSec: 1.18,
            cooldownSec: 9.8,
            damageMultiplier: 1.75
          }
        ]
      }),
      adds: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_arc_priest',
          name: '혈석 결계 사제',
          count: 2,
          level: 53,
          hp: 6000,
          atk: 390,
          def: 165,
          speed: 2.55,
          attackRange: 4.6,
          attackInterval: 1.1,
          tags: ['demon']
        })
      ])
    }),
    wave3: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '혈석 파멸주 카르낙',
        count: 1,
        level: 54,
        hp: 54000,
        atk: 485,
        def: 210,
        speed: 2.68,
        attackRange: 2.2,
        attackInterval: 1.0,
        tags: ['demon'],
        size: 'large',
        patterns: [
          {
            id: 'karnak_blood_cleave',
            name: '혈석 단죄 반월참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.0,
            angleDeg: 108,
            windupSec: 1.15,
            cooldownSec: 8.8,
            damageMultiplier: 1.86
          },
          {
            id: 'karnak_vortex_seals',
            name: '혈석 2중 소용돌이 낙인',
            shape: 'circle',
            anchor: 'target',
            radius: 2.4,
            multiCount: 2,
            multiSpreadRadius: 3.1,
            windupSec: 1.18,
            cooldownSec: 9.6,
            damageMultiplier: 1.88,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'karnak_crimson_lance',
            name: '선혈의 관통 파멸포',
            shape: 'line',
            anchor: 'self',
            width: 2.6,
            length: 7.4,
            windupSec: 1.15,
            cooldownSec: 10.5,
            damageMultiplier: 1.85,
            fxStyle: 'flame_breath'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'bloodstone_executor',
          name: '카르낙의 처형 호위병',
          count: 2,
          level: 53,
          hp: 6200,
          atk: 360,
          def: 172,
          speed: 2.62,
          attackRange: 1.8,
          attackInterval: 1.08,
          tags: ['demon']
        })
      ])
    }),
    firstClearReward: freezeRewardBundle(200000, [
      { itemId: 'bound_abyss_crystal', qty: 10, bound: true },
      { itemId: 'blessed_scroll', qty: 3 },
      { itemId: 'abyssal_bone_shard', qty: 5 },
      { itemId: 'arcane_leap_scroll', qty: 1 }
    ]),
    weeklyFullReward: freezeRewardBundle(85000, [
      { itemId: 'bound_abyss_crystal', qty: 5, bound: true },
      { itemId: 'abyssal_bone_shard', qty: 4 },
      { itemId: 'star_iron', qty: 4 }
    ]),
    repeatCronia: 14000
  }),

  // ---------------- 3티어 (Lv.57+, 권장 전투력 9,600, 제한 180초) ----------------
  Object.freeze({
    tier: 3,
    code: 'rift_t3',
    badge: '3티어',
    color: '#f97316',
    title: '잿빛 파멸핵 — 용암 단층',
    subtitle: '검은 비늘과 업화가 뒤엉킨 심층 용암 균열의 중심부',
    minLevel: 57,
    recommendedPowerScore: 12800,
    timeLimitSec: 180,
    waveTitles: Object.freeze({
      1: '웨이브 1 — 용암 선봉 쇄도',
      2: '웨이브 2 — 단층 결계 수호장',
      3: '웨이브 3 — 잿빛 균열 폭군 강림'
    }),
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ossified_lancer',
        name: '단층 골각 창기병',
        count: 3,
        level: 57,
        hp: 7400,
        atk: 560,
        def: 235,
        speed: 2.7,
        attackRange: 1.85,
        attackInterval: 1.04,
        tags: ['undead', 'beast']
      }),
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '단층 업화 비수',
        count: 3,
        level: 57,
        hp: 6900,
        atk: 590,
        def: 220,
        speed: 2.75,
        attackRange: 4.5,
        attackInterval: 1.05,
        tags: ['fire', 'beast']
      })
    ]),
    wave2: Object.freeze({
      warden: freezeMobSpec({
        baseMonsterId: 'crag_horn_crusher',
        name: '용암 수호장 그라가론',
        count: 1,
        level: 58,
        hp: 31000,
        atk: 720,
        def: 265,
        speed: 2.72,
        attackRange: 2.1,
        attackInterval: 0.98,
        tags: ['fire', 'beast'],
        size: 'large',
        isMidBoss: true,
        patterns: [
          {
            id: 'arr_t3_w2_eruption',
            name: '용암 단층 2중 분화',
            shape: 'circle',
            anchor: 'target',
            radius: 2.4,
            multiCount: 2,
            multiSpreadRadius: 3.1,
            windupSec: 1.15,
            cooldownSec: 9.2,
            damageMultiplier: 1.86,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      adds: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'canyon_storm_sorcerer',
          name: '단층 흑뢰 사제',
          count: 2,
          level: 57,
          hp: 7100,
          atk: 620,
          def: 230,
          speed: 2.65,
          attackRange: 4.6,
          attackInterval: 1.05,
          tags: ['humanoid']
        })
      ])
    }),
    wave3: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'black_scale_overlord',
        name: '잿빛 균열 폭군 모르드라크',
        count: 1,
        level: 58,
        hp: 76000,
        atk: 860,
        def: 295,
        speed: 2.78,
        attackRange: 2.3,
        attackInterval: 0.95,
        tags: ['fire', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'mordrak_inferno_breath',
            name: '폭군의 직선 용암 브레스',
            shape: 'line',
            anchor: 'self',
            width: 2.8,
            length: 7.8,
            windupSec: 1.12,
            cooldownSec: 8.6,
            damageMultiplier: 1.95,
            fxStyle: 'flame_breath'
          },
          {
            id: 'mordrak_triple_craters',
            name: '3중 파멸핵 화산 폭발',
            shape: 'circle',
            anchor: 'target',
            radius: 2.45,
            multiCount: 3,
            multiSpreadRadius: 3.3,
            windupSec: 1.15,
            cooldownSec: 9.4,
            damageMultiplier: 1.92,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'mordrak_basalt_quake',
            name: '현무암 대단층 분쇄진',
            shape: 'circle',
            anchor: 'self',
            radius: 3.3,
            windupSec: 1.1,
            cooldownSec: 10.2,
            damageMultiplier: 1.9
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'canyon_ossified_lancer',
          name: '모르드라크의 흑린 친위병',
          count: 2,
          level: 58,
          hp: 7600,
          atk: 610,
          def: 245,
          speed: 2.72,
          attackRange: 1.9,
          attackInterval: 1.02,
          tags: ['beast', 'fire']
        })
      ])
    }),
    firstClearReward: freezeRewardBundle(320000, [
      { itemId: 'bound_abyss_crystal', qty: 15, bound: true },
      { itemId: 'arcane_leap_scroll', qty: 2 },
      { itemId: 'black_wyrm_scale', qty: 6 },
      { itemId: 'blessed_scroll', qty: 3 }
    ]),
    weeklyFullReward: freezeRewardBundle(125000, [
      { itemId: 'bound_abyss_crystal', qty: 7, bound: true },
      { itemId: 'black_wyrm_scale', qty: 3 },
      { itemId: 'abyssal_bone_shard', qty: 5 }
    ]),
    repeatCronia: 20000
  }),

  // ---------------- 4티어 (Lv.60, 권장 전투력 12,000, 제한 195초) ----------------
  Object.freeze({
    tier: 4,
    code: 'rift_t4',
    badge: '4티어',
    color: '#fbbf24',
    title: '공허 대균열 — 심연의 심장',
    subtitle: '고대 유물 각인·장비 각성·4인 협동 시너지를 시험하는 최심부 대균열',
    minLevel: 60,
    recommendedPowerScore: 15800,
    timeLimitSec: 195,
    waveTitles: Object.freeze({
      1: '웨이브 1 — 대균열 선봉 쇄도',
      2: '웨이브 2 — 대균열 결계 수호장',
      3: '웨이브 3 — 공허의 대균열주 강림'
    }),
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'crag_horn_crusher',
        name: '공허 파쇄 거수',
        count: 3,
        level: 60,
        hp: 9200,
        atk: 840,
        def: 310,
        speed: 2.82,
        attackRange: 1.9,
        attackInterval: 0.98,
        tags: ['demon', 'beast']
      }),
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '심연 업화 비수',
        count: 3,
        level: 60,
        hp: 8500,
        atk: 880,
        def: 290,
        speed: 2.88,
        attackRange: 4.6,
        attackInterval: 0.98,
        tags: ['fire', 'demon']
      })
    ]),
    wave2: Object.freeze({
      warden: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '대균열 수호장 벨라스트',
        count: 1,
        level: 60,
        hp: 42000,
        atk: 1080,
        def: 355,
        speed: 2.88,
        attackRange: 2.25,
        attackInterval: 0.94,
        tags: ['construct', 'demon'],
        size: 'large',
        isMidBoss: true,
        patterns: [
          {
            id: 'arr_t4_w2_beam',
            name: '심연 결계 파멸광',
            shape: 'line',
            anchor: 'self',
            width: 2.8,
            length: 8.0,
            windupSec: 1.08,
            cooldownSec: 8.6,
            damageMultiplier: 1.96,
            fxStyle: 'flame_breath'
          },
          {
            id: 'arr_t4_w2_seals',
            name: '3중 공허 심판진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.45,
            multiCount: 3,
            multiSpreadRadius: 3.2,
            windupSec: 1.1,
            cooldownSec: 9.6,
            damageMultiplier: 1.92,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      adds: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_arc_priest',
          name: '공허 심판 사제',
          count: 2,
          level: 60,
          hp: 8800,
          atk: 910,
          def: 305,
          speed: 2.8,
          attackRange: 4.6,
          attackInterval: 0.98,
          tags: ['demon']
        })
      ])
    }),
    wave3: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ashen_archwyrm_velkor',
        name: '공허의 대균열주 아자르콘',
        count: 1,
        level: 60,
        hp: 108000,
        atk: 1350,
        def: 395,
        speed: 2.95,
        attackRange: 2.4,
        attackInterval: 0.9,
        tags: ['fire', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'azarkon_void_breath',
            name: '아자르콘의 광폭 파멸 브레스',
            shape: 'line',
            anchor: 'self',
            width: 3.1,
            length: 8.4,
            windupSec: 1.05,
            cooldownSec: 7.8,
            damageMultiplier: 2.08,
            fxStyle: 'flame_breath'
          },
          {
            id: 'azarkon_quad_cataclysm',
            name: '4중 심연 대분화구 폭발',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 4,
            multiSpreadRadius: 3.4,
            windupSec: 1.08,
            cooldownSec: 8.8,
            damageMultiplier: 2.04,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'azarkon_abyss_shockwave',
            name: '대균열 심장 충격파',
            shape: 'cone',
            anchor: 'self',
            radius: 4.3,
            angleDeg: 116,
            windupSec: 1.02,
            cooldownSec: 8.4,
            damageMultiplier: 2.0
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_sentinel',
          name: '아자르콘의 심연 근위장',
          count: 2,
          level: 60,
          hp: 9500,
          atk: 940,
          def: 330,
          speed: 2.86,
          attackRange: 1.95,
          attackInterval: 0.96,
          tags: ['construct', 'demon']
        })
      ])
    }),
    firstClearReward: freezeRewardBundle(500000, [
      { itemId: 'archwyrm_flame_heart', qty: 2 },
      { itemId: 'arcane_leap_scroll', qty: 3 },
      { itemId: 'bound_abyss_crystal', qty: 22, bound: true },
      { itemId: 'black_wyrm_scale', qty: 8 }
    ]),
    weeklyFullReward: freezeRewardBundle(180000, [
      { itemId: 'archwyrm_flame_heart', qty: 1 },
      { itemId: 'black_wyrm_scale', qty: 4 },
      { itemId: 'bound_abyss_crystal', qty: 10, bound: true }
    ]),
    repeatCronia: 28000
  }),

  // ---------------- 5티어 (Lv.60, 권장 전투력 18,800, 제한 210초) ----------------
  Object.freeze({
    tier: 5,
    code: 'rift_t5',
    badge: '5티어',
    color: '#c084fc',
    title: '고룡 균열 핵 — 심연 화산단층',
    subtitle: '고대 유물 각인 20단계 이상 · 10슬롯 장비 각성 2개월차 영웅들을 시험하는 초심층 고룡 균열',
    minLevel: 60,
    recommendedPowerScore: 18800,
    timeLimitSec: 210,
    waveTitles: Object.freeze({
      1: '웨이브 1 — 고룡 친위 선봉 쇄도',
      2: '웨이브 2 — 화산 단층 결계 수호장',
      3: '웨이브 3 — 고룡 균열왕 강림'
    }),
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'crag_horn_crusher',
        name: '고룡 단층 거수',
        count: 3,
        level: 60,
        hp: 11800,
        atk: 1180,
        def: 395,
        speed: 2.9,
        attackRange: 1.95,
        attackInterval: 0.94,
        tags: ['demon', 'beast']
      }),
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '고룡 화염 비수',
        count: 3,
        level: 60,
        hp: 10800,
        atk: 1240,
        def: 370,
        speed: 2.95,
        attackRange: 4.6,
        attackInterval: 0.94,
        tags: ['fire', 'demon']
      })
    ]),
    wave2: Object.freeze({
      warden: freezeMobSpec({
        baseMonsterId: 'black_scale_overlord',
        name: '화산 결계장 카이르바스',
        count: 1,
        level: 60,
        hp: 56000,
        atk: 1520,
        def: 445,
        speed: 2.94,
        attackRange: 2.3,
        attackInterval: 0.9,
        tags: ['fire', 'beast'],
        size: 'large',
        isMidBoss: true,
        patterns: [
          {
            id: 'arr_t5_w2_breath',
            name: '고룡 단층 업화 브레스',
            shape: 'line',
            anchor: 'self',
            width: 3.0,
            length: 8.2,
            windupSec: 1.04,
            cooldownSec: 8.2,
            damageMultiplier: 2.02,
            fxStyle: 'flame_breath'
          },
          {
            id: 'arr_t5_w2_eruption',
            name: '3중 화산핵 폭발진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 3,
            multiSpreadRadius: 3.3,
            windupSec: 1.06,
            cooldownSec: 9.0,
            damageMultiplier: 1.98,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      adds: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'canyon_storm_sorcerer',
          name: '단층 흑뢰 대사제',
          count: 2,
          level: 60,
          hp: 11200,
          atk: 1280,
          def: 385,
          speed: 2.86,
          attackRange: 4.6,
          attackInterval: 0.95,
          tags: ['humanoid', 'demon']
        })
      ])
    }),
    wave3: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ashen_archwyrm_velkor',
        name: '고룡 균열왕 카이르곤',
        count: 1,
        level: 60,
        hp: 142000,
        atk: 1860,
        def: 485,
        speed: 3.0,
        attackRange: 2.45,
        attackInterval: 0.88,
        tags: ['fire', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'kairgon_wyrm_breath',
            name: '카이르곤의 초열 균열 브레스',
            shape: 'line',
            anchor: 'self',
            width: 3.2,
            length: 8.6,
            windupSec: 1.0,
            cooldownSec: 7.5,
            damageMultiplier: 2.12,
            fxStyle: 'flame_breath'
          },
          {
            id: 'kairgon_cataclysm',
            name: '4중 고룡핵 대분화',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 4,
            multiSpreadRadius: 3.4,
            windupSec: 1.04,
            cooldownSec: 8.4,
            damageMultiplier: 2.08,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'kairgon_tail_shockwave',
            name: '균열왕의 화산 충격파',
            shape: 'cone',
            anchor: 'self',
            radius: 4.5,
            angleDeg: 120,
            windupSec: 1.0,
            cooldownSec: 8.0,
            damageMultiplier: 2.04
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'abyss_iron_guard',
          name: '카이르곤의 흑요석 근위장',
          count: 2,
          level: 60,
          hp: 12400,
          atk: 1320,
          def: 415,
          speed: 2.9,
          attackRange: 1.95,
          attackInterval: 0.94,
          tags: ['construct', 'demon']
        })
      ])
    }),
    firstClearReward: freezeRewardBundle(700000, [
      { itemId: 'archwyrm_flame_heart', qty: 3 },
      { itemId: 'arcane_leap_scroll', qty: 4 },
      { itemId: 'bound_abyss_crystal', qty: 28, bound: true },
      { itemId: 'black_wyrm_scale', qty: 12 }
    ]),
    weeklyFullReward: freezeRewardBundle(250000, [
      { itemId: 'archwyrm_flame_heart', qty: 2 },
      { itemId: 'black_wyrm_scale', qty: 6 },
      { itemId: 'bound_abyss_crystal', qty: 14, bound: true }
    ]),
    repeatCronia: 38000
  }),

  // ---------------- 6티어 (Lv.60, 권장 전투력 22,200, 제한 225초) ----------------
  Object.freeze({
    tier: 6,
    code: 'rift_t6',
    badge: '6티어',
    color: '#f43f5e',
    title: '종언의 공허 심장 — 신화 대균열',
    subtitle: '고대 유물 40단계·10슬롯 ★50성 3개월 최종 종결 파티가 도전하는 최후의 신화 협동 레이드',
    minLevel: 60,
    recommendedPowerScore: 22200,
    timeLimitSec: 225,
    waveTitles: Object.freeze({
      1: '웨이브 1 — 종언의 심연 군단',
      2: '웨이브 2 — 공허 옥좌 수호장',
      3: '웨이브 3 — 종언의 공허황제 강림'
    }),
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '종언 철갑 처형병',
        count: 3,
        level: 60,
        hp: 14800,
        atk: 1620,
        def: 475,
        speed: 2.98,
        attackRange: 2.0,
        attackInterval: 0.9,
        tags: ['construct', 'demon']
      }),
      freezeMobSpec({
        baseMonsterId: 'sanctuary_arc_priest',
        name: '종언 공허 대주술사',
        count: 3,
        level: 60,
        hp: 13600,
        atk: 1680,
        def: 455,
        speed: 2.95,
        attackRange: 4.7,
        attackInterval: 0.92,
        tags: ['demon', 'undead']
      })
    ]),
    wave2: Object.freeze({
      warden: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '공허 옥좌 수호장 말카리온',
        count: 1,
        level: 60,
        hp: 72000,
        atk: 2050,
        def: 525,
        speed: 3.0,
        attackRange: 2.35,
        attackInterval: 0.88,
        tags: ['demon', 'undead'],
        size: 'large',
        isMidBoss: true,
        patterns: [
          {
            id: 'arr_t6_w2_beam',
            name: '옥좌의 종언 파멸광선',
            shape: 'line',
            anchor: 'self',
            width: 3.2,
            length: 8.6,
            windupSec: 1.0,
            cooldownSec: 7.8,
            damageMultiplier: 2.1,
            fxStyle: 'flame_breath'
          },
          {
            id: 'arr_t6_w2_seals',
            name: '4중 공허 심판 낙인',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 4,
            multiSpreadRadius: 3.4,
            windupSec: 1.02,
            cooldownSec: 8.6,
            damageMultiplier: 2.06,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      adds: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'canyon_ember_wing',
          name: '공허 옥좌 화염 사수',
          count: 2,
          level: 60,
          hp: 14000,
          atk: 1720,
          def: 460,
          speed: 2.95,
          attackRange: 4.7,
          attackInterval: 0.92,
          tags: ['fire', 'demon']
        })
      ])
    }),
    wave3: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ashen_archwyrm_velkor',
        name: '종언의 공허황제 아자르벨',
        count: 1,
        level: 60,
        hp: 182000,
        atk: 2480,
        def: 565,
        speed: 3.08,
        attackRange: 2.5,
        attackInterval: 0.85,
        tags: ['fire', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'azarbel_mythic_breath',
            name: '아자르벨의 종언 공허 브레스',
            shape: 'line',
            anchor: 'self',
            width: 3.4,
            length: 9.0,
            windupSec: 0.98,
            cooldownSec: 7.2,
            damageMultiplier: 2.2,
            fxStyle: 'flame_breath'
          },
          {
            id: 'azarbel_quintuple_cataclysm',
            name: '5중 신화 공허 대폭발',
            shape: 'circle',
            anchor: 'target',
            radius: 2.6,
            multiCount: 5,
            multiSpreadRadius: 3.6,
            windupSec: 1.0,
            cooldownSec: 8.2,
            damageMultiplier: 2.15,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'azarbel_throne_shockwave',
            name: '종언 황제의 차원 붕괴파',
            shape: 'cone',
            anchor: 'self',
            radius: 4.7,
            angleDeg: 124,
            windupSec: 0.96,
            cooldownSec: 7.8,
            damageMultiplier: 2.12
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_sentinel',
          name: '아자르벨의 신화 근위장',
          count: 2,
          level: 60,
          hp: 15500,
          atk: 1780,
          def: 490,
          speed: 2.96,
          attackRange: 2.0,
          attackInterval: 0.92,
          tags: ['construct', 'demon']
        })
      ])
    }),
    firstClearReward: freezeRewardBundle(1000000, [
      { itemId: 'archwyrm_flame_heart', qty: 4 },
      { itemId: 'arcane_leap_scroll', qty: 5 },
      { itemId: 'bound_abyss_crystal', qty: 36, bound: true },
      { itemId: 'black_wyrm_scale', qty: 16 }
    ]),
    weeklyFullReward: freezeRewardBundle(340000, [
      { itemId: 'archwyrm_flame_heart', qty: 3 },
      { itemId: 'black_wyrm_scale', qty: 8 },
      { itemId: 'bound_abyss_crystal', qty: 18, bound: true }
    ]),
    repeatCronia: 52000
  })
]);

export const ABYSS_RIFT_TIERS_BY_NUMBER = Object.freeze(
  Object.fromEntries(ABYSS_RIFT_TIERS.map((t) => [t.tier, t]))
);

export function getAbyssRiftTierSpec(tier) {
  const n = Math.floor(Number(tier) || 0);
  if (n < ABYSS_RIFT_MIN_TIER || n > ABYSS_RIFT_MAX_TIER) return null;
  return ABYSS_RIFT_TIERS_BY_NUMBER[n] || null;
}

/**
 * 7일 UTC 결정론적 주간 에포크 산출 (SQL floor(extract(epoch from now()) / 604800) 과 1:1 일치)
 */
export function resolveAbyssRiftWeekClock(nowMs = Date.now()) {
  const safeMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const weekIndex = Math.max(0, Math.floor(safeMs / ABYSS_RIFT_WEEK_MS));
  const epochId = `arr_${weekIndex}`;
  const nextResetAtMs = (weekIndex + 1) * ABYSS_RIFT_WEEK_MS;
  const remainingSec = Math.max(0, Math.ceil((nextResetAtMs - safeMs) / 1000));
  return {
    weekIndex,
    epochId,
    nextResetAtMs,
    remainingSec
  };
}

/**
 * 1~4인 파티 협동 체력 스케일링·보상 배율·이종 직업 시너지·철갑기사 전방 탱커 기여도 하한 통합 산출
 */
export function resolveAbyssRiftPartyScaling(partyCount = 1, activeClassIds = []) {
  const rawCount = Math.floor(Number(partyCount) || 1);
  const clampedCount = Math.max(1, Math.min(MAX_PARTY_ACTIVE_MEMBERS, rawCount));
  const enemyHpMultiplier = ABYSS_RIFT_PARTY_HP_MULTIPLIERS[clampedCount] || 1.0;
  const rewardBonusPct = ABYSS_RIFT_PARTY_REWARD_PCT[clampedCount] || 100;
  const rewardMultiplier = rewardBonusPct / 100;
  const perMemberEffectiveHpLoad = Math.round((enemyHpMultiplier / clampedCount) * 100) / 100;

  const classList = Array.isArray(activeClassIds) ? activeClassIds : [];
  const synergy = calcPartySynergy(classList);
  const synergySummary = formatPartySynergySummary(synergy);
  const tankFloorRatio =
    clampedCount >= 2
      ? Math.round(Math.min(TANK_CONTRIBUTION_FLOOR_RATIO, 1 / clampedCount) * 10000) / 10000
      : 1;

  return Object.freeze({
    partyCount: clampedCount,
    isPartyCoop: clampedCount >= 2,
    enemyHpMultiplier,
    perMemberEffectiveHpLoad,
    rewardBonusPct,
    rewardMultiplier,
    tankFloorRatio,
    synergy,
    synergyLine: synergySummary.line
  });
}

/**
 * 파티 소속 시 동일 파티원끼리만 공유하는 격리 Realtime 맵 토픽 키 생성 (솔로 및 GM은 로컬 격리)
 */
export function resolveAbyssRiftInstanceTopic(partyId = null, isGm = false) {
  if (isGm) return ABYSS_RIFT_MAP_ID;
  const cleanHex = String(partyId ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 12);
  if (!cleanHex) return ABYSS_RIFT_MAP_ID;
  return `${ABYSS_RIFT_MAP_ID}_p_${cleanHex}`;
}

/**
 * DB / 로컬 캐릭터의 abyss_rift JSONB 정규화 (SQL public.sanitize_abyss_rift_progress 와 1:1 일치)
 */
export function sanitizeAbyssRiftProgress(raw, nowMs = null) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawHighest = Math.floor(Number(src.highest_tier ?? src.highestTier ?? 0) || 0);
  let highestTier = Math.max(0, Math.min(ABYSS_RIFT_MAX_TIER, rawHighest));

  const claimedSet = new Set();
  const rawClaimed = Array.isArray(src.claimed_tiers)
    ? src.claimed_tiers
    : Array.isArray(src.claimedTiers)
      ? src.claimedTiers
      : [];
  for (const elem of rawClaimed) {
    const t = Math.floor(Number(elem) || 0);
    if (t >= ABYSS_RIFT_MIN_TIER && t <= ABYSS_RIFT_MAX_TIER) {
      claimedSet.add(t);
      if (t > highestTier) highestTier = t;
    }
  }

  const bestClearMs = {};
  const rawTimes =
    src.best_clear_ms && typeof src.best_clear_ms === 'object' && !Array.isArray(src.best_clear_ms)
      ? src.best_clear_ms
      : src.bestClearMs && typeof src.bestClearMs === 'object' && !Array.isArray(src.bestClearMs)
        ? src.bestClearMs
        : {};
  for (const [k, v] of Object.entries(rawTimes)) {
    const t = Math.floor(Number(k) || 0);
    const ms = Math.floor(Number(v) || 0);
    if (
      t >= ABYSS_RIFT_MIN_TIER &&
      t <= highestTier &&
      ms >= ABYSS_RIFT_MIN_VALID_CLEAR_MS &&
      ms <= 600000
    ) {
      bestClearMs[String(t)] = ms;
    }
  }

  const rawBestHighest = Math.floor(Number(src.best_highest_ms ?? src.bestHighestMs ?? 0) || 0);
  const bestHighestMs =
    highestTier > 0
      ? Number(
          bestClearMs[String(highestTier)] ||
            (rawBestHighest >= ABYSS_RIFT_MIN_VALID_CLEAR_MS ? rawBestHighest : 0)
        ) || null
      : null;

  const epochRaw = String(src.weekly_epoch ?? src.weeklyEpoch ?? '').trim();
  let weeklyEpoch = /^arr_\d+$/.test(epochRaw) ? epochRaw : null;
  let weeklyClears = Math.max(
    0,
    Math.min(99, Math.floor(Number(src.weekly_clears ?? src.weeklyClears ?? 0) || 0))
  );

  if (nowMs !== null && nowMs !== undefined && Number.isFinite(Number(nowMs))) {
    const clock = resolveAbyssRiftWeekClock(Number(nowMs));
    if (weeklyEpoch !== clock.epochId) {
      weeklyEpoch = clock.epochId;
      weeklyClears = 0;
    }
  }

  const totalClears = Math.max(
    claimedSet.size,
    Math.min(999999, Math.floor(Number(src.total_clears ?? src.totalClears ?? 0) || 0))
  );

  return {
    highestTier,
    claimedTiers: Array.from(claimedSet).sort((a, b) => a - b),
    bestClearMs,
    bestHighestMs,
    weeklyEpoch,
    weeklyClears,
    weeklyRemainingFullRewards: Math.max(0, ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP - weeklyClears),
    totalClears
  };
}

export function isAbyssRiftTierUnlocked(tier, highestClearedTier = 0) {
  const t = Math.floor(Number(tier) || 0);
  if (t < ABYSS_RIFT_MIN_TIER || t > ABYSS_RIFT_MAX_TIER) return false;
  const highest = Math.max(0, Math.floor(Number(highestClearedTier) || 0));
  return t <= highest + 1;
}

export function isAbyssRiftSafeEntryMap(mapId, mapsById = null) {
  const clean = String(mapId || '').trim();
  if (!clean || clean === ABYSS_RIFT_MAP_ID || clean === 'proof_tower') return false;
  if (ABYSS_RIFT_ENTRY_SAFE_MAPS.has(clean)) return true;
  const mapObj = mapsById && typeof mapsById === 'object' ? mapsById[clean] : null;
  return Boolean(
    mapObj &&
      (mapObj.isSafeZone || mapObj.safe) &&
      !mapObj.isAbyssRift &&
      !mapObj.isProofTower
  );
}

/**
 * 심연의 균열 토벌전 입장 가능 여부 사전 검증
 */
export function evaluateAbyssRiftEntry({
  tier,
  player,
  actorState = null,
  mapsById = null,
  activeRun = null,
  activeProofTowerRun = null
} = {}) {
  const spec = getAbyssRiftTierSpec(tier);
  if (!spec) {
    return {
      ok: false,
      code: 'INVALID_TIER',
      msg: '유효하지 않은 심연의 균열 티어(1~4티어)입니다.'
    };
  }
  if (!player) {
    return { ok: false, code: 'NO_PLAYER', msg: '캐릭터 정보를 불러오지 못했습니다.' };
  }
  if (activeRun && activeRun.active) {
    return {
      ok: false,
      code: 'ALREADY_IN_RIFT',
      msg: '이미 심연의 균열 토벌전을 진행 중입니다.'
    };
  }
  if (activeProofTowerRun && activeProofTowerRun.active) {
    return {
      ok: false,
      code: 'IN_PROOF_TOWER',
      msg: '증명의 탑 진행 중에는 심연의 균열에 입장할 수 없습니다.'
    };
  }
  if (!(Number(player.hp) > 0)) {
    return {
      ok: false,
      code: 'PLAYER_DEAD',
      msg: '체력을 회복한 뒤 심연의 균열에 출정할 수 있습니다.'
    };
  }
  const lv = Math.max(1, Math.floor(Number(player.level) || 1));
  if (lv < spec.minLevel) {
    return {
      ok: false,
      code: 'LEVEL_TOO_LOW',
      msg: `심연의 균열 ${spec.tier}티어는 Lv.${spec.minLevel} 이상 영웅부터 출정할 수 있습니다. (현재 Lv.${lv})`
    };
  }
  const shackleRem = Number(actorState?.sanctuaryShackleTimer || 0);
  if (shackleRem > 0) {
    return {
      ok: false,
      code: 'SANCTUARY_SHACKLED',
      msg: `성소 속박 제재 중(${Math.ceil(shackleRem)}초 남음)에는 심연의 균열에 출정할 수 없습니다.`
    };
  }
  if (!isAbyssRiftSafeEntryMap(player.mapId, mapsById)) {
    return {
      ok: false,
      code: 'NOT_IN_SAFE_TOWN',
      msg: '[속삭임 섬] 안전지대에서만 심연의 균열 토벌전에 출정할 수 있습니다.'
    };
  }
  const prog = sanitizeAbyssRiftProgress(player.abyssRift ?? player.abyss_rift);
  if (!isAbyssRiftTierUnlocked(spec.tier, prog.highestTier)) {
    return {
      ok: false,
      code: 'TIER_LOCKED',
      msg: `이전 ${spec.tier - 1}티어 균열을 먼저 토벌해야 ${spec.tier}티어에 출정할 수 있습니다.`
    };
  }
  return {
    ok: true,
    code: 'READY',
    tierSpec: spec,
    progress: prog
  };
}

/**
 * 파티 협동 배율 적용 정수 수량 계산 (SQL ((base_qty * bonus_pct + 50) / 100) 과 1:1 정수 일치)
 */
export function scaleAbyssRiftItemQty(baseQty, bonusPct = 100) {
  const q = Math.max(1, Math.floor(Number(baseQty) || 1));
  const pct = Math.max(100, Math.floor(Number(bonusPct) || 100));
  return Math.max(1, Math.floor((q * pct + 50) / 100));
}

/**
 * 클리어 보상 결정론적 산출 (최초 토벌 -> 주간 3회 풀보상 -> 반복 협동 토벌, SQL api_abyss_rift_complete 1:1 일치)
 */
export function computeAbyssRiftClearReward({
  tier,
  progress = null,
  partyCount = 1,
  nowMs = Date.now(),
  isGm = false
} = {}) {
  const spec = getAbyssRiftTierSpec(tier);
  if (!spec) return null;

  const weekClock = resolveAbyssRiftWeekClock(nowMs);
  const cleanProg = sanitizeAbyssRiftProgress(progress, nowMs);
  const effectivePartyCount = isGm ? 1 : partyCount;
  const scaling = resolveAbyssRiftPartyScaling(effectivePartyCount);
  const bonusPct = scaling.rewardBonusPct;

  const isFirstClear = !cleanProg.claimedTiers.includes(spec.tier);
  const weeklyClearsBefore = cleanProg.weeklyClears;

  let rewardType = 'repeat';
  let rewardCur = 0;
  let rewardItems = [];
  let weeklyClearsAfter = weeklyClearsBefore;

  if (isFirstClear) {
    rewardType = 'first_clear';
    rewardCur = spec.firstClearReward.cronia;
    rewardItems = spec.firstClearReward.items.map((it) => ({
      itemId: it.itemId,
      item_id: it.itemId,
      qty: it.qty,
      bound: Boolean(isGm || it.bound || it.itemId === 'bound_abyss_crystal')
    }));
  } else if (weeklyClearsBefore < ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP) {
    rewardType = 'weekly_full';
    rewardCur = Math.floor((spec.weeklyFullReward.cronia * bonusPct) / 100);
    rewardItems = spec.weeklyFullReward.items.map((it) => ({
      itemId: it.itemId,
      item_id: it.itemId,
      qty: scaleAbyssRiftItemQty(it.qty, bonusPct),
      bound: Boolean(isGm || it.bound || it.itemId === 'bound_abyss_crystal')
    }));
    weeklyClearsAfter = weeklyClearsBefore + 1;
  } else {
    rewardType = 'repeat';
    rewardCur = Math.floor((spec.repeatCronia * bonusPct) / 100);
    rewardItems = [];
  }

  return {
    tier: spec.tier,
    rewardType,
    firstClear: isFirstClear,
    weeklyFullUsed: rewardType === 'weekly_full',
    partyCount: scaling.partyCount,
    rewardBonusPct: bonusPct,
    rewardCur,
    rewardItems,
    weeklyEpoch: weekClock.epochId,
    weeklyClearsBefore,
    weeklyClearsAfter,
    weeklyRemainingAfter: Math.max(0, ABYSS_RIFT_WEEKLY_FULL_REWARD_CAP - weeklyClearsAfter)
  };
}

/**
 * 웨이브(1~3)별 스폰 엔티티 명세 및 파티 인원 체력 스케일링 적용 빌더
 */
export function buildAbyssRiftWaveEntitiesSpec({
  tier,
  wave = 1,
  partyCount = 1
} = {}) {
  const spec = typeof tier === 'object' && tier ? tier : getAbyssRiftTierSpec(tier);
  if (!spec) return [];
  const cleanWave = Math.max(1, Math.min(ABYSS_RIFT_TOTAL_WAVES, Math.floor(Number(wave) || 1)));
  const scaling = resolveAbyssRiftPartyScaling(partyCount);
  const hpMult = scaling.enemyHpMultiplier;

  const entities = [];
  const centerX = 17.0;
  const centerY = 14.8;

  if (cleanWave === 1) {
    const angles = [0, Math.PI * 0.33, Math.PI * 0.67, Math.PI, Math.PI * 1.33, Math.PI * 1.67];
    let slotCursor = 1;
    let idx = 0;
    for (const grp of spec.wave1) {
      for (let i = 0; i < grp.count; i += 1) {
        const ang = angles[idx % angles.length];
        const rad = 3.0 + (idx % 2) * 1.0;
        const scaledHp = Math.max(1, Math.round(grp.hp * hpMult));
        entities.push({
          ...grp,
          hp: scaledHp,
          maxHp: scaledHp,
          x: Number((centerX + Math.cos(ang) * rad).toFixed(2)),
          y: Number((centerY + Math.sin(ang) * rad).toFixed(2)),
          uid: `arr_t${spec.tier}_w1_${slotCursor}`,
          slotId: slotCursor,
          isBoss: false,
          isMidBoss: false
        });
        slotCursor += 1;
        idx += 1;
      }
    }
    return entities;
  }

  if (cleanWave === 2) {
    const warden = spec.wave2.warden;
    const wardenHp = Math.max(1, Math.round(warden.hp * hpMult));
    entities.push({
      ...warden,
      hp: wardenHp,
      maxHp: wardenHp,
      x: centerX,
      y: centerY - 0.6,
      uid: `arr_t${spec.tier}_w2_warden`,
      slotId: 500 + spec.tier,
      isBoss: true,
      isMidBoss: true
    });

    let addSlot = 21;
    let addIdx = 0;
    for (const grp of spec.wave2.adds) {
      for (let i = 0; i < grp.count; i += 1) {
        const side = addIdx % 2 === 0 ? -1 : 1;
        const scaledHp = Math.max(1, Math.round(grp.hp * hpMult));
        entities.push({
          ...grp,
          hp: scaledHp,
          maxHp: scaledHp,
          x: Number((centerX + side * (3.0 + Math.floor(addIdx / 2) * 1.2)).toFixed(2)),
          y: Number((centerY + 0.8).toFixed(2)),
          uid: `arr_t${spec.tier}_w2_add_${addSlot}`,
          slotId: addSlot,
          isBoss: false,
          isMidBoss: false
        });
        addSlot += 1;
        addIdx += 1;
      }
    }
    return entities;
  }

  const boss = spec.wave3.boss;
  const bossHp = Math.max(1, Math.round(boss.hp * hpMult));
  entities.push({
    ...boss,
    hp: bossHp,
    maxHp: bossHp,
    x: centerX,
    y: centerY - 1.0,
    uid: `arr_t${spec.tier}_w3_boss`,
    slotId: 950 + spec.tier,
    isBoss: true,
    isRaidBoss: true,
    isMidBoss: false
  });

  let escSlot = 41;
  let escIdx = 0;
  for (const grp of spec.wave3.escorts) {
    for (let i = 0; i < grp.count; i += 1) {
      const side = escIdx % 2 === 0 ? -1 : 1;
      const scaledHp = Math.max(1, Math.round(grp.hp * hpMult));
      entities.push({
        ...grp,
        hp: scaledHp,
        maxHp: scaledHp,
        x: Number((centerX + side * (3.2 + Math.floor(escIdx / 2) * 1.2)).toFixed(2)),
        y: Number((centerY + 0.6).toFixed(2)),
        uid: `arr_t${spec.tier}_w3_esc_${escSlot}`,
        slotId: escSlot,
        isBoss: false,
        isMidBoss: false
      });
      escSlot += 1;
      escIdx += 1;
    }
  }
  return entities;
}

/**
 * 선택한 균열 티어 및 파티 인원 대비 실전 토벌 예상 진단
 */
export function evaluateAbyssRiftReadiness(
  tierOrSpec,
  derivedStats = null,
  player = null,
  { partyCount = 1, activeClassIds = [] } = {}
) {
  const spec =
    typeof tierOrSpec === 'object' && tierOrSpec
      ? tierOrSpec
      : getAbyssRiftTierSpec(tierOrSpec);
  if (!spec) return null;

  const scaling = resolveAbyssRiftPartyScaling(partyCount, activeClassIds);
  const atk = Math.max(1, Number(derivedStats?.atk ?? player?.atk ?? 60));
  const def = Math.max(0, Number(derivedStats?.def ?? player?.def ?? 25));
  const maxHp = Math.max(150, Number(derivedStats?.maxHp ?? player?.maxHp ?? 600));
  const attacksPerSec = Math.max(0.8, Number(derivedStats?.attacksPerSec || 1.9));
  const crit = Math.max(0, Math.min(0.85, Number(derivedStats?.crit ?? 0.16) + (scaling.synergy.critChanceBonus || 0)));
  const critDmgBonus = Math.max(0, Number(derivedStats?.critDamageBonus ?? 0));
  const doubleHit = Math.max(0, Math.min(0.65, Number(derivedStats?.doubleHitChance ?? 0)));
  const swingMult = Math.max(0.75, Number(derivedStats?.swingPowerMult ?? 1.0));
  const lifeOnHit = Math.max(0, Number(derivedStats?.lifeOnHit ?? 0));
  const potionHealBonus = Math.max(0, Number(derivedStats?.talentModifiers?.potionHealBonus ?? 0));

  const synergyAtkMult = scaling.synergy.atkMult || 1;
  const synergySpdMult = 1 + (scaling.synergy.atkSpeedBonus || 0);
  const critFactor = 1 + crit * (0.6 + critDmgBonus);
  const doubleFactor = 1 + doubleHit * 0.75;
  const singleOffensePerSec =
    atk * synergyAtkMult * swingMult * (attacksPerSec * synergySpdMult) * critFactor * doubleFactor * 1.26;
  const teamOffensePerSec = singleOffensePerSec * scaling.partyCount;

  let totalScaledHp = 0;
  let weightedClearSec = 10.0; // 3웨이브 전환·장판 회피 기동 오버헤드

  const bossDamageBonus = Math.max(0, Math.min(0.5, Number(derivedStats?.bossDamageBonus || 0)));
  const bossDamageReduction = Math.max(0, Math.min(0.5, Number(derivedStats?.bossDamageReduction || 0)));

  for (const w of [1, 2, 3]) {
    const waveMobs = buildAbyssRiftWaveEntitiesSpec({
      tier: spec,
      wave: w,
      partyCount: scaling.partyCount
    });
    for (const m of waveMobs) {
      totalScaledHp += m.hp;
      const mit = calcArmorMitigation(m.def, DEFENSE_CONSTANT);
      const vsMobMult = m.isBoss ? 1 + bossDamageBonus : 1;
      const teamDps = Math.max(1, teamOffensePerSec * vsMobMult * mit);
      weightedClearSec += m.hp / teamDps;
    }
  }

  const estimatedClearSec = Math.round(weightedClearSec * 10) / 10;
  const boss = spec.wave3.boss;
  const playerMit = calcArmorMitigation(def, DEFENSE_CONSTANT) * (scaling.synergy.damageTakenMult || 1);
  const bossSingleTelegraphDmg = Math.round(
    boss.atk *
      playerMit *
      2.0 *
      (1 - Math.min(0.35, Number(derivedStats?.bossTelegraphReduction || 0))) *
      (1 - bossDamageReduction)
  );
  const bossIncomingDps = Math.round(
    (boss.atk / Math.max(0.5, boss.attackInterval || 1.0)) * playerMit * 0.9 * (1 - bossDamageReduction)
  );
  const maxPotionHps = Math.round((180 * (1 + potionHealBonus)) / 0.55 + lifeOnHit * attacksPerSec);

  const timeRatio = estimatedClearSec / spec.timeLimitSec;
  const sustainRatio = bossIncomingDps / Math.max(1, maxPotionHps);

  let grade = 'safe';
  let label = scaling.isPartyCoop ? `${scaling.partyCount}인 협동 안정 토벌` : '솔로 안정 토벌';
  let summary = `예상 약 ${Math.ceil(estimatedClearSec)}초 / 제한 ${spec.timeLimitSec}초 · 협동 보상 ${scaling.rewardBonusPct}%`;

  if (timeRatio > 1.2 || sustainRatio > 1.25 || bossSingleTelegraphDmg >= maxHp * 0.92) {
    grade = 'impossible';
    label = '위험 — 파티원 소집 또는 스펙 강화 권장';
    summary = `예상 ${Math.ceil(estimatedClearSec)}초 (제한 ${spec.timeLimitSec}초) · 2~4인 파티 결성 시 인당 요구 화력이 대폭 완화됩니다.`;
  } else if (timeRatio > 0.92 || sustainRatio > 0.92) {
    grade = 'extreme';
    label = '극한 격전 — 도핑·예고 장판 수동 회피 필수';
    summary = `예상 ${Math.ceil(estimatedClearSec)}초 / ${spec.timeLimitSec}초 · 예고 장판(-${bossSingleTelegraphDmg} HP) 회피 집중`;
  } else if (timeRatio > 0.68 || sustainRatio > 0.65) {
    grade = 'challenge';
    label = '적정 토벌 — 협동 집중 권장';
    summary = `예상 ${Math.ceil(estimatedClearSec)}초 / ${spec.timeLimitSec}초 · 보스 장판(-${bossSingleTelegraphDmg} HP) 주의`;
  }

  return {
    tier: spec.tier,
    partyCount: scaling.partyCount,
    rewardBonusPct: scaling.rewardBonusPct,
    grade,
    label,
    summary,
    totalScaledHp,
    estimatedClearSec,
    timeLimitSec: spec.timeLimitSec,
    bossSingleTelegraphDmg,
    bossIncomingDps,
    maxPotionHps
  };
}

export function formatAbyssRiftDuration(ms) {
  const n = Math.floor(Number(ms) || 0);
  if (n <= 0) return '-';
  return `${(n / 1000).toFixed(2)}초`;
}

/**
 * 심연의 균열 토벌전 전용 34×34 다크 판타지 현무암·화산 균열 아레나 맵 정의 (비열거형 가상 맵용)
 */
export function createAbyssRiftMapDefinition() {
  return {
    id: ABYSS_RIFT_MAP_ID,
    name: ABYSS_RIFT_NAME,
    type: 'dungeon',
    tileset: 'volcanic_lair',
    width: 34,
    height: 34,
    safe: false,
    warZone: false,
    hasBoss: false,
    isAbyssRift: true,
    monsterSyncMode: 'local',
    recommendedLevel: 'Lv.45~60 (1~4티어 협동 레이드)',
    spawnX: 17.0,
    spawnY: 25.5,
    plazaBounds: {
      minX: 6,
      maxX: 28,
      minY: 6,
      maxY: 28
    },
    altar: {
      x: 17.0,
      y: 14.8,
      radius: 3.6,
      name: '심연의 대균열 핵'
    },
    propCount: 0,
    seed: 903535,
    bgm: 'boss',
    ambient: 'dungeon_echo',
    props: [
      { type: 'torch', x: 10.5, y: 9.5, radius: 0.35 },
      { type: 'torch', x: 23.5, y: 9.5, radius: 0.35 },
      { type: 'torch', x: 10.5, y: 21.5, radius: 0.35 },
      { type: 'torch', x: 23.5, y: 21.5, radius: 0.35 },
      { type: 'ruin_pillar', x: 8.5, y: 14.8, radius: 0.55 },
      { type: 'ruin_pillar', x: 25.5, y: 14.8, radius: 0.55 }
    ],
    npcs: [],
    spawns: [],
    portals: []
  };
}
