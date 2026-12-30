/* ==========================================================================
   monsterSprites.js - 발트라 연대기 몬스터·보스 32색 픽셀 스프라이트 아틀라스 베이커
   - data/monsters.json 전 몬스터 아키타입 매핑 (일반 48x64, 보스 64x80 고정 셀 규격)
   - VALTRA_PALETTE_32 전용 인덱스(0~32) 단일 오프스크린 Canvas 1회 베이킹·캐싱
   - 상태 애니메이션(idle 2f, move 4f, attack 2f, hit 1f + 화이트 플래시/사망 페이드)
   - 외부 정적 스프라이트 시트 선택적 오버라이드 훅 및 Node/오프라인 다단계 안전 폴백
   ========================================================================== */

import {
  DEFAULT_GLYPH_TO_INDEX,
  VALTRA_PALETTE_32,
  normalizeHexColor
} from './palette.js';

export const MONSTER_CELL_SPECS = Object.freeze({
  normal: Object.freeze({ width: 48, height: 64, isBoss: false }),
  boss: Object.freeze({ width: 64, height: 80, isBoss: true })
});

export const MONSTER_STATE_SPECS = Object.freeze({
  idle: Object.freeze({ frames: 2, startCol: 0, frameDurationMs: 380 }),
  move: Object.freeze({ frames: 4, startCol: 2, frameDurationMs: 140 }),
  attack: Object.freeze({ frames: 2, startCol: 6, frameDurationMs: 165 }),
  hit: Object.freeze({ frames: 1, startCol: 8, frameDurationMs: 180 })
});

export const TOTAL_MONSTER_COLS = 9;
const HIT_FLASH_WINDOW_MS = 180;
const DEATH_FADE_DURATION_MS = 280;

export const MONSTER_ARCHETYPE_ORDER = Object.freeze([
  'beast_hound',
  'beast_boar',
  'humanoid_orc',
  'undead_skeleton',
  'beast_dire_wolf',
  'brute_brawler',
  'humanoid_centaur',
  'construct_golem',
  'fiend_imp',
  'undead_necromancer',
  'boss_tomb_lord'
]);

export const MONSTER_ARCHETYPE_CATALOG = Object.freeze({
  beast_hound: Object.freeze({
    archetypeId: 'beast_hound',
    category: 'small_beast',
    label: '소형 들개 야수',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'quadruped',
    scale: 2,
    hudOffsetY: 60,
    hpBarWidth: 40,
    shadowRx: 15,
    shadowRy: 7
  }),
  beast_boar: Object.freeze({
    archetypeId: 'beast_boar',
    category: 'small_beast',
    label: '돌진 엄니 야수',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'quadruped',
    scale: 2,
    hudOffsetY: 64,
    hpBarWidth: 40,
    shadowRx: 16,
    shadowRy: 7.5
  }),
  humanoid_orc: Object.freeze({
    archetypeId: 'humanoid_orc',
    category: 'humanoid_warrior',
    label: '인간형 오크 전사',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'biped',
    scale: 2,
    hudOffsetY: 84,
    hpBarWidth: 42,
    shadowRx: 18,
    shadowRy: 8.5
  }),
  undead_skeleton: Object.freeze({
    archetypeId: 'undead_skeleton',
    category: 'undead_fiend',
    label: '백골 궁수 언데드',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'biped',
    scale: 2,
    hudOffsetY: 88,
    hpBarWidth: 42,
    shadowRx: 18,
    shadowRy: 8.5
  }),
  beast_dire_wolf: Object.freeze({
    archetypeId: 'beast_dire_wolf',
    category: 'small_beast',
    label: '타락 들늑대 야수',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'quadruped',
    scale: 2,
    hudOffsetY: 76,
    hpBarWidth: 42,
    shadowRx: 19,
    shadowRy: 8.5
  }),
  brute_brawler: Object.freeze({
    archetypeId: 'brute_brawler',
    category: 'humanoid_warrior',
    label: '거대 야수 전사',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'biped',
    scale: 2,
    hudOffsetY: 88,
    hpBarWidth: 46,
    shadowRx: 22,
    shadowRy: 10
  }),
  humanoid_centaur: Object.freeze({
    archetypeId: 'humanoid_centaur',
    category: 'humanoid_warrior',
    label: '반마족 중장 궁수',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'quadruped',
    scale: 2,
    hudOffsetY: 82,
    hpBarWidth: 46,
    shadowRx: 22,
    shadowRy: 10
  }),
  construct_golem: Object.freeze({
    archetypeId: 'construct_golem',
    category: 'undead_fiend',
    label: '고대 수호 골렘 마물',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'biped',
    scale: 2,
    hudOffsetY: 98,
    hpBarWidth: 48,
    shadowRx: 23,
    shadowRy: 10.5
  }),
  fiend_imp: Object.freeze({
    archetypeId: 'fiend_imp',
    category: 'undead_fiend',
    label: '비행 화염 임프 마물',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'flying',
    scale: 2,
    hudOffsetY: 84,
    hpBarWidth: 40,
    shadowRx: 15,
    shadowRy: 7
  }),
  undead_necromancer: Object.freeze({
    archetypeId: 'undead_necromancer',
    category: 'undead_fiend',
    label: '심연 강령술사 언데드',
    width: 48,
    height: 64,
    isBoss: false,
    gait: 'biped',
    scale: 2,
    hudOffsetY: 104,
    hpBarWidth: 44,
    shadowRx: 19,
    shadowRy: 9
  }),
  boss_tomb_lord: Object.freeze({
    archetypeId: 'boss_tomb_lord',
    category: 'elite_boss',
    label: '필드 보스 잿불왕 무덤군주',
    width: 64,
    height: 80,
    isBoss: true,
    gait: 'biped',
    scale: 2,
    hudOffsetY: 150,
    hpBarWidth: 72,
    shadowRx: 29,
    shadowRy: 13.5
  })
});

export const MONSTER_ID_ARCHETYPE_MAP = Object.freeze({
  meadow_hound: 'beast_hound',
  reed_boar: 'beast_boar',
  orc_warrior: 'humanoid_orc',
  skeleton_archer: 'undead_skeleton',
  wolf_kin: 'beast_dire_wolf',
  bear_kin: 'brute_brawler',
  hoof_archer: 'humanoid_centaur',
  stone_golem: 'construct_golem',
  flame_imp: 'fiend_imp',
  ash_necromancer: 'undead_necromancer',
  ember_tomb_lord: 'boss_tomb_lord',
  hell_skeleton_lord: 'boss_tomb_lord',
  sanctuary_sentinel: 'construct_golem',
  sanctuary_arc_priest: 'undead_necromancer',
  sanctuary_relic_warden: 'boss_tomb_lord',
  canyon_ossified_lancer: 'undead_skeleton',
  crag_horn_crusher: 'brute_brawler',
  canyon_storm_sorcerer: 'undead_necromancer',
  canyon_ember_wing: 'fiend_imp',
  black_scale_overlord: 'boss_tomb_lord',
  ashen_archwyrm_velkor: 'boss_tomb_lord'
});

const COMPACT_MONSTER_KEYFRAMES = {
  "beast_hound": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "31:1",
      "27:1cE1.b11",
      "25:11Ee1.161",
      "20:1..11Eh1661",
      "17:1bF11EdFE56EEFF61",
      "15:11EEFcEcFE656EEFb1",
      "14:1EbFbEf6EcFcE1",
      "7:11.b11EE6Ej6EcQQFFE1",
      "7:1E1bEE66Ek6EdFc1",
      "7:1Ed6bEEFFEg66EdFbE1",
      "8:16e5EEFF6Ef66EeFF61",
      "8:116b11EbFE56EcFEE655661EF61",
      "10:1b..1EFFE556bEFFE6b51.1b",
      "15:1Ec5dEc6b51",
      "14:16EE16c16Eb615661",
      "13:16611.1661.1EFE61166E1",
      "13:1E1.b161.b1FF1..16E1",
      "13:11.d161..1EF1.b1EE1",
      "13:1E1.c1661..1E1.c1E1",
      "13:1E1.d1c.1F1.c1E1",
      "13:1c.i1F1.b11",
      "27:1FF1",
      "28:1b"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "13:11",
      "12:1E1",
      "11:1EE1.l1",
      "10:1EFF1.j11E1d",
      "9:16EF1.i11Ed661.c1",
      "9:16EFE1.h1EcFE6EE11.161",
      "9:16Eb1.g1Ef6Ec1561",
      "9:16Eb1.f166EEFFEE66FEEFEE1",
      "9:166Eb1.c1166EcFE6656EFFEE1",
      "10:16bEE1cE66EkFFEE1",
      "10:16eEd6Ed6EeFbE1",
      "11:1b556Ee6Eb6bEdQEb1",
      "14:16Ef6Ec55EfFb1",
      "15:1Ee656Eb656EdFbE61",
      "14:1Ef656Ec6bEbQQEb1",
      "14:1Ec656656Eb665cEQbE1",
      "14:1Ec5d6Eb6556566Qb1",
      "13:16Eb615115Ec556dEFQ1",
      "12:16bE61.1565Ec566116bE11",
      "12:16b11.156616EEFb1..1661",
      "12:1611.b1561.11EEFF1..11661",
      "12:11.d151.c11EEF1.b1661",
      "11:1E1.e161.d1EEF1.b1661",
      "11:1E61.d16611.c1Eb1.b16611",
      "11:1661.e16651.b1EbF1..16Eb1",
      "11:1c.f1b.c1E6E61.b11661",
      "30:1c.e11"
    ]
  },
  "beast_boar": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "31:1",
      "28:1..11",
      "26:11D11ED1..11",
      "25:1DDEE5EDD11D1",
      "20:11.11DDEb5DEDED51",
      "17:1bEE1DbEc55DEbD1",
      "16:1DDEiD55DEc1",
      "15:1Eg5DEbDDEf1",
      "14:1EDDEeDEbD5EcOEb1",
      "8:11..11EDbEfDEEDDEcOEb1",
      "8:1E11EEDbEbDEbDEbDDEg1.1",
      "8:1EDc55DEbDEbDc55DEEDEc1..T",
      "9:1Db5bDEbDDEEDDEED5DcEDEEDMM1",
      "9:1DD5cDEbDbEdD5bDbEb5M1",
      "10:151511DEbD5DcEbD5c1DED1",
      "11:1.1..1EbD5cDEbDb51.1b",
      "15:1DEbD5cDEED5c1",
      "15:1Db15c1DEED5c1",
      "14:1DD11.1551.1EED155D1",
      "14:1D1.b151..1EE1.11DD1",
      "14:11.c151..1EE1.b1DE1",
      "14:11.d151..1E1.c1E1",
      "14:11.d1551.1E1.c1E1",
      "14:1E1.c1151.1E1.c1E1",
      "14:1E1.e11..1E1.b1D1",
      "15:11.i1EE1..11",
      "27:1EE1",
      "28:1b"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "16:1",
      "15:11",
      "13:11E1.j1",
      "13:1EE1.i1D1c",
      "13:1EE1.g11DEEDD1",
      "12:1DEE1.g1DDEEDb1..11",
      "12:1DDE1.f1DEfD1151",
      "12:1DDE1.e1DDEdDODEE51",
      "12:1DDE1.e1DDEbDD5DDEb1",
      "12:15Db1..1bDDEbDdEd1",
      "13:15bD11EEDcEDD5DEc7EE1",
      "14:15cEcD5DEDbEcOOED1",
      "15:115EcDdE55Eg1.1",
      "17:1EbDb5DEED5DEbDEc1.T",
      "17:1EbDb5DEED5DDEDbEEDMM1",
      "16:1DDEEDb5DDED55DbOODD1M1",
      "16:1DEED5cDEED5cDOb1",
      "16:1DEED1155DEDD5d7O1",
      "15:1Dc15cDb5bD5DDEE1",
      "14:1Dc1.15bDEEDD115D551",
      "14:1DD11..1551DEb1..15D1",
      "14:1D1.c151.11DEE1..15D1",
      "14:11.d151.b11EE1..1DD1",
      "14:11.d15D1.c1E1.b1DD1",
      "14:1D1.d1DD1.b1EE1.b1DD1",
      "13:1DD1.d1151.b1EDE1..1DDE1",
      "14:1b.f11.b1Db1.b1D51",
      "30:1b.d11"
    ]
  },
  "humanoid_orc": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "17:1e",
      "14:1bKe11",
      "13:1EbKg11",
      "12:17dEKg1",
      "11:17bD7bKfEE1",
      "12:1776677EKcEc71",
      "8:1c.1G6D7Kb7g91c",
      "8:1A9A19A6DEK7Ag9c1",
      "9:19A9b6977KAh991",
      "10:1Ab9K977A8cAc1881",
      "11:1AA9977Ab989AA98991",
      "12:1AA79Ac99Ac9A1",
      "13:19A8Ak1",
      "14:1259Aj1",
      "13:166599AcKAd1.hH1",
      "12:126E656Ah1.h1H1",
      "11:19ADD7b6Af1.iHHI",
      "11:19AA97d69c1.i1GH1",
      "11:199AA7E7d6b91.g1GHH1",
      "10:1AAK997EKE77A76671.f1GGH1",
      "9:1AbK8577KK7cE6991.d1GGHH",
      "8:157AA9567EKeE59AA1dGGHH1",
      "8:1EE77H567EKe76AAKA7AK9GHH",
      "8:1EE71.1677KbE7D79cED67K71",
      "8:1D771.15D7d6766G165775GG1",
      "7:19K76G167bD7b6D661.16b78A1",
      "6:1AbK7997EKEEKK77KEA1..15771b",
      "6:1Ac9b7Ke7EK7KA118771",
      "7:19A1b6AADKb7bK7681.1b",
      "8:11.b1967KE7c99AA1",
      "13:17c1bA7667A1",
      "12:166771.b1166771",
      "12:17E71.e167E1",
      "12:17E61.e15b1",
      "11:16DD1.f167b1",
      "11:1KE71.f1677EG1",
      "11:17EE71.e1f",
      "11:1d"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "20:1e",
      "18:11EKd11",
      "16:11EEKg11",
      "15:17eEKeG1",
      "15:177D677Kh1",
      "14:1776567EKeEKK1",
      "11:1bAHb667EKKE7eA1c",
      "11:19bA99867KKAg989A1",
      "12:19d857A99Ag681",
      "13:1A989A86AA8bAe581",
      "14:1AA7AA9AA9A99Ab88691",
      "15:1A97A9Ac8Ac9A91",
      "16:19A9Ak1.j1",
      "16:16989Aj1.i11",
      "15:16b59Ab9AA9cA1.i11",
      "14:197c879AAGGA77G1.i1I1",
      "14:1Ab677699AcKH1.i1GI1",
      "12:11Ac96776679AA71.i1GGI1",
      "11:1Ac9A967c6866881.g1GGHI",
      "10:19Ac9986EE7K776c1.f1GbH1",
      "9:17EKAb9867EKK7K7b69A1.d1GbHH",
      "9:1FF7A112677EKbEKE76Ab1.1bGbI1",
      "8:17EED1..1677EKd7799AA719KAGGH",
      "8:17b1.b1667EKc7D77197b65K6G1",
      "8:17AK1..16766DE7765761.1765b9K1",
      "7:1AKc1.167766E765DD61..1559A971",
      "7:1AAK7K7199AAKfAA91..16991b",
      "7:19AK61b99AKgA9A9116771",
      "8:1181.b19bEKb77K7688991b",
      "10:1.c19bKEKE77E699GA1",
      "15:1AA7K17b119cA1",
      "14:16A781.171..16c1",
      "14:17D61.b1.b1D7E71",
      "13:167651.f16DE71",
      "13:16651.g1D67b1",
      "12:16EE61.g177EEKG1",
      "12:17KE71.g1g",
      "12:1d"
    ]
  },
  "undead_skeleton": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "21:1cH",
      "19:1HMcH1",
      "18:1LMf1",
      "17:1HLLMeH",
      "17:1HLLMeL1",
      "17:1HKLMeL1",
      "17:1HKH515LM761",
      "17:1GCK511CL551",
      "18:1GGC67LM661",
      "18:1CGHLLH7LL1",
      "15:1.b1CCLMLb1.cM1",
      "14:1K1b3CGHLML1.dIM1.e1",
      "13:1CKKBB67HHCCKC1.cIM1.dIIH",
      "13:17CC6BC56Hd1.cI.F1.bHIH1",
      "12:1GHCCB67CC66B5CH1.bI.F1..1IHH1",
      "11:1CGC6B5K7Cc756H1.bI..F1..11",
      "8:11HbK667bKGHHC7b1.cI..F1.11",
      "7:1C7D6HGB7BKKCKKGKC771.cI.bF1b",
      "6:1C7KdG7G66HHGG77BKH.cI.bF1",
      "5:1CDEKcCGfC7KC1CH1.bI.11F1",
      "5:17bKdCK75B665771.17B1..1.HF1",
      "4:1G7cKcCKCBB5BC1b.17G71171GF1",
      "4:1CD77CGCKbGCbBC1.d176C7C7F1",
      "4:1CD7CHHCKKCGGBbC711.c1CCG7KF1",
      "4:1CDDCGG7EKCGG7CcGC1.c1CB7MK1",
      "4:1CD7BC7bC7GC7CHB7b1.c1B67M6G1",
      "4:1C77667dGC7766Cb1.d17M1c",
      "5:17Db7dG7bCGC6CG1.b1CC1",
      "5:1B6DD7cCC71fHH.b171",
      "6:176DbBCbH.f1L1..11",
      "6:11C6bGGBG1.f1GC1",
      "8:1c7BCH1.f1BH1",
      "12:1C7K1.f1B71",
      "12:1CC71.e17b1",
      "12:17K71.f1CC1",
      "11:1C7B1.g1CH",
      "10:1BCC1.h1771",
      "10:177B1.h17B71",
      "10:1CEC1.h1Cc11",
      "10:1d.h1f"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "20:11Hc1",
      "19:1GMe1",
      "19:1LMf1",
      "18:1GLbMe1",
      "18:1KLLMf1",
      "18:1KbMf1",
      "18:1KbH77MMKK1",
      "18:1Kb655CL561",
      "18:1GKL7B7LL671",
      "18:H77LMLLHLHG1",
      "15:1bB367KLM7KL1.dM1",
      "14:1HL6B27bKLLH1.eIM1.d11",
      "13:1LLKK657bKCb1.eIM1.b1HI1",
      "12:1GLLKCB33CbHGG1.eI.F1.1Ib1",
      "13:1K7cC657GGHCG1.dI.F11Ic",
      "13:1GCC6BKGGB66KCG1.dI..FIc",
      "13:1GCC5GKCCHC67B1.eI.1FHb1",
      "13:1GGB6KcHKBG1.d11I1HHFH1b",
      "13:1GC3BCKKHK7C6C1.cMhTT",
      "12:1GCBB6BCb77C7HH.c11HGbF1c",
      "11:1CKKBCGB6565G67H1.c1.1GGF1",
      "12:1CCGCHCBbCC17HG1..1G1GG1F1",
      "13:177KCCB6BG1.17KK11HCGG1F1",
      "13:1667HG66GH1.17CG3BCG11.F1",
      "12:1C66B6CGKKBB1.167K6C1.IM1",
      "12:1CG7B66BCKK771B367K61.IM1",
      "13:1HC6Bb6C7K77B776CC1.M1",
      "13:HL1b33B3671GCC1bB1",
      "13:1H.b1c67c1.b11",
      "13:1H.f16BB61",
      "12:1LH.f1667H1",
      "11:1CGG1.e1177KC1",
      "10:1C7C1.h1661",
      "9:17Cb1.h1BC1",
      "8:1CKCC1.j171",
      "8:1CKC1.j16C1",
      "7:1CCB1.k17C1",
      "6:167731.k177C1",
      "6:17KKG1.k17Kb11",
      "7:1e.j1f"
    ]
  },
  "beast_dire_wolf": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "34:1",
      "29:1.c1",
      "27:1131cJ11.c11",
      "26:13Jd3Jb1..131",
      "19:11..1bJf2JJ3J11331",
      "15:1cJJ113cJe24CJd31",
      "14:133Jn3244Je1",
      "12:11Jj3Jd3bJgC1",
      "11:13Jj33Jd3JiB1",
      "2:11.e1Jb3Jn33JdOOCJJB1",
      "2:1J1..1bJJ3bJn3JeNOOJb1",
      "2:1JJ11Jc3bJo23Jk1",
      "2:1JJ3Jc3cJi3bJJ3cJd3Jd31",
      "3:13iJe3Jh3bJi331",
      "3:13hJf3Jh3b223cJBJJ31",
      "4:113c1bJe3fJd3f1Jb331",
      "6:1c.b1Jd3223cJd3e1.11J11",
      "13:1Jd3fJd3d1.c1",
      "12:13Jb113d12Jc3123b1",
      "11:13b11..13b1.1Jc3113c1",
      "10:1J331.b13b1.b1Jb1..13bJ1",
      "10:1J31.c1331.c1Jb1.b11Jb1",
      "10:1J1.e131.c1Jb1.d1JJ1",
      "10:1J1.f1311.b1JJ1.d1JJ1",
      "10:1J1.f13321..1JJ1.d1JJ1",
      "10:1JJ1.f1d..1J1.d1JJ1",
      "10:11JJ1.l1JJ1.c1331",
      "12:11.m1Jb11.b11",
      "29:1Jb1",
      "30:1c"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "9:1",
      "8:1J1",
      "7:1JJ1",
      "5:11Jb1.p11..1",
      "5:1Jc1.n113311J11",
      "4:1Jc1.l1bJe33J1",
      "3:13Jc31.k133Je33JJ1.c11",
      "3:13Jc31.k1Jg3Jb31c21",
      "3:133Jb1.j11Jh33BB33JJ231",
      "3:133Jb31.h133Jh34NCJd31",
      "3:13bJb1.g13cJe3b44C3Jd1",
      "3:13dJJ1.c1b33Ji3J3bJf1",
      "4:13dJJ1cJb33Jf3J33Jj1",
      "5:13gJe3Jf3bJfCJd1",
      "6:113b213Je3bJc3cJeOOCJJ31",
      "8:1b23Jg33Jd311JfOBJb31",
      "10:1Jh3cJc323Jm1",
      "11:1Jg3323Jd223Jd33Jc331",
      "10:1Jh3bJe3cJb4NN4Jc31",
      "10:1Je3fJd3b233JJONb43J1",
      "10:1Jd323fJb3b22322BNbOB11",
      "10:1Jd32c33Jc3iJONN1",
      "8:113Jd3121223Jc3323gBNb1",
      "8:133Jc11J22113Jb3fJ3dCB31",
      "7:13e1..13dJd3b1b3e11",
      "7:13c11.b13b133Je1.b13c1",
      "7:13311.d1331.113Je1.b13c11",
      "7:1J1.f1331.b1b3Jc1.b113b1",
      "6:13J1.f1331.e113Jb1.c13b1",
      "6:13J1.g13311.e1Jc1.c13b11",
      "5:1J3J1.g13c11.c1JcB1.c13bJ11",
      "5:1J3b1.g13c1.c1JJ3JBC1.b13bJCJ1",
      "5:1e.h1d.d1J3JBC1.c13J4BJ1",
      "31:133B31.d1e",
      "31:1d"
    ]
  },
  "brute_brawler": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "21:1d",
      "19:1167bF1",
      "18:1667Fd1",
      "15:1b6b77Fd1b",
      "14:1B677677Fc77671",
      "11:1b7bKE7b66FF7b1",
      "10:177FF76C7e66761",
      "8:11FF77FF6b77FF77FF771",
      "8:1Fc7c667bFb7c61",
      "7:17F7Fc77667bFe761",
      "7:17677Fc77667bFMLF77671",
      "7:17cFc7b6677EFc7671",
      "6:17iF76b77Fb76B61",
      "5:17F7c67677FF6bB67b66B61.h1",
      "5:1FF77FF7667Fc76B5BB676671.g161b",
      "5:177Fc7567Fd76677F76771.e117KK771",
      "4:17bFb77667Fd7677FF76771.e16KK7KE1",
      "3:177F7c66B667j6B671.e17KK7CC1",
      "2:176Fb7616B67dFe76bB671.b117cE761",
      "2:17e1.1B67cFg7Bb7FF1..17CbEE771",
      "2:1B7b677156677FjBb6FF1..177C7bB11",
      "2:17c677B6c77Fi6BB67b1.17e1",
      "2:1767dC6c77Fh711BB667C17c6611",
      "2:1B77667766576677Fd7F71..1B66F7D76c1",
      "3:1B7c6b767767bFc77B1..1B6F7bB1b",
      "3:167F7F76B6B6bD6c76bBB1..1677B51",
      "3:177Fd6e76677B6B6771..16d1",
      "4:17Fb7b6FF766776BD77B7F71.156671",
      "4:177FF7657Fb667e6B7FF71B5B61",
      "4:177FF7667Fb66D7dB67Fb661b",
      "4:167d66FF766D77E77B667F761",
      "5:1c66767762167cCB667b1",
      "9:16776b1.17711CB6c1",
      "9:1677661.b11..167761",
      "9:167b61.g16761",
      "9:167761.g1676771",
      "9:17FF71.g1677F7711",
      "9:1Fc71.f1c7c61",
      "8:177F7b1.j1d",
      "9:1f"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "21:11.1",
      "16:1d67161c",
      "15:17l11",
      "12:1b77Fb7Fc776c1b",
      "9:1b77FF77Fb766776c7c1",
      "8:17Fc77Fd7c6b7Fc71",
      "6:11F7Fe77Fc767F667Fd1",
      "5:1BKKCFe77Fc76B6F677Fd11",
      "4:1B7EE77F7Fc7e6C767bFF7FF7G1",
      "4:167C7b667d67c6B667b67Fb71",
      "4:1C7bC771bB6b7FF76B677FF767761",
      "3:17cC771.b1B677Fb7567bF7FF761",
      "3:1667c1.b1B6bFc767bFb7F7671",
      "3:17Fb61.c16c7Fb7767F7Fd671",
      "2:17Fc71.b1B676b7Fb767F7GbCK771",
      "2:177Fb71.b1BB7gBB677FbKF771",
      "2:17e1.b16BB77Fc76c7d6761",
      "2:1177F671..167B677Fd7766B11667b1",
      "4:16711.b166B667Fe7661..167FF1",
      "5:11.c1776BB67Ff771..167bF1.c1",
      "11:1BB6676677FF77F761..1667FF1.b11",
      "11:16776676B6776776B1..1667FF1.b11",
      "11:17FF7B676BB6B6BB6C1.166FF771..11",
      "11:17Fb667DD766Bb661.166Fb71",
      "10:167Fb6BB7dBB6c11B6Fb1..1",
      "9:1667Fb76D7dBB6c1.167FF1.11",
      "8:16b7FF71167c1BB6d1667F71.1C1b",
      "8:1676c1..177B1.1Bb6bB677F7B1Kc1",
      "8:17766B1.b1c.b1Bb6B677FF76EbKKE1",
      "8:1766B1.i17C67767hKK7C1",
      "7:17b61.i1B6cBB67b67E7bEKC1..1",
      "7:1FF771.i1B6dGBb6B67dE71.1",
      "6:17d1.e1fBC67C1Bb1b667bBL11",
      "6:1f.l1LGG1.LG1.b1BCLLGc1",
      "25:11.1GL1Gb1bGLLGdL1",
      "25:1.bL1cL1j"
    ]
  },
  "humanoid_centaur": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "33:S.R1",
      "19:1b.jS.R1",
      "18:1Bb1.iS..R1",
      "18:1B141.iS..E1",
      "17:1B1.1C1.hS..E1",
      "17:11.1CCG1.gS.bE1",
      "19:1BCb1.gS.bE1",
      "20:1BCB1.gS.cE1",
      "17:11.1BCC1j.bE1",
      "16:1CC12BCB3Gi.bE1",
      "15:1CCGCBb3Bj.bE1",
      "15:1CcBCGCCBB1g.bE1",
      "15:1CbBBHGbB31.dS.bE1",
      "15:1BC3BCCHHCC41.dS.bE1",
      "14:1BB41BCcBB31.dS..E1",
      "14:1BB11BBCcB3B1.cS..E1",
      "13:11BB313BbCB13B1.cS..R1",
      "11:1bBCC41B3cBB3B1.cS.R1",
      "10:1EE14CB44BB3CCBB3BC1b.S.R1",
      "2:11.c11EE6Ek",
      "2:1E1cEE6bEFEi",
      "2:1Ee6bEbFFEc6Eb",
      "3:166E6c5EbFFEc66Eb66EfFb61",
      "3:16f5EbFE6EdFFEE6556EdFE51",
      "4:1f6EEFFE556cEFEE6b5651Eb11",
      "11:1EEFEE5b66EbFE6c51.1b",
      "11:1Ed65c6Ec665661",
      "10:16EE11E6b116Eb6155661",
      "9:16611..1661..1EFF1.1566E1",
      "9:1E1.c161.b1EFF1..116EE1",
      "9:11.e161.b1EF1.c1EE1",
      "9:1E1.d1661..1EF1.d1E1",
      "9:1E1.d16651..1F1.d1E1",
      "9:1EE1.d1c..1F1.d161",
      "10:1b.k1F11.b11",
      "25:1EFE1",
      "26:1c"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "35:S.R1",
      "20:1b.kS.R1",
      "19:1Bb1.jS..R1",
      "19:1B141.jS..E1",
      "18:1B1.1C1.iS..E1",
      "18:11.1CCG1.hS.bE1",
      "20:1BCb1.hS.bE1",
      "21:1BCB1.hS.cE1",
      "18:11.1BCC1nE1b",
      "17:1CC12BCBGgSgTb",
      "8:1.f1CCGCBb3Bk1bE1b",
      "7:1E1.e1CcBCGCCBB1h.bE1",
      "6:1E1.f1CbBBHGbB31.eS.bE1",
      "4:11EF1.f1BC3BCCHHCC41.eS.bE1",
      "4:1EFF1.e1BB41BCcBB31.eS..E1",
      "3:16Eb1.e1BB11BBCcB3B1.dS..E1",
      "3:16EEF1.e1BB313BbCB13B1.dS..R1",
      "3:16EEF1.d1BCC41B3cBB3B1.dS.R1",
      "3:166Eb1.c14CB44BB3CCBB3BC1b..S.R1",
      "3:16cEE1..1b66Ee",
      "4:16cE611Ei6",
      "5:1165bEe66Ec6",
      "7:1156Ee6Ed61EgFE1",
      "9:1Ef6bEc56EeFbE1",
      "9:1Ef65Ed66Eb6bEFFE61",
      "9:1Ec6EE6bEc6cEEQb6E11",
      "9:1Eb65d6Eb665c6EQQE1",
      "8:1Ec615cEc6556566FQb",
      "7:166Eb115cEc6566E6bFFQ1",
      "6:16d1.156bEc6b116b561",
      "6:1661b..156116EbFF1..16b1",
      "6:161.d161..1bEEFF1..11661",
      "6:1E1.d151.d11EFF1.b1661",
      "6:1E1.e1611.d1EFE1.b1661",
      "5:1EE1.e16b1.c1EFFE1..166E11",
      "5:1661.f1d.b1Ec1.b16Eb1",
      "6:11.p16E61.c1d",
      "26:1b"
    ]
  },
  "construct_golem": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "21:11H1",
      "20:1KHKG11",
      "19:1HKdH1",
      "11:11.e1KLKKGKG1.e11",
      "9:11LK1.c1G11Gc7C1.c1KL11",
      "7:1HGKLK1..1171..VbHCCB11..1LLKH11",
      "6:1VVHGKG611CC6GV.Vb.176GC11BKLKVVG1",
      "5:1VcGb33BK73BC1GVV.1B3KK73BKLKVb1",
      "4:1GVTVGGCC33CHK5B7GbC1BB6KK726KLGVTTV1",
      "4:1GVVGGHCG67CLLKBB7Bb7B6HLH7BCGHKGVVGG1",
      "4:1GbKLK7C3CbLHHB7Bb77KLL7CBCG7LKGc1",
      "3:1GCGKKLCb6CHLKHLbHBHLbKKHC73CbHKbG1",
      "3:1GKcGCGBBKKLLHLGbVGGKKHLKKBBCbHKKGCG1",
      "3:11CbHCb6CKKGGLLHVdHbCKK7B2CCKKGCC1",
      "5:1BBCbB27CHHKLHHVVTVVHHKc7B2BC7C3B1",
      "5:17B3B5237CCKbGVVTbVVGKbCCB5B6B3BC1",
      "5:1B7Bb117CG7GKGVVTbVVGKCGGCB1Bc7B1",
      "4:1CC7C71..1CCGCKKHVVTVVHKbGCC1.1BBCc1",
      "4:1CCG7C1..1BB77CCGVcGGCb771.b1CCHGG1",
      "2:116CCGCC1.b1B7CdVbC67Cb1.c1CCGCBB1",
      "2:1KH6BBC1.d1C73BbCC7BcCC1.d1CB6CHG1",
      "1:11KKHC661.e1Bb5BCCBB37BB1.e1BBCHKG1",
      "1:V.1KLCb1.f1B7B3BCC3B711.f1GGCHGGV",
      "1:VVGGLKCGC1.f1563CbBB1.g1GKbLGVb",
      "1:VbGLGG7C1.e135BBCGCBB311.e1GCKKHGVb",
      "1:VbGLKG71.e1CGCC633BB7Cb1.d1CCGKHGVb",
      "1:VbCKKCC1.e177CCGKGbCbB1.d1GCCKLGVb",
      "1:1CGKLKCC1.d13BBGCKcGCCB3B1.c1CGCKLKCC1",
      "1:1KcCb1.c1GGB73CCKKCb376G1.d1GGCHKKG1",
      "1:1KGG77CC1.c1GKBB63Cd3B6GK1.d1C7B6Kb1",
      "1:1CB7G6BB1.c1GKGBB31Cb3B6CKKC1.c1C6CCBCC1",
      "1:13CCGCBC1.c1CHCC31.1c33CCKC1.b1GC6CGCC1",
      "2:1KCK7BCC1.b1CHCCB1.d1BCCGC1.b1C7BCKGC1",
      "2:1CKKCBb1.b177CC1.e17CC6C1.b1BB3CGGC1",
      "2:1CGCbBC1..1HH7BC1.f1C6HK1.b1CGC7Cb1",
      "2:13BBCb31..1GHG6B1.f1B7Gb1..1BCC7B31",
      "3:1177C11.b1CbBB1.f1B7CGG1.b1C7CC1",
      "5:1b.c1GCbGC1.f1Cd1.c1c",
      "12:1GcCC1.f1CGc1",
      "12:1KGGCb1.f1CGCGC1",
      "12:1CGbC71.f17GbC1",
      "12:1CG7GCB1.f17GGCb1",
      "11:1GHGG7CB1.e1B7BCGKG1",
      "11:1KKGC76B1.f1BB7CKKG1",
      "11:1g.g1h"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "21:1b..1bH1V",
      "20:1Hc1B7CGHG11",
      "17:1bKKHLLHBB7CKGKHV",
      "11:1.c1GGCLLKcGBB67KKHH1",
      "9:11G1cCK3CCKbHGCBb6KKGG1",
      "7:11GGKKHGCC76CbGGHGCBG767KGb1d",
      "7:1GGVGKKGCC76CCVVGVb67KBBCKGCbGHb",
      "6:1GVbGKKGCb6BCCVcC67KC6CGGCCKKGHH11",
      "5:1CVVTVGKKCCBK76CCGdBKLCB7CCBCGKGGC7C1",
      "5:1CGVbGKCb7KH667Cc6GLLCBdCCGCBd1",
      "5:1GeCCKCB7HHG7cCCLLKKB1cC7CBCC7G71",
      "5:1GKKGKKCKKC77KCLHbGGLHKHG1.c176CC6GKGC11",
      "5:1BCGGKKCc7CKbHLLHGbHKG1.c1BCb6BC7CG1",
      "6:1B66CGCbB7CKcHHVbHKGG1.d1BCB6CKGBG1",
      "5:177Bb7CC6BBGKcHVVTVVHG1.f17CBCd1",
      "5:1Cb77B1Bb7CGKbGVTTVVGC1.g11C1B7C1",
      "4:1GGC7b1.1BB7CbKGGVVTVVC1.j1.1b",
      "3:1GbKKC1.b1BB7CbGGVcGC1",
      "2:1CGcHH1.c1BB7CcGVbB1",
      "2:1CGVVHGKC1.c1BfCCB1",
      "2:1CVbGKKG1.d133Bd631",
      "2:1CCVGbKBB1.c173bBb66C1",
      "2:1CbKG67G7GH..1Cb7B6B63CB31",
      "3:1CCKB7KLLCG1.16677CCGGC75CG1",
      "3:1CGBCHGbC7C1C7B6BBCGKC36GCG1",
      "4:1C6GHG67CBGCCGGB3B7CC7BBCGKG1",
      "5:1BCC7CBCCBCCKKB31BCC137CCG7B1",
      "6:1CB7CC6BCBCKCB1.1b.11CbBBH1",
      "7:1CCB1CB6C7C71.g1BbCGG1",
      "8:1b.13CGG71.h1BbCC1",
      "11:1C3CbB1.h1CCGG71",
      "11:17CC771.i1B7CGC1",
      "10:177CbG1.i1BB7CG1",
      "10:17CbGC1.i1B7Cb1",
      "10:1C7CGGC1.i1B7CC671",
      "10:1CKKGC1.j1B7bKKG1",
      "9:1CCKKC71.k1g",
      "10:1e"
    ]
  },
  "fiend_imp": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "3:1j.g11.g1S.e1c",
      "3:11OgN1..1T.b1O1.f11.c11ObN1",
      "5:11NONcOO11O1.b1OO11T1bSEO1.11NONNO1",
      "7:1OcNbOb1.c1OONNObNbE1ONbOOT",
      "7:1OfNNO1.c1NOfNNOONbOO1",
      "8:1OdNc1.1bENOgNENcOOS",
      "8:1OcNd1.1OONOePPOONcONNS",
      "7:1OONOcNb1.1OONNOfPONcOb1",
      "8:11OcNc1.1OONNOPObPbONcOO11",
      "10:1OdNb1.1OdTOOPPOONbOO1",
      "11:1OcNbO1SNNOOPTOOPObNbO1",
      "11:1O11OONbONbOPObPPONe1",
      "11:11..1OONNONcOgN1c",
      "16:11NOeNNOONbO1",
      "18:1OdPNbONb1",
      "17:1OgNe1",
      "16:1ObNbOOPOONbO1",
      "14:11ObNcOPbONNObS",
      "8:11S.b1Ob1ENNOcPON1NObQ",
      "7:1Ob1..S1O1.1NNOeS.1NOO1",
      "6:1NOO1.d11.1ONOOQQPNS..1NOO1",
      "6:11NN1.f1ObNObNbT.1NNO1",
      "8:1N1.e1NNOONNONNOO1.1bE1",
      "9:1O1.b11NbOONN1NNOb1.b1",
      "10:1N1bNbENNOO1.1NNOO1",
      "11:1fENc1.1NbO1",
      "18:1NbS11Nc1",
      "17:1NbS..1Nb1",
      "17:1NN1.c1N1",
      "17:1NOO1.b1OO1",
      "18:1N1.d11",
      "19:11",
      "",
      "",
      "",
      "",
      ""
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "18:11",
      "18:1O1.f11",
      "18:1OO1.e1O1",
      "13:11.c1OO1bTSSOO1.b11",
      "10:1bON1.b1OgNO1..1O1",
      "8:S1OcNE1.b1NOPObPON1.1OO1",
      "7:1NOONbOSE11SNOOPObPPOO1NN1",
      "6:1ObNcOSDOONObPbOPPONcS",
      "5:1NONNONNOOE1ObNOPOcPPONb1",
      "4:TNONNOONONO1.1OcPONOdNb1",
      "4:1OgNOOSEOcQObPbTNb1.b11",
      "3:SNONObNObNONSENNOPeONc1.bSO11S",
      "3:1OO1OfNOcNNOcPbObNO1.cTObT",
      "3:11S.SOfNNOONbPONOONOO1b..S1S.SOS",
      "3:1.c1dObNbOONNOONOb1.d1OOTOOT",
      "13:1bSNNOcNNOb1.eTQPOQbT",
      "17:1NOOPOONcOTSb..1QeP1",
      "17:1ONOdNNONObQ11QhSS",
      "6:11.g1NOONOcNNONbOQQPPQbTbQQPS",
      "6:1O1.f1ObNOhNObQcTdQQS",
      "5:1NOO1.dSNOcNbOfNNTOQbTdQQS",
      "5:11OO1.d1OfNNOE11Nb1.TQbTdQOS",
      "7:11.d1NObPObNONT..1c..TQbTbQQ1",
      "7:1O1.b1NbObNbOb1.hTQeOS",
      "7:1OOS11ONbOcNNOc1.h11QQP1S",
      "8:1OONb1SNNObEENOb1.j11S",
      "9:1d.1NNOONSNd1",
      "15:1Nb11ENc1",
      "15:1NN1..1Nb1",
      "14:1Nb1.b1NN1",
      "15:1OO1.c1ON1",
      "15:1OO1.d11",
      "15:1NN1",
      "16:11",
      "",
      "",
      "",
      "",
      ""
    ]
  },
  "undead_necromancer": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "35:UU",
      "34:UUJ1",
      "34:Uc",
      "17:1d.jUTTUU1",
      "15:11Jd1.iUTbUU",
      "14:1Jg11.fUUTbUJ1",
      "13:11JgUJ1.dUbTbUB1",
      "15:1JdU1141.dUbTTUUB1",
      "15:1Jd1d.e1UTTUJ1",
      "15:1JbU41cC1.d1UUTUJ1",
      "14:1JbUU4414JJ1.d1UbJJ1",
      "14:1JbU4b144J1.d1UJJUJ1",
      "13:1Jc1h.e1UUJ1",
      "13:1Jc1f4J1.d1BB1",
      "14:1Jb1f41.e1CC1",
      "13:14Jc1d4J1.e1C1",
      "12:1Jf411Jb1.e171",
      "12:1Jg4Jd1.d1C1",
      "12:1JJ4JUUJJ4Jc41.d1C1",
      "11:1Jc44JUJUJb4J1.d171",
      "11:1Jc4JcUCJJ4J1.c1BB1",
      "11:1Jb44JdCJd1cJUU1",
      "10:1Jc4JbUJCLUJJ4JdUb1",
      "10:1Jb414JcCCJb3Jc4Ub1",
      "9:1Jd44JdC6J44Jc44B1",
      "9:1Jd44JdCJJ44Jc44B1",
      "9:1JcU4cJbC4dJb4BC1",
      "9:1JbUJUUJ34B7b4344Jb3B1",
      "9:1Jb4JUb4BC7B7143144J3B1",
      "9:1JJU44UUJ4b64J441.14J4B1",
      "10:1JJ4bJe44JJ1.11B4B1",
      "10:1J43bJi1.L.11B1",
      "10:1J43bJi1.L.b11",
      "10:1J433Jj1.LL..11",
      "11:1434Jk1.c11",
      "11:144JdUJcUJJ1.b11",
      "12:1JeUJb4UJJ1.b11",
      "12:1JeUJf1.b11",
      "12:1JeUJcUJJ1.b11",
      "11:1JkUJJ1.b11",
      "11:1Jo1..11",
      "10:1Jp1..11",
      "9:1Jh4Jh1.11",
      "8:1Ji4Jc4Jd1C1",
      "8:1BJcUJb4Jd4Jd1B1",
      "9:11JbUUJ4JBJc43BJJ1.11",
      "11:1BbJ341f3b1..1",
      "12:1e.f1b"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "5:U.z.eTTU",
      "4:UU.k1c.pUTTU",
      "4:Ub.h11JbUU1.kUcTUU",
      "4:Uc.f1JeUU1U.hUbTTUc",
      "4:Uc.e1JfUbJU.gTTUTUf",
      "4:Uc.e14JdUJ41JU.fUTbUUTTUc",
      "3:UdM.e1JcU41bJU.fUTUbTcUc",
      "2:Uf.e1JbU41c61.fUTUUTTUUTTUb",
      "2:UbTUb.e1JbU4U41C7J1.eUTUTTUcTUb",
      "2:UbTUb.d1Jc42U4422J1.eUcTUbTTUb",
      "2:Uf.c14Jc1141211J1.fUbTJUTTUUTU",
      "2:Ue.d1JbU41e24J1.eUhTUU",
      "4:Uc.d1JJ4J41e2JJ1.fUcJUUTU",
      "4:UU.f14Jd1c2Jc1.c11Ug",
      "3:Ub1.d1JgB1Jf1cUJUe",
      "3:UbJ1.c14Jb4JoUJUU1U",
      "3:1Uc1cJb4JUJc6J6JhUJJ1",
      "4:1UbJUJUJc44JcLCBJ4bJdU441",
      "5:UcJf14JbBCLBJ434JdC431",
      "6:14J4UJd2JdBCBJJ23JdC431",
      "6:1434UJc43JJUJbCJb23JdC441",
      "6:14327Jc43JdCCJb244J1JJ7431",
      "6:1434B4JJ4bJeCJb4341.1JB41",
      "6:1434C6B4b34JdCJJ44341..1c",
      "6:1J447B34d7J4JJ4c3bB1",
      "6:1B4BB33443247CC7CC7C4d1",
      "6:1Bb43d4c77C774c34J1",
      "6:UJJ43b4cJc34bJJ44334J1",
      "6:1JJ434dJcUJJ6DJJ4eJ1",
      "5:1JJ4bJJ33Jg6BJb4dJJ1",
      "4:1Jb44JJ433Jg6DJb4c33JJ1",
      "3:1Jb44Jb33JdUJb6DJb4bJ334JJ1",
      "2:1Jb44Jb433Jh6DJc44J4bJJ1",
      "2:1Jb4Jb44324Jg674UJJ434J434JJ1",
      "1:1JeB443b4JbUJcBC4JUJJ4bJ34JJ1",
      "1:1Jb44JBJ33J4JcUJc6CBJUJJ4b1b4JJ1",
      "1:1Jb1d43JdUJd6DBJUJb11.b1JJ1",
      "2:1J1.d144JiBD3Jc1.d1J1",
      "2:1J1.c14b334BJeBbJc1.e11",
      "3:11.b14bBBJbCJdBb4Jc1.d1",
      "3:11..14433B4JcBJf4Jc1",
      "4:1..14434JeBJdBJ4Jd1",
      "8:11Jf4Jg4Jd1",
      "10:144Jc4Jf4e1",
      "11:1BB431o",
      "11:1d"
    ]
  },
  "boss_tomb_lord": {
    "idle0": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "27:1.w1U11",
      "27:1.e1.n1cJJ11",
      "27:1.e11.l1.c11JJ11",
      "26:11.f11.r144J1",
      "25:11.c1.b11.s14J1",
      "19:1.d11.cU.c11.d1.l1J4J1",
      "18:11.d11..11U11.1J1.d11.f1b.b14J1",
      "11:Q.d1J1.d1J11BCJBB1JJ1.c1J1.e1UUJ1..14J1",
      "11:PQ.c1J1.d1BJBBJUBJb1.d1J1.eUbJ1..14J1",
      "9:QHPQ.d11.e14BJcB41.e1J1.e1JUJ1.1U4J1",
      "9:QHPQQ.c11.f1BMJJMB31.f1.cH1..1bU.1J4b1",
      "10:HPQQ.l1JCMbBB1.f1.cUb.d1J441b",
      "10:QPQHQ.j14BGGMBB31.kUc.bUUJ41",
      "7:QQ.QPPQQ.f1..1J223MGM34J1..1.hUUJ1bJJ41",
      "7:QbPQPPQ.g11JJ234MBB144J1b.i1Jf1",
      "8:QPPNNPQ.b1d44JJ4J2MG3134BJJ41.11.e1JJ41141",
      "8:QPPNNPQ.c1Jc4J4JB3342BBJCJc1J1.e1JJ1..1",
      "7:QbPNPPH.c1CJf4JBJJBJJBJcC1.f1J1",
      "7:QTbPPQQH.c1Je4Je4CJcC1.g1J1",
      "7:QTeQQ.c144JJCB4JbUJJ44Bb4b1.f1J1",
      "6:QTdQTTQ.b11J334bJf4b1144J1.f11",
      "6:QTQdTTQ.d1JJ34Jh44144J1.g11",
      "6:TTPcQTTQ.c1JJ4bJbCJc4B434Jb1.e1J1",
      "6:QTPdQTP1cJb4bJC4CJGJ44JJ44Jc1eU31",
      "6:QTTPNPPQPPNUJc44134J44Jb44JJ13JeCJb4M1",
      "7:QbPNPcNHJb441.14B44JB434J1.14JcUJc4J1",
      "11:QbNbJc441..1B434C4bJ1..144JJU4JJ4J1",
      "14:1bJc41..134134b34J1..144JJC4114J1",
      "14:1NNJb441..14J11GM44B41.b14Jb41141",
      "14:1NNJb41.b14J4BJc4J41.b14JJ411J1",
      "14:11NJJ41.c14J44JUJJBJJ1.b14c1b",
      "14:11NJJ41.b14dJJB42441.c144B141",
      "14:11N431.b1Jb44BBC434CJJ1.c14J4b1.dU",
      "13:144J41.c1JJB2Jc4b1CJJ1.c14JJ41.d1",
      "7:U.d144J1.c1Jb4bJdB44JJ1.d1JJ41",
      "7:1.e1J1.c1JJ4cJeCJ4bJ1.d1441",
      "14:11.c1J434JB4JeC1J4bJ1.c1JJ1",
      "21:134JJ42JeC1Jb41.d1c",
      "6:1.m13Jb11Jf11JJ431.c1..1.f1",
      "6:1.l14JbB14Jf11Jb41.b11.i1U",
      "5:11.k13Jc214Jf114Jb411.11.i11",
      "4:11.d11.b1b44Jc132Jf221Jc441J1.j11",
      "3:1NP.dPb.11N4Jd1242Jf4324Jc4NN1.k1PQ1",
      "3:11.eP1.c1Jd11442Jf3341CJcNb1.jPNQ1",
      "2:1N1.bP.bQ.b1NJc21441JcUJb23421JcNc1.i1NNP",
      "2:1NP1.PP.d11NNJc14434Jg434411JbNc1.eP.b1NNP",
      "3:1PcQ.d1NbJb142443CJf34J4cJJNc1.eP..PNbP",
      "4:1PbQ.c1.1NNJJ4d34Jh4eJJNb11.dQP.1Nb1",
      "4:PNPb.e1NNJJ4224cJh4d14JNN1.fPPQNPb",
      "4:1NNPc.c1NNJJ1234b1JgC4c1.14Nb1..P..PNcPP",
      "3:PNbPcQ.c1NJ1.13C4cJeC4cG1..11NN1.PP..1NPc",
      "3:PbNPQPb.c1N1.b1414bCJd1441b..11.11..PQ.PPQPb.cP",
      "1:1..PcTPPQ.PP.1N1.b11.1411Jc4231..1..11.1P.QPP.1PQPNP.bPP",
      "1:PP..PNPQPb.PbQ11.c1..1..1JJC41b..1..11..P.PPQ.PQQNbP..PP",
      "1:PPQ..1PPQPN1Pc.1.f1.b1J41.g11..HPbN1PQQPPNNPb",
      "2:1NP1NNPQQPcQ.n11.h1..QPNPPNPQbPPNN1",
      "3:1NcPPQbPb.n1.lPQPPQPQQPPQPPNPP",
      "3:1NNPdQTQPb.z.bPQcPPTPbNNP",
      "4:P11PNPQPPTTQQP1UU.1n.fPbQTTQdPPN1P",
      "7:1P1PQPPTTQQUJJ1Gf1e.dU1bPQQTTQPQTPd",
      "10:PcQQTQUc1cU11.fUb1dQQTQQPd"
    ],
    "atk1": [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "32:S",
      "",
      "",
      "",
      "48:T",
      "",
      "",
      "",
      "52:Q",
      "",
      "15:P.k1.w1Q11",
      "28:1.e1.n1cJJ11",
      "10:Q.p1.e11.l1.c11JJ11",
      "27:11.f11.r144J1",
      "26:11.c1.b11.pP..14J1",
      "20:1.d11.cU.c11.d1.l1J4J1",
      "12:T.e11.d11..11U11.1J1.d11.f1b.b14J1",
      "12:Q.d1J1.d1J11BCJBB1JJ1.c1J1.e1QQJ1..14J1",
      "12:QT.c1J1.d1BJBBJUBJb1.d1J1.eQbJ1..14J1",
      "10:QHPQ.d11.e14BJcB41.e1J1.e1JQJ1.1Q4J1",
      "10:QHQQT.c11.f1BMJJMB31.f1.cH1..1bQ.1J4b1",
      "11:HPTQ.l1JCMbBB1.f1.cQb.d1J441b",
      "11:QbHT.j14BGGMBB31.kQc.bQQJ41",
      "8:TQ.TPQTQ.f1..1J223MGM34J1..1.hQQJ1bJJ41",
      "8:QQTPQPQQ.g11JJ234MBB144J1b.i1Jf1",
      "9:TPQNNPT.b1d44JJ4J2MG3134BJJ41.11.e1JJ41141",
      "9:QQPNNQQ.c1Jc4J4JB3342BBJCJc1J1.e1JJ1..1",
      "8:QQTQNQPH.c1CJf4JBJJBJJBJcC1.f1J1",
      "8:QTbQPQTH.c1Je4Je4CJcC1.g1J1",
      "8:TfQQ.c144JJCB4JbUJJ44Bb4b1.f1J1",
      "7:Ti.b11J334bJf4b1144J1.f11",
      "7:QTTQQTQTTQ.d1JJ34Jh44144J1.g11",
      "7:TTPQPQQTTQ.c1JJ4bJbCJc4B434Jb1.e1J1",
      "7:TTQPQPQQTP1cJb4bJC4CJGJ44JJ44Jc1eU31",
      "7:QTTQNQPQPQNUJc44134J44Jb44JJ13JeCJb4M1",
      "8:TQbNQPQPNHJb441.14B44JB434J1.14JcUJc4J1",
      "12:QTQNbJc441..1B434C4bJ1..144JJU4JJ4J1",
      "15:1bJc41..134134b34J1..144JJC4114J1",
      "15:1NNJb441..14J11GM44B41.b14Jb41141",
      "15:1NNJb41.b14J4BJc4J41.b14JJ411J1",
      "15:11NJJ41.c14J44JUJJBJJ1.b14c1b",
      "15:11NJJ41.b14dJJB42441.c144B141",
      "15:11N431.b1Jb44BBC434CJJ1.c14J4b1.dU",
      "14:144J41.c1JJB2Jc4b1CJJ1.c14JJ41.d1",
      "8:U.d144J1.c1Jb4bJdB44JJ1.d1JJ41",
      "8:1.e1J1.c1JJ4cJeCJ4bJ1.d1441",
      "15:11.c1J434JB4JeC1J4bJ1.c1JJ1",
      "22:134JJ42JeC1Jb41.d1c",
      "7:1.m13Jb11Jf11JJ431.c1..1.f1",
      "7:1.l14JbB14Jf11Jb41.b11.i1U",
      "6:11.k13Jc214Jf114Jb411.11.i11",
      "5:11.d11.b1b44Jc132Jf221Jc441J1.j11",
      "4:1NQ.dQPQ.11N4Jd1242Jf4324Jc4NN1.k1PQ1",
      "4:11.eP1.c1Jd11442Jf3341CJcNb1.jPNQ1",
      "3:11.eP1.c1Jd11442Jf3341CJcNb1.jPNT1",
      "2:1N1.bP.bT.b1NJc21441JcUJb23421JcNc1.i1NNP",
      "2:1NQ1.PQ.d11NNJc14434Jg434411JbNc1.eP.b1NNP",
      "3:1PQPQQ.d1NbJb142443CJf34J4cJJNc1.eQ..PNbP",
      "4:1PQPQ.c1.1NNJJ4d34Jh4eJJNb11.dTP.1Nb1",
      "4:PNPQP.e1NNJJ4224cJh4d14JNN1.fPQTNPQP",
      "4:1NNPQPQ.c1NNJJ1234b1JgC4c1.14Nb1..Q..PNcQP",
      "3:QNbQPQPQ.c1NJ1.13C4cJeC4cG1..11NN1.QP..1NQPQP",
      "3:PQPNPTPQP.c1N1.b1414bCJd1441b..11.11..PT.QPQPQP.cP",
      "1:1..PQPQTQPQ.QP.1N1.b11.1411Jc4231..1..11.1P.QQP.1QbNQ.bQP",
      "1:PQ..PNPQPQP.PQPQ11.c1..1..1JJC41b..1..11..Q.QPQ.QQTNbQ..PP",
      "1:PPQ..1QPQPN1QPQP.1.f1.b1J41.g11..HQPQN1PTQQPNNQPQ",
      "2:1NQ1NNQQTPQPQQ.n11.h1..QQNQPNPTQQPQNN1",
      "3:1NcPQbTQPQ.n1.lQbPQPTQQPQPQNQP",
      "3:1NNQPQPQTTQQPQ.z.bPQQTQQPTPQPNNQ",
      "4:P11QNQTQPTTQTQ1UU.1n.fPQPQTTQQTQbPN1Q",
      "7:1Q1QbPTTQQUJJ1Gf1e.dU1bQTQTTQQTTPQPQP",
      "10:PcQQTQUc1cU11.fUb1dQQTQQPd"
    ]
  }
};

function decodeMonsterRowToIndices(encoded, width) {
  const out = new Uint8Array(width);
  if (!encoded) return out;
  const sep = encoded.indexOf(':');
  const lead = sep >= 0 ? Math.max(0, Number(encoded.slice(0, sep)) || 0) : 0;
  const body = sep >= 0 ? encoded.slice(sep + 1) : encoded;

  let cursor = Math.min(width, lead);
  let prevIdx = 0;
  for (let i = 0; i < body.length && cursor < width; i += 1) {
    const code = body.charCodeAt(i);
    if (code >= 97 && code <= 122) {
      const repeat = code - 96;
      for (let r = 0; r < repeat && cursor < width; r += 1) {
        out[cursor] = prevIdx;
        cursor += 1;
      }
    } else {
      const ch = body[i];
      const idx = DEFAULT_GLYPH_TO_INDEX[ch] ?? 0;
      out[cursor] = idx;
      prevIdx = idx;
      cursor += 1;
    }
  }
  return out;
}

function decodeKeyframeMatrix(rowsEnc, cw, ch) {
  const mat = new Array(ch);
  for (let y = 0; y < ch; y += 1) {
    mat[y] = decodeMonsterRowToIndices(rowsEnc[y] || '', cw);
  }
  return mat;
}

function cloneMatrix(mat, cw, ch) {
  const out = new Array(ch);
  for (let y = 0; y < ch; y += 1) {
    const row = new Uint8Array(cw);
    row.set(mat[y]);
    out[y] = row;
  }
  return out;
}

function createEmptyMatrix(cw, ch) {
  const out = new Array(ch);
  for (let y = 0; y < ch; y += 1) {
    out[y] = new Uint8Array(cw);
  }
  return out;
}

function shiftUpperBodyMatrix(cell, cw, ch, dy = 1, dx = 0, splitFromBottom = 12) {
  const out = createEmptyMatrix(cw, ch);
  const hip = Math.max(1, ch - splitFromBottom);
  for (let y = hip; y < ch; y += 1) {
    out[y].set(cell[y]);
  }
  if (dy < 0 && hip < ch) {
    for (let bridgeY = Math.max(0, hip + dy); bridgeY < hip; bridgeY += 1) {
      for (let x = 0; x < cw; x += 1) {
        const nx = x + dx;
        if (nx >= 0 && nx < cw && cell[hip][x] > 0) {
          out[bridgeY][nx] = cell[hip][x];
        }
      }
    }
  }
  for (let y = 0; y < hip; y += 1) {
    const ny = y + dy;
    if (ny >= 0 && ny < ch) {
      for (let x = 0; x < cw; x += 1) {
        const nx = x + dx;
        if (nx >= 0 && nx < cw && cell[y][x] > 0) {
          out[ny][nx] = cell[y][x];
        }
      }
    }
  }
  return out;
}

function buildMoveCycleMatrices(idle0, cw, ch, gait) {
  if (gait === 'flying') {
    return [
      shiftUpperBodyMatrix(idle0, cw, ch, -2, 1, 1),
      cloneMatrix(idle0, cw, ch),
      shiftUpperBodyMatrix(idle0, cw, ch, 1, 0, 1),
      shiftUpperBodyMatrix(idle0, cw, ch, -1, -1, 1)
    ];
  }

  const isQuad = gait === 'quadruped';
  const hip = ch - (isQuad ? 9 : 13);
  const f0 = createEmptyMatrix(cw, ch);
  const f2 = createEmptyMatrix(cw, ch);

  for (let x = 0; x < cw; x += 1) {
    if (idle0[hip][x] > 0) {
      f0[hip - 1][Math.min(cw - 1, x + 1)] = idle0[hip][x];
      f2[hip - 1][x] = idle0[hip][x];
    }
  }
  for (let y = 1; y < hip; y += 1) {
    for (let x = 0; x < cw; x += 1) {
      if (idle0[y][x] > 0) {
        f0[y - 1][Math.min(cw - 1, x + 1)] = idle0[y][x];
        f2[y - 1][x] = idle0[y][x];
      }
    }
  }

  let minLegX = cw;
  let maxLegX = -1;
  for (let y = hip; y < ch; y += 1) {
    for (let x = 0; x < cw; x += 1) {
      if (idle0[y][x] > 0) {
        if (x < minLegX) minLegX = x;
        if (x > maxLegX) maxLegX = x;
      }
    }
  }
  const midX = maxLegX >= minLegX ? Math.floor((minLegX + maxLegX) * 0.5) : Math.floor(cw * 0.5);

  for (let y = hip; y < ch; y += 1) {
    for (let x = 0; x < cw; x += 1) {
      const v = idle0[y][x];
      if (v === 0) continue;
      let nx0;
      let ny0;
      let nx2;
      let ny2;
      if (x >= midX) {
        nx0 = Math.min(cw - 1, x + 1);
        ny0 = Math.max(hip, y - 1);
        nx2 = Math.max(0, x - 1);
        ny2 = y;
      } else {
        nx0 = Math.max(0, x - 1);
        ny0 = y;
        nx2 = Math.min(cw - 1, x + 1);
        ny2 = Math.max(hip, y - 1);
      }
      f0[ny0][nx0] = v;
      f2[ny2][nx2] = v;
      if (y === hip) {
        f0[hip][nx0] = v;
        f2[hip][nx2] = v;
      }
    }
  }

  const f1 = cloneMatrix(idle0, cw, ch);
  const f3 = shiftUpperBodyMatrix(idle0, cw, ch, 1, 0, isQuad ? 8 : 11);
  return [f0, f1, f2, f3];
}

function buildHitMatrix(idle0, cw, ch) {
  const out = createEmptyMatrix(cw, ch);
  for (let y = 0; y < ch; y += 1) {
    const ratio = Math.max(0, (ch - 1 - y) / Math.max(1, ch - 1));
    const dx = -Math.round(2 * ratio);
    for (let x = 0; x < cw; x += 1) {
      const nx = x + dx;
      if (nx >= 0 && nx < cw && idle0[y][x] > 0) {
        out[y][nx] = idle0[y][x];
      }
    }
  }
  return out;
}

function mirrorMatrixHorizontally(matrix, width, height) {
  const mirrored = new Array(height);
  for (let y = 0; y < height; y += 1) {
    const srcRow = matrix[y];
    const dstRow = new Uint8Array(width);
    for (let x = 0; x < width; x += 1) {
      dstRow[x] = srcRow[width - 1 - x];
    }
    mirrored[y] = dstRow;
  }
  return mirrored;
}

const DECODED_ARCHETYPE_MATRICES = (() => {
  const table = {};
  let currentY = 0;
  const layout = {};

  for (const archetypeId of MONSTER_ARCHETYPE_ORDER) {
    const spec = MONSTER_ARCHETYPE_CATALOG[archetypeId];
    const kf = COMPACT_MONSTER_KEYFRAMES[archetypeId];
    const cw = spec.width;
    const ch = spec.height;
    const isFlying = spec.gait === 'flying';

    const idle0 = decodeKeyframeMatrix(kf.idle0, cw, ch);
    const atk1 = decodeKeyframeMatrix(kf.atk1, cw, ch);
    const idle1 = shiftUpperBodyMatrix(idle0, cw, ch, isFlying ? -1 : 1, 0, isFlying ? 3 : 12);
    const moveFrames = buildMoveCycleMatrices(idle0, cw, ch, spec.gait);
    const atk0 = shiftUpperBodyMatrix(idle0, cw, ch, -1, -1, isFlying ? 3 : 12);
    const hit0 = buildHitMatrix(idle0, cw, ch);

    const statesMap = {
      idle: [idle0, idle1],
      move: moveFrames,
      attack: [atk0, atk1],
      hit: [hit0]
    };

    const rightCols = [];
    const leftCols = [];
    const stateOffsets = {};

    for (const stateName of ['idle', 'move', 'attack', 'hit']) {
      const framesMat = statesMap[stateName];
      const startCol = rightCols.length;
      stateOffsets[stateName] = Object.freeze({
        startCol,
        frames: framesMat.length,
        frameDurationMs: MONSTER_STATE_SPECS[stateName].frameDurationMs
      });
      for (let f = 0; f < framesMat.length; f += 1) {
        const matRight = framesMat[f];
        rightCols.push(matRight);
        leftCols.push(mirrorMatrixHorizontally(matRight, cw, ch));
      }
    }

    layout[archetypeId] = Object.freeze({
      archetypeId,
      width: cw,
      height: ch,
      isBoss: spec.isBoss,
      rightRowY: currentY,
      leftRowY: currentY + ch,
      states: Object.freeze(stateOffsets)
    });

    table[archetypeId] = {
      width: cw,
      height: ch,
      rightRowY: currentY,
      leftRowY: currentY + ch,
      rightCols,
      leftCols
    };

    currentY += ch * 2;
  }

  const atlasWidth = TOTAL_MONSTER_COLS * MONSTER_CELL_SPECS.boss.width;
  const atlasHeight = currentY;

  return Object.freeze({
    table,
    layout: Object.freeze(layout),
    atlasWidth,
    atlasHeight
  });
})();

export function normalizeMonsterState(state) {
  if (typeof state !== 'string') return 'idle';
  const s = state.trim().toLowerCase();
  if (s === 'idle') return 'idle';
  if (
    s === 'move' ||
    s === 'walk' ||
    s === 'patrol' ||
    s === 'chase' ||
    s === 'return' ||
    s === 'flee'
  ) {
    return 'move';
  }
  if (s === 'attack' || s === 'cast' || s === 'telegraph') {
    return 'attack';
  }
  if (s === 'hit' || s === 'hurt' || s === 'stun' || s === 'dead' || s === 'death') {
    return 'hit';
  }
  return 'idle';
}

export function normalizeMonsterDirection(dir) {
  if (typeof dir === 'number') {
    return dir < 0 ? 'left' : 'right';
  }
  if (typeof dir === 'string') {
    const d = dir.trim().toLowerCase();
    if (
      d === '-1' ||
      d === 'left' ||
      d === 'w' ||
      d === 'west' ||
      d === 'sw' ||
      d === 'nw' ||
      d === 'up' ||
      d === 'n' ||
      d === 'north'
    ) {
      return 'left';
    }
    if (
      d === '1' ||
      d === 'right' ||
      d === 'e' ||
      d === 'east' ||
      d === 'se' ||
      d === 'ne' ||
      d === 'down' ||
      d === 's' ||
      d === 'south'
    ) {
      return 'right';
    }
  }
  return 'right';
}

export function resolveMonsterArchetype(monsterDef) {
  let tpl = null;
  let rawId = '';

  if (typeof monsterDef === 'string') {
    rawId = monsterDef.trim();
  } else if (monsterDef && typeof monsterDef === 'object') {
    tpl = monsterDef.tpl && typeof monsterDef.tpl === 'object' ? monsterDef.tpl : monsterDef;
    rawId = String(
      tpl.id ||
        monsterDef.id ||
        monsterDef.monsterId ||
        tpl.sprite ||
        monsterDef.sprite ||
        ''
    ).trim();
  }

  const normalizedId = rawId.toLowerCase();
  const spriteHint = String(tpl?.sprite || monsterDef?.sprite || '')
    .trim()
    .toLowerCase();
  const explicitBoss = Boolean(
    tpl?.isBoss === true ||
      monsterDef?.isBoss === true ||
      String(tpl?.tier || tpl?.grade || tpl?.rank || '').toLowerCase() === 'boss'
  );

  let archetypeId =
    MONSTER_ID_ARCHETYPE_MAP[normalizedId] ||
    (MONSTER_ARCHETYPE_CATALOG[normalizedId] ? normalizedId : null) ||
    MONSTER_ID_ARCHETYPE_MAP[spriteHint] ||
    (MONSTER_ARCHETYPE_CATALOG[spriteHint] ? spriteHint : null);

  if (!archetypeId) {
    if (explicitBoss) {
      archetypeId = 'boss_tomb_lord';
    } else {
      const atkType = String(tpl?.attackType || '').toLowerCase();
      const aiType = String(tpl?.ai || '').toLowerCase();
      const sizeType = String(tpl?.size || '').toLowerCase();
      if (atkType === 'magic' || aiType === 'summoner') {
        archetypeId = 'undead_necromancer';
      } else if (atkType === 'bow' || aiType === 'ranged') {
        archetypeId = 'undead_skeleton';
      } else if (sizeType === 'small') {
        archetypeId = 'beast_hound';
      } else if (sizeType === 'large') {
        archetypeId = 'construct_golem';
      } else {
        archetypeId = 'humanoid_orc';
      }
    }
  }

  if (explicitBoss && !MONSTER_ARCHETYPE_CATALOG[archetypeId]?.isBoss) {
    archetypeId = 'boss_tomb_lord';
  }

  const cat = MONSTER_ARCHETYPE_CATALOG[archetypeId] || MONSTER_ARCHETYPE_CATALOG.humanoid_orc;
  const cell = cat.isBoss ? MONSTER_CELL_SPECS.boss : MONSTER_CELL_SPECS.normal;

  return Object.freeze({
    monsterId: normalizedId || cat.archetypeId,
    archetypeId: cat.archetypeId,
    archetype: cat.archetypeId,
    category: cat.category,
    label: cat.label,
    width: cell.width,
    height: cell.height,
    isBoss: cell.isBoss,
    anchorX: Math.floor(cell.width * 0.5),
    anchorY: cell.height,
    scale: cat.scale,
    hudOffsetY: cat.hudOffsetY,
    hpBarWidth: cat.hpBarWidth,
    shadowRx: cat.shadowRx,
    shadowRy: cat.shadowRy
  });
}

function resolvePalette33(paletteInput) {
  let colors32 = VALTRA_PALETTE_32;

  if (Array.isArray(paletteInput)) {
    if (paletteInput.length === 33 && paletteInput[0] === null) {
      colors32 = paletteInput.slice(1);
    } else if (paletteInput.length === 32) {
      colors32 = paletteInput;
    } else {
      throw new Error(
        `Monster atlas requires a 32-color palette, received length ${paletteInput.length}`
      );
    }
  } else if (paletteInput && typeof paletteInput === 'object') {
    if (Array.isArray(paletteInput.VALTRA_PALETTE_32)) {
      colors32 = paletteInput.VALTRA_PALETTE_32;
    } else if (Array.isArray(paletteInput.colors) && paletteInput.colors.length === 32) {
      colors32 = paletteInput.colors;
    }
  }

  const normalized = new Array(33);
  normalized[0] = null;
  for (let i = 0; i < 32; i += 1) {
    const hex = normalizeHexColor(colors32[i]);
    if (!hex) {
      throw new Error(`Invalid HEX color at palette index ${i + 1}: "${String(colors32[i])}"`);
    }
    normalized[i + 1] = hex;
  }
  return Object.freeze(normalized);
}

function createOffscreenSurface(width, height, customFactory = null) {
  try {
    if (typeof customFactory === 'function') {
      const custom = customFactory(width, height);
      if (!custom) return null;
      if (custom.surface && custom.ctx) return custom;
      const cCtx = typeof custom.getContext === 'function' ? custom.getContext('2d') : null;
      if (!cCtx || typeof cCtx.fillRect !== 'function') return null;
      custom.width = width;
      custom.height = height;
      cCtx.imageSmoothingEnabled = false;
      return { surface: custom, ctx: cCtx };
    }
    if (typeof document !== 'undefined' && typeof document?.createElement === 'function') {
      const canvas = document.createElement('canvas');
      if (canvas) {
        canvas.width = width;
        canvas.height = height;
        const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
        if (ctx && typeof ctx.fillRect === 'function') {
          ctx.imageSmoothingEnabled = false;
          return { surface: canvas, ctx };
        }
      }
    }
    if (typeof OffscreenCanvas === 'function') {
      const offscreen = new OffscreenCanvas(width, height);
      const ctx = offscreen.getContext('2d');
      if (ctx && typeof ctx.fillRect === 'function') {
        ctx.imageSmoothingEnabled = false;
        return { surface: offscreen, ctx };
      }
    }
  } catch (_) {
    return null;
  }
  return null;
}

function buildPackedIndexBuffer() {
  const { table, atlasWidth, atlasHeight } = DECODED_ARCHETYPE_MATRICES;
  const buffer = new Uint8Array(atlasWidth * atlasHeight);

  for (const archetypeId of MONSTER_ARCHETYPE_ORDER) {
    const entry = table[archetypeId];
    const cw = entry.width;
    const ch = entry.height;

    for (let col = 0; col < TOTAL_MONSTER_COLS; col += 1) {
      const ox = col * cw;
      const rMat = entry.rightCols[col];
      const lMat = entry.leftCols[col];
      for (let y = 0; y < ch; y += 1) {
        const rRow = rMat[y];
        const lRow = lMat[y];
        const rBase = (entry.rightRowY + y) * atlasWidth + ox;
        const lBase = (entry.leftRowY + y) * atlasWidth + ox;
        for (let x = 0; x < cw; x += 1) {
          buffer[rBase + x] = rRow[x];
          buffer[lBase + x] = lRow[x];
        }
      }
    }
  }

  return buffer;
}

function paintMonsterAtlasContext(ctx, palette33, overrideColor = null) {
  const { table, atlasWidth, atlasHeight } = DECODED_ARCHETYPE_MATRICES;
  ctx.imageSmoothingEnabled = false;
  if (typeof ctx.clearRect === 'function') {
    ctx.clearRect(0, 0, atlasWidth, atlasHeight);
  }

  for (const archetypeId of MONSTER_ARCHETYPE_ORDER) {
    const entry = table[archetypeId];
    const cw = entry.width;
    const ch = entry.height;

    const paintStrip = (cols, baseY) => {
      for (let col = 0; col < cols.length; col += 1) {
        const ox = col * cw;
        const mat = cols[col];
        for (let y = 0; y < ch; y += 1) {
          const row = mat[y];
          let x = 0;
          while (x < cw) {
            const pIdx = row[x];
            if (pIdx === 0) {
              x += 1;
              continue;
            }
            let end = x + 1;
            while (end < cw && (overrideColor ? row[end] !== 0 : row[end] === pIdx)) {
              end += 1;
            }
            ctx.fillStyle = overrideColor || palette33[pIdx];
            ctx.fillRect(ox + x, baseY + y, end - x, 1);
            x = end;
          }
        }
      }
    };

    paintStrip(entry.rightCols, entry.rightRowY);
    paintStrip(entry.leftCols, entry.leftRowY);
  }
}

const SHARED_INDEX_BUFFER = buildPackedIndexBuffer();
const atlasCacheByKey = new Map();
const externalSheetOverrides = new Map();

export function clearMonsterAtlasCache() {
  atlasCacheByKey.clear();
}

export function clearExternalMonsterSheets() {
  externalSheetOverrides.clear();
}

export function registerExternalMonsterSheet(idOrArchetype, imageSource, layout = {}) {
  const key = typeof idOrArchetype === 'string' ? idOrArchetype.trim().toLowerCase() : '';
  if (!key) return { ok: false, reason: 'INVALID_ID' };

  const ready = Boolean(
    imageSource &&
      (typeof imageSource === 'object' || typeof imageSource === 'function') &&
      imageSource.complete !== false &&
      Number(imageSource.naturalWidth ?? imageSource.width ?? 1) > 0
  );

  if (!ready) {
    externalSheetOverrides.delete(key);
    return { ok: false, key, reason: 'EXTERNAL_IMAGE_NOT_READY', fallback: 'baked-atlas' };
  }

  const arch = resolveMonsterArchetype(key);
  const cellWidth = Math.max(1, Math.trunc(Number(layout.cellWidth ?? layout.width ?? arch.width)));
  const cellHeight = Math.max(
    1,
    Math.trunc(Number(layout.cellHeight ?? layout.height ?? arch.height))
  );

  externalSheetOverrides.set(key, {
    key,
    surface: imageSource,
    cellWidth,
    cellHeight,
    states: layout.states || null
  });
  return { ok: true, key, cellWidth, cellHeight };
}

export function loadExternalMonsterSheet(idOrArchetype, url, layout = {}, loaderOptions = {}) {
  const key = typeof idOrArchetype === 'string' ? idOrArchetype.trim().toLowerCase() : '';
  const ImageCtor = loaderOptions.Image || (typeof Image === 'function' ? Image : null);
  if (!key || !ImageCtor || typeof url !== 'string' || !url.trim()) {
    externalSheetOverrides.delete(key);
    return Promise.resolve({
      ok: false,
      key,
      reason: 'LOADER_UNAVAILABLE',
      fallback: 'baked-atlas'
    });
  }
  return new Promise((resolve) => {
    try {
      const img = new ImageCtor();
      img.onload = () => {
        const reg = registerExternalMonsterSheet(key, img, layout);
        resolve(
          reg.ok
            ? { ok: true, key, surface: img }
            : { ok: false, key, reason: reg.reason, fallback: 'baked-atlas' }
        );
      };
      img.onerror = () => {
        externalSheetOverrides.delete(key);
        resolve({ ok: false, key, reason: 'IMAGE_LOAD_FAILED', fallback: 'baked-atlas' });
      };
      img.src = url;
    } catch (_) {
      externalSheetOverrides.delete(key);
      resolve({ ok: false, key, reason: 'IMAGE_LOAD_ERROR', fallback: 'baked-atlas' });
    }
  });
}

export function getOrBakeMonsterAtlas(palette = VALTRA_PALETTE_32, options = {}) {
  const palette33 = resolvePalette33(palette);
  const cacheKey = options.createCanvas ? null : palette33.slice(1).join(',');

  const existing = cacheKey ? atlasCacheByKey.get(cacheKey) : null;
  if (existing) {
    if (!existing.baked) {
      const upgradedMain = createOffscreenSurface(existing.width, existing.height);
      if (upgradedMain) {
        paintMonsterAtlasContext(upgradedMain.ctx, palette33, null);
        const upgradedWhite = createOffscreenSurface(existing.width, existing.height);
        if (upgradedWhite) {
          paintMonsterAtlasContext(upgradedWhite.ctx, palette33, '#ffffff');
        }
        existing.surface = upgradedMain.surface;
        existing.canvas = upgradedMain.surface;
        existing.whiteSurface = upgradedWhite ? upgradedWhite.surface : null;
        existing.baked = true;
        existing.isHeadless = false;
        existing.bakeCount += 1;
      }
    }
    return existing;
  }

  const { atlasWidth, atlasHeight, layout } = DECODED_ARCHETYPE_MATRICES;
  const mainTarget = createOffscreenSurface(atlasWidth, atlasHeight, options.createCanvas);
  let whiteSurface = null;

  if (mainTarget) {
    paintMonsterAtlasContext(mainTarget.ctx, palette33, null);
    const whiteTarget = createOffscreenSurface(atlasWidth, atlasHeight, options.createCanvas);
    if (whiteTarget) {
      paintMonsterAtlasContext(whiteTarget.ctx, palette33, '#ffffff');
      whiteSurface = whiteTarget.surface;
    }
  }

  const record = {
    width: atlasWidth,
    height: atlasHeight,
    baked: Boolean(mainTarget),
    isHeadless: !mainTarget,
    bakeCount: mainTarget ? 1 : 0,
    surface: mainTarget ? mainTarget.surface : null,
    canvas: mainTarget ? mainTarget.surface : null,
    whiteSurface,
    indexBuffer: SHARED_INDEX_BUFFER,
    paletteColors: palette33.slice(1),
    layout
  };

  if (cacheKey) {
    atlasCacheByKey.set(cacheKey, record);
  }
  return record;
}

export function getMonsterSpriteFrame(monsterDef, state = 'idle', dir = 'right', elapsedMs = 0) {
  const arch = resolveMonsterArchetype(monsterDef);
  const rawState = typeof state === 'string' ? state.trim().toLowerCase() : 'idle';
  const normState = normalizeMonsterState(rawState);
  const normDir = normalizeMonsterDirection(dir);
  const safeElapsedMs = Math.max(0, Number.isFinite(Number(elapsedMs)) ? Number(elapsedMs) : 0);

  const archLayout = DECODED_ARCHETYPE_MATRICES.layout[arch.archetypeId];
  const stateSpec = archLayout.states[normState] || archLayout.states.idle;
  const frameCount = stateSpec.frames;
  const frameIndex =
    frameCount <= 1 ? 0 : Math.floor(safeElapsedMs / stateSpec.frameDurationMs) % frameCount;

  let flashAlpha = 0;
  const liveHitTimerSec =
    monsterDef && typeof monsterDef === 'object' ? Number(monsterDef.hitFlashTimer) : NaN;
  if (Number.isFinite(liveHitTimerSec) && liveHitTimerSec > 0) {
    flashAlpha = Number(
      Math.min(0.88, Math.max(0.22, (liveHitTimerSec / 0.14) * 0.88)).toFixed(3)
    );
  } else if (
    normState === 'hit' &&
    rawState !== 'dead' &&
    rawState !== 'death' &&
    safeElapsedMs < HIT_FLASH_WINDOW_MS
  ) {
    flashAlpha = Number((0.85 * (1 - safeElapsedMs / HIT_FLASH_WINDOW_MS)).toFixed(3));
  }

  let fadeAlpha = 1;
  if (rawState === 'dead' || rawState === 'death') {
    fadeAlpha = Number(Math.max(0, 1 - safeElapsedMs / DEATH_FADE_DURATION_MS).toFixed(3));
  } else if (
    monsterDef &&
    typeof monsterDef === 'object' &&
    Number.isFinite(Number(monsterDef.deathFadeRatio))
  ) {
    fadeAlpha = Number(Math.max(0, Math.min(1, Number(monsterDef.deathFadeRatio))).toFixed(3));
  }

  const extOverride =
    externalSheetOverrides.get(arch.monsterId) ||
    externalSheetOverrides.get(arch.archetypeId) ||
    null;

  if (extOverride && extOverride.surface) {
    const extSw = extOverride.cellWidth;
    const extSh = extOverride.cellHeight;
    const col = stateSpec.startCol + frameIndex;
    const row = normDir === 'left' ? 1 : 0;
    return {
      sx: col * extSw,
      sy: row * extSh,
      sw: extSw,
      sh: extSh,
      flashAlpha,
      fadeAlpha,
      state: normState,
      dir: normDir,
      frameIndex,
      frameCount,
      archetypeId: arch.archetypeId,
      isBoss: arch.isBoss,
      anchorX: Math.floor(extSw * 0.5),
      anchorY: extSh,
      isExternal: true,
      source: extOverride.surface
    };
  }

  const col = stateSpec.startCol + frameIndex;
  const sx = col * arch.width;
  const sy = normDir === 'left' ? archLayout.leftRowY : archLayout.rightRowY;

  return {
    sx,
    sy,
    sw: arch.width,
    sh: arch.height,
    flashAlpha,
    fadeAlpha,
    state: normState,
    dir: normDir,
    frameIndex,
    frameCount,
    archetypeId: arch.archetypeId,
    isBoss: arch.isBoss,
    anchorX: arch.anchorX,
    anchorY: arch.anchorY,
    isExternal: false,
    source: null
  };
}

export function drawMonsterSprite(ctx, monsterDef, state, dir, elapsedMs, dx, dy, drawOptions = {}) {
  if (!ctx || typeof ctx.drawImage !== 'function') return false;

  const arch = resolveMonsterArchetype(monsterDef);
  const frame = getMonsterSpriteFrame(monsterDef, state, dir, elapsedMs);
  const atlas =
    drawOptions.atlas || getOrBakeMonsterAtlas(drawOptions.palette || VALTRA_PALETTE_32);
  const surface = frame.isExternal ? frame.source : atlas?.surface;
  if (!surface) return false;

  ctx.imageSmoothingEnabled = false;

  const scale = Number(drawOptions.scale) > 0 ? Number(drawOptions.scale) : arch.scale;
  const destW = Math.max(1, Math.round(Number(drawOptions.destWidth) || frame.sw * scale));
  const destH = Math.max(1, Math.round(Number(drawOptions.destHeight) || frame.sh * scale));
  const snapX = Math.round(Number(dx) || 0);
  const snapY = Math.round(Number(dy) || 0);
  const ax = Math.round((frame.anchorX / frame.sw) * destW);
  const ay = Math.round((frame.anchorY / frame.sh) * destH);
  const destX = snapX - ax;
  const destY = snapY - ay;

  const baseAlpha = Number.isFinite(Number(drawOptions.alpha))
    ? Math.max(0, Math.min(1, Number(drawOptions.alpha)))
    : frame.fadeAlpha;
  if (baseAlpha <= 0) return true;

  const needAlphaSave =
    baseAlpha < 1 && typeof ctx.save === 'function' && typeof ctx.restore === 'function';
  if (needAlphaSave) {
    ctx.save();
    ctx.globalAlpha = baseAlpha;
    ctx.imageSmoothingEnabled = false;
  }

  ctx.drawImage(surface, frame.sx, frame.sy, frame.sw, frame.sh, destX, destY, destW, destH);

  const effFlash = Number.isFinite(Number(drawOptions.flashAlpha))
    ? Math.max(0, Math.min(1, Number(drawOptions.flashAlpha)))
    : frame.flashAlpha;

  if (
    effFlash > 0 &&
    !frame.isExternal &&
    atlas?.whiteSurface &&
    typeof ctx.save === 'function' &&
    typeof ctx.restore === 'function'
  ) {
    ctx.save();
    ctx.globalAlpha = effFlash * baseAlpha;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      atlas.whiteSurface,
      frame.sx,
      frame.sy,
      frame.sw,
      frame.sh,
      destX,
      destY,
      destW,
      destH
    );
    ctx.restore();
  }

  if (needAlphaSave) {
    ctx.restore();
  }
  return true;
}
