import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GameData } from '../../src/data/gameData.js';
import { StorageService } from '../../src/net/storage.js';
import { SessionManager } from '../../src/net/session.js';
import { createCombatDomain } from '../../src/game/combat.js';
import { createEntitiesDomain } from '../../src/game/entities.js';
import { createLoopDomain } from '../../src/game/loop.js';
import { EQUIPMENT_SLOT_ORDER } from '../../src/core/equipmentSlots.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('[Phase C16] 세션 자동복원 무손실 · 50칸 가방 보호 · 거래-저장 덮어쓰기 차단 회귀 테스트', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    SessionManager.clearSession();
    StorageService.clearSession();
    vi.restoreAllMocks();
  });

  it('1) SessionManager.restoreCharacterSession은 10슬롯 장비·affix_id·unlockedSkills·동행체·가속형상 버프·serverSyncedAt을 100% 무손실 복원해야 한다', async () => {
    SessionManager.saveSession({
      roomCode: '1234',
      nickname: '단검',
      token: 'tok_c16_restore_test',
      characterId: 'char_c16_1'
    });

    const futureMs = Date.now() + 180_000;
    const serverTime = '2027-01-01T03:00:00.000Z';

    const mockRpcPayload = {
      ok: true,
      server_time: serverTime,
      alignment: 680,
      guild: {
        id: 'guild_1',
        name: '발트라수호단',
        level: 3,
        role: 'leader',
        is_sanctuary_holder: true
      },
      character: {
        id: 'char_c16_1',
        room_code: '1234',
        name: '단검',
        class_id: 'dark',
        level: 60,
        exp: 0,
        cur: 5000000,
        warehouse_cur: 100000,
        stat_points: 0,
        last_map: 'ashen_wyrm_lair',
        last_x: 16,
        last_y: 18,
        hp: 4000,
        max_hp: 4200,
        power_score: 12555,
        unlocked_skills: ['abyss_fang'],
        unlocked_companions: ['hellfire_ember_spirit', 'ash_wolf_familiar'],
        active_companion_id: 'hellfire_ember_spirit',
        active_tempo_buffs: {
          stage1UntilMs: futureMs,
          stage2ItemId: 'valor_draught',
          stage2UntilMs: futureMs,
          activeFormId: 'form_valtra_archon',
          formUntilMs: futureMs,
          preferredFormId: 'form_valtra_archon'
        },
        client_prefs: {
          x: 16.5,
          y: 18.2,
          hp: 4000,
          mp: 200,
          buffs: { hasteRemainSec: 120, holyWaterRemainSec: 90, companionRemainSec: 300 },
          talents: { dark_twin_fang: 5 }
        },
        updated_at: serverTime
      },
      items: [
        { id: 1, item_id: 'dual_thunder', enhance: 27, qty: 1, bag_slot: null, equip_slot: 'weapon', equipped: true, durability: 100, bound: false, affix_id: 'fierce' },
        { id: 2, item_id: 'craft_sub_ember_talisman', enhance: 26, qty: 1, bag_slot: null, equip_slot: 'sub', equipped: true, durability: 100, bound: false, affix_id: 'sturdy' },
        { id: 3, item_id: 'wyrmscale_crest_helm', enhance: 20, qty: 1, bag_slot: null, equip_slot: 'helm', equipped: true, durability: 100, bound: false, affix_id: 'vital' },
        { id: 4, item_id: 'wyrmscale_plate_armor', enhance: 25, qty: 1, bag_slot: null, equip_slot: 'armor', equipped: true, durability: 100, bound: false, affix_id: 'warding' },
        { id: 5, item_id: 'cloak_abyss_veil', enhance: 9, qty: 1, bag_slot: null, equip_slot: 'cloak', equipped: true, durability: 100, bound: false, affix_id: 'keen' },
        { id: 6, item_id: 'gloves_wyrm_grip', enhance: 10, qty: 1, bag_slot: null, equip_slot: 'gloves', equipped: true, durability: 100, bound: false, affix_id: 'vampiric' },
        { id: 7, item_id: 'boots_ash_strider', enhance: 8, qty: 1, bag_slot: null, equip_slot: 'boots', equipped: true, durability: 100, bound: false, affix_id: 'avarice' },
        { id: 8, item_id: 'ring_abyss_seal', enhance: 7, qty: 1, bag_slot: null, equip_slot: 'ring1', equipped: true, durability: 100, bound: false, affix_id: 'fierce' },
        { id: 9, item_id: 'ring_ember_ruby', enhance: 6, qty: 1, bag_slot: null, equip_slot: 'ring2', equipped: true, durability: 100, bound: false, affix_id: 'arcane' },
        { id: 10, item_id: 'neck_archwyrm_fang', enhance: 9, qty: 1, bag_slot: null, equip_slot: 'necklace', equipped: true, durability: 100, bound: false, affix_id: 'vital' },
        { id: 11, item_id: 'black_wyrm_scale', enhance: 0, qty: 12, bag_slot: 0, equip_slot: null, equipped: false, durability: 100, bound: false, affix_id: null },
        { id: 12, item_id: 'ring_abyss_seal', enhance: 5, qty: 1, bag_slot: 50, equip_slot: 'ring', equipped: false, durability: 100, bound: false, affix_id: 'keen' }
      ],
      warehouse: [
        { id: 13, item_id: 'neck_warden_pendant', enhance: 4, qty: 1, bag_slot: 100, equip_slot: 'necklace', equipped: false, durability: 100, bound: false, affix_id: 'sturdy' }
      ]
    };

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(mockRpcPayload)
    }));

    const res = await SessionManager.restoreCharacterSession();
    expect(res.ok).toBe(true);
    const d = res.data;

    // 10슬롯 장비 및 감정 접두 옵션 전원 보존
    for (const slot of EQUIPMENT_SLOT_ORDER) {
      expect(d.equipment[slot], `slot ${slot} must be restored`).toBeTruthy();
      expect(d.equipment[slot].affixId, `slot ${slot} affixId must be restored`).toBeTruthy();
    }
    expect(d.equipment.cloak.templateId).toBe('cloak_abyss_veil');
    expect(d.equipment.gloves.templateId).toBe('gloves_wyrm_grip');
    expect(d.equipment.boots.templateId).toBe('boots_ash_strider');
    expect(d.equipment.ring1.templateId).toBe('ring_abyss_seal');
    expect(d.equipment.ring2.templateId).toBe('ring_ember_ruby');
    expect(d.equipment.necklace.templateId).toBe('neck_archwyrm_fang');

    // 비전 각인서 습득 스킬·동행체·전술 형상·성소 수호·재료·동기화 시각 전원 보존
    expect(d.unlockedSkills).toEqual(['abyss_fang']);
    expect(d.unlockedCompanions).toEqual(['hellfire_ember_spirit', 'ash_wolf_familiar']);
    expect(d.activeCompanionId).toBe('hellfire_ember_spirit');
    expect(d.activeTempoBuffs.activeFormId).toBe('form_valtra_archon');
    expect(d.isSanctuaryHolder).toBe(true);
    expect(d.consumables.black_wyrm_scale).toBe(12);
    expect(d.bagEquips).toHaveLength(1);
    expect(d.bagEquips[0].affixId).toBe('keen');
    expect(d.warehouse.equips).toHaveLength(1);
    expect(d.warehouse.equips[0].affixId).toBe('sturdy');
    expect(d.serverSyncedAt).toBe(serverTime);

    // 복원 직후 저장 패치 직렬화 시 10슬롯 + affix_id + last_synced_at 모두 유지
    const patch = StorageService.buildProgressPatch(d);
    expect(patch.last_synced_at).toBe(serverTime);
    const equippedRows = patch.items.filter((r) => r.equipped);
    expect(equippedRows).toHaveLength(10);
    expect(equippedRows.every((r) => typeof r.affix_id === 'string' && r.affix_id.length > 0)).toBe(true);
  });

  it('2) 장비 가방 50칸 가득 찬 상태에서 unequipSlot 및 일반 장비 드랍 줍기는 아이템을 소실시키지 않고 안전 차단해야 한다', () => {
    const player = GameData.createNewCharacter('가방보호테스터', 'dark', '1234', '1111');
    player.level = 60;
    player.equipment.ring1 = GameData.instantiateEquip('ring_abyss_seal', 9);
    player.equipment.ring1.slot = 'ring1';
    player.bagEquips = Array.from({ length: 50 }, (_, i) => ({
      ...GameData.instantiateEquip('ar_boots_1', 0),
      uid: `bag_eq_${i}`
    }));

    const logs = [];
    const state = {
      player,
      derivedStats: GameData.calcPlayerStats(player),
      callbacks: { onInventoryChanged: () => {}, onHudUpdate: () => {} },
      groundDrops: [
        {
          kind: 'equip',
          templateId: 'gloves_wyrm_grip',
          name: '흑룡 비늘 장갑',
          x: player.x,
          y: player.y
        }
      ],
      groundDropsByMap: new Map()
    };
    const actions = {
      log: (msg) => logs.push(msg),
      saveCurrentCharacter: vi.fn()
    };

    const combat = createCombatDomain({ state, actions });
    const unequipRes = combat.unequipSlot('ring1');
    expect(unequipRes.ok).toBe(false);
    expect(unequipRes.code).toBe('BAG_FULL');
    expect(player.equipment.ring1?.templateId).toBe('ring_abyss_seal');
    expect(player.bagEquips).toHaveLength(50);

    const entities = createEntitiesDomain({ state, actions });
    const picked = entities.collectDrop(0);
    expect(picked).toBe(false);
    expect(state.groundDrops).toHaveLength(1);
    expect(player.bagEquips).toHaveLength(50);
    expect(logs.some((m) => m.includes('50/50칸'))).toBe(true);
  });

  it('3) serializeCharacterItems는 최대 220건(10장착+40소모품+50가방+80창고=180건)을 절삭 없이 보존하고, 50칸 초과 비상 상태에서는 고강화·감정 장비를 우선 보존해야 한다', () => {
    const ch = GameData.createNewCharacter('대용량테스터', 'wizard', '1234', '1111');
    ch.level = 60;
    ch.consumables = {};
    for (let i = 0; i < 40; i += 1) {
      ch.consumables[`cons_${i}`] = 10;
    }
    ch.bagEquips = Array.from({ length: 50 }, (_, i) => ({
      ...GameData.instantiateEquip('ar_boots_1', 0),
      uid: `low_${i}`
    }));
    // 51번째로 고강화 감정 목걸이가 들어온 비상 상황
    const preciousNeck = {
      ...GameData.instantiateEquip('neck_archwyrm_fang', 12),
      uid: 'precious_neck',
      affixId: 'fierce'
    };
    ch.bagEquips.push(preciousNeck);

    ch.warehouse = {
      cur: 0,
      gold: 0,
      equips: Array.from({ length: 80 }, (_, i) => ({
        ...GameData.instantiateEquip('ring_iron_oath', 0),
        uid: `wh_${i}`
      }))
    };

    const patch = StorageService.buildProgressPatch(ch);
    const bagRows = patch.items.filter((r) => !r.equipped && r.bag_slot >= 50 && r.bag_slot <= 99);
    const whRows = patch.items.filter((r) => !r.equipped && r.bag_slot >= 100);

    expect(bagRows).toHaveLength(50);
    expect(bagRows.some((r) => r.item_id === 'neck_archwyrm_fang' && r.enhance === 12 && r.affix_id === 'fierce')).toBe(true);
    expect(whRows).toHaveLength(80);
    expect(patch.items.length).toBeGreaterThan(150);
  });

  it('4) 활성 1:1 거래 중 주기 자동저장은 보류되고, 서버가 TRADE_SETTLED_RELOAD_REQUIRED를 반환하면 즉시 권위 상태를 재조회해야 한다', async () => {
    const player = GameData.createNewCharacter('거래안전테스터', 'knight', '1234', '1111');
    player.serverSyncedAt = '2027-01-01T02:00:00.000Z';

    const reloadSpy = vi.fn(async () => ({ ok: true }));
    const refreshSocialSpy = vi.fn(async () => ({}));
    const state = {
      player,
      session: { secretCode: '1234', nickname: '거래안전테스터', pin: '1111' },
      socialMutationLockCount: 0,
      socialState: { trade: { id: 'tr_1', status: 'active' } },
      worldTime: 10
    };
    const actions = {
      log: vi.fn(),
      reloadAuthoritativeCharacter: reloadSpy,
      refreshSocialState: refreshSocialSpy
    };
    const loop = createLoopDomain({ state, actions });

    // 거래 진행 중 주기 자동저장(force=false)은 보류
    const skipped = await loop.saveCurrentCharacter(true, { force: false });
    expect(skipped).toEqual({ ok: true, skipped: 'TRADE_IN_PROGRESS' });

    // 거래 종료 후 서버가 TRADE_SETTLED_RELOAD_REQUIRED 반환 시 자동 리로드
    state.socialState.trade = null;
    StorageService.setSession({
      roomCode: '1234',
      nickname: '거래안전테스터',
      token: 'tok_c16_trade_guard',
      characterId: 'char_trade_1'
    });
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          ok: false,
          code: 'TRADE_SETTLED_RELOAD_REQUIRED',
          error: '체결된 1:1 거래 내역을 먼저 동기화해야 합니다.'
        })
    }));

    const guardedRes = await loop.saveCurrentCharacter(true, { force: true });
    expect(guardedRes).toEqual({ ok: true, reloaded: true, code: 'TRADE_SETTLED_RELOAD_REQUIRED' });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(refreshSocialSpy).toHaveBeenCalledTimes(1);
  });

  it('5) Phase C16 SQL 마이그레이션이 단일 세션 폐기·거래 경합 가드·220슬롯 수용·affix_id 보존을 모두 포함해야 한다', () => {
    const sqlPath = path.join(
      REPO_ROOT,
      'supabase/migrations/20270101020000_phase_c16_session_and_item_integrity.sql'
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toMatch(/delete from public\.sessions\s+where character_id = v_char\.id/i);
    expect(sql).toContain('TRADE_SETTLED_RELOAD_REQUIRED');
    expect(sql).toContain('last_synced_at');
    expect(sql).toContain("jsonb_array_length(p_patch->'items') > 220");
    expect(sql).toContain("'single_active_session_enforced', true");
    expect(sql).toContain("'trade_stale_save_guard', true");
    expect(sql).toContain("'max_save_items', 220");
    expect(sql).toMatch(/notify pgrst,\s*'reload schema'/i);
  });
});
