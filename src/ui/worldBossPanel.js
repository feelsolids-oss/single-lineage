/* ==========================================================================
   worldBossPanel.js - [Phase C37] 월드 보스 '공허 침공' UI 컨트롤러
   - 다크 판타지 32색 팔레트 고가독성 모달 + 1초 타이머 깜빡임 없는 patchLiveValues 인플레이스 갱신
   - 섹션 구성:
     * 강림 배너: 현재 월드 보스 · 강림 종료까지 남은 시간 · 서버 공유 체력풀 게이지 · 격파 여부
     * 내 강습 현황: 강습 잔여 횟수 · 이번 창 누적 피해 · 현재 순위 · 최고 단일 강습 · 통산 격파 참여/상위 3위 횟수
     * 강습 출정: 보스 패턴 요약 · 즉시 참여 보상 · 종료 후 정산 보상 미리보기
     * 직전 강림 정산: 격파 여부 · 내 피해 · 정산 수령(종료 후 2시간 한정)
     * 이번 창 피해 랭킹 (상위 10위, GM 제외) · 다음 강림 순환 예고
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { mountPixelIconInElement } from '../gfx/uiAtlas.js';
import { MODAL_SPLIT_CLASSES } from './layoutMode.js';
import { MONSTER_TAG_LABELS } from '../core/rules.js';
import {
  WORLD_BOSSES,
  WORLD_BOSS_BOSS_COUNT,
  WORLD_BOSS_STRIKE_HP,
  WORLD_BOSS_STRIKE_SEC,
  WORLD_BOSS_STRIKES_PER_WINDOW,
  WORLD_BOSS_MIN_LEVEL,
  WORLD_BOSS_STRIKE_REWARD,
  WORLD_BOSS_SETTLEMENT_REWARD,
  WORLD_BOSS_WINDOW_MS,
  resolveWorldBossWindow,
  isWorldBossSafeEntryMap,
  formatWorldBossDamage,
  formatWorldBossRemaining
} from '../core/worldBoss.js';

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

export function createWorldBossPanelController({
  getState,
  getLayoutState,
  getWorldBossState,
  fetchStatus,
  startStrike,
  claimSettlement,
  onCloseModal,
  onEnterSafeTown
} = {}) {
  let actionBusy = false;
  let loading = false;
  let feedback = null; // { tone: 'ok' | 'warn' | 'err', text: string }
  let activeContainer = null;

  function openWithContext() {
    feedback = null;
  }

  function close() {
    activeContainer = null;
    actionBusy = false;
    loading = false;
  }

  function isBusy() {
    return Boolean(actionBusy || loading);
  }

  function resolveLiveWindow(wb) {
    const win = resolveWorldBossWindow(Date.now());
    const srv = wb?.status?.window || null;
    // 서버 창 정보가 현재 창과 일치할 때만 서버 수치를 사용하고, 창이 넘어가면 로컬 결정론 값으로 즉시 전환한다.
    const sameWindow = Boolean(srv && Number(srv.window_idx) === win.windowIdx);
    return { win, srv: sameWindow ? srv : null };
  }

  function getLiveSignature() {
    const st = getState?.() || {};
    const wb = getWorldBossState?.() || {};
    const { win, srv } = resolveLiveWindow(wb);
    return [
      win.windowIdx,
      st.player?.level || 1,
      st.player?.mapId || '',
      wb.strikesLeft ?? 0,
      wb.claim?.claimable ? 1 : 0,
      srv?.pool_damage || 0,
      srv?.my_damage || 0,
      wb.lastResult?.atMs || 0,
      wb.lastSettlement?.atMs || 0,
      (wb.status?.rankings || []).length
    ].join('|');
  }

  function patchLiveValues(container = activeContainer) {
    if (!container) return;
    const win = resolveWorldBossWindow(Date.now());
    const timerEl = container.querySelector('[data-wb-timer]');
    if (timerEl) {
      timerEl.textContent = `강림 종료까지 ${formatWorldBossRemaining(win.remainingSec)}`;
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
        <span class="pt-reward-ico" data-wb-icon="${escapeHtml(itemId)}"></span>
        <span>${escapeHtml(name)} <strong>+${Number(qty || 1).toLocaleString()}</strong>${bound ? ' <em>[귀속]</em>' : ''}</span>
      </span>
    `;
  }

  function mountAllIcons(root) {
    if (!root) return;
    root.querySelectorAll('[data-wb-icon]').forEach((el) => {
      const itemId = el.getAttribute('data-wb-icon');
      if (!itemId) return;
      mountPixelIconInElement(el, resolveItemIconKey(itemId), 18);
    });
  }

  function rewardItemsToChips(items = []) {
    return (items || [])
      .map((it) =>
        renderRewardChipHtml(it.item_id || it.itemId, it.qty, Boolean(it.bound))
      )
      .join('');
  }

  function buildLastResultHtml(wb) {
    const res = wb.lastResult;
    const settle = wb.lastSettlement;
    let html = '';
    if (res && res.outcome === 'settled') {
      const rewParts = [`+${Number(res.rewardCur || 0).toLocaleString()} 뎅`];
      for (const it of res.rewardItems || []) {
        rewParts.push(`${resolveItemName(it.item_id || it.itemId)} +${it.qty}`);
      }
      const auto = res.autoSettlement;
      const autoLine =
        auto && auto.applied
          ? ` · 직전 강림 자동 정산 +${Number(auto.reward_cur || 0).toLocaleString()} 뎅`
          : auto && auto.pending
            ? ' · 직전 강림 정산은 가방 정리 후 수동 수령'
            : '';
      html += `
        <div class="pt-last-result-banner is-victory">
          <div class="pt-lrb-main">
            <strong>🐉 강습 정산 완료 — ${escapeHtml(res.reasonLabel || '')}${res.defeatedNow ? ' · 월드 보스 격파!' : ''}</strong>
            <span>이번 강습 피해 <strong>${escapeHtml(formatWorldBossDamage(res.damage))}</strong>${res.clamped ? ' <em>[서버 보정]</em>' : ''} · 창 누적 ${escapeHtml(formatWorldBossDamage(res.myDamage))} · 공유 체력풀 ${escapeHtml(formatWorldBossDamage(res.poolDamage))} / ${escapeHtml(formatWorldBossDamage(res.poolHp))} · 획득: ${escapeHtml(rewParts.join(' / '))}${res.itemsSkipped ? ' (가방 부족으로 재료 생략)' : ''}${escapeHtml(autoLine)}</span>
          </div>
        </div>
      `;
    } else if (res && res.outcome === 'no_damage') {
      html += `
        <div class="pt-last-result-banner is-defeat">
          <div class="pt-lrb-main">
            <strong>🛡 강습 종료 (${escapeHtml(res.reasonLabel || '')})</strong>
            <span>누적 피해가 없어 강습 횟수가 차감되지 않았습니다.</span>
          </div>
        </div>
      `;
    } else if (res && res.outcome === 'error') {
      html += `
        <div class="pt-last-result-banner is-defeat">
          <div class="pt-lrb-main">
            <strong>⚠ 강습 정산 실패</strong>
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
      html += `
        <div class="pt-last-result-banner is-victory">
          <div class="pt-lrb-main">
            <strong>🎁 ${escapeHtml(settle.bossName || '')} 정산 수령 (${settle.defeated ? '격파' : '미격파'} · ${settle.rank > 0 ? `피해 ${settle.rank}위` : '순위권 밖'})</strong>
            <span>내 피해 ${escapeHtml(formatWorldBossDamage(settle.damage))} · 획득: ${escapeHtml(parts.join(' / '))}</span>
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

  function buildBannerHtml(wb) {
    const { win, srv } = resolveLiveWindow(wb);
    const boss = win.boss;
    const poolHp = Number(srv?.pool_hp || win.poolHp);
    const poolDmg = Math.min(poolHp, Number(srv?.pool_damage || 0));
    const pct = Math.max(0, Math.min(100, (poolDmg / Math.max(1, poolHp)) * 100));
    const defeated = poolDmg >= poolHp;
    const participants = Number(srv?.participants || 0);
    const isLocal = wb.status?.source === 'local';

    return `
      <div class="wb-banner" style="--wb-color:${escapeHtml(boss.color)};">
        <div class="wb-banner-head">
          <div class="wb-banner-title">
            <span class="wb-badge">${escapeHtml(boss.badge)}</span>
            <strong>🐉 ${escapeHtml(boss.name)}</strong>
            <em>${escapeHtml(boss.title)}</em>
          </div>
          <span class="pt-wk-timer" data-wb-timer="true">강림 종료까지 ${escapeHtml(formatWorldBossRemaining(win.remainingSec))}</span>
        </div>
        <div class="wb-pool-wrap" title="같은 월드 영웅들의 이번 강림 창 누적 피해 합계">
          <div class="wb-pool-bar ${defeated ? 'is-defeated' : ''}">
            <div class="wb-pool-fill" style="width:${pct.toFixed(2)}%;"></div>
            <span class="wb-pool-text">${defeated ? '✔ 격파 완료' : '서버 공유 체력풀'} ${escapeHtml(formatWorldBossDamage(poolDmg))} / ${escapeHtml(formatWorldBossDamage(poolHp))} (${pct.toFixed(1)}%)</span>
          </div>
          <div class="wb-pool-sub">참여 영웅 ${participants}명${isLocal ? ' · 오프라인 로컬 집계' : ''} · 강림 ${escapeHtml(formatClockKst(win.startsAtMs))} ~ ${escapeHtml(formatClockKst(win.endsAtMs))} (KST) · 2시간마다 4종 보스가 순환 강림</div>
        </div>
      </div>
    `;
  }

  function buildMyStatsHtml(wb) {
    const { srv } = resolveLiveWindow(wb);
    const prog = wb.progress || {};
    const strikesLeft = wb.strikesLeft ?? WORLD_BOSS_STRIKES_PER_WINDOW;
    const myDmg = Number(srv?.my_damage ?? 0);
    const myRank = Number(srv?.my_rank ?? 0);
    return `
      <div class="arr-summary-grid">
        <div class="pt-summary-metric arr-metric-card">
          <span class="pt-sm-lbl">⚔ 강습 잔여 횟수</span>
          <strong class="pt-sm-val ${strikesLeft > 0 ? 'arr-quota-ready' : 'arr-quota-empty'}">${strikesLeft} / ${WORLD_BOSS_STRIKES_PER_WINDOW}회</strong>
          <span class="pt-sm-sub">강림 창마다 초기화 · 사망·중단해도 누적 피해 정산</span>
        </div>
        <div class="pt-summary-metric arr-metric-card">
          <span class="pt-sm-lbl">💥 이번 창 내 누적 피해</span>
          <strong class="pt-sm-val">${escapeHtml(formatWorldBossDamage(myDmg))}</strong>
          <span class="pt-sm-sub">${myRank > 0 ? `현재 피해 ${myRank}위` : '순위 집계 전'} · 최고 단일 강습 ${escapeHtml(formatWorldBossDamage(prog.bestStrike || 0))}</span>
        </div>
        <div class="pt-summary-metric arr-metric-card">
          <span class="pt-sm-lbl">🏆 통산 전적</span>
          <strong class="pt-sm-val">격파 참여 ${Number(prog.kills || 0)}회 · 상위 3위 ${Number(prog.topRanks || 0)}회</strong>
          <span class="pt-sm-sub">총 강습 ${Number(prog.totalStrikes || 0)}회 · 누적 피해 ${escapeHtml(formatWorldBossDamage(prog.lifetimeDamage || 0))}</span>
        </div>
      </div>
    `;
  }

  function buildStrikeCardHtml(st, wb) {
    const { win } = resolveLiveWindow(wb);
    const boss = win.boss;
    const player = st?.player;
    const entry = wb.evaluateEntry?.();
    const inSafeTown = isWorldBossSafeEntryMap(player?.mapId, GameData.MAPS);
    const playerLv = Math.max(1, Math.floor(Number(player?.level || 1)));
    const shackled = Number(st?.actorState?.sanctuaryShackleTimer || 0) > 0;
    const strikesLeft = wb.strikesLeft ?? 0;

    const patternsHtml = (boss.patterns || [])
      .map(
        (pat) => `
          <div class="pt-pattern-row">
            <strong>⚠ ${escapeHtml(pat.name)}</strong>
            <span>${escapeHtml(formatPatternShapeLabel(pat.shape))}${pat.multiCount > 1 ? ` (${pat.multiCount}분화구 동시 폭발)` : ''} · 예고 ${pat.windupSec}초 · 배율 ${Math.round((pat.damageMultiplier || 1.8) * 100)}%</span>
          </div>
        `
      )
      .join('');

    const tagsHtml = (boss.tags || [])
      .map((tag) => `<span class="pt-tag-chip">[${escapeHtml(MONSTER_TAG_LABELS[tag] || tag)}]</span>`)
      .join(' ');

    const strikeRew = WORLD_BOSS_STRIKE_REWARD;
    const strikeChips = [
      `<span class="pt-reward-chip is-cronia">💰 <strong>피해 12% 뎅 (${strikeRew.croniaMin.toLocaleString()}~${strikeRew.croniaMax.toLocaleString()})</strong></span>`,
      ...strikeRew.firstStrikeItems.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound)),
      ...strikeRew.heavyStrikeItems.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound))
    ].join('');

    const setRew = WORLD_BOSS_SETTLEMENT_REWARD;
    const defeatChips = [
      `<span class="pt-reward-chip is-cronia">💰 <strong>+${setRew.defeatCronia.toLocaleString()} 뎅</strong></span>`,
      ...boss.defeatItems.map((it) => renderRewardChipHtml(it.itemId, it.qty, it.bound))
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
    if (playerLv < WORLD_BOSS_MIN_LEVEL) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>🔒 Lv.${WORLD_BOSS_MIN_LEVEL} 이상 영웅부터 강습 가능 (현재 Lv.${playerLv})</button>`;
    } else if (strikesLeft <= 0) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>⏳ 이번 강림 창의 강습 ${WORLD_BOSS_STRIKES_PER_WINDOW}회를 모두 사용했습니다 — 다음 강림 대기</button>`;
    } else if (shackled) {
      ctaHtml = `<button type="button" class="btn-classic pt-enter-btn" disabled>⛓ 성소 속박 해제 후 출정 가능</button>`;
    } else if (!inSafeTown) {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" id="btnWorldBossGoTown">
          🌀 [속삭임 섬] 안전지대로 이동 후 강습 출정하기
        </button>
      `;
    } else {
      ctaHtml = `
        <button type="button" class="btn-classic gold pt-enter-btn" id="btnStartWorldBossStrike" ${actionBusy || (entry && !entry.ok) ? 'disabled' : ''}>
          ⚔ 월드 보스 강습 출정 (${WORLD_BOSS_STRIKE_SEC}초 · 잔여 ${strikesLeft}회 · HP·MP 100% 회복 시작)
        </button>
      `;
    }

    return `
      <div class="wb-strike-card">
        <div class="pt-detail-head">
          <strong style="color:${escapeHtml(boss.color)};">${escapeHtml(boss.name)}</strong>
          <span>${escapeHtml(boss.subtitle)}</span>
        </div>
        <div class="pt-meta-line">강습 체력바 <strong>${WORLD_BOSS_STRIKE_HP.toLocaleString()}</strong> · Lv.${boss.level} · 공격 ${boss.atk.toLocaleString()} · 방어 ${boss.def.toLocaleString()} ${tagsHtml}</div>
        <div class="pt-pattern-list">${patternsHtml}</div>
        <div class="arr-coop-table-card">
          <div class="arr-ctc-title">🎁 강습 즉시 참여 보상 (1회당)</div>
          <div class="arr-reward-stack">${strikeChips}</div>
        </div>
        <div class="arr-coop-table-card">
          <div class="arr-ctc-title">🏆 종료 후 정산 보상 — 격파 시 전원 (기여도 1% 이상)</div>
          <div class="arr-reward-stack">${defeatChips}</div>
          ${rankRows}
          <div class="pt-sm-sub">미격파 시 피해 순위 뎅 보너스의 50%만 지급 · 정산은 종료 후 2시간 이내 1회 수령 (다음 강습 시 자동 정산)</div>
        </div>
        ${ctaHtml}
      </div>
    `;
  }

  function buildPreviousHtml(wb) {
    const prev = wb.status?.previous || null;
    if (!prev) {
      return `<div class="wb-prev-card is-empty">직전 강림 기록이 없습니다.</div>`;
    }
    const preview = prev.preview || null;
    const claimable = Boolean(prev.claimable);
    const prevPct = Math.max(
      0,
      Math.min(100, (Number(prev.pool_damage || 0) / Math.max(1, Number(prev.pool_hp || 1))) * 100)
    );
    const previewHtml =
      claimable && preview
        ? `
          <div class="arr-reward-stack">
            <span class="pt-reward-chip is-cronia">💰 <strong>+${Number(preview.reward_cur || 0).toLocaleString()} 뎅</strong></span>
            ${rewardItemsToChips(preview.reward_items)}
          </div>
          <div class="pt-sm-sub">${preview.eligible ? `${preview.defeated ? '격파 정산' : '미격파 정산'}${preview.rank > 0 ? ` · 예상 피해 ${preview.rank}위` : ''}` : '기여도 1% 미만 — 정산 보상 없음'}</div>
        `
        : '';
    const ctaHtml = claimable
      ? `<button type="button" class="btn-classic gold pt-btn-compact" id="btnClaimWorldBoss" ${actionBusy ? 'disabled' : ''}>🎁 직전 강림 정산 수령</button>`
      : `<span class="pt-sm-sub">${prev.settled ? '✔ 정산 수령 완료' : Number(prev.my_damage || 0) > 0 ? '수령 기한 경과' : '참여 기록 없음'}</span>`;
    return `
      <div class="wb-prev-card">
        <div class="wb-prev-head">
          <strong>📜 직전 강림 — ${escapeHtml(prev.boss_name || '')}</strong>
          <span class="${prev.defeated ? 'wb-defeated' : 'wb-survived'}">${prev.defeated ? '✔ 격파' : '✖ 미격파'}</span>
        </div>
        <div class="wb-pool-bar is-mini ${prev.defeated ? 'is-defeated' : ''}">
          <div class="wb-pool-fill" style="width:${prevPct.toFixed(2)}%;"></div>
          <span class="wb-pool-text">${escapeHtml(formatWorldBossDamage(prev.pool_damage || 0))} / ${escapeHtml(formatWorldBossDamage(prev.pool_hp || 0))}</span>
        </div>
        <div class="pt-sm-sub">내 피해 <strong>${escapeHtml(formatWorldBossDamage(prev.my_damage || 0))}</strong> · 참여 ${Number(prev.participants || 0)}명</div>
        ${previewHtml}
        ${ctaHtml}
      </div>
    `;
  }

  function buildRankingHtml(st, wb) {
    const rankings = wb.status?.rankings || [];
    const myName = st?.player?.nickname || '';
    const rowsHtml = rankings.length
      ? rankings
          .map((r, i) => {
            const rank = Number(r.rank || i + 1);
            const medal =
              rank === 1 ? '👑 1위' : rank === 2 ? '🥈 2위' : rank === 3 ? '🥉 3위' : `${rank}위`;
            const clsName = GameData.CLASSES?.[r.class_id]?.name || r.class_id || '모험가';
            const isMe = Boolean(myName && r.nickname === myName);
            return `
              <tr class="${isMe ? 'me-row' : ''}">
                <td><strong>${medal}</strong></td>
                <td style="color:#fff6dc; font-weight:700;">${escapeHtml(r.nickname || '')}</td>
                <td>${escapeHtml(clsName)}</td>
                <td>Lv.${Number(r.level || 1)}</td>
                <td style="color:#fbbf24; font-weight:800;">💥 ${escapeHtml(formatWorldBossDamage(r.damage || 0))}</td>
              </tr>
            `;
          })
          .join('')
      : `<tr><td colspan="5" style="text-align:center; color:#94a3b8;">${loading ? '조회 중...' : '이번 강림 창에 참여한 영웅이 아직 없습니다. 첫 강습의 주인공이 되어 보세요!'}</td></tr>`;

    return `
      <div class="pt-ranking-pane">
        <div class="inv-gold-bar">
          <span>🐉 월드 <strong>[${escapeHtml(st?.session?.secretCode || '1234')}]</strong> 이번 강림 창 피해 랭킹 (상위 10위)</span>
          <button type="button" class="btn-classic pt-btn-compact" id="btnRefreshWorldBoss" ${loading ? 'disabled' : ''}>
            ${loading ? '조회 중...' : '🔄 현황 새로고침'}
          </button>
        </div>
        <div class="ranking-table-wrap">
          <table class="ranking-table">
            <thead>
              <tr><th>순위</th><th>영웅명</th><th>직업</th><th>레벨</th><th>누적 피해</th></tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function buildRotationHtml() {
    const now = Date.now();
    const base = resolveWorldBossWindow(now);
    const items = [];
    for (let i = 1; i <= WORLD_BOSS_BOSS_COUNT; i += 1) {
      const startMs = base.startsAtMs + i * WORLD_BOSS_WINDOW_MS;
      const w = resolveWorldBossWindow(startMs);
      items.push(`
        <div class="wb-rot-item" style="--wb-color:${escapeHtml(w.boss.color)};">
          <span>${escapeHtml(formatClockKst(w.startsAtMs))} (KST)</span>
          <strong>${escapeHtml(w.boss.name)}</strong>
        </div>
      `);
    }
    return `
      <div class="wb-rotation">
        <div class="arr-ctc-title">🗓 다음 강림 예고</div>
        <div class="wb-rot-list">${items.join('')}</div>
      </div>
    `;
  }

  function bindEvents(container) {
    const btnStart = container.querySelector('#btnStartWorldBossStrike');
    if (btnStart) {
      btnStart.addEventListener('click', () => {
        if (actionBusy) return;
        const res = startStrike?.();
        if (!res?.ok) {
          feedback = { tone: 'err', text: res?.error || '월드 보스 강습 출정에 실패했습니다.' };
          render(container);
          return;
        }
        onCloseModal?.();
      });
    }

    const btnGoTown = container.querySelector('#btnWorldBossGoTown');
    if (btnGoTown) {
      btnGoTown.addEventListener('click', () => {
        onEnterSafeTown?.();
        feedback = { tone: 'ok', text: '[속삭임 섬]에 도착했습니다. 이제 월드 보스 강습에 출정할 수 있습니다!' };
        render(container);
      });
    }

    const btnClaim = container.querySelector('#btnClaimWorldBoss');
    if (btnClaim) {
      btnClaim.addEventListener('click', async () => {
        if (actionBusy) return;
        actionBusy = true;
        render(container);
        try {
          const res = await Promise.resolve(claimSettlement?.());
          feedback = res?.ok
            ? { tone: 'ok', text: '직전 강림 정산 보상을 수령했습니다.' }
            : { tone: 'err', text: res?.error || '정산 수령에 실패했습니다.' };
        } catch (_) {
          feedback = { tone: 'err', text: '정산 수령 중 오류가 발생했습니다.' };
        } finally {
          actionBusy = false;
        }
        await refreshFromServer(container, { silent: true });
      });
    }

    const btnRefresh = container.querySelector('#btnRefreshWorldBoss');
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
    const wb = getWorldBossState?.() || {
      progress: {},
      strikesLeft: WORLD_BOSS_STRIKES_PER_WINDOW,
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

    // 재렌더 시 스크롤 위치 보존 (1초 라이브 갱신·새로고침 후에도 읽던 위치 유지)
    const prevRoot = container.querySelector?.('.world-boss-root');
    const prevScrollTop = prevRoot ? Number(prevRoot.scrollTop) || 0 : 0;
    container.innerHTML = `
      <div class="proof-tower-root abyss-rift-root world-boss-root" data-world-boss-modal="true">
        ${buildBannerHtml(wb)}
        ${buildMyStatsHtml(wb)}
        ${buildLastResultHtml(wb)}
        ${feedbackHtml}
        <div class="${wrapClass}">
          <div class="${leftClass}">
            ${buildStrikeCardHtml(st, wb)}
          </div>
          <div class="${rightClass}">
            ${buildPreviousHtml(wb)}
            ${buildRankingHtml(st, wb)}
            ${buildRotationHtml()}
          </div>
        </div>
      </div>
    `;
    mountAllIcons(container);
    bindEvents(container);
    if (prevScrollTop > 0) {
      const nextRoot = container.querySelector?.('.world-boss-root');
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
