/* ==========================================================================
   proofTower.js - [Phase C23 / C36] 증명의 탑 (1~40단계 도전 던전 · 심층 21~40층 & 주간 변칙 어픽스 시즌제 · 주간 정산 · 랭킹) 순수 규칙 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 각 단계는 [웨이브 1: 전위 결사대] 격파 후 [웨이브 2: 단계 수문장(+정예 호위)]이 강림하는
     실시간 제한시간 타임어택 솔로 결투 성단으로 진행된다.
   - 밸런스 및 시즌제 기준:
     * 1~20단계 (표층~초월 증명): Lv.20~60 도전 구간 (변칙 어픽스 미적용 · C23 결정론 100% 보존)
     * 21~40단계 (심층 I~IV): Lv.60 + 20단계 돌파 영웅 전용 엔드게임 심층 구간.
       고대 유물 각인(40단계) 및 10-슬롯 장비 각성(★50성) 성장 단계에 맞춰 설계되었으며,
       7일 UTC 에포크(`ptw_<idx>`)마다 자동 순환하는 6종 [주간 변칙 어픽스 시즌]의 위협과 축복이 실시간 적용된다.
   ========================================================================== */

import { DEFENSE_CONSTANT, calcArmorMitigation } from './rules.js';

export const PROOF_TOWER_MAP_ID = 'proof_tower';
export const PROOF_TOWER_NAME = '증명의 탑';
export const PROOF_TOWER_MIN_STAGE = 1;
export const PROOF_TOWER_BASE_MAX_STAGE = 20;
export const PROOF_TOWER_DEEP_MIN_STAGE = 21;
export const PROOF_TOWER_MAX_STAGE = 40;
export const PROOF_TOWER_MIN_LEVEL = 20;
export const PROOF_TOWER_DEEP_MIN_LEVEL = 60;
export const PROOF_TOWER_WEEK_SEC = 7 * 86400; // 604,800s (UTC epoch 7일 결정론 주기)
export const PROOF_TOWER_WEEK_MS = PROOF_TOWER_WEEK_SEC * 1000;
export const PROOF_TOWER_MIN_VALID_CLEAR_MS = 2500;
export const PROOF_TOWER_DEEP_REPEAT_BONUS_MULT = 1.25;

export const PROOF_TOWER_ENTRY_SAFE_MAPS = Object.freeze(
  new Set(['whisper_isle', 'village'])
);

export const PROOF_TOWER_TIER_BANDS = Object.freeze([
  Object.freeze({ id: 'bronze', minStage: 1, maxStage: 5, label: '강철 증명 (1~5단계)', shortLabel: '1~5 강철', color: '#cbd5e1', isDeep: false }),
  Object.freeze({ id: 'crimson', minStage: 6, maxStage: 10, label: '심연 증명 (6~10단계)', shortLabel: '6~10 심연', color: '#60a5fa', isDeep: false }),
  Object.freeze({ id: 'wyrm', minStage: 11, maxStage: 15, label: '고룡 증명 (11~15단계)', shortLabel: '11~15 고룡', color: '#c084fc', isDeep: false }),
  Object.freeze({ id: 'apex', minStage: 16, maxStage: 20, label: '초월 증명 (16~20단계)', shortLabel: '16~20 초월', color: '#fbbf24', isDeep: false }),
  Object.freeze({ id: 'deep_iron', minStage: 21, maxStage: 25, label: '심층 I · 칠흑 성단 (21~25단계)', shortLabel: '21~25 칠흑', color: '#38bdf8', isDeep: true }),
  Object.freeze({ id: 'deep_blood', minStage: 26, maxStage: 30, label: '심층 II · 혈염 성단 (26~30단계)', shortLabel: '26~30 혈염', color: '#f43f5e', isDeep: true }),
  Object.freeze({ id: 'deep_void', minStage: 31, maxStage: 35, label: '심층 III · 공허 성단 (31~35단계)', shortLabel: '31~35 공허', color: '#a855f7', isDeep: true }),
  Object.freeze({ id: 'deep_eternal', minStage: 36, maxStage: 40, label: '심층 IV · 신화 심연 (36~40단계)', shortLabel: '36~40 신화', color: '#f59e0b', isDeep: true })
]);

function freezeSeasonModifiers(mods = {}) {
  return Object.freeze({
    mobHpMult: Number(mods.mobHpMult ?? 1.0),
    mobAtkMult: Number(mods.mobAtkMult ?? 1.0),
    mobDefMult: Number(mods.mobDefMult ?? 1.0),
    mobSpeedMult: Number(mods.mobSpeedMult ?? 1.0),
    mobAttackIntervalMult: Number(mods.mobAttackIntervalMult ?? 1.0),
    bossPatternCooldownMult: Number(mods.bossPatternCooldownMult ?? 1.0),
    telegraphDamageTakenMult: Number(mods.telegraphDamageTakenMult ?? 1.0),
    normalHitTakenMult: Number(mods.normalHitTakenMult ?? 1.0),
    potionHealMult: Number(mods.potionHealMult ?? 1.0),
    timeLimitMult: Number(mods.timeLimitMult ?? 1.0),
    playerDamageMult: Number(mods.playerDamageMult ?? 1.0),
    playerSkillDamageMult: Number(mods.playerSkillDamageMult ?? 1.0),
    vsBossDamageMult: Number(mods.vsBossDamageMult ?? 1.0),
    executeLowHpMult: Number(mods.executeLowHpMult ?? 1.0),
    executeThresholdPct: Number(mods.executeThresholdPct ?? 0),
    bonusCritRate: Number(mods.bonusCritRate ?? 0),
    bonusCritDamage: Number(mods.bonusCritDamage ?? 0),
    bonusLifeOnHit: Math.max(0, Math.floor(Number(mods.bonusLifeOnHit ?? 0))),
    bonusMpRegen: Math.max(0, Math.floor(Number(mods.bonusMpRegen ?? 0))),
    playerMoveSpeedMult: Number(mods.playerMoveSpeedMult ?? 1.0),
    skillCooldownMult: Number(mods.skillCooldownMult ?? 1.0)
  });
}

/**
 * [Phase C36] 패킷 0건 결정론적 6종 주간 변칙 어픽스 시즌 카탈로그 (심층 21~40단계 전용)
 * - weekIndex = floor(nowMs / 604800000) 기준 `weekIndex % 6` 으로 서버(SQL)와 클라이언트가 1:1 일치한다.
 */
export const PROOF_TOWER_WEEKLY_AFFIX_SEASONS = Object.freeze([
  Object.freeze({
    index: 0,
    id: 'season_blood_eclipse',
    name: '선혈의 개기식',
    shortName: '선혈 개기식',
    accentColor: '#f43f5e',
    hazardSummary: '심층 적 공격력 +10% · 이동속도 +8%',
    boonSummary: '영웅 적중 시 생명력 흡수 +14 · 치명타 피해 +15%p',
    tacticalTip: '공격속도와 치명타 세팅을 높여 거센 적의 맹공을 연속 타격 흡혈로 맞받아치세요.',
    modifiers: freezeSeasonModifiers({
      mobAtkMult: 1.1,
      mobSpeedMult: 1.08,
      bonusLifeOnHit: 14,
      bonusCritDamage: 0.15
    })
  }),
  Object.freeze({
    index: 1,
    id: 'season_iron_bulwark',
    name: '강철 성벽의 시련',
    shortName: '강철 성벽',
    accentColor: '#60a5fa',
    hazardSummary: '심층 적 방어력 +14%',
    boonSummary: '영웅 모든 액티브·비전 스킬 피해 +22% · 초당 MP 자연회복 +4',
    tacticalTip: '두꺼운 장갑으로 평타 효율이 감소하므로 고계수 공격 스킬과 비전 각인서 궁극기를 적극 순환하세요.',
    modifiers: freezeSeasonModifiers({
      mobDefMult: 1.14,
      playerSkillDamageMult: 1.22,
      bonusMpRegen: 4
    })
  }),
  Object.freeze({
    index: 2,
    id: 'season_cataclysm_brand',
    name: '대재앙의 낙인',
    shortName: '대재앙 낙인',
    accentColor: '#fb923c',
    hazardSummary: '수문장 예고 장판 피해 +22% · 장판 재사용 대기 -12%',
    boonSummary: '영웅 모든 공격 피해 +14% · 이동속도 +8%',
    tacticalTip: '수문장의 장판 주기가 빨라집니다. 기동성 보너스와 수동 이탈 조작으로 장판을 피하며 화력을 집중하세요.',
    modifiers: freezeSeasonModifiers({
      telegraphDamageTakenMult: 1.22,
      bossPatternCooldownMult: 0.88,
      playerDamageMult: 1.14,
      playerMoveSpeedMult: 1.08
    })
  }),
  Object.freeze({
    index: 3,
    id: 'season_void_drought',
    name: '공허의 갈증',
    shortName: '공허의 갈증',
    accentColor: '#c084fc',
    hazardSummary: '심층 내 회복 물약 회복량 -25%',
    boonSummary: '영웅 스킬 재사용 대기시간 -20% · 적 일반 타격 피해 -10%',
    tacticalTip: '물약 회복이 억제되는 대신 스킬 회전율이 크게 오릅니다. 생존기·보호막·회피·치유와 흡혈 각인을 활용하세요.',
    modifiers: freezeSeasonModifiers({
      potionHealMult: 0.75,
      skillCooldownMult: 0.8,
      normalHitTakenMult: 0.9
    })
  }),
  Object.freeze({
    index: 4,
    id: 'season_ashen_frenzy',
    name: '잿빛 광란의 밤',
    shortName: '잿빛 광란',
    accentColor: '#facc15',
    hazardSummary: '심층 적 최대 체력 +12% · 적 공격속도 +10%',
    boonSummary: '영웅 치명타 확률 +10%p · 대 수문장 추가 피해 +12%',
    tacticalTip: '강인해진 수문장을 상대로 치명타 확률 보너스와 대 보스 증폭을 살려 단숨에 수문장을 제압하세요.',
    modifiers: freezeSeasonModifiers({
      mobHpMult: 1.12,
      mobAttackIntervalMult: 0.9,
      bonusCritRate: 0.1,
      vsBossDamageMult: 1.12
    })
  }),
  Object.freeze({
    index: 5,
    id: 'season_executioner_hourglass',
    name: '집행관의 모래시계',
    shortName: '집행 모래시계',
    accentColor: '#2dd4bf',
    hazardSummary: '심층 제한시간 -10% 단축 · 적 이동속도 +6%',
    boonSummary: '영웅 모든 공격 피해 +18% · 체력 40% 이하 적 처형 피해 +20%',
    tacticalTip: '제한시간이 짧은 단기 결전 시즌입니다. 1웨이브를 광역으로 압축 정리하고 수문장 후반 체력을 폭발적으로 처형하세요.',
    modifiers: freezeSeasonModifiers({
      timeLimitMult: 0.9,
      mobSpeedMult: 1.06,
      playerDamageMult: 1.18,
      executeLowHpMult: 1.2,
      executeThresholdPct: 0.4
    })
  })
]);

export const PROOF_TOWER_SEASONS_BY_ID = Object.freeze(
  Object.fromEntries(PROOF_TOWER_WEEKLY_AFFIX_SEASONS.map((s) => [s.id, s]))
);

/**
 * 매주 변칙 시즌마다 심층 관문(25 / 30 / 35 / 40단계)을 해당 주차에 처음 돌파할 때 지급되는 시즌 정복 보너스
 * (영구 최초 돌파 보상과 별개로 매주 새 시즌마다 1회씩 추가 획득 가능 · SQL api_proof_tower_complete 1:1 일치)
 */
export const PROOF_TOWER_SEASON_GATE_STAGES = Object.freeze([25, 30, 35, 40]);
export const PROOF_TOWER_SEASON_GATE_REWARDS = Object.freeze({
  25: Object.freeze({
    stage: 25,
    label: '심층 I 시즌 관문 (25층)',
    cronia: 80000,
    items: Object.freeze([{ itemId: 'bound_abyss_crystal', qty: 6, bound: true }])
  }),
  30: Object.freeze({
    stage: 30,
    label: '심층 II 시즌 관문 (30층)',
    cronia: 120000,
    items: Object.freeze([
      { itemId: 'bound_abyss_crystal', qty: 8, bound: true },
      { itemId: 'arcane_leap_scroll', qty: 1, bound: false }
    ])
  }),
  35: Object.freeze({
    stage: 35,
    label: '심층 III 시즌 관문 (35층)',
    cronia: 170000,
    items: Object.freeze([
      { itemId: 'bound_abyss_crystal', qty: 10, bound: true },
      { itemId: 'arcane_leap_scroll', qty: 1, bound: false },
      { itemId: 'black_wyrm_scale', qty: 3, bound: false }
    ])
  }),
  40: Object.freeze({
    stage: 40,
    label: '심층 IV 시즌 정점 (40층)',
    cronia: 250000,
    items: Object.freeze([
      { itemId: 'bound_abyss_crystal', qty: 15, bound: true },
      { itemId: 'arcane_leap_scroll', qty: 2, bound: false },
      { itemId: 'archwyrm_flame_heart', qty: 1, bound: false }
    ])
  })
});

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
  }),

  // ---------------- 21 ~ 25단계 (심층 I · 칠흑 성단: Lv.60 고대 유물·각성 입문) ----------------
  Object.freeze({
    stage: 21,
    tierId: 'deep_iron',
    title: '심층 개방 — 칠흑 성단의 문지기',
    wardenTitle: '21단계 심층 수문장 칠흑 거신 크로노가드',
    recommendedLevel: 60,
    recommendedPowerScore: 16400,
    timeLimitSec: 120,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '칠흑 성단 중갑병',
        count: 3,
        level: 60,
        hp: 4600,
        atk: 1780,
        def: 490,
        speed: 3.0,
        attackRange: 1.95,
        attackInterval: 0.92,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '칠흑 거신 크로노가드',
        level: 60,
        hp: 46000,
        atk: 6080,
        def: 565,
        speed: 3.05,
        attackRange: 2.45,
        attackInterval: 0.85,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s21_beam',
            name: '칠흑 성단 파멸포',
            shape: 'line',
            anchor: 'self',
            width: 3.1,
            length: 8.6,
            windupSec: 0.98,
            cooldownSec: 7.4,
            damageMultiplier: 2.24
          },
          {
            id: 'pt_s21_rings',
            name: '칠흑 3중 봉인진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.45,
            multiCount: 3,
            multiSpreadRadius: 3.3,
            windupSec: 1.0,
            cooldownSec: 8.4,
            damageMultiplier: 2.18
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_sentinel',
          name: '칠흑 친위 파수병',
          count: 1,
          level: 60,
          hp: 4600,
          atk: 1320,
          def: 485,
          speed: 2.95,
          attackRange: 1.9,
          attackInterval: 0.96,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      310000,
      [
        { itemId: 'bound_abyss_crystal', qty: 18 },
        { itemId: 'black_wyrm_scale', qty: 4 }
      ],
      21500
    )
  }),

  Object.freeze({
    stage: 22,
    tierId: 'deep_iron',
    title: '칠흑의 증명 — 망령 기병단장',
    wardenTitle: '22단계 심층 수문장 칠흑 기병단장 벨라도르',
    recommendedLevel: 60,
    recommendedPowerScore: 16800,
    timeLimitSec: 120,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ossified_lancer',
        name: '칠흑 골각 돌격기병',
        count: 3,
        level: 60,
        hp: 4650,
        atk: 1820,
        def: 495,
        speed: 3.04,
        attackRange: 1.95,
        attackInterval: 0.92,
        tags: ['undead', 'construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ossuary_warden_morga',
        name: '칠흑 기병단장 벨라도르',
        level: 60,
        hp: 46500,
        atk: 6200,
        def: 569,
        speed: 3.06,
        attackRange: 2.45,
        attackInterval: 0.85,
        tags: ['undead', 'construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s22_charge',
            name: '칠흑 창기병 일제 관통',
            shape: 'line',
            anchor: 'self',
            width: 3.15,
            length: 8.6,
            windupSec: 0.98,
            cooldownSec: 7.4,
            damageMultiplier: 2.25
          },
          {
            id: 'pt_s22_cleave',
            name: '망령 반월 중참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.3,
            angleDeg: 112,
            windupSec: 0.98,
            cooldownSec: 8.3,
            damageMultiplier: 2.2
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'crypt_pike_skeleton',
          name: '칠흑 중창 호위병',
          count: 1,
          level: 60,
          hp: 4700,
          atk: 1350,
          def: 490,
          speed: 2.96,
          attackRange: 1.9,
          attackInterval: 0.96,
          tags: ['undead']
        })
      ])
    }),
    reward: freezeReward(
      340000,
      [
        { itemId: 'blessed_scroll', qty: 4 },
        { itemId: 'abyssal_bone_shard', qty: 6 }
      ],
      23000
    )
  }),

  Object.freeze({
    stage: 23,
    tierId: 'deep_iron',
    title: '흑뢰의 심층 — 폭풍의 재판관',
    wardenTitle: '23단계 심층 수문장 흑뢰 재판관 테스카',
    recommendedLevel: 60,
    recommendedPowerScore: 17100,
    timeLimitSec: 120,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_storm_sorcerer',
        name: '칠흑 흑뢰 집행술사',
        count: 3,
        level: 60,
        hp: 4700,
        atk: 1860,
        def: 500,
        speed: 3.02,
        attackRange: 4.5,
        attackInterval: 0.94,
        tags: ['humanoid', 'undead']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '흑뢰 재판관 테스카',
        level: 60,
        hp: 47000,
        atk: 6320,
        def: 573,
        speed: 3.07,
        attackRange: 2.45,
        attackInterval: 0.85,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s23_storm',
            name: '흑뢰 4중 낙뢰진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.45,
            multiCount: 4,
            multiSpreadRadius: 3.35,
            windupSec: 0.98,
            cooldownSec: 8.0,
            damageMultiplier: 2.24
          },
          {
            id: 'pt_s23_lance',
            name: '직선 뇌전 심판포',
            shape: 'line',
            anchor: 'self',
            width: 3.15,
            length: 8.7,
            windupSec: 0.96,
            cooldownSec: 7.4,
            damageMultiplier: 2.26
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_arc_priest',
          name: '흑뢰 보좌 사제',
          count: 1,
          level: 60,
          hp: 4750,
          atk: 1380,
          def: 495,
          speed: 2.95,
          attackRange: 4.5,
          attackInterval: 0.98,
          tags: ['humanoid']
        })
      ])
    }),
    reward: freezeReward(
      370000,
      [
        { itemId: 'arcane_leap_scroll', qty: 2 },
        { itemId: 'ancient_dragon_relic', qty: 6 }
      ],
      24500
    )
  }),

  Object.freeze({
    stage: 24,
    tierId: 'deep_iron',
    title: '현무의 심층 — 거각 파쇄왕',
    wardenTitle: '24단계 심층 수문장 현무 파쇄왕 바르가트',
    recommendedLevel: 60,
    recommendedPowerScore: 17500,
    timeLimitSec: 120,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'crag_horn_crusher',
        name: '칠흑 거각 분쇄수',
        count: 3,
        level: 60,
        hp: 4750,
        atk: 1900,
        def: 505,
        speed: 3.05,
        attackRange: 1.95,
        attackInterval: 0.92,
        tags: ['beast']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'black_scale_overlord',
        name: '현무 파쇄왕 바르가트',
        level: 60,
        hp: 47600,
        atk: 6440,
        def: 578,
        speed: 3.08,
        attackRange: 2.45,
        attackInterval: 0.85,
        tags: ['beast', 'fire'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s24_quake',
            name: '대지 붕괴 원형진',
            shape: 'circle',
            anchor: 'self',
            radius: 3.25,
            windupSec: 0.96,
            cooldownSec: 7.4,
            damageMultiplier: 2.26
          },
          {
            id: 'pt_s24_breath',
            name: '현무 열파 브레스',
            shape: 'line',
            anchor: 'self',
            width: 3.15,
            length: 8.6,
            windupSec: 0.98,
            cooldownSec: 8.2,
            damageMultiplier: 2.24,
            fxStyle: 'flame_breath'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'abyss_iron_guard',
          name: '현무 철갑 파수병',
          count: 1,
          level: 60,
          hp: 4800,
          atk: 1410,
          def: 500,
          speed: 2.96,
          attackRange: 1.95,
          attackInterval: 0.96,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      400000,
      [
        { itemId: 'bound_abyss_crystal', qty: 22 },
        { itemId: 'black_wyrm_scale', qty: 6 }
      ],
      26000
    )
  }),

  Object.freeze({
    stage: 25,
    tierId: 'deep_iron',
    title: '심층 I 관문 — 칠흑의 패주 노크투른',
    wardenTitle: '25단계 관문 수문장 칠흑의 패주 노크투른',
    recommendedLevel: 60,
    recommendedPowerScore: 17900,
    timeLimitSec: 125,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '노크투른의 칠흑 근위병',
        count: 2,
        level: 60,
        hp: 4600,
        atk: 1940,
        def: 510,
        speed: 3.06,
        attackRange: 1.95,
        attackInterval: 0.92,
        tags: ['construct']
      }),
      freezeMobSpec({
        baseMonsterId: 'void_necromancer',
        name: '노크투른의 암흑 사제',
        count: 2,
        level: 60,
        hp: 4400,
        atk: 1880,
        def: 502,
        speed: 3.02,
        attackRange: 4.5,
        attackInterval: 0.94,
        tags: ['undead']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '칠흑의 패주 노크투른',
        level: 60,
        hp: 48500,
        atk: 6580,
        def: 583,
        speed: 3.1,
        attackRange: 2.48,
        attackInterval: 0.85,
        tags: ['demon', 'construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s25_ray',
            name: '칠흑 개기식 단죄포',
            shape: 'line',
            anchor: 'self',
            width: 3.2,
            length: 8.8,
            windupSec: 0.96,
            cooldownSec: 7.3,
            damageMultiplier: 2.28
          },
          {
            id: 'pt_s25_seals',
            name: '칠흑 4중 침식성인',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 4,
            multiSpreadRadius: 3.35,
            windupSec: 0.98,
            cooldownSec: 8.1,
            damageMultiplier: 2.24,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_sentinel',
          name: '노크투른의 성단 집행병',
          count: 1,
          level: 60,
          hp: 5200,
          atk: 1450,
          def: 505,
          speed: 2.98,
          attackRange: 1.95,
          attackInterval: 0.98,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      460000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 2 },
        { itemId: 'arcane_leap_scroll', qty: 3 },
        { itemId: 'bound_abyss_crystal', qty: 26 }
      ],
      28000
    )
  }),

  // ---------------- 26 ~ 30단계 (심층 II · 혈염 성단: 유물 중반 · 장비 각성 ★2~3성) ----------------
  Object.freeze({
    stage: 26,
    tierId: 'deep_blood',
    title: '혈염 개방 — 선혈의 처형장',
    wardenTitle: '26단계 심층 수문장 혈염 단두왕 모르그림',
    recommendedLevel: 60,
    recommendedPowerScore: 18300,
    timeLimitSec: 130,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'bloodstone_executor',
        name: '혈염 성단 처형관',
        count: 3,
        level: 60,
        hp: 4850,
        atk: 1980,
        def: 515,
        speed: 3.06,
        attackRange: 1.95,
        attackInterval: 0.92,
        tags: ['demon']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ember_tomb_lord',
        name: '혈염 단두왕 모르그림',
        level: 60,
        hp: 49000,
        atk: 6700,
        def: 587,
        speed: 3.1,
        attackRange: 2.48,
        attackInterval: 0.85,
        tags: ['demon', 'fire'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s26_cleave',
            name: '선혈의 대단두참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.4,
            angleDeg: 115,
            windupSec: 0.95,
            cooldownSec: 7.3,
            damageMultiplier: 2.28
          },
          {
            id: 'pt_s26_pillars',
            name: '혈염 3분화구 분출',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 3,
            multiSpreadRadius: 3.3,
            windupSec: 0.98,
            cooldownSec: 8.1,
            damageMultiplier: 2.25,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'bloodstone_executor',
          name: '혈염 호위 집행자',
          count: 1,
          level: 60,
          hp: 4900,
          atk: 1480,
          def: 510,
          speed: 3.0,
          attackRange: 1.9,
          attackInterval: 0.96,
          tags: ['demon']
        })
      ])
    }),
    reward: freezeReward(
      490000,
      [
        { itemId: 'blessed_scroll', qty: 5 },
        { itemId: 'hellfire_ember', qty: 10 }
      ],
      29500
    )
  }),

  Object.freeze({
    stage: 27,
    tierId: 'deep_blood',
    title: '업화의 심층 — 화염 비수 여제',
    wardenTitle: '27단계 심층 수문장 홍련 비수왕 파이로니스',
    recommendedLevel: 60,
    recommendedPowerScore: 18700,
    timeLimitSec: 130,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '혈염 업화 비수',
        count: 3,
        level: 60,
        hp: 4900,
        atk: 2040,
        def: 520,
        speed: 3.08,
        attackRange: 4.3,
        attackInterval: 0.92,
        tags: ['fire', 'beast']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'black_scale_overlord',
        name: '홍련 비수왕 파이로니스',
        level: 60,
        hp: 49600,
        atk: 6820,
        def: 591,
        speed: 3.11,
        attackRange: 2.48,
        attackInterval: 0.85,
        tags: ['fire', 'beast'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s27_breath',
            name: '홍련 직선 소각포',
            shape: 'line',
            anchor: 'self',
            width: 3.2,
            length: 8.8,
            windupSec: 0.95,
            cooldownSec: 7.2,
            damageMultiplier: 2.3,
            fxStyle: 'flame_breath'
          },
          {
            id: 'pt_s27_eruption',
            name: '홍련 4연쇄 화염진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 4,
            multiSpreadRadius: 3.35,
            windupSec: 0.97,
            cooldownSec: 8.0,
            damageMultiplier: 2.26,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'flame_imp',
          name: '홍련 상급 화염령',
          count: 1,
          level: 60,
          hp: 5000,
          atk: 1520,
          def: 515,
          speed: 3.0,
          attackRange: 4.2,
          attackInterval: 0.98,
          tags: ['fire', 'demon']
        })
      ])
    }),
    reward: freezeReward(
      525000,
      [
        { itemId: 'bound_abyss_crystal', qty: 26 },
        { itemId: 'abyssal_bone_shard', qty: 8 }
      ],
      31000
    )
  }),

  Object.freeze({
    stage: 28,
    tierId: 'deep_blood',
    title: '성혈의 심층 — 타락한 성물 집정관',
    wardenTitle: '28단계 심층 수문장 혈광 집정관 세라피온',
    recommendedLevel: 60,
    recommendedPowerScore: 19100,
    timeLimitSec: 130,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'sanctuary_sentinel',
        name: '혈광 성단 철갑병',
        count: 3,
        level: 60,
        hp: 4950,
        atk: 2100,
        def: 525,
        speed: 3.08,
        attackRange: 1.95,
        attackInterval: 0.91,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '혈광 집정관 세라피온',
        level: 60,
        hp: 50200,
        atk: 6940,
        def: 596,
        speed: 3.12,
        attackRange: 2.5,
        attackInterval: 0.85,
        tags: ['construct', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s28_beam',
            name: '혈광 성물 과부하포',
            shape: 'line',
            anchor: 'self',
            width: 3.2,
            length: 8.8,
            windupSec: 0.95,
            cooldownSec: 7.2,
            damageMultiplier: 2.31
          },
          {
            id: 'pt_s28_nova',
            name: '혈광 중심 파쇄 폭발',
            shape: 'circle',
            anchor: 'self',
            radius: 3.35,
            windupSec: 0.96,
            cooldownSec: 8.0,
            damageMultiplier: 2.27
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_arc_priest',
          name: '혈광 의식 사제',
          count: 1,
          level: 60,
          hp: 5100,
          atk: 1550,
          def: 520,
          speed: 3.0,
          attackRange: 4.5,
          attackInterval: 0.98,
          tags: ['humanoid']
        })
      ])
    }),
    reward: freezeReward(
      560000,
      [
        { itemId: 'arcane_leap_scroll', qty: 3 },
        { itemId: 'black_wyrm_scale', qty: 7 }
      ],
      32500
    )
  }),

  Object.freeze({
    stage: 29,
    tierId: 'deep_blood',
    title: '사령의 심층 — 백골 대공의 옥좌',
    wardenTitle: '29단계 심층 수문장 혈골 대공 네크로시온',
    recommendedLevel: 60,
    recommendedPowerScore: 19500,
    timeLimitSec: 130,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'ash_necromancer',
        name: '혈골 고위 강령사',
        count: 3,
        level: 60,
        hp: 5000,
        atk: 2160,
        def: 530,
        speed: 3.08,
        attackRange: 4.5,
        attackInterval: 0.91,
        tags: ['undead']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ossuary_warden_morga',
        name: '혈골 대공 네크로시온',
        level: 60,
        hp: 50800,
        atk: 7060,
        def: 600,
        speed: 3.13,
        attackRange: 2.5,
        attackInterval: 0.85,
        tags: ['undead', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s29_scythe',
            name: '혈골 사신의 반월참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.45,
            angleDeg: 118,
            windupSec: 0.94,
            cooldownSec: 7.2,
            damageMultiplier: 2.32
          },
          {
            id: 'pt_s29_craters',
            name: '사령 4중 저주 분화구',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 4,
            multiSpreadRadius: 3.35,
            windupSec: 0.96,
            cooldownSec: 7.9,
            damageMultiplier: 2.28,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'canyon_ossified_lancer',
          name: '혈골 친위 창기병',
          count: 1,
          level: 60,
          hp: 5200,
          atk: 1580,
          def: 525,
          speed: 3.02,
          attackRange: 1.95,
          attackInterval: 0.96,
          tags: ['undead']
        })
      ])
    }),
    reward: freezeReward(
      600000,
      [
        { itemId: 'ancient_dragon_relic', qty: 8 },
        { itemId: 'bound_abyss_crystal', qty: 28 }
      ],
      34000
    )
  }),

  Object.freeze({
    stage: 30,
    tierId: 'deep_blood',
    title: '심층 II 관문 — 혈염의 고룡황 볼카나르',
    wardenTitle: '30단계 관문 수문장 혈염의 고룡황 볼카나르',
    recommendedLevel: 60,
    recommendedPowerScore: 19900,
    timeLimitSec: 135,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '볼카나르의 혈염 용기병',
        count: 2,
        level: 60,
        hp: 4900,
        atk: 2220,
        def: 535,
        speed: 3.1,
        attackRange: 4.3,
        attackInterval: 0.91,
        tags: ['fire', 'beast']
      }),
      freezeMobSpec({
        baseMonsterId: 'bloodstone_executor',
        name: '볼카나르의 혈석 근위장',
        count: 2,
        level: 60,
        hp: 4700,
        atk: 2180,
        def: 532,
        speed: 3.1,
        attackRange: 1.95,
        attackInterval: 0.91,
        tags: ['demon']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ashen_archwyrm_velkor',
        name: '혈염의 고룡황 볼카나르',
        level: 60,
        hp: 51800,
        atk: 7200,
        def: 605,
        speed: 3.14,
        attackRange: 2.52,
        attackInterval: 0.85,
        tags: ['fire', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s30_breath',
            name: '고룡황의 혈염 멸절 브레스',
            shape: 'line',
            anchor: 'self',
            width: 3.25,
            length: 8.9,
            windupSec: 0.94,
            cooldownSec: 7.1,
            damageMultiplier: 2.34,
            fxStyle: 'flame_breath'
          },
          {
            id: 'pt_s30_craters',
            name: '혈염 4분화구 대폭발',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 4,
            multiSpreadRadius: 3.4,
            windupSec: 0.96,
            cooldownSec: 7.8,
            damageMultiplier: 2.3,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'pt_s30_roar',
            name: '혈염 용왕 충격파',
            shape: 'cone',
            anchor: 'self',
            radius: 4.5,
            angleDeg: 118,
            windupSec: 0.94,
            cooldownSec: 8.4,
            damageMultiplier: 2.26
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'abyss_iron_guard',
          name: '고룡황의 흑철 수호병',
          count: 2,
          level: 60,
          hp: 4500,
          atk: 1520,
          def: 530,
          speed: 3.04,
          attackRange: 1.95,
          attackInterval: 0.96,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      680000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 3 },
        { itemId: 'arcane_leap_scroll', qty: 4 },
        { itemId: 'bound_abyss_crystal', qty: 32 }
      ],
      36000
    )
  }),

  // ---------------- 31 ~ 35단계 (심층 III · 공허 성단: 유물 고단계 · 장비 각성 ★3~4성) ----------------
  Object.freeze({
    stage: 31,
    tierId: 'deep_void',
    title: '공허 개방 — 무중력 심판소',
    wardenTitle: '31단계 심층 수문장 공허 감찰관 보이드론',
    recommendedLevel: 60,
    recommendedPowerScore: 20300,
    timeLimitSec: 140,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'void_necromancer',
        name: '공허 성단 심문사',
        count: 3,
        level: 60,
        hp: 5050,
        atk: 2260,
        def: 540,
        speed: 3.1,
        attackRange: 4.6,
        attackInterval: 0.91,
        tags: ['undead', 'demon']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '공허 감찰관 보이드론',
        level: 60,
        hp: 52300,
        atk: 7320,
        def: 609,
        speed: 3.14,
        attackRange: 2.52,
        attackInterval: 0.85,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s31_ray',
            name: '공허 왜곡 직선포',
            shape: 'line',
            anchor: 'self',
            width: 3.25,
            length: 8.9,
            windupSec: 0.94,
            cooldownSec: 7.1,
            damageMultiplier: 2.34
          },
          {
            id: 'pt_s31_rings',
            name: '공허 4중 중력장',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 4,
            multiSpreadRadius: 3.4,
            windupSec: 0.96,
            cooldownSec: 7.9,
            damageMultiplier: 2.3
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_sentinel',
          name: '공허 파수 기갑병',
          count: 1,
          level: 60,
          hp: 5300,
          atk: 1620,
          def: 535,
          speed: 3.04,
          attackRange: 1.95,
          attackInterval: 0.96,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      720000,
      [
        { itemId: 'blessed_scroll', qty: 6 },
        { itemId: 'black_wyrm_scale', qty: 8 }
      ],
      37500
    )
  }),

  Object.freeze({
    stage: 32,
    tierId: 'deep_void',
    title: '성철의 심층 — 무오의 파수 거신',
    wardenTitle: '32단계 심층 수문장 별철 거신 아스트라곤',
    recommendedLevel: 60,
    recommendedPowerScore: 20700,
    timeLimitSec: 140,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '별철 중갑 파수대',
        count: 3,
        level: 60,
        hp: 5100,
        atk: 2320,
        def: 546,
        speed: 3.1,
        attackRange: 1.95,
        attackInterval: 0.9,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ossuary_warden_morga',
        name: '별철 거신 아스트라곤',
        level: 60,
        hp: 52800,
        atk: 7440,
        def: 614,
        speed: 3.15,
        attackRange: 2.52,
        attackInterval: 0.85,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s32_slam',
            name: '별철 성단 붕괴격',
            shape: 'circle',
            anchor: 'self',
            radius: 3.4,
            windupSec: 0.94,
            cooldownSec: 7.1,
            damageMultiplier: 2.35
          },
          {
            id: 'pt_s32_beam',
            name: '아스트라 관통 광선',
            shape: 'line',
            anchor: 'self',
            width: 3.25,
            length: 8.9,
            windupSec: 0.94,
            cooldownSec: 7.8,
            damageMultiplier: 2.32
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'stone_golem',
          name: '별철 수호 골렘',
          count: 1,
          level: 60,
          hp: 5400,
          atk: 1650,
          def: 542,
          speed: 3.02,
          attackRange: 1.9,
          attackInterval: 0.97,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      760000,
      [
        { itemId: 'bound_abyss_crystal', qty: 32 },
        { itemId: 'star_iron', qty: 12 }
      ],
      39000
    )
  }),

  Object.freeze({
    stage: 33,
    tierId: 'deep_void',
    title: '심연의 단두대 — 공허 집행대장',
    wardenTitle: '33단계 심층 수문장 공허 집행대장 제노사르',
    recommendedLevel: 60,
    recommendedPowerScore: 21100,
    timeLimitSec: 140,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ossified_lancer',
        name: '공허 돌격 집행기병',
        count: 3,
        level: 60,
        hp: 5150,
        atk: 2380,
        def: 552,
        speed: 3.12,
        attackRange: 1.95,
        attackInterval: 0.9,
        tags: ['construct', 'undead']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '공허 집행대장 제노사르',
        level: 60,
        hp: 53400,
        atk: 7560,
        def: 618,
        speed: 3.16,
        attackRange: 2.52,
        attackInterval: 0.85,
        tags: ['demon', 'construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s33_cone',
            name: '공허 절단 반월참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.5,
            angleDeg: 120,
            windupSec: 0.93,
            cooldownSec: 7.0,
            damageMultiplier: 2.36
          },
          {
            id: 'pt_s33_seals',
            name: '공허 4중 소멸진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 4,
            multiSpreadRadius: 3.4,
            windupSec: 0.95,
            cooldownSec: 7.8,
            damageMultiplier: 2.32,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'bloodstone_executor',
          name: '공허 단두 친위병',
          count: 1,
          level: 60,
          hp: 5500,
          atk: 1680,
          def: 548,
          speed: 3.05,
          attackRange: 1.95,
          attackInterval: 0.96,
          tags: ['demon']
        })
      ])
    }),
    reward: freezeReward(
      805000,
      [
        { itemId: 'arcane_leap_scroll', qty: 4 },
        { itemId: 'abyssal_bone_shard', qty: 10 }
      ],
      40500
    )
  }),

  Object.freeze({
    stage: 34,
    tierId: 'deep_void',
    title: '창공의 파멸 — 공허 비룡패주',
    wardenTitle: '34단계 심층 수문장 공허 비룡패주 아크자리온',
    recommendedLevel: 60,
    recommendedPowerScore: 21500,
    timeLimitSec: 140,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '공허 비룡 선봉체',
        count: 3,
        level: 60,
        hp: 5200,
        atk: 2440,
        def: 558,
        speed: 3.12,
        attackRange: 4.4,
        attackInterval: 0.9,
        tags: ['fire', 'demon']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'black_scale_overlord',
        name: '공허 비룡패주 아크자리온',
        level: 60,
        hp: 54000,
        atk: 7680,
        def: 623,
        speed: 3.17,
        attackRange: 2.54,
        attackInterval: 0.85,
        tags: ['fire', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s34_breath',
            name: '공허 흑염 브레스',
            shape: 'line',
            anchor: 'self',
            width: 3.3,
            length: 9.0,
            windupSec: 0.93,
            cooldownSec: 7.0,
            damageMultiplier: 2.37,
            fxStyle: 'flame_breath'
          },
          {
            id: 'pt_s34_rings',
            name: '흑염 4중 파멸고리',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 4,
            multiSpreadRadius: 3.4,
            windupSec: 0.95,
            cooldownSec: 7.7,
            damageMultiplier: 2.33,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'canyon_storm_sorcerer',
          name: '비룡패주의 흑뢰 사제',
          count: 1,
          level: 60,
          hp: 5600,
          atk: 1710,
          def: 554,
          speed: 3.05,
          attackRange: 4.5,
          attackInterval: 0.97,
          tags: ['humanoid']
        })
      ])
    }),
    reward: freezeReward(
      850000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 3 },
        { itemId: 'ancient_dragon_relic', qty: 10 }
      ],
      42000
    )
  }),

  Object.freeze({
    stage: 35,
    tierId: 'deep_void',
    title: '심층 III 관문 — 공허의 대신관 아자토르',
    wardenTitle: '35단계 관문 수문장 공허의 대신관 아자토르',
    recommendedLevel: 60,
    recommendedPowerScore: 21900,
    timeLimitSec: 145,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'sanctuary_arc_priest',
        name: '아자토르의 공허 대사제',
        count: 2,
        level: 60,
        hp: 4900,
        atk: 2480,
        def: 562,
        speed: 3.12,
        attackRange: 4.6,
        attackInterval: 0.9,
        tags: ['humanoid', 'demon']
      }),
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '아자토르의 성단 근위장',
        count: 2,
        level: 60,
        hp: 5100,
        atk: 2520,
        def: 566,
        speed: 3.12,
        attackRange: 1.95,
        attackInterval: 0.9,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '공허의 대신관 아자토르',
        level: 60,
        hp: 54800,
        atk: 7820,
        def: 628,
        speed: 3.18,
        attackRange: 2.55,
        attackInterval: 0.85,
        tags: ['demon', 'construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s35_ray',
            name: '공허 대신관의 천벌포',
            shape: 'line',
            anchor: 'self',
            width: 3.3,
            length: 9.0,
            windupSec: 0.92,
            cooldownSec: 7.0,
            damageMultiplier: 2.38
          },
          {
            id: 'pt_s35_seals',
            name: '5중 공허 심판성인',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 5,
            multiSpreadRadius: 3.45,
            windupSec: 0.95,
            cooldownSec: 7.7,
            damageMultiplier: 2.34,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'pt_s35_cleave',
            name: '심연 파멸 반월참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.55,
            angleDeg: 120,
            windupSec: 0.93,
            cooldownSec: 8.2,
            damageMultiplier: 2.3
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_sentinel',
          name: '아자토르의 불멸 수호병',
          count: 2,
          level: 60,
          hp: 4800,
          atk: 1620,
          def: 560,
          speed: 3.06,
          attackRange: 1.95,
          attackInterval: 0.96,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      950000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 4 },
        { itemId: 'arcane_leap_scroll', qty: 5 },
        { itemId: 'bound_abyss_crystal', qty: 40 }
      ],
      44000
    )
  }),

  // ---------------- 36 ~ 40단계 (심층 IV · 신화 심연: 유물 40단계 · 장비 각성 ★50성 졸업 시험장) ----------------
  Object.freeze({
    stage: 36,
    tierId: 'deep_eternal',
    title: '신화 개방 — 태초 성물의 집행자',
    wardenTitle: '36단계 심층 수문장 태초 집행신 오르페온',
    recommendedLevel: 60,
    recommendedPowerScore: 22300,
    timeLimitSec: 150,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'sanctuary_sentinel',
        name: '신화 성단 금강병',
        count: 3,
        level: 60,
        hp: 5250,
        atk: 2560,
        def: 570,
        speed: 3.14,
        attackRange: 1.95,
        attackInterval: 0.9,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'sanctuary_relic_warden',
        name: '태초 집행신 오르페온',
        level: 60,
        hp: 55200,
        atk: 7940,
        def: 632,
        speed: 3.18,
        attackRange: 2.55,
        attackInterval: 0.85,
        tags: ['construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s36_beam',
            name: '태초 성광 섬멸포',
            shape: 'line',
            anchor: 'self',
            width: 3.3,
            length: 9.0,
            windupSec: 0.92,
            cooldownSec: 6.9,
            damageMultiplier: 2.38
          },
          {
            id: 'pt_s36_rings',
            name: '태초 4중 봉인 성진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 4,
            multiSpreadRadius: 3.45,
            windupSec: 0.94,
            cooldownSec: 7.7,
            damageMultiplier: 2.34
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_arc_priest',
          name: '태초 성광 사제',
          count: 2,
          level: 60,
          hp: 4850,
          atk: 1650,
          def: 566,
          speed: 3.06,
          attackRange: 4.6,
          attackInterval: 0.97,
          tags: ['humanoid']
        })
      ])
    }),
    reward: freezeReward(
      1000000,
      [
        { itemId: 'blessed_scroll', qty: 7 },
        { itemId: 'black_wyrm_scale', qty: 10 }
      ],
      45500
    )
  }),

  Object.freeze({
    stage: 37,
    tierId: 'deep_eternal',
    title: '멸절의 신화 — 종말의 철기신',
    wardenTitle: '37단계 심층 수문장 종말 철기신 발드라크',
    recommendedLevel: 60,
    recommendedPowerScore: 22600,
    timeLimitSec: 150,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '종말 철기 근위병',
        count: 3,
        level: 60,
        hp: 5300,
        atk: 2620,
        def: 575,
        speed: 3.15,
        attackRange: 1.95,
        attackInterval: 0.9,
        tags: ['construct']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ossuary_warden_morga',
        name: '종말 철기신 발드라크',
        level: 60,
        hp: 55600,
        atk: 8060,
        def: 636,
        speed: 3.19,
        attackRange: 2.55,
        attackInterval: 0.85,
        tags: ['construct', 'undead'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s37_cleave',
            name: '종말 쌍월 파쇄참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.55,
            angleDeg: 120,
            windupSec: 0.92,
            cooldownSec: 6.9,
            damageMultiplier: 2.39
          },
          {
            id: 'pt_s37_craters',
            name: '철기 5중 붕괴진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.5,
            multiCount: 5,
            multiSpreadRadius: 3.45,
            windupSec: 0.94,
            cooldownSec: 7.6,
            damageMultiplier: 2.35,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'canyon_ossified_lancer',
          name: '종말 돌격 중기병',
          count: 2,
          level: 60,
          hp: 4950,
          atk: 1680,
          def: 572,
          speed: 3.08,
          attackRange: 1.95,
          attackInterval: 0.97,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      1050000,
      [
        { itemId: 'arcane_leap_scroll', qty: 5 },
        { itemId: 'bound_abyss_crystal', qty: 42 }
      ],
      47000
    )
  }),

  Object.freeze({
    stage: 38,
    tierId: 'deep_eternal',
    title: '겁염의 신화 — 태고의 업화룡신',
    wardenTitle: '38단계 심층 수문장 태고 업화룡신 벨코라스트',
    recommendedLevel: 60,
    recommendedPowerScore: 22900,
    timeLimitSec: 150,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'canyon_ember_wing',
        name: '태고 업화룡 권속',
        count: 3,
        level: 60,
        hp: 5350,
        atk: 2680,
        def: 580,
        speed: 3.16,
        attackRange: 4.4,
        attackInterval: 0.9,
        tags: ['fire', 'demon']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ashen_archwyrm_velkor',
        name: '태고 업화룡신 벨코라스트',
        level: 60,
        hp: 56000,
        atk: 8190,
        def: 641,
        speed: 3.2,
        attackRange: 2.56,
        attackInterval: 0.85,
        tags: ['fire', 'demon'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s38_breath',
            name: '태고 겁염 파멸 브레스',
            shape: 'line',
            anchor: 'self',
            width: 3.35,
            length: 9.1,
            windupSec: 0.92,
            cooldownSec: 6.8,
            damageMultiplier: 2.4,
            fxStyle: 'flame_breath'
          },
          {
            id: 'pt_s38_craters',
            name: '태고 5분화구 대폭발',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 5,
            multiSpreadRadius: 3.5,
            windupSec: 0.94,
            cooldownSec: 7.6,
            damageMultiplier: 2.36,
            fxStyle: 'volcanic_eruption'
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'crag_horn_crusher',
          name: '업화룡신의 거각 수호수',
          count: 2,
          level: 60,
          hp: 5050,
          atk: 1710,
          def: 580,
          speed: 3.08,
          attackRange: 1.95,
          attackInterval: 0.97,
          tags: ['beast']
        })
      ])
    }),
    reward: freezeReward(
      1110000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 4 },
        { itemId: 'abyssal_bone_shard', qty: 12 }
      ],
      48500
    )
  }),

  Object.freeze({
    stage: 39,
    tierId: 'deep_eternal',
    title: '종언의 문턱 — 심연 태황 발카리온',
    wardenTitle: '39단계 심층 수문장 심연 태황 발카리온',
    recommendedLevel: 60,
    recommendedPowerScore: 23200,
    timeLimitSec: 155,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'bloodstone_executor',
        name: '태황의 심판 집행장',
        count: 2,
        level: 60,
        hp: 5350,
        atk: 2740,
        def: 585,
        speed: 3.16,
        attackRange: 1.95,
        attackInterval: 0.9,
        tags: ['demon']
      }),
      freezeMobSpec({
        baseMonsterId: 'void_necromancer',
        name: '태황의 공허 대주교',
        count: 1,
        level: 60,
        hp: 5300,
        atk: 2700,
        def: 582,
        speed: 3.14,
        attackRange: 4.6,
        attackInterval: 0.92,
        tags: ['undead', 'demon']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'abyss_lord_valkar',
        name: '심연 태황 발카리온',
        level: 60,
        hp: 56500,
        atk: 8320,
        def: 645,
        speed: 3.21,
        attackRange: 2.58,
        attackInterval: 0.86,
        tags: ['demon', 'construct'],
        size: 'large',
        patterns: [
          {
            id: 'pt_s39_ray',
            name: '심연 태황의 종언 광선',
            shape: 'line',
            anchor: 'self',
            width: 3.35,
            length: 9.2,
            windupSec: 0.91,
            cooldownSec: 6.8,
            damageMultiplier: 2.41
          },
          {
            id: 'pt_s39_seals',
            name: '5중 태황 파멸진',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 5,
            multiSpreadRadius: 3.5,
            windupSec: 0.93,
            cooldownSec: 7.5,
            damageMultiplier: 2.37,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'pt_s39_cleave',
            name: '태황의 단죄 반월참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.6,
            angleDeg: 122,
            windupSec: 0.92,
            cooldownSec: 8.0,
            damageMultiplier: 2.33
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_sentinel',
          name: '태황의 신화 근위장',
          count: 2,
          level: 60,
          hp: 5100,
          atk: 1750,
          def: 588,
          speed: 3.08,
          attackRange: 1.95,
          attackInterval: 0.98,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      1180000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 5 },
        { itemId: 'arcane_leap_scroll', qty: 6 },
        { itemId: 'bound_abyss_crystal', qty: 46 }
      ],
      50000
    )
  }),

  Object.freeze({
    stage: 40,
    tierId: 'deep_eternal',
    title: '심층의 종점 — 심연의 종언자 카오스아페이론',
    wardenTitle: '40단계 최종 심층 수문장 심연의 종언자 카오스아페이론',
    recommendedLevel: 60,
    recommendedPowerScore: 23500,
    timeLimitSec: 160,
    wave1: Object.freeze([
      freezeMobSpec({
        baseMonsterId: 'abyss_iron_guard',
        name: '종언자의 신화 철갑장',
        count: 2,
        level: 60,
        hp: 5450,
        atk: 2820,
        def: 590,
        speed: 3.16,
        attackRange: 1.95,
        attackInterval: 0.9,
        tags: ['construct']
      }),
      freezeMobSpec({
        baseMonsterId: 'sanctuary_arc_priest',
        name: '종언자의 심판 대사제',
        count: 1,
        level: 60,
        hp: 5300,
        atk: 2780,
        def: 585,
        speed: 3.14,
        attackRange: 4.6,
        attackInterval: 0.92,
        tags: ['construct', 'demon']
      })
    ]),
    wave2: Object.freeze({
      boss: freezeMobSpec({
        baseMonsterId: 'ashen_archwyrm_velkor',
        name: '심연의 종언자 카오스아페이론',
        level: 60,
        hp: 57500,
        atk: 8450,
        def: 650,
        speed: 3.22,
        attackRange: 2.6,
        attackInterval: 0.86,
        tags: ['construct', 'demon', 'fire'],
        size: 'large',
        patterns: [
          {
            id: 'chaos_apeiron_cataclysm_ray',
            name: '종언의 심연 섬멸포',
            shape: 'line',
            anchor: 'self',
            width: 3.4,
            length: 9.2,
            windupSec: 0.9,
            cooldownSec: 6.8,
            damageMultiplier: 2.42,
            fxStyle: 'flame_breath'
          },
          {
            id: 'chaos_apeiron_five_seals',
            name: '5중 종언 파멸성인',
            shape: 'circle',
            anchor: 'target',
            radius: 2.55,
            multiCount: 5,
            multiSpreadRadius: 3.5,
            windupSec: 0.92,
            cooldownSec: 7.5,
            damageMultiplier: 2.38,
            fxStyle: 'volcanic_eruption'
          },
          {
            id: 'chaos_apeiron_eclipse_cleave',
            name: '카오스 반월 종언참',
            shape: 'cone',
            anchor: 'self',
            radius: 4.65,
            angleDeg: 124,
            windupSec: 0.9,
            cooldownSec: 7.8,
            damageMultiplier: 2.34
          }
        ]
      }),
      escorts: Object.freeze([
        freezeMobSpec({
          baseMonsterId: 'sanctuary_sentinel',
          name: '카오스아페이론의 종언 근위장',
          count: 2,
          level: 60,
          hp: 5200,
          atk: 1800,
          def: 595,
          speed: 3.1,
          attackRange: 1.95,
          attackInterval: 1.0,
          tags: ['construct']
        })
      ])
    }),
    reward: freezeReward(
      1350000,
      [
        { itemId: 'archwyrm_flame_heart', qty: 6 },
        { itemId: 'arcane_leap_scroll', qty: 8 },
        { itemId: 'bound_abyss_crystal', qty: 60 }
      ],
      55000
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

export function isProofTowerDeepStage(stageNumber) {
  const n = Math.floor(Number(stageNumber) || 0);
  return n >= PROOF_TOWER_DEEP_MIN_STAGE && n <= PROOF_TOWER_MAX_STAGE;
}

/**
 * 패킷 0건 결정론적 주간 정산·시즌 회차 산출 (SQL floor(extract(epoch from now()) / 604800) 과 1:1 일치)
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
 * 현재 UTC 주간 에포크(`ptw_<idx>`)에 해당하는 주간 변칙 어픽스 시즌을 결정론적으로 반환한다.
 * - nowMsOrSeason이 이미 시즌 객체나 시즌 ID 문자열이면 해당 시즌을 반환한다.
 */
export function resolveProofTowerWeeklyAffixSeason(nowMsOrSeason = Date.now()) {
  if (nowMsOrSeason && typeof nowMsOrSeason === 'object' && nowMsOrSeason.modifiers) {
    return nowMsOrSeason;
  }
  if (typeof nowMsOrSeason === 'string' && PROOF_TOWER_SEASONS_BY_ID[nowMsOrSeason]) {
    return PROOF_TOWER_SEASONS_BY_ID[nowMsOrSeason];
  }
  const wk = resolveProofTowerWeekCycle(nowMsOrSeason);
  const seasonIdx = ((wk.weekIndex % PROOF_TOWER_WEEKLY_AFFIX_SEASONS.length) + PROOF_TOWER_WEEKLY_AFFIX_SEASONS.length) % PROOF_TOWER_WEEKLY_AFFIX_SEASONS.length;
  const baseSeason = PROOF_TOWER_WEEKLY_AFFIX_SEASONS[seasonIdx];
  return {
    ...baseSeason,
    weekIndex: wk.weekIndex,
    cycleId: wk.cycleId,
    seasonNumber: wk.weekIndex + 1,
    nextResetAtMs: wk.nextResetAtMs,
    remainingSec: wk.remainingSec
  };
}

/**
 * 현재 주차부터 향후 count주간의 변칙 어픽스 시즌 로테이션 일정을 반환한다.
 */
export function getProofTowerSeasonRotationPreview(nowMs = Date.now(), count = 6) {
  const safeCount = Math.max(1, Math.min(12, Math.floor(Number(count) || 6)));
  const baseMs = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const list = [];
  for (let offset = 0; offset < safeCount; offset += 1) {
    const sampleMs = baseMs + offset * PROOF_TOWER_WEEK_MS;
    const season = resolveProofTowerWeeklyAffixSeason(sampleMs);
    list.push({
      offsetWeeks: offset,
      isCurrent: offset === 0,
      ...season
    });
  }
  return list;
}

export function getProofTowerSeasonGateReward(stageNumber) {
  const st = Math.floor(Number(stageNumber) || 0);
  return PROOF_TOWER_SEASON_GATE_REWARDS[st] || null;
}

/**
 * 심층(21~40층) 몬스터 스펙에 주간 변칙 어픽스 배율을 적용한다 (1~20층은 원본 100% 보존).
 */
export function applyProofTowerSeasonToMobSpec(mobSpec, nowMsOrSeason = null, { isDeepStage = false } = {}) {
  if (!mobSpec || !isDeepStage) return mobSpec;
  const season = resolveProofTowerWeeklyAffixSeason(nowMsOrSeason ?? Date.now());
  const mods = season?.modifiers;
  if (!mods) return mobSpec;

  const scaledHp = Math.max(1, Math.round(Number(mobSpec.hp || 1000) * (mods.mobHpMult || 1)));
  const scaledAtk = Math.max(1, Math.round(Number(mobSpec.atk || 50) * (mods.mobAtkMult || 1)));
  const scaledDef = Math.max(0, Math.round(Number(mobSpec.def || 0) * (mods.mobDefMult || 1)));
  const scaledSpeed = Math.round(Number(mobSpec.speed || 2.5) * (mods.mobSpeedMult || 1) * 1000) / 1000;
  const scaledInterval = Math.max(
    0.55,
    Math.round(Number(mobSpec.attackInterval || 1.0) * (mods.mobAttackIntervalMult || 1) * 1000) / 1000
  );
  const patCdMult = Number(mods.bossPatternCooldownMult || 1);
  const scaledPatterns = Array.isArray(mobSpec.patterns)
    ? mobSpec.patterns.map((p) => ({
        ...p,
        cooldownSec: Math.max(
          3.5,
          Math.round(Number(p.cooldownSec || 8.0) * patCdMult * 100) / 100
        )
      }))
    : mobSpec.patterns;

  return {
    ...mobSpec,
    hp: scaledHp,
    atk: scaledAtk,
    def: scaledDef,
    speed: scaledSpeed,
    attackInterval: scaledInterval,
    patterns: scaledPatterns
  };
}

/**
 * 선택한 단계의 실전 적용 제원을 반환한다 (1~20단계는 무변칙 원본, 21~40단계는 주간 변칙 어픽스 반영).
 */
export function resolveProofTowerEffectiveStageSpec(stageNumberOrSpec, nowMsOrSeason = Date.now()) {
  const baseSpec =
    typeof stageNumberOrSpec === 'object' && stageNumberOrSpec
      ? stageNumberOrSpec
      : getProofTowerStageSpec(stageNumberOrSpec);
  if (!baseSpec) return null;

  const isDeep = isProofTowerDeepStage(baseSpec.stage);
  if (!isDeep) {
    return {
      ...baseSpec,
      isDeepStage: false,
      baseTimeLimitSec: baseSpec.timeLimitSec,
      activeSeason: null
    };
  }

  const season = resolveProofTowerWeeklyAffixSeason(nowMsOrSeason);
  const mods = season.modifiers;
  const effTimeLimitSec = Math.max(
    45,
    Math.round(baseSpec.timeLimitSec * Number(mods.timeLimitMult || 1))
  );

  return {
    ...baseSpec,
    isDeepStage: true,
    baseTimeLimitSec: baseSpec.timeLimitSec,
    timeLimitSec: effTimeLimitSec,
    activeSeason: season,
    wave1: baseSpec.wave1.map((grp) => applyProofTowerSeasonToMobSpec(grp, season, { isDeepStage: true })),
    wave2: {
      boss: applyProofTowerSeasonToMobSpec(baseSpec.wave2.boss, season, { isDeepStage: true }),
      escorts: (baseSpec.wave2.escorts || []).map((esc) =>
        applyProofTowerSeasonToMobSpec(esc, season, { isDeepStage: true })
      )
    }
  };
}

/**
 * 단계 클리어 시 지급될 보상(영구 최초 돌파 / 심층 반복 시즌 수당 +25% / 주간 심층 관문 보너스)을 결정론적으로 산출한다.
 * (SQL api_proof_tower_complete 와 1:1 일치)
 */
export function computeProofTowerStageClearReward(stageNumber, rawProgress = null, nowMs = Date.now()) {
  const spec = getProofTowerStageSpec(stageNumber);
  if (!spec) return null;
  const week = resolveProofTowerWeekCycle(nowMs);
  const prog = sanitizeProofTowerProgress(rawProgress, nowMs);
  const isDeep = isProofTowerDeepStage(spec.stage);
  const firstClear = !prog.claimedStages.includes(spec.stage);

  let baseCronia = 0;
  let seasonRepeatBonusCronia = 0;
  const mergedMap = new Map();
  const addItems = (arr) => {
    for (const it of arr || []) {
      const id = String(it.itemId || it.item_id || '').trim();
      const qty = Math.max(1, Math.floor(Number(it.qty) || 1));
      if (!id) continue;
      const bound = id === 'bound_abyss_crystal' || Boolean(it.bound);
      const prev = mergedMap.get(id);
      if (prev) {
        prev.qty += qty;
        prev.bound = prev.bound || bound;
      } else {
        mergedMap.set(id, { itemId: id, qty, bound });
      }
    }
  };

  if (firstClear) {
    baseCronia = spec.reward.cronia;
    addItems(spec.reward.items);
  } else {
    baseCronia = spec.reward.repeatCronia;
    if (isDeep) {
      const boosted = Math.floor(spec.reward.repeatCronia * PROOF_TOWER_DEEP_REPEAT_BONUS_MULT);
      seasonRepeatBonusCronia = Math.max(0, boosted - spec.reward.repeatCronia);
    }
  }

  const gateReward = isDeep ? getProofTowerSeasonGateReward(spec.stage) : null;
  const activeSeasonClaimed =
    prog.seasonCycleId === week.cycleId ? prog.seasonClaimedTiers : [];
  const seasonGateClaimedNow = Boolean(gateReward && !activeSeasonClaimed.includes(spec.stage));
  const seasonGateCronia = seasonGateClaimedNow ? gateReward.cronia : 0;
  if (seasonGateClaimedNow) {
    addItems(gateReward.items);
  }

  return {
    stage: spec.stage,
    isDeepStage: isDeep,
    cycleId: week.cycleId,
    firstClear,
    seasonGateClaimedNow,
    baseCronia,
    seasonRepeatBonusCronia,
    seasonGateCronia,
    totalCronia: baseCronia + seasonRepeatBonusCronia + seasonGateCronia,
    items: Array.from(mergedMap.values())
  };
}

/**
 * 주간 최고 도달 단계 기반 정산 보상 계산 (SQL api_proof_tower_claim_weekly 와 1:1 일치 · 1~20단계 기존 공식 100% 보존)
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

  const cronia =
    st * 12000 +
    (st >= 10 ? 30000 : 0) +
    (st >= 15 ? 60000 : 0) +
    (st >= 20 ? 120000 : 0) +
    (st >= 25 ? 150000 : 0) +
    (st >= 30 ? 200000 : 0) +
    (st >= 35 ? 250000 : 0) +
    (st >= 40 ? 350000 : 0);

  const items = [
    {
      itemId: 'bound_abyss_crystal',
      qty: Math.max(
        2,
        Math.floor(st * 0.8) +
          (st >= 15 ? 4 : 0) +
          (st >= 25 ? 6 : 0) +
          (st >= 35 ? 8 : 0)
      ),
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
      qty: st >= 35 ? 6 : st >= 25 ? 4 : st >= 15 ? 3 : st >= 10 ? 2 : 1,
      bound: false
    });
  }
  if (st >= 12) {
    items.push({
      itemId: 'arcane_leap_scroll',
      qty: st >= 40 ? 5 : st >= 30 ? 4 : st >= 25 ? 3 : st >= 20 ? 2 : 1,
      bound: false
    });
  }
  if (st >= 21) {
    items.push({
      itemId: 'black_wyrm_scale',
      qty: st >= 35 ? 6 : st >= 28 ? 4 : 2,
      bound: false
    });
  }
  if (st >= 30) {
    items.push({
      itemId: 'archwyrm_flame_heart',
      qty: st >= 40 ? 3 : st >= 35 ? 2 : 1,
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
 * DB / 로컬 캐릭터의 proof_tower JSONB 정규화 (영구 1~40단계 진행도 + 주간 변칙 시즌 기록 통합)
 */
export function sanitizeProofTowerProgress(raw, nowMs = null) {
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

  // [Phase C36] 주간 변칙 어픽스 시즌제 진행도 정규화
  const rawSeasonCycle = String(src.season_cycle_id ?? src.seasonCycleId ?? '').trim();
  let seasonCycleId = /^ptw_\d+$/.test(rawSeasonCycle) ? rawSeasonCycle : null;
  const activeCycleId =
    nowMs !== null && nowMs !== undefined ? resolveProofTowerWeekCycle(nowMs).cycleId : null;
  const isCurrentSeasonMatch = !activeCycleId || (seasonCycleId && seasonCycleId === activeCycleId);

  let seasonHighestStage = 0;
  let seasonBestMs = null;
  let seasonClears = 0;
  const seasonClaimedSet = new Set();

  if (seasonCycleId && isCurrentSeasonMatch) {
    const rawSH = Math.floor(Number(src.season_highest_stage ?? src.seasonHighestStage ?? 0) || 0);
    if (rawSH >= PROOF_TOWER_DEEP_MIN_STAGE && rawSH <= PROOF_TOWER_MAX_STAGE) {
      seasonHighestStage = Math.min(highestStage || PROOF_TOWER_MAX_STAGE, rawSH);
    }
    const rawSBM = Math.floor(Number(src.season_best_ms ?? src.seasonBestMs ?? 0) || 0);
    if (seasonHighestStage >= PROOF_TOWER_DEEP_MIN_STAGE && rawSBM >= PROOF_TOWER_MIN_VALID_CLEAR_MS && rawSBM <= 600000) {
      seasonBestMs = rawSBM;
    }
    seasonClears = Math.max(0, Math.min(99999, Math.floor(Number(src.season_clears ?? src.seasonClears ?? 0) || 0)));
    const rawSeasonClaimed = Array.isArray(src.season_claimed_tiers)
      ? src.season_claimed_tiers
      : Array.isArray(src.seasonClaimedTiers)
        ? src.seasonClaimedTiers
        : [];
    for (const g of rawSeasonClaimed) {
      const gs = Math.floor(Number(g) || 0);
      if (PROOF_TOWER_SEASON_GATE_REWARDS[gs]) {
        seasonClaimedSet.add(gs);
      }
    }
  } else if (activeCycleId) {
    seasonCycleId = activeCycleId;
  }

  return {
    highestStage,
    claimedStages: Array.from(claimedSet).sort((a, b) => a - b),
    bestTimes,
    bestHighestMs,
    lastWeeklyCycle,
    totalClears,
    seasonCycleId,
    seasonHighestStage,
    seasonBestMs,
    seasonClears,
    seasonClaimedTiers: Array.from(seasonClaimedSet).sort((a, b) => a - b)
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
  activeRun = null,
  nowMs = Date.now()
} = {}) {
  const baseSpec = getProofTowerStageSpec(stageNumber);
  if (!baseSpec) {
    return { ok: false, code: 'INVALID_STAGE', msg: `유효하지 않은 증명의 탑 단계(1~${PROOF_TOWER_MAX_STAGE}단계)입니다.` };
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
  if (isProofTowerDeepStage(baseSpec.stage) && lv < PROOF_TOWER_DEEP_MIN_LEVEL) {
    return {
      ok: false,
      code: 'DEEP_FLOOR_LEVEL_REQUIRED',
      msg: `증명의 탑 심층(21~40단계)은 Lv.${PROOF_TOWER_DEEP_MIN_LEVEL} 만렙 영웅부터 도전할 수 있습니다. (현재 Lv.${lv})`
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
  const prog = sanitizeProofTowerProgress(player.proofTower, nowMs);
  if (!isProofTowerStageUnlocked(baseSpec.stage, prog.highestStage)) {
    return {
      ok: false,
      code: 'STAGE_LOCKED',
      msg: `이전 ${baseSpec.stage - 1}단계를 먼저 돌파해야 ${baseSpec.stage}단계에 도전할 수 있습니다.`
    };
  }
  const effectiveSpec = resolveProofTowerEffectiveStageSpec(baseSpec, nowMs);
  return {
    ok: true,
    code: 'READY',
    stageSpec: effectiveSpec,
    baseStageSpec: baseSpec,
    activeSeason: effectiveSpec.activeSeason,
    progress: prog
  };
}

/**
 * 선택한 단계 대비 현재 캐릭터의 실전 돌파 예상 진단 (1~20단계 원본 · 21~40단계 주간 변칙 어픽스 실시간 반영)
 */
export function evaluateProofTowerReadiness(
  stageNumberOrSpec,
  derivedStats = null,
  player = null,
  opts = null
) {
  const baseSpec =
    typeof stageNumberOrSpec === 'object' && stageNumberOrSpec
      ? stageNumberOrSpec
      : getProofTowerStageSpec(stageNumberOrSpec);
  if (!baseSpec) return null;

  const isDeep = isProofTowerDeepStage(baseSpec.stage);
  const seasonSource = opts?.season ?? opts?.nowMs ?? Date.now();
  const spec =
    baseSpec.isDeepStage !== undefined
      ? baseSpec
      : isDeep
        ? resolveProofTowerEffectiveStageSpec(baseSpec, seasonSource)
        : baseSpec;
  const mods = isDeep ? (spec.activeSeason?.modifiers || resolveProofTowerWeeklyAffixSeason(seasonSource).modifiers) : null;

  const atk = Math.max(1, Number(derivedStats?.atk ?? player?.atk ?? 40));
  const def = Math.max(0, Number(derivedStats?.def ?? player?.def ?? 10));
  const maxHp = Math.max(100, Number(derivedStats?.maxHp ?? player?.maxHp ?? 400));
  const attacksPerSec = Math.max(0.8, Number(derivedStats?.attacksPerSec || 1.8));
  const crit = Math.max(
    0,
    Math.min(0.85, Number(derivedStats?.crit ?? 0.15) + Number(mods?.bonusCritRate || 0))
  );
  const critDmgBonus = Math.max(
    0,
    Number(derivedStats?.critDamageBonus ?? 0) + Number(mods?.bonusCritDamage || 0)
  );
  const doubleHit = Math.max(0, Math.min(0.65, Number(derivedStats?.doubleHitChance ?? 0)));
  const swingMult = Math.max(0.75, Number(derivedStats?.swingPowerMult ?? 1.0));
  const lifeOnHit = Math.max(
    0,
    Number(derivedStats?.lifeOnHit ?? 0) + Number(mods?.bonusLifeOnHit || 0)
  );
  const potionHealBonus = Math.max(0, Number(derivedStats?.talentModifiers?.potionHealBonus ?? 0));

  const critFactor = 1 + crit * (0.6 + critDmgBonus);
  const doubleFactor = 1 + doubleHit * 0.75;
  const seasonSkillBoost = mods
    ? 1 + (Math.max(1, mods.playerSkillDamageMult || 1) - 1) * 0.45 + (1 - Math.min(1, mods.skillCooldownMult || 1)) * 0.35
    : 1;
  const seasonFlatDmgMult = mods ? Number(mods.playerDamageMult || 1) : 1;
  const seasonExecuteAvgMult =
    mods && Number(mods.executeLowHpMult || 1) > 1 && Number(mods.executeThresholdPct || 0) > 0
      ? 1 + (Number(mods.executeLowHpMult) - 1) * Number(mods.executeThresholdPct)
      : 1;
  const skillFactor = 1.24 * seasonSkillBoost; // 스킬·동행 가산 계수
  const rawOffensePerSec =
    atk *
    swingMult *
    attacksPerSec *
    critFactor *
    doubleFactor *
    skillFactor *
    seasonFlatDmgMult *
    seasonExecuteAvgMult *
    0.96;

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
  const vsBossMult = mods ? Number(mods.vsBossDamageMult || 1) : 1;
  const bossDamageBonus = Math.max(0, Math.min(0.5, Number(derivedStats?.bossDamageBonus || 0)));
  const bossDamageReduction = Math.max(0, Math.min(0.5, Number(derivedStats?.bossDamageReduction || 0)));
  const dpsVsBoss = Math.max(1, rawOffensePerSec * vsBossMult * (1 + bossDamageBonus) * bossMit);
  const bossTime = boss.hp / dpsVsBoss;
  const movementAndDodgeOverheadSec = 7.5;
  const estimatedClearSec = Math.round((wave1WeightedTime + escortTime + bossTime + movementAndDodgeOverheadSec) * 10) / 10;

  const playerMit = calcArmorMitigation(def, DEFENSE_CONSTANT);
  const avgEvadeFactor = player?.classId === 'dark' ? 0.78 : 0.9;
  const normalHitTakenMult = mods ? Number(mods.normalHitTakenMult || 1) : 1;
  const telegraphTakenMult = mods ? Number(mods.telegraphDamageTakenMult || 1) : 1;
  const bossWaveIncomingDps = Math.round(
    ((boss.atk / Math.max(0.5, boss.attackInterval || 1.0)) * (1 - bossDamageReduction) + escortRawDps) *
      playerMit *
      avgEvadeFactor *
      normalHitTakenMult
  );
  const bossSingleTelegraphDmg = Math.round(
    boss.atk *
      playerMit *
      2.15 *
      telegraphTakenMult *
      (1 - Math.min(0.35, Number(derivedStats?.bossTelegraphReduction || 0))) *
      (1 - bossDamageReduction)
  );
  const potionHealMult = mods ? Number(mods.potionHealMult || 1) : 1;
  const maxPotionHps = Math.round(
    ((180 * (1 + potionHealBonus) * potionHealMult) / 0.55) + lifeOnHit * attacksPerSec
  );

  const timeRatio = estimatedClearSec / spec.timeLimitSec;
  const sustainRatio = bossWaveIncomingDps / Math.max(1, maxPotionHps);

  let grade = 'safe';
  let label = '안정 돌파 가능';
  let summary = `예상 격파 약 ${Math.ceil(estimatedClearSec)}초 (제한 ${spec.timeLimitSec}초) · 회복 여유 충분`;

  if (timeRatio > 1.25 || sustainRatio > 1.22 || bossSingleTelegraphDmg >= maxHp * 0.85) {
    grade = 'impossible';
    label = isDeep ? '격파 불가 경고 (고대 유물·장비 각성 요구)' : '격파 불가 경고 (초월 스펙 요구)';
    const reasons = [];
    if (timeRatio > 1.0) {
      reasons.push(`예상 ${Math.ceil(estimatedClearSec)}초로 제한 ${spec.timeLimitSec}초 타임오버`);
    }
    if (sustainRatio > 1.0) {
      reasons.push(`초당 예상 피격(${bossWaveIncomingDps})이 물약 회복 한계(${maxPotionHps}/s) 초과`);
    }
    if (bossSingleTelegraphDmg >= maxHp * 0.85 && reasons.length === 0) {
      reasons.push(`수문장 장판 1격(${bossSingleTelegraphDmg})이 최대 체력의 85% 이상 위협`);
    }
    summary =
      reasons.join(' · ') ||
      (isDeep
        ? '고대 유물 각인·10슬롯 장비 각성 및 주간 변칙 어픽스 맞춤 세팅이 필요합니다.'
        : '10슬롯 고강화·전투 감정·장비 도감 추가 성장이 필요합니다.');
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
    isDeepStage: isDeep,
    activeSeasonId: isDeep ? spec.activeSeason?.id || null : null,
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
    recommendedLevel: 'Lv.20~60 (1~40단계 · 심층 변칙 시즌)',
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
