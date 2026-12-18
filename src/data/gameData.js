/* ==========================================================================
   GameData - 발트라 연대기 직업 4종, 스킬, 소모품/두루마리, 장비, 강화 규칙, 변신 3종, 맵 2종, 몬스터/보스
   ========================================================================== */

export const GameData = (() => {
  // 1. 직업 4종 정의 (다크 판타지 정통 클래스)
  const CLASSES = {
    knight: {
      id: 'knight',
      name: '철갑기사',
      subTitle: '나이트',
      roleSummary: '근접 대검/방패 · 높은 체력과 방어',
      desc: '무거운 판금 갑옷과 대검·방패로 무장한 선봉장입니다. 압도적인 HP와 방어력을 지니며 <strong>[충격 스턴]</strong>으로 적을 2초간 기절시킵니다.',
      attackType: 'melee',
      baseHp: 240,
      hpPerLv: 30,
      baseMp: 38,
      mpPerLv: 5,
      baseAtk: 18,
      atkPerLv: 3.2,
      baseDef: 7,
      defPerLv: 1.1,
      attackRange: 1.55,
      attackInterval: 0.86,
      moveSpeed: 3.45,
      critChance: 0.12,
      hitRate: 0.90,
      doubleHitChance: 0,
      primarySkill: {
        id: 'shock_stun',
        name: '충격 스턴',
        mpCost: 11,
        cooldown: 6.0,
        damageMult: 2.25,
        stunDuration: 2.0,
        desc: '대검으로 강타하여 225% 물리 피해와 함께 적을 2초간 기절시킵니다.'
      },
      secondarySkill: null,
      starterEquip: ['wp_knight_1', 'ar_helm_1', 'ar_chain_1', 'ar_shield_1']
    },

    elf: {
      id: 'elf',
      name: '숲의 엘프',
      subTitle: '레인저',
      roleSummary: '원거리 활 · 고명중 & 신속 기동',
      desc: '화살 투사체로 원거리에서 적을 제압하는 명사수입니다. 명중률과 이동속도가 뛰어나며 <strong>[삼연사]</strong>와 자가 회복기 <strong>[치유의 빛]</strong>을 사용합니다.',
      attackType: 'bow',
      baseHp: 178,
      hpPerLv: 20,
      baseMp: 68,
      mpPerLv: 9,
      baseAtk: 15,
      atkPerLv: 2.8,
      baseDef: 4,
      defPerLv: 0.8,
      attackRange: 5.8,
      attackInterval: 0.78,
      moveSpeed: 3.88,
      critChance: 0.17,
      hitRate: 0.96,
      doubleHitChance: 0,
      primarySkill: {
        id: 'triple_arrow',
        name: '삼연사',
        mpCost: 13,
        cooldown: 4.5,
        damageMult: 0.96,
        shots: 3,
        desc: '바람의 화살 3발을 초고속으로 연속 발사합니다 (96% × 3회 타격).'
      },
      secondarySkill: {
        id: 'light_of_heal',
        name: '치유의 빛',
        mpCost: 15,
        cooldown: 5.0,
        healBase: 75,
        healPerLv: 12,
        desc: '정령의 빛으로 자신의 체력을 즉시 회복합니다.'
      },
      starterEquip: ['wp_elf_1', 'ar_elfcap_1', 'ar_tunic_1', 'ar_cloak_1']
    },

    wizard: {
      id: 'wizard',
      name: '흑마법사',
      subTitle: '위자드',
      roleSummary: '원거리 마법 · 광역 폭발 & 상급 치유',
      desc: '강력한 비전 마력을 다루는 대마도사입니다. <strong>[유성 낙하]</strong>로 다수의 적을 한 번에 초토화하며 <strong>[상급 회복]</strong>으로 생존력을 뒷받침합니다.',
      attackType: 'magic',
      baseHp: 156,
      hpPerLv: 16,
      baseMp: 125,
      mpPerLv: 17,
      baseAtk: 20,
      atkPerLv: 3.5,
      baseDef: 3,
      defPerLv: 0.65,
      attackRange: 5.3,
      attackInterval: 0.94,
      moveSpeed: 3.38,
      critChance: 0.15,
      hitRate: 0.94,
      doubleHitChance: 0,
      primarySkill: {
        id: 'meteor_strike',
        name: '유성 낙하',
        mpCost: 24,
        cooldown: 6.5,
        damageMult: 2.65,
        aoeRadius: 2.85,
        desc: '하늘에서 거대한 유성을 소환해 대상과 반경 내 모든 적에게 265% 광역 폭발 피해를 입힙니다.'
      },
      secondarySkill: {
        id: 'greater_heal',
        name: '상급 회복',
        mpCost: 18,
        cooldown: 4.5,
        healBase: 105,
        healPerLv: 16,
        desc: '고위 회복 마법으로 자신의 HP를 대폭 회복합니다.'
      },
      starterEquip: ['wp_wiz_1', 'ar_hood_1', 'ar_robe_1', 'ar_mcloak_1']
    },

    dark: {
      id: 'dark',
      name: '그림자 암살자',
      subTitle: '다크',
      roleSummary: '초근접 쌍수/이도류 · 치명타 & 이중 타격',
      desc: '이도류로 적의 급소를 난도질하는 암살자입니다. 패시브 <strong>[이중 타격(28%)]</strong>과 확정 치명타 돌진기 <strong>[그림자 강타]</strong>로 폭발적인 단일 딜을 자랑합니다.',
      attackType: 'dual',
      baseHp: 194,
      hpPerLv: 23,
      baseMp: 54,
      mpPerLv: 7,
      baseAtk: 16,
      atkPerLv: 3.1,
      baseDef: 5,
      defPerLv: 0.85,
      attackRange: 1.42,
      attackInterval: 0.68,
      moveSpeed: 3.76,
      critChance: 0.26,
      hitRate: 0.92,
      doubleHitChance: 0.28,
      primarySkill: {
        id: 'shadow_strike',
        name: '그림자 강타',
        mpCost: 13,
        cooldown: 5.0,
        damageMult: 2.8,
        guaranteedCrit: true,
        desc: '그림자를 타고 적에게 파고들어 확정 치명타 쌍수 참격(280%)을 가합니다.'
      },
      secondarySkill: null,
      starterEquip: ['wp_dark_1', 'ar_mask_1', 'ar_leather_1', 'ar_boots_1']
    }
  };

  // 2. 소모품 & 강화 두루마리 (퀵슬롯 1~7 및 특수 두루마리)
  const CONSUMABLES = {
    red_potion: {
      id: 'red_potion',
      name: '붉은 회복약',
      shortName: '붉은물약',
      kind: 'consumable',
      iconType: 'potion_red',
      rarity: 'common',
      price: 40,
      sellPrice: 15,
      healHp: 60,
      desc: '즉시 HP를 60 회복하는 기본 체력 회복제입니다.'
    },
    conc_potion: {
      id: 'conc_potion',
      name: '농축 회복약',
      shortName: '농축물약',
      kind: 'consumable',
      iconType: 'potion_orange',
      rarity: 'rare',
      price: 130,
      sellPrice: 50,
      healHp: 155,
      desc: '고농축 약초로 제조되어 즉시 HP를 155 대량 회복합니다.'
    },
    teleport_scroll: {
      id: 'teleport_scroll',
      name: '순간이동 두루마리',
      shortName: '순간이동',
      kind: 'consumable',
      iconType: 'scroll_blue',
      rarity: 'common',
      price: 70,
      sellPrice: 25,
      desc: '현재 맵의 무작위 안전 지점으로 즉시 공간 이동합니다.'
    },
    return_scroll: {
      id: 'return_scroll',
      name: '귀환 두루마리',
      shortName: '귀환서',
      kind: 'consumable',
      iconType: 'scroll_return',
      rarity: 'common',
      price: 100,
      sellPrice: 35,
      desc: '안전지대인 [속삭임 섬] 광장으로 즉시 귀환합니다.'
    },
    weapon_scroll: {
      id: 'weapon_scroll',
      name: '무기 강화 두루마리',
      shortName: '무기강화서',
      kind: 'scroll_enchant',
      enchantTarget: 'weapon',
      blessed: false,
      iconType: 'scroll_weapon',
      rarity: 'rare',
      price: 1500,
      sellPrice: 550,
      desc: '무기에 마력을 부여해 강화합니다. (+6까지 100% 안전 강화, 초과 시 증발 위험)'
    },
    armor_scroll: {
      id: 'armor_scroll',
      name: '방어구 강화 두루마리',
      shortName: '갑주강화서',
      kind: 'scroll_enchant',
      enchantTarget: 'armor',
      blessed: false,
      iconType: 'scroll_armor',
      rarity: 'rare',
      price: 1200,
      sellPrice: 450,
      desc: '방어구에 마력을 부여해 강화합니다. (+4까지 100% 안전 강화, 초과 시 증발 위험)'
    },
    haste_potion: {
      id: 'haste_potion',
      name: '속도 향상 물약',
      shortName: '초록물약',
      kind: 'consumable',
      iconType: 'potion_green',
      rarity: 'common',
      price: 240,
      sellPrice: 80,
      duration: 300,
      desc: '300초 동안 공격 속도 +20%, 이동 속도 +15% 가속 효과를 얻습니다.'
    },
    blessed_scroll: {
      id: 'blessed_scroll',
      name: '축복의 강화 서',
      shortName: '축복강화서',
      kind: 'scroll_enchant',
      enchantTarget: 'any',
      blessed: true,
      iconType: 'scroll_blessed',
      rarity: 'hero',
      price: 6800,
      sellPrice: 2400,
      desc: '무기·방어구 공용 축복 두루마리! 강화 성공 시 +1 ~ +3 랜덤 상승하며 성공 확률이 소폭 보정됩니다.'
    },
    poly_scroll: {
      id: 'poly_scroll',
      name: '변신 두루마리',
      shortName: '변신서',
      kind: 'consumable',
      iconType: 'scroll_poly',
      rarity: 'rare',
      price: 380,
      sellPrice: 120,
      desc: '[변신] 창에서 오크 전사, 붉은 기사, 망각의 기사로 600초간 변신할 때 사용합니다.'
    }
  };

  // 3. 무기 & 방어구 템플릿
  // slot: 'weapon' | 'helm' | 'armor' | 'sub'
  const EQUIP_TEMPLATES = {
    // --- 기본(Common) 무기 ---
    wp_knight_1: {
      templateId: 'wp_knight_1',
      name: '기사의 양손대검',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'sword_iron',
      classes: ['knight'],
      rarity: 'common',
      atk: 11,
      def: 0,
      bonusHp: 20,
      critBonus: 0.02,
      price: 550,
      sellPrice: 180,
      desc: '철갑기사들이 애용하는 묵직한 강철 대검입니다.'
    },
    wp_elf_1: {
      templateId: 'wp_elf_1',
      name: '사냥꾼의 장궁',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'bow_wood',
      classes: ['elf'],
      rarity: 'common',
      atk: 9,
      def: 0,
      bonusHp: 0,
      critBonus: 0.03,
      price: 550,
      sellPrice: 180,
      desc: '탄력 좋은 주목나무로 깎아 만든 엘프의 기본 장궁입니다.'
    },
    wp_wiz_1: {
      templateId: 'wp_wiz_1',
      name: '흑마력의 지팡이',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'staff_dark',
      classes: ['wizard'],
      rarity: 'common',
      atk: 12,
      def: 0,
      bonusMp: 30,
      critBonus: 0.02,
      price: 550,
      sellPrice: 180,
      desc: '마력 증폭 수정이 박힌 흑마법사의 기본 지팡이입니다.'
    },
    wp_dark_1: {
      templateId: 'wp_dark_1',
      name: '흑빛 이도류',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'dual_dark',
      classes: ['dark'],
      rarity: 'common',
      atk: 10,
      def: 0,
      critBonus: 0.05,
      price: 550,
      sellPrice: 180,
      desc: '빛을 반사하지 않도록 검게 그을린 암살자의 쌍검입니다.'
    },

    // --- 희귀(Rare) 무기 (상점 중급 & 몬스터 드롭) ---
    wp_knight_2: {
      templateId: 'wp_knight_2',
      name: '다마스커스 대검',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'sword_blue',
      classes: ['knight'],
      rarity: 'rare',
      atk: 19,
      def: 1,
      bonusHp: 45,
      critBonus: 0.04,
      price: 3800,
      sellPrice: 1100,
      desc: '물결 무늬 강철로 단조되어 절대 쉽게 이가 나가지 않는 명검입니다.'
    },
    wp_elf_2: {
      templateId: 'wp_elf_2',
      name: '화염의 크로스보우',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'bow_fire',
      classes: ['elf'],
      rarity: 'rare',
      atk: 17,
      def: 0,
      critBonus: 0.06,
      price: 3800,
      sellPrice: 1100,
      desc: '강철 현의 장력으로 갑옷을 꿰뚫는 정밀 석궁입니다.'
    },
    wp_wiz_2: {
      templateId: 'wp_wiz_2',
      name: '힘의 수정 지팡이',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'staff_blue',
      classes: ['wizard'],
      rarity: 'rare',
      atk: 21,
      def: 1,
      bonusMp: 65,
      critBonus: 0.05,
      price: 3800,
      sellPrice: 1100,
      desc: '고순도 푸른 마정석이 박혀 주문 파괴력을 높여주는 지팡이입니다.'
    },
    wp_dark_2: {
      templateId: 'wp_dark_2',
      name: '크림슨 이도류',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'dual_red',
      classes: ['dark'],
      rarity: 'rare',
      atk: 18,
      def: 0,
      critBonus: 0.09,
      price: 3800,
      sellPrice: 1100,
      desc: '붉은 혈광이 감도는 예리한 상급 이도류입니다.'
    },

    // --- 영웅(Hero) 무기 (상위 몬스터 드롭) ---
    sword_oath: {
      templateId: 'sword_oath',
      name: '서약의 장검',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'sword_gold',
      classes: ['knight'],
      rarity: 'hero',
      atk: 28,
      def: 2,
      bonusHp: 80,
      critBonus: 0.07,
      price: 12000,
      sellPrice: 3600,
      desc: '고대 기사의 맹세가 깃든 예리하고 위엄 있는 영웅 장검입니다.'
    },
    wp_elf_3: {
      templateId: 'wp_elf_3',
      name: '달의 장궁',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'bow_moon',
      classes: ['elf'],
      rarity: 'hero',
      atk: 25,
      def: 1,
      bonusMp: 40,
      critBonus: 0.09,
      price: 12000,
      sellPrice: 3600,
      desc: '은빛 달빛의 기운을 화살에 실어 날리는 엘프 명궁의 보물입니다.'
    },
    wp_wiz_3: {
      templateId: 'wp_wiz_3',
      name: '심연의 마도 지팡이',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'staff_purple',
      classes: ['wizard'],
      rarity: 'hero',
      atk: 30,
      def: 1,
      bonusMp: 110,
      critBonus: 0.08,
      price: 12000,
      sellPrice: 3600,
      desc: '심연의 마력을 증폭시켜 파괴적인 폭발 마법을 구사하게 합니다.'
    },
    dual_obsidian: {
      templateId: 'dual_obsidian',
      name: '칠흑의 쌍검',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'dual_purple',
      classes: ['dark'],
      rarity: 'hero',
      atk: 26,
      def: 0,
      critBonus: 0.13,
      price: 12000,
      sellPrice: 3600,
      desc: '심연의 어둠에서 벼려낸 치명적인 영웅 등급 암살 쌍검입니다.'
    },

    // --- 전설(Legend) 무기 (보스 '잿불왕 무덤군주' 전용 드롭 - 전광판 알림!) ---
    sword_judgment: {
      templateId: 'sword_judgment',
      name: '심판의 대검',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'sword_legend',
      classes: ['knight', 'dark'],
      rarity: 'legend',
      atk: 45,
      def: 4,
      bonusHp: 150,
      critBonus: 0.12,
      price: 50000,
      sellPrice: 15000,
      desc: '[전설] 발트라의 옛 재판관이 남긴 절대 대검. 일격마다 황금빛 파멸의 검기가 뿜어져 나옵니다.'
    },
    sword_hellfire: {
      templateId: 'sword_hellfire',
      name: '업화의 대검',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'sword_flame',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'legend',
      atk: 40,
      def: 2,
      bonusHp: 100,
      critBonus: 0.11,
      price: 42000,
      sellPrice: 13000,
      desc: '[전설] 잿불왕 무덤군주가 휘두르던 업화의 마검. 모든 직업이 장착할 수 있습니다.'
    },
    bow_abyss: {
      templateId: 'bow_abyss',
      name: '심연의 대궁',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'bow_legend',
      classes: ['elf'],
      rarity: 'legend',
      atk: 41,
      def: 2,
      bonusHp: 90,
      critBonus: 0.15,
      price: 46000,
      sellPrice: 14000,
      desc: '[전설] 심연의 마력이 깃든 전설의 활. 쏘아낸 화살이 대기를 가르며 적을 관통합니다.'
    },
    staff_ember: {
      templateId: 'staff_ember',
      name: '잿불의 마도장',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'staff_legend',
      classes: ['wizard'],
      rarity: 'legend',
      atk: 46,
      def: 2,
      bonusMp: 180,
      bonusHp: 80,
      critBonus: 0.14,
      price: 46000,
      sellPrice: 14000,
      desc: '[전설] 고대 대마도사의 정수가 봉인된 절대 마도구. 압도적인 마법 공격력을 발휘합니다.'
    },
    dual_thunder: {
      templateId: 'dual_thunder',
      name: '뇌명의 쌍검',
      slot: 'weapon',
      equipCategory: 'weapon',
      iconType: 'dual_legend',
      classes: ['dark'],
      rarity: 'legend',
      atk: 42,
      def: 2,
      bonusHp: 100,
      critBonus: 0.18,
      price: 46000,
      sellPrice: 14000,
      desc: '[전설] 베는 순간 천둥의 울림이 퍼지는 전설의 쌍수 마검입니다.'
    },

    // --- 방어구: 투구(helm) ---
    ar_helm_1: {
      templateId: 'ar_helm_1',
      name: '강철 투구',
      slot: 'helm',
      equipCategory: 'armor',
      iconType: 'helm_iron',
      classes: ['knight', 'dark'],
      rarity: 'common',
      atk: 0,
      def: 2,
      bonusHp: 15,
      price: 350,
      sellPrice: 110,
      desc: '단단한 철판으로 머리를 보호하는 기본 투구입니다.'
    },
    ar_elfcap_1: {
      templateId: 'ar_elfcap_1',
      name: '엘프의 가죽모자',
      slot: 'helm',
      equipCategory: 'armor',
      iconType: 'helm_leather',
      classes: ['elf', 'dark'],
      rarity: 'common',
      atk: 0,
      def: 2,
      bonusHp: 10,
      price: 350,
      sellPrice: 110,
      desc: '시야를 가리지 않아 사격에 유리한 가죽 모자입니다.'
    },
    ar_hood_1: {
      templateId: 'ar_hood_1',
      name: '마도사의 두건',
      slot: 'helm',
      equipCategory: 'armor',
      iconType: 'helm_hood',
      classes: ['wizard', 'elf'],
      rarity: 'common',
      atk: 1,
      def: 1,
      bonusMp: 25,
      price: 350,
      sellPrice: 110,
      desc: '정신 집중을 돕는 어두운 마도사 두건입니다.'
    },
    ar_mask_1: {
      templateId: 'ar_mask_1',
      name: '암살자의 복면',
      slot: 'helm',
      equipCategory: 'armor',
      iconType: 'helm_hood',
      classes: ['dark'],
      rarity: 'common',
      atk: 1,
      def: 2,
      critBonus: 0.02,
      price: 350,
      sellPrice: 110,
      desc: '어둠 속에 숨어들기 적합한 검은 복면입니다.'
    },
    helm_warden: {
      templateId: 'helm_warden',
      name: '파수꾼의 투구',
      slot: 'helm',
      equipCategory: 'armor',
      iconType: 'helm_gold',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'rare',
      atk: 1,
      def: 4,
      bonusHp: 40,
      price: 2600,
      sellPrice: 820,
      desc: '발트라 변경 수비대 지휘관들에게 지급되던 견고한 명품 투구입니다.'
    },
    helm_tomblord: {
      templateId: 'helm_tomblord',
      name: '무덤군주의 왕관',
      slot: 'helm',
      equipCategory: 'armor',
      iconType: 'helm_crown',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'legend',
      atk: 5,
      def: 8,
      bonusHp: 120,
      bonusMp: 60,
      critBonus: 0.05,
      price: 36000,
      sellPrice: 11000,
      desc: '[전설] 잿불왕 무덤군주의 머리 위에서 타오르던 불멸의 황금 왕관입니다.'
    },

    // --- 방어구: 갑옷(armor) ---
    ar_chain_1: {
      templateId: 'ar_chain_1',
      name: '사슬 갑옷',
      slot: 'armor',
      equipCategory: 'armor',
      iconType: 'armor_plate',
      classes: ['knight'],
      rarity: 'common',
      atk: 0,
      def: 4,
      bonusHp: 30,
      price: 600,
      sellPrice: 200,
      desc: '촘촘한 철제 고리로 엮어 베기 공격을 효과적으로 막아냅니다.'
    },
    ar_tunic_1: {
      templateId: 'ar_tunic_1',
      name: '숲의 튜닉',
      slot: 'armor',
      equipCategory: 'armor',
      iconType: 'armor_leather',
      classes: ['elf'],
      rarity: 'common',
      atk: 0,
      def: 3,
      bonusHp: 20,
      bonusMp: 15,
      price: 600,
      sellPrice: 200,
      desc: '가볍고 질긴 엘프식 전투 튜닉입니다.'
    },
    ar_robe_1: {
      templateId: 'ar_robe_1',
      name: '망령 로브',
      slot: 'armor',
      equipCategory: 'armor',
      iconType: 'armor_robe',
      classes: ['wizard'],
      rarity: 'common',
      atk: 1,
      def: 2,
      bonusMp: 45,
      price: 600,
      sellPrice: 200,
      desc: '룬 자수가 새겨진 흑마법사의 기본 로브입니다.'
    },
    ar_leather_1: {
      templateId: 'ar_leather_1',
      name: '어둠의 가죽갑옷',
      slot: 'armor',
      equipCategory: 'armor',
      iconType: 'armor_leather',
      classes: ['dark'],
      rarity: 'common',
      atk: 1,
      def: 3,
      bonusHp: 22,
      price: 600,
      sellPrice: 200,
      desc: '민첩한 움직임을 방해하지 않는 경량 흑가죽 갑옷입니다.'
    },
    armor_warden: {
      templateId: 'armor_warden',
      name: '파수꾼의 판금',
      slot: 'armor',
      equipCategory: 'armor',
      iconType: 'armor_gold',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'rare',
      atk: 1,
      def: 7,
      bonusHp: 70,
      bonusMp: 30,
      price: 3400,
      sellPrice: 1050,
      desc: '마법 금속으로 경량화하여 모든 직업이 착용 가능한 고급 전투 갑옷입니다.'
    },
    ar_armor_hero: {
      templateId: 'ar_armor_hero',
      name: '고대인의 갑주',
      slot: 'armor',
      equipCategory: 'armor',
      iconType: 'armor_hero',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'hero',
      atk: 3,
      def: 10,
      bonusHp: 120,
      bonusMp: 50,
      price: 11000,
      sellPrice: 3400,
      desc: '잊혀진 고대 왕국의 비술로 제련된 영웅 등급 갑주입니다.'
    },
    armor_goldplate: {
      templateId: 'armor_goldplate',
      name: '금빛 판금',
      slot: 'armor',
      equipCategory: 'armor',
      iconType: 'armor_legend',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'legend',
      atk: 6,
      def: 15,
      bonusHp: 220,
      bonusMp: 90,
      price: 45000,
      sellPrice: 14000,
      desc: '[전설] 업화의 불길 속에서도 빛을 잃지 않는 절대 방어의 금빛 갑주입니다.'
    },

    // --- 보조 방어구: 방패/망토/부츠(sub) ---
    ar_shield_1: {
      templateId: 'ar_shield_1',
      name: '사각 방패',
      slot: 'sub',
      equipCategory: 'armor',
      iconType: 'shield_iron',
      classes: ['knight'],
      rarity: 'common',
      atk: 0,
      def: 3,
      bonusHp: 25,
      price: 420,
      sellPrice: 130,
      desc: '적의 강타를 정면으로 받아내는 튼튼한 철제 방패입니다.'
    },
    ar_cloak_1: {
      templateId: 'ar_cloak_1',
      name: '수호의 망토',
      slot: 'sub',
      equipCategory: 'armor',
      iconType: 'cloak_green',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'common',
      atk: 0,
      def: 2,
      bonusHp: 20,
      price: 420,
      sellPrice: 130,
      desc: '한기와 적의 화살로부터 등을 지켜주는 망토입니다.'
    },
    ar_mcloak_1: {
      templateId: 'ar_mcloak_1',
      name: '마력의 망토',
      slot: 'sub',
      equipCategory: 'armor',
      iconType: 'cloak_purple',
      classes: ['wizard', 'elf'],
      rarity: 'common',
      atk: 1,
      def: 2,
      bonusMp: 30,
      price: 420,
      sellPrice: 130,
      desc: '은은한 마력이 감도는 자줏빛 망토입니다.'
    },
    ar_boots_1: {
      templateId: 'ar_boots_1',
      name: '그림자 부츠',
      slot: 'sub',
      equipCategory: 'armor',
      iconType: 'boots_dark',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'common',
      atk: 1,
      def: 2,
      critBonus: 0.02,
      price: 420,
      sellPrice: 130,
      desc: '발소리를 흡수하는 가볍고 단단한 전투 부츠입니다.'
    },
    cloak_ward: {
      templateId: 'cloak_ward',
      name: '주문 저항 망토',
      slot: 'sub',
      equipCategory: 'armor',
      iconType: 'cloak_red',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'rare',
      atk: 1,
      def: 5,
      bonusHp: 55,
      price: 2500,
      sellPrice: 780,
      desc: '마력 저항 실로 직조된 붉은 명품 망토입니다.'
    },
    ar_sub_hero: {
      templateId: 'ar_sub_hero',
      name: '은빛 기사의 방패망토',
      slot: 'sub',
      equipCategory: 'armor',
      iconType: 'shield_gold',
      classes: ['knight', 'elf', 'wizard', 'dark'],
      rarity: 'hero',
      atk: 3,
      def: 8,
      bonusHp: 95,
      price: 9500,
      sellPrice: 2900,
      desc: '강력한 수호 결계가 깃든 영웅 등급 보조 장비입니다.'
    }
  };

  // 4. 인챈트(강화) 안전 구간 및 확률 규칙
  const ENCHANT_RULES = {
    safeLimit: {
      weapon: 6, // 무기 +6까지 100% 성공
      armor: 4   // 방어구 +4까지 100% 성공
    },
    getSuccessChance(equipCategory, currentEnchant, isBlessed = false) {
      const safe = equipCategory === 'weapon' ? 6 : 4;
      if (currentEnchant < safe) return 1.0;

      const over = currentEnchant - safe; // 0일 때 안전초과 첫 도전(+6->+7 또는 +4->+5)
      const baseRates = [0.48, 0.35, 0.24, 0.15, 0.10, 0.07];
      let rate = baseRates[Math.min(over, baseRates.length - 1)];
      if (isBlessed) rate = Math.min(0.85, rate + 0.10);
      return rate;
    },
    // 강화 수치당 추가 보너스 계산
    getBonusStats(item) {
      const lv = item.enchant || 0;
      if (item.equipCategory === 'weapon') {
        // +7 이상부터 추가 공명 보너스 부여!
        const highBonus = lv >= 7 ? (lv - 6) * 4 : 0;
        return {
          atk: lv * 3 + highBonus,
          def: 0,
          hp: lv >= 7 ? (lv - 6) * 20 : 0
        };
      } else {
        const highBonus = lv >= 5 ? (lv - 4) * 2 : 0;
        return {
          atk: 0,
          def: lv * 2 + highBonus,
          hp: lv * 14
        };
      }
    }
  };

  // 5. 변신 시스템 (3종)
  const POLYMORPHS = [
    {
      id: 'orc',
      name: '오크 전사',
      atkSpeedMult: 1.25,
      moveSpeedMult: 1.10,
      bonusAtk: 3,
      duration: 600,
      badgeText: '변신: 오크',
      desc: '거친 오크 전사의 외형으로 변신합니다. 공격속도 1.25배, 이동속도 1.10배 증가.'
    },
    {
      id: 'red_knight',
      name: '붉은 기사',
      atkSpeedMult: 1.42,
      moveSpeedMult: 1.18,
      bonusAtk: 6,
      duration: 600,
      badgeText: '변신: 붉은기사',
      desc: '정예 붉은 기사로 변신합니다. 공격속도 1.42배, 이동속도 1.18배 증가.'
    },
    {
      id: 'oblivion_knight',
      name: '망각의 기사',
      atkSpeedMult: 1.60,
      moveSpeedMult: 1.25,
      bonusAtk: 10,
      duration: 600,
      badgeText: '변신: 망각기사',
      desc: '고대 전장의 망각의 기사로 변신! 전설적인 검속(공격속도 1.60배)과 이동속도 1.25배를 발휘합니다.'
    }
  ];

  // 6. 잡화 상점 판매 품목 목록
  const SHOP_CATALOG = {
    consumables: [
      'red_potion',
      'conc_potion',
      'haste_potion',
      'teleport_scroll',
      'return_scroll',
      'poly_scroll',
      'weapon_scroll',
      'armor_scroll',
      'blessed_scroll'
    ],
    equipment: [
      'wp_knight_1',
      'wp_elf_1',
      'wp_wiz_1',
      'wp_dark_1',
      'wp_knight_2',
      'wp_elf_2',
      'wp_wiz_2',
      'wp_dark_2',
      'ar_helm_1',
      'ar_chain_1',
      'ar_tunic_1',
      'ar_robe_1',
      'ar_leather_1',
      'ar_shield_1',
      'ar_cloak_1',
      'helm_warden',
      'armor_warden',
      'cloak_ward'
    ]
  };

  // 7. 몬스터 4종 + 필드 보스 '잿불왕 무덤군주'
  const MONSTERS = {
    orc_warrior: {
      id: 'orc_warrior',
      name: '오크 전사',
      level: 2,
      isBoss: false,
      attackType: 'melee',
      maxHp: 95,
      atk: 11,
      def: 2,
      exp: 34,
      lawGain: 15,
      goldMin: 45,
      goldMax: 95,
      moveSpeed: 2.05,
      attackRange: 1.35,
      attackInterval: 1.35,
      aggroRange: 4.5,
      drops: [
        { itemId: 'red_potion', chance: 0.36 },
        { itemId: 'return_scroll', chance: 0.12 },
        { itemId: 'armor_scroll', chance: 0.08 },
        { itemId: 'weapon_scroll', chance: 0.06 },
        { equipId: 'ar_cloak_1', chance: 0.05 }
      ]
    },
    skeleton_archer: {
      id: 'skeleton_archer',
      name: '해골 병사 궁수',
      level: 4,
      isBoss: false,
      attackType: 'bow',
      maxHp: 130,
      atk: 15,
      def: 3,
      exp: 52,
      lawGain: 25,
      goldMin: 75,
      goldMax: 150,
      moveSpeed: 2.15,
      attackRange: 4.6,
      attackInterval: 1.5,
      aggroRange: 5.4,
      drops: [
        { itemId: 'haste_potion', chance: 0.22 },
        { itemId: 'teleport_scroll', chance: 0.20 },
        { itemId: 'weapon_scroll', chance: 0.11 },
        { itemId: 'armor_scroll', chance: 0.10 },
        { equipId: 'wp_elf_2', chance: 0.035 },
        { equipId: 'helm_warden', chance: 0.04 }
      ]
    },
    bear_kin: {
      id: 'bear_kin',
      name: '곰수인',
      level: 7,
      isBoss: false,
      attackType: 'melee',
      maxHp: 240,
      atk: 23,
      def: 6,
      exp: 92,
      lawGain: 35,
      goldMin: 140,
      goldMax: 280,
      moveSpeed: 1.95,
      attackRange: 1.5,
      attackInterval: 1.45,
      aggroRange: 5.0,
      drops: [
        { itemId: 'conc_potion', chance: 0.34 },
        { itemId: 'weapon_scroll', chance: 0.15 },
        { itemId: 'armor_scroll', chance: 0.15 },
        { itemId: 'poly_scroll', chance: 0.14 },
        { equipId: 'wp_knight_2', chance: 0.045 },
        { equipId: 'wp_dark_2', chance: 0.045 },
        { equipId: 'wp_wiz_2', chance: 0.045 },
        { equipId: 'armor_warden', chance: 0.05 }
      ]
    },
    stone_golem: {
      id: 'stone_golem',
      name: '돌 골렘',
      level: 10,
      isBoss: false,
      attackType: 'melee',
      maxHp: 370,
      atk: 30,
      def: 11,
      exp: 148,
      lawGain: 45,
      goldMin: 220,
      goldMax: 430,
      moveSpeed: 1.65,
      attackRange: 1.6,
      attackInterval: 1.65,
      aggroRange: 4.8,
      drops: [
        { itemId: 'conc_potion', chance: 0.42 },
        { itemId: 'weapon_scroll', chance: 0.20 },
        { itemId: 'armor_scroll', chance: 0.20 },
        { itemId: 'blessed_scroll', chance: 0.07 },
        { equipId: 'sword_oath', chance: 0.025 },
        { equipId: 'wp_elf_3', chance: 0.025 },
        { equipId: 'wp_wiz_3', chance: 0.025 },
        { equipId: 'dual_obsidian', chance: 0.025 },
        { equipId: 'ar_armor_hero', chance: 0.03 },
        { equipId: 'ar_sub_hero', chance: 0.03 }
      ]
    },
    ember_tomb_lord: {
      id: 'ember_tomb_lord',
      name: '잿불왕 무덤군주',
      level: 15,
      isBoss: true,
      attackType: 'boss_flame',
      maxHp: 1450,
      atk: 42,
      def: 13,
      exp: 720,
      lawGain: 180,
      goldMin: 1800,
      goldMax: 3200,
      moveSpeed: 2.55,
      attackRange: 1.95,
      attackInterval: 1.25,
      aggroRange: 8.5,
      drops: [
        { itemId: 'blessed_scroll', chance: 0.75 },
        { itemId: 'weapon_scroll', chance: 0.85 },
        { itemId: 'armor_scroll', chance: 0.85 },
        // 전설 장비 드롭 풀 (게임 엔진에서 보스 처치 시 추가 보정 드롭 지원)
        { equipId: 'sword_hellfire', chance: 0.24 },
        { equipId: 'sword_judgment', chance: 0.16 },
        { equipId: 'bow_abyss', chance: 0.16 },
        { equipId: 'staff_ember', chance: 0.16 },
        { equipId: 'dual_thunder', chance: 0.16 },
        { equipId: 'armor_goldplate', chance: 0.20 },
        { equipId: 'helm_tomblord', chance: 0.20 }
      ]
    }
  };

  // 8. 맵 2종 프로시저럴 생성 (속삭임 섬 / 잿빛 숲)
  // 타일 코드: 0=짙은녹색잔디, 1=회색돌바닥, 2=어두운흙길, 3=고대제단석판
  function buildWhisperIsleMap() {
    const size = 26;
    const tiles = [];
    for (let y = 0; y < size; y++) {
      const row = [];
      for (let x = 0; x < size; x++) {
        // 중앙 광장 회색 돌바닥
        if (x >= 8 && x <= 18 && y >= 8 && y <= 18) {
          row.push(1);
        } else if (
          // 포탈로 이어지는 어두운 흙길 & 진입로
          (Math.abs(x - y - 14) <= 1 && x >= 15 && y <= 11) ||
          (x >= 12 && x <= 14 && y >= 4 && y <= 21) ||
          (y >= 12 && y <= 14 && x >= 4 && x <= 21)
        ) {
          row.push(2);
        } else {
          row.push(0);
        }
      }
      tiles.push(row);
    }

    const props = [
      // 거점 건물 3채 (상점, 대장간, 창고)
      { type: 'building_shop', x: 9.2, y: 7.2, radius: 1.45, label: '도라의 잡화점' },
      { type: 'building_forge', x: 16.8, y: 7.2, radius: 1.45, label: '강화 대장간' },
      { type: 'building_vault', x: 7.3, y: 14.5, radius: 1.35, label: '결의단 창고' },
      // 광장 중앙 석조 기념비
      { type: 'monument', x: 13.0, y: 13.0, radius: 0.9 },
      // 횃불 (따뜻한 조명 + 그림자 연출)
      { type: 'torch', x: 10.5, y: 10.2, radius: 0.35 },
      { type: 'torch', x: 15.5, y: 10.2, radius: 0.35 },
      { type: 'torch', x: 10.5, y: 15.8, radius: 0.35 },
      { type: 'torch', x: 15.5, y: 15.8, radius: 0.35 },
      { type: 'torch', x: 19.2, y: 7.8, radius: 0.35 },
      { type: 'torch', x: 21.4, y: 6.2, radius: 0.35 }
    ];

    // 거점 외곽 고목과 바위 배치 (Y좌표 깊이 정렬 확인용 나무 포함)
    const treeCoords = [
      [4.5, 5.2], [6.2, 4.3], [21.5, 10.5], [22.2, 14.5], [20.5, 19.5],
      [17.5, 21.5], [9.5, 21.2], [5.2, 19.2], [4.2, 11.5], [11.2, 17.6],
      [15.6, 17.8], [3.5, 15.8], [22.4, 18.2], [14.0, 22.4]
    ];
    treeCoords.forEach(([tx, ty]) => {
      props.push({ type: 'tree_oak', x: tx, y: ty, radius: 0.55 });
    });

    const rockCoords = [
      [5.5, 7.8], [19.8, 16.5], [7.8, 19.8], [22.0, 4.8]
    ];
    rockCoords.forEach(([rx, ry]) => {
      props.push({ type: 'rock', x: rx, y: ry, radius: 0.55 });
    });

    const npcs = [
      {
        id: 'npc_dora',
        name: '잡화 상인 도라',
        roleTitle: '<물약·두루마리·장비>',
        spriteId: 'npc_dora',
        modal: 'shop',
        x: 10.3,
        y: 9.0
      },
      {
        id: 'npc_blacksmith',
        name: '강화의 대장장이 철루',
        roleTitle: '<무기·방어구 인챈트>',
        spriteId: 'npc_blacksmith',
        modal: 'forge',
        x: 16.2,
        y: 9.0
      },
      {
        id: 'npc_warehouse',
        name: '창고지기 도린',
        roleTitle: '<아이템·크로니아 보관>',
        spriteId: 'npc_warehouse',
        modal: 'warehouse',
        x: 9.0,
        y: 14.8
      }
    ];

    const portals = [
      {
        id: 'portal_to_ash_forest',
        name: '잿빛 숲 입구',
        subLabel: '[사냥터 이동]',
        x: 20.6,
        y: 5.8,
        targetMap: 'ash_forest',
        targetX: 6.8,
        targetY: 6.8
      }
    ];

    return {
      id: 'whisper_isle',
      name: '속삭임 섬',
      isSafeZone: true,
      size,
      spawnX: 13.0,
      spawnY: 14.8,
      tiles,
      props,
      npcs,
      portals
    };
  }

  function buildAshForestMap() {
    const size = 44;
    const tiles = [];
    for (let y = 0; y < size; y++) {
      const row = [];
      for (let x = 0; x < size; x++) {
        const distStart = Math.hypot(x - 6.5, y - 6.5);
        const distBoss = Math.hypot(x - 34.0, y - 34.0);

        if (distStart < 3.4) {
          row.push(1); // 귀환 포탈 석판 지대
        } else if (distBoss < 4.5) {
          row.push(3); // 보스 강림 고대 제단 돌바닥
        } else if (
          Math.abs(x - y) <= 1.3 && x >= 6 && x <= 34 ||
          (Math.abs(x - 20) <= 1 && y >= 10 && y <= 32) ||
          (Math.abs(y - 22) <= 1 && x >= 10 && x <= 34)
        ) {
          row.push(2); // 어두운 흙길
        } else {
          row.push(0); // 짙은 다크 판타지 숲 잔디
        }
      }
      tiles.push(row);
    }

    const props = [
      // 입구 및 제단 횃불
      { type: 'torch', x: 8.5, y: 5.8, radius: 0.35 },
      { type: 'torch', x: 5.8, y: 8.5, radius: 0.35 },
      { type: 'torch', x: 19.2, y: 19.2, radius: 0.35 },
      { type: 'torch', x: 22.8, y: 21.2, radius: 0.35 },
      { type: 'torch', x: 31.0, y: 31.0, radius: 0.35 },
      { type: 'torch', x: 37.0, y: 31.0, radius: 0.35 },
      { type: 'torch', x: 31.0, y: 37.0, radius: 0.35 },
      { type: 'torch', x: 37.0, y: 37.0, radius: 0.35 },
      // 제단 유적 기둥
      { type: 'ruin_pillar', x: 31.5, y: 34.0, radius: 0.6 },
      { type: 'ruin_pillar', x: 36.5, y: 34.0, radius: 0.6 }
    ];

    // 결정론적 시드로 나무·바위·묘비를 자연스럽게 배치 (길과 포탈·제단 중심은 비움)
    let seed = 918273;
    function rand() {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    }

    for (let i = 0; i < 92; i++) {
      const px = 3 + rand() * (size - 6);
      const py = 3 + rand() * (size - 6);
      const distStart = Math.hypot(px - 6.8, py - 6.8);
      const distBoss = Math.hypot(px - 34.0, py - 34.0);
      if (distStart < 5.0 || distBoss < 5.2) continue;

      const tx = Math.floor(px);
      const ty = Math.floor(py);
      if (tiles[ty]?.[tx] === 2) continue; // 흙길은 막지 않음

      // 기존 오브젝트와 너무 가까우면 스킵
      if (props.some((p) => Math.hypot(p.x - px, p.y - py) < 2.2)) continue;

      const roll = rand();
      if (roll < 0.58) {
        props.push({
          type: roll < 0.28 ? 'tree_dead' : 'tree_oak',
          x: Number(px.toFixed(2)),
          y: Number(py.toFixed(2)),
          radius: 0.55
        });
      } else if (roll < 0.84) {
        props.push({
          type: 'rock',
          x: Number(px.toFixed(2)),
          y: Number(py.toFixed(2)),
          radius: 0.55
        });
      } else {
        props.push({
          type: 'tombstone',
          x: Number(px.toFixed(2)),
          y: Number(py.toFixed(2)),
          radius: 0.4
        });
      }
    }

    const portals = [
      {
        id: 'portal_to_whisper_isle',
        name: '속삭임 섬 귀환진',
        subLabel: '[안전지대 이동]',
        x: 5.5,
        y: 5.5,
        targetMap: 'whisper_isle',
        targetX: 19.2,
        targetY: 7.4
      }
    ];

    // 몬스터 리스폰 존 정의
    const spawnZones = [
      { monsterId: 'orc_warrior', count: 8, cx: 14, cy: 13, spread: 5.5 },
      { monsterId: 'orc_warrior', count: 5, cx: 12, cy: 23, spread: 5.0 },
      { monsterId: 'skeleton_archer', count: 7, cx: 23, cy: 14, spread: 5.8 },
      { monsterId: 'skeleton_archer', count: 5, cx: 19, cy: 25, spread: 5.5 },
      { monsterId: 'bear_kin', count: 7, cx: 26, cy: 24, spread: 6.2 },
      { monsterId: 'stone_golem', count: 6, cx: 31, cy: 29, spread: 6.5 }
    ];

    return {
      id: 'ash_forest',
      name: '잿빛 숲',
      isSafeZone: false,
      size,
      spawnX: 6.8,
      spawnY: 6.8,
      bossSpawnX: 34.0,
      bossSpawnY: 34.0,
      killsForBoss: 18,
      tiles,
      props,
      npcs: [],
      portals,
      spawnZones
    };
  }

  const MAPS = {
    whisper_isle: buildWhisperIsleMap(),
    ash_forest: buildAshForestMap()
  };

  // P0-4 전환 전 미수정 game.js / ui.js 호환용 비열거형(non-enumerable) 별칭 등록
  function defineHiddenAlias(target, oldKey, newKey) {
    Object.defineProperty(target, oldKey, {
      enumerable: false,
      configurable: true,
      get() {
        return target[newKey];
      }
    });
  }

  defineHiddenAlias(MAPS, 'village', 'whisper_isle');
  defineHiddenAlias(MAPS, 'forest', 'ash_forest');
  defineHiddenAlias(MONSTERS, 'hell_skeleton_lord', 'ember_tomb_lord');

  const legacyEquipAliases = [
    ['wp_knight_3', 'sword_oath'],
    ['wp_dark_3', 'dual_obsidian'],
    ['wp_leg_knight', 'sword_judgment'],
    ['wp_leg_death', 'sword_hellfire'],
    ['wp_leg_elf', 'bow_abyss'],
    ['wp_leg_wiz', 'staff_ember'],
    ['wp_leg_dark', 'dual_thunder'],
    ['ar_helm_rare', 'helm_warden'],
    ['ar_plate_rare', 'armor_warden'],
    ['ar_helm_leg', 'helm_tomblord'],
    ['ar_armor_leg', 'armor_goldplate'],
    ['ar_sub_rare', 'cloak_ward']
  ];
  legacyEquipAliases.forEach(([oldKey, newKey]) => {
    defineHiddenAlias(EQUIP_TEMPLATES, oldKey, newKey);
  });

  // 레벨별 필요 경험치 테이블
  function getExpNeeded(level) {
    return Math.floor(90 * Math.pow(level, 1.55));
  }

  // 새 캐릭터 초기 데이터 생성
  function createNewCharacter(nickname, classId) {
    const cls = CLASSES[classId] || CLASSES.knight;
    const equipment = {
      weapon: null,
      helm: null,
      armor: null,
      sub: null
    };

    let uidCounter = Date.now();
    function makeEquipInstance(templateId, enchant = 0) {
      const tpl = EQUIP_TEMPLATES[templateId];
      if (!tpl) return null;
      uidCounter += 1;
      return {
        uid: `eq_${uidCounter}_${Math.random().toString(36).slice(2, 6)}`,
        templateId: tpl.templateId,
        name: tpl.name,
        slot: tpl.slot,
        equipCategory: tpl.equipCategory,
        iconType: tpl.iconType,
        rarity: tpl.rarity,
        enchant
      };
    }

    cls.starterEquip.forEach((tplId) => {
      const inst = makeEquipInstance(tplId, 0);
      if (inst) equipment[inst.slot] = inst;
    });

    // 인벤토리 초기 보급품 (즉시 사냥·물약·변신·인챈트 체험 가능)
    const consumables = {
      red_potion: 35,
      conc_potion: 10,
      teleport_scroll: 10,
      return_scroll: 6,
      weapon_scroll: 7,
      armor_scroll: 6,
      haste_potion: 5,
      blessed_scroll: 1,
      poly_scroll: 5
    };

    // 예비 무기 1자루 인벤토리 지급 (고강화 증발 시 대비)
    const bagEquips = [makeEquipInstance(cls.starterEquip[0], 0)];

    return {
      nickname,
      classId: cls.id,
      className: cls.name,
      level: 1,
      exp: 0,
      expPct: 0,
      hp: cls.baseHp + 40,
      mp: cls.baseMp + 20,
      cur: 5000,
      gold: 5000,
      alignment: 500, // 로우풀 / 뉴트럴 / 카오틱 기준 성향치 (0~1000, 기본 500)
      mapId: 'whisper_isle',
      x: MAPS.whisper_isle.spawnX,
      y: MAPS.whisper_isle.spawnY,
      equipment,
      consumables,
      bagEquips,
      warehouse: {
        cur: 0,
        gold: 0,
        equips: []
      },
      autoSettings: {
        autoPotionPct: 70, // 기본 70% 이하 시 붉은 회복약 자동 복용
        autoReturnPct: 25, // 기본 25% 이하 시 귀환 두루마리 자동 사용
        autoUseSkill: true,
        autoLoot: true
      },
      polymorph: {
        activeId: null,
        remainSec: 0
      },
      buffs: {
        hasteRemainSec: 0
      },
      stats: {
        kills: 0,
        bossKills: 0,
        maxEnchantReached: 0
      }
    };
  }

  return {
    CLASSES,
    CONSUMABLES,
    EQUIP_TEMPLATES,
    ENCHANT_RULES,
    POLYMORPHS,
    SHOP_CATALOG,
    MONSTERS,
    MAPS,
    getExpNeeded,
    createNewCharacter
  };
})();
