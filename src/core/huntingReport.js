/* ==========================================================================
   huntingReport.js - [Phase C20] 밤새 방치형 사냥 결산 리포트 순수 상태 트래커 SSOT
   - DOM / Canvas / 네트워크 의존 0건 (브라우저·Vitest·Node 공용 순수 ESM)
   - 서버 패킷 추가 0건: 클라이언트 런타임 이벤트를 누적 집계하여
     절전모드 해제 후에도 아침에 한눈에 밤새 사냥 효율·수익·전리품·자동 보급 내역을 확인 가능
   ========================================================================== */

const MAX_NOTABLE_EQUIPS = 40;

export function formatReportDurationHms(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export function calcPerHourRate(value, elapsedMs) {
  const cleanVal = Number(value) || 0;
  const cleanMs = Math.max(0, Number(elapsedMs) || 0);
  if (cleanVal === 0 || cleanMs < 5000) return 0;
  return Math.round((cleanVal * 3600000) / cleanMs);
}

export function createHuntingReportTracker(deps = {}) {
  const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const listeners = new Set();

  let stats = createEmptyReportState(0);

  function createEmptyReportState(startedAtMs = 0) {
    return {
      startedAtMs: Math.max(0, Number(startedAtMs) || 0),
      normalKills: 0,
      bossKills: 0,
      expGained: 0,
      levelUps: 0,
      lootGold: 0,
      autoSellCount: 0,
      autoSellGold: 0,
      autoSellByRarity: { common: 0, rare: 0, hero: 0 },
      batchSellCount: 0,
      batchSellGold: 0,
      autoRestockRuns: 0,
      autoRestockSpentGold: 0,
      autoRestockItems: {},
      emergencyReturns: 0,
      autoReturnTrips: 0,
      equipLootCount: 0,
      notableEquips: [],
      materialCounts: {},
      lastEventText: ''
    };
  }

  function ensureStarted(nowMs = nowFn()) {
    if (!(stats.startedAtMs > 0)) {
      stats.startedAtMs = Math.max(1, Number(nowMs) || nowFn());
    }
  }

  function notify(nowMs = nowFn()) {
    if (listeners.size === 0) return;
    const snap = getSnapshot(nowMs);
    for (const fn of listeners) {
      try {
        fn(snap);
      } catch (_) {}
    }
  }

  function startOrEnsureSession(nowMs = nowFn()) {
    ensureStarted(nowMs);
    notify(nowMs);
    return getSnapshot(nowMs);
  }

  function resetSession(nowMs = nowFn()) {
    stats = createEmptyReportState(Math.max(1, Number(nowMs) || nowFn()));
    notify(nowMs);
    return getSnapshot(nowMs);
  }

  function recordMonsterKill({ isBoss = false } = {}, nowMs = nowFn()) {
    ensureStarted(nowMs);
    if (isBoss) {
      stats.bossKills += 1;
    } else {
      stats.normalKills += 1;
    }
    notify(nowMs);
  }

  function recordExpGain(amount, { levelUps = 0 } = {}, nowMs = nowFn()) {
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    const lvUp = Math.max(0, Math.floor(Number(levelUps) || 0));
    if (gain <= 0 && lvUp <= 0) return;
    ensureStarted(nowMs);
    stats.expGained += gain;
    stats.levelUps += lvUp;
    notify(nowMs);
  }

  function recordLevelUp(count = 1, nowMs = nowFn()) {
    const lvUp = Math.max(0, Math.floor(Number(count) || 0));
    if (lvUp <= 0) return;
    ensureStarted(nowMs);
    stats.levelUps += lvUp;
    notify(nowMs);
  }

  function recordGoldLoot(amount, nowMs = nowFn()) {
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    if (gain <= 0) return;
    ensureStarted(nowMs);
    stats.lootGold += gain;
    notify(nowMs);
  }

  function recordAutoSell({ rarity = 'common', gold = 0, count = 1 } = {}, nowMs = nowFn()) {
    const cnt = Math.max(1, Math.floor(Number(count) || 1));
    const gain = Math.max(0, Math.floor(Number(gold) || 0));
    ensureStarted(nowMs);
    stats.autoSellCount += cnt;
    stats.autoSellGold += gain;
    const normR =
      rarity === 'hero' || rarity === 'unique'
        ? 'hero'
        : rarity === 'rare'
          ? 'rare'
          : 'common';
    stats.autoSellByRarity[normR] = (stats.autoSellByRarity[normR] || 0) + cnt;
    notify(nowMs);
  }

  function recordBatchSell({ count = 0, gold = 0 } = {}, nowMs = nowFn()) {
    const cnt = Math.max(0, Math.floor(Number(count) || 0));
    const gain = Math.max(0, Math.floor(Number(gold) || 0));
    if (cnt <= 0 && gain <= 0) return;
    ensureStarted(nowMs);
    stats.batchSellCount += cnt;
    stats.batchSellGold += gain;
    notify(nowMs);
  }

  function recordEquipPickup(
    {
      itemId = '',
      fullName = '',
      rarity = 'common',
      affixId = null,
      affixSummary = '',
      mapName = ''
    } = {},
    nowMs = nowFn()
  ) {
    ensureStarted(nowMs);
    stats.equipLootCount += 1;
    const r = String(rarity || 'common').toLowerCase();
    const isNotable =
      r === 'legend' ||
      r === 'legendary' ||
      r === 'hero' ||
      r === 'unique' ||
      Boolean(affixId);

    if (isNotable) {
      const entry = {
        atMs: Number(nowMs) || nowFn(),
        itemId: String(itemId || ''),
        fullName: String(fullName || itemId || '장비').trim(),
        rarity: r === 'legendary' ? 'legend' : r === 'unique' ? 'hero' : r,
        affixId: affixId ? String(affixId) : null,
        affixSummary: String(affixSummary || ''),
        mapName: String(mapName || '')
      };
      stats.notableEquips.unshift(entry);
      if (stats.notableEquips.length > MAX_NOTABLE_EQUIPS) {
        stats.notableEquips.length = MAX_NOTABLE_EQUIPS;
      }
      stats.lastEventText = `전리품 획득: ${entry.fullName}`;
    }
    notify(nowMs);
  }

  function recordMaterialGain(itemName, qty = 1, nowMs = nowFn()) {
    const cleanQty = Math.max(1, Math.floor(Number(qty) || 1));
    const label = String(itemName || '').trim();
    if (!label) return;
    ensureStarted(nowMs);
    stats.materialCounts[label] = (stats.materialCounts[label] || 0) + cleanQty;
    notify(nowMs);
  }

  function recordEmergencyReturn({ fromMapName = '', reason = '' } = {}, nowMs = nowFn()) {
    ensureStarted(nowMs);
    stats.emergencyReturns += 1;
    stats.lastEventText = fromMapName
      ? `위기 귀환 (${fromMapName} ➔ 속삭임 섬)`
      : `위기 귀환 발동 (${reason || 'HP 위기'})`;
    notify(nowMs);
  }

  function recordAutoRestock(
    { spentGold = 0, purchasedItems = [], returnedMapName = '' } = {},
    nowMs = nowFn()
  ) {
    ensureStarted(nowMs);
    const spent = Math.max(0, Math.floor(Number(spentGold) || 0));
    if (spent > 0 || (Array.isArray(purchasedItems) && purchasedItems.length > 0)) {
      stats.autoRestockRuns += 1;
      stats.autoRestockSpentGold += spent;
      for (const it of purchasedItems || []) {
        if (!it || !(Number(it.qty) > 0)) continue;
        const name = String(it.name || it.itemId || '보급품');
        stats.autoRestockItems[name] = (stats.autoRestockItems[name] || 0) + Math.floor(Number(it.qty));
      }
    }
    if (returnedMapName) {
      stats.autoReturnTrips += 1;
      stats.lastEventText = `자동 보급 완료 후 [${returnedMapName}] 복귀`;
    }
    notify(nowMs);
  }

  function getSnapshot(nowMs = nowFn()) {
    const elapsedMs =
      stats.startedAtMs > 0 ? Math.max(0, (Number(nowMs) || nowFn()) - stats.startedAtMs) : 0;
    const grossGold = stats.lootGold + stats.autoSellGold + stats.batchSellGold;
    const netGold = grossGold - stats.autoRestockSpentGold;
    const totalKills = stats.normalKills + stats.bossKills;

    const topMaterials = Object.entries(stats.materialCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([name, count]) => ({ name, count }));

    const restockSummary = Object.entries(stats.autoRestockItems)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));

    return {
      startedAtMs: stats.startedAtMs,
      elapsedMs,
      elapsedText: formatReportDurationHms(elapsedMs),
      totalKills,
      normalKills: stats.normalKills,
      bossKills: stats.bossKills,
      killsPerHour: calcPerHourRate(totalKills, elapsedMs),
      expGained: stats.expGained,
      expPerHour: calcPerHourRate(stats.expGained, elapsedMs),
      levelUps: stats.levelUps,
      lootGold: stats.lootGold,
      autoSellCount: stats.autoSellCount,
      autoSellGold: stats.autoSellGold,
      autoSellByRarity: { ...stats.autoSellByRarity },
      batchSellCount: stats.batchSellCount,
      batchSellGold: stats.batchSellGold,
      grossGold,
      autoRestockRuns: stats.autoRestockRuns,
      autoRestockSpentGold: stats.autoRestockSpentGold,
      restockSummary,
      netGold,
      goldPerHour: calcPerHourRate(netGold, elapsedMs),
      emergencyReturns: stats.emergencyReturns,
      autoReturnTrips: stats.autoReturnTrips,
      equipLootCount: stats.equipLootCount,
      notableEquips: stats.notableEquips.map((e) => ({ ...e })),
      topMaterials,
      lastEventText: stats.lastEventText
    };
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    startOrEnsureSession,
    resetSession,
    recordMonsterKill,
    recordExpGain,
    recordLevelUp,
    recordGoldLoot,
    recordAutoSell,
    recordBatchSell,
    recordEquipPickup,
    recordMaterialGain,
    recordEmergencyReturn,
    recordAutoRestock,
    getSnapshot,
    subscribe
  };
}

export const HuntingReportTracker = createHuntingReportTracker();
