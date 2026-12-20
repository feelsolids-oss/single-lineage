/* ==========================================================================
   talentPanel.js - 컴팩트 직업별 2계열 × 3티어 특성 트리(Talent Tree) UI 컨트롤러
   - textContent / createElement 전용 렌더링 (XSS 원천 차단 및 헤드리스 DOM 호환)
   - window.confirm 없는 오터치 방지 인라인 2단계 초기화(Respec) 확인 상태 머신
   - 미사용 포인트(+N) HUD 배지 동기화 및 실시간 파생 스탯 반영
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { SoundEngine } from '../audio/soundEngine.js';

export const TALENT_CLASS_NAMES = Object.freeze({
  knight: '철갑기사',
  elf: '숲의 엘프',
  wizard: '흑마법사',
  dark: '그림자 암살자'
});

const TIER_HEADER_META = Object.freeze({
  1: { title: 'Tier 1', reqText: () => '기본 해금 (Lv.4+)', isMet: () => true },
  2: {
    title: 'Tier 2 (4pt+)',
    reqText: (ts) => `누적 4pt (${Math.min(4, ts.allocatedPoints)}/4)`,
    isMet: (ts) => ts.allocatedPoints >= 4
  },
  3: {
    title: 'Tier 3 (8pt+ & 선행 2랭크)',
    reqText: (ts) => `누적 8pt (${Math.min(8, ts.allocatedPoints)}/8) · 선행 2랭크`,
    isMet: (ts) => ts.allocatedPoints >= 8
  }
});

function formatPctNumber(val) {
  const pct = Math.round(Number(val) * 10000) / 100;
  return Number.isInteger(pct) ? String(pct) : String(Number(pct.toFixed(2)));
}

function formatSingleEffect(key, rawVal) {
  const val = Number(rawVal);
  if (!Number.isFinite(val) || Math.abs(val) < 1e-9) return '';
  switch (key) {
    case 'bonusAtk':
      return `공격력 +${Math.round(val)}`;
    case 'bonusDef':
      return `방어력 +${Math.round(val)}`;
    case 'bonusHp':
      return `최대 HP +${Math.round(val)}`;
    case 'bonusMp':
      return `최대 MP +${Math.round(val)}`;
    case 'critBonus':
      return `치명타 +${formatPctNumber(val)}%p`;
    case 'hitBonus':
      return `명중률 +${formatPctNumber(val)}%p`;
    case 'doubleHitBonus':
      return `이중타격 +${formatPctNumber(val)}%p`;
    case 'atkSpeedBonus':
      return `공격속도 +${formatPctNumber(val)}%`;
    case 'moveSpeedBonus':
      return `이동속도 +${formatPctNumber(val)}%`;
    case 'skillDamageBonus':
      return `스킬 피해 +${formatPctNumber(val)}%`;
    case 'potionHealBonus':
      return `물약 회복 +${formatPctNumber(val)}%`;
    case 'bossDamageReduction':
      return `보스 피해 -${formatPctNumber(val)}%`;
    case 'telegraphDamageReduction':
      return `장판 피해 -${formatPctNumber(val)}%`;
    default:
      return '';
  }
}

export function formatTalentEffectsSummary(effectsPerRank, rank = 0, maxRank = 1) {
  if (!effectsPerRank || typeof effectsPerRank !== 'object') return '';
  const entries = Object.entries(effectsPerRank).filter(([, v]) => Number(v) > 0);
  if (entries.length === 0) return '';

  const perRankParts = entries.map(([k, v]) => formatSingleEffect(k, v)).filter(Boolean);
  if (rank <= 0) {
    return `랭크당 ${perRankParts.join(' · ')}`;
  }

  const currentParts = entries.map(([k, v]) => formatSingleEffect(k, Number(v) * rank)).filter(Boolean);
  if (rank >= maxRank) {
    return `효과: ${currentParts.join(' · ')}`;
  }
  return `현재: ${currentParts.join(' · ')} (랭크당 ${perRankParts.join(' · ')})`;
}

export function describeTalentLockCondition(node, talentState, nodesById = {}) {
  if (!node || !talentState) return '';
  if (node.rank >= node.maxRank || node.unlocked) return '';

  const reqPts = Math.max(0, Math.floor(Number(node.requiredTreePoints) || 0));
  const allocPts = Math.max(0, Math.floor(Number(talentState.allocatedPoints) || 0));
  const needPts = allocPts < reqPts;

  const prereqId = node.requiresTalentId || null;
  const reqRank = Math.max(1, Math.floor(Number(node.requiresTalentRank) || 2));
  const prereqNode = prereqId ? nodesById[prereqId] || null : null;
  const prereqRank = prereqNode ? Math.max(0, Math.floor(Number(prereqNode.rank) || 0)) : 0;
  const needPrereq = Boolean(prereqId && prereqRank < reqRank);

  if (needPts && needPrereq) {
    return `🔒 누적 ${reqPts}pt · 선행 ${reqRank}랭크 필요`;
  }
  if (needPts) {
    return `🔒 누적 ${reqPts}pt 필요`;
  }
  if (needPrereq) {
    return prereqNode
      ? `🔒 선행 ${reqRank}랭크 필요 (${prereqNode.name} ${prereqRank}/${reqRank})`
      : `🔒 선행 ${reqRank}랭크 필요`;
  }
  return '🔒 해금 조건 미충족';
}

export function syncTalentHudBadge({ badgeEl, buttonEl = null, talentState = null, player = null } = {}) {
  let avail = 0;
  if (talentState && Number.isFinite(Number(talentState.availablePoints))) {
    avail = Math.max(0, Math.floor(Number(talentState.availablePoints)));
  } else if (player) {
    avail = Math.max(0, Math.floor(Number(GameData.getAvailableTalentPoints(player) || 0)));
  }

  if (badgeEl) {
    if (avail >= 1) {
      badgeEl.textContent = `+${avail}`;
      badgeEl.classList.remove('hidden');
    } else {
      badgeEl.textContent = '+0';
      badgeEl.classList.add('hidden');
    }
  }

  if (buttonEl) {
    buttonEl.classList.toggle('has-points', avail >= 1);
  }

  return avail;
}

export function createTalentPanelController({
  engine,
  doc = typeof document !== 'undefined' ? document : null,
  confirmTimeoutMs = 4000,
  onStateChanged = null,
  onSwitchModal = null
} = {}) {
  let respecConfirmArmed = false;
  let respecConfirmTimer = null;
  let activeContainer = null;
  let mutating = false;

  function resolveSnapshot() {
    const st = engine?.getState?.() || {};
    const player = st.player || null;
    const derivedStats = st.derivedStats || (player ? GameData.calcPlayerStats(player) : null);
    const talentState =
      engine?.getTalentState?.() ||
      st.talents ||
      (player ? GameData.getTalentTreeState(player) : null);
    return { st, player, derivedStats, talentState };
  }

  function disarmRespecConfirm() {
    respecConfirmArmed = false;
    if (respecConfirmTimer) {
      clearTimeout(respecConfirmTimer);
      respecConfirmTimer = null;
    }
  }

  function armRespecConfirm(container) {
    disarmRespecConfirm();
    respecConfirmArmed = true;
    if (confirmTimeoutMs > 0) {
      respecConfirmTimer = setTimeout(() => {
        respecConfirmArmed = false;
        respecConfirmTimer = null;
        if (activeContainer && activeContainer === container) {
          render(container);
        }
      }, confirmTimeoutMs);
    }
  }

  function getLiveSignature() {
    const { player, talentState } = resolveSnapshot();
    if (!player || !talentState) return '';
    return [
      talentState.classId,
      talentState.level,
      talentState.earnedPoints,
      talentState.allocatedPoints,
      talentState.availablePoints,
      talentState.canRespec ? '1' : '0'
    ].join(':');
  }

  function render(container) {
    const targetDoc = container?.ownerDocument || doc;
    if (!container || !targetDoc) return null;
    activeContainer = container;

    const { player, derivedStats, talentState } = resolveSnapshot();
    container.textContent = '';
    if (!player || !talentState) return null;

    if (!talentState.canRespec) {
      disarmRespecConfirm();
    }

    const classId = talentState.classId || player.classId || 'knight';
    const className =
      TALENT_CLASS_NAMES[classId] ||
      GameData.CLASSES[classId]?.name ||
      player.className ||
      '철갑기사';
    const curBalance = Math.max(0, Math.floor(Number(player.cur ?? player.gold ?? 0)));
    const respecCost = Math.max(0, Math.floor(Number(talentState.respecCost) || 0));
    const shortOfGold = talentState.allocatedPoints > 0 && curBalance < respecCost;

    const wrap = targetDoc.createElement('div');
    wrap.className = 'talent-panel-wrap';
    wrap.dataset.classId = classId;

    // 1. 상단 요약 헤더 (직업명 · 포인트 현황 · 보유 크로니아 · 인라인 2단계 초기화)
    const header = targetDoc.createElement('div');
    header.className = 'talent-summary-header';

    const metaBox = targetDoc.createElement('div');
    metaBox.className = 'talent-summary-meta';

    const classLine = targetDoc.createElement('div');
    classLine.className = 'talent-class-line';

    const classBadge = targetDoc.createElement('span');
    classBadge.id = 'talentClassName';
    classBadge.className = 'talent-class-badge';
    classBadge.textContent = className;

    const treeSub = targetDoc.createElement('span');
    treeSub.className = 'talent-tree-subtitle';
    treeSub.textContent = `${talentState.treeName || `${className} 특성`} · Lv.${talentState.level}`;

    classLine.appendChild(classBadge);
    classLine.appendChild(treeSub);

    const pointsLine = targetDoc.createElement('div');
    pointsLine.id = 'talentPointsSummary';
    pointsLine.className = `talent-points-line${talentState.availablePoints > 0 ? ' has-avail' : ''}`;
    pointsLine.dataset.availablePoints = String(talentState.availablePoints);
    pointsLine.dataset.earnedPoints = String(talentState.earnedPoints);
    pointsLine.dataset.allocatedPoints = String(talentState.allocatedPoints);
    pointsLine.textContent = `남은 포인트: ${talentState.availablePoints} / 획득: ${talentState.earnedPoints} (상한 ${talentState.maxTalentPoints}pt)`;

    metaBox.appendChild(classLine);
    metaBox.appendChild(pointsLine);

    const respecCluster = targetDoc.createElement('div');
    respecCluster.className = 'talent-respec-cluster';

    const goldSpan = targetDoc.createElement('span');
    goldSpan.id = 'talentCurrencyText';
    goldSpan.className = `talent-gold-text${shortOfGold ? ' insufficient' : ''}`;
    goldSpan.textContent = `💰 ${curBalance.toLocaleString()} 크로니아`;

    const respecBtn = targetDoc.createElement('button');
    respecBtn.type = 'button';
    respecBtn.id = 'btnTalentRespec';
    respecBtn.className = 'btn-classic talent-respec-btn';
    respecBtn.disabled = !talentState.canRespec;

    if (respecConfirmArmed && talentState.canRespec) {
      respecBtn.classList.add('danger', 'confirm-armed');
      respecBtn.dataset.confirmArmed = 'true';
      respecBtn.textContent = `확인 (${respecCost.toLocaleString()} 크로니아)`;
    } else {
      respecBtn.dataset.confirmArmed = 'false';
      respecBtn.textContent = `초기화 (비용: ${respecCost.toLocaleString()} 크로니아)`;
    }

    if (shortOfGold) {
      respecBtn.title = `보유 크로니아가 부족합니다 (필요: ${respecCost.toLocaleString()} 크로니아)`;
    } else if (talentState.allocatedPoints <= 0) {
      respecBtn.title = '투자된 특성 포인트가 없습니다';
    } else {
      respecBtn.title = '2회 클릭하여 투자된 모든 특성을 초기화합니다';
    }

    respecBtn.addEventListener('click', (e) => {
      e?.stopPropagation?.();
      const live = resolveSnapshot();
      if (!live.talentState || !live.talentState.canRespec) {
        disarmRespecConfirm();
        render(container);
        return;
      }

      if (!respecConfirmArmed) {
        armRespecConfirm(container);
        render(container);
        return;
      }

      disarmRespecConfirm();
      mutating = true;
      let res = null;
      try {
        res = engine?.resetTalents?.();
      } finally {
        mutating = false;
      }
      if (res?.ok && typeof window !== 'undefined' && !SoundEngine.isMuted()) {
        SoundEngine.playGoldDrop?.();
      }
      render(container);
      onStateChanged?.('respec', res);
    });

    respecCluster.appendChild(goldSpan);
    respecCluster.appendChild(respecBtn);

    header.appendChild(metaBox);
    header.appendChild(respecCluster);
    wrap.appendChild(header);

    // 2. 2계열 컬럼 헤더 (공세 계열 vs 생존·보스 대응 계열)
    const branchHeaders = targetDoc.createElement('div');
    branchHeaders.className = 'talent-branch-headers';

    const colOffense = targetDoc.createElement('div');
    colOffense.className = 'talent-branch-col-head offense';
    colOffense.textContent = '⚔ 공세 계열';

    const colSurvival = targetDoc.createElement('div');
    colSurvival.className = 'talent-branch-col-head survival';
    colSurvival.textContent = '🛡 생존·보스 대응 계열';

    branchHeaders.appendChild(colOffense);
    branchHeaders.appendChild(colSurvival);
    wrap.appendChild(branchHeaders);

    // 3. 3티어 트리 그리드 (Tier 1 / Tier 2 / Tier 3)
    const nodes = Array.isArray(talentState.nodes) ? talentState.nodes : [];
    const nodesById = Object.fromEntries(nodes.map((n) => [n.id, n]));

    const tiersStack = targetDoc.createElement('div');
    tiersStack.className = 'talent-tiers-stack';

    for (const tier of [1, 2, 3]) {
      const tierMeta = TIER_HEADER_META[tier];
      const tierNodesRaw = nodes.filter((n) => Number(n.tier) === tier);
      const offenseNodes = tierNodesRaw.filter((n) => n.branch === 'offense');
      const survivalNodes = tierNodesRaw.filter((n) => n.branch === 'survival');
      const otherNodes = tierNodesRaw.filter((n) => n.branch !== 'offense' && n.branch !== 'survival');
      const orderedTierNodes = [...offenseNodes, ...survivalNodes, ...otherNodes];

      const tierBlock = targetDoc.createElement('div');
      tierBlock.className = 'talent-tier-block';
      tierBlock.dataset.tierBlock = String(tier);

      const tierHead = targetDoc.createElement('div');
      tierHead.className = 'talent-tier-header';

      const tierTitle = targetDoc.createElement('span');
      tierTitle.textContent = tierMeta.title;

      const tierReq = targetDoc.createElement('span');
      const met = tierMeta.isMet(talentState);
      tierReq.className = `talent-tier-req-tag${met ? ' met' : ''}`;
      tierReq.textContent = tierMeta.reqText(talentState);

      tierHead.appendChild(tierTitle);
      tierHead.appendChild(tierReq);
      tierBlock.appendChild(tierHead);

      const tierGrid = targetDoc.createElement('div');
      tierGrid.className = 'talent-tier-grid';
      tierGrid.dataset.tier = String(tier);

      for (const node of orderedTierNodes) {
        const isMastered = node.rank >= node.maxRank;
        const isLocked = !isMastered && !node.unlocked;
        const isAllocatable = !isMastered && Boolean(node.canAllocate);

        const stateCls = isMastered
          ? 'is-mastered'
          : isLocked
            ? 'is-locked'
            : isAllocatable
              ? 'is-allocatable'
              : 'is-unlocked';

        const card = targetDoc.createElement('div');
        card.className = `talent-node-card ${stateCls}${node.rank > 0 ? ' is-invested' : ''}`;
        card.dataset.talentId = node.id;
        card.dataset.tier = String(node.tier);
        card.dataset.branch = String(node.branch || '');
        card.dataset.state = stateCls;
        card.title = node.desc || node.name;

        const mainCol = targetDoc.createElement('div');
        mainCol.className = 'talent-node-main';

        const topLine = targetDoc.createElement('div');
        topLine.className = 'talent-node-top';

        const nameEl = targetDoc.createElement('span');
        nameEl.className = 'talent-node-name';
        nameEl.textContent = node.name;

        const rankPill = targetDoc.createElement('span');
        rankPill.className = 'talent-rank-pill';
        rankPill.dataset.rankFor = node.id;
        rankPill.textContent = isMastered
          ? `${node.rank}/${node.maxRank} MAX`
          : `${node.rank}/${node.maxRank}`;

        topLine.appendChild(nameEl);
        topLine.appendChild(rankPill);
        mainCol.appendChild(topLine);

        const effectEl = targetDoc.createElement('div');
        effectEl.className = 'talent-effect-summary';
        effectEl.textContent =
          formatTalentEffectsSummary(node.effectsPerRank, node.rank, node.maxRank) ||
          node.desc ||
          '';
        mainCol.appendChild(effectEl);

        if (isLocked) {
          const lockEl = targetDoc.createElement('div');
          lockEl.className = 'talent-lock-reason';
          lockEl.dataset.lockFor = node.id;
          lockEl.textContent = describeTalentLockCondition(node, talentState, nodesById);
          mainCol.appendChild(lockEl);
        }

        const actCol = targetDoc.createElement('div');
        actCol.className = 'talent-node-action';

        const allocBtn = targetDoc.createElement('button');
        allocBtn.type = 'button';
        allocBtn.className = `talent-alloc-btn${isMastered ? ' is-max' : ''}`;
        allocBtn.dataset.allocateTalent = node.id;
        allocBtn.disabled = isMastered || !isAllocatable;
        allocBtn.textContent = isMastered ? 'MAX' : '+';
        allocBtn.setAttribute('aria-label', `${node.name} 특성 투자`);

        allocBtn.addEventListener('click', (e) => {
          e?.stopPropagation?.();
          if (allocBtn.disabled) return;
          disarmRespecConfirm();
          mutating = true;
          let res = null;
          try {
            res = engine?.allocateTalent?.(node.id);
          } finally {
            mutating = false;
          }
          if (res?.ok && typeof window !== 'undefined' && !SoundEngine.isMuted()) {
            SoundEngine.playEnchantSuccess?.();
          }
          render(container);
          onStateChanged?.('allocate', res);
        });

        actCol.appendChild(allocBtn);
        card.appendChild(mainCol);
        card.appendChild(actCol);
        tierGrid.appendChild(card);
      }

      tierBlock.appendChild(tierGrid);
      tiersStack.appendChild(tierBlock);
    }

    wrap.appendChild(tiersStack);

    // 4. 하단 실시간 파생 스탯 요약 및 장비/능력치 빠른 전환 바
    const footer = targetDoc.createElement('div');
    footer.className = 'talent-footer-bar';

    const statHint = targetDoc.createElement('span');
    statHint.id = 'talentDerivedSummary';
    if (derivedStats) {
      statHint.textContent = `파생 능력치: 공격 ${derivedStats.atk} · 방어 ${derivedStats.def} · 최대 HP ${derivedStats.maxHp} · 치명 ${Math.round((derivedStats.crit || 0) * 100)}%`;
    } else {
      statHint.textContent = 'Lv.4 달성 시 첫 특성 포인트 획득 · 이후 2레벨마다 +1pt (최대 15pt)';
    }
    footer.appendChild(statHint);

    if (typeof onSwitchModal === 'function') {
      const btnEquip = targetDoc.createElement('button');
      btnEquip.type = 'button';
      btnEquip.id = 'btnGoEquipFromTalent';
      btnEquip.className = 'btn-classic';
      btnEquip.style.padding = '4px 9px';
      btnEquip.style.fontSize = '11px';
      btnEquip.textContent = '🛡 장비 · 능력치';
      btnEquip.addEventListener('click', () => onSwitchModal('equipment'));
      footer.appendChild(btnEquip);
    }

    wrap.appendChild(footer);
    container.appendChild(wrap);
    return wrap;
  }

  function close() {
    disarmRespecConfirm();
    activeContainer = null;
  }

  return {
    render,
    close,
    disarmRespecConfirm,
    isRespecArmed: () => respecConfirmArmed,
    isMutating: () => mutating,
    getLiveSignature
  };
}
