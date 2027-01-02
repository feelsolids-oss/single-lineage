#!/usr/bin/env node
/* ==========================================================================
   sim-progression-10slot.mjs - [Phase C46] 10-슬롯 실전 Lv.1 무일푼 -> Lv.60 진행 시뮬레이터 CLI
   - 실제 10-슬롯 장비 · 8x5 감정 접두 · 130인장 수집 도감 · 철루 제작 · 1·2단 가속 & 6단계 전술 형상 ·
     동행 · 500킬 보스 · 전투 중 HP 자연회복(0.2%/s) 규칙을 반영해 4클래스 무일푼 Lv.1->60 페이싱과
     2주 목표 밴드를 검증한다.
   ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_LEVEL,
  MAX_ENHANCE_LEVEL,
  WIZARD_BASIC_SPLASH_MULT,
  calcExpNeeded,
  calcClassBaseStatsAtLevel,
  calcCombatDamageWithAffinity,
  getEnchantBonus,
  rollEnchantStep,
  calcEnchantFee,
  rollDrops,
  rollCurrencyDrop,
  resolveAttackSpeedProfile,
  resolveEffectiveSafeEnhance,
  normalizeEnhanceRules,
  computeNightUndeadFrenzy
} from '../src/core/rules.js';
import {
  EQUIPMENT_SLOT_ORDER,
  createEmptyEquipmentMap,
  getCanonicalItemSlot
} from '../src/core/equipmentSlots.js';
import {
  AFFIX_DROP_CHANCE_BY_RARITY,
  AFFIX_BOSS_DROP_BONUS_CHANCE,
  EQUIP_AFFIX_IDS,
  aggregateEquippedAffixModifiers
} from '../src/core/equipAffixes.js';
import {
  IDENTIFY_SCROLL_SHOP_PRICE,
  shouldDropUnidentified
} from '../src/core/equipIdentify.js';
import {
  computeEquipCollectionModifiers,
  makeCollectionKey,
  isEquipmentTemplate,
  MAX_COLLECTION_SEALS
} from '../src/core/equipCollection.js';
import {
  computeEquippedSetModifiers,
  resolveItemSetId
} from '../src/core/equipSets.js';
import {
  CLASS_TO_STAGE2_HASTE_ITEM,
  HASTE_STAGE1_SPEC,
  HASTE_STAGE2_SPECS,
  TACTICAL_FORMS,
  BASE_APPEARANCE_AGGRO_FORM_ID
} from '../src/core/tacticalForms.js';
import {
  COMPANION_CONTRACT_TO_ID,
  DEFAULT_COMPANION_SPECS,
  DEFAULT_COMPANION_SUMMON_SEC
} from '../src/core/companions.js';
import { CANONICAL_SHOP_CATALOG_PRICES } from '../src/core/shopPurchase.js';
import { calcMpRegenPerSec } from '../src/core/autoPolicy.js';
import { calcEquipSellPrice } from '../src/core/equipAutoSell.js';

const SELF_PATH = path.resolve(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), '..');
const DATA_DIR = path.join(REPO_ROOT, 'data');

const itemsDoc = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'items.json'), 'utf8'));
const classesDoc = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'classes.json'), 'utf8'));
const monstersDoc = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'monsters.json'), 'utf8'));
const dropsDoc = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'drops.json'), 'utf8'));
const mapsDoc = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'maps.json'), 'utf8'));
const talentsDoc = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'talents.json'), 'utf8'));

export const TEN_SLOT_TARGET_BANDS = Object.freeze({
  avgHoursToLv60: { min: 170.0, max: 350.0 },
  classSpreadRatio: { min: 1.0, max: 1.38 },
  minSlotsFilled: { min: 10, max: 10 }
});

const ITEMS_BY_ID = Object.fromEntries(itemsDoc.items.map((it) => [it.id, it]));
const EQUIP_ITEMS = itemsDoc.items.filter((it) => isEquipmentTemplate(it));
const SHOP_EQUIP_ITEMS = EQUIP_ITEMS.filter((it) =>
  Object.prototype.hasOwnProperty.call(CANONICAL_SHOP_CATALOG_PRICES, it.id)
);
const ENHANCE_CFG = normalizeEnhanceRules(itemsDoc.enhanceRules);
const CLASSES_BY_ID = Object.fromEntries(classesDoc.classes.map((c) => [c.id, c]));
const MONSTERS_BY_ID = Object.fromEntries(monstersDoc.monsters.map((m) => [m.id, m]));
const DROP_TABLES = dropsDoc.tables || {};
const HUNTING_TARGETS = [];

for (const map of mapsDoc.maps.filter((m) => !m.safe && !m.warZone)) {
  for (const sp of map.spawns || []) {
    const mob = MONSTERS_BY_ID[sp.monsterId];
    if (!mob || mob.isBoss) continue;
    HUNTING_TARGETS.push({
      mapId: map.id,
      mob,
      clusterDensity: Math.min(3.2, 1 + (Number(sp.count || 3) / Math.max(3.5, Number(sp.area?.spread || 4.5))) * 0.65)
    });
  }
}
HUNTING_TARGETS.sort((a, b) => a.mob.level - b.mob.level);

function createRng(seed) {
  let state = (Number(seed) >>> 0) || 1;
  return function rand() {
    state = (state + 0x6d2b79f5) >>> 0;
    let r = Math.imul(state ^ (state >>> 15), 1 | state);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function slotOf(tpl) {
  return getCanonicalItemSlot(tpl?.id || '', tpl?.slot || '');
}

function dmgOf(args) {
  return calcCombatDamageWithAffinity(args).damage;
}

function canClassEquip(item, classId, level) {
  if (!item) return false;
  if (Number.isInteger(item.requiredLevel) && level < item.requiredLevel) return false;
  if (Array.isArray(item.classes) && item.classes.length > 0 && !item.classes.includes(classId)) return false;
  return true;
}

function scoreEquip(inst, classId) {
  if (!inst) return -1;
  const tpl = ITEMS_BY_ID[inst.templateId];
  if (!tpl) return -1;
  const cat = slotOf(tpl) === 'weapon' ? 'weapon' : 'armor';
  const b = getEnchantBonus({ equipCategory: cat, enchant: inst.enchant || 0, rules: ENHANCE_CFG });
  let s = ((Number(tpl.atk) || 0) + b.atk) * 3.1 + ((Number(tpl.def) || 0) + b.def) * 2.1 + ((Number(tpl.bonusHp) || 0) + b.hp) * 0.16 + (Number(tpl.critBonus) || 0) * 130;
  // Prefer class signature weapon over off-class greatsword for ranged/dual classes
  if (cat === 'weapon' && Array.isArray(tpl.classes) && tpl.classes.length === 1 && tpl.classes[0] === classId) {
    s += 45;
  }
  if (resolveItemSetId(tpl, ITEMS_BY_ID) && Array.isArray(tpl.classes) && tpl.classes.includes(classId)) {
    s += 28;
  }
  if (inst.affixId) s += (inst.randomStats?.affix_tier || 2) * 5.2;
  return s;
}

function allocateTalents(classId, level) {
  const mods = { bonusAtk: 0, bonusDef: 0, bonusHp: 0, bonusMp: 0, critBonus: 0, hitBonus: 0, doubleHitBonus: 0, atkSpeedBonus: 0, moveSpeedBonus: 0, skillDamageBonus: 0, potionHealBonus: 0, damageReduction: 0 };
  if (level < 10) return mods;
  const tree = talentsDoc.trees.find((t) => t.classId === classId);
  let rem = Math.min(15, Math.floor((level - 8) / 2));
  if (!tree) return mods;
  for (const branch of ['offense', 'survival', 'hybrid']) {
    for (const node of tree.nodes.filter((n) => n.branch === branch).sort((a, b) => a.tier - b.tier)) {
      if (rem <= 0) break;
      const r = Math.min(rem, Number(node.maxRank) || 0);
      rem -= r;
      for (const [k, v] of Object.entries(node.effectsPerRank || {})) {
        if (k in mods) mods[k] += (Number(v) || 0) * r;
      }
    }
  }
  return mods;
}

function deriveStats(p, cls) {
  const base = calcClassBaseStatsAtLevel(cls, p.level);
  const t = allocateTalents(cls.id, p.level);
  let maxHp = base.maxHp + t.bonusHp;
  let maxMp = base.maxMp + t.bonusMp;
  let atk = base.atk + t.bonusAtk;
  let def = base.def + t.bonusDef;
  let crit = (Number(cls.critChance) || 0) + t.critBonus;
  let hitBonus = t.hitBonus;
  let doubleHitChance = Math.min(0.65, (Number(cls.doubleHitChance) || 0) + t.doubleHitBonus);
  let weaponTpl = null;
  let totalEnhance = 0;

  for (const slot of EQUIPMENT_SLOT_ORDER) {
    const inst = p.equipment[slot];
    if (!inst) continue;
    const tpl = ITEMS_BY_ID[inst.templateId];
    if (!tpl) continue;
    const b = getEnchantBonus({ equipCategory: slot === 'weapon' ? 'weapon' : 'armor', enchant: inst.enchant || 0, rules: ENHANCE_CFG });
    atk += (Number(tpl.atk) || 0) + b.atk;
    def += (Number(tpl.def) || 0) + b.def;
    maxHp += (Number(tpl.bonusHp) || 0) + b.hp;
    maxMp += Number(tpl.bonusMp) || 0;
    crit += Number(tpl.critBonus) || 0;
    hitBonus += Number(tpl.hitBonus) || 0;
    totalEnhance += inst.enchant || 0;
    if (slot === 'weapon') weaponTpl = tpl;
  }

  const af = aggregateEquippedAffixModifiers(p.equipment);
  atk += af.atk;
  def += af.def;
  crit += af.critBonus;
  hitBonus += af.hitBonus;

  let col = p._colCache;
  if (!col || p._colSize !== p.collectionSet.size) {
    col = computeEquipCollectionModifiers(Array.from(p.collectionSet), ITEMS_BY_ID);
    p._colCache = col;
    p._colSize = p.collectionSet.size;
  }
  if (col.active) {
    atk += col.atk;
    def += col.def;
    maxHp += col.bonusHp;
    maxMp += col.bonusMp;
    crit += col.critBonus;
    hitBonus += col.hitBonus;
  }

  const setMod = computeEquippedSetModifiers(p.equipment, ITEMS_BY_ID);
  if (setMod.active) {
    atk += setMod.atk;
    def += setMod.def;
    maxHp += setMod.bonusHp;
    maxMp += setMod.bonusMp;
    crit += setMod.critBonus;
    hitBonus += setMod.hitBonus;
    doubleHitChance = Math.min(0.65, doubleHitChance + (setMod.doubleHitBonus || 0));
  }

  let tempoAtk = setMod.atkSpeedBonus || 0;
  let tempoMove = setMod.moveSpeedBonus || 0;
  let mpRegenBonus = af.mpRegenBonus + (setMod.mpRegenBonus || 0);
  if (p.level >= 8) {
    tempoAtk += HASTE_STAGE1_SPEC.atkSpeedBonus;
    tempoMove += HASTE_STAGE1_SPEC.moveSpeedBonus;
  }
  if (p.level >= 18) {
    const s2 = HASTE_STAGE2_SPECS[CLASS_TO_STAGE2_HASTE_ITEM[cls.id]];
    if (s2) {
      tempoAtk += s2.atkSpeedBonus;
      tempoMove += s2.moveSpeedBonus;
      atk += s2.bonusAtk;
      hitBonus += s2.hitBonus;
      mpRegenBonus += s2.mpRegenBonus;
    }
  }
  if (p.level >= 15) {
    const form = p.level >= 60 && (cls.id === 'knight' || cls.id === 'wizard')
      ? TACTICAL_FORMS.find((f) => f.id === BASE_APPEARANCE_AGGRO_FORM_ID)
      : TACTICAL_FORMS.filter((f) => f.unlockLevel <= p.level && f.autoHighestEligible !== false).pop();
    if (form) {
      tempoAtk += form.atkSpeedBonus;
      tempoMove += form.moveSpeedBonus;
      crit += form.critBonus;
    }
  }

  const speedProfile = resolveAttackSpeedProfile({
    classId: cls.id,
    classBaseInterval: cls.attackInterval,
    classAttackRange: cls.attackRange,
    classAttackType: cls.attackType,
    weapon: weaponTpl,
    talentAtkSpeedBonus: t.atkSpeedBonus,
    skillAtkSpeedBonus: cls.id === 'elf' && p.level >= 8 ? 0.094 : 0,
    tempoSpeedMult: Math.min(1.65, 1 + tempoAtk)
  });

  return {
    maxHp,
    maxMp,
    atk,
    def,
    crit: Math.min(0.78, crit),
    hitRate: Math.min(0.99, (Number(cls.hitRate) || 0.9) + hitBonus),
    doubleHitChance,
    mpRegenBonus,
    lifeOnHit: af.lifeOnHit + (setMod.lifeOnHit || 0),
    undeadBonus: af.undeadBonus,
    croniaGainBonus: Math.min(0.5, af.croniaGainBonus + col.croniaGainBonus),
    skillDamageMult: 1 + t.skillDamageBonus + (setMod.skillDamageBonus || 0),
    potionHealMult: 1 + t.potionHealBonus,
    attackRange: speedProfile.attackRange,
    attackInterval: speedProfile.attackInterval,
    swingPowerMult: speedProfile.swingPowerMult,
    moveSpeedMult: Math.min(1.38, (1 + t.moveSpeedBonus) * (1 + tempoMove)),
    weaponTpl,
    totalEnhance,
    collectionCount: col.totalCount,
    filledSlots: EQUIPMENT_SLOT_ORDER.filter((sl) => Boolean(p.equipment[sl])).length
  };
}

export function run10SlotProgressionSimulation({ seed = 20270102 } = {}) {
  const reports = [];
  for (const classId of ['knight', 'elf', 'wizard', 'dark']) {
    const cls = CLASSES_BY_ID[classId];
    const rng = createRng(seed ^ (classId.charCodeAt(0) * 2654435761));
    const p = {
      classId,
      level: 1,
      exp: 0,
      cur: 0,
      equipment: createEmptyEquipmentMap(),
      bag: [],
      stocks: {},
      collectionSet: new Set(),
      elapsedSec: 0,
      totalKills: 0,
      potionsUsed: 0,
      totalEarned: 0,
      totalSpent: 0
    };

    const townStep = () => {
      for (const inst of p.bag) {
        if (!inst.identified && p.cur >= IDENTIFY_SCROLL_SHOP_PRICE) {
          p.cur -= IDENTIFY_SCROLL_SHOP_PRICE;
          p.totalSpent += IDENTIFY_SCROLL_SHOP_PRICE;
          inst.identified = true;
          inst.affixId = EQUIP_AFFIX_IDS[Math.floor(rng() * EQUIP_AFFIX_IDS.length)];
          inst.randomStats = { affix_tier: 2 + Math.floor(rng() * 3) };
        }
      }
      for (const tpl of SHOP_EQUIP_ITEMS.filter((it) => canClassEquip(it, classId, p.level))) {
        const price = CANONICAL_SHOP_CATALOG_PRICES[tpl.id];
        const canon = slotOf(tpl);
        const slots = canon === 'ring' ? ['ring1', 'ring2'] : [canon];
        const probe = { templateId: tpl.id, enchant: 0, identified: true, affixId: null };
        for (const sl of slots) {
          if ((!p.equipment[sl] || scoreEquip(probe, classId) > scoreEquip(p.equipment[sl], classId) + 2) && p.cur >= price + (canon === 'weapon' && !p.equipment.weapon ? 0 : 400)) {
            p.cur -= price;
            p.totalSpent += price;
            if (p.equipment[sl]) p.bag.push(p.equipment[sl]);
            p.equipment[sl] = { templateId: tpl.id, enchant: 0, identified: true, affixId: null, randomStats: {} };
            break;
          }
        }
      }
      for (let i = p.bag.length - 1; i >= 0; i--) {
        const inst = p.bag[i];
        if (!inst?.identified) continue;
        const tpl = ITEMS_BY_ID[inst.templateId];
        if (canClassEquip(tpl, classId, p.level)) {
          const canon = slotOf(tpl);
          const slots = canon === 'ring' ? ['ring1', 'ring2'] : [canon];
          let weak = slots[0];
          for (const sl of slots) {
            if (scoreEquip(p.equipment[sl], classId) < scoreEquip(p.equipment[weak], classId)) weak = sl;
          }
          if (scoreEquip(inst, classId) > scoreEquip(p.equipment[weak], classId) + 1) {
            const old = p.equipment[weak];
            p.equipment[weak] = inst;
            if (old) p.bag[i] = old;
            else p.bag.splice(i, 1);
            continue;
          }
        }
        const bk = makeCollectionKey(tpl?.id, 'base');
        if (bk && !p.collectionSet.has(bk) && p.cur >= 400) {
          p.collectionSet.add(bk);
        } else if (tpl) {
          const sv = calcEquipSellPrice(tpl, inst.enchant || 0);
          p.cur += sv;
          p.totalEarned += sv;
        }
        p.bag.splice(i, 1);
      }

      // Safe + protected catalyst enhance
      const wGoal = p.level >= 55 ? 18 : p.level >= 48 ? 14 : p.level >= 40 ? 10 : p.level >= 22 ? 6 : 3;
      const aGoal = p.level >= 55 ? 12 : p.level >= 46 ? 8 : p.level >= 22 ? 4 : 2;
      for (const sl of EQUIPMENT_SLOT_ORDER) {
        const inst = p.equipment[sl];
        if (!inst) continue;
        const tpl = ITEMS_BY_ID[inst.templateId];
        const cat = sl === 'weapon' ? 'weapon' : 'armor';
        const safe = resolveEffectiveSafeEnhance(tpl, cat, ENHANCE_CFG);
        const goal = sl === 'weapon' ? wGoal : aGoal;
        const sPrice = CANONICAL_SHOP_CATALOG_PRICES[cat === 'weapon' ? 'weapon_scroll' : 'armor_scroll'];
        let g = 0;
        while ((inst.enchant || 0) < goal && g < 20) {
          g += 1;
          const lv = inst.enchant || 0;
          const gamble = lv >= safe && lv < 10;
          const needCat = (lv + 1 >= 7 ? 1 : 0) + (gamble ? 2 : 0);
          if (needCat > 0 && (p.stocks.bound_abyss_crystal || 0) < needCat) break;
          const fee = calcEnchantFee({ grade: tpl.grade, enchant: lv }, false);
          if (p.cur < fee + sPrice + 15000) break;
          p.cur -= (fee + sPrice);
          p.totalSpent += (fee + sPrice);
          if (needCat > 0) p.stocks.bound_abyss_crystal -= needCat;
          const res = rollEnchantStep(cat, lv, false, rng, MAX_ENHANCE_LEVEL, {
            useCatalyst: true,
            catalystStock: needCat,
            protectWithCatalyst: gamble,
            rules: ENHANCE_CFG
          });
          if (res.success) inst.enchant = res.nextEnchant;
        }
      }
    };

    for (let lv = 1; lv < MAX_LEVEL; lv += 1) {
      p.level = lv;
      townStep();
      const st = deriveStats(p, cls);
      // Pick best mob for this level
      let target = HUNTING_TARGETS[0];
      let bestRate = -1;
      for (const ht of HUNTING_TARGETS) {
        if (ht.mob.level > lv + 3) continue;
        const hit = dmgOf({ atk: st.atk, targetDef: ht.mob.def, damageMult: st.swingPowerMult, targetTags: ht.mob.tags, weaponVsTags: st.weaponTpl?.vsTags, undeadAffixBonus: st.undeadBonus });
        let dps = (hit * (1 + st.crit * 0.5) * (1 + st.doubleHitChance * 0.55) * st.hitRate) / st.attackInterval;
        if (classId === 'knight') dps *= 1.18 * (1 + Math.max(0, ht.clusterDensity - 1) * 0.16);
        else if (classId === 'wizard') dps *= (lv >= 22 ? 1.28 : 1.14) * (1 + Math.max(0, ht.clusterDensity - 1) * 0.24);
        else if (classId === 'dark') dps *= 1.22;
        else dps *= 1.19;
        const killSec = ht.mob.hp / Math.max(1, dps);
        const mobHit = dmgOf({ atk: ht.mob.atk, targetDef: st.def });
        if (mobHit > st.maxHp * 0.42 && lv > 2) continue;
        const rate = ht.mob.exp / (killSec + 3.2 / st.moveSpeedMult);
        if (rate > bestRate) {
          bestRate = rate;
          target = ht;
        }
      }

      const mob = target.mob;
      const dropTable = DROP_TABLES[mob.dropTable] || [];
      const curDrop = dropTable.find((d) => d.itemId === 'cur');
      const itemEntries = dropTable.filter((d) => d.itemId && d.itemId !== 'cur');

      const sampleCount = 48;
      let sumSec = 0;
      let sumPotCost = 0;
      let sumPotQty = 0;
      let sumCur = 0;

      const potPrice = lv <= 14 ? 45 : 140;
      const potHeal = (lv <= 14 ? 60 : 155) * st.potionHealMult;
      const hitAvg = dmgOf({ atk: st.atk, targetDef: mob.def, damageMult: st.swingPowerMult, targetTags: mob.tags, weaponVsTags: st.weaponTpl?.vsTags, undeadAffixBonus: st.undeadBonus });
      let dps = (hitAvg * (1 + st.crit * 0.5) * (1 + st.doubleHitChance * 0.55) * st.hitRate) / st.attackInterval;
      if (classId === 'knight') dps *= 1.18 * (1 + Math.max(0, target.clusterDensity - 1) * 0.16);
      else if (classId === 'wizard') dps *= (lv >= 22 ? 1.28 : 1.14) * (1 + Math.max(0, target.clusterDensity - 1) * 0.24);
      else if (classId === 'dark') dps *= 1.22;
      else dps *= 1.19;

      const isRanged = st.attackRange >= 4.0;
      const mobMelee = (Number(mob.attackRange) || 1.5) < 2.5;
      const approach = isRanged && mobMelee ? Math.max(0, (st.attackRange - 1.45) / Math.max(1.2, Number(mob.speed) || 2.2)) : 0;

      for (let s = 0; s < sampleCount; s += 1) {
        const killSec = (mob.hp / Math.max(1, dps)) * (0.94 + rng() * 0.12);
        const roamSec = 3.2 / st.moveSpeedMult;
        const cycleSec = (killSec + roamSec) * 1.07;
        const contactSec = Math.max(0, killSec - approach);
        const mobSwings = contactSec / Math.max(0.5, Number(mob.attackInterval) || 1.4);
        let taken = mobSwings * dmgOf({ atk: mob.atk, targetDef: st.def, variance: 0.94 + rng() * 0.12 });
        if (classId === 'knight' && lv >= 12 && mobMelee) taken *= 0.75;
        if (classId === 'dark' && lv >= 12) taken *= 0.86;
        if (classId === 'wizard' && lv >= 9) taken *= 0.86;
        const combatRegen = st.maxHp * 0.002 * killSec + st.maxHp * 0.008 * roamSec;
        const lohHeal = st.lifeOnHit * (killSec / st.attackInterval);
        const wizHeal = classId === 'wizard' && lv >= 4 ? (52 + 7 * lv) * (killSec / 6.0) : 0;
        const netLoss = Math.max(0, taken - combatRegen - lohHeal - wizHeal);
        const pots = netLoss / Math.max(1, potHeal);
        sumPotQty += pots;
        sumPotCost += pots * potPrice;
        sumSec += cycleSec;

        if (curDrop && rng() <= (curDrop.chance ?? 1)) {
          sumCur += Math.round(rollCurrencyDrop(curDrop.min, curDrop.max, rng) * (1 + st.croniaGainBonus));
        }
      }

      const killsNeeded = Math.ceil(calcExpNeeded(lv) / Math.max(1, mob.exp));
      const lvSec = (sumSec / sampleCount) * killsNeeded;
      const lvEarned = (sumCur / sampleCount) * killsNeeded;
      const buffRatePerSec = (lv >= 8 ? 180 / 300 : 0) + (lv >= 18 ? 340 / 300 : 0) + (lv >= 15 ? 420 / 600 : 0);
      const lvPotCost = (sumPotCost / sampleCount) * killsNeeded;
      const lvBuffCost = lvSec * buffRatePerSec;

      p.elapsedSec += lvSec;
      p.totalKills += killsNeeded;
      p.potionsUsed += Math.round((sumPotQty / sampleCount) * killsNeeded);
      p.totalEarned += lvEarned;
      p.cur += lvEarned;
      const spendNow = Math.min(p.cur, lvPotCost + lvBuffCost);
      p.cur -= spendNow;
      p.totalSpent += spendNow;

      // Sample loot drops for the level (scaled deterministically)
      const dropRolls = Math.min(260, killsNeeded);
      const dropScale = killsNeeded / Math.max(1, dropRolls);
      for (let d = 0; d < dropRolls; d += 1) {
        for (const dr of rollDrops(itemEntries, rng)) {
          const tpl = ITEMS_BY_ID[dr.itemId];
          if (!tpl) continue;
          if (isEquipmentTemplate(tpl)) {
            const unid = shouldDropUnidentified(tpl);
            p.bag.push({
              templateId: tpl.id,
              enchant: 0,
              identified: !unid,
              affixId: !unid && rng() < (AFFIX_DROP_CHANCE_BY_RARITY[tpl.grade] || 0.28)
                ? EQUIP_AFFIX_IDS[Math.floor(rng() * EQUIP_AFFIX_IDS.length)]
                : null,
              randomStats: { affix_tier: 2 }
            });
          } else {
            const q = rollCurrencyDrop(dr.min ?? 1, dr.max ?? 1, rng);
            p.stocks[tpl.id] = (p.stocks[tpl.id] || 0) + Math.round(q * dropScale * 0.25);
          }
        }
      }
      if (lv >= 38) {
        p.stocks.bound_abyss_crystal = (p.stocks.bound_abyss_crystal || 0) + Math.floor(lvSec / 3600 * 0.45);
      }
    }

    p.level = MAX_LEVEL;
    townStep();
    const fin = deriveStats(p, cls);
    reports.push({
      classId,
      className: cls.name,
      hoursToLv60: Number((p.elapsedSec / 3600).toFixed(2)),
      daysAt24h: Number((p.elapsedSec / 86400).toFixed(2)),
      filledSlots: fin.filledSlots,
      totalEnhance: fin.totalEnhance,
      collectionSeals: fin.collectionCount,
      potionsUsed: p.potionsUsed,
      burnRatePct: Number(((p.totalSpent / Math.max(1, p.totalEarned)) * 100).toFixed(1)),
      netDeng: Math.round(p.cur)
    });
  }

  const hoursArr = reports.map((r) => r.hoursToLv60);
  const avgHoursToLv60 = Number((hoursArr.reduce((a, b) => a + b, 0) / hoursArr.length).toFixed(2));
  const classSpreadRatio = Number((Math.max(...hoursArr) / Math.min(...hoursArr)).toFixed(4));
  const minSlotsFilled = Math.min(...reports.map((r) => r.filledSlots));

  const checks = {
    avgHoursToLv60: avgHoursToLv60 >= TEN_SLOT_TARGET_BANDS.avgHoursToLv60.min && avgHoursToLv60 <= TEN_SLOT_TARGET_BANDS.avgHoursToLv60.max,
    classSpreadRatio: classSpreadRatio <= TEN_SLOT_TARGET_BANDS.classSpreadRatio.max,
    minSlotsFilled: minSlotsFilled === 10
  };
  return {
    allPassed: Object.values(checks).every(Boolean),
    metrics: { avgHoursToLv60, classSpreadRatio, minSlotsFilled },
    checks,
    reports
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF_PATH) {
  const isCheck = process.argv.includes('--check');
  const res = run10SlotProgressionSimulation();
  console.log(`=== 발트라 연대기 10-슬롯 실전 Lv.1 무일푼 -> Lv.60 시뮬레이션 (${isCheck ? 'CHECK' : 'REPORT'}) ===`);
  for (const r of res.reports) {
    console.log(
      `  - ${r.className}(${r.classId}): Lv.60=${r.hoursToLv60}h (${r.daysAt24h}일/24h) | 슬롯=${r.filledSlots}/10 (+${r.totalEnhance}) | 도감=${r.collectionSeals}/${MAX_COLLECTION_SEALS} | 물약=${r.potionsUsed.toLocaleString()}개 | 소각률=${r.burnRatePct}% | 순자산=${(r.netDeng / 10000).toFixed(1)}만 뎅`
    );
  }
  console.log(`[판정] avgHoursToLv60=${res.metrics.avgHoursToLv60}h | spread=${res.metrics.classSpreadRatio}x | slots=${res.metrics.minSlotsFilled}/10 -> ${res.allPassed ? 'PASS' : 'FAIL'}`);
  if (isCheck && !res.allPassed) process.exit(1);
}
