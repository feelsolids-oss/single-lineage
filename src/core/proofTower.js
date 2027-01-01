/* ==========================================================================
   proofTower.js - [Phase C23] 증명의 탑 (1~20단계 단계별 도전 던전 & 주간 정산·랭킹) 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 각 단계는 [웨이브 1: 전위 결사대] 격파 후 [웨이브 2: 단계 수문장(+정예 호위)]이 강림하는
     실시간 제한시간 타임어택 솔로 결투 성단으로 진행된다.
   - 밸런스 기준:
     * 1~10단계: Lv.20~56 중견~심연 입문 영웅 도전 구간
     * 11~15단계: Lv.57~60 고강화 엔드 영웅(벨코르 상회) 도전 구간
     * 16~17단계: 현재 운영 상위 스펙(Lv.60 +30 무기 / 상부 방어구 +25~26 / 장신구 +0~5,
       ATK ~572 · DEF ~532 · HP ~4,841)이 풀도핑·장판 회피 시 아슬아슬하게 격파 가능한 한계선
     * 18~20단계: 전 부위 10슬롯 고강화(+22~+30), 전투 감정 접두(맹공/흡혈/결계/견고),
       장비 수집 도감(100~130인장)까지 완성해야 돌파 가능한 초월 엔드게임 목표 구간
   ========================================================================== */

import { DEFENSE_CONSTANT, calcArmorMitigation } from './rules.js';

export const PROOF_TOWER_MAP_ID = 'proof_tower';
export const PROOF_TOWER_NAME = '증명의 탑';
export const PROOF_TOWER_MIN_STAGE = 1;
export const PROOF_TOWER_MAX_STAGE = 20;
export const PROOF_TOWER_MIN_LEVEL = 20;
export const PROOF_TOWER_WEEK_SEC = 7 * 86400; // 604,800s (UTC epoch 7일 결정론 주기)
export const PROOF_TOWER_WEEK_MS = PROOF_TOWER_WEEK_SEC * 1000;
export const PROOF_TOWER_MIN_VALID_CLEAR_MS = 2500;

export const PROOF_TOWER_ENTRY_SAFE_MAPS = Object.freeze(
  new Set(['whisper_isle', 'village'])
);

export const PROOF_TOWER_TIER_BANDS = Object.freeze([
  Object.freeze({ id: 'bronze', minStage: 1, maxStage: 5, label: '강철 증명 (1~5단계)', color: '#cbd5e1' }),
  Object.freeze({ id: 'crimson', minStage: 6, maxStage: 10, label: '심연 증명 (6~10단계)', color: '#60a5fa' }),
  Object.freeze({ id: 'wyrm', minStage: 11, maxStage: 15, label: '고룡 증명 (11~15단계)', color: '#c084fc' }),
  Object.freeze({ id: 'apex', minStage: 16, maxStage: 20, label: '초월 증명 (16~20단계)', color: '#fbbf24' })
]);

function freezeReward(cronia, items = [], repeatCronia = 1500) {
  return Object.freeze({
    cronia: Math.max(0, Math.floor(Number(cronia) || 0)),
    repeatCronia: Math.max(0, Math.floor(Number(repeatCronia) || 0)),
    items: Object.freeze(
      (Array.isArray(items) ? items : []).map((it) =>
        Object.freeze({
          itemId: String(it.itemId || '').trim(),
          qty: Math.max(1, Math.floor(Number(it.qty) || 1)),
          bound: it.itemId === 'bound_abyss_crystal' || Boolean(it.bound)
        })
      )
    )
  });
}

function freezePattern(pat) {
  return Object.freeze({ ...pat });
}

function freezeMobSpec(spec) {
  return Object.freeze({
    ...spec,
    tags: Object.freeze([...(spec.tags || ['construct'])]),
    patterns: Array.isArray(spec.patterns)
      ? Object.freeze(spec.patterns.map(freezePattern))
      : undefined
  });
}

/**
 * 1~20단계 결정론적 카탈로그 (firstClearReward 수치는 SQL api_proof_tower_complete 와 1:1 일치)
 */
export const PROOF_TOWER_STAGES = Object.freeze([
  // ---------------- 1 ~ 5단계 (강철 증명: Lv.20 ~ Lv.45) ----------------
  Object.freeze({
    stage: 1,
    tierId: 'bronze',
    title: '초심의 증명 — 강철 문지기',
    wardenTitle: '1단계 수문장 강철 문지기',
    recommendedLevel: 20,
    recommendedPowerScore: 2400,
    timeLimitSec: 75,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'orc_warrior',
        name: '증명의 전위 병사',
        count: 3,
        level: 20,
        hp: 1100,
        atk: 54,
        def: 22,
        speed: 2.35,
        attackRange: 1.5,
        attackInterval: 1.25,
        tags: ['humanoid']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'stone_golem',
        name: '강철 문지기 타르곤',
        level: 23,
        hp: 5800,
        atk: 88,
        def: 36,
        speed: 2.3,
        attackRange: 1.9,
        attackInterval: 1.2,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s1_slam',
            name: '성단 분쇄 타격',
            shape: 'circle',
            anchor: 'self',
            radius: 2.6,
            windupSec: 1.35,
            cooldownSec: 11,
            damageMultiplier: 1.55
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(15000, [{ itemId: 'bound_abyss_crystal', qty: 2 }], 1200)
  }),

  Object.freeze({
    stage: 2,
    tierId: 'bronze',
    title: '투지의 증명 — 해골 사수단',
    wardenTitle: '2단계 수문장 백골 사령관',
    recommendedLevel: 25,
    recommendedPowerScore: 3100,
    timeLimitSec: 75,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'skeleton_archer',
        name: '증명의 백골 저격수',
        count: 3,
        level: 25,
        hp: 1550,
        atk: 74,
        def: 34,
        speed: 2.4,
        attackRange: 4.5,
        attackInterval: 1.3,
        tags: ['undead']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ember_tomb_lord',
        name: '백골 사령관 카르투스',
        level: 27,
        hp: 8400,
        atk: 118,
        def: 48,
        speed: 2.4,
        attackRange: 2.0,
        attackInterval: 1.18,
        tags: ['undead'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s2_lance',
            name: '사령의 관통창',
            shape: 'line',
            anchor: 'self',
            width: 2.0,
            length: 5.8,
            windupSec: 1.3,
            cooldownSec: 11,
            damageMultiplier: 1.6
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(20000, [{ itemId: 'star_iron', qty: 2 }, { itemId: 'bound_abyss_crystal', qty: 2 }], 1500)
  }),

  Object.freeze({
    stage: 3,
    tierId: 'bronze',
    title: '야성의 증명 — 잿빛 송곳니',
    wardenTitle: '3단계 수문장 흉포한 괴수왕',
    recommendedLevel: 30,
    recommendedPowerScore: 3900,
    timeLimitSec: 75,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'wolf_kin',
        name: '증명의 혈풍 늑대인',
        count: 4,
        level: 30,
        hp: 2050,
        atk: 98,
        def: 48,
        speed: 2.65,
        attackRange: 1.5,
        attackInterval: 1.15,
        tags: ['beast']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'black_scale_overlord',
        name: '잿빛 송곳니 우르카',
        level: 32,
        hp: 11800,
        atk: 152,
        def: 65,
        speed: 2.55,
        attackRange: 2.05,
        attackInterval: 1.12,
        tags: ['beast'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s3_roar',
            name: '야성의 광란 충격파',
            shape: 'circle',
            anchor: 'self',
            radius: 2.9,
            windupSec: 1.25,
            cooldownSec: 10.5,
            damageMultiplier: 1.65
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(26000, [{ itemId: 'soul_bond_stone', qty: 3 }, { itemId: 'bound_abyss_crystal', qty: 3 }], 1800)
  }),

  Object.freeze({
    stage: 4,
    tierId: 'bronze',
    title: '견고의 증명 — 바위 거수',
    wardenTitle: '4단계 수문장 현무암 거신',
    recommendedLevel: 36,
    recommendedPowerScore: 4800,
    timeLimitSec: 75,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'stone_golem',
        name: '증명의 석조 파수병',
        count: 3,
        level: 36,
        hp: 2900,
        atk: 128,
        def: 72,
        speed: 2.35,
        attackRange: 1.65,
        attackInterval: 1.2,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '현무암 거신 골라드',
        level: 38,
        hp: 15800,
        atk: 192,
        def: 92,
        speed: 2.4,
        attackRange: 2.1,
        attackInterval: 1.12,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s4_quake',
            name: '대지 분열파',
            shape: 'line',
            anchor: 'self',
            width: 2.3,
            length: 6.4,
            windupSec: 1.25,
            cooldownSec: 10,
            damageMultiplier: 1.7
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(34000, [{ itemId: 'blessed_scroll', qty: 1 }, { itemId: 'star_iron', qty: 3 }], 2200)
  }),

  Object.freeze({
    stage: 5,
    tierId: 'bronze',
    title: '화염의 증명 — 잿불 집행자',
    wardenTitle: '5단계 수문장 잿불 집행자',
    recommendedLevel: 42,
    recommendedPowerScore: 5700,
    timeLimitSec: 75,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'flame_imp',
        name: '증명의 업화 정령병',
        count: 4,
        level: 42,
        hp: 3400,
        atk: 162,
        def: 88,
        speed: 2.55,
        attackRange: 4.2,
        attackInterval: 1.2,
        tags: ['fire', 'demon']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ember_tomb_lord',
        name: '잿불 집행자 볼카임',
        level: 44,
        hp: 21500,
        atk: 248,
        def: 118,
        speed: 2.5,
        attackRange: 2.1,
        attackInterval: 1.08,
        tags: ['fire', 'undead'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s5_breath',
            name: '잿불 심판 화염구',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            windupSec: 1.2,
            cooldownSec: 9.5,
            damageMultiplier: 1.75,
            fxStyle: 'flame_breath'
          },
          {
            id: 'pt_s5_line',
            name: '직선 화염 섬광',
            shape: 'line',
            anchor: 'self',
            width: 2.2,
            length: 6.5,
            windupSec: 1.2,
            cooldownSec: 11.5,
            damageMultiplier: 1.72,
            fxStyle: 'flame_breath'
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(
      45000,
      [
        { itemId: 'blessed_scroll', qty: 2 },
        { itemId: 'bound_abyss_crystal', qty: 4 },
        { itemId: 'star_iron', qty: 3 }
      ],
      2800
    )
  }),

  // ---------------- 6 ~ 10단계 (심연 증명: Lv.45 ~ Lv.56) ----------------
  Object.freeze({
    stage: 6,
    tierId: 'crimson',
    title: '망각의 증명 — 납골 창기병',
    wardenTitle: '6단계 수문장 납골 돌격장',
    recommendedLevel: 45,
    recommendedPowerScore: 6500,
    timeLimitSec: 80,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'crypt_pike_skeleton',
        name: '증명의 납골 중창병',
        count: 4,
        level: 46,
        hp: 4300,
        atk: 215,
        def: 118,
        speed: 2.55,
        attackRange: 1.7,
        attackInterval: 1.12,
        tags: ['undead']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ossuary_warden_morga',
        name: '납골 돌격장 발드릭',
        level: 47,
        hp: 27500,
        atk: 320,
        def: 145,
        speed: 2.55,
        attackRange: 2.1,
        attackInterval: 1.06,
        tags: ['undead', 'construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s6_charge',
            name: '망각의 파쇄 돌격',
            shape: 'line',
            anchor: 'self',
            width: 2.4,
            length: 6.8,
            windupSec: 1.18,
            cooldownSec: 9.5,
            damageMultiplier: 1.78
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(55000, [{ itemId: 'hellfire_ember', qty: 4 }, { itemId: 'bound_abyss_crystal', qty: 5 }], 3400)
  }),

  Object.freeze({
    stage: 7,
    tierId: 'crimson',
    title: '선혈의 증명 — 혈석 단두관',
    wardenTitle: '7단계 수문장 혈석 단두관',
    recommendedLevel: 48,
    recommendedPowerScore: 7200,
    timeLimitSec: 80,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'bloodstone_executor',
        name: '증명의 혈석 처형병',
        count: 4,
        level: 49,
        hp: 5200,
        atk: 285,
        def: 145,
        speed: 2.6,
        attackRange: 1.75,
        attackInterval: 1.1,
        tags: ['demon']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '혈석 단두관 크라토르',
        level: 50,
        hp: 34000,
        atk: 430,
        def: 175,
        speed: 2.6,
        attackRange: 2.15,
        attackInterval: 1.05,
        tags: ['demon'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s7_cleave',
            name: '단두의 반월참',
            shape: 'cone',
            anchor: 'self',
            radius: 3.8,
            angleDeg: 100,
            windupSec: 1.15,
            cooldownSec: 9.0,
            damageMultiplier: 1.82
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(66000, [{ itemId: 'abyssal_bone_shard', qty: 3 }, { itemId: 'bound_abyss_crystal', qty: 5 }], 4000)
  }),

  Object.freeze({
    stage: 8,
    tierId: 'crimson',
    title: '주술의 증명 — 공허 사제장',
    wardenTitle: '8단계 수문장 공허 대사제',
    recommendedLevel: 51,
    recommendedPowerScore: 7900,
    timeLimitSec: 80,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'void_necromancer',
        name: '증명의 공허 주술사',
        count: 4,
        level: 52,
        hp: 6100,
        atk: 365,
        def: 172,
        speed: 2.55,
        attackRange: 4.6,
        attackInterval: 1.12,
        tags: ['undead']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ossuary_warden_morga',
        name: '공허 대사제 말라카이',
        level: 53,
        hp: 41000,
        atk: 560,
        def: 205,
        speed: 2.58,
        attackRange: 2.2,
        attackInterval: 1.02,
        tags: ['undead', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s8_rings',
            name: '공허의 2중 낙인',
            shape: 'circle',
            anchor: 'target',
            radius: 2.3,
            multiCount: 2,
            multiSpreadRadius: 3.0,
            windupSec: 1.18,
            cooldownSec: 9.5,
            damageMultiplier: 1.85
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(78000, [{ itemId: 'blessed_scroll', qty: 2 }, { itemId: 'soul_bond_stone', qty: 4 }], 4700)
  }),

  Object.freeze({
    stage: 9,
    tierId: 'crimson',
    title: '성채의 증명 — 성소 파수대장',
    wardenTitle: '9단계 수문장 성소 파수대장',
    recommendedLevel: 54,
    recommendedPowerScore: 8600,
    timeLimitSec: 80,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'sanctuary_sentinel',
        name: '증명의 성채 중갑병',
        count: 4,
        level: 54,
        hp: 7000,
        atk: 470,
        def: 205,
        speed: 2.6,
        attackRange: 1.8,
        attackInterval: 1.08,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '성소 파수대장 아스테르',
        level: 55,
        hp: 48000,
        atk: 740,
        def: 240,
        speed: 2.62,
        attackRange: 2.2,
        attackInterval: 1.0,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s9_beam',
            name: '성광 파멸포',
            shape: 'line',
            anchor: 'self',
            width: 2.5,
            length: 7.2,
            windupSec: 1.15,
            cooldownSec: 9.0,
            damageMultiplier: 1.88
          },
          {
            id: 'pt_s9_nova',
            name: '결계 충격 폭발',
            shape: 'circle',
            anchor: 'self',
            radius: 3.0,
            windupSec: 1.15,
            cooldownSec: 11.0,
            damageMultiplier: 1.84
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(90000, [{ itemId: 'abyssal_bone_shard', qty: 4 }, { itemId: 'bound_abyss_crystal', qty: 6 }], 5500)
  }),

  Object.freeze({
    stage: 10,
    tierId: 'crimson',
    title: '심연의 증명 — 납골의 심판관',
    wardenTitle: '10단계 수문장 납골의 심판관',
    recommendedLevel: 56,
    recommendedPowerScore: 9300,
    timeLimitSec: 80,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '증명의 심연 철갑병',
        count: 4,
        level: 56,
        hp: 6200,
        atk: 610,
        def: 210,
        speed: 2.65,
        attackRange: 1.85,
        attackInterval: 1.05,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '납골의 심판관 모르테온',
        level: 57,
        hp: 42000,
        atk: 980,
        def: 245,
        speed: 2.68,
        attackRange: 2.25,
        attackInterval: 0.98,
        tags: ['demon', 'undead'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s10_judgment',
            name: '심연의 3중 심판진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.35,
            multiCount: 3,
            multiSpreadRadius: 3.2,
            windupSec: 1.15,
            cooldownSec: 9.5,
            damageMultiplier: 1.92,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'pt_s10_slash',
            name: '암흑 단죄 광선',
            shape: 'line',
            anchor: 'self',
            width: 2.6,
            length: 7.4,
            windupSec: 1.12,
            cooldownSec: 10.5,
            damageMultiplier: 1.9
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(
      110000,
      [
        { itemId: 'arcane_leap_scroll', qty: 1 },
        { itemId: 'bound_abyss_crystal', qty: 8 },
        { itemId: 'blessed_scroll', qty: 2 }
      ],
      6500
    )
  }),

  // ---------------- 11 ~ 15단계 (고룡 증명: Lv.57 ~ Lv.60 고강화) ----------------
  Object.freeze({
    stage: 11,
    tierId: 'wyrm',
    title: '협곡의 증명 — 흑뢰 집행관',
    wardenTitle: '11단계 수문장 흑뢰 집행관',
    recommendedLevel: 57,
    recommendedPowerScore: 9900,
    timeLimitSec: 85,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_storm_sorcerer',
        name: '증명의 흑뢰 마도병',
        count: 4,
        level: 57,
        hp: 6400,
        atk: 790,
        def: 235,
        speed: 2.65,
        attackRange: 4.6,
        attackInterval: 1.06,
        tags: ['humanoid']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '흑뢰 집행관 바르칸',
        level: 58,
        hp: 43000,
        atk: 1280,
        def: 275,
        speed: 2.7,
        attackRange: 2.25,
        attackInterval: 0.96,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s11_bolt',
            name: '흑뢰 직선 섬멸포',
            shape: 'line',
            anchor: 'self',
            width: 2.7,
            length: 7.5,
            windupSec: 1.12,
            cooldownSec: 9.0,
            damageMultiplier: 1.94
          },
          {
            id: 'pt_s11_burst',
            name: '뇌전 과부하 장판',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 2,
            multiSpreadRadius: 3.1,
            windupSec: 1.15,
            cooldownSec: 10.5,
            damageMultiplier: 1.9
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(125000, [{ itemId: 'black_wyrm_scale', qty: 3 }, { itemId: 'bound_abyss_crystal', qty: 8 }], 7500)
  }),

  Object.freeze({
    stage: 12,
    tierId: 'wyrm',
    title: '비늘의 증명 — 업화 비수왕',
    wardenTitle: '12단계 수문장 업화 비수왕',
    recommendedLevel: 58,
    recommendedPowerScore: 10400,
    timeLimitSec: 85,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '증명의 화염 비수',
        count: 4,
        level: 58,
        hp: 6600,
        atk: 980,
        def: 260,
        speed: 2.75,
        attackRange: 4.4,
        attackInterval: 1.04,
        tags: ['fire', 'beast']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'black_scale_overlord',
        name: '업화 비수왕 카르곤진',
        level: 59,
        hp: 44000,
        atk: 1620,
        def: 305,
        speed: 2.75,
        attackRange: 2.25,
        attackInterval: 0.95,
        tags: ['fire', 'beast'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s12_breath',
            name: '비수왕의 직선 화염포',
            shape: 'line',
            anchor: 'self',
            width: 2.8,
            length: 7.6,
            windupSec: 1.1,
            cooldownSec: 8.8,
            damageMultiplier: 1.96,
            fxStyle: 'flame_breath'
          },
          {
            id: 'pt_s12_quake',
            name: '검은 비늘 분쇄진',
            shape: 'circle',
            anchor: 'self',
            radius: 3.1,
            windupSec: 1.1,
            cooldownSec: 10.0,
            damageMultiplier: 1.92
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(140000, [{ itemId: 'black_wyrm_scale', qty: 4 }, { itemId: 'blessed_scroll', qty: 3 }], 8500)
  }),

  Object.freeze({
    stage: 13,
    tierId: 'wyrm',
    title: '강철의 증명 — 성물 수호거신',
    wardenTitle: '13단계 수문장 성물 수호거신',
    recommendedLevel: 59,
    recommendedPowerScore: 10900,
    timeLimitSec: 85,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'crag_horn_crusher',
        name: '증명의 암벽 분쇄병',
        count: 4,
        level: 59,
        hp: 6800,
        atk: 1180,
        def: 285,
        speed: 2.75,
        attackRange: 1.85,
        attackInterval: 1.02,
        tags: ['beast']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '성물 수호거신 아르콘 프라임',
        level: 60,
        hp: 44500,
        atk: 1980,
        def: 335,
        speed: 2.78,
        attackRange: 2.3,
        attackInterval: 0.94,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s13_ray',
            name: '성물 과충전 심판포',
            shape: 'line',
            anchor: 'self',
            width: 2.85,
            length: 7.8,
            windupSec: 1.08,
            cooldownSec: 8.5,
            damageMultiplier: 2.0
          },
          {
            id: 'pt_s13_tri',
            name: '3중 방벽 붕괴진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.35,
            multiCount: 3,
            multiSpreadRadius: 3.2,
            windupSec: 1.12,
            cooldownSec: 9.8,
            damageMultiplier: 1.95
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(155000, [{ itemId: 'bound_abyss_crystal', qty: 10 }, { itemId: 'star_iron', qty: 6 }], 9500)
  }),

  Object.freeze({
    stage: 14,
    tierId: 'wyrm',
    title: '멸망의 증명 — 심연 패왕의 환영',
    wardenTitle: '14단계 수문장 각성 패왕 발카르',
    recommendedLevel: 60,
    recommendedPowerScore: 11400,
    timeLimitSec: 85,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ossified_lancer',
        name: '증명의 심연 중기병',
        count: 4,
        level: 60,
        hp: 6900,
        atk: 1380,
        def: 315,
        speed: 2.8,
        attackRange: 1.9,
        attackInterval: 1.0,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '각성 패왕 발카르 영체',
        level: 60,
        hp: 45000,
        atk: 2380,
        def: 365,
        speed: 2.82,
        attackRange: 2.3,
        attackInterval: 0.93,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s14_cone',
            name: '멸망의 대낫 반월참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.1,
            angleDeg: 105,
            windupSec: 1.06,
            cooldownSec: 8.4,
            damageMultiplier: 2.02
          },
          {
            id: 'pt_s14_eruption',
            name: '심연 3중 폭발진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.4,
            multiCount: 3,
            multiSpreadRadius: 3.25,
            windupSec: 1.1,
            cooldownSec: 9.4,
            damageMultiplier: 1.98,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([])
    }),
    reward: freezeReward(170000, [{ itemId: 'black_wyrm_scale', qty: 5 }, { itemId: 'arcane_leap_scroll', qty: 1 }], 10500)
  }),

  Object.freeze({
    stage: 15,
    tierId: 'wyrm',
    title: '고룡의 증명 — 흑염의 파멸룡',
    wardenTitle: '15단계 수문장 흑염의 파멸룡',
    recommendedLevel: 60,
    recommendedPowerScore: 11900,
    timeLimitSec: 85,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '증명의 흑염 권속',
        count: 4,
        level: 60,
        hp: 6800,
        atk: 1560,
        def: 340,
        speed: 2.82,
        attackRange: 4.2,
        attackInterval: 1.0,
        tags: ['fire', 'construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ashen_archwyrm_velkor',
        name: '흑염의 파멸룡 벨코르 아종',
        level: 60,
        hp: 38000,
        atk: 2720,
        def: 380,
        speed: 2.85,
        attackRange: 2.35,
        attackInterval: 0.92,
        tags: ['fire', 'construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s15_breath',
            name: '흑염 파멸 브레스',
            shape: 'line',
            anchor: 'self',
            width: 2.9,
            length: 7.8,
            windupSec: 1.08,
            cooldownSec: 8.4,
            damageMultiplier: 2.05,
            fxStyle: 'flame_breath'
          },
          {
            id: 'pt_s15_craters',
            name: '흑염 3분화구 연쇄 폭발',
            shape: 'circle',
            anchor: 'target',
            radius: 2.4,
            multiCount: 3,
            multiSpreadRadius: 3.3,
            windupSec: 1.1,
            cooldownSec: 9.2,
            damageMultiplier: 2.0,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'abyss_iron_guard',
          name: '파멸룡의 강철 호위병',
          count: 1,
          level: 60,
          hp: 5200,
          atk: 780,
          def: 330,
          speed: 2.75,
          attackRange: 1.85,
          attackInterval: 1.05,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      200000,
      [
        { itemId: 'arcane_leap_scroll', qty: 2 },
        { itemId: 'archwyrm_flame_heart', qty: 1 },
        { itemId: 'bound_abyss_crystal', qty: 12 }
      ],
      12000
    )
  }),

  // ---------------- 16 ~ 20단계 (초월 증명: 현재 단검 한계 돌파 ~ 최종 졸업 목표) ----------------
  Object.freeze({
    stage: 16,
    tierId: 'apex',
    title: '초월의 증명 I — 백금 성광 파수신',
    wardenTitle: '16단계 수문장 백금 성광 파수신',
    recommendedLevel: 60,
    recommendedPowerScore: 12300,
    timeLimitSec: 90,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'sanctuary_sentinel',
        name: '초월의 백금 집행병',
        count: 4,
        level: 60,
        hp: 6800,
        atk: 1750,
        def: 365,
        speed: 2.85,
        attackRange: 1.85,
        attackInterval: 0.98,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '백금 성광 파수신 엘리오스',
        level: 60,
        hp: 38500,
        atk: 3050,
        def: 410,
        speed: 2.88,
        attackRange: 2.35,
        attackInterval: 0.92,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s16_beam',
            name: '백금 초월 섬광포',
            shape: 'line',
            anchor: 'self',
            width: 2.95,
            length: 8.0,
            windupSec: 1.06,
            cooldownSec: 8.2,
            damageMultiplier: 2.08
          },
          {
            id: 'pt_s16_seals',
            name: '성광 3중 봉인진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.4,
            multiCount: 3,
            multiSpreadRadius: 3.25,
            windupSec: 1.08,
            cooldownSec: 9.0,
            damageMultiplier: 2.04
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_arc_priest',
          name: '백금 비전 호위관',
          count: 1,
          level: 60,
          hp: 5400,
          atk: 880,
          def: 355,
          speed: 2.75,
          attackRange: 4.5,
          attackInterval: 1.05,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(230000, [{ itemId: 'bound_abyss_crystal', qty: 14 }, { itemId: 'blessed_scroll', qty: 3 }], 13500)
  }),

  Object.freeze({
    stage: 17,
    tierId: 'apex',
    title: '초월의 증명 II — 심연 절멸 집행자',
    wardenTitle: '17단계 수문장 심연 절멸 집행자',
    recommendedLevel: 60,
    recommendedPowerScore: 12800,
    timeLimitSec: 90,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '초월의 절멸 중갑병',
        count: 4,
        level: 60,
        hp: 7000,
        atk: 1980,
        def: 395,
        speed: 2.88,
        attackRange: 1.9,
        attackInterval: 0.96,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ossuary_warden_morga',
        name: '심연 절멸 집행자 제르카온',
        level: 60,
        hp: 44500,
        atk: 3480,
        def: 455,
        speed: 2.92,
        attackRange: 2.35,
        attackInterval: 0.9,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s17_cleave',
            name: '절멸의 쌍월 단두참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.2,
            angleDeg: 110,
            windupSec: 1.04,
            cooldownSec: 8.0,
            damageMultiplier: 2.12
          },
          {
            id: 'pt_s17_quad',
            name: '절멸 4중 파쇄진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.4,
            multiCount: 4,
            multiSpreadRadius: 3.3,
            windupSec: 1.06,
            cooldownSec: 9.0,
            damageMultiplier: 2.08,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'abyss_iron_guard',
          name: '절멸 친위 파수병',
          count: 1,
          level: 60,
          hp: 5800,
          atk: 980,
          def: 380,
          speed: 2.8,
          attackRange: 1.9,
          attackInterval: 1.0,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(265000, [{ itemId: 'arcane_leap_scroll', qty: 2 }, { itemId: 'black_wyrm_scale', qty: 6 }], 15000)
  }),

  Object.freeze({
    stage: 18,
    tierId: 'apex',
    title: '초월의 증명 III — 겁화의 고룡신',
    wardenTitle: '18단계 수문장 겁화의 고룡신',
    recommendedLevel: 60,
    recommendedPowerScore: 13800,
    timeLimitSec: 90,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '초월의 겁화 용기병',
        count: 4,
        level: 60,
        hp: 7200,
        atk: 1320,
        def: 425,
        speed: 2.92,
        attackRange: 3.8,
        attackInterval: 0.94,
        tags: ['construct', 'fire']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ashen_archwyrm_velkor',
        name: '겁화의 고룡신 이그나르',
        level: 60,
        hp: 45500,
        atk: 4250,
        def: 490,
        speed: 2.96,
        attackRange: 2.4,
        attackInterval: 0.88,
        tags: ['construct', 'fire'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s18_breath',
            name: '겁화 멸절 브레스',
            shape: 'line',
            anchor: 'self',
            width: 3.0,
            length: 8.2,
            windupSec: 1.02,
            cooldownSec: 7.8,
            damageMultiplier: 2.18,
            fxStyle: 'flame_breath'
          },
          {
            id: 'pt_s18_craters',
            name: '겁화 4분화구 대폭발',
            shape: 'circle',
            anchor: 'target',
            radius: 2.45,
            multiCount: 4,
            multiSpreadRadius: 3.3,
            windupSec: 1.05,
            cooldownSec: 8.8,
            damageMultiplier: 2.14,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'canyon_ossified_lancer',
          name: '겁화 친위 창기병',
          count: 2,
          level: 60,
          hp: 5600,
          atk: 1180,
          def: 410,
          speed: 2.85,
          attackRange: 1.9,
          attackInterval: 0.98,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      310000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 2 },
        { itemId: 'bound_abyss_crystal', qty: 16 },
        { itemId: 'arcane_leap_scroll', qty: 2 }
      ],
      16500
    )
  }),

  Object.freeze({
    stage: 19,
    tierId: 'apex',
    title: '심판의 문턱 — 발트라 대심판관',
    wardenTitle: '19단계 수문장 발트라 대심판관',
    recommendedLevel: 60,
    recommendedPowerScore: 14800,
    timeLimitSec: 95,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'sanctuary_sentinel',
        name: '대심판관의 성광 근위병',
        count: 4,
        level: 60,
        hp: 7500,
        atk: 1520,
        def: 455,
        speed: 2.96,
        attackRange: 1.9,
        attackInterval: 0.92,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '발트라 대심판관 아즈라엘',
        level: 60,
        hp: 47000,
        atk: 5050,
        def: 525,
        speed: 3.0,
        attackRange: 2.4,
        attackInterval: 0.86,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s19_ray',
            name: '대심판의 천벌 광선',
            shape: 'line',
            anchor: 'self',
            width: 3.05,
            length: 8.4,
            windupSec: 1.0,
            cooldownSec: 7.5,
            damageMultiplier: 2.22
          },
          {
            id: 'pt_s19_seals',
            name: '천벌 4중 파멸진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.45,
            multiCount: 4,
            multiSpreadRadius: 3.3,
            windupSec: 1.02,
            cooldownSec: 8.5,
            damageMultiplier: 2.18,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_arc_priest',
          name: '대심판의 집행 사제',
          count: 2,
          level: 60,
          hp: 6000,
          atk: 1380,
          def: 440,
          speed: 2.88,
          attackRange: 4.5,
          attackInterval: 0.95,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      380000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 2 },
        { itemId: 'arcane_leap_scroll', qty: 3 },
        { itemId: 'bound_abyss_crystal', qty: 20 }
      ],
      18000
    )
  }),

  Object.freeze({
    stage: 20,
    tierId: 'apex',
    title: '증명의 정점 — 영겁의 증명자 아페이론',
    wardenTitle: '20단계 최종 수문장 영겁의 증명자 아페이론',
    recommendedLevel: 60,
    recommendedPowerScore: 15800,
    timeLimitSec: 105,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '아페이론의 불멸 철갑병',
        count: 2,
        level: 60,
        hp: 8200,
        atk: 1780,
        def: 485,
        speed: 3.0,
        attackRange: 1.95,
        attackInterval: 0.9,
        tags: ['construct']
      }),
      freezeMobSpec({
        baseMonsterId: 'sanctuary_arc_priest',
        name: '아페이론의 심판 집행관',
        count: 2,
        level: 60,
        hp: 7800,
        atk: 1720,
        def: 470,
        speed: 2.95,
        attackRange: 4.6,
        attackInterval: 0.92,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ashen_archwyrm_velkor',
        name: '영겁의 증명자 아페이론',
        level: 60,
        hp: 49500,
        atk: 5950,
        def: 560,
        speed: 3.06,
        attackRange: 2.45,
        attackInterval: 0.84,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'apeiron_judgment_ray',
            name: '영겁의 심판 광선',
            shape: 'line',
            anchor: 'self',
            width: 3.15,
            length: 8.6,
            windupSec: 0.98,
            cooldownSec: 7.2,
            damageMultiplier: 2.28,
            fxStyle: 'flame_breath'
          },
          {
            id: 'apeiron_cataclysm_seals',
            name: '4중 영겁 파멸성인',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 4,
            multiSpreadRadius: 3.3,
            windupSec: 1.0,
            cooldownSec: 8.2,
            damageMultiplier: 2.22,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'apeiron_oblivion_cleave',
            name: '절멸의 반월 심판참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.4,
            angleDeg: 118,
            windupSec: 0.95,
            cooldownSec: 7.8,
            damageMultiplier: 2.18
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_sentinel',
          name: '아페이론의 영겁 근위장',
          count: 2,
          level: 60,
          hp: 6500,
          atk: 1650,
          def: 475,
          speed: 2.95,
          attackRange: 1.95,
          attackInterval: 0.92,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      500000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 3 },
        { itemId: 'arcane_leap_scroll', qty: 4 },
        { itemId: 'bound_abyss_crystal', qty: 25 }
      ],
      20000
    )
  })
]);

export const PROOF_TOWER_STAGES_BY_NUMBER = Object.freeze(
  Object.fromEntries(PROOF_TOWER_STAGES.map((st) => [st.stage, st]))
);

export function getProofTowerStageSpec(stageNumber) {
  const n = Math.floor(Number(stageNumber) || 0);
  if (n < PROOF_TOWER_MIN_STAGE || n > PROOF_TOWER_MAX_STAGE) return null;
  return PROOF_TOWER_STAGES_BY_NUMBER[n] || null;
}

export function getProofTowerTierBand(stageNumber) {
  const n = Math.max(1, Math.min(PROOF_TOWER_MAX_STAGE, Math.floor(Number(stageNumber) || 1)));
  return (
    PROOF_TOWER_TIER_BANDS.find((b) => n >= b.minStage && n <= b.maxStage) ||
    PROOF_TOWER_TIER_BANDS[0]
  );
}

/**
 * 패킷 0건 결정론적 주간 정산 회차 산출 (SQL floor(extract(epoch from now()) / 604800) 과 1:1 일치)
 */
export function resolveProofTowerWeekCycle(nowMs = Date.now()) {
  const safeMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const weekIndex = Math.max(0, Math.floor(safeMs / PROOF_TOWER_WEEK_MS));
  const cycleId = `ptw_${weekIndex}`;
  const nextResetAtMs = (weekIndex + 1) * PROOF_TOWER_WEEK_MS;
  const remainingSec = Math.max(0, Math.ceil((nextResetAtMs - safeMs) / 1000));
  return {
    weekIndex,
    cycleId,
    nextResetAtMs,
    remainingSec
  };
}

/**
 * 주간 최고 도달 단계 기반 정산 보상 계산 (SQL api_proof_tower_claim_weekly 와 1:1 일치)
 */
export function computeProofTowerWeeklyReward(highestStage = 0) {
  const st = Math.max(0, Math.min(PROOF_TOWER_MAX_STAGE, Math.floor(Number(highestStage) || 0)));
  if (st < 1) {
    return {
      eligible: false,
      highestStage: 0,
      cronia: 0,
      items: []
    };
  }

  const cronia = st * 12000 + (st >= 10 ? 30000 : 0) + (st >= 15 ? 60000 : 0) + (st >= 20 ? 120000 : 0);
  const items = [
    {
      itemId: 'bound_abyss_crystal',
      qty: Math.max(2, Math.floor(st * 0.8) + (st >= 15 ? 4 : 0)),
      bound: true
    },
    {
      itemId: 'soul_bond_stone',
      qty: Math.max(2, Math.ceil(st / 3)),
      bound: false
    }
  ];

  if (st >= 5) {
    items.push({
      itemId: 'blessed_scroll',
      qty: st >= 15 ? 3 : st >= 10 ? 2 : 1,
      bound: false
    });
  }
  if (st >= 12) {
    items.push({
      itemId: 'arcane_leap_scroll',
      qty: st >= 20 ? 2 : 1,
      bound: false
    });
  }

  return {
    eligible: true,
    highestStage: st,
    cronia,
    items
  };
}

/**
 * DB / 로컬 캐릭터의 proof_tower JSONB 정규화
 */
export function sanitizeProofTowerProgress(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawHighest = Math.floor(Number(src.highest_stage ?? src.highestStage ?? 0) || 0);
  let highestStage = Math.max(0, Math.min(PROOF_TOWER_MAX_STAGE, rawHighest));

  const claimedSet = new Set();
  const rawClaimed = Array.isArray(src.claimed_stages)
    ? src.claimed_stages
    : Array.isArray(src.claimedStages)
      ? src.claimedStages
      : [];
  for (const elem of rawClaimed) {
    const s = Math.floor(Number(elem) || 0);
    if (s >= PROOF_TOWER_MIN_STAGE && s <= PROOF_TOWER_MAX_STAGE) {
      claimedSet.add(s);
      if (s > highestStage) highestStage = s;
    }
  }

  const bestTimes = {};
  const rawTimes =
    src.best_times && typeof src.best_times === 'object' && !Array.isArray(src.best_times)
      ? src.best_times
      : src.bestTimes && typeof src.bestTimes === 'object' && !Array.isArray(src.bestTimes)
        ? src.bestTimes
        : {};
  for (const [k, v] of Object.entries(rawTimes)) {
    const s = Math.floor(Number(k) || 0);
    const ms = Math.floor(Number(v) || 0);
    if (s >= PROOF_TOWER_MIN_STAGE && s <= highestStage && ms >= PROOF_TOWER_MIN_VALID_CLEAR_MS && ms <= 600000) {
      bestTimes[String(s)] = ms;
    }
  }

  const rawBestHighest = Math.floor(Number(src.best_highest_ms ?? src.bestHighestMs ?? 0) || 0);
  const bestHighestMs =
    highestStage > 0
      ? Number(bestTimes[String(highestStage)] || (rawBestHighest >= PROOF_TOWER_MIN_VALID_CLEAR_MS ? rawBestHighest : 0)) || null
      : null;

  const lastWeeklyCycleRaw = String(src.last_weekly_cycle ?? src.lastWeeklyCycle ?? '').trim();
  const lastWeeklyCycle = /^ptw_\d+$/.test(lastWeeklyCycleRaw) ? lastWeeklyCycleRaw : null;
  const totalClears = Math.max(
    claimedSet.size,
    Math.floor(Number(src.total_clears ?? src.totalClears ?? 0) || 0)
  );

  return {
    highestStage,
    claimedStages: Array.from(claimedSet).sort((a, b) => a - b),
    bestTimes,
    bestHighestMs,
    lastWeeklyCycle,
    totalClears
  };
}

export function isProofTowerStageUnlocked(stageNumber, highestClearedStage = 0) {
  const st = Math.floor(Number(stageNumber) || 0);
  if (st < PROOF_TOWER_MIN_STAGE || st > PROOF_TOWER_MAX_STAGE) return false;
  const highest = Math.max(0, Math.floor(Number(highestClearedStage) || 0));
  return st <= highest + 1;
}

export function isProofTowerSafeEntryMap(mapId, mapsById = null) {
  const clean = String(mapId || '').trim();
  if (!clean || clean === PROOF_TOWER_MAP_ID) return false;
  if (PROOF_TOWER_ENTRY_SAFE_MAPS.has(clean)) return true;
  const mapObj = mapsById && typeof mapsById === 'object' ? mapsById[clean] : null;
  return Boolean(mapObj && (mapObj.isSafeZone || mapObj.safe) && !mapObj.isProofTower);
}

/**
 * 증명의 탑 입장 가능 여부 사전 검증
 */
export function evaluateProofTowerEntry({
  stageNumber,
  player,
  actorState = null,
  mapsById = null,
  activeRun = null
} = {}) {
  const spec = getProofTowerStageSpec(stageNumber);
  if (!spec) {
    return { ok: false, code: 'INVALID_STAGE', msg: '유효하지 않은 증명의 탑 단계(1~20단계)입니다.' };
  }
  if (!player) {
    return { ok: false, code: 'NO_PLAYER', msg: '캐릭터 정보를 불러오지 못했습니다.' };
  }
  if (activeRun && activeRun.active) {
    return { ok: false, code: 'ALREADY_IN_TOWER', msg: '이미 증명의 탑 도전을 진행 중입니다.' };
  }
  if (!(Number(player.hp) > 0)) {
    return { ok: false, code: 'PLAYER_DEAD', msg: '체력을 회복한 뒤 증명의 탑에 도전할 수 있습니다.' };
  }
  const lv = Math.max(1, Math.floor(Number(player.level) || 1));
  if (lv < PROOF_TOWER_MIN_LEVEL) {
    return {
      ok: false,
      code: 'LEVEL_TOO_LOW',
      msg: `증명의 탑은 Lv.${PROOF_TOWER_MIN_LEVEL} 이상 영웅부터 입장할 수 있습니다. (현재 Lv.${lv})`
    };
  }
  const shackleRem = Number(actorState?.sanctuaryShackleTimer || 0);
  if (shackleRem > 0) {
    return {
      ok: false,
      code: 'SANCTUARY_SHACKLED',
      msg: `성소 속박 제재 중(${Math.ceil(shackleRem)}초 남음)에는 증명의 탑에 입장할 수 없습니다.`
    };
  }
  if (!isProofTowerSafeEntryMap(player.mapId, mapsById)) {
    return {
      ok: false,
      code: 'NOT_IN_SAFE_TOWN',
      msg: '[속삭임 섬] 안전지대에서만 증명의 탑 결투 성단에 입장할 수 있습니다.'
    };
  }
  const prog = sanitizeProofTowerProgress(player.proofTower);
  if (!isProofTowerStageUnlocked(spec.stage, prog.highestStage)) {
    return {
      ok: false,
      code: 'STAGE_LOCKED',
      msg: `이전 ${spec.stage - 1}단계를 먼저 돌파해야 ${spec.stage}단계에 도전할 수 있습니다.`
    };
  }
  return {
    ok: true,
    code: 'READY',
    stageSpec: spec,
    progress: prog
  };
}

/**
 * 선택한 단계 대비 현재 캐릭터의 실전 돌파 예상 진단 (DPS 타임어택 & 초당 생존 압박 동시 분석)
 */
export function evaluateProofTowerReadiness(stageNumberOrSpec, derivedStats = null, player = null) {
  const spec =
    typeof stageNumberOrSpec === 'object' && stageNumberOrSpec
      ? stageNumberOrSpec
      : getProofTowerStageSpec(stageNumberOrSpec);
  if (!spec) return null;

  const atk = Math.max(1, Number(derivedStats?.atk ?? player?.atk ?? 40));
  const def = Math.max(0, Number(derivedStats?.def ?? player?.def ?? 10));
  const maxHp = Math.max(100, Number(derivedStats?.maxHp ?? player?.maxHp ?? 400));
  const attacksPerSec = Math.max(0.8, Number(derivedStats?.attacksPerSec || 1.8));
  const crit = Math.max(0, Math.min(0.8, Number(derivedStats?.crit ?? 0.15)));
  const critDmgBonus = Math.max(0, Number(derivedStats?.critDamageBonus ?? 0));
  const doubleHit = Math.max(0, Math.min(0.65, Number(derivedStats?.doubleHitChance ?? 0)));
  const swingMult = Math.max(0.75, Number(derivedStats?.swingPowerMult ?? 1.0));
  const lifeOnHit = Math.max(0, Number(derivedStats?.lifeOnHit ?? 0));
  const potionHealBonus = Math.max(0, Number(derivedStats?.talentModifiers?.potionHealBonus ?? 0));

  const critFactor = 1 + crit * (0.6 + critDmgBonus);
  const doubleFactor = 1 + doubleHit * 0.75;
  const skillFactor = 1.24; // 스킬·동행 가산 계수
  const rawOffensePerSec = atk * swingMult * attacksPerSec * critFactor * doubleFactor * skillFactor * 0.96;

  let wave1TotalHp = 0;
  let wave1WeightedTime = 0;
  for (const m of spec.wave1) {
    const totalM = m.hp * m.count;
    wave1TotalHp += totalM;
    const mit = calcArmorMitigation(m.def, DEFENSE_CONSTANT);
    const dpsVsMob = Math.max(1, rawOffensePerSec * mit);
    wave1WeightedTime += totalM / dpsVsMob;
  }

  const boss = spec.wave2.boss;
  let escortHp = 0;
  let escortTime = 0;
  let escortRawDps = 0;
  for (const esc of spec.wave2.escorts || []) {
    const totalE = esc.hp * esc.count;
    escortHp += totalE;
    const mit = calcArmorMitigation(esc.def, DEFENSE_CONSTANT);
    escortTime += totalE / Math.max(1, rawOffensePerSec * mit);
    escortRawDps += (esc.atk * esc.count) / Math.max(0.5, esc.attackInterval || 1.0);
  }

  const bossMit = calcArmorMitigation(boss.def, DEFENSE_CONSTANT);
  const dpsVsBoss = Math.max(1, rawOffensePerSec * bossMit);
  const bossTime = boss.hp / dpsVsBoss;
  const movementAndDodgeOverheadSec = 7.5;
  const estimatedClearSec = Math.round((wave1WeightedTime + escortTime + bossTime + movementAndDodgeOverheadSec) * 10) / 10;

  const playerMit = calcArmorMitigation(def, DEFENSE_CONSTANT);
  const avgEvadeFactor = player?.classId === 'dark' ? 0.78 : 0.9;
  const bossWaveIncomingDps = Math.round(
    ((boss.atk / Math.max(0.5, boss.attackInterval || 1.0)) + escortRawDps) * playerMit * avgEvadeFactor
  );
  const bossSingleTelegraphDmg = Math.round(
    boss.atk * playerMit * 2.15 * (1 - Math.min(0.35, Number(derivedStats?.bossTelegraphReduction || 0)))
  );
  const maxPotionHps = Math.round((180 * (1 + potionHealBonus)) / 0.55 + lifeOnHit * attacksPerSec);

  const timeRatio = estimatedClearSec / spec.timeLimitSec;
  const sustainRatio = bossWaveIncomingDps / Math.max(1, maxPotionHps);

  let grade = 'safe';
  let label = '안정 돌파 가능';
  let summary = `예상 격파 약 ${Math.ceil(estimatedClearSec)}초 (제한 ${spec.timeLimitSec}초) · 회복 여유 충분`;

  if (timeRatio > 1.25 || sustainRatio > 1.22 || bossSingleTelegraphDmg >= maxHp * 0.85) {
    grade = 'impossible';
    label = '격파 불가 경고 (초월 스펙 요구)';
    const reasons = [];
    if (timeRatio > 1.0) {
      reasons.push(`예상 ${Math.ceil(estimatedClearSec)}초로 제한 ${spec.timeLimitSec}초 타임오버`);
    }
    if (sustainRatio > 1.0) {
      reasons.push(`초당 예상 피격(${bossWaveIncomingDps})이 물약 회복 한계(${maxPotionHps}/s) 초과`);
    }
    summary = reasons.join(' · ') || '10슬롯 고강화·전투 감정·장비 도감 추가 성장이 필요합니다.';
  } else if (timeRatio > 0.96 || sustainRatio > 0.92) {
    grade = 'extreme';
    label = '극한 사투 (풀도핑·장판 회피 필수)';
    summary = `예상 ${Math.ceil(estimatedClearSec)}초 / ${spec.timeLimitSec}초 · 초당 압박 ${bossWaveIncomingDps} (회복 한계 ${maxPotionHps}/s)`;
  } else if (timeRatio > 0.72 || sustainRatio > 0.65) {
    grade = 'challenge';
    label = '도전 적정 (컨트롤 권장)';
    summary = `예상 ${Math.ceil(estimatedClearSec)}초 / ${spec.timeLimitSec}초 · 예고 장판(${bossSingleTelegraphDmg} 피해) 회피 주의`;
  }

  return {
    stage: spec.stage,
    grade,
    label,
    summary,
    totalStageHp: wave1TotalHp + escortHp + boss.hp,
    estimatedClearSec,
    timeLimitSec: spec.timeLimitSec,
    dpsVsBoss: Math.round(dpsVsBoss),
    bossWaveIncomingDps,
    bossSingleTelegraphDmg,
    maxPotionHps
  };
}

export function formatProofTowerDuration(ms) {
  const n = Math.floor(Number(ms) || 0);
  if (n <= 0) return '-';
  const sec = (n / 1000).toFixed(2);
  return `${sec}초`;
}

/**
 * 증명의 탑 전용 28x28 석조 결투 성단 맵 정의 (data/maps.json 12개 정규 오픈필드 불변 보호용)
 */
export function createProofTowerMapDefinition() {
  return {
    id: PROOF_TOWER_MAP_ID,
    name: PROOF_TOWER_NAME,
    type: 'dungeon',
    tileset: 'sanctuary_citadel',
    width: 28,
    height: 28,
    safe: false,
    warZone: false,
    hasBoss: false,
    isProofTower: true,
    monsterSyncMode: 'local',
    recommendedLevel: 'Lv.20~60 (1~20단계)',
    spawnX: 14.0,
    spawnY: 20.5,
    plazaBounds: {
      minX: 6,
      maxX: 22,
      minY: 6,
      maxY: 22
    },
    altar: {
      x: 14.0,
      y: 12.5,
      radius: 3.2,
      name: '증명의 심판 성단'
    },
    seed: 772020,
    bgm: 'boss',
    ambient: 'dungeon_echo',
    props: [
      { type: 'torch', x: 9.0, y: 8.5, radius: 0.35 },
      { type: 'torch', x: 19.0, y: 8.5, radius: 0.35 },
      { type: 'torch', x: 9.0, y: 17.5, radius: 0.35 },
      { type: 'torch', x: 19.0, y: 17.5, radius: 0.35 },
      { type: 'ruin_pillar', x: 7.5, y: 12.5, radius: 0.55 },
      { type: 'ruin_pillar', x: 20.5, y: 12.5, radius: 0.55 }
    ],
    npcs: [],
    spawns: [],
    portals: []
  };
}
