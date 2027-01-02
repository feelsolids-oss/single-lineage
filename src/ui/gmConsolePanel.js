/* ==========================================================================
   gmConsolePanel.js - [Phase C30] 테스트용 운영자(is_gm) 통합 콘솔 UI 컨트롤러
   - 4개 탭 구성:
     1) ⚔ 캐릭터·전투·해금 (무적, 공격 배율, 레벨·직업 전환, 뎅/성향 조절, 궁극기·동행·도감·형상/가속 해금)
     2) 🎁 아이템·강화·감정 생성기 (전체 아이템 검색/분류, +0~+30 강화, 미감정/감정 8종 접두×1~5단계 지정 지급, 올인원 보급 키트, 가방 정리)
     3) 🌀 월드·보스·증명의 탑 (12맵 즉시 텔레포트, 6대 보스 로컬 격리 소환, 몬스터 일괄 처치, 낮/황혼/밤 전환, 증명의 탑 1~20단계 점프)
     4) 📢 운영 공지·격리 상태 (전광판 공지 즉시 발송 및 9중 물리 격리 보안 점검표)
   ========================================================================== */

import { GameData } from '../data/gameData.js';
import { mountPixelIconInElement } from '../gfx/uiAtlas.js';
import { isEquipmentTemplate } from '../core/equipCollection.js';
import {
  EQUIP_AFFIX_IDS,
  EQUIP_AFFIX_TIERS,
  EQUIP_AFFIX_TIER_META,
  getEquipAffix
} from '../core/equipAffixes.js';
import { TACTICAL_FORMS } from '../core/tacticalForms.js';
import { ABYSS_RIFT_MAX_TIER } from '../core/abyssRiftRaid.js';
import {
  GM_DAMAGE_MULTIPLIERS,
  GM_WORLD_CLOCK_MODES,
  GM_CURRENCY_PRESETS,
  GM_ALIGNMENT_PRESETS,
  GM_SLOT_FILTER_OPTIONS,
  GM_RARITY_FILTER_OPTIONS,
  isGmCharacter,
  isHeroPlusRarity,
  filterGmItemCatalog
} from '../core/gmConsole.js';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const RARITY_LABELS = Object.freeze({
  legendary: '전설',
  legend: '전설',
  hero: '영웅',
  unique: '영웅',
  rare: '희귀',
  uncommon: '고급',
  common: '일반'
});

const CLASS_OPTIONS = Object.freeze([
  Object.freeze({ id: 'knight', label: '철갑기사' }),
  Object.freeze({ id: 'elf', label: '숲의 엘프' }),
  Object.freeze({ id: 'wizard', label: '흑마법사' }),
  Object.freeze({ id: 'dark', label: '그림자 암살자' })
]);

const MAP_ORDER = Object.freeze([
  'whisper_isle',
  'dawn_meadow',
  'ash_forest',
  'waveend_isle',
  'scale_valley',
  'hellfire_plain',
  'forgotten_crypt_b1',
  'forgotten_crypt_b2',
  'abyss_altar_b3',
  'sanctuary_citadel',
  'black_scale_canyon',
  'ashen_wyrm_lair'
]);

const BOSS_IDS = Object.freeze([
  'ember_tomb_lord',
  'ossuary_warden_morga',
  'abyss_lord_valkar',
  'sanctuary_relic_warden',
  'black_scale_overlord',
  'ashen_archwyrm_velkor'
]);

export function createGmConsolePanelController({
  getState,
  getGmState,
  executeGmCommand,
  onCloseModal
} = {}) {
  let activeTab = 'character'; // 'character' | 'items' | 'world' | 'ops'
  let busy = false;
  let feedback = null; // { tone: 'ok' | 'warn' | 'err', text: string }

  // 아이템 탭 드래프트 상태
  let itemQuery = '';
  let itemSlotFilter = 'all';
  let itemRarityFilter = 'all';
  let selectedItemId = 'staff_ember';
  let itemEnhance = 0;
  let itemQty = 1;
  let itemIdentified = true;
  let itemAffixId = 'fierce';
  let itemAffixTier = 5;

  // 캐릭터/월드/운영 드래프트 상태
  let customLevel = 60;
  let customCurrency = 10000000;
  let selectedFormId = 'form_valtra_archon';
  let selectedBossId = '';
  let allowDuplicateBoss = false;
  let selectedTowerStage = 1;
  let selectedRiftTier = 1;
  let noticeTone = 'gold';
  let noticeText = '';

  let activeContainer = null;

  function openWithContext(tabParam = null) {
    feedback = null;
    if (tabParam === 'character' || tabParam === 'items' || tabParam === 'world' || tabParam === 'ops') {
      activeTab = tabParam;
    }
    const st = getState?.();
    if (st?.player) {
      customLevel = Math.max(1, Math.min(60, Number(st.player.level) || 60));
    }
  }

  function close() {
    activeContainer = null;
    busy = false;
  }

  async function runAction(action, payload = {}, { closeAfter = false } = {}) {
    if (busy) return;
    busy = true;
    render(activeContainer);
    try {
      const res = await executeGmCommand?.(action, payload);
      if (res?.ok) {
        feedback = {
          tone: 'ok',
          text: res.summary || '운영자 명령이 정상 적용되었습니다.'
        };
        if (closeAfter) {
          busy = false;
          onCloseModal?.();
          return;
        }
      } else {
        feedback = {
          tone: 'err',
          text: res?.error || '명령 실행 중 오류가 발생했습니다.'
        };
      }
    } catch (err) {
      feedback = {
        tone: 'err',
        text: err?.message || '명령 실행 중 예외가 발생했습니다.'
      };
    } finally {
      busy = false;
      if (activeContainer) {
        render(activeContainer);
      }
    }
  }

  function renderCharacterTab(st, gmSt) {
    const p = st.player;
    const d = st.derivedStats || {};
    const curGold = Number(p.cur ?? p.gold ?? 0).toLocaleString();
    const curAlign = Math.round(Number(p.alignment ?? 500));

    return `
      <div class="gmc-grid-two">
        <section class="gmc-card">
          <div class="gmc-card-title">🛡 실시간 전투 치트 (로컬 격리 인스턴스)</div>
          <div class="gmc-stat-strip">
            <span>체력 <strong>${Math.round(p.hp || 0).toLocaleString()} / ${Math.round(d.maxHp || p.hp || 1).toLocaleString()}</strong></span>
            <span>실효 공격력 <strong>${Math.round(d.atk || 0).toLocaleString()}</strong></span>
            <span>방어력 <strong>${Math.round(d.def || 0).toLocaleString()}</strong></span>
          </div>
          <div class="gmc-btn-row">
            <button type="button" class="gmc-btn ${gmSt.godMode ? 'is-active-gold' : ''}" data-gm-act="toggle_god_mode" ${busy ? 'disabled' : ''}>
              ${gmSt.godMode ? '🛡 무적 모드: ON (피격 0)' : '⚔ 무적 모드: OFF'}
            </button>
            <button type="button" class="gmc-btn accent" data-gm-act="full_heal" ${busy ? 'disabled' : ''}>
              ✨ HP/MP 100% & 스킬 쿨초기화
            </button>
          </div>
          <div class="gmc-sub-label">⚡ 공격력 배율 (평타·스킬·동행 일괄 배수)</div>
          <div class="gmc-chip-row">
            ${GM_DAMAGE_MULTIPLIERS.map(
              (m) => `
              <button
                type="button"
                class="gmc-chip ${gmSt.damageMultiplier === m ? 'is-active' : ''}"
                data-gm-dmg-mult="${m}"
                ${busy ? 'disabled' : ''}
              >${m}배 (${m}x)</button>
            `
            ).join('')}
          </div>
        </section>

        <section class="gmc-card">
          <div class="gmc-card-title">👑 레벨(Lv.1~60) & 4직업 즉시 전환</div>
          <div class="gmc-sub-label">현재: <strong>Lv.${p.level} ${escapeHtml(p.className)}</strong></div>
          <div class="gmc-chip-row">
            ${[1, 15, 30, 45, 52, 60]
              .map(
                (lv) => `
                <button
                  type="button"
                  class="gmc-chip ${Number(p.level) === lv ? 'is-active' : ''}"
                  data-gm-set-lv="${lv}"
                  ${busy ? 'disabled' : ''}
                >Lv.${lv}</button>
              `
              )
              .join('')}
          </div>
          <div class="gmc-inline-form">
            <input type="number" id="gmcInputLevel" class="gmc-input" min="1" max="60" value="${customLevel}" />
            <button type="button" class="gmc-btn" id="gmcBtnApplyLevel" ${busy ? 'disabled' : ''}>지정 레벨 적용</button>
          </div>
          <div class="gmc-sub-label">혈통(직업) 원클릭 변경</div>
          <div class="gmc-chip-row">
            ${CLASS_OPTIONS.map(
              (cls) => `
              <button
                type="button"
                class="gmc-chip ${p.classId === cls.id ? 'is-active' : ''}"
                data-gm-set-class="${cls.id}"
                ${busy ? 'disabled' : ''}
              >${escapeHtml(cls.label)}</button>
            `
            ).join('')}
          </div>
        </section>

        <section class="gmc-card">
          <div class="gmc-card-title">💰 테스트 뎅(화폐) & 성향치(0~1000)</div>
          <div class="gmc-sub-label">현재 보유: <strong>${curGold} 뎅</strong> (거래·거래소·우편 외부 유출 차단됨)</div>
          <div class="gmc-chip-row">
            ${GM_CURRENCY_PRESETS.map(
              (pr, idx) => `
              <button type="button" class="gmc-chip" data-gm-cur-idx="${idx}" ${busy ? 'disabled' : ''}>
                ${escapeHtml(pr.label)}
              </button>
            `
            ).join('')}
          </div>
          <div class="gmc-inline-form">
            <input type="number" id="gmcInputCurrency" class="gmc-input" min="0" max="999999999" step="10000" value="${customCurrency}" />
            <button type="button" class="gmc-btn" id="gmcBtnSetCurrency" ${busy ? 'disabled' : ''}>보유량 직접 설정</button>
          </div>

          <div class="gmc-sub-label">성향 5단계 즉시 전환 (현재: <strong>${curAlign}점</strong>)</div>
          <div class="gmc-chip-row">
            ${GM_ALIGNMENT_PRESETS.map(
              (al) => `
              <button
                type="button"
                class="gmc-chip ${Math.abs(curAlign - al.score) <= 40 ? 'is-active' : ''}"
                data-gm-set-align="${al.score}"
                ${busy ? 'disabled' : ''}
              >${escapeHtml(al.label)}</button>
            `
            ).join('')}
          </div>
        </section>

        <section class="gmc-card">
          <div class="gmc-card-title">⚜ 궁극 스킬 · 동행 · 수집 도감 · 전술 형상</div>
          <div class="gmc-btn-row">
            <button type="button" class="gmc-btn accent" data-gm-act="unlock_skills_companions" ${busy ? 'disabled' : ''}>
              📖 비전 각인서 4종 + 동행 4종 해금
            </button>
            <button type="button" class="gmc-btn" data-gm-act="unlock_all_collection" ${busy ? 'disabled' : ''}>
              📜 수집 도감 ${Object.values(GameData.ITEMS || {}).filter(isEquipmentTemplate).length * 2}인장 일괄 완성
            </button>
            <button type="button" class="gmc-btn danger-soft" data-gm-act="reset_collection" ${busy ? 'disabled' : ''}>
              도감 초기화
            </button>
          </div>
          <div class="gmc-sub-label">고대 유물 각인(Lv.60 초과 EXP) & 10-슬롯 장비 각성 테스트</div>
          <div class="gmc-btn-row">
            <button type="button" class="gmc-btn accent" data-gm-act="grant_relic_exp" ${busy ? 'disabled' : ''}>
              🔥 +500만 유물 EXP
            </button>
            <button type="button" class="gmc-btn" data-gm-act="max_ancient_relics" ${busy ? 'disabled' : ''}>
              🏺 유물 40단계 완성
            </button>
            <button type="button" class="gmc-btn" data-gm-act="max_slot_awakenings" ${busy ? 'disabled' : ''}>
              ⚡ 10슬롯 ★5 각성
            </button>
            <button type="button" class="gmc-btn danger-soft" data-gm-act="reset_ancient_relics" ${busy ? 'disabled' : ''}>
              유물·각성 초기화
            </button>
          </div>
          <div class="gmc-sub-label">1·2단 가속 + 6단계 전술 형상 즉시 적용 (60분)</div>
          <div class="gmc-inline-form">
            <select id="gmcSelectForm" class="gmc-select">
              ${TACTICAL_FORMS.map(
                (f) => `
                <option value="${escapeHtml(f.id)}" ${selectedFormId === f.id ? 'selected' : ''}>
                  [Lv.${f.unlockLevel}] ${escapeHtml(f.name)} (공속 +${Math.round((f.atkSpeedBonus || 0) * 100)}%)
                </option>
              `
              ).join('')}
            </select>
            <button type="button" class="gmc-btn accent" id="gmcBtnApplyTempo" ${busy ? 'disabled' : ''}>가속+형상 적용</button>
            <button type="button" class="gmc-btn" id="gmcBtnClearTempo" ${busy ? 'disabled' : ''}>해제</button>
          </div>
        </section>
      </div>
    `;
  }

  function renderItemsTab(st) {
    const p = st.player;
    const allItems = filterGmItemCatalog(GameData.ITEMS, {
      query: itemQuery,
      slotFilter: itemSlotFilter,
      rarityFilter: itemRarityFilter
    });

    const selectedItem =
      GameData.ITEMS?.[selectedItemId] ||
      allItems[0] ||
      Object.values(GameData.ITEMS || {})[0] ||
      null;
    if (selectedItem && selectedItem.id !== selectedItemId) {
      selectedItemId = selectedItem.id;
    }

    const isEquip = isEquipmentTemplate(selectedItem);
    const isHeroPlus = isEquip && isHeroPlusRarity(selectedItem);
    const bagCount = Array.isArray(p?.bagEquips) ? p.bagEquips.length : 0;

    return `
      <div class="gmc-top-kit-bar">
        <button type="button" class="gmc-btn accent" data-gm-act="grant_test_kit" ${busy ? 'disabled' : ''}>
          🧰 강화·감정·제작·도핑 올인원 보급 세트 지급 (25종 전량 귀속)
        </button>
        <button type="button" class="gmc-btn danger-soft" data-gm-act="clear_bag" ${busy ? 'disabled' : ''}>
          🗑 가방 미장착 아이템 비우기 (잠금 장비 보호 · 현재 장비가방 ${bagCount}/150칸)
        </button>
      </div>

      <div class="gmc-items-split">
        <div class="gmc-catalog-pane">
          <div class="gmc-filter-bar">
            <input
              type="search"
              id="gmcItemSearch"
              class="gmc-input"
              placeholder="아이템 이름 또는 영문 ID 검색..."
              value="${escapeHtml(itemQuery)}"
            />
            <select id="gmcSlotFilter" class="gmc-select">
              ${GM_SLOT_FILTER_OPTIONS.map(
                (opt) => `<option value="${opt.id}" ${itemSlotFilter === opt.id ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
              ).join('')}
            </select>
            <select id="gmcRarityFilter" class="gmc-select">
              ${GM_RARITY_FILTER_OPTIONS.map(
                (opt) => `<option value="${opt.id}" ${itemRarityFilter === opt.id ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
              ).join('')}
            </select>
          </div>
          <div class="gmc-item-count-hint">검색 결과: <strong>${allItems.length}</strong>종 (모든 지급 아이템은 <strong>🔒 귀속</strong>으로 생성됩니다)</div>
          <div class="gmc-item-list">
            ${allItems
              .map((it) => {
                const rKey = String(it.rarity || it.grade || 'common').toLowerCase();
                const rLabel = RARITY_LABELS[rKey] || '일반';
                const active = selectedItem?.id === it.id;
                return `
                  <button
                    type="button"
                    class="gmc-item-row rarity-${escapeHtml(rKey)} ${active ? 'is-selected' : ''}"
                    data-gm-pick-item="${escapeHtml(it.id)}"
                  >
                    <span class="gmc-item-ico" data-gm-icon="${escapeHtml(it.iconType || it.sprite || 'star_iron')}"></span>
                    <span class="gmc-item-meta">
                      <strong class="gmc-item-name">${escapeHtml(it.name)}</strong>
                      <small class="gmc-item-sub">[${escapeHtml(rLabel)}] ${escapeHtml(it.slot || '')} · ${escapeHtml(it.id)}</small>
                    </span>
                  </button>
                `;
              })
              .join('')}
          </div>
        </div>

        <div class="gmc-inspector-pane gmc-card">
          ${
            selectedItem
              ? `
            <div class="gmc-card-title">🎁 선택 아이템 상세 옵션 지정 지급</div>
            <div class="gmc-selected-head">
              <span class="gmc-item-ico large" data-gm-icon="${escapeHtml(selectedItem.iconType || selectedItem.sprite || 'star_iron')}"></span>
              <div>
                <div class="gmc-sel-title">${escapeHtml(selectedItem.name)} <span class="gmc-bound-pill">🔒 귀속 전용</span></div>
                <div class="gmc-sel-id">ID: ${escapeHtml(selectedItem.id)} · 분류: ${escapeHtml(selectedItem.slot)} · 등급: ${escapeHtml(RARITY_LABELS[String(selectedItem.rarity || 'common').toLowerCase()] || '일반')}</div>
              </div>
            </div>

            ${
              isEquip
                ? `
              <div class="gmc-sub-label">강화 단계 (+0 ~ +30)</div>
              <div class="gmc-chip-row">
                ${[0, 6, 10, 15, 20, 25, 30]
                  .map(
                    (enh) => `
                    <button type="button" class="gmc-chip ${itemEnhance === enh ? 'is-active' : ''}" data-gm-enh-preset="${enh}">+${enh}</button>
                  `
                  )
                  .join('')}
                <input type="number" id="gmcInputEnhance" class="gmc-input small" min="0" max="30" value="${itemEnhance}" />
              </div>

              ${
                isHeroPlus
                  ? `
                <div class="gmc-sub-label">영웅·전설 감정 봉인 상태</div>
                <div class="gmc-chip-row">
                  <button type="button" class="gmc-chip ${itemIdentified ? 'is-active' : ''}" data-gm-ident="true">✦ 감정 완료 상태로 지급</button>
                  <button type="button" class="gmc-chip ${!itemIdentified ? 'is-active' : ''}" data-gm-ident="false">❓ 미감정 봉인 상태로 지급 (주문서 테스트)</button>
                </div>
              `
                  : ''
              }

              ${
                !isHeroPlus || itemIdentified
                  ? `
                <div class="gmc-sub-label">감정 접두 각인 (8종) & 티어 (1~5단계)</div>
                <div class="gmc-inline-form">
                  <select id="gmcSelectAffix" class="gmc-select">
                    <option value="" ${!itemAffixId ? 'selected' : ''}>접두 없음 (기본 장비)</option>
                    ${EQUIP_AFFIX_IDS.map((aid) => {
                      const def = getEquipAffix(aid, itemAffixTier);
                      return `<option value="${aid}" ${itemAffixId === aid ? 'selected' : ''}>[${escapeHtml(def?.prefix || aid)}] ${escapeHtml(def?.summary || '')}</option>`;
                    }).join('')}
                  </select>
                  <select id="gmcSelectAffixTier" class="gmc-select" ${!itemAffixId ? 'disabled' : ''}>
                    ${EQUIP_AFFIX_TIERS.map((t) => {
                      const meta = EQUIP_AFFIX_TIER_META[t];
                      return `<option value="${t}" ${itemAffixTier === t ? 'selected' : ''}>${t}단계 (${escapeHtml(meta?.gradeLabel || '')})</option>`;
                    }).join('')}
                  </select>
                </div>
              `
                  : ''
              }

              <div class="gmc-sub-label">생성 개수 (1 ~ 10개)</div>
              <div class="gmc-inline-form">
                <input type="number" id="gmcInputEquipQty" class="gmc-input small" min="1" max="10" value="${Math.min(10, Math.max(1, itemQty))}" />
                <button type="button" class="gmc-btn accent full" id="gmcBtnGrantItem" ${busy ? 'disabled' : ''}>
                  🔒 [귀속] +${itemEnhance} ${escapeHtml(selectedItem.name)} 지급
                </button>
              </div>
            `
                : `
              <div class="gmc-sub-label">지급 수량 (1 ~ 9,999개 스택)</div>
              <div class="gmc-chip-row">
                ${[1, 10, 100, 500, 1000]
                  .map(
                    (q) => `
                    <button type="button" class="gmc-chip ${itemQty === q ? 'is-active' : ''}" data-gm-qty-preset="${q}">${q.toLocaleString()}개</button>
                  `
                  )
                  .join('')}
              </div>
              <div class="gmc-inline-form">
                <input type="number" id="gmcInputStackQty" class="gmc-input small" min="1" max="9999" value="${Math.max(1, itemQty)}" />
                <button type="button" class="gmc-btn accent full" id="gmcBtnGrantItem" ${busy ? 'disabled' : ''}>
                  🔒 [귀속] ${escapeHtml(selectedItem.name)} ×${Math.max(1, itemQty).toLocaleString()} 지급
                </button>
              </div>
            `
            }
          `
              : '<div class="gmc-empty">왼쪽 목록에서 지급할 아이템을 선택하세요.</div>'
          }
        </div>
      </div>
    `;
  }

  function renderWorldTab(st, gmSt) {
    const curMapId = st.player?.mapId || 'whisper_isle';
    const effectiveBossId = selectedBossId || gmSt.mapBossId || 'ashen_archwyrm_velkor';

    return `
      <div class="gmc-grid-two">
        <section class="gmc-card">
          <div class="gmc-card-title">🌀 12개 전 지역 원클릭 텔레포트</div>
          <div class="gmc-sub-label">현재 위치: <strong>${escapeHtml(gmSt.currentMapName)} (${escapeHtml(curMapId)})</strong></div>
          <div class="gmc-map-grid">
            ${MAP_ORDER.map((mid) => {
              const m = GameData.MAPS?.[mid];
              if (!m) return '';
              const bossName = m.bossMonsterId ? GameData.MONSTERS?.[m.bossMonsterId]?.name : null;
              return `
                <button
                  type="button"
                  class="gmc-map-btn ${curMapId === mid ? 'is-current' : ''}"
                  data-gm-teleport="${escapeHtml(mid)}"
                  ${busy ? 'disabled' : ''}
                >
                  <strong>${escapeHtml(m.name)}</strong>
                  <small>${m.isSafeZone ? '안전 마을' : bossName ? `☠ ${escapeHtml(bossName)}` : '일반 사냥터'}</small>
                </button>
              `;
            }).join('')}
          </div>
        </section>

        <section class="gmc-card">
          <div class="gmc-card-title">☠ 보스 즉시 소환 & 몬스터 정리 (로컬 완전 격리)</div>
          <div class="gmc-sub-label">
            생존 몬스터: 일반 <strong>${gmSt.aliveRegularCount}</strong>마리 · 보스 <strong>${gmSt.aliveBossCount}</strong>마리
            <br /><small>※ 소환된 보스와 처치 결과는 운영자 로컬 화면에만 존재하며 일반 유저에게 절대 노출·공유되지 않습니다.</small>
          </div>
          <div class="gmc-inline-form">
            <select id="gmcSelectBoss" class="gmc-select">
              ${BOSS_IDS.map((bid) => {
                const b = GameData.MONSTERS?.[bid];
                if (!b) return '';
                return `<option value="${bid}" ${effectiveBossId === bid ? 'selected' : ''}>[Lv.${b.level}] ${escapeHtml(b.name)} (HP ${Number(b.hp || 0).toLocaleString()})</option>`;
              }).join('')}
            </select>
            <button type="button" class="gmc-btn accent" id="gmcBtnSpawnBoss" ${busy || gmSt.isSafeZone ? 'disabled' : ''}>
              ☠ 선택 보스 소환
            </button>
          </div>
          <label class="gmc-check-row">
            <input type="checkbox" id="gmcChkDupBoss" ${allowDuplicateBoss ? 'checked' : ''} />
            <span>동일 보스 다중 중복 소환 허용</span>
          </label>
          ${gmSt.isSafeZone ? '<div class="gmc-hint-warn">⚠ 속삭임 섬(안전지대)에서는 보스를 소환할 수 없습니다. 왼쪽에서 사냥터로 먼저 이동하세요.</div>' : ''}

          <div class="gmc-btn-row">
            <button type="button" class="gmc-btn" data-gm-kill-mobs="regular" ${busy || gmSt.isSafeZone ? 'disabled' : ''}>
              💥 일반 몬스터 일괄 처치
            </button>
            <button type="button" class="gmc-btn danger-soft" data-gm-kill-mobs="all" ${busy || gmSt.isSafeZone ? 'disabled' : ''}>
              ☠ 보스 포함 전체 처치
            </button>
          </div>

          <div class="gmc-sub-label">🌙 월드 시간대 로컬 프리뷰 (현재 위상: <strong>${escapeHtml(gmSt.worldPhaseId)}</strong>)</div>
          <div class="gmc-chip-row">
            ${GM_WORLD_CLOCK_MODES.map(
              (wm) => `
              <button
                type="button"
                class="gmc-chip ${gmSt.worldClockMode === wm.id ? 'is-active' : ''}"
                data-gm-clock="${wm.id}"
                ${busy ? 'disabled' : ''}
              >${escapeHtml(wm.label)}</button>
            `
            ).join('')}
          </div>

          <div class="gmc-sub-label">🗼 증명의 탑 (1~40단계 · 표층 & 심층 변칙) 즉시 점프 & 기록 초기화</div>
          <div class="gmc-inline-form">
            <select id="gmcSelectTowerStage" class="gmc-select">
              ${Array.from({ length: 40 }, (_, i) => i + 1)
                .map((stg) => `<option value="${stg}" ${selectedTowerStage === stg ? 'selected' : ''}>증명의 탑 ${stg}단계${stg >= 21 ? ' (심층)' : ''}</option>`)
                .join('')}
            </select>
            <button type="button" class="gmc-btn accent" id="gmcBtnJumpTower" ${busy ? 'disabled' : ''}>즉시 입장</button>
            <button type="button" class="gmc-btn danger-soft" id="gmcBtnResetTower" ${busy ? 'disabled' : ''}>기록 초기화</button>
          </div>

          <div class="gmc-sub-label">🌋 심연의 균열 토벌전 (1~${ABYSS_RIFT_MAX_TIER}티어) 즉시 출정 · 해금 · 초기화</div>
          <div class="gmc-inline-form">
            <select id="gmcSelectRiftTier" class="gmc-select">
              ${Array.from({ length: ABYSS_RIFT_MAX_TIER }, (_, i) => i + 1)
                .map((tr) => `<option value="${tr}" ${selectedRiftTier === tr ? 'selected' : ''}>심연의 균열 ${tr}티어</option>`)
                .join('')}
            </select>
            <button type="button" class="gmc-btn accent" id="gmcBtnJumpRift" ${busy ? 'disabled' : ''}>즉시 출정</button>
            <button type="button" class="gmc-btn" id="gmcBtnUnlockAllRift" ${busy ? 'disabled' : ''}>${ABYSS_RIFT_MAX_TIER}티어 해금</button>
            <button type="button" class="gmc-btn danger-soft" id="gmcBtnResetRift" ${busy ? 'disabled' : ''}>초기화</button>
          </div>
        </section>
      </div>
    `;
  }

  function renderOpsTab(st) {
    const p = st.player;
    return `
      <div class="gmc-grid-two">
        <section class="gmc-card">
          <div class="gmc-card-title">📢 월드 상단 전광판 운영자 공지 발송</div>
          <div class="gmc-sub-label">발신자 표기: <strong>[GM] ${escapeHtml(p?.nickname || '운영자')}</strong> (1~60자, 30초 쿨다운 면제)</div>
          <div class="gmc-chip-row">
            <button type="button" class="gmc-chip ${noticeTone === 'gold' ? 'is-active' : ''}" data-gm-notice-tone="gold">✨ 황금 일반 공지</button>
            <button type="button" class="gmc-chip ${noticeTone === 'red' ? 'is-active' : ''}" data-gm-notice-tone="red">🚨 적색 긴급 공지</button>
          </div>
          <div class="gmc-inline-form">
            <input
              type="text"
              id="gmcInputNotice"
              class="gmc-input"
              maxlength="60"
              placeholder="월드 전광판에 송출할 공지 내용을 입력하세요 (최대 60자)"
              value="${escapeHtml(noticeText)}"
            />
            <button type="button" class="gmc-btn accent" id="gmcBtnSendNotice" ${busy ? 'disabled' : ''}>공지 송출</button>
          </div>
        </section>

        <section class="gmc-card">
          <div class="gmc-card-title">🔒 일반 유저 경제 · 랭킹 9중 물리 격리 적용 현황</div>
          <ul class="gmc-isolation-checklist">
            <li>✅ <strong>전 아이템 귀속 강제</strong>: 생성·드롭·구매·제작 아이템 모두 DB 트리거로 <code>bound = true</code> 고정</li>
            <li>✅ <strong>1:1 개인 거래 차단</strong>: DB <code>trg_gm_block_trades</code> 트리거로 거래 요청·수락·아이템 등록 원천 차단</li>
            <li>✅ <strong>무인 위탁 거래소 차단</strong>: 매물 위탁 등록 및 일반 유저 매물 구매(테스트 뎅 유입) 양방향 차단</li>
            <li>✅ <strong>우편 시스템 차단</strong>: DB <code>trg_gm_block_mails</code> 트리거로 아이템·뎅 우편 발송 및 수신 전면 차단</li>
            <li>✅ <strong>결의단 & 공용 창고 차단</strong>: 결의단 창설·가입·공용 창고 입출고 및 성소 각인전 점수 개입 차단</li>
            <li>✅ <strong>파티 경험치 격리</strong>: 일반 유저와 파티 결성·초대 차단으로 파티 경험치/시너지 유출 방지</li>
            <li>✅ <strong>필드 PvP & 현상금 격리</strong>: <code>api_pvp_attack</code> 양방향 차단으로 혼돈 현상금 유출 및 일반 유저 PK 방지</li>
            <li>✅ <strong>전체 랭킹 자동 제외</strong>: 전투력·레벨·뎅 랭킹 및 증명의 탑 랭킹 집계에서 운영자 자동 제외</li>
            <li>✅ <strong>오픈필드 몬스터 로컬 분리</strong>: 보스 소환·고배율 타격·자동 전광판 알림이 일반 유저 사냥터에 일절 간섭하지 않음</li>
          </ul>
        </section>
      </div>
    `;
  }

  function bindEvents(root, st) {
    // 탭 전환
    root.querySelectorAll('[data-gm-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.gmTab;
        if (next && next !== activeTab) {
          activeTab = next;
          feedback = null;
          render(root);
        }
      });
    });

    // 공통 단발 명령 버튼
    root.querySelectorAll('[data-gm-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.gmAct;
        if (act === 'toggle_god_mode') runAction('toggle_god_mode');
        else if (act === 'full_heal') runAction('full_heal');
        else if (act === 'unlock_skills_companions') {
          runAction('unlock_all_mastery', { include_collection: false });
        } else if (act === 'unlock_all_collection') {
          runAction('unlock_all_mastery', { include_collection: true });
        } else if (act === 'reset_collection') {
          runAction('reset_collection');
        } else if (act === 'grant_relic_exp') {
          runAction('grant_relic_exp', { amount: 5000000 });
        } else if (act === 'max_ancient_relics') {
          runAction('max_ancient_relics');
        } else if (act === 'max_slot_awakenings') {
          runAction('max_slot_awakenings');
        } else if (act === 'reset_ancient_relics') {
          runAction('reset_ancient_relics');
        } else if (act === 'grant_test_kit') {
          runAction('grant_test_kit');
        } else if (act === 'clear_bag') {
          runAction('clear_bag', { include_locked: false });
        }
      });
    });

    // 공격 배율
    root.querySelectorAll('[data-gm-dmg-mult]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runAction('set_damage_multiplier', { multiplier: Number(btn.dataset.gmDmgMult) || 1 });
      });
    });

    // 레벨 프리셋 및 직접 입력
    root.querySelectorAll('[data-gm-set-lv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lv = Number(btn.dataset.gmSetLv) || 60;
        customLevel = lv;
        runAction('set_level', { level: lv });
      });
    });
    const inpLv = root.querySelector('#gmcInputLevel');
    const btnLv = root.querySelector('#gmcBtnApplyLevel');
    if (inpLv && btnLv) {
      inpLv.addEventListener('input', () => {
        customLevel = Math.max(1, Math.min(60, Number(inpLv.value) || 1));
      });
      btnLv.addEventListener('click', () => {
        customLevel = Math.max(1, Math.min(60, Number(inpLv.value) || 1));
        runAction('set_level', { level: customLevel });
      });
    }

    // 직업 변경
    root.querySelectorAll('[data-gm-set-class]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runAction('set_class', { class_id: btn.dataset.gmSetClass });
      });
    });

    // 뎅 프리셋 및 직접 입력
    root.querySelectorAll('[data-gm-cur-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pr = GM_CURRENCY_PRESETS[Number(btn.dataset.gmCurIdx)];
        if (pr) runAction('set_currency', { mode: pr.mode, amount: pr.amount });
      });
    });
    const inpCur = root.querySelector('#gmcInputCurrency');
    const btnCur = root.querySelector('#gmcBtnSetCurrency');
    if (inpCur && btnCur) {
      inpCur.addEventListener('input', () => {
        customCurrency = Math.max(0, Math.min(999999999, Number(inpCur.value) || 0));
      });
      btnCur.addEventListener('click', () => {
        customCurrency = Math.max(0, Math.min(999999999, Number(inpCur.value) || 0));
        runAction('set_currency', { mode: 'set', amount: customCurrency });
      });
    }

    // 성향 프리셋
    root.querySelectorAll('[data-gm-set-align]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runAction('set_alignment', { alignment: Number(btn.dataset.gmSetAlign) || 500 });
      });
    });

    // 전술 형상 / 가속
    const selForm = root.querySelector('#gmcSelectForm');
    if (selForm) {
      selForm.addEventListener('change', () => {
        selectedFormId = selForm.value;
      });
    }
    root.querySelector('#gmcBtnApplyTempo')?.addEventListener('click', () => {
      runAction('apply_tempo_buff', {
        haste: true,
        form_id: selectedFormId,
        duration_sec: 3600
      });
    });
    root.querySelector('#gmcBtnClearTempo')?.addEventListener('click', () => {
      runAction('apply_tempo_buff', {
        haste: false,
        form_id: null,
        duration_sec: 0
      });
    });

    // 아이템 탭 이벤트
    const inpSearch = root.querySelector('#gmcItemSearch');
    if (inpSearch) {
      inpSearch.addEventListener('input', () => {
        itemQuery = inpSearch.value;
        const caret = inpSearch.selectionStart ?? itemQuery.length;
        render(root);
        const nextInp = root.querySelector('#gmcItemSearch');
        if (nextInp) {
          nextInp.focus();
          try {
            nextInp.setSelectionRange(caret, caret);
          } catch (_) {}
        }
      });
    }
    root.querySelector('#gmcSlotFilter')?.addEventListener('change', (e) => {
      itemSlotFilter = e.target.value;
      render(root);
    });
    root.querySelector('#gmcRarityFilter')?.addEventListener('change', (e) => {
      itemRarityFilter = e.target.value;
      render(root);
    });
    root.querySelectorAll('[data-gm-pick-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedItemId = btn.dataset.gmPickItem;
        const tpl = GameData.ITEMS?.[selectedItemId];
        if (!isEquipmentTemplate(tpl)) {
          itemQty = Math.max(10, itemQty === 1 ? 100 : itemQty);
        } else {
          itemQty = 1;
        }
        render(root);
      });
    });
    root.querySelectorAll('[data-gm-enh-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        itemEnhance = Number(btn.dataset.gmEnhPreset) || 0;
        render(root);
      });
    });
    root.querySelector('#gmcInputEnhance')?.addEventListener('input', (e) => {
      itemEnhance = Math.max(0, Math.min(30, Number(e.target.value) || 0));
    });
    root.querySelectorAll('[data-gm-ident]').forEach((btn) => {
      btn.addEventListener('click', () => {
        itemIdentified = btn.dataset.gmIdent === 'true';
        render(root);
      });
    });
    root.querySelector('#gmcSelectAffix')?.addEventListener('change', (e) => {
      itemAffixId = e.target.value;
      render(root);
    });
    root.querySelector('#gmcSelectAffixTier')?.addEventListener('change', (e) => {
      itemAffixTier = Math.max(1, Math.min(5, Number(e.target.value) || 5));
      render(root);
    });
    root.querySelectorAll('[data-gm-qty-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        itemQty = Number(btn.dataset.gmQtyPreset) || 1;
        render(root);
      });
    });
    root.querySelector('#gmcInputEquipQty')?.addEventListener('input', (e) => {
      itemQty = Math.max(1, Math.min(10, Number(e.target.value) || 1));
    });
    root.querySelector('#gmcInputStackQty')?.addEventListener('input', (e) => {
      itemQty = Math.max(1, Math.min(9999, Number(e.target.value) || 1));
    });
    root.querySelector('#gmcBtnGrantItem')?.addEventListener('click', () => {
      const tpl = GameData.ITEMS?.[selectedItemId];
      if (!tpl) return;
      const isEq = isEquipmentTemplate(tpl);
      if (isEq) {
        const enhInp = root.querySelector('#gmcInputEnhance');
        const qtyInp = root.querySelector('#gmcInputEquipQty');
        if (enhInp) itemEnhance = Math.max(0, Math.min(30, Number(enhInp.value) || 0));
        if (qtyInp) itemQty = Math.max(1, Math.min(10, Number(qtyInp.value) || 1));
        const effIdent = isHeroPlusRarity(tpl) ? itemIdentified : true;
        runAction('grant_item', {
          item_id: tpl.id,
          qty: itemQty,
          enhance: itemEnhance,
          identified: effIdent,
          affix_id: effIdent && itemAffixId ? itemAffixId : null,
          affix_tier: effIdent && itemAffixId ? itemAffixTier : null
        });
      } else {
        const sqInp = root.querySelector('#gmcInputStackQty');
        if (sqInp) itemQty = Math.max(1, Math.min(9999, Number(sqInp.value) || 1));
        runAction('grant_item', {
          item_id: tpl.id,
          qty: itemQty
        });
      }
    });

    // 월드 탭 이벤트
    root.querySelectorAll('[data-gm-teleport]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mid = btn.dataset.gmTeleport;
        if (mid) runAction('teleport_map', { map_id: mid }, { closeAfter: true });
      });
    });
    root.querySelector('#gmcSelectBoss')?.addEventListener('change', (e) => {
      selectedBossId = e.target.value;
    });
    root.querySelector('#gmcChkDupBoss')?.addEventListener('change', (e) => {
      allowDuplicateBoss = Boolean(e.target.checked);
    });
    root.querySelector('#gmcBtnSpawnBoss')?.addEventListener('click', () => {
      const sel = root.querySelector('#gmcSelectBoss');
      const bossId = sel?.value || selectedBossId || null;
      runAction('spawn_boss', { bossId, allowDuplicate: allowDuplicateBoss }, { closeAfter: true });
    });
    root.querySelectorAll('[data-gm-kill-mobs]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runAction('kill_nearby_mobs', { includeBoss: btn.dataset.gmKillMobs === 'all' });
      });
    });
    root.querySelectorAll('[data-gm-clock]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runAction('set_world_clock', { mode: btn.dataset.gmClock });
      });
    });
    root.querySelector('#gmcSelectTowerStage')?.addEventListener('change', (e) => {
      selectedTowerStage = Math.max(1, Math.min(40, Number(e.target.value) || 1));
    });
    root.querySelector('#gmcBtnJumpTower')?.addEventListener('click', () => {
      const sel = root.querySelector('#gmcSelectTowerStage');
      const stg = Math.max(1, Math.min(40, Number(sel?.value || selectedTowerStage) || 1));
      selectedTowerStage = stg;
      runAction('jump_proof_tower_stage', { stage: stg }, { closeAfter: true });
    });
    root.querySelector('#gmcBtnResetTower')?.addEventListener('click', () => {
      runAction('set_proof_tower', { reset: true });
    });
    root.querySelector('#gmcSelectRiftTier')?.addEventListener('change', (e) => {
      selectedRiftTier = Math.max(1, Math.min(ABYSS_RIFT_MAX_TIER, Number(e.target.value) || 1));
    });
    root.querySelector('#gmcBtnJumpRift')?.addEventListener('click', () => {
      const sel = root.querySelector('#gmcSelectRiftTier');
      const tr = Math.max(1, Math.min(ABYSS_RIFT_MAX_TIER, Number(sel?.value || selectedRiftTier) || 1));
      selectedRiftTier = tr;
      runAction('jump_abyss_rift_tier', { tier: tr }, { closeAfter: true });
    });
    root.querySelector('#gmcBtnUnlockAllRift')?.addEventListener('click', () => {
      runAction('unlock_abyss_rift', { highest_tier: ABYSS_RIFT_MAX_TIER, reset_weekly: true });
    });
    root.querySelector('#gmcBtnResetRift')?.addEventListener('click', () => {
      runAction('unlock_abyss_rift', { reset: true });
    });

    // 운영 공지 탭 이벤트
    root.querySelectorAll('[data-gm-notice-tone]').forEach((btn) => {
      btn.addEventListener('click', () => {
        noticeTone = btn.dataset.gmNoticeTone === 'red' ? 'red' : 'gold';
        render(root);
      });
    });
    const inpNotice = root.querySelector('#gmcInputNotice');
    if (inpNotice) {
      inpNotice.addEventListener('input', () => {
        noticeText = inpNotice.value;
      });
    }
    root.querySelector('#gmcBtnSendNotice')?.addEventListener('click', () => {
      const msg = String(root.querySelector('#gmcInputNotice')?.value || noticeText || '').trim();
      if (!msg) {
        feedback = { tone: 'warn', text: '발송할 공지 내용을 입력해주세요.' };
        render(root);
        return;
      }
      runAction('post_notice', { message: msg, tone: noticeTone }).then(() => {
        if (feedback?.tone === 'ok') {
          noticeText = '';
          if (activeContainer) render(activeContainer);
        }
      });
    });

    // 픽셀 아이콘 마운트
    root.querySelectorAll('[data-gm-icon]').forEach((el) => {
      const iconKey = el.getAttribute('data-gm-icon');
      if (iconKey) {
        try {
          mountPixelIconInElement(el, iconKey, el.classList.contains('large') ? 32 : 22);
        } catch (_) {}
      }
    });
  }

  function render(container) {
    if (!container) return;
    activeContainer = container;
    const st = getState?.() || {};
    if (!isGmCharacter(st.player)) {
      container.innerHTML = `<div class="gmc-denied">운영자 권한(is_gm)이 부여된 캐릭터만 접근할 수 있습니다.</div>`;
      return;
    }
    const gmSt = getGmState?.() || {
      isGm: true,
      godMode: false,
      damageMultiplier: 1,
      worldClockMode: 'auto',
      worldPhaseId: 'day',
      currentMapName: '속삭임 섬',
      isSafeZone: true,
      aliveBossCount: 0,
      aliveRegularCount: 0
    };

    let tabBody = '';
    if (activeTab === 'items') tabBody = renderItemsTab(st, gmSt);
    else if (activeTab === 'world') tabBody = renderWorldTab(st, gmSt);
    else if (activeTab === 'ops') tabBody = renderOpsTab(st, gmSt);
    else tabBody = renderCharacterTab(st, gmSt);

    container.innerHTML = `
      <div class="gmc-root" data-gm-console-modal="true">
        <div class="gmc-isolation-banner">
          <span>🔒 <strong>운영자 격리 보호 활성</strong> — 생성·획득 아이템 100% 귀속 및 일반 유저 거래·거래소·우편·결의단·파티·PvP·랭킹 완전 분리</span>
          <span class="gmc-live-pills">
            ${gmSt.godMode ? '<b class="gmc-pill gold">무적 ON</b>' : ''}
            ${gmSt.damageMultiplier > 1 ? `<b class="gmc-pill crimson">공격 ${gmSt.damageMultiplier}x</b>` : ''}
            ${gmSt.worldClockMode !== 'auto' ? `<b class="gmc-pill cyan">시계: ${escapeHtml(gmSt.worldClockMode)}</b>` : ''}
          </span>
        </div>

        <nav class="gmc-tabs" role="tablist">
          <button type="button" class="gmc-tab ${activeTab === 'character' ? 'is-active' : ''}" data-gm-tab="character">⚔ 캐릭터·전투·해금</button>
          <button type="button" class="gmc-tab ${activeTab === 'items' ? 'is-active' : ''}" data-gm-tab="items">🎁 아이템·강화·감정</button>
          <button type="button" class="gmc-tab ${activeTab === 'world' ? 'is-active' : ''}" data-gm-tab="world">🌀 월드·보스·탑</button>
          <button type="button" class="gmc-tab ${activeTab === 'ops' ? 'is-active' : ''}" data-gm-tab="ops">📢 공지·격리현황</button>
        </nav>

        ${
          feedback
            ? `<div class="gmc-feedback tone-${escapeHtml(feedback.tone)}">${escapeHtml(feedback.text)}</div>`
            : ''
        }

        <div class="gmc-body">
          ${tabBody}
        </div>
      </div>
    `;

    bindEvents(container, st);
  }

  return {
    openWithContext,
    close,
    render
  };
}
