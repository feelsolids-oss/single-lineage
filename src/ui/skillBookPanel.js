/* ==========================================================================
   skillBookPanel.js - [P-Skill-2] 전용 스킬창(마법서) 3모드 적응형 UI 컨트롤러
   - landscape(360~480px 저높이 포함) · square: 2단 가로 분할(좌측 목록 / 우측 상세·조작)
   - portrait: 상단 컴팩트 스크롤 목록 + 하단 한 손 엄지 조작 패널
   - 퀵슬롯 3칸 배정/해제, 스킬별 오토 ON/OFF, 법사 마력 탄환 평타 대체 ON/OFF 지원
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import {
  SKILL_QUICKSLOT_HOTKEYS,
  SKILL_QUICKSLOT_CODES,
  resolveSkillModalSplit,
  resolveBasicReplaceHudStatus
} from '../core/skillBook.js';
import {
  MODAL_SPLIT_CLASSES,
  createSplitModalContainer
} from './layoutMode.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatSkillCost(sk) {
  if (!sk) return 'MP 0';
  if (Number(sk.hpCost) > 0 && !(Number(sk.mpCost) > 0)) {
    return `HP ${sk.hpCost}`;
  }
  return `MP ${sk.mpCost ?? 0}`;
}

function formatSkillKindLabel(sk) {
  if (!sk) return '고유 스킬';
  if (sk.isBasicReplace) return '평타 대체 토글';
  switch (sk.kind) {
    case 'attack':
      return '주력 공격';
    case 'control_attack':
      return '견제 · 속박';
    case 'stance':
      return '방어 · 생존 태세';
    case 'buff':
      return '자가 버프';
    case 'heal':
      return '단일 치유';
    case 'aoe_heal':
      return '광역 치유';
    case 'mana_cycle':
      return '마나 순환';
    default:
      return '고유 스킬';
  }
}

function buildSkillMetricsHtml(sk, level) {
  const pills = [];
  pills.push(`<span class="sb-metric">해금 <strong>Lv.${sk.unlockLevel || 1}</strong></span>`);
  pills.push(`<span class="sb-metric">소모 <strong>${formatSkillCost(sk)}</strong></span>`);
  pills.push(
    `<span class="sb-metric">쿨다운 <strong>${sk.isBasicReplace ? '평타 주기' : `${sk.cooldown}s`}</strong></span>`
  );
  if (Number(sk.damageMult) > 0) {
    const multText =
      Number(sk.shots) > 1
        ? `${Math.round(sk.damageMult * 100)}% × ${sk.shots}`
        : `${Math.round(sk.damageMult * 100)}%`;
    pills.push(`<span class="sb-metric">위력 <strong>${multText}</strong></span>`);
  }
  if (Number(sk.duration) > 0) {
    pills.push(`<span class="sb-metric">지속 <strong>${sk.duration}s</strong></span>`);
  }
  if (Number(sk.healBase) > 0) {
    const estHeal = Math.round(sk.healBase + Math.max(1, Number(level) || 1) * (Number(sk.healPerLv) || 0));
    pills.push(`<span class="sb-metric">예상 회복 <strong>+${estHeal}</strong></span>`);
  }
  if (Number(sk.mpDrainBase) > 0) {
    const estMp = Math.round(sk.mpDrainBase + Math.max(1, Number(level) || 1) * (Number(sk.mpDrainPerLv) || 0));
    pills.push(`<span class="sb-metric">MP 회수 <strong>+${estMp}</strong></span>`);
  }
  if (Number(sk.mpRecoverBase) > 0) {
    const estMp = Math.round(sk.mpRecoverBase + Math.max(1, Number(level) || 1) * (Number(sk.mpRecoverPerLv) || 0));
    pills.push(`<span class="sb-metric">MP 전환 <strong>+${estMp}</strong></span>`);
  }
  if (Number(sk.bindDuration) > 0) {
    pills.push(`<span class="sb-metric">둔화 <strong>${Math.round((sk.slowRatio || 0.6) * 100)}% (${sk.bindDuration}s)</strong></span>`);
  }
  if (Number(sk.damageReduction) > 0) {
    pills.push(`<span class="sb-metric">피해감소 <strong>${Math.round(sk.damageReduction * 100)}%</strong></span>`);
  }
  if (Number(sk.aggroRadius) > 0) {
    pills.push(`<span class="sb-metric">위협집중 <strong>${sk.aggroRadius}타일</strong></span>`);
  }
  if (Number(sk.atkSpeedBonus) > 0) {
    pills.push(`<span class="sb-metric">공속 <strong>+${Math.round(sk.atkSpeedBonus * 100)}%</strong></span>`);
  }
  if (Number(sk.critBonus) > 0) {
    pills.push(`<span class="sb-metric">치명확률 <strong>+${Math.round(sk.critBonus * 100)}%</strong></span>`);
  }
  if (Number(sk.critDamageBonus) > 0) {
    pills.push(`<span class="sb-metric">치명위력 <strong>+${Math.round(sk.critDamageBonus * 100)}%</strong></span>`);
  }
  if (Number(sk.doubleHitBonus) > 0) {
    pills.push(`<span class="sb-metric">이중타격 <strong>+${Math.round(sk.doubleHitBonus * 100)}%</strong></span>`);
  }
  if (Number(sk.vsTags?.undead) > 0) {
    pills.push(`<span class="sb-metric">언데드 특효 <strong>+${Math.round(sk.vsTags.undead * 100)}%</strong></span>`);
  }
  return pills.join('');
}

export function createSkillBookPanelController({
  getState,
  getLayoutState,
  getSkillTreeState,
  assignQuickslot,
  clearQuickslot,
  resetQuickslots,
  setSkillAutoEnabled,
  setBasicReplaceEnabled,
  useClassSkill,
  learnSkillTome,
  drawIconToCanvas,
  onAfterMutate
} = {}) {
  let selectedSkillId = null;
  let feedback = null;
  let learnInFlight = false;

  function clearFeedback() {
    feedback = null;
  }

  function setFeedback(tone, text) {
    feedback = { tone, text };
  }

  function ensureSelection(skills) {
    if (!Array.isArray(skills) || skills.length === 0) {
      selectedSkillId = null;
      return null;
    }
    const found = skills.find((s) => s.id === selectedSkillId);
    if (found) return found;
    selectedSkillId = skills[0].id;
    return skills[0];
  }

  function getLiveSignature() {
    const st = getState?.();
    const tree = getSkillTreeState?.();
    if (!st?.player || !tree) return '';
    return JSON.stringify([
      tree.classId,
      tree.level,
      tree.basicReplaceEnabled,
      tree.quickslots,
      tree.skills.map((s) => [
        s.id,
        s.unlocked,
        s.autoEnabled,
        Boolean(s.tomeLearned),
        Number(s.ownedTomeCount || 0)
      ])
    ]);
  }

  function render(containerEl) {
    if (!containerEl) return;
    const st = getState?.();
    const tree = getSkillTreeState?.();
    if (!st?.player || !tree) return;

    const p = st.player;
    const cls = GameData.CLASSES[p.classId] || GameData.CLASSES.knight;
    const skills = tree.skills || [];
    const quickslots = Array.isArray(tree.quickslots) ? tree.quickslots : [null, null, null];
    const selected = ensureSelection(skills);
    const layoutState = getLayoutState?.();
    const useSplit = resolveSkillModalSplit(layoutState);

    const basicStatus = resolveBasicReplaceHudStatus({
      cls,
      player: p,
      derivedStats: st.derivedStats
    });

    containerEl.innerHTML = '';
    const scaffold = createSplitModalContainer(document, {
      isSplit: useSplit,
      extraClass: 'skillbook-split-layout'
    });
    containerEl.appendChild(scaffold.wrap);

    // ------------------------------------------------------------------
    // 좌측(또는 portrait 상단): 클래스 헤더 + 3칸 퀵슬롯 미리보기 + 전체 고유 스킬 목록
    // ------------------------------------------------------------------
    const unlockedCount = skills.filter((s) => s.unlocked).length;
    const slotPreviewHtml = SKILL_QUICKSLOT_HOTKEYS.map((slotMeta) => {
      const assignedId = quickslots[slotMeta.index] || null;
      const assignedSk = assignedId ? skills.find((s) => s.id === assignedId) : null;
      const isSelectedSlot = assignedId && selected?.id === assignedId;
      return `
        <button type="button" class="sb-slot-chip ${assignedSk ? 'filled' : 'empty'} ${isSelectedSlot ? 'is-selected' : ''}" data-sb-preview-slot="${slotMeta.index}" title="${escapeHtml(slotMeta.label)}">
          <span class="sb-slot-key">${escapeHtml(slotMeta.keyBadge)}</span>
          <span class="sb-slot-name">${escapeHtml(assignedSk ? assignedSk.name : '비어있음')}</span>
        </button>
      `;
    }).join('');

    const listRowsHtml = skills
      .map((sk) => {
        const isSel = selected?.id === sk.id;
        const assignedIdx = quickslots.indexOf(sk.id);
        const slotTag = sk.isBasicReplace
          ? `<span class="sb-tag is-replace">${tree.basicReplaceEnabled ? '평타대체 ON' : '평타대체 OFF'}</span>`
          : assignedIdx >= 0
            ? `<span class="sb-tag is-slot">슬롯 ${SKILL_QUICKSLOT_HOTKEYS[assignedIdx].keyBadge}</span>`
            : '';
        const autoTag = !sk.isBasicReplace
          ? `<span class="sb-tag ${sk.autoEnabled ? 'is-auto-on' : 'is-auto-off'}">${sk.autoEnabled ? 'AUTO' : '수동'}</span>`
          : '';
        const isTomeUnlock = sk.unlockType === 'tome';
        const lockTag = isTomeUnlock
          ? sk.unlocked
            ? `<span class="sb-tag is-tome-unlocked">✦ 비전 Lv.${sk.unlockLevel}</span>`
            : `<span class="sb-tag is-tome-locked">[Lv.${sk.unlockLevel} · 비전 각인서 필요]</span>${
                Number(sk.ownedTomeCount) > 0
                  ? `<span class="sb-tag is-tome-ready">각인서 보유(${sk.ownedTomeCount})</span>`
                  : ''
              }`
          : sk.unlocked
            ? `<span class="sb-tag is-unlocked">Lv.${sk.unlockLevel}</span>`
            : `<span class="sb-tag is-locked">🔒 Lv.${sk.unlockLevel}</span>`;

        return `
          <button type="button" class="sb-skill-row ${isSel ? 'selected' : ''} ${sk.unlocked ? '' : 'is-locked'}" data-sb-skill-id="${escapeHtml(sk.id)}">
            <canvas class="sb-row-icon" width="30" height="30" data-sb-icon="${escapeHtml(sk.icon || 'ui_skill')}"></canvas>
            <div class="sb-row-body">
              <div class="sb-row-top">
                <strong class="sb-row-name">${escapeHtml(sk.name)}</strong>
                <span class="sb-row-cost">${escapeHtml(formatSkillCost(sk))} · ${sk.isBasicReplace ? '평타' : `${sk.cooldown}s`}</span>
              </div>
              <div class="sb-row-tags">${lockTag}${slotTag}${autoTag}</div>
            </div>
          </button>
        `;
      })
      .join('');

    scaffold.left.innerHTML = `
      <div class="sb-left-header">
        <div class="sb-class-pill">
          <strong>${escapeHtml(cls.name)}</strong>
          <span>고유 스킬 ${unlockedCount}/${skills.length}종 해금</span>
        </div>
        <button type="button" class="btn-classic sb-reset-btn" data-sb-action="reset">기본 배치</button>
      </div>
      <div class="sb-quickslot-strip" aria-label="메인 HUD 스킬 퀵슬롯 3칸">
        ${slotPreviewHtml}
      </div>
      <div class="sb-skill-list" role="listbox" aria-label="클래스 고유 스킬 목록">
        ${listRowsHtml}
      </div>
    `;

    // ------------------------------------------------------------------
    // 우측(또는 portrait 하단): 선택 스킬 상세 · 퀵슬롯 배정 · 오토/평타 대체 토글
    // ------------------------------------------------------------------
    if (!selected) {
      scaffold.right.innerHTML = `<div class="modal-split-placeholder">표시할 스킬이 없습니다.</div>`;
    } else {
      const assignedIdx = quickslots.indexOf(selected.id);
      const canSlot = selected.unlocked && !selected.isBasicReplace;
      const slotButtonsHtml = selected.isBasicReplace
        ? `
          <div class="sb-basic-replace-box">
            <div class="sb-toggle-row">
              <div>
                <strong>평타 대체 (마력 탄환)</strong>
                <div class="sb-toggle-sub">기본 공격 주기를 소비해 단일 마법 공격으로 치환 (이중 타격 없음)</div>
              </div>
              <button type="button" class="btn-classic sb-toggle-btn ${tree.basicReplaceEnabled ? 'is-on' : 'is-off'}" data-sb-action="toggle-basic-replace" ${selected.unlocked ? '' : 'disabled'}>
                ${tree.basicReplaceEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
            ${
              basicStatus
                ? `<div class="sb-replace-status is-${basicStatus.mode}">${escapeHtml(basicStatus.detailText)}</div>`
                : ''
            }
          </div>
        `
        : `
          <div class="sb-control-section">
            <div class="sb-section-label">메인 HUD 퀵슬롯 배정 (3칸 고정 · 중복 자동 이동)</div>
            <div class="sb-slot-actions">
              ${SKILL_QUICKSLOT_HOTKEYS.map((slotMeta) => {
                const isHere = assignedIdx === slotMeta.index;
                return `
                  <button type="button" class="btn-classic sb-slot-assign-btn ${isHere ? 'is-active' : ''}" data-sb-assign-slot="${slotMeta.index}" ${canSlot ? '' : 'disabled'}>
                    ${escapeHtml(slotMeta.label)}${isHere ? ' ✓' : ''}
                  </button>
                `;
              }).join('')}
              <button type="button" class="btn-classic sb-slot-clear-btn" data-sb-action="clear-selected" ${assignedIdx >= 0 ? '' : 'disabled'}>
                슬롯 해제
              </button>
            </div>
          </div>
          <div class="sb-control-section">
            <div class="sb-toggle-row">
              <div>
                <strong>스마트 오토 자동 발동</strong>
                <div class="sb-toggle-sub">로컬 저장소에 즉시 반영 (서버 DB 추가 부하 없음)</div>
              </div>
              <button type="button" class="btn-classic sb-toggle-btn ${selected.autoEnabled ? 'is-on' : 'is-off'}" data-sb-action="toggle-auto" ${selected.unlocked ? '' : 'disabled'}>
                ${selected.autoEnabled ? '오토 ON' : '오토 OFF'}
              </button>
            </div>
          </div>
        `;

      const isSelectedTome = selected.unlockType === 'tome';
      const reqTomeLabel = selected.requiredTomeName || `비전 각인서: ${selected.name}`;
      const ownedTomeCnt = Math.max(0, Number(selected.ownedTomeCount) || 0);
      const canLearnTomeNow =
        isSelectedTome &&
        !selected.unlocked &&
        ownedTomeCnt > 0 &&
        tree.level >= selected.unlockLevel &&
        typeof learnSkillTome === 'function';

      const tomeLearnBoxHtml =
        isSelectedTome && !selected.unlocked
          ? `
            <div class="sb-tome-learn-box">
              <div class="sb-tome-badge-line">
                <span class="sb-tag is-tome-locked">[Lv.${selected.unlockLevel} · 비전 각인서 필요]</span>
                <span class="sb-tome-req-name">${escapeHtml(reqTomeLabel)}</span>
              </div>
              <div class="sb-tome-source-hint">
                획득처: 상급 몬스터·잿불왕 무덤군주 희귀 드롭 또는 대장장이 철루 [제작 공방] 비전 합성 (인벤토리 클릭 시 즉시 습득)
              </div>
              ${
                ownedTomeCnt > 0 && typeof learnSkillTome === 'function'
                  ? `<button type="button" class="btn-classic gold sb-tome-learn-btn" data-sb-action="learn-tome" ${canLearnTomeNow && !learnInFlight ? '' : 'disabled'}>
                      ${
                        learnInFlight
                          ? '비전 각인 처리 중...'
                          : tree.level >= selected.unlockLevel
                            ? `📖 [${escapeHtml(reqTomeLabel)}] 지금 습득 (보유 ${ownedTomeCnt}개)`
                            : `🔒 Lv.${selected.unlockLevel} 달성 후 습득 가능 (각인서 ${ownedTomeCnt}개 보유)`
                      }
                    </button>`
                  : ''
              }
            </div>
          `
          : '';

      const lockNoticeHtml = !selected.unlocked
        ? feedback
          ? `<div class="sb-feedback is-${feedback.tone === 'err' ? 'err' : 'ok'}">${escapeHtml(feedback.text)}</div>`
          : isSelectedTome
            ? `<div class="sb-feedback is-err">🔒 [Lv.${selected.unlockLevel} · 비전 각인서 필요] — ${
                tree.level < selected.unlockLevel
                  ? `Lv.${selected.unlockLevel} 달성(현재 Lv.${tree.level}) 및 [${escapeHtml(reqTomeLabel)}] 습득이 필요합니다.`
                  : `레벨 조건을 충족했습니다. 인벤토리에서 [${escapeHtml(reqTomeLabel)}]을(를) 사용하면 영구 해금됩니다.`
              }</div>`
            : `<div class="sb-feedback is-err">🔒 Lv.${selected.unlockLevel} 달성 시 해금됩니다. (현재 Lv.${tree.level}, ${selected.deficitLevels}레벨 필요)</div>`
        : feedback
          ? `<div class="sb-feedback is-${feedback.tone === 'err' ? 'err' : 'ok'}">${escapeHtml(feedback.text)}</div>`
          : `<div class="sb-feedback is-info">설정은 기기 로컬 저장소에 즉시 보관되며, 단축키 K 또는 ESC로 닫습니다.</div>`;

      scaffold.right.innerHTML = `
        <div class="sb-detail-panel">
          <div class="sb-detail-head">
            <canvas class="sb-detail-icon" width="38" height="38" data-sb-icon="${escapeHtml(selected.icon || 'ui_skill')}"></canvas>
            <div class="sb-detail-title-wrap">
              <div class="sb-detail-title-row">
                <strong>${escapeHtml(selected.name)}</strong>
                <span class="sb-kind-pill">${escapeHtml(formatSkillKindLabel(selected))}</span>
              </div>
              <div class="sb-detail-desc">${escapeHtml(selected.desc || '')}</div>
            </div>
          </div>

          <div class="sb-metrics-grid">
            ${buildSkillMetricsHtml(selected, tree.level)}
          </div>

          ${tomeLearnBoxHtml}
          ${slotButtonsHtml}
          ${lockNoticeHtml}

          ${
            !selected.isBasicReplace
              ? `<button type="button" class="btn-classic primary sb-cast-now-btn" data-sb-action="cast-now" ${selected.unlocked ? '' : 'disabled'}>
                  ${
                    selected.unlocked
                      ? `[${escapeHtml(selected.name)}] 즉시 시전`
                      : isSelectedTome
                        ? `[Lv.${selected.unlockLevel} · 비전 각인서 필요]`
                        : `Lv.${selected.unlockLevel} 해금 필요`
                  }
                </button>`
              : ''
          }
        </div>
      `;
    }

    // 픽셀 아이콘 캔버스 일괄 드로잉
    containerEl.querySelectorAll('canvas[data-sb-icon]').forEach((cvs) => {
      drawIconToCanvas?.(cvs, cvs.dataset.sbIcon);
    });

    // 이벤트 바인딩
    containerEl.querySelectorAll('[data-sb-skill-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedSkillId = btn.dataset.sbSkillId;
        clearFeedback();
        render(containerEl);
      });
    });

    containerEl.querySelectorAll('[data-sb-preview-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.sbPreviewSlot);
        const sid = quickslots[idx];
        if (sid) {
          selectedSkillId = sid;
          clearFeedback();
          render(containerEl);
        }
      });
    });

    const resetBtn = containerEl.querySelector('[data-sb-action="reset"]');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        resetQuickslots?.();
        setFeedback('ok', '클래스 기본 퀵슬롯 배치로 복원했습니다.');
        onAfterMutate?.();
        render(containerEl);
      });
    }

    containerEl.querySelectorAll('[data-sb-assign-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!selected) return;
        const slotIndex = Number(btn.dataset.sbAssignSlot);
        const res = assignQuickslot?.(slotIndex, selected.id);
        if (res?.ok) {
          const badge = SKILL_QUICKSLOT_HOTKEYS[slotIndex]?.keyBadge || String(slotIndex + 1);
          setFeedback('ok', `[${selected.name}] 스킬을 퀵슬롯 [${badge}]에 배정했습니다.`);
          onAfterMutate?.();
        } else if (res?.code === SKILL_QUICKSLOT_CODES.SKILL_LOCKED) {
          if (selected.unlockType === 'tome' && !selected.tomeLearned) {
            setFeedback(
              'err',
              `[Lv.${res.requiredLevel} · 비전 각인서 필요] — 각인서를 습득한 뒤 퀵슬롯에 등록할 수 있습니다.`
            );
          } else {
            setFeedback('err', `Lv.${res.requiredLevel} 달성 후 퀵슬롯에 등록할 수 있습니다.`);
          }
        } else {
          setFeedback('err', '퀵슬롯 배정에 실패했습니다.');
        }
        render(containerEl);
      });
    });

    const clearBtn = containerEl.querySelector('[data-sb-action="clear-selected"]');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        if (!selected) return;
        const idx = quickslots.indexOf(selected.id);
        if (idx >= 0) {
          clearQuickslot?.(idx);
          setFeedback('ok', `[${selected.name}] 스킬의 퀵슬롯 배정을 해제했습니다.`);
          onAfterMutate?.();
          render(containerEl);
        }
      });
    }

    const autoBtn = containerEl.querySelector('[data-sb-action="toggle-auto"]');
    if (autoBtn) {
      autoBtn.addEventListener('click', () => {
        if (!selected || !selected.unlocked) return;
        const nextFlag = !selected.autoEnabled;
        const res = setSkillAutoEnabled?.(selected.id, nextFlag);
        if (res?.ok) {
          setFeedback('ok', `[${selected.name}] 스마트 오토 발동이 ${nextFlag ? 'ON' : 'OFF'} 되었습니다.`);
          onAfterMutate?.();
          render(containerEl);
        }
      });
    }

    const basicRepBtn = containerEl.querySelector('[data-sb-action="toggle-basic-replace"]');
    if (basicRepBtn) {
      basicRepBtn.addEventListener('click', () => {
        const nextFlag = !tree.basicReplaceEnabled;
        const res = setBasicReplaceEnabled?.(nextFlag);
        if (res?.ok) {
          setFeedback(
            'ok',
            nextFlag
              ? '[마력 탄환] 평타 대체가 켜졌습니다. 보존 MP 이하 시 MP 0 평타로 자동 폴백됩니다.'
              : '[마력 탄환] 평타 대체가 꺼졌습니다. 일반 단일 평타(MP 0)를 사용합니다.'
          );
          onAfterMutate?.();
          render(containerEl);
        }
      });
    }

    const learnTomeBtn = containerEl.querySelector('[data-sb-action="learn-tome"]');
    if (learnTomeBtn) {
      learnTomeBtn.addEventListener('click', async () => {
        if (!selected || !selected.requiredTomeId || learnInFlight || typeof learnSkillTome !== 'function') {
          return;
        }
        learnInFlight = true;
        clearFeedback();
        render(containerEl);
        try {
          const res = await learnSkillTome(selected.requiredTomeId);
          if (res?.ok) {
            setFeedback(
              'ok',
              `✦ 비전 각인 완료! 상위 스킬 [${res.skillName || selected.name}] 잠금이 해제되었습니다!`
            );
            onAfterMutate?.();
          } else {
            setFeedback('err', res?.error || '비전 각인서 습득에 실패했습니다.');
          }
        } catch (err) {
          setFeedback('err', err?.message || '비전 각인서 습득 중 오류가 발생했습니다.');
        } finally {
          learnInFlight = false;
          if (containerEl.isConnected) {
            render(containerEl);
          }
        }
      });
    }

    const castNowBtn = containerEl.querySelector('[data-sb-action="cast-now"]');
    if (castNowBtn) {
      castNowBtn.addEventListener('click', () => {
        if (!selected) return;
        const res = useClassSkill?.(selected.id, { enforceUnlockLevel: true });
        if (res?.ok) {
          setFeedback('ok', `[${selected.name}] 스킬을 시전했습니다.`);
        } else if (res?.code === 'SKILL_LOCKED') {
          if (selected.unlockType === 'tome' && !selected.tomeLearned) {
            setFeedback(
              'err',
              `[Lv.${res.requiredLevel} · 비전 각인서 필요] — 각인서를 습득해야 시전할 수 있습니다.`
            );
          } else {
            setFeedback('err', `Lv.${res.requiredLevel} 달성 시 시전할 수 있습니다.`);
          }
        } else {
          setFeedback('err', '현재 조건(MP/쿨다운/대상/안전지대)에서 시전할 수 없습니다.');
        }
        onAfterMutate?.();
        render(containerEl);
      });
    }
  }

  function close() {
    clearFeedback();
  }

  return {
    render,
    close,
    getLiveSignature,
    getSelectedSkillId: () => selectedSkillId,
    setSelectedSkillId: (id) => {
      selectedSkillId = id || null;
      clearFeedback();
    }
  };
}
