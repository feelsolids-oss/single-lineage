/* ==========================================================================
   inventoryScrollGuard.js - 인벤토리/장비 모달 스크롤 리셋 방지 및 부분 갱신 가드
   - 자동사냥 중 크로니아 획득·전투 갱신(1~2초 주기)으로 onInventoryChanged가 발화해도
     구조 변화가 없으면 보유 크로니아 수치만 인플레이스 패치해 스크롤이 최상위로 튀지 않게 보호
   - 실제 아이템 수량·장착·선택 변화로 재렌더가 필요할 때도 모달 본문 및 분할 패널의
     scrollTop을 캡처·복원하여 사용자가 보던 위치를 그대로 유지
   ========================================================================== */

import { EQUIPMENT_SLOT_ORDER, canItemFitEquipSlot } from '../core/equipmentSlots.js';

/**
 * 모달 내부에서 독립적으로 스크롤되는 패널 셀렉터.
 * - layoutMode.js createSplitModalContainer가 생성하는 실제 분할 패널(.modal-split-left / .modal-split-right) 포함
 */
export const MODAL_SCROLL_PANE_SELECTOR =
  '.modal-split-left, .modal-split-right, .modal-split-pane, [data-preserve-scroll]';

function queryScrollPanes(bodyEl) {
  return typeof bodyEl?.querySelectorAll === 'function'
    ? Array.from(bodyEl.querySelectorAll(MODAL_SCROLL_PANE_SELECTOR))
    : [];
}

/**
 * 모달 본문과 내부 스크롤 패널들의 현재 scrollTop을 캡처한다.
 */
export function captureModalScrollState(bodyEl) {
  if (!bodyEl) {
    return { bodyScrollTop: 0, paneScrollTops: [] };
  }
  const bodyScrollTop = Math.max(0, Number(bodyEl.scrollTop || 0));
  const panes = queryScrollPanes(bodyEl);
  const paneScrollTops = panes.map((el) => Math.max(0, Number(el?.scrollTop || 0)));
  return { bodyScrollTop, paneScrollTops };
}

/**
 * 재렌더 직후 모달 본문과 내부 스크롤 패널들의 scrollTop을 복원한다.
 */
export function restoreModalScrollState(bodyEl, snap) {
  if (!bodyEl || !snap) return;

  const apply = () => {
    if (typeof snap.bodyScrollTop === 'number' && snap.bodyScrollTop > 0) {
      bodyEl.scrollTop = snap.bodyScrollTop;
    }
    if (Array.isArray(snap.paneScrollTops) && snap.paneScrollTops.length > 0) {
      const panes = queryScrollPanes(bodyEl);
      for (let i = 0; i < panes.length && i < snap.paneScrollTops.length; i += 1) {
        const saved = snap.paneScrollTops[i];
        if (typeof saved === 'number' && saved > 0) {
          panes[i].scrollTop = saved;
        }
      }
    }
  };

  apply();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => apply());
  }
}

/**
 * 모달 전환 시 스크롤을 최상단(0)으로 명시 초기화한다.
 */
export function resetModalScrollToTop(bodyEl) {
  if (!bodyEl) return;
  bodyEl.scrollTop = 0;
  queryScrollPanes(bodyEl).forEach((pane) => {
    pane.scrollTop = 0;
  });
}

/**
 * 인벤토리 모달 DOM 구조를 결정하는 요소만 직렬화한 시그니처를 계산한다.
 * - 보유 크로니아(cur/gold), EXP, HP/MP 등 1~2초마다 흔들리는 전투 수치는 의도적으로 제외한다.
 * - 소모품 수량, 10-슬롯 장착 장비, 가방 장비 목록, 선택 아이템, 강화 대기 주문서, 피드백, 분할 레이아웃이
 *   동일하면 DOM 재구축 없이 크로니아 수치만 인플레이스 패치할 수 있다.
 */
export function computeInventoryDomSignature(player, uiState = {}) {
  if (!player || typeof player !== 'object') return '';

  const consEntries = Object.entries(player.consumables || {})
    .map(([id, cnt]) => [id, Math.max(0, Math.floor(Number(cnt || 0)))])
    .filter(([, cnt]) => cnt > 0)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([id, cnt]) => `${id}:${cnt}`)
    .join(',');

  const eqEntries = EQUIPMENT_SLOT_ORDER.map((slot) => {
    const eq = player.equipment?.[slot];
    if (!eq) return `${slot}:-`;
    const rsKey =
      eq.randomStats && typeof eq.randomStats === 'object'
        ? Object.entries(eq.randomStats)
            .map(([k, v]) => `${k}${v}`)
            .join('.')
        : '';
    return `${slot}:${eq.uid || ''}:${eq.templateId || eq.itemId || ''}:${Math.floor(Number(eq.enchant ?? eq.enhance ?? 0))}:${eq.affixId || eq.affix_id || ''}:${eq.identified === false ? 0 : 1}:${rsKey}:${eq.locked ? 1 : 0}`;
  }).join(',');

  const bagEntries = (Array.isArray(player.bagEquips) ? player.bagEquips : [])
    .map((eq) => {
      const rsKey =
        eq?.randomStats && typeof eq.randomStats === 'object'
          ? Object.entries(eq.randomStats)
              .map(([k, v]) => `${k}${v}`)
              .join('.')
          : '';
      return `${eq?.uid || ''}:${eq?.templateId || eq?.itemId || ''}:${eq?.slot || ''}:${Math.floor(Number(eq?.enchant ?? eq?.enhance ?? 0))}:${eq?.affixId || eq?.affix_id || ''}:${eq?.identified === false ? 0 : 1}:${rsKey}:${eq?.locked ? 1 : 0}`;
    })
    .join(',');

  const skillsKey = Array.isArray(player.unlockedSkills) ? player.unlockedSkills.join(',') : '';
  const compKey = Array.isArray(player.unlockedCompanions)
    ? player.unlockedCompanions.join(',')
    : '';

  const as = player.autoSettings || {};
  const autoSellKey = `${as.autoSellCommon ? 1 : 0}${as.autoSellRare ? 1 : 0}${as.autoSellHero ? 1 : 0}${as.autoSellProtectAffixed !== false ? 1 : 0}`;
  const colKey = Array.isArray(player.equipCollection) ? player.equipCollection.length : 0;

  return [
    `lv:${Math.floor(Number(player.level || 1))}`,
    `c:${consEntries}`,
    `e:${eqEntries}`,
    `b:${bagEntries}`,
    `sk:${skillsKey}`,
    `cp:${compKey}:${player.activeCompanionId || ''}`,
    `col:${colKey}`,
    `as:${autoSellKey}`,
    `sel:${uiState.selectedInvUid || ''}`,
    `pend:${uiState.enchantPendingScrollId || ''}`,
    `fb:${uiState.feedbackText || ''}`,
    `sp:${uiState.isSplitModal ? '1' : '0'}`
  ].join('|');
}

/**
 * 인벤토리 DOM 재구축 없이 상단 보유 크로니아 수치만 인플레이스 갱신한다.
 * @returns {boolean} 패치 성공 여부
 */
export function tryPatchInventoryCurrencyOnly(bodyEl, curVal) {
  if (!bodyEl || typeof bodyEl.querySelector !== 'function') return false;
  const target =
    bodyEl.querySelector('[data-inv-cur-display]') ||
    bodyEl.querySelector('.inv-gold-bar strong');
  if (!target) return false;
  const safeCur = Math.max(0, Math.floor(Number(curVal || 0)));
  target.textContent = `${safeCur.toLocaleString()} 뎅`;
  return true;
}

/**
 * 장비창(페이퍼돌) 모달의 핵심 구조 시그니처.
 * 전투 중 크로니아·경험치·성향·일시 버프 스탯 틱만으로 불필요한 DOM 재구축(모바일 탭 유실)을 방지한다.
 */
export function computeEquipmentDomSignature(player, _derivedStats, uiState = {}) {
  if (!player || typeof player !== 'object') return '';
  const selectedSlot = uiState.selectedEquipSlot || 'weapon';
  const equipModeTab = uiState.equipModeTab || 'paperdoll';

  const eqEntries = EQUIPMENT_SLOT_ORDER.map((slot) => {
    const eq = player.equipment?.[slot];
    if (!eq) return `${slot}:-`;
    const rsKey =
      eq.randomStats && typeof eq.randomStats === 'object'
        ? Object.entries(eq.randomStats)
            .map(([k, v]) => `${k}${v}`)
            .join('.')
        : '';
    return `${slot}:${eq.uid || ''}:${eq.templateId || eq.itemId || ''}:${Math.floor(Number(eq.enchant ?? eq.enhance ?? 0))}:${eq.affixId || eq.affix_id || ''}:${eq.identified === false ? 0 : 1}:${rsKey}:${eq.locked ? 1 : 0}`;
  }).join(',');

  const rawBag = Array.isArray(player.bagEquips) ? player.bagEquips : [];
  const filteredBag =
    equipModeTab === 'paperdoll'
      ? rawBag.filter((eq) => eq && canItemFitEquipSlot(eq, selectedSlot))
      : rawBag;

  const bagEntries = filteredBag
    .map((eq) => {
      const rsKey =
        eq?.randomStats && typeof eq.randomStats === 'object'
          ? Object.entries(eq.randomStats)
              .map(([k, v]) => `${k}${v}`)
              .join('.')
          : '';
      return `${eq?.uid || ''}:${eq?.templateId || eq?.itemId || ''}:${eq?.slot || ''}:${Math.floor(Number(eq?.enchant ?? eq?.enhance ?? 0))}:${eq?.affixId || eq?.affix_id || ''}:${eq?.identified === false ? 0 : 1}:${rsKey}:${eq?.locked ? 1 : 0}`;
    })
    .join(',');

  const awakenSig = EQUIPMENT_SLOT_ORDER.map((sl) =>
    Math.floor(
      Number(
        player.ancientRelic?.slotAwakenings?.[sl] ??
          player.ancient_relic?.slot_awakenings?.[sl] ??
          0
      )
    )
  ).join('.');
  const relicSig = Object.entries(
    player.ancientRelic?.relics ?? player.ancient_relic?.relics ?? {}
  )
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}:${Math.floor(Number(v || 0))}`)
    .join('.');

  return [
    `tab:${equipModeTab}`,
    `cls:${player.classId || ''}`,
    `lv:${Math.floor(Number(player.level || 1))}`,
    `map:${player.mapId || ''}`,
    `e:${eqEntries}`,
    `b:${bagEntries}`,
    `col:${Array.isArray(player.equipCollection) ? player.equipCollection.length : 0}`,
    `aw:${awakenSig}`,
    `rl:${relicSig}`,
    `sel:${selectedSlot}`
  ].join('|');
}

/**
 * 장비창(페이퍼돌 탭) DOM을 재구축하지 않고 전투 중 변동하는 우측 영웅 전투 능력치 텍스트만 인플레이스 패치한다.
 */
export function tryPatchEquipmentLiveStatsOnly(bodyEl, player, derivedStats) {
  if (!bodyEl || typeof bodyEl.querySelector !== 'function' || !player || !derivedStats) {
    return false;
  }
  const atkEl = bodyEl.querySelector('[data-eq-live-stat="atk"]');
  if (!atkEl) return false;

  const setTxt = (key, val) => {
    const el = bodyEl.querySelector(`[data-eq-live-stat="${key}"]`);
    if (el) el.textContent = val;
  };

  setTxt('hpMp', `${Number(derivedStats.maxHp || 0).toLocaleString()} / ${Number(derivedStats.maxMp || 0).toLocaleString()}`);
  setTxt('atk', Number(derivedStats.atk || 0).toLocaleString());
  setTxt('def', Number(derivedStats.def || 0).toLocaleString());
  setTxt('crit', `${Math.round(Number(derivedStats.crit || 0) * 100)}%`);
  setTxt('atkSpeed', `${Number(derivedStats.atkSpeedMult || 1).toFixed(2)}배`);
  setTxt('moveSpeed', `${Number(derivedStats.moveSpeedMult || 1).toFixed(2)}배`);
  setTxt('kills', `${Number(player.stats?.kills || 0).toLocaleString()}마리`);
  setTxt('bossKills', `${Number(player.stats?.bossKills || 0).toLocaleString()}회`);
  return true;
}

/**
 * 모바일/데스크톱 모달 터치·클릭 진행 중 자동사냥 배경 이벤트(드롭·버프·골드 틱)가
 * innerHTML을 갈아엎어 pointerdown -> click 이벤트를 유실시키는 현상을 방지하는 포인터 인터랙션 가드.
 */
export function createModalPointerGuard({
  holdAfterUpMs = 260,
  maxHoldMs = 1400,
  nowFn = () => Date.now()
} = {}) {
  let pointerDownUntilMs = 0;
  let settleUntilMs = 0;
  let deferredRender = false;
  let flushTimer = null;

  function clearTimer() {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  }

  function isInteracting(nowMs = nowFn()) {
    return nowMs < pointerDownUntilMs || nowMs < settleUntilMs;
  }

  function onPointerDown(nowMs = nowFn()) {
    clearTimer();
    pointerDownUntilMs = nowMs + maxHoldMs;
    settleUntilMs = 0;
  }

  function onPointerUp(onFlush = null, nowMs = nowFn()) {
    pointerDownUntilMs = 0;
    settleUntilMs = nowMs + holdAfterUpMs;
    clearTimer();
    if (typeof onFlush === 'function') {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        if (!isInteracting() && deferredRender) {
          deferredRender = false;
          onFlush();
        }
      }, holdAfterUpMs + 20);
    }
  }

  function deferRender() {
    deferredRender = true;
  }

  function clearDeferred() {
    deferredRender = false;
    clearTimer();
  }

  function reset() {
    pointerDownUntilMs = 0;
    settleUntilMs = 0;
    deferredRender = false;
    clearTimer();
  }

  return {
    isInteracting,
    onPointerDown,
    onPointerUp,
    deferRender,
    clearDeferred,
    hasDeferredRender: () => deferredRender,
    reset
  };
}
