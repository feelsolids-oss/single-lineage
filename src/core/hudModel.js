/* ==========================================================================
   hudModel.js - Phase C9 다크 판타지 오브(Orb) HUD · 원형 미니맵 · 파티 카드 · 컬러 전투로그 순수 규칙 SSOT
   - DOM / Canvas / window / 네트워크 의존 0건 (environment: 'node' 100% 호환)
   - HP/MP 유리 오브 수위 클램프(0~100%) 및 위기 경고(<=25%) 판정
   - 미니맵 공식 지역명 + 타일 좌표 포맷터
   - 4클래스 파티원 카드 뷰모델 정규화
   - 카테고리 말머리([전투]/[획득]/[파티]/[결의단]/[성소]) 분류, 하이라이트 토큰화, 70줄 상한 FIFO 큐
   ========================================================================== */

export const COMBAT_LOG_MAX_LINES = 70;
export const ORB_CRISIS_THRESHOLD_PCT = 25;
export const CURRENCY_LABEL = '뎅';

/**
 * 좌상단 통합 버프창(#topLeftBuffWindow)에서 숨길 토글형 평타 지속 스킬 배지 목록
 * - 마력 탄환(mana_bolt) 같은 상시 토글형 평타 대체 스킬은 좌상단 버프창에 표시하지 않는다.
 * - 반면 마력 보호막·반격 태세·철벽의 포효·질풍의 활·그림자 회피·심연의 송곳니처럼
 *   명확한 지속시간(초)이 존재하는 액티브 버프 스킬은 좌상단 버프창에 함께 표시한다.
 */
export const TOP_LEFT_SUPPRESSED_SKILL_BADGE_IDS = Object.freeze([
  'hudBasicReplaceBadge'
]);

const TOP_LEFT_SUPPRESSED_SKILL_BADGE_SET = new Set(TOP_LEFT_SUPPRESSED_SKILL_BADGE_IDS);

/**
 * 좌상단 통합 버프창(#topLeftBuffWindow)에 집결되는 활성 지속시간·상태 버프 배지 표준 ID 목록
 */
export const TOP_LEFT_CONSOLIDATED_BUFF_BADGE_IDS = Object.freeze([
  'orbBuffStage1Badge',
  'orbBuffStage2Badge',
  'hudHasteBadge',
  'hudTacticalFormBadge',
  'hudPolyBadge',
  'hudCompanionBadge',
  'hudPartySynergyBadge',
  'hudShackleBadge',
  'hudShieldBadge',
  'hudCounterBadge',
  'hudIronwallBadge',
  'hudEvasionBadge',
  'hudAbyssFangBadge',
  'hudGaleBadge'
]);

export function shouldShowTopLeftBuffBadge(badgeId = '') {
  const cleanId = String(badgeId || '').trim();
  if (!cleanId) return false;
  if (cleanId === 'hudHolyWaterBadge') return false;
  return !TOP_LEFT_SUPPRESSED_SKILL_BADGE_SET.has(cleanId);
}

/**
 * 메인화면 좌상단 '뎅' 하단에 표시할 가용 포인트(Lv.60 만렙 초과 경험치 / 미사용 특성 포인트) 뷰모델을 산출한다.
 */
export function resolveHudAvailablePointsModel({
  level = 1,
  maxLevel = 60,
  overflowAvailableExp = 0,
  overflowEarnedExp = 0,
  talentAvailablePoints = 0
} = {}) {
  const safeLv = Math.max(1, Math.floor(Number(level) || 1));
  const safeCap = Math.max(1, Math.floor(Number(maxLevel) || 60));
  const overflowPoints = Math.max(0, Math.floor(Number(overflowAvailableExp) || 0));
  const earnedOverflow = Math.max(0, Math.floor(Number(overflowEarnedExp) || 0));
  const talentPoints = Math.max(0, Math.floor(Number(talentAvailablePoints) || 0));
  const isOverflowActive = safeLv >= safeCap || earnedOverflow > 0 || overflowPoints > 0;

  if (isOverflowActive) {
    return {
      mode: 'overflow_exp',
      icon: '🔥',
      label: '가용 포인트',
      valueText: overflowPoints.toLocaleString(),
      unitText: 'EXP',
      hasPoints: overflowPoints > 0,
      targetModal: 'ancientrelic',
      title: `Lv.${safeCap} 초과 경험치 가용 포인트: ${overflowPoints.toLocaleString()} EXP (클릭하여 유물 각인·장비 각성 열기)`,
      hasTalentSubBadge: talentPoints > 0,
      talentBadgeText: talentPoints > 0 ? `✦ 특성 +${talentPoints}` : ''
    };
  }

  if (talentPoints > 0) {
    return {
      mode: 'talent_pt',
      icon: '✦',
      label: '가용 포인트',
      valueText: `+${talentPoints.toLocaleString()}`,
      unitText: '특성 PT',
      hasPoints: true,
      targetModal: 'talent',
      title: `미사용 특성 가용 포인트 ${talentPoints}점 (클릭하여 특성 창 열기)`,
      hasTalentSubBadge: false,
      talentBadgeText: ''
    };
  }

  return {
    mode: 'pre_lv60',
    icon: '🔥',
    label: '가용 포인트',
    valueText: '0',
    unitText: `(Lv.${safeCap} 적립)`,
    hasPoints: false,
    targetModal: 'ancientrelic',
    title: `Lv.${safeCap} 달성 시 초과 경험치가 가용 포인트로 자동 적립됩니다 (클릭하여 유물·장비 각성 미리보기)`,
    hasTalentSubBadge: false,
    talentBadgeText: ''
  };
}

/**
 * 전체 인터페이스 숨김/펼치기(전투 집중 모드) 뷰모델을 순수 산출한다.
 */
export function resolveHudVisibilityState(isHidden = false) {
  const hidden = Boolean(isHidden);
  return {
    hidden,
    inlineButtonLabel: '👁 UI 숨김',
    floatingRestoreLabel: '👁 UI 펼치기',
    popoverButtonLabel: hidden ? '전체 UI 펼치기' : '전체 UI 숨기기 (전투 집중)',
    ariaPressed: hidden ? 'true' : 'false',
    cameraInsets: hidden ? { top: 0, bottom: 0 } : null
  };
}

/**
 * 서버 과거 우편 본문이나 레거시 문구에 남아 있는 구 재화명('크로니아')을 '뎅'으로 자연스럽게 치환한다.
 */
export function normalizeCurrencyText(rawText = '') {
  return String(rawText ?? '')
    .replace(/크로니아가/g, '뎅이')
    .replace(/크로니아를/g, '뎅을')
    .replace(/크로니아로/g, '뎅으로')
    .replace(/크로니아와/g, '뎅과')
    .replace(/크로니아는/g, '뎅은')
    .replace(/크로니아/g, '뎅');
}

export const OFFICIAL_CLASS_NAMES = Object.freeze({
  knight: '철갑기사',
  elf: '숲의 엘프',
  wizard: '흑마법사',
  dark: '그림자 암살자'
});

export const LOG_CATEGORY_SPECS = Object.freeze({
  combat: Object.freeze({
    id: 'combat',
    prefix: '[전투]',
    tagClass: 'log-tag-combat',
    lineClass: 'log-cat-combat'
  }),
  loot: Object.freeze({
    id: 'loot',
    prefix: '[획득]',
    tagClass: 'log-tag-loot',
    lineClass: 'log-cat-loot'
  }),
  party: Object.freeze({
    id: 'party',
    prefix: '[파티]',
    tagClass: 'log-tag-party',
    lineClass: 'log-cat-party'
  }),
  guild: Object.freeze({
    id: 'guild',
    prefix: '[결의단]',
    tagClass: 'log-tag-guild',
    lineClass: 'log-cat-guild'
  }),
  sanctuary: Object.freeze({
    id: 'sanctuary',
    prefix: '[성소]',
    tagClass: 'log-tag-sanctuary',
    lineClass: 'log-cat-sanctuary'
  }),
  system: Object.freeze({
    id: 'system',
    prefix: '[전투]',
    tagClass: 'log-tag-combat',
    lineClass: 'log-cat-combat'
  })
});

/**
 * 현재/최대 HP·MP로부터 유리 오브 액체 수위(0~100%)와 위기 맥동 여부를 순수 산출한다.
 */
export function computeOrbVitalMetrics({
  cur = 0,
  max = 100,
  lowThresholdPct = ORB_CRISIS_THRESHOLD_PCT
} = {}) {
  const safeMax = Number(max);
  const safeCur = Number(cur);
  if (!Number.isFinite(safeMax) || safeMax <= 0) {
    return {
      cur: 0,
      max: 0,
      ratio: 0,
      pct: 0,
      heightCss: '0%',
      isCrisis: false,
      isEmpty: true,
      isFull: false
    };
  }
  const clampedCur = Number.isFinite(safeCur) ? Math.max(0, Math.min(safeMax, safeCur)) : 0;
  const ratio = clampedCur / safeMax;
  const pct = Number((ratio * 100).toFixed(2));
  const threshold = Number.isFinite(Number(lowThresholdPct)) ? Number(lowThresholdPct) : ORB_CRISIS_THRESHOLD_PCT;

  return {
    cur: Math.round(clampedCur),
    max: Math.round(safeMax),
    ratio: Number(ratio.toFixed(4)),
    pct,
    heightCss: `${pct}%`,
    isCrisis: pct > 0 && pct <= threshold,
    isEmpty: pct <= 0,
    isFull: pct >= 100
  };
}

/**
 * 원형 미니맵 하단 공식 맵 명칭 및 정수 타일 좌표 문자열을 반환한다.
 */
export function formatMinimapLocationLabel({ mapName = '속삭임 섬', x = 0, y = 0 } = {}) {
  const cleanName = String(mapName || '속삭임 섬').trim() || '속삭임 섬';
  const tx = Number.isFinite(Number(x)) ? Math.max(0, Math.floor(Number(x))) : 0;
  const ty = Number.isFinite(Number(y)) ? Math.max(0, Math.floor(Number(y))) : 0;
  return {
    mapName: cleanName,
    tx,
    ty,
    coordText: `${tx}, ${ty}`,
    combinedText: `${cleanName} (${tx}, ${ty})`
  };
}

/**
 * 좌상단 최대 4인 파티 프레임 뷰모델을 구성한다.
 */
export function buildPartyHudMembersModel({
  player = null,
  derivedStats = null,
  social = null,
  onlinePeers = []
} = {}) {
  if (!player) return [];
  const rawMembers = Array.isArray(social?.partyMembers) ? social.partyMembers : [];
  if (!social?.party || rawMembers.length === 0) {
    return [];
  }

  const selfId = String(player.id || social?.characterId || '').trim();
  const selfNameLower = String(player.nickname || '').trim().toLowerCase();
  const peerById = new Map();
  const peerByName = new Map();
  for (const pr of Array.isArray(onlinePeers) ? onlinePeers : []) {
    if (!pr) continue;
    const pid = String(pr.character_id || pr.id || '').trim();
    const pname = String(pr.name || '').trim().toLowerCase();
    if (pid) peerById.set(pid, pr);
    if (pname) peerByName.set(pname, pr);
  }

  return rawMembers.slice(0, 4).map((m) => {
    const mid = String(m.character_id || m.id || '').trim();
    const mName = String(m.name || m.nickname || '모험가').trim() || '모험가';
    const isSelf =
      (selfId && mid && selfId === mid) ||
      (selfNameLower && mName.toLowerCase() === selfNameLower);
    const peer = peerById.get(mid) || peerByName.get(mName.toLowerCase()) || null;
    const rawClassId = String(
      (isSelf ? player.classId : m.class_id || peer?.classId) || 'knight'
    )
      .trim()
      .toLowerCase();
    const classId = rawClassId in OFFICIAL_CLASS_NAMES ? rawClassId : 'knight';
    const className = OFFICIAL_CLASS_NAMES[classId];
    const level = Math.max(
      1,
      Math.min(60, Math.floor(Number(isSelf ? player.level : m.level ?? peer?.level ?? 1) || 1))
    );

    let hpPct = 100;
    let mpPct = 100;
    if (isSelf && derivedStats) {
      hpPct = computeOrbVitalMetrics({ cur: player.hp, max: derivedStats.maxHp }).pct;
      mpPct = computeOrbVitalMetrics({ cur: player.mp, max: derivedStats.maxMp }).pct;
    } else if (peer && Number(peer.maxHp) > 0 && Number.isFinite(Number(peer.hp))) {
      hpPct = computeOrbVitalMetrics({ cur: peer.hp, max: peer.maxHp }).pct;
      mpPct =
        Number(peer.maxMp) > 0 && Number.isFinite(Number(peer.mp))
          ? computeOrbVitalMetrics({ cur: peer.mp, max: peer.maxMp }).pct
          : 100;
    } else if (Number(m.max_hp) > 0 && Number.isFinite(Number(m.hp))) {
      hpPct = computeOrbVitalMetrics({ cur: m.hp, max: m.max_hp }).pct;
    }

    const isSanctuaryHolder = Boolean(
      isSelf
        ? social?.isSanctuaryHolder || social?.guild?.is_sanctuary_holder
        : m.is_sanctuary_holder || peer?.isSanctuaryHolder
    );
    const sameMap = isSelf
      ? true
      : peer
        ? String(peer.map || peer.mapId || '') === String(player.mapId || '')
        : Boolean(m.online !== false);

    return {
      characterId: mid || mName,
      name: mName,
      isSelf,
      isLeader: Boolean(m.is_leader),
      classId,
      className,
      level,
      hpPct,
      mpPct,
      isSanctuaryHolder,
      isOnline: isSelf || Boolean(peer || m.online !== false),
      sameMap
    };
  });
}

/**
 * 로그 메시지와 기존 카테고리를 분석하여 표준 다크 판타지 말머리([전투]/[획득]/[파티]/[결의단]/[성소])와
 * XSS-안전 textContent 토큰 배열을 생성한다.
 */
export function classifyUnifiedLogEntry(rawMessage = '', rawCategory = 'info') {
  const raw = String(rawMessage ?? '').trim();
  const cat = String(rawCategory || 'info').trim().toLowerCase();

  let bucket = 'combat';
  if (raw.startsWith('[성소]') || /성소|각인전|각인의 제단|아르콘|속박|속죄/.test(raw)) {
    bucket = 'sanctuary';
  } else if (raw.startsWith('[결의단]') || /결의단|공용 창고/.test(raw)) {
    bucket = 'guild';
  } else if (raw.startsWith('[파티]') || cat === 'party' || /파티|협동 보너스|시너지/.test(raw)) {
    bucket = 'party';
  } else if (
    raw.startsWith('[획득]') ||
    cat === 'gold' ||
    cat === 'drop' ||
    cat === 'legend' ||
    cat === 'enchant-ok' ||
    /(?:^|[\s+\d,])뎅(?:[\s!.,)\]]|$)|크로니아|획득|전리품|드롭|강화 성공|제작 완료/.test(raw)
  ) {
    bucket = 'loot';
  } else {
    bucket = 'combat';
  }

  const spec = LOG_CATEGORY_SPECS[bucket] || LOG_CATEGORY_SPECS.combat;
  const strippedBody = raw.replace(/^\[(전투|획득|파티|결의단|성소)\]\s*/, '');
  const segments = tokenizeLogSegments(strippedBody, bucket);

  return {
    categoryKey: spec.id,
    prefix: spec.prefix,
    tagClass: spec.tagClass,
    lineClass: spec.lineClass,
    bodyText: strippedBody,
    segments
  };
}

export function tokenizeLogSegments(bodyText = '', bucket = 'combat') {
  const text = String(bodyText || '');
  if (!text) return [];

  if (bucket === 'combat') {
    const pattern = /(치명타!?|기절!?|스턴!?|속박!?|반격!?|\b\d[\d,]*\s*(?:피해|데미지|회복)?|[+-]\d[\d,]*%?)/g;
    return splitByHighlightRegex(text, pattern, (match) => {
      if (/치명타|기절|스턴|속박/.test(match)) return 'log-hl-crit';
      return 'log-hl-dmg';
    });
  }

  if (bucket === 'loot') {
    const pattern = /(\+?\d[\d,]*\s*(?:뎅|크로니아)|\[[^\]]+\]|\+\d+\s*[가-힣A-Za-z0-9_ ]{1,16}|\b\d[\d,]*개)/g;
    return splitByHighlightRegex(text, pattern, () => 'log-hl-gold');
  }

  return [{ text, highlightClass: null }];
}

function splitByHighlightRegex(text, regex, resolveClass) {
  const segments = [];
  let lastIdx = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      segments.push({
        text: text.slice(lastIdx, match.index),
        highlightClass: null
      });
    }
    const token = match[0];
    segments.push({
      text: token,
      highlightClass: resolveClass(token)
    });
    lastIdx = match.index + token.length;
    if (match.index === regex.lastIndex) {
      regex.lastIndex += 1;
    }
  }
  if (lastIdx < text.length) {
    segments.push({
      text: text.slice(lastIdx),
      highlightClass: null
    });
  }
  return segments;
}

/**
 * 최대 maxLines(기본 70줄) 상한을 유지하는 순수 FIFO 로그 큐
 */
export function createBoundedLogQueue(maxLines = COMBAT_LOG_MAX_LINES) {
  const cap = Math.max(1, Math.floor(Number(maxLines) || COMBAT_LOG_MAX_LINES));
  const items = [];

  function push(rawMessage, rawCategory = 'info') {
    const entry = classifyUnifiedLogEntry(rawMessage, rawCategory);
    items.push(entry);
    let evicted = 0;
    while (items.length > cap) {
      items.shift();
      evicted += 1;
    }
    return {
      entry,
      size: items.length,
      evicted
    };
  }

  function getEntries() {
    return items.slice();
  }

  function clear() {
    items.length = 0;
  }

  return {
    maxLines: cap,
    push,
    getEntries,
    size: () => items.length,
    clear
  };
}
