#!/usr/bin/env node
/* ==========================================================================
   sim-balance.mjs - 발트라 연대기 결정론적 성장·보스·경제 밸런스 시뮬레이터 CLI
   - 외부 의존성 0건 (순수 Node.js + Mulberry32 고정 시드 PRNG + src/core/rules.js)
   - 4직업 Lv.1~40 사냥 시간, Lv.25 크로니아 소각률, 4인 파티 보스 TTK 실측
   - 기본 모드: 기준선 리포트 출력 후 exit 0 / --check 모드: 목표 밴드 이탈 시 exit 1
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_LEVEL,
  MAX_ENHANCE_LEVEL,
  LEGENDARY_COOLDOWN_SECONDS,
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

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), '..');
const DEFAULT_DATA_DIR = path.join(REPO_ROOT, 'data');

export const DEFAULT_SEED = 20260301;

export const TARGET_BANDS = Object.freeze({
  avgHoursToLv20: { min: 12.0, max: 18.0 },
  avgHoursToLv40: { min: 45.0, max: 95.0 },
  boss4pTtkSec: { min: 45.0, max: 120.0 },
  avgCroniaSinkRatio: { min: 0.45, max: 0.85 }
});

const EQUIP_SLOTS = Object.freeze(['weapon', 'helm', 'armor', 'sub']);
const CLASS_ORDER = Object.freeze(['knight', 'elf', 'wizard', 'dark']);
const ROAM_OVERHEAD_SEC = 3.4;
const TOWN_RETURN_MULT = 1.08;
const HASTE_ATK_SPEED_MULT = 1.22;
const BOSS_UPTIME_FACTOR = 0.82;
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
  return {
    items: readJson('items.json'),
    classes: readJson('classes.json'),
    drops: readJson('drops.json'),
    monsters: readJson('monsters.json'),
    maps: readJson('maps.json')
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

function getTierPolicy(level) {
  if (level >= 32) {
    return { tier: 4, grades: ['common', 'rare', 'unique'], weaponEnchant: 7, armorEnchant: 5 };
  }
  if (level >= 24) {
    return { tier: 3, grades: ['common', 'rare', 'unique'], weaponEnchant: 6, armorEnchant: 4 };
  }
  if (level >= 16) {
    return { tier: 2, grades: ['common', 'rare'], weaponEnchant: 4, armorEnchant: 3 };
  }
  if (level >= 8) {
    return { tier: 1, grades: ['common', 'rare'], weaponEnchant: 2, armorEnchant: 2 };
  }
  return { tier: 0, grades: ['common'], weaponEnchant: 0, armorEnchant: 0 };
}

function selectLoadoutForLevel(cls, level, itemsById, equipItems) {
  const policy = getTierPolicy(level);
  const loadout = {};

  if (policy.tier === 0) {
    for (const itemId of cls.starterEquip || []) {
      const tpl = itemsById[itemId];
      if (tpl && EQUIP_SLOTS.includes(tpl.slot)) {
        loadout[tpl.slot] = { tpl, enchant: 0 };
      }
    }
    return { tier: policy.tier, loadout };
  }

  for (const slot of EQUIP_SLOTS) {
    const candidates = equipItems.filter((it) => {
      if (it.slot !== slot) return false;
      if (!policy.grades.includes(it.grade)) return false;
      if (Array.isArray(it.classes) && it.classes.length > 0 && !it.classes.includes(cls.id)) {
        return false;
      }
      return true;
    });

    candidates.sort((a, b) => scoreEquipItem(b) - scoreEquipItem(a));
    const chosen = candidates[0] || null;
    if (chosen) {
      const targetEnchant =
        slot === 'weapon' ? policy.weaponEnchant : policy.armorEnchant;
      loadout[slot] = {
        tpl: chosen,
        enchant: Math.min(chosen.maxEnhance || MAX_ENHANCE_LEVEL, targetEnchant)
      };
    }
  }

  return { tier: policy.tier, loadout };
}

function computeCharacterCombatStats(cls, level, loadout) {
  const baseStats = calcClassBaseStatsAtLevel(cls, level);
  let { maxHp, maxMp, atk, def } = baseStats;
  let crit = Number(cls.critChance) || 0;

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

  const speedProfile = resolveAttackSpeedProfile({
    classId: cls.id,
    classBaseInterval: cls.attackInterval,
    classAttackRange: cls.attackRange,
    classAttackType: cls.attackType,
    weapon: loadout.weapon?.tpl || null,
    hasteActive: true,
    hasteMult: HASTE_ATK_SPEED_MULT
  });

  return {
    maxHp,
    maxMp,
    atk,
    def,
    crit: Math.min(0.78, crit),
    hitRate: Number(cls.hitRate) || 0.9,
    doubleHitChance: Number(cls.doubleHitChance) || 0,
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

function chooseBestFieldMonster(cls, level, stats, fieldMonsters) {
  const eligible = fieldMonsters.filter((m) => m.level <= level + 3);
  const pool = eligible.length > 0 ? eligible : [fieldMonsters[0]];

  let bestMob = pool[0];
  let bestRate = -1;

  for (const mob of pool) {
    const dps = estimateExpectedPlayerDps(cls, stats, mob.def, true);
    const estKillSec = mob.hp / Math.max(1, dps);
    const rate = mob.exp / (estKillSec + ROAM_OVERHEAD_SEC);
    if (rate > bestRate) {
      bestRate = rate;
      bestMob = mob;
    }
  }

  return bestMob;
}

function simulateUpgradeSink(prevLoadout, nextLoadout, itemsById, rng) {
  const weaponScrollPrice = Number(itemsById.weapon_scroll?.price) || 1500;
  const armorScrollPrice = Number(itemsById.armor_scroll?.price) || 1200;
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

    let sumTrials = 0;
    for (let trial = 0; trial < ENCHANT_TRIALS; trial += 1) {
      let curLv = startEnchant;
      let cost = 0;
      let guard = 0;
      while (curLv < targetEnchant && guard < 400) {
        guard += 1;
        const fee = calcEnchantFee(
          { grade: nextEntry.tpl.grade, enchant: curLv },
          false
        );
        cost += scrollPrice + fee;
        const res = rollEnchantStep(
          equipCategory,
          curLv,
          false,
          rng,
          nextEntry.tpl.maxEnhance || MAX_ENHANCE_LEVEL
        );
        if (res.success) {
          curLv = res.nextEnchant;
        } else if (res.destroyed) {
          curLv = 0;
          const replaceCost =
            nextEntry.tpl.shopCategory === 'equipment'
              ? Number(nextEntry.tpl.price) || 0
              : Number(nextEntry.tpl.sellPrice) || 1800;
          cost += replaceCost;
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
  // 마력 탄환(mana_bolt) 평타 치환 + 보존 MP(20%) 이하 시 MP 0 단일 평타 폴백 혼합 배율
  const boltUptime = manaBoltSk
    ? primaryUnlocked
      ? 0.1
      : manaDrainUnlocked
        ? 0.76
        : 0.6
    : 0;
  const effBasicSwingMult =
    (stats.swingPowerMult ?? 1.0) *
    (1 + Math.max(0, (Number(manaBoltSk?.damageMult) || 1.0) - 1.0) * boltUptime);

  const isRangedPlayer = stats.attackRange >= 4.0;
  const isMeleeMob = (Number(mob.attackRange) || 1.5) < 2.5;
  const secSustain = estimateSecondarySkillSustainProfile(cls, level, { isMeleeMob });
  const mobApproachSec =
    isRangedPlayer && isMeleeMob
      ? Math.max(0, (stats.attackRange - (Number(mob.attackRange) || 1.4)) / Math.max(1.0, Number(mob.speed) || 2.0))
      : 0;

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
        const aoeFactor = sk.aoeRadius ? 1.15 : 1.0;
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
    const cycleSec = (killTimeSec + ROAM_OVERHEAD_SEC) * TOWN_RETURN_MULT;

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
      if (tpl.grade === 'common' || tpl.grade === 'rare') {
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
      ? huntingMaps.reduce((acc, m) => acc + Number(m.killsForBoss || 18), 0) / huntingMaps.length
      : 18;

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

export function runBalanceSimulation(options = {}) {
  const seed = options.seed ?? DEFAULT_SEED;
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : DEFAULT_DATA_DIR;
  const docs = options.docs || loadContentDocs(dataDir);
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

  const redPotion = itemsById.red_potion || { price: 40, heal: 60 };
  const concPotion = itemsById.conc_potion || { price: 130, heal: 155 };
  const hastePotion = itemsById.haste_potion || { price: 240, duration: 300 };
  const returnScroll = itemsById.return_scroll || { price: 100 };
  const teleportScroll = itemsById.teleport_scroll || { price: 70 };

  const classReports = [];
  const lv25FieldCycles = [];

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

    const advanceOneLevel = (lv, streamRng) => {
      const { tier, loadout } = selectLoadoutForLevel(cls, lv, itemsById, equipItems);
      if (tier !== currentTier) {
        if (currentTier >= 0) {
          totalSpent += simulateUpgradeSink(currentLoadout, loadout, itemsById, streamRng);
        }
        currentTier = tier;
        currentLoadout = loadout;
      }

      const stats = computeCharacterCombatStats(cls, lv, currentLoadout);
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

      const expNeeded = calcExpNeeded(lv);
      const killsNeeded = Math.ceil(expNeeded / Math.max(1, targetMob.exp));
      const cycleSecPerKill = (sample.avgKillTimeSec + ROAM_OVERHEAD_SEC) * TOWN_RETURN_MULT;
      if (lv === 25) {
        lv25FieldCycles.push(cycleSecPerKill);
      }
      const levelSec = killsNeeded * cycleSecPerKill;

      const potion = lv <= 14 ? redPotion : concPotion;
      const potionCostPerKill =
        (sample.avgNetHpLoss / Math.max(1, Number(potion.heal) || 60)) *
        (Number(potion.price) || 40);
      const buffAndTravelCost =
        (levelSec / Math.max(60, Number(hastePotion.duration) || 300)) *
          (Number(hastePotion.price) || 240) +
        (levelSec / 360) * (Number(returnScroll.price) || 100) +
        (levelSec / 240) * (Number(teleportScroll.price) || 70);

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

    classReports.push({
      classId: cls.id,
      className: cls.name,
      hoursToLv20: Number(hoursToLv20.toFixed(2)),
      hoursToLv40: Number(hoursToLv40.toFixed(2)),
      hoursToLv50: Number(hoursToLv50.toFixed(2)),
      hoursToLv60: Number(hoursToLv60.toFixed(2)),
      croniaSinkRatioLv25: Number(sinkRatioAtLv25.toFixed(4)),
      totalEarnedLv40,
      totalSpentLv40,
      totalEarnedLv60: Math.round(totalEarned),
      totalSpentLv60: Math.round(totalSpent)
    });
  }

  // 4인 파티(Lv.25, 영웅 무기 +6 / 방어구 3부위 +4) 보스 TTK 계산
  let partyBossDps = 0;
  for (const classId of CLASS_ORDER) {
    const cls = classesById[classId];
    if (!cls || !bossMonster) continue;
    const { loadout } = selectLoadoutForLevel(cls, 25, itemsById, equipItems);
    const stats = computeCharacterCombatStats(cls, 25, loadout);
    const memberDps =
      estimateExpectedPlayerDps(cls, stats, bossMonster.def, false) *
      BOSS_UPTIME_FACTOR;
    partyBossDps += memberDps;
  }

  const boss4pTtkSec = bossMonster
    ? Number((bossMonster.hp / Math.max(1, partyBossDps)).toFixed(2))
    : 0;

  const avg = (arr) =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

  const metrics = {
    avgHoursToLv20: Number(avg(classReports.map((r) => r.hoursToLv20)).toFixed(2)),
    avgHoursToLv40: Number(avg(classReports.map((r) => r.hoursToLv40)).toFixed(2)),
    avgHoursToLv50: Number(avg(classReports.map((r) => r.hoursToLv50)).toFixed(2)),
    avgHoursToLv60: Number(avg(classReports.map((r) => r.hoursToLv60)).toFixed(2)),
    boss4pTtkSec,
    avgCroniaSinkRatio: Number(
      avg(classReports.map((r) => r.croniaSinkRatioLv25)).toFixed(4)
    )
  };

  const checks = {};
  let allPassed = true;
  for (const [key, band] of Object.entries(TARGET_BANDS)) {
    const val = metrics[key];
    const pass = val >= band.min && val <= band.max;
    checks[key] = {
      value: val,
      min: band.min,
      max: band.max,
      status: pass ? 'PASS' : 'OUT_OF_BAND'
    };
    if (!pass) allPassed = false;
  }

  const avgFieldCycleSecPerKill =
    lv25FieldCycles.length > 0 ? avg(lv25FieldCycles) : 12;

  const legendarySupply = calcLegendariesPerHour({
    bossMonster,
    dropTables,
    itemsById,
    mapsList: docs.maps?.maps || [],
    avgFieldCycleSecPerKill,
    bossTtkSec: boss4pTtkSec,
    cooldownSeconds: LEGENDARY_COOLDOWN_SECONDS
  });

  const enhanceComparison = buildEnhanceCatalystComparisonReport();

  return {
    seed,
    allPassed,
    metrics,
    checks,
    classReports,
    legendarySupply,
    enhanceComparison,
    bossSummary: bossMonster
      ? {
          id: bossMonster.id,
          name: bossMonster.name,
          hp: bossMonster.hp,
          def: bossMonster.def,
          partyDps: Number(partyBossDps.toFixed(2)),
          boss4pTtkSec
        }
      : null
  };
}

function formatReport(result, checkMode) {
  const lines = [];
  lines.push(
    `=== 발트라 연대기 밸런스 시뮬레이션 리포트 (seed=${result.seed}, mode=${checkMode ? 'CHECK' : 'BASELINE'}) ===`
  );
  lines.push('[직업별 성장·경제 지표]');
  for (const r of result.classReports) {
    lines.push(
      `  - ${r.className}(${r.classId.padEnd(6, ' ')}): Lv.20=${r.hoursToLv20.toFixed(2)}h | Lv.40=${r.hoursToLv40.toFixed(2)}h | Lv.50=${r.hoursToLv50.toFixed(2)}h | Lv.${MAX_LEVEL}=${r.hoursToLv60.toFixed(2)}h | Lv.25 크로니아 소각률=${(r.croniaSinkRatioLv25 * 100).toFixed(2)}%`
    );
  }

  if (result.bossSummary) {
    lines.push(
      `[4인 파티 보스전] 대상=${result.bossSummary.name}(${result.bossSummary.id}, HP=${result.bossSummary.hp}, DEF=${result.bossSummary.def}) | 합산 유효 DPS=${result.bossSummary.partyDps} -> TTK=${result.bossSummary.boss4pTtkSec.toFixed(2)}s`
    );
  }

  lines.push('[4대 핵심 지표 및 목표 밴드 판정]');
  for (const [key, info] of Object.entries(result.checks)) {
    const isRatio = key === 'avgCroniaSinkRatio';
    const valText = isRatio
      ? `${info.value.toFixed(4)} (${(info.value * 100).toFixed(2)}%)`
      : `${info.value.toFixed(2)}`;
    const bandText = `[${info.min} ~ ${info.max}]`;
    lines.push(`  * ${key.padEnd(20, ' ')}: ${valText.padEnd(18, ' ')} 목표=${bandText.padEnd(15, ' ')} -> ${info.status}`);
  }

  if (result.legendarySupply) {
    lines.push(
      `[H1-Metric] legendariesPerHour=${result.legendarySupply.legendariesPerHour.toFixed(2)} (cooldown=${result.legendarySupply.cooldownSeconds}s, killsForBoss=${result.legendarySupply.killsForBoss}, bossCycle=${result.legendarySupply.bossCycleSec}s, pLegend=${(result.legendarySupply.pEffective * 100).toFixed(2)}%)`
    );
  }

  return lines.join('\n');
}

function runCli() {
  const args = process.argv.slice(2);
  const checkMode = args.includes('--check');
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

  const result = runBalanceSimulation({ seed, dataDir });
  console.log(formatReport(result, checkMode));

  if (checkMode && !result.allPassed) {
    console.log('SIM_CHECK_FAILED: One or more metrics are outside TARGET_BANDS.');
    process.exit(1);
  }
  process.exit(0);
}

if (path.resolve(process.argv[1] || '') === SELF_PATH) {
  runCli();
}
