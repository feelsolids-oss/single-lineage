/* ==========================================================================
   sanctuarySiegePanel.js - [Phase C38] 결의단 성소 방어전 & 성소 지하 비밀 던전 UI 컨트롤러
   - 다크 판타지 32색 팔레트 고가독성 모달 + 1초 타이머 깜빡임 없는 patchLiveValues 인플레이스 갱신
   - 섹션 구성:
     * 점령 상태 & 성소 방벽 배너: 점령 결의단명 · 습격 종료까지 남은 시간 · 결의단 공유 방벽 게이지 · 방어 성공 여부
     * 내 수호 전적 & 열쇠 현황: 방어전 출정 잔여 · 이번 창 내 누적 피해 · 지하 묘실 열쇠(0~3) · 통산 방어 성공/지하 격파
     * 탭 전환 / 좌우 분할:
       1) [⚜ 성소 방어전]: 현재 습격대장 패턴·즉시 참여 보상·창 종료 정산 보상(열쇠 +1)·직전 습격 정산 수령·결의단 내 피해 랭킹
       2) [🕯 성소 지하 비밀 던전]: UTC 일일 초기화 1~3층 순차 격파 + 열쇠 소모형 4층 심층 통치자(원초 아르콘) 출정 카드
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { mountPixelIconInElement } from '../gfx/uiAtlas.js';
import { MODAL_SPLIT_CLASSES } from './layoutMode.js';
import { MONSTER_TAG_LABELS } from '../core/rules.js';
import {
  SANCTUARY_SIEGE_MIN_LEVEL,
  SIEGE_DEFENSE_WINDOW_MS,
  SIEGE_DEFENSE_RAIDER_COUNT,
  SIEGE_DEFENSE_STRIKE_SEC,
  SIEGE_DEFENSE_STRIKES_PER_WINDOW,
  SIEGE_DEFENSE_STRIKE_HP,
  SIEGE_DEFENSE_STRIKE_REWARD,
  SIEGE_DEFENSE_SETTLEMENT_REWARD,
  SIEGE_UNDERCROFT_MAX_KEYS,
  SIEGE_UNDERCROFT_FLOORS,
  resolveSiegeWindow,
  resolveSiegeDay,
  isSiegeSafeEntryMap,
  formatSiegeDamage,
  formatSiegeRemaining
} from '../core/sanctuaryDefense.js';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveItemIconKey(itemId) {
  const tpl = GameData.ITEMS?.[itemId] || GameData.EQUIP_TEMPLATES?.[itemId] || null;
  return tpl?.iconType || tpl?.sprite || 'star_iron';
}

function resolveItemName(itemId) {
  const tpl = GameData.ITEMS?.[itemId] || GameData.EQUIP_TEMPLATES?.[itemId] || null;
  return tpl?.name || itemId;
}

function formatPatternShapeLabel(shape) {
  if (shape === 'line') return '직선 광폭 브레스/광선';
  if (shape === 'cone') return '전방 부채꼴 충격파';
  return '원형 분화구 폭발';
}

function formatClockKst(ms) {
  const d = new Date(Number(ms) + 9 * 3600 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function createSanctuarySiegePanelController({
  getState,
  getLayoutState,
  getSanctuarySiegeState,
  fetchStatus,
  startSiege,
  claimSettlement,
  onCloseModal,
  onEnterSafeTown
} = {}) {
  let actionBusy = false;
  let loading = false;
  let activeTab = 'defense'; // 'defense' | 'undercroft'
  let selectedFloor = 1;
  let feedback = null; // { tone: 'ok' | 'warn' | 'err', text: string }
  let activeContainer = null;

  function openWithContext(ctx = null) {
    feedback = null;
    if (ctx && typeof ctx === 'object') {
      if (ctx.tab === 'undercroft' || ctx.tab === 'defense') activeTab = ctx.tab;
      if (Number.isFinite(Number(ctx.floor))) {
        selectedFloor = Math.max(1, Math.min(4, Math.floor(Number(ctx.floor))));
      }
    }
  }

  function close() {
    activeContainer = null;
    actionBusy = false;
    loading = false;
  }

  function isBusy() {
    return Boolean(actionBusy || loading);
  }

  function resolveLiveWindow(sg) {
    const win = resolveSiegeWindow(Date.now());
    const srv = sg?.status?.window || null;
    const sameWindow = Boolean(srv && Number(srv.window_idx) === win.windowIdx);
    return { win, srv: sameWindow ? srv : null };
  }

  function getLiveSignature() {
    const st = getState?.() || {};
    const sg = getSanctuarySiegeState?.() || {};
    const { win, srv } = resolveLiveWindow(sg);
    const uc = sg.undercroft || {};
    return [
      activeTab,
      selectedFloor,
      win.windowIdx,
      sg.day?.dayIdx || 0,
      st.player?.level || 1,
      st.player?.mapId || '',
      sg.isHolder ? 1 : 0,
      sg.strikesLeft ?? 0,
      uc.mask ?? 0,
      uc.keys ?? 0,
      sg.claim?.claimable ? 1 : 0,
      srv?.pool_damage || 0,
      srv?.my_damage || 0,
      sg.lastResult?.atMs || 0,
      sg.lastSettlement?.atMs || 0,
      (sg.status?.rankings || []).length
    ].join('|');
  }

  function patchLiveValues(container = activeContainer) {
    if (!container) return;
    const now = Date.now();
    const win = resolveSiegeWindow(now);
    const day = resolveSiegeDay(now);
    const timerEl = container.querySelector('[data-ss-timer]');
    if (timerEl) {
      timerEl.textContent = `습격 종료까지 ${formatSiegeRemaining(win.remainingSec)}`;
    }
    const dayEl = container.querySelector('[data-ss-day-timer]');
    if (dayEl) {
      dayEl.textContent = `일일 초기화까지 ${formatSiegeRemaining(day.remainingSec)}`;
    }
  }

  async function refreshFromServer(container = activeContainer, { silent = false } = {}) {
    if (loading) return;
    loading = true;
    if (!silent && container && activeContainer === container) {
      render(container);
    }
    try {
      await Promise.resolve(fetchStatus?.());
    } catch (_) {
      // storage/combat 레이어에서 오류 처리
    } finally {
      loading = false;
      if (container && activeContainer === container) {
        render(container);
      }
    }
  }

  function isSplitActive() {
    const layout = getLayoutState?.();
    if (!layout) return true;
    return layout.mode !== 'portrait';
  }

  function renderRewardChipHtml(itemId, qty, bound = false) {
    const name = resolveItemName(itemId);
    return `
      <span class="pt-reward-chip arr-reward-chip ${bound ? 'is-bound' : ''}">
        <span class="pt-reward-ico" data-ss-icon="${escapeHtml(itemId)}"></span>
        <span>${escapeHtml(name)} <strong>+${Number(qty || 1).toLocaleString()}</strong>${bound ? ' <em>[귀속]</em>' : ''}</span>
      </span>
    `;
  }

  function mountAllIcons(root) {
    if (!root) return;
    root.querySelectorAll('[data-ss-icon]').forEach((el) => {
      const itemId = el.getAttribute('data-ss-icon');
      if (!itemId) return;
      mountPixelIconInElement(el, resolveItemIconKey(itemId), 18);
    });
  }

  function rewardItemsToChips(items = []) {
    return (items || [])
      .map((it) => renderRewardChipHtml(it.item_id || it.itemId, it.qty, Boolean(it.bound)))
      .join('');
  }

  function buildHolderNoticeHtml(sg) {
    const g = sg.status?.guild || null;
    if (sg.isHolder) {
      const gName = g?.guild_name || '성소 수호 결의단';
      return `
        <div class="ss-holder-strip is-holder">
          <span>⚜ <strong>[${escapeHtml(gName)}]</strong> 성소 수호 결의단 자격 확인 — 성소 방어전 및 지하 비밀 던전 출정이 허용됩니다.</span>
        </div>
      `;
    }
    const reason = g?.has_guild
      ? `[${g.guild_name || '소속 결의단'}] 결의단이 현재 결의의 성소를 점령하고 있지 않습니다. 4시간 주기 성소 각인전에서 승리해 각인의 제단을 점령하면 전용 방어전과 지하 비밀 던전이 개방됩니다.`
      : '결의단에 가입하고 성소 각인전에서 [결의의 성소]를 점령한 수호 결의단원만 출정할 수 있습니다. (직전 방어전 미수령 정산은 수령 기한 내 수령 가능)';
    return `
      <div class="ss-holder-strip is-locked">
        <span>🔒 ${escapeHtml(reason)}</span>
      </div>
    `;
  }

  function buildBannerHtml(sg) {
    const { win, srv } = resolveLiveWindow(sg);
    const raider = win.raider;
    const poolHp = Number(srv?.pool_hp || win.poolHp);
    const poolDmg = Math.min(poolHp, Number(srv?.pool_damage || 0));
    const pct = Math.max(0, Math.min(100, (poolDmg / Math.max(1, poolHp)) * 100));
    const success = poolDmg >= poolHp;
    const participants = Number(srv?.participants || 0);
    const isLocal = sg.status?.source === 'local';

    return `
      <div class="wb-banner ss-banner" style="--wb-color:${escapeHtml(raider.color)};">
        <div class="wb-banner-head">
          <div class="wb-banner-title">
            <span class="wb-badge">${escapeHtml(raider.badge)}</span>
            <strong>⚜ ${escapeHtml(raider.name)}</strong>
            <em>${escapeHtml(raider.title)}</em>
          </div>
          <span class="pt-wk-timer" data-ss-timer="true">습격 종료까지 ${escapeHtml(formatSiegeRemaining(win.remainingSec))}</span>
        </div>
        <div class="wb-pool-wrap" title="같은 결의단원들의 이번 습격 창 누적 피해 합계">
          <div class="wb-pool-bar ${success ? 'is-defeated' : ''}">
            <div class="wb-pool-fill" style="width:${pct.toFixed(2)}%;"></div>
            <span class="wb-pool-text">${success ? '✔ 성소 방어 성공' : '결의단 공유 방벽'} ${escapeHtml(formatSiegeDamage(poolDmg))} / ${escapeHtml(formatSiegeDamage(poolHp))} (${pct.toFixed(1)}%)</span>
          </div>
          <div class="wb-pool-sub">참여 단원 ${participants}명${isLocal ? ' · 오프라인 로컬 집계' : ''} · 습격 ${escapeHtml(formatClockKst(win.startsAtMs))} ~ ${escapeHtml(formatClockKst(win.endsAtMs))} (KST) · 1시간마다 3종 공허 습격대장이 순환 침공</div>
        </div>
      </div>
    `;
  }

  function buildMyStatsHtml(sg) {
    const { srv } = resolveLiveWindow(sg);
    const prog = sg.progress || {};
    const uc = sg.undercroft || { mask: 0, keys: 0 };
    const strikesLeft = sg.strikesLeft ?? SIEGE_DEFENSE_STRIKES_PER_WINDOW;
    const myDmg = Number(srv?.my_damage ?? 0);
    const myRank = Number(srv?.my_rank ?? 0);
    const clearedDailyCount = [0, 1, 2].filter((b) => ((uc.mask || 0) & (1 << b)) !== 0).length;

    return `
      <div class="arr-summary-grid">
        <div class="pt-summary-metric arr-metric-card">
          <span class="pt-sm-lbl">🛡 방어전 출정 잔여</span>
          <strong class="pt-sm-val ${strikesLeft > 0 ? 'arr-quota-ready' : 'arr-quota-empty'}">${strikesLeft} / ${SIEGE_DEFENSE_STRIKES_PER_WINDOW}회</strong>
          <span class="pt-sm-sub">내 피해 ${escapeHtml(formatSiegeDamage(myDmg))}${myRank > 0 ? ` · 결의단 ${myRank}위` : ''}</span>
        </div>
        <div class="pt-summary-metric arr-metric-card">
          <span class="pt-sm-lbl">🗝 지하 묘실 열쇠 · 오늘 진행</span>
          <strong class="pt-sm-val">열쇠 ${Number(uc.keys || 0)} / ${SIEGE_UNDERCROFT_MAX_KEYS}개 · 일일 ${clearedDailyCount}/3층</strong>
          <span class="pt-sm-sub" data-ss-day-timer="true">일일 초기화까지 ${escapeHtml(formatSiegeRemaining(sg.day?.remainingSec || 0))}</span>
        </div>
        <div class="pt-summary-metric arr-metric-card">
          <span class="pt-sm-lbl">🏆 통산 수호 전적</span>
          <strong class="pt-sm-val">방어 승리 ${Number(prog.defensesWon || 0)}회 · 지하 격파 ${Number(prog.clears || 0)}회</strong>
          <span class="pt-sm-sub">심층 통치자 ${Number(prog.deepClears || 0)}회 · 결의단 MVP ${Number(prog.mvps || 0)}회</span>
        </div>
      </div>
    `;
  }

  function buildLastResultHtml(sg) {
    const res = sg.lastResult;
    const settle = sg.lastSettlement;
    let html = '';
    if (res && res.outcome === 'settled') {
      const rewParts = [`+${Number(res.rewardCur || 0).toLocaleString()} 뎅`];
      for (const it of res.rewardItems || []) {
        rewParts.push(`${resolveItemName(it.item_id || it.itemId)} +${it.qty}`);
      }
      if (res.mode === 'undercroft') {
        html += `
          <div class="pt-last-result-banner is-victory">
            <div class="pt-lrb-main">
              <strong>🕯 지하 비밀 던전 ${Number(res.floor || 1)}층 격파 — ${escapeHtml(res.floorName || res.targetName || '')}</strong>
              <span>획득: ${escapeHtml(rewParts.join(' / '))}${res.itemsSkipped ? ' (가방 부족으로 재료 생략)' : ''}${Number(res.floor) === 4 ? ` · 남은 열쇠 ${Number(res.keys || 0)}개` : ''}</span>
            </div>
          </div>
        `;
      } else {
        html += `
          <div class="pt-last-result-banner is-victory">
            <div class="pt-lrb-main">
              <strong>⚜ 성소 방어전 정산 완료 — ${escapeHtml(res.reasonLabel || '')}${res.successNow ? ' · 방어 성공!' : ''}</strong>
              <span>이번 피해 <strong>${escapeHtml(formatSiegeDamage(res.damage))}</strong>${res.clamped ? ' <em>[서버 보정]</em>' : ''} · 결의단 방벽 ${escapeHtml(formatSiegeDamage(res.poolDamage))} / ${escapeHtml(formatSiegeDamage(res.poolHp))} · 획득: ${escapeHtml(rewParts.join(' / '))}${res.itemsSkipped ? ' (가방 부족으로 재료 생략)' : ''}</span>
            </div>
          </div>
        `;
      }
    } else if (res && res.outcome === 'failed') {
      html += `
        <div class="pt-last-result-banner is-defeat">
          <div class="pt-lrb-main">
            <strong>🕯 지하 던전 ${Number(res.floor || 1)}층 도전 실패 (${escapeHtml(res.reasonLabel || '')})</strong>
            <span>일일 횟수 및 열쇠는 차감되지 않았습니다. 정비를 마치고 다시 출정하세요.</span>
          </div>
        </div>
      `;
    } else if (res && res.outcome === 'no_damage') {
      html += `
        <div class="pt-last-result-banner is-defeat">
          <div class="pt-lrb-main">
            <strong>🛡 방어전 종료 (${escapeHtml(res.reasonLabel || '')})</strong>
            <span>누적 피해가 없어 출정 횟수가 차감되지 않았습니다.</span>
          </div>
        </div>
      `;
    } else if (res && res.outcome === 'error') {
      html += `
        <div class="pt-last-result-banner is-defeat">
          <div class="pt-lrb-main">
            <strong>⚠ 정산 실패</strong>
            <span>${escapeHtml(res.error || '')}</span>
          </div>
        </div>
      `;
    }
    if (settle && settle.outcome === 'claimed') {
      const parts = [`+${Number(settle.rewardCur || 0).toLocaleString()} 뎅`];
      for (const it of settle.rewardItems || []) {
        parts.push(`${resolveItemName(it.item_id || it.itemId)} +${it.qty}`);
      }
      if (Number(settle.rewardKeys || 0) > 0) {
        parts.push(`지하 묘실 열쇠 +${Number(settle.rewardKeys)}`);
      }
      html += `
        <div class="pt-last-result-banner is-victory">
          <div class="pt-lrb-main">
            <strong>🎁 ${escapeHtml(settle.raiderName || '')} 방어전 정산 수령 (${settle.success ? '방어 성공' : '방어 실패'} · ${settle.rank > 0 ? `결의단 ${settle.rank}위` : '순위권 밖'})</strong>
            <span>내 피해 ${escapeHtml(formatSiegeDamage(settle.damage))} · 획득: ${escapeHtml(parts.join(' / '))}</span>
          </div>
        </div>
      `;
    } else if (settle && settle.outcome === 'error') {
      html += `
        <div class="pt-last-result-banner is-defeat">
          <div class="pt-lrb-main">
            <strong>⚠ 정산 수령 실패</strong>
            <span>${escapeHtml(settle.error || '')}</span>
          </div>
        </div>
      `;
    }
    return html;
  }

  function buildTabsHtml(sg) {
    const uc = sg.undercroft || { keys: 0 };
    return `
      <div class="ss-tab-bar" role="tablist">
        <button type="button" class="btn-classic ss-tab-btn ${activeTab === 'defense' ? 'gold is-active' : ''}" data-ss-tab="defense">
          ⚜ 성소 방어전 (1시간 습격 · 결의단 공유 방벽)
        </button>
        <button type="button" class="btn-classic ss-tab-btn ${activeTab === 'undercroft' ? 'gold is-active' : ''}" data-ss-tab="undercroft">
          🕯 성소 지하 비밀 던전 (1~4층 · 열쇠 ${Number(uc.keys || 0)}/${SIEGE_UNDERCROFT_MAX_KEYS})
        </button>
      </div>
    `;
  }

  function buildDefenseLeftHtml(st, sg) {
    const { win } = resolveLiveWindow(sg);
    const raider = win.raider;
    const player = st?.player;
    const entry = sg.evaluateEntry?.('defense', 0);
    const inSafeTown = isSiegeSafeEntryMap(player?.mapId, GameData.MAPS);
    const playerLv = Math.max(1, Math.floor(Number(player?.level || 1)));
    const shackled = Number(st?.actorState?.sanctuaryShackleTimer || 0) > 0;
    const strikesLeft = sg.strikesLeft ?? 0;

    const patternsHtml = (raider.patterns || [])
      .map(
        (pat) => `
          <div class="pt-pattern-row">
            <strong>⚠ ${escapeHtml(pat.name)}</strong>
            <span>${escapeHtml(formatPatternShapeLabel(pat.shape))}${pat.multiCount > 1 ? ` (${pat.multiCount}분화구 동시 폭발)` : ''} · 예고 ${pat.windupSec}초 · 배율 ${Math.round((pat.damageMultiplier || 1.9) * 100)}%</span>
          </div>
        `
      )
      .join('');

    const tagsHtml = (raider.tags || [])
      .map((tag) => `<span class="pt-tag-chip">[${escapeHtml(MONSTER_TAG_LABELS[tag] || tag)}]</span>`)
      .join(' ');

    const strikeRew = SIEGE_DEFENSE_STRIKE_REWARD;
    const strikeChips = [
      `<span class="pt-reward-chip is-cronia">💰 <strong>피해 10% 뎅 (${strikeRew.croniaMin.toLocaleString()}~${strikeRew.croniaMax.toLocaleString()})</strong></span>`,
      ...strikeRew.firstStrikeItems.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound))
    ].join('');

    const setRew = SIEGE_DEFENSE_SETTLEMENT_REWARD;
    const defeatChips = [
      `<span class="pt-reward-chip is-cronia">💰 <strong>+${setRew.successCronia.toLocaleString()} 뎅</strong></span>`,
      `<span class="pt-reward-chip is-cronia">🗝 <strong>지하 묘실 열쇠 +${setRew.successKeys}</strong></span>`,
      ...raider.defeatItems.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound))
    ].join('');

    const rankRows = setRew.rankTiers
      .map(
        (t) => `
          <div class="arr-reward-tier-block">
            <div class="arr-ctc-title">🏅 ${escapeHtml(t.label)}</div>
            <div class="arr-reward-stack">
              <span class="pt-reward-chip is-cronia">💰 <strong>+${t.cronia.toLocaleString()} 뎅</strong></span>
              ${t.items.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound)).join('')}
            </div>
          </div>
        `
      )
      .join('');

    let ctaHtml = '';
    if (playerLv < SANCTUARY_SIEGE_MIN_LEVEL) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 Lv.${SANCTUARY_SIEGE_MIN_LEVEL} 이상 영웅부터 출정 가능 (현재 Lv.${playerLv})</button>`;
    } else if (!sg.isHolder) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 성소 수호 결의단 단원 전용 콘텐츠입니다</button>`;
    } else if (strikesLeft <= 0) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>⏳ 이번 습격 창의 출정 ${SIEGE_DEFENSE_STRIKES_PER_WINDOW}회를 모두 사용했습니다 — 다음 습격 대기</button>`;
    } else if (shackled) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>⛓ 성소 속박 해제 후 출정 가능</button>`;
    } else if (!inSafeTown) {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" data-ss-go-town="true">
          🌀 [속삭임 섬] 안전지대로 이동 후 방어전 출정하기
        </button>
      `;
    } else {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" id="btnStartSanctuaryDefense" ${actionBusy || (entry && !entry.ok) ? 'disabled' : ''}>
          ⚜ 성소 방어전 출정 (${SIEGE_DEFENSE_STRIKE_SEC}초 · 잔여 ${strikesLeft}회 · HP·MP 100% 회복 시작)
        </button>
      `;
    }

    return `
      <div class="wb-strike-card">
        <div class="pt-detail-head">
          <strong style="color:${escapeHtml(raider.color)};">${escapeHtml(raider.name)}</strong>
          <span>${escapeHtml(raider.subtitle)}</span>
        </div>
        <div class="pt-meta-line">강습 체력바 <strong>${SIEGE_DEFENSE_STRIKE_HP.toLocaleString()}</strong> · Lv.${raider.level} · 공격 ${raider.atk.toLocaleString()} · 방어 ${raider.def.toLocaleString()} ${tagsHtml}</div>
        <div class="pt-pattern-list">${patternsHtml}</div>
        <div class="arr-coop-table-card">
          <div class="arr-ctc-title">🎁 방어전 즉시 참여 보상 (1회당)</div>
          <div class="arr-reward-stack">${strikeChips}</div>
        </div>
        <div class="arr-coop-table-card">
          <div class="arr-ctc-title">🏆 습격 종료 후 정산 보상 — 방어 성공 시 (방벽 기여도 5% 이상)</div>
          <div class="arr-reward-stack">${defeatChips}</div>
          ${rankRows}
          <div class="pt-sm-sub">방어 실패 시 위로금 +${setRew.failConsolationCronia.toLocaleString()} 뎅만 지급 · 종료 후 1시간 이내 1회 수령</div>
        </div>
        ${ctaHtml}
      </div>
    `;
  }

  function buildPreviousHtml(sg) {
    const prev = sg.status?.previous || null;
    if (!prev) {
      return `<div class="wb-prev-card is-empty">직전 습격 기록이 없습니다.</div>`;
    }
    const preview = prev.preview || null;
    const claimable = Boolean(prev.claimable);
    const prevPct = Math.max(
      0,
      Math.min(100, (Number(prev.pool_damage || 0) / Math.max(1, Number(prev.pool_hp || 1))) * 100)
    );
    const keyChip =
      claimable && preview && Number(preview.reward_keys || 0) > 0
        ? `<span class="pt-reward-chip is-cronia">🗝 <strong>지하 묘실 열쇠 +${Number(preview.reward_keys)}</strong></span>`
        : '';
    const previewHtml =
      claimable && preview
        ? `
          <div class="arr-reward-stack">
            <span class="pt-reward-chip is-cronia">💰 <strong>+${Number(preview.reward_cur || 0).toLocaleString()} 뎅</strong></span>
            ${keyChip}
            ${rewardItemsToChips(preview.reward_items)}
          </div>
          <div class="pt-sm-sub">${preview.eligible ? `${preview.success ? '방어 성공 정산' : '방어 실패 위로금'}${preview.rank > 0 ? ` · 결의단 피해 ${preview.rank}위` : ''}` : '방벽 기여도 5% 미만 — 정산 보상 없음'}</div>
        `
        : '';
    const ctaHtml = claimable
      ? `<button type="button" class="btn-classic gold pt-btn-compact" id="btnClaimSanctuarySiege" ${actionBusy ? 'disabled' : ''}>🎁 직전 방어전 정산 수령</button>`
      : `<span class="pt-sm-sub">${prev.settled ? '✔ 정산 수령 완료' : Number(prev.my_damage || 0) > 0 ? '수령 기한 경과' : '참여 기록 없음'}</span>`;

    return `
      <div class="wb-prev-card">
        <div class="wb-prev-head">
          <strong>📜 직전 습격 — ${escapeHtml(prev.raider_name || '')}</strong>
          <span class="${prev.success ? 'wb-defeated' : 'wb-survived'}">${prev.success ? '✔ 방어 성공' : '✖ 방어 실패'}</span>
        </div>
        <div class="wb-pool-bar is-mini ${prev.success ? 'is-defeated' : ''}">
          <div class="wb-pool-fill" style="width:${prevPct.toFixed(2)}%;"></div>
          <span class="wb-pool-text">${escapeHtml(formatSiegeDamage(prev.pool_damage || 0))} / ${escapeHtml(formatSiegeDamage(prev.pool_hp || 0))}</span>
        </div>
        <div class="pt-sm-sub">내 피해 <strong>${escapeHtml(formatSiegeDamage(prev.my_damage || 0))}</strong> · 참여 단원 ${Number(prev.participants || 0)}명</div>
        ${previewHtml}
        ${ctaHtml}
      </div>
    `;
  }

  function buildRankingHtml(st, sg) {
    const rankings = sg.status?.rankings || [];
    const myName = st?.player?.nickname || '';
    const gName = sg.status?.guild?.guild_name || '소속 결의단';
    const rowsHtml = rankings.length
      ? rankings
          .map((r, i) => {
            const rank = Number(r.rank || i + 1);
            const medal = rank === 1 ? '👑 1위' : rank === 2 ? '🥈 2위' : rank === 3 ? '🥉 3위' : `${rank}위`;
            const clsName = GameData.CLASSES?.[r.class_id]?.name || r.class_id || '모험가';
            const isMe = Boolean(myName && r.nickname === myName);
            return `
              <tr class="${isMe ? 'me-row' : ''}">
                <td><strong>${medal}</strong></td>
                <td style="color:#fff6dc; font-weight:700;">${escapeHtml(r.nickname || '')}</td>
                <td>${escapeHtml(clsName)}</td>
                <td>Lv.${Number(r.level || 1)}</td>
                <td style="color:#fbbf24; font-weight:800;">💥 ${escapeHtml(formatSiegeDamage(r.damage || 0))}</td>
              </tr>
            `;
          })
          .join('')
      : `<tr><td colspan="5" style="text-align:center; color:#94a3b8;">${loading ? '조회 중...' : '이번 습격 창에 참여한 결의단원이 아직 없습니다.'}</td></tr>`;

    return `
      <div class="pt-ranking-pane">
        <div class="inv-gold-bar">
          <span>⚜ <strong>[${escapeHtml(gName)}]</strong> 이번 습격 창 방어 기여도 (상위 10위)</span>
          <button type="button" class="btn-classic pt-btn-compact" id="btnRefreshSanctuarySiege" ${loading ? 'disabled' : ''}>
            ${loading ? '조회 중...' : '🔄 현황 새로고침'}
          </button>
        </div>
        <div class="ranking-table-wrap">
          <table class="ranking-table">
            <thead>
              <tr><th>순위</th><th>단원명</th><th>직업</th><th>레벨</th><th>누적 피해</th></tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function buildRotationHtml() {
    const base = resolveSiegeWindow(Date.now());
    const items = [];
    for (let i = 1; i <= SIEGE_DEFENSE_RAIDER_COUNT; i += 1) {
      const w = resolveSiegeWindow(base.startsAtMs + i * SIEGE_DEFENSE_WINDOW_MS);
      items.push(`
        <div class="wb-rot-item" style="--wb-color:${escapeHtml(w.raider.color)};">
          <span>${escapeHtml(formatClockKst(w.startsAtMs))} (KST)</span>
          <strong>${escapeHtml(w.raider.name)}</strong>
        </div>
      `);
    }
    return `
      <div class="wb-rotation">
        <div class="arr-ctc-title">🗓 다음 습격 순환 예고</div>
        <div class="wb-rot-list">${items.join('')}</div>
      </div>
    `;
  }

  function buildUndercroftFloorListHtml(sg) {
    const uc = sg.undercroft || { keys: 0, floors: [] };
    const rows = SIEGE_UNDERCROFT_FLOORS.map((spec, idx) => {
      const stRow = uc.floors?.[idx] || { floor: spec.floor, cleared: false, unlocked: spec.floor === 1, available: spec.floor === 1 };
      const isSel = selectedFloor === spec.floor;
      const statusBadge = spec.needsKey
        ? stRow.available
          ? `🗝 열쇠 출정 가능 (보유 ${uc.keys}개)`
          : (uc.mask || 0) !== 7
            ? '🔒 1~3층 격파 필요'
            : '🗝 열쇠 부족 (방어전 보상)'
        : stRow.cleared
          ? '✔ 오늘 격파 완료'
          : stRow.unlocked
            ? '⚔ 도전 가능'
            : `🔒 ${spec.floor - 1}층 선행`;
      return `
        <button type="button" class="ss-floor-card ${isSel ? 'is-selected' : ''} ${stRow.cleared ? 'is-cleared' : ''}" data-ss-floor="${spec.floor}" style="--ss-floor-color:${escapeHtml(spec.color)};">
          <div class="ss-fc-head">
            <span class="ss-fc-num">${spec.needsKey ? '심층 4층 (열쇠)' : `지하 ${spec.floor}층`}</span>
            <span class="ss-fc-state">${escapeHtml(statusBadge)}</span>
          </div>
          <strong class="ss-fc-name">${escapeHtml(spec.name)}</strong>
          <span class="ss-fc-meta">HP ${spec.hp.toLocaleString()} · 제한 ${spec.timeSec}초 · 보상 +${spec.rewardCronia.toLocaleString()} 뎅</span>
        </button>
      `;
    }).join('');

    return `
      <div class="ss-floor-list">
        <div class="inv-gold-bar">
          <span>🕯 성소 지하 비밀 던전 (1~3층 일일 1회 · 4층 열쇠 소모 무제한)</span>
          <button type="button" class="btn-classic pt-btn-compact" id="btnRefreshSanctuarySiege" ${loading ? 'disabled' : ''}>
            ${loading ? '조회 중...' : '🔄 새로고침'}
          </button>
        </div>
        ${rows}
      </div>
    `;
  }

  function buildUndercroftDetailHtml(st, sg) {
    const spec = SIEGE_UNDERCROFT_FLOORS[Math.max(0, Math.min(3, selectedFloor - 1))];
    const uc = sg.undercroft || { mask: 0, keys: 0, floors: [] };
    const stRow = uc.floors?.[spec.floor - 1] || { cleared: false, unlocked: spec.floor === 1, available: spec.floor === 1 };
    const player = st?.player;
    const inSafeTown = isSiegeSafeEntryMap(player?.mapId, GameData.MAPS);
    const playerLv = Math.max(1, Math.floor(Number(player?.level || 1)));
    const shackled = Number(st?.actorState?.sanctuaryShackleTimer || 0) > 0;
    const entry = sg.evaluateEntry?.('undercroft', spec.floor);

    const patternsHtml = (spec.patterns || [])
      .map(
        (pat) => `
          <div class="pt-pattern-row">
            <strong>⚠ ${escapeHtml(pat.name)}</strong>
            <span>${escapeHtml(formatPatternShapeLabel(pat.shape))}${pat.multiCount > 1 ? ` (${pat.multiCount}분화구 동시 폭발)` : ''} · 예고 ${pat.windupSec}초 · 배율 ${Math.round((pat.damageMultiplier || 1.9) * 100)}%</span>
          </div>
        `
      )
      .join('');

    const tagsHtml = (spec.tags || [])
      .map((tag) => `<span class="pt-tag-chip">[${escapeHtml(MONSTER_TAG_LABELS[tag] || tag)}]</span>`)
      .join(' ');

    const rewChips = [
      `<span class="pt-reward-chip is-cronia">💰 <strong>+${spec.rewardCronia.toLocaleString()} 뎅</strong></span>`,
      ...spec.rewardItems.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound))
    ].join('');

    let ctaHtml = '';
    if (playerLv < SANCTUARY_SIEGE_MIN_LEVEL) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 Lv.${SANCTUARY_SIEGE_MIN_LEVEL} 이상 영웅부터 출정 가능</button>`;
    } else if (!sg.isHolder) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 성소 수호 결의단 단원 전용 던전입니다</button>`;
    } else if (!spec.needsKey && stRow.cleared) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>✔ 오늘 이미 격파한 층입니다 (UTC 자정 초기화)</button>`;
    } else if (!stRow.unlocked) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 ${spec.needsKey ? ((uc.mask || 0) !== 7 ? '오늘 1~3층을 먼저 모두 격파하세요' : '지하 묘실 열쇠가 필요합니다 (성소 방어전 성공 보상)') : `지하 ${spec.floor - 1}층을 먼저 격파하세요`}</button>`;
    } else if (shackled) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>⛓ 성소 속박 해제 후 출정 가능</button>`;
    } else if (!inSafeTown) {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" data-ss-go-town="true">
          🌀 [속삭임 섬] 안전지대로 이동 후 지하 던전 입장하기
        </button>
      `;
    } else {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" id="btnStartUndercroft" data-floor="${spec.floor}" ${actionBusy || (entry && !entry.ok) ? 'disabled' : ''}>
          🕯 지하 ${spec.floor}층 출정 (${spec.timeSec}초${spec.needsKey ? ' · 격파 시 열쇠 1개 소모' : ' · 실패 시 차감 없음'})
        </button>
      `;
    }

    return `
      <div class="wb-strike-card">
        <div class="pt-detail-head">
          <strong style="color:${escapeHtml(spec.color)};">${escapeHtml(spec.name)}</strong>
          <span>${escapeHtml(spec.subtitle)}</span>
        </div>
        <div class="pt-meta-line">수문장 HP <strong>${spec.hp.toLocaleString()}</strong> · 제한시간 <strong>${spec.timeSec}초</strong> · Lv.${spec.level} · 공격 ${spec.atk.toLocaleString()} · 방어 ${spec.def.toLocaleString()} ${tagsHtml}</div>
        <div class="pt-pattern-list">${patternsHtml}</div>
        <div class="arr-coop-table-card">
          <div class="arr-ctc-title">🎁 격파 완료 보상 ${spec.needsKey ? '(격파 성공 시 열쇠 1개 차감 · 실패/포기 시 열쇠 보존)' : '(일일 1회 · 실패/포기 시 페널티 및 소모 0)'}</div>
          <div class="arr-reward-stack">${rewChips}</div>
        </div>
        ${ctaHtml}
      </div>
    `;
  }

  function bindEvents(container) {
    container.querySelectorAll('[data-ss-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-ss-tab');
        if (nextTab === 'defense' || nextTab === 'undercroft') {
          activeTab = nextTab;
          feedback = null;
          render(container);
        }
      });
    });

    container.querySelectorAll('[data-ss-floor]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fl = Math.max(1, Math.min(4, Math.floor(Number(btn.getAttribute('data-ss-floor')) || 1)));
        selectedFloor = fl;
        render(container);
      });
    });

    const btnDef = container.querySelector('#btnStartSanctuaryDefense');
    if (btnDef) {
      btnDef.addEventListener('click', () => {
        if (actionBusy) return;
        const res = startSiege?.({ mode: 'defense' });
        if (!res?.ok) {
          feedback = { tone: 'err', text: res?.error || '성소 방어전 출정에 실패했습니다.' };
          render(container);
          return;
        }
        onCloseModal?.();
      });
    }

    const btnUc = container.querySelector('#btnStartUndercroft');
    if (btnUc) {
      btnUc.addEventListener('click', () => {
        if (actionBusy) return;
        const fl = Math.max(1, Math.min(4, Math.floor(Number(btnUc.getAttribute('data-floor')) || selectedFloor)));
        const res = startSiege?.({ mode: 'undercroft', floor: fl });
        if (!res?.ok) {
          feedback = { tone: 'err', text: res?.error || '성소 지하 던전 출정에 실패했습니다.' };
          render(container);
          return;
        }
        onCloseModal?.();
      });
    }

    container.querySelectorAll('[data-ss-go-town]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onEnterSafeTown?.();
        feedback = { tone: 'ok', text: '[속삭임 섬]에 도착했습니다. 이제 출정할 수 있습니다!' };
        render(container);
      });
    });

    const btnClaim = container.querySelector('#btnClaimSanctuarySiege');
    if (btnClaim) {
      btnClaim.addEventListener('click', async () => {
        if (actionBusy) return;
        actionBusy = true;
        render(container);
        try {
          const res = await Promise.resolve(claimSettlement?.());
          feedback = res?.ok
            ? { tone: 'ok', text: '직전 성소 방어전 정산 보상을 수령했습니다.' }
            : { tone: 'err', text: res?.error || '정산 수령에 실패했습니다.' };
        } catch (_) {
          feedback = { tone: 'err', text: '정산 수령 중 오류가 발생했습니다.' };
        } finally {
          actionBusy = false;
        }
        await refreshFromServer(container, { silent: true });
      });
    }

    const btnRefresh = container.querySelector('#btnRefreshSanctuarySiege');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => {
        refreshFromServer(container, { silent: false }).catch(() => {});
      });
    }
  }

  function render(container) {
    if (!container) return;
    activeContainer = container;
    const st = getState?.() || {};
    const sg = getSanctuarySiegeState?.() || {
      progress: {},
      isHolder: false,
      strikesLeft: SIEGE_DEFENSE_STRIKES_PER_WINDOW,
      undercroft: { mask: 0, keys: 0, floors: [] },
      status: null,
      lastResult: null,
      lastSettlement: null
    };

    const feedbackHtml = feedback
      ? `<div class="pt-feedback-bar tone-${escapeHtml(feedback.tone)}">${escapeHtml(feedback.text)}</div>`
      : '';

    const split = isSplitActive();
    const wrapClass = split ? `${MODAL_SPLIT_CLASSES.grid} pt-split-grid` : 'pt-stacked-grid';
    const leftClass = split
      ? `${MODAL_SPLIT_CLASSES.pane} ${MODAL_SPLIT_CLASSES.leftPane} pt-left-pane`
      : 'pt-left-pane';
    const rightClass = split
      ? `${MODAL_SPLIT_CLASSES.pane} ${MODAL_SPLIT_CLASSES.rightPane} pt-right-pane`
      : 'pt-right-pane';

    const panesHtml =
      activeTab === 'undercroft'
        ? `
          <div class="${leftClass}">
            ${buildUndercroftFloorListHtml(sg)}
          </div>
          <div class="${rightClass}">
            ${buildUndercroftDetailHtml(st, sg)}
          </div>
        `
        : `
          <div class="${leftClass}">
            ${buildDefenseLeftHtml(st, sg)}
          </div>
          <div class="${rightClass}">
            ${buildPreviousHtml(sg)}
            ${buildRankingHtml(st, sg)}
            ${buildRotationHtml()}
          </div>
        `;

    const prevRoot = container.querySelector?.('.sanctuary-siege-root');
    const prevScrollTop = prevRoot ? Number(prevRoot.scrollTop) || 0 : 0;

    container.innerHTML = `
      <div class="proof-tower-root abyss-rift-root world-boss-root sanctuary-siege-root" data-sanctuary-siege-modal="true">
        ${buildHolderNoticeHtml(sg)}
        ${buildBannerHtml(sg)}
        ${buildMyStatsHtml(sg)}
        ${buildLastResultHtml(sg)}
        ${feedbackHtml}
        ${buildTabsHtml(sg)}
        <div class="${wrapClass}">
          ${panesHtml}
        </div>
      </div>
    `;
    mountAllIcons(container);
    bindEvents(container);
    if (prevScrollTop > 0) {
      const nextRoot = container.querySelector?.('.sanctuary-siege-root');
      if (nextRoot) nextRoot.scrollTop = prevScrollTop;
    }
  }

  return {
    openWithContext,
    close,
    isBusy,
    getLiveSignature,
    patchLiveValues,
    render,
    refreshFromServer
  };
}
