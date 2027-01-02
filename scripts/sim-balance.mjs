#!/usr/bin/env node
/* ==========================================================================
   sim-balance.mjs - 발트라 연대기 Lv.1~60 결정론적 성장·전투·경제 밸런스 시뮬레이터 CLI
   - 외부 의존성 0건 (순수 Node.js + Mulberry32 고정 시드 PRNG + src/core/rules.js)
   - G1 강화 3구간(+10~+30 질주 및 +7+ 별철 촉매) + G2 3구간 경험치(+1%/+7%)·스탯(1.6x/1.4x)
   - 4클래스(기사·엘프·법사·암살자) Lv.1~60 페이싱, 일반 몹·보스 TTK, 누적 크로니아 소각률,
     엔드 구간 전설 기대 획득 수 및 클래스 간 성장/DPS/TTK 편차 한계 실측
   - 기본 모드: 기준선 리포트 출력 후 exit 0 / --check 모드: 목표 밴드 1건이라도 이탈 시 exit 1
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_LEVEL,
  MAX_ENHANCE_LEVEL,
  ENHANCE_RULES,
  BOUND_CATALYST_ITEM_ID,
  LEGENDARY_COOLDOWN_SECONDS,
  normalizeEnhanceRules,
  calcExpNeeded,
  calcClassBaseStatsAtLevel,
  calcMeleeDamage,
  getEnchantBonus,
  rollEnchantStep,
  calcEnchantFee,
  calcExpectedEnchantCost,
  rollDrops,
  rollCurrencyDrop,
  resolveAttackSpeedProfile,
  calcExpectedCombatDps,
  isSkillUnlocked,
  estimateSecondarySkillSustainProfile
} from '../src/core/rules.js';
import {
  PARTY_SYNERGY_CLASS_IDS,
  TANK_CONTRIBUTION_FLOOR_RATIO,
  PARTY_EXP_BONUS_PCT_BY_ACTIVE_COUNT,
  calcPartySynergy,
  applyPartySynergyToAtk,
  applyPartySynergyDamageTaken,
  calcPartyContributionShares,
  getPartyExpBonusPct,
  getPartyExpMultiplier,
  calcPartyExpSettlement
} from '../src/core/partySynergy.js';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), '..');
const DEFAULT_DATA_DIR = path.join(REPO_ROOT, 'data');

export const DEFAULT_SEED = 20260301;

// [P-G2-2] Lv.60 확장 기준 4대 밸런스 밴드 + 4클래스 편차 상한 정의
export const TARGET_BANDS = Object.freeze({
  // [지표 1: 레벨 페이싱 밴드 (Phase C43 만렙 2주 목표: Lv.1~20 쾌적 보존 + Lv.21~60 2주 페이싱 + 클래스 편차)]
  avgHoursToLv20: { min: 12.0, max: 18.0 },
  avgHoursToLv40: { min: 95.0, max: 175.0 },
  avgHoursLv41To50: { min: 45.0, max: 90.0 },
  avgHoursLv51To60: { min: 70.0, max: 135.0 },
  avgHoursToLv60: { min: 240.0, max: 360.0 },
  classPacingSpreadRatioLv60: { min: 1.0, max: 1.38 },

  // [지표 2: 구간별 일반 몬스터 및 보스 TTK 밴드 + 엔드 구간 클래스 편차]
  avgFieldTtkLv41To50Sec: { min: 4.5, max: 13.0 },
  avgFieldTtkLv51To60Sec: { min: 3.5, max: 10.5 },
  boss4pTtkSec: { min: 45.0, max: 120.0 },
  endgameBoss4pTtkLv60Sec: { min: 12.0, max: 36.0 },
  endgameFieldTtkSpreadRatio: { min: 1.0, max: 1.65 },
  endgameDpsSpreadRatioLv60: { min: 1.0, max: 1.65 },

  // [지표 3: 크로니아 소각률(Burn Rate) 밴드 (기존 Lv.25 보존 + Lv.60 누적 소각률)]
  avgCroniaSinkRatio: { min: 0.45, max: 0.85 },
  avgCroniaBurnRateLv60: { min: 0.45, max: 0.80 },

  // [지표 4: 전설 아이템 드롭률 및 엔드 구간(Lv.41~60) 기대 획득 수 밴드 — 보스 500킬 강림 & 2주 페이싱 기준]
  endgameLegendariesPerHour: { min: 0.22, max: 0.70 },
  expectedEndgameLegendariesPerPlayer: { min: 1.80, max: 5.50 },

  // [G3-1 이종 직업 파티 시너지 4인 풀조합 · 탱커 기여도 하한 밴드]
  partySynergyDpsGainRatioLv60: { min: 1.12, max: 1.4 },
  partySynergyBoss4pTtkLv25Sec: { min: 40.0, max: 120.0 },
  partySynergyBoss4pTtkLv60Sec: { min: 8.0, max: 36.0 },
  tankContributionShareLv60: { min: TANK_CONTRIBUTION_FLOOR_RATIO, max: 0.6 },
  tankLowEngagementShare: { min: TANK_CONTRIBUTION_FLOOR_RATIO, max: 0.3 },
  idleTankContributionShare: { min: 0, max: 0.0001 },

  // [G3-2 파티 경험치 배율 확장(130%/155%/180%) 인당 시간당 경험치 협동 우위 밴드]
  party2pExpPerHourGainRatio: { min: 1.04, max: 1.45 },
  party3pExpPerHourGainRatio: { min: 1.10, max: 1.60 },
  party4pExpPerHourGainRatio: { min: 1.18, max: 1.80 }
});

const EQUIP_SLOTS = Object.freeze(['weapon', 'helm', 'armor', 'sub']);
const CLASS_ORDER = Object.freeze(['knight', 'elf', 'wizard', 'dark']);
const ROAM_OVERHEAD_SEC = 3.4;
const TOWN_RETURN_MULT = 1.08;
const HASTE_ATK_SPEED_MULT = 1.22;
const ENDGAME_POLYMORPH_ID = 'oblivion_knight';
const ENDGAME_POLYMORPH_BONUS_ATK = 10;
const ENDGAME_POLYMORPH_MOVE_MULT = 1.25;
const BOSS_UPTIME_FACTOR = 0.82;
const ENDGAME_PARTY_SHARE_FACTOR = 0.25;
const ENDGAME_BOSS_PARTICIPATION_RATE = 0.25;
const SAMPLE_KILLS_PER_LEVEL = 64;
const ENCHANT_TRIALS = 24;

export function createSeededRng(seed = DEFAULT_SEED) {
  let state = (Number(seed) >>> 0) || DEFAULT_SEED;
  return function nextRand() {
    state = (state + 0x6d2b79f5) >>> 0;
    let r = Math.imul(state ^ (state >>> 15), 1 | state);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function loadContentDocs(dataDir = DEFAULT_DATA_DIR) {
  const readJson = (name) =>
    JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
  const talentsPath = path.join(dataDir, 'talents.json');
  return {
    items: readJson('items.json'),
    classes: readJson('classes.json'),
    drops: readJson('drops.json'),
    monsters: readJson('monsters.json'),
    maps: readJson('maps.json'),
    talents: fs.existsSync(talentsPath) ? readJson('talents.json') : null
  };
}

function scoreEquipItem(item) {
  return (
    (Number(item.atk) || 0) * 2.5 +
    (Number(item.def) || 0) * 2.0 +
    (Number(item.bonusHp) || 0) * 0.15 +
    (Number(item.critBonus) || 0) * 100
  );
}

// G1 강화 3구간(안전 +1~+6 / 도박 +7~+9 / 질주 +10~+30)을 반영한 봇 레벨별 장비·강화 목표 정책
export function getTierPolicy(level) {
  if (level >= 56) {
    return {
      tier: 8,
      grades: ['common', 'rare', 'unique', 'legendary'],
      weaponEnchant: 18,
      armorEnchant: 14,
      useCatalyst: true
    };
  }
  if (level >= 51) {
    return {
      tier: 7,
      grades: ['common', 'rare', 'unique', 'legendary'],
      weaponEnchant: 15,
      armorEnchant: 12,
      useCatalyst: true
    };
  }
  if (level >= 45) {
    return {
      tier: 6,
      grades: ['common', 'rare', 'unique', 'legendary'],
      weaponEnchant: 12,
      armorEnchant: 9,
      useCatalyst: true
    };
  }
  if (level >= 40) {
    return {
      tier: 5,
      grades: ['common', 'rare', 'unique', 'legendary'],
      weaponEnchant: 9,
      armorEnchant: 7,
      useCatalyst: true
    };
  }
  if (level >= 32) {
    return { tier: 4, grades: ['common', 'rare', 'unique'], weaponEnchant: 7, armorEnchant: 5, useCatalyst: false };
  }
  if (level >= 24) {
    return { tier: 3, grades: ['common', 'rare', 'unique'], weaponEnchant: 6, armorEnchant: 4, useCatalyst: false };
  }
  if (level >= 16) {
    return { tier: 2, grades: ['common', 'rare'], weaponEnchant: 4, armorEnchant: 3, useCatalyst: false };
  }
  if (level >= 8) {
    return { tier: 1, grades: ['common', 'rare'], weaponEnchant: 2, armorEnchant: 2, useCatalyst: false };
  }
  return { tier: 0, grades: ['common'], weaponEnchant: 0, armorEnchant: 0, useCatalyst: false };
}

// Lv.40+ 엔드 구간 15pt 특성(공격 트리 풀투자 12pt + 생존 Tier 1 3pt) 결정론 합산
function buildBotEndgameTalentModifiers(talentsDoc, classId, level) {
  if (level < 40 || !talentsDoc || !Array.isArray(talentsDoc.trees)) {
    return null;
  }
  const tree = talentsDoc.trees.find((t) => t && t.classId === classId);
  if (!tree || !Array.isArray(tree.nodes)) return null;

  const maxPts = Math.max(1, Math.min(15, Number(talentsDoc.maxTalentPoints) || 15));
  let remaining = maxPts;
  const allocated = {};

  for (const branch of ['offense', 'survival', 'hybrid']) {
    const branchNodes = tree.nodes
      .filter((n) => n && n.branch === branch)
      .sort((a, b) => a.tier - b.tier);
    for (const node of branchNodes) {
      if (remaining <= 0) break;
      const ranks = Math.min(remaining, Math.max(0, Number(node.maxRank) || 0));
      if (ranks > 0) {
        allocated[node.id] = ranks;
        remaining -= ranks;
      }
    }
  }

  const mods = {
    bonusAtk: 0,
    bonusDef: 0,
    bonusHp: 0,
    bonusMp: 0,
    critBonus: 0,
    hitBonus: 0,
    doubleHitBonus: 0,
    atkSpeedBonus: 0,
    moveSpeedBonus: 0,
    skillDamageBonus: 0,
    potionHealBonus: 0
  };

  for (const node of tree.nodes) {
    const rank = allocated[node.id] || 0;
    if (!rank || !node.effectsPerRank) continue;
    for (const [k, v] of Object.entries(node.effectsPerRank)) {
      if (k in mods) {
        mods[k] += (Number(v) || 0) * rank;
      }
    }
  }
  return mods;
}

function computeCharacterCombatStats(cls, level, loadout, talentsDoc = null, partySynergy = null) {
  const baseStats = calcClassBaseStatsAtLevel(cls, level);
  const talentMods = buildBotEndgameTalentModifiers(talentsDoc, cls.id, level);
  const endgameActive = level >= 40;

  let { maxHp, maxMp, atk, def } = baseStats;
  let crit = Number(cls.critChance) || 0;
  let hitRate = Number(cls.hitRate) || 0.9;
  let doubleHitChance = Number(cls.doubleHitChance) || 0;

  for (const slot of EQUIP_SLOTS) {
    const entry = loadout[slot];
    if (!entry || !entry.tpl) continue;
    const equipCategory = slot === 'weapon' ? 'weapon' : 'armor';
    const bonus = getEnchantBonus({ equipCategory, enchant: entry.enchant });
    atk += (Number(entry.tpl.atk) || 0) + bonus.atk;
    def += (Number(entry.tpl.def) || 0) + bonus.def;
    maxHp += (Number(entry.tpl.bonusHp) || 0) + bonus.hp;
    maxMp += Number(entry.tpl.bonusMp) || 0;
    crit += Number(entry.tpl.critBonus) || 0;
  }

  if (endgameActive) {
    atk += ENDGAME_POLYMORPH_BONUS_ATK;
  }
  if (talentMods) {
    atk += talentMods.bonusAtk;
    def += talentMods.bonusDef;
    maxHp += talentMods.bonusHp;
    maxMp += talentMods.bonusMp;
    crit += talentMods.critBonus;
    hitRate = Math.min(0.99, hitRate + talentMods.hitBonus);
    doubleHitChance = Math.min(0.55, doubleHitChance + talentMods.doubleHitBonus);
  }

  // [G3-1] 클라이언트 전투(combat.js)와 동일한 공용 시너지 수식(partySynergy.js) 적용
  const synergyActive = Boolean(partySynergy && partySynergy.active);
  if (synergyActive) {
    atk = applyPartySynergyToAtk(atk, partySynergy);
    crit += partySynergy.critChanceBonus;
  }

  const speedProfile = resolveAttackSpeedProfile({
    classId: cls.id,
    classBaseInterval: cls.attackInterval,
    classAttackRange: cls.attackRange,
    classAttackType: cls.attackType,
    weapon: loadout.weapon?.tpl || null,
    hasteActive: true,
    hasteMult: HASTE_ATK_SPEED_MULT,
    polymorphId: endgameActive ? ENDGAME_POLYMORPH_ID : null,
    talentAtkSpeedBonus: talentMods ? talentMods.atkSpeedBonus : 0,
    skillAtkSpeedBonus: synergyActive ? partySynergy.atkSpeedBonus : 0
  });

  const moveSpeedMult = endgameActive
    ? ENDGAME_POLYMORPH_MOVE_MULT * (1 + (talentMods ? talentMods.moveSpeedBonus : 0))
    : 1.0;

  return {
    maxHp,
    maxMp,
    atk,
    def,
    crit: Math.min(0.78, crit),
    hitRate,
    doubleHitChance,
    skillDamageMult: 1 + (talentMods ? talentMods.skillDamageBonus : 0),
    potionHealMult: 1 + (talentMods ? talentMods.potionHealBonus : 0),
    roamOverheadSec: ROAM_OVERHEAD_SEC / Math.max(1.0, moveSpeedMult),
    attackRange: speedProfile.attackRange,
    effAtkInterval: speedProfile.attackInterval,
    attackFrames: speedProfile.attackFrames,
    swingPowerMult: speedProfile.swingPowerMult,
    weaponFamily: speedProfile.weaponFamily
  };
}

function estimateExpectedPlayerDps(cls, stats, targetDef, includeAoe = true) {
  return calcExpectedCombatDps({
    cls,
    stats,
    targetDef,
    includeAoe,
    calcDamageFn: calcMeleeDamage
  });
}

function scoreWeaponByExpectedDps(cls, level, item, weaponEnchant, talentsDoc = null) {
  const probeStats = computeCharacterCombatStats(
    cls,
    level,
    { weapon: { tpl: item, enchant: weaponEnchant } },
    talentsDoc
  );
  return estimateExpectedPlayerDps(cls, probeStats, 120, true);
}

function selectLoadoutForLevel(cls, level, itemsById, equipItems, talentsDoc = null) {
  const policy = getTierPolicy(level);
  const loadout = {};

  if (policy.tier === 0) {
    for (const itemId of cls.starterEquip || []) {
      const tpl = itemsById[itemId];
      if (tpl && EQUIP_SLOTS.includes(tpl.slot)) {
        loadout[tpl.slot] = { tpl, enchant: 0 };
      }
    }
    return { tier: policy.tier, policy, loadout };
  }

  for (const slot of EQUIP_SLOTS) {
    const candidates = equipItems.filter((it) => {
      if (it.slot !== slot) return false;
      if (!policy.grades.includes(it.grade)) return false;
      if (Number.isInteger(it.requiredLevel) && level < it.requiredLevel) return false;
      if (Array.isArray(it.classes) && it.classes.length > 0 && !it.classes.includes(cls.id)) {
        return false;
      }
      return true;
    });

    const targetEnchant = slot === 'weapon' ? policy.weaponEnchant : policy.armorEnchant;
    if (slot === 'weapon' && level >= 40) {
      candidates.sort(
        (a, b) =>
          scoreWeaponByExpectedDps(cls, level, b, targetEnchant, talentsDoc) -
          scoreWeaponByExpectedDps(cls, level, a, targetEnchant, talentsDoc)
      );
    } else {
      candidates.sort((a, b) => scoreEquipItem(b) - scoreEquipItem(a));
    }

    const chosen = candidates[0] || null;
    if (chosen) {
      loadout[slot] = {
        tpl: chosen,
        enchant: Math.min(chosen.maxEnhance || MAX_ENHANCE_LEVEL, targetEnchant)
      };
    }
  }

  return { tier: policy.tier, policy, loadout };
}

function chooseBestFieldMonster(cls, level, stats, fieldMonsters) {
  const eligible = fieldMonsters.filter((m) => m.level <= level + 3);
  const pool = eligible.length > 0 ? eligible : [fieldMonsters[0]];
  const roamSec = level >= 40 ? stats.roamOverheadSec : ROAM_OVERHEAD_SEC;

  let bestMob = pool[0];
  let bestRate = -1;

  for (const mob of pool) {
    const dps = estimateExpectedPlayerDps(cls, stats, mob.def, true);
    const estKillSec = mob.hp / Math.max(1, dps);
    const rate = mob.exp / (estKillSec + roamSec);
    if (rate > bestRate) {
      bestRate = rate;
      bestMob = mob;
    }
  }

  return bestMob;
}

function simulateUpgradeSink(
  prevLoadout,
  nextLoadout,
  itemsById,
  rng,
  useCatalyst = false,
  enhanceRules = ENHANCE_RULES
) {
  const cfg = enhanceRules || ENHANCE_RULES;
  const catalystCfg = cfg.catalyst || ENHANCE_RULES.catalyst;
  const catalystId = catalystCfg.catalystItemId || BOUND_CATALYST_ITEM_ID;
  const requireFrom = Math.max(1, Number(catalystCfg.requireCatalystFrom) || 7);
  const catalystUnitQty = Math.max(1, Number(catalystCfg.qty) || 1);
  const weaponScrollPrice = Number(itemsById.weapon_scroll?.price) || 1500;
  const armorScrollPrice = Number(itemsById.armor_scroll?.price) || 1200;
  const catalystTpl = itemsById[catalystId] || itemsById.star_iron;
  const catalystPrice = (Number(catalystTpl?.price) || 1400) * catalystUnitQty;
  let totalUpgradeCost = 0;

  for (const slot of EQUIP_SLOTS) {
    const nextEntry = nextLoadout[slot];
    if (!nextEntry || !nextEntry.tpl) continue;

    const prevEntry = prevLoadout ? prevLoadout[slot] : null;
    const sameTemplate = Boolean(prevEntry && prevEntry.tpl?.id === nextEntry.tpl.id);
    const startEnchant = sameTemplate ? prevEntry.enchant : 0;
    const targetEnchant = nextEntry.enchant;
    const equipCategory = slot === 'weapon' ? 'weapon' : 'armor';
    const scrollPrice = equipCategory === 'weapon' ? weaponScrollPrice : armorScrollPrice;

    if (!sameTemplate && nextEntry.tpl.shopCategory === 'equipment') {
      totalUpgradeCost += Number(nextEntry.tpl.price) || 0;
    }

    if (targetEnchant <= startEnchant) continue;

    const maxGuard = targetEnchant >= 10 ? 5000 : 400;
    let sumTrials = 0;
    for (let trial = 0; trial < ENCHANT_TRIALS; trial += 1) {
      let curLv = startEnchant;
      let cost = 0;
      let guard = 0;
      while (curLv < targetEnchant && guard < maxGuard) {
        guard += 1;
        const fee = calcEnchantFee(
          { grade: nextEntry.tpl.grade, enchant: curLv },
          false
        );
        const catalystCost =
          useCatalyst && curLv + 1 >= requireFrom ? catalystPrice : 0;
        cost += scrollPrice + fee + catalystCost;
        const res = rollEnchantStep(
          equipCategory,
          curLv,
          false,
          rng,
          nextEntry.tpl.maxEnhance || MAX_ENHANCE_LEVEL,
          {
            useCatalyst,
            requireCatalystFrom: requireFrom,
            catalystItemId: catalystId,
            catalystStock: Infinity,
            rules: cfg
          }
        );
        if (res.success) {
          curLv = res.nextEnchant;
        } else if (res.destroyed) {
          if (!useCatalyst) {
            curLv = 0;
            const replaceCost =
              nextEntry.tpl.shopCategory === 'equipment'
                ? Number(nextEntry.tpl.price) || 0
                : Number(nextEntry.tpl.sellPrice) || 1800;
            cost += replaceCost;
          }
        } else if (res.canAttempt) {
          curLv = res.nextEnchant;
        } else {
          break;
        }
      }
      sumTrials += cost;
    }

    totalUpgradeCost += sumTrials / ENCHANT_TRIALS;
  }

  return totalUpgradeCost;
}

function simulateSampleKills(cls, level, stats, mob, dropEntries, itemsById, rng) {
  const rawPrimary = cls.primarySkill;
  const primaryUnlocked = Boolean(rawPrimary && isSkillUnlocked(rawPrimary, level));
  const sk = primaryUnlocked ? rawPrimary : null;
  const cd = Math.max(2.5, Number(rawPrimary?.cooldown) || 6.0);
  const manaBoltSk = Array.isArray(cls.skillTree)
    ? cls.skillTree.find((s) => s && s.id === 'mana_bolt' && s.isBasicReplace && isSkillUnlocked(s, level))
    : null;
  const manaDrainUnlocked = Array.isArray(cls.skillTree)
    ? cls.skillTree.some((s) => s && s.id === 'mana_drain' && isSkillUnlocked(s, level))
    : false;
  // 마력 탄환(mana_bolt) 평타 치환: Lv.40+ 고MP·전설 지팡이·마력 흡수 구간에서 가동률 상향 반영
  const boltUptime = manaBoltSk
    ? primaryUnlocked
      ? level >= 40
        ? 0.68
        : 0.1
      : manaDrainUnlocked
        ? 0.76
        : 0.6
    : 0;
  const effBasicSwingMult =
    (stats.swingPowerMult ?? 1.0) *
    (1 + Math.max(0, (Number(manaBoltSk?.damageMult) || 1.0) - 1.0) * boltUptime);

  const isRangedPlayer = stats.attackRange >= 4.0;
  const isDirectMeleeMob = (Number(mob.attackRange) || 1.5) < 2.5;
  const hasMeleeEncounterPressure =
    isDirectMeleeMob || (level >= 40 && Boolean(mob.summonMonsterId));
  const secSustain = estimateSecondarySkillSustainProfile(cls, level, {
    isMeleeMob: hasMeleeEncounterPressure
  });
  const mobApproachSec =
    isRangedPlayer && isDirectMeleeMob
      ? Math.max(0, (stats.attackRange - (Number(mob.attackRange) || 1.4)) / Math.max(1.0, Number(mob.speed) || 2.0))
      : 0;
  const roamSec = level >= 40 ? stats.roamOverheadSec : ROAM_OVERHEAD_SEC;
  const skillDamageMult = level >= 40 ? stats.skillDamageMult || 1.0 : 1.0;

  const curDrop = dropEntries.find((e) => e.itemId === 'cur') || null;
  const itemDrops = dropEntries.filter((e) => e.itemId && e.itemId !== 'cur');

  let sumKillSec = 0;
  let sumNetHpLoss = 0;
  let sumEarnedCur = 0;

  for (let k = 0; k < SAMPLE_KILLS_PER_LEVEL; k += 1) {
    let hpRem = Number(mob.hp) || 100;
    let t = 0;
    let skillCd = rng() * cd * 0.6;
    let stunSavedSec = 0;

    while (hpRem > 0 && t < 300) {
      t += stats.effAtkInterval;
      skillCd -= stats.effAtkInterval;

      if (sk && skillCd <= 0) {
        skillCd = cd * secSustain.primaryCdCadenceMult;
        const shots = Number(sk.shots) || 1;
        const aoeFactor = (sk.aoeRadius ? (level >= 40 ? 1.35 : 1.15) : 1.0) * skillDamageMult;
        for (let s = 0; s < shots; s += 1) {
          const variance = 0.92 + rng() * 0.16;
          const isCrit = sk.guaranteedCrit ? true : rng() < stats.crit;
          const dmg = Math.round(
            calcMeleeDamage({
              atk: stats.atk,
              targetDef: mob.def,
              damageMult: Number(sk.damageMult) || 1.0,
              variance,
              isCrit,
              isDouble: false
            }) * aoeFactor
          );
          hpRem -= dmg;
        }
        if (sk.stunDuration) {
          stunSavedSec += Math.min(1.4, Number(sk.stunDuration) * 0.7);
        }
      } else if (rng() < stats.hitRate) {
        const variance = 0.92 + rng() * 0.16;
        const isCrit = rng() < stats.crit;
        const isDouble = rng() < stats.doubleHitChance;
        hpRem -= calcMeleeDamage({
          atk: stats.atk,
          targetDef: mob.def,
          damageMult: effBasicSwingMult,
          variance,
          isCrit,
          isDouble
        });
      }
    }

    const killTimeSec =
      Math.max(stats.effAtkInterval, t) / Math.max(1.0, secSustain.counterDpsBonusMult || 1.0);
    const cycleSec = (killTimeSec + roamSec) * TOWN_RETURN_MULT;

    const contactSec = Math.max(0, killTimeSec - mobApproachSec - Math.min(killTimeSec * 0.35, stunSavedSec));
    const mobSwings = contactSec / Math.max(0.45, Number(mob.attackInterval) || 1.4);
    const mobHitDmg = calcMeleeDamage({
      atk: mob.atk,
      targetDef: stats.def,
      variance: 0.94 + rng() * 0.12
    });
    const grossHpLoss = mobSwings * mobHitDmg * 0.9;
    const naturalRegen = (2.2 + level * 0.35) * (cycleSec / 4.0);
    const netHpLoss =
      Math.max(0, grossHpLoss * secSustain.hpLossMult - naturalRegen) +
      secSustain.extraHpCostPerKill;

    let earned = 0;
    if (curDrop && rng() <= (Number(curDrop.chance) ?? 1.0)) {
      earned += rollCurrencyDrop(curDrop.min, curDrop.max, rng);
    }

    const rolledItems = rollDrops(itemDrops, rng);
    for (const drop of rolledItems) {
      const tpl = itemsById[drop.itemId];
      if (!tpl) continue;
      if (
        tpl.grade === 'common' ||
        tpl.grade === 'rare' ||
        (level >= 40 && tpl.grade === 'unique')
      ) {
        const qty = rollCurrencyDrop(drop.min ?? 1, drop.max ?? 1, rng);
        const unitSell = Number.isFinite(Number(tpl.sellPrice))
          ? Number(tpl.sellPrice)
          : Math.floor((Number(tpl.price) || 0) * 0.33);
        earned += unitSell * qty * 0.65;
      }
    }

    sumKillSec += killTimeSec;
    sumNetHpLoss += netHpLoss;
    sumEarnedCur += earned;
  }

  return {
    avgKillTimeSec: sumKillSec / SAMPLE_KILLS_PER_LEVEL,
    avgNetHpLoss: sumNetHpLoss / SAMPLE_KILLS_PER_LEVEL,
    avgEarnedCur: sumEarnedCur / SAMPLE_KILLS_PER_LEVEL
  };
}

export const ENHANCE_COMPARISON_MILESTONES = Object.freeze([9, 15, 20, 30]);
export const FIELD_SCROLLS_PER_HOUR = 11;
export const DUNGEON_SCROLLS_PER_HOUR = 30;

export function buildEnhanceCatalystComparisonReport({
  milestones = ENHANCE_COMPARISON_MILESTONES,
  fieldScrollsPerHour = FIELD_SCROLLS_PER_HOUR,
  dungeonScrollsPerHour = DUNGEON_SCROLLS_PER_HOUR,
  requireCatalystFrom = 7
} = {}) {
  const cleanFieldRate = Math.max(0.1, Number(fieldScrollsPerHour) || FIELD_SCROLLS_PER_HOUR);
  const cleanDungeonRate = Math.max(0.1, Number(dungeonScrollsPerHour) || DUNGEON_SCROLLS_PER_HOUR);
  const cleanMilestones = (Array.isArray(milestones) ? milestones : ENHANCE_COMPARISON_MILESTONES)
    .map((m) => Math.max(1, Math.min(MAX_ENHANCE_LEVEL, Math.floor(Number(m) || 1))));

  const buildForCategory = (equipCategory) =>
    cleanMilestones.map((targetEnchant) => {
      const planA = calcExpectedEnchantCost(equipCategory, targetEnchant, {
        useCatalyst: false,
        requireCatalystFrom
      });
      const planB = calcExpectedEnchantCost(equipCategory, targetEnchant, {
        useCatalyst: true,
        requireCatalystFrom
      });
      return {
        equipCategory,
        targetEnchant,
        expectedScrolls: planA.expectedScrolls,
        expectedDestroyedItems: planA.expectedDestroyedItems,
        planACatalysts: planA.expectedCatalysts,
        planBCatalysts: planB.expectedCatalysts,
        fieldHoursAt11PerHour: Number((planA.expectedScrolls / cleanFieldRate).toFixed(2)),
        dungeonHoursAt30PerHour: Number((planA.expectedScrolls / cleanDungeonRate).toFixed(2)),
        planBCatalystHoursAt30PerHour: Number((planB.expectedCatalysts / cleanDungeonRate).toFixed(2))
      };
    });

  return {
    fieldScrollsPerHour: cleanFieldRate,
    dungeonScrollsPerHour: cleanDungeonRate,
    requireCatalystFrom,
    weapon: buildForCategory('weapon'),
    armor: buildForCategory('armor')
  };
}

export function calcLegendariesPerHour(simContext = {}) {
  const {
    bossMonster = null,
    dropTables = {},
    itemsById = {},
    mapsList = [],
    avgFieldCycleSecPerKill = 12,
    bossTtkSec = 80,
    cooldownSeconds = LEGENDARY_COOLDOWN_SECONDS,
    bossFallbackChance = 0.75
  } = simContext;

  const huntingMaps = (mapsList || []).filter((m) => m && !m.safe && Number(m.killsForBoss) > 0);
  const killsForBoss =
    huntingMaps.length > 0
      ? huntingMaps.reduce((acc, m) => acc + Number(m.killsForBoss || 500), 0) / huntingMaps.length
      : 500;

  const bossDropTable = bossMonster ? dropTables[bossMonster.dropTable] || [] : [];
  let missProb = 1.0;
  for (const entry of bossDropTable) {
    const tpl = itemsById[entry.itemId];
    if (!tpl) continue;
    const isLeg =
      String(tpl.grade || '').toLowerCase() === 'legendary' ||
      String(tpl.rarity || '').toLowerCase() === 'legend';
    if (!isLeg) continue;
    const p = Math.max(0, Math.min(1, Number(entry.chance) || 0));
    missProb *= 1 - p;
  }

  const pFromTable = 1 - missProb;
  const pEffective = 1 - (1 - pFromTable) * (1 - Math.max(0, Math.min(1, bossFallbackChance)));
  const bossCycleSec = Math.max(
    1,
    killsForBoss * Math.max(1, avgFieldCycleSecPerKill) + Math.max(1, bossTtkSec)
  );
  const rawBossKillsPerHour = 3600 / bossCycleSec;
  const rawLegendariesPerHour = rawBossKillsPerHour * pEffective;
  const cooldownCapPerHour = cooldownSeconds > 0 ? 3600 / cooldownSeconds : Infinity;
  const legendariesPerHour = Number(Math.min(rawLegendariesPerHour, cooldownCapPerHour).toFixed(2));

  return {
    killsForBoss: Number(killsForBoss.toFixed(2)),
    cooldownSeconds,
    pFromTable: Number(pFromTable.toFixed(4)),
    pEffective: Number(pEffective.toFixed(4)),
    bossCycleSec: Number(bossCycleSec.toFixed(2)),
    bossKillsPerHour: Number(rawBossKillsPerHour.toFixed(2)),
    legendariesPerHour
  };
}

export function evaluateBalanceBands(metrics, targetBands = TARGET_BANDS) {
  const checks = {};
  let allPassed = true;

  for (const [key, band] of Object.entries(targetBands || TARGET_BANDS)) {
    const val = Number(metrics?.[key]);
    const pass = Number.isFinite(val) && val >= band.min && val <= band.max;
    checks[key] = {
      value: val,
      min: band.min,
      max: band.max,
      status: pass ? 'PASS' : 'OUT_OF_BAND'
    };
    if (!pass) allPassed = false;
  }

  return { allPassed, checks };
}

function calcSpreadRatio(values) {
  const valid = (values || []).map(Number).filter((v) => Number.isFinite(v) && v > 0);
  if (valid.length === 0) return 1;
  return Math.max(...valid) / Math.min(...valid);
}

export function runBalanceSimulation(options = {}) {
  const seed = options.seed ?? DEFAULT_SEED;
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : DEFAULT_DATA_DIR;
  const docs = options.docs || loadContentDocs(dataDir);
  const targetBands = options.targetBands || TARGET_BANDS;

  const rng = createSeededRng(seed);
  const lateRng = createSeededRng(((Number(seed) >>> 0) ^ 0x9e3779b9) >>> 0);
  const LV40_BENCHMARK_CAP = 40;

  const itemsList = Array.isArray(docs.items?.items) ? docs.items.items : [];
  const itemsById = Object.fromEntries(itemsList.map((it) => [it.id, it]));
  const equipItems = itemsList.filter((it) => EQUIP_SLOTS.includes(it.slot));

  const classesList = Array.isArray(docs.classes?.classes) ? docs.classes.classes : [];
  const classesById = Object.fromEntries(classesList.map((c) => [c.id, c]));

  const dropTables = docs.drops?.tables || {};
  const allMonsters = Array.isArray(docs.monsters?.monsters) ? docs.monsters.monsters : [];
  const fieldMonsters = allMonsters
    .filter((m) => !m.isBoss)
    .sort((a, b) => a.level - b.level);
  const bossMonster =
    allMonsters.find((m) => m.id === 'ember_tomb_lord') ||
    allMonsters.find((m) => m.isBoss);
  const endgameRefMob = fieldMonsters[fieldMonsters.length - 1] || null;

  const redPotion = itemsById.red_potion || { price: 40, heal: 60 };
  const concPotion = itemsById.conc_potion || { price: 130, heal: 155 };
  const hastePotion = itemsById.haste_potion || { price: 240, duration: 300 };
  const returnScroll = itemsById.return_scroll || { price: 100 };
  const teleportScroll = itemsById.teleport_scroll || { price: 70 };
  const polyScroll = itemsById.poly_scroll || { price: 540, duration: 600 };

  const classReports = [];
  const lv25FieldCycles = [];
  const endgameFieldCycles = [];

  for (const classId of CLASS_ORDER) {
    const cls = classesById[classId];
    if (!cls) continue;

    let elapsedSec = 0;
    let totalEarned = 0;
    let totalSpent = 0;
    let hoursToLv20 = 0;
    let sinkRatioAtLv25 = 0;

    let currentTier = -1;
    let currentLoadout = null;
    const fieldTtksLv41To50 = [];
    const fieldTtksLv51To60 = [];
    let killTimeAtLv50 = 0;
    let killTimeAtLv60 = 0;
    let targetMobHpAtLv50 = 1;
    let targetMobHpAtLv60 = 1;

    const advanceOneLevel = (lv, streamRng) => {
      const { tier, policy, loadout } = selectLoadoutForLevel(
        cls,
        lv,
        itemsById,
        equipItems,
        docs.talents
      );
      if (tier !== currentTier) {
        if (currentTier >= 0) {
          totalSpent += simulateUpgradeSink(
            currentLoadout,
            loadout,
            itemsById,
            streamRng,
            Boolean(policy.useCatalyst),
            normalizeEnhanceRules(docs.items?.enhanceRules)
          );
        }
        currentTier = tier;
        currentLoadout = loadout;
      }

      const stats = computeCharacterCombatStats(cls, lv, currentLoadout, docs.talents);
      const targetMob = chooseBestFieldMonster(cls, lv, stats, fieldMonsters);
      const dropEntries = dropTables[targetMob.dropTable] || [];

      const sample = simulateSampleKills(
        cls,
        lv,
        stats,
        targetMob,
        dropEntries,
        itemsById,
        streamRng
      );

      const roamSec = lv >= 40 ? stats.roamOverheadSec : ROAM_OVERHEAD_SEC;
      const expNeeded = calcExpNeeded(lv);
      const killsNeeded = Math.ceil(expNeeded / Math.max(1, targetMob.exp));
      const cycleSecPerKill = (sample.avgKillTimeSec + roamSec) * TOWN_RETURN_MULT;

      if (lv === 25) {
        lv25FieldCycles.push(cycleSecPerKill);
      }
      if (lv >= 40 && lv < 60) {
        endgameFieldCycles.push(cycleSecPerKill);
      }
      if (lv >= 40 && lv < 50) {
        fieldTtksLv41To50.push(sample.avgKillTimeSec);
      }
      if (lv >= 50 && lv < 60) {
        fieldTtksLv51To60.push(sample.avgKillTimeSec);
      }
      if (lv === 49) {
        killTimeAtLv50 = sample.avgKillTimeSec;
        targetMobHpAtLv50 = Number(targetMob.hp) || 1;
      }
      if (lv === MAX_LEVEL - 1) {
        killTimeAtLv60 = sample.avgKillTimeSec;
        targetMobHpAtLv60 = Number(targetMob.hp) || 1;
      }

      const levelSec = killsNeeded * cycleSecPerKill;

      const potion = lv <= 14 ? redPotion : concPotion;
      const effPotionHeal = Math.max(
        1,
        (Number(potion.heal) || 60) * (lv >= 40 ? stats.potionHealMult || 1.0 : 1.0)
      );
      const potionCostPerKill = (sample.avgNetHpLoss / effPotionHeal) * (Number(potion.price) || 40);
      const polyCost =
        lv >= 40
          ? (levelSec / Math.max(60, Number(polyScroll.duration) || 600)) *
            (Number(polyScroll.price) || 540)
          : 0;
      const buffAndTravelCost =
        (levelSec / Math.max(60, Number(hastePotion.duration) || 300)) *
          (Number(hastePotion.price) || 240) +
        (levelSec / 360) * (Number(returnScroll.price) || 100) +
        (levelSec / 240) * (Number(teleportScroll.price) || 70) +
        polyCost;

      elapsedSec += levelSec;
      totalEarned += killsNeeded * sample.avgEarnedCur;
      totalSpent += killsNeeded * potionCostPerKill + buffAndTravelCost;

      const reachedLevel = lv + 1;
      if (reachedLevel === 20) {
        hoursToLv20 = elapsedSec / 3600;
      }
      if (reachedLevel === 25) {
        sinkRatioAtLv25 = totalSpent / Math.max(1, totalEarned);
      }
    };

    const tier1Cap = Math.min(LV40_BENCHMARK_CAP, MAX_LEVEL);
    for (let lv = 1; lv < tier1Cap; lv += 1) {
      advanceOneLevel(lv, rng);
    }

    const hoursToLv40 = elapsedSec / 3600;
    const totalEarnedLv40 = Math.round(totalEarned);
    const totalSpentLv40 = Math.round(totalSpent);

    let hoursToLv50 = hoursToLv40;
    for (let lv = tier1Cap; lv < MAX_LEVEL; lv += 1) {
      advanceOneLevel(lv, lateRng);
      if (lv + 1 === 50) {
        hoursToLv50 = elapsedSec / 3600;
      }
    }
    const hoursToLv60 = elapsedSec / 3600;
    const hoursLv41To50 = Math.max(0, hoursToLv50 - hoursToLv40);
    const hoursLv51To60 = Math.max(0, hoursToLv60 - hoursToLv50);
    const croniaBurnRateLv60 = totalSpent / Math.max(1, totalEarned);

    const avgArr = (arr) =>
      arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

    const avgFieldTtk41To50 = avgArr(fieldTtksLv41To50);
    const avgFieldTtk51To60 = avgArr(fieldTtksLv51To60);
    const effectiveFieldDpsLv50 =
      killTimeAtLv50 > 0
        ? targetMobHpAtLv50 / killTimeAtLv50
        : (endgameRefMob?.hp || 3200) / Math.max(0.1, avgFieldTtk41To50);
    const effectiveFieldDpsLv60 =
      killTimeAtLv60 > 0
        ? targetMobHpAtLv60 / killTimeAtLv60
        : (endgameRefMob?.hp || 3200) / Math.max(0.1, avgFieldTtk51To60);

    classReports.push({
      classId: cls.id,
      className: cls.name,
      endgameWeaponId: currentLoadout?.weapon?.tpl?.id || null,
      endgameWeaponEnchant: currentLoadout?.weapon?.enchant || 0,
      endgameArmorEnchant: currentLoadout?.armor?.enchant || 0,
      hoursToLv20: Number(hoursToLv20.toFixed(2)),
      hoursToLv40: Number(hoursToLv40.toFixed(2)),
      hoursToLv50: Number(hoursToLv50.toFixed(2)),
      hoursToLv60: Number(hoursToLv60.toFixed(2)),
      hoursLv41To50: Number(hoursLv41To50.toFixed(2)),
      hoursLv51To60: Number(hoursLv51To60.toFixed(2)),
      avgFieldTtkLv41To50Sec: Number(avgFieldTtk41To50.toFixed(2)),
      avgFieldTtkLv51To60Sec: Number(avgFieldTtk51To60.toFixed(2)),
      effectiveFieldDpsLv50: Number(effectiveFieldDpsLv50.toFixed(2)),
      effectiveFieldDpsLv60: Number(effectiveFieldDpsLv60.toFixed(2)),
      croniaSinkRatioLv25: Number(sinkRatioAtLv25.toFixed(4)),
      croniaBurnRateLv60: Number(croniaBurnRateLv60.toFixed(4)),
      totalEarnedLv40,
      totalSpentLv40,
      totalEarnedLv60: Math.round(totalEarned),
      totalSpentLv60: Math.round(totalSpent)
    });
  }

  // 4인 파티 보스 TTK 계산 (Lv.25 기존 기준선 + Lv.50 / Lv.60 엔드 구간)
  const calcPartyBossDpsAtLevel = (targetLv, partySynergy = null) => {
    let sumDps = 0;
    const perClass = {};
    for (const classId of CLASS_ORDER) {
      const cls = classesById[classId];
      if (!cls || !bossMonster) continue;
      const { loadout } = selectLoadoutForLevel(
        cls,
        targetLv,
        itemsById,
        equipItems,
        docs.talents
      );
      const stats = computeCharacterCombatStats(
        cls,
        targetLv,
        loadout,
        docs.talents,
        partySynergy
      );
      const memberDps =
        estimateExpectedPlayerDps(cls, stats, bossMonster.def, false) *
        BOSS_UPTIME_FACTOR;
      perClass[classId] = Number(memberDps.toFixed(2));
      sumDps += memberDps;
    }
    return { sumDps, perClass };
  };

  const bossLv25 = calcPartyBossDpsAtLevel(25);
  const bossLv50 = calcPartyBossDpsAtLevel(50);
  const bossLv60 = calcPartyBossDpsAtLevel(MAX_LEVEL);

  // [G3-1] 4직업 풀조합(+9% 공격력 · 피해-8% · 공속+6% · 광역+10% · 치명+10%p) 파티 보스전 실측
  const fullSynergy = calcPartySynergy(PARTY_SYNERGY_CLASS_IDS);
  const bossLv25Syn = calcPartyBossDpsAtLevel(25, fullSynergy);
  const bossLv60Syn = calcPartyBossDpsAtLevel(MAX_LEVEL, fullSynergy);

  const boss4pTtkSec = bossMonster
    ? Number((bossMonster.hp / Math.max(1, bossLv25.sumDps)).toFixed(2))
    : 0;
  const endgameBoss4pTtkLv50Sec = bossMonster
    ? Number((bossMonster.hp / Math.max(1, bossLv50.sumDps)).toFixed(2))
    : 0;
  const endgameBoss4pTtkLv60Sec = bossMonster
    ? Number((bossMonster.hp / Math.max(1, bossLv60.sumDps)).toFixed(2))
    : 0;

  const avg = (arr) =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

  const avgFieldCycleSecPerKill =
    lv25FieldCycles.length > 0 ? avg(lv25FieldCycles) : 12;
  const avgEndgameCycleSecPerKill =
    endgameFieldCycles.length > 0 ? avg(endgameFieldCycles) : 9.5;

  const legendarySupply = calcLegendariesPerHour({
    bossMonster,
    dropTables,
    itemsById,
    mapsList: docs.maps?.maps || [],
    avgFieldCycleSecPerKill,
    bossTtkSec: boss4pTtkSec,
    cooldownSeconds: LEGENDARY_COOLDOWN_SECONDS
  });

  // 엔드 구간(Lv.41~60) 순수 drops.json 전설 테이블 기준 시간당 공급량 및 1인당 누적 기대 획득량
  const endgameLegendarySupply = calcLegendariesPerHour({
    bossMonster,
    dropTables,
    itemsById,
    mapsList: docs.maps?.maps || [],
    avgFieldCycleSecPerKill: avgEndgameCycleSecPerKill,
    bossTtkSec: endgameBoss4pTtkLv60Sec,
    cooldownSeconds: LEGENDARY_COOLDOWN_SECONDS,
    bossFallbackChance: 0
  });

  for (const r of classReports) {
    const endgameHours = r.hoursLv41To50 + r.hoursLv51To60;
    const personalExpected =
      endgameHours *
      endgameLegendarySupply.legendariesPerHour *
      ENDGAME_PARTY_SHARE_FACTOR *
      ENDGAME_BOSS_PARTICIPATION_RATE;
    r.expectedEndgameLegendaries = Number(personalExpected.toFixed(2));
    const clsBossDps60 = bossLv60.perClass[r.classId] || 1;
    r.bossSoloTtkLv60Sec = bossMonster
      ? Number((bossMonster.hp / Math.max(1, clsBossDps60)).toFixed(2))
      : 0;
  }

  // [G3-1] 파티 시너지 보스전 실측치 및 탱커 기여도 하한 시나리오(표준 교전 / 저기여 탱커 / 잠수 탱커)
  const synergyBoss4pTtkLv25Sec = bossMonster
    ? Number((bossMonster.hp / Math.max(1, bossLv25Syn.sumDps)).toFixed(2))
    : 0;
  const synergyBoss4pTtkLv60Sec = bossMonster
    ? Number((bossMonster.hp / Math.max(1, bossLv60Syn.sumDps)).toFixed(2))
    : 0;
  const synergyDpsGainRatioLv60 = Number(
    (bossLv60Syn.sumDps / Math.max(1, bossLv60.sumDps)).toFixed(4)
  );

  const knightCls = classesById.knight;
  const knightStunCdSec = Math.max(2.5, Number(knightCls?.primarySkill?.cooldown) || 6);
  const fightSec = Math.max(1, synergyBoss4pTtkLv60Sec);
  const buildContributionRecords = ({ knightDealtScale = 1, knightTakenShare = 0.85, knightIdle = false }) =>
    CLASS_ORDER.map((classId) => {
      const dealtBase = (bossLv60Syn.perClass[classId] || 0) * fightSec;
      if (classId === 'knight') {
        if (knightIdle) {
          return { actorId: classId, classId, damageDealt: 0, damageTaken: 0, aggro: 0, meleeHits: 0 };
        }
        const dealt = dealtBase * knightDealtScale;
        const stunCount = Math.floor(fightSec / knightStunCdSec);
        return {
          actorId: classId,
          classId,
          damageDealt: dealt,
          damageTaken: 1000 * knightTakenShare,
          aggro: knightDealtScale >= 1 ? stunCount * (dealt * 0.85 + 85) : 0,
          meleeHits: knightDealtScale >= 1 ? stunCount : 0
        };
      }
      return {
        actorId: classId,
        classId,
        damageDealt: dealtBase,
        damageTaken: (1000 * (1 - knightTakenShare)) / 3,
        aggro: 0,
        meleeHits: classId === 'dark' ? 6 : 0
      };
    });

  const standardContribution = calcPartyContributionShares(buildContributionRecords({}));
  const lowEngagementContribution = calcPartyContributionShares(
    buildContributionRecords({ knightDealtScale: 0.04, knightTakenShare: 0.1 })
  );
  const idleContribution = calcPartyContributionShares(
    buildContributionRecords({ knightIdle: true })
  );

  // [G3-2] 솔로(1인 100%) 대비 2인(130%) / 3인(155%) / 4인 이종 풀파티(180% + 풀시너지) 협동 사냥 효율 실측
  // - 기준 레벨: Lv.55 엔드 성장 구간 대표 사냥터(endgameRefMob) 및 필드 보스(bossMonster)
  const coopEvalLevel = 55;
  const coopRefMob =
    fieldMonsters.filter((m) => m.level <= coopEvalLevel + 3).slice(-1)[0] ||
    endgameRefMob ||
    fieldMonsters[fieldMonsters.length - 1];

  const evalMemberAtCoop = (classId, synergy) => {
    const cls = classesById[classId];
    const { loadout } = selectLoadoutForLevel(cls, coopEvalLevel, itemsById, equipItems, docs.talents);
    const stats = computeCharacterCombatStats(cls, coopEvalLevel, loadout, docs.talents, synergy);
    const aoeBoost =
      synergy?.active && synergy.aoeDamageMult > 1 && cls?.primarySkill?.aoeRadius
        ? 1 + (synergy.aoeDamageMult - 1) * 0.45
        : 1.0;
    const fieldDps = estimateExpectedPlayerDps(cls, stats, coopRefMob?.def || 120, true) * aoeBoost;
    const bossDps =
      estimateExpectedPlayerDps(cls, stats, bossMonster?.def || 160, false) * BOSS_UPTIME_FACTOR;
    const rawMobHit = calcMeleeDamage({
      atk: coopRefMob?.atk || 180,
      targetDef: stats.def,
      variance: 1.0
    });
    const effMobHit = synergy?.active ? applyPartySynergyDamageTaken(rawMobHit, synergy) : rawMobHit;
    return { classId, cls, stats, fieldDps, bossDps, effMobHit };
  };

  // 솔로 기준선: 4클래스 단독 사냥 평균 (100% 배율, 시너지 없음)
  const soloEvaluations = CLASS_ORDER.map((cid) => {
    const m = evalMemberAtCoop(cid, null);
    const fieldTtkSec = (coopRefMob?.hp || 3000) / Math.max(1, m.fieldDps);
    const cycleSec = (fieldTtkSec + m.stats.roamOverheadSec) * TOWN_RETURN_MULT;
    const killsPerHour = 3600 / Math.max(0.5, cycleSec);
    const expPerHour = killsPerHour * (coopRefMob?.exp || 1000);
    const bossTtkSec = bossMonster ? bossMonster.hp / Math.max(1, m.bossDps) : 0;
    const mobSwingsPerKill = fieldTtkSec / Math.max(0.5, Number(coopRefMob?.attackInterval) || 1.4);
    const dmgTakenPerMin = (mobSwingsPerKill * m.effMobHit) * (60 / Math.max(0.5, cycleSec));
    return { classId: cid, fieldDps: m.fieldDps, fieldTtkSec, cycleSec, killsPerHour, expPerHour, bossTtkSec, dmgTakenPerMin };
  });

  const soloAvgExpPerHour = avg(soloEvaluations.map((e) => e.expPerHour));
  const soloAvgFieldTtkSec = avg(soloEvaluations.map((e) => e.fieldTtkSec));
  const soloAvgBossTtkSec = avg(soloEvaluations.map((e) => e.bossTtkSec));
  const soloAvgDmgTakenPerMin = avg(soloEvaluations.map((e) => e.dmgTakenPerMin));

  const partyCompositions = [
    { partySize: 1, label: '1인 솔로 (4직업 평균)', classes: null },
    { partySize: 2, label: '2인 이종 파티 (기사+요정)', classes: ['knight', 'elf'] },
    { partySize: 3, label: '3인 이종 파티 (기사+요정+법사)', classes: ['knight', 'elf', 'wizard'] },
    { partySize: 4, label: '4인 이종 풀파티 (4직업 풀조합)', classes: ['knight', 'elf', 'wizard', 'dark'] }
  ];

  const partyCoopComparison = partyCompositions.map((comp) => {
    if (comp.partySize === 1) {
      return {
        partySize: 1,
        label: comp.label,
        classes: [...CLASS_ORDER],
        bonusPct: PARTY_EXP_BONUS_PCT_BY_ACTIVE_COUNT[1],
        expMultiplier: getPartyExpMultiplier(1),
        atkSynergyPct: 0,
        fieldTtkSec: Number(soloAvgFieldTtkSec.toFixed(2)),
        bossTtkSec: Number(soloAvgBossTtkSec.toFixed(2)),
        killsPerHour: Number(avg(soloEvaluations.map((e) => e.killsPerHour)).toFixed(1)),
        teamExpPerHour: Math.round(soloAvgExpPerHour),
        perMemberExpPerHour: Math.round(soloAvgExpPerHour),
        expPerHourGainRatio: 1.0,
        perMemberDmgTakenPerMin: Number(soloAvgDmgTakenPerMin.toFixed(1)),
        survivalDamageReductionPct: 0
      };
    }

    const n = comp.partySize;
    const syn = calcPartySynergy(comp.classes);
    const members = comp.classes.map((cid) => evalMemberAtCoop(cid, syn));
    // 다인 협공 시 타겟 전환 분산 계수(0.92) 및 다인 풀링·인구 비례 리스폰 가속에 따른 탐색 시간 단축 반영
    const focusFactor = 1 - 0.03 * (n - 1);
    const teamFieldDps = members.reduce((a, m) => a + m.fieldDps, 0) * focusFactor;
    const teamBossDps = members.reduce((a, m) => a + m.bossDps, 0);
    const avgRoam = avg(members.map((m) => m.stats.roamOverheadSec)) / (1 + 0.22 * (n - 1));
    const fieldTtkSec = (coopRefMob?.hp || 3000) / Math.max(1, teamFieldDps);
    const bossTtkSec = bossMonster ? bossMonster.hp / Math.max(1, teamBossDps) : 0;
    const cycleSec = (fieldTtkSec + avgRoam) * TOWN_RETURN_MULT;
    const killsPerHour = 3600 / Math.max(0.5, cycleSec);

    // 실제 공용 정산 수식(calcPartyExpSettlement)으로 1킬당 파티 총 경험치 및 인원별 분배량 검증
    const settlement = calcPartyExpSettlement({
      baseExp: coopRefMob?.exp || 1000,
      partyMembers: comp.classes.map((cid, idx) => ({
        character_id: `sim_m${idx + 1}_${cid}`,
        name: cid,
        class_id: cid,
        level: coopEvalLevel,
        exp: 0
      })),
      contributions: members.map((m, idx) => ({
        actorId: `sim_m${idx + 1}_${m.classId}`,
        classId: m.classId,
        damageDealt: m.fieldDps * fieldTtkSec,
        damageTaken: m.classId === 'knight' ? 750 : 250 / Math.max(1, n - 1),
        aggro: m.classId === 'knight' ? 220 : 0,
        meleeHits: m.classId === 'knight' || m.classId === 'dark' ? 3 : 0
      }))
    });

    const teamExpPerKill = settlement.ok
      ? settlement.total_distributed_exp
      : Math.floor(((coopRefMob?.exp || 1000) * getPartyExpBonusPct(n)) / 100);
    const teamExpPerHour = killsPerHour * teamExpPerKill;
    const perMemberExpPerHour = teamExpPerHour / n;
    const expGainRatio = perMemberExpPerHour / Math.max(1, soloAvgExpPerHour);

    // 전열 기사 어그로 집중 + 피해 -8% 시너지 + 교전 시간(fieldTtkSec) 단축으로 인당 분당 피격량 대폭 감소
    const mobSwingsPerKill = fieldTtkSec / Math.max(0.5, Number(coopRefMob?.attackInterval) || 1.4);
    const tankMitigatedHit = members[0].effMobHit;
    const teamDmgPerKill = mobSwingsPerKill * tankMitigatedHit;
    const perMemberDmgTakenPerMin = (teamDmgPerKill / n) * (60 / Math.max(0.5, cycleSec));
    const survivalReductionPct =
      soloAvgDmgTakenPerMin > 0
        ? ((soloAvgDmgTakenPerMin - perMemberDmgTakenPerMin) / soloAvgDmgTakenPerMin) * 100
        : 0;

    return {
      partySize: n,
      label: comp.label,
      classes: [...comp.classes],
      bonusPct: getPartyExpBonusPct(n),
      expMultiplier: getPartyExpMultiplier(n),
      atkSynergyPct: Math.round(syn.atkBonus * 100),
      fieldTtkSec: Number(fieldTtkSec.toFixed(2)),
      bossTtkSec: Number(bossTtkSec.toFixed(2)),
      killsPerHour: Number(killsPerHour.toFixed(1)),
      teamExpPerHour: Math.round(teamExpPerHour),
      perMemberExpPerHour: Math.round(perMemberExpPerHour),
      expPerHourGainRatio: Number(expGainRatio.toFixed(4)),
      tankExpSharePerKill:
        settlement.distributions?.find((d) => d.class_id === 'knight')?.exp_share ?? 0,
      perMemberDmgTakenPerMin: Number(perMemberDmgTakenPerMin.toFixed(1)),
      survivalDamageReductionPct: Number(survivalReductionPct.toFixed(1))
    };
  });

  const coopBySize = Object.fromEntries(partyCoopComparison.map((row) => [row.partySize, row]));

  const metrics = {
    avgHoursToLv20: Number(avg(classReports.map((r) => r.hoursToLv20)).toFixed(2)),
    avgHoursToLv40: Number(avg(classReports.map((r) => r.hoursToLv40)).toFixed(2)),
    avgHoursLv41To50: Number(avg(classReports.map((r) => r.hoursLv41To50)).toFixed(2)),
    avgHoursLv51To60: Number(avg(classReports.map((r) => r.hoursLv51To60)).toFixed(2)),
    avgHoursToLv50: Number(avg(classReports.map((r) => r.hoursToLv50)).toFixed(2)),
    avgHoursToLv60: Number(avg(classReports.map((r) => r.hoursToLv60)).toFixed(2)),
    classPacingSpreadRatioLv60: Number(
      calcSpreadRatio(classReports.map((r) => r.hoursToLv60)).toFixed(4)
    ),
    avgFieldTtkLv41To50Sec: Number(
      avg(classReports.map((r) => r.avgFieldTtkLv41To50Sec)).toFixed(2)
    ),
    avgFieldTtkLv51To60Sec: Number(
      avg(classReports.map((r) => r.avgFieldTtkLv51To60Sec)).toFixed(2)
    ),
    boss4pTtkSec,
    endgameBoss4pTtkLv50Sec,
    endgameBoss4pTtkLv60Sec,
    endgameFieldTtkSpreadRatio: Number(
      calcSpreadRatio(classReports.map((r) => r.avgFieldTtkLv51To60Sec)).toFixed(4)
    ),
    endgameDpsSpreadRatioLv50: Number(
      calcSpreadRatio(classReports.map((r) => r.effectiveFieldDpsLv50)).toFixed(4)
    ),
    endgameDpsSpreadRatioLv60: Number(
      calcSpreadRatio(classReports.map((r) => r.effectiveFieldDpsLv60)).toFixed(4)
    ),
    avgCroniaSinkRatio: Number(
      avg(classReports.map((r) => r.croniaSinkRatioLv25)).toFixed(4)
    ),
    avgCroniaBurnRateLv60: Number(
      avg(classReports.map((r) => r.croniaBurnRateLv60)).toFixed(4)
    ),
    endgameLegendariesPerHour: endgameLegendarySupply.legendariesPerHour,
    expectedEndgameLegendariesPerPlayer: Number(
      avg(classReports.map((r) => r.expectedEndgameLegendaries)).toFixed(2)
    ),
    partySynergyDpsGainRatioLv60: synergyDpsGainRatioLv60,
    partySynergyBoss4pTtkLv25Sec: synergyBoss4pTtkLv25Sec,
    partySynergyBoss4pTtkLv60Sec: synergyBoss4pTtkLv60Sec,
    tankContributionShareLv60: Number((standardContribution.shares.knight || 0).toFixed(4)),
    tankLowEngagementShare: Number((lowEngagementContribution.shares.knight || 0).toFixed(4)),
    idleTankContributionShare: Number((idleContribution.shares.knight || 0).toFixed(4)),
    party2pExpPerHourGainRatio: coopBySize[2]?.expPerHourGainRatio || 0,
    party3pExpPerHourGainRatio: coopBySize[3]?.expPerHourGainRatio || 0,
    party4pExpPerHourGainRatio: coopBySize[4]?.expPerHourGainRatio || 0
  };

  const { allPassed, checks } = evaluateBalanceBands(metrics, targetBands);
  const enhanceComparison = buildEnhanceCatalystComparisonReport();

  return {
    seed,
    allPassed,
    metrics,
    checks,
    classReports,
    legendarySupply,
    endgameLegendarySupply: {
      ...endgameLegendarySupply,
      expectedPerPlayerLv41To60: metrics.expectedEndgameLegendariesPerPlayer
    },
    enhanceComparison,
    partySynergy: {
      fullComboSignature: fullSynergy.signature,
      atkBonus: fullSynergy.atkBonus,
      perClassBossDpsLv60: bossLv60Syn.perClass,
      boss4pTtkLv25Sec: synergyBoss4pTtkLv25Sec,
      boss4pTtkLv60Sec: synergyBoss4pTtkLv60Sec,
      dpsGainRatioLv60: synergyDpsGainRatioLv60,
      tankContribution: {
        floorShare: standardContribution.floorShare,
        standard: standardContribution.shares,
        lowEngagement: lowEngagementContribution.shares,
        lowEngagementFloorApplied: lowEngagementContribution.floorAppliedIds,
        idle: idleContribution.shares,
        idleFloorApplied: idleContribution.floorAppliedIds
      }
    },
    partyCoopComparison: {
      evalLevel: coopEvalLevel,
      targetMonsterId: coopRefMob?.id || null,
      targetMonsterName: coopRefMob?.name || null,
      targetMonsterExp: coopRefMob?.exp || 0,
      rows: partyCoopComparison
    },
    bossSummary: bossMonster
      ? {
          id: bossMonster.id,
          name: bossMonster.name,
          hp: bossMonster.hp,
          def: bossMonster.def,
          partyDps: Number(bossLv25.sumDps.toFixed(2)),
          boss4pTtkSec,
          endgamePartyDpsLv50: Number(bossLv50.sumDps.toFixed(2)),
          endgameBoss4pTtkLv50Sec,
          endgamePartyDpsLv60: Number(bossLv60.sumDps.toFixed(2)),
          endgameBoss4pTtkLv60Sec,
          perClassBossDpsLv50: bossLv50.perClass,
          perClassBossDpsLv60: bossLv60.perClass
        }
      : null
  };
}

export function formatReport(result, checkMode) {
  const lines = [];
  lines.push(
    `=== 발트라 연대기 Lv.${MAX_LEVEL} 밸런스 시뮬레이션 리포트 (seed=${result.seed}, mode=${checkMode ? 'CHECK' : 'BASELINE'}) ===`
  );
  lines.push('[직업별 Lv.1~60 성장·TTK·경제·전설 지표]');
  for (const r of result.classReports) {
    lines.push(
      `  - ${r.className}(${r.classId.padEnd(6, ' ')}) [${r.endgameWeaponId}+${r.endgameWeaponEnchant}/방어구+${r.endgameArmorEnchant}]: ` +
        `Lv.20=${r.hoursToLv20.toFixed(2)}h | Lv.40=${r.hoursToLv40.toFixed(2)}h | Lv.50=${r.hoursToLv50.toFixed(2)}h(+${r.hoursLv41To50.toFixed(2)}h) | Lv.${MAX_LEVEL}=${r.hoursToLv60.toFixed(2)}h(+${r.hoursLv51To60.toFixed(2)}h) | ` +
        `TTK(41~50/51~60)=${r.avgFieldTtkLv41To50Sec.toFixed(2)}s/${r.avgFieldTtkLv51To60Sec.toFixed(2)}s | ` +
        `소각률(Lv.25/Lv.60)=${(r.croniaSinkRatioLv25 * 100).toFixed(1)}%/${(r.croniaBurnRateLv60 * 100).toFixed(1)}% | 엔드 전설기대=${r.expectedEndgameLegendaries.toFixed(1)}개`
    );
  }

  if (result.bossSummary) {
    lines.push(
      `[4인 파티 보스전] 대상=${result.bossSummary.name}(${result.bossSummary.id}, HP=${result.bossSummary.hp}, DEF=${result.bossSummary.def}) | ` +
        `Lv.25 TTK=${result.bossSummary.boss4pTtkSec.toFixed(2)}s (DPS=${result.bossSummary.partyDps}) | ` +
        `Lv.50 TTK=${result.bossSummary.endgameBoss4pTtkLv50Sec.toFixed(2)}s | ` +
        `Lv.${MAX_LEVEL} TTK=${result.bossSummary.endgameBoss4pTtkLv60Sec.toFixed(2)}s (DPS=${result.bossSummary.endgamePartyDpsLv60})`
    );
  }

  lines.push('[Lv.60 4대 핵심 밴드 및 클래스 편차 판정]');
  for (const [key, info] of Object.entries(result.checks)) {
    const isRatioPct = key === 'avgCroniaSinkRatio' || key === 'avgCroniaBurnRateLv60';
    const isSpread = key.includes('SpreadRatio');
    const valText = isRatioPct
      ? `${info.value.toFixed(4)} (${(info.value * 100).toFixed(2)}%)`
      : isSpread
        ? `${info.value.toFixed(4)}x`
        : `${info.value.toFixed(2)}`;
    const bandText = `[${info.min} ~ ${info.max}]`;
    lines.push(`  * ${key.padEnd(36, ' ')}: ${valText.padEnd(18, ' ')} 목표=${bandText.padEnd(16, ' ')} -> ${info.status}`);
  }

  if (result.legendarySupply) {
    lines.push(
      `[H1-Metric] lv25LegendariesPerHour=${result.legendarySupply.legendariesPerHour.toFixed(2)} | ` +
        `endgameTableLegendariesPerHour=${result.endgameLegendarySupply.legendariesPerHour.toFixed(2)} (pTable=${(result.endgameLegendarySupply.pFromTable * 100).toFixed(2)}%, expectedPerPlayerLv41To60=${result.endgameLegendarySupply.expectedPerPlayerLv41To60.toFixed(2)}개)`
    );
  }

  if (result.partySynergy) {
    const ps = result.partySynergy;
    const tc = ps.tankContribution;
    lines.push(
      `[G3-1 파티 시너지] 4직업 풀조합 ATK +${Math.round(ps.atkBonus * 100)}% | 보스 4인 TTK Lv.25=${ps.boss4pTtkLv25Sec.toFixed(2)}s, Lv.${MAX_LEVEL}=${ps.boss4pTtkLv60Sec.toFixed(2)}s | Lv.${MAX_LEVEL} 파티 DPS 이득 x${ps.dpsGainRatioLv60.toFixed(3)}`
    );
    lines.push(
      `[G3-1 탱커 기여도] 하한=${(tc.floorShare * 100).toFixed(0)}% | 표준 교전=${((tc.standard.knight || 0) * 100).toFixed(1)}% | 저기여 탱커=${((tc.lowEngagement.knight || 0) * 100).toFixed(1)}%(하한적용=${tc.lowEngagementFloorApplied.length}명) | 잠수 탱커=${((tc.idle.knight || 0) * 100).toFixed(1)}%(하한적용=${tc.idleFloorApplied.length}명)`
    );
  }

  if (result.partyCoopComparison?.rows) {
    const pc = result.partyCoopComparison;
    lines.push(
      `[G3-2 파티 인원별 경험치 배율(100/130/155/180%) 및 협동 효율 비교 — Lv.${pc.evalLevel} 대상: ${pc.targetMonsterName}(${pc.targetMonsterId}, 기본 EXP=${pc.targetMonsterExp})]`
    );
    for (const row of pc.rows) {
      lines.push(
        `  - ${row.label.padEnd(28, ' ')} | 총배율=${String(row.bonusPct).padStart(3, ' ')}%(ATK+${row.atkSynergyPct}%) | ` +
          `일반몹TTK=${row.fieldTtkSec.toFixed(2)}s | 보스TTK=${row.bossTtkSec.toFixed(2)}s | ` +
          `인당EXP/h=${row.perMemberExpPerHour.toLocaleString()} (솔로대비 x${row.expPerHourGainRatio.toFixed(2)}) | ` +
          `인당피격/분=${row.perMemberDmgTakenPerMin.toFixed(1)} (-${row.survivalDamageReductionPct.toFixed(1)}%)`
      );
    }
  }

  return lines.join('\n');
}

export function runSimBalanceCli(argv = process.argv.slice(2), io = {}) {
  const args = Array.isArray(argv) ? argv : [];
  const checkMode = args.includes('--check');
  const jsonMode = args.includes('--json');
  const dirIdx = args.indexOf('--dir');
  const dataDir =
    dirIdx !== -1 && args[dirIdx + 1]
      ? path.resolve(args[dirIdx + 1])
      : DEFAULT_DATA_DIR;
  const seedIdx = args.indexOf('--seed');
  const seed =
    seedIdx !== -1 && args[seedIdx + 1]
      ? Number(args[seedIdx + 1])
      : DEFAULT_SEED;

  const logFn = typeof io.log === 'function' ? io.log : console.log;
  const result = runBalanceSimulation({ seed, dataDir });

  if (jsonMode) {
    logFn(JSON.stringify(result));
  } else {
    logFn(formatReport(result, checkMode));
  }

  if (checkMode && !result.allPassed) {
    if (!jsonMode) {
      logFn('SIM_CHECK_FAILED: One or more metrics are outside TARGET_BANDS.');
    }
    return { exitCode: 1, result };
  }
  return { exitCode: 0, result };
}

if (path.resolve(process.argv[1] || '') === SELF_PATH) {
  const { exitCode } = runSimBalanceCli(process.argv.slice(2));
  process.exit(exitCode);
}
